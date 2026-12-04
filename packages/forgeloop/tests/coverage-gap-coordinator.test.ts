import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { Coordinator } from '../src/runtime/coordinator.js'
import { recordsPath, resolveConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { apply } from '../src/index.js'
import { buildScopedTools, buildTools } from '../src/tools.js'
import { arrayFieldOf, asyncResult, requireValue, stringFieldOf } from './support/runtime.js'

let dir = ''
let runtime: ForgeLoopRuntime
const runtimes: ForgeLoopRuntime[] = []
let coordinator: Coordinator | undefined
let clock = 0

const PROJECT = 'gap'

function makeRuntime(extra: Record<string, unknown> = {}): ForgeLoopRuntime {
  const config = resolveConfig(
    {
      project: PROJECT,
      projectPath: dir,
      recordsRoot: join(dir, '.forgeloop'),
      pollSeconds: 1,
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
  const instance = new ForgeLoopRuntime({ ctx: {}, config, now: () => new Date(clock) })
  runtimes.push(instance)
  return instance
}

function makeCoordinator(): Coordinator {
  const created = new Coordinator({ runtime, pollSeconds: 1, now: () => clock })
  coordinator = created
  return created
}

function iso(at = clock): string {
  return new Date(at).toISOString()
}

function submit(text: string): string {
  const result = runtime.submit({ text, by: 'owner', source: 'test' })
  expect(result.ok, result.message).toBe(true)
  return stringFieldOf(result.data, 'reqId')
}

function tickResult(errors: readonly string[]) {
  return {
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
    errors,
  }
}

function queue(reqId: string, requestId: string): string {
  runtime.repo.recordRequest({
    requestId,
    reqId,
    project: PROJECT,
    planVersion: 1,
    action: 'analyze',
    requestedBy: 'test',
    source: 'test',
    now: iso(),
  })
  return requestId
}

function startAction(actionId: string, taskId: string, startedAt = clock): void {
  runtime.repo.startAction({
    actionId,
    taskId,
    node: 'analyze',
    role: 'coordinator',
    now: iso(startedAt),
    pid: null,
  })
}

async function stopCoordinator(): Promise<void> {
  if (!coordinator) return
  const stopping = coordinator.stop()
  if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(3_000)
  await stopping
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-gap-coordinator-'))
  clock = Date.parse('2026-11-08T00:00:00.000Z')
  vi.useFakeTimers()
  vi.setSystemTime(new Date(clock))
  runtime = makeRuntime()
  coordinator = undefined
})

afterEach(async () => {
  await stopCoordinator()
  coordinator = undefined
  vi.useRealTimers()
  for (const active of runtimes.splice(0)) active.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('coordinator background loops', () => {
  it('keeps the tick, watchdog, delivery, ops and reliability timers running', async () => {
    runtime.close()
    runtime = makeRuntime({ ops: { enabled: true, monitor: { enabled: true } } })
    let opsTicks = 0
    let deliveryTicks = 0
    runtime.ops.tick = () =>
      asyncResult(() => {
        opsTicks += 1
        return tickResult([])
      })
    runtime.deliveryHandoff.tick = () =>
      asyncResult(() => {
        deliveryTicks += 1
        return { built: 0, awaiting: 0, proposed: 0, applied: 0, verified: 0, failed: 0 }
      })
    const reqId = submit('定时器需求')
    queue(reqId, 'rq-timer')
    runtime.executeRequest = () => new Promise(() => {})
    const created = makeCoordinator()
    created.start()
    expect(created.snapshot().running).toBe(true)

    const kicking = created.kick()
    // 已在推进中时再次 kick 不重复领取请求。
    void created.kick()
    await Promise.all([created.kickDelivery(), created.kickDelivery()])
    await Promise.all([created.kickOps(), created.kickOps()])

    // 30 秒覆盖轮询（1s）、看门狗（5s）、交付（1s）、运维（1s）与可靠性采样（30s）五条循环。
    await vi.advanceTimersByTimeAsync(30_500)
    expect(created.snapshot().lastTickAt).not.toBe('')
    expect(created.snapshot().lastError).toBe('')
    expect(created.snapshot().inflight).toEqual(['rq-timer'])
    expect(runtime.repo.request('rq-timer')?.state).toBe('claimed')
    expect(opsTicks).toBeGreaterThan(0)
    expect(deliveryTicks).toBeGreaterThan(0)
    expect(kicking).toBeInstanceOf(Promise)
  })

  it('records ops and delivery failures without stopping the loops', async () => {
    runtime.close()
    runtime = makeRuntime({ ops: { enabled: true, monitor: { enabled: true } } })
    runtime.ops.tick = () => asyncResult(() => tickResult(['制品失联', '心跳超时']))
    const created = makeCoordinator()
    created.start()
    await created.kickOps()
    expect(created.snapshot().lastError).toContain('制品失联；心跳超时')

    runtime.ops.tick = () =>
      asyncResult(() => {
        throw new Error('运维巡检不可用')
      })
    await created.kickOps()
    expect(created.snapshot().lastError).toContain('运维巡检异常：运维巡检不可用')

    runtime.deliveryHandoff.tick = () =>
      asyncResult(() => {
        throw new Error('交付推进失败')
      })
    await created.kickDelivery()
    expect(created.snapshot().lastError).toContain('交付推进异常：交付推进失败')
  })

  it('refreshes a heartbeat only while the turn keeps reporting progress', async () => {
    const reqId = submit('心跳需求')
    queue(reqId, 'rq-heartbeat')
    runtime.executeRequest = () => new Promise(() => {})
    const created = makeCoordinator()
    created.start()
    void created.kick()
    await vi.advanceTimersByTimeAsync(5_000)
    const action = runtime.repo.action('act-rq-heartbeat')
    expect(action?.state).toBe('started')
    expect(action?.heartbeatAt).not.toBe('')

    // 超过 30 秒进展宽限期后，心跳不再写库；动作保持 started 由看门狗判定。
    clock += 40_000
    await vi.advanceTimersByTimeAsync(5_000)
    expect(runtime.repo.action('act-rq-heartbeat')?.state).toBe('started')
    expect(runtime.repo.action('act-rq-heartbeat')?.heartbeatAt).toBe(action?.heartbeatAt)
    expect(created.snapshot().inflight).toEqual(['rq-heartbeat'])
  })
})

describe('coordinator watchdog', () => {
  it('closes stale actions, skips non-action ids and ignores already-closed rows', async () => {
    const created = makeCoordinator()
    created.start()

    // 心跳早于 staleActionMs(maxTurnSeconds=300)=600 秒的动作视为无进展。
    startAction('act-rq-orphan', 'req-orphan', clock - 700_000)
    await expect(created.runWatchdog(iso())).resolves.toBe(1)
    expect(runtime.repo.action('act-rq-orphan')?.state).toBe('interrupted')

    // 动作 id 不是 act- 前缀时没有对应请求，只收口动作本身。
    startAction('legacy-run', 'req-legacy', clock - 700_000)
    await expect(created.runWatchdog(iso())).resolves.toBe(1)
    expect(runtime.repo.action('legacy-run')?.state).toBe('interrupted')

    // 另一进程已先收口同一动作时，看门狗不再重复计数。
    startAction('act-rq-raced', 'req-raced', clock - 700_000)
    const finish = runtime.repo.finishActionIfStarted.bind(runtime.repo)
    runtime.repo.finishActionIfStarted = () => false
    await expect(created.runWatchdog(iso())).resolves.toBe(0)
    runtime.repo.finishActionIfStarted = finish
    expect(runtime.repo.action('act-rq-raced')?.state).toBe('started')

    await stopCoordinator()
    await expect(created.runWatchdog(iso())).resolves.toBe(0)
  })
})

describe('coordinator execution lifecycle', () => {
  it('rejects a late result whose action was already closed', async () => {
    const reqId = submit('迟到结果需求')
    const requestId = queue(reqId, 'rq-late')
    let settle: ((outcome: { state: 'done'; detail: string }) => void) | undefined
    runtime.executeRequest = () =>
      new Promise((resolve) => {
        settle = resolve
      })
    const created = makeCoordinator()
    created.start()
    const kicking = created.kick()
    expect(runtime.repo.action(`act-${requestId}`)?.state).toBe('started')

    runtime.repo.finishActionIfStarted(`act-${requestId}`, 'interrupted', '外部收口', iso())
    settle?.({ state: 'done', detail: '执行完成' })
    await kicking

    expect(runtime.repo.action(`act-${requestId}`)?.state).toBe('interrupted')
    expect(runtime.repo.request(requestId)?.state).toBe('claimed')
    expect(created.snapshot().lastError).toBe('')
  })

  it('keeps the executor failure reason when the host stops mid turn', async () => {
    const reqId = submit('停止需求')
    const requestId = queue(reqId, 'rq-abort')
    runtime.executeRequest = () =>
      new Promise((_resolve, reject) => {
        setTimeout(() => {
          reject(new Error('执行器崩溃'))
        }, 100)
      })
    const created = makeCoordinator()
    created.start()
    const kicking = created.kick()
    const stopping = created.stop()
    await vi.advanceTimersByTimeAsync(150)
    await stopping
    await kicking

    expect(created.snapshot().lastError).toContain('执行器崩溃')
    expect(runtime.repo.action(`act-${requestId}`)?.state).toBe('failed')
    expect(runtime.repo.request(requestId)?.state).toBe('failed')
  })

  it('aborts only the requests of the named requirement', () =>
    asyncResult(() => {
      const other = submit('其他需求')
      const reqId = submit('目标需求')
      queue(reqId, 'rq-target')
      runtime.executeRequest = () => new Promise(() => {})
      const created = makeCoordinator()
      created.start()
      void created.kick()

      expect(created.abortRequirement(other)).toBe(0)
      expect(created.abortRequirement(reqId)).toBe(1)
      expect(created.describeActions(reqId).length).toBe(1)
    }))

  it('fails the turn when the request is aborted before the executor settles', async () => {
    const reqId = submit('提前取消需求')
    const requestId = queue(reqId, 'rq-preabort')
    const created = makeCoordinator()
    runtime.executeRequest = () => {
      // 执行器返回前信号已被取消：取消必须立即生效，不等待执行器返回。
      created.abortRequirement(reqId)
      return new Promise(() => {})
    }
    created.start()
    await created.kick()

    expect(created.snapshot().lastError).toContain('执行被取消')
    expect(runtime.repo.action(`act-${requestId}`)?.state).toBe('failed')
    expect(runtime.repo.request(requestId)?.state).toBe('failed')
  })
})

describe('plugin entry wiring gaps', () => {
  interface EntryTool {
    name: string
    execute(
      args: unknown,
      exec: Record<string, unknown>,
    ): Promise<{ ok: boolean; text: string; data?: unknown }>
  }

  function isEntryTool(value: unknown): value is EntryTool {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
    return (
      typeof Reflect.get(value, 'name') === 'string' &&
      typeof Reflect.get(value, 'execute') === 'function'
    )
  }

  async function runCleanups(cleanups: readonly unknown[]): Promise<void> {
    for (const cleanup of [...cleanups].reverse()) {
      if (typeof cleanup !== 'function') continue
      await Promise.resolve(Reflect.apply(cleanup, undefined, []))
    }
  }

  function entryHost(
    options: {
      registry?: Record<string, unknown> | undefined
      sessions?: Record<string, { cwd?: string }> | null
      noInject?: boolean
      injectWithoutEffect?: boolean
    } = {},
  ) {
    const services: Record<string, unknown> = {}
    if (options.registry !== undefined) services['workspaceRegistry'] = options.registry
    if (options.sessions !== null) {
      services['sessions'] = { get: (id: string) => options.sessions?.[id] }
    }
    const tools: EntryTool[] = []
    const cleanups: unknown[] = []
    const ctx: Record<string, unknown> = {
      agents: {},
      agentLoop: {},
      get: (name: string) => services[name],
      tools: {
        register: (definition: unknown) => {
          if (isEntryTool(definition)) tools.push(definition)
          return () => undefined
        },
      },
      effect: (callback: () => unknown) => {
        const cleanup = callback()
        if (typeof cleanup === 'function') cleanups.push(cleanup)
        return () => undefined
      },
    }
    if (options.noInject !== true) {
      ctx['inject'] = (_deps: readonly string[], callback: (scope: unknown) => void) => {
        const scope: Record<string, unknown> = {
          connection: { fetch: { register: () => () => asyncResult(() => undefined) } },
        }
        if (options.injectWithoutEffect !== true) {
          scope['effect'] = (callback2: () => unknown) => {
            const cleanup = callback2()
            if (typeof cleanup === 'function') cleanups.push(cleanup)
            return () => undefined
          }
        }
        callback(scope)
      }
    }
    return { ctx, tools, cleanups }
  }

  function entryConfig(extra: Record<string, unknown> = {}) {
    return {
      project: 'gap-workspace',
      recordsRoot: join(dir, 'records'),
      owner: 'owner',
      pollSeconds: 3600,
      autoAdvance: false,
      agent: { provider: 'fake', model: 'fake', timeoutSeconds: 10 },
      formalTestTimeoutSeconds: 10,
      ...extra,
    }
  }

  async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
    const started = Date.now()
    while (!predicate()) {
      if (Date.now() - started > timeoutMs) throw new Error('等待条件超时')
      await new Promise((done) => setTimeout(done, 20))
    }
  }

  it('resolves workspaces, sanitizes identities and runs the startup reconcile', async () => {
    vi.useRealTimers()
    const workspacePath = join(dir, 'ws-b')
    mkdirSync(workspacePath, { recursive: true })
    const tenantConfig = resolveConfig(
      { ...entryConfig(), project: 'ws-ws-b', projectPath: workspacePath },
      dir,
    )
    const seeded = new Repository(Database.open(recordsPath(tenantConfig)))
    seeded.submit({
      reqId: 'req-ws',
      project: 'ws-ws-b',
      text: '工作区需求',
      submittedBy: 'owner',
      source: 'test',
      clientKey: '',
      now: iso(),
    })
    seeded.setStatus('req-ws', 'blocked', '上一次执行被宿主中断（2026-11-08T00:00:00.000Z）')
    seeded.lineage.recordSessionLink({
      childSessionId: 'child-ws',
      parentSessionId: 'parent-ws',
      project: 'ws-ws-b',
      role: 'verify',
      reqId: 'req-ws',
      requirementVersion: 1,
      phase: 'review',
      state: 'running',
      now: iso(),
    })
    seeded.lineage.recordSessionLink({
      childSessionId: 'child-ws-2',
      parentSessionId: 'parent-ws',
      project: 'ws-ws-b',
      role: 'verify',
      reqId: 'req-ws',
      requirementVersion: 1,
      phase: 'review',
      state: 'running',
      now: iso(),
    })
    seeded.close()

    // 非字符串 id/path、非字符串 title 与 null 条目都要被丢弃或补默认值。
    const registry = {
      list: () => [
        null,
        { id: 1, path: '/nowhere' },
        { id: 'a', path: 5 },
        { id: 'ws-b', path: workspacePath, title: 'B' },
      ],
    }
    const hosted = entryHost({ registry, sessions: null })
    apply(hosted.ctx, entryConfig(), {
      modeWait: { pollMs: 5, plainTimeoutMs: 40, webTimeoutMs: 40 },
    })

    // 工作区模式下的工具调用按会话目录解析租户；未登记的目录一律拒绝。
    const status = hosted.tools.find((tool) => tool.name === 'forgeloop_status')
    expect(status).toBeDefined()
    const scoped = await requireValue(status).execute(
      {},
      {
        agent: {
          session: { id: 'sess-1', header: { cwd: join(dir, 'unknown'), parentSession: 'p' } },
        },
      },
    )
    expect(scoped.ok).toBe(false)
    expect(scoped.text).toContain('没有绑定 DSH 工作区')

    // 启动核对在宿主就绪后收口中断的评审链接。
    const openTenant = () => new Repository(Database.open(recordsPath(tenantConfig)))
    const linkState = (childSessionId: string) => {
      try {
        const repo = openTenant()
        const link = repo.lineage.sessionLink(childSessionId)
        repo.close()
        return link?.state
      } catch {
        return undefined
      }
    }
    // 宿主就绪后的核对会收口等待期间出现的中断链接。
    await waitFor(
      () => linkState('child-ws') === 'failed' && linkState('child-ws-2') === 'failed',
      20_000,
    )
    expect(linkState('child-ws')).toBe('failed')
    expect(linkState('child-ws-2')).toBe('failed')

    await runCleanups(hosted.cleanups)
  })

  it('skips the agent injection when the host cannot inject services', async () => {
    vi.useRealTimers()
    const registry = { list: () => [{ id: 'ws-a', path: join(dir, 'ws-a'), title: 'A' }] }
    const hosted = entryHost({ registry, noInject: true })
    apply(hosted.ctx, entryConfig(), {
      modeWait: { pollMs: 5, plainTimeoutMs: 40, webTimeoutMs: 40 },
    })
    await waitFor(() => hosted.cleanups.length >= 1)

    // 注入进来的子上下文没有 effect 时，启动核对不再安装定时器。
    const withoutEffect = entryHost({ registry, injectWithoutEffect: true })
    apply(withoutEffect.ctx, entryConfig(), {
      modeWait: { pollMs: 5, plainTimeoutMs: 40, webTimeoutMs: 40 },
    })
    await waitFor(() => withoutEffect.cleanups.length >= 1)

    expect(hosted.tools.length).toBeGreaterThan(0)
    expect(withoutEffect.tools.length).toBeGreaterThan(0)
    expect(hosted.cleanups.length).toBeGreaterThan(0)
    expect(typeof hosted.cleanups[0]).toBe('function')
    await runCleanups([...hosted.cleanups, ...withoutEffect.cleanups])
  })

  it('ignores registries without a usable list or resolveByPath', async () => {
    vi.useRealTimers()
    const nonArray = entryHost({ registry: { list: () => 'not-an-array' } })
    apply(nonArray.ctx, entryConfig(), {
      modeWait: { pollMs: 5, plainTimeoutMs: 40, webTimeoutMs: 40 },
    })
    const missingList = entryHost({ registry: {} })
    apply(missingList.ctx, entryConfig(), {
      modeWait: { pollMs: 5, plainTimeoutMs: 40, webTimeoutMs: 40 },
    })
    await new Promise((done) => setTimeout(done, 60))
    expect(nonArray.tools.length).toBeGreaterThan(0)
    expect(missingList.tools.length).toBeGreaterThan(0)
    await runCleanups([...nonArray.cleanups, ...missingList.cleanups])
  })

  it('restricts child agent tools and caps the child sandbox', () => {
    const denies: unknown[] = []
    const handlers: Array<(payload: unknown) => void> = []
    const ctx: Record<string, unknown> = {
      tools: {
        register: () => () => undefined,
        schemas: () => [{ name: 'forgeloop_status' }, { name: 'forgeloop_submit_requirement' }],
        restrict: (input: unknown) => {
          denies.push(input)
        },
      },
      on: (event: string, handler: (payload: unknown) => void) => {
        if (event === 'agent/created') handlers.push(handler)
      },
    }
    const roleGuardConfig = { project: 'demo', roleGuard: { allow: ['forgeloop_status'] } }
    apply(ctx, roleGuardConfig)

    expect(denies).toHaveLength(1)
    expect(denies[0]).toEqual({ deny: ['forgeloop_submit_requirement'] })
    expect(handlers).toHaveLength(1)

    // 没有会话 append 的子 Agent 不写沙箱；有 append 的按委派降级为 workspace-write。
    handlers[0]?.({ agent: { session: {} } })
    const appended: unknown[] = []
    handlers[0]?.({
      agent: {
        session: { append: (event: string, payload: unknown) => appended.push({ event, payload }) },
      },
    })
    expect(appended).toHaveLength(1)
    expect(appended[0]).toMatchObject({
      event: 'sandbox/mode',
      payload: { mode: 'workspace-write', source: 'delegation' },
    })
  })
})

describe('tool surface gaps', () => {
  interface ToolDef {
    name: string
    execute(
      args: unknown,
      exec: Record<string, unknown>,
    ): Promise<{ ok: boolean; text: string; data?: unknown }>
  }

  function isToolDef(value: unknown): value is ToolDef {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
    return (
      typeof Reflect.get(value, 'name') === 'string' &&
      typeof Reflect.get(value, 'execute') === 'function'
    )
  }

  function toolOf(definitions: readonly unknown[], name: string): ToolDef {
    const found = definitions.find(
      (candidate): candidate is ToolDef => isToolDef(candidate) && candidate.name === name,
    )
    if (!found) throw new Error(`missing tool ${name}`)
    return found
  }

  function toolRuntime(extra: Record<string, unknown> = {}): ForgeLoopRuntime {
    runtime.close()
    const created = makeRuntime(extra)
    runtime = created
    return created
  }

  it('lists registered deployment targets and one rollout', async () => {
    const toolDir = join(dir, '.forgeloop', 'projects', PROJECT, 'deployments', 'tools')
    mkdirSync(toolDir, { recursive: true })
    const script = join(toolDir, 'deploy.py')
    writeFileSync(script, '')
    const live = toolRuntime({
      deployments: {
        enabled: true,
        tools: [
          {
            id: 't',
            kind: 'python',
            path: script,
            capabilities: ['preflight', 'apply'],
            timeoutSeconds: 10,
          },
        ],
        targets: [{ id: 'prod', toolId: 't', requirementId: 'req-1', approval: 'owner' }],
      },
    })
    const rollouts = toolOf(buildTools(live, live.config), 'forgeloop_rollouts')

    const listed = await rollouts.execute({}, {})
    expect(listed.ok).toBe(true)
    expect(arrayFieldOf(listed.data, 'targets')).toHaveLength(1)

    const missing = await rollouts.execute({ intent_id: 'intent-missing' }, {})
    expect(missing.ok).toBe(false)
    expect(missing.text).toContain('未找到部署 intent-missing')

    live.repo.deploymentStore.recordDeploymentIntent({
      intentId: 'intent-1',
      project: PROJECT,
      targetId: 'prod',
      requirementId: 'req-1',
      artifactSha256: 'a'.repeat(64),
      artifactPath: join(dir, 'artifact.tgz'),
      artifactVersion: '1.0.0',
      source: 'test',
      approval: 'owner',
      state: 'draft',
      createdAt: iso(),
      updatedAt: iso(),
    })
    const found = await rollouts.execute({ intent_id: 'intent-1' }, {})
    expect(found.ok).toBe(true)
    expect(found.text).toContain('部署 intent-1')
  })

  it('validates verification tool arguments and records material writes', async () => {
    const live = toolRuntime()
    const definitions = buildTools(live, live.config)
    const material = toolOf(definitions, 'forgeloop_write_verification_material')
    expect((await material.execute({}, {})).text).toContain('req_id is required')
    expect((await material.execute({ req_id: 'req-x' }, {})).text).toContain('path is required')
    expect(
      (await material.execute({ req_id: 'req-x', path: 'verification/a.js' }, {})).text,
    ).toContain('content is required')
    expect(
      (await material.execute({ req_id: 'req-x', path: 'verification/a.js', content: 42 }, {}))
        .text,
    ).toContain('content is required')
    const denied = await material.execute(
      {
        req_id: 'req-x',
        path: 'verification/a.js',
        content: 'echo hi',
        session_id: 'sess-1',
        attempt_id: 'attempt-1',
      },
      {},
    )
    expect(denied.ok).toBe(false)
    expect(denied.text).toContain('没有正在进行的验证')

    const check = toolOf(definitions, 'forgeloop_run_verification_check')
    expect((await check.execute({}, {})).text).toContain('req_id is required')
    expect((await check.execute({ req_id: 'req-x' }, {})).text).toContain('label is required')
    const checked = await check.execute(
      { req_id: 'req-x', label: 'unit', session_id: 'sess-1', attempt_id: 'attempt-1' },
      {},
    )
    expect(checked.ok).toBe(false)
  })

  it('validates ops log and project doc arguments', async () => {
    const live = toolRuntime()
    const definitions = buildTools(live, live.config)
    const logs = toolOf(definitions, 'forgeloop_ops_logs')
    expect((await logs.execute({}, {})).text).toContain('artifact_id is required')
    expect((await logs.execute({ artifact_id: 'a' }, {})).text).toContain('log_id is required')
    expect((await logs.execute({ artifact_id: 'a', log_id: 'l', lines: 'x' }, {})).text).toContain(
      'lines must be an integer between 1 and 500',
    )
    expect((await logs.execute({ artifact_id: 'a', log_id: 'l', lines: 5 }, {})).ok).toBe(false)

    const writer = toolOf(definitions, 'forgeloop_write_project_doc')
    expect((await writer.execute({}, {})).text).toContain('path is required')
    expect((await writer.execute({ path: 'docs/a.md' }, {})).text).toContain('content is required')
    const written = await writer.execute({ path: 'docs/a.md', content: '# A\n' }, {})
    expect(written.ok).toBe(true)
  })

  it('records assumption results and reviews through the tool surface', async () => {
    const live = toolRuntime()
    const definitions = buildTools(live, live.config)
    const reqId = submit('工具面需求')

    const assumption = toolOf(definitions, 'forgeloop_record_assumption_result')
    expect((await assumption.execute({}, {})).text).toContain(
      'req_id, assumption_id, status and evidence are required',
    )
    expect((await assumption.execute({ req_id: reqId, assumption_id: 'AS-1' }, {})).text).toContain(
      'required',
    )
    const noAnalysis = await assumption.execute(
      { req_id: reqId, assumption_id: 'AS-1', status: 'validated', evidence: '记录' },
      {},
    )
    expect(noAnalysis.ok).toBe(false)
    expect(noAnalysis.text).toContain('尚无结构化分析')

    const review = toolOf(definitions, 'forgeloop_review_requirement')
    expect((await review.execute({}, {})).text).toContain('req_id is required')
    const missing = await review.execute({ req_id: 'req-missing' }, {})
    expect(missing.ok).toBe(false)
    expect(missing.text).toContain('未找到需求 req-missing')
  })

  it('denies subagent submissions and tags session submissions', async () => {
    const live = toolRuntime()
    const scoped = buildScopedTools((exec) =>
      asyncResult(() => ({
        ok: true,
        scope: {
          runtime: live,
          config: live.config,
          ...(typeof exec['sessionId'] === 'string' ? { sessionId: exec['sessionId'] } : {}),
          ...(exec['subagent'] === true ? { subagent: true } : {}),
        },
      })),
    )
    const submitTool = toolOf(scoped, 'forgeloop_submit_requirement')

    const denied = await submitTool.execute({ text: '子 Agent 需求' }, { subagent: true })
    expect(denied.ok).toBe(false)
    expect(denied.text).toContain('子 Agent 会话不能提交新需求')

    const accepted = await submitTool.execute({ text: '会话需求' }, { sessionId: 'sess-1' })
    expect(accepted.ok).toBe(true)
    expect(live.repo.listRequirements(PROJECT)).toHaveLength(1)
  })

  it('reports a broken requirement library instead of throwing', async () => {
    const live = toolRuntime()
    const libraryDir = join(dir, 'docs/product/library')
    mkdirSync(libraryDir, { recursive: true })
    writeFileSync(join(libraryDir, 'broken.md'), '<!-- library\n{ not json }\n-->\n正文\n')
    const entry = toolOf(buildTools(live, live.config), 'forgeloop_read_library_entry')
    const failed = await entry.execute({ id: 'broken' }, {})
    expect(failed.ok).toBe(false)
    expect(failed.text).toContain('需求库不可用')
  })
})

describe('service recovery gaps', () => {
  it('requeues automatic advance after recovering an interrupted subagent review', async () => {
    runtime.close()
    runtime = makeRuntime({ autoAdvance: true })
    const reqId = submit('恢复需求')
    runtime.repo.setStatus(
      reqId,
      'blocked',
      '上一次执行被宿主中断（2026-11-08T00:00:00.000Z）：一次性工作副本已丢弃，可重新执行',
    )
    runtime.repo.lineage.recordSessionLink({
      childSessionId: 'child-1',
      parentSessionId: 'parent-1',
      project: PROJECT,
      role: 'verify',
      reqId,
      requirementVersion: 1,
      phase: 'review',
      state: 'running',
      now: iso(),
    })

    const recovered = await runtime.recoverInterruptedSubagentAnalyses()

    expect(recovered).toContain(`${reqId}:advance:requeued`)
    expect(runtime.repo.lineage.sessionLink('child-1')?.state).toBe('failed')
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('specified')
    // 尚未获得授权：重新排队只走到判定，不会凭空生成推进请求。
    expect(runtime.repo.requestsFor(reqId)).toHaveLength(0)
  })
})
