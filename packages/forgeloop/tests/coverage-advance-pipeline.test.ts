import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AdvancePipeline, type AdvancePipelineDeps } from '../src/runtime/advance-pipeline.js'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import type { AgentSession } from '../src/runtime/agent-runner.js'
import type { LegacyVerificationSession } from '../src/runtime/legacy-verification.js'
import { ISSUE_OPEN, ISSUE_STAGE_VERIFICATION, type RequirementIssue } from '../src/domain/issue.js'
import { resolveConfig, type ForgeLoopConfig } from '../src/config.js'
import type { Requirement, RequirementAnalysis } from '../src/domain/requirement.js'
import type { TaskPlan } from '../src/domain/task-plan.js'
import type { CandidateFile } from '../src/runtime/integration.js'
import type { VerificationRecord } from '../src/records/rows.js'
import type { AdmissionRecord } from '../src/records/rows.js'
import type { OperationResult } from '../src/runtime/operation-result.js'
import { createCiGate } from '../src/runtime/ci-gate.js'
import { asyncResult } from './support/runtime.js'

const NOW = '2026-11-03T10:00:00.000Z'

let root = ''
let config: ForgeLoopConfig
let requirement: Requirement | null
let analysis: RequirementAnalysis
let admission: AdmissionRecord | null
let budget: { limit: number | 'unlimited'; consumedSeconds: number }
let statuses: Array<[string, string, string?]>
let failureRounds: unknown[]
let runs: unknown[]
let artifact: unknown
let approval: unknown
let remainingRounds: number
let authorizedPlanResult:
  | { ok: true; value: { plan: TaskPlan; authorizationSource: string } }
  | { ok: false; result: OperationResult }
let verifyResults: Array<{
  state: 'pass' | 'block'
  detail: string
  blocking: string[]
  verification: VerificationRecord | null
  failureKind?: string
  repairRecommended?: boolean
}>
let commitResult: { ok: true; commitSha: string } | { ok: false; detail: string }
let finishThrows: boolean
let plan: TaskPlan
const runtimes: ForgeLoopRuntime[] = []

function planOf(): TaskPlan {
  return {
    taskPlanId: 'plan-1',
    requirementId: 'req-1',
    project: 'demo',
    planVersion: 1,
    requirementVersion: 1,
    tasks: [
      {
        taskId: 'a',
        goal: '写文档',
        files: ['docs/a.md'],
        acceptance: '存在',
        testCommand: ['node', '-e', 'process.exit(0)'],
        dependsOn: [],
        limits: { limitSeconds: 600, maxFailureRounds: 3 },
        authorizationSource: 'plan-approval:req-1:v1:owner',
      },
      {
        taskId: 'b',
        goal: '写示例',
        files: ['docs/b.md'],
        acceptance: '存在',
        testCommand: ['node', '-e', 'process.exit(0)'],
        dependsOn: ['a'],
        limits: { limitSeconds: 600, maxFailureRounds: 3 },
        authorizationSource: 'plan-approval:req-1:v1:owner',
      },
    ],
    createdAt: NOW,
  }
}

function requirementOf(): Requirement {
  return {
    reqId: 'req-1',
    project: 'demo',
    status: 'specified',
    blockedReason: '',
    versions: [
      { version: 1, text: '实现改动', createdAt: NOW, revisedBy: 'owner', source: 'test' },
    ],
    source: 'test',
    submittedBy: 'owner',
  }
}

function candidate(): CandidateFile {
  return {
    reqId: 'req-1',
    planVersion: 1,
    candidateVersion: 1,
    candidateSha256: 'c'.repeat(64),
    requirementVersion: 1,
    baselineCommit: 'b'.repeat(40),
    snapshotCommit: 's'.repeat(40),
    diffPath: join(root, 'candidate.diff'),
    diffSha256: 'd'.repeat(64),
    createdAt: NOW,
  }
}

function fakeSession(sessionId: string): AgentSession {
  return {
    sessionId,
    send: (turn) =>
      asyncResult(() => ({
        status: 'completed',
        text: '',
        sessionId,
        reason: '',
        transcriptPath: turn.transcriptPath,
        durationMs: 0,
        toolCalls: [],
      })),
    close: () => asyncResult(() => undefined),
  }
}

function fakeVerificationSession(sessionId: string): LegacyVerificationSession {
  return {
    session: fakeSession(sessionId),
    sessionId,
    plan: { scenarios: [] },
    close: () => asyncResult(() => undefined),
  }
}

