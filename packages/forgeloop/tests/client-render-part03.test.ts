import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { en, zh } from '../src/client/parts/part-01'
import {
  AnalysisNodeView,
  AnswerNodeView,
  BuildStamp,
  CONVERSATION_CSS,
  ClarificationNodeView,
  ConversationClarifications,
  ConversationQuestion,
  DialogueNodeView,
  ErrorNodeView,
  FLOW_NODES,
  ISSUE_TONES,
  IntakeNodeView,
  PlanNodeView,
  REQUIREMENT_TONES,
  RequirementsTail,
  StageNodeView,
  TASK_TONES,
  actionRequest,
  actionSuccessKey,
  boardProjectLabel,
  conversationBody,
  conversationDetails,
  conversationMessage,
  conversationMeta,
  createReader,
  flowNodeDefinition,
  formatTime,
  initDictionaries,
  latestReplyPrefix,
  listItems,
  planReviewChip,
  shouldRenderSessionTail,
  statusLabel,
  verificationChip,
  workbenchEn,
} from '../src/client/parts/part-03'
import { asyncResult } from './support/runtime.js'

type TestTranslator = (key: string, params?: Readonly<Record<string, string | number>>) => string

const t: TestTranslator = (key, params) => {
  if (!params) return key
  return `${key}(${Object.entries(params)
    .map(([name, value]) => `${name}=${String(value)}`)
    .join(',')})`
}

interface VNode {
  type: unknown
  props: Record<string, unknown>
  children: unknown[]
}

function isVNode(value: unknown): value is VNode {
  if (typeof value !== 'object' || value === null) return false
  if (!('type' in value) || !('props' in value) || !('children' in value)) return false
  return typeof value.props === 'object' && value.props !== null && Array.isArray(value.children)
}

function textOf(node: unknown): string {
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map((child) => textOf(child)).join(' ')
  if (!isVNode(node)) return ''
  if (node.type === 'style') return ''
  return textOf(node.children)
}

function findElement(node: unknown, predicate: (element: VNode) => boolean): VNode | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, predicate)
      if (found) return found
    }
    return undefined
  }
  if (!isVNode(node)) return undefined
  if (predicate(node)) return node
  return findElement(node.children, predicate)
}

function actionButton(node: unknown): VNode | undefined {
  return findElement(
    node,
    (element) =>
      element.type === 'button' && element.props['className'] === 'flb-conversation-action',
  )
}

function isHandler(value: unknown): value is (event?: unknown) => void | Promise<void> {
  return typeof value === 'function'
}

function clickButton(button: VNode | undefined, event?: unknown): void | Promise<void> {
  const onClick = button?.props['onClick']
  if (!isHandler(onClick)) throw new Error('缺少可点击的按钮')
  return onClick(event)
}

type EffectCallback = () => undefined | (() => void)

const queuedStates: unknown[] = []
const renderedSetters: Array<(next: unknown) => void> = []
const cleanups: Array<() => void> = []
let effectsEnabled = true

const fakeReact = {
  createElement(
    type: unknown,
    props: Record<string, unknown> | null,
    ...children: unknown[]
  ): VNode {
    return { type, props: props ?? {}, children }
  },
  useState(initial: unknown): [unknown, (next: unknown) => void] {
    const value = queuedStates.length > 0 ? queuedStates.shift() : initial
    const setter = vi.fn<(next: unknown) => void>()
    renderedSetters.push(setter)
    return [value, setter]
  },
  useEffect(callback: EffectCallback): void {
    if (!effectsEnabled) return
    const cleanup = callback()
    if (typeof cleanup === 'function') cleanups.push(cleanup)
  },
  useCallback<Callback>(callback: Callback): Callback {
    return callback
  },
  useRef(initial: unknown): { current: unknown } {
    return { current: initial }
  },
}

function queueStates(...values: unknown[]): void {
  for (const value of values) queuedStates.push(value)
}

function resetRender(): void {
  queuedStates.length = 0
  renderedSetters.length = 0
}

function runCleanups(): void {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup) cleanup()
  }
}

async function flushPromises(): Promise<void> {
  for (let index = 0; index < 20; index += 1) await Promise.resolve()
}

function jsonResponse(value: unknown): Response {
  return Response.json({ ok: true, value })
}

function failedResponse(error: unknown, status = 500): Response {
  return Response.json({ ok: false, error }, { status })
}

interface FetchInit {
  readonly body?: string
  readonly signal?: AbortSignal
}

