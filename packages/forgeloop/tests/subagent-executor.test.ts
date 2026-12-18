import { describe, expect, it } from 'vitest'
import {
  ParentSessionError,
  parseParentSessionId,
  resolveParentAgent,
} from '../src/runtime/parent-session.js'
import { asyncResult, isRecord } from './support/runtime.js'

type AnyRecord = Record<string, unknown>

function fakeCtx(options: {
  liveParent?: unknown
  resume?: (input: AnyRecord) => Promise<{ agent: unknown; dispose: () => Promise<void> }>
  observation?: (sessionId: string) => Promise<unknown>
}): {
  ctx: AnyRecord
  resumed: AnyRecord[]
} {
  const resumed: AnyRecord[] = []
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
    agentPresets: {
      mount: () => asyncResult(() => undefined),
      resolve: (id: string) => asyncResult(() => ({ id })),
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
  return { ctx, resumed }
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
