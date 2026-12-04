import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { Coordinator } from '../src/runtime/coordinator.js'
import { resolveConfig } from '../src/config.js'
import { projectDir } from '../src/config.js'
import { autoRetrySource } from '../src/domain/auto-retry.js'
import type { TaskPlan } from '../src/domain/task-plan.js'
import type { OperationResult } from '../src/runtime/operation-result.js'
import { asyncResult } from './support/runtime.js'

let dir = ''
let runtime: ForgeLoopRuntime
let coordinators: Coordinator[] = []

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function first<T>(items: readonly T[]): T {
  const item = items[0]
  if (item === undefined) throw new Error('期望至少一条记录')
  return item
}

function submittedReqId(result: OperationResult): string {
  if (!result.ok) throw new Error(result.message)
  if (!isRecord(result.data) || typeof result.data['reqId'] !== 'string') {
    throw new Error('提交需求未返回 reqId')
  }
  return result.data['reqId']
}

function makeRuntime(autoAdvance = false): ForgeLoopRuntime {
  const config = resolveConfig(
    {
      project: 'testproj',
      projectPath: dir,
      recordsRoot: join(dir, '.forgeloop'),
      pollSeconds: 3600,
      agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
      formalTestTimeoutSeconds: 30,
      maxTaskAttempts: 2,
      // 默认不限失败轮次；这里显式给每份授权 3 轮，保留额度用尽的判定语义。
      failureRoundsPerGrant: 3,
      // 这些用例验证未准入需求的排队与推进；放开来源会改变准入结论。
      autonomy: { allowAnySource: false },
      autoAdvance,
    },
    dir,
  )
  return new ForgeLoopRuntime({ ctx: {}, config })
}

function makeCoordinator(): Coordinator {
  const coordinator = new Coordinator({ runtime, pollSeconds: 3600 })
  coordinators.push(coordinator)
  return coordinator
}

function submit(): string {
  const result = runtime.submit({ text: '协调器测试', by: 'owner', source: 'test' })
  expect(result.ok, result.message).toBe(true)
  return submittedReqId(result)
}

function plan(reqId: string): TaskPlan {
  return {
    taskPlanId: `plan-${reqId}-1`,
    requirementId: reqId,
    project: 'testproj',
    planVersion: 1,
    requirementVersion: 1,
    createdAt: '2026-10-23T00:00:01.000Z',
    tasks: [
      {
        taskId: 't1',
        goal: '写文档',
        files: ['packages/forgeloop/README.md'],
        acceptance: '文档存在',
        testCommand: ['node', '-e', 'process.exit(0)'],
        dependsOn: [],
        limits: { limitSeconds: 60, maxFailureRounds: 2 },
        authorizationSource: '',
      },
      {
        taskId: 't2',
        goal: '补测试',
        files: ['packages/forgeloop/tests/coordinator.md'],
        acceptance: '测试存在',
        testCommand: ['node', '-e', 'process.exit(0)'],
        dependsOn: ['t1'],
        limits: { limitSeconds: 60, maxFailureRounds: 2 },
        authorizationSource: '',
      },
    ],
  }
}

function approveWithPlan(reqId: string): void {
  const value = plan(reqId)
  runtime.repo.recordTaskPlan(value)
  runtime.repo.recordPlanApproval({
    requirementId: reqId,
    planVersion: 1,
    approvedBy: 'owner',
    approvedAt: '2026-10-23T00:00:02.000Z',
    source: 'test',
  })
  runtime.repo.setStatus(reqId, 'approved')
}

function deliverAll(reqId: string): void {
  for (const taskId of ['t1', 't2']) {
    runtime.repo.recordTaskArtifact({
      requirementId: reqId,
      planVersion: 1,
      taskId,
      candidateSha256: `c-${taskId}`,
      testEvidenceSha256: `t-${taskId}`,
      reviewSha256: `r-${taskId}`,
      acceptance: '达成',
      authorizationSource: `plan-approval:${reqId}:v1:owner`,
      recordedAt: '2026-10-23T00:00:03.000Z',
      baselineCommit: 'abc',
    })
  }
}

function autoAdvanceScan(now?: string): void {
  runtime.autoQueueRequests(now)
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-coordinator-'))
  runtime = makeRuntime()
  coordinators = []
})

