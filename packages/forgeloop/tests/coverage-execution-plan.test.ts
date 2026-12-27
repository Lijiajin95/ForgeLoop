import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { structuredSpecOf, withPromptRequirementSource } from './spec-fixture.js'
import { RuleViolationError } from '../src/domain/errors.js'
import { mkdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ExecutionPlan } from '../src/runtime/execution-plan.js'
import { resolveConfig, type ForgeLoopConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import type { AgentRunResult } from '../src/runtime/agent-runner.js'
import {
  latestVersion,
  requirementTextOf,
  validateRequirement,
  type Requirement,
  type RequirementAnalysis,
} from '../src/domain/requirement.js'
import type { TaskPlan, TaskPlanApproval } from '../src/domain/task-plan.js'
import { requireValue } from './support/runtime.js'

const NOW = '2026-11-03T10:00:00.000Z'

let root = ''
let config: ForgeLoopConfig
let requirement: Requirement | null
let analysis: RequirementAnalysis | null
let latestPlan: TaskPlan | null
let approved: boolean
let responses: AgentRunResult[]
let statuses: Array<[string, string, string]>
let plan: TaskPlan | null
let runnerCalls: Array<{ prompt: string }>
let repo: PlanRepository

class PlanRepository extends Repository {
  constructor() {
    super(Database.open(':memory:'))
  }

  override getRequirement(_reqId: string): Requirement | null {
    return requirement
  }

  override latestTaskPlan(_reqId: string): TaskPlan | null {
    return latestPlan
  }

  override planApproval(_reqId: string, _planVersion: number): TaskPlanApproval | null {
    return approved
      ? {
          requirementId: 'req-1',
          planVersion: 1,
          approvedBy: 'owner',
          source: 'owner',
          approvedAt: NOW,
        }
      : null
  }

  override latestAnalysis(_reqId: string): RequirementAnalysis | null {
    return analysis
  }

  override nextPlanVersion(_reqId: string): number {
    return 1
  }

  override recordTaskPlan(value: TaskPlan): void {
    plan = value
    latestPlan = value
  }

  override setStatus(reqId: string, status: string, detail = ''): void {
    statuses.push([reqId, status, detail])
  }
}

const validPlan = {
  tasks: [
    {
      task_id: 'a',
      goal: '写文档',
      files: ['docs/a.md'],
      acceptance: '文档存在',
      test_command: ['node', '-e', 'process.exit(0)'],
      depends_on: [],
    },
    {
      task_id: 'b',
      goal: '写示例',
      files: ['docs/b.md'],
      acceptance: '示例存在',
      test_command: ['node', '-e', 'process.exit(0)'],
      depends_on: ['a'],
    },
  ],
}

const pythonPlan = {
  tasks: [
    {
      task_id: 'a',
      goal: '写脚本',
      files: ['scripts/old.py'],
      acceptance: '脚本存在',
      test_command: ['python3', 'scripts/old.py'],
      depends_on: [],
    },
    {
      task_id: 'b',
      goal: '再写脚本',
      files: ['scripts/older.py'],
      acceptance: '脚本存在',
      test_command: ['python3', 'scripts/older.py'],
      depends_on: ['a'],
    },
  ],
}

function result(text: string, status: AgentRunResult['status'] = 'completed'): AgentRunResult {
  return {
    status,
    text,
    sessionId: 'session-fake',
    reason: status === 'completed' ? '' : 'runner failed',
    transcriptPath: join(root, 'transcript.jsonl'),
    durationMs: 1,
    toolCalls: [],
  }
}

function executionPlan(
  onRun?: (prompt: string) => AgentRunResult | Promise<AgentRunResult>,
): ExecutionPlan {
  return new ExecutionPlan({
    config,
    repo,
    now: () => NOW,
    charge: () => undefined,
    runner: {
      run: (request: { prompt: string }) => {
        runnerCalls.push({ prompt: request.prompt })
        return Promise.resolve(onRun?.(request.prompt) ?? responses.shift() ?? result('{}'))
      },
    },
    existingPackages: () => [],
    admitRequirement: () => {
      throw new Error('not used')
    },
    reviewPlan: () =>
      Promise.resolve({
        state: 'done',
        review: {
          verdict: 'block',
          blocking: ['范围太大'],
          findings: [],
          summary: '',
          verificationPlan: [],
        },
      }),
  })
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-plan-'))
  config = resolveConfig({
    project: 'demo',
    projectPath: root,
    recordsRoot: join(root, '.forgeloop'),
    activeRoots: ['packages/', 'docs/', 'contracts/', 'config/', 'scripts/ts/'],
    agent: { timeoutSeconds: 10 },
  })
  requirement = {
    reqId: 'req-1',
    project: 'demo',
    status: 'draft',
    blockedReason: '',
    source: 'test',
    submittedBy: 'owner',
    versions: [
      { version: 1, text: '实现一个改动', createdAt: NOW, revisedBy: 'owner', source: 'test' },
    ],
  }
  analysis = {
    analysisVersion: 1,
    requirementVersion: 1,
    goal: '实现改动',
    scenarios: ['完成'],
    acceptanceCriteria: ['通过'],
    clarifications: [],
    createdAt: NOW,
  }
  latestPlan = null
  approved = false
  responses = []
  statuses = []
  plan = null
  runnerCalls = []
  repo = new PlanRepository()
})

