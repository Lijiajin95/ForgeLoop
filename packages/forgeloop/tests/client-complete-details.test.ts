import { afterEach, describe, it, expect, vi } from 'vitest'
import { ArchitectureDelivery } from '../src/client/parts/architecture-delivery'
import { ArchitectureHistory } from '../src/client/parts/architecture-history'
import { ArchitectureP1Section } from '../src/client/parts/architecture-p1'
import { STAGE_ACTIONS } from '../src/client/parts/part-01'
import { createReader } from '../src/client/parts/part-03'
import {
  ActionButtons,
  BulletList,
  RequirementDetail,
  TaskDetailBody,
} from '../src/client/parts/part-04'
import { initReactRuntime } from '../src/client/parts/runtime'
import { TestMetricsPanel } from '../src/client/parts/test-metrics-panel'
import { makeTestMetrics } from './support/test-metrics-fixture.js'

type Props = Record<string, unknown> & {
  onClick?: (event: { stopPropagation: () => void }) => void
  onToggle?: (event: { currentTarget: { open: boolean } }) => void
}
type Component = (props: Props) => unknown
type Effect = { deps: readonly unknown[]; cleanup: () => void }
const t: Translator = (key) => key

function asText(value: unknown): string {
  if (Array.isArray(value)) return value.map(asText).join(' ')
  return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
}

function mount(render: () => unknown) {
  const nodes: { tag: string; props: Props; text: string }[] = []
  const state = new Map<string, unknown>()
  const effects = new Map<string, Effect>()
  const active = new Set<string>()
  let scope = 'root'
  let hook = 0
  const next = () => scope + ':' + String(hook++)
  initReactRuntime(() => ({
    createElement(tag: string | Component, props: Props | null, ...children: unknown[]) {
      if (typeof tag === 'function') {
        const parent = scope,
          previous = hook
        scope = tag.name
        hook = 0
        const result = tag({ ...props, children })
        scope = parent
        hook = previous
        return result
      }
      const text = asText(children).replace(/\s+/gu, ' ').trim()
      nodes.push({ tag, props: props ?? {}, text })
      return text
    },
    useState(initial: unknown) {
      const key = next()
      if (!state.has(key)) state.set(key, initial)
      return [state.get(key), (value: unknown) => state.set(key, value)]
    },
    useEffect(effect: () => () => void, deps: readonly unknown[]) {
      const key = next()
      active.add(key)
      const previous = effects.get(key)
      if (previous && deps.every((dep, index) => dep === previous.deps[index])) return
      previous?.cleanup()
      effects.set(key, { deps, cleanup: effect() })
    },
  }))
  function refresh() {
    nodes.length = 0
    active.clear()
    hook = 0
    const text = asText(render())
    for (const [key, entry] of effects) {
      if (!active.has(key)) {
        entry.cleanup()
        effects.delete(key)
      }
    }
    return text
  }
  function find(tag: string, label: string) {
    const node = nodes.find((n) => n.tag === tag && n.text.includes(label))
    if (!node) throw new Error('Missing ' + tag + ' ' + label)
    return node.props
  }
  async function advance(ms = 0) {
    await vi.advanceTimersByTimeAsync(ms)
    return refresh()
  }
  return { text: refresh(), nodes, find, refresh, advance }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const task: TaskView = {
  taskId: 'T1',
  reqId: 'R1',
  planVersion: 2,
  state: 'failed',
  goal: '修复提示',
  dependsOn: [],
  files: [],
}

describe('partial task and stage records', () => {
  it.each([
    { kind: 'array', skip: [...STAGE_ACTIONS] },
    { kind: 'set', skip: STAGE_ACTIONS },
  ])('keeps only extra commands for a $kind of already visible stage actions', ({ skip }) => {
    const onAction = vi.fn()
    const view = mount(() =>
      ActionButtons({
        t,
        actions: ['advance', 'stop', 'retry-analysis', 'verify', 'cancel', 'requeue'],
        skip,
        onAction,
      }),
    )
    const labels = view.nodes.filter((item) => item.tag === 'button').map((item) => item.text)
    expect(labels).toEqual(['action.stop', 'action.cancel'])
    const stopPropagation = vi.fn()
    view.find('button', 'action.cancel').onClick?.({ stopPropagation })
    expect(onAction).toHaveBeenCalledExactlyOnceWith('cancel')
    expect(stopPropagation).toHaveBeenCalledOnce()
  })

  it.each([false, 0, ''])('uses the empty marker for a suppressed bullet label (%#)', (empty) => {
    expect(mount(() => BulletList({ items: [], empty })).text).toBe('—')
  })

  it('does not navigate from an old failure to a task absent from the board', () => {
    const onOpenTask = vi.fn(),
      stopPropagation = vi.fn()
    const view = mount(() =>
      RequirementDetail({
        t,
        tasks: [task],
        onOpenTask,
        detail: {
          phase: 'ready',
          error: '',
          data: {
            failureRoundDetails: [
              { roundId: 'r1', stage: 'verification', taskId: 'retired', summary: '旧任务失败' },
              { roundId: 'r2', stage: 'verification', taskId: 'T1', summary: '当前任务失败' },
            ],
          },
        },
      }),
    )
    const links = view.nodes.filter((n) => n.tag === 'button' && n.text === 'detail.openTask')
    expect(links).toHaveLength(2)
    links[0]?.props.onClick?.({ stopPropagation })
    expect(onOpenTask).not.toHaveBeenCalled()
    links[1]?.props.onClick?.({ stopPropagation })
    expect(stopPropagation).toHaveBeenCalledTimes(2)
    expect(onOpenTask).toHaveBeenCalledExactlyOnceWith(task)
  })

  it('shows the remaining repair steps and round stage without a cause or summary', () => {
    const view = mount(() =>
      TaskDetailBody({
        t,
        task,
        onRetry: vi.fn(),
        onOpenRequirement: vi.fn(),
        data: {
          advice: { actions: ['核对候选版本'] },
          failureRounds: [{ roundId: 'r1', taskId: 'T1', stage: 'build' }],
        },
      }),
    )
    const advice = view.nodes.find((n) => n.tag === 'section' && n.text.includes('task.solution'))
    expect(advice?.text).toContain('核对候选版本')
    expect(view.text).toContain('build ·')
    expect(view.text).not.toContain('undefined')
  })
})

describe('mixed-version verification report', () => {
  it('warns about mismatched identities independently of the invalid count and keeps unknown gates neutral', async () => {
    const at = '2026-12-01T08:00:00Z'
    const metrics = makeTestMetrics()
    const commit = 'a'.repeat(40)
    const report = {
      measurement: { source: 'snapshot', asOf: at, commit, branch: 'main' },
      history: { samples: [], snapshots: [] },
      testMetrics: {
        ...metrics,
        evidence: {
          ...metrics.evidence,
          identityMismatches: 1,
          identityMismatchFields: [{ field: 'commit', count: 1 }],
          invalidReports: 0,
        },
      },
      snapshot: {
        availability: 'fresh',
        path: 'quality.json',
        generatedAt: at,
        commit,
        branch: 'main',
        dirty: false,
        behindCommits: 0,
        ageSeconds: 10,
        packageVersion: '0.0.2',
        gates: [
          {
            id: 'future',
            label: 'External checker',
            status: 'pending',
            command: 'review',
            measured: null,
            unit: '',
            threshold: null,
            durationMs: null,
            at,
          },
        ],
        tests: null,
        coverage: null,
        keyCoverage: null,
        mutation: null,
        budgets: null,
        suppressions: 0,
        provenance: null,
        environment: null,
        stability: null,
        error: '',
        warnings: [],
      },
    }
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ ok: true, value: report })))
    const data = await createReader(t, 'session-1').reliability()
    const view = mount(() =>
      TestMetricsPanel({
        project: 'ForgeLoop',
        t,
        metrics: data.testMetrics,
        snapshot: data.snapshot,
        measurement: data.measurement,
      }),
    )
    const identity = view.nodes.find(
      (n) =>
        n.props['className'] === 'flb-rel-kpi' && n.text.includes('reliability.evidence.identity'),
    )
    expect(identity?.text).toContain('1 reliability.evidence.identity')
    expect(identity?.props['data-tone']).toBe('error')
    expect(view.find('span', 'reliability.status.pending')['data-tone']).toBe('idle')
    expect(view.text).toContain('External checker')
  })
})

