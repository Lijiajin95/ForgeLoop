import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { OpsPane, StageBoard, StageTaskRow } from '../src/client/parts/part-apply-04'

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
  useEffect: () => undefined,
  useCallback: (callback: unknown) => callback,
  useRef: (initial: unknown) => ({ current: initial }),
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
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const LABELS: Record<string, string> = {
  'ops.title': '运维监控',
  'ops.state.awaiting_decision': '待决定',
  'ops.attempt.failed': '失败',
  'ops.obs.latency': '延迟',
  'ops.monitor': '监控',
  'ops.monitor.healthy': '健康',
  'ops.monitor.disabled': '监控未启用',
  'ops.alert.on': '已开启',
  'ops.alert.off': '未开启',
  'task.running': '运行中',
  'stage.scenario.pass': '通过',
  'stage.scenario.fail': '未通过',
}

function translate(key: string, params?: Record<string, string | number>): string {
  const text = LABELS[key] ?? key
  if (!params) return text
  const pairs = Object.keys(params).map((name) => `${name}=${String(params[name])}`)
  return `${text}(${pairs.join(',')})`
}

type OpsProps = Parameters<typeof OpsPane>[0]
type BoardProps = Parameters<typeof StageBoard>[0]

function opsProps(overrides: Partial<OpsProps>): OpsProps {
  return {
    t: translate,
    filter: 'all',
    onAction: () => undefined,
    onFilter: () => undefined,
    onSelect: () => undefined,
    ...overrides,
  }
}

function boardProps(overrides: Partial<BoardProps>): BoardProps {
  return {
    t: translate,
    requirement: null,
    tasks: [],
    issues: [],
    detail: { phase: 'ready', reqId: 'req-1', data: {}, error: '' },
    onStageActivity: () => undefined,
    onSelectPoint: () => undefined,
    onOpenTask: () => undefined,
    onOpenQueue: () => undefined,
    ...overrides,
  }
}

function opsEvent(overrides: Partial<OpsEventView>): OpsEventView {
  return {
    eventId: 'ops-1',
    state: 'open',
    severity: 'major',
    title: '默认事件',
    resourceLabel: 'svc',
    checkId: 'check',
    openedAt: '2026-12-01T08:00:00Z',
    updatedAt: '2026-12-01T09:00:00Z',
    ...overrides,
  }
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
  const found = matchingClass(node, className).at(0)
  if (!found) throw new Error(`缺少 .${className}`)
  return found
}

function nthClass(node: unknown, className: string, index: number): ElementNode {
  const found = matchingClass(node, className).at(index)
  if (!found) throw new Error(`缺少第 ${index} 个 .${className}`)
  return found
}

function nthItem<T>(items: readonly T[], index: number): T {
  const item = items[index]
  if (item === undefined) throw new Error(`缺少第 ${index} 项`)
  return item
}

