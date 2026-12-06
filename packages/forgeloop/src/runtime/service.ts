import { asRecord } from '../domain/json.js'
import { bestEffort } from './best-effort.js'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ForgeLoopConfig } from '../config.js'
import { evidenceDir, planReviewDir, recordsPath, sessionsDir, workspaceDir } from '../config.js'
import { Database } from '../records/db.js'
import { Repository, type ServiceRequestRecord } from '../records/repository.js'
import { SESSION_RECOVERY_OWNER, recoverInterruptedSubagents } from './subagent-recovery.js'
import { ProgressTracker } from '../domain/progress.js'
import { writeBackClarificationAnswers } from './library-writeback.js'
import { withProgressTracking } from './agent-progress.js'
import { RuleViolationError, errorMessage } from '../domain/errors.js'
import { type Requirement, type RequirementAnalysis } from '../domain/requirement.js'
import {
  resolveRequirementAuthorization,
  type RequirementAuthorizationView,
} from '../domain/authorization.js'
import { autoApprovalOutcome } from './auto-approval-plan.js'
import {
  authorizationSourceOf,
  authorizePlan,
  bindAuthorization,
  executionOrder,
  validateTaskPlan,
  type PlannedTask,
  type TaskPlan,
} from '../domain/task-plan.js'
import { candidateIdentityOf, sha256OfText } from '../domain/delivery.js'
import { formatCommitMessage } from '../domain/commit-message.js'
import { retryDecision } from '../domain/retry-policy.js'
import { autoRetryAttempt, autoRetrySource } from '../domain/auto-retry.js'
import {
  autoQueueDecision,
  type AutoQueueDecision,
  type AutoQueueFacts,
} from '../domain/auto-queue.js'
import {
  ACCEPTED,
  ACTION_VERIFY,
  APPROVED,
  ANALYSIS_FAILED,
  ANALYSIS_PENDING,
  AWAITING_DEV_SESSION,
  AUTO_ADVANCE_STATUSES,
  BLOCKED,
  CANCELLED,
  PLAN_PROPOSED,
  SPECIFIED,
  isTerminal,
} from '../domain/status.js'
import { AGENT_PRODUCT, AGENT_VERIFY } from '../domain/agents.js'
import { type AdmissionDecision } from '../domain/admission.js'
import { admissionDecisionFor, admissionDecisionOf } from './admission-decision.js'
import { resolveCommitment, type CommitmentDecisionInput } from './commitment-decisions.js'
import {
  TASK_RUN_AWAITING_USER,
  TASK_RUN_BLOCKED,
  TASK_RUN_DELIVERED,
  TASK_RUN_FAILED,
  TASK_RUN_RUNNING,
} from '../domain/status.js'
import { outsideActiveSource, unknownPackages } from '../domain/language.js'
import { requirementEvidence } from '../domain/requirement-evidence.js'
import { parsePlanReview, validatePlanCoverage, type PlanReview } from '../domain/verification.js'
import type { TaskRun } from '../domain/work.js'
import { buildImpactFacts, type ImpactRequest } from '../domain/impact.js'
import {
  explainImpactFacts,
  type ImpactExplainAgent,
  type ImpactExplainAgentResponse,
} from '../domain/impact-explain.js'
import { RequirementQueue } from '../domain/requirement-queue.js'
import { SqliteRequirementQueueStore } from '../records/requirement-queue.js'
import { IssueStore } from '../records/issues.js'
import {
  AgentRunner,
  type AgentOpenRequest,
  type AgentResumeRequest,
  type AgentSession,
} from './agent-runner.js'
import { SessionRouting } from './session-routing.js'
import { VerificationCheckRegistry, type VerificationCheckOutcome } from './verification-checks.js'
import { OpsRuntime } from './ops.js'
import { applyDiffFile } from './diff-apply.js'
import { buildStatusBoard, type StatusBoardView } from './board.js'
import { pendingClarificationsOf, type PendingClarification } from './clarification-view.js'
import { clarificationAnswerContext } from './clarification-answer.js'
import { parseReviewDraft, REVIEW_PROMPT_VERSION } from '../domain/review.js'
import { assertAssumptionResult } from '../domain/assumption-result.js'
import { recordRevisionInvalidation } from './analysis-lifecycle.js'
import { requirementDetailExtras } from './requirement-detail.js'
import { reliabilityReport, type ReliabilityWindow } from './reliability.js'
import { runFormalTest } from './formal-test.js'
import { planReviewPrompt, requirementContext, requirementReviewPrompt } from './prompts.js'
import { createCiGate, readGithubChecks } from './ci-gate.js'
import { analysisProgressView, requestSource, requestView } from './execution-views.js'
import { LegacyVerification } from './legacy-verification.js'
import { TaskViews } from './task-views.js'
import { VerificationPipeline } from './verification-pipeline.js'
import { CandidatePipeline } from './candidate-pipeline.js'
import { ExecutionPlan } from './execution-plan.js'
import { ExecutionDev } from './execution-dev.js'
import { AdvancePipeline } from './advance-pipeline.js'
import { fail, ok, type OperationResult } from './operation-result.js'
import { Deployments } from './deployments.js'
import { candidateDeploymentGate } from './deployment-gate.js'
import { DeploymentService } from './deployment-service.js'
import { createDeliveryHandoff } from './delivery-handoff.js'
import { buildRequirementView, deliveryProgress } from './requirement-views.js'
import { BuildMaterialValidator } from './build-materials.js'

export interface AgentLike {
  run(request: Parameters<AgentRunner['run']>[0]): ReturnType<AgentRunner['run']>
  open?(request: AgentOpenRequest): Promise<AgentSession>
  resume?(request: AgentResumeRequest): Promise<AgentSession>
}

export interface RuntimeOptions {
  readonly ctx: Record<string, unknown>
  readonly config: ForgeLoopConfig
  readonly now?: () => Date
  readonly runner?: AgentLike
  readonly formalTest?: typeof runFormalTest
}

import { directorySummaryOf, existingPackageNames, planReviewBlocking } from './service-helpers.js'

import { AnalysisQueue, analysisModeOf } from './analysis-queue.js'

export class ForgeLoopRuntime {
  readonly config: ForgeLoopConfig
  readonly repo: Repository
  /**
   * 是否由本进程持有单消费者锁。只有持有者启动后台工作：一次性宿主进程退出时会取消
   * 已启动的 Agent 回合，把工作留给常驻的协调器进程才能完成。
   */
  coordinatorOwner = true
  readonly runner: AgentLike
  /** 由会话表面注册：恢复完成后的结果回放到原业务会话。 */
  recoveredAnalysisPublisher:
    | ((
        requirement: Requirement,
        outcome: { state: 'done' | 'failed'; detail: string },
      ) => Promise<void>)
    | undefined
  readonly ops: OpsRuntime
  readonly requirementQueue: RequirementQueue
  readonly analysisQueue: AnalysisQueue
  readonly deployments: Deployments
  readonly deploymentService: DeploymentService
  readonly deliveryHandoff
  readonly issues: IssueStore
  private readonly advancePipeline: AdvancePipeline
  private readonly executionDev: ExecutionDev
  private readonly executionPlan: ExecutionPlan
  private readonly candidatePipeline: CandidatePipeline
  private readonly verificationPipeline: VerificationPipeline
  private readonly taskViews: TaskViews
  private readonly legacyVerification: LegacyVerification
  private readonly sessionRouting: SessionRouting
  private readonly verificationChecks: VerificationCheckRegistry
  private readonly buildMaterials: BuildMaterialValidator
  private readonly formalTest: typeof runFormalTest
  private readonly ctx: Record<string, unknown>
  private readonly clock: () => Date

