import { afterEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveConfig } from '../src/config.js'
import {
  computeFaultInjectionMetrics,
  parseFaultInjectionArchive,
} from '../src/domain/fault-injection.js'
import { quantile } from '../src/domain/dev-metrics.js'
import {
  computeVerificationEfficiency,
  type VerificationReportFact,
} from '../src/domain/test-metrics.js'
import { deliveryMetricsSnapshot } from '../src/runtime/delivery-metrics.js'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { arrayFieldOf, recordOf, stringFieldOf } from './support/runtime.js'

const roots: string[] = []
const runtimes: ForgeLoopRuntime[] = []
const NOON = '2026-11-16T12:00:00.000Z'

afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.close()
  for (const root of roots.splice(0)) {
    rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
  }
})

function runtimeWith(root: string): ForgeLoopRuntime {
  return new ForgeLoopRuntime({
    ctx: {},
    config: resolveConfig(
      {
        project: 'demo',
        projectPath: root,
        recordsRoot: join(root, '.forgeloop'),
        agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
      },
      root,
    ),
    now: () => new Date('2026-11-16T10:00:00.000Z'),
  })
}

function submitRequirement(runtime: ForgeLoopRuntime, text: string): string {
  const result = runtime.submit({ text, by: 'owner', source: 'test', analyze: false })
  if (!result.ok) throw new Error(result.message)
  return stringFieldOf(result.data, 'reqId')
}

function reportFact(
  attemptId: string,
  verifiedAt: string,
  preparedStartedAt: string | null,
  attemptNumber: number,
): VerificationReportFact {
  const reportJson = JSON.stringify({
    attemptId,
    reqId: 'r1',
    planVersion: 1,
    requirementVersion: 1,
    candidateSha256: 'c1',
    attemptNumber,
    workspaceSha256: 'ws1',
  })
  return {
    attemptId,
    reqId: 'r1',
    planVersion: 1,
    candidateSha256: 'c1',
    requirementVersion: 1,
    attemptNumber,
    verdict: 'pass',
    failureKind: '',
    reportJson,
    verifiedAt,
    preparedStartedAt,
    workspaceSha256: 'ws1',
    reportSha256: createHash('sha256').update(reportJson).digest('hex'),
    project: 'forgeloop',
  }
}

describe('scenario metrics boundaries', () => {
  it('uses now for blank delivery cutoffs and trims an explicit cutoff', () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-scenario-metrics-'))
    roots.push(root)
    const runtime = runtimeWith(root)
    runtimes.push(runtime)
    submitRequirement(runtime, '需求 A')
    for (const cutoff of ['', '   ', '\t\n']) {
      const result = deliveryMetricsSnapshot(runtime, { now: () => NOON, cutoff })
      expect(result.ok, result.message).toBe(true)
      expect(stringFieldOf(result.data, 'cutoff')).toBe(NOON)
      const groups = arrayFieldOf(recordOf(result.data), 'groups')
      expect(groups).toHaveLength(1)
      expect(recordOf(groups[0])).toMatchObject({ accepted: 1, delivered: 0 })
    }
    const trimmed = deliveryMetricsSnapshot(runtime, {
      now: () => NOON,
      cutoff: `  ${NOON}  `,
    })
    expect(trimmed.ok, trimmed.message).toBe(true)
    expect(stringFieldOf(trimmed.data, 'cutoff')).toBe(NOON)
  })

  it('samples only valid verification wall-clock intervals inside inclusive window bounds', () => {
    const efficiency = computeVerificationEfficiency({
      reports: [
        reportFact('a0', '2026-12-01T07:59:59.999Z', '2026-12-01T07:58:00.000Z', 1),
        reportFact('a1', '2026-12-01T08:00:00.000Z', '2026-12-01T07:59:00.000Z', 2),
        reportFact('a2', '2026-12-01T08:00:15.000Z', '', 3),
        reportFact('a3', '2026-12-01T08:00:20.000Z', 'not-a-time', 4),
        reportFact('a4', '2026-12-01T08:00:30.000Z', '2026-12-01T08:00:00.000Z', 5),
        reportFact('a5', '2026-12-01T08:00:30.001Z', '2026-12-01T08:00:00.000Z', 6),
      ],
      from: new Date('2026-12-01T08:00:00.000Z'),
      to: new Date('2026-12-01T08:00:30.000Z'),
    })
    expect(efficiency).toMatchObject({
      attempts: 4,
      wallClockSamples: 2,
      wallClockP50Ms: 30000,
      wallClockP95Ms: 60000,
    })
  })

  it('uses nearest-rank percentiles for even samples and measured state overrides empty state', () => {
    expect(quantile([15, 5, 25, 10], 'stale')).toEqual({
      state: 'measured',
      samples: 4,
      p50Minutes: 10,
      p90Minutes: 25,
    })
  })

  it('keeps the strongest injection level and counts zero-millisecond recovery samples', () => {
    const records = parseFaultInjectionArchive({
      records: [
        {
          runId: 'run-strong',
          scenarioId: 'claim-crash',
          level: 'isolated-real',
          at: '2026-12-02T00:00:00.000Z',
          recoveryMs: 400,
        },
        {
          runId: 'run-weak',
          scenarioId: 'claim-crash',
          level: 'simulated',
          at: '2026-12-01T00:00:00.000Z',
          recoveryMs: 0,
        },
      ],
    })
    if (records === null) throw new Error('故障注入归档应可解析')
    const metrics = computeFaultInjectionMetrics(records)
    expect(metrics.scenarios.find((scenario) => scenario.id === 'claim-crash')).toMatchObject({
      level: 'isolated-real',
      runs: 2,
      lastAt: '2026-12-02T00:00:00.000Z',
    })
    expect(metrics).toMatchObject({
      records: 2,
      coveredScenarios: 1,
      scenarioCoverageRate: 6.7,
      byLevel: { 'isolated-real': 1, simulated: 1 },
      detectionRate: null,
      recoverySamples: 2,
      recoveryP50Ms: 0,
      recoveryP95Ms: 400,
      failed: 0,
    })
  })
})
