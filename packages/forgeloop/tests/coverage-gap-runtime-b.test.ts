import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { resolveConfig, type ForgeLoopConfig, type RawConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { AWAITING_CLARIFICATION } from '../src/domain/status.js'
import { FORGELOOP_ANALYSIS_EVENT, FORGELOOP_ERROR_EVENT } from '../src/session/events.js'
import { sendOpsAlert } from '../src/runtime/ops-alerts.js'
import { OpsMonitor } from '../src/runtime/ops-monitor.js'
import { SessionOrchestrator } from '../src/runtime/orchestrator.js'
import { ReliabilityDashboard } from '../src/runtime/reliability.js'
import { requirementDetailExtras } from '../src/runtime/requirement-detail.js'
import { SessionRouting } from '../src/runtime/session-routing.js'
import { requireGit, runCommand } from '../src/runtime/workspace.js'
import {
  clarificationAnswerContext,
  inlineClarificationSource,
  latestInlineClarification,
} from '../src/runtime/clarification-answer.js'
import { installSessionSurface } from '../src/session/index.js'
import {
  registerForgeLoopProductPreset,
  registerForgeLoopSubagentPresets,
} from '../src/session/preset.js'
import { publishRecoveredAnalysis } from '../src/session/recovery.js'
import type { RecoveryRuntime } from '../src/session/recovery.js'
import { ExecutionDev } from '../src/runtime/execution-dev.js'
import { runFormalTest } from '../src/runtime/formal-test.js'
import type {
  AgentResumeRequest,
  AgentRunRequest,
  AgentRunResult,
  AgentSession,
} from '../src/runtime/agent-runner.js'
import type { Requirement, RequirementAnalysis } from '../src/domain/requirement.js'
import type { BusinessPoint } from '../src/domain/spec.js'
import type { TaskPlan } from '../src/domain/task-plan.js'
import { asyncResult, parseJsonRecord, stringFieldOf } from './support/runtime.js'

const PROJECT = 'forgeloop'
const NOW = '2026-11-03T10:00:00.000Z'
const NOW_DATE = new Date(NOW)

let dir = ''
let repository: Repository

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-gap-runtime-b-'))
  repository = new Repository(Database.open(join(dir, 'records.sqlite')))
})

