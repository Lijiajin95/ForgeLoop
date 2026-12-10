import { beforeAll, describe, expect, it, vi } from 'vitest'
import { asyncResult } from './support/runtime.js'

interface Registered {
  id: string
  exports: {
    name?: string
    inject: string[]
    apply: (ctx: unknown) => void
    __components?: Record<string, (props: unknown) => unknown>
    __views?: string[]
    __actions?: {
      body: (
        t: (key: string) => string,
        requirement: { reqId: string; planVersion?: number | null },
        endpoint: string,
        sessionId: string,
      ) => Record<string, unknown> | null
      successKey: (endpoint: string) => string
    }
  }
}

interface SlotRegistration {
  name: string
  key?: string
  id?: string
  order?: number
  locale: string
  label?: () => string
  component: (props: unknown) => unknown
}

interface ConversationDefinition {
  kind: string
  target: string
  match(event: {
    type: string
    seq: number
    data: Record<string, unknown>
  }): { id: string; role: string } | null
  start(context: unknown, match: { event: unknown }): unknown
  buildViewNode(context: unknown): unknown
}

type BoardDictionaries = Record<'zh' | 'en', Record<string, string>>

const dictionaries = new Map<string, BoardDictionaries>()
const registrations: SlotRegistration[] = []
const definitions: ConversationDefinition[] = []
let registered: Registered

function boardDictionaries(): BoardDictionaries {
  const dicts = dictionaries.get('forgeloop-board')
  if (!dicts) throw new Error('forgeloop-board 字典未注册')
  return dicts
}

function registeredSlot(name: string): SlotRegistration {
  const registration = registrations.find((entry) => entry.name === name)
  if (!registration) throw new Error(`slot ${name} 未注册`)
  return registration
}

function conversationRegistration(name: string): SlotRegistration {
  const registration = registrations.find((entry) => entry.key === name || entry.id === name)
  if (!registration) throw new Error(`conversation 组件 ${name} 未注册`)
  return registration
}

function conversationDefinition(kind: string): ConversationDefinition {
  const definition = definitions.find((entry) => entry.kind === kind)
  if (!definition) throw new Error(`conversation definition ${kind} 未注册`)
  return definition
}

function interpolate(template: string, params?: Record<string, unknown>): string {
  if (!params) return template
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    Object.hasOwn(params, key) ? String(params[key]) : match,
  )
}

interface ElementNode {
  type: string | ((props: Record<string, unknown>) => unknown)
  props: Record<string, unknown>
  children: unknown[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isElementNode(value: unknown): value is ElementNode {
  return (
    isRecord(value) &&
    (typeof value['type'] === 'string' || typeof value['type'] === 'function') &&
    isRecord(value['props']) &&
    Array.isArray(value['children'])
  )
}

interface ReplyClickEvent {
  currentTarget: {
    isConnected: boolean
    closest: () => { querySelector: () => { focus: () => void } }
  }
}

function isReplyClick(value: unknown): value is (event: ReplyClickEvent) => void | Promise<void> {
  return typeof value === 'function'
}

interface FlowViewNode {
  kind: string
  data: Record<string, unknown>
  visibility: string
  groupTree: string
}

function isFlowViewNode(value: unknown): value is FlowViewNode {
  return (
    isRecord(value) &&
    typeof value['kind'] === 'string' &&
    typeof value['visibility'] === 'string' &&
    typeof value['groupTree'] === 'string' &&
    isRecord(value['data'])
  )
}

function flowViewNode(value: unknown): FlowViewNode {
  if (!isFlowViewNode(value)) throw new Error('buildViewNode 未返回会话视图节点')
  return value
}

const fakeReact = {
  createElement: (
    type: ElementNode['type'],
    props: ElementNode['props'] | null,
    ...children: unknown[]
  ): ElementNode => ({ type, props: props ?? {}, children }),
  useState: (initial: unknown) => [initial, () => {}],
  useEffect: () => {},
  useCallback: (callback: () => unknown) => callback,
  useRef: () => ({ current: null }),
}

const fakeWindow: {
  __ModuleLoader__: {
    load(options: {
      id: string
      factory: (require: (name: string) => unknown) => Registered['exports']
    }): void
  }
  prompt?: (message: string, initial?: string) => string | null
} = {
  __ModuleLoader__: {
    load(options) {
      registered = {
        id: options.id,
        exports: options.factory((name) => {
          if (name === 'react') return fakeReact
          throw new Error(`client.js 只允许 require('react')，收到 ${name}`)
        }),
      }
    },
  },
}

beforeAll(async () => {
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true })
  await import('../src/client/parts/zzzz-register.ts')

  const ctx = {
    effect: (callback: () => () => void) => {
      callback()
      return () => {}
    },
    locale: {
      register: (namespace: string, dicts: BoardDictionaries) => {
        dictionaries.set(namespace, dicts)
        return () => {}
      },
      bind: (namespace: string) => {
        const dicts: BoardDictionaries | undefined = dictionaries.get(namespace)
        return (key: string, params?: Record<string, unknown>) =>
          interpolate(dicts === undefined ? key : (dicts['zh'][key] ?? key), params)
      },
    },
    slots: {
      inject: (_key: string, callback: () => unknown) => {
        callback()
        return () => {}
      },
      register: (options: SlotRegistration, component: (props: unknown) => unknown) => {
        registrations.push({ ...options, component })
        return () => {}
      },
    },
    uiConversation: {
      events: {
        register: (definition: ConversationDefinition) => {
          definitions.push(definition)
          return () => {}
        },
      },
    },
  }
  registered.exports.apply(ctx)
})

