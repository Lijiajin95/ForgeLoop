import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import type { ElementType } from 'react'

import { BoardView } from '../src/client/parts/part-apply-05'
import { setT } from '../src/client/parts/part-apply-01'
import { AllTasksPane, DetailPane, QueuePane } from '../src/client/parts/part-apply-01'
import { ProductPane } from '../src/client/parts/part-apply-02'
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

type EffectCallback = () => (() => void) | void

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
  queueFrom: 9,
  selection: 10,
  tab: 11,
  selectedPoint: 12,
  overlay: 13,
  activityStage: 14,
  detailNonce: 16,
  taskNonce: 17,
  queueNonce: 18,
  opsNonce: 19,
  reliabilityNonce: 20,
  productNonce: 21,
  priority: 22,
  queue: 23,
  requirementDetail: 24,
  taskDetail: 26,
  ops: 28,
  opsSelectedId: 29,
  opsDetail: 30,
  opsFilter: 31,
  opsBusy: 32,
  opsReadAt: 33,
  windowKey: 34,
  reliability: 35,
  product: 37,
  productReadAt: 38,
  action: 39,
  retry: 40,
}

const SLOT_COUNT = 41

type SlotSeed = Record<string, unknown>

function isUpdater(value: unknown): value is (current: unknown) => unknown {
  return typeof value === 'function'
}

function isRefObject(value: unknown): value is { current: unknown } {
  return typeof value === 'object' && value !== null && 'current' in value
}

function slotAt(index: number): HookSlot {
  const slot = hookSlots[index]
  if (!slot) {
    hookSlots[index] = { value: undefined, seeded: false }
    return hookSlots[index]
  }
  return slot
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
    const index = HOOK[name]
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
    if (typeof cleanup === 'function') effectCleanups.push(cleanup)
  }
}

function unmount(): void {
  clearEffectCleanups()
  pendingEffects = []
  hookSlots = []
  hookCursor = 0
}

function stateOf(name: string): unknown {
  const index = HOOK[name]
  if (index === undefined) throw new Error(`unknown hook state: ${name}`)
  return hookSlots[index]?.value
}

function setStateOf(name: string, value: unknown): void {
  const index = HOOK[name]
  if (index === undefined) throw new Error(`unknown hook state: ${name}`)
  const slot = slotAt(index)
  slot.value = value
  slot.seeded = true
}

function refOf(index: number): { current: unknown } | undefined {
  const value = hookSlots[index]?.value
  return isRefObject(value) ? value : undefined
}

function abortRef(index: number): void {
  const current = refOf(index)?.current
  if (typeof current !== 'object' || current === null) return
  if (!('abort' in current)) return
  const abort = current['abort']
  if (typeof abort === 'function') abort.call(current)
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 20; index += 1) await Promise.resolve()
}

function render(seed: SlotSeed = {}): unknown {
  beginMount(seed)
  const node = BoardView({ sessionId: SESSION })
  expect(hookCursor).toBe(SLOT_COUNT)
  return node
}

function rerender(): unknown {
  beginRender()
  const node = BoardView({ sessionId: SESSION })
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
  const found = byClass(root, name)[0]
  if (!found) throw new Error(`missing .${name}`)
  return found
}

function byType(root: unknown, type: ElementType): ElementNode[] {
  return findAll(root, (node) => node.type === type)
}

function oneType(root: unknown, type: ElementType): ElementNode {
  const found = byType(root, type)[0]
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
  const target = { value: seed.value ?? '', checked: seed.checked ?? false }
  const currentTarget = seed.sameTarget === false ? { value: 'other' } : target
  return { target, currentTarget, key: seed.key }
}

function invoke(element: ElementNode, name: string, event: unknown = domEvent()): unknown {
  return handlerOf(element, name)(event)
}

