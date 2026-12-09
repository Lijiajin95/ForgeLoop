import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { Coordinator } from '../src/runtime/coordinator.js'
import { resolveConfig } from '../src/config.js'
import type { OpsTickResult } from '../src/runtime/ops.js'
import { readStateSnapshot } from '../src/runtime/state-storage.js'
import { asyncResult, stringFieldOf } from './support/runtime.js'

let dir = ''
let coordinator: Coordinator | undefined
let runtimes: ForgeLoopRuntime[] = []
let clock = 0

const PROJECT = 'cov-ops'
const PROJECT_AT = Date.parse('2026-12-10T00:00:00.000Z')
const EMPTY_DELIVERY = { built: 0, awaiting: 0, proposed: 0, applied: 0, verified: 0, failed: 0 }

const EMPTY_TICK: OpsTickResult = {
  skipped: false,
  checked: 0,
  failed: 0,
  monitored: false,
  issues: 0,
  opened: 0,
  merged: 0,
  alerted: 0,
  diagnosed: 0,
  executed: 0,
  recovered: 0,
  unresolved: 0,
  errors: [],
}

function makeRuntime(extra: Record<string, unknown> = {}): ForgeLoopRuntime {
  const config = resolveConfig(
    {
      project: PROJECT,
      projectPath: dir,
      recordsRoot: join(dir, '.forgeloop'),
      pollSeconds: 30,
      autoAdvance: false,
      agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30, maxTurnSeconds: 300 },
      formalTestTimeoutSeconds: 30,
      maxTaskAttempts: 2,
      failureRoundsPerGrant: 3,
      autonomy: { allowAnySource: false },
      ...extra,
    },
    dir,
  )
  const created = new ForgeLoopRuntime({ ctx: {}, config, now: () => new Date(clock) })
  runtimes.push(created)
  return created
}

function makeCoordinator(instance: ForgeLoopRuntime, pollSeconds: number): Coordinator {
  const created = new Coordinator({ runtime: instance, pollSeconds, now: () => clock })
  coordinator = created
  return created
}

/** 后台循环替换为空转：本文件只观察运维事实与可靠性采样，其余循环由各自用例覆盖。 */
function idleLoops(instance: ForgeLoopRuntime): void {
  instance.ops.tick = () => asyncResult(() => ({ ...EMPTY_TICK }))
  instance.deliveryHandoff.tick = () => asyncResult(() => ({ ...EMPTY_DELIVERY }))
  instance.deployments.expireStale = () => 0
  instance.deployments.recoverInterrupted = () => asyncResult(() => 0)
}

function iso(at = clock): string {
  return new Date(at).toISOString()
}

function submit(instance: ForgeLoopRuntime, text: string): string {
  const outcome = instance.submit({ text, by: 'owner', source: 'test' })
  expect(outcome.ok, outcome.message).toBe(true)
  return stringFieldOf(outcome.data, 'reqId')
}

function queue(instance: ForgeLoopRuntime, reqId: string, requestId: string): string {
  instance.repo.recordRequest({
    requestId,
    reqId,
    project: PROJECT,
    planVersion: 1,
    action: 'analyze',
    requestedBy: 'owner',
    source: 'test',
    now: iso(),
  })
  return requestId
}

function opsFactRows(instance: ForgeLoopRuntime) {
  return instance.repo.stateStore.list(50).filter((row) => row.kind === 'ops-facts')
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-coordinator-coverage-'))
  clock = PROJECT_AT
  runtimes = []
  coordinator = undefined
  vi.useFakeTimers()
  vi.setSystemTime(new Date(clock))
})

