import { describe, expect, it } from 'vitest'
import {
  parseBusinessReview,
  validateBusinessReview,
  type BusinessReview,
} from '../src/domain/business-review.js'

/**
 * 业务终审材料的结构与覆盖规则：模型输出必须可解析、可核对；
 * 缺项、改写、引用未执行命令或证据不在输出里都无法通过。
 */

const SCENARIO = '客户提交需求后自动分析'
const CRITERION = '分析结果写入需求记录'
const RULE = '只有店长可以批量取消订单'
const EDGE = '支付回调延迟时订单保持待确认'
const OUTPUT = 'analysis stored: req-1'

function review(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    verdict: 'pass',
    summary: '业务场景复核通过',
    findings: [],
    blocking: [],
    scenarios: [
      {
        scenario: SCENARIO,
        status: 'pass',
        evidence: OUTPUT,
        commands: ['smoke'],
      },
    ],
    acceptance: [
      {
        criterion: CRITERION,
        status: 'pass',
        evidence: OUTPUT,
        commands: ['smoke'],
      },
    ],
    ...overrides,
  })
}

const runs = [{ label: 'smoke', output: `cmd\n${OUTPUT}\ndone` }]

describe('business review material parsing', () => {
  it('parses a passing review with scenarios and acceptance items', () => {
    const parsed = parseBusinessReview(review())
    expect(parsed.verdict).toBe('pass')
    expect(parsed.scenarios[0]).toMatchObject({ text: SCENARIO, status: 'pass', evidence: OUTPUT })
    expect(parsed.acceptance[0]).toMatchObject({ text: CRITERION, status: 'pass' })
  })

  it('rejects non-object, unknown verdict and contradictory blocking', () => {
    expect(() => parseBusinessReview('[]')).toThrow('必须是 JSON 对象')
    expect(() => parseBusinessReview(review({ verdict: 'ok' }))).toThrow('结论必须是 pass 或 block')
    expect(() => parseBusinessReview(review({ verdict: 'pass', blocking: ['有问题'] }))).toThrow(
      'blocking 必须为空',
    )
    expect(() => parseBusinessReview(review({ verdict: 'block', blocking: [] }))).toThrow(
      '至少一条阻断原因',
    )
  })

  it('rejects missing or malformed lists and items', () => {
    expect(() => parseBusinessReview(review({ scenarios: undefined }))).toThrow('scenarios 数组')
    expect(() => parseBusinessReview(review({ acceptance: undefined }))).toThrow('acceptance 数组')
    expect(() => parseBusinessReview(review({ summary: ' ' }))).toThrow('summary')
    expect(() => parseBusinessReview(review({ findings: [1] }))).toThrow('findings')
    expect(() =>
      parseBusinessReview(
        review({
          scenarios: [{ scenario: ' ', status: 'pass', evidence: OUTPUT, commands: ['smoke'] }],
        }),
      ),
    ).toThrow('scenario')
    expect(() =>
      parseBusinessReview(
        review({
          scenarios: [{ scenario: SCENARIO, status: 'maybe', evidence: OUTPUT, commands: [] }],
        }),
      ),
    ).toThrow('status')
    expect(() =>
      parseBusinessReview(
        review({
          scenarios: [{ scenario: SCENARIO, status: 'pass', evidence: 1, commands: [1] }],
        }),
      ),
    ).toThrow('commands')
  })

  it('accepts block verdicts with at least one blocking reason', () => {
    const parsed = parseBusinessReview(review({ verdict: 'block', blocking: ['关键场景未复现'] }))
    expect(parsed.verdict).toBe('block')
    expect(parsed.blocking).toEqual(['关键场景未复现'])
  })
})

