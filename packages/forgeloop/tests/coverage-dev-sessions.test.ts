import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DevSessionRegistry } from '../src/runtime/dev-sessions.js'
import { resolveConfig, type ForgeLoopConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import type { AgentOpenRequest, AgentSession } from '../src/runtime/agent-runner.js'
import { ExecutionDev } from '../src/runtime/execution-dev.js'
import type { Requirement, RequirementVersion } from '../src/domain/requirement.js'
import { asyncResult } from './support/runtime.js'

const NOW = '2026-11-03T10:00:00.000Z'

let root = ''
let config: ForgeLoopConfig
let repo: Repository
let registry: DevSessionRegistry
let status = { exists: false, clean: true }
let prepareCalls = 0
let prepareFailure: Error | null = null
let prepareFailureCall = -1

function stringContaining(value: string): unknown {
  return expect.stringContaining(value)
}

function session(sessionId: string): AgentSession {
  return {
    sessionId,
    send() {
      return asyncResult(() => {
        return {
          status: 'completed',
          text: '总结',
          sessionId,
          reason: '',
          transcriptPath: join(root, 'transcript.jsonl'),
          durationMs: 1,
          toolCalls: [],
        }
      })
    },
    close() {
      return asyncResult(() => {})
    },
  }
}

class StubExecutionDev extends ExecutionDev {
  constructor() {
    super({
      config,
      repo,
      now: () => NOW,
      recordRun: () => undefined,
      previousTaskFailure: () => '',
      formalTest: () => {
        throw new Error('会话总结不应运行正式测试')
      },
      existingPackages: () => [],
      ctx: {},
      authorizedPlan: (plan) => plan,
      applyDiffFile: () => asyncResult(() => ({ ok: true, detail: '' })),
    })
  }

  override workspaceStatus(): Promise<{ exists: boolean; clean: boolean; head: string }> {
    return asyncResult(() => ({ ...status, head: '' }))
  }

  override prepareDevWorkspace(): Promise<{
    workspace: string
    baselineCommit: string
    snapshotCommit: string
  }> {
    return asyncResult(() => {
      prepareCalls += 1
      if (prepareFailure !== null && prepareFailureCall === prepareCalls) throw prepareFailure
      return { workspace: '', baselineCommit: 'baseline-1', snapshotCommit: 'snapshot-1' }
    })
  }
}

function requirementWith(reqId: string, versions: readonly RequirementVersion[]): Requirement {
  return {
    reqId,
    project: 'demo',
    status: '',
    blockedReason: '',
    versions,
    submittedBy: 'owner',
    source: 'test',
  }
}

function buildRegistry(
  openAgent?: (request: AgentOpenRequest) => Promise<AgentSession>,
): DevSessionRegistry {
  return new DevSessionRegistry({
    config,
    repo,
    now: () => NOW,
    openAgent:
      openAgent ??
      ((request) => {
        const sessionId = requiredSessionId(request)
        return Promise.resolve(session(sessionId))
      }),
    executionDev: new StubExecutionDev(),
  })
}

function requiredSessionId(request: AgentOpenRequest): string {
  const sessionId = request.sessionId
  if (sessionId === undefined) throw new Error('打开研发会话时缺少会话 id')
  return sessionId
}

function submit(): string {
  repo.submit({
    reqId: 'req-1',
    project: 'demo',
    text: '实现一个改动',
    submittedBy: 'owner',
    source: 'test',
    now: NOW,
  })
  return 'req-1'
}

function bind(reqId: string, version: number, sessionId: string): void {
  repo.bindRequirementDevSession({
    reqId,
    requirementVersion: version,
    sessionId,
    workspace: join(root, 'workspace'),
    baselineCommit: 'baseline-1',
    snapshotCommit: 'snapshot-1',
    selectedBy: 'orchestrator',
    reason: '复用会话',
    now: NOW,
  })
}

function acquire(
  reqId: string,
  overrides: { selectedSessionId?: string | null; allowRebind?: boolean } = {},
) {
  return registry.acquire({
    reqId,
    requirementVersion: 1,
    selectedSessionId: overrides.selectedSessionId ?? null,
    selectionReason: '没有合适会话',
    selectedBy: 'orchestrator',
    requestId: 'request-1',
    signal: new AbortController().signal,
    ...(overrides.allowRebind === undefined ? {} : { allowRebind: overrides.allowRebind }),
  })
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-registry-'))
  config = resolveConfig({
    project: 'demo',
    projectPath: root,
    recordsRoot: join(root, '.forgeloop'),
  })
  repo = new Repository(Database.open(join(root, 'records.sqlite')))
  registry = buildRegistry()
  status = { exists: false, clean: true }
  prepareCalls = 0
  prepareFailure = null
  prepareFailureCall = -1
})

