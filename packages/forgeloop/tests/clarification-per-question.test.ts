import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ForgeLoopRuntime, type AgentLike } from '../src/runtime/service.js'
import { SessionIntake } from '../src/session/intake.js'
import { createScopedBoardFetch } from '../src/runtime/board-route.js'
import { Coordinator } from '../src/runtime/coordinator.js'
import { resolveConfig } from '../src/config.js'
import type { AgentRunRequest, AgentRunResult } from '../src/runtime/agent-runner.js'
import { structuredSpecOf, withPromptRequirementSource } from './spec-fixture.js'
import { recordOf, requireValue, stringFieldOf } from './support/runtime.js'
import { asyncResult } from './support/runtime.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

const SESSION = 'session-clarify-per-question'

function analysisOf(overrides: Record<string, unknown> = {}): string {
  return structuredSpecOf({
    goal: '订单列表支持取消订单',
    scenarios: ['店长查看订单列表'],
    acceptance_criteria: ['取消订单按状态可见'],
    clarifications: [],
    ...overrides,
  })
}

const TWO_QUESTIONS = analysisOf({
  clarifications: ['是否包含已取消订单？', '取消订单是否按取消时间筛选？'],
})

const PARTIAL = analysisOf({
  clarification_updates: [
    { question_id: 'Q1-1', status: 'resolved', resolution: '包含已取消订单' },
    { question_id: 'Q1-2', status: 'open', reason: '还没有回答时间字段' },
  ],
})

const WITH_NEW_QUESTION = analysisOf({
  clarifications: ['取消时间以哪个字段为准？'],
  clarification_updates: [
    { question_id: 'Q1-1', status: 'resolved', resolution: '包含已取消订单' },
    { question_id: 'Q1-2', status: 'open', reason: '回答没有覆盖时间字段' },
  ],
})

const RESOLVE_SECOND = analysisOf({
  clarification_updates: [
    { question_id: 'Q1-2', status: 'resolved', resolution: '按取消时间筛选' },
  ],
})

const RESOLVED = analysisOf({
  clarification_updates: [
    { question_id: 'Q1-1', status: 'resolved', resolution: '包含已取消订单' },
    { question_id: 'Q1-2', status: 'resolved', resolution: '按取消时间筛选' },
  ],
})

const KEEP_OPEN = analysisOf({
  clarification_updates: [
    { question_id: 'Q1-1', status: 'open', reason: '回答还不能确定范围' },
    { question_id: 'Q1-2', status: 'open', reason: '还没有回答' },
  ],
})

const PARTIAL_Q2 = analysisOf({
  clarification_updates: [
    { question_id: 'Q1-1', status: 'open', reason: '还没有回答包含范围' },
    { question_id: 'Q1-2', status: 'resolved', resolution: '按取消时间筛选' },
  ],
})

interface Harness {
  runtime: ForgeLoopRuntime
  prompts: string[]
  responses: string[]
  root: string
}

function makeHarness(responses: readonly string[]): Harness {
  const root = mkdtempSync(join(tmpdir(), 'forgeloop-per-question-'))
  roots.push(root)
  const prompts: string[] = []
  const pendingResponses = [...responses]
  const runner: AgentLike = {
    run(request: AgentRunRequest): Promise<AgentRunResult> {
      return asyncResult(() => {
        prompts.push(request.prompt)
        const text = pendingResponses.shift()
        if (text === undefined) throw new Error('测试响应已用尽')
        return {
          status: 'completed',
          text: withPromptRequirementSource(request.prompt, text),
          sessionId: 'session-product',
          reason: '',
          transcriptPath: request.transcriptPath,
          durationMs: 1,
          toolCalls: [],
        }
      })
    },
  }
  const config = resolveConfig(
    {
      project: 'demo',
      projectPath: root,
      recordsRoot: join(root, '.forgeloop'),
      owner: 'owner',
      pollSeconds: 1,
      agent: { provider: 'fake', model: 'fake-model', timeoutSeconds: 30 },
    },
    root,
  )
  const runtime = new ForgeLoopRuntime({ ctx: {}, config, runner })
  return { runtime, prompts, responses: pendingResponses, root }
}

