import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveConfig } from '../src/config.js'
import { BUSINESS_CONTEXT_DOC } from '../src/domain/analysis.js'
import type { AgentRunRequest, AgentRunResult } from '../src/runtime/agent-runner.js'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { ParentSessionError } from '../src/runtime/parent-session.js'
import type { SubagentRunRequest, SubagentRunResult } from '../src/runtime/subagent-executor.js'
import { structuredSpecOf, withPromptRequirementSource } from './spec-fixture.js'

const SOURCE = 'dsh-session:session-business-1:message-1'

const ANALYSIS = structuredSpecOf({
  goal: '门店订单列表支持按状态筛选',
  scenarios: ['店长打开订单列表按状态筛选'],
  acceptance_criteria: ['筛选后只显示匹配状态的订单'],
  clarifications: [],
})

const REVIEW = JSON.stringify({
  verdict: 'pass',
  summary: '分析与需求一致',
  checks: [
    { check: 'goal', status: 'pass' },
    { check: 'acceptance', status: 'pass' },
    { check: 'evidence', status: 'pass' },
    { check: 'samples', status: 'pass' },
    { check: 'quality', status: 'pass' },
    { check: 'data', status: 'pass' },
    { check: 'assumptions', status: 'pass' },
    { check: 'discovery', status: 'pass' },
  ],
})

let project = ''
const roots: string[] = []

interface FakeSubagent {
  runs: SubagentRunRequest[]
  failed: number
}

function runtimeWith(
  subagentFailure = false,
  options: {
    recoverText?: string
    script?: Array<'invalid' | 'aborted'>
    ctx?: Record<string, unknown>
  } = {},
): {
  runtime: ForgeLoopRuntime
  subagent: FakeSubagent & { recovered: string[] }
  runnerCalls: AgentRunRequest[]
} {
  project = mkdtempSync(join(tmpdir(), 'forgeloop-subagent-analysis-'))
  roots.push(project)
  mkdirSync(join(project, 'docs/product'), { recursive: true })
  writeFileSync(join(project, BUSINESS_CONTEXT_DOC), '# 业务背景\n\n门店订单管理。\n')
  const config = resolveConfig(
    {
      project: 'demo',
      projectPath: project,
      recordsRoot: join(project, '.forgeloop'),
      owner: 'owner',
      pollSeconds: 1,
      autoAdvance: true,
      agent: { provider: 'opencode-go', model: 'deepseek-v4.1-flash', timeoutSeconds: 30 },
    },
    project,
  )
  const runs: SubagentRunRequest[] = []
  let failed = 0
  const recovered: string[] = []
  const subagent = {
    async recover(input: { childSessionId: string }): Promise<SubagentRunResult | undefined> {
      recovered.push(input.childSessionId)
      if (options.recoverText === undefined) return undefined
      return {
        status: 'completed',
        text: options.recoverText,
        childSessionId: input.childSessionId,
        provider: '',
        model: '',
        reason: '',
        durationMs: 0,
        toolCalls: [],
      }
    },
    async run(request: SubagentRunRequest): Promise<SubagentRunResult> {
      runs.push(request)
      request.onStart?.(`session-fl-product-${request.phase}-${request.attempt}`)
      if (subagentFailure) {
        failed += 1
        throw new ParentSessionError('parent_unavailable', '原业务会话当前没有活 Agent')
      }
      const step = request.phase === 'analysis' ? options.script?.shift() : undefined
      if (step === 'aborted') {
        return {
          status: 'aborted',
          text: '',
          childSessionId: `session-fl-product-analysis-${request.attempt}`,
          provider: request.provider,
          model: request.model,
          reason: '后台子 Agent 因停止请求被取消；回合未正常完成',
          durationMs: 1,
          toolCalls: [],
        }
      }
      const text =
        request.phase === 'review'
          ? REVIEW
          : step === 'invalid'
            ? '{"goal":"缺少结构化规格"}'
            : withPromptRequirementSource(request.prompt, ANALYSIS)
      return {
        status: 'completed',
        text,
        childSessionId: `session-fl-product-${request.phase}-${request.attempt}`,
        provider: request.provider,
        model: request.model,
        reason: '',
        durationMs: 1,
        toolCalls: [],
      }
    },
  }
  const runnerCalls: AgentRunRequest[] = []
  const runner = {
    async run(request: AgentRunRequest): Promise<AgentRunResult> {
      runnerCalls.push(request)
      throw new Error('业务会话来源不应再使用顶层 runner')
    },
  }
  return {
    runtime: new ForgeLoopRuntime({ ctx: options.ctx ?? {}, config, runner, subagent }),
    subagent: {
      runs,
      recovered,
      get failed() {
        return failed
      },
    },
    runnerCalls,
  }
}

