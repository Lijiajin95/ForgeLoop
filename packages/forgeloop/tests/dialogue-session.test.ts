import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { resolveConfig, type ForgeLoopConfig } from '../src/config.js'
import { ForgeLoopRuntime, type AgentLike } from '../src/runtime/service.js'
import { SessionIntake, type PreStepDecision } from '../src/session/intake.js'
import type { AgentRunRequest, AgentRunResult } from '../src/runtime/agent-runner.js'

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
import { structuredSpecOf, withPromptRequirementSource } from './spec-fixture.js'
import { asyncResult, recordOf } from './support/runtime.js'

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

const analysisText = structuredSpecOf({
  goal: '看板支持按状态过滤',
  scenarios: ['按状态筛选需求与任务'],
  acceptance_criteria: ['筛选后只显示匹配项'],
  clarifications: [],
})

function runtimeFor(root: string, prompt: string = analysisText) {
  const runner: AgentLike = {
    run(request: AgentRunRequest): Promise<AgentRunResult> {
      return asyncResult(() => ({
        status: 'completed',
        text: withPromptRequirementSource(request.prompt, prompt),
        sessionId: 'session-requirement-agent',
        reason: '',
        transcriptPath: request.transcriptPath,
        durationMs: 1,
        toolCalls: [],
      }))
    },
  }
  return new ForgeLoopRuntime({
    ctx: {},
    config: configFor(root),
    runner,
    now: () => new Date('2026-12-04T10:00:00.000Z'),
  })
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

function enterNext() {
  return vi.fn((): Promise<PreStepDecision> => asyncResult(() => ({ kind: 'enter', messages: [] })))
}

function makeIntake(root: string, prompt: string = analysisText) {
  const runtime = runtimeFor(root, prompt)
  const intake = new SessionIntake({ runtime, config: runtime.config })
  return { runtime, intake }
}

function makeSequencedIntake(root: string, prompts: readonly string[]) {
  let call = 0
  let clock = new Date('2026-12-04T10:00:00.000Z')
  const runner: AgentLike = {
    run(request: AgentRunRequest): Promise<AgentRunResult> {
      const prompt = prompts[Math.min(call, prompts.length - 1)] ?? analysisText
      call += 1
      return asyncResult(() => ({
        status: 'completed',
        text: withPromptRequirementSource(request.prompt, prompt),
        sessionId: 'session-requirement-agent',
        reason: '',
        transcriptPath: request.transcriptPath,
        durationMs: 1,
        toolCalls: [],
      }))
    },
  }
  const runtime = new ForgeLoopRuntime({
    ctx: {},
    config: configFor(root),
    runner,
    now: () => clock,
  })
  return {
    runtime,
    intake: new SessionIntake({ runtime, config: runtime.config }),
    advance(ms: number) {
      clock = new Date(clock.getTime() + ms)
    },
  }
}

async function say(input: {
  intake: SessionIntake
  session: FakeSession
  text: string
  turn: number
  id?: string
}) {
  const { intake, session, text, turn } = input
  const id = input.id ?? `m${turn}`
  const next = enterNext()
  const decision = await intake.handlePreStep(
    { agent: { session }, messages: [human(id, text)], turn },
    next,
  )
  return { decision, next }
}

describe('single dialogue entrance', () => {
  it('answers a query without creating a requirement and still refuses normal chat', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-dialogue-'))
    roots.push(root)
    const { runtime, intake } = makeIntake(root)
    const session = new FakeSession()

    const { decision, next } = await say({
      intake,
      session,
      text: '测试环境现在跑哪一版？',
      turn: 1,
    })

    expect(decision).toEqual({ kind: 'reject' })
    expect(next).not.toHaveBeenCalled()
    expect(runtime.repo.listRequirements('testproj')).toEqual([])
    expect(session.events.map((event) => event.type)).toEqual(['plugin:forgeloop/dialogue'])
    const receipt = session.events[0]?.data ?? {}
    expect(receipt['shape']).toBe('query')
    expect(String(receipt['answer'])).toContain('没有')
    runtime.close()
  })

  it('keeps a discussion in conversation and writes no requirement', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-dialogue-'))
    roots.push(root)
    const { runtime, intake } = makeIntake(root)
    const session = new FakeSession()

    const { decision } = await say({
      intake,
      session,
      text: '支持多选会有什么影响，先给我方案',
      turn: 1,
    })

    expect(decision).toEqual({ kind: 'reject' })
    expect(runtime.repo.listRequirements('testproj')).toEqual([])
    expect(session.events[0]?.data['shape']).toBe('discussion')
    runtime.close()
  })

  it('echoes the discussed scope instead of only refusing to write', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-dialogue-'))
    roots.push(root)
    const { runtime, intake } = makeIntake(root)
    const session = new FakeSession()

    await say({
      intake,
      session,
      text: '支持多选会有什么影响，先给我方案',
      turn: 1,
    })

    const receipt = session.events[0]?.data['answer'] ?? ''
    expect(String(receipt)).toContain('支持多选会有什么影响')
    expect(String(receipt)).toContain('没有建立需求')
    runtime.close()
  })

  it('admits an explicit handover as one requirement', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-dialogue-'))
    roots.push(root)
    const { runtime, intake } = makeIntake(root)
    const session = new FakeSession()

    const { decision } = await say({ intake, session, text: '给看板加状态过滤', turn: 1 })

    expect(decision).toEqual({ kind: 'reject' })
    const requirements = runtime.repo.listRequirements('testproj')
    expect(requirements).toHaveLength(1)
    expect(requirements[0]?.versions[0]?.text).toBe('给看板加状态过滤')
    expect(session.events.map((event) => event.type)).toEqual([
      'plugin:forgeloop/intake',
      'plugin:forgeloop/analysis',
    ])
    runtime.close()
  })

  it('answers an open question from the shared input box instead of admitting a new requirement', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-dialogue-'))
    roots.push(root)
    const clarification = structuredSpecOf({
      goal: '订单保留期',
      scenarios: ['历史订单查询'],
      acceptance_criteria: ['保留期满后不可见'],
      clarifications: ['历史订单保留多长时间？'],
    })
    const { runtime, intake } = makeIntake(root, clarification)
    const session = new FakeSession()

    await say({ intake, session, text: '给订单页加保留期提示', turn: 1 })
    expect(runtime.repo.listRequirements('testproj')[0]?.status).toBe('awaiting_clarification')

    const { decision } = await say({ intake, session, text: '保留 30 天', turn: 2 })

    expect(decision).toEqual({ kind: 'reject' })
    const requirements = runtime.repo.listRequirements('testproj')
    expect(requirements).toHaveLength(1)
    expect(requirements[0]?.versions).toHaveLength(2)
    runtime.close()
  })

  it('keeps an open question, its version and the queue untouched when asked elsewhere', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-dialogue-'))
    roots.push(root)
    const clarification = structuredSpecOf({
      goal: '订单保留期',
      scenarios: ['历史订单查询'],
      acceptance_criteria: ['保留期满后不可见'],
      clarifications: ['历史订单保留多长时间？'],
    })
    const { runtime, intake } = makeIntake(root, clarification)
    const session = new FakeSession()

    await say({ intake, session, text: '给订单页加保留期提示', turn: 1 })
    const reqId = runtime.repo.listRequirements('testproj')[0]?.reqId ?? ''
    const openBefore = runtime.repo.openClarifications(reqId)
    const versionsBefore = runtime.repo.listRequirements('testproj')[0]?.versions.length

    await say({ intake, session, text: '测试环境现在跑哪一版？', turn: 2 })

    expect(runtime.repo.listRequirements('testproj')).toHaveLength(1)
    expect(runtime.repo.listRequirements('testproj')[0]?.versions.length).toBe(versionsBefore)
    expect(runtime.repo.openClarifications(reqId)).toHaveLength(openBefore.length)
    expect(runtime.repo.listRequirements('testproj')[0]?.status).toBe('awaiting_clarification')
    runtime.close()
  })

  it('does not write a query part of a compound message into the open question', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-dialogue-'))
    roots.push(root)
    const clarification = structuredSpecOf({
      goal: '订单保留期',
      scenarios: ['历史订单查询'],
      acceptance_criteria: ['保留期满后不可见'],
      clarifications: ['历史订单保留多长时间？'],
    })
    const { runtime, intake } = makeIntake(root, clarification)
    const session = new FakeSession()

    await say({ intake, session, text: '给订单页加保留期提示', turn: 1 })
    await say({ intake, session, text: '保留 30 天，另外测试环境跑哪版？', turn: 2 })

    const requirement = runtime.repo.listRequirements('testproj')[0]
    const saved = requirement?.versions.at(-1)?.text ?? ''
    expect(saved).toContain('保留 30 天')
    expect(saved).not.toContain('测试环境')
    runtime.close()
  })
})

