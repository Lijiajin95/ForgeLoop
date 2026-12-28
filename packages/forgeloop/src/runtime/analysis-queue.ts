import type { ForgeLoopConfig } from '../config.js'
import { sourceTrusted } from '../domain/admission.js'
import {
  MAX_AUTO_ANALYSIS_RETRIES,
  type AnalysisAttempt,
  type AnalysisMode,
} from '../domain/analysis.js'
import { autoRetryDelayMs } from '../domain/auto-retry.js'
import type { Requirement } from '../domain/requirement.js'
import type { RequirementQueue } from '../domain/requirement-queue.js'
import { ANALYSIS_FAILED, canRetryAnalysis, isTerminal } from '../domain/status.js'
import type { Repository } from '../records/repository.js'
import { fail, ok, type OperationResult } from './operation-result.js'

export const ANALYSIS_RETRY_SOURCE = 'system:analysis-retry'
export const QUEUED_ANALYSIS_SOURCE = 'system:intake'

export function queuedAnalysisSource(requirementVersion: number): string {
  return `${QUEUED_ANALYSIS_SOURCE}:v${requirementVersion}`
}

export function queuedAnalysisVersionOf(source: string): number | null {
  const match = /^system:intake:v([1-9]\d*)$/.exec(source)
  return match ? Number(match[1]) : null
}

export function analysisModeOf(source: string): AnalysisMode {
  if (source.startsWith(ANALYSIS_RETRY_SOURCE)) return 'auto'
  if (source.endsWith(':analysis-retry')) return 'manual'
  return 'initial'
}

export function analysisRetryNotBefore(attempts: readonly AnalysisAttempt[]): number | null {
  const latest = attempts.at(-1)
  if (latest?.failureKind === 'structural') return null
  const auto = attempts.filter((attempt) => attempt.kind === 'auto').length
  if (auto >= MAX_AUTO_ANALYSIS_RETRIES) return null
  const lastAt = Date.parse(latest?.createdAt ?? '')
  return Number.isFinite(lastAt) ? lastAt + autoRetryDelayMs(auto) : 0
}

export interface AnalysisQueueDeps {
  readonly config: ForgeLoopConfig
  readonly repo: Repository
  readonly queue: RequirementQueue
  readonly now: () => string
  readonly requestOperation: (input: {
    reqId: string
    action: 'analyze'
    by: string
    source: string
  }) => OperationResult
  readonly intakeQueuedRequirement: () => string | null
}

export class AnalysisQueue {
  constructor(private readonly deps: AnalysisQueueDeps) {}

  accepted(
    requirement: Requirement,
    input: { created: boolean; source: string; analyze: boolean },
  ): string {
    if (!input.created || !this.canSchedule(input)) return ''
    const entry = {
      requirementId: requirement.reqId,
      project: this.deps.config.project,
      enqueuedAt: requirement.versions[0]?.createdAt ?? this.deps.now(),
    }
    if (requirement.versions.length > 1) this.deps.queue.enqueueRevision(entry)
    else this.deps.queue.enqueue(entry)
    return this.start(requirement.reqId)
  }

  revised(requirement: Requirement, input: { source: string; analyze: boolean }): string {
    const shouldAnalyze = this.canSchedule(input) && !this.deps.repo.activeStop(requirement.reqId)
    this.deps.queue.rescheduleRevision(
      {
        requirementId: requirement.reqId,
        project: requirement.project,
        enqueuedAt: requirement.versions[0]?.createdAt ?? this.deps.now(),
      },
      shouldAnalyze,
    )
    return shouldAnalyze ? this.start(requirement.reqId) : ''
  }

  private canSchedule(input: { source: string; analyze: boolean }): boolean {
    const { autonomy } = this.deps.config
    return input.analyze && autonomy.enabled && sourceTrusted(input.source, autonomy)
  }

  private start(reqId: string): string {
    const started = this.deps.intakeQueuedRequirement() === reqId
    return started ? '；已入队并开始自动分析' : '；已入队，等待研发任务空闲'
  }

