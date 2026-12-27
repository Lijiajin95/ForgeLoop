import type { Repository } from '../records/repository.js'
import { candidateBaseline } from '../records/architecture-delivery.js'
import { architectureCommitSha } from '../records/architecture-metrics.js'
import type { ClarificationAnswer, ClarificationQuestion } from '../domain/analysis.js'
import {
  classifySpecChange,
  specChanges,
  specTraceability,
  type SpecChangeImpact,
  type SpecChanges,
  type TraceabilityRow,
} from '../domain/spec.js'
import { analysisSpecOf, requirementStageGaps, type StageGap } from '../domain/spec.js'
import { parsePlanReview } from '../domain/verification.js'
import {
  traceabilityOfRecord,
  type AcceptanceEvidenceRow,
} from '../domain/verification-record-trace.js'
import type { RequirementReview } from '../domain/review.js'
import type { AssumptionResult } from '../domain/assumption-result.js'
import type { ChangeImpactRecord, SpecCheckRecord } from '../domain/requirement-history.js'

export interface RequirementDetailExtras {
  readonly executionBaseline?: ReturnType<typeof candidateBaseline>
  readonly analysisHistory: ReturnType<Repository['analyses']>
  readonly clarificationHistory: {
    readonly questions: readonly ClarificationQuestion[]
    readonly answers: readonly ClarificationAnswer[]
  }
  readonly specChanges: SpecChanges
  /** 最近两次分析的结构性差异分类：none 表示没有可验收变化，invalid 需要重新验证。 */
  readonly changeImpact: SpecChangeImpact
  /** 需求阶段的追踪矩阵：每个业务要点到验收项、样例、依据、界面、质量与数据的关联。 */
  readonly traceability: readonly TraceabilityRow[]
  /** 验证阶段的追踪：每个必过验收项到用例、检查、实际结果与证据、候选和报告身份。 */
  readonly verificationTraceability: readonly AcceptanceEvidenceRow[]
  /** 需求评审记录，按版本排列；只展示，不改变准入。 */
  readonly reviews: readonly RequirementReview[]
  /** 假设验证结果，按分析版本与假设编号绑定。 */
  readonly assumptionResults: readonly AssumptionResult[]
  /** 已归档的变更影响，按分析版本递增。 */
  readonly changeImpactHistory: readonly ChangeImpactRecord[]
  /** 最新分析的规格校验归档。 */
  readonly specCheck: SpecCheckRecord | null
  readonly businessContext: ReturnType<Repository['businessContextChanges']>
  readonly analysisInvalidations: ReturnType<Repository['analysisInvalidations']>
  readonly documents: ReturnType<Repository['documentsOf']>
  readonly installableDelivery: ReturnType<Repository['installableDeliveryStore']['latest']>
  /** 产品阶段：按需求版本与尝试时间排列的分析尝试，含失败的公开原因与已记录工具名。 */
  readonly analysisActivity: readonly AnalysisAttemptView[]
  /** 验证阶段：按候选与尝试排列的验证记录，含结论、失败分类与阻塞原因。 */
  readonly verificationActivity: readonly VerificationAttemptView[]
  /** 原生子 Agent 的父／子会话、角色、尝试与执行状态。 */
  readonly sessionLineage: readonly SessionLineageView[]
  /** 研发阶段每次请求产品澄清的记录，含对应的需求版本。 */
  readonly devClarifications: ReturnType<Repository['devClarifications']>
  readonly devClarificationCount: number
  /** 当前分析版本仍缺的需求阶段材料；只报告，不改变准入结论。 */
  readonly stageGaps: readonly StageGap[]
}

/** 一次阶段活动最多返回最近多少条；页面只需要可读摘要，完整轨迹留在证据目录。 */
export const STAGE_ACTIVITY_LIMIT = 50

export interface AnalysisAttemptView {
  readonly requirementVersion: number
  readonly attempt: number
  readonly kind: string
  readonly outcome: string
  readonly detail: string
  readonly model: string
  readonly toolCalls: readonly string[]
  readonly createdAt: string
}

export interface SessionLineageView {
  readonly childSessionId: string
  readonly parentSessionId: string
  readonly role: string
  readonly attempt: number
  readonly phase: string
  readonly workKey: string
  readonly state: string
  readonly detail: string
  readonly createdAt: string
  readonly settledAt: string
}

export interface VerificationAttemptView {
  readonly attemptId: string
  readonly planVersion: number
  readonly candidateSha256: string
  readonly attemptNumber: number
  readonly requirementVersion: number
  readonly verdict: string
  readonly failureKind: string
  readonly blocking: readonly string[]
  readonly reason: string
  readonly sessionId: string
  readonly verifiedAt: string
}

