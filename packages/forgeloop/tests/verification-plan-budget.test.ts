import { describe, expect, it } from 'vitest'
import {
  MAX_VERIFICATION_COMMANDS,
  validateRequirementVerificationPlan,
  verificationPlanBudgetIssues,
  type VerificationPlan,
} from '../src/domain/verification.js'

const SCENARIO = '同一业务场景'
const CRITERION = '同一验收标准'

const ANALYSIS = {
  scenarios: [SCENARIO],
  acceptanceCriteria: [CRITERION],
  businessRules: [],
  exceptions: [],
}

function planWithRequired(count: number): VerificationPlan {
  return {
    scenarios: Array.from({ length: count }, (_, index) => ({
      scenario: `${SCENARIO} ${index + 1}`,
      acceptanceCriterion: CRITERION,
      method: '命令',
      required: true,
      checks: [],
    })),
  }
}

describe('verification plan command budget', () => {
  it('rejects a required scenario count whose positive-plus-control minimum exceeds the limit', () => {
    const issues = verificationPlanBudgetIssues(planWithRequired(16))
    expect(issues).toHaveLength(1)
    expect(issues[0]).toContain('必过场景 16 个')
    expect(issues[0]).toContain(`超过 ${MAX_VERIFICATION_COMMANDS} 条上限`)
    expect(issues[0]).toContain('必过场景不超过 15 个')
  })

  it('accepts the largest feasible required scenario count', () => {
    expect(verificationPlanBudgetIssues(planWithRequired(15))).toEqual([])
  })

  it('is part of the plan validation so design feedback can fix the budget before execution', () => {
    const issues = validateRequirementVerificationPlan(ANALYSIS, planWithRequired(16))
    expect(issues.some((issue) => issue.includes('必过场景 16 个'))).toBe(true)
  })
})
