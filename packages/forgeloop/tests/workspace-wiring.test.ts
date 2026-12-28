import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { apply, waitForWorkspaceMode } from '../src/index.js'
import { projectDir, resolveConfig, type RawConfig } from '../src/config.js'
import { UNBOUND_WORKSPACE_MESSAGE, installSessionSurface } from '../src/session/index.js'
import { workspaceProjectName, type WorkspaceIdentity } from '../src/runtime/workspace-tenants.js'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import {
  booleanFieldOf,
  fieldOf,
  recordOf,
  requireValue,
  stringFieldOf,
} from './support/runtime.js'
import { asyncResult } from './support/runtime.js'

/**
 * 插件装配层的工作区模式：有 DSH 工作区服务时按会话解析租户并拒绝未绑定会话；
 * 没有该服务的宿主（headless）保持单项目兼容。这里不启动真实 DSH，只固定装配接线。
 */

interface RegisteredRoute {
  path: string
  methods: string[]
  fetch: (request: Request) => Promise<Response>
}

interface RegisteredTool {
  name: string
  execute(args: unknown, exec: Record<string, unknown>): Promise<unknown>
}

type Cleanup = () => Promise<void> | void

function isCleanup(value: unknown): value is Cleanup {
  return typeof value === 'function'
}

interface ToolStatus {
  readonly ok: boolean
  readonly text: string
}

function toolStatus(value: unknown): ToolStatus {
  return { ok: booleanFieldOf(value, 'ok'), text: stringFieldOf(value, 'text') }
}

function errorCode(payload: Record<string, unknown>): string {
  return stringFieldOf(payload['error'], 'code')
}

function boardProject(payload: Record<string, unknown>): string {
  return stringFieldOf(payload['value'], 'project')
}

let dir = ''
let cleanups: Cleanup[] = []

function workspace(id: string): WorkspaceIdentity {
  return { id, path: join(dir, `workspace-${id}`), title: id }
}

function host(
  options: {
    workspaces?: readonly WorkspaceIdentity[]
    /** 工作区服务晚于插件 apply 注册的毫秒数；用于固定装载竞态。 */
    registryDelayMs?: number
    sessions?: Record<string, string>
    readSession?: (sessionId: string) => Promise<{ session?: { cwd?: string } }>
    byPathThrows?: boolean
    /** 模拟 Web 宿主：暴露 webServer，但不提供工作区服务。 */
    webServer?: boolean
  } = {},
) {
  const tools: RegisteredTool[] = []
  const routes: RegisteredRoute[] = []
  const services: Record<string, unknown> = {}
  if (options.webServer === true) services['webServer'] = { getOrigin: () => 'http://localhost' }
  const installRegistry = () => {
    services['workspaceRegistry'] = {
      list: () => [...requireValue(options.workspaces)],
      resolveByPath: (path: string) =>
        asyncResult(() => {
          if (options.byPathThrows === true) throw new Error('ENOENT')
          return requireValue(options.workspaces).find((item) => item.path === path)
        }),
    }
  }
  if (options.workspaces) {
    if (options.registryDelayMs !== undefined && options.registryDelayMs > 0)
      setTimeout(installRegistry, options.registryDelayMs)
    else installRegistry()
  }
  services['sessions'] = {
    get: (sessionId: string) => {
      const cwd = options.sessions?.[sessionId]
      return cwd !== undefined && cwd !== '' ? { header: { cwd } } : undefined
    },
  }
  if (options.readSession) {
    services['sessionQuery'] = { readSession: options.readSession }
  }
  const ctx: Record<string, unknown> = {
    agents: {},
    agentLoop: {},
    get: (name: string) => services[name],
    tools: {
      register: (definition: RegisteredTool) => {
        tools.push(definition)
        return () => undefined
      },
    },
    effect: (callback: () => unknown) => {
      const cleanup = callback()
      if (isCleanup(cleanup)) cleanups.push(cleanup)
      return () => undefined
    },
    inject: (_deps: readonly string[], callback: (scope: unknown) => void) => {
      callback({
        connection: {
          fetch: {
            register: (route: RegisteredRoute) => {
              routes.push(route)
              return () => asyncResult(() => undefined)
            },
          },
        },
        effect: (callback2: () => unknown) => {
          const cleanup = callback2()
          if (isCleanup(cleanup)) cleanups.push(cleanup)
          return () => undefined
        },
      })
    },
  }
  return { ctx, tools, routes }
}

interface HostWorkspaceRecord {
  readonly id: string
  readonly title?: string
  readonly path?: string
  readonly defaultEnvironmentId?: string
}

