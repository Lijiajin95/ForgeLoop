import { ReactRuntime, h } from './runtime'
import { Chip, formatMoment, shortSha } from './shared'
import { architectureMetricGroups } from './architecture-metrics-catalog'

type Point = ReliabilityContract.ArchitectureCommitPoint
type StructuralMetric = keyof NonNullable<Point['metrics']>

const structural = [
  'dependencyEdges',
  'modules',
  'crossLayerEdges',
  'crossLayerRatio',
] as const satisfies readonly StructuralMetric[]

const fitness = [
  { key: 'dependency-direction', label: 'reliability.architecture.direction' },
  { key: 'dependency-cycle', label: 'reliability.architecture.cycles' },
  { key: 'forbidden-module', label: 'reliability.architecture.forbidden' },
  { key: 'scope-integrity', label: 'reliability.architecture.scope' },
] as const

type Series = {
  readonly key: string
  readonly label: string
  readonly unit?: 'ratio' | 'decimal' | undefined
}

const definitions = architectureMetricGroups.flatMap(({ metrics }) => metrics)
const observations = ['boundary', 'propagation', 'diffusion', 'capabilities'] as const
type Observation = (typeof observations)[number]

const boundaryReadings = ['introducedViolations', 'persistentViolations', 'resolvedViolations']
const propagationReadings = [
  'propagationCost',
  'reachablePairs',
  'maxPropagationImpact',
  'modules',
  'dependencyEdges',
  'crossLayerEdges',
  'crossLayerRatio',
]
const diffusionReadings = [
  'changedFiles',
  'changedLayers',
  'linesAdded',
  'linesRemoved',
  'edgesAdded',
  'edgesRemoved',
]
const boundaryMetrics = new Set([
  ...fitness.map(({ key }) => key),
  ...boundaryReadings,
  'maximumCycleSize',
  'cyclicModules',
  'cyclicModuleRatio',
  'crossLayerCycles',
  'scan-coverage',
  'expectedFiles',
])
const changeMetrics = new Set([...diffusionReadings, 'edge-jaccard'])

function reading(point: Point | undefined, key: string): number | null {
  if (!point) return null
  const shape = structural.find((item) => item === key)
  if (shape) return point.metrics?.[shape] ?? null
  const rule = point.fitnessFunctions.find((item) => item.id === key)
  return rule ? rule.observed : (point.observations?.[key] ?? null)
}

function display(unit: Series['unit'], value: number | null): string {
  if (value === null) return '—'
  if (unit === 'ratio') return (100 * value).toFixed(2) + '%'
  return unit === 'decimal' ? value.toFixed(2) : String(value)
}

function metricOf(language: 0 | 1, key: string): Series {
  const extra = definitions.find((item) => item.key === key)
  return {
    key,
    label: extra?.label[language] ?? key,
    unit: extra?.unit,
  }
}

function sameMethod(before: Point, after: Point): boolean {
  return (
    before.policySha256 !== null &&
    before.checkerSha256 !== null &&
    before.policySha256 === after.policySha256 &&
    before.checkerSha256 === after.checkerSha256 &&
    before.measurementSha256 === after.measurementSha256
  )
}

function deltaText(series: Series, before: number | null, after: number | null) {
  if (before === null || after === null) return '—'
  const difference = after - before
  const sign = difference > 0 ? '+' : ''
  if (series.unit === 'ratio') return sign + (100 * difference).toFixed(2) + ' pp'
  return sign + display(series.unit, difference)
}

