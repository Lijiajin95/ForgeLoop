import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import type { DevMetricFacts } from '../src/domain/dev-metrics.js'
import {
  computeVerificationEfficiency,
  computeVerificationEvidence,
  computeVerificationMetrics,
  type VerificationReportFact,
} from '../src/domain/test-metrics.js'

function facts(): DevMetricFacts {
  return {
    admissions: [],
    bindings: [],
    interventions: [],
    requirements: [],
    candidates: [
      {
        reqId: 'r1',
        planVersion: 1,
        candidateVersion: 1,
        candidateSha256: 'sha1',
        requirementVersion: 1,
        at: '2026-12-01T08:00:00.000Z',
      },
      {
        reqId: 'r2',
        planVersion: 1,
        candidateVersion: 1,
        candidateSha256: 'sha2',
        requirementVersion: 1,
        at: '2026-12-01T08:00:00.000Z',
      },
    ],
    commits: [
      {
        reqId: 'r1',
        planVersion: 1,
        candidateSha256: 'sha1',
        at: '2026-12-03T00:00:00.000Z',
      },
    ],
    attempts: [
      {
        reqId: 'r1',
        requirementVersion: 1,
        candidateSha256: 'sha1',
        attemptNumber: 1,
        verdict: 'block',
        failureKind: 'undetermined',
        at: '2026-12-01T10:00:00.000Z',
      },
      {
        reqId: 'r1',
        requirementVersion: 1,
        candidateSha256: 'sha1',
        attemptNumber: 2,
        verdict: 'pass',
        failureKind: '',
        at: '2026-12-02T10:00:00.000Z',
      },
      {
        reqId: 'r2',
        requirementVersion: 1,
        candidateSha256: 'sha2',
        attemptNumber: 1,
        verdict: 'pass',
        failureKind: '',
        at: '2026-12-01T11:00:00.000Z',
      },
    ],
  }
}