describe('business review coverage validation', () => {
  const base: BusinessReview = parseBusinessReview(review())

  it('passes when every item quotes the verification output', () => {
    expect(
      validateBusinessReview({
        scenarios: [SCENARIO],
        acceptanceCriteria: [CRITERION],
        review: base,
        runs,
      }),
    ).toEqual([])
  })

  it('blocks a review whose verdict is block', () => {
    const blocked = parseBusinessReview(review({ verdict: 'block', blocking: ['未通过'] }))
    expect(
      validateBusinessReview({
        scenarios: [SCENARIO],
        acceptanceCriteria: [CRITERION],
        review: blocked,
        runs,
      })[0],
    ).toContain('业务终审结论为 block')
  })

  it('blocks missing scenarios and acceptance criteria', () => {
    const issues = validateBusinessReview({
      scenarios: [SCENARIO, '另一个场景'],
      acceptanceCriteria: [CRITERION, '另一个标准'],
      review: base,
      runs,
    })
    expect(issues).toContain(`业务终审缺少业务场景：另一个场景`)
    expect(issues).toContain(`业务终审缺少验收标准：另一个标准`)
  })

  it('blocks non-pass items, items without commands and unknown command labels', () => {
    const notVerified = parseBusinessReview(
      review({
        scenarios: [
          { scenario: SCENARIO, status: 'not_verified', evidence: OUTPUT, commands: ['smoke'] },
        ],
      }),
    )
    expect(
      validateBusinessReview({
        scenarios: [SCENARIO],
        acceptanceCriteria: [],
        review: notVerified,
        runs,
      })[0],
    ).toContain('未通过')

    const noCommand = parseBusinessReview(
      review({
        scenarios: [{ scenario: SCENARIO, status: 'pass', evidence: OUTPUT, commands: [] }],
      }),
    )
    expect(
      validateBusinessReview({
        scenarios: [SCENARIO],
        acceptanceCriteria: [],
        review: noCommand,
        runs,
      })[0],
    ).toContain('没有关联测试命令')

    const unknownCommand = parseBusinessReview(
      review({
        scenarios: [{ scenario: SCENARIO, status: 'pass', evidence: OUTPUT, commands: ['other'] }],
      }),
    )
    expect(
      validateBusinessReview({
        scenarios: [SCENARIO],
        acceptanceCriteria: [],
        review: unknownCommand,
        runs,
      })[0],
    ).toContain('引用了未执行的测试命令')
  })

  it('requires business rules and exception boundaries to be verified item by item', () => {
    const covered = parseBusinessReview(
      review({
        business_rules: [{ rule: RULE, status: 'pass', evidence: OUTPUT, commands: ['smoke'] }],
        exceptions: [{ exception: EDGE, status: 'pass', evidence: OUTPUT, commands: ['smoke'] }],
      }),
    )
    expect(
      validateBusinessReview({
        scenarios: [SCENARIO],
        acceptanceCriteria: [CRITERION],
        businessRules: [RULE],
        exceptions: [EDGE],
        review: covered,
        runs,
      }),
    ).toEqual([])

    const issues = validateBusinessReview({
      scenarios: [SCENARIO],
      acceptanceCriteria: [CRITERION],
      businessRules: [RULE],
      exceptions: [EDGE],
      review: base,
      runs,
    })
    expect(issues).toContain(`业务终审缺少业务规则：${RULE}`)
    expect(issues).toContain(`业务终审缺少异常与边界：${EDGE}`)
  })

  it('blocks business rules that failed or cite no executed command', () => {
    const noCommand = parseBusinessReview(
      review({
        business_rules: [{ rule: RULE, status: 'pass', evidence: OUTPUT, commands: [] }],
      }),
    )
    expect(
      validateBusinessReview({
        scenarios: [SCENARIO],
        acceptanceCriteria: [CRITERION],
        businessRules: [RULE],
        review: noCommand,
        runs,
      })[0],
    ).toContain('业务终审业务规则没有关联测试命令')

    const failed = parseBusinessReview(
      review({
        exceptions: [{ exception: EDGE, status: 'fail', evidence: OUTPUT, commands: ['smoke'] }],
      }),
    )
    expect(
      validateBusinessReview({
        scenarios: [SCENARIO],
        acceptanceCriteria: [CRITERION],
        exceptions: [EDGE],
        review: failed,
        runs,
      })[0],
    ).toContain('业务终审异常与边界未通过')
  })

  it('blocks evidence that cannot be found in the cited command output', () => {
    const fabricated = parseBusinessReview(
      review({
        acceptance: [
          { criterion: CRITERION, status: 'pass', evidence: '人工确认无问题', commands: ['smoke'] },
        ],
      }),
    )
    expect(
      validateBusinessReview({
        scenarios: [SCENARIO],
        acceptanceCriteria: [CRITERION],
        review: fabricated,
        runs,
      }),
    ).toContain(`业务终审验收标准证据无法在验证输出中核对：${CRITERION}`)
  })

  it.each([
    { output: '', evidence: 'exit_code: 0', exitCode: 0, ok: false },
    { output: 'exit_code: 0', evidence: 'exit_code: 0', exitCode: 0, ok: false },
    { output: 'handler=owner', evidence: 'handler=system exit_code: 0', exitCode: 0, ok: false },
    { output: 'handler=owner', evidence: 'handler=owner', exitCode: 1, ok: false },
    { output: 'handler=owner', evidence: 'handler=owner', exitCode: null, ok: false },
    { output: 'handler=owner', evidence: 'handler=owner', exitCode: 0, ok: true },
  ])(
    'binds structured acceptance to observed output from a successful positive check: %o',
    ({ output, evidence, exitCode, ok }) => {
      const parsed = parseBusinessReview(
        review({
          points: [{ id: 'BP-1', status: 'pass', evidence: OUTPUT, commands: ['smoke'] }],
          acceptance: [
            {
              id: 'AC-1',
              criterion: 'Show the actual handler',
              status: 'pass',
              evidence,
              commands: ['read'],
            },
          ],
        }),
      )
      const issues = validateBusinessReview({
        scenarios: [],
        acceptanceCriteria: [],
        businessPoints: [{ id: 'BP-1' }],
        acceptanceItems: [{ id: 'AC-1' }],
        review: parsed,
        runs: [...runs, { label: 'read', output, exitCode }],
      })
      if (ok) expect(issues).toEqual([])
      else expect(issues).toEqual(['业务终审验收项证据无法在验证输出中核对：AC-1'])
    },
  )

  it('does not treat a false assertion followed by an exit status as a silent receipt', () => {
    const parsed = parseBusinessReview(
      review({
        acceptance: [
          {
            criterion: CRITERION,
            status: 'pass',
            evidence: 'invented result exit_code: 0',
            commands: ['smoke'],
          },
        ],
      }),
    )
    for (const output of ['', 'different observed result']) {
      const issues = validateBusinessReview({
        scenarios: [],
        acceptanceCriteria: [CRITERION],
        review: parsed,
        runs: [{ label: 'smoke', output, exitCode: 0 }],
      })
      expect(issues).toHaveLength(1)
    }
  })

  it('refuses a silent success receipt for a command with actual output', () => {
    const parsed = parseBusinessReview(
      review({
        acceptance: [
          { criterion: CRITERION, status: 'pass', evidence: 'exitCode: 0', commands: ['smoke'] },
        ],
      }),
    )
    const issues = validateBusinessReview({
      scenarios: [],
      acceptanceCriteria: [CRITERION],
      review: parsed,
      runs: [{ label: 'smoke', output: OUTPUT, exitCode: 0 }],
    })
    expect(issues).toHaveLength(1)
  })

  it('accepts exit-code evidence for silent successful commands', () => {
    const silent = parseBusinessReview(
      review({
        scenarios: [
          {
            scenario: SCENARIO,
            status: 'pass',
            evidence: '（无输出）exit_code: 0',
            commands: ['smoke'],
          },
        ],
        acceptance: [
          {
            criterion: CRITERION,
            status: 'pass',
            evidence: '（无输出）exit_code: 0',
            commands: ['silent'],
          },
        ],
      }),
    )
    expect(
      validateBusinessReview({
        scenarios: [SCENARIO],
        acceptanceCriteria: [CRITERION],
        review: silent,
        runs: [
          { label: 'smoke', output: '', exitCode: 0 },
          { label: 'silent', output: '   ', exitCode: 0 },
        ],
      }),
    ).toEqual([])

    const failedExit = parseBusinessReview(
      review({
        acceptance: [
          {
            criterion: CRITERION,
            status: 'pass',
            evidence: 'exit_code: 0',
            commands: ['silent'],
          },
        ],
      }),
    )
    expect(
      validateBusinessReview({
        scenarios: [SCENARIO],
        acceptanceCriteria: [CRITERION],
        review: failedExit,
        runs: [
          { label: 'smoke', output: `cmd\n${OUTPUT}\ndone`, exitCode: 0 },
          { label: 'silent', output: '', exitCode: 1 },
        ],
      }),
    ).toContain(`业务终审验收标准证据无法在验证输出中核对：${CRITERION}`)
  })
})

