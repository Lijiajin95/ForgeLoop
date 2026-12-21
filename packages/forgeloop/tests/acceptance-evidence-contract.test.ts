import { describe, expect, it } from 'vitest'
import type { Requirement, RequirementAnalysis } from '../src/domain/requirement.js'
import type { PlannedTask, TaskPlan } from '../src/domain/task-plan.js'
import {
  ACCEPTANCE_EVIDENCE_CONTRACT,
  businessReviewPrompt,
  devPrompt,
  verificationExecutionPrompt,
} from '../src/runtime/prompts.js'

const requirement: Requirement = {
  reqId: 'req-1',
  project: 'demo',
  status: 'approved',
  blockedReason: '',
  submittedBy: 'owner',
  source: 'test',
  versions: [
    {
      version: 1,
      text: '返回 state、evidence、waitingFor、handler 四个字段',
      createdAt: '2026-12-21T00:00:00.000Z',
      revisedBy: 'owner',
      source: 'test',
    },
  ],
}

const task: PlannedTask = {
  taskId: 't1',
  goal: '实现四字段判定',
  files: ['packages/forgeloop/src/a.ts'],
  acceptance: '四字段可见',
  testCommand: ['node', '-e', '0'],
  dependsOn: [],
  limits: { limitSeconds: -1, maxFailureRounds: -1 },
  authorizationSource: '',
}

const plan: TaskPlan = {
  taskPlanId: 'plan-1',
  requirementId: 'req-1',
  project: 'demo',
  planVersion: 1,
  requirementVersion: 1,
  createdAt: '2026-12-21T00:00:00.000Z',
  tasks: [task],
}

const analysis: RequirementAnalysis = {
  analysisVersion: 1,
  requirementVersion: 1,
  inputKind: 'requirement',
  goal: '四字段判定',
  scenarios: ['自动推进关闭时返回 owner'],
  acceptanceCriteria: ['返回四字段'],
  businessRules: [],
  exceptions: [],
  nonGoals: [],
  clarifications: [],
  createdAt: '2026-12-21T00:00:00.000Z',
}

describe('acceptance evidence contract', () => {
  it('is shared by the dev, verification execution and business review prompts', () => {
    const dev = devPrompt({ requirement, plan, task, workdir: '/tmp/ws' })
    const execution = verificationExecutionPrompt({
      reqId: 'req-1',
      candidateSha256: 'c'.repeat(64),
      plan: { scenarios: [] },
    })
    const review = businessReviewPrompt({
      requirement,
      analysis,
      plan,
      candidateSha256: 'c'.repeat(64),
      commands: [],
    })
    for (const prompt of [dev, execution, review]) {
      expect(prompt).toContain(ACCEPTANCE_EVIDENCE_CONTRACT)
    }
    expect(ACCEPTANCE_EVIDENCE_CONTRACT).toContain('state、evidence、waitingFor、handler')
    expect(ACCEPTANCE_EVIDENCE_CONTRACT).toContain('错误对照必须命中业务断言')
  })
})
