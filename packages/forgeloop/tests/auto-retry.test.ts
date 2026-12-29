import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { resolveConfig, type RawConfig } from '../src/config.js'
import {
  FAILURE_BUSINESS_REVIEW,
  FAILURE_USER_ACCEPTANCE,
  FAILURE_VERIFICATION,
  type FailureStage,
} from '../src/domain/counting.js'
import { MAX_AUTO_RETRIES, autoRetrySource } from '../src/domain/auto-retry.js'
import {
  AUTO_RETRY_SOURCE,
  autoRetryAttempt,
  autoRetryDelayMs,
  humanBlockedReason,
  retryableFailureStage,
} from '../src/domain/auto-retry.js'
import { requireValue } from './support/runtime.js'
const PROJECT = 'testproj'
const REQ = 'req-auto-retry'

let dir = ''
let runtime: ForgeLoopRuntime
let clock = new Date('2026-11-03T00:00:00.000Z')

function makeRuntime(overrides: RawConfig = {}): ForgeLoopRuntime {
  const config = resolveConfig(
    {
      project: PROJECT,
      projectPath: dir,
      recordsRoot: join(dir, '.forgeloop'),
      pollSeconds: 1,
      autoAdvance: true,
      agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
      ...overrides,
    },
    dir,
  )
  return new ForgeLoopRuntime({ ctx: {}, config, now: () => clock })
}

function seedBlocked(
  stage: FailureStage = FAILURE_VERIFICATION,
  at = '2026-11-03T00:00:00.000Z',
  reason = '失败',
): void {
  runtime.repo.submit({
    reqId: REQ,
    project: PROJECT,
    text: '自动重试',
    submittedBy: 'owner',
    source: 'test',
    now: '2026-11-03T00:00:00.000Z',
  })
  runtime.repo.recordTaskPlan({
    taskPlanId: `plan-${REQ}-1`,
    requirementId: REQ,
    project: PROJECT,
    planVersion: 1,
    requirementVersion: 1,
    createdAt: '2026-11-03T00:00:00.000Z',
    tasks: [
      {
        taskId: 'a',
        goal: '写实现',
        files: ['docs/a.md'],
        acceptance: 'a 完成',
        testCommand: ['node', '-e', 'process.exit(0)'],
        dependsOn: [],
        limits: { limitSeconds: -1, maxFailureRounds: -1 },
        authorizationSource: '',
      },
    ],
  })
  runtime.repo.recordPlanApproval({
    requirementId: REQ,
    planVersion: 1,
    approvedBy: 'owner',
    approvedAt: '2026-11-03T00:00:01.000Z',
    source: 'test',
  })
  runtime.repo.recordFailureRound(REQ, {
    roundId: 'round-1',
    stage,
    summary: '失败',
    occurredAt: at,
  })
  runtime.repo.setStatus(REQ, 'blocked', reason)
}

function pendingSource(): string {
  return runtime.repo.pendingRequests(PROJECT)[0]?.source ?? ''
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-auto-retry-'))
  runtime = makeRuntime()
})

