import { activityRevision } from '../records/architecture-activity.js'
import {
  architectureSyncStatus,
  type ArchitectureSyncStatus,
} from '../records/architecture-mainline.js'
import { architectureP1View, type ArchitectureP1View } from './architecture-p1-view.js'
import type { ArchitectureObservationView } from '../domain/architecture-observations.js'
import { architectureCommitSha } from '../records/architecture-metrics.js'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, readdirSync, statSync, type Stats } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ForgeLoopConfig } from '../config.js'
import { errorMessage } from '../domain/errors.js'
import { computeDevMetrics, previousWindow, type DevMetricsView } from '../domain/dev-metrics.js'
import {
  computeFaultInjectionMetrics,
  parseFaultInjectionArchive,
  type FaultInjectionRecord,
} from '../domain/fault-injection.js'
import {
  summarizeDeliveryArchive,
  windowDeliveryArchive,
  type DeliveryArchive,
} from '../domain/delivery-archive.js'
import { buildDeliveryMetrics, type DeliveryMetrics } from '../domain/delivery-metrics.js'
import { asRecord } from '../domain/json.js'
import {
  RELIABILITY_SAMPLE_HEARTBEAT_MS,
  RELIABILITY_SAMPLE_HISTORY_LIMIT,
  RELIABILITY_SAMPLE_MIN_INTERVAL_MS,
  SNAPSHOT_HISTORY_LIMIT,
  SNAPSHOT_MAX_BYTES,
  deploymentFailures,
  deploymentRate,
  failureSummary,
  firstPassVerificationRate,
  keyCoverage,
  opsRecoverySummary,
  parseReliabilitySnapshot,
  rateOf,
  reliabilityWindowRange,
  reviewRate,
  snapshotHistoryPoint,
  snapshotStaleness,
  taskRunSummary,
  unresolvedOpsAsOf,
  weeklyReliability,
  withinWindow,
  type ArchitectureCommitPoint,
  type CandidateBuildFact,
  type DeploymentFact,
  type FailureRoundFact,
  type KeyCoverageSummary,
  type OpsEventFact,
  type ReliabilityBudgets,
  type ReliabilityCoverage,
  type ReliabilityGate,
  type ReliabilityMutation,
  type ReliabilityRate,
  type ReliabilitySample,
  type ReliabilitySamplePayload,
  type ReliabilitySnapshot,
  type ReliabilitySnapshotEnvironment,
  type ReliabilitySnapshotProvenance,
  type ReliabilityStability,
  type ReliabilityTests,
  type ReliabilityWindow,
  type ReliabilityWindowRange,
  type ReviewFact,
  type SnapshotHistoryPoint,
  type TaskRunFact,
  type VerificationFact,
} from '../domain/reliability.js'
import {
  computeVerificationEfficiency,
  computeVerificationEvidence,
  computeVerificationMetrics,
  type TestMetricsView,
  type ContainerRun,
} from '../domain/test-metrics.js'
import type { Repository } from '../records/repository.js'
import { git, headCommit } from './workspace.js'

export type { ReliabilityWindow } from '../domain/reliability.js'

export interface ReliabilityRateView {
  readonly pass: number
  readonly total: number
  readonly rate: number | null
}

export interface ReliabilitySnapshotView {
  readonly availability: 'fresh' | 'stale' | 'missing' | 'invalid'
  readonly path: string
  readonly generatedAt: string
  readonly commit: string
  readonly branch: string
  readonly dirty: boolean
  readonly behindCommits: number | null
  readonly ageSeconds: number | null
  readonly packageVersion: string
  readonly gates: readonly ReliabilityGate[]
  readonly tests: ReliabilityTests | null
  readonly coverage: ReliabilityCoverage | null
  readonly keyCoverage: KeyCoverageSummary | null
  readonly mutation: ReliabilityMutation | null
  readonly budgets: ReliabilityBudgets | null
  readonly suppressions: number
  readonly provenance: ReliabilitySnapshotProvenance | null
  readonly environment: ReliabilitySnapshotEnvironment | null
  readonly stability: ReliabilityStability | null
  readonly error: string
  readonly warnings: readonly string[]
}

export interface ReliabilityOpsView {
  readonly opened: number
  readonly closed: number
  readonly recovered: number
  readonly unresolved: number
  readonly mttrSeconds: number | null
}

export interface ReliabilityEventView {
  readonly kind: 'verification' | 'deployment' | 'ops'
  readonly at: string
  readonly reqId: string
  readonly title: string
  readonly detail: string
}

export interface ReliabilityRuntimeView {
  readonly verification: ReliabilityRateView
  readonly firstPassVerification: ReliabilityRateView
  readonly businessReview: ReliabilityRateView
  readonly deployment: ReliabilityRateView
  readonly failureRounds: {
    readonly total: number
    readonly requirements: number
    readonly perRequirement: number | null
    readonly byStage: Record<string, number>
  }
  readonly tasks: {
    readonly total: number
    readonly delivered: number
    readonly failed: number
    readonly blocked: number
    readonly awaitingUser: number
    readonly running: number
  }
  readonly ops: ReliabilityOpsView
  readonly candidateBuilds: number
  readonly deploymentFailures: readonly { readonly checkId: string; readonly count: number }[]
  readonly deploymentIntents: {
    readonly verified: number
    readonly failed: number
    readonly rolledBack: number
    readonly pending: number
    readonly total: number
    readonly rate: ReliabilityRate
    readonly byState: Record<string, number>
  }
  readonly trend: readonly {
    readonly weekStart: string
    readonly verificationPass: number
    readonly verificationBlock: number
    readonly failureRounds: number
    readonly deploymentsVerified: number
    readonly deploymentsFailed: number
  }[]
  readonly recentEvents: readonly ReliabilityEventView[]
}

