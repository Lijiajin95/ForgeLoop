import { h } from './runtime'
import { Chip, formatMoment } from './shared'
import { ReliabilityKpi, reliabilityDuration } from './part-apply-01'
import {
  TestScopeCatalog,
  metricTable,
  rateKpi,
  rateText,
  snapshotCoverageSection,
  snapshotDeliverySection,
  snapshotExecutionSection,
  snapshotMutationSection,
  snapshotScopeSection,
  snapshotSummarySection,
} from './test-metrics-snapshot-sections'
import { testMethodSection } from './test-metrics-method-section'

type AttemptMetrics = ReliabilityContract.VerificationAttemptMetrics
type RunKind = 'main-push' | 'branch' | 'daily' | 'candidate' | 'unknown'

function runKindOf(
  provenance: ReliabilityContract.ReliabilitySnapshotProvenance,
  snapshotBranch: string,
): RunKind {
  const workflow = provenance.workflow.toLowerCase()
  const branch = provenance.branch ?? snapshotBranch
  if (provenance.event === 'schedule' || workflow.includes('daily')) return 'daily'
  if (workflow.includes('release candidate')) return 'candidate'
  if (provenance.event === 'push' && branch === 'main') return 'main-push'
  if (provenance.event !== '' && branch !== '') return 'branch'
  return 'unknown'
}

function attemptsSection(t: Translator, evidence: ReliabilityContract.VerificationEvidenceMetrics) {
  const rate = evidence.reviewBlockRate
  if (!rate) return null
  return h(
    'section',
    { className: 'flb-rel-block' },
    h(
      'div',
      { className: 'flb-rel-block-title' },
      t('reliability.trace.review'),
      ' ',
      rateText(rate.rate),
      ' · ',
      mathText(rate.pass, rate.total),
    ),
    h('p', { className: 'flb-rel-note' }, t('reliability.trace.note')),
    evidence.trace?.map((row) =>
      h(
        'details',
        { className: 'flb-rel-key', key: row.attemptId },
        h(
          'summary',
          null,
          formatMoment(row.at),
          ' · ',
          row.reqId,
          ' · ',
          t('reliability.trace.' + (row.valid ? row.verdict : 'invalid')),
        ),
        h('div', { className: 'flb-rel-meta' }, t('reliability.trace.attempt'), ' ', row.attemptId),
        h(
          'div',
          { className: 'flb-rel-meta' },
          t('reliability.trace.candidate'),
          ' ',
          row.candidate,
        ),
        h(
          'div',
          { className: 'flb-rel-meta' },
          t('reliability.trace.report'),
          ' ',
          row.reportSha256 || '—',
        ),
        h(
          'div',
          null,
          t('reliability.evidence.requiredScenario'),
          ' ',
          row.passed ?? '—',
          '/',
          row.required ?? '—',
          ' · ',
          t('reliability.trace.result'),
          ' ',
          row.review !== null ? t('reliability.trace.' + row.review) : '—',
        ),
        row.failureKind
          ? h('div', null, t('reliability.tests.failureKinds'), ' ', row.failureKind)
          : null,
      ),
    ),
  )
}

