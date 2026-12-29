import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import type { ElementType } from 'react'

import { BoardView } from '../src/client/parts/part-apply-05'
import { setT } from '../src/client/parts/part-apply-01'
import { DetailPane, QueuePane, RequirementTests, TaskRow } from '../src/client/parts/part-apply-01'
import { ProductPane, ProjectMigrationPanel } from '../src/client/parts/part-apply-02'
import { ReliabilityPane } from '../src/client/parts/part-apply-03'
import { OpsPane, StageBoard } from '../src/client/parts/part-apply-04'
import { StageActivity } from '../src/client/parts/part-01'
import { ActionButtons, StageActions } from '../src/client/parts/part-04'
import { Chip } from '../src/client/parts/shared'

interface ElementNode {
  type: ElementType
  props: Record<string, unknown>
  children: unknown[]
}

interface HookSlot {
  value: unknown
  seeded: boolean
}

type EffectCallback = () => unknown
type EffectCleanup = () => void

function translate(key: string, params?: Readonly<Record<string, string | number>>): string {
  if (!params) return key
  const pairs = Object.keys(params).map((name) => `${name}=${String(params[name])}`)
  return `${key}(${pairs.join(',')})`
}

let hookSlots: HookSlot[] = []
let hookCursor = 0
let pendingEffects: EffectCallback[] = []
let effectCleanups: Array<() => void> = []

const HOOK: Record<string, number> = {
  query: 0,
  appliedQuery: 1,
  auto: 2,
  feed: 3,
  feedReadAt: 4,
  view: 6,
  filter: 7,
  mode: 8,
  selection: 9,
  tab: 10,
  selectedPoint: 11,
  overlay: 12,
  activityStage: 13,
  detailNonce: 15,
  taskNonce: 16,
  queueNonce: 17,
  opsNonce: 18,
  reliabilityNonce: 19,
  productNonce: 20,
  priority: 21,
  queue: 22,
  requirementDetail: 25,
  taskDetail: 27,
  ops: 29,
  opsSelectedId: 30,
  opsDetail: 31,
  opsFilter: 32,
  opsBusy: 33,
  opsReadAt: 34,
  windowKey: 35,
  reliability: 36,
  product: 38,
  productReadAt: 39,
  action: 40,
  retry: 41,
}

const SLOT_COUNT = 43

type SlotSeed = Record<string, unknown>

function isUpdater(value: unknown): value is (current: unknown) => unknown {
  return typeof value === 'function'
}

function isRefObject(value: unknown): value is { current: unknown } {
  return typeof value === 'object' && value !== null && 'current' in value
}

function slotAt(index: number): HookSlot {
  const slot = hookSlots.at(index)
  if (!slot) {
    hookSlots[index] = { value: undefined, seeded: false }
    return hookSlots[index]
  }
  return slot
}

function hookIndex(name: string): number | undefined {
  return HOOK[name]
}

function useState(initial: unknown): [unknown, (next: unknown) => void] {
  const index = hookCursor
  hookCursor += 1
  const slot = slotAt(index)
  if (!slot.seeded) {
    slot.value = initial
    slot.seeded = true
  }
  const set = (next: unknown): void => {
    slot.value = isUpdater(next) ? next(slot.value) : next
  }
  return [slot.value, set]
}

function useEffect(effect: EffectCallback): void {
  pendingEffects.push(effect)
}

function useMemo(factory: () => unknown): unknown {
  return factory()
}

function useCallback(callback: unknown): unknown {
  return callback
}

function useRef(initial: unknown): { current: unknown } {
  const index = hookCursor
  hookCursor += 1
  const slot = slotAt(index)
  if (isRefObject(slot.value)) return slot.value
  const created: { current: unknown } = { current: initial }
  slot.value = created
  slot.seeded = true
  return created
}

function createElement(
  type: ElementType,
  props: Record<string, unknown> | null,
  ...children: unknown[]
): ElementNode {
  return { type, props: props ?? {}, children }
}

const fakeReact = { createElement, useState, useEffect, useMemo, useCallback, useRef }

const SESSION = 'session-apply-05'

interface LoaderWindow {
  __ModuleLoader__: {
    load(options: { id: string; factory: (require: (name: string) => unknown) => unknown }): void
  }
}

const clientRequire = (name: string): unknown => {
  if (name === 'react') return fakeReact
  throw new Error(`unexpected client require: ${name}`)
}

const loaderWindow: LoaderWindow = {
  __ModuleLoader__: {
    load(options) {
      options.factory(clientRequire)
    },
  },
}

beforeAll(async () => {
  Object.assign(globalThis, { window: loaderWindow })
  setT(translate)
  await import('../src/client/parts/zzzz-register.ts')
})

afterEach(() => {
  unmount()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function beginMount(seed: SlotSeed = {}): void {
  clearEffectCleanups()
  pendingEffects = []
  hookCursor = 0
  hookSlots = Array.from({ length: SLOT_COUNT }, () => ({
    value: undefined,
    seeded: false,
  }))
  for (const name of Object.keys(seed)) {
    const index = hookIndex(name)
    if (index === undefined) throw new Error(`unknown hook seed: ${name}`)
    const slot = slotAt(index)
    slot.value = seed[name]
    slot.seeded = true
  }
}

function beginRender(): void {
  hookCursor = 0
  pendingEffects = []
}

function clearEffectCleanups(): void {
  for (const cleanup of effectCleanups) cleanup()
  effectCleanups = []
}

function runEffects(): void {
  clearEffectCleanups()
  const queued = pendingEffects
  pendingEffects = []
  for (const effect of queued) {
    const cleanup = effect()
    if (isEffectCleanup(cleanup)) effectCleanups.push(cleanup)
  }
}

function isEffectCleanup(value: unknown): value is EffectCleanup {
  return typeof value === 'function'
}

function unmount(): void {
  clearEffectCleanups()
  pendingEffects = []
  hookSlots = []
  hookCursor = 0
}

function stateOf(name: string): unknown {
  const index = hookIndex(name)
  if (index === undefined) throw new Error(`unknown hook state: ${name}`)
  return hookSlots[index]?.value
}

function refOf(index: number): { current: unknown } | undefined {
  const value = hookSlots[index]?.value
  return isRefObject(value) ? value : undefined
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 20; index += 1) await Promise.resolve()
}

function renderSessionBoard(): unknown {
  const props = { sessionId: SESSION }
  const { type: SessionBoard } = BoardView(props)
  return SessionBoard(props)
}

function render(seed: SlotSeed = {}): unknown {
  beginMount(seed)
  const node = renderSessionBoard()
  expect(hookCursor).toBe(SLOT_COUNT)
  return node
}

function rerender(): unknown {
  beginRender()
  const node = renderSessionBoard()
  expect(hookCursor).toBe(SLOT_COUNT)
  return node
}

function isElement(value: unknown): value is ElementNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    'props' in value &&
    'children' in value
  )
}

function flatten(value: unknown, output: ElementNode[] = []): ElementNode[] {
  if (Array.isArray(value)) {
    for (const child of value) flatten(child, output)
    return output
  }
  if (!isElement(value)) return output
  output.push(value)
  if (typeof value.type === 'string') {
    for (const child of value.children) flatten(child, output)
  }
  return output
}

function elementsOf(root: unknown): ElementNode[] {
  return flatten(root)
}

function findAll(root: unknown, predicate: (node: ElementNode) => boolean): ElementNode[] {
  return elementsOf(root).filter(predicate)
}

function first(root: unknown, predicate: (node: ElementNode) => boolean): ElementNode | undefined {
  return findAll(root, predicate)[0]
}

function classNameOf(element: ElementNode): string {
  const value = element.props['className']
  return typeof value === 'string' ? value : ''
}

function hasClass(element: ElementNode, name: string): boolean {
  return classNameOf(element).split(' ').includes(name)
}

function byClass(root: unknown, name: string): ElementNode[] {
  return findAll(root, (node) => hasClass(node, name))
}

function oneClass(root: unknown, name: string): ElementNode {
  const found = byClass(root, name).at(0)
  if (!found) throw new Error(`missing .${name}`)
  return found
}

function byType(root: unknown, type: ElementType): ElementNode[] {
  return findAll(root, (node) => node.type === type)
}

function oneType(root: unknown, type: ElementType): ElementNode {
  const found = byType(root, type).at(0)
  if (!found) throw new Error('missing component element')
  return found
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.map((child) => textOf(child)).join(' ')
  if (isElement(value)) return value.children.map((child) => textOf(child)).join(' ')
  return ''
}

function propText(element: ElementNode, name: string): string {
  const value = element.props[name]
  if (typeof value === 'string') return value
  if (typeof value === 'boolean') return String(value)
  if (typeof value === 'number') return String(value)
  return ''
}

function buttonByText(root: unknown, label: string): ElementNode {
  const found = first(root, (node) => node.type === 'button' && textOf(node) === label)
  if (!found) throw new Error(`missing button: ${label}`)
  return found
}

type Handler = (...args: unknown[]) => unknown

function isHandler(value: unknown): value is Handler {
  return typeof value === 'function'
}

function handlerOf(element: ElementNode, name: string): Handler {
  const handler = element.props[name]
  if (!isHandler(handler)) throw new Error(`missing handler: ${name}`)
  return handler
}

interface EventSeed {
  value?: string
  checked?: boolean
  key?: string
  sameTarget?: boolean
}

function domEvent(seed: EventSeed = {}): Record<string, unknown> {
  const target = { value: seed.value ?? '', checked: seed.checked ?? false, closest: () => null }
  const currentTarget = seed.sameTarget === false ? { value: 'other' } : target
  return { target, currentTarget, key: seed.key }
}

function invoke(element: ElementNode, name: string, event: unknown = domEvent()): unknown {
  return handlerOf(element, name)(event)
}

function invokeArgs(element: ElementNode, name: string, ...args: unknown[]): unknown {
  return handlerOf(element, name)(...args)
}

