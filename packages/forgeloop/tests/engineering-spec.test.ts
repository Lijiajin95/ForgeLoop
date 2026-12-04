import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { parseAnalysisDraft, type RequirementAnalysis } from '../src/domain/requirement.js'
import { requireValue } from './support/runtime.js'
import {
  classifySpecChange,
  parseSpecFields,
  requirementStageGaps,
  specTraceability,
  validateSpec,
  type AnalysisSpec,
  type ProblemStatement,
  type UiMapEntry,
} from '../src/domain/spec.js'

const point = (overrides: Record<string, unknown> = {}) => ({
  id: 'BP-1',
  basis: 'user_requirement',
  source: '订单页按状态筛选',
  actor: '店长',
  trigger: '打开订单列表时',
  behavior: '按状态筛选订单',
  rules: ['只有店长可以批量取消订单'],
  exceptions: { status: 'assessed', items: ['支付回调延迟时订单保持待确认'], reason: '' },
  ...overrides,
})

const acceptance = (overrides: Record<string, unknown> = {}) => ({
  id: 'AC-1',
  point_ids: ['BP-1'],
  given: '订单列表存在三种状态的订单',
  when: '店长选择“已完成”筛选',
  then: '列表只显示已完成的订单',
  ...overrides,
})

const quality = (overrides: Record<string, unknown> = {}) => ({
  id: 'QA-1',
  kind: 'performance',
  metric: '订单列表首屏加载时间',
  target: 'P95 ≤ 2 秒',
  measure: '验证阶段用压测脚本取 P95',
  point_ids: ['BP-1'],
  acceptance_ids: ['AC-1'],
  ...overrides,
})

const dataRequirement = (overrides: Record<string, unknown> = {}) => ({
  id: 'DATA-1',
  entity: '订单',
  fields: [{ name: 'status', type: 'enum', constraints: 'pending/completed/cancelled' }],
  retention: '订单取消后保留 1 年',
  pii: false,
  point_ids: ['BP-1'],
  acceptance_ids: ['AC-1'],
  ...overrides,
})

const parsed = (overrides: Record<string, unknown> = {}) =>
  parseSpecFields({
    business_points: [point()],
    acceptance_criteria: [acceptance()],
    ...overrides,
  })

function specOf(overrides: Partial<AnalysisSpec> = {}): AnalysisSpec {
  const fields = parsed()
  return {
    scope: [],
    points: fields.points,
    acceptance: fields.acceptance,
    assumptions: [],
    conflicts: [],
    references: [],
    uiMap: [],
    samples: [],
    quality: [],
    data: [],
    opportunities: [],
    solutions: [],
    ...overrides,
  }
}

function validate(
  spec: AnalysisSpec,
  input: { inputKind?: 'requirement' | 'problem'; complete?: boolean } = {},
) {
  validateSpec({
    spec,
    complete: input.complete ?? true,
    inputKind: input.inputKind ?? 'requirement',
    requirementTexts: ['订单页按状态筛选'],
  })
}

function expectQualityArtifact(latest: RequirementAnalysis): void {
  expect(latest.quality?.[0]?.id).toBe('QA-1')
  expect(latest.quality?.[0]?.target).toBe('P95 ≤ 2 秒')
  expect(latest.data?.[0]?.entity).toBe('订单')
  expect(latest.data?.[0]?.fields[0]?.name).toBe('status')
  expect(latest.scope).toEqual(['订单页按状态筛选'])
  expect(latest.prototype?.status).toBe('pending')
}

function expectProblemArtifact(latest: RequirementAnalysis): void {
  expect(latest.problem?.phenomenon).toBe('订单页加载后空白')
  expect(latest.problem?.fixCriteria).toBe('订单列表显示全部订单')
}

