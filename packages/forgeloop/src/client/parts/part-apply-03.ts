import { ReactRuntime, h } from './runtime'
import { reliabilityRateTone, reliabilityVerdict } from './part-01'
import { Chip } from './shared'
import { formatMoment, scalarText, shortCommitId } from './shared'
import { Kv } from './part-04'
import {
  GATE_TONES,
  ReliabilityKpi,
  reliabilityDuration,
  reliabilityPercent,
  reliabilitySeconds,
  reliabilityUnit,
} from './part-apply-01'
import { ReliabilityBar, ReliabilityTrend } from './part-apply-02'
import { ArchitectureHistory } from './architecture-history'
import { ArchitectureDelivery } from './architecture-delivery'
import { TestMetricsPanel } from './test-metrics-panel'

type ReliabilitySnapshotView = ReliabilityContract.ReliabilitySnapshotView
type ReliabilitySnapshot = ReliabilitySnapshotView
type ReliabilityReport = ReliabilityContract.ReliabilityReportView
type WireReliabilityReport = Omit<ReliabilityReport, 'snapshot'> & {
  readonly snapshot?: ReliabilitySnapshotView
}
type ReliabilityGateView = ReliabilityContract.ReliabilityGate
type ReliabilityCoverageView = ReliabilityContract.ReliabilityCoverage
type ReliabilityTestsView = ReliabilityContract.ReliabilityTests
type ReliabilityBudgetsView = ReliabilityContract.ReliabilityBudgets
type ReliabilityDevView = ReliabilityContract.DevMetricsView
type ReliabilityHistoryPoint = ReliabilityContract.SnapshotHistoryPoint
type ReliabilitySectionProps = { readonly t: Translator; readonly report: ReliabilityReport }
type ReliabilityCompareGetter = (point: ReliabilityHistoryPoint) => number | null
type ReliabilityTableRow = {
  readonly key: string | number
  readonly cells: readonly React.ReactNode[]
  readonly spans?: readonly (number | undefined)[]
}

export function ReliabilityPane(props: {
  t: Translator
  data?: WireReliabilityReport | null
  error?: string
  checkedAt?: string | undefined
  tab?: 'overview' | 'tests'
  onTab?: (tab: 'overview' | 'tests') => void
  onRetry: () => void
  architectureReader?: Reader | undefined
  onEvaluate?: (commit: string, ticket?: string) => Promise<void>
  onOpenRequirement: (reqId: string) => void
}) {
  const t = props.t
  const wire = props.data
  const [compareCurrent, setCompareCurrent] = ReactRuntime.useState(0)
  const [compareBaseline, setCompareBaseline] = ReactRuntime.useState(1)
  const tab = props.tab ?? 'overview'
  const evidence = ReactRuntime.useRef<HTMLDetailsElement>(null)
  if (!wire || !wire.snapshot) {
    return h(
      'main',
      { className: 'flb-main-pane flb-rel-pane' },
      props.error !== undefined && props.error !== ''
        ? reliabilityErrorBanner({ t, error: props.error, onRetry: props.onRetry })
        : h('div', { className: 'flb-empty' }, t('reliability.loading')),
    )
  }
  const report: ReliabilityReport = { ...wire, snapshot: wire.snapshot }
  return h(
    'main',
    { className: 'flb-main-pane flb-rel-pane' },
    reliabilityErrorBanner({ t, error: props.error, onRetry: props.onRetry }),
    h(
      'div',
      { className: 'flb-hier-tabs', role: 'tablist', 'aria-label': t('reliability.tabs.label') },
      (['overview', 'tests'] as const).map((key) =>
        h(
          'button',
          {
            key,
            type: 'button',
            className: 'flb-hier-tab',
            role: 'tab',
            'aria-selected': tab === key,
            onClick: () => {
              props.onTab?.(key)
            },
          },
          t(`reliability.tab.${key}`),
        ),
      ),
    ),
    tab === 'tests'
      ? h(
          ReactRuntime.Fragment,
          null,
          h(TestMetricsPanel, {
            t,
            project: report.project,
            metrics: report.testMetrics,
            snapshot: report.snapshot,
            measurement: report.measurement,
          }),
          reliabilitySnapshotsSection({ t, report }),
          reliabilityCompareSection({
            t,
            report,
            current: compareCurrent,
            baseline: compareBaseline,
            onCurrent: setCompareCurrent,
            onBaseline: setCompareBaseline,
          }),
        )
      : [
          props.architectureReader
            ? h(ArchitectureDelivery, {
                reader: props.architectureReader,
                t,
                window: report.window.key,
                revision: report.revision,
                onOpen: props.onOpenRequirement,
              })
            : null,
          h(ArchitectureHistory, {
            t,
            points: report.history.architecture ?? [],
            scopedReadings: report.history.architectureObservations,
            architectureP1: report.history.architectureP1,
            architectureSync: report.history.architectureSync,
            reader: props.architectureReader,
            revision: report.revision,
            head: report.history.architectureHead,
            onEvaluate: props.onEvaluate,
            onOpenEvidence: () => {
              const details = evidence.current
              if (!details) return
              details.open = true
              details.scrollIntoView({ block: 'start' })
              details.querySelector('summary')?.focus({ preventScroll: true })
            },
          }),
          h(
            'details',
            { className: 'flb-rel-evidence', ref: evidence },
            h('summary', null, t('reliability.architecture.evidenceTitle')),
            reliabilityHead({ t, report, checkedAt: props.checkedAt }),
            reliabilityVerdictBanner({ t, report }),
            reliabilityWarnings({ t, report }),
            reliabilityDevSection({ t, report }),
            reliabilityFailureStagesSection({ t, report }),
            reliabilityDispatchSection({ t, report }),
            reliabilityDeliverySection({ t, report }),
            reliabilityKpiSection({ t, report }),
            reliabilityGatesSection({ t, report }),
            reliabilityCoverageSection({ t, report }),
            reliabilityRuntimeSection({ t, report }),
            reliabilitySamplesSection({ t, report }),
            reliabilityTrendSection({ t, report }),
            reliabilityEventsSection({ t, report, onOpenRequirement: props.onOpenRequirement }),
            h('div', { className: 'flb-rel-footnote' }, t('reliability.footnote')),
          ),
        ],
  )
}

function reliabilityErrorBanner(props: {
  t: Translator
  error: string | undefined
  onRetry: () => void
}) {
  const error = props.error
  if (error === undefined || error === '') return null
  return h(
    'div',
    { className: 'flb-rel-error' },
    props.t('reliability.error'),
    '：',
    error,
    h(
      'button',
      { type: 'button', className: 'flb-card-action', onClick: props.onRetry },
      props.t('reliability.retry'),
    ),
  )
}

function reliabilityQualityReady(snapshot: ReliabilitySnapshot) {
  return snapshot.availability !== 'missing' && snapshot.availability !== 'invalid'
}

function reliabilityMeasurementMeta(
  t: Translator,
  measurement: ReliabilityContract.ReliabilityMeasurement,
) {
  return measurement.source === 'snapshot'
    ? t('reliability.measurement.meta', {
        branch: measurement.branch || '—',
        commit: shortCommitId(measurement.commit),
        time: formatMoment(measurement.asOf),
      })
    : t('reliability.measurement.current', {
        time: formatMoment(measurement.asOf),
      })
}

