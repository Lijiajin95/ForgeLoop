import { h } from './runtime'
import { Chip } from './shared'
import { GATE_TONES, ReliabilityKpi, reliabilityDuration } from './part-apply-01'

type SnapshotView = ReliabilityContract.ReliabilitySnapshotView
type TestsView = ReliabilityContract.ReliabilityTests
type CoverageView = ReliabilityContract.ReliabilityCoverage
type MutationView = ReliabilityContract.ReliabilityMutation

function rateText(value: number | null): string {
  return value === null ? '—' : `${String(value)}%`
}

function percentOrNull(numerator: number | null, denominator: number | null): number | null {
  if (numerator === null || denominator === null || denominator <= 0) return null
  return Math.round((numerator / denominator) * 1000) / 10
}

function valueText(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : String(value)
}

function emptyText(t: Translator, key: string) {
  return h('div', { className: 'flb-rel-empty' }, t(key))
}

function blockSection(className: string, title: string, ...children: React.ReactNode[]) {
  return h(
    'section',
    { className },
    h('div', { className: 'flb-rel-block-title' }, title),
    ...children,
  )
}

function dataTable(className: string, rows: React.ReactNode, head?: React.ReactNode) {
  return h('table', { className }, ...(head === undefined ? [] : [head]), h('tbody', null, rows))
}

function tableHead(...cells: React.ReactNode[]) {
  return h('thead', null, h('tr', null, ...cells))
}

function kpi(label: React.ReactNode, value: React.ReactNode, tone: string, note?: React.ReactNode) {
  return h(
    ReliabilityKpi,
    note === undefined ? { label, value, tone } : { label, value, note, tone },
  )
}

function kpiRow(...children: React.ReactNode[]) {
  return h('div', { className: 'flb-rel-kpis' }, ...children)
}

function row(key: string, ...cells: React.ReactNode[]) {
  return h('tr', { key }, ...cells)
}

function cell(content: React.ReactNode) {
  return h('td', null, content)
}

function note(...children: React.ReactNode[]) {
  return h('p', { className: 'flb-rel-note' }, ...children)
}

function mutationTone(score: number | null, breakValue: number | null): string {
  if (score === null || breakValue === null) return 'idle'
  return score >= breakValue ? 'success' : 'warn'
}

function perRequirementText(value: number, requirements: number): string {
  return requirements === 0 ? '—' : (value / requirements).toFixed(2)
}

function statusChip(t: Translator, status: ReliabilityContract.ReliabilityGate['status']) {
  return h(Chip, { tone: GATE_TONES[status] ?? 'idle' }, t(`reliability.status.${status}`))
}

function mutationScoreKpi(t: Translator, mutation: MutationView | null) {
  const score = mutation?.score ?? null
  return kpi(
    t('reliability.sections.mutationScore'),
    rateText(score),
    mutationTone(score, mutation?.thresholds.break ?? null),
    mutation ? `break ${String(mutation.thresholds.break)}` : t('reliability.value.notCollected'),
  )
}

interface SummaryStats {
  readonly gatePassed: number
  readonly gateFailed: number
  readonly gateSkipped: number
  readonly gateNotRun: number
  readonly gateTotal: number
  readonly testSamples: number | null
  readonly testRate: number | null
  readonly perFileRate: number | null
}