function invokeArgs(element: ElementNode, name: string, ...args: unknown[]): unknown {
  return handlerOf(element, name)(...args)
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

function stubFetch(handlers: Record<string, FetchHandler> = {}): EndpointCall[] {
  const calls: EndpointCall[] = []
  vi.stubGlobal('fetch', (_input: unknown, init?: unknown) => {
    const call = parseCall(init)
    calls.push(call)
    const handler = handlers[call.endpoint]
    if (!handler) return new Promise<unknown>(() => undefined)
    return Promise.resolve(handler(call)).then(envelope)
  })
  return calls
}

function pendingPromise<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
} {
  let resolve: (value: T) => void = () => undefined
  let reject: (error: unknown) => void = () => undefined
  const promise = new Promise<T>((innerResolve, innerReject) => {
    resolve = innerResolve
    reject = innerReject
  })
  return { promise, resolve, reject }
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
    expect(tabs).toHaveLength(4)
    expect(tabs.map((item) => propText(item, 'aria-selected'))).toEqual([
      'true',
      'false',
      'false',
      'false',
    ])
    for (const tab of tabs) invoke(tab, 'onClick')
    expect(stateOf('view')).toBe('ops')
    expect(stateOf('overlay')).toBe('')

    expect(textOf(oneClass(node, 'flb-queue-link'))).toBe('wb.queue(count=0) ›')
    invoke(oneClass(node, 'flb-queue-link'), 'onClick')
    expect(stateOf('queueFrom')).toBe('requirement')
    expect(stateOf('mode')).toBe('issues')

    expect(byClass(node, 'flb-filter').map((item) => textOf(item))).toEqual([
      'filter.requirement.all',
      'filter.requirement.active',
      'filter.requirement.attention',
      'filter.requirement.draft',
    ])
    expect(textOf(oneClass(node, 'flb-search'))).toContain('⌕')
    expect(propText(firstSearchInput(node), 'title')).toBe('overview.searchScope(limit=100)')
    expect(matchingClassTexts(node, 'flb-empty')).toContain('wb.loading')
    expect(textOf(oneClass(node, 'flb-footer'))).toContain('overview.boundarySource')
    expect(byClass(node, 'flb-overlay')).toHaveLength(0)
    expect(byClass(node, 'flb-stagebar')).toHaveLength(0)
    expect(byClass(node, 'flb-point')).toHaveLength(0)
  })

  it('renders a loaded board with requirement selection, search meta and stage actions', () => {
    const board = makeBoard({
      requirements: [
        makeRequirement({
          actions: ['plan', 'cancel'],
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

    expect(textOf(oneClass(node, 'flb-sub'))).toBe('page.project(project=工作区标题)')
    expect(textOf(oneClass(node, 'flb-readat'))).toBe(
      'page.readAt(time=' + new Date('2026-12-01T08:00:00Z').toLocaleString() + ')',
    )
    expect(textOf(oneClass(node, 'flb-queue-link'))).toBe('wb.queue(count=3) ›')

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
    expect(textOf(oneClass(node, 'flb-focus'))).toBe('focus.plan')
    expect(byClass(node, 'flb-actions-menu')).toHaveLength(1)
    expect(textOf(oneClass(node, 'flb-actions-menu'))).toContain('wb.more')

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

    expect(matchingToolbarPressed(node)).toEqual([true, false, false, false])
    invoke(buttonByText(oneClass(node, 'flb-toolbar'), 'filter.requirement.draft'), 'onClick')
    expect(stateOf('filter')).toBe('draft')

    const stageActions = oneType(node, StageActions)
    expect(propText(stageActions, 'stage')).toBe('all')
    expect(propText(stageActions, 'busy')).toBe('')
    invoke(stageActions, 'onToggle')
    invoke(stageActions, 'onAction', 'plan')
    expect(stateOf('action')).toMatchObject({ busy: 'plan' })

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
    expect(stateOf('queueFrom')).toBe('requirement')

    expect(textOf(oneClass(node, 'flb-footer'))).toContain('overview.boundarySource')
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
    expect(byClass(node, 'flb-modebar')).toHaveLength(0)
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
    const tabs = byClass(node, 'flb-tab')
    const reliabilityTab = tabs[2]
    const opsTab = tabs[3]
    if (!reliabilityTab || !opsTab) throw new Error('missing board tabs')
    invoke(reliabilityTab, 'onClick')
    expect(stateOf('view')).toBe('reliability')
    expect(stateOf('overlay')).toBe('')
    invoke(opsTab, 'onClick')
    expect(stateOf('view')).toBe('ops')
  })
})

function matchingToolbarPressed(node: unknown): boolean[] {
  return byClass(node, 'flb-filter').map((item) => item.props['aria-pressed'] === true)
}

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

  it('switches the hierarchy mode and records where the queue was opened from', () => {
    const node = render(baseSeed({ mode: 'requirement' }))
    const switches = byClass(node, 'flb-switch-btn')
    expect(switches.map((item) => propText(item, 'aria-pressed'))).toEqual(['true', 'false'])
    invoke(buttonByText(node, 'wb.mode.tasks'), 'onClick')
    expect(stateOf('mode')).toBe('tasks')
    invoke(buttonByText(node, 'wb.mode.requirement'), 'onClick')
    expect(stateOf('mode')).toBe('requirement')

    invoke(oneClass(node, 'flb-queue-link'), 'onClick')
    expect(stateOf('queueFrom')).toBe('requirement')
    expect(stateOf('mode')).toBe('issues')

    const tasksMode = render(baseSeed({ mode: 'tasks' }))
    invoke(oneClass(tasksMode, 'flb-queue-link'), 'onClick')
    expect(stateOf('queueFrom')).toBe('tasks')
    expect(stateOf('mode')).toBe('issues')
  })

  it('renders an empty picker and no gate, focus or stage bar without a visible requirement', () => {
    const node = render(baseSeed({ feed: readyFeed(makeBoard({ requirements: [] })) }))
    const select = first(node, (element) => element.type === 'select')
    if (!select) throw new Error('missing requirement select')
    expect(propText(select, 'value')).toBe('')
    expect(textOf(oneClass(node, 'flb-reqpick'))).toContain('selector.count(count=0)')
    expect(byClass(node, 'flb-focus')).toHaveLength(0)
    expect(byClass(node, 'flb-actions-menu')).toHaveLength(0)
    expect(byType(node, Chip)).toHaveLength(0)
    expect(byClass(node, 'flb-link-button')).toHaveLength(0)
    expect(byClass(node, 'flb-stagebar')).toHaveLength(0)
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
      requirements: [makeRequirement({ actions: ['cancel', 'deploy', 'plan'] })],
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
    expect(buttons.props['skip']).toEqual([
      'plan',
      'retry-analysis',
      'approve',
      'advance',
      'requeue',
      'verify',
    ])
    expect(propText(buttons, 'busy')).toBe('')
    invoke(buttons, 'onAction', 'cancel')
    expect(stateOf('action')).toMatchObject({ busy: 'cancel' })
    expect(textOf(oneClass(node, 'flb-card-action-message'))).toBe('已完成')
    expect(propText(oneClass(node, 'flb-card-action-message'), 'role')).toBe('status')
  })

  it('skips the extra menu when every action belongs to the stage bar', () => {
    const node = render(
      baseSeed({
        feed: readyFeed(makeBoard({ requirements: [makeRequirement({ actions: ['plan'] })] })),
        selection: { kind: 'requirement', reqId: 'req-1', taskId: '', issueId: '' },
      }),
    )
    expect(byClass(node, 'flb-actions-menu')).toHaveLength(0)
    expect(byClass(node, 'flb-stagebar')).toHaveLength(1)
    expect(oneType(node, StageActions).props['actions']).toEqual(['plan'])
  })

  it('skips the stage bar when the requirement has no stage action', () => {
    const node = render(
      baseSeed({
        feed: readyFeed(makeBoard({ requirements: [makeRequirement({ actions: ['cancel'] })] })),
        selection: { kind: 'requirement', reqId: 'req-1', taskId: '', issueId: '' },
      }),
    )
    expect(byClass(node, 'flb-stagebar')).toHaveLength(0)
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
    expect(stateOf('overlay')).toBe('')

    const windowButtons = byClass(reliabilityNode, 'flb-rel-window')[0]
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
        makeIssue({ issueId: 'i2', severity: 'blocking' }),
      ],
      total: 5,
      nextOffset: 20,
    })
    const node = render(
      baseSeed({
        feed: readyFeed(makeBoard({ requirements: [makeRequirement()] })),
        mode: 'issues',
        queueFrom: 'tasks',
        priority: 'blocked',
        queue: idleState({ phase: 'ready', data: queue }),
      }),
    )
    const pane = oneType(node, QueuePane)
    expect(pane.props['rows']).toHaveLength(2)
    expect(propText(pane, 'total')).toBe('5')
    expect(propText(pane, 'hasMore')).toBe('true')
    expect(propText(pane, 'blockedOnly')).toBe('true')
    expect(propText(pane, 'phase')).toBe('ready')
    expect(propText(pane, 'from')).toBe('tasks')
    invoke(pane, 'onBlockedOnly', true)
    expect(stateOf('priority')).toBe('blocked')
    invoke(pane, 'onBlockedOnly', false)
    expect(stateOf('priority')).toBe('all')
    invoke(pane, 'onRefresh')
    expect(stateOf('queueNonce')).toBe(1)
    invoke(pane, 'onBack')
    expect(stateOf('mode')).toBe('tasks')
    invoke(pane, 'onOpen', { reqId: 'req-1', taskId: 't1' })
    expect(stateOf('selection')).toEqual({
      kind: 'task',
      reqId: 'req-1',
      taskId: 't1',
      issueId: '',
    })
    expect(stateOf('overlay')).toBe('detail')
    invoke(pane, 'onOpen', { reqId: 'req-2' })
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
    expect(pane.props['rows']).toEqual([])
    expect(propText(pane, 'total')).toBe('4')
    expect(propText(pane, 'hasMore')).toBe('false')
    expect(propText(pane, 'blockedOnly')).toBe('false')
    expect(propText(pane, 'from')).toBe('requirement')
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

  it('renders the all-tasks pane and forwards its navigation', () => {
    const issue = makeIssue({ issueId: 'i1', reqId: 'req-1', taskId: 't1' })
    const node = render(
      baseSeed({
        feed: readyFeed(
          makeBoard({
            requirements: [makeRequirement(), makeRequirement({ reqId: 'req-2' })],
            tasks: [makeTask(), makeTask({ taskId: 't2', reqId: 'req-2' })],
            issues: [issue],
          }),
        ),
        mode: 'tasks',
        selection: { kind: 'task', reqId: 'req-1', taskId: 't2', issueId: '' },
      }),
    )
    const pane = oneType(node, AllTasksPane)
    expect(pane.props['requirements']).toHaveLength(2)
    expect(pane.props['tasks']).toHaveLength(2)
    expect(pane.props['issues']).toHaveLength(1)
    expect(propText(pane, 'selectedTaskId')).toBe('t2')
    invoke(pane, 'onOpenRequirement', 'req-2')
    expect(stateOf('selection')).toMatchObject({ reqId: 'req-2', taskId: '' })
    invokeArgs(pane, 'onOpenTask', 'req-1', 't1', 'activity')
    expect(stateOf('selection')).toMatchObject({ kind: 'task', reqId: 'req-1', taskId: 't1' })
    expect(stateOf('tab')).toBe('activity')
    invoke(pane, 'onOpenIssue', issue)
    expect(stateOf('selection')).toEqual({
      kind: 'issue',
      reqId: 'req-1',
      taskId: 't1',
      issueId: 'i1',
    })

    const withoutTask = render(
      baseSeed({
        feed: readyFeed(
          makeBoard({
            requirements: [makeRequirement()],
            issues: [makeIssue({ issueId: 'i2' })],
          }),
        ),
        mode: 'tasks',
      }),
    )
    const issuePane = oneType(withoutTask, AllTasksPane)
    invoke(issuePane, 'onOpenIssue', makeIssue({ issueId: 'i2' }))
    expect(stateOf('selection')).toMatchObject({ kind: 'issue', taskId: '' })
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
    expect(stateOf('queueFrom')).toBe('requirement')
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
        selection: { kind: 'issue', reqId: 'req-1', taskId: '', issueId: 'i2' },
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
    const focusRef = refOf(15)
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

function recordOf(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {}
}

describe('board feed', () => {
  it('loads the board on mount and records the generation stamp', async () => {
    const board = makeBoard({ requirements: [makeRequirement()] })
    const calls = stubFetch({ board: () => board })
    render(baseSeed({ feed: { phase: 'loading', board: null, error: '' } }))
    runEffects()
    expect(stateOf('feed')).toMatchObject({ phase: 'loading' })
    await flushMicrotasks()
    expect(stateOf('feed')).toEqual({ phase: 'ready', board, error: '' })
    expect(stateOf('feedReadAt')).toBe('2026-12-01T08:00:00Z')
    expect(calls[0]?.endpoint).toBe('board')
  })

  it('keeps the previous board while refreshing and falls back to a fresh timestamp', async () => {
    const previous = makeBoard({ requirements: [makeRequirement()] })
    const next = makeBoard({ generatedAt: '', requirements: [makeRequirement({ reqId: 'req-2' })] })
    const calls = stubFetch({ board: () => next })
    render(baseSeed({ feed: readyFeed(previous) }))
    runEffects()
    expect(stateOf('feed')).toMatchObject({ phase: 'refreshing', board: previous })
    await flushMicrotasks()
    expect(stateOf('feed')).toMatchObject({ phase: 'ready', board: next })
    expect(typeof stateOf('feedReadAt')).toBe('string')
    expect(String(stateOf('feedReadAt')).length).toBeGreaterThan(0)
    expect(calls.map((call) => call.endpoint)).toEqual(['board'])
  })

  it('reports a failed board load while keeping the last board', async () => {
    const previous = makeBoard({ requirements: [makeRequirement()] })
    stubFetch({ board: () => Promise.reject(new Error('网络失败')) })
    render(baseSeed({ feed: readyFeed(previous) }))
    runEffects()
    await flushMicrotasks()
    expect(stateOf('feed')).toEqual({
      phase: 'error',
      board: previous,
      error: '网络失败',
    })
  })

  it('ignores a resolved or rejected board load after it was aborted', async () => {
    const pending = pendingPromise<Record<string, unknown>>()
    stubFetch({ board: () => pending.promise })
    render(baseSeed({ feed: { phase: 'loading', board: null, error: '' } }))
    runEffects()
    abortRef(5)
    pending.resolve(makeBoard())
    await flushMicrotasks()
    expect(stateOf('feed')).toMatchObject({ phase: 'loading', board: null })

    const rejected = pendingPromise<Record<string, unknown>>()
    stubFetch({ board: () => rejected.promise })
    render(baseSeed({ feed: { phase: 'loading', board: null, error: '' } }))
    runEffects()
    abortRef(5)
    rejected.reject(new Error('已取消'))
    await flushMicrotasks()
    expect(stateOf('feed')).toEqual({ phase: 'loading', board: null, error: '' })
  })

  it('polls the board while auto refresh is enabled and clears the interval', async () => {
    vi.useFakeTimers()
    const calls = stubFetch({ board: () => makeBoard() })
    render(baseSeed({ auto: true }))
    runEffects()
    expect(vi.getTimerCount()).toBeGreaterThanOrEqual(2)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(calls.filter((call) => call.endpoint === 'board').length).toBeGreaterThanOrEqual(2)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('skips the poll interval when auto refresh is disabled', () => {
    vi.useFakeTimers()
    render(baseSeed({ auto: false }))
    runEffects()
    expect(vi.getTimerCount()).toBe(1)
    clearEffectCleanups()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('debounces the typed query before requesting the board', async () => {
    vi.useFakeTimers()
    const calls = stubFetch({ board: () => makeBoard() })
    render(baseSeed({ auto: false, query: '  运维  ' }))
    runEffects()
    expect(stateOf('appliedQuery')).toBe('')
    await vi.advanceTimersByTimeAsync(300)
    expect(stateOf('appliedQuery')).toBe('运维')
    expect(calls.map((call) => call.endpoint)).toEqual(['board'])
  })
})

describe('requirement detail feed', () => {
  it('loads the active requirement detail on mount', async () => {
    const board = makeBoard({ requirements: [makeRequirement()] })
    const detail = { status: 'draft', planReview: { verdict: 'pass' } }
    const calls = stubFetch({ board: () => board, detail: () => ({ data: detail }) })
    render(
      baseSeed({
        feed: readyFeed(board),
        selection: { kind: 'requirement', reqId: 'req-1', taskId: '', issueId: '' },
      }),
    )
    runEffects()
    expect(stateOf('requirementDetail')).toMatchObject({ phase: 'loading', reqId: 'req-1' })
    await flushMicrotasks()
    expect(stateOf('requirementDetail')).toEqual({
      phase: 'ready',
      reqId: 'req-1',
      data: detail,
      error: '',
    })
    expect(calls.some((call) => call.endpoint === 'detail')).toBe(true)
  })

  it('reports a detail payload without data as an error', async () => {
    const board = makeBoard({ requirements: [makeRequirement()] })
    stubFetch({ board: () => board, detail: () => ({}) })
    render(
      baseSeed({
        feed: readyFeed(board),
        selection: { kind: 'requirement', reqId: 'req-1', taskId: '', issueId: '' },
      }),
    )
    runEffects()
    await flushMicrotasks()
    expect(stateOf('requirementDetail')).toEqual({
      phase: 'error',
      reqId: 'req-1',
      data: null,
      error: 'detail.error',
    })
  })

  it('keeps an already loaded detail and skips further reads', () => {
    const board = makeBoard({ requirements: [makeRequirement()] })
    const calls = stubFetch({ board: () => board, detail: () => ({}) })
    render(
      baseSeed({
        feed: readyFeed(board),
        selection: { kind: 'requirement', reqId: 'req-1', taskId: '', issueId: '' },
        requirementDetail: { phase: 'ready', reqId: 'req-1', data: {}, error: '' },
      }),
    )
    runEffects()
    expect(calls.some((call) => call.endpoint === 'detail')).toBe(false)
  })

  it('skips the read without an active requirement', () => {
    const calls = stubFetch({ board: () => makeBoard() })
    render(baseSeed({}))
    runEffects()
    expect(calls.some((call) => call.endpoint === 'detail')).toBe(false)
  })

  it('ignores a rejected detail read after it was aborted', async () => {
    const board = makeBoard({ requirements: [makeRequirement()] })
    const pending = pendingPromise<Record<string, unknown>>()
    stubFetch({ board: () => board, detail: () => pending.promise })
    render(
      baseSeed({
        feed: readyFeed(board),
        selection: { kind: 'requirement', reqId: 'req-1', taskId: '', issueId: '' },
      }),
    )
    runEffects()
    abortRef(25)
    pending.reject(new Error('已取消'))
    await flushMicrotasks()
    expect(stateOf('requirementDetail')).toMatchObject({
      phase: 'loading',
      reqId: 'req-1',
      error: '',
    })
  })
})

describe('task detail feed', () => {
  it('loads the selected task detail and keeps it ready', async () => {
    const board = makeBoard({ requirements: [makeRequirement()], tasks: [makeTask()] })
    const detail = { taskId: 't1', state: 'running' }
    const calls = stubFetch({ board: () => board, task: () => detail })
    render(
      baseSeed({
        feed: readyFeed(board),
        selection: { kind: 'task', reqId: 'req-1', taskId: 't1', issueId: '' },
      }),
    )
    runEffects()
    await flushMicrotasks()
    expect(stateOf('taskDetail')).toEqual({
      phase: 'ready',
      key: 'req-1:1:t1',
      data: detail,
      error: '',
    })
    expect(calls.some((call) => call.endpoint === 'task')).toBe(true)

    const skipCalls = stubFetch({ board: () => board, task: () => detail })
    render(
      baseSeed({
        feed: readyFeed(board),
        selection: { kind: 'task', reqId: 'req-1', taskId: 't1', issueId: '' },
        taskDetail: { phase: 'ready', key: 'req-1:1:t1', data: {}, error: '' },
      }),
    )
    runEffects()
    expect(skipCalls.some((call) => call.endpoint === 'task')).toBe(false)
  })

  it('resets the task detail when nothing is selected', () => {
    const calls = stubFetch({ board: () => makeBoard() })
    render(baseSeed({ taskDetail: { phase: 'ready', key: 'old', data: {}, error: '' } }))
    runEffects()
    expect(stateOf('taskDetail')).toEqual({ phase: 'idle', key: '', data: null, error: '' })
    expect(calls.some((call) => call.endpoint === 'task')).toBe(false)
  })

  it('ignores a rejected task read after it was aborted', async () => {
    const board = makeBoard({ requirements: [makeRequirement()], tasks: [makeTask()] })
    const pending = pendingPromise<Record<string, unknown>>()
    stubFetch({ board: () => board, task: () => pending.promise })
    render(
      baseSeed({
        feed: readyFeed(board),
        selection: { kind: 'task', reqId: 'req-1', taskId: 't1', issueId: '' },
      }),
    )
    runEffects()
    abortRef(27)
    pending.reject(new Error('已取消'))
    await flushMicrotasks()
    expect(stateOf('taskDetail')).toMatchObject({ phase: 'loading', error: '' })
  })
})

describe('queue feed', () => {
  const board = makeBoard({ requirements: [makeRequirement()] })

  function queueSeed(queue: Record<string, unknown>): SlotSeed {
    return baseSeed({
      feed: readyFeed(board),
      mode: 'issues',
      queue,
    })
  }

  it('loads the attention queue and exposes the first page', async () => {
    const page = queueData({ items: [makeIssue()], total: 1, nextOffset: 20 })
    const calls = stubFetch({ board: () => board, attention: () => page })
    render(queueSeed(idleState()))
    runEffects()
    expect(stateOf('queue')).toMatchObject({ phase: 'loading' })
    await flushMicrotasks()
    expect(stateOf('queue')).toEqual({ phase: 'ready', data: page, error: '' })
    const attention = calls.find((call) => call.endpoint === 'attention')
    expect(attention?.body).toMatchObject({ offset: 0, limit: 20, priority: 'all' })
  })

  it('reports a failed queue read while keeping the previous rows', async () => {
    stubFetch({ board: () => board, attention: () => Promise.reject(new Error('队列失败')) })
    render(queueSeed(idleState()))
    runEffects()
    await flushMicrotasks()
    expect(stateOf('queue')).toEqual({ phase: 'error', data: null, error: '队列失败' })
  })

  it('ignores queue results after the effect was cleaned up', async () => {
    const resolved = pendingPromise<Record<string, unknown>>()
    stubFetch({ board: () => board, attention: () => resolved.promise })
    render(queueSeed(idleState()))
    runEffects()
    clearEffectCleanups()
    resolved.resolve(queueData())
    await flushMicrotasks()
    expect(stateOf('queue')).toMatchObject({ phase: 'loading', data: null })

    const rejected = pendingPromise<Record<string, unknown>>()
    stubFetch({ board: () => board, attention: () => rejected.promise })
    render(queueSeed(idleState()))
    runEffects()
    clearEffectCleanups()
    rejected.reject(new Error('已取消'))
    await flushMicrotasks()
    expect(stateOf('queue')).toEqual({ phase: 'loading', data: null, error: '' })
  })

  it('polls the queue while auto refresh is enabled', async () => {
    vi.useFakeTimers()
    const calls = stubFetch({ board: () => board, attention: () => queueData() })
    render(baseSeed({ feed: readyFeed(board), mode: 'issues', auto: true }))
    runEffects()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(calls.filter((call) => call.endpoint === 'attention').length).toBe(2)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('loads the next queue page and merges it with the read rows', async () => {
    const first = queueData({ items: [makeIssue()], total: 3, nextOffset: 20 })
    const second = queueData({ items: [makeIssue({ issueId: 'i2' })], total: 3, nextOffset: null })
    const calls = stubFetch({ attention: () => second })
    const node = render(queueSeed(idleState({ phase: 'ready', data: first })))
    const pane = oneType(node, QueuePane)
    invoke(pane, 'onLoadMore')
    expect(stateOf('queue')).toMatchObject({ phase: 'loading' })
    await flushMicrotasks()
    const merged = recordOf(recordOf(stateOf('queue'))['data'])
    expect(merged['items']).toHaveLength(2)
    expect(merged['offset']).toBe(0)
    expect(merged['nextOffset']).toBeNull()
    expect(calls[0]?.body).toMatchObject({ offset: 20, limit: 20, priority: 'all' })
  })

  it('skips load-more without a next offset or while a page is in flight', () => {
    const first = queueData({ items: [makeIssue()], nextOffset: 20 })
    const cases: Array<Record<string, unknown>> = [
      idleState(),
      idleState({ phase: 'ready', data: queueData() }),
      idleState({ phase: 'loading', data: first }),
      idleState({ phase: 'refreshing', data: first }),
    ]
    for (const queue of cases) {
      const calls = stubFetch({})
      const node = render(queueSeed(queue))
      invoke(oneType(node, QueuePane), 'onLoadMore')
      expect(calls).toHaveLength(0)
    }
  })

  it('merges into an empty previous page and keeps the rows on failure', async () => {
    const page = pendingPromise<Record<string, unknown>>()
    stubFetch({ attention: () => page.promise })
    const node = render(
      queueSeed(idleState({ phase: 'ready', data: queueData({ nextOffset: 40 }) })),
    )
    invoke(oneType(node, QueuePane), 'onLoadMore')
    setStateOf('queue', { phase: 'loading', data: null, error: '' })
    page.resolve(queueData({ items: [makeIssue({ issueId: 'i3' })], nextOffset: null }))
    await flushMicrotasks()
    const merged = recordOf(recordOf(stateOf('queue'))['data'])
    expect(merged['items']).toHaveLength(1)

    stubFetch({ attention: () => Promise.reject(new Error('翻页失败')) })
    const failing = render(
      queueSeed(idleState({ phase: 'ready', data: queueData({ nextOffset: 40 }) })),
    )
    const previous = recordOf(stateOf('queue'))['data']
    invoke(oneType(failing, QueuePane), 'onLoadMore')
    await flushMicrotasks()
    expect(stateOf('queue')).toEqual({ phase: 'error', data: previous, error: '翻页失败' })
  })
})

function makeOpsEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    eventId: 'ev-1',
    state: 'open',
    severity: 'major',
    title: '数据库延迟',
    resourceLabel: 'db-main',
    checkId: 'check-latency',
    ...overrides,
  }
}

describe('ops feed', () => {
  it('loads ops overview and then the selected event detail', async () => {
    const opsValue = { events: [{ eventId: 'ev-1' }], summary: { stats: { active: 1 } } }
    const detail = { event: { humanReason: '值班确认' }, observations: [] }
    const calls = stubFetch({
      board: () => makeBoard(),
      ops: () => opsValue,
      'ops-detail': () => detail,
    })
    render(baseSeed({ view: 'ops', auto: false }))
    runEffects()
    await flushMicrotasks()
    expect(stateOf('ops')).toEqual({ phase: 'ready', data: opsValue, error: '' })
    expect(String(stateOf('opsReadAt')).length).toBeGreaterThan(0)
    expect(stateOf('opsSelectedId')).toBe('ev-1')

    rerender()
    runEffects()
    await flushMicrotasks()
    expect(stateOf('opsDetail')).toEqual({
      phase: 'ready',
      eventId: 'ev-1',
      data: detail,
      error: '',
    })
    expect(calls.some((call) => call.endpoint === 'ops-detail')).toBe(true)
  })

  it('leaves the selection empty when ops reports no events', async () => {
    const calls = stubFetch({ board: () => makeBoard(), ops: () => ({ events: [] }) })
    render(baseSeed({ view: 'ops', auto: false }))
    runEffects()
    await flushMicrotasks()
    expect(stateOf('opsSelectedId')).toBe('')
    expect(calls.some((call) => call.endpoint === 'ops-detail')).toBe(false)
  })

  it('reports overview and detail failures while keeping old data', async () => {
    stubFetch({ board: () => makeBoard(), ops: () => Promise.reject(new Error('运维失败')) })
    render(
      baseSeed({
        view: 'ops',
        auto: false,
        ops: idleState({ phase: 'ready', data: { events: [] } }),
      }),
    )
    runEffects()
    await flushMicrotasks()
    expect(stateOf('ops')).toEqual({
      phase: 'error',
      data: { events: [] },
      error: '运维失败',
    })

    stubFetch({
      board: () => makeBoard(),
      ops: () => ({ events: [{ eventId: 'ev-1' }] }),
      'ops-detail': () => Promise.reject(new Error('详情失败')),
    })
    render(baseSeed({ view: 'ops', auto: false, opsSelectedId: 'ev-1' }))
    runEffects()
    await flushMicrotasks()
    expect(stateOf('opsDetail')).toEqual({
      phase: 'error',
      eventId: 'ev-1',
      data: null,
      error: '详情失败',
    })
  })

  it('ignores ops results after the effect was cleaned up', async () => {
    const resolved = pendingPromise<Record<string, unknown>>()
    stubFetch({ board: () => makeBoard(), ops: () => resolved.promise })
    render(baseSeed({ view: 'ops', auto: false }))
    runEffects()
    clearEffectCleanups()
    resolved.resolve({ events: [{ eventId: 'ev-9' }] })
    await flushMicrotasks()
    expect(stateOf('ops')).toEqual({ phase: 'idle', data: null, error: '' })

    const rejected = pendingPromise<Record<string, unknown>>()
    stubFetch({ board: () => makeBoard(), ops: () => rejected.promise })
    render(baseSeed({ view: 'ops', auto: false }))
    runEffects()
    clearEffectCleanups()
    rejected.reject(new Error('已取消'))
    await flushMicrotasks()
    expect(stateOf('ops')).toEqual({ phase: 'idle', data: null, error: '' })
  })

  it('does not read ops on other pages and polls while auto refresh is on', async () => {
    const otherCalls = stubFetch({ board: () => makeBoard() })
    render(baseSeed({ view: 'hierarchy' }))
    runEffects()
    expect(otherCalls.some((call) => call.endpoint === 'ops')).toBe(false)

    vi.useFakeTimers()
    const calls = stubFetch({ board: () => makeBoard(), ops: () => ({ events: [] }) })
    render(baseSeed({ view: 'ops', auto: true }))
    runEffects()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(calls.filter((call) => call.endpoint === 'ops').length).toBe(2)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('runs ops actions without confirmation, with confirmation and with busy state', async () => {
    const busyCalls = stubFetch({})
    const busyNode = render(
      baseSeed({
        view: 'ops',
        ops: idleState({ phase: 'ready', data: { events: [makeOpsEvent()] } }),
        opsBusy: { eventId: 'ev-1', message: '正在执行' },
      }),
    )
    invokeArgs(oneType(busyNode, OpsPane), 'onAction', makeOpsEvent(), 'ops-decide', {
      decision: 'approve',
    })
    expect(busyCalls).toHaveLength(0)

    const confirm = vi.fn(() => false)
    vi.stubGlobal('window', { confirm })
    const rejectedCalls = stubFetch({})
    const rejectedNode = render(
      baseSeed({
        view: 'ops',
        ops: idleState({ phase: 'ready', data: { events: [makeOpsEvent()] } }),
      }),
    )
    invokeArgs(oneType(rejectedNode, OpsPane), 'onAction', makeOpsEvent(), 'ops-decide', {
      decision: 'approve',
    })
    expect(confirm).toHaveBeenCalledWith('ops.approveConfirm')
    expect(rejectedCalls).toHaveLength(0)

    const accepting = vi.fn(() => true)
    vi.stubGlobal('window', { confirm: accepting })
    const calls = stubFetch({ 'ops-decide': () => ({}) })
    const node = render(
      baseSeed({
        view: 'ops',
        ops: idleState({ phase: 'ready', data: { events: [makeOpsEvent()] } }),
      }),
    )
    invokeArgs(oneType(node, OpsPane), 'onAction', makeOpsEvent(), 'ops-decide', {
      decision: 'approve',
    })
    expect(accepting).toHaveBeenCalledWith('ops.approveConfirm')
    await flushMicrotasks()
    expect(stateOf('opsBusy')).toEqual({ eventId: 'ev-1', message: 'ops.done' })
    expect(stateOf('opsNonce')).toBe(1)
    expect(calls[0]?.body).toMatchObject({
      endpoint: 'ops-decide',
      eventId: 'ev-1',
      sessionId: SESSION,
      decision: 'approve',
    })

    invokeArgs(oneType(node, OpsPane), 'onAction', makeOpsEvent(), 'ops-decide', {
      decision: 'decline',
    })
    expect(accepting).toHaveBeenCalledWith('ops.declineConfirm')
    await flushMicrotasks()

    invokeArgs(oneType(node, OpsPane), 'onAction', makeOpsEvent(), 'ops-close', {})
    expect(accepting).toHaveBeenCalledWith('ops.closeConfirm')
    await flushMicrotasks()
    expect(stateOf('opsNonce')).toBe(2)
  })

  it('runs a request-fix action without confirmation and reports its failure', async () => {
    const calls = stubFetch({ 'ops-request-fix': () => ({}) })
    const node = render(
      baseSeed({
        view: 'ops',
        ops: idleState({ phase: 'ready', data: { events: [makeOpsEvent()] } }),
      }),
    )
    invokeArgs(oneType(node, OpsPane), 'onAction', makeOpsEvent(), 'ops-request-fix', {})
    await flushMicrotasks()
    expect(calls[0]?.body).toMatchObject({ endpoint: 'ops-request-fix', eventId: 'ev-1' })

    const failing = stubFetch({ 'ops-request-fix': () => Promise.reject(new Error('执行失败')) })
    const failingNode = render(
      baseSeed({
        view: 'ops',
        ops: idleState({ phase: 'ready', data: { events: [makeOpsEvent()] } }),
      }),
    )
    invokeArgs(oneType(failingNode, OpsPane), 'onAction', makeOpsEvent(), 'ops-request-fix', {})
    await flushMicrotasks()
    expect(stateOf('opsBusy')).toEqual({ eventId: 'ev-1', message: '执行失败' })
    expect(failing).toHaveLength(1)
  })

  it('treats a missing or undefined window confirm as not confirmed', async () => {
    const calls = stubFetch({})
    const node = render(
      baseSeed({
        view: 'ops',
        ops: idleState({ phase: 'ready', data: { events: [makeOpsEvent()] } }),
      }),
    )
    invokeArgs(oneType(node, OpsPane), 'onAction', makeOpsEvent(), 'ops-decide', {
      decision: 'approve',
    })
    expect(calls).toHaveLength(0)

    vi.stubGlobal('window', undefined)
    const undefinedCalls = stubFetch({})
    const undefinedNode = render(
      baseSeed({
        view: 'ops',
        ops: idleState({ phase: 'ready', data: { events: [makeOpsEvent()] } }),
      }),
    )
    invokeArgs(oneType(undefinedNode, OpsPane), 'onAction', makeOpsEvent(), 'ops-close', {})
    expect(undefinedCalls).toHaveLength(0)
  })
})

describe('reliability feed', () => {
  it('loads the reliability report and keeps the data for the same revision', async () => {
    const report = { revision: 'rev-1', snapshot: { availability: 'ok' } }
    const calls = stubFetch({ board: () => makeBoard(), reliability: () => report })
    render(baseSeed({ view: 'reliability', auto: false }))
    runEffects()
    await flushMicrotasks()
    expect(stateOf('reliability')).toMatchObject({
      phase: 'ready',
      data: report,
      error: '',
    })
    expect(String(recordOf(stateOf('reliability'))['checkedAt']).length).toBeGreaterThan(0)

    rerender()
    runEffects()
    await flushMicrotasks()
    expect(recordOf(stateOf('reliability'))['data']).toBe(report)
    expect(calls.filter((call) => call.endpoint === 'reliability').length).toBe(2)
  })

  it('reloads when the report has no revision and reports failures', async () => {
    stubFetch({ board: () => makeBoard(), reliability: () => ({}) })
    render(baseSeed({ view: 'reliability', auto: false }))
    runEffects()
    await flushMicrotasks()
    expect(recordOf(stateOf('reliability'))['data']).toEqual({})

    const previous = { revision: 'old', snapshot: null }
    stubFetch({
      board: () => makeBoard(),
      reliability: () => Promise.reject(new Error('度量失败')),
    })
    render(
      baseSeed({
        view: 'reliability',
        auto: false,
        reliability: emptyReliability({ phase: 'ready', data: previous }),
      }),
    )
    runEffects()
    await flushMicrotasks()
    expect(stateOf('reliability')).toEqual({
      phase: 'error',
      data: previous,
      error: '度量失败',
      checkedAt: '',
    })
  })

  it('skips the reliability read on other pages', () => {
    const calls = stubFetch({ board: () => makeBoard() })
    render(baseSeed({ view: 'hierarchy' }))
    runEffects()
    expect(calls.some((call) => call.endpoint === 'reliability')).toBe(false)
  })

  it('polls the reliability report while auto refresh is on', async () => {
    vi.useFakeTimers()
    const calls = stubFetch({ board: () => makeBoard(), reliability: () => ({ revision: 'a' }) })
    render(baseSeed({ view: 'reliability', auto: true }))
    runEffects()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(calls.filter((call) => call.endpoint === 'reliability').length).toBe(2)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('product feed', () => {
  it('loads the product library and records the read stamp', async () => {
    const product = { entries: [{ id: 'e1' }], topics: [] }
    stubFetch({ board: () => makeBoard(), library: () => product })
    render(baseSeed({ view: 'product', auto: false }))
    runEffects()
    await flushMicrotasks()
    expect(stateOf('product')).toEqual({ phase: 'ready', data: product, error: '' })
    expect(String(stateOf('productReadAt')).length).toBeGreaterThan(0)
  })

  it('reports a failed library read while keeping old data', async () => {
    stubFetch({ board: () => makeBoard(), library: () => Promise.reject(new Error('库失败')) })
    render(
      baseSeed({
        view: 'product',
        auto: false,
        product: idleState({ phase: 'ready', data: { entries: [] } }),
      }),
    )
    runEffects()
    await flushMicrotasks()
    expect(stateOf('product')).toEqual({
      phase: 'error',
      data: { entries: [] },
      error: '库失败',
    })
  })

  it('skips the library read on other pages and ignores results after cleanup', async () => {
    const otherCalls = stubFetch({ board: () => makeBoard() })
    render(baseSeed({ view: 'hierarchy' }))
    runEffects()
    expect(otherCalls.some((call) => call.endpoint === 'library')).toBe(false)

    const pending = pendingPromise<Record<string, unknown>>()
    stubFetch({ board: () => makeBoard(), library: () => pending.promise })
    render(baseSeed({ view: 'product', auto: false }))
    runEffects()
    clearEffectCleanups()
    pending.resolve({ entries: [{ id: 'e2' }] })
    await flushMicrotasks()
    expect(stateOf('product')).toEqual({ phase: 'idle', data: null, error: '' })
  })
})

describe('board actions', () => {
  const actionBoard = makeBoard({
    requirements: [makeRequirement({ actions: ['cancel', 'stop', 'deploy', 'approve'] })],
  })

  function actionNode(seed: SlotSeed = {}): unknown {
    return render(
      baseSeed({
        feed: readyFeed(actionBoard),
        selection: { kind: 'requirement', reqId: 'req-1', taskId: '', issueId: '' },
        ...seed,
      }),
    )
  }

  it('ignores another action while one is busy', () => {
    const calls = stubFetch({})
    const node = actionNode({ action: { busy: 'approve', message: '' } })
    invoke(oneType(node, ActionButtons), 'onAction', 'cancel')
    expect(calls).toHaveLength(0)
  })

  it('asks before stopping and proceeds once confirmed', async () => {
    const confirm = vi.fn(() => false)
    vi.stubGlobal('window', { confirm })
    const calls = stubFetch({})
    const cancelled = actionNode()
    invoke(oneType(cancelled, ActionButtons), 'onAction', 'stop')
    expect(confirm).toHaveBeenCalledWith('action.stopConfirm')
    expect(calls).toHaveLength(0)

    const accepting = vi.fn(() => true)
    vi.stubGlobal('window', { confirm: accepting })
    const acceptedCalls = stubFetch({ stop: () => ({}), board: () => actionBoard })
    const accepted = actionNode()
    invoke(oneType(accepted, ActionButtons), 'onAction', 'stop')
    await flushMicrotasks()
    expect(stateOf('action')).toEqual({ busy: '', message: 'action.stopped' })
    expect(stateOf('detailNonce')).toBe(1)
    expect(acceptedCalls.map((call) => call.endpoint)).toEqual(['stop', 'board'])
  })

  it('treats a missing window or prompt as permission to continue without an action body', async () => {
    vi.stubGlobal('window', undefined)
    const calls = stubFetch({ stop: () => ({}), board: () => actionBoard })
    const node = actionNode()
    invoke(oneType(node, ActionButtons), 'onAction', 'stop')
    await flushMicrotasks()
    expect(calls.map((call) => call.endpoint)).toEqual(['stop', 'board'])

    const deployCalls = stubFetch({})
    const deploy = actionNode()
    invoke(oneType(deploy, ActionButtons), 'onAction', 'deploy')
    expect(deployCalls).toHaveLength(0)
    expect(stateOf('action')).toEqual({ busy: '', message: '' })
  })

  it('reports action success and failure messages', async () => {
    const approveCalls = stubFetch({ approve: () => ({}), board: () => actionBoard })
    const approved = actionNode()
    invoke(oneType(approved, ActionButtons), 'onAction', 'approve')
    await flushMicrotasks()
    expect(stateOf('action')).toEqual({ busy: '', message: 'action.approved' })
    expect(stateOf('detailNonce')).toBe(1)
    expect(approveCalls.map((call) => call.endpoint)).toEqual(['approve', 'board'])

    stubFetch({ cancel: () => Promise.reject(new Error('动作失败')) })
    const failing = actionNode()
    invoke(oneType(failing, ActionButtons), 'onAction', 'cancel')
    await flushMicrotasks()
    expect(stateOf('action')).toEqual({ busy: '', message: '动作失败' })
  })

  it('retries a task once, reporting queued and failed attempts', async () => {
    const board = makeBoard({ requirements: [makeRequirement()], tasks: [makeTask()] })
    const seed: SlotSeed = {
      feed: readyFeed(board),
      overlay: 'detail',
      selection: { kind: 'task', reqId: 'req-1', taskId: 't1', issueId: '' },
    }
    const busyCalls = stubFetch({})
    const busy = render(
      baseSeed({ ...seed, retry: { key: 'req-1:1:t1', busy: true, message: '' } }),
    )
    invokeArgs(oneType(busy, DetailPane), 'onRetry', makeTask())
    expect(busyCalls).toHaveLength(0)

    const calls = stubFetch({ retry: () => ({}), board: () => board })
    const node = render(baseSeed(seed))
    invokeArgs(oneType(node, DetailPane), 'onRetry', makeTask())
    await flushMicrotasks()
    expect(stateOf('retry')).toEqual({
      key: 'req-1:1:t1',
      busy: false,
      message: 'task.retryQueued',
    })
    expect(stateOf('detailNonce')).toBe(1)
    expect(stateOf('taskNonce')).toBe(1)
    expect(calls.map((call) => call.endpoint)).toEqual(['retry', 'board'])

    stubFetch({ retry: () => Promise.reject(new Error('重试失败')) })
    const failing = render(baseSeed(seed))
    invokeArgs(oneType(failing, DetailPane), 'onRetry', makeTask())
    await flushMicrotasks()
    expect(stateOf('retry')).toEqual({ key: 'req-1:1:t1', busy: false, message: '重试失败' })
  })

  it('retries a different task while the same key is already in flight', async () => {
    const board = makeBoard({
      requirements: [makeRequirement()],
      tasks: [makeTask(), makeTask({ taskId: 't2', reqId: 'req-2' })],
    })
    const calls = stubFetch({ retry: () => ({}), board: () => board })
    const node = render(
      baseSeed({
        feed: readyFeed(board),
        overlay: 'detail',
        selection: { kind: 'task', reqId: 'req-1', taskId: 't1', issueId: '' },
        retry: { key: 'req-1:1:t1', busy: true, message: '' },
      }),
    )
    invokeArgs(oneType(node, DetailPane), 'onRetry', makeTask({ taskId: 't2' }))
    await flushMicrotasks()
    expect(calls.some((call) => call.endpoint === 'retry')).toBe(true)
  })
})

describe('detail inflight replacement', () => {
  it('aborts the previous requirement detail request before reading again', () => {
    const board = makeBoard({ requirements: [makeRequirement()] })
    const pending = pendingPromise<Record<string, unknown>>()
    stubFetch({ board: () => board, detail: () => pending.promise })
    render(
      baseSeed({
        feed: readyFeed(board),
        selection: { kind: 'requirement', reqId: 'req-1', taskId: '', issueId: '' },
      }),
    )
    runEffects()
    setStateOf('detailNonce', 1)
    rerender()
    runEffects()
    expect(stateOf('requirementDetail')).toMatchObject({ phase: 'loading', reqId: 'req-1' })
  })

  it('aborts the previous task detail request before reading again', () => {
    const board = makeBoard({ requirements: [makeRequirement()], tasks: [makeTask()] })
    const pending = pendingPromise<Record<string, unknown>>()
    stubFetch({ board: () => board, task: () => pending.promise })
    render(
      baseSeed({
        feed: readyFeed(board),
        selection: { kind: 'task', reqId: 'req-1', taskId: 't1', issueId: '' },
      }),
    )
    runEffects()
    setStateOf('taskNonce', 1)
    rerender()
    runEffects()
    expect(stateOf('taskDetail')).toMatchObject({ phase: 'loading', key: 'req-1:1:t1' })
  })

  it('reports a rejected task detail read', async () => {
    const board = makeBoard({ requirements: [makeRequirement()], tasks: [makeTask()] })
    stubFetch({ board: () => board, task: () => Promise.reject(new Error('任务详情失败')) })
    render(
      baseSeed({
        feed: readyFeed(board),
        selection: { kind: 'task', reqId: 'req-1', taskId: 't1', issueId: '' },
      }),
    )
    runEffects()
    await flushMicrotasks()
    expect(stateOf('taskDetail')).toEqual({
      phase: 'error',
      key: 'req-1:1:t1',
      data: null,
      error: '任务详情失败',
    })
  })

  it('reads without an abort controller when the platform lacks one', async () => {
    vi.stubGlobal('AbortController', undefined)
    const board = makeBoard({ requirements: [makeRequirement()], tasks: [makeTask()] })
    stubFetch({
      board: () => board,
      detail: () => ({ data: { status: 'draft' } }),
      task: () => ({ taskId: 't1' }),
    })
    render(
      baseSeed({
        feed: readyFeed(board),
        selection: { kind: 'requirement', reqId: 'req-1', taskId: '', issueId: '' },
      }),
    )
    runEffects()
    await flushMicrotasks()
    expect(stateOf('requirementDetail')).toMatchObject({ phase: 'ready', reqId: 'req-1' })

    render(
      baseSeed({
        feed: readyFeed(board),
        selection: { kind: 'task', reqId: 'req-1', taskId: 't1', issueId: '' },
      }),
    )
    runEffects()
    await flushMicrotasks()
    expect(stateOf('taskDetail')).toMatchObject({ phase: 'ready', key: 'req-1:1:t1' })
  })
})

describe('refresh and cleanup edge cases', () => {
  it('refreshes the queue in place and skips its timer when auto is off', async () => {
    const board = makeBoard({ requirements: [makeRequirement()] })
    const page = queueData({ items: [makeIssue()], total: 1 })
    const calls = stubFetch({ board: () => board, attention: () => page })
    render(baseSeed({ feed: readyFeed(board), mode: 'issues', auto: true }))
    runEffects()
    await flushMicrotasks()
    rerender()
    runEffects()
    expect(stateOf('queue')).toMatchObject({ phase: 'refreshing', data: page })

    const manualCalls = stubFetch({ board: () => board, attention: () => page })
    render(baseSeed({ feed: readyFeed(board), mode: 'issues', auto: false }))
    runEffects()
    unmount()
    expect(manualCalls.filter((call) => call.endpoint === 'attention')).toHaveLength(1)
    expect(calls.length).toBeGreaterThanOrEqual(2)
  })

  it('ignores reliability results and failures after cleanup', async () => {
    const resolved = pendingPromise<Record<string, unknown>>()
    stubFetch({ board: () => makeBoard(), reliability: () => resolved.promise })
    render(baseSeed({ view: 'reliability', auto: false }))
    runEffects()
    clearEffectCleanups()
    resolved.resolve({ revision: 'r1' })
    await flushMicrotasks()
    expect(stateOf('reliability')).toEqual({
      phase: 'idle',
      data: null,
      error: '',
      checkedAt: '',
    })

    const rejected = pendingPromise<Record<string, unknown>>()
    stubFetch({ board: () => makeBoard(), reliability: () => rejected.promise })
    render(baseSeed({ view: 'reliability', auto: false }))
    runEffects()
    clearEffectCleanups()
    rejected.reject(new Error('已取消'))
    await flushMicrotasks()
    expect(stateOf('reliability')).toMatchObject({ phase: 'idle', error: '' })
  })

  it('ignores a rejected library read after cleanup', async () => {
    const rejected = pendingPromise<Record<string, unknown>>()
    stubFetch({ board: () => makeBoard(), library: () => rejected.promise })
    render(baseSeed({ view: 'product', auto: false }))
    runEffects()
    clearEffectCleanups()
    rejected.reject(new Error('已取消'))
    await flushMicrotasks()
    expect(stateOf('product')).toEqual({ phase: 'idle', data: null, error: '' })
  })

  it('derives empty task and issue lists from a board without those fields', () => {
    const board = makeBoard({
      requirements: [makeRequirement()],
      tasks: undefined,
      issues: undefined,
    })
    const node = render(baseSeed({ feed: readyFeed(board) }))
    const pane = oneType(node, StageBoard)
    expect(pane.props['tasks']).toEqual([])
    expect(pane.props['issues']).toEqual([])
  })

  it('shows the plain loading failure before a board arrives', () => {
    const node = render(baseSeed({ feed: { phase: 'error', board: null, error: '加载失败' } }))
    expect(textOf(oneClass(node, 'flb-error'))).toBe('加载失败')
    expect(matchingClassTexts(node, 'flb-empty')).toHaveLength(0)
  })

  it('renders search meta and scope without a board and with a truncated empty limit', () => {
    const loading = render(
      baseSeed({ feed: { phase: 'loading', board: null, error: '' }, query: 'abc' }),
    )
    expect(textOf(oneClass(loading, 'flb-search-meta'))).toBe(
      'search.results(query=abc,count=0,truncated=)',
    )
    expect(propText(firstSearchInput(loading), 'title')).toBe('overview.searchScope(limit=100)')

    const truncated = render(
      baseSeed({
        feed: readyFeed(
          makeBoard({ requirements: [makeRequirement()], truncated: true, limit: 0 }),
        ),
        query: 'abc',
      }),
    )
    expect(textOf(oneClass(truncated, 'flb-search-meta'))).toContain('search.truncated(limit=100)')
    expect(propText(firstSearchInput(truncated), 'title')).toBe('overview.searchScope(limit=0)')
  })

  it('clears the selection data when the open requirement already resolves elsewhere', () => {
    const board = makeBoard({ requirements: [makeRequirement()] })
    const node = render(
      baseSeed({
        feed: readyFeed(board),
        overlay: 'detail',
        selection: { kind: 'requirement', reqId: 'other', taskId: '', issueId: '' },
      }),
    )
    invoke(oneClass(node, 'flb-link-button'), 'onClick')
    expect(stateOf('overlay')).toBe('detail')

    const stages = render(
      baseSeed({
        feed: readyFeed(
          makeBoard({
            requirements: [makeRequirement()],
            tasks: [makeTask()],
            issues: [makeIssue({ taskId: 'missing' })],
          }),
        ),
        overlay: 'detail',
        selection: { kind: 'issue', reqId: 'req-1', taskId: '', issueId: 'i1' },
      }),
    )
    const pane = oneType(stages, DetailPane)
    expect(pane.props['issue']).toMatchObject({ issueId: 'i1' })
    expect(pane.props['task']).toBeNull()
  })

  it('follows the task requirement when no requirement is selected', () => {
    const node = render(
      baseSeed({
        feed: readyFeed(
          makeBoard({
            requirements: [makeRequirement()],
            tasks: [makeTask({ taskId: 't2', reqId: 'req-2' })],
          }),
        ),
        selection: { kind: 'task', reqId: 'req-2', taskId: 't2', issueId: '' },
      }),
    )
    const pane = oneType(node, StageBoard)
    expect(pane.props['requirement']).toMatchObject({ reqId: 'req-1' })
    invokeArgs(pane, 'onOpenTask', 't2', '')
    expect(stateOf('tab')).toBe('overview')
  })

  it('defaults the selection to the first requirement and follows the visible list', () => {
    const board = makeBoard({
      requirements: [makeRequirement(), makeRequirement({ reqId: 'req-2' })],
    })
    render(baseSeed({ feed: readyFeed(board) }))
    runEffects()
    expect(stateOf('selection')).toMatchObject({ reqId: 'req-1' })

    render(
      baseSeed({
        feed: readyFeed(board),
        selection: { kind: 'requirement', reqId: 'req-2', taskId: '', issueId: '' },
      }),
    )
    runEffects()
    expect(stateOf('selection')).toMatchObject({ reqId: 'req-2' })

    render(
      baseSeed({
        feed: readyFeed(makeBoard({ requirements: [makeRequirement({ status: 'draft' })] })),
        filter: 'active',
      }),
    )
    runEffects()
    expect(stateOf('selection')).toMatchObject({ reqId: 'req-1' })

    render(baseSeed({ feed: readyFeed(makeBoard()) }))
    runEffects()
    expect(stateOf('selection')).toMatchObject({ reqId: '' })
  })
})