function reliabilityWindowText(
  t: Translator,
  range: { readonly from: string | null; readonly to: string },
) {
  return range.from !== null && range.from !== ''
    ? t('reliability.window.range', {
        from: formatMoment(range.from),
        to: formatMoment(range.to),
      })
    : t('reliability.window.allRange', {
        to: formatMoment(range.to),
      })
}

function reliabilityRound1(value: number, factor: number) {
  return Math.round(value * factor) / 10
}

function reliabilityPercentText(value: number) {
  return `${String(reliabilityRound1(value, 1000))}%`
}

function reliabilityEmpty(text: string) {
  return h('div', { className: 'flb-rel-empty' }, text)
}

function reliabilityNote(text: string, tag: 'div' | 'p' = 'div') {
  return h(tag, { className: 'flb-rel-note' }, text)
}

function reliabilitySection(props: {
  title: string
  meta?: string | null | undefined
  aside?: React.ReactNode
  extraHead?: readonly React.ReactNode[]
  children: readonly React.ReactNode[]
}) {
  const head: React.ReactNode[] = [h('span', { className: 'flb-rel-section-title' }, props.title)]
  if (props.meta !== undefined && props.meta !== null)
    head.push(h('span', { className: 'flb-rel-section-meta' }, props.meta))
  if (props.extraHead !== undefined) head.push(...props.extraHead)
  if (props.aside !== undefined && props.aside !== null) head.push(props.aside)
  return h(
    'section',
    { className: 'flb-rel-section' },
    h('div', { className: 'flb-rel-section-head' }, ...head),
    ...props.children,
  )
}

function reliabilityTableCellProps(row: ReliabilityTableRow, index: number, keyed: boolean) {
  const span = row.spans?.[index]
  if (span === undefined) return keyed ? { key: index } : null
  return keyed ? { key: index, colSpan: span } : { colSpan: span }
}

function reliabilityTable(props: {
  headers?: readonly string[]
  rows: readonly ReliabilityTableRow[]
  keyed?: boolean
  wrapped?: boolean
}) {
  const children: React.ReactNode[] = []
  if (props.headers !== undefined) {
    children.push(
      h(
        'thead',
        null,
        h(
          'tr',
          null,
          ...props.headers.map((header) =>
            h('th', props.keyed === true ? { key: header } : null, header),
          ),
        ),
      ),
    )
  }
  children.push(
    h(
      'tbody',
      null,
      props.rows.map((row) =>
        h(
          'tr',
          { key: row.key },
          ...row.cells.map((cell, index) =>
            h('td', reliabilityTableCellProps(row, index, props.keyed === true), cell),
          ),
        ),
      ),
    ),
  )
  const table = h('table', { className: 'flb-rel-table' }, ...children)
  return props.wrapped === true ? h('div', { className: 'flb-rel-table-wrap' }, table) : table
}

function reliabilityDrilldown(props: {
  className: string
  summary: string
  children: readonly React.ReactNode[]
}) {
  return h(
    'details',
    { className: props.className },
    h('summary', null, props.summary),
    ...props.children,
  )
}

function reliabilityDevHeaders(t: Translator, extra: readonly string[] = []) {
  return [
    t('reliability.dev.metric'),
    t('reliability.dev.current'),
    t('reliability.dev.baseline'),
    t('reliability.dev.delta'),
    ...extra,
  ]
}

function reliabilityFileCoverageCell(value: number | null, threshold: number) {
  return `${String(value === null ? '—' : reliabilityPercent(value))} / ≥${String(threshold)}%`
}

function reliabilityRuntimeBlock(props: {
  title: string
  big?: React.ReactNode
  note?: React.ReactNode
  top?: boolean
  children?: readonly React.ReactNode[]
}) {
  const content: React.ReactNode[] = [h('div', { className: 'flb-rel-block-title' }, props.title)]
  if (props.big !== undefined) content.push(h('div', { className: 'flb-rel-big' }, props.big))
  if (props.note !== undefined)
    content.push(h('div', { className: 'flb-rel-rate-note' }, props.note))
  if (props.children !== undefined) content.push(...props.children)
  const blockProps: React.HTMLAttributes<HTMLDivElement> =
    props.top === true
      ? { className: 'flb-rel-block', style: { marginTop: '10px' } }
      : { className: 'flb-rel-block' }
  return h('div', blockProps, ...content)
}

function reliabilityHead(props: {
  t: Translator
  report: ReliabilityReport
  checkedAt?: string | undefined
}) {
  const { t, report, checkedAt } = props
  const snapshot = report.snapshot
  const availability = snapshot.availability
  const statusKey =
    availability === 'stale' || availability === 'missing' || availability === 'invalid'
      ? availability
      : 'fresh'
  const statusLabel = t(`reliability.snapshot.${statusKey}`)
  const statusTone = statusKey === 'stale' ? 'warn' : statusKey === 'fresh' ? 'success' : 'idle'
  const measurementTitle =
    report.measurement.source === 'snapshot' ? report.measurement.commit || undefined : undefined
  return h(
    'div',
    { className: 'flb-rel-head' },
    h('span', { className: 'flb-rel-head-title' }, t('reliability.title')),
    h(Chip, { tone: statusTone }, statusLabel),
    h(
      'span',
      { className: 'flb-rel-meta flb-rel-measurement', title: measurementTitle },
      reliabilityMeasurementMeta(t, report.measurement),
    ),
    snapshot.behindCommits !== null && snapshot.behindCommits > 0
      ? h(
          Chip,
          { tone: 'warn' },
          t('reliability.snapshot.behind', { count: snapshot.behindCommits }),
        )
      : null,
    snapshot.dirty ? h(Chip, { tone: 'warn' }, t('reliability.snapshot.dirty')) : null,
    h('span', { className: 'flb-rel-window-range' }, reliabilityWindowText(t, report.window)),
    h('span', { className: 'flb-rel-meta' }, t('reliability.measurement.note')),
    checkedAt !== undefined && checkedAt !== ''
      ? h(
          'span',
          { className: 'flb-rel-meta' },
          t('reliability.checkedAt', { time: formatMoment(checkedAt) }),
        )
      : null,
  )
}

function reliabilityVerdictDetail(t: Translator, verdict: ReturnType<typeof reliabilityVerdict>) {
  if (verdict.code === 'failed') {
    const parts: string[] = []
    if (verdict.failedGates > 0)
      parts.push(t('reliability.verdict.gatesPart', { count: verdict.failedGates }))
    if (verdict.failedTests > 0)
      parts.push(t('reliability.verdict.testsPart', { count: verdict.failedTests }))
    if (verdict.lowCoverage > 0)
      parts.push(t('reliability.verdict.coveragePart', { count: verdict.lowCoverage }))
    return parts.join(t('reliability.verdict.join'))
  }
  if (verdict.code === 'stale') return t('reliability.verdict.staleHint')
  if (verdict.code === 'invalid') return t('reliability.verdict.invalidHint')
  if (verdict.code === 'pass') return t('reliability.verdict.passHint')
  return t('reliability.verdict.missingHint')
}

function reliabilityVerdictBanner({ t, report }: ReliabilitySectionProps) {
  const verdict = reliabilityVerdict(report)
  return h(
    'div',
    { className: 'flb-rel-verdict', 'data-tone': verdict.tone },
    h('span', { className: 'flb-rel-verdict-bar', 'aria-hidden': 'true' }),
    h(
      'div',
      { className: 'flb-rel-verdict-body' },
      h('div', { className: 'flb-rel-verdict-title' }, t(`reliability.verdict.${verdict.code}`)),
      h('div', { className: 'flb-rel-verdict-detail' }, reliabilityVerdictDetail(t, verdict)),
    ),
  )
}