export type ReliabilityRuntimeCore = Omit<ReliabilityRuntimeView, 'trend' | 'recentEvents'>

export interface DispatchCount {
  readonly key: string
  readonly current: number | null
  readonly previous: number | null
}

export interface FailureStageCount {
  readonly stage: string
  readonly current: number
  readonly previous: number
}

function syncField(architectureSync: ArchitectureSyncStatus | undefined) {
  return architectureSync === undefined ? {} : { architectureSync }
}

export interface ReliabilityHistoryView {
  readonly architectureSync?: ArchitectureSyncStatus | undefined
  readonly architectureHead?: string
  readonly architectureObservations?: readonly ArchitectureObservationView[]
  readonly architectureP1?: ArchitectureP1View
  readonly architecture?: readonly ArchitectureCommitPoint[]
  readonly samples: readonly ReliabilitySample[]
  readonly snapshots: readonly SnapshotHistoryPoint[]
  readonly sampleLimit: number
  readonly snapshotHistoryLimit: number
}

export interface ReliabilityMeasurement {
  readonly asOf: string
  readonly commit: string
  readonly branch: string
  readonly source: 'snapshot' | 'current'
}

export interface ReliabilityReportView {
  readonly project: string
  readonly generatedAt: string
  readonly revision: string
  readonly measurement: ReliabilityMeasurement
  readonly window: {
    readonly key: ReliabilityWindow
    readonly from: string | null
    readonly to: string
  }
  readonly snapshot: ReliabilitySnapshotView
  readonly runtime: ReliabilityRuntimeView
  readonly history: ReliabilityHistoryView
  readonly dev: DevMetricsView
  readonly delivery: DeliveryMetrics
  readonly failureStages: readonly FailureStageCount[]
  readonly dispatch: readonly DispatchCount[]
  readonly scenarioCoverage: readonly DispatchCount[]
  readonly testMetrics: TestMetricsView
  readonly warnings: readonly string[]
}

type SnapshotRead =
  | { readonly kind: 'missing' }
  | { readonly kind: 'invalid'; readonly error: string }
  | { readonly kind: 'ok'; readonly snapshot: ReliabilitySnapshot }

interface CachedSnapshot {
  readonly mtimeMs: number
  readonly size: number
  readonly read: SnapshotRead
}

export interface ReliabilityDashboardOptions {
  readonly repository: Repository
  readonly project: string
  readonly projectPath: string
  readonly now: () => Date
  readonly currentHead?: () => Promise<string | null>
  readonly snapshotPath?: string
  readonly sampleLimit?: number
  readonly snapshotHistoryLimit?: number
  readonly minSampleIntervalMs?: number
  readonly sampleHeartbeatMs?: number
}

interface ReliabilityFacts {
  readonly verifications: readonly VerificationFact[]
  readonly reviews: readonly ReviewFact[]
  readonly deployments: readonly DeploymentFact[]
  readonly rounds: readonly FailureRoundFact[]
  readonly opsEvents: readonly OpsEventFact[]
  readonly taskRuns: readonly TaskRunFact[]
  readonly builds: readonly CandidateBuildFact[]
}

interface CachedSnapshotHistory {
  readonly key: string
  readonly points: readonly SnapshotHistoryPoint[]
}

const evidenceWindowScopes: ReadonlySet<ArchitectureObservationView['scope']> = new Set([
  'commit',
  'scenario',
  'experiment',
])

/**
 * Time-window scopes expose the requested window, whose bounds follow the report clock; the report
 * window key stands for those bounds so a clock tick alone cannot move the revision. Fixed scopes
 * carry an evidence window only once a batch exists; a missing view falls back to the report clock.
 */
function observationRevision(
  observations: readonly ArchitectureObservationView[],
  window: ReliabilityWindow,
): string {
  return JSON.stringify({
    window,
    observations: observations.map((view) => ({
      key: view.key,
      scope: view.scope,
      population: view.population,
      status: view.status,
      state: view.state,
      completeness: view.completeness,
      sources: view.sources,
      cohort: view.cohort,
      commit: view.commit,
      samples: view.samples,
      exclusions: view.exclusions,
      values: view.values,
      evidenceWindow:
        evidenceWindowScopes.has(view.scope) && view.state !== 'missing'
          ? { from: view.from, to: view.to }
          : null,
    })),
  })
}

function samplePayloadOf(
  core: ReliabilityRuntimeCore,
  measurement: ReliabilityMeasurement,
): ReliabilitySamplePayload {
  return {
    asOf: measurement.asOf,
    commit: measurement.commit,
    verification: core.verification,
    firstPassVerification: core.firstPassVerification,
    businessReview: core.businessReview,
    deployment: core.deployment,
    failureRounds: {
      total: core.failureRounds.total,
      requirements: core.failureRounds.requirements,
    },
    tasks: core.tasks,
    ops: core.ops,
    candidateBuilds: core.candidateBuilds,
    deploymentIntents: {
      verified: core.deploymentIntents.verified,
      failed: core.deploymentIntents.failed,
      rolledBack: core.deploymentIntents.rolledBack,
      pending: core.deploymentIntents.pending,
    },
  }
}

export class ReliabilityDashboard {
  private readonly repository: Repository
  private readonly project: string
  private readonly projectPath: string
  private readonly now: () => Date
  private readonly snapshotPath: string
  private readonly currentHead: () => Promise<string | null>
  private readonly sampleLimit: number
  private readonly snapshotHistoryLimit: number
  private readonly minSampleIntervalMs: number
  private readonly sampleHeartbeatMs: number
  private snapshotCache: CachedSnapshot | null = null
  private historyCache: CachedSnapshotHistory | null = null
  private readonly behindCache = new Map<string, number | null>()