function hostWorkspaceRegistry(options: {
  readonly listed?: readonly HostWorkspaceRecord[]
  readonly resolved: (cwd: string) => HostWorkspaceRecord | undefined
  readonly mainDirectory?: (id: string) => unknown
  readonly cwd: string
}) {
  const hosted = host()
  const get = hosted.ctx['get']
  hosted.ctx['get'] = (name: string): unknown => {
    if (name === 'workspaceRegistry') {
      return {
        list: () => [...(options.listed ?? [])],
        resolveByPath: (path: string) => Promise.resolve(options.resolved(path)),
        ...(options.mainDirectory === undefined
          ? {}
          : { environments: { mainDirectory: options.mainDirectory } }),
      }
    }
    if (name === 'sessions') return { get: () => ({ header: { cwd: options.cwd } }) }
    const result: unknown =
      typeof get === 'function' ? Reflect.apply(get, hosted.ctx, [name]) : undefined
    return result
  }
  return hosted
}

function workspaceProjectPathOf(id: string, workspacePath: string): string {
  return projectDir(
    resolveConfig(
      { ...rawConfig(), project: workspaceProjectName(id), projectPath: workspacePath },
      dir,
    ),
  )
}

function boardWorkspacePath(payload: Record<string, unknown>): string {
  return stringFieldOf(recordOf(recordOf(payload['value'])['workspace']), 'path')
}

function rawConfig(): RawConfig {
  return {
    project: 'legacy',
    projectPath: join(dir, 'legacy-project'),
    recordsRoot: join(dir, 'records'),
    owner: 'owner',
    pollSeconds: 3600,
    autoAdvance: false,
  }
}

