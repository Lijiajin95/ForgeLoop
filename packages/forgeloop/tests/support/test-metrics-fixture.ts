const AT = '2026-12-01T08:00:00Z'
type Overrides = Record<string, unknown>

export function makeTestMetrics(overrides: Overrides = {}) {
  return {
    window: {
      key: '30d',
      from: '2026-11-01T00:00:00Z',
      to: '2026-12-01T00:00:00Z',
    },
    verification: {
      attempts: 9,
      passed: 5,
      blocked: 4,
      passRate: 55.6,
      requirements: 4,
      attemptsPerRequirement: 2.3,
      distinctCandidates: 6,
      repeatedAttempts: 3,
      firstAttempt: { pass: 2, total: 4, rate: 50 },
      firstCandidateSuccess: { pass: 1, total: 4, rate: 25 },
      firstCandidateVerification: { pass: 1, total: 4, rate: 25 },
      firstCandidateReview: { pass: 1, total: 4, rate: 25 },
      firstCandidateDelivery: { pass: 0, total: 4, rate: 0 },
      finalDeliverySuccess: { pass: 1, total: 4, rate: 25 },
      repairSuccess: { pass: 2, total: 3, rate: 66.7 },
      failureKinds: [
        { kind: 'undetermined', count: 2 },
        { kind: 'test_error', count: 2 },
      ],
    },
    evidence: makeEvidence(),
    efficiency: makeEfficiency(),
    faultInjection: makeFaultInjection(),
    deliveryArchive: makeDeliveryArchive(),
    ...overrides,
  }
}

function makeDeliveryArchive(overrides: Overrides = {}) {
  return {
    generatedAt: AT,
    source: 'reports/test-metrics/ledger/real-delivery-ledger.json',
    runs: [
      {
        run: '88',
        main: 'e060304d',
        startedAt: '2026-12-22T06:11:30.630Z',
        finishedAt: '2026-12-22T09:16:11.796Z',
        outcome: 'pass',
        exitCode: 0,
        requirements: 2,
        committed: 2,
        blocked: 0,
        candidates: 8,
        distinctCandidates: 8,
        attempts: 11,
        passedAttempts: 7,
        blockedAttempts: 4,
        firstAttemptPass: 0,
        firstCandidateSuccess: 0,
        selfUpgrade: 'complete',
        durationSeconds: 11081,
        evidence:
          'reports/docker-verification/forgeloop-verify-3faadd63/real-self-evidence/summary.raw.json',
        note: 'FL-001 → V2 → FL-002 → V3',
      },
    ],
    totals: {
      runs: 1,
      passedRuns: 1,
      failedRuns: 0,
      invalidRuns: 0,
      requirements: 2,
      committed: 2,
      blocked: 0,
      candidates: 8,
      distinctCandidates: 8,
      attempts: 11,
      passedAttempts: 7,
      blockedAttempts: 4,
      firstAttemptPass: 0,
      firstCandidateSuccess: 0,
      selfUpgradeComplete: 1,
      selfUpgradePartial: 0,
      totalDurationSeconds: 11081,
    },
    ...overrides,
  }
}

function makeFaultInjection(overrides: Overrides = {}) {
  return {
    scenarios: [
      {
        id: 'claim-crash',
        title: '任务领取后进程崩溃',
        level: 'isolated-real',
        runs: 1,
        lastAt: AT,
      },
      {
        id: 'db-failure',
        title: '数据库锁竞争、写入失败和事务中断',
        level: null,
        runs: 0,
        lastAt: '',
      },
    ],
    totalScenarios: 15,
    coveredScenarios: 1,
    scenarioCoverageRate: 6.7,
    records: 3,
    byLevel: { 'isolated-real': 3 },
    detectionRate: 66.7,
    classificationAccuracy: 50,
    recoveryCorrectRate: 33.3,
    autoRecoverySuccessRate: 33.3,
    duplicateSideEffects: 0,
    consistencyAnomalies: 0,
    recoveryP50Ms: 1200,
    recoveryP95Ms: 2400,
    recoverySamples: 2,
    failed: 1,
    alerts: 1,
    humanInterventions: 1,
    ...overrides,
  }
}

function makeEvidence(overrides: Overrides = {}) {
  return {
    evaluatedRequirements: 4,
    unreadableReports: 0,
    attemptsWithReport: 9,
    identityMismatches: 0,
    identityMismatchFields: [],
    identityIncomplete: 0,
    missingReports: 0,
    reportHashMismatches: 0,
    legacyReports: 0,
    validReports: 9,
    invalidReports: 0,
    invalidLatestReports: 0,
    requiredScenarios: 10,
    requiredScenariosPassed: 8,
    requiredScenarioRate: 80,
    acceptanceCriteria: 6,
    acceptanceCovered: 5,
    acceptanceCoverage: 83.3,
    positiveCovered: 7,
    positiveCoverage: 70,
    negativeCovered: 4,
    negativeCoverage: 40,
    integrityViolations: 0,
    planChangeReasons: 2,
    planChangesWithoutReason: 0,
    ...overrides,
  }
}

function makeEfficiency(overrides: Overrides = {}) {
  return {
    attempts: 9,
    attemptsWithCommandStats: 3,
    commandRecords: 54,
    commandsExecuted: 42,
    commandsReused: 12,
    commandReuseRate: 22.2,
    executedDurationMs: 120000,
    reusedOriginalDurationMs: 45000,
    wallClockSamples: 8,
    wallClockP50Ms: 60000,
    wallClockP95Ms: 180000,
    reuseViolations: 0,
    ...overrides,
  }
}
