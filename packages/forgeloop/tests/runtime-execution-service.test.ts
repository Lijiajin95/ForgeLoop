import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveConfig } from '../src/config.js'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { ExecutionPlan } from '../src/runtime/execution-plan.js'
import { VerificationPipeline } from '../src/runtime/verification-pipeline.js'
import { structuredSpecOf, withPromptRequirementSource } from './spec-fixture.js'
import { requireValue } from './support/runtime.js'

const now = '2026-11-03T10:00:00.000Z'
const reqId = 'req-execution'
const source = 'dsh-session:runtime:message-1'
let root = ''
let runtime: ForgeLoopRuntime

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-runtime-execution-'))
  const config = resolveConfig(
    {
      project: 'demo',
      projectPath: root,
      recordsRoot: join(root, '.forgeloop'),
      owner: 'owner',
      autoAdvance: false,
      autonomy: { enabled: true, allowAnySource: false, requireOwner: true, allowCodeCommit: true },
    },
    root,
  )
  runtime = new ForgeLoopRuntime({
    ctx: {},
    config,
    now: () => new Date(now),
    runner: {
      run: (request) =>
        Promise.resolve({
          status: 'completed',
          text: withPromptRequirementSource(
            request.prompt,
            structuredSpecOf({
              goal: '离线查询',
              scenarios: ['离线打开订单'],
              acceptance_criteria: ['展示本地订单'],
              clarifications: [],
            }),
          ),
          sessionId: 'session-product',
          transcriptPath: request.transcriptPath,
          toolCalls: [],
          durationMs: 1,
          reason: '',
        }),
    },
  })
  runtime.repo.submit({
    reqId,
    project: 'demo',
    text: '离线打开订单',
    submittedBy: 'owner',
    source,
    now,
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  runtime.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

function queuedVerification() {
  return runtime.repo.recordRequest({
    requestId: 'request-verify',
    project: 'demo',
    reqId,
    action: 'verify',
    planVersion: 1,
    requestedBy: 'owner',
    source,
    now,
  }).request
}

function openQuestion() {
  runtime.repo.recordAnalysis(
    {
      reqId,
      analysisVersion: 1,
      requirementVersion: 1,
      goal: '离线查询',
      scenarios: ['打开订单'],
      acceptanceCriteria: ['展示订单'],
      clarifications: ['历史订单是否包含已取消？'],
      createdAt: now,
    },
    { questions: ['历史订单是否包含已取消？'], updates: [] },
  )
  runtime.repo.setStatus(reqId, 'awaiting_clarification')
}

describe('runtime verification dispatch', () => {
  it.each(['done', 'failed'] as const)(
    'propagates the %s conclusion without starting development',
    async (state) => {
      const detail = '独立测试结果：' + state
      vi.spyOn(VerificationPipeline.prototype, 'executeVerificationBlackBox').mockResolvedValueOnce(
        { state, detail },
      )
      expect(
        await runtime.executeRequest(queuedVerification(), new AbortController().signal),
      ).toEqual({ state, detail })
      expect(runtime.repo.devSessions('demo')).toEqual([])
      expect(runtime.repo.latestCommit(reqId)).toBeNull()
    },
  )

  it.each(['absent', 'withdrawn'])(
    'refuses a repair recommendation with %s admission',
    async (mode) => {
      const request = queuedVerification()
      vi.spyOn(
        VerificationPipeline.prototype,
        'executeVerificationBlackBox',
      ).mockImplementationOnce(() => {
        if (mode === 'withdrawn')
          runtime.repo.db.prepare('DELETE FROM requirements WHERE req_id=?').run(reqId)
        return Promise.resolve({ state: 'repair', detail: '业务断言失败' })
      })
      expect(await runtime.executeRequest(request, new AbortController().signal)).toEqual({
        state: 'failed',
        detail: '需求未准入；旧逐任务执行已停用，请先完成系统准入',
      })
      expect(runtime.repo.devSessions('demo')).toEqual([])
      expect(runtime.repo.latestCommit(reqId)).toBeNull()
    },
  )

  it('routes an admitted repair into native development and blocks when the host has no session opener', async () => {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root })
    git('init', '-q')
    git('config', 'user.name', 'Test')
    git('config', 'user.email', 'test@example.invalid')
    writeFileSync(join(root, '.gitignore'), '.forgeloop/\n')
    git('add', '.gitignore')
    git('commit', '-qm', 'baseline')
    const analyzed = await runtime.analyzeRequirement(reqId)
    expect(analyzed.ok, analyzed.message).toBe(true)
    expect(runtime.repo.latestAdmission(reqId)?.decision).toBe('admit')
    vi.spyOn(VerificationPipeline.prototype, 'executeVerificationBlackBox').mockResolvedValueOnce({
      state: 'repair',
      detail: '原功能仍需修复',
    })
    const outcome = await runtime.executeRequest(queuedVerification(), new AbortController().signal)
    expect(outcome.state).toBe('failed')
    expect(outcome.detail).toContain('宿主运行器没有原生子 Agent open 入口')
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('blocked')
    expect(runtime.repo.latestCommit(reqId)).toBeNull()
  })

  it('rejects a requirement removed between dispatch and verification authorization', async () => {
    const request = queuedVerification()
    const visible = requireValue(runtime.repo.getRequirement(reqId))
    runtime.repo.db.prepare('DELETE FROM requirements WHERE req_id=?').run(reqId)
    vi.spyOn(runtime.repo, 'getRequirement').mockReturnValueOnce(visible)
    expect(await runtime.executeRequest(request, new AbortController().signal)).toEqual({
      state: 'failed',
      detail: '未找到需求 ' + reqId,
    })
    expect(runtime.repo.verification(reqId, 1)).toBeNull()
  })
})