afterEach(() => {
  repo.close()
  rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('dev session registry edge paths', () => {
  it('tracks live sessions and releases an abandoned one without a summary', async () => {
    const reqId = submit()
    expect(registry.liveSession('missing')).toBeUndefined()
    const result = await acquire(reqId)
    expect(result.ok, result.ok ? '' : result.detail).toBe(true)
    if (!result.ok) return
    expect(registry.liveSession(result.sessionId)).toBeDefined()
    registry.release({ sessionId: result.sessionId })
    expect(repo.devSession(result.sessionId)?.leaseRequestId).toBe('')
  })

  it('reports an unavailable host instead of pretending to resume a session', async () => {
    const reqId = submit()
    repo.upsertDevSession({
      sessionId: 'session-old',
      project: 'demo',
      workspace: join(root, 'w'),
      now: NOW,
    })
    bind(reqId, 1, 'session-old')
    const result = await registry.acquire({
      reqId,
      requirementVersion: 1,
      selectedSessionId: 'session-old',
      selectionReason: '',
      selectedBy: 'orchestrator',
      requestId: 'r1',
      signal: new AbortController().signal,
    })
    expect(result).toMatchObject({
      ok: false,
      state: 'unavailable',
      detail: stringContaining('宿主没有原生子 Agent 续发入口'),
    })
  })

  it('hands a historical top-level session to a new native child in the same workspace', async () => {
    submit()
    const legacyWorkspace = join(root, 'legacy-workspace')
    repo.upsertDevSession({
      sessionId: 'session-fl-dev-legacy',
      project: 'demo',
      workspace: legacyWorkspace,
      now: NOW,
      sessionKind: 'legacy',
    })
    bind('req-1', 1, 'session-fl-dev-legacy')
    let opened: string | undefined
    registry = buildRegistry((request) =>
      asyncResult(() => {
        const sessionId = requiredSessionId(request)
        opened = sessionId
        return session(sessionId)
      }),
    )
    const result = await acquire('req-1')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.sessionId).not.toBe('session-fl-dev-legacy')
    expect(opened).toBe(result.sessionId)
    expect(result.workspace).toBe(legacyWorkspace)
    expect(prepareCalls).toBe(0)
    expect(repo.devSession('session-fl-dev-legacy')).not.toBeNull()
    expect(repo.devSession(result.sessionId)?.handoffFrom).toBe('session-fl-dev-legacy')
    expect(repo.requirementDevSession('req-1', 1)?.sessionId).toBe(result.sessionId)
  })

  it('refuses to silently switch away from a missing bound session', async () => {
    const reqId = submit()
    bind(reqId, 1, 'session-missing')
    const result = await acquire(reqId)
    expect(result).toMatchObject({
      ok: false,
      state: 'unavailable',
      detail: stringContaining('不能静默换会话'),
    })
  })

  it('rebinds to a fresh session when recovery is allowed', async () => {
    const reqId = submit()
    bind(reqId, 1, 'session-missing')
    const result = await acquire(reqId, { allowRebind: true })
    expect(result.ok, result.ok ? '' : result.detail).toBe(true)
    if (!result.ok) return
    expect(result.selectedBy).toBe('recovery')
    expect(result.reason).toContain('会话记录缺失')
  })

  it('clips a long recovery reason before storing the binding', async () => {
    const reqId = submit()
    repo.upsertDevSession({
      sessionId: 'session-broken',
      project: 'demo',
      workspace: join(root, 'w'),
      now: NOW,
    })
    bind(reqId, 1, 'session-broken')
    prepareFailure = new Error('x'.repeat(400))
    prepareFailureCall = 1
    const result = await acquire(reqId, { allowRebind: true })
    expect(result.ok, result.ok ? '' : result.detail).toBe(true)
    if (!result.ok) return
    expect(result.reason).toContain('…')
    expect(result.reason.length).toBeLessThan(500)
  })

  it('releases a fresh session when it cannot be leased', async () => {
    const reqId = submit()
    vi.spyOn(repo, 'leaseDevSession').mockReturnValueOnce(false)
    const result = await acquire(reqId)
    expect(result).toMatchObject({
      ok: false,
      state: 'unavailable',
      detail: stringContaining('无法占用'),
    })
  })

  it('reports workspace preparation failures from a fresh session', async () => {
    const reqId = submit()
    prepareFailure = new Error('workspace unavailable')
    prepareFailureCall = 1
    const result = await acquire(reqId)
    expect(result).toMatchObject({
      ok: false,
      state: 'unavailable',
      detail: stringContaining('workspace unavailable'),
    })
  })

  it('falls back to a deterministic summary when the model summary cannot be produced', async () => {
    const reqId = submit()
    repo.upsertDevSession({
      sessionId: 'session-summary',
      project: 'demo',
      workspace: join(root, 'w'),
      now: NOW,
    })
    const broken: AgentSession = {
      sessionId: 'session-summary',
      send() {
        return asyncResult(() => {
          throw new Error('model down')
        })
      },
      close() {
        return asyncResult(() => {})
      },
    }
    const requirement = requirementWith(reqId, [])
    const result = await registry.finish({
      reqId,
      requirementVersion: 1,
      sessionId: 'session-summary',
      session: broken,
      requirement,
      plan: null,
      outcome: '失败',
    })
    expect(result.source).toBe('fallback')
    expect(result.summary).toContain('（无标题）')
    expect(result.summary).toContain('本次未形成任务包')
    expect(result.summarySha256).toHaveLength(64)
  })

  it('names an empty plan in the fallback summary', async () => {
    const reqId = submit()
    repo.upsertDevSession({
      sessionId: 'session-summary',
      project: 'demo',
      workspace: join(root, 'w'),
      now: NOW,
    })
    const requirement = requirementWith(reqId, [
      { version: 1, text: '', createdAt: NOW, revisedBy: 'owner', source: 'test' },
    ])
    const result = await registry.finish({
      reqId,
      requirementVersion: 1,
      sessionId: 'session-summary',
      session: {
        sessionId: 'session-summary',
        send() {
          return asyncResult(() => {
            throw new Error('model down')
          })
        },
        close() {
          return asyncResult(() => {})
        },
      },
      requirement,
      plan: {
        taskPlanId: 'plan-1',
        requirementId: reqId,
        project: 'demo',
        planVersion: 1,
        requirementVersion: 1,
        tasks: [],
        createdAt: NOW,
      },
      outcome: '完成',
    })
    expect(result.summary).toContain('无任务')
  })
})

describe('session recovery identity', () => {
  it('binds a fresh native child when the suggested session is missing and persists its parent through release', async () => {
    const reqId = submit()
    registry = buildRegistry((request) =>
      Promise.resolve({ ...session(requiredSessionId(request)), parentSessionId: 'parent-fresh' }),
    )
    const acquired = await acquire(reqId, { selectedSessionId: 'session-unavailable' })
    if (!acquired.ok) throw new Error(acquired.detail)
    expect(acquired.sessionId).not.toBe('session-unavailable')
    expect(repo.devSession(acquired.sessionId)?.parentSessionId).toBe('parent-fresh')
    expect(repo.requirementDevSession(reqId, 1)?.sessionId).toBe(acquired.sessionId)
    await registry.finish({
      reqId,
      requirementVersion: 1,
      sessionId: acquired.sessionId,
      session: acquired.session,
      requirement: requirementWith(reqId, []),
      plan: null,
      outcome: '完成',
    })
    expect(repo.devSession(acquired.sessionId)).toMatchObject({
      parentSessionId: 'parent-fresh',
      state: 'idle',
      leaseRequestId: '',
    })
    expect(repo.latestDevSessionSummary(acquired.sessionId)?.reqId).toBe(reqId)
  })

  it('stores the resumed parent identity and reuses the live child on a repeated lease', async () => {
    const reqId = submit()
    const sessionId = 'session-resume'
    repo.upsertDevSession({
      sessionId,
      project: 'demo',
      workspace: join(root, 'workspace'),
      now: NOW,
      sessionKind: 'native',
    })
    repo.updateDevSession(sessionId, { parentSessionId: 'parent-recorded', updatedAt: NOW })
    bind(reqId, 1, sessionId)
    status = { exists: true, clean: true }
    const resume = vi.fn(() =>
      Promise.resolve({ ...session(sessionId), parentSessionId: 'parent-resumed' }),
    )
    registry = new DevSessionRegistry({
      config,
      repo,
      now: () => NOW,
      openAgent: () => {
        throw new Error('cannot replace bound child')
      },
      resumeAgent: resume,
      executionDev: new StubExecutionDev(),
    })
    const first = await acquire(reqId)
    if (!first.ok) throw new Error(first.detail)
    expect(repo.devSession(sessionId)?.parentSessionId).toBe('parent-resumed')
    expect(resume).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId, parentSessionId: 'parent-recorded' }),
    )
    registry.release({ sessionId })
    const second = await acquire(reqId)
    if (!second.ok) throw new Error(second.detail)
    expect(second.session).toBe(first.session)
    expect(resume).toHaveBeenCalledTimes(1)
    expect(repo.requirementDevSession(reqId, 1)?.sessionId).toBe(sessionId)
  })
})