function renderComponent(element: ElementNode): unknown {
  if (!isHandler(element.type)) throw new Error('expected a callable component')
  return element.type(element.props)
}

interface EndpointCall {
  endpoint: string
  body: Record<string, unknown>
  signal: unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseCall(init: unknown): EndpointCall {
  let payload: unknown = null
  if (isRecord(init) && typeof init['body'] === 'string') {
    try {
      payload = JSON.parse(init['body'])
    } catch {
      payload = null
    }
  }
  const record = isRecord(payload) ? payload : {}
  const endpoint = typeof record['endpoint'] === 'string' ? record['endpoint'] : ''
  const signal = isRecord(init) ? init['signal'] : undefined
  return { endpoint, body: record, signal }
}

function envelope(value: unknown): {
  ok: boolean
  status: number
  json: () => Promise<unknown>
} {
  return {
    ok: true,
    status: 200,
    json: () => Promise.resolve({ ok: true, value }),
  }
}

type FetchHandler = (call: EndpointCall) => unknown

function handlerFor(
  handlers: Record<string, FetchHandler>,
  endpoint: string,
): FetchHandler | undefined {
  return handlers[endpoint]
}

function stubFetch(handlers: Record<string, FetchHandler> = {}): EndpointCall[] {
  const calls: EndpointCall[] = []
  vi.stubGlobal('fetch', (_input: unknown, init?: unknown) => {
    const call = parseCall(init)
    calls.push(call)
    const handler = handlerFor(handlers, call.endpoint)
    if (!handler) return new Promise<unknown>(() => undefined)
    return Promise.resolve(handler(call)).then(envelope)
  })
  return calls
}

function makeRequirement(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    reqId: 'req-1',
    status: 'developing',
    version: 1,
    title: '运维看板',
    planVersion: 1,
    ...overrides,
  }
}

function makeTask(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    taskId: 't1',
    reqId: 'req-1',
    planVersion: 1,
    state: 'running',
    goal: '实现看板',
    dependsOn: [],
    files: [],
    ...overrides,
  }
}

function makeIssue(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    issueId: 'i1',
    reqId: 'req-1',
    title: '待修复问题',
    severity: 'attention',
    ...overrides,
  }
}

function makeBoard(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    generatedAt: '2026-12-01T08:00:00Z',
    requirements: [],
    tasks: [],
    issues: [],
    project: 'ForgeLoop',
    summary: {
      requirements: 0,
      active: 0,
      tasks: 0,
      delivered: 0,
      issues: 0,
      blocking: 0,
    },
    ...overrides,
  }
}

function readyFeed(board: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
  return { phase: 'ready', board, error: '', ...overrides }
}

function idleState(overrides: Record<string, unknown> = {}) {
  return { phase: 'idle', data: null, error: '', ...overrides }
}

function emptyDetail(overrides: Record<string, unknown> = {}) {
  return { phase: 'idle', reqId: '', data: null, error: '', ...overrides }
}

function emptyTaskDetail(overrides: Record<string, unknown> = {}) {
  return { phase: 'idle', key: '', data: null, error: '', ...overrides }
}

function emptyOpsDetail(overrides: Record<string, unknown> = {}) {
  return { phase: 'idle', eventId: '', data: null, error: '', ...overrides }
}

function emptyReliability(overrides: Record<string, unknown> = {}) {
  return { phase: 'idle', data: null, error: '', checkedAt: '', ...overrides }
}

function queueData(overrides: Record<string, unknown> = {}) {
  return {
    items: [],
    offset: 0,
    limit: 20,
    total: 0,
    truncated: false,
    nextOffset: null,
    ...overrides,
  }
}

function baseSeed(overrides: SlotSeed = {}): SlotSeed {
  return {
    feed: readyFeed(makeBoard()),
    requirementDetail: emptyDetail(),
    taskDetail: emptyTaskDetail(),
    queue: idleState(),
    ops: idleState(),
    opsDetail: emptyOpsDetail(),
    reliability: emptyReliability(),
    product: idleState(),
    action: { busy: '', message: '' },
    retry: { key: '', busy: false, message: '' },
    ...overrides,
  }
}

function assertLoadedBoardHeader(node: unknown): void {
  expect(textOf(oneClass(node, 'flb-sub'))).toBe('page.project(project=工作区标题)')
  expect(textOf(oneClass(node, 'flb-readat'))).toBe(
    'page.readAt(time=' + new Date('2026-12-01T08:00:00Z').toLocaleString() + ')',
  )
  expect(buttonByText(oneClass(node, 'flb-reqscope'), 'wb.queue(count=3)')).toBeDefined()
}

function assertLoadedBoardSelection(node: unknown): void {
  const select = first(node, (element) => element.type === 'select')
  if (!select) throw new Error('missing requirement select')
  expect(propText(select, 'value')).toBe('req-1')
  expect(textOf(select)).toBe('运维看板 · developing')
  invoke(select, 'onChange', domEvent({ value: 'req-1' }))
  expect(stateOf('mode')).toBe('requirement')
  invoke(select, 'onChange', domEvent({ value: '' }))
  expect(stateOf('selection')).toMatchObject({ reqId: 'req-1' })

  const gate = oneType(node, Chip)
  expect(propText(gate, 'tone')).toBe('brand')
  expect(textOf(gate)).toBe('developing')
  expect(textOf(oneClass(node, 'flb-focus'))).toBe('focus.advance')
  expect(byClass(node, 'flb-actions-menu')).toHaveLength(1)
  expect(textOf(oneClass(node, 'flb-actions-menu'))).toContain('wb.more')
}

function assertLoadedBoardSearch(node: unknown): void {
  const search = firstSearchInput(node)
  expect(propText(search, 'value')).toBe('运维')
  expect(propText(search, 'title')).toBe('overview.searchScope(limit=50)')
  invoke(search, 'onChange', domEvent({ value: '筛选' }))
  expect(stateOf('query')).toBe('筛选')
  invoke(oneClass(node, 'flb-search-clear'), 'onClick')
  expect(stateOf('query')).toBe('')

  const meta = oneClass(node, 'flb-search-meta')
  expect(textOf(meta)).toContain('search.results(query=运维,count=1')
  expect(textOf(meta)).toContain('search.truncated(limit=50)')
  expect(matchingToolbarPressed(node)).toEqual([true, false, false, false, false])
  invoke(buttonByText(oneClass(node, 'flb-toolbar'), 'filter.requirement.draft'), 'onClick')
  expect(stateOf('filter')).toBe('draft')
}

function assertLoadedBoardStageActions(node: unknown): void {
  const stageActions = oneType(oneClass(node, 'flb-reqpick'), StageActions)
  expect(propText(stageActions, 'stage')).toBe('all')
  expect(propText(stageActions, 'busy')).toBe('')
  invoke(stageActions, 'onAction', 'advance')
  expect(stateOf('action')).toMatchObject({ busy: 'advance' })
}

function assertLoadedBoardPanes(node: unknown): void {
  const boardPane = oneType(node, StageBoard)
  expect(propText(boardPane, 'selectedPoint')).toBe('')
  expect(boardPane.props['requirement']).toMatchObject({ reqId: 'req-1' })
  expect(boardPane.props['tasks']).toHaveLength(1)
  expect(boardPane.props['issues']).toHaveLength(1)
  expect(boardPane.props['detail']).toMatchObject({ phase: 'idle', reqId: '' })
  invoke(boardPane, 'onSelectPoint', 'BP-1')
  expect(stateOf('selectedPoint')).toBe('BP-1')
  invoke(boardPane, 'onStageActivity', 'product')
  expect(stateOf('overlay')).toBe('activity')
  expect(stateOf('activityStage')).toBe('product')
  invokeArgs(boardPane, 'onOpenTask', 't1', 'activity')
  expect(stateOf('selection')).toMatchObject({ kind: 'task', taskId: 't1' })
  invoke(boardPane, 'onOpenQueue')
  expect(stateOf('mode')).toBe('issues')

  expect(textOf(oneClass(node, 'flb-footer'))).toContain('overview.boundarySource')
}

