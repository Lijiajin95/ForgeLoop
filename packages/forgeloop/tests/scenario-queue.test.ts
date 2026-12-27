import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveConfig, type ForgeLoopConfig } from '../src/config.js'
import { REVIEW_CHECKS } from '../src/domain/review.js'
import type { AgentRunRequest, AgentRunResult } from '../src/runtime/agent-runner.js'
import { Coordinator } from '../src/runtime/coordinator.js'
import { ExecutionPlan } from '../src/runtime/execution-plan.js'
import { ForgeLoopRuntime, type AgentLike } from '../src/runtime/service.js'
import { structuredSpecOf, withPromptRequirementSource } from './spec-fixture.js'
import { asyncResult, requireValue, stringFieldOf } from './support/runtime.js'

const NOW = '2026-12-20T10:00:00.000Z'
const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})
function tempRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}
function runtimeOf(
  root: string,
  options: { runner?: AgentLike; overrides?: Record<string, unknown>; now?: () => Date } = {},
): ForgeLoopRuntime {
  const config = resolveConfig(
    {
      project: 'demo',
      projectPath: root,
      recordsRoot: join(root, '.forgeloop'),
      autoAdvance: false,
      autoReview: false,
      agent: { provider: 'fake', model: 'fake-model', timeoutSeconds: 30 },
      ...options.overrides,
    },
    root,
  )
  return new ForgeLoopRuntime({
    ctx: {},
    config,
    now: options.now ?? (() => new Date(NOW)),
    ...(options.runner === undefined ? {} : { runner: options.runner }),
  })
}
function submit(runtime: ForgeLoopRuntime, source = 'dsh-session:s1:m1', analyze = false): string {
  const outcome = runtime.submit({ text: '实现一个改动', by: 'owner', source, analyze })
  expect(outcome.ok, outcome.message).toBe(true)
  return stringFieldOf(outcome.data, 'reqId')
}
function recordAnalysis(runtime: ForgeLoopRuntime, reqId: string): void {
  runtime.repo.recordAnalysis({
    reqId,
    analysisVersion: 1,
    requirementVersion: 1,
    goal: '实现一个改动',
    scenarios: ['场景'],
    acceptanceCriteria: ['验收'],
    clarifications: [],
    createdAt: NOW,
  })
}
function runnerOf(reply: (request: AgentRunRequest) => string, prompts?: string[]): AgentLike {
  return {
    run(request) {
      prompts?.push(request.prompt)
      return asyncResult((): AgentRunResult => ({
        status: 'completed',
        text: withPromptRequirementSource(request.prompt, reply(request)),
        sessionId: 'session-test',
        reason: '',
        transcriptPath: request.transcriptPath,
        durationMs: 1,
        toolCalls: [],
      }))
    },
  }
}

describe('analysis queue boundaries', () => {
  it('does not schedule analysis when autonomy is disabled', () => {
    const runtime = runtimeOf(tempRoot('forgeloop-queue-'), {
      overrides: { autonomy: { enabled: false } },
    })
    try {
      const reqId = submit(runtime, 'dsh-session:s1:m1', true)
      expect(runtime.repo.requestsFor(reqId)).toEqual([])
      expect(runtime.requirementQueue.pending()).toEqual([])
      expect(runtime.repo.getRequirement(reqId)?.status).toBe('analysis_pending')
    } finally {
      runtime.close()
    }
  })
  it('requires a current-version analysis before enqueue and allows retry after revision', () => {
    const runtime = runtimeOf(tempRoot('forgeloop-queue-'))
    try {
      const reqId = submit(runtime)
      recordAnalysis(runtime, reqId)
      expect(
        runtime.revise({ reqId, text: '修订后的需求', by: 'owner', source: 'dsh-session:s1:m2' })
          .ok,
      ).toBe(true)
      expect(runtime.analysisQueue.enqueue(reqId)).toMatchObject({
        ok: false,
        code: 'analysis_missing',
      })
      expect(runtime.repo.requestsFor(reqId)).toEqual([])
      expect(runtime.requirementQueue.pending()).toEqual([])
      const retried = runtime.analysisQueue.retry({
        reqId,
        by: 'owner',
        source: 'dsh-session:s1:m2',
      })
      expect(retried.ok, retried.message).toBe(true)
      expect(runtime.repo.requestsFor(reqId)).toMatchObject([
        { action: 'analyze', state: 'pending', source: 'dsh-session:s1:m2:analysis-retry' },
      ])
    } finally {
      runtime.close()
    }
  })
  it('removes a stopped requirement from the queue when its document is revised', () => {
    const runtime = runtimeOf(tempRoot('forgeloop-queue-'))
    try {
      runtime.coordinatorOwner = false
      const reqId = submit(runtime, 'dsh-session:s1:m1', true)
      expect(runtime.stop({ reqId, by: 'owner', reason: '暂停' }).ok).toBe(true)
      const requirement = requireValue(runtime.repo.getRequirement(reqId))
      expect(
        runtime.analysisQueue.revised(requirement, { source: 'dsh-session:s1:m2', analyze: true }),
      ).toBe('')
      expect(runtime.requirementQueue.pending()).toEqual([])
      expect(runtime.repo.requestsFor(reqId)).toEqual([])
    } finally {
      runtime.close()
    }
  })
})

