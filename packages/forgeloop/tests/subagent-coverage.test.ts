import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DshSubagentExecutor,
  type SubagentRecoveryInput,
  type SubagentRunRequest,
} from '../src/runtime/subagent-executor.js'
import { ParentSessionError, resolveParentAgent } from '../src/runtime/parent-session.js'
import { registerForgeLoopProductPreset } from '../src/session/preset.js'
import { asyncResult } from './support/runtime.js'

type AnyRecord = Record<string, unknown>

const parent = { id: 'session-biz' }

function ctxWith(services: Record<string, unknown>): AnyRecord {
  return {
    get: (name: string) => services[name],
    ...services,
  }
}

function baseServices(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    agents: {
      get: (id: string) => (id === parent.id ? parent : undefined),
    },
    subagents: {
      startActivation: (spec: AnyRecord) =>
        asyncResult(() => ({
          childId: spec['childId'],
          messageId: 'm',
          name: 'agent-1',
          result: Promise.resolve({
            output: [{ type: 'text', text: 'ok' }],
            stopReason: 'completed',
          }),
          dispose: () => asyncResult(() => undefined),
        })),
    },
    agentPresets: {
      mount: () => asyncResult(() => undefined),
      resolve: (id: string) => asyncResult(() => ({ id })),
    },
    ...overrides,
  }
}

function request(overrides: Partial<SubagentRunRequest> = {}): SubagentRunRequest {
  return {
    role: 'product',
    parentSessionId: parent.id,
    reqId: 'req-1',
    requirementVersion: 1,
    attempt: 1,
    phase: 'analysis',
    prompt: '分析',
    cwd: '/tmp',
    provider: 'p',
    model: 'm',
    timeoutMs: 5_000,
    transcriptPath: '/tmp/t.jsonl',
    ...overrides,
  }
}

describe('subagent executor failure branches', () => {
  it('rejects when the host has no subagents service', async () => {
    const ctx = ctxWith(baseServices({ subagents: undefined }))
    await expect(new DshSubagentExecutor({ ctx }).run(request())).rejects.toThrow(
      'subagents.startActivation',
    )
  })

  it('returns timeout and disposes when the child exceeds the deadline', async () => {
    let disposed = 0
    const ctx = ctxWith(
      baseServices({
        subagents: {
          startActivation: (spec: AnyRecord) =>
            asyncResult(() => ({
              childId: spec['childId'],
              result: new Promise(() => undefined),
              dispose: () =>
                asyncResult(() => {
                  disposed += 1
                }),
            })),
        },
      }),
    )
    const result = await new DshSubagentExecutor({ ctx }).run(request({ timeoutMs: 10 }))
    expect(result.status).toBe('timeout')
    expect(result.reason).toContain('秒上限')
    expect(disposed).toBe(1)
  })

  it('maps child error and aborted stop reasons with diagnostics', async () => {
    const results: unknown[] = [
      { output: [], stopReason: 'error', diagnostic: 'boom' },
      { output: [{ type: 'text', text: 'partial' }], stopReason: 'aborted' },
    ]
    const ctx = ctxWith(
      baseServices({
        subagents: {
          startActivation: (spec: AnyRecord) =>
            asyncResult(() => ({
              childId: spec['childId'],
              result: Promise.resolve(results.shift()),
              dispose: () => asyncResult(() => undefined),
            })),
        },
      }),
    )
    const executor = new DshSubagentExecutor({ ctx })
    expect((await executor.run(request())).reason).toContain('boom')
    expect((await executor.run(request())).status).toBe('aborted')
  })

  it('reports an empty completed output and a rejected result promise', async () => {
    const outputs = [
      Promise.resolve({ output: [], stopReason: 'completed' }),
      Promise.reject(new Error('transport down')),
    ]
    const ctx = ctxWith(
      baseServices({
        subagents: {
          startActivation: (spec: AnyRecord) =>
            asyncResult(() => ({
              childId: spec['childId'],
              result: outputs.shift(),
              dispose: () => asyncResult(() => undefined),
            })),
        },
      }),
    )
    const executor = new DshSubagentExecutor({ ctx })
    expect((await executor.run(request())).reason).toContain('没有产出可用文本')
    expect((await executor.run(request())).reason).toContain('transport down')
  })

  it('rejects when startActivation returns nothing', async () => {
    const ctx = ctxWith(
      baseServices({
        subagents: { startActivation: () => asyncResult(() => undefined) },
      }),
    )
    await expect(new DshSubagentExecutor({ ctx }).run(request())).rejects.toThrow('activation')
  })

  it('omits tools when the child session cannot be observed', async () => {
    const ctx = ctxWith(baseServices())
    const result = await new DshSubagentExecutor({ ctx }).run(request())
    expect(result.toolCalls).toEqual([])
    expect(result.status).toBe('completed')
  })
})