async function call(
  route: RegisteredRoute,
  body: Record<string, unknown>,
): Promise<{ status: number; payload: Record<string, unknown> }> {
  const response = await route.fetch(
    new Request('http://localhost/api/forgeloop/board', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
  const decoded: unknown = await response.json()
  return {
    status: response.status,
    payload: recordOf(decoded),
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('等待条件超时')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-wiring-'))
  cleanups = []
})

afterEach(async () => {
  for (const cleanup of cleanups.reverse()) {
    try {
      await cleanup()
    } catch {
      // 每个清理独立执行。
    }
  }
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('plugin wiring with DSH workspaces', () => {
  it('accepts a DSH 0.4 rewind session with lineage', async () => {
    const hosted = host({ workspaces: [workspace('a')] })
    apply(hosted.ctx, rawConfig())
    const submit = requireValue(
      hosted.tools.find((tool) => tool.name === 'forgeloop_submit_requirement'),
    )
    const header = { origin: 'rewind', parentSession: 'source', cwd: workspace('a').path }
    const session = { id: 'human-session', header }
    const result = toolStatus(
      await submit.execute({ text: '需求：展示停滞原因与最后进展' }, { agent: { session } }),
    )
    expect(result.ok).toBe(true)
  })

  it.each([
    { origin: 'subagent' },
    { parentSession: 'human-session' },
    { origin: 'side', parentSession: 'source' },
    { origin: 'rewind', parentSession: 'child', delegationDepth: 1 },
  ])('refuses child submissions even in a bound workspace with header %j', async (header) => {
    const hosted = host({ workspaces: [workspace('a')] })
    apply(hosted.ctx, rawConfig())
    const submit = requireValue(
      hosted.tools.find((tool) => tool.name === 'forgeloop_submit_requirement'),
    )
    const session = { id: 'child-session', header: { ...header, cwd: workspace('a').path } }
    const result = toolStatus(await submit.execute({ text: '创建新需求' }, { agent: { session } }))
    expect(result.ok).toBe(false)
    expect(result.text).toContain('子 Agent 会话不能提交新需求')
  })

  it('preloads registered workspaces into isolated record directories', async () => {
    const hosted = host({ workspaces: [workspace('a'), workspace('b')] })
    apply(hosted.ctx, rawConfig())

    const config = resolveConfig(rawConfig(), dir)
    const projectA = projectDir({
      ...config,
      project: 'ws-a',
      projectPath: workspace('a').path,
    })
    await waitFor(() => existsSync(projectA))

    expect(projectA).toContain('ws-a')
    expect(hosted.routes).toHaveLength(1)
    expect(hosted.tools.length).toBeGreaterThan(0)
  })

  it('resolves the tenant from the requirement when the session cwd is unbound', async () => {
    const hosted = host({
      workspaces: [workspace('a')],
      sessions: { 'session-a': workspace('a').path },
    })
    apply(hosted.ctx, rawConfig())
    const bound = { agent: { session: { header: { cwd: workspace('a').path } } } }
    const submit = requireValue(
      hosted.tools.find((tool) => tool.name === 'forgeloop_submit_requirement'),
    )
    const submitted = await submit.execute({ text: '需求：展示停滞原因与最后进展' }, bound)
    const status = requireValue(hosted.tools.find((tool) => tool.name === 'forgeloop_status'))
    const listed = `${JSON.stringify(await status.execute({}, bound))}${JSON.stringify(submitted)}`
    const reqId = /req-[0-9]{8,}-[a-z0-9]+/u.exec(listed)?.[0]
    expect(reqId).toBeDefined()

    const check = requireValue(
      hosted.tools.find((tool) => tool.name === 'forgeloop_run_verification_check'),
    )
    const unbound = { agent: { session: { header: { cwd: join(dir, 'not-a-workspace') } } } }
    const resolved = toolStatus(await check.execute({ req_id: reqId, label: 'smoke' }, unbound))
    expect(resolved.text).toContain('没有正在进行的验证')
    expect(resolved.text).not.toContain('没有绑定 DSH 工作区')

    const missing = toolStatus(
      await check.execute({ req_id: 'req-19990101-nope', label: 'smoke' }, unbound),
    )
    expect(missing.text).toContain('没有绑定 DSH 工作区')
  })

  it('rejects tool calls and board requests that are not bound to a workspace', async () => {
    const hosted = host({
      workspaces: [workspace('a')],
      sessions: { 'session-a': workspace('a').path, 'session-unknown': join(dir, 'elsewhere') },
    })
    apply(hosted.ctx, rawConfig())
    const status = hosted.tools.find((tool) => tool.name === 'forgeloop_status')
    expect(status).toBeDefined()

    const noAgent = toolStatus(await requireValue(status).execute({}, {}))
    expect(noAgent.ok).toBe(false)
    expect(noAgent.text).toContain('工作区')

    const missing = await call(requireValue(hosted.routes[0]), { endpoint: 'board' })
    expect(missing.status).toBe(400)
    expect(errorCode(missing.payload)).toBe('session_required')

    const unbound = await call(requireValue(hosted.routes[0]), {
      endpoint: 'board',
      sessionId: 'session-unknown',
    })
    expect(unbound.status).toBe(403)
    expect(errorCode(unbound.payload)).toBe('workspace_unbound')

    const unboundTool = toolStatus(
      await requireValue(status).execute(
        {},
        { agent: { session: { header: { cwd: join(dir, 'not-a-workspace') } } } },
      ),
    )
    expect(unboundTool.ok).toBe(false)
    expect(unboundTool.text).toContain('工作区')
  })

  it('resolves a cold session through its persisted header', async () => {
    const hosted = host({
      workspaces: [workspace('a')],
      readSession: () => asyncResult(() => ({ session: { cwd: workspace('a').path } })),
    })
    apply(hosted.ctx, rawConfig())

    const board = await call(requireValue(hosted.routes[0]), {
      endpoint: 'board',
      sessionId: 'session-cold',
    })

    expect(board.status).toBe(200)
    expect(boardProject(board.payload)).toBe('ws-a')
  })

  it('rejects a session whose persisted lookup fails or records no cwd', async () => {
    const throwing = host({
      workspaces: [workspace('a')],
      readSession: () =>
        asyncResult(() => {
          throw new Error('missing session')
        }),
    })
    apply(throwing.ctx, rawConfig())
    const failed = await call(requireValue(throwing.routes[0]), {
      endpoint: 'board',
      sessionId: 'session-missing',
    })
    expect(failed.status).toBe(403)

    const empty = host({
      workspaces: [workspace('a')],
      readSession: () => asyncResult(() => ({ session: {} })),
    })
    apply(empty.ctx, rawConfig())
    const noCwd = await call(requireValue(empty.routes[0]), {
      endpoint: 'board',
      sessionId: 'session-nocwd',
    })
    expect(noCwd.status).toBe(403)
  })

  it('treats a registry path lookup failure as an unbound session', async () => {
    const hosted = host({
      workspaces: [workspace('a')],
      byPathThrows: true,
      sessions: { 'session-x': join(dir, 'somewhere') },
    })
    apply(hosted.ctx, rawConfig())

    const board = await call(requireValue(hosted.routes[0]), {
      endpoint: 'board',
      sessionId: 'session-x',
    })

    expect(board.status).toBe(403)
    expect(errorCode(board.payload)).toBe('workspace_unbound')
  })

  it('refuses business input from a session outside every workspace', async () => {
    const hosted = host({ workspaces: [workspace('a')] })
    let listener: ((payload: unknown, next: () => Promise<unknown>) => Promise<unknown>) | undefined
    hosted.ctx['on'] = (_event: string, handler: typeof listener) => {
      listener = handler
      return () => undefined
    }
    hosted.ctx['agentPresets'] = {
      register: () => asyncResult(() => () => asyncResult(() => undefined)),
      composedPreset: () => 'forgeloop',
    }
    apply(hosted.ctx, rawConfig())

    const decision = await requireValue(listener)(
      {
        agent: {
          session: {
            id: 'session-outside',
            header: { agentPreset: 'forgeloop', cwd: join(dir, 'outside') },
            append: () => undefined,
          },
          ctx: {},
        },
        messages: [
          { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '需求' }] },
        ],
        turn: 1,
      },
      () => asyncResult(() => ({ kind: 'enter', messages: [] })),
    )

    expect(decision).toEqual({ kind: 'reject' })
    expect(UNBOUND_WORKSPACE_MESSAGE).toContain('工作区')
  })

  it('serves the workspace board for a bound session', async () => {
    const hosted = host({
      workspaces: [workspace('a')],
      sessions: { 'session-a': workspace('a').path },
    })
    apply(hosted.ctx, rawConfig())
    const status = requireValue(hosted.tools.find((tool) => tool.name === 'forgeloop_status'))
    const scoped = await status.execute(
      {},
      {
        agent: { session: { header: { cwd: workspace('a').path } } },
      },
    )
    expect(booleanFieldOf(scoped, 'ok')).toBe(true)

    const board = await call(requireValue(hosted.routes[0]), {
      endpoint: 'board',
      sessionId: 'session-a',
    })
    expect(board.status).toBe(200)
    const value = recordOf(board.payload['value'])
    const workspaceView = recordOf(fieldOf(value, 'workspace'))
    expect(stringFieldOf(value, 'project')).toBe('ws-a')
    expect(stringFieldOf(workspaceView, 'title')).toBe('a')
    expect(stringFieldOf(workspaceView, 'id')).toBe('a')
    expect(stringFieldOf(workspaceView, 'path')).toBe(workspace('a').path)
  })
  it('resolves workspace mode when the service registers after apply', async () => {
    const hosted = host({
      workspaces: [workspace('a')],
      registryDelayMs: 150,
      sessions: { 'session-a': workspace('a').path },
    })
    apply(hosted.ctx, rawConfig())
    const status = requireValue(hosted.tools.find((tool) => tool.name === 'forgeloop_status'))

    const scoped = await status.execute(
      {},
      { agent: { session: { header: { cwd: workspace('a').path } } } },
    )

    expect(booleanFieldOf(scoped, 'ok')).toBe(true)
  })

  it('fails closed when a web host never exposes the workspace service', async () => {
    const hosted = host({ webServer: true })
    apply(hosted.ctx, rawConfig(), { modeWait: { pollMs: 5, webTimeoutMs: 40 } })
    const status = requireValue(hosted.tools.find((tool) => tool.name === 'forgeloop_status'))

    await expect(status.execute({}, {})).rejects.toThrow('工作区服务未就绪')
  })

  it('routes a bound business session through its workspace tenant', async () => {
    const hosted = host({ workspaces: [workspace('a')] })
    let listener: ((payload: unknown, next: () => Promise<unknown>) => Promise<unknown>) | undefined
    hosted.ctx['on'] = (_event: string, handler: typeof listener) => {
      listener = handler
      return () => undefined
    }
    hosted.ctx['agentPresets'] = {
      register: () => asyncResult(() => () => asyncResult(() => undefined)),
      composedPreset: () => 'forgeloop',
    }
    apply(hosted.ctx, rawConfig(), {
      modeWait: { pollMs: 5, plainTimeoutMs: 200, webTimeoutMs: 200 },
    })

    const decision = await requireValue(listener)(
      {
        agent: {
          session: {
            id: 'session-bound',
            header: { agentPreset: 'forgeloop', cwd: workspace('a').path },
            append: () => undefined,
          },
          ctx: {},
        },
        messages: [
          { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '需求 A' }] },
        ],
        turn: 1,
      },
      () => asyncResult(() => ({ kind: 'enter', messages: [] })),
    )

    expect(decision).toEqual({ kind: 'reject' })
  })
})