function reliabilityWarnings({ t, report }: ReliabilitySectionProps) {
  const warnings = [...new Set(report.warnings)]
  if (warnings.length === 0 || reliabilityVerdict(report).code === 'missing') return null
  return h(
    'div',
    { className: 'flb-rel-warnings', role: 'status' },
    h('strong', null, t('reliability.warnings')),
    h(
      'ul',
      null,
      warnings.slice(0, 8).map((warning) => h('li', { key: warning }, warning)),
    ),
  )
}

function reliabilityDevStateChip(t: Translator, state: string | undefined) {
  const key = state === undefined || state === '' ? 'no-sample' : state
  return h(
    Chip,
    { tone: state === 'measured' ? 'success' : state === 'not-run' ? 'idle' : 'warn' },
    t(`reliability.dev.state.${key}`),
  )
}

function reliabilityDevRatioText(t: Translator, metric: MetricView) {
  const value = metric.value
  const percent = value === null || value === undefined ? '—' : reliabilityPercentText(value)
  return metric.denominator === 0
    ? t('reliability.dev.state.no-sample')
    : `${percent}（${String(metric.numerator)}/${String(metric.denominator)}）`
}

function reliabilityDevQuantileText(t: Translator, metric: MetricView) {
  return metric.samples === 0
    ? t('reliability.dev.state.no-sample')
    : `P50 ${String(metric.p50Minutes)} / P90 ${String(metric.p90Minutes)} min`
}

function reliabilityDevDeltaText(
  t: Translator,
  current: number | null | undefined,
  previous: number | null | undefined,
  unit: string,
) {
  if (current === null || current === undefined) return '—'
  if (previous === null || previous === undefined) return t('reliability.dev.noBaseline')
  const diff = reliabilityRound1(current - previous, 1000)
  if (diff === 0) return unit === 'pp' ? '0 pp' : '0 min'
  return `${diff > 0 ? '+' : ''}${String(diff)} ${unit}`
}

function reliabilityDevRows(
  t: Translator,
  dev: ReliabilityDevView,
): readonly ReliabilityTableRow[] {
  const baseline = dev.previous
  const ratioText = (metric: MetricView) => reliabilityDevRatioText(t, metric)
  const quantileText = (metric: MetricView) => reliabilityDevQuantileText(t, metric)
  const manualMetric = (manual: ReliabilityDevView['manual']): MetricView => ({
    state: manual.state,
    samples: manual.samples,
    value: manual.minutes,
  })
  const makeRow = (props: {
    key: string
    current: MetricView
    base: MetricView | null | undefined
    text: (metric: MetricView) => string
    unit: string
    metricKey: 'value' | 'p50Minutes'
  }): ReliabilityTableRow => ({
    key: props.key,
    cells: [
      t(`reliability.dev.${props.key}`),
      props.text(props.current),
      props.base ? props.text(props.base) : t('reliability.dev.noBaseline'),
      reliabilityDevDeltaText(
        t,
        props.current[props.metricKey],
        props.base?.[props.metricKey],
        props.unit,
      ),
      props.current.samples === undefined
        ? String(props.current.denominator ?? '—')
        : String(props.current.samples),
      reliabilityDevStateChip(t, props.current.state),
    ],
  })
  const ratioRow = (key: string, current: MetricView, base: MetricView | null | undefined) =>
    makeRow({ key, current, base, text: ratioText, unit: 'pp', metricKey: 'value' })
  const quantileRow = (key: string, current: MetricView, base: MetricView | null | undefined) =>
    makeRow({ key, current, base, text: quantileText, unit: 'min', metricKey: 'p50Minutes' })
  return [
    ratioRow('startup', dev.startup.started, baseline ? baseline.startup.started : null),
    quantileRow('startupWait', dev.startup.waits, baseline ? baseline.startup.waits : null),
    ratioRow('commit', dev.commit.completed, baseline ? baseline.commit.completed : null),
    quantileRow('cycle', dev.commit.cycle, baseline ? baseline.commit.cycle : null),
    ratioRow('firstPass', dev.firstPass.passed, baseline ? baseline.firstPass.passed : null),
    ratioRow('manualRate', dev.manual.rate, baseline ? baseline.manual.rate : null),
    makeRow({
      key: 'manualMinutes',
      current: manualMetric(dev.manual),
      base: baseline ? manualMetric(baseline.manual) : null,
      text: (metric: MetricView) =>
        metric.samples === 0 ? t('reliability.dev.state.no-sample') : `${String(metric.value)} min`,
      unit: 'min',
      metricKey: 'value',
    }),
  ]
}

function reliabilityDevSection({ t, report }: ReliabilitySectionProps) {
  const dev = report.dev
  const windowFrom =
    report.window.from === null || report.window.from === ''
      ? t('reliability.dev.windowAll')
      : report.window.from
  const windowMeta = t('reliability.dev.window', {
    from: windowFrom,
    to: report.window.to,
    base: dev.previous ? dev.previous.window.to : t('reliability.dev.noBaseline'),
  })
  return reliabilitySection({
    title: t('reliability.dev.title'),
    meta: windowMeta,
    children: [
      dev.startup.state === 'not-run'
        ? reliabilityEmpty(t('reliability.dev.empty'))
        : reliabilityTable({
            headers: reliabilityDevHeaders(t, [
              t('reliability.dev.samples'),
              t('reliability.dev.state'),
            ]),
            rows: reliabilityDevRows(t, dev),
          }),
    ],
  })
}

function reliabilityFailureStagesSection({ t, report }: ReliabilitySectionProps) {
  const stages = report.failureStages
  return reliabilitySection({
    title: t('reliability.dev.failures'),
    children: [
      stages.length === 0
        ? reliabilityEmpty(t('reliability.dev.failuresEmpty'))
        : reliabilityTable({
            headers: reliabilityDevHeaders(t),
            rows: stages.map((item) => ({
              key: item.stage,
              cells: [
                item.stage,
                String(item.current),
                String(item.previous),
                String(item.current - item.previous),
              ],
            })),
          }),
    ],
  })
}

function reliabilityDispatchSection({ t, report }: ReliabilitySectionProps) {
  const labels: Record<string, string> = {
    'requests.total': t('reliability.dispatch.total'),
    'requests.autoAdvance': t('reliability.dispatch.autoAdvance'),
    'requests.autoRetry': t('reliability.dispatch.autoRetry'),
    'requests.failed': t('reliability.dispatch.failed'),
    'stops.resumed': t('reliability.dispatch.resumed'),
    'dispatch.wait': t('reliability.dispatch.wait'),
    'dispatch.earlyRequeue': t('reliability.dispatch.earlyRequeue'),
    'dispatch.duplicate': t('reliability.dispatch.duplicate'),
    'dispatch.retryExhausted': t('reliability.dispatch.retryExhausted'),
    'scenarios.total': t('reliability.scenario.total'),
    'scenarios.passed': t('reliability.scenario.passed'),
    'scenarios.executed': t('reliability.scenario.executed'),
    'scenarios.attempts': t('reliability.scenario.attempts'),
    'scenarios.counterexample': t('reliability.scenario.counterexample'),
  }
  const show = (value: unknown) =>
    value === null || value === undefined
      ? t('reliability.dispatch.notCollected')
      : scalarText(value)
  const labelOf = (key: string) => {
    const label = labels[key]
    return label === undefined || label === '' ? key : label
  }
  const delta = (row: { readonly current: number | null; readonly previous: number | null }) =>
    row.current === null || row.previous === null ? '—' : String(row.current - row.previous)
  const rows = [...report.dispatch, ...report.scenarioCoverage]
  return reliabilitySection({
    title: t('reliability.dispatch.title'),
    children: [
      reliabilityTable({
        headers: reliabilityDevHeaders(t),
        rows: rows.map((row) => ({
          key: row.key,
          cells: [labelOf(row.key), show(row.current), show(row.previous), delta(row)],
        })),
      }),
    ],
  })
}