describe('client conversation view', () => {
  it('loads as a dsh client module for the forgeloop package', () => {
    expect(registered.id).toBe('forgeloop-dsh')
    expect(registered.exports.inject).toEqual(['slots', 'locale', 'uiConversation'])
    expect(typeof registered.exports.apply).toBe('function')
  })

  it('registers the 天工 view beside 对话 and 轨迹', () => {
    const view = registeredSlot('conversation.view')
    expect(view).toBeDefined()
    expect(view.id).toBe('forgeloop')
    expect(view.order).toBe(20)
    expect(view.locale).toBe('forgeloop-board')
    const label = view.label
    if (!label) throw new Error('conversation.view 未提供 label')
    expect(label()).toBe('天工')
    expect(typeof view.component).toBe('function')
  })

  it('registers the four top-level pages in the fixed order', () => {
    expect(registered.exports.__views).toEqual(['hierarchy', 'product', 'reliability', 'ops'])
  })

  it('ships product labels in both locales', () => {
    const dicts = boardDictionaries()
    expect(dicts['zh']['nav.product']).toBe('产品')
    expect(dicts['en']['nav.product']).toBe('Product')
    for (const key of [
      'product.title',
      'product.subtitle',
      'product.loading',
      'product.empty',
      'product.topics',
      'product.status.confirmed',
      'product.status.draft',
      'product.status.superseded',
      'product.body.loading',
      'product.body.error',
      'product.body.ref',
      'product.rebuild.start',
      'product.rebuild.starting',
      'product.rebuild.progress',
      'product.rebuild.done',
      'product.rebuild.failed',
      'product.rebuild.cancelled',
      'product.rebuild.cancel',
      'product.rebuild.stage.collect',
      'product.rebuild.stage.synthesize',
      'product.rebuild.stage.review',
      'product.rebuild.stage.publish',
      'product.rebuild.current',
      'product.rebuild.process',
      'product.rebuild.process.empty',
      'product.rebuild.batch',
      'product.rebuild.batch.failed',
      'product.rebuild.confirm',
      'product.rebuild.confirming',
      'product.rebuild.confirmed',
      'product.rebuild.confirmError',
      'product.search',
      'product.searchLabel',
      'product.filter.status',
      'product.filter.current',
      'product.filter.all',
      'product.filter.topicAll',
      'product.topicsTitle',
      'product.count',
      'product.noMatch',
      'product.clear',
      'product.noTopic',
      'product.detail',
      'product.open',
    ]) {
      expect(dicts['zh'][key], key).toBeTruthy()
      expect(dicts['en'][key], key).toBeTruthy()
    }
  })

  it('ships reliability labels in both locales', () => {
    const dicts = boardDictionaries()
    expect(dicts).toBeDefined()
    expect(dicts['zh']['nav.reliability']).toBe('度量')
    expect(dicts['en']['nav.reliability']).toBe('Metrics')
    const keys = [
      'reliability.title',
      'reliability.window.all',
      'reliability.snapshot.missing',
      'reliability.value.none',
      'reliability.gates.title',
      'reliability.status.not_run',
      'reliability.coverage.title',
      'reliability.runtime.title',
      'reliability.trend.title',
      'reliability.events.title',
      'reliability.history.samples',
      'reliability.history.snapshots',
      'reliability.history.samplesMeta',
      'reliability.history.snapshotsMeta',
      'reliability.checkedAt',
      'reliability.measurement.meta',
      'reliability.measurement.current',
      'reliability.measurement.note',
      'reliability.history.measurement',
      'reliability.footnote',
    ]
    for (const key of keys) {
      expect(dicts['zh'][key], key).toBeTruthy()
      expect(dicts['en'][key], key).toBeTruthy()
    }
  })

  it('labels the four pages and the workbench browsing modes in both locales', () => {
    const dicts = boardDictionaries()
    expect(dicts['zh']['wb.hierarchy']).toBe('工作台')
    expect(dicts['en']['wb.hierarchy']).toBe('Workbench')
    expect(dicts['zh']['wb.mode.requirement']).toBe('按需求')
    expect(dicts['en']['wb.mode.tasks']).toBe('By task')
    for (const key of [
      'nav.product',
      'nav.reliability',
      'nav.ops',
      'wb.mode.label',
      'wb.mode.tasks',
      'wb.queue',
      'selector.label',
      'selector.count',
      'selector.detail',
      'tasks.title',
      'queue.title',
      'queue.scope',
      'queue.priority',
      'queue.reason',
      'queue.target',
      'queue.next',
      'queue.priority.blocked',
      'queue.priority.input',
      'queue.empty',
      'queue.blockedOnly',
      'queue.loading',
      'queue.more',
      'queue.openTask',
      'queue.openRequirement',
      'queue.back.requirement',
      'queue.back.tasks',
      'page.readAt',
      'page.project',
      'stage.product',
      'stage.development',
      'stage.verification',
      'stage.product.ready',
      'stage.dev.running',
      'stage.verify.none',
      'stage.verify.pass',
      'stage.verify.block',
      'stage.verify.stale',
      'stage.points',
      'stage.unlinked',
      'stage.deliveredCount',
      'stage.verification.anomaly',
      'stage.activity.product',
      'stage.activity.verification',
      'stage.activity.outcome.failed',
      'overlay.close',
      'overlay.detail',
    ]) {
      expect(dicts['zh'][key], key).toBeTruthy()
      expect(dicts['en'][key], key).toBeTruthy()
    }
  })

  it('does not register a workflow selector in the composer tool row', () => {
    const control = registrations.find((entry) => entry.name === 'conversation.input.left')
    expect(control).toBeUndefined()
    expect(registrations.map((entry) => entry.id)).not.toContain('forgeloop-mode')
  })

  it('folds ForgeLoop intake and analysis events into chat nodes', () => {
    const intake = conversationDefinition('forgeloop-intake')
    const analysis = conversationDefinition('forgeloop-analysis')
    const intakeEvent = {
      type: 'plugin:forgeloop/intake',
      seq: 3,
      data: { eventId: 'forgeloop:intake:s:m', reqId: 'req-1', text: '加过滤' },
    }
    expect(intake.match(intakeEvent)).toEqual({ id: 'forgeloop:intake:s:m', role: 'start' })
    expect(intake.match({ type: 'plugin:forgeloop/analysis', seq: 4, data: {} })).toBeNull()

    const node = flowViewNode(
      intake.buildViewNode({
        key: 'forgeloop-intake:forgeloop:intake:s:m',
        id: 'forgeloop:intake:s:m',
        start: { event: intakeEvent, location: { kind: 'turn', turn: {} } },
        state: intakeEvent.data,
      }),
    )
    expect(node.kind).toBe('forgeloop-intake')
    expect(node.visibility).toBe('visible')
    expect(node.groupTree).toBe('turn')
    expect(node.data['text']).toBe('加过滤')

    const analysisEvent = {
      type: 'plugin:forgeloop/analysis',
      seq: 4,
      data: {
        eventId: 'forgeloop:analysis:req-1:v1',
        reqId: 'req-1',
        goal: '目标',
        scenarios: ['场景'],
      },
    }
    expect(analysis.match(analysisEvent)).toEqual({
      id: 'forgeloop:analysis:req-1:v1',
      role: 'start',
    })
  })

  it('ships both locales for every visible label', () => {
    const dicts = boardDictionaries()
    expect(dicts).toBeDefined()
    expect(Object.keys(dicts['zh']).sort()).toEqual(Object.keys(dicts['en']).sort())
    expect(dicts['zh']['view.label']).toBe('天工')
    expect(dicts['en']['view.label']).toBe('Forge')
  })

  it('labels a failed product analysis and the retry action in both locales', () => {
    const dicts = boardDictionaries()
    expect(dicts['zh']['status.analysis_failed']).toBe('产品分析失败')
    expect(dicts['en']['status.analysis_failed']).toBe('Product analysis failed')
    expect(dicts['zh']['action.retryAnalysis']).toBe('重新分析')
    expect(dicts['en']['action.retryAnalysis']).toBe('Retry analysis')
    expect(dicts['zh']['action.retryAnalysisQueued']).toBe('已受理重新分析')
  })

  it('labels the input triage in requirement details', () => {
    const dicts = boardDictionaries()
    expect(dicts['zh']['kind.requirement']).toBe('需求')
    expect(dicts['zh']['kind.problem']).toBe('问题')
    expect(dicts['en']['kind.requirement']).toBe('Requirement')
    expect(dicts['en']['kind.problem']).toBe('Problem')
    expect(dicts['zh']['detail.analysisKind']).toBe('输入类型')
    expect(dicts['en']['detail.analysisKind']).toBe('Input type')
  })

  it('ships failure-reason, solution and retry labels for failed task cards', () => {
    const dicts = boardDictionaries()
    expect(dicts['zh']['task.failureReason']).toBe('失败原因')
    expect(dicts['zh']['task.solution']).toBe('解决方案')
    expect(dicts['zh']['task.retry']).toBe('重试任务')
    expect(dicts['en']['task.failureReason']).toBe('Failure reason')
    expect(dicts['en']['task.retry']).toBe('Retry task')
  })

  it('ships autonomy rate labels and the no-sample fallback in both locales', () => {
    const dicts = boardDictionaries()
    expect(dicts['zh']['overview.autonomyTitle']).toBe('自主率统计')
    expect(dicts['en']['overview.autonomyTitle']).toBe('Autonomy rates')
    expect(dicts['zh']['overview.autonomy.noSample']).toBe('无样本')
    expect(dicts['en']['overview.autonomy.devSuccess']).toBe('Dev autonomous success')
  })

  it('has no unknown-state labels left in either locale', () => {
    const dicts = boardDictionaries()
    const removed = [
      'status.unknown',
      'task.retryConfirm',
      'task.retryRecoveryHint',
      'requirement.unknownCount',
      'detail.unknownRequest',
      'overview.next.unknown',
      'ops.unknown',
      'ops.state.unknown',
      'ops.confirmUnknown',
      'ops.unknownConfirm',
      'rail.label',
      'rail.requirements',
      'rail.delivered',
      'wb.tree',
      'wb.treeToggle',
    ]
    for (const key of removed) {
      expect(dicts['zh'][key], key).toBeUndefined()
      expect(dicts['en'][key], key).toBeUndefined()
    }
  })
})