afterEach(() => {
  repository.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function configOf(raw: RawConfig = {}): ForgeLoopConfig {
  return resolveConfig(
    { project: PROJECT, projectPath: dir, recordsRoot: join(dir, '.forgeloop'), ...raw },
    dir,
  )
}

function submitRequirement(reqId: string, source = 'test'): void {
  repository.submit({
    reqId,
    project: PROJECT,
    text: `需求 ${reqId}`,
    submittedBy: 'owner',
    source,
    now: NOW,
  })
}

function requirementOf(reqId: string): Requirement {
  const requirement = repository.getRequirement(reqId)
  if (!requirement) throw new Error(`缺少需求 ${reqId}`)
  return requirement
}

function requirementFixture(reqId: string, source: string): Requirement {
  return {
    reqId,
    project: PROJECT,
    status: '',
    blockedReason: '',
    versions: [],
    submittedBy: 'owner',
    source,
  }
}

describe('ops external alerts', () => {
  it('bounds a transport failure and keeps the caller abort signal', async () => {
    repository.createOpsEvent({
      eventId: 'ops-alert-signal',
      project: PROJECT,
      resourceId: 'web',
      checkId: 'monitor',
      signature: 'monitor/web/signal',
      severity: 'major',
      state: 'diagnosed',
      title: '告警信号测试',
      openedAt: NOW,
      updatedAt: NOW,
    })
    const config = configOf({
      ops: { alerts: { webhook: 'http://127.0.0.1:9/hook', timeoutSeconds: 5 } },
    })
    const controller = new AbortController()
    controller.abort(new Error('上游连接池耗尽 '.repeat(60)))

    const outcome = await sendOpsAlert({
      config,
      repo: repository,
      now: NOW_DATE,
      eventId: 'ops-alert-signal',
      severity: 'major',
      title: '页面变慢',
      impact: '用户等待',
      source: 'monitor',
      summary: '监控发现问题',
      signal: controller.signal,
    })

    expect(outcome.sent).toBe(false)
    expect(outcome.error.endsWith('…')).toBe(true)
    const observations = repository.opsObservations('ops-alert-signal')
    expect(observations).toHaveLength(1)
    expect(observations[0]?.kind).toBe('alert_error')
    const detail = parseJsonRecord(observations[0]?.detailJson ?? '{}')
    expect(stringFieldOf(detail, 'error')).toHaveLength(301)
  })
})

function monitorConfig(
  options: {
    enabled?: boolean
    heartbeat?: { url?: string; method?: string; timeoutSeconds?: number }
  } = {},
): ForgeLoopConfig {
  return configOf({
    ops: {
      enabled: true,
      resources: [{ id: 'web', kind: 'app', label: '页面' }],
      checks: [
        {
          id: 'web-health',
          resourceId: 'web',
          command: ['node', '-e', 'process.exit(0)'],
          timeoutSeconds: 5,
          severity: 'major',
        },
      ],
      monitor: {
        enabled: options.enabled ?? true,
        intervalSeconds: 60,
        providers: ['builtin'],
        processes: [],
        latency: [],
        logs: [],
        alertFiles: [],
        ...(options.heartbeat ? { heartbeat: options.heartbeat } : {}),
      },
      actions: [
        {
          id: 'restart-web',
          resourceId: 'web',
          command: ['node', '-e', 'process.exit(0)'],
          timeoutSeconds: 5,
          auto: true,
          verifyCheckId: 'web-health',
        },
      ],
      alerts: { webhook: '', timeoutSeconds: 1 },
    },
  })
}

function monitorText(issues: Array<Record<string, unknown>>, status = 'healthy'): string {
  return JSON.stringify({ status, summary: '巡检结论', issues })
}

function monitorIssue(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    key: 'web-latency',
    resource_id: 'web',
    severity: 'major',
    title: '页面响应变慢',
    impact: '用户等待',
    facts: ['健康探测超过 3 秒'],
    hypotheses: [{ statement: '连接池耗尽', confidence: 'medium' }],
    proposed_action: null,
    decision_required: true,
    fix_required: false,
    summary: '等待所有者决定',
    ...overrides,
  }
}

function monitorResult(
  request: AgentRunRequest,
  text: string,
  status: AgentRunResult['status'] = 'completed',
  reason = '',
): AgentRunResult {
  return {
    status,
    text,
    sessionId: `session-${request.role}`,
    reason,
    transcriptPath: request.transcriptPath,
    durationMs: 1,
    toolCalls: [],
  }
}

function monitorOf(
  config: ForgeLoopConfig,
  run: (request: AgentRunRequest) => Promise<AgentRunResult>,
  now: () => Date = () => NOW_DATE,
): OpsMonitor {
  return new OpsMonitor({ config, repo: repository, runner: { run }, now })
}

describe('ops active monitor', () => {
  it('does not scan or call the model when monitoring is disabled', async () => {
    const config = monitorConfig({ enabled: false })
    let calls = 0
    const monitor = monitorOf(config, (request) =>
      asyncResult(() => {
        calls += 1
        return monitorResult(request, monitorText([]))
      }),
    )

    const outcome = await monitor.scan()

    expect(outcome).toEqual({
      scanned: false,
      status: '',
      issues: 0,
      opened: 0,
      merged: 0,
      alerted: 0,
      errors: [],
    })
    expect(calls).toBe(0)
    expect(monitor.summary().enabled).toBe(false)
  })

  it('passes a live caller signal through collection, the model run and issue handling', async () => {
    const config = monitorConfig()
    const requests: AgentRunRequest[] = []
    const monitor = monitorOf(config, (request) =>
      asyncResult(() => {
        requests.push(request)
        return monitorResult(request, monitorText([monitorIssue()], 'degraded'))
      }),
    )
    const controller = new AbortController()

    const outcome = await monitor.scan(controller.signal)

    expect(requests[0]?.signal).toBe(controller.signal)
    expect(outcome.scanned).toBe(true)
    expect(outcome.status).toBe('degraded')
    expect(outcome.opened).toBe(1)
    expect(outcome.alerted).toBe(0)
    expect(outcome.errors).toEqual([])
    const event = repository.findActiveOpsEvent(PROJECT, 'monitor/web/web-latency')
    expect(event?.checkId).toBe('monitor')
    expect(event?.state).toBe('awaiting_decision')
    const observations = repository.opsObservations(event?.eventId ?? '')
    expect(observations.map((item) => item.kind)).toEqual(
      expect.arrayContaining(['monitor', 'decision_required']),
    )
  })

  it('records a failed model run without a reason using its status', async () => {
    const config = monitorConfig()
    const monitor = monitorOf(config, (request) =>
      asyncResult(() => monitorResult(request, '', 'error', '')),
    )

    const outcome = await monitor.scan()

    expect(outcome.scanned).toBe(true)
    expect(outcome.status).toBe('error')
    expect(outcome.errors).toEqual(['主动监控未完成：error'])
    expect(monitor.summary().status).toBe('error')
  })

  it('bounds an overlong monitor failure summary', async () => {
    const config = monitorConfig()
    const monitor = monitorOf(config, (request) =>
      asyncResult(() => monitorResult(request, '', 'error', '故障 '.repeat(400))),
    )

    const outcome = await monitor.scan()

    expect(outcome.scanned).toBe(true)
    expect(outcome.status).toBe('error')
    const summary = monitor.summary()
    expect(summary.summary.endsWith('…')).toBe(true)
    expect(summary.summary).toHaveLength(301)
    expect(summary.error.endsWith('…')).toBe(true)
  })

  it('derives incomplete and stale statuses from recorded scan metadata', () =>
    asyncResult(() => {
      const monitor = monitorOf(monitorConfig(), (request) =>
        asyncResult(() => monitorResult(request, monitorText([]))),
      )

      repository.setMeta(
        'ops_monitor_last',
        JSON.stringify({ at: NOW, status: '', collection: { errors: ['日志不可读'] } }),
      )
      expect(monitor.summary()).toMatchObject({
        status: 'incomplete',
        collection: { complete: false, errors: ['日志不可读'] },
        error: '采集不完整：日志不可读',
      })

      repository.setMeta(
        'ops_monitor_last',
        JSON.stringify({ at: '2026-11-03T07:00:00.000Z', status: 'incomplete' }),
      )
      expect(monitor.summary()).toMatchObject({
        status: 'stale',
        freshness: { stale: true },
      })
      expect(monitor.summary().error).toContain('最近一次监控扫描已过期')

      repository.setMeta(
        'ops_monitor_last',
        JSON.stringify({ at: '2026-11-03T07:00:00.000Z', status: '' }),
      )
      expect(monitor.summary()).toMatchObject({ status: 'stale', freshness: { stale: true } })

      repository.setMeta(
        'ops_monitor_last',
        JSON.stringify({
          at: '2026-11-03T07:00:00.000Z',
          status: 'degraded',
          error: '模型给出降级原因',
        }),
      )
      expect(monitor.summary()).toMatchObject({
        status: 'degraded',
        error: '模型给出降级原因',
        freshness: { stale: true },
      })
    }))
})

const requirement: Requirement = {
  reqId: 'req-route',
  project: PROJECT,
  status: 'specified',
  blockedReason: '',
  versions: [
    {
      version: 1,
      text: '把新需求交给最合适的研发会话',
      createdAt: NOW,
      revisedBy: 'owner',
      source: 'dsh-session:owner',
    },
  ],
  submittedBy: 'owner',
  source: 'dsh-session:owner',
}

const analysis: RequirementAnalysis = {
  analysisVersion: 1,
  requirementVersion: 1,
  goal: '新需求走既有研发会话',
  scenarios: ['会话空闲时直接执行'],
  acceptanceCriteria: ['需求与会话 ID 绑定'],
  clarifications: [],
  createdAt: NOW,
}

function orchestratorOf(
  run: (request: AgentRunRequest) => Promise<AgentRunResult>,
): SessionOrchestrator {
  return new SessionOrchestrator({
    config: configOf({ agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 } }),
    repo: repository,
    run,
  })
}