describe('runtime intake races and incomplete snapshots', () => {
  it('does not admit an analysis when the requirement disappeared before the admission decision', async () => {
    runtime.repo.db
      .prepare(
        `CREATE TEMP TRIGGER remove_requirement AFTER INSERT ON requirement_analysis_attempts
     WHEN NEW.outcome='done' BEGIN DELETE FROM requirements WHERE req_id=NEW.req_id; END`,
      )
      .run()
    const result = await runtime.analyzeRequirement(reqId)
    expect(result).toMatchObject({ ok: false, message: '未找到需求 ' + reqId, requirement: null })
    expect(runtime.repo.latestAdmission(reqId)).toBeNull()
    expect(runtime.repo.requestsFor(reqId)).toEqual([])
  })

  it('does not invent a revision or title for an incomplete legacy requirement', async () => {
    openQuestion()
    runtime.repo.db.prepare('DELETE FROM requirement_versions WHERE req_id=?').run(reqId)
    const violation = '需求至少要有原始输入这一版本'
    expect(() => runtime.status()).toThrow(violation)
    expect(() => runtime.autoQueueRequests()).toThrow(violation)
    await expect(
      runtime.answerClarifications({ reqId, by: 'owner', source, answer: '包括已取消订单' }),
    ).rejects.toThrow(violation)
    expect(runtime.repo.clarificationAnswers(reqId)).toEqual([])
    expect(runtime.repo.requestsFor(reqId)).toEqual([])
  })

  it('keeps a late clarification unrecorded when cancellation wins the revision race', async () => {
    openQuestion()
    const revise = runtime.revise.bind(runtime)
    vi.spyOn(runtime, 'revise').mockImplementationOnce((input) => {
      runtime.cancel({ reqId, by: 'owner', reason: 'withdrawn' })
      return revise(input)
    })
    const outcome = await runtime.answerClarifications({
      reqId,
      by: 'owner',
      source,
      answer: '包括已取消订单',
    })
    expect(outcome).toMatchObject({ ok: false, code: 'terminal', reqId })
    expect(runtime.repo.clarificationAnswers(reqId)).toEqual([])
    expect(runtime.repo.getRequirement(reqId)).toMatchObject({ status: 'cancelled' })
    expect(runtime.repo.getRequirement(reqId)?.versions).toHaveLength(1)
  })
})

describe('runtime project history and retry eligibility', () => {
  it('reports only the most recent revision as the requirement list title', () => {
    runtime.repo.appendVersion({ reqId, text: '新版离线订单检索', revisedBy: 'owner', source, now })
    expect(runtime.status().data).toMatchObject({
      requirements: [{ reqId, versions: 2, title: '新版离线订单检索' }],
    })
    expect(runtime.autoQueueRequests()).toEqual([])
  })

  it('refuses a second attempt while an existing request is claimed', async () => {
    const analyzed = await runtime.analyzeRequirement(reqId)
    expect(analyzed.ok, analyzed.message).toBe(true)
    recordQueryTask()
    const request = queuedVerification()
    expect(runtime.repo.claimNextRequest('host', now)?.requestId).toBe(request.requestId)
    const outcome = runtime.retryTask({
      reqId,
      taskId: 'query',
      planVersion: 1,
      by: 'owner',
      source,
    })
    expect(outcome).toMatchObject({ ok: false, code: 'busy' })
    expect(outcome.message).toContain(request.requestId)
    expect(runtime.repo.requestsFor(reqId)).toHaveLength(1)
  })
})

