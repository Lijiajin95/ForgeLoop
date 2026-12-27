import { h } from './runtime'
import { Chip } from './shared'
import { GATE_TONES, ReliabilityKpi, reliabilityDuration } from './part-apply-01'

type SnapshotView = ReliabilityContract.ReliabilitySnapshotView
type CoverageView = ReliabilityContract.ReliabilityCoverage
type MutationView = ReliabilityContract.ReliabilityMutation

export const coverageMetrics = ['lines', 'statements', 'functions', 'branches'] as const

export type MetricRow = readonly [key: string, value: string | number, label?: string]

export function metricTable(
  t: Translator,
  group: string,
  rows: readonly MetricRow[],
  table = `${group}-table`,
) {
  return h(
    'table',
    { className: `flb-rel-table flb-test-${table}` },
    h(
      'tbody',
      null,
      rows.map(([key, value, label]) =>
        h(
          'tr',
          { key },
          h('th', { scope: 'row' }, label ?? t(`reliability.${group}.${key}`)),
          h('td', null, String(value)),
        ),
      ),
    ),
  )
}

export function rateText(value: number | null): string {
  return value === null ? '—' : `${String(value)}%`
}

export function rateKpi(
  label: string,
  rate: number | null,
  note: string | null,
  tone = rate === null ? 'idle' : 'brand',
) {
  return h(ReliabilityKpi, { label, value: rateText(rate), note, tone })
}

function percentOrNull(numerator: number | null, denominator: number | null): number | null {
  if (numerator === null || denominator === null || denominator <= 0) return null
  return Math.round((numerator / denominator) * 1000) / 10
}

function valueText(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : String(value)
}

export function gateSummary(t: Translator, gates: readonly ReliabilityContract.ReliabilityGate[]) {
  const counts = { pass: 0, fail: 0, skipped: 0, notRun: 0 }
  for (const { status } of gates) {
    if (status === 'pass' || status === 'fail' || status === 'skipped') counts[status] += 1
    else counts.notRun += 1
  }
  const denominator = counts.pass + counts.fail
  return {
    pass: counts.pass,
    fail: counts.fail,
    ratio: denominator === 0 ? null : `${counts.pass}/${denominator}`,
    text: t('reliability.gates.summary', counts),
  }
}

function summaryRisks(t: Translator, snapshot: SnapshotView): string[] {
  const risks: string[] = []
  if (snapshot.availability !== 'fresh') {
    risks.push(t(`reliability.snapshot.${snapshot.availability}`))
  }
  for (const gate of snapshot.gates) {
    if (gate.status === 'fail')
      risks.push(`${gate.label || gate.id} · ${t('reliability.status.fail')}`)
  }
  const perFile = snapshot.coverage?.perFile
  if (perFile !== undefined && perFile.total > perFile.passed) {
    risks.push(t('reliability.sections.perFileRisk', { count: perFile.total - perFile.passed }))
  }
  if (snapshot.dirty) risks.push(t('reliability.snapshot.dirty'))
  return risks
}

function testPassCard(t: Translator, tests: SnapshotView['tests']) {
  const passed = tests?.passed ?? null
  const failed = tests?.failed ?? null
  const samples = passed === null || failed === null ? null : passed + failed
  return rateKpi(
    t('reliability.sections.testPassRate'),
    percentOrNull(passed, samples),
    samples === null
      ? t('reliability.value.notCollected')
      : t('reliability.sample', { count: samples }),
  )
}

function mutationScoreCard(t: Translator, mutation: MutationView | null) {
  const score = mutation?.score ?? null
  const threshold = mutation?.thresholds.break ?? null
  return rateKpi(
    t('reliability.sections.mutationScore'),
    score,
    mutation ? `break ${String(mutation.thresholds.break)}` : t('reliability.value.notCollected'),
    score === null || threshold === null ? 'idle' : score >= threshold ? 'success' : 'warn',
  )
}

