import { cohesionPanel, semanticScopePanel, ruleTestPanel } from './architecture-semantic-scope'
import { SemanticReview } from './architecture-semantic-review'
import { ReactRuntime, h } from './runtime'
import { Chip, formatMoment, shortCommitId } from './shared'
import { commitAlerts } from './architecture-alerts'
import { RiskHistoryPanel } from './architecture-risk-history'

type P1View = ReliabilityContract.ArchitectureP1View
type P1SeriesPoint = ReliabilityContract.ArchitectureP1SeriesPoint
type P1FileRow = ReliabilityContract.ArchitectureP1FileRow
type P1FunctionRow = ReliabilityContract.ArchitectureP1FunctionRow
type P1RiskRow = ReliabilityContract.ArchitectureP1RiskRow
type P1WindowView = ReliabilityContract.ArchitectureP1WindowView

const TOP_FILE_LIMIT = 20

function p1(
  t: Translator,
  key: string,
  params?: Readonly<Record<string, string | number>>,
): string {
  return t('reliability.architecture.p1.' + key, params)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function recordOf(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {}
}

function listOf(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : []
}

function textValue(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function numberValue(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function boolValue(value: unknown): boolean {
  return value === true
}

function triState(value: unknown): boolean | null {
  return value === true ? true : value === false ? false : null
}

function stringList(value: unknown): readonly string[] {
  return listOf(value).filter((item): item is string => typeof item === 'string')
}

function numberText(value: number | null): string {
  return value === null ? '—' : String(value)
}

function fixedText(value: number | null, digits: number): string {
  return value === null ? '—' : value.toFixed(digits)
}

function percentText(value: number | null): string {
  return value === null ? '—' : (value * 100).toFixed(2) + '%'
}

function compactNumber(value: number | null): string {
  if (value === null) return '—'
  if (Number.isInteger(value)) return String(value)
  return value.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')
}

function evidenceText(evidence: unknown): string {
  if (!isRecord(evidence))
    return typeof evidence === 'string' ? evidence : String(JSON.stringify(evidence))
  const parts: string[] = []
  for (const [key, value] of Object.entries(evidence)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
      parts.push(key + '=' + String(value))
  }
  return parts.length > 0 ? parts.join(' · ') : String(JSON.stringify(evidence))
}

interface ColumnSpec {
  readonly label: string
  readonly head?: boolean | undefined
}

type RowSpec = {
  readonly key: string
  readonly attrs?: Record<string, string> | undefined
} & ({ readonly cells: readonly React.ReactNode[] } | { readonly raw: React.ReactElement })

function dataTable(
  columns: readonly ColumnSpec[],
  rows: readonly RowSpec[],
  attrs?: Record<string, string>,
) {
  return h(
    'div',
    { className: 'flb-rel-table-wrap' },
    h(
      'table',
      { className: 'flb-rel-table', ...(attrs ?? {}) },
      h(
        'thead',
        null,
        h(
          'tr',
          null,
          columns.map((column, index) => h('th', { key: index, scope: 'col' }, column.label)),
        ),
      ),
      h(
        'tbody',
        null,
        rows.map((row) =>
          h(
            'tr',
            { key: row.key, ...(row.attrs ?? {}) },
            'raw' in row
              ? row.raw
              : row.cells.map((cell, index) =>
                  columns[index]?.head === true
                    ? h('th', { key: index, scope: 'row' }, cell)
                    : h('td', { key: index }, cell),
                ),
          ),
        ),
      ),
    ),
  )
}

interface GridItem {
  readonly key: string
  readonly label: string
  readonly value: React.ReactNode
  readonly attrs?: Record<string, string> | undefined
}

function grid(
  key: string,
  label: string,
  value: React.ReactNode,
  attrs?: Record<string, string>,
): GridItem {
  return { key, label, value, ...(attrs === undefined ? {} : { attrs }) }
}

function metricGrid(items: readonly GridItem[]) {
  return h(
    'dl',
    { className: 'flb-arch-values' },
    items.map((item) =>
      h(
        'div',
        { key: item.key, ...(item.attrs ?? {}) },
        h('dt', null, item.label),
        h('dd', null, item.value),
      ),
    ),
  )
}

function metaLine(label: string, value: React.ReactNode) {
  return h('p', { className: 'flb-arch-observed-meta' }, label + ' ', value)
}

function commitCode(commit: string) {
  return h('code', { title: commit }, shortCommitId(commit))
}

function windowLabel(t: Translator, key: string): string {
  const range = /^range:(.+)\.\.(.+)$/.exec(key)
  if (range !== null)
    return p1(t, 'evolution.window.range', {
      from: shortCommitId(range[1]),
      to: shortCommitId(range[2]),
    })
  const commits = /^last-(\d+)-commits$/.exec(key)
  if (commits !== null) return p1(t, 'evolution.window.commits', { count: Number(commits[1]) })
  const days = /^last-(\d+)-days$/.exec(key)
  if (days !== null) return p1(t, 'evolution.window.days', { count: Number(days[1]) })
  return key
}

type MetricKind = 'count' | 'ratio' | 'score' | 'gini'

interface MetricInput {
  readonly key: string
  readonly labelKey: string
  readonly current: number | null
  readonly baseline: number | null
  readonly kind: MetricKind
}

interface LocalMetric {
  readonly key: string
  readonly labelKey: string
  readonly current: string
  readonly baseline: string
  readonly delta: string
}

function metricText(value: number | null, kind: MetricKind): string {
  if (value === null) return '—'
  if (kind === 'ratio') return (value * 100).toFixed(2) + '%'
  if (kind === 'score') return value.toFixed(4)
  if (kind === 'gini') return value.toFixed(3)
  return String(Math.round(value))
}

function metricDelta(current: number | null, baseline: number | null, kind: MetricKind): string {
  if (kind === 'gini' || current === null || baseline === null) return '—'
  const difference = current - baseline
  if (kind === 'ratio') return (difference > 0 ? '+' : '') + (difference * 100).toFixed(2) + ' pp'
  if (kind === 'score') return (difference > 0 ? '+' : '') + difference.toFixed(4)
  const rounded = Math.round(difference)
  return (rounded > 0 ? '+' : '') + String(rounded)
}

function metricInput(
  key: string,
  current: number | null,
  baseline: number | null,
  kind: MetricKind,
): MetricInput {
  return {
    key,
    labelKey: 'reliability.architecture.p1.local.' + key,
    current,
    baseline,
    kind,
  }
}

function previousPoint(series: readonly P1SeriesPoint[]): P1SeriesPoint | undefined {
  return series.length > 1 ? series[series.length - 2] : undefined
}

function pickPoint(
  point: P1SeriesPoint | undefined,
  pick: (point: P1SeriesPoint) => number | null,
  fallback: number | null,
): number | null {
  if (point === undefined) return fallback
  return pick(point) ?? fallback
}

function baselinePoint(
  point: P1SeriesPoint | undefined,
  pick: (point: P1SeriesPoint) => number | null,
): number | null {
  return point === undefined ? null : pick(point)
}

function highRatioOf(point: P1SeriesPoint | undefined): number | null {
  if (point === undefined || point.functionCount === 0) return null
  return point.highComplexityCount / point.functionCount
}

function localMetrics(view: P1View): readonly LocalMetric[] {
  const series = view.series
  const current = series.at(-1)
  const baseline = previousPoint(series)
  const complexity = recordOf(view.complexity)
  const concentration = recordOf(complexity['concentration'])
  const highComplexity = recordOf(complexity['highComplexity'])
  const decoupling = recordOf(view.decoupling)
  const currentRatio = numberValue(highComplexity['ratio']) ?? highRatioOf(current)
  const inputs: readonly MetricInput[] = [
    metricInput(
      'sloc',
      pickPoint(current, (point) => point.sloc, numberValue(complexity['sloc'])),
      baselinePoint(baseline, (point) => point.sloc),
      'count',
    ),
    metricInput(
      'functions',
      pickPoint(current, (point) => point.functionCount, numberValue(complexity['functionCount'])),
      baselinePoint(baseline, (point) => point.functionCount),
      'count',
    ),
    metricInput(
      'cyclomaticSum',
      pickPoint(
        current,
        (point) => point.cyclomaticSum,
        numberValue(recordOf(complexity['cyclomatic'])['sum']),
      ),
      baselinePoint(baseline, (point) => point.cyclomaticSum),
      'count',
    ),
    metricInput(
      'highComplexityCount',
      pickPoint(
        current,
        (point) => point.highComplexityCount,
        numberValue(highComplexity['count']),
      ),
      baselinePoint(baseline, (point) => point.highComplexityCount),
      'count',
    ),
    metricInput('highComplexityRatio', currentRatio, highRatioOf(baseline), 'ratio'),
    metricInput(
      'cognitiveSum',
      pickPoint(
        current,
        (point) => point.cognitiveSum,
        numberValue(recordOf(complexity['cognitive'])['sum']),
      ),
      baselinePoint(baseline, (point) => point.cognitiveSum),
      'count',
    ),
    metricInput(
      'maxNestingDepth',
      pickPoint(
        current,
        (point) => point.maxNestingDepth,
        numberValue(complexity['maxNestingDepth']),
      ),
      baselinePoint(baseline, (point) => point.maxNestingDepth),
      'count',
    ),
    metricInput('gini', numberValue(concentration['gini']), null, 'gini'),
    metricInput(
      'decouplingScore',
      pickPoint(current, (point) => point.decouplingScore, numberValue(decoupling['score'])),
      baselinePoint(baseline, (point) => point.decouplingScore),
      'score',
    ),
  ]
  return inputs.map((input) => ({
    key: input.key,
    labelKey: input.labelKey,
    current: metricText(input.current, input.kind),
    baseline: metricText(input.baseline, input.kind),
    delta: metricDelta(input.current, input.baseline, input.kind),
  }))
}

function localComparison(t: Translator, view: P1View) {
  const series = view.series
  const current = series.at(-1)
  const baseline = series.length > 1 ? series[series.length - 2] : undefined
  return h(
    'div',
    { 'data-p1-comparison': 'true' },
    h(
      'p',
      { className: 'flb-arch-identity' },
      current === undefined
        ? null
        : h('span', null, p1(t, 'local.currentCommit') + ' ', commitCode(current.commit)),
      baseline === undefined
        ? h('span', null, p1(t, 'local.noBaseline'))
        : h('span', null, p1(t, 'local.baselineCommit') + ' ', commitCode(baseline.commit)),
      h('span', null, p1(t, 'local.baselineNote')),
    ),
    dataTable(
      [
        { label: p1(t, 'local.metric'), head: true },
        { label: p1(t, 'local.current') },
        { label: p1(t, 'local.baseline') },
        { label: p1(t, 'local.delta') },
      ],
      localMetrics(view).map((metric) => ({
        key: metric.key,
        attrs: { 'data-p1-metric': metric.key },
        cells: [t(metric.labelKey), metric.current, metric.baseline, metric.delta],
      })),
      {
        className: 'flb-rel-table flb-arch-comparison',
        'aria-label': p1(t, 'local.title'),
      },
    ),
    h('p', { className: 'flb-rel-note' }, p1(t, 'local.giniNote')),
    h('p', { className: 'flb-rel-note' }, p1(t, 'local.decouplingNote')),
  )
}

function seriesTrend(t: Translator, view: P1View) {
  if (view.series.length === 0)
    return h('p', { className: 'flb-rel-empty' }, p1(t, 'local.trendEmpty'))
  return h(
    'details',
    { className: 'flb-rel-trend-table', 'data-p1-trend': 'true' },
    h(
      'summary',
      null,
      p1(t, 'local.trend') + ' · ' + p1(t, 'local.trendCount', { count: view.series.length }),
    ),
    dataTable(
      [
        { label: p1(t, 'local.trendCommit'), head: true },
        { label: p1(t, 'local.trendTime') },
        { label: p1(t, 'local.trendCc') },
        { label: p1(t, 'local.trendHigh') },
        { label: p1(t, 'local.trendDecoupling') },
        { label: p1(t, 'local.trendActive') },
        { label: p1(t, 'local.trendNew') },
      ],
      [...view.series].reverse().map((point: P1SeriesPoint) => ({
        key: point.commit,
        attrs: { 'data-p1-series-commit': point.commit },
        cells: [
          commitCode(point.commit),
          formatMoment(point.committedAt),
          String(point.cyclomaticSum),
          String(point.highComplexityCount),
          fixedText(point.decouplingScore, 4),
          numberText(point.riskActive),
          numberText(point.riskNew),
        ],
      })),
    ),
  )
}

interface LayerRow {
  readonly layer: string
  readonly fileCount: number | null
  readonly functionCount: number | null
  readonly sloc: number | null
  readonly cyclomaticSum: number | null
  readonly cyclomaticMax: number | null
  readonly cognitiveSum: number | null
  readonly maxNestingDepth: number | null
  readonly highCount: number | null
  readonly highRatio: number | null
  readonly hugeCount: number | null
  readonly hugeRatio: number | null
}

function layerRowOf(value: unknown): LayerRow {
  const row = recordOf(value)
  const cyclomatic = recordOf(row['cyclomatic'])
  const cognitive = recordOf(row['cognitive'])
  const high = recordOf(row['highComplexity'])
  const huge = recordOf(row['hugeFunctions'])
  return {
    layer: textValue(row['layer']),
    fileCount: numberValue(row['fileCount']),
    functionCount: numberValue(row['functionCount']),
    sloc: numberValue(row['sloc']),
    cyclomaticSum: numberValue(cyclomatic['sum']),
    cyclomaticMax: numberValue(cyclomatic['max']),
    cognitiveSum: numberValue(cognitive['sum']),
    maxNestingDepth: numberValue(row['maxNestingDepth']),
    highCount: numberValue(high['count']),
    highRatio: numberValue(high['ratio']),
    hugeCount: numberValue(huge['count']),
    hugeRatio: numberValue(huge['ratio']),
  }
}

function layerRows(view: P1View): readonly LayerRow[] {
  const rows = listOf(recordOf(view.complexity)['layers']).map(layerRowOf)
  const order = view.layerOrder
  const rank = (layer: string): number => {
    const index = order.indexOf(layer)
    return index < 0 ? order.length : index
  }
  return [...rows].sort(
    (left, right) => rank(left.layer) - rank(right.layer) || left.layer.localeCompare(right.layer),
  )
}

function layerDistribution(t: Translator, view: P1View) {
  const rows = layerRows(view)
  const title = h('h5', null, p1(t, 'local.layers'))
  if (rows.length === 0)
    return h(
      'section',
      { 'data-p1-layers': 'true' },
      title,
      h('p', { className: 'flb-rel-empty' }, p1(t, 'local.layersEmpty')),
    )
  return h(
    'section',
    { 'data-p1-layers': 'true' },
    title,
    dataTable(
      [
        { label: p1(t, 'local.layer'), head: true },
        { label: p1(t, 'local.files') },
        { label: p1(t, 'local.layerFunctions') },
        { label: p1(t, 'local.slocShort') },
        { label: p1(t, 'local.ccSumCol') },
        { label: p1(t, 'local.ccMaxCol') },
        { label: p1(t, 'local.highCountCol') },
        { label: p1(t, 'local.highRatio') },
        { label: p1(t, 'local.cognitiveSumShort') },
        { label: p1(t, 'local.maxNestingShort') },
        { label: p1(t, 'local.hugeFunctions') },
      ],
      rows.map((row) => ({
        key: row.layer,
        attrs: { 'data-p1-layer': row.layer },
        cells: [
          row.layer,
          numberText(row.fileCount),
          numberText(row.functionCount),
          numberText(row.sloc),
          numberText(row.cyclomaticSum),
          numberText(row.cyclomaticMax),
          numberText(row.highCount),
          percentText(row.highRatio),
          numberText(row.cognitiveSum),
          numberText(row.maxNestingDepth),
          numberText(row.hugeCount) + ' / ' + percentText(row.hugeRatio),
        ],
      })),
    ),
  )
}

function topFilesOf(view: P1View): readonly P1FileRow[] {
  return [...view.files].sort(
    (left, right) =>
      right.cyclomaticSum - left.cyclomaticSum || left.path.localeCompare(right.path),
  )
}

function functionsByPath(view: P1View): ReadonlyMap<string, readonly P1FunctionRow[]> {
  const grouped = new Map<string, P1FunctionRow[]>()
  for (const row of view.functions) {
    const list = grouped.get(row.path)
    if (list === undefined) grouped.set(row.path, [row])
    else list.push(row)
  }
  for (const list of grouped.values())
    list.sort(
      (left, right) =>
        right.cyclomatic - left.cyclomatic ||
        right.cognitive - left.cognitive ||
        left.startLine - right.startLine,
    )
  return grouped
}

function functionTable(t: Translator, path: string, functions: readonly P1FunctionRow[]) {
  return dataTable(
    [
      { label: p1(t, 'local.functionName'), head: true },
      { label: p1(t, 'local.functionKind') },
      { label: p1(t, 'local.functionLine') },
      { label: p1(t, 'local.functionSloc') },
      { label: p1(t, 'local.functionCc') },
      { label: p1(t, 'local.functionCognitive') },
      { label: p1(t, 'local.functionNesting') },
      { label: p1(t, 'local.functionParams') },
      { label: p1(t, 'local.functionBranches') },
      { label: p1(t, 'local.functionReturns') },
      { label: p1(t, 'local.functionTryCatch') },
      { label: p1(t, 'local.functionCalls') },
      { label: p1(t, 'local.functionMutations') },
    ],
    functions.map((fn) => ({
      key: fn.path + ':' + String(fn.ordinal),
      attrs: { 'data-p1-function': fn.name, 'data-p1-function-line': String(fn.startLine) },
      cells: [
        fn.name,
        fn.kind,
        String(fn.startLine),
        String(fn.sloc),
        String(fn.cyclomatic),
        String(fn.cognitive),
        String(fn.maxNesting),
        String(fn.parameterCount),
        String(fn.conditionalBranches),
        String(fn.returnPaths),
        String(fn.tryCatch),
        String(fn.directCalls),
        String(fn.stateMutations),
      ],
    })),
    { 'data-p1-function-table': path },
  )
}

function fileFunctions(t: Translator, path: string, functions: readonly P1FunctionRow[]) {
  if (functions.length === 0)
    return h('p', { className: 'flb-rel-note' }, p1(t, 'local.functionsNone'))
  return h(
    'details',
    { className: 'flb-arch-guide', 'data-p1-functions': path },
    h('summary', null, p1(t, 'local.functionsDrilldown', { count: functions.length })),
    functionTable(t, path, functions),
  )
}

function usePage(t: Translator, total: number) {
  const [index, change] = ReactRuntime.useState(0)
  const pages = Math.max(1, Math.ceil(total / TOP_FILE_LIMIT))
  const current = Math.min(index, pages - 1)
  const zh = t('reliability.architecture.catalogLanguage') === 'zh'
  const buttons =
    pages === 1
      ? null
      : h(
          'div',
          { className: 'flb-card-actions' },
          h(
            'button',
            {
              type: 'button',
              className: 'flb-refresh',
              disabled: current === 0,
              onClick: () => change(current - 1),
            },
            zh ? '上一页' : 'Previous',
          ),
          h('span', null, current + 1 + ' / ' + pages + ' · ' + total),
          h(
            'button',
            {
              type: 'button',
              className: 'flb-refresh',
              disabled: current + 1 === pages,
              onClick: () => change(current + 1),
            },
            zh ? '下一页' : 'Next',
          ),
        )
  return { start: current * TOP_FILE_LIMIT, buttons, reset: () => change(0) }
}

function useSearch(t: Translator, label: string) {
  const [query, set] = ReactRuntime.useState('')
  const placeholder =
    t('reliability.architecture.catalogLanguage') === 'zh' ? '搜索' + label : 'Search'
  return {
    query: query.trim().toLowerCase(),
    field: (reset: () => void) =>
      h('input', {
        type: 'search',
        placeholder,
        'aria-label': placeholder,
        onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
          set(e.currentTarget.value)
          reset()
        },
        value: query,
      }),
  }
}

function topFilesTable(t: Translator, view: P1View) {
  const search = useSearch(t, '文件、架构层或函数')
  const grouped = functionsByPath(view)
  const matches = topFilesOf(view).filter(
    (row) =>
      !search.query ||
      [row.path, row.layer, ...(grouped.get(row.path) ?? []).map((fn) => fn.name)].some((name) =>
        (name ?? '').toLowerCase().includes(search.query),
      ),
  )
  const page = usePage(t, matches.length)
  const rows = matches.slice(page.start, page.start + TOP_FILE_LIMIT)
  const controls = h(
    'div',
    { className: 'flb-arch-controls' },
    search.field(page.reset),
    page.buttons,
  )
  const title = h('h5', null, p1(t, 'local.topFiles'))
  if (rows.length === 0)
    return h(
      'section',
      { 'data-p1-files': 'true' },
      title,
      controls,
      h('p', { className: 'flb-rel-empty' }, p1(t, 'local.filesEmpty')),
    )
  const bodyRows: RowSpec[] = rows.flatMap((row) => {
    const functions = grouped.get(row.path) ?? []
    return [
      {
        key: row.path,
        attrs: { 'data-p1-file': row.path },
        cells: [
          row.path,
          row.layer ?? '—',
          String(row.sloc),
          String(row.functionCount),
          String(row.cyclomaticSum),
          numberText(row.cyclomaticMax),
          String(row.cognitiveSum),
          String(row.highComplexityCount),
          numberText(row.fanIn),
          numberText(row.fanOut),
          numberText(row.transitiveImpactedFiles),
        ],
      },
      {
        key: row.path + ':functions',
        raw: h('td', { colSpan: 11 }, fileFunctions(t, row.path, functions)),
      },
    ]
  })
  return h(
    'section',
    { 'data-p1-files': 'true' },
    title,
    controls,
    h('p', { className: 'flb-rel-note' }, p1(t, 'local.topFilesNote')),
    dataTable(
      [
        { label: p1(t, 'local.file'), head: true },
        { label: p1(t, 'local.layerCol') },
        { label: p1(t, 'local.slocShort') },
        { label: p1(t, 'local.fileFunctions') },
        { label: p1(t, 'local.ccSumCol') },
        { label: p1(t, 'local.ccMaxCol') },
        { label: p1(t, 'local.cognitiveCol') },
        { label: p1(t, 'local.highCountCol') },
        { label: p1(t, 'local.fanIn') },
        { label: p1(t, 'local.fanOut') },
        { label: p1(t, 'local.transitiveImpact') },
      ],
      bodyRows,
    ),
    h('p', { className: 'flb-rel-note' }, p1(t, 'local.functionsScope')),
  )
}

const RISK_STATUS_KEYS: Readonly<Record<string, string>> = {
  new: 'reliability.architecture.p1.risk.status.new',
  persisting: 'reliability.architecture.p1.risk.status.persisting',
  resolved: 'reliability.architecture.p1.risk.status.resolved',
  reappeared: 'reliability.architecture.p1.risk.status.reappeared',
}

function riskStatusLabel(t: Translator, status: string): string {
  const zh = t('reliability.architecture.catalogLanguage') === 'zh'
  if (status === 'observed') return zh ? '起点已见' : 'Present at start'
  if (status === 'incomparable') return zh ? '不可比' : 'Incomparable'
  const key = RISK_STATUS_KEYS[status]
  return key === undefined ? status : t(key)
}

function riskTone(status: string): string {
  if (status === 'new') return 'warn'
  if (status === 'resolved') return 'success'
  if (status === 'reappeared') return 'error'
  return 'idle'
}

function commitNodes(commits: readonly unknown[]) {
  return commits.map((commit, index) => {
    const sha = typeof commit === 'string' ? commit : textValue(recordOf(commit)['sha'])
    return sha === ''
      ? h('code', { key: index }, String(JSON.stringify(commit)))
      : h('code', { key: index, title: sha }, shortCommitId(sha))
  })
}

function functionRefNodes(functions: readonly unknown[]) {
  return functions.map((item, index) => {
    if (typeof item === 'string') return h('code', { key: index }, item)
    const row = recordOf(item)
    const file = textValue(row['file'])
    const name = textValue(row['name'])
    const line = numberValue(row['line'])
    const prefix = file === '' ? '' : file + ':'
    const suffix = line === null ? '' : String(line) + ' '
    return h('code', { key: index }, prefix + suffix + name)
  })
}

function riskRow(t: Translator, risk: P1RiskRow) {
  return h(
    'article',
    {
      key: risk.id,
      className: 'flb-arch-observed-row',
      'data-p1-risk': risk.id,
      'data-p1-risk-status': risk.status,
      'data-p1-risk-classification': risk.classification,
    },
    h(
      'header',
      null,
      h('strong', null, risk.kind),
      h(Chip, { tone: 'warn' }, p1(t, 'risk.label')),
      h(Chip, { tone: riskTone(risk.status) }, riskStatusLabel(t, risk.status)),
      h('code', { title: risk.detectionObject }, risk.detectionObject),
    ),
    metricGrid([
      grid(
        'confidence',
        p1(t, 'risk.confidence'),
        (risk.confidence.min * 100).toFixed(0) +
          '%–' +
          (risk.confidence.max * 100).toFixed(0) +
          '%',
      ),
      grid('sustained', p1(t, 'risk.sustained'), String(risk.sustainedCommitCount)),
      grid('firstSeen', p1(t, 'risk.firstSeen'), formatMoment(risk.firstSeen)),
      grid('lastSeen', p1(t, 'risk.lastSeen'), formatMoment(risk.lastSeen)),
    ]),
    metaLine(p1(t, 'risk.condition'), h('code', null, risk.condition)),
    metaLine(p1(t, 'risk.files'), risk.files.length === 0 ? '—' : risk.files.join(', ')),
    metaLine(
      p1(t, 'risk.functions'),
      risk.functions.length === 0 ? '—' : functionRefNodes(risk.functions),
    ),
    metaLine(p1(t, 'risk.commits'), risk.commits.length === 0 ? '—' : commitNodes(risk.commits)),
    metaLine(
      p1(t, 'risk.falsePositives'),
      risk.falsePositiveReasons.length === 0 ? '—' : risk.falsePositiveReasons.join('；'),
    ),
    h(
      'details',
      { className: 'flb-arch-guide' },
      h('summary', null, p1(t, 'risk.evidence')),
      h('p', { className: 'flb-rel-note' }, evidenceText(risk.evidence)),
      h(
        'pre',
        { style: { whiteSpace: 'pre-wrap' } },
        String(JSON.stringify(risk.evidence, null, 2)),
      ),
    ),
  )
}

function riskSection(t: Translator, view: P1View) {
  const search = useSearch(t, '风险、状态或文件')
  const matches = view.risks.filter((row) =>
    [row.kind, row.status, row.detectionObject, row.condition].some((value) =>
      value.toLowerCase().includes(search.query),
    ),
  )
  const page = usePage(t, matches.length)
  return h(
    'section',
    { 'data-p1-risks': 'true' },
    h('h5', null, p1(t, 'risk.title')),
    h('p', { className: 'flb-arch-notice' }, p1(t, 'risk.note')),
    h(
      'p',
      { className: 'flb-rel-note' },
      p1(t, 'risk.total', { count: view.riskTotal }),
      view.risks.length < view.riskTotal
        ? ' · ' +
            p1(t, 'risk.shown', {
              shown: view.risks.length,
              total: view.riskTotal,
            })
        : '',
    ),
    h('div', { className: 'flb-arch-controls' }, search.field(page.reset), page.buttons),
    matches.length === 0
      ? h('p', { className: 'flb-rel-empty' }, p1(t, 'risk.none'))
      : matches.slice(page.start, page.start + TOP_FILE_LIMIT).map((risk) => riskRow(t, risk)),
  )
}

interface DecouplingModuleRow {
  readonly id: string
  readonly kind: string
  readonly layers: readonly string[]
  readonly fileCount: number | null
  readonly scoreContribution: number | null
  readonly penaltyContribution: number | null
  readonly penaltyShare: number | null
}

interface DecouplingSummary {
  readonly status: string
  readonly score: number | null
  readonly penalty: number | null
  readonly layerOrder: readonly string[]
  readonly boundaryShare: number | null
  readonly upwardShare: number | null
  readonly cyclicShare: number | null
  readonly files: number | null
  readonly edges: number | null
  readonly modules: readonly DecouplingModuleRow[]
  readonly reasons: readonly string[]
}

function decouplingModuleOf(value: unknown): DecouplingModuleRow {
  const row = recordOf(value)
  const files = listOf(row['files'])
  return {
    id: textValue(row['id']),
    kind: textValue(row['kind']),
    layers: stringList(row['layers']),
    fileCount: Array.isArray(row['files']) ? files.length : null,
    scoreContribution: numberValue(row['scoreContribution']),
    penaltyContribution: numberValue(row['penaltyContribution']),
    penaltyShare: numberValue(row['penaltyShare']),
  }
}

function decouplingSummary(view: P1View): DecouplingSummary {
  const raw = recordOf(view.decoupling)
  const components = recordOf(raw['components'])
  const counts = recordOf(raw['counts'])
  const rawOrder = stringList(raw['layerOrder'])
  return {
    status: textValue(raw['status']),
    score: numberValue(raw['score']),
    penalty: numberValue(raw['penalty']),
    layerOrder: view.layerOrder.length > 0 ? view.layerOrder : rawOrder,
    boundaryShare: numberValue(components['boundaryCrossingShare']),
    upwardShare: numberValue(components['upwardLayerShare']),
    cyclicShare: numberValue(components['cyclicFileShare']),
    files: numberValue(counts['files']),
    edges: numberValue(counts['edges']),
    modules: listOf(raw['modules']).map(decouplingModuleOf),
    reasons: stringList(raw['reasons']),
  }
}

const DECOUPLING_STATUS_KEYS: Readonly<Record<string, string>> = {
  measured: 'reliability.architecture.p1.decoupling.status.measured',
  'empty-graph': 'reliability.architecture.p1.decoupling.status.empty-graph',
  'incomplete-graph': 'reliability.architecture.p1.decoupling.status.incomplete-graph',
}

function decouplingStatusLabel(t: Translator, status: string): string {
  const key = DECOUPLING_STATUS_KEYS[status]
  return key === undefined ? status : t(key)
}

function decouplingSection(t: Translator, view: P1View) {
  const summary = decouplingSummary(view)
  return h(
    'section',
    { 'data-p1-decoupling': 'true' },
    h('h5', null, p1(t, 'decoupling.title')),
    h('p', { className: 'flb-arch-notice' }, p1(t, 'decoupling.note')),
    metricGrid([
      grid('score', p1(t, 'decoupling.score'), fixedText(summary.score, 4)),
      grid('penalty', p1(t, 'decoupling.penalty'), fixedText(summary.penalty, 4)),
      grid('status', p1(t, 'decoupling.status'), decouplingStatusLabel(t, summary.status)),
      grid('boundary', p1(t, 'decoupling.boundaryShare'), percentText(summary.boundaryShare)),
      grid('upward', p1(t, 'decoupling.upwardShare'), percentText(summary.upwardShare)),
      grid('cyclic', p1(t, 'decoupling.cyclicShare'), percentText(summary.cyclicShare)),
    ]),
    h(
      'p',
      { className: 'flb-arch-observed-meta' },
      p1(t, 'decoupling.counts', {
        files: numberText(summary.files),
        edges: numberText(summary.edges),
      }),
    ),
    metaLine(
      p1(t, 'decoupling.layerOrder'),
      summary.layerOrder.length === 0 ? '—' : h('code', null, summary.layerOrder.join(' → ')),
    ),
    h('p', { className: 'flb-rel-note' }, p1(t, 'decoupling.modulesNote')),
    summary.reasons.length === 0
      ? null
      : metaLine(p1(t, 'decoupling.reasons'), summary.reasons.join(', ')),
    summary.modules.length === 0
      ? h('p', { className: 'flb-rel-empty' }, p1(t, 'decoupling.modulesEmpty'))
      : dataTable(
          [
            { label: p1(t, 'decoupling.module'), head: true },
            { label: p1(t, 'decoupling.moduleKind') },
            { label: p1(t, 'decoupling.moduleLayers') },
            { label: p1(t, 'decoupling.moduleFiles') },
            { label: p1(t, 'decoupling.scoreContribution') },
            { label: p1(t, 'decoupling.penaltyContribution') },
            { label: p1(t, 'decoupling.penaltyShare') },
          ],
          summary.modules.map((module) => ({
            key: module.id,
            attrs: { 'data-p1-decoupling-module': module.id },
            cells: [
              module.id,
              module.kind,
              module.layers.length === 0 ? '—' : module.layers.join(' → '),
              numberText(module.fileCount),
              fixedText(module.scoreContribution, 4),
              fixedText(module.penaltyContribution, 4),
              percentText(module.penaltyShare),
            ],
          })),
        ),
  )
}

const SEMANTIC_COUNT_KEYS = [
  'formal',
  'candidates',
  'confirmedFormal',
  'ruleDeclared',
  'gitHistoryCandidates',
  'sourceInferenceCandidates',
  'stale',
  'unconfirmed',
  'testCoverage',
] as const

const SEMANTIC_READING_KEYS = [
  'componentsPerCapability',
  'productionFilesPerCapability',
  'capabilitiesPerComponent',
  'implementationLocationsPerRule',
  'rulesPerFile',
  'capabilitySemanticCohesion',
  'responsibilityConcentration',
  'responsibilitySpread',
  'unmappedProductionFileRatio',
  'requirementsWithoutImplementationReferenceRatio',
  'ruleTestCoverageRatio',
] as const

const SEMANTIC_GAP_KEYS = [
  'requirementsWithoutImplementationReference',
  'rulesWithoutTestCoverage',
  'rulesWithoutImplementation',
  'staleMappingIds',
  'unconfirmedMappingIds',
  'unmappedProductionFiles',
] as const

interface SemanticReading {
  readonly key: string
  readonly value: number | null
  readonly numerator: number | null
  readonly denominator: number | null
  readonly state: string | null
  readonly reason: string | null
}

function semanticReadingOf(key: string, value: unknown): SemanticReading {
  const row = recordOf(value)
  return {
    key,
    value: numberValue(row['value']),
    numerator: numberValue(row['numerator']),
    denominator: numberValue(row['denominator']),
    state: textOrNull(row['state']),
    reason: textOrNull(row['reason']),
  }
}

function semanticReadings(raw: unknown): readonly SemanticReading[] {
  const record = recordOf(raw)
  const keys: string[] = [...SEMANTIC_READING_KEYS]
  for (const key of Object.keys(record)) if (!keys.includes(key)) keys.push(key)
  return keys
    .filter((key) => record[key] !== undefined)
    .map((key) => semanticReadingOf(key, record[key]))
}

function semanticEntries(
  raw: unknown,
  keys: readonly string[],
): readonly { key: string; count: number | null }[] {
  const record = recordOf(raw)
  return keys.map((key) => ({ key, count: numberValue(record[key]) }))
}

function candidateList(t: Translator, items: readonly unknown[]) {
  if (!items.length) return null
  const zh = t('reliability.architecture.catalogLanguage') === 'zh'
  return h(
    'details',
    { className: 'flb-arch-guide', 'data-p1-citations': true },
    h('summary', null, zh ? '待复核的需求与文件关系' : 'Review requirement and file candidates'),
    h(
      'p',
      null,
      zh
        ? '需求引用的提交改动了这些文件。请核对具体职责。'
        : 'These files changed in cited commits. Check responsibility before confirmation.',
    ),
    h(
      'ul',
      null,
      items.map((entry, index) => {
        const item = recordOf(entry)
        return h(
          'li',
          { key: index },
          h('strong', null, textValue(recordOf(item['from'])['id'])),
          ' · ',
          textValue(recordOf(item['to'])['path']),
          ...stringList(item['evidence']).map((value) =>
            h(
              'div',
              { key: value, style: { overflowWrap: 'anywhere' } },
              value.startsWith('git-history:citation:')
                ? h('code', { title: value.slice(21) }, shortCommitId(value.slice(21)))
                : value,
            ),
          ),
        )
      }),
    ),
  )
}

function semanticReviewControl(
  view: P1View,
  reader: Reader | undefined,
  formalCount: number | null,
  zh: boolean,
) {
  if (!reader || view.head === null) return null
  if ((view.semantic?.candidates?.length ?? 0) === 0 && (formalCount ?? 0) === 0) return null
  return h(SemanticReview, { reader, commit: view.head, zh })
}

function formalReadings(t: Translator, readings: readonly SemanticReading[]) {
  return h(
    'div',
    null,
    h('h6', null, p1(t, 'semantic.formalReadings')),
    readings.length === 0
      ? h('p', { className: 'flb-rel-empty' }, p1(t, 'semantic.empty'))
      : dataTable(
          [
            { label: p1(t, 'semantic.reading'), head: true },
            { label: p1(t, 'semantic.value') },
            { label: p1(t, 'semantic.numeratorDenominator') },
            { label: p1(t, 'semantic.reason') },
          ],
          readings.map((reading) => ({
            key: reading.key,
            attrs: { 'data-p1-semantic-reading': reading.key },
            cells: [
              p1(t, 'semantic.formalReading.' + reading.key),
              compactNumber(reading.value),
              (reading.numerator === null ? '—' : String(reading.numerator)) +
                ' / ' +
                (reading.denominator === null ? '—' : String(reading.denominator)),
              reading.reason ?? reading.state ?? '—',
            ],
          })),
        ),
  )
}

function semanticSection(t: Translator, view: P1View, reader?: Reader) {
  const semantic = view.semantic
  if (semantic === null)
    return h(
      'section',
      { 'data-p1-semantic': 'true' },
      h('h5', null, p1(t, 'semantic.title')),
      h('p', { className: 'flb-rel-empty' }, p1(t, 'semantic.empty')),
    )
  const zh = t('reliability.architecture.catalogLanguage') === 'zh'
  const counts = semanticEntries(semantic.counts, SEMANTIC_COUNT_KEYS)
  const formalCount = counts.find((entry) => entry.key === 'formal')?.count ?? null
  const readings = semanticReadings(semantic.formalSummary)
  const gaps = semanticEntries(semantic.gaps, SEMANTIC_GAP_KEYS)
  return h(
    'section',
    { 'data-p1-semantic': 'true' },
    h('h5', null, p1(t, 'semantic.title')),
    formalCount === 0
      ? h(
          'p',
          { className: 'flb-arch-notice', 'data-p1-semantic-no-formal': 'true' },
          p1(t, 'semantic.noFormal'),
        )
      : null,
    metricGrid(
      counts.map((entry) =>
        grid(entry.key, p1(t, 'semantic.' + entry.key), numberText(entry.count), {
          'data-p1-semantic-count': entry.key,
        }),
      ),
    ),
    candidateList(t, semantic.candidates ?? []),
    semanticReviewControl(view, reader, formalCount, zh),
    cohesionPanel(zh, semantic.capabilities),
    ruleTestPanel(zh, semantic.testCoverage),
    formalReadings(t, readings),
    h('h6', null, p1(t, 'semantic.gaps')),
    metricGrid(
      gaps.map((gap) =>
        grid(gap.key, p1(t, 'semantic.gap.' + gap.key), numberText(gap.count), {
          'data-p1-semantic-gap': gap.key,
        }),
      ),
    ),
    semantic.diagnostics.length === 0
      ? null
      : h(
          'details',
          { className: 'flb-arch-guide' },
          h('summary', null, p1(t, 'semantic.diagnostics')),
          h(
            'ul',
            null,
            semantic.diagnostics.map((line, index) => h('li', { key: index }, line)),
          ),
        ),
  )
}

function p1Meta(t: Translator, view: P1View) {
  return h(
    'div',
    { className: 'flb-arch-identity' },
    view.head === null
      ? null
      : h(
          'span',
          null,
          p1(t, 'meta.head') + ' ',
          h('code', { title: view.head }, shortCommitId(view.head)),
        ),
    view.generatedAt === null
      ? null
      : h('span', null, p1(t, 'meta.generatedAt') + ' ' + formatMoment(view.generatedAt)),
    view.algorithmVersion === null
      ? null
      : h('span', null, p1(t, 'meta.algorithm') + ' ' + view.algorithmVersion),
  )
}

interface HotspotRow {
  readonly rank: number
  readonly path: string
  readonly modificationFrequency: number | null
  readonly codeChurn: number | null
  readonly complexityGrowth: number | null
  readonly transitiveImpactGrowth: number | null
  readonly coChangeCount: number | null
  readonly highFrequency: boolean
  readonly highComplexity: boolean
  readonly highPropagation: boolean
  readonly highFrequencyHighComplexity: boolean
  readonly highFrequencyHighPropagation: boolean
  readonly addedInWindow: boolean
  readonly deletedAtEnd: boolean
}

function hotspotOf(value: unknown, index: number): HotspotRow {
  const row = recordOf(value)
  return {
    rank: numberValue(row['rank']) ?? index + 1,
    path: textValue(row['path']),
    modificationFrequency: numberValue(row['modificationFrequency']),
    codeChurn: numberValue(row['codeChurn']),
    complexityGrowth: numberValue(row['complexityGrowth']),
    transitiveImpactGrowth: numberValue(row['transitiveImpactGrowth']),
    coChangeCount: numberValue(row['coChangeCount']),
    highFrequency: boolValue(row['highFrequency']),
    highComplexity: boolValue(row['highComplexity']),
    highPropagation: boolValue(row['highPropagation']),
    highFrequencyHighComplexity: boolValue(row['highFrequencyHighComplexity']),
    highFrequencyHighPropagation: boolValue(row['highFrequencyHighPropagation']),
    addedInWindow: boolValue(row['addedInWindow']),
    deletedAtEnd: boolValue(row['deletedAtEnd']),
  }
}

interface CoChangeRow {
  readonly left: string
  readonly right: string
  readonly coChangeCount: number | null
  readonly leftGivenRight: number | null
  readonly rightGivenLeft: number | null
  readonly jaccard: number | null
  readonly support: number | null
  readonly crossComponent: boolean | null
}

function coChangeOf(value: unknown): CoChangeRow {
  const row = recordOf(value)
  return {
    left: textValue(row['left']),
    right: textValue(row['right']),
    coChangeCount: numberValue(row['coChangeCount']),
    leftGivenRight: numberValue(row['conditionalProbabilityLeftGivenRight']),
    rightGivenLeft: numberValue(row['conditionalProbabilityRightGivenLeft']),
    jaccard: numberValue(row['jaccard']),
    support: numberValue(row['support']),
    crossComponent: triState(row['crossComponent']),
  }
}

interface BreakdownPart {
  readonly changeCount: number | null
  readonly commitCount: number | null
  readonly fileCount: number | null
  readonly added: number | null
  readonly removed: number | null
}

function breakdownPartOf(value: unknown): BreakdownPart {
  const row = recordOf(value)
  return {
    changeCount: numberValue(row['changeCount']),
    commitCount: numberValue(row['commitCount']),
    fileCount: numberValue(row['fileCount']),
    added: numberValue(row['added']),
    removed: numberValue(row['removed']),
  }
}

interface BreakdownView {
  readonly production: BreakdownPart | null
  readonly formattingOnly: BreakdownPart | null
  readonly excluded: readonly { key: string; part: BreakdownPart }[]
  readonly operations: readonly { key: string; part: BreakdownPart }[]
  readonly note: string
}

const EXCLUDED_ORDER = ['test', 'build', 'generated', 'docs', 'other'] as const
const OPERATION_ORDER = ['add', 'modify', 'delete', 'rename', 'move'] as const

function sortedEntries(
  raw: unknown,
  order: readonly string[],
): readonly { key: string; part: BreakdownPart }[] {
  const record = recordOf(raw)
  const keys = Object.keys(record).sort((left, right) => {
    const leftIndex = order.indexOf(left)
    const rightIndex = order.indexOf(right)
    const leftRank = leftIndex < 0 ? order.length : leftIndex
    const rightRank = rightIndex < 0 ? order.length : rightIndex
    return leftRank - rightRank || left.localeCompare(right)
  })
  return keys.map((key) => ({ key, part: breakdownPartOf(record[key]) }))
}

function breakdownOf(raw: unknown): BreakdownView {
  const record = recordOf(raw)
  return {
    production: record['production'] === undefined ? null : breakdownPartOf(record['production']),
    formattingOnly:
      record['formattingOnly'] === undefined ? null : breakdownPartOf(record['formattingOnly']),
    excluded: sortedEntries(record['excluded'], EXCLUDED_ORDER),
    operations: sortedEntries(record['operations'], OPERATION_ORDER),
    note: textValue(record['note']),
  }
}

function breakdownCounts(t: Translator, part: BreakdownPart) {
  return p1(t, 'evolution.productionCounts', {
    changes: numberText(part.changeCount),
    commits: numberText(part.commitCount),
    files: numberText(part.fileCount),
    added: numberText(part.added),
    removed: numberText(part.removed),
  })
}

function exclusionsBlock(t: Translator, window: P1WindowView) {
  const breakdown = breakdownOf(window.changeBreakdown)
  return h(
    'div',
    { 'data-p1-exclusions': 'true' },
    h(
      'p',
      { className: 'flb-arch-observed-meta' },
      h('strong', null, p1(t, 'evolution.exclusions')),
    ),
    breakdown.production === null
      ? null
      : metaLine(p1(t, 'evolution.production') + ' · ', breakdownCounts(t, breakdown.production)),
    breakdown.formattingOnly === null
      ? null
      : metaLine(
          p1(t, 'evolution.formattingOnly') + ' · ',
          breakdownCounts(t, breakdown.formattingOnly),
        ),
    breakdown.excluded.length === 0
      ? null
      : h(
          'ul',
          null,
          breakdown.excluded.map((entry) =>
            h(
              'li',
              { key: entry.key, 'data-p1-excluded': entry.key },
              p1(t, 'evolution.excludedClass', {
                label: p1(t, 'evolution.excluded.' + entry.key),
              }) +
                ' · ' +
                numberText(entry.part.changeCount) +
                ' / ' +
                numberText(entry.part.commitCount) +
                ' / ' +
                numberText(entry.part.fileCount),
            ),
          ),
        ),
    breakdown.operations.length === 0
      ? null
      : metaLine(
          p1(t, 'evolution.operations') + ' · ',
          breakdown.operations
            .map(
              (entry) =>
                p1(t, 'evolution.operation.' + entry.key) +
                ' ' +
                numberText(entry.part.changeCount),
            )
            .join(' · '),
        ),
    breakdown.note === '' ? null : h('p', { className: 'flb-rel-note' }, breakdown.note),
  )
}

function hotspotFlags(t: Translator, row: HotspotRow) {
  const flags: readonly (readonly [boolean, string, string])[] = [
    [row.highFrequency, 'highFrequency', 'warn'],
    [row.highComplexity, 'highComplexity', 'warn'],
    [row.highPropagation, 'highPropagation', 'warn'],
    [row.highFrequencyHighComplexity, 'highFrequencyHighComplexity', 'error'],
    [row.highFrequencyHighPropagation, 'highFrequencyHighPropagation', 'error'],
    [row.addedInWindow, 'addedInWindow', 'idle'],
    [row.deletedAtEnd, 'deletedAtEnd', 'idle'],
  ]
  const visible = flags.filter(([on]) => on)
  if (visible.length === 0) return '—'
  return visible.map(([, key, tone]) => h(Chip, { key, tone }, p1(t, 'evolution.flag.' + key)))
}

function hotspotTable(t: Translator, window: P1WindowView) {
  const rows = window.topFiles.map(hotspotOf)
  const title = h('h5', null, p1(t, 'evolution.hotspots'))
  if (rows.length === 0)
    return h(
      'section',
      { 'data-p1-hotspots': 'true' },
      title,
      h('p', { className: 'flb-rel-empty' }, p1(t, 'evolution.hotspotsEmpty')),
    )
  return h(
    'section',
    { 'data-p1-hotspots': 'true' },
    title,
    h('p', { className: 'flb-rel-note' }, p1(t, 'evolution.nullNote')),
    dataTable(
      [
        { label: p1(t, 'evolution.hotspotRank') },
        { label: p1(t, 'evolution.hotspotPath'), head: true },
        { label: p1(t, 'evolution.modificationFrequency') },
        { label: p1(t, 'evolution.codeChurn') },
        { label: p1(t, 'evolution.complexityGrowth') },
        { label: p1(t, 'evolution.transitiveImpactGrowth') },
        { label: p1(t, 'evolution.coChangeCount') },
        { label: p1(t, 'evolution.flags') },
      ],
      rows.map((row) => ({
        key: row.path,
        attrs: { 'data-p1-hotspot': row.path },
        cells: [
          String(row.rank),
          row.path,
          numberText(row.modificationFrequency),
          numberText(row.codeChurn),
          numberText(row.complexityGrowth),
          numberText(row.transitiveImpactGrowth),
          numberText(row.coChangeCount),
          hotspotFlags(t, row),
        ],
      })),
    ),
  )
}

function coChangeTable(t: Translator, window: P1WindowView) {
  const rows = window.coChanges.map(coChangeOf)
  const title = h('h5', null, p1(t, 'evolution.coChanges'))
  if (rows.length === 0)
    return h(
      'section',
      { 'data-p1-cochanges': 'true' },
      title,
      h('p', { className: 'flb-rel-empty' }, p1(t, 'evolution.coChangesEmpty')),
    )
  return h(
    'section',
    { 'data-p1-cochanges': 'true' },
    title,
    dataTable(
      [
        { label: p1(t, 'evolution.coChangeLeft'), head: true },
        { label: p1(t, 'evolution.coChangeRight'), head: true },
        { label: p1(t, 'evolution.coChangeCount') },
        { label: p1(t, 'evolution.conditionalLeft') },
        { label: p1(t, 'evolution.conditionalRight') },
        { label: p1(t, 'evolution.jaccard') },
        { label: p1(t, 'evolution.support') },
        { label: p1(t, 'evolution.crossComponent') },
      ],
      rows.map((row, index) => ({
        key: row.left + ':' + row.right + ':' + String(index),
        attrs: { 'data-p1-cochange': row.left + '|' + row.right },
        cells: [
          row.left,
          row.right,
          numberText(row.coChangeCount),
          percentText(row.leftGivenRight),
          percentText(row.rightGivenLeft),
          percentText(row.jaccard),
          percentText(row.support),
          row.crossComponent === null
            ? p1(t, 'evolution.crossComponentUnknown')
            : t(
                row.crossComponent
                  ? 'reliability.architecture.p1.evolution.crossComponentYes'
                  : 'reliability.architecture.p1.evolution.crossComponentNo',
              ),
        ],
      })),
    ),
  )
}

interface ExposureRow {
  readonly rank: number
  readonly path: string
  readonly modificationFrequency: number | null
  readonly weight: number | null
  readonly impactedFileCount: number | null
  readonly exposure: number | null
  readonly highFrequency: boolean
  readonly highImpact: boolean | null
  readonly highFrequencyHighImpact: boolean
}

function exposureOf(value: unknown, index: number): ExposureRow {
  const row = recordOf(value)
  return {
    rank: numberValue(row['rank']) ?? index + 1,
    path: textValue(row['path']),
    modificationFrequency: numberValue(row['modificationFrequency']),
    weight: numberValue(row['weight']),
    impactedFileCount: numberValue(row['impactedFileCount']),
    exposure: numberValue(row['exposure']),
    highFrequency: boolValue(row['highFrequency']),
    highImpact: triState(row['highImpact']),
    highFrequencyHighImpact: boolValue(row['highFrequencyHighImpact']),
  }
}

function exposureFlags(t: Translator, row: ExposureRow) {
  const flags: readonly (readonly [boolean, string, string])[] = [
    [row.highFrequency, 'evolution.flag.highFrequency', 'warn'],
    [row.highImpact === true, 'evolution.highImpact', 'warn'],
    [row.highFrequencyHighImpact, 'evolution.flag.highFrequencyHighImpact', 'error'],
  ]
  const visible = flags.filter(([on]) => on)
  if (visible.length === 0) return '—'
  return visible.map(([, key, tone], index) => h(Chip, { key: index, tone }, p1(t, key)))
}

function exposureTable(t: Translator, rows: readonly ExposureRow[]) {
  if (rows.length === 0)
    return h('p', { className: 'flb-rel-empty' }, p1(t, 'evolution.topExposureEmpty'))
  return dataTable(
    [
      { label: p1(t, 'evolution.exposurePath'), head: true },
      { label: p1(t, 'evolution.modificationFrequency') },
      { label: p1(t, 'evolution.weight') },
      { label: p1(t, 'evolution.impacted') },
      { label: p1(t, 'evolution.exposure') },
      { label: p1(t, 'evolution.flags') },
    ],
    rows.map((row) => ({
      key: row.path,
      attrs: { 'data-p1-exposure': row.path },
      cells: [
        row.path,
        numberText(row.modificationFrequency),
        fixedText(row.weight, 4),
        numberText(row.impactedFileCount),
        fixedText(row.exposure, 2),
        exposureFlags(t, row),
      ],
    })),
  )
}

function missingReasons(
  t: Translator,
  reasons: readonly string[],
  labelKey: string,
  attribute: string,
) {
  if (reasons.length === 0) return null
  return h(
    'div',
    { className: 'flb-arch-observed-meta', ...{ [attribute]: 'true' } },
    h('p', null, p1(t, labelKey)),
    h(
      'ul',
      null,
      reasons.map((code) => h('li', { key: code }, h('code', null, code))),
    ),
  )
}

function propagationSection(t: Translator, view: P1View, selectedKey: string) {
  const propagation =
    view.propagationByWindow === undefined
      ? view.propagation?.windowKey === selectedKey || !selectedKey
        ? view.propagation
        : null
      : (view.propagationByWindow[selectedKey] ?? null)
  if (propagation === null)
    return h(
      'section',
      { 'data-p1-propagation': 'true' },
      h('h5', null, p1(t, 'evolution.propagation')),
      h('p', { className: 'flb-rel-empty' }, p1(t, 'evolution.propagationEmpty')),
    )
  const graph = recordOf(propagation.graph)
  const complete = triState(graph['complete'])
  const consumers = (propagation.topDependents ?? []).map(recordOf)
  const topExposure = propagation.topExposure.map(exposureOf)
  const topHigh = propagation.topHighFrequencyHighImpact.map(exposureOf)
  return h(
    'section',
    { 'data-p1-propagation': 'true' },
    h('h5', null, p1(t, 'evolution.propagation') + ' · ' + windowLabel(t, propagation.windowKey)),
    metricGrid([
      grid('status', p1(t, 'evolution.propagationStatus'), propagation.status),
      grid(
        'effective',
        p1(t, 'evolution.propagationEffective'),
        numberText(propagation.effectiveProductionCommitCount),
      ),
      grid('weightSum', p1(t, 'evolution.weightSum'), fixedText(propagation.weightSum, 4)),
      grid(
        'normalizedWeightSum',
        p1(t, 'evolution.normalizedWeightSum'),
        fixedText(propagation.normalizedWeightSum, 4),
      ),
      grid(
        'totalExposure',
        p1(t, 'evolution.totalExposure'),
        fixedText(propagation.totalExposure, 2),
      ),
      grid(
        'weightedAverageImpact',
        p1(t, 'evolution.weightedAverageImpact'),
        fixedText(propagation.weightedAverageImpact, 2),
      ),
      grid(
        'normalizedCost',
        p1(t, 'evolution.normalizedCost'),
        fixedText(propagation.normalizedWeightedPropagationCost, 4),
      ),
      grid(
        'consumerCost',
        p1(t, 'evolution.consumerCost'),
        fixedText(propagation.normalizedDependentExposure ?? null, 4),
      ),
      grid(
        'graph',
        p1(t, 'evolution.propagationGraph'),
        h(
          'span',
          null,
          textValue(graph['snapshotCommit']) === ''
            ? '—'
            : commitCode(textValue(graph['snapshotCommit'])),
          ' · ',
          complete === null
            ? '—'
            : p1(t, complete ? 'evolution.graphComplete' : 'evolution.graphIncomplete'),
        ),
      ),
    ]),
    h(
      'p',
      { className: 'flb-rel-note', 'data-p1-weight-note': 'true' },
      p1(t, 'evolution.weightSumNote'),
    ),
    missingReasons(
      t,
      propagation.missingReasons,
      'evolution.propagationMissing',
      'data-p1-propagation-missing',
    ),
    h('p', { className: 'flb-rel-note' }, p1(t, 'evolution.directionNote')),
    consumers.length
      ? h(
          'details',
          { className: 'flb-arch-guide' },
          h('summary', null, p1(t, 'evolution.consumerRanking')),
          dataTable(
            [
              { label: p1(t, 'evolution.exposurePath'), head: true },
              { label: p1(t, 'evolution.modificationFrequency') },
              { label: p1(t, 'evolution.consumers') },
              { label: p1(t, 'evolution.exposure') },
            ],
            consumers.map((row) => ({
              key: textValue(row['path']),
              attrs: { 'data-p1-dependent': textValue(row['path']) },
              cells: [
                textValue(row['path']),
                numberText(numberValue(row['modificationFrequency'])),
                numberText(numberValue(row['dependentCount'])),
                fixedText(numberValue(row['exposure']), 2),
              ],
            })),
          ),
        )
      : null,
    h('h6', null, p1(t, 'evolution.topExposure')),
    exposureTable(t, topExposure),
    h('h6', null, p1(t, 'evolution.topHighFrequencyHighImpact')),
    topHigh.length === 0
      ? h('p', { className: 'flb-rel-empty' }, p1(t, 'evolution.hfhiEmpty'))
      : h(
          'ul',
          null,
          topHigh.map((row) =>
            h(
              'li',
              { key: row.path, 'data-p1-hfhi': row.path },
              h('code', null, row.path),
              ' · ',
              p1(t, 'evolution.weight') + ' ' + fixedText(row.weight, 4),
              ' · ',
              p1(t, 'evolution.impacted') + ' ' + numberText(row.impactedFileCount),
              ' · ',
              p1(t, 'evolution.exposure') + ' ' + fixedText(row.exposure, 2),
            ),
          ),
        ),
  )
}

interface RiskSummaryView {
  readonly scoped: boolean
  readonly active: number | null
  readonly newCount: number | null
  readonly persisting: number | null
  readonly reappeared: number | null
  readonly resolved: number | null
  readonly newlyResolved: number | null
  readonly unobserved: number | null
  readonly evaluatedKinds: number | null
  readonly notEvaluatedKinds: number | null
  readonly totalKinds: number | null
  readonly kinds: readonly { key: string; count: number | null }[]
  readonly statuses: readonly { key: string; count: number | null }[]
  readonly assessments: readonly {
    kind: string
    evaluated: boolean
    reason: string | null
  }[]
}

function countEntries(raw: unknown): readonly { key: string; count: number | null }[] {
  return Object.entries(recordOf(raw))
    .map(([key, value]) => ({ key, count: numberValue(value) }))
    .sort(
      (left, right) => (right.count ?? 0) - (left.count ?? 0) || left.key.localeCompare(right.key),
    )
}

function riskSummaryOf(view: P1View): RiskSummaryView | null {
  const raw = recordOf(view.riskSummary)
  if (Object.keys(raw).length === 0) return null
  const summary = recordOf(raw['summary'])
  const delta = (field: 'added' | 'reappeared' | 'resolved', legacy: number | null) =>
    view.riskAlerts ? (view.riskAlerts.comparable ? view.riskAlerts[field] : null) : legacy
  return {
    scoped: [
      'typescript-guards-and-declared-relationships-v1',
      'typescript-guards-and-declared-relationships-v2',
    ].includes(textValue(raw['evidenceVersion'])),
    active: numberValue(summary['active']),
    newCount: delta('added', view.riskHistory?.latest.new ?? numberValue(summary['new'])),
    persisting: numberValue(summary['persisting']),
    reappeared: delta(
      'reappeared',
      view.riskHistory?.latest.reappeared ?? numberValue(summary['reappeared']),
    ),
    resolved: numberValue(summary['resolved']),
    newlyResolved: delta(
      'resolved',
      view.riskHistory?.latest.resolved ?? numberValue(summary['newlyResolved']),
    ),
    unobserved: numberValue(summary['unobserved']),
    evaluatedKinds: numberValue(summary['evaluatedKinds']),
    notEvaluatedKinds: numberValue(summary['notEvaluatedKinds']),
    totalKinds: numberValue(summary['totalKinds']),
    kinds: countEntries(raw['kinds']),
    statuses: view.riskHistory ? [] : countEntries(raw['statuses']),
    assessments: listOf(raw['assessments']).map((item) => {
      const row = recordOf(item)
      return {
        kind: textValue(row['kind']),
        evaluated: boolValue(row['evaluated']),
        reason: textOrNull(row['reason']),
      }
    }),
  }
}

function riskLifecycleSection(t: Translator, view: P1View) {
  const summary = riskSummaryOf(view)
  if (summary === null)
    return h(
      'section',
      { 'data-p1-risk-lifecycle': 'true' },
      h('h5', null, p1(t, 'evolution.riskLifecycle')),
      h('p', { className: 'flb-rel-empty' }, p1(t, 'evolution.lifecycleEmpty')),
    )
  const pairs: readonly (readonly [string, number | null])[] = [
    ['active', summary.active],
    ['new', summary.newCount],
    ['persisting', summary.persisting],
    ['reappeared', summary.reappeared],
    ['resolved', summary.resolved],
    ['newlyResolved', summary.newlyResolved],
    ['unobserved', summary.unobserved],
    ['evaluatedKinds', summary.evaluatedKinds],
    ['notEvaluatedKinds', summary.notEvaluatedKinds],
    ['totalKinds', summary.totalKinds],
  ]
  const counts: readonly GridItem[] = pairs.map(([key, value]) =>
    grid(key, p1(t, 'risk.' + key), numberText(value), { 'data-p1-lifecycle-count': key }),
  )
  return h(
    'section',
    { 'data-p1-risk-lifecycle': 'true' },
    h('h5', null, p1(t, 'evolution.riskLifecycle')),
    metricGrid(counts),
    semanticScopePanel(
      t('reliability.architecture.catalogLanguage') === 'zh',
      recordOf(view.riskSummary)['semanticScope'],
    ),
    summary.kinds.length === 0
      ? null
      : metaLine(
          p1(t, 'risk.kindCounts'),
          summary.kinds.map((entry) => entry.key + ' × ' + numberText(entry.count)).join(' · '),
        ),
    summary.statuses.length === 0
      ? null
      : metaLine(
          p1(t, 'risk.statusCounts'),
          summary.statuses
            .map((entry) => riskStatusLabel(t, entry.key) + ' × ' + numberText(entry.count))
            .join(' · '),
        ),
    summary.scoped
      ? h(
          'p',
          { className: 'flb-arch-observed-meta' },
          t('reliability.architecture.catalogLanguage') === 'zh'
            ? '静态分支按命名函数内的具体异常类型、错误码和状态值统计。协调职责按路由与协调文件中的分发动作估计，增长只比较相邻观测点。重复校验仅匹配同一规则下的相同拒绝条件，职责扩散只统计已确认的能力与组件关系。命中项需复核。'
            : 'Static checks count specific error handling and state values in named functions. Dispatch actions approximate coordinator responsibilities. Growth compares adjacent observations. Duplicate checks require identical rejection conditions for a declared rule. Spread uses confirmed capability and component links. Review each candidate.',
        )
      : null,
    summary.assessments.every((item) => item.evaluated)
      ? null
      : h(
          'div',
          { 'data-p1-risk-assessments': 'true' },
          h(
            'p',
            { className: 'flb-arch-observed-meta' },
            h('strong', null, p1(t, 'risk.notEvaluated')),
          ),
          h(
            'ul',
            null,
            summary.assessments
              .filter((item) => !item.evaluated)
              .map((item) =>
                h(
                  'li',
                  { key: item.kind, 'data-p1-risk-assessment': item.kind },
                  h('code', null, item.kind),
                  ' · ',
                  item.reason ?? p1(t, 'risk.assessmentReason'),
                ),
              ),
          ),
        ),
  )
}

function evolutionWindowContent(t: Translator, window: P1WindowView) {
  const intersections = recordOf(window.intersections)
  const hfhc = stringList(intersections['highFrequencyHighComplexity'])
  const hfhp = stringList(intersections['highFrequencyHighPropagation'])
  return h(
    'div',
    { 'data-p1-window-panel': window.key },
    metricGrid([
      grid('status', p1(t, 'evolution.status'), window.status, {
        'data-p1-window-stat': 'status',
      }),
      grid('selected', p1(t, 'evolution.selectedCommits'), String(window.selectedCommitCount), {
        'data-p1-window-stat': 'selectedCommits',
      }),
      grid(
        'effective',
        p1(t, 'evolution.effectiveCommits'),
        numberText(window.effectiveProductionCommitCount),
        { 'data-p1-window-stat': 'effectiveCommits' },
      ),
      grid(
        'modified',
        p1(t, 'evolution.modifiedFiles'),
        numberText(window.modifiedProductionFileCount),
        { 'data-p1-window-stat': 'modifiedFiles' },
      ),
      grid(
        'changes',
        p1(t, 'evolution.effectiveChanges'),
        numberText(window.totalEffectiveChangeCount),
        { 'data-p1-window-stat': 'effectiveChanges' },
      ),
    ]),
    missingReasons(t, window.missingReasons, 'evolution.missingReasons', 'data-p1-window-missing'),
    exclusionsBlock(t, window),
    hfhc.length === 0 && hfhp.length === 0
      ? null
      : h(
          'div',
          { 'data-p1-intersections': 'true' },
          h(
            'p',
            { className: 'flb-arch-observed-meta' },
            h('strong', null, p1(t, 'evolution.intersections')),
          ),
          hfhc.length === 0 ? null : metaLine(p1(t, 'evolution.hfhc'), hfhc.join(', ')),
          hfhp.length === 0 ? null : metaLine(p1(t, 'evolution.hfhp'), hfhp.join(', ')),
        ),
    hotspotTable(t, window),
    coChangeTable(t, window),
  )
}

function isSelectedView(value: unknown, sha: string): value is P1View {
  return (
    isRecord(value) &&
    value['head'] === sha &&
    ['files', 'functions', 'risks', 'windows', 'series'].every((key) => Array.isArray(value[key]))
  )
}

export function ArchitectureP1Section(props: {
  t: Translator
  reader?: Reader | undefined
  revision?: string | undefined
  selected?: string | undefined
  view?: P1View | undefined
}) {
  const { t, reader, selected, view, revision } = props
  if (!reader || selected === undefined) {
    if (!view || (selected !== undefined && view.head !== selected)) return null
    return renderDetail(t, view)
  }
  return h(SelectedDetail, { key: selected, t, reader, selected, revision })
}

function SelectedDetail(props: {
  t: Translator
  reader: Reader
  selected: string
  revision?: string | undefined
}) {
  const { reader, selected, t, revision } = props
  const [result, setResult] = ReactRuntime.useState<{
    view?: P1View
    error?: string
    reader: Reader
    selected: string
  } | null>(null)
  ReactRuntime.useEffect(() => {
    const controller = new AbortController()
    void reader
      .read('architecture-detail', { commit: selected }, controller.signal)
      .then((value) => {
        if (controller.signal.aborted) return
        if (value === null) setResult({ reader, selected })
        else if (isSelectedView(value, selected)) setResult({ reader, selected, view: value })
        else setResult({ reader, selected, error: 'Invalid snapshot' })
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setResult({ reader, selected, error: String(error) })
      })
    return () => controller.abort()
  }, [reader, selected, revision])
  const zh = t('reliability.architecture.catalogLanguage') === 'zh'
  if (!result || result.reader !== reader || result.selected !== selected)
    return h('p', { role: 'status' }, zh ? '正在读取所选提交…' : 'Loading commit…')
  if (!result.view)
    return h(
      'p',
      { className: 'flb-arch-notice' },
      result.error ??
        (zh
          ? '该提交缺少复杂度与风险数据，请点击「立即评估」。'
          : 'No complexity or risk data. Select Evaluate now.'),
    )
  return h(DetailBody, { t, view: result.view, reader })
}

function DetailBody(props: { t: Translator; view: P1View; reader: Reader }) {
  return renderDetail(props.t, props.view, props.reader)
}

function renderDetail(t: Translator, view: P1View, reader?: Reader) {
  const windows = view.windows
  const propagation = view.propagation
  const [windowKey, setWindowKey] = ReactRuntime.useState('')
  const fallbackKey = propagation === null ? '' : propagation.windowKey
  const selectedKey = windows.some((window) => window.key === windowKey)
    ? windowKey
    : windows.some((window) => window.key === fallbackKey)
      ? fallbackKey
      : (windows[0]?.key ?? '')
  const selectedWindow = windows.find((window) => window.key === selectedKey)
  return h(
    'section',
    {
      className: 'flb-arch-section flb-arch-p1',
      'data-architecture-p1': 'true',
      'aria-label': p1(t, 'title'),
    },
    h('h4', { className: 'flb-arch-title' }, p1(t, 'title')),
    p1Meta(t, view),
    view.riskAlerts
      ? commitAlerts(
          view.riskAlerts,
          view.head,
          t('reliability.architecture.catalogLanguage') === 'zh',
        )
      : null,
    h(
      'section',
      {
        className: 'flb-arch-observation-panel',
        'data-architecture-dimension': 'local-complexity',
        'aria-label': p1(t, 'local.title'),
      },
      h('h4', null, p1(t, 'local.title')),
      localComparison(t, view),
      seriesTrend(t, view),
      layerDistribution(t, view),
      topFilesTable(t, view),
      riskSection(t, view),
      decouplingSection(t, view),
      semanticSection(t, view, reader),
    ),
    h(
      'section',
      {
        className: 'flb-arch-observation-panel',
        'data-architecture-dimension': 'evolution-cost',
        'aria-label': p1(t, 'evolution.title'),
      },
      h('h4', null, p1(t, 'evolution.title')),
      windows.length === 0
        ? h('p', { className: 'flb-rel-empty' }, p1(t, 'evolution.noWindows'))
        : h(
            'div',
            { className: 'flb-arch-controls' },
            h(
              'label',
              null,
              p1(t, 'evolution.window'),
              h(
                'select',
                {
                  'data-p1-window': 'true',
                  value: selectedKey,
                  title: selectedKey,
                  onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
                    setWindowKey(event.currentTarget.value),
                },
                windows.map((window) =>
                  h(
                    'option',
                    { key: window.key, value: window.key, title: window.key },
                    windowLabel(t, window.key),
                  ),
                ),
              ),
            ),
          ),
      selectedWindow === undefined ? null : evolutionWindowContent(t, selectedWindow),
      propagationSection(t, view, selectedKey),
      riskLifecycleSection(t, view),
      view.riskHistory ? h(RiskHistoryPanel, { t, history: view.riskHistory }) : null,
    ),
  )
}
