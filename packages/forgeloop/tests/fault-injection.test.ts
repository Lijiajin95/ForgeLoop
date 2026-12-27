import { describe, expect, it } from 'vitest'
import {
  FAULT_SCENARIOS,
  computeFaultInjectionMetrics,
  parseFaultInjectionArchive,
  type FaultInjectionRecord,
} from '../src/domain/fault-injection.js'

function record(overrides: Partial<FaultInjectionRecord> = {}): FaultInjectionRecord {
  return {
    runId: 'run-1',
    scenarioId: 'claim-crash',
    level: 'simulated',
    commitSha: 'abc123',
    at: '2026-12-01T00:00:00.000Z',
    detected: true,
    classifiedCorrectly: true,
    recoveryCorrect: true,
    duplicateSideEffects: 0,
    consistencyAnomalies: 0,
    autoRecovered: false,
    recoveryMs: 1000,
    failed: false,
    alert: false,
    humanIntervention: false,
    evidence: 'reports/fault.json',
    ...overrides,
  }
}

describe('fault injection metrics', () => {
  it('exposes the full 15-scenario list with no-record semantics', () => {
    const metrics = computeFaultInjectionMetrics([])
    expect(metrics.scenarios).toHaveLength(FAULT_SCENARIOS.length)
    expect(metrics.scenarios).toHaveLength(15)
    expect(metrics).toMatchObject({
      totalScenarios: 15,
      coveredScenarios: 0,
      scenarioCoverageRate: null,
      records: 0,
      detectionRate: null,
      classificationAccuracy: null,
      recoveryCorrectRate: null,
      autoRecoverySuccessRate: null,
      recoverySamples: 0,
      recoveryP50Ms: null,
      recoveryP95Ms: null,
    })
    expect(metrics.scenarios.every((scenario) => scenario.level === null)).toBe(true)
  })

  it('computes scenario coverage, level strength and outcome rates', () => {
    const metrics = computeFaultInjectionMetrics([
      record(),
      record({
        runId: 'run-2',
        level: 'isolated-real',
        at: '2026-12-02T00:00:00.000Z',
        detected: false,
        classifiedCorrectly: false,
        recoveryCorrect: false,
        autoRecovered: false,
        recoveryMs: 3000,
        duplicateSideEffects: 1,
        consistencyAnomalies: 2,
        failed: true,
        alert: true,
        humanIntervention: true,
      }),
      record({
        runId: 'run-3',
        scenarioId: 'db-failure',
        detected: null,
        classifiedCorrectly: null,
        recoveryCorrect: null,
        autoRecovered: null,
        recoveryMs: null,
      }),
    ])
    expect(metrics).toMatchObject({
      records: 3,
      coveredScenarios: 2,
      scenarioCoverageRate: 13.3,
      byLevel: { simulated: 2, 'isolated-real': 1 },
      detectionRate: 50,
      detectionSamples: 2,
      classificationAccuracy: 50,
      recoveryCorrectRate: 50,
      recoveryCorrectSamples: 2,
      autoRecoverySuccessRate: 0,
      duplicateSideEffects: 1,
      consistencyAnomalies: 2,
      recoverySamples: 2,
      recoveryP50Ms: 1000,
      recoveryP95Ms: 3000,
      failed: 1,
      alerts: 1,
      humanInterventions: 1,
    })
    const scenario = metrics.scenarios.find((item) => item.id === 'claim-crash')
    expect(scenario).toMatchObject({
      level: 'isolated-real',
      runs: 2,
      lastAt: '2026-12-02T00:00:00.000Z',
    })
  })

  it('ignores unknown scenario ids for coverage but keeps their records counted', () => {
    const metrics = computeFaultInjectionMetrics([record({ scenarioId: 'not-in-catalog' })])
    expect(metrics.records).toBe(1)
    expect(metrics.coveredScenarios).toBe(0)
    expect(metrics.scenarioCoverageRate).toBe(0)
  })

  it('parses archived interrupt-drill records and keeps unknown fields null', () => {
    const records = parseFaultInjectionArchive({
      records: [
        {
          runId: 'interrupt-1',
          scenarioId: 'recovery-unknown',
          level: 'isolated-real',
          at: '2026-12-10T17:03:43.855Z',
          detected: null,
          classifiedCorrectly: null,
          recoveryCorrect: true,
          duplicateSideEffects: 0,
          consistencyAnomalies: 0,
          autoRecovered: true,
          recoveryMs: null,
          failed: false,
          alert: false,
          humanIntervention: null,
          evidence: 'summary.json',
        },
      ],
    })
    expect(records).toHaveLength(1)
    expect(records?.[0]).toMatchObject({
      runId: 'interrupt-1',
      scenarioId: 'recovery-unknown',
      level: 'isolated-real',
      recoveryCorrect: true,
      detected: null,
      recoveryMs: null,
      evidence: 'summary.json',
    })
  })

  it('rejects malformed archives and summarizes only fields the drill recorded', () => {
    expect(parseFaultInjectionArchive(null)).toBeNull()
    expect(parseFaultInjectionArchive({ records: [{ runId: 'x' }] })).toBeNull()

    const records = parseFaultInjectionArchive({
      records: [
        {
          runId: 'interrupt-1',
          scenarioId: 'recovery-unknown',
          level: 'isolated-real',
          recoveryCorrect: true,
          autoRecovered: true,
          alert: false,
          duplicateSideEffects: 0,
          consistencyAnomalies: 0,
          failed: false,
        },
        {
          runId: 'interrupt-2',
          scenarioId: 'recovery-unknown',
          level: 'isolated-real',
          recoveryCorrect: true,
          autoRecovered: false,
          alert: true,
          duplicateSideEffects: 0,
          consistencyAnomalies: 0,
          failed: false,
        },
      ],
    })
    const metrics = computeFaultInjectionMetrics(records ?? [])
    expect(metrics).toMatchObject({
      records: 2,
      coveredScenarios: 1,
      scenarioCoverageRate: 6.7,
      detectionRate: null,
      classificationAccuracy: null,
      recoveryCorrectRate: 100,
      autoRecoverySuccessRate: 50,
      duplicateSideEffects: 0,
      consistencyAnomalies: 0,
      recoverySamples: 0,
      recoveryP50Ms: null,
      failed: 0,
      alerts: 1,
    })
  })
})