afterEach(async () => {
  if (coordinator) {
    const stopping = coordinator.stop()
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(3_000)
    await stopping
  }
  coordinator = undefined
  vi.useRealTimers()
  for (const instance of runtimes) instance.close()
  runtimes = []
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('运维事实采样失败路径', () => {
  it('同一秒内的第二次采集按失败收口，既不追加行也不覆盖已登记的事实', async () => {
    const instance = makeRuntime({ ops: { enabled: true, monitor: { enabled: true } } })
    idleLoops(instance)
    const created = makeCoordinator(instance, 30)
    created.start()

    await vi.advanceTimersByTimeAsync(1_200)
    const first = opsFactRows(instance)
    expect(first).toHaveLength(1)
    const snapshotId = first[0]?.snapshotId ?? ''
    expect(snapshotId.startsWith('ops-facts-')).toBe(true)
    const before = readStateSnapshot(instance.config.recordsRoot, instance.repo, snapshotId)

    // 时钟固定：下一轮采集（360 秒后）仍落在同一秒，同一快照 id 不能重复登记。
    await vi.advanceTimersByTimeAsync(360_000)
    expect(opsFactRows(instance)).toHaveLength(1)
    expect(readStateSnapshot(instance.config.recordsRoot, instance.repo, snapshotId)).toBe(before)
    expect(created.snapshot().running).toBe(true)
    expect(created.snapshot().lastError).toBe('')
  })

  it('状态目录被普通文件占用时采集异常被收口，修复后下一轮照常登记', async () => {
    const instance = makeRuntime({ ops: { enabled: true, monitor: { enabled: true } } })
    idleLoops(instance)
    const recordsRoot = join(dir, '.forgeloop')
    mkdirSync(recordsRoot, { recursive: true })
    // 正文目录位置被普通文件占用：写正文前的建目录会抛错，采样必须自己吞掉。
    writeFileSync(join(recordsRoot, 'state'), 'not a directory', 'utf8')

    const created = makeCoordinator(instance, 30)
    created.start()
    await vi.advanceTimersByTimeAsync(1_200)
    expect(opsFactRows(instance)).toHaveLength(0)
    expect(created.snapshot().running).toBe(true)
    expect(created.snapshot().lastError).toBe('')

    rmSync(join(recordsRoot, 'state'))
    await vi.advanceTimersByTimeAsync(360_000)
    expect(opsFactRows(instance)).toHaveLength(1)
  })
})

describe('可靠性采样失败路径', () => {
  it('样本写库被拒时不登记半条记录也不中断协调器，放开后按周期补采', async () => {
    const instance = makeRuntime({ ops: { enabled: false } })
    idleLoops(instance)
    instance.repo.stateStore.db.handle.exec(
      `CREATE TRIGGER reject_reliability_sample BEFORE INSERT ON reliability_metric_samples
       BEGIN SELECT RAISE(ABORT, '样本被拒绝'); END`,
    )
    const created = makeCoordinator(instance, 5)
    created.start()

    await vi.advanceTimersByTimeAsync(1_000)
    expect(instance.repo.reliabilitySamples(PROJECT, 5)).toHaveLength(0)
    expect(created.snapshot().running).toBe(true)
    expect(created.snapshot().lastError).toBe('')

    instance.repo.stateStore.db.handle.exec('DROP TRIGGER reject_reliability_sample')
    await vi.advanceTimersByTimeAsync(31_000)
    expect(instance.repo.reliabilitySamples(PROJECT, 5).length).toBeGreaterThan(0)
  })
})

describe('执行在宿主停止与外部收口之间的收尾', () => {
  it('停止时执行器仍正常返回：保留执行器给出的原因并按失败收口', async () => {
    vi.useRealTimers()
    const instance = makeRuntime()
    const reqId = submit(instance, '停止后返回需求')
    queue(instance, reqId, 'rq-stop-return')
    let settle: ((outcome: { state: 'done' | 'failed'; detail: string }) => void) | undefined
    instance.executeRequest = () =>
      new Promise((done) => {
        settle = done
      })
    const created = makeCoordinator(instance, 3600)
    created.start()
    const kicking = created.kick()
    const stopping = created.stop()
    expect(instance.repo.action('act-rq-stop-return')?.state).toBe('started')

    settle?.({ state: 'done', detail: '执行器已产出候选' })
    await stopping
    await kicking

    expect(created.snapshot().lastError).toContain('执行器已产出候选')
    expect(instance.repo.action('act-rq-stop-return')?.state).toBe('failed')
    expect(instance.repo.request('rq-stop-return')?.state).toBe('failed')
  })

  it('停止后执行器迟迟不返回：按取消收口，不等挂起的回合', async () => {
    vi.useRealTimers()
    const instance = makeRuntime()
    const reqId = submit(instance, '挂起后停止需求')
    queue(instance, reqId, 'rq-stop-hung')
    instance.executeRequest = () => new Promise(() => undefined)
    const created = makeCoordinator(instance, 3600)
    created.start()
    const kicking = created.kick()
    const stopping = created.stop()
    expect(instance.repo.action('act-rq-stop-hung')?.state).toBe('started')

    await stopping
    await kicking

    expect(created.snapshot().lastError).toContain('执行被取消')
    expect(instance.repo.action('act-rq-stop-hung')?.state).toBe('failed')
    expect(instance.repo.request('rq-stop-hung')?.state).toBe('failed')
  })

  it('动作已被外部收口时：迟到的执行异常只记录，不覆盖动作与请求状态', async () => {
    vi.useRealTimers()
    const instance = makeRuntime()
    const reqId = submit(instance, '迟到异常需求')
    queue(instance, reqId, 'rq-late-error')
    let fail: ((reason: unknown) => void) | undefined
    instance.executeRequest = () =>
      new Promise((_done, reject) => {
        fail = reject
      })
    const created = makeCoordinator(instance, 3600)
    created.start()
    const kicking = created.kick()
    expect(instance.repo.action('act-rq-late-error')?.state).toBe('started')

    // 另一条收口路径先结束动作；随后执行器才报错，迟到异常不能改写已收口的结果。
    expect(
      instance.repo.finishActionIfStarted('act-rq-late-error', 'interrupted', '外部收口', iso()),
    ).toBe(true)
    fail?.(new Error('执行器崩溃'))
    await kicking

    expect(created.snapshot().lastError).toContain('执行器崩溃')
    expect(instance.repo.action('act-rq-late-error')?.state).toBe('interrupted')
    expect(instance.repo.request('rq-late-error')?.state).toBe('claimed')
  })
})
