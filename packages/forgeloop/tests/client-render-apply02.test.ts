import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  LibraryTopicNavigation,
  ProductPane,
  ReliabilityBar,
  ReliabilityTrend,
} from '../src/client/parts/part-apply-02'

interface ElementNode {
  type: unknown
  props: Record<string, unknown>
  children: unknown[]
}

interface HookSlot {
  value: unknown
}

interface MountState {
  readonly props: Record<string, unknown>
  readonly slots: Array<HookSlot | undefined>
  readonly refs: Array<{ current: unknown } | undefined>
  readonly effects: boolean[]
  readonly cleanups: Array<() => void>
  index: number
  alive: boolean
  tree: unknown
  render: () => void
}

interface MountedPane {
  readonly tree: unknown
  rerender(): void
  unmount(): void
}

let activeMount: MountState | null = null
let mountedPanes: MountedPane[] = []

function flatten(children: unknown[]): unknown[] {
  const result: unknown[] = []
  for (const child of children) {
    if (Array.isArray(child)) result.push(...flatten(child))
    else result.push(child)
  }
  return result
}

function createElement(
  type: unknown,
  props: Record<string, unknown> | null,
  ...children: unknown[]
): ElementNode {
  return { type, props: props === null ? {} : props, children: flatten(children) }
}

function currentMount(): MountState {
  if (activeMount === null) throw new Error('Hooks 只能在组件渲染期间调用')
  return activeMount
}

function isStateUpdater(value: unknown): value is (previous: unknown) => unknown {
  return typeof value === 'function'
}

function useState(initial: unknown): [unknown, (next: unknown) => void] {
  const mount = currentMount()
  const index = mount.index
  mount.index += 1
  const stored = mount.slots[index]
  const slot = stored ?? { value: initial }
  mount.slots[index] = slot
  const set = (next: unknown): void => {
    const current = mount.slots[index]
    if (current === undefined || !mount.alive) return
    current.value = isStateUpdater(next) ? next(current.value) : next
    mount.render()
  }
  return [slot.value, set]
}

function isCleanup(value: unknown): value is () => void {
  return typeof value === 'function'
}

function useEffect(callback: () => unknown): void {
  const mount = currentMount()
  const index = mount.index
  mount.index += 1
  if (mount.effects[index] === true) return
  mount.effects[index] = true
  const cleanup = callback()
  if (isCleanup(cleanup)) mount.cleanups.push(cleanup)
}

function useRef(initial: unknown): { current: unknown } {
  const mount = currentMount()
  const index = mount.index
  mount.index += 1
  const existing = mount.refs[index]
  if (existing !== undefined) return existing
  const ref = { current: initial }
  mount.refs[index] = ref
  return ref
}

const fakeReact = {
  createElement,
  useState,
  useEffect,
  useCallback: (callback: unknown): unknown => callback,
  useRef,
  useMemo: (factory: () => unknown): unknown => factory(),
}

function isElementNode(value: unknown): value is ElementNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    'props' in value &&
    'children' in value &&
    Array.isArray(value.children)
  )
}

function isComponent(value: unknown): value is (props: Record<string, unknown>) => unknown {
  return typeof value === 'function'
}

/** 递归展开函数组件，得到只有原生元素的渲染树。 */
function renderVNode(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(renderVNode)
  if (!isElementNode(value)) return value
  if (isComponent(value.type)) {
    return renderVNode(value.type(value.props))
  }
  return { type: value.type, props: value.props, children: value.children.map(renderVNode) }
}

function walk(node: unknown, visit: (node: ElementNode) => void): void {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit)
    return
  }
  if (!isElementNode(node)) return
  visit(node)
  for (const child of node.children) walk(child, visit)
}

function textOf(node: unknown): string {
  let text = ''
  walk(node, (current) => {
    for (const child of current.children) {
      if (typeof child === 'string' || typeof child === 'number') text += String(child)
    }
  })
  return text
}

function findAll(root: unknown, predicate: (node: ElementNode) => boolean): ElementNode[] {
  const found: ElementNode[] = []
  walk(root, (node) => {
    if (predicate(node)) found.push(node)
  })
  return found
}

function nodesByClass(root: unknown, className: string): ElementNode[] {
  return findAll(root, (node) => {
    const value = node.props['className']
    return typeof value === 'string' && value.split(' ').includes(className)
  })
}

function firstByClass(root: unknown, className: string): ElementNode {
  const node = nodesByClass(root, className).at(0)
  if (node === undefined) throw new Error(`缺少 ${className}`)
  return node
}

function buttonsIn(root: unknown): ElementNode[] {
  return findAll(root, (node) => node.type === 'button')
}

function buttonWithText(root: unknown, text: string): ElementNode {
  const node = buttonsIn(root).find((candidate) => textOf(candidate).includes(text))
  if (node === undefined) throw new Error(`缺少按钮 ${text}`)
  return node
}

function selectsIn(root: unknown): ElementNode[] {
  return findAll(root, (node) => node.type === 'select')
}

function must<T>(value: T | undefined, message: string): T {
  if (value === undefined) throw new Error(message)
  return value
}

interface FakeTarget {
  value: string
}

interface FakeEvent {
  target: FakeTarget
  currentTarget: FakeTarget
  detail: number
  stopPropagation(): void
  preventDefault(): void
}

function isEventHandler(value: unknown): value is (event: FakeEvent) => void {
  return typeof value === 'function'
}

function fakeEvent(value = '', detail = 1): FakeEvent {
  const target = { value }
  return {
    target,
    currentTarget: target,
    detail,
    stopPropagation: () => {},
    preventDefault: () => {},
  }
}

function click(node: ElementNode, event: FakeEvent = fakeEvent()): void {
  const handler = node.props['onClick']
  if (isEventHandler(handler)) handler(event)
}

function change(node: ElementNode, value: string): void {
  const handler = node.props['onChange']
  if (isEventHandler(handler)) handler(fakeEvent(value))
}

function mountProductPane(props: Record<string, unknown>): MountedPane {
  const mount: MountState = {
    props,
    slots: [],
    refs: [],
    effects: [],
    cleanups: [],
    index: 0,
    alive: true,
    tree: null,
    render: () => {},
  }
  mount.render = () => {
    mount.index = 0
    activeMount = mount
    try {
      mount.tree = renderVNode({ type: ProductPane, props, children: [] })
    } finally {
      activeMount = null
    }
  }
  mount.render()
  const mounted: MountedPane = {
    get tree() {
      return mount.tree
    },
    rerender: () => {
      mount.render()
    },
    unmount: () => {
      if (!mount.alive) return
      mount.alive = false
      const cleanups = mount.cleanups.splice(0)
      for (const cleanup of cleanups) cleanup()
    },
  }
  mountedPanes.push(mounted)
  return mounted
}

afterEach(() => {
  for (const pane of mountedPanes) pane.unmount()
  mountedPanes = []
})