describe('host mode detection', () => {
  it('detects an already registered workspace service', async () => {
    expect(
      await waitForWorkspaceMode(
        () => ({}),
        () => false,
      ),
    ).toBe('workspace')
  })

  it('waits for a late registration instead of falling back to single mode', async () => {
    let registry: Record<string, unknown> | undefined
    setTimeout(() => {
      registry = {}
    }, 80)

    const mode = await waitForWorkspaceMode(
      () => registry,
      () => false,
      {
        pollMs: 10,
        plainTimeoutMs: 1000,
      },
    )

    expect(mode).toBe('workspace')
  })

  it('switches to the web budget when web services appear after the first poll', async () => {
    vi.useFakeTimers()
    try {
      let web = false
      let registry: Record<string, unknown> | undefined
      const pending = waitForWorkspaceMode(
        () => registry,
        () => web,
        { pollMs: 5, plainTimeoutMs: 40, webTimeoutMs: 400 },
      )
      await vi.advanceTimersByTimeAsync(20)
      web = true
      await vi.advanceTimersByTimeAsync(80)
      registry = {}
      await vi.advanceTimersByTimeAsync(5)
      await expect(pending).resolves.toBe('workspace')
    } finally {
      vi.useRealTimers()
    }
  })

  it('falls back to single mode only for a non-web host', async () => {
    const mode = await waitForWorkspaceMode(
      () => undefined,
      () => false,
      {
        pollMs: 5,
        plainTimeoutMs: 30,
      },
    )

    expect(mode).toBe('single')
  })

  it('fails closed for a web host whose workspace service never appears', async () => {
    const mode = await waitForWorkspaceMode(
      () => undefined,
      () => true,
      {
        pollMs: 5,
        webTimeoutMs: 30,
      },
    )

    expect(mode).toBe('unavailable')
  })
})