function metricChart(props: {
  t: Translator
  points: readonly Point[]
  metric: Series
  selected: string
  baseline?: string | undefined
  onSelect: (commit: string) => void
}) {
  const values = props.points.map((point) => reading(point, props.metric.key))
  const known = values.filter((value): value is number => value !== null)
  if (known.length === 0) {
    return h('p', { className: 'flb-rel-empty' }, props.t('reliability.architecture.emptyMetric'))
  }
  const ratio = props.metric.unit === 'ratio'
  const low = Math.min(...known)
  const high = Math.max(...known)
  const padding = ratio ? Math.max((high - low) * 0.15, 0.001) : 1
  const min = Math.max(0, low - padding)
  const max = ratio ? Math.min(1, high + padding) : high + padding
  const x = (index: number) => 52 + (586 * index) / Math.max(1, values.length - 1)
  const y = (value: number) => 146 - (128 * (value - min)) / (max - min)
  return h(
    'svg',
    {
      className: 'flb-rel-chart flb-arch-chart',
      viewBox: '0 0 660 176',
      role: 'img',
      'aria-label': props.metric.label,
    },
    [min, max].map((tick) =>
      h(
        'g',
        { key: tick },
        h('line', { className: 'flb-rel-chart-grid', x1: 52, x2: 638, y1: y(tick), y2: y(tick) }),
        h('text', { x: 3, y: y(tick) + 3 }, display(props.metric.unit, tick)),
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
            'data-baseline': point.commit === props.baseline ? 'true' : undefined,
            cx: x(index),
            cy: y(value),
            r: picked || point.commit === props.baseline ? 5 : 3,
            onClick: () => props.onSelect(point.commit),
          },
          h('title', null, shortSha(point.commit) + ' ' + display(props.metric.unit, value)),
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

function snapshotIdentity(t: Translator, point: Point) {
  return h(
    'div',
    { className: 'flb-arch-identity' },
    h('code', { title: point.commit }, point.commit),
    formatMoment(point.committedAt),
    point.parentCommit != null
      ? h(
          'span',
          null,
          t('reliability.architecture.parent'),
          ' ',
          h('code', { title: point.parentCommit }, shortSha(point.parentCommit)),
        )
      : null,
  )
}

function ruleReadings(t: Translator, point: Point | undefined) {
  return h(
    'div',
    { className: 'flb-rel-budgets flb-arch-fitness' },
    fitness.map(({ key, label }) => {
      const rule = point?.fitnessFunctions.find((item) => item.id === key)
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
  )
}

function pointReadings(series: readonly Series[], point: Point | undefined) {
  return h(
    'dl',
    { className: 'flb-arch-values' },
    series.map((metric) =>
      h(
        'div',
        { key: metric.key, 'data-arch-reading': metric.key },
        h('dt', null, metric.label),
        h('dd', null, display(metric.unit, reading(point, metric.key))),
      ),
    ),
  )
}

function comparisonTable(
  t: Translator,
  series: readonly Series[],
  point: Point,
  baseline: Point | undefined,
) {
  const comparable = baseline !== undefined && sameMethod(baseline, point)
  return h(
    'div',
    null,
    baseline && !comparable
      ? h('p', { className: 'flb-arch-notice' }, t('reliability.architecture.incomparable'))
      : null,
    h(
      'div',
      { className: 'flb-arch-methods-wrap' },
      h(
        'table',
        {
          className: 'flb-rel-table flb-arch-comparison',
          'aria-label': t('reliability.architecture.comparison'),
        },
        h(
          'thead',
          null,
          h(
            'tr',
            null,
            ['metricName', 'baseline', 'current', 'delta'].map((key) =>
              h('th', { key, scope: 'col' }, t('reliability.architecture.' + key)),
            ),
          ),
        ),
        h(
          'tbody',
          null,
          series.map((metric) => {
            const before = reading(baseline, metric.key)
            const after = reading(point, metric.key)
            return h(
              'tr',
              { key: metric.key, 'data-arch-reading': metric.key },
              h('th', { scope: 'row' }, metric.label),
              h('td', null, display(metric.unit, before)),
              h('td', null, display(metric.unit, after)),
              h('td', null, comparable ? deltaText(metric, before, after) : '—'),
            )
          }),
        ),
      ),
    ),
  )
}

function boundaryStatus(t: Translator, current: Point | undefined) {
  const checks = current?.fitnessFunctions ?? []
  if (checks.some(({ status }) => status === 'violated'))
    return { tone: 'error', value: t('reliability.architecture.boundaryFailed') }
  if (
    fitness.every(({ key }) => checks.some(({ id, status }) => id === key && status === 'passed'))
  ) {
    return { tone: 'success', value: t('reliability.architecture.boundaryPassed') }
  }
  return { tone: 'idle', value: t('reliability.architecture.unavailable') }
}

function observationPicker(props: {
  t: Translator
  active: Observation
  point: Point | undefined
  onChange: (value: Observation) => void
}) {
  const { t, point } = props
  const bound = boundaryStatus(t, point)
  const pc = reading(point, 'propagationCost')
  const files = reading(point, 'changedFiles')
  const noData = t('reliability.architecture.unavailable')
  const values = {
    boundary: bound.value,
    propagation: pc === null ? noData : 'PC ' + display('ratio', pc),
    diffusion:
      files === null ? noData : t('reliability.architecture.changedFiles', { count: files }),
    capabilities: noData,
  }
  return h(
    'div',
    {
      className: 'flb-arch-points',
      role: 'group',
      'aria-label': t('reliability.architecture.title'),
    },
    observations.map((key) =>
      h(
        'button',
        {
          type: 'button',
          key,
          className: 'flb-arch-observation',
          'data-arch-observation': key,
          'data-tone': key === 'boundary' ? bound.tone : undefined,
          'aria-pressed': props.active === key,
          onClick: () => props.onChange(key),
        },
        h('span', null, t('reliability.architecture.observation.' + key)),
        h('strong', null, values[key]),
      ),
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
            h('th', { scope: 'col' }, metric.label),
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
                h('td', null, display(metric.unit, reading(point, metric.key))),
              ),
            ),
        ),
      ),
    ),
  )
}

function measurementCatalog(t: Translator, point: Point | undefined, language: 0 | 1) {
  return h(
    'details',
    { className: 'flb-rel-trend-table' },
    h('summary', null, t('reliability.architecture.catalog')),
    h('p', { className: 'flb-rel-note' }, t('reliability.architecture.catalogScope')),
    architectureMetricGroups.map((group) =>
      h(
        'details',
        { className: 'flb-rel-trend-table', key: group.title[1] },
        h('summary', null, group.title[language]),
        h(
          'div',
          { className: 'flb-arch-methods-wrap' },
          h(
            'table',
            { className: 'flb-rel-table flb-arch-methods' },
            h(
              'thead',
              null,
              h(
                'tr',
                null,
                h('th', { scope: 'col' }, t('reliability.architecture.metricName')),
                h('th', { scope: 'col' }, t('reliability.architecture.reading')),
                h('th', { scope: 'col' }, t('reliability.architecture.method')),
              ),
            ),
            h(
              'tbody',
              null,
              group.metrics.map((definition) => {
                const value = reading(point, definition.key)
                const method = definition.method[language]
                const missing = (definition.missing ?? group.missing)[language]
                return h(
                  'tr',
                  { key: definition.key, 'data-architecture-metric': definition.key },
                  h('th', { scope: 'row' }, definition.label[language]),
                  h(
                    'td',
                    null,
                    value === null
                      ? t('reliability.architecture.unavailable')
                      : display(definition.unit, value),
                  ),
                  h(
                    'td',
                    null,
                    method,
                    value === null ? h('p', { className: 'flb-rel-note' }, missing) : null,
                  ),
                )
              }),
            ),
          ),
        ),
      ),
    ),
  )
}

function commitPicker(props: {
  t: Translator
  points: readonly Point[]
  selected: Point
  earlier: readonly Point[]
  baseline: string
  automatic: Point | undefined
  compare: boolean
  onSelect: (value: string) => void
  onBaseline: (value: string) => void
}) {
  const { t, selected, earlier, automatic } = props
  function options(points: readonly Point[]) {
    return [...points]
      .reverse()
      .map((point) =>
        h(
          'option',
          { key: point.commit, value: point.commit },
          shortSha(point.commit) + ' · ' + formatMoment(point.committedAt),
        ),
      )
  }
  return h(
    'div',
    { className: 'flb-arch-controls flb-arch-commits' },
    h(
      'label',
      null,
      t('reliability.architecture.commit'),
      h(
        'select',
        {
          value: selected.commit,
          onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
            props.onSelect(event.currentTarget.value),
        },
        options(props.points),
      ),
    ),
    props.compare
      ? h(
          'label',
          null,
          t('reliability.architecture.baseline'),
          h(
            'select',
            {
              value: props.baseline,
              onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
                props.onBaseline(event.currentTarget.value),
            },
            h(
              'option',
              { value: '' },
              automatic
                ? t('reliability.architecture.automaticBaseline', {
                    commit: shortSha(automatic.commit),
                  })
                : t('reliability.architecture.noBaseline'),
            ),
            options(earlier),
          ),
        )
      : null,
  )
}

function observationDetails(props: {
  t: Translator
  language: 0 | 1
  observation: Observation
  selected: Point | undefined
  baseline: Point | undefined
  onOpenEvidence: (() => void) | undefined
}) {
  const { t, language, selected, baseline } = props
  const metrics = (keys: readonly string[]) => keys.map((key) => metricOf(language, key))
  if (props.observation === 'capabilities') {
    return h(
      'div',
      { className: 'flb-arch-capabilities' },
      h(
        'p',
        { className: 'flb-arch-description' },
        t('reliability.architecture.capabilitiesMissing'),
      ),
      h(
        'ul',
        null,
        ['recovery', 'idempotency-consistency', 'platform-compatibility', 'replacement-cost'].map(
          (key) =>
            h(
              'li',
              { key },
              metricOf(language, key).label,
              h(Chip, { tone: 'idle' }, t('reliability.architecture.unavailable')),
            ),
        ),
      ),
      props.onOpenEvidence
        ? h(
            'button',
            { type: 'button', className: 'flb-card-action', onClick: props.onOpenEvidence },
            t('reliability.architecture.openEvidence'),
          )
        : null,
    )
  }
  if (!selected) return h('p', { className: 'flb-rel-empty' }, t('reliability.architecture.empty'))
  if (props.observation === 'boundary') {
    return h(
      'div',
      null,
      ruleReadings(t, selected),
      pointReadings(metrics(boundaryReadings), selected),
      h('p', { className: 'flb-arch-description' }, t('reliability.architecture.boundaryScope')),
    )
  }
  if (props.observation === 'diffusion') {
    return h(
      'div',
      null,
      pointReadings(metrics(diffusionReadings), selected),
      h('p', { className: 'flb-arch-description' }, t('reliability.architecture.diffusionMissing')),
    )
  }
  return h(
    'div',
    null,
    comparisonTable(t, metrics(propagationReadings), selected, baseline),
    h('p', { className: 'flb-arch-description' }, t('reliability.architecture.propagationScope')),
  )
}

function trendMetrics(language: 0 | 1, points: readonly Point[], observation: Observation) {
  const keys = new Set([
    ...structural,
    ...fitness.map(({ key }) => key),
    ...definitions
      .filter(({ key }) => points.some((point) => point.observations?.[key] != null))
      .map(({ key }) => key),
  ])
  return [...keys]
    .filter((key) => {
      if (observation === 'boundary') return boundaryMetrics.has(key)
      if (observation === 'diffusion') return changeMetrics.has(key)
      return observation === 'propagation' && !boundaryMetrics.has(key) && !changeMetrics.has(key)
    })
    .map((key) => metricOf(language, key))
}

function observationTrend(props: {
  t: Translator
  points: readonly Point[]
  current: Point
  series: readonly Series[]
  metric: Series
  baseline: Point | undefined
  onMetric: (value: string) => void
  onCommit: (value: string) => void
}) {
  const { t, points, current, metric } = props
  return h(
    'div',
    { className: 'flb-arch-trend' },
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
              props.onMetric(event.currentTarget.value),
          },
          props.series.map(({ key, label }) => h('option', { key, value: key }, label)),
        ),
      ),
    ),
    metricChart({
      t,
      points,
      metric,
      selected: current.commit,
      baseline: props.baseline?.commit,
      onSelect: props.onCommit,
    }),
    h('p', { className: 'flb-rel-note' }, t('reliability.architecture.scopeNote')),
    historyTable(t, points, metric),
  )
}