describe('engineering spec artifacts', () => {
  it('parses quality attributes and data requirements into camel case fields', () => {
    const fields = parsed({
      quality_attributes: [quality()],
      data_requirements: [dataRequirement()],
    })
    expect(fields.quality).toEqual([
      {
        id: 'QA-1',
        kind: 'performance',
        metric: '订单列表首屏加载时间',
        target: 'P95 ≤ 2 秒',
        measure: '验证阶段用压测脚本取 P95',
        pointIds: ['BP-1'],
        acceptanceIds: ['AC-1'],
      },
    ])
    expect(fields.data[0]).toMatchObject({
      id: 'DATA-1',
      entity: '订单',
      pii: false,
      pointIds: ['BP-1'],
      fields: [{ name: 'status', type: 'enum', constraints: 'pending/completed/cancelled' }],
    })
  })

  it('rejects quality attributes without a measurable target', () => {
    expect(() => {
      validate(specOf({ quality: parsed({ quality_attributes: [quality()] }).quality }))
    }).not.toThrow()
    const unmeasurable = parsed({
      quality_attributes: [quality({ target: '尽快完成' })],
    }).quality
    expect(() => {
      validate(specOf({ quality: unmeasurable }))
    }).toThrow('目标必须可度量')
  })

  it('rejects quality attributes with unknown kinds or missing mapping', () => {
    expect(() => parsed({ quality_attributes: [quality({ kind: 'speed' })] })).toThrow(
      'kind 必须是 performance',
    )
    const unmapped = parsed({
      quality_attributes: [quality({ point_ids: [], acceptance_ids: [] })],
    })
    expect(() => {
      validate(specOf({ quality: unmapped.quality }))
    }).toThrow('必须至少关联')
  })

  it('requires a retention policy for personal data and a field list', () => {
    expect(() =>
      parsed({ data_requirements: [dataRequirement({ pii: true, retention: '' })] }),
    ).toThrow('标记为个人信息时必须给出保留期')
    expect(() => parsed({ data_requirements: [dataRequirement({ fields: [] })] })).toThrow(
      '必须给出至少一个字段',
    )
    expect(() => parsed({ data_requirements: [dataRequirement({ pii: true })] })).not.toThrow()
  })

  it('rejects malformed data requirements assembled without the parser', () => {
    const base = {
      id: 'DATA-1',
      entity: '订单',
      retention: '',
      pii: false,
      pointIds: ['BP-1'],
      acceptanceIds: [],
    }
    expect(() => {
      validate(specOf({ data: [{ ...base, fields: [] }] }))
    }).toThrow('必须给出至少一个字段')
    expect(() => {
      validate(specOf({ data: [{ ...base, fields: [{ name: '', type: '', constraints: '' }] }] }))
    }).toThrow('字段必须有名称与类型')
    expect(() => {
      validate(
        specOf({
          data: [
            {
              ...base,
              pii: true,
              fields: [{ name: 'phone', type: 'string', constraints: '' }],
            },
          ],
        }),
      )
    }).toThrow('标记为个人信息时必须给出保留期')
  })

  it('rejects quality and data artifacts on a problem input', () => {
    expect(() => {
      validateSpec({
        spec: specOf({ quality: parsed({ quality_attributes: [quality()] }).quality }),
        complete: true,
        inputKind: 'problem',
      })
    }).toThrow('问题输入不做业务要点拆解')
  })

  it('reports missing quality attributes and data requirements only when the requirement mentions them', () => {
    const plain = requirementStageGaps(specOf(), ['订单页按状态筛选'])
    expect(plain.map((gap) => gap.code)).toEqual(['samples', 'sample_coverage'])

    const hinted = requirementStageGaps(specOf(), ['订单页按状态筛选，首屏响应时间不超过 2 秒'])
    expect(hinted.map((gap) => gap.code)).toContain('quality_attributes')

    const dataHinted = requirementStageGaps(specOf(), ['订单导出包含手机号，需要保留 1 年'])
    expect(dataHinted.map((gap) => gap.code)).toContain('data_requirements')

    const complete = requirementStageGaps(
      specOf({
        quality: parsed({ quality_attributes: [quality()] }).quality,
        data: parsed({ data_requirements: [dataRequirement()] }).data,
      }),
      ['首屏响应时间不超过 2 秒，导出包含手机号，需要保留 1 年'],
    )
    expect(complete.map((gap) => gap.code)).not.toContain('quality_attributes')
    expect(complete.map((gap) => gap.code)).not.toContain('data_requirements')
  })
})

