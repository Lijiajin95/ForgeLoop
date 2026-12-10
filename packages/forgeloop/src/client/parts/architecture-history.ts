import { ReactRuntime, h } from './runtime'
import { Chip, formatMoment, shortSha } from './shared'

type Point = ReliabilityContract.ArchitectureCommitPoint
type StructuralMetric = keyof NonNullable<Point['metrics']>

const structural = [
  { key: 'dependencyEdges', label: 'reliability.compare.localEdges' },
  { key: 'modules', label: 'reliability.compare.modules' },
  { key: 'crossLayerEdges', label: 'reliability.architecture.crossLayerEdges' },
  { key: 'crossLayerRatio', label: 'reliability.compare.crossLayerRatio' },
] as const satisfies readonly { key: StructuralMetric; label: string }[]

const fitness = [
  { key: 'dependency-direction', label: 'reliability.architecture.direction' },
  { key: 'dependency-cycle', label: 'reliability.architecture.cycles' },
  { key: 'forbidden-module', label: 'reliability.architecture.forbidden' },
  { key: 'scope-integrity', label: 'reliability.architecture.scope' },
] as const

const series = [...structural, ...fitness]
type Series = (typeof series)[number]

function reading(point: Point, key: Series['key']): number | null {
  const shape = structural.find((item) => item.key === key)
  if (shape) return point.metrics?.[shape.key] ?? null
  return point.fitnessFunctions.find((item) => item.id === key)?.observed ?? null
}

function display(key: Series['key'], value: number | null): string {
  if (value === null) return '—'
  return key === 'crossLayerRatio' ? (100 * value).toFixed(2) + '%' : String(value)
}

function sameMethod(before: Point, after: Point): boolean {
  return (
    before.policySha256 !== null &&
    before.checkerSha256 !== null &&
    before.policySha256 === after.policySha256 &&
    before.checkerSha256 === after.checkerSha256
  )
}

function metricChart(props: {
  t: Translator
  points: readonly Point[]
  metric: Series
  selected: string
  onSelect: (commit: string) => void
}) {
  const values = props.points.map((point) => reading(point, props.metric.key))
  const known = values.filter((value): value is number => value !== null)
  if (known.length === 0) {
    return h('p', { className: 'flb-rel-empty' }, props.t('reliability.architecture.emptyMetric'))
  }
  const ratio = props.metric.key === 'crossLayerRatio'
  const min = ratio ? 0 : Math.max(0, Math.min(...known) - 1)
  const max = ratio ? 1 : Math.max(...known) + 1
  const x = (index: number) => 52 + (586 * index) / Math.max(1, values.length - 1)
  const y = (value: number) => 146 - (128 * (value - min)) / (max - min)
  return h(
    'svg',
    {
      className: 'flb-rel-chart flb-arch-chart',
      viewBox: '0 0 660 176',
      role: 'img',
      'aria-label': props.t(props.metric.label),
    },
    [min, max].map((tick) =>
      h(
        'g',
        { key: tick },
        h('line', { className: 'flb-rel-chart-grid', x1: 52, x2: 638, y1: y(tick), y2: y(tick) }),
        h('text', { x: 3, y: y(tick) + 3 }, display(props.metric.key, tick)),
      ),
    ),
    props.points.map((point, index) => {
      const value = values[index]
      if (typeof value !== 'number') return null
      const previous = props.points[index - 1]
      const previousValue = values[index - 1]
      const picked = point.commit === props.selected
      return h(
        'g',
        { key: point.commit },
        previous && typeof previousValue === 'number' && sameMethod(previous, point)
          ? h('line', {
              className: 'flb-arch-segment',
              x1: x(index - 1),
              y1: y(previousValue),
              x2: x(index),
              y2: y(value),
            })
          : null,
        picked
          ? h('line', {
              className: 'flb-arch-selected',
              x1: x(index),
              x2: x(index),
              y1: 18,
              y2: 146,
            })
          : null,
        h(
          'circle',
          {
            className: 'flb-arch-point',
            'data-commit': point.commit,
            'data-selected': picked ? 'true' : undefined,
            cx: x(index),
            cy: y(value),
            r: picked ? 5 : 3,
            onClick: () => props.onSelect(point.commit),
          },
          h('title', null, shortSha(point.commit) + ' ' + display(props.metric.key, value)),
        ),
        index === 0 || index === values.length - 1
          ? h(
              'text',
              { x: x(index), y: 166, textAnchor: index === 0 ? 'start' : 'end' },
              shortSha(point.commit),
            )
          : null,
      )
    }),
  )
}

function snapshotDetails(t: Translator, point: Point) {
  return h(
    'div',
    { className: 'flb-arch-snapshot' },
    h(
      'div',
      { className: 'flb-arch-identity' },
      h('code', null, point.commit),
      formatMoment(point.committedAt),
    ),
    h(
      'dl',
      { className: 'flb-arch-values' },
      structural.map(({ key, label }) =>
        h(
          'div',
          { key },
          h('dt', null, t(label)),
          h('dd', null, display(key, reading(point, key))),
        ),
      ),
    ),
    h(
      'div',
      { className: 'flb-rel-budgets flb-arch-fitness' },
      fitness.map(({ key, label }) => {
        const rule = point.fitnessFunctions.find((item) => item.id === key)
        if (rule?.observed == null)
          return h(
            Chip,
            { key, tone: 'muted' },
            t(label) + ' · ' + t('reliability.architecture.unavailable'),
          )
        return h(
          Chip,
          { key, tone: rule.status === 'passed' ? 'success' : 'error' },
          t(label) +
            ' ' +
            t('reliability.architecture.fitnessValue', {
              value: rule.observed,
              limit: rule.threshold,
            }) +
            ' · ' +
            t(rule.status === 'passed' ? 'reliability.status.pass' : 'reliability.status.fail'),
        )
      }),
    ),
  )
}