  constructor(options: ReliabilityDashboardOptions) {
    this.repository = options.repository
    this.project = options.project
    this.projectPath = options.projectPath
    this.now = options.now
    this.snapshotPath =
      options.snapshotPath ?? join(options.projectPath, 'reports', 'reliability', 'latest.json')
    this.currentHead = options.currentHead ?? (() => this.readCurrentHead())
    this.sampleLimit = options.sampleLimit ?? RELIABILITY_SAMPLE_HISTORY_LIMIT
    this.snapshotHistoryLimit = options.snapshotHistoryLimit ?? SNAPSHOT_HISTORY_LIMIT
    this.minSampleIntervalMs = options.minSampleIntervalMs ?? RELIABILITY_SAMPLE_MIN_INTERVAL_MS
    this.sampleHeartbeatMs = options.sampleHeartbeatMs ?? RELIABILITY_SAMPLE_HEARTBEAT_MS
  }

  async report(window: ReliabilityWindow): Promise<ReliabilityReportView> {
    const now = this.now()
    const head = await this.currentHead()
    const snapshot = await this.snapshotView(now, head)
    const measurement = this.measurementOf(snapshot, now)
    const asOf = new Date(measurement.asOf)
    const range = reliabilityWindowRange(window, asOf)
    const facts = this.facts()
    const core = this.runtimeCore(facts, range)
    const samples = this.repository.reliabilitySamples(this.project, this.sampleLimit)
    const snapshots = this.snapshotHistory()
    const architecture = this.repository.architectureMetrics.history(this.project)
    const architectureHead = architectureCommitSha(head) ? head : undefined
    const observationRange = reliabilityWindowRange(window, now)
    const observationWindow = {
      from: observationRange.from?.toISOString() ?? null,
      to: observationRange.to.toISOString(),
      commit: architectureHead ?? null,
    }
    const observationStore = this.repository.architectureObservations
    const architectureObservations = [
      ...observationStore.read(this.project, observationWindow),
      ...observationStore.commitHistory(
        this.project,
        observationWindow,
        architecture
          .filter((point) => point.commit !== architectureHead)
          .map((point) => point.commit),
      ),
    ]
    const hasObservations =
      architectureHead !== undefined ||
      architectureObservations.some(({ state }) => state !== 'missing')
    const architectureP1 = architectureP1View(this.repository, this.project)
    const architectureSync = architectureSyncStatus(this.repository.architectureP1.db, this.project)
    const previousRevision = this.revisionOf(facts, measurement)
    const activity = activityRevision(this.repository.architectureP1.db, this.project)
    const revision = this.architectureRevision({
      previousRevision,
      architectureHead,
      architecture,
      architectureObservations,
      architectureP1,
      architectureSync,
      window,
    })
    const dev = this.devMetricsOf(window, range)
    const failureStages = this.failureStagesOf(facts.rounds, range)
    const dispatch = this.dispatchOf(range)
    const scenarioCoverage = this.scenarioCoverageOf(range)
    const deliveryStore = this.repository.metricsStore
    const delivery = buildDeliveryMetrics({
      cutoff: asOf.toISOString(),
      requirements: deliveryStore.requirements(this.project),
      deliveries: deliveryStore.deliveries(this.project),
      interventions: deliveryStore.interventions(),
    })
    const verificationReports = this.repository.reliabilityVerificationReports(this.project)
    const liveRange = reliabilityWindowRange(window, now)
    const containerRuns = this.containerRuns(liveRange)
    const testMetrics: TestMetricsView = {
      ...(containerRuns === undefined ? {} : { containerRuns }),
      window: {
        key: window,
        from: liveRange.from?.toISOString() ?? null,
        to: liveRange.to.toISOString(),
      },
      verification: computeVerificationMetrics({
        facts: this.repository.devMetricFacts(this.project),
        from: liveRange.from,
        to: liveRange.to,
        reviews: this.repository.reliabilityReviewFacts(this.project),
        deliveries: this.repository.reliabilityDeliveryFacts(this.project),
      }),
      evidence: computeVerificationEvidence({
        reports: verificationReports,
        from: liveRange.from,
        to: liveRange.to,
      }),
      efficiency: computeVerificationEfficiency({
        reports: verificationReports,
        from: liveRange.from,
        to: liveRange.to,
      }),
      faultInjection: computeFaultInjectionMetrics(
        this.faultInjectionRecords().filter((record) =>
          withinWindow(record.at, liveRange.from, liveRange.to),
        ),
      ),
      deliveryArchive: (() => {
        const archive = this.deliveryArchiveOf()
        return archive === null
          ? null
          : windowDeliveryArchive(archive, liveRange.from, liveRange.to)
      })(),
    }
    const runtime: ReliabilityRuntimeView = {
      ...core,
      trend: weeklyReliability({
        verifications: facts.verifications,
        failureRounds: facts.rounds,
        deployments: facts.deployments,
        now: asOf,
        weeks: 8,
      }),
      recentEvents: this.recentEvents({
        verifications: facts.verifications,
        deployments: facts.deployments,
        opsEvents: facts.opsEvents,
        from: range.from,
        to: asOf,
      }),
    }
    const warnings = this.warnings(snapshot, runtime, measurement)
    return {
      project: this.project,
      generatedAt: now.toISOString(),
      revision: createHash('sha256')
        .update(revision)
        .update(activity)
        .update(JSON.stringify({ ...testMetrics, window: window }))
        .digest('hex')
        .slice(0, 16),
      measurement,
      window: {
        key: window,
        from: range.from?.toISOString() ?? null,
        to: range.to.toISOString(),
      },
      snapshot,
      runtime,
      history: {
        ...syncField(architectureSync),
        ...(hasObservations ? { architectureObservations } : {}),
        ...(architectureP1 === null ? {} : { architectureP1 }),
        ...(architectureHead === undefined ? {} : { architectureHead }),
        ...(architecture.length === 0 ? {} : { architecture }),
        samples,
        snapshots,
        sampleLimit: this.sampleLimit,
        snapshotHistoryLimit: this.snapshotHistoryLimit,
      },
      dev,
      delivery,
      failureStages,
      dispatch,
      scenarioCoverage,
      testMetrics,
      warnings,
    }
  }

