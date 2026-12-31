import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArchitectureDelivery } from '../src/client/parts/architecture-delivery'
import { commitAlerts } from '../src/client/parts/architecture-alerts'
import {
  ArchitectureHistory,
  architectureEn,
  architectureZh,
} from '../src/client/parts/architecture-history'
import { ArchitectureP1Section } from '../src/client/parts/architecture-p1'
import { createReader } from '../src/client/parts/part-03'
import { initReactRuntime } from '../src/client/parts/runtime'

type Props = Record<string, unknown> & {
  onClick?: () => void
  onChange?: (event: { currentTarget: { value: string } }) => void
  onToggle?: (event: { currentTarget: { open: boolean } }) => void
}
type Component = (props: Props) => unknown
type Element = { tag: string; props: Props; text: string }
type Effect = { deps: unknown[]; cleanup: () => void }

function textOf(value: unknown): string {
  if (Array.isArray(value)) return value.map(textOf).join(' ')
  return typeof value === 'number' || typeof value === 'string' ? String(value) : ''
}

function mount(render: () => unknown) {
  const elements: Element[] = []
  const states = new Map<string, unknown>()
  const effects = new Map<string, Effect>()
  const active = new Set<string>()
  let scope = 'root'
  let index = 0
  const hook = () => scope + ':' + String(index++)
  initReactRuntime(() => ({
    createElement(tag: string | Component, props: Props | null, ...children: unknown[]) {
      if (typeof tag === 'function') {
        const parent = scope
        const parentIndex = index
        index = 0
        scope = tag.name + ':' + String(props?.['key'] ?? '')
        const result = tag({ ...props, children })
        scope = parent
        index = parentIndex
        return result
      }
      const text = textOf(children).replace(/\s+/g, ' ').trim()
      elements.push({ tag, props: props ?? {}, text })
      return text
    },
    useState(initial: unknown) {
      const id = hook()
      if (!states.has(id)) states.set(id, initial)
      return [states.get(id), (next: unknown) => states.set(id, next)]
    },
    useEffect(effect: () => () => void, deps: unknown[]) {
      const id = hook()
      active.add(id)
      const previous = effects.get(id)
      if (previous && deps.every((value, i) => value === previous.deps[i])) return
      previous?.cleanup()
      effects.set(id, { deps, cleanup: effect() })
    },
  }))
  function refresh() {
    index = 0
    active.clear()
    elements.length = 0
    const text = textOf(render())
    for (const [id, effect] of effects) {
      if (!active.has(id)) {
        effect.cleanup()
        effects.delete(id)
      }
    }
    return text
  }
  function find(tag: string, name = '') {
    const element = elements.find((e) => e.tag === tag && e.text.includes(name))
    if (!element) throw new Error('Missing ' + tag + ' ' + name)
    return element
  }
  function attr(name: string, value: unknown) {
    const element = elements.find((e) => e.props[name] === value)
    if (!element) throw new Error('Missing ' + name + '=' + String(value))
    return element
  }
  function click(label: string) {
    const { onClick } = find('button', label).props
    if (!onClick) throw new Error('Missing action ' + label)
    onClick()
    return refresh()
  }
  function change(element: Element, value: string) {
    const { onChange } = element.props
    if (!onChange) throw new Error('Missing change handler')
    onChange({ currentTarget: { value } })
    return refresh()
  }
  function toggle(open: boolean) {
    const { onToggle } = attr('data-architecture-delivery', true).props
    if (!onToggle) throw new Error('Missing delivery toggle')
    onToggle({ currentTarget: { open } })
    return refresh()
  }
  async function advance(ms = 0) {
    await vi.advanceTimersByTimeAsync(ms)
    return refresh()
  }
  return { text: refresh(), elements, attr, find, click, change, toggle, refresh, advance }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

function translate(messages: Record<string, string>): Translator {
  return (key, params) => {
    let value = messages[key] ?? key
    for (const [name, replacement] of Object.entries(params ?? {}))
      value = value.replaceAll('{' + name + '}', String(replacement))
    return value
  }
}

const en = translate(architectureEn)
const zh = translate(architectureZh)
const at = '2026-12-01T12:00:00Z'
const first = 'a'.repeat(40)
const last = 'b'.repeat(40)
const head = 'c'.repeat(40)

function withReader(read: Reader['read']): Reader {
  return { ...createReader(en, undefined), read }
}

const delivery = {
  items: [
    {
      id: 'REQ-5',
      status: 'delivered',
      createdAt: at,
      committed: true,
      candidates: 2,
      candidateRecords: 3,
      attempts: 3,
      blockedAttempts: 1,
      executed: 7,
      reused: 1,
      commandMs: 15750,
      candidateLeadMs: 2200,
      leadMs: 42000,
      buildLeadMs: 48200,
      tasks: [{ plan: 1, task: 'compile', state: 'done', seconds: 8 }],
      verification: [
        {
          id: 'v1',
          candidate: first,
          verdict: 'block',
          failure: 'typecheck',
          commands: { ms: 8340 },
          digest: 'attempt-a',
          at,
        },
        { id: 'v2', candidate: last, verdict: 'pass', failure: '', digest: 'attempt-b', at },
        {
          id: 'v3',
          candidate: last,
          verdict: 'pass',
          commands: { ms: 7410 },
          digest: 'attempt-c',
          at,
        },
      ],
      reviews: [
        { attempt: 'v2', verdict: 'pass', kind: 'business', digest: 'review-a' },
        { attempt: 'other', verdict: 'block', kind: 'unrelated', digest: 'review-b' },
      ],
      commitHistory: [{ candidate: last, commit: head }],
      files: ['src/view.ts', 'tests/view.test.ts'],
    },
    { id: 'REQ-6', status: 'pending', committed: false, verification: [{ id: 'v4' }] },
    [],
    null,
    'corrupt',
  ],
  exclusions: [{ id: 'REQ-4', reason: 'identity incomplete' }],
}

describe('Delivery costs by intake window', () => {
  it.each([en, zh])(
    'shows the precise execution tree and never fills a missing baseline with zero (%#)',
    async (t) => {
      const baselines = [
        {
          planVersion: 2,
          requirementVersion: 1,
          status: 'measured',
          measuredAt: at,
          baselineCommit: first,
          snapshotCommit: head,
          baselineTree: first,
          snapshotTree: last,
          modules: 2,
          edges: 1,
          reachablePairs: 3,
          propagationCost: 0.75,
          taskIds: ['check1'],
          candidateIds: [last],
          commitShas: [head],
          policySha256: head,
          checkerSha256: head,
          measurementSha256: first,
        },
        {
          planVersion: 3,
          requirementVersion: 1,
          status: 'unavailable',
          reason: 'missing-git-tree',
          baselineCommit: last,
          snapshotCommit: head,
          propagationCost: null,
        },
        {
          planVersion: 4,
          requirementVersion: 1,
          status: 'unavailable',
          reason: 'baseline-not-captured',
        },
        {
          planVersion: 5,
          requirementVersion: 1,
          status: 'unavailable',
          reason: 'custom-baseline-reason',
        },
      ]
      const read = vi.fn<Reader['read']>().mockResolvedValue({
        items: [{ id: 'REQ-5', status: 'delivered', createdAt: at, baselines }],
      })
      const withReaderForTest = withReader(read)
      const view = mount(() =>
        ArchitectureDelivery({
          reader: withReaderForTest,
          t,
          window: 'all',
          revision: 'test',
          onOpen: vi.fn(),
        }),
      )
      view.toggle(true)
      const text = await view.advance()
      expect(text).toContain('PC 75.00%')
      expect(text).toContain('check1')
      expect(text).toContain(
        t === zh ? '执行快照与基线源码不同' : 'Execution tree differs from baseline',
      )
      expect(text).toContain(t === zh ? '缺少 Git 源码树' : 'Git tree missing')
      expect(text).toContain(t === zh ? '历史记录未采集基线' : 'No baseline in archive')
      expect(text).toContain('custom-baseline-reason')
      expect(text).not.toContain('PC 0.00%')
      expect(text).not.toContain(first)
      expect(
        view.elements.some(
          (e) => e.tag === 'code' && e.props['title'] === first && e.text === 'aaaaaaaa',
        ),
      ).toBe(true)
    },
  )

  it.each([en, zh])('loads on expansion and links reviews to their own attempt (%#)', async (t) => {
    const read = vi.fn<Reader['read']>().mockResolvedValue(delivery)
    const reader = withReader(read)
    const onOpen = vi.fn()
    const view = mount(() =>
      ArchitectureDelivery({ reader, t, window: '30d', revision: 'r1', onOpen }),
    )
    expect(view.text).toBe(t === zh ? '需求交付与验证成本' : 'Delivery and verification costs')
    expect(read).not.toHaveBeenCalled()
    expect(view.toggle(true)).toContain(t === zh ? '读取中…' : 'Loading…')
    expect(read).toHaveBeenCalledWith(
      'architecture-delivery',
      { window: '30d' },
      expect.any(AbortSignal),
    )
    const text = await view.advance()
    expect(text).toContain(
      t === zh
        ? '已提交 / 可核验需求 1 / 2 · 排除 1'
        : 'Committed / verified records 1 / 2 · Excluded 1',
    )
    expect(text).toContain('REQ-4 · identity incomplete')
    expect(text).toContain('compile · done · 8 s')
    expect(text).toContain('bbbbbbbb → cccccccc')
    expect(text).toContain('src/view.ts tests/view.test.ts')
    expect(
      view.elements
        .filter((e) => e.tag === 'dd')
        .slice(0, 7)
        .map((e) => e.text),
    ).toEqual(['2 / 3', '3 / 1', '7 / 1', '15.8 s', '2.2 s', '42.0 s', '48.2 s'])
    expect(view.find('li', 'attempt-a').text).toContain('aaaaaaaa · block · typecheck · 8.3 s')
    expect(view.find('li', 'attempt-a').text).not.toContain('business')
    expect(view.find('li', 'attempt-b').text).toContain(
      t === zh ? '终审 pass · business' : 'Review pass · business',
    )
    expect(view.find('li', 'v4').text).toContain('— · —')
    expect(text).not.toContain('unrelated')
    view.click(t === zh ? '打开需求' : 'Open requirement')
    expect(onOpen).toHaveBeenCalledWith('REQ-5')
    expect(view.toggle(false)).toBe(view.text)
    expect(read.mock.calls[0]?.[2]?.aborted).toBe(true)
  })

  it('ignores abandoned replies and distinguishes malformed data, read errors and empty windows', async () => {
    const request = Promise.withResolvers<unknown>()
    const read = vi
      .fn<Reader['read']>()
      .mockReturnValueOnce(request.promise)
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('read denied'))
      .mockResolvedValueOnce({})
    const reader = withReader(read)
    let revision = 'r1'
    const view = mount(() =>
      ArchitectureDelivery({ reader, t: en, window: '7d', revision, onOpen: vi.fn() }),
    )
    view.toggle(true)
    revision = 'r2'
    view.refresh()
    expect(read.mock.calls[0]?.[2]?.aborted).toBe(true)
    request.resolve(delivery)
    await view.advance()
    expect(view.attr('role', 'alert').text).toContain('Invalid delivery data')
    revision = 'r3'
    view.refresh()
    await view.advance()
    expect(view.attr('role', 'alert').text).toContain('read denied')
    revision = 'r4'
    view.refresh()
    expect(await view.advance()).toContain('Committed / verified records — · Excluded 0')
    expect(view.elements.some((e) => e.tag === 'button')).toBe(false)
  })
})

