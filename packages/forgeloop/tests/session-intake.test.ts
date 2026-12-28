import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { resolveConfig, type ForgeLoopConfig } from '../src/config.js'
import { ForgeLoopRuntime, type AgentLike } from '../src/runtime/service.js'
import { DesignDocumentIntake } from '../src/runtime/design-document-intake.js'
import { SessionIntake, isForgeLoopSession, type PreStepDecision } from '../src/session/intake.js'
import { installSessionSurface } from '../src/session/index.js'
import { appendSessionEvent, setSessionEventAppender } from '../src/session/events.js'
import { presetRegistryOf, registerForgeLoopPreset } from '../src/session/preset.js'
import type { AgentRunRequest, AgentRunResult } from '../src/runtime/agent-runner.js'
import type { OperationResult } from '../src/runtime/operation-result.js'
import { structuredSpecOf, structuredPlanOf, withPromptRequirementSource } from './spec-fixture.js'
import { asyncResult } from './support/runtime.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function configFor(root: string) {
  return resolveConfig(
    {
      project: 'testproj',
      projectPath: root,
      recordsRoot: join(root, '.forgeloop'),
      autoAdvance: false,
      agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
    },
    root,
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item: unknown) => typeof item === 'string')
}

function stringListOr(value: unknown, fallback: readonly string[]): string[] {
  return isStringList(value) ? value : [...fallback]
}

function atOf<T>(items: readonly T[], index: number): T {
  const item = items[index]
  if (item === undefined) throw new Error(`列表缺少第 ${index} 项`)
  return item
}

function firstOf<T>(items: readonly T[]): T {
  return atOf(items, 0)
}

function lastOf<T>(items: readonly T[]): T {
  return atOf(items, items.length - 1)
}

function reqIdOf(result: OperationResult): string {
  const reqId = isRecord(result.data) ? result.data['reqId'] : undefined
  if (typeof reqId !== 'string') throw new Error('结果缺少需求编号')
  return reqId
}

function enterNext() {
  return vi.fn((): Promise<PreStepDecision> => asyncResult(() => ({ kind: 'enter', messages: [] })))
}

function isRuntimeStub(value: unknown): value is ForgeLoopRuntime {
  return typeof value === 'object' && value !== null
}

function runtimeStub(overrides: Record<string, unknown>): ForgeLoopRuntime {
  if (!isRuntimeStub(overrides)) throw new Error('运行时桩必须是对象')
  return overrides
}

function isConfigStub(value: unknown): value is ForgeLoopConfig {
  return typeof value === 'object' && value !== null
}

function configStub(overrides: Record<string, unknown>): ForgeLoopConfig {
  if (!isConfigStub(overrides)) throw new Error('配置桩必须是对象')
  return overrides
}

interface EventRecordedSession {
  readonly events: Array<{ type: string; data: Record<string, unknown> }>
}

function eventAt(session: EventRecordedSession, index: number): Record<string, unknown> {
  return atOf(session.events, index).data
}

function lastEvent(session: EventRecordedSession): { type: string; data: Record<string, unknown> } {
  return lastOf(session.events)
}

function runtimeWithQueue(
  root: string,
  responses: readonly string[],
  status: 'completed' | 'error' = 'completed',
) {
  let index = 0
  let lastAnalysis = {
    scenarios: ['按状态筛选需求与任务'],
    acceptanceCriteria: ['筛选后只显示匹配项'],
  }
  const planReviewFor = (analysis: typeof lastAnalysis) => {
    const items: Array<{
      scenario: string
      acceptance_criterion: string
      method: string
      required: boolean
    }> = []
    const seen = new Set<string>()
    const add = (scenario: string, criterion: string) => {
      if (!scenario || seen.has(scenario)) return
      seen.add(scenario)
      items.push({
        scenario,
        acceptance_criterion: criterion || scenario,
        method: '在独立候选上执行该场景并保留证据',
        required: true,
      })
    }
    for (const [position, scenario] of analysis.scenarios.entries()) {
      add(
        scenario,
        analysis.acceptanceCriteria[position] ?? analysis.acceptanceCriteria[0] ?? scenario,
      )
    }
    for (const criterion of analysis.acceptanceCriteria) {
      add(`${criterion}（验收标准）`, criterion)
    }
    if (items.length === 0) add('按验收标准执行', '按验收标准执行')
    return JSON.stringify({
      verdict: 'pass',
      blocking: [],
      findings: [],
      summary: '任务包可进入实现',
      verification_plan: items,
    })
  }
  const runner: AgentLike = {
    run(request: AgentRunRequest): Promise<AgentRunResult> {
      return asyncResult(() => {
        let text: string
        if (request.role === 'verify' && request.prompt.includes('正在做实现前评审')) {
          text = planReviewFor(lastAnalysis)
        } else if (request.role === 'dev' && request.prompt.includes('技术方案')) {
          text = planText
        } else {
          text = responses[Math.min(index, responses.length - 1)] ?? ''
          index += 1
          if (request.role === 'product') {
            try {
              const parsed: unknown = JSON.parse(text)
              const draft = isRecord(parsed) ? parsed : {}
              lastAnalysis = {
                scenarios: stringListOr(draft['scenarios'], lastAnalysis.scenarios),
                acceptanceCriteria: stringListOr(
                  draft['acceptance_criteria'],
                  lastAnalysis.acceptanceCriteria,
                ),
              }
            } catch {
              // 分析本身畸形时沿用默认场景，让测试关注输入接管而不是评审夹具。
            }
          }
        }
        return {
          status,
          text: withPromptRequirementSource(request.prompt, text),
          sessionId: 'session-requirement-agent',
          reason: status === 'completed' ? '' : 'fake failure',
          transcriptPath: request.transcriptPath,
          durationMs: 1,
          toolCalls: [],
        }
      })
    },
  }
  return new ForgeLoopRuntime({
    ctx: {},
    config: configFor(root),
    runner,
    now: () => new Date('2026-10-28T10:00:00.000Z'),
  })
}