function reliabilityDeliverySection({ t, report }: ReliabilitySectionProps) {
  const value = report.delivery
  const groups = value.groups
  const durations = value.durations
  const sumGroups = (field: 'accepted' | 'delivered') =>
    groups.reduce((sum: number, group: GroupCountView) => sum + (group[field] ?? 0), 0)
  const accepted = sumGroups('accepted')
  const delivered = sumGroups('delivered')
  const percent =
    accepted === 0
      ? t('reliability.delivery.noSample')
      : `${reliabilityPercentText(delivered / accepted)}（${String(delivered)}/${String(accepted)}）`
  const samples = durations.samples || 0
  const p50 = durations.medianMinutes
  const p90 = durations.p90Minutes
  const durationText =
    samples === 0
      ? t('reliability.delivery.noSample')
      : `P50 ${String(p50)} / P90 ${String(p90)} min（n=${String(samples)}）`
  const pending = Array.isArray(durations.pending) ? durations.pending.length : 0
  return reliabilitySection({
    title: t('reliability.delivery.title'),
    meta: `asOf ${value.cutoff || '—'}`,
    children: [
      reliabilityTable({
        rows: [
          { key: 'accepted', cells: [t('reliability.delivery.accepted'), String(accepted)] },
          { key: 'delivered', cells: [t('reliability.delivery.delivered'), String(delivered)] },
          { key: 'rate', cells: [t('reliability.delivery.rate'), percent] },
          { key: 'duration', cells: [t('reliability.delivery.duration'), durationText] },
          { key: 'pending', cells: [t('reliability.delivery.pending'), String(pending)] },
          {
            key: 'source',
            cells: [t('reliability.delivery.source'), t('reliability.delivery.sourceUnmarked')],
          },
          {
            key: 'release',
            cells: [t('reliability.delivery.release'), t('reliability.delivery.releasePending')],
          },
        ],
      }),
    ],
  })
}

const reliabilityCompareGetters = {
  'gates.rate': (point) => {
    const pass = point.gates.pass || 0
    const fail = point.gates.fail || 0
    return pass + fail === 0 ? null : pass / (pass + fail)
  },
  'gates.fail': (point) => point.gates.fail,
  'tests.passed': (point) => point.tests?.passed ?? null,
  'tests.failed': (point) => point.tests?.failed ?? null,
  'tests.skipped': (point) => point.tests?.skipped ?? null,
  'coverage.statements': (point) => point.coverage?.statements ?? null,
  'coverage.lines': (point) => point.coverage?.lines ?? null,
  'coverage.functions': (point) => point.coverage?.functions ?? null,
  'coverage.branches': (point) => point.coverage?.branches ?? null,
  'mutation.score': (point) => point.mutation?.score ?? null,
  'architecture.modules': (point) => point.architecture?.modules ?? null,
  'architecture.localEdges': (point) => point.architecture?.localEdges ?? null,
  'architecture.crossLayerRatio': (point) => point.architecture?.crossLayerRatio ?? null,
} satisfies Record<string, ReliabilityCompareGetter>

function reliabilityCompareShow(t: Translator, value: number | null, unit: string) {
  if (value === null) return t('reliability.compare.missing')
  if (unit === 'ratio' || unit === 'percent') {
    return `${String(reliabilityRound1(value, unit === 'ratio' ? 1000 : 10))}%`
  }
  return scalarText(value)
}

function reliabilityCompareDelta(current: number | null, baseline: number | null, unit: string) {
  if (current === null || baseline === null) return '—'
  const diff = reliabilityRound1(current - baseline, unit === 'ratio' ? 1000 : 10)
  if (diff === 0) return unit === 'count' ? '0' : '0 pp'
  const suffix = unit === 'count' ? '' : ' pp'
  return `${diff > 0 ? '+' : ''}${String(diff)}${suffix}`
}

function reliabilityCompareRows(t: Translator): readonly {
  key: keyof typeof reliabilityCompareGetters
  label: string
  unit: 'ratio' | 'percent' | 'count'
}[] {
  return [
    { key: 'gates.rate', label: t('reliability.compare.gates'), unit: 'ratio' },
    { key: 'gates.fail', label: t('reliability.compare.gatesFail'), unit: 'count' },
    { key: 'tests.passed', label: t('reliability.compare.testsPassed'), unit: 'count' },
    { key: 'tests.failed', label: t('reliability.compare.testsFailed'), unit: 'count' },
    { key: 'tests.skipped', label: t('reliability.compare.testsSkipped'), unit: 'count' },
    { key: 'coverage.statements', label: t('reliability.coverage.statements'), unit: 'percent' },
    { key: 'coverage.lines', label: t('reliability.compare.lines'), unit: 'percent' },
    { key: 'coverage.functions', label: t('reliability.compare.functions'), unit: 'percent' },
    { key: 'coverage.branches', label: t('reliability.compare.branches'), unit: 'percent' },
    { key: 'mutation.score', label: t('reliability.compare.mutation'), unit: 'percent' },
    { key: 'architecture.modules', label: t('reliability.compare.modules'), unit: 'count' },
    { key: 'architecture.localEdges', label: t('reliability.compare.localEdges'), unit: 'count' },
    {
      key: 'architecture.crossLayerRatio',
      label: t('reliability.compare.crossLayerRatio'),
      unit: 'ratio',
    },
  ]
}

function reliabilityCompareSelect(props: {
  points: readonly ReliabilityHistoryPoint[]
  value: number
  onChange: (value: number) => void
}) {
  return h(
    'select',
    {
      className: 'flb-card-action',
      value: String(props.value),
      title: props.points[props.value]?.commit,
      onChange: (event: DomEvent) => props.onChange(Number(event.target.value)),
    },
    props.points.map((point, index) =>
      h(
        'option',
        { key: index, value: String(index), title: point.commit || undefined },
        `${shortCommitId(point.commit)} · ${point.generatedAt}`,
      ),
    ),
  )
}