const labels: Record<string, string> = {
  'product.title': '产品库',
  'product.subtitle': '需求库条目与主题',
  'product.filter.topicAll': '全部主题',
  'product.unclassified': '未分类',
  'product.topicOption': '主题 {name}',
  'product.subtopicsAll': '全部子主题',
  'product.topicsTitle': '主题',
  'product.topicSelector': '按主题筛选',
  'product.subtopicSelector': '按子主题筛选',
  'product.search': '搜索需求',
  'product.searchLabel': '搜索',
  'product.filter.status': '状态',
  'product.filter.current': '当前',
  'product.filter.all': '全部',
  'product.filter.type': '类型',
  'product.count': '共 {count} 条',
  'product.status.confirmed': '已确认',
  'product.status.draft': '草稿',
  'product.status.superseded': '已替代',
  'product.kind.requirement': '需求',
  'product.kind.analysis': '分析',
  'product.always': '常驻',
  'product.updatedAt': '更新于',
  'product.open': '打开',
  'product.dblclick': '双击打开',
  'product.empty': '暂无条目',
  'product.noMatch': '没有匹配条目',
  'product.clear': '清除筛选',
  'product.warnings': '警告',
  'product.suggestions': '合并建议',
  'product.detail': '条目详情',
  'product.source': '来源',
  'product.ref': '引用',
  'product.rawTopics': '主题标签',
  'product.body.loading': '正文加载中',
  'product.body.error': '正文加载失败',
  'product.body.ref': '正文引用',
  'product.error': '加载失败',
  'product.retry': '重试',
  'product.loading': '加载中',
  'overlay.close': '关闭',
  'product.rebuild.start': '开始重建',
  'product.rebuild.history': '重建记录',
  'product.rebuild.resume': '继续处理',
  'product.rebuild.partial': '部分完成，发布 {published} 条。{error}',
  'product.rebuild.coverage': '已处理 {done}/{total} 份材料，剩余 {remaining} 份',
  'product.rebuild.batchErrors': '{failed}/{total} 个批次失败',
  'product.rebuild.starting': '重建启动中',
  'product.rebuild.cancel': '取消重建',
  'product.rebuild.confirm': '确认草稿',
  'product.proposal.confirm': '确认此项变更',
  'product.proposal.stale': '规则可能已失效',
  'product.proposal.baseline': '基线 {total} 条，缺失 {missing} 条。已处理材料 {done}/{count}',
  'product.rebuild.confirming': '确认中',
  'product.rebuild.confirmed': '已确认 {count} 条，跳过 {skipped} 条',
  'product.rebuild.confirmError': '确认失败',
  'product.rebuild.progress': '{stage}：完成 {done}/{total}，材料 {materials}',
  'product.rebuild.current': '正在生成第 {index}/{total} 批，材料 {materials}',
  'product.rebuild.done': '重建完成：发布 {published}，冲突 {conflicts}，未解决 {unresolved}',
  'product.rebuild.failed': '重建失败',
  'product.rebuild.cancelled': '重建已取消',
  'product.rebuild.process': '重建批次',
  'product.rebuild.process.empty': '暂无批次记录',
  'product.rebuild.batch': '批次 {index} · 材料 {materials} · 候选 {candidates} · {seconds}s',
  'product.rebuild.batch.failed': '批次 {index} 失败：{error}',
  'product.rebuild.stage.collect': '采集',
  'product.rebuild.stage.synthesize': '综合',
  'product.rebuild.stage.unknown': '未知阶段',
  'reliability.trend.verificationPass': '验证通过',
  'reliability.trend.verificationBlock': '验证阻塞',
  'reliability.trend.failureRounds': '失败轮次',
  'reliability.trend.deploymentsVerified': '部署通过',
  'reliability.trend.deploymentsFailed': '部署失败',
  'reliability.trend.summary': '通过 {pass}，阻塞 {block}，失败 {rounds}，部署 {verified}/{failed}',
  'reliability.trend.noSamples': '暂无趋势样本',
  'reliability.trend.table': '趋势数据表',
  'reliability.trend.week': '周',
}

function translate(key: string, params?: Readonly<Record<string, string | number>>): string {
  const template = labels[key] ?? key
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : match,
  )
}

beforeAll(async () => {
  vi.stubGlobal('window', {
    __ModuleLoader__: {
      load(options: { id: string; factory: (require: (name: string) => unknown) => unknown }) {
        options.factory((name) => {
          if (name === 'react') return fakeReact
          throw new Error(`client.js 只允许 require('react')，收到 ${name}`)
        })
      },
    },
  })
  await import('../src/client/parts/zzzz-register.ts')
})

describe('client reliability bar', () => {
  it('renders the value, threshold and tone of a progress bar', () => {
    const bar = ReliabilityBar({ label: '通过率', value: 42, threshold: 80, tone: 'success' })
    if (!isElementNode(bar)) throw new Error('ReliabilityBar 没有渲染出元素')
    expect(bar.props['role']).toBe('progressbar')
    expect(bar.props['aria-label']).toBe('通过率')
    expect(bar.props['aria-valuemin']).toBe(0)
    expect(bar.props['aria-valuemax']).toBe(100)
    expect(bar.props['aria-valuenow']).toBe(42)
    expect(bar.props['data-empty']).toBe('false')
    const threshold = firstByClass(bar, 'flb-rel-bar-threshold')
    expect(threshold.props['aria-hidden']).toBe('true')
    expect(threshold.props['style']).toEqual({ left: '80%' })
    const fill = firstByClass(bar, 'flb-rel-bar-fill')
    expect(fill.props['data-tone']).toBe('success')
    expect(fill.props['style']).toEqual({ width: '42%' })
  })

  it('clamps values into 0-100 and leaves non-numeric values empty', () => {
    const low = ReliabilityBar({ label: '低值', value: -12 })
    if (!isElementNode(low)) throw new Error('ReliabilityBar 没有渲染出元素')
    expect(low.props['aria-valuenow']).toBe(0)
    expect(firstByClass(low, 'flb-rel-bar-fill').props['style']).toEqual({ width: '0%' })
    expect(nodesByClass(low, 'flb-rel-bar-threshold')).toEqual([])
    expect(firstByClass(low, 'flb-rel-bar-fill').props['data-tone']).toBe('brand')

    const high = ReliabilityBar({ label: '高值', value: 180, tone: '' })
    if (!isElementNode(high)) throw new Error('ReliabilityBar 没有渲染出元素')
    expect(high.props['aria-valuenow']).toBe(100)
    expect(firstByClass(high, 'flb-rel-bar-fill').props['style']).toEqual({ width: '100%' })
    expect(firstByClass(high, 'flb-rel-bar-fill').props['data-tone']).toBe('brand')

    const nan = ReliabilityBar({ label: '非数值', value: '42' })
    if (!isElementNode(nan)) throw new Error('ReliabilityBar 没有渲染出元素')
    expect(nan.props['aria-valuenow']).toBeUndefined()
    expect(nan.props['data-empty']).toBe('true')
    expect(firstByClass(nan, 'flb-rel-bar-fill').props['style']).toEqual({ width: '0%' })

    const infinite = ReliabilityBar({
      label: '无穷',
      value: Number.POSITIVE_INFINITY,
      threshold: 120,
    })
    if (!isElementNode(infinite)) throw new Error('ReliabilityBar 没有渲染出元素')
    expect(infinite.props['aria-valuenow']).toBeUndefined()
    expect(firstByClass(infinite, 'flb-rel-bar-threshold').props['style']).toEqual({
      left: '100%',
    })

    const negativeThreshold = ReliabilityBar({ label: '负阈值', value: 5, threshold: -30 })
    if (!isElementNode(negativeThreshold)) throw new Error('ReliabilityBar 没有渲染出元素')
    expect(firstByClass(negativeThreshold, 'flb-rel-bar-threshold').props['style']).toEqual({
      left: '0%',
    })
  })
})

describe('client reliability trend', () => {
  it('renders the empty state without rows or samples', () => {
    const noRows = ReliabilityTrend({ t: translate, rows: [] })
    if (!isElementNode(noRows)) throw new Error('ReliabilityTrend 没有渲染出元素')
    expect(noRows.props['className']).toBe('flb-rel-empty')
    expect(textOf(noRows)).toBe('暂无趋势样本')

    const zeros = ReliabilityTrend({
      t: translate,
      rows: [
        {
          weekStart: '2026-01-05T12:00:00.000Z',
          verificationPass: 0,
          verificationBlock: 0,
          failureRounds: 0,
          deploymentsVerified: 0,
          deploymentsFailed: 0,
        },
      ],
    })
    if (!isElementNode(zeros)) throw new Error('ReliabilityTrend 没有渲染出元素')
    expect(zeros.props['className']).toBe('flb-rel-empty')
  })

  it('draws the svg chart, legend and accessible data table', () => {
    const trend = ReliabilityTrend({
      t: translate,
      rows: [
        {
          weekStart: '2026-01-05T12:00:00.000Z',
          verificationPass: 4,
          verificationBlock: 1,
          failureRounds: 0,
          deploymentsVerified: 2,
          deploymentsFailed: 1,
        },
        {
          weekStart: '2026-01-12T12:00:00.000Z',
          verificationPass: 0,
          verificationBlock: 0,
          failureRounds: 3,
          deploymentsVerified: 0,
          deploymentsFailed: 0,
        },
      ],
    })
    if (!isElementNode(trend)) throw new Error('ReliabilityTrend 没有渲染出元素')

    const chart = firstByClass(trend, 'flb-rel-chart')
    expect(chart.type).toBe('svg')
    expect(chart.props['role']).toBe('img')
    expect(chart.props['aria-label']).toContain('通过 4')
    expect(chart.props['aria-label']).toContain('阻塞 1')
    expect(chart.props['aria-label']).toContain('失败 3')
    expect(chart.props['aria-label']).toContain('部署 2/1')
    expect(nodesByClass(trend, 'flb-rel-chart-grid')).toHaveLength(3)

    const bars = findAll(trend, (node) => node.type === 'rect')
    expect(bars).toHaveLength(10)
    expect(bars.filter((bar) => bar.props['data-tone'] === 'success')).toHaveLength(2)
    expect(bars.filter((bar) => bar.props['data-tone'] === 'error')).toHaveLength(4)

    const legend = firstByClass(trend, 'flb-rel-legend')
    expect(textOf(legend)).toContain('验证通过')
    expect(textOf(legend)).toContain('部署失败')
    expect(findAll(legend, (node) => node.type === 'i')).toHaveLength(5)

    const details = firstByClass(trend, 'flb-rel-trend-table')
    expect(details.type).toBe('details')
    const table = firstByClass(details, 'flb-rel-table')
    expect(findAll(table, (node) => node.type === 'th')).toHaveLength(6)
    const bodyRows = findAll(table, (node) => node.type === 'tr')
    expect(bodyRows).toHaveLength(3)
    const weekCells = findAll(table, (node) => node.type === 'td')
    expect(weekCells).toHaveLength(12)
    expect(textOf(table)).toContain('01-05')
    expect(textOf(table)).toContain('01-12')
    expect(textOf(table)).toContain('3')
  })
})