describe('board shell', () => {
  it('renders the loading shell and dispatches the page tabs', () => {
    const node = render()

    expect(propText(oneClass(node, 'flb-title'), 'className')).toBe('flb-title')
    expect(textOf(oneClass(node, 'flb-title'))).toBe('view.label')
    expect(textOf(oneClass(node, 'flb-sub'))).toBe('page.loading')
    expect(textOf(oneClass(node, 'flb-readat'))).toBe('page.readAt(time=—)')
    expect(propText(oneClass(node, 'flb-refresh'), 'disabled')).toBe('true')
    expect(textOf(oneClass(node, 'flb-refresh'))).toBe('page.refresh')

    const auto = oneClass(node, 'flb-auto')
    const checkbox = first(auto, (element) => element.type === 'input')
    if (!checkbox) throw new Error('missing auto checkbox')
    expect(propText(checkbox, 'type')).toBe('checkbox')
    expect(propText(checkbox, 'checked')).toBe('true')
    invoke(checkbox, 'onChange', domEvent({ checked: false }))
    expect(stateOf('auto')).toBe(false)

    const tabs = byClass(node, 'flb-tab')
    expect(tabs.map((item) => textOf(item))).toEqual(['nav.requirements', 'nav.reliability'])
    expect(tabs.map((item) => item.props['aria-current'])).toEqual(['page', undefined])
    for (const tab of tabs) invoke(tab, 'onClick')
    expect(stateOf('view')).toBe('reliability')
    expect(stateOf('overlay')).toBe('')

    invoke(buttonByText(oneClass(node, 'flb-reqscope'), 'wb.queue(count=0)'), 'onClick')

    expect(stateOf('mode')).toBe('issues')

    expect(byClass(node, 'flb-filter').map((item) => textOf(item))).toEqual([
      'filter.requirement.all',
      'filter.requirement.active',
      'filter.requirement.attention',
      'filter.requirement.clarify',
      'filter.requirement.draft',
    ])
    expect(textOf(oneClass(node, 'flb-search'))).toContain('⌕')
    expect(propText(firstSearchInput(node), 'title')).toBe('overview.searchScope(limit=100)')
    expect(matchingClassTexts(node, 'flb-empty')).toContain('wb.loading')
    expect(textOf(oneClass(node, 'flb-footer'))).toContain('overview.boundarySource')
    expect(byClass(node, 'flb-overlay')).toHaveLength(0)
    expect(byClass(node, 'flb-stage-next')).toHaveLength(0)
    expect(byClass(node, 'flb-point')).toHaveLength(0)
  })

  it('renders a loaded board with requirement selection, search meta and stage actions', () => {
    const board = makeBoard({
      requirements: [
        makeRequirement({
          actions: ['advance', 'cancel'],
          progress: { total: 2, delivered: 1 },
        }),
      ],
      tasks: [makeTask()],
      issues: [makeIssue()],
      truncated: true,
      limit: 50,
      summary: { attention: 3, requirements: 1 },
      build: { version: '1.2.3', startedAt: '2026-12-01T07:00:00Z' },
      workspace: { title: '工作区标题' },
    })
    const node = render(
      baseSeed({
        feed: readyFeed(board),
        feedReadAt: '2026-12-01T08:00:00Z',
        query: '运维',
        appliedQuery: '运维',
        selection: { kind: 'requirement', reqId: 'req-1', taskId: '', issueId: '' },
      }),
    )
    assertLoadedBoardHeader(node)
    assertLoadedBoardSelection(node)
    assertLoadedBoardSearch(node)
    assertLoadedBoardStageActions(node)
    assertLoadedBoardPanes(node)
  })

  it('shows the refreshing label, hides the auto switch on the product page and uses its read stamp', () => {
    const board = makeBoard()
    const node = render(
      baseSeed({
        feed: { phase: 'refreshing', board, error: '' },
        view: 'product',
        product: idleState({ phase: 'ready', data: { entries: [] } }),
        productReadAt: '2026-12-01T09:00:00Z',
      }),
    )
    expect(textOf(oneClass(node, 'flb-refresh'))).toBe('page.refreshing')
    expect(propText(oneClass(node, 'flb-refresh'), 'disabled')).toBe('true')
    expect(byClass(node, 'flb-auto')).toHaveLength(0)
    expect(textOf(oneClass(node, 'flb-readat'))).toBe(
      'page.readAt(time=' + new Date('2026-12-01T09:00:00Z').toLocaleString() + ')',
    )
    expect(oneType(node, ProductPane)).toBeDefined()
    expect(byClass(node, 'flb-reqscope')).toHaveLength(0)
    expect(byClass(node, 'flb-search')).toHaveLength(0)
  })

  it('uses the ops and reliability read stamps on their pages', () => {
    const ops = render(
      baseSeed({
        view: 'ops',
        ops: idleState({ phase: 'ready', data: { events: [] } }),
        opsReadAt: '2026-12-01T10:00:00Z',
      }),
    )
    expect(textOf(oneClass(ops, 'flb-readat'))).toBe(
      'page.readAt(time=' + new Date('2026-12-01T10:00:00Z').toLocaleString() + ')',
    )
    expect(oneType(ops, OpsPane)).toBeDefined()

    const reliability = render(
      baseSeed({
        view: 'reliability',
        reliability: emptyReliability({
          phase: 'ready',
          checkedAt: '2026-12-01T11:00:00Z',
        }),
      }),
    )
    expect(textOf(oneClass(reliability, 'flb-readat'))).toBe(
      'page.readAt(time=' + new Date('2026-12-01T11:00:00Z').toLocaleString() + ')',
    )
    expect(byClass(reliability, 'flb-rel-window')).toHaveLength(1)
    expect(oneType(reliability, ReliabilityPane)).toBeDefined()
    expect(byClass(reliability, 'flb-auto')).toHaveLength(1)
  })

  it('switches the active page and clears the overlay from each tab', () => {
    const node = render(
      baseSeed({
        overlay: 'detail',
        view: 'hierarchy',
      }),
    )
    invoke(buttonByText(node, 'nav.reliability'), 'onClick')
    expect(stateOf('view')).toBe('reliability')
    expect(stateOf('overlay')).toBe('')
    invoke(buttonByText(oneClass(node, 'flb-project-menu'), 'nav.ops'), 'onClick')
    expect(stateOf('view')).toBe('ops')
  })
})

function matchingToolbarPressed(node: unknown): boolean[] {
  return byClass(node, 'flb-filter').map((item) => item.props['aria-pressed'] === true)
}

describe('requirement workbench handoff', () => {
  it('reloads a pending analysis when this revision finishes without a plan change', async () => {
    const board = makeBoard({
      requirements: [makeRequirement({ version: 2, planVersion: null, status: 'specified' })],
    })
    const current = {
      reqId: 'req-1',
      status: 'specified',
      versions: [{ version: 2 }],
      analysis: { requirementVersion: 2, goal: '第二版' },
    }
    const calls = stubFetch({ board: () => board, detail: () => ({ data: current }) })
    const node = render(
      baseSeed({
        feed: readyFeed(board),
        selection: { kind: 'requirement', reqId: 'req-1', taskId: '', issueId: '' },
        requirementDetail: emptyDetail({
          phase: 'ready',
          reqId: 'req-1',
          data: {
            status: 'analysis_pending',
            versions: [{ version: 2 }],
            analysis: { requirementVersion: 1, goal: '第一版' },
          },
        }),
      }),
    )
    expect(oneType(node, StageBoard).props['detail']).toMatchObject({ data: null })
    runEffects()
    await flushMicrotasks()
    expect(oneType(rerender(), StageBoard).props['detail']).toMatchObject({ data: current })
    runEffects()
    expect(calls.filter((call) => call.endpoint === 'detail')).toHaveLength(1)
  })

  it('separates clarification from technical blockers and pending stops', () => {
    const req = makeRequirement({
      reqId: 'waiting',
      title: '需要确认口径',
      status: 'awaiting_clarification',
    })
    const board = makeBoard({
      requirements: [
        makeRequirement({ status: 'blocked' }),
        makeRequirement({
          reqId: 'stopped',
          status: 'awaiting_clarification',
          stopRequested: true,
        }),
        makeRequirement({ reqId: 'failed', status: 'analysis_failed' }),
        req,
      ],
    })
    const node = render(baseSeed({ feed: readyFeed(board) }))
    invoke(buttonByText(node, 'filter.requirement.clarify'), 'onClick')
    const filtered = rerender()
    const choice = oneClass(filtered, 'flb-req-item')
    expect(textOf(choice)).toContain('需要确认口径')
    invoke(choice, 'onClick')
    expect(stateOf('selection')).toMatchObject({ kind: 'requirement', reqId: 'waiting' })
    const selected = rerender()
    expect(textOf(oneClass(selected, 'flb-brief'))).toContain('detail.clarificationHint')
    expect(textOf(oneClass(selected, 'flb-brief'))).not.toContain('focus.blocked')
    expect(oneType(selected, StageBoard).props['requirement']).toEqual(req)
  })

  it.each([true, false, undefined])(
    'keeps the current blocker distinct from a verification verdict with freshness %s',
    (fresh) => {
      const current = makeRequirement({
        status: 'blocked',
        version: 2,
        verification: { verdict: 'pass', fresh },
      })
      const feed = readyFeed(
        makeBoard({
          requirements: [current],
          issues: [
            makeIssue({ kind: 'blocked', reqId: 'another', title: 'wrong requirement' }),
            makeIssue({ kind: 'blocked', title: '提交发现循环依赖' }),
          ],
        }),
      )
      const node = render(baseSeed({ feed }))
      const brief = textOf(oneClass(node, 'flb-brief'))
      expect(brief).toContain('提交发现循环依赖')
      expect(brief).not.toContain('wrong requirement')
      expect(brief).toContain('brief.ownerUnknown')
      expect(brief.includes('brief.verifiedBlocked')).toBe(fresh === true)
      invoke(buttonByText(node, 'brief.evidence'), 'onClick')
      const detail = oneType(rerender(), DetailPane)
      expect(detail.props['requirement']).toEqual(current)
      expect(detail.props['tab']).toBe('tests')
    },
  )

  it.each([
    ['analysis_failed', 'stage.product.failed'],
    ['committed', 'brief.commitOnly'],
    ['blocked', 'brief.ownerUnknown'],
  ])('shows conservative guidance for %s', (status, expected) => {
    const feed = readyFeed(makeBoard({ requirements: [makeRequirement({ status })] }))
    const content = textOf(oneClass(render(baseSeed({ feed })), 'flb-brief'))
    expect(content).toContain(expected)
    expect(content).not.toContain('detail.clarificationHint')
  })

  it('shows a stop as pending even with a previous blocker and never requests input there', () => {
    const feed = readyFeed(
      makeBoard({
        requirements: [makeRequirement({ status: 'blocked', stopRequested: true })],
        issues: [makeIssue({ kind: 'blocked', title: 'previous event' })],
      }),
    )
    const content = textOf(oneClass(render(baseSeed({ feed })), 'flb-brief'))
    expect(content).toContain('wb.stopRequested')
    expect(content).not.toContain('previous event')
    expect(content).not.toContain('detail.clarificationHint')
  })

  it('returns Escape focus to the project menu without consuming navigation keys', () => {
    const node = render(baseSeed({}))
    const menu = oneClass(node, 'flb-project-menu')
    const focus = vi.fn()
    const currentTarget = { open: true, querySelector: () => ({ focus }) }
    invoke(menu, 'onKeyDown', { key: 'Tab', currentTarget })
    expect(currentTarget.open).toBe(true)
    invoke(menu, 'onKeyDown', { key: 'Escape', currentTarget })
    expect(currentTarget.open).toBe(false)
    expect(focus).toHaveBeenCalledOnce()
  })
})

