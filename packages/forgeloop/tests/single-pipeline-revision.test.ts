import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { resolveConfig } from '../src/config.js'
import type { RequirementAnalysis } from '../src/domain/requirement.js'
import type { AgentRunResult } from '../src/runtime/agent-runner.js'
import { asyncResult } from './support/runtime.js'
import { candidateIdentityOf } from '../src/domain/delivery.js'
import { buildProjectFacts } from '../src/runtime/board.js'
import {
  sessionRequirementView,
  sessionVerificationHistory,
} from '../src/runtime/execution-views.js'

const PROJECT = 'demo'
const REQ = 'req-revision-pipeline'
const NOW = '2026-11-26T00:00:00.000Z'
const CANDIDATE = 'c'.repeat(64)

let root = ''
let runtime: ForgeLoopRuntime

function makeRuntime(): ForgeLoopRuntime {
  const config = resolveConfig(
    {
      project: PROJECT,
      projectPath: root,
      recordsRoot: join(root, '.forgeloop'),
      owner: 'owner',
      pollSeconds: 3600,
      autoAdvance: true,
      autonomy: { enabled: true, allowCodeCommit: true, commitCheckCommand: [] },
      agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
    },
    root,
  )
  const runner = {
    run(request: { transcriptPath: string }) {
      return asyncResult<AgentRunResult>(() => {
        return {
          status: 'completed',
          text: JSON.stringify({
            technical_solution: { summary: '按状态与时间筛选', approach: ['实现筛选'], risks: [] },
            tasks: [
              {
                task_id: 't1',
                goal: '实现筛选',
                files: ['src/filter.ts'],
                acceptance: '筛选结果与状态一致',
                test_command: ['node', '-e', 'process.exit(0)'],
              },
            ],
          }),
          sessionId: 'session-plan',
          reason: '',
          transcriptPath: request.transcriptPath,
          durationMs: 1,
          toolCalls: [],
        }
      })
    },
  }
  return new ForgeLoopRuntime({ ctx: {}, config, runner })
}

function analysisOf(requirementVersion: number): RequirementAnalysis {
  return {
    analysisVersion: requirementVersion,
    requirementVersion,
    goal: `目标 v${requirementVersion}`,
    scenarios: ['门店按状态筛选订单'],
    businessRules: [],
    exceptions: [],
    nonGoals: [],
    acceptanceCriteria: ['筛选结果与状态一致'],
    clarifications: [],
    createdAt: NOW,
  }
}

function admit(requirementVersion: number): void {
  runtime.repo.recordAdmission({
    requirementId: REQ,
    requirementVersion,
    decision: {
      admit: true,
      code: 'admitted',
      reason: 'ok',
      basis: {
        policyVersion: 'test',
        source: 'test',
        submittedBy: 'owner',
        owner: 'owner',
        project: PROJECT,
        projectPath: root,
        requirementVersion,
        analysisVersion: requirementVersion,
        trustedSource: true,
        allowAnySource: false,
        requireOwner: false,
        codeCommitAllowed: true,
      },
    },
    decidedBy: 'system:admission',
    createdAt: NOW,
  })
}

function planV1(): void {
  runtime.repo.recordTaskPlan({
    taskPlanId: 'plan-1',
    requirementId: REQ,
    project: PROJECT,
    planVersion: 1,
    requirementVersion: 1,
    createdAt: NOW,
    tasks: [
      {
        taskId: 't1',
        goal: '实现筛选',
        files: ['src/filter.ts'],
        acceptance: '筛选完成',
        testCommand: ['node', '-e', 'process.exit(0)'],
        dependsOn: [],
        limits: { limitSeconds: -1, maxFailureRounds: -1 },
        authorizationSource: '',
      },
    ],
  })
}

function seedV1(): void {
  runtime.repo.submit({
    reqId: REQ,
    project: PROJECT,
    text: '门店订单列表支持按状态筛选',
    submittedBy: 'owner',
    source: 'test',
    now: NOW,
  })
  runtime.repo.recordAnalysis({ ...analysisOf(1), reqId: REQ })
  admit(1)
  planV1()
  runtime.repo.recordPlanApproval({
    requirementId: REQ,
    planVersion: 1,
    approvedBy: 'owner',
    approvedAt: NOW,
    source: 'test',
  })
  runtime.repo.recordCodeCandidate({
    requirementId: REQ,
    planVersion: 1,
    candidateVersion: 1,
    candidateSha256: CANDIDATE,
    requirementVersion: 1,
    baselineCommit: 'b'.repeat(40),
    snapshotCommit: 's'.repeat(40),
    diffPath: join(root, 'candidate.diff'),
    diffSha256: 'd'.repeat(64),
    createdAt: NOW,
  })
  runtime.repo.recordVerification({
    requirementId: REQ,
    planVersion: 1,
    candidateSha256: CANDIDATE,
    requirementVersion: 1,
    workspaceSha256: 'w'.repeat(64),
    verdict: 'pass',
    reportJson: '{}',
    reportPath: join(root, 'verification.json'),
    reportSha256: 'r'.repeat(64),
    evidenceDir: root,
    sessionId: 'session-1',
    verifiedAt: NOW,
  })
}

