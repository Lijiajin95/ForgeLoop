import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  VerificationAgent,
  verificationPlanPrompt,
  type VerificationSessionResult,
  type VerificationSessionTurn,
} from '../src/agents/verification-agent.js'
import {
  parseBusinessReview,
  validateBusinessReview,
  type BusinessReview,
} from '../src/domain/business-review.js'
import { FAILURE_IMPLEMENTATION_REVIEW } from '../src/domain/counting.js'
import {
  computeCommitMetric,
  computeDevMetrics,
  computeFirstPassMetric,
  computeManualMetric,
  computeStartupMetric,
  inWindow,
  previousWindow,
  quantile,
  ratio,
  type DevMetricFacts,
} from '../src/domain/dev-metrics.js'
import { buildTaskFailureAdvice, type TaskFailureInput } from '../src/domain/failure-advice.js'
import type { Requirement, RequirementAnalysis } from '../src/domain/requirement.js'
import type { TaskPlan } from '../src/domain/task-plan.js'
import { requireValue } from './support/runtime.js'
import { asyncResult } from './support/runtime.js'

/**
 * 补齐四类行为：测试方案提示词与重试、业务终审覆盖校验、研发指标事实计算、失败建议归因。
 * 只通过公开入口观察结果；这里不复制实现细节，也不断言私有调用顺序。
 */

const SCENARIO = '客户提交需求后自动分析'
const SCENARIO_2 = '异常输入被拒绝'
const CRITERION = '分析结果写入需求记录'
const CRITERION_2 = '错误输出包含原因'
const RULE = '未登录用户的写入请求一律拒绝'
const EDGE = '空标题必须返回明确错误'
const NON_GOAL = '不做多语言界面'

function requirementFixture(): Requirement {
  return {
    reqId: 'req-cov-agents-1',
    project: 'testproj',
    status: 'specified',
    blockedReason: '',
    versions: [
      {
        version: 1,
        text: '实现覆盖率补齐的行为测试。',
        createdAt: '2026-12-01T00:00:00.000Z',
        revisedBy: 'owner',
        source: 'test',
      },
    ],
    submittedBy: 'owner',
    source: 'test',
  }
}

type OptionalAnalysisList = 'businessRules' | 'exceptions' | 'nonGoals'

function simpleAnalysis(
  overrides: Partial<RequirementAnalysis> = {},
  absentLists: readonly OptionalAnalysisList[] = [],
): RequirementAnalysis {
  const analysis: { -readonly [K in keyof RequirementAnalysis]: RequirementAnalysis[K] } = {
    analysisVersion: 1,
    requirementVersion: 1,
    goal: '按需求说明验证研发产物',
    scenarios: [SCENARIO, SCENARIO_2],
    acceptanceCriteria: [CRITERION, CRITERION_2],
    businessRules: [RULE],
    exceptions: [EDGE],
    nonGoals: [NON_GOAL],
    clarifications: [],
    createdAt: '2026-12-01T00:01:00.000Z',
    ...overrides,
  }
  for (const list of absentLists) {
    switch (list) {
      case 'businessRules':
        delete analysis.businessRules
        break
      case 'exceptions':
        delete analysis.exceptions
        break
      case 'nonGoals':
        delete analysis.nonGoals
        break
    }
  }
  return analysis
}

function structuredAnalysis(): RequirementAnalysis {
  return {
    analysisVersion: 2,
    requirementVersion: 1,
    goal: '按结构化业务要点验证研发产物',
    scenarios: [SCENARIO, SCENARIO_2],
    businessRules: [RULE],
    exceptions: [EDGE],
    nonGoals: [NON_GOAL],
    acceptanceCriteria: [CRITERION, CRITERION_2],
    clarifications: [],
    createdAt: '2026-12-01T00:01:00.000Z',
    businessPoints: [
      {
        id: 'BP-1',
        basis: 'user_requirement',
        source: '需求原文',
        actor: '店长',
        trigger: '提交批量取消',
        behavior: '系统校验权限并取消订单',
        rules: [RULE],
        exceptions: { status: 'assessed', items: ['权限不足时拒绝'], reason: '' },
      },
      {
        id: 'BP-2',
        basis: 'project_convention',
        source: '项目约定',
        actor: '客户',
        trigger: '提交空标题',
        behavior: '返回明确错误',
        rules: [],
        exceptions: { status: 'not_applicable', items: [], reason: '无外部依赖' },
      },
    ],
    acceptanceItems: [
      {
        id: 'AC-1',
        pointIds: ['BP-1'],
        given: '店长已登录',
        when: '提交批量取消',
        then: '订单全部取消',
      },
    ],
    samples: [
      {
        id: 'SMP-1',
        kind: 'normal',
        acceptanceIds: ['AC-1'],
        data: '订单 1001',
        precondition: '已登录',
        steps: ['打开订单', '点击取消'],
        expected: '取消成功',
        observeAt: '订单列表',
      },
    ],
    quality: [
      {
        id: 'QA-1',
        kind: 'performance',
        metric: 'P95 延迟',
        target: '≤ 2s',
        measure: '压测日志',
        pointIds: ['BP-1'],
        acceptanceIds: ['AC-1'],
      },
    ],
    data: [
      {
        id: 'DATA-1',
        entity: '订单',
        fields: [{ name: 'id', type: 'string', constraints: '非空' }],
        retention: '90 天',
        pii: false,
        pointIds: ['BP-1'],
        acceptanceIds: ['AC-1'],
      },
      {
        id: 'DATA-2',
        entity: '客户',
        fields: [{ name: 'phone', type: 'string', constraints: '脱敏' }],
        retention: '180 天',
        pii: true,
        pointIds: ['BP-2'],
        acceptanceIds: ['AC-1'],
      },
    ],
  }
}

function taskPlanFixture(): TaskPlan {
  return {
    taskPlanId: 'plan-cov-agents-1',
    requirementId: 'req-cov-agents-1',
    project: 'testproj',
    planVersion: 2,
    requirementVersion: 1,
    createdAt: '2026-12-01T00:02:00.000Z',
    tasks: [
      {
        taskId: 't1',
        goal: '生成测试方案并执行',
        files: ['src/agents/verification-agent.ts'],
        acceptance: '方案可解析并覆盖需求说明',
        testCommand: ['node', '-e', 'process.exit(0)'],
        dependsOn: [],
        limits: { limitSeconds: 60, maxFailureRounds: 2 },
        authorizationSource: '',
      },
    ],
  }
}

interface ScenarioInput {
  readonly scenario: string
  readonly criterion: string
  readonly method?: string
  readonly checks?: readonly unknown[]
}

function planJson(scenarios?: readonly ScenarioInput[]): string {
  const items = scenarios ?? [
    {
      scenario: SCENARIO,
      criterion: CRITERION,
      method: `执行成功路径；业务规则：${RULE}；异常与边界：${EDGE}`,
    },
    { scenario: SCENARIO_2, criterion: CRITERION_2, method: '执行异常输入并核对错误原因' },
  ]
  return JSON.stringify({
    scenarios: items.map((item) => ({
      scenario: item.scenario,
      acceptance_criterion: item.criterion,
      method: item.method ?? '执行并核对输出',
      required: true,
      ...(item.checks ? { checks: item.checks } : {}),
    })),
  })
}