describe('verification attempt metrics', () => {
  const to = new Date('2026-12-04T00:00:00.000Z')

  it('counts attempts, distinct candidates, first attempt and repair outcomes', () => {
    const metrics = computeVerificationMetrics({ facts: facts(), from: null, to })
    expect(metrics).toMatchObject({
      attempts: 3,
      passed: 2,
      blocked: 1,
      passRate: 66.7,
      requirements: 2,
      attemptsPerRequirement: 1.5,
      distinctCandidates: 2,
      repeatedAttempts: 1,
      firstAttempt: { pass: 1, total: 2, rate: 50 },
      firstCandidateSuccess: { pass: 1, total: 2, rate: 50 },
      repairSuccess: { pass: 1, total: 1, rate: 100 },
      failureKinds: [{ kind: 'undetermined', count: 1 }],
    })
  })

  it('windows attempts and only counts candidates created inside the window', () => {
    const metrics = computeVerificationMetrics({
      facts: facts(),
      from: new Date('2026-12-02T00:00:00.000Z'),
      to,
    })
    expect(metrics).toMatchObject({
      attempts: 1,
      passed: 1,
      blocked: 0,
      requirements: 1,
      distinctCandidates: 1,
      repeatedAttempts: 0,
      firstAttempt: { pass: 0, total: 1, rate: 0 },
      firstCandidateSuccess: { pass: 0, total: 0, rate: null },
      repairSuccess: { pass: 0, total: 0, rate: null },
    })
  })

  it('returns empty, not-zero semantics with no attempts', () => {
    const metrics = computeVerificationMetrics({
      facts: { ...facts(), attempts: [], candidates: [], commits: [] },
      from: null,
      to,
    })
    expect(metrics).toMatchObject({
      attempts: 0,
      passed: 0,
      blocked: 0,
      passRate: null,
      requirements: 0,
      attemptsPerRequirement: null,
      distinctCandidates: 0,
      repeatedAttempts: 0,
      firstAttempt: { pass: 0, total: 0, rate: null },
      firstCandidateSuccess: { pass: 0, total: 0, rate: null },
      repairSuccess: { pass: 0, total: 0, rate: null },
      failureKinds: [],
    })
  })

  it('does not count a commit made after the measurement point', () => {
    const late = facts()
    const metrics = computeVerificationMetrics({
      facts: late,
      from: null,
      to: new Date('2026-12-02T00:00:00.000Z'),
    })
    expect(metrics.firstCandidateSuccess).toEqual({ pass: 0, total: 2, rate: 0 })
    expect(metrics.repairSuccess).toEqual({ pass: 0, total: 1, rate: 0 })
  })

  it('groups an empty failure kind as unspecified', () => {
    const data = facts()
    const attempts = data.attempts.map((attempt) =>
      attempt.verdict === 'block' ? { ...attempt, failureKind: '' } : attempt,
    )
    const metrics = computeVerificationMetrics({ facts: { ...data, attempts }, from: null, to })
    expect(metrics.failureKinds).toEqual([{ kind: 'unspecified', count: 1 }])
  })

  it('does not treat a later-window retry as the first attempt or first candidate', () => {
    const data: DevMetricFacts = {
      ...facts(),
      candidates: [
        ...facts().candidates,
        {
          reqId: 'r1',
          planVersion: 1,
          candidateVersion: 2,
          candidateSha256: 'sha3',
          requirementVersion: 1,
          at: '2026-12-02T00:00:00.000Z',
        },
      ],
      commits: [
        {
          reqId: 'r1',
          planVersion: 1,
          candidateSha256: 'sha3',
          at: '2026-12-02T00:00:00.000Z',
        },
      ],
    }
    const metrics = computeVerificationMetrics({
      facts: data,
      from: new Date('2026-12-02T00:00:00.000Z'),
      to,
    })
    expect(metrics.attempts).toBe(1)
    expect(metrics.firstAttempt).toEqual({ pass: 0, total: 1, rate: 0 })
    expect(metrics.firstCandidateSuccess).toEqual({ pass: 0, total: 1, rate: 0 })
  })

  it('starts a new first-attempt cohort when the requirement version changes', () => {
    const data: DevMetricFacts = {
      ...facts(),
      attempts: [
        ...facts().attempts,
        {
          reqId: 'r1',
          requirementVersion: 2,
          candidateSha256: 'sha1',
          attemptNumber: 1,
          verdict: 'pass',
          failureKind: '',
          at: '2026-12-03T00:00:00.000Z',
        },
      ],
    }
    const metrics = computeVerificationMetrics({
      facts: data,
      from: new Date('2026-12-03T00:00:00.000Z'),
      to,
    })
    expect(metrics.attempts).toBe(1)
    expect(metrics.firstAttempt).toEqual({ pass: 1, total: 1, rate: 100 })
  })

  it('breaks identical-timestamp ties by attempt number and candidate sha deterministically', () => {
    const at = '2026-12-01T10:00:00.000Z'
    const ordered = {
      attempts: [
        {
          reqId: 'r1',
          requirementVersion: 1,
          candidateSha256: 'sha1',
          attemptNumber: 1,
          verdict: 'block' as const,
          failureKind: 'undetermined',
          at,
        },
        {
          reqId: 'r1',
          requirementVersion: 1,
          candidateSha256: 'sha1',
          attemptNumber: 2,
          verdict: 'pass' as const,
          failureKind: '',
          at,
        },
      ],
      candidates: [],
      commits: [],
      admissions: [],
      bindings: [],
      interventions: [],
      requirements: [],
    }
    const forward = computeVerificationMetrics({ facts: ordered, from: null, to })
    const reversed = computeVerificationMetrics({
      facts: { ...ordered, attempts: [...ordered.attempts].reverse() },
      from: null,
      to,
    })
    expect(forward.firstAttempt).toEqual({ pass: 0, total: 1, rate: 0 })
    expect(reversed.firstAttempt).toEqual(forward.firstAttempt)
  })
})

