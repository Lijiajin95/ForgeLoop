import { describe, expect, it } from 'vitest'
import {
  judgeVerificationResult,
  validateRequirementVerificationPlan,
  verificationControlReadinessIssues,
} from '../src/domain/verification.js'
import type {
  VerificationArtifact,
  VerificationCheckPlan,
  VerificationCheckRun,
  VerificationEnvironment,
  VerificationPlan,
} from '../src/domain/verification.js'

const artifact: VerificationArtifact = {
  candidateSha256: 'k'.repeat(64),
  requirementVersion: 1,
  workspace: '/tmp/demo-workspace',
}

const environment: VerificationEnvironment = {
  platform: 'linux',
  nodeVersion: 'v24',
  startedAt: '2026-11-08T01:59:00.000Z',
}

const positive = (label: string): VerificationCheckPlan => ({
  label,
  argv: ['node', '-e', '0'],
  expectedOutput: 'ok',
  expectFailure: false,
})

const negative = (label: string): VerificationCheckPlan => ({
  label,
  argv: ['node', '-e', '1'],
  expectedOutput: 'invalid input',
  expectFailure: true,
})

function run(label: string, exitCode = 0): VerificationCheckRun {
  return {
    label,
    argv: ['node', '-e', String(exitCode)],
    exitCode,
    timedOut: false,
    aborted: false,
    output: exitCode === 0 ? 'ok' : 'invalid input',
    durationMs: 1,
  }
}

function judge(plan: VerificationPlan, runs: VerificationCheckRun[]) {
  return judgeVerificationResult({
    plan,
    artifact,
    checks: runs,
    environment,
    finishedAt: '2026-11-08T02:00:00.000Z',
  })
}

describe('per-scenario negative control', () => {
  it('rejects a required scenario whose negative control belongs to another scenario', () => {
    const plan: VerificationPlan = {
      scenarios: [
        {
          scenario: '主路径',
          acceptanceCriterion: '可见',
          method: '命令',
          required: true,
          checks: [positive('pos')],
        },
        {
          scenario: '错误路径',
          acceptanceCriterion: '被拒绝',
          method: '命令',
          required: true,
          checks: [positive('pos-2'), negative('neg-2')],
        },
      ],
    }
    const result = judge(plan, [run('pos'), run('pos-2'), run('neg-2', 1)])
    expect(result.verdict).toBe('failed')
    expect(result.failures.join('；')).toContain('必过场景缺少自己的错误对照：主路径')
  })

  it('accepts when each required scenario pairs a positive check with its own negative control', () => {
    const plan: VerificationPlan = {
      scenarios: [
        {
          scenario: '主路径',
          acceptanceCriterion: '可见',
          method: '命令',
          required: true,
          checks: [positive('pos'), negative('neg')],
        },
      ],
    }
    const result = judge(plan, [run('pos'), run('neg', 1)])
    expect(result.verdict).toBe('passed')
  })

  it('keeps plans without a negative control working', () => {
    const plan: VerificationPlan = {
      scenarios: [
        {
          scenario: '主路径',
          acceptanceCriterion: '可见',
          method: '命令',
          required: true,
          checks: [positive('pos')],
        },
      ],
    }
    const result = judge(plan, [run('pos')])
    expect(result.verdict).toBe('passed')
  })

  it('rejects a required scenario that only proves the faulty copy fails', () => {
    // 只有负例没有正向验收：对照成立也不能证明候选本身满足需求。
    const plan: VerificationPlan = {
      scenarios: [
        {
          scenario: '错误路径',
          acceptanceCriterion: '被拒绝',
          method: '命令',
          required: true,
          checks: [negative('neg')],
        },
      ],
    }
    const result = judge(plan, [{ ...run('neg', 1), output: 'target rule broken' }])
    expect(result.verdict).toBe('failed')
    expect(result.failures.join('；')).toContain('必过场景缺少正向验收检查：错误路径')
  })
})

describe('pre-execution negative control readiness', () => {
  it('reports a required scenario whose control belongs to another scenario before commands run', () => {
    const plan: VerificationPlan = {
      scenarios: [
        {
          scenario: '主路径',
          acceptanceCriterion: '可见',
          method: '命令',
          required: true,
          checks: [positive('pos')],
        },
        {
          scenario: '错误路径',
          acceptanceCriterion: '被拒绝',
          method: '命令',
          required: true,
          checks: [positive('pos-2'), negative('neg-2')],
        },
      ],
    }
    expect(verificationControlReadinessIssues(plan)).toContain('必过场景缺少自己的错误对照：主路径')
    expect(
      validateRequirementVerificationPlan(
        { scenarios: ['主路径', '错误路径'], acceptanceCriteria: ['可见', '被拒绝'] },
        plan,
      ),
    ).toContain('必过场景缺少自己的错误对照：主路径')
  })

  it('accepts a plan where every required scenario has its own control and positive check', () => {
    const plan: VerificationPlan = {
      scenarios: [
        {
          scenario: '主路径',
          acceptanceCriterion: '可见',
          method: '命令',
          required: true,
          checks: [positive('pos'), negative('neg')],
        },
        {
          scenario: '错误路径',
          acceptanceCriterion: '被拒绝',
          method: '命令',
          required: true,
          checks: [positive('pos-2'), negative('neg-2')],
        },
      ],
    }
    expect(verificationControlReadinessIssues(plan)).toEqual([])
  })

  it('reports a required scenario with only negative checks but skips scenarios without checks', () => {
    const plan: VerificationPlan = {
      scenarios: [
        {
          scenario: '空场景',
          acceptanceCriterion: '可见',
          method: '命令',
          required: true,
          checks: [],
        },
        {
          scenario: '只有对照',
          acceptanceCriterion: '被拒绝',
          method: '命令',
          required: true,
          checks: [negative('neg')],
        },
        {
          scenario: '有对照的场景',
          acceptanceCriterion: '被拒绝',
          method: '命令',
          required: true,
          checks: [positive('pos'), negative('neg-2')],
        },
      ],
    }
    const issues = verificationControlReadinessIssues(plan)
    expect(issues).toContain('必过场景缺少正向验收检查：只有对照')
    expect(issues.some((issue) => issue.includes('空场景'))).toBe(false)
  })
})

it('requests a target failure assertion before executing a new negative control', () => {
  const plan: VerificationPlan = {
    scenarios: [
      {
        scenario: '主路径',
        acceptanceCriterion: '可见',
        method: '测试',
        required: true,
        checks: [
          positive('pos'),
          { ...negative('neg'), expectedOutput: ' ', argv: ['node', '-e', 'process.exit(1)'] },
        ],
      },
    ],
  }
  expect(
    validateRequirementVerificationPlan(
      { scenarios: ['主路径'], acceptanceCriteria: ['可见'] },
      plan,
    ).join(' '),
  ).toMatch(/neg.*expected_output/)
})