function planWithDependency(moduleName: string): string {
  return planJson([
    {
      scenario: SCENARIO,
      criterion: CRITERION,
      method: `执行依赖检查；业务规则：${RULE}；异常与边界：${EDGE}`,
      checks: [
        {
          label: 'dependency-probe',
          argv: ['node', '-e', `require('${moduleName}')`],
          category: 'acceptance',
        },
      ],
    },
    { scenario: SCENARIO_2, criterion: CRITERION_2, method: '执行异常输入并核对错误原因' },
  ])
}

function sessionHarness(
  texts: readonly string[],
  options: { readonly status?: VerificationSessionResult['status'] } = {},
): {
  session: {
    sessionId: string
    send: (turn: VerificationSessionTurn) => Promise<VerificationSessionResult>
  }
  turns: VerificationSessionTurn[]
} {
  const turns: VerificationSessionTurn[] = []
  let call = 0
  return {
    turns,
    session: {
      sessionId: 'session-cov-agents',
      send(turn: VerificationSessionTurn): Promise<VerificationSessionResult> {
        return asyncResult(() => {
          turns.push(turn)
          const text = texts[call] ?? texts[texts.length - 1] ?? ''
          call += 1
          return { status: options.status ?? 'completed', text, reason: '模型未完成' }
        })
      },
    },
  }
}

const tempDirs: string[] = []

function projectWithManifest(manifest: string | null): string {
  const dir = mkdtempSync(join(tmpdir(), 'cov-agents-'))
  tempDirs.push(dir)
  if (manifest !== null) writeFileSync(join(dir, 'package.json'), manifest)
  return dir
}

