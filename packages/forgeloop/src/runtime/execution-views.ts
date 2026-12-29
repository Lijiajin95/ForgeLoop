import { asRecord } from '../domain/json.js'
import { readFileSync } from 'node:fs'
import type { Repository, ServiceRequestRecord } from '../records/repository.js'
import type { TaskPlan } from '../domain/task-plan.js'
import { ACTION_ANALYZE, ANALYSIS_FAILED, CANCELLED, TASK_RUN_DELIVERED } from '../domain/status.js'
import type { AnalysisAttempt } from '../domain/analysis.js'
import { parseTaskExecution } from './task-execution.js'
import { parseFormalTestHeader } from './service-helpers.js'
import type { Requirement, RequirementAnalysis } from '../domain/requirement.js'
import { planCommit, readTaskPlan, requirementTitle } from './board.js'
import { analysisRetryNotBefore } from './analysis-queue.js'
import { parseVerificationReport } from '../domain/verification.js'

/** 尚未收口的部署意图：用于交付阶段的「已核对 / 待核对」计数。 */
const DEPLOYMENT_PENDING_STATES: ReadonlySet<string> = new Set([
  'ready',
  'applying',
  'applied_pending_verify',
  'verifying',
  'rolling_back',
  'recovery_unknown',
])

export interface SessionVerificationView {
  readonly verdict: string
  readonly summary: string
  readonly blocking: readonly string[]
  readonly candidateSha256: string
  readonly verifiedAt: string
}

export interface SessionDeploymentView {
  readonly verified: number
  readonly pending: number
  readonly latest: {
    readonly intentId: string
    readonly targetId: string
    readonly state: string
    readonly artifactSha256: string
    readonly updatedAt: string
  }
}

export function loadExecutionPage(
  input: { offset?: number | undefined; limit?: number | undefined },
  devPath: string,
  hasDev: boolean,
): ReturnType<typeof parseTaskExecution> {
  if (!hasDev) {
    return {
      events: [],
      total: 0,
      offset: input.offset ?? 0,
      limit: input.limit ?? 100,
      truncated: false,
      stepCount: 0,
      startedAt: '',
      lastActivity: '',
      sessionIds: [],
    }
  }
  return parseTaskExecution(readFileSync(devPath, 'utf8'), {
    offset: input.offset,
    limit: input.limit,
  })
}

export function buildExecutionAttempts(input: {
  plan: TaskPlan
  task: { taskId: string }
  run: ReturnType<Repository['taskRuns']>[number] | null
  artifact: ReturnType<Repository['taskArtifact']>
  page: ReturnType<typeof parseTaskExecution>
  hasDev: boolean
  sessionId: string
  rounds: ReturnType<Repository['failureRounds']>
}): Array<Record<string, unknown>> {
  const { run, artifact, page, hasDev, sessionId, rounds } = input
  return [
    {
      attemptId: sessionId ? `session:${sessionId}` : 'recent-recording',
      label: '最近一次执行记录',
      state: run?.state ?? (artifact ? TASK_RUN_DELIVERED : 'pending'),
      sessionId,
      startedAt: page.startedAt,
      lastActivity: page.lastActivity || (run?.updatedAt ?? ''),
      eventTotal: page.total,
      available: hasDev && page.total > 0,
      reason: hasDev
        ? page.total > 0
          ? ''
          : '执行记录文件存在，但没有可公开事件'
        : '没有找到该任务的执行记录文件 dev.jsonl',
    },
    ...rounds.map((round) => ({
      attemptId: `round:${round.roundId}`,
      label: `失败轮次 ${round.roundId}`,
      state: 'failed',
      sessionId: '',
      startedAt: '',
      lastActivity: round.occurredAt,
      eventTotal: 0,
      available: false,
      reason: '历史失败轮次只保留摘要；该次独立执行记录未单独保留，不能伪造会话事件',
      stage: round.stage,
      summary: round.summary,
    })),
  ]
}

export function buildExecutionTest(input: {
  task: { testCommand: readonly string[] }
  testLog: string
  testLogPath: string
  testHeader: ReturnType<typeof parseFormalTestHeader>
  testLogTail: string
}): Record<string, unknown> {
  const { task, testLog, testLogPath, testHeader, testLogTail } = input
  return {
    command: task.testCommand,
    path: testLogPath,
    available: testLog.length > 0,
    bytes: Buffer.byteLength(testLog, 'utf8'),
    startedAt: testHeader.startedAt,
    durationMs: testHeader.durationMs,
    timedOut: testHeader.timedOut,
    aborted: testHeader.aborted,
    exitCode: testHeader.exitCode,
    tail: testLogTail,
    truncated: testLog.length > testLogTail.length,
  }
}