type Point = ReliabilityContract.ArchitectureCommitPoint

function point(commit: string, options: Partial<Point> = {}): Point {
  return {
    commit,
    committedAt: at,
    policySha256: 'policy',
    checkerSha256: 'checker',
    metrics: { modules: 4, dependencyEdges: 3, crossLayerEdges: 1, crossLayerRatio: 1 / 3 },
    observations: { propagationCost: 0.25, changedFiles: 3, averageFanOut: 0.75 },
    fitnessFunctions: [
      'dependency-direction',
      'dependency-cycle',
      'forbidden-module',
      'scope-integrity',
    ].map((id) => ({ id, status: 'passed', observed: 0, threshold: 0 })),
    ...options,
  }
}

const evidence: Point['evidence'] = {
  recovery: {
    status: 'pass',
    summary: ['恢复成功', 'Recovered'],
    source: 'replay.json',
    values: [
      { label: ['次数', 'Repeats'], value: '2' },
      { label: ['耗时', 'Elapsed'], value: '14s' },
    ],
  },
  'platform-compatibility': {
    status: 'fail',
    summary: ['原生失败', 'Native failure'],
    source: 'native.log',
  },
  'idempotency-consistency': {
    status: 'partial',
    summary: ['仅模拟', 'Only simulated'],
    source: 'retries.json',
  },
  'library-mapping-review': {
    status: 'partial',
    summary: ['请复核', 'Please review'],
    source: 'mapping.md',
    values: [
      { label: ['建议组件映射', 'Suggested component mapping'], value: 'component = reader' },
      { label: ['源码', 'Source'], value: 'src/reader.ts' },
    ],
  },
}