function evidenceSection(t: Translator, evidence: ReliabilityContract.VerificationEvidenceMetrics) {
  const rows: readonly (readonly [string, number | string])[] = [
    ['evaluatedRequirements', evidence.evaluatedRequirements],
    ['validReports', evidence.validReports],
    ['invalidReports', evidence.invalidReports],
    ['invalidLatestReports', evidence.invalidLatestReports],
    ['identityIncomplete', evidence.identityIncomplete],
    ['missingReports', evidence.missingReports],
    ['reportHashMismatches', evidence.reportHashMismatches],
    ['legacyReports', evidence.legacyReports],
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
      rateKpi(
        t('reliability.evidence.requiredScenario'),
        evidence.requiredScenarioRate,
        mathText(evidence.requiredScenariosPassed, evidence.requiredScenarios),
      ),
      rateKpi(
        t('reliability.evidence.acceptance'),
        evidence.acceptanceCoverage,
        mathText(evidence.acceptanceCovered, evidence.acceptanceCriteria),
      ),
      rateKpi(
        t('reliability.evidence.negative'),
        evidence.negativeCoverage,
        mathText(evidence.negativeCovered, evidence.requiredScenarios),
      ),
      h(ReliabilityKpi, {
        label: t('reliability.evidence.identity'),
        value: String(evidence.identityMismatches),
        note: t('reliability.sample', { count: evidence.attemptsWithReport }),
        tone:
          evidence.invalidReports > 0
            ? 'error'
            : evidence.attemptsWithReport === 0
              ? 'idle'
              : evidence.identityMismatches === 0
                ? 'success'
                : 'error',
      }),
    ),
    evidence.evaluatedRequirements === 0 && evidence.invalidReports === 0
      ? h('div', { className: 'flb-rel-empty' }, t('reliability.evidence.noSample'))
      : metricTable(t, 'flb-test-evidence-table', 'evidence', rows),
    evidence.identityMismatchFields.length > 0
      ? h(
          'p',
          { className: 'flb-rel-note' },
          `${t('reliability.evidence.identityMismatchFields')}: ${evidence.identityMismatchFields.map((item) => `${item.field}×${String(item.count)}`).join(', ')}`,
        )
      : null,
    h('div', { className: 'flb-rel-footnote' }, t('reliability.evidence.footnote')),
  )
}

function mathText(covered: number, total: number): string {
  return `${String(covered)}/${String(total)}`
}

function versionValue(t: Translator, value: string | number | null | undefined): string {
  return value === null || value === undefined || value === ''
    ? t('reliability.value.notCollected')
    : String(value)
}

function versionRows(
  t: Translator,
  snapshot: ReliabilityContract.ReliabilitySnapshotView,
  measurement: ReliabilityContract.ReliabilityMeasurement,
): (readonly [string, string])[] {
  const provenance = snapshot.provenance
  const environment = snapshot.environment
  const show = (value: string | number | null | undefined): string => versionValue(t, value)
  const rows: (readonly [string, string])[] = [
    ['measurementSource', show(measurement.source)],
    ['measurementAsOf', show(measurement.asOf)],
    ['measurementCommit', show(measurement.commit)],
    ['measurementBranch', show(measurement.branch)],
    ['availability', show(snapshot.availability)],
    ['generatedAt', show(snapshot.generatedAt)],
    ['snapshotCommit', show(snapshot.commit)],
    ['snapshotBranch', show(snapshot.branch)],
    ['dirty', snapshot.dirty ? t('reliability.version.yes') : t('reliability.version.no')],
    ['behindCommits', show(snapshot.behindCommits)],
    ['ageSeconds', show(snapshot.ageSeconds)],
    ['path', show(snapshot.path)],
  ]
  if (provenance !== null) {
    const attempt = provenance.runAttempt
    rows.push(
      ['provenanceSource', show(provenance.source)],
      ['runId', show(provenance.runId)],
      ['workflow', show(provenance.workflow)],
      ['conclusion', show(provenance.conclusion)],
      ['event', show(provenance.event)],
      ['runUrl', show(provenance.runUrl)],
      ['runKind', t(`reliability.version.runKind.${runKindOf(provenance, snapshot.branch)}`)],
      ['runHead', show(provenance.head)],
      ['runAttempt', attempt === undefined ? t('reliability.value.notCollected') : String(attempt)],
      [
        'runRetries',
        attempt === undefined ? t('reliability.value.notCollected') : String(attempt - 1),
      ],
    )
  }
  if (environment !== null) {
    rows.push(
      ['nodeVersion', show(environment.nodeVersion)],
      ['platform', show(environment.platform)],
      ['pnpmVersion', show(environment.pnpmVersion)],
      ['dshVersion', show(environment.dshVersion)],
      ['lockfileSha256', show(environment.lockfileSha256)],
      ['baseImageDigest', show(environment.baseImageDigest)],
      ['baseImage', show(environment.baseImage)],
    )
  }
  return rows
}

