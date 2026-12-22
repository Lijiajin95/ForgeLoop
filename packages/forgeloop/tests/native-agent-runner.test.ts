import { beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { resolveConfig } from '../src/config.js'
import { AGENT_DEV, AGENT_OPS, AGENT_PRODUCT, AGENT_VERIFY } from '../src/domain/agents.js'
import { AgentRunner, type AgentRunRequest } from '../src/runtime/agent-runner.js'
import { ParentSessionError } from '../src/runtime/parent-session.js'
import { Database } from '../src/records/db.js'
import { LibraryRebuildStore } from '../src/records/library-rebuild-store.js'
import { LibraryRebuildService } from '../src/runtime/library-rebuild.js'
import {
  SessionLineageStore,
  type SessionLinkInput,
  type SessionLinkRecord,
  type WorkParentRecord,
} from '../src/records/session-lineage-store.js'
import { requireValue } from './support/runtime.js'
import { asyncResult } from './support/runtime.js'

type AnyRecord = Record<string, unknown>

function firstText(value: unknown): string {
  if (!Array.isArray(value)) return ''
  const first: unknown = value[0]
  if (typeof first !== 'object' || first === null || !('text' in first)) return ''
  return typeof first.text === 'string' ? first.text : ''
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

function fakeLineage(): SessionLineageStore & { links: Map<string, SessionLinkRecord> } {
  const parents = new Map<string, string>()
  const links = new Map<string, SessionLinkRecord>()
  const lineage = new SessionLineageStore(Database.open(':memory:'))
  return Object.assign(lineage, {
    links,
    workParent: (workKey: string): WorkParentRecord | null => {
      const parent = parents.get(workKey)
      return parent !== undefined
        ? { workKey, project: 'demo', parentSessionId: parent, createdAt: '', updatedAt: '' }
        : null
    },
    recordWorkParent: (input: {
      workKey: string
      project: string
      parentSessionId: string
      now: string
    }): WorkParentRecord => {
      parents.set(input.workKey, input.parentSessionId)
      return {
        workKey: input.workKey,
        project: 'demo',
        parentSessionId: input.parentSessionId,
        createdAt: '',
        updatedAt: '',
      }
    },
    sessionLink: (childSessionId: string): SessionLinkRecord | null =>
      links.get(childSessionId) ?? null,
    sessionLinkForWork: (): SessionLinkRecord | null => null,
    recordSessionLink: (input: SessionLinkInput): SessionLinkRecord => {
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
        candidateSha256: '',
        provider: 'p',
        model: 'm',
        transcriptPath: input.transcriptPath ?? '',
        state: input.state,
        detail: '',
        createdAt: '',
        settledAt: '',
      }
      links.set(record.childSessionId, record)
      return record
    },
    settleSessionLink: (input: {
      childSessionId: string
      state: SessionLinkRecord['state']
      detail?: string
      transcriptPath?: string
      now: string
    }): void => {
      const current = links.get(input.childSessionId)
      if (current) links.set(input.childSessionId, { ...current, state: input.state })
    },
  })
}

function textEvent(text: string): AnyRecord {
  return { type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } }
}

function turnEnd(kind = 'completed'): AnyRecord {
  return { type: 'turn/end', data: { reason: { kind } } }
}

function promptEvent(prompt: string): AnyRecord {
  return { type: 'user/message', data: { content: [{ type: 'text', text: prompt }] } }
}

interface HostOptions {
  readonly liveParent?: string
  readonly parentResume?: 'ok' | 'fail' | 'owned'
  readonly activationResult?: (spec: AnyRecord, events: AnyRecord[]) => Promise<AnyRecord>
  readonly sendResult?: string
  readonly sendToolCalls?: number
  readonly withSubagents?: boolean
}