afterEach(() => {
  runtime.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('automatic retry of blocking failures', () => {
  it.each([
    [FAILURE_VERIFICATION, '测试未通过（context_overflow）：缺少本次验证结论'],
    [FAILURE_VERIFICATION, '测试未通过（test_error）：maximum context length exceeded'],
    [FAILURE_BUSINESS_REVIEW, "Input exceeds the model's token context limit"],
    [FAILURE_BUSINESS_REVIEW, 'context_overflow: upstream timeout'],
  ] as const)('does not requeue %s after an exhausted context: %s', (stage, reason) => {
    seedBlocked(stage, undefined, reason)
    const failures = runtime.repo.failureRounds(REQ)
    expect(runtime.autoQueueRequests('2026-11-03T00:01:00.000Z')).toEqual([])
    expect(runtime.autoQueueRequests('2026-11-04T00:00:00.000Z')).toEqual([])
    expect(runtime.repo.pendingRequests(PROJECT)).toEqual([])
    expect(runtime.repo.failureRounds(REQ)).toEqual(failures)
  })

  it('still retries a transport timeout during business review exactly once after backoff', () => {
    seedBlocked(FAILURE_BUSINESS_REVIEW, undefined, '业务终审失败：upstream timeout')
    expect(runtime.autoQueueRequests('2026-11-03T00:00:29.000Z')).toEqual([])
    expect(runtime.autoQueueRequests('2026-11-03T00:00:30.000Z')).toEqual([REQ])
    expect(runtime.autoQueueRequests('2026-11-04T00:00:00.000Z')).toEqual([])
    expect(pendingSource()).toBe(autoRetrySource(1))
  })

  it('requeues a retryable block only after the first backoff', () => {
    seedBlocked()
    expect(runtime.autoQueueRequests('2026-11-03T00:00:10.000Z')).toEqual([])
    expect(runtime.autoQueueRequests('2026-11-03T00:01:00.000Z')).toEqual([REQ])
    expect(pendingSource()).toBe(autoRetrySource(1))
  })

  it('backs off longer on consecutive automatic retries', () => {
    seedBlocked()
    clock = new Date('2026-11-03T00:01:00.000Z')
    expect(runtime.autoQueueRequests('2026-11-03T00:01:00.000Z')).toEqual([REQ])
    const claimed = runtime.repo.claimNextRequest('owner', '2026-11-03T00:01:01.000Z')
    runtime.repo.resolveRequest(
      requireValue(claimed).requestId,
      'done',
      '',
      '2026-11-03T00:01:02.000Z',
    )
    clock = new Date('2026-11-03T00:01:30.000Z')
    expect(runtime.autoQueueRequests('2026-11-03T00:01:30.000Z')).toEqual([])
    clock = new Date('2026-11-03T00:02:10.000Z')
    expect(runtime.autoQueueRequests('2026-11-03T00:02:10.000Z')).toEqual([REQ])
  })

  it('stops after the automatic retry limit', () => {
    seedBlocked()
    for (let attempt = 1; attempt <= MAX_AUTO_RETRIES; attempt += 1) {
      const { request } = runtime.repo.recordRequest({
        requestId: `rq-retry-${attempt}`,
        reqId: REQ,
        project: PROJECT,
        planVersion: 1,
        action: 'advance',
        requestedBy: 'system:auto-retry',
        source: autoRetrySource(attempt),
        now: `2026-11-03T00:${String(attempt).padStart(2, '0')}:00.000Z`,
      })
      runtime.repo.resolveRequest(
        request.requestId,
        'done',
        '',
        `2026-11-03T00:${String(attempt).padStart(2, '0')}:30.000Z`,
      )
    }
    expect(runtime.autoQueueRequests('2026-11-04T00:00:00.000Z')).toEqual([])
  })

  it('leaves blocks that need a business decision to the owner', () => {
    seedBlocked(FAILURE_USER_ACCEPTANCE)
    expect(runtime.autoQueueRequests('2026-11-04T00:00:00.000Z')).toEqual([])
  })

  it('leaves requirement disputes and clarifications out of automatic retry', () => {
    seedBlocked(
      FAILURE_VERIFICATION,
      '2026-11-03T00:00:00.000Z',
      '独立测试阻断（requirement_dispute）：范围不清',
    )
    expect(runtime.autoQueueRequests('2026-11-04T00:00:00.000Z')).toEqual([])
  })

  it('does not retry a stopped requirement', () => {
    seedBlocked()
    runtime.repo.recordStop({
      requirementId: REQ,
      requestedBy: 'owner',
      reason: '暂停',
      requestedAt: '2026-11-03T00:00:05.000Z',
    })
    expect(runtime.autoQueueRequests('2026-11-04T00:00:00.000Z')).toEqual([])
  })

  it('does not queue a second request while one is pending', () => {
    seedBlocked()
    expect(runtime.autoQueueRequests('2026-11-03T00:01:00.000Z')).toEqual([REQ])
    expect(runtime.autoQueueRequests('2026-11-03T00:05:00.000Z')).toEqual([])
  })
})

describe('auto retry source and stage helpers', () => {
  it('parses only well-formed retry sources', () => {
    expect(autoRetryAttempt(autoRetrySource(3))).toBe(3)
    expect(autoRetryAttempt('owner:manual')).toBeNull()
    expect(autoRetryAttempt(autoRetrySource(0))).toBeNull()
    expect(autoRetryAttempt(`${AUTO_RETRY_SOURCE}:abc`)).toBeNull()
    expect(autoRetryAttempt(`${AUTO_RETRY_SOURCE}:1.5`)).toBeNull()
  })

  it('limits retryable stages and detects human-blocked reasons', () => {
    expect(retryableFailureStage(FAILURE_VERIFICATION)).toBe(true)
    expect(retryableFailureStage(FAILURE_USER_ACCEPTANCE)).toBe(false)
    expect(humanBlockedReason('需求争议：等待客户确认')).toBe(true)
    expect(humanBlockedReason('授权额度已用尽')).toBe(true)
    expect(humanBlockedReason('transient network error')).toBe(false)
    expect(humanBlockedReason('业务验收未取得结论（上下文超限，context_overflow）：输入过长')).toBe(
      true,
    )
    expect(
      humanBlockedReason('测试未通过（context_overflow）：业务验收未取得结论（上下文超限）'),
    ).toBe(true)
    expect(humanBlockedReason('测试未通过（context_length_exceeded）：输入过长')).toBe(true)
  })

  it('does not treat verification blocking text with incidental keywords as a human block', () => {
    const blocked =
      '测试未通过（test_error）：必过场景缺少本次验收（acceptance）检查：用户查看判定前后，需求状态、任务包、准入与授权记录均无变化'
    expect(humanBlockedReason(blocked)).toBe(false)
    expect(humanBlockedReason('测试未通过（requirement_dispute）：需求歧义：验收标准不清')).toBe(
      true,
    )
  })

  it('treats a dev turn timeout as an automatic block, not a human block', () => {
    const timedOut =
      '研发回合超时：原生子 Agent 超过 1500 秒上限，已取消；现场保留，未交付改动已保存到 /tmp/x/checkpoint-a1.diff，可继续修复'
    expect(humanBlockedReason(timedOut)).toBe(false)
    expect(
      humanBlockedReason('研发回合被停止：原生子 Agent 因停止请求被取消；回合未正常完成；现场保留'),
    ).toBe(false)
    expect(humanBlockedReason('需求已取消')).toBe(true)
  })

  it('auto-retries a dev turn timeout block after the first backoff', () => {
    seedBlocked(
      undefined,
      '2026-11-03T00:00:00.000Z',
      '研发回合超时：原生子 Agent 超过 1500 秒上限，已取消；现场保留，未交付改动已保存到 /tmp/x/checkpoint-a1.diff，可继续修复',
    )
    expect(runtime.autoQueueRequests('2026-11-03T00:00:10.000Z')).toEqual([])
    expect(runtime.autoQueueRequests('2026-11-03T00:01:00.000Z')).toEqual([REQ])
    expect(pendingSource()).toBe(autoRetrySource(1))
  })

  it('backs off exponentially and caps the delay', () => {
    expect(autoRetryDelayMs(0)).toBe(30_000)
    expect(autoRetryDelayMs(1)).toBe(60_000)
    expect(autoRetryDelayMs(6)).toBe(30 * 60_000)
    expect(autoRetryDelayMs(MAX_AUTO_RETRIES)).toBe(30 * 60_000)
  })
})
