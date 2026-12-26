import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { ReliabilityDashboard, type ReliabilityReportView } from '../src/runtime/reliability.js'
import { evaluateArchitecture } from '../src/runtime/architecture-evaluation.js'
import {
  observationView,
  type ArchitectureObservationView,
  type ObservationBatch,
} from '../src/domain/architecture-observations.js'
import { observationDefinition } from '../src/domain/architecture-observation-catalog.js'
import type { ArchitectureCommitPoint } from '../src/domain/reliability.js'
import { asyncResult, requireValue } from './support/runtime.js'

const PROJECT = 'forgeloop'
const NOW = new Date('2026-12-22T08:00:00.000Z')
const AT = '2026-12-22T06:00:00.000Z'
const HEAD_A = 'a'.repeat(40)
const HEAD_B = 'b'.repeat(40)
const WORKTREE = fileURLToPath(new URL('../../..', import.meta.url))

let dir = ''
let db: Database
let repository: Repository

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-architecture-revision-'))
  db = Database.open(join(dir, 'records.sqlite'))
  repository = new Repository(db)
})

afterEach(() => {
  repository.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function dashboard(head: () => string | null = () => HEAD_A): ReliabilityDashboard {
  return new ReliabilityDashboard({
    repository,
    project: PROJECT,
    projectPath: dir,
    now: () => NOW,
    currentHead: () => asyncResult(() => head()),
  })
}

function boundaryBatch(overrides: Partial<ObservationBatch> = {}): ObservationBatch {
  return {
    metric: 'boundary-leaks',
    cohort: 'commit-boundaries',
    commit: HEAD_A,
    from: AT,
    to: AT,
    source: { kind: 'contract', ref: `Git ${HEAD_A} / collector abc` },
    completeness: 'complete',
    samples: [
      {
        id: 'boundary-1',
        at: AT,
        values: {
          privateUses: 1,
          classified: 2,
          approved: 1,
          layerCrossings: 1,
          disallowed: 0,
        },
      },
    ],
    ...overrides,
  }
}

function taskImpactBatch(overrides: Partial<ObservationBatch> = {}): ObservationBatch {
  return {
    metric: 'task-impact',
    cohort: 'candidate-linked-task-files',
    from: AT,
    to: AT,
    source: { kind: 'workflow', ref: 'requirement_task_artifacts' },
    completeness: 'partial',
    samples: [
      {
        id: 'task-1',
        at: AT,
        values: { cross: 1, eligible: 1, components: 2, touchedFiles: 3 },
      },
    ],
    ...overrides,
  }
}

function architecturePoint(
  commit: string,
  overrides: Partial<ArchitectureCommitPoint> = {},
): ArchitectureCommitPoint {
  return {
    commit,
    committedAt: AT,
    policySha256: '1'.repeat(64),
    checkerSha256: '2'.repeat(64),
    measurementSha256: '3'.repeat(64),
    parentCommit: null,
    observations: { propagationCost: 0.25 },
    metrics: { modules: 10, dependencyEdges: 20, crossLayerEdges: 5, crossLayerRatio: 0.25 },
    fitnessFunctions: [{ id: 'dependency-direction', threshold: 0, observed: 0, status: 'passed' }],
    ...overrides,
  }
}

function observationOf(
  report: ReliabilityReportView,
  key: string,
  commit: string | null = HEAD_A,
): ArchitectureObservationView {
  const view = report.history.architectureObservations?.find(
    (item) => item.key === key && item.commit === commit,
  )
  if (!view) throw new Error(`缺少观测视图 ${key}`)
  return view
}

function batchRows(commit: string): number {
  return db.handle
    .prepare('SELECT 1 FROM architecture_observation_batches WHERE project = ? AND commit_sha = ?')
    .all(PROJECT, commit).length
}

describe('architecture observation completeness', () => {
  it('derives evidence completeness from the observed batches', () => {
    const definition = requireValue(observationDefinition('boundary-leaks'), '指标定义')
    const window = { from: null, to: AT, commit: HEAD_A }
    expect(observationView('boundary-leaks', definition, window, []).completeness).toBe('missing')
    expect(
      observationView('boundary-leaks', definition, window, [boundaryBatch()]).completeness,
    ).toBe('complete')
    expect(
      observationView('boundary-leaks', definition, window, [
        boundaryBatch({ completeness: 'partial' }),
      ]).completeness,
    ).toBe('partial')
    expect(
      observationView('boundary-leaks', definition, window, [
        boundaryBatch(),
        boundaryBatch({ completeness: 'partial' }),
      ]).completeness,
    ).toBe('partial')
  })
})

describe('architecture observation revision refresh scenarios', () => {
  it('shows exclusion-only time-window observations even without a commit head', async () => {
    const view = dashboard(() => null)
    repository.architectureObservations.record(
      PROJECT,
      taskImpactBatch({
        samples: [],
        exclusions: [{ reason: 'no-linked-candidate', count: 3 }],
      }),
    )
    const report = await view.report('all')
    expect(report.history.architectureHead).toBeUndefined()
    const observation = observationOf(report, 'task-impact', null)
    expect(observation.state).toBe('no-applicable-samples')
    expect(observation.completeness).toBe('partial')
    expect(observation.exclusions).toEqual([{ reason: 'no-linked-candidate', count: 3 }])
  })

  it('changes the revision when only exclusion reasons change', async () => {
    const view = dashboard()
    repository.architectureObservations.replaceEvaluatorBatches(PROJECT, HEAD_A, [boundaryBatch()])
    const before = await view.report('all')
    const beforeView = observationOf(before, 'boundary-leaks')
    expect(beforeView.exclusions).toEqual([])
    expect(beforeView.status).toBe('measured')
    expect(beforeView.completeness).toBe('complete')

    repository.architectureObservations.replaceEvaluatorBatches(PROJECT, HEAD_A, [
      boundaryBatch({ exclusions: [{ reason: 'no-artifact', count: 2 }] }),
    ])
    const after = await view.report('all')
    const afterView = observationOf(after, 'boundary-leaks')
    expect(afterView.exclusions).toEqual([{ reason: 'no-artifact', count: 2 }])
    expect(afterView.values).toEqual(beforeView.values)
    expect(afterView.samples).toBe(beforeView.samples)
    expect(afterView.status).toBe(beforeView.status)
    expect(afterView.state).toBe(beforeView.state)
    expect(afterView.completeness).toBe(beforeView.completeness)
    expect(after.revision).not.toBe(before.revision)
  })

  it('changes the revision when only evidence completeness changes', async () => {
    const view = dashboard()
    const samples = [
      {
        id: 'boundary-1',
        at: AT,
        values: {
          privateUses: null,
          classified: 2,
          approved: 1,
          layerCrossings: 0,
          disallowed: 0,
        },
      },
    ]
    repository.architectureObservations.replaceEvaluatorBatches(PROJECT, HEAD_A, [
      boundaryBatch({ completeness: 'partial', samples }),
    ])
    const before = await view.report('all')
    const beforeView = observationOf(before, 'boundary-leaks')
    expect(beforeView.status).toBe('partial')
    expect(beforeView.completeness).toBe('partial')

    repository.architectureObservations.replaceEvaluatorBatches(PROJECT, HEAD_A, [
      boundaryBatch({ completeness: 'complete', samples }),
    ])
    const after = await view.report('all')
    const afterView = observationOf(after, 'boundary-leaks')
    expect(afterView.completeness).toBe('complete')
    expect(afterView.status).toBe(beforeView.status)
    expect(afterView.values).toEqual(beforeView.values)
    expect(afterView.samples).toBe(beforeView.samples)
    expect(afterView.state).toBe(beforeView.state)
    expect(after.revision).not.toBe(before.revision)
  })

  it('changes the revision when only the observation window changes', async () => {
    const view = dashboard()
    repository.architectureObservations.replaceEvaluatorBatches(PROJECT, HEAD_A, [
      boundaryBatch({ from: '2026-12-22T05:00:00.000Z', to: '2026-12-22T07:00:00.000Z' }),
    ])
    const before = await view.report('all')
    const beforeView = observationOf(before, 'boundary-leaks')
    expect(beforeView.from).toBe('2026-12-22T05:00:00.000Z')
    expect(beforeView.to).toBe('2026-12-22T07:00:00.000Z')

    repository.architectureObservations.replaceEvaluatorBatches(PROJECT, HEAD_A, [
      boundaryBatch({ from: '2026-12-22T04:00:00.000Z', to: '2026-12-22T08:00:00.000Z' }),
    ])
    const after = await view.report('all')
    const afterView = observationOf(after, 'boundary-leaks')
    expect(afterView.from).toBe('2026-12-22T04:00:00.000Z')
    expect(afterView.to).toBe('2026-12-22T08:00:00.000Z')
    expect(afterView.values).toEqual(beforeView.values)
    expect(afterView.samples).toBe(beforeView.samples)
    expect(afterView.status).toBe(beforeView.status)
    expect(afterView.state).toBe(beforeView.state)
    expect(afterView.completeness).toBe(beforeView.completeness)
    expect(after.revision).not.toBe(before.revision)

    const narrow = await view.report('30d')
    expect(narrow.window.key).toBe('30d')
    expect(narrow.revision).not.toBe(after.revision)
  })

  it('keeps the revision stable when only the report clock advances', async () => {
    let now = new Date(NOW)
    const view = new ReliabilityDashboard({
      repository,
      project: PROJECT,
      projectPath: dir,
      now: () => now,
      currentHead: () => asyncResult(() => HEAD_A),
    })
    repository.architectureObservations.record(PROJECT, taskImpactBatch())
    const first = await view.report('all')
    const firstView = observationOf(first, 'task-impact', null)
    expect(firstView.state).toBe('measured')

    now = new Date(NOW.getTime() + 10_000)
    const second = await view.report('all')
    const secondView = observationOf(second, 'task-impact', null)
    expect(secondView.to).not.toBe(firstView.to)
    expect(second.revision).toBe(first.revision)
  })

  it('shows a missing state without stale evidence when switching to a commit with no data', async () => {
    let head = HEAD_A
    const view = dashboard(() => head)
    repository.architectureObservations.replaceEvaluatorBatches(PROJECT, HEAD_A, [boundaryBatch()])
    const before = await view.report('all')
    expect(observationOf(before, 'boundary-leaks').state).toBe('measured')

    head = HEAD_B
    const after = await view.report('all')
    const afterView = observationOf(after, 'boundary-leaks', HEAD_B)
    expect(after.history.architectureHead).toBe(HEAD_B)
    expect(afterView.commit).toBe(HEAD_B)
    expect(afterView.state).toBe('missing')
    expect(afterView.status).toBe('missing')
    expect(afterView.completeness).toBe('missing')
    expect(afterView.samples).toBe(0)
    expect(afterView.exclusions).toEqual([])
    expect(afterView.values.every(({ value }) => value === null)).toBe(true)
    expect(
      after.history.architectureObservations?.some(
        (item) => item.scope === 'commit' && item.commit === HEAD_A,
      ),
    ).toBe(false)
    expect(after.revision).not.toBe(before.revision)
  })

  it('keeps one reading set and stable values when the same commit is evaluated again', async () => {
    const view = dashboard()
    repository.architectureObservations.replaceEvaluatorBatches(PROJECT, HEAD_A, [boundaryBatch()])
    const first = await view.report('all')
    const firstView = observationOf(first, 'boundary-leaks')

    repository.architectureObservations.replaceEvaluatorBatches(PROJECT, HEAD_A, [boundaryBatch()])
    const again = await view.report('all')
    expect(again.revision).toBe(first.revision)
    expect(observationOf(again, 'boundary-leaks')).toEqual(firstView)
    expect(batchRows(HEAD_A)).toBe(1)

    const later = '2026-12-22T07:00:00.000Z'
    repository.architectureObservations.replaceEvaluatorBatches(PROJECT, HEAD_A, [
      boundaryBatch({
        from: later,
        to: later,
        samples: [
          {
            id: 'boundary-1',
            at: later,
            values: {
              privateUses: 1,
              classified: 2,
              approved: 1,
              layerCrossings: 1,
              disallowed: 0,
            },
          },
        ],
      }),
    ])
    const reobserved = await view.report('all')
    const reobservedView = observationOf(reobserved, 'boundary-leaks')
    expect(batchRows(HEAD_A)).toBe(1)
    expect(reobservedView.samples).toBe(firstView.samples)
    expect(reobservedView.values).toEqual(firstView.values)
    expect(reobservedView.status).toBe(firstView.status)
    expect(reobservedView.completeness).toBe(firstView.completeness)
    expect(reobservedView.to).toBe(later)
    expect(reobserved.revision).not.toBe(first.revision)
  })

  it('reads the same page back after a database restart', async () => {
    repository.architectureMetrics.savePoint(PROJECT, architecturePoint(HEAD_A), () => {
      repository.architectureObservations.replaceEvaluatorBatches(PROJECT, HEAD_A, [
        boundaryBatch(),
      ])
    })
    const before = await dashboard().report('all')
    expect(observationOf(before, 'boundary-leaks').state).toBe('measured')

    repository.close()
    db = Database.open(join(dir, 'records.sqlite'))
    repository = new Repository(db)
    const after = await dashboard().report('all')

    expect(after.revision).toBe(before.revision)
    expect(after.history.architectureObservations).toEqual(before.history.architectureObservations)
    expect(after.history.architecture).toEqual(before.history.architecture)
    expect(after.runtime).toEqual(before.runtime)
    expect(observationOf(after, 'boundary-leaks')).toMatchObject({
      state: 'measured',
      status: 'measured',
      completeness: 'complete',
      samples: 1,
    })
  })

  it('keeps the previously valid observations readable after an evaluation failure', async () => {
    const view = dashboard()
    const point = architecturePoint(HEAD_A)
    repository.architectureMetrics.savePoint(PROJECT, point, () => {
      repository.architectureObservations.replaceEvaluatorBatches(PROJECT, HEAD_A, [
        boundaryBatch(),
      ])
    })
    const before = await view.report('all')
    const beforeView = observationOf(before, 'boundary-leaks')
    expect(beforeView.state).toBe('measured')

    const rejected = await evaluateArchitecture(
      repository,
      { project: PROJECT, projectPath: WORKTREE, recordsRoot: dir },
      'f'.repeat(40),
    )
    expect(rejected.ok).toBe(false)
    const afterRejected = await view.report('all')
    expect(afterRejected.revision).toBe(before.revision)
    expect(observationOf(afterRejected, 'boundary-leaks')).toEqual(beforeView)

    expect(() =>
      repository.architectureMetrics.savePoint(PROJECT, point, () => {
        repository.architectureObservations.replaceEvaluatorBatches(PROJECT, HEAD_A, [
          boundaryBatch({
            samples: [
              {
                id: 'boundary-1',
                at: AT,
                values: {
                  privateUses: 0,
                  classified: 2,
                  approved: 2,
                  layerCrossings: 1,
                  disallowed: 0,
                },
              },
            ],
          }),
        ])
        throw new Error('evaluation failed')
      }),
    ).toThrow('evaluation failed')
    const afterRollback = await view.report('all')
    expect(afterRollback.revision).toBe(before.revision)
    expect(observationOf(afterRollback, 'boundary-leaks')).toEqual(beforeView)
    expect(afterRollback.history.architecture).toEqual(before.history.architecture)
  })

  it('changes the revision for rule, checker and measurement versions and commit identity', async () => {
    const view = dashboard()
    repository.architectureMetrics.savePoint(PROJECT, architecturePoint(HEAD_A))
    const baseline = await view.report('all')
    const policy = { policySha256: '4'.repeat(64) }
    repository.architectureMetrics.savePoint(PROJECT, architecturePoint(HEAD_A, policy))
    const withPolicy = await view.report('all')
    expect(withPolicy.revision).not.toBe(baseline.revision)

    const checker = { ...policy, checkerSha256: '5'.repeat(64) }
    repository.architectureMetrics.savePoint(PROJECT, architecturePoint(HEAD_A, checker))
    const withChecker = await view.report('all')
    expect(withChecker.revision).not.toBe(withPolicy.revision)

    const measurement = { ...checker, measurementSha256: '6'.repeat(64) }
    repository.architectureMetrics.savePoint(PROJECT, architecturePoint(HEAD_A, measurement))
    const withMeasurement = await view.report('all')
    expect(withMeasurement.revision).not.toBe(withChecker.revision)

    repository.architectureMetrics.savePoint(PROJECT, architecturePoint(HEAD_B, measurement))
    const withCommit = await view.report('all')
    expect(withCommit.history.architecture?.map(({ commit }) => commit)).toEqual([HEAD_A, HEAD_B])
    expect(withCommit.revision).not.toBe(withMeasurement.revision)
  })
})

it('cancels only the active job for a matching commit and ticket and preserves the last snapshot', async () => {
  const { cancelArchitectureEvaluation, architectureProgress } =
    await import('../src/runtime/architecture-evaluation.js')
  const config = { project: PROJECT, projectPath: WORKTREE, recordsRoot: dir }
  repository.architectureMetrics.savePoint(PROJECT, architecturePoint(HEAD_A))
  const before = repository.architectureMetrics.history(PROJECT)
  const pending = evaluateArchitecture(repository, config, HEAD_A, 'ticket')
  expect(architectureProgress(repository, HEAD_A, 'ticket')).toMatchObject({ phase: 'scan' })
  expect((await evaluateArchitecture(repository, config, HEAD_A, 'duplicate')).code).toBe('busy')
  expect(cancelArchitectureEvaluation(repository, HEAD_B, 'ticket')).toBe(false)
  expect(cancelArchitectureEvaluation(repository, HEAD_A, 'expired')).toBe(false)
  expect(cancelArchitectureEvaluation(repository, HEAD_A, 'ticket')).toBe(true)
  expect((await pending).code).toBe('cancelled')
  expect(cancelArchitectureEvaluation(repository, HEAD_A, 'ticket')).toBe(false)
  expect(repository.architectureMetrics.history(PROJECT)).toEqual(before)
})
