import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ForgeLoopConfig } from '../config.js'
import { evidenceDir } from '../config.js'
import type { Repository } from '../records/repository.js'
import type { PlannedTask, TaskPlan } from '../domain/task-plan.js'
import type { Requirement } from '../domain/requirement.js'
import type { TaskRun } from '../domain/work.js'
import { pendingClarificationsOf, type PendingClarification } from './clarification-view.js'
import { latestInlineClarification } from './clarification-answer.js'
import { buildTaskFailureAdvice } from '../domain/failure-advice.js'
import { parseFormalTestHeader, readActivity, readJson } from './service-helpers.js'
import { latestFailureStage, readTaskPlan, taskIdOfFailureRound } from './board.js'
import { fail, ok, type OperationResult } from './operation-result.js'
import { TASK_RUN_DELIVERED, TASK_RUN_RUNNING } from '../domain/status.js'
import {
  buildExecutionAttempts,
  buildExecutionStages,
  buildExecutionTest,
  loadExecutionPage,
  sessionRequirementView,
  verificationHistoryOf,
  type AnalysisProgressView,
  type SessionOpsEventView,
  type SessionRequirementView,
} from './execution-views.js'

export interface TaskViewsDeps {
  config: ForgeLoopConfig
  repo: Repository
  now: () => string
  analysisProgress?: (requirement: Requirement) => AnalysisProgressView
  remainingFailureRounds: (reqId: string) => number
  retryEligibility: (
    reqId: string,
    planVersion: number,
    taskId: string,
  ) =>
    | { ok: true; plan: TaskPlan; task: PlannedTask; run: TaskRun; remainingRounds: number }
    | { ok: false; code: string; message: string }
  ops?: {
    list: () => readonly {
      fixRequirementId: string
      eventId: string
      state: string
      title: string
      updatedAt: string
    }[]
  }
}

export class TaskViews {
  constructor(private readonly deps: TaskViewsDeps) {}

  sessionSummary(sessionId: string): {
    sessionId: string
    generatedAt: string
    requirements: SessionRequirementView[]
    pendingClarifications: PendingClarification[]
    latestInlineReply: ReturnType<typeof latestInlineClarification>
  } {
    const { repo, config, now } = this.deps
    const prefix = `dsh-session:${sessionId}:`
    const requirements = repo
      .listRequirements(config.project)
      .filter((requirement) => requirement.source.startsWith(prefix))
    return {
      sessionId,
      generatedAt: now(),
      requirements: requirements.map((requirement) => ({
        ...sessionRequirementView(repo, requirement, this.deps.analysisProgress?.(requirement)),
        opsEvents: this.opsEventsOf(requirement.reqId),
      })),
      pendingClarifications: pendingClarificationsOf({
        repository: repo,
        project: config.project,
        sessionId,
      }),
      latestInlineReply: latestInlineClarification(repo, requirements, sessionId),
    }
  }

  verificationHistory(reqId: string, reference: string | 'previous') {
    return verificationHistoryOf(this.deps.repo, reqId, reference)
  }

  private opsEventsOf(reqId: string): readonly SessionOpsEventView[] {
    return (this.deps.ops?.list() ?? [])
      .filter((event) => event.fixRequirementId === reqId)
      .map((event) => ({
        eventId: event.eventId,
        state: event.state,
        title: event.title,
        updatedAt: event.updatedAt,
      }))
  }

  private readTask(reqId: string, taskId: string, planVersion?: number) {
    const requirement = this.deps.repo.getRequirement(reqId)
    if (!requirement) return fail('not_found', `未找到需求 ${reqId}`)
    const plan = readTaskPlan(this.deps.repo, requirement, planVersion)
    if (!plan) return fail('plan_missing', `需求 ${reqId} 没有任务包`)
    const task = plan.tasks.find((candidate) => candidate.taskId === taskId)
    if (!task) return fail('task_missing', `任务包内没有任务 ${taskId}`)
    const run =
      this.deps.repo
        .taskRuns(reqId, plan.planVersion)
        .find((candidate) => candidate.taskId === taskId) ?? null
    const artifact = this.deps.repo.taskArtifact(reqId, plan.planVersion, taskId)
    const evidence = this.deps.repo.evidence(reqId, plan.planVersion, taskId)
    const taskDir = evidenceDir(this.deps.config, reqId, plan.planVersion, taskId)
    const devPath = join(taskDir, 'dev.jsonl')
    const reviewPath = join(taskDir, 'review.json')
    const review = readJson(reviewPath)
    const testLogPath = join(taskDir, 'formal-test.log')
    const testLog = existsSync(testLogPath) ? readFileSync(testLogPath, 'utf8') : ''
    const testLogTail = testLog.slice(-4000)
    const testHeader = parseFormalTestHeader(testLog)
    return {
      requirement,
      plan,
      task,
      devPath,
      test: { testLog, testLogPath, testHeader, testLogTail },
      shared: {
        reqId,
        planVersion: plan.planVersion,
        run,
        artifact,
        evidence,
        reviewPath,
        review,
      },
      taskView: {
        taskId: task.taskId,
        goal: task.goal,
        files: task.files,
        acceptance: task.acceptance,
        testCommand: task.testCommand,
        dependsOn: task.dependsOn,
      },
    }
  }