interface TopicSpec {
  id: string
  name: string
  parent?: string
  count?: number
  children?: TopicSpec[]
}

interface NavOptions {
  directory: { roots: readonly TopicSpec[]; unclassified: number }
  total: number
  selected: string
  selectedParent: string
  parent?: TopicSpec | undefined
  onSelect: (topic: string) => void
}

function asElement(value: unknown, name: string): ElementNode {
  if (!isElementNode(value)) throw new Error(`${name} 没有渲染出元素`)
  return value
}

function renderNavigation(options: NavOptions): ElementNode {
  return asElement(
    LibraryTopicNavigation({
      t: translate,
      directory: options.directory,
      total: options.total,
      selected: options.selected,
      selectedParent: options.selectedParent,
      parent: options.parent,
      onSelect: options.onSelect,
    }),
    'LibraryTopicNavigation',
  )
}

describe('client library topic navigation', () => {
  const interfaceTopic: TopicSpec = { id: 'core-ui', name: '界面', count: 2 }
  const coreTopic: TopicSpec = { id: 'core', name: '核心', count: 5, children: [interfaceTopic] }
  const opsTopic: TopicSpec = { id: 'ops', name: '运维', count: 2, children: [] }
  const plainTopic: TopicSpec = { id: 'plain', name: '杂项', count: 0 }

  function navigation(overrides: Partial<NavOptions> = {}): {
    nav: ElementNode
    picked: string[]
  } {
    const picked: string[] = []
    const options: NavOptions = {
      directory: { roots: [coreTopic, opsTopic, plainTopic], unclassified: 1 },
      total: 9,
      selected: 'core-ui',
      selectedParent: 'core',
      parent: coreTopic,
      onSelect: (topic) => picked.push(topic),
      ...overrides,
    }
    return { nav: renderNavigation(options), picked }
  }

  it('renders topics, children and the unclassified entry with selection state', () => {
    const { nav } = navigation()
    expect(nav.type).toBe('aside')
    expect(nav.props['className']).toBe('flb-library-topics')
    expect(nav.props['aria-label']).toBe('主题')
    expect(textOf(firstByClass(nav, 'flb-library-topics-title'))).toBe('主题')

    const all = buttonWithText(nav, '全部主题')
    expect(all.props['aria-pressed']).toBe(false)
    expect(all.props['aria-expanded']).toBeUndefined()
    expect(textOf(all)).toContain('9')

    const core = buttonWithText(nav, '核心')
    expect(core.props['aria-pressed']).toBe(false)
    expect(core.props['aria-expanded']).toBe(true)
    expect(textOf(firstByClass(core, 'flb-library-topic-caret'))).toBe('▾')
    expect(textOf(core)).toContain('5')

    const children = firstByClass(nav, 'flb-library-topic-children')
    expect(nodesByClass(children, 'flb-library-topic')).toHaveLength(1)
    const ui = buttonWithText(children, '界面')
    expect(ui.props['aria-pressed']).toBe(true)
    expect(ui.props['aria-expanded']).toBeUndefined()
    expect(nodesByClass(ui, 'flb-library-topic-caret')).toEqual([])

    const ops = buttonWithText(nav, '运维')
    expect(ops.props['aria-expanded']).toBeUndefined()
    expect(nodesByClass(ops, 'flb-library-topic-caret')).toEqual([])

    expect(textOf(buttonWithText(nav, '未分类'))).toContain('1')

    const selects = selectsIn(nav)
    expect(selects).toHaveLength(2)
    const topicSelect = must(selects[0], '缺少主题下拉框')
    expect(topicSelect.props['value']).toBe('core')
    expect(topicSelect.props['aria-label']).toBe('按主题筛选')
    const topicOptions = findAll(topicSelect, (node) => node.type === 'option')
    expect(topicOptions.map((option) => option.props['value'])).toEqual([
      '*',
      'core',
      'ops',
      'plain',
      '',
    ])
    expect(textOf(must(topicOptions[1], '缺少核心主题选项'))).toBe('主题 核心')

    const subtopicSelect = must(selects[1], '缺少子主题下拉框')
    expect(subtopicSelect.props['value']).toBe('core-ui')
    expect(subtopicSelect.props['aria-label']).toBe('按子主题筛选')
    const subtopicOptions = findAll(subtopicSelect, (node) => node.type === 'option')
    expect(subtopicOptions.map((option) => option.props['value'])).toEqual(['core', 'core-ui'])
    expect(textOf(must(subtopicOptions[0], '缺少全部子主题选项'))).toBe('全部子主题')
  })

  it('reports topic, child, all and unclassified selections', () => {
    const { nav, picked } = navigation()
    click(buttonWithText(nav, '核心'))
    click(buttonWithText(nav, '界面'))
    click(buttonWithText(nav, '运维'))
    click(buttonWithText(nav, '未分类'))
    click(buttonWithText(nav, '全部主题'))
    expect(picked).toEqual(['core', 'core-ui', 'ops', '', '*'])
  })

  it('collapses the selected parent back to all topics', () => {
    const { nav, picked } = navigation({ selected: 'core', selectedParent: 'core' })
    const core = buttonWithText(nav, '核心')
    expect(core.props['aria-pressed']).toBe(true)
    expect(core.props['aria-expanded']).toBe(true)
    click(core)
    expect(picked).toEqual(['*'])
  })

  it('marks a collapsed parent with the closed caret and no children', () => {
    const { nav } = navigation({ selected: 'core-ui', selectedParent: 'ops' })
    const core = buttonWithText(nav, '核心')
    expect(core.props['aria-expanded']).toBe(false)
    expect(textOf(firstByClass(core, 'flb-library-topic-caret'))).toBe('▸')
    expect(nodesByClass(nav, 'flb-library-topic-children')).toEqual([])
  })

  it('renders a selected topic without children as a plain button', () => {
    const { nav } = navigation({ selected: 'plain', selectedParent: 'plain', parent: undefined })
    const plain = buttonWithText(nav, '杂项')
    expect(plain.props['aria-pressed']).toBe(true)
    expect(plain.props['aria-expanded']).toBeUndefined()
    expect(nodesByClass(plain, 'flb-library-topic-caret')).toEqual([])
    expect(selectsIn(nav)).toHaveLength(1)
  })

  it('passes topic and subtopic select changes to the caller', () => {
    const { nav, picked } = navigation()
    const selects = selectsIn(nav)
    change(must(selects[0], '缺少主题下拉框'), 'ops')
    change(must(selects[1], '缺少子主题下拉框'), 'core-ui')
    expect(picked).toEqual(['ops', 'core-ui'])
  })

  it('hides an empty unclassified topic unless it stays selected', () => {
    const { nav } = navigation({
      directory: { roots: [coreTopic, opsTopic, plainTopic], unclassified: 0 },
    })
    expect(buttonsIn(nav).some((button) => textOf(button).includes('未分类'))).toBe(false)
    const optionValues = findAll(nav, (node) => node.type === 'option').map(
      (option) => option.props['value'],
    )
    expect(optionValues).not.toContain('')

    const selected = navigation({
      directory: { roots: [coreTopic, opsTopic, plainTopic], unclassified: 0 },
      selected: '',
    }).nav
    expect(buttonWithText(selected, '未分类').props['aria-pressed']).toBe(true)
  })

  it('omits the subtopic select without a parent that has children', () => {
    expect(selectsIn(navigation({ parent: undefined }).nav)).toHaveLength(1)
    expect(
      selectsIn(navigation({ parent: { id: 'core', name: '核心', children: [] } }).nav),
    ).toHaveLength(1)
  })
})

interface EntrySpec {
  id: string
  title: string
  summary?: string
  status?: string
  type?: string
  domain: string
  always?: boolean
  topics?: string[]
  updatedAt?: string
  ref?: string
  source?: string
}

interface DataSpec {
  entries?: EntrySpec[]
  taxonomy?: { nodes?: TopicSpec[] }
  warnings?: string[]
  proposals?: Array<Record<string, unknown>>
  rebuild?: { runId?: string; mergeSuggestions?: Array<Record<string, unknown>> }
  rebuildRuns?: Array<Record<string, unknown>>
}

