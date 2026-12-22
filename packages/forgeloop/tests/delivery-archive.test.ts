import { describe, expect, it } from 'vitest'
import { summarizeDeliveryArchive, windowDeliveryArchive } from '../src/domain/delivery-archive.js'

function run(overrides: Record<string, unknown> = {}) {
  return {
    run: '1',
    main: 'abc12345',
    startedAt: '2026-12-22T00:00:00.000Z',
    finishedAt: '2026-12-22T01:00:00.000Z',
    outcome: 'pass',
    exitCode: 0,
    requirements: 2,
    committed: 2,
    blocked: 0,
    candidates: 6,
    distinctCandidates: 5,
    attempts: 6,
    passedAttempts: 5,
    blockedAttempts: 1,
    firstAttemptPass: 2,
    firstCandidateSuccess: 1,
    selfUpgrade: 'complete',
    durationSeconds: 100,
    evidence: 'e.json',
    note: 'note',
    ...overrides,
  }
}

describe('delivery archive summary', () => {
  it('sums run-level delivery facts and outcome buckets', () => {
    const summary = summarizeDeliveryArchive({
      generatedAt: '2026-12-22T20:45:00.000Z',
      source: 'audit ledger',
      runs: [
        run(),
        run({
          run: '2',
          outcome: 'invalid',
          requirements: 1,
          committed: 1,
          candidates: 1,
          distinctCandidates: 1,
          attempts: 2,
          passedAttempts: 1,
          blockedAttempts: 1,
          firstAttemptPass: 0,
          firstCandidateSuccess: 0,
          selfUpgrade: 'partial',
          durationSeconds: 50,
        }),
      ],
    })
    expect(summary).not.toBeNull()
    expect(summary?.totals).toEqual({
      runs: 2,
      passedRuns: 1,
      failedRuns: 0,
      invalidRuns: 1,
      requirements: 3,
      committed: 3,
      blocked: 0,
      candidates: 7,
      distinctCandidates: 6,
      attempts: 8,
      passedAttempts: 6,
      blockedAttempts: 2,
      firstAttemptPass: 2,
      firstCandidateSuccess: 1,
      selfUpgradeComplete: 1,
      selfUpgradePartial: 1,
      totalDurationSeconds: 150,
    })
    expect(summary?.runs[0]).toMatchObject({ run: '1', main: 'abc12345', note: 'note' })
  })

  it('returns null for malformed archives instead of inventing numbers', () => {
    expect(summarizeDeliveryArchive(null)).toBeNull()
    expect(summarizeDeliveryArchive('x')).toBeNull()
    expect(summarizeDeliveryArchive({ runs: 'no' })).toBeNull()
    expect(summarizeDeliveryArchive({ runs: [null] })).toBeNull()
    expect(summarizeDeliveryArchive({ runs: [{ run: '', main: 'abc' }] })).toBeNull()
  })

  it('defaults missing numeric fields to zero and keeps outcome text', () => {
    const summary = summarizeDeliveryArchive({
      runs: [{ run: '3', main: 'def', outcome: 'fail', selfUpgrade: 'none' }],
    })
    expect(summary?.totals.failedRuns).toBe(1)
    expect(summary?.totals.attempts).toBe(0)
    expect(summary?.runs[0]?.outcome).toBe('fail')
  })

  it('keeps only runs whose finish time belongs to the requested window', () => {
    const archive = summarizeDeliveryArchive({
      runs: [
        run({ run: 'old', finishedAt: '2026-11-01T00:00:00.000Z' }),
        run({ run: 'recent', finishedAt: '2026-12-20T00:00:00.000Z' }),
      ],
    })
    if (archive === null) throw new Error('fixture must summarize')
    const windowed = windowDeliveryArchive(
      archive,
      new Date('2026-12-01T00:00:00.000Z'),
      new Date('2026-12-31T00:00:00.000Z'),
    )
    expect(windowed.runs.map((item) => item.run)).toEqual(['recent'])
    expect(windowed.totals).toMatchObject({ runs: 1, requirements: 2, attempts: 6 })
    const all = windowDeliveryArchive(archive, null, new Date('2026-12-31T00:00:00.000Z'))
    expect(all.totals.runs).toBe(2)
  })
})