afterAll(() => {
  for (const dir of tempDirs)
    rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('verification plan prompt structure', () => {
  it('renders structured business points, samples, quality attributes and data requirements', () => {
    const prompt = verificationPlanPrompt({
      requirement: requirementFixture(),
      analysis: structuredAnalysis(),
      plan: taskPlanFixture(),
    })

    expect(prompt).toContain('结构化业务要点（验证必须按编号覆盖）')
    expect(prompt).toContain('BP-1｜店长｜提交批量取消｜系统校验权限并取消订单')
    expect(prompt).toContain(`规则：${RULE}`)
    expect(prompt).toContain('异常与边界：权限不足时拒绝')
    expect(prompt).toContain('not_applicable：无外部依赖')
    expect(prompt).toContain('规则：（无）')
    expect(prompt).toContain('给定 店长已登录；当 提交批量取消；则 订单全部取消')
    expect(prompt).toContain(
      'SMP-1｜normal｜关联 AC-1｜数据：订单 1001｜前置：已登录｜步骤：打开订单 → 点击取消｜预期：取消成功｜观察点：订单列表',
    )
    expect(prompt).toContain('QA-1｜performance｜指标 P95 延迟｜目标 ≤ 2s｜测量 压测日志')
    expect(prompt).toContain('DATA-1｜实体 订单｜字段 id:string(非空)｜保留 90 天｜PII 否')
    expect(prompt).toContain('DATA-2｜实体 客户｜字段 phone:string(脱敏)｜保留 180 天｜PII 是')
    expect(prompt).toContain(`  - ${NON_GOAL}`)
  })

  it('marks absent structured lists and optional analysis lists as empty', () => {
    const prompt = verificationPlanPrompt({
      requirement: requirementFixture(),
      analysis: simpleAnalysis(
        {
          businessPoints: [
            {
              id: 'BP-1',
              basis: 'user_requirement',
              source: '需求原文',
              actor: '店长',
              trigger: '提交批量取消',
              behavior: '系统校验权限并取消订单',
              rules: [],
              exceptions: { status: 'assessed', items: [], reason: '' },
            },
          ],
        },
        ['businessRules', 'exceptions', 'nonGoals'],
      ),
      plan: taskPlanFixture(),
    })

    expect(prompt).toContain('规则：（无）')
    expect(prompt).toContain('（已评估，无额外项目）')
    expect(prompt).toContain('（没有额外业务规则）')
    expect(prompt).toContain('（没有额外异常或边界）')
    expect(prompt).toContain('（未声明非目标）')
    expect(prompt).toContain('可观察验收：\n（无）')
    expect(prompt).toContain(
      '验收样例（SMP，测试用例应复用其数据、前置、步骤、预期与观察点）：\n（无）',
    )
    expect(prompt).toContain(
      '质量属性（QA，适用时必须给出可执行检查；不适用时在 method 说明理由）：\n（无）',
    )
    expect(prompt).toContain(
      '数据要求（DATA，涉及实体、字段、保留期或个人信息时给出检查；不适用时说明理由）：\n（无）',
    )
  })

  it('omits the structured section entirely without business points', () => {
    const prompt = verificationPlanPrompt({
      requirement: requirementFixture(),
      analysis: simpleAnalysis(),
      plan: taskPlanFixture(),
    })
    expect(prompt).not.toContain('结构化业务要点（验证必须按编号覆盖）')
    expect(prompt).toContain(`  - ${RULE}`)
    expect(prompt).toContain(`  - ${EDGE}`)
  })
})

describe('verification agent plan attempts', () => {
  it('returns a valid plan and forwards the abort signal and transcript path', async () => {
    const { session, turns } = sessionHarness([planJson()])
    const agent = new VerificationAgent({ session, timeoutMs: 5_000 })
    const controller = new AbortController()

    const plan = await agent.plan({
      requirement: requirementFixture(),
      analysis: simpleAnalysis(),
      plan: taskPlanFixture(),
      transcriptPath: '/tmp/cov-agents/plan.jsonl',
      signal: controller.signal,
    })

    expect(plan.scenarios).toHaveLength(2)
    expect(plan.scenarios[0]).toMatchObject({ scenario: SCENARIO, acceptanceCriterion: CRITERION })
    expect(agent.sessionId).toBe('session-cov-agents')
    expect(turns).toHaveLength(1)
    expect(requireValue(turns[0]).signal).toBe(controller.signal)
    expect(requireValue(turns[0]).transcriptPath).toBe('/tmp/cov-agents/plan.jsonl')
    expect(requireValue(turns[0]).timeoutMs).toBe(5_000)
    expect(requireValue(turns[0]).prompt).toContain(SCENARIO)
  })

  it('omits the signal when the caller does not provide one', async () => {
    const { session, turns } = sessionHarness([planJson()])
    const agent = new VerificationAgent({ session, timeoutMs: 5_000 })
    await agent.plan({
      requirement: requirementFixture(),
      analysis: simpleAnalysis(),
      plan: taskPlanFixture(),
      transcriptPath: '/tmp/cov-agents/plan.jsonl',
    })
    expect(requireValue(turns[0]).signal).toBeUndefined()
  })

  it('feeds missing scenarios and criteria back for verbatim repair', async () => {
    const { session, turns } = sessionHarness([
      planJson([
        {
          scenario: SCENARIO,
          criterion: CRITERION,
          method: `业务规则：${RULE}；异常与边界：${EDGE}`,
        },
      ]),
      planJson(),
    ])
    const agent = new VerificationAgent({ session, timeoutMs: 5_000 })

    const plan = await agent.plan({
      requirement: requirementFixture(),
      analysis: simpleAnalysis(),
      plan: taskPlanFixture(),
      transcriptPath: '/tmp/cov-agents/plan.jsonl',
    })

    expect(plan.scenarios).toHaveLength(2)
    expect(turns).toHaveLength(2)
    expect(requireValue(turns[1]).prompt).toContain(`验证计划缺少业务场景：${SCENARIO_2}`)
    expect(requireValue(turns[1]).prompt).toContain(`验证计划缺少验收标准：${CRITERION_2}`)
    expect(requireValue(turns[1]).prompt).toContain('复制到 `scenario` 字段')
    expect(requireValue(turns[1]).prompt).toContain('复制到 `acceptance_criterion` 字段')
    expect(requireValue(turns[1]).transcriptPath).toBe('/tmp/cov-agents/plan-a2.jsonl')
  })

  it('retries malformed JSON in the same session with the parse error', async () => {
    const { session, turns } = sessionHarness(['{ 这不是 JSON', planJson()])
    const agent = new VerificationAgent({ session, timeoutMs: 5_000 })

    const plan = await agent.plan({
      requirement: requirementFixture(),
      analysis: simpleAnalysis(),
      plan: taskPlanFixture(),
      transcriptPath: '/tmp/cov-agents/plan.jsonl',
    })

    expect(plan.scenarios).toHaveLength(2)
    expect(turns).toHaveLength(2)
    expect(requireValue(turns[1]).prompt).toContain('不是可解析的测试方案 JSON')
    expect(requireValue(turns[1]).transcriptPath).toBe('/tmp/cov-agents/plan-a2.jsonl')
  })

  it('gives every malformed retry its own attempt identity so an earlier answer cannot be replayed', async () => {
    const malformed = '{"executed":["label-1"],"summary":"没有 scenarios"}'
    const { session, turns } = sessionHarness([malformed, malformed, planJson()])
    const agent = new VerificationAgent({ session, timeoutMs: 5_000 })

    const plan = await agent.plan({
      requirement: requirementFixture(),
      analysis: simpleAnalysis(),
      plan: taskPlanFixture(),
      transcriptPath: '/tmp/cov-agents/plan.jsonl',
    })

    expect(plan.scenarios).toHaveLength(2)
    expect(turns).toHaveLength(3)
    expect(new Set(turns.map((turn) => turn.prompt)).size).toBe(3)
    expect(requireValue(turns[1]).prompt).toContain('第 2 次尝试')
    expect(requireValue(turns[2]).prompt).toContain('第 3 次尝试')
  })

  it('gives a coverage correction retry its own attempt identity as well', async () => {
    const missing = planJson([
      {
        scenario: SCENARIO,
        criterion: CRITERION,
        method: `业务规则：${RULE}；异常与边界：${EDGE}`,
      },
    ])
    const { session, turns } = sessionHarness([missing, missing, planJson()])
    const agent = new VerificationAgent({ session, timeoutMs: 5_000 })

    const plan = await agent.plan({
      requirement: requirementFixture(),
      analysis: simpleAnalysis(),
      plan: taskPlanFixture(),
      transcriptPath: '/tmp/cov-agents/plan.jsonl',
    })

    expect(plan.scenarios).toHaveLength(2)
    expect(turns).toHaveLength(3)
    expect(new Set(turns.map((turn) => turn.prompt)).size).toBe(3)
    expect(requireValue(turns[1]).prompt).toContain('第 2 次尝试')
    expect(requireValue(turns[2]).prompt).toContain('第 3 次尝试')
  })

  it('reproduces the retry prompts for the same attempt sequence', async () => {
    const malformed = '{"executed":["label-1"],"summary":"没有 scenarios"}'
    const first = sessionHarness([malformed, planJson()])
    const second = sessionHarness([malformed, planJson()])
    for (const harness of [first, second]) {
      await new VerificationAgent({ session: harness.session, timeoutMs: 5_000 }).plan({
        requirement: requirementFixture(),
        analysis: simpleAnalysis(),
        plan: taskPlanFixture(),
        transcriptPath: '/tmp/cov-agents/plan.jsonl',
      })
    }

    expect(first.turns.map((turn) => turn.prompt)).toEqual(second.turns.map((turn) => turn.prompt))
  })

  it('tells the planner the 30-command and 20-scenario budget up front', () => {
    const prompt = verificationPlanPrompt({
      requirement: requirementFixture(),
      analysis: simpleAnalysis(),
      plan: taskPlanFixture(),
    })
    expect(prompt).toContain('场景最多 20 个、命令最多 30 条')
    expect(prompt).toContain('required 场景不要超过 15 个')
  })

  it('aborts when the session does not complete', async () => {
    const { session } = sessionHarness([planJson()], { status: 'timeout' })
    const agent = new VerificationAgent({ session, timeoutMs: 5_000 })
    await expect(
      agent.plan({
        requirement: requirementFixture(),
        analysis: simpleAnalysis(),
        plan: taskPlanFixture(),
        transcriptPath: '/tmp/cov-agents/plan.jsonl',
      }),
    ).rejects.toThrow('测试方案生成未完成（timeout）')
  })

  it('fails closed after three attempts that never cover the analysis', async () => {
    const missing = planJson([
      {
        scenario: SCENARIO,
        criterion: CRITERION,
        method: `业务规则：${RULE}；异常与边界：${EDGE}`,
      },
    ])
    const { session, turns } = sessionHarness([missing, missing, missing])
    const agent = new VerificationAgent({ session, timeoutMs: 5_000 })

    await expect(
      agent.plan({
        requirement: requirementFixture(),
        analysis: simpleAnalysis(),
        plan: taskPlanFixture(),
        transcriptPath: '/tmp/cov-agents/plan.jsonl',
      }),
    ).rejects.toThrow('测试方案未覆盖需求说明')
    expect(turns).toHaveLength(3)
    expect(requireValue(turns[2]).transcriptPath).toBe('/tmp/cov-agents/plan-a3.jsonl')
  })

  it('accepts module dependencies installed in the project manifest', async () => {
    const projectPath = projectWithManifest(
      JSON.stringify({
        dependencies: { 'left-pad': '1.3.0' },
        devDependencies: { vitest: '4.1.11' },
      }),
    )
    const { session, turns } = sessionHarness([planWithDependency('left-pad')])
    const agent = new VerificationAgent({ session, timeoutMs: 5_000, projectPath })

    const plan = await agent.plan({
      requirement: requirementFixture(),
      analysis: simpleAnalysis(),
      plan: taskPlanFixture(),
      transcriptPath: '/tmp/cov-agents/plan.jsonl',
    })

    expect(turns).toHaveLength(1)
    expect(plan.scenarios[0]?.checks?.[0]?.argv.join(' ')).toContain('left-pad')
  })

  it('rejects a dependency missing from the manifest and retries with feedback', async () => {
    const projectPath = projectWithManifest(JSON.stringify({ dependencies: {} }))
    const { session, turns } = sessionHarness([planWithDependency('left-pad'), planJson()])
    const agent = new VerificationAgent({ session, timeoutMs: 5_000, projectPath })

    await agent.plan({
      requirement: requirementFixture(),
      analysis: simpleAnalysis(),
      plan: taskPlanFixture(),
      transcriptPath: '/tmp/cov-agents/plan.jsonl',
    })

    expect(turns).toHaveLength(2)
    expect(requireValue(turns[1]).prompt).toContain('测试方案命令依赖未安装的模块：left-pad')
    expect(requireValue(turns[1]).prompt).toContain(
      '复制到 `scenario`、`acceptance_criterion` 或 `method` 字段',
    )
  })

  it('treats null, array and scalar manifests as having no installed dependencies', async () => {
    for (const manifest of [JSON.stringify({ dependencies: null }), '[]', '"text"', 'null']) {
      const projectPath = projectWithManifest(manifest)
      const { session, turns } = sessionHarness([planWithDependency('left-pad'), planJson()])
      const agent = new VerificationAgent({ session, timeoutMs: 5_000, projectPath })

      await agent.plan({
        requirement: requirementFixture(),
        analysis: simpleAnalysis(),
        plan: taskPlanFixture(),
        transcriptPath: '/tmp/cov-agents/plan.jsonl',
      })

      expect(requireValue(turns[1]).prompt).toContain('测试方案命令依赖未安装的模块：left-pad')
    }
  })

  it('treats an unreadable manifest as having no installed dependencies', async () => {
    const projectPath = projectWithManifest(null)
    const { session, turns } = sessionHarness([planWithDependency('left-pad'), planJson()])
    const agent = new VerificationAgent({ session, timeoutMs: 5_000, projectPath })

    await agent.plan({
      requirement: requirementFixture(),
      analysis: simpleAnalysis(),
      plan: taskPlanFixture(),
      transcriptPath: '/tmp/cov-agents/plan.jsonl',
    })

    expect(requireValue(turns[1]).prompt).toContain('测试方案命令依赖未安装的模块：left-pad')
  })
})

const OUTPUT = 'analysis stored: req-1'
const BR_SCENARIO = '客户提交需求后自动分析'
const BR_CRITERION = '分析结果写入需求记录'
const BR_RULE = '只有店长可以批量取消订单'
const BR_EDGE = '支付回调延迟时订单保持待确认'

function reviewJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    verdict: 'pass',
    summary: '业务场景复核通过',
    scenarios: [{ scenario: BR_SCENARIO, status: 'pass', evidence: OUTPUT, commands: ['smoke'] }],
    acceptance: [
      { criterion: BR_CRITERION, status: 'pass', evidence: OUTPUT, commands: ['smoke'] },
    ],
    ...overrides,
  })
}

