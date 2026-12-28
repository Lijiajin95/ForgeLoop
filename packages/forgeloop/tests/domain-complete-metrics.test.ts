import { describe, expect, it } from 'vitest'
import {
  deploymentFailures,
  opsRecoverySummary,
  unresolvedOpsAsOf,
  parseReliabilitySnapshot,
  snapshotHistoryPoint,
  SNAPSHOT_MAX_FILES,
} from '../src/domain/reliability.js'
import { coveragePolicyFrom } from '../src/domain/coverage.js'
import { summarizeDeliveryArchive, windowDeliveryArchive } from '../src/domain/delivery-archive.js'
import {
  computeFaultInjectionMetrics,
  parseFaultInjectionArchive,
} from '../src/domain/fault-injection.js'
import { summarizeStability, parseStabilitySummary } from '../src/domain/stability.js'
import { buildDeliveryMetrics, interventionMinutes } from '../src/domain/delivery-metrics.js'
import { interventionsOf, isAutonomousSuccess } from '../src/domain/m1-stats.js'

const before = '2026-12-01T00:00:00Z'
const current = '2026-12-02T00:00:00Z'
const after = '2026-12-03T00:00:00Z'
const cutoff = new Date(current)
const scope = 'a'.repeat(64)
const environment = {
  platform: 'darwin',
  nodeVersion: '26',
  pnpmVersion: '11',
  dshVersion: '1',
  baseImageDigest: 'image',
  lockfileSha256: 'lock',
}
const coverage = { scopeSha256: scope, thresholds: {}, files: [] }

function snapshot(overrides: Record<string, unknown> = {}) {
  return parseReliabilitySnapshot({
    schemaVersion: 1,
    project: 'fl',
    generatedAt: current,
    git: { head: 'abc', dirty: false },
    package: {},
    gates: [{ id: 'coverage', status: 'pass' }],
    coverage,
    environment,
    ...overrides,
  })
}

describe('quality report boundaries', () => {
  it('binds historical comparisons to the full scope, environment and clean checkout', () => {
    const baseline = snapshotHistoryPoint(snapshot())
    expect(baseline.comparisonKey).toBeDefined()
    expect(baseline.comparisonKey).toBe(
      snapshotHistoryPoint(snapshot({ git: { head: 'def' } })).comparisonKey,
    )
    expect(
      snapshotHistoryPoint(snapshot({ coverage: { ...coverage, scopeSha256: 'b'.repeat(64) } }))
        .comparisonKey,
    ).not.toBe(baseline.comparisonKey)
    for (const missing of [
      { coverage: { ...coverage, scopeSha256: 'malformed' } },
      { environment: { ...environment, dshVersion: '  ' } },
      { git: { head: 'abc', dirty: true } },
      { git: { head: '' } },
    ])
      expect(snapshotHistoryPoint(snapshot(missing)).comparisonKey).toBeUndefined()
  })
  it('keeps legacy default values while rejecting a malformed gate list', () => {
    expect(snapshot({ mutation: { thresholds: {} } })).toMatchObject({
      coverage: { thresholds: { lines: 0 } },
      mutation: { thresholds: { break: 0 } },
      suppressions: 0,
    })
    expect(() => snapshot({ gates: {} })).toThrow('必须包含至少一项门禁')
    expect(coveragePolicyFrom({ 'src/legacy.ts': { lines: null } })).toEqual({
      thresholds: { lines: 100, functions: 100, statements: 100, branches: 100 },
      overrides: {},
    })
  })
  it('preserves complete legacy architecture readings and discards partial ones', () => {
    const architecture = {
      modules: 4,
      layers: 2,
      localEdges: 3,
      crossLayerEdges: 1,
      crossLayerRatio: 0.25,
    }
    expect(snapshotHistoryPoint(snapshot({ architecture })).architecture).toEqual(architecture)
    for (const field of Object.keys(architecture)) {
      expect(snapshot({ architecture: { ...architecture, [field]: null } }).architecture).toBeNull()
    }
    expect(
      snapshot({ architecture: { ...architecture, modules: Number.POSITIVE_INFINITY } })
        .architecture,
    ).toBeNull()
  })
  const gap = { metric: 'lines', target: 90, actual: 80 }
  const row = { path: 'src/a.ts', gaps: [gap] }
  it.each([
    [{ total: -1 }, 'total 必须是非负整数'],
    [{ passed: 0.1 }, 'passed 必须是非负整数'],
    [{ passed: 3 }, '不能大于 total'],
    [{ failedFiles: ['a', 'b', 'c'] }, 'failedFiles 数量不一致'],
    [{ failures: Array.from({ length: SNAPSHOT_MAX_FILES + 1 }, () => row) }, 'failures 超过'],
    [{ failures: [row, row] }, '文件重复'],
    [{ failures: [{ path: 'a', gaps: [] }], omittedFailures: 1 }, 'gaps 不能为空'],
    [{ failures: [{ path: 'a' }], omittedFailures: 1 }, 'gaps 不能为空'],
    [
      { failures: [{ path: 'a', gaps: [{ ...gap, metric: 'bogus' }] }], omittedFailures: 1 },
      'metric 取值非法',
    ],
    [
      { failures: [{ path: 'a', gaps: [{ ...gap, target: null }] }], omittedFailures: 1 },
      'target 不能为空',
    ],
  ] as const)('rejects inconsistent per-file evidence %o', (bad, message) => {
    const perFile = { total: 2, passed: 0, omittedFailures: 0, ...bad }
    expect(() => snapshot({ coverage: { ...coverage, perFile } })).toThrow(message)
  })
  it('retains the omitted count when no individual failures are included', () => {
    const perFile = { total: 5, passed: 2, omittedFailures: 3 }
    expect(snapshot({ coverage: { ...coverage, perFile } }).coverage?.perFile).toEqual({
      ...perFile,
      failures: [],
    })
  })
  it('distinguishes incomplete stability attempts from consistent passes', () => {
    const summary = summarizeStability({
      tests: [null, {}, { attempts: [{ status: 'pass' }, null] }],
    })
    expect(summary).toMatchObject({
      files: 3,
      attempts: 1,
      passed: 1,
      consistentFiles: 0,
      repeatConsistency: 0,
    })
    expect(
      parseStabilitySummary({ ...summary, generatedAt: null, rounds: null, status: null }),
    ).toMatchObject({ generatedAt: '', rounds: 0, status: '', repeatConsistency: 0 })
    expect(parseStabilitySummary(null)).toBeNull()
  })
})