export function buildExecutionStages(input: {
  run: ReturnType<Repository['taskRuns']>[number] | null
  artifact: ReturnType<Repository['taskArtifact']>
  page: ReturnType<typeof parseTaskExecution>
  sessionId: string
  review: unknown
  reviewSession: string
  evidence: ReturnType<Repository['evidence']>
  reviewPath: string
  testLog: string
  testLogPath: string
  testHeader: ReturnType<typeof parseFormalTestHeader>
}): Array<Record<string, unknown>> {
  const { run, artifact, page, sessionId, review, reviewSession, evidence } = input
  const { reviewPath, testLog, testLogPath, testHeader } = input
  const reviewRecord = asRecord(review)
  return [
    {
      id: 'dev',
      label: '开发执行',
      state: run?.state ?? (artifact ? TASK_RUN_DELIVERED : 'pending'),
      sessionId,
      startedAt: page.startedAt,
      lastActivity: page.lastActivity || (run?.updatedAt ?? ''),
      total: page.total,
      stepCount: page.stepCount,
    },
    {
      id: 'review',
      label: '独立审查',
      available: review !== null,
      sessionId: reviewSession,
      recordedAt: evidence?.recordedAt ?? '',
      verdict:
        reviewRecord && typeof reviewRecord['verdict'] === 'string' ? reviewRecord['verdict'] : '',
      path: reviewPath,
    },
    {
      id: 'formal_test',
      label: '正式测试',
      available: testLog.length > 0,
      startedAt: testHeader.startedAt,
      durationMs: testHeader.durationMs,
      exitCode: testHeader.exitCode,
      path: testLogPath,
      bytes: Buffer.byteLength(testLog, 'utf8'),
    },
    {
      id: 'delivery',
      label: '交付',
      delivered: artifact !== null,
      recordedAt: artifact?.recordedAt ?? '',
      candidateSha256: artifact?.candidateSha256 ?? '',
    },
  ]
}

type AnalysisPhase =
  | 'waiting'
  | 'queued'
  | 'analyzing'
  | 'awaiting_retry'
  | 'retry_queued'
  | 'retrying'
  | 'blocked_dependency'
  | 'failed'
  | 'awaiting_clarification'
  | 'ready'
  | 'stopped'
  | 'cancelled'

type AnalysisProgressAttempt = Pick<
  AnalysisAttempt,
  'attempt' | 'kind' | 'outcome' | 'detail' | 'createdAt' | 'failureKind'
>

function analysisForVersion(
  analysis: RequirementAnalysis | null,
  version: number,
): RequirementAnalysis | null {
  return analysis?.requirementVersion === version ? analysis : null
}

function unfinishedAnalysisProgress(
  requirement: Requirement,
  attempts: readonly AnalysisAttempt[],
  running: boolean,
  queued: boolean,
): Pick<AnalysisProgressView, 'phase' | 'activeAttempt' | 'retryNotBefore' | 'reason'> {
  const lastAttempt = attempts.at(-1)
  const failed = lastAttempt?.outcome === 'failed'
  const retry = failed || requirement.status === ANALYSIS_FAILED
  const reason = failed ? lastAttempt.detail : requirement.blockedReason
  const base = { activeAttempt: null, retryNotBefore: null, reason }
  if (running) {
    return {
      ...base,
      phase: retry ? 'retrying' : 'analyzing',
      activeAttempt: (lastAttempt?.attempt ?? 0) + 1,
    }
  }
  if (queued) return { ...base, phase: retry ? 'retry_queued' : 'queued' }
  if (requirement.status !== ANALYSIS_FAILED) return { ...base, phase: 'waiting' }
  const notBefore = analysisRetryNotBefore(attempts)
  if (notBefore === null) return { ...base, phase: 'failed' }
  return {
    ...base,
    phase: 'awaiting_retry',
    retryNotBefore: notBefore ? new Date(notBefore).toISOString() : null,
  }
}

export interface AnalysisProgressView {
  readonly requirementVersion: number
  readonly phase: AnalysisPhase
  readonly activeAttempt: number | null
  readonly retryNotBefore: string | null
  readonly reason: string
  readonly attemptCount: number
  readonly attempts: readonly AnalysisProgressAttempt[]
}