describe('parent resolution failure branches', () => {
  it('rejects without an agents service', async () => {
    const ctx = ctxWith({})
    await expect(resolveParentAgent(ctx, 's', new AbortController().signal)).rejects.toMatchObject({
      code: 'parent_unavailable',
    })
  })

  it('rejects when the host cannot resume and no agent is live', async () => {
    const ctx = ctxWith({ agents: { get: () => undefined } })
    await expect(resolveParentAgent(ctx, 's', new AbortController().signal)).rejects.toMatchObject({
      code: 'parent_unavailable',
    })
  })

  it('rejects when the observed session identity differs', async () => {
    const ctx = ctxWith({
      agents: { get: () => undefined, resume: () => asyncResult(() => ({ agent: parent })) },
      sessionQuery: {
        observeSession: () => asyncResult(() => ({ header: { id: 'other' }, events: [] })),
      },
    })
    await expect(
      resolveParentAgent(ctx, 'session-biz', new AbortController().signal),
    ).rejects.toMatchObject({ code: 'parent_mismatch' })
  })

  it('wraps resume failures and rejects handles without an agent', async () => {
    const failing = ctxWith({
      agents: {
        get: () => undefined,
        resume: () => asyncResult(() => Promise.reject(new Error('busy'))),
      },
    })
    await expect(
      resolveParentAgent(failing, 'session-biz', new AbortController().signal),
    ).rejects.toThrow('busy')

    const empty = ctxWith({
      agents: { get: () => undefined, resume: () => asyncResult(() => ({})) },
    })
    await expect(
      resolveParentAgent(empty, 'session-biz', new AbortController().signal),
    ).rejects.toMatchObject({ code: 'parent_unavailable' })
  })

  it('times out a slow resume', async () => {
    const ctx = ctxWith({
      agents: {
        get: () => undefined,
        resume: () => new Promise(() => undefined),
      },
    })
    await expect(
      resolveParentAgent(ctx, 'session-biz', new AbortController().signal, 10),
    ).rejects.toMatchObject({ code: 'parent_unavailable' })
  })

  it('rejects a missing parent session id with a typed error', async () => {
    const ctx = ctxWith({})
    await expect(resolveParentAgent(ctx, '', new AbortController().signal)).rejects.toBeInstanceOf(
      ParentSessionError,
    )
  })
})

describe('product preset registration', () => {
  it('fails closed without a preset registry and reports registration errors', async () => {
    await expect(registerForgeLoopProductPreset(ctxWith({}))).resolves.toMatchObject({
      ok: false,
    })
    const failing = ctxWith({
      agentPresets: {
        register: () =>
          asyncResult(() => {
            throw new Error('registry full')
          }),
      },
    })
    const messages: string[] = []
    const result = await registerForgeLoopProductPreset(failing, (message) => {
      messages.push(message)
    })
    expect(result.ok).toBe(false)
    expect(messages.join('\n')).toContain('registry full')
  })
})

describe('subagent transcript and disposal edge cases', () => {
  it('writes the child session events as the raw transcript and counts tool calls', async () => {
    const path = join(tmpdir(), `forgeloop-child-${Date.now()}.jsonl`)
    const ctx = ctxWith(
      baseServices({
        sessionQuery: {
          observeSession: () =>
            asyncResult(() => ({
              events: [
                { type: 'tool/call', data: { name: 'forgeloop_read_project_doc' } },
                { type: 'turn/end', data: { reason: { kind: 'completed' } } },
              ],
            })),
        },
      }),
    )
    const result = await new DshSubagentExecutor({ ctx }).run(request({ transcriptPath: path }))
    expect(result.toolCalls).toEqual(['forgeloop_read_project_doc'])
    expect(readFileSync(path, 'utf8')).toContain('forgeloop_read_project_doc')
  })

  it('survives a dispose failure while timing out', async () => {
    const ctx = ctxWith(
      baseServices({
        subagents: {
          startActivation: (spec: AnyRecord) =>
            asyncResult(() => ({
              childId: spec['childId'],
              result: new Promise(() => undefined),
              dispose: () =>
                asyncResult(() => {
                  throw new Error('teardown failed')
                }),
            })),
        },
      }),
    )
    const result = await new DshSubagentExecutor({ ctx }).run(request({ timeoutMs: 5 }))
    expect(result.status).toBe('timeout')
  })

  it('maps an unknown stop reason to an error', async () => {
    const ctx = ctxWith(
      baseServices({
        subagents: {
          startActivation: (spec: AnyRecord) =>
            asyncResult(() => ({
              childId: spec['childId'],
              result: Promise.resolve({ output: [] }),
              dispose: () => asyncResult(() => undefined),
            })),
        },
      }),
    )
    expect((await new DshSubagentExecutor({ ctx }).run(request())).status).toBe('error')
  })

  it('resolves a resumed parent without a preset observation and without a disposer', async () => {
    const ctx = ctxWith({
      agents: {
        get: () => undefined,
        resume: () => asyncResult(() => ({ agent: parent })),
      },
    })
    const resolved = await resolveParentAgent(ctx, 'session-biz', new AbortController().signal)
    expect(resolved.agent).toBe(parent)
    expect(resolved.owned).toBeUndefined()
  })
})

