import { describe, expect, it } from 'vitest'
import { judgeVerificationResult } from '../src/domain/verification.js'
import type {
  VerificationArtifact,
  VerificationCheckPlan,
  VerificationCheckRun,
  VerificationEnvironment,
  VerificationPlan,
} from '../src/domain/verification.js'
import { requireValue } from './support/runtime.js'

const artifact: VerificationArtifact = {
  requirementVersion: 1,
  analysisVersion: 1,
  candidateSha256: 'k'.repeat(64),
  workspace: '/tmp/demo-workspace',
}

const environment: VerificationEnvironment = {
  platform: 'linux',
  nodeVersion: 'v24',
  startedAt: '2026-11-08T03:59:00.000Z',
}

function positive(label: string, expectedOutput = 'ok'): VerificationCheckPlan {
  return { label, argv: ['node', '-e', '0'], expectedOutput, expectFailure: false }
}

function negative(label: string, expectedOutput = ''): VerificationCheckPlan {
  return { label, argv: ['node', '-e', '1'], expectedOutput, expectFailure: true }
}

function run(overrides: Partial<VerificationCheckRun> & { label: string }): VerificationCheckRun {
  return {
    argv: ['node', '-e', '0'],
    exitCode: 0,
    timedOut: false,
    aborted: false,
    output: 'ok',
    durationMs: 1,
    ...overrides,
  }
}

function plan(checks: VerificationCheckPlan[]): VerificationPlan {
  return {
    scenarios: [
      { scenario: '主路径', acceptanceCriterion: '可见', method: '命令', required: true, checks },
    ],
  }
}

function judge(checks: VerificationCheckPlan[], runs: VerificationCheckRun[]) {
  return judgeVerificationResult({
    plan: plan(checks),
    artifact,
    checks: runs,
    environment,
    finishedAt: '2026-11-08T04:00:00.000Z',
  })
}

describe('negative control judgement', () => {
  it('accepts a negative control whose failure matches the declared output', () => {
    const result = judge(
      [positive('pos'), negative('neg', 'business rule broken')],
      [
        run({ label: 'pos' }),
        run({ label: 'neg', exitCode: 1, output: 'AssertionError: business rule broken' }),
      ],
    )
    expect(result.verdict).toBe('passed')
  })

  it('rejects a negative control whose failure misses the declared output', () => {
    const result = judge(
      [positive('pos'), negative('neg', 'business rule broken')],
      [
        run({ label: 'pos' }),
        run({ label: 'neg', exitCode: 1, output: 'SyntaxError: unexpected token' }),
      ],
    )
    expect(result.verdict).toBe('failed')
    expect(result.failures.join('；')).toContain('错误对照的失败输出缺少预期片段：neg')
  })

  it('rejects an unrelated script error as proof of the target business error', () => {
    const result = judge(
      [positive('pos'), negative('neg')],
      [
        run({ label: 'pos' }),
        run({ label: 'neg', exitCode: 1, output: "Error: Cannot find module 'left-pad'" }),
      ],
    )
    expect(result.verdict).toBe('failed')
    expect(result.failures.join('；')).toContain('错误对照的失败不是目标业务断言：neg')
  })

  it('rejects a pnpm missing-script failure or a script syntax error as a negative control', () => {
    for (const output of [
      'ERR_PNPM_NO_SCRIPT  Missing script: nonexistent',
      'SyntaxError: Unexpected token',
      'ReferenceError: require is not defined in ES module scope',
    ]) {
      const result = judge(
        [positive('pos'), negative('neg')],
        [run({ label: 'pos' }), run({ label: 'neg', exitCode: 1, output })],
      )
      expect(result.verdict).toBe('failed')
      expect(result.failures.join('；')).toContain('错误对照的失败不是目标业务断言：neg')
    }
  })

  it('keeps abort, timeout and missing exit code as failures', () => {
    for (const [override, expected] of requireValue<
      readonly (readonly [Partial<VerificationCheckRun>, string])[]
    >([
      [{ aborted: true, exitCode: null }, '被中止'],
      [{ timedOut: true, exitCode: null }, '超时'],
      [{ exitCode: null }, '没有真实退出码'],
    ])) {
      const result = judge(
        [positive('pos'), negative('neg')],
        [run({ label: 'pos' }), run({ label: 'neg', ...override })],
      )
      expect(result.verdict).toBe('failed')
      expect(result.failures.join('；')).toContain(expected)
    }
  })
})

it.each([
  ['empty', '', ''],
  ['undeclared', '', 'UNRELATED_FAILURE'],
  ['only whitespace', '   ', 'does not matter'],
  ['missing output', 'INVALID_DOCUMENT', ''],
])(
  'does not count a non-zero exit without the planned failure evidence (%s)',
  (_, expected, output) => {
    const result = judge(
      [positive('pos'), negative('neg', expected)],
      [run({ label: 'pos' }), run({ label: 'neg', output, exitCode: 1 })],
    )
    expect(result.verdict).toBe('failed')
    expect(result.failures.join(' ')).toContain('neg')
  },
)