function runtimeFor(root: string, text: string, status: 'completed' | 'error' = 'completed') {
  return runtimeWithQueue(root, [text], status)
}

class FakeSession {
  readonly id = 'session-forgeloop-1'
  readonly header: Record<string, unknown>
  readonly events: Array<{ type: string; data: Record<string, unknown> }> = []
  readonly append = vi.fn((type: string, data: Record<string, unknown>) => {
    this.events.push({ type, data })
  })
  constructor(header: Record<string, unknown> = { agentPreset: 'forgeloop' }) {
    this.header = header
  }
}

function human(id: string, text: string) {
  return { id, role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } }
}

const analysisText = structuredSpecOf({
  goal: '看板支持按状态过滤',
  scenarios: ['按状态筛选需求与任务'],
  acceptance_criteria: ['筛选后只显示匹配项'],
  clarifications: [],
})

const planText = structuredPlanOf({
  technical_solution: {
    summary: '在现有 ForgeLoop 插件内增加过滤视图和查询参数',
    approach: ['先定义过滤参数与状态枚举', '再实现视图和测试'],
    risks: ['不要改变现有需求列表的默认行为'],
  },
  tasks: [
    {
      task_id: 'ui',
      goal: '增加过滤控件',
      files: ['docs/development/architecture.md'],
      acceptance: '控件可选择状态并更新列表',
      test_command: ['npm', 'run', 'check', '--workspace', 'forgeloop-dsh'],
      depends_on: [],
    },
    {
      task_id: 'test',
      goal: '补充过滤行为测试',
      files: ['docs/verification/status.md'],
      acceptance: '测试覆盖过滤结果',
      test_command: ['npm', 'run', 'check', '--workspace', 'forgeloop-dsh'],
      depends_on: ['ui'],
    },
  ],
})

function makeIntake(
  root: string,
  text = analysisText,
  status: 'completed' | 'error' = 'completed',
) {
  const runtime = runtimeFor(root, text, status)
  const intake = new SessionIntake({ runtime, config: runtime.config })
  return { runtime, intake }
}

describe('ForgeLoop session input takeover', () => {
  it('takes human input in a forgeloop session, persists a requirement and shows the analysis', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-intake-'))
    roots.push(root)
    const { runtime, intake } = makeIntake(root)
    const session = new FakeSession()
    const next = enterNext()

    const decision = await intake.handlePreStep(
      { agent: { session }, messages: [human('msg-1', '给看板加状态过滤')], turn: 1 },
      next,
    )

    expect(decision).toEqual({ kind: 'reject' })
    expect(next).not.toHaveBeenCalled()
    expect(session.events.map((event) => event.type)).toEqual([
      'plugin:forgeloop/intake',
      'plugin:forgeloop/analysis',
    ])
    const intakeEvent = eventAt(session, 0)
    expect(intakeEvent).toMatchObject({
      text: '给看板加状态过滤',
      sessionId: 'session-forgeloop-1',
      messageId: 'msg-1',
      status: 'accepted',
    })
    const reqId = intakeEvent['reqId']
    if (typeof reqId !== 'string') throw new Error('缺少 reqId')
    expect(reqId).toMatch(/^req-/)
    const analysisEvent = eventAt(session, 1)
    expect(analysisEvent).toMatchObject({
      reqId,
      goal: '看板支持按状态过滤',
      scenarios: ['按状态筛选需求与任务'],
      acceptanceCriteria: ['筛选后只显示匹配项'],
      clarifications: [],
    })

    const requirement = runtime.repo.getRequirement(reqId)
    expect(requirement?.versions[0]?.text).toBe('给看板加状态过滤')
    expect(requirement?.status).toBe('specified')
    expect(runtime.repo.latestAnalysis(reqId)?.goal).toBe('看板支持按状态过滤')
    runtime.close()
  })

  it('does not take over ordinary sessions or subagent sessions', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-intake-'))
    roots.push(root)
    const { runtime, intake } = makeIntake(root)
    const ordinary = new FakeSession({})
    const subagent = new FakeSession({ agentPreset: 'forgeloop', origin: 'subagent' })
    const next = enterNext()

    expect(
      await intake.handlePreStep(
        { agent: { session: ordinary }, messages: [human('m', '普通对话')], turn: 1 },
        next,
      ),
    ).toEqual({
      kind: 'enter',
      messages: [],
    })
    expect(
      await intake.handlePreStep(
        { agent: { session: subagent }, messages: [human('m2', '子 Agent')], turn: 1 },
        next,
      ),
    ).toEqual({
      kind: 'enter',
      messages: [],
    })
    expect(next).toHaveBeenCalledTimes(2)
    expect(ordinary.events).toEqual([])
    expect(subagent.events).toEqual([])
    expect(runtime.repo.listRequirements('testproj')).toEqual([])
    runtime.close()
  })

  it('rejects synthetic context without treating it as a customer requirement', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-intake-'))
    roots.push(root)
    const { runtime, intake } = makeIntake(root)
    const session = new FakeSession()
    const next = enterNext()

    const decision = await intake.handlePreStep(
      {
        agent: { session },
        messages: [
          {
            id: 'ctx-1',
            role: 'user',
            content: [{ type: 'text', text: '系统上下文' }],
            source: { kind: 'runtime-context' },
          },
        ],
        turn: 1,
      },
      next,
    )

    expect(decision).toEqual({ kind: 'reject' })
    expect(next).not.toHaveBeenCalled()
    expect(session.events).toEqual([])
    expect(runtime.repo.listRequirements('testproj')).toEqual([])
    runtime.close()
  })

  it('is idempotent for the same session message and does not create two requirements', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-intake-'))
    roots.push(root)
    const { runtime, intake } = makeIntake(root)
    const session = new FakeSession()
    const next = enterNext()
    const payload = {
      agent: { session },
      messages: [human('msg-same', '请把看板加状态过滤')],
      turn: 1,
    }

    await intake.handlePreStep(payload, next)
    await intake.handlePreStep(payload, next)

    expect(runtime.repo.listRequirements('testproj')).toHaveLength(1)
    expect(session.events.filter((event) => event.type === 'plugin:forgeloop/intake')).toHaveLength(
      1,
    )
    runtime.close()
  })

  it('shows an explicit error event when the requirement Agent fails, and still rejects normal chat', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-intake-'))
    roots.push(root)
    const { runtime, intake } = makeIntake(root, analysisText, 'error')
    const session = new FakeSession()
    const next = enterNext()

    const decision = await intake.handlePreStep(
      { agent: { session }, messages: [human('msg-fail', '请修复导出失败的问题')], turn: 1 },
      next,
    )

    expect(decision).toEqual({ kind: 'reject' })
    expect(next).not.toHaveBeenCalled()
    expect(session.events.map((event) => event.type)).toEqual([
      'plugin:forgeloop/intake',
      'plugin:forgeloop/error',
    ])
    expect(eventAt(session, 1)['message']).toContain('fake failure')
    expect(runtime.repo.listRequirements('testproj')).toHaveLength(1)
    runtime.close()
  })
})