describe('coordinator boundary paths', () => {
  it('ignores kick before start and after stop without claiming queued work', async () => {
    const root = tempRoot('forgeloop-coordinator-')
    let clock = Date.parse(NOW)
    const runtime = runtimeOf(root, { now: () => new Date(clock) })
    const coordinator = new Coordinator({ runtime, pollSeconds: 3600, now: () => clock })
    try {
      const reqId = submit(runtime)
      expect(
        runtime.requestOperation({ reqId, action: 'analyze', by: 'owner', source: 'test' }).ok,
      ).toBe(true)
      await expect(coordinator.kick()).resolves.toBeUndefined()
      expect(runtime.repo.pendingRequests('demo')).toHaveLength(1)
      coordinator.start()
      clock += 1000
      await coordinator.stop()
      const tickAt = coordinator.snapshot().lastTickAt
      clock += 1000
      await coordinator.kick()
      expect(coordinator.snapshot().lastTickAt).toBe(tickAt)
      expect(runtime.repo.pendingRequests('demo')).toHaveLength(1)
    } finally {
      await coordinator.stop()
      runtime.close()
    }
  })
  it('uses the default stall threshold when maxTurnSeconds is absent from config', async () => {
    const root = tempRoot('forgeloop-coordinator-')
    const clock = Date.parse(NOW)
    const base = resolveConfig(
      {
        project: 'demo',
        projectPath: root,
        recordsRoot: join(root, '.forgeloop'),
        pollSeconds: 3600,
        agent: { provider: 'fake', model: 'fake-model', timeoutSeconds: 30 },
      },
      root,
    )
    const { maxTurnSeconds: _maxTurnSeconds, ...agent } = base.agent
    const config: ForgeLoopConfig = { ...base, agent }
    const runtime = new ForgeLoopRuntime({ ctx: {}, config, now: () => new Date(clock) })
    const coordinator = new Coordinator({ runtime, pollSeconds: 3600, now: () => clock })
    try {
      coordinator.start()
      runtime.repo.startAction({
        actionId: 'legacy-stale',
        taskId: 'req-legacy',
        node: 'advance',
        role: 'coordinator',
        now: new Date(clock - 3_700_000).toISOString(),
        pid: null,
      })
      await expect(coordinator.runWatchdog(new Date(clock).toISOString())).resolves.toBe(1)
      const action = runtime.repo.action('legacy-stale')
      expect(action?.state).toBe('interrupted')
      expect(action?.detail).toContain('停滞阈值 60 分钟（来源：默认阈值，未配置每回合上限）')
    } finally {
      await coordinator.stop()
      runtime.close()
    }
  })
})

