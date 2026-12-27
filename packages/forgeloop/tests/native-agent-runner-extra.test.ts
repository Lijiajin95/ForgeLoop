import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { zstdCompressSync } from 'node:zlib'
import * as logging from '../src/runtime/log.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveConfig, type AgentConfig } from '../src/config.js'
import {
  AGENT_DEV,
  AGENT_OPS,
  AGENT_ORCHESTRATOR,
  AGENT_PRODUCT,
  AGENT_VERIFY,
  type AgentIdentity,
} from '../src/domain/agents.js'
import {
  AgentRunner,
  completedTurnText,
  readPersistedChildEvents,
  restrictToolNames,
  type AgentOpenRequest,
  type AgentRunRequest,
} from '../src/runtime/agent-runner.js'
import { ParentSessionError } from '../src/runtime/parent-session.js'
import {
  SessionLineageStore,
  type SessionLinkInput,
  type SessionLinkRecord,
} from '../src/records/session-lineage-store.js'
import { asyncResult, fieldOf } from './support/runtime.js'

type AnyRecord = Record<string, unknown>

function isRecord(value: unknown): value is AnyRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function firstText(value: unknown): string {
  if (!Array.isArray(value)) return ''
  const first: unknown = value[0]
  if (!isRecord(first)) return ''
  const text = first['text']
  return typeof text === 'string' ? text : ''
}

function fakeAgent(id: string): AnyRecord {
  return {
    id,
    session: { id, header: { id }, seq: 0, snapshotEvents: () => [] },
    followup: () => undefined,
    whenIdle: () => asyncResult(() => undefined),
    cancel: () => undefined,
  }
}

function fakeLineage(): SessionLineageStore {
  const parents = new Map<string, string>()
  const links = new Map<string, SessionLinkRecord>()
  const members: Record<string, unknown> = {
    workParent: (workKey: string) => {
      const parent = parents.get(workKey)
      return parent !== undefined
        ? { workKey, project: 'demo', parentSessionId: parent, createdAt: '', updatedAt: '' }
        : null
    },
    recordWorkParent: (input: { workKey: string; parentSessionId: string }) => {
      parents.set(input.workKey, input.parentSessionId)
      return {
        workKey: input.workKey,
        project: 'demo',
        parentSessionId: input.parentSessionId,
        createdAt: '',
        updatedAt: '',
      }
    },
    sessionLink: (childSessionId: string) => links.get(childSessionId) ?? null,
    sessionLinkForWork: () => null,
    recordSessionLink: (input: SessionLinkInput) => {
      const record: SessionLinkRecord = {
        childSessionId: input.childSessionId,
        parentSessionId: input.parentSessionId,
        project: 'demo',
        role: input.role,
        reqId: input.reqId ?? '',
        requirementVersion: input.requirementVersion ?? 0,
        attempt: input.attempt ?? 0,
        phase: input.phase ?? '',
        workKey: input.workKey ?? '',
        candidateSha256: input.candidateSha256 ?? '',
        provider: 'p',
        model: 'm',
        transcriptPath: input.transcriptPath ?? '',
        state: input.state,
        detail: input.detail ?? '',
        createdAt: '',
        settledAt: '',
      }
      links.set(record.childSessionId, record)
      return record
    },
    settleSessionLink: (input: { childSessionId: string; state: SessionLinkRecord['state'] }) => {
      const current = links.get(input.childSessionId)
      if (current) links.set(input.childSessionId, { ...current, state: input.state })
    },
  }
  return new Proxy(SessionLineageStore.prototype, {
    get: (_target, property) => {
      if (typeof property !== 'string') return undefined
      return members[property]
    },
  })
}

function promptEvent(text: string): AnyRecord {
  return { type: 'user/message', data: { content: [{ type: 'text', text }] } }
}

function textEvent(text: string): AnyRecord {
  return { type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } }
}

function turnEndEvent(kind = 'completed', message?: string): AnyRecord {
  return {
    type: 'turn/end',
    data: { reason: { kind, ...(message !== undefined ? { error: { message } } : {}) } },
  }
}

function toolCallEvent(name: string): AnyRecord {
  return { type: 'tool/call', data: { name } }
}

interface HostHelpers {
  readonly sessions: Map<string, AnyRecord[]>
  readonly disposed: string[]
  readonly starts: AnyRecord[]
  readonly emit: (childId: string, event: AnyRecord) => void
}

interface HostOptions {
  readonly liveParent?: string
  readonly parentResume?: 'ok' | 'fail' | 'owned' | 'none'
  readonly parentDisposeThrows?: boolean
  readonly existingChildren?: readonly string[]
  readonly withSubagents?: boolean
  readonly withSessionQuery?: boolean
  readonly withSendMessage?: boolean
  readonly withoutOn?: boolean
  readonly eventsShape?: 'nonarray'
  readonly headerId?: (id: string) => string
  readonly observeDisposeThrows?: boolean
  readonly interruptThrows?: boolean
  readonly subagentsProvider?: 'spawn' | 'fork'
  readonly sendMessage?:
    'throw' | ((childId: string, content: AnyRecord[], emit: (event: AnyRecord) => void) => void)
  readonly sendResult?: string
  readonly activationResult?: (spec: AnyRecord, events: AnyRecord[]) => Promise<AnyRecord>
  readonly activationFactory?: (spec: AnyRecord, helpers: HostHelpers) => Promise<unknown>
  readonly activationDisposeThrows?: boolean
}

