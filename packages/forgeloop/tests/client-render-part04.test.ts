import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import {
  ActionButtons,
  Banner,
  BulletList,
  IssueCard,
  Kv,
  RequirementCard,
  RequirementDetail,
  Section,
  StageActions,
  TaskCard,
  TaskDetailBody,
  TaskDetailPanel,
  TaskMeta,
  arrayOf,
  clarificationHistoryView,
  commitMessageText,
  dataView,
  discoveryView,
  isFailureState,
  pointView,
  qualityView,
  referenceView,
  requirementSpecSection,
  reviewView,
  sampleView,
  specChangeView,
  traceabilityView,
  uiMapView,
} from '../src/client/parts/part-04'

interface ElementNode {
  type: string | ((props: Record<string, unknown>) => unknown)
  props: Record<string, unknown>
  children: unknown[]
}

const fakeReact = {
  createElement(
    type: ElementNode['type'],
    props: Record<string, unknown> | null,
    ...children: unknown[]
  ): ElementNode {
    return { type, props: props ?? {}, children }
  },
  useState(initial: unknown): unknown[] {
    return [initial, () => undefined]
  },
  useEffect: (): void => undefined,
  useCallback: <Callback>(callback: Callback): Callback => callback,
  useRef: (initial: unknown): { current: unknown } => ({ current: initial }),
}

beforeAll(async () => {
  Object.assign(globalThis, {
    window: {
      __ModuleLoader__: {
        load(options: { factory: (require: (name: string) => unknown) => unknown }) {
          options.factory((name) => {
            if (name === 'react') return fakeReact
            throw new Error(`客户端模块只允许 require('react')，收到 ${name}`)
          })
        },
      },
    },
  })
  await import('../src/client/parts/zzzz-register.ts')
})

afterEach(() => {
  vi.restoreAllMocks()
})

type DetailState = NonNullable<Parameters<typeof RequirementDetail>[0]['detail']>
type DetailData = NonNullable<DetailState['data']>
type Task = Parameters<typeof TaskMeta>[0]['task']
type Requirement = Parameters<typeof RequirementCard>[0]['requirement']
type CardProps = Parameters<typeof RequirementCard>[0]
type PanelProps = Parameters<typeof TaskDetailPanel>[0]
type BodyProps = Parameters<typeof TaskDetailBody>[0]
type Analysis = NonNullable<DetailData['analysis']>
type Point = NonNullable<Analysis['businessPoints']>[number]
type AcceptanceItem = NonNullable<Analysis['acceptanceItems']>[number]
type SpecItem = NonNullable<Analysis['references']>[number]
type Solution = NonNullable<Analysis['solutions']>[number]
type Version = NonNullable<DetailData['versions']>[number]
type Artifact = NonNullable<DetailData['artifacts']>[number]
type FailureRound = NonNullable<DetailData['failureRounds']>[number]
type RequestRow = NonNullable<DetailData['pendingRequests']>[number]
type TraceRow = NonNullable<DetailData['traceability']>[number]

const t = (key: string, params?: Readonly<Record<string, string | number>>): string => {
  if (!params) return key
  const pairs = Object.keys(params).map((name) => `${name}=${String(params[name])}`)
  return `${key}(${pairs.join(',')})`
}

function isElement(node: unknown): node is ElementNode {
  return (
    typeof node === 'object' &&
    node !== null &&
    'type' in node &&
    'props' in node &&
    'children' in node
  )
}

function componentProps(node: ElementNode): Record<string, unknown> {
  if (node.children.length === 0) return node.props
  return { ...node.props, children: node.children }
}

function childNodes(node: ElementNode): unknown[] {
  if (typeof node.type === 'function') return [node.type(componentProps(node))]
  return node.children
}

function walk(node: unknown, found: ElementNode[]): void {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, found)
    return
  }
  if (!isElement(node)) return
  found.push(node)
  for (const child of childNodes(node)) walk(child, found)
}

function elementsOf(node: unknown): ElementNode[] {
  const found: ElementNode[] = []
  walk(node, found)
  return found
}

function textOf(node: unknown): string {
  if (Array.isArray(node)) return node.map((child) => textOf(child)).join(' ')
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (!isElement(node)) return ''
  if (node.type === 'style') return ''
  if (typeof node.type === 'function') return textOf(childNodes(node)[0])
  return node.children.map((child) => textOf(child)).join(' ')
}

function classNameOf(element: ElementNode): string {
  const value = element.props['className']
  return typeof value === 'string' ? value : ''
}

function matchingClass(node: unknown, className: string): ElementNode[] {
  return elementsOf(node).filter((element) => classNameOf(element) === className)
}

function oneClass(node: unknown, className: string): ElementNode {
  const found = matchingClass(node, className)[0]
  if (!found) throw new Error(`缺少 .${className}`)
  return found
}

function at(nodes: readonly ElementNode[], index: number): ElementNode {
  const node = nodes[index]
  if (!node) throw new Error(`缺少第 ${index} 个元素`)
  return node
}

function nthClass(node: unknown, className: string, index: number): ElementNode {
  const found = matchingClass(node, className)[index]
  if (!found) throw new Error(`缺少第 ${index} 个 .${className}`)
  return found
}

function isPropsHolder(node: unknown): node is { props: Record<string, unknown> } {
  return typeof node === 'object' && node !== null && 'props' in node
}

function propText(node: unknown, name: string): string {
  if (!isPropsHolder(node)) return ''
  const value = node.props[name]
  if (typeof value === 'string') return value
  if (typeof value === 'boolean') return String(value)
  return ''
}

function buttonByText(node: unknown, label: string): ElementNode {
  const found = elementsOf(node).find(
    (element) => element.type === 'button' && textOf(element) === label,
  )
  if (!found) throw new Error(`缺少按钮：${label}`)
  return found
}

function buttonsByText(node: unknown, label: string): ElementNode[] {
  return elementsOf(node).filter(
    (element) => element.type === 'button' && textOf(element) === label,
  )
}

type ClickHandler = (event?: unknown) => void

function isClickHandler(value: unknown): value is ClickHandler {
  return typeof value === 'function'
}

function clickElement(element: ElementNode, event?: unknown): void {
  const handler = element.props['onClick']
  if (!isClickHandler(handler)) throw new Error('元素缺少 onClick')
  if (event === undefined) handler()
  else handler(event)
}

function stopEvent(): { stopPropagation: () => void } {
  return { stopPropagation: vi.fn() }
}

function chipTones(node: unknown): string[] {
  return matchingClass(node, 'flb-chip').map((chip) => propText(chip, 'data-tone'))
}

function chipTexts(node: unknown): string[] {
  return matchingClass(node, 'flb-chip').map((chip) => textOf(chip))
}

function overflowWidth(node: unknown): string {
  const bar = oneClass(node, 'flb-progress')
  const track = elementsOf(bar).find((element) => element.type === 'span')
  if (!track) throw new Error('缺少进度条轨道')
  const style = track.props['style']
  if (typeof style !== 'object' || style === null || !('width' in style)) {
    throw new Error('进度条缺少宽度')
  }
  const width = style.width
  return typeof width === 'string' ? width : ''
}

function taskView(overrides: Partial<Task>): Task {
  return {
    taskId: 't1',
    reqId: 'req-1',
    planVersion: 1,
    state: 'pending',
    goal: '实现告警',
    dependsOn: [],
    files: [],
    ...overrides,
  }
}

function requirementView(overrides: Partial<Requirement>): Requirement {
  return {
    reqId: 'req-1',
    status: 'developing',
    version: 1,
    planVersion: null,
    ...overrides,
  }
}

function pointFixture(overrides: Partial<Point>): Point {
  return { id: 'BP-1', ...overrides }
}

function acceptanceFixture(overrides: Partial<AcceptanceItem>): AcceptanceItem {
  return { title: '验收', status: 'confirmed', reqId: 'req-1', clarifications: [], ...overrides }
}

function specItem(overrides: Partial<SpecItem>): SpecItem {
  return { title: '条目', status: 'active', reqId: 'req-1', clarifications: [], ...overrides }
}

function solutionFixture(overrides: Partial<Solution>): Solution {
  return { summary: '方案', ...overrides }
}

function versionFixture(overrides: Partial<Version>): Version {
  return { version: 1, ...overrides }
}

function artifactFixture(overrides: Partial<Artifact>): Artifact {
  return {
    taskId: 't1',
    candidateSha256: 'abcdef0123456789abcdef',
    testEvidenceSha256: 'short',
    reviewSha256: 'abcdef0123456789abcdef',
    authorizationSource: 'owner',
    baselineCommit: 'abcdef0123456789abcdef',
    recordedAt: '2026-12-02T00:00:00Z',
    ...overrides,
  }
}

function failureRoundFixture(overrides: Partial<FailureRound>): FailureRound {
  return {
    roundId: 'r1',
    stage: 'execution',
    occurredAt: '2026-12-02T00:00:00Z',
    taskId: 't1',
    summary: '第一轮失败',
    ...overrides,
  }
}

const resolvedQuestionFixture: HistoricalQuestionView & { readonly resolution: string } = {
  reqId: 'req-1',
  status: 'resolved',
  text: '是否支持筛选',
  questionId: 'Q-1',
  resolution: '支持',
}

function requestRowFixture(overrides: Partial<RequestRow>): RequestRow {
  return {
    requestId: 'pr-1',
    action: 'extend-budget',
    state: 'pending',
    createdAt: '2026-12-02T00:00:00Z',
    detail: '请求一',
    ...overrides,
  }
}

function traceRowFixture(overrides: Partial<TraceRow>): TraceRow {
  return { pointId: 'BP-1', ...overrides }
}

