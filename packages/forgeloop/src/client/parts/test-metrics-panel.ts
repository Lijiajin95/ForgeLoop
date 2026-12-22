import { h } from './runtime'
import { Chip } from './shared'
import { ReliabilityKpi } from './part-apply-01'

type AttemptMetrics = ReliabilityContract.VerificationAttemptMetrics

function ratePercent(rate: { readonly rate: number | null }): string {
  return rate.rate === null ? '—' : `${String(rate.rate)}%`
}

function rateTone(rate: { readonly rate: number | null }): string {
  return rate.rate === null ? 'idle' : 'brand'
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
    h('div', { className: 'flb-rel-footnote' }, t('reliability.tests.footnote')),
  )
}