  taskDetail(reqId: string, taskId: string, planVersion?: number): OperationResult {
    const facts = this.readTask(reqId, taskId, planVersion)
    if ('ok' in facts) return facts
    const { requirement, plan, task, devPath, shared, test } = facts
    const { run, artifact, review } = shared
    const { testLog, testLogPath, testHeader, testLogTail } = test
    const activityInfo = readActivity(devPath, 120)
    const rounds = this.deps.repo.failureRounds(reqId)
    const failureStage = latestFailureStage(plan, rounds, taskId)
    const remainingRounds = this.deps.remainingFailureRounds(reqId)
    const advice = buildTaskFailureAdvice({
      state: run?.state ?? (artifact ? TASK_RUN_DELIVERED : 'pending'),
      reason: run?.reason ?? '',
      files: task.files,
      remainingRounds,
      testLogTail,
      review,
      failureStage,
    })
    const eligibility = this.deps.retryEligibility(reqId, plan.planVersion, taskId)
    const requests = this.deps.repo.requestsFor(reqId)
    const activeRequests = requests.filter(
      (request) => request.state === 'pending' || request.state === 'claimed',
    ).length
    const waitingForInput =
      run !== null && run.state === TASK_RUN_RUNNING && /ask_user_question/i.test(run.reason)
    const stopRequested = Boolean(this.deps.repo.activeStop(requirement.reqId))
    return ok(`任务 ${taskId} 详情`, {
      ...shared,
      generatedAt: this.deps.now(),
      requirement: {
        status: requirement.status,
        blockedReason: requirement.blockedReason,
        stopRequested,
      },
      task: facts.taskView,
      activity: activityInfo.items,
      activityTotal: activityInfo.total,
      activityTruncated: activityInfo.truncated,
      testLogPath,
      testLogBytes: Buffer.byteLength(testLog, 'utf8'),
      testLogTail,
      testLogTruncated: testLog.length > testLogTail.length,
      testExitCode: testHeader.exitCode,
      testStartedAt: testHeader.startedAt,
      testDurationMs: testHeader.durationMs,
      testTimedOut: testHeader.timedOut,
      testAborted: testHeader.aborted,
      failureRounds: rounds.map((round) => ({
        roundId: round.roundId,
        stage: round.stage,
        summary: round.summary,
        occurredAt: round.occurredAt,
      })),
      remainingRounds,
      activeRequests,
      waitingForInput,
      advice,
      retry: eligibility.ok
        ? { allowed: true, reason: '' }
        : { allowed: false, reason: eligibility.message },
    })
  }

  taskExecution(input: {
    reqId: string
    taskId: string
    planVersion?: number | undefined
    offset?: number | undefined
    limit?: number | undefined
  }): OperationResult {
    const facts = this.readTask(input.reqId, input.taskId, input.planVersion)
    if ('ok' in facts) return facts
    const { requirement, plan, task, devPath, shared, test } = facts
    const { run, artifact, evidence } = shared
    const hasDev = existsSync(devPath)
    const page = loadExecutionPage(input, devPath, hasDev)
    const devSession = evidence?.devSession ?? ''
    const pageSession = page.sessionIds[0] ?? ''
    const sessionId = devSession === '' ? pageSession : devSession
    const reviewSession = evidence?.reviewSession ?? ''
    const rounds = this.deps.repo
      .failureRounds(input.reqId)
      .filter((round) => taskIdOfFailureRound(plan, round.roundId) === task.taskId)
    const attempts = buildExecutionAttempts({
      plan,
      task,
      run,
      artifact,
      page,
      hasDev,
      sessionId,
      rounds,
    })
    return ok(`任务 ${input.taskId} 执行过程`, {
      ...shared,
      generatedAt: this.deps.now(),
      requirement: {
        version: requirement.versions.length,
        status: requirement.status,
        blockedReason: requirement.blockedReason,
      },
      task: { ...facts.taskView, planVersion: plan.planVersion },
      session: {
        dev: sessionId,
        review: reviewSession,
        jumpAvailable: false,
        note: '当前 Web 接缝没有可公开的 DSH 原始会话跳转地址；只展示已记录身份与证据。',
      },
      attempts,
      events: page.events,
      total: page.total,
      offset: page.offset,
      limit: page.limit,
      truncated: page.truncated,
      stepCount: page.stepCount,
      startedAt: page.startedAt,
      lastActivity: page.lastActivity,
      test: buildExecutionTest({ task, ...test }),
      stages: buildExecutionStages({ ...shared, ...test, page, sessionId, reviewSession }),
      reason: hasDev ? '' : '没有找到该任务的执行记录',
    })
  }
}