describe('business review attribution', () => {
  it('parses attribution with kind, requiresCodeChange and reason', () => {
    const parsed = parseBusinessReview(
      review({
        verdict: 'block',
        blocking: ['缺少可核对的业务字段'],
        attribution: {
          kind: 'missing_evidence',
          requires_code_change: false,
          reason: '命令输出缺少字段实际取值',
        },
      }),
    )
    expect(parsed.attribution).toEqual({
      kind: 'missing_evidence',
      requiresCodeChange: false,
      reason: '命令输出缺少字段实际取值',
    })
  })

  it('maps unknown kinds to unknown and requires a boolean requires_code_change', () => {
    const parsed = parseBusinessReview(
      review({
        attribution: { kind: 'made_up_kind', requires_code_change: true, reason: 'x' },
      }),
    )
    expect(parsed.attribution?.kind).toBe('unknown')
    expect(() => parseBusinessReview(review({ attribution: { kind: 'x', reason: 'y' } }))).toThrow(
      'requires_code_change',
    )
  })

  it('leaves attribution undefined when the review omits it', () => {
    expect(parseBusinessReview(review()).attribution).toBeUndefined()
  })
})

describe('repair routing for inconsistent review attribution', () => {
  it.each([
    'missing_evidence',
    'verification_script_error',
    'verification_plan_error',
    'environment_error',
    'tool_error',
    'requirement_ambiguity',
    'authorization_required',
    'unknown',
    'unsupported',
    'unrecognized',
  ])('keeps %s blocks away from code repair', (kind) => {
    const parsed = parseBusinessReview(
      review({
        verdict: 'block',
        blocking: ['check'],
        attribution: { kind, requires_code_change: true, reason: 'retry' },
      }),
    )
    expect(parsed.attribution?.requiresCodeChange).toBe(false)
  })
  it.each([
    ['', true, false],
    ['   ', true, false],
    ['no repair', false, false],
    ['logic contradicts AC-1', true, true],
  ] as const)(
    'requires explicit evidence and intent for implementation defects (%s)',
    (reason, requested, expected) => {
      const parsed = parseBusinessReview(
        review({
          verdict: 'block',
          blocking: ['AC-1'],
          attribution: { kind: 'implementation_defect', requires_code_change: requested, reason },
        }),
      )
      expect(parsed.attribution?.requiresCodeChange).toBe(expected)
    },
  )
})