function versionSection(props: {
  readonly t: Translator
  readonly snapshot: ReliabilityContract.ReliabilitySnapshotView
  readonly measurement: ReliabilityContract.ReliabilityMeasurement
}) {
  const t = props.t
  const snapshot = props.snapshot
  const rows = versionRows(t, snapshot, props.measurement)
  return h(
    'section',
    { className: 'flb-rel-block flb-test-version' },
    h('div', { className: 'flb-rel-block-title' }, t('reliability.version.title')),
    metricTable(t, 'flb-test-version-table', 'version', rows),
    snapshot.warnings.length > 0
      ? h('p', { className: 'flb-rel-note' }, snapshot.warnings.join('；'))
      : null,
    snapshot.provenance === null
      ? h('p', { className: 'flb-rel-note' }, t('reliability.version.provenanceMissing'))
      : null,
    h('div', { className: 'flb-rel-footnote' }, t('reliability.version.footnote')),
  )
}

function stabilitySection(
  t: Translator,
  stability: ReliabilityContract.ReliabilityStability | null,
) {
  if (stability === null) {
    return h(
      'section',
      { className: 'flb-rel-block flb-test-stability' },
      h('div', { className: 'flb-rel-block-title' }, t('reliability.stability.title')),
      h('div', { className: 'flb-rel-empty' }, t('reliability.stability.noData')),
    )
  }
  const rows: readonly (readonly [string, string])[] = [
    ['status', stability.status],
    ['generatedAt', stability.generatedAt],
    ['rounds', String(stability.rounds)],
    ['files', String(stability.files)],
    ['attempts', String(stability.attempts)],
    ['passed', String(stability.passed)],
    ['failed', String(stability.failed)],
    ['errors', String(stability.errors)],
    ['flakyFiles', String(stability.flakyFiles)],
    ['consistentFiles', String(stability.consistentFiles)],
    ['seed', stability.seed],
  ]
  return h(
    'section',
    { className: 'flb-rel-block flb-test-stability' },
    h('div', { className: 'flb-rel-block-title' }, t('reliability.stability.title')),
    h(
      'div',
      { className: 'flb-rel-kpis' },
      rateKpi(
        t('reliability.stability.flakyRate'),
        stability.flakyRate,
        mathText(stability.flakyFiles, stability.files),
      ),
      rateKpi(
        t('reliability.stability.repeatConsistency'),
        stability.repeatConsistency,
        mathText(stability.consistentFiles, stability.files),
      ),
      h(ReliabilityKpi, {
        label: t('reliability.stability.rounds'),
        value: String(stability.rounds),
        note: t('reliability.sample', { count: stability.attempts }),
        tone: 'brand',
      }),
    ),
    metricTable(t, 'flb-test-stability-table', 'stability', rows),
    h('div', { className: 'flb-rel-footnote' }, t('reliability.stability.footnote')),
  )
}

function efficiencySection(
  t: Translator,
  efficiency: ReliabilityContract.VerificationEfficiencyMetrics,
) {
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
      rateKpi(
        t('reliability.efficiency.commandReuseRate'),
        efficiency.commandReuseRate,
        mathText(efficiency.commandsReused, efficiency.commandRecords),
      ),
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
    metricTable(t, 'flb-test-efficiency-table', 'efficiency', rows),
    h('div', { className: 'flb-rel-footnote' }, t('reliability.efficiency.footnote')),
  )
}