  private architectureRevision(input: {
    readonly previousRevision: string
    readonly architectureHead: string | undefined
    readonly architecture: readonly ArchitectureCommitPoint[]
    readonly architectureObservations: readonly ArchitectureObservationView[]
    readonly architectureP1: ArchitectureP1View | null
    readonly architectureSync: ArchitectureSyncStatus | undefined
    readonly window: ReliabilityWindow
  }): string {
    const observed =
      input.architectureSync !== undefined ||
      input.architectureHead !== undefined ||
      input.architectureObservations.some(({ state }) => state !== 'missing')
    if (input.architecture.length === 0 && !observed && input.architectureP1 === null)
      return input.previousRevision
    return createHash('sha256')
      .update(input.previousRevision)
      .update(input.architectureHead ?? '')
      .update(input.architectureSync ? JSON.stringify(input.architectureSync) : '')
      .update(JSON.stringify(input.architecture))
      .update(observationRevision(input.architectureObservations, input.window))
      .update(JSON.stringify(input.architectureP1))
      .digest('hex')
      .slice(0, 16)
  }

  private devMetricsOf(
    window: ReliabilityWindow,
    range: ReturnType<typeof reliabilityWindowRange>,
  ): DevMetricsView {
    const bounded = {
      key: window,
      from: range.from?.toISOString() ?? null,
      to: range.to.toISOString(),
    }
    const facts = this.repository.devMetricFacts(this.project)
    const current = computeDevMetrics({
      facts,
      window: bounded,
      asOf: bounded.to,
      previous: previousWindow({ from: bounded.from, to: bounded.to }),
    })
    if (window !== 'all') return current
    const historical = this.repository
      .reliabilitySamples(this.project, 2)
      .find((sample) => Number.isFinite(Date.parse(sample.asOf)))
    if (!historical) return current
    const baseline = computeDevMetrics({
      facts,
      window: { key: 'all-historical', from: null, to: historical.asOf },
      asOf: historical.asOf,
      previous: null,
    })
    return { ...current, previous: baseline }
  }

  private scenarioCoverageOf(range: ReliabilityWindowRange): readonly DispatchCount[] {
    const reports = this.repository.scenarioReports(this.project)
    const previousRange = previousWindow({
      from: range.from?.toISOString() ?? null,
      to: range.to.toISOString(),
    })
    const previousBounds = previousRange
      ? { from: new Date(previousRange.from), to: new Date(previousRange.to) }
      : null
    const totals = { total: 0, passed: 0, executed: 0, attempts: 0 }
    const previous = { total: 0, passed: 0, executed: 0, attempts: 0 }
    for (const report of reports) {
      const target = withinWindow(report.at, range.from, range.to)
        ? totals
        : previousBounds && withinWindow(report.at, previousBounds.from, previousBounds.to)
          ? previous
          : null
      if (!target) continue
      target.attempts += 1
      for (const scenario of report.scenarios) {
        target.total += 1
        if (scenario.status === 'pass') target.passed += 1
        if (scenario.commands > 0) target.executed += 1
      }
    }
    return [
      { key: 'scenarios.total', current: totals.total, previous: previous.total },
      { key: 'scenarios.passed', current: totals.passed, previous: previous.passed },
      { key: 'scenarios.executed', current: totals.executed, previous: previous.executed },
      { key: 'scenarios.attempts', current: totals.attempts, previous: previous.attempts },
      { key: 'scenarios.counterexample', current: null, previous: null },
    ]
  }

  private dispatchOf(range: ReliabilityWindowRange): readonly DispatchCount[] {
    const facts = this.repository.dispatchFacts(this.project)
    const previousRange = previousWindow({
      from: range.from?.toISOString() ?? null,
      to: range.to.toISOString(),
    })
    const previousBounds = previousRange
      ? { from: new Date(previousRange.from), to: new Date(previousRange.to) }
      : null
    const count = (predicate: (fact: { source: string; state: string; at: string }) => boolean) => {
      let current = 0
      let previous = 0
      for (const fact of facts) {
        if (withinWindow(fact.at, range.from, range.to) && predicate(fact)) current += 1
        else if (
          previousBounds &&
          withinWindow(fact.at, previousBounds.from, previousBounds.to) &&
          predicate(fact)
        ) {
          previous += 1
        }
      }
      return { current, previous }
    }
    const resumed = this.repository.stopResumes(this.project)
    let resumeCurrent = 0
    let resumePrevious = 0
    for (const at of resumed) {
      if (withinWindow(at, range.from, range.to)) resumeCurrent += 1
      else if (previousBounds && withinWindow(at, previousBounds.from, previousBounds.to)) {
        resumePrevious += 1
      }
    }
    const total = count(() => true)
    return [
      { key: 'requests.total', ...total },
      { key: 'requests.autoAdvance', ...count((fact) => fact.source === 'auto-advance') },
      { key: 'requests.autoRetry', ...count((fact) => fact.source === 'auto-retry') },
      { key: 'requests.failed', ...count((fact) => fact.state === 'failed') },
      { key: 'stops.resumed', current: resumeCurrent, previous: resumePrevious },
      { key: 'dispatch.wait', current: null, previous: null },
      { key: 'dispatch.earlyRequeue', current: null, previous: null },
      { key: 'dispatch.duplicate', current: null, previous: null },
      { key: 'dispatch.retryExhausted', current: null, previous: null },
    ]
  }