function currentBaseline(
  repo: Repository,
  requirement: ReturnType<Repository['getRequirement']>,
  plan: ReturnType<Repository['latestTaskPlan']>,
) {
  if (
    !plan ||
    !requirement ||
    plan.project !== requirement.project ||
    plan.requirementVersion !== requirement.versions.length
  )
    return {}
  const candidate = repo.latestCodeCandidate(requirement.reqId, plan.planVersion)
  if (
    !candidate ||
    candidate.requirementVersion !== plan.requirementVersion ||
    !architectureCommitSha(candidate.baselineCommit) ||
    !architectureCommitSha(candidate.snapshotCommit) ||
    !/^[a-f0-9]{64}$/.test(candidate.candidateSha256)
  )
    return {}
  return {
    executionBaseline: candidateBaseline(repo.architectureObservations.db, plan.project, candidate),
  }
}

export function requirementDetailExtras(
  repository: Repository,
  reqId: string,
): RequirementDetailExtras {
  const analyses = repository.analyses(reqId)
  const requirement = repository.getRequirement(reqId)
  const latest = analyses.at(-1) ?? null
  const previous = analyses.length > 1 ? (analyses.at(-2) ?? null) : null
  const analysisAttempts = repository.analysisAttempts(reqId)
  const verificationAttempts = repository.verificationAttempts(reqId)
  const plan = repository.latestTaskPlan(reqId)
  return {
    ...currentBaseline(repository, requirement, plan),
    analysisHistory: analyses,
    clarificationHistory: {
      questions: repository.clarificationQuestions(reqId),
      answers: repository.clarificationAnswers(reqId),
    },
    specChanges: specChanges(previous, latest),
    changeImpact: classifySpecChange(previous, latest),
    traceability: latest ? specTraceability(analysisSpecOf(latest), plan?.tasks ?? []) : [],
    verificationTraceability: verificationTraceabilityOf(repository, reqId, latest, plan),
    reviews: repository.reviews(reqId),
    assumptionResults: repository.assumptionResults(reqId),
    changeImpactHistory: repository.requirementHistoryStore.changeImpacts(reqId),
    specCheck: latest
      ? repository.requirementHistoryStore.specCheck(reqId, latest.analysisVersion)
      : null,
    businessContext: repository.businessContextChanges(reqId),
    analysisInvalidations: repository.analysisInvalidations(reqId),
    documents: repository.documentsOf(reqId),
    installableDelivery: repository.installableDeliveryStore.latest(reqId),
    analysisActivity: analysisAttempts.slice(-STAGE_ACTIVITY_LIMIT).map((attempt) => ({
      requirementVersion: attempt.requirementVersion,
      attempt: attempt.attempt,
      kind: attempt.kind,
      outcome: attempt.outcome,
      detail: attempt.detail,
      model: attempt.model,
      toolCalls: attempt.toolCalls,
      createdAt: attempt.createdAt,
    })),
    verificationActivity: verificationAttempts.slice(-STAGE_ACTIVITY_LIMIT).map((attempt) => ({
      attemptId: attempt.attemptId,
      planVersion: attempt.planVersion,
      candidateSha256: attempt.candidateSha256,
      attemptNumber: attempt.attemptNumber,
      requirementVersion: attempt.requirementVersion,
      verdict: attempt.verdict,
      failureKind: attempt.failureKind,
      blocking: attempt.blocking,
      reason: attempt.reason,
      sessionId: attempt.sessionId,
      verifiedAt: attempt.verifiedAt,
    })),
    sessionLineage: repository.lineage.sessionLinksForRequirement(reqId).map((link) => ({
      childSessionId: link.childSessionId,
      parentSessionId: link.parentSessionId,
      role: link.role,
      attempt: link.attempt,
      phase: link.phase,
      workKey: link.workKey,
      state: link.state,
      detail: link.detail,
      createdAt: link.createdAt,
      settledAt: link.settledAt,
    })),
    devClarifications: repository.devClarifications(reqId),
    devClarificationCount: repository.devClarificationCount(reqId),
    stageGaps: latest
      ? requirementStageGaps(
          analysisSpecOf(latest),
          requirement?.versions.map((version) => version.text) ?? [],
        )
      : [],
  }
}

function verificationTraceabilityOf(
  repository: Repository,
  reqId: string,
  analysis: ReturnType<Repository['latestAnalysis']>,
  plan: ReturnType<Repository['latestTaskPlan']>,
): readonly AcceptanceEvidenceRow[] {
  if (!analysis || !plan) return []
  const review = repository.planReview(reqId, plan.planVersion)
  if (!review) return []
  try {
    return traceabilityOfRecord({
      analysis,
      design: parsePlanReview(review.reportJson).verificationPlan,
      record: repository.verification(reqId, plan.planVersion),
    })
  } catch {
    return []
  }
}