afterEach(() => {
  repo.close()
  rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('execution plan failure paths', () => {
  it('allows an absent text context without accepting an empty or malformed requirement', () => {
    const empty = { ...requireValue(requirement), versions: [] }
    expect(requirementTextOf(null)).toBe('')
    expect(requirementTextOf(empty)).toBe('')
    expect(() => validateRequirement(empty)).toThrow('需求至少要有原始输入这一版本')
    expect(() => latestVersion(empty)).toThrow('需求至少要有原始输入这一版本')
    const blank = {
      ...empty,
      versions: [{ version: 1, text: '  ', createdAt: NOW, revisedBy: 'owner', source: 'test' }],
    }
    expect(requirementTextOf(blank)).toBe('  ')
    expect(() => validateRequirement(blank)).toThrow('需求版本原文不能为空')
  })

  it('fails planning when the requirement does not exist', async () => {
    requirement = null
    const outcome = await executionPlan().executeDevPlanning('req-1', new AbortController().signal)
    expect(outcome).toEqual({ state: 'failed', detail: '未找到需求 req-1' })
  })

  it('fails planning before an analysis exists', async () => {
    analysis = null
    const outcome = await executionPlan().executeDevPlanning('req-1', new AbortController().signal)
    expect(outcome).toEqual({ state: 'failed', detail: '尚无分析结论，不能规划' })
  })

  it('fails planning when the analysis is stale', async () => {
    analysis = { ...requireValue(analysis), requirementVersion: 0 }
    const outcome = await executionPlan().executeDevPlanning('req-1', new AbortController().signal)
    expect(outcome.detail).toContain('请重新分析')
  })

  it('fails planning while clarifications remain', async () => {
    analysis = { ...requireValue(analysis), clarifications: ['需要确认范围'] }
    const outcome = await executionPlan().executeDevPlanning('req-1', new AbortController().signal)
    expect(outcome).toEqual({
      state: 'failed',
      detail: '分析仍有待澄清项；回答后修订需求并重新分析',
    })
  })

  it('rejects changing an approved plan without explicit permission', async () => {
    latestPlan = {
      taskPlanId: 'plan-req-1-1',
      requirementId: 'req-1',
      project: 'demo',
      planVersion: 1,
      requirementVersion: 1,
      tasks: [],
      createdAt: NOW,
    }
    approved = true
    const outcome = await executionPlan().executeDevPlanning('req-1', new AbortController().signal)
    expect(outcome.detail).toContain('已批准并冻结')
  })

  it('returns the runner failure reason', async () => {
    responses = [result('', 'timeout')]
    const outcome = await executionPlan().executeDevPlanning('req-1', new AbortController().signal)
    expect(outcome).toEqual({ state: 'failed', detail: 'runner failed' })
  })

  it('feeds a malformed plan back and blocks after three attempts', async () => {
    responses = [result('not json'), result('still not json'), result('{}')]
    const outcome = await executionPlan().executeDevPlanning('req-1', new AbortController().signal)
    expect(outcome.state).toBe('failed')
    expect(outcome.detail).toContain('任务包不合规')
    expect(runnerCalls.at(-1)?.prompt).toContain('被程序拒绝')
    expect(statuses.at(-1)).toEqual(['req-1', 'blocked', outcome.detail])
  })

  it('feeds language boundary violations back with each offending field', async () => {
    responses = [
      result(JSON.stringify(pythonPlan)),
      result(JSON.stringify(pythonPlan)),
      result(JSON.stringify(pythonPlan)),
    ]
    const outcome = await executionPlan().executeDevPlanning('req-1', new AbortController().signal)
    expect(outcome.state).toBe('failed')
    expect(outcome.detail).toContain('活动工程边界')
    expect(outcome.detail).toContain('a.files=scripts/old.py')
    expect(runnerCalls.at(-1)?.prompt).toContain('任务文件必须落在当前活动工程范围内')
    expect(statuses.at(-1)?.[1]).toBe('blocked')
  })

  it('records a generated plan and keeps the review advisory', async () => {
    responses = [
      result(JSON.stringify(validPlan)),
      result(JSON.stringify(validPlan)),
      result(JSON.stringify(validPlan)),
    ]
    const outcome = await executionPlan().executeDevPlanning('req-1', new AbortController().signal)
    expect(outcome.state).toBe('done')
    expect(outcome.detail).toContain('只记录，不再阻断')
    expect(plan?.tasks).toHaveLength(2)
    expect(statuses.at(-1)?.[1]).toBe('plan_proposed')
  })
})

describe('analysis lifecycle and bounded corrections', () => {
  const reply = structuredSpecOf({
    goal: '实现一个改动',
    scenarios: ['离线检索'],
    acceptance_criteria: ['显示已保存的订单'],
    clarifications: [],
  })

  it('selects library drafts using only the latest revision while retaining the full prompt history', async () => {
    const folder = join(root, 'docs', 'product', 'library')
    mkdirSync(folder, { recursive: true })
    for (let i = 0; i < 17; i++) {
      const id = 'rules.topic-' + i
      const header = {
        id,
        title: id,
        status: 'draft',
        topics: [id],
        summary: 'Candidate rule ' + i,
        source: 'user:test',
        updatedAt: '2026-11-01',
      }
      writeFileSync(
        join(folder, id + '.md'),
        '<!-- library\n' + JSON.stringify(header) + '\n-->\nPolicy',
      )
    }
    const version = { revisedBy: 'owner', source: 'test', createdAt: NOW }
    requirement = {
      ...requireValue(requirement),
      versions: [
        { ...version, version: 1, text: '参考 rules.topic-3' },
        { ...version, version: 2, text: '改为参考 rules.topic-8' },
      ],
    }
    analysis = null
    const execution = executionPlan(() => {
      requirement = null
      return result(reply)
    })
    const outcome = await execution.executeAnalysis('req-1', new AbortController().signal)
    expect(outcome).toMatchObject({ state: 'failed', stale: true })
    const prompt = requireValue(runnerCalls[0]).prompt
    expect(prompt).toContain('参考 rules.topic-3')
    expect(prompt).toContain('改为参考 rules.topic-8')
    expect(prompt).toContain('Candidate rule 8')
    expect(prompt).not.toContain('Candidate rule 3')
  })

  it('records a late response as stale if the requirement disappears before the turn returns', async () => {
    analysis = null
    const execution = executionPlan(() => {
      requirement = null
      return result(reply)
    })
    const outcome = await execution.executeAnalysis('req-1', new AbortController().signal)
    expect(outcome).toMatchObject({
      state: 'failed',
      stale: true,
      detail: '分析结果已过期，只保留审计记录：需求已不存在',
    })
    expect(repo.analysisAttempts('req-1', 1)).toMatchObject([
      { attempt: 1, outcome: 'stale', detail: '结果迟到已丢弃：需求已不存在' },
    ])
    expect(execution.isAnalyzing('req-1', 1)).toBe(false)
    expect(statuses).toEqual([])
  })

  it.each(['library', 'revision'])(
    'keeps the %s rejection and retries with a bounded correction in a single shared analysis',
    async (fault) => {
      analysis = null
      if (fault === 'library') {
        const folder = join(root, 'docs', 'product', 'library')
        mkdirSync(folder, { recursive: true })
        const header = {
          id: 'scope.rule',
          title: '检索',
          status: 'confirmed',
          topics: ['scope'],
          summary: '离线检索必须可用',
          source: 'user:test',
          updatedAt: '2026-11-01',
          always: true,
        }
        writeFileSync(
          join(folder, 'scope.rule.md'),
          '<!-- library\n' + JSON.stringify(header) + '\n-->\n\n# 检索\n\n必须可用\n',
        )
      } else {
        vi.spyOn(repo, 'nextAnalysisVersion').mockImplementation(() => {
          throw new RuleViolationError('分析版本冲突')
        })
      }
      const execution = executionPlan((prompt) =>
        result(withPromptRequirementSource(prompt, reply)),
      )
      const signal = new AbortController().signal
      const [first, second] = await Promise.all([
        execution.executeAnalysis('req-1', signal),
        execution.executeAnalysis('req-1', signal),
      ])
      expect(first.state, first.detail).toBe('failed')
      expect(second).toEqual(first)
      const code = fault === 'library' ? 'library_review.invalid' : 'rule_violation'
      const path = fault === 'library' ? 'library_review' : '（未定位到字段）'
      expect(first.detail).toContain(code)
      expect(runnerCalls).toHaveLength(2)
      expect(runnerCalls[1]?.prompt).toContain('code=' + code + ' path=' + path)
      const attempts = repo.analysisAttempts('req-1', 1)
      expect(attempts).toMatchObject([
        { attempt: 1, outcome: 'failed', failureKind: 'structural', failureCode: code },
        { attempt: 2, outcome: 'failed', failureKind: 'structural', failureCode: code },
      ])
      expect(execution.isAnalyzing('req-1', 1)).toBe(false)
    },
  )
})

it('keeps the outer turn in flight after an earlier reentrant analysis settles', async () => {
  analysis = null
  const deferred = Promise.withResolvers<AgentRunResult>()
  const controller = new AbortController()
  let nested: ReturnType<ExecutionPlan['executeAnalysis']> | undefined
  const execution = executionPlan(() => {
    if (runnerCalls.length === 1) {
      nested = execution.executeAnalysis('req-1', controller.signal)
      return deferred.promise
    }
    return result('', 'error')
  })
  const outer = execution.executeAnalysis('req-1', controller.signal)
  try {
    expect(nested).toBeDefined()
    expect((await nested)?.state).toBe('failed')
    expect(execution.isAnalyzing('req-1', 1)).toBe(true)
    const joined = execution.executeAnalysis('req-1', controller.signal)
    deferred.resolve(result('', 'error'))
    expect(await joined).toEqual(await outer)
    expect(runnerCalls).toHaveLength(2)
    expect(execution.isAnalyzing('req-1', 1)).toBe(false)
  } finally {
    deferred.resolve(result('', 'error'))
    await outer
  }
})
