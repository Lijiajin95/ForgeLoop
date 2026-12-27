import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { zstdCompressSync } from 'node:zlib'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveConfig } from '../src/config.js'
import { BUSINESS_CONTEXT_DOC } from '../src/domain/analysis.js'
import type { AgentRunRequest, AgentRunResult } from '../src/runtime/agent-runner.js'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { ParentSessionError } from '../src/runtime/parent-session.js'
import { structuredSpecOf, withPromptRequirementSource } from './spec-fixture.js'
import { asyncResult, requireValue, stringFieldOf } from './support/runtime.js'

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
const runtimes: ForgeLoopRuntime[] = []

interface FakeRunner {
  runs: AgentRunRequest[]
}

function runtimeWith(
  runnerFailure = '',
  options: { failReviewAttempt?: number } = {},
): {
  runtime: ForgeLoopRuntime
  runner: FakeRunner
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
  const runs: AgentRunRequest[] = []
  const runner = {
    run(request: AgentRunRequest): Promise<AgentRunResult> {
      return asyncResult(() => {
        runs.push(request)
        if (request.signal?.aborted === true) {
          return {
            status: 'aborted',
            text: '',
            sessionId: 'session-fl-product-aborted',
            reason: '已取消',
            transcriptPath: request.transcriptPath,
            durationMs: 0,
            toolCalls: [],
          }
        }
        if (runnerFailure) {
          throw new ParentSessionError('parent_unavailable', runnerFailure)
        }
        const phase = request.phase ?? ''
        if (phase === 'review' && request.attempt === options.failReviewAttempt) {
          return {
            status: 'error',
            text: '',
            sessionId: `session-fl-product-review-${request.attempt}`,
            reason: '旧评审子会话未收口',
            transcriptPath: request.transcriptPath,
            durationMs: 1,
            toolCalls: [],
          }
        }
        return {
          status: 'completed',
          text: phase === 'review' ? REVIEW : withPromptRequirementSource(request.prompt, ANALYSIS),
          sessionId: `session-fl-product-${phase}-${request.attempt ?? 1}`,
          reason: '',
          transcriptPath: request.transcriptPath,
          durationMs: 1,
          toolCalls: [],
        }
      })
    },
  }
  const runtime = new ForgeLoopRuntime({ ctx: {}, config, runner })
  runtimes.push(runtime)
  return { runtime, runner: { runs } }
}

function submit(runtime: ForgeLoopRuntime, source = SOURCE): string {
  const submitted = runtime.submit({
    text: '门店订单列表支持按状态筛选',
    by: 'owner',
    source,
  })
  expect(submitted.ok, submitted.message).toBe(true)
  return stringFieldOf(submitted.data, 'reqId')
}