const SMOKE_RUNS = [{ label: 'smoke', output: `cmd\n${OUTPUT}\ndone` }]

function baseReview(): BusinessReview {
  return parseBusinessReview(reviewJson())
}

describe('business review material parsing gaps', () => {
  it('parses optional lists, item ids and absent evidence', () => {
    const parsed = parseBusinessReview(
      reviewJson({
        business_rules: [{ id: 'BR-1', rule: BR_RULE, status: 'pass', commands: ['smoke'] }],
        exceptions: [{ exception: BR_EDGE, status: 'not_verified', commands: [] }],
        points: [{ id: 'BP-1', status: 'pass', evidence: OUTPUT, commands: ['smoke'] }],
      }),
    )

    expect(parsed.findings).toEqual([])
    expect(parsed.blocking).toEqual([])
    expect(parsed.businessRules[0]).toMatchObject({
      id: 'BR-1',
      text: BR_RULE,
      status: 'pass',
      evidence: '',
    })
    expect(parsed.exceptions[0]).toMatchObject({ status: 'not_verified', commands: [] })
    expect(parsed.points[0]).toMatchObject({ id: 'BP-1', text: 'BP-1', evidence: OUTPUT })
  })

  it('rejects malformed materials across objects, lists and items', () => {
    expect(() => parseBusinessReview('1')).toThrow('必须是 JSON 对象')
    expect(() => parseBusinessReview('null')).toThrow('必须是 JSON 对象')
    expect(() => parseBusinessReview('[]')).toThrow('必须是 JSON 对象')
    expect(() => parseBusinessReview(reviewJson({ verdict: 'maybe' }))).toThrow(
      '结论必须是 pass 或 block',
    )
    expect(() => parseBusinessReview(reviewJson({ verdict: 'pass', blocking: ['x'] }))).toThrow(
      'blocking 必须为空',
    )
    expect(() => parseBusinessReview(reviewJson({ verdict: 'block', blocking: [] }))).toThrow(
      '至少一条阻断原因',
    )
    expect(() => parseBusinessReview(reviewJson({ scenarios: {} }))).toThrow('scenarios 数组')
    expect(() => parseBusinessReview(reviewJson({ acceptance: 'x' }))).toThrow('acceptance 数组')
    expect(() => parseBusinessReview(reviewJson({ findings: 'x' }))).toThrow(
      'findings 必须是字符串数组',
    )
    expect(() => parseBusinessReview(reviewJson({ findings: [''] }))).toThrow(
      'findings 必须是非空字符串',
    )
    expect(() => parseBusinessReview(reviewJson({ business_rules: {} }))).toThrow(
      'business_rules 必须是数组',
    )
    expect(() => parseBusinessReview(reviewJson({ exceptions: ['x'] }))).toThrow(
      'exceptions[0]必须是 JSON 对象',
    )
    expect(() => parseBusinessReview(reviewJson({ summary: ' ' }))).toThrow(
      'summary 必须是非空字符串',
    )
    expect(() =>
      parseBusinessReview(reviewJson({ scenarios: [{ status: 'pass', commands: [] }] })),
    ).toThrow('scenarios[0].scenario 必须是非空字符串')
    expect(() =>
      parseBusinessReview(
        reviewJson({ scenarios: [{ scenario: BR_SCENARIO, status: 'x', commands: [] }] }),
      ),
    ).toThrow('status 必须是 pass、fail 或 not_verified')
    expect(() =>
      parseBusinessReview(
        reviewJson({ scenarios: [{ scenario: BR_SCENARIO, status: 'pass', commands: 'x' }] }),
      ),
    ).toThrow('commands 必须是字符串数组')
  })
})

describe('business review control commands', () => {
  const controls = [
    { label: 'positive', output: `cmd\n${OUTPUT}\ndone` },
    { label: 'negative', output: 'boom', exitCode: 1, expectFailure: true },
  ]

  function controlledReview(commandLabels: readonly string[]): BusinessReview {
    return parseBusinessReview(
      reviewJson({
        scenarios: [
          { scenario: BR_SCENARIO, status: 'pass', evidence: OUTPUT, commands: commandLabels },
        ],
        acceptance: [
          { criterion: BR_CRITERION, status: 'pass', evidence: OUTPUT, commands: commandLabels },
        ],
      }),
    )
  }

  it('accepts items citing both a positive command and a failing control', () => {
    expect(
      validateBusinessReview({
        scenarios: [BR_SCENARIO],
        acceptanceCriteria: [BR_CRITERION],
        review: controlledReview(['positive', 'negative']),
        runs: controls,
      }),
    ).toEqual([])
  })

  it('requires a positive command and a failing control when controls are in use', () => {
    const negativeOnly = validateBusinessReview({
      scenarios: [BR_SCENARIO],
      acceptanceCriteria: [BR_CRITERION],
      review: controlledReview(['negative']),
      runs: controls,
    })
    expect(negativeOnly).toContain(`业务终审业务场景没有引用正向测试命令：${BR_SCENARIO}`)

    const positiveOnly = validateBusinessReview({
      scenarios: [BR_SCENARIO],
      acceptanceCriteria: [BR_CRITERION],
      review: controlledReview(['positive']),
      runs: controls,
    })
    expect(positiveOnly).toContain(`业务终审业务场景没有引用错误对照命令：${BR_SCENARIO}`)

    const controlPassed = validateBusinessReview({
      scenarios: [BR_SCENARIO],
      acceptanceCriteria: [BR_CRITERION],
      review: controlledReview(['positive', 'negative']),
      runs: [
        requireValue(controls[0]),
        { label: 'negative', output: 'ok', exitCode: 0, expectFailure: true },
      ],
    })
    expect(controlPassed).toContain(`业务终审业务场景引用的错误对照没有失败：${BR_SCENARIO}`)
  })

  it('honours an explicit requireControls=false', () => {
    expect(
      validateBusinessReview({
        scenarios: [BR_SCENARIO],
        acceptanceCriteria: [BR_CRITERION],
        review: controlledReview(['positive']),
        runs: controls,
        requireControls: false,
      }),
    ).toEqual([])
  })
})

