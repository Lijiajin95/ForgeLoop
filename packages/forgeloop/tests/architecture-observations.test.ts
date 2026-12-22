import { afterAll, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Database } from '../src/records/db.js'
import { ArchitectureMetricsStore } from '../src/records/architecture-metrics.js'
import { ArchitectureObservationStore } from '../src/records/architecture-observations.js'
import { architectureObservationCatalog } from '../src/domain/architecture-observation-catalog.js'
import type { ObservationBatch } from '../src/domain/architecture-observations.js'

const root = mkdtempSync(join(tmpdir(), 'forgeloop-observations-'))
const db = Database.open(join(root, 'records.sqlite'))
const store = new ArchitectureObservationStore(db.handle)
const at = '2026-12-11T00:00:00.000Z'
const until = '2026-12-12T00:00:00.000Z'
const commit = 'a'.repeat(40)

it('defines the 33 metrics and keeps exact commit evidence independent from project windows', () => {
  expect(Object.keys(architectureObservationCatalog)).toHaveLength(33)
  store.record('example', {
    metric: 'required-relations',
    cohort: 'contract-v1',
    commit,
    from: at,
    to: at,
    source: { kind: 'contract', ref: 'contracts/architecture.json#relations' },
    completeness: 'complete',
    samples: [{ id: 'requires-runtime', at, values: { expected: 1, missing: 0 } }],
  })
  const before = store.read('example', { from: at, to: until, commit })
  expect(before.find(({ key }) => key === 'required-relations')).toMatchObject({
    status: 'measured',
    samples: 1,
    values: [{ value: 0, denominator: 1 }],
  })
  expect(
    store
      .commitHistory('example', { from: at, to: until, commit: null }, [commit])
      .map(({ key, commit: code }) => [key, code]),
  ).toEqual([['required-relations', commit]])
  const other = store.read('example', { from: at, to: until, commit: 'b'.repeat(40) })
  expect(other.find(({ key }) => key === 'required-relations')?.status).toBe('missing')
  expect(
    store
      .read('another', { from: at, to: until, commit })
      .every(({ status }) => status === 'missing'),
  ).toBe(true)
})

it('deduplicates observed samples and derives rates from known eligible records', () => {
  const batch = {
    metric: 'task-impact',
    cohort: 'project-task-boundaries',
    from: at,
    to: at,
    source: { kind: 'workflow', ref: 'requirement_commits' },
    completeness: 'partial',
    samples: [
      { id: 'task-a', at, values: { cross: 1, eligible: 1, components: 3 } },
      { id: 'task-b', at, values: { cross: 0, eligible: 1, components: 1 } },
      { id: 'unlinked', at, values: { cross: null, eligible: null, components: null } },
    ],
  }
  store.record('tasks', batch)
  store.record('tasks', batch)
  const row = store
    .read('tasks', { from: at, to: until, commit })
    .find(({ key }) => key === 'task-impact')
  expect(row).toMatchObject({
    status: 'partial',
    samples: 3,
    values: [
      { value: 0.5, denominator: 2 },
      { value: 2, denominator: 2 },
      { value: null, denominator: 0 },
    ],
  })
  expect(
    store.read('tasks', { from: until, to: until, commit }).find(({ key }) => key === 'task-impact')
      ?.status,
  ).toBe('missing')
  expect(() =>
    store.record('tasks', {
      ...batch,
      samples: [{ id: 'bad', at, values: { cross: 2, eligible: 1, components: 3 } }],
    }),
  ).toThrow()
})

it('enforces scopes, accepted sources, and ratio validity at ingestion', () => {
  const baseline = {
    metric: 'availability',
    cohort: 'queue-slo',
    from: at,
    to: until,
    source: { kind: 'runtime', ref: 'SLO-v2/run-1' },
    completeness: 'complete',
    samples: [
      { id: 'window', at, values: { succeeded: 8, eligible: 10, failed: 2, allowedFailures: 1 } },
    ],
  }
  expect(() => store.record('slo', { ...baseline, source: { kind: 'git', ref: 'sha' } })).toThrow()
  expect(() =>
    store.record('slo', {
      ...baseline,
      samples: [{ id: 'future', at: '2026-12-14T00:00:00.000Z', values: {} }],
    }),
  ).toThrow()
  store.record('slo', baseline)
  const result = store
    .read('slo', { from: at, to: until, commit })
    .find(({ key }) => key === 'availability')
  expect(result?.values.map(({ value, denominator }) => [value, denominator])).toEqual([
    [0.8, 10],
    [2, 1],
  ])
})