  private failureStagesOf(
    rounds: readonly FailureRoundFact[],
    range: ReliabilityWindowRange,
  ): readonly FailureStageCount[] {
    const current = new Map<string, number>()
    const previous = new Map<string, number>()
    const previousRange = previousWindow({
      from: range.from?.toISOString() ?? null,
      to: range.to.toISOString(),
    })
    for (const round of rounds) {
      const at = new Date(round.occurredAt)
      if (!Number.isFinite(at.getTime())) continue
      if (withinWindow(round.occurredAt, range.from, range.to)) {
        current.set(round.stage, (current.get(round.stage) ?? 0) + 1)
      } else if (
        previousRange &&
        withinWindow(round.occurredAt, new Date(previousRange.from), new Date(previousRange.to))
      ) {
        previous.set(round.stage, (previous.get(round.stage) ?? 0) + 1)
      }
    }
    const stages = new Set([...current.keys(), ...previous.keys()])
    return [...stages]
      .map((stage) => ({
        stage,
        current: current.get(stage) ?? 0,
        previous: previous.get(stage) ?? 0,
      }))
      .sort((left, right) => right.current - left.current || left.stage.localeCompare(right.stage))
  }

  async recordSampleIfDue(): Promise<boolean> {
    const now = this.now()
    const latest = this.repository.latestReliabilitySample(this.project)
    const measurement = this.measurementOf(await this.snapshotView(now), now)
    const facts = this.facts()
    const revision = this.revisionOf(facts, measurement)
    const lastAt = latest ? Date.parse(latest.sampledAt) : Number.NaN
    const elapsed = Number.isFinite(lastAt) ? now.getTime() - lastAt : Number.POSITIVE_INFINITY
    const changed = latest === null || latest.revision !== revision
    const due =
      latest === null ||
      (changed && elapsed >= this.minSampleIntervalMs) ||
      elapsed >= this.sampleHeartbeatMs
    if (!due) return false
    const range = reliabilityWindowRange('all', new Date(measurement.asOf))
    this.repository.recordReliabilitySample({
      project: this.project,
      sampledAt: now.toISOString(),
      revision,
      payload: samplePayloadOf(this.runtimeCore(facts, range), measurement),
    })
    return true
  }

  private containerRuns(range: { from: Date | null; to: Date }): ContainerRun[] | null | undefined {
    const path = this.archivePath('container-runs.json')
    if (!existsSync(path)) return undefined
    try {
      if (lstatSync(path).size > 8 * 1024 * 1024 || !lstatSync(path).isFile()) return null
      const data = asRecord(JSON.parse(readFileSync(path, 'utf8')))
      const rows = data?.['runs']
      if (data?.['schemaVersion'] !== 1 || !Array.isArray(rows)) return null
      const runs: ContainerRun[] = []
      const seen = new Set<string>()
      for (const item of rows) {
        const row = containerRunOf(item)
        if (!row || seen.has(row.run)) return null
        seen.add(row.run)
        if (withinWindow(row.recordedAt, range.from, range.to)) runs.push(row)
      }
      return runs.sort((a, b) => Date.parse(b.recordedAt) - Date.parse(a.recordedAt))
    } catch {
      return null
    }
  }

  private deliveryArchiveOf(): DeliveryArchive | null {
    try {
      const text = readFileSync(this.archivePath('real-delivery-ledger.json'), 'utf8')
      return summarizeDeliveryArchive(JSON.parse(text))
    } catch {
      return null
    }
  }

  private faultInjectionRecords(): FaultInjectionRecord[] {
    return [
      ...this.repository.faultInjectionRecords(this.project),
      ...this.faultInjectionArchiveRecords(),
    ]
  }

  private faultInjectionArchiveRecords(): readonly FaultInjectionRecord[] {
    try {
      const text = readFileSync(this.archivePath('fault-injection-ledger.json'), 'utf8')
      return parseFaultInjectionArchive(JSON.parse(text)) ?? []
    } catch {
      return []
    }
  }

  private measurementOf(snapshot: ReliabilitySnapshotView, now: Date): ReliabilityMeasurement {
    const generated = Date.parse(snapshot.generatedAt)
    const hasSnapshot =
      (snapshot.availability === 'fresh' || snapshot.availability === 'stale') &&
      Number.isFinite(generated)
    if (hasSnapshot) {
      return {
        asOf: snapshot.generatedAt,
        commit: snapshot.commit,
        branch: snapshot.branch,
        source: 'snapshot',
      }
    }
    return { asOf: now.toISOString(), commit: '', branch: '', source: 'current' }
  }

  private facts(): ReliabilityFacts {
    return {
      verifications: this.repository.reliabilityVerifications(this.project),
      reviews: this.repository.reliabilityBusinessReviews(this.project),
      deployments: this.repository.reliabilityDeployments(this.project),
      rounds: this.repository.reliabilityFailureRounds(this.project),
      opsEvents: this.repository.reliabilityOpsEvents(this.project),
      taskRuns: this.repository.reliabilityTaskRuns(this.project),
      builds: this.repository.reliabilityCandidateBuilds(this.project),
    }
  }

