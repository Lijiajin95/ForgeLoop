import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ForgeLoopRuntime, type AgentLike } from '../src/runtime/service.js'
import { resolveConfig } from '../src/config.js'
import {
  ANALYSIS_FAILED,
  ANALYSIS_PENDING,
  AWAITING_CLARIFICATION,
  CANCELLED,
  SPECIFIED,
} from '../src/domain/status.js'
import {
  ANALYSIS_PROMPT_VERSION,
  BUSINESS_CONTEXT_DOC,
  MAX_AUTO_ANALYSIS_RETRIES,
  PRODUCT_TOOL_ALLOWLIST,
} from '../src/domain/analysis.js'
import { autoRetryDelayMs } from '../src/domain/auto-retry.js'
import type { AgentRunRequest, AgentRunResult } from '../src/runtime/agent-runner.js'
import { SessionIntake } from '../src/session/intake.js'
import { structuredSpecOf, withPromptRequirementSource } from './spec-fixture.js'
import { requireValue } from './support/runtime.js'
import { asyncResult } from './support/runtime.js'
import { stringFieldOf } from './support/runtime.js'

const SOURCE = 'dsh-session:sess-1:msg-1'
const BUSINESS = '# 业务背景\n\n行业：本地生活服务；业务目标：门店订单处理。\n'

const ANALYSIS = structuredSpecOf({
  goal: '门店按状态处理订单',
  scenarios: ['店长在订单列表按状态筛选'],
  business_rules: ['只有店长可以批量取消订单'],
  exceptions: ['支付回调延迟时订单保持待确认'],
  non_goals: ['不改造支付渠道'],
  acceptance_criteria: ['筛选后只显示匹配状态的订单'],
  clarifications: [],
})

const CLARIFY = structuredSpecOf({
  goal: '门店按状态处理订单',
  scenarios: ['店长在订单列表按状态筛选'],
  acceptance_criteria: ['筛选后只显示匹配状态的订单'],
  clarifications: ['退款是否需要店长二次确认？'],
})

const ANSWERED = structuredSpecOf({
  goal: '门店按状态处理订单',
  scenarios: ['店长在订单列表按状态筛选'],
  acceptance_criteria: ['筛选后只显示匹配状态的订单'],
  clarifications: [],
  clarification_updates: [
    {
      question_id: 'Q1-1',
      status: 'resolved',
      resolution: '退款需要店长二次确认',
    },
  ],
})

const PROBLEM = JSON.stringify({
  input_kind: 'problem',
  goal: '看板刷新后筛选条件丢失',
  problem: {
    phenomenon: '在需求页选择“进行中”后刷新，筛选回到“全部”',
    fix_criteria: '刷新后仍按当前筛选条件展示',
  },
  scenarios: ['在需求页选择“进行中”后刷新，筛选回到“全部”'],
  acceptance_criteria: ['刷新后仍按当前筛选条件展示'],
  clarifications: [],
})

const PROBLEM_CLARIFY = JSON.stringify({
  input_kind: 'problem',
  goal: '看板刷新后筛选条件丢失',
  problem: {
    phenomenon: '刷新后筛选条件丢失',
    fix_criteria: '刷新后仍按当前筛选条件展示',
  },
  acceptance_criteria: ['刷新后仍按当前筛选条件展示'],
  clarifications: ['怎么复现？'],
})

const NEW_BUSINESS =
  '# 业务背景\n\n行业：本地生活服务；业务目标：门店订单处理。\n\n## 更新记录\n\n- 2026-11-02：补充门店结算术语。\n'

function analysisWithBusiness(document: string): string {
  return structuredSpecOf({
    goal: '门店按状态处理订单',
    scenarios: ['店长在订单列表按状态筛选'],
    business_rules: ['只有店长可以批量取消订单'],
    exceptions: ['支付回调延迟时订单保持待确认'],
    non_goals: ['不改造支付渠道'],
    acceptance_criteria: ['筛选后只显示匹配状态的订单'],
    clarifications: [],
    business_context: { changed: true, document, reason: '测试样本背景更新' },
  })
}

interface Script {
  status: 'completed' | 'error'
  text: string
  reason: string
  toolCalls: string[]
}

