import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { resolveConfig } from '../src/config.js'
import { ForgeLoopRuntime, type AgentLike } from '../src/runtime/service.js'
import type { AgentRunRequest, AgentRunResult } from '../src/runtime/agent-runner.js'
import { APPROVED, PLAN_PROPOSED } from '../src/domain/status.js'
import { structuredPlanOf, structuredSpecOf, withPromptRequirementSource } from './spec-fixture.js'
import { asyncResult, recordOf } from './support/runtime.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function makeProject(): string {
  const dir = mkdtempSync(join(tmpdir(), 'forgeloop-auto-approval-'))
  roots.push(dir)
  git(dir, ['init', '-q'])
  git(dir, ['config', 'user.email', 'test@example.com'])
  git(dir, ['config', 'user.name', 'Test'])
  writeFileSync(join(dir, '.gitignore'), '.forgeloop/\n')
  writeFileSync(join(dir, 'README.md'), 'fixture\n')
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-qm', 'base'])
  return dir
}

const analysisText = structuredSpecOf({
  goal: '看板支持按状态过滤',
  scenarios: ['按状态筛选需求与任务'],
  acceptance_criteria: ['筛选后只显示匹配项'],
  clarifications: [],
})

const planText = structuredPlanOf({
  technical_solution: {
    summary: '在现有插件内增加过滤视图',
    approach: ['定义过滤参数', '增加视图与测试'],
    risks: ['不改变默认列表行为'],
  },
  tasks: [
    {
      task_id: 'ui',
      goal: '增加过滤控件',
      files: ['README.md'],
      acceptance: '控件可选择状态',
      test_command: ['node', '-e', 'process.exit(0)'],
      depends_on: [],
    },
  ],
})

function runtimeFor(project: string) {
  const runner: AgentLike = {
    run(request: AgentRunRequest): Promise<AgentRunResult> {
      const text =
        request.role === 'dev' || request.prompt.includes('技术方案') ? planText : analysisText
      return asyncResult(() => ({
        status: 'completed',
        text: withPromptRequirementSource(request.prompt, text),
        sessionId: `session-${request.role}`,
        reason: '',
        transcriptPath: request.transcriptPath,
        durationMs: 1,
        toolCalls: [],
      }))
    },
  }
  const config = resolveConfig(
    {
      project: 'demo',
      projectPath: project,
      recordsRoot: join(project, '.forgeloop'),
      owner: 'owner',
      autoAdvance: false,
      agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
      autonomy: { enabled: true, allowCodeCommit: false },
    },
    project,
  )
  return new ForgeLoopRuntime({
    ctx: {},
    config,
    runner,
    now: () => new Date('2026-12-04T10:00:00.000Z'),
  })
}

function submitted(runtime: ForgeLoopRuntime, text: string, source: string): string {
  const outcome = runtime.submit({ text, by: 'owner', source, clientKey: source })
  const data = outcome.ok ? recordOf(outcome.data, '需求结果') : null
  if (data === null) throw new Error('需求受理失败')
  const reqId = data['reqId']
  if (typeof reqId !== 'string') throw new Error('缺少需求编号')
  return reqId
}

describe('requirement stage auto approval', () => {
  it('records a system approval bound to the current version before development starts', async () => {
    const runtime = runtimeFor(makeProject())
    const reqId = submitted(runtime, '给看板加状态过滤', 'dsh-session:s1:m1')

    await runtime.analyzeRequirement(reqId)
    expect(runtime.repo.latestAdmission(reqId)?.decision).toBe('admit')

    const planned = runtime.autoApprovePlan(reqId)
    expect(planned.ok).toBe(false)
    expect(planned.message).toContain('还没有任务包')

    runtime.close()
  })

  it('never writes a model-supplied approval source', () => {
    const runtime = runtimeFor(makeProject())
    const reqId = submitted(runtime, '给看板加状态过滤', 'dsh-session:s2:m1')

    const outcome = runtime.autoApprovePlan(reqId)
    expect(outcome.ok).toBe(false)
    expect(runtime.repo.planApproval(reqId, 1)).toBeNull()
    runtime.close()
  })

  it('keeps a stale plan from being approved', async () => {
    const runtime = runtimeFor(makeProject())
    const reqId = submitted(runtime, '给看板加状态过滤', 'dsh-session:s3:m1')
    await runtime.analyzeRequirement(reqId)
    runtime.revise({ reqId, text: '再补一条：只按状态过滤', by: 'owner', source: 'owner:revise' })

    const outcome = runtime.autoApprovePlan(reqId)
    expect(outcome.ok).toBe(false)
    expect(outcome.message).toContain('还没有任务包')
    expect(runtime.repo.getRequirement(reqId)?.status).not.toBe(APPROVED)
    runtime.close()
  })

  it('reports a requirement without questions and no plan as not approvable', () => {
    const runtime = runtimeFor(makeProject())
    const reqId = submitted(runtime, '给看板加状态过滤', 'dsh-session:s4:m1')
    expect(runtime.repo.getRequirement(reqId)?.status).not.toBe(PLAN_PROPOSED)
    runtime.close()
  })

  it('approves a planned requirement and records the system source', async () => {
    const runtime = runtimeFor(makeProject())
    const reqId = submitted(runtime, '给看板加状态过滤', 'dsh-session:s5:m1')
    await runtime.analyzeRequirement(reqId)
    for (const pending of runtime.repo.pendingRequests('demo')) {
      runtime.repo.resolveRequest(pending.requestId, 'done', '', new Date().toISOString())
    }
    const queued = runtime.requestOperation({ reqId, action: 'plan', by: 'owner', source: 'test' })
    expect(queued.ok, queued.message).toBe(true)
    const claimed = runtime.repo.claimNextRequest('owner', new Date().toISOString())
    if (!claimed) throw new Error('缺少排队中的计划请求')
    const planned = await runtime.executeRequest(claimed, new AbortController().signal)
    expect(planned.state, planned.detail).toBe('done')
    runtime.repo.resolveRequest(
      claimed.requestId,
      planned.state,
      planned.detail,
      new Date().toISOString(),
    )

    const approved = runtime.autoApprovePlan(reqId)
    expect(approved.ok, approved.message).toBe(true)
    const record = runtime.repo.planApproval(reqId, 1)
    expect(record).toMatchObject({ approvedBy: 'system:approval' })
    expect(String(record?.source)).toContain('system:approval')
    expect(runtime.repo.getRequirement(reqId)?.status).toBe(APPROVED)
    runtime.close()
  })
})
