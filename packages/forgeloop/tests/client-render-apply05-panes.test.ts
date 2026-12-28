import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import type { ElementType } from 'react'

import { BoardView } from '../src/client/parts/part-apply-05'
import { setT } from '../src/client/parts/part-apply-01'
import { DetailPane, QueuePane } from '../src/client/parts/part-apply-01'
import { OpsPane, StageBoard } from '../src/client/parts/part-apply-04'
import { ActionButtons } from '../src/client/parts/part-04'
import { asyncResult } from './support/runtime.js'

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
  const slot: HookSlot | undefined = hookSlots[index]
  if (!slot) {
    const created: HookSlot = { value: undefined, seeded: false }
    hookSlots[index] = created
    return created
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
    const index: number | undefined = HOOK[name]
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
  const index: number | undefined = HOOK[name]
  if (index === undefined) throw new Error(`unknown hook state: ${name}`)
  return hookSlots[index]?.value
}

function setStateOf(name: string, value: unknown): void {
  const index: number | undefined = HOOK[name]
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
  const found: ElementNode | undefined = byClass(root, name)[0]
  if (!found) throw new Error(`missing .${name}`)
  return found
}

function byType(root: unknown, type: ElementType): ElementNode[] {
  return findAll(root, (node) => node.type === type)
}

function oneType(root: unknown, type: ElementType): ElementNode {
  const found: ElementNode | undefined = byType(root, type)[0]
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
    const handler: FetchHandler | undefined = handlers[call.endpoint]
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

  it('keeps newer search results when the host lacks AbortController', async () => {
    vi.stubGlobal('AbortController', undefined)
    const old = pendingPromise<Record<string, unknown>>()
    const current = makeBoard({ query: 'new', requirements: [makeRequirement({ reqId: 'new' })] })
    stubFetch({ board: (call) => (call.body['query'] === 'new' ? current : old.promise) })
    render(baseSeed({ appliedQuery: 'old', auto: false }))
    runEffects()
    setStateOf('appliedQuery', 'new')
    rerender()
    runEffects()
    await flushMicrotasks()
    old.resolve(makeBoard({ query: 'old', requirements: [makeRequirement({ reqId: 'old' })] }))
    await flushMicrotasks()
    expect(oneType(rerender(), StageBoard).props['requirement']).toMatchObject({ reqId: 'new' })
  })
})