function reliabilityCompareSection(props: {
  t: Translator
  report: ReliabilityReport
  current: number
  baseline: number
  onCurrent: (value: number) => void
  onBaseline: (value: number) => void
}) {
  const t = props.t
  const points = props.report.history.snapshots
  if (points.length === 0) return null
  if (points.length < 2) {
    return reliabilitySection({
      title: t('reliability.compare.title'),
      children: [reliabilityEmpty(t('reliability.compare.needTwo'))],
    })
  }
  const currentIndex = Math.min(props.current, points.length - 1)
  const baselineIndex = Math.min(props.baseline, points.length - 1)
  const currentPoint = points[currentIndex]
  const baselinePoint = points[baselineIndex]
  if (!currentPoint || !baselinePoint) return null
  const same = currentPoint === baselinePoint
  const incomparable = currentPoint.schemaVersion !== baselinePoint.schemaVersion
  const coverageComparable =
    currentPoint.comparisonKey !== undefined &&
    currentPoint.comparisonKey !== '' &&
    currentPoint.comparisonKey === baselinePoint.comparisonKey
  const rows = reliabilityCompareRows(t).filter(
    (row) => coverageComparable || !row.key.startsWith('coverage.'),
  )
  return reliabilitySection({
    title: t('reliability.compare.title'),
    meta: t('reliability.compare.current'),
    extraHead: [
      reliabilityCompareSelect({ points, value: currentIndex, onChange: props.onCurrent }),
      h('span', { className: 'flb-rel-section-meta' }, t('reliability.compare.baseline')),
      reliabilityCompareSelect({ points, value: baselineIndex, onChange: props.onBaseline }),
    ],
    children: [
      !same && !incomparable && !coverageComparable
        ? reliabilityNote(t('reliability.compare.coverageIncomparable'), 'p')
        : null,
      same
        ? reliabilityEmpty(t('reliability.compare.sameSnapshot'))
        : incomparable
          ? reliabilityEmpty(t('reliability.compare.incomparableHint'))
          : reliabilityTable({
              headers: [
                t('reliability.compare.metric'),
                t('reliability.compare.current'),
                t('reliability.compare.baseline'),
                t('reliability.compare.delta'),
              ],
              rows: rows.map((row) => {
                const current = reliabilityCompareGetters[row.key](currentPoint)
                const baseline = reliabilityCompareGetters[row.key](baselinePoint)
                return {
                  key: row.key,
                  cells: [
                    row.label,
                    reliabilityCompareShow(t, current, row.unit),
                    reliabilityCompareShow(t, baseline, row.unit),
                    reliabilityCompareDelta(current, baseline, row.unit),
                  ],
                }
              }),
            }),
    ],
  })
}

function reliabilityGatesSummary(t: Translator, gates: readonly ReliabilityGateView[]) {
  const counts = { pass: 0, fail: 0, skipped: 0, not_run: 0 }
  for (const gate of gates) {
    const key: keyof typeof counts =
      gate.status === 'pass' || gate.status === 'fail' || gate.status === 'skipped'
        ? gate.status
        : 'not_run'
    counts[key] += 1
  }
  const denominator = counts.pass + counts.fail
  const text = t('reliability.gates.summary', {
    pass: counts.pass,
    fail: counts.fail,
    skipped: counts.skipped,
    notRun: counts.not_run,
  })
  return { counts, denominator, text }
}

function reliabilityGateKpi(t: Translator, gates: readonly ReliabilityGateView[]) {
  const summary = reliabilityGatesSummary(t, gates)
  const counts = summary.counts
  const value =
    summary.denominator === 0
      ? t('reliability.value.none')
      : `${String(counts.pass)}/${String(summary.denominator)}`
  const tone = counts.fail > 0 ? 'error' : counts.pass === gates.length ? 'success' : 'warn'
  return { value, tone, note: gates.length > 0 ? summary.text : '' }
}

function reliabilityTestKpi(t: Translator, tests: ReliabilityTestsView | null) {
  if (!tests) return { value: t('reliability.value.notCollected'), note: '', tone: 'idle' }
  return {
    value: tests.passed === null ? '—' : String(tests.passed),
    note: t('reliability.tests.summary', {
      passed: tests.passed === null ? '—' : tests.passed,
      failed: tests.failed === null ? '—' : tests.failed,
      skipped: tests.skipped === null ? '—' : tests.skipped,
      files: tests.files === null ? '—' : tests.files,
    }),
    tone: (tests.failed ?? 0) > 0 ? 'error' : 'success',
  }
}

function reliabilityCoverageKpi(coverage: ReliabilityCoverageView | null) {
  const lines = coverage?.lines ?? 0
  const value = coverage ? reliabilityPercent(coverage.lines) : null
  const threshold = coverage ? coverage.thresholds.lines : 0
  const tone = value === null ? 'idle' : lines >= threshold ? 'success' : 'warn'
  return { value, threshold, tone }
}

function reliabilityMutationKpi(t: Translator, mutation: ReliabilitySnapshot['mutation']) {
  if (!mutation) {
    const notRun = t('reliability.value.notRun')
    return { value: notRun, tone: 'idle', note: notRun }
  }
  const score = mutation.score
  const statusFailed = mutation.status !== undefined && mutation.status !== 'PASS'
  return {
    value: score === null ? t('reliability.value.none') : `${String(score)}%`,
    tone: statusFailed
      ? 'error'
      : score === null
        ? 'idle'
        : score >= mutation.thresholds.break
          ? 'success'
          : score >= mutation.thresholds.low
            ? 'warn'
            : 'error',
    note: `break ${String(mutation.thresholds.break)}`,
  }
}

function reliabilityKpiSection({ t, report }: ReliabilitySectionProps) {
  const snapshot = report.snapshot
  if (!reliabilityQualityReady(snapshot)) return null
  const fresh = snapshot.availability === 'fresh'
  const unavailableValue = t('reliability.value.notCollected')
  const gateKpi = reliabilityGateKpi(t, snapshot.gates)
  const testKpi = reliabilityTestKpi(t, snapshot.tests)
  const lineKpi = reliabilityCoverageKpi(snapshot.coverage)
  const mutationKpi = reliabilityMutationKpi(t, snapshot.mutation)
  const kpi = (label: string, value: string, note: string, tone: string) =>
    h(ReliabilityKpi, {
      label: t(label),
      value,
      note,
      tone: !fresh && tone === 'success' ? 'warn' : tone,
    })
  return h(
    'div',
    { className: 'flb-rel-kpis' },
    kpi('reliability.kpi.gates', gateKpi.value, gateKpi.note, gateKpi.tone),
    kpi('reliability.kpi.tests', testKpi.value, testKpi.note, testKpi.tone),
    kpi(
      'reliability.kpi.lines',
      lineKpi.value === null ? unavailableValue : lineKpi.value,
      snapshot.coverage
        ? t('reliability.coverage.threshold', { value: lineKpi.threshold })
        : t('reliability.value.notCollected'),
      lineKpi.tone,
    ),
    kpi('reliability.kpi.mutation', mutationKpi.value, mutationKpi.note, mutationKpi.tone),
  )
}

function reliabilityGateRow(
  t: Translator,
  gate: ReliabilityGateView,
  stale: boolean,
  snapshot: ReliabilitySnapshot,
): ReliabilityTableRow {
  return {
    key: gate.id,
    cells: [
      h(
        'div',
        { className: 'flb-rel-status' },
        h(
          Chip,
          { tone: GATE_TONES[gate.status] ?? 'idle' },
          t(`reliability.status.${gate.status}`),
        ),
        stale ? h(Chip, { tone: 'warn' }, t('reliability.gates.staleTag')) : null,
      ),
      gate.label || gate.id,
      reliabilityUnit(t, gate, gate.measured),
      reliabilityUnit(t, gate, gate.threshold),
      reliabilityDuration(gate.durationMs),
      formatMoment(gate.at),
      reliabilityDrilldown({
        className: 'flb-rel-gate-detail',
        summary: t('reliability.gates.details'),
        children: [
          h(
            'div',
            null,
            h(Kv, { label: t('reliability.gates.command') }, gate.command || '—'),
            h(Kv, { label: t('reliability.gates.evidence') }, snapshot.path || '—'),
          ),
        ],
      }),
    ],
  }
}

