import { describe, expect, it } from 'vitest'
import { resolveRequirementAuthorization } from '../src/domain/authorization.js'
import { analysisSpecOf, validateSpec } from '../src/domain/spec.js'
import { parseBusinessReview } from '../src/domain/business-review.js'
import { outsideActiveSource } from '../src/domain/language.js'
import { parseTaskPlanDraft } from '../src/domain/task-plan.js'
import {
  parseVerificationCheckPreparation,
  validateExceptionMarkers,
} from '../src/domain/verification.js'

const now = '2026-12-10T00:00:00Z'
describe('versioned authorization and scope', () => {
  it('keeps stale approval information when system admission is also blocked', () => {
    const identity = { requirementId: 'req-pay', requirementVersion: 2, planVersion: 3 }
    const result = resolveRequirementAuthorization({
      requirementVersion: 2,
      plan: identity,
      approval: {
        requirementId: 'req-pay',
        planVersion: 2,
        approvedBy: 'owner',
        approvedAt: now,
        source: 'test',
      },
      admission: { requirementVersion: 2, admissionId: 'a', decision: 'block', reason: 'pending' },
    })
    expect(result).toEqual({
      status: 'stale',
      authorization: null,
      reason: '批准绑定任务包 v2，当前任务包 v3；旧版本批准不能驱动新任务包',
    })
  })
  it('keeps numeric ID ordering when pre-numbered records coexist with legacy text identifiers', () => {
    const point = {
      basis: 'user_requirement' as const,
      source: 'Show payment methods',
      actor: 'buyer',
      trigger: 'request',
      behavior: 'list methods',
      rules: [],
      exceptions: { status: 'assessed' as const, items: [], reason: '' },
    }
    const previous = analysisSpecOf({
      businessPoints: [
        { ...point, id: 'legacy' },
        { ...point, id: 'BP-5' },
      ],
    })
    const verify = (id: string) =>
      validateSpec({
        inputKind: 'requirement',
        complete: false,
        previous,
        requirementTexts: [point.source],
        spec: analysisSpecOf({
          businessPoints: [{ ...point, id }],
          acceptanceItems: [
            {
              id: 'AC-1',
              pointIds: [id],
              given: 'signed in',
              when: 'select payment method',
              then: 'methods visible',
            },
          ],
        }),
      })
    expect(() => verify('BP-4')).toThrow('新编号 BP-4 必须大于既有最大编号')
    expect(() => verify('BP-6')).not.toThrow()
  })
  it('reports configured language roots verbatim for out-of-scope files only', () => {
    const plan = parseTaskPlanDraft(
      {
        tasks: [
          {
            taskId: 'pay',
            goal: 'payment flow',
            files: ['src/pay.ts', 'web/index.ts'],
            acceptance: 'payment succeeds',
            testCommand: ['node', 'verify.js'],
          },
        ],
      },
      { project: 'demo', requirementId: 'pay', requirementVersion: 1, planVersion: 1, now },
    )
    expect(outsideActiveSource(plan, [])).toEqual([])
    expect(outsideActiveSource(plan, ['src/', 'tests/'])).toEqual([
      {
        taskId: 'pay',
        field: 'files',
        value: 'web/index.ts',
        reason: '文件不在当前活动工程范围（src/、tests/）',
      },
    ])
  })
})

describe('verification and review input boundaries', () => {
  const scenario = {
    scenario: 'refund',
    acceptanceCriterion: 'fails for invalid token',
    required: true,
    method: 'command',
  }
  const check = {
    label: 'negative',
    argv: ['node', 'verify.mjs'],
    expectedOutput: 'invalid-token',
    expectFailure: true,
  }
  const design = { scenarios: [scenario] }
  const prepare = (reason: Record<string, unknown>) =>
    JSON.stringify({ ...reason, scenarios: [{ scenario: 'refund', checks: [check] }] })
  it('uses the last usable preparation and preserves legacy and current reasons', () => {
    const first = prepare({ change_reason: 'old' })
    const second = prepare({ changeReason: 'updated control' })
    expect(parseVerificationCheckPreparation(first, design).changeReason).toBe('old')
    const final = parseVerificationCheckPreparation(first + '\n' + second, design)
    expect(final).toMatchObject({
      changeReason: 'updated control',
      scenarios: [{ scenario: 'refund', checks: [check] }],
    })
    expect(() =>
      parseVerificationCheckPreparation('{"scenarios":[{"checks":[]}]}', design),
    ).toThrow('测试执行准备没有可解析的 scenarios JSON')
  })
  it('allows script-managed exception input but rejects implicit reliance on repository state', () => {
    const validate = (argv: string[]) =>
      validateExceptionMarkers(['失败时输出 invalid-token'], {
        scenarios: [{ ...scenario, checks: [{ ...check, argv }] }],
      })
    expect(validate(['node', 'verification/invalid-token.mjs'])).toEqual([])
    expect(validate(check.argv)).toEqual([
      '测试方案的异常断言命令必须自建临时输入（不要依赖候选仓库状态）：negative',
    ])
  })
  const review = (fields: Record<string, unknown> = {}) =>
    parseBusinessReview(
      JSON.stringify({
        verdict: 'pass',
        summary: 'ok',
        scenarios: [{ scenario: 'refund', status: 'pass' }],
        acceptance: [],
        ...fields,
      }),
    )
  it('defaults optional lists independently but always requires a reason when blocking', () => {
    expect(review()).toMatchObject({ blocking: [], findings: [], scenarios: [{ commands: [] }] })
    expect(() => review({ verdict: 'block', blocking: [] })).toThrow(
      '业务终审结论为 block 时必须给出至少一条阻断原因',
    )
    expect(review({ verdict: 'block', blocking: [' missing evidence '] }).blocking).toEqual([
      'missing evidence',
    ])
  })
  it.each([
    [{ findings: 42 }, 'findings 必须是字符串数组'],
    [{ blocking: ['  '] }, 'blocking 必须是非空字符串'],
    [
      { scenarios: [{ scenario: 'refund', status: 'pass', commands: [''] }] },
      'scenarios[0].commands 必须是非空字符串',
    ],
  ] as const)('rejects malformed optional evidence %o', (fields, message) => {
    expect(() => review(fields)).toThrow(message)
  })
})
