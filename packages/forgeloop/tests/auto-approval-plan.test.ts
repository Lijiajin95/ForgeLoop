import { describe, expect, it } from 'vitest'
import { autoApprovalOutcome } from '../src/runtime/auto-approval-plan.js'
import { APPROVED, PLAN_PROPOSED, TERMINAL_STATUSES } from '../src/domain/status.js'
import type { Repository } from '../src/records/repository.js'

interface RepoStub {
  getRequirement(reqId: string): Record<string, unknown> | null
  latestTaskPlan(reqId: string): Record<string, unknown> | null
  latestAdmission(reqId: string, version: number): Record<string, unknown> | null
  openClarifications(reqId: string): readonly unknown[]
  planApproval(reqId: string, planVersion: number): Record<string, unknown> | null
}

function isRepository(value: unknown): value is Repository {
  return typeof value === 'object' && value !== null
}

function repoOf(overrides: Partial<RepoStub>): Repository {
  const base: RepoStub = {
    getRequirement: (reqId) => ({ reqId, status: PLAN_PROPOSED, versions: [{}, {}] }),
    latestTaskPlan: (reqId) => ({ requirementId: reqId, planVersion: 1, requirementVersion: 2 }),
    latestAdmission: () => ({ decision: 'admit', requirementVersion: 2 }),
    openClarifications: () => [],
    planApproval: () => null,
    ...overrides,
  }
  if (!isRepository(base)) throw new Error('仓库桩必须是对象')
  return base
}

describe('auto approval outcome', () => {
  it('grants a bound approval when the plan and admission match the current version', () => {
    const outcome = autoApprovalOutcome(repoOf({}), 'req-1')
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) throw new Error('应批准')
    expect(outcome.data).toMatchObject({ reqId: 'req-1', planVersion: 1 })
    expect(outcome.data.source).toBe('system:approval:req-v2-plan-v1')
  })

  it('refuses a missing or terminal requirement', () => {
    expect(autoApprovalOutcome(repoOf({ getRequirement: () => null }), 'req-1').ok).toBe(false)
    const terminal = [...TERMINAL_STATUSES][0] ?? APPROVED
    const outcome = autoApprovalOutcome(
      repoOf({ getRequirement: (reqId) => ({ reqId, status: terminal, versions: [{}] }) }),
      'req-1',
    )
    expect(outcome.ok).toBe(false)
    if (outcome.ok) throw new Error('不应批准')
    expect(outcome.message).toContain('终态')
  })

  it('refuses when no task plan exists yet', () => {
    const outcome = autoApprovalOutcome(repoOf({ latestTaskPlan: () => null }), 'req-1')
    expect(outcome.ok).toBe(false)
    if (outcome.ok) throw new Error('不应批准')
    expect(outcome.message).toContain('还没有任务包')
  })

  it('refuses while a question is still open or the approval already exists', () => {
    const open = autoApprovalOutcome(repoOf({ openClarifications: () => ['q'] }), 'req-1')
    expect(open.ok).toBe(false)
    const existing = autoApprovalOutcome(
      repoOf({ planApproval: () => ({ source: 'owner' }) }),
      'req-1',
    )
    expect(existing.ok).toBe(false)
    if (existing.ok) throw new Error('不应批准')
    expect(existing.message).toContain('原记录为准')
  })

  it('refuses without an admission and blocks a refused admission', () => {
    const missing = autoApprovalOutcome(repoOf({ latestAdmission: () => null }), 'req-1')
    expect(missing.ok).toBe(false)
    if (missing.ok) throw new Error('不应批准')
    expect(missing.message).toContain('系统准入')

    const blocked = autoApprovalOutcome(
      repoOf({ latestAdmission: () => ({ decision: 'block', requirementVersion: 2 }) }),
      'req-1',
    )
    expect(blocked.ok).toBe(false)
  })

  it('refuses an admission bound to another requirement version', () => {
    const outcome = autoApprovalOutcome(
      repoOf({ latestAdmission: () => ({ decision: 'admit', requirementVersion: 1 }) }),
      'req-1',
    )
    expect(outcome.ok).toBe(false)
    if (outcome.ok) throw new Error('不应批准')
    expect(outcome.message).toContain('系统准入绑定需求 v1')
  })
})