describe('Architecture history', () => {
  it.each([en, zh])('compares the selected pair and refuses an unrelated reply (%#)', async (t) => {
    const isZh = t === zh
    const label = isZh ? '比较固定集合与所选区间' : 'Compare fixed set and range'
    const reports = vi
      .fn<Reader['read']>()
      .mockResolvedValueOnce({
        base: first,
        target: last,
        common: 4,
        before: 0.25,
        after: 0.5,
        added: 5,
        removed: 1,
        effective: 2,
        selected: 3,
        weighted: 0.125,
      })
      .mockResolvedValueOnce({ base: first, target: last, selected: null })
      .mockResolvedValueOnce({ base: first, target: head })
      .mockResolvedValueOnce(null)
    const reader = withReader((endpoint, body) =>
      endpoint === 'architecture-detail' ? Promise.resolve(null) : reports(endpoint, body),
    )
    const points = [
      point(first),
      point(last, {
        parentCommit: first,
        observations: { propagationCost: 0.5, averageFanOut: 1.375 },
      }),
    ]
    const view = mount(() => ArchitectureHistory({ t, reader, points }))
    expect(view.attr('data-arch-reading', 'propagationCost').text).toContain(
      '25.00% 50.00% +25.00 pp',
    )
    expect(view.click(label)).toContain(isZh ? '比较中…' : 'Comparing…')
    expect(view.find('button', isZh ? '比较中…' : 'Comparing…').props['disabled']).toBe(true)
    expect(reports).toHaveBeenCalledWith('architecture-evaluate', {
      action: 'compare',
      base: first,
      commit: last,
    })
    const text = await view.advance()
    expect(text).toContain(isZh ? '4 个共同模块' : '4 shared modules')
    expect(text).toContain('PC 25.000% → 50.000%')
    expect(text).toContain('+5 / −1')
    expect(text).toContain(
      isZh ? '基线之后的源码变更提交 2/3' : 'Source changes after baseline 2/3',
    )
    expect(text).toContain(isZh ? '加权传播 12.500%' : 'Weighted propagation 12.500%')
    view.click(label)
    expect(await view.advance()).toContain(isZh ? '缺少连续第一父区间' : 'No first-parent interval')
    expect(view.find('span', 'PC — → —').text).not.toContain('12.500%')
    for (let i = 0; i < 2; i++) {
      view.click(label)
      expect(await view.advance()).toContain(isZh ? '比较版本不一致' : 'Commit mismatch')
    }
  })

  it.each([en, zh])(
    'polls only for the active ticket and cancels the evaluating commit (%#)',
    async (t) => {
      const isZh = t === zh
      const pending = Promise.withResolvers<void>()
      const onEvaluate = vi
        .fn<(commit: string, ticket?: string) => Promise<void>>()
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValueOnce(undefined)
      const progress = vi
        .fn<Reader['read']>()
        .mockResolvedValueOnce({ phase: 'history' })
        .mockRejectedValueOnce(new Error('progress failed'))
        .mockResolvedValueOnce({})
      const cancel = vi
        .fn<Reader['read']>()
        .mockRejectedValueOnce(new Error('cancel failed'))
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true)
      const reader = withReader((endpoint, body, signal) => {
        if (body?.['action'] === 'progress') return progress(endpoint, body, signal)
        if (body?.['action'] === 'cancel') return cancel(endpoint, body)
        return Promise.resolve(null)
      })
      const view = mount(() => ArchitectureHistory({ t, points: [], reader, head, onEvaluate }))
      const evaluate = isZh ? '立即评估' : 'Evaluate now'
      const stop = isZh ? '取消评估' : 'Cancel evaluation'
      expect(view.click(evaluate)).toContain(isZh ? '扫描提交' : 'Scanning commit')
      expect(view.attr('aria-busy', true).props['disabled']).toBe(true)
      view.click(isZh ? '正在评估' : 'Evaluating')
      expect(onEvaluate).toHaveBeenCalledTimes(1)
      const ticket = onEvaluate.mock.calls[0]?.[1]
      expect(onEvaluate).toHaveBeenCalledWith(head, expect.any(String))
      expect(await view.advance(1000)).toContain(
        isZh ? '计算历史窗口和风险' : 'Computing history and risks',
      )
      expect(progress).toHaveBeenCalledWith(
        'architecture-evaluate',
        { commit: head, ticket, action: 'progress' },
        expect.any(AbortSignal),
      )
      expect(await view.advance(3000)).toContain('progress failed')
      expect(await view.advance(3000)).toContain(
        isZh ? '计算历史窗口和风险' : 'Computing history and risks',
      )
      view.click(stop)
      expect(cancel).toHaveBeenCalledWith('architecture-evaluate', {
        commit: head,
        ticket,
        action: 'cancel',
      })
      expect(await view.advance()).toContain('cancel failed')
      view.click(stop)
      expect(await view.advance()).not.toContain(isZh ? '正在取消…' : 'Cancelling…')
      view.click(stop)
      expect(await view.advance()).toContain(isZh ? '正在取消…' : 'Cancelling…')
      pending.reject(new Error('cancelled by operator'))
      await view.advance()
      expect(view.attr('role', 'alert').text).toContain('cancelled by operator')
      expect(progress.mock.calls[0]?.[2]?.aborted).toBe(true)
      await view.advance(6000)
      expect(progress).toHaveBeenCalledTimes(3)
      view.click(evaluate)
      expect(await view.advance()).toContain(
        isZh ? 'cccccccc 的架构度量已更新' : 'Architecture metrics updated for cccccccc',
      )
      expect(onEvaluate.mock.calls[1]?.[1]).not.toBe(ticket)
    },
  )

  it.each([en, zh])(
    'takes the evidence shortcut to the right commit and distinguishes partial from failed checks (%#)',
    (t) => {
      const isZh = t === zh
      const onOpenEvidence = vi.fn()
      const points = [point(first, { evidence }), point(last)]
      const view = mount(() => ArchitectureHistory({ t, points, onOpenEvidence }))
      view.click(isZh ? '关键架构能力' : 'Key architecture capabilities')
      expect(view.attr('data-architecture-capability', 'recovery').text).toContain(
        isZh ? '未评估' : 'Not assessed',
      )
      view.click(isZh ? '展开工程与运行证据' : 'Open engineering and runtime evidence')
      expect(onOpenEvidence).toHaveBeenCalledOnce()
      view.click(isZh ? '查看有证据的提交 aaaaaaaa' : 'View evidence for aaaaaaaa')
      expect(view.find('select').props['value']).toBe(first)
      expect(view.attr('data-arch-observation', 'capabilities').text).toContain('3/4')
      expect(view.attr('data-architecture-capability', 'recovery').text).toContain(
        isZh ? '局部场景通过' : 'Scoped check passed',
      )
      expect(view.attr('data-architecture-capability', 'platform-compatibility').text).toContain(
        isZh ? '局部场景失败' : 'Scoped check failed',
      )
      expect(view.attr('data-architecture-capability', 'idempotency-consistency').text).toContain(
        isZh ? '已有部分数据' : 'Partial data',
      )
      expect(view.attr('data-architecture-metric', 'recovery').text).toContain(
        isZh ? '次数 · 2 查看观测明细 耗时 · 14s' : 'Repeats · 2 View observations Elapsed · 14s',
      )
      expect(view.attr('data-architecture-library', true).text).toContain(
        isZh ? '查看可编辑的草案 component = reader' : 'View editable draft component = reader',
      )
      expect(view.attr('data-architecture-library', true).text).toContain('src/reader.ts')
      expect(view.click(isZh ? '架构边界' : 'Architecture boundaries')).toContain(
        isZh ? '契约检查通过' : 'Contract checks passed',
      )
    },
  )

  it('keeps window readings visible across commits and lists only commit-bound evidence in the catalog', () => {
    const points = [point(first, { evidence }), point(last)]
    const scopedReadings: ReliabilityContract.ArchitectureObservationView[] = [
      {
        key: 'recovery',
        scope: 'runtime',
        population: ['事故', 'Incidents'],
        status: 'measured',
        state: 'measured',
        completeness: 'complete',
        sources: ['incidents.json'],
        cohort: '30d',
        commit: null,
        from: null,
        to: at,
        samples: 4,
        exclusions: [],
        values: [
          {
            label: ['恢复率', 'Recovery rate'],
            value: 0.75,
            numerator: 3,
            denominator: 4,
            unit: 'ratio',
          },
        ],
      },
    ]
    const view = mount(() => ArchitectureHistory({ t: en, points, head: last, scopedReadings }))
    const reading = () => view.attr('data-architecture-scope-metric', 'recovery').text
    expect(reading()).toContain('Recovery rate 75.0%')
    expect(view.elements.some((e) => e.props['data-architecture-metric'] === 'recovery')).toBe(
      false,
    )
    view.click('Key architecture capabilities')
    expect(
      view.elements.some(
        (e) => e.tag === 'button' && e.text === 'Open engineering and runtime evidence',
      ),
    ).toBe(false)
    view.click('View evidence for aaaaaaaa')
    expect(view.attr('data-architecture-metric', 'recovery').text).toContain('replay.json')
    expect(reading()).toContain('Recovery rate 75.0%')
    expect(reading()).toContain('incidents.json')
  })

  it('breaks a trend on changed methods and honors a manual baseline until selecting an earlier point', () => {
    const points = [
      point(first, { policySha256: null, metrics: null }),
      point(last, { observations: { propagationCost: 0.375, averageFanOut: 1.375 } }),
      point(head, {
        parentCommit: last,
        fitnessFunctions: [
          { id: 'dependency-cycle', observed: 1, status: 'violated', threshold: 0 },
        ],
      }),
    ]
    const view = mount(() => ArchitectureHistory({ t: en, points }))
    expect(view.attr('data-arch-reading', 'propagationCost').text).toContain(
      '37.50% 25.00% -12.50 pp',
    )
    expect(view.attr('data-arch-observation', 'boundary').props['data-tone']).toBe('error')
    expect(view.elements.filter((e) => e.props['className'] === 'flb-arch-segment')).toHaveLength(1)
    view.change(view.find('select', 'Automatic'), first)
    expect(view.find('p', 'The policy, checker').text).toContain('A change cannot be calculated')
    expect(view.attr('data-arch-reading', 'propagationCost').text).toContain('25.00% 25.00% —')
    view.change(view.find('select', 'Mean fan-out'), 'averageFanOut')
    expect(view.attr('data-commit', last).text).toBe(last + ' 1.38')
    view.attr('data-commit', first).props.onClick?.()
    expect(view.refresh()).toContain('No automatic baseline')
    expect(view.find('select').props['value']).toBe(first)
    expect(view.attr('data-commit', first).props['data-selected']).toBe('true')
    view.change(view.find('select'), head)
    view.click('Architecture boundaries')
    expect(view.find('div', '1 / limit 0').text).toContain('reliability.status.fail')
    view.click('Change spread')
    expect(view.attr('data-arch-reading', 'changedFiles').text).toContain('3')
  })
})