async function drain(runtime: ForgeLoopRuntime, reqId: string) {
  const claimed = runtime.repo.claimNextRequest('test-owner', new Date().toISOString())
  expect(claimed, '应当有一条排队请求').not.toBeNull()
  expect(claimed?.reqId).toBe(reqId)
  const outcome = await runtime.executeRequest(requireValue(claimed), new AbortController().signal)
  runtime.repo.resolveRequest(
    requireValue(claimed).requestId,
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
  for (const active of runtimes.splice(0)) active.close()
  for (const root of roots.splice(0))
    rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('business-session analysis delegates to the native runner', () => {
  it('passes the originating session, work key and attempt to analysis and review', async () => {
    const { runtime, runner } = runtimeWith()
    const reqId = submit(runtime)
    const outcome = await drain(runtime, reqId)

    expect(outcome.state).toBe('done')
    expect(runner.runs).toHaveLength(2)
    expect(runner.runs[0]).toMatchObject({
      role: 'product',
      source: SOURCE,
      workKey: `analysis:${reqId}:v1`,
      attempt: 1,
      phase: 'analysis',
    })
    expect(runner.runs[1]).toMatchObject({
      role: 'product',
      source: SOURCE,
      phase: 'review',
      tools: 'none',
    })
    expect(runner.runs[1]?.workKey).toContain(`review:auto:${reqId}:v1`)
    const attempts = runtime.repo.analysisAttempts(reqId, 1)
    expect(attempts).toHaveLength(1)
    expect(attempts[0]?.childSessionId).toBe('session-fl-product-analysis-1')
    const reviews = runtime.repo.reviews(reqId)
    expect(reviews).toHaveLength(1)
    expect(reviews[0]?.childSessionId).toBe('session-fl-product-review-1')
    expect(runtime.repo.listRequirements('demo')).toHaveLength(1)
  })

  it('keeps the request and the concrete reason when the parent session is unavailable', async () => {
    const { runtime, runner } = runtimeWith('原业务会话当前没有活 Agent')
    const reqId = submit(runtime)
    const outcome = await drain(runtime, reqId)

    expect(outcome.state).toBe('failed')
    expect(runner.runs).toHaveLength(1)
    const requirement = runtime.repo.getRequirement(reqId)
    expect(requirement?.status).toBe('analysis_failed')
    expect(requirement?.blockedReason ?? '').toContain('原业务会话当前没有活 Agent')
    expect(runtime.repo.analysisAttempts(reqId, 1)).toHaveLength(1)
    expect(runtime.repo.analysisAttempts(reqId, 1)[0]?.failureKind).toBe('transient')
  })
})

describe('native lineage requests', () => {
  it('passes requirement version and phase to analysis and review', async () => {
    const { runtime, runner } = runtimeWith()
    const reqId = submit(runtime)
    await drain(runtime, reqId)
    expect(runner.runs).toHaveLength(2)
    expect(runner.runs[0]).toMatchObject({ requirementVersion: 1, phase: 'analysis' })
    expect(runner.runs[1]).toMatchObject({ requirementVersion: 1, phase: 'review' })
  })
})

describe('startup reconciliation over native lineage', () => {
  it('reconciles a pending analysis link instead of leaving it running', async () => {
    const { runtime, runner } = runtimeWith()
    const reqId = submit(runtime)
    runtime.repo.lineage.recordSessionLink({
      childSessionId: 'session-fl-product-pending-1',
      parentSessionId: 'session-business-1',
      project: 'demo',
      role: 'product',
      reqId,
      requirementVersion: 1,
      attempt: 1,
      phase: 'analysis',
      state: 'pending_reconcile',
      now: new Date().toISOString(),
    })
    const recovered = await runtime.recoverInterruptedSubagentAnalyses()
    expect(recovered).toEqual([`${reqId}:done`])
    expect(runner.runs[0]).toMatchObject({ phase: 'analysis', requirementVersion: 1 })
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('specified')
  })

  it('reconciles a pending review link after the analysis exists', async () => {
    const { runtime, runner } = runtimeWith()
    const reqId = submit(runtime)
    await drain(runtime, reqId)
    const runsAfterDrain = runner.runs.length
    runtime.repo.lineage.recordSessionLink({
      childSessionId: 'session-fl-product-pending-review',
      parentSessionId: 'session-business-1',
      project: 'demo',
      role: 'product',
      reqId,
      requirementVersion: 1,
      attempt: 2,
      phase: 'review',
      state: 'pending_reconcile',
      now: new Date().toISOString(),
    })
    const recovered = await runtime.recoverInterruptedSubagentAnalyses()
    expect(recovered).toEqual([`${reqId}:review:done`])
    expect(runner.runs.length).toBe(runsAfterDrain + 1)
    expect(runner.runs[runsAfterDrain]).toMatchObject({ phase: 'review', attempt: 2 })
    const reviews = runtime.repo.reviews(reqId)
    expect(reviews).toHaveLength(2)
    expect(reviews.map((review) => review.reviewVersion).sort()).toEqual([1, 2])
  })
})

describe('parent availability and cancellation at the analysis seam', () => {
  it('keeps the requirement with a concrete reason when the parent session is gone', async () => {
    const { runtime, runner } = runtimeWith('父会话 session-business-1 不存在')
    const reqId = submit(runtime)
    const outcome = await drain(runtime, reqId)
    expect(outcome.state).toBe('failed')
    expect(runner.runs).toHaveLength(1)
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('analysis_failed')
    expect(runtime.repo.getRequirement(reqId)?.blockedReason).toContain('父会话')
    const attempts = runtime.repo.analysisAttempts(reqId, 1)
    expect(attempts).toHaveLength(1)
    expect(attempts[0]?.failureKind).not.toBe('')
  })

  it('fails an already aborted analysis without dispatching twice', async () => {
    const { runtime, runner } = runtimeWith()
    const reqId = submit(runtime)
    const claimed = runtime.repo.claimNextRequest('test-owner', new Date().toISOString())
    expect(claimed).not.toBeNull()
    const controller = new AbortController()
    controller.abort()
    const outcome = await runtime.executeRequest(requireValue(claimed), controller.signal)
    expect(outcome.state).toBe('failed')
    expect(runner.runs).toHaveLength(1)
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('analysis_failed')
  })
})

it('retries the review as a new attempt when the interrupted child cannot be reconciled', async () => {
  const { runtime, runner } = runtimeWith('', { failReviewAttempt: 2 })
  const reqId = submit(runtime)
  await drain(runtime, reqId)
  runtime.repo.lineage.recordSessionLink({
    childSessionId: 'session-fl-product-review-pending',
    parentSessionId: 'session-business-1',
    project: 'demo',
    role: 'product',
    reqId,
    requirementVersion: 1,
    attempt: 2,
    phase: 'review',
    state: 'dispatching',
    now: new Date().toISOString(),
  })
  const recovered = await runtime.recoverInterruptedSubagentAnalyses()
  expect(recovered).toEqual([`${reqId}:review:done`])
  const reviews = runtime.repo.reviews(reqId)
  expect(reviews.map((review) => review.reviewVersion).sort()).toEqual([1, 3])
  expect(runner.runs.filter((run) => run.phase === 'review').map((run) => run.attempt)).toEqual([
    1, 2, 3,
  ])
})

it.each([
  { attempt: 1, expected: [1] },
  { attempt: 2, expected: [1, 2] },
])(
  'reconciles attempt $attempt from a persisted child log without duplicating the review',
  async ({ attempt, expected }) => {
    const { runtime, runner } = runtimeWith('', { failReviewAttempt: 2 })
    const reqId = submit(runtime)
    await drain(runtime, reqId)
    runtime.repo.lineage.recordSessionLink({
      childSessionId: 'session-fl-product-review-cold',
      parentSessionId: 'session-business-1',
      project: 'demo',
      role: 'product',
      reqId,
      requirementVersion: 1,
      attempt,
      phase: 'review',
      state: 'dispatching',
      now: new Date().toISOString(),
    })
    const home = mkdtempSync(join(tmpdir(), 'forgeloop-review-cold-'))
    const dir = join(home, 'sessions', '--cold--', 'session-fl-product-review-cold')
    mkdirSync(dir, { recursive: true })
    const lines = [
      {
        type: 'assistant/message',
        data: { message: { content: [{ type: 'text', text: REVIEW }] } },
      },
      { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    ]
    writeFileSync(
      join(dir, 'session.v4.jsonl.zstd'),
      zstdCompressSync(Buffer.from(lines.map((line) => JSON.stringify(line)).join('\n'))),
    )
    const previous = process.env['DSH_HOME']
    process.env['DSH_HOME'] = home
    try {
      const recovered = await runtime.recoverInterruptedSubagentAnalyses()
      expect(recovered).toEqual([`${reqId}:review:done`])
      const reviews = runtime.repo.reviews(reqId)
      expect(reviews.map((review) => review.reviewVersion).sort()).toEqual(expected)
      expect(runner.runs.filter((run) => run.phase === 'review').map((run) => run.attempt)).toEqual(
        [1],
      )
    } finally {
      if (previous === undefined) delete process.env['DSH_HOME']
      else process.env['DSH_HOME'] = previous
    }
  },
)

it('processes each requirement once per process during startup recovery', async () => {
  const { runtime, runner } = runtimeWith()
  const reqId = submit(runtime)
  runtime.repo.lineage.recordSessionLink({
    childSessionId: 'session-fl-product-once',
    parentSessionId: 'session-business-1',
    project: 'demo',
    role: 'product',
    reqId,
    requirementVersion: 1,
    attempt: 1,
    phase: 'analysis',
    state: 'pending_reconcile',
    now: new Date().toISOString(),
  })
  expect(await runtime.recoverInterruptedSubagentAnalyses()).toEqual([`${reqId}:done`])
  expect(await runtime.recoverInterruptedSubagentAnalyses()).toEqual([])
  expect(runner.runs.filter((run) => run.phase === 'analysis')).toHaveLength(1)
})

it('requeues automatic advance once after a restart-blocked requirement recovered', async () => {
  const { runtime } = runtimeWith()
  const reqId = submit(runtime)
  await drain(runtime, reqId)
  runtime.repo.setStatus(
    reqId,
    'blocked',
    '上一次执行被宿主中断（2026-12-03T00:00:00Z）：可重新执行',
  )
  expect(runtime.requeueBlockedRecoveredAdvances()).toEqual([reqId])
  expect(runtime.repo.getRequirement(reqId)?.status).toBe('specified')
  expect(runtime.requeueBlockedRecoveredAdvances()).toEqual([])
  const claimed = runtime.repo.claimNextRequest('tester', new Date().toISOString())
  expect(claimed?.action).toBe('advance')
})

it('requeues advance through the recovery publisher when the requirement was blocked', async () => {
  const { runtime } = runtimeWith()
  const reqId = submit(runtime)
  await drain(runtime, reqId)
  runtime.repo.setStatus(
    reqId,
    'blocked',
    '上一次执行被宿主中断（2026-12-03T00:00:00Z）：可重新执行',
  )
  runtime.repo.lineage.recordSessionLink({
    childSessionId: 'session-fl-product-advance',
    parentSessionId: 'session-business-1',
    project: 'demo',
    role: 'product',
    reqId,
    requirementVersion: 1,
    attempt: 1,
    phase: 'analysis',
    state: 'pending_reconcile',
    now: new Date().toISOString(),
  })
  expect(await runtime.recoverInterruptedSubagentAnalyses()).toEqual([`${reqId}:advance:requeued`])
  expect(runtime.repo.getRequirement(reqId)?.status).toBe('specified')
  expect(runtime.repo.claimNextRequest('tester', new Date().toISOString())?.action).toBe('advance')
})
