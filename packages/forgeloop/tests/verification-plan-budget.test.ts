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
  it('flags the dogfood command that placed a test file filter after --', () => {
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

  it('flags a test directory filter left after -- and a test:unit script invocation', () => {
    const plan: VerificationPlan = {
      scenarios: [
        {
          scenario: SCENARIO,
          acceptanceCriterion: CRITERION,
          method: '执行定向测试',
          required: true,
          checks: [
            {
              label: 'directory',
              argv: ['pnpm', '--filter', 'forgeloop-dsh', 'run', 'test', '--', 'tests/unit/'],
              expectedOutput: '',
              expectFailure: false,
            },
            {
              label: 'unit-script',
              argv: [
                'pnpm',
                '--filter',
                'forgeloop-dsh',
                'run',
                'test:unit',
                '--',
                'tests/a.test.ts',
              ],
              expectedOutput: '',
              expectFailure: false,
            },
          ],
        },
      ],
    }
    const issues = verificationArgFilterIssues(plan)
    expect(issues).toHaveLength(2)
    expect(issues[0]).toContain('directory')
    expect(issues[1]).toContain('unit-script')
  })

  it('accepts targeted file and directory filters written directly after the test script', () => {
    const plan: VerificationPlan = {
      scenarios: [
        {
          scenario: SCENARIO,
          acceptanceCriterion: CRITERION,
          method: '执行定向测试',
          required: true,
          checks: [
            {
              label: 'file',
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
              label: 'dir',
              argv: ['pnpm', '--filter', 'forgeloop-dsh', 'run', 'test', 'tests/unit/'],
              expectedOutput: '',
              expectFailure: false,
            },
            {
              label: 'vitest',
              argv: [
                'pnpm',
                '--filter',
                'forgeloop-dsh',
                'exec',
                'vitest',
                'run',
                'tests/coordinator-stall.test.ts',
              ],
              expectedOutput: '',
              expectFailure: false,
            },
          ],
        },
      ],
    }
    expect(verificationArgFilterIssues(plan)).toEqual([])
  })

  it('accepts non-Vitest commands that use -- with a test-looking data file', () => {
    const plan: VerificationPlan = {
      scenarios: [
        {
          scenario: SCENARIO,
          acceptanceCriterion: CRITERION,
          method: '执行脚本',
          required: true,
          checks: [
            {
              label: 'verbose',
              argv: ['node', 'script.js', '--verbose'],
              expectedOutput: '',
              expectFailure: false,
            },
            {
              label: 'data-file',
              argv: ['node', 'script.js', '--', 'fixture.test.ts'],
              expectedOutput: '',
              expectFailure: false,
            },
          ],
        },
      ],
    }
    expect(verificationArgFilterIssues(plan)).toEqual([])
  })

  it('surfaces the filter issue through the full plan validator', () => {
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
    const issues = validateRequirementVerificationPlan(ANALYSIS, plan)
    expect(issues.some((issue) => issue.includes('targeted') && issue.includes('--'))).toBe(true)
  })

  it('checks direct vitest invocations and flag-scoped filters after --', () => {
    const argv = (name: string) => [
      'pnpm',
      '--filter',
      'forgeloop-dsh',
      'run',
      'test',
      '--',
      ...name.split(' '),
    ]
    const labels = ['vitest-direct', 'flag-file', 'flag-dir-then-file', 'file-then-flag']
    const plan: VerificationPlan = {
      scenarios: [
        {
          scenario: SCENARIO,
          acceptanceCriterion: CRITERION,
          method: '执行定向测试',
          required: true,
          checks: [
            {
              label: 'vitest-direct',
              argv: ['vitest', 'run', '--', 'tests/a.test.ts'],
              expectedOutput: '',
              expectFailure: false,
            },
            {
              label: 'flag-file',
              argv: argv('-t tests/b.test.ts'),
              expectedOutput: '',
              expectFailure: false,
            },
            {
              label: 'flag-dir-then-file',
              argv: argv('-t tests/not-file tests/c.test.ts'),
              expectedOutput: '',
              expectFailure: false,
            },
            {
              label: 'file-then-flag',
              argv: argv('tests/a.test.ts -t tests/d.test.ts'),
              expectedOutput: '',
              expectFailure: false,
            },
          ],
        },
      ],
    }
    const issues = verificationArgFilterIssues(plan)
    expect(issues).toHaveLength(labels.length)
    for (const [index, label] of labels.entries()) {
      expect(issues[index]).toContain(label)
    }
  })
})