function revise(): void {
  const revised = runtime.revise({
    reqId: REQ,
    text: '门店订单列表支持按状态与时间筛选',
    by: 'owner',
    source: 'test:revise',
  })
  expect(revised.ok, revised.message).toBe(true)
}

function clearPending(): void {
  for (const request of runtime.repo.pendingRequests(PROJECT)) {
    runtime.repo.resolveRequest(request.requestId, 'done', '', NOW)
  }
}

function deliver(planVersion: number, requirementVersion: number) {
  const baselineCommit = 'b'.repeat(40)
  runtime.repo.recordEvidence({
    requirementId: REQ,
    planVersion,
    taskId: 't1',
    baselineCommit,
    workspacePath: root,
    candidatePath: join(root, 'candidate.diff'),
    testLogPath: join(root, 'test.log'),
    reviewPath: join(root, 'review.json'),
    devSession: 'dev',
    reviewSession: 'review',
    recordedAt: NOW,
  })
  runtime.repo.recordTaskArtifact({
    requirementId: REQ,
    planVersion,
    taskId: 't1',
    candidateSha256: CANDIDATE,
    testEvidenceSha256: 'a'.repeat(64),
    reviewSha256: 'b'.repeat(64),
    acceptance: '筛选完成',
    authorizationSource: 'test',
    recordedAt: NOW,
    baselineCommit,
  })
  const identity = candidateIdentityOf({
    planVersion,
    requirementVersion: planVersion,
    baselineCommit,
    candidateHashes: [CANDIDATE],
  })
  const previous = runtime.repo.verification(REQ, 1)
  if (!previous) throw new Error('缺少初始验证')
  runtime.repo.recordVerification({
    ...previous,
    planVersion,
    requirementVersion,
    candidateSha256: identity,
    verifiedAt: '2026-11-26T00:01:00.000Z',
  })
  return identity
}

function sessionView() {
  const requirement = runtime.repo.getRequirement(REQ)
  if (!requirement) throw new Error('缺少需求')
  return sessionRequirementView(runtime.repo, requirement)
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-revision-pipeline-'))
  runtime = makeRuntime()
})