function issueRecord(): RequirementIssue {
  return {
    issueId: 'issue-1',
    requirementId: 'req-1',
    project: 'demo',
    attempt: 1,
    stage: ISSUE_STAGE_VERIFICATION,
    status: ISSUE_OPEN,
    summary: '独立测试判定为阻断',
    evidence: {
      blocking: [],
      summary: '',
      commands: [],
      logs: [],
      environment: {
        project: 'demo',
        projectPath: root,
        platform: process.platform,
        nodeVersion: process.version,
        pid: process.pid,
        hostname: 'test',
        pluginVersion: '0.0.0-test',
        requirementStatus: 'specified',
        requirementVersion: 1,
        planVersion: 1,
        candidateSha256: 'c'.repeat(64),
        candidateVersion: 1,
        candidateDiffPath: '',
        verificationReportPath: '',
        verificationReportSha256: 'r'.repeat(64),
        verificationEvidenceDir: '',
        devWorkspace: '',
      },
      state: { attempt: 1, stage: ISSUE_STAGE_VERIFICATION, verificationVerdict: 'block' },
    },
    verificationSha256: 'r'.repeat(64),
    candidateSha256: 'c'.repeat(64),
    createdAt: NOW,
    updatedAt: NOW,
    resolvedAt: '',
  }
}

function admissionRecord(): AdmissionRecord {
  return {
    admissionId: 'admission-1',
    requirementId: 'req-1',
    requirementVersion: 1,
    decision: 'admit',
    code: 'admit',
    reason: '系统准入',
    basis: {
      policyVersion: 'test-policy',
      source: 'test',
      submittedBy: 'owner',
      owner: 'owner',
      project: 'demo',
      projectPath: root,
      requirementVersion: 1,
      analysisVersion: 1,
      trustedSource: true,
      allowAnySource: false,
      requireOwner: true,
      codeCommitAllowed: true,
    },
    policyVersion: 'test-policy',
    decidedBy: 'system',
    createdAt: NOW,
  }
}

function verificationRecordOf(verdict: 'pass' | 'block'): VerificationRecord {
  return {
    requirementId: 'req-1',
    planVersion: 1,
    candidateSha256: 'c'.repeat(64),
    requirementVersion: 1,
    workspaceSha256: 'w'.repeat(64),
    verdict,
    reportJson: JSON.stringify({ verdict }),
    reportPath: join(root, 'verification.json'),
    reportSha256: 'r'.repeat(64),
    evidenceDir: join(root, 'verification'),
    sessionId: 'v',
    verifiedAt: NOW,
  }
}

function makePipeline(): AdvancePipeline {
  const runtime = new ForgeLoopRuntime({ ctx: {}, config })
  runtimes.push(runtime)
  const repo = Object.assign(runtime.repo, {
    getRequirement: () => requirement,
    latestAnalysis: () => analysis,
    setStatus: (reqId: string, status: string, detail?: string) => {
      statuses.push(detail === undefined ? [reqId, status] : [reqId, status, detail])
    },
    budget: () => budget,
    ensureBudget: () => undefined,
    recordFailureRound: (value: unknown) => failureRounds.push(value),
    taskArtifact: () => artifact,
    taskArtifacts: () => [],
    planApproval: () => approval,
    recordRun: (...args: unknown[]) => runs.push(args),
    releaseDevSession: () => undefined,
    releaseRequirementDevSession: () => undefined,
    activeStop: () => false,
    cancellation: () => null,
  })
  const deps: AdvancePipelineDeps = {
    config,
    repo,
    now: () => NOW,
    issues: runtime.issues,
    executionDev: runtime['executionDev'],
    recordRun: (...args: unknown[]) => runs.push(args),
    verificationPipeline: runtime['verificationPipeline'],
    legacyVerification: runtime['legacyVerification'],
    devSessions: runtime['sessionRouting'].devSessions,
    orchestrator: runtime['sessionRouting'].orchestrator,
    currentAdmission: () => admission,
    requireAuthorizedPlan: () => authorizedPlanResult,
    remainingFailureRounds: () => remainingRounds,
    ciGate: createCiGate({
      ci: config.ci,
      readChecks: () => Promise.resolve([]),
      now: () => Date.now(),
      sleep: () => Promise.resolve(),
    }),
  }
  Object.assign(deps.devSessions, {
    finish: () => {
      if (finishThrows) return Promise.reject(new Error('summary failed'))
      return Promise.resolve({})
    },
  })
  Object.assign(deps.executionDev, { restoreDeliveredArtifacts: () => ({ ok: true }) })
  return new AdvancePipeline(deps)
}

type ContinuousVerificationInput = Parameters<AdvancePipeline['verifyContinuousCandidate']>[0]