function analysisFixture(overrides: Partial<Analysis>): Analysis {
  return {
    goal: '实现运维看板',
    inputKind: 'requirement',
    scope: ['范围一', '范围二'],
    nonGoals: ['非目标一'],
    businessPoints: [
      pointFixture({
        id: 'BP-1',
        basis: 'confirmed',
        source: '需求一',
        actor: '值班员',
        trigger: '打开页面',
        behavior: '看到告警',
        rules: ['规则一'],
        exceptions: { status: 'assessed', items: ['例外一'] },
      }),
      pointFixture({
        id: 'BP-2',
        source: '需求二',
        behavior: '筛选告警',
        exceptions: { status: 'pending', reason: '待评估' },
      }),
      pointFixture({ id: 'BP-3', source: '需求三', behavior: '导出告警' }),
      pointFixture({
        id: 'BP-4',
        source: '需求四',
        behavior: '查看详情',
        exceptions: { status: 'assessed' },
      }),
      pointFixture({
        id: 'BP-5',
        source: '需求五',
        behavior: '查看日志',
        exceptions: { reason: '待确认' },
      }),
      pointFixture({
        id: 'BP-6',
        source: '需求六',
        behavior: '关闭告警',
        exceptions: { status: 'pending' },
      }),
    ],
    acceptanceItems: [
      acceptanceFixture({
        id: 'AC-1',
        pointIds: ['BP-1'],
        given: '已登录',
        when: '打开页面',
        then: '看到告警',
      }),
      acceptanceFixture({ id: 'AC-2', given: '未登录', when: '打开页面', then: '要求登录' }),
      acceptanceFixture({
        id: 'AC-3',
        pointIds: ['BP-2'],
        given: '有告警',
        when: '筛选',
        then: '只显示匹配',
      }),
    ],
    assumptions: [
      specItem({
        id: 'AS-1',
        basis: 'assumed',
        statement: '假设一',
        impact: '影响一',
        needsConfirmation: true,
        category: '体验',
        testMethod: '访谈',
        successThreshold: 0.8,
        analysisVersion: 4,
      }),
      specItem({
        id: 'AS-2',
        basis: 'assumed',
        statement: '假设二',
        impact: '影响二',
        needsConfirmation: false,
      }),
    ],
    clarifications: [{ questionId: 'Q-1', text: '是否支持筛选', status: 'open' }],
    references: [
      specItem({
        id: 'REF-1',
        kind: 'doc',
        locator: 'docs/a.md',
        version: 2,
        pointIds: ['BP-1'],
        acceptanceIds: ['AC-1'],
        excerpt: '摘录',
      }),
      specItem({ id: 'REF-2', kind: 'code', locator: 'src/x.ts' }),
    ],
    uiMap: [
      specItem({
        id: 'UI-1',
        entry: '/login',
        path: 'src/login',
        feedback: '反馈',
        states: ['空', '满'],
        pointIds: ['BP-1'],
        acceptanceIds: ['AC-1'],
        prototypeRef: 'proto-1',
        prototypeVersion: 2,
      }),
      specItem({ id: 'UI-2', entry: '/x', path: 'src/x' }),
      specItem({ id: 'UI-3', entry: '/y', path: 'src/y', prototypeRef: 'proto-3' }),
    ],
    quality: [
      specItem({
        id: 'Q-1',
        kind: 'metric',
        metric: 'p95',
        target: '<200ms',
        measure: 'latency',
        pointIds: ['BP-1'],
      }),
      specItem({ id: 'Q-2', kind: 'metric', metric: 'qps' }),
    ],
    data: [
      specItem({
        id: 'D-1',
        entity: 'User',
        fields: [
          { name: 'id', type: 'string', constraints: 'pk' },
          { name: 'age', type: 'int' },
        ],
        retention: '30d',
        pii: true,
        pointIds: ['BP-1'],
      }),
      specItem({ id: 'D-2', entity: 'Post' }),
    ],
    samples: [
      specItem({
        id: 'S-1',
        kind: 'counter_example',
        data: { a: 1 },
        precondition: '已登录',
        steps: ['打开', '筛选'],
        expected: '告警',
        observeAt: '页面',
        acceptanceIds: ['AC-1'],
      }),
      specItem({ id: 'S-2', kind: 'normal' }),
    ],
    opportunities: [
      specItem({
        id: 'OPP-1',
        statement: '提升效率',
        kind: 'improvement',
        status: 'open',
        outcome: '更快',
        evidence: '访谈',
      }),
      specItem({ id: 'OPP-2', statement: '降低成本' }),
    ],
    solutions: [
      solutionFixture({
        id: 'SOL-1',
        opportunityId: 'OPP-1',
        summary: '方案一',
        tradeoffs: '成本',
        rationale: '理由',
        chosen: true,
      }),
      solutionFixture({
        id: 'SOL-2',
        opportunityId: 'OPP-1',
        summary: '方案二',
        tradeoffs: '风险',
      }),
    ],
    businessRules: ['规则一'],
    exceptions: ['异常一'],
    scenarios: ['场景一'],
    acceptanceCriteria: ['验收一'],
    model: 'deepseek',
    promptVersion: 'v3',
    toolCalls: ['read', 'grep'],
    analysisVersion: 4,
    problem: {
      phenomenon: '现象',
      impact: '影响',
      repro: '复现',
      fixCriteria: '修复标准',
      observation: '观察',
    },
    prototype: { status: 'executed', locator: '/p', observed: '已观察' },
    conflicts: [
      {
        existingReqId: 'req-0',
        commitment: '承诺',
        conflict: '冲突',
        options: ['甲', '乙'],
        decisionNeeded: '需决定',
      },
      { existingReqId: 'req-9', commitment: '承诺九', conflict: '冲突九' },
    ],
    ...overrides,
  }
}

function richDetail(): DetailData {
  return {
    versions: [
      versionFixture({ version: 1, createdAt: '2026-12-01T00:00:00Z', text: '第一版' }),
      versionFixture({
        version: 2,
        createdAt: '2026-12-02T00:00:00Z',
        revisedBy: 'owner',
        text: '第二版',
      }),
    ],
    analysis: analysisFixture({}),
    latestPlan: {
      planVersion: 3,
      technicalSolution: { summary: '技术方案', approach: ['步骤一'], risks: ['风险一'] },
      tasks: [
        taskView({ taskId: 't1', state: 'running', goal: '任务一', verification: true }),
        taskView({ taskId: 't2', state: 'delivered', goal: '任务二' }),
        taskView({ taskId: 't3', state: 'pending', goal: '任务三' }),
      ],
    },
    progress: { total: 3, delivered: 1, failed: 1, running: 1, awaitingInput: 0 },
    verification: {
      verdict: 'pass',
      fresh: true,
      summary: '全部通过',
      blocking: ['阻塞一'],
      scenarios: [
        { scenario: 'S-1', status: 'pass', evidence: '证据' },
        { scenario: 'S-2', status: 'fail' },
      ],
    },
    planReview: { verdict: 'pass', summary: '评审通过', blocking: ['阻塞一'] },
    candidate: {
      sha256: 'sha-256',
      tarball: 'forgeloop.tgz',
      builtAt: '2026-12-02T00:00:00Z',
    },
    artifacts: [artifactFixture({ taskId: 't2' })],
    acceptanceRecord: {
      accepted_at: '2026-12-02T00:00:00Z',
      accepted_by: 'owner',
      acceptance_source: 'manual',
    },
    approval: {
      approvedBy: 'owner',
      approvedAt: '2026-12-02T00:00:00Z',
      planVersion: 3,
    },
    admission: {
      decision: 'admit',
      code: 'OK',
      reason: '通过',
      createdAt: '2026-12-02T00:00:00Z',
    },
    commit: {
      commitSha: 'abcdef1234567890',
      commitMessage: 'feat: 提交',
      files: ['a.ts', 'b.ts'],
      committedAt: '2026-12-02T00:00:00Z',
    },
    failureRoundDetails: [
      failureRoundFixture({ roundId: 'fr1', stage: 'verification', summary: '失败详情' }),
      failureRoundFixture({ roundId: 'fr2', taskId: '', summary: '无任务失败' }),
    ],
    pendingRequests: [
      requestRowFixture({}),
      requestRowFixture({ requestId: '', action: 'stop', state: 'open', detail: '' }),
    ],
    review: { verdict: 'pass', summary: '通过', findings: ['发现'], blocking: ['阻塞'] },
    evidence: {
      workspacePath: '/ws',
      candidatePath: '/ws/c',
      testLogPath: '/ws/t',
      reviewPath: '/ws/r',
      devSession: 'dev-1',
      reviewSession: 'rev-1',
    },
    artifact: artifactFixture({ taskId: 't1' }),
    testLogTail: '日志尾部',
    testLogPath: '/ws/t.log',
    testLogBytes: 123,
    testLogTruncated: true,
    task: taskView({
      taskId: 't1',
      state: 'delivered',
      acceptance: '验收一',
      testCommand: ['npm', 'test'],
      verification: true,
      dependsOn: ['t0'],
      files: ['src/a.ts'],
    }),
    failureRounds: [
      failureRoundFixture({ roundId: 'r1', stage: 'execution', summary: '第一轮失败' }),
    ],
    activity: [
      { at: '2026-12-02T00:00:00Z', type: 'tool', summary: '调用工具' },
      { type: 'message', summary: '消息' },
    ],
    activityTruncated: true,
    activityTotal: 5,
    analysisHistory: [
      {
        analysisVersion: 1,
        createdAt: '2026-12-01T00:00:00Z',
        goal: '旧目标',
        businessPoints: [pointFixture({ id: 'BP-1' })],
      },
      { analysisVersion: 2, createdAt: '2026-12-02T00:00:00Z', goal: '新目标' },
    ],
    assumptionResults: [
      {
        id: 'AS-1',
        title: '假设一',
        domain: 'ux',
        assumptionId: 'AS-1',
        analysisVersion: 4,
        status: 'validated',
        evidence: '测试日志',
      },
    ],
    changeImpact: { fromAnalysisVersion: 3, toAnalysisVersion: 4, kind: 'none' },
    changeImpactHistory: [
      { fromAnalysisVersion: 1, toAnalysisVersion: 3, kind: 'none' },
      { fromAnalysisVersion: 3, toAnalysisVersion: 4, kind: 'invalid', changedGroups: ['接口'] },
    ],
    specCheck: { findings: [], checkedAt: '2026-12-03T00:00:00Z' },
    specChanges: {
      addedPoints: ['BP-2'],
      changedPoints: ['BP-1'],
      removedPoints: ['BP-9'],
      resolvedClarifications: ['Q-2'],
      remainingClarifications: ['Q-1'],
      newClarifications: ['Q-3'],
    },
    clarificationHistory: {
      questions: [
        resolvedQuestionFixture,
        { reqId: 'req-1', status: 'open', text: '是否支持导出', questionId: 'Q-2' },
      ],
      answers: [
        { questionId: 'Q-1', answerSeq: 1, answer: '是' },
        { questionId: 'Q-2', answerSeq: 2, answer: '否' },
      ],
    },
    stageGaps: [{ detail: '缺口一' }, { detail: '缺口二' }],
    traceability: [
      traceRowFixture({
        pointId: 'BP-1',
        acceptanceIds: ['AC-1'],
        sampleIds: ['S-1'],
        taskIds: ['t1'],
        referenceIds: ['REF-1'],
        uiIds: ['UI-1'],
        qualityIds: ['Q-1'],
        dataIds: ['D-1'],
      }),
      traceRowFixture({ pointId: 'BP-2', uncoveredAcceptance: ['AC-2'] }),
    ],
    reviews: [
      {
        reviewVersion: 2,
        verdict: 'pass',
        summary: '评审通过',
        checks: [
          { check: 'lint', status: 'pass', detail: 'ok' },
          { check: 'test', status: 'fail', detail: '失败' },
        ],
      },
    ],
  }
}