describe('primary navigation and project materials', () => {
  it('opens architecture and project materials without losing the selected requirement', () => {
    const node = render(
      baseSeed({
        feed: readyFeed(
          makeBoard({ requirements: [makeRequirement(), makeRequirement({ reqId: 'req-2' })] }),
        ),
        selection: { kind: 'requirement', reqId: 'req-2', taskId: '', issueId: '' },
        overlay: 'detail',
      }),
    )
    expect(byClass(node, 'flb-tab').map((element) => textOf(element))).toEqual([
      'nav.requirements',
      'nav.reliability',
    ])
    invoke(buttonByText(node, 'nav.reliability'), 'onClick')
    expect(byClass(rerender(), 'flb-overlay')).toHaveLength(0)
    const overview = oneType(rerender(), ReliabilityPane)
    expect(overview.props['tab']).toBe('overview')
    invoke(overview, 'onTab', 'tests')
    expect(oneType(rerender(), ReliabilityPane).props['tab']).toBe('tests')
    const menu = oneClass(rerender(), 'flb-project-menu')
    expect(textOf(menu)).toContain('nav.projectMaterials')
    invoke(buttonByText(menu, 'nav.product'), 'onClick')
    expect(oneType(rerender(), ProductPane)).toBeDefined()
    invoke(buttonByText(menu, 'nav.checks'), 'onClick')
    const checks = oneType(rerender(), ReliabilityPane)
    expect(checks.props['tab']).toBe('tests')
    invoke(checks, 'onTab', 'overview')
    expect(oneType(rerender(), ReliabilityPane).props['tab']).toBe('overview')
    invoke(buttonByText(menu, 'nav.ops'), 'onClick')
    const maintenance = rerender()
    expect(oneType(maintenance, OpsPane)).toBeDefined()
    expect(oneType(maintenance, ProjectMigrationPanel)).toBeDefined()
    invoke(buttonByText(maintenance, 'nav.requirements'), 'onClick')
    const restored = rerender()
    expect(oneType(restored, StageBoard).props['requirement']).toMatchObject({ reqId: 'req-2' })
    expect(elementsOf(restored).some((element) => element.type === ProjectMigrationPanel)).toBe(
      false,
    )
  })

  it('closes project materials and returns focus to the disclosure after following its link', () => {
    const board = makeBoard({ requirements: [makeRequirement()] })
    const node = render(baseSeed({ feed: readyFeed(board) }))
    const focus = vi.fn()
    const disclosure = { open: true, querySelector: vi.fn(() => ({ focus })) }
    invoke(buttonByText(oneClass(node, 'flb-project-menu'), 'nav.checks'), 'onClick', {
      currentTarget: { closest: vi.fn(() => disclosure) },
    })
    expect(disclosure.open).toBe(false)
    expect(disclosure.querySelector).toHaveBeenCalledExactlyOnceWith('summary')
    expect(focus).toHaveBeenCalledOnce()
    expect(oneType(rerender(), ReliabilityPane).props['tab']).toBe('tests')
  })

  it('keeps the architecture report accessible when the requirements feed is unavailable', () => {
    const report = { snapshot: {}, history: {} }
    const node = render(
      baseSeed({
        view: 'reliability',
        feed: readyFeed(makeBoard(), { phase: 'error', board: null, error: '无法读取需求' }),
        reliability: emptyReliability({ phase: 'ready', data: report }),
      }),
    )
    expect(oneType(node, ReliabilityPane).props['data']).toBe(report)
  })

  it('counts all matching requirements and project attention items independently', () => {
    const node = render(
      baseSeed({
        feed: readyFeed(
          makeBoard({
            requirements: [makeRequirement({ title: '' })],
            summary: { requirements: 104, attention: 13 },
          }),
        ),
        selection: { kind: 'requirement', reqId: 'req-1', taskId: '', issueId: '' },
      }),
    )
    const scopes = oneClass(node, 'flb-reqscope')
    const all = buttonByText(scopes, 'filter.requirement.all · 104')
    expect(propText(all, 'aria-pressed')).toBe('true')
    invoke(buttonByText(scopes, 'wb.queue(count=13)'), 'onClick')
    const queue = rerender()
    expect(oneType(queue, QueuePane).props['total']).toBe(13)
    expect(propText(buttonByText(queue, 'wb.queue(count=13)'), 'aria-pressed')).toBe('true')
    invoke(buttonByText(queue, 'filter.requirement.all · 104'), 'onClick')
    expect(oneType(rerender(), StageBoard).props['requirement']).toMatchObject({ reqId: 'req-1' })
  })
})

function firstSearchInput(node: unknown): ElementNode {
  const found = first(
    node,
    (element) => element.type === 'input' && propText(element, 'type') === 'search',
  )
  if (!found) throw new Error('missing search input')
  return found
}

function matchingClassTexts(node: unknown, name: string): string[] {
  return byClass(node, name).map((item) => textOf(item))
}

describe('board chrome controls', () => {
  it('refreshes the active page through the header button', () => {
    const reliability = render(baseSeed({ view: 'reliability' }))
    invoke(oneClass(reliability, 'flb-refresh'), 'onClick')
    expect(stateOf('reliabilityNonce')).toBe(1)

    const ops = render(baseSeed({ view: 'ops' }))
    invoke(oneClass(ops, 'flb-refresh'), 'onClick')
    expect(stateOf('opsNonce')).toBe(1)

    const product = render(baseSeed({ view: 'product' }))
    invoke(oneClass(product, 'flb-refresh'), 'onClick')
    expect(stateOf('productNonce')).toBe(1)

    const boardCalls = stubFetch({ board: () => makeBoard() })
    const issues = render(baseSeed({ mode: 'issues' }))
    invoke(oneClass(issues, 'flb-refresh'), 'onClick')
    expect(stateOf('queueNonce')).toBe(1)
    expect(boardCalls.map((call) => call.endpoint)).toEqual(['board'])

    const plainCalls = stubFetch({ board: () => makeBoard() })
    const plain = render(baseSeed({}))
    invoke(oneClass(plain, 'flb-refresh'), 'onClick')
    expect(stateOf('queueNonce')).toBe(0)
    expect(plainCalls.map((call) => call.endpoint)).toEqual(['board'])
  })

  it('uses requirement navigation and returns from the queue to the selected requirement', () => {
    const node = render(
      baseSeed({
        feed: readyFeed(
          makeBoard({ requirements: [makeRequirement(), makeRequirement({ reqId: 'req-2' })] }),
        ),
        selection: { kind: 'requirement', reqId: 'req-2', taskId: '', issueId: '' },
      }),
    )
    expect(textOf(node)).not.toContain('wb.mode.tasks')
    expect(byClass(node, 'flb-switch-btn')).toHaveLength(0)
    expect(oneType(node, StageBoard).props['requirement']).toMatchObject({ reqId: 'req-2' })
    invoke(buttonByText(oneClass(node, 'flb-reqscope'), 'wb.queue(count=0)'), 'onClick')
    const queue = rerender()
    expect(oneType(queue, QueuePane)).toBeDefined()
    invoke(buttonByText(queue, 'filter.requirement.all · 0'), 'onClick')
    expect(oneType(rerender(), StageBoard).props['requirement']).toMatchObject({ reqId: 'req-2' })
  })

  it('renders an empty picker and no gate, focus or stage bar without a visible requirement', () => {
    const node = render(baseSeed({ feed: readyFeed(makeBoard({ requirements: [] })) }))
    const select = first(node, (element) => element.type === 'select')
    if (!select) throw new Error('missing requirement select')
    expect(propText(select, 'value')).toBe('')
    expect(textOf(oneClass(node, 'flb-reqscope'))).toContain('filter.requirement.all · 0')
    expect(byClass(node, 'flb-focus')).toHaveLength(0)
    expect(byClass(node, 'flb-actions-menu')).toHaveLength(0)
    expect(byType(node, Chip)).toHaveLength(0)
    expect(byClass(node, 'flb-link-button')).toHaveLength(0)
    expect(byClass(node, 'flb-stage-next')).toHaveLength(0)
  })

  it('hides the gate and focus for terminal requirements and falls back to an idle tone', () => {
    const terminal = render(
      baseSeed({
        feed: readyFeed(makeBoard({ requirements: [makeRequirement({ status: 'committed' })] })),
        selection: { kind: 'requirement', reqId: 'req-1', taskId: '', issueId: '' },
      }),
    )
    expect(byType(terminal, Chip)).toHaveLength(0)
    expect(byClass(terminal, 'flb-focus')).toHaveLength(0)
    expect(byClass(terminal, 'flb-link-button')).toHaveLength(1)

    const unknown = render(
      baseSeed({
        feed: readyFeed(makeBoard({ requirements: [makeRequirement({ status: 'weird' })] })),
        selection: { kind: 'requirement', reqId: 'req-1', taskId: '', issueId: '' },
      }),
    )
    expect(propText(oneType(unknown, Chip), 'tone')).toBe('idle')
    expect(textOf(oneClass(unknown, 'flb-focus'))).toBe('focus.running')
    expect(propText(oneClass(unknown, 'flb-focus'), 'data-tone')).toBe('idle')

    const cancelled = render(
      baseSeed({
        feed: readyFeed(makeBoard({ requirements: [makeRequirement({ status: 'cancelled' })] })),
        selection: { kind: 'requirement', reqId: 'req-1', taskId: '', issueId: '' },
      }),
    )
    expect(byType(cancelled, Chip)).toHaveLength(0)
    expect(byClass(cancelled, 'flb-focus')).toHaveLength(0)
  })

  it('opens the extra action menu and reports the action message', () => {
    const board = makeBoard({
      requirements: [makeRequirement({ actions: ['cancel', 'verify', 'advance'] })],
    })
    const node = render(
      baseSeed({
        feed: readyFeed(board),
        selection: { kind: 'requirement', reqId: 'req-1', taskId: '', issueId: '' },
        action: { busy: '', message: '已完成' },
      }),
    )
    const menu = oneClass(node, 'flb-actions-menu')
    expect(textOf(menu)).toContain('wb.more')
    const buttons = oneType(node, ActionButtons)
    expect(buttons.props['skip']).toEqual(['retry-analysis', 'advance', 'requeue', 'verify'])
    expect(propText(buttons, 'busy')).toBe('')
    invoke(buttons, 'onAction', 'cancel')
    expect(stateOf('action')).toMatchObject({ busy: 'cancel' })
    expect(textOf(oneClass(node, 'flb-card-action-message'))).toBe('已完成')
    expect(propText(oneClass(node, 'flb-card-action-message'), 'role')).toBe('status')
  })

  it('skips the extra menu when every action belongs to the stage bar', () => {
    const node = render(
      baseSeed({
        feed: readyFeed(makeBoard({ requirements: [makeRequirement({ actions: ['verify'] })] })),
        selection: { kind: 'requirement', reqId: 'req-1', taskId: '', issueId: '' },
      }),
    )
    expect(byClass(node, 'flb-actions-menu')).toHaveLength(0)
    expect(byClass(node, 'flb-stage-next')).toHaveLength(1)
    expect(oneType(node, StageActions).props['actions']).toEqual(['verify'])
  })

  it('skips the stage bar when the requirement has no stage action', () => {
    const node = render(
      baseSeed({
        feed: readyFeed(makeBoard({ requirements: [makeRequirement({ actions: ['cancel'] })] })),
        selection: { kind: 'requirement', reqId: 'req-1', taskId: '', issueId: '' },
      }),
    )
    expect(byClass(node, 'flb-stage-next')).toHaveLength(0)
  })

  it('opens the requirement detail from the picker and resets the selection', () => {
    const node = render(
      baseSeed({
        feed: readyFeed(makeBoard({ requirements: [makeRequirement()] })),
        selection: { kind: 'requirement', reqId: 'req-1', taskId: 't1', issueId: 'i1' },
        selectedPoint: 'BP-9',
        tab: 'activity',
      }),
    )
    invoke(oneClass(node, 'flb-link-button'), 'onClick')
    expect(stateOf('selection')).toEqual({
      kind: 'requirement',
      reqId: 'req-1',
      taskId: '',
      issueId: '',
    })
    expect(stateOf('selectedPoint')).toBe('')
    expect(stateOf('tab')).toBe('overview')
    expect(stateOf('overlay')).toBe('detail')
  })

  it('reports search results without truncation and clears each filter', () => {
    const node = render(
      baseSeed({
        feed: readyFeed(makeBoard({ requirements: [makeRequirement()] })),
        query: 'abc',
        appliedQuery: 'abc',
      }),
    )
    expect(textOf(oneClass(node, 'flb-search-meta'))).toContain('search.results(query=abc,count=1')
    expect(textOf(oneClass(node, 'flb-search-meta'))).not.toContain('search.truncated')
    for (const key of ['active', 'attention', 'draft', 'all']) {
      invoke(buttonByText(oneClass(node, 'flb-toolbar'), `filter.requirement.${key}`), 'onClick')
      expect(stateOf('filter')).toBe(key)
    }
  })
})