function host(options: HostOptions = {}) {
  const parents = new Map<string, AnyRecord>()
  const sessions = new Map<string, AnyRecord[]>()
  const listeners = new Set<(session: unknown, event: unknown) => void>()
  const starts: AnyRecord[] = []
  const sends: Array<{ childId: string; content: AnyRecord[] }> = []
  const creations: AnyRecord[] = []
  const resumed: AnyRecord[] = []
  const disposed: string[] = []
  const interrupts: unknown[][] = []
  let childSeq = 0

  if (options.liveParent !== undefined) {
    parents.set(options.liveParent, fakeAgent(options.liveParent))
    sessions.set(options.liveParent, [turnEndEvent()])
  }
  if (options.parentResume) sessions.set('session-biz', [turnEndEvent()])
  for (const id of options.existingChildren ?? []) {
    if (!sessions.has(id)) sessions.set(id, [])
  }

  const emit = (childId: string, event: AnyRecord): void => {
    const list = sessions.get(childId) ?? []
    const seq =
      typeof event['seq'] === 'number' && event['seq'] > 0 ? event['seq'] : list.length + 1
    const record = { ...event, seq }
    list.push(record)
    sessions.set(childId, list)
    for (const listener of listeners) listener(fakeAgent(childId), record)
  }

  const agents: AnyRecord = {
    get: (id: string) => parents.get(id),
    create: (spec: AnyRecord) =>
      asyncResult(() => {
        creations.push(spec)
        const id = String(spec['sessionId'])
        const agent = fakeAgent(id)
        parents.set(id, agent)
        return { agent, dispose: () => asyncResult(() => disposed.push(id)) }
      }),
    ...(options.parentResume === 'none'
      ? {}
      : {
          resume: (spec: AnyRecord) =>
            asyncResult(() => {
              resumed.push(spec)
              if (options.parentResume === 'fail') throw new Error('resume failed')
              const id = String(spec['resumeSessionId'])
              const agent = fakeAgent(id)
              parents.set(id, agent)
              if (!sessions.has(id)) sessions.set(id, [turnEndEvent()])
              return {
                agent,
                ...(options.parentResume === 'owned'
                  ? {
                      dispose: () =>
                        asyncResult(() => {
                          disposed.push(id)
                          if (options.parentDisposeThrows === true)
                            throw new Error('parent dispose failed')
                        }),
                    }
                  : {}),
              }
            }),
        }),
  }

  const sessionQuery = {
    observeSession: (id: string) =>
      asyncResult(() => {
        if (!sessions.has(id)) throw new Error('missing session')
        return {
          header: { id: options.headerId ? options.headerId(id) : id },
          events: options.eventsShape === 'nonarray' ? null : [...(sessions.get(id) ?? [])],
          dispose: () =>
            asyncResult(() => {
              if (options.observeDisposeThrows === true) throw new Error('observe dispose failed')
            }),
        }
      }),
  }

  const subagents: AnyRecord = {
    provider: options.subagentsProvider ?? 'spawn',
    startActivation: async (spec: AnyRecord) => {
      starts.push(spec)
      childSeq += 1
      const childId = String(spec['childId'])
      if (options.activationFactory) {
        return await options.activationFactory(spec, { sessions, disposed, starts, emit })
      }
      const events: AnyRecord[] = [promptEvent(firstText(spec['prompt']))]
      sessions.set(childId, events)
      const result: Promise<AnyRecord> = options.activationResult
        ? options.activationResult(spec, events)
        : Promise.resolve({
            output: [{ type: 'text', text: `child-${childSeq}` }],
            stopReason: 'completed',
          })
      void result.then(
        (value) => {
          emit(childId, textEvent(firstText(value['output'])))
          emit(childId, turnEndEvent(value['stopReason'] === 'aborted' ? 'aborted' : 'completed'))
        },
        () => undefined,
      )
      return {
        childId,
        name: 'agent-1',
        messageId: `m-${childSeq}`,
        result,
        dispose: () =>
          asyncResult(() => {
            disposed.push(childId)
            if (options.activationDisposeThrows === true)
              throw new Error('activation dispose failed')
          }),
      }
    },
    ...(options.withSendMessage === false
      ? {}
      : {
          sendMessage: (_parent: unknown, childId: string, content: AnyRecord[]) =>
            asyncResult(() => {
              sends.push({ childId, content })
              if (options.sendMessage === 'throw') throw new Error('send failed')
              if (typeof options.sendMessage === 'function') {
                options.sendMessage(childId, content, (event) => {
                  emit(childId, event)
                })
                return 'message-1'
              }
              emit(childId, promptEvent(firstText(content)))
              emit(childId, textEvent(options.sendResult ?? `followup-${sends.length}`))
              emit(childId, turnEndEvent())
              return 'message-1'
            }),
        }),
    interrupt: (...args: unknown[]) => {
      interrupts.push(args)
      if (options.interruptThrows === true) throw new Error('interrupt failed')
    },
  }

  const services: AnyRecord = {
    agents,
    permissionPresets: { set: () => undefined },
    ...(options.withSessionQuery === false ? {} : { sessionQuery }),
    ...(options.withSubagents === false ? {} : { subagents }),
  }
  const ctx: AnyRecord = {
    get: (name: string) => services[name],
    ...(options.withoutOn === true
      ? {}
      : {
          on: (event: string, listener: (session: unknown, payload: unknown) => void) => {
            if (event !== 'session/event') return () => undefined
            listeners.add(listener)
            return () => listeners.delete(listener)
          },
        }),
  }
  return { ctx, starts, sends, creations, resumed, disposed, interrupts, emit, sessions, parents }
}

let root = ''
let config: ReturnType<typeof resolveConfig>

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-native-extra-'))
  config = resolveConfig(
    {
      project: 'demo',
      projectPath: root,
      recordsRoot: join(root, '.forgeloop'),
      owner: 'owner',
      agent: { provider: 'p', model: 'm', timeoutSeconds: 30 },
    },
    root,
  )
})

