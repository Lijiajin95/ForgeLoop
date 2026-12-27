import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { LegacyVerification } from '../src/runtime/legacy-verification.js'
import {
  VerificationCheckRegistry,
  type VerificationCheckRecord,
  type VerificationCheckSnapshot,
} from '../src/runtime/verification-checks.js'
import { resolveConfig, type ForgeLoopConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import type { VerificationPlan } from '../src/domain/verification.js'
import type { Requirement, RequirementAnalysis } from '../src/domain/requirement.js'

interface WorkspaceState {
  tree: string
  heads: string[]
  headCalls: number
  statusOutput: string
}

const state = vi.hoisted<WorkspaceState>(() => ({
  tree: 'tree-1',
  heads: ['head-1', 'head-1'],
  headCalls: 0,
  statusOutput: '',
}))

vi.mock('../src/runtime/workspace.js', () => ({
  runCommand: () => ({ code: 0, stdout: '', stderr: '' }),
  requireGit: (_cwd: string, args: readonly string[]) => {
    if (args[0] === 'rev-parse' && args[1] === 'HEAD^{tree}') return state.tree
    if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
      const head = state.heads[Math.min(state.headCalls, state.heads.length - 1)] ?? 'head-1'
      state.headCalls += 1
      return head
    }
    return ''
  },
  git: () => ({ code: 0, stdout: state.statusOutput, stderr: '' }),
}))

const NOW = '2026-11-03T10:00:00.000Z'
const REQ_ID = 'req-1'
const CANDIDATE_SHA = 'c'.repeat(64)

let root = ''
let config: ForgeLoopConfig
let legacy: LegacyVerification
let repository: Repository | undefined
let legacySnapshot: VerificationCheckSnapshot | null = null

function planWith(argv: readonly string[]): VerificationPlan {
  return {
    scenarios: [
      {
        scenario: '完成改动',
        acceptanceCriterion: '改动可见',
        method: '执行命令',
        required: true,
        checks: [{ label: 'check-1', argv, expectedOutput: '', expectFailure: false }],
      },
    ],
  }
}

function runRecord(): VerificationCheckRecord {
  return {
    label: 'check-1',
    argv: ['node', '-e', 'process.exit(0)'],
    expectFailure: false,
    exitCode: 0,
    timedOut: false,
    aborted: false,
    durationMs: 1,
    output: 'ok',
    logPath: join(root, 'check-1.log'),
    logSha256: 'sha',
  }
}

function buildLegacy(): LegacyVerification {
  config = resolveConfig({
    project: 'demo',
    projectPath: root,
    recordsRoot: join(root, '.forgeloop'),
    agent: { timeoutSeconds: 10 },
    formalTestTimeoutSeconds: 10,
  })
  const repo = new Repository(Database.open(':memory:'))
  repository = repo
  const checks = new VerificationCheckRegistry({
    ctx: {},
    config,
    formalTest: () => Promise.reject(new Error('unused')),
    now: () => NOW,
  })
  checks.activate = () => ({ token: 'token-1', release: () => undefined })
  checks.snapshot = () => legacySnapshot
  checks.executeControls = () => Promise.resolve({ results: [], issues: [] })
  return new LegacyVerification({
    config,
    repo,
    now: () => NOW,
    charge: () => undefined,
    openAgent: () => {
      throw new Error('unused')
    },
    checks,
  })
}