describe('client chat node registration', () => {
  it('registers custom chat nodes for ForgeLoop intake, analysis and errors', () => {
    const nodes = registrations.filter((entry) => entry.name === 'conversation.chat.node')
    expect(nodes.map((entry) => entry.key).sort()).toEqual([
      'forgeloop-analysis',
      'forgeloop-answer',
      'forgeloop-clarification',
      'forgeloop-dialogue',
      'forgeloop-error',
      'forgeloop-intake',
      'forgeloop-plan',
      'forgeloop-stage',
    ])
    expect(nodes.every((entry) => typeof entry.component === 'function')).toBe(true)
    expect(definitions.map((definition) => definition.kind).sort()).toEqual([
      'forgeloop-analysis',
      'forgeloop-answer',
      'forgeloop-clarification',
      'forgeloop-dialogue',
      'forgeloop-error',
      'forgeloop-intake',
      'forgeloop-plan',
      'forgeloop-stage',
    ])
    expect(definitions.every((definition) => definition.target === 'chat')).toBe(true)
    const tail = registeredSlot('conversation.chat.turnTail')
    expect(tail).toMatchObject({
      id: 'forgeloop-requirements',
      order: 80,
      locale: 'forgeloop-board',
    })
    expect(typeof tail.component).toBe('function')
  })
})