function faultInjectionSection(t: Translator, fault: ReliabilityContract.FaultInjectionMetrics) {
  const collected = fault.records > 0
  const rows: readonly (readonly [string, string])[] = [
    ['classificationAccuracy', rateText(fault.classificationAccuracy)],
    ['autoRecovery', rateText(fault.autoRecoverySuccessRate)],
    ['consistencyAnomalies', String(fault.consistencyAnomalies)],
    ['recoveryP50Ms', reliabilityDuration(fault.recoveryP50Ms)],
    ['recoveryP95Ms', reliabilityDuration(fault.recoveryP95Ms)],
    ['recoverySamples', String(fault.recoverySamples)],
    ['failed', String(fault.failed)],
    ['alerts', String(fault.alerts)],
    ['humanInterventions', String(fault.humanInterventions)],
  ]
  return h(
    'section',
    { className: 'flb-rel-block flb-test-fault' },
    h('div', { className: 'flb-rel-block-title' }, t('reliability.fault.title')),
    collected ? null : h('div', { className: 'flb-rel-empty' }, t('reliability.fault.noRecords')),
    h(
      'div',
      { className: 'flb-rel-kpis' },
      h(ReliabilityKpi, {
        label: t('reliability.fault.scenarioCoverage'),
        value: collected ? rateText(fault.scenarioCoverageRate) : '—',
        note: mathText(fault.coveredScenarios, fault.totalScenarios),
        tone: collected ? 'brand' : 'idle',
      }),
      rateKpi(
        t('reliability.fault.detection'),
        fault.detectionRate,
        t('reliability.sample', { count: fault.records }),
      ),
      rateKpi(
        t('reliability.fault.recoveryCorrect'),
        fault.recoveryCorrectRate,
        t('reliability.sample', { count: fault.records }),
      ),
      h(ReliabilityKpi, {
        label: t('reliability.fault.duplicateSideEffects'),
        value: collected ? String(fault.duplicateSideEffects) : '—',
        note: t('reliability.sample', { count: fault.records }),
        tone: collected && fault.duplicateSideEffects === 0 ? 'success' : 'idle',
      }),
    ),
    h(
      'table',
      { className: 'flb-rel-table flb-test-fault-table' },
      h(
        'thead',
        null,
        h(
          'tr',
          null,
          h('th', null, t('reliability.fault.scenario')),
          h('th', null, t('reliability.fault.level')),
          h('th', null, t('reliability.fault.runs')),
          h('th', null, t('reliability.fault.lastAt')),
        ),
      ),
      h(
        'tbody',
        null,
        fault.scenarios.map((scenario) =>
          h(
            'tr',
            { key: scenario.id },
            h('td', null, t(`reliability.fault.scenario.${scenario.id}`)),
            h(
              'td',
              null,
              scenario.level === null
                ? t('reliability.value.notCollected')
                : t(`reliability.fault.level.${scenario.level}`),
            ),
            h('td', null, String(scenario.runs)),
            h('td', null, scenario.lastAt === '' ? '—' : scenario.lastAt),
          ),
        ),
      ),
    ),
    metricTable(t, 'flb-test-fault-metrics', 'fault', rows),
    h('div', { className: 'flb-rel-footnote' }, t('reliability.fault.footnote')),
    h('div', { className: 'flb-rel-footnote' }, t('reliability.fault.archiveNote')),
  )
}

function containerHistory(
  t: Translator,
  runs: ReliabilityContract.TestMetricsView['containerRuns'],
) {
  if (runs === undefined) return null
  const title = t('reliability.container.title')
  if (runs === null)
    return h('div', { className: 'flb-rel-error' }, t('reliability.container.invalid'))
  return h(
    'section',
    { className: 'flb-rel-block' },
    h('div', { className: 'flb-rel-block-title' }, title),
    h('p', { className: 'flb-rel-note' }, t('reliability.container.scope', { count: runs.length })),
    runs
      .slice(0, 30)
      .map((row) =>
        h(
          'details',
          { key: row.run, className: 'flb-rel-key' },
          h(
            'summary',
            null,
            formatMoment(row.recordedAt),
            ' · ',
            row.run.slice(17, 25),
            ' · ',
            t('reliability.container.exit', { code: row.exitCode }),
          ),
          h(
            'div',
            { className: 'flb-rel-meta' },
            'reports/docker-verification/' + row.run + '/container.json',
          ),
          h(
            'div',
            { className: 'flb-rel-meta' },
            t('reliability.container.source'),
            ' ',
            row.sourceSha256 ?? '—',
          ),
          h(
            'div',
            { className: 'flb-rel-meta' },
            t('reliability.container.evidence'),
            ' ',
            row.evidenceSha256,
          ),
        ),
      ),
  )
}