function routeResult(
  text: string,
  status: AgentRunResult['status'] = 'completed',
  reason = '',
): (request: AgentRunRequest) => Promise<AgentRunResult> {
  return (request) =>
    asyncResult(() => ({
      status,
      text,
      sessionId: 'session-orchestrator',
      reason,
      transcriptPath: request.transcriptPath,
      durationMs: 1,
      toolCalls: [],
    }))
}

function withReusableSession(sessionId: string): void {
  const workspace = join(dir, sessionId)
  mkdirSync(join(workspace, '.git'), { recursive: true })
  repository.upsertDevSession({ sessionId, project: PROJECT, workspace, now: NOW })
}

describe('session orchestrator fallbacks', () => {
  it('falls back with the model status when a failed run has no reason', async () => {
    withReusableSession('session-a')
    const choice = await orchestratorOf(routeResult('', 'error')).choose({
      requirement,
      analysis,
      signal: new AbortController().signal,
    })

    expect(choice).toMatchObject({
      sessionId: null,
      reason: '主控 Agent 未取得可用路由（error）；新建研发会话',
      source: 'fallback',
    })
  })

  it('treats a non-object model answer as no selection and uses the default reason', async () => {
    withReusableSession('session-a')
    const choice = await orchestratorOf(routeResult('[]')).choose({
      requirement,
      analysis,
      signal: new AbortController().signal,
    })

    expect(choice).toEqual({
      sessionId: null,
      reason: '主控 Agent 判断没有合适会话；新建研发会话',
      source: 'model',
      alternatives: [],
    })
  })

  it('reuses the chosen session with the default reason when the model gives none', async () => {
    withReusableSession('session-a')
    const choice = await orchestratorOf(
      routeResult(JSON.stringify({ session_id: 'session-a', reason: 7 })),
    ).choose({ requirement, analysis, signal: new AbortController().signal })

    expect(choice).toEqual({
      sessionId: 'session-a',
      reason: '主控 Agent 选择复用该研发会话',
      source: 'model',
      alternatives: [],
    })
  })
})

