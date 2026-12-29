import { describe, expect, it } from 'vitest'
import { sessionRequirementView } from '../src/runtime/execution-views.js'
import { Repository } from '../src/records/repository.js'
import type { Requirement } from '../src/domain/requirement.js'
import type { TaskPlan } from '../src/domain/task-plan.js'

function isRepository(value: unknown): value is Repository {
  return typeof value === 'object' && value !== null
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
  if (!isRepository(members)) throw new Error('仓库桩必须是对象')
  return members
}

function requirementOf(overrides: Partial<Requirement> = {}): Requirement {
  return {
    reqId: 'req-1',
    project: 'demo',
    status: 'specified',
    blockedReason: '',
    versions: [
      {
        version: 1,
        text: '给看板加状态过滤',
        createdAt: '2026-01-01T00:00:00.000Z',
        revisedBy: 'owner',
        source: 'dsh-session:s1:m1',
      },
    ],
    submittedBy: 'owner',
    source: 'dsh-session:s1:m1',
    ...overrides,
  }
}

function planOf(): TaskPlan {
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

describe('session view stage evidence', () => {
  it('shows only deployments for the build of a revised requirement', () => {
    const first = requirementOf()
    const requirement = requirementOf({
      versions: [
        ...first.versions,
        {
          version: 2,
          text: '增加筛选条件',
          createdAt: '2026-01-04',
          revisedBy: 'tester',
          source: 'test',
        },
      ],
    })
    const deploymentStore = {
      deploymentIntentsForRequirement: () => [
        { state: 'verified', artifactSha256: 'old' },
        { state: 'applying', artifactSha256: 'new' },
      ],
    }
    const repo = (version: number, artifact?: string) =>
      repositoryOf({
        deploymentStore,
        latestTaskPlan: () => ({ ...planOf(), requirementVersion: version }),
        candidateBuild: () => (artifact === undefined ? null : { artifactSha256: artifact }),
      })
    expect(sessionRequirementView(repo(1, 'old'), requirement).deployment).toBeNull()
    expect(sessionRequirementView(repo(2), requirement).deployment).toBeNull()
    expect(sessionRequirementView(repo(2, ''), requirement).deployment).toBeNull()
    expect(sessionRequirementView(repo(2, 'new'), requirement).deployment).toMatchObject({
      verified: 0,
      pending: 1,
      latest: { artifactSha256: 'new' },
    })
  })

  it('reports no verification when nothing was verified yet', () => {
    const view = sessionRequirementView(repositoryOf(), requirementOf())
    expect(view.verification).toBeNull()
    expect(view.deployment).toBeNull()
  })

  it('carries the verification verdict and its recorded time', () => {
    const view = sessionRequirementView(
      repositoryOf({
        latestTaskPlan: () => planOf(),
        verification: () => ({
          requirementVersion: 1,
          reqId: 'req-1',
          planVersion: 2,
          candidateSha256: 'sha-candidate',
          workspaceSha256: 'sha-workspace',
          verdict: 'block',
          reportJson: JSON.stringify({
            verdict: 'block',
            blocking: ['登录后白屏'],
            findings: [],
            summary: '用例失败',
            scenarios: [{ scenario: '登录', status: 'fail' }],
          }),
          reportPath: 'reports/v1.json',
          reportSha256: 'sha-report',
          sessionId: 'session-verify',
          verifiedAt: '2026-01-02T00:00:00.000Z',
        }),
      }),
      requirementOf(),
    )
    expect(view.verification).toMatchObject({
      verdict: 'block',
      blocking: ['登录后白屏'],
      verifiedAt: '2026-01-02T00:00:00.000Z',
    })
  })

  it('reports a delivery only from a verified deployment intent', () => {
    const view = sessionRequirementView(
      repositoryOf({
        deploymentStore: {
          deploymentIntentsForRequirement: () => [
            {
              intentId: 'intent-1',
              targetId: 'local',
              state: 'verified',
              artifactSha256: 'sha-artifact',
              updatedAt: '2026-01-03T00:00:00.000Z',
            },
            {
              intentId: 'intent-2',
              targetId: 'staging',
              state: 'applying',
              artifactSha256: 'sha-artifact',
              updatedAt: '2026-01-04T00:00:00.000Z',
            },
          ],
        },
      }),
      requirementOf(),
    )
    expect(view.deployment).toMatchObject({
      verified: 1,
      pending: 1,
      latest: { intentId: 'intent-1', state: 'verified' },
    })
  })

  it('does not read old intents as current verification', () => {
    const view = sessionRequirementView(
      repositoryOf({
        deploymentStore: {
          deploymentIntentsForRequirement: () => [
            {
              intentId: 'intent-old',
              targetId: 'local',
              state: 'verified',
              artifactSha256: 'sha-old',
              updatedAt: '2026-01-01T00:00:00.000Z',
            },
          ],
        },
      }),
      requirementOf(),
    )
    expect(view.deployment?.latest.artifactSha256).toBe('sha-old')
  })

  it('prefers the candidate verification once a commit exists', () => {
    const view = sessionRequirementView(
      repositoryOf({
        latestTaskPlan: () => planOf(),
        latestCommit: () => ({ candidateSha256: 'sha-commit', planVersion: 2 }),
        verificationForCandidate: () => ({
          requirementVersion: 1,
          verdict: 'pass',
          reportJson: JSON.stringify({
            verdict: 'pass',
            blocking: [],
            findings: [],
            scenarios: [{ scenario: '筛选', status: 'pass' }],
          }),
          candidateSha256: 'sha-commit',
          verifiedAt: '2026-01-02T00:00:00.000Z',
        }),
      }),
      requirementOf(),
    )
    expect(view.verification).toMatchObject({ verdict: 'pass', candidateSha256: 'sha-commit' })
  })

  it('keeps the verdict when the report cannot be parsed', () => {
    const view = sessionRequirementView(
      repositoryOf({
        latestTaskPlan: () => planOf(),
        verification: () => ({
          requirementVersion: 1,
          verdict: 'block',
          reportJson: 'not json',
          candidateSha256: 'sha-candidate',
          verifiedAt: '2026-01-02T00:00:00.000Z',
        }),
      }),
      requirementOf(),
    )
    expect(view.verification).toMatchObject({ verdict: 'block', summary: '', blocking: [] })
  })

  it('counts only registered pending states as pending', () => {
    const view = sessionRequirementView(
      repositoryOf({
        deploymentStore: {
          deploymentIntentsForRequirement: () => [
            {
              intentId: 'a',
              targetId: 'local',
              state: 'rejected',
              artifactSha256: 's',
              updatedAt: 't1',
            },
            {
              intentId: 'b',
              targetId: 'staging',
              state: 'verified',
              artifactSha256: 's',
              updatedAt: 't2',
            },
            {
              intentId: 'c',
              targetId: 'prod',
              state: 'verifying',
              artifactSha256: 's',
              updatedAt: 't3',
            },
          ],
        },
      }),
      requirementOf(),
    )
    expect(view.deployment).toMatchObject({ verified: 1, pending: 1 })
    expect(view.deployment?.latest.intentId).toBe('b')
  })

  it('reports the delivered material of the current plan', () => {
    const view = sessionRequirementView(
      repositoryOf({
        latestTaskPlan: () => planOf(),
        taskArtifacts: () => [
          {
            taskId: 't1',
            candidateSha256: 'cand0001',
            testEvidenceSha256: 'evid0001',
            recordedAt: '2026-01-06T00:00:00.000Z',
          },
          {
            taskId: 't2',
            candidateSha256: 'cand0002',
            testEvidenceSha256: 'evid0002',
            recordedAt: '2026-01-07T00:00:00.000Z',
          },
        ],
      }),
      requirementOf(),
    )
    expect(view.material).toMatchObject({
      taskId: 't2',
      candidateSha256: 'cand0002',
      recordedAt: '2026-01-07T00:00:00.000Z',
    })
  })

  it('reports no material when nothing was delivered', () => {
    expect(sessionRequirementView(repositoryOf(), requirementOf()).material).toBeNull()
  })

  it('keeps the first material when recorded times tie', () => {
    const view = sessionRequirementView(
      repositoryOf({
        latestTaskPlan: () => planOf(),
        taskArtifacts: () => [
          { taskId: 't1', candidateSha256: 'c1', recordedAt: '2026-01-06T00:00:00.000Z' },
          { taskId: 't2', candidateSha256: 'c2', recordedAt: '2026-01-06T00:00:00.000Z' },
        ],
      }),
      requirementOf(),
    )
    expect(view.material?.taskId).toBe('t1')
  })
})
