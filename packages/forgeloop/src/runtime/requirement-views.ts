import type { Requirement } from '../domain/requirement.js'
import type { Repository, ServiceRequestRecord } from '../records/repository.js'
import { planForRevision, type TaskPlan } from '../domain/task-plan.js'
import { parsePlanReview, parseVerificationReport } from '../domain/verification.js'
import {
  boardTaskState,
  emptyBoardProgress,
  verificationForPlan,
  progressKey,
  taskIdOfFailureRound,
  verificationIsFresh,
} from './board.js'
import { bestEffortValue } from './best-effort.js'
import { MAX_ROUNDS_PER_GRANT } from '../domain/counting.js'

export function planReviewView(repo: Repository, reqId: string, planVersion: number): unknown {
  const record = repo.planReview(reqId, planVersion)
  if (!record) return null
  const review = bestEffortValue(() => parsePlanReview(record.reportJson), null)
  return {
    verdict: record.verdict,
    summary: review?.summary ?? '',
    blocking: review?.blocking ?? [],
    findings: review?.findings ?? [],
    verificationPlan: review?.verificationPlan ?? [],
    reportPath: record.reportPath,
    reportSha256: record.reportSha256,
    sessionId: record.sessionId,
    reviewedAt: record.reviewedAt,
  }
}

export function verificationView(
  repo: Repository,
  candidateIdentityOf: (
    plan: TaskPlan,
    artifacts: ReturnType<Repository['taskArtifacts']>,
  ) => string,
  input: {
    reqId: string
    plan: TaskPlan
    artifacts: ReturnType<Repository['taskArtifacts']>
  },
): unknown {
  const { reqId, plan, artifacts } = input
  const { commit, record } = verificationForPlan(repo, reqId, plan)
  if (!record) return null
  const report = bestEffortValue(() => parseVerificationReport(record.reportJson), null)
  const currentIdentity = (() => {
    if (commit !== null && commit.candidateSha256 !== '') return commit.candidateSha256
    try {
      return candidateIdentityOf(plan, artifacts)
    } catch {
      return ''
    }
  })()
  return {
    verdict: record.verdict,
    summary: report?.summary ?? '',
    blocking: report?.blocking ?? [],
    findings: report?.findings ?? [],
    scenarios: report?.scenarios ?? [],
    candidateSha256: record.candidateSha256,
    workspaceSha256: record.workspaceSha256,
    reportPath: record.reportPath,
    reportSha256: record.reportSha256,
    sessionId: record.sessionId,
    verifiedAt: record.verifiedAt,
    fresh: verificationIsFresh(record, currentIdentity, plan.requirementVersion),
  }
}

function remainingRoundsOf(
  reqId: string,
  grants: number,
  used: number,
  hooks: { remainingFailureRounds?: ((reqId: string) => number) | undefined },
): number | null {
  if (hooks.remainingFailureRounds) {
    const remaining = hooks.remainingFailureRounds(reqId)
    return Number.isFinite(remaining) ? remaining : null
  }
  return Math.max(0, grants * MAX_ROUNDS_PER_GRANT - used)
}

export function requirementFacts(repo: Repository, requirement: Requirement) {
  const plans = repo.taskPlans(requirement.reqId)
  const latestPlan = planForRevision(plans.at(-1), requirement.versions.length)
  const artifacts = latestPlan ? repo.taskArtifacts(requirement.reqId, latestPlan.planVersion) : []
  const runs = latestPlan ? repo.taskRuns(requirement.reqId, latestPlan.planVersion) : []
  const active = repo
    .requestsFor(requirement.reqId)
    .filter(({ state }) => state === 'pending' || state === 'claimed')
  return { plans, latestPlan, artifacts, runs, active }
}

export function buildRequirementView(
  repo: Repository,
  hooks: {
    requirement: Requirement
    candidateIdentityOf: (
      plan: TaskPlan,
      artifacts: ReturnType<Repository['taskArtifacts']>,
    ) => string
    requestView: (request: ServiceRequestRecord) => Record<string, unknown>
    /** 剩余失败轮次；不限时返回非有限值，由视图显示为“MAX”。缺省按历史额度公式计算。 */
    remainingFailureRounds?: ((reqId: string) => number) | undefined
  },
  facts = requirementFacts(repo, hooks.requirement),
): unknown {
  const { requirement } = hooks
  const requestView = hooks.requestView
  const latestAnalysis = repo.latestAnalysis(requirement.reqId)
  const { plans, latestPlan, artifacts, runs, active } = facts
  const approval = latestPlan ? repo.planApproval(requirement.reqId, latestPlan.planVersion) : null
  const recordedFailures = repo.failureRounds(requirement.reqId)
  const grants = repo.grantCount(requirement.reqId)
  return {
    reqId: requirement.reqId,
    project: requirement.project,
    status: requirement.status,
    blockedReason: requirement.blockedReason,
    source: requirement.source,
    submittedBy: requirement.submittedBy,
    createdAt: requirement.versions[0]?.createdAt ?? '',
    versions: requirement.versions.map((version) => ({
      version: version.version,
      text: version.text,
      createdAt: version.createdAt,
      revisedBy: version.revisedBy,
    })),
    analysis: latestAnalysis,
    plans: plans.map((plan) => ({
      planVersion: plan.planVersion,
      requirementVersion: plan.requirementVersion,
      tasks: plan.tasks.map((task) => task.taskId),
      createdAt: plan.createdAt,
    })),
    approval: approval
      ? {
          planVersion: approval.planVersion,
          approvedBy: approval.approvedBy,
          approvedAt: approval.approvedAt,
        }
      : null,
    planReview: latestPlan ? planReviewView(repo, requirement.reqId, latestPlan.planVersion) : null,
    verification: latestPlan
      ? verificationView(repo, hooks.candidateIdentityOf, {
          reqId: requirement.reqId,
          plan: latestPlan,
          artifacts,
        })
      : null,
    candidate: latestPlan ? repo.candidate(requirement.reqId, latestPlan.planVersion) : null,
    delivered: artifacts.map((artifact) => artifact.taskId),
    runs: runs.map((run) => ({ taskId: run.taskId, state: run.state, reason: run.reason })),
    failureRounds: recordedFailures.length,
    grants,
    failureRoundDetails: recordedFailures.map((round) => {
      const taskId = taskIdOfFailureRound(latestPlan, round.roundId)
      return {
        roundId: round.roundId,
        stage: round.stage,
        summary: round.summary,
        occurredAt: round.occurredAt,
        ...(taskId !== undefined && taskId !== '' ? { taskId } : {}),
      }
    }),
    grantQuota: {
      grants,
      used: recordedFailures.length,
      remaining: remainingRoundsOf(requirement.reqId, grants, recordedFailures.length, hooks),
    },
    pendingRequests: active.map(requestView),
  }
}

export type DeliveryProgress = ReturnType<typeof emptyBoardProgress>

export function deliveryProgress(
  plan: TaskPlan | null,
  delivered: ReadonlySet<string>,
  runs: ReturnType<Repository['taskRuns']>,
): DeliveryProgress {
  const runByTask = new Map(runs.map((run) => [run.taskId, run]))
  const progress = emptyBoardProgress(plan?.tasks.length ?? 0)
  for (const { taskId } of plan?.tasks ?? []) {
    const state = boardTaskState({ delivered: delivered.has(taskId), run: runByTask.get(taskId) })
    progress[progressKey(state)] += 1
  }
  return progress
}