function recordVerification(reqId: string, at: string, report: unknown): void {
  repository.recordVerification({
    requirementId: reqId,
    planVersion: 1,
    candidateSha256: `candidate-${reqId}-${at}`,
    requirementVersion: 1,
    workspaceSha256: 'workspace',
    verdict: 'pass',
    reportJson: JSON.stringify(report),
    reportPath: 'report.json',
    reportSha256: 'sha',
    evidenceDir: 'evidence',
    sessionId: 'session',
    verifiedAt: at,
  })
}

function recordRequest(reqId: string, source: string, at: string): void {
  repository.recordRequest({
    requestId: `request-${reqId}-${at}`,
    reqId,
    project: PROJECT,
    planVersion: 1,
    action: 'advance',
    requestedBy: 'system',
    source,
    now: at,
  })
}

describe('reliability dashboard window facts', () => {
  function seed(): void {
    for (const reqId of ['req-now', 'req-prev', 'req-old']) submitRequirement(reqId)
    recordVerification('req-now', '2026-10-20T00:00:00.000Z', {
      scenarios: [
        { status: 'pass', commands: ['node -e 0'] },
        { status: 'fail', commands: [] },
      ],
    })
    recordVerification('req-prev', '2026-09-20T00:00:00.000Z', {
      scenarios: [{ status: 'pass', commands: ['node -e 0'] }],
    })
    recordVerification('req-old', '2026-08-01T00:00:00.000Z', {
      scenarios: [{ status: 'fail', commands: [] }],
    })
    recordRequest('req-now', 'auto-advance', '2026-10-20T00:00:00.000Z')
    recordRequest('req-old', 'manual', '2026-10-21T00:00:00.000Z')
    recordRequest('req-prev', 'auto-retry', '2026-09-20T00:00:00.000Z')
    recordRequest('req-old', 'auto-advance', '2026-08-01T00:00:00.000Z')
    repository.recordFailureRound('req-now', {
      roundId: 'round-1',
      stage: 'verification',
      summary: '验证失败',
      occurredAt: '2026-10-20T00:00:00.000Z',
    })
    repository.recordFailureRound('req-now', {
      roundId: 'round-2',
      stage: 'formal_test',
      summary: '测试失败',
      occurredAt: '2026-10-21T00:00:00.000Z',
    })
    repository.recordFailureRound('req-now', {
      roundId: 'round-3',
      stage: 'verification',
      summary: '再次验证失败',
      occurredAt: '2026-10-22T00:00:00.000Z',
    })
    repository.recordFailureRound('req-prev', {
      roundId: 'round-4',
      stage: 'user_acceptance',
      summary: '上次验收失败',
      occurredAt: '2026-09-20T00:00:00.000Z',
    })
  }

  function dashboard(): ReliabilityDashboard {
    return new ReliabilityDashboard({
      repository,
      project: PROJECT,
      projectPath: dir,
      now: () => NOW_DATE,
      currentHead: () => asyncResult(() => null),
    })
  }

  it('counts scenario coverage and dispatch requests in the current and previous windows', async () => {
    seed()
    const report = await dashboard().report('30d')

    expect(report.scenarioCoverage).toEqual([
      { key: 'scenarios.total', current: 2, previous: 1 },
      { key: 'scenarios.passed', current: 1, previous: 1 },
      { key: 'scenarios.executed', current: 1, previous: 1 },
      { key: 'scenarios.attempts', current: 1, previous: 1 },
      { key: 'scenarios.counterexample', current: null, previous: null },
    ])
    expect(report.dispatch).toEqual([
      { key: 'requests.total', current: 2, previous: 1 },
      { key: 'requests.autoAdvance', current: 1, previous: 0 },
      { key: 'requests.autoRetry', current: 0, previous: 1 },
      { key: 'requests.failed', current: 0, previous: 0 },
      { key: 'stops.resumed', current: 0, previous: 0 },
      { key: 'dispatch.wait', current: null, previous: null },
      { key: 'dispatch.earlyRequeue', current: null, previous: null },
      { key: 'dispatch.duplicate', current: null, previous: null },
      { key: 'dispatch.retryExhausted', current: null, previous: null },
    ])
    expect(report.failureStages).toEqual([
      { stage: 'verification', current: 2, previous: 0 },
      { stage: 'formal_test', current: 1, previous: 0 },
      { stage: 'user_acceptance', current: 0, previous: 1 },
    ])
  })

  it('keeps previous counts at zero when the window has no previous range', async () => {
    seed()
    const report = await dashboard().report('all')

    expect(report.window.from).toBeNull()
    expect(report.scenarioCoverage[0]).toEqual({
      key: 'scenarios.total',
      current: 4,
      previous: 0,
    })
    expect(report.dispatch[0]).toEqual({ key: 'requests.total', current: 3, previous: 0 })
    expect(report.failureStages.length).toBeGreaterThan(0)
    for (const stage of report.failureStages) expect(stage.previous).toBe(0)
  })
})