describe('plugin wiring without a workspace service', () => {
  it('keeps the single-project mode for hosts without DSH workspaces', async () => {
    const hosted = host()
    apply(hosted.ctx, rawConfig())
    const status = requireValue(hosted.tools.find((tool) => tool.name === 'forgeloop_status'))

    const unscoped = await status.execute({}, {})
    expect(booleanFieldOf(unscoped, 'ok')).toBe(true)

    const board = await call(requireValue(hosted.routes[0]), { endpoint: 'board' })
    expect(board.status).toBe(200)
    expect(boardProject(board.payload)).toBe('legacy')
  })
})

describe('business session intake with workspaces', () => {
  it('rejects a business session that is not bound to any workspace', async () => {
    let listener: ((payload: unknown, next: () => Promise<unknown>) => Promise<unknown>) | undefined
    const ctx = {
      on: (_event: string, handler: typeof listener) => {
        listener = handler
        return () => undefined
      },
      agentPresets: { register: () => asyncResult(() => () => asyncResult(() => undefined)) },
    }
    const surface = installSessionSurface(ctx, {
      log: () => undefined,
      tenants: { forCwd: () => asyncResult(() => undefined) },
    })
    expect(listener).toBeDefined()
    const decision = await requireValue(listener)(
      {
        agent: {
          session: {
            id: 'session-unbound',
            header: { agentPreset: 'forgeloop', cwd: join(dir, 'not-a-workspace') },
            append: () => undefined,
          },
          ctx: {},
        },
        messages: [
          {
            role: 'user',
            source: { kind: 'user' },
            content: [{ type: 'text', text: '做一个业务功能' }],
          },
        ],
        turn: 1,
      },
      () => asyncResult(() => ({ kind: 'enter', messages: [] })),
    )

    expect(decision).toEqual({ kind: 'reject' })
    expect(UNBOUND_WORKSPACE_MESSAGE).toContain('工作区')
    await surface.dispose()
  })

  it('reuses one intake per workspace for bound sessions', async () => {
    const submissions: unknown[] = []
    const config = resolveConfig(rawConfig(), dir)
    const runtime = new ForgeLoopRuntime({ ctx: {}, config })
    cleanups.push(() => {
      runtime.close()
    })
    runtime.submit = (input) => {
      submissions.push(input)
      return { ok: false, code: 'blocked', message: '测试阻止继续', data: undefined }
    }
    let listener: ((payload: unknown, next: () => Promise<unknown>) => Promise<unknown>) | undefined
    const surface = installSessionSurface(
      {
        on: (_event: string, handler: typeof listener) => {
          listener = handler
          return () => undefined
        },
        agentPresets: { register: () => asyncResult(() => () => asyncResult(() => undefined)) },
      },
      {
        log: () => undefined,
        tenants: {
          forCwd: (cwd) =>
            asyncResult(() =>
              cwd === workspace('a').path ? { id: 'tenant-a', runtime, config } : undefined,
            ),
        },
      },
    )
    const payload = {
      agent: {
        session: {
          id: 'session-a',
          header: { agentPreset: 'forgeloop', cwd: workspace('a').path },
          append: () => undefined,
        },
        ctx: {},
      },
      messages: [
        {
          role: 'user',
          source: { kind: 'user' },
          content: [{ type: 'text', text: '请把看板加状态过滤' }],
        },
      ],
      turn: 1,
    }

    await requireValue(listener)(payload, () =>
      asyncResult(() => ({ kind: 'enter', messages: [] })),
    )
    await requireValue(listener)(
      {
        ...payload,
        messages: [
          {
            id: 'message-2',
            role: 'user',
            source: { kind: 'user' },
            content: [{ type: 'text', text: '请把订单页加导出按钮' }],
          },
        ],
        turn: 2,
      },
      () => asyncResult(() => ({ kind: 'enter', messages: [] })),
    )

    expect(submissions).toHaveLength(2)
    await surface.dispose()
  })

  it('rejects when no workspace source and no single-project runtime exist', async () => {
    let listener: ((payload: unknown, next: () => Promise<unknown>) => Promise<unknown>) | undefined
    const surface = installSessionSurface(
      {
        on: (_event: string, handler: typeof listener) => {
          listener = handler
          return () => undefined
        },
        agentPresets: { register: () => asyncResult(() => () => asyncResult(() => undefined)) },
      },
      {},
    )

    const decision = await requireValue(listener)({ agent: undefined, messages: [] }, () =>
      asyncResult(() => ({
        kind: 'enter',
        messages: [],
      })),
    )

    expect(decision).toEqual({ kind: 'reject' })
    await surface.dispose()
  })

  it('leaves non-ForgeLoop presets to the next handler and survives registration failures', async () => {
    let listener: ((payload: unknown, next: () => Promise<unknown>) => Promise<unknown>) | undefined
    const surface = installSessionSurface(
      {
        on: (_event: string, handler: typeof listener) => {
          listener = handler
          return () => {
            throw new Error('listener dispose failed')
          }
        },
        agentPresets: {
          composedPreset: (ctx: { preset?: string }) => ctx.preset,
          register: () =>
            asyncResult(() => {
              throw new Error('register failed')
            }),
        },
      },
      { tenants: { forCwd: () => asyncResult(() => undefined) } },
    )
    const ready = await surface.ready
    expect(ready.ok).toBe(false)
    expect(ready.reason).toContain('register failed')

    const decision = await requireValue(listener)(
      {
        agent: {
          session: { id: 'chat', header: { agentPreset: 'forgeloop' } },
          ctx: { preset: 'other-preset' },
        },
        messages: [
          { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '聊天' }] },
        ],
      },
      () => asyncResult(() => ({ kind: 'enter', messages: [] })),
    )
    expect(decision).toEqual({ kind: 'enter', messages: [] })

    const noCwd = await requireValue(listener)(
      {
        agent: {
          session: { id: 'no-cwd', header: { agentPreset: 'forgeloop' } },
          ctx: { preset: 'forgeloop' },
        },
        messages: [
          { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '需求' }] },
        ],
      },
      () => asyncResult(() => ({ kind: 'enter', messages: [] })),
    )
    expect(noCwd).toEqual({ kind: 'reject' })

    await surface.dispose()
  })
})