afterEach(() => {
  rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function transcriptPath(name: string): string {
  return join(root, 'sessions', `${name}.jsonl`)
}

function runner(fake: ReturnType<typeof host>, lineage?: SessionLineageStore): AgentRunner {
  return new AgentRunner({
    ctx: fake.ctx,
    agent: config.agent,
    config,
    ...(lineage ? { lineage } : {}),
  })
}

function runRequest(overrides: Partial<AgentRunRequest> = {}): AgentRunRequest {
  return {
    role: AGENT_PRODUCT,
    cwd: root,
    prompt: '分析需求',
    permission: 'workspace-write',
    transcriptPath: transcriptPath('analysis'),
    source: 'dsh-session:session-biz:m-1',
    workKey: 'analysis:req-1:v1',
    attempt: 1,
    phase: 'analysis',
    reqId: 'req-1',
    ...overrides,
  }
}

function sendRequest(overrides: Partial<AgentRunRequest> = {}): AgentRunRequest {
  return runRequest({ childSessionId: 'child-send', ...overrides })
}

const NO_SUBAGENT_MODELS: AgentConfig['subagentModels'] = {
  enabled: false,
  allowedModels: [],
  defaultModel: null,
}

function modelSettingOf(
  overrides: Partial<AgentConfig['subagentModels']> = {},
): AgentConfig['subagentModels'] {
  return { ...NO_SUBAGENT_MODELS, ...overrides }
}

describe('AgentRunner model selection', () => {
  it('uses the configured default route when the agent config leaves provider and model empty', () => {
    const runner = new AgentRunner({
      ctx: {},
      agent: {
        provider: '',
        model: '',
        timeoutSeconds: 30,
        subagentModels: modelSettingOf({ defaultModel: { provider: 'cfg', model: 'cfg-model' } }),
      },
    })
    expect(runner.resolveSelection()).toEqual({ provider: 'cfg', model: 'cfg-model' })
  })

  it('prefers an explicit agent provider and model over the configured default route', () => {
    const runner = new AgentRunner({
      ctx: {},
      agent: {
        provider: 'explicit',
        model: 'explicit-model',
        timeoutSeconds: 30,
        subagentModels: modelSettingOf({ defaultModel: { provider: 'cfg', model: 'cfg-model' } }),
      },
    })
    expect(runner.resolveSelection()).toEqual({ provider: 'explicit', model: 'explicit-model' })
  })

  it('rejects when neither the config nor subagentModels names a route', () => {
    const runner = new AgentRunner({
      ctx: {},
      agent: { provider: '', model: '', timeoutSeconds: 30, subagentModels: NO_SUBAGENT_MODELS },
    })
    expect(() => runner.resolveSelection()).toThrow(/模型选择/)
  })

  it('does not read the host default model service', () => {
    let reads = 0
    const runner = new AgentRunner({
      ctx: {
        get: (name: string) => {
          if (name !== 'agentDefaultModel') return undefined
          reads += 1
          return { currentSelection: () => ({ provider: 'host', model: 'host-model' }) }
        },
      },
      agent: { provider: '', model: '', timeoutSeconds: 30, subagentModels: NO_SUBAGENT_MODELS },
    })
    expect(() => runner.resolveSelection()).toThrow(/模型选择/)
    expect(reads).toBe(0)
  })

  it('leaves the child route to the host when the parent records a session selection', () => {
    const runner = new AgentRunner({
      ctx: {},
      agent: { provider: '', model: '', timeoutSeconds: 30, subagentModels: NO_SUBAGENT_MODELS },
    })
    const parent = { model: { current: () => ({ provider: 'parent', model: 'parent-model' }) } }
    expect(runner.childSelectionFor(parent)).toBeNull()
  })

  it('falls back to the configured default route when the parent records no selection', () => {
    const runner = new AgentRunner({
      ctx: {},
      agent: {
        provider: '',
        model: '',
        timeoutSeconds: 30,
        subagentModels: modelSettingOf({ defaultModel: { provider: 'cfg', model: 'cfg-model' } }),
      },
    })
    const parent = { model: { current: () => undefined } }
    expect(runner.childSelectionFor(parent)).toEqual({ provider: 'cfg', model: 'cfg-model' })
  })

  it('falls back to the configured default route when the parent exposes no model reader', () => {
    const runner = new AgentRunner({
      ctx: {},
      agent: {
        provider: '',
        model: '',
        timeoutSeconds: 30,
        subagentModels: modelSettingOf({ defaultModel: { provider: 'cfg', model: 'cfg-model' } }),
      },
    })
    expect(runner.childSelectionFor({})).toEqual({ provider: 'cfg', model: 'cfg-model' })
  })
})

describe('restrictToolNames', () => {
  it('denies every registered tool when no allowlist is given', () => {
    const restrict = vi.fn(() => () => undefined)
    restrictToolNames(
      { tools: { restrict } },
      { schemas: () => [{ name: 'bash' }, { name: 'fs' }, {}] },
    )
    expect(restrict).toHaveBeenCalledWith({ deny: ['bash', 'fs'] })
  })

  it('keeps allowlisted tools and skips the host call when nothing is denied', () => {
    const restrict = vi.fn(() => () => undefined)
    restrictToolNames(
      { tools: { restrict } },
      { schemas: () => [{ name: 'bash' }, { name: 'fs' }] },
      ['bash'],
    )
    expect(restrict).toHaveBeenCalledWith({ deny: ['fs'] })

    restrict.mockClear()
    restrictToolNames({ tools: { restrict } }, { schemas: () => [{ name: 'bash' }] }, ['bash'])
    expect(restrict).not.toHaveBeenCalled()
  })

  it('refuses to run when the host has no restrict service', () => {
    expect(() => {
      restrictToolNames({}, { schemas: () => [{ name: 'bash' }] })
    }).toThrow('工具限制服务')
  })
})

describe('AgentRunner explicit child sessions', () => {
  it('rejects an explicit child that does not exist instead of creating one', async () => {
    const fake = host({ liveParent: 'session-biz' })
    await expect(
      runner(fake).run(runRequest({ childSessionId: 'session-fl-product-missing' })),
    ).rejects.toThrow('不存在或不可续发')
    expect(fake.starts).toHaveLength(0)
    expect(fake.creations).toHaveLength(0)
  })

  it('sends a follow-up to an existing explicit child', async () => {
    const fake = host({
      liveParent: 'session-biz',
      existingChildren: ['session-fl-product-existing'],
    })
    const result = await runner(fake).run(
      runRequest({ childSessionId: 'session-fl-product-existing' }),
    )
    expect(result.status).toBe('completed')
    expect(result.text).toBe('followup-1')
    expect(fake.sends[0]?.childId).toBe('session-fl-product-existing')
    expect(fake.starts).toHaveLength(0)
  })

  it('treats a mismatched observed identity as a missing child', async () => {
    const fake = host({
      liveParent: 'session-biz',
      existingChildren: ['child-x'],
      headerId: (id) => `other-${id}`,
    })
    await expect(runner(fake).run(runRequest({ childSessionId: 'child-x' }))).rejects.toThrow(
      '不存在或不可续发',
    )
  })

  it('ignores observation disposal failures when checking a child', async () => {
    const fake = host({
      liveParent: 'session-biz',
      existingChildren: ['child-y'],
      observeDisposeThrows: true,
    })
    const result = await runner(fake).run(runRequest({ childSessionId: 'child-y' }))
    expect(result.status).toBe('completed')
  })

  it('sends follow-up turns to an existing child opened with allowCreate', async () => {
    const fake = host({ liveParent: 'session-biz', existingChildren: ['child-open'] })
    const session = await runner(fake).open({
      role: AGENT_DEV,
      cwd: root,
      permission: 'workspace-write',
      sessionId: 'child-open',
      source: 'dsh-session:session-biz:m-1',
    })
    const result = await session.send({
      prompt: 'again',
      transcriptPath: transcriptPath('open-existing'),
    })
    expect(result.status).toBe('completed')
    expect(fake.starts).toHaveLength(0)
    expect(fake.sends).toHaveLength(1)
  })
})

describe('AgentRunner reconciliation', () => {
  it('marks an existing child without the dispatch marker as pending', async () => {
    const fake = host({ liveParent: 'session-biz' })
    const lineage = fakeLineage()
    const r = runner(fake, lineage)
    const request = runRequest()
    await r.run(request)
    const childId = String(fake.starts[0]?.['childId'])
    fake.sessions.set(childId, [])
    const result = await r.run({
      ...request,
      transcriptPath: transcriptPath('reconcile'),
    })
    expect(result.status).toBe('error')
    expect(result.reason).toContain('已存在但没有本次派发记录')
    expect(fake.starts).toHaveLength(1)
    expect(lineage.sessionLink(childId)?.state).toBe('pending_reconcile')
  })

  it('marks an unfinished dispatch as pending without replaying it', async () => {
    const fake = host({
      liveParent: 'session-biz',
      activationResult: () => new Promise(() => undefined),
    })
    const lineage = fakeLineage()
    const r = runner(fake, lineage)
    const request = runRequest({ timeoutMs: 20 })
    const first = await r.run(request)
    expect(first.status).toBe('timeout')
    const childId = String(fake.starts[0]?.['childId'])
    const second = await r.run({ ...request, transcriptPath: transcriptPath('unfinished') })
    expect(second.status).toBe('error')
    expect(second.reason).toContain('已有同一派发但回合未收口')
    expect(fake.starts).toHaveLength(1)
    expect(lineage.sessionLink(childId)?.state).toBe('pending_reconcile')
  })
})

describe('AgentRunner dispatch replay', () => {
  it('reuses the completed dispatch answer instead of a later turn in the same child session', async () => {
    const fake = host({ liveParent: 'session-biz', existingChildren: ['child-replay'] })
    const session = await runner(fake).open({
      role: AGENT_VERIFY,
      cwd: root,
      permission: 'workspace-write',
      sessionId: 'child-replay',
      source: 'dsh-session:session-biz:m-1',
    })
    await session.send({ prompt: '设计测试方案', transcriptPath: transcriptPath('replay-first') })
    fake.emit('child-replay', promptEvent('执行阶段提示词'))
    fake.emit('child-replay', textEvent('执行阶段回答'))
    fake.emit('child-replay', turnEndEvent())
    const reused = await session.send({
      prompt: '设计测试方案',
      transcriptPath: transcriptPath('replay-second'),
    })
    expect(reused.status).toBe('completed')
    expect(reused.text).toBe('followup-1')
    expect(fake.sends).toHaveLength(1)
  })

  it('stops the replay at a newer dispatch instead of borrowing its answer', async () => {
    let calls = 0
    const fake = host({
      liveParent: 'session-biz',
      existingChildren: ['child-supersede'],
      sendMessage: (_childId, content, emit) => {
        calls += 1
        emit(promptEvent(firstText(content)))
        if (calls === 2) {
          emit(textEvent('另一派发的回答'))
          emit(turnEndEvent())
        }
      },
    })
    const session = await runner(fake).open({
      role: AGENT_VERIFY,
      cwd: root,
      permission: 'workspace-write',
      sessionId: 'child-supersede',
      source: 'dsh-session:session-biz:m-1',
    })
    const first = await session.send({
      prompt: '设计测试方案',
      timeoutMs: 20,
      transcriptPath: transcriptPath('supersede-first'),
    })
    expect(first.status).toBe('timeout')
    const newer = await session.send({
      prompt: '另一个提示词',
      timeoutMs: 20,
      transcriptPath: transcriptPath('supersede-newer'),
    })
    expect(newer.status).toBe('completed')
    expect(newer.text).toBe('另一派发的回答')
    const replayed = await session.send({
      prompt: '设计测试方案',
      timeoutMs: 20,
      transcriptPath: transcriptPath('supersede-replayed'),
    })
    expect(replayed.status).toBe('error')
    expect(replayed.reason).toContain('已有同一派发但回合未收口')
  })

  it('redispatches the same prompt after the previous turn ended in error', async () => {
    let calls = 0
    const fake = host({
      liveParent: 'session-biz',
      existingChildren: ['child-error-retry'],
      sendMessage: (_childId, content, emit) => {
        calls += 1
        emit(promptEvent(firstText(content)))
        if (calls === 1) {
          emit(turnEndEvent('error', 'Connection error: ECONNRESET'))
          return
        }
        emit(textEvent('重试后的回答'))
        emit(turnEndEvent())
      },
    })
    const session = await runner(fake).open({
      role: AGENT_VERIFY,
      cwd: root,
      permission: 'workspace-write',
      sessionId: 'child-error-retry',
      source: 'dsh-session:session-biz:m-1',
    })
    const first = await session.send({
      prompt: '设计测试方案',
      transcriptPath: transcriptPath('error-first'),
    })
    expect(first.status).toBe('error')
    expect(first.reason).toContain('原生子 Agent 未正常完成')
    const retried = await session.send({
      prompt: '设计测试方案',
      transcriptPath: transcriptPath('error-retry'),
    })
    expect(retried.status).toBe('completed')
    expect(retried.text).toBe('重试后的回答')
    expect(fake.sends).toHaveLength(2)
  })

  it('keeps an unfinished dispatch fail-closed without replaying it', async () => {
    const fake = host({
      liveParent: 'session-biz',
      existingChildren: ['child-unsettled'],
      sendMessage: (_childId, content, emit) => {
        emit(promptEvent(firstText(content)))
      },
    })
    const session = await runner(fake).open({
      role: AGENT_VERIFY,
      cwd: root,
      permission: 'workspace-write',
      sessionId: 'child-unsettled',
      source: 'dsh-session:session-biz:m-1',
    })
    const first = await session.send({
      prompt: '设计测试方案',
      timeoutMs: 20,
      transcriptPath: transcriptPath('unsettled-first'),
    })
    expect(first.status).toBe('timeout')
    const again = await session.send({
      prompt: '设计测试方案',
      timeoutMs: 20,
      transcriptPath: transcriptPath('unsettled-again'),
    })
    expect(again.status).toBe('error')
    expect(again.reason).toContain('已有同一派发但回合未收口')
    expect(fake.sends).toHaveLength(1)
  })
})

describe('AgentRunner follow-up results', () => {
  it('maps an aborted child turn to aborted', async () => {
    const fake = host({
      liveParent: 'session-biz',
      existingChildren: ['child-send'],
      sendMessage: (_childId, _content, emit) => {
        emit(textEvent('partial'))
        emit(turnEndEvent('aborted'))
      },
    })
    const lineage = fakeLineage()
    const result = await runner(fake, lineage).run(sendRequest())
    expect(result.status).toBe('aborted')
    expect(result.reason).toContain('被取消')
    expect(lineage.sessionLink('child-send')?.state).toBe('aborted')
  })

  it('maps a provider error turn end to error with its detail', async () => {
    const fake = host({
      liveParent: 'session-biz',
      existingChildren: ['child-send'],
      sendMessage: (_childId, _content, emit) => {
        emit(textEvent('partial'))
        emit(turnEndEvent('error', 'provider down'))
      },
    })
    const lineage = fakeLineage()
    const result = await runner(fake, lineage).run(sendRequest())
    expect(result.status).toBe('error')
    expect(result.reason).toContain('provider down')
    expect(lineage.sessionLink('child-send')?.state).toBe('failed')
  })

  it('reports a completed turn with no text instead of success', async () => {
    const fake = host({
      liveParent: 'session-biz',
      existingChildren: ['child-send'],
      sendMessage: (_childId, _content, emit) => {
        emit(turnEndEvent('completed'))
      },
    })
    const lineage = fakeLineage()
    const result = await runner(fake, lineage).run(sendRequest())
    expect(result.status).toBe('error')
    expect(result.reason).toContain('没有产出可用文本')
    expect(lineage.sessionLink('child-send')?.state).toBe('failed')
  })

  it('reports a host that cannot send follow-ups', async () => {
    const fake = host({
      liveParent: 'session-biz',
      existingChildren: ['child-send'],
      withSendMessage: false,
    })
    await expect(runner(fake).run(sendRequest())).rejects.toThrow('没有 subagents.sendMessage')
  })

  it('wraps sendMessage failures instead of hanging', async () => {
    const fake = host({
      liveParent: 'session-biz',
      existingChildren: ['child-send'],
      sendMessage: 'throw',
    })
    await expect(runner(fake).run(sendRequest())).rejects.toThrow('续发子 Agent child-send 失败')
  })
})

describe('AgentRunner activation failures', () => {
  it('rejects when the host returns no activation', async () => {
    const fake = host({
      liveParent: 'session-biz',
      activationFactory: () => asyncResult(() => undefined),
    })
    await expect(runner(fake).run(runRequest({ workKey: 'activation-missing' }))).rejects.toThrow(
      '没有返回 activation',
    )
    expect(fake.starts).toHaveLength(1)
  })

  it('wraps a generic startActivation failure', async () => {
    const fake = host({
      liveParent: 'session-biz',
      activationFactory: () =>
        asyncResult(() => {
          throw new Error('host exploded')
        }),
    })
    await expect(runner(fake).run(runRequest({ workKey: 'activation-throw' }))).rejects.toThrow(
      '启动原生子 Agent 失败：host exploded',
    )
  })

  it('reports a duplicate child on a resumed session as a start failure', async () => {
    const fake = host({
      liveParent: 'session-biz',
      activationFactory: () =>
        asyncResult(() => {
          throw new Error('child already exists')
        }),
    })
    const session = await runner(fake).resume({
      role: AGENT_DEV,
      sessionId: 'child-duplicate',
      permission: 'workspace-write',
      parentSessionId: 'session-biz',
    })
    await expect(
      session.send({ prompt: 'resume', transcriptPath: transcriptPath('duplicate') }),
    ).rejects.toThrow('启动原生子 Agent 失败：child already exists')
  })
})

describe('AgentRunner activation results without child events', () => {
  function activationOnlyFactory(
    result: () => Promise<AnyRecord>,
  ): NonNullable<HostOptions['activationFactory']> {
    return (spec) =>
      asyncResult(() => ({
        childId: String(spec['childId']),
        name: 'agent-1',
        messageId: 'm-1',
        result: result(),
        dispose: () => asyncResult(() => undefined),
      }))
  }

  it('uses the activation result output when no child events are observable', async () => {
    const fake = host({
      liveParent: 'session-biz',
      activationFactory: activationOnlyFactory(() =>
        asyncResult(() => ({
          output: [{ type: 'text', text: 'from-result' }],
          stopReason: 'completed',
        })),
      ),
    })
    const path = transcriptPath('synthetic')
    const result = await runner(fake).run(
      runRequest({ workKey: 'synthetic-1', transcriptPath: path }),
    )
    expect(result.status).toBe('completed')
    expect(result.text).toBe('from-result')
    expect(existsSync(path)).toBe(false)
  })

  it('maps a rejected activation result to an error', async () => {
    const rejected = Promise.reject(new Error('activation failed'))
    rejected.catch(() => undefined)
    const fake = host({
      liveParent: 'session-biz',
      activationFactory: activationOnlyFactory(() => rejected),
    })
    const path = transcriptPath('synthetic-error')
    const result = await runner(fake).run(
      runRequest({ workKey: 'synthetic-2', transcriptPath: path }),
    )
    expect(result.status).toBe('error')
    expect(result.reason).toContain('未正常完成：error')
    expect(existsSync(path)).toBe(false)
  })

  it('treats non-array session events as empty and falls back to the result', async () => {
    const fake = host({ liveParent: 'session-biz', eventsShape: 'nonarray' })
    const path = transcriptPath('synthetic-nonarray')
    const result = await runner(fake).run(
      runRequest({ workKey: 'synthetic-3', transcriptPath: path }),
    )
    expect(result.status).toBe('completed')
    expect(result.text).toBe('child-1')
    expect(existsSync(path)).toBe(false)
  })

  it('reports a completed turn that never emitted a turn end', async () => {
    const fake = host({
      liveParent: 'session-biz',
      activationFactory: (spec, helpers) =>
        asyncResult(() => {
          helpers.sessions.set(String(spec['childId']), [promptEvent('child prompt')])
          return {
            childId: String(spec['childId']),
            name: 'agent-1',
            messageId: 'm-1',
            result: undefined,
            dispose: () => asyncResult(() => undefined),
          }
        }),
    })
    const path = transcriptPath('no-turn-end')
    const result = await runner(fake).run(
      runRequest({
        workKey: 'no-turn-end',
        transcriptPath: path,
        timeoutMs: 5_000,
        idleTimeoutMs: 5_000,
      }),
    )
    expect(result.status).toBe('error')
    expect(result.reason).toContain('未给出结束原因')
    expect(readFileSync(path, 'utf8')).toContain('user/message')
  })

  it('aborts while the activation is still being started', async () => {
    const fake = host({
      liveParent: 'session-biz',
      activationFactory: async (spec, helpers) => {
        await new Promise((resolve) => setTimeout(resolve, 50))
        return {
          childId: String(spec['childId']),
          name: 'agent-1',
          messageId: 'm-1',
          result: new Promise(() => undefined),
          dispose: () => asyncResult(() => helpers.disposed.push(String(spec['childId']))),
        }
      },
    })
    const controller = new AbortController()
    const pending = runner(fake).run(
      runRequest({
        workKey: 'abort-activation',
        signal: controller.signal,
        timeoutMs: 5_000,
      }),
    )
    setTimeout(() => {
      controller.abort()
    }, 10)
    const result = await pending
    expect(result.status).toBe('aborted')
    expect(fake.disposed.length).toBeGreaterThan(0)
  })

  it('idles out an activation that makes no progress', async () => {
    const fake = host({
      liveParent: 'session-biz',
      activationResult: () => new Promise(() => undefined),
    })
    const result = await runner(fake).run(
      runRequest({ workKey: 'idle-activation', idleTimeoutMs: 30 }),
    )
    expect(result.status).toBe('timeout')
    expect(fake.disposed.length).toBeGreaterThan(0)
  })

  it('ignores activation disposal failures on timeout', async () => {
    const fake = host({
      liveParent: 'session-biz',
      activationResult: () => new Promise(() => undefined),
      activationDisposeThrows: true,
    })
    const result = await runner(fake).run(runRequest({ timeoutMs: 20 }))
    expect(result.status).toBe('timeout')
    expect(fake.disposed.length).toBeGreaterThan(0)
  })

  it('collects tool calls from the child event stream', async () => {
    const fake = host({
      liveParent: 'session-biz',
      activationResult: (_spec, events) =>
        asyncResult(() => {
          events.push(toolCallEvent('bash'))
          return { output: [{ type: 'text', text: 'done' }], stopReason: 'completed' }
        }),
    })
    const result = await runner(fake).run(
      runRequest({ workKey: 'tool-calls', transcriptPath: transcriptPath('tool-calls') }),
    )
    expect(result.status).toBe('completed')
    expect(result.toolCalls).toEqual(['bash'])
  })
})

describe('AgentRunner waitForTurn paths', () => {
  it('polls child events when the host has no event subscription', async () => {
    const fake = host({
      liveParent: 'session-biz',
      existingChildren: ['child-poll'],
      withoutOn: true,
    })
    const result = await runner(fake).run(runRequest({ childSessionId: 'child-poll' }))
    expect(result.status).toBe('completed')
    expect(result.text).toBe('followup-1')
  })

  it('times out a follow-up that never ends and interrupts the child', async () => {
    const fake = host({
      liveParent: 'session-biz',
      existingChildren: ['child-send'],
      interruptThrows: true,
      sendMessage: (_childId, _content, emit) => {
        emit(promptEvent('no end'))
      },
    })
    const lineage = fakeLineage()
    const result = await runner(fake, lineage).run(sendRequest({ timeoutMs: 20 }))
    expect(result.status).toBe('timeout')
    expect(result.reason).toContain('秒上限')
    expect(fake.interrupts).toHaveLength(1)
    expect(lineage.sessionLink('child-send')?.state).toBe('timeout')
  })

  it('aborts a follow-up when the caller stops', async () => {
    const fake = host({
      liveParent: 'session-biz',
      existingChildren: ['child-send'],
      sendMessage: (_childId, _content, emit) => {
        emit(promptEvent('no end'))
      },
    })
    const controller = new AbortController()
    const pending = runner(fake).run(sendRequest({ signal: controller.signal, timeoutMs: 5_000 }))
    setTimeout(() => {
      controller.abort()
    }, 10)
    const result = await pending
    expect(result.status).toBe('aborted')
    expect(fake.interrupts.length).toBeGreaterThan(0)
  })

  it('starts a follow-up that is already aborted', async () => {
    const fake = host({
      liveParent: 'session-biz',
      existingChildren: ['child-send'],
      sendMessage: (_childId, _content, emit) => {
        emit(promptEvent('no end'))
      },
    })
    const controller = new AbortController()
    controller.abort()
    const result = await runner(fake).run(
      sendRequest({ signal: controller.signal, timeoutMs: 5_000 }),
    )
    expect(result.status).toBe('aborted')
  })

  it('idles out a follow-up that keeps the child silent', async () => {
    const fake = host({
      liveParent: 'session-biz',
      existingChildren: ['child-send'],
      sendMessage: (_childId, _content, emit) => {
        emit(promptEvent('no end'))
      },
    })
    const result = await runner(fake).run(sendRequest({ idleTimeoutMs: 30, timeoutMs: 5_000 }))
    expect(result.status).toBe('timeout')
    expect(fake.interrupts).toHaveLength(1)
  })

  it('survives an activity callback that throws', async () => {
    const fake = host({ liveParent: 'session-biz', existingChildren: ['child-send'] })
    const result = await runner(fake).run(
      sendRequest({
        onActivity: () => {
          throw new Error('activity callback failed')
        },
      }),
    )
    expect(result.status).toBe('completed')
  })
})

describe('AgentRunner activation activity', () => {
  it('streams activity snapshots and tolerates callback failures', async () => {
    const fake = host({
      liveParent: 'session-biz',
      activationFactory: (spec, helpers) =>
        asyncResult(() => {
          helpers.sessions.set(String(spec['childId']), [promptEvent('child prompt')])
          return {
            childId: String(spec['childId']),
            name: 'agent-1',
            messageId: 'm-1',
            result: new Promise(() => undefined),
            dispose: () => asyncResult(() => undefined),
          }
        }),
    })
    const snapshots: number[] = []
    const result = await runner(fake).run(
      runRequest({
        workKey: 'activity-1',
        timeoutMs: 1_100,
        onActivity: (events) => {
          snapshots.push(events.length)
          throw new Error('activity callback failed')
        },
      }),
    )
    expect(result.status).toBe('timeout')
    expect(snapshots.length).toBeGreaterThan(0)
  })

  it('skips empty activity snapshots', async () => {
    const fake = host({
      liveParent: 'session-biz',
      eventsShape: 'nonarray',
      activationFactory: (spec, helpers) =>
        asyncResult(() => {
          helpers.sessions.set(String(spec['childId']), [promptEvent('child prompt')])
          return {
            childId: String(spec['childId']),
            name: 'agent-1',
            messageId: 'm-1',
            result: new Promise(() => undefined),
            dispose: () => asyncResult(() => undefined),
          }
        }),
    })
    const snapshots: number[] = []
    const result = await runner(fake).run(
      runRequest({
        workKey: 'activity-2',
        timeoutMs: 1_100,
        onActivity: (events) => snapshots.push(events.length),
      }),
    )
    expect(result.status).toBe('timeout')
    expect(snapshots).toHaveLength(0)
  })
})

describe('AgentRunner open and resume requests', () => {
  it('derives a deterministic child identity when open has no session id', async () => {
    const fake = host({ liveParent: 'session-biz' })
    const r = runner(fake)
    const withKey = await r.open({
      role: AGENT_DEV,
      cwd: root,
      permission: 'workspace-write',
      workKey: 'dev:open',
      phase: 'implement',
      source: 'dsh-session:session-biz:m-1',
    })
    expect(withKey.sessionId).toMatch(/^session-fl-dev-[0-9a-f]{20}$/)
    await withKey.send({ prompt: 'first', transcriptPath: transcriptPath('open-a') })
    expect(fake.starts[0]?.['childId']).toBe(withKey.sessionId)

    const noKey = await r.open({
      role: AGENT_PRODUCT,
      cwd: root,
      permission: 'workspace-write',
      source: 'dsh-session:session-biz:m-1',
    })
    expect(noKey.sessionId).toMatch(/^session-fl-product-[0-9a-f]{20}$/)
    await noKey.send({ prompt: 'second', transcriptPath: transcriptPath('open-b') })
  })

  it('resumes without a cwd using the configured project path', async () => {
    const fake = host({ liveParent: 'session-biz' })
    const session = await runner(fake).resume({
      role: AGENT_DEV,
      sessionId: 'session-fl-dev-resume-a',
      permission: 'workspace-write',
      parentSessionId: 'session-biz',
      workKey: 'dev:resume-a',
      attempt: 2,
      phase: 'implement',
      candidateSha256: 'sha-a',
      reqId: 'req-resume-a',
    })
    expect(session.sessionId).toBe('session-fl-dev-resume-a')
    const result = await session.send({
      prompt: 'resume',
      transcriptPath: transcriptPath('resume-a'),
    })
    expect(result.status).toBe('completed')
    expect(fake.starts[0]?.['cwd']).toBe(root)
    expect(fake.starts[0]?.['agentPreset']).toBe('standard')
    expect(fieldOf(session, 'parentSessionId')).toBe('session-biz')
  })

  it('honours an explicit cwd and preset when resuming', async () => {
    const fake = host({ liveParent: 'session-biz' })
    const session = await runner(fake).resume({
      role: AGENT_PRODUCT,
      sessionId: 'child-resume-b',
      permission: 'danger-full-access',
      cwd: root,
      presetId: 'custom-preset',
      tools: 'none',
      parentSessionId: 'session-biz',
    })
    await session.send({ prompt: 'resume', transcriptPath: transcriptPath('resume-b') })
    expect(fake.starts[0]?.['agentPreset']).toBe('custom-preset')
    expect(fake.starts[0]?.['cwd']).toBe(root)
  })

  it('falls back to the process cwd when no config offers a project path', async () => {
    const fake = host({ liveParent: 'session-biz' })
    const r = new AgentRunner({
      ctx: fake.ctx,
      agent: { provider: 'p', model: 'm', timeoutSeconds: 5, subagentModels: NO_SUBAGENT_MODELS },
    })
    const session = await r.resume({
      role: AGENT_DEV,
      sessionId: 'child-resume-c',
      permission: 'workspace-write',
      parentSessionId: 'session-biz',
    })
    await session.send({ prompt: 'resume', transcriptPath: transcriptPath('resume-c') })
    expect(fake.starts[0]?.['cwd']).toBe(process.cwd())
  })
})

describe('AgentRunner presets and names', () => {
  it('maps every role to its native preset', async () => {
    const fake = host({ liveParent: 'session-biz' })
    const r = runner(fake)
    const roles: Array<{ role: AgentIdentity; tools?: 'none' | 'default' }> = [
      { role: AGENT_ORCHESTRATOR },
      { role: AGENT_PRODUCT },
      { role: AGENT_PRODUCT, tools: 'none' },
      { role: AGENT_DEV },
      { role: AGENT_VERIFY },
      { role: AGENT_OPS },
    ]
    for (const [index, entry] of roles.entries()) {
      await r.run(
        runRequest({
          role: entry.role,
          ...(entry.tools ? { tools: entry.tools } : {}),
          workKey: `preset-${index}`,
          transcriptPath: transcriptPath(`preset-${index}`),
        }),
      )
    }
    expect(fake.starts.map((start) => start['agentPreset'])).toEqual([
      'forgeloop-router',
      'forgeloop-product',
      'forgeloop-review',
      'standard',
      'forgeloop-verify',
      'forgeloop-ops',
    ])
  })

  it('keeps activation names unique across child identities', async () => {
    const fake = host({ liveParent: 'session-biz' })
    const r = runner(fake)
    await r.run(runRequest({ role: AGENT_PRODUCT, phase: 'analysis', workKey: 'unique-a' }))
    await r.run(runRequest({ role: AGENT_PRODUCT, phase: 'analysis', workKey: 'unique-b' }))
    const first = String(fake.starts[0]?.['name'])
    const second = String(fake.starts[1]?.['name'])
    expect(first).not.toBe(second)
    expect(first.length).toBeLessThanOrEqual(32)
    expect(second.length).toBeLessThanOrEqual(32)
  })

  it('sanitizes and bounds activation names', async () => {
    const fake = host({ liveParent: 'session-biz' })
    const r = runner(fake)
    await r.run(
      runRequest({
        role: AGENT_PRODUCT,
        phase: 'review_阶段!',
        workKey: 'name-1',
        transcriptPath: transcriptPath('name-1'),
      }),
    )
    const name = String(fake.starts[0]?.['name'])
    expect(name).toMatch(/^[a-z0-9-]+$/)
    expect(name.length).toBeLessThanOrEqual(32)

    await r.run(
      runRequest({
        role: AGENT_DEV,
        phase: 'x'.repeat(40),
        workKey: 'name-2',
        transcriptPath: transcriptPath('name-2'),
      }),
    )
    expect(String(fake.starts[1]?.['name'])).toHaveLength(32)
  })
})

describe('NativeSubagentSession lifecycle', () => {
  it('closes idempotently and rejects further turns', async () => {
    const fake = host({ liveParent: 'session-biz' })
    const session = await runner(fake).open({
      role: AGENT_DEV,
      cwd: root,
      permission: 'workspace-write',
      sessionId: 'child-close',
      source: 'dsh-session:session-biz:m-1',
    })
    await session.close()
    await session.close()
    const result = await session.send({
      prompt: 'after close',
      transcriptPath: transcriptPath('closed'),
    })
    expect(result.status).toBe('error')
    expect(result.reason).toBe('会话已结束，不能继续投递回合')
  })

  it('resolves and releases the parent on ensureReady', async () => {
    const fake = host({ parentResume: 'owned' })
    const session = await runner(fake).open({
      role: AGENT_DEV,
      cwd: root,
      permission: 'workspace-write',
      source: 'dsh-session:session-biz:m-1',
    })
    expect(typeof session.ensureReady).toBe('function')
    await session.ensureReady?.()
    expect(fake.resumed).toHaveLength(1)
    expect(fake.disposed).toContain('session-biz')
    expect(fake.starts).toHaveLength(0)
  })

  it('rejects ensureReady when the parent cannot be restored', async () => {
    const fake = host({ parentResume: 'fail' })
    const session = await runner(fake).open({
      role: AGENT_DEV,
      cwd: root,
      permission: 'workspace-write',
      source: 'dsh-session:session-biz:m-1',
    })
    await expect(session.ensureReady?.()).rejects.toBeInstanceOf(ParentSessionError)
  })

  it('rejects ensureReady when the session has no originating parent', async () => {
    const fake = host({ liveParent: 'session-biz' })
    const session = await runner(fake).open({
      role: AGENT_DEV,
      cwd: root,
      permission: 'workspace-write',
    })
    await expect(session.ensureReady?.()).rejects.toMatchObject({ code: 'parent_missing' })
  })

  it('releases a resumed parent even when its dispose fails', async () => {
    const fake = host({ parentResume: 'owned', parentDisposeThrows: true })
    const result = await runner(fake).run(runRequest())
    expect(result.status).toBe('completed')
    expect(fake.disposed).toContain('session-biz')
  })
})

describe('AgentRunner host surface variants', () => {
  it('runs without a sessionQuery service', async () => {
    const fake = host({ liveParent: 'session-biz', withSessionQuery: false })
    const result = await runner(fake).run(
      runRequest({ workKey: 'no-session-query', transcriptPath: transcriptPath('no-query') }),
    )
    expect(result.status).toBe('completed')
    expect(result.text).toBe('child-1')
  })

  it('runs without a lineage store', async () => {
    const fake = host({ liveParent: 'session-biz' })
    const result = await runner(fake).run(
      runRequest({ workKey: 'no-lineage', transcriptPath: transcriptPath('no-lineage') }),
    )
    expect(result.status).toBe('completed')
  })
})

describe('AgentRunner persisted and concurrent session evidence', () => {
  it('ignores invalid child paths, unrelated workspaces and corrupt session streams', () => {
    vi.stubEnv('DSH_HOME', root)
    try {
      const sessions = join(root, 'sessions')
      const directory = join(sessions, 'existing', 'child-1')
      mkdirSync(directory, { recursive: true })
      writeFileSync(join(sessions, 'note'), 'not a workspace')
      const path = join(directory, 'session.v4.jsonl.zstd')
      writeFileSync(path, 'not compressed')
      expect(readPersistedChildEvents('child-1')).toEqual([])
      expect(readPersistedChildEvents('other-child')).toEqual([])
      const stream =
        JSON.stringify(textEvent('重启前的结果')) + '\n\nnull\n' + JSON.stringify(turnEndEvent())
      writeFileSync(path, zstdCompressSync(stream))
      expect(readPersistedChildEvents('../existing/child-1')).toEqual([])
      expect(completedTurnText(readPersistedChildEvents('child-1'))).toBe('重启前的结果')
      writeFileSync(path, zstdCompressSync(stream + '\n{'))
      expect(readPersistedChildEvents('child-1')).toEqual([])
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('requires a completed turn with usable assistant content for recovery', () => {
    const missing = { type: 'assistant/message', data: { message: { content: 'invalid' } } }
    expect(completedTurnText([missing, turnEndEvent()])).toBeUndefined()
    expect(completedTurnText([textEvent('   '), turnEndEvent()])).toBeUndefined()
    expect(completedTurnText([textEvent('draft'), { type: 'turn/end', data: {} }])).toBeUndefined()
    expect(completedTurnText([textEvent('answer'), missing, turnEndEvent()])).toBe('answer')
  })

  it('discards events from other children and unnamed tools while observing a follow-up', async () => {
    const fake = host({
      liveParent: 'session-biz',
      existingChildren: ['child-send'],
      sendMessage: (_id, _content, emit) => {
        fake.emit('other-child', textEvent('unrelated'))
        fake.emit('other-child', turnEndEvent())
        emit({ type: 'tool/call', data: {} })
        emit(toolCallEvent('read'))
        emit(textEvent('matching result'))
        emit(turnEndEvent())
      },
    })
    const result = await runner(fake).run(sendRequest({ idleTimeoutMs: 1000 }))
    expect(result).toMatchObject({
      status: 'completed',
      text: 'matching result',
      toolCalls: ['read'],
    })
  })

  it('ignores duplicate sequence numbers and still accepts unnumbered history when polling', async () => {
    const fake = host({
      liveParent: 'session-biz',
      existingChildren: ['child-send'],
      withoutOn: true,
      sendMessage: (childId, _content, emit) => {
        const history: AnyRecord[] = []
        history[1] = promptEvent('follow-up')
        fake.sessions.set(childId, history)
        emit({ ...textEvent('first'), seq: 2 })
        emit({ ...textEvent('duplicate'), seq: 2 })
        emit({ ...turnEndEvent(), seq: 3 })
        emit({ ...turnEndEvent(), seq: 4 })
      },
    })
    const result = await runner(fake).run(sendRequest({ timeoutMs: 2000 }))
    expect(result).toMatchObject({ status: 'completed', text: 'first' })
  })

  it('keeps a stable child identity and lineage when only agent settings are provided', async () => {
    const fake = host({ liveParent: 'session-biz' })
    const lineage = fakeLineage()
    const runtime = new AgentRunner({ ctx: fake.ctx, agent: config.agent, lineage })
    const first = await runtime.run(runRequest())
    const replay = await runtime.run(runRequest({ transcriptPath: transcriptPath('replay') }))
    expect(first).toMatchObject({ status: 'completed', text: 'child-1' })
    expect(replay).toMatchObject({
      status: 'completed',
      sessionId: first.sessionId,
      text: 'child-1',
    })
    expect(lineage.sessionLink(first.sessionId)).toMatchObject({
      parentSessionId: 'session-biz',
      state: 'completed',
    })
  })

  it('keeps a timed-out activation cancelled when the host later returns a result', async () => {
    const pending = Promise.withResolvers<AnyRecord>()
    const fake = host({ liveParent: 'session-biz', activationResult: () => pending.promise })
    const lineage = fakeLineage()
    const result = await runner(fake, lineage).run(runRequest({ timeoutMs: 25 }))
    expect(result.status).toBe('timeout')
    pending.resolve({ output: [{ type: 'text', text: 'late result' }], stopReason: 'completed' })
    await pending.promise
    expect(lineage.sessionLink(result.sessionId)?.state).toBe('timeout')
    expect(result.text).not.toContain('late result')
  })

  it('binds the requirement version and attempt to a custom preset and continues on resume', async () => {
    const fake = host({ liveParent: 'session-biz' })
    const lineage = fakeLineage()
    const r = runner(fake, lineage)
    const request: AgentOpenRequest = {
      role: AGENT_VERIFY,
      cwd: root,
      permission: 'workspace-write',
      parentSessionId: 'session-biz',
      reqId: 'req-1',
      requirementVersion: 3,
      attempt: 2,
      phase: 'verification',
      candidateSha256: 'd'.repeat(64),
      presetId: 'verify-readonly',
    }
    const opened = await r.open(request)
    const result = await opened.send({ prompt: 'verify', transcriptPath: transcriptPath('verify') })
    expect(result.status).toBe('completed')
    expect(fake.starts[0]?.['agentPreset']).toBe('verify-readonly')
    expect(lineage.sessionLink(opened.sessionId)).toMatchObject({
      reqId: 'req-1',
      attempt: 2,
      requirementVersion: 3,
      candidateSha256: 'd'.repeat(64),
      state: 'completed',
      workKey: '',
    })
    const resumed = await r.resume({ ...request, sessionId: opened.sessionId })
    const follow = await resumed.send({
      prompt: 'confirm',
      transcriptPath: transcriptPath('confirm'),
    })
    expect(follow).toMatchObject({
      status: 'completed',
      sessionId: opened.sessionId,
      text: 'followup-1',
    })
    expect(lineage.sessionLink(opened.sessionId)).toMatchObject({
      reqId: 'req-1',
      attempt: 2,
      requirementVersion: 3,
      candidateSha256: 'd'.repeat(64),
      state: 'completed',
    })
  })

  it('honors parent model selection and clips debug output without shortening the answer', async () => {
    config = { ...config, logging: { ...config.logging, level: 'debug' } }
    const lines: string[] = []
    const logger = logging.createPluginLogger(config, {
      destination: {
        write: (line: string) => {
          lines.push(line)
        },
      },
    })
    const factory = vi.spyOn(logging, 'createPluginLogger').mockReturnValue(logger)
    try {
      const output = 'x'.repeat(8100) + 'suffix'
      const fake = host({
        liveParent: 'session-biz',
        activationResult: () =>
          Promise.resolve({ output: [{ type: 'text', text: output }], stopReason: 'completed' }),
      })
      fake.parents.set('session-biz', {
        ...fakeAgent('session-biz'),
        model: { current: () => ({ provider: 'parent', model: 'inherited' }) },
      })
      const result = await runner(fake).run(
        runRequest({
          presetId: 'analysis-readonly',
          dispatchKey: 'analysis-1',
          attempt: undefined,
          candidateSha256: 'a'.repeat(64),
        }),
      )
      expect(result.text).toBe(output)
      expect(fake.starts[0]).not.toHaveProperty('agentOptions')
      expect(fake.starts[0]?.['agentPreset']).toBe('analysis-readonly')
      expect(lines.join('')).toContain('agent.turn')
      expect(lines.join('')).toContain('"parentSessionId":"session-biz"')
      expect(lines.join('')).toContain('…[truncated]')
      expect(lines.join('')).not.toContain('suffix')
    } finally {
      factory.mockRestore()
    }
  })
})