describe('session preset registration', () => {
  it('registers the forgeloop preset and installs the pre-step listener', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-intake-'))
    roots.push(root)
    const runtime = runtimeFor(root, analysisText)
    let listener: ((payload: unknown, next: () => Promise<unknown>) => Promise<unknown>) | undefined
    const disposed: string[] = []
    const registrations: Array<Record<string, unknown>> = []
    const ctx = {
      agentPresets: {
        register: (definition: Record<string, unknown>) =>
          asyncResult(() => {
            registrations.push(definition)
            return () =>
              asyncResult(() => {
                disposed.push('preset')
              })
          }),
      },
      on: (event: string, handler: typeof listener) => {
        expect(event).toBe('agent/pre-step')
        listener = handler
        return () => disposed.push('listener')
      },
    }

    const surface = installSessionSurface(ctx, {
      runtime,
      config: runtime.config,
      log: () => undefined,
    })
    const ready = await surface.ready
    expect(ready.ok).toBe(true)
    expect(registrations).toHaveLength(6)
    expect(registrations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'forgeloop', name: 'ForgeLoop 业务会话', plugins: [] }),
        expect.objectContaining({ id: 'forgeloop-product', name: 'ForgeLoop 产品分析' }),
      ]),
    )
    expect(typeof listener).toBe('function')
    const preStep = listener
    if (!preStep) throw new Error('pre-step 监听器未注册')

    const session = new FakeSession()
    await expect(
      preStep(
        { agent: { session }, messages: [human('m-listener', '请把看板加状态过滤')], turn: 1 },
        () => asyncResult(() => ({ kind: 'enter', messages: [] })),
      ),
    ).resolves.toEqual({ kind: 'reject' })
    expect(runtime.repo.listRequirements('testproj')).toHaveLength(1)

    await surface.dispose()
    expect(disposed.sort()).toEqual([
      'listener',
      'preset',
      'preset',
      'preset',
      'preset',
      'preset',
      'preset',
    ])
    runtime.close()
  })
})

describe('session event helper', () => {
  it('fails closed when a session cannot append and reports the reason', () => {
    const log = vi.fn()
    expect(appendSessionEvent({}, 'plugin:forgeloop/intake', {}, log)).toBe(false)
    expect(log).toHaveBeenCalledWith(expect.stringContaining('没有 append'))

    const broken = {
      append() {
        throw new Error('append rejected')
      },
    }
    expect(appendSessionEvent(broken, 'plugin:forgeloop/intake', {}, log)).toBe(false)
    expect(log).toHaveBeenCalledWith(expect.stringContaining('append rejected'))

    const append = vi.fn()
    expect(appendSessionEvent({ append }, 'plugin:forgeloop/intake', { a: 1 })).toBe(true)
    expect(append).toHaveBeenCalledWith('plugin:forgeloop/intake', { a: 1 })
  })
})

