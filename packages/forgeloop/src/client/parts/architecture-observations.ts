import { h } from './runtime'
import { Chip, formatMoment, shortCommitId } from './shared'
import { architectureMetricGroups } from './architecture-metrics-catalog'

type Observation = ReliabilityContract.ArchitectureObservationView
type Language = 0 | 1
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
  partial: ['部分证据', 'Partial evidence'],
  measured: ['已观测', 'Observed'],
  samples: ['样本', 'Samples'],
  source: ['来源', 'Source'],
  denominator: ['分母', 'Denominator'],
  eligible: ['纳入范围', 'Eligible population'],
  through: ['截至', 'Through'],
  select: ['所选提交缺有效证据', 'No evidence for the selected commit'],
} as const

function valueText(value: NonNullable<Observation['values']>[number]): string {
  if (value.value === null) return '—'
  if (value.unit === 'ratio') return (100 * value.value).toFixed(1) + '%'
  if (value.unit === 'ms') return value.value.toFixed(1) + ' ms'
  if (value.unit === 'seconds') return value.value.toFixed(1) + ' s'
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 }).format(value.value)
}

function scopeNote(reading: Observation, language: Language) {
  if (reading.scope === 'commit' && reading.commit !== null) {
    return h('code', { title: reading.commit }, shortCommitId(reading.commit))
  }
  const end = formatMoment(reading.to)
  return reading.from === null
    ? text.through[language] + ' ' + end
    : formatMoment(reading.from) + ' – ' + end
}

function observationRow(reading: Observation, language: Language, selected: string | undefined) {
  const applicable = reading.scope !== 'commit' || selected === reading.commit
  const status = applicable ? reading.status : 'missing'
  const metric = metricDefinitions.get(reading.key)
  return h(
    'article',
    {
      className: 'flb-arch-observed-row',
      key: reading.key + ':' + (reading.cohort ?? ''),
      'data-architecture-scope-metric': reading.key,
    },
    h(
      'header',
      null,
      h('h5', null, metric?.label[language] ?? reading.key),
      h(Chip, { tone: status === 'measured' ? 'success' : 'idle' }, text[status][language]),
    ),
    h(
      'p',
      { className: 'flb-rel-note' },
      text.eligible[language] + '  ' + reading.population[language],
    ),
    applicable
      ? h(
          'p',
          { className: 'flb-arch-observed-meta' },
          reading.cohort,
          ' ',
          scopeNote(reading, language),
          ' ',
          text.samples[language] + ' ' + reading.samples,
        )
      : h('p', { className: 'flb-arch-observed-meta' }, text.select[language]),
    status === 'missing' && metric?.missing !== undefined
      ? h('p', { className: 'flb-rel-note' }, metric.missing[language])
      : null,
    applicable && status !== 'missing'
      ? h(
          'dl',
          { className: 'flb-arch-values' },
          reading.values.map((value) =>
            h(
              'div',
              { key: value.label[1] },
              h('dt', null, value.label[language]),
              h('dd', null, valueText(value)),
              h('dt', null, text.denominator[language] + ' ' + value.denominator),
            ),
          ),
        )
      : null,
    applicable && reading.sources.length > 0
      ? h(
          'details',
          { className: 'flb-arch-guide' },
          h('summary', null, text.source[language]),
          h(
            'ul',
            null,
            reading.sources.map((source) => h('li', { key: source }, source)),
          ),
        )
      : null,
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
        (row) => row.status !== 'missing' && (row.scope !== 'commit' || selected === row.commit),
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