interface ReaderCall {
  readonly method: string
  readonly body: unknown
  readonly index: number
}

type ReaderRoute = (call: ReaderCall) => unknown

function readerRoute(
  routes: Readonly<Record<string, ReaderRoute>>,
  method: string,
): ReaderRoute | undefined {
  return routes[method]
}

interface ReaderFake {
  readonly reader: Record<
    string,
    (body?: Record<string, unknown>, data?: Record<string, unknown>) => Promise<unknown>
  >
  readonly calls: ReaderCall[]
}

function createReader(routes: Record<string, ReaderRoute>): ReaderFake {
  const calls: ReaderCall[] = []
  const counters = new Map<string, number>()
  const invoke = (method: string, body: unknown): Promise<unknown> => {
    const index = counters.get(method) ?? 0
    counters.set(method, index + 1)
    calls.push({ method, body, index })
    const route = readerRoute(routes, method)
    if (route === undefined) return Promise.resolve(undefined)
    try {
      return Promise.resolve(route({ method, body, index }))
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error('reader route failed'))
    }
  }
  return {
    calls,
    reader: {
      libraryEntry: (body) => invoke('libraryEntry', body),
      libraryRebuildStatus: (body) => invoke('libraryRebuildStatus', body),
      libraryRebuildRun: (body) => invoke('libraryRebuildRun', body),
      libraryRebuildCancel: (body) => invoke('libraryRebuildCancel', body),
      read: (endpoint, body) => invoke(String(endpoint), body),
      libraryRebuildConfirm: (body) => invoke('libraryRebuildConfirm', body),
    },
  }
}

interface Deferred {
  readonly promise: Promise<unknown>
  resolve(value: unknown): void
  reject(error: unknown): void
}

function deferred(): Deferred {
  let resolvePromise: (value: unknown) => void = () => {}
  let rejectPromise: (error: unknown) => void = () => {}
  const promise = new Promise<unknown>((resolve, reject) => {
    resolvePromise = resolve
    rejectPromise = reject
  })
  return { promise, resolve: resolvePromise, reject: rejectPromise }
}

function settle(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0)
  })
}

interface PaneOptions {
  reader: ReaderFake
  data?: DataSpec | null
  error?: string
  onRetry?: () => void
  onRebuildDone?: (() => void) | null
}

function mountPane(options: PaneOptions): MountedPane {
  const props: Record<string, unknown> = {
    t: translate,
    read: options.reader.reader,
    data: options.data === undefined ? null : options.data,
    onRetry: options.onRetry ?? (() => {}),
    onRebuildDone: options.onRebuildDone === undefined ? () => {} : options.onRebuildDone,
  }
  if (options.error !== undefined) props['error'] = options.error
  return mountProductPane(props)
}

function doneStatus(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { runId: 'run-1', status: 'done', published: 0, conflicts: 0, unresolved: 0, ...overrides }
}

function doubleClick(node: ElementNode): void {
  const handler = node.props['onDoubleClick']
  if (isEventHandler(handler)) handler(fakeEvent())
}

const productEntries: EntrySpec[] = [
  {
    id: 'entry-1',
    title: '登录流程',
    summary: '登录需求摘要',
    status: 'confirmed',
    type: 'requirement',
    domain: 'core-ui',
    always: true,
    topics: ['登录', '会话'],
    updatedAt: '2026-01-02',
    ref: 'docs/login.md',
    source: 'requirement-library',
  },
  {
    id: 'entry-2',
    title: '运维脚本',
    summary: '运维摘要',
    status: 'draft',
    type: 'analysis',
    domain: 'ops',
    updatedAt: '2026-01-03',
  },
  {
    id: 'entry-3',
    title: '零散需求',
    summary: '未分类摘要',
    status: 'superseded',
    domain: 'unknown-domain',
    updatedAt: '2026-01-04',
  },
  {
    id: 'entry-4',
    title: '部署手册',
    summary: '部署摘要',
    status: 'confirmed',
    type: 'requirement',
    domain: 'ops',
    updatedAt: '2026-01-05',
  },
  {
    id: 'entry-5',
    title: '旧运维手册',
    summary: '过期摘要',
    status: 'superseded',
    type: 'analysis',
    domain: 'ops',
    updatedAt: '2026-01-06',
  },
  {
    id: 'entry-6',
    title: '巡检记录',
    summary: '巡检摘要',
    status: 'confirmed',
    domain: 'ops',
    updatedAt: '2026-01-07',
  },
]

const productTopics: TopicSpec[] = [
  { id: 'core', name: '核心' },
  { id: 'core-ui', name: '界面', parent: 'core' },
  { id: 'ops', name: '运维' },
]

function productData(): DataSpec {
  return {
    entries: productEntries,
    taxonomy: { nodes: productTopics },
    warnings: ['注意一', '注意二'],
    rebuild: {
      mergeSuggestions: [
        { id: 'entry-1', matchedId: 'entry-9', kind: 'duplicate', reason: '标题相近' },
      ],
    },
  }
}

function headerOf(pane: MountedPane): ElementNode {
  return firstByClass(pane.tree, 'flb-product-head')
}

function toolbarOf(pane: MountedPane): ElementNode {
  return firstByClass(pane.tree, 'flb-library-toolbar')
}

function cardWithText(pane: MountedPane, text: string): ElementNode {
  const card = nodesByClass(pane.tree, 'flb-product-card').find((candidate) =>
    textOf(candidate).includes(text),
  )
  if (card === undefined) throw new Error(`缺少条目卡片 ${text}`)
  return card
}

function selectTopic(pane: MountedPane, name: string): void {
  click(buttonWithText(firstByClass(pane.tree, 'flb-library-topics'), name))
}

function expectOverlayBody(pane: MountedPane, rebuilt: string[]): void {
  const panelText = textOf(firstByClass(pane.tree, 'flb-overlay-panel'))
  expect(panelText).toContain('条目详情')
  expect(panelText).toContain('登录流程')
  expect(panelText).toContain('entry-1')
  expect(panelText).toContain('核心 / 界面 · 更新于 2026-01-02 · 来源 requirement-library')
  expect(panelText).toContain('正文引用：docs/login.md')
  expect(panelText).toContain('登录正文')
  expect(panelText).toContain('主题标签')
  expect(panelText).toContain('登录、会话')
  expect(panelText).toContain('引用：docs/login.md')
  expect(rebuilt).toEqual([])
}

