import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { resolveConfig, type ForgeLoopConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { DevSessionRegistry } from '../src/runtime/dev-sessions.js'
import { ExecutionDev } from '../src/runtime/execution-dev.js'
import { resolveCommitment } from '../src/runtime/commitment-decisions.js'
import type { AgentOpenRequest, AgentRunResult, AgentSession } from '../src/runtime/agent-runner.js'
import { asyncResult } from './support/runtime.js'

const NOW = '2026-11-03T10:00:00.000Z'
let root = ''
let config: ForgeLoopConfig
let repo: Repository

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-scenario-session-'))
  config = resolveConfig({
    project: 'demo',
    projectPath: root,
    recordsRoot: join(root, '.forgeloop'),
  })
  repo = new Repository(Database.open(join(root, 'records.sqlite')))
})

afterEach(() => {
  repo.close()
  rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function submit(reqId: string, source: string): void {
  repo.submit({ reqId, project: 'demo', text: '需求', submittedBy: 'owner', source, now: NOW })
}

function session(sessionId: string): AgentSession {
  const result: AgentRunResult = {
    status: 'completed',
    text: '总结',
    sessionId,
    reason: '',
    transcriptPath: join(root, 'transcript.jsonl'),
    durationMs: 1,
    toolCalls: [],
  }
  return {
    sessionId,
    send: () => asyncResult(() => result),
    close: () => asyncResult(() => undefined),
  }
}

class StubExecutionDev extends ExecutionDev {
  statusCalls: string[] = []
  prepareCalls = 0

  constructor(loopConfig: ForgeLoopConfig, repository: Repository) {
    super({
      config: loopConfig,
      repo: repository,
      now: () => NOW,
      recordRun: () => undefined,
      previousTaskFailure: () => '',
      formalTest: () => {
        throw new Error('会话场景不运行正式测试')
      },
      existingPackages: () => [],
      ctx: {},
      authorizedPlan: (plan) => plan,
      applyDiffFile: () => asyncResult(() => ({ ok: true, detail: '' })),
    })
  }

  override workspaceStatus(workspace: string) {
    this.statusCalls.push(workspace)
    return asyncResult(() => ({ exists: true, clean: true, head: 'legacy-head' }))
  }

  override prepareDevWorkspace(workspace: string) {
    this.prepareCalls += 1
    return asyncResult(() => ({
      workspace,
      baselineCommit: 'prepared-baseline',
      snapshotCommit: 'prepared-snapshot',
    }))
  }
}

function registryWith(
  executionDev: ExecutionDev,
  onOpen: (request: AgentOpenRequest) => void,
): DevSessionRegistry {
  return new DevSessionRegistry({
    config,
    repo,
    now: () => NOW,
    openAgent: (request) => {
      if (request.sessionId === undefined) throw new Error('打开会话缺少 sessionId')
      onOpen(request)
      return Promise.resolve(session(request.sessionId))
    },
    executionDev,
  })
}

describe('session and commitment scenario boundaries', () => {
  it('derives legacy handoff commits from workspace head when no requirement binding exists', async () => {
    submit('req-legacy', 'dsh-session:s1')
    const legacyWorkspace = join(root, 'legacy-workspace')
    repo.upsertDevSession({
      sessionId: 'session-fl-dev-legacy',
      project: 'demo',
      workspace: legacyWorkspace,
      now: NOW,
      sessionKind: 'legacy',
    })
    const executionDev = new StubExecutionDev(config, repo)
    let opened: AgentOpenRequest | undefined
    const registry = registryWith(executionDev, (request) => {
      opened = request
    })
    const result = await registry.acquire({
      reqId: 'req-legacy',
      requirementVersion: 1,
      selectedSessionId: 'session-fl-dev-legacy',
      selectionReason: '继续使用历史会话',
      selectedBy: 'orchestrator',
      requestId: 'request-legacy',
      signal: new AbortController().signal,
    })
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error(result.detail)
    expect(result).toMatchObject({
      workspace: legacyWorkspace,
      baselineCommit: 'legacy-head',
      snapshotCommit: 'legacy-head',
      selectedBy: 'recovery',
    })
    expect(result.reason).toContain('历史顶层研发会话')
    expect(executionDev.statusCalls).toEqual([legacyWorkspace, legacyWorkspace])
    expect(executionDev.prepareCalls).toBe(0)
    expect(opened).toMatchObject({
      cwd: legacyWorkspace,
      reqId: 'req-legacy',
      source: 'dsh-session:s1',
    })
    expect(repo.devSession(result.sessionId)?.handoffFrom).toBe('session-fl-dev-legacy')
    expect(repo.devSession('session-fl-dev-legacy')).not.toBeNull()
    expect(repo.requirementDevSession('req-legacy', 1)).toMatchObject({
      sessionId: result.sessionId,
      baselineCommit: 'legacy-head',
      snapshotCommit: 'legacy-head',
    })
  })

  it('omits source when opening an agent for a requirement recorded without a source', async () => {
    submit('req-no-source', '')
    const executionDev = new StubExecutionDev(config, repo)
    let opened: AgentOpenRequest | undefined
    const registry = registryWith(executionDev, (request) => {
      opened = request
    })
    const result = await registry.acquire({
      reqId: 'req-no-source',
      requirementVersion: 1,
      selectedSessionId: null,
      selectionReason: '新建研发会话',
      selectedBy: 'orchestrator',
      requestId: 'request-fresh',
      signal: new AbortController().signal,
    })
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error(result.detail)
    expect(executionDev.prepareCalls).toBe(1)
    if (!opened) throw new Error('没有打开研发会话')
    expect(opened.reqId).toBe('req-no-source')
    expect(opened.cwd).toBe(result.workspace)
    expect(Object.hasOwn(opened, 'source')).toBe(false)
    expect(repo.requirementDevSession('req-no-source', 1)?.sessionId).toBe(result.sessionId)
  })

  it('treats an analysis stored without conflict fields as having no known commitments', () => {
    submit('req-plain', 'dsh-session:s1')
    repo.recordAnalysis({
      reqId: 'req-plain',
      analysisVersion: 1,
      requirementVersion: 1,
      goal: '目标',
      scenarios: ['场景'],
      acceptanceCriteria: ['验收'],
      clarifications: [],
      createdAt: NOW,
    })
    expect(repo.analyses('req-plain')[0]?.conflicts).toBeUndefined()
    const result = resolveCommitment(
      { repo, owner: 'owner', now: () => NOW },
      {
        reqId: 'req-plain',
        existingReqId: 'req-old',
        decision: 'replace',
        reason: '尝试解除不存在的承诺冲突',
        by: 'owner',
        source: 'web-decision:s1:commitment-replace',
      },
    )
    expect(result).toMatchObject({ ok: false, code: 'commitment_not_found' })
    expect(repo.commitments.customerDecisions('req-plain')).toEqual([])
  })
})