describe('business review coverage checks', () => {
  it('reports blocking verdicts with or without explicit reasons', () => {
    const base = baseReview()
    const blockedWithReason: BusinessReview = { ...base, verdict: 'block', blocking: ['证据不足'] }
    expect(
      validateBusinessReview({
        scenarios: [BR_SCENARIO],
        acceptanceCriteria: [BR_CRITERION],
        review: blockedWithReason,
        runs: SMOKE_RUNS,
      })[0],
    ).toContain('证据不足')

    const blockedWithoutReason: BusinessReview = { ...base, verdict: 'block', blocking: [] }
    expect(
      validateBusinessReview({
        scenarios: [BR_SCENARIO],
        acceptanceCriteria: [BR_CRITERION],
        review: blockedWithoutReason,
        runs: SMOKE_RUNS,
      })[0],
    ).toContain(base.summary)
  })

  it('checks business points and acceptance items by id when structured ids exist', () => {
    const structured = parseBusinessReview(
      reviewJson({
        points: [{ id: 'BP-1', status: 'pass', evidence: OUTPUT, commands: ['smoke'] }],
        acceptance: [
          {
            id: 'AC-1',
            criterion: BR_CRITERION,
            status: 'pass',
            evidence: OUTPUT,
            commands: ['smoke'],
          },
        ],
      }),
    )

    expect(
      validateBusinessReview({
        scenarios: [BR_SCENARIO],
        acceptanceCriteria: [BR_CRITERION],
        businessPoints: [{ id: 'BP-1' }],
        acceptanceItems: [{ id: 'AC-1' }],
        review: structured,
        runs: SMOKE_RUNS,
      }),
    ).toEqual([])

    expect(
      validateBusinessReview({
        scenarios: [BR_SCENARIO],
        acceptanceCriteria: [BR_CRITERION],
        businessPoints: [{ id: 'BP-1' }],
        review: structured,
        runs: SMOKE_RUNS,
      }),
    ).toEqual([])

    const issues = validateBusinessReview({
      scenarios: [BR_SCENARIO],
      acceptanceCriteria: [BR_CRITERION],
      businessPoints: [{ id: 'BP-1' }, { id: 'BP-2' }],
      acceptanceItems: [{ id: 'AC-2' }],
      review: structured,
      runs: SMOKE_RUNS,
    })
    expect(issues).toContain('业务终审缺少业务要点：BP-2')
    expect(issues).toContain('业务终审缺少验收项：AC-2')
  })

  it('reports non-pass items, missing commands and unreported command labels', () => {
    const notVerified = parseBusinessReview(
      reviewJson({
        scenarios: [
          { scenario: BR_SCENARIO, status: 'not_verified', evidence: OUTPUT, commands: ['smoke'] },
        ],
      }),
    )
    expect(
      validateBusinessReview({
        scenarios: [BR_SCENARIO],
        acceptanceCriteria: [],
        review: notVerified,
        runs: SMOKE_RUNS,
      })[0],
    ).toContain('未通过')

    const noCommand = parseBusinessReview(
      reviewJson({
        scenarios: [{ scenario: BR_SCENARIO, status: 'pass', evidence: OUTPUT, commands: [] }],
      }),
    )
    expect(
      validateBusinessReview({
        scenarios: [BR_SCENARIO],
        acceptanceCriteria: [],
        review: noCommand,
        runs: SMOKE_RUNS,
      })[0],
    ).toContain('没有关联测试命令')

    const unknownCommand = parseBusinessReview(
      reviewJson({
        scenarios: [
          { scenario: BR_SCENARIO, status: 'pass', evidence: OUTPUT, commands: ['other'] },
        ],
      }),
    )
    expect(
      validateBusinessReview({
        scenarios: [BR_SCENARIO],
        acceptanceCriteria: [],
        review: unknownCommand,
        runs: SMOKE_RUNS,
      })[0],
    ).toContain('引用了未执行的测试命令')
  })

  it('accepts exit-code evidence only for successful silent commands', () => {
    const silentRuns = [
      { label: 'silent', output: '', exitCode: 0 },
      { label: 'failed', output: '', exitCode: 1 },
    ]
    const exitEvidence = (label: string): BusinessReview =>
      parseBusinessReview(
        reviewJson({
          scenarios: [
            {
              scenario: BR_SCENARIO,
              status: 'pass',
              evidence: '（无输出）exit_code: 0',
              commands: [label],
            },
          ],
        }),
      )

    expect(
      validateBusinessReview({
        scenarios: [BR_SCENARIO],
        acceptanceCriteria: [],
        review: exitEvidence('silent'),
        runs: silentRuns,
      }),
    ).toEqual([])

    expect(
      validateBusinessReview({
        scenarios: [BR_SCENARIO],
        acceptanceCriteria: [],
        review: exitEvidence('failed'),
        runs: silentRuns,
      })[0],
    ).toContain('证据无法在验证输出中核对')

    const shortEvidence = parseBusinessReview(
      reviewJson({
        scenarios: [
          { scenario: BR_SCENARIO, status: 'pass', evidence: 'exit:0', commands: ['silent'] },
        ],
      }),
    )
    expect(
      validateBusinessReview({
        scenarios: [BR_SCENARIO],
        acceptanceCriteria: [],
        review: shortEvidence,
        runs: silentRuns,
      })[0],
    ).toContain('证据无法在验证输出中核对')
  })

  it('requires business rules and exception boundaries to be verified item by item', () => {
    const base = baseReview()
    expect(
      validateBusinessReview({
        scenarios: [BR_SCENARIO],
        acceptanceCriteria: [BR_CRITERION],
        businessRules: [BR_RULE],
        exceptions: [BR_EDGE],
        review: base,
        runs: SMOKE_RUNS,
      }),
    ).toEqual(
      expect.arrayContaining([
        `业务终审缺少业务规则：${BR_RULE}`,
        `业务终审缺少异常与边界：${BR_EDGE}`,
      ]),
    )

    const covered = parseBusinessReview(
      reviewJson({
        business_rules: [{ rule: BR_RULE, status: 'pass', evidence: OUTPUT, commands: ['smoke'] }],
        exceptions: [{ exception: BR_EDGE, status: 'pass', evidence: OUTPUT, commands: ['smoke'] }],
      }),
    )
    expect(
      validateBusinessReview({
        scenarios: [BR_SCENARIO],
        acceptanceCriteria: [BR_CRITERION],
        businessRules: [BR_RULE],
        exceptions: [BR_EDGE],
        review: covered,
        runs: SMOKE_RUNS,
      }),
    ).toEqual([])
  })
})

function at(minutes: number): string {
  return new Date(Date.parse('2026-12-01T00:00:00.000Z') + minutes * 60_000).toISOString()
}

const WINDOW_FROM = '2026-12-01T00:00:00.000Z'
const WINDOW_TO = '2026-12-02T00:00:00.000Z'
const AS_OF = '2026-12-02T00:00:00.000Z'

function facts(overrides: Partial<DevMetricFacts> = {}): DevMetricFacts {
  return {
    admissions: [],
    bindings: [],
    candidates: [],
    commits: [],
    attempts: [],
    interventions: [],
    requirements: [],
    ...overrides,
  }
}