it('reads a persisted session without a live registry and binds a workspace whose title is missing', async () => {
  const project = workspace('untitled')
  const hosted = host()
  const query = { readSession: () => Promise.resolve({ session: { cwd: project.path } }) }
  const untitled = { id: project.id, path: project.path }
  const registry = { list: () => [untitled], resolveByPath: () => untitled }
  hosted.ctx['get'] = (name: string): unknown => {
    if (name === 'workspaceRegistry') return registry
    return name === 'sessionQuery' ? query : undefined
  }
  apply(hosted.ctx, rawConfig())
  const board = await call(requireValue(hosted.routes[0]), {
    endpoint: 'board',
    sessionId: 'persisted',
  })
  expect(board.status).toBe(200)
  expect(boardProject(board.payload)).toBe('ws-untitled')
})

it('resolves DSH 0.4 workspaces from the default environment directory', async () => {
  const path = join(dir, 'dsh4-workspace')
  const hosted = host()
  const workspace = { id: 'v4', title: 'ForgeLoop', defaultEnvironmentId: 'env-4' }
  const registry = {
    list: () => [workspace],
    environments: { mainDirectory: (id: string) => (id === 'env-4' ? path : '') },
    resolveByPath: (candidate: string) =>
      Promise.resolve(candidate === path ? workspace : undefined),
  }
  hosted.ctx['get'] = (name: string): unknown => {
    if (name === 'workspaceRegistry') return registry
    if (name === 'sessions') return { get: () => ({ header: { cwd: path } }) }
    return undefined
  }
  apply(hosted.ctx, rawConfig())
  const board = await call(requireValue(hosted.routes[0]), {
    endpoint: 'board',
    sessionId: 'dsh4',
  })
  expect(board.status).toBe(200)
  expect(boardProject(board.payload)).toBe('ws-v4')
})