function conversationText(node: unknown, expanded = false): string {
  if (Array.isArray(node)) return node.map((child) => conversationText(child, expanded)).join(' ')
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (!isElementNode(node)) return ''
  const element = node
  if (element.type === 'style') return ''
  if (typeof element.type === 'function') {
    return conversationText(
      element.type({ ...element.props, children: element.children }),
      expanded,
    )
  }
  return conversationText(
    element.type === 'details' && !expanded ? element.children[0] : element.children,
    expanded,
  )
}

function replyButton(node: unknown): ElementNode | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const button = replyButton(child)
      if (button) return button
    }
    return undefined
  }
  if (!isElementNode(node)) return undefined
  const element = node
  if (element.type === 'button' && conversationText(element) === '回复这个问题') return element
  return replyButton(
    typeof element.type === 'function'
      ? element.type({ ...element.props, children: element.children })
      : element.children,
  )
}

function renderConversation(name: string, props: Record<string, unknown>) {
  const registration = conversationRegistration(name)
  const labels = boardDictionaries()['zh']
  return registration.component({
    ...props,
    t: (key: string, params?: Record<string, unknown>) => interpolate(labels[key] ?? key, params),
  })
}

const METRICS_REQUIREMENT = {
  reqId: 'req-20261130065054-481715',
  title: '度量页支持历史数据对比',
  version: 1,
  status: 'specified',
  goal: '用折线图查看同一指标的变化',
  clarifications: [],
}

