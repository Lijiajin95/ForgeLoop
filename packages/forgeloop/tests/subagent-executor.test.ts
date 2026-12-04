import { describe, expect, it } from 'vitest'
import {
  DshSubagentExecutor,
  parseParentSessionId,
  type SubagentRunRequest,
} from '../src/runtime/subagent-executor.js'
import { ParentSessionError, resolveParentAgent } from '../src/runtime/parent-session.js'
import { asyncResult, isRecord, requireValue } from './support/runtime.js'

type AnyRecord = Record<string, unknown>

function asRecordLocal(value: unknown): AnyRecord | undefined {
  return isRecord(value) ? value : undefined
}

interface FakeActivation {
  childId: string
  messageId: string
  name: string
  result: Promise<{ output: unknown[]; stopReason: string; diagnostic?: string }>
  dispose: () => Promise<void>
}

function fakeCtx(options: {
  liveParent?: unknown
  resume?: (input: AnyRecord) => Promise<{ agent: unknown; dispose: () => Promise<void> }>
  observation?: (sessionId: string) => Promise<unknown>
  activation?: (spec: AnyRecord) => FakeActivation
}): {
  ctx: AnyRecord
  starts: AnyRecord[]
  disposed: number
  resumed: AnyRecord[]
} {
  const starts: AnyRecord[] = []
  const resumed: AnyRecord[] = []
  let disposed = 0
  const parent = options.liveParent
  const services: Record<string, unknown> = {
    agents: {
      get: (id: string) => (isRecord(parent) && parent['id'] === id ? parent : undefined),
      ...(options.resume
        ? {
            resume: async (input: AnyRecord) => {
              resumed.push(input)
              const handle = await options.resume?.(input)
              return handle
            },
          }
        : {}),
    },
    subagents: {
      startActivation: (spec: AnyRecord) =>
        asyncResult(() => {
          starts.push(spec)
          const activation = options.activation?.(spec) ?? {
            childId: String(spec['childId']),
            messageId: 'msg-1',
            name: 'agent-1',
            result: Promise.resolve({
              output: [{ type: 'text', text: '{"ok":true}' }],
              stopReason: 'completed',
            }),
            dispose: () =>
              asyncResult(() => {
                disposed += 1
              }),
          }
          return activation
        }),
    },
    agentPresets: {
      mount: () => asyncResult(() => undefined),
      resolve: (id: string) => asyncResult(() => ({ id })),
      presetForSession: () => 'forgeloop',
    },
    sessionQuery: {
      observeSession: (sessionId: string) =>
        asyncResult(() => {
          if (options.observation) return options.observation(sessionId)
          return {
            header: { id: sessionId },
            events: [{ type: 'turn/end', data: { reason: { kind: 'completed' } } }],
          }
        }),
    },
  }
  const ctx: AnyRecord = {
    get: (name: string) => services[name],
    ...services,
  }
  return {
    ctx,
    starts,
    get disposed() {
      return disposed
    },
    resumed,
  }
}

function request(overrides: Partial<SubagentRunRequest> = {}): SubagentRunRequest {
  return {
    role: 'product',
    parentSessionId: 'session-biz',
    reqId: 'req-1',
    requirementVersion: 1,
    attempt: 1,
    phase: 'analysis',
    prompt: '分析这条需求',
    cwd: '/tmp/project',
    provider: 'opencode-go',
    model: 'deepseek-v4.1-flash',
    timeoutMs: 5_000,
    transcriptPath: '/tmp/transcript.jsonl',
    ...overrides,
  }
}

describe('parent session source', () => {
  it('parses the business session id from a dsh-session source', () => {
    expect(parseParentSessionId('dsh-session:session-abc-123:message-9')).toBe('session-abc-123')
    expect(parseParentSessionId('dsh-session:session-abc-123')).toBeUndefined()
    expect(parseParentSessionId('test')).toBeUndefined()
    expect(parseParentSessionId('')).toBeUndefined()
  })
})

