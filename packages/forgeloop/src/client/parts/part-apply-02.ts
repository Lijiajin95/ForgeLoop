import { ReactRuntime, h } from './runtime'
import {
  filterLibraryEntries,
  filterLibraryTopic,
  libraryTopicDirectory,
  libraryTypes,
  messageOf,
} from './part-01'
import { reliabilityWeek } from './part-apply-01'
import { resolveTone } from './shared'
import { renderMarkdown } from './flb-md-render'
export function ReliabilityBar(props: {
  label: React.ReactNode
  value: React.ReactNode
  threshold?: number
  tone?: string
}) {
  const value = typeof props.value === 'number' && Number.isFinite(props.value) ? props.value : null
  const width = value === null ? 0 : Math.max(0, Math.min(100, value))
  const threshold = props.threshold ?? null
  return h(
    'div',
    {
      className: 'flb-rel-bar',
      role: 'progressbar',
      'aria-label': props.label,
      'aria-valuemin': 0,
      'aria-valuemax': 100,
      'aria-valuenow': value === null ? undefined : width,
      'data-empty': value === null ? 'true' : 'false',
    },
    threshold !== null
      ? h('span', {
          className: 'flb-rel-bar-threshold',
          style: { left: `${String(Math.max(0, Math.min(100, threshold)))}%` },
          'aria-hidden': 'true',
        })
      : null,
    h('div', {
      className: 'flb-rel-bar-fill',
      'data-tone': resolveTone(props.tone, 'brand'),
      style: { width: `${String(width)}%` },
    }),
  )
}
/** 8 周趋势：内联 SVG 柱状图 + 可展开数据表，不依赖颜色单独表达状态。 */
export function ReliabilityTrend(props: { t: Translator; rows: readonly TrendRowView[] }) {
  const t = props.t
  const rows = props.rows
  type TrendKey = Exclude<keyof TrendRowView, 'weekStart'>
  const series: readonly { key: TrendKey; label: string; tone: string }[] = [
    {
      key: 'verificationPass',
      label: t('reliability.trend.verificationPass'),
      tone: 'success',
    },
    {
      key: 'verificationBlock',
      label: t('reliability.trend.verificationBlock'),
      tone: 'error',
    },
    { key: 'failureRounds', label: t('reliability.trend.failureRounds'), tone: 'warn' },
    {
      key: 'deploymentsVerified',
      label: t('reliability.trend.deploymentsVerified'),
      tone: 'brand',
    },
    {
      key: 'deploymentsFailed',
      label: t('reliability.trend.deploymentsFailed'),
      tone: 'error',
    },
  ]
  const total = (key: TrendKey) =>
    rows.reduce((sum: number, row: TrendRowView) => sum + (row[key] || 0), 0)
  const summary = t('reliability.trend.summary', {
    pass: total('verificationPass'),
    block: total('verificationBlock'),
    rounds: total('failureRounds'),
    verified: total('deploymentsVerified'),
    failed: total('deploymentsFailed'),
  })
  const hasSamples = series.some((item) => total(item.key) > 0)
  if (rows.length === 0 || !hasSamples) {
    return h('div', { className: 'flb-rel-empty' }, t('reliability.trend.noSamples'))
  }
  const width = 680
  const height = 170
  const left = 26
  const right = 6
  const top = 10
  const bottom = 26
  const plotWidth = width - left - right
  const plotHeight = height - top - bottom
  const group = plotWidth / rows.length
  const barWidth = Math.max(3, Math.min(9, (group - 8) / series.length))
  const max = Math.max(
    2,
    ...rows.flatMap((row: TrendRowView) => series.map((item) => row[item.key] || 0)),
  )
  const ticks = [0, 0.5, 1].map((ratio) => ({
    ratio,
    value: Math.round(max * ratio),
    y: top + plotHeight - ratio * plotHeight,
  }))
  return h(
    'div',
    null,
    h(
      'svg',
      {
        className: 'flb-rel-chart',
        viewBox: `0 0 ${String(width)} ${String(height)}`,
        role: 'img',
        'aria-label': summary,
        preserveAspectRatio: 'none',
      },
      ticks.map((tick) =>
        h(
          'g',
          { key: `tick-${String(tick.ratio)}` },
          h('line', {
            className: 'flb-rel-chart-grid',
            x1: left,
            x2: width - right,
            y1: tick.y,
            y2: tick.y,
          }),
          h('text', { x: 0, y: tick.y + 3 }, String(tick.value)),
        ),
      ),
      rows.map((row: TrendRowView, index: number) => {
        const groupStart =
          left +
          group * index +
          group / 2 -
          (series.length * barWidth + (series.length - 1) * 2) / 2
        return h(
          'g',
          { key: row.weekStart },
          series.map(
            (item: { key: TrendKey; label: string; tone: string }, seriesIndex: number) => {
              const value = row[item.key] || 0
              const barHeight = (value / max) * plotHeight
              return h('rect', {
                key: item.key,
                x: groupStart + seriesIndex * (barWidth + 2),
                y: top + plotHeight - barHeight,
                width: barWidth,
                height: barHeight,
                rx: 1,
                'data-tone': item.tone,
              })
            },
          ),
          h(
            'text',
            {
              x: left + group * index + group / 2,
              y: height - 8,
              textAnchor: 'middle',
            },
            reliabilityWeek(row.weekStart),
          ),
        )
      }),
    ),
    h(
      'div',
      { className: 'flb-rel-legend' },
      series.map((item) =>
        h('span', { key: item.key }, h('i', { 'data-tone': item.tone }), item.label),
      ),
    ),
    h(
      'details',
      { className: 'flb-rel-trend-table' },
      h('summary', null, t('reliability.trend.table')),
      h(
        'table',
        { className: 'flb-rel-table' },
        h(
          'thead',
          null,
          h(
            'tr',
            null,
            h('th', null, t('reliability.trend.week')),
            series.map((item) => h('th', { key: item.key }, item.label)),
          ),
        ),
        h(
          'tbody',
          null,
          rows.map((row: TrendRowView) =>
            h(
              'tr',
              { key: row.weekStart },
              h('td', null, reliabilityWeek(row.weekStart)),
              series.map((item: { key: TrendKey; label: string; tone: string }) =>
                h('td', { key: item.key }, String(row[item.key] || 0)),
              ),
            ),
          ),
        ),
      ),
    ),
  )
}
export function LibraryTopicNavigation({
  t,
  directory,
  total,
  selected,
  selectedParent,
  parent,
  onSelect,
}: {
  t: Translator
  directory: { roots: readonly TopicView[]; unclassified: number }
  total: number
  selected: string
  selectedParent: string
  parent?: TopicView | undefined
  onSelect: (topic: string) => void
}) {
  const all = { id: '*', name: t('product.filter.topicAll'), count: total }
  const unclassified = {
    id: '',
    name: t('product.unclassified'),
    count: directory.unclassified,
  }
  const showUnclassified = unclassified.count > 0 || selected === unclassified.id
  const button = (topic: TopicView) => {
    const expanded =
      topic.children !== undefined && topic.children.length > 0
        ? selectedParent === topic.id
        : undefined
    return h(
      'button',
      {
        type: 'button',
        className: 'flb-library-topic',
        'aria-pressed': selected === topic.id,
        'aria-expanded': expanded,
        onClick: () => {
          onSelect(expanded === true && selected === topic.id ? all.id : topic.id)
        },
      },
      h(
        'span',
        { className: 'flb-library-topic-name' },
        expanded !== undefined
          ? h(
              'span',
              { className: 'flb-library-topic-caret', 'aria-hidden': 'true' },
              expanded ? '▾' : '▸',
            )
          : null,
        h('span', null, topic.name),
      ),
      h('span', { className: 'flb-library-topic-count' }, String(topic.count)),
    )
  }
  const option = (topic: TopicView) =>
    h('option', { value: topic.id, key: topic.id }, t('product.topicOption', { name: topic.name }))
  return h(
    'aside',
    { className: 'flb-library-topics', 'aria-label': t('product.topicsTitle') },
    h('div', { className: 'flb-library-topics-title' }, t('product.topicsTitle')),
    h(
      'ul',
      { className: 'flb-library-topic-list' },
      h('li', null, button(all)),
      ...directory.roots.map((topic: TopicView) =>
        h(
          'li',
          { key: topic.id },
          button(topic),
          selectedParent === topic.id && (topic.children?.length ?? 0) > 0
            ? h(
                'ul',
                { className: 'flb-library-topic-list flb-library-topic-children' },
                ...(topic.children ?? []).map((child: TopicView) =>
                  h('li', { key: child.id }, button(child)),
                ),
              )
            : null,
        ),
      ),
      showUnclassified ? h('li', null, button(unclassified)) : null,
    ),
    h(
      'select',
      {
        className: 'flb-library-topic-select',
        value: selectedParent,
        'aria-label': t('product.topicSelector'),
        onChange: (event: DomEvent) => {
          onSelect(event.target.value)
        },
      },
      option(all),
      ...directory.roots.map(option),
      showUnclassified ? option(unclassified) : null,
    ),
    parent && parent.children && parent.children.length > 0
      ? h(
          'select',
          {
            className: 'flb-library-topic-select',
            value: selected,
            'aria-label': t('product.subtopicSelector'),
            onChange: (event: DomEvent) => {
              onSelect(event.target.value)
            },
          },
          h('option', { value: parent.id }, t('product.subtopicsAll')),
          ...parent.children.map(option),
        )
      : null,
  )
}
type RebuildController = {
  readonly rebuild: RebuildStateView | null
  readonly confirm: ConfirmStateView | null
  readonly statusText: string
  readonly running: boolean
  readonly batches: readonly RebuildBatchView[]
  readonly runs: readonly RebuildRunView[]
  readonly select: (id: string) => void
  readonly liveText: string
  readonly start: (resumeFrom?: string) => void
  readonly cancel: () => void
  readonly confirmDrafts: () => void
}

