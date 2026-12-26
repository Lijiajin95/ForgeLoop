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
type ReliabilityDevRow = {
  key: string
  label: string
  current: MetricView
  base: MetricView | null | undefined
  text: (metric: MetricView) => string
  unit: string
  metricKey: string
}

export function ReliabilityPane(props: {
  t: Translator
  data?: WireReliabilityReport | null
  error?: string
  checkedAt?: string | undefined
  onRetry: () => void
  architectureReader?: Reader | undefined
  onEvaluate?: (commit: string, ticket?: string) => Promise<void>
  onOpenRequirement: (reqId: string) => void
}) {
  const t = props.t
  const wire = props.data
  const [compareCurrent, setCompareCurrent] = ReactRuntime.useState(0)
  const [compareBaseline, setCompareBaseline] = ReactRuntime.useState(1)
  const [tab, setTab] = ReactRuntime.useState<'overview' | 'tests'>('overview')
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
              setTab(key)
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
            coverageOnly: true,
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
            reliabilityCompareSection({
              t,
              report,
              current: compareCurrent,
              baseline: compareBaseline,
              onCurrent: setCompareCurrent,
              onBaseline: setCompareBaseline,
            }),
            reliabilityKpiSection({ t, report }),
            reliabilityGatesSection({ t, report }),
            reliabilityCoverageSection({ t, report }),
            reliabilityRuntimeSection({ t, report }),
            reliabilitySamplesSection({ t, report }),
            reliabilitySnapshotsSection({ t, report }),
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

function reliabilitySnapshotFlags(snapshot: ReliabilitySnapshot) {
  const availability = snapshot.availability
  const missing = availability === 'missing'
  const invalid = availability === 'invalid'
  const stale = availability === 'stale'
  return { missing, invalid, stale, qualityReady: !missing && !invalid }
}

function reliabilityUnavailableValue(t: Translator, invalid: boolean) {
  return invalid ? t('reliability.value.unavailable') : t('reliability.value.notCollected')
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

function reliabilityHead(props: {
  t: Translator
  report: ReliabilityReport
  checkedAt?: string | undefined
}) {
  const t = props.t
  const report = props.report
  const snapshot = report.snapshot
  const availability = snapshot.availability
  const missing = availability === 'missing'
  const invalid = availability === 'invalid'
  const stale = availability === 'stale'
  return h(
    'div',
    { className: 'flb-rel-head' },
    h('span', { className: 'flb-rel-head-title' }, t('reliability.title')),
    h(
      Chip,
      {
        tone: stale ? 'warn' : missing || invalid ? 'idle' : 'success',
      },
      t(
        stale
          ? 'reliability.snapshot.stale'
          : missing
            ? 'reliability.snapshot.missing'
            : invalid
              ? 'reliability.snapshot.invalid'
              : 'reliability.snapshot.fresh',
      ),
    ),
    h(
      'span',
      {
        className: 'flb-rel-meta flb-rel-measurement',
        title:
          report.measurement.source === 'snapshot'
            ? report.measurement.commit || undefined
            : undefined,
      },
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
    props.checkedAt !== undefined && props.checkedAt !== ''
      ? h(
          'span',
          { className: 'flb-rel-meta' },
          t('reliability.checkedAt', { time: formatMoment(props.checkedAt) }),
        )
      : null,
  )
}

function reliabilityVerdictDetail(t: Translator, verdict: ReturnType<typeof reliabilityVerdict>) {
  if (verdict.code === 'failed') {
    const parts: string[] = []
    if ((verdict.failedGates ?? 0) > 0) {
      parts.push(t('reliability.verdict.gatesPart', { count: verdict.failedGates ?? 0 }))
    }
    if ((verdict.failedTests ?? 0) > 0) {
      parts.push(t('reliability.verdict.testsPart', { count: verdict.failedTests ?? 0 }))
    }
    if ((verdict.lowCoverage ?? 0) > 0) {
      parts.push(t('reliability.verdict.coveragePart', { count: verdict.lowCoverage ?? 0 }))
    }
    return parts.join(t('reliability.verdict.join'))
  }
  if (verdict.code === 'stale') return t('reliability.verdict.staleHint')
  if (verdict.code === 'invalid') return t('reliability.verdict.invalidHint')
  if (verdict.code === 'pass') return t('reliability.verdict.passHint')
  return t('reliability.verdict.missingHint')
}

function reliabilityVerdictBanner(props: ReliabilitySectionProps) {
  const t = props.t
  const verdict = reliabilityVerdict(props.report)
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

function reliabilityWarnings(props: ReliabilitySectionProps) {
  const t = props.t
  const warnings = [...new Set(props.report.warnings)]
  if (warnings.length === 0 || reliabilityVerdict(props.report).code === 'missing') return null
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

function reliabilityDevPercent(value: number | null | undefined) {
  return value === null || value === undefined ? '—' : `${String(Math.round(value * 1000) / 10)}%`
}

function reliabilityDevStateKey(state: string | undefined) {
  return state === undefined || state === '' ? 'no-sample' : state
}

function reliabilityDevRatioText(t: Translator, metric: MetricView) {
  return metric.denominator === 0
    ? t('reliability.dev.state.no-sample')
    : `${reliabilityDevPercent(metric.value)}（${String(metric.numerator)}/${String(metric.denominator)}）`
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
  const diff = Math.round((current - previous) * 1000) / 10
  if (diff === 0) return unit === 'pp' ? '0 pp' : '0 min'
  return `${diff > 0 ? '+' : ''}${String(diff)} ${unit}`
}

function reliabilityDevMetricValue(
  metric: MetricView | null | undefined,
  key: string,
): number | null | undefined {
  if (!metric) return undefined
  if (key === 'value') return metric.value
  if (key === 'p50Minutes') return metric.p50Minutes
  if (key === 'p90Minutes') return metric.p90Minutes
  if (key === 'minutes') return metric.minutes
  if (key === 'numerator') return metric.numerator
  if (key === 'denominator') return metric.denominator
  if (key === 'samples') return metric.samples
  return undefined
}

function reliabilityDevRows(t: Translator, dev: ReliabilityDevView) {
  const baseline = dev.previous
  const ratioText = (metric: MetricView) => reliabilityDevRatioText(t, metric)
  const quantileText = (metric: MetricView) => reliabilityDevQuantileText(t, metric)
  const rows: readonly ReliabilityDevRow[] = [
    {
      key: 'startup',
      label: t('reliability.dev.startup'),
      current: dev.startup.started,
      base: baseline ? baseline.startup.started : null,
      text: ratioText,
      unit: 'pp',
      metricKey: 'value',
    },
    {
      key: 'startupWait',
      label: t('reliability.dev.startupWait'),
      current: dev.startup.waits,
      base: baseline ? baseline.startup.waits : null,
      text: quantileText,
      unit: 'min',
      metricKey: 'p50Minutes',
    },
    {
      key: 'commit',
      label: t('reliability.dev.commit'),
      current: dev.commit.completed,
      base: baseline ? baseline.commit.completed : null,
      text: ratioText,
      unit: 'pp',
      metricKey: 'value',
    },
    {
      key: 'cycle',
      label: t('reliability.dev.cycle'),
      current: dev.commit.cycle,
      base: baseline ? baseline.commit.cycle : null,
      text: quantileText,
      unit: 'min',
      metricKey: 'p50Minutes',
    },
    {
      key: 'firstPass',
      label: t('reliability.dev.firstPass'),
      current: dev.firstPass.passed,
      base: baseline ? baseline.firstPass.passed : null,
      text: ratioText,
      unit: 'pp',
      metricKey: 'value',
    },
    {
      key: 'manualRate',
      label: t('reliability.dev.manualRate'),
      current: dev.manual.rate,
      base: baseline ? baseline.manual.rate : null,
      text: ratioText,
      unit: 'pp',
      metricKey: 'value',
    },
    {
      key: 'manualMinutes',
      label: t('reliability.dev.manualMinutes'),
      current: {
        state: dev.manual.state,
        samples: dev.manual.samples,
        value: dev.manual.minutes,
      },
      base: baseline
        ? {
            state: baseline.manual.state,
            samples: baseline.manual.samples,
            value: baseline.manual.minutes,
          }
        : null,
      text: (metric: MetricView) =>
        metric.samples === 0 ? t('reliability.dev.state.no-sample') : `${String(metric.value)} min`,
      unit: 'min',
      metricKey: 'value',
    },
  ]
  return rows
}

function reliabilityDevSection(props: ReliabilitySectionProps) {
  const t = props.t
  const report = props.report
  const dev = report.dev
  const rows = reliabilityDevRows(t, dev)
  const windowFrom =
    report.window.from === null || report.window.from === ''
      ? t('reliability.dev.windowAll')
      : report.window.from
  const windowMeta = t('reliability.dev.window', {
    from: windowFrom,
    to: report.window.to,
    base: dev.previous ? dev.previous.window.to : t('reliability.dev.noBaseline'),
  })
  return h(
    'section',
    { className: 'flb-rel-section' },
    h(
      'div',
      { className: 'flb-rel-section-head' },
      h('span', { className: 'flb-rel-section-title' }, t('reliability.dev.title')),
      h('span', { className: 'flb-rel-section-meta' }, windowMeta),
    ),
    dev.startup.state === 'not-run'
      ? h('div', { className: 'flb-rel-empty' }, t('reliability.dev.empty'))
      : h(
          'table',
          { className: 'flb-rel-table' },
          h(
            'thead',
            null,
            h(
              'tr',
              null,
              h('th', null, t('reliability.dev.metric')),
              h('th', null, t('reliability.dev.current')),
              h('th', null, t('reliability.dev.baseline')),
              h('th', null, t('reliability.dev.delta')),
              h('th', null, t('reliability.dev.samples')),
              h('th', null, t('reliability.dev.state')),
            ),
          ),
          h(
            'tbody',
            null,
            rows.map((row) =>
              h(
                'tr',
                { key: row.key },
                h('td', null, row.label),
                h('td', null, row.text(row.current)),
                h('td', null, row.base ? row.text(row.base) : t('reliability.dev.noBaseline')),
                h(
                  'td',
                  null,
                  reliabilityDevDeltaText(
                    t,
                    reliabilityDevMetricValue(row.current, row.metricKey),
                    reliabilityDevMetricValue(row.base, row.metricKey),
                    row.unit,
                  ),
                ),
                h(
                  'td',
                  null,
                  row.current.samples === undefined
                    ? String(row.current.denominator ?? '—')
                    : String(row.current.samples),
                ),
                h(
                  'td',
                  null,
                  h(
                    Chip,
                    {
                      tone:
                        row.current.state === 'measured'
                          ? 'success'
                          : row.current.state === 'not-run'
                            ? 'idle'
                            : 'warn',
                    },
                    t(`reliability.dev.state.${reliabilityDevStateKey(row.current.state)}`),
                  ),
                ),
              ),
            ),
          ),
        ),
  )
}

function reliabilityFailureStagesSection(props: ReliabilitySectionProps) {
  const t = props.t
  const stages = props.report.failureStages
  if (stages.length === 0) {
    return h(
      'section',
      { className: 'flb-rel-section' },
      h(
        'div',
        { className: 'flb-rel-section-head' },
        h('span', { className: 'flb-rel-section-title' }, t('reliability.dev.failures')),
      ),
      h('div', { className: 'flb-rel-empty' }, t('reliability.dev.failuresEmpty')),
    )
  }
  const rows = stages.map((item) => ({
    key: item.stage,
    label: item.stage,
    current: item.current,
    previous: item.previous,
  }))
  return h(
    'section',
    { className: 'flb-rel-section' },
    h(
      'div',
      { className: 'flb-rel-section-head' },
      h('span', { className: 'flb-rel-section-title' }, t('reliability.dev.failures')),
    ),
    h(
      'table',
      { className: 'flb-rel-table' },
      h(
        'thead',
        null,
        h(
          'tr',
          null,
          h('th', null, t('reliability.dev.metric')),
          h('th', null, t('reliability.dev.current')),
          h('th', null, t('reliability.dev.baseline')),
          h('th', null, t('reliability.dev.delta')),
        ),
      ),
      h(
        'tbody',
        null,
        rows.map((row) =>
          h(
            'tr',
            { key: row.key },
            h('td', null, row.label),
            h('td', null, String(row.current)),
            h('td', null, String(row.previous)),
            h('td', null, String(row.current - row.previous)),
          ),
        ),
      ),
    ),
  )
}

function reliabilityDispatchSection(props: ReliabilitySectionProps) {
  const t = props.t
  const report = props.report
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
  return h(
    'section',
    { className: 'flb-rel-section' },
    h(
      'div',
      { className: 'flb-rel-section-head' },
      h('span', { className: 'flb-rel-section-title' }, t('reliability.dispatch.title')),
    ),
    h(
      'table',
      { className: 'flb-rel-table' },
      h(
        'thead',
        null,
        h(
          'tr',
          null,
          h('th', null, t('reliability.dev.metric')),
          h('th', null, t('reliability.dev.current')),
          h('th', null, t('reliability.dev.baseline')),
          h('th', null, t('reliability.dev.delta')),
        ),
      ),
      h(
        'tbody',
        null,
        rows.map((row) =>
          h(
            'tr',
            { key: row.key },
            h('td', null, labelOf(row.key)),
            h('td', null, show(row.current)),
            h('td', null, show(row.previous)),
            h('td', null, delta(row)),
          ),
        ),
      ),
    ),
  )
}

function reliabilityDeliverySection(props: ReliabilitySectionProps) {
  const t = props.t
  const value = props.report.delivery
  const groups = value.groups
  const durations = value.durations
  const accepted = groups.reduce(
    (sum: number, group: GroupCountView) => sum + (group.accepted ?? 0),
    0,
  )
  const delivered = groups.reduce(
    (sum: number, group: GroupCountView) => sum + (group.delivered ?? 0),
    0,
  )
  const percent =
    accepted === 0
      ? t('reliability.delivery.noSample')
      : `${String(Math.round((delivered / accepted) * 1000) / 10)}%（${String(delivered)}/${String(accepted)}）`
  const samples = durations.samples || 0
  const p50 = durations.medianMinutes
  const p90 = durations.p90Minutes
  const durationText =
    samples === 0
      ? t('reliability.delivery.noSample')
      : `P50 ${String(p50)} / P90 ${String(p90)} min（n=${String(samples)}）`
  const pending = Array.isArray(durations.pending) ? durations.pending.length : 0
  const rows = [
    {
      key: 'accepted',
      label: t('reliability.delivery.accepted'),
      value: String(accepted),
    },
    {
      key: 'delivered',
      label: t('reliability.delivery.delivered'),
      value: String(delivered),
    },
    { key: 'rate', label: t('reliability.delivery.rate'), value: percent },
    { key: 'duration', label: t('reliability.delivery.duration'), value: durationText },
    { key: 'pending', label: t('reliability.delivery.pending'), value: String(pending) },
    {
      key: 'source',
      label: t('reliability.delivery.source'),
      value: t('reliability.delivery.sourceUnmarked'),
    },
    {
      key: 'release',
      label: t('reliability.delivery.release'),
      value: t('reliability.delivery.releasePending'),
    },
  ]
  return h(
    'section',
    { className: 'flb-rel-section' },
    h(
      'div',
      { className: 'flb-rel-section-head' },
      h('span', { className: 'flb-rel-section-title' }, t('reliability.delivery.title')),
      h('span', { className: 'flb-rel-section-meta' }, `asOf ${value.cutoff || '—'}`),
    ),
    h(
      'table',
      { className: 'flb-rel-table' },
      h(
        'tbody',
        null,
        rows.map((row) =>
          h('tr', { key: row.key }, h('td', null, row.label), h('td', null, row.value)),
        ),
      ),
    ),
  )
}

const reliabilityCompareGetters: Readonly<Record<string, ReliabilityCompareGetter>> = {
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
  'architecture.crossLayerRatio': (point) =>
    point.architecture ? Math.round(point.architecture.crossLayerRatio * 1000) / 10 : null,
}

function reliabilityCompareValueOf(point: ReliabilityHistoryPoint, key: string) {
  const getter = reliabilityCompareGetters[key]
  return getter ? getter(point) : null
}

function reliabilityCompareShow(t: Translator, value: number | null, unit: string) {
  if (value === null) return t('reliability.compare.missing')
  if (unit === 'ratio' || unit === 'percent') {
    return `${String(Math.round(value * 10) / 10)}%`
  }
  return scalarText(value)
}

function reliabilityCompareDelta(current: number | null, baseline: number | null, unit: string) {
  if (current === null || baseline === null) return '—'
  const diff =
    unit === 'ratio'
      ? Math.round((current - baseline) * 1000) / 10
      : Math.round((current - baseline) * 10) / 10
  if (diff === 0) return unit === 'count' ? '0' : '0 pp'
  const suffix = unit === 'count' ? '' : ' pp'
  return `${diff > 0 ? '+' : ''}${String(diff)}${suffix}`
}

function reliabilityCompareRows(t: Translator) {
  return [
    { key: 'gates.rate', label: t('reliability.compare.gates'), unit: 'ratio' },
    { key: 'gates.fail', label: t('reliability.compare.gatesFail'), unit: 'count' },
    { key: 'tests.passed', label: t('reliability.compare.testsPassed'), unit: 'count' },
    { key: 'tests.failed', label: t('reliability.compare.testsFailed'), unit: 'count' },
    { key: 'tests.skipped', label: t('reliability.compare.testsSkipped'), unit: 'count' },
    { key: 'coverage.statements', label: t('reliability.coverage.statements'), unit: 'percent' },
    { key: 'coverage.lines', label: t('reliability.compare.lines'), unit: 'percent' },
    {
      key: 'coverage.functions',
      label: t('reliability.compare.functions'),
      unit: 'percent',
    },
    {
      key: 'coverage.branches',
      label: t('reliability.compare.branches'),
      unit: 'percent',
    },
    { key: 'mutation.score', label: t('reliability.compare.mutation'), unit: 'percent' },
    {
      key: 'architecture.modules',
      label: t('reliability.compare.modules'),
      unit: 'count',
    },
    {
      key: 'architecture.localEdges',
      label: t('reliability.compare.localEdges'),
      unit: 'count',
    },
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
      onChange: (event: DomEvent) => {
        props.onChange(Number(event.target.value))
      },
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
  coverageOnly?: boolean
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
    return h(
      'section',
      { className: 'flb-rel-section' },
      h(
        'div',
        { className: 'flb-rel-section-head' },
        h('span', { className: 'flb-rel-section-title' }, t('reliability.compare.title')),
      ),
      h('div', { className: 'flb-rel-empty' }, t('reliability.compare.needTwo')),
    )
  }
  const currentIndex = Math.min(props.current, points.length - 1)
  const baselineIndex = Math.min(props.baseline, points.length - 1)
  const currentPoint = points[currentIndex]
  const baselinePoint = points[baselineIndex]
  if (!currentPoint || !baselinePoint) return null
  const same = currentPoint === baselinePoint
  const incomparable =
    currentPoint.schemaVersion !== baselinePoint.schemaVersion ||
    (props.coverageOnly === true &&
      (currentPoint.comparisonKey === undefined ||
        currentPoint.comparisonKey !== baselinePoint.comparisonKey))
  const rows = reliabilityCompareRows(t).filter(
    (row) => props.coverageOnly !== true || row.key.startsWith('coverage.'),
  )
  return h(
    'section',
    { className: 'flb-rel-section' },
    h(
      'div',
      { className: 'flb-rel-section-head' },
      h('span', { className: 'flb-rel-section-title' }, t('reliability.compare.title')),
      h('span', { className: 'flb-rel-section-meta' }, t('reliability.compare.current')),
      reliabilityCompareSelect({ points, value: currentIndex, onChange: props.onCurrent }),
      h('span', { className: 'flb-rel-section-meta' }, t('reliability.compare.baseline')),
      reliabilityCompareSelect({ points, value: baselineIndex, onChange: props.onBaseline }),
    ),
    same
      ? h('div', { className: 'flb-rel-empty' }, t('reliability.compare.sameSnapshot'))
      : incomparable
        ? h('div', { className: 'flb-rel-empty' }, t('reliability.compare.incomparableHint'))
        : h(
            'table',
            { className: 'flb-rel-table' },
            h(
              'thead',
              null,
              h(
                'tr',
                null,
                h('th', null, t('reliability.compare.metric')),
                h('th', null, t('reliability.compare.current')),
                h('th', null, t('reliability.compare.baseline')),
                h('th', null, t('reliability.compare.delta')),
              ),
            ),
            h(
              'tbody',
              null,
              rows.map((row) => {
                const current = reliabilityCompareValueOf(currentPoint, row.key)
                const baseline = reliabilityCompareValueOf(baselinePoint, row.key)
                return h(
                  'tr',
                  { key: row.key },
                  h('td', null, row.label),
                  h('td', null, reliabilityCompareShow(t, current, row.unit)),
                  h('td', null, reliabilityCompareShow(t, baseline, row.unit)),
                  h('td', null, reliabilityCompareDelta(current, baseline, row.unit)),
                )
              }),
            ),
          ),
  )
}

function reliabilityGatesSummary(t: Translator, gates: readonly ReliabilityGateView[]) {
  const counts = { pass: 0, fail: 0, skipped: 0, not_run: 0 }
  for (const gate of gates) {
    if (gate.status === 'pass') counts.pass += 1
    else if (gate.status === 'fail') counts.fail += 1
    else if (gate.status === 'skipped') counts.skipped += 1
    else counts.not_run += 1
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

function reliabilityGateKpi(
  t: Translator,
  snapshot: ReliabilitySnapshot,
  unavailableValue: string,
) {
  const gates = snapshot.gates
  const summary = reliabilityGatesSummary(t, gates)
  const counts = summary.counts
  const unavailable = snapshot.availability === 'missing' || snapshot.availability === 'invalid'
  const value = unavailable
    ? unavailableValue
    : summary.denominator === 0
      ? t('reliability.value.none')
      : `${String(counts.pass)}/${String(summary.denominator)}`
  const tone = unavailable
    ? 'idle'
    : counts.fail > 0
      ? 'error'
      : counts.pass + counts.fail + counts.skipped + counts.not_run === counts.pass
        ? 'success'
        : 'warn'
  return { value, tone, note: gates.length > 0 ? summary.text : '' }
}

function reliabilityTestKpi(
  t: Translator,
  tests: ReliabilityTestsView | null,
  unavailableValue: string,
) {
  if (!tests) return { value: unavailableValue, note: '', tone: 'idle' }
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
  const value = coverage ? reliabilityPercent(coverage.lines) : null
  const threshold = coverage ? coverage.thresholds.lines : 0
  const tone = value === null ? 'idle' : (coverage?.lines ?? 0) >= threshold ? 'success' : 'warn'
  return { value, threshold, tone }
}

function reliabilityMutationKpi(
  t: Translator,
  snapshot: ReliabilitySnapshot,
  unavailableValue: string,
) {
  const mutation = snapshot.mutation
  if (!mutation) {
    const missing = snapshot.availability === 'missing'
    const invalid = snapshot.availability === 'invalid'
    return {
      value: missing || invalid ? unavailableValue : t('reliability.value.notRun'),
      tone: 'idle',
      note: t('reliability.value.notRun'),
    }
  }
  const score = mutation.score
  return {
    value: score === null ? t('reliability.value.none') : `${String(score)}%`,
    tone:
      score === null
        ? 'idle'
        : score >= mutation.thresholds.break
          ? 'success'
          : score >= mutation.thresholds.low
            ? 'warn'
            : 'error',
    note: `break ${String(mutation.thresholds.break)}`,
  }
}

function reliabilityKpiSection(props: ReliabilitySectionProps) {
  const t = props.t
  const snapshot = props.report.snapshot
  const flags = reliabilitySnapshotFlags(snapshot)
  if (!flags.qualityReady) return null
  const unavailableValue = reliabilityUnavailableValue(t, flags.invalid)
  const gateKpi = reliabilityGateKpi(t, snapshot, unavailableValue)
  const testKpi = reliabilityTestKpi(t, snapshot.tests, unavailableValue)
  const lineKpi = reliabilityCoverageKpi(snapshot.coverage)
  const mutationKpi = reliabilityMutationKpi(t, snapshot, unavailableValue)
  return h(
    'div',
    { className: 'flb-rel-kpis' },
    h(ReliabilityKpi, {
      label: t('reliability.kpi.gates'),
      value: gateKpi.value,
      note: gateKpi.note,
      tone: gateKpi.tone,
    }),
    h(ReliabilityKpi, {
      label: t('reliability.kpi.tests'),
      value: testKpi.value,
      note: testKpi.note,
      tone: testKpi.tone,
    }),
    h(ReliabilityKpi, {
      label: t('reliability.kpi.lines'),
      value: lineKpi.value === null ? unavailableValue : lineKpi.value,
      note: snapshot.coverage
        ? t('reliability.coverage.threshold', { value: lineKpi.threshold })
        : t('reliability.value.notCollected'),
      tone: lineKpi.tone,
    }),
    h(ReliabilityKpi, {
      label: t('reliability.kpi.mutation'),
      value: mutationKpi.value,
      note: mutationKpi.note,
      tone: mutationKpi.tone,
    }),
  )
}

function reliabilityGateRow(
  t: Translator,
  gate: ReliabilityGateView,
  stale: boolean,
  snapshot: ReliabilitySnapshot,
) {
  return h(
    'tr',
    { key: gate.id },
    h(
      'td',
      null,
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
    ),
    h('td', null, gate.label || gate.id),
    h('td', null, reliabilityUnit(t, gate, gate.measured)),
    h('td', null, reliabilityUnit(t, gate, gate.threshold)),
    h('td', null, reliabilityDuration(gate.durationMs)),
    h('td', null, formatMoment(gate.at)),
    h(
      'td',
      null,
      h(
        'details',
        { className: 'flb-rel-gate-detail' },
        h('summary', null, t('reliability.gates.details')),
        h(
          'div',
          null,
          h(Kv, { label: t('reliability.gates.command') }, gate.command || '—'),
          h(Kv, { label: t('reliability.gates.evidence') }, snapshot.path || '—'),
        ),
      ),
    ),
  )
}

function reliabilityGatesSection(props: ReliabilitySectionProps) {
  const t = props.t
  const snapshot = props.report.snapshot
  const gates = snapshot.gates
  const flags = reliabilitySnapshotFlags(snapshot)
  if (!flags.qualityReady) return null
  const summary = reliabilityGatesSummary(t, gates)
  return h(
    'section',
    { className: 'flb-rel-section' },
    h(
      'div',
      { className: 'flb-rel-section-head' },
      h('span', { className: 'flb-rel-section-title' }, t('reliability.gates.title')),
      gates.length > 0 ? h('span', { className: 'flb-rel-section-meta' }, summary.text) : null,
      flags.stale ? h(Chip, { tone: 'warn' }, t('reliability.gates.staleTag')) : null,
    ),
    flags.missing
      ? h(
          'div',
          { className: 'flb-rel-empty' },
          t('reliability.snapshot.missing'),
          '：',
          t('reliability.snapshot.missingHint'),
        )
      : flags.invalid
        ? h(
            'div',
            { className: 'flb-rel-error' },
            t('reliability.snapshot.invalidHint'),
            snapshot.error ? ` ${snapshot.error}` : '',
          )
        : gates.length === 0
          ? h('div', { className: 'flb-rel-empty' }, t('reliability.gates.empty'))
          : h(
              'table',
              { className: 'flb-rel-table' },
              h(
                'thead',
                null,
                h(
                  'tr',
                  null,
                  h('th', null, t('reliability.gates.status')),
                  h('th', null, t('reliability.gates.gate')),
                  h('th', null, t('reliability.gates.measured')),
                  h('th', null, t('reliability.gates.threshold')),
                  h('th', null, t('reliability.gates.duration')),
                  h('th', null, t('reliability.gates.at')),
                  h('th', null, t('reliability.gates.details')),
                ),
              ),
              h(
                'tbody',
                null,
                gates.map((gate: ReliabilityGateView) =>
                  reliabilityGateRow(t, gate, flags.stale, snapshot),
                ),
              ),
            ),
  )
}

function reliabilityCoverageBars(t: Translator, coverage: ReliabilityCoverageView) {
  const rows: readonly (readonly [string, number | null, number])[] = [
    ['lines', coverage.lines, coverage.thresholds.lines],
    ['statements', coverage.statements, coverage.thresholds.statements],
    ['functions', coverage.functions, coverage.thresholds.functions],
    ['branches', coverage.branches, coverage.thresholds.branches],
  ]
  return h(
    'div',
    { className: 'flb-rel-bars' },
    rows.map(([key, value, threshold]) =>
      h(
        'div',
        { className: 'flb-rel-bar-row', key },
        h(
          'div',
          { className: 'flb-rel-bar-head' },
          h('span', null, t(`reliability.coverage.${key}`)),
          h(
            'span',
            { className: 'flb-rel-bar-value' },
            `${String(value === null ? '—' : reliabilityPercent(value))} · ${t(
              'reliability.coverage.threshold',
              { value: threshold },
            )}`,
          ),
        ),
        h(ReliabilityBar, {
          label: t(`reliability.coverage.${key}`),
          value: value ?? null,
          threshold: threshold,
          tone: value === null ? 'brand' : value >= threshold ? 'success' : 'warn',
        }),
      ),
    ),
  )
}

function reliabilityKeyCoverageTable(props: {
  t: Translator
  keyCoverage: ReliabilityContract.KeyCoverageSummary
}) {
  const t = props.t
  const keyCoverage = props.keyCoverage
  return h(
    'details',
    { className: 'flb-rel-key' },
    h(
      'summary',
      null,
      `${t('reliability.coverage.keyTitle')}：${t('reliability.coverage.key', {
        passed: keyCoverage.passed,
        total: keyCoverage.total,
      })}`,
    ),
    h(
      'table',
      { className: 'flb-rel-table' },
      h(
        'thead',
        null,
        h(
          'tr',
          null,
          h('th', null, t('reliability.coverage.file')),
          h('th', null, t('reliability.coverage.lines')),
          h('th', null, t('reliability.coverage.functions')),
          h('th', null, t('reliability.coverage.branches')),
          h('th', null, t('reliability.gates.status')),
        ),
      ),
      h(
        'tbody',
        null,
        keyCoverage.files.map((file: FileCoverageView) =>
          h(
            'tr',
            { key: file.path },
            h('td', null, file.path),
            h(
              'td',
              null,
              `${String(file.lines === null ? '—' : reliabilityPercent(file.lines))} / ≥${String(
                file.thresholds.lines,
              )}%`,
            ),
            h(
              'td',
              null,
              `${String(file.functions === null ? '—' : reliabilityPercent(file.functions))} / ≥${String(
                file.thresholds.functions,
              )}%`,
            ),
            h(
              'td',
              null,
              `${String(file.branches === null ? '—' : reliabilityPercent(file.branches))} / ≥${String(
                file.thresholds.branches,
              )}%`,
            ),
            h(
              'td',
              null,
              h(
                Chip,
                {
                  tone: file.passed === true ? 'success' : file.present === true ? 'error' : 'idle',
                },
                t(
                  file.present === true
                    ? 'reliability.coverage.recorded'
                    : 'reliability.coverage.absent',
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  )
}

function reliabilityBudgetChips(props: {
  t: Translator
  budgets: ReliabilityBudgetsView | null
  suppressions: number
}) {
  const t = props.t
  const budgets = props.budgets
  return h(
    'div',
    { className: 'flb-rel-budgets' },
    budgets
      ? h(
          Chip,
          {
            tone: budgets.assertions.current <= budgets.assertions.baseline ? 'success' : 'error',
          },
          t('reliability.budget.assertions', {
            current: budgets.assertions.current,
            baseline: budgets.assertions.baseline,
          }),
        )
      : null,
    budgets
      ? h(
          Chip,
          { tone: budgets.tokens.overLimit === 0 ? 'success' : 'error' },
          t('reliability.budget.tokens', {
            over: budgets.tokens.overLimit,
            max: budgets.tokens.maxFile
              ? `${budgets.tokens.maxFile} · ${String(budgets.tokens.maxTokens ?? '—')}`
              : '—',
          }),
        )
      : null,
    h(
      Chip,
      { tone: 'idle' },
      t('reliability.budget.suppressions', {
        count: props.suppressions || 0,
      }),
    ),
  )
}

function reliabilityPerFileCoverageTable(props: {
  t: Translator
  coverage: ReliabilityCoverageView
}) {
  const t = props.t
  const perFile = props.coverage.perFile
  if (perFile === undefined) {
    return h('p', { className: 'flb-rel-note' }, t('reliability.coverage.perFileMissing'))
  }
  const failed = perFile.total - perFile.passed
  return h(
    'div',
    { className: 'flb-rel-perfile' },
    h(
      Chip,
      { tone: perFile.total > 0 && failed === 0 ? 'success' : 'error' },
      t('reliability.coverage.perFilePass', {
        passed: perFile.passed,
        total: perFile.total,
      }),
    ),
    failed === 0
      ? null
      : h(
          'details',
          { className: 'flb-rel-key' },
          h('summary', null, t('reliability.coverage.perFileFailures', { count: failed })),
          perFile.failures.length === 0
            ? h('p', { className: 'flb-rel-note' }, t('reliability.coverage.perFileLegacy'))
            : h(
                'table',
                { className: 'flb-rel-table' },
                h(
                  'thead',
                  null,
                  h(
                    'tr',
                    null,
                    h('th', null, t('reliability.coverage.file')),
                    h('th', null, t('reliability.coverage.metric')),
                    h('th', null, t('reliability.coverage.actual')),
                    h('th', null, t('reliability.coverage.target')),
                    h('th', null, t('reliability.coverage.gap')),
                  ),
                ),
                h(
                  'tbody',
                  null,
                  perFile.failures.flatMap((failure: ReliabilityContract.CoverageFailure) =>
                    failure.gaps.length === 0
                      ? [
                          h(
                            'tr',
                            { key: failure.path },
                            h('td', null, failure.path),
                            h('td', { colSpan: 4 }, t('reliability.coverage.perFileLegacyGap')),
                          ),
                        ]
                      : failure.gaps.map((gap: ReliabilityContract.CoverageGap) =>
                          h(
                            'tr',
                            { key: `${failure.path}-${gap.metric}` },
                            h('td', null, failure.path),
                            h('td', null, t(`reliability.coverage.${gap.metric}`)),
                            h('td', null, gap.actual === null ? '—' : `${String(gap.actual)}%`),
                            h('td', null, `${String(gap.target)}%`),
                            h(
                              'td',
                              null,
                              gap.actual === null
                                ? '—'
                                : `${String(Math.round((gap.target - gap.actual) * 10) / 10)}%`,
                            ),
                          ),
                        ),
                  ),
                ),
              ),
          perFile.omittedFailures > 0
            ? h(
                'p',
                { className: 'flb-rel-note' },
                t('reliability.coverage.perFileOmitted', {
                  count: perFile.omittedFailures,
                }),
              )
            : null,
        ),
  )
}

function reliabilityCoverageSection(props: ReliabilitySectionProps) {
  const t = props.t
  const snapshot = props.report.snapshot
  const coverage = snapshot.coverage
  const keyCoverage = snapshot.keyCoverage
  const budgets = snapshot.budgets
  const flags = reliabilitySnapshotFlags(snapshot)
  if (!flags.qualityReady) return null
  const unavailableValue = reliabilityUnavailableValue(t, flags.invalid)
  return h(
    'section',
    { className: 'flb-rel-section' },
    h(
      'div',
      { className: 'flb-rel-section-head' },
      h('span', { className: 'flb-rel-section-title' }, t('reliability.coverage.title')),
      coverage
        ? h(
            'span',
            { className: 'flb-rel-section-meta' },
            t('reliability.coverage.key', {
              passed: keyCoverage ? keyCoverage.passed : '—',
              total: keyCoverage ? keyCoverage.total : '—',
            }),
          )
        : null,
    ),
    !coverage
      ? h(
          'div',
          { className: 'flb-rel-empty' },
          flags.invalid
            ? `${unavailableValue}：${t('reliability.snapshot.missingHint')}`
            : t('reliability.coverage.notCollected'),
        )
      : h(
          'div',
          null,
          reliabilityCoverageBars(t, coverage),
          reliabilityPerFileCoverageTable({ t, coverage }),
          keyCoverage ? reliabilityKeyCoverageTable({ t, keyCoverage }) : null,
          budgets || snapshot.suppressions
            ? reliabilityBudgetChips({ t, budgets, suppressions: snapshot.suppressions })
            : null,
        ),
  )
}

function ReliabilityRateCard(props: {
  t: Translator
  label: string
  rate: RateView
  threshold: number
}) {
  const t = props.t
  const rate = props.rate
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

function reliabilityFailureRoundsBlock(props: {
  t: Translator
  failureRounds: ReliabilityContract.ReliabilityRuntimeView['failureRounds']
}) {
  const t = props.t
  const failureRounds = props.failureRounds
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
  return h(
    'div',
    { className: 'flb-rel-block' },
    h('div', { className: 'flb-rel-block-title' }, t('reliability.runtime.failureRounds')),
    h('div', { className: 'flb-rel-big' }, String(failureRounds.total || 0)),
    h(
      'div',
      { className: 'flb-rel-rate-note' },
      failureRounds.perRequirement === null
        ? t('reliability.value.none')
        : t('reliability.runtime.perRequirement', {
            value: failureRounds.perRequirement,
          }),
    ),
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
  )
}

function reliabilityTasksBlock(props: {
  t: Translator
  tasks: ReliabilityContract.ReliabilityRuntimeView['tasks']
}) {
  const t = props.t
  const tasks = props.tasks
  return h(
    'div',
    { className: 'flb-rel-block' },
    h('div', { className: 'flb-rel-block-title' }, t('reliability.runtime.tasks')),
    h(
      'div',
      { className: 'flb-rel-big' },
      `${String(tasks.delivered || 0)}/${String(tasks.total || 0)}`,
    ),
    h(
      'div',
      { className: 'flb-rel-rate-note' },
      t('reliability.runtime.tasksSummary', {
        delivered: tasks.delivered || 0,
        total: tasks.total || 0,
        failed: tasks.failed || 0,
        blocked: tasks.blocked || 0,
        awaitingUser: tasks.awaitingUser || 0,
        running: tasks.running || 0,
      }),
    ),
  )
}

function reliabilityOpsBlock(props: {
  t: Translator
  ops: ReliabilityContract.ReliabilityOpsView
}) {
  const t = props.t
  const ops = props.ops
  const recoveryRate =
    (ops.closed || 0) > 0 ? Math.round(((ops.recovered || 0) / ops.closed) * 1000) / 10 : null
  return h(
    'div',
    { className: 'flb-rel-block' },
    h('div', { className: 'flb-rel-block-title' }, t('reliability.runtime.ops')),
    h(
      'div',
      { className: 'flb-rel-big' },
      recoveryRate === null ? '—' : `${String(recoveryRate)}%`,
    ),
    h(
      'div',
      { className: 'flb-rel-rate-note' },
      t('reliability.runtime.opsSummary', {
        recovered: ops.recovered || 0,
        closed: ops.closed || 0,
        unresolved: ops.unresolved || 0,
      }),
    ),
    h(
      'div',
      { className: 'flb-rel-note' },
      `${t('reliability.runtime.mttr')}：${reliabilitySeconds(t, ops.mttrSeconds)}`,
    ),
  )
}

function reliabilityCandidateBuildsBlock(props: {
  t: Translator
  candidateBuilds: number
  windowText: string
}) {
  return h(
    'div',
    { className: 'flb-rel-block' },
    h('div', { className: 'flb-rel-block-title' }, props.t('reliability.runtime.candidateBuilds')),
    h('div', { className: 'flb-rel-big' }, String(props.candidateBuilds || 0)),
    h('div', { className: 'flb-rel-rate-note' }, props.windowText),
  )
}

function reliabilityDeploymentIntentsBlock(props: {
  t: Translator
  intents: ReliabilityContract.ReliabilityRuntimeView['deploymentIntents']
}) {
  const t = props.t
  const intents = props.intents
  return h(
    'div',
    { className: 'flb-rel-block', style: { marginTop: '10px' } },
    h('div', { className: 'flb-rel-block-title' }, t('reliability.runtime.deploymentIntents')),
    h(
      'div',
      { className: 'flb-rel-rate-note' },
      t('reliability.runtime.deploymentIntentsNote', {
        verified: intents.verified || 0,
        failed: intents.failed || 0,
        rolledBack: intents.rolledBack || 0,
        pending: intents.pending || 0,
      }),
    ),
  )
}

function reliabilityDeploymentFailuresBlock(props: {
  t: Translator
  failures: readonly { readonly checkId: string; readonly count: number }[]
}) {
  const t = props.t
  const failures = props.failures
  return h(
    'div',
    { className: 'flb-rel-block', style: { marginTop: '10px' } },
    h('div', { className: 'flb-rel-block-title' }, t('reliability.runtime.deploymentFailures')),
    failures.length === 0
      ? h('div', { className: 'flb-rel-rate-note' }, t('reliability.runtime.noDeploymentFailures'))
      : h(
          'div',
          { className: 'flb-rel-budgets' },
          failures.map((failure) =>
            h(
              Chip,
              { key: failure.checkId, tone: 'warn' },
              `${failure.checkId} × ${String(failure.count)}`,
            ),
          ),
        ),
  )
}

function reliabilityRuntimeSection(props: ReliabilitySectionProps) {
  const t = props.t
  const report = props.report
  const runtime = report.runtime
  const rates = [
    runtime.verification,
    runtime.firstPassVerification,
    runtime.businessReview,
    runtime.deployment,
  ]
  const hasSamples = rates.some((rate) => (rate.total || 0) > 0)
  const smallSample = rates.some((rate) => (rate.total || 0) > 0 && (rate.total || 0) < 5)
  const windowText = reliabilityWindowText(t, report.window)
  const deploymentFailures = Array.isArray(runtime.deploymentFailures)
    ? runtime.deploymentFailures
    : []
  return h(
    'section',
    { className: 'flb-rel-section' },
    h(
      'div',
      { className: 'flb-rel-section-head' },
      h('span', { className: 'flb-rel-section-title' }, t('reliability.runtime.title')),
      h('span', { className: 'flb-rel-section-meta' }, windowText),
      smallSample ? h(Chip, { tone: 'warn' }, t('reliability.smallSample')) : null,
    ),
    !hasSamples
      ? h('div', { className: 'flb-rel-empty' }, t('reliability.runtime.noSamples'))
      : null,
    h(
      'div',
      { className: 'flb-rel-rates' },
      h(ReliabilityRateCard, {
        t,
        label: t('reliability.runtime.verification'),
        rate: runtime.verification,
        threshold: 90,
      }),
      h(ReliabilityRateCard, {
        t,
        label: t('reliability.runtime.firstPass'),
        rate: runtime.firstPassVerification,
        threshold: 80,
      }),
      h(ReliabilityRateCard, {
        t,
        label: t('reliability.runtime.businessReview'),
        rate: runtime.businessReview,
        threshold: 100,
      }),
      h(ReliabilityRateCard, {
        t,
        label: t('reliability.runtime.deployment'),
        rate: runtime.deployment,
        threshold: 100,
      }),
    ),
    h(
      'div',
      { className: 'flb-rel-note' },
      `${t('reliability.runtime.ratesNote')} ${t('reliability.runtime.tasksNote')}`,
    ),
    h(
      'div',
      { className: 'flb-rel-grid', style: { marginTop: '10px' } },
      reliabilityFailureRoundsBlock({ t, failureRounds: runtime.failureRounds }),
      reliabilityTasksBlock({ t, tasks: runtime.tasks }),
      reliabilityOpsBlock({ t, ops: runtime.ops }),
      reliabilityCandidateBuildsBlock({
        t,
        candidateBuilds: runtime.candidateBuilds,
        windowText,
      }),
    ),
    reliabilityDeploymentIntentsBlock({ t, intents: runtime.deploymentIntents }),
    reliabilityDeploymentFailuresBlock({ t, failures: deploymentFailures }),
  )
}

function reliabilityHistoryTable(props: {
  headers: readonly string[]
  rows: readonly (readonly React.ReactNode[])[]
}) {
  return h(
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
          props.headers.map((header: string) => h('th', { key: header }, header)),
        ),
      ),
      h(
        'tbody',
        null,
        props.rows.map((cells, index) =>
          h(
            'tr',
            { key: index },
            cells.map((cell, cellIndex) => h('td', { key: cellIndex }, cell)),
          ),
        ),
      ),
    ),
  )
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

function reliabilitySamplesSection(props: ReliabilitySectionProps) {
  const t = props.t
  const history = props.report.history
  const samples = history.samples
  const samplesLimit = history.sampleLimit || samples.length
  return h(
    'section',
    { className: 'flb-rel-section' },
    h(
      'div',
      { className: 'flb-rel-section-head' },
      h('span', { className: 'flb-rel-section-title' }, t('reliability.history.samples')),
      h(
        'span',
        { className: 'flb-rel-section-meta' },
        t('reliability.history.samplesMeta', {
          count: samples.length,
          limit: samplesLimit,
        }),
      ),
    ),
    samples.length === 0
      ? h('div', { className: 'flb-rel-empty' }, t('reliability.history.emptySamples'))
      : reliabilityHistoryTable({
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
        }),
    h('div', { className: 'flb-rel-note' }, t('reliability.history.samplesNote')),
  )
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

function reliabilitySnapshotsSection(props: ReliabilitySectionProps) {
  const t = props.t
  const history = props.report.history
  const snapshots = history.snapshots
  const snapshotsLimit = history.snapshotHistoryLimit || snapshots.length
  return h(
    'section',
    { className: 'flb-rel-section' },
    h(
      'div',
      { className: 'flb-rel-section-head' },
      h('span', { className: 'flb-rel-section-title' }, t('reliability.history.snapshots')),
      h(
        'span',
        { className: 'flb-rel-section-meta' },
        t('reliability.history.snapshotsMeta', {
          count: snapshots.length,
          limit: snapshotsLimit,
        }),
      ),
    ),
    snapshots.length === 0
      ? h('div', { className: 'flb-rel-empty' }, t('reliability.history.emptySnapshots'))
      : reliabilityHistoryTable({
          headers: [
            t('reliability.history.time'),
            t('reliability.history.commit'),
            t('reliability.history.gates'),
            t('reliability.history.tests'),
            t('reliability.coverage.lines'),
            t('reliability.history.mutation'),
          ],
          rows: reliabilitySnapshotRows(snapshots),
        }),
  )
}

function reliabilityTrendSection(props: ReliabilitySectionProps) {
  const t = props.t
  return h(
    'section',
    { className: 'flb-rel-section' },
    h(
      'div',
      { className: 'flb-rel-section-head' },
      h('span', { className: 'flb-rel-section-title' }, t('reliability.trend.title')),
    ),
    h(ReliabilityTrend, { t, rows: props.report.runtime.trend }),
  )
}

function reliabilityEventsSection(props: {
  t: Translator
  report: ReliabilityReport
  onOpenRequirement: (reqId: string) => void
}) {
  const t = props.t
  const events = props.report.runtime.recentEvents
  return h(
    'section',
    { className: 'flb-rel-section' },
    h(
      'div',
      { className: 'flb-rel-section-head' },
      h('span', { className: 'flb-rel-section-title' }, t('reliability.events.title')),
    ),
    events.length === 0
      ? h('div', { className: 'flb-rel-empty' }, t('reliability.events.empty'))
      : h(
          'div',
          { className: 'flb-rel-events' },
          events.map((event: ReliabilityContract.ReliabilityEventView) =>
            h(
              'div',
              {
                className: 'flb-rel-event',
                key: `${event.kind}:${event.at}:${event.title}`,
              },
              h(
                Chip,
                { tone: event.kind === 'ops' ? 'warn' : 'error' },
                t(`reliability.events.${event.kind}`),
              ),
              h('span', { className: 'flb-rel-event-time' }, formatMoment(event.at)),
              h('span', { className: 'flb-rel-event-title' }, event.title),
              event.detail ? h('span', { className: 'flb-rel-event-detail' }, event.detail) : null,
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
  )
}
/** 运维视图：只读事实 + 所有者动作（批准/拒绝/关闭/生成修复需求）。 */