function summaryStats(snapshot: SnapshotView): SummaryStats {
  const gates = { pass: 0, fail: 0, skipped: 0, not_run: 0 }
  for (const gate of snapshot.gates) gates[gate.status] += 1
  const tests = snapshot.tests
  let testSamples: number | null = null
  let testRate: number | null = null
  if (tests !== null && tests.passed !== null && tests.failed !== null) {
    testSamples = tests.passed + tests.failed
    testRate = percentOrNull(tests.passed, testSamples)
  }
  const perFile = snapshot.coverage?.perFile
  const perFileRate = perFile === undefined ? null : percentOrNull(perFile.passed, perFile.total)
  return {
    gatePassed: gates.pass,
    gateFailed: gates.fail,
    gateSkipped: gates.skipped,
    gateNotRun: gates.not_run,
    gateTotal: gates.pass + gates.fail,
    testSamples,
    testRate,
    perFileRate,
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

function summaryTones(stats: SummaryStats) {
  const gate = stats.gateFailed > 0 ? 'error' : stats.gateTotal > 0 ? 'success' : 'idle'
  const coverage =
    stats.perFileRate === null ? 'idle' : stats.perFileRate === 100 ? 'success' : 'error'
  return { gate, coverage }
}

export function snapshotSummarySection(props: {
  readonly t: Translator
  readonly snapshot: SnapshotView
}) {
  const t = props.t
  const snapshot = props.snapshot
  const stats = summaryStats(snapshot)
  const risks = summaryRisks(t, snapshot)
  const tones = summaryTones(stats)
  return blockSection(
    'flb-rel-block flb-test-summary',
    t('reliability.sections.summary'),
    kpiRow(
      kpi(
        t('reliability.sections.gatesPassed'),
        stats.gateTotal === 0 ? '—' : `${String(stats.gatePassed)}/${String(stats.gateTotal)}`,
        tones.gate,
        t('reliability.gates.summary', {
          pass: stats.gatePassed,
          fail: stats.gateFailed,
          skipped: stats.gateSkipped,
          notRun: stats.gateNotRun,
        }),
      ),
      kpi(
        t('reliability.sections.testPassRate'),
        rateText(stats.testRate),
        stats.testRate === null ? 'idle' : 'brand',
        stats.testSamples === null
          ? t('reliability.value.notCollected')
          : t('reliability.sample', { count: stats.testSamples }),
      ),
      kpi(
        t('reliability.sections.perFileCoverage'),
        rateText(stats.perFileRate),
        tones.coverage,
        snapshot.coverage?.perFile
          ? `${String(snapshot.coverage.perFile.passed)}/${String(snapshot.coverage.perFile.total)}`
          : t('reliability.value.notCollected'),
      ),
      mutationScoreKpi(t, snapshot.mutation),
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
      : note(t('reliability.sections.noRisks')),
  )
}

function testsTable(t: Translator, tests: TestsView) {
  const rows: readonly (readonly [string, string])[] = [
    ['files', valueText(tests.files)],
    ['total', valueText(tests.total)],
    ['passed', valueText(tests.passed)],
    ['failed', valueText(tests.failed)],
    ['skipped', valueText(tests.skipped)],
    ['duration', reliabilityDuration(tests.durationMs)],
  ]
  return dataTable(
    'flb-rel-table flb-test-execution-table',
    rows.map(([key, value]) =>
      row(key, h('th', { scope: 'row' }, t(`reliability.sections.${key}`)), cell(value)),
    ),
  )
}

export function snapshotExecutionSection(props: {
  readonly t: Translator
  readonly snapshot: SnapshotView
}) {
  const t = props.t
  const tests = props.snapshot.tests
  return blockSection(
    'flb-rel-block flb-test-execution',
    t('reliability.sections.execution'),
    tests ? testsTable(t, tests) : emptyText(t, 'reliability.sections.executionNotCollected'),
  )
}

function coverageRows(t: Translator, coverage: CoverageView) {
  const rows: readonly (readonly [string, number | null, number])[] = [
    ['lines', coverage.lines, coverage.thresholds.lines],
    ['statements', coverage.statements, coverage.thresholds.statements],
    ['functions', coverage.functions, coverage.thresholds.functions],
    ['branches', coverage.branches, coverage.thresholds.branches],
  ]
  return rows.map(([key, value, threshold]) =>
    row(
      key,
      h('th', { scope: 'row' }, t(`reliability.coverage.${key}`)),
      cell(rateText(value)),
      cell(`≥${String(threshold)}%`),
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
    return blockSection(
      'flb-rel-block flb-test-coverage',
      t('reliability.sections.coverage'),
      emptyText(t, 'reliability.sections.coverageNotCollected'),
    )
  }
  const perFile = coverage.perFile
  return blockSection(
    'flb-rel-block flb-test-coverage',
    t('reliability.sections.coverage'),
    dataTable('flb-rel-table flb-test-coverage-table', coverageRows(t, coverage)),
    perFile === undefined
      ? note(t('reliability.coverage.perFileMissing'))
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
                  failure.gaps.length === 0
                    ? [
                        h(
                          'li',
                          { key: failure.path },
                          failure.path + ' · ' + t('reliability.coverage.perFileLegacyGap'),
                        ),
                      ]
                    : failure.gaps.map((gap) =>
                        h(
                          'li',
                          { key: `${failure.path}-${gap.metric}` },
                          `${failure.path} · ${t(`reliability.coverage.${gap.metric}`)} ${gap.actual === null ? '—' : String(gap.actual) + '%'} < ${String(gap.target)}%`,
                        ),
                      ),
                ),
              )
            : perFile.passed < perFile.total
              ? note(t('reliability.coverage.perFileLegacy'))
              : null,
          perFile.omittedFailures > 0
            ? note(t('reliability.coverage.perFileOmitted', { count: perFile.omittedFailures }))
            : null,
        ),
  )
}

export function snapshotMutationSection(props: {
  readonly t: Translator
  readonly snapshot: SnapshotView
}) {
  const t = props.t
  const mutation = props.snapshot.mutation
  if (mutation === null) {
    return blockSection(
      'flb-rel-block flb-test-mutation',
      t('reliability.sections.mutation'),
      emptyText(t, 'reliability.sections.mutationNotCollected'),
    )
  }
  return blockSection(
    'flb-rel-block flb-test-mutation',
    t('reliability.sections.mutation'),
    h(
      'div',
      null,
      kpiRow(
        mutationScoreKpi(t, mutation),
        kpi(t('reliability.sections.killed'), String(mutation.killed), 'brand'),
        kpi(
          t('reliability.sections.survived'),
          String(mutation.survived),
          mutation.survived > 0 ? 'warn' : 'success',
        ),
        kpi(t('reliability.sections.timeout'), String(mutation.timeout), 'brand'),
      ),
      note(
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
    return blockSection(
      'flb-rel-block flb-test-delivery',
      t('reliability.sections.delivery'),
      emptyText(t, 'reliability.sections.deliveryNotCollected'),
    )
  }
  const totals = archive.totals
  const firstAttemptRate = percentOrNull(totals.firstAttemptPass, totals.requirements)
  const firstCandidateRate = percentOrNull(totals.firstCandidateSuccess, totals.requirements)
  const attemptsPerRequirement = perRequirementText(totals.attempts, totals.requirements)
  const distinctPerRequirement = perRequirementText(totals.distinctCandidates, totals.requirements)
  return blockSection(
    'flb-rel-block flb-test-delivery',
    t('reliability.sections.delivery'),
    kpiRow(
      kpi(
        t('reliability.sections.deliveryPassedRuns'),
        `${String(totals.passedRuns)}/${String(totals.runs)}`,
        totals.passedRuns > 0 ? 'success' : 'idle',
        `${t('reliability.sections.deliveryOutcome.fail')} ${String(totals.failedRuns)} · ${t('reliability.sections.deliveryOutcome.invalid')} ${String(totals.invalidRuns)}`,
      ),
      kpi(
        t('reliability.sections.deliveryRequirements'),
        String(totals.requirements),
        'brand',
        `${t('reliability.sections.deliveryCommitted')} ${String(totals.committed)} · ${t('reliability.sections.deliveryBlocked')} ${String(totals.blocked)}`,
      ),
      kpi(
        t('reliability.sections.deliveryFirstAttempt'),
        rateText(firstAttemptRate),
        firstAttemptRate === null ? 'idle' : 'brand',
        `${String(totals.firstAttemptPass)}/${String(totals.requirements)}`,
      ),
      kpi(
        t('reliability.sections.deliveryFirstCandidate'),
        rateText(firstCandidateRate),
        firstCandidateRate === null ? 'idle' : 'brand',
        `${String(totals.firstCandidateSuccess)}/${String(totals.requirements)}`,
      ),
    ),
    dataTable(
      'flb-rel-table flb-test-delivery-table',
      archive.runs.map((run) =>
        row(
          run.run,
          cell(run.run),
          cell(run.main),
          cell(
            h(
              Chip,
              { tone: deliveryOutcomeTone(run.outcome) },
              t(`reliability.sections.deliveryOutcome.${run.outcome}`),
            ),
          ),
          cell(`${String(run.committed)}/${String(run.blocked)}`),
          cell(`${String(run.candidates)}/${String(run.distinctCandidates)}`),
          cell(
            `${String(run.attempts)} (${String(run.passedAttempts)}/${String(run.blockedAttempts)})`,
          ),
          cell(`${String(run.firstAttemptPass)}/${String(run.requirements)}`),
          cell(`${String(run.firstCandidateSuccess)}/${String(run.requirements)}`),
          cell(t(`reliability.sections.deliveryUpgrade.${run.selfUpgrade}`)),
          cell(deliveryDurationText(run.durationSeconds)),
        ),
      ),
      tableHead(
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
    note(
      t('reliability.sections.deliveryDerived', {
        attemptsPerRequirement,
        distinctPerRequirement,
        repeated: totals.attempts - totals.distinctCandidates,
        complete: totals.selfUpgradeComplete,
        partial: totals.selfUpgradePartial,
      }),
    ),
    note(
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
    dataTable(
      'flb-rel-table flb-rel-test-scopes',
      items.map((item) => {
        const gate = gates.find((entry) => item.gates.includes(entry.id))
        const key = 'reliability.testScope.' + item.key
        return row(
          item.key,
          h('th', { scope: 'row' }, t(key + '.name')),
          cell(t(key + '.scope')),
          cell(
            gate
              ? statusChip(t, gate.status)
              : h('span', { className: 'flb-muted' }, t('reliability.testScope.unreported')),
          ),
        )
      }),
      tableHead(
        ...['item', 'scope', 'result'].map((key) =>
          h('th', { scope: 'col' }, t(`reliability.testScope.${key}`)),
        ),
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
  return blockSection(
    'flb-rel-block flb-test-scope',
    t('reliability.sections.scope'),
    dataTable(
      'flb-rel-table flb-test-scope-table',
      snapshot.gates.map((gate) =>
        row(
          gate.id,
          cell(gate.label || gate.id),
          cell(statusChip(t, gate.status)),
          cell(valueText(gate.measured)),
          cell(valueText(gate.threshold)),
        ),
      ),
      tableHead(
        ...['gate', 'status', 'measured', 'threshold'].map((key) =>
          h('th', null, t(`reliability.gates.${key}`)),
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
