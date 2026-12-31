import { describe, expect, it } from 'vitest'
import {
  traceabilityOfRecord,
  type VerificationRecordFacts,
} from '../src/domain/verification-record-trace.js'
import {
  parseRequirementVerificationPlan,
  validateRequirementVerificationPlan,
  verificationTraceability,
  type VerificationEvidence,
} from '../src/domain/verification.js'
import type { RequirementAnalysis } from '../src/domain/requirement.js'
import { requireValue } from './support/runtime.js'

const CRITERIA = ['订单状态按操作更新', '重复提交不产生第二条订单']
const PASS_VERDICT: VerificationRecordFacts['verdict'] = 'pass'

const ANALYSIS = {
  scenarios: ['门店按状态处理订单'],
  acceptanceCriteria: CRITERIA,
  businessRules: [],
  exceptions: [],
  businessPoints: [{ id: 'BP-1' }, { id: 'BP-2' }],
  acceptanceItems: [{ id: 'AC-1' }, { id: 'AC-2' }],
}

function planOf(scenarios: Array<Record<string, unknown>>): string {
  return JSON.stringify({ scenarios })
}

function scenario(input: {
  name: string
  criterion: string
  acceptanceIds?: string[]
  pointIds?: string[]
  checks: Array<Record<string, unknown>>
}): Record<string, unknown> {
  return {
    scenario: input.name,
    acceptance_criterion: input.criterion,
    method: '独立工作区按公开接口执行并核对输出',
    required: true,
    ...(input.acceptanceIds ? { acceptance_ids: input.acceptanceIds } : {}),
    ...(input.pointIds ? { point_ids: input.pointIds } : {}),
    checks: input.checks,
  }
}

function positive(label: string, output: string): Record<string, unknown> {
  return {
    label,
    argv: ['node', '-e', `console.log('${output}')`],
    expected_output: output,
    category: 'acceptance',
  }
}

function regression(label: string): Record<string, unknown> {
  return {
    label,
    argv: ['node', '-e', "console.log('regression ok')"],
    expected_output: 'regression ok',
    category: 'regression',
  }
}

function control(label: string): Record<string, unknown> {
  return {
    label,
    argv: [
      'node',
      '-e',
      "if (!require('node:fs').existsSync(process.argv[1])) {console.error('expected failure');process.exitCode=1}",
      'docs/absent-control.md',
    ],
    expected_output: 'expected failure',
    expect_failure: true,
  }
}

describe('per-scenario acceptance evidence', () => {
  it('rejects a required scenario whose acceptance item has no acceptance check', () => {
    const plan = parseRequirementVerificationPlan(
      planOf([
        scenario({
          name: '正常更新订单状态',
          criterion: requireValue(CRITERIA[0]),
          acceptanceIds: ['AC-1'],
          pointIds: ['BP-1'],
          checks: [positive('ac1', 'ac1 ok'), control('ac1-negative')],
        }),
        scenario({
          name: '重复提交订单',
          criterion: requireValue(CRITERIA[1]),
          acceptanceIds: ['AC-2'],
          pointIds: ['BP-2'],
          checks: [regression('regression-only'), control('regression-negative')],
        }),
      ]),
    )
    const issues = validateRequirementVerificationPlan(ANALYSIS, plan)
    expect(issues.join('；')).toContain('必过场景缺少本次验收（acceptance）检查：重复提交订单')
  })

  it('requires each required acceptance item to have its own positive check', () => {
    const plan = parseRequirementVerificationPlan(
      planOf([
        scenario({
          name: '正常更新订单状态',
          criterion: requireValue(CRITERIA[0]),
          acceptanceIds: ['AC-1'],
          pointIds: ['BP-1'],
          checks: [positive('ac1', 'ac1 ok'), control('ac1-negative')],
        }),
        scenario({
          name: '重复提交订单',
          criterion: requireValue(CRITERIA[1]),
          acceptanceIds: ['AC-2'],
          pointIds: ['BP-2'],
          checks: [
            {
              label: 'ac2-negative',
              argv: [
                'node',
                '-e',
                "if (!require('node:fs').existsSync(process.argv[1])) {console.error('expected failure');process.exitCode=1}",
                'docs/absent-control.md',
              ],
              expected_output: 'expected failure',
              expect_failure: true,
            },
            regression('regression-only'),
          ],
        }),
      ]),
    )
    const issues = validateRequirementVerificationPlan(ANALYSIS, plan)
    expect(issues.join('；')).toContain('验收项 AC-2 缺少正向验收检查：重复提交订单')
  })

  it('accepts a plan where every required acceptance item has scenario, positive and control checks', () => {
    const plan = parseRequirementVerificationPlan(
      planOf([
        scenario({
          name: '正常更新订单状态',
          criterion: requireValue(CRITERIA[0]),
          acceptanceIds: ['AC-1'],
          pointIds: ['BP-1'],
          checks: [positive('ac1', 'ac1 ok'), control('ac1-negative')],
        }),
        scenario({
          name: '重复提交订单',
          criterion: requireValue(CRITERIA[1]),
          acceptanceIds: ['AC-2'],
          pointIds: ['BP-2'],
          checks: [positive('ac2', 'ac2 ok'), control('ac2-negative')],
        }),
      ]),
    )
    expect(validateRequirementVerificationPlan(ANALYSIS, plan)).toEqual([])
  })
})