function detail(): ReliabilityContract.ArchitectureP1View {
  const path = 'src/1.ts'
  const fn = {
    path,
    ordinal: 1,
    name: 'rebuildIndex',
    kind: 'function',
    async: false,
    startLine: 8,
    endLine: 10,
    sloc: 3,
    parameterCount: 1,
    cyclomatic: 2,
    cognitive: 1,
    conditionalBranches: 1,
    maxNesting: 1,
    returnPaths: 2,
    tryCatch: 0,
    directCalls: 0,
    stateMutations: 0,
    huge: false,
    highComplexity: false,
    highCognitive: false,
  }
  const files = Array.from({ length: 21 }, (_, i) => ({
    path: 'src/' + String(i) + '.ts',
    layer: i === 0 ? null : 'domain',
    sloc: 10,
    functionCount: 2,
    classCount: 0,
    interfaceCount: 0,
    typeAliasCount: 0,
    publicExports: 1,
    cyclomaticSum: i === 0 ? 2 : 4,
    cyclomaticMedian: null,
    cyclomaticP90: null,
    cyclomaticP95: null,
    cyclomaticMax: 2,
    cognitiveSum: 2,
    cognitiveMedian: null,
    cognitiveP90: null,
    cognitiveP95: null,
    cognitiveMax: 1,
    maxNestingDepth: 1,
    hugeFunctionCount: 0,
    hugeFunctionRatio: 0,
    highComplexityCount: 0,
    highComplexityRatio: 0,
    highCognitiveCount: 0,
    highCognitiveRatio: 0,
    fanIn: null,
    fanOut: null,
    transitiveImpactedFiles: null,
  }))
  const risks = files.map((file, i) => ({
    id: 'risk-' + String(i),
    kind: 'dependency',
    detectionObject: file.path,
    status: i === 0 ? 'reappeared' : 'resolved',
    classification: 'candidate',
    confidence: { min: 0.4, max: 0.8 },
    condition: 'fan out',
    evidence: { cycle: true, refs: [file.path] },
    falsePositiveReasons: [],
    files: [file.path],
    functions: [{ name: 'extract' }, 'parse'],
    commits: [{ sha: first }, { source: 'unknown' }],
    firstSeen: null,
    lastSeen: at,
    sustainedCommitCount: 1,
  }))
  return {
    head: last,
    generatedAt: at,
    algorithmVersion: 'v2',
    algorithms: {},
    layerOrder: ['domain'],
    timingsMs: {},
    counts: {},
    series: [],
    complexity: {},
    decoupling: null,
    riskSummary: null,
    files,
    functions: [fn, { ...fn, ordinal: 0, name: 'readIndex', startLine: 1, endLine: 3 }],
    risks,
    riskTotal: 24,
    windows: ['last-7-days', 'last-30-days'].map((key) => ({
      key,
      label: key,
      status: 'measured',
      selectedCommitCount: 3,
      effectiveProductionCommitCount: 1,
      modifiedProductionFileCount: 1,
      totalEffectiveChangeCount: 1,
      missingReasons: [],
      changeBreakdown: null,
      intersections: null,
      topFiles: [],
      coChanges: [],
    })),
    propagation: null,
    propagationByWindow: {
      'last-7-days': {
        windowKey: 'last-7-days',
        status: 'measured',
        effectiveProductionCommitCount: 1,
        weightSum: 1,
        normalizedWeightSum: 1,
        totalExposure: 5,
        weightedAverageImpact: 5,
        normalizedWeightedPropagationCost: 0.125,
        normalizedDependentExposure: 0.375,
        topDependents: [
          { path: 'src/core.ts', modificationFrequency: 3, dependentCount: 15, exposure: 45 },
        ],
        graph: { complete: true, snapshotCommit: last },
        missingReasons: [],
        topExposure: [],
        topHighFrequencyHighImpact: [],
      },
    },
    semantic: {
      counts: { formal: 0, candidates: 1 },
      formalSummary: {},
      exploratorySummary: null,
      taskImpactSummary: null,
      gaps: {
        requirementsWithoutImplementationReference: 1,
        rulesWithoutTestCoverage: 0,
        rulesWithoutImplementation: 0,
        staleMappingIds: 0,
        unconfirmedMappingIds: 1,
        unmappedProductionFiles: 1,
      },
      diagnostics: [],
      candidates: [
        {
          from: { id: 'REQ-7' },
          to: { path },
          evidence: ['git-history:citation:' + first, 'mapping.md', null],
        },
      ],
    },
  }
}