it('refuses a DSH 0.4 workspace whose default environment directory is missing', async () => {
  const cwd = join(dir, 'session-cwd')
  mkdirSync(cwd, { recursive: true })
  const workspace = {
    id: 'v4-missing',
    title: 'Missing',
    defaultEnvironmentId: 'env-missing',
  }
  const hosted = hostWorkspaceRegistry({
    listed: [workspace],
    resolved: () => workspace,
    mainDirectory: () => '',
    cwd,
  })
  apply(hosted.ctx, rawConfig())

  const board = await call(requireValue(hosted.routes[0]), {
    endpoint: 'board',
    sessionId: 'dsh4-missing',
  })

  expect(board.status).toBe(403)
  expect(errorCode(board.payload)).toBe('workspace_unbound')
  expect(existsSync(workspaceProjectPathOf(workspace.id, cwd))).toBe(false)
})

it('refuses a DSH 0.4 workspace whose default environment directory lookup throws', async () => {
  const cwd = join(dir, 'session-cwd-throws')
  mkdirSync(cwd, { recursive: true })
  const workspace = {
    id: 'v4-throws',
    title: 'Throws',
    defaultEnvironmentId: 'env-throws',
  }
  const hosted = hostWorkspaceRegistry({
    listed: [workspace],
    resolved: () => workspace,
    mainDirectory: () => {
      throw new Error('EnvironmentUnknownError')
    },
    cwd,
  })
  apply(hosted.ctx, rawConfig())

  const board = await call(requireValue(hosted.routes[0]), {
    endpoint: 'board',
    sessionId: 'dsh4-throws',
  })

  expect(board.status).toBe(403)
  expect(errorCode(board.payload)).toBe('workspace_unbound')
  expect(existsSync(workspaceProjectPathOf(workspace.id, cwd))).toBe(false)
})

it('refuses a DSH 0.4 workspace whose default environment directory is not a path', async () => {
  const cwd = join(dir, 'session-cwd-invalid')
  mkdirSync(cwd, { recursive: true })
  const workspace = {
    id: 'v4-invalid',
    title: 'Invalid',
    defaultEnvironmentId: 'env-invalid',
  }
  const hosted = hostWorkspaceRegistry({
    listed: [workspace],
    resolved: () => workspace,
    mainDirectory: () => ({ path: cwd }),
    cwd,
  })
  apply(hosted.ctx, rawConfig())

  const board = await call(requireValue(hosted.routes[0]), {
    endpoint: 'board',
    sessionId: 'dsh4-invalid',
  })

  expect(board.status).toBe(403)
  expect(errorCode(board.payload)).toBe('workspace_unbound')
  expect(existsSync(workspaceProjectPathOf(workspace.id, cwd))).toBe(false)
})

it('ignores listed workspaces without a usable path', async () => {
  const cwd = join(dir, 'session-cwd-unusable')
  mkdirSync(cwd, { recursive: true })
  const hosted = hostWorkspaceRegistry({
    listed: [
      { id: 'empty-path', path: '' },
      { id: 'no-path', title: 'No path' },
    ],
    resolved: () => undefined,
    cwd,
  })
  apply(hosted.ctx, rawConfig())
  const board = await call(requireValue(hosted.routes[0]), {
    endpoint: 'board',
    sessionId: 'unusable',
  })
  expect(board.status).toBe(403)
  expect(errorCode(board.payload)).toBe('workspace_unbound')
})

it('binds a session in a workspace subdirectory to the resolved workspace root', async () => {
  const root = join(dir, 'project-with-subdir')
  const cwd = join(root, 'packages', 'nested')
  mkdirSync(cwd, { recursive: true })
  const workspace = {
    id: 'v4-subdir',
    title: 'Subdir',
    defaultEnvironmentId: 'env-subdir',
  }
  const hosted = hostWorkspaceRegistry({
    listed: [],
    resolved: () => workspace,
    mainDirectory: (id) => (id === 'env-subdir' ? root : ''),
    cwd,
  })
  apply(hosted.ctx, rawConfig())

  const board = await call(requireValue(hosted.routes[0]), {
    endpoint: 'board',
    sessionId: 'dsh4-subdir',
  })

  expect(board.status).toBe(200)
  expect(boardProject(board.payload)).toBe('ws-v4-subdir')
  expect(boardWorkspacePath(board.payload)).toBe(root)
})

