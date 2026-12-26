import { describe, expect, it, vi } from 'vitest'
import {
  ParentSessionError,
  ParentSessions,
  autoParentSessionId,
  parseParentSessionId,
  parseSourceSessionId,
  resolveParentAgent,
  type ParentSessionErrorCode,
} from '../src/runtime/parent-session.js'
import { SessionLineageStore, type WorkParentRecord } from '../src/records/session-lineage-store.js'
import { Database } from '../src/records/db.js'
import { asyncResult } from './support/runtime.js'

type AnyRecord = Record<string, unknown>

function fakeAgent(id: string): AnyRecord {
  return { id, session: { id } }
}

function ctxOf(services: AnyRecord): AnyRecord {
  return { get: (name: string) => services[name] }
}

interface RecordedParent {
  readonly workKey: string
  readonly project: string
  readonly parentSessionId: string
}

function fakeLineage(initial: Record<string, string> = {}) {
  const parents = new Map(Object.entries(initial))
  const recorded: RecordedParent[] = []
  const store = Object.assign(new SessionLineageStore(Database.open(':memory:')), {
    workParent(workKey: string): WorkParentRecord | null {
      const parentSessionId = parents.get(workKey)
      if (parentSessionId === undefined || parentSessionId === '') return null
      return { workKey, project: 'demo', parentSessionId, createdAt: '', updatedAt: '' }
    },
    recordWorkParent(input: RecordedParent & { now: string }): WorkParentRecord {
      parents.set(input.workKey, input.parentSessionId)
      recorded.push({
        workKey: input.workKey,
        project: input.project,
        parentSessionId: input.parentSessionId,
      })
      return { ...input, createdAt: input.now, updatedAt: input.now }
    },
  })
  return { store, parents, recorded }
}

interface HostOptions {
  readonly agents?: AnyRecord
  readonly sessionController?: AnyRecord
  readonly sessionQuery?: AnyRecord
  readonly permissionPresets?: AnyRecord
  readonly agentPresets?: AnyRecord
  readonly lineage?: Record<string, string> | null
  readonly project?: string
  readonly timeoutMs?: number
  readonly useGetter?: boolean
}

function host(options: HostOptions = {}) {
  const lineage = fakeLineage(options.lineage ?? {})
  const services: AnyRecord = {}
  if (options.agents) services['agents'] = options.agents
  if (options.sessionController) services['sessionController'] = options.sessionController
  if (options.sessionQuery) services['sessionQuery'] = options.sessionQuery
  if (options.permissionPresets) services['permissionPresets'] = options.permissionPresets
  if (options.agentPresets) services['agentPresets'] = options.agentPresets
  const ctx = options.useGetter === false ? services : ctxOf(services)
  const selection = { provider: 'fake-provider', model: 'fake-model' }
  const parents = new ParentSessions({
    ctx,
    project: options.project ?? 'demo',
    ...(options.lineage === null ? {} : { lineage: lineage.store }),
    agent: {},
    resolveSelection: () => selection,
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  })
  return { parents, ctx, services, lineage, selection }
}

async function failureOf(
  promise: Promise<unknown>,
  code: ParentSessionErrorCode,
): Promise<ParentSessionError> {
  const reason = await promise.then(
    () => undefined,
    (error: unknown) => error,
  )
  expect(reason).toBeInstanceOf(ParentSessionError)
  if (!(reason instanceof ParentSessionError)) throw new Error('失败原因不是 ParentSessionError')
  const error = reason
  expect(error.code).toBe(code)
  return error
}

describe('source parsing', () => {
  it('extracts the business session id from a message source', () => {
    expect(parseParentSessionId('dsh-session:session-1:message-1')).toBe('session-1')
    expect(parseParentSessionId('  dsh-session:session-2:message-2  ')).toBe('session-2')
  })

  it('rejects sources without a message id', () => {
    expect(parseParentSessionId('dsh-session:session-1')).toBeUndefined()
    expect(parseParentSessionId('dsh-session::message-1')).toBeUndefined()
    expect(parseParentSessionId('dsh-session:session-1:')).toBeUndefined()
    expect(parseParentSessionId('web-decision:session-1')).toBeUndefined()
    expect(parseParentSessionId('')).toBeUndefined()
  })

  it('parses decision and tool-call sources to their host session', () => {
    expect(parseSourceSessionId('dsh-session:session-1:message-1')).toBe('session-1')
    expect(parseSourceSessionId('web-decision:session-2')).toBe('session-2')
    expect(parseSourceSessionId('web-decision:session-3:message-3')).toBe('session-3')
    expect(parseSourceSessionId('dsh-tool:session-4')).toBe('session-4')
    expect(parseSourceSessionId('dsh-tool:session-5:call-5')).toBe('session-5')
    expect(parseSourceSessionId('  dsh-tool:session-6  ')).toBe('session-6')
  })

  it('returns undefined for sources with no host session', () => {
    expect(parseSourceSessionId('dsh-tool:submit_requirement')).toBeUndefined()
    expect(parseSourceSessionId('ops:monitor')).toBeUndefined()
    expect(parseSourceSessionId('web-decision:')).toBeUndefined()
    expect(parseSourceSessionId('dsh-tool:session-')).toBeUndefined()
    expect(parseSourceSessionId('')).toBeUndefined()
  })
})

