import { describe, expect, it } from 'vitest'
import {
  BUSINESS_REVIEW_PROMPT_BUDGET_CHARS,
  boundedBusinessReviewPrompt,
  type BusinessReviewRawCommand,
} from '../src/runtime/prompts.js'
import type { Requirement, RequirementAnalysis } from '../src/domain/requirement.js'
import type { TaskPlan } from '../src/domain/task-plan.js'

function requirementWith(text: string): Requirement {
  return {
    reqId: 'req-budget',
    project: 'demo',
    status: 'specified',
    blockedReason: '',
    versions: [
      {
        version: 1,
        text,
        createdAt: '2026-11-03T10:00:00.000Z',
        revisedBy: 'owner',
        source: 'test',
      },
    ],
    submittedBy: 'owner',
    source: 'test',
  }
}

const analysis: RequirementAnalysis = {
  analysisVersion: 1,
  requirementVersion: 1,
  goal: '检查输出',
  scenarios: ['完成改动'],
  acceptanceCriteria: ['改动可见'],
  businessRules: [],
  exceptions: [],
  clarifications: [],
  createdAt: '2026-11-03T10:00:00.000Z',
}

const plan: TaskPlan = {
  taskPlanId: 'plan-budget-1',
  requirementId: 'req-budget',
  project: 'demo',
  planVersion: 1,
  requirementVersion: 1,
  tasks: [],
  createdAt: '2026-11-03T10:00:00.000Z',
}

function command(output: string, label = 'ok'): BusinessReviewRawCommand {
  return {
    label,
    argv: ['node', '-e', '0'],
    exitCode: 0,
    output,
    logPath: `/tmp/${label}.log`,
    logSha256: 'a'.repeat(64),
    candidateSha256: 'b'.repeat(64),
    attemptId: 'attempt-1',
  }
}

describe('boundedBusinessReviewPrompt', () => {
  it('keeps small prompts and includes the evidence tool hint only when offered', () => {
    const commands = [command('short output')]
    const plain = boundedBusinessReviewPrompt({
      requirement: requirementWith('实现改动'),
      analysis,
      plan,
      candidateSha256: 'c'.repeat(64),
      commands,
    })
    if (!plain.ok) throw new Error('expected prompt to fit the budget')
    expect(plain.prompt).toContain('short output')
    expect(plain.prompt).not.toContain('可调用')
    expect(plain.prompt.length).toBeLessThanOrEqual(BUSINESS_REVIEW_PROMPT_BUDGET_CHARS)

    const hinted = boundedBusinessReviewPrompt({
      requirement: requirementWith('实现改动'),
      analysis,
      plan,
      candidateSha256: 'c'.repeat(64),
      commands,
      evidenceTool: 'forgeloop_read_verification_evidence',
    })
    if (!hinted.ok) throw new Error('expected hinted prompt to fit the budget')
    expect(hinted.prompt).toContain('可调用 forgeloop_read_verification_evidence')
  })

  it('shrinks command evidence until the prompt fits the budget', () => {
    const commands = Array.from({ length: 30 }, (_, index) =>
      command('x'.repeat(200_000), `cmd-${String(index)}`),
    )
    const result = boundedBusinessReviewPrompt({
      requirement: requirementWith('需'.repeat(100_000)),
      analysis,
      plan,
      candidateSha256: 'c'.repeat(64),
      commands,
    })
    if (!result.ok) throw new Error('expected prompt to fit after shrinking evidence')
    expect(result.prompt.length).toBeLessThanOrEqual(BUSINESS_REVIEW_PROMPT_BUDGET_CHARS)
    expect(result.prompt).toContain('中间省略')
    expect(result.commands).toHaveLength(commands.length)
  })

  it('keeps references without the raw log when only the zero-width window fits', () => {
    const commands = Array.from({ length: 100 }, (_, index) =>
      command('RAW-LOG'.repeat(1000), `run-${index}`),
    )
    const result = boundedBusinessReviewPrompt({
      requirement: requirementWith('需'.repeat(270_000)),
      analysis,
      plan,
      candidateSha256: 'b'.repeat(64),
      commands,
      evidenceTool: 'forgeloop_read_verification_evidence',
    })
    if (!result.ok) throw new Error(`evidence references should fit: ${result.chars}`)
    expect(result.prompt.length).toBeLessThanOrEqual(320_000)
    expect(result.prompt).not.toContain('RAW-LOG')
    expect(result.prompt).toContain('中间省略 7000 字符')
    expect(result.prompt).toContain('/tmp/run-99.log')
    expect(result.prompt).toContain('forgeloop_read_verification_evidence')
  })

  it('refuses to send a prompt that cannot fit the budget', () => {
    const result = boundedBusinessReviewPrompt({
      requirement: requirementWith('需'.repeat(BUSINESS_REVIEW_PROMPT_BUDGET_CHARS + 20_000)),
      analysis,
      plan,
      candidateSha256: 'c'.repeat(64),
      commands: [command('short output')],
    })
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected prompt to exceed the budget')
    expect(result.chars).toBeGreaterThan(BUSINESS_REVIEW_PROMPT_BUDGET_CHARS)
  })
})