function reliabilityGatesSection({ t, report }: ReliabilitySectionProps) {
  const snapshot = report.snapshot
  const gates = snapshot.gates
  if (!reliabilityQualityReady(snapshot)) return null
  const stale = snapshot.availability === 'stale'
  const summary = reliabilityGatesSummary(t, gates)
  return reliabilitySection({
    title: t('reliability.gates.title'),
    meta: gates.length > 0 ? summary.text : undefined,
    aside: stale ? h(Chip, { tone: 'warn' }, t('reliability.gates.staleTag')) : undefined,
    children: [
      gates.length === 0
        ? reliabilityEmpty(t('reliability.gates.empty'))
        : reliabilityTable({
            headers: [
              t('reliability.gates.status'),
              t('reliability.gates.gate'),
              t('reliability.gates.measured'),
              t('reliability.gates.threshold'),
              t('reliability.gates.duration'),
              t('reliability.gates.at'),
              t('reliability.gates.details'),
            ],
            rows: gates.map((gate: ReliabilityGateView) =>
              reliabilityGateRow(t, gate, stale, snapshot),
            ),
          }),
    ],
  })
}

function reliabilityCoverageBars(t: Translator, coverage: ReliabilityCoverageView, stale: boolean) {
  const rows: readonly (readonly [string, number | null, number])[] = [
    ['lines', coverage.lines, coverage.thresholds.lines],
    ['statements', coverage.statements, coverage.thresholds.statements],
    ['functions', coverage.functions, coverage.thresholds.functions],
    ['branches', coverage.branches, coverage.thresholds.branches],
  ]
  return h(
    'div',
    { className: 'flb-rel-bars' },
    rows.map(([key, value, threshold]) => {
      const label = t(`reliability.coverage.${key}`)
      const thresholdText = t('reliability.coverage.threshold', { value: threshold })
      const percentText = value === null ? '—' : reliabilityPercent(value)
      const text = `${String(percentText)} · ${thresholdText}`
      return h(
        'div',
        { className: 'flb-rel-bar-row', key },
        h(
          'div',
          { className: 'flb-rel-bar-head' },
          h('span', null, label),
          h('span', { className: 'flb-rel-bar-value' }, text),
        ),
        h(ReliabilityBar, {
          label,
          value: value ?? null,
          threshold: threshold,
          tone:
            value === null ? 'brand' : value >= threshold ? (stale ? 'warn' : 'success') : 'warn',
        }),
      )
    }),
  )
}

function reliabilityKeyCoverageTable(props: {
  t: Translator
  keyCoverage: ReliabilityContract.KeyCoverageSummary
  stale: boolean
}) {
  const { t, keyCoverage, stale } = props
  return reliabilityDrilldown({
    className: 'flb-rel-key',
    summary: `${t('reliability.coverage.keyTitle')}：${t('reliability.coverage.key', {
      passed: keyCoverage.passed,
      total: keyCoverage.total,
    })}`,
    children: [
      reliabilityTable({
        headers: [
          t('reliability.coverage.file'),
          t('reliability.coverage.lines'),
          t('reliability.coverage.functions'),
          t('reliability.coverage.branches'),
          t('reliability.gates.status'),
        ],
        rows: keyCoverage.files.map((file: FileCoverageView) => ({
          key: file.path,
          cells: [
            file.path,
            reliabilityFileCoverageCell(file.lines, file.thresholds.lines),
            reliabilityFileCoverageCell(file.functions, file.thresholds.functions),
            reliabilityFileCoverageCell(file.branches, file.thresholds.branches),
            h(
              Chip,
              {
                tone:
                  file.passed === true
                    ? stale
                      ? 'warn'
                      : 'success'
                    : file.present === true
                      ? 'error'
                      : 'idle',
              },
              t(
                file.present === true
                  ? 'reliability.coverage.recorded'
                  : 'reliability.coverage.absent',
              ),
            ),
          ],
        })),
      }),
    ],
  })
}

function reliabilityBudgetChips(props: {
  t: Translator
  budgets: ReliabilityBudgetsView | null
  suppressions: number
}) {
  const { t, budgets } = props
  const chips: React.ReactNode[] = []
  if (budgets) {
    chips.push(
      h(
        Chip,
        { tone: budgets.assertions.current <= budgets.assertions.baseline ? 'success' : 'error' },
        t('reliability.budget.assertions', {
          current: budgets.assertions.current,
          baseline: budgets.assertions.baseline,
        }),
      ),
    )
    chips.push(
      h(
        Chip,
        { tone: budgets.tokens.overLimit === 0 ? 'success' : 'error' },
        t('reliability.budget.tokens', {
          over: budgets.tokens.overLimit,
          max: budgets.tokens.maxFile
            ? `${budgets.tokens.maxFile} · ${String(budgets.tokens.maxTokens ?? '—')}`
            : '—',
        }),
      ),
    )
  }
  chips.push(
    h(
      Chip,
      { tone: 'idle' },
      t('reliability.budget.suppressions', { count: props.suppressions || 0 }),
    ),
  )
  return h('div', { className: 'flb-rel-budgets' }, ...chips)
}

function reliabilityPerFileCoverageTable(props: {
  t: Translator
  coverage: ReliabilityCoverageView
  stale: boolean
}) {
  const t = props.t
  const stale = props.stale
  const perFile = props.coverage.perFile
  if (perFile === undefined) {
    return reliabilityNote(t('reliability.coverage.perFileMissing'), 'p')
  }
  const failed = perFile.total - perFile.passed
  return h(
    'div',
    { className: 'flb-rel-perfile' },
    h(
      Chip,
      {
        tone: stale ? 'warn' : perFile.total > 0 && failed === 0 ? 'success' : 'error',
      },
      t('reliability.coverage.perFilePass', { passed: perFile.passed, total: perFile.total }),
    ),
    failed === 0
      ? null
      : reliabilityDrilldown({
          className: 'flb-rel-key',
          summary: t('reliability.coverage.perFileFailures', { count: failed }),
          children: [
            perFile.failures.length === 0
              ? reliabilityNote(t('reliability.coverage.perFileLegacy'), 'p')
              : reliabilityTable({
                  headers: [
                    t('reliability.coverage.file'),
                    t('reliability.coverage.metric'),
                    t('reliability.coverage.actual'),
                    t('reliability.coverage.target'),
                    t('reliability.coverage.gap'),
                  ],
                  rows: perFile.failures.flatMap((failure: ReliabilityContract.CoverageFailure) =>
                    failure.gaps.length === 0
                      ? [
                          {
                            key: failure.path,
                            cells: [failure.path, t('reliability.coverage.perFileLegacyGap')],
                            spans: [undefined, 4],
                          },
                        ]
                      : failure.gaps.map((gap: ReliabilityContract.CoverageGap) => ({
                          key: `${failure.path}-${gap.metric}`,
                          cells: [
                            failure.path,
                            t(`reliability.coverage.${gap.metric}`),
                            gap.actual === null ? '—' : `${String(gap.actual)}%`,
                            `${String(gap.target)}%`,
                            gap.actual === null
                              ? '—'
                              : `${String(reliabilityRound1(gap.target - gap.actual, 10))}%`,
                          ],
                        })),
                  ),
                }),
            perFile.omittedFailures > 0
              ? reliabilityNote(
                  t('reliability.coverage.perFileOmitted', { count: perFile.omittedFailures }),
                  'p',
                )
              : null,
          ],
        }),
  )
}