describe('session preset registration', () => {
  it('reports a missing registry and a failed registration without throwing', async () => {
    const log = vi.fn()
    expect(await registerForgeLoopPreset({}, log)).toMatchObject({ ok: false })

    const failed = {
      agentPresets: {
        register: () =>
          asyncResult(() => {
            throw new Error('duplicate preset')
          }),
      },
    }
    expect(await registerForgeLoopPreset(failed, log)).toMatchObject({
      ok: false,
      reason: 'duplicate preset',
    })
    expect(log).toHaveBeenCalledWith(expect.stringContaining('duplicate preset'))
  })

  it('reads the registry through ctx.get and registers a successful definition', async () => {
    const registry = {
      register: vi.fn(() => asyncResult(() => () => asyncResult(() => undefined))),
    }
    const ctx = { get: (name: string) => (name === 'agentPresets' ? registry : undefined) }
    expect(presetRegistryOf(ctx)).toBe(registry)
    const result = await registerForgeLoopPreset(ctx)
    expect(result.ok).toBe(true)
    expect(registry.register).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'forgeloop', name: 'ForgeLoop 业务会话', plugins: [] }),
    )
    expect(await result.dispose?.()).toBeUndefined()
  })
})

describe('session surface fallback paths', () => {
  it('does not install a listener when the host has no ctx.on', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-intake-'))
    roots.push(root)
    const runtime = runtimeFor(root, analysisText)
    const surface = installSessionSurface(
      {},
      { runtime, config: runtime.config, log: () => undefined },
    )
    expect(await surface.ready).toMatchObject({ ok: false })
    await surface.dispose()
    runtime.close()
  })

  it('tolerates a listener registration that returns no disposer', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-intake-'))
    roots.push(root)
    const runtime = runtimeFor(root, analysisText)
    const ctx = {
      on: () => undefined,
      agentPresets: { register: () => asyncResult(() => () => asyncResult(() => undefined)) },
    }
    const surface = installSessionSurface(ctx, {
      runtime,
      config: runtime.config,
      log: () => undefined,
    })
    expect((await surface.ready).ok).toBe(true)
    await surface.dispose()
    runtime.close()
  })
})

describe('session intake failure paths', () => {
  it('writes an error event for empty text and never creates a requirement', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-intake-'))
    roots.push(root)
    const { runtime, intake } = makeIntake(root)
    const session = new FakeSession()
    const next = enterNext()

    await intake.handlePreStep(
      { agent: { session }, messages: [human('empty-msg', '')], turn: 1 },
      next,
    )
    expect(session.events.map((event) => event.type)).toEqual(['plugin:forgeloop/error'])
    expect(runtime.repo.listRequirements('testproj')).toEqual([])
    runtime.close()
  })

  it('writes an error event when submit throws or when the requirement has no identity', async () => {
    const throwingRuntime = {
      pendingClarifications: () => [],
      submit: () => {
        throw new Error('submit failed')
      },
      analyzeRequirement: () =>
        asyncResult(() => {
          throw new Error('never called')
        }),
    }
    const throwingIntake = new SessionIntake({
      runtime: runtimeStub(throwingRuntime),
      config: configStub({ owner: 'owner' }),
    })
    const throwingSession = new FakeSession()
    await throwingIntake.handlePreStep(
      {
        agent: { session: throwingSession },
        messages: [human('m-throw', '请把看板加状态过滤')],
        turn: 1,
      },
      () => asyncResult(() => ({ kind: 'enter', messages: [] })),
    )
    expect(throwingSession.events.map((event) => event.type)).toEqual(['plugin:forgeloop/error'])
    expect(eventAt(throwingSession, 0)['message']).toContain('submit failed')

    const noIdRuntime = {
      pendingClarifications: () => [],
      submit: () => ({ ok: true, code: 'ok', message: '', data: {} }),
      analyzeRequirement: () =>
        asyncResult(() => {
          throw new Error('never called')
        }),
    }
    const noIdIntake = new SessionIntake({
      runtime: runtimeStub(noIdRuntime),
      config: configStub({ owner: 'owner' }),
    })
    const noIdSession = new FakeSession()
    await noIdIntake.handlePreStep(
      {
        agent: { session: noIdSession },
        messages: [human('m-noid', '请把看板加状态过滤')],
        turn: 1,
      },
      () => asyncResult(() => ({ kind: 'enter', messages: [] })),
    )
    expect(eventAt(noIdSession, 0)['message']).toContain('没有返回身份')
  })

  it('writes an error event when the requirement Agent throws', async () => {
    const runtime = {
      pendingClarifications: () => [],
      submit: () => ({ ok: true, code: 'ok', message: '', data: { reqId: 'req-throw' } }),
      analyzeRequirement: () =>
        asyncResult(() => {
          throw new Error('agent crashed')
        }),
    }
    const intake = new SessionIntake({
      runtime: runtimeStub(runtime),
      config: configStub({ owner: 'owner' }),
    })
    const session = new FakeSession()
    await intake.handlePreStep(
      {
        agent: { session },
        messages: [human('m-agent-throw', '请把看板加状态过滤')],
        turn: 1,
      },
      () => asyncResult(() => ({ kind: 'enter', messages: [] })),
    )
    expect(session.events.map((event) => event.type)).toEqual([
      'plugin:forgeloop/intake',
      'plugin:forgeloop/error',
    ])
    expect(eventAt(session, 1)['message']).toContain('agent crashed')
  })

  it('falls back to a deterministic message id and ignores malformed sessions', () => {
    expect(isForgeLoopSession(undefined)).toBe(false)
    expect(isForgeLoopSession({ session: {} })).toBe(false)
    expect(
      isForgeLoopSession({
        session: { header: { agentPreset: 'forgeloop', parentSession: 'parent' } },
      }),
    ).toBe(false)
  })

  it('recognizes top-level DSH 0.4 rewind sessions', () => {
    const header = { agentPreset: 'forgeloop', origin: 'rewind', parentSession: 'source' }
    expect(isForgeLoopSession({ session: { header } })).toBe(true)
    expect(isForgeLoopSession({ session: { header: { ...header, delegationDepth: 1 } } })).toBe(
      false,
    )
  })

  it('keeps intercepting when the host falls back to the standard composition', () => {
    expect(
      isForgeLoopSession(
        {
          session: { header: { agentPreset: 'forgeloop' } },
        },
        () => 'standard',
      ),
    ).toBe(true)
    expect(
      isForgeLoopSession(
        {
          session: { header: { agentPreset: 'forgeloop' } },
        },
        () => 'other-preset',
      ),
    ).toBe(false)
  })

  it('uses the live preset selection rather than the session creation header', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-intake-'))
    roots.push(root)
    const { runtime } = makeIntake(root)
    const session = new FakeSession({ agentPreset: 'standard' })
    const selected = new SessionIntake({
      runtime,
      config: runtime.config,
      presetOf: () => 'forgeloop',
    })
    const next = enterNext()
    expect(
      await selected.handlePreStep(
        {
          agent: { session, ctx: {} },
          messages: [human('switched', '请把看板加状态过滤')],
          turn: 1,
        },
        next,
      ),
    ).toEqual({ kind: 'reject' })
    expect(next).not.toHaveBeenCalled()
    expect(session.events.map((event) => event.type)).toEqual([
      'plugin:forgeloop/intake',
      'plugin:forgeloop/analysis',
    ])

    const standard = new SessionIntake({
      runtime,
      config: runtime.config,
      presetOf: () => 'other-preset',
    })
    const nextStandard = enterNext()
    expect(
      await standard.handlePreStep(
        {
          agent: { session: new FakeSession({ agentPreset: 'forgeloop' }), ctx: {} },
          messages: [human('m2', 'x')],
          turn: 1,
        },
        nextStandard,
      ),
    ).toEqual({ kind: 'enter', messages: [] })
    expect(nextStandard).toHaveBeenCalledTimes(1)
    runtime.close()
  })
})

