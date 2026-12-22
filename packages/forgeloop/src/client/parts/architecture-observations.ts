import { h } from './runtime'
import { Chip, formatMoment, shortCommitId } from './shared'
import { architectureMetricGroups } from './architecture-metrics-catalog'

type Observation = ReliabilityContract.ArchitectureObservationView
type Language = 0 | 1
type Value = NonNullable<Observation['values']>[number]
const metricDefinitions = new Map(
  architectureMetricGroups.flatMap((group) =>
    group.metrics.map((metric) => [metric.key, metric] as const),
  ),
)

const scopes = {
  commit: ['契约与提交', 'Contract and commit'],
  task: ['任务与变更', 'Tasks and changes'],
  deployment: ['部署与交付', 'Deployments and delivery'],
  runtime: ['运行窗口', 'Runtime windows'],
  scenario: ['验证场景', 'Validation scenarios'],
  experiment: ['实验和对照组', 'Experiments and treatments'],
} satisfies Record<Observation['scope'], readonly [string, string]>

const text = {
  heading: ['按对象观测', 'Observations by subject'],
  subtitle: [
    '提交证据跟随所选 SHA。任务、部署和运行读取报告窗口，场景与实验显示采样时的范围。',
    'Commit evidence follows the selected SHA. Tasks, deployments and runtime follow the report window. Scenarios and experiments show their sampled scope.',
  ],
  missing: ['等有效样本', 'Awaiting eligible samples'],
  noApplicableSamples: ['无适用样本', 'No applicable samples'],
  measured: ['已观测', 'Observed'],
  measuredZero: ['已观测 · 零值', 'Observed · zero'],
  partial: ['部分证据', 'Partial evidence'],
  samples: ['样本', 'Samples'],
  source: ['来源', 'Source'],
  numerator: ['分子', 'Numerator'],
  denominator: ['分母', 'Denominator'],
  eligible: ['纳入范围', 'Eligible population'],
  window: ['观察窗口', 'Observation window'],
  excluded: ['排除原因', 'Exclusion reasons'],
  through: ['截至', 'Through'],
  select: ['所选提交缺有效证据', 'No evidence for the selected commit'],
  noSamplesNote: [
    '存在证据批次，但窗口内没有适用样本。',
    'Evidence batches exist, but no sample applies in this window.',
  ],
  zeroNote: ['已观测到零值，不是缺失证据。', 'Observed zero; this is not missing evidence.'],
  completeness: ['完整度', 'Completeness'],
} as const

const completenessLabels = {
  missing: ['缺失', 'Missing'],
  partial: ['部分', 'Partial'],
  complete: ['完整', 'Complete'],
} satisfies Record<Observation['completeness'], readonly [string, string]>

function valueText(value: Value): string {
  if (value.value === null) return '—'
  if (value.unit === 'ratio') return (100 * value.value).toFixed(1) + '%'
  if (value.unit === 'ms') return value.value.toFixed(1) + ' ms'
  if (value.unit === 'seconds') return value.value.toFixed(1) + ' s'
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 }).format(value.value)
}

function isMeasuredZero(reading: Observation): boolean {
  return (
    reading.state === 'measured' &&
    reading.values.some(({ value }) => value === 0) &&
    reading.values.every(({ value }) => value === null || value === 0)
  )
}

function stateLabel(state: Observation['state'], zero: boolean, language: Language): string {
  if (state === 'missing') return text.missing[language]
  if (state === 'no-applicable-samples') return text.noApplicableSamples[language]
  return zero ? text.measuredZero[language] : text.measured[language]
}

function windowText(reading: Observation, language: Language): string {
  const end = formatMoment(reading.to)
  return reading.from === null
    ? text.through[language] + ' ' + end
    : formatMoment(reading.from) + ' – ' + end
}

function scopeNote(reading: Observation, language: Language) {
  const window = h(
    'span',
    { className: 'flb-arch-observed-window' },
    text.window[language] + ' ' + windowText(reading, language),
  )
  if (reading.scope === 'commit' && reading.commit !== null) {
    return h(
      'span',
      { className: 'flb-arch-observed-scope' },
      h('code', { title: reading.commit }, shortCommitId(reading.commit)),
      ' · ',
      window,
    )
  }
  return window
}

function valueRow(value: Value, language: Language) {
  const counts =
    value.numerator === null
      ? text.denominator[language] + ' ' + value.denominator
      : text.numerator[language] +
        ' ' +
        value.numerator +
        ' / ' +
        text.denominator[language] +
        ' ' +
        value.denominator
  return h(
    'div',
    { key: value.label[1], 'data-architecture-value': value.label[1] },
    h('dt', null, value.label[language]),
    h('dd', value.value === 0 ? { 'data-observed-zero': 'true' } : null, valueText(value)),
    h('dt', { className: 'flb-arch-value-counts' }, counts),
  )
}

function exclusions(reading: Observation, language: Language) {
  if (reading.exclusions.length === 0) return null
  return h(
    'div',
    { className: 'flb-arch-exclusions flb-rel-note' },
    h('p', { className: 'flb-arch-observed-meta' }, text.excluded[language]),
    h(
      'ul',
      { className: 'flb-arch-exclusions-list' },
      reading.exclusions.map(({ reason, count }) =>
        h(
          'li',
          { key: reason, 'data-architecture-exclusion': reason },
          h('code', null, reason),
          ' × ' + count,
        ),
      ),
    ),
  )
}