function submit(
  runtime: ForgeLoopRuntime,
  messageId = 'msg-1',
  text = '订单列表支持取消订单',
): string {
  const submitted = runtime.submit({
    text,
    by: 'owner',
    source: `dsh-session:${SESSION}:${messageId}`,
    clientKey: `dsh-session:${SESSION}:${messageId}`,
    analyze: false,
  })
  expect(submitted.ok, submitted.message).toBe(true)
  return stringFieldOf(submitted.data, 'reqId')
}

function human(id: string, text: string) {
  return { id, role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } }
}

interface FakeSession {
  id: string
  header: { agentPreset: string }
  events: Array<{ type: string; data: Record<string, unknown> }>
  append: (type: string, data: Record<string, unknown>) => void
}

function fakeSession(): FakeSession {
  const events: Array<{ type: string; data: Record<string, unknown> }> = []
  return {
    id: SESSION,
    header: { agentPreset: 'forgeloop' },
    events,
    append(type: string, data: Record<string, unknown>) {
      events.push({ type, data })
    },
  }
}

function admissionDecisionOf(detail: unknown): unknown {
  const admission = recordOf(detail)['admission']
  return typeof admission === 'object' && admission !== null
    ? recordOf(admission)['decision']
    : null
}

function webReplies(runtime: ForgeLoopRuntime) {
  const coordinator = new Coordinator({ runtime, pollSeconds: 1 })
  const fetch = createScopedBoardFetch(() =>
    asyncResult(() => ({
      runtime,
      config: runtime.config,
      coordinator,
    })),
  )
  return (body: Record<string, unknown>) =>
    fetch(
      new Request('http://localhost/api/forgeloop/board', {
        method: 'POST',
        body: JSON.stringify({ endpoint: 'answer-clarification', sessionId: SESSION, ...body }),
      }),
    )
}

