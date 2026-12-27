import { governanceCost } from '../domain/architecture-governance-cost.js'
import { architectureActivity } from '../records/architecture-activity.js'
import { reviewSemanticMapping } from './architecture-semantic-review.js'
import { parseLibraryEntry } from '../domain/library.js'
import { asRecord } from '../domain/json.js'
import type { ForgeLoopConfig } from '../config.js'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { errorMessage, RuleViolationError } from '../domain/errors.js'
import { architectureCommitSha } from '../records/architecture-metrics.js'
import { architectureP1View } from './architecture-p1-view.js'
import {
  evaluateArchitecture,
  architectureProgress,
  cancelArchitectureEvaluation,
  compareSelectedArchitecture,
} from './architecture-evaluation.js'
import { projectDeliveryCosts } from '../records/architecture-delivery.js'
import { parseReliabilityWindow, reliabilityWindowRange } from '../domain/reliability.js'
import { attentionView, BOARD_MAX_LIMIT } from './board.js'
import type { Coordinator } from './coordinator.js'
import type { ForgeLoopRuntime } from './service.js'
import { resolveCommitment } from './commitment-decisions.js'
import { buildIdentity } from './identity.js'
import { readLibraryDocument, refreshLibraryIndex } from './library-docs.js'
import { planFor, summarizePlan } from '../domain/migration-plan.js'
import { runProjectMigration, scanMigrationFiles } from './project-migration.js'
import { migrationIsCurrent } from './project-migration.js'
import { domainDescendants, loadTaxonomy } from './library-taxonomy.js'
import type { LibraryRebuildRun } from '../records/library-rebuild-store.js'
import { hasRebuildCheckpoint, isEvidenceList } from './library-rebuild.js'
import { libraryRebuildOf } from './library-rebuild-registry.js'
import { deliveryMetricsSnapshot, recordHumanIntervention } from './delivery-metrics.js'
import { inlineClarificationSource } from './clarification-answer.js'
import { ANALYSIS_FAILED } from '../domain/status.js'

const BOARD_ENDPOINTS = [
  'board',
  'attention',
  'detail',
  'session',
  'answer-clarification',
  'task',
  'execution',
  'advance',
  'verify',
  'requeue',
  'retry-analysis',
  'resolve-commitment',
  'build',
  'deployments',
  'deployment',
  'deployment-intent',
  'deployment-approve',
  'deployment-reject',
  'deployment-verify',
  'deployment-rollback',
  'retry',
  'accept',
  'stop',
  'cancel',
  'reliability',
  'architecture-evaluate',
  'architecture-detail',
  'architecture-semantic-review',
  'architecture-delivery',
  'delivery-metrics',
  'library',
  'library-entry',
  'library-rebuild-run',
  'library-rebuild-status',
  'library-rebuild-cancel',
  'library-rebuild-confirm',
  'library-rebuild-proposal-confirm',
  'project-migration-plan',
  'project-migration-run',
  'ops',
  'ops-detail',
  'ops-decide',
  'ops-close',
  'ops-request-fix',
  'intervention',
]

type BoardBody = Record<string, unknown>

export interface BoardWorkspace {
  readonly id: string
  readonly title: string
  readonly path: string
}

export interface BoardContext {
  readonly runtime: ForgeLoopRuntime
  readonly config: ForgeLoopConfig
  readonly coordinator: Coordinator
  readonly workspace?: BoardWorkspace | undefined
}

export type BoardScopeSource = (sessionId: string) => Promise<BoardContext | undefined>

interface BoardFailure {
  readonly code: string
  readonly message: string
  readonly details: Record<string, unknown>
}

type BoardOutcome =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: BoardFailure }

