import { describe, expect, it } from 'vitest'
import {
  traceabilityOfRecord,
  type VerificationRecordFacts,
} from '../src/domain/verification-record-trace.js'
import type { RequirementAnalysis } from '../src/domain/requirement.js'

const analysis: RequirementAnalysis = {
  analysisVersion: 2,
  requirementVersion: 1,
  goal: '门店订单',
  scenarios: ['门店按状态处理订单'],
  acceptanceCriteria: [],
  clarifications: [],
  acceptanceItems: [
    { id: 'AC-1', pointIds: ['BP-1'], given: '订单存在', when: '更新', then: '状态变化' },
  ],
  createdAt: '2026-01-01T00:00:00.000Z',
}

const design = [
  {
    scenario: '正常更新',
    acceptanceCriterion: '状态变化',
    method: '执行',
    required: true,
    acceptanceIds: ['AC-1'],
  },
]

function record(reportJson: string, requirementVersion = 1): VerificationRecordFacts {
  return {
    requirementVersion,
    candidateSha256: 'cand',
    reportSha256: 'sha',
    verdict: 'pass',
    reportJson,
  }
}

describe('verification record trace fallbacks', () => {
  it('treats invalid, non-object and partially malformed reports as having no evidence', () => {
    for (const payload of [
      '{bad',
      '[]',
      JSON.stringify({ scenarios: 'x', commands: 'x' }),
      JSON.stringify({ scenarios: [1, { noScenario: true }], commands: [1, { noLabel: true }] }),
    ]) {
      const rows = traceabilityOfRecord({ analysis, design, record: record(payload) })
      expect(rows[0]?.checks).toEqual([])
      expect(rows[0]?.status).toBe('pending')
    }
    const malformed = traceabilityOfRecord({
      analysis,
      design,
      record: record(
        JSON.stringify({
          scenarios: [{ scenario: '正常更新', commands: [1, 'ac1'] }],
          commands: [{ label: 'ac1', exitCode: 'x', timedOut: 'x', aborted: 'x', output: 1 }],
        }),
      ),
    })
    expect(malformed[0]?.checks[0]).toMatchObject({ label: 'ac1', status: 'fail' })
    expect(malformed[0]?.status).toBe('failed')
  })

  it('matches report scenarios by exact name, colon suffix and prefix', () => {
    for (const scenario of ['正常更新', '正常更新：附加说明', '正常更新（附加）']) {
      const rows = traceabilityOfRecord({
        analysis,
        design,
        record: record(
          JSON.stringify({
            scenarios: [{ scenario, status: 'pass', evidence: 'ok', commands: ['ac1'] }],
            commands: [{ label: 'ac1', exitCode: 0, timedOut: false, aborted: false }],
          }),
        ),
      })
      expect(rows[0]?.checks[0]).toMatchObject({ label: 'ac1', status: 'pass' })
      expect(rows[0]?.status).toBe('verified')
    }
  })

  it('falls back to -1 analysis version for an older requirement and reads artifact version', () => {
    const older = traceabilityOfRecord({
      analysis,
      design,
      record: record(JSON.stringify({}), 1),
    })
    expect(older[0]?.analysisVersion).toBe(2)
    const stale = traceabilityOfRecord({
      analysis,
      design,
      record: record(JSON.stringify({}), 0),
    })
    expect(stale[0]?.analysisVersion).toBe(-1)
    const artifact = traceabilityOfRecord({
      analysis,
      design,
      record: record(JSON.stringify({ artifact: { analysisVersion: 3 } })),
    })
    expect(artifact[0]?.analysisVersion).toBe(3)
  })
})

describe('canonical report evidence tail', () => {
  it('uses the bounded outputTail as the check evidence', () => {
    const rows = traceabilityOfRecord({
      analysis,
      design,
      record: record(
        JSON.stringify({
          scenarios: [{ scenario: '正常更新', commands: ['ac1'] }],
          commands: [
            { label: 'ac1', exitCode: 0, timedOut: false, aborted: false, outputTail: 'ac1 ok' },
          ],
        }),
      ),
    })
    expect(rows[0]?.checks[0]).toMatchObject({ label: 'ac1', status: 'pass', evidence: 'ac1 ok' })
    expect(rows[0]?.status).toBe('verified')
  })
})