function reliabilityCoverageSection({ t, report }: ReliabilitySectionProps) {
  const snapshot = report.snapshot
  const coverage = snapshot.coverage
  const keyCoverage = snapshot.keyCoverage
  const budgets = snapshot.budgets
  const stale = snapshot.availability !== 'fresh'
  if (!reliabilityQualityReady(snapshot)) return null
  return reliabilitySection({
    title: t('reliability.coverage.title'),
    meta: coverage
      ? t('reliability.coverage.key', {
          passed: keyCoverage ? keyCoverage.passed : '—',
          total: keyCoverage ? keyCoverage.total : '—',
        })
      : undefined,
    children: [
      coverage
        ? h(
            'div',
            null,
            reliabilityCoverageBars(t, coverage, stale),
            reliabilityPerFileCoverageTable({ t, coverage, stale }),
            keyCoverage ? reliabilityKeyCoverageTable({ t, keyCoverage, stale }) : null,
            budgets || snapshot.suppressions
              ? reliabilityBudgetChips({ t, budgets, suppressions: snapshot.suppressions })
              : null,
          )
        : reliabilityEmpty(t('reliability.coverage.notCollected')),
    ],
  })
}

function ReliabilityRateCard(props: {
  t: Translator
  label: string
  rate: RateView
  threshold: number
}) {
  const { t, rate } = props
  const value =
    typeof rate.rate === 'number' ? `${String(rate.rate)}%` : t('reliability.value.none')
  const total = rate.total ?? 0
  const note =
    total === 0
      ? t('reliability.runtime.ratesNote')
      : total < 5
        ? t('reliability.sampleSmall', { count: total })
        : t('reliability.sample', { count: total })
  return h(
    'div',
    { className: 'flb-rel-rate', 'data-tone': reliabilityRateTone(rate, props.threshold) },
    h('div', { className: 'flb-rel-rate-value' }, value),
    h('div', { className: 'flb-rel-rate-label' }, props.label),
    h('div', { className: 'flb-rel-rate-note' }, note),
  )
}

function reliabilityRuntimeSampleState(report: ReliabilityReport) {
  const runtime = report.runtime
  const totals = [
    runtime.verification,
    runtime.firstPassVerification,
    runtime.businessReview,
    runtime.deployment,
  ].map((rate) => rate.total || 0)
  return {
    hasSamples: totals.some((total) => total > 0),
    smallSample: totals.some((total) => total > 0 && total < 5),
  }
}

function reliabilityRuntimeRates({ t, report }: ReliabilitySectionProps) {
  const runtime = report.runtime
  const rateCard = (label: string, rate: RateView, threshold: number) =>
    h(ReliabilityRateCard, { t, label: t(label), rate, threshold })
  return h(
    'div',
    { className: 'flb-rel-rates' },
    rateCard('reliability.runtime.verification', runtime.verification, 90),
    rateCard('reliability.runtime.firstPass', runtime.firstPassVerification, 80),
    rateCard('reliability.runtime.businessReview', runtime.businessReview, 100),
    rateCard('reliability.runtime.deployment', runtime.deployment, 100),
  )
}

function reliabilityRuntimeFailureRoundsBlock({ t, report }: ReliabilitySectionProps) {
  const failureRounds = report.runtime.failureRounds
  const stages = failureRounds.byStage
  const stageNames = [
    'planning',
    'implementation_review',
    'formal_test',
    'interrupted',
    'verification',
    'business_review',
    'user_acceptance',
  ]
  const maxStage = Math.max(1, ...stageNames.map((name) => Number(stages[name]) || 0))
  return reliabilityRuntimeBlock({
    title: t('reliability.runtime.failureRounds'),
    big: String(failureRounds.total || 0),
    note:
      failureRounds.perRequirement === null
        ? t('reliability.value.none')
        : t('reliability.runtime.perRequirement', {
            value: failureRounds.perRequirement,
          }),
    children: [
      h(
        'div',
        { className: 'flb-rel-stages' },
        stageNames.map((name) => {
          const count = Number(stages[name]) || 0
          return h(
            'div',
            { className: 'flb-rel-stage', key: name },
            h('span', null, t(`reliability.stage.${name}`)),
            h(
              'span',
              { className: 'flb-rel-stage-bar' },
              h('span', {
                className: 'flb-rel-stage-fill',
                style: { width: `${String((count / maxStage) * 100)}%` },
              }),
            ),
            h('span', { className: 'flb-rel-stage-count' }, String(count)),
          )
        }),
      ),
    ],
  })
}

function reliabilityRuntimeTasksBlock({ t, report }: ReliabilitySectionProps) {
  const tasks = report.runtime.tasks
  return reliabilityRuntimeBlock({
    title: t('reliability.runtime.tasks'),
    big: `${String(tasks.delivered || 0)}/${String(tasks.total || 0)}`,
    note: t('reliability.runtime.tasksSummary', {
      delivered: tasks.delivered || 0,
      total: tasks.total || 0,
      failed: tasks.failed || 0,
      blocked: tasks.blocked || 0,
      awaitingUser: tasks.awaitingUser || 0,
      running: tasks.running || 0,
    }),
  })
}

function reliabilityRuntimeRecoveryRate(report: ReliabilityReport) {
  const ops = report.runtime.ops
  return (ops.closed || 0) > 0 ? reliabilityRound1((ops.recovered || 0) / ops.closed, 1000) : null
}

function reliabilityRuntimeOpsBlock({ t, report }: ReliabilitySectionProps) {
  const ops = report.runtime.ops
  const recoveryRate = reliabilityRuntimeRecoveryRate(report)
  return reliabilityRuntimeBlock({
    title: t('reliability.runtime.ops'),
    big: recoveryRate === null ? '—' : `${String(recoveryRate)}%`,
    note: t('reliability.runtime.opsSummary', {
      recovered: ops.recovered || 0,
      closed: ops.closed || 0,
      unresolved: ops.unresolved || 0,
    }),
    children: [
      reliabilityNote(
        `${t('reliability.runtime.mttr')}：${reliabilitySeconds(t, ops.mttrSeconds)}`,
      ),
    ],
  })
}

function reliabilityRuntimeCandidateBuildsBlock({ t, report }: ReliabilitySectionProps) {
  return reliabilityRuntimeBlock({
    title: t('reliability.runtime.candidateBuilds'),
    big: String(report.runtime.candidateBuilds || 0),
    note: reliabilityWindowText(t, report.window),
  })
}

function reliabilityRuntimeDeploymentIntentsBlock({ t, report }: ReliabilitySectionProps) {
  const intents = report.runtime.deploymentIntents
  return reliabilityRuntimeBlock({
    title: t('reliability.runtime.deploymentIntents'),
    note: t('reliability.runtime.deploymentIntentsNote', {
      verified: intents.verified || 0,
      failed: intents.failed || 0,
      rolledBack: intents.rolledBack || 0,
      pending: intents.pending || 0,
    }),
    top: true,
  })
}

function reliabilityDeploymentFailureList(value: unknown): value is readonly unknown[] {
  return Array.isArray(value)
}

function reliabilityDeploymentFailureChip(failure: unknown) {
  if (
    typeof failure !== 'object' ||
    failure === null ||
    !('checkId' in failure) ||
    !('count' in failure)
  ) {
    return null
  }
  const checkId = String(failure.checkId)
  return h(Chip, { key: checkId, tone: 'warn' }, `${checkId} × ${String(failure.count)}`)
}