function reportFact(input: {
  attemptId: string
  reqId?: string
  attemptNumber?: number
  candidateSha256?: string
  requirementVersion?: number
  verifiedAt?: string
  preparedStartedAt?: string | null
  workspaceSha256?: string
  reportSha256?: string
  project?: string
  json: unknown
}): VerificationReportFact {
  const reportJson = typeof input.json === 'string' ? input.json : JSON.stringify(input.json)
  return {
    attemptId: input.attemptId,
    reqId: input.reqId ?? 'r1',
    planVersion: 1,
    candidateSha256: input.candidateSha256 ?? 'sha1',
    attemptNumber: input.attemptNumber ?? 1,
    requirementVersion: input.requirementVersion ?? 1,
    verdict: 'block',
    failureKind: 'undetermined',
    reportJson,
    verifiedAt: input.verifiedAt ?? '2026-12-01T00:00:00.000Z',
    preparedStartedAt: input.preparedStartedAt ?? null,
    workspaceSha256: input.workspaceSha256 ?? 'ws1',
    reportSha256: input.reportSha256 ?? createHash('sha256').update(reportJson).digest('hex'),
    project: input.project ?? 'forgeloop',
  }
}

function reportJson(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    reqId: 'r1',
    planVersion: 1,
    candidateSha256: 'sha1',
    requirementVersion: 1,
    attemptNumber: 1,
    workspaceSha256: 'ws1',
    verificationPlan: {
      scenarios: [
        {
          scenario: 's1',
          required: true,
          acceptanceIds: ['AC-1'],
          checks: [
            { label: 'p1', expectFailure: false },
            { label: 'n1', expectFailure: true },
          ],
        },
        {
          scenario: 's2',
          required: true,
          acceptanceIds: ['AC-2'],
          checks: [{ label: 'p2', expectFailure: false }],
        },
        { scenario: 's3', required: false, checks: [] },
      ],
      changeReason: 'first plan',
    },
    commands: [
      { label: 'p1', exitCode: 0, aborted: false, timedOut: false },
      { label: 'n1', exitCode: 1, aborted: false, timedOut: false },
    ],
    scenarios: [
      { scenario: 's1', status: 'pass', commands: ['p1', 'n1'] },
      { scenario: 's2', status: 'fail' },
      { scenario: 's3', status: 'pass' },
    ],
    acceptanceItems: ['AC-1', 'AC-2', 'AC-3'],
    candidateIntegrity: { changes: ['verification/a.ts'], allowedPaths: ['verification/'] },
    ...overrides,
  }
}