export function snapshotSummarySection(props: {
  readonly t: Translator
  readonly snapshot: SnapshotView
}) {
  const { t, snapshot } = props
  const gates = gateSummary(t, snapshot.gates)
  const perFile = snapshot.coverage?.perFile
  const coverage = perFile ? percentOrNull(perFile.passed, perFile.total) : null
  const risks = summaryRisks(t, snapshot)
  return h(
    'section',
    { className: 'flb-rel-block flb-test-summary' },
    h('div', { className: 'flb-rel-block-title' }, t('reliability.sections.summary')),
    h(
      'div',
      { className: 'flb-rel-kpis' },
      h(ReliabilityKpi, {
        label: t('reliability.sections.gatesPassed'),
        value: gates.ratio ?? '—',
        note: gates.text,
        tone: gates.fail > 0 ? 'error' : gates.pass > 0 ? 'success' : 'idle',
      }),
      testPassCard(t, snapshot.tests),
      rateKpi(
        t('reliability.sections.perFileCoverage'),
        coverage,
        perFile ? `${perFile.passed}/${perFile.total}` : t('reliability.value.notCollected'),
        coverage === null ? 'idle' : coverage === 100 ? 'success' : 'error',
      ),
      mutationScoreCard(t, snapshot.mutation),
    ),
    risks.length > 0
      ? h(
          'div',
          { className: 'flb-rel-block' },
          h('div', { className: 'flb-rel-block-title' }, t('reliability.sections.risks')),
          h(
            'ul',
            null,
            risks.map((risk) => h('li', { key: risk }, risk)),
          ),
        )
      : h('p', { className: 'flb-rel-note' }, t('reliability.sections.noRisks')),
  )
}

export function snapshotExecutionSection(props: {
  readonly t: Translator
  readonly snapshot: SnapshotView
}) {
  const t = props.t
  const tests = props.snapshot.tests
  return h(
    'section',
    { className: 'flb-rel-block flb-test-execution' },
    h('div', { className: 'flb-rel-block-title' }, t('reliability.sections.execution')),
    tests
      ? metricTable(
          t,
          'sections',
          [
            ['files', valueText(tests.files)],
            ['total', valueText(tests.total)],
            ['passed', valueText(tests.passed)],
            ['failed', valueText(tests.failed)],
            ['skipped', valueText(tests.skipped)],
            ['duration', reliabilityDuration(tests.durationMs)],
          ],
          'execution-table',
        )
      : h('div', { className: 'flb-rel-empty' }, t('reliability.sections.executionNotCollected')),
  )
}

function coverageRows(t: Translator, coverage: CoverageView) {
  return coverageMetrics.map((key) =>
    h(
      'tr',
      { key },
      h('th', { scope: 'row' }, t(`reliability.coverage.${key}`)),
      h('td', null, rateText(coverage[key])),
      h('td', null, `≥${String(coverage.thresholds[key])}%`),
    ),
  )
}

export function snapshotCoverageSection(props: {
  readonly t: Translator
  readonly snapshot: SnapshotView
}) {
  const t = props.t
  const coverage = props.snapshot.coverage
  if (coverage === null) {
    return h(
      'section',
      { className: 'flb-rel-block flb-test-coverage' },
      h('div', { className: 'flb-rel-block-title' }, t('reliability.sections.coverage')),
      h('div', { className: 'flb-rel-empty' }, t('reliability.sections.coverageNotCollected')),
    )
  }
  const perFile = coverage.perFile
  return h(
    'section',
    { className: 'flb-rel-block flb-test-coverage' },
    h('div', { className: 'flb-rel-block-title' }, t('reliability.sections.coverage')),
    h(
      'table',
      { className: 'flb-rel-table flb-test-coverage-table' },
      h('tbody', null, coverageRows(t, coverage)),
    ),
    perFile === undefined
      ? h('p', { className: 'flb-rel-note' }, t('reliability.coverage.perFileMissing'))
      : h(
          'div',
          { className: 'flb-rel-note' },
          t('reliability.coverage.perFilePass', {
            passed: perFile.passed,
            total: perFile.total,
          }),
          perFile.failures.length > 0
            ? h(
                'ul',
                null,
                perFile.failures.flatMap((failure) =>
                  failure.gaps.map((gap) =>
                    h(
                      'li',
                      { key: `${failure.path}-${gap.metric}` },
                      `${failure.path} · ${t(`reliability.coverage.${gap.metric}`)} ${valueText(gap.actual)}% < ${String(gap.target)}%`,
                    ),
                  ),
                ),
              )
            : null,
        ),
  )
}

