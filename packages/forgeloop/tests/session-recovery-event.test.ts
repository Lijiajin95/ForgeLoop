import { describe, expect, it } from 'vitest'
import type { Requirement, RequirementAnalysis } from '../src/domain/requirement.js'
import { publishRecoveredAnalysis } from '../src/session/recovery.js'
import { asyncResult } from './support/runtime.js'

const requirement: Requirement = {
  reqId: 'req-1',
  project: 'demo',
  status: 'draft',
  blockedReason: '',
  source: 'dsh-session:session-biz:message-1',
  submittedBy: 'owner',
  versions: [
    {
      version: 1,
      text: '门店订单筛选',
      createdAt: '2026-12-01T00:00:00.000Z',
      revisedBy: 'owner',
      source: 'test',
    },
  ],
}

const analysis: RequirementAnalysis = {
  analysisVersion: 1,
  requirementVersion: 1,
  inputKind: 'requirement',
  goal: '支持筛选',
  scenarios: ['筛选'],
  businessRules: [],
  exceptions: [],
  nonGoals: [],
  acceptanceCriteria: ['只显示匹配'],
  clarifications: [],
  model: 'm',
  promptVersion: 'p',
  toolCalls: [],
  createdAt: '2026-12-01T00:00:00.000Z',
}

function fake(): {
  appended: Array<{ type: string; data: Record<string, unknown> }>
  ctx: Record<string, unknown>
} {
  const appended: Array<{ type: string; data: Record<string, unknown> }> = []
  const ctx = {
    agents: {
      get: () => ({
        session: {
          append: (type: string, data: Record<string, unknown>) => {
            appended.push({ type, data })
          },
        },
      }),
    },
  }
  return { appended, ctx }
}

describe('publishRecoveredAnalysis', () => {
  it('appends the analysis event to the business session', async () => {
    const { appended, ctx } = fake()
    await publishRecoveredAnalysis(
      ctx,
      { repo: { latestAnalysis: () => analysis }, now: () => '2026-12-01T00:00:00.000Z' },
      requirement,
      { state: 'done', detail: '' },
    )
    expect(appended[0]?.type).toBe('plugin:forgeloop/analysis')
    expect(appended[0]?.data).toMatchObject({ reqId: 'req-1', goal: '支持筛选' })
  })

  it('appends an analysis error when recovery failed', async () => {
    const { appended, ctx } = fake()
    await publishRecoveredAnalysis(
      ctx,
      { repo: { latestAnalysis: () => null }, now: () => '2026-12-01T00:00:00.000Z' },
      requirement,
      { state: 'failed', detail: '模型不可用' },
    )
    expect(appended[0]?.type).toBe('plugin:forgeloop/error')
    expect(appended[0]?.data).toMatchObject({
      reqId: 'req-1',
      kind: 'analysis',
      message: '模型不可用',
    })
  })

  it('fills optional analysis fields when the record is sparse', async () => {
    const { appended, ctx } = fake()
    const sparse: RequirementAnalysis = {
      analysisVersion: 2,
      requirementVersion: 1,
      goal: '稀疏',
      scenarios: [],
      acceptanceCriteria: [],
      clarifications: [],
      createdAt: '2026-12-01T00:00:00.000Z',
    }
    await publishRecoveredAnalysis(
      ctx,
      { repo: { latestAnalysis: () => sparse }, now: () => '2026-12-01T00:00:00.000Z' },
      requirement,
      { state: 'done', detail: '' },
    )
    expect(appended[0]?.data).toMatchObject({
      businessRules: [],
      exceptions: [],
      nonGoals: [],
      model: '',
      promptVersion: '',
      toolCalls: [],
    })
  })

  it('returns without a parent session and skips missing analyses', async () => {
    const { appended, ctx } = fake()
    await publishRecoveredAnalysis(
      ctx,
      { repo: { latestAnalysis: () => null }, now: () => '2026-12-01T00:00:00.000Z' },
      { ...requirement, source: 'test' },
      { state: 'done', detail: '' },
    )
    await publishRecoveredAnalysis(
      ctx,
      { repo: { latestAnalysis: () => null }, now: () => '2026-12-01T00:00:00.000Z' },
      requirement,
      { state: 'done', detail: '' },
    )
    expect(appended).toHaveLength(0)
  })

  it('releases a parent agent it resumed itself', async () => {
    const appended: Array<{ type: string; data: unknown }> = []
    let disposed = 0
    const ctx = {
      agents: {
        get: () => undefined,
        resume: () =>
          asyncResult(() => ({
            agent: {
              session: { append: (type: string, data: unknown) => appended.push({ type, data }) },
            },
            dispose: () =>
              asyncResult(() => {
                disposed += 1
              }),
          })),
      },
    }
    await publishRecoveredAnalysis(
      ctx,
      { repo: { latestAnalysis: () => analysis }, now: () => '2026-12-01T00:00:00.000Z' },
      requirement,
      { state: 'done', detail: '' },
    )
    expect(appended).toHaveLength(1)
    expect(disposed).toBe(1)
  })
})