describe('Selected architecture snapshot', () => {
  it.each([en, zh])(
    'keeps pending, absent, mismatched and unreadable snapshots separate (%#)',
    async (t) => {
      const isZh = t === zh
      const old = Promise.withResolvers<unknown>()
      const read = vi
        .fn<Reader['read']>()
        .mockReturnValueOnce(old.promise)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ head: last, files: [] })
        .mockResolvedValueOnce(detail())
        .mockRejectedValueOnce(new Error('storage unavailable'))
        .mockResolvedValueOnce(detail())
      const reader = withReader(read)
      let selected = first
      let revision = '1'
      const view = mount(() => ArchitectureP1Section({ t, selected, reader, revision }))
      expect(view.text).toBe(isZh ? '正在读取所选提交…' : 'Loading commit…')
      expect(read).toHaveBeenCalledWith(
        'architecture-detail',
        { commit: first },
        expect.any(AbortSignal),
      )
      selected = last
      view.refresh()
      expect(read.mock.calls[0]?.[2]?.aborted).toBe(true)
      old.resolve({ ...detail(), head: first })
      expect(await view.advance()).toContain(
        isZh ? '该提交缺少复杂度与风险数据' : 'No complexity or risk data',
      )
      revision = '2'
      view.refresh()
      expect(await view.advance()).toBe('Invalid snapshot')
      selected = head
      view.refresh()
      expect(await view.advance()).toBe('Invalid snapshot')
      revision = '3'
      view.refresh()
      expect(await view.advance()).toContain('storage unavailable')
      selected = last
      view.refresh()
      await view.advance()
      const citations = view.attr('data-p1-citations', true)
      expect(citations.text).toContain(
        isZh ? '待复核的需求与文件关系' : 'Review requirement and file candidates',
      )
      expect(citations.text).toContain('REQ-7 · src/1.ts aaaaaaaa mapping.md')
      expect(view.find('code', 'aaaaaaaa').props['title']).toBe(first)
      expect(view.attr('data-p1-propagation', 'true').text).toContain('0.3750')
      expect(view.attr('data-p1-dependent', 'src/core.ts').text).toContain('15')
      expect(view.attr('data-p1-propagation', 'true').text).toContain('0.1250')
      view.change(view.attr('data-p1-window', 'true'), 'last-30-days')
      expect(view.attr('data-p1-propagation', 'true').text).not.toContain('0.1250')
    },
  )

  it.each([en, zh])(
    'pages by complexity and resets file and risk filters independently (%#)',
    (t) => {
      const snapshot = detail()
      const view = mount(() => ArchitectureP1Section({ t, view: snapshot, selected: last }))
      const previous = t === zh ? '上一页' : 'Previous'
      const next = t === zh ? '下一页' : 'Next'
      const rows = (key: string) =>
        view.elements.flatMap((e) => (e.props[key] === undefined ? [] : [e.props[key]]))
      expect(rows('data-p1-file')).toHaveLength(20)
      expect(rows('data-p1-function')).toEqual(['readIndex', 'rebuildIndex'])
      expect(view.find('button', previous).props['disabled']).toBe(true)
      view.click(next)
      expect(rows('data-p1-file')).toEqual(['src/0.ts'])
      expect(view.find('button', next).props['disabled']).toBe(true)
      view.click(previous)
      expect(rows('data-p1-file')).toHaveLength(20)
      view.click(next)
      view.change(view.find('input'), ' ReBUILDindex ')
      expect(rows('data-p1-file')).toEqual(['src/1.ts'])
      expect(rows('data-p1-risk')).toHaveLength(20)
      view.click(next)
      expect(rows('data-p1-risk')).toEqual(['risk-20'])
      view.change(view.attr('value', ''), 'REAPPEARED')
      expect(rows('data-p1-risk')).toEqual(['risk-0'])
      expect(view.attr('data-p1-risk', 'risk-0').text).toContain('extract parse')
      expect(rows('data-p1-file')).toEqual(['src/1.ts'])
      view.change(view.find('input'), 'not-a-file')
      expect(rows('data-p1-file')).toHaveLength(0)
      view.change(view.attr('value', 'REAPPEARED'), 'not-a-risk')
      expect(rows('data-p1-risk')).toHaveLength(0)
      view.change(view.find('input'), '')
      expect(rows('data-p1-file')).toHaveLength(20)
    },
  )

  it('never substitutes cached complexity data for a different selected commit', () => {
    const snapshot = detail()
    expect(ArchitectureP1Section({ t: en, view: snapshot, selected: first })).toBeNull()
  })
})

describe('Mainline measurement progress', () => {
  const snapshot = { head, total: 90, complete: 73, updatedAt: at }
  it.each([zh, en])('keeps mainline progress independent of the selected commit (%#)', (t) => {
    const isZh = t === zh
    let architectureSync: ReliabilityContract.ArchitectureSyncView | undefined
    const points = [point(first), point(last)]
    const view = mount(() => ArchitectureHistory({ t, points, architectureSync }))
    expect(view.elements.some((row) => row.props['data-architecture-sync'] !== undefined)).toBe(
      false,
    )
    view.change(view.find('select'), first)
    architectureSync = {
      ...snapshot,
      state: 'history',
      elapsedMs: 12500,
      cacheHits: 3,
      cacheTotal: 4,
      lastSuccessAt: at,
    }
    view.refresh()
    const row = view.attr('data-architecture-sync', 'history')
    expect(row.props['role']).toBe('status')
    expect(row.text).toContain(isZh ? '主线 cccccccc' : 'Mainline cccccccc')
    expect(row.text).not.toContain(head)
    expect(view.find('code', 'cccccccc').props['title']).toBe(head)
    expect(row.text).toContain(isZh ? '计算历史窗口' : 'Computing history')
    expect(row.text).toContain(isZh ? '最近 90 次提交' : 'Last 90 commits')
    expect(row.text).toContain(isZh ? '完整 73/90' : 'Complete 73/90')
    expect(row.text).toContain(isZh ? '待补 17' : 'Pending 17')
    expect(row.text).toContain(isZh ? '耗时 12.5 秒' : 'Elapsed 12.5 s')
    expect(row.text).toContain(isZh ? '快照缓存命中 3/4' : 'Snapshot cache hits 3/4')
    expect(row.text).toContain('75%')
    expect(row.text).toContain(isZh ? '上次成功' : 'Last success')
    expect(view.find('select').props['value']).toBe(first)
    expect(vi.getTimerCount()).toBe(0)
  })
  it.each([zh, en])(
    'shows retries before any commit is measured and clears errors on recovery (%#)',
    (t) => {
      const isZh = t === zh
      const nextAt = '2026-12-01T12:02:00Z'
      let architectureSync: ReliabilityContract.ArchitectureSyncView = {
        ...snapshot,
        state: 'failed',
        complete: 0,
        cacheHits: 0,
        cacheTotal: 0,
        error: 'storage busy ' + head,
        nextAt,
        startedAt: '2026-12-01T11:58:57Z',
      }
      const view = mount(() => ArchitectureHistory({ t, points: [], architectureSync }))
      const failure = view.attr('data-architecture-sync', 'failed').text
      expect(failure).toContain(isZh ? '采集失败' : 'Collection failed')
      expect(failure).toContain(isZh ? '下次重试' : 'Next retry')
      expect(failure).toContain(new Date(nextAt).toLocaleString())
      expect(failure).toContain('storage busy cccccccc')
      expect(failure).not.toContain(head)
      expect(failure).toContain(isZh ? '1 分 3 秒' : '1 min 3 s')
      expect(failure).not.toContain('%')
      for (const state of ['queued', 'scan', 'publish', 'ready'] as const) {
        architectureSync = { ...snapshot, state, complete: state === 'ready' ? 90 : 73 }
        view.refresh()
        const row = view.attr('data-architecture-sync', state)
        expect(row.text).not.toContain('storage busy')
        expect(row.text).not.toMatch(/undefined|NaN/)
      }
      expect(view.attr('data-architecture-sync', 'ready').text).toContain(
        isZh ? '待补 0' : 'Pending 0',
      )
    },
  )

  it('does not present missing cache counters or invalid elapsed times as measured values', () => {
    let architectureSync: ReliabilityContract.ArchitectureSyncView = {
      ...snapshot,
      total: 1,
      complete: 0,
      state: 'scan',
      cacheHits: 0,
      elapsedMs: -1,
    }
    const view = mount(() => ArchitectureHistory({ t: en, points: [], architectureSync }))
    const text = view.attr('data-architecture-sync', 'scan').text
    expect(text).toContain('Last commit')
    expect(text).not.toMatch(/Elapsed|Snapshot cache/)
    for (const cacheHits of [-1, 2, 0]) {
      architectureSync = { ...architectureSync, cacheHits, cacheTotal: 1 }
      view.refresh()
      expect(
        view.attr('data-architecture-sync', 'scan').text.includes('Snapshot cache hits 0/1 (0%)'),
      ).toBe(cacheHits === 0)
    }
  })
})