function recordQueryTask() {
  runtime.repo.recordTaskPlan({
    taskPlanId: 'plan-execution',
    requirementId: reqId,
    project: 'demo',
    planVersion: 1,
    requirementVersion: 1,
    createdAt: now,
    tasks: [
      {
        taskId: 'query',
        goal: '离线检索',
        files: ['docs/query.md'],
        acceptance: '离线可用',
        testCommand: ['node', '--version'],
        dependsOn: [],
        limits: { limitSeconds: 60, maxFailureRounds: 3 },
        authorizationSource: '',
      },
    ],
  })
  runtime.repo.recordTaskRun({
    requirementId: reqId,
    planVersion: 1,
    taskId: 'query',
    state: 'failed',
    reason: '断言不符',
    executedSeconds: 2,
    updatedAt: now,
  })
}

describe('runtime evidence consistency across storage changes', () => {
  it.each([
    { decision: 'admit', code: 'admitted', count: 1 },
    { decision: 'admit', code: 'legacy-admission', count: 2 },
    { decision: 'block', code: 'temporarily-blocked', count: 2 },
  ])(
    'reconciles an analysis retry with the prior $decision/$code decision',
    async ({ decision, code, count }) => {
      const first = await runtime.analyzeRequirement(reqId)
      expect(first.ok, first.message).toBe(true)
      expect(runtime.repo.admissionsFor(reqId)).toHaveLength(1)
      runtime.repo.db.prepare('DELETE FROM requirement_analyses WHERE req_id=?').run(reqId)
      runtime.repo.db
        .prepare('UPDATE requirement_admissions SET decision=?,code=? WHERE req_id=?')
        .run(decision, code, reqId)
      const retry = await runtime.analyzeRequirement(reqId)
      expect(retry.ok, retry.message).toBe(true)
      const decisions = runtime.repo.admissionsFor(reqId)
      expect(decisions).toHaveLength(count)
      expect(
        decisions.filter((item) => item.code === 'admitted' && item.decision === 'admit'),
      ).toHaveLength(1)
      expect(runtime.repo.getRequirement(reqId)?.status).toBe('specified')
    },
  )

  it('keeps the recorded answer version if the requirement vanishes between revision and analysis', async () => {
    openQuestion()
    const revise = runtime.revise.bind(runtime)
    vi.spyOn(runtime, 'revise').mockImplementationOnce((input) => {
      const result = revise(input)
      runtime.repo.db.prepare('DELETE FROM requirements WHERE req_id=?').run(reqId)
      return result
    })
    const result = await runtime.answerClarifications({
      reqId,
      source,
      by: 'owner',
      answer: '包含已取消订单',
    })
    expect(result).toMatchObject({ ok: false, code: 'not_found' })
    expect(runtime.repo.clarificationAnswers(reqId)).toMatchObject([
      { requirementVersion: 1, answeredVersion: 2, answer: '包含已取消订单' },
    ])
    expect(runtime.repo.requestsFor(reqId)).toEqual([])
  })

  it('reports an interrupted analysis with no supplied reason as unfinished', async () => {
    vi.spyOn(ExecutionPlan.prototype, 'executeAnalysis').mockResolvedValueOnce({
      state: 'failed',
      detail: '',
    })
    expect(await runtime.analyzeRequirement(reqId)).toMatchObject({
      ok: false,
      code: 'analysis_failed',
      message: '需求分析未完成',
    })
    expect(runtime.repo.latestAdmission(reqId)).toBeNull()
  })

  it('keeps analysis results separate from a missing requirement snapshot', async () => {
    openQuestion()
    vi.spyOn(ExecutionPlan.prototype, 'executeAnalysis').mockImplementationOnce(() => {
      runtime.repo.db.prepare('DELETE FROM requirements WHERE req_id=?').run(reqId)
      return Promise.resolve({ state: 'done', detail: '历史分析已存在' })
    })
    const result = await runtime.analyzeRequirement(reqId)
    expect(result).toMatchObject({ ok: true, requirement: null, analysis: { analysisVersion: 1 } })
    expect(runtime.repo.latestAdmission(reqId)).toBeNull()
  })

  it('rejects an unknown assumption in a historical analysis without an assumption list', () => {
    openQuestion()
    const legacy = requireValue(runtime.repo.latestAnalysis(reqId))
    Reflect.deleteProperty(legacy, 'assumptions')
    vi.spyOn(runtime.repo, 'latestAnalysis').mockReturnValueOnce(legacy)
    const result = runtime.recordAssumptionResult({
      reqId,
      assumptionId: 'AS-1',
      status: 'validated',
      evidence: '调研记录',
      by: 'owner',
    })
    expect(result).toMatchObject({ ok: false, code: 'not_found' })
    expect(result.message).toContain('没有假设 AS-1')
  })

  it('does not claim a settled stop when the stored row disappears before the response', () => {
    runtime.repo.db
      .prepare(
        `CREATE TEMP TRIGGER lose_stop AFTER UPDATE OF settled_at ON requirement_stops
       BEGIN DELETE FROM requirement_stops WHERE req_id=NEW.req_id; END`,
      )
      .run()
    expect(runtime.stop({ reqId, by: 'owner', reason: '等待核对' })).toMatchObject({
      ok: true,
      data: { settled: false, settledAt: '' },
    })
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('blocked')
  })

  it('does not restart a claimed analysis if the requirement was cancelled before recovery', () => {
    runtime.repo.recordRequest({
      requestId: 'analysis-1',
      reqId,
      project: 'demo',
      action: 'analyze',
      planVersion: 0,
      source: 'system:auto-retry:1',
      requestedBy: 'host',
      now: 'unknown-time',
    })
    expect(runtime.repo.claimNextRequest('host', now)?.requestId).toBe('analysis-1')
    runtime.cancel({ reqId, by: 'owner', reason: 'withdrawn' })
    expect(runtime.recoverInterrupted().interruptedRequests).toEqual(['analysis-1'])
    expect(runtime.autoQueueRequests()).toEqual([])
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('cancelled')
    expect(runtime.repo.requestsFor(reqId)).toMatchObject([{ state: 'failed' }])
  })

  it('refuses to retry a task delivered while the pending task list was being read', async () => {
    const analyzed = await runtime.analyzeRequirement(reqId)
    expect(analyzed.ok, analyzed.message).toBe(true)
    recordQueryTask()
    runtime.repo.recordTaskArtifact({
      requirementId: reqId,
      planVersion: 1,
      taskId: 'query',
      candidateSha256: 'd'.repeat(64),
      testEvidenceSha256: 'e'.repeat(64),
      reviewSha256: 'f'.repeat(64),
      acceptance: '离线可用',
      authorizationSource: 'system:admission',
      recordedAt: now,
      baselineCommit: 'a'.repeat(40),
    })
    vi.spyOn(runtime.repo, 'taskArtifact').mockReturnValueOnce(null)
    const outcome = runtime.retryTask({
      reqId,
      by: 'owner',
      source,
      planVersion: 1,
      taskId: 'query',
    })
    expect(outcome).toMatchObject({ ok: false, code: 'predecessor_pending' })
    expect(runtime.repo.requestsFor(reqId)).toEqual([])
    expect(runtime.repo.taskArtifacts(reqId, 1)).toHaveLength(1)
  })

  it('shows the recorded plan approval even for a legacy requirement without a source', async () => {
    runtime.repo.db.prepare("UPDATE requirements SET source='' WHERE req_id=?").run(reqId)
    recordQueryTask()
    runtime.repo.recordPlanApproval({
      requirementId: reqId,
      planVersion: 1,
      approvedBy: 'owner',
      source: 'test',
      approvedAt: now,
    })
    const summary = await runtime.impact(reqId, { explain: true })
    expect(summary).toMatchObject({ ok: true, data: { facts: { summary: { approvals: 1 } } } })
    expect(runtime.repo.requestsFor(reqId)).toEqual([])
  })
})

