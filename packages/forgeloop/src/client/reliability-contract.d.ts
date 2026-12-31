declare namespace ReliabilityContract {
  type ArchitectureCommitPoint = import('../domain/reliability.js').ArchitectureCommitPoint
  type ArchitectureMetricEvidence = import('../domain/reliability.js').ArchitectureMetricEvidence
  type ArchitectureObservationView =
    import('../domain/architecture-observations.js').ArchitectureObservationView
  type CoverageFailure = import('../domain/coverage.js').CoverageFailure
  type CoverageGap = import('../domain/coverage.js').CoverageGap
  type CoveragePercentages = import('../domain/coverage.js').CoveragePercentages
  type DeliveryArchive = import('../domain/delivery-archive.js').DeliveryArchive
  type DeliveryMetrics = import('../domain/delivery-metrics.js').DeliveryMetrics
  type DevMetricsView = import('../domain/dev-metrics.js').DevMetricsView
  type KeyCoverageSummary = import('../domain/reliability.js').KeyCoverageSummary
  type QuantileValue = import('../domain/dev-metrics.js').QuantileValue
  type RatioValue = import('../domain/dev-metrics.js').RatioValue
  type ReliabilityBudgets = import('../domain/reliability.js').ReliabilityBudgets
  type ReliabilityCoverage = import('../domain/reliability.js').ReliabilityCoverage
  type ReliabilityGate = import('../domain/reliability.js').ReliabilityGate
  type ReliabilityMutation = import('../domain/reliability.js').ReliabilityMutation
  type ReliabilityRate = import('../domain/reliability.js').ReliabilityRate
  type ReliabilitySample = import('../domain/reliability.js').ReliabilitySample
  type ReliabilitySnapshotEnvironment =
    import('../domain/reliability.js').ReliabilitySnapshotEnvironment
  type ReliabilitySnapshotProvenance =
    import('../domain/reliability.js').ReliabilitySnapshotProvenance
  type ReliabilityStability = import('../domain/stability.js').ReliabilityStability
  type ReliabilityTests = import('../domain/reliability.js').ReliabilityTests
  type ReliabilityWindow = string
  type SnapshotHistoryPoint = import('../domain/reliability.js').SnapshotHistoryPoint

  type ReliabilityRateView = ReliabilityRate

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

  type ArchitectureP1SeriesPoint =
    import('../domain/architecture-history-view.js').ArchitectureP1SeriesPoint

  type ArchitectureP1FileRow =
    import('../domain/architecture-history-view.js').ArchitectureP1FileRow

  type ArchitectureP1FunctionRow =
    import('../domain/architecture-history-view.js').ArchitectureP1FunctionRow

  type ArchitectureP1RiskRow = Omit<
    import('../domain/architecture-history-view.js').ArchitectureP1RiskRow,
    'commits'
  > & { readonly commits: readonly unknown[] }

  type ArchitectureP1WindowView =
    import('../domain/architecture-history-view.js').ArchitectureP1WindowView

  type ArchitectureP1PropagationView =
    import('../domain/architecture-history-view.js').ArchitectureP1PropagationView

  type ArchitectureP1SemanticView =
    import('../domain/architecture-history-view.js').ArchitectureP1SemanticView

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

  type ArchitectureP1View = Omit<
    import('../domain/architecture-history-view.js').ArchitectureP1Summary,
    'risks'
  > & {
    readonly risks: readonly ArchitectureP1RiskRow[]
    readonly riskAlerts?: ArchitectureAlerts
    readonly riskHistory?: ArchitectureRiskHistory | undefined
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

  type VerificationFailureKind = import('../domain/test-metrics-view.js').VerificationFailureKind

  type VerificationAttemptMetrics =
    import('../domain/test-metrics-view.js').VerificationAttemptMetrics

  type ContainerRun = import('../domain/test-metrics-view.js').ContainerRun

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

  type VerificationEvidenceMetrics =
    import('../domain/test-metrics-view.js').VerificationEvidenceMetrics

  type VerificationIdentityMismatch =
    import('../domain/test-metrics-view.js').VerificationIdentityMismatch

  type VerificationEfficiencyMetrics =
    import('../domain/test-metrics-view.js').VerificationEfficiencyMetrics
}