describe('inline answers in the authenticated business conversation', () => {
  it('lets the current conversation correct a saved answer after analysis preparation is blocked', async () => {
    const { runtime, root } = makeHarness([TWO_QUESTIONS, PARTIAL_Q2])
    try {
      const reqId = submit(runtime)
      expect((await runtime.analyzeRequirement(reqId)).ok).toBe(true)
      const folder = join(root, 'docs/product/library')
      mkdirSync(folder, { recursive: true })
      const broken = join(folder, 'broken.md')
      writeFileSync(broken, '<!-- library\n{broken}\n-->')
      const post = webReplies(runtime)
      const result = await post({
        reqId,
        requirementVersion: 1,
        questionId: 'Q1-1',
        answer: '第一次的回答',
      })
      expect(await result.json()).toMatchObject({
        ok: true,
        value: { answeredVersion: 2, analysisFailed: true },
      })
      expect(runtime.sessionSummary(SESSION).pendingClarifications[0]).toMatchObject({
        reqId,
        requirementVersion: 2,
        questionIds: ['Q1-1', 'Q1-2'],
      })
      rmSync(broken)
      const corrected = await post({
        reqId,
        requirementVersion: 2,
        questionId: 'Q1-2',
        answer: '按取消时间筛选',
      })
      expect(corrected.status).toBe(200)
      expect(runtime.repo.clarificationAnswers(reqId)).toEqual([
        expect.objectContaining({ questionId: 'Q1-1', answeredVersion: 2, answer: '第一次的回答' }),
        expect.objectContaining({
          questionId: 'Q1-2',
          answeredVersion: 3,
          answer: '按取消时间筛选',
        }),
      ])
    } finally {
      runtime.close()
    }
  })

  it('reads stable open question targets and records only the chosen answer', async () => {
    const { runtime } = makeHarness([TWO_QUESTIONS, PARTIAL_Q2])
    try {
      const reqId = submit(runtime)
      await runtime.analyzeRequirement(reqId)
      const post = webReplies(runtime)
      const view = await post({ endpoint: 'session' })
      expect(await view.json()).toMatchObject({
        ok: true,
        value: {
          pendingClarifications: [
            {
              reqId,
              requirementVersion: 1,
              questionIds: ['Q1-1', 'Q1-2'],
              questions: ['是否包含已取消订单？', '取消订单是否按取消时间筛选？'],
            },
          ],
        },
      })
      const body = { reqId, questionId: 'Q1-2', requirementVersion: 1, answer: '按取消时间筛选' }
      const result = await post({ ...body, by: 'spoofed-owner' })
      expect(result.status).toBe(200)
      expect(await result.json()).toMatchObject({ ok: true, value: { answeredVersion: 2 } })
      expect(runtime.repo.clarificationAnswers(reqId)).toEqual([
        expect.objectContaining({
          questionId: 'Q1-2',
          answer: '按取消时间筛选',
          answeredVersion: 2,
        }),
      ])
      expect(runtime.repo.getRequirement(reqId)?.versions.at(-1)?.revisedBy).toBe('owner')
      const updated = await post({ endpoint: 'session' })
      expect(await updated.json()).toMatchObject({
        ok: true,
        value: {
          pendingClarifications: [{ reqId, requirementVersion: 2, questionIds: ['Q1-1'] }],
          latestInlineReply: { question: '取消订单是否按取消时间筛选？', answer: '按取消时间筛选' },
        },
      })
      expect((await post(body)).status).toBe(200)
      expect((await post({ ...body, answer: '按创建时间' })).status).toBe(409)
      expect(runtime.repo.latestVersionNumber(reqId)).toBe(2)
      expect(runtime.repo.clarificationAnswers(reqId)).toHaveLength(1)
    } finally {
      runtime.close()
    }
  })

  it('rejects empty, stale, unrelated-session and unknown-question submissions before writing', async () => {
    const { runtime } = makeHarness([TWO_QUESTIONS])
    try {
      const reqId = submit(runtime)
      await runtime.analyzeRequirement(reqId)
      const post = webReplies(runtime)
      const body = { reqId, questionId: 'Q1-1', requirementVersion: 1, answer: '包含已取消订单' }
      expect((await post({ ...body, answer: '  ' })).status).toBe(400)
      expect((await post({ ...body, requirementVersion: 2 })).status).toBe(409)
      expect((await post({ ...body, sessionId: 'another-session' })).status).toBe(404)
      expect((await post({ ...body, questionId: 'Q9-9' })).status).toBe(409)
      expect(runtime.repo.clarificationAnswers(reqId)).toEqual([])
      expect(runtime.repo.latestVersionNumber(reqId)).toBe(1)
    } finally {
      runtime.close()
    }
  })

  it('accepts only one answer when two requests target the same requirement version', async () => {
    const { runtime } = makeHarness([TWO_QUESTIONS, KEEP_OPEN])
    try {
      const reqId = submit(runtime)
      await runtime.analyzeRequirement(reqId)
      const post = webReplies(runtime)
      const body = { reqId, requirementVersion: 1 }
      const [first, second] = await Promise.all([
        post({ ...body, questionId: 'Q1-1', answer: '包含已取消订单' }),
        post({ ...body, questionId: 'Q1-2', answer: '按取消时间筛选' }),
      ])
      expect([first.status, second.status].sort()).toEqual([200, 409])
      expect(runtime.repo.latestVersionNumber(reqId)).toBe(2)
      expect(runtime.repo.clarificationAnswers(reqId)).toHaveLength(1)
    } finally {
      runtime.close()
    }
  })

  it('preserves one saved answer when reanalysis fails and a browser retries', async () => {
    const { runtime } = makeHarness([TWO_QUESTIONS])
    try {
      const reqId = submit(runtime)
      await runtime.analyzeRequirement(reqId)
      const post = webReplies(runtime)
      const body = { reqId, questionId: 'Q1-1', requirementVersion: 1, answer: '包含已取消订单' }
      const result = await post(body)
      expect(result.status).toBe(200)
      expect(await result.json()).toMatchObject({
        ok: true,
        value: { answeredVersion: 2, analysisFailed: true },
      })
      expect((await post(body)).status).toBe(200)
      expect(runtime.repo.clarificationAnswers(reqId)).toHaveLength(1)
      expect(runtime.repo.latestVersionNumber(reqId)).toBe(2)
    } finally {
      runtime.close()
    }
  })

  it('enqueues the follow-up analysis once the last open question is answered', async () => {
    const { runtime } = makeHarness([TWO_QUESTIONS, RESOLVED])
    try {
      const reqId = submit(runtime)
      await runtime.analyzeRequirement(reqId)
      const post = webReplies(runtime)
      const answer = await post({
        reqId,
        questionId: 'Q1-2',
        requirementVersion: 1,
        answer: '按取消时间筛选',
      })
      expect(answer.status).toBe(200)
      expect(await answer.json()).toMatchObject({
        ok: true,
        value: { answeredVersion: 2, analysisFailed: false },
      })
      expect(runtime.repo.openClarifications(reqId)).toEqual([])
    } finally {
      runtime.close()
    }
  })
})