describe('parent agent resolution', () => {
  it('prefers the exact live business agent', async () => {
    const parent = { id: 'session-biz', session: { header: { id: 'session-biz', cwd: '/tmp' } } }
    const fake = fakeCtx({ liveParent: parent })
    const resolved = await resolveParentAgent(fake.ctx, 'session-biz', new AbortController().signal)
    expect(resolved.agent).toBe(parent)
    expect(resolved.owned).toBeUndefined()
    expect(fake.resumed).toHaveLength(0)
  })

  it('resumes a persisted business session with its recorded preset', async () => {
    const parent = { id: 'session-biz' }
    const disposals: string[] = []
    const fake = fakeCtx({
      resume: () =>
        asyncResult(() => ({
          agent: parent,
          dispose: () =>
            asyncResult(() => {
              disposals.push('parent')
            }),
        })),
      observation: (sessionId) =>
        asyncResult(() => ({
          header: { id: sessionId },
          projections: { values: { agentPreset: 'forgeloop' } },
          events: [],
        })),
    })
    const resolved = await resolveParentAgent(fake.ctx, 'session-biz', new AbortController().signal)
    expect(resolved.agent).toBe(parent)
    expect(resolved.owned).toBeDefined()
    expect(fake.resumed).toHaveLength(1)
    expect(fake.resumed[0]?.['resumeSessionId']).toBe('session-biz')
    expect(typeof fake.resumed[0]?.['setup']).toBe('function')
  })

  it('fails with a parent_missing code when the source has no session', async () => {
    const fake = fakeCtx({})
    await expect(
      resolveParentAgent(fake.ctx, '', new AbortController().signal),
    ).rejects.toMatchObject({ code: 'parent_missing' })
    await expect(
      resolveParentAgent(fake.ctx, '', new AbortController().signal),
    ).rejects.toBeInstanceOf(ParentSessionError)
  })
})

describe('DshSubagentExecutor', () => {
  it('starts the child under the real parent as a caller-delivery subagent', async () => {
    const parent = { id: 'session-biz' }
    const fake = fakeCtx({ liveParent: parent })
    const executor = new DshSubagentExecutor({ ctx: fake.ctx })
    const result = await executor.run(request())

    expect(fake.starts).toHaveLength(1)
    const spec = requireValue(fake.starts[0])
    expect(spec['parent']).toBe(parent)
    expect(spec['provider']).toBe('spawn')
    expect(spec['delivery']).toBe('caller')
    expect(spec['agentPreset']).toBe('forgeloop-product')
    expect(String(spec['childId'])).toMatch(/^session-fl-product-/)
    expect(asRecordLocal(spec['agentOptions'])).toMatchObject({
      provider: 'opencode-go',
      model: 'deepseek-v4.1-flash',
    })
    expect(result.status).toBe('completed')
    expect(result.childSessionId).toBe(String(spec['childId']))
  })

  it('never starts a child without a resolvable parent', async () => {
    const fake = fakeCtx({})
    const executor = new DshSubagentExecutor({ ctx: fake.ctx })
    await expect(executor.run(request({ parentSessionId: 'session-gone' }))).rejects.toMatchObject({
      code: 'parent_unavailable',
    })
    expect(fake.starts).toHaveLength(0)
  })

  it('releases a parent it resumed itself after the child settles', async () => {
    const parent = { id: 'session-biz' }
    const disposals: string[] = []
    const fake = fakeCtx({
      resume: () =>
        asyncResult(() => ({
          agent: parent,
          dispose: () =>
            asyncResult(() => {
              disposals.push('parent')
            }),
        })),
      observation: (sessionId) =>
        asyncResult(() => ({
          header: { id: sessionId },
          projections: { values: { agentPreset: 'forgeloop' } },
          events: [],
        })),
    })
    const executor = new DshSubagentExecutor({ ctx: fake.ctx })
    const result = await executor.run(request())
    expect(result.status).toBe('completed')
    expect(disposals).toEqual(['parent'])
  })

  it('cancels the child when the caller aborts', async () => {
    const parent = { id: 'session-biz' }
    let disposed = 0
    const fake = fakeCtx({
      liveParent: parent,
      activation: () => ({
        childId: 'session-fl-product-x',
        messageId: 'm',
        name: 'agent-1',
        result: new Promise(() => undefined),
        dispose: () =>
          asyncResult(() => {
            disposed += 1
          }),
      }),
    })
    const executor = new DshSubagentExecutor({ ctx: fake.ctx })
    const controller = new AbortController()
    const pending = executor.run(request({ signal: controller.signal, timeoutMs: 30_000 }))
    for (let i = 0; i < 50 && fake.starts.length === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1))
    }
    controller.abort()
    const result = await pending
    expect(result.status).toBe('aborted')
    expect(disposed).toBe(1)
  })
})