function script(text: string, overrides: Partial<Script> = {}): Script {
  return { status: 'completed', text, reason: '', toolCalls: [], ...overrides }
}

let project = ''
let runtime: ForgeLoopRuntime
const runtimes: ForgeLoopRuntime[] = []
let requests: AgentRunRequest[] = []
let next: Script

function runner(): AgentLike {
  return {
    run(request: AgentRunRequest): Promise<AgentRunResult> {
      return asyncResult(() => {
        requests.push(request)
        return {
          status: next.status,
          text: withPromptRequirementSource(request.prompt, next.text),
          sessionId: 'session-fake-product',
          reason: next.reason,
          transcriptPath: request.transcriptPath,
          durationMs: 1,
          toolCalls: next.toolCalls,
        }
      })
    },
  }
}

let clockMs = Date.parse('2026-11-30T00:00:00.000Z')

function clock(): Date {
  return new Date(clockMs)
}

function advance(ms: number): void {
  clockMs += ms
}

function makeRuntime(options: { autoAdvance?: boolean; timed?: boolean } = {}): ForgeLoopRuntime {
  const config = resolveConfig(
    {
      project: 'demo',
      projectPath: project,
      recordsRoot: join(project, '.forgeloop'),
      owner: 'owner',
      pollSeconds: 1,
      autoAdvance: options.autoAdvance ?? true,
      agent: { provider: 'fake', model: 'fake-model', timeoutSeconds: 30 },
    },
    project,
  )
  const instance = new ForgeLoopRuntime({
    ctx: {},
    config,
    runner: runner(),
    ...(options.timed === true ? { now: clock } : {}),
  })
  runtimes.push(instance)
  return instance
}

function submit(text = '门店按状态处理订单'): string {
  const submitted = runtime.submit({ text, by: 'owner', source: SOURCE, analyze: false })
  expect(submitted.ok, submitted.message).toBe(true)
  return stringFieldOf(submitted.data, 'reqId')
}

/** 领取并执行当前排队的一条分析请求，模拟协调器的一次处理。 */
async function drain(reqId: string) {
  const now = new Date().toISOString()
  const claimed = runtime.repo.claimNextRequest('test-owner', now)
  expect(claimed, '应当有一条排队请求').not.toBeNull()
  expect(requireValue(claimed).reqId).toBe(reqId)
  expect(requireValue(claimed).action).toBe('analyze')
  const outcome = await runtime.executeRequest(requireValue(claimed), new AbortController().signal)
  runtime.repo.resolveRequest(requireValue(claimed).requestId, outcome.state, outcome.detail, now)
  return outcome
}

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'forgeloop-product-analysis-'))
  mkdirSync(join(project, 'docs/product'), { recursive: true })
  writeFileSync(join(project, BUSINESS_CONTEXT_DOC), BUSINESS)
  requests = []
  next = script(ANALYSIS, {
    toolCalls: ['forgeloop_web_search', 'forgeloop_write_project_doc'],
  })
  runtime = makeRuntime()
})