describe('verification evidence metrics', () => {
  const to = new Date('2026-12-04T00:00:00.000Z')

  it('counts required scenario, acceptance, positive and negative control coverage', () => {
    const evidence = computeVerificationEvidence({
      reports: [reportFact({ attemptId: 'a1', json: reportJson() })],
      from: null,
      to,
    })
    expect(evidence).toMatchObject({
      evaluatedRequirements: 1,
      requirementsToEvaluate: 1,
      unreadableReports: 0,
      attemptsWithReport: 1,
      identityMismatches: 0,
      missingReportDigests: 0,
      legacyReports: 1,
      requiredScenarios: 2,
      requiredScenariosPassed: 1,
      requiredScenarioRate: 50,
      acceptanceCriteria: 3,
      acceptanceCovered: 1,
      acceptanceCoverage: 33.3,
      positiveCovered: 1,
      positiveCoverage: 50,
      negativeCovered: 1,
      negativeCoverage: 50,
      integrityViolations: 0,
      planChangeReasons: 0,
      planChangesWithoutReason: 0,
    })
  })

  it('links only valid passed attempts to a timely review and withholds unexecuted controls', () => {
    const fact = reportFact({ attemptId: 'a1', json: reportJson({ commands: [] }) })
    const reviewed = {
      ...fact,
      verdict: 'pass' as const,
      reviewedAt: '2026-12-02T00:00:00.000Z',
      reviewVerdict: 'block' as const,
    }
    const evidence = computeVerificationEvidence({ reports: [reviewed], from: null, to })
    expect(evidence.negativeCovered).toBe(0)
    expect(evidence.reviewBlockRate).toEqual({ pass: 1, total: 1, rate: 100 })
    expect(evidence.trace?.[0]).toMatchObject({ attemptId: 'a1', review: 'block', valid: true })
    const invalid = computeVerificationEvidence({
      reports: [{ ...reviewed, reportSha256: 'bad' }],
      from: null,
      to,
    })
    expect(invalid.reviewBlockRate?.total).toBe(0)
    expect(invalid.trace?.[0]).toMatchObject({ valid: false, review: null })
    const future = computeVerificationEvidence({
      reports: [{ ...reviewed, reviewedAt: '2026-12-05T00:00:00Z' }],
      from: null,
      to,
    })
    expect(future.reviewBlockRate?.total).toBe(0)
  })

  it('flags report identity mismatch and a change outside allowed paths', () => {
    const evidence = computeVerificationEvidence({
      reports: [
        reportFact({
          attemptId: 'a1',
          json: reportJson({
            candidateSha256: 'other-sha',
            candidateIntegrity: {
              changes: ['verification/a.ts', 'src/runtime/service.ts'],
              allowedPaths: ['verification/'],
            },
          }),
        }),
      ],
      from: null,
      to,
    })
    expect(evidence.identityMismatches).toBe(1)
    expect(evidence.evaluatedRequirements).toBe(0)
    expect(evidence.integrityViolations).toBe(0)
  })

  it('excludes every coverage contribution from an identity-mismatched report', () => {
    const tampered: readonly (readonly [string, Record<string, unknown>])[] = [
      ['reqId', { reqId: 'other-requirement' }],
      ['planVersion', { planVersion: 99 }],
      ['requirementVersion', { requirementVersion: 99 }],
      ['candidateSha256', { candidateSha256: 'other-sha' }],
      ['attemptNumber', { attemptNumber: 99 }],
      ['workspaceSha256', { workspaceSha256: 'other-workspace' }],
      ['attemptId', { attemptId: 'other-attempt' }],
      ['project', { project: 'other-project' }],
    ]
    for (const [field, patch] of tampered) {
      const evidence = computeVerificationEvidence({
        reports: [reportFact({ attemptId: 'a1', json: reportJson(patch) })],
        from: null,
        to,
      })
      expect(evidence.evaluatedRequirements, field).toBe(0)
      expect(evidence.validReports, field).toBe(0)
      expect(evidence.invalidReports, field).toBe(1)
      expect(evidence.identityMismatches, field).toBe(1)
      expect(evidence.identityMismatchFields, field).toEqual([{ field, count: 1 }])
      expect(evidence.requiredScenarios, field).toBe(0)
      expect(evidence.requiredScenarioRate, field).toBeNull()
      expect(evidence.acceptanceCoverage, field).toBeNull()
      expect(evidence.positiveCoverage, field).toBeNull()
      expect(evidence.negativeCoverage, field).toBeNull()
    }
  })

  it('rejects a report whose bytes do not match the stored report sha256', () => {
    const evidence = computeVerificationEvidence({
      reports: [reportFact({ attemptId: 'a1', json: reportJson(), reportSha256: 'deadbeef' })],
      from: null,
      to,
    })
    expect(evidence.reportHashMismatches).toBe(1)
    expect(evidence.validReports).toBe(0)
    expect(evidence.evaluatedRequirements).toBe(0)
    expect(evidence.requiredScenarioRate).toBeNull()
  })

  it('counts a report missing core identity fields separately from zero coverage', () => {
    const incomplete = { ...reportJson() }
    delete incomplete['reqId']
    const evidence = computeVerificationEvidence({
      reports: [reportFact({ attemptId: 'a1', json: incomplete })],
      from: null,
      to,
    })
    expect(evidence.identityIncomplete).toBe(1)
    expect(evidence.validReports).toBe(0)
    expect(evidence.evaluatedRequirements).toBe(0)
    expect(evidence.requiredScenarioRate).toBeNull()
  })

  it('does not fall back to an earlier valid report when the latest attempt is invalid', () => {
    const evidence = computeVerificationEvidence({
      reports: [
        reportFact({ attemptId: 'a1', json: reportJson(), verifiedAt: '2026-12-01T00:00:00.000Z' }),
        reportFact({
          attemptId: 'a2',
          attemptNumber: 2,
          json: reportJson({ candidateSha256: 'other-sha' }),
          verifiedAt: '2026-12-02T00:00:00.000Z',
        }),
      ],
      from: null,
      to,
    })
    expect(evidence.validReports).toBe(1)
    expect(evidence.invalidReports).toBe(1)
    expect(evidence.invalidLatestReports).toBe(1)
    expect(evidence.evaluatedRequirements).toBe(0)
    expect(evidence.requiredScenarios).toBe(0)
    expect(evidence.requiredScenarioRate).toBeNull()
  })
})