function businessPointOf(id: string): BusinessPoint {
  return {
    id,
    basis: 'user_requirement',
    source: '用户原文',
    actor: '店长',
    trigger: '打开列表',
    behavior: '按状态筛选',
    rules: ['只有店长可以筛选'],
    exceptions: { status: 'assessed', items: ['支付回调延迟时订单保持待确认'], reason: '' },
  }
}

function analysisOf(reqId: string, version: number): RequirementAnalysis & { reqId: string } {
  return {
    reqId,
    analysisVersion: version,
    requirementVersion: 1,
    goal: `目标 ${reqId}`,
    scenarios: ['场景'],
    acceptanceCriteria: ['验收'],
    clarifications: [],
    businessPoints: [businessPointOf('BP-1')],
    acceptanceItems: [
      {
        id: 'AC-1',
        pointIds: ['BP-1'],
        given: '列表存在订单',
        when: '筛选',
        then: '只显示目标订单',
      },
    ],
    createdAt: NOW,
  }
}

function taskPlanOf(reqId: string): TaskPlan {
  return {
    taskPlanId: `plan-${reqId}`,
    requirementId: reqId,
    project: PROJECT,
    planVersion: 1,
    requirementVersion: 1,
    createdAt: NOW,
    tasks: [
      {
        taskId: 't1',
        goal: '目标',
        files: ['docs/a.md'],
        covers: ['BP-1'],
        acceptance: '完成',
        testCommand: ['node', '-e', '0'],
        dependsOn: [],
        limits: { limitSeconds: 60, maxFailureRounds: 2 },
        authorizationSource: '',
      },
    ],
  }
}

function planReviewReport(valid: boolean): string {
  if (!valid) return JSON.stringify({ verdict: 'pass' })
  return JSON.stringify({
    verdict: 'pass',
    blocking: [],
    findings: [],
    summary: '评审通过',
    verification_plan: [
      {
        scenario: '场景',
        acceptance_criterion: 'AC-1',
        method: '手动验证',
        required: true,
      },
    ],
  })
}

function recordPlanReview(reqId: string, valid: boolean): void {
  repository.recordPlanReview({
    requirementId: reqId,
    planVersion: 1,
    requirementVersion: 1,
    planSha256: 'plan-sha',
    verdict: 'pass',
    reportJson: planReviewReport(valid),
    reportPath: 'review.json',
    reportSha256: 'review-sha',
    sessionId: 'session-review',
    reviewedAt: NOW,
  })
}