function renderLatestUpdate(requirements: unknown[], input: Record<string, unknown> = {}) {
  const sessionId = 'session-chat'
  vi.spyOn(fakeReact, 'useState').mockReturnValueOnce([
    { phase: 'ready', sessionId, data: { requirements } },
    vi.fn(),
  ])
  return renderConversation('forgeloop-requirements', {
    sessionId,
    turn: 7,
    useProjection: () => 'forgeloop',
    ...input,
  })
}

describe('business conversation presentation', () => {
  it('acknowledges a submitted requirement and a clarification answer without echoing either message', () => {
    const received = conversationText(
      renderConversation('forgeloop-intake', {
        node: {
          data: { reqId: METRICS_REQUIREMENT.reqId, text: '我想对比历史指标', status: 'accepted' },
        },
      }),
    )
    expect(received).toContain('已收到你的需求')
    expect(received).not.toContain('我想对比历史指标')
    expect(received).not.toContain(METRICS_REQUIREMENT.reqId)

    const answered = conversationText(
      renderConversation('forgeloop-answer', {
        node: { data: { reqId: METRICS_REQUIREMENT.reqId, answer: '先用最近三十天' } },
      }),
    )
    expect(answered).toContain('已收到你的回答')
    expect(answered).not.toContain('先用最近三十天')
  })

  it('keeps the goal in the reply and moves technical analysis to an optional disclosure', () => {
    const message = renderConversation('forgeloop-analysis', {
      node: {
        data: {
          reqId: METRICS_REQUIREMENT.reqId,
          goal: METRICS_REQUIREMENT.goal,
          businessRules: ['每条曲线采用对应指标口径'],
          model: 'internal-model',
        },
      },
    })
    expect(conversationText(message)).toContain(METRICS_REQUIREMENT.goal)
    expect(conversationText(message)).toContain('查看需求说明')
    expect(conversationText(message)).not.toContain('internal-model')
    expect(conversationText(message, true)).toContain('每条曲线采用对应指标口径')
  })

  it('summarizes the clarified requirement in a sentence without an empty clarification column', () => {
    const update = renderLatestUpdate([METRICS_REQUIREMENT])
    const reply = conversationText(update)
    expect(reply).toContain('当前阶段：已澄清')
    expect(reply).toContain(METRICS_REQUIREMENT.reqId)
    expect(reply).toContain('后台更新')
    expect(reply).toContain('天工')
    expect(reply).not.toMatch(/本会话需求|不需要澄清|暂无需求|用折线图查看/)
    expect(reply).toContain('查看需求摘要')
    expect(conversationText(update, true)).toContain(METRICS_REQUIREMENT.goal)
  })

  it('shows open questions first and keeps earlier questions from finished requirements out of the reply', () => {
    const update = renderLatestUpdate([
      { ...METRICS_REQUIREMENT, status: 'cancelled', clarifications: ['历史上问过的旧问题'] },
      {
        ...METRICS_REQUIREMENT,
        reqId: 'req-2',
        title: '交付趋势',
        status: 'awaiting_clarification',
        clarifications: ['哪些结果需要比较？'],
      },
    ])
    const text = conversationText(update)
    expect(text).toContain('还想确认')
    expect(text).toContain('交付趋势')
    expect(text).toContain('哪些结果需要比较？')
    expect(text).toContain('回复这个问题')
    expect(text).not.toContain('历史上问过的旧问题')
  })

  it('keeps the recorded analysis failure reason in the latest reply', () => {
    const update = renderLatestUpdate([
      {
        ...METRICS_REQUIREMENT,
        status: 'analysis_failed',
        blockedReason: '产品分析失败（第 2 次）：问题输入必须提供 problem 块',
      },
    ])
    const text = conversationText(update)
    expect(text).toContain('产品分析失败')
    expect(text).toContain('问题输入必须提供 problem 块')
  })

  it('labels an analysis error by its stage', () => {
    const message = renderConversation('forgeloop-error', {
      node: {
        data: {
          kind: 'analysis',
          reqId: METRICS_REQUIREMENT.reqId,
          message: '问题输入必须提供 problem 块',
        },
      },
    })
    const text = conversationText(message)
    expect(text).toContain('产品分析失败。')
    expect(text).toContain('问题输入必须提供 problem 块')
  })
})