function submit(runtime: ForgeLoopRuntime, source = SOURCE): string {
  const submitted = runtime.submit({
    text: '门店订单列表支持按状态筛选',
    by: 'owner',
    source,
  })
  expect(submitted.ok, submitted.message).toBe(true)
  return (submitted.data as { reqId: string }).reqId
}

async function drain(runtime: ForgeLoopRuntime, reqId: string) {
  const claimed = runtime.repo.claimNextRequest('test-owner', new Date().toISOString())
  expect(claimed, '应当有一条排队请求').not.toBeNull()
  expect(claimed?.reqId).toBe(reqId)
  const outcome = await runtime.executeRequest(claimed!, new AbortController().signal)
  runtime.repo.resolveRequest(
    claimed!.requestId,
    outcome.state,
    outcome.detail,
    new Date().toISOString(),
  )
  return outcome
}

beforeEach(() => {
  roots.length = 0
})

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('business-session analysis uses native subagents', () => {
  it('runs analysis and independent review as caller-delivery children and records both child ids', async () => {
    const { runtime, subagent, runnerCalls } = runtimeWith()
    const reqId = submit(runtime)
    const outcome = await drain(runtime, reqId)

    expect(outcome.state).toBe('done')
    expect(runnerCalls).toHaveLength(0)
    expect(subagent.runs.map((run) => run.phase)).toEqual(['analysis', 'review'])
    expect(subagent.runs[0]).toMatchObject({
      parentSessionId: 'session-business-1',
      reqId,
      requirementVersion: 1,
      attempt: 1,
      phase: 'analysis',
      provider: 'opencode-go',
      model: 'deepseek-v4.1-flash',
    })
    expect(subagent.runs[1]).toMatchObject({
      parentSessionId: 'session-business-1',
      reqId,
      phase: 'review',
    })
    const attempts = runtime.repo.analysisAttempts(reqId, 1)
    expect(attempts).toHaveLength(1)
    expect(attempts[0]?.childSessionId).toBe('session-fl-product-analysis-1')
    const reviews = runtime.repo.reviews(reqId)
    expect(reviews).toHaveLength(1)
    expect(reviews[0]?.childSessionId).toBe('session-fl-product-review-1')
    expect(runtime.repo.listRequirements('demo')).toHaveLength(1)
  })

  it('keeps the request and the concrete reason when the parent session is unavailable', async () => {
    const { runtime, subagent, runnerCalls } = runtimeWith(true)
    const reqId = submit(runtime)
    const outcome = await drain(runtime, reqId)

    expect(outcome.state).toBe('failed')
    expect(subagent.failed).toBe(1)
    expect(runnerCalls).toHaveLength(0)
    const requirement = runtime.repo.getRequirement(reqId)
    expect(requirement?.status).toBe('analysis_failed')
    expect(requirement?.blockedReason ?? '').toContain('原业务会话当前没有活 Agent')
    expect(runtime.repo.analysisAttempts(reqId, 1)).toHaveLength(1)
    expect(runtime.repo.analysisAttempts(reqId, 1)[0]?.failureKind).toBe('transient')
  })
})