describe('verification evidence completeness', () => {
  const to = new Date('2026-12-04T00:00:00.000Z')

  it('counts blank reports and withholds coverage from reports without a stored digest', () => {
    const missing = computeVerificationEvidence({
      reports: [reportFact({ attemptId: 'a1', json: '' })],
      from: null,
      to,
    })
    expect(missing.missingReports).toBe(1)
    expect(missing.unreadableReports).toBe(0)
    expect(missing.invalidReports).toBe(1)
    expect(missing.evaluatedRequirements).toBe(0)

    const report = reportFact({
      attemptId: 'a1',
      json: reportJson({ attemptId: 'a1' }),
      reportSha256: '',
    })
    const legacy = computeVerificationEvidence({
      reports: [report],
      from: null,
      to,
    })
    expect(legacy).toMatchObject({
      missingReports: 0,
      missingReportDigests: 1,
      reportHashMismatches: 0,
      identityIncomplete: 0,
      legacyReports: 1,
      validReports: 0,
      invalidReports: 1,
      invalidLatestReports: 1,
      evaluatedRequirements: 0,
      requirementsToEvaluate: 1,
      requiredScenarioRate: null,
      trace: [{ attemptId: 'a1', valid: false, required: null, passed: null }],
    })
    const recovered = computeVerificationEvidence({
      reports: [
        report,
        reportFact({
          attemptId: 'a2',
          attemptNumber: 2,
          json: reportJson({ attemptId: 'a2', attemptNumber: 2 }),
          verifiedAt: '2026-12-02T00:00:00.000Z',
        }),
      ],
      from: null,
      to,
    })
    expect(recovered).toMatchObject({
      validReports: 1,
      invalidReports: 1,
      invalidLatestReports: 0,
      evaluatedRequirements: 1,
      requirementsToEvaluate: 1,
      requiredScenarioRate: 50,
    })
  })

  it('counts a plan change with and without a change reason', () => {
    const first = reportJson()
    const changed = reportJson({
      attemptNumber: 2,
      verificationPlan: {
        scenarios: [
          {
            scenario: 's1',
            required: true,
            checks: [{ label: 'p1', expectFailure: false }],
          },
        ],
      },
    })
    const withoutReason = computeVerificationEvidence({
      reports: [
        reportFact({
          attemptId: 'a1',
          json: first,
          verifiedAt: '2026-12-01T00:00:00.000Z',
        }),
        reportFact({
          attemptId: 'a2',
          attemptNumber: 2,
          json: changed,
          verifiedAt: '2026-12-02T00:00:00.000Z',
        }),
      ],
      from: null,
      to,
    })
    expect(withoutReason.planChangesWithoutReason).toBe(1)
    expect(withoutReason.planChangeReasons).toBe(0)
    const changedPlan = {
      scenarios: [
        {
          scenario: 's1',
          required: true,
          checks: [{ label: 'p1', expectFailure: false }],
        },
      ],
      changeReason: 'previous plan missed the boundary case',
    }
    const withReason = computeVerificationEvidence({
      reports: [
        reportFact({ attemptId: 'a1', json: first }),
        reportFact({
          attemptId: 'a2',
          attemptNumber: 2,
          json: reportJson({ attemptNumber: 2, verificationPlan: changedPlan }),
          verifiedAt: '2026-12-02T00:00:00.000Z',
        }),
      ],
      from: null,
      to,
    })
    expect(withReason.planChangeReasons).toBe(1)
    expect(withReason.planChangesWithoutReason).toBe(0)

    const unanchored = computeVerificationEvidence({
      reports: [
        reportFact({ attemptId: 'a1', json: first }),
        reportFact({
          attemptId: 'a2',
          attemptNumber: 2,
          json: reportJson({ attemptNumber: 2, verificationPlan: changedPlan }),
          reportSha256: '',
        }),
      ],
      from: null,
      to,
    })
    expect(unanchored.planChangeReasons).toBe(0)
    expect(unanchored.planChangesWithoutReason).toBe(0)
  })

  it('uses the latest attempt per requirement and reports unreadable latest reports', () => {
    const evidence = computeVerificationEvidence({
      reports: [
        reportFact({ attemptId: 'a1', json: reportJson() }),
        reportFact({
          attemptId: 'a2',
          attemptNumber: 2,
          json: reportJson({ acceptanceItems: ['AC-1'], attemptNumber: 2 }),
          verifiedAt: '2026-12-02T00:00:00.000Z',
        }),
        reportFact({
          attemptId: 'a3',
          reqId: 'r2',
          json: '{not-json',
          verifiedAt: '2026-12-03T00:00:00.000Z',
        }),
      ],
      from: null,
      to,
    })
    expect(evidence.evaluatedRequirements).toBe(1)
    expect(evidence.attemptsWithReport).toBe(2)
    expect(evidence.unreadableReports).toBe(1)
    expect(evidence.acceptanceCriteria).toBe(1)
    expect(evidence).toMatchObject({
      requirementsToEvaluate: 2,
      invalidLatestReports: 1,
      requiredScenarios: 2,
      requiredScenariosPassed: 1,
      requiredScenarioRate: null,
      acceptanceCovered: 1,
      acceptanceCoverage: null,
      positiveCoverage: null,
      negativeCoverage: null,
    })
  })
})