describe('requirement detail feed', () => {
  it('reloads the selected requirement after a revision without a new task plan', async () => {
    const board = makeBoard({ requirements: [makeRequirement({ version: 2, planVersion: null })] })
    const current = { reqId: 'req-1', versions: [{ version: 1 }, { version: 2 }] }
    stubFetch({ board: () => board, detail: () => ({ data: current }) })
    const node = render(
      baseSeed({
        feed: readyFeed(board),
        selection: { kind: 'requirement', reqId: 'req-1', taskId: '', issueId: '' },
        requirementDetail: emptyDetail({
          phase: 'ready',
          reqId: 'req-1',
          data: { reqId: 'req-1', versions: [{ version: 1 }] },
        }),
      }),
    )
    expect(oneType(node, StageBoard).props['detail']).toMatchObject({ data: null })
    runEffects()
    await flushMicrotasks()
    expect(oneType(rerender(), StageBoard).props['detail']).toMatchObject({ data: current })
  })

  it('hides the obsolete plan and ignores a successful detail response after selecting a different requirement', async () => {
    const previous = makeRequirement({ planVersion: 2 })
    const next = makeRequirement({ reqId: 'req-2', planVersion: 3 })
    const board = makeBoard({ requirements: [previous, next] })
    const delayed = pendingPromise<Record<string, unknown>>()
    const current = { status: 'draft', latestPlan: { planVersion: 3 }, title: '当前需求' }
    const calls = stubFetch({
      board: () => board,
      detail: (call) => (call.body['reqId'] === 'req-1' ? delayed.promise : { data: current }),
    })
    const workbench = render(
      baseSeed({
        auto: false,
        feed: readyFeed(board),
        selection: { kind: 'requirement', reqId: 'req-1', taskId: '', issueId: '' },
        requirementDetail: {
          phase: 'ready',
          reqId: 'req-1',
          data: { latestPlan: { planVersion: 1 } },
          error: '',
        },
      }),
    )
    expect(oneType(workbench, StageBoard).props['detail']).toMatchObject({
      phase: 'idle',
      data: null,
    })
    runEffects()
    const abandoned = calls.find((call) => call.endpoint === 'detail')
    expect(abandoned?.body).toMatchObject({ reqId: 'req-1', sessionId: SESSION })
    const selector = first(workbench, (element) => element.type === 'select')
    if (!selector) throw new Error('missing requirement selector')
    invoke(selector, 'onChange', domEvent({ value: 'req-2' }))
    rerender()
    runEffects()
    await flushMicrotasks()
    expect(abandoned?.signal).toMatchObject({ aborted: true })
    expect(oneType(rerender(), StageBoard).props['detail']).toMatchObject({
      reqId: 'req-2',
      data: current,
    })

    delayed.resolve({ data: { title: '旧需求', latestPlan: { planVersion: 2 } } })
    await flushMicrotasks()
    expect(oneType(rerender(), StageBoard).props['detail']).toMatchObject({
      phase: 'ready',
      reqId: 'req-2',
      data: current,
    })
  })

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

  it.each([
    { candidateSha256: 'next', verifiedAt: 'earlier', verdict: 'pass', fresh: true },
    { candidateSha256: 'first', verifiedAt: 'later', verdict: 'block', fresh: true },
    { candidateSha256: 'first', verifiedAt: 'earlier', verdict: 'pass', fresh: false },
  ])(
    'retires a cached verification if the current evidence changes within a plan: %o',
    async (verification) => {
      const requirement = makeRequirement({ verification })
      const board = makeBoard({ requirements: [requirement] })
      const calls = stubFetch({ board: () => board, detail: () => ({ data: { verification } }) })
      const initial = render(
        baseSeed({
          auto: false,
          feed: readyFeed(board),
          selection: { kind: 'requirement', reqId: 'req-1', issueId: '', taskId: '' },
          overlay: 'detail',
          requirementDetail: {
            phase: 'ready',
            reqId: 'req-1',
            error: '',
            data: {
              verification: {
                candidateSha256: 'first',
                verifiedAt: 'earlier',
                verdict: 'pass',
                fresh: true,
              },
            },
          },
        }),
      )
      expect(oneType(initial, DetailPane).props['reqDetail']).toMatchObject({ data: null })
      runEffects()
      await flushMicrotasks()
      expect(calls.filter((x) => x.endpoint === 'detail')).toHaveLength(1)
      const result = oneType(rerender(), DetailPane)
      expect(result.props['reqDetail']).toMatchObject({ phase: 'ready', data: { verification } })
    },
  )

  it('does not show the previous requirement revision while its replacement loads', () => {
    const board = makeBoard({ requirements: [makeRequirement({ version: 2 })] })
    const calls = stubFetch({
      board: () => board,
      detail: () => ({ data: { requirement: makeRequirement({ version: 2 }) } }),
    })
    const node = render(
      baseSeed({
        feed: readyFeed(board),
        selection: { kind: 'requirement', reqId: 'req-1', taskId: '', issueId: '' },
        overlay: 'detail',
        requirementDetail: {
          phase: 'ready',
          reqId: 'req-1',
          data: { requirement: makeRequirement({ version: 1 }) },
          error: '',
        },
      }),
    )
    expect(oneType(node, DetailPane).props['reqDetail']).toMatchObject({ data: null })
    runEffects()
    expect(calls.filter((call) => call.endpoint === 'detail')).toHaveLength(1)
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
    abortRef(26)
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
  const verified = (candidateSha256: string) =>
    makeRequirement({
      verification: {
        candidateSha256,
        verifiedAt: '2026-12-01T08:00:00Z',
        verdict: 'pass',
        fresh: true,
      },
    })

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
    expect(stateOf('taskDetail')).toMatchObject({
      phase: 'ready',
      key: 'req-1:1:t1',
      data: detail,
      error: '',
    })
    expect(calls.some((call) => call.endpoint === 'task')).toBe(true)

    const taskCalls = calls.filter((call) => call.endpoint === 'task').length
    rerender()
    runEffects()
    await flushMicrotasks()
    expect(calls.filter((call) => call.endpoint === 'task').length).toBe(taskCalls)
  })

  it('reloads a cached task detail when the verification receipt changes within the same plan', async () => {
    const board = makeBoard({
      requirements: [verified('first')],
      tasks: [makeTask()],
    })
    let log = 'old candidate log'
    const calls = stubFetch({
      board: () => board,
      task: () => ({ taskId: 't1', testLogTail: log }),
    })
    render(
      baseSeed({
        auto: false,
        feed: readyFeed(board),
        selection: { kind: 'task', reqId: 'req-1', taskId: 't1', issueId: '' },
      }),
    )
    runEffects()
    await flushMicrotasks()
    expect(stateOf('taskDetail')).toMatchObject({
      phase: 'ready',
      data: { testLogTail: 'old candidate log' },
    })
    const before = calls.filter((call) => call.endpoint === 'task').length
    log = 'new candidate log'
    setStateOf(
      'feed',
      readyFeed(
        makeBoard({
          requirements: [verified('next')],
          tasks: [makeTask()],
        }),
      ),
    )
    rerender()
    runEffects()
    await flushMicrotasks()
    const detail = stateOf('taskDetail')
    expect(calls.filter((call) => call.endpoint === 'task').length).toBeGreaterThan(before)
    expect(detail).toMatchObject({ phase: 'ready', data: { testLogTail: 'new candidate log' } })
  })

  it('ignores a late task detail response after the verification receipt changes', async () => {
    const board = makeBoard({
      requirements: [verified('first')],
      tasks: [makeTask()],
    })
    const firstResponse = pendingPromise<Record<string, unknown>>()
    const secondResponse = pendingPromise<Record<string, unknown>>()
    let index = 0
    stubFetch({
      board: () => board,
      task: () => (index++ === 0 ? firstResponse.promise : secondResponse.promise),
    })
    render(
      baseSeed({
        auto: false,
        feed: readyFeed(board),
        selection: { kind: 'task', reqId: 'req-1', taskId: 't1', issueId: '' },
      }),
    )
    runEffects()
    expect(index).toBe(1)
    setStateOf(
      'feed',
      readyFeed(
        makeBoard({
          requirements: [verified('next')],
          tasks: [makeTask()],
        }),
      ),
    )
    rerender()
    runEffects()
    expect(index).toBe(2)
    firstResponse.resolve({ taskId: 't1', testLogTail: 'old late log' })
    await flushMicrotasks()
    expect(stateOf('taskDetail')).toMatchObject({ phase: 'loading', data: null })
    secondResponse.resolve({ taskId: 't1', testLogTail: 'new log' })
    await flushMicrotasks()
    expect(stateOf('taskDetail')).toMatchObject({
      phase: 'ready',
      data: { testLogTail: 'new log' },
    })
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
    abortRef(28)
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

  it.each(['success', 'failure'])(
    'ignores a late unfiltered page %s after switching to blocked items',
    async (outcome) => {
      vi.stubGlobal('AbortController', undefined)
      const old = pendingPromise<Record<string, unknown>>()
      const blocked = makeIssue({ issueId: 'blocked', priority: 'blocked' })
      const first = queueData({ items: [makeIssue()], nextOffset: 20, total: 21 })
      stubFetch({
        board: () => board,
        attention: (call) =>
          call.body['priority'] === 'blocked'
            ? queueData({ items: [blocked], total: 21 })
            : old.promise,
      })
      const pane = oneType(render(queueSeed(idleState({ phase: 'ready', data: first }))), QueuePane)
      invoke(pane, 'onLoadMore')
      invoke(pane, 'onBlockedOnly', true)
      rerender()
      runEffects()
      await flushMicrotasks()
      if (outcome === 'success') old.resolve(queueData({ items: [makeIssue({ issueId: 'late' })] }))
      else old.reject(new Error('old filter error'))
      await flushMicrotasks()
      const result = oneType(rerender(), QueuePane)
      expect(result.props['rows']).toEqual([expect.objectContaining({ key: 'blocked' })])
      expect(result.props['error']).toBe('')
      expect(result.props['total']).toBe(21)
    },
  )

  it('keeps distinct issues for the same task across overlapping pages and polling', async () => {
    vi.useFakeTimers()
    const items = Array.from({ length: 21 }, (_, index) =>
      makeIssue({ issueId: `issue-${index}`, taskId: 't1' }),
    )
    const first = queueData({ items: items.slice(0, 20), nextOffset: 20, total: 21 })
    stubFetch({
      board: () => board,
      attention: (call) => {
        if (call.body['offset'] === 20)
          return queueData({ items: items.slice(19), offset: 20, total: 21 })
        if (call.body['limit'] === 20) return first
        return queueData({ items, total: 21 })
      },
    })
    render(queueSeed(idleState()))
    runEffects()
    await flushMicrotasks()
    invoke(oneType(rerender(), QueuePane), 'onLoadMore')
    await flushMicrotasks()
    const keys = items.map((item) => ({ key: item['issueId'] }))
    expect(oneType(rerender(), QueuePane).props['rows']).toMatchObject(keys)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(oneType(rerender(), QueuePane).props['rows']).toMatchObject(keys)
  })

  it('refreshes every visible issue across the server page cap and keeps the next page reachable', async () => {
    vi.useFakeTimers()
    const rows = Array.from({ length: 121 }, (_, i) => makeIssue({ issueId: 'item-' + i }))
    const calls = stubFetch({
      board: () => board,
      attention: ({ body }) => {
        const start = Number(body['offset'])
        const limit = Number(body['limit'])
        const stop = start + limit
        return queueData({
          items: rows.slice(start, stop),
          offset: start,
          limit,
          total: 121,
          nextOffset: stop < rows.length ? stop : null,
        })
      },
    })
    render(queueSeed(idleState()))
    runEffects()
    await flushMicrotasks()
    for (let i = 0; i < 5; i++) {
      invoke(oneType(rerender(), QueuePane), 'onLoadMore')
      await flushMicrotasks()
    }
    rows[115] = makeIssue({ issueId: 'changed' })
    await vi.advanceTimersByTimeAsync(15_000)
    const refreshed = oneType(rerender(), QueuePane)
    expect(
      calls
        .filter((c) => c.endpoint === 'attention')
        .slice(-2)
        .map((c) => c.body),
    ).toMatchObject([
      { offset: 0, limit: 100 },
      { offset: 100, limit: 20 },
    ])
    expect(refreshed.props['rows']).toMatchObject(
      rows.slice(0, 120).map((item) => ({ key: item['issueId'] })),
    )
    expect(refreshed.props['hasMore']).toBe(true)
    invoke(refreshed, 'onLoadMore')
    await flushMicrotasks()
    const last = oneType(rerender(), QueuePane)
    expect(last.props['rows']).toHaveLength(121)
    expect(last.props['hasMore']).toBe(false)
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

  it('treats a missing or undefined window confirm as not confirmed', () =>
    asyncResult(() => {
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
    }))
})

function metricsReport(revision?: string) {
  return {
    ...(revision === undefined ? {} : { revision }),
    snapshot: { availability: 'missing' },
    history: { architecture: [] },
  }
}

describe('reliability feed', () => {
  it('loads the reliability report and keeps the data for the same revision', async () => {
    const report = metricsReport('rev-1')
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

  it('accepts a complete report without a revision and preserves it on failure', async () => {
    const report = metricsReport()
    stubFetch({ board: () => makeBoard(), reliability: () => report })
    render(baseSeed({ view: 'reliability', auto: false }))
    runEffects()
    await flushMicrotasks()
    expect(recordOf(stateOf('reliability'))['data']).toEqual(report)

    const previous = metricsReport('old')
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

  it('ends loading when a successful response contains an empty metrics report', async () => {
    stubFetch({ board: () => makeBoard(), reliability: () => ({}) })
    render(baseSeed({ view: 'reliability', auto: false }))
    runEffects()
    await flushMicrotasks()
    expect(stateOf('reliability')).toMatchObject({
      phase: 'error',
      data: null,
      error: 'error.request：reliability',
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
    const calls = stubFetch({ board: () => makeBoard(), reliability: () => metricsReport('a') })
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
    requirements: [makeRequirement({ actions: ['cancel', 'stop', 'verify', 'advance'] })],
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

  it.each(['error', 'success'])(
    'does not attach an old action %s to a new revision or reload its old search',
    async (result) => {
      const prior = pendingPromise<Record<string, unknown>>()
      const latest = makeBoard({ requirements: [makeRequirement({ version: 2 })] })
      const calls = stubFetch({ cancel: () => prior.promise, board: () => latest })
      const initial = actionNode({ appliedQuery: 'old' })
      invoke(oneType(initial, ActionButtons), 'onAction', 'cancel')
      setStateOf('appliedQuery', 'new')
      setStateOf('feed', readyFeed(latest))
      rerender()
      if (result === 'error') prior.reject(new Error('previous revision'))
      else prior.resolve({})
      await flushMicrotasks()
      expect(byClass(rerender(), 'flb-card-action-message')).toHaveLength(0)
      const reloads = calls.filter((x) => x.endpoint === 'board')
      if (result === 'success') expect(reloads.map((x) => x.body['query'])).toEqual(['new'])
      else expect(reloads).toHaveLength(0)
    },
  )

  it('ignores another action while one is busy', () => {
    const calls = stubFetch({})
    const node = actionNode({ action: { busy: 'advance', message: '' } })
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

  it('treats a missing window as permission to continue without an action body', async () => {
    vi.stubGlobal('window', undefined)
    const calls = stubFetch({ stop: () => ({}), board: () => actionBoard })
    const node = actionNode()
    invoke(oneType(node, ActionButtons), 'onAction', 'stop')
    await flushMicrotasks()
    expect(calls.map((call) => call.endpoint)).toEqual(['stop', 'board'])
  })

  it('reports action success and failure messages', async () => {
    const verifyCalls = stubFetch({ verify: () => ({}), board: () => actionBoard })
    const verified = actionNode()
    invoke(oneType(verified, ActionButtons), 'onAction', 'verify')
    await flushMicrotasks()
    expect(stateOf('action')).toEqual({ busy: '', message: 'action.verified' })
    expect(stateOf('detailNonce')).toBe(1)
    expect(verifyCalls.map((call) => call.endpoint)).toEqual(['verify', 'board'])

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
  it('does not attach an old issue to a newer plan reusing both issue and task IDs', () => {
    const board = makeBoard({
      requirements: [makeRequirement({ planVersion: 2 })],
      tasks: [makeTask({ planVersion: 2 })],
      issues: [makeIssue({ taskId: 't1' })],
    })
    const detail = oneType(
      render(
        baseSeed({
          feed: readyFeed(board),
          overlay: 'detail',
          selection: { kind: 'issue', reqId: 'req-1', taskId: 't1', issueId: 'i1', planVersion: 1 },
        }),
      ),
      DetailPane,
    )
    expect(detail.props['task']).toBeNull()
    expect(detail.props['issue']).toBeNull()
    expect(detail.props['requirement']).toBeNull()
  })

  it('remounts the workbench for a different session and cancels old task reads', async () => {
    const board = makeBoard({ requirements: [makeRequirement()], tasks: [makeTask()] })
    const pending = pendingPromise<Record<string, unknown>>()
    const calls = stubFetch({ task: () => pending.promise })
    render(
      baseSeed({
        auto: false,
        feed: readyFeed(board),
        selection: { kind: 'task', reqId: 'req-1', taskId: 't1', issueId: '' },
      }),
    )
    runEffects()
    const oldRead = calls.find((call) => call.endpoint === 'task')
    expect(oldRead?.body).toMatchObject({ sessionId: SESSION, reqId: 'req-1', taskId: 't1' })
    clearEffectCleanups()
    expect(oldRead?.signal).toMatchObject({ aborted: true })
    pending.resolve({ retry: { allowed: true } })
    await flushMicrotasks()
    expect(stateOf('taskDetail')).toMatchObject({ phase: 'loading', data: null })

    const previous = BoardView({ sessionId: SESSION })
    const next = BoardView({ sessionId: 'session-another-workspace' })
    expect(previous).toMatchObject({ props: { key: SESSION } })
    expect(next).toMatchObject({ props: { key: 'session-another-workspace' } })
  })

  it.each([
    { version: 1, planVersion: 2 },
    { version: 2, planVersion: 1 },
  ])('leaves an obsolete task unselected after changing to %o', async (revision) => {
    const previous = makeBoard({ requirements: [makeRequirement()], tasks: [makeTask()] })
    const latest = makeBoard({
      requirements: [makeRequirement(revision)],
      tasks: [makeTask({ planVersion: revision.planVersion, goal: 'New task with the same ID' })],
    })
    const late = pendingPromise<Record<string, unknown>>()
    const calls = stubFetch({ task: () => late.promise })
    const board = render(baseSeed({ auto: false, feed: readyFeed(previous) }))
    invokeArgs(oneType(board, StageBoard), 'onOpenTask', 't1', 'overview')
    rerender()
    runEffects()
    expect(calls.find((call) => call.endpoint === 'task')?.body).toMatchObject({
      reqId: 'req-1',
      planVersion: 1,
      taskId: 't1',
    })

    setStateOf('feed', readyFeed(latest))
    const otherPlan = oneType(rerender(), DetailPane)
    expect(otherPlan.props['task']).toBeNull()
    expect(otherPlan.props['taskDetail']).toMatchObject({ data: null })
    runEffects()
    late.resolve({ retry: { allowed: true }, testLogTail: 'old plan detail' })
    await flushMicrotasks()
    const detail = oneType(rerender(), DetailPane)
    expect(detail.props['task']).toBeNull()
    expect(detail.props['taskDetail']).toMatchObject({ data: null })
    expect(calls.filter((call) => call.endpoint === 'task')).toHaveLength(1)
  })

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
    expect(stateOf('taskDetail')).toMatchObject({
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
    resolved.resolve(metricsReport('r1'))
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

  it('opens project migration from the empty workbench through project materials', async () => {
    const { ProjectMigrationPanel } = await import('../src/client/parts/part-apply-02.js')
    const node = render(baseSeed({ feed: readyFeed(makeBoard()) }))
    expect(elementsOf(node).some((element) => element.type === ProjectMigrationPanel)).toBe(false)
    const maintenance = first(
      node,
      (element) => element.type === 'button' && textOf(element) === 'nav.ops',
    )
    if (!maintenance) throw new Error('missing project maintenance')
    invoke(maintenance, 'onClick')
    const panel = oneType(rerender(), ProjectMigrationPanel)
    expect(panel.props['read']).toBeDefined()
    const empty = oneClass(node, 'flb-empty-large')
    expect(textOf(empty)).toContain('page.empty')
    expect(textOf(empty)).toContain('overview.next.submit')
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

  it('clears the previous requirement point when filtering selects a different requirement', () => {
    const active = makeRequirement({ reqId: 'active' })
    const board = makeBoard({ requirements: [makeRequirement({ status: 'draft' }), active] })
    stubFetch({})
    const initial = render(
      baseSeed({
        feed: readyFeed(board),
        selection: { kind: 'requirement', reqId: 'req-1', taskId: '', issueId: '' },
        requirementDetail: emptyDetail({
          reqId: 'req-1',
          phase: 'ready',
          data: { title: '旧详情' },
        }),
        selectedPoint: 'BP-1',
        filter: 'active',
      }),
    )
    const firstStage = oneType(initial, StageBoard)
    expect(firstStage.props['requirement']).toEqual(active)
    expect(firstStage.props['detail']).toMatchObject({ data: null })
    expect(firstStage.props['selectedPoint']).toBe('')
    runEffects()
    const stage = oneType(rerender(), StageBoard)
    expect(stage.props['requirement']).toEqual(active)
    expect(stage.props['selectedPoint']).toBe('')
  })
})

it.each(['success', 'failure'])(
  'ignores a late ops detail %s after leaving the selected event',
  async (outcome) => {
    const response = pendingPromise<Record<string, unknown>>()
    const calls = stubFetch({ 'ops-detail': () => response.promise })
    render(baseSeed({ view: 'ops', auto: false, opsSelectedId: 'ev-late' }))
    runEffects()
    const detail = stateOf('opsDetail')
    expect(detail).toMatchObject({ phase: 'loading', eventId: 'ev-late' })
    expect(calls.find((call) => call.endpoint === 'ops-detail')?.body).toMatchObject({
      eventId: 'ev-late',
    })
    clearEffectCleanups()
    if (outcome === 'success') response.resolve({ event: { eventId: 'ev-late' } })
    else response.reject(new Error('stale response'))
    await flushMicrotasks()
    expect(stateOf('opsDetail')).toBe(detail)
  },
)
