import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { resolveConfig, type RawConfig } from '../src/config.js'
import { autoRetrySource, MAX_AUTO_RETRIES } from '../src/domain/auto-retry.js'
import { FAILURE_VERIFICATION } from '../src/domain/counting.js'
import { autoQueueDecision, type AutoQueueFacts } from '../src/domain/auto-queue.js'
import { requireValue } from './support/runtime.js'

const PROJECT = 'testproj'
const REQ = 'req-single-pipeline'

let dir = ''
let runtime: ForgeLoopRuntime
let clock = new Date('2026-11-25T00:00:00.000Z')

const T0 = '2026-11-25T00:00:00.000Z'

function makeRuntime(overrides: RawConfig = {}): ForgeLoopRuntime {
  const config = resolveConfig(
    {
      project: PROJECT,
      projectPath: dir,
      recordsRoot: join(dir, '.forgeloop'),
      pollSeconds: 1,
      agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
      autoAdvance: true,
      ...overrides,
    },
    dir,
  )
  return new ForgeLoopRuntime({ ctx: {}, config, now: () => clock })
}

function admit(reqId = REQ, requirementVersion = 1): void {
  runtime.repo.recordAdmission({
    requirementId: reqId,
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
        projectPath: dir,
        requirementVersion,
        analysisVersion: requirementVersion,
        trustedSource: true,
        allowAnySource: false,
        requireOwner: false,
        codeCommitAllowed: true,
      },
    },
    decidedBy: 'system:admission',
    createdAt: T0,
  })
}

function recordPlan(planVersion = 1, requirementVersion = 1): void {
  runtime.repo.recordTaskPlan({
    taskPlanId: `plan-${REQ}-${planVersion}`,
    requirementId: REQ,
    project: PROJECT,
    planVersion,
    requirementVersion,
    createdAt: T0,
    tasks: [
      {
        taskId: 'a',
        goal: '实现',
        files: ['docs/a.md'],
        acceptance: '完成',
        testCommand: ['node', '-e', 'process.exit(0)'],
        dependsOn: [],
        limits: { limitSeconds: -1, maxFailureRounds: -1 },
        authorizationSource: '',
      },
    ],
  })
}

function seed(reqId = REQ): void {
  runtime.repo.submit({
    reqId,
    project: PROJECT,
    text: '收敛自动排队',
    submittedBy: 'owner',
    source: 'test',
    now: T0,
  })
}

function seedBlocked(reason = '正式测试失败'): void {
  seed()
  admit()
  recordPlan()
  runtime.repo.recordFailureRound(REQ, {
    roundId: 'round-1',
    stage: FAILURE_VERIFICATION,
    summary: '失败',
    occurredAt: T0,
  })
  runtime.repo.setStatus(REQ, 'blocked', reason)
}

function pendingSources(): string[] {
  return runtime.repo.pendingRequests(PROJECT).map((request) => request.source)
}

function recordAutoRequest(attempt: number, at: string): void {
  const { request } = runtime.repo.recordRequest({
    requestId: `rq-auto-${attempt}`,
    reqId: REQ,
    project: PROJECT,
    planVersion: 1,
    action: 'advance',
    requestedBy: 'system:auto-retry',
    source: autoRetrySource(attempt),
    now: at,
  })
  runtime.repo.resolveRequest(request.requestId, 'done', '', at)
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-single-pipeline-'))
  clock = new Date(T0)
  runtime = makeRuntime()
})