export function snapshotMutationSection(props: {
  readonly t: Translator
  readonly snapshot: SnapshotView
}) {
  const t = props.t
  const mutation: MutationView | null = props.snapshot.mutation
  return h(
    'section',
    { className: 'flb-rel-block flb-test-mutation' },
    h('div', { className: 'flb-rel-block-title' }, t('reliability.sections.mutation')),
    mutation === null
      ? h('div', { className: 'flb-rel-empty' }, t('reliability.sections.mutationNotCollected'))
      : h(
          'div',
          null,
          h(
            'div',
            { className: 'flb-rel-kpis' },
            mutationScoreCard(t, mutation),
            h(ReliabilityKpi, {
              label: t('reliability.sections.killed'),
              value: String(mutation.killed),
              tone: 'brand',
            }),
            h(ReliabilityKpi, {
              label: t('reliability.sections.survived'),
              value: String(mutation.survived),
              tone: mutation.survived > 0 ? 'warn' : 'success',
            }),
            h(ReliabilityKpi, {
              label: t('reliability.sections.timeout'),
              value: String(mutation.timeout),
              tone: 'brand',
            }),
          ),
          h(
            'p',
            { className: 'flb-rel-note' },
            `${t('reliability.sections.noCoverage')} ${String(mutation.noCoverage)} · ${t('reliability.sections.oracleGap')}：${t('reliability.value.notCollected')}`,
          ),
        ),
  )
}

function deliveryDurationText(seconds: number): string {
  const totalMinutes = Math.round(seconds / 60)
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  return hours > 0 ? `${String(hours)}h${String(minutes)}m` : `${String(minutes)}m`
}

function deliveryOutcomeTone(outcome: string): string {
  if (outcome === 'pass') return 'success'
  if (outcome === 'fail') return 'error'
  return 'warn'
}