function taskDetailRich(): DetailData {
  return {
    run: taskView({ state: 'failed', reason: '测试失败', updatedAt: '2020-01-01T00:00:00Z' }),
    waitingForInput: true,
    requirement: requirementView({ stopRequested: true }),
    advice: { actions: ['检查日志', '重跑'], cause: '环境失败', scope: ['src/a.ts'] },
    retry: { key: 'req-1:1:t1', busy: true, message: '重试中', allowed: false, reason: '等待' },
    failureRounds: [
      failureRoundFixture({ roundId: 'r1', stage: 'execution', summary: '第一轮失败' }),
    ],
    testLogTail: '断言失败',
    testLogPath: '/ws/test.log',
    testLogBytes: 1024,
    testLogTruncated: true,
    review: { verdict: 'fail', summary: '未通过', findings: ['发现一'], blocking: ['阻塞一'] },
    artifact: artifactFixture({ taskId: 't1' }),
    evidence: {
      workspacePath: '/ws',
      candidatePath: '/ws/c',
      testLogPath: '/ws/t',
      reviewPath: '/ws/r',
      devSession: 'dev',
      reviewSession: 'rev',
    },
    activity: [
      { at: '2026-12-02T00:00:00Z', type: 'tool', summary: '调用工具' },
      { type: 'message', summary: '消息' },
    ],
    activityTruncated: true,
    activityTotal: 5,
  }
}

function cardProps(overrides: Partial<CardProps>): CardProps {
  return {
    t,
    requirement: requirementView({}),
    tasks: [],
    onToggle: () => undefined,
    onAction: () => undefined,
    ...overrides,
  }
}

function panelProps(overrides: Partial<PanelProps>): PanelProps {
  return {
    t,
    task: taskView({}),
    state: { phase: 'ready', data: {} },
    onRetry: () => undefined,
    onOpenRequirement: () => undefined,
    onClose: () => undefined,
    ...overrides,
  }
}

function bodyProps(overrides: Partial<BodyProps>): BodyProps {
  return {
    t,
    data: {},
    task: taskView({}),
    onRetry: () => undefined,
    onOpenRequirement: () => undefined,
    ...overrides,
  }
}

describe('part-04 primitives', () => {
  it('classifies failure states and normalizes commit messages', () => {
    expect(isFailureState('failed')).toBe(true)
    expect(isFailureState('blocked')).toBe(true)
    expect(isFailureState('awaiting_user')).toBe(true)
    expect(isFailureState('delivered')).toBe(false)

    expect(commitMessageText('feat: 新增看板')).toBe('feat: 新增看板')
    expect(commitMessageText('   ')).toBe('无提交信息')
    expect(commitMessageText('')).toBe('无提交信息')
    expect(commitMessageText(null)).toBe('无提交信息')
    expect(commitMessageText(42)).toBe('无提交信息')
  })

  it('renders structural primitives with their fallbacks', () => {
    const banner = Banner({ tone: 'warn', role: 'alert', children: '注意' })
    expect(banner.props['className']).toBe('flb-banner')
    expect(banner.props['data-tone']).toBe('warn')
    expect(banner.props['role']).toBe('alert')
    expect(textOf(banner)).toBe('注意')
    const defaultBanner = Banner({ children: '默认' })
    expect(defaultBanner.props['data-tone']).toBe('info')
    expect(defaultBanner.props['role']).toBe('status')

    const section = Section({ title: '章节', children: ['内容'] })
    expect(section.type).toBe('section')
    expect(textOf(section)).toContain('章节')
    expect(textOf(section)).toContain('内容')

    const bullets = BulletList({ items: ['一', '二'] })
    expect(propText(bullets, 'className')).toBe('flb-bullets')
    expect(textOf(bullets)).toContain('一')
    expect(textOf(bullets)).toContain('二')
    expect(textOf(BulletList({ items: [], empty: '暂无' }))).toBe('暂无')
    expect(textOf(BulletList({}))).toBe('—')

    const kv = Kv({ label: '标签', children: '值' })
    expect(textOf(oneClass(kv, 'flb-kv-label'))).toBe('标签')
    expect(textOf(oneClass(kv, 'flb-kv-value'))).toBe('值')
    expect(textOf(oneClass(Kv({ label: '标签' }), 'flb-kv-value'))).toBe('—')

    expect(arrayOf([1, 'a'])).toEqual([1, 'a'])
    expect(arrayOf('a')).toEqual([])
    expect(arrayOf(null)).toEqual([])
  })
})

describe('part-04 action surfaces', () => {
  it('renders action buttons with busy labels, danger tones and click handling', () => {
    const onAction = vi.fn()
    const node = ActionButtons({
      t,
      actions: ['plan', 'cancel', 'stop', 'deploy', 'custom'],
      busy: 'plan',
      onAction,
    })
    const buttons = matchingClass(node, 'flb-card-action')
    expect(buttons.map((button) => textOf(button))).toEqual([
      'action.busy',
      'action.cancel',
      'action.stop',
      'action.deploy',
      'custom',
    ])
    expect(buttons.map((button) => propText(button, 'data-tone'))).toEqual([
      '',
      'danger',
      'danger',
      '',
      '',
    ])
    expect(at(buttons, 0).props['disabled']).toBe('plan')
    expect(at(buttons, 1).props['disabled']).toBe('plan')
    expect(propText(at(buttons, 0), 'title')).toBe('action.planHelp')
    expect(propText(at(buttons, 3), 'title')).toBe('action.deployHelp')
    expect(at(buttons, 4).props['title']).toBeUndefined()

    const stop = stopEvent()
    clickElement(nthClass(node, 'flb-card-action', 0), stop)
    expect(stop.stopPropagation).toHaveBeenCalledOnce()
    expect(onAction).toHaveBeenCalledWith('plan')

    const idle = ActionButtons({ t, actions: ['approve'], onAction })
    const idleButton = oneClass(idle, 'flb-card-action')
    expect(idleButton.props['disabled']).toBeUndefined()
    expect(textOf(idleButton)).toBe('action.approve')
    expect(idleButton.props['title']).toBeUndefined()
  })

  it('filters stage actions by stage and reports the callback', () => {
    const onAction = vi.fn()
    const requirement = requirementView({})
    const product = StageActions({
      t,
      actions: ['plan', 'approve'],
      stage: 'product',
      requirement,
      tasks: [],
      busy: 'plan',
      onAction,
      onToggle: () => undefined,
    })
    const productButton = oneClass(product, 'flb-stage-action')
    expect(propText(productButton, 'data-action')).toBe('plan')
    expect(textOf(productButton)).toBe('action.busy')
    expect(productButton.props['disabled']).toBe(true)

    const development = StageActions({
      t,
      actions: ['approve', 'advance', 'requeue'],
      stage: 'development',
      requirement,
      tasks: [],
      onAction,
      onToggle: () => undefined,
    })
    const buttons = matchingClass(development, 'flb-stage-action')
    expect(buttons.map((button) => textOf(button))).toEqual([
      'stage.action.approve',
      'stage.action.advance',
      'stage.action.requeue',
    ])
    expect(buttons.every((button) => button.props['disabled'] === false)).toBe(true)
    clickElement(nthClass(development, 'flb-stage-action', 1))
    expect(onAction).toHaveBeenCalledWith('advance')

    const empty = StageActions({
      t,
      actions: [],
      stage: 'product',
      requirement,
      tasks: [],
      onAction,
      onToggle: () => undefined,
    })
    expect(empty).toBeNull()
  })
})

