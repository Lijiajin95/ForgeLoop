import { h } from './runtime'

interface MetricMethod {
  readonly labelKey: string
  readonly purpose: 'gate' | 'warning' | 'trend' | 'diagnosis'
  readonly formula: string
  readonly source: string
}

const METRIC_METHODS: readonly MetricMethod[] = [
  {
    labelKey: 'reliability.sections.testPassRate',
    purpose: 'diagnosis',
    formula: 'passed / (passed + failed)',
    source: 'snapshot.tests',
  },
  {
    labelKey: 'reliability.sections.perFileCoverage',
    purpose: 'gate',
    formula: 'passed files / all source files',
    source: 'snapshot.coverage.perFile',
  },
  {
    labelKey: 'reliability.sections.mutationScore',
    purpose: 'gate',
    formula: 'mutation report score',
    source: 'snapshot.mutation',
  },
  {
    labelKey: 'reliability.tests.firstAttempt',
    purpose: 'trend',
    formula: 'firstAttemptPass / requirements',
    source: 'testMetrics.verification',
  },
  {
    labelKey: 'reliability.tests.firstCandidate',
    purpose: 'trend',
    formula: 'firstCandidateSuccess.pass / firstCandidateSuccess.total',
    source: 'testMetrics.verification',
  },
  {
    labelKey: 'reliability.trace.review',
    purpose: 'diagnosis',
    formula: 'blocked reviews / linked reviews of passed attempts',
    source: 'testMetrics.evidence.reviewBlockRate',
  },
  {
    labelKey: 'reliability.evidence.requiredScenario',
    purpose: 'diagnosis',
    formula: 'requiredScenariosPassed / requiredScenarios',
    source: 'testMetrics.evidence',
  },
  {
    labelKey: 'reliability.efficiency.commandReuseRate',
    purpose: 'diagnosis',
    formula: 'commandsReused / commandRecords',
    source: 'testMetrics.efficiency',
  },
  {
    labelKey: 'reliability.stability.flakyRate',
    purpose: 'warning',
    formula: 'flakyFiles / files',
    source: 'snapshot.stability',
  },
  {
    labelKey: 'reliability.fault.scenarioCoverage',
    purpose: 'diagnosis',
    formula: 'coveredScenarios / totalScenarios',
    source: 'testMetrics.faultInjection',
  },
  {
    labelKey: 'reliability.sections.deliveryPassedRuns',
    purpose: 'trend',
    formula: 'passedRuns / runs (outcome=pass)',
    source: 'testMetrics.deliveryArchive',
  },
]

const METHOD_LIMITS = ['limits1', 'limits2', 'limits3', 'limits4'] as const

export function testMethodSection(t: Translator) {
  return h(
    'section',
    { className: 'flb-rel-block flb-test-method' },
    h('div', { className: 'flb-rel-block-title' }, t('reliability.method.title')),
    h(
      'table',
      { className: 'flb-rel-table flb-test-method-table' },
      h(
        'thead',
        null,
        h(
          'tr',
          null,
          h('th', null, t('reliability.method.metric')),
          h('th', null, t('reliability.method.purpose')),
          h('th', null, t('reliability.method.formula')),
          h('th', null, t('reliability.method.source')),
        ),
      ),
      h(
        'tbody',
        null,
        METRIC_METHODS.map((method) =>
          h(
            'tr',
            { key: method.labelKey },
            h('td', null, t(method.labelKey)),
            h('td', null, t(`reliability.method.purpose.${method.purpose}`)),
            h('td', null, h('code', null, method.formula)),
            h('td', null, h('code', null, method.source)),
          ),
        ),
      ),
    ),
    h(
      'details',
      null,
      h('summary', null, t('reliability.method.limitsTitle')),
      h(
        'ul',
        null,
        METHOD_LIMITS.map((key) => h('li', { key }, t(`reliability.method.${key}`))),
      ),
    ),
  )
}