export function snapshotDeliverySection(props: {
  readonly t: Translator
  readonly archive: ReliabilityContract.DeliveryArchive | null
}) {
  const t = props.t
  const archive = props.archive
  if (archive === null) {
    return h(
      'section',
      { className: 'flb-rel-block flb-test-delivery' },
      h('div', { className: 'flb-rel-block-title' }, t('reliability.sections.delivery')),
      h('div', { className: 'flb-rel-empty' }, t('reliability.sections.deliveryNotCollected')),
    )
  }
  const totals = archive.totals
  const firstPassCard = (label: string, passed: number) =>
    rateKpi(
      t(`reliability.sections.${label}`),
      percentOrNull(passed, totals.requirements),
      `${passed}/${totals.requirements}`,
    )
  const perRequirement = (count: number) =>
    totals.requirements === 0 ? '—' : (count / totals.requirements).toFixed(2)
  return h(
    'section',
    { className: 'flb-rel-block flb-test-delivery' },
    h('div', { className: 'flb-rel-block-title' }, t('reliability.sections.delivery')),
    h(
      'div',
      { className: 'flb-rel-kpis' },
      h(ReliabilityKpi, {
        label: t('reliability.sections.deliveryPassedRuns'),
        value: `${String(totals.passedRuns)}/${String(totals.runs)}`,
        note: `${t('reliability.sections.deliveryOutcome.fail')} ${String(totals.failedRuns)} · ${t('reliability.sections.deliveryOutcome.invalid')} ${String(totals.invalidRuns)}`,
        tone: totals.passedRuns > 0 ? 'success' : 'idle',
      }),
      h(ReliabilityKpi, {
        label: t('reliability.sections.deliveryRequirements'),
        value: String(totals.requirements),
        note: `${t('reliability.sections.deliveryCommitted')} ${String(totals.committed)} · ${t('reliability.sections.deliveryBlocked')} ${String(totals.blocked)}`,
        tone: 'brand',
      }),
      firstPassCard('deliveryFirstAttempt', totals.firstAttemptPass),
      firstPassCard('deliveryFirstCandidate', totals.firstCandidateSuccess),
    ),
    h(
      'table',
      { className: 'flb-rel-table flb-test-delivery-table' },
      h(
        'thead',
        null,
        h(
          'tr',
          null,
          h('th', null, t('reliability.sections.deliveryRun')),
          h('th', null, t('reliability.sections.deliveryMain')),
          h('th', null, t('reliability.sections.deliveryOutcome')),
          h('th', null, t('reliability.sections.deliveryRequirementsShort')),
          h('th', null, t('reliability.sections.deliveryCandidates')),
          h('th', null, t('reliability.sections.deliveryAttempts')),
          h('th', null, t('reliability.sections.deliveryFirstAttemptShort')),
          h('th', null, t('reliability.sections.deliveryFirstCandidateShort')),
          h('th', null, t('reliability.sections.deliveryUpgrade')),
          h('th', null, t('reliability.sections.deliveryDuration')),
        ),
      ),
      h(
        'tbody',
        null,
        archive.runs.map((run) =>
          h(
            'tr',
            { key: run.run },
            h('td', null, run.run),
            h('td', null, run.main),
            h(
              'td',
              null,
              h(
                Chip,
                { tone: deliveryOutcomeTone(run.outcome) },
                t(`reliability.sections.deliveryOutcome.${run.outcome}`),
              ),
            ),
            h('td', null, `${String(run.committed)}/${String(run.blocked)}`),
            h('td', null, `${String(run.candidates)}/${String(run.distinctCandidates)}`),
            h(
              'td',
              null,
              `${String(run.attempts)} (${String(run.passedAttempts)}/${String(run.blockedAttempts)})`,
            ),
            h('td', null, `${String(run.firstAttemptPass)}/${String(run.requirements)}`),
            h('td', null, `${String(run.firstCandidateSuccess)}/${String(run.requirements)}`),
            h('td', null, t(`reliability.sections.deliveryUpgrade.${run.selfUpgrade}`)),
            h('td', null, deliveryDurationText(run.durationSeconds)),
          ),
        ),
      ),
    ),
    h(
      'p',
      { className: 'flb-rel-note' },
      t('reliability.sections.deliveryDerived', {
        attemptsPerRequirement: perRequirement(totals.attempts),
        distinctPerRequirement: perRequirement(totals.distinctCandidates),
        repeated: totals.attempts - totals.distinctCandidates,
        complete: totals.selfUpgradeComplete,
        partial: totals.selfUpgradePartial,
      }),
    ),
    h(
      'p',
      { className: 'flb-rel-note' },
      t('reliability.sections.deliveryTotalDuration'),
      deliveryDurationText(totals.totalDurationSeconds),
    ),
    h(
      'details',
      null,
      h('summary', null, t('reliability.sections.deliveryNotes')),
      h(
        'ul',
        null,
        archive.runs.map((run) =>
          h('li', { key: run.run }, `${run.run} · ${run.note} · ${run.evidence}`),
        ),
      ),
      h('p', { className: 'flb-rel-footnote' }, archive.source),
    ),
    h('div', { className: 'flb-rel-footnote' }, t('reliability.sections.deliveryFootnote')),
  )
}

const GENERAL_TESTS = [
  { key: 'behavior', gates: ['tests'] },
  { key: 'coverage', gates: ['coverage'] },
  { key: 'mutation', gates: ['mutation'] },
]

const FORGELOOP_TESTS = [
  { key: 'properties', gates: ['properties'] },
  { key: 'stateMachine', gates: ['state-machine'] },
  { key: 'priorityScenarios', gates: ['scenarios'] },
  { key: 'taskInterruption', gates: [] },
  { key: 'candidateFault', gates: [] },
  { key: 'deploymentRecovery', gates: ['ci-deploy-recovery'] },
  { key: 'deploymentIdempotency', gates: ['ci-deploy-idempotency'] },
  { key: 'stability', gates: ['ci-stability', 'stability'] },
  { key: 'offlineHost', gates: ['ci-offline-host'] },
  { key: 'native', gates: ['ci-native'] },
  { key: 'regression', gates: ['regression'] },
  { key: 'candidatePackage', gates: ['ci-candidate-package'] },
  { key: 'selfDelivery', gates: [] },
]

