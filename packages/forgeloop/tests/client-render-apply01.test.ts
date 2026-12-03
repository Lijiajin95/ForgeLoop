import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  AllTasksPane,
  DetailPane,
  ExecutionProcess,
  GATE_TONES,
  IssueOverview,
  OPS_MONITOR_TONE,
  OPS_SEVERITY_TONE,
  OPS_STATE_TONE,
  QueuePane,
  RELIABILITY_WINDOW_KEYS,
  RelationsPanel,
  ReliabilityKpi,
  RequirementActivity,
  RequirementTests,
  TaskOverview,
  TaskRow,
  TestsPanel,
  VersionPanel,
  reliabilityDuration,
  reliabilityPercent,
  reliabilitySeconds,
  reliabilityUnit,
  reliabilityWeek,
  setT,
  wbCopy,
  wbIssueFor,
  wbPredecessors,
  wbStateLabel,
  wbStateTone,
  wbSuccessors,
  wbTasksOf,
  t as moduleT,
} from '../src/client/parts/part-apply-01'
import { ActionButtons, BulletList, Kv, RequirementDetail } from '../src/client/parts/part-04'
import { Chip } from '../src/client/parts/shared'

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

type EffectCallback = () => (() => void) | void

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
  const existing = hookSlots[index]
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
  const existing = hookSlots[index]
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

function stateValue(index: number): unknown {
  return hookSlots[index]?.value
}