describe('requirement detail extras', () => {
  it('returns empty analysis-derived sections for a requirement without analyses', () => {
    submitRequirement('req-empty')
    const extras = requirementDetailExtras(repository, 'req-empty')

    expect(extras.analysisHistory).toEqual([])
    expect(extras.traceability).toEqual([])
    expect(extras.verificationTraceability).toEqual([])
    expect(extras.specCheck).toBeNull()
    expect(extras.stageGaps).toEqual([])
    expect(extras.changeImpactHistory).toEqual([])
  })

  it('builds traceability from the latest plan and tolerates missing or malformed reviews', () => {
    submitRequirement('req-one')
    repository.recordAnalysis(analysisOf('req-one', 1))
    const withoutPlan = requirementDetailExtras(repository, 'req-one')
    expect(withoutPlan.analysisHistory).toHaveLength(1)
    expect(withoutPlan.traceability[0]?.uncoveredAcceptance).toEqual(['AC-1'])
    expect(withoutPlan.traceability[0]?.taskIds).toEqual([])
    expect(withoutPlan.verificationTraceability).toEqual([])

    submitRequirement('req-plan')
    repository.recordAnalysis(analysisOf('req-plan', 1))
    repository.recordTaskPlan(taskPlanOf('req-plan'))
    const withPlan = requirementDetailExtras(repository, 'req-plan')
    expect(withPlan.traceability.length).toBeGreaterThan(0)
    expect(withPlan.traceability[0]?.taskIds).toEqual(['t1'])
    expect(withPlan.verificationTraceability).toEqual([])

    submitRequirement('req-review')
    repository.recordAnalysis(analysisOf('req-review', 1))
    repository.recordTaskPlan(taskPlanOf('req-review'))
    recordPlanReview('req-review', true)
    const withReview = requirementDetailExtras(repository, 'req-review')
    expect(withReview.verificationTraceability.length).toBeGreaterThan(0)

    submitRequirement('req-bad-review')
    repository.recordAnalysis(analysisOf('req-bad-review', 1))
    repository.recordTaskPlan(taskPlanOf('req-bad-review'))
    recordPlanReview('req-bad-review', false)
    expect(requirementDetailExtras(repository, 'req-bad-review').verificationTraceability).toEqual(
      [],
    )
  })

  it('keeps both analyses of a revised requirement for the change diff', () => {
    submitRequirement('req-two')
    repository.recordAnalysis(analysisOf('req-two', 1))
    const second = analysisOf('req-two', 2)
    repository.recordAnalysis({
      ...second,
      goal: '修订后的目标',
      businessPoints: [
        ...(second.businessPoints ?? []),
        { ...businessPointOf('BP-1'), id: 'BP-2' },
      ],
    })

    const extras = requirementDetailExtras(repository, 'req-two')
    expect(extras.analysisHistory.map((item) => item.analysisVersion)).toEqual([1, 2])
    expect(extras.specChanges.addedPoints).toContain('BP-2')
    expect(extras.changeImpact).not.toBe('invalid')
  })
})

describe('session routing', () => {
  it('reports a host that loses its resume entry instead of pretending to restore', async () => {
    const session: AgentSession = {
      sessionId: 'session-routed',
      send: () =>
        asyncResult(() => ({
          status: 'completed',
          text: '',
          sessionId: 'session-routed',
          reason: '',
          transcriptPath: '',
          durationMs: 1,
          toolCalls: [],
        })),
      close: () => asyncResult(() => undefined),
    }
    const runner: {
      run: (request: AgentRunRequest) => Promise<AgentRunResult>
      resume?: (request: AgentResumeRequest) => Promise<AgentSession>
    } = {
      run: () =>
        asyncResult(() => ({
          status: 'completed',
          text: '',
          sessionId: 'session-routed',
          reason: '',
          transcriptPath: '',
          durationMs: 1,
          toolCalls: [],
        })),
      resume: () => asyncResult(() => session),
    }
    const workspace = join(dir, 'routed-workspace')
    repository.upsertDevSession({
      sessionId: 'session-routed',
      project: PROJECT,
      workspace,
      now: NOW,
    })
    repository.bindRequirementDevSession({
      reqId: 'req-routed',
      requirementVersion: 1,
      sessionId: 'session-routed',
      workspace,
      baselineCommit: 'baseline',
      snapshotCommit: 'snapshot',
      selectedBy: 'owner',
      reason: '复用会话',
      now: NOW,
    })
    const config = configOf({ agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 } })
    const executionDev = new ExecutionDev({
      config,
      repo: repository,
      now: () => NOW,
      recordRun: () => undefined,
      previousTaskFailure: () => '',
      formalTest: runFormalTest,
      existingPackages: () => [],
      ctx: {},
      authorizedPlan: (plan) => plan,
      applyDiffFile: () => asyncResult(() => ({ ok: true, detail: '' })),
    })
    executionDev.workspaceStatus = () =>
      asyncResult(() => ({ exists: true, clean: true, head: '' }))
    const routing = new SessionRouting({
      config,
      repo: repository,
      now: () => NOW,
      runner,
      openAgent: () => asyncResult(() => session),
      executionDev,
    })
    delete runner.resume

    const outcome = await routing.devSessions.acquire({
      reqId: 'req-routed',
      requirementVersion: 1,
      selectedSessionId: 'session-routed',
      selectionReason: '复用会话',
      selectedBy: 'owner',
      requestId: 'request-routed',
      signal: new AbortController().signal,
    })

    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.state).toBe('unavailable')
      expect(outcome.detail).toContain('宿主不支持恢复研发会话')
    }
    expect(routing.devSessions.liveSession('session-routed')).toBeUndefined()
  })
})