export function ArchitectureHistory(props: {
  t: Translator
  points: readonly Point[]
  onOpenEvidence?: () => void
}) {
  const { t, points } = props
  const [selected, setSelected] = ReactRuntime.useState('')
  const [metricKey, setMetric] = ReactRuntime.useState('')
  const [observation, setObservation] = ReactRuntime.useState<Observation>('propagation')
  const [baselineKey, setBaseline] = ReactRuntime.useState('')
  const selectedIndex = points.findIndex(({ commit }) => commit === selected)
  const index = selectedIndex < 0 ? points.length - 1 : selectedIndex
  const current = points[index]
  const earlier = points.slice(0, Math.max(0, index))
  const parentCommit = current?.parentCommit
  const automatic =
    parentCommit == null ? earlier.at(-1) : earlier.find(({ commit }) => commit === parentCommit)
  const explicit = earlier.find(({ commit }) => commit === baselineKey)
  const baseline = explicit ?? automatic
  const language = t('reliability.architecture.catalogLanguage') === 'zh' ? 0 : 1
  const series = trendMetrics(language, points, observation)
  const preferred = {
    boundary: 'introducedViolations',
    propagation: 'propagationCost',
    diffusion: 'changedFiles',
    capabilities: '',
  }
  const metric =
    series.find(({ key }) => key === metricKey) ??
    series.find(({ key }) => key === preferred[observation]) ??
    series[0]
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
      ? commitPicker({
          t,
          points,
          selected: current,
          earlier,
          baseline: explicit?.commit ?? '',
          automatic,
          compare: observation === 'propagation',
          onSelect: setSelected,
          onBaseline: setBaseline,
        })
      : null,
    observationPicker({ t, active: observation, point: current, onChange: setObservation }),
    h(
      'section',
      {
        className: 'flb-arch-observation-panel',
        'aria-label': t('reliability.architecture.observation.' + observation),
      },
      h('h4', null, t('reliability.architecture.observation.' + observation)),
      current ? snapshotIdentity(t, current) : null,
      observationDetails({
        t,
        language,
        observation,
        selected: current,
        baseline,
        onOpenEvidence: props.onOpenEvidence,
      }),
      current && metric
        ? observationTrend({
            t,
            points,
            current,
            series,
            metric,
            baseline: observation === 'propagation' ? baseline : undefined,
            onMetric: setMetric,
            onCommit: setSelected,
          })
        : null,
    ),
    measurementCatalog(t, current, language),
  )
}

