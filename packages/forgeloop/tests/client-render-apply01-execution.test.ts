import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { ExecutionProcess } from '../src/client/parts/part-apply-01'
import { Kv } from '../src/client/parts/part-04'

type Translate = (key: string, params?: Readonly<Record<string, string | number>>) => string

interface ElementNode {
  type: unknown
  props: Record<string, unknown>
  children: unknown[]
}

interface HookSlot {
  value: unknown
  set: ((next: unknown) => void) | null
}

type EffectCallback = () => unknown

interface TranslationCall {
  key: string
  params: Readonly<Record<string, string | number>> | undefined
}

const translationCalls: TranslationCall[] = []
const locales = new Map<string, { zh: Record<string, string>; en: Record<string, string> }>()
let translate: Translate = (key) => key

let hookSlots: HookSlot[] = []
let hookCursor = 0
let pendingEffects: EffectCallback[] = []
let effectCleanups: Array<() => void> = []

function interpolate(template: string, params?: Readonly<Record<string, string | number>>): string {
  if (!params) return template
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    Object.hasOwn(params, key) ? String(params[key]) : match,
  )
}

function isUpdater(value: unknown): value is (current: unknown) => unknown {
  return typeof value === 'function'
}

function isRefObject(value: unknown): value is { current: unknown } {
  return typeof value === 'object' && value !== null && 'current' in value
}

function useState(initial: unknown): [unknown, (next: unknown) => void] {
  const index = hookCursor
  hookCursor += 1
  const existing = hookSlots.at(index)
  const slot: HookSlot = existing ?? { value: initial, set: null }
  hookSlots[index] = slot
  if (!slot.set) {
    const update = (next: unknown): void => {
      slot.value = isUpdater(next) ? next(slot.value) : next
    }
    slot.set = update
    return [slot.value, update]
  }
  return [slot.value, slot.set]
}

function useEffect(effect: EffectCallback): void {
  pendingEffects.push(effect)
}

function useRef(initial: unknown): { current: unknown } {
  const index = hookCursor
  hookCursor += 1
  const existing = hookSlots.at(index)
  if (existing && isRefObject(existing.value)) return existing.value
  const created = { current: initial }
  hookSlots[index] = { value: created, set: null }
  return created
}

function useCallback(callback: unknown): unknown {
  return callback
}

function createElement(
  type: unknown,
  props: Record<string, unknown> | null,
  ...children: unknown[]
): ElementNode {
  return { type, props: props ?? {}, children }
}

const fakeReact = { createElement, useState, useEffect, useCallback, useRef }

function beginMount(states: readonly unknown[] = []): void {
  clearEffectCleanups()
  pendingEffects = []
  hookSlots = states.map((value) => ({ value, set: null }))
  hookCursor = 0
}

function beginRender(): void {
  hookCursor = 0
  pendingEffects = []
}

function clearEffectCleanups(): void {
  for (const cleanup of effectCleanups) cleanup()
  effectCleanups = []
}

function isCleanup(value: unknown): value is () => void {
  return typeof value === 'function'
}

function runEffects(): void {
  clearEffectCleanups()
  const queued = pendingEffects
  pendingEffects = []
  for (const effect of queued) {
    const cleanup = effect()
    if (isCleanup(cleanup)) effectCleanups.push(cleanup)
  }
}

function unmount(): void {
  clearEffectCleanups()
  pendingEffects = []
  hookSlots = []
  hookCursor = 0
}

function stateValue(index: number): unknown {
  return hookSlots[index]?.value
}

function setHookValue(index: number, value: unknown): void {
  const slot = hookSlots.at(index)
  if (!slot) throw new Error(`missing hook slot ${String(index)}`)
  slot.value = value
}

function refAt(index: number): { current: unknown } | undefined {
  const value = hookSlots[index]?.value
  return isRefObject(value) ? value : undefined
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 12; index += 1) await Promise.resolve()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

interface ReadStub extends Reader {
  readonly calls: Array<Record<string, unknown>>
}

function unusedRead(): Promise<never> {
  return Promise.reject(new Error('unexpected reader call'))
}

function stubRead(results: Array<() => Promise<ExecutionDataView>> = []): ReadStub {
  const calls: Array<Record<string, unknown>> = []
  return {
    calls,
    read: unusedRead,
    detail: unusedRead,
    execution(body) {
      calls.push(body ?? {})
      const next = results.shift()
      return next ? next() : new Promise<ExecutionDataView>(() => undefined)
    },
    task: unusedRead,
    session: unusedRead,
    board: unusedRead,
    queue: unusedRead,
    attention: unusedRead,
    ops: unusedRead,
    opsDetail: unusedRead,
    reliability: unusedRead,
    product: unusedRead,
    library: unusedRead,
    libraryEntry: unusedRead,
    libraryRebuildStatus: unusedRead,
    libraryRebuildRun: unusedRead,
    libraryRebuildCancel: unusedRead,
    libraryRebuildConfirm: unusedRead,
    projectMigrationPlan: unusedRead,
    projectMigrationRun: unusedRead,
    retry: unusedRead,
  }
}