function continuousInput(
  input: Omit<ContinuousVerificationInput, 'requestId'>,
): ContinuousVerificationInput {
  return { requestId: 'req-1', ...input }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-advance-branch-'))
  execFileSync('git', ['init', '-q'], { cwd: root })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root })
  execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'base'], { cwd: root })
  config = resolveConfig({
    project: 'demo',
    projectPath: root,
    recordsRoot: join(root, '.forgeloop'),
    agent: { timeoutSeconds: 10 },
    maxVerificationAttempts: -1,
    autonomy: { allowCodeCommit: false },
  })
  requirement = requirementOf()
  analysis = {
    analysisVersion: 1,
    requirementVersion: 1,
    goal: '实现改动',
    scenarios: ['完成'],
    acceptanceCriteria: ['通过'],
    clarifications: [],
    createdAt: NOW,
  }
  admission = admissionRecord()
  budget = { limit: 'unlimited', consumedSeconds: 0 }
  statuses = []
  failureRounds = []
  runs = []
  artifact = null
  approval = { planVersion: 1, approvedBy: 'owner', approvedAt: NOW, source: 'test' }
  remainingRounds = 3
  plan = planOf()
  authorizedPlanResult = {
    ok: true,
    value: { plan, authorizationSource: 'system-admission:adm-1' },
  }
  verifyResults = []
  commitResult = { ok: true, commitSha: 'a'.repeat(40) }
  finishThrows = false
})

afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.close()
  rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('advance pipeline branch boundaries', () => {
  it('rejects missing, terminal, unadmitted and stale requirements', () =>
    asyncResult(() => {
      const pipeline = makePipeline()
      requirement = null
      expect(pipeline['continuousInputs']('req-1')).toMatchObject({
        ok: false,
        outcome: { state: 'failed' },
      })

      requirement = { ...requirementOf(), status: 'committed' }
      expect(pipeline['continuousInputs']('req-1')).toMatchObject({
        ok: false,
        outcome: { state: 'failed' },
      })

      requirement = requirementOf()
      admission = null
      expect(pipeline['continuousInputs']('req-1')).toMatchObject({
        ok: false,
        outcome: { detail: '需求没有系统准入，不能自动研发' },
      })

      admission = admissionRecord()
      analysis = { ...analysis, requirementVersion: 0 }
      expect(pipeline['continuousInputs']('req-1')).toMatchObject({
        ok: false,
        outcome: { detail: '需求说明缺失或已过期' },
      })
      expect(statuses.at(-1)).toEqual([
        'req-1',
        'blocked',
        '需求说明缺失或已过期；需要产品 Agent 重新澄清',
      ])

      analysis = { ...analysis, requirementVersion: 1 }
      budget = { limit: 10, consumedSeconds: 10 }
      expect(pipeline['continuousInputs']('req-1')).toMatchObject({ ok: true })

      budget = { limit: 'unlimited', consumedSeconds: 100 }
      expect(pipeline['continuousInputs']('req-1')).toMatchObject({ ok: true })
    }))

  it('resolves routing from the model choice or the requirement binding', () => {
    const pipeline = makePipeline()
    expect(
      pipeline['routingSelection'](null, {
        sessionId: 'session-model',
        reason: '同模块',
        source: 'model',
        alternatives: [],
      }),
    ).toEqual({
      selectedSessionId: 'session-model',
      selectionReason: '同模块',
      selectedBy: 'orchestrator',
    })
    expect(
      pipeline['routingSelection'](null, {
        sessionId: null,
        reason: '新建',
        source: 'fallback',
        alternatives: [],
      }),
    ).toMatchObject({ selectedBy: 'orchestrator:new' })
    expect(pipeline['routingSelection'](null, null)).toEqual({
      selectedSessionId: null,
      selectionReason: '',
      selectedBy: 'requirement-binding',
    })
  })

  it('releases the dev session when the summary write fails', async () => {
    const pipeline = makePipeline()
    finishThrows = true
    await pipeline['finishDevSession']({
      reqId: 'req-1',
      requirementVersion: 1,
      sessionId: 'session-1',
      session: fakeSession('session-1'),
      requirement: requirementOf(),
      plan,
      outcome: '完成',
    })
    expect(statuses).toEqual([])
  })

  it('reports verification preparation failures as a real failed round', async () => {
    const pipeline = makePipeline()
    pipeline['verifyCandidate'] = () =>
      Promise.resolve({ state: 'block', detail: 'no report', blocking: [], verification: null })
    const outcome = await pipeline['verifyContinuousCandidate'](
      continuousInput({
        reqId: 'req-1',
        requirement: requirementOf(),
        analysis,
        plan,
        candidate: candidate(),
        workspace: root,
        workspaceInfo: {
          workspace: root,
          baselineCommit: 'b'.repeat(40),
          snapshotCommit: 's'.repeat(40),
          fresh: false,
        },
        session: fakeSession('session-1'),
        verification: fakeVerificationSession('v'),
        signal: new AbortController().signal,
      }),
    )
    expect(outcome).toEqual({ state: 'failed', detail: 'no report' })
    expect(failureRounds).toHaveLength(1)
  })

  it('returns a failed commit as a failed advance', async () => {
    const pipeline = makePipeline()
    pipeline['verifyCandidate'] = () =>
      Promise.resolve({
        state: 'pass',
        detail: 'ok',
        blocking: [],
        verification: verificationRecordOf('pass'),
      })
    pipeline['commitCandidate'] = () => Promise.resolve({ ok: false, detail: 'not allowed' })
    const outcome = await pipeline['verifyContinuousCandidate'](
      continuousInput({
        reqId: 'req-1',
        requirement: requirementOf(),
        analysis,
        plan,
        candidate: candidate(),
        workspace: root,
        workspaceInfo: {
          workspace: root,
          baselineCommit: 'b'.repeat(40),
          snapshotCommit: 's'.repeat(40),
          fresh: false,
        },
        session: fakeSession('session-1'),
        verification: fakeVerificationSession('v'),
        signal: new AbortController().signal,
      }),
    )
    expect(outcome).toEqual({ state: 'failed', detail: '受控提交未完成：not allowed' })
  })

  it('repairs past a configured verification attempt cap', async () => {
    config = resolveConfig({
      project: 'demo',
      projectPath: root,
      recordsRoot: join(root, '.forgeloop'),
      agent: { timeoutSeconds: 10 },
      maxVerificationAttempts: 1,
      autonomy: { allowCodeCommit: false },
    })
    const pipeline = makePipeline()
    let repairs = 0
    pipeline['verifyCandidate'] = () =>
      Promise.resolve({
        state: 'block',
        detail: 'verification failed',
        blocking: ['命令失败'],
        verification: verificationRecordOf('block'),
      })
    pipeline['recordVerificationIssue'] = () => issueRecord()
    pipeline['repairCandidate'] = () => {
      repairs += 1
      return Promise.resolve({ ok: false, reason: '修复回合没有产生可用改动' })
    }
    const outcome = await pipeline['verifyContinuousCandidate'](
      continuousInput({
        reqId: 'req-1',
        requirement: requirementOf(),
        analysis,
        plan,
        candidate: candidate(),
        workspace: root,
        workspaceInfo: {
          workspace: root,
          baselineCommit: 'b'.repeat(40),
          snapshotCommit: 's'.repeat(40),
          fresh: false,
        },
        session: fakeSession('session-1'),
        verification: fakeVerificationSession('v'),
        signal: new AbortController().signal,
      }),
    )
    expect(repairs).toBe(1)
    expect(outcome.state).toBe('failed')
    expect(outcome.detail).toContain('定向修复未完成')
    expect(statuses.at(-1)?.[1]).toBe('blocked')
  })

  it('repairs a verified defect and re-verifies the new candidate', async () => {
    const pipeline = makePipeline()
    verifyResults = [
      {
        state: 'block',
        detail: 'failed',
        blocking: ['缺陷'],
        verification: verificationRecordOf('block'),
      },
      { state: 'pass', detail: 'ok', blocking: [], verification: verificationRecordOf('pass') },
    ]
    pipeline['verifyCandidate'] = () => {
      const next = verifyResults.shift()
      if (next === undefined) throw new Error('没有剩余的验证结果夹具')
      return Promise.resolve(next)
    }
    pipeline['recordVerificationIssue'] = () => issueRecord()
    pipeline['repairCandidate'] = () => Promise.resolve({ ok: true })
    pipeline['finalizeCandidate'] = () => Promise.resolve(candidate())
    pipeline['commitCandidate'] = () => Promise.resolve(commitResult)
    const outcome = await pipeline['verifyContinuousCandidate'](
      continuousInput({
        reqId: 'req-1',
        requirement: requirementOf(),
        analysis,
        plan,
        candidate: candidate(),
        workspace: root,
        workspaceInfo: {
          workspace: root,
          baselineCommit: 'b'.repeat(40),
          snapshotCommit: 's'.repeat(40),
          fresh: false,
        },
        session: fakeSession('session-1'),
        verification: fakeVerificationSession('v'),
        signal: new AbortController().signal,
      }),
    )
    expect(outcome.state).toBe('done')
    expect(statuses.at(-1)?.[1]).toBe('committed')
  })

  it('blocks when a verified defect cannot be repaired', async () => {
    const pipeline = makePipeline()
    pipeline['verifyCandidate'] = () =>
      Promise.resolve({
        state: 'block',
        detail: 'failed',
        blocking: ['缺陷'],
        verification: verificationRecordOf('block'),
      })
    pipeline['recordVerificationIssue'] = () => issueRecord()
    pipeline['repairCandidate'] = () => Promise.resolve({ ok: false, reason: '没有改动' })
    const outcome = await pipeline['verifyContinuousCandidate'](
      continuousInput({
        reqId: 'req-1',
        requirement: requirementOf(),
        analysis,
        plan,
        candidate: candidate(),
        workspace: root,
        workspaceInfo: {
          workspace: root,
          baselineCommit: 'b'.repeat(40),
          snapshotCommit: 's'.repeat(40),
          fresh: false,
        },
        session: fakeSession('session-1'),
        verification: fakeVerificationSession('v'),
        signal: new AbortController().signal,
      }),
    )
    expect(outcome).toEqual({
      state: 'failed',
      detail: '定向修复未完成：没有改动',
    })
  })

  it('repairs a business review block instead of stopping at the failure quota', async () => {
    const pipeline = makePipeline()
    remainingRounds = 0
    pipeline['verifyCandidate'] = () =>
      Promise.resolve({
        state: 'block',
        detail: 'business failed',
        blocking: ['业务验收未过'],
        verification: verificationRecordOf('pass'),
      })
    pipeline['repairCandidate'] = () =>
      Promise.resolve({ ok: false, reason: '修复回合没有产生可用改动' })
    const outcome = await pipeline['verifyContinuousCandidate'](
      continuousInput({
        reqId: 'req-1',
        requirement: requirementOf(),
        analysis,
        plan,
        candidate: candidate(),
        workspace: root,
        workspaceInfo: {
          workspace: root,
          baselineCommit: 'b'.repeat(40),
          snapshotCommit: 's'.repeat(40),
          fresh: false,
        },
        session: fakeSession('session-1'),
        verification: fakeVerificationSession('v'),
        signal: new AbortController().signal,
      }),
    )
    expect(outcome.state).toBe('failed')
    expect(outcome.detail).toContain('定向修复未完成')
  })
})

