import { autoApprovalDecision } from '../domain/auto-approval.js'
import { isTerminal } from '../domain/status.js'
import type { Repository } from '../records/repository.js'

export interface AutoApprovalGrant {
  readonly reqId: string
  readonly planVersion: number
  readonly source: string
}

export type AutoApprovalOutcome =
  | { readonly ok: true; readonly data: AutoApprovalGrant }
  | { readonly ok: false; readonly message: string }

const refused = (message: string): AutoApprovalOutcome => ({ ok: false, message })

/**
 * 自动批准判定：按权威记录比对任务包、准入与澄清状态。
 * 批准来源固定由本函数给出，调用方不能注入。
 */
export function autoApprovalOutcome(repo: Repository, reqId: string): AutoApprovalOutcome {
  const requirement = repo.getRequirement(reqId)
  if (requirement === null) return refused(`未找到需求 ${reqId}`)
  if (isTerminal(requirement.status)) return refused(`需求已处于终态 ${requirement.status}`)
  const plan = repo.latestTaskPlan(reqId)
  if (plan === null) return refused(`需求 ${reqId} 还没有任务包；不能自动批准`)
  const admission = repo.latestAdmission(reqId, requirement.versions.length)
  const decision = autoApprovalDecision({
    requirementVersion: requirement.versions.length,
    planVersion: plan.planVersion,
    planRequirementVersion: plan.requirementVersion,
    openClarifications: repo.openClarifications(reqId).length,
    admissionDecision:
      admission === null ? null : admission.decision === 'admit' ? 'admit' : 'block',
    admissionRequirementVersion: admission?.requirementVersion ?? 0,
    approvalPresent: repo.planApproval(reqId, plan.planVersion) !== null,
  })
  if (!decision.approve) return refused(decision.reason)
  return { ok: true, data: { reqId, planVersion: plan.planVersion, source: decision.source } }
}