afterEach(() => {
  runtime.close()
  rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('修订后重新分析、准入与同版任务包', () => {
  it('旧交付只在历史中可查，新版待分析时不继承任务、验证或进度', () => {
    seedV1()
    const identity = deliver(1, 1)
    const verified = { candidateSha256: identity, verdict: 'pass', fresh: true }
    expect(runtime.statusBoard().requirements[0]?.verification).toMatchObject(verified)
    expect(runtime.requirementDetail(REQ).data).toMatchObject({ verification: verified })
    expect(sessionView()).toMatchObject({ taskCount: 1, delivered: 1 })
    revise()
    const board = runtime.statusBoard()
    expect(board.requirements[0]).toMatchObject({
      version: 2,
      planVersion: null,
      progress: { total: 0, delivered: 0 },
      verification: null,
      businessReview: null,
    })
    expect(board.tasks).toEqual([])
    expect(runtime.requirementDetail(REQ).data).toMatchObject({
      latestPlan: null,
      plans: [{ planVersion: 1, requirementVersion: 1 }],
      progress: { total: 0, delivered: 0 },
      admission: null,
      approval: null,
      artifacts: [],
      delivered: [],
      verification: null,
      businessReview: null,
    })
    expect(sessionVerificationHistory(runtime.repo, REQ, identity)).toMatchObject([
      { candidateSha256: identity, verdict: 'pass' },
    ])
    expect(runtime.requirementAuthorization(REQ).status).toBe('stale')
  })

  it('按旧方案号仍能读任务与执行过程，默认查询只返回当前修订', () => {
    seedV1()
    deliver(1, 1)
    revise()
    expect(runtime.taskDetail(REQ, 't1').code).toBe('plan_missing')
    expect(runtime.taskExecution({ reqId: REQ, taskId: 't1' }).code).toBe('plan_missing')
    expect(runtime.showPlan(REQ).code).toBe('plan_missing')
    expect(runtime.evidence(REQ).code).toBe('plan_missing')
    expect(runtime.taskDetail(REQ, 't1', 1).data).toMatchObject({ planVersion: 1 })
    expect(runtime.taskExecution({ reqId: REQ, taskId: 't1', planVersion: 1 }).data).toMatchObject({
      planVersion: 1,
    })
    expect(runtime.showPlan(REQ, 1).data).toMatchObject({ plan: { requirementVersion: 1 } })
  })

  it('会话和项目事实不把旧目标与旧任务当成本次修订的工作', () => {
    seedV1()
    deliver(1, 1)
    revise()
    expect(sessionView()).toMatchObject({
      version: 2,
      planVersion: null,
      taskCount: 0,
      delivered: 0,
      approved: false,
      goal: '',
      verification: null,
      material: null,
    })
    const facts = buildProjectFacts({ repository: runtime.repo, project: PROJECT })
    expect(facts.requirements[0]).toMatchObject({
      version: 2,
      planVersion: null,
      taskCount: 0,
      tasks: [],
      goal: '',
    })
  })

  it('候选摘要相同但验证绑定的修订不同时，看板与详情均标为过期', () => {
    seedV1()
    const identity = deliver(1, 2)
    const stale = { candidateSha256: identity, fresh: false }
    expect(runtime.statusBoard().requirements[0]?.verification).toMatchObject(stale)
    expect(runtime.requirementDetail(REQ).data).toMatchObject({ verification: stale })
    expect(sessionView().verification).toBeNull()
  })
  it('修订后先要求当前版本准入，而不是被旧任务包拒绝', () => {
    seedV1()
    revise()
    clearPending()

    expect(runtime.requirementAuthorization(REQ).status).toBe('stale')
    const advance = runtime.requestOperation({
      reqId: REQ,
      action: 'advance',
      by: 'owner',
      source: 'test',
    })
    expect(advance.ok).toBe(false)
    expect(advance.code).toBe('authorization_stale')
  })

  it('旧任务包仍在时，显式验证仍要求当前版本的任务包', () => {
    seedV1()
    revise()
    admit(2)
    clearPending()

    const verify = runtime.requestOperation({
      reqId: REQ,
      action: 'verify',
      by: 'owner',
      source: 'test',
    })
    expect(verify.ok).toBe(false)
    expect(verify.code).toBe('stale_requirement')
  })

  it('当前版本准入授权新规划，不复用旧批准、候选与验证结果', () => {
    seedV1()
    revise()
    runtime.repo.recordAnalysis({ ...analysisOf(2), reqId: REQ })
    admit(2)
    runtime.repo.setStatus(REQ, 'specified', '')
    clearPending()

    const authorization = runtime.requirementAuthorization(REQ)
    expect(authorization.status).toBe('authorized')
    expect(authorization.authorization).toMatchObject({
      kind: 'system-admission',
      requirementVersion: 2,
      planVersion: 0,
    })

    expect(runtime.repo.latestCodeCandidate(REQ, 2)).toBeNull()
    expect(runtime.repo.latestCodeCandidate(REQ, 1)).not.toBeNull()

    const advance = runtime.requestOperation({
      reqId: REQ,
      action: 'advance',
      by: 'owner',
      source: 'test',
    })
    expect(advance.ok, advance.message).toBe(true)
    expect(advance.data).toMatchObject({ planVersion: 0 })

    clearPending()
    expect(runtime.autoQueueRequests(NOW)).toEqual([REQ])
    const [pending] = runtime.repo.pendingRequests(PROJECT)
    expect(pending).toMatchObject({ action: 'advance', planVersion: 0, source: 'auto-advance' })
  })

  it('重新分析并准入后生成绑定当前版本的新任务包', async () => {
    seedV1()
    runtime.repo.recordCommit({
      requirementId: REQ,
      planVersion: 1,
      candidateSha256: CANDIDATE,
      commitSha: 'd'.repeat(40),
      commitMessage: 'feat(test): earlier revision',
      checkCommand: ['node', 'check'],
      checkLogPath: 'check.log',
      checkSha256: 'a'.repeat(64),
      files: ['src/filter.ts'],
      committedAt: NOW,
    })
    revise()
    runtime.repo.recordAnalysis({ ...analysisOf(2), reqId: REQ })
    admit(2)
    runtime.repo.setStatus(REQ, 'specified', '')
    clearPending()

    const queued = runtime.requestOperation({
      reqId: REQ,
      action: 'plan',
      by: 'owner',
      source: 'test',
    })
    expect(queued.ok, queued.message).toBe(true)
    const claimed = runtime.repo.claimNextRequest('tester', new Date().toISOString())
    if (!claimed) throw new Error('缺少待执行的计划请求')
    const planned = await runtime.executeRequest(claimed, new AbortController().signal)
    expect(planned.state, planned.detail).toBe('done')
    expect(runtime.repo.latestTaskPlan(REQ)?.requirementVersion).toBe(2)
    expect(runtime.repo.latestTaskPlan(REQ)?.planVersion).toBe(2)
    expect(runtime.statusBoard().requirements[0]?.progress.delivered).toBe(0)
    const identity = deliver(2, 2)
    const verification = { candidateSha256: identity, fresh: true }
    expect(runtime.statusBoard().requirements[0]).toMatchObject({
      version: 2,
      planVersion: 2,
      verification,
      progress: { total: 1, delivered: 1 },
    })
    expect(runtime.requirementDetail(REQ).data).toMatchObject({
      latestPlan: { requirementVersion: 2, planVersion: 2 },
      commit: null,
      verification,
    })
    expect(sessionView().verification?.candidateSha256).toBe(identity)
    expect(runtime.showPlan(REQ, 1).data).toMatchObject({ analysis: { requirementVersion: 1 } })
  })

  it('修订后旧批准不能单独授权新版本', () => {
    seedV1()
    revise()
    clearPending()

    const authorization = runtime.requirementAuthorization(REQ)
    expect(authorization.status).toBe('stale')
    expect(authorization.authorization).toBeNull()
  })
})
