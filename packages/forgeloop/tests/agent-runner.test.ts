import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AgentRunner } from '../src/runtime/agent-runner.js'

function event(type: string, data: unknown) {
  return { type, seq: 0, time: 0, data }
}

function fakeContext(options: {
  events: unknown[]
  behavior?: 'complete' | 'hang' | 'throw' | 'manual'
  onCancel?: () => void
  onMount?: (id: string) => void
  onDeny?: (names: string[]) => void
}) {
  let cancelled = false
  let release: (() => void) | undefined
  const agent = {
    id: 'session-fake',
    session: {
      get seq() {
        return options.events.length
      },
      inheritedEventCount: 0,
      snapshotEvents: (fromSeq: number, toSeqExclusive: number) =>
        options.events.slice(fromSeq, toSeqExclusive),
    },
    followup: vi.fn(),
    whenIdle: () => {
      if (options.behavior === 'throw') return Promise.reject(new Error('boom'))
      if (options.behavior === 'manual') {
        return new Promise<void>((resolve) => {
          release = resolve
        })
      }
      if (options.behavior === 'hang') {
        return new Promise<void>((resolve) => {
          setTimeout(() => resolve(), 60_000).unref?.()
          const interval = setInterval(() => {
            if (cancelled) {
              clearInterval(interval)
              resolve()
            }
          }, 1)
          interval.unref?.()
        })
      }
      return Promise.resolve()
    },
    cancel: () => {
      cancelled = true
      options.onCancel?.()
    },
  }
  return {
    release: () => release?.(),
    ctx: {
      agents: {
        create: async (createOptions: Record<string, unknown>) => {
          const setup = createOptions.setup as ((ctx: unknown) => unknown) | undefined
          await setup?.({
            tools: {
              restrict: (filter: { deny: string[] }) => {
                options.onDeny?.(filter.deny)
                return () => undefined
              },
            },
          })
          return { agent, dispose: async () => undefined }
        },
      },
      agentPresets: {
        mount: async (_ctx: unknown, id: string) => {
          options.onMount?.(id)
          return { id }
        },
      },
      tools: { schemas: () => [{ name: 'bash' }, { name: 'fs' }] },
      agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: 'm' }) },
    },
    agent,
  }
}

function request(overrides: Partial<Parameters<AgentRunner['run']>[0]> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'forgeloop-agent-'))
  return {
    role: 'verify' as const,
    cwd: dir,
    prompt: 'p',
    permission: 'workspace-write' as const,
    timeoutMs: 5_000,
    transcriptPath: join(dir, 'transcript.jsonl'),
    ...overrides,
  }
}

describe('AgentRunner result extraction', () => {
  it('returns the assistant text and turn reason for a completed turn', async () => {
    const { ctx } = fakeContext({
      events: [
        event('turn/start', { turn: 1 }),
        event('tool/call', { name: 'bash' }),
        event('assistant/message', {
          message: {
            content: [
              { type: 'reasoning', text: 'secret' },
              { type: 'text', text: 'done' },
            ],
          },
        }),
        event('turn/end', { reason: { kind: 'completed' } }),
      ],
    })
    const runner = new AgentRunner({
      ctx: ctx as never,
      agent: { provider: '', model: '', timeoutSeconds: 60 },
    })
    const result = await runner.run(request())
    expect(result.status).toBe('completed')
    expect(result.text).toBe('done')
    expect(result.toolCalls).toEqual(['bash'])
    expect(readFileSync(result.transcriptPath, 'utf8')).toContain('assistant/message')
  })

  it('cancels a turn that makes no progress for the idle limit', async () => {
    const { ctx } = fakeContext({ events: [], behavior: 'hang' })
    const runner = new AgentRunner({
      ctx: ctx as never,
      agent: { provider: '', model: '', timeoutSeconds: 60, idleTimeoutSeconds: 1 },
    })
    const result = await runner.run(request())
    expect(result.status).toBe('timeout')
    expect(result.reason).toContain('没有新进展')
    expect(result.reason).toContain('1 秒')
  })

  it('cancels a session turn that makes no progress', async () => {
    const { ctx } = fakeContext({ events: [], behavior: 'hang' })
    const runner = new AgentRunner({
      ctx: ctx as never,
      agent: { provider: '', model: '', timeoutSeconds: 60, idleTimeoutSeconds: 1 },
    })
    const dir = mkdtempSync(join(tmpdir(), 'forgeloop-agent-'))
    const session = await runner.open({
      role: 'dev',
      cwd: dir,
      permission: 'workspace-write',
    })
    const result = await session.send({
      prompt: 'p',
      timeoutMs: 5_000,
      transcriptPath: join(dir, 'session.jsonl'),
    })
    expect(result.status).toBe('timeout')
    expect(result.reason).toContain('没有新进展')
  })

  it('maps a provider error to error with its message', async () => {
    const { ctx } = fakeContext({
      events: [
        event('assistant/message', { message: { content: [{ type: 'text', text: 'partial' }] } }),
        event('turn/end', { reason: { kind: 'error', error: { message: 'provider down' } } }),
      ],
    })
    const runner = new AgentRunner({
      ctx: ctx as never,
      agent: { provider: '', model: '', timeoutSeconds: 60 },
    })
    const result = await runner.run(request())
    expect(result.status).toBe('error')
    expect(result.reason).toContain('provider down')
  })

  it('treats a completed turn with no text as an error, not success', async () => {
    const { ctx } = fakeContext({
      events: [event('turn/end', { reason: { kind: 'completed' } })],
    })
    const runner = new AgentRunner({
      ctx: ctx as never,
      agent: { provider: '', model: '', timeoutSeconds: 60 },
    })
    const result = await runner.run(request())
    expect(result.status).toBe('error')
    expect(result.reason).toContain('没有产出可用文本')
  })

  it('cancels and reports timeout instead of hanging forever', async () => {
    const { ctx } = fakeContext({
      events: [event('turn/end', { reason: { kind: 'aborted' } })],
      behavior: 'hang',
    })
    const runner = new AgentRunner({
      ctx: ctx as never,
      agent: { provider: '', model: '', timeoutSeconds: 60 },
    })
    const result = await runner.run(request({ timeoutMs: 20 }))
    expect(result.status).toBe('timeout')
    expect(result.reason).toContain('已取消')
  })

  it('surfaces a whenIdle failure as error', async () => {
    const { ctx } = fakeContext({ events: [], behavior: 'throw' })
    const runner = new AgentRunner({
      ctx: ctx as never,
      agent: { provider: '', model: '', timeoutSeconds: 60 },
    })
    const result = await runner.run(request())
    expect(result.status).toBe('error')
    expect(result.reason).toContain('boom')
  })

  it('requires an explicit selection or a host default model', () => {
    const runner = new AgentRunner({
      ctx: {} as never,
      agent: { provider: '', model: '', timeoutSeconds: 60 },
    })
    expect(() => runner.resolveSelection()).toThrow(/模型选择/)
    expect(
      new AgentRunner({
        ctx: {} as never,
        agent: { provider: 'x', model: 'y', timeoutSeconds: 60 },
      }).resolveSelection(),
    ).toEqual({ provider: 'x', model: 'y' })
  })
})