export function analysisProgressView(
  repository: Repository,
  requirement: Requirement,
  running: boolean,
  queued: boolean,
): AnalysisProgressView {
  const { reqId, status, versions } = requirement
  const requirementVersion = versions.length
  const attempts = repository.analysisAttempts(reqId, requirementVersion)
  const base = {
    requirementVersion,
    activeAttempt: null,
    retryNotBefore: null,
    reason: '',
    attemptCount: attempts.length,
    attempts: attempts
      .slice(-12)
      .map(({ attempt, kind, outcome, detail, createdAt, failureKind = '' }) => ({
        attempt,
        kind,
        outcome,
        detail,
        createdAt,
        failureKind,
      })),
  }
  if (status === CANCELLED) return { ...base, phase: 'cancelled' }
  const stop = repository.activeStop(reqId)
  if (stop) return { ...base, phase: 'stopped', reason: stop.reason }
  const analysis = analysisForVersion(repository.latestAnalysis(reqId), requirementVersion)
  if (analysis) {
    return { ...base, phase: analysis.clarifications.length ? 'awaiting_clarification' : 'ready' }
  }
  const acceptedAt = versions.at(-1)?.createdAt ?? ''
  const pending =
    queued ||
    repository
      .requestsFor(reqId)
      .some(
        (request) =>
          request.action === ACTION_ANALYZE &&
          request.state === 'pending' &&
          request.createdAt >= acceptedAt,
      )
  const preparation = repository.analysisStore.preparation(reqId, requirementVersion)
  if (!running && !pending && preparation?.outcome === 'blocked') {
    return { ...base, phase: 'blocked_dependency', reason: preparation.detail }
  }
  return {
    ...base,
    ...unfinishedAnalysisProgress(requirement, attempts, running, pending),
  }
}

export function sessionRequirementView(
  repository: Repository,
  requirement: Requirement,
  analysisProgress?: AnalysisProgressView,
): SessionRequirementView {
  const latest = requirement.versions[requirement.versions.length - 1]
  const analysis = analysisForVersion(
    repository.latestAnalysis(requirement.reqId),
    requirement.versions.length,
  )
  const plan = readTaskPlan(repository, requirement)
  const approval = plan ? repository.planApproval(requirement.reqId, plan.planVersion) : null
  const artifacts = plan ? repository.taskArtifacts(requirement.reqId, plan.planVersion) : []
  return {
    reqId: requirement.reqId,
    title: requirementTitle(requirement),
    status: requirement.status,
    version: requirement.versions.length,
    updatedAt: fallback(latest?.createdAt, ''),
    blockedReason: fallback(requirement.blockedReason, ''),
    goal: fallback(analysis?.goal, ''),
    scenarios: fallback(analysis?.scenarios, []),
    acceptanceCriteria: fallback(analysis?.acceptanceCriteria, []),
    clarifications: fallback(analysis?.clarifications, []),
    planVersion: fallback(plan?.planVersion, null),
    approved: approval !== null,
    delivered: artifacts.length,
    taskCount: plan?.tasks.length ?? 0,
    verification: sessionVerificationOf(repository, requirement.reqId, plan),
    deployment: sessionDeploymentOf(repository, requirement, plan),
    material: sessionMaterialOf(artifacts),
    ...(analysisProgress ? { analysisProgress } : {}),
  }
}

function sessionVerificationOf(
  repository: Repository,
  reqId: string,
  plan: TaskPlan | null,
): SessionVerificationView | null {
  if (!plan) return null
  const commit = planCommit(repository, plan)
  const record = commit
    ? repository.verificationForCandidate(reqId, plan.planVersion, commit.candidateSha256)
    : repository.verification(reqId, plan.planVersion)
  if (record?.requirementVersion !== plan.requirementVersion) return null
  return verificationEntryOf(record)
}

function verificationEntryOf(record: {
  readonly verdict: string
  readonly reportJson: string
  readonly candidateSha256: string
  readonly verifiedAt: string
}): SessionVerificationView {
  let report: ReturnType<typeof parseVerificationReport> | null
  try {
    report = parseVerificationReport(record.reportJson)
  } catch {
    report = null
  }
  return {
    verdict: record.verdict,
    summary: report?.summary ?? '',
    blocking: report?.blocking ?? [],
    candidateSha256: record.candidateSha256,
    verifiedAt: record.verifiedAt,
  }
}

/**
 * 按需求列出历次候选的验证结论，新记录在前；给候选摘要时只解析那一次，
 * 让「上一版为什么没通过」定位到原记录而不是最新候选。
 */
export function sessionVerificationHistory(
  repository: Repository,
  reqId: string,
  candidateSha256?: string,
): SessionVerificationView[] {
  const records = repository.verificationsFor(reqId)
  const seen = new Set<string>()
  const history: SessionVerificationView[] = []
  for (const record of records) {
    if (candidateSha256 !== undefined && record.candidateSha256 !== candidateSha256) continue
    if (seen.has(record.candidateSha256)) continue
    seen.add(record.candidateSha256)
    history.push(verificationEntryOf(record))
  }
  return history
}