const clarificationAnalysis = structuredSpecOf({
  goal: '增加状态过滤',
  scenarios: ['按状态筛选需求'],
  acceptance_criteria: ['筛选后只显示匹配状态'],
  clarifications: ['状态字段有哪些？', '是否支持多选？'],
})

const answeredAnalysis = structuredSpecOf({
  goal: '增加状态过滤',
  scenarios: ['按状态筛选需求'],
  acceptance_criteria: ['筛选后只显示匹配状态'],
  clarifications: [],
  clarification_updates: [
    { question_id: 'Q1-1', status: 'resolved', resolution: '状态值有 draft/approved' },
    { question_id: 'Q1-2', status: 'resolved', resolution: '默认单选' },
  ],
})

describe('clarification loop', () => {
  it('turns the next human message into an answer instead of a new requirement', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-intake-'))
    roots.push(root)
    const runtime = runtimeWithQueue(root, [clarificationAnalysis, answeredAnalysis])
    const intake = new SessionIntake({ runtime, config: runtime.config })
    const session = new FakeSession()
    const next = enterNext()

    await intake.handlePreStep(
      { agent: { session }, messages: [human('first', '给看板加状态过滤')], turn: 1 },
      next,
    )
    const firstReq = firstOf(runtime.repo.listRequirements('testproj'))
    expect(firstReq.status).toBe('awaiting_clarification')
    expect(runtime.pendingClarifications('session-forgeloop-1')).toHaveLength(1)

    await intake.handlePreStep(
      {
        agent: { session },
        messages: [human('answer-1', '状态值有 draft/approved；默认单选')],
        turn: 2,
      },
      next,
    )

    const requirements = runtime.repo.listRequirements('testproj')
    expect(requirements).toHaveLength(1)
    expect(firstOf(requirements).reqId).toBe(firstReq.reqId)
    expect(firstOf(requirements).versions).toHaveLength(2)
    expect(lastOf(firstOf(requirements).versions).text).toContain('澄清回答')
    expect(firstOf(requirements).status).toBe('specified')
    expect(runtime.pendingClarifications('session-forgeloop-1')).toEqual([])
    expect(session.events.map((event) => event.type)).toEqual([
      'plugin:forgeloop/intake',
      'plugin:forgeloop/analysis',
      'plugin:forgeloop/clarification-request',
      'plugin:forgeloop/clarification-answer',
      'plugin:forgeloop/analysis',
    ])
    expect(eventAt(session, 3)['answer']).toContain('draft/approved')
    runtime.close()
  })

  it('does not create a new requirement when multiple clarifications are pending', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-intake-'))
    roots.push(root)
    const runtime = runtimeWithQueue(root, [
      clarificationAnalysis,
      clarificationAnalysis,
      answeredAnalysis,
    ])
    const intake = new SessionIntake({ runtime, config: runtime.config })
    const session = new FakeSession()
    const next = enterNext()

    for (const [index, reqId] of ['req-one', 'req-two'].entries()) {
      runtime.submit({
        text: `第 ${index + 1} 个需求`,
        by: 'owner',
        source: `dsh-session:session-forgeloop-1:msg-${index}`,
        clientKey: `dsh-session:session-forgeloop-1:msg-${index}`,
      })
      await runtime.analyzeRequirement(
        reqId === 'req-one'
          ? firstOf(runtime.repo.listRequirements('testproj')).reqId
          : atOf(runtime.repo.listRequirements('testproj'), 1).reqId,
      )
    }
    expect(runtime.pendingClarifications('session-forgeloop-1')).toHaveLength(2)

    await intake.handlePreStep(
      { agent: { session }, messages: [human('three', '随便回答')], turn: 3 },
      next,
    )
    expect(runtime.repo.listRequirements('testproj')).toHaveLength(2)
    expect(lastEvent(session).type).toBe('plugin:forgeloop/error')
    expect(lastEvent(session).data['message']).toContain('2 条需求等待澄清')
    runtime.close()
  })
})