describe('AgentRunner tool-call budget', () => {
  function budgetEvents(): unknown[] {
    return [
      event('turn/start', { turn: 1 }),
      event('tool/call', { name: 'bash' }),
      event('tool/call', { name: 'bash' }),
      event('tool/call', { name: 'bash' }),
      event('assistant/message', { message: { content: [{ type: 'text', text: 'done' }] } }),
      event('turn/end', { reason: { kind: 'completed' } }),
    ]
  }

  it('fails a turn that exceeds the tool-call budget and keeps the count', async () => {
    const { ctx } = fakeContext({ events: budgetEvents() })
    const runner = new AgentRunner({
      ctx: ctx as never,
      agent: { provider: '', model: '', timeoutSeconds: 60, maxToolCallsPerTurn: 2 },
    })
    const result = await runner.run(request())
    expect(result.status).toBe('error')
    expect(result.reason).toBe('Agent 回合工具调用 3 次，超过上限 2 次；已取消')
    expect(result.toolCalls).toEqual(['bash', 'bash', 'bash'])
  })

  it('fails a session turn that exceeds the budget and allows an unlimited default', async () => {
    const over = fakeContext({ events: budgetEvents() })
    const runner = new AgentRunner({
      ctx: over.ctx as never,
      agent: { provider: '', model: '', timeoutSeconds: 60, maxToolCallsPerTurn: 2 },
    })
    const dir = mkdtempSync(join(tmpdir(), 'forgeloop-agent-'))
    const session = await runner.open({ role: 'dev', cwd: dir, permission: 'workspace-write' })
    const failed = await session.send({
      prompt: 'p',
      timeoutMs: 5_000,
      transcriptPath: join(dir, 'session.jsonl'),
    })
    expect(failed.status).toBe('error')
    expect(failed.reason).toContain('超过上限 2 次')

    const unlimited = fakeContext({ events: budgetEvents() })
    const free = new AgentRunner({
      ctx: unlimited.ctx as never,
      agent: { provider: '', model: '', timeoutSeconds: 60, maxToolCallsPerTurn: -1 },
    })
    const passed = await free.run(request())
    expect(passed.status).toBe('completed')
  })

  it('cancels the turn as soon as the budget is crossed', async () => {
    vi.useFakeTimers()
    const cancelled: string[] = []
    const fake = fakeContext({
      events: budgetEvents(),
      behavior: 'manual',
      onCancel: () => cancelled.push('cancel'),
    })
    const runner = new AgentRunner({
      ctx: fake.ctx as never,
      agent: { provider: '', model: '', timeoutSeconds: 60, maxToolCallsPerTurn: 1 },
    })
    const pending = runner.run(request())
    await vi.advanceTimersByTimeAsync(1_600)
    expect(cancelled).toEqual(['cancel'])
    fake.release()
    const result = await pending
    expect(result.status).toBe('error')
    expect(result.reason).toContain('超过上限 1 次')
    vi.useRealTimers()
  })
})