describe('workspace command edge cases', () => {
  it('drops stderr from a command that exits successfully', async () => {
    const result = await runCommand('node', ['-e', 'process.stderr.write("warn")'], dir)
    expect(result).toEqual({ code: 0, stdout: '', stderr: '' })
  })

  it('reports the output limit even when the command ignores termination and keeps writing', async () => {
    const result = await runCommand(
      'node',
      [
        '-e',
        [
          'process.on("SIGTERM", () => {})',
          'process.stdout.write(Buffer.alloc(40 * 1024 * 1024))',
          'setTimeout(() => process.stdout.write(Buffer.alloc(40 * 1024 * 1024)), 50)',
          'setTimeout(() => process.stdout.write(Buffer.alloc(1024 * 1024), () => process.exit(0)), 200)',
        ].join(';'),
      ],
      dir,
      20_000,
    )
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('命令输出超过')
  })

  it('reports a git failure from stdout when git writes nothing to stderr', async () => {
    const project = join(dir, 'git-project')
    mkdirSync(project)
    execFileSync('git', ['init', '-q'], { cwd: project })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: project })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: project })
    writeFileSync(join(project, 'a.txt'), 'a\n')
    execFileSync('git', ['add', '-A'], { cwd: project })
    execFileSync('git', ['commit', '-qm', 'base'], { cwd: project })
    writeFileSync(join(project, 'a.txt'), 'b\n')

    await expect(requireGit(project, ['diff', '--exit-code'])).rejects.toThrow(
      /git diff --exit-code 失败：[\s\S]*\+b/,
    )
  })
})

describe('clarification answers', () => {
  it('reports no clarification when the version matches but nothing is open', () => {
    submitRequirement('req-open')
    repository.setStatus('req-open', AWAITING_CLARIFICATION)
    repository.recordAnalysis(analysisOf('req-open', 1))

    const context = clarificationAnswerContext({ repository, reqId: 'req-open' })

    expect(context).toEqual({
      ok: false,
      code: 'no_clarification',
      message: '需求 req-open 没有与当前版本对应的待澄清项',
    })
  })

  it('returns the newest inline answer and tolerates a missing question text', () => {
    const source = inlineClarificationSource('session-inline')
    submitRequirement('req-inline-a', source)
    submitRequirement('req-inline-b', source)
    repository.recordClarificationAnswer({
      reqId: 'req-inline-a',
      analysisVersion: 1,
      requirementVersion: 1,
      answeredVersion: 1,
      questionId: 'Q1-1',
      answer: '旧回答',
      source,
      answeredAt: '2026-11-01T00:00:00.000Z',
    })
    repository.recordClarificationAnswer({
      reqId: 'req-inline-b',
      analysisVersion: 1,
      requirementVersion: 1,
      answeredVersion: 2,
      questionId: 'Q1-2',
      answer: '新回答',
      source,
      answeredAt: '2026-11-01T00:00:00.000Z',
    })

    const latest = latestInlineClarification(
      repository,
      [requirementOf('req-inline-a'), requirementOf('req-inline-b')],
      'session-inline',
    )

    expect(latest).toEqual({
      reqId: 'req-inline-b',
      questionId: 'Q1-2',
      requirementVersion: 1,
      question: '',
      answer: '新回答',
    })
  })
})

describe('session preset disposal', () => {
  it('disposes every subagent preset even when a disposer fails', async () => {
    const registered: string[] = []
    let disposed = 0
    const result = await registerForgeLoopSubagentPresets({
      agentPresets: {
        register: (definition: { id: string }) =>
          asyncResult(() => {
            registered.push(definition.id)
            return () =>
              asyncResult(() => {
                disposed += 1
                throw new Error(`释放 ${definition.id} 失败`)
              })
          }),
      },
    })

    expect(result.ok).toBe(true)
    await expect(result.dispose?.()).resolves.toBeUndefined()
    expect(registered).toHaveLength(5)
    expect(disposed).toBe(5)
  })

  it('registers only the product preset and disposes it', async () => {
    const registered: string[] = []
    let disposed = 0
    const result = await registerForgeLoopProductPreset({
      agentPresets: {
        register: (definition: { id: string }) =>
          asyncResult(() => {
            registered.push(definition.id)
            return () =>
              asyncResult(() => {
                disposed += 1
              })
          }),
      },
    })

    expect(result.ok).toBe(true)
    expect(registered).toEqual(['forgeloop-product'])
    await result.dispose?.()
    expect(disposed).toBe(1)
  })
})