interface FetchMock {
  calls: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function installFetch(
  handler: (
    body: Record<string, unknown>,
    init: FetchInit | undefined,
  ) => Response | Promise<Response>,
): FetchMock {
  const state: FetchMock = { calls: 0 }
  const mock = vi.fn((_url: string, init?: FetchInit) => {
    state.calls += 1
    const rawBody = init?.body
    const parsed: unknown = rawBody !== undefined && rawBody !== '' ? JSON.parse(rawBody) : {}
    const body = isRecord(parsed) ? parsed : {}
    return handler(body, init)
  })
  vi.stubGlobal('fetch', mock)
  return state
}

function capturedInit(handler: (body: Record<string, unknown>) => Response): {
  init: FetchInit | undefined
} {
  const state: { init: FetchInit | undefined } = { init: undefined }
  const mock = vi.fn((_url: string, init?: FetchInit) => {
    state.init = init
    return handler({})
  })
  vi.stubGlobal('fetch', mock)
  return state
}

async function rejectionOf(action: () => Promise<unknown>): Promise<unknown> {
  try {
    await action()
  } catch (error) {
    return error
  }
  throw new Error('预期请求失败，但实际成功')
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function errorCode(error: unknown): unknown {
  if (error instanceof Error && 'code' in error) return error.code
  return undefined
}

beforeAll(async () => {
  vi.stubGlobal('window', {
    __ModuleLoader__: {
      load(options: {
        id: string
        factory: (require: (name: string) => unknown) => unknown
      }): void {
        options.factory((name) => {
          if (name === 'react') return fakeReact
          throw new Error(`client part 只允许 require('react')，收到 ${name}`)
        })
      },
    },
  })
  await import('../src/client/parts/zzzz-register.ts')
})

afterEach(() => {
  runCleanups()
  effectsEnabled = true
  resetRender()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

interface WorkbenchDictionary {
  readonly 'nav.overview': string
  readonly 'nav.label': string
}

function isWorkbenchDictionary(value: unknown): value is WorkbenchDictionary {
  if (typeof value !== 'object' || value === null) return false
  if (!('nav.overview' in value) || !('nav.label' in value)) return false
  return typeof value['nav.overview'] === 'string' && typeof value['nav.label'] === 'string'
}

function requireWorkbenchDictionary(value: unknown): WorkbenchDictionary {
  if (!isWorkbenchDictionary(value)) throw new Error('字典缺少工作台导航条目')
  return value
}

describe('part-03 dictionaries and constants', () => {
  it('merges the workbench dictionaries into both locales', () => {
    initDictionaries()
    const zhDictionary = requireWorkbenchDictionary(zh)
    const enDictionary = requireWorkbenchDictionary(en)
    expect(zhDictionary['nav.overview']).toBe('总览')
    expect(enDictionary['nav.overview']).toBe('Overview')
    expect(enDictionary['nav.label']).toBe('Forge pages')
    expect(Object.keys(workbenchEn).length).toBeGreaterThan(100)
    expect(CONVERSATION_CSS).toContain('.flb-conversation')
    expect(CONVERSATION_CSS).toContain('@media (max-width:420px)')
    expect(CONVERSATION_CSS).toContain('overflow-x:hidden')
    expect(REQUIREMENT_TONES['awaiting_clarification']).toBe('warn')
    expect(TASK_TONES['delivered']).toBe('success')
    expect(ISSUE_TONES['blocking']).toBe('error')
  })
})

describe('part-03 flow node definition', () => {
  it('matches one event type and falls back through the identity chain', () => {
    const definition = flowNodeDefinition('forgeloop-plan', 'plugin:forgeloop/plan')
    expect(definition.kind).toBe('forgeloop-plan')
    expect(definition.target).toBe('chat')
    expect(definition.match({ type: 'other', seq: 1, data: {} })).toBeNull()
    expect(
      definition.match({ type: 'plugin:forgeloop/plan', seq: 3, data: { eventId: 'event-1' } }),
    ).toEqual({ id: 'event-1', role: 'start' })
    expect(
      definition.match({ type: 'plugin:forgeloop/plan', seq: 3, data: { reqId: 'req-1' } }),
    ).toEqual({ id: 'req-1', role: 'start' })
    expect(definition.match({ type: 'plugin:forgeloop/plan', seq: 7, data: { seq: 7 } })).toEqual({
      id: '7',
      role: 'start',
    })
    expect(definition.match({ type: 'plugin:forgeloop/plan', seq: 8 })).toEqual({
      id: 'unidentified',
      role: 'start',
    })
  })

  it('starts and updates from the matched event and builds a visible node', () => {
    const definition = flowNodeDefinition('forgeloop-plan', 'plugin:forgeloop/plan')
    const event = { type: 'plugin:forgeloop/plan', seq: 2, data: { reqId: 'req-1' } }
    expect(definition.start({}, { event })).toEqual({ reqId: 'req-1' })
    expect(definition.update({}, { event })).toEqual({ reqId: 'req-1' })
    expect(definition.start({}, { event: { type: 'plugin:forgeloop/plan', seq: 2 } })).toEqual({})
    expect(definition.update({}, { event: { type: 'plugin:forgeloop/plan', seq: 2 } })).toEqual({})
    expect(definition.buildViewNode({})).toBeNull()
    expect(
      definition.buildViewNode({
        key: 'conversation:1',
        id: 'node-1',
        start: { event: { type: 'plugin:forgeloop/plan', seq: 9 }, location: { line: 2 } },
        state: { phase: 'ready' },
      }),
    ).toEqual({
      key: 'conversation:1',
      kind: 'forgeloop-plan',
      id: 'node-1',
      target: 'chat',
      anchorSeq: 9,
      location: { line: 2 },
      visibility: 'visible',
      groupTree: 'turn',
      data: { phase: 'ready' },
    })
    expect(
      definition.buildViewNode({
        key: 'conversation:1',
        id: 'node-1',
        start: { event: { type: 'plugin:forgeloop/plan', seq: 9 } },
      }),
    ).toMatchObject({ data: {} })
  })

  it('lists the eight registered flow nodes in order', () => {
    expect(FLOW_NODES.map((node) => node.key)).toEqual([
      'forgeloop-intake',
      'forgeloop-analysis',
      'forgeloop-error',
      'forgeloop-clarification',
      'forgeloop-answer',
      'forgeloop-plan',
      'forgeloop-stage',
      'forgeloop-dialogue',
    ])
    expect(FLOW_NODES.map((node) => node.definition.kind)).toEqual([
      'forgeloop-intake',
      'forgeloop-analysis',
      'forgeloop-error',
      'forgeloop-clarification',
      'forgeloop-answer',
      'forgeloop-plan',
      'forgeloop-stage',
      'forgeloop-dialogue',
    ])
    expect(FLOW_NODES.every((node) => typeof node.component === 'function')).toBe(true)
  })
})

describe('part-03 conversation primitives', () => {
  it('wraps children in a conversation block with the shared styles', () => {
    const tree = conversationMessage('analysis', 'child')
    if (!isVNode(tree)) throw new Error('会话块不是 VNode')
    expect(tree.type).toBe('div')
    expect(tree.props['className']).toBe('flb-conversation')
    expect(tree.props['data-kind']).toBe('analysis')
    expect(tree.children).toHaveLength(2)
    const style = tree.children[0]
    expect(isVNode(style) && style.type).toBe('style')
    expect(isVNode(style) && style.children[0]).toBe(CONVERSATION_CSS)
    expect(tree.children[1]).toBe('child')
  })

  it('renders optional bodies, meta lines and details', () => {
    expect(conversationBody('')).toBeNull()
    const body = conversationBody('hello')
    expect(isVNode(body) && body.type).toBe('p')
    expect(isVNode(body) && body.props['className']).toBe('flb-conversation-text')
    expect(textOf(body)).toBe('hello')
    expect(conversationMeta('')).toBeNull()
    const meta = conversationMeta('meta')
    expect(isVNode(meta) && meta.props['className']).toBe('flb-conversation-meta')
    expect(textOf(meta)).toBe('meta')
    const details = conversationDetails('More', 'inner')
    expect(details.type).toBe('details')
    expect(textOf(details)).toContain('More')
    expect(textOf(details)).toContain('inner')
  })

  it('renders list items only for non-empty arrays', () => {
    expect(listItems('Scope', undefined, 'scope')).toBeNull()
    expect(listItems('Scope', 'not-a-list', 'scope')).toBeNull()
    expect(listItems('Scope', [], 'scope')).toBeNull()
    const list = listItems('Scope', ['a', 2], 'scope')
    expect(isVNode(list) && list.type).toBe('section')
    expect(isVNode(list) && list.props['key']).toBe('scope')
    expect(textOf(list)).toContain('Scope')
    expect(textOf(list)).toContain('a')
    expect(textOf(list)).toContain('2')
  })
})

describe('part-03 chat node views', () => {
  it('selects the intake copy by status and revision outcome', () => {
    expect(textOf(IntakeNodeView({ t }))).toContain('node.intake.status')
    expect(textOf(IntakeNodeView({ t, node: { data: { status: 'duplicate' } } }))).toContain(
      'node.intake.duplicate',
    )
    expect(
      textOf(
        IntakeNodeView({
          t,
          node: { data: { document: { outcome: 'revised' } } },
        }),
      ),
    ).toContain('node.intake.revised')
  })

  it('renders problem analysis with prototypes, lists and model metadata', () => {
    const message = AnalysisNodeView({
      t,
      node: {
        data: {
          inputKind: 'problem',
          problem: { phenomenon: 'Phenomenon', fixCriteria: 'Fix criteria' },
          reqId: 'req-1',
          analysisVersion: 2,
          requirementVersion: 3,
          prototype: { status: 'executed' },
          scope: ['scope'],
          scenarios: ['scenario'],
          businessRules: ['rule'],
          exceptions: ['exception'],
          nonGoals: ['non-goal'],
          acceptanceCriteria: ['acceptance'],
          clarifications: [{ questionId: 'Q1', text: 'question' }],
          model: 'model-a',
          promptVersion: 'v1',
        },
      },
    })
    const text = textOf(message)
    expect(text).toContain('node.analysis.problemIntro')
    expect(text).toContain('Phenomenon')
    expect(text).toContain('Fix criteria')
    expect(text).toContain('kind.problem')
    expect(text).toContain('node.intake.req(reqId=req-1)')
    expect(text).toContain('node.analysis.version(analysisVersion=2,requirementVersion=3)')
    expect(text).toContain('detail.prototypeExecuted')
    expect(text).toContain('node.analysis.scopeList')
    expect(text).toContain('node.analysis.meta(model=model-a,promptVersion=v1)')
  })

  it('renders requirement analysis from the goal and every prototype state', () => {
    const base = {
      t,
      node: {
        data: {
          inputKind: 'requirement',
          goal: 'Goal text',
          requirementVersion: 1,
          prototype: { status: 'pending' },
          promptVersion: 'v2',
        },
      },
    }
    const text = textOf(AnalysisNodeView(base))
    expect(text).toContain('node.analysis.title')
    expect(text).toContain('Goal text')
    expect(text).toContain('kind.requirement')
    expect(text).toContain('detail.prototypePending')
    expect(text).toContain('node.analysis.meta(model=—,promptVersion=v2)')

    const notApplicable = textOf(
      AnalysisNodeView({
        t,
        node: { data: { prototype: { status: 'not_applicable' } } },
      }),
    )
    expect(notApplicable).toContain('detail.prototypeNotApplicable')
    const unknown = AnalysisNodeView({
      t,
      node: { data: { prototype: { status: 'unknown' } } },
    })
    expect(textOf(unknown)).not.toContain('node.analysis.prototype')

    const empty = textOf(AnalysisNodeView({ t }))
    expect(empty).toContain('kind.requirement')
    expect(empty).not.toContain('node.analysis.meta')
  })

  it('fills the analysis version and model fallbacks when metadata is partial', () => {
    const text = textOf(
      AnalysisNodeView({
        t,
        node: {
          data: { analysisVersion: 2, model: 'model-a', prototype: { status: 'pending' } },
        },
      }),
    )
    expect(text).toContain('node.analysis.version(analysisVersion=2,requirementVersion=0)')
    expect(text).toContain('node.analysis.meta(model=model-a,promptVersion=—)')
  })

  it('selects the error title and only shows requirement details when known', () => {
    const analysis = textOf(
      ErrorNodeView({ t, node: { data: { kind: 'analysis', message: 'bad', reqId: 'req-1' } } }),
    )
    expect(analysis).toContain('node.error.analysisTitle')
    expect(analysis).toContain('bad')
    expect(analysis).toContain('node.error.req(reqId=req-1)')
    const review = textOf(ErrorNodeView({ t, node: { data: { kind: 'review' } } }))
    expect(review).toContain('node.error.reviewTitle')
    const generic = textOf(ErrorNodeView({ t }))
    expect(generic).toContain('node.error.title')
    expect(generic).not.toContain('node.error.details')
  })

  it('renders clarification questions and the answer receipt', () => {
    const clarification = ClarificationNodeView({
      t,
      node: { data: { questions: [{ questionId: 'Q1', text: 'clarify' }], reqId: 'req-1' } },
    })
    const text = textOf(clarification)
    expect(text).toContain('node.clarification.title')
    expect(text).toContain('node.clarification.questions')
    expect(text).toContain('node.intake.req(reqId=req-1)')
    expect(textOf(ClarificationNodeView({ t }))).toContain('node.clarification.title')
    expect(textOf(AnswerNodeView({ t }))).toContain('node.answer.title')
  })

  it('renders a dialogue receipt with its answer and evidence, and degrades without data', () => {
    const query = DialogueNodeView({
      t,
      node: {
        data: {
          shape: 'query',
          text: '测试环境现在跑哪一版？',
          answer: '「订单导出」当前为 说明就绪',
          evidence: {
            reqId: 'req-1',
            status: 'specified',
            version: 2,
            recordedAt: '2026-12-04T10:00:00Z',
          },
        },
      },
    })
    const text = textOf(query)
    expect(text).toContain('「订单导出」当前为 说明就绪')
    expect(text).toContain('specified')
    expect(text).toContain('node.dialogue.query')
    expect(text).toContain('node.intake.req(reqId=req-1)')
    expect(text).toContain('v2')

    const missing = textOf(
      DialogueNodeView({
        t,
        node: {
          data: { shape: 'query', answer: 'no reading', evidence: { missing: ['runtime'] } },
        },
      }),
    )
    expect(missing).toContain('node.dialogue.missing')
    expect(missing).toContain('runtime')

    expect(textOf(DialogueNodeView({ t }))).not.toBe('')
    if (!isVNode(query)) throw new Error('对话回执不是会话块')
    expect(query.props['data-kind']).toBe('receipt')
  })

  it('labels every dialogue shape so a receipt never reads as a query by default', () => {
    for (const [shape, key] of [
      ['query', 'node.dialogue.query'],
      ['discussion', 'node.dialogue.discussion'],
      ['compound', 'node.dialogue.compound'],
      ['statement', 'node.dialogue.statement'],
    ] as const) {
      const text = textOf(
        DialogueNodeView({
          t,
          node: { data: { shape, answer: 'outcome', evidence: { reqId: 'req-1' } } },
        }),
      )
      expect(text, shape).toContain(key)
    }
    const unknown = DialogueNodeView({
      t,
      node: { data: { shape: 'unexpected', answer: 'outcome', evidence: { version: 0 } } },
    })
    expect(textOf(unknown)).toContain('node.dialogue.statement')
  })
})

describe('part-03 background stage update', () => {
  const stageData = {
    reqId: 'req-2',
    title: 'second requirement',
    stage: 'developing',
    previousStage: 'approved',
    at: '2026-12-10T02:00:00.000Z',
  }

  it('shows the requirement identity and actual stage as a background update', () => {
    const tree = StageNodeView({ t, node: { data: stageData } })
    if (!isVNode(tree)) throw new Error('后台进展不是会话块')
    expect(tree.props['data-kind']).toBe('plan-progress')
    const text = textOf(tree)
    expect(text).toContain('chat.backgroundUpdate')
    expect(text).toContain('node.intake.req(reqId=req-2)')
    expect(text).toContain('stage=developing')
    expect(text).toContain('previousStage=approved')
    expect(text).toContain('chat.backgroundUpdateHint')
  })

  it('degrades without a stage instead of pretending to be a reply', () => {
    const tree = StageNodeView({ t, node: { data: { reqId: 'req-3' } } })
    if (!isVNode(tree)) throw new Error('后台进展不是会话块')
    expect(tree.props['data-kind']).toBe('plan-progress')
    expect(textOf(tree)).toContain('req-3')
  })
})

describe('part-03 plan node view', () => {
  const planData = {
    reqId: 'req-1',
    planVersion: 2,
    requirementVersion: 1,
    technicalSolution: { summary: 'solution summary', approach: 'step by step', risks: ['risk'] },
    tasks: [
      {
        taskId: 't1',
        reqId: 'req-1',
        planVersion: 2,
        state: 'pending',
        goal: 'task one',
        verification: true,
        files: ['a.ts'],
        dependsOn: ['t0'],
      },
      {
        taskId: 't2',
        reqId: 'req-1',
        planVersion: 2,
        state: 'pending',
        goal: 'task two',
        dependsOn: [],
        files: [],
      },
    ],
  }

  const acceptedDetail = {
    reqId: 'req-1',
    status: 'accepted',
    approval: 'owner',
    planReview: { verdict: 'pass', summary: 'reviewed', blocking: ['review-block'] },
    verification: {
      verdict: 'pass',
      fresh: true,
      summary: 'verified',
      scenarios: [{ scenario: 'happy', status: 'pass' }],
      blocking: ['verify-block'],
    },
    candidate: { sha256: 'candidate-sha' },
  }

  it('renders the plan summary, tasks, review and verification details', () => {
    resetRender()
    queueStates(acceptedDetail, false, '')
    const tree = PlanNodeView({ t, node: { data: planData } })
    const text = textOf(tree)
    expect(text).toContain('node.plan.summary(count=2)')
    expect(text).toContain('solution summary')
    expect(text).toContain('node.plan.risks')
    expect(text).toContain('task one')
    expect(text).toContain('node.plan.verification')
    expect(text).toContain('node.plan.files · a.ts')
    expect(text).toContain('node.plan.depends · t0')
    expect(text).toContain('node.plan.review')
    expect(text).toContain('detail.verdict.pass')
    expect(text).toContain('reviewed')
    expect(text).toContain('review-block')
    expect(text).toContain('node.plan.verificationState')
    expect(text).toContain('detail.verificationFresh')
    expect(text).toContain('node.plan.candidate · candidate-sha')
    expect(text).toContain('detail.scenarios')
    expect(text).toContain('happy（pass）')
    expect(actionButton(tree)).toBeUndefined()
  })

  it('reports missing verification once the plan detail is loaded', () => {
    resetRender()
    queueStates({ status: 'specified' }, false, '')
    const text = textOf(PlanNodeView({ t, node: { data: { reqId: 'req-1' } } }))
    expect(text).toContain('node.plan.verificationMissing')
    expect(text).not.toContain('node.plan.candidate')
    expect(text).not.toContain('node.plan.review')
  })

  it('renders an empty plan without task, review or verification blocks', () => {
    resetRender()
    const tree = PlanNodeView({ t })
    const text = textOf(tree)
    expect(text).toContain('node.plan.title')
    expect(text).not.toContain('node.plan.summary')
    expect(text).not.toContain('node.plan.review')
    expect(text).not.toContain('node.plan.verificationMissing')
    expect(text).not.toContain('node.plan.candidate')
    expect(actionButton(tree)).toBeUndefined()
  })

  it('renders stale verification with blocking findings and a message', () => {
    resetRender()
    queueStates(
      {
        status: 'specified',
        approval: 'owner',
        verification: { verdict: 'fail', fresh: false, blocking: ['stale-block'] },
      },
      false,
      'saved note',
    )
    const tree = PlanNodeView({ t, node: { data: { reqId: 'req-1' } } })
    const text = textOf(tree)
    expect(text).toContain('node.plan.verificationState')
    expect(text).toContain('detail.verdict.fail')
    expect(text).toContain('detail.verificationStale')
    expect(text).toContain('stale-block')
    expect(text).toContain('saved note')
    expect(actionButton(tree)?.props['disabled']).toBe(false)
    expect(textOf(actionButton(tree))).toBe('node.plan.stop')
  })

  it('marks the stop action busy and hides it for an accepted or unapproved plan', () => {
    resetRender()
    queueStates({ status: 'specified', approval: 'owner' }, true, '')
    const busy = PlanNodeView({ t, node: { data: { reqId: 'req-1' } } })
    expect(textOf(actionButton(busy))).toBe('node.plan.busy')
    expect(actionButton(busy)?.props['disabled']).toBe(true)

    resetRender()
    queueStates({ status: 'accepted', approval: 'owner' }, false, '')
    expect(actionButton(PlanNodeView({ t, node: { data: { reqId: 'req-1' } } }))).toBeUndefined()

    resetRender()
    queueStates({ status: 'specified' }, false, '')
    expect(actionButton(PlanNodeView({ t, node: { data: { reqId: 'req-1' } } }))).toBeUndefined()
  })

  it('requests a stop and refreshes the plan detail afterwards', async () => {
    resetRender()
    queueStates({ status: 'specified', approval: 'owner', reqId: 'req-1' }, false, '')
    const fetcher = installFetch((body) => {
      if (body['endpoint'] === 'stop') return jsonResponse({ stopped: true })
      return jsonResponse({ status: 'accepted', reqId: 'req-1' })
    })
    const tree = PlanNodeView({ t, node: { data: { reqId: 'req-1' } } })
    await clickButton(actionButton(tree))
    await flushPromises()
    expect(fetcher.calls).toBe(2)
    expect(renderedSetters[1]).toHaveBeenCalledWith(true)
    expect(renderedSetters[1]).toHaveBeenLastCalledWith(false)
    expect(renderedSetters[2]).toHaveBeenCalledWith('node.plan.stopped')
    expect(renderedSetters[0]).toHaveBeenCalledWith({ status: 'accepted', reqId: 'req-1' })
  })

  it('reports the reader error when the stop request fails', async () => {
    resetRender()
    queueStates({ status: 'specified', approval: 'owner' }, false, '')
    installFetch(() => failedResponse({ message: 'request exploded', code: 'E_STOP' }))
    const tree = PlanNodeView({ t, node: { data: { reqId: 'req-1' } } })
    await clickButton(actionButton(tree))
    await flushPromises()
    expect(renderedSetters[1]).toHaveBeenCalledWith(true)
    expect(renderedSetters[1]).toHaveBeenLastCalledWith(false)
    expect(renderedSetters[2]).toHaveBeenCalledWith('request exploded')
  })

  it('ignores the stop click while a request is already busy', async () => {
    resetRender()
    queueStates({ status: 'specified', approval: 'owner' }, true, '')
    const fetcher = installFetch(() => jsonResponse({}))
    const tree = PlanNodeView({ t, node: { data: { reqId: 'req-1' } } })
    await clickButton(actionButton(tree))
    await flushPromises()
    expect(fetcher.calls).toBe(0)
    expect(renderedSetters[1]).not.toHaveBeenCalled()
  })

  it('loads the detail of the current plan on mount', async () => {
    resetRender()
    queueStates(null, false, '')
    installFetch(() => jsonResponse({ status: 'accepted', reqId: 'req-1' }))
    PlanNodeView({ t, sessionId: 'session-1', node: { data: { reqId: 'req-1' } } })
    await flushPromises()
    expect(renderedSetters[0]).toHaveBeenCalledWith({ status: 'accepted', reqId: 'req-1' })
  })

  it('reports a failed detail load in the plan status line', async () => {
    resetRender()
    queueStates(null, false, '')
    installFetch(() => failedResponse({ message: 'detail exploded' }))
    PlanNodeView({ t, sessionId: 'session-1', node: { data: { reqId: 'req-1' } } })
    await flushPromises()
    expect(renderedSetters[2]).toHaveBeenCalledWith('detail exploded')
  })

  it('does not apply a detail response after the view unmounted', async () => {
    resetRender()
    queueStates(null, false, '')
    let settle: ((response: Response) => void) | undefined
    installFetch(
      () =>
        new Promise<Response>((resolve) => {
          settle = resolve
        }),
    )
    PlanNodeView({ t, sessionId: 'session-1', node: { data: { reqId: 'req-1' } } })
    runCleanups()
    if (settle) settle(jsonResponse({ status: 'accepted' }))
    await flushPromises()
    expect(renderedSetters[0]).not.toHaveBeenCalled()
  })

  it('does not report a late failure after the view unmounted', async () => {
    resetRender()
    queueStates(null, false, '')
    let fail: ((reason: Error) => void) | undefined
    installFetch(
      () =>
        new Promise<Response>((_resolve, reject) => {
          fail = reject
        }),
    )
    PlanNodeView({ t, sessionId: 'session-1', node: { data: { reqId: 'req-1' } } })
    runCleanups()
    if (fail) fail(new Error('late failure'))
    await flushPromises()
    expect(renderedSetters[2]).not.toHaveBeenCalled()
  })

  it('polls the detail while the plan is executing', async () => {
    vi.useFakeTimers()
    resetRender()
    queueStates({ status: 'executing' }, false, '')
    const fetcher = installFetch(() => jsonResponse({ status: 'executing' }))
    PlanNodeView({ t, sessionId: 'session-1', node: { data: { reqId: 'req-1' } } })
    await vi.advanceTimersByTimeAsync(3000)
    expect(fetcher.calls).toBeGreaterThanOrEqual(2)
    runCleanups()
  })

  it('polls the detail while the plan is approved', () =>
    asyncResult(() => {
      resetRender()
      queueStates({ status: 'approved' }, false, '')
      const fetcher = installFetch(() => jsonResponse({ status: 'approved' }))
      PlanNodeView({ t, sessionId: 'session-1', node: { data: { reqId: 'req-1' } } })
      expect(fetcher.calls).toBe(1)
      expect(cleanups.length).toBeGreaterThanOrEqual(2)
    }))

  it('skips the detail load without a requirement id or session id', () => {
    resetRender()
    const fetcher = installFetch(() => jsonResponse({}))
    PlanNodeView({ t })
    PlanNodeView({ t, sessionId: 'session-1' })
    PlanNodeView({ t, node: { data: { reqId: 'req-1' } } })
    expect(fetcher.calls).toBe(0)
  })
})

describe('part-03 chips, stamp and time', () => {
  it('labels statuses with translated copy or the raw status', () => {
    expect(statusLabel((key) => (key === 'status.specified' ? '已细化' : key), 'specified')).toBe(
      '已细化',
    )
    expect(statusLabel((key) => key, 'legacy')).toBe('legacy')
    expect(statusLabel((key) => key, '')).toBe('—')
  })

  it('never shows a plan review as passed without a verdict', () => {
    const missing = planReviewChip(t, null)
    expect(isVNode(missing) && missing.props['tone']).toBe('warn')
    expect(textOf(missing)).toContain('requirement.planReviewMissing')
    const passed = planReviewChip(t, { verdict: 'pass' })
    expect(isVNode(passed) && passed.props['tone']).toBe('success')
    const failed = planReviewChip(t, { verdict: 'fail' })
    expect(isVNode(failed) && failed.props['tone']).toBe('error')
    expect(textOf(failed)).toContain('requirement.planReviewBlocked')
  })

  it('distinguishes missing, stale and fresh verification', () => {
    expect(textOf(verificationChip(t, undefined))).toContain('requirement.verificationMissing')
    const blocked = verificationChip(t, { verdict: 'fail' })
    expect(isVNode(blocked) && blocked.props['tone']).toBe('error')
    expect(textOf(blocked)).toContain('requirement.verificationBlocked')
    const stale = verificationChip(t, { verdict: 'pass', fresh: false })
    expect(isVNode(stale) && stale.props['tone']).toBe('warn')
    expect(textOf(stale)).toContain('requirement.verificationStale')
    const fresh = verificationChip(t, { verdict: 'pass', fresh: true })
    expect(isVNode(fresh) && fresh.props['tone']).toBe('success')
    expect(textOf(fresh)).toContain('requirement.verificationPassed')
  })

  it('renders build identity and distinguishes matching sources', () => {
    expect(textOf(BuildStamp({ t }))).toContain('build.missing')
    expect(textOf(BuildStamp({ t, build: { version: '' } }))).toContain('build.missing')
    const plain = BuildStamp({ t, build: { version: '1.2.3' } })
    expect(textOf(plain)).toContain('build.version(version=1.2.3)')
    expect(findElement(plain, (element) => element.props['tone'] === 'success')).toBeUndefined()
    const matching = BuildStamp({
      t,
      build: {
        version: '1.2.3',
        startedAt: '2026-01-02T03:04:05.000Z',
        clientSha256: '0123456789abcdef0123456789abcdef',
        sourceMatches: 'match',
      },
    })
    const matchText = textOf(matching)
    expect(matchText).toContain('build.started')
    expect(matchText).toContain('build.client')
    expect(matchText).toContain('0123456789abcdef…')
    const matchChip = findElement(matching, (element) => element.props['tone'] === 'success')
    expect(matchChip).toBeDefined()
    const mismatch = BuildStamp({
      t,
      build: {
        version: '1.2.3',
        startedAt: 'not-a-date',
        sourceMatches: 'mismatch',
        sourceClientSha256: 'fedcba9876543210fedcba9876543210',
      },
    })
    expect(textOf(mismatch)).toContain('build.sourceMismatch')
    expect(textOf(mismatch)).toContain('build.sourceSha(sha=fedcba9876543210…')
    expect(findElement(mismatch, (element) => element.props['tone'] === 'warn')).toBeDefined()
    const mismatchWithoutSha = BuildStamp({
      t,
      build: { version: '1.2.3', sourceMatches: 'mismatch' },
    })
    expect(textOf(mismatchWithoutSha)).toContain('build.sourceMismatch')
    expect(textOf(mismatchWithoutSha)).not.toContain('build.sourceSha')
    const unknown = BuildStamp({ t, build: { version: '1.2.3', sourceMatches: 'unknown' } })
    expect(
      findElement(
        unknown,
        (element) => element.props['tone'] === 'success' || element.props['tone'] === 'warn',
      ),
    ).toBeUndefined()
  })

  it('formats times and keeps unparsable input visible', () => {
    expect(formatTime('')).toBe('—')
    expect(formatTime(0)).toBe('—')
    expect(formatTime('not-a-time')).toBe('not-a-time')
    expect(formatTime('2026-01-02T03:04:05.000Z')).not.toBe('—')
  })
})

describe('part-03 reader', () => {
  it.each([null, {}, { snapshot: { availability: 'missing' } }, { snapshot: null, history: {} }])(
    'rejects a successful envelope with incomplete metrics data',
    async (value) => {
      installFetch(() => jsonResponse(value))
      await expect(createReader(t, 'session-1').reliability({})).rejects.toThrow(
        'error.request：reliability',
      )
    },
  )

  it('guards every endpoint and returns the envelope value', async () => {
    const bodies: Record<string, unknown>[] = []
    const metrics = { snapshot: { availability: 'missing' }, history: { architecture: [] } }
    installFetch((body) => {
      bodies.push(body)
      return jsonResponse(body['endpoint'] === 'reliability' ? metrics : { marked: true })
    })
    const reader = createReader(t, 'session-1')
    const expected = { marked: true }
    await expect(reader.read('raw')).resolves.toEqual(expected)
    await expect(reader.detail({ reqId: 'req-1' })).resolves.toEqual(expected)
    await expect(reader.execution({})).resolves.toEqual(expected)
    await expect(reader.task({})).resolves.toEqual(expected)
    await expect(reader.session({})).resolves.toEqual(expected)
    await expect(reader.board({})).resolves.toEqual(expected)
    await expect(reader.queue({})).resolves.toEqual(expected)
    await expect(reader.attention({})).resolves.toEqual(expected)
    await expect(reader.ops({})).resolves.toEqual(expected)
    await expect(reader.opsDetail({})).resolves.toEqual(expected)
    await expect(reader.reliability({})).resolves.toEqual(metrics)
    await expect(reader.product({})).resolves.toEqual(expected)
    await expect(reader.library({})).resolves.toEqual(expected)
    await expect(reader.libraryEntry({})).resolves.toEqual(expected)
    await expect(reader.libraryRebuildStatus({})).resolves.toEqual(expected)
    await expect(reader.libraryRebuildRun({})).resolves.toEqual(expected)
    await expect(reader.libraryRebuildCancel({})).resolves.toEqual(expected)
    await expect(reader.libraryRebuildConfirm({})).resolves.toEqual(expected)
    await expect(reader.retry({})).resolves.toEqual(expected)
    expect(bodies.map((body) => body['endpoint'])).toEqual([
      'raw',
      'detail',
      'execution',
      'task',
      'session',
      'board',
      'queue',
      'attention',
      'ops',
      'ops-detail',
      'reliability',
      'product',
      'library',
      'library-entry',
      'library-rebuild-status',
      'library-rebuild-run',
      'library-rebuild-cancel',
      'library-rebuild-confirm',
      'retry',
    ])
    expect(bodies.every((body) => body['sessionId'] === 'session-1')).toBe(true)
  })

  it('omits the session id and signal when the caller has none', async () => {
    const captured = capturedInit(() => jsonResponse({}))
    const reader = createReader(t, undefined)
    await reader.detail({ reqId: 'req-1' })
    expect(captured.init?.body).toBe(JSON.stringify({ endpoint: 'detail', reqId: 'req-1' }))
    expect(captured.init).not.toHaveProperty('signal')
  })

  it('forwards the abort signal when one is provided', async () => {
    const controller = new AbortController()
    const captured = capturedInit(() => jsonResponse({}))
    const reader = createReader(t, 'session-1')
    await reader.read('detail', {}, controller.signal)
    expect(captured.init?.signal).toBe(controller.signal)
  })

  it('reports the server error message and code on HTTP failure', async () => {
    installFetch(() => failedResponse({ message: 'server exploded', code: 'E_SERVER' }))
    const error = await rejectionOf(() => createReader(t, 's').read('detail'))
    expect(errorMessage(error)).toBe('server exploded')
    expect(errorCode(error)).toBe('E_SERVER')
  })

  it('falls back to the status message when the failure body is unreadable', async () => {
    const mock = vi.fn(() => new Response('not-json', { status: 502 }))
    vi.stubGlobal('fetch', mock)
    const error = await rejectionOf(() => createReader(t, undefined).read('board'))
    expect(errorMessage(error)).toBe('error.request（HTTP 502）')
    expect(errorCode(error)).toBeUndefined()
  })

  it('throws when the envelope reports failure', async () => {
    installFetch(() => failedResponse({ message: 'envelope failed' }))
    const error = await rejectionOf(() => createReader(t, undefined).read('board'))
    expect(errorMessage(error)).toBe('envelope failed')
    expect(errorCode(error)).toBeUndefined()
  })

  it('throws the generic request error for non-object payloads', async () => {
    installFetch(() => Response.json([{ ok: true }]))
    const arrayError = await rejectionOf(() => createReader(t, undefined).read('board'))
    expect(errorMessage(arrayError)).toBe('error.request')
    installFetch(() => Response.json(null))
    const nullError = await rejectionOf(() => createReader(t, undefined).read('board'))
    expect(errorMessage(nullError)).toBe('error.request')
  })

  it('throws when an endpoint returns the wrong shape', async () => {
    installFetch(() => jsonResponse(7))
    const error = await rejectionOf(() => createReader(t, undefined).detail({}))
    expect(errorMessage(error)).toBe('error.request：detail')
    installFetch(() => jsonResponse([]))
    const listError = await rejectionOf(() => createReader(t, undefined).library({}))
    expect(errorMessage(listError)).toBe('error.request：library')
  })

  it('falls back without a code when the error body is not an object', async () => {
    installFetch(() => Response.json({ ok: false, error: 'plain' }))
    const error = await rejectionOf(() => createReader(t, undefined).read('ops'))
    expect(errorMessage(error)).toBe('error.request')
    expect(errorCode(error)).toBeUndefined()
    installFetch(() => Response.json({ ok: false, error: {} }))
    const empty = await rejectionOf(() => createReader(t, undefined).read('ops'))
    expect(errorMessage(empty)).toBe('error.request')
    expect(errorCode(empty)).toBeUndefined()
  })

  it('reports requirement and task details through the guarded endpoints', async () => {
    installFetch(() => jsonResponse({ task: { taskId: 't1' } }))
    const reader = createReader(t, 'session-1')
    await expect(reader.task({ taskId: 't1' })).resolves.toEqual({ task: { taskId: 't1' } })
    await expect(reader.libraryEntry({ path: 'a.md' })).resolves.toEqual({
      task: { taskId: 't1' },
    })
    await expect(reader.libraryRebuildConfirm({ runId: 'r1' })).resolves.toEqual({
      task: { taskId: 't1' },
    })
  })
})

describe('part-03 board project label', () => {
  it('prefers a trimmed workspace title and falls back to the project', () => {
    const board = {
      generatedAt: '',
      requirements: [],
      summary: { requirements: 0, active: 0, tasks: 0, delivered: 0, issues: 0, blocking: 0 },
      project: 'project-key',
    }
    expect(boardProjectLabel({ ...board, workspace: { title: ' 天工 项目 ' } })).toBe(' 天工 项目 ')
    expect(boardProjectLabel({ ...board, workspace: { title: '   ' } })).toBe('project-key')
    expect(boardProjectLabel({ ...board, workspace: {} })).toBe('project-key')
    expect(boardProjectLabel(board)).toBe('project-key')
  })
})

describe('part-03 action requests', () => {
  const requirement: RequirementView = {
    reqId: 'req-1',
    status: 'executing',
    version: 1,
    planVersion: 3,
  }

  function withPrompt(value: string | null): void {
    vi.stubGlobal('window', { prompt: () => value })
  }

  it('adds the plan version for approve and build', () => {
    expect(actionRequest(t, requirement, 'approve', 's1')).toEqual({
      reqId: 'req-1',
      sessionId: 's1',
      planVersion: 3,
    })
    expect(actionRequest(t, requirement, 'build', 's1')).toEqual({
      reqId: 'req-1',
      sessionId: 's1',
      planVersion: 3,
    })
  })

  it('adds the localized reason for cancel and stop', () => {
    expect(actionRequest(t, requirement, 'cancel', 's1')).toEqual({
      reqId: 'req-1',
      sessionId: 's1',
      reason: 'action.cancelReason',
    })
    expect(actionRequest(t, requirement, 'stop', 's1')).toEqual({
      reqId: 'req-1',
      sessionId: 's1',
      reason: 'action.stopReason',
    })
  })

  it('sends only identity fields for plain actions', () => {
    expect(actionRequest(t, requirement, 'verify', 's1')).toEqual({
      reqId: 'req-1',
      sessionId: 's1',
    })
    expect(actionRequest(t, requirement, 'grant-rounds', undefined)).toEqual({
      reqId: 'req-1',
      sessionId: undefined,
    })
  })

  it('cancels deploy and budget requests when the prompt is unavailable', () => {
    vi.stubGlobal('window', undefined)
    expect(actionRequest(t, requirement, 'deploy', 's1')).toBeNull()
    expect(actionRequest(t, requirement, 'extend-budget', 's1')).toBeNull()
    vi.stubGlobal('window', { prompt: 42 })
    expect(actionRequest(t, requirement, 'deploy', 's1')).toBeNull()
    expect(actionRequest(t, requirement, 'extend-budget', 's1')).toBeNull()
    vi.stubGlobal('window', {})
    expect(actionRequest(t, requirement, 'deploy', 's1')).toBeNull()
  })

  it('trims the deploy target profile and rejects an empty one', () => {
    withPrompt('  web  ')
    expect(actionRequest(t, requirement, 'deploy', 's1')).toEqual({
      reqId: 'req-1',
      sessionId: 's1',
      targetProfile: 'web',
    })
    withPrompt('   ')
    expect(actionRequest(t, requirement, 'deploy', 's1')).toBeNull()
    withPrompt(null)
    expect(actionRequest(t, requirement, 'deploy', 's1')).toBeNull()
  })

  it('converts accepted hour ranges and unlimited markers into seconds', () => {
    const cases: Array<[string, number]> = [
      ['0.5', 1800],
      ['24', 86400],
      [' 2 ', 7200],
      ['MAX', -1],
      ['-1', -1],
    ]
    for (const [prompt, seconds] of cases) {
      withPrompt(prompt)
      expect(actionRequest(t, requirement, 'extend-budget', 's1'), prompt).toEqual({
        reqId: 'req-1',
        sessionId: 's1',
        seconds,
      })
    }
  })

  it('rejects out-of-range and non-numeric budget input', () => {
    for (const prompt of ['0.4', '24.1', 'abc', '', null]) {
      withPrompt(prompt)
      expect(actionRequest(t, requirement, 'extend-budget', 's1'), String(prompt)).toBeNull()
    }
  })

  it('maps every known endpoint to its success key', () => {
    const keys: Record<string, string> = {
      approve: 'approved',
      advance: 'advanced',
      plan: 'planned',
      verify: 'verified',
      requeue: 'requeued',
      'extend-budget': 'extendedBudget',
      'grant-rounds': 'grantedRounds',
      'retry-analysis': 'retryAnalysisQueued',
      build: 'built',
      deploy: 'deployed',
      stop: 'stopped',
      cancel: 'cancelled',
    }
    for (const [endpoint, expected] of Object.entries(keys)) {
      expect(actionSuccessKey(endpoint), endpoint).toBe(expected)
    }
    expect(actionSuccessKey('unknown')).toBe('cancelled')
    expect(actionSuccessKey('')).toBe('cancelled')
  })
})

describe('part-03 session tail rules', () => {
  it('requires the forgeloop preset', () => {
    expect(shouldRenderSessionTail(undefined, 1, 1)).toBe(false)
    expect(shouldRenderSessionTail('other', 1, 1)).toBe(false)
    expect(shouldRenderSessionTail('forgeloop', 1, 1)).toBe(true)
  })

  it('compares numeric and object turn identities with the latest turn', () => {
    expect(shouldRenderSessionTail('forgeloop', 2, 2)).toBe(true)
    expect(shouldRenderSessionTail('forgeloop', 2, 3)).toBe(false)
    expect(shouldRenderSessionTail('forgeloop', { turn: 2 }, 2)).toBe(true)
    expect(shouldRenderSessionTail('forgeloop', { turn: 2 }, 9)).toBe(false)
    expect(shouldRenderSessionTail('forgeloop', { other: 2 }, 9)).toBe(true)
    expect(shouldRenderSessionTail('forgeloop', '2', 9)).toBe(true)
    expect(shouldRenderSessionTail('forgeloop', null, 9)).toBe(true)
    expect(shouldRenderSessionTail('forgeloop', 2, undefined)).toBe(true)
  })
})

describe('part-03 clarification reply prefix', () => {
  const reqId = 'req-20261203120000-a0b4bc'
  const requirement = { reqId, version: 3 }
  const question = '需要确认范围吗？'
  const openQuestion = { reqId, status: 'open', text: question, questionId: 'Q1-2' }
  const detail = {
    reqId,
    status: 'awaiting_clarification',
    versions: [{ version: 3 }],
    analysis: { requirementVersion: 3 },
    clarificationHistory: { questions: [openQuestion] },
  }

  it('prefixes a reply with the single matching open question id', () => {
    expect(latestReplyPrefix(detail, requirement, question)).toBe(`回答 ${reqId} [Q1-2]：`)
    const versionless = {
      reqId,
      status: 'awaiting_clarification',
      clarificationHistory: { questions: [openQuestion] },
    }
    expect(latestReplyPrefix(versionless, { reqId }, question)).toBe(`回答 ${reqId} [Q1-2]：`)
  })

  it('rejects a detail that no longer matches the requirement', () => {
    expect(latestReplyPrefix({ ...detail, reqId: 'req-other' }, requirement, question)).toBe('')
    expect(latestReplyPrefix({ ...detail, status: 'executing' }, requirement, question)).toBe('')
    expect(latestReplyPrefix({ ...detail, versions: [] }, requirement, question)).toBe('')
    expect(
      latestReplyPrefix({ ...detail, versions: [{ version: 2 }] }, requirement, question),
    ).toBe('')
    expect(
      latestReplyPrefix({ ...detail, analysis: { requirementVersion: 2 } }, requirement, question),
    ).toBe('')
    expect(latestReplyPrefix(detail, { reqId, version: 4 }, question)).toBe('')
    expect(latestReplyPrefix(detail, { reqId: 'plain', version: 3 }, question)).toBe('')
    expect(latestReplyPrefix({ ...detail, clarificationHistory: {} }, requirement, question)).toBe(
      '',
    )
  })

  it('rejects zero, multiple or malformed matching questions', () => {
    expect(latestReplyPrefix(detail, requirement, '另一个问题')).toBe('')
    expect(
      latestReplyPrefix(
        { ...detail, clarificationHistory: { questions: [openQuestion, openQuestion] } },
        requirement,
        question,
      ),
    ).toBe('')
    expect(
      latestReplyPrefix(
        {
          ...detail,
          clarificationHistory: { questions: [{ ...openQuestion, status: 'answered' }] },
        },
        requirement,
        question,
      ),
    ).toBe('')
    expect(
      latestReplyPrefix(
        {
          ...detail,
          clarificationHistory: { questions: [{ ...openQuestion, questionId: 'question-1' }] },
        },
        requirement,
        question,
      ),
    ).toBe('')
    expect(
      latestReplyPrefix(
        {
          ...detail,
          clarificationHistory: { questions: [{ ...openQuestion, reqId: 'req-other' }] },
        },
        requirement,
        question,
      ),
    ).toBe('')
  })
})

describe('part-03 conversation question', () => {
  const reqId = 'req-20261203120000-a0b4bc'
  const requirement = { reqId, version: 3 }
  const question = '需要确认范围吗？'
  const matchingDetail: DetailView = {
    reqId,
    status: 'awaiting_clarification',
    versions: [{ version: 3 }],
    analysis: { requirementVersion: 3 },
    clarificationHistory: {
      questions: [{ reqId, status: 'open', text: question, questionId: 'Q1-2' }],
    },
  }

  function unavailableReaderMethod(): Promise<never> {
    return Promise.reject(new Error('reader 桩未实现'))
  }

  function readerFor(value: Error | DetailView): Reader {
    return {
      read: unavailableReaderMethod,
      detail: () =>
        asyncResult(() => {
          if (value instanceof Error) throw value
          return value
        }),
      execution: unavailableReaderMethod,
      task: unavailableReaderMethod,
      session: unavailableReaderMethod,
      board: unavailableReaderMethod,
      queue: unavailableReaderMethod,
      attention: unavailableReaderMethod,
      ops: unavailableReaderMethod,
      opsDetail: unavailableReaderMethod,
      reliability: unavailableReaderMethod,
      product: unavailableReaderMethod,
      library: unavailableReaderMethod,
      libraryEntry: unavailableReaderMethod,
      libraryRebuildStatus: unavailableReaderMethod,
      libraryRebuildRun: unavailableReaderMethod,
      libraryRebuildCancel: unavailableReaderMethod,
      libraryRebuildConfirm: unavailableReaderMethod,
      projectMigrationPlan: unavailableReaderMethod,
      projectMigrationRun: unavailableReaderMethod,
      retry: unavailableReaderMethod,
    }
  }

  function renderQuestion(reply: unknown, props: Record<string, unknown>): VNode {
    resetRender()
    queueStates(reply)
    const tree = ConversationQuestion({
      t,
      question,
      requirement,
      read: readerFor(matchingDetail),
      ...props,
    })
    if (!isVNode(tree)) throw new Error('问题视图不是 VNode')
    return tree
  }

  it('renders idle and reading states with the right label', () => {
    const idle = renderQuestion({ phase: 'idle', prefix: '' }, {})
    expect(textOf(idle)).toContain('chat.reply')
    expect(idle.children).toHaveLength(3)
    const reading = renderQuestion({ phase: 'reading', prefix: '' }, {})
    const readingButton = actionButton(reading)
    expect(textOf(readingButton)).toBe('chat.replyChecking')
    expect(readingButton?.props['disabled']).toBe(true)
  })

  it('shows status copy for changed, failed and manual replies', () => {
    const changed = renderQuestion({ phase: 'changed', prefix: '' }, {})
    expect(textOf(changed)).toContain('chat.reply.changed')
    const failed = renderQuestion({ phase: 'failed', prefix: '' }, {})
    expect(textOf(failed)).toContain('chat.reply.failed')
    const manual = renderQuestion({ phase: 'manual', prefix: '回答 req-1 [Q1-1]：' }, {})
    expect(textOf(manual)).toContain('chat.reply.manual')
    expect(textOf(manual)).toContain('回答 req-1 [Q1-1]：')
  })

  it('inserts a matching reply prefix and focuses the composer', async () => {
    const insertText = vi.fn(() => true)
    const focus = vi.fn()
    const tree = renderQuestion(
      { phase: 'idle', prefix: '' },
      {
        draftRev: 9,
        inputActions: { insertText },
      },
    )
    const trigger = {
      isConnected: true,
      closest: () => ({ querySelector: () => ({ focus }) }),
    }
    await clickButton(actionButton(tree), { currentTarget: trigger })
    expect(insertText).toHaveBeenCalledWith(`回答 ${reqId} [Q1-2]：`, {
      start: 0,
      end: 0,
      draftRev: 9,
    })
    expect(focus).toHaveBeenCalledOnce()
    expect(renderedSetters[0]).toHaveBeenCalledWith({ phase: 'reading', prefix: '' })
    expect(renderedSetters[0]).toHaveBeenLastCalledWith({
      phase: 'ready',
      prefix: `回答 ${reqId} [Q1-2]：`,
    })
  })

  it('falls back to manual copy when no composer hook is available', async () => {
    const tree = renderQuestion({ phase: 'idle', prefix: '' }, { draftRev: 9 })
    const trigger = {
      isConnected: true,
      closest: () => ({ querySelector: () => ({ focus: vi.fn() }) }),
    }
    await clickButton(actionButton(tree), { currentTarget: trigger })
    expect(renderedSetters[0]).toHaveBeenLastCalledWith({
      phase: 'manual',
      prefix: `回答 ${reqId} [Q1-2]：`,
    })
  })

  it('falls back to manual copy when insertion is rejected or the draft is not assignable', async () => {
    const insertText = vi.fn(() => false)
    const rejected = renderQuestion(
      { phase: 'idle', prefix: '' },
      { draftRev: 9, inputActions: { insertText } },
    )
    const trigger = { isConnected: true, closest: () => null }
    await clickButton(actionButton(rejected), { currentTarget: trigger })
    expect(renderedSetters[0]).toHaveBeenLastCalledWith({
      phase: 'manual',
      prefix: `回答 ${reqId} [Q1-2]：`,
    })
    const noDraft = renderQuestion({ phase: 'idle', prefix: '' }, { inputActions: { insertText } })
    await clickButton(actionButton(noDraft), { currentTarget: trigger })
    expect(insertText).toHaveBeenCalledTimes(1)
    expect(renderedSetters[0]).toHaveBeenLastCalledWith({
      phase: 'manual',
      prefix: `回答 ${reqId} [Q1-2]：`,
    })
  })

  it('reports a failed read instead of changing the reply state', async () => {
    resetRender()
    queueStates({ phase: 'idle', prefix: '' })
    const tree = ConversationQuestion({
      t,
      question,
      requirement,
      read: readerFor(new Error('detail stubbed')),
    })
    const trigger = { isConnected: true, closest: () => null }
    await clickButton(actionButton(tree), { currentTarget: trigger })
    expect(renderedSetters[0]).toHaveBeenLastCalledWith({ phase: 'failed', prefix: '' })
    expect(renderedSetters[0]).not.toHaveBeenCalledWith({
      phase: 'changed',
      prefix: '',
    })
  })

  it('reports a changed requirement when the prefix no longer applies', async () => {
    resetRender()
    queueStates({ phase: 'idle', prefix: '' })
    const tree = ConversationQuestion({
      t,
      question,
      requirement,
      read: readerFor({ ...matchingDetail, status: 'executing' }),
    })
    const trigger = { isConnected: true, closest: () => null }
    await clickButton(actionButton(tree), { currentTarget: trigger })
    expect(renderedSetters[0]).toHaveBeenLastCalledWith({ phase: 'changed', prefix: '' })
  })

  it('stops before rendering a reply when the trigger was detached', async () => {
    const insertText = vi.fn(() => true)
    const tree = renderQuestion(
      { phase: 'idle', prefix: '' },
      { draftRev: 9, inputActions: { insertText } },
    )
    const trigger = { isConnected: false, closest: () => null }
    await clickButton(actionButton(tree), { currentTarget: trigger })
    expect(insertText).not.toHaveBeenCalled()
    expect(renderedSetters[0]).toHaveBeenCalledTimes(1)
    expect(renderedSetters[0]).toHaveBeenCalledWith({ phase: 'reading', prefix: '' })
  })

  it('does not report a failure after the trigger was detached', async () => {
    resetRender()
    queueStates({ phase: 'idle', prefix: '' })
    const tree = ConversationQuestion({
      t,
      question,
      requirement,
      read: readerFor(new Error('detail stubbed')),
    })
    const trigger = { isConnected: false, closest: () => null }
    await clickButton(actionButton(tree), { currentTarget: trigger })
    expect(renderedSetters[0]).toHaveBeenCalledTimes(1)
    expect(renderedSetters[0]).toHaveBeenCalledWith({ phase: 'reading', prefix: '' })
  })
})

describe('part-03 requirements tail', () => {
  const sessionId = 'session-chat'
  const turnOrder = [1, 2]
  const useProjection = (field: string): unknown =>
    field === 'agentPreset' ? 'forgeloop' : undefined
  const useChat = (selector: (snapshot: Record<string, unknown>) => unknown): unknown =>
    selector({ timeline: { turnOrder } })

  function readyState(requirements: unknown[]): unknown {
    return { phase: 'ready', sessionId, data: { requirements } }
  }

  it('renders nothing without a session or with another preset', () => {
    resetRender()
    expect(RequirementsTail({ t })).toBeNull()
    resetRender()
    expect(RequirementsTail({ t, sessionId, useProjection: () => 'other', turn: 2 })).toBeNull()
    resetRender()
    expect(RequirementsTail({ t, sessionId })).toBeNull()
  })

  it('renders nothing while the session snapshot does not match', async () => {
    resetRender()
    queueStates({ phase: 'idle', sessionId: '', data: null })
    installFetch(() => jsonResponse({ requirements: [] }))
    expect(RequirementsTail({ t, sessionId, useProjection, useChat, turn: 2 })).toBeNull()
    await flushPromises()
  })

  it('shows background updates with each requirement identity and stage', async () => {
    resetRender()
    queueStates(
      readyState([
        {
          reqId: 'req-1',
          title: '',
          status: 'analysis_failed',
          blockedReason: 'blocked by dependency',
          goal: 'finish the work',
          clarifications: [],
        },
        { reqId: 'req-2', title: 'second', status: 'draft', clarifications: [] },
        { reqId: 'req-3', title: 'third', status: 'specified', clarifications: [] },
      ]),
    )
    installFetch(() => jsonResponse({}))
    const tree = RequirementsTail({ t, sessionId, useProjection, useChat, turn: 2 })
    if (!isVNode(tree)) throw new Error('需求进展不是会话块')
    expect(tree.props['data-kind']).toBe('plan-progress')
    const text = textOf(tree)
    expect(text).toContain('chat.backgroundUpdate')
    expect(text).toContain('chat.backgroundUpdateHint')
    expect(text).toContain('chat.backgroundProgress(reqId=req-1')
    expect(text).toContain('chat.backgroundProgress(reqId=req-2')
    expect(text).toContain('chat.backgroundProgress(reqId=req-3')
    expect(text).toContain('stage=analysis_failed')
    expect(text).toContain('stage=draft')
    expect(text).toContain('stage=specified')
    expect(text).toContain('blocked by dependency')
    expect(text).toContain('chat.seeProgress')
    expect(text).toContain('finish the work')
    await flushPromises()
  })

  it('renders a draft requirement with its identity and stage instead of folding it', async () => {
    resetRender()
    queueStates(
      readyState([{ reqId: 'req-1', title: 'draft title', status: 'draft', clarifications: [] }]),
    )
    installFetch(() => jsonResponse({}))
    const tree = RequirementsTail({ t, sessionId, useProjection, useChat, turn: 2 })
    const text = textOf(tree)
    expect(text).toContain('chat.backgroundProgress(reqId=req-1')
    expect(text).toContain('stage=draft')
    expect(text).not.toContain('blocked by dependency')
    await flushPromises()
  })

  it('does not present background updates as a reply to the current query', async () => {
    resetRender()
    queueStates(readyState([{ reqId: 'req-1', title: 'query target', status: 'developing' }]))
    installFetch(() => jsonResponse({}))
    const tree = RequirementsTail({ t, sessionId, useProjection, useChat, turn: 2 })
    if (!isVNode(tree)) throw new Error('需求进展不是会话块')
    expect(tree.props['data-kind']).toBe('plan-progress')
    const receipt = DialogueNodeView({
      t,
      node: { data: { shape: 'query', answer: 'current answer', evidence: { reqId: 'req-1' } } },
    })
    if (!isVNode(receipt)) throw new Error('对话回执不是会话块')
    expect(receipt.props['data-kind']).toBe('receipt')
    expect(receipt.props['data-kind']).not.toBe(tree.props['data-kind'])
    await flushPromises()
  })

  it('delegates pending clarifications to the clarification list', async () => {
    resetRender()
    const pending = {
      reqId: 'req-1',
      title: 'clarify title',
      version: 2,
      status: 'awaiting_clarification',
      clarifications: [{ questionId: 'Q1', text: 'text' }],
    }
    queueStates(
      readyState([
        pending,
        { reqId: 'req-2', title: 'other', status: 'draft', clarifications: [] },
      ]),
    )
    installFetch(() => jsonResponse({}))
    const tree = RequirementsTail({ t, sessionId, useProjection, useChat, turn: 2 })
    expect(isVNode(tree) && tree.type).toBe(ConversationClarifications)
    expect(isVNode(tree) && tree.props['pending']).toEqual([pending])
    await flushPromises()
  })

  it('treats a ready state without data as an empty requirement list', async () => {
    resetRender()
    queueStates({ phase: 'ready', sessionId, data: null })
    installFetch(() => jsonResponse({}))
    expect(RequirementsTail({ t, sessionId, useProjection, useChat, turn: 2 })).toBeNull()
    await flushPromises()
  })

  it('renders nothing when the session has no requirements', async () => {
    resetRender()
    queueStates(readyState([]))
    installFetch(() => jsonResponse({}))
    expect(RequirementsTail({ t, sessionId, useProjection, useChat, turn: 2 })).toBeNull()
    await flushPromises()
  })

  it('shows the unavailable receipt when the session read fails', async () => {
    resetRender()
    queueStates({ phase: 'error', sessionId, data: null })
    installFetch(() => failedResponse({ message: 'session down' }))
    const tree = RequirementsTail({ t, sessionId, useProjection, useChat, turn: 2 })
    expect(textOf(tree)).toContain('chat.progressUnavailable')
    await flushPromises()
  })

  it('ignores a non-matching turn number', () => {
    resetRender()
    queueStates(readyState([{ reqId: 'req-1', title: 'x', status: 'draft', clarifications: [] }]))
    expect(RequirementsTail({ t, sessionId, useProjection, useChat, turn: 1 })).toBeNull()
  })

  it('tolerates a session hook without a turn order', async () => {
    resetRender()
    queueStates({ phase: 'idle', sessionId: '', data: null })
    installFetch(() => jsonResponse({}))
    const useChatWithoutOrder = (
      selector: (snapshot: Record<string, unknown>) => unknown,
    ): unknown => selector({ timeline: { turnOrder: 'not-an-array' } })
    expect(
      RequirementsTail({ t, sessionId, useProjection, useChat: useChatWithoutOrder }),
    ).toBeNull()
    resetRender()
    queueStates({ phase: 'idle', sessionId: '', data: null })
    const useChatWithoutTimeline = (
      selector: (snapshot: Record<string, unknown>) => unknown,
    ): unknown => selector({})
    expect(
      RequirementsTail({ t, sessionId, useProjection, useChat: useChatWithoutTimeline }),
    ).toBeNull()
    await flushPromises()
  })
})

describe('part-03 clarification list', () => {
  const pending: readonly ItemView[] = [
    {
      reqId: 'req-1',
      title: 'clarify title',
      version: 2,
      status: 'awaiting_clarification',
      clarifications: [{ questionId: 'Q1', text: 'text question' }],
    },
  ]

  it('renders every pending question with its reply action', () => {
    const tree = ConversationClarifications({ t, pending, sessionId: 's1' })
    expect(tree.type).toBe('div')
    expect(tree.props['data-kind']).toBe('progress')
    const text = textOf(tree)
    expect(text).toContain('chat.clarify')
    expect(text).toContain('chat.newRequirement')
    const questions = findElement(tree, (element) => element.type === ConversationQuestion)
    expect(questions).toBeDefined()
    expect(questions?.props['question']).toBe('text question')
    expect(questions?.props['draftRev']).toBeUndefined()
  })

  it('falls back to the requirement id when a clarification has no title', () => {
    const tree = ConversationClarifications({
      t,
      pending: [
        {
          reqId: 'req-1',
          title: '',
          version: 2,
          status: 'awaiting_clarification',
          clarifications: [{ questionId: 'Q1', text: 'text question' }],
        },
      ],
      sessionId: 's1',
    })
    expect(textOf(tree)).toContain('chat.clarify(title=req-1)')
    const questions = findElement(tree, (element) => element.type === ConversationQuestion)
    expect(questions?.props['requirement']).toEqual({ reqId: 'req-1', version: 2 })
  })

  it('passes the current plain draft revision into each reply action', () => {
    const useInput = (selector: (input: Record<string, unknown>) => unknown): unknown =>
      selector({ phase: 'plain', draft: '', attachmentIds: [], draftRev: 4 })
    const tree = ConversationClarifications({
      t,
      pending,
      sessionId: 's1',
      inputActions: { insertText: () => true },
      useInput,
    })
    const questions = findElement(tree, (element) => element.type === ConversationQuestion)
    expect(questions?.props['draftRev']).toBe(4)
  })

  it('omits the draft revision when the composer is not empty or not plain', () => {
    const scenarios: Array<Record<string, unknown>> = [
      { phase: 'rich', draft: '', attachmentIds: [], draftRev: 4 },
      { phase: 'plain', draft: 'text', attachmentIds: [], draftRev: 4 },
      { phase: 'plain', draft: '', attachmentIds: ['a'], draftRev: 4 },
    ]
    for (const input of scenarios) {
      const useInput = (selector: (value: Record<string, unknown>) => unknown): unknown =>
        selector(input)
      const tree = ConversationClarifications({ t, pending, sessionId: 's1', useInput })
      const questions = findElement(tree, (element) => element.type === ConversationQuestion)
      expect(questions?.props['draftRev'], JSON.stringify(input)).toBeUndefined()
    }
  })
})
