import { CANCELLED, isTerminal } from './status.js'

export interface CommitBindingFacts {
  readonly requirementExists: boolean
  readonly status: string
  readonly stopped: boolean
  readonly requirementVersion: number
  readonly planVersion: number
  readonly planRequirementVersion: number
  readonly candidateRequirementVersion: number
  readonly authorizedPlanVersion: number | null
  readonly authorizationDetail: string
  readonly latestCandidateSha256: string | null
  readonly candidateSha256: string
}

export type CommitBindingDecision = { ok: true } | { ok: false; detail: string }

const blocked = (detail: string): CommitBindingDecision => ({ ok: false, detail })

export function commitBindingDecision(facts: CommitBindingFacts): CommitBindingDecision {
  if (!facts.requirementExists) return blocked('需求已不存在；旧候选不能提交')
  if (facts.status === CANCELLED) return blocked('需求已取消；旧候选不能提交')
  if (isTerminal(facts.status)) {
    return blocked(`需求已处于终态 ${facts.status}；旧候选不能提交`)
  }
  if (facts.stopped) return blocked('需求已收到停止请求；旧候选不能提交')
  if (
    facts.planRequirementVersion !== facts.requirementVersion ||
    facts.candidateRequirementVersion !== facts.requirementVersion
  ) {
    return blocked('需求版本已变化；旧候选不能提交')
  }
  if (facts.authorizedPlanVersion === null) {
    return blocked(`任务包授权已失效：${facts.authorizationDetail}`)
  }
  if (facts.planVersion !== facts.authorizedPlanVersion) {
    return blocked('任务包已被新版本替换；旧候选不能提交')
  }
  if (facts.latestCandidateSha256 !== facts.candidateSha256) {
    return blocked('已有更新的候选；旧候选不能提交')
  }
  return { ok: true }
}