describe('verification suite selection', () => {
  function planFor(argv: string[]): VerificationPlan {
    return {
      scenarios: [
        {
          scenario: SCENARIO,
          acceptanceCriterion: CRITERION,
          method: '检查公开行为',
          required: true,
          checks: [{ label: 'run89', argv, expectedOutput: '', expectFailure: false }],
        },
      ],
    }
  }

  it.each([
    ['pnpm --filter forgeloop-dsh run test'],
    ['pnpm --filter=forgeloop-dsh test --reporter=dot'],
    ['pnpm run test'],
    ['pnpm -F forgeloop-dsh test'],
    ['pnpm.cmd exec vitest run -c vitest.config.ts'],
    ['pnpm test'],
    ['vitest run --maxWorkers 2'],
    ['vitest run --testTimeout 5000'],
    ['vitest run --test-timeout 5000'],
    ['vitest run --bail 1'],
    ['vitest run --exclude tests/slow.test.ts'],
    ['vitest run --pool threads --retry 2 --environment node'],
    ['vitest run --bail=1 --testTimeout=5000'],
    ['vitest run --unknownOption value'],
    ['vitest run --unknownOption value another'],
    ['vitest run --unknownOption tests/file.test.ts'],
    ['vitest run --testNamePattern'],
    ['vitest run -t --bail 1'],
    ['vitest run --testNamePattern=.*'],
    ['vitest run --testNamePattern='],
    ['pnpm exec vitest run --bail 1 --reporter verbose --coverage'],
    ['pnpm test --testTimeout 5000 --bail 1'],
    ['just test'],
    ['vitest run'],
    ['vitest --run --reporter verbose'],
    ['pnpm exec vitest run --config vitest.config.ts'],
    ['pnpm --filter forgeloop-dsh exec vitest run'],
    ['npx vitest run tests/'],
    ['node node_modules/vitest/vitest.mjs run'],
    ['vitest run --'],
  ])('rejects unrestricted %s and identifies its label', (line) => {
    const issues = validateRequirementVerificationPlan(ANALYSIS, planFor(line.split(' ')))
    expect(issues.some((issue) => issue.includes('run89') && issue.includes('全量'))).toBe(true)
  })

  it.each([
    ['pnpm --filter forgeloop-dsh run test tests/domain.test.ts'],
    ['pnpm --filter forgeloop-dsh run test:fast'],
    ['pnpm exec vitest run tests/unit/ --reporter verbose'],
    ['vitest run -t selected'],
    ['vitest run -t=selected'],
    ['vitest run --testNamePattern selected'],
    ['vitest run --test-name-pattern selected'],
    ['vitest run --testTimeout 5000 tests/a.test.ts'],
    ['vitest run --bail 1 tests/unit/'],
    ['vitest run --silent tests/a.test.ts'],
    ['vitest run --config config.ts --coverage -t selected'],
    ['vitest run --reporter=dot tests/a.test.ts'],
    ['vitest run --testNamePattern=selected'],
    ['node script.js test'],
    ['pnpm run check test'],
    ['node --version'],
    ['vitest --version'],
    ['pnpm exec vitest --help'],
    ['just test-fast'],
    ['pnpm exec test'],
    ['pnpm'],
  ])('allows a targeted check or unrelated arguments in %s', (line) => {
    expect(verificationArgFilterIssues(planFor(line.split(' ')))).toEqual([])
  })
})