describe('dialogue receipts and stage evidence', () => {
  it('answers a query about an unknown requirement by asking for the object', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-dialogue-'))
    roots.push(root)
    const { runtime, intake } = makeIntake(root)
    const session = new FakeSession()

    await say({ intake, session, text: '给看板加状态过滤', turn: 1 })
    await say({ intake, session, text: 'req-999999 现在是什么状态？', turn: 2 })

    const receipt = session.events
      .filter((event) => event.type === 'plugin:forgeloop/dialogue')
      .at(-1)
    expect(receipt?.data['shape']).toBe('query')
    expect(String(receipt?.data['answer'])).toContain('没有与这处查询对应的对象')
    runtime.close()
  })

  it('names the requirement when a query points at it by id', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-dialogue-'))
    roots.push(root)
    const { runtime, intake } = makeIntake(root)
    const session = new FakeSession()

    await say({ intake, session, text: '给看板加状态过滤', turn: 1 })
    const reqId = runtime.repo.listRequirements('testproj')[0]?.reqId ?? ''
    await say({ intake, session, text: `${reqId} 现在是什么状态？`, turn: 2 })

    const receipt = session.events
      .filter((event) => event.type === 'plugin:forgeloop/dialogue')
      .at(-1)
    expect(String(receipt?.data['answer'])).toContain('当前为')
    expect(String(receipt?.data['answer'])).toMatch(/\d{4}-\d{2}-\d{2}/)
    expect(receipt?.data['evidence']).toMatchObject({ reqId })
    runtime.close()
  })

  it('reports a query without requirement records instead of guessing one', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-dialogue-'))
    roots.push(root)
    const { runtime, intake } = makeIntake(root)
    const session = new FakeSession()

    await say({ intake, session, text: '做到哪一步了', turn: 1 })

    const receipt = session.events[0]?.data ?? {}
    expect(String(receipt['answer'])).toContain('还没有需求记录')
    expect(receipt['evidence']).toBeUndefined()
    runtime.close()
  })

  it('answers a stage question with the evidence that stage actually holds', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-dialogue-'))
    roots.push(root)
    const { runtime, intake } = makeIntake(root)
    const session = new FakeSession()

    await say({ intake, session, text: '给看板加状态过滤', turn: 1 })
    await say({ intake, session, text: '现在做到哪一步了', turn: 2 })
    const development = session.events
      .filter((event) => event.type === 'plugin:forgeloop/dialogue')
      .at(-1)
    expect(String(development?.data['answer'])).toContain('研发')
    expect(String(development?.data['answer'])).toContain('尚无任务包')

    await say({ intake, session, text: '这次验证为什么失败', turn: 3 })
    const verification = session.events
      .filter((event) => event.type === 'plugin:forgeloop/dialogue')
      .at(-1)
    expect(String(verification?.data['answer'])).toContain('验证')
    expect(String(verification?.data['answer'])).toContain('还没有验证记录')
    runtime.close()
  })

  it('says a referenced candidate has no record instead of reusing the newest one', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-dialogue-'))
    roots.push(root)
    const { runtime, intake } = makeIntake(root)
    const session = new FakeSession()

    await say({ intake, session, text: '给看板加状态过滤', turn: 1 })
    await say({ intake, session, text: '上一版为什么没通过验证', turn: 2 })

    const receipt = session.events
      .filter((event) => event.type === 'plugin:forgeloop/dialogue')
      .at(-1)
    expect(String(receipt?.data['answer'])).toContain('未找到该候选的验证记录')
    runtime.close()
  })

  it('keeps a handover requirement when the same message also asks a question', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-dialogue-'))
    roots.push(root)
    const { runtime, intake } = makeIntake(root)
    const session = new FakeSession()

    await say({ intake, session, text: '把导出失败修一下，顺带说下测试环境跑哪版？', turn: 1 })

    const requirements = runtime.repo.listRequirements('testproj')
    expect(requirements).toHaveLength(1)
    expect(requirements[0]?.versions[0]?.text).toBe('把导出失败修一下')
    runtime.close()
  })

  it('refuses to guess which requirement a statement answers when several are open', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-dialogue-'))
    roots.push(root)
    const clarification = structuredSpecOf({
      goal: '订单保留期',
      scenarios: ['历史订单查询'],
      acceptance_criteria: ['保留期满后不可见'],
      clarifications: ['历史订单保留多长时间？'],
    })
    const { runtime, intake } = makeIntake(root, clarification)
    const session = new FakeSession()

    await say({ intake, session, text: '给订单页加保留期提示', turn: 1, id: 'seed-a' })
    await say({ intake, session, text: '给导出页加保留期提示', turn: 2, id: 'seed-b' })
    expect(runtime.pendingClarifications('session-forgeloop-1')).toHaveLength(2)

    const { decision } = await say({ intake, session, text: '保留 30 天', turn: 3 })

    expect(decision).toEqual({ kind: 'reject' })
    const last = session.events.at(-1)
    expect(last?.type).toBe('plugin:forgeloop/error')
    expect(String(last?.data['message'])).toContain('指定对象')
    runtime.close()
  })

  it('omits evidence fields a truncated summary does not carry', async () => {
    const intake = new SessionIntake({
      runtime: runtimeStub({
        pendingClarifications: () => [],
        sessionSummary: () => ({ requirements: [{}, 'not-a-record'] }),
      }),
      config: configStub({ owner: 'owner' }),
    })
    const session = new FakeSession()

    await intake.handlePreStep(
      { agent: { session }, messages: [human('m-partial', '做到哪一步了')], turn: 1 },
      enterNext(),
    )

    const receipt = session.events[0]?.data ?? {}
    expect(receipt['answer']).toContain('当前为')
    const evidence = recordOf(receipt['evidence'], '查询依据')
    expect(typeof evidence['recordedAt']).toBe('string')
    expect(evidence).not.toHaveProperty('reqId')
  })

  it('treats a runtime without a session summary as having no records', async () => {
    const intake = new SessionIntake({
      runtime: runtimeStub({ pendingClarifications: () => [] }),
      config: configStub({ owner: 'owner' }),
    })
    const session = new FakeSession()

    await intake.handlePreStep(
      { agent: { session }, messages: [human('m-nosummary', '做到哪一步了')], turn: 1 },
      enterNext(),
    )

    expect(String(session.events[0]?.data['answer'])).toContain('还没有需求记录')
  })

  it('rejects an explicit new requirement without content instead of admitting an empty one', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-dialogue-'))
    roots.push(root)
    const { runtime, intake } = makeIntake(root)
    const session = new FakeSession()

    await say({ intake, session, text: '新需求：', turn: 1 })

    expect(runtime.repo.listRequirements('testproj')).toEqual([])
    expect(session.events.map((event) => event.type)).toEqual(['plugin:forgeloop/error'])
    expect(String(session.events[0]?.data['message'])).toContain('没有内容')
    runtime.close()
  })

  it('reports an explicit answer that targets no open question', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-dialogue-'))
    roots.push(root)
    const clarification = structuredSpecOf({
      goal: '订单保留期',
      scenarios: ['历史订单查询'],
      acceptance_criteria: ['保留期满后不可见'],
      clarifications: ['历史订单保留多长时间？'],
    })
    const { runtime, intake } = makeIntake(root, clarification)
    const session = new FakeSession()

    await say({ intake, session, text: '给订单页加保留期提示', turn: 1 })
    const reqId = runtime.repo.listRequirements('testproj')[0]?.reqId ?? ''
    await say({ intake, session, text: '回答 req-missing：保留 30 天', turn: 2 })

    const missing = session.events.at(-1)
    expect(missing?.type).toBe('plugin:forgeloop/error')
    expect(String(missing?.data['message'])).toContain('不在本会话待澄清列表中')

    await say({ intake, session, text: `回答 ${reqId}：保留 30 天`, turn: 3 })
    await say({ intake, session, text: `回答 ${reqId}：保留 30 天`, turn: 4 })

    const settled = session.events.at(-1)
    expect(settled?.type).toBe('plugin:forgeloop/error')
    expect(String(settled?.data['message'])).toContain('当前没有待澄清项')
    runtime.close()
  })

  it('rejects an explicit answer that names a question the requirement does not have open', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-dialogue-'))
    roots.push(root)
    const clarification = structuredSpecOf({
      goal: '订单保留期',
      scenarios: ['历史订单查询'],
      acceptance_criteria: ['保留期满后不可见'],
      clarifications: ['历史订单保留多长时间？'],
    })
    const { runtime, intake } = makeIntake(root, clarification)
    const session = new FakeSession()

    await say({ intake, session, text: '给订单页加保留期提示', turn: 1 })
    const reqId = runtime.repo.listRequirements('testproj')[0]?.reqId ?? ''
    await say({ intake, session, text: `回答 ${reqId} [Q9-9]：保留 30 天`, turn: 2 })

    const last = session.events.at(-1)
    expect(last?.type).toBe('plugin:forgeloop/error')
    expect(String(last?.data['message'])).toContain('不是当前开放问题')
    runtime.close()
  })

  it('reports a design document intake that throws instead of dropping the message', async () => {
    const intake = new SessionIntake({
      runtime: runtimeStub({
        pendingClarifications: () => [],
        repo: {
          projectContext: () => {
            throw new Error('records offline')
          },
          getProject: () => {
            throw new Error('records offline')
          },
        },
      }),
      config: configStub({ owner: 'owner', projectPath: '/nowhere', project: 'testproj' }),
    })
    const session = new FakeSession()

    await intake.handlePreStep(
      { agent: { session }, messages: [human('m-doc', '文档：docs/a.md')], turn: 1 },
      enterNext(),
    )

    expect(session.events.map((event) => event.type)).toEqual(['plugin:forgeloop/error'])
    expect(String(session.events[0]?.data['message'])).toContain('设计文档受理异常')
  })
})