afterEach(async () => {
  for (const coordinator of coordinators) await coordinator.stop()
  runtime.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('coordinator lifecycle', () => {
  it('acquires the single-consumer lock on start and releases it on stop', async () => {
    const coordinator = makeCoordinator()
    coordinator.start()
    expect(coordinator.snapshot()).toMatchObject({ running: true, lock: { acquired: true } })
    expect(existsSync(join(projectDir(runtime.config), 'host.lock'))).toBe(true)
    await coordinator.stop()
    expect(coordinator.snapshot().running).toBe(false)
    expect(existsSync(join(projectDir(runtime.config), 'host.lock'))).toBe(false)
  })

  it('keeps the first start idempotent instead of reacquiring or resetting recovery', async () => {
    const coordinator = makeCoordinator()
    coordinator.start()
    const first = coordinator.snapshot()
    coordinator.start()
    expect(coordinator.snapshot()).toEqual(first)
    expect(runtime.repo.getMeta('last_recovery')).not.toBeNull()
    await coordinator.stop()
  })

  it('does not run an ops tick when ops is disabled', async () => {
    const coordinator = makeCoordinator()
    await expect(coordinator.kickOps()).resolves.toBeUndefined()
    coordinator.start()
    await expect(coordinator.kickOps()).resolves.toBeUndefined()
    await coordinator.stop()
  })

  it('stays read-only when another live coordinator owns the lock', async () => {
    const first = makeCoordinator()
    first.start()
    const second = makeCoordinator()
    second.start()
    const snapshot = second.snapshot()
    expect(snapshot.running).toBe(false)
    expect(snapshot.lastError).toContain('单消费者锁未取得')
    await second.stop()
    await first.stop()
  })

  it('marks task runs left running by a previous host as blocked and never replays them', async () => {
    const reqId = submit()
    runtime.repo.recordTaskRun({
      requirementId: reqId,
      planVersion: 1,
      taskId: 'a',
      state: 'running',
      reason: '执行步骤 35',
      executedSeconds: 0,
      updatedAt: '2026-10-23T00:00:02.000Z',
    })
    const coordinator = makeCoordinator()
    coordinator.start()
    const run = first(runtime.repo.taskRuns(reqId, 1))
    expect(run.state).toBe('blocked')
    expect(run.reason).toContain('宿主中断')
    expect(run.reason).toContain('可重新执行')
    const meta: unknown = JSON.parse(String(runtime.repo.getMeta('last_recovery')))
    expect(meta).toMatchObject({ interruptedRuns: 1 })
    // 恢复只记录中断，不自动重放任务。
    expect(runtime.repo.taskArtifact(reqId, 1, 'a')).toBeNull()
    await coordinator.stop()
  })

  it('closes claimed requests as failed on start and records the recovery summary', async () => {
    const reqId = submit()
    runtime.repo.recordRequest({
      requestId: 'rq-claimed',
      reqId,
      project: 'testproj',
      planVersion: 0,
      action: 'analyze',
      requestedBy: 'owner',
      source: 'test',
      now: '2026-10-23T00:00:02.000Z',
    })
    runtime.repo.claimNextRequest('other-owner', '2026-10-23T00:00:03.000Z')
    const coordinator = makeCoordinator()
    coordinator.start()
    expect(runtime.repo.request('rq-claimed')?.state).toBe('failed')
    const recovery: unknown = JSON.parse(String(runtime.repo.getMeta('last_recovery')))
    expect(recovery).toMatchObject({ interruptedRequests: ['rq-claimed'] })
    await coordinator.stop()
  })
})

describe('delivery independence', () => {
  it('advances delivery while a long dev request is still running', async () => {
    const reqId = submit()
    runtime.repo.recordRequest({
      requestId: 'rq-long',
      reqId,
      project: 'testproj',
      planVersion: 1,
      action: 'advance',
      requestedBy: 'owner',
      source: 'test',
      now: '2026-10-23T00:00:02.000Z',
    })
    let release: () => void = () => undefined
    const blocked = new Promise<void>((resolve) => {
      release = resolve
    })
    let markStarted: () => void = () => undefined
    const startedPromise = new Promise<void>((resolve) => {
      markStarted = resolve
    })
    runtime.executeRequest = async () => {
      markStarted()
      await blocked
      return { state: 'failed', detail: 'stub' }
    }
    const calls: string[] = []
    runtime.deliveryHandoff.tick = () =>
      asyncResult(() => {
        calls.push('tick')
        return { built: 0, awaiting: 0, proposed: 0, applied: 0, verified: 0, failed: 0 }
      })
    runtime.deployments.expireStale = () => {
      calls.push('expire')
      return 0
    }
    runtime.deployments.recoverInterrupted = () =>
      asyncResult(() => {
        calls.push('recover')
        return 0
      })

    const coordinator = makeCoordinator()
    coordinator.start()
    const running = coordinator.kick()
    await startedPromise

    // 研发请求仍在执行：交付推进照样完成核对超时与中断恢复。
    await coordinator.kickDelivery()
    expect(calls).toEqual(['tick', 'expire', 'recover'])

    release()
    await running
    expect(runtime.repo.request('rq-long')?.state).toBe('failed')
  })
})

describe('auto advance requests', () => {
  it('queues and runs an advance request for an approved, undelivered plan', async () => {
    runtime.close()
    runtime = makeRuntime(true)
    const reqId = submit()
    approveWithPlan(reqId)
    const executed: string[] = []
    runtime.executeRequest = (request) =>
      asyncResult(() => {
        executed.push(request.requestId)
        return { state: 'failed', detail: 'stub' }
      })
    const coordinator = makeCoordinator()
    coordinator.start()
    await coordinator.kick()
    const requests = runtime.repo.requestsFor(reqId)
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({
      action: 'advance',
      source: 'auto-advance',
      state: 'failed',
    })
    expect(executed).toEqual([first(requests).requestId])
    const actions = coordinator.describeActions(reqId)
    expect(actions[0]).toMatchObject({
      request: first(requests).requestId,
      state: 'failed',
      record: { state: 'failed' },
    })
    await coordinator.stop()
  })

  it('skips requirements without admission or approval and already queued ones', () => {
    runtime.close()
    runtime.close()
    runtime = makeRuntime(true)
    const draftId = submit()
    const deliveredId = submit()
    approveWithPlan(deliveredId)
    deliverAll(deliveredId)
    const queuedId = submit()
    approveWithPlan(queuedId)
    runtime.repo.recordRequest({
      requestId: 'rq-active',
      reqId: queuedId,
      project: 'testproj',
      planVersion: 1,
      action: 'advance',
      requestedBy: 'owner',
      source: 'test',
      now: '2026-10-23T00:00:05.000Z',
    })
    makeCoordinator()
    autoAdvanceScan()
    expect(runtime.repo.requestsFor(draftId)).toHaveLength(0)
    expect(runtime.repo.requestsFor(deliveredId)).toHaveLength(1)
    expect(runtime.repo.requestsFor(queuedId)).toHaveLength(1)
  })

  it('auto-requeues blocked requirements whether or not a quota was configured', () =>
    asyncResult(() => {
      runtime.close()
      runtime = makeRuntime(true)
      makeCoordinator()

      const failedId = submit()
      approveWithPlan(failedId)
      runtime.repo.recordTaskRun({
        requirementId: failedId,
        planVersion: 1,
        taskId: 't1',
        state: 'failed',
        reason: '正式测试失败（退出码 1）',
        executedSeconds: 1,
        updatedAt: '2026-10-23T00:00:06.000Z',
      })
      runtime.repo.setStatus(failedId, 'blocked', '任务 t1 失败：正式测试退出码 1')

      const exhaustedId = submit()
      approveWithPlan(exhaustedId)
      runtime.repo.setStatus(exhaustedId, 'blocked', '任务失败')
      for (let index = 0; index < 3; index += 1) {
        runtime.repo.recordFailureRound(exhaustedId, {
          roundId: `exhaust-${index}`,
          stage: 'formal_test',
          summary: '失败',
          occurredAt: '2026-10-23T00:00:07.000Z',
        })
      }

      autoAdvanceScan()
      expect(runtime.repo.requestsFor(failedId)).toHaveLength(1)
      expect(runtime.repo.requestsFor(failedId)[0]?.source).toBe(autoRetrySource(1))
      expect(runtime.repo.requestsFor(exhaustedId)).toHaveLength(1)
      expect(runtime.repo.requestsFor(exhaustedId)[0]?.source).toBe(autoRetrySource(1))
    }))

  it('keeps the last error instead of crashing when a scan fails', async () => {
    runtime.repo.claimNextRequest = () => {
      throw new Error('claim failed')
    }
    const coordinator = makeCoordinator()
    coordinator.start()
    await coordinator.kick()
    expect(coordinator.snapshot().lastError).toContain('claim failed')
  })
})

describe('startup subagent reconciliation logging', () => {
  it('logs recovered analyses and survives reconciliation failures', async () => {
    const first = makeCoordinator()
    runtime.recoverInterruptedSubagentAnalyses = () => asyncResult(() => ['req-1:done'])
    first.start()
    await new Promise((resolve) => setTimeout(resolve, 20))
    await first.stop()

    const second = makeCoordinator()
    runtime.recoverInterruptedSubagentAnalyses = () =>
      asyncResult(() => {
        throw new Error('recover failed')
      })
    second.start()
    await new Promise((resolve) => setTimeout(resolve, 20))
    await second.stop()
    expect(second.snapshot().running).toBe(false)
  })
})
