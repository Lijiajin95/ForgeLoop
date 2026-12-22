import { h } from './runtime'
import { Chip } from './shared'
import { ReliabilityKpi, reliabilityDuration } from './part-apply-01'

type AttemptMetrics = ReliabilityContract.VerificationAttemptMetrics

function ratePercent(rate: { readonly rate: number | null }): string {
  return rate.rate === null ? '—' : `${String(rate.rate)}%`
}

function rateTone(rate: { readonly rate: number | null }): string {
  return rate.rate === null ? 'idle' : 'brand'
}

function evidenceSection(t: Translator, evidence: ReliabilityContract.VerificationEvidenceMetrics) {
  const percent = (value: number | null): string => (value === null ? '—' : `${String(value)}%`)
  const rows: readonly (readonly [string, number | string])[] = [
    ['evaluatedRequirements', evidence.evaluatedRequirements],
    ['attemptsWithReport', evidence.attemptsWithReport],
    ['unreadableReports', evidence.unreadableReports],
    ['positiveCovered', mathText(evidence.positiveCovered, evidence.requiredScenarios)],
    ['integrityViolations', evidence.integrityViolations],
    ['planChangeReasons', evidence.planChangeReasons],
    ['planChangesWithoutReason', evidence.planChangesWithoutReason],
  ]
  return h(
    'section',
    { className: 'flb-rel-block flb-test-evidence' },
    h('div', { className: 'flb-rel-block-title' }, t('reliability.evidence.title')),
    h(
      'div',
      { className: 'flb-rel-kpis' },
      h(ReliabilityKpi, {
        label: t('reliability.evidence.requiredScenario'),
        value: percent(evidence.requiredScenarioRate),
        note: `${String(evidence.requiredScenariosPassed)}/${String(evidence.requiredScenarios)}`,
        tone: evidence.requiredScenarioRate === null ? 'idle' : 'brand',
      }),
      h(ReliabilityKpi, {
        label: t('reliability.evidence.acceptance'),
        value: percent(evidence.acceptanceCoverage),
        note: `${String(evidence.acceptanceCovered)}/${String(evidence.acceptanceCriteria)}`,
        tone: evidence.acceptanceCoverage === null ? 'idle' : 'brand',
      }),
      h(ReliabilityKpi, {
        label: t('reliability.evidence.negative'),
        value: percent(evidence.negativeCoverage),
        note: `${String(evidence.negativeCovered)}/${String(evidence.requiredScenarios)}`,
        tone: evidence.negativeCoverage === null ? 'idle' : 'brand',
      }),
      h(ReliabilityKpi, {
        label: t('reliability.evidence.identity'),
        value: String(evidence.identityMismatches),
        note: t('reliability.sample', { count: evidence.attemptsWithReport }),
        tone:
          evidence.attemptsWithReport === 0
            ? 'idle'
            : evidence.identityMismatches === 0
              ? 'success'
              : 'error',
      }),
    ),
    evidence.evaluatedRequirements === 0
      ? h('div', { className: 'flb-rel-empty' }, t('reliability.evidence.noSample'))
      : h(
          'table',
          { className: 'flb-rel-table flb-test-evidence-table' },
          h(
            'tbody',
            null,
            rows.map(([key, value]) =>
              h(
                'tr',
                { key },
                h('th', { scope: 'row' }, t(`reliability.evidence.${key}`)),
                h('td', null, String(value)),
              ),
            ),
          ),
        ),
    h('div', { className: 'flb-rel-footnote' }, t('reliability.evidence.footnote')),
  )
}

function mathText(covered: number, total: number): string {
  return `${String(covered)}/${String(total)}`
}

