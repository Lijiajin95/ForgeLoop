import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { ReliabilityDashboard } from '../src/runtime/reliability.js'
import type { ReliabilitySamplePayload } from '../src/domain/reliability.js'
import { asyncResult } from './support/runtime.js'

const PROJECT = 'forgeloop'
const NOW = new Date('2026-11-26T10:00:00.000Z')

let dir = ''
let repository: Repository

function snapshot(head: string, generatedAt: string): Record<string, unknown> {
  return {
    schemaVersion: 1,
    project: PROJECT,
    generatedAt,
    git: { head, branch: 'main', dirty: false },
    package: { name: 'forgeloop-dsh', version: '0.0.2' },
    gates: [
      {
        id: 'typecheck',
        label: '类型检查',
        status: 'pass',
        command: 'just typecheck',
        measured: 0,
        unit: 'errors',
        threshold: 0,
        durationMs: 1000,
        at: generatedAt,
      },
    ],
    tests: { files: 1, total: 2, passed: 2, failed: 0, skipped: 0, durationMs: 500 },
    coverage: { lines: 90, statements: 90, functions: 90, branches: 85 },
    mutation: { score: 70 },
    budgets: {
      assertions: { current: 1, baseline: 1 },
      tokens: { fileLimit: 1000, overLimit: 0, maxFile: 'a.ts', maxTokens: 100 },
    },
    suppressions: 0,
    architecture: {
      modules: 10,
      layers: 3,
      localEdges: 20,
      crossLayerEdges: 5,
      crossLayerRatio: 0.25,
    },
  }
}

function payload(
  asOf: string,
  overrides: Partial<ReliabilitySamplePayload> = {},
): ReliabilitySamplePayload {
  return {
    asOf,
    commit: 'aaa111',
    verification: { pass: 1, total: 2, rate: 50 },
    firstPassVerification: { pass: 1, total: 1, rate: 100 },
    businessReview: { pass: 1, total: 2, rate: 50 },
    deployment: { pass: 0, total: 1, rate: 0 },
    failureRounds: { total: 2, requirements: 1 },
    tasks: { total: 1, delivered: 1, failed: 0, blocked: 0, awaitingUser: 0, running: 0 },
    ops: { opened: 1, closed: 0, recovered: 0, unresolved: 1, mttrSeconds: null },
    candidateBuilds: 1,
    deploymentIntents: { verified: 1, failed: 0, rolledBack: 0, pending: 0 },
    ...overrides,
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-metrics-verify-'))
  repository = new Repository(Database.open(join(dir, 'records.sqlite')))
  const history = join(dir, 'reports', 'reliability', 'history')
  mkdirSync(history, { recursive: true })
  writeFileSync(
    join(history, '2026-11-20T09-00-00-aaa111.json'),
    JSON.stringify(snapshot('aaa111', '2026-11-20T09:00:00.000Z')),
  )
  writeFileSync(
    join(history, '2026-11-25T09-00-00-bbb222.json'),
    JSON.stringify(snapshot('bbb222', '2026-11-25T09:00:00.000Z')),
  )
  writeFileSync(
    join(dir, 'reports', 'reliability', 'latest.json'),
    JSON.stringify(snapshot('bbb222', '2026-11-25T09:00:00.000Z')),
  )
  repository.recordReliabilitySample({
    project: PROJECT,
    sampledAt: '2026-11-20T09:00:00.000Z',
    revision: 'aaa111',
    payload: payload('2026-11-20T09:00:00.000Z'),
  })
  repository.recordReliabilitySample({
    project: PROJECT,
    sampledAt: '2026-11-25T09:00:00.000Z',
    revision: 'bbb222',
    payload: payload('2026-11-25T09:00:00.000Z', {
      verification: { pass: 2, total: 2, rate: 100 },
    }),
  })
})