  private runtimeCore(
    facts: ReliabilityFacts,
    range: ReliabilityWindowRange,
  ): ReliabilityRuntimeCore {
    const windowedVerifications = facts.verifications.filter((fact) =>
      withinWindow(fact.verifiedAt, range.from, range.to),
    )
    const windowedRounds = facts.rounds.filter((fact) =>
      withinWindow(fact.occurredAt, range.from, range.to),
    )
    const ops = opsRecoverySummary(facts.opsEvents, range.from, range.to)
    return {
      verification: rateOf(
        windowedVerifications.filter((fact) => fact.verdict === 'pass').length,
        windowedVerifications.length,
      ),
      firstPassVerification: firstPassVerificationRate(facts.verifications, range.from, range.to),
      businessReview: reviewRate(facts.reviews, range.from, range.to),
      deployment: deploymentRate(facts.deployments, range.from, range.to),
      failureRounds: failureSummary(windowedRounds),
      tasks: taskRunSummary(facts.taskRuns),
      ops: { ...ops, unresolved: unresolvedOpsAsOf(facts.opsEvents, range.to) },
      candidateBuilds: facts.builds.filter((fact) =>
        withinWindow(fact.builtAt, range.from, range.to),
      ).length,
      deploymentFailures: deploymentFailures(facts.deployments, range.from, range.to),
      deploymentIntents: this.deploymentIntentSummary(range.from, range.to),
    }
  }

  private revisionOf(facts: ReliabilityFacts, measurement: ReliabilityMeasurement): string {
    const snapshot = this.statSnapshot()
    const asOf = new Date(measurement.asOf)
    const upTo = (at: string): boolean => withinWindow(at, null, asOf)
    const hash = createHash('sha1')
    hash.update(`${snapshot?.mtimeMs ?? 0}:${snapshot?.size ?? 0}`)
    if (measurement.source === 'snapshot') {
      hash.update(`|${measurement.asOf}|${measurement.commit}`)
    }
    hash.update(
      JSON.stringify({
        verifications: facts.verifications.filter((fact) => upTo(fact.verifiedAt)),
        reviews: facts.reviews.filter((fact) => upTo(fact.reviewedAt)),
        deployments: facts.deployments.filter((fact) => upTo(fact.recordedAt)),
        rounds: facts.rounds.filter((fact) => upTo(fact.occurredAt)),
        opsEvents: facts.opsEvents.filter((fact) => upTo(fact.openedAt)),
        taskRuns: facts.taskRuns,
        builds: facts.builds.filter((fact) => upTo(fact.builtAt)),
      }),
    )
    hash.update(`|reports:${this.verificationReportRevision(asOf)}`)
    hash.update(`|faults:${this.faultInjectionRevision(asOf)}`)
    hash.update(`|archive:${this.archiveRevision()}`)
    return hash.digest('hex').slice(0, 16)
  }

  private verificationReportRevision(asOf: Date): string {
    const hash = createHash('sha1')
    for (const report of this.repository.reliabilityVerificationReports(this.project)) {
      if (!withinWindow(report.verifiedAt, null, asOf)) continue
      hash.update(
        [
          report.attemptId,
          report.reqId,
          report.planVersion,
          report.candidateSha256,
          report.attemptNumber,
          report.requirementVersion,
          report.verdict,
          report.failureKind,
          report.verifiedAt,
          report.preparedStartedAt ?? '',
          report.workspaceSha256,
          report.reportSha256,
          report.project,
        ].join('\u0000'),
      )
      hash.update('\u0000')
      hash.update(report.reportJson)
    }
    return hash.digest('hex').slice(0, 16)
  }

  private faultInjectionRevision(asOf: Date): string {
    const hash = createHash('sha1')
    for (const record of this.repository.faultInjectionRecords(this.project)) {
      if (!withinWindow(record.at, null, asOf)) continue
      hash.update(JSON.stringify(record))
    }
    return hash.digest('hex').slice(0, 16)
  }

  private archiveRevision(): string {
    const directory = this.archiveDirectory()
    const hash = createHash('sha1')
    let names: string[]
    try {
      names = readdirSync(directory)
        .filter((name) => name.endsWith('.json'))
        .sort()
    } catch {
      return 'missing'
    }
    for (const name of names) {
      try {
        hash.update(name)
        hash.update('\u0000')
        hash.update(readFileSync(join(directory, name)))
      } catch {
        hash.update('unreadable')
      }
    }
    return hash.digest('hex').slice(0, 16)
  }

  private archiveDirectory(): string {
    return join(this.projectPath, 'reports', 'test-metrics', 'ledger')
  }

  private archivePath(name: string): string {
    return join(this.archiveDirectory(), name)
  }

  private statSnapshot(): { mtimeMs: number; size: number } | null {
    try {
      const stats = statSync(this.snapshotPath)
      return { mtimeMs: stats.mtimeMs, size: stats.size }
    } catch {
      return null
    }
  }

  private snapshotHistory(): readonly SnapshotHistoryPoint[] {
    const historyDir = join(dirname(this.snapshotPath), 'history')
    let names: string[]
    try {
      names = readdirSync(historyDir)
        .filter((name) => name.endsWith('.json'))
        .sort()
    } catch {
      return []
    }
    const selected = names.slice(-this.snapshotHistoryLimit)
    const key = `${selected.join('|')}:${this.snapshotHistoryLimit}`
    if (this.historyCache?.key === key) return this.historyCache.points
    const points: SnapshotHistoryPoint[] = []
    for (const name of selected) {
      try {
        const path = join(historyDir, name)
        if (statSync(path).size > SNAPSHOT_MAX_BYTES) continue
        const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
        points.push(snapshotHistoryPoint(parseReliabilitySnapshot(parsed)))
      } catch {
        continue
      }
    }
    points.sort((left, right) => Date.parse(right.generatedAt) - Date.parse(left.generatedAt))
    this.historyCache = { key, points }
    return points
  }