function verifyCandidate(
  plan: VerificationPlan,
  status: 'completed' | 'aborted',
): ReturnType<LegacyVerification['verifyCandidate']> {
  writeFileSync(join(root, 'candidate.diff'), 'diff --git a/a.ts b/a.ts\n', 'utf8')
  const requirement: Requirement = {
    reqId: REQ_ID,
    project: 'demo',
    status: 'specified',
    blockedReason: '',
    submittedBy: 'owner',
    source: 'test',
    versions: [
      { version: 1, text: '实现改动', createdAt: NOW, revisedBy: 'owner', source: 'test' },
    ],
  }
  const analysis: RequirementAnalysis = {
    analysisVersion: 1,
    requirementVersion: 1,
    goal: '实现改动',
    scenarios: ['完成改动'],
    acceptanceCriteria: ['改动可见'],
    businessRules: [],
    exceptions: [],
    clarifications: [],
    createdAt: NOW,
  }
  return legacy.verifyCandidate({
    reqId: REQ_ID,
    requirement,
    analysis,
    plan: {
      taskPlanId: 'plan-1',
      requirementId: REQ_ID,
      project: 'demo',
      planVersion: 1,
      requirementVersion: 1,
      tasks: [],
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    candidate: {
      reqId: REQ_ID,
      planVersion: 1,
      candidateVersion: 1,
      candidateSha256: CANDIDATE_SHA,
      requirementVersion: 1,
      baselineCommit: 'b'.repeat(40),
      snapshotCommit: 's'.repeat(40),
      diffPath: join(root, 'candidate.diff'),
      diffSha256: 'd'.repeat(64),
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    devWorkspace: join(root, 'dev'),
    signal: new AbortController().signal,
    verification: {
      session: {
        sessionId: 'session-verify',
        send: () =>
          Promise.resolve({
            status,
            text: '',
            sessionId: 'session-verify',
            reason: 'verification stopped',
            transcriptPath: join(root, 'transcript.jsonl'),
            durationMs: 1,
            toolCalls: [],
          }),
        close: () => Promise.resolve(),
      },
      sessionId: 'session-verify',
      plan,
      close: () => Promise.resolve(),
    },
  })
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-scenario-verify-'))
  state.tree = 'tree-1'
  state.heads = ['head-1', 'head-1']
  state.headCalls = 0
  state.statusOutput = ''
  legacySnapshot = { runs: [runRecord()], integrityIssues: [], startedAt: NOW }
  legacy = buildLegacy()
})

afterEach(() => {
  repository?.close()
  repository = undefined
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

describe('verification scenario boundary regressions', () => {
  it('records an executor exception for a check that omits category', async () => {
    state.heads = ['registry-head']
    state.headCalls = 0
    const checks = new VerificationCheckRegistry({
      ctx: {},
      config,
      formalTest: () => Promise.reject(new Error('spawn failed')),
      now: () => NOW,
    })
    const handle = checks.activate({
      reqId: 'req-registry',
      candidateSha256: CANDIDATE_SHA,
      workspace: root,
      dir: join(root, 'checks'),
      head: 'registry-head',
      plan: planWith(['node', '-e', 'process.exit(0)']),
      signal: new AbortController().signal,
      timeoutMs: 1_000,
    })
    const outcome = await checks.run('req-registry', 'check-1')
    expect(outcome.text).toContain('测试命令执行异常：spawn failed')
    expect(outcome.data).toMatchObject({ label: 'check-1', exitCode: null, logPath: '' })
    const records = checks.snapshot('req-registry', handle.token)?.runs ?? []
    expect(records).toMatchObject([
      {
        label: 'check-1',
        exitCode: null,
        timedOut: false,
        aborted: false,
        durationMs: 0,
        logPath: '',
        output: '测试命令执行异常：spawn failed',
      },
    ])
    expect(records[0]).not.toHaveProperty('category')
    handle.release()
  })

  it('reports the empty removed-check fallback when only an existing check changes', async () => {
    const first = await verifyCandidate(planWith(['node', '-e', 'process.exit(0)']), 'aborted')
    expect(first.state).toBe('block')
    const second = await verifyCandidate(planWith(['node', '-e', 'process.exit(1)']), 'completed')
    expect(second.state).toBe('block')
    expect(second.verification).toBeNull()
    expect(second.detail).toContain('移除检查：无')
    expect(second.detail).toContain('变更检查：check-1')
    expect(second.detail).toContain('未提供 change_reason')
    expect(repository?.verificationAttemptsForCandidate(REQ_ID, 1, CANDIDATE_SHA)).toHaveLength(1)
  })

  it('persists a changed-head integrity issue once when execution already reported it', async () => {
    const issue = '验证期间候选提交发生变化'
    state.heads = ['head-1', 'head-2']
    state.headCalls = 0
    legacySnapshot = { runs: [runRecord()], integrityIssues: [issue], startedAt: NOW }
    const result = await verifyCandidate(planWith(['node', '-e', 'process.exit(0)']), 'completed')
    expect(result.state).toBe('block')
    expect(result.blocking.filter((reason) => reason === issue)).toEqual([issue])
    const attempts = repository?.verificationAttemptsForCandidate(REQ_ID, 1, CANDIDATE_SHA) ?? []
    expect(attempts).toHaveLength(1)
    expect(attempts[0]?.blocking.filter((reason) => reason === issue)).toEqual([issue])
  })
})
