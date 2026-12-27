import { expect, it } from 'vitest'
import { measureFileComplexity } from '../../../scripts/ts/support/architecture-complexity.ts'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { readRiskHistory } from '../src/records/architecture-risk-history.js'
import { architectureObservationCatalog } from '../src/domain/architecture-observation-catalog.js'
import { observationBatchOf, observationView } from '../src/domain/architecture-observations.js'
import {
  riskHistory,
  type RiskFrame,
  type RiskSample,
} from '../src/domain/architecture-risk-history.js'

it('keeps zero measurements and percentile summaries observable', () => {
  const at = '2026-12-11T00:00:00.000Z'
  const until = '2026-12-12T00:00:00.000Z'
  const batch = observationBatchOf({
    metric: 'runtime-performance',
    cohort: 'api',
    from: at,
    to: at,
    source: { kind: 'runtime', ref: 'runtime/slo' },
    completeness: 'complete',
    samples: [
      {
        id: 'zero',
        at,
        values: { latencyMs: 0, completed: 0, elapsedSeconds: 0, queueMs: 0, rssBytes: 0 },
      },
      {
        id: 'ten',
        at,
        values: { latencyMs: 10, completed: 1, elapsedSeconds: 1, queueMs: 20, rssBytes: 0 },
      },
    ],
  })
  const definition = architectureObservationCatalog['runtime-performance']
  if (definition === undefined) throw new Error('missing runtime-performance')
  const view = observationView(
    'runtime-performance',
    definition,
    { from: null, to: until, commit: null },
    [batch],
  )
  expect(view).toMatchObject({ status: 'measured', state: 'measured', samples: 2 })
  expect(view.values.map(({ value, denominator }) => [value, denominator])).toEqual([
    [5, 2],
    [10, 2],
    [10, 2],
    [1, 1],
    [20, 2],
    [0, 2],
  ])
})

it('leaves summaries null only when no sample supplies that field', () => {
  const at = '2026-12-11T00:00:00.000Z'
  const batch = observationBatchOf({
    metric: 'runtime-performance',
    cohort: 'api',
    from: at,
    to: at,
    source: { kind: 'runtime', ref: 'runtime/slo' },
    completeness: 'complete',
    samples: [{ id: 'latency-only', at, values: { latencyMs: 0 } }],
  })
  const definition = architectureObservationCatalog['runtime-performance']
  if (definition === undefined) throw new Error('missing runtime-performance')
  const view = observationView(
    'runtime-performance',
    definition,
    { from: null, to: at, commit: null },
    [batch],
  )
  expect(view).toMatchObject({ status: 'partial', state: 'measured', samples: 1 })
  expect(view.values.map(({ value, denominator }) => [value, denominator])).toEqual([
    [0, 1],
    [0, 1],
    [0, 1],
    [null, 0],
    [null, 0],
    [null, 0],
  ])
})

it('emits repeated absence once and treats reappearance after a gap as incomparable', () => {
  const base = {
    object: 'src/a.ts',
    kind: 'god-module',
    thresholds: 'v1',
    evidence: { sloc: 900 },
    identified: true,
  }
  const risk = (status: string): RiskSample => ({ ...base, id: 'risk-a', status })
  const frame = (
    commit: string,
    parent: string | null,
    samples: readonly RiskSample[],
  ): RiskFrame => ({
    commit,
    parent,
    method: 'v1',
    evaluated: ['god-module'],
    samples,
  })
  const history = riskHistory([
    frame('a', null, [risk('new')]),
    frame('b', 'a', [risk('persisting')]),
    frame('c', 'b', []),
    frame('d', 'c', []),
    frame('e', 'd', [risk('new')]),
  ])
  expect(history.events.map(({ commit, state }) => [commit, state])).toEqual([
    ['a', 'observed'],
    ['c', 'unobserved'],
    ['e', 'incomparable'],
  ])
  expect(history.counts).toMatchObject({ observed: 1, unobserved: 1, incomparable: 1 })
  expect(history.latest).toEqual({ new: 0, resolved: 0, reappeared: 0 })
  expect(history.instances).toMatchObject([
    { id: 'risk-a', first: 'a', last: 'e', state: 'incomparable', activeCommits: 1 },
  ])
})

it('credits resolved risks only when recorded files still exist except shotgun surgery', () => {
  const db = Database.open(':memory:')
  try {
    const repo = new Repository(db)
    repo.architectureP1.replaceFileComplexity('p', 'after', [
      measureFileComplexity('src/a.ts', 'export const a = 1'),
    ])
    const insert = db.handle.prepare(
      `INSERT INTO architecture_risk_instances
        (project,commit_sha,finding_id,kind,detection_object,status,classification,observed_at,payload_json)
       VALUES ('p',?,?,?,?,?,'candidate-risk','2026-12-22T10:00:00Z',?)`,
    )
    const risks = [
      { id: 'module-present', kind: 'god-module', object: 'src/a.ts', files: ['src/a.ts'] },
      { id: 'module-removed', kind: 'god-module', object: 'src/b.ts', files: ['src/b.ts'] },
      { id: 'shotgun', kind: 'shotgun-surgery', object: 'legacy', files: ['src/gone.ts'] },
    ]
    for (const risk of risks) {
      insert.run(
        'before',
        risk.id,
        risk.kind,
        risk.object,
        'new',
        JSON.stringify({ thresholds: { sloc: 800 }, evidence: {}, files: risk.files }),
      )
      insert.run(
        'after',
        risk.id,
        risk.kind,
        risk.object,
        'resolved',
        JSON.stringify({ thresholds: { sloc: 800 }, evidence: {}, files: risk.files }),
      )
    }
    const method = {
      algorithmVersion: 'v1',
      riskAlgorithm: { id: 'risks', version: '1' },
      riskSummary: {
        assessments: [
          { kind: 'god-module', evaluated: true },
          { kind: 'shotgun-surgery', evaluated: true },
        ],
      },
    }
    const history = readRiskHistory(db.handle, 'p', [
      { commitSha: 'before', payload: { ...method, parent: null } },
      { commitSha: 'after', payload: { ...method, parent: 'before' } },
    ])
    expect(history.events.map(({ id, commit, state }) => [id, commit, state])).toEqual([
      ['module-present', 'before', 'observed'],
      ['module-removed', 'before', 'observed'],
      ['shotgun', 'before', 'observed'],
      ['module-present', 'after', 'resolved'],
      ['module-removed', 'after', 'incomparable'],
      ['shotgun', 'after', 'resolved'],
    ])
    expect(history.counts).toMatchObject({ observed: 3, resolved: 2, incomparable: 1 })
    expect(history.latest).toEqual({ new: 0, resolved: 2, reappeared: 0 })
  } finally {
    db.close()
  }
})