it('keeps each original library topic after a partial answer and a new analysis', async () => {
  const questions = ['是否包含已取消订单？', '取消订单是否按取消时间筛选？']
  const first = analysisOf({
    clarifications: questions,
    library_review: {
      reviewed: [],
      used: [],
      gaps: questions.map((question, i) => ({
        question,
        topic: i === 0 ? 'orders.scope' : 'orders.time',
        searched: [],
        blocking: 'scope',
        reason: '业务范围未确定',
      })),
    },
  })
  const { runtime, responses } = makeHarness([first])
  try {
    const reqId = submit(runtime)
    const original = await runtime.analyzeRequirement(reqId)
    expect(original.ok, original.message).toBe(true)
    const decision = (n: number) => 'decision.' + reqId.toLowerCase() + '.q1-' + n
    const next = (payload: string, ids: string[]) =>
      JSON.stringify({
        ...recordOf(JSON.parse(payload)),
        library_review: { reviewed: ids.map((id) => ({ id, mode: 'read' })), used: ids, gaps: [] },
      })
    responses.push(next(PARTIAL, [decision(1)]), next(RESOLVE_SECOND, [decision(1), decision(2)]))
    const reply = (n: number, answer: string) =>
      runtime.answerClarifications({
        reqId,
        answer,
        by: 'test',
        source: 'dsh-session:' + SESSION + ':reply-' + n,
        questionIds: ['Q1-' + n],
      })
    const partial = await reply(1, '包含已取消订单')
    expect(partial.ok, partial.message).toBe(true)
    expect(runtime.repo.openClarifications(reqId).map((q) => q.questionId)).toEqual(['Q1-2'])
    const final = await reply(2, '按取消时间筛选')
    expect(runtime.repo.libraryStore.byId(decision(2))?.topics).toEqual(['orders.time'])
    expect(runtime.repo.libraryStore.byId(decision(1))?.topics).toEqual(['orders.scope'])
    expect(final.ok, final.message).toBe(true)
    expect(runtime.repo.openClarifications(reqId)).toEqual([])
  } finally {
    runtime.close()
  }
})

