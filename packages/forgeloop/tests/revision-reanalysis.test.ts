import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ForgeLoopRuntime, type AgentLike } from '../src/runtime/service.js'
import { resolveConfig } from '../src/config.js'
import type { AgentRunRequest, AgentRunResult } from '../src/runtime/agent-runner.js'
import { structuredSpecOf, withPromptRequirementSource } from './spec-fixture.js'
import { requireValue, stringFieldOf } from './support/runtime.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function rootFor(): string {
  const root = mkdtempSync(join(tmpdir(), 'forgeloop-revision-'))
  roots.push(root)
  return root
}

function makeRuntime(
  autoAdvance: boolean,
  options: { root?: string; runner?: AgentLike } = {},
): ForgeLoopRuntime {
  const root = options.root ?? rootFor()
  const config = resolveConfig(
    {
      project: 'demo',
      projectPath: root,
      recordsRoot: join(root, '.forgeloop'),
      owner: 'owner',
      pollSeconds: 3600,
      autoAdvance,
      autoReview: false,
      agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
    },
    root,
  )
  return new ForgeLoopRuntime({
    ctx: {},
    config,
    ...(options.runner ? { runner: options.runner } : {}),
  })
}

const REQUIREMENT = '门店订单列表支持按状态筛选'

function submit(runtime: ForgeLoopRuntime): string {
  const result = runtime.submit({
    text: REQUIREMENT,
    by: 'owner',
    source: 'test',
    analyze: false,
  })
  expect(result.ok, result.message).toBe(true)
  return stringFieldOf(result.data, 'reqId')
}

function submitWithAnalysis(runtime: ForgeLoopRuntime, text = REQUIREMENT): string {
  const result = runtime.submit({ text, by: 'owner', source: 'test' })
  expect(result.ok, result.message).toBe(true)
  return stringFieldOf(result.data, 'reqId')
}

function analysisText(): string {
  return structuredSpecOf({
    goal: '门店订单列表支持按状态筛选',
    scenarios: ['店长在订单列表按状态筛选'],
    acceptance_criteria: ['筛选后只显示匹配状态的订单'],
    clarifications: [],
  })
}

interface PendingCall {
  readonly request: AgentRunRequest
  readonly resolve: (text: string) => void
}

function controlledRunner(pending: PendingCall[]): AgentLike {
  return {
    run(request: AgentRunRequest): Promise<AgentRunResult> {
      const completed = (text: string): AgentRunResult => ({
        status: 'completed',
        text: withPromptRequirementSource(request.prompt, text),
        sessionId: 'session-revision-test',
        reason: '',
        transcriptPath: request.transcriptPath,
        durationMs: 1,
        toolCalls: [],
      })
      if (request.phase !== 'analysis') return Promise.resolve(completed(analysisText()))
      return new Promise((resolve) => {
        pending.push({
          request,
          resolve: (text: string) => resolve(completed(text)),
        })
      })
    },
  }
}

function recordingRunner(calls: string[]): AgentLike {
  return {
    run(request: AgentRunRequest): Promise<AgentRunResult> {
      calls.push(request.transcriptPath)
      return Promise.resolve({
        status: 'completed',
        text: withPromptRequirementSource(request.prompt, analysisText()),
        sessionId: 'session-revision-test',
        reason: '',
        transcriptPath: request.transcriptPath,
        durationMs: 1,
        toolCalls: [],
      })
    },
  }
}

async function waitForCall(pending: PendingCall[], from = 0): Promise<PendingCall> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const call = pending[from]
    if (call) return call
    await new Promise((done) => setTimeout(done, 1))
  }
  throw new Error('模型调用没有在预期时间内开始')
}