describe('verification traceability', () => {
  const plan = parseRequirementVerificationPlan(
    planOf([
      scenario({
        name: '正常更新订单状态',
        criterion: requireValue(CRITERIA[0]),
        acceptanceIds: ['AC-1'],
        pointIds: ['BP-1'],
        checks: [positive('ac1', 'ac1 ok'), control('ac1-negative')],
      }),
      scenario({
        name: '重复提交订单',
        criterion: requireValue(CRITERIA[1]),
        acceptanceIds: ['AC-2'],
        pointIds: ['BP-2'],
        checks: [positive('ac2', 'ac2 ok'), control('ac2-negative')],
      }),
    ]),
  )

  function evidenceOf(): VerificationEvidence {
    return {
      requirementVersion: 3,
      analysisVersion: 5,
      candidateSha256: 'cand-abc',
      reportSha256: 'sha-report',
      verdict: 'passed',
      runs: [
        {
          label: 'ac1',
          expectFailure: false,
          exitCode: 0,
          timedOut: false,
          aborted: false,
          output: 'ac1 ok',
        },
        {
          label: 'ac1-negative',
          expectFailure: true,
          exitCode: 1,
          timedOut: false,
          aborted: false,
          output: 'expected failure',
        },
        {
          label: 'ac2',
          expectFailure: false,
          exitCode: 0,
          timedOut: false,
          aborted: false,
          output: 'ac2 ok',
        },
        {
          label: 'ac2-negative',
          expectFailure: true,
          exitCode: 1,
          timedOut: false,
          aborted: false,
          output: 'expected failure',
        },
      ],
    }
  }

  const current = {
    requirementVersion: 3,
    analysisVersion: 5,
    candidateSha256: 'cand-abc',
    reportSha256: 'sha-report',
  }

  it('links each acceptance item to its scenario, checks, result and candidate', () => {
    const rows = verificationTraceability({
      acceptanceItems: [
        { id: 'AC-1', given: '订单存在', when: '更新状态', then: '状态变化' },
        { id: 'AC-2', given: '订单已提交', when: '再次提交', then: '不新增订单' },
      ],
      plan,
      evidence: evidenceOf(),
      current,
    })
    expect(rows.map((row) => row.acceptanceId)).toEqual(['AC-1', 'AC-2'])
    const first = requireValue(rows[0])
    expect(first.status).toBe('verified')
    expect(first.scenario).toBe('正常更新订单状态')
    expect(first.checks.map((check) => check.label)).toEqual(['ac1', 'ac1-negative'])
    expect(first.checks[0]).toMatchObject({ status: 'pass', evidence: 'ac1 ok' })
    expect(first.candidateSha256).toBe('cand-abc')
    expect(first.reportSha256).toBe('sha-report')
    expect(first.requirementVersion).toBe(3)
    expect(first.analysisVersion).toBe(5)
  })

  it('does not mark acceptance verified when passing exit codes lack the required evidence', () => {
    const acceptanceItems = [{ id: 'AC-1', given: '订单存在', when: '更新状态', then: '状态变化' }]
    const base = evidenceOf()
    const unrelatedPass: VerificationEvidence = {
      ...base,
      runs: base.runs.map((run, index) =>
        index === 0 ? { ...run, output: 'unrelated test passed' } : run,
      ),
    }
    const positiveRows = verificationTraceability({
      acceptanceItems,
      plan,
      evidence: unrelatedPass,
      current,
    })
    expect(positiveRows[0]?.checks[0]?.status).toBe('fail')
    expect(positiveRows[0]?.status).toBe('failed')

    const unrelatedFailure: VerificationEvidence = {
      ...base,
      runs: base.runs.map((run, index) =>
        index === 1 ? { ...run, output: 'Cannot find module verification/counter.mjs' } : run,
      ),
    }
    const controlRows = verificationTraceability({
      acceptanceItems,
      plan,
      evidence: unrelatedFailure,
      current,
    })
    expect(controlRows[0]?.checks[1]?.status).toBe('fail')
    expect(controlRows[0]?.status).toBe('failed')
  })

  it('keeps acceptance items pending when no execution evidence exists', () => {
    const rows = verificationTraceability({
      acceptanceItems: [{ id: 'AC-1', given: '订单存在', when: '更新状态', then: '状态变化' }],
      plan,
      evidence: null,
      current,
    })
    expect(rows[0]?.status).toBe('pending')
    expect(rows[0]?.checks.every((check) => check.status === 'missing')).toBe(true)
  })

  it('marks older requirement, analysis, candidate or report identities as stale history', () => {
    const stale = [
      { ...evidenceOf(), candidateSha256: 'cand-old' },
      { ...evidenceOf(), requirementVersion: 2 },
      { ...evidenceOf(), analysisVersion: 4 },
      { ...evidenceOf(), reportSha256: 'sha-old' },
    ]
    for (const evidence of stale) {
      const rows = verificationTraceability({
        acceptanceItems: [{ id: 'AC-1', given: '订单存在', when: '更新状态', then: '状态变化' }],
        plan,
        evidence,
        current,
      })
      expect(rows[0]?.status).toBe('stale')
    }
  })
})

