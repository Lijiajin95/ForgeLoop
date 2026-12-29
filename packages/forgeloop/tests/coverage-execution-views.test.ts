import { describe, expect, it } from 'vitest'
import {
  analysisProgressView,
  buildExecutionAttempts,
  buildExecutionStages,
  sessionRequirementView,
} from '../src/runtime/execution-views.js'
import type { TaskPlan } from '../src/domain/task-plan.js'
import type { Requirement } from '../src/domain/requirement.js'
import { Repository } from '../src/records/repository.js'

const page = {
  events: [],
  total: 0,
  offset: 0,
  limit: 100,
  truncated: false,
  stepCount: 0,
  startedAt: '',
  lastActivity: '',
  sessionIds: [],
}

const header = {
  startedAt: '',
  durationMs: 0,
  timedOut: false,
  aborted: false,
  exitCode: 0,
}

function requirement(): Requirement {
  return {
    reqId: 'req-1',
    project: 'demo',
    status: 'executing',
    blockedReason: '',
    source: 'test',
    submittedBy: 'owner',
    versions: [
      {
        version: 1,
        text: '实现一个改动',
        createdAt: '2026-01-01T00:00:00.000Z',
        revisedBy: 'owner',
        source: 'test',
      },
    ],
  }
}

function repositoryOf(overrides: Record<string, unknown> = {}): Repository {
  const members: Record<string, unknown> = {
    latestAnalysis: () => null,
    latestTaskPlan: () => null,
    planApproval: () => null,
    taskArtifacts: () => [],
    latestCommit: () => null,
    verification: () => null,
    verificationForCandidate: () => null,
    deploymentStore: { deploymentIntentsForRequirement: () => [] },
    ...overrides,
  }
  return new Proxy(Repository.prototype, {
    get: (_target, property) => {
      if (typeof property !== 'string') return undefined
      return members[property]
    },
  })
}

function plan(): TaskPlan {
  return {
    taskPlanId: 'plan-1',
    requirementId: 'req-1',
    project: 'demo',
    planVersion: 2,
    requirementVersion: 1,
    tasks: [],
    createdAt: '2026-01-01T00:00:00.000Z',
  }
}

describe('execution view fallbacks', () => {
  it('describes a pending attempt when nothing has run', () => {
    const attempts = buildExecutionAttempts({
      plan: plan(),
      task: { taskId: 'a' },
      run: null,
      artifact: null,
      page,
      hasDev: false,
      sessionId: '',
      rounds: [],
    })
    expect(attempts[0]).toMatchObject({
      attemptId: 'recent-recording',
      state: 'pending',
      lastActivity: '',
      available: false,
      reason: '没有找到该任务的执行记录文件 dev.jsonl',
    })
  })

  it('uses the run timestamp when the page has no activity', () => {
    const attempts = buildExecutionAttempts({
      plan: plan(),
      task: { taskId: 'a' },
      run: {
        requirementId: 'req-1',
        planVersion: 2,
        taskId: 'a',
        state: 'delivered',
        reason: '',
        executedSeconds: 0,
        updatedAt: '2026-01-01T01:00:00.000Z',
      },
      artifact: null,
      page,
      hasDev: true,
      sessionId: 'session-1',
      rounds: [],
    })
    expect(attempts[0]).toMatchObject({
      state: 'delivered',
      lastActivity: '2026-01-01T01:00:00.000Z',
      reason: '执行记录文件存在，但没有可公开事件',
    })
  })

  it('describes missing review and delivery records', () => {
    const stages = buildExecutionStages({
      run: null,
      artifact: null,
      page,
      sessionId: '',
      review: null,
      reviewSession: '',
      evidence: null,
      reviewPath: '',
      testLog: '',
      testLogPath: '',
      testHeader: header,
    })
    expect(stages).toMatchObject([
      { id: 'dev', state: 'pending' },
      { id: 'review', available: false, recordedAt: '', verdict: '' },
      { id: 'formal_test', available: false },
      { id: 'delivery', delivered: false, recordedAt: '', candidateSha256: '' },
    ])
  })

  it('summarizes a requirement without a plan', () => {
    const view = sessionRequirementView(repositoryOf(), requirement())
    expect(view).toMatchObject({
      reqId: 'req-1',
      version: 1,
      blockedReason: '',
      goal: '',
      scenarios: [],
      acceptanceCriteria: [],
      clarifications: [],
      planVersion: null,
      approved: false,
      delivered: 0,
      taskCount: 0,
    })
  })

  it('keeps the failure reason on the session view', () => {
    const view = sessionRequirementView(repositoryOf(), {
      ...requirement(),
      blockedReason: '产品分析失败（第 2 次）：问题输入必须提供 problem 块',
    })
    expect(view.blockedReason).toContain('产品分析失败')
  })

  it('summarizes a requirement with analysis and a plan', () => {
    const repository = repositoryOf({
      latestAnalysis: () => ({
        requirementVersion: 1,
        goal: '实现改动',
        scenarios: ['完成'],
        acceptanceCriteria: ['通过'],
        clarifications: ['无'],
      }),
      latestTaskPlan: () => plan(),
      planApproval: () => ({ planVersion: 2 }),
      taskArtifacts: () => [{}, {}],
    })
    const view = sessionRequirementView(repository, requirement())
    expect(view).toMatchObject({
      goal: '实现改动',
      scenarios: ['完成'],
      acceptanceCriteria: ['通过'],
      clarifications: ['无'],
      planVersion: 2,
      approved: true,
      delivered: 2,
      taskCount: 0,
    })
  })
})

