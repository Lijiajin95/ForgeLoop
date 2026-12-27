import { makeTestMetrics } from './support/test-metrics-fixture.js'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { ReliabilityPane } from '../src/client/parts/part-apply-03'

interface ElementNode {
  type: string | ((props: Record<string, unknown>) => unknown)
  props: Record<string, unknown>
  children: unknown[]
}

const stateQueue: unknown[] = []
let stateWrites: unknown[][] = []
let stateSetters: ((value: unknown) => void)[] = []

const fakeReact = {
  createElement(
    type: ElementNode['type'],
    props: Record<string, unknown> | null,
    ...children: unknown[]
  ): ElementNode {
    return { type, props: props ?? {}, children }
  },
  useState(initial: unknown): [unknown, (value: unknown) => void] {
    const index = stateSetters.length
    stateWrites[index] = []
    const setter = (value: unknown) => {
      const writes = stateWrites.at(index)
      if (writes) writes.push(value)
    }
    stateSetters[index] = setter
    return [stateQueue.length > 0 ? stateQueue.shift() : initial, setter]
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
  stateQueue.length = 0
  stateWrites = []
  stateSetters = []
})

const AT = '2026-12-01T08:00:00Z'
const EARLIER = '2026-11-30T08:00:00Z'
const SHA = 'abcdef1234567890abcdef1234567890abcdef12'

function translate(key: string, params?: Readonly<Record<string, string | number>>): string {
  if (!params) return key
  const pairs = Object.keys(params).map((name) => `${name}=${String(params[name])}`)
  return `${key}(${pairs.join(',')})`
}

type Overrides = Record<string, unknown>

function makeRate(overrides: Overrides = {}) {
  return { pass: 9, total: 10, rate: 90, ...overrides }
}

function makeTests(overrides: Overrides = {}) {
  return {
    files: 12,
    total: 200,
    passed: 198,
    failed: 2,
    skipped: 1,
    durationMs: 3200,
    ...overrides,
  }
}

function makeCoverage(overrides: Overrides = {}) {
  return {
    lines: 93.2,
    statements: 92.4,
    functions: 95.5,
    branches: 86.1,
    thresholds: { lines: 90, statements: 90, functions: 95, branches: 85 },
    files: [
      {
        path: 'src/covered.ts',
        lines: 93.2,
        statements: 92.4,
        functions: 95.5,
        branches: 86.1,
      },
    ],
    ...overrides,
  }
}

function makeKeyFile(overrides: Overrides = {}) {
  return {
    path: 'src/covered.ts',
    present: true,
    passed: true,
    lines: 91,
    statements: 91,
    functions: 96,
    branches: 88,
    thresholds: { lines: 90, functions: 95, branches: 85 },
    ...overrides,
  }
}

function makeKeyCoverage(overrides: Overrides = {}) {
  return {
    total: 3,
    passed: 1,
    files: [
      makeKeyFile(),
      makeKeyFile({
        path: 'src/low.ts',
        passed: false,
        present: true,
        lines: 60,
        statements: 60,
        functions: 70,
        branches: 50,
      }),
      makeKeyFile({
        path: 'src/absent.ts',
        passed: false,
        present: false,
        lines: null,
        statements: null,
        functions: null,
        branches: null,
      }),
    ],
    ...overrides,
  }
}

function makeMutation(overrides: Overrides = {}) {
  return {
    score: 86,
    killed: 300,
    survived: 40,
    timeout: 2,
    noCoverage: 1,
    thresholds: { break: 85, low: 80, high: 95 },
    ...overrides,
  }
}

function makeBudgets(overrides: Overrides = {}) {
  return {
    assertions: { current: 120, baseline: 130 },
    tokens: { fileLimit: 2000, overLimit: 0, maxFile: 'src/part.ts', maxTokens: 1800 },
    ...overrides,
  }
}

function makeGate(overrides: Overrides = {}) {
  return {
    id: 'gate-lines',
    label: '行覆盖率',
    status: 'pass',
    command: 'npx vitest run',
    measured: 93.4,
    unit: 'percent',
    threshold: 90,
    durationMs: 1500,
    at: AT,
    ...overrides,
  }
}

function makeSnapshot(overrides: Overrides = {}) {
  return {
    availability: 'fresh',
    path: '/repo/.cache/reliability.json',
    generatedAt: AT,
    commit: SHA,
    branch: 'main',
    dirty: false,
    behindCommits: null,
    ageSeconds: 42,
    packageVersion: '0.0.2',
    gates: [makeGate()],
    tests: makeTests(),
    coverage: makeCoverage(),
    keyCoverage: makeKeyCoverage(),
    mutation: makeMutation(),
    budgets: makeBudgets(),
    suppressions: 0,
    provenance: makeProvenance(),
    environment: makeEnvironment(),
    stability: makeStability(),
    error: '',
    warnings: [],
    ...overrides,
  }
}

function makeStability(overrides: Overrides = {}) {
  return {
    generatedAt: AT,
    rounds: 3,
    seed: '20261103',
    status: 'PASS',
    files: 7,
    attempts: 21,
    passed: 21,
    failed: 0,
    errors: 0,
    flakyFiles: 0,
    consistentFiles: 7,
    flakyRate: 0,
    repeatConsistency: 100,
    ...overrides,
  }
}

function makeProvenance(overrides: Overrides = {}) {
  return {
    source: 'ci',
    runId: '43132824985',
    workflow: 'Engineering quality',
    head: SHA,
    conclusion: 'success',
    event: 'push',
    runUrl: 'https://github.com/example/actions/runs/43132824985',
    ...overrides,
  }
}

function makeEnvironment(overrides: Overrides = {}) {
  return {
    nodeVersion: 'v26.14.0',
    platform: 'linux-x64',
    pnpmVersion: '11.28.5',
    lockfileSha256: 'a'.repeat(64),
    dshVersion: '0.3.0-rc.2',
    baseImageDigest: 'sha256:' + 'b'.repeat(64),
    baseImage: 'node:26.14.0-bookworm-slim',
    basePinBuiltAt: AT,
    ...overrides,
  }
}

function makeTrend(overrides: Overrides = {}) {
  return {
    weekStart: '2026-11-24T00:00:00Z',
    verificationPass: 3,
    verificationBlock: 1,
    failureRounds: 2,
    deploymentsVerified: 1,
    deploymentsFailed: 0,
    ...overrides,
  }
}

function makeEvent(overrides: Overrides = {}) {
  return {
    kind: 'verification',
    at: AT,
    reqId: 'req-1',
    title: '验证通过',
    detail: '细节',
    ...overrides,
  }
}

function makeRuntime(overrides: Overrides = {}) {
  return {
    verification: makeRate({ pass: 9, total: 10, rate: 90 }),
    firstPassVerification: makeRate({ pass: 8, total: 10, rate: 80 }),
    businessReview: makeRate({ pass: 10, total: 10, rate: 100 }),
    deployment: makeRate({ pass: 5, total: 5, rate: 100 }),
    failureRounds: {
      total: 12,
      requirements: 6,
      perRequirement: 2,
      byStage: {
        planning: 3,
        implementation_review: 2,
        formal_test: 4,
        interrupted: 0,
        verification: 3,
        business_review: 0,
        user_acceptance: 0,
      },
    },
    tasks: { total: 20, delivered: 15, failed: 1, blocked: 1, awaitingUser: 1, running: 2 },
    ops: { opened: 4, closed: 4, recovered: 3, unresolved: 1, mttrSeconds: 120 },
    candidateBuilds: 3,
    deploymentFailures: [{ checkId: 'smoke', count: 2 }],
    deploymentIntents: {
      verified: 3,
      failed: 1,
      rolledBack: 1,
      pending: 1,
      total: 6,
      rate: makeRate({ pass: 3, total: 6, rate: 50 }),
      byState: { verified: 3 },
    },
    trend: [makeTrend()],
    recentEvents: [
      makeEvent(),
      makeEvent({ kind: 'deployment', reqId: 'req-2', title: '部署失败', detail: '' }),
      makeEvent({ kind: 'ops', reqId: 'req-3', title: '告警', detail: 'CPU 高' }),
    ],
    ...overrides,
  }
}

function makePoint(overrides: Overrides = {}) {
  return {
    schemaVersion: 1,
    generatedAt: AT,
    commit: SHA,
    branch: 'main',
    dirty: false,
    gates: { pass: 9, fail: 1, skipped: 0, notRun: 0 },
    tests: { passed: 198, total: 200, failed: 2, skipped: 1, durationMs: 3200 },
    coverage: { lines: 93.2, functions: 95.5, branches: 86.1 },
    mutation: { score: 88 },
    architecture: {
      modules: 40,
      layers: 5,
      localEdges: 80,
      crossLayerEdges: 4,
      crossLayerRatio: 0.05,
    },
    gateDurationMs: 1500,
    budgets: { assertionsCurrent: 120, assertionsBaseline: 130, tokensOverLimit: 0 },
    ...overrides,
  }
}

function makePointWithoutQuality(overrides: Overrides = {}) {
  return makePoint({
    commit: '',
    dirty: true,
    gates: { pass: 0, fail: 0, skipped: 1, notRun: 0 },
    tests: null,
    coverage: null,
    mutation: null,
    architecture: null,
    gateDurationMs: null,
    budgets: null,
    ...overrides,
  })
}