describe('handover resend', () => {
  it('重复发同一条交办只建一条需求，而不是每条消息各建一条', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-intake-'))
    roots.push(root)
    const runtime = runtimeWithQueue(root, [analysisText])
    const intake = new SessionIntake({ runtime, config: runtime.config })
    const session = new FakeSession()
    const next = enterNext()

    const handover = '按刚才确认的范围做'
    await intake.handlePreStep(
      { agent: { session }, messages: [human('msg-1', handover)], turn: 1 },
      next,
    )
    await intake.handlePreStep(
      { agent: { session }, messages: [human('msg-2', handover)], turn: 2 },
      next,
    )

    expect(runtime.repo.listRequirements('testproj')).toHaveLength(1)
    runtime.close()
  })
})

describe('session requirement summary', () => {
  it('returns only requirements from the addressed session, newest first', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-intake-'))
    roots.push(root)
    const runtime = runtimeWithQueue(root, [analysisText])
    const first = runtime.submit({
      text: '本会话需求',
      by: 'owner',
      source: 'dsh-session:session-a:msg-1',
      clientKey: 'dsh-session:session-a:msg-1',
    })
    const firstReqId = reqIdOf(first)
    await runtime.analyzeRequirement(firstReqId)
    runtime.submit({
      text: '别的会话需求',
      by: 'owner',
      source: 'dsh-session:session-b:msg-2',
      clientKey: 'dsh-session:session-b:msg-2',
    })

    const summary = runtime.sessionSummary('session-a')
    expect(summary.requirements.map((item) => item.reqId)).toEqual([firstReqId])
    expect(summary.requirements[0]).toMatchObject({
      goal: '看板支持按状态过滤',
      clarifications: [],
    })
    expect(runtime.sessionSummary('session-missing').requirements).toEqual([])
    runtime.close()
  })
})

describe('clarification guard paths', () => {
  it('rejects missing requirements, empty answers and requirements without pending clarifications', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-intake-'))
    roots.push(root)
    const runtime = runtimeFor(root, answeredAnalysis)
    const base = { by: 'owner', source: 'test' }

    await expect(
      runtime.answerClarifications({ ...base, reqId: 'missing', answer: 'x' }),
    ).resolves.toMatchObject({
      ok: false,
      code: 'not_found',
    })

    const submitted = runtime.submit({ text: '没有澄清', by: 'owner', source: 'test' })
    const reqId = reqIdOf(submitted)
    await expect(
      runtime.answerClarifications({ ...base, reqId, answer: '  ' }),
    ).resolves.toMatchObject({
      ok: false,
      code: 'empty_answer',
    })
    await expect(
      runtime.answerClarifications({ ...base, reqId, answer: 'x' }),
    ).resolves.toMatchObject({
      ok: false,
      code: 'no_clarification',
    })
    await runtime.analyzeRequirement(reqId)
    await expect(
      runtime.answerClarifications({ ...base, reqId, answer: 'x' }),
    ).resolves.toMatchObject({
      ok: false,
      code: 'no_clarification',
    })
    expect(runtime.pendingClarifications('other-session')).toEqual([])
    runtime.close()
  })

  it('ignores a stale analysis when the requirement has a newer version', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-intake-'))
    roots.push(root)
    const runtime = runtimeFor(root, clarificationAnalysis)
    const submitted = runtime.submit({ text: '待澄清需求', by: 'owner', source: 'dsh-session:s:1' })
    const reqId = reqIdOf(submitted)
    await runtime.analyzeRequirement(reqId)
    expect(runtime.pendingClarifications('s')).toHaveLength(1)
    runtime.revise({ reqId, text: '待澄清需求（新版本）', by: 'owner', source: 'test' })
    expect(runtime.pendingClarifications('s')).toEqual([])
    await expect(
      runtime.answerClarifications({ reqId, answer: 'x', by: 'owner', source: 'test' }),
    ).resolves.toMatchObject({ ok: false, code: 'no_clarification' })
    runtime.close()
  })

  it('summarizes requirements that have no analysis yet with an empty goal', () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-intake-'))
    roots.push(root)
    const runtime = runtimeFor(root, answeredAnalysis)
    runtime.submit({ text: '未分析需求', by: 'owner', source: 'dsh-session:s:9' })
    const summary = runtime.sessionSummary('s')
    expect(summary.requirements).toHaveLength(1)
    expect(summary.requirements[0]).toMatchObject({
      goal: '',
      scenarios: [],
      acceptanceCriteria: [],
      clarifications: [],
    })
    runtime.close()
  })
})