describe('part-04 requirement card', () => {
  it('renders plan, review, verification, progress and stop markers on the head', () => {
    const onToggle = vi.fn()
    const onAction = vi.fn()
    const node = RequirementCard(
      cardProps({
        requirement: requirementView({
          reqId: 'req-1',
          title: '运维看板',
          status: 'developing',
          version: 2,
          planVersion: 3,
          planReview: { verdict: 'pass', summary: '通过' },
          verification: { verdict: 'pass', fresh: true },
          stopRequested: true,
          clarifications: 2,
          failureRounds: 2,
          remainingRounds: 1,
          progress: { total: 2, delivered: 1, failed: 1 },
          actions: ['plan', 'retry-analysis'],
        }),
        tasks: [
          taskView({
            taskId: 't1',
            state: 'running',
            goal: '执行中',
            lastActivity: '2026-12-01T00:00:00Z',
          }),
          taskView({ taskId: 't2', state: 'failed', goal: '失败任务' }),
        ],
        open: false,
        actionMessage: '已提交',
        onToggle,
        onAction,
      }),
    )
    const text = textOf(node)
    expect(text).toContain('运维看板')
    expect(text).toContain('req-1')
    expect(text).toContain('requirement.version(version=2)')
    expect(text).toContain('requirement.plan(plan=3)')
    expect(text).toContain('requirement.failureRounds(count=2,remaining=1)')
    expect(text).toContain('requirement.clarifications(count=2)')
    expect(text).toContain('requirement.progress(total=2,delivered=1,failed=1)')
    expect(text).toContain('requirement.failedTasks(count=1)')
    expect(text).toContain('task.runningTask(taskId=t1,goal=执行中,time=')
    expect(text).toContain('已提交')
    expect(chipTones(node)).toEqual(['brand', 'success', 'success', 'warn'])
    expect(chipTexts(node)).toEqual([
      'developing',
      'requirement.planReviewPassed',
      'requirement.verificationPassed',
      'requirement.stopRequested',
    ])
    expect(overflowWidth(node)).toBe('50%')
    expect(text).toContain('▸')

    clickElement(oneClass(node, 'flb-card-head flb-card-toggle'))
    expect(onToggle).toHaveBeenCalledWith('req-1')

    const actions = matchingClass(node, 'flb-card-action')
    expect(actions.map((button) => textOf(button))).toEqual(['action.plan', 'action.retryAnalysis'])
    const event = stopEvent()
    clickElement(at(actions, 0), event)
    expect(event.stopPropagation).toHaveBeenCalledOnce()
    expect(onAction).toHaveBeenCalledWith(expect.objectContaining({ reqId: 'req-1' }), 'plan')
  })

  it('falls back to no plan, unlimited rounds and the busy label', () => {
    const onToggle = vi.fn()
    const node = RequirementCard(
      cardProps({
        requirement: requirementView({
          reqId: 'req-2',
          status: 'unknown',
          version: 1,
          planVersion: null,
          failureRounds: 1,
          remainingRounds: null,
          actions: ['approve'],
        }),
        tasks: [taskView({ taskId: 't9', state: 'running' })],
        busy: 'approve',
        onToggle,
      }),
    )
    const text = textOf(node)
    expect(text).toContain('requirement.noPlan')
    expect(text).toContain('unknown')
    expect(text).toContain('requirement.failureRoundsUnlimited(count=1,remaining=0)')
    expect(text).toContain('task.runningTask(taskId=t9,goal=实现告警,time=—)')
    expect(text).toContain('▸')
    expect(chipTones(node)).toEqual(['idle'])
    expect(matchingClass(node, 'flb-progress')).toHaveLength(0)
    const action = oneClass(node, 'flb-card-action')
    expect(textOf(action)).toBe('action.busy')
    expect(action.props['disabled']).toBe('approve')
    clickElement(oneClass(node, 'flb-card-head flb-card-toggle'))
    expect(onToggle).toHaveBeenCalledWith('req-2')
  })

  it('shows the waiting card, the missing verification chip and the loading detail', () => {
    const node = RequirementCard(
      cardProps({
        requirement: requirementView({
          reqId: 'req-3',
          status: 'verifying',
          version: 4,
          planVersion: 2,
          progress: { total: 2, delivered: 2 },
          actions: [],
        }),
        tasks: [
          taskView({
            taskId: 't9',
            state: 'awaiting_input',
            goal: '等待答复',
            lastActivity: new Date().toISOString(),
          }),
        ],
        open: true,
        detail: { phase: 'ready', reqId: 'req-3', data: null, error: '' },
      }),
    )
    const text = textOf(node)
    expect(text).toContain('task.waitingCard(taskId=t9,goal=等待答复,time=')
    expect(text).toContain('▾')
    expect(chipTones(node)).toEqual(['warn', 'warn'])
    expect(chipTexts(node)).toEqual(['verifying', 'requirement.verificationMissing'])
    expect(text).toContain('detail.loading')
    expect(matchingClass(node, 'flb-card-action')).toHaveLength(0)
    expect(propText(oneClass(node, 'flb-card'), 'data-open')).toBe('true')
  })

  it('renders a card without a running task or declared actions', () => {
    const node = RequirementCard(
      cardProps({
        requirement: requirementView({
          reqId: 'req-4',
          status: 'blocked',
          version: 1,
          planVersion: 1,
          planReview: { verdict: 'fail' },
          verification: { verdict: 'fail' },
          failureRounds: 1,
        }),
        tasks: [taskView({ taskId: 't7', state: 'failed' })],
      }),
    )
    const text = textOf(node)
    expect(text).toContain('requirement.failureRoundsUnlimited(count=1,remaining=0)')
    expect(text).not.toContain('task.runningTask')
    expect(matchingClass(node, 'flb-card-action')).toHaveLength(0)
    expect(matchingClass(node, 'flb-card-running')).toHaveLength(0)
    expect(matchingClass(node, 'flb-progress')).toHaveLength(0)
    expect(chipTones(node)).toEqual(['error', 'error', 'error'])
    expect(chipTexts(node)).toEqual([
      'blocked',
      'requirement.planReviewBlocked',
      'requirement.verificationBlocked',
    ])
  })
})

describe('part-04 spec change and clarification views', () => {
  it('renders spec change rows only when something changed', () => {
    expect(specChangeView(t, null, true)).toBeNull()
    expect(specChangeView(t, {}, false)).toBeNull()
    expect(textOf(specChangeView(t, {}, true))).toBe('detail.specNoChanges')

    const node = specChangeView(
      t,
      {
        addedPoints: ['BP-2'],
        changedPoints: ['BP-1'],
        removedPoints: ['BP-9'],
        resolvedClarifications: ['Q-2'],
        remainingClarifications: ['Q-1'],
        newClarifications: ['Q-3'],
      },
      false,
    )
    const text = textOf(node)
    expect(text).toContain('detail.specAdded')
    expect(text).toContain('BP-2')
    expect(text).toContain('detail.specChanged')
    expect(text).toContain('BP-1')
    expect(text).toContain('detail.specRemoved')
    expect(text).toContain('BP-9')
    expect(text).toContain('detail.specResolved')
    expect(text).toContain('Q-2')
    expect(text).toContain('detail.specOpen')
    expect(text).toContain('Q-1')
    expect(text).toContain('detail.specNewQuestions')
    expect(text).toContain('Q-3')
  })

  it('renders clarification questions with their answers and resolutions', () => {
    expect(clarificationHistoryView(t, undefined)).toBeNull()
    expect(clarificationHistoryView(t, { questions: [] })).toBeNull()

    const node = clarificationHistoryView(t, {
      questions: [
        resolvedQuestionFixture,
        { reqId: 'req-1', status: 'open', text: '是否支持导出', questionId: 'Q-2' },
      ],
      answers: [
        { questionId: 'Q-1', answerSeq: 1, answer: '是' },
        { questionId: 'Q-2', answerSeq: 2, answer: '否' },
        { questionId: 'Q-9', answerSeq: 3, answer: '无关' },
      ],
    })
    const text = textOf(node)
    expect(text).toContain('detail.specHistory')
    expect(text).toContain('Q-1 · detail.specResolved')
    expect(text).toContain('是否支持筛选')
    expect(text).toContain('detail.answer 1：是')
    expect(text).toContain('支持')
    expect(text).toContain('Q-2 · detail.specOpen')
    expect(text).toContain('detail.answer 2：否')
    expect(text).not.toContain('无关')
  })
})