describe('architecture request cancellation', () => {
  const commit = 'b'.repeat(40)
  it.each(['delivery', 'detail'])(
    'ignores a late %s rejection after a refresh',
    async (endpoint) => {
      vi.useFakeTimers()
      const old = Promise.withResolvers<unknown>()
      const read = vi
        .fn<Reader['read']>()
        .mockReturnValueOnce(old.promise)
        .mockResolvedValueOnce(endpoint === 'delivery' ? { items: [] } : null)
      const reader = { ...createReader(t, undefined), read }
      let revision = 'r1'
      const view = mount(() =>
        endpoint === 'delivery'
          ? ArchitectureDelivery({ t, reader, window: '7d', revision, onOpen: vi.fn() })
          : ArchitectureP1Section({ t, reader, selected: commit, revision }),
      )
      if (endpoint === 'delivery') {
        view
          .find('details', 'Delivery and verification costs')
          .onToggle?.({ currentTarget: { open: true } })
        view.refresh()
      }
      revision = 'r2'
      view.refresh()
      expect(read.mock.calls[0]?.[2]?.aborted).toBe(true)
      const latest = await view.advance()
      expect(latest).toContain(
        endpoint === 'delivery' ? 'Committed / verified records' : 'No complexity or risk data',
      )
      old.reject(new Error('stale failure'))
      expect(await view.advance()).toBe(latest)
      expect(read).toHaveBeenCalledTimes(2)
    },
  )

  it('stops progress polling when evaluation completes with a pending read', async () => {
    vi.useFakeTimers()
    const evaluation = Promise.withResolvers<void>()
    const pending = Promise.withResolvers<unknown>()
    const progress = vi.fn<Reader['read']>().mockReturnValue(pending.promise)
    const reader: Reader = {
      ...createReader(t, undefined),
      read: (endpoint, body, signal) =>
        body?.['action'] === 'progress' ? progress(endpoint, body, signal) : Promise.resolve(null),
    }
    const view = mount(() =>
      ArchitectureHistory({
        t,
        head: commit,
        points: [],
        reader,
        onEvaluate: () => evaluation.promise,
      }),
    )
    view.find('button', 'reliability.architecture.evaluate').onClick?.({ stopPropagation: vi.fn() })
    expect(view.refresh()).toContain('Scanning commit')
    await view.advance(1000)
    expect(progress).toHaveBeenCalledOnce()
    evaluation.resolve()
    expect(await view.advance()).toContain('reliability.architecture.evaluated')
    expect(progress.mock.calls[0]?.[2]?.aborted).toBe(true)
    pending.reject(new Error('old ticket'))
    const text = await view.advance(6000)
    expect(text).not.toContain('old ticket')
    expect(progress).toHaveBeenCalledOnce()
  })
})