describe('autoParentSessionId', () => {
  it('is deterministic and scoped by project and work key', () => {
    const id = autoParentSessionId('demo', 'work-1')
    expect(id).toBe(autoParentSessionId('demo', 'work-1'))
    expect(id).toMatch(/^session-fl-parent-[0-9a-f]{20}$/u)
    expect(autoParentSessionId('other', 'work-1')).not.toBe(id)
    expect(autoParentSessionId('demo', 'work-2')).not.toBe(id)
  })
})

describe('ParentSessions retries a parent still owned by an active turn', () => {
  it.each([
    'session "session-1" is already owned by an active write handle',
    'session "session-1" is busy',
  ])('waits for a temporarily unavailable write handle (%s)', async (message) => {
    vi.useFakeTimers()
    try {
      const live = fakeAgent('session-1')
      let calls = 0
      const resolveAgent = vi.fn(() => {
        calls += 1
        return calls < 3
          ? asyncResult(() => ({
              error: { message },
            }))
          : asyncResult(() => ({ agent: live }))
      })
      const h = host({ agents: { get: () => undefined }, sessionController: { resolveAgent } })
      const pending = h.parents.resolveExisting('session-1')
      await vi.advanceTimersByTimeAsync(7000)
      expect(await pending).toEqual({ sessionId: 'session-1', agent: live })
      expect(calls).toBe(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps waiting through the whole submit turn instead of failing once', async () => {
    vi.useFakeTimers()
    try {
      const live = fakeAgent('session-1')
      let calls = 0
      const resolveAgent = vi.fn(() => {
        calls += 1
        return calls < 6
          ? asyncResult(() => ({
              error: { message: 'session "session-1" is already owned by an active write handle' },
            }))
          : asyncResult(() => ({ agent: live }))
      })
      const h = host({ agents: { get: () => undefined }, sessionController: { resolveAgent } })
      const pending = h.parents.resolveExisting('session-1')
      await vi.advanceTimersByTimeAsync(40000)
      expect(await pending).toEqual({ sessionId: 'session-1', agent: live })
      expect(calls).toBe(6)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not retry other unavailability reasons', async () => {
    const resolveAgent = vi.fn(() =>
      asyncResult(() => ({ error: { message: 'session store missing' } })),
    )
    const h = host({ agents: { get: () => undefined }, sessionController: { resolveAgent } })
    await expect(h.parents.resolveExisting('session-1')).rejects.toMatchObject({
      code: 'parent_unavailable',
    })
    expect(resolveAgent).toHaveBeenCalledTimes(1)
  })
})

describe('ParentSessions.resolve explicit and source parents', () => {
  it('reuses a live explicit parent and trims its id', async () => {
    const live = fakeAgent('session-1')
    const get = vi.fn((id: string) => (id === 'session-1' ? live : undefined))
    const resolveAgent = vi.fn(() => asyncResult(() => ({ agent: fakeAgent('other') })))
    const h = host({ agents: { get }, sessionController: { resolveAgent } })
    const resolved = await h.parents.resolve({ parentSessionId: '  session-1  ', cwd: '/repo' })
    expect(resolved).toEqual({ sessionId: 'session-1', agent: live })
    expect(get).toHaveBeenCalledWith('session-1')
    expect(resolveAgent).not.toHaveBeenCalled()
  })

  it('resolves business-message and decision sources to the host session', async () => {
    const live = fakeAgent('session-2')
    const seen: string[] = []
    const agents = {
      get: (id: string) => {
        seen.push(id)
        return live
      },
    }
    const h = host({ agents })
    const fromMessage = await h.parents.resolve({
      source: 'dsh-session:session-2:message-1',
      cwd: '/repo',
    })
    const fromDecision = await h.parents.resolve({ source: 'web-decision:session-3', cwd: '/repo' })
    expect(fromMessage).toEqual({ sessionId: 'session-2', agent: live })
    expect(fromDecision.sessionId).toBe('session-3')
    expect(seen).toEqual(['session-2', 'session-3'])
  })

  it('prefers an explicit parent over the source session', async () => {
    const seen: string[] = []
    const agents = {
      get: (id: string) => {
        seen.push(id)
        return fakeAgent(id)
      },
    }
    const h = host({ agents })
    await h.parents.resolve({
      parentSessionId: 'session-explicit',
      source: 'web-decision:session-source',
      cwd: '/repo',
    })
    expect(seen).toEqual(['session-explicit'])
  })

  it('rejects work with neither a source session nor a work key', async () => {
    const h = host()
    await failureOf(h.parents.resolve({ cwd: '/repo' }), 'parent_missing')
    await failureOf(
      h.parents.resolve({
        parentSessionId: '   ',
        source: 'ops:monitor',
        workKey: '   ',
        cwd: '/repo',
      }),
      'parent_missing',
    )
  })

  it('reports an unavailable explicit parent without creating a root session', async () => {
    const create = vi.fn()
    const h = host({ agents: { get: () => undefined, create } })
    const failure = await failureOf(
      h.parents.resolve({ parentSessionId: 'gone', cwd: '/repo' }),
      'parent_unavailable',
    )
    expect(failure.message).toContain('gone')
    expect(create).not.toHaveBeenCalled()
  })

  it('reports an unavailable source session without creating a root session', async () => {
    const create = vi.fn()
    const h = host({ agents: { get: () => undefined, create } })
    await failureOf(
      h.parents.resolve({ source: 'web-decision:gone', cwd: '/repo' }),
      'parent_unavailable',
    )
    expect(create).not.toHaveBeenCalled()
  })
})

describe('ParentSessions.resolveExisting host agents', () => {
  it('rejects an empty session id', async () => {
    const h = host()
    await failureOf(h.parents.resolveExisting(''), 'parent_missing')
  })

  it('rejects a host without the agents service', async () => {
    const resolveAgent = vi.fn(() => asyncResult(() => ({ agent: fakeAgent('session-1') })))
    const h = host({ sessionController: { resolveAgent } })
    const failure = await failureOf(h.parents.resolveExisting('session-1'), 'parent_unavailable')
    expect(failure.message).toContain('agents')
    expect(resolveAgent).not.toHaveBeenCalled()
  })

  it('rejects a host whose agents service cannot get', async () => {
    const h = host({ agents: { create: vi.fn() } })
    await failureOf(h.parents.resolveExisting('session-1'), 'parent_unavailable')
  })

  it('does not treat a null live agent as resolved', async () => {
    const h = host({ agents: { get: () => null } })
    await failureOf(h.parents.resolveExisting('session-1'), 'parent_unavailable')
  })

  it('reads host services directly when the context has no get()', async () => {
    const live = fakeAgent('session-1')
    const h = host({ agents: { get: () => live }, useGetter: false })
    await expect(h.parents.resolveExisting('session-1')).resolves.toEqual({
      sessionId: 'session-1',
      agent: live,
    })
  })
})

describe('ParentSessions.resolveExisting sessionController recovery', () => {
  it('returns the agent resolved by the controller', async () => {
    const recovered = fakeAgent('session-1')
    const h = host({
      agents: { get: () => undefined },
      sessionController: { resolveAgent: () => asyncResult(() => ({ agent: recovered })) },
    })
    await expect(h.parents.resolveExisting('session-1')).resolves.toEqual({
      sessionId: 'session-1',
      agent: recovered,
    })
  })

  it('surfaces the controller error message', async () => {
    const h = host({
      agents: { get: () => undefined },
      sessionController: {
        resolveAgent: () => asyncResult(() => ({ error: { message: '会话已归档' } })),
      },
    })
    const failure = await failureOf(h.parents.resolveExisting('session-1'), 'parent_unavailable')
    expect(failure.message).toContain('会话已归档')
  })

  it('surfaces the controller error code', async () => {
    const h = host({
      agents: { get: () => undefined },
      sessionController: {
        resolveAgent: () => asyncResult(() => ({ error: { code: 'not_found' } })),
      },
    })
    const failure = await failureOf(h.parents.resolveExisting('session-1'), 'parent_unavailable')
    expect(failure.message).toContain('not_found')
  })

  it('reports unknown controller failures without an agent or reason', async () => {
    for (const result of [{}, { error: {} }, { agent: null }]) {
      const h = host({
        agents: { get: () => undefined },
        sessionController: { resolveAgent: () => asyncResult(() => result) },
      })
      const failure = await failureOf(h.parents.resolveExisting('session-1'), 'parent_unavailable')
      expect(failure.message).toContain('宿主未返回 Agent')
    }
  })

  it('wraps controller failures', async () => {
    const h = host({
      agents: { get: () => undefined },
      sessionController: {
        resolveAgent: () =>
          asyncResult(() => {
            throw new Error('controller failed')
          }),
      },
    })
    const failure = await failureOf(h.parents.resolveExisting('session-1'), 'parent_unavailable')
    expect(failure.message).toContain('controller failed')
  })
})

describe('ParentSessions.resolveExisting observation and resume', () => {
  it('rejects a mismatched observed session and disposes the observation', async () => {
    const dispose = vi.fn(() => asyncResult(() => undefined))
    const create = vi.fn()
    const h = host({
      agents: { get: () => undefined, create },
      sessionQuery: {
        observeSession: () => asyncResult(() => ({ header: { id: 'other' }, dispose })),
      },
    })
    const failure = await failureOf(h.parents.resolveExisting('session-1'), 'parent_mismatch')
    expect(failure.message).toContain('other')
    expect(dispose).toHaveBeenCalledTimes(1)
    expect(create).not.toHaveBeenCalled()
  })

  it('reports an unobservable session when observation throws', async () => {
    const resume = vi.fn()
    const h = host({
      agents: { get: () => undefined, resume },
      sessionQuery: {
        observeSession: () =>
          asyncResult(() => {
            throw new Error('missing session')
          }),
      },
    })
    const failure = await failureOf(h.parents.resolveExisting('session-1'), 'parent_unavailable')
    expect(failure.message).toContain('无法观察')
    expect(resume).not.toHaveBeenCalled()
  })

  it('reports an unobservable session without an observer', async () => {
    const h = host({ agents: { get: () => undefined, resume: vi.fn() }, sessionQuery: {} })
    await failureOf(h.parents.resolveExisting('session-1'), 'parent_unavailable')
  })

  it('ignores observations without a usable header or projection', async () => {
    for (const observation of [
      undefined,
      {},
      { header: { id: '' } },
      { header: { id: 42 } },
      { header: {} },
    ]) {
      const h = host({
        agents: { get: () => undefined, resume: vi.fn() },
        sessionQuery: { observeSession: () => asyncResult(() => observation) },
      })
      const failure = await failureOf(h.parents.resolveExisting('session-1'), 'parent_unavailable')
      expect(failure.message).toContain('无法观察')
    }
  })

  it('reports a host that cannot resume an inactive session', async () => {
    const h = host({
      agents: { get: () => undefined },
      sessionQuery: { observeSession: () => asyncResult(() => ({ header: { id: 'session-1' } })) },
    })
    const failure = await failureOf(h.parents.resolveExisting('session-1'), 'parent_unavailable')
    expect(failure.message).toContain('agents.resume')
  })

  it('wraps resume failures', async () => {
    const h = host({
      agents: {
        get: () => undefined,
        resume: () =>
          asyncResult(() => {
            throw new Error('resume failed')
          }),
      },
      sessionQuery: { observeSession: () => asyncResult(() => ({ header: { id: 'session-1' } })) },
    })
    const failure = await failureOf(h.parents.resolveExisting('session-1'), 'parent_unavailable')
    expect(failure.message).toContain('resume failed')
  })

  it('rejects resume results without an agent', async () => {
    for (const handle of [undefined, {}, { agent: null }]) {
      const h = host({
        agents: { get: () => undefined, resume: () => asyncResult(() => handle) },
        sessionQuery: {
          observeSession: () => asyncResult(() => ({ header: { id: 'session-1' } })),
        },
      })
      const failure = await failureOf(h.parents.resolveExisting('session-1'), 'parent_unavailable')
      expect(failure.message).toContain('没有返回 Agent')
    }
  })

  it('preserves a ParentSessionError raised by resume', async () => {
    const original = new ParentSessionError('parent_mismatch', 'identity changed during resume')
    const h = host({
      agents: {
        get: () => undefined,
        resume: () =>
          asyncResult(() => {
            throw original
          }),
      },
      sessionQuery: { observeSession: () => asyncResult(() => ({ header: { id: 'session-1' } })) },
    })
    const failure = await failureOf(h.parents.resolveExisting('session-1'), 'parent_mismatch')
    expect(failure).toBe(original)
  })

  it('times out a hanging resume', async () => {
    const dispose = vi.fn(() => asyncResult(() => undefined))
    const h = host({
      timeoutMs: 10,
      agents: { get: () => undefined, resume: () => new Promise(() => undefined) },
      sessionQuery: {
        observeSession: () => asyncResult(() => ({ header: { id: 'session-1' }, dispose })),
      },
    })
    const failure = await failureOf(h.parents.resolveExisting('session-1'), 'parent_unavailable')
    expect(failure.message).toContain('10ms')
    expect(dispose).toHaveBeenCalledTimes(1)
  })

  it('returns a resumed agent without ownership when the host exposes no dispose', async () => {
    const recovered = fakeAgent('session-1')
    const h = host({
      agents: { get: () => undefined, resume: () => asyncResult(() => ({ agent: recovered })) },
      sessionQuery: { observeSession: () => asyncResult(() => ({ header: { id: 'session-1' } })) },
    })
    const resolved = await h.parents.resolveExisting('session-1', new AbortController().signal)
    expect(resolved).toEqual({ sessionId: 'session-1', agent: recovered })
    expect(resolved.owned).toBeUndefined()
    await h.parents.release(resolved)
  })

  it('owns a resume handle and disposes it on release', async () => {
    const dispose = vi.fn(() => asyncResult(() => undefined))
    const recovered = fakeAgent('session-1')
    const h = host({
      agents: {
        get: () => undefined,
        resume: () => asyncResult(() => ({ agent: recovered, dispose })),
      },
      sessionQuery: { observeSession: () => asyncResult(() => ({ header: { id: 'session-1' } })) },
    })
    const resolved = await h.parents.resolveExisting('session-1')
    expect(resolved.owned).toBeDefined()
    await h.parents.release(resolved)
    await h.parents.release(resolved)
    expect(dispose).toHaveBeenCalledTimes(2)
  })

  it('mounts the observed preset while resuming', async () => {
    const mounted: Array<[string, string]> = []
    const h = host({
      agents: {
        get: () => undefined,
        resume: async (spec: { setup?: (agentCtx: AnyRecord) => Promise<void> }) => {
          const setup = spec.setup
          expect(setup).toBeTypeOf('function')
          await setup?.({ marker: 'agent-ctx' })
          return { agent: fakeAgent('session-1') }
        },
      },
      sessionQuery: {
        observeSession: () =>
          asyncResult(() => ({
            header: { id: 'session-1' },
            projections: { values: { agentPreset: 'preset-1' } },
          })),
      },
      agentPresets: {
        mount: (agentCtx: AnyRecord, presetId: string) => {
          mounted.push([String(agentCtx['marker']), presetId])
        },
      },
    })
    await h.parents.resolveExisting('session-1')
    expect(mounted).toEqual([['agent-ctx', 'preset-1']])
  })

  it('does not install a setup without a preset', async () => {
    for (const projections of [undefined, { values: {} }, { values: { agentPreset: '' } }]) {
      let setup: unknown = 'unset'
      const mount = vi.fn()
      const h = host({
        agents: {
          get: () => undefined,
          resume: (spec: AnyRecord) =>
            asyncResult(() => {
              setup = spec['setup']
              return { agent: fakeAgent('session-1') }
            }),
        },
        sessionQuery: {
          observeSession: () => asyncResult(() => ({ header: { id: 'session-1' }, projections })),
        },
        agentPresets: { mount },
      })
      await h.parents.resolveExisting('session-1')
      expect(setup).toBeUndefined()
      expect(mount).not.toHaveBeenCalled()
    }
  })

  it('does not install a setup without a mount function', async () => {
    let setup: unknown = 'unset'
    const h = host({
      agents: {
        get: () => undefined,
        resume: (spec: AnyRecord) =>
          asyncResult(() => {
            setup = spec['setup']
            return { agent: fakeAgent('session-1') }
          }),
      },
      sessionQuery: {
        observeSession: () =>
          asyncResult(() => ({
            header: { id: 'session-1' },
            projections: { values: { agentPreset: 'preset-1' } },
          })),
      },
    })
    await h.parents.resolveExisting('session-1')
    expect(setup).toBeUndefined()
  })

  it('ignores observation disposal failures', async () => {
    const h = host({
      agents: {
        get: () => undefined,
        resume: () => asyncResult(() => ({ agent: fakeAgent('session-1') })),
      },
      sessionQuery: {
        observeSession: () =>
          asyncResult(() => ({
            header: { id: 'session-1' },
            dispose: () =>
              asyncResult(() => {
                throw new Error('dispose failed')
              }),
          })),
      },
    })
    await expect(h.parents.resolveExisting('session-1')).resolves.toMatchObject({
      sessionId: 'session-1',
    })
  })
})

describe('ParentSessions work parents', () => {
  it('reuses a recorded parent session', async () => {
    const live = fakeAgent('recorded-parent')
    const h = host({
      lineage: { 'work-1': 'recorded-parent' },
      agents: { get: (id: string) => (id === 'recorded-parent' ? live : undefined) },
    })
    await expect(h.parents.resolve({ workKey: 'work-1', cwd: '/repo' })).resolves.toEqual({
      sessionId: 'recorded-parent',
      agent: live,
    })
    expect(h.lineage.recorded).toHaveLength(0)
  })

  it('keeps the recorded identity when its parent cannot be recovered', async () => {
    const create = vi.fn()
    const h = host({
      lineage: { 'work-1': 'recorded-gone' },
      agents: { get: () => undefined, create },
    })
    const failure = await failureOf(
      h.parents.resolve({ workKey: 'work-1', cwd: '/repo' }),
      'parent_unavailable',
    )
    expect(failure.message).toContain('work-1')
    expect(failure.message).toContain('recorded-gone')
    expect(create).not.toHaveBeenCalled()
    expect(h.lineage.recorded).toHaveLength(0)
  })

  it('propagates identity mismatches for recorded parents', async () => {
    const h = host({
      lineage: { 'work-1': 'recorded-parent' },
      agents: { get: () => undefined },
      sessionQuery: { observeSession: () => asyncResult(() => ({ header: { id: 'other' } })) },
    })
    await failureOf(h.parents.resolve({ workKey: 'work-1', cwd: '/repo' }), 'parent_mismatch')
  })

  it('reuses and records an existing deterministic parent', async () => {
    const workKey = 'work-auto'
    const sessionId = autoParentSessionId('demo', workKey)
    const live = fakeAgent(sessionId)
    const h = host({ agents: { get: (id: string) => (id === sessionId ? live : undefined) } })
    const resolved = await h.parents.resolve({ workKey, cwd: '/repo' })
    expect(resolved).toEqual({ sessionId, agent: live })
    expect(h.lineage.recorded).toEqual([{ workKey, project: 'demo', parentSessionId: sessionId }])
  })

  it('recovers an inactive deterministic parent before creating one', async () => {
    const workKey = 'work-auto'
    const sessionId = autoParentSessionId('demo', workKey)
    const recovered = fakeAgent(sessionId)
    const create = vi.fn()
    const h = host({
      agents: {
        get: () => undefined,
        create,
        resume: () => asyncResult(() => ({ agent: recovered })),
      },
      sessionQuery: { observeSession: () => asyncResult(() => ({ header: { id: sessionId } })) },
    })
    const resolved = await h.parents.resolve({ workKey, cwd: '/repo' })
    expect(resolved).toEqual({ sessionId, agent: recovered })
    expect(create).not.toHaveBeenCalled()
    expect(h.lineage.recorded).toEqual([{ workKey, project: 'demo', parentSessionId: sessionId }])
  })

  it('propagates an identity mismatch on the deterministic session', async () => {
    const create = vi.fn()
    const h = host({
      agents: { get: () => undefined, create },
      sessionQuery: {
        observeSession: () => asyncResult(() => ({ header: { id: 'someone-else' } })),
      },
    })
    await failureOf(h.parents.resolve({ workKey: 'work-auto', cwd: '/repo' }), 'parent_mismatch')
    expect(create).not.toHaveBeenCalled()
  })

  it('creates a root session, applies permissions, and records the work parent', async () => {
    const workKey = 'work-create'
    const sessionId = autoParentSessionId('demo', workKey)
    const session = { id: sessionId }
    const created = { id: 'agent-created', session }
    const dispose = vi.fn(() => asyncResult(() => undefined))
    const create = vi.fn((_request: AnyRecord) => asyncResult(() => ({ agent: created, dispose })))
    const set = vi.fn()
    const h = host({ agents: { get: () => undefined, create }, permissionPresets: { set } })
    const resolved = await h.parents.resolve({ workKey, cwd: '/work' })
    expect(resolved).toMatchObject({ sessionId, agent: created })
    expect(typeof resolved.owned?.dispose).toBe('function')
    expect(create).toHaveBeenCalledTimes(1)
    expect(create.mock.calls[0]?.[0]).toEqual({
      sessionId,
      meta: { cwd: '/work' },
      agentOptions: { provider: 'fake-provider', model: 'fake-model' },
    })
    expect(set).toHaveBeenCalledWith(session, 'workspace-write')
    expect(h.lineage.recorded).toEqual([{ workKey, project: 'demo', parentSessionId: sessionId }])
    await h.parents.release(resolved)
    expect(dispose).toHaveBeenCalledTimes(1)
  })

  it('creates without a permission preset service', async () => {
    const h = host({
      agents: {
        get: () => undefined,
        create: () => asyncResult(() => ({ agent: fakeAgent('agent-x') })),
      },
    })
    const resolved = await h.parents.resolve({ workKey: 'work-no-permission', cwd: '/work' })
    expect(resolved.sessionId).toBe(autoParentSessionId('demo', 'work-no-permission'))
    expect(resolved.owned).toBeUndefined()
  })

  it('creates when the permission service has no set function', async () => {
    const h = host({
      agents: {
        get: () => undefined,
        create: () => asyncResult(() => ({ agent: fakeAgent('agent-x') })),
      },
      permissionPresets: {},
    })
    await expect(
      h.parents.resolve({ workKey: 'work-no-set', cwd: '/work' }),
    ).resolves.toMatchObject({ sessionId: autoParentSessionId('demo', 'work-no-set') })
  })

  it('rejects work when the host cannot create sessions', async () => {
    const h = host({ agents: { get: () => undefined } })
    const failure = await failureOf(
      h.parents.resolve({ workKey: 'work-no-create', cwd: '/repo' }),
      'parent_unavailable',
    )
    expect(failure.message).toContain('agents.create')
  })

  it('rejects work when the host loses its agents service before creation', async () => {
    let agentsReads = 0
    const ctx = {
      get: (name: string) =>
        name === 'agents' && agentsReads++ === 0 ? { get: () => undefined } : undefined,
    }
    const parents = new ParentSessions({
      ctx,
      project: 'demo',
      agent: {},
      resolveSelection: () => ({ provider: 'p', model: 'm' }),
    })
    const failure = await failureOf(
      parents.resolve({ workKey: 'work-lost-service', cwd: '/repo' }),
      'parent_unavailable',
    )
    expect(failure.message).toContain('agents.create')
  })

  it('reuses a session that appears after a failed create', async () => {
    const workKey = 'work-race'
    const sessionId = autoParentSessionId('demo', workKey)
    const recovered = fakeAgent(sessionId)
    let created = false
    const agents = {
      get: () => (created ? recovered : undefined),
      create: () =>
        asyncResult(() => {
          created = true
          throw new Error('duplicate session')
        }),
    }
    const h = host({ agents })
    const resolved = await h.parents.resolve({ workKey, cwd: '/repo' })
    expect(resolved).toEqual({ sessionId, agent: recovered })
    expect(h.lineage.recorded).toEqual([{ workKey, project: 'demo', parentSessionId: sessionId }])
  })

  it('reports a failed create when no session appears', async () => {
    const create = vi.fn(() =>
      asyncResult(() => {
        throw new Error('create failed')
      }),
    )
    const h = host({ agents: { get: () => undefined, create } })
    const failure = await failureOf(
      h.parents.resolve({ workKey: 'work-fail', cwd: '/repo' }),
      'parent_unavailable',
    )
    expect(failure.message).toContain('create failed')
    expect(create).toHaveBeenCalledTimes(1)
    expect(h.lineage.recorded).toHaveLength(0)
  })

  it('rejects create results without an agent', async () => {
    for (const handle of [{}, { agent: null }]) {
      const h = host({ agents: { get: () => undefined, create: () => asyncResult(() => handle) } })
      const failure = await failureOf(
        h.parents.resolve({ workKey: 'work-no-agent', cwd: '/repo' }),
        'parent_unavailable',
      )
      expect(failure.message).toContain('没有返回 Agent')
      expect(h.lineage.recorded).toHaveLength(0)
    }
  })

  it('reports a permission setup failure', async () => {
    const h = host({
      agents: {
        get: () => undefined,
        create: () => asyncResult(() => ({ agent: fakeAgent('agent-x') })),
      },
      permissionPresets: {
        set: () => {
          throw new Error('permission denied')
        },
      },
    })
    const failure = await failureOf(
      h.parents.resolve({ workKey: 'work-permission', cwd: '/repo' }),
      'parent_unavailable',
    )
    expect(failure.message).toContain('permission denied')
    expect(h.lineage.recorded).toHaveLength(0)
  })

  it('creates without lineage recording when no store is configured', async () => {
    const h = host({
      lineage: null,
      agents: {
        get: () => undefined,
        create: () => asyncResult(() => ({ agent: fakeAgent('agent-x') })),
      },
    })
    await expect(
      h.parents.resolve({ workKey: 'work-no-lineage', cwd: '/repo' }),
    ).resolves.toMatchObject({ sessionId: autoParentSessionId('demo', 'work-no-lineage') })
  })

  it('shares one creation across concurrent resolutions of the same work key', async () => {
    const workKey = 'work-concurrent'
    const createdAgent = fakeAgent('agent-created')
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const create = vi.fn(async () => {
      await gate
      return { agent: createdAgent }
    })
    const h = host({ agents: { get: () => undefined, create } })
    const first = h.parents.resolve({ workKey, cwd: '/repo' })
    const second = h.parents.resolve({ workKey, cwd: '/repo' })
    release?.()
    const [a, b] = await Promise.all([first, second])
    expect(create).toHaveBeenCalledTimes(1)
    expect(a).toBe(b)
    expect(h.lineage.recorded).toHaveLength(1)
  })
})

describe('ParentSessions.release', () => {
  it('ignores parents that are not owned', async () => {
    const h = host()
    await h.parents.release(undefined)
    await h.parents.release(null)
    await h.parents.release({ sessionId: 'session-1', agent: fakeAgent('session-1') })
  })

  it('swallows disposal failures', async () => {
    const h = host()
    const dispose = vi.fn(() =>
      asyncResult(() => {
        throw new Error('dispose failed')
      }),
    )
    await expect(
      h.parents.release({
        sessionId: 'session-1',
        agent: fakeAgent('session-1'),
        owned: { dispose },
      }),
    ).resolves.toBeUndefined()
    expect(dispose).toHaveBeenCalledTimes(1)
  })
})

describe('resolveParentAgent compatibility', () => {
  it('resolves a live explicit parent', async () => {
    const live = fakeAgent('session-1')
    const resolved = await resolveParentAgent(
      ctxOf({ agents: { get: () => live } }),
      'session-1',
      new AbortController().signal,
    )
    expect(resolved).toEqual({ sessionId: 'session-1', agent: live })
  })

  it('rejects an empty parent session id', async () => {
    await failureOf(
      resolveParentAgent(ctxOf({ agents: {} }), '', new AbortController().signal),
      'parent_missing',
    )
  })

  it('reports a parent that is not live and cannot resume', async () => {
    await failureOf(
      resolveParentAgent(
        ctxOf({ agents: { get: () => undefined } }),
        'session-1',
        new AbortController().signal,
      ),
      'parent_unavailable',
    )
  })

  it('reads services from a plain context without get()', async () => {
    const live = fakeAgent('session-1')
    const resolved = await resolveParentAgent(
      { agents: { get: () => live } },
      'session-1',
      new AbortController().signal,
    )
    expect(resolved.sessionId).toBe('session-1')
  })
})

describe('host-managed parent model selection', () => {
  it.each(['provider', 'model'] as const)(
    'omits the entire route for a missing %s when creating a parent',
    async (key) => {
      const workKey = 'work-no-' + key
      const sessionId = autoParentSessionId('demo', workKey)
      const create = vi.fn((_request: AnyRecord) =>
        asyncResult(() => ({ agent: fakeAgent(sessionId) })),
      )
      const h = host({
        agents: { get: () => undefined, create },
        permissionPresets: { set: () => undefined },
      })
      h.selection[key] = ''
      const resolved = await h.parents.resolve({ workKey, cwd: '/work' })
      expect(resolved.sessionId).toBe(sessionId)
      expect(create.mock.calls[0]?.[0]).not.toHaveProperty('agentOptions')
      expect(h.lineage.recorded).toEqual([{ workKey, project: 'demo', parentSessionId: sessionId }])
    },
  )
})
