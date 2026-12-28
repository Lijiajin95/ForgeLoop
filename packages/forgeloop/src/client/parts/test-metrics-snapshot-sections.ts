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

interface SummaryStats {
  readonly gatePassed: number
  readonly gateFailed: number
  readonly gateSkipped: number
  readonly gateNotRun: number
  readonly gateTotal: number
  readonly testRate: number | null
  readonly perFileRate: number | null
  readonly mutationScore: number | null
  readonly mutationBreak: number | null
  readonly mutationStatus: string | null
  readonly availability: SnapshotView['availability']
}

function summaryStats(snapshot: SnapshotView): SummaryStats {
  const gates = gateCounts(snapshot)
  const tests = snapshot.tests
  let testRate: number | null = null
  if (tests !== null && tests.passed !== null && tests.failed !== null) {
    testRate = percentOrNull(tests.passed, tests.passed + tests.failed)
  }
  const perFile = snapshot.coverage?.perFile
  const perFileRate = perFile === undefined ? null : percentOrNull(perFile.passed, perFile.total)
  return {
    gatePassed: gates.passed,
    gateFailed: gates.failed,
    gateSkipped: gates.skipped,
    gateNotRun: gates.notRun,
    gateTotal: gates.passed + gates.failed,
    testRate,
    perFileRate,
    mutationScore: snapshot.mutation?.score ?? null,
    mutationBreak: snapshot.mutation?.thresholds.break ?? null,
    mutationStatus: snapshot.mutation?.status ?? null,
    availability: snapshot.availability,
  }
}