afterEach(() => {
  repository.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function dashboard(): ReliabilityDashboard {
  return new ReliabilityDashboard({
    repository,
    project: PROJECT,
    projectPath: dir,
    now: () => NOW,
    currentHead: () => asyncResult(() => 'bbb222'),
  })
}

describe('metrics page verification inputs', () => {
  it('keeps unknown readings and excludes malformed commit measurements', async () => {
    const project = dashboard()
    const commit = 'a'.repeat(40)
    const point = {
      commit,
      committedAt: '2026-11-20T09:00:00.000Z',
      policySha256: 'invalid',
      checkerSha256: null,
      measurementSha256: 'c'.repeat(64),
      parentCommit: 'b'.repeat(40),
      observations: {
        propagationCost: 0.25,
        averageFanOut: 1.5,
        linesAdded: 0,
        linesRemoved: null,
        invalid: -7,
        invalidText: '17',
        density: 1.1,
        maximumCycleSize: 1.2,
      },
      metrics: { modules: 7, dependencyEdges: 0, crossLayerEdges: 0 },
      fitnessFunctions: [
        { id: 'scope-integrity', threshold: 0, observed: null, status: 'unavailable' },
        { id: 'dependency-direction', threshold: 0, observed: 4, status: 'passed' },
        { id: 'dependency-cycle', threshold: 0, observed: 2, status: 'violated' },
        { id: '', threshold: -1, observed: -1, status: 'passed' },
      ],
    }
    expect(() => repository.architectureMetrics.replaceHistory(PROJECT, [point, null])).toThrow()
    repository.architectureMetrics.replaceHistory(PROJECT, [
      point,
      {
        ...point,
        commit: 'e'.repeat(40),
        measurementSha256: 'untrusted',
        parentCommit: 'none',
        metrics: { ...point.metrics, crossLayerEdges: 1 },
        fitnessFunctions: null,
      },
    ])
    const after = await project.report('all')
    expect(after.history.architecture).toMatchObject([
      {
        commit,
        policySha256: null,
        checkerSha256: null,
        measurementSha256: 'c'.repeat(64),
        parentCommit: 'b'.repeat(40),
        observations: {
          propagationCost: 0.25,
          averageFanOut: 1.5,
          linesAdded: 0,
          linesRemoved: null,
        },
        metrics: { dependencyEdges: 0, crossLayerRatio: null },
        fitnessFunctions: [
          { id: 'scope-integrity', observed: null, status: 'unavailable' },
          { id: 'dependency-cycle', observed: 2, status: 'violated' },
        ],
      },
      { commit: 'e'.repeat(40), metrics: null, fitnessFunctions: [] },
    ])
    expect(after.history.architecture?.[0]?.observations).not.toHaveProperty('invalid')
    expect(after.history.architecture?.[0]?.observations).not.toHaveProperty('invalidText')
    expect(after.history.architecture?.[0]?.observations).not.toHaveProperty('density')
    expect(after.history.architecture?.[0]?.observations).not.toHaveProperty('maximumCycleSize')
    expect(after.history.architecture?.[1]?.observations).toBeUndefined()
    expect(() =>
      repository.architectureMetrics.replaceHistory(PROJECT, [
        { ...point, commit: 'bad-identity' },
      ]),
    ).toThrow()
    const unchanged = await project.report('all')
    expect(unchanged.history.architecture).toEqual(after.history.architecture)
  })

  it('returns full-commit architecture history and updates the view revision when it changes', async () => {
    const view = dashboard()
    const before = await view.report('all')
    const first = 'a'.repeat(40)
    const second = 'b'.repeat(40)
    const point = {
      commit: first,
      committedAt: '2026-11-20T09:00:00.000Z',
      policySha256: 'a'.repeat(64),
      checkerSha256: 'b'.repeat(64),
      metrics: { modules: 10, dependencyEdges: 20, crossLayerEdges: 5, crossLayerRatio: 0.25 },
      fitnessFunctions: [
        { id: 'dependency-direction', threshold: 0, observed: 0, status: 'passed' },
      ],
    }
    const unknown = { ...point, commit: second, metrics: null, fitnessFunctions: [] }
    repository.architectureMetrics.replaceHistory(PROJECT, [point, unknown])
    repository.architectureMetrics.replaceHistory('other-project', [
      { ...point, commit: 'f'.repeat(40) },
    ])
    writeFileSync(
      join(dir, 'reports/reliability/architecture-history.json'),
      JSON.stringify({ schemaVersion: 1, points: [{ ...point, commit: 'c'.repeat(40) }] }),
    )
    const after = await view.report('all')
    expect(after.history.architecture).toEqual([point, unknown])
    expect(after.revision).not.toBe(before.revision)
  })

  it('attaches stored scenario evidence only to its commit and survives history refresh', async () => {
    const view = dashboard()
    const first = 'a'.repeat(40)
    const second = 'b'.repeat(40)
    const point = {
      committedAt: NOW.toISOString(),
      metrics: null,
      fitnessFunctions: [],
    }
    const points = [
      { ...point, commit: first },
      { ...point, commit: second },
    ]
    const store = repository.architectureMetrics
    store.replaceHistory(PROJECT, points)
    const before = await view.report('all')
    const source = { kind: 'ci' as const, commit: second, raw: '{"run":42}' }
    const evidence = {
      recovery: {
        status: 'pass' as const,
        source: 'Actions #42',
        summary: ['两项通过', 'Two scenarios passed'] as const,
      },
    }
    store.recordEvidence(PROJECT, source, NOW.toISOString(), evidence)
    store.recordEvidence(PROJECT, source, NOW.toISOString(), evidence)
    store.recordEvidence(PROJECT, { ...source, raw: '{"run":16}' }, '2026-11-20T09:00:00Z', {
      recovery: { ...evidence.recovery, status: 'fail' },
    })
    store.replaceHistory(PROJECT, points)
    const after = await view.report('all')
    expect(after.history.architecture?.[0]?.evidence).toBeUndefined()
    expect(after.history.architecture?.[1]?.evidence).toEqual(evidence)
    expect(after.revision).not.toBe(before.revision)
  })

  it('keeps history, window readings and CI evidence when refreshing one commit', async () => {
    const first = 'a'.repeat(40)
    const second = 'b'.repeat(40)
    const head = 'c'.repeat(40)
    const point = {
      committedAt: NOW.toISOString(),
      policySha256: null,
      checkerSha256: null,
      metrics: null,
      fitnessFunctions: [],
    }
    const scope = {
      summary: ['窗口', 'Window'] as const,
      status: 'partial' as const,
      source: 'Git',
    }
    const store = repository.architectureMetrics
    store.replaceHistory(PROJECT, [
      { ...point, commit: first },
      { ...point, commit: second, evidence: { 'historical-cochange': scope } },
    ])
    store.recordEvidence(
      PROJECT,
      { kind: 'ci', commit: second, raw: '{"run":1}' },
      NOW.toISOString(),
      {
        recovery: { ...scope, status: 'pass' },
      },
    )
    store.savePoint(PROJECT, { ...point, commit: second, evidence: { 'component-size': scope } })
    store.savePoint(PROJECT, { ...point, commit: head })
    const view = await dashboard().report('all')
    expect(view.history.architecture?.map(({ commit }) => commit)).toEqual([first, second, head])
    expect(view.history.architecture?.[1]?.evidence).toMatchObject({
      recovery: { status: 'pass' },
      'historical-cochange': { source: 'Git' },
      'component-size': { source: 'Git' },
    })
    expect(view.history.architecture?.[2]?.evidence).toBeUndefined()
  })

  it('compares two quality snapshots and two runtime samples with visible missing states', async () => {
    const view = await dashboard().report('all')
    expect(view.dev.previous).not.toBeNull()
    expect(view.dev.definitionVersion).toBe(1)
    expect(view.dev.startup.state).toBe('not-run')
    expect(
      view.dispatch.some((row) => row.key === 'dispatch.duplicate' && row.current === null),
    ).toBe(true)
    expect(
      view.scenarioCoverage.some(
        (row) => row.key === 'scenarios.counterexample' && row.current === null,
      ),
    ).toBe(true)
    expect(Array.isArray(view.delivery.groups)).toBe(true)
    expect(view.snapshot).not.toBeUndefined()
  })

  it('keeps limited windows comparable through the previous window', async () => {
    const view = await dashboard().report('30d')
    const states = new Set(['measured', 'no-sample', 'not-run', 'stale', 'incomparable'])
    expect(states.has(view.dev.startup.state)).toBe(true)
    expect(view.dev.previous === null || states.has(view.dev.previous.startup.state)).toBe(true)
  })

  it('exposes the architecture P1 view and moves the revision when P1 snapshots appear', async () => {
    const view = dashboard()
    const before = await view.report('all')
    expect(before.history.architectureP1).toBeUndefined()
    repository.architectureP1.replaceSnapshot({
      project: PROJECT,
      commit: 'c'.repeat(40),
      algorithmVersion: 'architecture-p1-v1',
      generatedAt: NOW.toISOString(),
      payload: {
        commit: 'c'.repeat(40),
        committedAt: NOW.toISOString(),
        fileCount: 1,
        sloc: 10,
        cyclomaticSum: 2,
      },
    })
    const after = await view.report('all')
    expect(after.history.architectureP1?.head).toBe('c'.repeat(40))
    expect(after.history.architectureP1?.series).toHaveLength(1)
    expect(after.revision).not.toBe(before.revision)
  })
})