function makeSample(overrides: Overrides = {}) {
  return {
    sampleId: 1,
    project: 'forgeloop',
    sampledAt: AT,
    revision: 'rev-1',
    asOf: EARLIER,
    commit: SHA,
    verification: makeRate({ pass: 9, total: 10, rate: 90 }),
    firstPassVerification: makeRate({ pass: 8, total: 10, rate: 80 }),
    businessReview: makeRate({ pass: 10, total: 10, rate: 100 }),
    deployment: makeRate({ pass: 5, total: 5, rate: 100 }),
    failureRounds: { total: 4, requirements: 2 },
    tasks: {
      total: 10,
      delivered: 8,
      failed: 1,
      blocked: 0,
      awaitingUser: 0,
      running: 1,
    },
    ops: { opened: 2, closed: 2, recovered: 1, unresolved: 1, mttrSeconds: 90 },
    candidateBuilds: 2,
    deploymentIntents: { verified: 1, failed: 0, rolledBack: 0, pending: 1 },
    ...overrides,
  }
}

function makeHistory(overrides: Overrides = {}) {
  return {
    samples: [makeSample()],
    snapshots: [makePoint()],
    sampleLimit: 20,
    snapshotHistoryLimit: 10,
    ...overrides,
  }
}

function makeGroup(overrides: Overrides = {}) {
  return {
    project: 'forgeloop',
    acceptedDate: '2026-11-01',
    cutoff: '2026-12-01',
    accepted: 4,
    delivered: 3,
    rate: 75,
    undelivered: [],
    ...overrides,
  }
}

function makeDuration(overrides: Overrides = {}) {
  return {
    samples: 12,
    medianMinutes: 30,
    p90Minutes: 60,
    delivered: [],
    pending: [{ reqId: 'req-9', status: 'blocked', waitedMinutes: 30 }],
    ...overrides,
  }
}

function makeDelivery(overrides: Overrides = {}) {
  return {
    cutoff: '2026-12-01T08:00:00Z',
    groups: [makeGroup()],
    durations: makeDuration(),
    interventions: {
      requirements: [],
      totalRequirements: 0,
      totalMinutes: 0,
      unknownCount: 0,
    },
    ...overrides,
  }
}

function makeRatio(overrides: Overrides = {}) {
  return { state: 'measured', numerator: 9, denominator: 10, value: 0.9, ...overrides }
}

function makeQuantile(overrides: Overrides = {}) {
  return { state: 'measured', samples: 12, p50Minutes: 3.5, p90Minutes: 9, ...overrides }
}

function makeDevBase(overrides: Overrides = {}) {
  return {
    definitionVersion: 1,
    window: {
      key: '30d',
      from: '2026-11-01T00:00:00Z',
      to: '2026-12-01T00:00:00Z',
    },
    startup: {
      state: 'measured',
      started: makeRatio({ value: 0.9, numerator: 9 }),
      waits: makeQuantile({ samples: 0, p50Minutes: null, p90Minutes: null }),
      notStarted: [],
    },
    commit: {
      state: 'measured',
      completed: makeRatio({ value: 0.7, numerator: 7 }),
      cycle: makeQuantile({ p50Minutes: 4 }),
      pending: [],
    },
    firstPass: {
      state: 'measured',
      passed: makeRatio({ state: 'no-sample', denominator: 0, numerator: 0, value: null }),
      environmentBlocked: 0,
      noResult: 0,
    },
    manual: {
      state: 'measured',
      rate: makeRatio({ state: 'stale', value: 0.5, numerator: 1, denominator: 2 }),
      minutes: 30,
      samples: 3,
      unknownDuration: 0,
      requirements: [],
    },
    ...overrides,
  }
}

function makeDevBaseline(overrides: Overrides = {}) {
  return {
    definitionVersion: 1,
    window: {
      key: '30d',
      from: '2026-10-01T00:00:00Z',
      to: '2026-11-01T00:00:00Z',
    },
    startup: {
      state: 'measured',
      started: makeRatio({ value: 0.8, numerator: 8 }),
      waits: makeQuantile({ p50Minutes: 3 }),
      notStarted: [],
    },
    commit: {
      state: 'measured',
      completed: makeRatio({ value: 0.8, numerator: 8 }),
      cycle: makeQuantile({ p50Minutes: 4 }),
      pending: [],
    },
    firstPass: {
      state: 'measured',
      passed: makeRatio({ value: 0.6, numerator: 6 }),
      environmentBlocked: 1,
      noResult: 0,
    },
    manual: {
      state: 'measured',
      rate: makeRatio({ value: 0.5, numerator: 1, denominator: 2 }),
      minutes: 40,
      samples: 4,
      unknownDuration: 1,
      requirements: [],
    },
    ...overrides,
  }
}

function makeDev(overrides: Overrides = {}) {
  return { ...makeDevBase(), previous: makeDevBaseline(), ...overrides }
}

function makeReport(overrides: Overrides = {}) {
  return {
    project: 'forgeloop',
    generatedAt: AT,
    revision: 'rev-1',
    measurement: { asOf: AT, commit: SHA, branch: 'main', source: 'snapshot' },
    window: {
      key: '30d',
      from: '2026-11-01T00:00:00Z',
      to: '2026-12-01T00:00:00Z',
    },
    snapshot: makeSnapshot(),
    runtime: makeRuntime(),
    history: makeHistory(),
    dev: makeDev(),
    delivery: makeDelivery(),
    failureStages: [
      { stage: 'formal_test', current: 4, previous: 2 },
      { stage: 'verification', current: 1, previous: 1 },
    ],
    dispatch: [
      { key: 'requests.total', current: 12, previous: 10 },
      { key: 'requests.autoAdvance', current: null, previous: null },
      { key: 'requests.failed', current: 3, previous: undefined },
      { key: 'custom.key', current: 1, previous: 0 },
    ],
    scenarioCoverage: [
      { key: 'scenarios.total', current: 5, previous: 4 },
      { key: 'scenarios.passed', current: 4, previous: 4 },
    ],
    testMetrics: makeTestMetrics(),
    warnings: [],
    ...overrides,
  }
}

function renderPane(overrides: Overrides = {}, states: readonly unknown[] = []): ElementNode {
  stateQueue.length = 0
  const [current = 0, baseline = 1, tab, ...nested] = states
  stateQueue.push(current, baseline, ...nested)
  stateWrites = []
  stateSetters = []
  const rendered: unknown = ReliabilityPane({
    tab: tab === 'tests' ? 'tests' : 'overview',
    t: translate,
    onRetry: () => undefined,
    onOpenRequirement: () => undefined,
    ...overrides,
  })
  if (!isElement(rendered)) throw new Error('expected the reliability pane to render an element')
  return rendered
}