describe('verification efficiency metrics', () => {
  const to = new Date('2026-12-04T00:00:00.000Z')

  it.each(['invalid', '', '   '])(
    'rejects command statistics with a missing or invalid report digest (%j)',
    (reportSha256) => {
      const json = reportJson({
        commandExecution: {
          records: 1,
          executed: 1,
          reused: 0,
          executedDurationMs: 100,
          reusedOriginalDurationMs: 0,
        },
      })
      const reports = [
        reportFact({
          attemptId: 'a1',
          json,
          reportSha256,
          preparedStartedAt: '2026-11-30T23:59:59Z',
        }),
      ]
      expect(computeVerificationEfficiency({ reports, from: null, to })).toMatchObject({
        attempts: 1,
        attemptsWithCommandStats: 0,
        commandsExecuted: 0,
        executedDurationMs: 0,
        wallClockSamples: 1,
        wallClockP50Ms: 1000,
      })
    },
  )

  it('sums command records, executions, reuse and wall-clock durations independently', () => {
    const json = reportJson({
      commandExecution: {
        records: 5,
        executed: 3,
        reused: 2,
        executedDurationMs: 1000,
        reusedOriginalDurationMs: 2500,
      },
      commands: [
        { label: 'a', argv: ['x'] },
        { label: 'b', argv: ['x'], reusedFrom: 'a' },
        { label: 'c', argv: ['x'], reusedFrom: 'a' },
      ],
    })
    const efficiency = computeVerificationEfficiency({
      reports: [
        reportFact({
          attemptId: 'a1',
          json,
          preparedStartedAt: '2026-12-01T00:00:00.000Z',
          verifiedAt: '2026-12-01T00:01:00.000Z',
        }),
        reportFact({
          attemptId: 'a2',
          attemptNumber: 2,
          json: reportJson(),
          preparedStartedAt: '2026-12-02T00:00:00.000Z',
          verifiedAt: '2026-12-02T00:02:00.000Z',
        }),
      ],
      from: null,
      to,
    })
    expect(efficiency).toMatchObject({
      attempts: 2,
      attemptsWithCommandStats: 1,
      commandRecords: 5,
      commandsExecuted: 3,
      commandsReused: 2,
      commandReuseRate: 40,
      executedDurationMs: 1000,
      reusedOriginalDurationMs: 2500,
      wallClockSamples: 2,
      wallClockP50Ms: 60000,
      wallClockP95Ms: 120000,
      reuseViolations: 0,
    })
  })

  it('counts a reused command whose source is missing or has a different argv', () => {
    const json = reportJson({
      commandExecution: {
        records: 2,
        executed: 1,
        reused: 1,
        executedDurationMs: 1,
        reusedOriginalDurationMs: 2,
      },
      commands: [
        { label: 'a', argv: ['x'] },
        { label: 'b', argv: ['different'], reusedFrom: 'a' },
        { label: 'c', argv: ['y'], reusedFrom: 'missing' },
      ],
    })
    const efficiency = computeVerificationEfficiency({
      reports: [reportFact({ attemptId: 'a1', json })],
      from: null,
      to,
    })
    expect(efficiency.reuseViolations).toBe(2)
  })

  it('returns null rates and quantiles when no attempt has command stats', () => {
    const efficiency = computeVerificationEfficiency({
      reports: [reportFact({ attemptId: 'a1', json: reportJson() })],
      from: null,
      to,
    })
    expect(efficiency).toMatchObject({
      attemptsWithCommandStats: 0,
      commandReuseRate: null,
      wallClockSamples: 0,
      wallClockP50Ms: null,
      wallClockP95Ms: null,
    })
  })
})