describe('product preset success path', () => {
  it('registers the product preset and returns its disposer', async () => {
    let disposed = 0
    const ctx = ctxWith({
      agentPresets: {
        register: (definition: AnyRecord) =>
          asyncResult(() => {
            expect(definition['id']).toBe('forgeloop-product')
            return () =>
              asyncResult(() => {
                disposed += 1
              })
          }),
      },
    })
    const result = await registerForgeLoopProductPreset(ctx)
    expect(result.ok).toBe(true)
    await result.dispose?.()
    expect(disposed).toBe(1)
  })
})

describe('remaining branch coverage', () => {
  it('invokes the preset setup while resuming a parent', async () => {
    let mounted = 0
    const ctx = ctxWith({
      agents: {
        get: () => undefined,
        resume: (input: AnyRecord) =>
          asyncResult(() => {
            const setup = input['setup']
            if (typeof setup === 'function') Reflect.apply(setup, undefined, [{}])
            return { agent: parent }
          }),
      },
      sessionQuery: {
        observeSession: (sessionId: string) =>
          asyncResult(() => ({
            header: { id: sessionId },
            projections: { values: { agentPreset: 'forgeloop' } },
            events: [],
          })),
      },
      agentPresets: {
        mount: () =>
          asyncResult(() => {
            mounted += 1
          }),
      },
    })
    await resolveParentAgent(ctx, 'session-biz', new AbortController().signal)
    expect(mounted).toBe(1)
  })

  it('returns no observation when the query fails', async () => {
    const ctx = ctxWith({
      agents: {
        get: () => undefined,
        resume: () => asyncResult(() => ({ agent: parent })),
      },
      sessionQuery: {
        observeSession: () =>
          asyncResult(() => {
            throw new Error('query down')
          }),
      },
    })
    await expect(
      resolveParentAgent(ctx, 'session-biz', new AbortController().signal),
    ).resolves.toMatchObject({ agent: parent })
  })

  it('handles an already-aborted caller and a missing activation result', async () => {
    const aborted = new AbortController()
    aborted.abort()
    let disposed = 0
    const withResult = ctxWith(
      baseServices({
        subagents: {
          startActivation: (spec: AnyRecord) =>
            asyncResult(() => ({
              childId: spec['childId'],
              result: Promise.resolve({
                output: [{ type: 'text', text: 'late' }],
                stopReason: 'completed',
              }),
              dispose: () =>
                asyncResult(() => {
                  disposed += 1
                }),
            })),
        },
      }),
    )
    const result = await new DshSubagentExecutor({ ctx: withResult }).run(
      request({ timeoutMs: -1, signal: aborted.signal }),
    )
    expect(result.status).toBe('aborted')
    expect(disposed).toBe(1)

    const withoutResult = ctxWith(
      baseServices({
        subagents: {
          startActivation: (spec: AnyRecord) => asyncResult(() => ({ childId: spec['childId'] })),
        },
      }),
    )
    expect((await new DshSubagentExecutor({ ctx: withoutResult }).run(request())).status).toBe(
      'error',
    )
  })

  it('registers the business preset without an explicit logger', async () => {
    const { registerForgeLoopPreset } = await import('../src/session/preset.js')
    const ctx = ctxWith({
      agentPresets: { register: () => asyncResult(() => () => asyncResult(() => undefined)) },
    })
    await expect(registerForgeLoopPreset(ctx)).resolves.toMatchObject({ ok: true })
  })
})

