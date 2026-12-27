import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { Coordinator } from '../src/runtime/coordinator.js'
import { resolveConfig } from '../src/config.js'
import { stringFieldOf } from './support/runtime.js'

let dir = ''
let runtime: ForgeLoopRuntime
let coordinators: Coordinator[] = []
let clock = 0
const ISO_TIMESTAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/

function makeRuntime(maxTurnSeconds = 300): ForgeLoopRuntime {
  const config = resolveConfig(
    {
      project: 'testproj',
      projectPath: dir,
      recordsRoot: join(dir, '.forgeloop'),
      pollSeconds: 3600,
      agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30, maxTurnSeconds },
      autoAdvance: false,
      formalTestTimeoutSeconds: 30,
      maxTaskAttempts: 2,
      failureRoundsPerGrant: 3,
      autonomy: { allowAnySource: false },
    },
    dir,
  )
  return new ForgeLoopRuntime({ ctx: {}, config })
}

function replaceTurnLimit(maxTurnSeconds: number): void {
  runtime.close()
  runtime = makeRuntime(maxTurnSeconds)
}

function makeCoordinator(): Coordinator {
  const coordinator = new Coordinator({
    runtime,
    pollSeconds: 3600,
    now: () => clock,
  })
  coordinators.push(coordinator)
  return coordinator
}

function submit(text: string): string {
  const result = runtime.submit({ text, by: 'owner', source: 'test' })
  expect(result.ok, result.message).toBe(true)
  return stringFieldOf(result.data, 'reqId')
}

function queue(reqId: string, requestId: string): string {
  runtime.repo.recordRequest({
    requestId,
    reqId,
    project: 'testproj',
    planVersion: 1,
    action: 'analyze',
    requestedBy: 'test',
    source: 'test',
    now: new Date(clock).toISOString(),
  })
  return requestId
}

async function settle(ms = 40): Promise<void> {
  await new Promise((done) => setTimeout(done, ms))
}

function reportWatchdogEvidence(evidence: Record<string, unknown>): void {
  console.log(`[watchdog-stall-evidence] ${JSON.stringify(evidence)}`)
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-stall-'))
  runtime = makeRuntime()
  coordinators = []
  clock = Date.parse('2026-11-08T00:00:00.000Z')
})