describe('first candidate outcome funnel', () => {
  const to = new Date('2026-12-04T00:00:00.000Z')
  const reviews = [
    {
      reqId: 'r1',
      planVersion: 1,
      candidateSha256: 'sha1',
      verdict: 'pass' as const,
      reviewedAt: '2026-12-02T12:00:00.000Z',
    },
    {
      reqId: 'r2',
      planVersion: 1,
      candidateSha256: 'sha2',
      verdict: 'block' as const,
      reviewedAt: '2026-12-02T12:00:00.000Z',
    },
  ]
  const deliveries = [
    {
      reqId: 'r1',
      requirementVersion: 1,
      candidateSha256: 'sha1',
      availableAt: '2026-12-03T12:00:00.000Z',
    },
  ]

  it('separates verification, review, commit, candidate delivery and final delivery', () => {
    const metrics = computeVerificationMetrics({
      facts: facts(),
      from: null,
      to,
      reviews,
      deliveries,
    })
    expect(metrics.firstCandidateVerification).toEqual({ pass: 2, total: 2, rate: 100 })
    expect(metrics.firstCandidateReview).toEqual({ pass: 1, total: 2, rate: 50 })
    expect(metrics.firstCandidateSuccess).toEqual({ pass: 1, total: 2, rate: 50 })
    expect(metrics.firstCandidateDelivery).toEqual({ pass: 1, total: 2, rate: 50 })
    expect(metrics.finalDeliverySuccess).toEqual({ pass: 1, total: 2, rate: 50 })
  })

  it('ignores deliveries for another candidate or after the measurement point', () => {
    const metrics = computeVerificationMetrics({
      facts: facts(),
      from: null,
      to,
      reviews,
      deliveries: [
        {
          reqId: 'r1',
          requirementVersion: 1,
          candidateSha256: 'other-sha',
          availableAt: '2026-12-02T00:00:00.000Z',
        },
        {
          reqId: 'r2',
          requirementVersion: 1,
          candidateSha256: 'sha2',
          availableAt: '2026-12-05T00:00:00.000Z',
        },
      ],
    })
    expect(metrics.firstCandidateDelivery).toEqual({ pass: 0, total: 2, rate: 0 })
    expect(metrics.finalDeliverySuccess).toEqual({ pass: 0, total: 2, rate: 0 })
  })
})