describe('client product pane', () => {
  it('reports the load error and retries when product data is unavailable', async () => {
    const retries: string[] = []
    const reader = createReader({ libraryRebuildStatus: () => doneStatus() })
    const pane = mountPane({
      reader,
      data: null,
      error: '接口失败',
      onRetry: () => retries.push('retry'),
    })
    await settle()
    expect(firstByClass(pane.tree, 'flb-main-pane').props['className']).toBe(
      'flb-main-pane flb-product-pane',
    )
    const errorBlock = firstByClass(pane.tree, 'flb-product-error')
    expect(textOf(errorBlock)).toContain('加载失败：接口失败')
    click(buttonWithText(errorBlock, '重试'))
    expect(retries).toEqual(['retry'])
    expect(nodesByClass(pane.tree, 'flb-product-warnings')).toEqual([])
  })

  it('shows the loading placeholder before product data arrives', async () => {
    const reader = createReader({ libraryRebuildStatus: () => doneStatus() })
    const pane = mountPane({ reader })
    await settle()
    expect(textOf(firstByClass(pane.tree, 'flb-empty'))).toBe('加载中')
  })

  it('renders warnings and merge suggestions above the library list', async () => {
    const reader = createReader({ libraryRebuildStatus: () => doneStatus() })
    const pane = mountPane({ reader, data: productData() })
    await settle()

    expect(textOf(firstByClass(pane.tree, 'flb-product-title'))).toBe('产品库')
    expect(textOf(firstByClass(pane.tree, 'flb-product-warnings'))).toBe('警告：注意一；注意二')
    const suggestions = firstByClass(pane.tree, 'flb-block-warn')
    expect(textOf(suggestions)).toContain('合并建议')
    expect(textOf(suggestions)).toContain('entry-1 → entry-9 · duplicate：标题相近')
    expect(textOf(firstByClass(pane.tree, 'flb-empty'))).toBe('暂无条目')
    expect(textOf(toolbarOf(pane))).toContain('共 0 条')
    expect(nodesByClass(pane.tree, 'flb-product-card')).toEqual([])
  })

  it('shows entries of the selected topic with badges, paths and actions', async () => {
    const reader = createReader({ libraryRebuildStatus: () => doneStatus() })
    const pane = mountPane({ reader, data: productData() })
    await settle()

    selectTopic(pane, '运维')
    expect(textOf(toolbarOf(pane))).toContain('共 3 条')
    const cards = nodesByClass(pane.tree, 'flb-product-card')
    expect(cards).toHaveLength(3)
    const script = must(cards[0], '缺少运维脚本卡片')
    expect(textOf(script)).toContain('运维脚本')
    expect(textOf(script)).toContain('草稿 · 分析')
    expect(textOf(script)).toContain('运维 · 更新于 2026-01-03')
    expect(textOf(script)).toContain('打开')
    expect(textOf(script)).toContain('运维摘要')
    const manual = must(cards[1], '缺少部署手册卡片')
    expect(textOf(manual)).toContain('部署手册')
    expect(textOf(manual)).toContain('已确认 · 需求')
    expect(textOf(manual)).toContain('运维 · 更新于 2026-01-05')
    const inspection = must(cards[2], '缺少巡检记录卡片')
    expect(textOf(inspection)).toContain('巡检记录')
    expect(textOf(inspection)).toContain('巡检摘要')
    expect(textOf(inspection)).toContain('已确认')
    expect(textOf(inspection)).not.toContain('已确认 ·')
  })

  it('renders the empty library when no entries match the default filters', async () => {
    const reader = createReader({ libraryRebuildStatus: () => doneStatus() })
    const pane = mountPane({ reader, data: { entries: [], taxonomy: { nodes: [] } } })
    await settle()
    expect(textOf(firstByClass(pane.tree, 'flb-empty'))).toBe('暂无条目')
    expect(textOf(toolbarOf(pane))).toContain('共 0 条')
    expect(nodesByClass(pane.tree, 'flb-product-warnings')).toEqual([])
    expect(nodesByClass(pane.tree, 'flb-block-warn')).toEqual([])
    expect(nodesByClass(pane.tree, 'flb-product-card')).toEqual([])
  })

  it('filters entries through the toolbar controls and clears the filters', async () => {
    const reader = createReader({ libraryRebuildStatus: () => doneStatus() })
    const pane = mountPane({ reader, data: productData() })
    await settle()
    selectTopic(pane, '运维')

    expect(textOf(toolbarOf(pane))).toContain('共 3 条')
    const selects = selectsIn(toolbarOf(pane))
    const statusSelect = must(selects[0], '缺少状态筛选')
    const typeSelect = must(selects[1], '缺少类型筛选')
    expect(statusSelect.props['value']).toBe('current')
    expect(typeSelect.props['value']).toBe('all')
    expect(
      findAll(typeSelect, (node) => node.type === 'option').map((option) => option.props['value']),
    ).toEqual(['all', 'analysis', 'requirement'])

    change(statusSelect, 'all')
    expect(textOf(toolbarOf(pane))).toContain('共 4 条')
    expect(nodesByClass(pane.tree, 'flb-product-card')).toHaveLength(4)
    const superseded = findAll(pane.tree, (node) => node.props['data-status'] === 'superseded')
    expect(textOf(must(superseded[0], '缺少已替代状态徽标'))).toContain('已替代')

    change(must(selectsIn(toolbarOf(pane))[1], '缺少类型筛选'), 'analysis')
    expect(textOf(toolbarOf(pane))).toContain('共 2 条')
    expect(textOf(cardWithText(pane, '运维脚本'))).toContain('草稿 · 分析')
    expect(cardWithText(pane, '旧运维手册').props['className']).toBe('flb-product-card')

    change(must(selectsIn(toolbarOf(pane))[1], '缺少类型筛选'), 'all')
    const search = must(findAll(pane.tree, (node) => node.type === 'input')[0], '缺少搜索框')
    expect(search.props['placeholder']).toBe('搜索需求')
    change(search, '部署')
    expect(textOf(toolbarOf(pane))).toContain('共 1 条')
    expect(textOf(cardWithText(pane, '部署手册'))).toContain('运维 · 更新于 2026-01-05')

    change(must(findAll(pane.tree, (node) => node.type === 'input')[0], '缺少搜索框'), 'zzz')
    const emptyBlock = firstByClass(pane.tree, 'flb-empty')
    expect(textOf(emptyBlock)).toContain('没有匹配条目')
    click(buttonWithText(emptyBlock, '清除筛选'))
    expect(textOf(toolbarOf(pane))).toContain('共 0 条')
    expect(textOf(firstByClass(pane.tree, 'flb-empty'))).toBe('暂无条目')
    expect(nodesByClass(pane.tree, 'flb-product-card')).toEqual([])
  })

  it('filters entries through the topic navigation and subtopic select', async () => {
    const reader = createReader({ libraryRebuildStatus: () => doneStatus() })
    const pane = mountPane({ reader, data: productData() })
    await settle()
    expect(textOf(toolbarOf(pane))).toContain('共 0 条')

    selectTopic(pane, '核心')
    expect(
      nodesByClass(firstByClass(pane.tree, 'flb-library-topics'), 'flb-library-topic-children'),
    ).toHaveLength(1)
    selectTopic(pane, '界面')
    expect(textOf(toolbarOf(pane))).toContain('共 1 条')
    expect(textOf(cardWithText(pane, '登录流程'))).toContain('核心 / 界面')
    expect(textOf(cardWithText(pane, '登录流程'))).toContain('常驻')

    selectTopic(pane, '核心')
    expect(textOf(toolbarOf(pane))).toContain('共 0 条')
    expect(textOf(firstByClass(pane.tree, 'flb-empty'))).toContain('没有匹配条目')
    const subtopicSelect = must(
      selectsIn(firstByClass(pane.tree, 'flb-library-topics'))[1],
      '缺少子主题下拉框',
    )
    expect(subtopicSelect.props['value']).toBe('core')
    change(subtopicSelect, 'core-ui')
    expect(textOf(toolbarOf(pane))).toContain('共 1 条')

    selectTopic(pane, '核心')
    expect(textOf(toolbarOf(pane))).toContain('共 0 条')
    selectTopic(pane, '核心')
    expect(textOf(toolbarOf(pane))).toContain('共 0 条')
    selectTopic(pane, '运维')
    expect(textOf(toolbarOf(pane))).toContain('共 3 条')
    expect(textOf(cardWithText(pane, '运维脚本'))).toContain('运维 · 更新于 2026-01-03')
  })

  it('opens the overlay with loading, ready body and close controls', async () => {
    const reader = createReader({
      libraryRebuildStatus: () => doneStatus({ published: 2 }),
      libraryEntry: (call) => (call.index === 0 ? { content: '登录正文', ref: 'ref-login' } : {}),
    })
    const rebuilt: string[] = []
    const pane = mountPane({
      reader,
      data: productData(),
      onRebuildDone: () => rebuilt.push('rebuilt'),
    })
    await settle()
    selectTopic(pane, '核心')
    selectTopic(pane, '界面')
    expect(rebuilt).toEqual([])

    click(buttonWithText(cardWithText(pane, '登录流程'), '登录流程'))
    expect(textOf(firstByClass(pane.tree, 'flb-overlay-panel'))).toContain('正文加载中')
    await settle()

    const overlay = firstByClass(pane.tree, 'flb-overlay')
    expect(overlay.props['role']).toBe('dialog')
    expect(overlay.props['aria-modal']).toBe('true')
    expectOverlayBody(pane, rebuilt)
    const download = must(
      findAll(overlay, (node) => node.type === 'a' && node.props['download'] === 'entry-1.md')[0],
      '缺少 Markdown 导出',
    )
    expect(decodeURIComponent(String(download.props['href']).split(',')[1] ?? '')).toBe('登录正文')

    click(buttonWithText(firstByClass(pane.tree, 'flb-overlay-panel'), '关闭'))
    expect(nodesByClass(pane.tree, 'flb-overlay')).toEqual([])

    doubleClick(cardWithText(pane, '登录流程'))
    await settle()
    expect(reader.calls.filter((call) => call.method === 'libraryEntry')).toHaveLength(1)
    expect(textOf(firstByClass(pane.tree, 'flb-overlay-panel'))).toContain('登录正文')

    const backdrop = firstByClass(pane.tree, 'flb-overlay')
    click(backdrop, fakeEvent('', 2))
    expect(nodesByClass(pane.tree, 'flb-overlay')).toHaveLength(1)
    const innerEvent = fakeEvent()
    innerEvent.currentTarget = { value: 'panel' }
    click(backdrop, innerEvent)
    expect(nodesByClass(pane.tree, 'flb-overlay')).toHaveLength(1)
    click(backdrop, fakeEvent())
    expect(nodesByClass(pane.tree, 'flb-overlay')).toEqual([])

    click(buttonWithText(cardWithText(pane, '登录流程'), '打开'))
    const reopened = firstByClass(pane.tree, 'flb-overlay')
    click(reopened, fakeEvent())
    expect(nodesByClass(pane.tree, 'flb-overlay')).toEqual([])
  })
})