  private async readCurrentHead(): Promise<string | null> {
    try {
      return await headCommit(this.projectPath)
    } catch {
      return null
    }
  }

  private async commitsBehind(oldHead: string, currentHead: string): Promise<number | null> {
    const key = `${oldHead}..${currentHead}`
    if (this.behindCache.has(key)) return this.behindCache.get(key) ?? null
    const result = await git(this.projectPath, [
      'rev-list',
      '--count',
      `${oldHead}..${currentHead}`,
    ])
    const value =
      result.code === 0 && /^\d+$/.test(result.stdout.trim()) ? Number(result.stdout.trim()) : null
    this.behindCache.set(key, value)
    return value
  }

  private readSnapshot(): SnapshotRead {
    let stats: Stats
    try {
      stats = statSync(this.snapshotPath)
    } catch (error) {
      if (errorMessage(error).includes('ENOENT')) return { kind: 'missing' }
      return { kind: 'invalid', error: `无法读取质量快照：${errorMessage(error)}` }
    }
    if (
      this.snapshotCache &&
      this.snapshotCache.mtimeMs === stats.mtimeMs &&
      this.snapshotCache.size === stats.size
    ) {
      return this.snapshotCache.read
    }
    let read: SnapshotRead
    if (stats.size > SNAPSHOT_MAX_BYTES) {
      read = {
        kind: 'invalid',
        error: `质量快照超过 ${SNAPSHOT_MAX_BYTES} 字节，拒绝读取`,
      }
    } else {
      try {
        const text = readFileSync(this.snapshotPath, 'utf8')
        const parsed: unknown = JSON.parse(text)
        read = { kind: 'ok', snapshot: parseReliabilitySnapshot(parsed) }
      } catch (error) {
        read = { kind: 'invalid', error: `质量快照无法解析：${errorMessage(error)}` }
      }
    }
    this.snapshotCache = { mtimeMs: stats.mtimeMs, size: stats.size, read }
    return read
  }

  private async snapshotView(now: Date, head?: string | null): Promise<ReliabilitySnapshotView> {
    const read = this.readSnapshot()
    if (read.kind === 'missing') {
      return {
        availability: 'missing',
        path: this.snapshotPath,
        generatedAt: '',
        commit: '',
        branch: '',
        dirty: false,
        behindCommits: null,
        ageSeconds: null,
        packageVersion: '',
        gates: [],
        tests: null,
        coverage: null,
        keyCoverage: null,
        mutation: null,
        budgets: null,
        suppressions: 0,
        provenance: null,
        environment: null,
        stability: null,
        error: '',
        warnings: [],
      }
    }
    if (read.kind === 'invalid') {
      return {
        availability: 'invalid',
        path: this.snapshotPath,
        generatedAt: '',
        commit: '',
        branch: '',
        dirty: false,
        behindCommits: null,
        ageSeconds: null,
        packageVersion: '',
        gates: [],
        tests: null,
        coverage: null,
        keyCoverage: null,
        mutation: null,
        budgets: null,
        suppressions: 0,
        provenance: null,
        environment: null,
        stability: null,
        error: read.error,
        warnings: [read.error],
      }
    }
    const snapshot = read.snapshot
    const current = head === undefined ? await this.currentHead() : head
    const staleness = snapshotStaleness(snapshot, current, now)
    const behindCommits =
      current === null || current === ''
        ? null
        : snapshot.git.head === current
          ? 0
          : await this.commitsBehind(snapshot.git.head, current)
    return {
      availability: staleness.stale ? 'stale' : 'fresh',
      path: this.snapshotPath,
      generatedAt: snapshot.generatedAt,
      commit: snapshot.git.head,
      branch: snapshot.git.branch,
      dirty: snapshot.git.dirty,
      behindCommits,
      ageSeconds: staleness.ageSeconds,
      packageVersion: snapshot.package.version,
      gates: snapshot.gates,
      tests: snapshot.tests,
      coverage: snapshot.coverage,
      keyCoverage: snapshot.coverage ? keyCoverage(snapshot.coverage.files) : null,
      mutation: snapshot.mutation,
      budgets: snapshot.budgets,
      suppressions: snapshot.suppressions,
      provenance: snapshot.provenance ?? null,
      environment: snapshot.environment ?? null,
      stability: snapshot.stability ?? null,
      error: '',
      warnings: staleness.reasons,
    }
  }

  private deploymentIntentSummary(
    from: Date | null,
    to: Date,
  ): ReliabilityRuntimeView['deploymentIntents'] {
    const intents = this.repository.deploymentStore
      .deploymentIntents(500)
      .filter(
        (intent) => intent.project === this.project && withinWindow(intent.createdAt, from, to),
      )
    const byState: Record<string, number> = {}
    for (const intent of intents) byState[intent.state] = (byState[intent.state] ?? 0) + 1
    const verified = intents.filter((intent) => intent.state === 'verified').length
    const failed = intents.filter(
      (intent) => intent.state === 'failed' || intent.state === 'verify_failed',
    ).length
    const rolledBack = intents.filter((intent) => intent.state === 'rolled_back').length
    const pending = intents.filter(
      (intent) => !['verified', 'failed', 'verify_failed', 'rolled_back'].includes(intent.state),
    ).length
    return {
      verified,
      failed,
      rolledBack,
      pending,
      total: verified + failed + rolledBack,
      rate: rateOf(verified, verified + failed + rolledBack),
      byState,
    }
  }