describe('replying to a clarification from the conversation', () => {
  const draftQuestion = '对比哪段时间？'
  const requirement = {
    ...METRICS_REQUIREMENT,
    status: 'awaiting_clarification',
    clarifications: [draftQuestion],
  }
  const detail = {
    reqId: requirement.reqId,
    status: requirement.status,
    versions: [{ version: 1 }],
    analysis: { requirementVersion: 1 },
    clarificationHistory: {
      questions: [
        { reqId: requirement.reqId, questionId: 'Q1-1', text: '使用哪张图？', status: 'open' },
        { reqId: requirement.reqId, questionId: 'Q1-4', text: draftQuestion, status: 'open' },
        { reqId: requirement.reqId, questionId: 'Q1-2', text: draftQuestion, status: 'resolved' },
      ],
    },
  }

  it.each([
    {
      title: 'targets the current question in an empty draft',
      draft: '',
      value: detail,
      applies: true,
    },
    { title: 'keeps a preexisting draft', draft: '另一个草稿', value: detail, applies: false },
    {
      title: 'keeps an attachment-only draft',
      draft: '',
      attachmentIds: ['attachment'],
      value: detail,
      applies: false,
    },
    {
      title: 'rejects a newer requirement version',
      draft: '',
      value: { ...detail, versions: [{ version: 2 }] },
      applies: false,
    },
    {
      title: 'rejects a question that is no longer open',
      draft: '',
      value: {
        ...detail,
        clarificationHistory: { questions: [detail.clarificationHistory.questions[2]] },
      },
      applies: false,
    },
  ])('$title', async ({ draft, attachmentIds, value, applies }) => {
    const fetch = vi.fn(() => asyncResult(() => Response.json({ ok: true, value })))
    const insertText = vi.fn(() => true)
    const submit = vi.fn()
    const useInput = (select: (snapshot: unknown) => unknown) =>
      select({ draft, draftRev: 9, phase: 'plain', attachmentIds: attachmentIds ?? [] })
    const button = replyButton(
      renderLatestUpdate([requirement], {
        inputActions: { insertText, submit },
        useInput,
      }),
    )
    expect(button).toBeDefined()
    const focus = vi.fn()
    vi.stubGlobal('fetch', fetch)
    try {
      const click = button?.props['onClick']
      if (!isReplyClick(click)) throw new Error('缺少回复入口')
      await click({
        currentTarget: {
          isConnected: true,
          closest: () => ({ querySelector: () => ({ focus }) }),
        },
      })
      expect(fetch).toHaveBeenCalledOnce()
      expect(fetch).toHaveBeenCalledWith(
        '/api/forgeloop/board',
        expect.objectContaining({
          body: JSON.stringify({
            endpoint: 'detail',
            sessionId: 'session-chat',
            reqId: requirement.reqId,
          }),
        }),
      )
      if (applies) {
        expect(insertText).toHaveBeenCalledWith('回答 req-20261130065054-481715 [Q1-4]：', {
          start: 0,
          end: 0,
          draftRev: 9,
        })
        expect(focus).toHaveBeenCalledOnce()
      } else {
        expect(insertText).not.toHaveBeenCalled()
        expect(focus).not.toHaveBeenCalled()
      }
      expect(submit).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('client action request', () => {
  const t = (key: string) => key
  const requirement = { reqId: 'req-1', planVersion: 3 }
  const actions = () => {
    const exports = registered.exports.__actions
    if (!exports) throw new Error('client module 未导出 __actions')
    return exports
  }

  function withPrompt(value: string | null): void {
    fakeWindow.prompt = () => value
  }

  it('converts hours to seconds for extend-budget instead of sending hours', () => {
    withPrompt('2')
    expect(actions().body(t, requirement, 'extend-budget', 'session-1')).toEqual({
      reqId: 'req-1',
      sessionId: 'session-1',
      seconds: 7200,
    })
  })

  it('sends -1 for an unlimited budget when the user types MAX', () => {
    withPrompt('MAX')
    expect(actions().body(t, requirement, 'extend-budget', 's')).toEqual({
      reqId: 'req-1',
      sessionId: 's',
      seconds: -1,
    })
    withPrompt('-1')
    expect(actions().body(t, requirement, 'extend-budget', 's')).toEqual({
      reqId: 'req-1',
      sessionId: 's',
      seconds: -1,
    })
  })

  it('cancels extend-budget on null or out-of-range input', () => {
    withPrompt(null)
    expect(actions().body(t, requirement, 'extend-budget', 's')).toBeNull()
    withPrompt('25')
    expect(actions().body(t, requirement, 'extend-budget', 's')).toBeNull()
    withPrompt('abc')
    expect(actions().body(t, requirement, 'extend-budget', 's')).toBeNull()
  })

  it('builds grant and deploy bodies without leaking prompt values', () => {
    expect(actions().body(t, requirement, 'grant-rounds', 's')).toEqual({
      reqId: 'req-1',
      sessionId: 's',
    })
    withPrompt('web')
    expect(actions().body(t, requirement, 'deploy', 's')).toEqual({
      reqId: 'req-1',
      sessionId: 's',
      targetProfile: 'web',
    })
  })

  it('maps action endpoints to their success keys', () => {
    expect(actions().successKey('extend-budget')).toBe('extendedBudget')
    expect(actions().successKey('grant-rounds')).toBe('grantedRounds')
    expect(actions().successKey('unknown')).toBe('cancelled')
  })
})
