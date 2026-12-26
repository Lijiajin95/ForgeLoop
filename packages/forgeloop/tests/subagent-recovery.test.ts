import { afterEach, describe, expect, it } from 'vitest'
import type { Requirement, RequirementAnalysis } from '../src/domain/requirement.js'
import type { AnalysisAttempt, AnalysisFailureKind } from '../src/domain/analysis.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import type { SessionLinkRecord } from '../src/records/session-lineage-store.js'
import { ExecutionPlan } from '../src/runtime/execution-plan.js'
import {
  recoverInterruptedSubagents,
  type SubagentRecoveryDeps,
} from '../src/runtime/subagent-recovery.js'
import { resolveConfig } from '../src/config.js'
import { requireValue } from './support/runtime.js'
import { asyncResult } from './support/runtime.js'

const NOW = '2026-12-01T00:00:00.000Z'

const requirement: Requirement = {
  reqId: 'req-1',
  project: 'demo',
  status: 'draft',
  blockedReason: '',
  source: 'dsh-session:session-biz:m1',
  versions: [{ version: 1, text: '需求', createdAt: NOW, revisedBy: 'owner', source: 'test' }],
  submittedBy: 'owner',
}

const repositories: Repository[] = []

afterEach(() => {
  for (const repository of repositories.splice(0)) repository.close()
})

function analysisOf(requirementVersion: number): RequirementAnalysis {
  return {
    analysisVersion: 1,
    requirementVersion,
    goal: '需求',
    scenarios: [],
    acceptanceCriteria: [],
    clarifications: [],
    createdAt: NOW,
  }
}

function attemptOf(failureKind: AnalysisFailureKind): AnalysisAttempt {
  return {
    reqId: 'req-1',
    requirementVersion: 1,
    attempt: 1,
    kind: 'auto',
    outcome: 'failed',
    detail: '',
    model: 'm',
    promptVersion: 'analysis-v12',
    transcriptPath: '',
    toolCalls: [],
    failureKind,
    createdAt: NOW,
  }
}

function link(overrides: Partial<SessionLinkRecord> = {}): SessionLinkRecord {
  return {
    childSessionId: 'session-fl-product-1',
    parentSessionId: 'session-biz',
    project: 'demo',
    role: 'product',
    reqId: 'req-1',
    requirementVersion: 1,
    attempt: 1,
    phase: 'analysis',
    workKey: 'analysis:req-1:v1',
    candidateSha256: '',
    provider: 'p',
    model: 'm',
    transcriptPath: '',
    state: 'pending_reconcile',
    detail: '',
    createdAt: '2026-12-01T00:00:00.000Z',
    settledAt: '',
    ...overrides,
  }
}

interface Fixture {
  deps: SubagentRecoveryDeps
  settled: Array<{ childSessionId: string; state: string; detail: string }>
  statuses: Array<{ reqId: string; status: string; reason: string }>
  executed: number
  reviewed: number
  published: number
  requeued: number
}