describe('part-04 spec subsections', () => {
  it('renders reference and ui map entries with their mapped ids', () => {
    expect(textOf(referenceView(t, analysisFixture({ references: [] })))).toContain(
      'detail.specNoReferences',
    )
    const references = referenceView(t, analysisFixture({}))
    const referenceText = textOf(references)
    expect(referenceText).toContain('detail.specReferences')
    expect(referenceText).toContain('REF-1 · doc · docs/a.md')
    expect(referenceText).toContain('detail.specRefVersion：2')
    expect(referenceText).toContain('detail.specRefMapped：BP-1、AC-1')
    expect(referenceText).toContain('detail.specRefExcerpt：摘录')
    expect(referenceText).toContain('REF-2 · code · src/x.ts')

    expect(textOf(uiMapView(t, analysisFixture({ uiMap: [] })))).toContain('detail.specNoUiMap')
    const uiMapText = textOf(uiMapView(t, analysisFixture({})))
    expect(uiMapText).toContain('detail.specUiMap')
    expect(uiMapText).toContain('UI-1 · /login → src/login')
    expect(uiMapText).toContain('反馈')
    expect(uiMapText).toContain('detail.specUiStates：空、满')
    expect(uiMapText).toContain('detail.specUiPrototype：proto-1 (2)')
    expect(uiMapText).toContain('UI-2 · /x → src/x')
    expect(uiMapText).toContain('UI-3 · /y → src/y')
    expect(uiMapText).toContain('detail.specUiPrototype：proto-3')
    expect(uiMapText).not.toContain('detail.specUiPrototype：proto-3 (')
    expect(uiMapText).not.toContain('detail.specUiStates：undefined')
  })

  it('renders samples, quality and data subsections', () => {
    expect(textOf(sampleView(t, analysisFixture({ samples: [] })))).toContain(
      'detail.specNoSamples',
    )
    const sampleText = textOf(sampleView(t, analysisFixture({})))
    expect(sampleText).toContain('detail.specSamples')
    expect(sampleText).toContain('S-1 · detail.specSampleCounter')
    expect(sampleText).toContain('detail.specSampleData：')
    expect(sampleText).toContain('detail.specSamplePrecondition：已登录')
    expect(sampleText).toContain('detail.specSampleSteps：打开 → 筛选')
    expect(sampleText).toContain('detail.specSampleExpected：告警')
    expect(sampleText).toContain('detail.specSampleObserve：页面')
    expect(sampleText).toContain('S-2 · detail.specSampleNormal')

    expect(textOf(qualityView(t, analysisFixture({ quality: [] })))).toContain(
      'detail.specNoQuality',
    )
    const qualityText = textOf(qualityView(t, analysisFixture({})))
    expect(qualityText).toContain('detail.specQuality')
    expect(qualityText).toContain('Q-1 · metric · p95')
    expect(qualityText).toContain('detail.specQualityTarget：<200ms')
    expect(qualityText).toContain('detail.specQualityMeasure：latency')
    expect(qualityText).toContain('detail.specRefMapped：BP-1')

    expect(textOf(dataView(t, analysisFixture({ data: [] })))).toContain('detail.specNoData')
    const dataText = textOf(dataView(t, analysisFixture({})))
    expect(dataText).toContain('detail.specData')
    expect(dataText).toContain('D-1 · User')
    expect(dataText).toContain('detail.specDataFields：id:string(pk)、age:int')
    expect(dataText).toContain('detail.specDataRetention：30d')
    expect(dataText).toContain('detail.specDataPii')
    expect(dataText).toContain('D-2 · Post')
  })

  it('renders traceability, discovery and review summaries', () => {
    expect(traceabilityView(t, [])).toBeNull()
    const traceText = textOf(traceabilityView(t, richDetail().traceability ?? []))
    expect(traceText).toContain('detail.specTraceability')
    expect(traceText).toContain('BP-1 · detail.specTraceAcceptance：AC-1')
    expect(traceText).toContain('detail.specTraceSamples：S-1')
    expect(traceText).toContain('detail.specTraceTasks：t1')
    expect(traceText).toContain('detail.specTraceEvidence：REF-1、UI-1、Q-1、D-1')
    expect(traceText).toContain('BP-2')
    expect(traceText).toContain('detail.specTraceUncovered：AC-2')

    expect(textOf(discoveryView(t, analysisFixture({ opportunities: [] })))).toContain(
      'detail.specNoDiscovery',
    )
    const discoveryText = textOf(discoveryView(t, analysisFixture({})))
    expect(discoveryText).toContain('detail.specDiscovery')
    expect(discoveryText).toContain('OPP-1 · detail.specOpportunity · 提升效率')
    expect(discoveryText).toContain('detail.specSolution · 方案一')
    expect(discoveryText).toContain('detail.specSolutionChosen')
    expect(discoveryText).toContain('detail.specSolutionTradeoffs：成本')
    expect(discoveryText).toContain('detail.specSolutionRationale：理由')
    expect(discoveryText).toContain('OPP-2')

    expect(textOf(reviewView(t, []))).toContain('detail.specNoReviews')
    const reviewText = textOf(
      reviewView(t, [
        {
          reviewVersion: 1,
          verdict: 'fail',
          summary: '未通过',
          checks: [
            { check: 'lint', status: 'pass', detail: 'ok' },
            { check: 'test', status: 'fail', detail: '失败' },
          ],
        },
      ]),
    )
    expect(reviewText).toContain('v1 · detail.specReviewFail · 未通过')
    expect(reviewText).toContain('detail.specReviewCheck test · fail：失败')
    expect(reviewText).not.toContain('detail.specReviewCheck lint')

    const bareText = textOf(reviewView(t, [{ reviewVersion: 3, verdict: 'pass', summary: '通过' }]))
    expect(bareText).toContain('v3 · detail.specReviewPass · 通过')
    expect(bareText).not.toContain('detail.specReviewCheck')
  })

  it('renders points with acceptance coverage and exception variants', () => {
    const analysis = analysisFixture({})
    const acceptance = analysis.acceptanceItems ?? []
    const first = pointView(t, analysis.businessPoints?.[0] ?? pointFixture({}), acceptance)
    const firstText = textOf(first)
    expect(firstText).toContain('BP-1 · spec.basis.confirmed')
    expect(firstText).toContain('detail.specSource：需求一')
    expect(firstText).toContain('detail.specPoint：值班员')
    expect(firstText).toContain('detail.specTrigger：打开页面')
    expect(firstText).toContain('detail.specBehavior：看到告警')
    expect(firstText).toContain('detail.rules：规则一')
    expect(firstText).toContain('detail.specExceptions：例外一')
    expect(firstText).toContain('AC-1：detail.specGiven 已登录')
    expect(firstText).toContain('detail.specWhen 打开页面')
    expect(firstText).toContain('detail.specThen 看到告警')

    const secondText = textOf(
      pointView(t, analysis.businessPoints?.[1] ?? pointFixture({ id: 'BP-2' }), acceptance),
    )
    expect(secondText).toContain('detail.specExceptions：spec.exceptions.pending：待评估')
    expect(secondText).toContain('AC-3：detail.specGiven 有告警')
    expect(secondText).not.toContain('detail.rules：')

    const thirdText = textOf(
      pointView(t, analysis.businessPoints?.[2] ?? pointFixture({ id: 'BP-3' }), acceptance),
    )
    expect(thirdText).toContain('detail.specExceptions：—')
    expect(thirdText).toContain('spec.basis.')

    const fourthText = textOf(
      pointView(t, analysis.businessPoints?.[3] ?? pointFixture({ id: 'BP-4' }), acceptance),
    )
    expect(fourthText).toContain('detail.specExceptions：—')
    expect(fourthText).not.toContain('AC-')

    const fifthText = textOf(
      pointView(t, analysis.businessPoints?.[4] ?? pointFixture({}), acceptance),
    )
    expect(fifthText).toContain('detail.specExceptions：spec.exceptions.：待确认')

    const sixthText = textOf(
      pointView(t, analysis.businessPoints?.[5] ?? pointFixture({}), acceptance),
    )
    expect(sixthText).toContain('detail.specExceptions：spec.exceptions.pending：—')
  })

  it('renders problem, prototype and conflict variants', () => {
    const text = textOf(
      requirementSpecSection(
        t,
        {},
        analysisFixture({
          problem: { phenomenon: '现象' },
          prototype: { status: 'pending' },
          conflicts: [{ existingReqId: 'req-9', commitment: '承诺九', conflict: '冲突九' }],
          references: [],
          samples: [],
          quality: [],
          data: [],
          opportunities: [],
          solutions: [],
          assumptions: [],
          businessPoints: [pointFixture({ id: 'BP-1' })],
          acceptanceItems: [],
        }),
      ),
    )
    expect(text).toContain('detail.problemPhenomenon：现象')
    expect(text).not.toContain('detail.problemImpact')
    expect(text).not.toContain('detail.problemRepro')
    expect(text).not.toContain('detail.problemObservation')
    expect(text).toContain('detail.prototypeStatus：detail.prototypePending')
    expect(text).not.toContain('detail.prototypeLocator')
    expect(text).not.toContain('detail.prototypeObserved')
    expect(text).toContain('detail.specOptions：')
    expect(text).toContain('detail.specDecision：undefined')

    const otherText = textOf(
      requirementSpecSection(
        t,
        {},
        {
          goal: '目标',
          businessPoints: [{ id: 'BP-1' }],
          prototype: { status: 'other', locator: '/p' },
          problem: { fixCriteria: '标准' },
        },
      ),
    )
    expect(otherText).toContain('detail.prototypeStatus：detail.prototypeNotApplicable')
    expect(otherText).toContain('detail.prototypeLocator：/p')
    expect(otherText).not.toContain('detail.prototypeObserved')
    expect(otherText).toContain('detail.problemFix：标准')
    expect(otherText).not.toContain('detail.specOptions')
  })
})

describe('part-04 requirement spec section', () => {
  it('omits the section without an analysis or business points', () => {
    expect(requirementSpecSection(t, {}, null)).toBeNull()
    expect(requirementSpecSection(t, {}, { goal: '目标', businessPoints: [] })).toBeNull()
    expect(requirementSpecSection(t, {}, { goal: '目标' })).toBeNull()
  })

  it('renders explicit empty states for a bare analysis', () => {
    const node = requirementSpecSection(t, {}, { goal: '目标', businessPoints: [{ id: 'BP-1' }] })
    const text = textOf(node)
    expect(text).toContain('detail.spec')
    expect(text).toContain('detail.goal')
    expect(text).toContain('detail.specScope')
    expect(text).toContain('detail.specNoReferences')
    expect(text).toContain('detail.specNoUiMap')
    expect(text).toContain('detail.specNoSamples')
    expect(text).toContain('detail.specNoQuality')
    expect(text).toContain('detail.specNoData')
    expect(text).toContain('detail.specNoDiscovery')
    expect(text).toContain('detail.specNoReviews')
    expect(text).toContain('detail.specExceptions：—')
    expect(text).not.toContain('detail.specGaps')
    expect(text).not.toContain('detail.specAssumptions')
    expect(text).not.toContain('detail.specNoChanges')
  })

  it('renders change impact variants, review failures and a single history entry', () => {
    const data: DetailData = {
      changeImpact: {
        fromAnalysisVersion: 1,
        toAnalysisVersion: 2,
        kind: 'invalid',
        changed: ['接口', '数据'],
      },
      specCheck: { findings: ['问题一', '问题二'], checkedAt: '2026-12-03T00:00:00Z' },
      changeImpactHistory: [
        { fromAnalysisVersion: 1, toAnalysisVersion: 2, kind: 'none' },
        { fromAnalysisVersion: 2, toAnalysisVersion: 3, kind: 'invalid', changedGroups: ['接口'] },
      ],
      reviews: [
        {
          reviewVersion: 1,
          verdict: 'fail',
          summary: '未通过',
          checks: [{ check: 'test', status: 'fail' }],
        },
      ],
      analysisHistory: [{ analysisVersion: 1, goal: '旧目标' }],
    }
    const text = textOf(requirementSpecSection(t, data, analysisFixture({})))
    expect(text).toContain('detail.specChangeImpact：detail.specChangeInvalid（接口、数据）')
    expect(text).toContain('detail.specCheck：问题一；问题二 · 2026-12-03T00:00:00Z')
    expect(text).toContain('detail.specImpactHistory：v2→v3 · detail.specChangeInvalid（接口）')
    expect(text).toContain('detail.specReviewFail')
    expect(text).toContain('detail.specReviewCheck test · fail：undefined')
    expect(text).not.toContain('detail.specHistory（')
  })

  it('falls back when change impact fields are missing', () => {
    const invalidNoGroups = textOf(
      requirementSpecSection(
        t,
        {
          changeImpact: { fromAnalysisVersion: 1, toAnalysisVersion: 2, kind: 'invalid' },
          changeImpactHistory: [{ fromAnalysisVersion: 2, toAnalysisVersion: 3, kind: 'invalid' }],
          analysisHistory: [{ goal: 'a' }, { goal: 'b' }],
        },
        analysisFixture({}),
      ),
    )
    expect(invalidNoGroups).toContain('detail.specChangeInvalid（）')
    expect(invalidNoGroups).toContain(
      'detail.specImpactHistory：v2→v3 · detail.specChangeInvalid（）',
    )
    expect(invalidNoGroups).toContain('detail.specHistory（2）')

    const noneKind = textOf(
      requirementSpecSection(
        t,
        { changeImpactHistory: [{ fromAnalysisVersion: 3, toAnalysisVersion: 4, kind: 'none' }] },
        analysisFixture({}),
      ),
    )
    expect(noneKind).toContain('detail.specImpactHistory：v3→v4 · detail.specChangeNone（）')
  })
})