describe('per-question clarification binding', () => {
  it('binds an answer to one question and keeps the other open', async () => {
    const harness = makeHarness([TWO_QUESTIONS, PARTIAL, RESOLVE_SECOND])
    const runtime = harness.runtime
    const reqId = submit(runtime)
    await runtime.analyzeRequirement(reqId)
    expect(runtime.repo.openClarifications(reqId).map((q) => q.questionId)).toEqual([
      'Q1-1',
      'Q1-2',
    ])

    const partial = await runtime.answerClarifications({
      reqId,
      answer: '需要包含已取消订单',
      by: 'owner',
      source: `dsh-session:${SESSION}:msg-2`,
      questionIds: ['Q1-1'],
    })
    expect(partial.ok, partial.message).toBe(true)
    expect(partial.answeredQuestionIds).toEqual(['Q1-1'])

    const answers = runtime.repo.clarificationAnswers(reqId)
    expect(answers).toHaveLength(1)
    expect(answers[0]).toMatchObject({
      questionId: 'Q1-1',
      answerSeq: 1,
      answer: '需要包含已取消订单',
      requirementVersion: 1,
      answeredVersion: 2,
    })
    const prompt = harness.prompts[1] ?? ''
    expect(prompt).toContain('Q1-1')
    expect(prompt).toContain('所有者回答 1')
    expect(prompt).toContain('Q1-2')
    expect(prompt).toContain('（尚无回答）')

    // 只回答一部分：另一道题仍开放，准入与状态继续阻断。
    expect(runtime.repo.openClarifications(reqId).map((q) => q.questionId)).toEqual(['Q1-2'])
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('awaiting_clarification')
    expect(
      runtime.repo.admissionsFor(reqId).find((row) => row.decision === 'admit'),
    ).toBeUndefined()

    const rest = await runtime.answerClarifications({
      reqId,
      answer: '按取消时间筛选',
      by: 'owner',
      source: `dsh-session:${SESSION}:msg-3`,
      questionIds: ['Q1-2'],
    })
    expect(rest.ok, rest.message).toBe(true)
    expect(runtime.repo.openClarifications(reqId)).toEqual([])
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('specified')
    runtime.close()
  })

  it('keeps every answer for the same question instead of overwriting it', async () => {
    const harness = makeHarness([TWO_QUESTIONS, KEEP_OPEN, RESOLVED])
    const runtime = harness.runtime
    const reqId = submit(runtime)
    await runtime.analyzeRequirement(reqId)

    const first = await runtime.answerClarifications({
      reqId,
      answer: '先按默认时间字段',
      by: 'owner',
      source: `dsh-session:${SESSION}:msg-2`,
      questionIds: ['Q1-1'],
    })
    expect(first.ok, first.message).toBe(true)
    const second = await runtime.answerClarifications({
      reqId,
      answer: '包含已取消订单，按取消时间',
      by: 'owner',
      source: `dsh-session:${SESSION}:msg-3`,
      questionIds: ['Q1-1'],
    })
    expect(second.ok, second.message).toBe(true)

    const answers = runtime.repo
      .clarificationAnswers(reqId)
      .filter((answer) => answer.questionId === 'Q1-1')
    expect(answers.map((answer) => answer.answerSeq)).toEqual([1, 2])
    expect(answers.map((answer) => answer.answer)).toEqual([
      '先按默认时间字段',
      '包含已取消订单，按取消时间',
    ])
    const prompt = harness.prompts[2] ?? ''
    expect(prompt).toContain('所有者回答 1')
    expect(prompt).toContain('先按默认时间字段')
    expect(prompt).toContain('所有者回答 2')
    expect(prompt).toContain('包含已取消订单，按取消时间')
    runtime.close()
  })

  it('refuses a question id that is not currently open', async () => {
    const harness = makeHarness([TWO_QUESTIONS])
    const runtime = harness.runtime
    const reqId = submit(runtime)
    await runtime.analyzeRequirement(reqId)

    const outcome = await runtime.answerClarifications({
      reqId,
      answer: '需要',
      by: 'owner',
      source: 'test:unknown',
      questionIds: ['Q9-9'],
    })
    expect(outcome.ok).toBe(false)
    expect(outcome.code).toBe('invalid_question')
    expect(runtime.repo.getRequirement(reqId)?.versions).toHaveLength(1)
    expect(runtime.repo.clarificationAnswers(reqId)).toEqual([])
    runtime.close()
  })

  it('answers only the explicitly targeted question from the session directive', async () => {
    const harness = makeHarness([TWO_QUESTIONS, PARTIAL_Q2, RESOLVED])
    const runtime = harness.runtime
    const reqId = submit(runtime)
    await runtime.analyzeRequirement(reqId)
    const intake = new SessionIntake({ runtime, config: runtime.config })
    const session = fakeSession()

    await intake.handlePreStep(
      {
        agent: { session },
        messages: [human('msg-target', `回答 ${reqId} [Q1-2]：按取消时间筛选`)],
        turn: 2,
      },
      () => asyncResult(() => ({ kind: requireValue('enter'), messages: [] })),
    )

    const answers = runtime.repo.clarificationAnswers(reqId)
    expect(answers.map((answer) => answer.questionId)).toEqual(['Q1-2'])
    expect(runtime.repo.openClarifications(reqId).map((q) => q.questionId)).toEqual(['Q1-1'])
    expect(session.events.map((event) => event.type)).toContain(
      'plugin:forgeloop/clarification-answer',
    )
    runtime.close()
  })

  it('keeps original unanswered questions blocking when a later analysis adds a new one', async () => {
    const harness = makeHarness([TWO_QUESTIONS, WITH_NEW_QUESTION])
    const runtime = harness.runtime
    const reqId = submit(runtime)
    await runtime.analyzeRequirement(reqId)

    const answered = await runtime.answerClarifications({
      reqId,
      answer: '需要包含已取消订单',
      by: 'owner',
      source: `dsh-session:${SESSION}:msg-2`,
      questionIds: ['Q1-1'],
    })
    expect(answered.ok, answered.message).toBe(true)

    const open = runtime.repo.openClarifications(reqId)
    expect(open.map((q) => q.questionId)).toEqual(['Q1-2', 'Q2-1'])
    const analysis = requireValue(runtime.repo.latestAnalysis(reqId))
    expect(analysis.clarifications).toEqual([
      '取消订单是否按取消时间筛选？',
      '取消时间以哪个字段为准？',
    ])
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('awaiting_clarification')
    const detail = recordOf(runtime.requirementDetail(reqId).data)
    expect(admissionDecisionOf(detail)).not.toBe('admit')
    runtime.close()
  })
})