describe('verification record traceability', () => {
  const analysis: RequirementAnalysis = {
    analysisVersion: 5,
    requirementVersion: 3,
    goal: '门店订单',
    scenarios: ['门店按状态处理订单'],
    acceptanceCriteria: CRITERIA,
    clarifications: [],
    createdAt: '2026-11-25T00:00:00.000Z',
    acceptanceItems: [
      {
        id: 'AC-1',
        pointIds: ['BP-1'],
        given: '订单存在',
        when: '更新状态',
        then: '状态变化',
      },
    ],
    businessPoints: [
      {
        id: 'BP-1',
        basis: 'user_requirement',
        source: 'owner',
        actor: '门店店员',
        trigger: '提交状态更新',
        behavior: '按状态更新订单',
        rules: [],
        exceptions: { status: 'not_applicable', items: [], reason: '' },
      },
    ],
  }

  const design = [
    {
      scenario: '正常更新订单状态',
      acceptanceCriterion: requireValue(CRITERIA[0]),
      method: '执行命令',
      required: true,
      pointIds: ['BP-1'],
      acceptanceIds: ['AC-1'],
    },
  ]

  function recordOf(analysisVersion = 5) {
    return {
      requirementId: 'req-1',
      planVersion: 1,
      candidateSha256: 'cand-abc',
      requirementVersion: 3,
      workspaceSha256: 'ws',
      verdict: PASS_VERDICT,
      reportJson: JSON.stringify({
        analysisVersion,
        scenarios: [
          {
            scenario: '正常更新订单状态',
            status: 'pass',
            evidence: 'ac1 ok',
            commands: ['ac1'],
          },
        ],
        commands: [{ label: 'ac1', exitCode: 0, timedOut: false, aborted: false }],
      }),
      reportPath: '/tmp/r.json',
      reportSha256: 'sha-report',
      evidenceDir: '/tmp',
      sessionId: 'sess',
      verifiedAt: '2026-11-25T00:00:00.000Z',
    }
  }

  it('maps acceptance items to the recorded scenario, check and candidate', () => {
    const rows = traceabilityOfRecord({ analysis, design, record: recordOf() })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      acceptanceId: 'AC-1',
      scenario: '正常更新订单状态',
      status: 'verified',
      candidateSha256: 'cand-abc',
      reportSha256: 'sha-report',
      requirementVersion: 3,
      analysisVersion: 5,
    })
    expect(rows[0]?.checks[0]).toMatchObject({ label: 'ac1', status: 'pass' })
  })

  it('shows pending without a verification record and stale for older analysis identity', () => {
    const pending = traceabilityOfRecord({ analysis, design, record: null })
    expect(pending[0]?.status).toBe('pending')
    const stale = traceabilityOfRecord({ analysis, design, record: recordOf(4) })
    expect(stale[0]?.status).toBe('stale')
  })
})