it('refuses a session in another project even when the registry resolves its cwd to a workspace', async () => {
  const projectA = join(dir, 'project-a')
  const projectB = join(dir, 'project-b')
  mkdirSync(projectA, { recursive: true })
  mkdirSync(projectB, { recursive: true })
  const workspace = {
    id: 'v4-cross',
    title: 'Cross',
    defaultEnvironmentId: 'env-cross',
  }
  const hosted = hostWorkspaceRegistry({
    listed: [workspace],
    resolved: () => workspace,
    mainDirectory: () => projectA,
    cwd: projectB,
  })
  apply(hosted.ctx, rawConfig())

  const board = await call(requireValue(hosted.routes[0]), {
    endpoint: 'board',
    sessionId: 'dsh4-cross',
  })

  expect(board.status).toBe(403)
  expect(errorCode(board.payload)).toBe('workspace_unbound')
})

it('resolves a DSH 0.4 workspace by default environment when it was not preloaded', async () => {
  const root = join(dir, 'project-late')
  mkdirSync(root, { recursive: true })
  const workspace = {
    id: 'v4-late',
    title: 'Late',
    defaultEnvironmentId: 'env-late',
  }
  const hosted = hostWorkspaceRegistry({
    listed: [],
    resolved: (cwd) => (cwd === root ? workspace : undefined),
    mainDirectory: (id) => (id === 'env-late' ? root : ''),
    cwd: root,
  })
  apply(hosted.ctx, rawConfig())

  const board = await call(requireValue(hosted.routes[0]), {
    endpoint: 'board',
    sessionId: 'dsh4-late',
  })

  expect(board.status).toBe(200)
  expect(boardProject(board.payload)).toBe('ws-v4-late')
  expect(boardWorkspacePath(board.payload)).toBe(root)
})

it('resolves a legacy workspace by its path when it was not preloaded', async () => {
  const root = join(dir, 'legacy-late')
  mkdirSync(root, { recursive: true })
  const workspace = { id: 'legacy-late', title: 'Legacy', path: root }
  const hosted = hostWorkspaceRegistry({
    listed: [],
    resolved: (cwd) => (cwd === root ? workspace : undefined),
    cwd: root,
  })
  apply(hosted.ctx, rawConfig())

  const board = await call(requireValue(hosted.routes[0]), {
    endpoint: 'board',
    sessionId: 'legacy-late',
  })

  expect(board.status).toBe(200)
  expect(boardProject(board.payload)).toBe('ws-legacy-late')
  expect(boardWorkspacePath(board.payload)).toBe(root)
})

it('rejects a tool request when the workspace registry disappears after discovery', async () => {
  const hosted = host()
  let registry: Record<string, unknown> | undefined = { list: () => [] }
  hosted.ctx['get'] = (name: string) => {
    if (name !== 'workspaceRegistry') return undefined
    const found = registry
    registry = undefined
    return found
  }
  apply(hosted.ctx, rawConfig())
  const status = requireValue(hosted.tools.find((item) => item.name === 'forgeloop_status'))
  await expect(status.execute({}, {})).rejects.toThrow('工作区服务在判定后消失')
  expect(existsSync(projectDir(resolveConfig(rawConfig(), dir)))).toBe(false)
})

it('serves the single-project business session through the same intake and records no workspace tenant', async () => {
  const hosted = host()
  let listener: ((payload: unknown, next: () => Promise<unknown>) => Promise<unknown>) | undefined
  hosted.ctx['on'] = (_name: string, handler: typeof listener) => {
    listener = handler
    return () => undefined
  }
  apply(hosted.ctx, rawConfig(), { modeWait: { plainTimeoutMs: 0 } })
  const events: string[] = []
  const session = {
    id: 'single-session',
    header: { agentPreset: 'forgeloop', cwd: join(dir, 'legacy-project') },
    append: (name: string) => events.push(name),
  }
  const decision = await requireValue(listener)(
    {
      agent: { session, ctx: {} },
      messages: [
        { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '进度如何？' }] },
      ],
      turn: 1,
    },
    () => Promise.resolve({ kind: 'enter', messages: [] }),
  )
  expect(decision).toEqual({ kind: 'reject' })
  expect(events).toContain('plugin:forgeloop/dialogue')
})

it('stops waiting for startup recovery after fifteen empty tenant polls', async () => {
  try {
    const hosted = host({ workspaces: [] })
    let started = false
    hosted.ctx['inject'] = (deps: string[], register: (scope: unknown) => void) => {
      if (!deps.includes('agents')) return
      register({
        effect: (install: () => Cleanup) => {
          vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
          cleanups.push(install())
          started = true
        },
      })
    }
    apply(hosted.ctx, rawConfig())
    await waitFor(() => started)
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(28000)
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(2000)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})