describe('client product pane', () => {
  it('reports body load failures and reloads the entry after an error', async () => {
    const reader = createReader({
      libraryRebuildStatus: () => doneStatus(),
      libraryEntry: (call) => {
        if (call.index === 0) throw new Error('读取失败')
        if (call.index === 1) return { content: '重试正文' }
        return { content: 42, ref: 7 }
      },
    })
    const pane = mountPane({ reader, data: productData() })
    await settle()
    selectTopic(pane, '运维')

    click(buttonWithText(cardWithText(pane, '运维脚本'), '打开'))
    await settle()
    let panelText = textOf(firstByClass(pane.tree, 'flb-overlay-panel'))
    expect(panelText).toContain('正文加载失败：读取失败')
    expect(panelText).not.toContain('主题标签')
    expect(panelText).not.toContain('引用：')

    click(buttonWithText(cardWithText(pane, '运维脚本'), '运维脚本'))
    await settle()
    panelText = textOf(firstByClass(pane.tree, 'flb-overlay-panel'))
    expect(panelText).toContain('重试正文')
    expect(panelText).not.toContain('正文引用')
    expect(reader.calls.filter((call) => call.method === 'libraryEntry')).toHaveLength(2)

    click(buttonWithText(cardWithText(pane, '巡检记录'), '巡检记录'))
    await settle()
    const fallbackPanel = firstByClass(pane.tree, 'flb-overlay-panel')
    expect(textOf(fallbackPanel)).toContain('巡检记录')
    expect(textOf(firstByClass(fallbackPanel, 'flb-product-body-text'))).toBe('')
    expect(textOf(fallbackPanel)).not.toContain('正文引用')
    expect(reader.calls.filter((call) => call.method === 'libraryEntry')).toHaveLength(3)
  })

  it('compares protected versions and sends only the selected proposal identity', async () => {
    const done = vi.fn()
    const endpoint = 'library-rebuild-proposal-confirm'
    const reader = createReader({ [endpoint]: () => ({ confirmed: ['rules.order'], skipped: [] }) })
    const key = { runId: 'run-1', entryId: 'rules.order', digest: 'a'.repeat(64) }
    const data = {
      ...productData(),
      proposals: [
        {
          ...key,
          kind: 'proposed',
          baseVersion: 3,
          beforeBody: '签收前允许取消',
          afterBody: '仅发货前可取消',
          reason: '代码判定变更',
        },
      ],
    }
    const pane = mountPane({ reader, data, onRebuildDone: done })
    expect(textOf(pane.tree)).toContain('签收前允许取消')
    expect(textOf(pane.tree)).toContain('仅发货前可取消')
    click(buttonWithText(pane.tree, '确认此项变更'))
    await settle()
    expect(
      reader.calls.filter((call) => call.method === endpoint).map((call) => call.body),
    ).toEqual([key])
    expect(done).toHaveBeenCalledTimes(1)
  })

  it('reviews a previous partial rebuild without writes and resumes its remaining materials', async () => {
    const latest = doneStatus({ runId: 'current', published: 7, remainingMaterials: 15 })
    const previous = doneStatus({
      runId: 'prior',
      startedAt: '2026-12-11T02:45:29.496Z',
      published: 2,
      error: '索引写入失败',
      processedMaterials: 3,
      totalMaterials: 20,
      remainingMaterials: 17,
      resumable: true,
      batchLogJson: JSON.stringify([{ index: 1, status: 'failed', error: '缺少原文' }]),
    })
    const reader = createReader({
      libraryRebuildStatus: (call) =>
        call.index === 0 ? latest : doneStatus({ runId: 'continued', published: 1 }),
      libraryRebuildRun: () => ({ runId: 'continued', status: 'queued' }),
    })
    const pane = mountPane({
      reader,
      data: {
        ...productData(),
        rebuildRuns: [latest, previous],
        rebuild: { ...productData().rebuild, runId: 'current' },
      },
    })
    await settle()
    const selector = must(selectsIn(headerOf(pane))[0], '缺少重建记录')
    expect(selector.props['aria-label']).toBe('重建记录')
    expect(selector.props['value']).toBe('current')
    expect(textOf(pane.tree)).toContain('标题相近')
    expect(textOf(headerOf(pane))).not.toContain('继续处理')
    change(selector, 'prior')
    await settle()
    expect(textOf(headerOf(pane))).toContain('部分完成，发布 2 条。索引写入失败')
    expect(textOf(headerOf(pane))).toContain('已处理 3/20 份材料，剩余 17 份')
    expect(textOf(headerOf(pane))).toContain('批次 1 失败：缺少原文')
    expect(textOf(pane.tree)).not.toContain('标题相近')
    expect(reader.calls.every((call) => call.method === 'libraryRebuildStatus')).toBe(true)
    click(buttonWithText(headerOf(pane), '继续处理'))
    await settle()
    expect(
      reader.calls.filter((call) => call.method === 'libraryRebuildRun').map((call) => call.body),
    ).toEqual([{ resumeFrom: 'prior' }])
    expect(textOf(headerOf(pane))).toContain('重建完成：发布 1')
    expect(textOf(headerOf(pane))).not.toContain('缺少原文')
  })

  it('keeps cancellation bound to the active rebuild even when reviewing older batches', async () => {
    const live = {
      runId: 'active',
      status: 'running',
      stage: 'collect',
      batches: 4,
      batchesDone: 1,
    }
    const before = doneStatus({ runId: 'before', published: 1, resumable: true, error: '历史错误' })
    const next = deferred()
    const reader = createReader({
      libraryRebuildStatus: (call) => (call.index === 0 ? live : next.promise),
    })
    const pane = mountPane({ reader, data: { rebuildRuns: [live, before] } })
    await settle()
    change(must(selectsIn(headerOf(pane))[0], '缺少重建记录'), 'before')
    next.resolve({ ...live, batchesDone: 2 })
    await settle()
    expect(textOf(headerOf(pane))).toContain('历史错误')
    expect(textOf(headerOf(pane))).toContain('采集：完成 2/4')
    expect(textOf(headerOf(pane))).not.toContain('继续处理')
    expect(textOf(headerOf(pane))).not.toContain('确认草稿')
    click(buttonWithText(headerOf(pane), '取消重建'))
    expect(reader.calls.at(-1)?.body).toEqual({ runId: 'active' })
    change(must(selectsIn(headerOf(pane))[0], '缺少重建记录'), 'active')
    expect(textOf(headerOf(pane))).not.toContain('历史错误')
  })

  it('shows recorded batch failures on old completed runs and never infers permission to resume', async () => {
    const old = doneStatus({
      batchLogJson: JSON.stringify([{ index: 1, status: 'failed', error: '无法启动' }]),
    })
    const reader = createReader({ libraryRebuildStatus: () => old })
    const pane = mountPane({ reader, data: { rebuildRuns: [old] } })
    await settle()
    expect(textOf(headerOf(pane))).toContain('1/1 个批次失败')
    expect(textOf(headerOf(pane))).not.toContain('重建完成')
    expect(textOf(headerOf(pane))).not.toContain('继续处理')
  })

  it('ignores a late initial status after resuming an interrupted run', async () => {
    const late = deferred()
    const old = { runId: 'stopped', status: 'failed', error: '中断', resumable: true }
    const reader = createReader({
      libraryRebuildStatus: (call) =>
        call.index === 0 ? late.promise : doneStatus({ runId: 'new', published: 4 }),
      libraryRebuildRun: () => ({ runId: 'new', status: 'queued' }),
    })
    const pane = mountPane({ reader, data: { rebuildRuns: [old] } })
    click(buttonWithText(headerOf(pane), '继续处理'))
    await settle()
    late.resolve(old)
    await settle()
    expect(textOf(headerOf(pane))).toContain('重建完成：发布 4')
    expect(textOf(headerOf(pane))).not.toContain('中断')
    expect(reader.calls.find((call) => call.method === 'libraryRebuildRun')?.body).toEqual({
      resumeFrom: 'stopped',
    })
  })
})