function must<T>(value: T | undefined, name: string): T {
  if (value === undefined) throw new Error(`missing ${name}`)
  return value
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

function expectContainsAll(text: string, needles: readonly string[]): void {
  for (const needle of needles) expect(text).toContain(needle)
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

function propText(element: ElementNode, name: string): string {
  const value = element.props[name]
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

function clickElement(element: ElementNode): void {
  const handler = element.props['onClick']
  if (!isElementHandler(handler)) throw new Error('元素缺少 onClick')
  handler()
}

function changeElement(element: ElementNode, value: string): void {
  const handler = element.props['onChange']
  if (!isElementHandler(handler)) throw new Error('元素缺少 onChange')
  const target = { value }
  handler({ target, currentTarget: target })
}

function isElementHandler(value: unknown): value is (event?: unknown) => void {
  return typeof value === 'function'
}

function chipTexts(node: unknown): string[] {
  return matchingClass(node, 'flb-chip').map((element) => textOf(element))
}

describe('reliability pane', () => {
  it('waits for a snapshot and offers a retry after a load error', () => {
    const loading = renderPane({ data: null })
    expect(textOf(loading)).toBe('reliability.loading')

    const missingSnapshot = renderPane({ data: { ...makeReport(), snapshot: undefined } })
    expect(textOf(missingSnapshot)).toBe('reliability.loading')

    const onRetry = vi.fn()
    const failed = renderPane({ data: null, error: '网关超时', onRetry })
    const banner = oneClass(failed, 'flb-rel-error')
    expect(textOf(banner)).toContain('网关超时')
    clickElement(buttonByText(banner, 'reliability.retry'))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('renders a missing snapshot without quality sections', () => {
    const data = makeReport({
      measurement: { asOf: AT, commit: '', branch: '', source: 'current' },
      window: { key: 'all', from: null, to: AT },
      snapshot: makeSnapshot({
        availability: 'missing',
        gates: [],
        tests: null,
        coverage: null,
        keyCoverage: null,
        mutation: null,
        budgets: null,
        suppressions: 0,
        error: '',
      }),
      history: makeHistory({ samples: [], snapshots: [] }),
      warnings: ['快照不存在', '快照不存在'],
      runtime: makeRuntime({
        verification: makeRate({ pass: 0, total: 0, rate: null }),
        firstPassVerification: makeRate({ pass: 0, total: 0, rate: null }),
        businessReview: makeRate({ pass: 0, total: 0, rate: null }),
        deployment: makeRate({ pass: 0, total: 0, rate: null }),
        failureRounds: { total: 0, requirements: 0, perRequirement: null, byStage: {} },
        tasks: { total: 0, delivered: 0, failed: 0, blocked: 0, awaitingUser: 0, running: 0 },
        ops: { opened: 0, closed: 0, recovered: 0, unresolved: 0, mttrSeconds: null },
        candidateBuilds: 0,
        deploymentFailures: [],
        deploymentIntents: {
          verified: 0,
          failed: 0,
          rolledBack: 0,
          pending: 0,
          total: 0,
          rate: makeRate({ pass: 0, total: 0, rate: null }),
          byState: {},
        },
        trend: [],
        recentEvents: [],
      }),
      dev: makeDev({
        previous: null,
        startup: {
          state: 'not-run',
          started: makeRatio({ state: 'not-run', value: null, numerator: 0 }),
          waits: makeQuantile({ state: 'not-run', samples: 0 }),
          notStarted: [],
        },
      }),
    })
    const node = renderPane({ data })

    expect(textOf(oneClass(node, 'flb-rel-head'))).toContain('reliability.snapshot.missing')
    expect(textOf(node)).toContain('reliability.verdict.missing')
    expect(textOf(node)).toContain('reliability.verdict.missingHint')
    expect(matchingClass(node, 'flb-rel-warnings')).toHaveLength(0)
    expect(matchingClass(node, 'flb-rel-kpis')).toHaveLength(0)
    expect(textOf(node)).not.toContain('reliability.gates.title')
    expect(textOf(node)).not.toContain('reliability.coverage.title')
    expect(textOf(node)).toContain('reliability.dev.empty')
    expect(textOf(node)).toContain('reliability.window.allRange')
    expect(textOf(node)).toContain('reliability.runtime.noSamples')
    expect(textOf(node)).toContain('reliability.history.emptySamples')
    expect(textOf(renderPane({ data, tab: 'tests' }))).toContain(
      'reliability.history.emptySnapshots',
    )
    expect(textOf(node)).toContain('reliability.events.empty')
    expect(matchingClass(node, 'flb-rel-rates')).toHaveLength(1)
  })

  it('renders an invalid snapshot as an error with its warnings', () => {
    const node = renderPane({
      data: makeReport({
        warnings: ['坏行', '坏行', '缺字段'],
        measurement: { asOf: AT, commit: '', branch: '', source: 'snapshot' },
        snapshot: makeSnapshot({
          availability: 'invalid',
          error: '快照解析失败',
          dirty: true,
          behindCommits: 3,
        }),
      }),
    })

    const head = oneClass(node, 'flb-rel-head')
    expect(textOf(head)).toContain('reliability.snapshot.invalid')
    expect(textOf(head)).toContain('reliability.snapshot.behind(count=3)')
    expect(textOf(head)).toContain('reliability.snapshot.dirty')
    expect(textOf(head)).toContain('branch=—')
    expect(textOf(node)).toContain('reliability.verdict.invalid')
    expect(textOf(node)).toContain('reliability.verdict.invalidHint')
    const warnings = oneClass(node, 'flb-rel-warnings')
    expect(textOf(warnings)).toContain('坏行')
    expect(textOf(warnings)).toContain('缺字段')
    expect(matchingClass(warnings, 'flb-rel-warnings')).toHaveLength(1)
    expect(matchingClass(node, 'flb-rel-kpis')).toHaveLength(0)
    expect(textOf(node)).not.toContain('reliability.gates.title')
  })

  it('renders a stale report with dashboards, tables and events', () => {
    const onOpenRequirement = vi.fn()
    const data = makeReport({
      warnings: ['快照已过期', '快照已过期'],
      runtime: makeRuntime({
        deploymentFailures: [null, { checkId: 'incomplete' }, { checkId: 'smoke', count: 2 }],
      }),
      snapshot: makeSnapshot({
        availability: 'stale',
        behindCommits: 2,
        gates: [
          makeGate({ id: 'gate-lines', status: 'pass' }),
          makeGate({
            id: 'gate-build',
            label: '',
            status: 'skipped',
            command: '',
            measured: null,
            threshold: null,
            durationMs: null,
          }),
          makeGate({ id: 'gate-lint', status: 'not_run', measured: 0, threshold: 10 }),
        ],
        tests: makeTests({ failed: 0, passed: 200, total: 200 }),
        mutation: makeMutation({ score: 82 }),
        suppressions: 2,
      }),
      history: makeHistory({
        samples: [makeSample(), makeSample({ sampleId: 2, commit: '', sampledAt: EARLIER })],
        snapshots: [
          makePoint(),
          makePointWithoutQuality(),
          makePoint({ schemaVersion: 2, commit: 'bbbbbbbb' }),
        ],
      }),
    })
    const node = renderPane({ data, error: '上次刷新失败', checkedAt: AT, onOpenRequirement })
    const checks = renderPane({ data, tab: 'tests' })

    expect(textOf(oneClass(node, 'flb-rel-error'))).toContain('上次刷新失败')
    const head = oneClass(node, 'flb-rel-head')
    expect(textOf(head)).toContain('reliability.snapshot.stale')
    expect(textOf(head)).toContain('reliability.checkedAt')
    expect(textOf(head)).toContain('reliability.snapshot.behind(count=2)')
    expect(textOf(node)).toContain('reliability.verdict.stale')
    expect(textOf(node)).toContain('reliability.verdict.staleHint')
    const warnings = oneClass(node, 'flb-rel-warnings')
    expect(elementsOf(warnings).filter((element) => element.type === 'li')).toHaveLength(1)
    expect(textOf(warnings)).toContain('快照已过期')
    expect(textOf(warnings).match(/快照已过期/g)).toHaveLength(1)

    expect(matchingClass(node, 'flb-rel-kpi')).toHaveLength(4)
    expect(matchingClass(node, 'flb-rel-kpi').map((kpi) => propText(kpi, 'data-tone'))).toEqual([
      'warn',
      'success',
      'success',
      'warn',
    ])
    expect(chipTexts(node).filter((text) => text === 'reliability.gates.staleTag')).toHaveLength(4)
    expect(textOf(node)).toContain('reliability.gates.summary')
    expect(textOf(node)).toContain('reliability.gates.summary(pass=1,fail=0,skipped=1,notRun=1)')
    expect(textOf(node)).toContain('reliability.coverage.absent')
    expect(textOf(node)).toContain('reliability.coverage.recorded')
    expect(textOf(node)).toContain('reliability.budget.suppressions(count=2)')
    expectContainsAll(textOf(checks), [
      'reliability.gates.summary(pass=1,fail=0,skipped=1,notRun=1)',
      'reliability.compare.title',
      '— ·',
      'reliability.history.snapshotsMeta',
    ])
    expect(textOf(node)).toContain('P50 30 / P90 60 min（n=12）')
    expect(textOf(node)).toContain('asOf 2026-12-01T08:00:00Z')
    expect(textOf(node)).toContain('reliability.runtime.ops')
    expect(textOf(node)).toContain('reliability.runtime.deploymentFailures')
    expect(textOf(node)).toContain('smoke × 2')
    expect(textOf(node)).not.toContain('incomplete ×')
    expectContainsAll(textOf(node), ['+10 pp', '-10 pp', '0 pp', '0 min', '-1000 min'])
    expect(textOf(node)).toContain('reliability.dev.state.no-sample')
    expect(textOf(node)).toContain('reliability.history.samplesMeta')

    clickElement(buttonByText(node, 'reliability.events.open(reqId=req-2)'))
    expect(onOpenRequirement).toHaveBeenCalledWith('req-2')
    clickElement(buttonByText(node, 'reliability.events.open(reqId=req-3)'))
    expect(onOpenRequirement).toHaveBeenCalledWith('req-3')
  })
})

describe('reliability pane', () => {
  it('renders a fresh passing report with full quality data', () => {
    const node = renderPane({
      data: makeReport({
        snapshot: makeSnapshot({
          gates: [
            makeGate({ id: 'gate-a' }),
            makeGate({
              id: 'gate-b',
              status: 'pass',
              unit: 'ms',
              measured: 1500,
              threshold: 2000,
              durationMs: 65000,
            }),
          ],
          tests: makeTests({ failed: 0 }),
          mutation: makeMutation({ score: 92 }),
          suppressions: 3,
        }),
        history: makeHistory({ samples: [], snapshots: [] }),
        dev: makeDev({
          commit: {
            state: 'measured',
            completed: makeRatio({ state: 'not-run', value: 0.7, numerator: 7 }),
            cycle: makeQuantile({ p50Minutes: 4 }),
            pending: [],
          },
        }),
      }),
    })

    expect(textOf(node)).toContain('reliability.verdict.pass')
    expect(textOf(node)).toContain('reliability.verdict.passHint')
    expect(matchingClass(node, 'flb-rel-kpi').map((kpi) => propText(kpi, 'data-tone'))).toEqual([
      'success',
      'success',
      'success',
      'success',
    ])
    expect(textOf(node)).toContain('reliability.kpi.gates')
    expect(textOf(node)).toContain('2/2')
    expect(textOf(node)).toContain('reliability.coverage.threshold(value=90)')
    expect(textOf(node)).toContain('reliability.dev.state.not-run')
    expect(textOf(node)).toContain('reliability.history.emptySamples')
    expect(matchingClass(node, 'flb-rel-warnings')).toHaveLength(0)
    expect(chipTexts(node).filter((text) => text === 'reliability.snapshot.fresh')).toHaveLength(1)
    expect(matchingClass(node, 'flb-rel-events')).toHaveLength(1)
    expect(matchingClass(node, 'flb-rel-event')).toHaveLength(3)
  })

  it('falls back to not-collected copy when coverage, keys or budgets are absent', () => {
    const withoutCoverage = renderPane({
      data: makeReport({
        snapshot: makeSnapshot({
          coverage: null,
          keyCoverage: null,
          budgets: null,
          suppressions: 0,
          tests: makeTests({ failed: 0 }),
        }),
      }),
    })
    expect(textOf(withoutCoverage)).toContain('reliability.coverage.notCollected')
    expect(textOf(withoutCoverage)).toContain('reliability.value.notCollected')

    const withoutBarsExtras = renderPane({
      data: makeReport({
        snapshot: makeSnapshot({
          keyCoverage: null,
          budgets: null,
          suppressions: 0,
          tests: makeTests({ failed: 0 }),
        }),
      }),
    })
    expect(textOf(withoutBarsExtras)).toContain('reliability.coverage.title')
    expect(textOf(withoutBarsExtras)).not.toContain('reliability.budget.suppressions')
    expect(matchingClass(withoutBarsExtras, 'flb-rel-key')).toHaveLength(0)

    const suppressionsOnly = renderPane({
      data: makeReport({
        snapshot: makeSnapshot({
          keyCoverage: null,
          budgets: null,
          suppressions: 2,
          tests: makeTests({ failed: 0 }),
        }),
      }),
    })
    expect(textOf(suppressionsOnly)).toContain('reliability.budget.suppressions(count=2)')
    expect(textOf(suppressionsOnly)).not.toContain('reliability.budget.assertions')
    expect(textOf(suppressionsOnly)).not.toContain('reliability.budget.tokens')
  })

  it('renders dev metrics without a baseline or with unset values', () => {
    const withoutBaseline = renderPane({
      data: makeReport({
        dev: makeDev({
          previous: null,
          startup: {
            state: 'measured',
            started: makeRatio({
              state: '',
              value: undefined,
              numerator: 9,
              denominator: undefined,
            }),
            waits: makeQuantile({ samples: 0 }),
            notStarted: [],
          },
        }),
      }),
    })
    expect(textOf(withoutBaseline)).toContain('reliability.dev.noBaseline')
    expect(textOf(withoutBaseline)).toContain('reliability.dev.state.no-sample')
    expect(textOf(withoutBaseline)).toContain('—')

    const emptySamples = renderPane({
      data: makeReport({
        dev: makeDev({
          manual: {
            state: 'no-sample',
            rate: makeRatio({ state: 'no-sample', value: null, numerator: 1, denominator: 2 }),
            minutes: 0,
            samples: 0,
            unknownDuration: 0,
            requirements: [],
          },
          previous: makeDevBaseline({
            firstPass: {
              state: 'measured',
              passed: makeRatio({ value: null, numerator: null, denominator: 10 }),
              environmentBlocked: 0,
              noResult: 0,
            },
            manual: {
              state: 'measured',
              rate: makeRatio({ value: null, numerator: 1, denominator: 2 }),
              minutes: 0,
              samples: 0,
              unknownDuration: 0,
              requirements: [],
            },
          }),
        }),
      }),
    })
    expect(textOf(emptySamples)).toContain('reliability.dev.state.no-sample')
    expect(textOf(emptySamples)).toContain('0 min')
  })

  it('explains failed verdicts for gates, tests and coverage', () => {
    const gatesOnly = renderPane({
      data: makeReport({
        snapshot: makeSnapshot({
          gates: [makeGate({ id: 'gate-a', status: 'fail', measured: 80, threshold: 90 })],
          tests: makeTests({ failed: 0 }),
        }),
      }),
    })
    expect(textOf(gatesOnly)).toContain('reliability.verdict.gatesPart(count=1)')
    expect(textOf(gatesOnly)).not.toContain('reliability.verdict.testsPart')
    expect(textOf(gatesOnly)).not.toContain('reliability.verdict.coveragePart')

    const testsOnly = renderPane({
      data: makeReport({
        snapshot: makeSnapshot({
          tests: makeTests({ failed: 2 }),
        }),
      }),
    })
    expect(textOf(testsOnly)).toContain('reliability.verdict.testsPart(count=2)')
    expect(textOf(testsOnly)).not.toContain('reliability.verdict.gatesPart')

    const coverageOnly = renderPane({
      data: makeReport({
        snapshot: makeSnapshot({
          tests: makeTests({ failed: 0 }),
          coverage: makeCoverage({
            lines: 70,
            statements: 96,
            functions: 97,
            branches: 90,
          }),
          mutation: makeMutation({ score: null }),
        }),
      }),
    })
    expect(textOf(coverageOnly)).toContain('reliability.verdict.coveragePart(count=1)')
    expect(textOf(coverageOnly)).toContain('reliability.value.none')
    expect(textOf(coverageOnly)).toContain('break 85')

    const everything = renderPane({
      data: makeReport({
        snapshot: makeSnapshot({
          gates: [
            makeGate({ id: 'gate-a', status: 'fail' }),
            makeGate({ id: 'gate-b', status: 'pass' }),
            makeGate({ id: 'gate-c', status: 'skipped' }),
            makeGate({ id: 'gate-d', status: 'not_run' }),
            makeGate({
              id: 'gate-e',
              label: '',
              command: '',
              status: 'unknown',
              measured: null,
              threshold: null,
              durationMs: null,
            }),
          ],
          tests: makeTests({ failed: 3, files: null, passed: null, skipped: null }),
          coverage: makeCoverage({ lines: 70, statements: 70, functions: 70, branches: 70 }),
          path: '',
          warnings: ['门禁失败'],
        }),
      }),
    })
    expect(textOf(everything)).toContain('reliability.verdict.gatesPart(count=1)')
    expect(textOf(everything)).toContain('reliability.verdict.testsPart(count=3)')
    expect(textOf(everything)).toContain('reliability.verdict.coveragePart(count=4)')
    expect(
      matchingClass(everything, 'flb-rel-kpi').map((kpi) => propText(kpi, 'data-tone')),
    ).toEqual(['error', 'error', 'warn', 'success'])
    expect(textOf(everything)).toContain('reliability.status.unknown')
    expect(textOf(everything)).toContain('gate-e')
    expect(textOf(everything)).toContain('reliability.tests.summary')

    const coverageMissing = renderPane({
      data: makeReport({
        snapshot: makeSnapshot({
          tests: makeTests({ failed: 0 }),
          coverage: makeCoverage({
            lines: null,
            statements: null,
            functions: null,
            branches: null,
          }),
        }),
      }),
    })
    expect(textOf(coverageMissing)).toContain('reliability.verdict.coveragePart(count=4)')
    expect(textOf(coverageMissing)).toContain('reliability.value.notCollected')
    expect(propText(oneClass(coverageMissing, 'flb-rel-bar'), 'data-empty')).toBe('true')

    const mutationBelow = renderPane({
      data: makeReport({
        snapshot: makeSnapshot({
          tests: makeTests({ failed: 0 }),
          mutation: makeMutation({ score: 70 }),
        }),
      }),
    })
    expect(
      matchingClass(mutationBelow, 'flb-rel-kpi').map((kpi) => propText(kpi, 'data-tone')),
    ).toEqual(['success', 'success', 'success', 'error'])

    const budgetErrors = renderPane({
      data: makeReport({
        snapshot: makeSnapshot({
          tests: makeTests({ failed: 0 }),
          budgets: makeBudgets({
            assertions: { current: 140, baseline: 130 },
            tokens: { fileLimit: 2000, overLimit: 2, maxFile: 'src/big.ts', maxTokens: null },
          }),
        }),
      }),
    })
    expect(textOf(budgetErrors)).toContain(
      'reliability.budget.assertions(current=140,baseline=130)',
    )
    expect(textOf(budgetErrors)).toContain('reliability.budget.tokens(over=2,max=src/big.ts · —)')

    const budgetWithoutMaxFile = renderPane({
      data: makeReport({
        snapshot: makeSnapshot({
          tests: makeTests({ failed: 0 }),
          budgets: makeBudgets({
            tokens: { fileLimit: 2000, overLimit: 0, maxFile: '', maxTokens: null },
          }),
        }),
      }),
    })
    expect(textOf(budgetWithoutMaxFile)).toContain('reliability.budget.tokens(over=0,max=—)')
  })
})

describe('reliability pane', () => {
  it('renders empty and zeroed runtime, delivery and history sections', () => {
    const data = makeReport({
      measurement: { asOf: AT, commit: '', branch: '', source: 'current' },
      window: { key: 'all', from: null, to: AT },
      snapshot: makeSnapshot({
        gates: [],
        tests: null,
        coverage: null,
        keyCoverage: null,
        mutation: null,
        budgets: null,
        suppressions: 0,
        behindCommits: 0,
      }),
      warnings: ['没有采集到数据'],
      runtime: makeRuntime({
        verification: makeRate({ pass: 0, total: 0, rate: null }),
        firstPassVerification: makeRate({ pass: 0, total: 0, rate: null }),
        businessReview: makeRate({ pass: 0, total: 0, rate: null }),
        deployment: makeRate({ pass: 0, total: 0, rate: null }),
        failureRounds: { total: 0, requirements: 0, perRequirement: null, byStage: {} },
        tasks: { total: 0, delivered: 0, failed: 0, blocked: 0, awaitingUser: 0, running: 0 },
        ops: { opened: 0, closed: 0, recovered: 0, unresolved: 0, mttrSeconds: -1 },
        candidateBuilds: 0,
        deploymentFailures: undefined,
        deploymentIntents: {
          verified: 0,
          failed: 0,
          rolledBack: 0,
          pending: 0,
          total: 0,
          rate: makeRate({ pass: 0, total: 0, rate: null }),
          byState: {},
        },
        trend: [],
        recentEvents: [],
      }),
      history: makeHistory({ samples: [], snapshots: [] }),
      dev: makeDev({
        previous: null,
        startup: {
          state: 'not-run',
          started: makeRatio({ state: 'not-run', value: null, numerator: 0 }),
          waits: makeQuantile({ state: 'not-run', samples: 0 }),
          notStarted: [],
        },
      }),
      delivery: makeDelivery({
        cutoff: '',
        groups: [],
        durations: {
          samples: 0,
          medianMinutes: null,
          p90Minutes: null,
          delivered: [],
          pending: [],
        },
      }),
      failureStages: [],
      dispatch: [],
      scenarioCoverage: [],
    })
    const node = renderPane({ data, checkedAt: AT })

    expect(matchingClass(node, 'flb-rel-kpis')).toHaveLength(1)
    expect(textOf(node)).toContain('reliability.value.none')
    expect(textOf(node)).toContain('reliability.gates.empty')
    expect(textOf(node)).toContain('reliability.coverage.notCollected')
    expect(textOf(node)).toContain('reliability.warnings')
    expect(textOf(node)).toContain('没有采集到数据')
    expect(textOf(node)).toContain('reliability.dev.empty')
    expect(textOf(node)).toContain('reliability.dev.failuresEmpty')
    expect(textOf(node)).toContain('reliability.dev.noBaseline')
    expect(textOf(node)).toContain('reliability.runtime.noSamples')
    expect(textOf(node)).toContain('reliability.runtime.noDeploymentFailures')
    expect(textOf(node)).toContain('reliability.runtime.mttrMissing')
    expect(textOf(node)).toContain('reliability.delivery.noSample')
    expect(textOf(node)).toContain('asOf —')
    expect(textOf(node)).toContain('reliability.history.emptySamples')
    const checks = renderPane({ data, tab: 'tests' })
    expect(textOf(checks)).toContain('reliability.history.emptySnapshots')
    expect(textOf(checks)).not.toContain('reliability.compare.title')
    expect(textOf(node)).toContain('reliability.checkedAt')
  })

  it('renders small samples, sample rows and snapshot history rows', () => {
    const data = makeReport({
      snapshot: makeSnapshot({ tests: makeTests({ failed: null }) }),
      runtime: makeRuntime({
        verification: makeRate({ pass: 0, total: 0, rate: null }),
        firstPassVerification: makeRate({ pass: 2, total: 3, rate: 66.7 }),
        businessReview: makeRate({ pass: 0, total: 0, rate: null }),
        deployment: makeRate({ pass: 0, total: 0, rate: null }),
        failureRounds: {
          total: 5,
          requirements: 0,
          perRequirement: 0,
          byStage: { planning: 'x', formal_test: 2 },
        },
        tasks: { total: 0, delivered: 0, failed: 0, blocked: 0, awaitingUser: 0, running: 0 },
        ops: { opened: 5, closed: 3, recovered: 0, unresolved: 3, mttrSeconds: 45 },
        candidateBuilds: 0,
        deploymentFailures: undefined,
        deploymentIntents: {
          verified: 0,
          failed: 0,
          rolledBack: 0,
          pending: 0,
          total: 0,
          rate: makeRate({ pass: 0, total: 0, rate: null }),
          byState: {},
        },
        trend: [],
        recentEvents: [],
      }),
      history: makeHistory({
        samples: [
          makeSample({
            sampleId: 1,
            commit: '',
            sampledAt: 'not-a-date',
            verification: makeRate({ pass: 0, total: 0, rate: null }),
            firstPassVerification: makeRate({ pass: 0, total: 1, rate: 0 }),
            failureRounds: null,
            ops: null,
          }),
          makeSample({ sampleId: 2 }),
        ],
        sampleLimit: 0,
        snapshotHistoryLimit: 0,
        snapshots: [
          makePoint({
            dirty: true,
            generatedAt: 'not-a-date',
            commit: '',
            tests: { passed: null, total: null, failed: null, skipped: null, durationMs: null },
            coverage: { lines: null, functions: null, branches: null },
            mutation: { score: null },
          }),
          makePoint({ tests: null, coverage: null, mutation: null }),
        ],
      }),
      delivery: makeDelivery({
        cutoff: '',
        groups: [
          makeGroup({ accepted: 0, delivered: 0, rate: 0 }),
          makeGroup({ accepted: 5, delivered: 4, rate: 80 }),
        ],
        durations: {
          samples: 0,
          medianMinutes: null,
          p90Minutes: null,
          delivered: [],
          pending: undefined,
        },
      }),
    })
    const node = renderPane({ data })
    const checks = renderPane({ data, tab: 'tests' })

    expect(textOf(node)).toContain('reliability.smallSample')
    expect(textOf(node)).toContain(
      'reliability.runtime.opsSummary(recovered=0,closed=3,unresolved=3)',
    )
    expect(textOf(node)).toContain('reliability.runtime.noDeploymentFailures')
    expect(textOf(node)).toContain('reliability.delivery.noSample')
    expect(textOf(node)).toContain('not-a-date')
    expect(textOf(checks)).toContain('— *')
    expect(textOf(node)).toContain('0%')
    expect(matchingClass(node, 'flb-rel-table-wrap')).toHaveLength(1)
    const snapshots = elementsOf(checks).find(
      (element) =>
        element.type === 'section' && textOf(element).includes('reliability.history.snapshotsMeta'),
    )
    expect(matchingClass(snapshots, 'flb-rel-table-wrap')).toHaveLength(1)
    expect(textOf(checks)).not.toContain('reliability.compare.needTwo')
  })

  it('uses eight-character commit labels in engineering evidence and keeps the full hover text', () => {
    const data = makeReport({
      history: makeHistory({ snapshots: [makePoint(), makePoint({ commit: 'b'.repeat(40) })] }),
    })
    const view = renderPane({ data })
    const checks = renderPane({ data, tab: 'tests' })
    const nodes = elementsOf(view)
    const measurement = must(
      nodes.find((item) => classNameOf(item).split(' ').includes('flb-rel-measurement')),
      'measurement identity',
    )
    expect(measurement.props['title']).toBe(SHA)
    expect(textOf(measurement)).toContain('commit=abcdef12,')
    const selected = must(
      elementsOf(checks).find((item) => item.type === 'select' && item.props['title'] === SHA),
      'snapshot selector',
    )
    expect(textOf(selected.children[0])).toMatch(/^abcdef12 · /)
    const sample = nodes.find(
      (item) =>
        item.type === 'span' &&
        item.props['title'] === SHA &&
        textOf(item).startsWith('abcdef12 · '),
    )
    expect(sample).toBeDefined()
    const snapshot = elementsOf(checks).find(
      (item) => item.type === 'span' && item.props['title'] === SHA && textOf(item) === 'abcdef12',
    )
    expect(snapshot).toBeDefined()
  })

  it('compares snapshots, selects indices and clamps out-of-range choices', () => {
    const comparisonKey = 'fixture-scope'
    const point = makePoint({ comparisonKey })
    const pointWithoutQuality = makePointWithoutQuality({ comparisonKey })
    const incompatible = makePoint({ comparisonKey, schemaVersion: 2, commit: 'bbbbbbbb' })
    const sameValues = makePoint({ comparisonKey, commit: 'cccccccc', generatedAt: EARLIER })
    const better = makePoint({
      comparisonKey,
      commit: 'dddddddd',
      gates: { pass: 12, fail: 0, skipped: 1, notRun: 0 },
      tests: { passed: 200, total: 205, failed: 5, skipped: 2, durationMs: 4000 },
      coverage: { lines: 96, functions: 98, branches: 90 },
      mutation: { score: 92 },
      architecture: {
        modules: 44,
        layers: 6,
        localEdges: 88,
        crossLayerEdges: 5,
        crossLayerRatio: 0.061,
      },
      gateDurationMs: 2000,
      budgets: { assertionsCurrent: 125, assertionsBaseline: 130, tokensOverLimit: 1 },
    })
    const data = makeReport({
      snapshot: makeSnapshot({ tests: makeTests({ failed: 0 }) }),
      history: makeHistory({
        snapshots: [point, pointWithoutQuality, incompatible, sameValues, better],
      }),
    })

    const compared = renderPane({ data, tab: 'tests' }, [0, 1])
    expect(textOf(compared)).toContain('reliability.compare.title')
    expect(textOf(compared)).toContain('reliability.compare.metric')
    expect(textOf(compared)).toContain('— ·')
    const selects = elementsOf(compared).filter((element) => element.type === 'select')
    expect(selects).toHaveLength(2)
    changeElement(must(selects[0], 'current snapshot select'), '4')
    changeElement(must(selects[1], 'baseline snapshot select'), '2')
    expect(stateWrites[0]).toEqual([4])
    expect(stateWrites[1]).toEqual([2])

    const reversed = renderPane({ data, tab: 'tests' }, [1, 0])
    expect(textOf(reversed)).toContain('reliability.compare.current')
    expect(textOf(reversed)).toContain('—')

    const same = renderPane({ data, tab: 'tests' }, [0, 0])
    expect(textOf(same)).toContain('reliability.compare.sameSnapshot')

    const mismatched = renderPane({ data, tab: 'tests' }, [0, 2])
    expect(textOf(mismatched)).toContain('reliability.compare.incomparableHint')

    const identicalValues = renderPane({ data, tab: 'tests' }, [3, 0])
    expect(textOf(identicalValues)).toContain('0 pp')
    expect(textOf(identicalValues)).toContain('0')

    const improved = renderPane({ data, tab: 'tests' }, [4, 0])
    expect(textOf(improved)).toContain('+2.8 pp')
    const rows = elementsOf(improved)
      .filter((element) => element.type === 'tr')
      .map(textOf)
    expect(rows).toContain('reliability.compare.gates 100% 90% +10 pp')
    expect(rows).toContain('reliability.compare.crossLayerRatio 6.1% 5% +1.1 pp')

    const degraded = renderPane({ data, tab: 'tests' }, [0, 4])
    expect(textOf(degraded)).toContain('-1')
    expect(textOf(degraded)).toContain('-10 pp')

    const clamped = renderPane({ data, tab: 'tests' }, [9, 8])
    expect(textOf(clamped)).toContain('reliability.compare.title')
    expect(textOf(clamped)).not.toContain('reliability.compare.needTwo')

    const single = renderPane({
      tab: 'tests',
      data: makeReport({ history: makeHistory({ snapshots: [makePoint()] }) }),
    })
    expect(textOf(single)).toContain('reliability.compare.needTwo')
  })
})

describe('architecture metrics by commit', () => {
  it('offers collapsed guidance for the active observation', () => {
    for (const [observation, guidance] of [
      ['boundary', 'guideBoundaryChecks'],
      ['propagation', 'guidePropagationBaseline'],
      ['diffusion', 'guideDiffusionTasks'],
      ['capabilities', 'guideCapabilitiesProof'],
    ]) {
      const view = renderPane({ data: makeReport() }, [0, 1, 'overview', '', '', observation])
      const guide = must(
        elementsOf(view).find((item) => classNameOf(item).split(' ').includes('flb-arch-guide')),
        'observation guidance',
      )
      expect(guide.type).toBe('details')
      expect(guide.props['open']).toBeUndefined()
      expect(textOf(guide)).toContain('reliability.architecture.readingGuide')
      expect(textOf(guide)).toContain('reliability.architecture.' + guidance)
    }
  })

  it('compares propagation against a baseline and keeps commit churn separate from task evidence', () => {
    const first = 'a'.repeat(40)
    const second = 'b'.repeat(40)
    const base = {
      committedAt: AT,
      policySha256: 'c'.repeat(64),
      checkerSha256: 'd'.repeat(64),
      measurementSha256: 'e'.repeat(64),
      metrics: { modules: 20, dependencyEdges: 30, crossLayerEdges: 10, crossLayerRatio: 1 / 3 },
      fitnessFunctions: [],
    }
    const history = makeHistory({
      architecture: [
        { ...base, commit: first, observations: { propagationCost: 0.25, reachablePairs: 100 } },
        {
          ...base,
          commit: second,
          parentCommit: first,
          observations: {
            propagationCost: 0.3125,
            reachablePairs: 125,
            changedFiles: 4,
            changedLayers: 2,
          },
        },
      ],
    })
    const render = (group: string) =>
      elementsOf(
        renderPane({ data: makeReport({ history }) }, [0, 1, 'overview', second, '', group]),
      )
    const propagation = render('propagation')
    const choices = propagation.filter(
      ({ props }) => typeof props['data-arch-observation'] === 'string',
    )
    expect(choices.map(({ props }) => props['data-arch-observation'])).toEqual([
      'boundary',
      'propagation',
      'diffusion',
      'capabilities',
    ])
    const row = must(
      propagation.find(({ props }) => props['data-arch-reading'] === 'propagationCost'),
      'propagation comparison',
    )
    expect(textOf(row)).toContain('25.00%')
    expect(textOf(row)).toContain('31.25%')
    expect(textOf(row)).toContain('+6.25 pp')
    expect(
      propagation.some(({ children }) => children.includes('reliability.architecture.deltaNote')),
    ).toBe(true)
    const legend = must(
      propagation.find((item) => classNameOf(item) === 'flb-arch-trend-note'),
      'trend legend',
    )
    expect(textOf(legend)).toContain('reliability.architecture.trendCurrent')
    expect(textOf(legend)).toContain('reliability.architecture.trendBaseline')
    expect(
      propagation.find(({ props }) => props['data-baseline'] === 'true')?.props['data-commit'],
    ).toBe(first)
    const baselinePicker = must(
      propagation.filter(({ type }) => type === 'select')[1],
      'baseline picker',
    )
    changeElement(baselinePicker, first)
    expect(stateWrites.flat()).toContain(first)
    clickElement(must(choices[2], 'diffusion observation'))
    expect(stateWrites.flat()).toContain('diffusion')
    const diffusion = render('diffusion')
    const changes = must(
      diffusion.find(({ props }) => props['data-arch-reading'] === 'changedFiles'),
      'commit file count',
    )
    expect(textOf(changes)).toContain('4')
    expect(
      diffusion.some(({ children }) =>
        children.includes('reliability.architecture.diffusionMissing'),
      ),
    ).toBe(true)
  })

  it('leaves unverified architecture capabilities unknown and opens project evidence', () => {
    const view = renderPane({ data: makeReport() }, [0, 1, 'overview', '', '', 'capabilities'])
    const nodes = elementsOf(view)
    const capabilities = must(
      nodes.find((item) => classNameOf(item) === 'flb-arch-capabilities'),
      'capabilities',
    )
    expect(textOf(capabilities)).toContain('reliability.architecture.capabilitiesMissing')
    expect(matchingClass(capabilities, 'flb-chip')).toHaveLength(4)
    const evidence = must(
      nodes.find((item) => classNameOf(item) === 'flb-rel-evidence'),
      'evidence disclosure',
    )
    const ref = evidence.props['ref']
    if (typeof ref !== 'object' || ref === null || !('current' in ref))
      throw new Error('missing evidence reference')
    const button = must(
      elementsOf(capabilities).find((item) => item.type === 'button'),
      'open evidence button',
    )
    clickElement(button)
    const focus = vi.fn()
    const target = { open: false, scrollIntoView: vi.fn(), querySelector: () => ({ focus }) }
    ref.current = target
    clickElement(button)
    expect(target.open).toBe(true)
    expect(target.scrollIntoView).toHaveBeenCalledOnce()
    expect(focus).toHaveBeenCalledOnce()
  })

  it('selects commits and metrics while separating incompatible readings', () => {
    const a = 'a'.repeat(40)
    const b = 'b'.repeat(40)
    const c = 'c'.repeat(40)
    const point = {
      commit: a,
      committedAt: AT,
      policySha256: '1'.repeat(64),
      checkerSha256: '2'.repeat(64),
      metrics: { modules: 200, dependencyEdges: 900, crossLayerEdges: 450, crossLayerRatio: 0.5 },
      fitnessFunctions: [
        { id: 'dependency-direction', threshold: 0, observed: 1, status: 'violated' },
        { id: 'dependency-cycle', threshold: 0, observed: 0, status: 'passed' },
      ],
    }
    const history = makeHistory({
      architecture: [
        point,
        { ...point, commit: b, checkerSha256: '3'.repeat(64) },
        { ...point, commit: c, checkerSha256: null },
      ],
    })
    const view = renderPane({ data: makeReport({ history }) }, [
      0,
      1,
      'overview',
      a,
      'dependency-direction',
      'boundary',
    ])
    const section = must(
      elementsOf(view).find((item) => classNameOf(item).includes('flb-arch-section')),
      'commit metrics',
    )
    const children = elementsOf(section)
    expect(matchingClass(section, 'flb-arch-segment')).toHaveLength(0)
    expect(textOf(section)).toContain('reliability.status.fail')
    expect(textOf(section)).toContain('reliability.status.pass')
    const [commit, metric] = children.filter((item) => item.type === 'select')
    const select = (control: ElementNode | undefined, value: string) => {
      const handler = must(control, 'picker').props['onChange']
      if (!isElementHandler(handler)) throw new Error('picker has no change handler')
      handler({ currentTarget: { value } })
    }
    select(metric, 'scope-integrity')
    select(commit, b)
    clickElement(
      must(
        children.find((item) => item.type === 'circle' && item.props['data-commit'] === c),
        'chart point',
      ),
    )
    expect(stateWrites.flat()).toEqual(expect.arrayContaining(['scope-integrity', b, c]))
    const ratio = renderPane({ data: makeReport({ history }) }, [
      0,
      1,
      'overview',
      b,
      'crossLayerRatio',
    ])
    const ratioText = textOf(ratio)
    expect(ratioText).toContain('50.00%')
    expect(ratioText).toContain('reliability.architecture.incomparable')
    expect(ratioText).not.toContain('reliability.architecture.deltaNote')
    const missing = renderPane({ data: makeReport({ history }) }, [
      0,
      1,
      'overview',
      b,
      'scope-integrity',
      'boundary',
    ])
    expect(textOf(missing)).toContain('reliability.architecture.emptyMetric')
  })
})

describe('commit identities in architecture metrics', () => {
  it('shows short commit labels with full hover identities and gaps in the metric trend', () => {
    const policy = 'a'.repeat(64)
    const metric = {
      modules: 210,
      dependencyEdges: 900,
      crossLayerEdges: 450,
      crossLayerRatio: 0.5,
    }
    const points = ['a', 'b', 'c', 'd'].map((id, index) => ({
      commit: id.repeat(40),
      committedAt: AT,
      policySha256: policy,
      checkerSha256: 'b'.repeat(64),
      metrics: index === 2 ? null : { ...metric, dependencyEdges: metric.dependencyEdges + index },
      fitnessFunctions: [],
    }))
    const node = renderPane({
      data: makeReport({ history: makeHistory({ architecture: points }) }),
    })
    const chart = must(
      elementsOf(node).find((element) =>
        classNameOf(element).split(' ').includes('flb-arch-chart'),
      ),
      'architecture chart',
    )
    const plotted = elementsOf(chart)
    expect(
      plotted.filter((point) => point.type === 'circle').map((point) => point.props['data-commit']),
    ).toEqual(['a', 'b', 'd'].map((id) => id.repeat(40)))
    expect(matchingClass(chart, 'flb-arch-segment')).toHaveLength(1)
    const selected = 'd'.repeat(40)
    const nodes = elementsOf(node)
    const identity = must(
      nodes.find((item) => item.type === 'code' && item.props['title'] === selected),
      'snapshot identity',
    )
    expect(textOf(identity)).toBe('dddddddd')
    const picker = must(
      nodes.find((item) => item.type === 'select' && item.props['value'] === selected),
      'commit picker',
    )
    expect(picker.props['title']).toBe(selected)
    const option = must(
      nodes.find((item) => item.type === 'option' && item.props['value'] === selected),
      'commit option',
    )
    expect(option.props['title']).toBe(selected)
    expect(textOf(option)).toMatch(/^dddddddd · /)
    const baseline = must(
      nodes.find((item) => item.type === 'select' && item.props['title'] === 'c'.repeat(40)),
      'baseline picker',
    )
    expect(textOf(baseline.children[0])).toContain('commit=cccccccc)')
    const history = must(
      nodes.find((item) => item.type === 'td' && item.props['title'] === selected),
      'commit history',
    )
    expect(textOf(history)).toBe('dddddddd')
    const point = must(
      plotted.find((item) => item.type === 'circle' && item.props['data-commit'] === selected),
      'selected point',
    )
    expect(textOf(point)).toBe(selected + ' 903')
    const tick = must(
      plotted.find((item) => item.type === 'text' && item.children.includes('dddddddd')),
      'commit axis label',
    )
    expect(
      elementsOf(tick).some((item) => item.type === 'title' && textOf(item) === selected),
    ).toBe(true)
  })

  it('shows methods, zero and unknown readings for a selected commit', () => {
    const first = 'a'.repeat(40)
    const second = 'b'.repeat(40)
    const point = {
      committedAt: AT,
      policySha256: 'c'.repeat(64),
      checkerSha256: 'd'.repeat(64),
      measurementSha256: 'e'.repeat(64),
      metrics: null,
      fitnessFunctions: [],
    }
    const history = makeHistory({
      architecture: [
        { ...point, commit: first, observations: { propagationCost: 0.25, maximumCycleSize: 0 } },
        {
          ...point,
          commit: second,
          parentCommit: first,
          measurementSha256: 'f'.repeat(64),
          observations: { propagationCost: 0.5, maximumCycleSize: 3 },
        },
      ],
    })
    const pane = (commit: string) =>
      elementsOf(
        renderPane({ data: makeReport({ history }) }, [
          0,
          1,
          'overview',
          commit,
          'propagationCost',
        ]),
      )
    const row = (view: readonly ElementNode[], key: string) =>
      must(
        view.find(({ props }) => props['data-architecture-metric'] === key),
        key,
      )
    const before = pane(first)
    const after = pane(second)
    expect(textOf(row(before, 'propagationCost'))).toContain('25.00%')
    expect(textOf(row(after, 'propagationCost'))).toContain('50.00%')
    expect(textOf(row(before, 'maximumCycleSize'))).toContain('0')
    expect(textOf(row(after, 'maximumCycleSize'))).toContain('3')
    expect(textOf(row(after, 'scan-coverage'))).toContain(
      'reliability.architecture.catalogStatus.needsData',
    )
    expect(textOf(row(after, 'scan-coverage'))).toContain('Git source inventory')
    const chart = must(
      after.find((item) => classNameOf(item).split(' ').includes('flb-arch-chart')),
      'architecture chart',
    )
    expect(chart.props['aria-label']).toBe('Propagation cost (PC)')
    expect(matchingClass(chart, 'flb-arch-segment')).toHaveLength(0)
    const parent = must(
      after.find((item) => item.type === 'code' && item.props['title'] === first),
      'first parent',
    )
    expect(textOf(parent)).toBe('aaaaaaaa')
  })
})

describe('per-file coverage', () => {
  it('keeps unavailable gaps and omitted failures distinct from measured values', () => {
    const render = (perFile: Overrides) => {
      const snapshot = makeSnapshot({ coverage: makeCoverage({ perFile }) })
      return oneClass(renderPane({ data: makeReport({ snapshot }) }), 'flb-rel-perfile')
    }
    const complete = render({ total: 3, passed: 3, failures: [], omittedFailures: 0 })
    expect(textOf(complete)).toContain('reliability.coverage.perFilePass(passed=3,total=3)')
    expect(matchingClass(complete, 'flb-rel-key')).toHaveLength(0)
    const summary = render({ total: 3, passed: 2, failures: [], omittedFailures: 0 })
    expect(textOf(summary)).toContain('reliability.coverage.perFileLegacy')
    const incomplete = render({
      total: 5,
      passed: 2,
      omittedFailures: 1,
      failures: [
        { path: 'src/no-data.ts', gaps: [{ metric: 'functions', actual: null, target: 95 }] },
        { path: 'src/legacy.ts', gaps: [] },
      ],
    })
    const rows = elementsOf(incomplete)
      .filter((node) => node.type === 'tr')
      .map(textOf)
    expect(rows).toContain('src/no-data.ts reliability.coverage.functions — 95% —')
    expect(rows).toContain('src/legacy.ts reliability.coverage.perFileLegacyGap')
    expect(textOf(incomplete)).toContain('reliability.coverage.perFileOmitted(count=1)')
  })

  it('preserves real counts when some legacy delivery and rate samples omit totals', () => {
    const delivery = makeDelivery({ groups: [makeGroup(), { accepted: null, delivered: null }] })
    const runtime = makeRuntime({ verification: { rate: null, pass: 0 } })
    const node = renderPane({ data: makeReport({ delivery, runtime }) })
    expect(textOf(node)).toContain('75%（3/4）')
    const firstRate = oneClass(node, 'flb-rel-rate')
    expect(textOf(firstRate)).toContain('reliability.runtime.ratesNote')
    expect(propText(firstRate, 'data-tone')).toBe('idle')
  })

  it('shows the pass count and every failing metric gap', () => {
    const node = renderPane({
      data: makeReport({
        snapshot: makeSnapshot({
          coverage: makeCoverage({
            perFile: {
              total: 2,
              passed: 1,
              failures: [
                {
                  path: 'src/bad.ts',
                  gaps: [{ metric: 'branches', actual: 75, target: 85 }],
                },
              ],
              omittedFailures: 0,
            },
          }),
        }),
      }),
    })
    expect(textOf(node)).toContain('reliability.coverage.perFilePass(passed=1,total=2)')
    expect(textOf(node)).toContain('reliability.coverage.perFileFailures(count=1)')
    expect(textOf(node)).toContain('src/bad.ts')
    expect(textOf(node)).toContain('reliability.coverage.branches')
    expect(textOf(node)).toContain('75%')
    expect(textOf(node)).toContain('85%')
  })

  it('says per-file data was not collected for legacy snapshots', () => {
    const node = renderPane({
      data: makeReport({
        snapshot: makeSnapshot({
          coverage: makeCoverage({ perFile: undefined }),
        }),
      }),
    })
    expect(textOf(node)).toContain('reliability.coverage.perFileMissing')
  })
})

describe('metrics test tab', () => {
  it('opens the tests tab and returns to the delivery overview', () => {
    const data = makeReport({
      history: makeHistory({ snapshots: [makePoint(), makePoint({ commit: 'another' })] }),
    })
    let active: 'overview' | 'tests' = 'overview'
    const onTab = (tab: 'overview' | 'tests') => {
      active = tab
    }
    const overview = renderPane({ data, architectureReader: { read: vi.fn() }, onTab })
    expect(textOf(overview)).toContain('Delivery and verification costs')
    expect(textOf(overview)).not.toContain('reliability.history.snapshotsMeta')
    expect(textOf(overview)).not.toContain('reliability.compare.title')
    clickElement(buttonByText(overview, 'reliability.tab.tests'))
    const next = renderPane({ data, tab: active, onTab })
    expect(elementsOf(next).filter((element) => element.type === 'select')).toHaveLength(2)
    expect(textOf(next).match(/reliability\.history\.snapshotsMeta/g)).toHaveLength(1)
    expectContainsAll(textOf(next), ['reliability.compare.gates', 'reliability.compare.modules'])
    expect(propText(buttonByText(next, 'reliability.tab.tests'), 'aria-selected')).toBe('true')
    expect(textOf(next)).toContain('reliability.tests.title')
    clickElement(buttonByText(next, 'reliability.tab.overview'))
    const back = renderPane({ data, tab: active, onTab })
    expect(propText(buttonByText(back, 'reliability.tab.overview'), 'aria-selected')).toBe('true')
    expect(textOf(back)).not.toContain('reliability.tests.title')
  })

  it('shows attempt-based verification metrics only after selecting the tests tab', () => {
    const overview = renderPane({ data: makeReport() })
    expect(textOf(overview)).toContain('reliability.tab.overview')
    expect(textOf(overview)).toContain('reliability.tab.tests')
    expect(textOf(overview)).not.toContain('reliability.tests.title')

    const tests = renderPane({ data: makeReport() }, [0, 1, 'tests'])
    expectContainsAll(textOf(tests), [
      'reliability.tests.title',
      '55.6%',
      'reliability.tests.firstAttempt',
      '50%',
      'reliability.tests.firstCandidate',
      '25%',
      'reliability.tests.repairSuccess',
      '66.7%',
      'reliability.tests.kind.undetermined',
      'reliability.evidence.title',
      'reliability.evidence.requiredScenario',
      'reliability.evidence.acceptance',
      'reliability.evidence.negative',
      'reliability.evidence.identity',
      '80%',
      'reliability.efficiency.title',
      'reliability.efficiency.commandReuseRate',
      'reliability.efficiency.wallClockP50',
      'reliability.version.title',
      'reliability.version.runId',
      '43132824985',
      'reliability.version.lockfileSha256',
      'v26.14.0',
      'reliability.fault.title',
      'reliability.fault.scenarioCoverage',
      'reliability.fault.scenario.claim-crash',
      'reliability.fault.level.isolated-real',
      'reliability.fault.archiveNote',
      'reliability.stability.title',
      'reliability.stability.flakyRate',
      'reliability.stability.repeatConsistency',
      'reliability.sections.summary',
      'reliability.sections.execution',
      'reliability.sections.coverage',
      'reliability.sections.mutation',
      'reliability.sections.delivery',
      'reliability.sections.scope',
      'reliability.sections.uncovered.diffCoverage',
      'reliability.sections.deliveryPassedRuns',
      'reliability.sections.deliveryFirstAttempt',
      'reliability.sections.deliveryOutcome.pass',
      'reliability.sections.deliveryUpgrade.complete',
      'e060304d',
      'reliability.sections.deliveryDerived',
      'reliability.method.title',
      'reliability.method.formula',
      'reliability.method.purpose.diagnosis',
      'requiredScenariosPassed / requiredScenarios',
    ])
    expect(textOf(tests)).not.toContain('reliability.coverage.title')
  })

  it('keeps project-specific scopes and suppresses coverage deltas for snapshots without environment records', () => {
    const history = makeHistory({ snapshots: [makePoint(), makePoint({ commit: 'another' })] })
    const tests = renderPane({ data: makeReport({ history }) }, [0, 1, 'tests'])
    expectContainsAll(textOf(tests), [
      'reliability.testScope.deploymentRecovery.scope',
      'reliability.testScope.candidateFault.scope',
      'reliability.testScope.unreported',
      'reliability.compare.coverageIncomparable',
    ])
    const other = renderPane({ data: makeReport({ project: 'other' }) }, [0, 1, 'tests'])
    expect(textOf(other)).not.toContain('reliability.testScope.candidateFault.scope')
  })

  it('shows test history and hides stale coverage claims about the archive', () => {
    const node = renderPane({ data: makeReport() }, [0, 1, 'tests'])
    expect(textOf(node)).toContain('reliability.history.snapshots')
    expect(textOf(node)).not.toContain('reliability.sections.uncovered.deliveryArchive')
    expect(textOf(node)).not.toContain('reliability.sections.uncovered.faultReal')
  })

  it('compares the four coverage metrics for matching scope and environment', () => {
    const first = makePoint({
      comparisonKey: 'same',
      coverage: { lines: 91, statements: 94, functions: 95, branches: 89 },
    })
    const second = makePoint({
      comparisonKey: 'same',
      commit: 'another',
      coverage: { lines: 90, statements: 92, functions: 95, branches: 89 },
    })
    const history = makeHistory({ snapshots: [first, second] })
    const tests = renderPane({ data: makeReport({ history }) }, [0, 1, 'tests'])
    expectContainsAll(textOf(tests), ['reliability.coverage.statements', '+2 pp'])
  })

  it('exposes the actual container exit and evidence without claiming a delivery', () => {
    const run = 'forgeloop-verify-12345678-1111-2222-3333-111111111111'
    const testMetrics = makeTestMetrics({
      deliveryArchive: null,
      containerRuns: [
        { run, recordedAt: AT, exitCode: 143, sourceSha256: null, evidenceSha256: 'b'.repeat(64) },
      ],
    })
    const node = renderPane({ data: makeReport({ testMetrics }) }, [0, 1, 'tests'])
    expectContainsAll(textOf(node), [
      'reliability.container.exit(code=143)',
      'reports/docker-verification/' + run + '/container.json',
      'reliability.sections.deliveryNotCollected',
    ])
    expect(textOf(node)).not.toContain('reliability.sections.deliveryOutcome.pass')
  })

  it('shows an explicit empty message when there are no attempts', () => {
    const tests = renderPane(
      {
        data: makeReport({
          testMetrics: makeTestMetrics({
            verification: {
              attempts: 0,
              passed: 0,
              blocked: 0,
              passRate: null,
              requirements: 0,
              attemptsPerRequirement: null,
              distinctCandidates: 0,
              repeatedAttempts: 0,
              firstAttempt: { pass: 0, total: 0, rate: null },
              firstCandidateSuccess: { pass: 0, total: 0, rate: null },
              firstCandidateVerification: { pass: 0, total: 0, rate: null },
              firstCandidateReview: { pass: 0, total: 0, rate: null },
              firstCandidateDelivery: { pass: 0, total: 0, rate: null },
              finalDeliverySuccess: { pass: 0, total: 0, rate: null },
              repairSuccess: { pass: 0, total: 0, rate: null },
              failureKinds: [],
            },
          }),
        }),
      },
      [0, 1, 'tests'],
    )
    expect(textOf(tests)).toContain('reliability.tests.noSamples')
    expect(textOf(tests)).toContain('—')
  })
})

describe('runtime sampling and historical selector boundaries', () => {
  it.each([
    { total: null, hasSamples: false, small: false },
    { total: 0, hasSamples: false, small: false },
    { total: 1, hasSamples: true, small: true },
    { total: 4, hasSamples: true, small: true },
    { total: 5, hasSamples: true, small: false },
  ])('warns for positive samples smaller than five (n=$total)', ({ total, hasSamples, small }) => {
    const absent = makeRate({ pass: 0, total: null, rate: null })
    const runtime = makeRuntime({
      verification: absent,
      firstPassVerification: absent,
      businessReview: absent,
      deployment: makeRate({ pass: 0, total, rate: hasSamples ? 0 : null }),
    })
    const text = textOf(renderPane({ data: makeReport({ runtime }) }))
    expect(text.includes('reliability.runtime.noSamples')).toBe(!hasSamples)
    expect(text.includes('reliability.smallSample')).toBe(small)
  })

  it.each([0, 1])('keeps history visible after invalid snapshot input at selector %i', (index) => {
    const data = makeReport({
      history: makeHistory({ snapshots: [makePoint(), makePoint({ commit: 'b'.repeat(40) })] }),
    })
    const pane = renderPane({ data, tab: 'tests' })
    const selects = elementsOf(pane).filter((el) => el.type === 'select')
    expect(textOf(pane)).toContain('reliability.compare.title')
    changeElement(must(selects[index], 'comparison selector'), 'not-a-snapshot')
    const selection = must(stateWrites[index]?.[0], 'changed selection')
    const next = renderPane({ data, tab: 'tests' }, index === 0 ? [selection, 1] : [0, selection])
    expect(textOf(next)).not.toContain('reliability.compare.title')
    expect(textOf(next)).toContain('reliability.history.snapshots')
    expect(textOf(next)).toContain('bbbbbbbb')
  })
})

describe('shared engineering snapshot evidence', () => {
  it.each([
    { current: undefined, baseline: undefined },
    { current: 'test-scope-a', baseline: 'test-scope-b' },
    { current: '', baseline: '' },
  ])(
    'keeps raw coverage visible without a delta for unmatched coverage scope (%#)',
    ({ current, baseline }) => {
      const data = makeReport({
        history: makeHistory({
          snapshots: [
            makePoint({ comparisonKey: current, coverage: { lines: 81 } }),
            makePoint({ commit: 'other', comparisonKey: baseline, coverage: { lines: 91 } }),
          ],
        }),
      })
      const text = textOf(renderPane({ data, tab: 'tests' }))
      expect(text).toContain('reliability.compare.coverageIncomparable')
      expect(text).not.toContain('reliability.compare.lines')
      expect(text).toContain('81%')
      expect(text).toContain('91%')
      expect(text).toContain('reliability.compare.gates')
      expect(text).toContain('reliability.compare.modules')
    },
  )
})