  enqueue(reqId: string, mode: 'explicit' | 'after-analysis' = 'explicit'): OperationResult {
    const requirement = this.deps.repo.getRequirement(reqId)
    if (!requirement) return fail('not_found', `未找到需求 ${reqId}`)
    if (isTerminal(requirement.status)) {
      return fail('terminal', `需求 ${reqId} 已处于终态 ${requirement.status}，不能入队`)
    }
    const analysis = this.deps.repo.latestAnalysis(reqId)
    if (!analysis || analysis.requirementVersion !== requirement.versions.length) {
      return fail('analysis_missing', `需求 ${reqId} 尚无当前版本的产品分析，不能入队`)
    }
    if (analysis.clarifications.length > 0) {
      return fail('clarification_required', `需求 ${reqId} 仍有待澄清项，不能入队`)
    }
    if (mode === 'after-analysis' && this.deps.queue.contains(reqId, this.deps.config.project)) {
      return ok(`需求 ${reqId} 已在队列中，保留原有位置`, { reqId, started: false })
    }
    this.deps.queue.enqueue({
      requirementId: reqId,
      project: this.deps.config.project,
      enqueuedAt: this.deps.now(),
    })
    const started = this.deps.intakeQueuedRequirement() === reqId
    return ok(
      started ? `需求 ${reqId} 已入队并开始自动推进` : `需求 ${reqId} 已入队，等待研发任务空闲`,
      { reqId, started },
    )
  }

  autoRetry(): string[] {
    const queued: string[] = []
    for (const requirement of this.deps.repo.listRequirements(this.deps.config.project)) {
      if (requirement.status !== ANALYSIS_FAILED) continue
      if (this.deps.repo.activeStop(requirement.reqId)) continue
      if (
        this.deps.repo.analysisStore.preparation(requirement.reqId, requirement.versions.length)
          ?.outcome === 'blocked'
      )
        continue
      const attempts = this.deps.repo.analysisAttempts(
        requirement.reqId,
        requirement.versions.length,
      )
      const notBefore = analysisRetryNotBefore(attempts)
      if (notBefore === null) continue
      const active = this.deps.repo
        .requestsFor(requirement.reqId)
        .some((request) => ['pending', 'claimed'].includes(request.state))
      if (active) continue
      if (Date.parse(this.deps.now()) < notBefore) continue
      const outcome = this.deps.requestOperation({
        reqId: requirement.reqId,
        action: 'analyze',
        by: 'system:analysis-retry',
        source: ANALYSIS_RETRY_SOURCE,
      })
      if (outcome.ok) queued.push(requirement.reqId)
    }
    return queued
  }

  retry(input: { reqId: string; by: string; source: string }): OperationResult {
    const requirement = this.deps.repo.getRequirement(input.reqId)
    if (!requirement) return fail('not_found', `未找到需求 ${input.reqId}`)
    if (isTerminal(requirement.status)) {
      return fail('terminal', `需求 ${input.reqId} 已处于终态 ${requirement.status}，不能重试`)
    }
    const preparation = this.deps.repo.analysisStore.preparation(
      input.reqId,
      requirement.versions.length,
    )
    const preparationBlocked =
      preparation?.outcome === 'blocked' && !this.deps.repo.activeStop(input.reqId)
    if (!canRetryAnalysis(requirement.status) && !preparationBlocked) {
      return fail('not_failed', `需求 ${input.reqId} 当前状态 ${requirement.status}，不能重新分析`)
    }
    if (this.deps.repo.activeStop(input.reqId)) {
      return fail('stopped', `需求 ${input.reqId} 已停止`)
    }
    if (
      !preparationBlocked &&
      this.deps.repo.latestAnalysis(input.reqId)?.requirementVersion === requirement.versions.length
    ) {
      return fail('already_analyzed', `需求 ${input.reqId} 的当前版本已有产品分析`)
    }
    const queued = this.deps.requestOperation({
      reqId: input.reqId,
      action: 'analyze',
      by: input.by,
      source: `${input.source}:analysis-retry`,
    })
    if (!queued.ok) return queued
    return ok(`已受理需求 ${input.reqId} 的产品分析重试：${queued.message}`, queued.data)
  }
}
