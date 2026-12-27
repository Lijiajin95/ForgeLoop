import { it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import {
  computeVerificationEvidence,
  computeVerificationEfficiency,
  computeVerificationMetrics,
  type VerificationReportFact,
} from '../src/domain/test-metrics.js'

const before = '2026-12-01T00:00:00Z'
const at = '2026-12-02T00:00:00Z'
const window = { from: null, to: new Date('2026-12-04T00:00:00Z') }
const identity = {
  reqId: 'r',
  planVersion: 1,
  requirementVersion: 2,
  candidateSha256: 'a',
  workspaceSha256: 'ws',
  attemptNumber: 1,
}
function fact(
  fields: Record<string, unknown> = {},
  overrides: Partial<VerificationReportFact> = {},
): VerificationReportFact {
  const reportJson = JSON.stringify({
    ...identity,
    attempt_id: 'id-1',
    verificationMaterialsSha256: 'a'.repeat(64),
    ...fields,
  })
  return {
    ...identity,
    attemptId: 'id-1',
    project: 'fl',
    verifiedAt: at,
    verdict: 'pass',
    failureKind: '',
    preparedStartedAt: null,
    reportJson,
    reportSha256: createHash('sha256').update(reportJson).digest('hex'),
    ...overrides,
  }
}

it('does not credit a planned control with an absent execution or wrong outcome', () => {
  const reports = [
    fact(
      {
        verificationPlan: {
          scenarios: [
            { required: true },
            {
              required: true,
              scenario: 's',
              checks: [
                { expectFailure: false },
                { label: 'missing' },
                { label: 'positive' },
                { label: 'negative', expectFailure: true },
              ],
            },
          ],
        },
        scenarios: [null, { scenario: 's', status: 'pass', commands: ['positive', 'negative'] }],
        commands: [
          { label: 'positive', exitCode: 1, aborted: false, timedOut: false },
          { label: 'negative', exitCode: 0, aborted: false, timedOut: false },
        ],
        candidateIntegrity: {
          allowedPaths: ['exact.txt'],
          changes: ['exact.txt', 'exact.txt.tmp'],
        },
      },
      { reviewedAt: at, reviewVerdict: 'pass' },
    ),
  ]
  expect(computeVerificationEvidence({ ...window, reports })).toMatchObject({
    legacyReports: 0,
    requiredScenarios: 2,
    requiredScenariosPassed: 1,
    positiveCovered: 0,
    negativeCovered: 0,
    integrityViolations: 1,
    reviewBlockRate: { total: 1, pass: 0, rate: 0 },
  })
})
it('rejects malformed material digests and does not let a late stale report mask the newest result', () => {
  const reports = [
    fact({ verificationMaterialsSha256: 'abc' }),
    fact({}, { attemptId: 'old', verifiedAt: before, reportJson: '[]' }),
    fact({}, { attemptId: 'bad-time', verifiedAt: 'broken' }),
  ]
  const evidence = computeVerificationEvidence({ ...window, reports })
  expect(evidence.identityMismatchFields).toEqual([
    { field: 'verificationMaterialsSha256', count: 1 },
  ])
  expect(evidence).toMatchObject({
    invalidLatestReports: 1,
    invalidReports: 2,
    evaluatedRequirements: 0,
  })
})
it('detects chained reuse and ignores reversed wall-clock samples', () => {
  const reports = [
    fact(
      {
        commands: [
          { bad: true },
          { label: 'c1', argv: ['x'] },
          { label: 'c2', argv: ['x'], reusedFrom: 'c1' },
          { label: 'c3', argv: ['x'], reusedFrom: 'c2' },
        ],
        commandExecution: {
          records: 3,
          executed: 1,
          reused: 2,
          executedDurationMs: 25,
          reusedOriginalDurationMs: -5,
        },
      },
      { preparedStartedAt: '2026-12-03T00:00:00Z', reviewedAt: at, reviewVerdict: 'unknown' },
    ),
  ]
  expect(computeVerificationEfficiency({ ...window, reports })).toMatchObject({
    reuseViolations: 1,
    wallClockSamples: 0,
    executedDurationMs: 25,
    reusedOriginalDurationMs: 0,
  })
  expect(computeVerificationEvidence({ ...window, reports }).reviewBlockRate?.total).toBe(0)
})
it('orders tied attempts by candidate identity and failure kinds by count then name', () => {
  const blocked = { ...identity, at, verdict: 'block' as const, failureKind: 'evidence' }
  const attempts = [
    { ...blocked, candidateSha256: 'b', verdict: 'pass' as const },
    blocked,
    { ...blocked, reqId: 'other', failureKind: 'defect' },
    { ...blocked, reqId: 'third', failureKind: 'defect' },
  ]
  const metrics = computeVerificationMetrics({
    ...window,
    facts: {
      attempts,
      candidates: [],
      commits: [],
      admissions: [],
      bindings: [],
      interventions: [],
      requirements: [],
    },
  })
  expect(metrics.firstAttempt).toEqual({ pass: 0, total: 3, rate: 0 })
  expect(metrics.failureKinds).toEqual([
    { kind: 'defect', count: 2 },
    { kind: 'evidence', count: 1 },
  ])
})