it('recovers a legacy session suggested without a binding and uses its current workspace baseline', async () => {
  const reqId = 'legacy-unbound'
  repo.submit({
    reqId,
    project: 'demo',
    text: '迁移旧会话',
    submittedBy: 'owner',
    source: '',
    now: NOW,
  })
  const workspace = join(root, 'old')
  repo.upsertDevSession({
    sessionId: 'old-session',
    project: 'demo',
    workspace,
    now: NOW,
    sessionKind: 'legacy',
  })
  const executionDev = new StubExecutionDev()
  vi.spyOn(executionDev, 'workspaceStatus').mockResolvedValue({
    exists: true,
    clean: true,
    head: 'old-checkpoint',
  })
  const opened: AgentOpenRequest[] = []
  registry = new DevSessionRegistry({
    config,
    repo,
    now: () => NOW,
    executionDev,
    openAgent: (request) => {
      opened.push(request)
      return Promise.resolve(session(requiredSessionId(request)))
    },
  })
  const current = await acquire(reqId, { selectedSessionId: 'old-session' })
  if (!current.ok) throw new Error(current.detail)
  expect(current.sessionId).not.toBe('old-session')
  expect(repo.requirementDevSession(reqId, 1)).toMatchObject({
    sessionId: current.sessionId,
    workspace,
    baselineCommit: 'old-checkpoint',
    snapshotCommit: 'old-checkpoint',
  })
  expect(repo.devSession(current.sessionId)?.handoffFrom).toBe('old-session')
  expect(opened[0]).not.toHaveProperty('source')
})