describe('part-04 requirement detail', () => {
  it('returns null or the loading placeholder before ready data arrives', () => {
    expect(RequirementDetail({ t })).toBeNull()
    expect(
      textOf(
        RequirementDetail({ t, detail: { phase: 'loading', reqId: 'r', data: null, error: '' } }),
      ),
    ).toBe('detail.loading')
    expect(
      textOf(
        RequirementDetail({ t, detail: { phase: 'weird', reqId: 'r', data: null, error: '' } }),
      ),
    ).toBe('detail.loading')
    expect(
      textOf(
        RequirementDetail({ t, detail: { phase: 'ready', reqId: 'r', data: null, error: '' } }),
      ),
    ).toBe('detail.loading')
  })

  it('shows the recorded detail error with a fallback', () => {
    const failed = RequirementDetail({
      t,
      detail: { phase: 'error', reqId: 'r', data: null, error: '读取失败' },
    })
    expect(textOf(oneClass(failed, 'flb-error-inline'))).toBe('读取失败')
    expect(propText(oneClass(failed, 'flb-error-inline'), 'role')).toBe('alert')
    expect(
      textOf(
        RequirementDetail({ t, detail: { phase: 'error', reqId: 'r', data: null, error: '' } }),
      ),
    ).toBe('detail.error')
  })

  it('renders every section of a full record', () => {
    const onOpenTask = vi.fn()
    const node = RequirementDetail({
      t,
      detail: { phase: 'ready', reqId: 'req-1', data: richDetail(), error: '' },
      tasks: [taskView({ taskId: 't1', state: 'running' })],
      onOpenTask,
    })
    const text = textOf(node)
    expect(propText(oneClass(node, 'flb-detail'), 'className')).toBe('flb-detail')

    expect(text).toContain('detail.original')
    expect(text).toContain('detail.currentVersion(version=2)')
    expect(text).toContain('第二版')
    expect(text).toContain('detail.history(count=1)')
    expect(text).toContain('detail.versionMeta(version=1,time=')
    expect(text).toContain('第一版')

    expect(text).toContain('detail.spec')
    expect(text).toContain('实现运维看板')
    expect(text).toContain('detail.goal')
    expect(text).toContain('detail.scope：范围一；范围二')
    expect(text).toContain('detail.nonGoals：非目标一')
    expect(text).toContain('detail.problemPhenomenon：现象')
    expect(text).toContain('detail.problemImpact：影响')
    expect(text).toContain('detail.problemRepro：复现')
    expect(text).toContain('detail.problemFix：修复标准')
    expect(text).toContain('detail.problemObservation：观察')
    expect(text).toContain('detail.prototypeStatus：detail.prototypeExecuted')
    expect(text).toContain('detail.prototypeLocator：/p')
    expect(text).toContain('detail.prototypeObserved：已观察')
    expect(text).toContain('detail.specConflicts')
    expect(text).toContain('req-0：承诺 ↔ 冲突')
    expect(text).toContain('detail.specOptions：甲 / 乙')
    expect(text).toContain('detail.specDecision：需决定')
    expect(text).toContain('detail.specOpen')
    expect(text).toContain('是否支持筛选')
    expect(text).toContain('detail.specPoints')
    expect(text).toContain('BP-1 · spec.basis.confirmed')
    expect(text).toContain('detail.specReferences')
    expect(text).toContain('detail.specTraceability')
    expect(text).toContain('detail.specDiscovery')
    expect(text).toContain('detail.specReviews')
    expect(text).toContain('v2 · detail.specReviewPass · 评审通过')
    expect(text).toContain('detail.specReviewCheck test · fail：失败')
    expect(text).toContain('detail.specUiMap')
    expect(text).toContain('detail.specQuality')
    expect(text).toContain('detail.specData')
    expect(text).toContain('detail.specSamples')
    expect(text).toContain('detail.specGaps')
    expect(text).toContain('缺口一')
    expect(text).toContain('detail.specAssumptions')
    expect(text).toContain('detail.specNeedsConfirm')
    expect(text).toContain('detail.specAssumptionCategory：体验')
    expect(text).toContain('detail.specAssumptionTest：访谈')
    expect(text).toContain('detail.specAssumptionThreshold：0.8')
    expect(text).toContain('detail.specAssumptionStatus：validated')
    expect(text).toContain('detail.specAssumptionEvidence：测试日志')
    expect(text).toContain('detail.specWorkingAssumption')
    expect(text).toContain('detail.specChanges')
    expect(text).toContain('detail.specChangeImpact：detail.specChangeNone')
    expect(text).toContain('detail.specCheck：detail.specCheckPass')
    expect(text).toContain('detail.specImpactHistory')
    expect(text).toContain('detail.specHistory')

    expect(text).toContain('detail.specAnalysisRecord')
    expect(text).toContain('detail.analysisKind')
    expect(text).toContain('kind.requirement')
    expect(text).toContain('detail.scenarios')
    expect(text).toContain('场景一')
    expect(text).toContain('detail.acceptance')
    expect(text).toContain('验收一')
    expect(text).toContain('detail.clarifications')
    expect(text).toContain('detail.clarificationHint')
    expect(text).toContain('detail.analysisMeta：deepseek · v3')
    expect(text).toContain('detail.toolCalls：read、grep')

    expect(text).toContain('detail.plan(plan=3)')
    expect(text).toContain('detail.technicalSolution')
    expect(text).toContain('技术方案')
    expect(text).toContain('detail.approach')
    expect(text).toContain('步骤一')
    expect(text).toContain('detail.risks')
    expect(text).toContain('风险一')
    expect(text).toContain('task.running')
    expect(text).toContain('task.delivered')
    expect(text).toContain('task.pending')
    expect(text).toContain('detail.dependsOn: — · detail.files: —')

    expect(text).toContain('detail.planReview')
    expect(text).toContain('detail.verdict.pass · 评审通过')
    expect(text).toContain('detail.blocking')
    expect(text).toContain('detail.verification')
    expect(text).toContain('detail.verdict.pass · detail.verificationFresh · 全部通过')
    expect(text).toContain('S-1 · pass')
    expect(text).toContain('证据')
    expect(text).toContain('S-2 · fail')

    expect(text).toContain('detail.evidence')
    expect(text).toContain('detail.admissionDecision')
    expect(text).toContain('detail.decision.admit (admit)')
    expect(text).toContain('OK')
    expect(text).toContain('detail.commitEvidence')
    expect(text).toContain('detail.commitSha')
    expect(text).toContain('feat: 提交')
    expect(text).toContain('a.ts、b.ts')

    expect(text).toContain('detail.delivery')
    expect(text).toContain(
      'detail.progressNote(delivered=1,total=3,failed=1,running=1,awaitingInput=0)',
    )
    expect(text).toContain('detail.artifactTask(taskId=t2)')
    expect(text).toContain('detail.acceptanceRecord')
    expect(text).toContain('detail.acceptedMeta(by=owner,time=')
    expect(text).toContain('detail.candidatePackage')
    expect(text).toContain('SHA-256: sha-256')
    expect(text).toContain('forgeloop.tgz')

    expect(text).toContain('detail.approval')
    expect(text).toContain('detail.approvedBy(by=owner,at=')
    expect(text).toContain('plan=3)')

    expect(text).toContain('detail.failures')
    expect(text).toContain('失败详情')
    expect(text).toContain('无任务失败')

    expect(text).toContain('detail.requests')
    expect(text).toContain('extend-budget · pending')
    expect(text).toContain('请求一')
    expect(text).toContain('stop · open')

    const openButtons = buttonsByText(node, 'detail.openTask')
    expect(openButtons).toHaveLength(4)
    clickElement(at(openButtons, 0), stopEvent())
    expect(onOpenTask).toHaveBeenCalledWith(expect.objectContaining({ taskId: 't1' }))
    onOpenTask.mockClear()
    clickElement(at(openButtons, 1), stopEvent())
    clickElement(at(openButtons, 2), stopEvent())
    expect(onOpenTask).not.toHaveBeenCalled()
    clickElement(at(openButtons, 3), stopEvent())
    expect(onOpenTask).toHaveBeenCalledWith(expect.objectContaining({ taskId: 't1' }))

    const withoutCallback = RequirementDetail({
      t,
      detail: { phase: 'ready', reqId: 'req-1', data: richDetail(), error: '' },
      tasks: [taskView({ taskId: 't1', state: 'running' })],
    })
    expect(() =>
      clickElement(at(buttonsByText(withoutCallback, 'detail.openTask'), 0), stopEvent()),
    ).not.toThrow()
  })

  it('keeps explicit empty states for an empty record', () => {
    const node = RequirementDetail({
      t,
      detail: { phase: 'ready', reqId: 'req-1', data: {}, error: '' },
    })
    const text = textOf(node)
    expect(text).toContain('detail.original')
    expect(text).toContain('detail.currentVersion(version=1)')
    expect(text).toContain('detail.analysis')
    expect(text).toContain('detail.noAnalysis')
    expect(text).toContain('detail.noPlanDetail')
    expect(text).toContain('detail.noPlanReview')
    expect(text).toContain('detail.noVerification')
    expect(text).toContain('detail.admissionEmpty')
    expect(text).toContain('detail.commitEmpty')
    expect(text).toContain('detail.noArtifacts')
    expect(text).toContain('detail.noRequests')
    expect(text).not.toContain('detail.spec')
    expect(text).not.toContain('detail.approval')
    expect(text).not.toContain('detail.failures')
    expect(matchingClass(node, 'flb-progress')).toHaveLength(1)
    expect(overflowWidth(node)).toBe('0%')
  })

  it('renders fallbacks for sparse plan, verification, approval and commit data', () => {
    const data: DetailData = {
      versions: [],
      analysis: { goal: '目标', businessPoints: [{ id: 'BP-1' }] },
      latestPlan: { planVersion: 1 },
      verification: { verdict: 'fail', fresh: false, summary: '', blocking: [] },
      planReview: { verdict: 'fail', summary: '', blocking: [] },
      approval: {},
      admission: { decision: 'block' },
      commit: { commitSha: '', commitMessage: '   ', files: [] },
      acceptanceRecord: {},
    }
    const node = RequirementDetail({
      t,
      detail: { phase: 'ready', reqId: 'req-1', data, error: '' },
    })
    const text = textOf(node)
    expect(text).toContain('detail.currentVersion(version=1)')
    expect(text).toContain('detail.plan(plan=1)')
    expect(text).toContain('detail.verdict.fail · —')
    expect(text).toContain('detail.verdict.fail · detail.verificationStale · —')
    expect(text).not.toContain('detail.blocking')
    expect(text).toContain('detail.approvedBy(by=,at=—,plan=0)')
    expect(text).toContain('detail.commitSha')
    expect(text).toContain('detail.commitMessage: 无提交信息')
    expect(text).toContain('detail.commitFiles: —')
    expect(text).toContain('detail.commitAt: —')
    expect(text).toContain('detail.decision.block (block)')
    expect(text).toContain('detail.admissionCode')
    expect(text).toContain('detail.noArtifacts')
    expect(text).toContain('detail.specNoReferences')
    expect(matchingClass(node, 'flb-progress')).toHaveLength(1)
    expect(overflowWidth(node)).toBe('0%')
  })

  it('renders plan, evidence and delivery variants without optional fields', () => {
    const data: DetailData = {
      analysis: { goal: '目标', model: 'm', businessPoints: [{ id: 'BP-1' }] },
      latestPlan: { technicalSolution: { summary: '摘要', approach: [] } },
      artifacts: [{ taskId: 't5' }],
      acceptanceRecord: { accepted_at: '2026-12-02T00:00:00Z' },
      candidate: { sha256: 'sha' },
      admission: { decision: 'pending' },
      pendingRequests: [{ action: 'stop', state: 'open' }],
      planReview: { summary: '仅摘要' },
      verification: { verdict: 'pass', fresh: true },
    }
    const text = textOf(
      RequirementDetail({ t, detail: { phase: 'ready', reqId: 'req-1', data, error: '' } }),
    )
    expect(text).toContain('detail.analysisMeta：m · —')
    expect(text).toContain('detail.plan(plan=0)')
    expect(text).toContain('detail.technicalSolution')
    expect(text).toContain('摘要')
    expect(text).not.toContain('detail.risks')
    expect(text).toContain('detail.verdict. · 仅摘要')
    expect(text).toContain('detail.authorization: —')
    expect(text).toContain('detail.acceptedMeta(by=—,time=')
    expect(text).toContain('source=—')
    expect(text).toContain('SHA-256: sha')
    expect(text).toContain('— (pending)')
    expect(text).toContain('stop · open · —')

    const emptyDecision = textOf(
      RequirementDetail({
        t,
        detail: {
          phase: 'ready',
          reqId: 'req-1',
          data: { admission: { decision: '' } },
          error: '',
        },
      }),
    )
    expect(emptyDecision).toContain('— (—)')

    const metaFallback = textOf(
      RequirementDetail({
        t,
        detail: {
          phase: 'ready',
          reqId: 'req-1',
          data: { analysis: { goal: '目标', promptVersion: 'p' } },
          error: '',
        },
      }),
    )
    expect(metaFallback).toContain('detail.analysisMeta：— · p')

    const unknownState = RequirementDetail({
      t,
      detail: {
        phase: 'ready',
        reqId: 'req-1',
        data: {
          latestPlan: { planVersion: 1, tasks: [taskView({ taskId: 't5' })] },
        },
        error: '',
      },
      tasks: [taskView({ taskId: 't5', state: 'mystery' })],
    })
    expect(textOf(unknownState)).toContain('task.mystery')
    expect(chipTones(unknownState)).toContain('idle')
  })
})