describe('host restart recovery', () => {
  it('reuses a completed child result instead of calling the model again', async () => {
    const recoveredPrompt = '### 版本 1（owner）\n门店订单列表支持按状态筛选\n\n'
    const { runtime, subagent, runnerCalls } = runtimeWith(false, {
      recoverText: withPromptRequirementSource(recoveredPrompt, ANALYSIS),
    })
    const reqId = submit(runtime)
    runtime.repo.subagentRuns.start({
      runId: 'session-fl-product-recovered',
      reqId,
      requirementVersion: 1,
      phase: 'analysis',
      attempt: 1,
      parentSessionId: 'session-business-1',
      provider: 'opencode-go',
      model: 'deepseek-v4.1-flash',
      startedAt: new Date().toISOString(),
    })
    const outcome = await drain(runtime, reqId)
    expect(outcome.state).toBe('done')
    expect(subagent.recovered).toEqual(['session-fl-product-recovered'])
    expect(subagent.runs.filter((run) => run.phase === 'analysis')).toHaveLength(0)
    expect(runnerCalls).toHaveLength(0)
    const attempts = runtime.repo.analysisAttempts(reqId, 1)
    expect(attempts).toHaveLength(1)
    expect(attempts[0]?.childSessionId).toBe('session-fl-product-recovered')
    expect(runtime.repo.subagentRuns.list(reqId)[0]?.status).toBe('recovered')
  })

  it('marks an unrecoverable child interrupted and records the retry attempt', async () => {
    const { runtime, subagent } = runtimeWith(false, {})
    const reqId = submit(runtime)
    runtime.repo.subagentRuns.start({
      runId: 'session-fl-product-crashed',
      reqId,
      requirementVersion: 1,
      phase: 'analysis',
      attempt: 1,
      parentSessionId: 'session-business-1',
      provider: 'opencode-go',
      model: 'deepseek-v4.1-flash',
      startedAt: new Date().toISOString(),
    })
    const outcome = await drain(runtime, reqId)
    expect(outcome.state).toBe('done')
    expect(subagent.recovered).toEqual(['session-fl-product-crashed'])
    expect(subagent.runs.length).toBeGreaterThan(0)
    const runs = runtime.repo.subagentRuns.list(reqId)
    expect(runs[0]?.status).toBe('interrupted')
    const attempts = runtime.repo.analysisAttempts(reqId, 1)
    expect(attempts[0]?.outcome).toBe('failed')
    expect(attempts[0]?.failureKind).toBe('transient')
  })

  it('requeues a claimed analysis request after a host restart', async () => {
    const { runtime } = runtimeWith()
    const reqId = submit(runtime)
    const claimed = runtime.repo.claimNextRequest('dead-host', new Date().toISOString())
    expect(claimed?.action).toBe('analyze')
    runtime.recoverInterrupted(new Date().toISOString())
    const requirement = runtime.repo.getRequirement(reqId)
    expect(requirement?.status).toBe('analysis_failed')
    expect(requirement?.blockedReason ?? '').toContain('待核对')
  })
})

describe('directed correction and cancel through the native subagent path', () => {
  it('corrects a structural failure once and then settles', async () => {
    const { runtime, subagent } = runtimeWith(false, { script: ['invalid'] })
    const reqId = submit(runtime)
    const outcome = await drain(runtime, reqId)
    expect(outcome.state).toBe('done')
    const analysisRuns = subagent.runs.filter((run) => run.phase === 'analysis')
    expect(analysisRuns).toHaveLength(2)
    expect(analysisRuns[1]?.prompt).toContain('上一次输出')
    const attempts = runtime.repo.analysisAttempts(reqId, 1)
    expect(attempts).toHaveLength(2)
    expect(attempts[0]?.outcome).toBe('failed')
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('specified')
  })

  it('records a cancelled child as a transient analysis failure', async () => {
    const { runtime } = runtimeWith(false, { script: ['aborted'] })
    const reqId = submit(runtime)
    const outcome = await drain(runtime, reqId)
    expect(outcome.state).toBe('failed')
    const requirement = runtime.repo.getRequirement(reqId)
    expect(requirement?.status).toBe('analysis_failed')
    expect(requirement?.blockedReason ?? '').toContain('取消')
  })
})