afterEach(async () => {
  for (const coordinator of coordinators) await coordinator.stop()
  runtime.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('coordinator stall detection', () => {
  it('closes a request whose executor never returns and never reports progress', async () => {
    const reqId = submit('挂起需求')
    const requestId = queue(reqId, 'rq-hang')
    runtime.repo.upsertDevSession({
      sessionId: 'sess-hang',
      project: 'testproj',
      workspace: join(dir, 'ws'),
      now: new Date(clock).toISOString(),
    })
    runtime.repo.leaseDevSession('sess-hang', requestId, new Date(clock).toISOString())
    let signal: AbortSignal | undefined
    runtime.executeRequest = (_request, abortSignal) => {
      signal = abortSignal
      return new Promise(() => {})
    }
    const coordinator = makeCoordinator()
    coordinator.start()
    await settle(220)

    const actionId = `act-${requestId}`
    expect(runtime.repo.action(actionId)?.state).toBe('started')

    // 阈值来自配置的 maxTurnSeconds=300：前进 400 秒后仍无任何进展，必须判停滞。
    clock += 700_000
    await expect(coordinator.runWatchdog()).resolves.toBe(1)

    expect(runtime.repo.action(actionId)?.state).toBe('interrupted')
    expect(runtime.repo.request(requestId)?.state).toBe('failed')
    expect(runtime.repo.devSession('sess-hang')?.state).toBe('idle')
    expect(signal?.aborted).toBe(true)
  })

  it('keeps a long turn that keeps reporting progress', async () => {
    const reqId = submit('长回合需求')
    const requestId = queue(reqId, 'rq-long')
    runtime.executeRequest = () => new Promise(() => {})
    const coordinator = makeCoordinator()
    coordinator.start()
    await settle(220)

    const actionId = `act-${requestId}`
    // 每 200 秒上报一次可观测进展，持续 1200 秒：没有手工改心跳。
    for (let elapsed = 0; elapsed < 1_200_000; elapsed += 200_000) {
      clock += 200_000
      runtime.progress.note(reqId)
      await coordinator.runWatchdog()
    }
    expect(runtime.repo.action(actionId)?.state).toBe('started')
    expect(runtime.repo.request(requestId)?.state).toBe('claimed')
  })

  it('is idempotent and does not overwrite the closure with a late result', async () => {
    const reqId = submit('迟到结果需求')
    const requestId = queue(reqId, 'rq-late')
    let finish: ((value: { state: 'done'; detail: string }) => void) | undefined
    runtime.executeRequest = () =>
      new Promise((resolve) => {
        finish = resolve
      })
    const coordinator = makeCoordinator()
    coordinator.start()
    await settle(220)

    clock += 700_000
    await expect(coordinator.runWatchdog()).resolves.toBe(1)
    await expect(coordinator.runWatchdog()).resolves.toBe(0)

    const closedAction = runtime.repo.action(`act-${requestId}`)
    const closedRequest = runtime.repo.request(requestId)
    finish?.({ state: 'done', detail: '迟到的成功' })
    await settle(220)
    const lateAction = runtime.repo.action(`act-${requestId}`)
    const lateRequest = runtime.repo.request(requestId)
    reportWatchdogEvidence({
      scenario: 'late-result',
      closureAction: closedAction,
      closureRequest: closedRequest,
      lateAction,
      lateRequest,
    })
    expect(lateAction?.state).toBe('interrupted')
    expect(lateRequest?.state).toBe('failed')
  })

  it('keeps scheduling after closing a stuck request', async () => {
    const first = submit('阻塞需求')
    const second = submit('后续需求')
    queue(first, 'rq-first')
    queue(second, 'rq-second')
    let calls = 0
    runtime.executeRequest = (request) => {
      calls += 1
      if (request.requestId === 'rq-first') return new Promise(() => {})
      return Promise.resolve({ state: 'done', detail: '后续请求完成' })
    }
    const coordinator = makeCoordinator()
    coordinator.start()
    await settle(260)

    clock += 700_000
    await expect(coordinator.runWatchdog()).resolves.toBe(1)
    await settle(120)
    expect(calls).toBeGreaterThanOrEqual(2)
    expect(runtime.repo.request('rq-second')?.state).toBe('done')
  })

  it('reports the last observable progress and the configured stall threshold', async () => {
    replaceTurnLimit(1800)
    clock = Date.parse('2026-12-17T16:20:00.000Z')
    const reqId = submit('进展后停滞需求')
    const requestId = queue(reqId, 'rq-progress-stall')
    runtime.repo.upsertDevSession({
      sessionId: 'sess-progress-stall',
      project: 'testproj',
      workspace: join(dir, 'ws-progress'),
      now: new Date(clock).toISOString(),
    })
    runtime.repo.leaseDevSession('sess-progress-stall', requestId, new Date(clock).toISOString())
    let signal: AbortSignal | undefined
    runtime.executeRequest = (_request, abortSignal) => {
      signal = abortSignal
      return new Promise(() => {})
    }
    const coordinator = makeCoordinator()
    coordinator.start()
    await settle(220)

    const actionId = `act-${requestId}`
    expect(runtime.repo.action(actionId)?.state).toBe('started')
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(clock)
    runtime.progress.note(reqId)
    nowSpy.mockRestore()

    clock = Date.parse('2026-12-17T17:00:00.000Z')
    await expect(coordinator.runWatchdog()).resolves.toBe(1)

    const actionDetail = runtime.repo.action(actionId)?.detail ?? ''
    const requestDetail = runtime.repo.request(requestId)?.detail ?? ''
    const actionState = runtime.repo.action(actionId)?.state ?? ''
    const requestState = runtime.repo.request(requestId)?.state ?? ''
    const sessionState = runtime.repo.devSession('sess-progress-stall')?.state ?? ''
    reportWatchdogEvidence({
      scenario: 'progress-then-stall',
      actionDetail,
      requestDetail,
      actionState,
      requestState,
      sessionState,
      aborted: signal?.aborted === true,
    })
    for (const detail of [actionDetail, requestDetail]) {
      expect(detail).toContain('最后一次可观测进展时间：2026-12-17T16:20:00.000Z')
      expect(detail).not.toContain('2026-12-17T17:00:00.000Z')
      expect(detail).not.toContain('无进展记录')
      expect(detail).toContain('停滞阈值 35 分钟')
      expect(detail).toContain('配置的每回合上限 + 宽限')
      expect(detail).toContain('30 分钟 + 5 分钟')
    }
    expect(actionState).toBe('interrupted')
    expect(requestState).toBe('failed')
    expect(sessionState).toBe('idle')
    expect(signal?.aborted).toBe(true)
  })

  it('reports that progress is unknown when this process holds no record for the action', async () => {
    replaceTurnLimit(1800)
    clock = Date.parse('2026-12-17T16:20:00.000Z')
    const reqId = submit('重启前遗留需求')
    const requestId = 'rq-unknown-progress'
    const coordinator = makeCoordinator()
    coordinator.start()
    await settle(220)

    runtime.repo.recordRequest({
      requestId,
      reqId,
      project: 'testproj',
      planVersion: 1,
      action: 'advance',
      requestedBy: 'test',
      source: 'test',
      now: new Date(clock).toISOString(),
    })
    runtime.repo.claimNextRequest('test-owner', new Date(clock).toISOString())
    runtime.repo.startAction({
      actionId: `act-${requestId}`,
      taskId: reqId,
      node: 'advance',
      role: 'coordinator',
      detail: `advance 请求 ${requestId}`,
      now: new Date(clock).toISOString(),
      pid: 1,
    })

    clock = Date.parse('2026-12-17T17:00:00.000Z')
    await expect(coordinator.runWatchdog()).resolves.toBe(1)

    const actionDetail = runtime.repo.action(`act-${requestId}`)?.detail ?? ''
    const requestDetail = runtime.repo.request(requestId)?.detail ?? ''
    reportWatchdogEvidence({
      scenario: 'insufficient-progress-evidence',
      actionDetail,
      requestDetail,
      actionState: runtime.repo.action(`act-${requestId}`)?.state ?? '',
    })
    for (const detail of [actionDetail, requestDetail]) {
      expect(detail).toContain('无法判断')
      expect(detail).not.toContain('无进展记录')
      expect(detail).not.toMatch(ISO_TIMESTAMP)
      expect(detail).toContain('停滞阈值 35 分钟')
      expect(detail).toContain('配置的每回合上限 + 宽限')
    }
  })

  it('reports no progress record without timestamps when the request never progressed', async () => {
    replaceTurnLimit(1800)
    clock = Date.parse('2026-12-17T16:20:00.000Z')
    const reqId = submit('从未进展需求')
    const requestId = queue(reqId, 'rq-no-progress')
    runtime.executeRequest = () => new Promise(() => {})
    const coordinator = makeCoordinator()
    coordinator.start()
    await settle(220)

    const actionId = `act-${requestId}`
    expect(runtime.repo.action(actionId)?.state).toBe('started')
    clock = Date.parse('2026-12-17T17:00:00.000Z')
    await expect(coordinator.runWatchdog()).resolves.toBe(1)

    const actionDetail = runtime.repo.action(actionId)?.detail ?? ''
    const requestDetail = runtime.repo.request(requestId)?.detail ?? ''
    reportWatchdogEvidence({
      scenario: 'never-progress',
      actionDetail,
      requestDetail,
      actionState: runtime.repo.action(actionId)?.state ?? '',
      requestState: runtime.repo.request(requestId)?.state ?? '',
      timestampFree: !ISO_TIMESTAMP.test(actionDetail) && !ISO_TIMESTAMP.test(requestDetail),
    })
    for (const detail of [actionDetail, requestDetail]) {
      expect(detail).toContain('无进展记录')
      expect(detail).not.toMatch(ISO_TIMESTAMP)
      expect(detail).toContain('停滞阈值 35 分钟')
      expect(detail).toContain('配置的每回合上限 + 宽限')
      expect(detail).toContain('30 分钟 + 5 分钟')
      expect(detail.length).toBeGreaterThan(0)
    }
  })
})

it.each(['unlimited', 'missing'])(
  'uses the default watchdog cutoff with the turn limit %s and closes an abandoned action once',
  async (mode) => {
    replaceTurnLimit(-1)
    if (mode === 'missing') Reflect.deleteProperty(runtime.config.agent, 'maxTurnSeconds')
    const reqId = submit('没有回合上限的任务')
    const requestId = 'rq-default-watchdog'
    const coordinator = makeCoordinator()
    coordinator.start()
    await settle(220)
    const start = new Date(clock).toISOString()
    runtime.repo.recordRequest({
      requestId,
      reqId,
      project: 'testproj',
      planVersion: 1,
      action: 'advance',
      requestedBy: 'test',
      source: 'test',
      now: start,
    })
    expect(runtime.repo.claimNextRequest('test-owner', start)?.requestId).toBe(requestId)
    const actionId = 'act-' + requestId
    runtime.repo.startAction({
      actionId,
      taskId: reqId,
      node: 'advance',
      role: 'coordinator',
      detail: 'advance 请求 ' + requestId,
      now: start,
      pid: 1,
    })
    clock += 3_599_000
    expect(await coordinator.runWatchdog()).toBe(0)
    expect(runtime.repo.action(actionId)?.state).toBe('started')
    clock += 2000
    expect(await coordinator.runWatchdog()).toBe(1)
    expect(runtime.repo.action(actionId)?.detail).toContain(
      '停滞阈值 60 分钟（来源：默认阈值，未配置每回合上限）',
    )
    expect(runtime.repo.request(requestId)?.state).toBe('failed')
    expect(await coordinator.runWatchdog()).toBe(0)
    expect(runtime.repo.pendingRequests('testproj')).toEqual([])
  },
)

it('keeps a reentrant kick inside one scheduler tick before a request is claimed', async () => {
  const reqId = submit('同轮去重')
  const requestId = queue(reqId, 'rq-reentrant')
  const coordinator = makeCoordinator()
  const original = runtime.autoQueueRequests.bind(runtime)
  let nested: Promise<void> | undefined
  const queueRequests = vi.spyOn(runtime, 'autoQueueRequests').mockImplementationOnce((now) => {
    nested = coordinator.kick()
    return original(now)
  })
  const dispatch = vi
    .spyOn(runtime, 'executeRequest')
    .mockResolvedValue({ state: 'done', detail: 'completed once' })
  try {
    coordinator.start()
    await coordinator.kick()
    expect(nested).toBeDefined()
    await nested
    expect(runtime.repo.request(requestId)?.state).toBe('done')
    expect(dispatch).toHaveBeenCalledTimes(1)
  } finally {
    queueRequests.mockRestore()
    dispatch.mockRestore()
  }
})
