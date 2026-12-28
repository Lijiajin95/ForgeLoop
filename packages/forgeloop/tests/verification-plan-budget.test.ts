import { describe, expect, it } from 'vitest'
import {
  MAX_VERIFICATION_COMMANDS,
  validateRequirementVerificationPlan,
  verificationArgFilterIssues,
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

describe('verification command argument filters', () => {
  it('flags a test file filter placed after -- because vitest would run the whole suite', () => {
    const plan: VerificationPlan = {
      scenarios: [
        {
          scenario: SCENARIO,
          acceptanceCriterion: CRITERION,
          method: '执行定向测试',
          required: true,
          checks: [
            {
              label: 'targeted',
              argv: [
                'pnpm',
                '--filter',
                'forgeloop-dsh',
                'run',
                'test',
                '--',
                'tests/coordinator-stall.test.ts',
              ],
              expectedOutput: '',
              expectFailure: false,
            },
          ],
        },
      ],
    }
    const issues = verificationArgFilterIssues(plan)
    expect(issues).toHaveLength(1)
    expect(issues[0]).toContain('targeted')
    expect(issues[0]).toContain('--')
  })

  it('accepts a filtered test command without the -- separator and unrelated -- arguments', () => {
    const plan: VerificationPlan = {
      scenarios: [
        {
          scenario: SCENARIO,
          acceptanceCriterion: CRITERION,
          method: '执行定向测试',
          required: true,
          checks: [
            {
              label: 'targeted',
              argv: [
                'pnpm',
                '--filter',
                'forgeloop-dsh',
                'run',
                'test',
                'tests/coordinator-stall.test.ts',
              ],
              expectedOutput: '',
              expectFailure: false,
            },
            {
              label: 'flag',
              argv: ['node', 'script.js', '--verbose'],
              expectedOutput: '',
              expectFailure: false,
            },
          ],
        },
      ],
    }
    expect(verificationArgFilterIssues(plan)).toEqual([])
  })
})