describe('review recovery after host restart', () => {
  it('reuses a completed review child without calling the model again', async () => {
    const { runtime, subagent } = runtimeWith(false, { recoverText: REVIEW })
    const reqId = submit(runtime)
    runtime.repo.subagentRuns.start({
      runId: 'session-fl-product-review-recovered',
      reqId,
      requirementVersion: 1,
      phase: 'review',
      attempt: 1,
      parentSessionId: 'session-business-1',
      provider: 'opencode-go',
      model: 'deepseek-v4.1-flash',
      startedAt: new Date().toISOString(),
    })
    const outcome = await drain(runtime, reqId)
    expect(outcome.state).toBe('done')
    expect(subagent.runs.filter((run) => run.phase === 'review')).toHaveLength(0)
    const reviews = runtime.repo.reviews(reqId)
    expect(reviews).toHaveLength(1)
    expect(reviews[0]?.reviewVersion).toBe(1)
    expect(reviews[0]?.childSessionId).toBe('session-fl-product-review-recovered')
    expect(
      runtime.repo.subagentRuns.list(reqId).find((run) => run.phase === 'review')?.status,
    ).toBe('recovered')
  })

  it('falls back to a new review call when the child cannot be recovered', async () => {
    const { runtime, subagent } = runtimeWith()
    const reqId = submit(runtime)
    runtime.repo.subagentRuns.start({
      runId: 'session-fl-product-review-crashed',
      reqId,
      requirementVersion: 1,
      phase: 'review',
      attempt: 1,
      parentSessionId: 'session-business-1',
      provider: 'opencode-go',
      model: 'deepseek-v4.1-flash',
      startedAt: new Date().toISOString(),
    })
    const outcome = await drain(runtime, reqId)
    expect(outcome.state).toBe('done')
    expect(subagent.runs.filter((run) => run.phase === 'review')).toHaveLength(1)
    const reviews = runtime.repo.reviews(reqId)
    expect(reviews).toHaveLength(1)
    expect(reviews[0]?.reviewVersion).toBe(2)
    expect(
      runtime.repo.subagentRuns.list(reqId).find((run) => run.phase === 'review')?.status,
    ).toBe('interrupted')
  })
})

describe('review recovery edge cases', () => {
  it('marks the run recovered when the review record already exists', async () => {
    const { runtime, subagent } = runtimeWith(false, { recoverText: REVIEW })
    const reqId = submit(runtime)
    runtime.repo.subagentRuns.start({
      runId: 'session-fl-product-review-existing',
      reqId,
      requirementVersion: 1,
      phase: 'review',
      attempt: 1,
      parentSessionId: 'session-business-1',
      provider: 'opencode-go',
      model: 'deepseek-v4.1-flash',
      startedAt: new Date().toISOString(),
    })
    runtime.repo.recordReview({
      reqId,
      reviewVersion: 1,
      analysisVersion: 1,
      reviewer: 'agent:auto',
      verdict: 'pass',
      summary: '已有记录',
      checks: [],
      promptVersion: 'review-v1',
      createdAt: new Date().toISOString(),
    })
    await drain(runtime, reqId)
    expect(subagent.runs.filter((run) => run.phase === 'review')).toHaveLength(0)
    expect(
      runtime.repo.subagentRuns.list(reqId).find((run) => run.phase === 'review')?.status,
    ).toBe('recovered')
  })

  it('falls back when the recovered review text is not parseable', async () => {
    const { runtime, subagent } = runtimeWith(false, { recoverText: 'not json' })
    const reqId = submit(runtime)
    runtime.repo.subagentRuns.start({
      runId: 'session-fl-product-review-broken',
      reqId,
      requirementVersion: 1,
      phase: 'review',
      attempt: 1,
      parentSessionId: 'session-business-1',
      provider: 'opencode-go',
      model: 'deepseek-v4.1-flash',
      startedAt: new Date().toISOString(),
    })
    await drain(runtime, reqId)
    expect(subagent.runs.filter((run) => run.phase === 'review')).toHaveLength(1)
    expect(runtime.repo.reviews(reqId)).toHaveLength(1)
  })
})