describe('board body content', () => {
  it('shows the board error banner with a retry button', async () => {
    const board = makeBoard({ requirements: [makeRequirement()] })
    const calls = stubFetch({ board: () => board })
    const node = render(
      baseSeed({
        feed: { phase: 'error', board, error: '刷新失败' },
      }),
    )
    const banner = oneClass(node, 'flb-error')
    expect(propText(banner, 'role')).toBe('alert')
    expect(textOf(banner)).toContain('刷新失败')
    invoke(buttonByText(banner, 'page.retry'), 'onClick')
    await flushMicrotasks()
    expect(calls.map((call) => call.endpoint)).toEqual(['board'])
    expect(stateOf('feed')).toMatchObject({ phase: 'ready', board })
  })

  it('renders the ops, product and reliability panes with their callbacks', () => {
    const opsCalls = stubFetch({})
    const opsSeed = baseSeed({
      view: 'ops',
      ops: idleState({ phase: 'ready', data: { events: [{}] } }),
    })
    const opsNode = render(opsSeed)
    const opsPane = oneType(opsNode, OpsPane)
    expect(opsPane.props['data']).toMatchObject({ events: [{}] })
    expect(propText(opsPane, 'filter')).toBe('active')
    invoke(opsPane, 'onSelect', 'ev-2')
    expect(stateOf('opsSelectedId')).toBe('ev-2')
    invoke(opsPane, 'onFilter', 'all')
    expect(stateOf('opsFilter')).toBe('all')
    expect(opsCalls).toHaveLength(0)

    const productNode = render(
      baseSeed({
        view: 'product',
        product: idleState({ phase: 'ready', data: { entries: [] } }),
      }),
    )
    const productPane = oneType(productNode, ProductPane)
    expect(productPane.props['data']).toMatchObject({ entries: [] })
    const read = productPane.props['read']
    expect(typeof read).toBe('object')
    invoke(productPane, 'onRetry')
    invoke(productPane, 'onRebuildDone')
    expect(stateOf('productNonce')).toBe(2)

    const reliabilityNode = render(
      baseSeed({
        view: 'reliability',
        reliability: emptyReliability({
          phase: 'ready',
          data: { snapshot: null },
          checkedAt: '2026-12-01T11:00:00Z',
        }),
      }),
    )
    const reliabilityPane = oneType(reliabilityNode, ReliabilityPane)
    expect(reliabilityPane.props['data']).toMatchObject({ snapshot: null })
    expect(propText(reliabilityPane, 'checkedAt')).toBe('2026-12-01T11:00:00Z')
    invoke(reliabilityPane, 'onRetry')
    expect(stateOf('reliabilityNonce')).toBe(1)
    invoke(reliabilityPane, 'onOpenRequirement', 'req-9')
    expect(stateOf('view')).toBe('hierarchy')
    expect(stateOf('selection')).toMatchObject({ reqId: 'req-9' })
    expect(stateOf('overlay')).toBe('detail')
    expect(stateOf('query')).toBe('req-9')

    const windowButtons = byClass(reliabilityNode, 'flb-rel-window').at(0)
    if (!windowButtons) throw new Error('missing reliability window bar')
    for (const key of ['7d', '30d', '90d', 'all']) {
      invoke(buttonByText(windowButtons, `reliability.window.${key}`), 'onClick')
      expect(stateOf('windowKey')).toBe(key)
    }
  })

  it('offers the search-specific empty state and clears the query', () => {
    const node = render(
      baseSeed({
        feed: readyFeed(makeBoard({ requirements: [], query: 'abc' })),
        query: 'abc',
      }),
    )
    const empty = oneClass(node, 'flb-empty-large')
    expect(textOf(empty)).toContain('wb.noMatch')
    expect(textOf(empty)).toContain('search.noResults(query=abc)')
    invoke(buttonByText(empty, 'search.clear'), 'onClick')
    expect(stateOf('query')).toBe('')
  })

  it('never prints a null search term from an older board response', () => {
    const node = render(baseSeed({ feed: readyFeed(makeBoard({ query: null })) }))
    const empty = oneClass(node, 'flb-empty-large')
    expect(textOf(empty)).toContain('search.noResults(query=)')
    expect(textOf(empty)).not.toContain('null')
    invoke(buttonByText(empty, 'search.clear'), 'onClick')
    expect(stateOf('query')).toBe('')
  })

  it('offers the generic empty state when the board has no requirements', () => {
    const node = render(baseSeed({ feed: readyFeed(makeBoard({ requirements: [] })) }))
    const empty = oneClass(node, 'flb-empty-large')
    expect(textOf(empty)).toContain('page.empty')
    expect(textOf(empty)).toContain('overview.next.submit')
    expect(byClass(node, 'flb-stagecol')).toHaveLength(0)
  })

  it('clears the query and the filter from the no-visible-requirements state', () => {
    const node = render(
      baseSeed({
        feed: readyFeed(makeBoard({ requirements: [makeRequirement({ status: 'draft' })] })),
        filter: 'active',
      }),
    )
    const empty = oneClass(node, 'flb-empty-large')
    expect(textOf(empty)).toContain('wb.noMatch')
    invoke(buttonByText(empty, 'wb.clear'), 'onClick')
    expect(stateOf('query')).toBe('')
    expect(stateOf('filter')).toBe('all')
  })

  it('wires the queue pane rows, filters and callbacks', () => {
    const queue = queueData({
      items: [
        makeIssue({ issueId: 'i1', taskId: 't1', priority: 'blocked' }),
        makeIssue({ issueId: 'i2', severity: 'blocking', reqId: 'req-2' }),
      ],
      total: 5,
      nextOffset: 20,
    })
    const node = render(
      baseSeed({
        feed: readyFeed(makeBoard({ requirements: [makeRequirement()] })),
        mode: 'issues',
        priority: 'blocked',
        queue: idleState({ phase: 'ready', data: queue }),
      }),
    )
    const pane = oneType(node, QueuePane)
    const rows = pane.props['rows']
    expect(rows).toHaveLength(2)
    if (!Array.isArray(rows)) throw new Error('missing attention rows')
    expect(rows[0]).toMatchObject({ key: 'i1', taskId: 't1' })
    expect(propText(pane, 'total')).toBe('5')
    expect(propText(pane, 'hasMore')).toBe('true')
    expect(propText(pane, 'blockedOnly')).toBe('true')
    expect(propText(pane, 'phase')).toBe('ready')
    invoke(pane, 'onBlockedOnly', true)
    expect(stateOf('priority')).toBe('blocked')
    invoke(pane, 'onBlockedOnly', false)
    expect(stateOf('priority')).toBe('all')
    invoke(pane, 'onRefresh')
    expect(stateOf('queueNonce')).toBe(1)
    invoke(pane, 'onOpen', { key: '', reqId: 'req-elsewhere', taskId: 't1' })
    expect(stateOf('query')).toBe('')
    expect(stateOf('mode')).toBe('issues')
    invoke(pane, 'onOpen', rows[0])
    expect(stateOf('selection')).toEqual({
      kind: 'task',
      reqId: 'req-1',
      taskId: 't1',
      issueId: 'i1',
      version: 1,
      planVersion: 1,
    })
    expect(stateOf('overlay')).toBe('detail')
    invoke(pane, 'onOpen', rows[1])
    expect(stateOf('selection')).toEqual({
      kind: 'requirement',
      reqId: 'req-2',
      taskId: '',
      issueId: '',
    })
    invoke(pane, 'onOpen', { reqId: 42 })
    expect(stateOf('selection')).toMatchObject({ reqId: 'req-2' })
  })

  it('falls back to the attention count and hides load-more on the idle queue', () => {
    const node = render(
      baseSeed({
        feed: readyFeed(
          makeBoard({ requirements: [makeRequirement()], summary: { attention: 4 } }),
        ),
        mode: 'issues',
        queue: idleState(),
      }),
    )
    const pane = oneType(node, QueuePane)
    invoke(pane, 'onLoadMore')
    expect(pane.props['rows']).toEqual([])
    expect(propText(pane, 'total')).toBe('4')
    expect(propText(pane, 'hasMore')).toBe('false')
    expect(propText(pane, 'blockedOnly')).toBe('false')
    expect(propText(pane, 'error')).toBe('')

    const undefinedNext = render(
      baseSeed({
        feed: readyFeed(
          makeBoard({ requirements: [makeRequirement()], summary: { attention: 2 } }),
        ),
        mode: 'issues',
        queue: idleState({
          phase: 'ready',
          data: { items: [], offset: 0, limit: 20, total: 0, truncated: false },
        }),
      }),
    )
    const undefinedPane = oneType(undefinedNext, QueuePane)
    expect(propText(undefinedPane, 'total')).toBe('0')
    expect(propText(undefinedPane, 'hasMore')).toBe('false')
  })

  it('renders the stage board with matching tasks and issues', () => {
    const node = render(
      baseSeed({
        feed: readyFeed(
          makeBoard({
            requirements: [makeRequirement()],
            tasks: [makeTask(), makeTask({ taskId: 't2', reqId: 'req-2' })],
            issues: [makeIssue(), makeIssue({ issueId: 'i2', reqId: 'req-2' })],
          }),
        ),
        selection: { kind: 'requirement', reqId: 'req-1', taskId: '', issueId: '' },
        selectedPoint: 'BP-1',
        requirementDetail: emptyDetail({ phase: 'ready', reqId: 'req-1', data: {} }),
      }),
    )
    const pane = oneType(node, StageBoard)
    expect(pane.props['requirement']).toMatchObject({ reqId: 'req-1' })
    expect(pane.props['tasks']).toHaveLength(1)
    expect(pane.props['issues']).toHaveLength(1)
    expect(propText(pane, 'selectedPoint')).toBe('BP-1')
    invoke(pane, 'onSelectPoint', 'BP-2')
    expect(stateOf('selectedPoint')).toBe('BP-2')
    invokeArgs(pane, 'onOpenTask', 't1', 'overview')
    expect(stateOf('selection')).toMatchObject({ kind: 'task', taskId: 't1' })
    invoke(pane, 'onStageActivity', 'verification')
    expect(stateOf('activityStage')).toBe('verification')
    expect(stateOf('overlay')).toBe('activity')
    invoke(pane, 'onOpenQueue')
    expect(stateOf('mode')).toBe('issues')
  })
})