describe('advance pipeline repair boundaries', () => {
  it('fails a repair when there is no usable change', async () => {
    const pipeline = makePipeline()
    const issue = Object.assign(issueRecord(), { issueId: 'issue-9' })
    Object.assign(pipeline['deps'].issues, { latestOpen: () => issue })
    pipeline['repairCandidate'] = () => Promise.resolve({ ok: false, reason: '没有改动' })
    const outcome = await pipeline['repairOpenIssue']({
      reqId: 'req-1',
      requirement: requirementOf(),
      plan,
      workspace: root,
      session: fakeSession('session-1'),
      signal: new AbortController().signal,
    })
    expect(outcome).toEqual({ ok: false, detail: '定向修复未完成：没有改动' })
    expect(statuses.at(-1)?.[1]).toBe('blocked')
  })

  it('fails development when a fresh workspace cannot restore artifacts', async () => {
    const pipeline = makePipeline()
    Object.assign(pipeline['deps'].executionDev, {
      restoreDeliveredArtifacts: () => ({ ok: false, reason: 'artifacts lost' }),
    })
    const outcome = await pipeline['developUnderVerification']({
      reqId: 'req-1',
      requirement: requirementOf(),
      analysis,
      authorizationSource: 'source-1',
      workspaceInfo: {
        workspace: root,
        baselineCommit: 'b'.repeat(40),
        snapshotCommit: 's'.repeat(40),
        fresh: true,
      },
      session: fakeSession('session-1'),
      requestId: 'req-1',
      plan,
      verification: fakeVerificationSession('v'),
      signal: new AbortController().signal,
    })
    expect(outcome).toEqual({ state: 'failed', detail: 'artifacts lost' })
  })

  it('blocks and waits according to the acquired dev session state', async () => {
    const pipeline = makePipeline()
    pipeline['resolveDevSession'] = () =>
      Promise.resolve({
        ok: false,
        state: 'unavailable',
        sessionId: 'session-x',
        detail: 'host lost',
      })
    expect(
      await pipeline['executeContinuousAdvance']('req-1', new AbortController().signal),
    ).toEqual({
      state: 'failed',
      detail: '研发会话不可用：host lost',
    })
    expect(statuses.at(-1)?.[1]).toBe('blocked')

    pipeline['resolveDevSession'] = () =>
      Promise.resolve({
        ok: false,
        state: 'busy',
        sessionId: 'session-x',
        detail: 'session busy',
      })
    expect(
      await pipeline['executeContinuousAdvance']('req-1', new AbortController().signal),
    ).toEqual({
      state: 'done',
      detail: 'session busy',
    })
  })

  it('blocks a failed business review repair', async () => {
    const pipeline = makePipeline()
    remainingRounds = 3
    pipeline['verifyCandidate'] = () =>
      Promise.resolve({
        state: 'block',
        detail: 'business failed',
        blocking: ['业务验收未过'],
        verification: verificationRecordOf('pass'),
      })
    pipeline['repairCandidate'] = () => Promise.resolve({ ok: false, reason: '没有改动' })
    const outcome = await pipeline['verifyContinuousCandidate'](
      continuousInput({
        reqId: 'req-1',
        requirement: requirementOf(),
        analysis,
        plan,
        candidate: candidate(),
        workspace: root,
        workspaceInfo: {
          workspace: root,
          baselineCommit: 'b'.repeat(40),
          snapshotCommit: 's'.repeat(40),
          fresh: false,
        },
        session: fakeSession('session-1'),
        verification: fakeVerificationSession('v'),
        signal: new AbortController().signal,
      }),
    )
    expect(outcome).toEqual({ state: 'failed', detail: '定向修复未完成：没有改动' })
  })

  it('reads command evidence defensively from malformed verification reports', () => {
    const pipeline = makePipeline()
    expect(
      pipeline['issueCommands'](
        JSON.stringify({
          commands: [
            null,
            {},
            { label: 'ok' },
            {
              label: 'x',
              argv: ['a', 1],
              exitCode: 'bad',
              timedOut: true,
              aborted: true,
              logPath: 1,
              logSha256: 2,
              durationMs: 'bad',
            },
          ],
        }),
      ),
    ).toEqual([
      {
        label: 'ok',
        argv: [],
        exitCode: null,
        timedOut: false,
        aborted: false,
        logPath: '',
        logSha256: '',
        durationMs: 0,
      },
      {
        label: 'x',
        argv: ['a'],
        exitCode: null,
        timedOut: true,
        aborted: true,
        logPath: '',
        logSha256: '',
        durationMs: 0,
      },
    ])
    expect(pipeline['issueCommands']('{')).toEqual([])
    expect(pipeline['issueCommands']('null')).toEqual([])
    expect(pipeline['issueCommands']('{"commands":{}}')).toEqual([])
  })
})

