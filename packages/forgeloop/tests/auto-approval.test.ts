import { describe, expect, it } from 'vitest'
import { autoApprovalDecision } from '../src/domain/auto-approval.js'

const base = {
  requirementVersion: 2,
  planVersion: 3,
  planRequirementVersion: 2,
  openClarifications: 0,
  admissionDecision: 'admit' as const,
  admissionRequirementVersion: 2,
  approvalPresent: false,
}

describe('system approval decision', () => {
  it('approves when the plan and admission bind the current version', () => {
    const decision = autoApprovalDecision(base)
    expect(decision.approve).toBe(true)
    expect(decision.reason).toBe('')
    expect(decision.source).toBe('system:approval:req-v2-plan-v3')
  })

  it('refuses a stale plan that binds another requirement version', () => {
    const decision = autoApprovalDecision({ ...base, planRequirementVersion: 1 })
    expect(decision.approve).toBe(false)
    expect(decision.reason).toContain('任务包依据需求 v1')
  })

  it('refuses while questions stay open or admission has not passed', () => {
    expect(autoApprovalDecision({ ...base, openClarifications: 1 }).approve).toBe(false)
    expect(autoApprovalDecision({ ...base, admissionDecision: 'block' }).approve).toBe(false)
    expect(autoApprovalDecision({ ...base, admissionDecision: null }).approve).toBe(false)
  })

  it('refuses an admission that binds another requirement version', () => {
    const decision = autoApprovalDecision({ ...base, admissionRequirementVersion: 1 })
    expect(decision.approve).toBe(false)
    expect(decision.reason).toContain('系统准入绑定需求 v1')
  })

  it('refuses to approve twice and keeps the existing record authoritative', () => {
    const decision = autoApprovalDecision({ ...base, approvalPresent: true })
    expect(decision.approve).toBe(false)
    expect(decision.reason).toContain('原记录为准')
  })
})