  constructor(options: RuntimeOptions) {
    this.ctx = options.ctx
    this.config = options.config
    this.clock = options.now ?? (() => new Date())
    this.repo = new Repository(Database.open(recordsPath(this.config)))
    this.deployments = new Deployments({
      config: this.config,
      store: this.repo.deploymentStore,
      gate: candidateDeploymentGate(this.repo),
      now: () => this.now(),
    })
    this.deploymentService = new DeploymentService({
      config: this.config,
      repo: this.repo,
      deployments: this.deployments,
    })
    this.requirementQueue = new RequirementQueue(
      new SqliteRequirementQueueStore(this.repo.db),
      () => this.clock(),
    )
    this.analysisQueue = new AnalysisQueue({
      config: this.config,
      repo: this.repo,
      queue: this.requirementQueue,
      now: () => this.now(),
      requestOperation: (input) => this.requestOperation(input),
      intakeQueuedRequirement: () => this.intakeQueuedRequirement(),
    })
    this.issues = new IssueStore(this.repo.db)
    this.runner =
      options.runner ??
      new AgentRunner({
        ctx: options.ctx,
        agent: this.config.agent,
        config: this.config,
        lineage: this.repo.lineage,
      })
    this.ops = new OpsRuntime({
      config: this.config,
      repo: this.repo,
      runner: this.runner,
      now: () => this.clock(),
      deploymentService: this.deploymentService,
    })
    this.formalTest = options.formalTest ?? runFormalTest
    this.verificationChecks = new VerificationCheckRegistry({
      config: this.config,
      ctx: this.ctx,
      formalTest: this.formalTest,
      now: () => this.now(),
    })
    this.buildMaterials = new BuildMaterialValidator(this.config.projectPath)
    this.executionDev = new ExecutionDev({
      config: this.config,
      repo: this.repo,
      now: () => this.now(),
      recordRun: this.recordRun.bind(this),
      previousTaskFailure: (reqId, planVersion, taskId) =>
        this.previousTaskFailure(reqId, planVersion, taskId),
      formalTest: this.formalTest,
      existingPackages: () => this.existingPackages(),
      ctx: this.ctx,
      authorizedPlan: (plan, source) => this.authorizedPlan(plan, source),
      applyDiffFile,
    })
    this.legacyVerification = new LegacyVerification({
      config: this.config,
      repo: this.repo,
      now: this.now.bind(this),
      charge: this.charge.bind(this),
      openAgent: async (request) => await this.openAgent(request),
      checks: this.verificationChecks,
    })
    this.verificationPipeline = new VerificationPipeline({
      config: this.config,
      repo: this.repo,
      now: this.now.bind(this),
      charge: this.charge.bind(this),
      runner: this.runner,
      formalTest: this.formalTest,
      ctx: this.ctx,
      candidateIdentity: this.candidateIdentity.bind(this),
      requireAuthorizedPlan: this.requireAuthorizedPlan.bind(this),
      applyDiffFile,
      openBlackBoxSession: this.legacyVerification.openVerification.bind(this.legacyVerification),
      verifyCandidateBlackBox: this.legacyVerification.verifyCandidate.bind(
        this.legacyVerification,
      ),
    })
    this.taskViews = new TaskViews({
      config: this.config,
      repo: this.repo,
      now: () => this.now(),
      analysisProgress: this.analysisProgress.bind(this),
      remainingFailureRounds: this.remainingFailureRounds.bind(this),
      retryEligibility: this.retryEligibility.bind(this),
      ops: this.ops,
    })
    this.sessionRouting = new SessionRouting({
      config: this.config,
      repo: this.repo,
      now: () => this.now(),
      runner: this.runner,
      openAgent: async (request) => await this.openAgent(request),
      executionDev: this.executionDev,
    })
    this.advancePipeline = new AdvancePipeline({
      config: this.config,
      repo: this.repo,
      now: () => this.now(),
      issues: this.issues,
      executionDev: this.executionDev,
      recordRun: this.recordRun.bind(this),
      verificationPipeline: this.verificationPipeline,
      legacyVerification: this.legacyVerification,
      devSessions: this.sessionRouting.devSessions,
      orchestrator: this.sessionRouting.orchestrator,
      currentAdmission: this.currentAdmission.bind(this),
      requireAuthorizedPlan: this.requireAuthorizedPlan.bind(this),
      remainingFailureRounds: this.remainingFailureRounds.bind(this),
      ciGate: createCiGate({
        ci: this.config.ci,
        readChecks: (repo, sha) => readGithubChecks(repo, sha, this.config.projectPath),
        now: () => Date.now(),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      }),
    })
    this.executionPlan = new ExecutionPlan({
      config: this.config,
      repo: this.repo,
      now: () => this.now(),
      charge: (reqId, started) => {
        this.charge(reqId, started)
      },
      runner: this.runner,
      existingPackages: () => this.existingPackages(),
      reviewPlan: async (requirement, analysis, plan, signal) =>
        await this.reviewPlan(requirement, analysis, plan, signal),
      admitRequirement: (reqId) => this.admitRequirement(reqId),
    })
    this.candidatePipeline = new CandidatePipeline({
      config: this.config,
      repo: this.repo,
      now: () => this.now(),
      validateBuildMaterials: (input) => this.buildMaterials.validateBuildMaterials(input),
      currentAdmission: (reqId) => this.currentAdmission(reqId),
      candidateIdentity: (plan, artifacts) => this.candidateIdentity(plan, artifacts),
      statusBoard: (limit, query) => this.statusBoard(limit, query),
    })
    this.deliveryHandoff = createDeliveryHandoff(this, () => this.now())
  }

  close(): void {
    this.repo.close()
  }

  now(): string {
    return this.clock().toISOString()
  }

  intakeQueuedRequirement(): string | null {
    if (!this.coordinatorOwner) return null
    const claimed = this.requirementQueue.inFlight()
    if (claimed) {
      const requirement = this.repo.getRequirement(claimed.requirementId)
      if (!requirement || !this.queueSlotActive(requirement)) {
        this.completeQueueEntry(claimed.requirementId)
      }
    }
    if (this.requirementQueue.inFlight()) return null
    const busy = this.repo.activeRequests(this.config.project).some((request) => {
      const requirement = this.repo.getRequirement(request.reqId)
      return requirement !== null && !isTerminal(requirement.status)
    })
    if (busy) return null
    for (;;) {
      const entry = this.requirementQueue.claimNext()
      if (!entry) return null
      const requirement = this.repo.getRequirement(entry.requirementId)
      if (!requirement || isTerminal(requirement.status)) {
        this.completeQueueEntry(entry.requirementId)
        continue
      }
      if (!this.startQueuedRequirement(requirement)) {
        this.completeQueueEntry(entry.requirementId)
        continue
      }
      return requirement.reqId
    }
  }

  private queueSlotActive(requirement: Requirement): boolean {
    if (isTerminal(requirement.status)) return false
    const active = this.repo
      .activeRequests(this.config.project)
      .some((request) => request.reqId === requirement.reqId)
    if (active) return true
    if (this.issues.latestOpen(requirement.reqId)) return true
    if (!this.config.autoAdvance) return false
    if (requirement.status === SPECIFIED) return this.currentAdmission(requirement.reqId) !== null
    return AUTO_ADVANCE_STATUSES.has(requirement.status)
  }

  private startQueuedRequirement(requirement: Requirement): boolean {
    if (this.repo.activeStop(requirement.reqId)) return false
    const analysis = this.repo.latestAnalysis(requirement.reqId)
    if (analysis && analysis.requirementVersion === requirement.versions.length) return true
    if (requirement.status !== ANALYSIS_PENDING) return false
    const queued = this.requestOperation({
      reqId: requirement.reqId,
      action: 'analyze',
      by: 'system:intake',
      source: 'system:intake',
    })
    return queued.ok
  }

  private completeQueueEntry(requirementId: string): void {
    bestEffort(() => this.requirementQueue.complete(requirementId))
  }

  submit(input: {
    text: string
    by: string
    source: string
    clientKey?: string
    analyze?: boolean
  }): OperationResult {
    const text = input.text.trim()
    if (!text) return fail('empty_text', '需求原文不能为空')
    const reqId = `req-${this.now()
      .replace(/[-:TZ.]/g, '')
      .slice(0, 14)}-${randomUUID().slice(0, 6)}`
    const { requirement, created } = this.repo.submit({
      reqId,
      project: this.config.project,
      text,
      submittedBy: input.by,
      source: input.source,
      clientKey: input.clientKey ?? '',
      now: this.now(),
    })
    const handoff = this.analysisQueue.accepted(requirement, {
      created,
      source: input.source,
      analyze: input.analyze ?? true,
    })
    return ok(
      created
        ? `已受理需求 ${requirement.reqId}（版本 1）${handoff}`
        : `同一客户端幂等键已受理为需求 ${requirement.reqId}，未重复创建`,
      this.requirementView(requirement),
    )
  }

  pendingClarifications(sessionId: string): PendingClarification[] {
    return pendingClarificationsOf({
      repository: this.repo,
      project: this.config.project,
      sessionId,
    })
  }

  openClarifications(reqId: string) {
    return this.repo.openClarifications(reqId)
  }

  async answerClarifications(input: {
    reqId: string
    answer: string
    by: string
    source: string
    questionIds?: readonly string[]
    signal?: AbortSignal | undefined
  }): Promise<{
    ok: boolean
    code: string
    message: string
    reqId: string
    requirementVersion?: number | undefined
    answeredQuestionIds?: readonly string[] | undefined
    analysis?: RequirementAnalysis | undefined
  }> {
    const answer = input.answer.trim()
    if (!answer)
      return { ok: false, code: 'empty_answer', message: '澄清回答不能为空', reqId: input.reqId }
    const context = clarificationAnswerContext({
      repository: this.repo,
      reqId: input.reqId,
      questionIds: input.questionIds,
    })
    if (!context.ok)
      return { ok: false, code: context.code, message: context.message, reqId: input.reqId }
    const { requirement, questions } = context
    const latest = requirement.versions[requirement.versions.length - 1]
    if (!latest) {
      return {
        ok: false,
        code: 'not_found',
        message: `需求 ${input.reqId} 没有可修订版本`,
        reqId: input.reqId,
      }
    }
    const questionIds = questions
      .map((question) => `${question.questionId}（分析 v${question.analysisVersion}）`)
      .join('、')
    const text = `${latest.text}

澄清回答（问题 ${questionIds}）：
${answer}`
    const revised = this.revise({ reqId: input.reqId, text, by: input.by, source: input.source })
    if (!revised.ok) return { ...revised, reqId: input.reqId }
    const refreshed = this.repo.getRequirement(input.reqId)
    const answeredVersion = refreshed?.versions.length ?? latest.version + 1
    for (const question of questions) {
      this.repo.recordClarificationAnswer({
        reqId: input.reqId,
        analysisVersion: question.analysisVersion,
        requirementVersion: requirement.versions.length,
        answeredVersion,
        questionId: question.questionId,
        answer,
        source: input.source,
        answeredAt: this.now(),
      })
    }
    writeBackClarificationAnswers({
      projectPath: this.config.projectPath,
      repo: this.repo,
      now: this.now(),
      reqId: input.reqId,
      questions,
      answer,
    })
    const next = await this.analyzeRequirement(input.reqId, input.signal)
    if (!next.ok) {
      return {
        ok: false,
        code: next.code,
        message: next.message,
        reqId: input.reqId,
        requirementVersion: refreshed?.versions.length,
      }
    }
    return {
      ok: true,
      code: 'ok',
      message: next.message,
      reqId: input.reqId,
      requirementVersion: refreshed?.versions.length,
      answeredQuestionIds: questions.map((question) => question.questionId),
      analysis: next.analysis,
    }
  }