describe('engineering spec assumptions and traceability', () => {
  it('parses assumption test plans and rejects unpaired thresholds', () => {
    const fields = parsed({
      assumptions: [
        {
          id: 'AS-1',
          statement: '店长愿意用筛选替代手工查找',
          basis: 'inference',
          source: '历史工单观察',
          impact: '不成立则筛选价值不足',
          needs_confirmation: false,
          category: 'desirability',
          test_method: '访谈 5 位店长',
          success_threshold: '至少 4 人选择新流程',
        },
      ],
    })
    expect(fields.assumptions[0]).toMatchObject({
      id: 'AS-1',
      category: 'desirability',
      testMethod: '访谈 5 位店长',
      successThreshold: '至少 4 人选择新流程',
    })
    expect(() =>
      parsed({
        assumptions: [
          {
            id: 'AS-1',
            statement: '假设',
            basis: 'inference',
            source: '推断',
            impact: '范围',
            needs_confirmation: false,
            test_method: '访谈 5 位店长',
          },
        ],
      }),
    ).toThrow('必须同时给出通过阈值')
    expect(() =>
      parsed({
        assumptions: [
          {
            id: 'AS-1',
            statement: '假设',
            basis: 'inference',
            source: '推断',
            impact: '范围',
            needs_confirmation: false,
            category: 'confidence',
          },
        ],
      }),
    ).toThrow('category 必须是 desirability')
  })

  it('reports assumptions without a test plan as a stage gap', () => {
    const fields = parsed({
      assumptions: [
        {
          id: 'AS-1',
          statement: '店长愿意用筛选',
          basis: 'inference',
          source: '推断',
          impact: '价值',
          needs_confirmation: false,
        },
      ],
    })
    const gaps = requirementStageGaps({
      ...specOf(),
      assumptions: fields.assumptions,
    })
    const gap = gaps.find((item) => item.code === 'assumption_tests')
    expect(gap?.detail).toContain('AS-1')
  })

  it('builds a requirement-stage traceability matrix with uncovered acceptance', () => {
    const fields = parsed({
      samples: [
        {
          id: 'SMP-1',
          kind: 'normal',
          acceptance_ids: ['AC-1'],
          data: '固定数据',
          precondition: '前置',
          steps: ['操作'],
          expected: '预期',
          observe_at: '页面',
        },
      ],
      quality_attributes: [quality()],
      data_requirements: [dataRequirement()],
    })
    const rows = specTraceability({
      ...specOf(),
      acceptance: fields.acceptance,
      samples: fields.samples,
      quality: fields.quality,
      data: fields.data,
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      pointId: 'BP-1',
      acceptanceIds: ['AC-1'],
      sampleIds: ['SMP-1'],
      qualityIds: ['QA-1'],
      dataIds: ['DATA-1'],
      uncoveredAcceptance: [],
    })

    const uncovered = specTraceability(specOf())
    expect(uncovered[0]?.uncoveredAcceptance).toEqual(['AC-1'])

    const withPlan = specTraceability(specOf(), [{ taskId: 'T-1', covers: ['BP-1'] }])
    expect(withPlan[0]?.taskIds).toEqual(['T-1'])
  })

  it('parses prototype plans and reports interface changes without one', () => {
    const prototype = {
      kind: 'static',
      status: 'pending',
      locator: 'docs/product/wireframe/order-list.png',
      version: 'v1',
      executed_samples: [],
      observed: '',
    }
    const fields = parsed({ prototype })
    expect(fields.prototype).toMatchObject({ kind: 'static', status: 'pending' })

    expect(() => parsed({ prototype: { kind: 'none', status: 'pending' } })).toThrow(
      'not_applicable',
    )
    expect(() =>
      parsed({
        prototype: { kind: 'static', status: 'executed', locator: 'x', executed_samples: [] },
      }),
    ).toThrow('executed')

    const uiMap: readonly UiMapEntry[] = [
      {
        id: 'UI-1',
        pointIds: ['BP-1'],
        acceptanceIds: ['AC-1'],
        entry: '订单列表',
        path: '',
        feedback: '筛选结果',
        states: [],
        prototypeRef: '',
        prototypeVersion: '',
      },
    ]
    const withUi: AnalysisSpec = { ...specOf(), uiMap }
    expect(requirementStageGaps(withUi).map((gap) => gap.code)).toContain('prototype_status')
    expect(
      requirementStageGaps({ ...withUi, prototype: fields.prototype }).map((gap) => gap.code),
    ).not.toContain('prototype_status')
    expect(classifySpecChange(specOf(), { ...specOf(), prototype: fields.prototype })).toEqual({
      kind: 'invalid',
      changed: ['prototype'],
    })
  })
})