describe('observation disposal and default loggers', () => {
  it('disposes the session observation after resolving a parent', async () => {
    let disposed = 0
    const ctx = ctxWith({
      agents: {
        get: () => undefined,
        resume: () => asyncResult(() => ({ agent: parent })),
      },
      sessionQuery: {
        observeSession: (sessionId: string) =>
          asyncResult(() => ({
            header: { id: sessionId },
            events: [],
            dispose: () =>
              asyncResult(() => {
                disposed += 1
              }),
          })),
      },
    })
    await resolveParentAgent(ctx, 'session-biz', new AbortController().signal)
    expect(disposed).toBe(1)
  })

  it('uses the default loggers when both preset registrations fail', async () => {
    const { registerForgeLoopPreset, registerForgeLoopProductPreset } =
      await import('../src/session/preset.js')
    const failing = ctxWith({
      agentPresets: {
        register: () =>
          asyncResult(() => {
            throw new Error('no registry')
          }),
      },
    })
    await expect(registerForgeLoopPreset(failing)).resolves.toMatchObject({ ok: false })
    await expect(registerForgeLoopProductPreset(failing)).resolves.toMatchObject({ ok: false })
  })
})

describe('subagent recovery', () => {
  const input: SubagentRecoveryInput = {
    childSessionId: 'session-fl-product-x',
    parentSessionId: 'session-biz',
    reqId: 'req-1',
    requirementVersion: 1,
    attempt: 1,
    phase: 'analysis',
  }

  function recoveryCtx(events: unknown[], header: AnyRecord = {}): AnyRecord {
    return ctxWith({
      sessionQuery: {
        observeSession: () =>
          asyncResult(() => ({
            header: { parentSession: parent.id, origin: 'subagent', ...header },
            events,
          })),
      },
    })
  }

  it('returns the completed assistant text from an accepted child session', async () => {
    const events = [
      {
        type: 'assistant/message',
        data: { message: { content: [{ type: 'text', text: 'hello' }] } },
      },
      { type: 'turn/end', data: { reason: { kind: 'completed' } } },
    ]
    const result = await new DshSubagentExecutor({ ctx: recoveryCtx(events) }).recover(input)
    expect(result).toMatchObject({ status: 'completed', text: 'hello' })
  })

  it('rejects children from another parent, unfinished turns and empty text', async () => {
    const other = recoveryCtx([], { parentSession: 'other' })
    expect(await new DshSubagentExecutor({ ctx: other }).recover(input)).toBeUndefined()
    const aborted = recoveryCtx([
      { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'x' }] } } },
      { type: 'turn/end', data: { reason: { kind: 'aborted' } } },
    ])
    expect(await new DshSubagentExecutor({ ctx: aborted }).recover(input)).toBeUndefined()
    const empty = recoveryCtx([{ type: 'turn/end', data: { reason: { kind: 'completed' } } }])
    expect(await new DshSubagentExecutor({ ctx: empty }).recover(input)).toBeUndefined()
  })

  it('returns undefined without a query or when the observation fails', async () => {
    const noQuery = ctxWith({})
    expect(await new DshSubagentExecutor({ ctx: noQuery }).recover(input)).toBeUndefined()
    const failing = ctxWith({
      sessionQuery: {
        observeSession: () =>
          asyncResult(() => {
            throw new Error('gone')
          }),
      },
    })
    expect(await new DshSubagentExecutor({ ctx: failing }).recover(input)).toBeUndefined()
  })

  it('skips malformed events and keeps the last readable assistant text', async () => {
    const events = [
      { type: 'assistant/message', data: { message: { content: '不是数组' } } },
      { type: 'assistant/message', data: {} },
      { type: 'tool/call', data: {} },
      {
        type: 'assistant/message',
        data: { message: { content: [{ type: 'text', text: '可读结果' }, { type: 'image' }] } },
      },
      { type: 'turn/end', data: { reason: { kind: 'completed' } } },
    ]
    const result = await new DshSubagentExecutor({ ctx: recoveryCtx(events) }).recover(input)
    expect(result).toMatchObject({ status: 'completed', text: '可读结果' })
    expect(result?.toolCalls).toEqual([])
  })

  it('returns undefined without a turn end or without a header', async () => {
    const noTurnEnd = recoveryCtx([
      {
        type: 'assistant/message',
        data: { message: { content: [{ type: 'text', text: 'x' }] } },
      },
    ])
    expect(await new DshSubagentExecutor({ ctx: noTurnEnd }).recover(input)).toBeUndefined()
    const noHeader = ctxWith({
      sessionQuery: {
        observeSession: () => asyncResult(() => ({ events: [] })),
      },
    })
    expect(await new DshSubagentExecutor({ ctx: noHeader }).recover(input)).toBeUndefined()
  })
})
