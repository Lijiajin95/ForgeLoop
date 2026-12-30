import { describe, expect, it } from 'vitest'
import {
  engineeringCheckIssue,
  openVerificationFailures,
  parseRequirementVerificationPlan,
  unclosedVerificationFailures,
  verificationPlanChange,
  type VerificationFailureAttempt,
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
  it.each([
    { required: false, expectFailure: false },
    { required: true, expectFailure: true },
    { required: true, expectFailure: false },
  ])('requires a mandatory positive engineering check for %o', ({ required, expectFailure }) => {
    const argv = ['node', 'dev-precheck.js']
    const scenario = {
      scenario: 'precheck',
      acceptanceCriterion: 'ready',
      method: 'test',
      required,
      checks: [{ label: 'gate', argv, expectedOutput: '', expectFailure }],
    }
    const issue = engineeringCheckIssue({ scenarios: [scenario] }, argv)
    if (required && !expectFailure) expect(issue).toBeNull()
    else expect(issue).toContain('缺少工程静态门禁')
  })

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

function attemptReport(
  commands: readonly {
    label: string
    argv: string[]
    exitCode: number | null
    aborted?: boolean
  }[],
): string {
  return JSON.stringify({
    verificationPlan: {
      scenarios: [
        {
          scenario: 's',
          checks: [
            { label: 'a', argv: ['node', '-e', '1'], expectFailure: false },
            { label: 'b', argv: ['node', '-e', '2'], expectFailure: false },
            { label: 'neg', argv: ['node', '-e', 'neg'], expectFailure: true },
          ],
        },
      ],
    },
    commands: commands.map((command) => ({
      ...command,
      timedOut: false,
      aborted: command.aborted ?? false,
    })),
  })
}

const failedA: VerificationFailureAttempt = {
  candidateSha256: 'c1',
  attemptNumber: 1,
  failureKind: 'undetermined',
  verifiedAt: '2026-12-22T00:00:00.000Z',
  blocking: ['测试命令失败：a（退出码 1）'],
  reportJson: attemptReport([
    { label: 'a', argv: ['node', '-e', '1'], exitCode: 1 },
    { label: 'b', argv: ['node', '-e', '2'], exitCode: 0 },
    { label: 'neg', argv: ['node', '-e', 'neg'], exitCode: 1 },
  ]),
}

describe('verification failure closure', () => {
  it('opens a failure for a failed positive check and ignores negative controls', () => {
    const open = openVerificationFailures([failedA])
    expect(open).toHaveLength(1)
    expect(open[0]?.label).toBe('a')
    expect(open[0]?.argv).toEqual(['node', '-e', '1'])
  })

  it('closes the failure when the same argv passes in a later attempt', () => {
    const passed: VerificationFailureAttempt = {
      ...failedA,
      attemptNumber: 2,
      verifiedAt: '2026-12-22T00:10:00.000Z',
      reportJson: attemptReport([
        { label: 'a-renamed', argv: ['node', '-e', '1'], exitCode: 0 },
        { label: 'b', argv: ['node', '-e', '2'], exitCode: 0 },
      ]),
    }
    expect(openVerificationFailures([failedA, passed])).toEqual([])
  })

  it('keeps the failure open when a different check passes instead', () => {
    const other: VerificationFailureAttempt = {
      ...failedA,
      attemptNumber: 2,
      reportJson: attemptReport([
        { label: 'b', argv: ['node', '-e', '2'], exitCode: 0 },
        { label: 'neg', argv: ['node', '-e', 'neg'], exitCode: 1 },
      ]),
    }
    expect(openVerificationFailures([failedA, other])).toHaveLength(1)
  })

  it('does not let a declared replacement waive an unresolved check', () => {
    const commands = [
      { label: 'b', argv: ['node', '-e', '2'], exitCode: 0, timedOut: false, aborted: false },
    ]
    const withoutClosure = unclosedVerificationFailures({
      attempts: [failedA],
      plan: plan(['b']),
      commands,
    })
    expect(withoutClosure).toHaveLength(1)
    const badReplacement = unclosedVerificationFailures({
      attempts: [failedA],
      plan: {
        ...plan(['b']),
        failureClosures: [
          {
            argv: ['node', '-e', '1'],
            reason: '等价重写',
            replacementLabel: 'missing-label',
          },
        ],
      },
      commands,
    })
    expect(badReplacement).toHaveLength(1)
    const closed = unclosedVerificationFailures({
      attempts: [failedA],
      plan: {
        ...plan(['b']),
        failureClosures: [{ argv: ['node', '-e', '1'], reason: '等价重写', replacementLabel: 'b' }],
      },
      commands,
    })
    expect(closed).toHaveLength(1)
    const reasonOnly = unclosedVerificationFailures({
      attempts: [failedA],
      commands,
      plan: {
        ...plan(['b']),
        failureClosures: [{ argv: ['node', '-e', '1'], reason: '无需再测' }],
      },
    })
    expect(reasonOnly).toHaveLength(1)
  })

  it('parses failure_closures from the preparation JSON', () => {
    const parsed = parseRequirementVerificationPlan(
      JSON.stringify({
        scenarios: [
          {
            scenario: 's',
            acceptance_criterion: 'ac',
            method: 'm',
            required: true,
            checks: [{ label: 'a', argv: ['node', '-e', '1'] }],
          },
        ],
        change_reason: '上一轮脚本自身报错，等价重写',
        failure_closures: [
          {
            argv: ['node', '-e', '1'],
            reason: '上一轮脚本自身报错，等价重写为 b',
            replacement_label: 'a',
          },
        ],
      }),
    )
    expect(parsed.failureClosures).toEqual([
      {
        argv: ['node', '-e', '1'],
        reason: '上一轮脚本自身报错，等价重写为 b',
        replacementLabel: 'a',
      },
    ])
  })
})

it('refuses unreadable failure history', () => {
  for (const reportJson of [
    '{',
    '{}',
    JSON.stringify({ verificationPlan: { scenarios: [] }, commands: [{}] }),
  ]) {
    expect(() => openVerificationFailures([{ ...failedA, reportJson }])).toThrow()
  }
})