function recordOf(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function topicPathOf(
  t: Translator,
  nodesById: ReadonlyMap<string, LibraryTopicView>,
  entry: LibraryEntryView,
) {
  const node = nodesById.get(entry.domain)
  if (!node) return t('product.unclassified')
  const parentName =
    node.parent !== undefined && node.parent !== '' ? nodesById.get(node.parent)?.name : undefined
  return [parentName, node.name].filter(Boolean).join(' / ')
}

function topicScopeOf(nodesById: ReadonlyMap<string, LibraryTopicView>, domain: string) {
  const currentTopic = !domain || nodesById.has(domain) ? domain : '*'
  const parent = nodesById.get(currentTopic)?.parent
  return {
    currentTopic,
    currentParent: parent !== undefined && parent !== '' ? parent : currentTopic,
  }
}

function filtersActiveOf(query: string, status: string, topic: string, type: string) {
  return query.trim() !== '' || status !== 'current' || topic !== '*' || type !== 'all'
}

function rebuildProgressText(t: Translator, run: RebuildRunView): string {
  const total = run.batches ?? 0
  const done = run.batchesDone ?? 0
  const materials = run.materials ?? 0
  if (run.stage === 'synthesize' && total > 0) {
    return t('product.rebuild.current', { index: Math.min(done + 1, total), total, materials })
  }
  return t('product.rebuild.progress', {
    stage: t(`product.rebuild.stage.${run.stage ?? 'unknown'}`),
    done,
    total,
    materials,
  })
}

function rebuildDoneText(
  t: Translator,
  run: RebuildRunView,
  batches: readonly RebuildBatchView[],
): string {
  const failed = batches.filter((item) => item.status === 'failed').length
  const published = run.published ?? 0
  const batchErrors =
    failed > 0 ? t('product.rebuild.batchErrors', { failed, total: batches.length }) : ''
  const error = run.error?.trim() ?? ''
  if (error === '' && failed > 0 && failed === batches.length && published === 0) {
    return [t('product.rebuild.failed'), batchErrors].join(' · ')
  }
  if (error !== '' || batchErrors !== '')
    return t('product.rebuild.partial', {
      published,
      error: error || batchErrors,
    })
  return t('product.rebuild.done', {
    published,
    conflicts: run.conflicts ?? 0,
    unresolved: run.unresolved ?? 0,
  })
}

function rebuildRunText(
  t: Translator,
  run: RebuildRunView,
  batches: readonly RebuildBatchView[],
): string {
  if (run.status === 'queued' || run.status === 'running') return rebuildProgressText(t, run)
  if (run.status === 'done') return rebuildDoneText(t, run, batches)
  if (run.status === 'cancelled') return t('product.rebuild.cancelled')
  const detail = run.error !== undefined && run.error !== '' ? `：${run.error}` : ''
  return `${t('product.rebuild.failed')}${detail}`
}

function rebuildStatusTextOf(
  t: Translator,
  rebuild: RebuildStateView | null,
  batches: readonly RebuildBatchView[],
): string {
  if (!rebuild) return ''
  if (rebuild.phase === 'error') return `${t('product.rebuild.failed')}：${String(rebuild.error)}`
  if (rebuild.phase === 'starting') return t('product.rebuild.starting')
  if (!rebuild.run) return ''
  return rebuildRunText(t, rebuild.run, batches)
}

function rebuildBatchesOf(rebuild: RebuildStateView | null): RebuildBatchView[] {
  const raw = rebuild?.run?.batchLogJson
  if (typeof raw !== 'string' || !raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const batches: RebuildBatchView[] = []
    for (const item of parsed) {
      if (!recordOf(item)) continue
      batches.push({
        index: typeof item['index'] === 'number' ? item['index'] : undefined,
        status: typeof item['status'] === 'string' ? item['status'] : undefined,
        error: typeof item['error'] === 'string' ? item['error'] : undefined,
        materials: typeof item['materials'] === 'number' ? item['materials'] : undefined,
        candidates: typeof item['candidates'] === 'number' ? item['candidates'] : undefined,
        durationMs: typeof item['durationMs'] === 'number' ? item['durationMs'] : undefined,
      })
    }
    return batches
  } catch {
    return []
  }
}

function rebuildBatchText(t: Translator, batch: RebuildBatchView): string {
  if (batch.status === 'failed') {
    return t('product.rebuild.batch.failed', {
      index: batch.index ?? 0,
      error: batch.error ?? '—',
    })
  }
  return t('product.rebuild.batch', {
    index: batch.index ?? 0,
    materials: batch.materials ?? 0,
    candidates: batch.candidates ?? 0,
    seconds: ((batch.durationMs ?? 0) / 1000).toFixed(1),
  })
}

function isRebuildStarting(rebuild: RebuildStateView | null): boolean {
  return rebuild !== null && rebuild.phase === 'starting'
}

function isRebuildRunning(rebuild: RebuildStateView | null): boolean {
  if (rebuild === null) return false
  if (rebuild.phase === 'starting') return true
  const run = rebuild.run
  if (!run) return false
  return run.status === 'queued' || run.status === 'running'
}

function rebuildHasConfirmation(rebuild: RebuildStateView | null): boolean {
  if (rebuild === null) return false
  const run = rebuild.run
  if (!run) return false
  return run.status === 'done' && (run.published ?? 0) > 0
}

function isConfirmLoading(confirmState: ConfirmStateView | null): boolean {
  return confirmState !== null && confirmState.phase === 'loading'
}

function bodyBlockOf(t: Translator, entry: LibraryEntryView, state: EntryBodyState | undefined) {
  if (!state || state.phase === 'loading') {
    return h(
      'div',
      { className: 'flb-product-body' },
      h('div', { className: 'flb-product-meta' }, t('product.body.loading')),
    )
  }
  if (state.phase === 'error') {
    return h(
      'div',
      { className: 'flb-product-body' },
      h('div', { className: 'flb-product-error' }, t('product.body.error'), '：', state.error),
    )
  }
  return h(
    'div',
    { className: 'flb-product-body' },
    entry.ref !== undefined && entry.ref !== ''
      ? h('div', { className: 'flb-product-meta' }, t('product.body.ref'), '：', entry.ref)
      : null,
    state.content !== undefined && state.content !== ''
      ? h(
          'a',
          {
            className: 'flb-link-button',
            href: `data:text/markdown;charset=utf-8,${encodeURIComponent(state.content)}`,
            download: `${entry.id}.md`,
          },
          t('product.export'),
        )
      : null,
    h(
      'div',
      { className: 'flb-product-body-text flb-md-body' },
      ...renderMarkdown(state.content ?? ''),
    ),
  )
}

function useRebuildController(props: {
  t: Translator
  read: Reader
  runs: readonly RebuildRunView[]
  onRebuilt: () => void
  onConfirmed: () => void
}): RebuildController {
  const read = props.read
  const [live, setLive] = ReactRuntime.useState<RebuildStateView | null>(null)
  const [selected, setSelected] = ReactRuntime.useState('')
  const [confirm, setConfirm] = ReactRuntime.useState<ConfirmStateView | null>(null)
  const latest = live?.run ?? props.runs[0]
  const previous = props.runs.find((run) => run.runId === selected && run.runId !== latest?.runId)
  const current = live ?? (latest ? { runId: latest.runId, run: latest } : null)
  const running = isRebuildRunning(current)
  const rebuild = previous ? { runId: previous.runId, run: previous } : current
  const batches = rebuildBatchesOf(rebuild)
  const timer = ReactRuntime.useRef<ReturnType<typeof setInterval> | null>(null)
  const generation = ReactRuntime.useRef(0)
  const clearTimer = () => {
    if (timer.current !== null) clearInterval(timer.current)
    timer.current = null
  }
  const poll = (runId: string, request: number) => {
    clearTimer()
    let pending = false
    const tick = () => {
      if (pending) return
      pending = true
      read
        .libraryRebuildStatus({ runId })
        .then((run: RebuildRunView) => {
          if (generation.current !== request || run.runId !== runId) return
          setLive({ runId, run })
          if (run.status === 'done' || run.status === 'failed' || run.status === 'cancelled') {
            clearTimer()
            props.onRebuilt()
          }
        })
        .catch((error: unknown) => {
          if (generation.current !== request) return
          clearTimer()
          setLive({ runId, phase: 'error', error: messageOf(error) })
        })
        .finally(() => {
          pending = false
        })
    }
    tick()
    timer.current = setInterval(tick, 2000)
  }
  ReactRuntime.useEffect(() => {
    const request = ++generation.current
    read
      .libraryRebuildStatus({})
      .then((run: RebuildRunView) => {
        if (request !== generation.current) return
        setLive({ runId: run.runId, run })
        if (run.status === 'queued' || run.status === 'running') poll(run.runId, request)
      })
      .catch(() => undefined)
    return () => {
      generation.current++
      clearTimer()
    }
  }, [])
  const select = (id: string) => {
    setSelected(id === latest?.runId ? '' : id)
    setConfirm(null)
  }
  const start = (resumeFrom?: string) => {
    const request = ++generation.current
    select('')
    setLive({ phase: 'starting' })
    read
      .libraryRebuildRun(resumeFrom !== undefined ? { resumeFrom } : {})
      .then(({ runId }: RebuildRunView) => {
        if (generation.current !== request) return
        setLive({ runId, run: { runId, status: 'queued' } })
        poll(runId, request)
      })
      .catch((error: unknown) => {
        if (generation.current === request) setLive({ phase: 'error', error: messageOf(error) })
      })
  }
  const cancel = () => {
    read.libraryRebuildCancel({ runId: current?.runId }).catch(() => undefined)
  }
  const confirmDrafts = () => {
    const runId = rebuild?.runId
    setConfirm({ phase: 'loading' })
    read
      .libraryRebuildConfirm({ runId })
      .then((result: Record<string, unknown>) => {
        setConfirm({
          phase: 'done',
          confirmed: Array.isArray(result['confirmed']) ? result['confirmed'].length : 0,
          skipped: Array.isArray(result['skipped']) ? result['skipped'].length : 0,
        })
        props.onConfirmed()
      })
      .catch((error: unknown) => {
        setConfirm({ phase: 'error', error: messageOf(error) })
      })
  }
  return {
    rebuild,
    confirm,
    runs: latest ? [latest, ...props.runs.filter((r) => r.runId !== latest.runId)] : [],
    select,
    liveText: previous && running ? rebuildStatusTextOf(props.t, current, []) : '',
    statusText: rebuildStatusTextOf(props.t, rebuild, batches),
    running,
    batches,
    start,
    cancel,
    confirmDrafts,
  }
}

function RebuildBatchList(props: { t: Translator; batches: readonly RebuildBatchView[] }) {
  const t = props.t
  return h(
    'details',
    { className: 'flb-product-rebuild-process' },
    h('summary', null, `${t('product.rebuild.process')}（${String(props.batches.length)}）`),
    h(
      'ul',
      { className: 'flb-product-rebuild-batches' },
      props.batches.map((batch) =>
        h(
          'li',
          { key: `rebuild-batch-${String(batch.index)}`, 'data-status': batch.status },
          rebuildBatchText(t, batch),
        ),
      ),
    ),
  )
}

interface MigrationPlanState {
  phase: 'idle' | 'loading' | 'done' | 'running' | 'error'
  toArchive?: number
  toLibrary?: number
  toState?: number
  skipped?: number
  written?: number
  failed?: number
  failures?: readonly { readonly path: string; readonly reason: string }[]
  error?: string
}

/**
 * 项目迁移面板：先看计划去向再执行；不调用模型，执行是同步的。
 * 与重建共用 flb-product-rebuild 系列样式，避免重复一套外观。
 */
export function ProjectMigrationPanel(props: { read: Reader }) {
  if (!supportsMigration(props.read)) return null
  return h(MigrationControls, { read: props.read })
}

export function supportsMigration(read: unknown): boolean {
  if (!isPlainRecord(read)) return false
  return (
    typeof read['projectMigrationPlan'] === 'function' &&
    typeof read['projectMigrationRun'] === 'function'
  )
}

function MigrationControls(props: { read: Reader }) {
  const [state, setState] = ReactRuntime.useState<MigrationPlanState>({ phase: 'idle' })
  const plan = props.read.projectMigrationPlan
  const run = props.read.projectMigrationRun

  const showPlan = () => {
    setState({ phase: 'loading' })
    plan
      .call(props.read, {})
      .then((value: { readonly counts?: unknown; readonly entries?: unknown }) => {
        const counts = value.counts
        setState({
          phase: 'done',
          toLibrary: numberFieldOf(counts, 'toLibrary'),
          toArchive: numberFieldOf(counts, 'toArchive'),
          toState: numberFieldOf(counts, 'toState'),
          skipped: numberFieldOf(counts, 'skipped'),
        })
      })
      .catch((error: unknown) => setState({ phase: 'error', error: messageOf(error) }))
  }

  const runMigration = () => {
    setState({ phase: 'running' })
    run
      .call(props.read, {})
      .then((result: Record<string, unknown>) => {
        const results = Array.isArray(result['results']) ? result['results'] : []
        const failures = results
          .filter((item): item is Record<string, unknown> => isPlainRecord(item))
          .filter((item) => item['ok'] !== true)
          .map((item) => ({
            path: typeof item['path'] === 'string' ? item['path'] : '',
            reason: typeof item['reason'] === 'string' ? item['reason'] : '',
          }))
          .filter((item) => item.path !== '' || item.reason !== '')
        setState({
          phase: 'done',
          toArchive: numberFieldOf(result, 'archiveWritten'),
          written: typeof result['libraryWritten'] === 'number' ? result['libraryWritten'] : 0,
          toState: typeof result['stateWritten'] === 'number' ? result['stateWritten'] : 0,
          failed: typeof result['failed'] === 'number' ? result['failed'] : 0,
          failures,
        })
      })
      .catch((error: unknown) => setState({ phase: 'error', error: messageOf(error) }))
  }

  const statusText = (): string => {
    if (state.phase === 'loading') return '正在统计迁移范围…'
    if (state.phase === 'running') return '正在执行迁移…'
    if (state.phase === 'error') return `迁移失败：${String(state.error ?? '')}`
    if (state.phase === 'done') {
      if (state.written !== undefined) {
        return `迁移完成：需求库 ${String(state.written)} 条，状态域 ${String(state.toState ?? 0)} 份，归档 ${String(state.toArchive ?? 0)} 份，失败 ${String(state.failed ?? 0)} 条`
      }
      return `待迁移：需求库 ${String(state.toLibrary ?? 0)} 个，状态域 ${String(state.toState ?? 0)} 个，归档 ${String(state.toArchive ?? 0)} 个，不迁移 ${String(state.skipped ?? 0)} 个`
    }
    return '项目迁移：把项目文档搬进系统，源码不迁移'
  }

  return h(
    'div',
    { className: 'flb-product-rebuild' },
    h('div', { className: 'flb-product-rebuild-status' }, statusText()),
    state.failures === undefined || state.failures.length === 0
      ? null
      : h(
          'ul',
          { className: 'flb-product-rebuild-batches' },
          ...state.failures.map((item) =>
            h('li', null, item.path === '' ? item.reason : `${item.path}：${item.reason}`),
          ),
        ),
    h(
      'div',
      { className: 'flb-md-list', style: { display: 'flex', gap: '6px' } },
      h(
        'button',
        { type: 'button', onClick: showPlan, disabled: state.phase === 'running' },
        '查看迁移计划',
      ),
      h(
        'button',
        { type: 'button', onClick: runMigration, disabled: state.phase === 'running' },
        '执行迁移',
      ),
    ),
  )
}

/** 读取对象上的数值字段；缺失或类型不符时按 0 处理。 */
function numberFieldOf(value: unknown, key: string): number {
  if (!isPlainRecord(value)) return 0
  const found = value[key]
  return typeof found === 'number' && Number.isFinite(found) ? found : 0
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function ProductConfirmStatus(props: { t: Translator; state: ConfirmStateView }) {
  const t = props.t
  if (props.state.phase === 'loading') {
    return h('div', { className: 'flb-product-rebuild-status' }, t('product.rebuild.confirming'))
  }
  if (props.state.phase === 'error') {
    return h(
      'div',
      { className: 'flb-product-rebuild-status' },
      `${t('product.rebuild.confirmError')}：${String(props.state.error)}`,
    )
  }
  return h(
    'div',
    { className: 'flb-product-rebuild-status' },
    t('product.rebuild.confirmed', {
      count: props.state.confirmed ?? 0,
      skipped: props.state.skipped ?? 0,
    }),
  )
}

function rebuildSelector(
  t: Translator,
  controller: RebuildController,
  run: RebuildRunView,
  busy: boolean,
) {
  const { runs } = controller
  return runs.length > 1
    ? h(
        'label',
        { className: 'flb-library-status', style: { maxWidth: '100%' } },
        t('product.rebuild.history'),
        h(
          'select',
          {
            value: run.runId,
            disabled: busy,
            style: { minWidth: 0, maxWidth: '22em' },
            'aria-label': t('product.rebuild.history'),
            onChange: (event: DomEvent) => controller.select(event.target.value),
          },
          ...runs.map((item) =>
            h(
              'option',
              { key: item.runId, value: item.runId },
              item.startedAt !== undefined && item.startedAt !== ''
                ? new Date(item.startedAt).toLocaleString() + ' · ' + item.runId
                : item.runId,
            ),
          ),
        ),
      )
    : null
}

function rebuildCoverage(t: Translator, run: RebuildRunView | undefined) {
  return run?.totalMaterials !== undefined &&
    run.processedMaterials !== undefined &&
    run.remainingMaterials !== undefined
    ? h(
        'div',
        { className: 'flb-product-rebuild-status' },
        t('product.rebuild.coverage', {
          done: run.processedMaterials,
          total: run.totalMaterials,
          remaining: run.remainingMaterials,
        }),
      )
    : null
}

function rebuildActions(t: Translator, controller: RebuildController, busy: boolean) {
  const { rebuild, running } = controller
  const run = rebuild?.run
  const resumable =
    !running && run?.resumable === true && (run.status === 'done' || run.status === 'failed')
  return h(
    'div',
    { className: 'flb-card-actions' },
    h(
      'button',
      {
        type: 'button',
        className: 'flb-card-action',
        disabled: busy,
        onClick: running ? controller.cancel : () => controller.start(),
      },
      running ? t('product.rebuild.cancel') : t('product.rebuild.start'),
    ),
    resumable
      ? h(
          'button',
          {
            type: 'button',
            className: 'flb-card-action',
            disabled: busy,
            onClick: () => controller.start(run.runId),
          },
          t('product.rebuild.resume'),
        )
      : null,
    !running && rebuildHasConfirmation(rebuild)
      ? h(
          'button',
          {
            type: 'button',
            className: 'flb-card-action',
            disabled: busy,
            onClick: controller.confirmDrafts,
          },
          t('product.rebuild.confirm'),
        )
      : null,
  )
}

function ProductRebuildHeader({ t, controller }: { t: Translator; controller: RebuildController }) {
  const { rebuild, batches, confirm } = controller
  const run = rebuild?.run
  const busy = isConfirmLoading(confirm) || isRebuildStarting(rebuild)
  return h(
    'div',
    { className: 'flb-product-head', style: { flexWrap: 'wrap' } },
    h(
      'div',
      { className: 'flb-product-head-text' },
      h('h2', { className: 'flb-product-title' }, t('product.title')),
      h('div', { className: 'flb-muted' }, t('product.subtitle')),
      run ? rebuildSelector(t, controller, run, busy) : null,
    ),
    h(
      'div',
      { className: 'flb-product-rebuild', style: { maxWidth: '100%' } },
      rebuildActions(t, controller, busy),
      controller.liveText
        ? h('div', { className: 'flb-product-rebuild-status' }, controller.liveText)
        : null,
      controller.statusText
        ? h(
            'div',
            { className: 'flb-product-rebuild-status', role: 'status' },
            controller.statusText,
          )
        : null,
      rebuildCoverage(t, run),
      confirm ? h(ProductConfirmStatus, { t, state: confirm }) : null,
      batches.length > 0
        ? h(RebuildBatchList, { t, batches })
        : isRebuildRunning(rebuild)
          ? h(
              'div',
              { className: 'flb-product-rebuild-process' },
              t('product.rebuild.process.empty'),
            )
          : null,
    ),
  )
}

function ProductWarnings(props: { t: Translator; warnings: readonly string[] }) {
  if (props.warnings.length === 0) return null
  return h(
    'div',
    { className: 'flb-product-warnings' },
    props.t('product.warnings'),
    '：',
    props.warnings.join('；'),
  )
}

function ProductProposals(props: {
  t: Translator
  data: ProductDataView
  read: Reader
  onConfirmed: () => void
}) {
  const { t, data } = props
  const [pending, setPending] = ReactRuntime.useState('')
  const [failure, setFailure] = ReactRuntime.useState('')
  const [confirmed, setConfirmed] = ReactRuntime.useState<string[]>([])
  const proposals = data.proposals ?? []
  const report = data.rebuild
  const baseline = report?.baseline
  const accept = (proposal: LibraryProposalView) => {
    const { runId, entryId, digest } = proposal
    setPending(digest)
    setFailure('')
    props.read
      .read('library-rebuild-proposal-confirm', { runId, entryId, digest })
      .then(() => {
        setConfirmed((previous) => [...previous, digest])
        props.onConfirmed()
      })
      .catch((error: unknown) => setFailure(messageOf(error)))
      .finally(() => setPending(''))
  }
  if (!baseline && !proposals.length) return null
  return h(
    'section',
    { className: 'flb-proposals' },
    baseline
      ? h(
          'div',
          { className: baseline.incomplete ? 'flb-block-warn' : 'flb-muted' },
          t('product.proposal.baseline', {
            total: baseline.total,
            missing: baseline.missing,
            done: report.processedMaterials ?? 0,
            count: report.totalMaterials ?? 0,
          }),
        )
      : null,
    proposals.length ? h('strong', null, t('product.proposal.title')) : null,
    failure ? h('div', { role: 'alert', className: 'flb-block-warn' }, failure) : null,
    ...proposals.map((proposal) =>
      h(
        'details',
        { key: proposal.digest, className: 'flb-proposal' },
        h(
          'summary',
          null,
          proposal.kind === 'stale' ? t('product.proposal.stale') + ' · ' : '',
          proposal.title,
          ' · ',
          proposal.entryId,
        ),
        h('p', null, proposal.reason),
        h(
          'div',
          { className: 'flb-proposal-columns' },
          h(
            'section',
            null,
            h('strong', null, t('product.proposal.before', { version: proposal.baseVersion })),
            h('pre', { className: 'flb-product-body-text' }, proposal.beforeBody),
          ),
          h(
            'section',
            null,
            h('strong', null, t('product.proposal.after')),
            h('pre', { className: 'flb-product-body-text' }, proposal.afterBody),
          ),
        ),
        confirmed.includes(proposal.digest)
          ? h('span', { role: 'status' }, t('product.proposal.done'))
          : h(
              'button',
              {
                type: 'button',
                className: 'flb-card-action',
                disabled: pending !== '',
                onClick: () => accept(proposal),
              },
              pending === proposal.digest
                ? t('product.rebuild.confirming')
                : t('product.proposal.confirm'),
            ),
      ),
    ),
  )
}

function ProductMergeSuggestions(props: { t: Translator; data: ProductDataView }) {
  const suggestions = props.data.rebuild?.mergeSuggestions
  if (!Array.isArray(suggestions) || suggestions.length === 0) return null
  return h(
    'div',
    { className: 'flb-block-warn' },
    h('div', { className: 'flb-label' }, props.t('product.suggestions')),
    ...suggestions.map((item: ItemView) =>
      h(
        'div',
        { className: 'flb-muted', key: `${String(item.id)}-${String(item.matchedId)}` },
        `${String(item.id)} → ${String(item.matchedId)} · ${String(item.kind)}：${String(item.reason)}`,
      ),
    ),
  )
}

function ProductToolbar(props: {
  t: Translator
  query: string
  status: string
  type: string
  types: readonly unknown[]
  count: number
  onQuery: (value: string) => void
  onStatus: (value: string) => void
  onType: (value: string) => void
}) {
  const t = props.t
  return h(
    'div',
    { className: 'flb-library-toolbar' },
    h(
      'label',
      { className: 'flb-search flb-library-search' },
      h('input', {
        type: 'search',
        value: props.query,
        placeholder: t('product.search'),
        'aria-label': t('product.searchLabel'),
        onChange: (event: DomEvent) => {
          props.onQuery(event.target.value)
        },
      }),
    ),
    h(
      'label',
      { className: 'flb-library-status' },
      h('span', { className: 'flb-muted' }, t('product.filter.status')),
      h(
        'select',
        {
          value: props.status,
          onChange: (event: DomEvent) => {
            props.onStatus(event.target.value)
          },
        },
        ...[
          ['current', t('product.filter.current')],
          ['all', t('product.filter.all')],
          ['confirmed', t('product.status.confirmed')],
          ['draft', t('product.status.draft')],
          ['superseded', t('product.status.superseded')],
        ].map(([value, label]) => h('option', { value, key: value }, label)),
      ),
    ),
    h(
      'label',
      { className: 'flb-library-status' },
      h('span', { className: 'flb-muted' }, t('product.filter.type')),
      h(
        'select',
        {
          value: props.type,
          onChange: (event: DomEvent) => {
            props.onType(event.target.value)
          },
        },
        h('option', { value: 'all' }, t('product.filter.all')),
        ...props.types.map((value) =>
          h(
            'option',
            { value: String(value), key: String(value) },
            t(`product.kind.${String(value)}`),
          ),
        ),
      ),
    ),
    h('span', { className: 'flb-muted' }, t('product.count', { count: props.count })),
  )
}

function ProductCard(props: {
  t: Translator
  entry: LibraryEntryView
  nodesById: ReadonlyMap<string, LibraryTopicView>
  onOpen: (entry: LibraryEntryView) => void
}) {
  const t = props.t
  const entry = props.entry
  return h(
    'article',
    {
      className: 'flb-product-card',
      title: t('product.dblclick'),
      onDoubleClick: () => {
        props.onOpen(entry)
      },
    },
    h(
      'div',
      { className: 'flb-product-card-head' },
      h(
        'button',
        {
          type: 'button',
          className: 'flb-product-card-title',
          onClick: () => {
            props.onOpen(entry)
          },
        },
        entry.title,
      ),
      h(
        'span',
        { className: 'flb-product-badge', 'data-status': entry.status },
        t(`product.status.${String(entry.status)}`),
        entry.type !== undefined && entry.type !== ''
          ? ` · ${t(`product.kind.${entry.type}`)}`
          : '',
      ),
      entry.always === true
        ? h('span', { className: 'flb-product-badge' }, t('product.always'))
        : null,
    ),
    h('div', { className: 'flb-product-summary' }, entry.summary),
    h(
      'div',
      { className: 'flb-product-meta' },
      `${topicPathOf(t, props.nodesById, entry)} · ${t('product.updatedAt')} ${String(entry.updatedAt)}`,
    ),
    h(
      'div',
      { className: 'flb-product-actions' },
      h(
        'button',
        {
          type: 'button',
          className: 'flb-link-button',
          onClick: () => {
            props.onOpen(entry)
          },
        },
        t('product.open'),
      ),
    ),
  )
}

function ProductEntries(props: {
  t: Translator
  entries: readonly LibraryEntryView[]
  filterActive: boolean
  nodesById: ReadonlyMap<string, LibraryTopicView>
  onOpen: (entry: LibraryEntryView) => void
  onClear: () => void
}) {
  const t = props.t
  if (props.entries.length === 0) {
    return h(
      'div',
      { className: 'flb-empty' },
      h('div', null, props.filterActive ? t('product.noMatch') : t('product.empty')),
      props.filterActive
        ? h(
            'button',
            { type: 'button', className: 'flb-card-action', onClick: props.onClear },
            t('product.clear'),
          )
        : null,
    )
  }
  return h(
    'div',
    { className: 'flb-product-list' },
    ...props.entries.map((entry) =>
      h(ProductCard, { key: entry.id, t, entry, nodesById: props.nodesById, onOpen: props.onOpen }),
    ),
  )
}

function ProductOverlay(props: {
  t: Translator
  entry: LibraryEntryView
  nodesById: ReadonlyMap<string, LibraryTopicView>
  body: EntryBodyState | undefined
  onClose: () => void
}) {
  const t = props.t
  const entry = props.entry
  return h(
    'div',
    {
      className: 'flb-overlay',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': t('product.detail'),
      onClick: (event: DomEvent) => {
        if (event.detail > 1) return
        if (event.target === event.currentTarget) props.onClose()
      },
    },
    h(
      'div',
      { className: 'flb-overlay-panel' },
      h(
        'div',
        { className: 'flb-overlay-head' },
        h('span', { className: 'flb-overlay-kind' }, t('product.detail')),
        h(
          'button',
          {
            type: 'button',
            className: 'flb-overlay-close',
            onClick: props.onClose,
            autoFocus: true,
          },
          t('overlay.close'),
        ),
      ),
      h(
        'div',
        { className: 'flb-product-window' },
        h('h2', { className: 'flb-product-title' }, entry.title),
        h(
          'div',
          { className: 'flb-product-card-head' },
          h(
            'span',
            { className: 'flb-product-badge', 'data-status': entry.status },
            t(`product.status.${String(entry.status)}`),
          ),
          h('span', { className: 'flb-product-id' }, entry.id),
        ),
        h(
          'div',
          { className: 'flb-product-meta' },
          `${topicPathOf(t, props.nodesById, entry)} · ${t('product.updatedAt')} ${String(entry.updatedAt)} · ${t('product.source')} ${String(entry.source)}`,
        ),
        bodyBlockOf(t, entry, props.body),
        entry.topics !== undefined && entry.topics.length > 0
          ? h(
              'details',
              { className: 'flb-product-meta' },
              h('summary', null, t('product.rawTopics')),
              entry.topics.join('、'),
            )
          : null,
        entry.ref !== undefined && entry.ref !== ''
          ? h('div', { className: 'flb-product-meta' }, `${t('product.ref')}：${entry.ref}`)
          : null,
      ),
    ),
  )
}

function ProductUnavailable(props: {
  t: Translator
  error?: string | undefined
  onRetry: () => void
}) {
  if (props.error !== undefined && props.error !== '') {
    return h(
      'div',
      { className: 'flb-product-error' },
      props.t('product.error'),
      '：',
      props.error,
      h(
        'button',
        { type: 'button', className: 'flb-card-action', onClick: props.onRetry },
        props.t('product.retry'),
      ),
    )
  }
  return h('div', { className: 'flb-empty' }, props.t('product.loading'))
}

/** 产品视图：只读展示当前需求库条目；默认只给摘要，正文按需展开。 */
export function ProductPane(props: {
  t: Translator
  data?: ProductDataView | null
  read: Reader
  error?: string
  onRetry: () => void
  onRebuildDone: () => void
}) {
  const t = props.t
  const [bodies, setBodies] = ReactRuntime.useState<Record<string, EntryBodyState>>({})
  const [query, setQuery] = ReactRuntime.useState('')
  const [status, setStatus] = ReactRuntime.useState('current')
  const [domain, setDomain] = ReactRuntime.useState('*')
  const [type, setType] = ReactRuntime.useState('all')
  const [openEntry, setOpenEntry] = ReactRuntime.useState('')
  const controller = useRebuildController({
    t,
    runs: props.data?.rebuildRuns ?? [],
    read: props.read,
    onRebuilt: () => {
      setBodies({})
      setOpenEntry('')
      if (typeof props.onRebuildDone === 'function') props.onRebuildDone()
    },
    onConfirmed: () => {
      setBodies({})
      setOpenEntry('')
      if (typeof props.onRebuildDone === 'function') props.onRebuildDone()
    },
  })
  const data = { ...props.data }
  if (data.rebuild?.runId !== undefined && data.rebuild.runId !== controller.rebuild?.runId)
    delete data.rebuild
  const entries = data.entries ?? []
  const warnings = data.warnings ?? []
  const types = libraryTypes(entries)
  const nodes = Array.isArray(data.taxonomy?.nodes) ? data.taxonomy.nodes : []
  const nodesById = new Map<string, LibraryTopicView>(
    nodes.map((node: LibraryTopicView) => [node.id, node]),
  )
  const { currentTopic, currentParent } = topicScopeOf(nodesById, domain)
  const matchingEntries = filterLibraryEntries(entries, {
    query,
    status,
    type,
    domain,
    topic: '',
  })
  const directory = libraryTopicDirectory(matchingEntries, nodes)
  const selectedParent = directory.roots.find((node: LibraryTopicView) => node.id === currentParent)
  const filteredEntries = filterLibraryTopic(matchingEntries, nodes, currentTopic)
  const filterActive = filtersActiveOf(query, status, currentTopic, type)
  const open = entries.find((entry: LibraryEntryView) => entry.id === openEntry) ?? null
  const loadBody = (entry: LibraryEntryView) => {
    const current = bodies[entry.id]
    if (current && (current.phase === 'loading' || current.phase === 'ready')) return
    setBodies((previous) => ({ ...previous, [entry.id]: { phase: 'loading' } }))
    props.read
      .libraryEntry({ entryId: entry.id })
      .then((value: { content?: unknown; ref?: unknown }) => {
        setBodies((previous) => ({
          ...previous,
          [entry.id]: {
            phase: 'ready',
            content: typeof value.content === 'string' ? value.content : '',
            ref: typeof value.ref === 'string' ? value.ref : '',
          },
        }))
      })
      .catch((error: unknown) => {
        setBodies((previous) => ({
          ...previous,
          [entry.id]: { phase: 'error', error: messageOf(error) },
        }))
      })
  }
  const openWindow = (entry: LibraryEntryView) => {
    setOpenEntry(entry.id)
    loadBody(entry)
  }
  const closeWindow = () => {
    setOpenEntry('')
  }
  const clearFilters = () => {
    setQuery('')
    setStatus('current')
    setDomain('*')
    setType('all')
  }
  const header = h(ProductRebuildHeader, { t, controller })
  if (!props.data) {
    return h(
      'main',
      { className: 'flb-main-pane flb-product-pane' },
      header,
      h(ProductUnavailable, { t, error: props.error, onRetry: props.onRetry }),
    )
  }
  return h(
    'main',
    { className: 'flb-product-pane' },
    header,
    h(ProductWarnings, { t, warnings }),
    h(
      'div',
      { className: 'flb-library' },
      h(LibraryTopicNavigation, {
        t,
        directory,
        total: matchingEntries.length,
        selected: currentTopic,
        selectedParent: currentParent,
        parent: selectedParent,
        onSelect: setDomain,
      }),
      h(
        'div',
        { className: 'flb-library-main' },
        h(ProductToolbar, {
          t,
          query,
          status,
          type,
          types,
          count: filteredEntries.length,
          onQuery: setQuery,
          onStatus: setStatus,
          onType: setType,
        }),
        h(ProductProposals, {
          t,
          data,
          read: props.read,
          onConfirmed: () => {
            setBodies({})
            setOpenEntry('')
            props.onRebuildDone()
          },
        }),
        h(ProductMergeSuggestions, { t, data }),
        h(ProductEntries, {
          t,
          entries: filteredEntries,
          filterActive,
          nodesById,
          onOpen: openWindow,
          onClear: clearFilters,
        }),
      ),
    ),
    open
      ? h(ProductOverlay, {
          t,
          entry: open,
          nodesById,
          body: bodies[open.id],
          onClose: closeWindow,
        })
      : null,
  )
}
/** 代码可靠性视图：质量快照 + 只读运行记录；没有快照时局部降级，不清空整页。 */