describe('session surface disposal', () => {
  it('releases failing presets and tolerates a non-function disposer', async () => {
    let calls = 0
    const surface = installSessionSurface(
      {
        on: () => () => undefined,
        agentPresets: {
          register: () =>
            asyncResult(() => {
              calls += 1
              if (calls === 1) return undefined
              return () =>
                asyncResult(() => {
                  throw new Error('preset 释放失败')
                })
            }),
        },
      },
      { log: () => undefined },
    )

    expect((await surface.ready).ok).toBe(true)
    await expect(surface.dispose()).resolves.toBeUndefined()
    expect(calls).toBe(6)
  })

  it('releases a registration that completes after the surface was disposed', async () => {
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let calls = 0
    const surface = installSessionSurface(
      {
        on: () => () => undefined,
        agentPresets: {
          register: async () => {
            calls += 1
            if (calls === 1) {
              await gate
              return undefined
            }
            return () => asyncResult(() => undefined)
          },
        },
      },
      { log: () => undefined },
    )

    const disposing = surface.dispose()
    release?.()
    await expect(disposing).resolves.toBeUndefined()
  })

  it('stays disposable when a late preset release fails with an unprintable reason', async () => {
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    class UnprintableError extends Error {
      override toString(): string {
        throw new Error('unprintable preset failure')
      }
    }
    const unprintable = new UnprintableError()
    const surface = installSessionSurface(
      {
        on: () => () => undefined,
        agentPresets: {
          register: async () => {
            await gate
            return () =>
              asyncResult(() => {
                throw unprintable
              })
          },
        },
      },
      { log: () => undefined },
    )

    const disposing = surface.dispose()
    release?.()

    await expect(disposing).resolves.toBeUndefined()
  })
})

describe('session recovery publishing', () => {
  it('publishes the recovered analysis and releases the owned parent session', async () => {
    const appended: Array<{ type: string; data: Record<string, unknown> }> = []
    const session = {
      append(type: string, data: Record<string, unknown>) {
        appended.push({ type, data })
      },
    }
    let disposed = 0
    const ctx: Record<string, unknown> = {
      agents: {
        get: () => undefined,
        resume: () =>
          asyncResult(() => ({
            agent: { session },
            dispose: () =>
              asyncResult(() => {
                disposed += 1
                throw new Error('释放失败')
              }),
          })),
      },
      sessionQuery: {
        observeSession: (sessionId: string) =>
          asyncResult(() => ({
            header: { id: sessionId },
            dispose: () => asyncResult(() => undefined),
          })),
      },
    }
    const runtime: RecoveryRuntime = {
      repo: { latestAnalysis: () => analysisOf('req-recover', 1) },
      now: () => NOW,
    }
    const requirement = requirementFixture('req-recover', 'dsh-session:session-parent:msg-1')

    await publishRecoveredAnalysis(ctx, runtime, requirement, {
      state: 'done',
      detail: '分析完成',
    })

    expect(appended).toHaveLength(1)
    expect(appended[0]?.type).toBe(FORGELOOP_ANALYSIS_EVENT)
    expect(appended[0]?.data).toMatchObject({ reqId: 'req-recover', analysisVersion: 1 })
    expect(disposed).toBe(1)
  })

  it('publishes a recovery failure and skips requirements without a parent session', async () => {
    const appended: Array<{ type: string; data: Record<string, unknown> }> = []
    const session = {
      append(type: string, data: Record<string, unknown>) {
        appended.push({ type, data })
      },
    }
    const ctx: Record<string, unknown> = {
      agents: { get: () => ({ session }) },
    }
    const runtime: RecoveryRuntime = {
      repo: { latestAnalysis: () => null },
      now: () => NOW,
    }

    await publishRecoveredAnalysis(
      ctx,
      runtime,
      requirementFixture('req-failed', 'dsh-session:session-parent:msg-2'),
      { state: 'failed', detail: '分析失败' },
    )
    expect(appended).toHaveLength(1)
    expect(appended[0]?.type).toBe(FORGELOOP_ERROR_EVENT)
    expect(appended[0]?.data).toMatchObject({ reqId: 'req-failed', message: '分析失败' })

    await publishRecoveredAnalysis(ctx, runtime, requirementFixture('req-no-parent', 'test'), {
      state: 'failed',
      detail: '分析失败',
    })
    expect(appended).toHaveLength(1)
  })

  it('publishes nothing when the done outcome has no stored analysis', async () => {
    const appended: Array<{ type: string; data: Record<string, unknown> }> = []
    const session = {
      append(type: string, data: Record<string, unknown>) {
        appended.push({ type, data })
      },
    }
    const ctx: Record<string, unknown> = { agents: { get: () => ({ session }) } }

    await publishRecoveredAnalysis(
      ctx,
      { repo: { latestAnalysis: () => null }, now: () => NOW },
      requirementFixture('req-done-empty', 'dsh-session:session-parent:msg-3'),
      { state: 'done', detail: '分析完成' },
    )

    expect(appended).toEqual([])
  })
})