function setHookValue(index: number, value: unknown): void {
  const slot = hookSlots[index]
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

interface LoaderWindow {
  __ModuleLoader__: {
    load(options: {
      id: string
      factory: (load: (name: string) => unknown) => { apply: (context: unknown) => void }
    }): void
  }
  readonly __registered?: { id: string }
}

let registeredId = ''

beforeAll(async () => {
  const loader: LoaderWindow = {
    __ModuleLoader__: {
      load(options) {
        registeredId = options.id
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

function required<T>(value: T | undefined, name: string): T {
  if (value === undefined) throw new Error(`missing fixture field: ${name}`)
  return value
}

function byClass(root: unknown, className: string): ElementNode[] {
  return findAll(root, (node) => node.props['className'] === className)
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

function buttonContaining(root: unknown, text: string): ElementNode | undefined {
  return first(root, (node) => node.type === 'button' && textOf(node).includes(text))
}

function chipWithText(root: unknown, label: string): ElementNode | undefined {
  return first(root, (node) => node.type === Chip && textOf(node) === label)
}

type ComponentFunction = (props: Record<string, unknown>) => unknown

function isComponentFunction(value: unknown): value is ComponentFunction {
  return typeof value === 'function'
}

function renderComponent(node: ElementNode | undefined): unknown {
  if (!node || !isComponentFunction(node.type)) throw new Error('missing component element')
  return node.type(node.props)
}

function renderedOfType(root: unknown, type: unknown): unknown[] {
  return byType(root, type).map((node) => renderComponent(node))
}

type VersionPanelArgs = Parameters<typeof VersionPanel>[0]

function isVersionPanelArgs(value: unknown): value is VersionPanelArgs {
  return isRecord(value)
}

function firstComponentWithProp(root: unknown, prop: string): ElementNode | undefined {
  return first(root, (node) => typeof node.type === 'function' && prop in node.props)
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

function makeRequirement(overrides: Partial<RequirementView> = {}): RequirementView {
  return {
    reqId: 'req-001',
    status: 'draft',
    version: 3,
    title: '客户端详情需求',
    planVersion: 2,
    actions: ['plan', 'approve'],
    ...overrides,
  }
}

function makeIssue(overrides: Partial<IssueView> = {}): IssueView {
  return {
    issueId: 'issue-1',
    reqId: 'req-001',
    title: '执行失败',
    detail: '失败详情',
    severity: 'blocking',
    kind: 'blocking',
    taskId: 'task-1',
    ...overrides,
  }
}

function makeRetry(overrides: Partial<RetryView> = {}): RetryView {
  return { key: 'retry', busy: false, message: '', ...overrides }
}

type DetailStateFixture = Omit<DetailStateView, 'reqId'> & { reqId?: string }

function makeDetailState(overrides: Partial<DetailStateFixture> = {}): DetailStateFixture {
  return { phase: 'ready', reqId: 'req-001', data: {}, error: '', ...overrides }
}

describe('client workbench state copy', () => {
  it('maps each workbench state onto its task dictionary key', () => {
    for (const state of [
      'running',
      'failed',
      'blocked',
      'awaiting_input',
      'awaiting_user',
      'delivered',
      'pending',
    ]) {
      expect(wbStateLabel(translate, state), state).toBe(translate(`task.${state}`))
    }
  })

  it('falls back to the requirement status label for unknown states', () => {
    expect(wbStateLabel(translate, 'draft')).toBe(translate('status.draft'))
    expect(wbStateLabel(translate, 'mystery')).toBe('mystery')
    expect(wbStateLabel(translate, '')).toBe('—')
  })

  it('maps states onto tones and defaults unknown states to idle', () => {
    expect(wbStateTone('running')).toBe('warn')
    expect(wbStateTone('failed')).toBe('error')
    expect(wbStateTone('delivered')).toBe('success')
    expect(wbStateTone('no-such-state')).toBe('idle')
  })
})

describe('client workbench lookups', () => {
  it('finds the issue that belongs to both the requirement and the task', () => {
    const issue = makeIssue()
    const task = makeTask()
    expect(wbIssueFor([issue, makeIssue({ taskId: 'task-9' })], task)).toBe(issue)
    expect(wbIssueFor([makeIssue({ reqId: 'req-999' })], task)).toBeUndefined()
    expect(wbIssueFor([], task)).toBeUndefined()
  })

  it('keeps only tasks of the requirement plan version', () => {
    const requirement = makeRequirement()
    const current = makeTask()
    const otherPlan = makeTask({ taskId: 'task-2', planVersion: 1 })
    const otherRequirement = makeTask({ taskId: 'task-3', reqId: 'req-999' })
    expect(wbTasksOf([current, otherPlan, otherRequirement], requirement)).toEqual([current])
    expect(wbTasksOf([], requirement)).toEqual([])
  })

  it('maps dependency ids onto existing tasks and drops unknown ids', () => {
    const predecessor = makeTask({ taskId: 'task-0', state: 'delivered' })
    const task = makeTask({ dependsOn: ['task-0', 'ghost'] })
    expect(wbPredecessors([predecessor, task], task)).toEqual([predecessor])
    expect(wbPredecessors([task], task)).toEqual([])
    expect(wbPredecessors([predecessor, task], predecessor)).toEqual([])
  })

  it('finds every task that depends on the given task', () => {
    const task = makeTask()
    const successor = makeTask({ taskId: 'task-9', dependsOn: ['task-1'] })
    const unrelated = makeTask({ taskId: 'task-8', dependsOn: [] })
    expect(wbSuccessors([task, successor, unrelated], task)).toEqual([successor])
    expect(wbSuccessors([task], task)).toEqual([])
  })
})

describe('client clipboard copy', () => {
  it('does nothing when there is no text to copy', () => {
    const notify = vi.fn()
    wbCopy('', translate, notify)
    expect(notify).not.toHaveBeenCalled()
  })

  it('asks for manual copying when the clipboard API is unavailable', () => {
    const notify = vi.fn()
    vi.stubGlobal('navigator', {})
    wbCopy('/tmp/report.log', translate, notify)
    expect(notify).toHaveBeenCalledWith(translate('wb.copyFailed') + ': /tmp/report.log')
  })

  it('asks for manual copying when writeText is missing', () => {
    const notify = vi.fn()
    stubClipboard({ writeText: 'not-a-function' })
    wbCopy('/tmp/report.log', translate, notify)
    expect(notify).toHaveBeenCalledWith(translate('wb.copyFailed') + ': /tmp/report.log')
  })

  it('confirms a successful clipboard write', async () => {
    const notify = vi.fn()
    const writeText = vi.fn(() => Promise.resolve())
    stubClipboardWrite(writeText)
    wbCopy('/tmp/report.log', translate, notify)
    await flushMicrotasks()
    expect(writeText).toHaveBeenCalledWith('/tmp/report.log')
    expect(notify).toHaveBeenCalledWith(translate('wb.copied'))
  })

  it('reports a rejected clipboard write', async () => {
    const notify = vi.fn()
    stubClipboardWrite(() => Promise.reject(new Error('denied')))
    wbCopy('/tmp/report.log', translate, notify)
    await flushMicrotasks()
    expect(notify).toHaveBeenCalledWith(translate('wb.copyFailed') + ': /tmp/report.log')
  })
})

describe('client task row', () => {
  const predecessor = makeTask({ taskId: 'task-0', state: 'delivered', goal: '前置任务' })
  const task = makeTask({
    taskId: 'task-1',
    state: 'failed',
    goal: '实现任务行',
    dependsOn: ['task-0'],
    failureReason: '测试失败',
  })
  const successor = makeTask({ taskId: 'task-9', state: 'pending', dependsOn: ['task-1'] })
  const issue = makeIssue({ taskId: 'task-1' })

  function renderRow(overrides: Partial<Parameters<typeof TaskRow>[0]> = {}) {
    return TaskRow({
      t: translate,
      task,
      tasks: [predecessor, task, successor],
      issue,
      selected: true,
      onOpenTask: vi.fn(),
      onOpenIssue: vi.fn(),
      ...overrides,
    })
  }

  it('renders identity, state chip, activity, dependencies and issue link', () => {
    const onOpenTask = vi.fn()
    const onOpenIssue = vi.fn()
    const node = renderRow({ onOpenTask, onOpenIssue })
    expect(node.type).toBe('article')
    expect(node.props.className).toBe('flb-hier-card')
    expect(node.props['data-selected']).toBe('true')
    expect(textOf(node)).toContain('task-1')
    expect(textOf(node)).toContain('实现任务行')
    expect(chipWithText(node, translate('task.failed'))?.props['tone']).toBe('error')
    expect(textOf(node)).toContain(translate('wb.lastActivity') + ':')
    expect(textOf(node)).toContain('task-0 · ' + translate('task.delivered'))
    expect(textOf(node)).toContain(translate('wb.successors') + ': task-9')
    expect(
      byClass(node, 'flb-card-failure')[0] && textOf(byClass(node, 'flb-card-failure')[0]),
    ).toBe('测试失败')
    expect(byClass(node, 'flb-hier-issue')[0] && textOf(byClass(node, 'flb-hier-issue')[0])).toBe(
      '⚠ ' + issue.title,
    )

    invoke(buttonByText(node, 'task-0 · ' + translate('task.delivered')), 'onClick')
    expect(onOpenTask).toHaveBeenCalledWith('req-001', 'task-0', 'relations')

    invoke(byClass(node, 'flb-hier-issue')[0], 'onClick')
    expect(onOpenIssue).toHaveBeenCalledWith(issue)

    invoke(buttonByText(node, '实现任务行'), 'onClick')
    expect(onOpenTask).toHaveBeenCalledWith('req-001', 'task-1', 'overview')

    invoke(buttonByText(node, translate('wb.openExecution')), 'onClick')
    expect(onOpenTask).toHaveBeenCalledWith('req-001', 'task-1', 'activity')

    invoke(buttonByText(node, translate('wb.openTask')), 'onClick')
    expect(onOpenTask).toHaveBeenCalledWith('req-001', 'task-1', 'overview')
  })

  it('renders the pending fallback without predecessors, successors or issue', () => {
    const bare = makeTask({
      taskId: 'task-5',
      state: 'pending',
      goal: '等待中的任务',
      lastActivity: '',
      dependsOn: ['ghost'],
    })
    const node = renderRow({
      task: bare,
      tasks: [bare],
      issue: undefined,
      selected: undefined,
    })
    expect(node.props['data-selected']).toBeUndefined()
    expect(textOf(node)).toContain(translate('wb.pendingState'))
    expect(textOf(node)).toContain(translate('wb.noPredecessors'))
    expect(textOf(node)).not.toContain(translate('wb.successors'))
    expect(byClass(node, 'flb-hier-issue')).toHaveLength(0)
    expect(byClass(node, 'flb-card-failure')).toHaveLength(0)
  })
})

describe('client relations panel', () => {
  const requirement = makeRequirement()
  const delivered = makeTask({ taskId: 'task-0', state: 'delivered', dependsOn: [] })
  const waiting = makeTask({ taskId: 'task-1', state: 'pending', dependsOn: ['task-0'] })
  const current = makeTask({
    taskId: 'task-2',
    state: 'running',
    dependsOn: ['task-0', 'task-1'],
  })
  const successor = makeTask({ taskId: 'task-3', state: 'pending', dependsOn: ['task-2'] })
  const solo = makeTask({ taskId: 'task-4', state: 'pending', dependsOn: [] })
  const tasks = [delivered, waiting, current, successor, solo]

  it('draws predecessor and successor edges of the current task', () => {
    const onOpenTask = vi.fn()
    const node = RelationsPanel({ t: translate, requirement, current, tasks, onOpenTask })
    expect(byClass(node, 'flb-rel-edge')).toHaveLength(3)
    expect(findAll(node, (element) => textOf(element) === '→')).toHaveLength(3)
    expect(findAll(node, (element) => element.props['data-current'] === 'true')).toHaveLength(3)
    expect(textOf(node)).toContain(translate('wb.predecessors'))
    expect(textOf(node)).toContain(translate('wb.successors'))
    expect(textOf(node)).toContain(translate('wb.wait', { tasks: 'task-1' }))
    expect(textOf(node)).toContain(translate('wb.dependencyReady'))

    invoke(buttonContaining(node, 'task-0'), 'onClick')
    expect(onOpenTask).toHaveBeenCalledWith(requirement.reqId, 'task-0', 'relations')
  })

  it('shows empty predecessor and successor hints for an isolated task', () => {
    const node = RelationsPanel({
      t: translate,
      requirement,
      current: solo,
      tasks: [solo],
      onOpenTask: vi.fn(),
    })
    expect(byClass(node, 'flb-rel-edge')).toHaveLength(0)
    expect(textOf(node)).toContain(translate('wb.noPredecessors'))
    expect(textOf(node)).toContain(translate('wb.noSuccessors'))
  })

  it('draws every dependency edge when no task is selected', () => {
    const onOpenTask = vi.fn()
    const node = RelationsPanel({
      t: translate,
      requirement,
      current: null,
      tasks,
      onOpenTask,
    })
    expect(textOf(node)).toContain(`${translate('wb.dependencies')} · ${String(tasks.length)} / 4`)
    expect(byClass(node, 'flb-rel-edge')).toHaveLength(4)
    expect(textOf(node)).toContain('task-4')
    expect(byClass(node, 'flb-wb-sub').length).toBeGreaterThan(0)
    invoke(buttonContaining(node, 'task-0'), 'onClick')
    expect(onOpenTask).toHaveBeenCalledWith(requirement.reqId, 'task-0', 'relations')
  })

  it('renders an empty dependency list when there are no tasks', () => {
    const node = RelationsPanel({
      t: translate,
      requirement,
      current: undefined,
      tasks: [],
      onOpenTask: vi.fn(),
    })
    expect(textOf(node)).toContain(`${translate('wb.dependencies')} · 0 / 0`)
    expect(textOf(node)).toContain(translate('wb.noPredecessors'))
  })
})

describe('client task overview', () => {
  function renderOverview(
    detail: DetailStateView,
    overrides: Partial<Parameters<typeof TaskOverview>[0]> = {},
  ) {
    return TaskOverview({
      t: translate,
      task: makeTask(),
      detail,
      onOpenExecution: vi.fn(),
      onRetry: vi.fn(),
      onOpenRequirement: vi.fn(),
      ...overrides,
    })
  }

  it('renders a stale heartbeat, input and stop banners plus failure advice', () => {
    const onOpenExecution = vi.fn()
    const onRetry = vi.fn()
    const onOpenRequirement = vi.fn()
    const task = makeTask({
      acceptance: '',
      testCommand: [],
      files: [],
      dependsOn: ['task-0'],
      verification: { verdict: 'pass' },
    })
    const staleAt = new Date(Date.now() - 120_000).toISOString()
    const detail = makeDetailState({
      data: {
        run: makeTask({ state: 'running', reason: '', updatedAt: staleAt }),
        waitingForInput: true,
        requirement: makeRequirement({ stopRequested: true }),
        advice: { cause: '找不到模块', actions: ['补充依赖', '重跑测试'] },
        retry: makeRetry({ allowed: true, reason: '' }),
      },
    })
    const node = TaskOverview({
      t: translate,
      task,
      detail,
      retry: makeRetry({ busy: true, message: '重试已提交' }),
      onOpenExecution,
      onRetry,
      onOpenRequirement,
    })

    expect(chipWithText(node, translate('task.running'))?.props['tone']).toBe('warn')
    expect(chipWithText(node, translate('task.heartbeatStale'))?.props['tone']).toBe('warn')
    expect(textOf(node)).toContain(translate('task.waitingInputBanner'))
    expect(textOf(node)).toContain(translate('task.stopBanner'))
    expect(textOf(node)).toContain('找不到模块')
    expect(textOf(renderedOfType(node, BulletList))).toContain('补充依赖')
    expect(textOf(renderedOfType(node, BulletList))).toContain('重跑测试')
    const actions = renderComponent(firstComponentWithProp(node, 'onOpenExecution'))
    expect(textOf(actions)).toContain(translate('task.retrying'))
    expect(kvValue(node, translate('wb.acceptance'))).toBe('—')
    expect(kvValue(node, translate('task.testCommand'))).toBe('')
    expect(kvValue(node, translate('wb.files'))).toBe('—')
    expect(kvValue(node, translate('wb.dependsOn'))).toBe('task-0')
    expect(kvValue(node, translate('task.verification'))).toBe(translate('common.yes'))
    expect(
      byClass(node, 'flb-card-action-message')[0] &&
        textOf(byClass(node, 'flb-card-action-message')[0]),
    ).toBe('重试已提交')

    const retryButton = buttonByText(actions, translate('task.retrying'))
    expect(retryButton?.props['disabled']).toBe(true)
    invoke(retryButton, 'onClick')
    expect(onRetry).toHaveBeenCalledWith(task)

    invoke(buttonByText(actions, translate('wb.openExecution')), 'onClick')
    expect(onOpenExecution).toHaveBeenCalledWith(task, 'activity')
    invoke(buttonByText(actions, translate('wb.openRequirement')), 'onClick')
    expect(onOpenRequirement).toHaveBeenCalledWith('req-001')
  })

  it('explains why retry is unavailable instead of rendering a button', () => {
    const node = renderOverview(
      makeDetailState({
        data: { retry: makeRetry({ allowed: false, reason: '等待前序交付' }) },
      }),
    )
    const actions = renderComponent(firstComponentWithProp(node, 'onOpenExecution'))
    expect(buttonByText(actions, translate('task.retry'))).toBeUndefined()
    expect(textOf(actions)).toContain(translate('task.retryNotAllowed', { reason: '等待前序交付' }))

    const noReason = renderOverview(
      makeDetailState({ data: { retry: makeRetry({ allowed: false }) } }),
    )
    const idleActions = renderComponent(firstComponentWithProp(noReason, 'onOpenExecution'))
    expect(buttonByText(idleActions, translate('task.retry'))).toBeUndefined()
    expect(textOf(idleActions)).not.toContain(translate('task.retryNotAllowed', { reason: '' }))
  })

  it('renders fallbacks for missing commands, advice cause and retry data', () => {
    const task = makeTask({ testCommand: [], acceptance: '' })
    const node = TaskOverview({
      t: translate,
      task,
      detail: makeDetailState({ data: { advice: { actions: [] } } }),
      onOpenExecution: vi.fn(),
      onRetry: vi.fn(),
      onOpenRequirement: vi.fn(),
    })
    expect(kvValue(node, translate('task.testCommand'))).toBe('')
    expect(textOf(node)).toContain('—')
    const actions = renderComponent(firstComponentWithProp(node, 'onOpenExecution'))
    expect(buttonByText(actions, translate('task.retry'))).toBeUndefined()
    expect(textOf(actions)).not.toContain(translate('task.retryNotAllowed', { reason: '' }))

    const withoutData = TaskOverview({
      t: translate,
      task,
      detail: makeDetailState({ data: null }),
      onOpenExecution: vi.fn(),
      onRetry: vi.fn(),
      onOpenRequirement: vi.fn(),
    })
    expect(textOf(withoutData)).toContain(translate('wb.taskGoal'))
  })

  it('keeps the heartbeat quiet unless a running task is stale', () => {
    const recent = new Date().toISOString()
    const staleAt = new Date(Date.now() - 120_000).toISOString()
    const variants = [
      makeDetailState({ data: { run: makeTask({ state: 'delivered', updatedAt: staleAt }) } }),
      makeDetailState({ data: { run: null, waitingForInput: true } }),
      makeDetailState({ data: { run: makeTask({ state: 'running', updatedAt: recent }) } }),
      makeDetailState({ data: null }),
    ]
    for (const detail of variants) {
      const node = renderOverview(detail)
      expect(textOf(node)).not.toContain(translate('task.heartbeatStale'))
      expect(textOf(node)).toContain(translate('wb.taskGoal'))
    }
  })

  it('renders loading and error states before data exists', () => {
    for (const phase of ['loading', 'idle']) {
      const node = renderOverview({ phase, reqId: 'req-001', data: null, error: '' })
      expect(node.props.className).toBe('flb-side-empty')
      expect(textOf(node)).toBe(translate('wb.loading'))
    }
    const failed = renderOverview({
      phase: 'error',
      reqId: 'req-001',
      data: null,
      error: '读取失败',
    })
    expect(propValue(failed, 'role')).toBe('alert')
    expect(textOf(failed)).toBe('读取失败')
    const fallback = renderOverview({ phase: 'error', reqId: 'req-001', data: null, error: '' })
    expect(textOf(fallback)).toBe(translate('wb.error'))
  })

  it('renders the retry label according to the busy flag', () => {
    const detail = makeDetailState({ data: { retry: makeRetry({ allowed: true }) } })
    const idle = renderOverview(detail, {
      retry: makeRetry({ busy: false, message: '' }),
      onRetry: vi.fn(),
    })
    const actions = renderComponent(firstComponentWithProp(idle, 'onOpenExecution'))
    expect(buttonByText(actions, translate('task.retry'))?.props['disabled']).toBe(false)
  })
})

describe('client issue overview', () => {
  it('shows the issue, its severity and a task-scoped action set', () => {
    const issue = makeIssue()
    const task = makeTask()
    const onOpenTask = vi.fn()
    const node = IssueOverview({
      t: translate,
      issue,
      task,
      onOpenRequirement: vi.fn(),
      onOpenTask,
    })
    expect(chipWithText(node, translate('issue.severity.blocking'))?.props['tone']).toBe('error')
    expect(textOf(node)).toContain('issue.blocking')
    expect(textOf(node)).toContain(issue.issueId)
    expect(textOf(node)).toContain(issue.title)
    expect(textOf(node)).toContain(required(issue.detail, 'detail'))
    expect(textOf(node)).toContain(translate('wb.related'))
    expect(textOf(node)).toContain(translate('wb.attemptNote'))

    invoke(buttonByText(node, translate('wb.openTask') + ' ' + task.taskId), 'onClick')
    expect(onOpenTask).toHaveBeenCalledWith(issue.reqId, task.taskId, 'overview')
    invoke(buttonByText(node, translate('wb.openExecution')), 'onClick')
    expect(onOpenTask).toHaveBeenCalledWith(issue.reqId, task.taskId, 'activity')
  })

  it('falls back to the requirement action when no task is linked', () => {
    const issue = makeIssue({ severity: 'odd', kind: '', detail: '' })
    const onOpenRequirement = vi.fn()
    const node = IssueOverview({
      t: translate,
      issue,
      task: null,
      onOpenRequirement,
      onOpenTask: vi.fn(),
    })
    expect(chipWithText(node, translate('issue.severity.odd'))?.props['tone']).toBe('warn')
    expect(textOf(node)).toContain('—')
    expect(buttonByText(node, translate('wb.openExecution'))).toBeUndefined()
    invoke(buttonByText(node, translate('wb.openRequirement') + ' ' + issue.reqId), 'onClick')
    expect(onOpenRequirement).toHaveBeenCalledWith(issue.reqId)
  })

  it('renders nothing selected when the issue is missing', () => {
    const node = IssueOverview({
      t: translate,
      issue: null,
      onOpenRequirement: vi.fn(),
      onOpenTask: vi.fn(),
    })
    expect(node.props.className).toBe('flb-side-empty')
    expect(textOf(node)).toBe(translate('wb.noSelection'))
  })
})

describe('client tests panel', () => {
  const busyData = {
    task: makeTask({ testCommand: ['npm', 'test'] }),
    testLogPath: '/tmp/test.log',
    testLogBytes: 2048,
    testExitCode: 0,
    testDurationMs: 0,
    testStartedAt: '2026-11-30T08:00:00.000Z',
    testLogTail: '最后几行日志',
    testLogTruncated: true,
    review: {
      verdict: 'pass',
      summary: '全部通过',
      findings: ['发现一'],
      blocking: ['阻塞一'],
    },
    artifact: {
      taskId: 'task-1',
      candidateSha256: 'cand-sha',
      testEvidenceSha256: 'test-sha',
      reviewSha256: 'review-sha',
      authorizationSource: 'owner',
      baselineCommit: 'baseline',
      recordedAt: '2026-11-30T08:00:00.000Z',
    },
    evidence: {
      workspacePath: '/ws',
      candidatePath: '/ws/candidate',
      testLogPath: '/ws/test.log',
      reviewPath: '/ws/review.md',
      devSession: 'dev-session',
      reviewSession: 'review-session',
    },
  } satisfies DetailDataView

  function renderTestsPanel(detail: Parameters<typeof TestsPanel>[0]['detail'], message = '') {
    beginMount([message])
    return TestsPanel({ t: translate, detail })
  }

  it('renders the test log, review and evidence identity', () => {
    const node = renderTestsPanel(makeDetailState({ data: busyData }))
    expect(kvValue(node, translate('wb.path'))).toBe('/tmp/test.log')
    expect(kvValue(node, translate('task.testCommand'))).toBe('npm test')
    expect(kvValue(node, translate('wb.size'))).toBe('2048 B')
    expect(kvValue(node, translate('wb.exitCode'))).toBe('0')
    expect(kvValue(node, translate('wb.duration'))).toBe('0 ms')
    expect(kvValue(node, translate('wb.started'))).not.toBeUndefined()
    expect(textOf(node)).toContain(translate('task.testLog'))
    expect(textOf(node)).toContain(translate('task.testLogTruncated'))
    expect(textOf(node)).toContain('最后几行日志')
    expect(textOf(node)).toContain(translate('task.review'))
    expect(kvValue(node, translate('task.reviewVerdict'))).toBe('pass')
    expect(kvValue(node, translate('task.reviewSummary'))).toBe('全部通过')
    expect(textOf(renderedOfType(node, BulletList))).toContain('发现一')
    expect(textOf(renderedOfType(node, BulletList))).toContain('阻塞一')
    expect(textOf(node)).toContain(translate('task.reviewNote'))
    expect(textOf(node)).toContain('candidate: cand-sha')
    expect(textOf(node)).toContain('test: test-sha')
    expect(textOf(node)).toContain('review: review-sha')
    expect(textOf(node)).toContain('authorization: owner')
    expect(textOf(node)).toContain('baseline: baseline')
    expect(textOf(node)).toContain('workspace: /ws')
    expect(textOf(node)).toContain('candidate: /ws/candidate')
    expect(textOf(node)).toContain('test log: /ws/test.log')
    expect(textOf(node)).toContain('review: /ws/review.md')
    expect(textOf(node)).toContain('sessions: dev-session / review-session')
    expect(byClass(node, 'flb-evidence')).toHaveLength(2)
    expect(chipWithText(node, translate('task.testLog'))).toBeDefined()
  })

  it('copies the test log path and reports the clipboard result', async () => {
    stubClipboardWrite(() => Promise.resolve())
    const node = renderTestsPanel(makeDetailState({ data: busyData }))
    invoke(buttonByText(node, translate('wb.copy') + ' · ' + translate('task.testLog')), 'onClick')
    await flushMicrotasks()
    expect(stateValue(0)).toBe(translate('wb.copied'))
    beginRender()
    const updated = TestsPanel({ t: translate, detail: makeDetailState({ data: busyData }) })
    expect(
      byClass(updated, 'flb-card-action-message')[0] &&
        textOf(byClass(updated, 'flb-card-action-message')[0]),
    ).toBe(translate('wb.copied'))
  })

  it('renders the empty-evidence fallbacks when nothing was recorded', () => {
    const node = renderTestsPanel(
      makeDetailState({
        data: {
          task: makeTask({ testCommand: [] }),
          testExitCode: null,
          testDurationMs: null,
          testLogTruncated: false,
        },
      }),
    )
    expect(textOf(node)).toContain(translate('task.noTestLog'))
    expect(textOf(node)).toContain(translate('task.reviewNone'))
    expect(textOf(node)).toContain(translate('task.artifactMissing'))
    expect(textOf(node)).toContain(translate('task.evidenceMissing'))
    expect(kvValue(node, translate('wb.exitCode'))).toBeUndefined()
    expect(kvValue(node, translate('wb.duration'))).toBeUndefined()
    expect(kvValue(node, translate('task.testCommand'))).toBe('')
    expect(
      buttonByText(node, translate('wb.copy') + ' · ' + translate('task.testLog')),
    ).toBeUndefined()
  })

  it('renders the log path without a tail and without the truncation note', () => {
    const node = renderTestsPanel(
      makeDetailState({ data: { testLogPath: '/tmp/only.log', testLogTail: 'tail' } }),
    )
    expect(
      buttonByText(node, translate('wb.copy') + ' · ' + translate('task.testLog')),
    ).toBeDefined()
    expect(textOf(node)).not.toContain(translate('task.testLogTruncated'))
    expect(textOf(node)).not.toContain(translate('task.noTestLog'))
    expect(textOf(node)).toContain('tail')
  })

  it('renders review, artifact and evidence fallbacks for empty sections', () => {
    const node = renderTestsPanel(
      makeDetailState({ data: { review: {}, artifact: { taskId: 'task-1' }, evidence: {} } }),
    )
    expect(kvValue(node, translate('task.reviewVerdict'))).toBe('—')
    expect(kvValue(node, translate('task.reviewSummary'))).toBe('—')
    expect(textOf(renderedOfType(node, BulletList))).toContain('—')
    expect(textOf(node)).toContain('authorization: —')
    expect(textOf(node)).toContain('baseline: —')
    expect(textOf(node)).toContain('workspace: —')
    expect(textOf(node)).toContain('candidate: —')
    expect(textOf(node)).toContain('test log: —')
    expect(textOf(node)).toContain('review: —')
    expect(textOf(node)).toContain('sessions: — / —')
    expect(byClass(node, 'flb-evidence')).toHaveLength(2)
  })

  it('renders an empty panel when the detail is ready without data', () => {
    const node = renderTestsPanel({ phase: 'ready', reqId: 'req-001', data: null, error: '' })
    expect(textOf(node)).toContain(translate('task.noTestLog'))
    expect(textOf(node)).toContain(translate('task.reviewNone'))
  })

  it('renders loading and error states', () => {
    const missing = renderTestsPanel(undefined)
    expect(textOf(missing)).toBe(translate('wb.loading'))
    for (const phase of ['loading', 'idle']) {
      const node = renderTestsPanel({ phase, data: null, error: '' })
      expect(textOf(node)).toBe(translate('wb.loading'))
    }
    const failed = renderTestsPanel({ phase: 'error', data: null, error: '读取失败' })
    expect(propValue(failed, 'role')).toBe('alert')
    expect(textOf(failed)).toBe('读取失败')
    const fallback = renderTestsPanel({ phase: 'error', data: null, error: '' })
    expect(textOf(fallback)).toBe(translate('wb.error'))
  })
})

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
    retry: unusedRead,
  }
}

function executionProps(
  read: ReadStub,
  overrides: Partial<Parameters<typeof ExecutionProcess>[0]> = {},
): Parameters<typeof ExecutionProcess>[0] {
  return { t: translate, task: makeTask(), active: false, read, ...overrides }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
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

    expect(byClass(node, 'flb-wb-title')[0] && textOf(byClass(node, 'flb-wb-title')[0])).toBe(
      translate('wb.execution'),
    )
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

    const statuses = findAll(
      node,
      (element) => element.props['className'] === 'flb-exec-tool-status',
    )
    expect(statuses[1]?.props['data-error']).toBe('true')
    expect(statuses[0]?.props['data-error']).toBeUndefined()

    const timeline = byClass(node, 'flb-exec-timeline')[0]
    invoke(timeline, 'onScroll', domEvent({ scrollTop: 55 }))
    expect(refAt(8)?.current).toBe(55)

    const loadMore = buttonByText(
      node,
      translate('wb.loadMore') + ' · ' + translate('wb.executionTotal', { count: 12 }),
    )
    invoke(loadMore, 'onClick')
    expect(read.calls).toEqual([
      { reqId: 'req-001', planVersion: 2, taskId: 'task-1', offset: events.length, limit: 100 },
    ])

    await flushMicrotasks()
    const merged = stateValue(0)
    if (!isRecord(merged) || !isRecord(merged['data'])) {
      throw new Error('execution state was not merged')
    }
    const mergedEvents = merged['data']['events']
    if (!Array.isArray(mergedEvents)) throw new Error('execution events were not merged')
    expect(mergedEvents).toHaveLength(events.length + 1)
    expect(merged['data']['limit']).toBe(200)
    expect(merged['data']['phase']).toBeUndefined()

    setHookValue(0, { phase: 'loading', data: null, error: '' })
    invoke(
      buttonByText(
        node,
        translate('wb.loadMore') + ' · ' + translate('wb.executionTotal', { count: 12 }),
      ),
      'onClick',
    )
    await flushMicrotasks()
    const replaced = stateValue(0)
    if (!isRecord(replaced) || !isRecord(replaced['data'])) {
      throw new Error('execution state was not replaced')
    }
    expect(replaced['data']['limit']).toBe(50)
    expect(replaced['data']['events']).toHaveLength(1)

    setHookValue(0, {
      phase: 'ready',
      data: { total: 12, limit: undefined, events: undefined },
      error: '',
    })
    invoke(
      buttonByText(
        node,
        translate('wb.loadMore') + ' · ' + translate('wb.executionTotal', { count: 12 }),
      ),
      'onClick',
    )
    await flushMicrotasks()
    const emptyMerge = stateValue(0)
    if (!isRecord(emptyMerge) || !isRecord(emptyMerge['data'])) {
      throw new Error('execution state was not merged')
    }
    expect(emptyMerge['data']['events']).toEqual([])
    expect(emptyMerge['data']['limit']).toBe(0)

    stubClipboardWrite(() => Promise.resolve())
    invoke(buttonByText(node, translate('wb.copy') + ' · ' + translate('task.testLog')), 'onClick')
    await flushMicrotasks()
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
    expect(
      byClass(withMessage, 'flb-card-action-message')[0] &&
        textOf(byClass(withMessage, 'flb-card-action-message')[0]),
    ).toBe(translate('wb.copied'))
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

describe('client requirement activity', () => {
  it('shows the empty activity hint together with the blocked reason', () => {
    const node = RequirementActivity({
      t: translate,
      requirement: makeRequirement({ blockedReason: '等待澄清' }),
      tasks: [],
      onOpenTask: vi.fn(),
    })
    expect(node.props.className).toBe('flb-section')
    expect(textOf(node)).toContain(translate('wb.activityEmpty'))
    expect(textOf(node)).toContain('等待澄清')
  })

  it('omits the blocked reason line when the requirement is not blocked', () => {
    const node = RequirementActivity({
      t: translate,
      requirement: makeRequirement({ blockedReason: '' }),
      tasks: [],
      onOpenTask: vi.fn(),
    })
    expect(textOf(node)).toContain(translate('wb.activityEmpty'))
    expect(byClass(node, 'flb-card-meta')).toHaveLength(0)
  })

  it('lists every task with its state and an execution shortcut', () => {
    const onOpenTask = vi.fn()
    const failedTask = makeTask({ taskId: 'task-1', state: 'failed', goal: '失败任务' })
    const pendingTask = makeTask({ taskId: 'task-2', state: 'pending', goal: '等待任务' })
    const node = RequirementActivity({
      t: translate,
      requirement: makeRequirement(),
      tasks: [failedTask, pendingTask],
      onOpenTask,
    })
    expect(byClass(node, 'flb-list-item')).toHaveLength(2)
    expect(textOf(node)).toContain('task-1')
    expect(textOf(node)).toContain('失败任务')
    expect(textOf(node)).toContain('等待任务')
    expect(chipWithText(node, translate('task.failed'))?.props['tone']).toBe('error')
    expect(chipWithText(node, translate('task.pending'))?.props['tone']).toBe('idle')
    const executionButtons = findAll(
      node,
      (element) => element.type === 'button' && textOf(element) === translate('wb.openExecution'),
    )
    expect(executionButtons).toHaveLength(2)
    invoke(executionButtons[0], 'onClick')
    expect(onOpenTask).toHaveBeenCalledWith('req-001', 'task-1', 'activity')
  })
})

describe('client version panel', () => {
  const versions = {
    phase: 'ready',
    reqId: 'req-001',
    data: {
      versions: [
        { version: 2, createdAt: '2026-11-30T08:00:00.000Z', text: '第二版需求' },
        { version: 1, createdAt: '2026-11-28T08:00:00.000Z', text: '第一版需求' },
      ],
    },
    error: '',
  }

  it('renders the version history, requirement rows, failure rounds and issue note', () => {
    const requirement = makeRequirement({ approval: 'approved' })
    const task = makeTask()
    const taskDetail = {
      phase: 'ready',
      reqId: 'req-001',
      data: {
        failureRounds: [
          {
            taskId: 'task-1',
            roundId: 'round-1',
            stage: 'verification',
            occurredAt: '2026-11-30T08:00:00.000Z',
            summary: '测试失败',
          },
        ],
      },
      error: '',
    }
    const node = VersionPanel({
      t: translate,
      requirement,
      task,
      taskDetail,
      issue: makeIssue(),
      reqDetail: versions,
    })
    expect(textOf(node)).toContain(translate('wb.versionHistory'))
    expect(textOf(node)).toContain('v2')
    expect(textOf(node)).toContain('第二版需求')
    expect(textOf(node)).toContain('第一版需求')
    expect(kvValue(node, translate('wb.approval'))).toBe(translate('wb.approved'))
    expect(textOf(node)).toContain(translate('wb.failureRounds'))
    expect(textOf(node)).toContain('verification')
    expect(textOf(node)).toContain('测试失败')
    expect(textOf(node)).toContain(translate('wb.attemptNote'))
  })

  it('maps the four approval states onto their labels', () => {
    const cases = [
      { approval: 'approved', expected: translate('wb.approved') },
      { approval: 'admitted', expected: translate('requirement.approvalAdmitted') },
      { approval: 'stale', expected: translate('wb.stale') },
      { approval: undefined, expected: translate('requirement.approvalMissing') },
    ]
    for (const item of cases) {
      const node = VersionPanel({
        t: translate,
        requirement: makeRequirement({ approval: item.approval ?? '' }),
        reqDetail: versions,
      })
      expect(kvValue(node, translate('wb.approval')), String(item.approval)).toBe(item.expected)
    }
  })

  it('renders plan review, verification, review, candidate and deployment rows', () => {
    const requirement = makeRequirement({
      approval: 'approved',
      planReview: { verdict: 'pass', summary: '计划通过' },
      verification: { verdict: 'pass', fresh: true, summary: '验证通过' },
      businessReview: { verdict: 'reject', fresh: false, summary: '' },
      candidate: {
        packageVersion: '1.2.3',
        artifactSha256: 'abcdef0123456789',
        builtAt: '2026-11-30T08:00:00.000Z',
      },
      deployment: {
        state: 'verified',
        targetProfile: 'prod',
        runtimeVersion: '0.2.1',
        failedChecks: ['c1', 'c2', 'c3'],
      },
    })
    const node = VersionPanel({ t: translate, requirement, reqDetail: versions })
    const planReview = kvValue(node, translate('wb.planReview'))
    expect(planReview).toContain(translate('detail.verdict.pass'))
    expect(planReview).toContain('计划通过')
    const verification = kvValue(node, translate('wb.verification'))
    expect(verification).toContain(translate('detail.verdict.pass'))
    expect(verification).toContain(translate('detail.verificationFresh'))
    expect(verification).toContain('验证通过')
    const business = kvValue(node, translate('wb.businessReview'))
    expect(business).toContain(translate('detail.verdict.reject'))
    expect(business).toContain(translate('detail.verificationStale'))
    expect(business).toContain('—')
    expect(kvValue(node, translate('wb.candidate'))).toContain('v1.2.3')
    expect(kvValue(node, translate('wb.candidate'))).toContain('abcdef0123456789')
    expect(kvValue(node, translate('wb.deployment'))).toBe('verified · prod · v0.2.1 · c1 · c2')
  })

  it('falls back to missing labels when rows have no evidence', () => {
    const sparse = makeRequirement({ approval: '' })
    const node = VersionPanel({ t: translate, requirement: sparse, reqDetail: versions })
    expect(kvValue(node, translate('wb.planReview'))).toBe(
      translate('requirement.planReviewMissing'),
    )
    expect(kvValue(node, translate('wb.verification'))).toBe(
      translate('requirement.verificationMissing'),
    )
    expect(kvValue(node, translate('wb.businessReview'))).toBe(translate('wb.missing'))
    expect(kvValue(node, translate('wb.candidate'))).toBe(translate('wb.missing'))
    expect(kvValue(node, translate('wb.deployment'))).toBe(translate('wb.missing'))
  })

  it('keeps partial candidate and plan review data readable', () => {
    const requirement = makeRequirement({
      planReview: {},
      candidate: { packageVersion: '2.0.0' },
      deployment: { state: 'deployed' },
    })
    const node = VersionPanel({ t: translate, requirement, reqDetail: versions })
    expect(kvValue(node, translate('wb.planReview'))).toContain('detail.verdict.')
    expect(kvValue(node, translate('wb.planReview'))).toContain('—')
    expect(kvValue(node, translate('wb.candidate'))).toContain('…')
    expect(kvValue(node, translate('wb.deployment'))).toContain('deployed')
  })

  it('renders loading versions and omits rows when no requirement is selected', () => {
    const loading = VersionPanel({
      t: translate,
      requirement: makeRequirement(),
      reqDetail: { phase: 'ready', reqId: 'req-001', data: {}, error: '' },
    })
    expect(textOf(loading)).toContain(translate('wb.loading'))
    const empty = VersionPanel({
      t: translate,
      requirement: makeRequirement(),
      reqDetail: { phase: 'loading', reqId: 'req-001', data: null, error: '' },
    })
    expect(textOf(empty)).toContain(translate('wb.loading'))
    const missingRequirement: unknown = {
      t: translate,
      requirement: null,
      reqDetail: { phase: 'loading', reqId: 'req-001', data: null, error: '' },
    }
    if (!isVersionPanelArgs(missingRequirement)) throw new Error('invalid VersionPanel props')
    const noRequirement = VersionPanel(missingRequirement)
    expect(textOf(noRequirement)).toBe('')
    expect(byClass(noRequirement, 'flb-section')).toHaveLength(1)
  })

  it('skips or empties the failure round section according to available data', () => {
    const requirement = makeRequirement()
    const withoutTask = VersionPanel({ t: translate, requirement, reqDetail: versions })
    expect(textOf(withoutTask)).not.toContain(translate('wb.failureRounds'))
    const withoutDetail = VersionPanel({
      t: translate,
      requirement,
      task: makeTask(),
      reqDetail: versions,
    })
    expect(textOf(withoutDetail)).not.toContain(translate('wb.failureRounds'))
    const withoutData = VersionPanel({
      t: translate,
      requirement,
      task: makeTask(),
      taskDetail: { phase: 'loading', reqId: 'req-001', data: null, error: '' },
      reqDetail: versions,
    })
    expect(textOf(withoutData)).not.toContain(translate('wb.failureRounds'))
    const noRounds = VersionPanel({
      t: translate,
      requirement,
      task: makeTask(),
      taskDetail: { phase: 'ready', reqId: 'req-001', data: {}, error: '' },
      reqDetail: versions,
    })
    expect(textOf(noRounds)).toContain(translate('wb.failureRounds'))
    expect(textOf(noRounds)).toContain(translate('wb.missing'))
  })
})

describe('client requirement tests', () => {
  it('renders artifact identities together with the acceptance record', () => {
    const reqDetail = {
      phase: 'ready',
      reqId: 'req-001',
      data: {
        artifacts: [
          {
            taskId: 'task-1',
            candidateSha256: 'cand-sha',
            testEvidenceSha256: 'test-sha',
            reviewSha256: 'review-sha',
            recordedAt: '2026-11-30T08:00:00.000Z',
          },
        ],
        acceptanceRecord: {
          accepted_at: '2026-11-30T08:00:00.000Z',
          accepted_by: 'owner',
          acceptance_source: 'manual',
        },
      },
      error: '',
    }
    const node = RequirementTests({ t: translate, reqDetail })
    expect(textOf(node)).toContain(translate('wb.testsHint'))
    expect(textOf(node)).toContain(translate('task.evidence'))
    expect(textOf(node)).toContain('task-1')
    expect(textOf(node)).toContain('candidate: cand-sha')
    expect(textOf(node)).toContain('test: test-sha')
    expect(textOf(node)).toContain('review: review-sha')
    expect(textOf(node)).toContain(translate('detail.acceptanceRecord'))
    expect(textOf(node)).toContain('owner')
    expect(textOf(node)).toContain('manual')
    expect(byClass(node, 'flb-evidence')).toHaveLength(1)
  })

  it('renders the empty artifact fallback and blank acceptance metadata', () => {
    const node = RequirementTests({
      t: translate,
      reqDetail: {
        phase: 'ready',
        reqId: 'req-001',
        data: { artifacts: [], acceptanceRecord: { accepted_at: '2026-11-30T08:00:00.000Z' } },
        error: '',
      },
    })
    expect(textOf(node)).toContain(translate('detail.noArtifacts'))
    expect(textOf(node)).toContain(translate('detail.acceptanceRecord'))
    expect(textOf(node)).toContain('—')
  })

  it('treats a missing artifact list as empty', () => {
    const node = RequirementTests({
      t: translate,
      reqDetail: { phase: 'ready', reqId: 'req-001', data: {}, error: '' },
    })
    expect(textOf(node)).toContain(translate('detail.noArtifacts'))
  })

  it('treats every non-ready phase as loading', () => {
    const states = [
      { phase: 'loading', reqId: 'req-001', data: null, error: '' },
      { phase: 'error', reqId: 'req-001', data: null, error: '读取失败' },
      { phase: 'ready', reqId: 'req-001', data: null, error: '' },
    ]
    for (const reqDetail of states) {
      const node = RequirementTests({ t: translate, reqDetail })
      expect(node.props.className).toBe('flb-side-empty')
      expect(textOf(node)).toBe(translate('wb.loading'))
    }
  })

  it('omits the acceptance record when it was not accepted yet', () => {
    const node = RequirementTests({
      t: translate,
      reqDetail: {
        phase: 'ready',
        reqId: 'req-001',
        data: { artifacts: [], acceptanceRecord: { accepted_by: 'owner' } },
        error: '',
      },
    })
    expect(textOf(node)).not.toContain(translate('detail.acceptanceRecord'))
  })
})

describe('client detail pane', () => {
  function detailProps(
    overrides: Partial<Parameters<typeof DetailPane>[0]> = {},
  ): Parameters<typeof DetailPane>[0] {
    return {
      t: translate,
      selection: { kind: 'requirement', reqId: 'req-001', taskId: 'task-1', issueId: 'issue-1' },
      onOpenTask: vi.fn(),
      onOpenRequirement: vi.fn(),
      onOpenIssue: vi.fn(),
      onBack: vi.fn(),
      onToggleFull: vi.fn(),
      fullDetail: false,
      actionMessage: '',
      busy: '',
      onAction: vi.fn(),
      onRetry: vi.fn(),
      tab: 'overview',
      onTab: vi.fn(),
      read: stubRead(),
      tasks: [],
      reqDetail: { phase: 'ready', reqId: 'req-001', data: { versions: [] }, error: '' },
      ...overrides,
    }
  }

  it('renders the requirement head, tabs, actions and detail body', () => {
    const requirement = makeRequirement()
    const onOpenRequirement = vi.fn()
    const onOpenTask = vi.fn()
    const onBack = vi.fn()
    const onToggleFull = vi.fn()
    const onAction = vi.fn()
    const onTab = vi.fn()
    const node = DetailPane(
      detailProps({
        requirement,
        onOpenRequirement,
        onOpenTask,
        onBack,
        onToggleFull,
        onAction,
        onTab,
        actionMessage: '已批准',
      }),
    )

    expect(node.type).toBe('aside')
    expect(propValue(node, 'aria-label')).toBe(translate('wb.requirement'))
    const message = byClass(node, 'flb-card-action-message')[0]
    expect(message?.props['role']).toBe('status')
    expect(textOf(message)).toBe('已批准')
    expect(textOf(node)).toContain(translate('wb.requirement'))
    expect(textOf(byClass(node, 'flb-hier-title')[0])).toBe(requirement.title)
    expect(chipWithText(node, translate('status.draft'))).toBeDefined()
    expect(first(node, (element) => element.type === RequirementDetail)).toBeDefined()

    invoke(buttonByText(node, requirement.reqId), 'onClick')
    expect(onOpenRequirement).toHaveBeenCalledWith(requirement.reqId)
    invoke(buttonByText(node, translate('wb.back')), 'onClick')
    expect(onBack).toHaveBeenCalled()
    invoke(buttonByText(node, translate('wb.full')), 'onClick')
    expect(onToggleFull).toHaveBeenCalled()

    const tabs = byClass(node, 'flb-side-tab')
    expect(tabs).toHaveLength(5)
    expect(tabs.map((tab) => textOf(tab))).toEqual([
      translate('wb.overview'),
      translate('wb.relations'),
      translate('wb.activity'),
      translate('wb.tests'),
      translate('wb.changes'),
    ])
    expect(tabs[0]?.props['aria-selected']).toBe(true)
    invoke(tabs[1], 'onClick')
    expect(onTab).toHaveBeenCalledWith('relations')

    const actionsNode = first(node, (element) => element.type === ActionButtons)
    expect(actionsNode?.props['actions']).toEqual(['plan', 'approve'])
    const renderedActions = renderComponent(actionsNode)
    invoke(buttonByText(renderedActions, translate('action.plan')), 'onClick', domEvent())
    expect(onAction).toHaveBeenCalledWith(requirement, 'plan')
  })

  it('renders the empty selection when no requirement is loaded', () => {
    const node = DetailPane(detailProps({ requirement: null }))
    expect(node.type).toBe('aside')
    expect(node.props.className).toBe('flb-side')
    expect(textOf(node)).toBe(translate('wb.noSelection'))
  })

  it('defaults an empty selection kind to the requirement pane and shows full detail', () => {
    const requirement = makeRequirement()
    const node = DetailPane(
      detailProps({
        requirement,
        selection: { kind: '', reqId: 'req-001', taskId: '', issueId: '' },
        fullDetail: true,
        tab: 'changes',
      }),
    )
    expect(propValue(node, 'aria-label')).toBe(translate('wb.requirement'))
    expect(buttonByText(node, translate('wb.backWorkbench'))).toBeDefined()
    expect(first(node, (element) => element.type === VersionPanel)).toBeDefined()
  })

  it('renders task selection with retry, execution slot and overview body', () => {
    const task = makeTask()
    const selection = { kind: 'task', reqId: task.reqId, taskId: task.taskId, issueId: '' }
    const taskDetail = {
      phase: 'ready',
      reqId: task.reqId,
      data: { retry: makeRetry({ allowed: true, reason: '' }) },
      error: '',
    }
    const retry = makeRetry({ busy: true, message: '' })
    const onRetry = vi.fn()
    const onOpenTask = vi.fn()
    const node = DetailPane(
      detailProps({
        requirement: makeRequirement(),
        task,
        selection,
        taskDetail,
        retry,
        onRetry,
        onOpenTask,
        tab: 'activity',
      }),
    )
    expect(propValue(node, 'aria-label')).toBe(translate('wb.task'))
    expect(
      first(node, (element) => element.type === 'span' && textOf(element) === '›'),
    ).toBeDefined()
    invoke(buttonByText(node, task.taskId), 'onClick')
    expect(onOpenTask).toHaveBeenCalledWith('req-001', 'task-1', 'overview')
    invoke(buttonByText(node, translate('wb.openExecution')), 'onClick')
    expect(onOpenTask).toHaveBeenCalledWith('req-001', 'task-1', 'activity')
    const retryButton = buttonByText(node, translate('task.retrying'))
    expect(retryButton?.props['disabled']).toBe(true)
    invoke(retryButton, 'onClick')
    expect(onRetry).toHaveBeenCalledWith(task)
    const execution = first(node, (element) => element.type === ExecutionProcess)
    expect(execution?.props['active']).toBe(true)
    expect(execution?.props['task']).toBe(task)
    expect(byClass(node, 'flb-exec-slot')).toHaveLength(1)

    const overviewNode = DetailPane(
      detailProps({
        requirement: makeRequirement(),
        task,
        selection,
        taskDetail,
        retry,
        onRetry,
        tab: 'overview',
      }),
    )
    const overview = first(overviewNode, (element) => element.type === TaskOverview)
    expect(overview?.props['retry']).toBe(retry)
    expect(overview?.props['detail']).toMatchObject({ phase: 'ready' })
    expect(byClass(overviewNode, 'flb-hidden')).toHaveLength(1)
  })

  it('hides retry when it is not allowed and resolves relations for the task', () => {
    const task = makeTask()
    const selection = { kind: 'task', reqId: task.reqId, taskId: task.taskId, issueId: '' }
    const taskDetail = {
      phase: 'ready',
      reqId: task.reqId,
      data: { retry: makeRetry({ allowed: false }) },
      error: '',
    }
    const node = DetailPane(
      detailProps({
        requirement: makeRequirement(),
        task,
        selection,
        taskDetail,
        tab: 'relations',
      }),
    )
    expect(buttonByText(node, translate('task.retry'))).toBeUndefined()
    expect(buttonByText(node, translate('task.retrying'))).toBeUndefined()
    const relations = first(node, (element) => element.type === RelationsPanel)
    expect(relations?.props['current']).toBe(task)
  })

  it('guards task actions when the selected task is missing', () => {
    const onRetry = vi.fn()
    const onOpenTask = vi.fn()
    const node = DetailPane(
      detailProps({
        requirement: makeRequirement(),
        task: null,
        selection: { kind: 'task', reqId: '', taskId: '', issueId: '' },
        taskDetail: {
          phase: 'ready',
          reqId: '',
          data: { retry: makeRetry({ allowed: true }) },
          error: '',
        },
        onRetry,
        onOpenTask,
      }),
    )
    const retryButton = buttonByText(node, translate('task.retry'))
    expect(retryButton?.props['disabled']).toBe(false)
    invoke(retryButton, 'onClick')
    expect(onRetry).not.toHaveBeenCalled()
    invoke(buttonByText(node, translate('wb.openExecution')), 'onClick')
    expect(onOpenTask).toHaveBeenCalledWith('', '', 'activity')
  })

  it('renders issue selection with requirement and execution shortcuts', () => {
    const task = makeTask()
    const issue = makeIssue()
    const selection = {
      kind: 'issue',
      reqId: issue.reqId,
      taskId: task.taskId,
      issueId: issue.issueId,
    }
    const onOpenRequirement = vi.fn()
    const onOpenTask = vi.fn()
    const node = DetailPane(
      detailProps({
        requirement: makeRequirement(),
        task,
        issue,
        selection,
        onOpenRequirement,
        onOpenTask,
        tab: 'overview',
      }),
    )
    expect(propValue(node, 'aria-label')).toBe(translate('wb.issue'))
    expect(textOf(node)).toContain('› ' + issue.issueId)
    invoke(buttonByText(node, translate('wb.openRequirement')), 'onClick')
    expect(onOpenRequirement).toHaveBeenCalledWith(issue.reqId)
    invoke(buttonByText(node, translate('wb.openExecution')), 'onClick')
    expect(onOpenTask).toHaveBeenCalledWith(task.reqId, task.taskId, 'activity')
    expect(buttonByText(node, issue.reqId)).toBeDefined()
    invoke(buttonByText(node, issue.reqId), 'onClick')
    expect(onOpenRequirement).toHaveBeenCalledTimes(2)
    const issueOverview = first(node, (element) => element.type === IssueOverview)
    expect(issueOverview?.props['issue']).toBe(issue)
    expect(issueOverview?.props['task']).toBe(task)
  })

  it('falls back to the requirement shortcut when the issue is missing', () => {
    const onOpenRequirement = vi.fn()
    const node = DetailPane(
      detailProps({
        requirement: makeRequirement(),
        task: null,
        issue: null,
        selection: { kind: 'issue', reqId: '', taskId: '', issueId: '' },
        onOpenRequirement,
      }),
    )
    expect(buttonByText(node, translate('wb.openExecution'))).toBeUndefined()
    invoke(buttonByText(node, translate('wb.openRequirement')), 'onClick')
    expect(onOpenRequirement).toHaveBeenCalledWith('')
  })

  it('routes the embedded task overview execution action through the pane', () => {
    const requirement = makeRequirement()
    const task = makeTask()
    const selection = { kind: 'task', reqId: task.reqId, taskId: task.taskId, issueId: '' }
    const onOpenTask = vi.fn()
    const node = DetailPane(
      detailProps({
        requirement,
        task,
        selection,
        taskDetail: { phase: 'ready', reqId: task.reqId, data: {}, error: '' },
        onOpenTask,
        tab: 'overview',
      }),
    )
    const overviewRendered = renderComponent(
      first(node, (element) => element.type === TaskOverview),
    )
    const actions = renderComponent(firstComponentWithProp(overviewRendered, 'onOpenExecution'))
    invoke(buttonByText(actions, translate('wb.openExecution')), 'onClick')
    expect(onOpenTask).toHaveBeenCalledWith(task.reqId, task.taskId, 'activity')
  })

  it('renders requirement and issue chips through their tone fallbacks', () => {
    const requirement = makeRequirement({ status: '', actions: [] })
    const requirementNode = DetailPane(detailProps({ requirement }))
    const requirementChip = first(requirementNode, (element) => element.type === Chip)
    expect(requirementChip?.props['tone']).toBe('idle')
    expect(textOf(requirementChip)).toBe('—')
    const actions = first(requirementNode, (element) => element.type === ActionButtons)
    expect(actions?.props['actions']).toEqual([])

    const issue = makeIssue({ severity: 'odd' })
    const selection = { kind: 'issue', reqId: issue.reqId, taskId: '', issueId: issue.issueId }
    const issueNode = DetailPane(detailProps({ requirement: makeRequirement(), issue, selection }))
    expect(first(issueNode, (element) => element.type === Chip)?.props['tone']).toBe('warn')
  })

  it('derives a loading detail for a task without task detail state', () => {
    const requirement = makeRequirement()
    const task = makeTask()
    const selection = { kind: 'task', reqId: task.reqId, taskId: task.taskId, issueId: '' }
    const node = DetailPane(detailProps({ requirement, task, selection, tab: 'overview' }))
    const overview = first(node, (element) => element.type === TaskOverview)
    expect(overview?.props['detail']).toEqual({
      phase: 'loading',
      reqId: 'req-001',
      data: null,
      error: '',
    })
  })

  it('maps every tab onto its content component', () => {
    const requirement = makeRequirement()
    const task = makeTask()
    const requirementSelection = {
      kind: 'requirement',
      reqId: requirement.reqId,
      taskId: '',
      issueId: '',
    }
    const taskSelection = {
      kind: 'task',
      reqId: requirement.reqId,
      taskId: task.taskId,
      issueId: '',
    }
    const issueSelection = {
      kind: 'issue',
      reqId: requirement.reqId,
      taskId: task.taskId,
      issueId: 'issue-1',
    }
    const activity = DetailPane(
      detailProps({ requirement, selection: requirementSelection, tab: 'activity' }),
    )
    expect(first(activity, (element) => element.type === RequirementActivity)).toBeDefined()
    const relations = DetailPane(
      detailProps({
        requirement,
        tasks: [task],
        selection: requirementSelection,
        tab: 'relations',
      }),
    )
    expect(
      first(relations, (element) => element.type === RelationsPanel)?.props['current'],
    ).toBeNull()
    const tests = DetailPane(
      detailProps({ requirement, selection: requirementSelection, tab: 'tests' }),
    )
    expect(first(tests, (element) => element.type === RequirementTests)).toBeDefined()
    const changes = DetailPane(
      detailProps({ requirement, selection: requirementSelection, tab: 'changes' }),
    )
    expect(first(changes, (element) => element.type === VersionPanel)).toBeDefined()
    const taskTests = DetailPane(
      detailProps({ requirement, task, selection: taskSelection, tab: 'tests' }),
    )
    expect(first(taskTests, (element) => element.type === TestsPanel)).toBeDefined()
    const issueTests = DetailPane(
      detailProps({
        requirement,
        task,
        issue: makeIssue(),
        selection: issueSelection,
        tab: 'tests',
      }),
    )
    expect(first(issueTests, (element) => element.type === TestsPanel)).toBeDefined()
    const issueRelations = DetailPane(
      detailProps({
        requirement,
        task,
        issue: makeIssue(),
        selection: issueSelection,
        tab: 'relations',
      }),
    )
    expect(
      first(issueRelations, (element) => element.type === RelationsPanel)?.props['current'],
    ).toBe(task)
  })
})

describe('client all tasks pane', () => {
  function allTasksProps(
    overrides: Partial<Parameters<typeof AllTasksPane>[0]> = {},
  ): Parameters<typeof AllTasksPane>[0] {
    return {
      t: translate,
      requirements: [],
      tasks: [],
      issues: [],
      onOpenRequirement: vi.fn(),
      onOpenTask: vi.fn(),
      onOpenIssue: vi.fn(),
      ...overrides,
    }
  }

  it('groups tasks by requirement plan and links requirements and rows', () => {
    const requirement = makeRequirement()
    const second = makeRequirement({ reqId: 'req-002', title: '第二个需求', planVersion: 1 })
    const third = makeRequirement({ reqId: 'req-003', title: '空需求', planVersion: 1 })
    const current = makeTask({ taskId: 'task-1', goal: '当前任务', state: 'running' })
    const otherRequirement = makeTask({ taskId: 'task-2', reqId: 'req-999', goal: '其他需求任务' })
    const oldPlan = makeTask({
      taskId: 'task-3',
      reqId: 'req-002',
      planVersion: 1,
      goal: '旧计划任务',
    })
    const issue = makeIssue({ taskId: 'task-1' })
    const onOpenRequirement = vi.fn()
    const node = AllTasksPane(
      allTasksProps({
        requirements: [requirement, second, third],
        tasks: [current, otherRequirement, oldPlan],
        issues: [issue],
        selectedTaskId: 'task-1',
        onOpenRequirement,
      }),
    )
    expect(node.type).toBe('main')
    expect(node.props.className).toBe('flb-main-pane')
    expect(textOf(node)).toContain(translate('tasks.title'))
    expect(textOf(node)).toContain(translate('overview.searchScope', { limit: 100 }))
    const rows = byType(node, TaskRow)
    expect(rows).toHaveLength(2)
    expect(rows[0]?.props['selected']).toBe(true)
    expect(rows[0]?.props['issue']).toBe(issue)
    expect(rows[1]?.props['selected']).toBe(false)
    expect(textOf(node)).toContain(translate('wb.noExecutionHint'))
    invoke(buttonByText(node, required(requirement.title, 'title')), 'onClick')
    expect(onOpenRequirement).toHaveBeenCalledWith('req-001')
  })

  it('renders the no-match hint when no requirement is visible', () => {
    const node = AllTasksPane(allTasksProps())
    expect(textOf(node)).toContain(translate('wb.noMatch'))
  })
})

describe('client queue pane', () => {
  const rows = [
    {
      key: 'row-1',
      priorityLabel: '高',
      reason: '任务失败',
      detail: '测试失败原因',
      target: 'req-001',
      stage: 'verification',
      tone: 'error',
      actionLabel: '查看',
    },
    {
      key: 'row-2',
      priorityLabel: '中',
      reason: '待决定',
      detail: '',
      target: 'req-002',
      stage: 'approval',
      tone: 'warn',
      actionLabel: '打开',
    },
  ]

  function queueProps(
    overrides: Partial<Parameters<typeof QueuePane>[0]> = {},
  ): Parameters<typeof QueuePane>[0] {
    return {
      t: translate,
      rows,
      phase: 'ready',
      total: 5,
      onBack: vi.fn(),
      onRefresh: vi.fn(),
      onBlockedOnly: vi.fn(),
      onOpen: vi.fn(),
      onLoadMore: vi.fn(),
      ...overrides,
    }
  }

  it('renders rows, filters and pagination', () => {
    const onBack = vi.fn()
    const onRefresh = vi.fn()
    const onBlockedOnly = vi.fn()
    const onOpen = vi.fn()
    const onLoadMore = vi.fn()
    const node = QueuePane(
      queueProps({
        blockedOnly: true,
        from: 'tasks',
        hasMore: true,
        onBack,
        onRefresh,
        onBlockedOnly,
        onOpen,
        onLoadMore,
      }),
    )
    expect(node.type).toBe('main')
    expect(node.props.className).toBe('flb-queue')
    expect(textOf(node)).toContain(translate('queue.title'))
    expect(textOf(node)).toContain(translate('queue.scope', { count: 5 }))
    invoke(buttonByText(node, translate('queue.back.tasks')), 'onClick')
    expect(onBack).toHaveBeenCalled()

    const checkbox = first(node, (element) => element.type === 'input')
    expect(checkbox?.props['checked']).toBe(true)
    invoke(checkbox, 'onChange', domEvent({ checked: false }))
    expect(onBlockedOnly).toHaveBeenCalledWith(false)

    invoke(buttonByText(node, translate('page.refresh')), 'onClick')
    expect(onRefresh).toHaveBeenCalled()

    expect(byType(node, 'th').map((header) => textOf(header))).toEqual([
      translate('queue.priority'),
      translate('queue.reason'),
      translate('queue.target'),
      translate('queue.next'),
    ])
    expect(byClass(node, 'flb-queue-table')).toHaveLength(1)
    expect(byType(node, 'tr')).toHaveLength(3)
    expect(chipWithText(node, '高')?.props['tone']).toBe('error')
    expect(textOf(node)).toContain('测试失败原因')
    invoke(buttonByText(node, '查看'), 'onClick')
    expect(onOpen).toHaveBeenCalledWith(rows[0])

    const more = buttonByText(node, translate('queue.more'))
    expect(more?.props['disabled']).toBe(false)
    invoke(more, 'onClick')
    expect(onLoadMore).toHaveBeenCalled()
  })

  it('renders the error line, loading states and disabled pagination', () => {
    const node = QueuePane(queueProps({ phase: 'loading', error: '队列读取失败', hasMore: true }))
    const error = byClass(node, 'flb-error')[0]
    expect(error?.props['role']).toBe('alert')
    expect(textOf(error)).toBe('队列读取失败')
    expect(textOf(node)).toContain(translate('queue.loading'))
    expect(buttonByText(node, translate('queue.more'))?.props['disabled']).toBe(true)

    const loadingEmpty = QueuePane(queueProps({ rows: [], phase: 'refreshing' }))
    expect(textOf(loadingEmpty)).toContain(translate('queue.loading'))
    expect(byClass(loadingEmpty, 'flb-queue-table')).toHaveLength(0)

    const readyEmpty = QueuePane(queueProps({ rows: [], phase: 'ready' }))
    expect(textOf(readyEmpty)).toContain(translate('queue.empty'))

    const requirementScope = QueuePane(
      queueProps({ rows: [], phase: 'ready', from: '', hasMore: false }),
    )
    expect(buttonByText(requirementScope, translate('queue.back.requirement'))).toBeDefined()
    expect(byClass(requirementScope, 'flb-queue-more')).toHaveLength(0)
    expect(first(requirementScope, (element) => element.type === 'input')?.props['checked']).toBe(
      false,
    )
  })
})

describe('client reliability formatting', () => {
  it('formats percentages only for finite numbers', () => {
    expect(reliabilityPercent(0)).toBe('0%')
    expect(reliabilityPercent(12.34)).toBe('12.3%')
    expect(reliabilityPercent(-5)).toBe('-5%')
    expect(reliabilityPercent('12')).toBeNull()
    expect(reliabilityPercent(null)).toBeNull()
    expect(reliabilityPercent(Number.NaN)).toBeNull()
    expect(reliabilityPercent(Number.POSITIVE_INFINITY)).toBeNull()
  })

  it('labels units with the dictionary when it knows them', () => {
    expect(reliabilityUnit(translate, { unit: 'errors' }, 42)).toBe(
      '42 ' + translate('reliability.unit.errors'),
    )
    expect(reliabilityUnit(translate, { unit: 'mystery' }, 7)).toBe('7 mystery')
    expect(reliabilityUnit(translate, {}, 42)).toBe('42')
    expect(reliabilityUnit(translate, {}, '42')).toBe('—')
    expect(reliabilityUnit(translate, {}, Number.NaN)).toBe('—')
  })

  it('formats durations across milliseconds, seconds and minutes', () => {
    expect(reliabilityDuration('nope')).toBe('—')
    expect(reliabilityDuration(999)).toBe('999ms')
    expect(reliabilityDuration(1000)).toBe('1s')
    expect(reliabilityDuration(59_999)).toBe('60s')
    expect(reliabilityDuration(60_000)).toBe('1m')
    expect(reliabilityDuration(125_000)).toBe('2.1m')
  })

  it('formats seconds with the matching duration unit', () => {
    expect(reliabilitySeconds(translate, -1)).toBe(translate('reliability.runtime.mttrMissing'))
    expect(reliabilitySeconds(translate, '30')).toBe(translate('reliability.runtime.mttrMissing'))
    expect(reliabilitySeconds(translate, 30)).toBe(
      translate('reliability.duration.seconds', { value: 30 }),
    )
    expect(reliabilitySeconds(translate, 90)).toBe(
      translate('reliability.duration.minutes', { value: 2 }),
    )
    expect(reliabilitySeconds(translate, 7200)).toBe(
      translate('reliability.duration.hours', { value: 2 }),
    )
    expect(reliabilitySeconds(translate, 4500)).toBe(
      translate('reliability.duration.hours', { value: 1.3 }),
    )
  })

  it('formats weeks as MM-DD and keeps unparseable input', () => {
    expect(reliabilityWeek('not-a-date')).toBe('not-a-date')
    expect(reliabilityWeek('2026-01-02T00:00:00.000Z')).toBe('01-02')
    expect(reliabilityWeek('2026-11-30T00:00:00.000Z')).toBe('11-30')
  })

  it('renders the kpi tone, value, label and optional note', () => {
    const node = ReliabilityKpi({
      label: '可用性',
      value: '99.9%',
      note: '最近 7 天',
      threshold: 99,
      tone: 'success',
    })
    expect(node.props['data-tone']).toBe('success')
    expect(textOf(node)).toContain('99.9%')
    expect(textOf(node)).toContain('可用性')
    expect(textOf(node)).toContain('最近 7 天')
    const bare = ReliabilityKpi({ label: '样本', value: 5 })
    expect(bare.props['data-tone']).toBe('idle')
    expect(byClass(bare, 'flb-rel-kpi-note')).toHaveLength(0)
    expect(textOf(bare)).toContain('5')
  })

  it('exposes the ops tone maps and reliability window keys', () => {
    expect(OPS_STATE_TONE['recovered']).toBe('success')
    expect(OPS_STATE_TONE['unresolved']).toBe('error')
    expect(OPS_STATE_TONE['closed']).toBe('idle')
    expect(OPS_SEVERITY_TONE['critical']).toBe('error')
    expect(OPS_SEVERITY_TONE['minor']).toBe('idle')
    expect(OPS_MONITOR_TONE['degraded']).toBe('warn')
    expect(OPS_MONITOR_TONE['healthy']).toBe('success')
    expect(GATE_TONES['pass']).toBe('success')
    expect(GATE_TONES['skipped']).toBe('warn')
    expect(GATE_TONES['not_run']).toBe('idle')
    expect(RELIABILITY_WINDOW_KEYS).toEqual(['7d', '30d', '90d', 'all'])
  })
})

describe('client module registration', () => {
  it('registers under the forgeloop client module id and binds the translator', () => {
    expect(registeredId).toBe('forgeloop-dsh')
    expect(moduleT).toBe(translate)
    const replacement: Translate = (key) => `replaced:${key}`
    setT(replacement)
    expect(moduleT).toBe(replacement)
    setT(translate)
    expect(moduleT).toBe(translate)
  })
})