function gateCounts(snapshot: SnapshotView): {
  readonly passed: number
  readonly failed: number
  readonly skipped: number
  readonly notRun: number
} {
  let passed = 0
  let failed = 0
  let skipped = 0
  let notRun = 0
  for (const gate of snapshot.gates) {
    if (gate.status === 'pass') passed += 1
    else if (gate.status === 'fail') failed += 1
    else if (gate.status === 'skipped') skipped += 1
    else notRun += 1
  }
  return { passed, failed, skipped, notRun }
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
  const guard = (tone: string): string =>
    tone === 'success' && stats.availability !== 'fresh' ? 'warn' : tone
  const gate = guard(stats.gateFailed > 0 ? 'error' : stats.gateTotal > 0 ? 'success' : 'idle')
  const coverage = guard(
    stats.perFileRate === null ? 'idle' : stats.perFileRate === 100 ? 'success' : 'error',
  )
  const mutationFailed = stats.mutationStatus !== null && stats.mutationStatus !== 'PASS'
  const mutation = guard(
    mutationFailed
      ? 'error'
      : stats.mutationScore === null || stats.mutationBreak === null
        ? 'idle'
        : stats.mutationScore >= stats.mutationBreak
          ? 'success'
          : 'warn',
  )
  return { gate, coverage, mutation }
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
  return h(
    'section',
    { className: 'flb-rel-block flb-test-summary' },
    h('div', { className: 'flb-rel-block-title' }, t('reliability.sections.summary')),
    h(
      'div',
      { className: 'flb-rel-kpis' },
      h(ReliabilityKpi, {
        label: t('reliability.sections.gatesPassed'),
        value:
          stats.gateTotal === 0 ? '—' : `${String(stats.gatePassed)}/${String(stats.gateTotal)}`,
        note: t('reliability.gates.summary', {
          pass: stats.gatePassed,
          fail: stats.gateFailed,
          skipped: stats.gateSkipped,
          notRun: stats.gateNotRun,
        }),
        tone: tones.gate,
      }),
      h(ReliabilityKpi, {
        label: t('reliability.sections.testPassRate'),
        value: rateText(stats.testRate),
        note: snapshot.tests
          ? t('reliability.sample', { count: snapshot.tests.total ?? 0 })
          : t('reliability.value.notCollected'),
        tone: stats.testRate === null ? 'idle' : 'brand',
      }),
      h(ReliabilityKpi, {
        label: t('reliability.sections.perFileCoverage'),
        value: rateText(stats.perFileRate),
        note: snapshot.coverage?.perFile
          ? `${String(snapshot.coverage.perFile.passed)}/${String(snapshot.coverage.perFile.total)}`
          : t('reliability.value.notCollected'),
        tone: tones.coverage,
      }),
      h(ReliabilityKpi, {
        label: t('reliability.sections.mutationScore'),
        value: rateText(stats.mutationScore),
        note: snapshot.mutation
          ? `break ${String(snapshot.mutation.thresholds.break)}`
          : t('reliability.value.notCollected'),
        tone: tones.mutation,
      }),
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

function testsTable(t: Translator, tests: TestsView) {
  const rows: readonly (readonly [string, string])[] = [
    ['files', valueText(tests.files)],
    ['total', valueText(tests.total)],
    ['passed', valueText(tests.passed)],
    ['failed', valueText(tests.failed)],
    ['skipped', valueText(tests.skipped)],
    [
      'skippedReasons',
      (tests.skipped ?? 0) > 0 ? t('reliability.sections.skippedReasonsNotCollected') : '—',
    ],
    ['duration', reliabilityDuration(tests.durationMs)],
  ]
  return h(
    'table',
    { className: 'flb-rel-table flb-test-execution-table' },
    h(
      'tbody',
      null,
      rows.map(([key, value]) =>
        h(
          'tr',
          { key },
          h('th', { scope: 'row' }, t(`reliability.sections.${key}`)),
          h('td', null, value),
        ),
      ),
    ),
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
      ? testsTable(t, tests)
      : h('div', { className: 'flb-rel-empty' }, t('reliability.sections.executionNotCollected')),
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
    h(
      'tr',
      { key },
      h('th', { scope: 'row' }, t(`reliability.coverage.${key}`)),
      h('td', null, rateText(value)),
      h('td', null, `≥${String(threshold)}%`),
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

function mutationScopeText(t: Translator, scope: string | undefined): string {
  if (scope === 'controlled') return t('reliability.sections.mutationScope.controlled')
  if (scope === 'full') return t('reliability.sections.mutationScope.full')
  return scope ?? t('reliability.sections.mutationScope.unknown')
}

function mutationScoreTone(mutation: MutationView, stale: boolean): string {
  if (mutation.status !== undefined && mutation.status !== 'PASS') return 'error'
  if (mutation.score === null) return 'idle'
  if (stale) return 'warn'
  return mutation.score >= mutation.thresholds.break ? 'success' : 'warn'
}

function mutationBudgetText(t: Translator, mutation: MutationView): string {
  return mutation.timeoutMinutes === undefined
    ? t('reliability.value.notCollected')
    : `${String(mutation.timeoutMinutes)} min`
}

function mutationDetails(
  t: Translator,
  mutation: MutationView,
  critical: number,
): readonly (readonly [string, string])[] {
  return [
    ['mutationScope', mutationScopeText(t, mutation.scope)],
    ['mutationStatus', mutation.status ?? t('reliability.value.notCollected')],
    ['mutationBudget', mutationBudgetText(t, mutation)],
    ['mutationCritical', String(critical)],
  ]
}

function mutationReasonText(t: Translator, mutation: MutationView): string | null {
  const reason = mutation.reason
  if (reason === undefined || reason === '') return null
  return `${t('reliability.sections.mutationReason')}：${reason}`
}

export function snapshotMutationSection(props: {
  readonly t: Translator
  readonly snapshot: SnapshotView
}) {
  const t = props.t
  const mutation: MutationView | null = props.snapshot.mutation
  if (mutation === null) {
    return h(
      'section',
      { className: 'flb-rel-block flb-test-mutation' },
      h('div', { className: 'flb-rel-block-title' }, t('reliability.sections.mutation')),
      h('div', { className: 'flb-rel-empty' }, t('reliability.sections.mutationNotCollected')),
    )
  }
  const stale = props.snapshot.availability !== 'fresh'
  const classify = mutation.liveSurvivors !== undefined || mutation.exemptedSurvivors !== undefined
  const effectiveSurvivors = mutation.liveSurvivors ?? mutation.survived
  const exempted = mutation.exemptedSurvivors ?? 0
  const critical = mutation.criticalSurvivors ?? 0
  const scoreTone = mutationScoreTone(mutation, stale)
  const survivorTone = effectiveSurvivors > 0 || stale ? 'warn' : 'success'
  const details = mutationDetails(t, mutation, critical)
  const reason = mutationReasonText(t, mutation)
  return h(
    'section',
    { className: 'flb-rel-block flb-test-mutation' },
    h('div', { className: 'flb-rel-block-title' }, t('reliability.sections.mutation')),
    h(
      'div',
      null,
      h(
        'div',
        { className: 'flb-rel-kpis' },
        h(ReliabilityKpi, {
          label: t('reliability.sections.mutationScore'),
          value: rateText(mutation.score),
          note: `break ${String(mutation.thresholds.break)}`,
          tone: scoreTone,
        }),
        h(ReliabilityKpi, {
          label: t('reliability.sections.killed'),
          value: String(mutation.killed),
          tone: 'brand',
        }),
        h(ReliabilityKpi, {
          label: classify
            ? t('reliability.sections.effectiveSurvived')
            : t('reliability.sections.survived'),
          value: String(effectiveSurvivors),
          note: classify
            ? t('reliability.sections.exemptedCount', { count: exempted })
            : t('reliability.sections.exemptedNotRecorded'),
          tone: survivorTone,
        }),
        h(ReliabilityKpi, {
          label: t('reliability.sections.mutantTimeout'),
          value: String(mutation.timeout),
          tone: 'brand',
        }),
      ),
      h(
        'table',
        { className: 'flb-rel-table flb-test-mutation-table' },
        h(
          'tbody',
          null,
          details.map(([key, value]) =>
            h(
              'tr',
              { key },
              h('th', { scope: 'row' }, t(`reliability.sections.${key}`)),
              h('td', null, value),
            ),
          ),
        ),
      ),
      reason === null ? null : h('p', { className: 'flb-rel-note' }, reason),
      h(
        'p',
        { className: 'flb-rel-note' },
        `${t('reliability.sections.noCoverage')} ${String(mutation.noCoverage)} · ${t('reliability.sections.oracleGap')}：${t('reliability.value.notCollected')}`,
      ),
      h('div', { className: 'flb-rel-footnote' }, t('reliability.sections.mutationTimeoutNote')),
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
  const firstAttemptRate =
    totals.requirements === 0
      ? null
      : Math.round((totals.firstAttemptPass / totals.requirements) * 1000) / 10
  const firstCandidateRate =
    totals.requirements === 0
      ? null
      : Math.round((totals.firstCandidateSuccess / totals.requirements) * 1000) / 10
  const attemptsPerRequirement =
    totals.requirements === 0 ? '—' : (totals.attempts / totals.requirements).toFixed(2)
  const distinctPerRequirement =
    totals.requirements === 0 ? '—' : (totals.distinctCandidates / totals.requirements).toFixed(2)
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
      h(ReliabilityKpi, {
        label: t('reliability.sections.deliveryFirstAttempt'),
        value: rateText(firstAttemptRate),
        note: `${String(totals.firstAttemptPass)}/${String(totals.requirements)}`,
        tone: firstAttemptRate === null ? 'idle' : 'brand',
      }),
      h(ReliabilityKpi, {
        label: t('reliability.sections.deliveryFirstCandidate'),
        value: rateText(firstCandidateRate),
        note: `${String(totals.firstCandidateSuccess)}/${String(totals.requirements)}`,
        tone: firstCandidateRate === null ? 'idle' : 'brand',
      }),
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
        attemptsPerRequirement,
        distinctPerRequirement,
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
  { key: 'realHost', gates: [] },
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