  async planDevTasks(
    reqId: string,
    signal?: AbortSignal,
  ): Promise<{
    ok: boolean
    code: string
    message: string
    plan?: TaskPlan | undefined
    analysis?: RequirementAnalysis | undefined
  }> {
    const requirement = this.repo.getRequirement(reqId)
    if (!requirement) return { ok: false, code: 'not_found', message: `未找到需求 ${reqId}` }
    const analysis = this.repo.latestAnalysis(reqId) ?? undefined
    const outcome = await this.executionPlan.executeDevPlanning(
      reqId,
      signal ?? new AbortController().signal,
    )
    const plan = this.repo.latestTaskPlan(reqId)
    if (outcome.state !== 'done' || !plan) {
      return { ok: false, code: 'plan_failed', message: outcome.detail || '任务包未生成', analysis }
    }
    return {
      ok: true,
      code: 'ok',
      message: outcome.detail,
      plan,
      analysis,
    }
  }

  sessionSummary(sessionId: string) {
    return this.taskViews.sessionSummary(sessionId)
  }

  verificationHistory(reqId: string, ref: string | 'previous') {
    return this.taskViews.verificationHistory(reqId, ref)
  }

  private analysisProgress(req: Requirement) {
    return analysisProgressView(
      this.repo,
      req,
      this.executionPlan.isAnalyzing(req.reqId, req.versions.length),
      this.requirementQueue.pending().some((entry) => entry.requirementId === req.reqId),
    )
  }

  taskDetail(reqId: string, taskId: string, planVersion?: number) {
    return this.taskViews.taskDetail(reqId, taskId, planVersion)
  }

  taskExecution(input: {
    reqId: string
    taskId: string
    planVersion?: number | undefined
    offset?: number | undefined
    limit?: number | undefined
  }) {
    return this.taskViews.taskExecution(input)
  }

  async analyzeRequirement(
    reqId: string,
    signal?: AbortSignal,
  ): Promise<{
    ok: boolean
    code: string
    message: string
    requirement?: unknown
    analysis?: RequirementAnalysis
  }> {
    const requirement = this.repo.getRequirement(reqId)
    if (!requirement) return fail('not_found', `未找到需求 ${reqId}`)
    if (isTerminal(requirement.status)) {
      return fail('terminal', `需求 ${reqId} 已处于终态 ${requirement.status}，不能再分析`)
    }
    const outcome = await this.executionPlan.executeAnalysis(
      reqId,
      signal ?? new AbortController().signal,
    )
    const refreshed = this.repo.getRequirement(reqId)
    const analysis = this.repo.latestAnalysis(reqId)
    if (outcome.state !== 'done' || !analysis) {
      const code = outcome.stale === true ? 'analysis_stale' : (outcome.code ?? 'analysis_failed')
      return {
        ...fail(code, outcome.detail || '需求分析未完成'),
        requirement: refreshed ? this.requirementView(refreshed) : null,
      }
    }
    return {
      ok: true,
      code: 'ok',
      message: outcome.detail,
      requirement: refreshed ? this.requirementView(refreshed) : null,
      analysis,
    }
  }

  revise(input: { reqId: string; text: string; by: string; source: string }): OperationResult {
    const requirement = this.repo.getRequirement(input.reqId)
    if (!requirement) return fail('not_found', `未找到需求 ${input.reqId}`)
    if (isTerminal(requirement.status)) {
      return fail('terminal', `需求 ${input.reqId} 已处于终态 ${requirement.status}，不能修订`)
    }
    const updated = this.repo.appendVersion({
      reqId: input.reqId,
      text: input.text,
      revisedBy: input.by,
      source: input.source,
      now: this.now(),
    })
    recordRevisionInvalidation({
      repository: this.repo,
      reqId: input.reqId,
      invalidated: this.repo.latestAnalysis(input.reqId),
      toRequirementVersion: updated.versions.length,
      now: this.now(),
    })
    this.repo.dismissPendingFor(input.reqId, '需求修订：旧请求所依据的版本已过期', this.now())
    let handoff = ''
    if (this.config.autoAdvance) {
      const queued =
        this.requirementQueue.pending().some((entry) => entry.requirementId === input.reqId) ||
        this.requirementQueue.inFlight()?.requirementId === input.reqId
      if (!queued) {
        this.requirementQueue.enqueue({
          requirementId: input.reqId,
          project: this.config.project,
          enqueuedAt: this.now(),
        })
      }
      handoff = '；已加入自动推进队列，等待协调器重新分析'
    }
    return ok(
      `已追加需求 ${input.reqId} 版本 ${updated.versions.length}；既有任务包与批准对该版本过期，需重新分析与规划${handoff}`,
      this.requirementView(updated),
    )
  }

  recordAssumptionResult(input: {
    reqId: string
    assumptionId: string
    status: string
    evidence: string
    by: string
  }): OperationResult {
    const requirement = this.repo.getRequirement(input.reqId)
    if (!requirement) return fail('not_found', `未找到需求 ${input.reqId}`)
    const analysis = this.repo.latestAnalysis(input.reqId)
    if (!analysis) {
      return fail('analysis_required', `需求 ${input.reqId} 尚无结构化分析，不能记录假设结果`)
    }
    if (analysis.requirementVersion !== requirement.versions.length) {
      return fail(
        'analysis_stale',
        `分析依据 v${analysis.requirementVersion}，当前需求是 v${requirement.versions.length}；请先重新分析`,
      )
    }
    const assumption = (analysis.assumptions ?? []).find((item) => item.id === input.assumptionId)
    if (!assumption) {
      return fail('not_found', `分析 v${analysis.analysisVersion} 没有假设 ${input.assumptionId}`)
    }
    let status: ReturnType<typeof assertAssumptionResult>
    try {
      status = assertAssumptionResult({
        assumptionId: input.assumptionId,
        status: input.status,
        evidence: input.evidence,
      })
    } catch (error) {
      return fail('invalid_result', errorMessage(error))
    }
    this.repo.recordAssumptionResult({
      reqId: input.reqId,
      analysisVersion: analysis.analysisVersion,
      assumptionId: input.assumptionId,
      status,
      evidence: input.evidence.trim(),
      recordedBy: input.by,
      createdAt: this.now(),
    })
    return ok(`假设 ${input.assumptionId} 已记录为 ${status}；证据：${input.evidence.trim()}`, {
      assumptionId: input.assumptionId,
      status,
    })
  }

  async reviewRequirement(input: {
    reqId: string
    by: string
    signal?: AbortSignal | undefined
  }): Promise<OperationResult> {
    const requirement = this.repo.getRequirement(input.reqId)
    if (!requirement) return fail('not_found', `未找到需求 ${input.reqId}`)
    const analysis = this.repo.latestAnalysis(input.reqId)
    if (!analysis) {
      return fail('analysis_required', `需求 ${input.reqId} 尚无结构化分析，无法评审`)
    }
    if (analysis.requirementVersion !== requirement.versions.length) {
      return fail(
        'analysis_stale',
        `分析依据 v${analysis.requirementVersion}，当前需求是 v${requirement.versions.length}；请先重新分析`,
      )
    }
    const reviewVersion = this.repo.nextReviewVersion(input.reqId)
    let result: Awaited<ReturnType<AgentRunner['run']>>
    try {
      result = await this.runner.run({
        role: AGENT_PRODUCT,
        cwd: this.config.projectPath,
        prompt: requirementReviewPrompt(requirement, analysis),
        permission: 'workspace-write',
        timeoutMs: this.config.agent.timeoutSeconds * 1000,
        transcriptPath: join(
          sessionsDir(this.config),
          `${input.reqId}-v${analysis.analysisVersion}-review-r${reviewVersion}.jsonl`,
        ),
        tools: 'none',
        source: requirement.source,
        workKey: `review:manual:${input.reqId}`,
        attempt: reviewVersion,
        phase: 'review',
        reqId: input.reqId,
        ...(input.signal ? { signal: input.signal } : {}),
      })
    } catch (error) {
      return fail('review_failed', `需求评审未完成：${errorMessage(error)}`)
    }
    if (result.status !== 'completed') {
      return fail('review_failed', `需求评审未完成：${result.reason}`)
    }
    let draft: ReturnType<typeof parseReviewDraft>
    try {
      draft = parseReviewDraft(result.text)
    } catch (error) {
      return fail('review_invalid', `需求评审输出不符合约定：${errorMessage(error)}`)
    }
    const review = {
      reqId: input.reqId,
      reviewVersion,
      analysisVersion: analysis.analysisVersion,
      reviewer: `agent:${input.by}`,
      verdict: draft.verdict,
      summary: draft.summary,
      checks: draft.checks,
      promptVersion: REVIEW_PROMPT_VERSION,
      createdAt: this.now(),
    }
    this.repo.recordReview(review)
    return ok(`需求评审 v${reviewVersion}：${draft.verdict}；${draft.summary}`, review)
  }

  cancel(input: { reqId: string; by: string; reason: string }): OperationResult {
    const requirement = this.repo.getRequirement(input.reqId)
    if (!requirement) return fail('not_found', `未找到需求 ${input.reqId}`)
    if (isTerminal(requirement.status)) {
      return fail('terminal', `需求 ${input.reqId} 已处于终态 ${requirement.status}`)
    }
    this.repo.dismissPendingFor(input.reqId, '需求已取消', this.now())
    this.repo.recordCancellation({
      reqId: input.reqId,
      cancelledBy: input.by,
      reason: input.reason,
      now: this.now(),
    })
    return ok(`已取消需求 ${input.reqId}；身份、版本、批准与交付记录保留`)
  }

