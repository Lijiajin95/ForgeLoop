import { describe, expect, it } from 'vitest'
import {
  parseRequirementVerificationPlan,
  verificationPlanChange,
  type VerificationPlan,
} from '../src/domain/verification.js'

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

describe('verification plan change semantics', () => {
  it('reports a check whose argv or expected output changed under the same label', () => {
    const before = plan(['a'])
    const base = before.scenarios[0]
    if (base === undefined) throw new Error('missing scenario fixture')
    const after: VerificationPlan = {
      scenarios: [
        {
          ...base,
          checks: [
            {
              label: 'a',
              argv: ['node', '-e', '1'],
              expectedOutput: 'different',
              expectFailure: false,
            },
          ],
        },
      ],
    }
    const change = verificationPlanChange(before, after)
    expect(change?.changedChecks).toEqual(['a'])
    expect(change?.removedChecks).toEqual([])
    expect(change?.addedChecks).toEqual([])
  })

  it('excludes changeReason from the plan digest so only scenarios count', () => {
    const withReason: VerificationPlan = { ...plan(['a']), changeReason: '修复脚本自身错误' }
    expect(verificationPlanChange(plan(['a']), withReason)).toBeNull()
  })

  it('parses change_reason from the preparation JSON', () => {
    const parsed = parseRequirementVerificationPlan(
      JSON.stringify({
        scenarios: [
          {
            scenario: 's',
            acceptance_criterion: 'ac',
            method: 'm',
            required: true,
            checks: [{ label: 'a', argv: ['node', '-e', '0'] }],
          },
        ],
        change_reason: '上一轮脚本 TypeError，等价重写',
      }),
    )
    expect(parsed.changeReason).toBe('上一轮脚本 TypeError，等价重写')
  })
})
