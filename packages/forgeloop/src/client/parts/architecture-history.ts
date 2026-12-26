import { architectureP1Zh, architectureP1En } from './architecture-p1-labels'
import { messageOf } from './part-01'
import { ReactRuntime, h } from './runtime'
import { Chip, formatMoment, shortCommitId } from './shared'
import { ArchitectureObservations } from './architecture-observations'
import { ArchitectureP1Section } from './architecture-p1'
import { mainlineStatus } from './architecture-sync'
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

function rangeControl(input: {
  observation: Observation
  current: Point | undefined
  baseline: Point | undefined
  reader: Reader | undefined
  zh: boolean
}) {
  const { observation, current, baseline, reader, zh } = input
  if (observation !== 'propagation' || !current || !baseline || !reader) return null
  return h(RangeComparison, {
    reader,
    zh,
    key: baseline.commit + current.commit,
    base: baseline.commit,
    target: current.commit,
  })
}

function RangeComparison(props: { reader: Reader; base: string; target: string; zh: boolean }) {
  const { reader, base, target, zh } = props
  const [text, setText] = ReactRuntime.useState('')
  const [busy, setBusy] = ReactRuntime.useState(false)
  const compare = async () => {
    setBusy(true)
    try {
      const result = await reader.read('architecture-evaluate', {
        action: 'compare',
        base,
        commit: target,
      })
      if (
        result === null ||
        typeof result !== 'object' ||
        !('base' in result) ||
        result.base !== base ||
        !('target' in result) ||
        result.target !== target
      )
        throw new Error(zh ? '比较版本不一致' : 'Commit mismatch')
      setText(rangeText(new Map(Object.entries(result)), zh))
    } catch (error) {
      setText(messageOf(error))
    } finally {
      setBusy(false)
    }
  }
  return h(
    'div',
    { className: 'flb-card-actions' },
    h(
      'button',
      { type: 'button', className: 'flb-refresh', disabled: busy, onClick: () => void compare() },
      busy
        ? zh
          ? '比较中…'
          : 'Comparing…'
        : zh
          ? '比较固定集合与所选区间'
          : 'Compare fixed set and range',
    ),
    h('span', { role: 'status' }, text),
  )
}

function rangeText(values: ReadonlyMap<string, unknown>, zh: boolean) {
  const amount = (key: string) =>
    typeof values.get(key) === 'number' ? String(values.get(key)) : '—'
  const percent = (key: string) => {
    const n = values.get(key)
    return typeof n === 'number' ? (n * 100).toFixed(3) + '%' : '—'
  }
  const parts = [
    amount('common') + (zh ? ' 个共同模块' : ' shared modules'),
    'PC ' + percent('before') + ' → ' + percent('after'),
    (zh ? '可达关系 ' : 'Reachable pairs ') + '+' + amount('added') + ' / −' + amount('removed'),
  ]
  if (values.get('selected') === null)
    parts.push(zh ? '缺少连续第一父区间' : 'No first-parent interval')
  else
    parts.push(
      (zh ? '基线之后的源码变更提交 ' : 'Source changes after baseline ') +
        amount('effective') +
        '/' +
        amount('selected'),
      (zh ? '加权传播 ' : 'Weighted propagation ') + percent('weighted'),
    )
  return parts.join(' · ')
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

function EvaluationProgress(props: {
  t: Translator
  reader: Reader
  ticket: string
  commit: string
}) {
  const { reader, ticket, commit, t } = props
  const zh = t('reliability.architecture.catalogLanguage') === 'zh'
  const [history, setHistory] = ReactRuntime.useState(false)
  const [note, setNote] = ReactRuntime.useState('')
  ReactRuntime.useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const update = async () => {
      try {
        const result = await reader.read(
          'architecture-evaluate',
          { commit, ticket, action: 'progress' },
          controller.signal,
        )
        if (
          !controller.signal.aborted &&
          typeof result === 'object' &&
          result !== null &&
          'phase' in result
        )
          setHistory(result.phase === 'history')
      } catch (error) {
        if (!controller.signal.aborted) setNote(messageOf(error))
      }
      if (!controller.signal.aborted) timer = setTimeout(() => void update(), 3000)
    }
    timer = setTimeout(() => void update(), 1000)
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [reader, ticket, commit])
  const cancel = () => {
    void reader.read('architecture-evaluate', { commit, ticket, action: 'cancel' }).then(
      (value) => {
        if (value === true) setNote(zh ? '正在取消…' : 'Cancelling…')
      },
      (error: unknown) => setNote(messageOf(error)),
    )
  }
  const stages = zh
    ? ['扫描提交', '计算历史窗口和风险']
    : ['Scanning commit', 'Computing history and risks']
  return h(
    'span',
    { role: 'status' },
    h('code', { title: commit }, shortCommitId(commit)),
    ' ',
    stages[history ? 1 : 0],
    ' ',
    note,
    ' ',
    h(
      'button',
      { type: 'button', className: 'flb-refresh', onClick: cancel },
      zh ? '取消评估' : 'Cancel evaluation',
    ),
  )
}

function EvaluationButton(props: {
  t: Translator
  commit: string
  reader?: Reader | undefined
  onEvaluate: (commit: string, ticket?: string) => Promise<void>
}) {
  const { t, commit, onEvaluate } = props
  const [progress, setProgress] = ReactRuntime.useState<{
    busy: boolean
    ticket?: string
    commit: string
    error: string
  }>({
    busy: false,
    commit: '',
    error: '',
  })
  const evaluate = () => {
    if (progress.busy) return
    const ticket = crypto.randomUUID()
    setProgress({ busy: true, commit, ticket, error: '' })
    void onEvaluate(commit, ticket).then(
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
    progress.busy && progress.ticket !== undefined && props.reader
      ? h(EvaluationProgress, {
          t,
          reader: props.reader,
          ticket: progress.ticket,
          commit: progress.commit,
        })
      : null,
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
  reader?: Reader | undefined
  onEvaluate: ((commit: string, ticket?: string) => Promise<void>) | undefined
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
      ? h(EvaluationButton, {
          t,
          commit: selected,
          reader: props.reader,
          onEvaluate: props.onEvaluate,
        })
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
  reader?: Reader | undefined
  revision?: string | undefined
  architectureP1?: ReliabilityContract.ArchitectureP1View | undefined
  architectureSync?: ReliabilityContract.ArchitectureSyncView | undefined
  head?: string | undefined
  onEvaluate?: ((commit: string, ticket?: string) => Promise<void>) | undefined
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
          reader: props.reader,
          onEvaluate: props.onEvaluate,
        })
      : null,
    props.architectureSync ? mainlineStatus(props.architectureSync, language === 0) : null,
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
      rangeControl({ observation, current, baseline, reader: props.reader, zh: language === 0 }),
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
    h(ArchitectureP1Section, {
      t,
      reader: props.reader,
      revision: props.revision,
      selected: selectedCommit,
      view: props.architectureP1,
    }),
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
