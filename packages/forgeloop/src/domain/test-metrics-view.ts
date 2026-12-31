import type { ReliabilityRate } from './reliability.js'

export interface TestMetricsWindow {
  readonly key: string
  readonly from: string | null
  readonly to: string
}

export interface VerificationFailureKind {
  readonly kind: string
  readonly count: number
}

export interface VerificationAttemptMetrics {
  readonly attempts: number
  readonly passed: number
  readonly blocked: number
  readonly passRate: number | null
  readonly requirements: number
  readonly attemptsPerRequirement: number | null
  readonly distinctCandidates: number
  readonly repeatedAttempts: number
  readonly firstAttempt: ReliabilityRate
  readonly firstCandidateSuccess: ReliabilityRate
  readonly firstCandidateVerification: ReliabilityRate
  readonly firstCandidateReview: ReliabilityRate
  readonly firstCandidateDelivery: ReliabilityRate
  readonly finalDeliverySuccess: ReliabilityRate
  readonly repairSuccess: ReliabilityRate
  readonly failureKinds: readonly VerificationFailureKind[]
}

export interface ContainerRun {
  readonly run: string
  readonly recordedAt: string
  readonly exitCode: number
  readonly sourceSha256: string | null
  readonly evidenceSha256: string
}

export interface VerificationEvidenceMetrics {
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

export interface VerificationIdentityMismatch {
  readonly field: string
  readonly count: number
}

export interface VerificationEfficiencyMetrics {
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