  stop(input: { reqId: string; by: string; reason: string }): OperationResult {
    const requirement = this.repo.getRequirement(input.reqId)
    if (!requirement) return fail('not_found', `未找到需求 ${input.reqId}`)
    if (isTerminal(requirement.status)) {
      return fail('terminal', `需求 ${input.reqId} 已处于终态 ${requirement.status}`)
    }
    const now = this.now()
    this.repo.recordStop({
      requirementId: input.reqId,
      requestedBy: input.by,
      reason: input.reason || '未说明',
      requestedAt: now,
    })
    this.repo.dismissPendingFor(input.reqId, `停止请求（${input.by}）`, now)
    this.repo.setStatus(
      input.reqId,
      'blocked',
      `停止请求：${input.reason || '未说明'}（${input.by}）`,
    )
    this.settleStopIfQuiet(input.reqId)
    const settled = this.repo.stop(input.reqId)?.settledAt ?? ''
    return ok(`已请求停止需求 ${input.reqId}；待执行请求已撤销，在途 Agent 会被取消`, {
      settled: Boolean(settled),
      settledAt: settled,
    })
  }

  settleStopIfQuiet(reqId: string): void {
    if (!this.repo.activeStop(reqId)) return
    if (
      this.repo.requestsFor(reqId).some((request) => ['pending', 'claimed'].includes(request.state))
    )
      return
    const plan = this.repo.latestTaskPlan(reqId)
    if (plan && this.repo.taskRuns(reqId, plan.planVersion).some((run) => run.state === 'running'))
      return
    this.repo.markStopSettled(reqId, this.now())
  }

  private resumeStoppedAdvance(input: {
    reqId: string
    action: 'analyze' | 'plan' | 'advance' | 'verify'
    by: string
    reason?: string
  }): void {
    if (input.action !== 'advance' || !this.repo.activeStop(input.reqId)) return
    this.repo.resumeStop({
      requirementId: input.reqId,
      resumedBy: input.by,
      reason: input.reason !== undefined && input.reason !== '' ? input.reason : '显式恢复执行',
      resumedAt: this.now(),
    })
  }

  private planChangeGuard(input: {
    reqId: string
    action: 'analyze' | 'plan' | 'advance' | 'verify'
    confirmPlanChange?: boolean
    reason?: string
  }): OperationResult | null {
    if (input.action !== 'plan') return null
    const requirement = this.repo.getRequirement(input.reqId)
    const latestPlan = this.repo.latestTaskPlan(input.reqId)
    const current =
      requirement !== null &&
      latestPlan !== null &&
      latestPlan.requirementVersion === requirement.versions.length
    const frozen = current ? this.repo.planApproval(input.reqId, latestPlan.planVersion) : null
    if (!frozen) return null
    if (input.confirmPlanChange !== true) {
      return fail(
        'plan_frozen',
        `需求 ${input.reqId} 的任务包 v${latestPlan?.planVersion ?? 0} 已批准并冻结；修改任务包需要所有者显式许可并说明原因`,
      )
    }
    if (input.reason === undefined || input.reason.trim() === '') {
      return fail('reason_required', '修改已批准任务包必须说明原因，便于审计')
    }
    return null
  }

  private resolveAdvanceOperation(
    input: { reqId: string; action: 'analyze' | 'plan' | 'advance' | 'verify' },
    requirement: Requirement,
  ): { ok: true; planVersion: number } | { ok: false; result: OperationResult } {
    const latestPlan = this.repo.latestTaskPlan(input.reqId)
    const planCurrent =
      latestPlan !== null && latestPlan.requirementVersion === requirement.versions.length
    if (latestPlan && !planCurrent && input.action === ACTION_VERIFY) {
      return {
        ok: false,
        result: fail(
          'stale_requirement',
          `任务包 v${latestPlan.planVersion} 依据需求 v${latestPlan.requirementVersion}，当前是 ${requirement.versions.length}；需要重新生成任务包`,
        ),
      }
    }
    const authorization = this.requirementAuthorization(input.reqId)
    if (authorization.status !== 'authorized') {
      const message =
        authorization.status === 'stale'
          ? `需求 ${input.reqId} 的授权已过期：${authorization.reason}`
          : `需求 ${input.reqId} 尚未获得系统准入或人类批准；不能自动进入研发`
      return {
        ok: false,
        result: fail(
          authorization.status === 'stale' ? 'authorization_stale' : 'admission_required',
          message,
        ),
      }
    }
    if (!latestPlan && input.action === ACTION_VERIFY) {
      return {
        ok: false,
        result: fail('plan_missing', `需求 ${input.reqId} 尚无任务包，不能开始验证`),
      }
    }

    if (input.action === ACTION_VERIFY && latestPlan) {
      const missing = this.missingDeliveryTasks(input.reqId, latestPlan)
      if (missing.length > 0) {
        return {
          ok: false,
          result: fail('not_delivered', `仍有任务未交付，不能开始独立测试：${missing.join('、')}`),
        }
      }
    }
    return { ok: true, planVersion: planCurrent ? latestPlan.planVersion : 0 }
  }

  private missingDeliveryTasks(reqId: string, plan: TaskPlan): string[] {
    const artifacts = this.repo.taskArtifacts(reqId, plan.planVersion)
    return plan.tasks
      .filter((task) => !artifacts.some((artifact) => artifact.taskId === task.taskId))
      .map((task) => task.taskId)
  }

  requestOperation(input: {
    reqId: string
    action: 'analyze' | 'plan' | 'advance' | 'verify'
    by: string
    source: string
    confirmPlanChange?: boolean
    reason?: string
  }): OperationResult {
    const requirement = this.repo.getRequirement(input.reqId)
    if (!requirement) return fail('not_found', `未找到需求 ${input.reqId}`)
    if (isTerminal(requirement.status)) {
      return fail('terminal', `需求 ${input.reqId} 已处于终态 ${requirement.status}，不能再排队`)
    }
    this.resumeStoppedAdvance(input)
    const frozen = this.planChangeGuard(input)
    if (frozen) return frozen
    let planVersion = 0
    if (input.action === 'advance' || input.action === ACTION_VERIFY) {
      const resolved = this.resolveAdvanceOperation(input, requirement)
      if (!resolved.ok) return resolved.result
      planVersion = resolved.planVersion
    } else if (input.action === 'plan' && this.repo.latestAnalysis(input.reqId) === null) {
      return fail('analysis_missing', `需求 ${input.reqId} 尚无分析结论`)
    }
    try {
      const source = requestSource(input)
      const { request, created } = this.repo.recordRequest({
        requestId: `rq-${randomUUID()}`,
        reqId: input.reqId,
        project: this.config.project,
        planVersion,
        action: input.action,
        requestedBy: input.by,
        source,
        now: this.now(),
      })
      return ok(
        created
          ? `已受理${input.action}请求 ${request.requestId}（需求 ${input.reqId}）；宿主会持久推进`
          : `需求 ${input.reqId} 已有待执行的 ${request.action} 请求 ${request.requestId}，未重复排队`,
        requestView(request),
      )
    } catch (error) {
      const code = error instanceof RuleViolationError ? error.code : 'rule_violation'
      return fail(code, errorMessage(error))
    }
  }

  retryTask(input: {
    reqId: string
    planVersion: number
    taskId: string
    by: string
    source: string
  }): OperationResult {
    const eligibility = this.retryEligibility(input.reqId, input.planVersion, input.taskId)
    if (!eligibility.ok) return fail(eligibility.code, eligibility.message)
    const queued = this.requestOperation({
      reqId: input.reqId,
      action: 'advance',
      by: input.by,
      source: `${input.source}:retry:${input.taskId}`,
    })
    if (!queued.ok) return queued
    return ok(`已受理任务 ${input.taskId} 的重试：${queued.message}`, {
      ...(asRecord(queued.data) ?? {}),
      taskId: input.taskId,
    })
  }

  requeue(input: { reqId: string; by: string; source: string }): OperationResult {
    const requirement = this.repo.getRequirement(input.reqId)
    if (!requirement) return fail('not_found', `未找到需求 ${input.reqId}`)
    const decision = this.retryDecisionFor(input.reqId)
    if (!decision.allowed) return fail('retry_not_allowed', decision.reason)
    const queued = this.requestOperation({
      reqId: input.reqId,
      action: 'advance',
      by: input.by,
      source: `${input.source}:requeue`,
    })
    if (!queued.ok) return queued
    return ok(`已重新排队执行需求 ${input.reqId}：${queued.message}`, queued.data)
  }

  retryDecisionFor(reqId: string): { allowed: boolean; reason: string } {
    const requirement = this.repo.getRequirement(reqId)
    if (!requirement) return { allowed: false, reason: `未找到需求 ${reqId}` }
    if (this.repo.activeStop(reqId)) {
      return { allowed: false, reason: '需求已被主动停止；恢复需要显式决定' }
    }
    const plan = this.repo.latestTaskPlan(reqId)
    const requests = this.repo.requestsFor(reqId)
    const runs = plan ? this.repo.taskRuns(reqId, plan.planVersion) : []
    const delivered = plan ? this.repo.taskArtifacts(reqId, plan.planVersion).length : 0
    return retryDecision({
      status: requirement.status,
      blockedReason: requirement.blockedReason,
      remainingRounds: this.remainingFailureRounds(reqId),
      activeRequest: requests.some(
        (request) => request.state === 'pending' || request.state === 'claimed',
      ),
      runningTasks: runs.filter((run) => run.state === TASK_RUN_RUNNING).length,
      awaitingInputTasks: runs.filter((run) => run.state === TASK_RUN_AWAITING_USER).length,
      authorized: this.requirementAuthorization(reqId).status === 'authorized',
      delivered,
      total: plan?.tasks.length ?? 0,
    })
  }