function host(options: HostOptions = {}) {
  const parents = new Map<string, AnyRecord>()
  const sessions = new Map<string, AnyRecord[]>()
  const listeners: Array<(session: unknown, event: unknown) => void> = []
  const starts: AnyRecord[] = []
  const sends: Array<AnyRecord> = []
  const creations: AnyRecord[] = []
  const created: string[] = []
  const resumed: AnyRecord[] = []
  const disposed: string[] = []
  let childSeq = 0
  if (options.liveParent !== undefined) {
    parents.set(options.liveParent, fakeAgent(options.liveParent))
    sessions.set(options.liveParent, [turnEnd()])
  }
  if (options.parentResume) sessions.set('session-biz', [turnEnd()])

  const emit = (childId: string, event: AnyRecord): void => {
    const list = sessions.get(childId) ?? []
    list.push(event)
    sessions.set(childId, list)
    for (const listener of listeners) listener(fakeAgent(childId), event)
  }

  const services: Record<string, unknown> = {
    agents: {
      get: (id: string) => parents.get(id),
      create: (spec: AnyRecord) =>
        asyncResult(() => {
          creations.push(spec)
          const id = String(spec['sessionId'])
          created.push(id)
          const agent = fakeAgent(id)
          parents.set(id, agent)
          return {
            agent,
            dispose: () =>
              asyncResult(() => {
                disposed.push(id)
              }),
          }
        }),
      resume: (spec: AnyRecord) =>
        asyncResult(() => {
          resumed.push(spec)
          if (options.parentResume === 'fail') throw new Error('resume failed')
          const agent = fakeAgent(String(spec['resumeSessionId']))
          parents.set(String(spec['resumeSessionId']), agent)
          if (!sessions.has(String(spec['resumeSessionId']))) {
            sessions.set(String(spec['resumeSessionId']), [turnEnd()])
          }
          return {
            agent,
            ...(options.parentResume === 'owned'
              ? { dispose: () => asyncResult(() => disposed.push(String(spec['resumeSessionId']))) }
              : {}),
          }
        }),
    },
    sessionQuery: {
      observeSession: (id: string) =>
        asyncResult(() => {
          if (!sessions.has(id)) throw new Error('missing session')
          return {
            header: { id },
            events: [...(sessions.get(id) ?? [])],
            dispose: () => asyncResult(() => undefined),
          }
        }),
    },
    permissionPresets: { set: () => undefined },
    ...(options.withSubagents === false
      ? {}
      : {
          subagents: {
            startActivation: (spec: AnyRecord) =>
              asyncResult(() => {
                starts.push(spec)
                const childId = String(spec['childId'])
                childSeq += 1
                const events: AnyRecord[] = [promptEvent(firstText(spec['prompt']))]
                sessions.set(childId, events)
                const resultPromise = options.activationResult
                  ? options.activationResult(spec, events)
                  : Promise.resolve({
                      output: [{ type: 'text', text: `child-${childSeq}` }],
                      stopReason: 'completed',
                    })
                void resultPromise.then((result) => {
                  const output = firstText(result.output)
                  emit(childId, textEvent(output))
                  emit(childId, turnEnd(result.stopReason === 'aborted' ? 'aborted' : 'completed'))
                })
                return {
                  childId,
                  name: 'agent-1',
                  messageId: `m-${childSeq}`,
                  result: resultPromise,
                  dispose: () =>
                    asyncResult(() => {
                      disposed.push(childId)
                    }),
                }
              }),
            sendMessage: (_parent: unknown, childId: string, content: AnyRecord[]) =>
              asyncResult(() => {
                sends.push({ childId, content })
                const text = content[0]?.['text']
                emit(childId, promptEvent(typeof text === 'string' ? text : ''))
                for (let index = 0; index < (options.sendToolCalls ?? 0); index += 1) {
                  emit(childId, { type: 'tool/call', data: { name: 'bash' } })
                }
                emit(childId, textEvent(options.sendResult ?? `followup-${sends.length}`))
                emit(childId, turnEnd())
                return 'message-1'
              }),
            interrupt: () => undefined,
          },
        }),
  }
  const ctx = {
    get: (name: string) => services[name],
    on: (event: string, listener: (session: unknown, payload: unknown) => void) => {
      if (event !== 'session/event') return () => undefined
      listeners.push(listener)
      return () => {
        const index = listeners.indexOf(listener)
        if (index >= 0) listeners.splice(index, 1)
      }
    },
  }
  return {
    ctx,
    services,
    starts,
    sends,
    creations,
    created,
    resumed,
    disposed,
    emit,
  }
}