  private recentEvents(input: {
    verifications: readonly { reqId: string; verdict: 'pass' | 'block'; verifiedAt: string }[]
    deployments: readonly {
      reqId: string
      state: string
      recordedAt: string
      checks: readonly unknown[]
    }[]
    opsEvents: readonly {
      eventId: string
      state: string
      title: string
      openedAt: string
      recoveredAt: string
      closedAt?: string | undefined
    }[]
    from: Date | null
    to: Date
  }): ReliabilityEventView[] {
    const events: ReliabilityEventView[] = []
    for (const fact of input.verifications) {
      if (fact.verdict !== 'block' || !withinWindow(fact.verifiedAt, input.from, input.to)) continue
      events.push({
        kind: 'verification',
        at: fact.verifiedAt,
        reqId: fact.reqId,
        title: '独立测试阻断',
        detail: '',
      })
    }
    for (const fact of input.deployments) {
      if (fact.state === 'verified' || !withinWindow(fact.recordedAt, input.from, input.to))
        continue
      const failed = fact.checks
        .map((item) => {
          const record = asRecord(item)
          return record?.['ok'] === false && typeof record['id'] === 'string' ? record['id'] : ''
        })
        .filter(Boolean)
      events.push({
        kind: 'deployment',
        at: fact.recordedAt,
        reqId: fact.reqId,
        title: '上线核对失败',
        detail: failed.slice(0, 3).join('、'),
      })
    }
    for (const fact of input.opsEvents) {
      if (!withinWindow(fact.openedAt, null, input.to)) continue
      if (fact.recoveredAt !== '' && withinWindow(fact.recoveredAt, null, input.to)) continue
      const closedAt = fact.closedAt ?? ''
      if (closedAt !== '' && withinWindow(closedAt, null, input.to)) continue
      events.push({
        kind: 'ops',
        at: fact.openedAt,
        reqId: '',
        title: fact.title || `运维事件 ${fact.eventId}`,
        detail: '截至测量点未恢复',
      })
    }
    return events
      .sort((left, right) => {
        const leftTime = Date.parse(left.at)
        const rightTime = Date.parse(right.at)
        return (
          (Number.isFinite(rightTime) ? rightTime : 0) - (Number.isFinite(leftTime) ? leftTime : 0)
        )
      })
      .slice(0, 8)
  }

  private warnings(
    snapshot: ReliabilitySnapshotView,
    runtime: ReliabilityRuntimeView,
    measurement: ReliabilityMeasurement,
  ): string[] {
    const warnings: string[] = [...snapshot.warnings]
    const point = `${measurement.commit.slice(0, 7) || '—'}@${measurement.asOf}`
    if (measurement.source === 'snapshot' && snapshot.availability === 'stale') {
      warnings.push(
        `门禁与运行指标均按测量点 ${point} 计算，不是当前 HEAD；重新生成快照后整页同步切换。`,
      )
    }
    if (snapshot.availability === 'missing') {
      warnings.push(
        '未找到质量快照；运行指标截至当前，未绑定测量点。运行 just reliability-report 生成。',
      )
    }
    if (snapshot.availability === 'invalid') {
      warnings.push(`质量快照不可用：${snapshot.error}；运行指标截至当前，未绑定测量点。`)
    }
    const rates = [
      runtime.verification,
      runtime.firstPassVerification,
      runtime.businessReview,
      runtime.deployment,
    ]
    if (rates.some((rate) => rate.total > 0 && rate.total < 5)) {
      warnings.push('部分可靠性指标样本少于 5，趋势仅供参考。')
    }
    if (rates.every((rate) => rate.total === 0)) {
      warnings.push('当前测量点窗口内没有交付可靠性记录。')
    }
    return [...new Set(warnings)]
  }
}

const dashboards = new WeakMap<Repository, ReliabilityDashboard>()

function dashboardFor(
  repository: Repository,
  config: ForgeLoopConfig,
  now: () => Date,
): ReliabilityDashboard {
  let dashboard = dashboards.get(repository)
  if (!dashboard) {
    dashboard = new ReliabilityDashboard({
      repository,
      project: config.project,
      projectPath: config.projectPath,
      snapshotPath: join(
        config.projectPath,
        config.reliabilitySnapshot || 'reports/reliability/latest.json',
      ),
      now,
    })
    dashboards.set(repository, dashboard)
  }
  return dashboard
}

export function reliabilityReport(
  repository: Repository,
  config: ForgeLoopConfig,
  now: () => Date,
  window: ReliabilityWindow,
): Promise<ReliabilityReportView> {
  return dashboardFor(repository, config, now).report(window)
}

export function reliabilitySample(
  repository: Repository,
  config: ForgeLoopConfig,
  now: () => Date,
): Promise<boolean> {
  return dashboardFor(repository, config, now).recordSampleIfDue()
}

function containerRunOf(value: unknown): ContainerRun | null {
  const row = asRecord(value)
  if (!row) return null
  const { run, recordedAt, exitCode, sourceSha256, evidenceSha256 } = row
  if (
    typeof run !== 'string' ||
    !/^forgeloop-verify-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(run)
  )
    return null
  if (typeof recordedAt !== 'string' || !Number.isFinite(Date.parse(recordedAt))) return null
  if (typeof exitCode !== 'number' || !Number.isSafeInteger(exitCode)) return null
  if (typeof evidenceSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(evidenceSha256)) return null
  if (
    sourceSha256 !== null &&
    (typeof sourceSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sourceSha256))
  )
    return null
  return { run, recordedAt, exitCode, sourceSha256, evidenceSha256 }
}