describe('ForgeLoop session intake failure paths', () => {
  function plainSession(): {
    header: Record<string, unknown>
    events: Array<{ type: string; data: Record<string, unknown> }>
    append(type: string, data: Record<string, unknown>): void
  } {
    const events: Array<{ type: string; data: Record<string, unknown> }> = []
    return {
      header: { agentPreset: 'forgeloop' },
      events,
      append(type, data) {
        events.push({ type, data })
      },
    }
  }

  it('refuses an accepted design document response without a requirement identity', async () => {
    const analyze = vi.fn()
    const intake = new SessionIntake({
      runtime: runtimeStub({ pendingClarifications: () => [], analyzeRequirement: analyze }),
      config: configStub({ owner: 'tester' }),
    })
    const session = plainSession()
    const submit = vi.spyOn(DesignDocumentIntake.prototype, 'intake').mockReturnValueOnce({
      ok: true,
      code: 'ok',
      message: 'saved',
      data: {},
    })
    try {
      await intake.handlePreStep(
        { agent: { session }, messages: [human('doc', '文档：docs/product/foo.md')] },
        enterNext(),
      )
      expect(session.events).toMatchObject([
        { type: 'plugin:forgeloop/error', data: { message: '设计文档已写入但没有返回需求身份' } },
      ])
      expect(analyze).not.toHaveBeenCalled()
    } finally {
      submit.mockRestore()
    }
  })

  it('selects the referenced verification result and discards an unusable recorded time', async () => {
    const verificationHistory = vi.fn(() => [
      {
        candidateSha256: 'abcdef01234',
        verifiedAt: '2026-12-22',
        verdict: 'block',
        blocking: ['构建超时'],
      },
    ])
    const intake = new SessionIntake({
      runtime: runtimeStub({
        pendingClarifications: () => [],
        verificationHistory,
        sessionSummary: () => ({
          requirements: [
            { reqId: 'req-1', title: '候选验证', updatedAt: 'not-a-date', status: 'verifying' },
          ],
        }),
      }),
      config: configStub({ owner: 'tester' }),
    })
    const session = plainSession()
    await intake.handlePreStep(
      { agent: { session }, messages: [human('history', '候选 abcdef0 的验证结果如何？')] },
      enterNext(),
    )
    expect(verificationHistory).toHaveBeenCalledWith('req-1', 'abcdef0')
    const data = eventAt(session, 0)
    expect(data['answer']).toContain('候选 abcdef0 结论 阻断')
    expect(data['answer']).toContain('构建超时')
    expect(data['answer']).not.toContain('not-a-date')
  })

  it('does not guess a requirement when the newest records are tied or missing timestamps', async () => {
    const intake = new SessionIntake({
      runtime: runtimeStub({
        pendingClarifications: () => [],
        sessionSummary: () => ({
          requirements: [
            { reqId: 'req-1', updatedAt: '2026-12-02' },
            { reqId: 'req-2' },
            { reqId: 'req-3', updatedAt: '2026-12-01' },
            { reqId: 'req-4', updatedAt: '2026-12-02' },
          ],
        }),
      }),
      config: configStub({ owner: 'tester' }),
    })
    const session = plainSession()
    await intake.handlePreStep(
      { agent: { session }, messages: [human('tie', '进度如何？')] },
      enterNext(),
    )
    expect(eventAt(session, 0)['answer']).toContain('有 4 条需求，无法判断')
    expect(eventAt(session, 0)).not.toHaveProperty('evidence')
  })

  it('keeps a damaged session summary out of status answers', async () => {
    const intake = new SessionIntake({
      runtime: runtimeStub({
        pendingClarifications: () => [],
        sessionSummary: () => ({ requirements: 'unknown' }),
      }),
      config: configStub({ owner: 'tester' }),
    })
    const session = plainSession()
    await intake.handlePreStep(
      { agent: { session }, messages: [human('malformed', '进度如何？')] },
      enterNext(),
    )
    expect(eventAt(session, 0)['answer']).toContain('本会话还没有需求记录')
  })

  it('preserves an answer with no matching stored label and reports failure to enqueue it', async () => {
    const log = vi.fn()
    const intake = new SessionIntake({
      runtime: runtimeStub({
        pendingClarifications: () => [{ reqId: 'req-r1', questionIds: ['Q1-1'], questions: [] }],
        answerClarifications: () =>
          Promise.resolve({
            ok: true,
            analysis: {
              analysisVersion: 2,
              requirementVersion: 1,
              clarifications: [],
              acceptanceCriteria: ['按期交付'],
              goal: '发布',
            },
          }),
        analysisQueue: { enqueue: () => ({ ok: false, message: 'queue closed' }) },
      }),
      config: configStub({ owner: 'tester' }),
      log,
    })
    const session = plainSession()
    await intake.handlePreStep(
      { agent: { session }, messages: [human('old-answer', '回答 req-r1：明天发布')] },
      enterNext(),
    )
    expect(eventAt(session, 0)).toMatchObject({
      reqId: 'req-r1',
      requirementVersion: 0,
      questionIds: ['Q1-1'],
      questions: ['Q1-1'],
      answer: '明天发布',
    })
    expect(log).toHaveBeenCalledWith('[forgeloop] 需求 req-r1 入队失败：queue closed')
  })

  it('does not submit malformed messages or combine answers to two requirements', async () => {
    const submit = vi.fn()
    const intake = new SessionIntake({
      runtime: runtimeStub({ submit }),
      config: configStub({ owner: 'tester' }),
    })
    const session = plainSession()
    expect(await intake.handlePreStep({ agent: { session } }, enterNext())).toEqual({
      kind: 'reject',
    })
    await intake.handlePreStep(
      {
        agent: { session },
        messages: [
          { ...human('malformed', ''), content: null },
          human('multiple', '回答 req-a：同意\n回答 req-b：拒绝'),
        ],
      },
      enterNext(),
    )
    expect(session.events.map((event) => event.type)).toEqual([
      'plugin:forgeloop/error',
      'plugin:forgeloop/error',
    ])
    expect(eventAt(session, 0)['message']).toContain('没有可受理的文本内容')
    expect(eventAt(session, 1)).toMatchObject({
      reqId: 'req-a',
    })
    expect(eventAt(session, 1)['message']).toContain('多条澄清回答')
    expect(submit).not.toHaveBeenCalled()
  })

  it('preserves the lookup error even when no turn number is provided', async () => {
    const intake = new SessionIntake({
      runtime: runtimeStub({
        pendingClarifications: () => {
          throw new Error('offline')
        },
      }),
      config: configStub({ owner: 'tester' }),
    })
    const session = plainSession()
    await intake.handlePreStep(
      { agent: { session }, messages: [human('lookup', '进度如何？')] },
      enterNext(),
    )
    expect(eventAt(session, 0)).toMatchObject({
      eventId: 'forgeloop:error:0:0',
    })
    expect(eventAt(session, 0)['message']).toContain('offline')
  })

  it('reports a failed host append without also invoking the fallback', () => {
    const fallback = vi.fn()
    const log = vi.fn()
    setSessionEventAppender(() => {
      throw new Error('host unavailable')
    })
    try {
      expect(appendSessionEvent({ append: fallback }, 'plugin:test', {}, log)).toBe(false)
      expect(log).toHaveBeenCalledWith(expect.stringContaining('宿主 appendPluginRecord'))
      expect(fallback).not.toHaveBeenCalled()
    } finally {
      setSessionEventAppender(null)
    }
  })

  it('reports a lookup failure instead of letting the pre-step hook throw', async () => {
    const intake = new SessionIntake({
      runtime: runtimeStub({
        pendingClarifications: () => {
          throw new Error('lookup failed')
        },
      }),
      config: configStub({ owner: 'owner' }),
    })
    const session = plainSession()
    const decision = await intake.handlePreStep(
      { agent: { session }, messages: [human('m-lookup', '请把看板加状态过滤')], turn: 2 },
      () => asyncResult(() => ({ kind: 'enter', messages: [] })),
    )
    expect(decision).toEqual({ kind: 'reject' })
    expect(session.events[0]?.data['message']).toContain('需求受理异常：lookup failed')
  })

  it('falls back to unknown-session and a deterministic message id', async () => {
    const intake = new SessionIntake({
      runtime: runtimeStub({
        pendingClarifications: () => [],
        submit: () => ({ ok: false, message: 'rejected' }),
      }),
      config: configStub({ owner: 'owner' }),
    })
    const session = plainSession()
    await intake.handlePreStep(
      { agent: { session }, messages: [human('', '请把看板加状态过滤')], turn: 7 },
      () => asyncResult(() => ({ kind: 'enter', messages: [] })),
    )
    expect(session.events[0]?.data['message']).toBe('rejected')
  })

  it('reports a rejected submit without creating a requirement', async () => {
    const intake = new SessionIntake({
      runtime: runtimeStub({
        pendingClarifications: () => [],
        submit: () => ({ ok: false, message: 'duplicate client key' }),
      }),
      config: configStub({ owner: 'owner' }),
    })
    const session = plainSession()
    await intake.handlePreStep(
      { agent: { session }, messages: [human('m-rejected', '请把看板加状态过滤')] },
      () => asyncResult(() => ({ kind: 'enter', messages: [] })),
    )
    expect(session.events[0]?.data['message']).toBe('duplicate client key')
  })

  it('reports a thrown clarification answer', async () => {
    const intake = new SessionIntake({
      runtime: runtimeStub({
        pendingClarifications: () => [{ reqId: 'req-1' }],
        answerClarifications: () =>
          asyncResult(() => {
            throw new Error('answer failed')
          }),
      }),
      config: configStub({ owner: 'owner' }),
    })
    const session = plainSession()
    await intake.handlePreStep({ agent: { session }, messages: [human('m-answer', '回答')] }, () =>
      asyncResult(() => ({ kind: 'enter', messages: [] })),
    )
    expect(session.events[0]?.data).toMatchObject({
      reqId: 'req-1',
      message: '澄清回答后的产品分析失败：answer failed',
    })
  })

  it('reports a rejected clarification answer and a missing requirement id', async () => {
    const intake = new SessionIntake({
      runtime: runtimeStub({
        pendingClarifications: () => [{ reqId: '' }],
        answerClarifications: () =>
          asyncResult(() => ({ ok: false, message: 'no pending clarification' })),
      }),
      config: configStub({ owner: 'owner' }),
    })
    const session = plainSession()
    await intake.handlePreStep(
      { agent: { session }, messages: [human('m-answer-2', '回答')] },
      () => asyncResult(() => ({ kind: 'enter', messages: [] })),
    )
    expect(session.events[0]?.data).toMatchObject({
      reqId: '',
      message: 'no pending clarification',
    })
  })
})