describe('candidate authorization and repair boundaries', () => {
  beforeEach(() => {
    writeFileSync(join(root, '.git', 'info', 'exclude'), '.forgeloop/\n')
  })
  const request = () => ({
    reqId: 'req-1',
    plan,
    candidate: candidate(),
    requirementTitle: '检查候选',
  })
  it('keeps the project unchanged when the requirement is withdrawn or unauthorized', async () => {
    const pipeline = makePipeline()
    expect(await pipeline.commitCandidate(request())).toEqual({
      ok: false,
      detail: '系统授权不允许代码提交；等待所有者授权',
    })
    requirement = { ...requirementOf(), status: 'cancelled' }
    expect(await pipeline.commitCandidate(request())).toEqual({
      ok: false,
      detail: '需求 req-1 已取消；不再产生新请求、修复或提交',
    })
    expect(
      await pipeline.repairCandidate({
        reqId: 'req-1',
        requirement,
        plan,
        workspace: root,
        session: fakeSession('repair'),
        blocking: ['withdrawn'],
        candidate: candidate(),
        signal: new AbortController().signal,
        round: 1,
      }),
    ).toEqual({ ok: false, reason: '需求 req-1 已取消；不再产生新请求、修复或提交' })
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' })).toBe('')
  })

  it('rejects a candidate outside the active project before integration', async () => {
    config = {
      ...config,
      activeRoots: ['src/'],
      autonomy: { ...config.autonomy, allowCodeCommit: true },
    }
    const pipeline = makePipeline()
    const input = request()
    writeFileSync(
      input.candidate.diffPath,
      'diff --git a/outside.ts b/outside.ts\n--- a/outside.ts\n+++ b/outside.ts\n@@ -1 +1 @@\n-before\n+after\n',
    )
    expect(await pipeline.commitCandidate(input)).toEqual({
      ok: false,
      detail: '候选越过活动工程范围：outside.ts',
    })
    expect(
      execFileSync('git', ['rev-list', '--count', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    ).toBe('1')
  })

  it('keeps out-of-scope repair work unstaged after every rejected round', async () => {
    const pipeline = makePipeline()
    const req = requirementOf()
    const scoped = {
      ...req,
      versions: req.versions.map((item) => ({
        ...item,
        text: '允许修改的文件（仅限）：\n- docs/a.md',
      })),
    }
    const session = fakeSession('repair')
    const send = session.send.bind(session)
    session.send = (turn) => {
      mkdirSync(join(root, 'docs'), { recursive: true })
      writeFileSync(join(root, 'docs/b.md'), 'preserve')
      return send(turn)
    }
    const result = await pipeline.repairCandidate({
      reqId: 'req-1',
      requirement: scoped,
      plan,
      workspace: root,
      session,
      blocking: ['repair evidence'],
      candidate: candidate(),
      signal: new AbortController().signal,
      round: 1,
    })
    expect(result.ok).toBe(false)
    expect(result.ok ? '' : result.reason).toContain('docs/b.md')
    expect(readFileSync(join(root, 'docs/b.md'), 'utf8')).toBe('preserve')
    expect(
      execFileSync('git', ['diff', '--cached', '--name-only'], { cwd: root, encoding: 'utf8' }),
    ).toBe('')
    expect(
      execFileSync('git', ['rev-list', '--count', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    ).toBe('1')
  })
})

it('marks retention unknown for a task diff that cannot be read from disk', async () => {
  writeFileSync(join(root, '.git', 'info', 'exclude'), '.forgeloop/\n')
  const pipeline = makePipeline()
  const repo = runtimes.at(-1)?.repo
  if (!repo) throw new Error('runtime repository missing')
  const baseline = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: root,
    encoding: 'utf8',
  }).trim()
  artifact = { taskId: 'a', candidateSha256: 'a'.repeat(64) }
  repo.recordEvidence({
    requirementId: 'req-1',
    planVersion: 1,
    taskId: 'a',
    baselineCommit: baseline,
    workspacePath: root,
    candidatePath: root,
    testLogPath: 'test.log',
    reviewPath: 'review.json',
    devSession: 'session-1',
    reviewSession: 'review-1',
    recordedAt: NOW,
  })
  writeFileSync(join(root, 'document.md'), 'new content')
  const finalized = await pipeline.finalizeCandidate({
    reqId: 'req-1',
    plan: { ...plan, tasks: plan.tasks.slice(0, 1) },
    workspace: root,
    baselineCommit: baseline,
    snapshotCommit: baseline,
  })
  const records = repo.taskEvidence.taskChangeEvidence('req-1', 1, 'a')
  expect(records).toMatchObject([
    {
      candidateSha256: finalized.candidateSha256,
      state: 'unknown',
      level: 'unknown',
      filesRetained: 0,
    },
  ])
  expect(readFileSync(finalized.diffPath, 'utf8')).toContain('new content')
})

it('rejects the commit when the requirement disappears after the initial activity check', async () => {
  config = {
    ...config,
    autonomy: {
      ...config.autonomy,
      allowCodeCommit: true,
      commitCheckCommand: [process.execPath, '-e', 'process.exit(0)'],
    },
  }
  writeFileSync(join(root, '.git', 'info', 'exclude'), '.forgeloop/\n')
  const pipeline = makePipeline()
  const runtime = runtimes.at(-1)
  if (!runtime) throw new Error('missing runtime')
  const workspace = join(root, '.forgeloop', 'work')
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  const baseline = git(root, 'rev-parse', 'HEAD')
  git(root, 'clone', '-q', root, workspace)
  git(workspace, 'config', 'user.name', 'Test')
  git(workspace, 'config', 'user.email', 'test@example.invalid')
  writeFileSync(join(workspace, 'change.md'), 'new evidence\n')
  const built = await pipeline.finalizeCandidate({
    reqId: 'req-1',
    plan,
    workspace,
    baselineCommit: baseline,
    snapshotCommit: baseline,
  })
  const lookup = vi
    .spyOn(runtime.repo, 'getRequirement')
    .mockReturnValueOnce(requirementOf())
    .mockReturnValue(null)
  try {
    const result = await pipeline.commitCandidate({
      reqId: 'req-1',
      plan,
      candidate: built,
      requirementTitle: '检查候选',
    })
    expect(result).toEqual({ ok: false, detail: '需求已不存在；旧候选不能提交' })
    expect(git(root, 'rev-parse', 'HEAD')).toBe(baseline)
    expect(git(root, 'status', '--porcelain')).toBe('')
    expect(runtime.repo.latestCommit('req-1')).toBeNull()
  } finally {
    lookup.mockRestore()
  }
})

describe('verification context failure state', () => {
  it('blocks instead of staying verifying when business review has no conclusion', async () => {
    const pipeline = makePipeline()
    pipeline['verifyCandidate'] = () =>
      Promise.resolve({
        state: 'block',
        detail:
          '业务验收未取得结论（上下文超限，context_overflow）：context_length_exceeded；证据 /tmp/review',
        blocking: ['context_length_exceeded'],
        verification: verificationRecordOf('pass'),
        failureKind: 'context_overflow',
        repairRecommended: false,
      })
    const outcome = await pipeline['verifyContinuousCandidate'](
      continuousInput({
        reqId: 'req-1',
        requirement: requirementOf(),
        analysis,
        plan,
        candidate: candidate(),
        workspace: root,
        workspaceInfo: {
          workspace: root,
          baselineCommit: 'b'.repeat(40),
          snapshotCommit: 's'.repeat(40),
          fresh: false,
        },
        session: fakeSession('session-1'),
        verification: fakeVerificationSession('v'),
        signal: new AbortController().signal,
      }),
    )
    expect(outcome.state).toBe('failed')
    expect(outcome.detail).toContain('上下文超限')
    expect(statuses.at(-1)?.[1]).toBe('blocked')
    expect(statuses.at(-1)?.[2]).toContain('context_length_exceeded')
  })

  it('blocks and records a failure when the verification call throws', async () => {
    const pipeline = makePipeline()
    pipeline['deps'].legacyVerification.verifyCandidate = () =>
      Promise.reject(new Error('原生子 Agent 未正常完成：context_length_exceeded'))
    const outcome = await pipeline['verifyContinuousCandidate'](
      continuousInput({
        reqId: 'req-1',
        requirement: requirementOf(),
        analysis,
        plan,
        candidate: candidate(),
        workspace: root,
        workspaceInfo: {
          workspace: root,
          baselineCommit: 'b'.repeat(40),
          snapshotCommit: 's'.repeat(40),
          fresh: false,
        },
        session: fakeSession('session-1'),
        verification: fakeVerificationSession('v'),
        signal: new AbortController().signal,
      }),
    )
    expect(outcome.state).toBe('failed')
    expect(outcome.detail).toContain('独立测试或业务终审异常')
    expect(outcome.detail).toContain('context_length_exceeded')
    expect(statuses.at(-1)?.[1]).toBe('blocked')
    expect(failureRounds).toHaveLength(1)
  })
})

describe('business review attribution routing', () => {
  it('does not send a missing-evidence business review block to a code repair round', async () => {
    const pipeline = makePipeline()
    let repairs = 0
    pipeline['verifyCandidate'] = () =>
      Promise.resolve({
        state: 'block',
        detail: '业务验收阻断：缺少可核对证据',
        blocking: ['业务验收未通过：缺少可核对证据'],
        verification: verificationRecordOf('pass'),
        failureKind: 'missing_evidence',
        repairRecommended: false,
      })
    pipeline['repairCandidate'] = () => {
      repairs += 1
      return Promise.resolve({ ok: false, reason: '修复回合没有产生可用改动' })
    }
    const outcome = await pipeline['verifyContinuousCandidate'](
      continuousInput({
        reqId: 'req-1',
        requirement: requirementOf(),
        analysis,
        plan,
        candidate: candidate(),
        workspace: root,
        workspaceInfo: {
          workspace: root,
          baselineCommit: 'b'.repeat(40),
          snapshotCommit: 's'.repeat(40),
          fresh: false,
        },
        session: fakeSession('session-1'),
        verification: fakeVerificationSession('v'),
        signal: new AbortController().signal,
      }),
    )
    expect(outcome.state).toBe('failed')
    expect(outcome.detail).toContain('missing_evidence')
    expect(outcome.detail).toContain('未要求研发修改代码')
    expect(repairs).toBe(0)
    expect(statuses.at(-1)?.[1]).toBe('blocked')
  })

  it('keeps a controlled code repair for an implementation-defect business review block', async () => {
    const pipeline = makePipeline()
    let repairs = 0
    verifyResults = [
      {
        state: 'block',
        detail: '业务验收阻断：字段取值与验收标准不符',
        blocking: ['业务验收未通过：字段取值与验收标准不符'],
        verification: verificationRecordOf('pass'),
        failureKind: 'implementation_defect',
        repairRecommended: true,
      },
      { state: 'pass', detail: 'ok', blocking: [], verification: verificationRecordOf('pass') },
    ]
    pipeline['verifyCandidate'] = () => {
      const next = verifyResults.shift()
      if (next === undefined) throw new Error('没有剩余的验证结果夹具')
      return Promise.resolve(next)
    }
    pipeline['recordVerificationIssue'] = () => issueRecord()
    pipeline['repairCandidate'] = () => {
      repairs += 1
      return Promise.resolve({ ok: true })
    }
    pipeline['finalizeCandidate'] = () => Promise.resolve(candidate())
    pipeline['commitCandidate'] = () => Promise.resolve(commitResult)
    const outcome = await pipeline['verifyContinuousCandidate'](
      continuousInput({
        reqId: 'req-1',
        requirement: requirementOf(),
        analysis,
        plan,
        candidate: candidate(),
        workspace: root,
        workspaceInfo: {
          workspace: root,
          baselineCommit: 'b'.repeat(40),
          snapshotCommit: 's'.repeat(40),
          fresh: false,
        },
        session: fakeSession('session-1'),
        verification: fakeVerificationSession('v'),
        signal: new AbortController().signal,
      }),
    )
    expect(outcome.state, outcome.detail).toBe('done')
    expect(repairs).toBe(1)
    expect(statuses.at(-1)?.[1]).toBe('committed')
  })
})

describe('advance verification repair cap', () => {
  it('stops a legacy block without attribution after the configured repair rounds', async () => {
    const pipeline = makePipeline()
    let repairs = 0
    pipeline['verifyCandidate'] = () =>
      Promise.resolve({
        state: 'block',
        detail: '业务验收未给出具体项',
        blocking: [],
        verification: verificationRecordOf('pass'),
      })
    pipeline['repairCandidate'] = () => {
      repairs += 1
      return Promise.resolve({ ok: true })
    }
    pipeline['finalizeCandidate'] = () => Promise.resolve(candidate())
    const outcome = await pipeline['verifyContinuousCandidate'](
      continuousInput({
        reqId: 'req-1',
        requirement: requirementOf(),
        analysis,
        plan,
        candidate: candidate(),
        workspace: root,
        workspaceInfo: {
          workspace: root,
          baselineCommit: 'b'.repeat(40),
          snapshotCommit: 's'.repeat(40),
          fresh: false,
        },
        session: fakeSession('session-1'),
        verification: fakeVerificationSession('v'),
        signal: new AbortController().signal,
      }),
    )
    expect(outcome).toEqual({
      state: 'failed',
      detail: '测试未通过且自动修复达到 3 轮上限',
    })
    expect(repairs).toBe(4)
    expect(statuses.at(-1)).toEqual([
      'req-1',
      'blocked',
      '测试未通过且自动修复达到 3 轮上限；将自动重试',
    ])
  })
})