describe('late rebuild responses', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('waits for the active poll and ignores a completed run with a different identity', async () => {
    vi.useFakeTimers()
    const poll = deferred()
    const completed = vi.fn()
    const reader = createReader({
      libraryRebuildStatus: ({ index }) => {
        if (index === 0) {
          return {
            runId: 'active',
            status: 'running',
            stage: 'collect',
            batches: 2,
            batchesDone: 1,
          }
        }
        if (index === 1) return poll.promise
        return doneStatus({
          runId: 'active',
          published: 3,
          error: '  ',
          batchLogJson: JSON.stringify([
            { index: 1, status: 'done' },
            { index: 2, status: 'failed', error: '读取失败' },
          ]),
        })
      },
    })
    const pane = mountPane({ reader, data: productData(), onRebuildDone: completed })
    await vi.advanceTimersByTimeAsync(4000)
    expect(reader.calls.map((call) => call.body)).toEqual([{}, { runId: 'active' }])
    poll.resolve(doneStatus({ runId: 'other', published: 99 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(textOf(headerOf(pane))).toContain('采集：完成 1/2')
    expect(textOf(headerOf(pane))).not.toContain('发布 99')
    expect(completed).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(6000)
    expect(reader.calls.map((call) => call.body)).toEqual([
      {},
      { runId: 'active' },
      { runId: 'active' },
    ])
    expect(textOf(headerOf(pane))).toContain('部分完成，发布 3 条。1/2 个批次失败')
    expect(textOf(headerOf(pane))).toContain('批次 2 失败：读取失败')
    expect(completed).toHaveBeenCalledTimes(1)
  })

  it.each(['resolved', 'rejected'])(
    'does not refresh after an unmounted poll is %s',
    async (status) => {
      vi.useFakeTimers()
      const pending = deferred()
      const completed = vi.fn()
      const reader = createReader({
        libraryRebuildStatus: ({ index }) =>
          index === 0 ? { runId: 'old', status: 'running' } : pending.promise,
      })
      const pane = mountPane({ reader, data: productData(), onRebuildDone: completed })
      await vi.advanceTimersByTimeAsync(0)
      expect(reader.calls.at(-1)?.body).toEqual({ runId: 'old' })
      pane.unmount()
      if (status === 'resolved') pending.resolve(doneStatus({ runId: 'old', published: 99 }))
      else pending.reject(new Error('过期的轮询错误'))
      await vi.advanceTimersByTimeAsync(4000)
      expect(reader.calls).toHaveLength(2)
      expect(completed).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
    },
  )

  it.each(['resolved', 'rejected'])(
    'does not begin polling after an unmounted start is %s',
    async (status) => {
      vi.useFakeTimers()
      const start = deferred()
      const completed = vi.fn()
      const reader = createReader({
        libraryRebuildStatus: () => doneStatus(),
        libraryRebuildRun: () => start.promise,
      })
      const pane = mountPane({ reader, data: productData(), onRebuildDone: completed })
      await vi.advanceTimersByTimeAsync(0)
      click(buttonWithText(headerOf(pane), '开始重建'))
      expect(textOf(headerOf(pane))).toContain('重建启动中')
      pane.unmount()
      if (status === 'resolved') start.resolve({ runId: 'late', status: 'queued' })
      else start.reject(new Error('过期的启动错误'))
      await vi.advanceTimersByTimeAsync(4000)
      expect(reader.calls.map((call) => call.method)).toEqual([
        'libraryRebuildStatus',
        'libraryRebuildRun',
      ])
      expect(completed).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
    },
  )
})

describe('client product rebuild actions', () => {
  it('confirms drafts and reports confirmed and skipped counts', async () => {
    const rebuilds: string[] = []
    const reader = createReader({
      libraryRebuildStatus: () => doneStatus({ published: 2 }),
      libraryRebuildConfirm: () => ({ confirmed: ['a', 'b'], skipped: ['c'] }),
    })
    const pane = mountPane({
      reader,
      data: productData(),
      onRebuildDone: () => rebuilds.push('done'),
    })
    await settle()

    expect(textOf(headerOf(pane))).toContain('重建完成：发布 2，冲突 0，未解决 0')
    const confirm = buttonWithText(headerOf(pane), '确认草稿')
    expect(confirm.props['disabled']).toBe(false)
    click(confirm)
    expect(textOf(headerOf(pane))).toContain('确认中')
    expect(buttonWithText(headerOf(pane), '确认草稿').props['disabled']).toBe(true)
    await settle()
    expect(textOf(headerOf(pane))).toContain('已确认 2 条，跳过 1 条')
    expect(rebuilds).toEqual(['done'])
    const confirmCalls = reader.calls.filter((call) => call.method === 'libraryRebuildConfirm')
    expect(confirmCalls).toHaveLength(1)
    expect(confirmCalls[0]?.body).toEqual({ runId: 'run-1' })
  })

  it('reports rebuild confirmation failures', async () => {
    const reader = createReader({
      libraryRebuildStatus: () => doneStatus({ published: 2 }),
      libraryRebuildConfirm: () => {
        throw new Error('确认服务不可用')
      },
    })
    const pane = mountPane({ reader, data: productData() })
    await settle()
    click(buttonWithText(headerOf(pane), '确认草稿'))
    await settle()
    expect(textOf(headerOf(pane))).toContain('确认失败：确认服务不可用')
  })

  it('falls back to zero counts and tolerates a missing rebuild callback', async () => {
    const reader = createReader({
      libraryRebuildStatus: () => doneStatus({ published: 2 }),
      libraryRebuildConfirm: () => ({}),
    })
    const pane = mountPane({ reader, data: productData(), onRebuildDone: null })
    await settle()
    click(buttonWithText(headerOf(pane), '确认草稿'))
    await settle()
    expect(textOf(headerOf(pane))).toContain('已确认 0 条，跳过 0 条')
  })

  it('renders rebuild progress and batches while running and cancels the run', async () => {
    const batchLog = JSON.stringify([
      { index: 1, status: 'failed', error: '材料缺失' },
      { index: 2, status: 'done', materials: 10, candidates: 4, durationMs: 2500 },
      {},
    ])
    const reader = createReader({
      libraryRebuildStatus: () => ({
        runId: 'run-7',
        status: 'running',
        stage: 'collect',
        batches: 3,
        batchesDone: 1,
        materials: 5,
        batchLogJson: batchLog,
      }),
      libraryRebuildCancel: () => ({ runId: 'run-7', status: 'cancelled' }),
    })
    const pane = mountPane({ reader, data: productData() })
    await settle()

    expect(textOf(headerOf(pane))).toContain('采集：完成 1/3，材料 5')
    expect(textOf(headerOf(pane))).toContain('重建批次（3）')
    expect(textOf(headerOf(pane))).toContain('批次 1 失败：材料缺失')
    expect(textOf(headerOf(pane))).toContain('批次 2 · 材料 10 · 候选 4 · 2.5s')
    expect(textOf(headerOf(pane))).toContain('批次 0 · 材料 0 · 候选 0 · 0.0s')

    click(buttonWithText(headerOf(pane), '取消重建'))
    await settle()
    const cancelCalls = reader.calls.filter((call) => call.method === 'libraryRebuildCancel')
    expect(cancelCalls).toHaveLength(1)
    expect(cancelCalls[0]?.body).toEqual({ runId: 'run-7' })
  })

  it('starts a rebuild and shows the queued state until batches arrive', async () => {
    const reader = createReader({
      libraryRebuildStatus: (call) =>
        call.index === 0
          ? doneStatus()
          : { runId: 'run-2', status: 'running', batchLogJson: 'not-json' },
      libraryRebuildRun: () => ({ runId: 'run-2', status: 'queued' }),
      libraryRebuildCancel: () => ({ runId: 'run-2', status: 'cancelled' }),
    })
    const pane = mountPane({ reader, data: productData() })
    await settle()

    click(buttonWithText(headerOf(pane), '开始重建'))
    expect(textOf(headerOf(pane))).toContain('重建启动中')
    const cancelDuringStart = buttonWithText(headerOf(pane), '取消重建')
    expect(cancelDuringStart.props['disabled']).toBe(true)
    click(cancelDuringStart)
    await settle()

    expect(textOf(headerOf(pane))).toContain('暂无批次记录')
    expect(textOf(headerOf(pane))).toContain('未知阶段：完成 0/0，材料 0')
    const cancelCalls = reader.calls.filter((call) => call.method === 'libraryRebuildCancel')
    expect(cancelCalls).toHaveLength(1)
    expect(cancelCalls[0]?.body).toEqual({ runId: undefined })
  })

  it('reports rebuild start failures', async () => {
    const reader = createReader({
      libraryRebuildStatus: () => doneStatus(),
      libraryRebuildRun: () => {
        throw new Error('无法启动')
      },
    })
    const pane = mountPane({ reader, data: productData() })
    await settle()
    click(buttonWithText(headerOf(pane), '开始重建'))
    await settle()
    expect(textOf(headerOf(pane))).toContain('重建失败：无法启动')
    expect(textOf(headerOf(pane))).toContain('开始重建')
  })

  it('renders failed, cancelled and running status texts from the rebuild run', async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ runId: 'r', status: 'failed', error: '崩溃' }, '重建失败：崩溃'],
      [{ runId: 'r', status: 'failed' }, '重建失败'],
      [{ runId: 'r', status: 'cancelled' }, '重建已取消'],
      [{ runId: 'r' }, '重建失败'],
      [{ runId: 'r', status: 'done' }, '重建完成：发布 0，冲突 0，未解决 0'],
      [
        {
          runId: 'r',
          status: 'running',
          stage: 'synthesize',
          batches: 3,
          batchesDone: 0,
          materials: 2,
        },
        '正在生成第 1/3 批，材料 2',
      ],
      [{ runId: 'r', status: 'running', batches: 0 }, '未知阶段：完成 0/0，材料 0'],
    ]
    for (const entry of cases) {
      const reader = createReader({ libraryRebuildStatus: () => entry[0] })
      const pane = mountPane({ reader, data: productData() })
      await settle()
      expect(textOf(headerOf(pane))).toContain(entry[1])
      pane.unmount()
    }
  })

  it('refreshes the library after a watched rebuild finishes', async () => {
    const rebuilt: string[] = []
    const reader = createReader({
      libraryRebuildStatus: (call) =>
        call.index === 0
          ? {
              runId: 'run-3',
              status: 'running',
              stage: 'collect',
              batches: 2,
              batchesDone: 2,
              materials: 4,
            }
          : { runId: 'run-3', status: 'done', published: 2 },
    })
    const pane = mountPane({
      reader,
      data: productData(),
      onRebuildDone: () => rebuilt.push('done'),
    })
    await settle()
    expect(rebuilt).toEqual(['done'])
    expect(textOf(headerOf(pane))).toContain('重建完成：发布 2，冲突 0，未解决 0')
  })

  it('turns a failed rebuild poll into a rebuild error', async () => {
    const reader = createReader({
      libraryRebuildStatus: (call) => {
        if (call.index === 0) return { runId: 'run-4', status: 'running' }
        throw new Error('轮询失败')
      },
    })
    const pane = mountPane({ reader, data: productData() })
    await settle()
    expect(textOf(headerOf(pane))).toContain('重建失败：轮询失败')
  })

  it('ignores the initial status failure and responses arriving after unmount', async () => {
    const rejected = createReader({
      libraryRebuildStatus: () => {
        throw new Error('状态不可用')
      },
    })
    const failedPane = mountPane({ reader: rejected, data: productData() })
    await settle()
    expect(nodesByClass(headerOf(failedPane), 'flb-product-rebuild-status')).toEqual([])
    expect(nodesByClass(headerOf(failedPane), 'flb-product-rebuild-process')).toEqual([])
    failedPane.unmount()

    const pending = deferred()
    const pendingReader = createReader({ libraryRebuildStatus: () => pending.promise })
    const alivePane = mountPane({ reader: pendingReader, data: productData() })
    alivePane.unmount()
    pending.resolve({ runId: 'late', status: 'running' })
    await settle()
    expect(nodesByClass(alivePane.tree, 'flb-product-rebuild-status')).toEqual([])
  })

  it('keeps the batch order when a batch log is malformed', async () => {
    const logs: unknown[] = [42, 'not-json', '{}', '[[]]', '', '[null,{"status":"failed"}]']
    for (const log of logs) {
      const reader = createReader({
        libraryRebuildStatus: () => ({ runId: 'r', status: 'running', batchLogJson: log }),
      })
      const pane = mountPane({ reader, data: productData() })
      await settle()
      const header = headerOf(pane)
      if (log === '[null,{"status":"failed"}]') {
        expect(textOf(header)).toContain('重建批次（1）')
        expect(textOf(header)).toContain('批次 0 失败：—')
      } else {
        expect(textOf(header)).toContain('暂无批次记录')
      }
      pane.unmount()
    }
  })

  it('ignores a rejecting cancel request', async () => {
    const reader = createReader({
      libraryRebuildStatus: () => ({ runId: 'run-8', status: 'running' }),
      libraryRebuildCancel: () => {
        throw new Error('取消失败')
      },
    })
    const pane = mountPane({ reader, data: productData() })
    await settle()
    click(buttonWithText(headerOf(pane), '取消重建'))
    await settle()
    expect(textOf(headerOf(pane))).toContain('取消重建')
    expect(reader.calls.filter((call) => call.method === 'libraryRebuildCancel')).toHaveLength(1)
  })
})