export const architectureZh = {
  'reliability.architecture.title': '架构演进',
  'reliability.architecture.count': '{count} 个主线提交',
  'reliability.architecture.crossLayerEdges': '跨层依赖边',
  'reliability.architecture.direction': '禁止的层间依赖',
  'reliability.architecture.cycles': '循环依赖分量',
  'reliability.architecture.forbidden': '禁止的宿主模块依赖',
  'reliability.architecture.scope': '结构扫描缺口',
  'reliability.architecture.metric': '趋势指标',
  'reliability.architecture.commit': '分析提交',
  'reliability.architecture.empty': '暂无架构快照。采集提交后刷新度量页。',
  'reliability.architecture.emptyMetric': '该指标暂无可绘制的数据。',
  'reliability.architecture.unavailable': '未评估',
  'reliability.architecture.fitnessValue': '{value} / 上限 {limit}',
  'reliability.architecture.history': '查看逐提交数据',
  'reliability.architecture.parent': '第一父提交',
  'reliability.architecture.catalog': '架构度量方法与数据',
  'reliability.architecture.catalogLanguage': 'zh',
  'reliability.architecture.catalogScope': '实测值对应所选提交。未评估项列出所需证据。',
  'reliability.architecture.metricName': '指标',
  'reliability.architecture.reading': '观测值',
  'reliability.architecture.method': '测量方法',
  'reliability.architecture.observation.boundary': '架构边界',
  'reliability.architecture.observation.propagation': '结构传播',
  'reliability.architecture.observation.diffusion': '真实变更扩散',
  'reliability.architecture.observation.capabilities': '关键架构能力',
  'reliability.architecture.baseline': '比较基线',
  'reliability.architecture.current': '当前提交',
  'reliability.architecture.delta': '变化',
  'reliability.architecture.comparison': '架构结构对比',
  'reliability.architecture.automaticBaseline': '自动 · {commit}',
  'reliability.architecture.noBaseline': '暂无自动基线',
  'reliability.architecture.incomparable': '规则、检查器或计算口径不一致，无法计算差值。',
  'reliability.architecture.boundaryPassed': '契约检查通过',
  'reliability.architecture.boundaryFailed': '发现契约问题',
  'reliability.architecture.boundaryScope': '新增、存续和已消除违规按第一父提交计算。',
  'reliability.architecture.changedFiles': '提交改动 {count} 个文件',
  'reliability.architecture.propagationScope':
    'PC 按各快照的完整源码图计算。文件数变化时，请同时看可达对和文件数。固定文件范围的 PC 尚未采集。',
  'reliability.architecture.diffusionMissing':
    '这里是相对第一父提交的源码变更。按需求统计的业务组件数、跨界修改和返工尚未采集。',
  'reliability.architecture.capabilitiesMissing':
    '当前没有与所选提交绑定的架构场景验收记录。工程与运行证据按项目时间窗汇总。',
  'reliability.architecture.evidenceTitle': '工程与运行证据',
  'reliability.architecture.openEvidence': '展开工程与运行证据',
  'reliability.architecture.scopeNote':
    '横轴按主线提交顺序排列。缺失数据或测量口径变化时，折线断开。',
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
  'reliability.architecture.parent': 'First parent',
  'reliability.architecture.catalog': 'Architecture metric methods and readings',
  'reliability.architecture.catalogLanguage': 'en',
  'reliability.architecture.catalogScope':
    'Readings apply to the selected commit. Unavailable readings list the evidence required.',
  'reliability.architecture.metricName': 'Metric',
  'reliability.architecture.reading': 'Reading',
  'reliability.architecture.method': 'Measurement method',
  'reliability.architecture.observation.boundary': 'Architecture boundaries',
  'reliability.architecture.observation.propagation': 'Structural propagation',
  'reliability.architecture.observation.diffusion': 'Change spread',
  'reliability.architecture.observation.capabilities': 'Key architecture capabilities',
  'reliability.architecture.baseline': 'Baseline',
  'reliability.architecture.current': 'Selected commit',
  'reliability.architecture.delta': 'Change',
  'reliability.architecture.comparison': 'Architecture comparison',
  'reliability.architecture.automaticBaseline': 'Automatic · {commit}',
  'reliability.architecture.noBaseline': 'No automatic baseline',
  'reliability.architecture.incomparable':
    'The policy, checker, or measurement method differs. A change cannot be calculated.',
  'reliability.architecture.boundaryPassed': 'Contract checks passed',
  'reliability.architecture.boundaryFailed': 'Contract issues found',
  'reliability.architecture.boundaryScope':
    'New, retained and resolved findings are measured against the first parent.',
  'reliability.architecture.changedFiles': '{count} files in commit',
  'reliability.architecture.propagationScope':
    'PC uses each snapshot’s full source graph. Read reachable pairs alongside file count when scope changes. Fixed-scope PC has no readings yet.',
  'reliability.architecture.diffusionMissing':
    'Source changes are relative to the first parent. Business components touched, cross-boundary changes and rework per requirement have no readings yet.',
  'reliability.architecture.capabilitiesMissing':
    'Architecture scenario results are unavailable for this commit. Engineering and runtime evidence covers the project reporting window.',
  'reliability.architecture.evidenceTitle': 'Engineering and runtime evidence',
  'reliability.architecture.openEvidence': 'Open engineering and runtime evidence',
  'reliability.architecture.scopeNote':
    'The horizontal axis follows mainline commit order. Gaps mark missing data or different measurement methods.',
}