export function TestScopeCatalog(props: {
  readonly t: Translator
  readonly project: string
  readonly gates: readonly ReliabilityContract.ReliabilityGate[]
}) {
  const { t, project, gates } = props
  const items =
    project.toLowerCase() === 'forgeloop'
      ? [...GENERAL_TESTS, ...FORGELOOP_TESTS]
      : GENERAL_TESTS.filter((item) => gates.some((gate) => item.gates.includes(gate.id)))
  if (items.length === 0) return null
  const title = t('reliability.testScope.title')
  return h(
    'section',
    { className: 'flb-rel-section', 'aria-label': title },
    h(
      'div',
      { className: 'flb-rel-section-head' },
      h('span', { className: 'flb-rel-section-title' }, title),
    ),
    h(
      'table',
      { className: 'flb-rel-table flb-rel-test-scopes' },
      h(
        'thead',
        null,
        h(
          'tr',
          null,
          h('th', { scope: 'col' }, t('reliability.testScope.item')),
          h('th', { scope: 'col' }, t('reliability.testScope.scope')),
          h('th', { scope: 'col' }, t('reliability.testScope.result')),
        ),
      ),
      h(
        'tbody',
        null,
        items.map((item) => {
          const gate = gates.find((entry) => item.gates.includes(entry.id))
          const key = 'reliability.testScope.' + item.key
          return h(
            'tr',
            { key: item.key },
            h('th', { scope: 'row' }, t(key + '.name')),
            h('td', null, t(key + '.scope')),
            h(
              'td',
              null,
              gate
                ? h(Chip, { tone: GATE_TONES[gate.status] }, t('reliability.status.' + gate.status))
                : h('span', { className: 'flb-muted' }, t('reliability.testScope.unreported')),
            ),
          )
        }),
      ),
    ),
  )
}

const UNCOVERED_KEYS = [
  'diffCoverage',
  'moduleCoverage',
  'moduleMutation',
  'oracleGap',
  'regressionCoverage',
  'escapeDefects',
  'faultReal',
  'deliveryArchive',
  'reproducibility',
  'crossEnv',
] as const

export function snapshotScopeSection(props: {
  readonly metrics: ReliabilityContract.TestMetricsView
  readonly t: Translator
  readonly snapshot: SnapshotView
}) {
  const t = props.t
  const snapshot = props.snapshot
  return h(
    'section',
    { className: 'flb-rel-block flb-test-scope' },
    h('div', { className: 'flb-rel-block-title' }, t('reliability.sections.scope')),
    h(
      'table',
      { className: 'flb-rel-table flb-test-scope-table' },
      h(
        'thead',
        null,
        h(
          'tr',
          null,
          h('th', null, t('reliability.gates.gate')),
          h('th', null, t('reliability.gates.status')),
          h('th', null, t('reliability.gates.measured')),
          h('th', null, t('reliability.gates.threshold')),
        ),
      ),
      h(
        'tbody',
        null,
        snapshot.gates.map((gate) =>
          h(
            'tr',
            { key: gate.id },
            h('td', null, gate.label || gate.id),
            h(
              'td',
              null,
              h(
                Chip,
                { tone: GATE_TONES[gate.status] ?? 'idle' },
                t(`reliability.status.${gate.status}`),
              ),
            ),
            h('td', null, valueText(gate.measured)),
            h('td', null, valueText(gate.threshold)),
          ),
        ),
      ),
    ),
    h('div', { className: 'flb-rel-block-title' }, t('reliability.sections.scopeUncovered')),
    h(
      'ul',
      null,
      UNCOVERED_KEYS.filter((key) => {
        if (key === 'deliveryArchive') return props.metrics.deliveryArchive === null
        if (key === 'faultReal')
          return !props.metrics.faultInjection.scenarios.some(
            (s) => s.level !== null && s.level !== 'simulated',
          )
        return true
      }).map((key) => h('li', { key }, t(`reliability.sections.uncovered.${key}`))),
    ),
    h('div', { className: 'flb-rel-footnote' }, t('reliability.sections.methodNote')),
  )
}