export function TestMetricsPanel(props: {
  readonly project: string
  readonly t: Translator
  readonly metrics: ReliabilityContract.TestMetricsView
  readonly snapshot: ReliabilityContract.ReliabilitySnapshotView
  readonly measurement: ReliabilityContract.ReliabilityMeasurement
}) {
  const t = props.t
  const view = props.metrics
  const value: AttemptMetrics = view.verification
  const sampleKpi = (label: string, sample: ReliabilityContract.ReliabilityRateView) =>
    rateKpi(label, sample.rate, t('reliability.sample', { count: sample.total }))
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
        t('reliability.tests.window', { key: view.window.key, time: formatMoment(view.window.to) }),
      ),
    ),
    snapshotSummarySection({ t, snapshot: props.snapshot }),
    versionSection({ t, snapshot: props.snapshot, measurement: props.measurement }),
    snapshotExecutionSection({ t, snapshot: props.snapshot }),
    snapshotCoverageSection({ t, snapshot: props.snapshot }),
    snapshotMutationSection({ t, snapshot: props.snapshot }),
    stabilitySection(t, props.snapshot.stability),
    value.attempts === 0
      ? h('div', { className: 'flb-rel-empty' }, t('reliability.tests.noSamples'))
      : null,
    h(
      'div',
      { className: 'flb-rel-kpis' },
      h(ReliabilityKpi, {
        label: t('reliability.tests.attemptPass'),
        value: rateText(value.passRate),
        note: `${t('reliability.tests.attempts')} ${String(value.attempts)}`,
        tone: value.passRate === null ? 'idle' : value.passRate >= 90 ? 'success' : 'brand',
      }),
      sampleKpi(t('reliability.tests.firstAttempt'), value.firstAttempt),
      sampleKpi(t('reliability.tests.firstCandidate'), value.firstCandidateSuccess),
      sampleKpi(t('reliability.tests.repairSuccess'), value.repairSuccess),
    ),
    h(
      'div',
      { className: 'flb-rel-kpis' },
      sampleKpi(
        t('reliability.tests.firstCandidateVerification'),
        value.firstCandidateVerification,
      ),
      sampleKpi(t('reliability.tests.firstCandidateReview'), value.firstCandidateReview),
      sampleKpi(t('reliability.tests.firstCandidateDelivery'), value.firstCandidateDelivery),
      sampleKpi(t('reliability.tests.finalDeliverySuccess'), value.finalDeliverySuccess),
    ),
    metricTable(t, 'flb-test-metrics-table', 'tests', [
      ['attempts', value.attempts],
      ['passed', value.passed],
      ['blocked', value.blocked],
      ['requirements', value.requirements],
      ['attemptsPerRequirement', value.attemptsPerRequirement ?? '—'],
      ['distinctCandidates', value.distinctCandidates],
      ['repeatedAttempts', value.repeatedAttempts],
    ]),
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
    attemptsSection(t, view.evidence),
    efficiencySection(t, view.efficiency),
    faultInjectionSection(t, view.faultInjection),
    containerHistory(t, view.containerRuns),
    snapshotDeliverySection({ t, archive: view.deliveryArchive }),
    h(TestScopeCatalog, { t, project: props.project, gates: props.snapshot.gates }),
    snapshotScopeSection({ t, snapshot: props.snapshot, metrics: view }),
    testMethodSection(t),
    h('div', { className: 'flb-rel-footnote' }, t('reliability.tests.footnote')),
  )
}