describe('dialogue object binding', () => {
  it('attaches a follow-up query to the unanswered object, not the object whose status changed', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-dialogue-'))
    roots.push(root)
    const clarification = structuredSpecOf({
      goal: '订单保留期',
      scenarios: ['历史订单查询'],
      acceptance_criteria: ['保留期满后不可见'],
      clarifications: ['历史订单保留多长时间？'],
    })
    const settled = structuredSpecOf({
      goal: '导出页筛选',
      scenarios: ['按状态筛选导出'],
      acceptance_criteria: ['只导出匹配项'],
      clarifications: [],
    })
    const { runtime, intake, advance } = makeSequencedIntake(root, [clarification, settled])
    const session = new FakeSession()

    await say({ intake, session, text: '给订单页加保留期提示', turn: 1 })
    advance(60_000)
    await say({ intake, session, text: '给导出页加筛选', turn: 2 })
    const requirements = runtime.sessionSummary(session.id).requirements
    const awaiting = requirements.find((item) => item.status === 'awaiting_clarification')
    const progressed = requirements.find((item) => item.reqId !== awaiting?.reqId)
    expect(awaiting).toBeDefined()
    expect(progressed).toBeDefined()
    runtime.repo.setStatus(progressed?.reqId ?? '', 'executing')

    await say({ intake, session, text: '现在做到哪一步了？', turn: 3 })

    const receipt = session.events
      .filter((event) => event.type === 'plugin:forgeloop/dialogue')
      .at(-1)
    expect(receipt?.data['evidence']).toMatchObject({
      reqId: awaiting?.reqId,
      stage: 'development',
    })
    expect(String(receipt?.data['answer'])).toContain('给订单页加保留期提示')
    expect(String(receipt?.data['answer'])).not.toContain('给导出页加筛选')
    runtime.close()
  })

  it('binds an unnumbered follow-up to the requirement latest in the dialogue, not the first listed', async () => {
    const first = {
      reqId: 'req-20261204090000-aaaaaa',
      title: '看板状态过滤',
      status: 'specified',
      version: 1,
      updatedAt: '2026-12-04T09:00:00.000Z',
      goal: '看板支持按状态过滤',
    }
    const second = {
      reqId: 'req-20261204100000-bbbbbb',
      title: '导出保留期提示',
      status: 'executing',
      version: 2,
      updatedAt: '2026-12-04T10:00:00.000Z',
      goal: '导出页保留期提示',
    }
    const intake = new SessionIntake({
      runtime: runtimeStub({
        pendingClarifications: () => [],
        sessionSummary: () => ({ requirements: [first, second] }),
      }),
      config: configStub({ owner: 'owner' }),
    })
    const session = new FakeSession()

    await intake.handlePreStep(
      { agent: { session }, messages: [human('m-second', '现在做到哪一步了')], turn: 1 },
      enterNext(),
    )

    const receipt = session.events[0]?.data ?? {}
    expect(recordOf(receipt['evidence'], '查询依据')).toMatchObject({
      reqId: second.reqId,
      stage: 'development',
    })
    expect(String(receipt['answer'])).toContain(second.title)
    expect(String(receipt['answer'])).not.toContain(first.title)
  })

  it('asks for the requirement id instead of picking one when two are equally recent', async () => {
    const first = {
      reqId: 'req-20261204100000-aaaaaa',
      title: '看板状态过滤',
      status: 'specified',
      version: 1,
      updatedAt: '2026-12-04T10:00:00.000Z',
      goal: '看板支持按状态过滤',
    }
    const second = {
      reqId: 'req-20261204100000-bbbbbb',
      title: '导出保留期提示',
      status: 'executing',
      version: 1,
      updatedAt: '2026-12-04T10:00:00.000Z',
      goal: '导出页保留期提示',
    }
    const intake = new SessionIntake({
      runtime: runtimeStub({
        pendingClarifications: () => [],
        sessionSummary: () => ({ requirements: [first, second] }),
      }),
      config: configStub({ owner: 'owner' }),
    })
    const session = new FakeSession()

    await intake.handlePreStep(
      { agent: { session }, messages: [human('m-tie', '现在做到哪一步了')], turn: 1 },
      enterNext(),
    )

    const receipt = session.events[0]?.data ?? {}
    expect(String(receipt['answer'])).toContain('指明需求编号')
    expect(receipt['evidence']).toBeUndefined()
  })
})