describe('requirement task navigation', () => {
  it('opens the issue linked to the selected plan when another requirement has the same task ID', async () => {
    const requirement = makeRequirement({ reqId: 'req-target', planVersion: 3 })
    const task = makeTask({ reqId: 'req-target', planVersion: 3, state: 'failed' })
    const issue = makeIssue({ reqId: 'req-target', taskId: 't1', title: '核对失败证据' })
    const board = makeBoard({
      requirements: [makeRequirement(), requirement],
      tasks: [makeTask(), makeTask({ reqId: 'req-target', planVersion: 2 }), task],
      issues: [makeIssue({ taskId: 't1' }), issue],
    })
    const calls = stubFetch({ board: () => board })
    const node = render(
      baseSeed({
        feed: readyFeed(board),
        auto: false,
        overlay: 'detail',
        tab: 'relations',
        selection: { kind: 'requirement', reqId: 'req-target', taskId: '', issueId: '' },
      }),
    )
    const relations = renderComponent(oneType(node, DetailPane))
    const taskRow = renderComponent(oneType(relations, TaskRow))
    invoke(buttonByText(taskRow, '⚠ 核对失败证据'), 'onClick')

    const selected = oneType(rerender(), DetailPane)
    expect(selected.props['selection']).toMatchObject({
      kind: 'issue',
      reqId: 'req-target',
      taskId: 't1',
      issueId: 'i1',
      planVersion: 3,
    })
    expect(selected.props['tab']).toBe('overview')
    expect(selected.props['issue']).toEqual(issue)
    expect(selected.props['task']).toEqual(task)
    runEffects()
    await flushMicrotasks()
    expect(calls.find((call) => call.endpoint === 'task')?.body).toMatchObject({
      reqId: 'req-target',
      taskId: 't1',
      planVersion: 3,
    })
  })

  it.each(['t1', '当前任务目标'])(
    'opens the owning requirement and its current plan from search for %s',
    async (query) => {
      vi.useFakeTimers()
      const firstRequirement = makeRequirement({ reqId: 'req-first' })
      const current = makeRequirement({ reqId: 'req-current', planVersion: 3 })
      const task = makeTask({ reqId: 'req-current', planVersion: 3, goal: '当前任务目标' })
      const initial = makeBoard({ requirements: [firstRequirement] })
      const matches = makeBoard({
        query,
        requirements: [firstRequirement, current],
        tasks: [
          makeTask({ reqId: 'req-first' }),
          makeTask({ reqId: 'req-current', planVersion: 2, goal: '旧计划任务' }),
          task,
        ],
      })
      const calls = stubFetch({
        board: (call) => (call.body['query'] === query ? matches : initial),
      })
      const workbench = render(baseSeed({ auto: false, feed: readyFeed(initial) }))
      invoke(firstSearchInput(workbench), 'onChange', domEvent({ value: query }))
      rerender()
      runEffects()
      await vi.advanceTimersByTimeAsync(300)
      rerender()
      runEffects()
      await flushMicrotasks()
      const result = rerender()
      const selector = first(result, (element) => element.type === 'select')
      if (!selector) throw new Error('missing requirement selector')
      invoke(selector, 'onChange', domEvent({ value: 'req-current' }))
      const stage = oneType(rerender(), StageBoard)
      expect(stage.props['tasks']).toEqual([task])
      invokeArgs(stage, 'onOpenTask', 't1', 'overview')
      const detail = oneType(rerender(), DetailPane)
      expect(detail.props['task']).toEqual(task)
      runEffects()
      expect(calls.find((call) => call.endpoint === 'task')?.body).toMatchObject({
        reqId: 'req-current',
        planVersion: 3,
        taskId: 't1',
      })
    },
  )

  it.each([
    { name: 'different task on the same issue', taskId: 'other', issueId: 'original' },
    { name: 'different issue on the same task', taskId: 't1', issueId: 'different' },
  ])(
    'rejects an off-page task from a $name even when the task ID is reused',
    async ({ taskId, issueId }) => {
      vi.useFakeTimers()
      const reqId = 'req-outside'
      const initial = makeBoard({ requirements: [makeRequirement()] })
      const issue = makeIssue({ issueId: 'original', reqId, taskId: 't1' })
      const current = makeBoard({
        requirements: [makeRequirement({ reqId, planVersion: 4 })],
        tasks: [makeTask({ reqId, planVersion: 4 })],
        issues: [makeIssue({ reqId, taskId, issueId })],
      })
      const calls = stubFetch({
        board: (call) => (call.body['query'] === reqId ? current : initial),
        task: () => ({ retry: { allowed: true } }),
      })
      const node = render(
        baseSeed({
          feed: readyFeed(initial),
          auto: false,
          mode: 'issues',
          queue: idleState({ phase: 'ready', data: queueData({ items: [issue] }) }),
        }),
      )
      const pane = oneType(node, QueuePane)
      const rows = pane.props['rows']
      if (!Array.isArray(rows)) throw new Error('missing attention rows')
      invoke(pane, 'onOpen', rows[0])
      rerender()
      runEffects()
      await vi.advanceTimersByTimeAsync(300)
      rerender()
      runEffects()
      await flushMicrotasks()
      rerender()
      runEffects()
      await flushMicrotasks()
      const detail = oneType(rerender(), DetailPane)
      expect(detail.props['task']).toBeNull()
      expect(detail.props['taskDetail']).toMatchObject({ data: null })
      expect(calls.some((call) => call.endpoint === 'task')).toBe(false)
    },
  )

  it('opens a later attention page task outside the current search and requirement page', async () => {
    vi.useFakeTimers()
    const initial = makeBoard({ query: 'previous search', requirements: [makeRequirement()] })
    const requirement = makeRequirement({ reqId: 'req-page-2', planVersion: 3 })
    const task = makeTask({ reqId: 'req-page-2', planVersion: 3 })
    const issue = makeIssue({ issueId: 'i2', reqId: 'req-page-2', taskId: 't1' })
    let result = makeBoard({ requirements: [requirement], tasks: [task], issues: [issue] })
    const calls = stubFetch({
      attention: (call) =>
        call.body['offset'] === 20
          ? queueData({ items: [issue], offset: 20, total: 21 })
          : queueData({ items: [makeIssue()], nextOffset: 20, total: 21 }),
      board: (call) => (call.body['query'] === requirement['reqId'] ? result : initial),
    })
    render(
      baseSeed({
        auto: false,
        query: 'previous search',
        appliedQuery: 'previous search',
        feed: readyFeed(initial),
        mode: 'issues',
      }),
    )
    runEffects()
    await flushMicrotasks()
    invoke(oneType(rerender(), QueuePane), 'onLoadMore')
    await flushMicrotasks()
    const pane = oneType(rerender(), QueuePane)
    expect(pane.props['rows']).toHaveLength(2)
    invoke(pane, 'onOpen', { key: 'i2', reqId: 'req-page-2', taskId: 't1' })
    const loading = oneType(rerender(), DetailPane)
    expect(loading.props['requirement']).toBeNull()
    runEffects()
    await vi.advanceTimersByTimeAsync(300)
    rerender()
    runEffects()
    await flushMicrotasks()
    const detail = oneType(rerender(), DetailPane)
    expect(detail.props['requirement']).toEqual(requirement)
    expect(detail.props['task']).toEqual(task)
    runEffects()
    expect(calls.find((call) => call.endpoint === 'task')?.body).toMatchObject({
      reqId: 'req-page-2',
      planVersion: 3,
      taskId: 't1',
    })

    result = makeBoard({
      requirements: [makeRequirement({ reqId: 'req-page-2', planVersion: 4 })],
      tasks: [makeTask({ reqId: 'req-page-2', planVersion: 4 })],
    })
    invoke(oneClass(rerender(), 'flb-refresh'), 'onClick')
    await flushMicrotasks()
    expect(oneType(rerender(), DetailPane).props['task']).toBeNull()
  })
})

