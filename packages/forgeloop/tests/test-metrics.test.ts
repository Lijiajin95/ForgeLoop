import { describe, expect, it } from 'vitest'
import type { DevMetricFacts } from '../src/domain/dev-metrics.js'
import { computeVerificationMetrics } from '../src/domain/test-metrics.js'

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
      firstAttempt: { pass: 1, total: 1, rate: 100 },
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
})