describe('AgentRunner tool composition', () => {
  it('mounts the standard preset for coding roles and denies all tools for reasoning roles', async () => {
    const mounted: string[] = []
    const denied: string[][] = []
    const { ctx } = fakeContext({
      events: [event('turn/end', { reason: { kind: 'completed' } })],
      onMount: (id) => mounted.push(id),
      onDeny: (names) => denied.push(names),
    })
    const runner = new AgentRunner({
      ctx: ctx as never,
      agent: { provider: 'p', model: 'm', timeoutSeconds: 60 },
    })

    await runner.run(request({ role: 'dev' }))
    expect(mounted).toEqual(['standard'])

    await runner.run(request({ role: 'product', tools: 'none' }))
    expect(denied).toEqual([['bash', 'fs']])
  })

  it('keeps only the allowlisted tools for the product Agent without the coding preset', async () => {
    const mounted: string[] = []
    const denied: string[][] = []
    const { ctx } = fakeContext({
      events: [event('turn/end', { reason: { kind: 'completed' } })],
      onMount: (id) => mounted.push(id),
      onDeny: (names) => denied.push(names),
    })
    const runner = new AgentRunner({
      ctx: ctx as never,
      agent: { provider: 'p', model: 'm', timeoutSeconds: 60 },
    })

    await runner.run(
      request({
        role: 'product',
        permission: 'workspace-write',
        tools: 'default',
        allowTools: ['forgeloop_read_project_doc', 'forgeloop_web_search'],
      }),
    )
    // 宿主只登记了 bash/fs：两者不在白名单，必须被确定性禁用，也不能挂标准编码 preset。
    expect(mounted).toEqual([])
    expect(denied).toEqual([['bash', 'fs']])
  })

  it('reports a host without agentPresets.mount when a coding role needs tools', async () => {
    const { ctx } = fakeContext({
      events: [event('turn/end', { reason: { kind: 'completed' } })],
    })
    delete (ctx as Record<string, unknown>).agentPresets
    const runner = new AgentRunner({
      ctx: ctx as never,
      agent: { provider: 'p', model: 'm', timeoutSeconds: 60 },
    })
    await expect(runner.run(request({ role: 'dev' }))).rejects.toThrow('agentPresets.mount')
  })
})

describe('AgentRunner live activity', () => {
  it('reports periodic activity snapshots and keeps the transcript current', async () => {
    const { ctx } = fakeContext({
      events: [event('turn/start', { turn: 1 }), event('step/start', { step: 1 })],
      behavior: 'hang',
    })
    const controller = new AbortController()
    const snapshots: number[] = []
    const runner = new AgentRunner({
      ctx: ctx as never,
      agent: { provider: 'p', model: 'm', timeoutSeconds: 60 },
    })
    const pending = runner.run(
      request({
        role: 'dev',
        signal: controller.signal,
        onActivity: (events) => snapshots.push(events.length),
      }),
    )
    await new Promise((resolve) => setTimeout(resolve, 1_700))
    controller.abort()
    const result = await pending
    expect(result.status).toBe('aborted')
    expect(snapshots.length).toBeGreaterThan(0)
    expect(snapshots[0]).toBeGreaterThan(0)
  })
})

describe('AgentRunner resume failures', () => {
  function runnerWith(agents: Record<string, unknown>, resumeTimeoutMs?: number) {
    return new AgentRunner({
      ctx: { agents } as never,
      agent: { provider: 'p', model: 'm', timeoutSeconds: 5 },
      ...(resumeTimeoutMs === undefined ? {} : { resumeTimeoutMs }),
    })
  }

  function resumeRequest() {
    return {
      role: 'dev' as const,
      sessionId: 'session-fl-dev-x',
      permission: 'workspace-write' as const,
      tools: 'none' as const,
      cwd: '/tmp/workspace',
    }
  }

  it('refuses to fake a recovery when the host has no resume API', async () => {
    const runner = runnerWith({ create: async () => undefined })
    await expect(runner.resume(resumeRequest())).rejects.toThrow('agents.resume')
  })

  it('reports the host error instead of pretending the session came back', async () => {
    const runner = runnerWith({
      create: async () => undefined,
      resume: async () => {
        throw new Error('session not found on host')
      },
    })
    await expect(runner.resume(resumeRequest())).rejects.toThrow(
      '恢复研发会话 session-fl-dev-x 失败：session not found on host',
    )
  })

  it('stops waiting when the host never answers', async () => {
    const runner = runnerWith(
      { create: async () => undefined, resume: () => new Promise(() => undefined) },
      20,
    )
    await expect(runner.resume(resumeRequest())).rejects.toThrow('没有恢复会话 session-fl-dev-x')
  })

  it('rejects an empty handle instead of wrapping it as a live session', async () => {
    const runner = runnerWith({ create: async () => undefined, resume: async () => undefined })
    await expect(runner.resume(resumeRequest())).rejects.toThrow('返回空句柄')
  })
})