function candidateFact(
  overrides: Partial<DevMetricFacts['candidates'][number]> = {},
): DevMetricFacts['candidates'][number] {
  return {
    reqId: 'a',
    planVersion: 1,
    candidateVersion: 1,
    candidateSha256: 'c1',
    requirementVersion: 1,
    at: at(20),
    ...overrides,
  }
}

describe('dev metric primitives', () => {
  it('computes ratios and quantiles with explicit empty states', () => {
    expect(ratio(3, 4)).toMatchObject({ state: 'measured', value: 0.75 })
    expect(ratio(1, 0)).toMatchObject({
      state: 'no-sample',
      numerator: 0,
      denominator: 0,
      value: null,
    })
    expect(ratio(1, 0, 'not-run').state).toBe('not-run')
    expect(quantile([])).toEqual({
      state: 'no-sample',
      samples: 0,
      p50Minutes: null,
      p90Minutes: null,
    })
    expect(quantile([], 'stale').state).toBe('stale')
    expect(quantile([30, 10, 20])).toMatchObject({
      state: 'measured',
      samples: 3,
      p50Minutes: 20,
      p90Minutes: 30,
    })
    expect(quantile([7])).toMatchObject({ p50Minutes: 7, p90Minutes: 7 })
  })

  it('bounds windows left-closed right-open and ignores unparseable timestamps', () => {
    expect(inWindow(at(10), null, null)).toBe(true)
    expect(inWindow('not-a-date', null, null)).toBe(false)
    expect(inWindow(at(0), at(1), null)).toBe(false)
    expect(inWindow(at(10), null, at(10))).toBe(false)
    expect(inWindow(at(10), at(10), at(11))).toBe(true)
  })
})

describe('dev startup metric gaps', () => {
  it('separates started admissions from waits and orders the longest wait first', () => {
    const metric = computeStartupMetric({
      facts: facts({
        admissions: [
          { reqId: 'a', requirementVersion: 1, at: at(10) },
          { reqId: 'b', requirementVersion: 1, at: at(20) },
          { reqId: 'c', requirementVersion: 1, at: at(30) },
          { reqId: 'd', requirementVersion: 1, at: at(40) },
          { reqId: 'd', requirementVersion: 1, at: at(45) },
          { reqId: 'e', requirementVersion: 1, at: 'not-a-date' },
          { reqId: 'f', requirementVersion: 1, at: 'not-a-date' },
          { reqId: 'f', requirementVersion: 1, at: at(50) },
          { reqId: 'h', requirementVersion: 1, at: at(60) },
          { reqId: 'h', requirementVersion: 1, at: 'not-a-date' },
        ],
        bindings: [
          { reqId: 'a', requirementVersion: 1, at: at(25) },
          { reqId: 'b', requirementVersion: 1, at: at(15) },
          { reqId: 'c', requirementVersion: 1, at: 'not-a-date' },
        ],
        requirements: [
          { reqId: 'b', status: 'blocked', blockedReason: '等待研发会话', createdAt: at(0) },
          { reqId: 'c', status: 'developing', blockedReason: '', createdAt: at(0) },
        ],
      }),
      from: null,
      to: WINDOW_TO,
      asOf: AS_OF,
    })

    expect(metric.state).toBe('measured')
    expect(metric.started).toMatchObject({ numerator: 1, denominator: 6, value: 0.167 })
    expect(metric.waits).toMatchObject({ samples: 1, p50Minutes: 15, p90Minutes: 15 })
    expect(metric.notStarted.map((item) => item.reqId)).toEqual(['b', 'c', 'd', 'f', 'h'])
    expect(metric.notStarted[0]).toMatchObject({ blockedReason: '等待研发会话', status: 'blocked' })
    expect(metric.notStarted[2]).toMatchObject({ blockedReason: '', status: 'unknown' })
  })

  it('reports not-run and no-sample without in-window admissions', () => {
    expect(
      computeStartupMetric({ facts: facts(), from: null, to: WINDOW_TO, asOf: AS_OF }).state,
    ).toBe('not-run')

    const outside = computeStartupMetric({
      facts: facts({
        admissions: [{ reqId: 'x', requirementVersion: 1, at: '2026-11-01T00:00:00.000Z' }],
      }),
      from: WINDOW_FROM,
      to: WINDOW_TO,
      asOf: AS_OF,
    })
    expect(outside.state).toBe('no-sample')
    expect(outside.started).toMatchObject({ numerator: 0, denominator: 0 })
  })

  it('falls back to zero elapsed time when asOf is unparseable', () => {
    const metric = computeStartupMetric({
      facts: facts({
        admissions: [{ reqId: 'a', requirementVersion: 1, at: at(10) }],
        requirements: [{ reqId: 'a', status: 'blocked', blockedReason: '等待', createdAt: at(0) }],
      }),
      from: null,
      to: WINDOW_TO,
      asOf: 'not-a-date',
    })
    expect(metric.notStarted[0]).toMatchObject({ waitedMinutes: 0, blockedReason: '等待' })
  })
})

