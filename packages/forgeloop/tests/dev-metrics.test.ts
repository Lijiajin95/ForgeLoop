import { describe, expect, it } from 'vitest'
import {
  computeCommitMetric,
  computeDevMetrics,
  computeFirstPassMetric,
  computeManualMetric,
  computeStartupMetric,
  previousWindow,
  type DevMetricFacts,
} from '../src/domain/dev-metrics.js'

const T = (iso: string): string => (iso.length === 13 ? `${iso}:00:00.000Z` : `${iso}:00.000Z`)
const BASE = '2026-11-20T00'

function facts(overrides: Partial<DevMetricFacts> = {}): DevMetricFacts {
  return {
    admissions: [],
    bindings: [],
    candidates: [],
    commits: [],
    attempts: [],
    interventions: [],
    requirements: [],
    ...overrides,
  }
}

describe('dev startup metric', () => {
  it('keeps admitted requirements that never started in the denominator and lists waiting time', () => {
    const metric = computeStartupMetric({
      facts: facts({
        admissions: [
          { reqId: 'a', requirementVersion: 1, at: T(`${BASE}:01`) },
          { reqId: 'b', requirementVersion: 1, at: T(`${BASE}:02`) },
        ],
        bindings: [{ reqId: 'a', requirementVersion: 1, at: T(`${BASE}:11`) }],
        requirements: [
          { reqId: 'a', status: 'developing', blockedReason: '', createdAt: T(`${BASE}:00`) },
          {
            reqId: 'b',
            status: 'blocked',
            blockedReason: '等待研发会话',
            createdAt: T(`${BASE}:00`),
          },
        ],
      }),
      from: null,
      to: T('2026-11-21T00'),
      asOf: T('2026-11-21T00'),
    })

    expect(metric.started).toMatchObject({ numerator: 1, denominator: 2, value: 0.5 })
    expect(metric.waits).toMatchObject({ samples: 1, p50Minutes: 10, p90Minutes: 10 })
    expect(metric.notStarted).toEqual([
      expect.objectContaining({ reqId: 'b', blockedReason: '等待研发会话' }),
    ])
  })

  it('reports not-run without any admission facts and no-sample for an empty window', () => {
    expect(
      computeStartupMetric({
        facts: facts(),
        from: null,
        to: T('2026-11-21T00'),
        asOf: T('2026-11-21T00'),
      }).state,
    ).toBe('not-run')
    expect(
      computeStartupMetric({
        facts: facts({
          admissions: [{ reqId: 'a', requirementVersion: 1, at: T('2026-11-19T00:01') }],
        }),
        from: T('2026-11-20T00'),
        to: T('2026-11-21T00'),
        asOf: T('2026-11-21T00'),
      }).state,
    ).toBe('no-sample')
  })
})

describe('dev commit metric', () => {
  const binding = { reqId: 'a', requirementVersion: 2, at: T(`${BASE}:10`) }
  const candidate = {
    reqId: 'a',
    planVersion: 1,
    candidateVersion: 1,
    candidateSha256: 'c1',
    requirementVersion: 2,
    at: T(`${BASE}:20`),
  }
  const commit = {
    reqId: 'a',
    planVersion: 1,
    candidateSha256: 'c1',
    at: T(`${BASE}:30`),
  }

  it('counts a commit only for a candidate of the same requirement version', () => {
    const metric = computeCommitMetric({
      facts: facts({
        bindings: [binding],
        candidates: [{ ...candidate, requirementVersion: 1 }],
        commits: [commit],
      }),
      from: null,
      to: T('2026-11-21T00'),
      asOf: T('2026-11-21T00'),
    })

    expect(metric.completed).toMatchObject({ numerator: 0, denominator: 1, value: 0 })
    expect(metric.pending.map((item) => item.reqId)).toEqual(['a'])
  })

  it('does not count a stale candidate once a newer candidate exists before the commit', () => {
    const metric = computeCommitMetric({
      facts: facts({
        bindings: [binding],
        candidates: [
          candidate,
          { ...candidate, candidateVersion: 2, candidateSha256: 'c2', at: T(`${BASE}:25`) },
        ],
        commits: [commit],
      }),
      from: null,
      to: T('2026-11-21T00'),
      asOf: T('2026-11-21T00'),
    })

    expect(metric.completed.numerator).toBe(0)
  })

  it('keeps running requirements in the denominator when the commit is still pending', () => {
    const metric = computeCommitMetric({
      facts: facts({
        bindings: [binding, { reqId: 'b', requirementVersion: 1, at: T(`${BASE}:12`) }],
        candidates: [candidate],
        commits: [commit],
        requirements: [
          { reqId: 'b', status: 'blocked', blockedReason: '测试阻断', createdAt: T(`${BASE}:00`) },
        ],
      }),
      from: null,
      to: T('2026-11-21T00'),
      asOf: T('2026-11-21T01'),
    })

    expect(metric.completed).toMatchObject({ numerator: 1, denominator: 2 })
    expect(metric.cycle).toMatchObject({ samples: 1, p50Minutes: 20 })
    expect(metric.pending).toEqual([
      expect.objectContaining({ reqId: 'b', blockedReason: '测试阻断' }),
    ])
  })
})