let root = ''
let config: ReturnType<typeof resolveConfig>
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-native-runner-'))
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

function runner(fake: ReturnType<typeof host>, lineage = fakeLineage()): AgentRunner {
  return new AgentRunner({
    ctx: fake.ctx,
    agent: config.agent,
    config,
    lineage,
  })
}

function runRequest(overrides: Partial<AgentRunRequest> = {}): AgentRunRequest {
  return {
    role: AGENT_PRODUCT,
    cwd: root,
    prompt: '分析需求',
    permission: 'workspace-write',
    transcriptPath: join(root, 'sessions', 'analysis.jsonl'),
    source: 'dsh-session:session-biz:m-1',
    workKey: 'analysis:req-1:v1',
    attempt: 1,
    phase: 'analysis',
    reqId: 'req-1',
    ...overrides,
  }
}

function budgetRunner(fake: ReturnType<typeof host>, limit: number): AgentRunner {
  return new AgentRunner({
    ctx: fake.ctx,
    agent: { ...config.agent, maxToolCallsPerTurn: limit },
    config,
    lineage: fakeLineage(),
  })
}

describe('native Agent dispatch for library rebuild', () => {
  it.each([
    { sourceSession: 'session-board', createsParent: false },
    { sourceSession: 'unknown-session', createsParent: true },
  ])(
    'runs both batches with the parent for $sourceSession',
    async ({ sourceSession, createsParent }) => {
      const fake = host({
        liveParent: 'session-board',
        activationResult: () =>
          asyncResult(() => ({
            output: [{ type: 'text', text: '{"candidates":[]}' }],
            stopReason: 'completed',
          })),
      })
      const db = Database.open(':memory:')
      try {
        const service = new LibraryRebuildService({
          config,
          store: new LibraryRebuildStore(db),
          runner: runner(fake),
          collect: () => ({
            materials: Array.from({ length: 17 }, (_, index) => ({
              evidenceId: `EV-${index}`,
              kind: 'doc',
              ref: 'docs/orders.md',
              locator: `Line ${index + 1}`,
              digest: String(index),
              text: `Evidence ${index + 1}`,
              time: '',
            })),
            counts: { doc: 17, acceptance: 0, git: 0, source: 0, library: 0 },
            skipped: [],
          }),
        })
        const { runId } = await service.start({
          by: 'owner',
          source: `web-decision:${sourceSession}:library-rebuild`,
        })
        await service.whenIdle()

        const run = requireValue(service.status(runId))
        expect(JSON.parse(run.batchLogJson)).toMatchObject([
          { index: 1, status: 'ok' },
          { index: 2, status: 'ok' },
        ])
        expect(fake.created).toHaveLength(createsParent ? 1 : 0)
        const parentId = createsParent ? requireValue(fake.created[0]) : sourceSession
        expect(fake.starts.map((start) => start['parent'])).toMatchObject([
          { id: parentId },
          { id: parentId },
        ])
        expect(fake.starts[1]?.['childId']).not.toBe(fake.starts[0]?.['childId'])
      } finally {
        db.close()
      }
    },
  )
})

