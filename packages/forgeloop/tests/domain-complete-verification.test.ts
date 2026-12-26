import { describe, it, expect } from 'vitest'
import {
  parseRequirementVerificationPlan,
  verificationControlReadinessIssues,
  validateRequirementVerificationPlan,
  verificationPlanChange,
  parseVerificationCheckPreparation,
  judgeVerificationResult,
  verificationTraceability,
  openVerificationFailures,
  unclosedVerificationFailures,
  engineeringCheckIssue,
} from '../src/domain/verification.js'
import { decideVerificationReuse } from '../src/domain/verification-outcome.js'
import { traceabilityOfRecord } from '../src/domain/verification-record-trace.js'
import {
  summarizeVerificationToolCalls,
  describeVerificationToolActivity,
} from '../src/domain/verification-tool-activity.js'
import {
  candidateSelfVerification,
  parseSelfVerificationReport,
} from '../src/domain/self-verification.js'
import { parseBusinessReview } from '../src/domain/business-review.js'
import { classifyVerificationFailure } from '../src/domain/verification-failure.js'

const when = '2026-12-20T00:00:00Z'
const scenario = {
  scenario: 'archive',
  acceptanceCriterion: 'ready',
  method: 'command',
  required: true,
  acceptanceIds: ['AC-1'],
  pointIds: ['BP-1'],
}
const command = {
  label: 'proof',
  argv: ['node', 'verify.mjs'],
  expectedOutput: 'ready',
  expectFailure: false,
}
const plan = { scenarios: [{ ...scenario, checks: [command] }] }
const recorded = {
  label: 'proof',
  argv: command.argv,
  exitCode: 1,
  timedOut: false,
  aborted: false,
  durationMs: 10,
  output: 'unexpected',
}
const old = {
  candidateSha256: 'sha',
  attemptNumber: 1,
  failureKind: 'test_error',
  verifiedAt: when,
}
const identity = {
  requirementVersion: 1,
  analysisVersion: 1,
  candidateSha256: 'sha',
  reportSha256: 'report',
}
describe('verification design and failure history', () => {
  it('requires historical command records and treats unlabelled plan data as insufficient to waive a failure', () => {
    const read = (verificationPlan: unknown, commands?: unknown) =>
      openVerificationFailures([
        { ...old, reportJson: JSON.stringify({ verificationPlan, commands }) },
      ])
    expect(() => read({})).toThrow('历史验证报告缺少命令记录')
    for (const incomplete of [
      {},
      { scenarios: [{}] },
      { scenarios: [{ checks: [{ expectFailure: true }] }] },
    ]) {
      expect(read(incomplete, [recorded])).toMatchObject([
        { label: 'proof', reason: '', attemptNumber: 1 },
      ])
    }
  })
  it('does not close a historical positive failure using a relabelled control', () => {
    const attempt = {
      ...old,
      reportJson: JSON.stringify({ verificationPlan: plan, commands: [recorded] }),
    }
    const current = {
      scenarios: [
        scenario,
        { ...scenario, scenario: 'second', checks: [{ ...command, expectFailure: true }] },
      ],
    }
    expect(
      unclosedVerificationFailures({
        attempts: [attempt],
        plan: current,
        commands: [{ ...recorded, exitCode: 0 }],
      }),
    ).toMatchObject([{ label: 'proof' }])
  })
  it('validates closure fields and never treats a blank replacement as a link', () => {
    const closure = { argv: command.argv, reason: 'renamed' }
    const parse = (patch: unknown) =>
      parseRequirementVerificationPlan(JSON.stringify({ ...plan, failure_closures: patch }))
    expect(() => parse({})).toThrow('failure_closures 必须是数组')
    expect(() => parse([{ ...closure, replacementLabel: false }])).toThrow(
      'replacement_label 必须是字符串',
    )
    expect(
      parse([
        closure,
        { ...closure, replacementLabel: '  ' },
        { ...closure, replacementLabel: ' new-check ' },
      ]).failureClosures,
    ).toEqual([closure, closure, { ...closure, replacementLabel: 'new-check' }])
    expect(() =>
      parseRequirementVerificationPlan(JSON.stringify({ ...plan, changeReason: 1 })),
    ).toThrow('change_reason 必须是字符串')
  })
  it('allows 30 distinct checks, rejects the next one and rejects unknown preparation references', () => {
    const parse = (length: number) =>
      parseRequirementVerificationPlan(
        JSON.stringify({
          scenarios: [
            {
              ...scenario,
              checks: Array.from({ length }, (_, i) => ({
                ...command,
                label: 'proof-' + String(i),
              })),
            },
          ],
        }),
      )
    expect(parse(30).scenarios[0]?.checks).toHaveLength(30)
    expect(() => parse(31)).toThrow('最多 30 条')
    expect(() =>
      parseVerificationCheckPreparation(
        JSON.stringify({ scenarios: [{ scenario: 'missing', checks: [command] }] }),
        plan,
      ),
    ).toThrow('执行准备引用了不存在的场景')
  })
  it('compares historical designs with missing commands and demands a positive acceptance for partially prepared plans', () => {
    const design = { scenarios: [scenario] }
    expect(verificationControlReadinessIssues(design)).toEqual([])
    expect(verificationPlanChange(design, plan)).toMatchObject({
      addedChecks: ['proof'],
      removedChecks: [],
    })
    expect(engineeringCheckIssue(design, command.argv)).toContain('缺少工程静态门禁')
    const partial = { scenarios: [scenario, { ...scenario, scenario: 'ready', checks: [command] }] }
    expect(
      validateRequirementVerificationPlan(
        {
          scenarios: [],
          acceptanceCriteria: [],
          businessPoints: [{ id: 'BP-1' }],
          acceptanceItems: [{ id: 'AC-1' }],
        },
        partial,
      ),
    ).toContain('必过场景缺少本次验收（acceptance）检查：archive')
  })
  it('limits long repair guidance and avoids missing-control diagnostics for optional checks', () => {
    const result = judgeVerificationResult({
      plan: {
        scenarios: [
          { ...scenario, required: false, checks: [command] },
          {
            ...scenario,
            scenario: 'negative',
            checks: [{ ...command, label: 'reject', expectFailure: true }],
          },
        ],
      },
      checks: [
        { ...recorded, guidance: 'a'.repeat(1200) + 'private-tail' },
        { ...recorded, label: 'reject' },
      ],
      artifact: { requirementVersion: 1, candidateSha256: 'sha', workspace: 'workspace' },
      environment: { platform: 'linux', nodeVersion: '26', startedAt: when },
      finishedAt: when,
    })
    expect(result.failures[0]).toContain('a'.repeat(1200) + '…')
    expect(result.failures.join(' ')).not.toContain('private-tail')
    expect(result.failures.join(' ')).not.toContain('缺少自己的错误对照：archive')
  })
  it('keeps legacy checks in the acceptance category with or without recorded results', () => {
    const current = { ...identity }
    const data = { acceptanceItems: [{ id: 'AC-1' }], plan, current }
    expect(verificationTraceability({ ...data, evidence: null })[0]?.checks).toMatchObject([
      { category: 'acceptance', status: 'missing' },
    ])
    const evidence = {
      ...identity,
      verdict: 'passed' as const,
      runs: [{ ...recorded, expectFailure: false, exitCode: 0, output: 'ready' }],
    }
    expect(verificationTraceability({ ...data, evidence })[0]?.checks).toMatchObject([
      { category: 'acceptance', status: 'pass' },
    ])
  })
  it('rejects non-object report data and ignores malformed nested arrays in verification history', () => {
    const analysis = {
      analysisVersion: 1,
      requirementVersion: 1,
      goal: 'archive',
      scenarios: ['archive'],
      acceptanceCriteria: [],
      clarifications: [],
      createdAt: when,
    }
    const record = { ...identity, reportJson: 'null', verdict: 'pass' as const }
    const design = [scenario]
    expect(traceabilityOfRecord({ analysis, record, design })).toEqual([])
    for (const reportJson of [
      'null',
      JSON.stringify({ scenarios: [[], { scenario: 'archive' }], commands: [[]] }),
    ]) {
      const rows = traceabilityOfRecord({
        analysis: {
          ...analysis,
          acceptanceItems: [
            { id: 'AC-1', given: 'ready', when: 'load', then: 'shown', pointIds: ['BP-1'] },
          ],
        },
        record: { ...record, reportJson },
        design,
      })
      expect(rows[0]).toMatchObject({ status: 'pending', checks: [] })
    }
  })
  it('does not turn invalid tool arguments into valid labels or leak the supplied value', () => {
    const activity = summarizeVerificationToolCalls(
      [
        { type: 'tool/result' },
        { type: 'tool/call', data: { name: 'verify', arguments: 'bad token' } },
      ],
      'verify',
    )
    expect(activity).toMatchObject({ totalCalls: 1, missingRequirementId: 1, attemptedLabels: [] })
    expect(describeVerificationToolActivity(activity, [], 'verify')).toBe(
      '本轮调用 verify 1 次；其中 1 次缺少 req_id；没有携带合法 label',
    )
  })
  it('rechecks invalid review material and gives an explicit reason when a failed attempt has no details', () => {
    const input = {
      attempts: 1,
      current: identity,
      latest: {
        ...identity,
        verdict: 'pass' as const,
        attemptNumber: 1,
        failureKind: '',
        blocking: '',
      },
      verificationMaterialValid: true,
      business: { verdict: 'pass' as const, verificationSha256: 'report', materialValid: false },
      maxAttempts: 1,
      retryableKinds: [],
    }
    expect(decideVerificationReuse(input)).toMatchObject({
      action: 'review',
      detail: '业务验收报告文件缺失或摘要不一致；需重新验收',
    })
    expect(
      decideVerificationReuse({ ...input, latest: { ...input.latest, verdict: 'block' } }),
    ).toMatchObject({
      action: 'failed',
      detail:
        '候选 sha… 的独立测试已阻断（尝试 1，未分类）：未记录阻塞原因；需修复后产生新候选再验证',
    })
    const review = parseBusinessReview(
      JSON.stringify({
        verdict: 'block',
        summary: 'missing',
        scenarios: [],
        acceptance: [],
        blocking: ['missing'],
        attribution: { requiresCodeChange: true },
      }),
    )
    expect(review.attribution).toEqual({ kind: 'unknown', reason: '', requiresCodeChange: false })
  })
  it('distinguishes an interrupted process from a confirmed command failure', () => {
    const verdict = classifyVerificationFailure({
      blocking: [],
      commandRuns: [{ ...recorded, exitCode: null }],
    })
    expect(verdict).toMatchObject({ kind: 'environment_error', requiresCodeChange: false })
  })
})