describe('Risk deltas for the selected commit', () => {
  const alerts: ReliabilityContract.ArchitectureAlerts = {
    comparable: true,
    added: 1,
    worsened: 1,
    reappeared: 1,
    resolved: 2,
    incomparable: 4,
    items: [
      {
        id: 'a',
        kind: 'god-module',
        object: 'src/service.ts',
        state: 'worsening',
        changes: [
          { key: 'sloc', before: 800, after: 900 },
          { key: 'calls', before: 0, after: 2 },
          { key: 'depth', before: 4, after: 3 },
        ],
      },
      { id: 'b', kind: 'dependency', object: 'src/cache.ts', state: 'new', changes: [] },
      { id: 'c', kind: 'god-function', object: 'src/c.ts#run', state: 'reappeared', changes: [] },
    ],
  }
  it.each([zh, en])(
    'compares only with the first parent and shows signed relative changes (%#)',
    (t) => {
      const cn = t === zh
      const view = mount(() =>
        ArchitectureP1Section({ t, view: { ...detail(), riskAlerts: alerts } }),
      )
      const panel = view.attr('data-architecture-alerts', 'delta').text
      expect(panel).toContain(cn ? '本次提交风险变化' : 'Risk changes in this commit')
      expect(panel).toContain(cn ? '第一父提交' : 'first parent')
      expect(panel).toContain(
        cn
          ? '新增 1 · 加剧 1 · 复发 1 · 退出 2 · 不可比 4'
          : 'New 1 · Worsened 1 · Reappeared 1 · Exited 2 · Incomparable 4',
      )
      expect(panel).toContain('bbbbbbbb')
      expect(panel).not.toContain(last)
      const item = view.attr('data-architecture-alert', 'a').text
      expect(item).toContain('src/service.ts')
      expect(item).toContain('800 → 900')
      expect(item).toContain('+12.5%')
      expect(item).toContain('−25%')
      expect(item).toContain(cn ? '基数为 0' : 'zero baseline')
      expect(item).not.toMatch(/NaN|Infinity/)
      expect(view.attr('data-architecture-alert', 'b').text).toContain('src/cache.ts')
      expect(view.attr('data-architecture-alert', 'c').text).toContain('src/c.ts#run')
    },
  )
  it.each([en, zh])(
    'separates a missing first parent from a measured zero and a legacy response (%#)',
    (t) => {
      const cn = t === zh
      let view = detail()
      const ui = mount(() => ArchitectureP1Section({ t, view }))
      expect(ui.elements.some(({ props }) => props['data-architecture-alerts'] !== undefined)).toBe(
        false,
      )
      view = {
        ...view,
        riskAlerts: { ...alerts, comparable: false },
        riskSummary: { summary: { new: 9, reappeared: 5, newlyResolved: 1 } },
      }
      ui.refresh()
      const gap = ui.attr('data-architecture-alerts', 'unavailable').text
      expect(gap).toContain(cn ? '缺少可比的第一父提交' : 'No comparable first parent')
      expect(gap).not.toMatch(/src\/service|New 1|新增 1/)
      expect(ui.attr('data-p1-lifecycle-count', 'new').text).toContain('—')
      view = {
        ...view,
        riskAlerts: {
          comparable: true,
          added: 0,
          worsened: 0,
          reappeared: 0,
          resolved: 0,
          incomparable: 0,
          items: [],
        },
      }
      ui.refresh()
      expect(ui.attr('data-architecture-alerts', 'delta').text).toContain(cn ? '新增 0' : 'New 0')
      expect(ui.attr('data-p1-lifecycle-count', 'new').text).toContain('0')
    },
  )
})

describe('Architecture label edge cases', () => {
  it('labels tiny changes and omits a missing commit identity', () => {
    const alerts: ReliabilityContract.ArchitectureAlerts = {
      comparable: true,
      added: 0,
      worsened: 1,
      reappeared: 0,
      resolved: 0,
      incomparable: 0,
      items: [
        {
          id: 'tiny',
          kind: 'god-module',
          object: 'src/a.ts',
          state: 'worsening',
          changes: [{ key: 'sloc', before: 1000, after: 1000.01 }],
        },
      ],
    }
    const view = mount(() => commitAlerts(alerts, null, false))
    expect(view.text).toContain('+<0.01%')
    const code = view.find('code', '')
    expect(code.props['title']).toBeUndefined()
  })

  it.each([en, zh])('labels present/incomparable risks and scoped summaries (%#)', (t) => {
    const isZh = t === zh
    const base = detail()
    const firstRisk = base.risks[0]
    const secondRisk = base.risks[1]
    if (firstRisk === undefined || secondRisk === undefined) throw new Error('missing risks')
    const view = mount(() =>
      ArchitectureP1Section({
        t,
        selected: last,
        view: {
          ...base,
          riskSummary: {
            evidenceVersion: 'typescript-guards-and-declared-relationships-v1',
            summary: { active: 2, persisting: 1, unobserved: 1 },
            statuses: { observed: 1, incomparable: 1 },
            assessments: [{ kind: 'god-module', evaluated: false, reason: '' }],
          },
          risks: [
            { ...firstRisk, id: 'risk-observed', status: 'observed' },
            { ...secondRisk, id: 'risk-incomparable', status: 'incomparable' },
          ],
        },
      }),
    )
    const lifecycle = view.attr('data-p1-risk-lifecycle', 'true').text
    expect(lifecycle).toContain(
      isZh ? '静态分支按命名函数内的具体异常类型' : 'Static checks count specific error handling',
    )
    expect(lifecycle).toContain(isZh ? '起点已见 × 1' : 'Present at start × 1')
    expect(lifecycle).toContain(isZh ? '不可比 × 1' : 'Incomparable × 1')
    expect(view.attr('data-p1-risk', 'risk-observed').text).toContain(
      isZh ? '起点已见' : 'Present at start',
    )
    expect(view.attr('data-p1-risk', 'risk-incomparable').text).toContain(
      isZh ? '不可比' : 'Incomparable',
    )
  })

  it('hides semantic review controls when a legacy view has no candidate list', async () => {
    const snapshot = detail()
    const semantic = snapshot.semantic
    if (semantic === null) throw new Error('missing semantic view')
    const read = vi.fn<Reader['read']>().mockResolvedValue({
      ...snapshot,
      semantic: { ...semantic, candidates: undefined },
    })
    const reader = withReader(read)
    const view = mount(() =>
      ArchitectureP1Section({
        t: en,
        selected: last,
        reader,
        revision: '1',
      }),
    )
    await view.advance()
    expect(view.attr('data-p1-semantic', 'true').text).toContain('Formal responsibility readings')
    expect(
      view.elements.some((element) => element.props['data-semantic-review'] !== undefined),
    ).toBe(false)
  })
})

