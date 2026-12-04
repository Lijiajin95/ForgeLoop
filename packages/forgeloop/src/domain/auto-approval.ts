export interface AutoApprovalFacts {
  /** 当前需求版本；批准必须绑定它。 */
  readonly requirementVersion: number
  /** 当前任务包版本。 */
  readonly planVersion: number
  /** 任务包声明依据的需求版本。 */
  readonly planRequirementVersion: number
  /** 当前仍待澄清的问题数；有未决业务问题时不能批准。 */
  readonly openClarifications: number
  readonly admissionDecision: 'admit' | 'block' | null
  readonly admissionRequirementVersion: number
  /** 已有批准时不再重复写入，原记录为准。 */
  readonly approvalPresent: boolean
}

export interface AutoApprovalDecision {
  readonly approve: boolean
  /** 拒绝原因；批准时为空。 */
  readonly reason: string
  /** 批准来源标识；只在批准时有值，模型与工具不能自行提供。 */
  readonly source: string
}

const REFUSED = (reason: string): AutoApprovalDecision => ({ approve: false, reason, source: '' })

/**
 * 需求阶段的自动批准判定：只依据已落库的材料身份与结论，不看模型自述。
 * 与人工批准共用同一份版本绑定校验，差别只在来源标识与触发者。
 */
export function autoApprovalDecision(facts: AutoApprovalFacts): AutoApprovalDecision {
  if (facts.approvalPresent) {
    return REFUSED(`需求已绑定任务包 v${facts.planVersion} 的批准；原记录为准，不重复写入`)
  }
  if (facts.planRequirementVersion !== facts.requirementVersion) {
    return REFUSED(
      `任务包依据需求 v${facts.planRequirementVersion}，当前是 v${facts.requirementVersion}；需要重新规划`,
    )
  }
  if (facts.openClarifications > 0) {
    return REFUSED(`仍有 ${facts.openClarifications} 个业务问题待澄清；不能批准`)
  }
  if (facts.admissionDecision === null) {
    return REFUSED('需求尚未通过系统准入；不能批准')
  }
  if (facts.admissionDecision !== 'admit') {
    return REFUSED('系统准入未通过；不能批准')
  }
  if (facts.admissionRequirementVersion !== facts.requirementVersion) {
    return REFUSED(
      `系统准入绑定需求 v${facts.admissionRequirementVersion}，当前是 v${facts.requirementVersion}；需要重新准入`,
    )
  }
  return {
    approve: true,
    reason: '',
    source: `system:approval:req-v${facts.requirementVersion}-plan-v${facts.planVersion}`,
  }
}