describe('self-verification evidence', () => {
  const red = {
    required: true,
    failing_before: true,
    passing_after: true,
    evidence: 'before and after logs',
    failingCommand: 'check',
    baselineIdentity: 'before',
    failingExitCode: 1,
    failingLog: 'red.log',
    passingCommand: 'check',
    fixedIdentity: 'after',
    passingExitCode: 0,
    passingLog: 'green.log',
  }
  it('rejects missing task evidence', () => {
    expect(candidateSelfVerification({ inputKind: 'problem', reports: [] })).toEqual({
      ok: false,
      reason: '没有可核对的任务自测试报告',
    })
  })
  it.each([
    [{ failingExitCode: 0 }, '红灯必须记录非零退出码'],
    [{ failingExitCode: null }, '红灯必须记录非零退出码'],
    [{ passingLog: '' }, '绿灯缺少真实命令、修复后代码身份或日志'],
    [{ passingExitCode: 1 }, '绿灯必须记录退出码 0'],
  ] as const)('rejects inconsistent red/green claims %o', (patch, message) => {
    const report = parseSelfVerificationReport(
      JSON.stringify({
        mode: 'self',
        risk: 'high',
        black_box: ['archive'],
        red_green: { ...red, ...patch },
      }),
    )
    expect(
      candidateSelfVerification({ inputKind: 'problem', reports: [{ taskId: 'archive', report }] }),
    ).toMatchObject({ ok: false, reason: '任务 archive 自验证不足：' + message })
  })
})