interface LoaderWindow {
  __ModuleLoader__: {
    load(options: {
      id: string
      factory: (load: (name: string) => unknown) => { apply: (context: unknown) => void }
    }): void
  }
  readonly __registered?: { id: string }
}

beforeAll(async () => {
  const loader: LoaderWindow = {
    __ModuleLoader__: {
      load(options) {
        const exports = options.factory((name) => {
          if (name === 'react') return fakeReact
          throw new Error(`unexpected client require: ${name}`)
        })
        const context = {
          effect: (callback: () => unknown) => {
            callback()
            return () => undefined
          },
          locale: {
            register(
              namespace: string,
              dictionaries: { zh: Record<string, string>; en: Record<string, string> },
            ) {
              locales.set(namespace, dictionaries)
              return () => undefined
            },
            bind(namespace: string) {
              const dictionaries = locales.get(namespace)
              translate = (key, params) => {
                translationCalls.push({ key, params })
                return interpolate(dictionaries?.zh[key] ?? key, params)
              }
              return translate
            },
          },
          slots: {
            inject(_name: string, callback: () => unknown) {
              callback()
              return () => undefined
            },
            register() {
              return () => undefined
            },
          },
          uiConversation: {
            events: {
              register() {
                return () => undefined
              },
            },
          },
        }
        exports.apply(context)
      },
    },
  }
  vi.stubGlobal('window', loader)
  await import('../src/client/parts/zzzz-register.ts')
})