describe('engineering spec problem and discovery artifacts', () => {
  it('parses problem statements and rejects them on requirement inputs', () => {
    const problem = {
      phenomenon: '订单列表加载后空白',
      impact: '店长无法处理订单',
      repro: '订单数超过 100 时必现',
      fix_criteria: '订单列表显示全部订单且控制台无报错',
      observation: '订单列表页面',
    }
    const statement: ProblemStatement = {
      phenomenon: problem.phenomenon,
      impact: problem.impact,
      repro: problem.repro,
      fixCriteria: problem.fix_criteria,
      observation: problem.observation,
    }
    const fields = parsed({ problem })
    expect(fields.problem).toMatchObject({
      phenomenon: problem.phenomenon,
      impact: problem.impact,
      repro: problem.repro,
      fixCriteria: problem.fix_criteria,
      observation: problem.observation,
    })
    expect(() =>
      parseAnalysisDraft({
        input_kind: 'problem',
        goal: '订单列表空白',
        problem: { phenomenon: '空白', impact: '' },
        acceptance_criteria: ['列表显示全部订单'],
      }),
    ).toThrow('fix_criteria')
    expect(() => {
      validate(specOf({ problem: statement }))
    }).toThrow('只用于问题输入')
    const gaps = requirementStageGaps(specOf(), [], 'problem')
    expect(gaps.map((gap) => gap.code)).toContain('problem_statement')
    expect(
      requirementStageGaps(specOf({ problem: statement }), [], 'problem').map((gap) => gap.code),
    ).not.toContain('problem_statement')
  })

  it('parses the declared scope and compares it when classifying changes', () => {
    const fields = parsed({ scope: ['门店订单列表', '状态筛选'] })
    expect(fields.scope).toEqual(['门店订单列表', '状态筛选'])
    expect(() => parsed({ scope: '门店订单' })).toThrow('scope 必须是字符串数组')

    const before = specOf()
    const after = { ...specOf(), scope: ['只做门店订单'] }
    expect(classifySpecChange(before, after)).toEqual({ kind: 'invalid', changed: ['scope'] })
    expect(classifySpecChange(before, specOf()).kind).toBe('none')
  })

  it('parses opportunities and solution options with a single chosen option', () => {
    const fields = parsed({
      opportunities: [
        {
          id: 'OPP-1',
          statement: '店长找不到需要处理的订单',
          kind: 'interview',
          evidence: '访谈 3 位店长',
          status: 'confirmed',
          outcome: '订单处理时长',
        },
      ],
      solutions: [
        {
          id: 'SOL-1',
          opportunity_id: 'OPP-1',
          summary: '按状态分组',
          tradeoffs: '实现快，但需要维护分组',
          chosen: true,
          rationale: '改动最小且可回滚',
        },
        {
          id: 'SOL-2',
          opportunity_id: 'OPP-1',
          summary: '搜索框',
          tradeoffs: '灵活，但用户要知道状态名',
          chosen: false,
          rationale: '',
        },
      ],
    })
    expect(fields.opportunities[0]).toMatchObject({
      id: 'OPP-1',
      kind: 'interview',
      status: 'confirmed',
      evidence: '访谈 3 位店长',
    })
    expect(fields.solutions.map((solution) => solution.chosen)).toEqual([true, false])
    expect(fields.solutions[0]?.opportunityId).toBe('OPP-1')
  })

  it('rejects discovery artifacts with missing evidence or an invalid chosen set', () => {
    expect(() =>
      parsed({
        opportunities: [
          {
            id: 'OPP-1',
            statement: '寻找订单很慢',
            kind: 'interview',
            evidence: '',
            status: 'confirmed',
            outcome: '',
          },
        ],
      }),
    ).toThrow('标记为已确认时必须给出证据摘录')
    const fields = parsed({
      opportunities: [
        {
          id: 'OPP-1',
          statement: '寻找订单很慢',
          kind: 'interview',
          evidence: '访谈',
          status: 'confirmed',
          outcome: '',
        },
      ],
      solutions: [
        {
          id: 'SOL-1',
          opportunity_id: 'OPP-1',
          summary: '按状态分组',
          tradeoffs: '快',
          chosen: true,
          rationale: '最小改动',
        },
        {
          id: 'SOL-2',
          opportunity_id: 'OPP-1',
          summary: '搜索框',
          tradeoffs: '灵活',
          chosen: true,
          rationale: '也想要',
        },
      ],
    })
    expect(() => {
      validate(specOf({ opportunities: fields.opportunities, solutions: fields.solutions }))
    }).toThrow('必须恰好选中一个')
  })

  it('reports missing evidence, thin comparison and feature-shaped opportunities', () => {
    const gaps = requirementStageGaps({
      ...specOf(),
      opportunities: [
        {
          id: 'OPP-1',
          statement: '增加订单筛选',
          kind: 'owner',
          evidence: '',
          status: 'candidate',
          outcome: '',
        },
      ],
      solutions: [],
    })
    const codes = gaps.map((gap) => gap.code)
    expect(codes).toContain('discovery_evidence')
    expect(codes).toContain('opportunity_shape')
    expect(codes).not.toContain('solution_comparison')
  })

  it('keeps quality attributes and data requirements across record and read', () => {
    const dir = mkdtempSync(join(tmpdir(), 'forgeloop-engineering-spec-'))
    const database = Database.open(join(dir, 'records.sqlite'))
    const repository = new Repository(database)
    try {
      repository.submit({
        reqId: 'req-1',
        project: 'forgeloop',
        text: '订单页按状态筛选',
        submittedBy: 'owner',
        source: 'test',
        clientKey: '',
        now: '2026-11-20T00:00:00.000Z',
      })
      const fields = parsed({
        quality_attributes: [quality()],
        data_requirements: [dataRequirement()],
      })
      repository.recordAnalysis(
        {
          reqId: 'req-1',
          analysisVersion: 1,
          requirementVersion: 1,
          inputKind: 'requirement',
          scope: ['订单页按状态筛选'],
          prototype: {
            kind: 'static',
            status: 'pending',
            locator: 'docs/wireframe/order-list.png',
            version: 'v1',
            executedSamples: [],
            observed: '',
          },
          goal: '订单筛选',
          scenarios: [],
          businessRules: [],
          exceptions: [],
          nonGoals: [],
          acceptanceCriteria: ['列表只显示已完成的订单'],
          businessPoints: fields.points,
          acceptanceItems: fields.acceptance,
          assumptions: [],
          conflicts: [],
          references: [],
          uiMap: [],
          samples: [],
          quality: fields.quality,
          data: fields.data,
          clarifications: [],
          model: 'test',
          promptVersion: 'analysis-v7',
          transcriptPath: '',
          toolCalls: [],
          createdAt: '2026-11-20T00:00:00.000Z',
        },
        { questions: [], updates: [] },
      )
      const latest = requireValue(repository.latestAnalysis('req-1'))
      expectQualityArtifact(latest)

      repository.recordAnalysis(
        {
          reqId: 'req-1',
          analysisVersion: 2,
          requirementVersion: 1,
          inputKind: 'problem',
          goal: '订单页空白',
          problem: {
            phenomenon: '订单页加载后空白',
            impact: '无法处理订单',
            repro: '订单超过 100 条',
            fixCriteria: '订单列表显示全部订单',
            observation: '订单页',
          },
          scope: [],
          scenarios: [],
          businessRules: [],
          exceptions: [],
          nonGoals: [],
          acceptanceCriteria: [],
          businessPoints: [],
          acceptanceItems: [],
          assumptions: [],
          conflicts: [],
          references: [],
          uiMap: [],
          samples: [],
          quality: [],
          data: [],
          clarifications: [],
          model: 'test',
          promptVersion: 'analysis-v10',
          transcriptPath: '',
          toolCalls: [],
          createdAt: '2026-11-20T00:00:01.000Z',
        },
        { questions: [], updates: [] },
      )
      const second = requireValue(repository.latestAnalysis('req-1'))
      expectProblemArtifact(second)
    } finally {
      database.close()
      rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
    }
  })
})