afterEach(() => {
  for (const active of runtimes.splice(0)) active.close()
  rmSync(project, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('product analysis run', () => {
  it('runs the product Agent once per requirement version with docs and web tools only', async () => {
    const reqId = submit()
    const first = await runtime.analyzeRequirement(reqId)
    expect(first.ok, first.message).toBe(true)
    expect(requests.filter((request) => request.tools === 'default')).toHaveLength(1)
    expect(requests[0]).toMatchObject({
      role: 'product',
      cwd: project,
      permission: 'workspace-write',
      tools: 'default',
      allowTools: PRODUCT_TOOL_ALLOWLIST,
    })
    expect(requireValue(requests[0]).prompt).toContain('行业：本地生活服务')
    expect(requireValue(requests[0]).prompt).toContain('禁止修改代码')

    // 再执行一次同一个需求版本：直接复用已有结论，不再调用模型。
    const again = await runtime.analyzeRequirement(reqId)
    expect(again.ok).toBe(true)
    expect(again.message).toContain('未重复调用模型')
    expect(requests.filter((request) => request.tools === 'default')).toHaveLength(1)
    expect(runtime.repo.analyses(reqId)).toHaveLength(1)
    expect(runtime.repo.analysisAttempts(reqId)).toHaveLength(1)
  })

  it('records model, prompt version, transcript and tool calls for every analysis', async () => {
    const reqId = submit()
    await runtime.analyzeRequirement(reqId)

    const analysis = requireValue(runtime.repo.latestAnalysis(reqId))
    expect(analysis).toMatchObject({
      goal: '门店按状态处理订单',
      businessRules: ['只有店长可以批量取消订单'],
      exceptions: ['支付回调延迟时订单保持待确认'],
      nonGoals: ['不改造支付渠道'],
      model: 'fake-model',
      promptVersion: ANALYSIS_PROMPT_VERSION,
      toolCalls: ['forgeloop_web_search', 'forgeloop_write_project_doc'],
    })
    expect(analysis.transcriptPath).toContain(`${reqId}-v1-analyze-a1.jsonl`)

    const [attempt] = runtime.repo.analysisAttempts(reqId)
    expect(attempt).toMatchObject({
      attempt: 1,
      kind: 'initial',
      outcome: 'done',
      model: 'fake-model',
      promptVersion: ANALYSIS_PROMPT_VERSION,
      transcriptPath: analysis.transcriptPath,
      toolCalls: ['forgeloop_web_search', 'forgeloop_write_project_doc'],
    })
  })

  it('triages a problem and hands it straight to the development queue', async () => {
    next = script(PROBLEM)
    const reqId = submit('看板刷新后筛选条件丢失')
    const outcome = await runtime.analyzeRequirement(reqId)
    expect(outcome.ok, outcome.message).toBe(true)
    expect(runtime.repo.latestAnalysis(reqId)?.inputKind).toBe('problem')
    expect(runtime.repo.getRequirement(reqId)?.status).toBe(SPECIFIED)
    // 问题不等待产品澄清：分析通过后直接进入研发队列。
    const queued = runtime.analysisQueue.enqueue(reqId)
    expect(queued.ok, queued.message).toBe(true)
    expect(runtime.requirementQueue.inFlight()?.requirementId).toBe(reqId)
  })

  it('fails a problem triage that asks for product clarification instead of handing it to dev', async () => {
    next = script(PROBLEM_CLARIFY)
    const reqId = submit('看板刷新后筛选条件丢失')
    const outcome = await runtime.analyzeRequirement(reqId)
    expect(outcome.ok).toBe(false)
    expect(runtime.repo.getRequirement(reqId)?.status).toBe(ANALYSIS_FAILED)
    expect(runtime.repo.latestAnalysis(reqId)).toBeNull()
    expect(runtime.repo.analysisAttempts(reqId).at(-1)?.detail).toContain('待澄清')
  })

  it('keeps a clarification revision retryable when library loading fails before model dispatch', async () => {
    runtime.close()
    runtime = makeRuntime({ autoAdvance: false })
    next = script(CLARIFY)
    const reqId = submit()
    expect((await runtime.analyzeRequirement(reqId)).ok).toBe(true)
    const callsBeforeAnswer = requests.length
    const library = join(project, 'docs/product/library')
    mkdirSync(library)
    const broken = join(library, 'broken.md')
    writeFileSync(broken, '<!-- library\n{}\n-->\n')

    const answer = await runtime.answerClarifications({
      reqId,
      by: 'owner',
      source: SOURCE,
      answer: '退款需要店长二次确认',
      questionIds: ['Q1-1'],
    })

    expect(answer).toMatchObject({ ok: false, requirementVersion: 2 })
    expect(requests).toHaveLength(callsBeforeAnswer)
    expect(runtime.repo.getRequirement(reqId)).toMatchObject({
      status: ANALYSIS_PENDING,
      blockedReason: '',
    })
    expect(runtime.repo.analysisStore.preparation(reqId, 2)?.outcome).toBe('blocked')
    expect(runtime.repo.analysisAttempts(reqId, 2)).toEqual([])
    expect(runtime.analysisQueue.autoRetry()).toEqual([])
    rmSync(broken)
    next = script(ANSWERED)
    expect(runtime.analysisQueue.retry({ reqId, by: 'owner', source: SOURCE }).ok).toBe(true)
    expect((await drain(reqId)).state).toBe('done')
    expect(runtime.repo.latestAnalysis(reqId)?.requirementVersion).toBe(2)
    expect(runtime.repo.getRequirement(reqId)?.status).toBe(SPECIFIED)
    expect(runtime.repo.analysisAttempts(reqId, 2).map(({ outcome }) => outcome)).toEqual(['done'])
  })

  it('keeps the legacy file intact and uses managed context on the next analysis', async () => {
    next = script(analysisWithBusiness(NEW_BUSINESS))
    const reqId = submit()
    const outcome = await runtime.analyzeRequirement(reqId)
    expect(outcome.ok, outcome.message).toBe(true)
    expect(readFileSync(join(project, BUSINESS_CONTEXT_DOC), 'utf8')).toBe(BUSINESS)
    const saved = join(
      runtime.config.recordsRoot,
      'projects/demo/documents/managed',
      BUSINESS_CONTEXT_DOC,
    )
    expect(readFileSync(saved, 'utf8')).toBe(NEW_BUSINESS)
    requests = []
    const follow = submit('下一次门店订单查询')
    expect((await runtime.analyzeRequirement(follow)).ok).toBe(true)
    expect(requests.find((request) => request.tools === 'default')?.prompt).toContain(
      NEW_BUSINESS.trim(),
    )
    expect(runtime.repo.latestAnalysis(reqId)).not.toBeNull()
  })

  it('fails the analysis when the business context document cannot be written', async () => {
    // 超过 128 KiB 上限：写入失败必须让整次分析失败，而不是悄悄保留旧文档。
    next = script(analysisWithBusiness(`# 业务背景\n\n${'x'.repeat(128 * 1024)}`))
    const reqId = submit()
    const outcome = await runtime.analyzeRequirement(reqId)
    expect(outcome.ok).toBe(false)
    expect(runtime.repo.getRequirement(reqId)?.status).toBe(ANALYSIS_FAILED)
    expect(runtime.repo.latestAnalysis(reqId)).toBeNull()
    const [attempt] = runtime.repo.analysisAttempts(reqId)
    expect(attempt).toMatchObject({ kind: 'initial', outcome: 'failed' })
    expect(requireValue(attempt).detail).toContain('业务背景文档同步失败')
    expect(readFileSync(join(project, BUSINESS_CONTEXT_DOC), 'utf8')).toBe(BUSINESS)
  })

  it('does not queue a second analysis for a requirement that already has one', async () => {
    const submitted = runtime.submit({ text: '门店按状态处理订单', by: 'owner', source: SOURCE })
    const reqId = stringFieldOf(submitted.data, 'reqId')
    expect(runtime.repo.pendingRequests('demo').map((request) => request.action)).toEqual([
      'analyze',
    ])
    // 会话入口式的同步分析先落库；队列里那条分析请求执行时不再调用模型。
    await runtime.analyzeRequirement(reqId)
    const outcome = await drain(reqId)
    expect(outcome.state).toBe('done')
    expect(outcome.detail).toContain('未重复调用模型')
    expect(requests.filter((request) => request.tools === 'default')).toHaveLength(1)
    expect(runtime.repo.analyses(reqId)).toHaveLength(1)
  })
})

describe('product analysis failure and retry', () => {
  it('enters analysis_failed with the failure kept as an attempt', async () => {
    next = script('', { status: 'error', reason: '模型超时' })
    const reqId = submit()
    const outcome = await runtime.analyzeRequirement(reqId)
    expect(outcome.ok).toBe(false)
    expect(runtime.repo.getRequirement(reqId)?.status).toBe(ANALYSIS_FAILED)
    expect(runtime.repo.latestAnalysis(reqId)).toBeNull()
    const [attempt] = runtime.repo.analysisAttempts(reqId)
    expect(attempt).toMatchObject({ kind: 'initial', outcome: 'failed' })
    expect(requireValue(attempt).detail).toContain('模型超时')

    // 失败需求给出重新分析的入口，而不是让页面自己猜。
    const view = runtime.statusBoard().requirements.find((item) => item.reqId === reqId)
    expect(view?.actions).toContain('retry-analysis')
  })

  it('stops automatic retries after the configured attempts and keeps every transcript', async () => {
    runtime = makeRuntime({ timed: true })
    next = script('', { status: 'error', reason: '模型超时' })
    const reqId = submit()
    await runtime.analyzeRequirement(reqId)

    for (let attempt = 0; attempt < MAX_AUTO_ANALYSIS_RETRIES; attempt += 1) {
      advance(autoRetryDelayMs(attempt))
      expect(runtime.analysisQueue.autoRetry()).toEqual([reqId])
      const outcome = await drain(reqId)
      expect(outcome.state).toBe('failed')
      expect(runtime.repo.getRequirement(reqId)?.status).toBe(ANALYSIS_FAILED)
    }
    advance(60 * 60 * 1000)
    expect(runtime.analysisQueue.autoRetry()).toEqual([])
    expect(runtime.repo.pendingRequests('demo')).toEqual([])

    const attempts = runtime.repo.analysisAttempts(reqId)
    expect(attempts.map((attempt) => attempt.kind)).toEqual([
      'initial',
      ...Array.from({ length: MAX_AUTO_ANALYSIS_RETRIES }, () => 'auto'),
    ])
    expect(attempts.every((attempt) => attempt.outcome === 'failed')).toBe(true)
    expect(new Set(attempts.map((attempt) => attempt.transcriptPath)).size).toBe(
      MAX_AUTO_ANALYSIS_RETRIES + 1,
    )
    expect(attempts.map((attempt) => attempt.attempt)).toEqual(
      Array.from({ length: MAX_AUTO_ANALYSIS_RETRIES + 1 }, (_, index) => index + 1),
    )
  })

  it('retries nothing while a failure is still being processed', async () => {
    runtime = makeRuntime({ timed: true })
    next = script('', { status: 'error', reason: '模型超时' })
    const reqId = submit()
    await runtime.analyzeRequirement(reqId)
    advance(autoRetryDelayMs(0))
    expect(runtime.analysisQueue.autoRetry()).toEqual([reqId])
    // 已有一条待处理的分析请求：不叠加第二次重试。
    expect(runtime.analysisQueue.autoRetry()).toEqual([])
    expect(runtime.repo.pendingRequests('demo')).toHaveLength(1)
  })

  it('queues a manual retry after automatic retries are exhausted, without resetting attempts', async () => {
    runtime = makeRuntime({ timed: true })
    next = script('', { status: 'error', reason: '模型超时' })
    const reqId = submit()
    await runtime.analyzeRequirement(reqId)
    for (let attempt = 0; attempt < MAX_AUTO_ANALYSIS_RETRIES; attempt += 1) {
      advance(autoRetryDelayMs(attempt))
      runtime.analysisQueue.autoRetry()
      await drain(reqId)
    }
    advance(60 * 60 * 1000)
    expect(runtime.analysisQueue.autoRetry()).toEqual([])

    const queued = runtime.analysisQueue.retry({
      reqId,
      by: 'owner',
      source: 'web-decision:sess-1',
    })
    expect(queued.ok, queued.message).toBe(true)
    expect(runtime.repo.pendingRequests('demo').map((request) => request.source)).toEqual([
      'web-decision:sess-1:analysis-retry',
    ])

    next = script(ANALYSIS)
    const outcome = await drain(reqId)
    expect(outcome.state, outcome.detail).toBe('done')
    expect(runtime.repo.getRequirement(reqId)?.status).toBe(SPECIFIED)
    const attempts = runtime.repo.analysisAttempts(reqId)
    expect(attempts).toHaveLength(MAX_AUTO_ANALYSIS_RETRIES + 2)
    expect(attempts.at(-1)).toMatchObject({
      attempt: MAX_AUTO_ANALYSIS_RETRIES + 2,
      kind: 'manual',
      outcome: 'done',
    })
  })

  it('resumes a stranded legacy requirement without adding a new version', async () => {
    const reqId = submit()
    runtime.repo.setStatus(reqId, 'draft')
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('analysis_pending')
    const retried = runtime.analysisQueue.retry({ reqId, by: 'owner', source: SOURCE })
    expect(retried.ok, retried.message).toBe(true)
    expect((await drain(reqId)).state).toBe('done')
    expect(runtime.repo.latestAnalysis(reqId)?.requirementVersion).toBe(1)
    expect(runtime.repo.getRequirement(reqId)?.status).toBe(SPECIFIED)
  })

  it('keeps a revised requirement stopped when it is awaiting analysis', () => {
    const reqId = submit()
    expect(runtime.stop({ reqId, by: 'owner', reason: '暂停用例' }).ok).toBe(true)
    expect(runtime.revise({ reqId, text: '修订说明', by: 'owner', source: SOURCE }).ok).toBe(true)
    expect(runtime.analysisQueue.retry({ reqId, by: 'owner', source: SOURCE }).code).toBe('stopped')
    expect(runtime.intakeQueuedRequirement()).toBeNull()
    expect(runtime.repo.pendingRequests('demo')).toEqual([])
  })

  it('refuses a manual retry after the current version passed admission', async () => {
    const reqId = submit()
    await runtime.analyzeRequirement(reqId)
    const refused = runtime.analysisQueue.retry({
      reqId,
      by: 'owner',
      source: 'web-decision:sess-1',
    })
    expect(refused.ok).toBe(false)
    expect(refused.code).toBe('not_failed')
    runtime.repo.setStatus(reqId, 'draft')
    expect(runtime.analysisQueue.retry({ reqId, by: 'owner', source: SOURCE }).code).toBe(
      'already_analyzed',
    )
    expect(runtime.statusBoard().requirements[0]?.actions).not.toContain('retry-analysis')
    expect(
      runtime.analysisQueue.retry({ reqId: 'req-missing', by: 'owner', source: 'x' }).code,
    ).toBe('not_found')
  })
})

describe('requirement enqueue after the first analysis', () => {
  it('refuses a missing or terminal requirement without queuing anything', () => {
    expect(runtime.analysisQueue.enqueue('req-missing')).toMatchObject({
      ok: false,
      code: 'not_found',
    })
    const reqId = submit()
    runtime.repo.setStatus(reqId, CANCELLED, '测试取消')
    expect(runtime.analysisQueue.enqueue(reqId)).toMatchObject({ ok: false, code: 'terminal' })
    expect(
      runtime.analysisQueue.retry({ reqId, by: 'owner', source: 'web-decision:sess-1' }),
    ).toMatchObject({ ok: false, code: 'terminal' })
    expect(runtime.repo.pendingRequests('demo')).toEqual([])
  })

  it('refuses to enqueue without a current analysis or with open clarifications', async () => {
    const reqId = submit()
    expect(runtime.analysisQueue.enqueue(reqId).code).toBe('analysis_missing')

    next = script(CLARIFY)
    await runtime.analyzeRequirement(reqId)
    expect(runtime.repo.getRequirement(reqId)?.status).toBe(AWAITING_CLARIFICATION)
    const refused = runtime.analysisQueue.enqueue(reqId)
    expect(refused.ok).toBe(false)
    expect(refused.code).toBe('clarification_required')
  })

  it('keeps first-attempt transcripts separate for each requirement version', async () => {
    next = script(CLARIFY)
    const reqId = submit()
    await runtime.analyzeRequirement(reqId)

    next = script(ANSWERED)
    const answered = await runtime.answerClarifications({
      reqId,
      answer: '退款需要店长二次确认',
      by: 'owner',
      source: 'dsh-session:sess-1:msg-2',
    })
    expect(answered.ok, answered.message).toBe(true)

    const attempts = runtime.repo.analysisAttempts(reqId)
    expect(attempts.map((attempt) => attempt.requirementVersion)).toEqual([1, 2])
    expect(attempts.map((attempt) => attempt.attempt)).toEqual([1, 1])
    const paths = attempts.map((attempt) => attempt.transcriptPath)
    expect(paths[0]).toContain(`${reqId}-v1-analyze-a1.jsonl`)
    expect(paths[1]).toContain(`${reqId}-v2-analyze-a1.jsonl`)
    expect(new Set(paths).size).toBe(2)
  })

  it('auto-enqueues once the clarification is answered and does not queue a second analysis', async () => {
    next = script(CLARIFY)
    const reqId = submit()
    await runtime.analyzeRequirement(reqId)

    next = script(ANSWERED)
    const answered = await runtime.answerClarifications({
      reqId,
      answer: '退款需要店长二次确认',
      by: 'owner',
      source: 'dsh-session:sess-1:msg-2',
    })
    expect(answered.ok, answered.message).toBe(true)

    expect(runtime.requirementQueue.pending().map((entry) => entry.requirementId)).toContain(reqId)
    expect(() => runtime.analysisQueue.enqueue(reqId)).toThrow('已在队列中，不能重复入队')
    expect(
      runtime.repo.pendingRequests('demo').filter((request) => request.action === 'analyze'),
    ).toEqual([])
    expect(runtime.repo.analyses(reqId)).toHaveLength(2)
  })
})

describe('session intake analysis', () => {
  class FakeSession {
    readonly id = 'sess-1'
    readonly header = { agentPreset: 'forgeloop' }
    readonly events: Array<{ type: string; data: Record<string, unknown> }> = []
    readonly append = (type: string, data: Record<string, unknown>) => {
      this.events.push({ type, data })
    }
  }

  it('analyses once before queueing, then hands the requirement to the dev slot', async () => {
    const intake = new SessionIntake({ runtime, config: runtime.config })
    const session = new FakeSession()
    const decision = await intake.handlePreStep(
      {
        agent: { session },
        messages: [
          {
            id: 'msg-1',
            role: 'user',
            content: [{ type: 'text', text: '请把门店订单按状态处理' }],
            source: { kind: 'user' },
          },
        ],
        turn: 1,
      },
      () => asyncResult(() => ({ kind: requireValue('enter'), messages: [] })),
    )
    expect(decision).toEqual({ kind: 'reject' })
    expect(requests.filter((request) => request.tools === 'default')).toHaveLength(1)

    const analysisEvent = session.events.find((event) => event.type === 'plugin:forgeloop/analysis')
    expect(analysisEvent?.data).toMatchObject({
      inputKind: 'requirement',
      businessRules: ['只有店长可以批量取消订单'],
      exceptions: ['支付回调延迟时订单保持待确认'],
      nonGoals: ['不改造支付渠道'],
      model: 'fake-model',
      promptVersion: ANALYSIS_PROMPT_VERSION,
      toolCalls: ['forgeloop_web_search', 'forgeloop_write_project_doc'],
    })
    const reqId = String(analysisEvent?.data['reqId'])
    expect(runtime.repo.getRequirement(reqId)?.status).toBe(SPECIFIED)
    expect(runtime.requirementQueue.inFlight()?.requirementId).toBe(reqId)
    expect(
      runtime.repo.pendingRequests('demo').filter((request) => request.action === 'analyze'),
    ).toEqual([])
  })

  it('marks a problem input in the session event and never asks the owner to clarify', async () => {
    next = script(PROBLEM)
    const intake = new SessionIntake({ runtime, config: runtime.config })
    const session = new FakeSession()
    await intake.handlePreStep(
      {
        agent: { session },
        messages: [
          {
            id: 'msg-2',
            role: 'user',
            content: [{ type: 'text', text: '看板刷新后筛选条件丢失' }],
            source: { kind: 'user' },
          },
        ],
        turn: 1,
      },
      () => asyncResult(() => ({ kind: requireValue('enter'), messages: [] })),
    )

    expect(session.events.map((event) => event.type)).toEqual([
      'plugin:forgeloop/intake',
      'plugin:forgeloop/analysis',
    ])
    const analysisEvent = session.events.find((event) => event.type === 'plugin:forgeloop/analysis')
    expect(analysisEvent?.data).toMatchObject({
      inputKind: 'problem',
      goal: '看板刷新后筛选条件丢失',
      acceptanceCriteria: ['刷新后仍按当前筛选条件展示'],
      clarifications: [],
    })
    const reqId = String(analysisEvent?.data['reqId'])
    expect(runtime.repo.getRequirement(reqId)?.status).toBe(SPECIFIED)
    expect(runtime.requirementQueue.inFlight()?.requirementId).toBe(reqId)
  })
})