afterEach(() => {
  unmount()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function isElement(value: unknown): value is ElementNode {
  return typeof value === 'object' && value !== null && 'type' in value && 'children' in value
}

function isHandler(value: unknown): value is (event: unknown) => void {
  return typeof value === 'function'
}

function flatten(value: unknown, output: ElementNode[] = []): ElementNode[] {
  if (Array.isArray(value)) {
    for (const child of value) flatten(child, output)
    return output
  }
  if (!isElement(value)) return output
  output.push(value)
  for (const child of value.children) flatten(child, output)
  return output
}

function findAll(root: unknown, predicate: (node: ElementNode) => boolean): ElementNode[] {
  return flatten(root).filter(predicate)
}

function first(root: unknown, predicate: (node: ElementNode) => boolean): ElementNode | undefined {
  return findAll(root, predicate)[0]
}

function propValue(node: unknown, key: string): unknown {
  if (typeof node !== 'object' || node === null || !('props' in node)) return undefined
  const props = node['props']
  return isRecord(props) ? props[key] : undefined
}

function byClass(root: unknown, className: string): ElementNode[] {
  return findAll(root, (node) => node.props['className'] === className)
}

function oneClass(root: unknown, className: string): ElementNode {
  const found = byClass(root, className).at(0)
  if (!found) throw new Error(`缺少 .${className}`)
  return found
}

function byType(root: unknown, type: unknown): ElementNode[] {
  return findAll(root, (node) => node.type === type)
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.map((child) => textOf(child)).join('')
  if (isElement(value)) return value.children.map((child) => textOf(child)).join('')
  return ''
}

function buttonByText(root: unknown, label: string): ElementNode | undefined {
  return first(root, (node) => node.type === 'button' && textOf(node) === label)
}

function kvValue(root: unknown, label: string): string | undefined {
  const node = first(root, (element) => element.type === Kv && element.props['label'] === label)
  return node ? textOf(node) : undefined
}

interface FakeTarget {
  value: string
  checked: boolean
  scrollTop: number
  readonly isConnected: boolean
  closest: (selector: string) => FakeTarget | null
  querySelector: (selector: string) => FakeTarget | null
  focus: () => void
}

function domTarget(
  overrides: { value?: string; checked?: boolean; scrollTop?: number } = {},
): FakeTarget {
  return {
    value: overrides.value ?? '',
    checked: overrides.checked ?? false,
    scrollTop: overrides.scrollTop ?? 0,
    isConnected: true,
    closest: () => null,
    querySelector: () => null,
    focus: () => undefined,
  }
}

function domEvent(
  overrides: { value?: string; checked?: boolean; scrollTop?: number; key?: string } = {},
): Record<string, unknown> {
  const target = domTarget(overrides)
  return {
    target,
    currentTarget: target,
    key: overrides.key,
    detail: 0,
    stopPropagation: () => undefined,
    preventDefault: () => undefined,
  }
}

function invoke(node: ElementNode | undefined, prop: string, event: unknown = domEvent()): void {
  if (!node) throw new Error(`missing element for ${prop}`)
  const handler = node.props[prop]
  if (!isHandler(handler)) throw new Error(`element has no ${prop} handler`)
  handler(event)
}

function stubClipboard(clipboard: unknown): void {
  vi.stubGlobal('navigator', { clipboard })
}

function stubClipboardWrite(write: () => Promise<void>): void {
  stubClipboard({ writeText: write })
}

function makeTask(overrides: Partial<TaskView> = {}): TaskView {
  return {
    taskId: 'task-1',
    reqId: 'req-001',
    planVersion: 2,
    state: 'running',
    goal: '实现客户端执行视图',
    acceptance: '验收标准：覆盖率达标',
    dependsOn: [],
    files: ['src/client/parts/part-apply-01.ts'],
    testCommand: ['npx vitest run'],
    lastActivity: '2026-11-30T08:00:00.000Z',
    ...overrides,
  }
}

function makeExecutionData(overrides: Partial<ExecutionDataView> = {}): ExecutionDataView {
  return {
    attempts: [{ attemptId: 'a1', label: '第一次尝试', available: true }],
    events: [],
    stages: [],
    limit: 100,
    offset: 0,
    total: 10,
    truncated: false,
    stepCount: 3,
    run: 'running',
    lastActivity: '2026-11-30T08:00:00.000Z',
    startedAt: '2026-11-30T07:00:00.000Z',
    requirement: { version: 4 },
    session: { dev: 'dev-session' },
    reqId: 'req-001',
    planVersion: 2,
    reviewPath: '/tmp/review.md',
    test: { path: '/tmp/test.log' },
    ...overrides,
  }
}

function isActivityEvent(value: unknown): value is ActivityEvent {
  return isRecord(value) && typeof value['id'] === 'string' && typeof value['kind'] === 'string'
}

function isStageView(value: unknown): value is StageView {
  return isRecord(value) && typeof value['id'] === 'string' && typeof value['label'] === 'string'
}

function stageView(value: unknown): StageView {
  if (!isStageView(value)) throw new Error('invalid stage fixture')
  return value
}

function makeToolEvent(overrides: Partial<ActivityEvent> = {}): ActivityEvent {
  const event: unknown = {
    id: 'event-tool',
    kind: 'tool',
    at: '2026-11-30T08:01:00.000Z',
    tool: {
      name: 'read_file',
      status: 'completed',
      input: '{"path":"/tmp/a"}',
      output: 'done',
      outputTruncated: false,
      isError: false,
    },
    ...overrides,
  }
  if (!isActivityEvent(event)) throw new Error('invalid tool event fixture')
  return event
}

function makeTextEvent(overrides: Partial<ActivityEvent> = {}): ActivityEvent {
  const event: unknown = {
    id: 'event-text',
    kind: 'message',
    at: '2026-11-30T08:02:00.000Z',
    role: 'assistant',
    text: '进展正常',
    ...overrides,
  }
  if (!isActivityEvent(event)) throw new Error('invalid text event fixture')
  return event
}

function executionProps(
  read: ReadStub,
  overrides: Partial<Parameters<typeof ExecutionProcess>[0]> = {},
): Parameters<typeof ExecutionProcess>[0] {
  return { t: translate, task: makeTask(), active: false, read, ...overrides }
}

function refField(index: number, key: string): unknown {
  const value = refAt(index)?.current
  return isRecord(value) ? value[key] : undefined
}

function stageTexts(root: unknown): string[] {
  return findAll(root, (node) => node.props['className'] === 'flb-exec-stage-text').map((node) =>
    textOf(node),
  )
}

function expectToolStatuses(root: unknown): void {
  const statuses = findAll(root, (element) => element.props['className'] === 'flb-exec-tool-status')
  expect(statuses[1]?.props['data-error']).toBe('true')
  expect(statuses[0]?.props['data-error']).toBeUndefined()
}

async function clickLoadMore(root: unknown, state?: unknown): Promise<Record<string, unknown>> {
  if (state !== undefined) setHookValue(0, state)
  invoke(
    buttonByText(
      root,
      translate('wb.loadMore') + ' · ' + translate('wb.executionTotal', { count: 12 }),
    ),
    'onClick',
  )
  await flushMicrotasks()
  const current = stateValue(0)
  if (!isRecord(current) || !isRecord(current['data'])) throw new Error('执行状态未合并')
  return current['data']
}

async function copyTestLogPath(root: unknown): Promise<void> {
  stubClipboardWrite(() => Promise.resolve())
  invoke(buttonByText(root, translate('wb.copy') + ' · ' + translate('task.testLog')), 'onClick')
  await flushMicrotasks()
}

describe('client execution process', () => {
  it('renders the loading, error and empty placeholders', () => {
    const read = stubRead()
    beginMount([{ phase: 'loading', data: null, error: '' }])
    const loading = ExecutionProcess(executionProps(read))
    expect(loading.props.className).toBe('flb-side-empty')
    expect(textOf(loading)).toBe(translate('wb.loading'))

    beginMount([{ phase: 'error', data: null, error: '执行记录读取失败' }])
    const failed = ExecutionProcess(executionProps(read))
    expect(propValue(failed, 'role')).toBe('alert')
    expect(textOf(failed)).toBe('执行记录读取失败')

    beginMount([{ phase: 'idle', data: null, error: '' }])
    const empty = ExecutionProcess(executionProps(read))
    expect(empty.props.className).toBe('flb-side-empty')
    expect(textOf(empty)).toBe(translate('wb.noExecution'))
  })

  it('renders the toolbar, identity, attempt selector and every stage kind', () => {
    const data = makeExecutionData({
      stages: [
        { id: 'dev', label: '开发', state: 'running', total: 3 },
        {
          id: 'review',
          label: '审查',
          available: true,
          verdict: 'pass',
          sessionId: 'review-session',
        },
        { id: 'formal_test', label: '正式测试', available: true, exitCode: 0, durationMs: 12 },
        { id: 'custom', label: '其他', delivered: true, recordedAt: '2026-11-30T08:00:00.000Z' },
      ],
      attempts: [
        { attemptId: 'a1', label: '第一次', available: true },
        { attemptId: 'a2', label: '第二次', available: false },
      ],
    })
    beginMount([{ phase: 'ready', data, error: '' }, 'a1', false, null, ''])
    const node = ExecutionProcess(executionProps(stubRead()))

    expect(textOf(oneClass(node, 'flb-wb-title'))).toBe(translate('wb.execution'))
    expect(textOf(node)).toContain(translate('wb.executionTotal', { count: 10 }))
    expect(kvValue(node, translate('wb.requirement'))).toBe('req-001 · v4')
    expect(kvValue(node, translate('wb.planLabel'))).toBe(translate('wb.plan', { plan: 2 }))
    expect(kvValue(node, translate('wb.task'))).toBe('task-1 / v2')
    expect(kvValue(node, translate('wb.attempt'))).toBe('a1')
    expect(kvValue(node, translate('wb.session'))).toBe('dev-session')
    expect(kvValue(node, translate('wb.started'))).not.toBeUndefined()
    expect(kvValue(node, translate('wb.lastActivity'))).not.toBeUndefined()

    const select = first(node, (element) => element.type === 'select')
    expect(select?.props['value']).toBe('a1')
    expect(select?.props['aria-label']).toBe(translate('wb.attempt'))
    expect(byType(node, 'option').map((option) => textOf(option))).toEqual([
      '第一次',
      '第二次 · ' + translate('wb.missing'),
    ])
    invoke(select, 'onChange', domEvent({ value: 'a2' }))
    expect(stateValue(1)).toBe('a2')

    const texts = stageTexts(node)
    expect(texts[0]).toBe('running · ' + translate('wb.executionTotal', { count: 3 }))
    expect(texts[1]).toBe('pass · review-session')
    expect(texts[2]).toBe(translate('wb.exitCode') + ': 0 · 12ms')
    expect(texts[3]).toContain(translate('wb.deliveredState'))

    const pause = buttonByText(node, translate('wb.pause'))
    expect(pause).toBeDefined()
    invoke(pause, 'onClick')
    expect(stateValue(2)).toBe(true)
    beginRender()
    const resumed = ExecutionProcess(executionProps(stubRead()))
    expect(buttonByText(resumed, translate('wb.resume'))).toBeDefined()
  })

  it('shows the blocking reason only for a blocked requirement with a reason', () => {
    function render(status: string, blockedReason: string) {
      const data = makeExecutionData({ requirement: { version: 4, status, blockedReason } })
      beginMount([{ phase: 'ready', data, error: '' }, 'a1', false, null, ''])
      return ExecutionProcess(executionProps(stubRead()))
    }
    expect(kvValue(render('blocked', '等待外部依赖'), translate('wb.blocked'))).toBe('等待外部依赖')
    expect(textOf(render('blocked', ''))).not.toContain(translate('wb.blocked'))
    expect(textOf(render('developing', '等待外部依赖'))).not.toContain('等待外部依赖')
  })

  it('renders the empty stage texts and missing identity fallbacks', () => {
    const data = makeExecutionData({
      attempts: undefined,
      events: undefined,
      stages: [
        { id: 'dev', label: '开发' },
        { id: 'review', label: '审查', available: false },
        { id: 'review', label: '审查二', available: true },
        { id: 'formal_test', label: '正式测试', available: false },
        stageView({
          id: 'formal_test',
          label: '正式测试二',
          available: true,
          exitCode: null,
          durationMs: null,
        }),
        { id: 'custom', label: '其他', delivered: false },
      ],
      test: undefined,
      session: undefined,
      reqId: undefined,
      requirement: undefined,
      planVersion: undefined,
      total: undefined,
      stepCount: undefined,
      reviewPath: undefined,
    })
    beginMount([{ phase: 'ready', data, error: '' }, '', false, null, ''])
    const node = ExecutionProcess(executionProps(stubRead()))

    expect(kvValue(node, translate('wb.requirement'))).toBe('undefined · v?')
    expect(kvValue(node, translate('wb.planLabel'))).toBe(translate('wb.plan', { plan: 0 }))
    expect(kvValue(node, translate('wb.attempt'))).toBe(translate('wb.missing'))
    expect(kvValue(node, translate('wb.session'))).toBe(translate('wb.sessionUnavailable'))
    expect(byType(node, 'option')).toHaveLength(0)
    expect(buttonByText(node, translate('wb.copy'))).toBeUndefined()
    expect(
      buttonByText(node, translate('wb.copy') + ' · ' + translate('task.testLog')),
    ).toBeUndefined()

    const texts = stageTexts(node)
    expect(texts[0]).toBe('—')
    expect(texts[1]).toBe(translate('wb.missing'))
    expect(texts[2]).toBe('—')
    expect(texts[3]).toBe(translate('wb.missing'))
    expect(texts[4]).toBe(translate('wb.exitCode') + ': —')
    expect(texts[5]).toBe(translate('wb.missing'))

    expect(textOf(node)).toContain(translate('wb.noExecution'))
  })
})

describe('client execution events', () => {
  it('renders tool and message events with their status and truncation notes', async () => {
    const longText = 'x'.repeat(501)
    const events = [
      makeToolEvent(),
      makeToolEvent({
        id: 'tool-failed',
        tool: { name: 'write_file', status: 'failed', input: '', output: '', isError: true },
      }),
      makeToolEvent({
        id: 'tool-pending',
        tool: { name: 'wait', status: 'queued', outputTruncated: true },
      }),
      makeTextEvent({
        id: 'phase',
        kind: 'phase',
        at: '2026-11-30T08:03:00.000Z',
        title: '分析阶段',
        text: '',
      }),
      makeTextEvent({
        id: 'user',
        role: 'user',
        at: '2026-11-30T08:04:00.000Z',
        text: '请继续执行',
        textTruncated: true,
      }),
      makeTextEvent(),
      makeTextEvent({ id: 'long', text: longText }),
      makeTextEvent({ id: 'empty', text: '' }),
    ]
    const data = makeExecutionData({ events, total: 12, truncated: true, stepCount: 4 })
    beginMount([{ phase: 'ready', data, error: '' }, 'a1', false, null, ''])
    const read = stubRead([
      () =>
        Promise.resolve(
          makeExecutionData({
            total: 12,
            limit: 100,
            events: [makeTextEvent({ id: 'extra' })],
          }),
        ),
      () =>
        Promise.resolve(
          makeExecutionData({
            total: 12,
            limit: 50,
            events: [makeTextEvent({ id: 'extra-2' })],
          }),
        ),
      () => Promise.resolve(makeExecutionData({ total: 5, limit: undefined, events: undefined })),
    ])
    const node = ExecutionProcess(executionProps(read))

    expect(textOf(node)).toContain(translate('wb.tool') + ' · read_file')
    expect(textOf(node)).toContain(translate('wb.toolCompleted'))
    expect(textOf(node)).toContain(translate('wb.toolFailed'))
    expect(textOf(node)).toContain(translate('wb.toolPending'))
    expect(textOf(node)).toContain(translate('wb.steps', { count: 4 }))
    expect(textOf(node)).toContain('分析阶段')
    expect(textOf(node)).toContain(translate('wb.taskInput'))
    expect(textOf(node)).toContain(translate('wb.publicMessage'))
    expect(textOf(node)).toContain(translate('wb.toolInput'))
    expect(textOf(node)).toContain(translate('wb.toolOutput'))
    expect(textOf(node)).toContain(translate('wb.truncated'))
    expect(textOf(node)).toContain('请继续执行')
    expect(textOf(node)).toContain('x'.repeat(80))

    expectToolStatuses(node)

    const timeline = byClass(node, 'flb-exec-timeline')[0]
    invoke(timeline, 'onScroll', domEvent({ scrollTop: 55 }))
    expect(refAt(8)?.current).toBe(55)

    const mergedData = await clickLoadMore(node)
    expect(read.calls).toEqual([
      { reqId: 'req-001', planVersion: 2, taskId: 'task-1', offset: events.length, limit: 100 },
    ])
    const mergedEvents = mergedData['events']
    if (!Array.isArray(mergedEvents)) throw new Error('execution events were not merged')
    expect(mergedEvents).toHaveLength(events.length + 1)
    expect(mergedData['limit']).toBe(200)
    expect(mergedData['phase']).toBeUndefined()

    const replacedData = await clickLoadMore(node, { phase: 'loading', data: null, error: '' })
    expect(replacedData['limit']).toBe(50)
    expect(replacedData['events']).toHaveLength(1)

    const emptyData = await clickLoadMore(node, {
      phase: 'ready',
      data: { total: 12, limit: undefined, events: undefined },
      error: '',
    })
    expect(emptyData['events']).toEqual([])
    expect(emptyData['limit']).toBe(0)

    await copyTestLogPath(node)
    expect(stateValue(4)).toBe(translate('wb.copied'))
  })

  it('passes an empty review path to the clipboard', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    stubClipboardWrite(writeText)
    const data = makeExecutionData({ reviewPath: undefined })
    beginMount([{ phase: 'ready', data, error: '' }, 'a1', false, null, ''])
    const node = ExecutionProcess(executionProps(stubRead()))
    invoke(buttonByText(node, translate('wb.copy') + ' · ' + translate('task.review')), 'onClick')
    await flushMicrotasks()
    expect(writeText).not.toHaveBeenCalled()
    expect(stateValue(4)).toBe('')
  })

  it('renders zero counters and an empty load-more total', () => {
    const data = makeExecutionData({
      stepCount: undefined,
      total: undefined,
      truncated: true,
      events: [],
      stages: undefined,
      attempts: [{ attemptId: 'a1', label: '第一次', available: true }],
    })
    beginMount([{ phase: 'ready', data, error: '' }, 'a1', false, null, ''])
    const node = ExecutionProcess(executionProps(stubRead()))
    expect(textOf(node)).toContain(translate('wb.steps', { count: 0 }))
    expect(
      buttonByText(
        node,
        translate('wb.loadMore') + ' · ' + translate('wb.executionTotal', { count: 0 }),
      ),
    ).toBeDefined()
  })

  it('keeps candidate evidence and the original failure separate', () => {
    const data = {
      ...makeExecutionData(),
      evidence: { workspacePath: '/dev/work-a' },
      artifact: { taskId: 'task-a', baselineCommit: 'base-a', candidateSha256: 'sha-a' },
      attempts: [
        { attemptId: 'a1', label: 'current', available: true },
        { attemptId: 'round:r2', label: 'failed', summary: 'type mismatch', stage: 'build' },
      ],
    }
    beginMount([{ phase: 'ready', data, error: '' }, 'a1', false, null, ''])
    const current = textOf(ExecutionProcess(executionProps(stubRead())))
    expect(current).toContain('/dev/work-a')
    expect(current).toContain('base-a')
    expect(current).toContain('sha-a')
    expect(current).not.toContain('type mismatch')
    beginMount([{ phase: 'ready', data, error: '' }, 'round:r2', false, null, ''])
    const failed = ExecutionProcess(executionProps(stubRead()))
    expect(textOf(failed)).toContain('type mismatch')
    expect(textOf(failed)).toContain('build')
    expect(textOf(failed)).not.toContain('sha-a')
    expect(textOf(failed)).not.toContain('dev-session')
    expect(byClass(failed, 'flb-hier-actions')).toHaveLength(0)
  })

  it('shows a historical attempt placeholder instead of a timeline', () => {
    const data = makeExecutionData({
      attempts: [
        { attemptId: 'a1', label: '第一次', available: true },
        { attemptId: 'a2', label: '第二次', available: true },
      ],
      total: 0,
    })
    beginMount([{ phase: 'ready', data, error: '' }, 'a2', false, null, ''])
    const historical = ExecutionProcess(executionProps(stubRead()))
    expect(textOf(historical)).toContain(translate('wb.attemptUnavailable'))
    expect(byClass(historical, 'flb-exec-timeline')).toHaveLength(0)
  })

  it('explains why an unavailable current attempt has no events', () => {
    const data = makeExecutionData({
      attempts: [{ attemptId: 'a1', label: '第一次', available: false, reason: '执行记录已过期' }],
      total: 0,
    })
    beginMount([{ phase: 'ready', data, error: '' }, 'a1', false, null, ''])
    const node = ExecutionProcess(executionProps(stubRead()))
    expect(textOf(node)).toContain(translate('wb.noExecution') + ' 执行记录已过期')
    expect(byClass(node, 'flb-exec-timeline')).toHaveLength(0)
  })
})

describe('client execution polling', () => {
  it('renders the incoming activity notice and applies the refresh', () => {
    const data = makeExecutionData({ total: 10 })
    const incoming = makeExecutionData({ total: 21 })
    beginMount([{ phase: 'ready', data, error: '' }, 'a1', false, incoming, ''])
    const node = ExecutionProcess(executionProps(stubRead()))

    const notice = byClass(node, 'flb-exec-notice')[0]
    expect(textOf(notice)).toContain(translate('wb.newEvents'))
    expect(textOf(notice)).toContain(translate('wb.executionTotal', { count: 21 }))

    const scroll = refAt(7)
    if (scroll) scroll.current = { scrollTop: 0 }
    const scrollTop = refAt(8)
    if (scrollTop) scrollTop.current = 17
    vi.stubGlobal('requestAnimationFrame', (callback: () => void) => {
      callback()
      return 0
    })
    invoke(buttonByText(notice, translate('page.refresh')), 'onClick')
    expect(stateValue(0)).toMatchObject({ phase: 'ready', data: incoming })
    expect(stateValue(3)).toBeNull()
    expect(refField(7, 'scrollTop')).toBe(17)

    beginMount([{ phase: 'ready', data, error: '' }, 'a1', false, { total: undefined }, ''])
    const unknownTotal = ExecutionProcess(executionProps(stubRead()))
    expect(textOf(unknownTotal)).toContain(
      translate('wb.newEvents') + ' · ' + translate('wb.executionTotal', { count: 0 }),
    )
  })

  it('applies incoming activity even if the timeline is unmounted before the animation frame', () => {
    const incoming = makeExecutionData({ total: 8 })
    beginMount([
      { phase: 'ready', data: makeExecutionData({ total: 2 }), error: '' },
      'a1',
      false,
      incoming,
      '',
    ])
    const node = ExecutionProcess(executionProps(stubRead()))
    const notice = oneClass(node, 'flb-exec-notice')
    const frames: Array<() => void> = []
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => frames.push(run))
    invoke(buttonByText(notice, translate('page.refresh')), 'onClick')
    expect(frames).toHaveLength(1)
    for (const run of frames) run()
    expect(stateValue(0)).toMatchObject({ phase: 'ready', data: incoming })
    expect(stateValue(3)).toBeNull()
  })

  it('copies the session, review path and test log path', async () => {
    stubClipboardWrite(() => Promise.resolve())
    const data = makeExecutionData()
    beginMount([{ phase: 'ready', data, error: '' }, 'a1', false, null, ''])
    const node = ExecutionProcess(executionProps(stubRead()))

    invoke(buttonByText(node, translate('wb.copy')), 'onClick')
    await flushMicrotasks()
    expect(stateValue(4)).toBe(translate('wb.copied'))

    beginRender()
    const withMessage = ExecutionProcess(executionProps(stubRead()))
    expect(textOf(oneClass(withMessage, 'flb-card-action-message'))).toBe(translate('wb.copied'))
    expect(
      buttonByText(withMessage, translate('wb.copy') + ' · ' + translate('task.review')),
    ).toBeDefined()
    expect(
      buttonByText(withMessage, translate('wb.copy') + ' · ' + translate('task.testLog')),
    ).toBeDefined()

    invoke(
      buttonByText(withMessage, translate('wb.copy') + ' · ' + translate('task.review')),
      'onClick',
    )
    await flushMicrotasks()
    expect(stateValue(4)).toBe(translate('wb.copied'))
  })

  it('refreshes in place and guards against overlapping requests', async () => {
    const first = makeExecutionData({
      attempts: [{ attemptId: 'a9', label: '第九次', available: true }],
    })
    const read = stubRead([() => Promise.resolve(first)])
    beginMount([{ phase: 'ready', data: makeExecutionData(), error: '' }, 'a1', false, null, ''])
    const node = ExecutionProcess(executionProps(read))
    const scroll = refAt(7)
    if (scroll) scroll.current = { scrollTop: 33 }

    invoke(buttonByText(node, translate('page.refresh')), 'onClick')
    expect(read.calls[0]).toMatchObject({ offset: 0, limit: 100 })
    expect(stateValue(0)).toMatchObject({ phase: 'refreshing' })
    await flushMicrotasks()
    expect(stateValue(0)).toMatchObject({ phase: 'ready' })
    expect(stateValue(1)).toBe('a9')
    expect(refAt(8)?.current).toBe(33)

    invoke(buttonByText(node, translate('page.refresh')), 'onClick')
    invoke(buttonByText(node, translate('page.refresh')), 'onClick')
    expect(read.calls).toHaveLength(2)
  })

  it('loads on mount, records the scroll offset and reports a failed load', async () => {
    const loaded = makeExecutionData({
      attempts: [{ attemptId: 'a9', label: '第九次', available: true }],
    })
    const read = stubRead([() => Promise.resolve(loaded)])
    beginMount([{ phase: 'idle', data: null, error: '' }])
    ExecutionProcess(executionProps(read))
    const scroll = refAt(7)
    if (scroll) scroll.current = { scrollTop: 42 }
    runEffects()
    await flushMicrotasks()
    expect(read.calls[0]).toEqual({
      reqId: 'req-001',
      planVersion: 2,
      taskId: 'task-1',
      offset: 0,
      limit: 100,
    })
    expect(stateValue(0)).toMatchObject({ phase: 'ready', data: loaded })
    expect(stateValue(1)).toBe('a9')
    expect(refAt(8)?.current).toBe(42)

    const failing = stubRead([() => Promise.reject(new Error('网络失败'))])
    beginMount([{ phase: 'idle', data: null, error: '' }])
    ExecutionProcess(executionProps(failing))
    runEffects()
    await flushMicrotasks()
    expect(stateValue(0)).toMatchObject({ phase: 'error', error: '网络失败' })

    const noAttempts = stubRead([() => Promise.resolve(makeExecutionData({ attempts: [] }))])
    beginMount([{ phase: 'idle', data: null, error: '' }])
    ExecutionProcess(executionProps(noAttempts))
    runEffects()
    await flushMicrotasks()
    expect(stateValue(0)).toMatchObject({ phase: 'ready' })
    expect(stateValue(1)).toBe('')
  })

  it('skips polling unless an active, available current attempt is selected', () => {
    vi.useFakeTimers()
    const available = makeExecutionData({
      attempts: [{ attemptId: 'a1', label: '第一次', available: true }],
    })
    const unavailable = makeExecutionData({
      attempts: [{ attemptId: 'a1', label: '第一次', available: false }],
    })
    const noAttempts = makeExecutionData({ attempts: [] })
    const cases: Array<{
      states: readonly unknown[]
      active: boolean
      data: unknown
      label: string
    }> = [
      {
        states: [{ phase: 'ready', data: available, error: '' }, 'a1', true, null, ''],
        active: true,
        data: available,
        label: 'paused',
      },
      {
        states: [{ phase: 'ready', data: available, error: '' }, 'a1', false, null, ''],
        active: false,
        data: available,
        label: 'inactive',
      },
      {
        states: [{ phase: 'loading', data: null, error: '' }, '', false, null, ''],
        active: true,
        data: null,
        label: 'no data',
      },
      {
        states: [{ phase: 'ready', data: noAttempts, error: '' }, '', false, null, ''],
        active: true,
        data: noAttempts,
        label: 'no attempts',
      },
      {
        states: [{ phase: 'ready', data: available, error: '' }, 'other', false, null, ''],
        active: true,
        data: available,
        label: 'attempt mismatch',
      },
      {
        states: [{ phase: 'ready', data: unavailable, error: '' }, 'a1', false, null, ''],
        active: true,
        data: unavailable,
        label: 'attempt unavailable',
      },
    ]
    for (const item of cases) {
      beginMount(item.states)
      ExecutionProcess(executionProps(stubRead(), { active: item.active }))
      runEffects()
      expect(vi.getTimerCount(), item.label).toBe(0)
    }
  })

  it('polls the timeline, proposes new activity and merges stage updates', async () => {
    vi.useFakeTimers()
    const initial = makeExecutionData({
      attempts: [{ attemptId: 'a1', label: '第一次', available: true }],
      events: undefined,
    })
    const incoming = makeExecutionData({ total: 12 })
    const merged = makeExecutionData({
      total: 10,
      stages: [{ id: 'dev', label: '开发', state: 'running' }],
      run: 'done',
      lastActivity: '2026-11-30T09:00:00.000Z',
    })
    const read = stubRead([
      () => Promise.resolve(initial),
      () => Promise.resolve(incoming),
      () => Promise.resolve(merged),
      () => Promise.reject(new Error('poll failed')),
      () => new Promise<ExecutionDataView>(() => undefined),
    ])
    beginMount([{ phase: 'ready', data: initial, error: '' }, 'a1', false, null, ''])
    const node = ExecutionProcess(executionProps(read, { active: true }))
    runEffects()
    await flushMicrotasks()
    expect(vi.getTimerCount()).toBe(1)

    await vi.advanceTimersByTimeAsync(4000)
    expect(stateValue(3)).toMatchObject({ total: 12 })

    await vi.advanceTimersByTimeAsync(4000)
    expect(stateValue(0)).toMatchObject({
      phase: 'ready',
      data: { stages: [{ id: 'dev', label: '开发', state: 'running' }], run: 'done' },
    })

    await vi.advanceTimersByTimeAsync(4000)
    expect(stateValue(0)).toMatchObject({ phase: 'ready' })

    const dataRef = refAt(6)
    if (dataRef) dataRef.current = null
    await vi.advanceTimersByTimeAsync(4000)
    expect(read.calls).toHaveLength(4)
    if (dataRef) dataRef.current = initial

    await vi.advanceTimersByTimeAsync(4000)
    expect(read.calls).toHaveLength(5)
    await vi.advanceTimersByTimeAsync(4000)
    expect(read.calls).toHaveLength(6)

    invoke(buttonByText(node, translate('page.refresh')), 'onClick')
    expect(read.calls).toHaveLength(7)
    await vi.advanceTimersByTimeAsync(4000)
    expect(read.calls).toHaveLength(7)

    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('ignores a poll update after the view was reset', async () => {
    vi.useFakeTimers()
    const initial = makeExecutionData({
      total: undefined,
      attempts: [{ attemptId: 'a1', label: '第一次', available: true }],
    })
    const read = stubRead([
      () => Promise.resolve(initial),
      () => Promise.resolve(makeExecutionData({ total: undefined })),
    ])
    beginMount([{ phase: 'ready', data: initial, error: '' }, 'a1', false, null, ''])
    ExecutionProcess(executionProps(read, { active: true }))
    runEffects()
    await flushMicrotasks()
    setHookValue(0, { phase: 'loading', data: null, error: '' })
    await vi.advanceTimersByTimeAsync(4000)
    expect(stateValue(0)).toMatchObject({ phase: 'loading', data: null })
    unmount()
  })
})
