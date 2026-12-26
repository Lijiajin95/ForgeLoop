import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { resolveConfig } from '../src/config.js'
import { stringFieldOf } from './support/runtime.js'

let dir = ''
let runtime: ForgeLoopRuntime

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-coverage-fns-'))
  const config = resolveConfig(
    {
      project: 'coverage-fns',
      projectPath: dir,
      recordsRoot: join(dir, '.forgeloop'),
      pollSeconds: 3600,
      owner: 'owner',
      agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
    },
    dir,
  )
  runtime = new ForgeLoopRuntime({ ctx: {}, config })
})

afterEach(() => {
  runtime.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('runtime entry functions', () => {
  it('queues plan requests through the public entry and fails closed without analysis', () => {
    expect(
      runtime.requestOperation({
        reqId: 'req-missing',
        action: 'plan',
        by: 'owner',
        source: 'test',
      }),
    ).toMatchObject({ ok: false, code: 'not_found' })
    const submitted = runtime.submit({ text: '覆盖运行时入口', by: 'owner', source: 'test' })
    const reqId = stringFieldOf(submitted.data, 'reqId')
    expect(
      runtime.requestOperation({ reqId, action: 'plan', by: 'owner', source: 'test' }),
    ).toMatchObject({ ok: false, code: 'analysis_missing' })
  })

  it('reports unlimited failure rounds and runs an ops tick', async () => {
    expect(runtime.remainingFailureRounds('any')).toBe(Number.POSITIVE_INFINITY)
    const tick = await runtime.opsTick()
    expect(tick).toBeDefined()
  })
})

function requestWithAnalysis(reqId: string) {
  const now = runtime.now()
  runtime.repo.submit({
    reqId,
    project: runtime.config.project,
    text: '实现离线检索',
    submittedBy: 'owner',
    source: 'test',
    now,
  })
  runtime.repo.recordAnalysis(
    {
      reqId,
      analysisVersion: 1,
      requirementVersion: 1,
      goal: '离线检索',
      scenarios: ['网络断开后仍可查询'],
      businessRules: ['查询只读'],
      exceptions: ['空输入'],
      nonGoals: ['云端同步'],
      acceptanceCriteria: ['返回本地结果'],
      clarifications: [],
      createdAt: now,
    },
    { questions: [], updates: [] },
  )
}

describe('runtime queue and evidence failure handling', () => {
  it('discards orphaned and terminal queue entries and retains the next active request', () => {
    const project = runtime.config.project
    const completed = 'already-closed'
    requestWithAnalysis(completed)
    runtime.cancel({ reqId: completed, by: 'owner', reason: 'withdraw' })
    const waiting = 'next'
    runtime.repo.submit({
      reqId: waiting,
      project,
      text: '新需求',
      submittedBy: 'owner',
      source: 'test',
      now: runtime.now(),
    })
    for (const requirementId of ['orphan', completed, waiting])
      runtime.requirementQueue.enqueue({ requirementId, project })
    expect(runtime.intakeQueuedRequirement()).toBe(waiting)
    expect(runtime.requirementQueue.pending()).toEqual([])
    expect(runtime.requirementQueue.inFlight()?.requirementId).toBe(waiting)
    expect(runtime.repo.requestsFor(waiting)).toMatchObject([
      { state: 'pending', action: 'analyze' },
    ])
    expect(runtime.repo.requestsFor(completed)).toEqual([])
    expect(runtime.intakeQueuedRequirement()).toBeNull()
  })

  it('releases the intake slot after analysis when automatic advance is disabled', () => {
    const config = { ...runtime.config, autoAdvance: false }
    runtime.close()
    runtime = new ForgeLoopRuntime({ ctx: {}, config })
    requestWithAnalysis('first')
    requestWithAnalysis('second')
    for (const requirementId of ['first', 'second'])
      runtime.requirementQueue.enqueue({ requirementId, project: config.project })
    expect(runtime.intakeQueuedRequirement()).toBe('first')
    expect(runtime.intakeQueuedRequirement()).toBe('second')
    expect(runtime.requirementQueue.inFlight()?.requirementId).toBe('second')
    expect(runtime.repo.activeRequests(config.project)).toEqual([])
  })

  it('does not requeue an interrupted requirement twice or before an analysis exists', () => {
    requestWithAnalysis('recovered')
    const missing = runtime.submit({
      text: '等待分析',
      by: 'owner',
      source: 'test',
      analyze: false,
    })
    const pending = stringFieldOf(missing.data, 'reqId')
    for (const reqId of ['recovered', pending]) runtime.repo.setStatus(reqId, 'blocked', '宿主中断')
    expect(runtime.requeueBlockedRecoveredAdvances()).toEqual(['recovered'])
    expect(runtime.repo.getRequirement(pending)?.status).toBe('blocked')
    expect(runtime.repo.requestsFor(pending)).toEqual([])
    runtime.repo.setStatus('recovered', 'blocked', '宿主中断')
    expect(runtime.requeueBlockedRecoveredAdvances()).toEqual([])
    expect(runtime.repo.getRequirement('recovered')?.status).toBe('blocked')
  })

  it('rejects analysis and requeue of terminal work and distinguishes absent authorization', async () => {
    const reqId = 'cancelled'
    requestWithAnalysis(reqId)
    runtime.cancel({ reqId, by: 'owner', reason: 'not needed' })
    expect(await runtime.analyzeRequirement(reqId)).toMatchObject({ ok: false, code: 'terminal' })
    expect(runtime.requeue({ reqId, by: 'owner', source: 'test' })).toMatchObject({
      ok: false,
      code: 'retry_not_allowed',
    })
    expect(runtime.requirementAuthorization('not-created')).toEqual({
      status: 'missing',
      authorization: null,
      reason: '未找到需求 not-created',
    })
    expect(
      runtime.recordAssumptionResult({
        reqId: 'absent',
        assumptionId: 'a1',
        by: 'owner',
        status: 'confirmed',
        evidence: 'proof',
      }),
    ).toMatchObject({ ok: false, code: 'not_found' })
    expect(runtime.repo.requestsFor(reqId)).toEqual([])
  })

  it('keeps deterministic impact facts when a review or explanation runner fails', async () => {
    const reqId = 'req-offline'
    requestWithAnalysis(reqId)
    const runner = vi.spyOn(runtime.runner, 'run').mockRejectedValue(new Error('model unavailable'))
    try {
      expect(
        await runtime.reviewRequirement({
          reqId,
          by: 'owner',
          signal: new AbortController().signal,
        }),
      ).toMatchObject({
        ok: false,
        code: 'review_failed',
        message: '需求评审未完成：model unavailable',
      })
      const impact = await runtime.impact(reqId, { explain: true })
      expect(impact).toMatchObject({
        ok: true,
        data: {
          reqId,
          facts: { reqId },
          inference: { status: 'error', reason: 'model unavailable', toolCalls: [] },
        },
      })
      expect(runtime.repo.latestReview(reqId)).toBeNull()
      runner.mockResolvedValueOnce({
        status: 'timeout',
        sessionId: 'review-timeout',
        reason: 'timeout',
        text: '',
        toolCalls: [],
        durationMs: 200,
        transcriptPath: '',
      })
      expect(await runtime.reviewRequirement({ reqId, by: 'owner' })).toMatchObject({
        ok: false,
        code: 'review_failed',
        message: '需求评审未完成：timeout',
      })
      expect(runtime.repo.latestReview(reqId)).toBeNull()
    } finally {
      runner.mockRestore()
    }
  })

  it('rejects stale analysis after revision before recording assumptions or re-reviewing', async () => {
    const reqId = 'req-revised'
    requestWithAnalysis(reqId)
    expect(runtime.revise({ reqId, text: '改为云端检索', by: 'owner', source: 'test' }).ok).toBe(
      true,
    )
    expect(await runtime.reviewRequirement({ reqId, by: 'owner' })).toMatchObject({
      ok: false,
      code: 'analysis_stale',
    })
    expect(
      runtime.recordAssumptionResult({
        reqId,
        by: 'owner',
        assumptionId: 'invalidated',
        status: 'confirmed',
        evidence: 'prior revision',
      }),
    ).toMatchObject({ ok: false, code: 'analysis_stale' })
    expect(runtime.repo.latestReview(reqId)).toBeNull()
  })
})
