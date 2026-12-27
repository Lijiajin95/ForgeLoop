import { isTerminal } from '../domain/status.js'
import { decisionSourceTrusted } from '../domain/commitment-resolution.js'
import type { CommitmentConflict } from '../domain/spec.js'
import type { Repository } from '../records/repository.js'
import { fail, ok, type OperationResult } from './operation-result.js'

export interface CommitmentDecisionInput {
  readonly reqId: string
  readonly existingReqId: string
  readonly decision: 'revise' | 'replace' | 'reject'
  readonly reason: string
  readonly by: string
  readonly source: string
  readonly decisionId?: string
}

export interface CommitmentDecisionDeps {
  readonly repo: Repository
  readonly owner: string
  readonly now?: () => string
}

function conflictsFor(repo: Repository, reqId: string): CommitmentConflict[] {
  const seen = new Set<string>()
  const conflicts: CommitmentConflict[] = []
  for (const analysis of repo.analyses(reqId)) {
    for (const conflict of analysis.conflicts ?? []) {
      if (seen.has(conflict.existingReqId)) continue
      seen.add(conflict.existingReqId)
      conflicts.push(conflict)
    }
  }
  return conflicts
}

function reuseDecision(
  deps: CommitmentDecisionDeps,
  input: CommitmentDecisionInput,
  version: number,
  decisionId: string,
): OperationResult | null {
  const stored = deps.repo.commitments.customerDecision(decisionId)
  if (!stored) return fail('decision_not_found', `未找到客户决定 ${decisionId}`)
  if (stored.reqId !== input.reqId) {
    return fail(
      'decision_cross_requirement',
      `客户决定 ${stored.decisionId} 属于需求 ${stored.reqId}，不能复用到 ${input.reqId}`,
    )
  }
  if (stored.existingReqId !== input.existingReqId) {
    return fail(
      'decision_commitment_mismatch',
      `客户决定 ${stored.decisionId} 针对承诺 ${stored.existingReqId}，与 ${input.existingReqId} 不一致`,
    )
  }
  if (stored.requirementVersion !== version) {
    return fail(
      'decision_expired',
      `客户决定 ${stored.decisionId} 绑定需求 v${stored.requirementVersion}，当前是 v${version}`,
    )
  }
  if (stored.decidedBy !== deps.owner) {
    return fail(
      'identity_mismatch',
      `客户决定 ${stored.decisionId} 由 ${stored.decidedBy || '（空）'} 记录，与所有者不一致`,
    )
  }
  if (stored.decision !== input.decision) {
    return fail(
      'decision_mismatch',
      `客户决定 ${stored.decisionId} 是 ${stored.decision}，与 ${input.decision} 不一致`,
    )
  }
  return null
}

function hasText(value: string | undefined): value is string {
  return value !== undefined && value !== ''
}

export function resolveCommitment(
  deps: CommitmentDecisionDeps,
  input: CommitmentDecisionInput,
): OperationResult {
  const requirement = deps.repo.getRequirement(input.reqId)
  if (!requirement) return fail('not_found', `未找到需求 ${input.reqId}`)
  if (isTerminal(requirement.status)) {
    return fail('terminal', `需求 ${input.reqId} 已处于终态 ${requirement.status}`)
  }
  if (input.by !== deps.owner) {
    return fail(
      'identity_mismatch',
      `客户决定必须由所有者 ${deps.owner} 记录，实际是 ${input.by || '（空）'}`,
    )
  }
  if (!decisionSourceTrusted(input.source)) {
    return fail('untrusted_source', `客户决定来源不可信：${input.source || '（空）'}`)
  }
  if (!input.reason.trim()) {
    return fail('reason_required', '客户决定必须说明理由，便于回查取舍')
  }
  const version = requirement.versions.length
  const decisionId = input.decisionId
  if (hasText(decisionId)) {
    const reused = reuseDecision(deps, input, version, decisionId)
    if (reused) return reused
  }
  if (
    !conflictsFor(deps.repo, input.reqId).some((item) => item.existingReqId === input.existingReqId)
  ) {
    return fail(
      'commitment_not_found',
      `需求 ${input.reqId} 没有与 ${input.existingReqId} 的已知承诺冲突`,
    )
  }
  const recorded = deps.repo.commitments.recordCustomerDecision({
    reqId: input.reqId,
    requirementVersion: version,
    existingReqId: input.existingReqId,
    decision: input.decision,
    decidedBy: input.by,
    decisionSource: input.source,
    reason: input.reason,
    decidedAt: deps.now?.() ?? new Date().toISOString(),
    ...(hasText(decisionId) ? { decisionId } : {}),
  })
  if (input.decision === 'reject') {
    deps.repo.setStatus(input.reqId, 'rejected', `客户决定拒绝：${input.reason}`)
    return ok(`已记录客户决定 ${recorded.decisionId}：拒绝需求 ${input.reqId}`, {
      decisionId: recorded.decisionId,
      decision: recorded.decision,
      requirementVersion: version,
    })
  }
  return ok(`已记录客户决定 ${recorded.decisionId}：${recorded.decision} ${input.existingReqId}`, {
    decisionId: recorded.decisionId,
    decision: recorded.decision,
    requirementVersion: version,
  })
}