  private retryEligibility(
    reqId: string,
    planVersion: number,
    taskId: string,
  ):
    | { ok: true; plan: TaskPlan; task: PlannedTask; run: TaskRun; remainingRounds: number }
    | { ok: false; code: string; message: string } {
    const requirement = this.repo.getRequirement(reqId)
    if (!requirement) return { ok: false, code: 'not_found', message: `未找到需求 ${reqId}` }
    if (isTerminal(requirement.status)) {
      return {
        ok: false,
        code: 'terminal',
        message: `需求 ${reqId} 已处于终态 ${requirement.status}`,
      }
    }
    const plan = this.repo.latestTaskPlan(reqId)
    if (!plan) return { ok: false, code: 'plan_missing', message: `需求 ${reqId} 尚无任务包` }
    if (plan.planVersion !== planVersion) {
      return {
        ok: false,
        code: 'stale_plan',
        message: `任务包 v${planVersion} 不是最新版本（最新 v${plan.planVersion}）；刷新后再重试`,
      }
    }
    if (plan.requirementVersion !== requirement.versions.length) {
      return {
        ok: false,
        code: 'stale_requirement',
        message: `任务包 v${plan.planVersion} 依据需求 v${plan.requirementVersion}，当前是 v${requirement.versions.length}；需重新规划与批准`,
      }
    }
    const authorization = this.requirementAuthorization(reqId)
    if (authorization.status !== 'authorized') {
      return {
        ok: false,
        code: 'plan_not_approved',
        message: `任务包尚未获得授权：${authorization.reason}`,
      }
    }
    const task = plan.tasks.find((candidate) => candidate.taskId === taskId)
    if (!task) return { ok: false, code: 'task_missing', message: `任务包内没有任务 ${taskId}` }
    if (this.repo.taskArtifact(reqId, plan.planVersion, taskId)) {
      return {
        ok: false,
        code: 'already_delivered',
        message: `任务 ${taskId} 已有交付产物，不能重试`,
      }
    }
    const run = this.repo
      .taskRuns(reqId, plan.planVersion)
      .find((candidate) => candidate.taskId === taskId)
    if (!run) {
      return { ok: false, code: 'not_failed', message: `任务 ${taskId} 尚未运行，不能重试` }
    }
    if (![TASK_RUN_FAILED, TASK_RUN_BLOCKED, TASK_RUN_AWAITING_USER].includes(run.state)) {
      return {
        ok: false,
        code: 'not_failed',
        message: `任务 ${taskId} 当前状态是 ${run.state}，不是失败状态`,
      }
    }
    const active = this.repo
      .requestsFor(reqId)
      .find((request) => request.state === 'pending' || request.state === 'claimed')
    if (active) {
      return {
        ok: false,
        code: 'busy',
        message: `需求 ${reqId} 已有待执行或执行中的 ${active.action} 请求 ${active.requestId}；等待结束后再重试`,
      }
    }

    const next = executionOrder(plan).find(
      (candidate) => !this.repo.taskArtifact(reqId, plan.planVersion, candidate),
    )
    if (next !== taskId) {
      return {
        ok: false,
        code: 'predecessor_pending',
        message: `任务 ${next ?? '（无）'} 尚未交付，不能重试后续任务 ${taskId}`,
      }
    }
    return { ok: true, plan, task, run, remainingRounds: this.remainingFailureRounds(reqId) }
  }

  /** 额度限制已取消：失败轮次永不阻断，返回值只用于展示。 */
  remainingFailureRounds(_reqId: string): number {
    return Number.POSITIVE_INFINITY
  }

  /**
   * 单一自动排队入口：正常推进、可安全重试的阻塞与瞬态失败共用候选判定、退避和请求身份。
   */
  autoQueueRequests(now = this.now()): string[] {
    const at = Date.parse(now)
    const queued: string[] = []
    for (const requirement of this.repo.listRequirements(this.config.project)) {
      if (requirement.status === PLAN_PROPOSED) this.autoApprovePlan(requirement.reqId)
      const decision = autoQueueDecision(this.autoQueueFacts(requirement, at))
      if (!decision) continue
      if (this.recordAutoQueueRequest(requirement, decision, now)) queued.push(requirement.reqId)
    }
    return queued
  }

  private autoQueueFacts(requirement: Requirement, now: number): AutoQueueFacts {
    const requests = this.repo.requestsFor(requirement.reqId)
    const plan = this.repo.latestTaskPlan(requirement.reqId)
    const rounds = this.repo.failureRounds(requirement.reqId)
    const latestRound = rounds[rounds.length - 1]
    const latest = requests[0]
    let attempts = 0
    let lastCreatedAt = 0
    for (const request of requests) {
      if (autoRetryAttempt(request.source) === null) continue
      attempts += 1
      lastCreatedAt = Math.max(lastCreatedAt, Date.parse(request.createdAt) || 0)
    }
    return {
      autoAdvance: this.config.autoAdvance,
      status: requirement.status,
      blockedReason: requirement.blockedReason,
      requirementVersion: requirement.versions.length,
      versionCreatedAt: requirement.versions[requirement.versions.length - 1]?.createdAt ?? '',
      terminal: isTerminal(requirement.status),
      activeStop: this.repo.activeStop(requirement.reqId) !== null,
      inFlight: requests.some((request) => ['pending', 'claimed'].includes(request.state)),
      sideEffectPending: this.sideEffectPending(requirement.reqId),
      sessionBusy:
        requirement.status === AWAITING_DEV_SESSION &&
        !this.sessionRouting.idleForRequirement(requirement.reqId, requirement.versions.length),
      latestFailureStage: latestRound?.stage ?? null,
      latestFailureAt: latestRound?.occurredAt ?? '',
      lastActivityAt: this.lastActivityAt(requests, plan),
      authorized: this.requirementAuthorization(requirement.reqId).status === 'authorized',
      planVersion: plan?.planVersion ?? 0,
      planCurrent: plan !== null && plan.requirementVersion === requirement.versions.length,
      latestRequest: latest
        ? {
            action: latest.action,
            state: latest.state,
            detail: latest.detail,
            resolvedAt: latest.resolvedAt,
            planVersion: latest.planVersion,
          }
        : null,
      retryAttempts: attempts,
      lastRetryCreatedAt: lastCreatedAt,
      now,
    }
  }

  private sideEffectPending(reqId: string): boolean {
    const pending = new Set([
      'applying',
      'applied_pending_verify',
      'verifying',
      'rolling_back',
      'recovery_unknown',
    ])
    return this.repo.deploymentStore
      .deploymentIntentsForRequirement(reqId, 50)
      .some((intent) => pending.has(intent.state))
  }

  private lastActivityAt(
    requests: readonly ServiceRequestRecord[],
    plan: TaskPlan | null,
  ): string | null {
    let latest = ''
    for (const request of requests) {
      if (request.resolvedAt && request.resolvedAt > latest) latest = request.resolvedAt
    }
    if (!plan) return latest === '' ? null : latest
    for (const run of this.repo.taskRuns(plan.requirementId, plan.planVersion)) {
      if (run.updatedAt && run.updatedAt > latest) latest = run.updatedAt
    }
    return latest === '' ? null : latest
  }

  private recordAutoQueueRequest(
    requirement: Requirement,
    decision: AutoQueueDecision,
    now: string,
  ): boolean {
    try {
      this.repo.recordRequest({
        requestId: `rq-${randomUUID()}`,
        reqId: requirement.reqId,
        project: this.config.project,
        planVersion: decision.planVersion,
        action: decision.action,
        requestedBy: decision.retry ? 'system:auto-retry' : 'coordinator:auto-advance',
        source: decision.retry ? autoRetrySource(decision.attempt) : 'auto-advance',
        now,
      })
      return true
    } catch {
      return false
    }
  }

  private admitRequirement(
    reqId: string,
  ): { ok: true; admitted: boolean; decision: AdmissionDecision } | { ok: false; message: string } {
    const requirement = this.repo.getRequirement(reqId)
    if (!requirement) return { ok: false, message: `未找到需求 ${reqId}` }
    const decision = admissionDecisionOf({ config: this.config, repo: this.repo }, requirement)
    const latest = this.repo.latestAdmission(reqId, requirement.versions.length)
    const decisionName = decision.admit ? 'admit' : 'block'
    if (!latest || latest.decision !== decisionName || latest.code !== decision.code) {
      this.repo.recordAdmission({
        requirementId: reqId,
        requirementVersion: requirement.versions.length,
        decision,
        decidedBy: 'system:admission',
        createdAt: this.now(),
      })
    }
    return { ok: true, admitted: decision.admit, decision }
  }

  /** 客户决定入口：模型工具不暴露。 */
  resolveCommitment(input: CommitmentDecisionInput): OperationResult {
    return resolveCommitment({ repo: this.repo, owner: this.config.owner }, input)
  }

  admissionDecision(reqId: string): AdmissionDecision | null {
    return admissionDecisionFor({ config: this.config, repo: this.repo }, reqId)
  }

  private currentAdmission(reqId: string): ReturnType<Repository['latestAdmission']> {
    const requirement = this.repo.getRequirement(reqId)
    if (!requirement) return null
    const admission = this.repo.latestAdmission(reqId, requirement.versions.length)
    return admission?.decision === 'admit' ? admission : null
  }