describe('part-04 task views', () => {
  it('renders task meta rows with explicit empty fallbacks', () => {
    const full = TaskMeta({
      t,
      task: taskView({
        dependsOn: ['t0'],
        files: ['src/a.ts'],
        acceptance: '验收',
        testCommand: ['npm', 'test'],
        verification: true,
      }),
    })
    expect(matchingClass(full, 'flb-kv-label').map((item) => textOf(item))).toEqual([
      'task.goalTitle',
      'task.acceptance',
      'task.dependsOn',
      'task.files',
      'task.testCommand',
      'task.verification',
    ])
    expect(matchingClass(full, 'flb-kv-value').map((item) => textOf(item))).toEqual([
      '实现告警',
      '验收',
      't0',
      'src/a.ts',
      'npm test',
      'common.yes',
    ])

    const bare = TaskMeta({ t, task: taskView({ goal: '', dependsOn: [], files: [] }) })
    expect(matchingClass(bare, 'flb-kv-value').map((item) => textOf(item))).toEqual([
      '—',
      '—',
      '—',
      '—',
      '—',
      'common.no',
    ])
  })

  it('keeps retry, stale heartbeat and failure advice on the card', () => {
    const onOpen = vi.fn()
    const onOpenRequirement = vi.fn()
    const onRetry = vi.fn()
    const task = taskView({
      taskId: 't1',
      state: 'failed',
      failureReason: '测试失败',
      failureAdvice: { actions: ['检查日志'] },
      lastActivity: '2020-01-01T00:00:00Z',
    })
    const node = TaskCard({
      t,
      task,
      retry: { key: 'req-1:1:t1', busy: true, message: '重试中' },
      onOpen,
      onOpenRequirement,
      canRetry: true,
      onRetry,
    })
    const text = textOf(node)
    expect(text).toContain('task.failed')
    expect(text).toContain('task.meta(reqId=req-1,plan=1)')
    expect(text).toContain('task.goal(taskId=t1,goal=实现告警)')
    expect(text).toContain('task.lastActivity(time=')
    expect(text).toContain('测试失败')
    expect(text).toContain('task.solution：检查日志')
    expect(text).toContain('task.retrying')
    expect(text).toContain('重试中')
    expect(text).not.toContain('task.heartbeatStale')
    expect(chipTones(node)).toEqual(['error'])

    const retryButton = matchingClass(node, 'flb-card-action')[0]
    if (!retryButton) throw new Error('缺少重试按钮')
    expect(retryButton.props['disabled']).toBe(true)
    expect(propText(retryButton, 'title')).toBe('task.retryHelp')
    const event = stopEvent()
    clickElement(retryButton, event)
    expect(event.stopPropagation).toHaveBeenCalledOnce()
    expect(onRetry).toHaveBeenCalledWith(task)

    clickElement(buttonByText(node, 'task.openRequirement'))
    expect(onOpenRequirement).toHaveBeenCalledWith('req-1')
    clickElement(oneClass(node, 'flb-card-head flb-card-toggle'))
    expect(onOpen).toHaveBeenCalledWith(task)
  })

  it('keeps a stale running task marked and hides retry when it is not allowed', () => {
    const onRetry = vi.fn()
    const task = taskView({
      taskId: 't2',
      state: 'running',
      lastActivity: '2020-01-01T00:00:00Z',
      failureReason: '运行失败',
      failureAdvice: { actions: ['重试'] },
    })
    const node = TaskCard({
      t,
      task,
      retry: { key: 'other:1:t2', busy: false, message: '' },
      onOpen: () => undefined,
      onOpenRequirement: () => undefined,
      canRetry: false,
      onRetry,
    })
    const text = textOf(node)
    expect(text).toContain('task.heartbeatStale')
    expect(text).not.toContain('运行失败')
    expect(matchingClass(node, 'flb-card-failure')).toHaveLength(0)
    expect(matchingClass(node, 'flb-card-advice')).toHaveLength(0)
    expect(matchingClass(node, 'flb-card-action')).toHaveLength(0)
    expect(matchingClass(node, 'flb-card-action-message')).toHaveLength(0)
    expect(chipTones(node)).toEqual(['warn'])
  })

  it('keeps dependency rows and retry messages for scheduled tasks', () => {
    const task = taskView({
      taskId: 't3',
      state: 'mystery',
      dependsOn: ['t1'],
      failureAdvice: { actions: ['重试'] },
    })
    const node = TaskCard({
      t,
      task,
      retry: { key: 'req-1:1:t3', busy: false, message: '已排队' },
      onOpen: () => undefined,
      onOpenRequirement: () => undefined,
      canRetry: true,
      onRetry: () => undefined,
    })
    const text = textOf(node)
    expect(text).toContain('task.mystery')
    expect(text).toContain('task.dependsOn: t1')
    expect(text).not.toContain('task.lastActivity')
    expect(text).toContain('已排队')
    expect(matchingClass(node, 'flb-card-action')).toHaveLength(0)
    expect(matchingClass(node, 'flb-card-action-message')).toHaveLength(1)
    expect(chipTones(node)).toEqual(['idle'])

    const retryable = TaskCard({
      t,
      task: taskView({ taskId: 't4', state: 'blocked', failureReason: '失败' }),
      retry: { key: 'req-1:1:t4', busy: false, message: '' },
      onOpen: () => undefined,
      onOpenRequirement: () => undefined,
      canRetry: true,
      onRetry: () => undefined,
    })
    expect(textOf(retryable)).toContain('task.retry')
    expect(matchingClass(retryable, 'flb-card-advice')).toHaveLength(0)
  })

  it('renders loading, error and ready states of the task panel', () => {
    const loading = TaskDetailPanel(panelProps({ state: { phase: 'loading', data: null } }))
    expect(textOf(oneClass(loading, 'flb-empty'))).toBe('page.loading')

    const failed = TaskDetailPanel(
      panelProps({ state: { phase: 'error', data: null, error: '读取失败' } }),
    )
    expect(textOf(oneClass(failed, 'flb-error-inline'))).toBe('读取失败')
    expect(propText(oneClass(failed, 'flb-error-inline'), 'role')).toBe('alert')

    const fallback = TaskDetailPanel(
      panelProps({ state: { phase: 'error', data: null, error: '' } }),
    )
    expect(textOf(fallback)).toContain('page.retry')

    const empty = TaskDetailPanel(panelProps({ state: { phase: 'ready', data: null } }))
    expect(textOf(empty)).toContain('task.detail')
    expect(matchingClass(empty, 'flb-error-inline')).toHaveLength(0)
    expect(matchingClass(empty, 'flb-empty')).toHaveLength(0)
  })

  it('renders the task panel body and keeps close and overlay clicks', () => {
    const onClose = vi.fn()
    const onRetry = vi.fn()
    const onOpenRequirement = vi.fn()
    const node = TaskDetailPanel(
      panelProps({
        task: taskView({ taskId: 't1' }),
        state: { phase: 'ready', data: taskDetailRich() },
        retry: { key: 'req-1:1:t1', busy: true, message: '重试中' },
        onRetry,
        onOpenRequirement,
        onClose,
      }),
    )
    const text = textOf(node)
    expect(text).toContain('task.detail')
    expect(text).toContain('t1 · req-1 · v1')
    expect(text).toContain('task.waitingInputBanner')
    expect(text).toContain('断言失败')
    expect(text).toContain('测试失败')
    expect(text).toContain('检查日志')
    expect(text).toContain('第一轮失败')
    expect(text).toContain('task.testLogTruncated')
    expect(text).toContain('task.reviewFindings')
    expect(text).toContain('task.evidence')
    expect(text).toContain('调用工具')
    expect(text).toContain('task.retryNotAllowed(reason=等待)')
    expect(propText(oneClass(node, 'flb-task-panel'), 'role')).toBe('dialog')
    expect(propText(oneClass(node, 'flb-task-overlay'), 'role')).toBe('presentation')

    const closeStop = stopEvent()
    clickElement(buttonByText(node, 'task.close'), closeStop)
    expect(closeStop.stopPropagation).toHaveBeenCalledOnce()
    expect(onClose).toHaveBeenCalledOnce()

    clickElement(oneClass(node, 'flb-task-overlay'))
    expect(onClose).toHaveBeenCalledTimes(2)

    const panelStop = stopEvent()
    clickElement(oneClass(node, 'flb-task-panel'), panelStop)
    expect(panelStop.stopPropagation).toHaveBeenCalledOnce()

    clickElement(buttonByText(node, 'task.retrying'))
    expect(onRetry).toHaveBeenCalledWith(expect.objectContaining({ taskId: 't1' }))
    clickElement(buttonByText(node, 'task.openRequirement'))
    expect(onOpenRequirement).toHaveBeenCalledWith('req-1')
  })

  it('renders a full task detail body', () => {
    const onRetry = vi.fn()
    const onOpenRequirement = vi.fn()
    const task = taskView({ taskId: 't1' })
    const data = taskDetailRich()
    const node = TaskDetailBody({
      t,
      data,
      task,
      retry: data.retry,
      onRetry,
      onOpenRequirement,
    })
    const text = textOf(node)
    expect(text).toContain('task.awaiting_input')
    expect(text).toContain('task.waitingInputBanner')
    expect(text).toContain('task.stopBanner')
    expect(text).toContain('task.heartbeatStale')
    expect(text).toContain('task.failureReason')
    expect(text).toContain('测试失败')
    expect(text).toContain('task.solution')
    expect(text).toContain('环境失败')
    expect(text).toContain('检查日志')
    expect(text).toContain('task.files: src/a.ts')
    expect(text).toContain('task.failureRounds')
    expect(text).toContain('第一轮失败')
    expect(text).toContain('task.testLog')
    expect(text).toContain('task.testLogMeta(path=/ws/test.log,bytes=1024)')
    expect(text).toContain('task.testLogTruncated')
    expect(text).toContain('task.review')
    expect(text).toContain('task.reviewVerdict')
    expect(text).toContain('task.reviewFindings')
    expect(text).toContain('task.reviewBlocking')
    expect(text).toContain('task.reviewNote')
    expect(text).toContain('task.evidence')
    expect(text).toContain('task.artifact')
    expect(text).toContain('detail.candidate: abcdef0123456789abcdef')
    expect(text).toContain('detail.authorization: owner')
    expect(text).toContain('hint.paths')
    expect(text).toContain('workspace: /ws')
    expect(text).toContain('sessions: dev / rev')
    expect(text).toContain('task.activity')
    expect(text).toContain('task.activityMeta(shown=2,total=5)')
    expect(text).toContain('调用工具')
    expect(text).toContain('消息')
    expect(text).toContain('task.retrying')
    expect(text).toContain('重试中')
    expect(text).toContain('task.retryNotAllowed(reason=等待)')

    clickElement(buttonByText(node, 'task.retrying'))
    expect(onRetry).toHaveBeenCalledWith(task)
    clickElement(buttonByText(node, 'task.openRequirement'))
    expect(onOpenRequirement).toHaveBeenCalledWith('req-1')
  })

  it('renders task body empty states without a run or evidence', () => {
    const task = taskView({ state: 'pending' })
    const node = TaskDetailBody(bodyProps({ task }))
    const text = textOf(node)
    expect(text).toContain('task.pending')
    expect(text).toContain('task.heartbeatNote')
    expect(text).toContain('task.retry')
    expect(text).toContain('task.reviewNone')
    expect(text).toContain('task.artifactMissing')
    expect(text).toContain('task.evidenceMissing')
    expect(text).toContain('task.noActivity')
    expect(matchingClass(node, 'flb-banner')).toHaveLength(0)
    expect(matchingClass(node, 'flb-card-failure')).toHaveLength(0)
    expect(matchingClass(node, 'flb-evidence')).toHaveLength(0)
  })

  it('falls back when optional task detail evidence is missing', () => {
    const onRetry = vi.fn()
    const data: DetailData = {
      run: taskView({ state: 'failed', updatedAt: '2020-01-01T00:00:00Z' }),
      task: taskView({ taskId: 't9', state: 'delivered' }),
      advice: { actions: ['重新执行'], cause: '' },
      testLogTail: '日志',
      review: { verdict: '', summary: '' },
      artifact: artifactFixture({ taskId: 't9', authorizationSource: 'owner' }),
      evidence: {},
      activity: [],
      retry: { key: 'x', busy: false, message: '' },
      waitingForInput: false,
    }
    const node = TaskDetailBody({
      t,
      data,
      task: taskView({ taskId: 't9' }),
      retry: data.retry,
      onRetry,
      onOpenRequirement: () => undefined,
    })
    const text = textOf(node)
    expect(text).toContain('task.solution')
    expect(text).toContain('重新执行')
    expect(text).toContain('task.testLog')
    expect(text).not.toContain('task.testLogTruncated')
    expect(text).toContain('task.testLogMeta(path=—,bytes=0)')
    expect(text).toContain('task.reviewVerdict')
    expect(text).toContain('task.evidence')
    expect(text).toContain('candidate: —')
    expect(text).toContain('test log: —')
    expect(text).toContain('sessions: — / —')
    expect(text).toContain('task.noActivity')
    expect(text).toContain('task.retry')
    expect(text).not.toContain('task.retryNotAllowed')
    expect(text).not.toContain('task.heartbeatStale')
    expect(matchingClass(node, 'flb-card-failure')).toHaveLength(0)
    expect(matchingClass(node, 'flb-evidence')).toHaveLength(2)
    expect(matchingClass(node, 'flb-task-activity')).toHaveLength(0)
    clickElement(buttonByText(node, 'task.retry'))
    expect(onRetry).toHaveBeenCalledWith(expect.objectContaining({ taskId: 't9' }))
  })

  it('falls back for unknown run states and sparse evidence fields', () => {
    const data: DetailData = {
      run: taskView({ state: 'mystery' }),
      failureRounds: [failureRoundFixture({ roundId: 'r9', stage: 'mystery' })],
      artifact: { taskId: 't1' },
      activity: [{ type: 'tool' }],
      activityTruncated: true,
    }
    const node = TaskDetailBody(bodyProps({ data }))
    const text = textOf(node)
    expect(text).toContain('task.mystery')
    expect(text).toContain('task.failureRounds')
    expect(text).toContain('task.activityMeta(shown=1,total=1)')
    expect(text).toContain('task.artifact')
    expect(text).toContain('detail.authorization: —')
    expect(chipTones(node)).toEqual(['idle'])
    expect(matchingClass(node, 'flb-task-activity-item')).toHaveLength(1)
  })
})

