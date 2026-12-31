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
    readonly testCoverage?: readonly unknown[]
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
}