function fixture(
  options: {
    links?: SessionLinkRecord[]
    analysis?: { requirementVersion: number } | null
    execute?: () => Promise<{ state: 'done' | 'failed'; detail: string }>
    executeSequence?: Array<{ state: 'done' | 'failed'; detail: string }>
    attempts?: Array<{ failureKind: AnalysisFailureKind }>
    review?: () => Promise<boolean>
    publisher?: 'default' | 'reject' | 'none'
    autoAdvance?: boolean
    requirement?: Requirement | null
  } = {},
): Fixture {
  const settled: Fixture['settled'] = []
  const statuses: Fixture['statuses'] = []
  const state = { executed: 0, reviewed: 0, published: 0, requeued: 0 }
  const config = resolveConfig(
    {
      project: 'demo',
      projectPath: '/tmp/demo',
      recordsRoot: '/tmp/demo/.forgeloop',
      pollSeconds: 1,
      ...(options.autoAdvance === undefined ? {} : { autoAdvance: options.autoAdvance }),
      agent: { provider: 'p', model: 'm', timeoutSeconds: 30 },
    },
    '/tmp/demo',
  )
  const repo = new Repository(Database.open(':memory:'))
  repositories.push(repo)
  repo.lineage.pendingLinks = () => options.links ?? []
  repo.lineage.settleSessionLink = (input) => {
    settled.push({
      childSessionId: input.childSessionId,
      state: input.state,
      detail: input.detail ?? '',
    })
  }
  repo.getRequirement = () =>
    options.requirement === undefined ? requirement : options.requirement
  repo.latestAnalysis = () =>
    options.analysis === undefined || options.analysis === null
      ? null
      : analysisOf(options.analysis.requirementVersion)
  repo.analysisAttempts = () =>
    (options.attempts ?? []).map((attempt) => attemptOf(attempt.failureKind))
  repo.setStatus = (reqId, status, reason) => {
    statuses.push({ reqId, status, reason: reason ?? '' })
  }
  const executionPlan = new ExecutionPlan({
    config,
    repo,
    now: () => NOW,
    charge: () => undefined,
    runner: {
      run: () => Promise.reject(new Error('恢复夹具不调用 Agent')),
    },
    existingPackages: () => [],
    admitRequirement: () => {
      throw new Error('恢复夹具不执行准入')
    },
    reviewPlan: () => {
      throw new Error('恢复夹具不执行评审')
    },
  })
  executionPlan.executeAnalysis = async () => {
    state.executed += 1
    const sequence = options.executeSequence
    if (sequence) {
      const next = requireValue(sequence[Math.min(state.executed - 1, sequence.length - 1)])
      return next
    }
    return options.execute ? await options.execute() : { state: 'done', detail: '' }
  }
  executionPlan.recoverInterruptedReview = async () => {
    state.reviewed += 1
    return options.review ? await options.review() : true
  }
  const deps: SubagentRecoveryDeps = {
    repo,
    config,
    executionPlan,
    publisher:
      options.publisher === 'none'
        ? undefined
        : () =>
            asyncResult(() => {
              state.published += 1
              if (options.publisher === 'reject') throw new Error('publish failed')
            }),
    now: () => '2026-12-01T00:00:00.000Z',
    requeueAdvance: () => {
      state.requeued += 1
    },
    claimRecovery: () => true,
  }
  return {
    deps,
    settled,
    statuses,
    get executed() {
      return state.executed
    },
    get reviewed() {
      return state.reviewed
    },
    get published() {
      return state.published
    },
    get requeued() {
      return state.requeued
    },
  }
}