/** 解析对话里引用的候选：给定摘要定位那一次，`previous` 跳过当前最新候选。 */
export function verificationHistoryOf(
  repository: Repository,
  reqId: string,
  reference: string | 'previous',
): SessionVerificationView[] {
  const history = sessionVerificationHistory(repository, reqId)
  if (reference === 'previous') return history.slice(1, 2)
  return history.filter((entry) => entry.candidateSha256 === reference)
}

function sessionDeploymentOf(
  repository: Repository,
  requirement: Requirement,
  plan: TaskPlan | null,
): SessionDeploymentView | null {
  const { reqId, versions } = requirement
  let intents = repository.deploymentStore.deploymentIntentsForRequirement(reqId, 50)
  if (versions.length > 1) {
    if (!plan) return null
    const digest = repository.candidateBuild(reqId, plan.planVersion)?.artifactSha256
    if (digest === undefined || digest === '') return null
    intents = intents.filter((intent) => intent.artifactSha256 === digest)
  }
  const verified = intents.filter((intent) => intent.state === 'verified')
  const pending = intents.filter((intent) => DEPLOYMENT_PENDING_STATES.has(intent.state))
  const latest = verified[0] ?? intents[0]
  if (latest === undefined) return null
  return {
    verified: verified.length,
    pending: pending.length,
    latest: {
      intentId: latest.intentId,
      targetId: latest.targetId,
      state: latest.state,
      artifactSha256: latest.artifactSha256,
      updatedAt: latest.updatedAt,
    },
  }
}

/** 交付材料按 recordedAt 取最近一次，让「测试制品是哪份」能定位到原记录。 */
function sessionMaterialOf(
  artifacts: readonly {
    readonly taskId: string
    readonly candidateSha256: string
    readonly recordedAt: string
  }[],
): SessionMaterialView | null {
  const latest = artifacts.reduce<{
    taskId: string
    candidateSha256: string
    recordedAt: string
  } | null>(
    (best, item) => (best === null || item.recordedAt > best.recordedAt ? item : best),
    null,
  )
  if (latest === null) return null
  return {
    taskId: latest.taskId,
    candidateSha256: latest.candidateSha256,
    recordedAt: latest.recordedAt,
  }
}

export interface SessionMaterialView {
  readonly taskId: string
  readonly candidateSha256: string
  readonly recordedAt: string
}

export interface SessionRequirementView {
  reqId: string
  title: string
  status: string
  version: number
  updatedAt: string
  /** 失败阶段的实际原因；页面据此在状态旁显示，不用猜。 */
  blockedReason: string
  goal: string
  scenarios: readonly string[]
  acceptanceCriteria: readonly string[]
  clarifications: readonly string[]
  planVersion: number | null
  approved: boolean
  delivered: number
  taskCount: number
  /** 当前候选的验证结论；没有验证记录时为 null，不用旧结论冒充。 */
  verification: SessionVerificationView | null
  /** 已登记部署意图的核对概况；没有意图时为 null。 */
  deployment: SessionDeploymentView | null
  /** 最近一次交付材料；未交付时为 null，不用旧材料冒充当前交付。 */
  material: SessionMaterialView | null
  /** 关联到本需求的运维事件（按 fixRequirementId），由会话汇总补齐。 */
  opsEvents?: readonly SessionOpsEventView[]
  analysisProgress?: AnalysisProgressView
}

export interface SessionOpsEventView {
  readonly eventId: string
  readonly state: string
  readonly title: string
  readonly updatedAt: string
}

function fallback<T>(value: T | null | undefined, otherwise: T): T {
  return value ?? otherwise
}

export function requestView(request: ServiceRequestRecord): Record<string, unknown> {
  return {
    requestId: request.requestId,
    reqId: request.reqId,
    action: request.action,
    state: request.state,
    planVersion: request.planVersion,
    requestedBy: request.requestedBy,
    source: request.source,
    createdAt: request.createdAt,
    detail: request.detail,
    owner: request.owner,
    claimedAt: request.claimedAt,
    attempts: request.attempts,
  }
}

export function requestSource(input: {
  action: 'analyze' | 'plan' | 'advance' | 'verify'
  source: string
  confirmPlanChange?: boolean
  reason?: string
}): string {
  if (input.action === 'plan' && input.confirmPlanChange === true) {
    return `${input.source}:plan-change:${input.reason?.trim()}`
  }
  return input.source
}