function efficiencySection(
  t: Translator,
  efficiency: ReliabilityContract.VerificationEfficiencyMetrics,
) {
  const percent = (value: number | null): string => (value === null ? '—' : `${String(value)}%`)
  const rows: readonly (readonly [string, number | string])[] = [
    ['attemptsWithCommandStats', efficiency.attemptsWithCommandStats],
    ['commandRecords', efficiency.commandRecords],
    ['commandsExecuted', efficiency.commandsExecuted],
    ['commandsReused', efficiency.commandsReused],
    ['executedDurationMs', reliabilityDuration(efficiency.executedDurationMs)],
    ['reusedOriginalDurationMs', reliabilityDuration(efficiency.reusedOriginalDurationMs)],
    ['wallClockSamples', efficiency.wallClockSamples],
    ['wallClockP95Ms', reliabilityDuration(efficiency.wallClockP95Ms)],
  ]
  return h(
    'section',
    { className: 'flb-rel-block flb-test-efficiency' },
    h('div', { className: 'flb-rel-block-title' }, t('reliability.efficiency.title')),
    h(
      'div',
      { className: 'flb-rel-kpis' },
      h(ReliabilityKpi, {
        label: t('reliability.efficiency.commandReuseRate'),
        value: percent(efficiency.commandReuseRate),
        note: `${String(efficiency.commandsReused)}/${String(efficiency.commandRecords)}`,
        tone: efficiency.commandReuseRate === null ? 'idle' : 'brand',
      }),
      h(ReliabilityKpi, {
        label: t('reliability.efficiency.executedCommandTime'),
        value: reliabilityDuration(efficiency.executedDurationMs),
        note: t('reliability.sample', { count: efficiency.attemptsWithCommandStats }),
        tone: 'brand',
      }),
      h(ReliabilityKpi, {
        label: t('reliability.efficiency.wallClockP50'),
        value: reliabilityDuration(efficiency.wallClockP50Ms),
        note: t('reliability.sample', { count: efficiency.wallClockSamples }),
        tone: 'brand',
      }),
      h(ReliabilityKpi, {
        label: t('reliability.efficiency.reuseViolations'),
        value: String(efficiency.reuseViolations),
        note: t('reliability.sample', { count: efficiency.commandsReused }),
        tone: efficiency.reuseViolations === 0 ? 'success' : 'error',
      }),
    ),
    h(
      'table',
      { className: 'flb-rel-table flb-test-efficiency-table' },
      h(
        'tbody',
        null,
        rows.map(([key, value]) =>
          h(
            'tr',
            { key },
            h('th', { scope: 'row' }, t(`reliability.efficiency.${key}`)),
            h('td', null, String(value)),
          ),
        ),
      ),
    ),
    h('div', { className: 'flb-rel-footnote' }, t('reliability.efficiency.footnote')),
  )
}

export function TestMetricsPanel(props: {
  readonly t: Translator
  readonly metrics: ReliabilityContract.TestMetricsView
}) {
  const t = props.t
  const view = props.metrics
  const value: AttemptMetrics = view.verification
  return h(
    'section',
    { className: 'flb-rel-section flb-test-metrics' },
    h(
      'div',
      { className: 'flb-rel-section-head' },
      h('span', { className: 'flb-rel-section-title' }, t('reliability.tests.title')),
      h(
        'span',
        { className: 'flb-rel-section-meta' },
        t('reliability.tests.window', { key: view.window.key }),
      ),
    ),
    value.attempts === 0
      ? h('div', { className: 'flb-rel-empty' }, t('reliability.tests.noSamples'))
      : null,
    h(
      'div',
      { className: 'flb-rel-kpis' },
      h(ReliabilityKpi, {
        label: t('reliability.tests.attemptPass'),
        value: ratePercent({ rate: value.passRate }),
        note: `${t('reliability.tests.attempts')} ${String(value.attempts)}`,
        tone: value.passRate === null ? 'idle' : value.passRate >= 90 ? 'success' : 'brand',
      }),
      h(ReliabilityKpi, {
        label: t('reliability.tests.firstAttempt'),
        value: ratePercent(value.firstAttempt),
        note: t('reliability.sample', { count: value.firstAttempt.total }),
        tone: rateTone(value.firstAttempt),
      }),
      h(ReliabilityKpi, {
        label: t('reliability.tests.firstCandidate'),
        value: ratePercent(value.firstCandidateSuccess),
        note: t('reliability.sample', { count: value.firstCandidateSuccess.total }),
        tone: rateTone(value.firstCandidateSuccess),
      }),
      h(ReliabilityKpi, {
        label: t('reliability.tests.repairSuccess'),
        value: ratePercent(value.repairSuccess),
        note: t('reliability.sample', { count: value.repairSuccess.total }),
        tone: rateTone(value.repairSuccess),
      }),
    ),
    h(
      'table',
      { className: 'flb-rel-table flb-test-metrics-table' },
      h(
        'tbody',
        null,
        [
          ['attempts', value.attempts],
          ['passed', value.passed],
          ['blocked', value.blocked],
          ['requirements', value.requirements],
          ['attemptsPerRequirement', value.attemptsPerRequirement ?? '—'],
          ['distinctCandidates', value.distinctCandidates],
          ['repeatedAttempts', value.repeatedAttempts],
        ].map(([key, text]) =>
          h(
            'tr',
            { key: String(key) },
            h('th', { scope: 'row' }, t(`reliability.tests.${String(key)}`)),
            h('td', null, String(text)),
          ),
        ),
      ),
    ),
    value.failureKinds.length > 0
      ? h(
          'div',
          { className: 'flb-rel-block' },
          h('div', { className: 'flb-rel-block-title' }, t('reliability.tests.failureKinds')),
          h(
            'div',
            { className: 'flb-rel-budgets' },
            value.failureKinds.map((kind) =>
              h(
                Chip,
                { key: kind.kind, tone: 'warn' },
                `${t(`reliability.tests.kind.${kind.kind}`)} · ${String(kind.count)}`,
              ),
            ),
          ),
        )
      : null,
    evidenceSection(t, view.evidence),
    efficiencySection(t, view.efficiency),
    h('div', { className: 'flb-rel-footnote' }, t('reliability.tests.footnote')),
  )
}