describe('AgentRunner tool-call budget', () => {
  it('fails a turn whose child exceeds the per-turn tool-call budget', async () => {
    const fake = host({
      liveParent: 'session-biz',
      activationResult: (_spec, events) =>
        asyncResult(() => {
          for (let index = 0; index < 3; index += 1) {
            events.push({ type: 'tool/call', data: { name: 'bash' } })
          }
          return { output: [{ type: 'text', text: 'done' }], stopReason: 'completed' }
        }),
    })
    const result = await budgetRunner(fake, 2).run(runRequest())
    expect(result.status).toBe('error')
    expect(result.reason).toBe('Agent 回合工具调用 3 次，超过上限 2 次；已取消')
    expect(result.toolCalls).toEqual(['bash', 'bash', 'bash'])
  })

  it('keeps a turn under the budget completed', async () => {
    const fake = host({
      liveParent: 'session-biz',
      activationResult: (_spec, events) =>
        asyncResult(() => {
          events.push({ type: 'tool/call', data: { name: 'bash' } })
          return { output: [{ type: 'text', text: 'done' }], stopReason: 'completed' }
        }),
    })
    const result = await budgetRunner(fake, 2).run(runRequest())
    expect(result.status).toBe('completed')
  })

  it('cancels an existing child turn as soon as the live budget is crossed', async () => {
    const fake = host({ liveParent: 'session-biz', sendToolCalls: 3 })
    const session = await budgetRunner(fake, 2).open({
      role: AGENT_DEV,
      cwd: root,
      permission: 'workspace-write',
      tools: 'default',
      sessionId: 'session-fl-dev-budget',
      source: 'dsh-session:session-biz:m-1',
      workKey: 'dev-session:session-fl-dev-budget',
      reqId: 'req-1',
    })
    await session.send({ prompt: '第一轮', transcriptPath: join(root, 'sessions', 'b1.jsonl') })
    const result = await session.send({
      prompt: '第二轮',
      transcriptPath: join(root, 'sessions', 'b2.jsonl'),
    })
    expect(result.status).toBe('error')
    expect(result.reason).toBe('Agent 回合工具调用 3 次，超过上限 2 次；已取消')
  })
})