it('retains the real retry even when the request store returns an opaque receipt', async () => {
  const analyzed = await runtime.analyzeRequirement(reqId)
  expect(analyzed.ok, analyzed.message).toBe(true)
  recordQueryTask()
  const queue = runtime.requestOperation.bind(runtime)
  vi.spyOn(runtime, 'requestOperation').mockImplementationOnce((input) => {
    const { ok, code, message } = queue(input)
    return { ok, code, message }
  })
  expect(
    runtime.retryTask({ reqId, taskId: 'query', planVersion: 1, by: 'owner', source }),
  ).toMatchObject({ ok: true, data: { taskId: 'query' } })
  expect(runtime.repo.requestsFor(reqId)).toMatchObject([{ action: 'advance', state: 'pending' }])
})

it('keeps the requirement blocked when its original record has a missing submission source', async () => {
  runtime.repo.db.prepare("UPDATE requirements SET source='' WHERE req_id=?").run(reqId)
  const analyzed = await runtime.analyzeRequirement(reqId)
  expect(analyzed.ok, analyzed.message).toBe(true)
  const stored = requireValue(runtime.repo.getRequirement(reqId))
  expect(stored.status).toBe('blocked')
  expect(stored.blockedReason).toContain('需求来源 （空） 未获得系统准入')
  expect(runtime.repo.latestAdmission(reqId)).toBeNull()
})

it('preserves progress from stored tasks despite a missing public view projection', () => {
  recordQueryTask()
  vi.spyOn(runtime, 'requirementView').mockReturnValueOnce(null)
  const detail = runtime.requirementDetail(reqId)
  expect(detail.ok, detail.message).toBe(true)
  expect(detail.data).toMatchObject({ progress: { total: 1 } })
})
