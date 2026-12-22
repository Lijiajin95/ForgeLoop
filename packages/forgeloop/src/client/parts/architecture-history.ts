import { messageOf } from './part-01'
import { ReactRuntime, h } from './runtime'
import { Chip, formatMoment, shortCommitId } from './shared'
import { ArchitectureObservations } from './architecture-observations'
import { ArchitectureP1Section } from './architecture-p1'
import { architectureMetricGroups } from './architecture-metrics-catalog'

type Point = ReliabilityContract.ArchitectureCommitPoint
type StructuralMetric = keyof NonNullable<Point['metrics']>
type CapabilityCheck = {
  readonly metric: string
  readonly evidence: ReliabilityContract.ArchitectureMetricEvidence
}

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
const capabilityRows = [
  'recovery',
  'idempotency-consistency',
  'platform-compatibility',
  'replacement-cost',
] as const
const guideTopics = {
  boundary: ['guideBoundaryChecks', 'guideBoundaryChanges'],
  propagation: ['guidePropagationBaseline', 'guidePropagationScale'],
  diffusion: ['guideDiffusionFiles', 'guideDiffusionTasks'],
  capabilities: ['guideCapabilitiesProof', 'guideCapabilitiesWindow'],
} satisfies Record<Observation, readonly string[]>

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
          h('title', null, point.commit + ' ' + display(props.metric.unit, value)),
        ),
        index === 0 || index === values.length - 1
          ? h(
              'text',
              { x: x(index), y: 166, textAnchor: index === 0 ? 'start' : 'end' },
              h('title', null, point.commit),
              shortCommitId(point.commit),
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
    h('code', { title: point.commit }, shortCommitId(point.commit)),
    formatMoment(point.committedAt),
    point.parentCommit != null
      ? h(
          'span',
          null,
          t('reliability.architecture.parent'),
          ' ',
          h('code', { title: point.parentCommit }, shortCommitId(point.parentCommit)),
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
    comparable
      ? h('p', { className: 'flb-rel-note' }, t('reliability.architecture.deltaNote'))
      : null,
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

function readCapabilityEvidence(current: Point | undefined, points: readonly Point[]) {
  const checks = capabilityRows.flatMap((metric) => {
    const evidence = current?.evidence?.[metric]
    return evidence ? [{ metric, evidence }] : []
  })
  const evidenceCommit =
    checks.length === 0
      ? points.findLast((point) => capabilityRows.some((metric) => point.evidence?.[metric]))
          ?.commit
      : undefined
  return { checks, evidenceCommit }
}

function observationPicker(props: {
  t: Translator
  active: Observation
  point: Point | undefined
  capabilityCount: number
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
    capabilities:
      props.capabilityCount === 0
        ? noData
        : t('reliability.architecture.capabilityCount', {
            count: props.capabilityCount,
            total: capabilityRows.length,
          }),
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
                h('td', { title: point.commit }, shortCommitId(point.commit)),
                h('td', null, formatMoment(point.committedAt)),
                h('td', null, display(metric.unit, reading(point, metric.key))),
              ),
            ),
        ),
      ),
    ),
  )
}

const definitionsNeeded = new Set([
  'required-relations',
  'boundary-leaks',
  'rule-evidence',
  'policy-exceptions',
  'weighted-propagation',
  'external-dependency-concentration',
  'decoupling-level',
  'semantic-cohesion',
  'architectural-smells',
  'compatibility-and-retirement',
  'data-ownership-coupling',
  'testability',
  'availability',
  'authorization-coverage',
])

function libraryMappingDetails(point: Point | undefined, language: 0 | 1) {
  const review = point?.evidence?.['library-mapping-review']
  if (!review) return null
  return h(
    'details',
    { className: 'flb-arch-guide', 'data-architecture-library': true },
    h(
      'summary',
      null,
      language === 0 ? '需求库与实现映射' : 'Requirement library and implementation mappings',
    ),
    h('p', null, review.summary[language]),
    h(
      'p',
      null,
      language === 0
        ? '在需求库的已确认版本中登记组件职责和适用提交。下列源码引用可用于复核职责。'
        : 'Record responsibilities and the applicable commit in a confirmed library version. Review cited sources before assigning responsibility.',
    ),
    h(
      'dl',
      null,
      review.values?.map((item, i) =>
        h(
          'div',
          { key: i },
          h('dt', null, item.label[language]),
          h(
            'dd',
            { style: { overflowWrap: 'anywhere' } },
            item.label[1] === 'Suggested component mapping'
              ? h(
                  'details',
                  null,
                  h('summary', null, language === 0 ? '查看可编辑的草案' : 'View editable draft'),
                  h('pre', { style: { whiteSpace: 'pre-wrap' } }, item.value),
                )
              : item.value,
          ),
        ),
      ),
    ),
  )
}

function catalogReading(
  t: Translator,
  language: 0 | 1,
  point: Point | undefined,
  definition: (typeof definitions)[number],
) {
  const value = reading(point, definition.key)
  if (value !== null) return display(definition.unit, value)
  const evidence = point?.evidence?.[definition.key]
  if (!evidence) {
    const status = definitionsNeeded.has(definition.key) ? 'needsDefinition' : 'needsData'
    return t('reliability.architecture.catalogStatus.' + status)
  }
  const { status, source, summary, values } = evidence
  const label = status === 'partial' ? 'catalogStatus.partial' : 'capabilityScenario.' + status
  return h(
    'div',
    null,
    h(
      Chip,
      { tone: status === 'pass' ? 'success' : status === 'fail' ? 'error' : 'idle' },
      t('reliability.architecture.' + label),
    ),
    h('p', { className: 'flb-rel-note' }, summary[language]),
    values?.[0]
      ? h('p', { className: 'flb-rel-note' }, values[0].label[language] + ' · ' + values[0].value)
      : null,
    values !== undefined && values.length > 1
      ? h(
          'details',
          null,
          h('summary', null, t('reliability.architecture.catalogValues')),
          h(
            'ul',
            null,
            values
              .slice(1)
              .map(({ label, value }) =>
                h('li', { key: label[1] }, label[language] + ' · ' + value),
              ),
          ),
        )
      : null,
    h('p', { className: 'flb-rel-note' }, source),
  )
}

