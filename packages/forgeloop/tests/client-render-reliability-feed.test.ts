import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import type { ElementType } from 'react'

import { BoardView } from '../src/client/parts/part-apply-05'
import { setT } from '../src/client/parts/part-apply-01'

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

const SESSION = 'session-reliability-feed'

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

function recordOf(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {}
}

function metricsReport(revision: string | undefined, marker: string): Record<string, unknown> {
  return {
    ...(revision === undefined ? {} : { revision }),
    marker,
    snapshot: { availability: 'missing' },
    history: { architecture: [] },
  }
}

function reliabilityCalls(calls: readonly EndpointCall[]): EndpointCall[] {
  return calls.filter((call) => call.endpoint === 'reliability')
}

describe('reliability feed refresh consistency', () => {
  it('re-renders with the new report when the revision changes', async () => {
    const first = metricsReport('rev-1', 'first')
    const second = metricsReport('rev-2', 'second')
    let current = first
    const calls = stubFetch({ board: () => makeBoard(), reliability: () => current })
    render(baseSeed({ view: 'reliability', auto: false }))
    runEffects()
    await flushMicrotasks()
    expect(recordOf(stateOf('reliability'))['data']).toBe(first)

    current = second
    rerender()
    runEffects()
    await flushMicrotasks()
    expect(stateOf('reliability')).toMatchObject({ phase: 'ready', error: '' })
    expect(recordOf(stateOf('reliability'))['data']).toBe(second)
    expect(reliabilityCalls(calls).map((call) => call.body['window'])).toEqual(['all', 'all'])
  })

  it('keeps the report object when the revision is unchanged', async () => {
    const report = metricsReport('rev-1', 'stable')
    const calls = stubFetch({ board: () => makeBoard(), reliability: () => report })
    render(baseSeed({ view: 'reliability', auto: false }))
    runEffects()
    await flushMicrotasks()
    const data = recordOf(stateOf('reliability'))['data']
    expect(data).toBe(report)

    rerender()
    runEffects()
    await flushMicrotasks()
    rerender()
    runEffects()
    await flushMicrotasks()
    expect(recordOf(stateOf('reliability'))['data']).toBe(data)
    expect(reliabilityCalls(calls)).toHaveLength(3)
    expect(stateOf('reliability')).toMatchObject({ phase: 'ready', error: '' })
  })

  it('reloads when the window changes even when the revision is unchanged', async () => {
    const report = metricsReport('rev-1', 'windowed')
    const calls = stubFetch({ board: () => makeBoard(), reliability: () => report })
    render(baseSeed({ view: 'reliability', auto: false }))
    runEffects()
    await flushMicrotasks()

    setStateOf('windowKey', '7d')
    rerender()
    runEffects()
    await flushMicrotasks()
    expect(reliabilityCalls(calls).map((call) => call.body['window'])).toEqual(['all', '7d'])
    expect(recordOf(stateOf('reliability'))['data']).toBe(report)
  })

  it('polls at the existing interval without forcing extra reads', async () => {
    vi.useFakeTimers()
    const report = metricsReport('rev-1', 'poll')
    const calls = stubFetch({ board: () => makeBoard(), reliability: () => report })
    render(baseSeed({ view: 'reliability', auto: true }))
    runEffects()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(reliabilityCalls(calls)).toHaveLength(2)
    expect(recordOf(stateOf('reliability'))['data']).toBe(report)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps the newest response when an older reliability request resolves later', async () => {
    vi.useFakeTimers()
    const pending: Array<(value: unknown) => void> = []
    vi.stubGlobal('fetch', (_input: unknown, init?: unknown) => {
      const call = parseCall(init)
      if (call.endpoint !== 'reliability') return Promise.resolve(envelope(makeBoard()))
      return new Promise<unknown>((resolve) => {
        pending.push((value) => {
          resolve(envelope(value))
        })
      })
    })
    render(baseSeed({ view: 'reliability', auto: true }))
    runEffects()
    await flushMicrotasks()
    expect(pending).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(10_000)
    expect(pending).toHaveLength(2)

    pending[1]?.(metricsReport('rev-2', 'fresh'))
    await flushMicrotasks()
    expect(recordOf(stateOf('reliability'))['data']).toMatchObject({ marker: 'fresh' })

    pending[0]?.(metricsReport('rev-1', 'stale'))
    await flushMicrotasks()
    expect(recordOf(stateOf('reliability'))['data']).toMatchObject({ marker: 'fresh' })
  })
})
