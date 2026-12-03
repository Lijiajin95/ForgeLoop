import { randomUUID } from 'node:crypto'
import { errorMessage } from '../domain/errors.js'
import type { Requirement, RequirementAnalysis } from '../domain/requirement.js'
import type { ForgeLoopConfig } from '../config.js'
import type { Repository } from '../records/repository.js'
import type { SessionLinkRecord } from '../records/session-lineage-store.js'
import type { ExecutionPlan } from './execution-plan.js'
import { ANALYSIS_FAILED, BLOCKED, SPECIFIED, isTerminal } from '../domain/status.js'

const retriedAnalyses = new Set<string>()
export const SESSION_RECOVERY_OWNER = randomUUID()

export interface SubagentRecoveryDeps {
  readonly repo: Repository
  readonly config: ForgeLoopConfig
  readonly executionPlan: ExecutionPlan
  readonly publisher:
    | ((
        requirement: Requirement,
        outcome: { state: 'done' | 'failed'; detail: string },
      ) => Promise<void>)
    | undefined
  now(): string
  readonly requeueAdvance?: (reqId: string) => void
  readonly claimRecovery?: (reqId: string, phase: 'analysis' | 'review') => boolean
}

/** 宿主重启后核对原生子 Agent 留下的未收口链接：能复用则复用，否则按中断处理。 */
export async function recoverInterruptedSubagents(deps: SubagentRecoveryDeps): Promise<string[]> {
  const recovered: string[] = []
  const signal = new AbortController().signal
  const pending = deps.repo.lineage.pendingLinks(deps.config.project)
  const byRequirement = new Map<string, SessionLinkRecord[]>()
  for (const link of pending) {
    const links = byRequirement.get(link.reqId) ?? []
    links.push(link)
    byRequirement.set(link.reqId, links)
  }
  for (const [reqId, links] of byRequirement) {
    const requirement = deps.repo.getRequirement(reqId)
    if (!requirement || isTerminal(requirement.status)) continue
    const version = links.reduce(
      (max, link) => Math.max(max, link.requirementVersion || 0),
      requirement.versions.length,
    )
    const input = { deps, requirement, links, version, signal }
    recovered.push(...(await recoverAnalysisLinks(input)))
    recovered.push(...(await recoverReviewLinks(input)))
    const current = deps.repo.getRequirement(reqId)
    if (
      current !== null &&
      current.status === BLOCKED &&
      current.blockedReason.includes('宿主中断') &&
      deps.config.autoAdvance
    ) {
      deps.repo.setStatus(reqId, SPECIFIED, '宿主重启后已恢复，自动推进重新排队')
      deps.requeueAdvance?.(reqId)
      recovered.push(`${reqId}:advance:requeued`)
    }
  }
  return recovered
}

interface LinkRecoveryInput {
  readonly deps: SubagentRecoveryDeps
  readonly requirement: Requirement
  readonly links: readonly SessionLinkRecord[]
  readonly version: number
  readonly signal: AbortSignal
}

async function recoverAnalysisLinks(input: LinkRecoveryInput): Promise<string[]> {
  const { deps, requirement, links, version, signal } = input
  const analysisLinks = links.filter((link) => link.phase === 'analysis')
  if (analysisLinks.length === 0) return []
  if (deps.claimRecovery && !deps.claimRecovery(requirement.reqId, 'analysis')) return []
  const latest = deps.repo.latestAnalysis(requirement.reqId)
  if (latest !== null && latest.requirementVersion === version) {
    for (const link of analysisLinks) settle(deps, link, 'completed', '分析已完成，子任务无需恢复')
    return []
  }
  try {
    const outcome = await deps.executionPlan.executeAnalysis(requirement.reqId, signal, 'auto')
    if (deps.publisher) await deps.publisher(requirement, outcome).catch(() => undefined)
    if (outcome.state === 'done') return [`${requirement.reqId}:done`]
    const attempts = deps.repo.analysisAttempts(requirement.reqId, version)
    const last = attempts[attempts.length - 1]
    const retryKey = `${requirement.reqId}:v${version}`
    if (
      attempts.length !== 1 ||
      last?.failureKind !== 'transient' ||
      retriedAnalyses.has(retryKey)
    ) {
      return [`${requirement.reqId}:${outcome.state}`]
    }
    retriedAnalyses.add(retryKey)
    const retried = await deps.executionPlan.executeAnalysis(requirement.reqId, signal, 'auto')
    if (deps.publisher) await deps.publisher(requirement, retried).catch(() => undefined)
    return [`${requirement.reqId}:${retried.state}`]
  } catch (error) {
    deps.repo.setStatus(
      requirement.reqId,
      ANALYSIS_FAILED,
      `宿主重启后恢复分析失败：${errorMessage(error)}`,
    )
    return []
  }
}

async function recoverReviewLinks(input: LinkRecoveryInput): Promise<string[]> {
  const { deps, requirement, links, version, signal } = input
  const reviewLinks = links.filter((link) => link.phase === 'review')
  if (reviewLinks.length === 0) return []
  if (deps.claimRecovery && !deps.claimRecovery(requirement.reqId, 'review')) return []
  const analysis: RequirementAnalysis | null = deps.repo.latestAnalysis(requirement.reqId)
  if (analysis === null || analysis.requirementVersion !== version) {
    for (const link of reviewLinks) settle(deps, link, 'failed', '分析缺失，评审子任务无法恢复')
    return []
  }
  try {
    const reviewed = await deps.executionPlan.recoverInterruptedReview(requirement.reqId, signal)
    return [`${requirement.reqId}:review:${reviewed ? 'done' : 'failed'}`]
  } catch (error) {
    return [`${requirement.reqId}:review:error:${errorMessage(error)}`]
  }
}

function settle(
  deps: SubagentRecoveryDeps,
  link: SessionLinkRecord,
  state: 'completed' | 'failed',
  detail: string,
): void {
  deps.repo.lineage.settleSessionLink({
    childSessionId: link.childSessionId,
    state,
    detail,
    now: deps.now(),
  })
}
