import { describe, expect, it } from 'vitest'
import {
  computeCommitMetric,
  computeDevMetrics,
  computeFirstPassMetric,
  computeManualMetric,
  computeStartupMetric,
  quantile,
  ratio,
  type DevMetricFacts,
} from '../src/domain/dev-metrics.js'

const NOW = '2026-11-26T00:00:00.000Z'

function emptyFacts(overrides: Partial<DevMetricFacts> = {}): DevMetricFacts {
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

describe('dev metrics empty and boundary branches', () => {
  it('returns empty ratio and quantile values', () => {
    expect(ratio(0, 0)).toEqual({ state: 'no-sample', numerator: 0, denominator: 0, value: null })
    expect(ratio(0, 2)).toMatchObject({ state: 'measured', value: 0 })
    expect(quantile([])).toMatchObject({ state: 'no-sample', samples: 0 })
    expect(quantile([3, 1, 2])).toMatchObject({ p50Minutes: 2, p90Minutes: 3 })
  })

  it('treats a binding earlier than admission as not started and ignores invalid dates', () => {
    const metric = computeStartupMetric({
      facts: emptyFacts({
        admissions: [
          { reqId: 'a', requirementVersion: 1, at: '2026-11-20T10:00:00.000Z' },
          { reqId: 'b', requirementVersion: 1, at: 'not-a-date' },
        ],
        bindings: [{ reqId: 'a', requirementVersion: 1, at: '2026-11-20T09:00:00.000Z' }],
        requirements: [{ reqId: 'a', status: 'developing', blockedReason: '', createdAt: NOW }],
      }),
      from: null,
      to: NOW,
      asOf: NOW,
    })
    expect(metric.started).toMatchObject({ numerator: 0, denominator: 1 })
    expect(metric.notStarted[0]).toMatchObject({ reqId: 'a' })
  })

  it('reports not-run for commit/first-pass/manual metrics without facts', () => {
    expect(computeCommitMetric({ facts: emptyFacts(), from: null, to: NOW, asOf: NOW }).state).toBe(
      'not-run',
    )
    expect(computeFirstPassMetric({ facts: emptyFacts(), from: null, to: NOW }).state).toBe(
      'not-run',
    )
    expect(computeManualMetric({ facts: emptyFacts(), from: null, to: NOW }).state).toBe('not-run')
  })

  it('reports no-sample when facts exist outside the window', () => {
    const outside = '2026-10-01T00:00:00.000Z'
    const facts = emptyFacts({
      bindings: [{ reqId: 'a', requirementVersion: 1, at: outside }],
      requirements: [{ reqId: 'a', status: 'developing', blockedReason: '', createdAt: outside }],
      attempts: [
        {
          reqId: 'a',
          requirementVersion: 1,
          candidateSha256: 'c',
          attemptNumber: 1,
          verdict: 'pass',
          failureKind: '',
          at: outside,
        },
      ],
    })
    const from = '2026-11-01T00:00:00.000Z'
    expect(computeCommitMetric({ facts, from, to: NOW, asOf: NOW }).state).toBe('no-sample')
    expect(computeFirstPassMetric({ facts, from, to: NOW }).state).toBe('no-sample')
    expect(computeManualMetric({ facts, from, to: NOW }).state).toBe('no-sample')
  })

  it('returns no baseline entries for the all window', () => {
    const view = computeDevMetrics({
      facts: emptyFacts(),
      window: { key: 'all', from: null, to: NOW },
      asOf: NOW,
      previous: null,
    })
    expect(view.previous).toBeNull()
    expect(view.definitionVersion).toBe(1)
  })
})