describe('dev commit metric gaps', () => {
  it('measures the cycle from the first valid commit and sorts multiple valid commits', () => {
    const metric = computeCommitMetric({
      facts: facts({
        bindings: [{ reqId: 'a', requirementVersion: 2, at: at(10) }],
        candidates: [
          candidateFact({ requirementVersion: 2, candidateVersion: 1, at: at(20) }),
          candidateFact({
            requirementVersion: 2,
            candidateVersion: 2,
            candidateSha256: 'c2',
            at: at(30),
          }),
        ],
        commits: [
          { reqId: 'a', planVersion: 1, candidateSha256: 'c1', at: at(25) },
          { reqId: 'a', planVersion: 1, candidateSha256: 'c2', at: at(40) },
        ],
      }),
      from: null,
      to: WINDOW_TO,
      asOf: AS_OF,
    })

    expect(metric.state).toBe('measured')
    expect(metric.completed).toMatchObject({ numerator: 1, denominator: 1 })
    expect(metric.cycle).toMatchObject({ samples: 1, p50Minutes: 15 })
    expect(metric.pending).toEqual([])
  })

  it('orders pending commits by wait and records missing requirement facts', () => {
    const metric = computeCommitMetric({
      facts: facts({
        bindings: [
          { reqId: 'a', requirementVersion: 1, at: at(10) },
          { reqId: 'b', requirementVersion: 1, at: at(20) },
          { reqId: 'c', requirementVersion: 1, at: at(30) },
        ],
        requirements: [
          { reqId: 'a', status: 'blocked', blockedReason: '等待审查', createdAt: at(0) },
          { reqId: 'b', status: 'developing', blockedReason: '', createdAt: at(0) },
        ],
      }),
      from: null,
      to: WINDOW_TO,
      asOf: AS_OF,
    })

    expect(metric.completed).toMatchObject({ numerator: 0, denominator: 3 })
    expect(metric.cycle).toMatchObject({ samples: 0, p50Minutes: null })
    expect(metric.pending.map((item) => item.reqId)).toEqual(['a', 'b', 'c'])
    expect(metric.pending[0]).toMatchObject({ blockedReason: '等待审查', status: 'blocked' })
    expect(metric.pending[2]).toMatchObject({ blockedReason: '', status: 'unknown' })
  })

  it('ignores commits without a matching candidate or with unparseable timestamps', () => {
    const metric = computeCommitMetric({
      facts: facts({
        bindings: [{ reqId: 'a', requirementVersion: 1, at: at(10) }],
        candidates: [
          candidateFact({ reqId: 'b', at: at(20) }),
          candidateFact({ requirementVersion: 2, at: at(20) }),
          candidateFact({ at: at(20) }),
        ],
        commits: [
          { reqId: 'a', planVersion: 1, candidateSha256: 'other', at: at(25) },
          { reqId: 'a', planVersion: 1, candidateSha256: 'c1', at: 'not-a-date' },
          { reqId: 'b', planVersion: 1, candidateSha256: 'c1', at: at(25) },
        ],
      }),
      from: null,
      to: WINDOW_TO,
      asOf: AS_OF,
    })
    expect(metric.completed.numerator).toBe(0)
    expect(metric.pending).toHaveLength(1)
  })

  it('ignores candidates whose own timestamp is unparseable', () => {
    const metric = computeCommitMetric({
      facts: facts({
        bindings: [{ reqId: 'a', requirementVersion: 1, at: at(10) }],
        candidates: [candidateFact({ at: 'not-a-date' })],
        commits: [{ reqId: 'a', planVersion: 1, candidateSha256: 'c1', at: at(25) }],
      }),
      from: null,
      to: WINDOW_TO,
      asOf: AS_OF,
    })
    expect(metric.completed.numerator).toBe(0)
  })

  it('ignores commits recorded before the binding or before their candidate', () => {
    const metric = computeCommitMetric({
      facts: facts({
        bindings: [{ reqId: 'a', requirementVersion: 1, at: at(10) }],
        candidates: [candidateFact({ at: at(20) })],
        commits: [
          { reqId: 'a', planVersion: 1, candidateSha256: 'c1', at: at(5) },
          { reqId: 'a', planVersion: 1, candidateSha256: 'c1', at: at(15) },
        ],
      }),
      from: null,
      to: WINDOW_TO,
      asOf: AS_OF,
    })
    expect(metric.completed.numerator).toBe(0)
  })

  it('ignores a candidate superseded by a newer candidate before the commit', () => {
    const metric = computeCommitMetric({
      facts: facts({
        bindings: [{ reqId: 'a', requirementVersion: 1, at: at(10) }],
        candidates: [
          candidateFact({ at: at(12) }),
          candidateFact({ candidateVersion: 2, candidateSha256: 'c2', at: at(14) }),
          candidateFact({ candidateVersion: 3, candidateSha256: 'c3', at: 'not-a-date' }),
        ],
        commits: [{ reqId: 'a', planVersion: 1, candidateSha256: 'c1', at: at(20) }],
      }),
      from: null,
      to: WINDOW_TO,
      asOf: AS_OF,
    })
    expect(metric.completed.numerator).toBe(0)
  })

  it('reports not-run and no-sample without in-window bindings', () => {
    expect(
      computeCommitMetric({ facts: facts(), from: null, to: WINDOW_TO, asOf: AS_OF }).state,
    ).toBe('not-run')

    const outside = computeCommitMetric({
      facts: facts({
        bindings: [{ reqId: 'x', requirementVersion: 1, at: '2026-11-01T00:00:00.000Z' }],
      }),
      from: WINDOW_FROM,
      to: WINDOW_TO,
      asOf: AS_OF,
    })
    expect(outside.state).toBe('no-sample')
  })

  it('falls back to zero elapsed wait when asOf is unparseable', () => {
    const metric = computeCommitMetric({
      facts: facts({ bindings: [{ reqId: 'a', requirementVersion: 1, at: at(10) }] }),
      from: null,
      to: WINDOW_TO,
      asOf: 'not-a-date',
    })
    expect(metric.pending[0]).toMatchObject({ waitedMinutes: 0, status: 'unknown' })
  })
})

describe('dev first-pass metric gaps', () => {
  it('keeps the earliest attempt per version and classifies environment blocks', () => {
    const metric = computeFirstPassMetric({
      facts: facts({
        attempts: [
          {
            reqId: 'a',
            requirementVersion: 1,
            candidateSha256: 'c1',
            attemptNumber: 1,
            verdict: 'pass',
            failureKind: '',
            at: at(5),
          },
          {
            reqId: 'a',
            requirementVersion: 1,
            candidateSha256: 'c1',
            attemptNumber: 2,
            verdict: 'block',
            failureKind: 'test',
            at: at(6),
          },
          {
            reqId: 'b',
            requirementVersion: 1,
            candidateSha256: 'c2',
            attemptNumber: 1,
            verdict: 'block',
            failureKind: 'env',
            at: at(7),
          },
          {
            reqId: 'c',
            requirementVersion: 1,
            candidateSha256: 'c3',
            attemptNumber: 1,
            verdict: 'block',
            failureKind: 'environment',
            at: at(8),
          },
          {
            reqId: 'd',
            requirementVersion: 1,
            candidateSha256: 'c4',
            attemptNumber: 1,
            verdict: 'pass',
            failureKind: '',
            at: 'not-a-date',
          },
          {
            reqId: 'e',
            requirementVersion: 1,
            candidateSha256: 'c5',
            attemptNumber: 1,
            verdict: 'pass',
            failureKind: '',
            at: '2026-11-01T00:00:00.000Z',
          },
        ],
        requirements: [
          { reqId: 'a', status: 'delivered', blockedReason: '', createdAt: at(0) },
          { reqId: 'z', status: 'specified', blockedReason: '', createdAt: at(0) },
          {
            reqId: 'old',
            status: 'specified',
            blockedReason: '',
            createdAt: '2026-11-01T00:00:00.000Z',
          },
        ],
      }),
      from: WINDOW_FROM,
      to: WINDOW_TO,
    })

    expect(metric.state).toBe('measured')
    expect(metric.passed).toMatchObject({ numerator: 1, denominator: 3, value: 0.333 })
    expect(metric.environmentBlocked).toBe(2)
    expect(metric.noResult).toBe(1)
  })

  it('reports not-run and no-sample when no attempt lands in the window', () => {
    expect(computeFirstPassMetric({ facts: facts(), from: null, to: WINDOW_TO }).state).toBe(
      'not-run',
    )

    const outside = computeFirstPassMetric({
      facts: facts({
        attempts: [
          {
            reqId: 'x',
            requirementVersion: 1,
            candidateSha256: 'c',
            attemptNumber: 1,
            verdict: 'pass',
            failureKind: '',
            at: '2026-11-01T00:00:00.000Z',
          },
        ],
      }),
      from: WINDOW_FROM,
      to: WINDOW_TO,
    })
    expect(outside.state).toBe('no-sample')
  })
})

