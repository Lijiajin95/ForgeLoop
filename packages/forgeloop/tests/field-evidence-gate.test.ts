import { describe, expect, it } from 'vitest'
import {
  missingFieldEvidence,
  requirementFieldTokens,
  type VerificationPlan,
} from '../src/domain/verification.js'

const PLAN: VerificationPlan = {
  scenarios: [
    {
      scenario: '四态判定',
      acceptanceCriterion: 'ac',
      method: 'm',
      required: true,
      checks: [],
    },
    {
      scenario: '回归',
      acceptanceCriterion: 'ac',
      method: 'm',
      required: false,
      checks: [],
    },
  ],
}

describe('requirement field evidence gate', () => {
  it('extracts fields declared as identifier（中文说明）', () => {
    const text =
      '返回：state（状态标识）、evidence（相关证据）、waitingFor（等待条件）、handler（谁可以处理：owner / system）'
    expect(requirementFieldTokens(text)).toEqual(['state', 'evidence', 'waitingFor', 'handler'])
  })

  it('does not extract tokens from requirements without that declaration form', () => {
    expect(requirementFieldTokens('看门狗收口时写入最后一次可观测进展时间')).toEqual([])
    expect(requirementFieldTokens('返回 state, evidence and handler 字段')).toEqual([])
  })

  it('blocks when no required scenario evidence contains any field token', () => {
    const issue = missingFieldEvidence(
      PLAN,
      [
        { scenario: '四态判定', evidence: 'Tests 4 passed' },
        { scenario: '回归', evidence: 'state=auto_advance_disabled' },
      ],
      ['state', 'evidence', 'waitingFor', 'handler'],
    )
    expect(issue).toContain('state、evidence、waitingFor、handler')
  })

  it('reads the full check output, not only the 200-char evidence excerpt', () => {
    const issue = missingFieldEvidence(
      PLAN,
      [
        {
          scenario: '四态判定',
          evidence: 'PLAIN_RUN_OK ✓ tests/auto-advance-reason.test.ts ...',
          checks: [{ output: `${'x'.repeat(500)}\n state=auto_advance_disabled` }],
        },
      ],
      ['state', 'evidence', 'waitingFor', 'handler'],
    )
    expect(issue).toBeNull()
  })

  it('passes when required scenario evidence contains a field token, and skips without tokens', () => {
    expect(
      missingFieldEvidence(
        PLAN,
        [{ scenario: '四态判定', evidence: 'state=auto_advance_disabled evidence=["配置"]' }],
        ['state', 'evidence', 'waitingFor', 'handler'],
      ),
    ).toBeNull()
    expect(
      missingFieldEvidence(PLAN, [{ scenario: '四态判定', evidence: 'stall-note-ok' }], []),
    ).toBeNull()
  })
})