afterEach(() => {
  runtime.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

const NOW_MS = Date.parse('2026-11-25T00:00:00.000Z')

function factsOf(overrides: Partial<AutoQueueFacts> = {}): AutoQueueFacts {
  return {
    autoAdvance: true,
    status: 'specified',
    blockedReason: '',
    requirementVersion: 1,
    versionCreatedAt: T0,
    terminal: false,
    activeStop: false,
    inFlight: false,
    sideEffectPending: false,
    sessionBusy: false,
    latestFailureStage: null,
    latestFailureAt: '',
    lastActivityAt: null,
    authorized: true,
    planVersion: 1,
    planCurrent: true,
    latestRequest: null,
    retryAttempts: 0,
    lastRetryCreatedAt: 0,
    now: NOW_MS,
    ...overrides,
  }
}

describe('自动排队判定（纯函数）', () => {
  it('关闭自动推进、终态、停止、在途、副作用与会话占用都不排队', () => {
    for (const overrides of [
      { autoAdvance: false },
      { terminal: true },
      { activeStop: true },
      { inFlight: true },
      { sideEffectPending: true },
      { sessionBusy: true },
      { status: 'awaiting_clarification' },
    ]) {
      expect(autoQueueDecision(factsOf(overrides)), JSON.stringify(overrides)).toBeNull()
    }
  })

  it('人工决定的阻塞与不可重试阶段的阻塞不排队', () => {
    expect(
      autoQueueDecision(factsOf({ status: 'blocked', blockedReason: '需求争议：范围不清' })),
    ).toBeNull()
    expect(
      autoQueueDecision(factsOf({ status: 'blocked', latestFailureStage: 'user_acceptance' })),
    ).toBeNull()
  })

  it('可重试阻塞在退避窗口之后排队，超过上限不再排队', () => {
    const blocked = factsOf({
      status: 'blocked',
      latestFailureStage: 'verification',
      latestFailureAt: T0,
      planVersion: 1,
      now: NOW_MS + 10_000,
    })
    expect(autoQueueDecision(blocked)).toBeNull()
    const due = autoQueueDecision({ ...blocked, now: NOW_MS + 31_000 })
    expect(due).toMatchObject({ action: 'advance', retry: true, attempt: 1 })
    expect(autoQueueDecision({ ...blocked, retryAttempts: 20, now: NOW_MS + 31_000 })).toBeNull()
  })

  it('瞬态失败按原动作重排，致命失败不排', () => {
    const transient = factsOf({
      latestRequest: {
        action: 'analyze',
        state: 'failed',
        detail: '执行异常：socket hang up；按失败收口，可重新执行',
        resolvedAt: T0,
        planVersion: 0,
      },
      now: NOW_MS + 31_000,
    })
    expect(autoQueueDecision(transient)).toMatchObject({ action: 'analyze', retry: true })
    expect(
      autoQueueDecision({
        ...transient,
        latestRequest: {
          action: 'advance',
          state: 'failed',
          detail: '执行异常：spawn npm ENOENT；按失败收口',
          resolvedAt: T0,
          planVersion: 0,
        },
      }),
    ).toBeNull()
  })

  it('非瞬态失败的分析请求也按原动作重排，其它动作仍然挡住', () => {
    const analyzeFailed = factsOf({
      latestRequest: {
        action: 'analyze',
        state: 'failed',
        detail: '执行异常：自动评审未完成；按失败收口，可重新执行',
        resolvedAt: T0,
        planVersion: 0,
      },
      now: NOW_MS + 31_000,
    })
    expect(autoQueueDecision(analyzeFailed)).toMatchObject({ action: 'analyze', retry: true })
    const request = analyzeFailed.latestRequest
    if (request === null) throw new Error('fixture 缺少失败请求')
    expect(
      autoQueueDecision({
        ...analyzeFailed,
        latestRequest: { ...request, action: 'advance' },
      }),
    ).toBeNull()
  })

  it('正常推进要求已授权，过期任务包按无任务包处理', () => {
    expect(autoQueueDecision(factsOf({ authorized: false }))).toBeNull()
    expect(
      autoQueueDecision(factsOf({ status: 'blocked', authorized: false, now: NOW_MS + 31_000 })),
    ).toBeNull()
    expect(autoQueueDecision(factsOf({ planCurrent: false, planVersion: 2 }))).toMatchObject({
      action: 'advance',
      retry: false,
      planVersion: 0,
    })
  })
})

describe('单一自动排队入口', () => {
  it('失败轮次额度不阻断自动排队', () => {
    expect(runtime.remainingFailureRounds(REQ)).toBe(Number.POSITIVE_INFINITY)
  })

  it('正常推进、阻塞重试与瞬态重排都由 autoQueueRequests 产生', () => {
    seed()
    admit()
    recordPlan()
    runtime.repo.setStatus(REQ, 'specified')
    expect(runtime.autoQueueRequests('2026-11-25T00:00:00.000Z')).toEqual([REQ])
    const [request] = runtime.repo.pendingRequests(PROJECT)
    expect(request).toMatchObject({ action: 'advance', source: 'auto-advance', planVersion: 1 })
  })

  it('autoAdvance=false 时不产生任何自动请求', () => {
    runtime.close()
    runtime = makeRuntime({ autoAdvance: false })
    seed()
    admit()
    recordPlan()
    runtime.repo.setStatus(REQ, 'specified')
    expect(runtime.autoQueueRequests('2026-11-25T00:00:00.000Z')).toEqual([])
    expect(runtime.repo.pendingRequests(PROJECT)).toEqual([])
  })

  it('阻塞重试从 30 秒起退避，未到时间不排队', () => {
    seedBlocked()
    expect(runtime.autoQueueRequests('2026-11-25T00:00:10.000Z')).toEqual([])
    expect(runtime.autoQueueRequests('2026-11-25T00:00:31.000Z')).toEqual([REQ])
    expect(pendingSources()).toEqual([autoRetrySource(1)])
  })

  it('连续阻塞重试按指数退避并保留累计失败记录', () => {
    seedBlocked()
    expect(runtime.autoQueueRequests('2026-11-25T00:00:31.000Z')).toEqual([REQ])
    const claimed = runtime.repo.claimNextRequest('owner', '2026-11-25T00:00:32.000Z')
    runtime.repo.resolveRequest(
      requireValue(claimed).requestId,
      'done',
      '',
      '2026-11-25T00:00:33.000Z',
    )
    expect(runtime.autoQueueRequests('2026-11-25T00:01:20.000Z')).toEqual([])
    expect(runtime.autoQueueRequests('2026-11-25T00:02:10.000Z')).toEqual([REQ])
    expect(runtime.repo.failureRounds(REQ)).toHaveLength(1)
  })

  it('连续 20 次自动重试后不再排队', () => {
    seedBlocked()
    for (let attempt = 1; attempt <= MAX_AUTO_RETRIES; attempt += 1) {
      recordAutoRequest(attempt, `2026-11-25T00:${String(attempt).padStart(2, '0')}:00.000Z`)
    }
    expect(runtime.autoQueueRequests('2026-11-26T00:00:00.000Z')).toEqual([])
  })

  it('待人工决定、澄清、取消与终态都不自动推进', () => {
    seedBlocked('需求争议：等待客户决定')
    expect(runtime.autoQueueRequests('2026-11-26T00:00:00.000Z')).toEqual([])

    runtime.repo.setStatus(REQ, 'awaiting_clarification', '待澄清')
    expect(runtime.autoQueueRequests('2026-11-26T00:00:00.000Z')).toEqual([])

    runtime.repo.setStatus(REQ, 'cancelled', '取消')
    expect(runtime.autoQueueRequests('2026-11-26T00:00:00.000Z')).toEqual([])
  })

  it('已有在途请求或活动停止时不排队', () => {
    seedBlocked()
    runtime.repo.recordRequest({
      requestId: 'rq-inflight',
      reqId: REQ,
      project: PROJECT,
      planVersion: 1,
      action: 'advance',
      requestedBy: 'owner',
      source: 'manual',
      now: T0,
    })
    expect(runtime.autoQueueRequests('2026-11-26T00:00:00.000Z')).toEqual([])

    runtime.repo.resolveRequest('rq-inflight', 'done', '', T0)
    runtime.repo.recordStop({
      requirementId: REQ,
      requestedBy: 'owner',
      reason: '停止',
      requestedAt: T0,
    })
    expect(runtime.autoQueueRequests('2026-11-26T00:00:00.000Z')).toEqual([])
  })

  it('瞬态失败请求经同一入口重排并占用同一退避额度', () => {
    seed()
    admit()
    recordPlan()
    runtime.repo.setStatus(REQ, 'specified')
    const { request } = runtime.repo.recordRequest({
      requestId: 'rq-failed',
      reqId: REQ,
      project: PROJECT,
      planVersion: 1,
      action: 'advance',
      requestedBy: 'coordinator:auto-advance',
      source: 'auto-advance',
      now: T0,
    })
    runtime.repo.resolveRequest(
      request.requestId,
      'failed',
      '执行异常：fetch failed；按失败收口，可重新执行',
      '2026-11-25T00:00:05.000Z',
    )
    expect(runtime.autoQueueRequests('2026-11-25T00:00:10.000Z')).toEqual([])
    expect(runtime.autoQueueRequests('2026-11-25T00:00:36.000Z')).toEqual([REQ])
    expect(pendingSources()).toEqual([autoRetrySource(1)])
  })

  it('分析失败后重试成功时按最新请求自动派发研发', () => {
    seed()
    admit()
    runtime.repo.setStatus(REQ, 'specified')
    const { request: failed } = runtime.repo.recordRequest({
      requestId: 'rq-analyze-failed',
      reqId: REQ,
      project: PROJECT,
      planVersion: 0,
      action: 'analyze',
      requestedBy: 'system:analysis-retry',
      source: 'system:analysis-retry',
      now: '2026-11-30T06:59:29.095Z',
    })
    runtime.repo.resolveRequest(
      failed.requestId,
      'failed',
      '分析结果畸形：分析字段 problem.phenomenon 必须是非空字符串',
      '2026-11-30T07:07:47.125Z',
    )
    const { request: completed } = runtime.repo.recordRequest({
      requestId: 'rq-analyze-done',
      reqId: REQ,
      project: PROJECT,
      planVersion: 0,
      action: 'analyze',
      requestedBy: 'system:analysis-retry',
      source: 'system:analysis-retry',
      now: '2026-11-30T07:07:49.191Z',
    })
    runtime.repo.resolveRequest(
      completed.requestId,
      'done',
      '分析 v1 完成；系统准入通过，等待协调器自动排入研发',
      '2026-11-30T07:17:25.262Z',
    )

    expect(runtime.autoQueueRequests('2026-11-30T07:17:30.000Z')).toEqual([REQ])
    const pending = runtime.repo.pendingRequests(PROJECT)
    expect(pending).toHaveLength(1)
    expect(pending[0]).toMatchObject({
      action: 'advance',
      source: 'auto-advance',
      planVersion: 0,
    })
    expect(runtime.autoQueueRequests('2026-11-30T07:17:35.000Z')).toEqual([])
    expect(runtime.repo.pendingRequests(PROJECT)).toHaveLength(1)
    expect(runtime.repo.requestsFor(REQ)).toContainEqual(
      expect.objectContaining({
        requestId: failed.requestId,
        state: 'failed',
        detail: '分析结果畸形：分析字段 problem.phenomenon 必须是非空字符串',
      }),
    )
  })

  it('较新请求本身不可自动重试时仍阻断自动派发', () => {
    seed()
    admit()
    runtime.repo.setStatus(REQ, 'specified')
    const { request: completed } = runtime.repo.recordRequest({
      requestId: 'rq-analyze-done',
      reqId: REQ,
      project: PROJECT,
      planVersion: 0,
      action: 'analyze',
      requestedBy: 'system:analysis-retry',
      source: 'system:analysis-retry',
      now: '2026-11-30T06:59:29.095Z',
    })
    runtime.repo.resolveRequest(
      completed.requestId,
      'done',
      '分析 v1 完成；系统准入通过，等待协调器自动排入研发',
      '2026-11-30T07:07:47.125Z',
    )
    const { request: failed } = runtime.repo.recordRequest({
      requestId: 'rq-analyze-failed',
      reqId: REQ,
      project: PROJECT,
      planVersion: 0,
      action: 'analyze',
      requestedBy: 'system:analysis-retry',
      source: 'system:analysis-retry',
      now: '2026-11-30T07:07:49.191Z',
    })
    runtime.repo.resolveRequest(
      failed.requestId,
      'failed',
      '分析结果畸形：分析字段 problem.phenomenon 必须是非空字符串',
      '2026-11-30T07:17:25.262Z',
    )

    expect(runtime.autoQueueRequests('2026-11-30T07:17:30.000Z')).toEqual([])
    expect(runtime.repo.pendingRequests(PROJECT)).toEqual([])
  })

  it('副作用未核对完成时不自动推进', () => {
    seed()
    admit()
    recordPlan()
    runtime.repo.setStatus(REQ, 'specified')
    runtime.repo.deploymentStore.recordDeploymentIntent({
      intentId: 'dep-1',
      project: PROJECT,
      targetId: 'target-a',
      requirementId: REQ,
      artifactSha256: 'a'.repeat(64),
      artifactPath: '/tmp/app.tgz',
      artifactVersion: '1.0.0',
      source: 'test',
      approval: 'auto',
      state: 'applied_pending_verify',
      createdAt: T0,
      updatedAt: T0,
    })
    expect(runtime.autoQueueRequests('2026-11-26T00:00:00.000Z')).toEqual([])
  })
})