describe('board overlays', () => {
  it('renders the detail dialog with a selected task and closes it', () => {
    const node = render(
      baseSeed({
        feed: readyFeed(makeBoard({ requirements: [makeRequirement()], tasks: [makeTask()] })),
        overlay: 'detail',
        selection: { kind: 'task', reqId: 'req-1', taskId: 't1', issueId: '' },
        tab: 'activity',
        action: { busy: 'plan', message: '执行中' },
        retry: { key: 'k', busy: true, message: '重试中' },
      }),
    )
    const overlay = oneClass(node, 'flb-overlay')
    expect(propText(overlay, 'role')).toBe('dialog')
    expect(propText(overlay, 'aria-modal')).toBe('true')
    expect(propText(overlay, 'aria-label')).toBe('overlay.detail')
    expect(textOf(oneClass(overlay, 'flb-overlay-kind'))).toBe('overlay.detail')
    const close = oneClass(overlay, 'flb-overlay-close')
    expect(textOf(close)).toBe('overlay.close')
    expect(propText(close, 'autoFocus')).toBe('true')

    const pane = oneType(node, DetailPane)
    expect(pane.props['selection']).toMatchObject({ kind: 'task', reqId: 'req-1' })
    expect(pane.props['task']).toMatchObject({ taskId: 't1' })
    expect(pane.props['issue']).toBeNull()
    expect(pane.props['tasks']).toHaveLength(1)
    expect(propText(pane, 'tab')).toBe('activity')
    expect(propText(pane, 'fullDetail')).toBe('true')
    expect(propText(pane, 'active')).toBe('true')
    expect(propText(pane, 'busy')).toBe('plan')
    expect(propText(pane, 'actionMessage')).toBe('执行中')
    expect(pane.props['retry']).toMatchObject({ key: 'k', busy: true })

    invoke(overlay, 'onClick', domEvent())
    expect(stateOf('overlay')).toBe('')
    invoke(close, 'onClick')
    expect(stateOf('overlay')).toBe('')
  })

  it('keeps the overlay when the click target is not the backdrop', () => {
    const node = render(baseSeed({ overlay: 'detail' }))
    invoke(oneClass(node, 'flb-overlay'), 'onClick', domEvent({ sameTarget: false }))
    expect(stateOf('overlay')).toBe('detail')
  })

  it('resolves the detail selection through an issue task and requirement fallbacks', () => {
    const issueNode = render(
      baseSeed({
        feed: readyFeed(
          makeBoard({
            requirements: [makeRequirement()],
            tasks: [makeTask()],
            issues: [makeIssue({ taskId: 't1' })],
          }),
        ),
        overlay: 'detail',
        selection: { kind: 'issue', reqId: 'req-1', taskId: '', issueId: 'i1' },
      }),
    )
    const issuePane = oneType(issueNode, DetailPane)
    expect(issuePane.props['selection']).toMatchObject({ kind: 'issue', reqId: 'req-1' })
    expect(issuePane.props['issue']).toMatchObject({ issueId: 'i1' })
    expect(issuePane.props['task']).toMatchObject({ taskId: 't1' })
    expect(issuePane.props['tasks']).toHaveLength(1)

    const bareIssue = render(
      baseSeed({
        feed: readyFeed(
          makeBoard({
            requirements: [makeRequirement()],
            issues: [makeIssue({ issueId: 'i2' })],
          }),
        ),
        overlay: 'detail',
        selection: { kind: 'issue', reqId: 'req-1', taskId: '', issueId: 'missing-issue' },
      }),
    )
    const barePane = oneType(bareIssue, DetailPane)
    expect(barePane.props['task']).toBeNull()
    expect(barePane.props['tasks']).toEqual([])

    const fallback = render(
      baseSeed({
        feed: readyFeed(makeBoard({ requirements: [makeRequirement()] })),
        overlay: 'detail',
        selection: { kind: 'requirement', reqId: '', taskId: '', issueId: '' },
      }),
    )
    const fallbackPane = oneType(fallback, DetailPane)
    expect(fallbackPane.props['selection']).toMatchObject({ kind: 'requirement', reqId: 'req-1' })
    expect(fallbackPane.props['requirement']).toMatchObject({ reqId: 'req-1' })

    const empty = render(
      baseSeed({
        feed: { phase: 'loading', board: null, error: '' },
        overlay: 'detail',
        selection: { kind: 'requirement', reqId: 'req-x', taskId: '', issueId: '' },
      }),
    )
    const emptyPane = oneType(empty, DetailPane)
    expect(emptyPane.props['selection']).toMatchObject({ reqId: 'req-x' })
    expect(emptyPane.props['requirement']).toBeNull()
    expect(emptyPane.props['tasks']).toEqual([])
  })

  it('does not resolve an unowned task against the first requirement', () => {
    const node = render(
      baseSeed({
        feed: readyFeed(makeBoard({ requirements: [makeRequirement()], tasks: [makeTask()] })),
        overlay: 'detail',
        selection: { kind: 'task', reqId: '', taskId: 't1', issueId: '' },
      }),
    )
    const detail = oneType(node, DetailPane)
    expect(detail.props['task']).toBeNull()
    expect(detail.props['requirement']).toBeNull()
  })

  it('labels the activity overlay from the recorded stage', () => {
    const product = render(baseSeed({ overlay: 'activity', activityStage: 'product' }))
    expect(textOf(oneClass(product, 'flb-overlay-kind'))).toBe('stage.activity.product')
    expect(propText(oneType(product, StageActivity), 'stage')).toBe('product')

    const verification = render(baseSeed({ overlay: 'activity', activityStage: 'verification' }))
    expect(textOf(oneClass(verification, 'flb-overlay-kind'))).toBe('stage.activity.verification')
    expect(propText(oneType(verification, StageActivity), 'stage')).toBe('verification')

    const other = render(baseSeed({ overlay: 'activity', activityStage: 'development' }))
    expect(textOf(oneClass(other, 'flb-overlay-kind'))).toBe('stage.activity.verification')
    expect(propText(oneType(other, StageActivity), 'stage')).toBe('development')

    invoke(oneClass(other, 'flb-overlay-close'), 'onClick')
    expect(stateOf('overlay')).toBe('')
  })

  class FakeFocusable {
    readonly focus = vi.fn()
  }

  it('restores focus to the opener after the overlay closes', () => {
    const element = new FakeFocusable()
    vi.stubGlobal('HTMLElement', FakeFocusable)
    const requestAnimationFrame = vi.fn((callback: () => void) => {
      callback()
      return 1
    })
    vi.stubGlobal('requestAnimationFrame', requestAnimationFrame)
    vi.stubGlobal('document', {
      activeElement: element,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })

    const node = render(
      baseSeed({
        feed: readyFeed(makeBoard({ requirements: [makeRequirement()] })),
        selection: { kind: 'requirement', reqId: 'req-1', taskId: '', issueId: '' },
      }),
    )
    invoke(oneClass(node, 'flb-link-button'), 'onClick')
    expect(stateOf('overlay')).toBe('detail')
    const reopened = rerender()
    invoke(oneClass(reopened, 'flb-overlay-close'), 'onClick')
    expect(stateOf('overlay')).toBe('')
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1)
    expect(element.focus).toHaveBeenCalledTimes(1)
  })

  it.each(['Escape', 'backdrop'])('restores focus after closing via %s', (method) => {
    const element = new FakeFocusable()
    const keydown = vi.fn()
    vi.stubGlobal('HTMLElement', FakeFocusable)
    vi.stubGlobal('requestAnimationFrame', (callback: () => void) => callback())
    vi.stubGlobal('document', {
      activeElement: element,
      addEventListener: keydown,
      removeEventListener: vi.fn(),
    })
    stubFetch({})
    const node = render(
      baseSeed({ feed: readyFeed(makeBoard({ requirements: [makeRequirement()] })) }),
    )
    invoke(oneClass(node, 'flb-link-button'), 'onClick')
    const overlay = oneClass(rerender(), 'flb-overlay')
    runEffects()
    if (method === 'Escape') {
      const listener: unknown = keydown.mock.calls[0]?.[1]
      if (!isHandler(listener)) throw new Error('missing keydown listener')
      listener({ key: 'Escape' })
    } else invoke(overlay, 'onClick', domEvent())
    expect(stateOf('overlay')).toBe('')
    expect(element.focus).toHaveBeenCalledTimes(1)
  })

  it('skips focus capture without a document and restores nothing for a plain element', () => {
    const plain = render(
      baseSeed({
        feed: readyFeed(makeBoard({ requirements: [makeRequirement()] })),
        selection: { kind: 'requirement', reqId: 'req-1', taskId: '', issueId: '' },
      }),
    )
    invoke(oneClass(plain, 'flb-link-button'), 'onClick')
    expect(stateOf('overlay')).toBe('detail')

    class PlainElement {
      readonly focus = vi.fn()
    }
    vi.stubGlobal('HTMLElement', PlainElement)
    vi.stubGlobal('document', {
      activeElement: { value: 'x' },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
    const notFocusable = render(
      baseSeed({
        feed: readyFeed(makeBoard({ requirements: [makeRequirement()] })),
        selection: { kind: 'requirement', reqId: 'req-1', taskId: '', issueId: '' },
      }),
    )
    invoke(oneClass(notFocusable, 'flb-link-button'), 'onClick')
    const reopened = rerender()
    invoke(oneClass(reopened, 'flb-overlay-close'), 'onClick')
    expect(stateOf('overlay')).toBe('')
  })

  it('skips focus restore for a stored node without a focus method', () => {
    const node = render(baseSeed({ overlay: 'detail' }))
    const focusRef = refOf(14)
    if (!focusRef) throw new Error('missing focus ref')
    focusRef.current = { value: 'plain' }
    invoke(oneClass(node, 'flb-overlay-close'), 'onClick')
    expect(stateOf('overlay')).toBe('')
  })

  it('closes the overlay on Escape and removes the key listener again', () => {
    const listeners: Array<{ type: string; handler: unknown }> = []
    const removeEventListener = vi.fn((type: string, handler: unknown) => {
      const index = listeners.findIndex((entry) => entry.type === type && entry.handler === handler)
      if (index >= 0) listeners.splice(index, 1)
    })
    vi.stubGlobal('document', {
      addEventListener: (type: string, handler: unknown) => {
        listeners.push({ type, handler })
      },
      removeEventListener,
    })
    const node = render(baseSeed({ overlay: 'detail' }))
    expect(node).toBeDefined()
    runEffects()
    const keydown = listeners.find((entry) => entry.type === 'keydown')
    if (!keydown) throw new Error('missing keydown listener')
    if (!isHandler(keydown.handler)) throw new Error('missing keydown handler')
    keydown.handler({ key: 'Enter' })
    expect(stateOf('overlay')).toBe('detail')
    keydown.handler({ key: 'Escape' })
    expect(stateOf('overlay')).toBe('')
    clearEffectCleanups()
    expect(removeEventListener).toHaveBeenCalled()
  })

  it('registers no key listener while the overlay is closed', () => {
    const addEventListener = vi.fn()
    vi.stubGlobal('document', { addEventListener, removeEventListener: vi.fn() })
    render(baseSeed({ overlay: '' }))
    runEffects()
    expect(addEventListener).not.toHaveBeenCalled()
  })
})

describe('architecture assessment dispatch', () => {
  it('refreshes the selected commit only after the matching evaluation succeeds', async () => {
    const assessment = Promise.withResolvers<Record<string, unknown>>()
    const calls = stubFetch({ 'architecture-evaluate': () => assessment.promise })
    const node = render(baseSeed({ view: 'reliability' }))
    const commit = 'a'.repeat(40)
    const run = invokeArgs(oneType(node, ReliabilityPane), 'onEvaluate', commit, 'ticket-1')
    expect(calls).toHaveLength(1)
    expect(calls[0]?.body).toMatchObject({
      endpoint: 'architecture-evaluate',
      sessionId: SESSION,
      commit,
      ticket: 'ticket-1',
    })
    expect(stateOf('reliabilityNonce')).toBe(0)
    assessment.resolve({ ok: true })
    await run
    expect(stateOf('reliabilityNonce')).toBe(1)
  })

  it('leaves the current report in place after an evaluation error', async () => {
    stubFetch({ 'architecture-evaluate': () => Promise.reject(new Error('assessment failed')) })
    const node = render(baseSeed({ view: 'reliability' }))
    await expect(
      invokeArgs(oneType(node, ReliabilityPane), 'onEvaluate', 'b'.repeat(40)),
    ).rejects.toThrow('assessment failed')
    expect(stateOf('reliabilityNonce')).toBe(0)
  })

  it('keeps the overlay functional in a document-free host', () => {
    stubFetch({})
    const node = render(baseSeed({ overlay: 'detail', auto: false }))
    runEffects()
    expect(stateOf('overlay')).toBe('detail')
    clearEffectCleanups()
    invoke(oneClass(node, 'flb-overlay-close'), 'onClick')
    expect(stateOf('overlay')).toBe('')
  })
})

describe('requirement evidence navigation', () => {
  const task = (taskId: string): TaskView => ({
    taskId,
    reqId: 'req-001',
    planVersion: 1,
    state: 'delivered',
    goal: 'task',
    dependsOn: [],
    files: [],
  })

  it('opens the artifact task tests from the requirement evidence', () => {
    const onOpenTask = vi.fn()
    const node = RequirementTests({
      t: translate,
      onOpenTask,
      reqDetail: {
        phase: 'ready',
        reqId: 'req-001',
        data: {
          artifacts: [
            {
              taskId: 'task-1',
              candidateSha256: 'cand-sha',
              recordedAt: '2026-11-30T08:00:00.000Z',
            },
          ],
        },
        error: '',
      },
    })
    invoke(buttonByText(node, 'task-1'), 'onClick')
    expect(onOpenTask).toHaveBeenCalledWith('req-001', 'task-1', 'tests')
  })

  it('keeps task links read-only without requirement identity or a matching current task', () => {
    const onOpenTask = vi.fn()
    const missingIdentity = RequirementTests({
      t: translate,
      onOpenTask,
      tasks: [task('task-1')],
      reqDetail: {
        phase: 'ready',
        reqId: '',
        data: {
          artifacts: [
            {
              taskId: 'task-1',
              candidateSha256: 'cand-sha',
              recordedAt: '2026-11-30T08:00:00.000Z',
            },
          ],
        },
        error: '',
      },
    })
    expect(
      first(missingIdentity, (node) => node.type === 'button' && textOf(node) === 'task-1'),
    ).toBeUndefined()
    expect(textOf(missingIdentity)).toContain('task-1')

    const unmatched = RequirementTests({
      t: translate,
      onOpenTask,
      tasks: [task('current-task')],
      reqDetail: {
        phase: 'ready',
        reqId: 'req-001',
        data: {
          artifacts: [
            {
              taskId: 'history-task',
              candidateSha256: 'old-sha',
              recordedAt: '2026-11-30T08:00:00.000Z',
            },
          ],
        },
        error: '',
      },
    })
    expect(
      first(unmatched, (node) => node.type === 'button' && textOf(node) === 'history-task'),
    ).toBeUndefined()
    expect(textOf(unmatched)).toContain('history-task')
    expect(onOpenTask).not.toHaveBeenCalled()
  })

  it('uses the loaded requirement identity when the detail wrapper has none', () => {
    const onOpenTask = vi.fn()
    const node = RequirementTests({
      t: translate,
      onOpenTask,
      tasks: [task('task-1')],
      reqDetail: {
        phase: 'ready',
        reqId: '',
        data: {
          reqId: 'req-001',
          artifacts: [
            {
              taskId: 'task-1',
              candidateSha256: 'cand-sha',
              recordedAt: '2026-11-30T08:00:00.000Z',
            },
          ],
        },
        error: '',
      },
    })
    invoke(buttonByText(node, 'task-1'), 'onClick')
    expect(onOpenTask).toHaveBeenCalledWith('req-001', 'task-1', 'tests')
  })
})

it('opens an issue without a task id without inventing a task binding', () => {
  const node = render(
    baseSeed({
      feed: readyFeed(
        makeBoard({
          requirements: [makeRequirement()],
          issues: [makeIssue({ issueId: 'i2' })],
        }),
      ),
      overlay: 'detail',
      selection: { kind: 'requirement', reqId: 'req-1', taskId: '', issueId: '' },
    }),
  )
  const pane = oneType(node, DetailPane)
  invoke(pane, 'onOpenIssue', makeIssue({ issueId: 'i2' }))
  expect(stateOf('selection')).toMatchObject({
    kind: 'issue',
    reqId: 'req-1',
    taskId: '',
    issueId: 'i2',
  })
})

it('polls the queue only when no page append is in flight', async () => {
  vi.useFakeTimers()
  const board = makeBoard({
    requirements: [makeRequirement()],
    issues: [makeIssue()],
  })
  const calls = stubFetch({
    board: () => board,
    attention: () => queueData({ items: [makeIssue()], nextOffset: 20, total: 21 }),
  })
  render(baseSeed({ auto: true, mode: 'issues' }))
  runEffects()
  await flushMicrotasks()
  await vi.advanceTimersByTimeAsync(15000)
  const polled = calls.filter((call) => call.endpoint === 'attention').length
  expect(polled).toBeGreaterThanOrEqual(2)

  const paging = stubFetch({ board: () => board })
  invoke(oneType(rerender(), QueuePane), 'onLoadMore')
  await flushMicrotasks()
  const pending = paging.filter((call) => call.endpoint === 'attention').length
  expect(pending).toBe(1)
  await vi.advanceTimersByTimeAsync(15000)
  expect(paging.filter((call) => call.endpoint === 'attention').length).toBe(pending)
})