function measurementCatalog(
  t: Translator,
  point: Point | undefined,
  language: 0 | 1,
  scoped: ReadonlySet<string>,
) {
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
              group.metrics
                .filter(({ key }) => !scoped.has(key) || point?.evidence?.[key] !== undefined)
                .map((definition) => {
                  const value = reading(point, definition.key)
                  const method = definition.method[language]
                  const missing = (definition.missing ?? group.missing)[language]
                  return h(
                    'tr',
                    { key: definition.key, 'data-architecture-metric': definition.key },
                    h('th', { scope: 'row' }, definition.label[language]),
                    h('td', null, catalogReading(t, language, point, definition)),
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

function EvaluationButton(props: {
  t: Translator
  commit: string
  onEvaluate: (commit: string) => Promise<void>
}) {
  const { t, commit, onEvaluate } = props
  const [progress, setProgress] = ReactRuntime.useState<{
    busy: boolean
    commit: string
    error: string
  }>({
    busy: false,
    commit: '',
    error: '',
  })
  const evaluate = () => {
    if (progress.busy) return
    setProgress({ busy: true, commit, error: '' })
    void onEvaluate(commit).then(
      () => setProgress({ busy: false, commit, error: '' }),
      (error: unknown) => setProgress({ busy: false, commit, error: messageOf(error) }),
    )
  }
  return h(
    'div',
    { className: 'flb-card-actions' },
    h(
      'button',
      {
        type: 'button',
        className: 'flb-refresh',
        title: commit,
        disabled: progress.busy,
        'aria-busy': progress.busy,
        onClick: evaluate,
      },
      t(
        progress.busy ? 'reliability.architecture.evaluating' : 'reliability.architecture.evaluate',
      ),
    ),
    progress.commit === '' || progress.busy
      ? null
      : h(
          'span',
          {
            role: progress.error === '' ? 'status' : 'alert',
            className: progress.error === '' ? 'flb-card-action-message' : 'flb-card-failure',
          },
          progress.error === ''
            ? t('reliability.architecture.evaluated', { commit: shortCommitId(progress.commit) })
            : t('reliability.architecture.evaluateFailed', {
                commit: shortCommitId(progress.commit),
                error: progress.error,
              }),
        ),
  )
}

function commitPicker(props: {
  t: Translator
  points: readonly Point[]
  selected: string
  unmeasuredHead: string | undefined
  earlier: readonly Point[]
  baseline: string
  automatic: Point | undefined
  compare: boolean
  onSelect: (value: string) => void
  onBaseline: (value: string) => void
  onEvaluate: ((commit: string) => Promise<void>) | undefined
}) {
  const { t, selected, earlier, automatic } = props
  function options(points: readonly Point[]) {
    return [...points]
      .reverse()
      .map((point) =>
        h(
          'option',
          { key: point.commit, value: point.commit, title: point.commit },
          shortCommitId(point.commit) + ' · ' + formatMoment(point.committedAt),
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
          value: selected,
          title: selected,
          onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
            props.onSelect(event.currentTarget.value),
        },
        props.unmeasuredHead === undefined
          ? null
          : h(
              'option',
              { value: props.unmeasuredHead, title: props.unmeasuredHead },
              t('reliability.architecture.headUnmeasured', {
                commit: shortCommitId(props.unmeasuredHead),
              }),
            ),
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
              title: props.baseline || automatic?.commit,
              onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
                props.onBaseline(event.currentTarget.value),
            },
            h(
              'option',
              { value: '', title: automatic?.commit },
              automatic
                ? t('reliability.architecture.automaticBaseline', {
                    commit: shortCommitId(automatic.commit),
                  })
                : t('reliability.architecture.noBaseline'),
            ),
            options(earlier),
          ),
        )
      : null,
    props.onEvaluate
      ? h(EvaluationButton, { t, commit: selected, onEvaluate: props.onEvaluate })
      : null,
  )
}

function capabilityDetails(props: {
  t: Translator
  language: 0 | 1
  checks: readonly CapabilityCheck[]
  evidenceCommit: string | undefined
  onSelect: (commit: string) => void
  onOpenEvidence: (() => void) | undefined
}) {
  const { t, language, checks, evidenceCommit } = props
  return h(
    'div',
    { className: 'flb-arch-capabilities' },
    h(
      'p',
      { className: 'flb-arch-description' },
      t(
        checks.length === 0
          ? 'reliability.architecture.capabilitiesMissing'
          : 'reliability.architecture.capabilitiesScoped',
      ),
    ),
    h(
      'ul',
      null,
      capabilityRows.map((metric) => {
        const check = checks.find((item) => item.metric === metric)?.evidence
        const outcome = check?.status
        return h(
          'li',
          { key: metric, 'data-architecture-capability': metric },
          h(
            'div',
            null,
            metricOf(language, metric).label,
            check ? h('p', { className: 'flb-rel-note' }, check.summary[language]) : null,
          ),
          check
            ? h(
                Chip,
                { tone: outcome === 'pass' ? 'success' : outcome === 'fail' ? 'error' : 'idle' },
                t(
                  outcome === 'partial'
                    ? 'reliability.architecture.catalogStatus.partial'
                    : 'reliability.architecture.capabilityScenario.' + outcome,
                ),
              )
            : h(Chip, { tone: 'idle' }, t('reliability.architecture.unavailable')),
        )
      }),
    ),
    evidenceCommit !== undefined
      ? h(
          'button',
          {
            type: 'button',
            className: 'flb-card-action',
            title: evidenceCommit,
            onClick: () => props.onSelect(evidenceCommit),
          },
          t('reliability.architecture.openCapabilityCommit', {
            commit: shortCommitId(evidenceCommit),
          }),
        )
      : null,
    props.onOpenEvidence
      ? h(
          'button',
          { type: 'button', className: 'flb-card-action', onClick: props.onOpenEvidence },
          t('reliability.architecture.openEvidence'),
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
  checks: readonly CapabilityCheck[]
  evidenceCommit: string | undefined
  onSelect: (commit: string) => void
  onOpenEvidence: (() => void) | undefined
}) {
  const { t, language, selected, baseline } = props
  const metrics = (keys: readonly string[]) => keys.map((key) => metricOf(language, key))
  if (props.observation === 'capabilities') {
    return capabilityDetails(props)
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

function readingGuide(t: Translator, observation: Observation) {
  return h(
    'details',
    { className: 'flb-rel-trend-table flb-arch-guide' },
    h('summary', null, t('reliability.architecture.readingGuide')),
    h(
      'ul',
      null,
      guideTopics[observation].map((topic) =>
        h('li', { key: topic }, t('reliability.architecture.' + topic)),
      ),
    ),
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
    h(
      'p',
      { className: 'flb-arch-trend-note' },
      h('span', null, t('reliability.architecture.scopeNote')),
      reading(current, metric.key) === null
        ? null
        : h('span', null, t('reliability.architecture.trendCurrent')),
      reading(props.baseline, metric.key) === null
        ? null
        : h('span', null, t('reliability.architecture.trendBaseline')),
    ),
    historyTable(t, points, metric),
  )
}

function commitSelection(
  points: readonly Point[],
  head: string | undefined,
  selected: string,
  baselineKey: string,
) {
  const unmeasuredHead = points.some(({ commit }) => commit === head) ? undefined : head
  const selectedCommit =
    selected === head || points.some(({ commit }) => commit === selected)
      ? selected
      : (head ?? points.at(-1)?.commit)
  const index = points.findIndex(({ commit }) => commit === selectedCommit)
  const current = points[index]
  const earlier = index < 0 ? points : points.slice(0, index)
  const parentCommit = current?.parentCommit
  const automatic =
    parentCommit == null ? earlier.at(-1) : earlier.find(({ commit }) => commit === parentCommit)
  const explicit = earlier.find(({ commit }) => commit === baselineKey)
  const baseline = explicit ?? automatic
  return { selectedCommit, current, earlier, unmeasuredHead, automatic, explicit, baseline }
}

export function ArchitectureHistory(props: {
  t: Translator
  points: readonly Point[]
  scopedReadings?: readonly ReliabilityContract.ArchitectureObservationView[] | undefined
  architectureP1?: ReliabilityContract.ArchitectureP1View | undefined
  head?: string | undefined
  onEvaluate?: ((commit: string) => Promise<void>) | undefined
  onOpenEvidence?: () => void
}) {
  const { t, points } = props
  const [selected, setSelected] = ReactRuntime.useState('')
  const [metricKey, setMetric] = ReactRuntime.useState('')
  const [observation, setObservation] = ReactRuntime.useState<Observation>('propagation')
  const [baselineKey, setBaseline] = ReactRuntime.useState('')
  const { selectedCommit, current, earlier, unmeasuredHead, automatic, explicit, baseline } =
    commitSelection(points, props.head, selected, baselineKey)
  const { checks, evidenceCommit } = readCapabilityEvidence(current, points)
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
    selectedCommit !== undefined
      ? commitPicker({
          t,
          points,
          selected: selectedCommit,
          unmeasuredHead,
          earlier,
          baseline: explicit?.commit ?? '',
          automatic,
          compare: current !== undefined && observation === 'propagation',
          onSelect: setSelected,
          onBaseline: setBaseline,
          onEvaluate: props.onEvaluate,
        })
      : null,
    observationPicker({
      t,
      active: observation,
      point: current,
      capabilityCount: checks.length,
      onChange: setObservation,
    }),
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
        checks,
        evidenceCommit,
        onSelect: setSelected,
        onOpenEvidence: props.onOpenEvidence,
      }),
      readingGuide(t, observation),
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
    props.architectureP1 === undefined
      ? null
      : h(ArchitectureP1Section, { t, view: props.architectureP1 }),
    libraryMappingDetails(current, language),
    props.scopedReadings === undefined
      ? null
      : h(ArchitectureObservations, {
          readings: props.scopedReadings,
          language,
          selected: selectedCommit,
        }),
    measurementCatalog(t, current, language, new Set(props.scopedReadings?.map(({ key }) => key))),
  )
}

export const architectureP1Zh = {
  'reliability.architecture.p1.title': '架构 P1 维度',
  'reliability.architecture.p1.meta.head': '当前提交',
  'reliability.architecture.p1.meta.generatedAt': '生成时间',
  'reliability.architecture.p1.meta.algorithm': '算法版本',
  'reliability.architecture.p1.local.title': '局部复杂度与职责',
  'reliability.architecture.p1.local.current': '当前',
  'reliability.architecture.p1.local.baseline': '基线',
  'reliability.architecture.p1.local.delta': '变化',
  'reliability.architecture.p1.local.metric': '指标',
  'reliability.architecture.p1.local.baselineNote': '基线与变化相对上一个序列点。',
  'reliability.architecture.p1.local.currentCommit': '当前提交',
  'reliability.architecture.p1.local.baselineCommit': '基线提交',
  'reliability.architecture.p1.local.noBaseline': '暂无上一个序列点',
  'reliability.architecture.p1.local.sloc': '总 SLOC',
  'reliability.architecture.p1.local.functions': '函数数',
  'reliability.architecture.p1.local.cyclomaticSum': '圈复杂度合计',
  'reliability.architecture.p1.local.highComplexityCount': '高复杂度函数数',
  'reliability.architecture.p1.local.highComplexityRatio': '高复杂度函数占比',
  'reliability.architecture.p1.local.cognitiveSum': '认知复杂度合计',
  'reliability.architecture.p1.local.maxNestingDepth': '最大嵌套深度',
  'reliability.architecture.p1.local.gini': '复杂度集中度（Gini）',
  'reliability.architecture.p1.local.decouplingScore': 'FL-LSPDI 解耦分',
  'reliability.architecture.p1.local.giniNote':
    'Gini 来自当前复杂度快照；历史序列点未保存 Gini，基线显示为 —。',
  'reliability.architecture.p1.local.decouplingNote':
    'FL-LSPDI 是算法推导的结构分区变体，非标准 DL（Decoupling Level）；分数不可与标准 DL 比较或等同。',
  'reliability.architecture.p1.local.trend': '逐提交趋势',
  'reliability.architecture.p1.local.trendCount': '{count} 个提交',
  'reliability.architecture.p1.local.trendCommit': '提交',
  'reliability.architecture.p1.local.trendTime': '时间',
  'reliability.architecture.p1.local.trendCc': 'CC 合计',
  'reliability.architecture.p1.local.trendHigh': '高复杂度数',
  'reliability.architecture.p1.local.trendDecoupling': '解耦分',
  'reliability.architecture.p1.local.trendActive': '活跃风险',
  'reliability.architecture.p1.local.trendNew': '新增风险',
  'reliability.architecture.p1.local.trendEmpty': '暂无逐提交趋势数据。',
  'reliability.architecture.p1.local.layers': '层分布',
  'reliability.architecture.p1.local.layer': '层',
  'reliability.architecture.p1.local.files': '文件数',
  'reliability.architecture.p1.local.layerFunctions': '函数数',
  'reliability.architecture.p1.local.slocShort': 'SLOC',
  'reliability.architecture.p1.local.ccSumCol': 'CC 合计',
  'reliability.architecture.p1.local.ccMaxCol': 'CC 最大',
  'reliability.architecture.p1.local.highRatio': '高复杂度占比',
  'reliability.architecture.p1.local.highCountCol': '高复杂度',
  'reliability.architecture.p1.local.cognitiveSumShort': '认知合计',
  'reliability.architecture.p1.local.cognitiveCol': '认知',
  'reliability.architecture.p1.local.maxNestingShort': '最大嵌套',
  'reliability.architecture.p1.local.hugeFunctions': '巨型函数',
  'reliability.architecture.p1.local.layersEmpty': '当前快照未提供层分布。',
  'reliability.architecture.p1.local.topFiles': '复杂度最高的文件',
  'reliability.architecture.p1.local.topFilesNote': '按圈复杂度合计降序；函数明细可展开。',
  'reliability.architecture.p1.local.file': '文件',
  'reliability.architecture.p1.local.layerCol': '层',
  'reliability.architecture.p1.local.fileFunctions': '函数数',
  'reliability.architecture.p1.local.fanIn': 'fanIn',
  'reliability.architecture.p1.local.fanOut': 'fanOut',
  'reliability.architecture.p1.local.transitiveImpact': '传递影响',
  'reliability.architecture.p1.local.functionsDrilldown': '函数明细（{count}）',
  'reliability.architecture.p1.local.functionsNone':
    '该文件未出现在视图提供的函数明细中（视图仅含全局前 150 个高复杂度函数）。',
  'reliability.architecture.p1.local.functionsScope':
    '函数明细来自视图提供的全局前 150 个高复杂度函数；未列出的文件并非没有函数。',
  'reliability.architecture.p1.local.functionName': '函数',
  'reliability.architecture.p1.local.functionKind': '类型',
  'reliability.architecture.p1.local.functionLine': '行',
  'reliability.architecture.p1.local.functionSloc': 'SLOC',
  'reliability.architecture.p1.local.functionCc': 'CC',
  'reliability.architecture.p1.local.functionCognitive': '认知',
  'reliability.architecture.p1.local.functionNesting': '嵌套',
  'reliability.architecture.p1.local.functionParams': '参数',
  'reliability.architecture.p1.local.functionBranches': '分支',
  'reliability.architecture.p1.local.functionReturns': '返回',
  'reliability.architecture.p1.local.functionTryCatch': 'try/catch',
  'reliability.architecture.p1.local.functionCalls': '调用',
  'reliability.architecture.p1.local.functionMutations': '状态写入',
  'reliability.architecture.p1.local.filesEmpty': '当前快照未提供文件复杂度。',
  'reliability.architecture.p1.risk.title': '候选风险',
  'reliability.architecture.p1.risk.label': '候选风险',
  'reliability.architecture.p1.risk.note':
    '候选风险来自启发式阈值与结构化事实，是需要人工复核的线索，不是已确认的架构腐化或违规结论。',
  'reliability.architecture.p1.risk.total': '候选风险 {count} 条',
  'reliability.architecture.p1.risk.shown': '显示前 {shown} 条（共 {total} 条）',
  'reliability.architecture.p1.risk.confidence': '置信区间',
  'reliability.architecture.p1.risk.condition': '判定条件',
  'reliability.architecture.p1.risk.evidence': '证据',
  'reliability.architecture.p1.risk.files': '涉及文件',
  'reliability.architecture.p1.risk.functions': '涉及函数',
  'reliability.architecture.p1.risk.commits': '涉及提交',
  'reliability.architecture.p1.risk.firstSeen': '首次发现',
  'reliability.architecture.p1.risk.lastSeen': '最近发现',
  'reliability.architecture.p1.risk.sustained': '持续提交数',
  'reliability.architecture.p1.risk.falsePositives': '误报可能',
  'reliability.architecture.p1.risk.none': '当前快照没有候选风险。',
  'reliability.architecture.p1.risk.status.new': '新增',
  'reliability.architecture.p1.risk.status.persisting': '持续',
  'reliability.architecture.p1.risk.status.resolved': '已消除',
  'reliability.architecture.p1.risk.status.reappeared': '重现',
  'reliability.architecture.p1.risk.kindCounts': '按类型',
  'reliability.architecture.p1.risk.statusCounts': '按状态',
  'reliability.architecture.p1.risk.notEvaluated': '未评估类型',
  'reliability.architecture.p1.risk.assessmentReason': '未提供评估原因',
  'reliability.architecture.p1.risk.active': '活跃',
  'reliability.architecture.p1.risk.new': '新增',
  'reliability.architecture.p1.risk.persisting': '持续',
  'reliability.architecture.p1.risk.reappeared': '重现',
  'reliability.architecture.p1.risk.resolved': '已消除',
  'reliability.architecture.p1.risk.newlyResolved': '本次消除',
  'reliability.architecture.p1.risk.unobserved': '未观测',
  'reliability.architecture.p1.risk.evaluatedKinds': '已评估类型',
  'reliability.architecture.p1.risk.notEvaluatedKinds': '未评估类型',
  'reliability.architecture.p1.risk.totalKinds': '类型总数',
  'reliability.architecture.p1.decoupling.title': 'FL-LSPDI 结构解耦',
  'reliability.architecture.p1.decoupling.note':
    'FL-LSPDI 是算法推导的结构分区变体，非标准 DL（Decoupling Level）；分数不可与标准 DL 比较或等同。',
  'reliability.architecture.p1.decoupling.score': '解耦分',
  'reliability.architecture.p1.decoupling.penalty': '惩罚',
  'reliability.architecture.p1.decoupling.status': '状态',
  'reliability.architecture.p1.decoupling.layerOrder': '层顺序（调用方 → 提供方）',
  'reliability.architecture.p1.decoupling.boundaryShare': '跨模块边比例',
  'reliability.architecture.p1.decoupling.upwardShare': '向上层依赖比例',
  'reliability.architecture.p1.decoupling.cyclicShare': '循环文件比例',
  'reliability.architecture.p1.decoupling.module': '模块',
  'reliability.architecture.p1.decoupling.moduleKind': '类型',
  'reliability.architecture.p1.decoupling.moduleLayers': '层',
  'reliability.architecture.p1.decoupling.moduleFiles': '文件数',
  'reliability.architecture.p1.decoupling.scoreContribution': '分数贡献',
  'reliability.architecture.p1.decoupling.penaltyContribution': '惩罚贡献',
  'reliability.architecture.p1.decoupling.penaltyShare': '惩罚占比',
  'reliability.architecture.p1.decoupling.modulesNote':
    '分数等于各模块 scoreContribution 之和：score = Σ(scoreContribution)。',
  'reliability.architecture.p1.decoupling.modulesEmpty': '当前快照未提供解耦模块贡献。',
  'reliability.architecture.p1.decoupling.reasons': '解耦缺失原因',
  'reliability.architecture.p1.decoupling.counts': '文件 {files} · 边 {edges}',
  'reliability.architecture.p1.decoupling.status.measured': '已测量',
  'reliability.architecture.p1.decoupling.status.empty-graph': '空图',
  'reliability.architecture.p1.decoupling.status.incomplete-graph': '依赖图不完整',
  'reliability.architecture.p1.semantic.title': '需求库语义映射与职责',
  'reliability.architecture.p1.semantic.noFormal':
    '尚无正式需求库映射声明（formal = 0，confirmedFormal = 0，ruleDeclared = 0）。正式职责读数不可用；候选映射单独计数，仅作探索性参考，不进入正式结论。',
  'reliability.architecture.p1.semantic.formal': '正式映射',
  'reliability.architecture.p1.semantic.candidates': '候选映射',
  'reliability.architecture.p1.semantic.confirmedFormal': '已确认正式映射',
  'reliability.architecture.p1.semantic.ruleDeclared': '规则直接声明',
  'reliability.architecture.p1.semantic.gitHistoryCandidates': 'Git 历史候选',
  'reliability.architecture.p1.semantic.sourceInferenceCandidates': '源码引用候选',
  'reliability.architecture.p1.semantic.stale': '已失效映射',
  'reliability.architecture.p1.semantic.unconfirmed': '未确认映射',
  'reliability.architecture.p1.semantic.testCoverage': '测试覆盖关系',
  'reliability.architecture.p1.semantic.formalReadings': '正式职责读数',
  'reliability.architecture.p1.semantic.reading': '指标',
  'reliability.architecture.p1.semantic.value': '值',
  'reliability.architecture.p1.semantic.numeratorDenominator': '分子 / 分母',
  'reliability.architecture.p1.semantic.reason': '原因',
  'reliability.architecture.p1.semantic.gaps': '映射缺口',
  'reliability.architecture.p1.semantic.gap.requirementsWithoutImplementationReference':
    '需求无实现引用',
  'reliability.architecture.p1.semantic.gap.rulesWithoutTestCoverage': '规则无测试覆盖',
  'reliability.architecture.p1.semantic.gap.rulesWithoutImplementation': '规则无实现',
  'reliability.architecture.p1.semantic.gap.staleMappingIds': '失效映射',
  'reliability.architecture.p1.semantic.gap.unconfirmedMappingIds': '未确认映射',
  'reliability.architecture.p1.semantic.gap.unmappedProductionFiles': '未映射生产文件',
  'reliability.architecture.p1.semantic.diagnostics': '诊断',
  'reliability.architecture.p1.semantic.empty': '当前报告未提供语义映射结果。',
  'reliability.architecture.p1.semantic.formalReading.componentsPerCapability': '每能力组件数',
  'reliability.architecture.p1.semantic.formalReading.productionFilesPerCapability':
    '每能力生产文件数',
  'reliability.architecture.p1.semantic.formalReading.capabilitiesPerComponent': '每组件能力数',
  'reliability.architecture.p1.semantic.formalReading.implementationLocationsPerRule':
    '每规则实现位置数',
  'reliability.architecture.p1.semantic.formalReading.rulesPerFile': '每文件规则数',
  'reliability.architecture.p1.semantic.formalReading.capabilitySemanticCohesion': '能力语义内聚度',
  'reliability.architecture.p1.semantic.formalReading.responsibilityConcentration': '职责集中度',
  'reliability.architecture.p1.semantic.formalReading.responsibilitySpread': '职责分散度',
  'reliability.architecture.p1.semantic.formalReading.unmappedProductionFileRatio':
    '未映射生产文件比例',
  'reliability.architecture.p1.semantic.formalReading.requirementsWithoutImplementationReferenceRatio':
    '无实现引用需求比例',
  'reliability.architecture.p1.semantic.formalReading.ruleTestCoverageRatio': '规则测试覆盖率',
  'reliability.architecture.p1.evolution.title': '演进成本与治理效果',
  'reliability.architecture.p1.evolution.window': '观察窗口',
  'reliability.architecture.p1.evolution.window.commits': '最近 {count} 个提交',
  'reliability.architecture.p1.evolution.window.days': '最近 {count} 天',
  'reliability.architecture.p1.evolution.window.range': '范围 {from}..{to}',
  'reliability.architecture.p1.evolution.noWindows': '当前报告未提供演进窗口。',
  'reliability.architecture.p1.evolution.selectedCommits': '选中提交',
  'reliability.architecture.p1.evolution.effectiveCommits': '有效生产提交',
  'reliability.architecture.p1.evolution.modifiedFiles': '修改的生产文件',
  'reliability.architecture.p1.evolution.effectiveChanges': '有效变更数',
  'reliability.architecture.p1.evolution.status': '状态',
  'reliability.architecture.p1.evolution.missingReasons': '缺失原因',
  'reliability.architecture.p1.evolution.exclusions': '统计口径与排除',
  'reliability.architecture.p1.evolution.production': '生产源码变更',
  'reliability.architecture.p1.evolution.productionCounts':
    '{changes} 次变更 · {commits} 个提交 · {files} 个文件 · +{added} / -{removed}',
  'reliability.architecture.p1.evolution.formattingOnly': '纯格式化变更',
  'reliability.architecture.p1.evolution.excludedClass': '排除 · {label}',
  'reliability.architecture.p1.evolution.excluded.test': '测试',
  'reliability.architecture.p1.evolution.excluded.build': '构建脚本',
  'reliability.architecture.p1.evolution.excluded.generated': '生成代码',
  'reliability.architecture.p1.evolution.excluded.docs': '文档',
  'reliability.architecture.p1.evolution.excluded.other': '其他',
  'reliability.architecture.p1.evolution.operations': '操作类型',
  'reliability.architecture.p1.evolution.operation.add': '新增',
  'reliability.architecture.p1.evolution.operation.modify': '修改',
  'reliability.architecture.p1.evolution.operation.delete': '删除',
  'reliability.architecture.p1.evolution.operation.rename': '重命名',
  'reliability.architecture.p1.evolution.operation.move': '移动',
  'reliability.architecture.p1.evolution.intersections': '交叉命中',
  'reliability.architecture.p1.evolution.hfhc': '高频 × 高复杂',
  'reliability.architecture.p1.evolution.hfhp': '高频 × 高传播',
  'reliability.architecture.p1.evolution.hotspots': '热点文件',
  'reliability.architecture.p1.evolution.hotspotRank': '排名',
  'reliability.architecture.p1.evolution.hotspotPath': '文件',
  'reliability.architecture.p1.evolution.modificationFrequency': '修改频次',
  'reliability.architecture.p1.evolution.codeChurn': '代码扰动',
  'reliability.architecture.p1.evolution.complexityGrowth': '复杂度增长',
  'reliability.architecture.p1.evolution.transitiveImpactGrowth': '传递影响增长',
  'reliability.architecture.p1.evolution.coChangeCount': '共变次数',
  'reliability.architecture.p1.evolution.flags': '标记',
  'reliability.architecture.p1.evolution.flag.highFrequency': '高频',
  'reliability.architecture.p1.evolution.flag.highComplexity': '高复杂',
  'reliability.architecture.p1.evolution.flag.highPropagation': '高传播',
  'reliability.architecture.p1.evolution.flag.highFrequencyHighComplexity': '高频×高复杂',
  'reliability.architecture.p1.evolution.flag.highFrequencyHighPropagation': '高频×高传播',
  'reliability.architecture.p1.evolution.flag.highFrequencyHighImpact': '高频×高影响',
  'reliability.architecture.p1.evolution.flag.addedInWindow': '窗口内新增',
  'reliability.architecture.p1.evolution.flag.deletedAtEnd': '窗口末删除',
  'reliability.architecture.p1.evolution.hotspotsEmpty': '该窗口没有热点文件数据。',
  'reliability.architecture.p1.evolution.nullNote': 'null 表示缺少对应快照或分母，不等同于 0。',
  'reliability.architecture.p1.evolution.coChanges': '共变文件对',
  'reliability.architecture.p1.evolution.coChangeLeft': '文件 A',
  'reliability.architecture.p1.evolution.coChangeRight': '文件 B',
  'reliability.architecture.p1.evolution.conditionalLeft': 'P(A|B)',
  'reliability.architecture.p1.evolution.conditionalRight': 'P(B|A)',
  'reliability.architecture.p1.evolution.jaccard': 'Jaccard',
  'reliability.architecture.p1.evolution.support': '支持度',
  'reliability.architecture.p1.evolution.crossComponent': '跨组件',
  'reliability.architecture.p1.evolution.crossComponentYes': '跨组件',
  'reliability.architecture.p1.evolution.crossComponentNo': '同组件',
  'reliability.architecture.p1.evolution.crossComponentUnknown': '未知',
  'reliability.architecture.p1.evolution.coChangesEmpty': '该窗口没有共变文件对。',
  'reliability.architecture.p1.evolution.propagation': '加权传播',
  'reliability.architecture.p1.evolution.propagationWindowNote':
    '报告视图只提供 {window} 的加权传播读数；切换窗口不改变此处的加权传播数值。',
  'reliability.architecture.p1.evolution.propagationEmpty': '当前报告未提供加权传播读数。',
  'reliability.architecture.p1.evolution.propagationStatus': '状态',
  'reliability.architecture.p1.evolution.propagationEffective': '有效生产提交数',
  'reliability.architecture.p1.evolution.weightSum': 'ΣW_i',
  'reliability.architecture.p1.evolution.weightSumNote':
    'W_i = F_i / N；一次多文件提交会在每个涉及文件各计一次，因此 ΣW_i 可能大于 1。',
  'reliability.architecture.p1.evolution.normalizedWeightSum': '归一化 ΣW_i',
  'reliability.architecture.p1.evolution.totalExposure': '总暴露',
  'reliability.architecture.p1.evolution.weightedAverageImpact': '加权平均影响',
  'reliability.architecture.p1.evolution.normalizedCost': '归一化加权传播成本',
  'reliability.architecture.p1.evolution.propagationGraph': '依赖图快照',
  'reliability.architecture.p1.evolution.graphComplete': '完整',
  'reliability.architecture.p1.evolution.graphIncomplete': '不完整',
  'reliability.architecture.p1.evolution.propagationMissing': '加权传播缺失原因',
  'reliability.architecture.p1.evolution.topExposure': '暴露最高的文件',
  'reliability.architecture.p1.evolution.topExposureEmpty': '暂无暴露文件读数。',
  'reliability.architecture.p1.evolution.exposurePath': '文件',
  'reliability.architecture.p1.evolution.weight': 'W_i',
  'reliability.architecture.p1.evolution.impacted': 'I_i',
  'reliability.architecture.p1.evolution.exposure': '暴露',
  'reliability.architecture.p1.evolution.highImpact': '高影响',
  'reliability.architecture.p1.evolution.topHighFrequencyHighImpact': '高频 × 高影响',
  'reliability.architecture.p1.evolution.hfhiEmpty': '暂无高频 × 高影响文件。',
  'reliability.architecture.p1.evolution.riskLifecycle': '风险生命周期计数',
  'reliability.architecture.p1.evolution.lifecycleEmpty': '当前快照未提供风险生命周期计数。',
}

export const architectureP1En = {
  'reliability.architecture.p1.title': 'Architecture P1 dimensions',
  'reliability.architecture.p1.meta.head': 'Current commit',
  'reliability.architecture.p1.meta.generatedAt': 'Generated at',
  'reliability.architecture.p1.meta.algorithm': 'Algorithm version',
  'reliability.architecture.p1.local.title': 'Local complexity and responsibility',
  'reliability.architecture.p1.local.current': 'Current',
  'reliability.architecture.p1.local.baseline': 'Baseline',
  'reliability.architecture.p1.local.delta': 'Change',
  'reliability.architecture.p1.local.metric': 'Metric',
  'reliability.architecture.p1.local.baselineNote':
    'Baseline and change are relative to the previous series point.',
  'reliability.architecture.p1.local.currentCommit': 'Current commit',
  'reliability.architecture.p1.local.baselineCommit': 'Baseline commit',
  'reliability.architecture.p1.local.noBaseline': 'No previous series point',
  'reliability.architecture.p1.local.sloc': 'Total SLOC',
  'reliability.architecture.p1.local.functions': 'Functions',
  'reliability.architecture.p1.local.cyclomaticSum': 'Cyclomatic complexity sum',
  'reliability.architecture.p1.local.highComplexityCount': 'High-complexity functions',
  'reliability.architecture.p1.local.highComplexityRatio': 'High-complexity function ratio',
  'reliability.architecture.p1.local.cognitiveSum': 'Cognitive complexity sum',
  'reliability.architecture.p1.local.maxNestingDepth': 'Max nesting depth',
  'reliability.architecture.p1.local.gini': 'Complexity concentration (Gini)',
  'reliability.architecture.p1.local.decouplingScore': 'FL-LSPDI decoupling score',
  'reliability.architecture.p1.local.giniNote':
    'Gini comes from the current complexity snapshot; series points do not store Gini, so the baseline is shown as —.',
  'reliability.architecture.p1.local.decouplingNote':
    'FL-LSPDI is an algorithm-derived structural partition variant, not standard Decoupling Level (DL); the score must not be compared with or reported as DL.',
  'reliability.architecture.p1.local.trend': 'Per-commit trend',
  'reliability.architecture.p1.local.trendCount': '{count} commits',
  'reliability.architecture.p1.local.trendCommit': 'Commit',
  'reliability.architecture.p1.local.trendTime': 'Time',
  'reliability.architecture.p1.local.trendCc': 'CC sum',
  'reliability.architecture.p1.local.trendHigh': 'High-complexity count',
  'reliability.architecture.p1.local.trendDecoupling': 'Decoupling score',
  'reliability.architecture.p1.local.trendActive': 'Active risks',
  'reliability.architecture.p1.local.trendNew': 'New risks',
  'reliability.architecture.p1.local.trendEmpty': 'No per-commit trend data.',
  'reliability.architecture.p1.local.layers': 'Layer distribution',
  'reliability.architecture.p1.local.layer': 'Layer',
  'reliability.architecture.p1.local.files': 'Files',
  'reliability.architecture.p1.local.layerFunctions': 'Functions',
  'reliability.architecture.p1.local.slocShort': 'SLOC',
  'reliability.architecture.p1.local.ccSumCol': 'CC sum',
  'reliability.architecture.p1.local.ccMaxCol': 'CC max',
  'reliability.architecture.p1.local.highRatio': 'High-complexity ratio',
  'reliability.architecture.p1.local.highCountCol': 'High complexity',
  'reliability.architecture.p1.local.cognitiveSumShort': 'Cognitive sum',
  'reliability.architecture.p1.local.cognitiveCol': 'Cognitive',
  'reliability.architecture.p1.local.maxNestingShort': 'Max nesting',
  'reliability.architecture.p1.local.hugeFunctions': 'Huge functions',
  'reliability.architecture.p1.local.layersEmpty': 'No layer distribution in the current snapshot.',
  'reliability.architecture.p1.local.topFiles': 'Top files by complexity',
  'reliability.architecture.p1.local.topFilesNote':
    'Sorted by cyclomatic sum descending; expand a row for function details.',
  'reliability.architecture.p1.local.file': 'File',
  'reliability.architecture.p1.local.layerCol': 'Layer',
  'reliability.architecture.p1.local.fileFunctions': 'Functions',
  'reliability.architecture.p1.local.fanIn': 'fanIn',
  'reliability.architecture.p1.local.fanOut': 'fanOut',
  'reliability.architecture.p1.local.transitiveImpact': 'Transitive impact',
  'reliability.architecture.p1.local.functionsDrilldown': 'Function details ({count})',
  'reliability.architecture.p1.local.functionsNone':
    'This file has no function rows in the view (the view includes only the top 150 high-complexity functions globally).',
  'reliability.architecture.p1.local.functionsScope':
    'Function details come from the view’s top 150 high-complexity functions globally; a file without rows may still contain functions.',
  'reliability.architecture.p1.local.functionName': 'Function',
  'reliability.architecture.p1.local.functionKind': 'Kind',
  'reliability.architecture.p1.local.functionLine': 'Line',
  'reliability.architecture.p1.local.functionSloc': 'SLOC',
  'reliability.architecture.p1.local.functionCc': 'CC',
  'reliability.architecture.p1.local.functionCognitive': 'Cognitive',
  'reliability.architecture.p1.local.functionNesting': 'Nesting',
  'reliability.architecture.p1.local.functionParams': 'Params',
  'reliability.architecture.p1.local.functionBranches': 'Branches',
  'reliability.architecture.p1.local.functionReturns': 'Returns',
  'reliability.architecture.p1.local.functionTryCatch': 'try/catch',
  'reliability.architecture.p1.local.functionCalls': 'Calls',
  'reliability.architecture.p1.local.functionMutations': 'State mutations',
  'reliability.architecture.p1.local.filesEmpty': 'No file complexity in the current snapshot.',
  'reliability.architecture.p1.risk.title': 'Candidate risks',
  'reliability.architecture.p1.risk.label': 'Candidate risk',
  'reliability.architecture.p1.risk.note':
    'Candidate risks come from heuristic thresholds and structured facts. They are leads for review, not confirmed architecture corruption or violations.',
  'reliability.architecture.p1.risk.total': '{count} candidate risks',
  'reliability.architecture.p1.risk.shown': 'Showing first {shown} of {total}',
  'reliability.architecture.p1.risk.confidence': 'Confidence range',
  'reliability.architecture.p1.risk.condition': 'Condition',
  'reliability.architecture.p1.risk.evidence': 'Evidence',
  'reliability.architecture.p1.risk.files': 'Files',
  'reliability.architecture.p1.risk.functions': 'Functions',
  'reliability.architecture.p1.risk.commits': 'Commits',
  'reliability.architecture.p1.risk.firstSeen': 'First seen',
  'reliability.architecture.p1.risk.lastSeen': 'Last seen',
  'reliability.architecture.p1.risk.sustained': 'Sustained commits',
  'reliability.architecture.p1.risk.falsePositives': 'Possible false positives',
  'reliability.architecture.p1.risk.none': 'No candidate risks in the current snapshot.',
  'reliability.architecture.p1.risk.status.new': 'New',
  'reliability.architecture.p1.risk.status.persisting': 'Persisting',
  'reliability.architecture.p1.risk.status.resolved': 'Resolved',
  'reliability.architecture.p1.risk.status.reappeared': 'Reappeared',
  'reliability.architecture.p1.risk.kindCounts': 'By kind',
  'reliability.architecture.p1.risk.statusCounts': 'By status',
  'reliability.architecture.p1.risk.notEvaluated': 'Not evaluated kinds',
  'reliability.architecture.p1.risk.assessmentReason': 'no evaluation reason provided',
  'reliability.architecture.p1.risk.active': 'Active',
  'reliability.architecture.p1.risk.new': 'New',
  'reliability.architecture.p1.risk.persisting': 'Persisting',
  'reliability.architecture.p1.risk.reappeared': 'Reappeared',
  'reliability.architecture.p1.risk.resolved': 'Resolved',
  'reliability.architecture.p1.risk.newlyResolved': 'Newly resolved',
  'reliability.architecture.p1.risk.unobserved': 'Unobserved',
  'reliability.architecture.p1.risk.evaluatedKinds': 'Evaluated kinds',
  'reliability.architecture.p1.risk.notEvaluatedKinds': 'Not evaluated kinds',
  'reliability.architecture.p1.risk.totalKinds': 'Total kinds',
  'reliability.architecture.p1.decoupling.title': 'FL-LSPDI structural decoupling',
  'reliability.architecture.p1.decoupling.note':
    'FL-LSPDI is an algorithm-derived structural partition variant, not standard Decoupling Level (DL); its score must not be compared with or reported as DL.',
  'reliability.architecture.p1.decoupling.score': 'Score',
  'reliability.architecture.p1.decoupling.penalty': 'Penalty',
  'reliability.architecture.p1.decoupling.status': 'Status',
  'reliability.architecture.p1.decoupling.layerOrder': 'Layer order (callers → providers)',
  'reliability.architecture.p1.decoupling.boundaryShare': 'Cross-module edge share',
  'reliability.architecture.p1.decoupling.upwardShare': 'Upward layer edge share',
  'reliability.architecture.p1.decoupling.cyclicShare': 'Cyclic file share',
  'reliability.architecture.p1.decoupling.module': 'Module',
  'reliability.architecture.p1.decoupling.moduleKind': 'Kind',
  'reliability.architecture.p1.decoupling.moduleLayers': 'Layers',
  'reliability.architecture.p1.decoupling.moduleFiles': 'Files',
  'reliability.architecture.p1.decoupling.scoreContribution': 'Score contribution',
  'reliability.architecture.p1.decoupling.penaltyContribution': 'Penalty contribution',
  'reliability.architecture.p1.decoupling.penaltyShare': 'Penalty share',
  'reliability.architecture.p1.decoupling.modulesNote':
    'The score equals the sum of module score contributions: score = Σ(scoreContribution).',
  'reliability.architecture.p1.decoupling.modulesEmpty':
    'No decoupling module contributions in the current snapshot.',
  'reliability.architecture.p1.decoupling.reasons': 'Decoupling missing reasons',
  'reliability.architecture.p1.decoupling.counts': 'Files {files} · Edges {edges}',
  'reliability.architecture.p1.decoupling.status.measured': 'Measured',
  'reliability.architecture.p1.decoupling.status.empty-graph': 'Empty graph',
  'reliability.architecture.p1.decoupling.status.incomplete-graph': 'Incomplete graph',
  'reliability.architecture.p1.semantic.title':
    'Requirement-library semantic mapping and responsibility',
  'reliability.architecture.p1.semantic.noFormal':
    'No formal library mapping declarations exist (formal = 0, confirmedFormal = 0, ruleDeclared = 0). Formal responsibility readings are unavailable; candidate mappings are counted separately and are exploratory only.',
  'reliability.architecture.p1.semantic.formal': 'Formal mappings',
  'reliability.architecture.p1.semantic.candidates': 'Candidate mappings',
  'reliability.architecture.p1.semantic.confirmedFormal': 'Confirmed formal',
  'reliability.architecture.p1.semantic.ruleDeclared': 'Rule-declared',
  'reliability.architecture.p1.semantic.gitHistoryCandidates': 'Git-history candidates',
  'reliability.architecture.p1.semantic.sourceInferenceCandidates': 'Source-inference candidates',
  'reliability.architecture.p1.semantic.stale': 'Stale mappings',
  'reliability.architecture.p1.semantic.unconfirmed': 'Unconfirmed mappings',
  'reliability.architecture.p1.semantic.testCoverage': 'Test coverage relations',
  'reliability.architecture.p1.semantic.formalReadings': 'Formal responsibility readings',
  'reliability.architecture.p1.semantic.reading': 'Metric',
  'reliability.architecture.p1.semantic.value': 'Value',
  'reliability.architecture.p1.semantic.numeratorDenominator': 'Numerator / Denominator',
  'reliability.architecture.p1.semantic.reason': 'Reason',
  'reliability.architecture.p1.semantic.gaps': 'Mapping gaps',
  'reliability.architecture.p1.semantic.gap.requirementsWithoutImplementationReference':
    'Requirements without implementation reference',
  'reliability.architecture.p1.semantic.gap.rulesWithoutTestCoverage':
    'Rules without test coverage',
  'reliability.architecture.p1.semantic.gap.rulesWithoutImplementation':
    'Rules without implementation',
  'reliability.architecture.p1.semantic.gap.staleMappingIds': 'Stale mapping IDs',
  'reliability.architecture.p1.semantic.gap.unconfirmedMappingIds': 'Unconfirmed mapping IDs',
  'reliability.architecture.p1.semantic.gap.unmappedProductionFiles': 'Unmapped production files',
  'reliability.architecture.p1.semantic.diagnostics': 'Diagnostics',
  'reliability.architecture.p1.semantic.empty': 'No semantic mapping results in this report.',
  'reliability.architecture.p1.semantic.formalReading.componentsPerCapability':
    'Components per capability',
  'reliability.architecture.p1.semantic.formalReading.productionFilesPerCapability':
    'Production files per capability',
  'reliability.architecture.p1.semantic.formalReading.capabilitiesPerComponent':
    'Capabilities per component',
  'reliability.architecture.p1.semantic.formalReading.implementationLocationsPerRule':
    'Implementation locations per rule',
  'reliability.architecture.p1.semantic.formalReading.rulesPerFile': 'Rules per file',
  'reliability.architecture.p1.semantic.formalReading.capabilitySemanticCohesion':
    'Capability semantic cohesion',
  'reliability.architecture.p1.semantic.formalReading.responsibilityConcentration':
    'Responsibility concentration',
  'reliability.architecture.p1.semantic.formalReading.responsibilitySpread':
    'Responsibility spread',
  'reliability.architecture.p1.semantic.formalReading.unmappedProductionFileRatio':
    'Unmapped production file ratio',
  'reliability.architecture.p1.semantic.formalReading.requirementsWithoutImplementationReferenceRatio':
    'Requirements without implementation reference ratio',
  'reliability.architecture.p1.semantic.formalReading.ruleTestCoverageRatio':
    'Rule test coverage ratio',
  'reliability.architecture.p1.evolution.title': 'Evolution cost and governance effects',
  'reliability.architecture.p1.evolution.window': 'Observation window',
  'reliability.architecture.p1.evolution.window.commits': 'Last {count} commits',
  'reliability.architecture.p1.evolution.window.days': 'Last {count} days',
  'reliability.architecture.p1.evolution.window.range': 'Range {from}..{to}',
  'reliability.architecture.p1.evolution.noWindows': 'No evolution windows in this report.',
  'reliability.architecture.p1.evolution.selectedCommits': 'Selected commits',
  'reliability.architecture.p1.evolution.effectiveCommits': 'Effective production commits',
  'reliability.architecture.p1.evolution.modifiedFiles': 'Modified production files',
  'reliability.architecture.p1.evolution.effectiveChanges': 'Effective changes',
  'reliability.architecture.p1.evolution.status': 'Status',
  'reliability.architecture.p1.evolution.missingReasons': 'Missing reasons',
  'reliability.architecture.p1.evolution.exclusions': 'Scope and exclusions',
  'reliability.architecture.p1.evolution.production': 'Production source changes',
  'reliability.architecture.p1.evolution.productionCounts':
    '{changes} changes · {commits} commits · {files} files · +{added} / -{removed}',
  'reliability.architecture.p1.evolution.formattingOnly': 'Formatting-only changes',
  'reliability.architecture.p1.evolution.excludedClass': 'Excluded · {label}',
  'reliability.architecture.p1.evolution.excluded.test': 'Test',
  'reliability.architecture.p1.evolution.excluded.build': 'Build',
  'reliability.architecture.p1.evolution.excluded.generated': 'Generated',
  'reliability.architecture.p1.evolution.excluded.docs': 'Docs',
  'reliability.architecture.p1.evolution.excluded.other': 'Other',
  'reliability.architecture.p1.evolution.operations': 'Operations',
  'reliability.architecture.p1.evolution.operation.add': 'Add',
  'reliability.architecture.p1.evolution.operation.modify': 'Modify',
  'reliability.architecture.p1.evolution.operation.delete': 'Delete',
  'reliability.architecture.p1.evolution.operation.rename': 'Rename',
  'reliability.architecture.p1.evolution.operation.move': 'Move',
  'reliability.architecture.p1.evolution.intersections': 'Intersections',
  'reliability.architecture.p1.evolution.hfhc': 'High-frequency × high-complexity',
  'reliability.architecture.p1.evolution.hfhp': 'High-frequency × high-propagation',
  'reliability.architecture.p1.evolution.hotspots': 'Hotspot files',
  'reliability.architecture.p1.evolution.hotspotRank': 'Rank',
  'reliability.architecture.p1.evolution.hotspotPath': 'File',
  'reliability.architecture.p1.evolution.modificationFrequency': 'Modification frequency',
  'reliability.architecture.p1.evolution.codeChurn': 'Code churn',
  'reliability.architecture.p1.evolution.complexityGrowth': 'Complexity growth',
  'reliability.architecture.p1.evolution.transitiveImpactGrowth': 'Transitive impact growth',
  'reliability.architecture.p1.evolution.coChangeCount': 'Co-change count',
  'reliability.architecture.p1.evolution.flags': 'Flags',
  'reliability.architecture.p1.evolution.flag.highFrequency': 'High frequency',
  'reliability.architecture.p1.evolution.flag.highComplexity': 'High complexity',
  'reliability.architecture.p1.evolution.flag.highPropagation': 'High propagation',
  'reliability.architecture.p1.evolution.flag.highFrequencyHighComplexity':
    'High-frequency × high-complexity',
  'reliability.architecture.p1.evolution.flag.highFrequencyHighPropagation':
    'High-frequency × high-propagation',
  'reliability.architecture.p1.evolution.flag.highFrequencyHighImpact':
    'High-frequency × high-impact',
  'reliability.architecture.p1.evolution.flag.addedInWindow': 'Added in window',
  'reliability.architecture.p1.evolution.flag.deletedAtEnd': 'Deleted at end',
  'reliability.architecture.p1.evolution.hotspotsEmpty': 'No hotspot files for this window.',
  'reliability.architecture.p1.evolution.nullNote':
    'null means the snapshot or denominator is missing; it is not zero.',
  'reliability.architecture.p1.evolution.coChanges': 'Co-change pairs',
  'reliability.architecture.p1.evolution.coChangeLeft': 'File A',
  'reliability.architecture.p1.evolution.coChangeRight': 'File B',
  'reliability.architecture.p1.evolution.conditionalLeft': 'P(A|B)',
  'reliability.architecture.p1.evolution.conditionalRight': 'P(B|A)',
  'reliability.architecture.p1.evolution.jaccard': 'Jaccard',
  'reliability.architecture.p1.evolution.support': 'Support',
  'reliability.architecture.p1.evolution.crossComponent': 'Cross-component',
  'reliability.architecture.p1.evolution.crossComponentYes': 'Cross-component',
  'reliability.architecture.p1.evolution.crossComponentNo': 'Same component',
  'reliability.architecture.p1.evolution.crossComponentUnknown': 'Unknown',
  'reliability.architecture.p1.evolution.coChangesEmpty': 'No co-change pairs for this window.',
  'reliability.architecture.p1.evolution.propagation': 'Weighted propagation',
  'reliability.architecture.p1.evolution.propagationWindowNote':
    'The report view exposes weighted propagation only for {window}; changing the window does not change these numbers.',
  'reliability.architecture.p1.evolution.propagationEmpty':
    'No weighted propagation readings in this report.',
  'reliability.architecture.p1.evolution.propagationStatus': 'Status',
  'reliability.architecture.p1.evolution.propagationEffective': 'Effective production commits',
  'reliability.architecture.p1.evolution.weightSum': 'ΣW_i',
  'reliability.architecture.p1.evolution.weightSumNote':
    'W_i = F_i / N. A multi-file commit counts once per file, so sum(W_i) can exceed 1.',
  'reliability.architecture.p1.evolution.normalizedWeightSum': 'Normalized ΣW_i',
  'reliability.architecture.p1.evolution.totalExposure': 'Total exposure',
  'reliability.architecture.p1.evolution.weightedAverageImpact': 'Weighted average impact',
  'reliability.architecture.p1.evolution.normalizedCost': 'Normalized weighted propagation cost',
  'reliability.architecture.p1.evolution.propagationGraph': 'Graph snapshot',
  'reliability.architecture.p1.evolution.graphComplete': 'complete',
  'reliability.architecture.p1.evolution.graphIncomplete': 'incomplete',
  'reliability.architecture.p1.evolution.propagationMissing':
    'Weighted propagation missing reasons',
  'reliability.architecture.p1.evolution.topExposure': 'Top exposure files',
  'reliability.architecture.p1.evolution.topExposureEmpty': 'No exposure files.',
  'reliability.architecture.p1.evolution.exposurePath': 'File',
  'reliability.architecture.p1.evolution.weight': 'W_i',
  'reliability.architecture.p1.evolution.impacted': 'I_i',
  'reliability.architecture.p1.evolution.exposure': 'Exposure',
  'reliability.architecture.p1.evolution.highImpact': 'High impact',
  'reliability.architecture.p1.evolution.topHighFrequencyHighImpact':
    'High-frequency × high-impact',
  'reliability.architecture.p1.evolution.hfhiEmpty': 'No high-frequency × high-impact files.',
  'reliability.architecture.p1.evolution.riskLifecycle': 'Risk lifecycle counts',
  'reliability.architecture.p1.evolution.lifecycleEmpty':
    'No risk lifecycle counts in the current snapshot.',
}

export const architectureZh = {
  ...architectureP1Zh,
  'reliability.architecture.title': '架构演进',
  'reliability.architecture.count': '{count} 个主线提交',
  'reliability.architecture.crossLayerEdges': '跨层依赖边',
  'reliability.architecture.direction': '禁止的层间依赖',
  'reliability.architecture.cycles': '循环依赖分量',
  'reliability.architecture.forbidden': '禁止的宿主模块依赖',
  'reliability.architecture.scope': '结构扫描缺口',
  'reliability.architecture.metric': '趋势指标',
  'reliability.architecture.commit': '分析提交',
  'reliability.architecture.headUnmeasured': '{commit} · HEAD 尚未评估',
  'reliability.architecture.evaluate': '立即评估',
  'reliability.architecture.evaluating': '正在评估…',
  'reliability.architecture.evaluated': '{commit} 的架构度量已更新',
  'reliability.architecture.evaluateFailed': '{commit} 评估失败 · {error}',
  'reliability.architecture.empty': '暂无架构快照。采集提交后刷新度量页。',
  'reliability.architecture.emptyMetric': '该指标暂无可绘制的数据。',
  'reliability.architecture.unavailable': '未评估',
  'reliability.architecture.fitnessValue': '{value} / 上限 {limit}',
  'reliability.architecture.history': '查看逐提交数据',
  'reliability.architecture.parent': '第一父提交',
  'reliability.architecture.catalog': '架构度量方法与数据',
  'reliability.architecture.catalogLanguage': 'zh',
  'reliability.architecture.catalogScope': '数值和证据对应所选提交。窗口统计另列样本范围。',
  'reliability.architecture.catalogStatus.partial': '已有部分数据',
  'reliability.architecture.catalogStatus.needsDefinition': '缺测量定义',
  'reliability.architecture.catalogStatus.needsData': '缺采集或样本',
  'reliability.architecture.catalogValues': '查看观测明细',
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
    '全图 PC = 可达有向对 ÷ 文件数²，包含文件到自身。固定文件范围的 PC 尚未采集。',
  'reliability.architecture.diffusionMissing': '按需求统计的业务组件数、跨界修改和返工尚未采集。',
  'reliability.architecture.capabilitiesMissing':
    '当前没有与所选提交绑定的架构场景验收记录。工程与运行证据按项目时间窗汇总。',
  'reliability.architecture.capabilitiesScoped':
    '这些结果与所选提交绑定。检查结论仅覆盖各项列出的场景。',
  'reliability.architecture.capabilityCount': '{count}/{total} 项有证据',
  'reliability.architecture.capabilityScenario.pass': '局部场景通过',
  'reliability.architecture.capabilityScenario.fail': '局部场景失败',
  'reliability.architecture.openCapabilityCommit': '查看有证据的提交 {commit}',
  'reliability.architecture.evidenceTitle': '工程与运行证据',
  'reliability.architecture.openEvidence': '展开工程与运行证据',
  'reliability.architecture.scopeNote': '横轴按主线提交顺序排列。缺少读数或口径变化时断线。',
  'reliability.architecture.trendCurrent': '竖线标记当前提交。点击数据点可切换提交。',
  'reliability.architecture.trendBaseline': '空心点标记比较基线。',
  'reliability.architecture.deltaNote':
    '变化按原始读数计算。正值表示增加，百分比的变化用百分点（pp）表示。',
  'reliability.architecture.readingGuide': '如何解读',
  'reliability.architecture.guideBoundaryChecks':
    '「通过」表示所选快照符合已检查的契约规则。出现扫描缺口时，先核对文件归属和无法解析的引用。',
  'reliability.architecture.guideBoundaryChanges':
    '新增违规帮助定位本次引入的问题。存续违规是仍待处理的旧问题。核对对应提交的依赖改动可进一步定位来源。',
  'reliability.architecture.guidePropagationBaseline':
    '自动基线优先用第一父提交。历史记录缺少父提交标识时，用上一个测点。也可手动选择更早的提交。',
  'reliability.architecture.guidePropagationScale':
    '文件数增加时，PC 下降仍可能伴随更多可达关系。一起看文件数和可达有向对，再展开逐提交数据定位变化。',
  'reliability.architecture.guideDiffusionFiles':
    '文件、架构层和代码行数来自当前提交与第一父提交的差异。文件移动按旧路径删除和新路径新增计数。',
  'reliability.architecture.guideDiffusionTasks':
    '一项需求可以跨多个提交。判断修改是否变难，要统计整项需求触及的业务组件，并与同类需求比较。',
  'reliability.architecture.guideCapabilitiesProof':
    '恢复和幂等需要故障或重试场景的实际结果。兼容和替换需要受支持版本组合或同一验收场景的结果。',
  'reliability.architecture.guideCapabilitiesWindow':
    '可在工程与运行证据中查找相关记录。用提交身份、场景和验收条件核对后，再用记录判断当前提交。',
}

export const architectureEn = {
  ...architectureP1En,
  'reliability.architecture.title': 'Architecture evolution',
  'reliability.architecture.count': '{count} commits',
  'reliability.architecture.crossLayerEdges': 'Cross-layer edges',
  'reliability.architecture.direction': 'Disallowed layer dependencies',
  'reliability.architecture.cycles': 'Dependency cycle components',
  'reliability.architecture.forbidden': 'Disallowed host modules',
  'reliability.architecture.scope': 'Structural scan gaps',
  'reliability.architecture.metric': 'Trend metric',
  'reliability.architecture.commit': 'Snapshot commit',
  'reliability.architecture.headUnmeasured': '{commit} · Unmeasured HEAD',
  'reliability.architecture.evaluate': 'Evaluate now',
  'reliability.architecture.evaluating': 'Evaluating…',
  'reliability.architecture.evaluated': 'Architecture metrics updated for {commit}',
  'reliability.architecture.evaluateFailed': 'Evaluation failed for {commit} · {error}',
  'reliability.architecture.empty':
    'No architecture snapshots yet. Collect commit metrics, then refresh this tab.',
  'reliability.architecture.emptyMetric': 'No measurements to plot for this metric.',
  'reliability.architecture.unavailable': 'Not assessed',
  'reliability.architecture.fitnessValue': '{value} / limit {limit}',
  'reliability.architecture.history': 'Show data by commit',
  'reliability.architecture.parent': 'First parent',
  'reliability.architecture.catalog': 'Architecture metric methods and readings',
  'reliability.architecture.catalogLanguage': 'en',
  'reliability.architecture.catalogStatus.partial': 'Partial data',
  'reliability.architecture.catalogStatus.needsDefinition': 'Definition needed',
  'reliability.architecture.catalogStatus.needsData': 'Collection or samples needed',
  'reliability.architecture.catalogValues': 'View observations',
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
    'Full-graph PC divides reachable ordered pairs by the square of the file count, including each file’s path to itself. Fixed-scope PC has no readings yet.',
  'reliability.architecture.diffusionMissing':
    'Business components touched, cross-boundary changes and rework per requirement have no readings yet.',
  'reliability.architecture.capabilitiesMissing':
    'Architecture scenario results are unavailable for this commit. Engineering and runtime evidence covers the project reporting window.',
  'reliability.architecture.capabilitiesScoped':
    'These results are bound to the selected commit. Each outcome covers only the scenario shown.',
  'reliability.architecture.capabilityCount': '{count}/{total} with evidence',
  'reliability.architecture.capabilityScenario.pass': 'Scoped check passed',
  'reliability.architecture.capabilityScenario.fail': 'Scoped check failed',
  'reliability.architecture.openCapabilityCommit': 'View evidence for {commit}',
  'reliability.architecture.evidenceTitle': 'Engineering and runtime evidence',
  'reliability.architecture.openEvidence': 'Open engineering and runtime evidence',
  'reliability.architecture.scopeNote':
    'Commits are shown in mainline order. Gaps mark missing readings or a different measurement method.',
  'reliability.architecture.trendCurrent':
    'The vertical line marks the selected commit. Select a point to inspect its commit.',
  'reliability.architecture.trendBaseline': 'The hollow point marks the baseline.',
  'reliability.architecture.deltaNote':
    'Changes use unrounded readings. Positive values indicate increases. Differences between percentages are shown in percentage points (pp).',
  'reliability.architecture.readingGuide': 'How to read this view',
  'reliability.architecture.guideBoundaryChecks':
    'Passing means the selected snapshot meets the rules that were checked. If the scan has gaps, check file ownership and unresolved references first.',
  'reliability.architecture.guideBoundaryChanges':
    'New findings identify issues introduced by this commit. Retained findings are earlier issues still present. Inspect the commit’s dependency changes to locate their source.',
  'reliability.architecture.guidePropagationBaseline':
    'The automatic baseline uses the first parent. Older snapshots without a parent ID use the preceding reading. You can also select an earlier commit.',
  'reliability.architecture.guidePropagationScale':
    'When the file count grows, PC can fall while reachable pairs increase. Read both values alongside the file count, then open the per-commit data to locate the change.',
  'reliability.architecture.guideDiffusionFiles':
    'File, layer and line counts come from the diff against the first parent. Renames count as removal of the old path and addition of the new path.',
  'reliability.architecture.guideDiffusionTasks':
    'A requirement can span several commits. To tell whether changes are getting harder, count business components across the entire requirement and compare similar requirements.',
  'reliability.architecture.guideCapabilitiesProof':
    'Recovery and idempotency need observed fault or retry results. Compatibility and replacement need results from supported version combinations or the same acceptance scenario.',
  'reliability.architecture.guideCapabilitiesWindow':
    'Look for related records in Engineering and runtime evidence. Match the commit, scenario and acceptance criteria before using a result to assess this commit.',
}
