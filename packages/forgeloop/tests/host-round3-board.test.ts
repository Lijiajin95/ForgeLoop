import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { buildStatusBoard, buildProjectFacts } from '../src/runtime/board.js'
import { sha256OfText } from '../src/domain/delivery.js'
import type { TaskPlan } from '../src/domain/task-plan.js'

const reqId = 'req-host'
const project = 'test'
const now = '2026-12-12T09:00:00Z'
let repository: Repository
beforeEach(() => {
  repository = new Repository(Database.open(':memory:'))
  repository.submit({
    project,
    reqId,
    now,
    source: 'test',
    submittedBy: 'fixture',
    text: '历史看板',
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  repository.close()
})

function proposedPlan() {
  const plan: TaskPlan = {
    requirementId: reqId,
    project,
    taskPlanId: 'p1',
    planVersion: 2,
    requirementVersion: 1,
    createdAt: now,
    tasks: [
      {
        taskId: 't1',
        goal: '补充文档',
        files: ['docs/a.md'],
        acceptance: '文档可读',
        testCommand: ['node', '--version'],
        dependsOn: [],
        limits: { limitSeconds: 100, maxFailureRounds: 3 },
        authorizationSource: '',
      },
    ],
  }
  repository.recordTaskPlan(plan)
  const existing = repository.getRequirement(reqId)
  if (!existing) throw new Error('Missing test requirement')
  vi.spyOn(repository, 'listRequirements').mockReturnValue([
    { ...existing, status: 'plan_proposed' },
  ])
  return plan
}

describe('older board records and incomplete evidence', () => {
  it('keeps the request identity and leaves unavailable version times blank', () => {
    const existing = repository.getRequirement(reqId)
    if (!existing) throw new Error('Missing test requirement')
    vi.spyOn(repository, 'listRequirements').mockReturnValue([{ ...existing, versions: [] }])
    const facts = buildProjectFacts({ repository, project, now })
    expect(facts.requirements).toMatchObject([
      { reqId, title: reqId, version: 0, createdAt: '', updatedAt: '' },
    ])
    const board = buildStatusBoard({ repository, project, now })
    expect(board.requirements).toMatchObject([{ reqId, updatedAt: '', planVersion: null }])
    expect(board.tasks).toEqual([])
  })

  it('keeps optional rule lists out of search and ties the open question to its analysis revision', () => {
    const createdAt = '2026-12-12T09:05:00Z'
    vi.spyOn(repository, 'latestAnalysis').mockReturnValue({
      analysisVersion: 4,
      requirementVersion: 1,
      createdAt,
      goal: '归档导出',
      scenarios: [],
      clarifications: ['包含历史版本吗？'],
      acceptanceCriteria: [],
    })
    const board = buildStatusBoard({ repository, project, now, query: '归档导出' })
    expect(board.requirements).toHaveLength(1)
    expect(board.issues).toContainEqual(
      expect.objectContaining({
        issueId: 'clarification:req-host:v4:0',
        title: '包含历史版本吗？',
        createdAt,
        detail: '分析 v4 有待澄清项；回答前不进入实现',
      }),
    )
    expect(
      buildStatusBoard({ repository, project, now, query: 'undefined' }).requirements,
    ).toHaveLength(0)
  })

  it.each(['pass', 'block'] as const)(
    'keeps the true denial reason for a %s plan review without authorization',
    (verdict) => {
      const plan = proposedPlan()
      const reportJson =
        verdict === 'pass'
          ? JSON.stringify({
              verdict,
              blocking: [],
              findings: [],
              summary: '可实施',
              verification_plan: [
                {
                  scenario: '打开',
                  acceptance_criterion: '文档可读',
                  method: '读取',
                  required: true,
                },
              ],
            })
          : 'not-json'
      repository.recordPlanReview({
        requirementId: reqId,
        planVersion: 2,
        requirementVersion: 1,
        planSha256: sha256OfText(JSON.stringify(plan)),
        verdict,
        reportJson,
        reportPath: 'review.json',
        reportSha256: sha256OfText(reportJson),
        sessionId: 'test-session',
        reviewedAt: now,
      })
      const board = buildStatusBoard({ repository, project, now })
      const issue = board.issues.find((item) => item.kind === 'approval')
      if (verdict === 'block') {
        expect(issue).toMatchObject({
          severity: 'blocking',
          title: '任务包 v2 实现前评审阻断',
          detail: '',
        })
      } else {
        expect(issue).toMatchObject({
          severity: 'attention',
          title: '任务包 v2 待批准',
          detail: '未获得系统准入或人工批准；不能进入研发',
        })
      }
      expect(board.tasks[0]).toMatchObject({
        planVersion: 2,
        state: 'pending',
        failureReason: '',
        failureAdvice: null,
      })
    },
  )

  it('keeps the current run failure and does not leak it into the next status', () => {
    proposedPlan()
    const run = {
      requirementId: reqId,
      planVersion: 2,
      taskId: 't1',
      reason: '材料缺失',
      updatedAt: now,
      executedSeconds: 2,
    }
    repository.recordTaskRun({ ...run, state: 'failed' })
    const failed = buildStatusBoard({ repository, project, now }).tasks[0]
    expect(failed).toMatchObject({ state: 'failed', failureReason: '材料缺失' })
    expect(failed?.failureAdvice).not.toBeNull()
    repository.recordTaskRun({ ...run, state: 'running' })
    expect(buildStatusBoard({ repository, project, now }).tasks[0]).toMatchObject({
      state: 'running',
      failureReason: '',
      failureAdvice: null,
    })
  })
})
