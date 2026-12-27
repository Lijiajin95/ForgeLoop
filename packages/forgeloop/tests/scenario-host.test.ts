import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveConfig } from '../src/config.js'
import { AGENT_PRODUCT } from '../src/domain/agents.js'
import type { RequirementAnalysis } from '../src/domain/requirement.js'
import type { PlannedTask, TaskPlan } from '../src/domain/task-plan.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { AgentRunner, type AgentRunRequest } from '../src/runtime/agent-runner.js'
import * as logging from '../src/runtime/log.js'
import { businessReviewPrompt } from '../src/runtime/prompts.js'
import { fetchWeb } from '../src/runtime/web-tools.js'
import { asyncResult, parseJsonRecord, requireValue } from './support/runtime.js'

let root = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-scenario-host-'))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

function hostContext(): Record<string, unknown> {
  const parent = { id: 'session-biz' }
  return {
    get: (name: string) => {
      if (name === 'agents') {
        return { get: (id: string) => (id === parent.id ? parent : undefined) }
      }
      if (name === 'subagents') {
        return {
          startActivation: (spec: Record<string, unknown>) =>
            asyncResult(() => ({
              childId: String(spec['childId']),
              name: 'agent-1',
              messageId: 'm-1',
              result: Promise.resolve({
                output: [{ type: 'text', text: '分析完成' }],
                stopReason: 'completed',
              }),
              dispose: () => asyncResult(() => undefined),
            })),
        }
      }
      return undefined
    },
  }
}

describe('host boundary paths', () => {
  it('rejects http and https inputs without an authority before calling fetch', async () => {
    const request = vi.fn()
    vi.stubGlobal('fetch', request)
    for (const input of ['http:///', 'https://?q=1', 'http://:443/']) {
      expect(await fetchWeb(input)).toEqual({ ok: false, reason: '页面地址不是合法 URL' })
    }
    expect(request).not.toHaveBeenCalled()
  })

  it('renders legacy analyses with empty list columns as empty scenarios and criteria', () => {
    const reqId = 'req-legacy-empty'
    const database = Database.open(join(root, 'records.sqlite'))
    const repository = new Repository(database)
    try {
      repository.submit({
        reqId,
        project: 'demo',
        text: '看板支持按状态筛选',
        submittedBy: 'owner',
        source: 'test',
        now: '2026-10-23T00:00:00.000Z',
      })
      const recorded: RequirementAnalysis & { reqId: string } = {
        reqId,
        analysisVersion: 1,
        requirementVersion: 1,
        goal: '看板可按状态筛选',
        scenarios: ['按状态筛选'],
        acceptanceCriteria: ['筛选后只显示匹配项'],
        clarifications: [],
        createdAt: '2026-10-23T00:00:01.000Z',
      }
      repository.recordAnalysis(recorded)
      database.handle
        .prepare(
          "UPDATE requirement_analyses SET scenarios = '', acceptance_criteria = '' WHERE req_id = ?",
        )
        .run(reqId)
      const analysis = requireValue(repository.latestAnalysis(reqId), '持久化分析')
      const task: PlannedTask = {
        taskId: 't1',
        goal: '实现筛选',
        files: ['docs/filter.md'],
        acceptance: '筛选后只显示匹配项',
        testCommand: ['node', '-e', 'process.exit(0)'],
        dependsOn: [],
        limits: { limitSeconds: 60, maxFailureRounds: 2 },
        authorizationSource: 'plan-approval:req-legacy-empty:v1:owner',
      }
      const plan: TaskPlan = {
        taskPlanId: 'plan-1',
        requirementId: reqId,
        project: 'demo',
        planVersion: 1,
        requirementVersion: 1,
        tasks: [task],
        createdAt: '2026-10-23T00:00:02.000Z',
      }
      const candidate = 'a'.repeat(64)
      const prompt = businessReviewPrompt({
        requirement: requireValue(repository.getRequirement(reqId), '需求'),
        analysis,
        plan,
        candidateSha256: candidate,
        commands: [],
      })
      expect(analysis.scenarios).toEqual([])
      expect(analysis.acceptanceCriteria).toEqual([])
      expect(prompt).toContain('业务场景：\n\n业务规则：\n（没有额外业务规则）')
      expect(prompt).toContain('验收标准：\n\n\n已准入任务包 v1：')
      expect(prompt).toContain('- t1｜实现筛选')
      expect(prompt).toContain('（没有可用的测试命令输出）')
      expect(prompt).toContain(`候选身份：${candidate}`)
    } finally {
      repository.close()
    }
  })

  it('logs the resolved parent identity for a completed runner turn', async () => {
    vi.stubEnv('DSH_HOME', root)
    const config = resolveConfig(
      {
        project: 'demo',
        projectPath: root,
        recordsRoot: join(root, '.forgeloop'),
        owner: 'owner',
        agent: { provider: 'p', model: 'm', timeoutSeconds: 30 },
        logging: { level: 'debug' },
      },
      root,
    )
    const lines: string[] = []
    const logger = logging.createPluginLogger(config, {
      destination: {
        write: (line: string) => {
          lines.push(line)
        },
      },
    })
    const factory = vi.spyOn(logging, 'createPluginLogger').mockReturnValue(logger)
    try {
      const request: AgentRunRequest = {
        role: AGENT_PRODUCT,
        cwd: root,
        prompt: '分析需求',
        permission: 'workspace-write',
        transcriptPath: join(root, 'sessions', 'analysis.jsonl'),
        source: 'dsh-session:session-biz:m-1',
        workKey: 'analysis:req-log',
        attempt: 1,
        phase: 'analysis',
        reqId: 'req-log',
      }
      const runner = new AgentRunner({ ctx: hostContext(), agent: config.agent, config })
      const result = await runner.run(request)
      expect(result).toMatchObject({
        status: 'completed',
        text: '分析完成',
        parentSessionId: 'session-biz',
      })
      expect(lines).toHaveLength(1)
      const record = parseJsonRecord(requireValue(lines[0], '日志行'), '日志行')
      expect(record['event']).toBe('agent.turn')
      expect(record['role']).toBe(AGENT_PRODUCT)
      expect(record['parentSessionId']).toBe('session-biz')
      expect(record['status']).toBe('completed')
    } finally {
      factory.mockRestore()
    }
  })
})