describe('Verification costs and event counts', () => {
  const governance = {
    requirements: 4,
    delivered: 3,
    measured: 4,
    attempts: 7,
    blocked: 2,
    reviewBlocks: 1,
    executed: 12,
    reused: 5,
    commandMs: 10300,
    repeatMs: 2300,
    medianLeadMs: 80000,
    p90LeadMs: 155000,
    leadSamples: 2,
  }
  const events = {
    tasks: 7,
    candidates: 8,
    verifications: 9,
    reviews: 4,
    builds: 2,
    deployments: 1,
    commits: 3,
  }
  async function display(t: Translator, data: unknown) {
    const reader = withReader(vi.fn<Reader['read']>().mockResolvedValue(data))
    const view = mount(() =>
      ArchitectureDelivery({ reader, t, window: '30d', revision: 'rev', onOpen: vi.fn() }),
    )
    view.toggle(true)
    await view.advance()
    return view
  }
  it.each([zh, en])(
    'reports costs by intake and counts by event time separately (%#)',
    async (t) => {
      const cn = t === zh
      const view = await display(t, { ...delivery, governance, events })
      const costs = view.attr('data-architecture-governance', true).text
      expect(costs).toContain(cn ? '有候选的需求 4' : 'Requirements with candidates 4')
      expect(costs).toContain(cn ? '已提交 3' : 'Committed 3')
      expect(costs).toContain(cn ? '复验命令耗时 2.3 s' : 'Repeat command time 2.3 s')
      expect(costs).toContain(
        cn ? '不能据此归因于架构问题' : 'does not establish an architectural cause',
      )
      expect(costs).toContain('80.0 s')
      expect(costs).toContain('155.0 s')
      expect(costs).toContain(cn ? '耗时样本 2' : 'Lead time samples 2')
      const activity = view.attr('data-architecture-events', true).text
      expect(activity).toContain(cn ? '按事件发生时间' : 'by event time')
      expect(activity).toContain(cn ? '验证 9' : 'Verifications 9')
      expect(activity).toContain(cn ? '部署 1' : 'Deployments 1')
    },
  )
  it('keeps unknown costs and empty cohorts separate from measured zero', async () => {
    const view = await display(en, {
      governance: {
        ...governance,
        measured: 3,
        repeatMs: null,
        commandMs: null,
        executed: null,
        reused: null,
        medianLeadMs: 0,
      },
    })
    const costs = view.attr('data-architecture-governance', true).text
    expect(costs).toContain('Repeat command time —')
    expect(costs).toContain('Median lead time 0.0 s')
    expect(costs).toContain('Measured 3/4')
    expect(view.elements.some((e) => e.props['data-architecture-events'] !== undefined)).toBe(false)
    const empty = await display(zh, { governance: { ...governance, requirements: 0 }, events })
    expect(empty.attr('data-architecture-governance', true).text).toContain('没有产生候选的需求')
    expect(empty.attr('data-architecture-governance', true).text).not.toContain('2.3 s')
    const emptyEn = await display(en, {
      governance: { ...governance, requirements: 0 },
      events,
    })
    expect(emptyEn.attr('data-architecture-governance', true).text).toContain(
      'No requirements received in this window produced candidates',
    )
    expect(empty.attr('data-architecture-events', true).text).toContain('验证 9')
  })
})

describe('Risk history drill-down', () => {
  it.each([zh, en])(
    'searches actual objects and intersects event filters without changing the commit delta (%#)',
    (t) => {
      const cn = t === zh
      const active = {
        id: 'tag-01',
        kind: 'god-module',
        object: 'src/Model.ts#parse',
        state: 'worsening',
        first,
        last,
        leftTruncated: true,
        rightTruncated: true,
        activeCommits: 2,
        recurrences: 1,
      }
      const missing = {
        id: 'tag-02',
        kind: 'fan-out',
        object: 'src/network.ts',
        state: 'future-state',
        first: null,
        last: null,
        leftTruncated: false,
        rightTruncated: false,
        activeCommits: 0,
        recurrences: 0,
      }
      const changed = {
        id: active.id,
        kind: active.kind,
        object: active.object,
        state: 'worsening',
        changes: [{ key: 'sloc', before: 100, after: 250 }],
      }
      const riskHistory: ReliabilityContract.ArchitectureRiskHistory = {
        counts: { worsening: 1, observed: 1, 'future-state': 1 },
        latest: { new: 0, resolved: 0, reappeared: 0 },
        instances: [active, missing],
        events: [
          { ...changed, commit: first, state: 'observed', changes: [] },
          { ...changed, commit: last, reason: 'custom-risk-reason' },
          { ...changed, commit: head, state: 'future-state', changes: [] },
        ],
      }
      const riskAlerts = {
        comparable: true,
        added: 0,
        worsened: 1,
        reappeared: 0,
        resolved: 0,
        incomparable: 0,
        items: [{ ...changed, state: 'worsening' as const }],
      }
      const view = mount(() =>
        ArchitectureP1Section({ t, view: { ...detail(), riskHistory, riskAlerts } }),
      )
      const panel = () => view.attr('data-p1-risk-history', 'true').text
      expect(panel()).toContain(cn ? '风险历程 2 / 2' : 'Risk timelines 2 / 2')
      expect(panel()).toContain('future-state 1')
      expect(view.attr('data-risk-history-id', missing.id).text).toContain(
        cn ? '窗口内首次观测 —' : 'First observed —',
      )
      const firstRow = view.attr('data-risk-history-id', active.id).text
      expect(firstRow).toContain(cn ? '起点或中断前历史未知' : 'earlier history unknown')
      expect(firstRow).toContain(cn ? '截至所选版本仍活跃' : 'still active at cutoff')
      expect(firstRow).toContain(cn ? '复发 1' : 'Recurrences 1')
      expect(firstRow).toContain('sloc 100 → 250')
      expect(firstRow).toContain('cccccccc · future-state')
      expect(firstRow).toContain('custom-risk-reason')
      expect(firstRow).not.toContain(first)
      const search = () =>
        view.attr('aria-label', cn ? '按风险、文件或函数搜索' : 'Search risks, files or functions')
      const filter = () => view.attr('aria-label', cn ? '所有事件' : 'All events')
      view.change(search(), '  model.TS#PARSE ')
      expect(panel()).toContain('1 / 2')
      expect(panel()).not.toContain('network.ts')
      view.change(search(), 'fan-OUT')
      expect(panel()).toContain('network.ts')
      view.change(filter(), 'worsening')
      expect(panel()).toContain('0 / 2')
      view.change(search(), '')
      expect(panel()).toContain('1 / 2')
      view.change(filter(), 'observed')
      expect(panel()).toContain('1 / 2')
      view.change(search(), 'tag-01')
      expect(panel()).toContain('src/Model.ts#parse')
      view.change(filter(), '')
      view.change(search(), '')
      expect(panel()).toContain('2 / 2')
      expect(view.attr('data-architecture-alerts', 'delta').text).toContain(
        cn ? '加剧 1' : 'Worsened 1',
      )
    },
  )
})