function boardFailure(code: string, message: string): { ok: false; error: BoardFailure } {
  return { ok: false, error: { code, message, details: {} } }
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function textOrUndefined(value: unknown): string | undefined {
  const parsed = text(value)
  return parsed === '' ? undefined : parsed
}

function integerAtLeast(value: number, min: number): boolean {
  return Number.isInteger(value) && value >= min
}

function validPageSize(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= 200
}

function boardResponse(body: BoardOutcome, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function handleDetail(body: BoardBody | null, context: BoardContext): Response {
  const { runtime } = context
  const reqId = text(body?.['reqId'])
  if (!reqId) return boardResponse(boardFailure('bad_request', '缺少需求身份 reqId'), 400)
  const result = runtime.requirementDetail(reqId)
  if (!result.ok) return boardResponse(boardFailure(result.code, result.message), 404)
  return boardResponse({ ok: true, value: result.data })
}
function handleTask(body: BoardBody | null, context: BoardContext): Response {
  const { runtime } = context
  const reqId = text(body?.['reqId'])
  const taskId = text(body?.['taskId'])
  const planVersion = typeof body?.['planVersion'] === 'number' ? body['planVersion'] : undefined
  if (!reqId || !taskId) {
    return boardResponse(boardFailure('bad_request', '任务详情需要 reqId 与 taskId'), 400)
  }
  const result = runtime.taskDetail(reqId, taskId, planVersion)
  return boardResponse(
    result.ok ? { ok: true, value: result.data } : boardFailure(result.code, result.message),
    result.ok ? 200 : 404,
  )
}
function readExecutionInput(body: BoardBody | null): {
  reqId: string
  taskId: string
  planVersion: number | undefined
  offset: number
  limit: number
} | null {
  const reqId = text(body?.['reqId'])
  const taskId = text(body?.['taskId'])
  const planVersion = typeof body?.['planVersion'] === 'number' ? body['planVersion'] : undefined
  const offset = typeof body?.['offset'] === 'number' ? body['offset'] : 0
  const limit = typeof body?.['limit'] === 'number' ? body['limit'] : 100
  if (!reqId || !taskId) return null
  if (!integerAtLeast(offset, 0)) return null
  if (!validPageSize(limit)) return null
  if (planVersion !== undefined && !integerAtLeast(planVersion, 1)) return null
  return { reqId, taskId, planVersion, offset, limit }
}

function handleExecution(body: BoardBody | null, context: BoardContext): Response {
  const { runtime } = context
  const input = readExecutionInput(body)
  if (!input) {
    return boardResponse(
      boardFailure('bad_request', '执行过程需要 reqId、taskId 与合法分页参数'),
      400,
    )
  }
  const result = runtime.taskExecution({
    reqId: input.reqId,
    taskId: input.taskId,
    ...(input.planVersion !== undefined ? { planVersion: input.planVersion } : {}),
    offset: input.offset,
    limit: input.limit,
  })
  return boardResponse(
    result.ok ? { ok: true, value: result.data } : boardFailure(result.code, result.message),
    result.ok ? 200 : 404,
  )
}

function handleSession(body: BoardBody | null, context: BoardContext): Response {
  const { runtime } = context
  const sessionId = text(body?.['sessionId'])
  if (!sessionId) return boardResponse(boardFailure('bad_request', '缺少会话身份 sessionId'), 400)
  return boardResponse({ ok: true, value: runtime.sessionSummary(sessionId) })
}

function isMetricRead(endpoint: unknown): endpoint is string {
  return (
    endpoint === 'reliability' ||
    endpoint === 'architecture-detail' ||
    endpoint === 'architecture-delivery'
  )
}

function handleMetricRead(body: BoardBody | null, endpoint: string, context: BoardContext) {
  if (endpoint === 'architecture-delivery') {
    const key = parseReliabilityWindow(body?.['window'])
    if (!key) return boardResponse(boardFailure('bad_request', '无效观察窗口'), 400)
    const range = reliabilityWindowRange(key, new Date())
    const data = projectDeliveryCosts(
      context.runtime.repo.architectureObservations.db,
      context.config.project,
      { from: range.from?.toISOString() ?? null, to: range.to.toISOString() },
    )
    const events = architectureActivity(
      context.runtime.repo.architectureObservations.db,
      context.config.project,
      data.range,
    )
    return boardResponse({
      ok: true,
      value: { ...data, events, governance: governanceCost(data.items) },
    })
  }
  if (endpoint === 'architecture-detail') {
    const commit = body?.['commit']
    if (!architectureCommitSha(commit))
      return boardResponse(boardFailure('bad_request', '需要完整的 Git 提交 SHA'), 400)
    return boardResponse({
      ok: true,
      value: architectureP1View(context.runtime.repo, context.config.project, commit),
    })
  }

  return handleReliability(body, context)
}

function handleRead(
  body: BoardBody | null,
  endpoint: unknown,
  context: BoardContext,
): Response | Promise<Response> | null {
  if (endpoint === 'attention') return handleAttention(body, context)

  if (endpoint === 'detail') return handleDetail(body, context)

  if (endpoint === 'task') return handleTask(body, context)

  if (endpoint === 'execution') return handleExecution(body, context)

  if (endpoint === 'session') return handleSession(body, context)

  if (isMetricRead(endpoint)) return handleMetricRead(body, endpoint, context)

  if (endpoint === 'library') return handleLibrary(body, context)

  if (endpoint === 'library-entry') return handleLibraryEntry(body, context)

  if (endpoint === 'library-rebuild-status') return handleLibraryRebuildStatus(body, context)

  if (endpoint === 'project-migration-plan') return handleProjectMigrationPlan(context)

  if (endpoint === 'project-migration-run') return handleProjectMigrationRun(body, context)

  if (endpoint === 'deployments') return handleDeployments(body, context)

  if (endpoint === 'deployment') return handleDeployment(body, context)

  if (endpoint === 'delivery-metrics') return handleDeliveryMetrics(body, context)

  return null
}

function handleDeliveryMetrics(body: BoardBody | null, context: BoardContext): Response {
  const cutoff = text(body?.['cutoff'])
  const result = deliveryMetricsSnapshot(context.runtime, cutoff ? { cutoff } : {})
  return boardResponse(
    result.ok ? { ok: true, value: result.data } : boardFailure(result.code, result.message),
    result.ok ? 200 : 400,
  )
}

function deploymentStatus(code: string): number {
  if (code === 'forbidden') return 403
  if (code === 'not_found') return 404
  if (code === 'bad_request') return 400
  if (code === 'requirement_required') return 400
  return 409
}

function handleDeployments(body: BoardBody | null, context: BoardContext): Response {
  let limit = 20
  if (body?.['limit'] !== undefined) {
    if (
      typeof body['limit'] !== 'number' ||
      !Number.isInteger(body['limit']) ||
      body['limit'] < 1 ||
      body['limit'] > BOARD_MAX_LIMIT
    ) {
      return boardResponse(
        boardFailure('bad_request', `limit 必须是 1..${BOARD_MAX_LIMIT} 的整数`),
        400,
      )
    }
    limit = body['limit']
  }
  return boardResponse({ ok: true, value: context.runtime.deploymentService.rollouts(limit) })
}

function handleDeployment(body: BoardBody | null, context: BoardContext): Response {
  const intentId = text(body?.['intentId'])
  if (!intentId) return boardResponse(boardFailure('bad_request', '部署详情需要 intentId'), 400)
  const value = context.runtime.deploymentService.rollout(intentId)
  if (value === null || value === undefined) {
    return boardResponse(boardFailure('not_found', `未找到部署 ${intentId}`), 404)
  }
  return boardResponse({ ok: true, value })
}

async function handleDeploymentIntent(
  body: BoardBody | null,
  context: BoardContext,
): Promise<Response> {
  const targetId = text(body?.['targetId'])
  if (!targetId) return boardResponse(boardFailure('bad_request', '部署提议需要 targetId'), 400)
  const requirementId = text(body?.['reqId'])
  const sessionId = text(body?.['sessionId'])
  const result = await context.runtime.deploymentService.request({
    targetId,
    ...(requirementId ? { requirementId } : {}),
    by: context.config.owner,
    source: `web-decision:${sessionId || 'unknown-session'}:deployment-intent`,
  })
  return boardResponse(
    result.ok ? { ok: true, value: result.data } : boardFailure(result.code, result.message),
    result.ok ? 200 : deploymentStatus(result.code),
  )
}

async function handleDeploymentApprove(
  body: BoardBody | null,
  context: BoardContext,
): Promise<Response> {
  const intentId = text(body?.['intentId'])
  if (!intentId) return boardResponse(boardFailure('bad_request', '批准部署需要 intentId'), 400)
  const result = await context.runtime.deploymentService.approve({
    intentId,
    by: context.config.owner,
  })
  return boardResponse(
    result.ok ? { ok: true, value: result.data } : boardFailure(result.code, result.message),
    result.ok ? 200 : deploymentStatus(result.code),
  )
}

function handleDeploymentReject(body: BoardBody | null, context: BoardContext): Response {
  const intentId = text(body?.['intentId'])
  if (!intentId) return boardResponse(boardFailure('bad_request', '拒绝部署需要 intentId'), 400)
  const result = context.runtime.deploymentService.reject({
    intentId,
    by: context.config.owner,
    reason: text(body?.['reason']),
  })
  return boardResponse(
    result.ok ? { ok: true, value: result.data } : boardFailure(result.code, result.message),
    result.ok ? 200 : deploymentStatus(result.code),
  )
}

async function handleDeploymentVerify(
  body: BoardBody | null,
  context: BoardContext,
): Promise<Response> {
  const intentId = text(body?.['intentId'])
  if (!intentId) return boardResponse(boardFailure('bad_request', '核对部署需要 intentId'), 400)
  const result = await context.runtime.deploymentService.verify({
    intentId,
    by: context.config.owner,
  })
  return boardResponse(
    result.ok ? { ok: true, value: result.data } : boardFailure(result.code, result.message),
    result.ok ? 200 : deploymentStatus(result.code),
  )
}

async function handleDeploymentRollback(
  body: BoardBody | null,
  context: BoardContext,
): Promise<Response> {
  const intentId = text(body?.['intentId'])
  if (!intentId) return boardResponse(boardFailure('bad_request', '回退部署需要 intentId'), 400)
  const result = await context.runtime.deploymentService.rollback({
    intentId,
    by: context.config.owner,
    reason: text(body?.['reason']),
  })
  return boardResponse(
    result.ok ? { ok: true, value: result.data } : boardFailure(result.code, result.message),
    result.ok ? 200 : deploymentStatus(result.code),
  )
}

async function handleReliability(body: BoardBody | null, context: BoardContext): Promise<Response> {
  const window = parseReliabilityWindow(body?.['window'])
  if (!window) {
    return boardResponse(boardFailure('bad_request', '可靠性窗口只能是 7d、30d、90d 或 all'), 400)
  }
  return boardResponse({ ok: true, value: await context.runtime.reliability(window) })
}

async function handleArchitectureEvaluate(
  body: BoardBody | null,
  context: BoardContext,
): Promise<Response> {
  const commit = body?.['commit']
  if (!architectureCommitSha(commit)) {
    return boardResponse(boardFailure('bad_request', '需要完整的 Git 提交 SHA'), 400)
  }
  const ticket = text(body?.['ticket'])
  const action = body?.['action']
  if (action === 'compare') {
    const result = await compareSelectedArchitecture(
      context.runtime.repo,
      context.config,
      body?.['base'],
      commit,
    )
    return result.ok
      ? boardResponse({ ok: true, value: result.data })
      : boardResponse(boardFailure(result.code, result.message), 422)
  }
  if (action === 'progress')
    return boardResponse({
      ok: true,
      value: architectureProgress(context.runtime.repo, commit, ticket),
    })
  if (action === 'cancel')
    return boardResponse({
      ok: true,
      value: cancelArchitectureEvaluation(context.runtime.repo, commit, ticket),
    })
  if (action !== undefined || ticket.length > 100)
    return boardResponse(boardFailure('bad_request', '评估请求无效'), 400)
  const result = await evaluateArchitecture(context.runtime.repo, context.config, commit, ticket)
  if (result.ok) return boardResponse({ ok: true, value: result.data })
  const status = result.code === 'busy' ? 409 : result.code === 'not_found' ? 404 : 422
  return boardResponse(boardFailure(result.code, result.message), status)
}

function hasLibraryStatus(status: string, selected: string): boolean {
  if (!selected || selected === 'all') return true
  return selected === 'current' ? status !== 'superseded' : status === selected
}

function libraryPage(body: BoardBody | null, context: BoardContext) {
  const { runtime, config } = context
  const repository = runtime.repo
  let warnings: readonly string[]
  let stale = false
  try {
    warnings = refreshLibraryIndex({
      recordsRoot: config.recordsRoot,
      projectPath: config.projectPath,
      repo: repository,
      now: new Date().toISOString(),
    }).warnings
  } catch (error) {
    if (!repository.libraryEntries().some((entry) => !entry.missing)) throw error
    stale = true
    warnings = [errorMessage(error)]
  }
  let taxonomy: ReturnType<typeof loadTaxonomy> = { nodes: [], assignments: [] }
  try {
    taxonomy = loadTaxonomy(config)
  } catch (error) {
    warnings = [...warnings, errorMessage(error)]
  }
  const assignments = new Map(
    taxonomy.assignments.map((assignment) => [assignment.entryId, assignment]),
  )
  const entries = repository
    .libraryEntries()
    .filter((entry) => !entry.missing)
    .map((entry) => {
      const assignment = assignments.get(entry.id)
      return {
        ...entry,
        updatedAt: entry.declaredAt,
        domain: assignment?.domain ?? '',
        type: assignment?.type ?? '',
        crossRefs: assignment?.crossRefs ?? [],
      }
    })
  const selectedDomain = text(body?.['domain'])
  const branch =
    selectedDomain && selectedDomain !== 'all' ? domainDescendants(taxonomy, selectedDomain) : null
  const selectedType = text(body?.['type'])
  const selectedTopic = text(body?.['topic'])
  const search = text(body?.['query']).toLocaleLowerCase()
  const status = text(body?.['status'])
  const filtered = entries.filter(
    (entry) =>
      hasLibraryStatus(entry.status, status) &&
      (!branch || branch.has(entry.domain || 'unclassified')) &&
      (!selectedType || selectedType === 'all' || selectedType === entry.type) &&
      (!selectedTopic || selectedTopic === 'all' || entry.topics.includes(selectedTopic)) &&
      [entry.id, entry.title, entry.summary, ...entry.topics].some((value) =>
        value.toLocaleLowerCase().includes(search),
      ),
  )
  return { entries, filtered, taxonomy, warnings, stale }
}

function proposalViews(context: BoardContext) {
  return libraryRebuildOf(context.runtime)
    .pendingProposals()
    .map((item) => {
      const draft = parseLibraryEntry(item.draftBody, '')
      return {
        runId: item.runId,
        entryId: item.entryId,
        kind: item.kind,
        baseVersion: item.baseVersion,
        digest: item.digest,
        reason: item.reason,
        beforeBody: item.beforeBody,
        afterBody: draft.body,
        title: draft.title,
      }
    })
}

function handleLibrary(body: BoardBody | null, context: BoardContext): Response {
  const projectPath = context.config.projectPath
  if (typeof projectPath !== 'string' || !projectPath) {
    return boardResponse(boardFailure('bad_request', '项目路径未配置，无法读取需求库'), 400)
  }
  const offset = body?.['offset'] ?? 0
  const limit = body?.['limit'] ?? 20
  if (
    typeof offset !== 'number' ||
    !integerAtLeast(offset, 0) ||
    typeof limit !== 'number' ||
    !validPageSize(limit)
  ) {
    return boardResponse(boardFailure('bad_request', '需求库分页需要合法的 offset 和 limit'), 400)
  }
  try {
    const { entries, filtered, taxonomy, warnings, stale } = libraryPage(body, context)
    const proposals = proposalViews(context)
    const runs = context.runtime.repo.libraryRebuildStore.recent(context.config.project, 20)
    const latest = runs[0]
    const rebuild = latest ? readRebuildReport(latest) : null
    const rebuildRuns = runs.map((run) =>
      rebuildRunView(run, context, run === latest ? rebuild : readRebuildReport(run)),
    )
    return boardResponse({
      ok: true,
      value: {
        proposals,
        rebuildRuns,
        entries: filtered.slice(offset, offset + limit),
        total: filtered.length,
        offset,
        limit,
        stale,
        warnings,
        facets: {
          total: entries.length,
          confirmed: entries.filter((entry) => entry.status === 'confirmed').length,
          draft: entries.filter((entry) => entry.status === 'draft').length,
          superseded: entries.filter((entry) => entry.status === 'superseded').length,
          topics: [...new Set(entries.flatMap((entry) => entry.topics))].sort(),
          types: [...new Set(entries.map((entry) => entry.type).filter(Boolean))].sort(),
          updatedAt: entries.reduce(
            (latest, entry) => (entry.syncedAt > latest ? entry.syncedAt : latest),
            '',
          ),
        },
        taxonomy: {
          nodes: taxonomy.nodes,
          unclassified: entries.filter((entry) => !entry.domain).map((entry) => entry.id),
        },
        rebuild,
      },
    })
  } catch (error) {
    return boardResponse(boardFailure('bad_request', `需求库不可用：${errorMessage(error)}`), 400)
  }
}

function rebuildRunView(
  run: LibraryRebuildRun,
  context: BoardContext,
  report: Record<string, unknown> | null,
) {
  const {
    runId,
    status,
    stage,
    batches,
    batchesDone,
    batchLogJson,
    materials,
    candidates,
    published,
    drafts,
    conflicts,
    unresolved,
    error,
    startedAt,
    finishedAt,
  } = run
  const remaining = report?.['remainingMaterials']
  const resumable =
    typeof remaining === 'number' &&
    remaining > 0 &&
    (status === 'done' || status === 'failed') &&
    typeof report?.['processedMaterials'] === 'number'
  return {
    runId,
    status,
    stage,
    batches,
    batchesDone,
    batchLogJson,
    materials,
    candidates,
    published,
    drafts,
    conflicts,
    unresolved,
    error,
    startedAt,
    finishedAt,
    processedMaterials: report?.['processedMaterials'],
    totalMaterials: report?.['totalMaterials'],
    remainingMaterials: remaining,
    resumable:
      resumable ||
      (!run.reportPath &&
        status === 'failed' &&
        hasRebuildCheckpoint(context.runtime.repo.libraryRebuildStore, run)),
  }
}

function readRebuildReport(run: LibraryRebuildRun): Record<string, unknown> | null {
  const reportPath = run.reportPath
  if (!reportPath) return null
  try {
    const raw: unknown = JSON.parse(readFileSync(join(reportPath, 'run.json'), 'utf8'))
    const record = asRecord(raw)
    if (!record || record['runId'] !== run.runId || record['project'] !== run.project) return null
    const processed = isEvidenceList(record['completedEvidence'])
      ? record['completedEvidence'].length
      : undefined
    const remaining = record['remainingMaterials']
    return {
      runId: record['runId'],
      baseline: record['baseline'],
      processedMaterials: processed,
      totalMaterials:
        processed !== undefined && typeof remaining === 'number'
          ? processed + remaining
          : undefined,
      domains: record['domains'],
      mergeSuggestions: record['mergeSuggestions'],
      unclassifiedEntries: record['unclassifiedEntries'],
      remainingMaterials: record['remainingMaterials'],
      errors: Array.isArray(record['errors'])
        ? record['errors'].filter((item) => typeof item === 'string')
        : [],
      invalidCandidates: Array.isArray(record['invalidCandidates'])
        ? record['invalidCandidates'].length
        : 0,
    }
  } catch {
    return null
  }
}

function handleLibraryEntry(body: BoardBody | null, context: BoardContext): Response {
  const projectPath = context.config.projectPath
  if (typeof projectPath !== 'string' || !projectPath) {
    return boardResponse(boardFailure('bad_request', '项目路径未配置，无法读取需求库'), 400)
  }
  const entryId = text(body?.['entryId'])
  if (!entryId) {
    return boardResponse(boardFailure('bad_request', '读取需求库正文需要 entryId'), 400)
  }
  let found
  try {
    found = readLibraryDocument({
      recordsRoot: context.config.recordsRoot,
      projectPath,
      id: entryId,
      repo: context.runtime.repo,
    })
  } catch (error) {
    return boardResponse(boardFailure('bad_request', `需求库不可用：${errorMessage(error)}`), 400)
  }
  if (!found) {
    return boardResponse(boardFailure('not_found', `需求库没有条目 ${entryId}`), 404)
  }
  return boardResponse({
    ok: true,
    value: {
      id: found.entry.id,
      title: found.entry.title,
      status: found.entry.status,
      path: found.entry.path,
      ref: found.entry.ref,
      bytes: found.bytes,
      content: found.content,
    },
  })
}

function handleLibraryRebuildStatus(body: BoardBody | null, context: BoardContext): Response {
  const runId = text(body?.['runId'])
  const run = libraryRebuildOf(context.runtime).status(runId || undefined)
  return boardResponse(
    run
      ? {
          ok: true,
          value: rebuildRunView(run, context, readRebuildReport(run)),
        }
      : boardFailure('not_found', '该项目尚未运行过需求库重建'),
    run ? 200 : 404,
  )
}

/** 迁移计划只读：给出每个文档的去向与统计，供确认后再执行。 */
function handleProjectMigrationPlan(context: BoardContext): Response {
  const files = scanMigrationFiles(context.config.projectPath)
  const planned = files.map((file) => planFor(file.path))
  const migrated = planned.filter((entry) =>
    migrationIsCurrent(
      {
        project: context.config.project,
        projectPath: context.config.projectPath,
        recordsRoot: context.config.recordsRoot,
        repo: context.runtime.repo,
        now: new Date().toISOString(),
      },
      entry,
    ),
  )
  const pending = planned.filter((entry) => !migrated.includes(entry))
  const counts = summarizePlan(pending)
  return boardResponse({
    ok: true,
    value: {
      counts: { ...counts, alreadyMigrated: migrated.length },
      entries: planned.slice(0, 200),
    },
  })
}

/** 执行迁移：同步完成，不调用模型，结果写入系统记录。 */
function handleProjectMigrationRun(body: BoardBody | null, context: BoardContext): Response {
  const sessionId = text(body?.['sessionId'])
  try {
    const outcome = runProjectMigration({
      project: context.config.project,
      projectPath: context.config.projectPath,
      recordsRoot: context.config.recordsRoot,
      repo: context.runtime.repo,
      now: new Date().toISOString(),
    })
    return boardResponse({
      ok: true,
      value: {
        requestedBy: context.config.owner,
        source: `web-decision:${sessionId || 'unknown-session'}:project-migration`,
        counts: outcome.counts,
        libraryWritten: outcome.libraryWritten,
        archiveWritten: outcome.archiveWritten,
        stateWritten: outcome.stateWritten,
        skippedUnchanged: outcome.skippedUnchanged,
        failed: outcome.failed,
        results: outcome.results.slice(0, 200),
      },
    })
  } catch (error) {
    return boardResponse(boardFailure('conflict', errorMessage(error)), 409)
  }
}

async function handleLibraryRebuildRun(
  body: BoardBody | null,
  context: BoardContext,
): Promise<Response> {
  const sessionId = text(body?.['sessionId'])
  try {
    const started = await libraryRebuildOf(context.runtime).start({
      by: context.config.owner,
      source: `web-decision:${sessionId || 'unknown-session'}:library-rebuild`,
      resumeFrom: text(body?.['resumeFrom']) || undefined,
    })
    return boardResponse({ ok: true, value: started })
  } catch (error) {
    return boardResponse(boardFailure('conflict', errorMessage(error)), 409)
  }
}

function handleLibraryRebuildCancel(body: BoardBody | null, context: BoardContext): Response {
  const runId = text(body?.['runId'])
  if (!runId) {
    return boardResponse(boardFailure('bad_request', '取消需求库重建需要 runId'), 400)
  }
  const cancelled = libraryRebuildOf(context.runtime).cancel(runId)
  return boardResponse({ ok: true, value: { cancelled, runId } })
}

function handleProposalConfirm(body: BoardBody | null, context: BoardContext): Response {
  const sessionId = text(body?.['sessionId'])
  const runId = text(body?.['runId'])
  const entryId = text(body?.['entryId'])
  const digest = text(body?.['digest'])
  if (!sessionId || !runId || !entryId || !/^[a-f0-9]{64}$/u.test(digest)) {
    return boardResponse(
      boardFailure('bad_request', '确认提案需要当前会话、运行、条目和提案摘要'),
      400,
    )
  }
  try {
    const result = libraryRebuildOf(context.runtime).confirmProposal(
      { runId, entryId, digest },
      `owner-confirm:web-decision:${sessionId}`,
    )
    return boardResponse({ ok: true, value: result })
  } catch (error) {
    return boardResponse(boardFailure('conflict', errorMessage(error)), 409)
  }
}

function handleLibraryRebuildConfirm(body: BoardBody | null, context: BoardContext): Response {
  const runId = text(body?.['runId'])
  const sessionId = text(body?.['sessionId'])
  try {
    const result = libraryRebuildOf(context.runtime).confirm(
      runId || undefined,
      `owner-confirm:web-decision:${sessionId || 'unknown-session'}`,
    )
    return boardResponse({ ok: true, value: result })
  } catch (error) {
    return boardResponse(boardFailure('conflict', errorMessage(error)), 409)
  }
}

function handleAdvance(body: BoardBody | null, context: BoardContext): Response {
  const { runtime, config } = context
  const reqId = text(body?.['reqId'])
  if (!reqId) return boardResponse(boardFailure('bad_request', '推进需要 reqId'), 400)
  const sessionId = text(body?.['sessionId'])
  const result = runtime.requestOperation({
    reqId,
    action: 'advance',
    by: config.owner,
    source: `web-decision:${sessionId || 'unknown-session'}:advance`,
  })
  return boardResponse(
    result.ok ? { ok: true, value: result.data } : boardFailure(result.code, result.message),
    result.ok ? 200 : 409,
  )
}
function handleVerify(body: BoardBody | null, context: BoardContext): Response {
  const { runtime, config } = context
  const reqId = text(body?.['reqId'])
  if (!reqId) return boardResponse(boardFailure('bad_request', '独立测试需要 reqId'), 400)
  const sessionId = text(body?.['sessionId'])
  const result = runtime.requestOperation({
    reqId,
    action: 'verify',
    by: config.owner,
    source: `web-decision:${sessionId || 'unknown-session'}:verify`,
  })
  return boardResponse(
    result.ok ? { ok: true, value: result.data } : boardFailure(result.code, result.message),
    result.ok ? 200 : 409,
  )
}
function readCommitmentDecision(body: BoardBody | null): 'revise' | 'replace' | 'reject' | null {
  return body?.['decision'] === 'revise' ||
    body?.['decision'] === 'replace' ||
    body?.['decision'] === 'reject'
    ? body['decision']
    : null
}

function handleResolveCommitment(body: BoardBody | null, context: BoardContext): Response {
  const { runtime, config } = context
  const reqId = text(body?.['reqId'])
  const existingReqId = text(body?.['existingReqId'])
  const decision = readCommitmentDecision(body)
  if (!reqId || !existingReqId || !decision) {
    return boardResponse(
      boardFailure('bad_request', '承诺决定需要 reqId、existingReqId 与 revise/replace/reject'),
      400,
    )
  }
  const sessionId = text(body?.['sessionId'])
  const result = resolveCommitment(
    { repo: runtime.repo, owner: config.owner, now: () => new Date().toISOString() },
    {
      reqId,
      existingReqId,
      decision,
      reason: text(body?.['reason']),
      by: config.owner,
      source: `web-decision:${sessionId || 'unknown-session'}:commitment-${decision}`,
      ...(textOrUndefined(body?.['decisionId']) !== undefined
        ? { decisionId: text(body?.['decisionId']) }
        : {}),
    },
  )
  return boardResponse(
    result.ok ? { ok: true, value: result.data } : boardFailure(result.code, result.message),
    result.ok ? 200 : 409,
  )
}

function handleRequeue(body: BoardBody | null, context: BoardContext): Response {
  const { runtime, config } = context
  const reqId = text(body?.['reqId'])
  if (!reqId) return boardResponse(boardFailure('bad_request', '重新执行需要 reqId'), 400)
  const sessionId = text(body?.['sessionId'])
  const result = runtime.requeue({
    reqId,
    by: config.owner,
    source: `web-decision:${sessionId || 'unknown-session'}`,
  })
  return boardResponse(
    result.ok ? { ok: true, value: result.data } : boardFailure(result.code, result.message),
    result.ok ? 200 : 409,
  )
}
function handleRetryAnalysis(body: BoardBody | null, context: BoardContext): Response {
  const { runtime, config } = context
  const reqId = text(body?.['reqId'])
  if (!reqId) return boardResponse(boardFailure('bad_request', '重新分析需要 reqId'), 400)
  const sessionId = text(body?.['sessionId'])
  const result = runtime.analysisQueue.retry({
    reqId,
    by: config.owner,
    source: `web-decision:${sessionId || 'unknown-session'}`,
  })
  return boardResponse(
    result.ok ? { ok: true, value: result.data } : boardFailure(result.code, result.message),
    result.ok ? 200 : 409,
  )
}
async function handleBuild(body: BoardBody | null, context: BoardContext): Promise<Response> {
  const { runtime, config } = context
  const reqId = text(body?.['reqId'])
  if (!reqId) return boardResponse(boardFailure('bad_request', '构建候选需要 reqId'), 400)
  const version = textOrUndefined(body?.['version'])
  const result = await runtime.buildCandidate({
    reqId,
    by: config.owner,
    ...(version !== undefined ? { version } : {}),
  })
  return boardResponse(
    result.ok ? { ok: true, value: result.data } : boardFailure(result.code, result.message),
    result.ok ? 200 : 409,
  )
}
function readRetryInput(body: BoardBody | null): {
  reqId: string
  taskId: string
  planVersion: number
} | null {
  const reqId = text(body?.['reqId'])
  const taskId = text(body?.['taskId'])
  const planVersion = typeof body?.['planVersion'] === 'number' ? body['planVersion'] : Number.NaN
  if (!reqId || !taskId || !Number.isInteger(planVersion) || planVersion < 1) return null
  return { reqId, taskId, planVersion }
}

function handleRetry(body: BoardBody | null, context: BoardContext): Response {
  const { runtime, config } = context
  const input = readRetryInput(body)
  if (!input) {
    return boardResponse(
      boardFailure('bad_request', '重试需要 reqId、taskId 与正整数 planVersion'),
      400,
    )
  }
  const sessionId = text(body?.['sessionId'])
  const result = runtime.retryTask({
    reqId: input.reqId,
    planVersion: input.planVersion,
    taskId: input.taskId,
    by: config.owner,
    source: `web-decision:${sessionId || 'unknown-session'}`,
  })
  return boardResponse(
    result.ok ? { ok: true, value: result.data } : boardFailure(result.code, result.message),
    result.ok ? 200 : 409,
  )
}

function handleAccept(body: BoardBody | null, context: BoardContext): Response {
  const { runtime, config } = context
  const reqId = text(body?.['reqId'])
  if (!reqId) return boardResponse(boardFailure('bad_request', '验收需要 reqId'), 400)
  const sessionId = text(body?.['sessionId'])
  const artifactSha256 = textOrUndefined(body?.['artifactSha256'])
  const result = runtime.accept({
    reqId,
    by: config.owner,
    source: `web-decision:${sessionId || 'unknown-session'}:accept`,
    ...(artifactSha256 !== undefined ? { artifactSha256 } : {}),
  })
  return boardResponse(
    result.ok ? { ok: true, value: result.data } : boardFailure(result.code, result.message),
    result.ok ? 200 : 409,
  )
}
function handleCancel(body: BoardBody | null, context: BoardContext): Response {
  const { runtime, config, coordinator } = context
  const reqId = text(body?.['reqId'])
  if (!reqId) return boardResponse(boardFailure('bad_request', '取消需要 reqId'), 400)
  const sessionId = text(body?.['sessionId'])
  const reason = text(body?.['reason'])
  coordinator.abortRequirement(reqId)
  const result = runtime.cancel({
    reqId,
    by: config.owner,
    reason: reason || `Web 取消请求（${sessionId || 'unknown-session'}）`,
  })
  return boardResponse(
    result.ok ? { ok: true, value: result.data } : boardFailure(result.code, result.message),
    result.ok ? 200 : 409,
  )
}
function handleStop(body: BoardBody | null, context: BoardContext): Response {
  const { runtime, config, coordinator } = context
  const reqId = text(body?.['reqId'])
  if (!reqId) return boardResponse(boardFailure('bad_request', '停止需要 reqId'), 400)
  const reason = text(body?.['reason'])
  const aborted = coordinator.abortRequirement(reqId)
  const result = runtime.stop({
    reqId,
    by: config.owner,
    reason: reason || 'Web 停止请求',
  })
  return boardResponse(
    result.ok
      ? { ok: true, value: { ...(asRecord(result.data) ?? {}), aborted } }
      : boardFailure(result.code, result.message),
    result.ok ? 200 : 409,
  )
}

interface InlineAnswer {
  readonly sessionId: string
  readonly reqId: string
  readonly questionId: string
  readonly requirementVersion: number
  readonly answer: string
}

function readInlineAnswer(body: BoardBody): InlineAnswer | null {
  const sessionId = text(body['sessionId'])
  const reqId = text(body['reqId'])
  const questionId = text(body['questionId'])
  const requirementVersion = body['requirementVersion']
  const answer = text(body['answer'])
  if (!sessionId || !reqId || !/^Q\d+-\d+$/.test(questionId) || !answer) return null
  if (
    typeof requirementVersion !== 'number' ||
    !Number.isSafeInteger(requirementVersion) ||
    requirementVersion < 1
  )
    return null
  return { sessionId, reqId, questionId, requirementVersion, answer }
}

function savedInlineAnswer(runtime: ForgeLoopRuntime, input: InlineAnswer) {
  const source = inlineClarificationSource(input.sessionId)
  return runtime.repo
    .clarificationAnswers(input.reqId)
    .find(
      (item) =>
        item.source === source &&
        item.requirementVersion === input.requirementVersion &&
        item.questionId === input.questionId,
    )
}

function inlineAnswerReceipt(answeredVersion: number, analysisFailed: boolean): Response {
  return boardResponse({ ok: true, value: { answeredVersion, analysisFailed } })
}

async function saveInlineAnswer(context: BoardContext, input: InlineAnswer): Promise<Response> {
  const { runtime, config } = context
  const { reqId, sessionId, answer, questionId } = input
  const source = inlineClarificationSource(sessionId)
  let result: Awaited<ReturnType<ForgeLoopRuntime['answerClarifications']>>
  try {
    result = await runtime.answerClarifications({
      reqId,
      answer,
      by: config.owner,
      source,
      questionIds: [questionId],
    })
  } catch (error) {
    const saved = savedInlineAnswer(runtime, input)
    if (!saved) throw error
    return inlineAnswerReceipt(saved.answeredVersion, true)
  }
  const saved = savedInlineAnswer(runtime, input)
  if (!saved) return boardResponse(boardFailure(result.code, result.message), 409)
  if (result.ok && result.analysis?.clarifications.length === 0) enqueueFollowUp(runtime, reqId)
  return inlineAnswerReceipt(saved.answeredVersion, !result.ok)
}

/**
 * 回答落库后的自动重新分析。需求可能已在队列中（提交时已入队）而令 enqueue 抛错；
 * 那种情况等于所求状态已达成，不能让已保存的回答变成 500，其余错误照常上抛。
 */
function enqueueFollowUp(runtime: ForgeLoopRuntime, reqId: string): void {
  try {
    runtime.analysisQueue.enqueue(reqId, 'after-analysis')
  } catch (error) {
    if (isDuplicateEnqueue(error)) return
    throw error
  }
}

function isDuplicateEnqueue(error: unknown): boolean {
  return error instanceof RuleViolationError && error.message.includes('已在队列中')
}

function handleAnswerClarification(
  body: BoardBody,
  context: BoardContext,
): Response | Promise<Response> {
  const input = readInlineAnswer(body)
  if (!input)
    return boardResponse(
      boardFailure('bad_request', '回答需要当前对话、需求版本、问题与回答正文'),
      400,
    )
  const { runtime, config } = context
  const { reqId, sessionId, questionId, requirementVersion, answer } = input
  const requirement = runtime.repo.getRequirement(reqId)
  if (
    requirement?.project !== config.project ||
    !requirement.source.startsWith(`dsh-session:${sessionId}:`)
  ) {
    return boardResponse(boardFailure('not_found', '当前对话没有这条需求'), 404)
  }

  const previous = savedInlineAnswer(runtime, input)
  const updatedQuestion = () =>
    boardResponse(boardFailure('stale_clarification', '问题已更新，请查看当前问题后再提交。'), 409)
  if (previous) {
    if (previous.answer !== answer) return updatedQuestion()
    return inlineAnswerReceipt(
      previous.answeredVersion,
      (requirement.status === ANALYSIS_FAILED ||
        runtime.repo.analysisStore.preparation(reqId, previous.answeredVersion)?.outcome ===
          'blocked') &&
        requirement.versions.length === previous.answeredVersion,
    )
  }

  const pending = runtime.pendingClarifications(sessionId).find((item) => item.reqId === reqId)
  if (
    pending?.requirementVersion !== requirementVersion ||
    !pending.questionIds.includes(questionId)
  ) {
    return updatedQuestion()
  }
  return saveInlineAnswer(context, input)
}

function handleWrite(
  body: BoardBody,
  endpoint: unknown,
  context: BoardContext,
): Response | Promise<Response> | null {
  if (endpoint === 'architecture-evaluate') return handleArchitectureEvaluate(body, context)

  if (endpoint === 'answer-clarification') return handleAnswerClarification(body, context)

  if (endpoint === 'deployment-intent') return handleDeploymentIntent(body, context)

  if (endpoint === 'library-rebuild-run') return handleLibraryRebuildRun(body, context)

  if (endpoint === 'library-rebuild-cancel') return handleLibraryRebuildCancel(body, context)

  if (endpoint === 'library-rebuild-confirm') return handleLibraryRebuildConfirm(body, context)
  if (endpoint === 'library-rebuild-proposal-confirm') return handleProposalConfirm(body, context)

  if (endpoint === 'deployment-approve') return handleDeploymentApprove(body, context)

  if (endpoint === 'deployment-reject') return handleDeploymentReject(body, context)

  if (endpoint === 'deployment-verify') return handleDeploymentVerify(body, context)

  if (endpoint === 'deployment-rollback') return handleDeploymentRollback(body, context)

  if (endpoint === 'resolve-commitment') return handleResolveCommitment(body, context)

  if (endpoint === 'intervention') return handleIntervention(body, context)

  return handleLegacyWrite(body, endpoint, context)
}

function handleIntervention(body: BoardBody | null, context: BoardContext): Response {
  const reqId = text(body?.['reqId'])
  const reason = text(body?.['reason'])
  const startedAt = text(body?.['startedAt'])
  if (!reqId || !reason || !startedAt) {
    return boardResponse(
      boardFailure('bad_request', '人工处理记录需要 reqId、reason 与 startedAt'),
      400,
    )
  }
  const sessionId = text(body?.['sessionId'])
  const result = recordHumanIntervention(context.runtime, {
    reqId,
    reason,
    startedAt,
    actor: context.config.owner,
    source: `web-decision:${sessionId || 'owner'}`,
  })
  const status = result.ok ? 200 : result.code === 'not_found' ? 404 : 400
  return boardResponse(
    result.ok ? { ok: true, value: result.data } : boardFailure(result.code, result.message),
    status,
  )
}

function handleLegacyWrite(
  body: BoardBody | null,
  endpoint: unknown,
  context: BoardContext,
): Response | Promise<Response> | null {
  if (endpoint === 'advance') return handleAdvance(body, context)

  if (endpoint === 'verify') return handleVerify(body, context)

  if (endpoint === 'requeue') return handleRequeue(body, context)

  if (endpoint === 'retry-analysis') return handleRetryAnalysis(body, context)

  if (endpoint === 'build') return handleBuild(body, context)

  if (endpoint === 'retry') return handleRetry(body, context)

  if (endpoint === 'accept') return handleAccept(body, context)

  if (endpoint === 'cancel') return handleCancel(body, context)

  if (endpoint === 'stop') return handleStop(body, context)

  return null
}

function handleOpsOverview(_body: BoardBody | null, context: BoardContext): Response {
  const { runtime } = context
  const result = runtime.opsStatus()
  return boardResponse({ ok: true, value: result.data })
}
function handleOpsDetail(body: BoardBody | null, context: BoardContext): Response {
  const { runtime } = context
  const eventId = text(body?.['eventId'])
  if (!eventId) return boardResponse(boardFailure('bad_request', '缺少运维事件 eventId'), 400)
  const result = runtime.opsStatus(eventId)
  return boardResponse(
    result.ok ? { ok: true, value: result.data } : boardFailure(result.code, result.message),
    result.ok ? 200 : 404,
  )
}
function readOpsDecision(body: BoardBody | null): 'approve' | 'decline' | null {
  return body?.['decision'] === 'approve' || body?.['decision'] === 'decline'
    ? body['decision']
    : null
}

function handleOpsDecide(body: BoardBody | null, context: BoardContext): Response {
  const { runtime, config } = context
  const eventId = text(body?.['eventId'])
  const decision = readOpsDecision(body)
  if (!eventId || !decision) {
    return boardResponse(
      boardFailure('bad_request', '处置决定需要 eventId 与 approve/decline'),
      400,
    )
  }
  const sessionId = text(body?.['sessionId'])
  const reason = text(body?.['reason'])
  const result = runtime.opsDecide({
    eventId,
    decision,
    by: config.owner,
    source: `web-decision:${sessionId || 'unknown-session'}:ops-${decision}`,
    ...(reason ? { reason } : {}),
  })
  return boardResponse(
    result.ok ? { ok: true, value: result.data } : boardFailure(result.code, result.message),
    result.ok ? 200 : 409,
  )
}
function handleOpsClose(body: BoardBody | null, context: BoardContext): Response {
  const { runtime, config } = context
  const eventId = text(body?.['eventId'])
  if (!eventId) return boardResponse(boardFailure('bad_request', '关闭事件需要 eventId'), 400)
  const sessionId = text(body?.['sessionId'])
  const reason = text(body?.['reason'])
  const result = runtime.opsClose({
    eventId,
    by: config.owner,
    reason: reason || `Web 关闭（${sessionId || 'unknown-session'}）`,
  })
  return boardResponse(
    result.ok ? { ok: true, value: result.data } : boardFailure(result.code, result.message),
    result.ok ? 200 : 409,
  )
}
function handleOpsRequestFix(body: BoardBody | null, context: BoardContext): Response {
  const { runtime, config } = context
  const eventId = text(body?.['eventId'])
  if (!eventId) return boardResponse(boardFailure('bad_request', '生成修复需求需要 eventId'), 400)
  const sessionId = text(body?.['sessionId'])
  const result = runtime.opsRequestFix({
    eventId,
    by: config.owner,
    source: `web-decision:${sessionId || 'unknown-session'}:ops-fix`,
  })
  return boardResponse(
    result.ok ? { ok: true, value: result.data } : boardFailure(result.code, result.message),
    result.ok ? 200 : 409,
  )
}

function handleOps(
  body: BoardBody | null,
  endpoint: unknown,
  context: BoardContext,
): Response | null {
  if (endpoint === 'ops') return handleOpsOverview(body, context)

  if (endpoint === 'ops-detail') return handleOpsDetail(body, context)

  if (endpoint === 'ops-decide') return handleOpsDecide(body, context)

  if (endpoint === 'ops-close') return handleOpsClose(body, context)

  if (endpoint === 'ops-request-fix') return handleOpsRequestFix(body, context)

  return null
}

/** 可选的分页参数：缺省合法，给出时必须是范围内的整数。 */
function isOptionalCounter(value: unknown, min: number, max: number): value is number | undefined {
  if (value === undefined) return true
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
}

/** 待办筛选只接受三种取值；其他输入一律拒绝，不做默认猜测。 */
function isAttentionPriority(value: unknown): value is 'all' | 'blocked' | 'input' {
  return value === 'all' || value === 'blocked' || value === 'input'
}

/**
 * 全项目待办队列：只读分页；入口计数来自同一聚合的 total。
 * offset 允许超过总数（返回空页），便于翻页后记录减少时继续收敛。
 */
function handleAttention(body: BoardBody | null, context: BoardContext): Response {
  const offset = body?.['offset']
  if (!isOptionalCounter(offset, 0, Number.MAX_SAFE_INTEGER)) {
    return boardResponse(boardFailure('bad_request', 'offset 必须是不小于 0 的整数'), 400)
  }
  const limit = body?.['limit']
  if (!isOptionalCounter(limit, 1, BOARD_MAX_LIMIT)) {
    return boardResponse(
      boardFailure('bad_request', `limit 必须是 1..${BOARD_MAX_LIMIT} 的整数`),
      400,
    )
  }
  const priority = body?.['priority'] === undefined ? 'all' : body['priority']
  if (!isAttentionPriority(priority)) {
    return boardResponse(boardFailure('bad_request', 'priority 只能是 all、blocked 或 input'), 400)
  }
  const reqId = text(body?.['reqId'])
  const value = attentionView(context.runtime, {
    ...(offset === undefined ? {} : { offset }),
    ...(limit === undefined ? {} : { limit }),
    priority,
    ...(reqId ? { reqId } : {}),
  })
  return boardResponse({ ok: true, value })
}

function handleBoardQuery(body: BoardBody | null, context: BoardContext): Response {
  if (body?.['query'] !== undefined && typeof body['query'] !== 'string') {
    return boardResponse(boardFailure('bad_request', 'query 必须是字符串'), 400)
  }
  const query = typeof body?.['query'] === 'string' ? body['query'].trim().slice(0, 200) : ''
  let limit: number | undefined
  if (body?.['limit'] !== undefined) {
    if (
      typeof body['limit'] !== 'number' ||
      !Number.isInteger(body['limit']) ||
      body['limit'] < 1 ||
      body['limit'] > BOARD_MAX_LIMIT
    ) {
      return boardResponse(
        boardFailure('bad_request', `limit 必须是 1..${BOARD_MAX_LIMIT} 的整数`),
        400,
      )
    }
    limit = body['limit']
  }
  const value = context.runtime.statusBoard(limit, query)
  // 单项目模式保留运行时自己的全局身份，避免改变既有响应。
  const scopedBuild = context.workspace
    ? buildIdentity(context.config.projectPath, context.config.clientEntryFile)
    : undefined
  return boardResponse({
    ok: true,
    value: {
      ...value,
      ...(scopedBuild ? { build: scopedBuild } : {}),
      ...(context.workspace ? { workspace: context.workspace } : {}),
    },
  })
}

export function createBoardFetch(
  runtime: ForgeLoopRuntime,
  config: ForgeLoopConfig,
  coordinator: Coordinator,
): (request: Request) => Promise<Response> {
  return createBoardHandler({ runtime, config, coordinator })
}

/**
 * 多工作区看板：每个请求都必须给出会话身份，服务端按该会话的工作区选择记录库与
 * 协调器。请求体里的任何工作区标识都不作数，也不存在“全局看板”——缺少会话或
 * 会话未绑定工作区时直接拒绝。
 */
export function createScopedBoardFetch(
  source: BoardScopeSource,
): (request: Request) => Promise<Response> {
  return createBoardHandler(source)
}

function recordBoardTiming(context: BoardContext, started: number): void {
  try {
    context.runtime.repo.architectureObservations.recordBoardRequest(
      context.config.project,
      new Date().toISOString(),
      performance.now() - started,
    )
  } catch {
    return
  }
}

function createBoardHandler(
  source: BoardScopeSource | BoardContext,
): (request: Request) => Promise<Response> {
  const scoped = typeof source === 'function'
  return async (request: Request): Promise<Response> => {
    let payload: unknown
    try {
      payload = await request.json()
    } catch {
      return boardResponse(boardFailure('bad_request', '请求体不是 JSON'), 400)
    }
    const body: BoardBody = asRecord(payload) ?? {}
    const endpoint = body['endpoint']
    if (!BOARD_ENDPOINTS.includes(String(endpoint))) {
      return boardResponse(boardFailure('not_found', `未知的看板端点 ${String(endpoint)}`), 404)
    }
    let context: BoardContext
    if (scoped) {
      const sessionId = text(body['sessionId'])
      if (!sessionId) {
        return boardResponse(
          boardFailure('session_required', '看板请求缺少会话身份 sessionId'),
          400,
        )
      }
      const resolved = await source(sessionId)
      if (!resolved) {
        return boardResponse(
          boardFailure(
            'workspace_unbound',
            '当前会话没有绑定 DSH 工作区；ForgeLoop 不跨工作区读取或写入',
          ),
          403,
        )
      }
      context = resolved
    } else context = source
    return boardDispatch(body, endpoint, context, scoped)
  }
}

function semanticReview(body: BoardBody | null, context: BoardContext, scoped: boolean) {
  if (!scoped || !body)
    return boardResponse(boardFailure('forbidden', '需要绑定项目的看板会话'), 403)
  try {
    return boardResponse({
      ok: true,
      value: reviewSemanticMapping(
        context.runtime.repo,
        context.config,
        body,
        new Date().toISOString(),
      ),
    })
  } catch (error) {
    return boardResponse(boardFailure('conflict', errorMessage(error)), 409)
  }
}

async function boardDispatch(
  body: BoardBody,
  endpoint: unknown,
  context: BoardContext,
  scoped: boolean,
): Promise<Response> {
  const started = performance.now()
  try {
    if (endpoint === 'architecture-semantic-review') return semanticReview(body, context, scoped)
    const handled =
      handleRead(body, endpoint, context) ??
      handleWrite(body, endpoint, context) ??
      handleOps(body, endpoint, context) ??
      handleBoardQuery(body, context)
    const response = handled instanceof Promise ? await handled : handled
    if (!scoped) recordBoardTiming(context, started)
    return response
  } catch (error) {
    return boardResponse(boardFailure('internal', `看板读取失败：${errorMessage(error)}`), 500)
  }
}