describe('revision re-analysis handoff', () => {
  it('queues the revised requirement for automatic re-analysis when auto advance is on', () => {
    const runtime = makeRuntime(true)
    try {
      const reqId = submit(runtime)
      const revised = runtime.revise({
        reqId,
        text: '门店订单列表支持按状态与时间筛选',
        by: 'owner',
        source: 'test:revise',
      })
      expect(revised.ok, revised.message).toBe(true)
      expect(revised.message).toContain('已加入自动推进队列')
      expect(
        runtime.requirementQueue.pending().some((entry) => entry.requirementId === reqId),
      ).toBe(true)
    } finally {
      runtime.close()
    }
  })

  it('leaves the queue untouched when automatic advance is off', () => {
    const runtime = makeRuntime(false)
    try {
      const reqId = submit(runtime)
      const revised = runtime.revise({
        reqId,
        text: '门店订单列表支持按状态与时间筛选',
        by: 'owner',
        source: 'test:revise',
      })
      expect(revised.ok, revised.message).toBe(true)
      expect(revised.message).not.toContain('自动推进队列')
      expect(
        runtime.requirementQueue.pending().some((entry) => entry.requirementId === reqId),
      ).toBe(false)
      expect(runtime.intakeQueuedRequirement()).toBeNull()
      expect(runtime.repo.requestsFor(reqId)).toEqual([])
    } finally {
      runtime.close()
    }
  })

  it('keeps a claimed revision in its original queue position and schedules it once', async () => {
    const pending: PendingCall[] = []
    const runtime = makeRuntime(true, { runner: controlledRunner(pending) })
    try {
      const first = submitWithAnalysis(runtime)
      const follower = submitWithAnalysis(runtime, '门店订单列表支持按门店筛选')
      expect(runtime.requirementQueue.inFlight()?.requirementId).toBe(first)
      expect(runtime.requirementQueue.pending().map((entry) => entry.requirementId)).toEqual([
        follower,
      ])

      const revised = runtime.revise({
        reqId: first,
        text: '门店订单列表支持按状态与时间筛选',
        by: 'owner',
        source: 'test:revise',
      })
      expect(revised.ok, revised.message).toBe(true)
      expect(runtime.requirementQueue.pending().map((entry) => entry.requirementId)).toEqual([
        first,
        follower,
      ])
      expect(runtime.requirementQueue.inFlight()).toBeNull()
      expect(runtime.repo.activeRequests()).toEqual([])

      expect(runtime.intakeQueuedRequirement()).toBe(first)
      expect(runtime.intakeQueuedRequirement()).toBeNull()
      const active = runtime.repo.activeRequests()
      expect(active).toMatchObject([{ reqId: first, action: 'analyze', state: 'pending' }])
      expect(active[0]?.source).toBe('system:intake:v2')
      expect(pending).toHaveLength(0)

      const request = requireValue(runtime.repo.claimNextRequest('worker', runtime.now()))
      expect(request.reqId).toBe(first)
      const running = runtime.executeRequest(request, new AbortController().signal)
      const call = await waitForCall(pending)
      call.resolve(analysisText())
      await expect(running).resolves.toMatchObject({ state: 'done' })
      runtime.repo.resolveRequest(request.requestId, 'done', 'done', runtime.now())
      expect(runtime.repo.latestAnalysis(first)?.requirementVersion).toBe(2)
      expect(pending).toHaveLength(1)
      expect(runtime.repo.requestsFor(follower)).toEqual([])
    } finally {
      runtime.close()
    }
  })

  it('keeps only a stale audit when consecutive revisions supersede a running analysis', async () => {
    const pending: PendingCall[] = []
    const runtime = makeRuntime(true, { runner: controlledRunner(pending) })
    try {
      const reqId = submitWithAnalysis(runtime)
      const old = requireValue(runtime.repo.claimNextRequest('worker', runtime.now()))
      expect(old.source).toBe('system:intake:v1')
      const running = runtime.executeRequest(old, new AbortController().signal)
      const call = await waitForCall(pending)
      expect(call.request.prompt).toContain(REQUIREMENT)

      expect(
        runtime.revise({
          reqId,
          text: '第二版：增加时间筛选',
          by: 'owner',
          source: 'test:revise',
        }).ok,
      ).toBe(true)
      expect(
        runtime.revise({
          reqId,
          text: '第三版：增加门店筛选',
          by: 'owner',
          source: 'test:revise',
        }).ok,
      ).toBe(true)
      expect(runtime.requirementQueue.pending().map((entry) => entry.requirementId)).toEqual([
        reqId,
      ])
      expect(runtime.requirementQueue.inFlight()).toBeNull()

      call.resolve(analysisText())
      const stale = await running
      expect(stale.state).toBe('failed')
      expect(stale.detail).toContain('只保留审计记录')
      runtime.repo.resolveRequest(old.requestId, stale.state, stale.detail, runtime.now())
      expect(runtime.repo.latestAnalysis(reqId)).toBeNull()
      expect(runtime.repo.analysisAttempts(reqId, 1)).toMatchObject([
        { outcome: 'stale', kind: 'initial' },
      ])
      expect(runtime.repo.analysisAttempts(reqId, 2)).toEqual([])
      expect(runtime.repo.getRequirement(reqId)?.status).toBe('analysis_pending')

      expect(runtime.intakeQueuedRequirement()).toBe(reqId)
      expect(runtime.intakeQueuedRequirement()).toBeNull()
      const active = runtime.repo.activeRequests()
      expect(active).toMatchObject([{ reqId, action: 'analyze', state: 'pending' }])
      expect(active[0]?.source).toBe('system:intake:v3')

      const next = requireValue(runtime.repo.claimNextRequest('worker', runtime.now()))
      expect(next.source).toBe('system:intake:v3')
      const second = runtime.executeRequest(next, new AbortController().signal)
      const followUp = await waitForCall(pending, 1)
      expect(followUp.request.prompt).toContain('第三版：增加门店筛选')
      followUp.resolve(analysisText())
      await expect(second).resolves.toMatchObject({ state: 'done' })
      expect(pending).toHaveLength(2)
      expect(runtime.repo.latestAnalysis(reqId)?.requirementVersion).toBe(3)
      expect(runtime.repo.analysisAttempts(reqId, 2)).toEqual([])
      expect(runtime.repo.analysisAttempts(reqId, 3)).toMatchObject([
        { outcome: 'done', kind: 'initial' },
      ])
    } finally {
      runtime.close()
    }
  })

  it('rejects superseded versioned and legacy intake claims before calling the model', async () => {
    const calls: string[] = []
    const runtime = makeRuntime(true, { runner: recordingRunner(calls) })
    try {
      const reqId = submitWithAnalysis(runtime)
      const claim = requireValue(runtime.repo.claimNextRequest('worker', runtime.now()))
      expect(claim.source).toBe('system:intake:v1')
      expect(
        runtime.revise({
          reqId,
          text: '第二版：增加时间筛选',
          by: 'owner',
          source: 'test:revise',
        }).ok,
      ).toBe(true)
      for (const request of [claim, { ...claim, source: 'system:intake' }]) {
        await expect(
          runtime.executeRequest(request, new AbortController().signal),
        ).resolves.toMatchObject({
          state: 'failed',
          detail: '需求已修订，原分析请求已过期',
        })
      }
      expect(calls).toEqual([])
      runtime.repo.resolveRequest(claim.requestId, 'failed', 'superseded', runtime.now())
      expect(runtime.requirementQueue.pending().map((entry) => entry.requirementId)).toEqual([
        reqId,
      ])
      expect(runtime.intakeQueuedRequirement()).toBe(reqId)
      expect(runtime.intakeQueuedRequirement()).toBeNull()
      const active = runtime.repo.activeRequests()
      expect(active).toMatchObject([{ reqId, action: 'analyze', state: 'pending' }])
      expect(active[0]?.source).toBe('system:intake:v2')
    } finally {
      runtime.close()
    }
  })

  it('rechecks stop when a claimed analysis starts and refuses direct analysis', async () => {
    const calls: string[] = []
    const runtime = makeRuntime(true, { runner: recordingRunner(calls) })
    try {
      const reqId = submitWithAnalysis(runtime)
      const claim = requireValue(runtime.repo.claimNextRequest('worker', runtime.now()))
      expect(runtime.stop({ reqId, by: 'owner', reason: '等待复核' }).ok).toBe(true)
      await expect(
        runtime.executeRequest(claim, new AbortController().signal),
      ).resolves.toMatchObject({ state: 'failed', detail: `需求 ${reqId} 已停止` })
      await expect(runtime.analyzeRequirement(reqId)).resolves.toMatchObject({
        ok: false,
        code: 'stopped',
      })
      expect(calls).toEqual([])
      expect(runtime.repo.activeStop(reqId)).not.toBeNull()
      expect(runtime.repo.latestAnalysis(reqId)).toBeNull()
    } finally {
      runtime.close()
    }
  })

  it('records an interrupted superseded request and claims the revised version after restart', async () => {
    const root = rootFor()
    const firstCalls: string[] = []
    const runtime = makeRuntime(true, { root, runner: recordingRunner(firstCalls) })
    let reqId = ''
    let requestId = ''
    try {
      reqId = submitWithAnalysis(runtime)
      const claim = requireValue(runtime.repo.claimNextRequest('old-worker', runtime.now()))
      requestId = claim.requestId
      expect(
        runtime.revise({
          reqId,
          text: '第二版：增加时间筛选',
          by: 'owner',
          source: 'test:revise',
        }).ok,
      ).toBe(true)
    } finally {
      runtime.close()
    }

    const calls: string[] = []
    const reopened = makeRuntime(true, { root, runner: recordingRunner(calls) })
    try {
      expect(reopened.recoverInterrupted().interruptedRequests).toEqual([requestId])
      expect(reopened.repo.request(requestId)?.state).toBe('failed')
      expect(reopened.repo.getRequirement(reqId)?.status).toBe('analysis_pending')
      expect(reopened.repo.activeRequests()).toEqual([])
      expect(reopened.intakeQueuedRequirement()).toBe(reqId)
      const request = requireValue(reopened.repo.claimNextRequest('new-worker', reopened.now()))
      expect(request.source).toBe('system:intake:v2')
      const outcome = await reopened.executeRequest(request, new AbortController().signal)
      expect(outcome.state, outcome.detail).toBe('done')
      expect(reopened.repo.latestAnalysis(reqId)?.requirementVersion).toBe(2)
      expect(reopened.repo.analysisAttempts(reqId, 1)).toEqual([])
      expect(reopened.repo.analysisAttempts(reqId, 2)).toHaveLength(1)
      expect(calls).toHaveLength(1)
    } finally {
      reopened.close()
    }
  })

  it('drops a cancelled waiting requirement without scheduling analysis', () => {
    const calls: string[] = []
    const runtime = makeRuntime(true, { runner: recordingRunner(calls) })
    try {
      const active = submitWithAnalysis(runtime)
      const waiting = submitWithAnalysis(runtime, '门店订单列表支持按门店筛选')
      expect(runtime.cancel({ reqId: waiting, by: 'owner', reason: '不再需要' }).ok).toBe(true)
      runtime.repo.dismissPendingFor(active, 'free slot', runtime.now())
      expect(runtime.intakeQueuedRequirement()).toBeNull()
      expect(runtime.repo.requestsFor(waiting)).toEqual([])
      expect(runtime.repo.activeRequests()).toEqual([])
      expect(calls).toEqual([])
    } finally {
      runtime.close()
    }
  })
})