describe('startup reconciliation for inline analyses', () => {
  it('recovers an inline analysis left running by a host crash', async () => {
    const { runtime, subagent } = runtimeWith()
    const reqId = submit(runtime)
    runtime.repo.subagentRuns.start({
      runId: 'session-fl-product-inline-crashed',
      reqId,
      requirementVersion: 1,
      phase: 'analysis',
      attempt: 1,
      parentSessionId: 'session-business-1',
      provider: 'opencode-go',
      model: 'deepseek-v4.1-flash',
      startedAt: new Date().toISOString(),
    })
    const recovered = await runtime.recoverInterruptedSubagentAnalyses()
    expect(recovered).toEqual([`${reqId}:done`])
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('specified')
    expect(subagent.runs.filter((run) => run.phase === 'analysis')).toHaveLength(1)
    const runs = runtime.repo.subagentRuns.list(reqId)
    expect(runs[0]?.status).toBe('interrupted')
    const attempts = runtime.repo.analysisAttempts(reqId, 1)
    expect(attempts.length).toBeGreaterThanOrEqual(2)
    expect(attempts[0]?.outcome).toBe('failed')
    expect(runtime.repo.latestAnalysis(reqId)?.requirementVersion).toBe(1)
  })
})

describe('startup reconciliation publishes the result to the business session', () => {
  it('invokes the registered publisher after recovery', async () => {
    const published: Array<{ reqId: string; state: string }> = []
    const { runtime } = runtimeWith()
    runtime.recoveredAnalysisPublisher = async (requirement, outcome) => {
      published.push({ reqId: requirement.reqId, state: outcome.state })
    }
    const reqId = submit(runtime)
    runtime.repo.subagentRuns.start({
      runId: 'session-fl-product-inline-recover',
      reqId,
      requirementVersion: 1,
      phase: 'analysis',
      attempt: 1,
      parentSessionId: 'session-business-1',
      provider: 'opencode-go',
      model: 'deepseek-v4.1-flash',
      startedAt: new Date().toISOString(),
    })
    await runtime.recoverInterruptedSubagentAnalyses()
    expect(published).toEqual([{ reqId, state: 'done' }])
  })
})

describe('startup reconciliation for reviews', () => {
  function seedReviewRun(runtime: ForgeLoopRuntime, reqId: string, runId: string): void {
    runtime.repo.subagentRuns.start({
      runId,
      reqId,
      requirementVersion: 1,
      phase: 'review',
      attempt: 2,
      parentSessionId: 'session-business-1',
      provider: 'opencode-go',
      model: 'deepseek-v4.1-flash',
      startedAt: new Date().toISOString(),
    })
  }

  it('recovers an interrupted review from its child session', async () => {
    const { runtime, subagent } = runtimeWith(false, { recoverText: REVIEW })
    const reqId = submit(runtime)
    await drain(runtime, reqId)
    expect(runtime.repo.reviews(reqId)).toHaveLength(1)
    seedReviewRun(runtime, reqId, 'session-fl-product-review-startup')
    const recovered = await runtime.recoverInterruptedSubagentAnalyses()
    expect(recovered).toEqual([`${reqId}:review:done`])
    expect(runtime.repo.reviews(reqId)).toHaveLength(2)
    expect(subagent.runs.filter((run) => run.phase === 'review')).toHaveLength(1)
    expect(runtime.repo.subagentRuns.list(reqId).find((run) => run.attempt === 2)?.status).toBe(
      'recovered',
    )
  })

  it('retries the review when the child cannot be recovered', async () => {
    const { runtime, subagent } = runtimeWith()
    const reqId = submit(runtime)
    await drain(runtime, reqId)
    seedReviewRun(runtime, reqId, 'session-fl-product-review-startup-broken')
    const recovered = await runtime.recoverInterruptedSubagentAnalyses()
    expect(recovered).toEqual([`${reqId}:review:done`])
    expect(runtime.repo.reviews(reqId)).toHaveLength(2)
    expect(subagent.runs.filter((run) => run.phase === 'review')).toHaveLength(2)
  })
})