it('retains individual experiment treatments without pooling their denominators', () => {
  for (const [cohort, delivered] of [
    ['A', 1],
    ['B', 0],
  ] as const) {
    store.record('experiment', {
      metric: 'delivery-outcomes',
      cohort,
      from: at,
      to: at,
      completeness: 'complete',
      source: { kind: 'experiment', ref: 'treatment-run' },
      samples: [{ id: 'same-round', at, values: { delivered, round: 1 } }],
    })
  }
  const rows = store
    .read('experiment', { from: at, to: until, commit })
    .filter(({ key }) => key === 'delivery-outcomes')
  expect(rows.map(({ cohort, values }) => [cohort, values[0]?.value])).toEqual([
    ['A', 1],
    ['B', 0],
  ])
})

it('keeps time-window observations from different environments separate', () => {
  for (const [cohort, latencyMs] of [
    ['environment-a', 4],
    ['environment-b', 300],
  ] as const) {
    store.record('runtime', {
      metric: 'runtime-performance',
      cohort,
      from: at,
      to: at,
      source: { kind: 'runtime', ref: cohort },
      completeness: 'partial',
      samples: [{ id: 'request', at, values: { latencyMs } }],
    })
  }
  expect(
    store
      .read('runtime', { from: at, to: until, commit })
      .filter(({ key }) => key === 'runtime-performance')
      .map(({ cohort, values }) => [cohort, values[0]?.value, values[0]?.denominator]),
  ).toEqual([
    ['environment-a', 4, 1],
    ['environment-b', 300, 1],
  ])
})

it('rolls back source observations together with a failed commit evaluation', () => {
  const architecture = new ArchitectureMetricsStore(db.handle)
  const point = {
    commit,
    committedAt: at,
    policySha256: null,
    checkerSha256: null,
    metrics: null,
    fitnessFunctions: [],
  }
  const persist = () =>
    store.record('evaluation', {
      metric: 'required-relations',
      cohort: 'source-contract',
      commit,
      from: at,
      to: at,
      source: { kind: 'contract', ref: 'tracked rule' },
      completeness: 'partial',
      samples: [{ id: 'rule', at, values: { expected: 1, missing: 0 } }],
    })
  expect(() =>
    architecture.savePoint('evaluation', point, () => {
      persist()
      throw new Error('observation unavailable')
    }),
  ).toThrow('observation unavailable')
  expect(architecture.hasPoint('evaluation', commit)).toBe(false)
  expect(
    store
      .read('evaluation', { from: at, to: until, commit })
      .find(({ key }) => key === 'required-relations')?.status,
  ).toBe('missing')
  architecture.savePoint('evaluation', point, persist)
  expect(architecture.hasPoint('evaluation', commit)).toBe(true)
  expect(
    store
      .read('evaluation', { from: at, to: until, commit })
      .find(({ key }) => key === 'required-relations')?.samples,
  ).toBe(1)
})

it('replaces evaluator batches for a commit when the same commit is evaluated again', () => {
  const batch = (at: string): ObservationBatch => ({
    metric: 'boundary-leaks',
    cohort: 'commit-boundaries',
    commit,
    from: at,
    to: at,
    source: { kind: 'contract', ref: 'Git ' + commit + ' / collector abc' },
    completeness: 'partial',
    samples: [
      {
        id: 'boundary-1',
        at,
        values: { privateUses: 1, classified: 2, approved: 1, disallowed: 0, layerCrossings: 1 },
      },
    ],
  })
  store.replaceEvaluatorBatches('eval', commit, [batch('2026-12-11T10:00:00.000Z')])
  store.replaceEvaluatorBatches('eval', commit, [batch('2026-12-11T11:00:00.000Z')])
  const rows = db.handle
    .prepare(
      'SELECT payload_json FROM architecture_observation_batches WHERE project = ? AND commit_sha = ?',
    )
    .all('eval', commit)
  expect(rows).toHaveLength(1)
  const row = store
    .read('eval', { from: at, to: until, commit })
    .find(({ key }) => key === 'boundary-leaks')
  expect(row?.samples).toBe(1)
  expect(row?.values[0]).toMatchObject({ value: 0.5, numerator: 1, denominator: 2 })
})

afterAll(() => {
  db.close()
  rmSync(root, { recursive: true, force: true })
})