describe('execution plan boundaries', () => {
  it('recovers dispatching and pending-reconcile review links while ignoring other phases', async () => {
    const runtime = runtimeOf(tempRoot('forgeloop-plan-'))
    const review = JSON.stringify({
      verdict: 'pass',
      summary: '评审通过',
      checks: REVIEW_CHECKS.map((check) => ({ check, status: 'pass', detail: '' })),
    })
    const plan = new ExecutionPlan({
      config: runtime.config,
      repo: runtime.repo,
      now: () => NOW,
      charge: () => undefined,
      runner: { run: runnerOf(() => review).run },
      existingPackages: () => [],
      admitRequirement: () => ({ ok: false, message: 'unused' }),
      reviewPlan: () => asyncResult(() => ({ state: 'failed', detail: 'unused' })),
    })
    try {
      const states: ReadonlyArray<'dispatching' | 'pending_reconcile'> = [
        'dispatching',
        'pending_reconcile',
      ]
      for (const state of states) {
        const reqId = submit(runtime)
        recordAnalysis(runtime, reqId)
        runtime.repo.lineage.recordSessionLink({
          childSessionId: `child-review-${state}`,
          parentSessionId: 'p',
          project: 'demo',
          role: 'product',
          reqId,
          attempt: 2,
          phase: 'review',
          state,
          now: NOW,
        })
        runtime.repo.lineage.recordSessionLink({
          childSessionId: `child-other-${state}`,
          parentSessionId: 'p',
          project: 'demo',
          role: 'product',
          reqId,
          attempt: 3,
          phase: 'advance',
          state: 'running',
          now: '2026-12-20T10:01:00.000Z',
        })
        expect(await plan.recoverInterruptedReview(reqId, new AbortController().signal)).toBe(true)
        expect(runtime.repo.reviews(reqId).map((item) => item.reviewVersion)).toEqual([2])
        expect(runtime.repo.lineage.sessionLink(`child-review-${state}`)?.state).toBe('completed')
        expect(runtime.repo.lineage.sessionLink(`child-other-${state}`)?.state).toBe('running')
      }
    } finally {
      runtime.close()
    }
  })
  it('reanalysis carries business context, prior spec and clarifications into the prompt', async () => {
    const root = tempRoot('forgeloop-plan-')
    writeFileSync(join(root, 'context.md'), '# 业务背景\n\n门店筛选口径已确认。\n')
    const prompts: string[] = []
    const replies = [
      structuredSpecOf({
        goal: '门店订单筛选',
        scenarios: ['店长筛选订单'],
        acceptance_criteria: ['只显示匹配订单'],
        clarifications: ['退款是否二次确认？'],
      }),
      structuredSpecOf({
        goal: '门店订单筛选',
        scenarios: ['店长筛选订单'],
        acceptance_criteria: ['只显示匹配订单'],
        clarifications: [],
        clarification_updates: [
          { question_id: 'Q1-1', status: 'resolved', resolution: '退款需要二次确认' },
        ],
      }),
    ]
    const runtime = runtimeOf(root, {
      overrides: { businessContextDoc: 'context.md' },
      runner: runnerOf(() => requireValue(replies.shift()), prompts),
    })
    try {
      const reqId = submit(runtime)
      expect((await runtime.analyzeRequirement(reqId)).ok).toBe(true)
      const answered = await runtime.answerClarifications({
        reqId,
        answer: '退款需要二次确认',
        by: 'owner',
        source: 'dsh-session:s1:m2',
      })
      expect(answered.ok, answered.message).toBe(true)
      expect(prompts).toHaveLength(2)
      const second = requireValue(prompts[1])
      expect(second).toContain('门店筛选口径已确认')
      expect(second).toContain('Q1-1')
      expect(second).toContain('BP-1')
      expect(runtime.repo.latestAnalysis(reqId)?.requirementVersion).toBe(2)
    } finally {
      runtime.close()
    }
  })
  it('applies a business context draft and blocks when admission rejects the analysis', async () => {
    const root = tempRoot('forgeloop-plan-')
    writeFileSync(join(root, 'context.md'), '# 业务背景\n\n旧背景\n')
    const reply = structuredSpecOf({
      goal: '实现一个改动',
      scenarios: ['场景'],
      acceptance_criteria: ['验收'],
      clarifications: [],
      business_context: {
        changed: true,
        document: '# 业务背景\n\n门店筛选口径已记录。\n',
        reason: '需求依据',
      },
    })
    const runtime = runtimeOf(root, {
      overrides: {
        owner: 'owner',
        businessContextDoc: 'context.md',
        autonomy: { enabled: true, allowAnySource: true, requireOwner: true },
      },
      runner: runnerOf(() => reply),
    })
    try {
      const submitted = runtime.submit({
        text: '实现一个改动',
        by: 'requester',
        source: 'dsh-session:s1:m1',
        analyze: false,
      })
      const reqId = stringFieldOf(submitted.data, 'reqId')
      const outcome = await runtime.analyzeRequirement(reqId)
      expect(outcome.message).toContain('系统准入未通过：需求提交者 requester')
      expect(runtime.repo.getRequirement(reqId)).toMatchObject({
        status: 'blocked',
        blockedReason: '系统准入未通过：需求提交者 requester 与配置所有者不一致；不能由系统准入',
      })
      expect(runtime.repo.businessContextChanges(reqId)).toMatchObject([
        { status: 'applied', reason: '需求依据', analysisVersion: 1, requirementVersion: 1 },
      ])
      expect(readFileSync(join(root, 'context.md'), 'utf8')).toContain('旧背景')
      const { recordsRoot, project } = runtime.config
      expect(
        readFileSync(
          join(recordsRoot, 'projects', project, 'documents/managed/context.md'),
          'utf8',
        ),
      ).toContain('门店筛选口径已记录')
    } finally {
      runtime.close()
    }
  })
})