describe('historical task and deployment evidence', () => {
  it('shows a delivered artifact even when the live run and timeline are gone', () => {
    const artifact = {
      requirementId: 'req-1',
      taskId: 'a',
      planVersion: 2,
      candidateSha256: 'verified',
      testEvidenceSha256: 'test',
      reviewSha256: 'review',
      acceptance: 'ok',
      authorizationSource: 'fixture',
      recordedAt: '2026-01-03T00:00:00Z',
      baselineCommit: 'base',
    }
    const common = { page, artifact, run: null, sessionId: '' }
    const attempts = buildExecutionAttempts({
      ...common,
      plan: plan(),
      task: { taskId: 'a' },
      hasDev: false,
      rounds: [],
    })
    const stages = buildExecutionStages({
      ...common,
      review: null,
      reviewSession: '',
      evidence: null,
      reviewPath: '',
      testLog: '',
      testLogPath: '',
      testHeader: header,
    })
    expect(attempts[0]).toMatchObject({ state: 'delivered', available: false })
    expect(stages[0]).toMatchObject({ id: 'dev', state: 'delivered' })
    expect(stages[3]).toMatchObject({ delivered: true, candidateSha256: 'verified' })
  })

  it('uses the newest pending deployment without calling it verified', () => {
    const intent = {
      intentId: 'd1',
      state: 'applying',
      targetId: 'test',
      artifactSha256: 'evidence',
      updatedAt: '2026-01-01T00:00:00Z',
    }
    const repo = repositoryOf({
      deploymentStore: { deploymentIntentsForRequirement: () => [intent] },
    })
    expect(sessionRequirementView(repo, requirement()).deployment).toEqual({
      pending: 1,
      verified: 0,
      latest: intent,
    })
    const verified = { ...intent, intentId: 'd0', state: 'verified', artifactSha256: 'released' }
    const mixed = repositoryOf({
      deploymentStore: { deploymentIntentsForRequirement: () => [intent, verified] },
    })
    expect(sessionRequirementView(mixed, requirement()).deployment).toEqual({
      pending: 1,
      verified: 1,
      latest: verified,
    })
    expect(sessionRequirementView(repositoryOf(), requirement()).deployment).toBeNull()
  })

  it('does not invent a retry timestamp for a requirement with no attempts or recorded version', () => {
    const repo = repositoryOf({
      analysisAttempts: () => [],
      activeStop: () => null,
      requestsFor: () => [],
      analysisStore: { preparation: () => null },
    })
    const view = analysisProgressView(
      repo,
      { ...requirement(), versions: [], status: 'analysis_failed' },
      false,
      false,
    )
    expect(view).toMatchObject({
      attemptCount: 0,
      retryNotBefore: null,
      phase: 'awaiting_retry',
      requirementVersion: 0,
    })
  })
})
