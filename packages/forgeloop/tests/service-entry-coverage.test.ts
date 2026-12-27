import { existsSync, mkdirSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { resolveConfig, workspaceDir } from '../src/config.js'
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

function seedTask(reqId: string, admitted = true) {
  requestWithAnalysis(reqId)
  const now = runtime.now()
  const project = runtime.config.project
  runtime.repo.recordTaskPlan({
    taskPlanId: 'plan-' + reqId,
    requirementId: reqId,
    project,
    planVersion: 1,
    requirementVersion: 1,
    createdAt: now,
    tasks: [
      {
        taskId: 'query',
        goal: '离线检索',
        files: ['src/query.ts'],
        acceptance: '返回本地结果',
        testCommand: ['node', '--version'],
        dependsOn: [],
        limits: { limitSeconds: 60, maxFailureRounds: 3 },
        authorizationSource: '',
      },
    ],
  })
  if (admitted)
    runtime.repo.recordAdmission({
      requirementId: reqId,
      requirementVersion: 1,
      decidedBy: 'system:admission',
      createdAt: now,
      decision: {
        admit: true,
        code: 'admitted',
        reason: '受信任的回归测试',
        basis: {
          policyVersion: 'test',
          source: 'test',
          submittedBy: 'owner',
          owner: 'owner',
          project,
          projectPath: dir,
          requirementVersion: 1,
          analysisVersion: 1,
          trustedSource: true,
          allowAnySource: false,
          requireOwner: true,
          codeCommitAllowed: true,
        },
      },
    })
  runtime.repo.setStatus(reqId, 'specified')
}

function seedRequest(reqId: string, action: string) {
  return runtime.repo.recordRequest({
    requestId: 'request-' + reqId,
    reqId,
    project: runtime.config.project,
    planVersion: 1,
    action,
    requestedBy: 'owner',
    source: 'test',
    now: runtime.now(),
  }).request
}

describe('runtime service recovery and admission boundaries', () => {
  it('preserves the revised queue entry and its workspace when an old advance is interrupted', () => {
    const config = { ...runtime.config, autoAdvance: true }
    runtime.close()
    runtime = new ForgeLoopRuntime({ ctx: {}, config })
    const reqId = 'revised'
    seedTask(reqId)
    runtime.requirementQueue.enqueue({ requirementId: reqId, project: config.project })
    expect(runtime.intakeQueuedRequirement()).toBe(reqId)
    seedRequest(reqId, 'advance')
    expect(runtime.repo.claimNextRequest('old-session', runtime.now())?.reqId).toBe(reqId)
    const path = workspaceDir(config, reqId, 1, 'query')
    mkdirSync(path, { recursive: true })
    writeFileSync(join(path, 'partial'), 'pending work')
    expect(runtime.revise({ reqId, text: '新的检索目标', by: 'owner', source: 'test' }).ok).toBe(
      true,
    )
    expect(runtime.intakeQueuedRequirement()).toBeNull()
    const recovered = runtime.recoverInterrupted()
    expect(recovered.discardedWorkspaces).toEqual([])
    expect(readFileSync(join(path, 'partial'), 'utf8')).toBe('pending work')
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('analysis_pending')
    expect(runtime.intakeQueuedRequirement()).toBe(reqId)
    expect(runtime.repo.activeRequests(config.project)).toMatchObject([
      { action: 'analyze', reqId },
    ])
    expect(runtime.intakeQueuedRequirement()).toBeNull()
  })

  it('requeues an in-flight requirement for its latest revision after the previous slot closes', () => {
    const config = { ...runtime.config, autoAdvance: true }
    runtime.close()
    runtime = new ForgeLoopRuntime({ ctx: {}, config })
    seedTask('q')
    runtime.requirementQueue.enqueue({ requirementId: 'q', project: config.project })
    expect(runtime.intakeQueuedRequirement()).toBe('q')
    expect(runtime.revise({ reqId: 'q', text: '修改一次', by: 'owner', source: 'test' }).ok).toBe(
      true,
    )
    expect(runtime.revise({ reqId: 'q', text: '修改两次', by: 'owner', source: 'test' }).ok).toBe(
      true,
    )
    expect(runtime.intakeQueuedRequirement()).toBe('q')
    expect(runtime.repo.activeRequests(config.project)).toMatchObject([
      { action: 'analyze', reqId: 'q' },
    ])
    expect(runtime.requirementQueue.pending()).toEqual([])
  })

  it('retains an admitted slot and an open verification issue, then skips unready queue entries', () => {
    const config = { ...runtime.config, autoAdvance: true }
    runtime.close()
    runtime = new ForgeLoopRuntime({ ctx: {}, config })
    seedTask('admitted')
    seedTask('open', false)
    runtime.repo.db
      .prepare(
        `INSERT INTO requirement_issues
      (issue_id,req_id,project,attempt,stage,status,summary,evidence_json,created_at,updated_at)
      VALUES ('issue-1','open',?,1,'verification','open','未通过独立测试','{}',?,?)`,
      )
      .run(config.project, runtime.now(), runtime.now())
    runtime.repo.submit({
      reqId: 'unready',
      project: config.project,
      text: '无分析',
      submittedBy: 'owner',
      source: 'test',
      now: runtime.now(),
    })
    runtime.repo.setStatus('unready', 'analysis_failed')
    requestWithAnalysis('next')
    for (const requirementId of ['admitted', 'open', 'unready', 'next'])
      runtime.requirementQueue.enqueue({ requirementId, project: config.project })
    expect(runtime.intakeQueuedRequirement()).toBe('admitted')
    expect(runtime.intakeQueuedRequirement()).toBeNull()
    runtime.cancel({ reqId: 'admitted', by: 'owner', reason: '结束' })
    expect(runtime.intakeQueuedRequirement()).toBe('open')
    expect(runtime.intakeQueuedRequirement()).toBeNull()
    runtime.issues.resolveOpen('open', runtime.now())
    expect(runtime.intakeQueuedRequirement()).toBe('next')
    expect(runtime.repo.requestsFor('unready')).toEqual([])
  })

  it('holds a stop open while a task is still running even without a pending request', () => {
    const reqId = 'running'
    seedTask(reqId)
    const run = {
      requirementId: reqId,
      planVersion: 1,
      taskId: 'query',
      reason: '运行中',
      executedSeconds: 1,
      updatedAt: runtime.now(),
    }
    runtime.repo.recordTaskRun({ ...run, state: 'running' })
    expect(runtime.stop({ reqId, by: 'owner', reason: '暂停' })).toMatchObject({
      ok: true,
      data: { settled: false },
    })
    expect(runtime.repo.activeStop(reqId)?.settledAt).toBe('')
    runtime.repo.recordTaskRun({ ...run, state: 'blocked', reason: '已取消' })
    runtime.settleStopIfQuiet(reqId)
    expect(runtime.repo.activeStop(reqId)?.settledAt).toMatch(/^\d{4}-/)
  })

  it('preserves interrupted requests without claiming to discard a missing task workspace', () => {
    const now = runtime.now()
    requestWithAnalysis('no-plan')
    seedTask('no-workspace')
    for (const reqId of ['no-plan', 'no-workspace']) {
      seedRequest(reqId, 'advance')
      expect(runtime.repo.claimNextRequest('coordinator', now)?.reqId).toBe(reqId)
    }
    const result = runtime.recoverInterrupted()
    expect(result.interruptedRequests.sort()).toEqual(['request-no-plan', 'request-no-workspace'])
    expect(result.discardedWorkspaces).toEqual([])
    expect(runtime.repo.getRequirement('no-workspace')?.status).toBe('blocked')
    expect(runtime.repo.activeRequests(runtime.config.project)).toEqual([])
  })

  it.each([false, true])(
    'checks authorization again before executing an existing verification request (revised=%s)',
    async (revised) => {
      const reqId = 'queued-verify'
      seedTask(reqId, revised)
      const request = seedRequest(reqId, 'verify')
      if (revised)
        runtime.repo.appendVersion({
          reqId,
          text: '新验收标准',
          revisedBy: 'owner',
          source: 'test',
          now: runtime.now(),
        })
      const result = await runtime.executeRequest(request, new AbortController().signal)
      expect(result.state).toBe('failed')
      expect(result.detail).toContain(revised ? '依据需求 v1，当前是 v2' : '任务包尚未获得授权')
      expect(runtime.repo.verification(reqId, 1)).toBeNull()
    },
  )

  it('does not claim a queued retry when the request store rejects the write', () => {
    const reqId = 'failed-task'
    seedTask(reqId)
    runtime.repo.setStatus(reqId, 'blocked', '独立测试命令失败')
    runtime.repo.recordTaskRun({
      requirementId: reqId,
      planVersion: 1,
      taskId: 'query',
      state: 'failed',
      reason: '退出码 2',
      executedSeconds: 2,
      updatedAt: runtime.now(),
    })
    runtime.repo.db
      .prepare(
        `CREATE TEMP TRIGGER fail_queue BEFORE INSERT ON service_requests
      BEGIN SELECT RAISE(FAIL,'queue storage unavailable'); END`,
      )
      .run()
    const input = { reqId, by: 'owner', source: 'test' }
    expect(runtime.retryTask({ ...input, taskId: 'query', planVersion: 1 })).toMatchObject({
      ok: false,
      code: 'rule_violation',
      message: 'queue storage unavailable',
    })
    expect(runtime.requeue(input)).toMatchObject({
      ok: false,
      code: 'rule_violation',
      message: 'queue storage unavailable',
    })
    expect(runtime.repo.requestsFor(reqId)).toEqual([])
  })

  it('does not report automatic work as started after an insert fails, then retries after storage recovery', () => {
    const config = { ...runtime.config, autoAdvance: true }
    runtime.close()
    runtime = new ForgeLoopRuntime({ ctx: {}, config })
    seedTask('ready')
    seedTask('proposal', false)
    runtime.repo.setStatus('proposal', 'plan_proposed')
    runtime.repo.db
      .prepare(
        `CREATE TEMP TRIGGER fail_queue BEFORE INSERT ON service_requests
      BEGIN SELECT RAISE(FAIL,'queue unavailable'); END`,
      )
      .run()
    expect(runtime.autoQueueRequests()).toEqual([])
    expect(runtime.repo.requestsFor('ready')).toEqual([])
    expect(runtime.repo.planApproval('proposal', 1)).toBeNull()
    runtime.repo.db.prepare('DROP TRIGGER fail_queue').run()
    expect(runtime.autoQueueRequests()).toEqual(['ready'])
    expect(runtime.repo.requestsFor('ready')).toMatchObject([
      { action: 'advance', state: 'pending' },
    ])
  })

  it('requires an analysis, an existing assumption and evidence before accepting a result', async () => {
    expect(await runtime.analyzeRequirement('unknown')).toMatchObject({
      ok: false,
      code: 'not_found',
    })
    const reqId = stringFieldOf(
      runtime.submit({ text: '待分析', by: 'owner', source: 'test', analyze: false }).data,
      'reqId',
    )
    expect(await runtime.reviewRequirement({ reqId, by: 'owner' })).toMatchObject({
      ok: false,
      code: 'analysis_required',
    })
    runtime.repo.recordAnalysis({
      reqId,
      analysisVersion: 1,
      requirementVersion: 1,
      goal: '查找',
      scenarios: ['检索'],
      acceptanceCriteria: ['显示本地结果'],
      clarifications: [],
      createdAt: runtime.now(),
      assumptions: [
        {
          id: 'AS-1',
          statement: '用户需要离线检索',
          basis: 'inference',
          source: '历史工单',
          impact: '功能使用率',
          needsConfirmation: false,
          testMethod: '访谈五位用户',
          successThreshold: '四位以上认可',
        },
      ],
    })
    const request = { reqId, assumptionId: 'AS-1', status: 'validated', by: 'owner', evidence: ' ' }
    expect(runtime.recordAssumptionResult(request)).toMatchObject({
      ok: false,
      code: 'invalid_result',
      message: '假设验证必须给出可回查的证据说明',
    })
    expect(
      runtime.recordAssumptionResult({ ...request, evidence: '访谈五位用户，其中四位使用离线检索' })
        .ok,
    ).toBe(true)
  })

  it('returns a stored incident with its evidence even when the live check is no longer registered', () => {
    const eventId = 'ops-gone'
    const at = runtime.now()
    runtime.repo.createOpsEvent({
      eventId,
      project: runtime.config.project,
      resourceId: 'offline',
      checkId: 'health',
      signature: 'offline:health',
      severity: 'major',
      state: 'open',
      title: '检查失败',
      openedAt: at,
      updatedAt: at,
    })
    runtime.repo.appendOpsObservation({ eventId, at, kind: 'check', summary: '进程不可用' })
    expect(runtime.opsStatus(eventId)).toMatchObject({
      ok: true,
      data: {
        event: { eventId, state: 'open' },
        observations: [{ summary: '进程不可用' }],
        resource: null,
        check: null,
      },
    })
  })
})

describe('stopped and interrupted requests', () => {
  it('does not restart a queued requirement while a stop is active', () => {
    const reqId = 'stopped-queue'
    requestWithAnalysis(reqId)
    expect(runtime.stop({ reqId, by: 'fixture', reason: '暂停' }).ok).toBe(true)
    expect(runtime.analysisQueue.enqueue(reqId)).toMatchObject({
      ok: true,
      data: { reqId, started: false },
    })
    expect(runtime.requirementQueue.pending()).toEqual([])
    expect(runtime.requirementQueue.inFlight()).toBeNull()
    expect(runtime.repo.requestsFor(reqId)).toEqual([])
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('blocked')
  })

  it('does not replay interrupted requests for missing, terminal or stopped requirements', () => {
    const reqIds = ['terminal', 'stopped']
    for (const reqId of reqIds) {
      seedTask(reqId)
      mkdirSync(workspaceDir(runtime.config, reqId, 1, 'query'), { recursive: true })
    }
    const terminalRequest = seedRequest('terminal', 'advance')
    expect(runtime.repo.claimNextRequest('old-host', runtime.now())?.requestId).toBe(
      terminalRequest.requestId,
    )
    runtime.cancel({ reqId: 'terminal', by: 'fixture', reason: '结束' })
    const stoppedRequest = seedRequest('stopped', 'advance')
    expect(runtime.repo.claimNextRequest('old-host', runtime.now())?.requestId).toBe(
      stoppedRequest.requestId,
    )
    expect(runtime.stop({ reqId: 'stopped', by: 'fixture', reason: '保留现场' }).ok).toBe(true)
    const ghostRequest = seedRequest('ghost', 'analyze')
    expect(runtime.repo.claimNextRequest('old-host', runtime.now())?.requestId).toBe(
      ghostRequest.requestId,
    )
    const recovery = runtime.recoverInterrupted(runtime.now())
    expect(recovery.interruptedRequests.sort()).toEqual(
      [terminalRequest.requestId, stoppedRequest.requestId, ghostRequest.requestId].sort(),
    )
    expect(recovery.discardedWorkspaces).toEqual([])
    for (const reqId of reqIds)
      expect(existsSync(workspaceDir(runtime.config, reqId, 1, 'query'))).toBe(true)
    expect(runtime.repo.getRequirement('terminal')?.status).toBe('cancelled')
    expect(runtime.repo.getRequirement('stopped')).toMatchObject({
      status: 'blocked',
      blockedReason: '停止请求：保留现场（fixture）',
    })
    expect(runtime.repo.activeStop('stopped')?.settledAt).toBe('')
    for (const reqId of ['terminal', 'stopped', 'ghost'])
      expect(runtime.repo.requestsFor(reqId)).toMatchObject([{ state: 'failed' }])
  })
})