describe('dev manual metric gaps', () => {
  it('merges overlapping intervals, keeps unknown durations and counts involvement', () => {
    const metric = computeManualMetric({
      facts: facts({
        requirements: [
          { reqId: 'a', status: 'developing', blockedReason: '', createdAt: at(0) },
          { reqId: 'b', status: 'developing', blockedReason: '', createdAt: at(0) },
          { reqId: 'c', status: 'developing', blockedReason: '', createdAt: at(0) },
          { reqId: 'd', status: 'developing', blockedReason: '', createdAt: at(0) },
          { reqId: 'e', status: 'developing', blockedReason: '', createdAt: at(0) },
          { reqId: 'f', status: 'developing', blockedReason: '', createdAt: at(0) },
          { reqId: 'g', status: 'developing', blockedReason: '', createdAt: at(0) },
          {
            reqId: 'out',
            status: 'delivered',
            blockedReason: '',
            createdAt: '2026-11-01T00:00:00.000Z',
          },
        ],
        interventions: [
          { reqId: 'a', startedAt: at(10), endedAt: at(20), actor: 'owner' },
          { reqId: 'a', startedAt: at(15), endedAt: at(25), actor: 'owner' },
          { reqId: 'b', startedAt: at(30), endedAt: null, actor: 'owner' },
          { reqId: 'c', startedAt: 'not-a-date', endedAt: null, actor: 'owner' },
          { reqId: 'd', startedAt: at(50), endedAt: at(60), actor: 'owner' },
          { reqId: 'd', startedAt: at(70), endedAt: at(80), actor: 'owner' },
          { reqId: 'e', startedAt: at(90), endedAt: 'not-a-date', actor: 'owner' },
          { reqId: 'g', startedAt: at(10), endedAt: at(30), actor: 'owner' },
          { reqId: 'g', startedAt: at(15), endedAt: at(20), actor: 'owner' },
          {
            reqId: 'out',
            startedAt: '2026-11-01T00:00:00.000Z',
            endedAt: '2026-11-01T00:10:00.000Z',
            actor: 'owner',
          },
        ],
      }),
      from: WINDOW_FROM,
      to: WINDOW_TO,
    })

    expect(metric.state).toBe('measured')
    expect(metric.rate).toMatchObject({ numerator: 5, denominator: 7, value: 0.714 })
    expect(metric.minutes).toBe(55)
    expect(metric.samples).toBe(3)
    expect(metric.unknownDuration).toBe(2)
    expect(metric.requirements.map((item) => item.reqId)).toEqual(['a', 'b', 'd', 'e', 'g'])
    expect(metric.requirements.find((item) => item.reqId === 'a')).toMatchObject({
      minutes: 15,
      unknown: false,
    })
    expect(metric.requirements.find((item) => item.reqId === 'b')).toMatchObject({
      minutes: 0,
      unknown: true,
    })
    expect(metric.requirements.find((item) => item.reqId === 'd')).toMatchObject({
      minutes: 20,
      unknown: false,
    })
  })

  it('reports not-run and no-sample without in-window requirements', () => {
    expect(computeManualMetric({ facts: facts(), from: null, to: WINDOW_TO }).state).toBe('not-run')

    const outside = computeManualMetric({
      facts: facts({
        requirements: [
          {
            reqId: 'x',
            status: 'delivered',
            blockedReason: '',
            createdAt: '2026-11-01T00:00:00.000Z',
          },
        ],
      }),
      from: WINDOW_FROM,
      to: WINDOW_TO,
    })
    expect(outside.state).toBe('no-sample')
    expect(outside.requirements).toEqual([])
  })
})

describe('dev metrics view and window comparison', () => {
  it('nests the previous window view and refuses invalid windows', () => {
    const current = computeDevMetrics({
      facts: facts(),
      window: { key: 'all', from: null, to: WINDOW_TO },
      asOf: AS_OF,
      previous: null,
    })
    expect(current.previous).toBeNull()
    expect(current.window.key).toBe('all')

    const view = computeDevMetrics({
      facts: facts(),
      window: { key: '1d', from: WINDOW_FROM, to: WINDOW_TO },
      asOf: AS_OF,
      previous: previousWindow({ from: WINDOW_FROM, to: WINDOW_TO }),
    })
    expect(view.previous?.window).toEqual({
      key: '1d-previous',
      from: '2026-11-30T00:00:00.000Z',
      to: WINDOW_FROM,
    })
    expect(view.previous?.previous).toBeNull()
    expect(view.previous?.startup.state).toBe('not-run')

    expect(previousWindow({ from: null, to: WINDOW_TO })).toBeNull()
    expect(previousWindow({ from: 'not-a-date', to: WINDOW_TO })).toBeNull()
    expect(previousWindow({ from: WINDOW_FROM, to: 'not-a-date' })).toBeNull()
    expect(previousWindow({ from: WINDOW_TO, to: WINDOW_FROM })).toBeNull()
  })
})

describe('task failure advice review attribution', () => {
  const base = {
    state: 'failed',
    reason: '正式测试失败（退出码 1）',
    files: ['docs/a.md'],
    remainingRounds: 1,
    failureStage: FAILURE_IMPLEMENTATION_REVIEW,
  } satisfies TaskFailureInput

  it('falls back to generic advice for non-object, array and non-blocking reviews', () => {
    expect(
      requireValue(buildTaskFailureAdvice({ ...base, review: null })).actions.join('\n'),
    ).toContain('正式测试日志')
    expect(
      requireValue(buildTaskFailureAdvice({ ...base, review: 'block' })).actions.join('\n'),
    ).toContain('正式测试日志')
    expect(
      requireValue(buildTaskFailureAdvice({ ...base, review: [] })).actions.join('\n'),
    ).toContain('正式测试日志')
    expect(
      requireValue(
        buildTaskFailureAdvice({
          ...base,
          review: { verdict: 'pass', blocking: ['旧审查结论'] },
        }),
      ).actions.join('\n'),
    ).not.toContain('旧审查结论')
    expect(
      requireValue(
        buildTaskFailureAdvice({
          ...base,
          review: { verdict: 'block', blocking: '不是数组' },
        }),
      ).actions.join('\n'),
    ).toContain('正式测试日志')
  })

  it('keeps only string blocking findings and ignores non-blocking verdicts', () => {
    const advice = buildTaskFailureAdvice({
      ...base,
      review: { verdict: 'block', blocking: ['测试没有覆盖失败分支', 42, null] },
    })
    expect(requireValue(advice).cause).toContain('测试没有覆盖失败分支')
    expect(requireValue(advice).actions.join('\n')).toContain('按审查阻断项逐条修复')
    expect(requireValue(advice).actions.join('\n')).not.toContain('42')
  })

  it('ignores review blocks recorded for another failure stage', () => {
    const advice = buildTaskFailureAdvice({
      ...base,
      failureStage: undefined,
      review: { verdict: 'block', blocking: ['旧审查结论'] },
    })
    expect(requireValue(advice).actions.join('\n')).not.toContain('旧审查结论')
  })

  it('names an empty allowed-file list when the round produced no changes', () => {
    const advice = buildTaskFailureAdvice({
      ...base,
      reason: '开发回合没有产生任何文件改动',
      files: [],
    })
    expect(requireValue(advice).actions.join('\n')).toContain('允许文件清单（空）')
  })
})

it.each([
  { exitCode: 1, output: '' },
  { exitCode: 1, output: '  ' },
  { exitCode: null, output: 'missing input' },
  { exitCode: undefined, output: 'missing input' },
])('rejects business review with an unobservable control %j', ({ exitCode, output }) => {
  const item = {
    text: 'document',
    status: 'pass' as const,
    evidence: 'verified document',
    commands: ['pos', 'neg'],
  }
  const issues = validateBusinessReview({
    scenarios: ['document'],
    acceptanceCriteria: ['document'],
    requireControls: true,
    review: {
      verdict: 'pass',
      summary: 'done',
      findings: [],
      blocking: [],
      scenarios: [item],
      acceptance: [item],
      points: [],
      businessRules: [],
      exceptions: [],
    },
    runs: [
      { label: 'pos', output: item.evidence, exitCode: 0 },
      {
        label: 'neg',
        expectFailure: true,
        output,
        ...(exitCode === undefined ? {} : { exitCode }),
      },
    ],
  })
  expect(issues.join(' ')).toContain('错误对照')
})