describe('AgentRunner native delegation', () => {
  it('creates a caller-delivery child under the originating business agent', async () => {
    const fake = host({ liveParent: 'session-biz' })
    const result = await runner(fake).run(runRequest())
    expect(result.status).toBe('completed')
    expect(result.text).toBe('child-1')
    expect(fake.starts).toHaveLength(1)
    const spec = requireValue(fake.starts[0])
    expect(spec['parent']).toMatchObject({ id: 'session-biz' })
    expect(spec['provider']).toBe('spawn')
    expect(spec['delivery']).toBe('caller')
    expect(spec['agentPreset']).toBe('forgeloop-product')
    expect(spec['cwd']).toBe(root)
    expect(String(spec['childId'])).toMatch(/^session-fl-product-/)
    expect(firstText(spec['prompt'])).toContain('forgeloop-dispatch:')
    expect(readFileSync(join(root, 'sessions', 'analysis.jsonl'), 'utf8')).toContain('turn/end')
  })

  it('records the requirement version and attempt on the child lineage link', async () => {
    const lineage = fakeLineage()
    const fake = host({ liveParent: 'session-biz' })
    await runner(fake, lineage).run(
      runRequest({ requirementVersion: 1, attempt: 2, phase: 'analysis' }),
    )
    const childId = String(fake.starts[0]?.['childId'])
    expect(lineage.links.get(childId)).toMatchObject({
      reqId: 'req-1',
      requirementVersion: 1,
      attempt: 2,
      phase: 'analysis',
      state: 'completed',
    })
  })

  it('uses the standard preset and workspace for dev children', async () => {
    const fake = host({ liveParent: 'session-biz' })
    await runner(fake).run(
      runRequest({
        role: AGENT_DEV,
        phase: 'implement',
        prompt: '实现任务',
        tools: 'default',
        transcriptPath: join(root, 'sessions', 'dev.jsonl'),
      }),
    )
    expect(fake.starts[0]?.['agentPreset']).toBe('standard')
  })

  it('uses the verification and ops presets with their fixed tools', async () => {
    const verify = host({ liveParent: 'session-biz' })
    await runner(verify).run(
      runRequest({
        role: AGENT_VERIFY,
        phase: 'verify',
        prompt: '独立验证',
        allowTools: ['forgeloop_run_verification_check'],
        transcriptPath: join(root, 'sessions', 'verify.jsonl'),
      }),
    )
    expect(verify.starts[0]?.['agentPreset']).toBe('forgeloop-verify')
    const ops = host({ liveParent: 'session-biz' })
    await runner(ops).run(
      runRequest({
        role: AGENT_OPS,
        phase: 'ops-diagnosis',
        prompt: '运维诊断',
        allowTools: ['forgeloop_ops_artifact'],
        transcriptPath: join(root, 'sessions', 'ops.jsonl'),
      }),
    )
    expect(ops.starts[0]?.['agentPreset']).toBe('forgeloop-ops')
  })

  it('fails closed when the originating parent cannot be restored', async () => {
    const fake = host({ parentResume: 'fail' })
    await expect(runner(fake).run(runRequest())).rejects.toBeInstanceOf(ParentSessionError)
    expect(fake.starts).toHaveLength(0)
  })

  it('fails closed when the host has no native subagent capability', async () => {
    const fake = host({ liveParent: 'session-biz', withSubagents: false })
    await expect(runner(fake).run(runRequest())).rejects.toThrow('subagents.startActivation')
    expect(fake.starts).toHaveLength(0)
  })

  it('auto-creates one deterministic root parent for a no-origin work key and reuses it', async () => {
    const fake = host()
    const lineage = fakeLineage()
    const r = runner(fake, lineage)
    const request = runRequest({
      source: undefined,
      workKey: 'ops-event:ops-1',
      phase: 'ops-diagnosis',
      role: AGENT_OPS,
      transcriptPath: join(root, 'sessions', 'ops1.jsonl'),
    })
    await r.run(request)
    expect(fake.creations).toHaveLength(1)
    const parentId = String(fake.creations[0]?.['sessionId'])
    expect(fake.starts[0]?.['parent']).toMatchObject({ id: parentId })
    await r.run({ ...request, attempt: 2, transcriptPath: join(root, 'sessions', 'ops2.jsonl') })
    expect(fake.creations).toHaveLength(1)
    expect(fake.starts).toHaveLength(2)
  })

  it('does not create a root parent without either a source or a work key', async () => {
    const fake = host()
    await expect(
      runner(fake).run(runRequest({ source: undefined, workKey: undefined, reqId: undefined })),
    ).rejects.toMatchObject({ code: 'parent_missing' })
    expect(fake.creations).toHaveLength(0)
    expect(fake.starts).toHaveLength(0)
  })

  it('reuses the same child identity across turns and sends follow-ups to it', async () => {
    const fake = host({ liveParent: 'session-biz' })
    const r = runner(fake)
    const session = await r.open({
      role: AGENT_DEV,
      cwd: root,
      permission: 'workspace-write',
      tools: 'default',
      sessionId: 'session-fl-dev-fixed',
      source: 'dsh-session:session-biz:m-1',
      workKey: 'dev-session:session-fl-dev-fixed',
      reqId: 'req-1',
    })
    const first = await session.send({
      prompt: '第一轮',
      transcriptPath: join(root, 'sessions', 't1.jsonl'),
    })
    const second = await session.send({
      prompt: '第二轮',
      transcriptPath: join(root, 'sessions', 't2.jsonl'),
    })
    expect(first.sessionId).toBe('session-fl-dev-fixed')
    expect(second.sessionId).toBe('session-fl-dev-fixed')
    expect(fake.starts).toHaveLength(1)
    expect(fake.starts[0]?.['childId']).toBe('session-fl-dev-fixed')
    expect(fake.sends).toHaveLength(1)
    expect(fake.sends[0]?.['childId']).toBe('session-fl-dev-fixed')
    expect(second.text).toBe('followup-1')
    await session.close()
    expect(
      (await session.send({ prompt: '第三轮', transcriptPath: join(root, 't3.jsonl') })).status,
    ).toBe('error')
  })

  it('reuses a completed dispatch instead of creating a duplicate on recovery', async () => {
    const fake = host({ liveParent: 'session-biz' })
    const lineage = fakeLineage()
    const r = runner(fake, lineage)
    const request = runRequest()
    await r.run(request)
    const first = requireValue(fake.starts[0])
    await r.run({ ...request, transcriptPath: join(root, 'sessions', 'recovered.jsonl') })
    expect(fake.starts).toHaveLength(1)
    expect(fake.starts[0]?.['childId']).toBe(first['childId'])
    expect(lineage.sessionLink(String(first['childId']))?.state).toBe('completed')
  })

  it('reuses a completed dispatch from the persisted session after a restart', async () => {
    const fake = host({ liveParent: 'session-biz' })
    const r = runner(fake, fakeLineage())
    const request = runRequest()
    const first = await r.run(request)
    expect(first.status).toBe('completed')
    const childId = String(fake.starts[0]?.['childId'])
    const promptText = firstText(fake.starts[0]?.['prompt'])
    fake.services['sessionQuery'] = {
      observeSession: (id: string) =>
        asyncResult(() => ({
          header: { id },
          events: [],
          dispose: () => asyncResult(() => undefined),
        })),
    }
    const home = mkdtempSync(join(tmpdir(), 'forgeloop-cold-home-'))
    const dir = join(home, 'sessions', '--cold--', childId)
    mkdirSync(dir, { recursive: true })
    const lines = [
      { type: 'user/message', data: { content: [{ type: 'text', text: promptText }] } },
      {
        type: 'assistant/message',
        data: { message: { content: [{ type: 'text', text: 'cold-reuse' }] } },
      },
      { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    ]
    writeFileSync(
      join(dir, 'session.v4.jsonl.zstd'),
      zstdCompressSync(Buffer.from(lines.map((line) => JSON.stringify(line)).join('\n'))),
    )
    const previousHome = process.env['DSH_HOME']
    process.env['DSH_HOME'] = home
    try {
      const second = await r.run({
        ...request,
        transcriptPath: join(root, 'sessions', 'cold.jsonl'),
      })
      expect(fake.starts).toHaveLength(1)
      expect(second.status).toBe('completed')
      expect(second.text).toBe('cold-reuse')
    } finally {
      if (previousHome === undefined) delete process.env['DSH_HOME']
      else process.env['DSH_HOME'] = previousHome
    }
  })

  it('marks an unclosed dispatch pending instead of replaying it', async () => {
    const fake = host({
      liveParent: 'session-biz',
      activationResult: () => new Promise(() => undefined),
    })
    const lineage = fakeLineage()
    await expect(runner(fake, lineage).run(runRequest({ timeoutMs: 20 }))).resolves.toMatchObject({
      status: 'timeout',
    })
    expect(fake.disposed.length).toBeGreaterThan(0)
  })

  it('cancels a child when the caller aborts', async () => {
    const fake = host({
      liveParent: 'session-biz',
      activationResult: () => new Promise(() => undefined),
    })
    const controller = new AbortController()
    const pending = runner(fake).run(runRequest({ signal: controller.signal, timeoutMs: 30_000 }))
    controller.abort()
    await expect(pending).resolves.toMatchObject({ status: 'aborted' })
    expect(fake.disposed.length).toBeGreaterThan(0)
  })

  it('releases a parent it resumed itself', async () => {
    const fake = host({ parentResume: 'owned' })
    await runner(fake).run(runRequest())
    expect(fake.resumed).toHaveLength(1)
    expect(fake.disposed).toContain('session-biz')
  })
})