describe('delivery and incident time boundaries', () => {
  it('does not treat a future closure as already resolved', () => {
    const event = {
      eventId: 'incident',
      state: 'closed',
      title: 'queue',
      openedAt: before,
      recoveredAt: '',
      closedAt: after,
    }
    const events = [
      event,
      { ...event, eventId: 'old', closedAt: current },
      { ...event, eventId: 'other', openedAt: after },
    ]
    expect(opsRecoverySummary(events, null, cutoff)).toEqual({
      opened: 2,
      recovered: 0,
      closed: 1,
      mttrSeconds: null,
    })
    expect(unresolvedOpsAsOf(events, cutoff)).toBe(1)
    expect(
      deploymentFailures(
        [
          {
            reqId: 'a',
            state: 'failed',
            recordedAt: before,
            checks: [
              { id: 'smoke', ok: false },
              { id: 'install', ok: false },
            ],
          },
        ],
        null,
        cutoff,
      ),
    ).toEqual([
      { checkId: 'install', count: 1 },
      { checkId: 'smoke', count: 1 },
    ])
  })
  it('uses start time only when finish time is missing and retains undated history only for all-time views', () => {
    const archive = summarizeDeliveryArchive({
      runs: [before, current, after, ''].map((startedAt, i) => ({
        run: String(i),
        main: 'abc',
        startedAt,
        outcome: 'fail',
      })),
    })
    if (!archive) throw new Error('Missing history')
    expect(windowDeliveryArchive(archive, cutoff, cutoff).runs.map((row) => row.run)).toEqual(['1'])
    expect(windowDeliveryArchive(archive, null, cutoff).runs.map((row) => row.run)).toEqual([
      '0',
      '1',
      '3',
    ])
  })
  it('excludes interventions outside the cohort and handles missing dates', () => {
    expect(interventionMinutes([])).toEqual({ minutes: null, unknown: false, reasons: [] })
    const report = buildDeliveryMetrics({
      cutoff: current,
      requirements: [
        {
          reqId: 'fl',
          project: 'p',
          acceptedAt: '0000-invalid',
          requirementVersion: 1,
          status: 'pending',
        },
      ],
      deliveries: [],
      interventions: [
        { reqId: 'other', actor: 'owner', startedAt: before, endedAt: current, reason: 'stop' },
      ],
    })
    expect(report.interventions.totalRequirements).toBe(0)
    expect(report.durations.pending).toEqual([{ reqId: 'fl', status: 'pending', waitedMinutes: 0 }])
  })
  it('counts a budget extension as human involvement even when delivery succeeds', () => {
    const facts = {
      reqId: 'req',
      status: 'accepted',
      versions: 1,
      grants: 0,
      budgetExtensions: 2,
      stops: 0,
      cancellations: 0,
      clarificationQuestions: 0,
      committed: true,
      verification: 'pass',
      deployed: true,
    }
    expect(interventionsOf(facts)).toEqual(['工时延长 2 次'])
    expect(isAutonomousSuccess(facts)).toBe(false)
  })
  it('keeps a measured recovery but avoids claiming a known injection level for legacy records', () => {
    const item = { runId: 'run', scenarioId: 'claim-crash', level: 'legacy', at: current }
    const samples = parseFaultInjectionArchive({
      records: [
        { ...item, recoveryMs: 125 },
        { ...item, runId: 'second', recoveryMs: Number.NaN },
      ],
    })
    if (!samples) throw new Error('missing injections')
    const metrics = computeFaultInjectionMetrics(samples)
    expect(metrics).toMatchObject({ recoverySamples: 1, recoveryP50Ms: 125, recoveryP95Ms: 125 })
    expect(metrics.scenarios.find((row) => row.id === 'claim-crash')).toMatchObject({
      level: null,
      runs: 2,
    })
    expect(parseFaultInjectionArchive({ records: [null] })).toBeNull()
  })
})