  /** 执行授权：人工批准与系统准入的统一判定，看板与服务入口共用。 */
  requirementAuthorization(reqId: string): RequirementAuthorizationView {
    const requirement = this.repo.getRequirement(reqId)
    if (!requirement) {
      return { status: 'missing', authorization: null, reason: `未找到需求 ${reqId}` }
    }
    const plan = this.repo.latestTaskPlan(reqId)
    return resolveRequirementAuthorization({
      requirementVersion: requirement.versions.length,
      plan,
      approval: plan
        ? (this.repo.planApproval(reqId, plan.planVersion) ?? this.repo.latestPlanApproval(reqId))
        : this.repo.latestPlanApproval(reqId),
      admission: this.repo.latestAdmission(reqId),
    })
  }

  runVerificationCheck(
    reqId: string,
    label: string,
    caller?: { readonly sessionId?: string; readonly attemptId?: string },
  ): Promise<VerificationCheckOutcome> {
    return this.verificationChecks.run(reqId, label, caller)
  }

  get verificationTool(): VerificationCheckRegistry {
    return this.verificationChecks
  }

  readonly progress = new ProgressTracker()
  private async openAgent(request: AgentOpenRequest): Promise<AgentSession> {
    if (typeof this.runner.open !== 'function') {
      throw new Error('宿主运行器没有原生子 Agent open 入口；拒绝用顶层角色会话冒充研发会话')
    }
    const session = await this.runner.open(request)
    return withProgressTracking(session, request.reqId, this.progress)
  }

  /**
   * 需求阶段的自动批准：程序按已落库材料判定，来源固定为 system:approval，
   * 模型与工具不能给出或改写这个来源。
   */
  autoApprovePlan(reqId: string): OperationResult {
    const outcome = autoApprovalOutcome(this.repo, reqId)
    if (!outcome.ok) return fail('auto_approval_refused', outcome.message)
    return this.approvePlan({ ...outcome.data, by: 'system:approval' })
  }

  approvePlan(input: {
    reqId: string
    planVersion: number
    by: string
    source: string
  }): OperationResult {
    const requirement = this.repo.getRequirement(input.reqId)
    if (!requirement) return fail('not_found', `未找到需求 ${input.reqId}`)
    if (isTerminal(requirement.status))
      return fail('terminal', `需求已处于终态 ${requirement.status}`)
    const plan = this.repo.taskPlan(input.reqId, input.planVersion)
    if (!plan) return fail('plan_missing', `需求 ${input.reqId} 没有任务包 v${input.planVersion}`)
    try {
      validateTaskPlan(plan)
    } catch (error) {
      return fail(
        'plan_invalid',
        `任务包 v${plan.planVersion} 不满足当前硬性规则：${errorMessage(error)}`,
      )
    }
    const boundary = [
      ...outsideActiveSource(plan, this.config.activeRoots),
      ...unknownPackages(plan, this.existingPackages(), this.config.allowNewPackages),
    ]
    if (boundary.length > 0) {
      return fail(
        'plan_out_of_boundary',
        `任务包越过活动工程边界，不能批准：${boundary
          .map((violation) => `${violation.taskId}.${violation.field}=${violation.value}`)
          .join('；')}`,
      )
    }
    const latestVersion = requirement.versions.length
    if (plan.requirementVersion !== latestVersion) {
      return fail(
        'stale_requirement',
        `任务包 v${plan.planVersion} 依据需求 v${plan.requirementVersion}，当前需求是 v${latestVersion}；请重新规划后再批准`,
      )
    }
    const review = this.repo.planReview(input.reqId, plan.planVersion)
    if (review !== null) {
      const planSha = sha256OfText(JSON.stringify(plan))
      if (review.planSha256 !== planSha || review.requirementVersion !== latestVersion) {
        return fail(
          'plan_review_stale',
          `任务包 v${plan.planVersion} 的实现前评审已过期（任务包或需求版本发生变化）；请重新生成任务包并评审`,
        )
      }
      if (
        !existsSync(review.reportPath) ||
        sha256OfText(readFileSync(review.reportPath, 'utf8')) !== review.reportSha256
      ) {
        return fail('plan_review_invalid', '实现前评审证据文件缺失或摘要不一致；不能批准')
      }
      if (review.verdict !== 'pass') {
        return fail(
          'plan_review_blocked',
          `实现前评审阻断：${planReviewBlocking(review.reportJson)}`,
        )
      }
    }
    const approval = {
      requirementId: input.reqId,
      planVersion: input.planVersion,
      approvedBy: input.by,
      approvedAt: this.now(),
      source: input.source,
    }
    bindAuthorization(plan, approval)
    this.repo.recordPlanApproval(approval)
    this.repo.setStatus(input.reqId, APPROVED)
    return ok(
      `已记录需求 ${input.reqId} 的任务包 v${input.planVersion} 批准（依据需求 v${plan.requirementVersion}）`,
      {
        authorizationSource: authorizationSourceOf(approval),
        tasks: plan.tasks.map((task) => task.taskId),
      },
    )
  }

  grant(input: { reqId: string; by: string }): OperationResult {
    const requirement = this.repo.getRequirement(input.reqId)
    if (!requirement) return fail('not_found', `未找到需求 ${input.reqId}`)
    const count = this.repo.appendGrant(input.reqId, input.by, this.now())
    if (requirement.status === 'blocked') {
      this.repo.setStatus(
        input.reqId,
        APPROVED,
        `已追加第 ${count} 次失败轮次授权（累计不清零），恢复推进`,
      )
    }
    return ok(`已为需求 ${input.reqId} 追加第 ${count} 次失败轮次授权（累计不清零）`, {
      grants: count,
    })
  }

  recoverInterrupted(now = this.now()): {
    interruptedRequests: string[]
    migratedUnknown: number
    discardedWorkspaces: string[]
  } {
    const migratedUnknown = this.repo.migrateLegacyUnknown(now)
    const requests = this.repo.failClaimedOnRestart(now)
    const discarded: string[] = []
    for (const request of requests) {
      if (request.action === 'analyze') {
        const requirement = this.repo.getRequirement(request.reqId)
        if (requirement && !isTerminal(requirement.status)) {
          this.repo.setStatus(
            request.reqId,
            ANALYSIS_FAILED,
            `宿主中断：分析子 Agent 结果待核对（${now}）`,
          )
          this.requestOperation({
            reqId: request.reqId,
            action: 'analyze',
            by: 'system:recovery',
            source: 'system:analysis-recovery',
            reason: '宿主中断后核对已接受的子 Agent 结果',
          })
        }
        continue
      }
      const plan = this.repo.latestTaskPlan(request.reqId)
      if (!plan) continue
      for (const task of plan.tasks) {
        const dir = workspaceDir(this.config, request.reqId, plan.planVersion, task.taskId)
        if (!existsSync(dir)) continue
        rmSync(dir, { recursive: true, force: true })
        discarded.push(dir)
      }
      this.repo.setStatus(
        request.reqId,
        'blocked',
        `上一次执行被宿主中断（${now}）：一次性工作副本已丢弃，可重新执行`,
      )
    }
    return {
      interruptedRequests: requests.map((request) => request.requestId),
      migratedUnknown,
      discardedWorkspaces: discarded,
    }
  }

  private readonly requeuedAdvances = new Set<string>()

  /** 重启恢复后把被宿主中断的自动推进重新排队，避免状态停在 blocked。 */
  requeueBlockedRecoveredAdvances(): string[] {
    if (!this.config.autoAdvance) return []
    const requeued: string[] = []
    for (const requirement of this.repo.listRequirements(this.config.project)) {
      if (requirement.status !== BLOCKED || !requirement.blockedReason.includes('宿主中断'))
        continue
      if (this.requeuedAdvances.has(requirement.reqId)) continue
      if (this.repo.latestAnalysis(requirement.reqId) === null) continue
      this.requeuedAdvances.add(requirement.reqId)
      this.repo.setStatus(requirement.reqId, SPECIFIED, '宿主重启后已恢复，自动推进重新排队')
      this.requestOperation({
        reqId: requirement.reqId,
        action: 'advance',
        by: 'system:recovery',
        source: 'system:recovery-advance',
        reason: '宿主重启恢复后重新排队自动推进',
      })
      requeued.push(requirement.reqId)
    }
    return requeued
  }

  async recoverInterruptedSubagentAnalyses(): Promise<string[]> {
    return await recoverInterruptedSubagents({
      repo: this.repo,
      config: this.config,
      executionPlan: this.executionPlan,
      publisher: this.recoveredAnalysisPublisher,
      now: () => this.now(),
      requeueAdvance: (reqId) => {
        this.requestOperation({
          reqId,
          action: 'advance',
          by: 'system:recovery',
          source: 'system:recovery-advance',
          reason: '宿主重启恢复后重新排队自动推进',
        })
      },
      claimRecovery: (reqId, phase) =>
        this.repo.lineage.claimRecovery(reqId, phase, SESSION_RECOVERY_OWNER, this.now()),
    })
  }

  async buildCandidate(input: {
    reqId: string
    by: string
    version?: string
  }): Promise<OperationResult> {
    return await this.candidatePipeline.buildCandidate(input)
  }

  accept(input: {
    reqId: string
    by: string
    source: string
    artifactSha256?: string
  }): OperationResult {
    return this.candidatePipeline.accept(input)
  }

