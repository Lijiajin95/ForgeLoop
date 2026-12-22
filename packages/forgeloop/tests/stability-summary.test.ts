import { describe, expect, it } from 'vitest'
import { parseStabilitySummary, summarizeStability } from '../src/domain/stability.js'

describe('stability summary', () => {
  const raw = {
    generatedAt: '2026-12-10T17:01:43.567Z',
    rounds: 3,
    seed: 20261103,
    status: 'FAIL',
    tests: [
      {
        file: 'a.test.ts',
        attempts: [{ status: 'pass' }, { status: 'pass' }],
      },
      {
        file: 'b.test.ts',
        attempts: [{ status: 'pass' }, { status: 'fail' }],
      },
      {
        file: 'c.test.ts',
        attempts: [{ status: 'pass' }, { status: 'error' }],
      },
      {
        file: 'd.test.ts',
        attempts: [{ status: 'pass' }, { status: 'pass' }],
      },
    ],
  }

  it('derives flaky and repeat-consistency rates from repeated attempts', () => {
    expect(summarizeStability(raw)).toEqual({
      generatedAt: '2026-12-10T17:01:43.567Z',
      rounds: 3,
      seed: '20261103',
      status: 'FAIL',
      files: 4,
      attempts: 8,
      passed: 6,
      failed: 1,
      errors: 1,
      flakyFiles: 1,
      consistentFiles: 2,
      flakyRate: 25,
      repeatConsistency: 50,
    })
  })

  it('returns null for missing or malformed stability data', () => {
    expect(summarizeStability(null)).toBeNull()
    expect(summarizeStability('none')).toBeNull()
    expect(summarizeStability({})).toMatchObject({ files: 0, attempts: 0, flakyRate: null })
  })

  it('round-trips a stored summary and rejects malformed summaries', () => {
    const summary = summarizeStability(raw)
    expect(summary).not.toBeNull()
    expect(parseStabilitySummary(summary)).toEqual(summary)
    expect(parseStabilitySummary({ ...summary, files: 'four' })).toBeNull()
    expect(parseStabilitySummary({ ...summary, flakyRate: 'x' })).toBeNull()
    expect(parseStabilitySummary(null)).toBeNull()
  })
})