describe('part-04 issue card', () => {
  it('links a task issue and passes the issue to the opener', () => {
    const onOpen = vi.fn()
    const issue = {
      issueId: 'i1',
      reqId: 'req-1',
      title: '待修复问题',
      detail: '详情',
      severity: 'blocking',
      kind: 'bug',
      taskId: 't1',
    }
    const node = IssueCard({ t, issue, onOpen })
    const text = textOf(node)
    expect(propText(oneClass(node, 'flb-card'), 'data-severity')).toBe('blocking')
    expect(text).toContain('issue.severity.blocking')
    expect(text).toContain('issue.bug')
    expect(text).toContain('req-1')
    expect(text).toContain('issue.taskMeta(taskId=t1)')
    expect(text).toContain('待修复问题')
    expect(text).toContain('详情')
    expect(text).toContain('issue.openTask')
    expect(chipTones(node)).toEqual(['error', 'idle'])
    clickElement(oneClass(node, 'flb-card-head flb-card-toggle'))
    expect(onOpen).toHaveBeenCalledWith(issue)
    clickElement(buttonByText(node, 'issue.openTask'))
    expect(onOpen).toHaveBeenCalledTimes(2)
  })

  it('falls back to the requirement target and an unknown kind', () => {
    const onOpen = vi.fn()
    const issue = { issueId: 'i2', reqId: 'req-2', title: '问题二', severity: 'attention' }
    const node = IssueCard({ t, issue, onOpen })
    const text = textOf(node)
    expect(propText(oneClass(node, 'flb-card'), 'data-severity')).toBe('attention')
    expect(text).toContain('issue.severity.attention')
    expect(text).toContain('issue.undefined')
    expect(text).toContain('issue.openRequirement')
    expect(matchingClass(node, 'flb-card-meta')).toHaveLength(1)
    expect(chipTones(node)).toEqual(['warn', 'idle'])
    const buttons = buttonsByText(node, 'issue.openRequirement')
    expect(buttons).toHaveLength(1)
    clickElement(at(buttons, 0))
    expect(onOpen).toHaveBeenCalledWith(issue)

    const unknown = IssueCard({
      t,
      issue: { issueId: 'i3', reqId: 'req-3', title: '问题三', severity: 'weird', kind: 'bug' },
      onOpen,
    })
    expect(textOf(unknown)).toContain('issue.severity.weird')
    expect(propText(oneClass(unknown, 'flb-chip'), 'data-tone')).toBe('warn')
  })
})