  private candidateIdentity(
    plan: TaskPlan,
    artifacts: ReturnType<Repository['taskArtifacts']>,
  ): string {
    const ordered = plan.tasks.map((task) => {
      const artifact = artifacts.find((candidate) => candidate.taskId === task.taskId)
      if (!artifact) throw new RuleViolationError(`任务 ${task.taskId} 缺少交付产物`)
      return artifact
    })
    return candidateIdentityOf({
      planVersion: plan.planVersion,
      requirementVersion: plan.requirementVersion,
      baselineCommit: ordered[0]?.baselineCommit ?? '',
      candidateHashes: ordered.map((artifact) => artifact.candidateSha256),
    })
  }

  requirementView(requirement: Requirement): unknown {
    return buildRequirementView(this.repo, {
      candidateIdentityOf: this.candidateIdentity.bind(this),
      requestView,
      requirement,
      remainingFailureRounds: this.remainingFailureRounds.bind(this),
    })
  }

  async impact(reqId: string, options: { explain?: boolean } = {}): Promise<OperationResult> {
    const requirement = this.repo.getRequirement(reqId)
    if (!requirement) return fail('not_found', `未找到需求 ${reqId}`)

    const plans = this.repo.taskPlans(reqId)
    const approvals = plans.flatMap((plan) => {
      const approval = this.repo.planApproval(reqId, plan.planVersion)
      return approval === null ? [] : [approval]
    })
    const deliveries = plans.flatMap((plan) => this.repo.taskArtifacts(reqId, plan.planVersion))
    const requests: ImpactRequest[] = this.repo.requestsFor(reqId).map((request) => ({
      requestId: request.requestId,
      action: request.action,
      state: request.state,
      planVersion: request.planVersion,
      createdAt: request.createdAt,
    }))

    const facts = buildImpactFacts({
      requirement,
      analyses: this.repo.analyses(reqId),
      plans,
      approvals,
      deliveries,
      requests,
    })
    const explain = options.explain === true
    const result = await explainImpactFacts(
      facts,
      explain ? { explain: true, agent: this.impactExplainAgent(reqId) } : {},
    )
    return ok(
      `需求 ${reqId} 影响摘要：${facts.state}（已过期 ${facts.summary.staleItems} 项，待核对 ${facts.summary.pendingItems} 项）；${result.notice}`,
      result,
    )
  }

  private impactExplainAgent(reqId: string): ImpactExplainAgent {
    return {
      run: async (request): Promise<ImpactExplainAgentResponse> => {
        const requirement = this.repo.getRequirement(reqId)
        try {
          const result = await this.runner.run({
            role: AGENT_PRODUCT,
            cwd: this.config.projectPath,
            prompt: request.prompt,
            permission: 'workspace-write',
            timeoutMs: this.config.agent.timeoutSeconds * 1000,
            transcriptPath: join(sessionsDir(this.config), `${reqId}-impact-${randomUUID()}.jsonl`),
            tools: 'none',
            ...(requirement !== null && requirement.source !== ''
              ? { source: requirement.source }
              : {}),
            workKey: `impact:${reqId}`,
            attempt: 1,
            phase: 'impact',
            reqId,
          })
          return {
            status: result.status,
            text: result.text,
            reason: result.reason,
            sessionId: result.sessionId,
            toolCalls: result.toolCalls,
          }
        } catch (error) {
          return {
            status: 'error',
            text: '',
            reason: errorMessage(error),
            sessionId: '',
            toolCalls: [],
          }
        }
      },
    }
  }

  status(reqId?: string): OperationResult {
    if (reqId === undefined || reqId === '') {
      const requirements = this.repo.listRequirements(this.config.project)
      return ok(`项目 ${this.config.project} 共 ${requirements.length} 条需求`, {
        requirements: requirements.map((requirement) => ({
          reqId: requirement.reqId,
          status: requirement.status,
          versions: requirement.versions.length,
          title: requirement.versions[requirement.versions.length - 1]?.text.slice(0, 60) ?? '',
        })),
      })
    }
    const requirement = this.repo.getRequirement(reqId)
    if (!requirement) return fail('not_found', `未找到需求 ${reqId}`)
    return ok(`需求 ${reqId} 状态：${requirement.status}`, this.requirementView(requirement))
  }

  statusBoard(limit?: number, query?: string): StatusBoardView {
    return buildStatusBoard({
      repository: this.repo,
      project: this.config.project,
      limit,
      query,
      remainingFailureRounds: this.remainingFailureRounds.bind(this),
      owner: this.config.owner,
    })
  }

  async reliability(window: ReliabilityWindow) {
    return await reliabilityReport(this.repo, this.config, this.clock, window)
  }

  async opsTick(signal?: AbortSignal): Promise<Awaited<ReturnType<OpsRuntime['tick']>>> {
    return this.ops.tick(signal)
  }

  opsStatus(eventId?: string): OperationResult {
    if (eventId !== undefined && eventId !== '') {
      const detail = this.ops.detail(eventId)
      if (!detail) return fail('not_found', `未找到运维事件 ${eventId}`)
      return ok(`运维事件 ${eventId}`, detail)
    }
    return ok('运维事件与统计', {
      summary: this.ops.summary(),
      events: this.ops.list(),
    })
  }

  opsDecide(input: {
    eventId: string
    decision: 'approve' | 'decline'
    by: string
    source: string
    reason?: string
  }): OperationResult {
    return this.ops.decide(input)
  }

  opsClose(input: { eventId: string; by: string; reason: string }): OperationResult {
    return this.ops.close(input)
  }

  opsRequestFix(input: { eventId: string; by: string; source: string }): OperationResult {
    return this.ops.requestFix(input)
  }

  requirementDetail(reqId: string): OperationResult {
    const requirement = this.repo.getRequirement(reqId)
    if (!requirement) return fail('not_found', `未找到需求 ${reqId}`)
    const view = asRecord(this.requirementView(requirement)) ?? {}
    const committedSha = this.repo.latestCommit(reqId)?.candidateSha256 ?? ''
    const plan = this.repo.latestTaskPlan(reqId)
    const artifacts = plan ? this.repo.taskArtifacts(reqId, plan.planVersion) : []
    const runs = plan ? this.repo.taskRuns(reqId, plan.planVersion) : []
    const delivered = new Set(artifacts.map((artifact) => artifact.taskId))
    const progress = deliveryProgress(plan, delivered, runs)
    const requests = this.repo.requestsFor(reqId)
    const evidence = requirementEvidence({
      admissions: this.repo
        .admissionsFor(reqId)
        .filter((record) => record.requirementVersion === requirement.versions.length),
      commits: this.repo.commitsFor(reqId),
    })
    const detail = {
      ...view,
      ...requirementDetailExtras(this.repo, reqId),
      analysisProgress: this.analysisProgress(requirement),
      latestPlan: plan,
      artifacts,
      admission: evidence.admission,
      commit: evidence.commit
        ? {
            ...evidence.commit,
            commitMessage: formatCommitMessage(evidence.commit.commitMessage),
          }
        : null,
      acceptanceRecord: this.repo.acceptance(reqId),
      businessReview: plan
        ? this.repo.businessReviewForCandidate(
            reqId,
            plan.planVersion,
            committedSha !== ''
              ? committedSha
              : plan.tasks.every((task) => delivered.has(task.taskId))
                ? this.candidateIdentity(plan, artifacts)
                : '',
          )
        : null,
      candidateBuild: plan ? this.repo.candidateBuild(reqId, plan.planVersion) : null,
      deployment: plan ? this.repo.deployment(reqId, plan.planVersion) : null,
      archivedDeliveries: plan
        ? plan.tasks.flatMap((task) =>
            this.repo.archivedArtifacts(reqId, plan.planVersion, task.taskId).map((entry) => ({
              taskId: task.taskId,
              ...entry,
            })),
          )
        : [],
      progress,
      activeRequests: requests.filter(
        (request) => request.state === 'pending' || request.state === 'claimed',
      ).length,
      stopRequested: Boolean(this.repo.activeStop(requirement.reqId)),
    }
    return ok(`需求 ${reqId} 详情`, { ...detail, data: detail })
  }

  showPlan(reqId: string, planVersion?: number): OperationResult {
    const requirement = this.repo.getRequirement(reqId)
    if (!requirement) return fail('not_found', `未找到需求 ${reqId}`)
    const plan =
      planVersion === undefined
        ? this.repo.latestTaskPlan(reqId)
        : this.repo.taskPlan(reqId, planVersion)
    if (!plan) return fail('plan_missing', `需求 ${reqId} 没有对应任务包`)
    const approval = this.repo.planApproval(reqId, plan.planVersion)
    return ok(`需求 ${reqId} 任务包 v${plan.planVersion}`, {
      plan,
      authorization: authorizePlan(plan, approval),
      analysis: this.repo.latestAnalysis(reqId),
    })
  }

  evidence(reqId: string): OperationResult {
    const requirement = this.repo.getRequirement(reqId)
    if (!requirement) return fail('not_found', `未找到需求 ${reqId}`)
    const plan = this.repo.latestTaskPlan(reqId)
    if (!plan) return fail('plan_missing', `需求 ${reqId} 没有任务包`)
    const artifacts = this.repo.taskArtifacts(reqId, plan.planVersion)
    const evidence = plan.tasks.map((task) => ({
      taskId: task.taskId,
      artifact: artifacts.find((artifact) => artifact.taskId === task.taskId) ?? null,
      files: this.repo.evidence(reqId, plan.planVersion, task.taskId),
    }))
    return ok(`需求 ${reqId} 交付证据（任务包 v${plan.planVersion}）`, {
      planVersion: plan.planVersion,
      evidence,
      acceptance: this.repo.acceptance(reqId),
      candidate: this.repo.candidate(reqId, plan.planVersion),
    })
  }