it.each([zh, en])(
  'shows measured semantic scope, zero matches, and missing evidence separately (%#)',
  (t) => {
    const cn = t === zh
    const render = (semanticScope: unknown) =>
      mount(() =>
        ArchitectureP1Section({
          t,
          view: {
            ...detail(),
            riskSummary: {
              evidenceVersion: 'typescript-guards-and-declared-relationships-v2',
              summary: { active: 1 },
              assessments: [],
              semanticScope,
            },
          },
        }),
      ).text
    const populated = render({
      rules: [{ id: 'delivery.rule', files: ['engine/check.ts', 'web/check.ts'], conditions: 6 }],
      capabilities: [
        {
          id: 'delivery',
          components: ['domain', 'runtime', 'records'],
          files: ['a.ts', 'b.ts', 'c.ts'],
        },
      ],
      duplicateMatches: 0,
      spreadMatches: 1,
      componentThreshold: 3,
    })
    for (const label of [
      'delivery.rule',
      'engine/check.ts',
      'web/check.ts',
      'domain',
      'runtime',
      'records',
      'c.ts',
      ...(cn
        ? ['重复条件组 0', '核对条件 6', '职责扩散候选 1', '组件阈值 3']
        : [
            'Duplicate condition groups 0',
            'Conditions checked 6',
            'Spread candidates 1',
            'Component threshold 3',
          ]),
    ])
      expect(populated).toContain(label)
    const missing = render({
      rules: [],
      capabilities: [],
      duplicateMatches: null,
      spreadMatches: null,
      componentThreshold: 3,
    })
    expect(missing).toContain(cn ? '缺少可比较的规则实现' : 'No comparable rule implementations')
    expect(missing).toContain(cn ? '缺少完整的能力与组件映射' : 'No complete capability mappings')
    expect(missing).not.toContain(cn ? '重复条件组 0' : 'Duplicate condition groups 0')
    expect(render(null)).not.toContain(cn ? '业务语义覆盖' : 'Business semantic coverage')
  },
)

it('does not treat invalid semantic counts or malformed evidence as measured zero', () => {
  const view = mount(() =>
    ArchitectureP1Section({
      t: zh,
      view: {
        ...detail(),
        riskSummary: {
          summary: { active: 0 },
          semanticScope: {
            rules: [null, { id: 'old', files: [null, 3, 'valid.ts'], conditions: 1.1 }],
            duplicateMatches: -1,
          },
        },
      },
    }),
  )
  expect(view.text).toContain('重复条件组 —')
  expect(view.text).toContain('核对条件 —')
  expect(view.text).toContain('valid.ts')
  expect(view.text).not.toContain('重复条件组 0')
})

it.each([zh, en])(
  'shows direct attribution and distinguishes coverage gaps from zero overlap (%#)',
  (t) => {
    const snapshot = detail()
    const semantic = snapshot.semantic
    if (semantic === null) throw new Error('missing semantic snapshot')
    const view = mount(() =>
      ArchitectureP1Section({
        t,
        view: {
          ...snapshot,
          semantic: {
            ...semantic,
            capabilities: [
              {
                capabilityId: 'Delivery',
                ruleIds: ['rules.delivery'],
                productionFileCount: 3,
                comparableFileCount: 2,
                cohesion: 1,
              },
              {
                capabilityId: 'Empty',
                ruleIds: [],
                productionFileCount: 2,
                comparableFileCount: 0,
                cohesion: null,
              },
              {
                capabilityId: 'Pending',
                ruleIds: ['rules.pending'],
                productionFileCount: 1,
                comparableFileCount: 0,
                cohesion: null,
              },
              {
                capabilityId: 'None',
                ruleIds: ['rules.none'],
                productionFileCount: 1,
                comparableFileCount: 1,
                cohesion: 0,
              },
            ],
          },
        },
      }),
    )
    for (const label of [
      'Delivery',
      'rules.delivery',
      '2 / 3',
      '100.00%',
      '0.00%',
      ...(t === zh
        ? ['缺少直接归属', '缺少可比较文件']
        : ['No direct rule attribution', 'No comparable files']),
    ])
      expect(view.text).toContain(label)
  },
)

it.each([
  [11, true],
  [null, false],
] as const)(
  'offers revision when only formal relationships remain (%#)',
  async (formal, visible) => {
    const snapshot = detail()
    const read = vi.fn<Reader['read']>().mockResolvedValue({
      ...snapshot,
      semantic: { ...snapshot.semantic, candidates: [], counts: { formal } },
    })
    const reader = withReader(read)
    const view = mount(() =>
      ArchitectureP1Section({ t: en, selected: last, reader, revision: '1' }),
    )
    await view.advance()
    expect(view.elements.some((el) => el.props['data-semantic-review'] !== undefined)).toBe(visible)
  },
)

it.each([zh, en])(
  'shows each linked case with its actual outcome and commit-scoped provenance (%#)',
  (t) => {
    const snapshot = detail()
    const semantic = snapshot.semantic
    if (!semantic) throw new Error('missing semantic')
    const view = mount(() =>
      ArchitectureP1Section({
        t,
        view: {
          ...snapshot,
          semantic: {
            ...semantic,
            testCoverage: ['passed', 'failed', 'skipped', 'unknown'].map((status) => ({
              ruleId: 'rule.sample',
              testPath: 'tests/a.test.ts',
              ...(status === 'unknown'
                ? {}
                : { caseName: status + ' case', observedAt: '2026-12-01T00:00:00Z' }),
              status,
            })),
          },
        },
      }),
    )
    for (const part of [
      'rule.sample',
      'tests/a.test.ts',
      'passed case',
      'failed case',
      ...(t === zh
        ? ['通过', '失败', '跳过', '未执行']
        : ['Passed', 'Failed', 'Skipped', 'Not run']),
    ])
      expect(view.text).toContain(part)
  },
)
