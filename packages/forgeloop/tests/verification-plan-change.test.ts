import { describe, expect, it } from 'vitest'
import { verificationPlanChange, type VerificationPlan } from '../src/domain/verification.js'

function plan(labels: string[]): VerificationPlan {
  return {
    scenarios: [
      {
        scenario: 's1',
        acceptanceCriterion: 'ac',
        method: 'm',
        required: true,
        checks: labels.map((label) => ({
          label,
          argv: ['node', '-e', '0'],
          expectedOutput: '',
          expectFailure: false,
        })),
      },
    ],
  }
}

describe('verification plan change', () => {
  it('returns null for identical plans', () => {
    expect(verificationPlanChange(plan(['a']), plan(['a']))).toBeNull()
  })

  it('reports removed and added check labels', () => {
    const change = verificationPlanChange(
      plan(['s7-artifact-scope']),
      plan(['s7-artifact-scope-portable']),
    )
    expect(change?.removedChecks).toEqual(['s7-artifact-scope'])
    expect(change?.addedChecks).toEqual(['s7-artifact-scope-portable'])
    expect(change?.removedRequiredScenarios).toEqual([])
    expect(change?.removedPointIds).toEqual([])
    expect(change?.removedAcceptanceIds).toEqual([])
    expect(change?.previousDigest).not.toBe(change?.currentDigest)
  })

  it('reports no removed checks when only adding', () => {
    const change = verificationPlanChange(plan(['a']), plan(['a', 'b']))
    expect(change?.removedChecks).toEqual([])
    expect(change?.addedChecks).toEqual(['b'])
  })

  it('reports a shrunk requirement coverage when required scenarios or ids disappear', () => {
    const previous: VerificationPlan = {
      scenarios: [
        {
          scenario: '有进展后停滞',
          acceptanceCriterion: 'ac',
          method: 'm',
          required: true,
          pointIds: ['BP-1'],
          acceptanceIds: ['AC-1'],
          checks: [],
        },
      ],
    }
    const current: VerificationPlan = {
      scenarios: [
        {
          scenario: '有进展后停滞',
          acceptanceCriterion: 'ac',
          method: 'm',
          required: false,
          checks: [],
        },
      ],
    }
    const change = verificationPlanChange(previous, current)
    expect(change?.removedRequiredScenarios).toEqual(['有进展后停滞'])
    expect(change?.removedPointIds).toEqual(['BP-1'])
    expect(change?.removedAcceptanceIds).toEqual(['AC-1'])
  })
})