function reliabilityRuntimeDeploymentFailuresBlock({ t, report }: ReliabilitySectionProps) {
  const rawFailures: unknown = report.runtime.deploymentFailures
  const deploymentFailures = reliabilityDeploymentFailureList(rawFailures) ? rawFailures : []
  return reliabilityRuntimeBlock({
    title: t('reliability.runtime.deploymentFailures'),
    top: true,
    children: [
      deploymentFailures.length === 0
        ? h(
            'div',
            { className: 'flb-rel-rate-note' },
            t('reliability.runtime.noDeploymentFailures'),
          )
        : h(
            'div',
            { className: 'flb-rel-budgets' },
            deploymentFailures.map((failure) => reliabilityDeploymentFailureChip(failure)),
          ),
    ],
  })
}

function reliabilityRuntimeSection({ t, report }: ReliabilitySectionProps) {
  const windowText = reliabilityWindowText(t, report.window)
  const sampleState = reliabilityRuntimeSampleState(report)
  return reliabilitySection({
    title: t('reliability.runtime.title'),
    meta: windowText,
    aside: sampleState.smallSample
      ? h(Chip, { tone: 'warn' }, t('reliability.smallSample'))
      : undefined,
    children: [
      !sampleState.hasSamples ? reliabilityEmpty(t('reliability.runtime.noSamples')) : null,
      reliabilityRuntimeRates({ t, report }),
      reliabilityNote(
        `${t('reliability.runtime.ratesNote')} ${t('reliability.runtime.tasksNote')}`,
      ),
      h(
        'div',
        { className: 'flb-rel-grid', style: { marginTop: '10px' } },
        reliabilityRuntimeFailureRoundsBlock({ t, report }),
        reliabilityRuntimeTasksBlock({ t, report }),
        reliabilityRuntimeOpsBlock({ t, report }),
        reliabilityRuntimeCandidateBuildsBlock({ t, report }),
      ),
      reliabilityRuntimeDeploymentIntentsBlock({ t, report }),
      reliabilityRuntimeDeploymentFailuresBlock({ t, report }),
    ],
  })
}

function reliabilityHistorySection(props: {
  title: string
  meta: string
  empty: string
  headers: readonly string[]
  rows: readonly (readonly React.ReactNode[])[]
  note?: string
}) {
  const children: React.ReactNode[] = [
    props.rows.length === 0
      ? reliabilityEmpty(props.empty)
      : reliabilityTable({
          headers: props.headers,
          rows: props.rows.map((cells, index) => ({ key: index, cells })),
          keyed: true,
          wrapped: true,
        }),
  ]
  if (props.note !== undefined) children.push(reliabilityNote(props.note))
  return reliabilitySection({ title: props.title, meta: props.meta, children })
}

function reliabilityRateCell(rate: RateView | null | undefined) {
  return rate && typeof rate.rate === 'number' ? `${String(rate.rate)}%` : '—'
}

function reliabilitySampleRows(samples: readonly SampleRateView[]) {
  return samples.map((sample: SampleRateView) => [
    formatMoment(sample.sampledAt),
    sample.commit !== undefined && sample.commit !== ''
      ? h(
          'span',
          { title: sample.commit },
          `${shortCommitId(sample.commit)} · ${formatMoment(sample.asOf)}`,
        )
      : '—',
    reliabilityRateCell(sample.verification),
    reliabilityRateCell(sample.firstPassVerification),
    reliabilityRateCell(sample.businessReview),
    reliabilityRateCell(sample.deployment),
    String(sample.failureRounds?.total ?? 0),
    String(sample.ops?.unresolved ?? 0),
  ])
}

function reliabilitySamplesSection({ t, report }: ReliabilitySectionProps) {
  const history = report.history
  const samples = history.samples
  const samplesLimit = history.sampleLimit || samples.length
  return reliabilityHistorySection({
    title: t('reliability.history.samples'),
    meta: t('reliability.history.samplesMeta', { count: samples.length, limit: samplesLimit }),
    empty: t('reliability.history.emptySamples'),
    headers: [
      t('reliability.history.time'),
      t('reliability.history.measurement'),
      t('reliability.runtime.verification'),
      t('reliability.runtime.firstPass'),
      t('reliability.runtime.businessReview'),
      t('reliability.runtime.deployment'),
      t('reliability.runtime.failureRounds'),
      t('reliability.history.unresolvedOps'),
    ],
    rows: reliabilitySampleRows(samples),
    note: t('reliability.history.samplesNote'),
  })
}

function reliabilitySnapshotRows(snapshots: readonly ReliabilityHistoryPoint[]) {
  return snapshots.map((point) => {
    const gates = point.gates
    return [
      formatMoment(point.generatedAt),
      h(
        'span',
        { title: point.commit || undefined },
        `${shortCommitId(point.commit)}${point.dirty ? ' *' : ''}`,
      ),
      `${String(gates.pass)}/${String(gates.pass + gates.fail)}`,
      point.tests
        ? `${String(point.tests.passed === null ? '—' : point.tests.passed)}/${String(
            point.tests.total === null ? '—' : point.tests.total,
          )}`
        : '—',
      point.coverage ? (reliabilityPercent(point.coverage.lines) ?? '—') : '—',
      point.mutation && typeof point.mutation.score === 'number'
        ? `${String(point.mutation.score)}%`
        : '—',
    ]
  })
}

function reliabilitySnapshotsSection({ t, report }: ReliabilitySectionProps) {
  const history = report.history
  const snapshots = history.snapshots
  const snapshotsLimit = history.snapshotHistoryLimit || snapshots.length
  return reliabilityHistorySection({
    title: t('reliability.history.snapshots'),
    meta: t('reliability.history.snapshotsMeta', {
      count: snapshots.length,
      limit: snapshotsLimit,
    }),
    empty: t('reliability.history.emptySnapshots'),
    headers: [
      t('reliability.history.time'),
      t('reliability.history.commit'),
      t('reliability.history.gates'),
      t('reliability.history.tests'),
      t('reliability.coverage.lines'),
      t('reliability.history.mutation'),
    ],
    rows: reliabilitySnapshotRows(snapshots),
  })
}

function reliabilityTrendSection(props: ReliabilitySectionProps) {
  return reliabilitySection({
    title: props.t('reliability.trend.title'),
    children: [h(ReliabilityTrend, { t: props.t, rows: props.report.runtime.trend })],
  })
}

function reliabilityEventsSection(props: {
  t: Translator
  report: ReliabilityReport
  onOpenRequirement: (reqId: string) => void
}) {
  const t = props.t
  const events = props.report.runtime.recentEvents
  return reliabilitySection({
    title: t('reliability.events.title'),
    children: [
      events.length === 0
        ? reliabilityEmpty(t('reliability.events.empty'))
        : h(
            'div',
            { className: 'flb-rel-events' },
            events.map((event: ReliabilityContract.ReliabilityEventView) =>
              h(
                'div',
                { className: 'flb-rel-event', key: `${event.kind}:${event.at}:${event.title}` },
                h(
                  Chip,
                  { tone: event.kind === 'ops' ? 'warn' : 'error' },
                  t(`reliability.events.${event.kind}`),
                ),
                h('span', { className: 'flb-rel-event-time' }, formatMoment(event.at)),
                h('span', { className: 'flb-rel-event-title' }, event.title),
                event.detail
                  ? h('span', { className: 'flb-rel-event-detail' }, event.detail)
                  : null,
                h(
                  'button',
                  {
                    type: 'button',
                    onClick: () => {
                      props.onOpenRequirement(event.reqId)
                    },
                  },
                  t('reliability.events.open', { reqId: event.reqId }),
                ),
              ),
            ),
          ),
    ],
  })
}
/** 运维视图：只读事实 + 所有者动作（批准/拒绝/关闭/生成修复需求）。 */
