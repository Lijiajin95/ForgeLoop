declare namespace ReliabilityContract {
  type ReliabilityWindow = string

  interface ReliabilityWindowRange {
    readonly from: Date | null
    readonly to: Date
  }

  interface ReliabilityRate {
    readonly pass: number
    readonly total: number
    readonly rate: number | null
  }

  interface VerificationFact {
    readonly reqId: string
    readonly verdict: 'pass' | 'block'
    readonly verifiedAt: string
  }

  interface ReviewFact {
    readonly reqId: string
    readonly verdict: 'pass' | 'block'
    readonly reviewedAt: string
  }

  interface DeploymentFact {
    readonly reqId: string
    readonly state: string
    readonly recordedAt: string
    readonly checks: readonly unknown[]
  }

  interface FailureRoundFact {
    readonly reqId: string
    readonly stage: string
    readonly occurredAt: string
  }

  interface TaskRunFact {
    readonly reqId: string
    readonly state: string
  }

  interface OpsEventFact {
    readonly eventId: string
    readonly state: string
    readonly title: string
    readonly openedAt: string
    readonly recoveredAt: string
    /** 可选：老记录或测试夹具没有该字段时按空串处理。 */
    readonly closedAt?: string
    readonly updatedAt?: string
  }

  interface CandidateBuildFact {
    readonly reqId: string
    readonly builtAt: string
  }

  type FailureStageName = string

  interface FailureSummary {
    readonly total: number
    readonly requirements: number
    readonly perRequirement: number | null
    readonly byStage: Record<FailureStageName, number>
  }

  interface TaskRunSummary {
    readonly total: number
    readonly delivered: number
    readonly failed: number
    readonly blocked: number
    readonly awaitingUser: number
    readonly running: number
  }

  interface OpsRecoverySummary {
    readonly opened: number
    readonly closed: number
    readonly recovered: number
    readonly mttrSeconds: number | null
  }

  interface DeploymentFailure {
    readonly checkId: string
    readonly count: number
  }

  interface WeeklyReliability {
    readonly weekStart: string
    readonly verificationPass: number
    readonly verificationBlock: number
    readonly failureRounds: number
    readonly deploymentsVerified: number
    readonly deploymentsFailed: number
  }

  interface SnapshotStaleness {
    readonly stale: boolean
    readonly reasons: readonly string[]
    readonly ageSeconds: number | null
  }

  interface ReliabilityGate {
    readonly id: string
    readonly label: string
    readonly status: 'pass' | 'fail' | 'skipped' | 'not_run'
    readonly command: string
    readonly measured: number | null
    readonly unit: string
    readonly threshold: number | null
    readonly durationMs: number | null
    readonly at: string
  }

  interface ReliabilityTests {
    readonly files: number | null
    readonly total: number | null
    readonly passed: number | null
    readonly failed: number | null
    readonly skipped: number | null
    readonly durationMs: number | null
  }

  interface CoveragePercentages {
    readonly lines: number | null
    readonly statements: number | null
    readonly functions: number | null
    readonly branches: number | null
  }

  interface CoverageFile extends CoveragePercentages {
    readonly path: string
  }

  interface CoverageGap {
    readonly metric: 'lines' | 'statements' | 'functions' | 'branches'
    readonly actual: number | null
    readonly target: number
  }

  interface CoverageFailure {
    readonly path: string
    readonly gaps: readonly CoverageGap[]
  }

  interface PerFileCoverage {
    readonly total: number
    readonly passed: number
    readonly failures: readonly CoverageFailure[]
    readonly omittedFailures: number
  }

  interface ReliabilityCoverage extends CoveragePercentages {
    readonly thresholds: {
      readonly lines: number
      readonly statements: number
      readonly functions: number
      readonly branches: number
    }
    readonly files: readonly CoverageFile[]
    readonly perFile?: PerFileCoverage
  }

  interface KeyCoverageFile extends CoveragePercentages {
    readonly path: string
    readonly present: boolean
    readonly thresholds: {
      readonly lines: number
      readonly functions: number
      readonly branches: number
    }
    readonly passed: boolean
  }

  interface KeyCoverageSummary {
    readonly total: number
    readonly passed: number
    readonly files: readonly KeyCoverageFile[]
  }

  interface ReliabilityMutation {
    readonly score: number | null
    readonly killed: number
    readonly survived: number
    readonly timeout: number
    readonly noCoverage: number
    readonly thresholds: { readonly break: number; readonly low: number; readonly high: number }
    readonly scope?: string
    readonly status?: string
    readonly reason?: string
    readonly denominator?: number
    readonly timeoutMinutes?: number
    readonly liveSurvivors?: number
    readonly exemptedSurvivors?: number
    readonly criticalSurvivors?: number
  }

  interface ReliabilityBudgets {
    readonly assertions: { readonly current: number; readonly baseline: number }
    readonly tokens: {
      readonly fileLimit: number
      readonly overLimit: number
      readonly maxFile: string
      readonly maxTokens: number | null
    }
  }

  interface ReliabilitySnapshot {
    readonly schemaVersion: 1
    readonly project: string
    readonly generatedAt: string
    readonly git: { readonly head: string; readonly branch: string; readonly dirty: boolean }
    readonly package: { readonly name: string; readonly version: string }
    readonly gates: readonly ReliabilityGate[]
    readonly tests: ReliabilityTests | null
    readonly coverage: ReliabilityCoverage | null
    readonly mutation: ReliabilityMutation | null
    readonly budgets: ReliabilityBudgets | null
    readonly suppressions: number
    readonly architecture?: SnapshotArchitecture | null
    readonly artifacts: Readonly<Record<string, string>>
  }

  interface ReliabilitySamplePayload {
    readonly asOf: string
    readonly commit: string
    readonly verification: ReliabilityRate
    readonly firstPassVerification: ReliabilityRate
    readonly businessReview: ReliabilityRate
    readonly deployment: ReliabilityRate
    readonly failureRounds: { readonly total: number; readonly requirements: number }
    readonly tasks: TaskRunSummary
    readonly ops: {
      readonly opened: number
      readonly closed: number
      readonly recovered: number
      readonly unresolved: number
      readonly mttrSeconds: number | null
    }
    readonly candidateBuilds: number
    readonly deploymentIntents: {
      readonly verified: number
      readonly failed: number
      readonly rolledBack: number
      readonly pending: number
    }
  }

  interface ReliabilitySample extends ReliabilitySamplePayload {
    readonly sampleId: number
    readonly project: string
    readonly sampledAt: string
    readonly revision: string
  }

  interface ArchitectureMetricEvidence {
    readonly status: 'partial' | 'pass' | 'fail'
    readonly source: string
    readonly summary: readonly [zh: string, en: string]
    readonly values?: readonly {
      readonly label: readonly [zh: string, en: string]
      readonly value: string
    }[]
  }

  interface ArchitectureCommitPoint {
    readonly commit: string
    readonly committedAt: string
    readonly policySha256: string | null
    readonly checkerSha256: string | null
    readonly measurementSha256?: string
    readonly parentCommit?: string | null
    readonly observations?: Readonly<Record<string, number | null>>
    readonly evidence?: Readonly<Record<string, ArchitectureMetricEvidence>>
    readonly metrics: {
      readonly modules: number
      readonly dependencyEdges: number
      readonly crossLayerEdges: number
      readonly crossLayerRatio: number | null
    } | null
    readonly fitnessFunctions: readonly {
      readonly id: string
      readonly threshold: number
      readonly observed: number | null
      readonly status: 'passed' | 'violated' | 'unavailable'
    }[]
  }

  interface SnapshotArchitecture {
    readonly modules: number
    readonly layers: number
    readonly localEdges: number
    readonly crossLayerEdges: number
    readonly crossLayerRatio: number
  }

  interface SnapshotHistoryPoint {
    readonly comparisonKey?: string | undefined
    readonly schemaVersion: number
    readonly generatedAt: string
    readonly commit: string
    readonly branch: string
    readonly dirty: boolean
    readonly gates: {
      readonly pass: number
      readonly fail: number
      readonly skipped: number
      readonly notRun: number
    }
    readonly tests: {
      readonly passed: number | null
      readonly total: number | null
      readonly failed: number | null
      readonly skipped: number | null
      readonly durationMs: number | null
    } | null
    readonly coverage: {
      readonly statements?: number | null
      readonly lines: number | null
      readonly functions: number | null
      readonly branches: number | null
    } | null
    readonly mutation: { readonly score: number | null } | null
    readonly architecture: SnapshotArchitecture | null
    readonly gateDurationMs: number | null
    readonly budgets: {
      readonly assertionsCurrent: number
      readonly assertionsBaseline: number
      readonly tokensOverLimit: number
    } | null
  }

  type DevMetricState = 'measured' | 'no-sample' | 'not-run' | 'stale' | 'incomparable'

  interface DevMetricWindow {
    readonly key: string
    readonly from: string | null
    readonly to: string
  }

  interface RatioValue {
    readonly state: DevMetricState
    readonly numerator: number
    readonly denominator: number
    readonly value: number | null
  }

  interface QuantileValue {
    readonly state: DevMetricState
    readonly samples: number
    readonly p50Minutes: number | null
    readonly p90Minutes: number | null
  }

  interface DevWaitFact {
    readonly reqId: string
    readonly waitedMinutes: number
    readonly blockedReason: string
    readonly status: string
  }

  interface DevAdmissionFact {
    readonly reqId: string
    readonly requirementVersion: number
    readonly at: string
  }

  interface DevBindingFact {
    readonly reqId: string
    readonly requirementVersion: number
    readonly at: string
  }

  interface DevCandidateFact {
    readonly reqId: string
    readonly planVersion: number
    readonly candidateVersion: number
    readonly candidateSha256: string
    readonly requirementVersion: number
    readonly at: string
  }

  interface DevCommitFact {
    readonly reqId: string
    readonly planVersion: number
    readonly candidateSha256: string
    readonly at: string
  }

  interface DevAttemptFact {
    readonly reqId: string
    readonly requirementVersion: number
    readonly candidateSha256: string
    readonly attemptNumber: number
    readonly verdict: 'pass' | 'block'
    readonly failureKind: string
    readonly at: string
  }

  interface DevInterventionFact {
    readonly reqId: string
    readonly startedAt: string
    readonly endedAt: string | null
    readonly actor: string
  }

  interface DevRequirementFact {
    readonly reqId: string
    readonly status: string
    readonly blockedReason: string
    readonly createdAt: string
  }

  interface DevMetricFacts {
    readonly admissions: readonly DevAdmissionFact[]
    readonly bindings: readonly DevBindingFact[]
    readonly candidates: readonly DevCandidateFact[]
    readonly commits: readonly DevCommitFact[]
    readonly attempts: readonly DevAttemptFact[]
    readonly interventions: readonly DevInterventionFact[]
    readonly requirements: readonly DevRequirementFact[]
  }

  interface DevStartupMetric {
    readonly state: DevMetricState
    readonly started: RatioValue
    readonly waits: QuantileValue
    readonly notStarted: readonly DevWaitFact[]
  }

  interface DevCommitMetric {
    readonly state: DevMetricState
    readonly completed: RatioValue
    readonly cycle: QuantileValue
    readonly pending: readonly DevWaitFact[]
  }

  interface DevFirstPassMetric {
    readonly state: DevMetricState
    readonly passed: RatioValue
    readonly environmentBlocked: number
    readonly noResult: number
  }

  interface DevManualMetric {
    readonly state: DevMetricState
    readonly rate: RatioValue
    readonly minutes: number | null
    readonly samples: number
    readonly unknownDuration: number
    readonly requirements: readonly {
      readonly reqId: string
      readonly minutes: number | null
      readonly unknown: boolean
    }[]
  }

  interface DevMetricsView {
    readonly definitionVersion: number
    readonly window: DevMetricWindow
    readonly previous: DevMetricsView | null
    readonly startup: DevStartupMetric
    readonly commit: DevCommitMetric
    readonly firstPass: DevFirstPassMetric
    readonly manual: DevManualMetric
  }

  interface MetricsRequirement {
    readonly reqId: string
    readonly project: string
    readonly acceptedAt: string
    readonly status: string
    readonly requirementVersion: number
  }

  interface MetricsDelivery {
    readonly reqId: string
    readonly requirementVersion: number
    readonly availableAt: string
  }

  interface MetricsIntervention {
    readonly reqId: string
    readonly actor: string
    readonly reason: string
    readonly startedAt: string
    readonly endedAt: string | null
  }

  interface RequirementStanding {
    readonly reqId: string
    readonly status: string
    readonly waitedMinutes: number
  }

  interface DeliveryRateGroup {
    readonly project: string
    readonly acceptedDate: string
    readonly cutoff: string
    readonly accepted: number
    readonly delivered: number
    readonly rate: number
    readonly undelivered: readonly RequirementStanding[]
  }

  interface DeliveredDuration {
    readonly reqId: string
    readonly minutes: number
  }

  interface DurationSummary {
    readonly samples: number
    readonly medianMinutes: number | null
    readonly p90Minutes: number | null
    readonly delivered: readonly DeliveredDuration[]
    readonly pending: readonly RequirementStanding[]
  }

  interface RequirementInterventionSummary {
    readonly reqId: string
    readonly minutes: number | null
    readonly unknown: boolean
    readonly reasons: readonly string[]
  }

  interface InterventionSummary {
    readonly requirements: readonly RequirementInterventionSummary[]
    readonly totalRequirements: number
    readonly totalMinutes: number
    readonly unknownCount: number
  }

  interface DeliveryMetrics {
    readonly cutoff: string
    readonly groups: readonly DeliveryRateGroup[]
    readonly durations: DurationSummary
    readonly interventions: InterventionSummary
  }

  interface DeliveryMetricsInput {
    readonly cutoff: string
    readonly requirements: readonly MetricsRequirement[]
    readonly deliveries: readonly MetricsDelivery[]
    readonly interventions: readonly MetricsIntervention[]
  }

  interface ReliabilityRateView {
    readonly pass: number
    readonly total: number
    readonly rate: number | null
  }

  interface ReliabilitySnapshotView {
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

  interface ReliabilitySnapshotProvenance {
    readonly source: string
    readonly runId: string
    readonly workflow: string
    readonly head: string
    readonly conclusion: string
    readonly event: string
    readonly runUrl: string
    readonly runAttempt?: number
    readonly branch?: string
  }

  interface ReliabilitySnapshotEnvironment {
    readonly nodeVersion: string
    readonly platform: string
    readonly pnpmVersion: string
    readonly lockfileSha256: string
    readonly dshVersion: string
    readonly baseImageDigest: string
    readonly baseImage: string
    readonly basePinBuiltAt: string
  }

  interface ReliabilityStability {
    readonly generatedAt: string
    readonly rounds: number
    readonly seed: string
    readonly status: string
    readonly files: number
    readonly attempts: number
    readonly passed: number
    readonly failed: number
    readonly errors: number
    readonly flakyFiles: number
    readonly consistentFiles: number
    readonly flakyRate: number | null
    readonly repeatConsistency: number | null
  }

  interface ReliabilityOpsView {
    readonly opened: number
    readonly closed: number
    readonly recovered: number
    readonly unresolved: number
    readonly mttrSeconds: number | null
  }

  interface ReliabilityEventView {
    readonly kind: 'verification' | 'deployment' | 'ops'
    readonly at: string
    readonly reqId: string
    readonly title: string
    readonly detail: string
  }

  interface ReliabilityRuntimeView {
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

  type ReliabilityRuntimeCore = Omit<ReliabilityRuntimeView, 'trend' | 'recentEvents'>

  interface DispatchCount {
    readonly key: string
    readonly current: number | null
    readonly previous: number | null
  }

  interface FailureStageCount {
    readonly stage: string
    readonly current: number
    readonly previous: number
  }

  interface ArchitectureObservationView {
    readonly key: string
    readonly scope: 'commit' | 'task' | 'deployment' | 'runtime' | 'scenario' | 'experiment'
    readonly population: readonly [string, string]
    readonly status: 'missing' | 'partial' | 'measured'
    readonly state: 'missing' | 'no-applicable-samples' | 'measured'
    readonly completeness: 'missing' | 'partial' | 'complete'
    readonly sources: readonly string[]
    readonly cohort: string | null
    readonly commit: string | null
    readonly from: string | null
    readonly to: string
    readonly samples: number
    readonly exclusions: readonly { readonly reason: string; readonly count: number }[]
    readonly values: readonly {
      readonly label: readonly [string, string]
      readonly value: number | null
      readonly numerator: number | null
      readonly denominator: number
      readonly unit: 'count' | 'ratio' | 'ms' | 'seconds' | 'decimal'
    }[]
  }

  interface ArchitectureP1SeriesPoint {
    readonly commit: string
    readonly committedAt: string
    readonly moduleCount: number | null
    readonly fileCount: number
    readonly functionCount: number
    readonly sloc: number
    readonly cyclomaticSum: number
    readonly cognitiveSum: number
    readonly highComplexityCount: number
    readonly highCognitiveCount: number
    readonly hugeFunctionCount: number
    readonly maxNestingDepth: number
    readonly decouplingScore: number | null
    readonly riskActive: number | null
    readonly riskNew: number | null
  }

  interface ArchitectureP1FileRow {
    readonly path: string
    readonly layer: string | null
    readonly sloc: number
    readonly functionCount: number
    readonly classCount: number
    readonly interfaceCount: number
    readonly typeAliasCount: number
    readonly publicExports: number
    readonly cyclomaticSum: number
    readonly cyclomaticMedian: number | null
    readonly cyclomaticP90: number | null
    readonly cyclomaticP95: number | null
    readonly cyclomaticMax: number | null
    readonly cognitiveSum: number
    readonly cognitiveMedian: number | null
    readonly cognitiveP90: number | null
    readonly cognitiveP95: number | null
    readonly cognitiveMax: number | null
    readonly maxNestingDepth: number
    readonly hugeFunctionCount: number
    readonly hugeFunctionRatio: number | null
    readonly highComplexityCount: number
    readonly highComplexityRatio: number | null
    readonly highCognitiveCount: number
    readonly highCognitiveRatio: number | null
    readonly fanIn: number | null
    readonly fanOut: number | null
    readonly transitiveImpactedFiles: number | null
  }

  interface ArchitectureP1FunctionRow {
    readonly path: string
    readonly ordinal: number
    readonly name: string
    readonly kind: string
    readonly async: boolean
    readonly startLine: number
    readonly endLine: number
    readonly sloc: number
    readonly parameterCount: number
    readonly cyclomatic: number
    readonly cognitive: number
    readonly conditionalBranches: number
    readonly maxNesting: number
    readonly returnPaths: number
    readonly tryCatch: number
    readonly directCalls: number
    readonly stateMutations: number
    readonly huge: boolean
    readonly highComplexity: boolean
    readonly highCognitive: boolean
  }

  interface ArchitectureP1RiskRow {
    readonly id: string
    readonly kind: string
    readonly detectionObject: string
    readonly status: string
    readonly classification: string
    readonly confidence: { readonly min: number; readonly max: number }
    readonly condition: string
    readonly evidence: unknown
    readonly falsePositiveReasons: readonly string[]
    readonly files: readonly string[]
    readonly functions: readonly unknown[]
    readonly commits: readonly unknown[]
    readonly firstSeen: string | null
    readonly lastSeen: string | null
    readonly sustainedCommitCount: number
  }

  interface ArchitectureP1WindowView {
    readonly key: string
    readonly label: string
    readonly status: string
    readonly selectedCommitCount: number
    readonly effectiveProductionCommitCount: number | null
    readonly modifiedProductionFileCount: number | null
    readonly totalEffectiveChangeCount: number | null
    readonly missingReasons: readonly string[]
    readonly changeBreakdown: unknown
    readonly intersections: unknown
    readonly topFiles: readonly unknown[]
    readonly coChanges: readonly unknown[]
  }

  interface ArchitectureP1PropagationView {
    readonly windowKey: string
    readonly status: string
    readonly effectiveProductionCommitCount: number | null
    readonly weightSum: number | null
    readonly normalizedWeightSum: number | null
    readonly totalExposure: number | null
    readonly weightedAverageImpact: number | null
    readonly normalizedWeightedPropagationCost: number | null
    readonly normalizedDependentExposure?: number | null
    readonly topDependents?: readonly unknown[]
    readonly graph: unknown
    readonly missingReasons: readonly string[]
    readonly topExposure: readonly unknown[]
    readonly topHighFrequencyHighImpact: readonly unknown[]
  }

  interface ArchitectureP1SemanticView {
    readonly candidates?: readonly unknown[]
    readonly counts: unknown
    readonly capabilities?: readonly unknown[]
    readonly formalSummary: unknown
    readonly exploratorySummary: unknown
    readonly gaps: {
      readonly requirementsWithoutImplementationReference: number
      readonly rulesWithoutTestCoverage: number
      readonly rulesWithoutImplementation: number
      readonly staleMappingIds: number
      readonly unconfirmedMappingIds: number
      readonly unmappedProductionFiles: number
    }
    readonly diagnostics: readonly string[]
    readonly taskImpactSummary: unknown
  }

  interface ArchitectureRiskHistory {
    readonly counts: Readonly<Record<string, number>>
    readonly latest: {
      readonly new: number
      readonly resolved: number
      readonly reappeared: number
    }
    readonly instances: readonly {
      readonly id: string
      readonly object: string
      readonly kind: string
      readonly state: string
      readonly first: string | null
      readonly last: string | null
      readonly activeCommits: number
      readonly recurrences: number
      readonly leftTruncated: boolean
      readonly rightTruncated: boolean
    }[]
    readonly events: readonly {
      readonly id: string
      readonly object: string
      readonly kind: string
      readonly commit: string
      readonly state: string
      readonly reason?: string | undefined
      readonly changes: readonly {
        readonly key: string
        readonly before: number
        readonly after: number
      }[]
    }[]
  }

  interface ArchitectureAlerts {
    readonly comparable: boolean
    readonly added: number
    readonly worsened: number
    readonly reappeared: number
    readonly resolved: number
    readonly incomparable: number
    readonly items: readonly {
      readonly id: string
      readonly kind: string
      readonly object: string
      readonly state: 'new' | 'worsening' | 'reappeared'
      readonly changes: ArchitectureRiskHistory['events'][number]['changes']
    }[]
  }

  interface ArchitectureP1View {
    readonly riskAlerts?: ArchitectureAlerts
    readonly riskHistory?: ArchitectureRiskHistory | undefined
    readonly head: string | null
    readonly generatedAt: string | null
    readonly algorithmVersion: string | null
    readonly algorithms: unknown
    readonly layerOrder: readonly string[]
    readonly timingsMs: unknown
    readonly counts: unknown
    readonly series: readonly ArchitectureP1SeriesPoint[]
    readonly complexity: unknown
    readonly decoupling: unknown
    readonly riskSummary: unknown
    readonly files: readonly ArchitectureP1FileRow[]
    readonly functions: readonly ArchitectureP1FunctionRow[]
    readonly risks: readonly ArchitectureP1RiskRow[]
    readonly riskTotal: number
    readonly windows: readonly ArchitectureP1WindowView[]
    readonly propagationByWindow?: Readonly<Record<string, ArchitectureP1PropagationView | null>>
    readonly propagation: ArchitectureP1PropagationView | null
    readonly semantic: ArchitectureP1SemanticView | null
  }

  interface ArchitectureSyncView {
    readonly state: 'queued' | 'scan' | 'history' | 'publish' | 'ready' | 'failed'
    readonly head: string
    readonly total: number
    readonly complete: number
    readonly updatedAt: string
    readonly startedAt?: string
    readonly lastSuccessAt?: string
    readonly elapsedMs?: number
    readonly nextAt?: string
    readonly error?: string
    readonly cacheHits?: number
    readonly cacheTotal?: number
  }

  interface ReliabilityHistoryView {
    readonly architectureSync?: ArchitectureSyncView
    readonly architectureHead?: string
    readonly architectureObservations?: readonly ArchitectureObservationView[]
    readonly architectureP1?: ArchitectureP1View
    readonly architecture?: readonly ArchitectureCommitPoint[]
    readonly samples: readonly ReliabilitySample[]
    readonly snapshots: readonly SnapshotHistoryPoint[]
    readonly sampleLimit: number
    readonly snapshotHistoryLimit: number
  }

  interface ReliabilityMeasurement {
    readonly asOf: string
    readonly commit: string
    readonly branch: string
    readonly source: 'snapshot' | 'current'
  }

  interface ReliabilityReportView {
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

  interface VerificationFailureKind {
    readonly kind: string
    readonly count: number
  }

  interface VerificationAttemptMetrics {
    readonly attempts: number
    readonly passed: number
    readonly blocked: number
    readonly passRate: number | null
    readonly requirements: number
    readonly attemptsPerRequirement: number | null
    readonly distinctCandidates: number
    readonly repeatedAttempts: number
    readonly firstAttempt: ReliabilityRateView
    readonly firstCandidateSuccess: ReliabilityRateView
    readonly firstCandidateVerification: ReliabilityRateView
    readonly firstCandidateReview: ReliabilityRateView
    readonly firstCandidateDelivery: ReliabilityRateView
    readonly finalDeliverySuccess: ReliabilityRateView
    readonly repairSuccess: ReliabilityRateView
    readonly failureKinds: readonly VerificationFailureKind[]
  }

  interface ContainerRun {
    readonly run: string
    readonly recordedAt: string
    readonly exitCode: number
    readonly sourceSha256: string | null
    readonly evidenceSha256: string
  }

  interface TestMetricsView {
    readonly containerRuns?: readonly ContainerRun[] | null
    readonly window: {
      readonly key: string
      readonly from: string | null
      readonly to: string
    }
    readonly verification: VerificationAttemptMetrics
    readonly evidence: VerificationEvidenceMetrics
    readonly efficiency: VerificationEfficiencyMetrics
    readonly faultInjection: FaultInjectionMetrics
    readonly deliveryArchive: DeliveryArchive | null
  }

  interface FaultScenarioCoverage {
    readonly id: string
    readonly title: string
    readonly level: string | null
    readonly runs: number
    readonly lastAt: string
  }

  interface FaultInjectionMetrics {
    readonly scenarios: readonly FaultScenarioCoverage[]
    readonly totalScenarios: number
    readonly coveredScenarios: number
    readonly scenarioCoverageRate: number | null
    readonly records: number
    readonly byLevel: Readonly<Record<string, number>>
    readonly detectionRate: number | null
    readonly classificationAccuracy: number | null
    readonly recoveryCorrectRate: number | null
    readonly autoRecoverySuccessRate: number | null
    readonly duplicateSideEffects: number
    readonly consistencyAnomalies: number
    readonly recoveryP50Ms: number | null
    readonly recoveryP95Ms: number | null
    readonly recoverySamples: number
    readonly failed: number
    readonly alerts: number
    readonly humanInterventions: number
  }

  interface VerificationEvidenceMetrics {
    readonly reviewBlockRate?: {
      readonly pass: number
      readonly total: number
      readonly rate: number | null
    }
    readonly trace?: readonly {
      readonly reqId: string
      readonly attemptId: string
      readonly candidate: string
      readonly at: string
      readonly verdict: string
      readonly valid: boolean
      readonly review: string | null
      readonly reportSha256: string
      readonly required: number | null
      readonly passed: number | null
      readonly failureKind: string
    }[]

    readonly evaluatedRequirements: number
    readonly unreadableReports: number
    readonly attemptsWithReport: number
    readonly identityMismatches: number
    readonly identityMismatchFields: readonly VerificationIdentityMismatch[]
    readonly identityIncomplete: number
    readonly missingReports: number
    readonly reportHashMismatches: number
    readonly legacyReports: number
    readonly validReports: number
    readonly invalidReports: number
    readonly invalidLatestReports: number
    readonly requiredScenarios: number
    readonly requiredScenariosPassed: number
    readonly requiredScenarioRate: number | null
    readonly acceptanceCriteria: number
    readonly acceptanceCovered: number
    readonly acceptanceCoverage: number | null
    readonly positiveCovered: number
    readonly positiveCoverage: number | null
    readonly negativeCovered: number
    readonly negativeCoverage: number | null
    readonly integrityViolations: number
    readonly planChangeReasons: number
    readonly planChangesWithoutReason: number
  }

  interface VerificationIdentityMismatch {
    readonly field: string
    readonly count: number
  }

  interface DeliveryRunArchive {
    readonly run: string
    readonly main: string
    readonly startedAt: string
    readonly finishedAt: string
    readonly outcome: string
    readonly exitCode: number
    readonly requirements: number
    readonly committed: number
    readonly blocked: number
    readonly candidates: number
    readonly distinctCandidates: number
    readonly attempts: number
    readonly passedAttempts: number
    readonly blockedAttempts: number
    readonly firstAttemptPass: number
    readonly firstCandidateSuccess: number
    readonly selfUpgrade: string
    readonly durationSeconds: number
    readonly evidence: string
    readonly note: string
  }

  interface DeliveryArchiveTotals {
    readonly runs: number
    readonly passedRuns: number
    readonly failedRuns: number
    readonly invalidRuns: number
    readonly requirements: number
    readonly committed: number
    readonly blocked: number
    readonly candidates: number
    readonly distinctCandidates: number
    readonly attempts: number
    readonly passedAttempts: number
    readonly blockedAttempts: number
    readonly firstAttemptPass: number
    readonly firstCandidateSuccess: number
    readonly selfUpgradeComplete: number
    readonly selfUpgradePartial: number
    readonly totalDurationSeconds: number
  }

  interface DeliveryArchive {
    readonly generatedAt: string
    readonly source: string
    readonly runs: readonly DeliveryRunArchive[]
    readonly totals: DeliveryArchiveTotals
  }

  interface VerificationEfficiencyMetrics {
    readonly attempts: number
    readonly attemptsWithCommandStats: number
    readonly commandRecords: number
    readonly commandsExecuted: number
    readonly commandsReused: number
    readonly commandReuseRate: number | null
    readonly executedDurationMs: number
    readonly reusedOriginalDurationMs: number
    readonly wallClockSamples: number
    readonly wallClockP50Ms: number | null
    readonly wallClockP95Ms: number | null
    readonly reuseViolations: number
  }

  interface ReliabilityDashboardOptions {
    readonly repository: unknown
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
}