  listRequests(reqId?: string): OperationResult {
    const requests =
      reqId !== undefined && reqId !== ''
        ? this.repo.requestsFor(reqId)
        : this.repo.pendingRequests(this.config.project)
    return ok(`共 ${requests.length} 条操作请求`, { requests: requests.map(requestView) })
  }

  async executeRequest(
    request: ServiceRequestRecord,
    signal: AbortSignal,
  ): Promise<{ state: 'done' | 'failed'; detail: string }> {
    const outcome = await this.dispatchRequest(request, signal)
    return { state: outcome.state, detail: outcome.detail }
  }

  private async dispatchRequest(
    request: ServiceRequestRecord,
    signal: AbortSignal,
  ): Promise<{ state: 'done' | 'failed'; detail: string }> {
    const requirement = this.repo.getRequirement(request.reqId)
    if (!requirement) return { state: 'failed', detail: `未找到需求 ${request.reqId}` }
    if (isTerminal(requirement.status)) {
      return { state: 'failed', detail: `需求已处于终态 ${requirement.status}` }
    }
    if (request.action === 'analyze') {
      return this.executionPlan.executeAnalysis(
        request.reqId,
        signal,
        analysisModeOf(request.source),
      )
    }
    if (request.action === 'plan') {
      return this.executionPlan.executeDevPlanning(
        request.reqId,
        signal,
        request.source.includes(':plan-change:'),
      )
    }
    if (request.action === ACTION_VERIFY) {
      const verification = await this.verificationPipeline.executeVerificationBlackBox(
        request.reqId,
        signal,
      )
      if (verification.state === 'repair') {
        if (!this.currentAdmission(request.reqId)) {
          return {
            state: 'failed',
            detail: '需求未准入；旧逐任务执行已停用，请先完成系统准入',
          }
        }
        return this.advancePipeline.executeContinuousAdvance(
          request.reqId,
          signal,
          request.requestId,
        )
      }
      return verification.state === 'done'
        ? { state: 'done' as const, detail: verification.detail }
        : { state: verification.state, detail: verification.detail }
    }
    if (!this.currentAdmission(request.reqId)) {
      return {
        state: 'failed',
        detail: '需求未准入；旧逐任务执行已停用，请先完成系统准入',
      }
    }
    return this.advancePipeline.executeContinuousAdvance(request.reqId, signal, request.requestId)
  }

  private async reviewPlan(
    requirement: Requirement,
    analysis: RequirementAnalysis,
    plan: TaskPlan,
    signal: AbortSignal,
  ): Promise<{ state: 'done'; review: PlanReview } | { state: 'failed'; detail: string }> {
    let feedback = ''
    let lastMalformed = ''
    let review: PlanReview | null = null
    let lastSession = ''
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const started = Date.now()
      const transcript = join(
        sessionsDir(this.config),
        `${requirement.reqId}-plan-review-v${plan.planVersion}-r${attempt}.jsonl`,
      )
      const result = await this.runner.run({
        role: AGENT_VERIFY,
        cwd: this.config.projectPath,
        prompt: planReviewPrompt({ requirement, analysis, plan }) + feedback,
        permission: 'workspace-write',
        timeoutMs: this.config.agent.timeoutSeconds * 1000,
        transcriptPath: transcript,
        signal,
        tools: 'none',
        source: requirement.source,
        workKey: `plan-review:${requirement.reqId}:v${plan.planVersion}`,
        attempt,
        phase: 'plan-review',
        reqId: requirement.reqId,
      })
      this.charge(requirement.reqId, started)
      if (result.status !== 'completed') {
        return {
          state: 'failed',
          detail: `实现前评审未取得可用结论：${result.reason}`,
        }
      }
      lastSession = result.sessionId
      let parsed: PlanReview
      try {
        parsed = parsePlanReview(result.text)
      } catch (error) {
        lastMalformed = errorMessage(error)
        feedback = `\n\n上一次输出无法解析：${lastMalformed}。请重新只输出一个完整 JSON 对象，字段与上面要求一致，scenarios 不得重复。`
        continue
      }
      if (parsed.verdict === 'pass') {
        const coverage = validatePlanCoverage(analysis, parsed)
        if (coverage.length > 0) {
          feedback = `\n\n上一次验证计划没有覆盖以下分析原文，请逐字引用（可附加说明，但不能改写）后重新输出：\n- ${coverage.join('\n- ')}`
          if (attempt < 2) continue
          parsed = { ...parsed, verdict: 'block', blocking: coverage }
        }
      }
      review = parsed
      break
    }
    if (!review) {
      return {
        state: 'failed',
        detail: `实现前评审结果畸形（fail-closed）：${lastMalformed || '连续两次未取得可用结论'}`,
      }
    }
    const result = { sessionId: lastSession }
    const dir = planReviewDir(this.config, requirement.reqId, plan.planVersion)
    mkdirSync(dir, { recursive: true })
    const reportPath = join(dir, 'plan-review.json')
    const planSha256 = sha256OfText(
      JSON.stringify(this.repo.taskPlan(requirement.reqId, plan.planVersion) ?? plan),
    )
    const report = {
      kind: 'plan-review',
      reqId: requirement.reqId,
      planVersion: plan.planVersion,
      requirementVersion: plan.requirementVersion,
      planSha256,
      verdict: review.verdict,
      blocking: review.blocking,
      findings: review.findings,
      summary: review.summary,
      verification_plan: review.verificationPlan,
      sessionId: result.sessionId,
      at: this.now(),
    }
    const reportJson = `${JSON.stringify(report, null, 2)}\n`
    writeFileSync(reportPath, reportJson, 'utf8')
    this.repo.recordPlanReview({
      requirementId: requirement.reqId,
      planVersion: plan.planVersion,
      requirementVersion: plan.requirementVersion,
      planSha256,
      verdict: review.verdict,
      reportJson,
      reportPath,
      reportSha256: sha256OfText(reportJson),
      sessionId: result.sessionId,
      reviewedAt: this.now(),
    })
    return { state: 'done', review }
  }

  private requireAuthorizedPlan(
    reqId: string,
  ):
    | { ok: true; value: { plan: TaskPlan; authorizationSource: string } }
    | { ok: false; result: OperationResult } {
    const requirement = this.repo.getRequirement(reqId)
    if (!requirement) return { ok: false, result: fail('not_found', `未找到需求 ${reqId}`) }
    const plan = this.repo.latestTaskPlan(reqId)
    if (!plan) return { ok: false, result: fail('plan_missing', `需求 ${reqId} 尚无任务包`) }
    if (plan.requirementVersion !== requirement.versions.length) {
      return {
        ok: false,
        result: fail(
          'stale_requirement',
          `任务包 v${plan.planVersion} 依据需求 v${plan.requirementVersion}，当前是 v${requirement.versions.length}；需重新规划与批准`,
        ),
      }
    }
    const authorization = this.requirementAuthorization(reqId)
    if (authorization.status !== 'authorized' || authorization.authorization === null) {
      return {
        ok: false,
        result: fail('plan_not_approved', `任务包尚未获得授权：${authorization.reason}`),
      }
    }
    return {
      ok: true,
      value: { plan, authorizationSource: authorization.authorization.authorizationSource },
    }
  }

  private authorizedPlan(plan: TaskPlan, source: string): TaskPlan {
    return {
      ...plan,
      tasks: plan.tasks.map((task) => ({ ...task, authorizationSource: source })),
    }
  }

  private previousTaskFailure(reqId: string, planVersion: number, taskId: string): string {
    const run = this.repo
      .taskRuns(reqId, planVersion)
      .find((candidate) => candidate.taskId === taskId)
    if (!run || ![TASK_RUN_FAILED, TASK_RUN_BLOCKED, TASK_RUN_AWAITING_USER].includes(run.state)) {
      return ''
    }
    const parts = [`上一次任务运行（${run.state}）：${run.reason || '未记录原因'}`]
    const rounds = this.repo.failureRounds(reqId).slice(-2)
    if (rounds.length > 0) {
      parts.push(
        `已记录失败轮次：${rounds.map((round) => `${round.roundId} ${round.summary}`).join('；')}`,
      )
    }
    const logPath = join(evidenceDir(this.config, reqId, planVersion, taskId), 'formal-test.log')
    if (existsSync(logPath)) {
      const tail = readFileSync(logPath, 'utf8').slice(-2000).trim()
      if (tail) parts.push(`上一次正式测试日志尾部：\n${tail}`)
    }
    return `\n\n${parts.join('\n')}\n请先针对上述失败修复，不要重复同样的失败。`
  }

  private recordRun(
    reqId: string,
    plan: TaskPlan,
    task: PlannedTask,
    outcome: {
      state:
        | typeof TASK_RUN_RUNNING
        | typeof TASK_RUN_DELIVERED
        | typeof TASK_RUN_FAILED
        | typeof TASK_RUN_BLOCKED
        | typeof TASK_RUN_AWAITING_USER
      reason: string
    },
  ): void {
    const { state, reason } = outcome
    this.repo.recordTaskRun({
      requirementId: reqId,
      planVersion: plan.planVersion,
      taskId: task.taskId,
      state,
      reason,
      executedSeconds: 0,
      updatedAt: this.now(),
    })
  }

  private existingPackages(): string[] {
    return existingPackageNames(this.config.projectPath)
  }

  private charge(reqId: string, startedAt: number): void {
    this.repo.chargeBudgetOnce(reqId, startedAt, Date.now())
  }

  directorySummary(): unknown {
    return directorySummaryOf(this.config, this.runner)
  }
}

export { requestView }
export { ACCEPTED, CANCELLED, requirementContext, APPROVED }