function historyTable(t: Translator, points: readonly Point[], metric: Series) {
  return h(
    'details',
    { className: 'flb-rel-trend-table' },
    h('summary', null, t('reliability.architecture.history')),
    h(
      'div',
      { className: 'flb-rel-table-wrap' },
      h(
        'table',
        { className: 'flb-rel-table' },
        h(
          'thead',
          null,
          h(
            'tr',
            null,
            h('th', { scope: 'col' }, t('reliability.history.commit')),
            h('th', { scope: 'col' }, t('reliability.history.time')),
            h('th', { scope: 'col' }, t(metric.label)),
          ),
        ),
        h(
          'tbody',
          null,
          [...points]
            .reverse()
            .map((point) =>
              h(
                'tr',
                { key: point.commit },
                h('td', { title: point.commit }, shortSha(point.commit)),
                h('td', null, formatMoment(point.committedAt)),
                h('td', null, display(metric.key, reading(point, metric.key))),
              ),
            ),
        ),
      ),
    ),
  )
}

export function ArchitectureHistory(props: { t: Translator; points: readonly Point[] }) {
  const { t, points } = props
  const [selected, setSelected] = ReactRuntime.useState('')
  const [metricKey, setMetric] = ReactRuntime.useState<string>('dependencyEdges')
  const current = points.find(({ commit }) => commit === selected) ?? points.at(-1)
  const metric = series.find(({ key }) => key === metricKey) ?? structural[0]
  return h(
    'section',
    { className: 'flb-rel-section flb-arch-section' },
    h(
      'div',
      { className: 'flb-rel-section-head' },
      h(
        'h3',
        { className: 'flb-rel-section-title flb-arch-title' },
        t('reliability.architecture.title'),
      ),
      h(
        'span',
        { className: 'flb-rel-section-meta' },
        t('reliability.architecture.count', { count: points.length }),
      ),
    ),
    current
      ? h(
          'div',
          null,
          h(
            'div',
            { className: 'flb-arch-controls' },
            h(
              'label',
              null,
              t('reliability.architecture.metric'),
              h(
                'select',
                {
                  value: metric.key,
                  onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
                    setMetric(event.currentTarget.value),
                },
                series.map(({ key, label }) => h('option', { key, value: key }, t(label))),
              ),
            ),
            h(
              'label',
              null,
              t('reliability.architecture.commit'),
              h(
                'select',
                {
                  value: current.commit,
                  onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
                    setSelected(event.currentTarget.value),
                },
                [...points]
                  .reverse()
                  .map((point) =>
                    h(
                      'option',
                      { key: point.commit, value: point.commit },
                      shortSha(point.commit) + ' ' + formatMoment(point.committedAt),
                    ),
                  ),
              ),
            ),
          ),
          metricChart({ t, points, metric, selected: current.commit, onSelect: setSelected }),
          h('p', { className: 'flb-rel-note' }, t('reliability.architecture.scopeNote')),
          snapshotDetails(t, current),
          historyTable(t, points, metric),
        )
      : h('p', { className: 'flb-rel-empty' }, t('reliability.architecture.empty')),
  )
}

export const architectureZh = {
  'reliability.architecture.title': '架构演进',
  'reliability.architecture.count': '{count} 个 commit',
  'reliability.architecture.crossLayerEdges': '跨层依赖边',
  'reliability.architecture.direction': '禁止的层间依赖',
  'reliability.architecture.cycles': '循环依赖分量',
  'reliability.architecture.forbidden': '禁止的宿主模块依赖',
  'reliability.architecture.scope': '结构扫描缺口',
  'reliability.architecture.metric': '趋势指标',
  'reliability.architecture.commit': '快照 commit',
  'reliability.architecture.empty': '暂无架构快照。采集提交后刷新度量页。',
  'reliability.architecture.emptyMetric': '该指标暂无可绘制的数据。',
  'reliability.architecture.unavailable': '未评估',
  'reliability.architecture.fitnessValue': '{value} / 上限 {limit}',
  'reliability.architecture.history': '查看逐 commit 数据',
  'reliability.architecture.scopeNote':
    '横轴按主线 commit 顺序排列。缺失数据或测量口径变化时，折线断开。',
}

export const architectureEn = {
  'reliability.architecture.title': 'Architecture evolution',
  'reliability.architecture.count': '{count} commits',
  'reliability.architecture.crossLayerEdges': 'Cross-layer edges',
  'reliability.architecture.direction': 'Disallowed layer dependencies',
  'reliability.architecture.cycles': 'Dependency cycle components',
  'reliability.architecture.forbidden': 'Disallowed host modules',
  'reliability.architecture.scope': 'Structural scan gaps',
  'reliability.architecture.metric': 'Trend metric',
  'reliability.architecture.commit': 'Snapshot commit',
  'reliability.architecture.empty':
    'No architecture snapshots yet. Collect commit metrics, then refresh this tab.',
  'reliability.architecture.emptyMetric': 'No measurements to plot for this metric.',
  'reliability.architecture.unavailable': 'Not assessed',
  'reliability.architecture.fitnessValue': '{value} / limit {limit}',
  'reliability.architecture.history': 'Show data by commit',
  'reliability.architecture.scopeNote':
    'The horizontal axis follows mainline commit order. Gaps mark missing data or different measurement methods.',
}