interface RowStatus {
  readonly applicable: boolean
  readonly state: Observation['state']
  readonly status: Observation['status']
  readonly completeness: Observation['completeness']
  readonly zero: boolean
}

function rowStatusOf(reading: Observation, selected: string | undefined): RowStatus {
  const applicable = reading.scope !== 'commit' || selected === reading.commit
  return {
    applicable,
    state: applicable ? reading.state : 'missing',
    status: applicable ? reading.status : 'missing',
    completeness: applicable ? reading.completeness : 'missing',
    zero: applicable && isMeasuredZero(reading),
  }
}

function observationHeader(reading: Observation, language: Language, row: RowStatus) {
  const metric = metricDefinitions.get(reading.key)
  return h(
    'header',
    null,
    h('h5', null, metric?.label[language] ?? reading.key),
    h(
      Chip,
      { tone: row.state === 'measured' ? 'success' : 'idle' },
      stateLabel(row.state, row.zero, language),
    ),
    row.status === 'partial' ? h(Chip, { tone: 'warn' }, text.partial[language]) : null,
  )
}

function observationMeta(reading: Observation, language: Language, row: RowStatus) {
  if (!row.applicable) {
    return h('p', { className: 'flb-arch-observed-meta' }, text.select[language])
  }
  return h(
    'p',
    { className: 'flb-arch-observed-meta' },
    reading.cohort,
    ' ',
    scopeNote(reading, language),
    ' ',
    text.samples[language] + ' ' + reading.samples,
    ' ',
    h(
      'span',
      {
        className: 'flb-arch-observed-completeness',
        'data-observation-completeness': row.completeness,
      },
      text.completeness[language] + ' ' + completenessLabels[row.completeness][language],
    ),
  )
}

function observationNotes(reading: Observation, language: Language, row: RowStatus) {
  const metric = metricDefinitions.get(reading.key)
  return [
    row.status === 'missing' && metric?.missing !== undefined
      ? h('p', { key: 'missing', className: 'flb-rel-note' }, metric.missing[language])
      : null,
    row.state === 'no-applicable-samples'
      ? h('p', { key: 'no-samples', className: 'flb-rel-note' }, text.noSamplesNote[language])
      : null,
    row.zero ? h('p', { key: 'zero', className: 'flb-rel-note' }, text.zeroNote[language]) : null,
  ]
}

function observationValues(reading: Observation, language: Language, state: Observation['state']) {
  if (state === 'missing') return null
  return h(
    'dl',
    { className: 'flb-arch-values' },
    reading.values.map((value) => valueRow(value, language)),
  )
}

function sourcesBlock(reading: Observation, language: Language) {
  if (reading.sources.length === 0) return null
  return h(
    'details',
    { className: 'flb-arch-guide' },
    h('summary', null, text.source[language]),
    h(
      'ul',
      null,
      reading.sources.map((source) => h('li', { key: source }, source)),
    ),
  )
}

function observationRow(reading: Observation, language: Language, selected: string | undefined) {
  const row = rowStatusOf(reading, selected)
  return h(
    'article',
    {
      className: 'flb-arch-observed-row',
      key: reading.key + ':' + (reading.cohort ?? ''),
      'data-architecture-scope-metric': reading.key,
      'data-observation-state': row.state,
      'data-observation-completeness': row.completeness,
    },
    observationHeader(reading, language, row),
    h(
      'p',
      { className: 'flb-rel-note' },
      text.eligible[language] + '  ' + reading.population[language],
    ),
    observationMeta(reading, language, row),
    observationNotes(reading, language, row),
    observationValues(reading, language, row.state),
    row.applicable ? exclusions(reading, language) : null,
    row.applicable ? sourcesBlock(reading, language) : null,
  )
}

function rowsForSelection(readings: readonly Observation[], selected: string | undefined) {
  const commits = new Map<string, Observation>()
  const others = []
  for (const row of readings) {
    if (row.scope !== 'commit') others.push(row)
    else if (row.commit === selected || !commits.has(row.key)) commits.set(row.key, row)
  }
  return [...commits.values(), ...others]
}

export function ArchitectureObservations(props: {
  readonly readings: readonly Observation[]
  readonly language: Language
  readonly selected: string | undefined
}) {
  const { language, selected } = props
  const readings = rowsForSelection(props.readings, selected)
  return h(
    'section',
    { className: 'flb-arch-observed', 'aria-label': text.heading[language] },
    h('h4', null, text.heading[language]),
    h('p', { className: 'flb-arch-description' }, text.subtitle[language]),
    Object.entries(scopes).map(([scope, label]) => {
      const rows = readings.filter((row) => row.scope === scope)
      if (rows.length === 0) return null
      const available = rows.filter(
        (row) => row.state === 'measured' && (row.scope !== 'commit' || selected === row.commit),
      ).length
      return h(
        'details',
        { key: scope, className: 'flb-arch-observed-group', open: scope === 'runtime' },
        h(
          'summary',
          null,
          h('strong', null, label[language]),
          h('span', null, available + '/' + rows.length),
        ),
        rows.map((row) => observationRow(row, language, selected)),
      )
    }),
  )
}