describe('product history and rebuild outcomes', () => {
  it('shows the baseline independently of proposals and leaves missing progress at zero', () => {
    const data = {
      ...productData(),
      rebuild: { mergeSuggestions: [], baseline: { total: 4, missing: 0, incomplete: false } },
    }
    const pane = mountPane({ reader: createReader({}), data })
    const baseline = firstByClass(pane.tree, 'flb-proposals')
    expect(textOf(baseline)).toContain('基线 4 条，缺失 0 条。已处理材料 0/0')
    expect(nodesByClass(baseline, 'flb-block-warn')).toHaveLength(0)
    expect(buttonsIn(baseline)).toHaveLength(0)
  })

  it('keeps stale proposals actionable when confirmation fails on an incomplete rebuild', async () => {
    const done = vi.fn()
    const reader = createReader({
      'library-rebuild-proposal-confirm': () => {
        throw new Error('版本已变更')
      },
    })
    const data = {
      ...productData(),
      rebuild: {
        mergeSuggestions: [],
        baseline: { total: 6, missing: 2, incomplete: true },
        processedMaterials: 3,
        totalMaterials: 7,
      },
      proposals: [
        {
          kind: 'stale',
          runId: 'r',
          entryId: 'rule.delivery',
          digest: 'a'.repeat(64),
          title: '交付规则',
          reason: '规则已变更',
          baseVersion: 1,
          beforeBody: '旧版本',
          afterBody: '新版本',
        },
      ],
    }
    const pane = mountPane({ reader, data, onRebuildDone: done })
    expect(textOf(firstByClass(pane.tree, 'flb-block-warn'))).toBe(
      '基线 6 条，缺失 2 条。已处理材料 3/7',
    )
    expect(textOf(pane.tree)).toContain('规则可能已失效')
    click(buttonWithText(pane.tree, '确认此项变更'))
    await settle()
    expect(findAll(pane.tree, (node) => node.props['role'] === 'alert').map(textOf)).toContain(
      '版本已变更',
    )
    expect(buttonWithText(pane.tree, '确认此项变更').props['disabled']).toBe(false)
    expect(done).not.toHaveBeenCalled()
  })

  it.each([
    { status: 'failed', message: '重建失败：读取中断' },
    { status: 'cancelled', message: '重建已取消' },
  ])(
    'refreshes history once and preserves the terminal message when polling ends as $status',
    async ({ status, message }) => {
      const onRebuildDone = vi.fn()
      const reader = createReader({
        libraryRebuildStatus: ({ index }) =>
          index === 0
            ? { runId: 'r-ended', status: 'running' }
            : { runId: 'r-ended', status, error: '读取中断' },
      })
      const pane = mountPane({ reader, data: productData(), onRebuildDone })
      await settle()
      expect(textOf(headerOf(pane))).toContain(message)
      expect(textOf(headerOf(pane))).toContain('开始重建')
      expect(onRebuildDone).toHaveBeenCalledTimes(1)
      expect(
        reader.calls.filter((c) => c.method === 'libraryRebuildStatus').map((call) => call.body),
      ).toEqual([{}, { runId: 'r-ended' }])
      pane.unmount()
    },
  )

  it('handles a completed background rebuild without a refresh callback', async () => {
    const reader = createReader({
      libraryRebuildStatus: ({ index }) =>
        index === 0 ? { runId: 'r', status: 'running' } : doneStatus({ runId: 'r' }),
    })
    const pane = mountPane({ reader, data: productData(), onRebuildDone: null })
    await settle()
    expect(textOf(headerOf(pane))).toContain('重建完成：发布 0，冲突 0，未解决 0')
  })

  it('opens an entry whose taxonomy node has been retired', async () => {
    const reader = createReader({ libraryEntry: () => ({ content: '文档正文' }) })
    const data = {
      taxonomy: { nodes: [{ id: 'retired', name: '旧主题' }] },
      entries: [{ id: 'orphan', title: '历史资料', domain: 'retired', status: 'confirmed' }],
    }
    const pane = mountPane({ reader, data })
    selectTopic(pane, '旧主题')
    data.taxonomy.nodes = []
    pane.rerender()
    click(buttonWithText(cardWithText(pane, '历史资料'), '打开'))
    await settle()
    expect(textOf(firstByClass(pane.tree, 'flb-overlay-panel'))).toContain('未分类')
  })
})