describe('first-pass verification metric', () => {
  it('keeps the earliest result even when the same candidate passes on a later attempt', () => {
    const metric = computeFirstPassMetric({
      facts: facts({
        attempts: [
          {
            reqId: 'a',
            requirementVersion: 1,
            candidateSha256: 'c1',
            attemptNumber: 1,
            verdict: 'block',
            failureKind: 'test',
            at: T(`${BASE}:01`),
          },
          {
            reqId: 'a',
            requirementVersion: 1,
            candidateSha256: 'c1',
            attemptNumber: 2,
            verdict: 'pass',
            failureKind: '',
            at: T(`${BASE}:02`),
          },
        ],
      }),
      from: null,
      to: T('2026-11-21T00'),
    })

    expect(metric.passed).toMatchObject({ numerator: 0, denominator: 1, value: 0 })
  })

  it('classifies environment blocks separately and counts requirements without results', () => {
    const metric = computeFirstPassMetric({
      facts: facts({
        attempts: [
          {
            reqId: 'a',
            requirementVersion: 1,
            candidateSha256: 'c1',
            attemptNumber: 1,
            verdict: 'block',
            failureKind: 'environment',
            at: T(`${BASE}:01`),
          },
        ],
        requirements: [
          { reqId: 'a', status: 'blocked', blockedReason: '', createdAt: T(`${BASE}:00`) },
          { reqId: 'b', status: 'developing', blockedReason: '', createdAt: T(`${BASE}:00`) },
        ],
      }),
      from: null,
      to: T('2026-11-21T00'),
    })

    expect(metric.environmentBlocked).toBe(1)
    expect(metric.noResult).toBe(1)
    expect(metric.passed.denominator).toBe(1)
  })
})

describe('manual intervention metric', () => {
  it('merges overlapping intervals per requirement and counts unknown durations', () => {
    const metric = computeManualMetric({
      facts: facts({
        requirements: [
          { reqId: 'a', status: 'developing', blockedReason: '', createdAt: T(`${BASE}:00`) },
          { reqId: 'b', status: 'developing', blockedReason: '', createdAt: T(`${BASE}:00`) },
        ],
        interventions: [
          { reqId: 'a', startedAt: T(`${BASE}:10`), endedAt: T(`${BASE}:20`), actor: 'owner' },
          { reqId: 'a', startedAt: T(`${BASE}:15`), endedAt: T(`${BASE}:25`), actor: 'owner' },
          { reqId: 'b', startedAt: T(`${BASE}:30`), endedAt: null, actor: 'owner' },
        ],
      }),
      from: null,
      to: T('2026-11-21T00'),
    })

    expect(metric.rate).toMatchObject({ numerator: 2, denominator: 2, value: 1 })
    expect(metric.minutes).toBe(15)
    expect(metric.samples).toBe(1)
    expect(metric.unknownDuration).toBe(1)
  })
})

describe('window comparison', () => {
  it('splits adjacent windows at the boundary so each event belongs to exactly one', () => {
    const boundary = T('2026-11-20T00')
    const current = computeStartupMetric({
      facts: facts({
        admissions: [{ reqId: 'edge', requirementVersion: 1, at: boundary }],
        bindings: [{ reqId: 'edge', requirementVersion: 1, at: boundary }],
      }),
      from: boundary,
      to: T('2026-11-21T00'),
      asOf: T('2026-11-21T00'),
    })
    const previous = previousWindow({ from: boundary, to: T('2026-11-21T00') })
    expect(previous).toEqual({ from: T('2026-11-19T00'), to: boundary })
    const earlier = computeStartupMetric({
      facts: facts({
        admissions: [{ reqId: 'edge', requirementVersion: 1, at: boundary }],
        bindings: [{ reqId: 'edge', requirementVersion: 1, at: boundary }],
      }),
      from: previous?.from ?? null,
      to: previous?.to ?? boundary,
      asOf: boundary,
    })
    expect(current.started).toMatchObject({ numerator: 1, denominator: 1 })
    expect(earlier.started).toMatchObject({ numerator: 0, denominator: 0 })
  })

  it('computes a previous window for limited windows only', () => {
    expect(previousWindow({ from: null, to: T('2026-11-21T00') })).toBeNull()
    const view = computeDevMetrics({
      facts: facts(),
      window: { key: '7d', from: T('2026-11-14T00'), to: T('2026-11-21T00') },
      asOf: T('2026-11-21T00'),
      previous: previousWindow({ from: T('2026-11-14T00'), to: T('2026-11-21T00') }),
    })
    expect(view.previous).not.toBeNull()
    expect(view.previous?.window.key).toBe('7d-previous')
  })
})