describe('recoverInterruptedSubagents', () => {
  it('does nothing without pending links', async () => {
    const fixtureState = fixture()
    expect(await recoverInterruptedSubagents(fixtureState.deps)).toEqual([])
  })

  it('settles an analysis link whose analysis already exists', async () => {
    const fixtureState = fixture({ links: [link()], analysis: { requirementVersion: 1 } })
    expect(await recoverInterruptedSubagents(fixtureState.deps)).toEqual([])
    expect(fixtureState.settled[0]).toMatchObject({ state: 'completed' })
    expect(fixtureState.executed).toBe(0)
  })

  it('re-executes an analysis link and reports the outcome', async () => {
    const fixtureState = fixture({ links: [link()] })
    expect(await recoverInterruptedSubagents(fixtureState.deps)).toEqual(['req-1:done'])
    expect(fixtureState.published).toBe(1)
  })

  it('records a concrete failure when recovery throws', async () => {
    const fixtureState = fixture({
      links: [link()],
      execute: () =>
        asyncResult(() => {
          throw new Error('父会话不可用')
        }),
    })
    expect(await recoverInterruptedSubagents(fixtureState.deps)).toEqual([])
    expect(fixtureState.statuses[0]).toMatchObject({ reqId: 'req-1', status: 'analysis_failed' })
    expect(fixtureState.statuses[0]?.reason).toContain('父会话不可用')
  })

  it('fails a review link when the analysis is missing', async () => {
    const fixtureState = fixture({ links: [link({ phase: 'review' })], analysis: null })
    expect(await recoverInterruptedSubagents(fixtureState.deps)).toEqual([])
    expect(fixtureState.settled[0]).toMatchObject({ state: 'failed' })
  })

  it('recovers or fails a review link from its original attempt', async () => {
    const recovered = fixture({
      links: [link({ phase: 'review' })],
      analysis: { requirementVersion: 1 },
    })
    expect(await recoverInterruptedSubagents(recovered.deps)).toEqual(['req-1:review:done'])
    const failed = fixture({
      links: [link({ phase: 'review' })],
      analysis: { requirementVersion: 1 },
      review: () => asyncResult(() => false),
    })
    expect(await recoverInterruptedSubagents(failed.deps)).toEqual(['req-1:review:failed'])
  })

  it('reports review recovery exceptions without throwing', async () => {
    const fixtureState = fixture({
      links: [link({ phase: 'review' })],
      analysis: { requirementVersion: 1 },
      review: () =>
        asyncResult(() => {
          throw new Error('恢复失败')
        }),
    })
    expect(await recoverInterruptedSubagents(fixtureState.deps)).toEqual([
      'req-1:review:error:恢复失败',
    ])
  })

  it('skips terminal or missing requirements', async () => {
    expect(
      await recoverInterruptedSubagents(
        fixture({
          links: [link()],
          requirement: { ...requirement, status: 'cancelled' },
        }).deps,
      ),
    ).toEqual([])
    expect(
      await recoverInterruptedSubagents(fixture({ links: [link()], requirement: null }).deps),
    ).toEqual([])
  })

  it('swallows publisher failures', async () => {
    const fixtureState = fixture({ links: [link()], publisher: 'reject' })
    expect(await recoverInterruptedSubagents(fixtureState.deps)).toEqual(['req-1:done'])
  })

  it('retries a transient analysis failure once at startup', async () => {
    const fixtureState = fixture({
      links: [link()],
      executeSequence: [
        { state: 'failed', detail: '子会话未收口，保留现场' },
        { state: 'done', detail: '' },
      ],
      attempts: [{ failureKind: 'transient' }],
    })
    expect(await recoverInterruptedSubagents(fixtureState.deps)).toEqual(['req-1:done'])
    expect(fixtureState.executed).toBe(2)
  })

  it('does not retry a non-transient analysis failure', async () => {
    const fixtureState = fixture({
      links: [link()],
      executeSequence: [{ state: 'failed', detail: '父会话不可用' }],
      attempts: [{ failureKind: 'structural' }],
    })
    expect(await recoverInterruptedSubagents(fixtureState.deps)).toEqual(['req-1:failed'])
    expect(fixtureState.executed).toBe(1)
  })

  it('requeues automatic advance after a recovered requirement was blocked by the restart', async () => {
    const fixtureState = fixture({
      links: [link()],
      analysis: { requirementVersion: 1 },
      autoAdvance: true,
      requirement: {
        ...requirement,
        status: 'blocked',
        blockedReason:
          '上一次执行被宿主中断（2026-12-03T00:00:00Z）：一次性工作副本已丢弃，可重新执行',
      },
    })
    expect(await recoverInterruptedSubagents(fixtureState.deps)).toEqual(['req-1:advance:requeued'])
    expect(fixtureState.statuses.at(-1)).toMatchObject({ reqId: 'req-1', status: 'specified' })
    expect(fixtureState.requeued).toBe(1)
  })

  it('skips a requirement whose phase was already claimed by another runtime', async () => {
    const fixtureState = fixture({ links: [link()], analysis: { requirementVersion: 1 } })
    const deps = { ...fixtureState.deps, claimRecovery: () => false }
    expect(await recoverInterruptedSubagents(deps)).toEqual([])
    expect(fixtureState.executed).toBe(0)
  })
})

it('does not replay a review already claimed by a different runtime', async () => {
  const state = fixture({
    links: [link({ phase: 'review' })],
    analysis: { requirementVersion: 1 },
    review: () => asyncResult(() => true),
  })
  const claims = new Set<string>()
  const deps = {
    ...state.deps,
    claimRecovery: (reqId: string, phase: string) => {
      const key = reqId + '-' + phase
      if (claims.has(key)) return false
      claims.add(key)
      return true
    },
  }
  expect(await recoverInterruptedSubagents(deps)).toEqual(['req-1:review:done'])
  expect(await recoverInterruptedSubagents(deps)).toEqual([])
  expect(state.reviewed).toBe(1)
  expect(state.settled).toEqual([])
})
