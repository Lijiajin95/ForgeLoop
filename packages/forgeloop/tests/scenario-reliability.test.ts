import { beforeAll, describe, expect, it } from 'vitest'

import { DetailPane, setT } from '../src/client/parts/part-apply-01'
import { ReliabilityPane } from '../src/client/parts/part-apply-03'
import { BoardView } from '../src/client/parts/part-apply-05'
import { RequirementDetail } from '../src/client/parts/part-04'
import { Chip } from '../src/client/parts/shared'

interface ElementNode {
  type: unknown
  props: Record<string, unknown>
  children: unknown[]
}

interface HookSlot {
  value: unknown
  seeded: boolean
}

type Handler = (...args: unknown[]) => unknown

const AT = '2026-12-01T08:00:00Z'
const hookSlots: HookSlot[] = []
let hookCursor = 0
const SLOT_INDEX: Record<string, number> = { feed: 3, selection: 9, tab: 10, overlay: 12 }

function translate(key: string, params?: Readonly<Record<string, string | number>>): string {
  if (!params) return key
  return `${key}(${Object.keys(params)
    .map((name) => `${name}=${String(params[name])}`)
    .join(',')})`
}

function slotAt(index: number): HookSlot {
  const found = hookSlots[index]
  if (found !== undefined) return found
  const created: HookSlot = { value: undefined, seeded: false }
  hookSlots[index] = created
  return created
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

const isFunction = (value: unknown): value is Handler => typeof value === 'function'

function collect(value: unknown, found: ElementNode[]): void {
  if (Array.isArray(value)) value.forEach((child) => collect(child, found))
  else if (isElement(value)) {
    found.push(value)
    value.children.forEach((child) => collect(child, found))
  }
}

function findAll(root: unknown, predicate: (element: ElementNode) => boolean): ElementNode[] {
  const found: ElementNode[] = []
  collect(root, found)
  return found.filter(predicate)
}

function one(root: unknown, predicate: (element: ElementNode) => boolean): ElementNode {
  const found = findAll(root, predicate).at(0)
  if (found === undefined) throw new Error('missing element')
  return found
}

function hasClass(element: ElementNode, name: string): boolean {
  const value = element.props['className']
  return typeof value === 'string' && value.split(' ').includes(name)
}

function textOf(value: unknown): string {
  if (Array.isArray(value))
    return value
      .map((child) => textOf(child))
      .join(' ')
      .trim()
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (!isElement(value)) return ''
  return value.children
    .map((child) => textOf(child))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const fakeReact = {
  createElement(type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) {
    return { type, props: props ?? {}, children }
  },
  useState(initial: unknown): [unknown, (value: unknown) => void] {
    const slot = slotAt(hookCursor)
    hookCursor += 1
    if (!slot.seeded) {
      slot.value = initial
      slot.seeded = true
    }
    return [
      slot.value,
      (next: unknown) => {
        slot.value = next
      },
    ]
  },
  useRef(initial: unknown) {
    hookCursor += 1
    return { current: initial }
  },
  useEffect(effect: () => unknown) {
    void effect
  },
  useMemo(factory: () => unknown) {
    return factory()
  },
  useCallback(callback: unknown) {
    return callback
  },
}

beforeAll(async () => {
  Object.assign(globalThis, {
    window: {
      __ModuleLoader__: {
        load(options: { factory: (require: (name: string) => unknown) => unknown }) {
          options.factory((name) => {
            if (name === 'react') return fakeReact
            throw new Error(`unexpected client require: ${name}`)
          })
        },
      },
    },
  })
  setT(translate)
  await import('../src/client/parts/zzzz-register.ts')
})

function beginMount(seed: Record<string, unknown> = {}): void {
  hookSlots.length = 0
  hookCursor = 0
  for (const name of Object.keys(seed)) {
    const index = SLOT_INDEX[name]
    if (index === undefined) throw new Error(`unknown slot: ${name}`)
    const slot = slotAt(index)
    slot.value = seed[name]
    slot.seeded = true
  }
}

function renderSessionBoard(): unknown {
  const root: unknown = BoardView({ sessionId: 'session-reliability' })
  if (!isElement(root)) throw new Error('missing board element')
  const session = root.type
  if (!isFunction(session)) throw new Error('missing board session')
  return session(root.props)
}

function renderReliability(deploymentFailures: unknown): ElementNode {
  beginMount()
  const rate = { pass: 0, total: 0, rate: null }
  const data = {
    project: 'forgeloop',
    generatedAt: AT,
    revision: 'rev-1',
    measurement: { asOf: AT, commit: 'abcdef1234567890', branch: 'main', source: 'snapshot' },
    window: { key: 'all', from: null, to: AT },
    snapshot: { availability: 'missing', behindCommits: null, dirty: false },
    runtime: {
      verification: rate,
      firstPassVerification: rate,
      businessReview: rate,
      deployment: rate,
      failureRounds: { total: 0, requirements: 0, perRequirement: null, byStage: {} },
      tasks: { total: 0, delivered: 0, failed: 0, blocked: 0, awaitingUser: 0, running: 0 },
      ops: { opened: 0, closed: 0, recovered: 0, unresolved: 0, mttrSeconds: null },
      candidateBuilds: 0,
      deploymentFailures,
      deploymentIntents: { verified: 0, failed: 0, rolledBack: 0, pending: 0 },
      trend: [],
      recentEvents: [],
    },
    history: { samples: [], snapshots: [], sampleLimit: 0, snapshotHistoryLimit: 0 },
    dev: { startup: { state: 'not-run' }, previous: null },
    delivery: { cutoff: AT, groups: [], durations: { samples: 0, pending: [] } },
    failureStages: [],
    dispatch: [],
    scenarioCoverage: [],
    warnings: [],
  }
  const overrides: Record<string, unknown> = { data }
  const node: unknown = ReliabilityPane({
    tab: 'overview',
    t: translate,
    onRetry: () => undefined,
    onOpenRequirement: () => undefined,
    ...overrides,
  })
  if (!isElement(node)) throw new Error('expected reliability pane')
  return node
}

describe('reliability deployment failures', () => {
  it('drops malformed failure entries while rendering valid checks', () => {
    const malformed = [null, 17, 'smoke', [], {}, { checkId: 'smoke' }, { count: 2 }]
    const node = renderReliability([...malformed, { checkId: 'real', count: 3 }])
    const block = one(
      node,
      (element) =>
        hasClass(element, 'flb-rel-block') &&
        textOf(element).includes('reliability.runtime.deploymentFailures'),
    )
    expect(textOf(block)).toContain('real × 3')
    expect(textOf(block)).not.toContain('undefined ×')
    expect(textOf(block)).not.toContain('smoke ×')
    expect(findAll(block, (element) => element.type === Chip)).toHaveLength(1)
  })
})

describe('requirement detail empty warnings', () => {
  it('omits clarification and stage gap blocks when the lists are empty', () => {
    const node = RequirementDetail({
      t: translate,
      detail: {
        phase: 'ready',
        reqId: 'req-1',
        data: {
          versions: [],
          analysis: { goal: '目标', businessPoints: [{ id: 'BP-1' }], clarifications: [] },
          stageGaps: [],
        },
        error: '',
      },
    })
    const text = textOf(node)
    expect(text).toContain('detail.specPoints')
    expect(text).not.toContain('detail.specOpen')
    expect(text).not.toContain('detail.specGaps')
    expect(findAll(node, (element) => hasClass(element, 'flb-block-warn'))).toHaveLength(0)
  })
})

describe('board issue navigation', () => {
  it('opens an issue without a task id with an empty task fallback', () => {
    const issue = {
      issueId: 'clarification:req-1:v1:0',
      reqId: 'req-1',
      kind: 'clarification',
      severity: 'blocking',
      title: '需要澄清',
      detail: '没有关联任务',
      createdAt: AT,
    }
    const board = {
      project: 'ForgeLoop',
      generatedAt: AT,
      requirements: [
        { reqId: 'req-1', status: 'developing', version: 1, title: '看板', planVersion: 3 },
      ],
      tasks: [],
      issues: [issue],
      summary: { requirements: 1, active: 1, tasks: 0, delivered: 0, issues: 1, blocking: 1 },
    }
    beginMount({
      feed: { phase: 'ready', board, error: '' },
      selection: { kind: 'requirement', reqId: 'req-1', taskId: '', issueId: '' },
      tab: 'relations',
      overlay: 'detail',
    })
    const pane = one(renderSessionBoard(), (element) => element.type === DetailPane)
    const openIssue = pane.props['onOpenIssue']
    if (!isFunction(openIssue)) throw new Error('missing handler')
    openIssue(issue)
    hookCursor = 0
    const selected = one(renderSessionBoard(), (element) => element.type === DetailPane)
    expect(selected.props['selection']).toEqual({
      kind: 'issue',
      reqId: 'req-1',
      taskId: '',
      issueId: 'clarification:req-1:v1:0',
      planVersion: 3,
    })
    expect(selected.props['issue']).toEqual(issue)
  })
})