function propText(node: unknown, name: string): string {
  if (!isElement(node)) throw new Error('缺少元素')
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

function isClickHandler(value: unknown): value is () => void {
  return typeof value === 'function'
}

function clickElement(element: ElementNode): void {
  const handler = element.props['onClick']
  if (!isClickHandler(handler)) throw new Error('元素缺少 onClick')
  handler()
}

function stageColumn(node: unknown, stage: string): ElementNode {
  const found = matchingClass(node, 'flb-stagecol').find(
    (element) => propText(element, 'data-stage') === stage,
  )
  if (!found) throw new Error(`缺少阶段列：${stage}`)
  return found
}

function progressWidth(node: unknown): string {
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

interface OpsPaneFixture {
  readonly node: unknown
  readonly awaiting: OpsEventView
  readonly onAction: unknown
  readonly onFilter: unknown
  readonly onSelect: unknown
}

function opsPaneFixture(): OpsPaneFixture {
  const onAction = vi.fn()
  const onFilter = vi.fn()
  const onSelect = vi.fn()
  const awaitingDiagnosis = {
    proposedAction: { actionId: 'restart', params: { target: 'db' } },
    summary: '连接池占满',
    facts: ['连接数高', '慢查询'],
    hypotheses: [
      {
        title: '连接泄漏',
        status: 'open',
        reqId: 'ops-await',
        clarifications: [],
        statement: '连接泄漏',
        confidence: 0.8,
      },
    ],
  } satisfies OpsDiagnosisView
  const awaiting = opsEvent({
    eventId: 'ops-await',
    state: 'awaiting_decision',
    severity: 'critical',
    title: '数据库延迟',
    resourceLabel: 'db-main',
    checkId: 'check-latency',
    impact: '看板延迟',
    humanInvolved: true,
    diagnosis: awaitingDiagnosis,
  })
  const recovered = opsEvent({
    eventId: 'ops-recovered',
    state: 'recovered',
    severity: 'major',
    title: '磁盘已恢复',
    resourceLabel: 'gateway',
    checkId: 'check-disk',
    diagnosis: { summary: '自动清理' },
  })
  const closed = opsEvent({
    eventId: 'ops-closed',
    state: 'closed',
    severity: 'minor',
    title: '历史事件',
    resourceLabel: 'cache',
    checkId: 'check-cache',
    fixRequirementId: 'req-9',
  })
  const detail = {
    phase: 'ready',
    eventId: 'ops-await',
    error: '',
    data: {
      diagnosis: awaitingDiagnosis,
      resource: { label: 'db-main-primary' },
      attempts: [
        {
          actionId: 'a1',
          actionDefId: 'restart-db',
          state: 'failed',
          exitCode: 1,
          detail: '执行超时',
          evidencePath: '/evidence/a1',
          authorizationSource: 'owner',
        },
        { actionId: 'a2', actionDefId: 'probe', state: 'queued' },
      ],
      observations: [
        {
          seq: 1,
          at: '2026-12-01T09:30:00Z',
          kind: 'latency',
          summary: 'P99 上升',
          evidencePath: '/evidence/o1',
          title: '延迟观测',
          status: 'open',
          reqId: 'ops-await',
          clarifications: [],
        },
        {
          seq: 2,
          at: '2026-12-01T09:40:00Z',
          kind: 'budget',
          summary: 'CPU 正常',
          title: '预算观测',
          status: 'open',
          reqId: 'ops-await',
          clarifications: [],
        },
      ],
      event: { humanReason: '值班确认' },
    },
  }
  const monitor = {
    enabled: true,
    status: 'healthy',
    host: { cpuPercent: 92, memoryUsedPercent: 96, load1: 5.2 },
    sources: { processes: 3, latency: 2, logs: 1, alerts: 1, checks: 4 },
    heartbeat: { configured: true, at: '2026-12-01T09:50:00Z', ok: true },
    issues: 2,
    providers: ['prometheus', 'loki'],
    summary: '全部正常',
    lastScanAt: '2026-12-01T09:55:00Z',
  }
  const node = OpsPane(
    opsProps({
      data: {
        summary: {
          stats: { active: 2, awaitingDecision: 1, unresolved: 0 },
          monitor,
          alerts: { webhook: true },
        },
        events: [awaiting, recovered, closed],
      },
      selectedId: 'ops-await',
      detail,
      busy: { eventId: 'ops-await', message: '正在执行' },
      onAction,
      onFilter,
      onSelect,
    }),
  )
  return { node, awaiting, onAction, onFilter, onSelect }
}

function expectOpsSummary(node: unknown): void {
  expect(textOf(node)).toContain('运维监控')
  expect(matchingClass(node, 'flb-ops-stat-value').map((item) => textOf(item))).toEqual([
    '2',
    '1',
    '0',
    '0',
  ])

  const monitorNode = oneClass(node, 'flb-ops-monitor')
  expect(propText(monitorNode, 'data-status')).toBe('healthy')
  expect(propText(oneClass(monitorNode, 'flb-chip'), 'data-tone')).toBe('success')
  expect(textOf(monitorNode)).toContain('健康')
  expect(textOf(monitorNode)).toContain('已开启')
  expect(textOf(monitorNode)).toContain('ops.monitor.heartbeatOk')
  expect(textOf(monitorNode)).toContain('processes=3')
  expect(textOf(monitorNode)).toContain('ids=prometheus, loki')
  expect(textOf(monitorNode)).toContain('ops.monitor.last')
  expect(textOf(monitorNode)).toContain('全部正常')
  expect(matchingClass(node, 'flb-ops-metric').map((item) => propText(item, 'data-tone'))).toEqual([
    'error',
    'error',
    'warn',
    'warn',
  ])
  expect(matchingClass(node, 'flb-ops-metric-value').map((item) => textOf(item))).toEqual([
    '92%',
    '96%',
    '5.2',
    '2',
  ])
}

function expectOpsCardsAndDetail(
  node: unknown,
  awaiting: OpsEventView,
  onAction: unknown,
  onSelect: unknown,
): void {
  const cards = matchingClass(node, 'flb-ops-card')
  expect(cards).toHaveLength(3)
  expect(propText(nthItem(cards, 0), 'data-selected')).toBe('true')
  expect(propText(nthItem(cards, 1), 'data-selected')).toBe('false')
  expect(textOf(cards[0])).toContain('待决定')
  expect(textOf(cards[1])).toContain('磁盘已恢复')

  const detailPane = oneClass(node, 'flb-ops-detail-pane')
  const kvValues = matchingClass(detailPane, 'flb-kv-value').map((item) => textOf(item))
  expect(kvValues).toContain('db-main-primary')
  expect(kvValues).toContain('check-latency')
  expect(textOf(detailPane)).toContain('ops.impact')
  expect(textOf(detailPane)).toContain('看板延迟')
  expect(textOf(detailPane)).toContain('ops.proposed')
  expect(textOf(detailPane)).toContain('restart')
  expect(textOf(detailPane)).toContain('{"target":"db"}')
  expect(textOf(detailPane)).toContain('连接数高')
  expect(textOf(detailPane)).toContain('连接泄漏（0.8）')
  expect(textOf(detailPane)).toContain('restart-db · 失败 · ops.exit 1')
  expect(textOf(detailPane)).toContain('/evidence/a1')
  expect(textOf(detailPane)).toContain('probe · queued')
  expect(textOf(detailPane)).toContain('延迟')
  expect(textOf(detailPane)).toContain('P99 上升')
  expect(textOf(detailPane)).toContain('/evidence/o1')
  expect(textOf(detailPane)).toContain('budget')
  expect(textOf(detailPane)).toContain('正在执行')
  expect(textOf(detailPane)).toContain('ops.humanNote：值班确认')

  const actions = matchingClass(detailPane, 'flb-card-action')
  expect(actions.map((item) => textOf(item))).toEqual(['ops.approve', 'ops.decline', 'ops.close'])
  clickElement(nthItem(actions, 0))
  expect(onAction).toHaveBeenCalledWith(awaiting, 'ops-decide', { decision: 'approve' })
  clickElement(nthItem(actions, 1))
  expect(onAction).toHaveBeenCalledWith(awaiting, 'ops-decide', { decision: 'decline' })
  clickElement(nthItem(actions, 2))
  expect(onAction).toHaveBeenCalledWith(awaiting, 'ops-close', {})
  clickElement(nthItem(cards, 1))
  expect(onSelect).toHaveBeenCalledWith('ops-recovered')
}

function expectOpsFilter(node: unknown, onFilter: unknown): void {
  const filterBar = oneClass(node, 'flb-toolbar')
  expect(propText(buttonByText(filterBar, 'ops.all'), 'aria-pressed')).toBe('true')
  expect(propText(buttonByText(filterBar, 'ops.active'), 'aria-pressed')).toBe('false')
  clickElement(buttonByText(filterBar, 'ops.active'))
  expect(onFilter).toHaveBeenCalledWith('active')
}

interface StageBoardFixture {
  readonly node: unknown
  readonly boardInput: Pick<BoardProps, 'requirement' | 'tasks' | 'detail'>
  readonly setAllScenarios: unknown
  readonly onStageActivity: unknown
  readonly onSelectPoint: unknown
  readonly onOpenTask: unknown
  readonly onOpenQueue: unknown
}

function stageBoardFixture(): StageBoardFixture {
  const onStageActivity = vi.fn()
  const onSelectPoint = vi.fn()
  const onOpenTask = vi.fn()
  const onOpenQueue = vi.fn()
  const requirement = {
    reqId: 'req-1',
    status: 'developing',
    version: 2,
    title: '运维看板',
    planVersion: 1,
  }
  const planTasks = [
    {
      taskId: 't1',
      reqId: 'req-1',
      planVersion: 1,
      state: 'delivered',
      goal: '实现告警列表',
      covers: ['BP-1'],
      dependsOn: [],
      files: [],
    },
    {
      taskId: 't2',
      reqId: 'req-1',
      planVersion: 1,
      state: 'running',
      goal: '实现筛选',
      dependsOn: [],
      files: [],
    },
  ]
  const boardTasks = [
    {
      taskId: 't1',
      reqId: 'req-1',
      planVersion: 1,
      state: 'delivered',
      goal: '实现告警列表',
      dependsOn: [],
      files: [],
      run: { state: 'delivered' },
    },
    {
      taskId: 't2',
      reqId: 'req-1',
      planVersion: 1,
      state: 'running',
      goal: '实现筛选',
      dependsOn: [],
      files: [],
      failureReason: 'lint 失败',
      run: { state: 'running' },
    },
  ]
  const detail = {
    phase: 'ready',
    reqId: 'req-1',
    error: '',
    data: {
      analysis: {
        requirementVersion: 2,
        goal: '运维看板',
        businessPoints: [
          { id: 'BP-1', behavior: '展示告警' },
          { id: 'BP-2', behavior: '支持筛选' },
        ],
        acceptanceItems: [
          {
            title: '验收一',
            status: 'confirmed',
            reqId: 'req-1',
            clarifications: [],
            pointIds: ['BP-1'],
            then: '告警可见',
          },
          {
            title: '验收二',
            status: 'draft',
            reqId: 'req-1',
            clarifications: [],
            pointIds: [],
            then: '未关联验收',
          },
        ],
      },
      latestPlan: { planVersion: 1, tasks: planTasks },
      progress: { total: 2, delivered: 1 },
      analysisActivity: [{ attempt: 1, outcome: 'failed' }],
      verificationActivity: [{ attemptNumber: 1, candidateSha256: 'previous-sha' }],
      verification: {
        candidateSha256: 'abcdef0123456789abcdef',
        verifiedAt: '2026-12-01T12:00:00Z',
        summary: '全部场景通过',
        blocking: ['阻塞一'],
        scenarios: [
          { scenario: '场景一', status: 'pass' },
          { scenario: '场景二', status: 'fail' },
          { scenario: '场景三' },
          { scenario: '场景四', status: 'pass' },
          { scenario: '场景五', status: 'fail' },
          { scenario: '场景六', status: 'pass' },
          { scenario: '场景七', status: 'pass' },
        ],
      },
    },
  }
  const setAllScenarios = vi.fn()
  vi.spyOn(fakeReact, 'useState').mockReturnValue([false, setAllScenarios])
  const node = StageBoard(
    boardProps({
      requirement,
      tasks: boardTasks,
      issues: [{ issueId: 'i1', reqId: 'req-1', title: '待修复问题', severity: 'major' }],
      detail,
      selectedPoint: 'BP-1',
      onStageActivity,
      onSelectPoint,
      onOpenTask,
      onOpenQueue,
    }),
  )
  return {
    node,
    boardInput: { requirement, tasks: boardTasks, detail },
    setAllScenarios,
    onStageActivity,
    onSelectPoint,
    onOpenTask,
    onOpenQueue,
  }
}

function expectStageProduct(node: unknown, onSelectPoint: unknown): void {
  const product = stageColumn(node, 'product')
  const points = matchingClass(product, 'flb-point')
  expect(points).toHaveLength(2)
  expect(propText(nthItem(points, 0), 'aria-pressed')).toBe('true')
  expect(propText(nthItem(points, 1), 'aria-pressed')).toBe('false')
  expect(textOf(points[0])).toContain('BP-1')
  expect(textOf(points[0])).toContain('展示告警')
  expect(textOf(points[0])).toContain('stage.acceptance：告警可见')
  expect(textOf(points[0])).toContain('stage.covers(ids=t1)')
  expect(textOf(points[1])).toContain('stage.noCovers')
  expect(textOf(points[1])).not.toContain('stage.acceptance')
  expect(textOf(oneClass(product, 'flb-stage-unlinked'))).toContain('未关联验收')
  clickElement(nthItem(points, 1))
  expect(onSelectPoint).toHaveBeenCalledWith('BP-2')
  clickElement(nthItem(points, 0))
  expect(onSelectPoint).toHaveBeenCalledWith('')
}

function expectStageDevelopment(node: unknown, onOpenTask: unknown, onSelectPoint: unknown): void {
  const development = stageColumn(node, 'development')
  expect(textOf(development)).toContain('stage.deliveredCount(delivered=1,total=2)')
  expect(progressWidth(development)).toBe('50%')
  const rows = matchingClass(development, 'flb-stage-task')
  expect(rows).toHaveLength(2)
  expect(propText(nthItem(rows, 0), 'data-dim')).toBe('false')
  expect(propText(nthItem(rows, 1), 'data-dim')).toBe('true')
  expect(propText(oneClass(rows[0], 'flb-chip'), 'data-tone')).toBe('success')
  expect(propText(oneClass(rows[1], 'flb-chip'), 'data-tone')).toBe('warn')
  expect(textOf(rows[0])).toContain('task.delivered')
  expect(textOf(rows[1])).toContain('运行中')
  expect(textOf(rows[1])).toContain('lint 失败')
  clickElement(buttonByText(rows[0], '实现告警列表'))
  expect(onOpenTask).toHaveBeenCalledWith('t1', 'overview')
  clickElement(buttonByText(rows[0], 'stage.execution'))
  expect(onOpenTask).toHaveBeenCalledWith('t1', 'activity')
  clickElement(buttonByText(development, 'stage.showAll'))
  expect(onSelectPoint).toHaveBeenCalledWith('')
}

function expectStageVerification(node: unknown, setAllScenarios: unknown): void {
  const verification = stageColumn(node, 'verification')
  expect(textOf(verification)).toContain('stage.verification.candidate(sha=abcdef0123456789…)')
  expect(textOf(verification)).toContain('全部场景通过')
  expect(textOf(oneClass(verification, 'flb-banner'))).toBe('阻塞一')
  expect(textOf(oneClass(verification, 'flb-stage-anomaly'))).toContain('wb.error')
  const scenarios = matchingClass(verification, 'flb-verify-scenario')
  expect(scenarios).toHaveLength(5)
  expect(scenarios.map((item) => propText(oneClass(item, 'flb-chip'), 'data-tone'))).toEqual([
    'success',
    'error',
    'idle',
    'success',
    'error',
  ])
  expect(textOf(scenarios[0])).toContain('通过')
  expect(textOf(scenarios[1])).toContain('未通过')
  expect(textOf(scenarios[2])).toContain('stage.scenario.undefined')
  clickElement(buttonByText(verification, 'stage.verification.more(count=2)'))
  expect(setAllScenarios).toHaveBeenCalledWith(true)
  expect(textOf(verification)).toContain('stage.verification.history(count=1)')
}

function expectStageExpanded(
  input: Pick<BoardProps, 'requirement' | 'tasks' | 'detail'>,
  setAllScenarios: unknown,
): void {
  const { requirement, tasks, detail } = input
  vi.spyOn(fakeReact, 'useState').mockReturnValue([true, setAllScenarios])
  const expandedNode = StageBoard(
    boardProps({
      requirement,
      tasks,
      issues: [],
      detail,
      selectedPoint: '',
    }),
  )
  expect(
    matchingClass(stageColumn(expandedNode, 'verification'), 'flb-verify-scenario'),
  ).toHaveLength(7)
  expect(textOf(expandedNode)).not.toContain('stage.verification.more')
  expect(textOf(stageColumn(expandedNode, 'development'))).not.toContain('stage.showAll')
  expect(textOf(stageColumn(expandedNode, 'development'))).not.toContain('stage.issues')
}

function expectStageFooters(node: unknown, onStageActivity: unknown, onOpenQueue: unknown): void {
  const productFooter = oneClass(stageColumn(node, 'product'), 'flb-stage-foot')
  clickElement(buttonByText(productFooter, 'stage.execution'))
  expect(onStageActivity).toHaveBeenCalledWith('product')
  const developmentFooter = oneClass(stageColumn(node, 'development'), 'flb-stage-foot')
  clickElement(buttonByText(developmentFooter, 'stage.issues(count=1)'))
  expect(onOpenQueue).toHaveBeenCalledOnce()
  const verificationFooter = oneClass(stageColumn(node, 'verification'), 'flb-stage-foot')
  const verification = stageColumn(node, 'verification')
  const history = elementsOf(verification).filter(
    (element) =>
      element.type === 'button' && textOf(element) === 'stage.verification.history(count=1)',
  )
  expect(history).toHaveLength(1)
  expect(textOf(verification)).not.toContain('stage.execution')
  clickElement(buttonByText(verificationFooter, 'stage.verification.history(count=1)'))
  expect(onStageActivity).toHaveBeenCalledWith('verification')
}

function expectStageScroll(node: unknown): void {
  const scrollIntoView = vi.fn()
  const querySelector = vi.fn(() => ({ scrollIntoView }))
  vi.stubGlobal('document', { querySelector })
  clickElement(nthClass(node, 'flb-narrow-stage', 0))
  expect(querySelector).toHaveBeenCalledWith('.flb-stagecol[data-stage="product"]')
  expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start' })

  vi.stubGlobal('document', { querySelector: () => ({}) })
  expect(() => {
    clickElement(nthClass(node, 'flb-narrow-stage', 1))
  }).not.toThrow()

  vi.unstubAllGlobals()
  expect(() => {
    clickElement(nthClass(node, 'flb-narrow-stage', 2))
  }).not.toThrow()
}

describe('ops pane', () => {
  it('shows the request error before data arrives and the loading copy without one', () => {
    const failed = OpsPane(opsProps({ data: null, error: '网关超时' }))
    expect(textOf(failed)).toContain('网关超时')
    expect(propText(oneClass(failed, 'flb-main-pane'), 'className')).toBe('flb-main-pane')
    expect(matchingClass(failed, 'flb-error')).toHaveLength(1)

    const loading = OpsPane(opsProps({ data: null }))
    expect(textOf(oneClass(loading, 'flb-empty'))).toBe('ops.loading')
  })

  it('keeps a summary with no event list in the empty state', () => {
    const node = OpsPane(opsProps({ data: { summary: { stats: {} } } }))
    expect(textOf(oneClass(node, 'flb-ops-empty-title'))).toBe('ops.empty')
    expect(matchingClass(node, 'flb-ops-card')).toHaveLength(0)
  })

  it('uses the card diagnosis when the matching event has no detail payload', () => {
    const event = opsEvent({
      state: 'external_observation',
      diagnosis: { proposedAction: { actionId: 'inspect' } },
    })
    const node = OpsPane(
      opsProps({
        data: { events: [event] },
        detail: { phase: 'ready', eventId: event.eventId, data: null, error: '' },
      }),
    )
    for (const section of ['flb-ops-card-head', 'flb-ops-detail-head']) {
      const state = nthClass(oneClass(node, section), 'flb-chip', 1)
      expect(textOf(state)).toBe('external_observation')
      expect(propText(state, 'data-tone')).toBe('idle')
    }
    expect(textOf(oneClass(node, 'flb-ops-detail-pane'))).toContain('inspect {}')
  })

  it('renders stats, monitor metrics, event cards and the selected diagnosis', () => {
    const fixture = opsPaneFixture()
    expect(textOf(fixture.node)).toContain('运维监控')
    expectOpsSummary(fixture.node)
    expectOpsCardsAndDetail(fixture.node, fixture.awaiting, fixture.onAction, fixture.onSelect)
    expectOpsFilter(fixture.node, fixture.onFilter)
  })

  it('filters to active events and reports when the filter hides every event', () => {
    const recovered = opsEvent({
      eventId: 'ops-recovered',
      state: 'recovered',
      title: '磁盘恢复',
      diagnosis: { summary: '已自愈' },
    })
    const node = OpsPane(
      opsProps({
        data: { summary: { stats: {} }, events: [recovered] },
        filter: 'active',
      }),
    )
    expect(textOf(node)).toContain('ops.noEvents')
    expect(matchingClass(node, 'flb-ops-card')).toHaveLength(0)
    expect(matchingClass(node, 'flb-ops-stat-value').map((item) => textOf(item))).toEqual([
      '0',
      '0',
      '0',
      '0',
    ])
    expect(matchingClass(node, 'flb-ops-monitor')).toHaveLength(0)
  })

  it('falls back to the first visible event and ignores a detail for another event', () => {
    const recovered = opsEvent({
      eventId: 'ops-recovered',
      state: 'recovered',
      severity: 'major',
      title: '磁盘恢复',
      diagnosis: { summary: '已自愈' },
    })
    const node = OpsPane(
      opsProps({
        data: { events: [recovered] },
        filter: 'all',
        selectedId: 'missing-id',
        detail: { phase: 'ready', eventId: 'another-event', data: null, error: '' },
        busy: { eventId: 'other-event', message: '其它事件处理中' },
      }),
    )
    const card = oneClass(node, 'flb-ops-card')
    expect(propText(card, 'data-selected')).toBe('true')
    expect(textOf(oneClass(node, 'flb-empty'))).toContain('ops.loading')
    expect(textOf(node)).not.toContain('其它事件处理中')
  })

  it('offers a fix request for a recovered event and no action for a closed event', () => {
    const onAction = vi.fn()
    const recoveredDiagnosis = { summary: '自动恢复' } satisfies OpsDiagnosisView
    const recovered = opsEvent({
      eventId: 'ops-recovered',
      state: 'recovered',
      severity: 'weird',
      title: '已恢复',
      recoveredAt: '2026-12-01T10:00:00Z',
      humanInvolved: true,
      diagnosis: recoveredDiagnosis,
    })
    const node = OpsPane(
      opsProps({
        data: { events: [recovered] },
        selectedId: 'ops-recovered',
        detail: {
          phase: 'ready',
          eventId: 'ops-recovered',
          error: '',
          data: { diagnosis: recoveredDiagnosis },
        },
        onAction,
      }),
    )
    const detailPane = oneClass(node, 'flb-ops-detail-pane')
    const kvLabels = matchingClass(detailPane, 'flb-kv-label').map((item) => textOf(item))
    expect(kvLabels).toContain('ops.recoveredAt')
    expect(kvLabels).not.toContain('ops.fix')
    expect(propText(oneClass(detailPane, 'flb-chip'), 'data-tone')).toBe('idle')
    expect(textOf(detailPane)).toContain('ops.severity.weird')
    expect(textOf(detailPane)).toContain('ops.noAction')
    expect(textOf(detailPane)).toContain('自动恢复')
    expect(textOf(detailPane)).toContain('ops.humanNote：')
    const actions = matchingClass(detailPane, 'flb-card-action')
    expect(actions.map((item) => textOf(item))).toEqual(['ops.close', 'ops.requestFix'])
    clickElement(nthItem(actions, 1))
    expect(onAction).toHaveBeenCalledWith(recovered, 'ops-request-fix', {})

    const fallbackNode = OpsPane(
      opsProps({
        data: { events: [recovered] },
        selectedId: 'ops-recovered',
        detail: { phase: 'ready', eventId: 'ops-recovered', error: '', data: {} },
      }),
    )
    const fallbackDetail = oneClass(fallbackNode, 'flb-ops-detail-pane')
    expect(textOf(fallbackDetail)).toContain('自动恢复')
    expect(matchingClass(fallbackDetail, 'flb-card-action').map((item) => textOf(item))).toEqual([
      'ops.close',
    ])

    const closed = opsEvent({
      eventId: 'ops-closed',
      state: 'closed',
      severity: 'minor',
      title: '历史事件',
      impact: '',
      lastObservation: '最后观测',
      fixRequirementId: 'req-9',
    })
    const bare = opsEvent({
      eventId: 'ops-bare',
      state: 'open',
      severity: 'minor',
      title: '裸事件',
    })
    const closedNode = OpsPane(
      opsProps({
        data: { events: [closed, bare] },
        selectedId: 'ops-closed',
        detail: { phase: 'ready', eventId: 'ops-closed', error: '', data: {} },
      }),
    )
    const closedDetail = oneClass(closedNode, 'flb-ops-detail-pane')
    expect(matchingClass(closedDetail, 'flb-card-action')).toHaveLength(0)
    expect(matchingClass(closedDetail, 'flb-kv-label').map((item) => textOf(item))).toContain(
      'ops.fix',
    )
    expect(textOf(closedDetail)).toContain('req-9')
    const cards = matchingClass(closedNode, 'flb-ops-card')
    expect(textOf(cards[0])).toContain('最后观测')
    expect(textOf(cards[0])).toContain('closed')
  })

  it('shows a recorded detail error instead of the loading placeholder', () => {
    const awaiting = opsEvent({ eventId: 'ops-await', state: 'awaiting_decision', title: '待处理' })
    const node = OpsPane(
      opsProps({
        data: { events: [awaiting] },
        selectedId: 'ops-await',
        detail: { phase: 'error', eventId: 'ops-await', data: null, error: '详情读取失败' },
      }),
    )
    expect(textOf(oneClass(node, 'flb-error'))).toBe('详情读取失败')
    expect(matchingClass(node, 'flb-ops-detail-pane')).toHaveLength(0)
  })

  it('renders every monitor state, metric tier and heartbeat outcome', () => {
    const disabled = OpsPane(
      opsProps({ data: { summary: { monitor: { enabled: false } }, events: [] } }),
    )
    expect(textOf(disabled)).toContain('监控未启用')
    expect(textOf(disabled)).toContain('ops.monitor.disabledHint')
    expect(propText(oneClass(disabled, 'flb-ops-monitor'), 'data-status')).toBe('idle')
    expect(matchingClass(disabled, 'flb-ops-metric')).toHaveLength(0)
    expect(textOf(disabled)).toContain('ops.empty')

    const idle = OpsPane(
      opsProps({ data: { summary: { monitor: { enabled: true } }, events: [] } }),
    )
    const idleMonitor = oneClass(idle, 'flb-ops-monitor')
    expect(propText(idleMonitor, 'data-status')).toBe('idle')
    expect(textOf(idleMonitor)).toContain('ops.monitor.never')
    expect(textOf(idleMonitor)).toContain('ops.monitor.heartbeatNever')
    expect(textOf(idleMonitor)).toContain('ids=—')
    expect(textOf(idleMonitor)).toContain('未开启')
    expect(
      matchingClass(idle, 'flb-ops-metric').map((item) => propText(item, 'data-tone')),
    ).toEqual(['success', 'success', 'success', 'idle'])
    expect(matchingClass(idle, 'flb-ops-stats')).toHaveLength(0)

    const degraded = OpsPane(
      opsProps({
        data: {
          summary: {
            monitor: {
              enabled: true,
              status: 'degraded',
              host: { cpuPercent: 75, memoryUsedPercent: 82, load1: 0.5 },
              sources: {},
              heartbeat: { configured: true },
              issues: 0,
              summary: '采集摘要',
              error: '采集失败',
            },
            alerts: { webhook: false },
          },
          events: [],
        },
      }),
    )
    const degradedMonitor = oneClass(degraded, 'flb-ops-monitor')
    expect(propText(degradedMonitor, 'data-status')).toBe('degraded')
    expect(textOf(degradedMonitor)).toContain('ops.monitor.heartbeatPending')
    expect(textOf(degradedMonitor)).toContain('未开启')
    expect(textOf(degradedMonitor)).toContain('采集摘要')
    expect(textOf(oneClass(degraded, 'flb-error'))).toBe('采集失败')
    expect(
      matchingClass(degraded, 'flb-ops-metric').map((item) => propText(item, 'data-tone')),
    ).toEqual(['warn', 'warn', 'success', 'idle'])

    const failing = OpsPane(
      opsProps({
        data: {
          summary: {
            monitor: {
              enabled: true,
              status: 'weird',
              host: { cpuPercent: 10, memoryUsedPercent: 5, load1: 0 },
              heartbeat: { configured: true, at: '2026-12-01T10:00:00Z', ok: false },
              lastScanAt: '2026-12-01T10:01:00Z',
            },
          },
          events: [],
        },
      }),
    )
    const failingMonitor = oneClass(failing, 'flb-ops-monitor')
    expect(propText(failingMonitor, 'data-status')).toBe('weird')
    expect(textOf(failingMonitor)).toContain('ops.monitor.heartbeatFail')
    expect(textOf(failingMonitor)).toContain('ops.monitor.last')
    expect(
      matchingClass(failing, 'flb-ops-metric').map((item) => propText(item, 'data-tone')),
    ).toEqual(['success', 'success', 'success', 'idle'])
  })
})

describe('analysis revision on the stage board', () => {
  it.each([1, undefined])(
    'keeps old or unbound analysis out of the revised stage (%s)',
    (revision) => {
      const analysis = {
        ...(revision === undefined ? {} : { requirementVersion: revision }),
        businessPoints: [{ id: 'BP-1', behavior: '旧版业务要点' }],
      }
      const node = StageBoard(
        boardProps({
          requirement: {
            reqId: 'req-1',
            status: 'analysis_pending',
            version: 2,
            planVersion: null,
          },
          detail: {
            phase: 'ready',
            reqId: 'req-1',
            error: '',
            data: {
              analysis,
              analysisActivity: [{ attempt: 1, requirementVersion: 1, outcome: 'failed' }],
            },
          },
        }),
      )
      expect(textOf(node)).not.toContain('stage.product.ready')
      expect(textOf(node)).not.toContain('stage.product.failed')
      expect(textOf(node)).not.toContain('旧版业务要点')
      expect(textOf(node)).toContain('stage.product.previous')
      expect(textOf(node)).toContain('stage.execution')
    },
  )

  it('shows confirmed current analysis and ignores a failure from the previous version', () => {
    const requirement = { reqId: 'req-1', status: 'specified', version: 2, planVersion: null }
    const detail = {
      phase: 'ready',
      reqId: 'req-1',
      error: '',
      data: { analysisActivity: [{ attempt: 1, requirementVersion: 1, outcome: 'failed' }] },
    }
    expect(textOf(StageBoard(boardProps({ requirement, detail })))).not.toContain(
      'stage.product.failed',
    )
    const analysis = {
      requirementVersion: 2,
      businessPoints: [{ id: 'BP-2', behavior: '新版业务要点' }],
    }
    const node = StageBoard(
      boardProps({ requirement, detail: { ...detail, data: { ...detail.data, analysis } } }),
    )
    expect(textOf(node)).toContain('stage.product.ready')
    expect(textOf(node)).toContain('新版业务要点')
  })
})

describe('stage board', () => {
  it('asks for a requirement instead of rendering an empty board', () => {
    const node = StageBoard(boardProps({}))
    expect(textOf(node)).toBe('page.empty')
  })

  it('marks every column as loading while the detail request is in flight', () => {
    const node = StageBoard(
      boardProps({
        requirement: { reqId: 'req-1', status: 'developing', version: 1, planVersion: 1 },
        detail: { phase: 'loading', reqId: 'req-1', data: null, error: '' },
      }),
    )
    expect(matchingClass(node, 'flb-stagecol')).toHaveLength(3)
    expect(matchingClass(node, 'flb-narrow-stage')).toHaveLength(3)
    expect(textOf(node)).toContain('wb.noExecutionHint')
    expect(
      matchingClass(node, 'flb-narrow-stage').map((item) =>
        propText(oneClass(item, 'flb-chip'), 'data-tone'),
      ),
    ).toEqual(['idle', 'idle', 'idle'])
  })

  it('shows the inline error in the product and verification columns', () => {
    const requirement = { reqId: 'req-1', status: 'developing', version: 1, planVersion: 1 }
    const fallback = StageBoard(
      boardProps({
        requirement,
        detail: { phase: 'error', reqId: 'req-1', data: null, error: '' },
      }),
    )
    const inlineErrors = matchingClass(fallback, 'flb-error-inline')
    expect(inlineErrors).toHaveLength(2)
    expect(inlineErrors.every((item) => propText(item, 'role') === 'alert')).toBe(true)
    expect(textOf(fallback)).toContain('wb.error')
    expect(
      matchingClass(fallback, 'flb-narrow-stage').map((item) =>
        propText(oneClass(item, 'flb-chip'), 'data-tone'),
      ),
    ).toEqual(['error', 'error', 'error'])

    const recorded = StageBoard(
      boardProps({
        requirement,
        detail: { phase: 'error', reqId: 'req-1', data: null, error: '细节读取失败' },
      }),
    )
    expect(textOf(recorded)).toContain('细节读取失败')
  })

  it('keeps the stage empty states explicit when nothing has been recorded', () => {
    const node = StageBoard(
      boardProps({
        requirement: { reqId: 'req-1', status: 'developing', version: 1, planVersion: null },
        detail: { phase: 'ready', reqId: 'req-1', data: {}, error: '' },
      }),
    )
    const text = textOf(node)
    expect(text).toContain('stage.product.empty')
    expect(text).toContain('stage.dev.planning')
    expect(text).toContain('stage.verify.none')
    expect(text).toContain('stage.noPoints')
    expect(text).toContain('wb.noExecutionHint')
    expect(text).toContain('stage.verification.empty')
    expect(matchingClass(node, 'flb-point')).toHaveLength(0)
    expect(matchingClass(node, 'flb-stage-task')).toHaveLength(0)
    expect(matchingClass(node, 'flb-verify-scenario')).toHaveLength(0)
    expect(matchingClass(node, 'flb-stage-unlinked')).toHaveLength(0)
    expect(text).not.toContain('stage.verification.history')
    expect(text).not.toContain('stage.issues')
    expect(
      matchingClass(node, 'flb-muted').filter((item) => textOf(item) === 'stage.noActivity'),
    ).toHaveLength(2)
  })

  it('lists queued board tasks before a plan exists', () => {
    const node = StageBoard(
      boardProps({
        requirement: { reqId: 'req-1', status: 'specified', version: 1, planVersion: null },
        tasks: [
          {
            taskId: 'q1',
            reqId: 'req-1',
            planVersion: 1,
            state: 'pending',
            goal: '排队任务',
            dependsOn: [],
            files: [],
            run: { state: 'pending' },
          },
        ],
        detail: { phase: 'ready', reqId: 'req-1', data: {}, error: '' },
      }),
    )
    const development = stageColumn(node, 'development')
    const rows = matchingClass(development, 'flb-stage-task')
    expect(rows).toHaveLength(1)
    expect(textOf(rows[0])).toContain('排队任务')
    expect(textOf(rows[0])).toContain('stage.noCovers')
    expect(textOf(development)).toContain('stage.deliveredCount(delivered=0,total=1)')
    expect(progressWidth(development)).toBe('0%')
  })

  it('keeps pending tasks and an unknown candidate visible when a plan arrives before live rows', () => {
    const node = StageBoard(
      boardProps({
        requirement: { reqId: 'req-1', status: 'specified', version: 1, planVersion: 1 },
        detail: {
          phase: 'ready',
          reqId: 'req-1',
          error: '',
          data: {
            latestPlan: {
              planVersion: 1,
              tasks: [
                {
                  reqId: 'req-1',
                  taskId: 'new-task',
                  planVersion: 1,
                  state: 'pending',
                  goal: '等待启动',
                  dependsOn: [],
                  files: [],
                },
              ],
            },
            verification: { verdict: 'pass', summary: '验证记录' },
          },
        },
      }),
    )
    expect(textOf(oneClass(node, 'flb-stage-task'))).toContain('等待启动')
    expect(textOf(oneClass(node, 'flb-stage-candidate'))).toContain(
      'stage.verification.candidate(sha=—)',
    )
    expect(progressWidth(stageColumn(node, 'development'))).toBe('0%')
  })

  it('keeps an invalid negative progress total from producing a negative bar width', () => {
    const { boardInput } = stageBoardFixture()
    const node = StageBoard(
      boardProps({
        ...boardInput,
        detail: {
          phase: 'ready',
          reqId: 'req-1',
          error: '',
          data: { progress: { total: -2, delivered: 1 } },
        },
      }),
    )
    const dev = stageColumn(node, 'development')
    expect(progressWidth(dev)).toBe('0%')
    expect(matchingClass(dev, 'flb-stage-task')).toHaveLength(2)
  })

  it('renders product points, task progress, verification evidence and their callbacks', () => {
    const fixture = stageBoardFixture()
    const node = fixture.node
    expect(
      matchingClass(node, 'flb-narrow-stage').map((item) =>
        propText(oneClass(item, 'flb-chip'), 'data-tone'),
      ),
    ).toEqual(['success', 'brand', 'error'])
    expectStageProduct(node, fixture.onSelectPoint)
    expectStageDevelopment(node, fixture.onOpenTask, fixture.onSelectPoint)
    expectStageVerification(node, fixture.setAllScenarios)
    expectStageExpanded(fixture.boardInput, fixture.setAllScenarios)
    expectStageFooters(node, fixture.onStageActivity, fixture.onOpenQueue)
    expectStageScroll(node)
  })

  it('keeps short candidate shas and reports the latest verification anomaly evidence', () => {
    const requirement = { reqId: 'req-1', status: 'verifying', version: 1, planVersion: 1 }
    const baseData = {
      analysis: { businessPoints: [], acceptanceItems: [] },
      verification: { candidateSha256: 'abc123', fresh: false },
    }
    const blocked = StageBoard(
      boardProps({
        requirement,
        detail: {
          phase: 'ready',
          reqId: 'req-1',
          error: '',
          data: {
            ...baseData,
            verificationActivity: [
              { attemptNumber: 2, candidateSha256: 'other-sha', blocking: ['上次阻塞'] },
            ],
          },
        },
      }),
    )
    const blockedVerification = stageColumn(blocked, 'verification')
    expect(textOf(blockedVerification)).toContain('stage.verification.candidate(sha=abc123)')
    expect(textOf(blockedVerification)).toContain('stage.verify.stale')
    expect(textOf(oneClass(blockedVerification, 'flb-stage-anomaly'))).toContain('上次阻塞')
    expect(matchingClass(blockedVerification, 'flb-banner')).toHaveLength(0)
    expect(matchingClass(blockedVerification, 'flb-verify-scenario')).toHaveLength(0)
    expect(textOf(blockedVerification)).toContain('stage.verification.history(count=1)')

    const failedKind = StageBoard(
      boardProps({
        requirement,
        detail: {
          phase: 'ready',
          reqId: 'req-1',
          error: '',
          data: {
            ...baseData,
            verificationActivity: [
              { attemptNumber: 3, candidateSha256: 'other-sha', failureKind: 'exit-1' },
            ],
          },
        },
      }),
    )
    expect(
      textOf(oneClass(stageColumn(failedKind, 'verification'), 'flb-stage-anomaly')),
    ).toContain('exit-1')

    const current = StageBoard(
      boardProps({
        requirement,
        detail: {
          phase: 'ready',
          reqId: 'req-1',
          error: '',
          data: {
            ...baseData,
            verificationActivity: [{ attemptNumber: 4, candidateSha256: 'abc123' }],
          },
        },
      }),
    )
    expect(matchingClass(stageColumn(current, 'verification'), 'flb-stage-anomaly')).toHaveLength(0)
  })

  it('expands the recorded verification history through a button that opens the stage activity', () => {
    const onStageActivity = vi.fn()
    const node = StageBoard(
      boardProps({
        requirement: { reqId: 'req-1', status: 'verifying', version: 1, planVersion: 1 },
        detail: {
          phase: 'ready',
          reqId: 'req-1',
          error: '',
          data: {
            verification: { candidateSha256: 'sha-current' },
            verificationActivity: [
              {
                attemptId: 'attempt-old',
                attemptNumber: 1,
                candidateSha256: 'sha-old',
                blocking: ['上次阻塞'],
              },
              { attemptId: 'attempt-new', attemptNumber: 2, candidateSha256: 'sha-current' },
            ],
          },
        },
        onStageActivity,
      }),
    )
    const verification = stageColumn(node, 'verification')
    clickElement(buttonByText(verification, 'stage.verification.history(count=2)'))
    expect(onStageActivity).toHaveBeenCalledWith('verification')
  })
})

describe('stage task row', () => {
  it('falls back to the task id and pending state without a goal or a run', () => {
    const onOpenTask = vi.fn()
    const onOpenTaskActivity = vi.fn()
    const node = StageTaskRow({
      t: translate,
      task: { taskId: 't-9', goal: '', covers: [] },
      onOpenTask,
      onOpenTaskActivity,
    })
    const text = textOf(node)
    expect(text).toContain('t-9')
    expect(text).toContain('stage.dev.pending')
    expect(text).toContain('stage.noCovers')
    expect(propText(node, 'data-dim')).toBe('false')
    expect(matchingClass(node, 'flb-card-failure')).toHaveLength(0)
    expect(propText(oneClass(node, 'flb-chip'), 'data-tone')).toBe('idle')

    clickElement(buttonByText(node, 't-9'))
    expect(onOpenTask).toHaveBeenCalledWith('t-9')
    clickElement(buttonByText(node, 'stage.execution'))
    expect(onOpenTaskActivity).toHaveBeenCalledWith('t-9')
  })

  it('keeps a failed run and its failure reason on the task row', () => {
    const node = StageTaskRow({
      t: translate,
      task: {
        taskId: 't-10',
        goal: '任务十',
        covers: ['BP-1'],
        run: {
          taskId: 't-10',
          reqId: 'req-1',
          planVersion: 1,
          state: 'awaiting_user',
          goal: '任务十',
          dependsOn: [],
          files: [],
          failureReason: '等待答复',
        },
      },
      selected: 'BP-9',
      onOpenTask: () => undefined,
      onOpenTaskActivity: () => undefined,
    })
    const text = textOf(node)
    expect(propText(node, 'data-dim')).toBe('true')
    expect(text).toContain('task.awaiting_user')
    expect(text).toContain('等待答复')
    expect(text).toContain('BP-1')
  })
})
