import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as architecture from '../src/runtime/architecture-governance.js'
import * as integration from '../src/runtime/integration.js'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AdvancePipeline, type AdvancePipelineDeps } from '../src/runtime/advance-pipeline.js'
import {
  candidatesDir,
  evidenceDir,
  integrationDir,
  resolveConfig,
  type ForgeLoopConfig,
} from '../src/config.js'
import { ISSUE_FIXED, type RequirementIssue } from '../src/domain/issue.js'
import type { Requirement, RequirementAnalysis } from '../src/domain/requirement.js'
import type { SelfVerificationReport } from '../src/domain/self-verification.js'
import type { TaskPlan } from '../src/domain/task-plan.js'
import { COMMITTED, DEVELOPING, VERIFYING } from '../src/domain/status.js'
import type {
  RequirementCommitRecord,
  RequirementDevSessionRecord,
  VerificationRecord,
} from '../src/records/rows.js'
import type { AgentSession } from '../src/runtime/agent-runner.js'
import type { AcquireDevSessionResult } from '../src/runtime/dev-sessions.js'
import type { CandidateFile } from '../src/runtime/integration.js'
import { requireValue } from './support/runtime.js'
import { asyncResult } from './support/runtime.js'

const NOW = '2026-11-03T10:00:00.000Z'
const SHA = 'a'.repeat(40)

function stringContaining(value: string): unknown {
  return expect.stringContaining(value)
}

function isRequirementStub(value: unknown): value is Requirement {
  return typeof value === 'object' && value !== null
}

function requirementStub(value: Record<string, unknown>): Requirement {
  if (!isRequirementStub(value)) throw new Error('需求桩必须是对象')
  return value
}

function isAnalysisStub(value: unknown): value is RequirementAnalysis {
  return typeof value === 'object' && value !== null
}

function analysisStub(value: Record<string, unknown>): RequirementAnalysis {
  if (!isAnalysisStub(value)) throw new Error('分析桩必须是对象')
  return value
}

function isAdvanceDeps(value: unknown): value is AdvancePipelineDeps {
  return typeof value === 'object' && value !== null
}

function advanceDeps(value: Record<string, unknown>): AdvancePipelineDeps {
  if (!isAdvanceDeps(value)) throw new Error('推进管线依赖桩必须是对象')
  return value
}

function isAgentSessionStub(value: unknown): value is AgentSession {
  return typeof value === 'object' && value !== null
}

function agentSessionStub(value: Record<string, unknown>): AgentSession {
  if (!isAgentSessionStub(value)) throw new Error('会话桩必须是对象')
  return value
}

function isDevSessionRecordStub(value: unknown): value is RequirementDevSessionRecord {
  return typeof value === 'object' && value !== null
}

function devSessionRecordStub(value: Record<string, unknown>): RequirementDevSessionRecord {
  if (!isDevSessionRecordStub(value)) throw new Error('研发会话记录桩必须是对象')
  return value
}

function isRequirementIssueStub(value: unknown): value is RequirementIssue {
  return typeof value === 'object' && value !== null
}

function requirementIssueStub(value: Record<string, unknown>): RequirementIssue {
  if (!isRequirementIssueStub(value)) throw new Error('问题单桩必须是对象')
  return value
}

interface VerifyOutcome {
  state: 'pass' | 'block'
  detail: string
  blocking: string[]
  verification: unknown
  repairRecommended?: boolean
  failureKind?: string
}

let root = ''
let config: ForgeLoopConfig
let requirement: Requirement | null
let analysis: RequirementAnalysis | null
let admission: unknown
let budget: { limit: number | 'unlimited'; consumedSeconds: number }
let statuses: Array<[string, string, string | undefined]>
let failureRounds: Array<Record<string, unknown>>
let approval: unknown
let remainingRounds: number
let authorizedPlanResult:
  | { ok: true; value: { plan: TaskPlan; authorizationSource: string } }
  | { ok: false; result: { message: string } }
let plan: TaskPlan
let latestPlan: TaskPlan | null
let planOutcome: { ok: true; plan: TaskPlan } | { ok: false; code: string; reason: string }
let planThrows: Error | null
let budgetEnsured: Array<[string, number]>
let artifactsByTask: Map<string, unknown>
let artifactRows: unknown[]
let restoreOutcome: { ok: boolean; reason?: string }
let devOutcomes: Record<
  string,
  {
    state: 'delivered' | 'blocked'
    reason: string
    selfVerification?: SelfVerificationReport
    clarification?: { question: string; context: string }
  }
>
let devCalls: string[]
let verifyQueue: VerifyOutcome[]
let verifyInputs: Array<Record<string, unknown>>
let repairOutcome: { ok: true } | { ok: false; reason: string }
let repairCalls: Array<Parameters<AdvancePipeline['repairCandidate']>[0]>
let finalizeCalls: Array<Parameters<AdvancePipeline['finalizeCandidate']>[0]>
let commitCalls: Array<Parameters<AdvancePipeline['commitCandidate']>[0]>
let commitResult: { ok: true; commitSha: string } | { ok: false; detail: string }
let acquireQueue: AcquireDevSessionResult[]
let acquireCalls: Array<Record<string, unknown>>
let boundSession: RequirementDevSessionRecord | null
let orchestratorChoices: Array<Record<string, unknown>>
let orchestratorCalls: number
let acquireOutcome: AcquireDevSessionResult
let finished: Array<Record<string, unknown>>
let openVerificationOutcome: unknown
let openCalls: number
let closed: string[]
let issueRecords: RequirementIssue[]
let issueUpdates: Array<[string, string, string]>
let issueResolves: Array<[string, string]>
let latestOpenIssue: RequirementIssue | null
let versionAppends: Array<Record<string, unknown>>
let devClarifications: Array<Record<string, unknown>>
let commitRecords: RequirementCommitRecord[]
let codeCandidates: CandidateFile[]
let codeCandidateRecords: CandidateFile[]
let verificationOutcomes: Array<{ state: 'done' | 'failed' | 'repair'; detail: string }>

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
  return requirementStub({
    reqId: 'req-1',
    project: 'demo',
    status: 'specified',
    source: 'test',
    submittedBy: 'owner',
    createdAt: NOW,
    versions: [{ version: 1, text: '实现改动', at: NOW, revisedBy: 'owner', source: 'test' }],
  })
}

function analysisOf(): RequirementAnalysis {
  return analysisStub({
    reqId: 'req-1',
    analysisVersion: 1,
    requirementVersion: 1,
    goal: '实现改动',
    inputKind: 'requirement',
    scenarios: ['完成'],
    acceptanceCriteria: ['通过'],
    clarifications: [],
    at: NOW,
  })
}

function candidateFor(version: number): CandidateFile {
  return {
    reqId: 'req-1',
    planVersion: 1,
    candidateVersion: version,
    candidateSha256: String(version).repeat(64),
    requirementVersion: 1,
    baselineCommit: 'b'.repeat(40),
    snapshotCommit: 's'.repeat(40),
    diffPath: join(root, `candidate-${version}.diff`),
    diffSha256: 'd'.repeat(64),
    createdAt: NOW,
  }
}

function selfVerification(overrides: Partial<SelfVerificationReport> = {}): SelfVerificationReport {
  return {
    mode: 'self',
    risk: 'low',
    whiteBox: ['node -e "process.exit(0)"'],
    blackBox: ['核对文档内容'],
    redGreen: {
      required: false,
      failingBefore: false,
      passingAfter: false,
      evidence: '',
      failingCommand: '',
      baselineIdentity: '',
      failingExitCode: null,
      failingLog: '',
      passingCommand: '',
      fixedIdentity: '',
      passingExitCode: null,
      passingLog: '',
    },
    reason: '低风险改动，自验证证据充分',
    ...overrides,
  }
}

function verificationRecord(
  verdict: 'pass' | 'block',
  overrides: Partial<VerificationRecord> = {},
): VerificationRecord {
  return {
    requirementId: 'req-1',
    planVersion: 1,
    candidateSha256: 'c'.repeat(64),
    requirementVersion: 1,
    workspaceSha256: 'w'.repeat(64),
    verdict,
    reportJson: JSON.stringify({
      verdict,
      summary: verdict === 'block' ? '独立测试失败' : '独立测试通过',
      findings: [],
      blocking: verdict === 'block' ? ['命令失败'] : [],
      scenarios: [
        {
          scenario: '完成',
          status: verdict === 'block' ? 'fail' : 'pass',
          evidence: '命令输出',
          commands: ['smoke'],
        },
      ],
      commands: [
        {
          label: 'smoke',
          argv: ['node', '-e', 'process.exit(1)'],
          exitCode: verdict === 'block' ? 1 : 0,
          timedOut: false,
          aborted: false,
          logPath: '/tmp/smoke.log',
          logSha256: 'l'.repeat(64),
          durationMs: 12,
        },
      ],
    }),
    reportPath: '/tmp/report.json',
    reportSha256: 'r'.repeat(64),
    evidenceDir: '/tmp/evidence',
    sessionId: 'verify-1',
    verifiedAt: NOW,
    ...overrides,
  }
}

function passVerify(): VerifyOutcome {
  return {
    state: 'pass',
    detail: '独立测试与业务验收通过',
    blocking: [],
    verification: verificationRecord('pass'),
  }
}

function configWith(
  options: {
    allowCodeCommit?: boolean
    maxVerificationAttempts?: number
    maxTaskAttempts?: number
    projectPath?: string
    recordsRoot?: string
    deploymentTargetFor?: string
  } = {},
): ForgeLoopConfig {
  const config = resolveConfig({
    project: 'demo',
    projectPath: options.projectPath ?? root,
    recordsRoot: options.recordsRoot ?? join(root, '.forgeloop'),
    agent: { timeoutSeconds: 10 },
    maxVerificationAttempts: options.maxVerificationAttempts ?? -1,
    maxTaskAttempts: options.maxTaskAttempts ?? -1,
    autonomy: {
      allowCodeCommit: options.allowCodeCommit ?? false,
      commitCheckCommand: ['node', '-e', 'process.exit(0)'],
    },
  })
  if (options.deploymentTargetFor === undefined || options.deploymentTargetFor === '') return config
  return {
    ...config,
    deployments: {
      ...config.deployments,
      enabled: true,
      targets: [
        {
          id: 'target-1',
          toolId: 'tool-1',
          requirementId: options.deploymentTargetFor === 'auto' ? '' : options.deploymentTargetFor,
          params: {},
          data: { volumes: [], migrations: [] },
          approval: 'owner',
          autoDeliver: options.deploymentTargetFor === 'auto',
          rollback: { keep: 1 },
        },
      ],
    },
  }
}

function makePipeline(
  options: {
    stubCommit?: boolean
    stubRepair?: boolean
    stubFinalize?: boolean
    onFinalize?: () => void
    onOpenVerification?: () => void
    onVerification?: () => void
    attempts?: readonly Record<string, unknown>[]
    requests?: readonly Record<string, unknown>[]
  } = {},
): AdvancePipeline {
  const repo = {
    getRequirement: () => requirement,
    latestAnalysis: () => analysis,
    setStatus: (reqId: string, status: string, detail?: string) => {
      statuses.push([reqId, status, detail])
    },
    budget: () => budget,
    ensureBudget: (reqId: string, limitSeconds: number) => {
      budgetEnsured.push([reqId, limitSeconds])
    },
    recordFailureRound: (_reqId: string, round: Record<string, unknown>) => {
      failureRounds.push(round)
      return true
    },
    taskArtifact: (_reqId: string, _planVersion: number, taskId: string) =>
      artifactsByTask.get(taskId) ?? null,
    taskArtifacts: () => artifactRows,
    planApproval: () => approval,
    recordRun: () => undefined,
    releaseDevSession: () => undefined,
    releaseRequirementDevSession: () => undefined,
    latestTaskPlan: () => latestPlan,
    requirementDevSession: () => boundSession,
    appendVersion: (input: Record<string, unknown>) => {
      versionAppends.push(input)
    },
    recordDevClarification: (input: Record<string, unknown>) => {
      devClarifications.push(input)
    },
    codeCandidates: () => codeCandidates,
    latestCodeCandidate: () => codeCandidateRecords.at(-1) ?? null,
    recordCodeCandidate: (record: CandidateFile) => {
      codeCandidateRecords.push(record)
    },
    recordCommit: (record: RequirementCommitRecord) => {
      commitRecords.push(record)
    },
    commitForCandidate: (reqId: string, planVersion: number, candidateSha256: string) =>
      commitRecords.find(
        (record) =>
          record['requirementId'] === reqId &&
          record['planVersion'] === planVersion &&
          record['candidateSha256'] === candidateSha256,
      ) ?? null,
    activeStop: () => null,
    cancellation: () => null,
    verificationAttemptsForCandidate: () => options.attempts ?? [],
    requestsFor: () => options.requests ?? [],
    verification: () => null,
  }
  const deps = {
    config,
    repo,
    now: () => NOW,
    issues: {
      issuesFor: (reqId: string) => issueRecords.filter((issue) => issue.requirementId === reqId),
      record: (issue: RequirementIssue) => {
        issueRecords.push(issue)
      },
      latestOpen: () =>
        latestOpenIssue !== null && latestOpenIssue.status !== 'resolved' ? latestOpenIssue : null,
      resolveOpen: (reqId: string, now: string) => {
        issueResolves.push([reqId, now])
        return 0
      },
      updateStatus: (issueId: string, status: RequirementIssue['status'], now: string) => {
        issueUpdates.push([issueId, status, now])
        if (latestOpenIssue !== null && latestOpenIssue.issueId === issueId) {
          latestOpenIssue = { ...latestOpenIssue, status }
        }
        return true
      },
    },
    executionDev: {
      restoreDeliveredArtifacts: () => restoreOutcome,
      planInDevSession: () =>
        asyncResult(() => {
          if (planThrows) throw planThrows
          return planOutcome
        }),
      developTaskInSession: (input: { task: { taskId: string } }) =>
        asyncResult(() => {
          devCalls.push(input.task.taskId)
          return devOutcomes[input.task.taskId] ?? { state: 'delivered', reason: '' }
        }),
    },
    recordRun: () => undefined,
    verificationPipeline: {
      executeVerification: () =>
        asyncResult(() => {
          return verificationOutcomes.shift() ?? { state: 'done', detail: '测试通过' }
        }),
    },
    legacyVerification: {
      openVerification: () =>
        asyncResult(() => {
          openCalls += 1
          options.onOpenVerification?.()
          return openVerificationOutcome
        }),
      verifyCandidate: (input: Record<string, unknown>) =>
        asyncResult(() => {
          verifyInputs.push(input)
          options.onVerification?.()
          return verifyQueue.shift() ?? passVerify()
        }),
    },
    devSessions: {
      acquire: (input: Record<string, unknown>) =>
        asyncResult(() => {
          acquireCalls.push(input)
          return acquireQueue.shift() ?? acquireOutcome
        }),
      finish: (input: Record<string, unknown>) =>
        asyncResult(() => {
          finished.push(input)
          return {}
        }),
    },
    orchestrator: {
      choose: (_input: Record<string, unknown>) =>
        asyncResult(() => {
          orchestratorCalls += 1
          return orchestratorChoices.shift() ?? null
        }),
    },
    currentAdmission: () => admission,
    requireAuthorizedPlan: () => authorizedPlanResult,
    remainingFailureRounds: () => remainingRounds,
  }
  const pipeline = new AdvancePipeline(advanceDeps(deps))
  if (options.stubFinalize !== false) {
    pipeline.finalizeCandidate = (input: Parameters<AdvancePipeline['finalizeCandidate']>[0]) => {
      options.onFinalize?.()
      finalizeCalls.push(input)
      return Promise.resolve(candidateFor(finalizeCalls.length))
    }
  }
  if (options.stubRepair !== false) {
    pipeline.repairCandidate = (input: Parameters<AdvancePipeline['repairCandidate']>[0]) => {
      repairCalls.push(input)
      return Promise.resolve(repairOutcome)
    }
  }
  if (options.stubCommit !== false) {
    pipeline.commitCandidate = (input: Parameters<AdvancePipeline['commitCandidate']>[0]) => {
      commitCalls.push(input)
      return Promise.resolve(commitResult)
    }
  }
  return pipeline
}

function prepareIntegrationRepo(): { projectPath: string; workspace: string; base: string } {
  const projectPath = join(root, 'project')
  const workspace = join(root, 'workspace')
  mkdirSync(projectPath, { recursive: true })
  execFileSync('git', ['init', '-q'], { cwd: projectPath })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: projectPath })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: projectPath })
  writeFileSync(join(projectPath, '.gitignore'), '.forgeloop/\n')
  mkdirSync(join(projectPath, 'docs'), { recursive: true })
  writeFileSync(join(projectPath, 'docs', 'a.md'), 'base\n')
  execFileSync('git', ['add', '-A'], { cwd: projectPath })
  execFileSync('git', ['commit', '-qm', 'base'], { cwd: projectPath })
  const base = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: projectPath,
    encoding: 'utf8',
  }).trim()
  execFileSync('git', ['clone', '-q', projectPath, workspace])
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: workspace })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: workspace })
  return { projectPath, workspace, base }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-advance-self-'))
  execFileSync('git', ['init', '-q'], { cwd: root })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root })
  writeFileSync(join(root, '.gitignore'), '.forgeloop/\n')
  execFileSync('git', ['add', '-A'], { cwd: root })
  execFileSync('git', ['commit', '-qm', 'base'], { cwd: root })

  config = configWith()
  resetAdvanceState()
  resetSessionState()
})

function resetAdvanceState(): void {
  requirement = requirementOf()
  analysis = analysisOf()
  admission = { admissionId: 'admission-1' }
  budget = { limit: 'unlimited', consumedSeconds: 100 }
  statuses = []
  failureRounds = []
  approval = {
    requirementId: 'req-1',
    planVersion: 1,
    approvedBy: 'owner',
    approvedAt: NOW,
    source: 'test',
  }
  remainingRounds = 3
  authorizedPlanResult = {
    ok: true,
    value: { plan: planOf(), authorizationSource: 'plan-approval:req-1:v1:owner' },
  }
  plan = planOf()
  latestPlan = plan
  planOutcome = { ok: true, plan }
  planThrows = null
  budgetEnsured = []
  artifactsByTask = new Map()
  artifactRows = [{ taskId: 'a' }, { taskId: 'b' }]
  restoreOutcome = { ok: true }
  devOutcomes = {}
  devCalls = []
  verifyQueue = []
  verifyInputs = []
  repairOutcome = { ok: true }
  repairCalls = []
  finalizeCalls = []
  commitCalls = []
  commitResult = { ok: true, commitSha: SHA }
  acquireQueue = []
  acquireCalls = []
  boundSession = null
  orchestratorChoices = []
  orchestratorCalls = 0
}

function resetSessionState(): void {
  acquireOutcome = {
    ok: true,
    session: agentSessionStub({ sessionId: 'session-1' }),
    sessionId: 'session-1',
    workspace: root,
    baselineCommit: 'b'.repeat(40),
    snapshotCommit: 's'.repeat(40),
    selectedBy: 'test',
    reason: '',
    fresh: false,
  }
  finished = []
  openCalls = 0
  closed = []
  openVerificationOutcome = {
    ok: true,
    value: {
      session: { sessionId: 'verify-1' },
      sessionId: 'verify-1',
      plan: { scenarios: [] },
      close: () =>
        asyncResult(() => {
          closed.push('verify-1')
        }),
    },
  }
  issueRecords = []
  issueUpdates = []
  issueResolves = []
  latestOpenIssue = null
  versionAppends = []
  devClarifications = []
  commitRecords = []
  codeCandidates = []
  codeCandidateRecords = []
  verificationOutcomes = []
}

afterEach(() => {
  rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('advance pipeline self verification and dev clarification', () => {
  it('records self verification evidence and commits when every task chose self mode', async () => {
    const reportA = selfVerification()
    const reportB = selfVerification({ whiteBox: ['node -e "process.exit(0)"', '检查示例'] })
    devOutcomes = {
      a: { state: 'delivered', reason: '', selfVerification: reportA },
      b: { state: 'delivered', reason: '', selfVerification: reportB },
    }
    // self 模式现在按候选 diff 收紧：只有文档/测试材料改动才算低风险，需要真实 diff 文件。
    writeFileSync(
      join(root, 'candidate-1.diff'),
      [
        'diff --git a/docs/a.md b/docs/a.md',
        '--- a/docs/a.md',
        '+++ b/docs/a.md',
        '@@ -1 +1 @@',
        '-旧文档',
        '+新文档',
        '',
      ].join('\n'),
    )
    const pipeline = makePipeline()

    const outcome = await pipeline.executeContinuousAdvance(
      'req-1',
      new AbortController().signal,
      'request-self',
    )

    const reportPath = join(
      candidatesDir(config, 'req-1', 1),
      `self-verification-${'1'.repeat(16)}.json`,
    )
    expect(outcome).toEqual({
      state: 'done',
      detail: `需求 req-1 已完成研发自验证与提交：${SHA.slice(0, 12)}（研发选择 self）`,
    })
    expect(statuses).toEqual([
      ['req-1', DEVELOPING, '研发 Agent 在同一会话与工作区实现并自验'],
      ['req-1', COMMITTED, `研发自测试通过并已提交 ${SHA.slice(0, 12)}；自验证证据 ${reportPath}`],
    ])
    expect(verifyInputs).toEqual([])
    expect(openCalls).toBe(0)
    expect(closed).toEqual([])
    expect(commitCalls).toHaveLength(1)
    expect(commitCalls[0]?.candidate.candidateSha256).toBe('1'.repeat(64))
    expect(readFileSync(reportPath, 'utf8')).toBe(
      `${JSON.stringify(
        {
          kind: 'dev-self-verification',
          reqId: 'req-1',
          planVersion: 1,
          candidateSha256: '1'.repeat(64),
          reports: [
            { taskId: 'a', report: reportA },
            { taskId: 'b', report: reportB },
          ],
          at: NOW,
        },
        null,
        2,
      )}\n`,
    )
    expect(finished).toHaveLength(1)
    expect(finished[0]?.['outcome']).toBe(
      `需求 req-1 已完成研发自验证与提交：${SHA.slice(0, 12)}（研发选择 self）`,
    )
  })

  it('forces independent verification when a deployment target applies to the requirement', async () => {
    config = configWith({ deploymentTargetFor: 'req-1' })
    devOutcomes = {
      a: { state: 'delivered', reason: '', selfVerification: selfVerification() },
      b: { state: 'delivered', reason: '', selfVerification: selfVerification() },
    }
    writeFileSync(
      join(root, 'candidate-1.diff'),
      [
        'diff --git a/docs/a.md b/docs/a.md',
        '--- a/docs/a.md',
        '+++ b/docs/a.md',
        '@@ -1 +1 @@',
        '-旧文档',
        '+新文档',
        '',
      ].join('\n'),
    )

    const outcome = await makePipeline().executeContinuousAdvance(
      'req-1',
      new AbortController().signal,
      'request-self',
    )

    expect(outcome).toMatchObject({ state: 'done', detail: stringContaining('独立测试') })
    expect(verifyInputs).toHaveLength(1)
    expect(commitCalls).toHaveLength(1)
    expect(
      existsSync(
        join(candidatesDir(config, 'req-1', 1), `self-verification-${'1'.repeat(16)}.json`),
      ),
    ).toBe(false)
  })

  it('forces independent verification for auto-deliver targets without a fixed requirement', async () => {
    config = configWith({ deploymentTargetFor: 'auto' })
    devOutcomes = {
      a: { state: 'delivered', reason: '', selfVerification: selfVerification() },
      b: { state: 'delivered', reason: '', selfVerification: selfVerification() },
    }
    writeFileSync(
      join(root, 'candidate-1.diff'),
      [
        'diff --git a/docs/a.md b/docs/a.md',
        '--- a/docs/a.md',
        '+++ b/docs/a.md',
        '@@ -1 +1 @@',
        '-旧文档',
        '+新文档',
        '',
      ].join('\n'),
    )

    const outcome = await makePipeline().executeContinuousAdvance(
      'req-1',
      new AbortController().signal,
      'request-self',
    )

    expect(outcome).toMatchObject({ state: 'done', detail: stringContaining('独立测试') })
    expect(verifyInputs).toHaveLength(1)
  })

  it('falls back to independent verification when the self report lacks evidence', async () => {
    devOutcomes = {
      a: {
        state: 'delivered',
        reason: '',
        selfVerification: selfVerification({ whiteBox: [], blackBox: [] }),
      },
    }
    const pipeline = makePipeline()

    const outcome = await pipeline.executeContinuousAdvance('req-1', new AbortController().signal)

    expect(outcome).toEqual({
      state: 'done',
      detail: `需求 req-1 已完成研发、独立测试与提交：${SHA.slice(0, 12)}`,
    })
    expect(verifyInputs).toHaveLength(1)
    expect(statuses.map(([, status]) => status)).toEqual([DEVELOPING, VERIFYING, COMMITTED])
    expect(commitCalls).toHaveLength(1)
    expect(
      existsSync(
        join(candidatesDir(config, 'req-1', 1), `self-verification-${'1'.repeat(16)}.json`),
      ),
    ).toBe(false)
  })

  it('passes the advance request id into independent verification', async () => {
    devOutcomes = {
      a: {
        state: 'delivered',
        reason: '',
        selfVerification: selfVerification({ mode: 'independent' }),
      },
      b: { state: 'delivered', reason: '', selfVerification: selfVerification() },
    }
    const outcome = await makePipeline().executeContinuousAdvance(
      'req-1',
      new AbortController().signal,
      'request-abc',
    )
    expect(outcome.state).toBe('done')
    expect(verifyInputs).toHaveLength(1)
    expect(verifyInputs[0]?.['requestId']).toBe('request-abc')
  })

  it('requires independent verification when any task reported independent mode', async () => {
    devOutcomes = {
      a: {
        state: 'delivered',
        reason: '',
        selfVerification: selfVerification({ mode: 'independent' }),
      },
      b: { state: 'delivered', reason: '', selfVerification: selfVerification() },
    }
    const pipeline = makePipeline()

    const outcome = await pipeline.executeContinuousAdvance('req-1', new AbortController().signal)

    expect(outcome).toMatchObject({ state: 'done', detail: stringContaining('独立测试') })
    expect(verifyInputs).toHaveLength(1)
    expect(commitCalls).toHaveLength(1)
  })
})

describe('advance pipeline self verification and dev clarification', () => {
  it('adds a requirement version and waits when development asks for clarification', async () => {
    devOutcomes = {
      a: {
        state: 'blocked',
        reason: '研发需要产品澄清：选 A 还是 B？',
        clarification: { question: '选 A 还是 B？', context: '已核对现有配置' },
      },
    }
    const pipeline = makePipeline()

    const outcome = await pipeline.executeContinuousAdvance('req-1', new AbortController().signal)

    expect(outcome).toEqual({
      state: 'failed',
      detail: '研发需要产品澄清：选 A 还是 B？；已追加需求版本，等待回答后重新分析',
    })
    expect(statuses).toEqual([
      ['req-1', DEVELOPING, '研发 Agent 在同一会话与工作区实现并自验'],
      ['req-1', 'blocked', '研发需要产品澄清：选 A 还是 B？'],
      ['req-1', 'awaiting_clarification', '研发请求产品澄清：选 A 还是 B？'],
    ])
    expect(versionAppends).toEqual([
      {
        reqId: 'req-1',
        text: '实现改动\n\n研发澄清请求：选 A 还是 B？\n已调查事实与无法确认之处：已核对现有配置',
        revisedBy: 'dev',
        source: 'dev-clarification:req-1',
        now: NOW,
      },
    ])
    expect(finalizeCalls).toEqual([])
    expect(devClarifications).toEqual([
      expect.objectContaining({
        reqId: 'req-1',
        requirementVersion: 2,
        question: '选 A 还是 B？',
        context: '已核对现有配置',
        now: NOW,
      }),
    ])
    expect(verifyInputs).toEqual([])
    expect(openCalls).toBe(0)
    expect(closed).toEqual([])
    expect(finished[0]?.['outcome']).toBe(
      '研发需要产品澄清：选 A 还是 B？；已追加需求版本，等待回答后重新分析',
    )
  })

  it('marks missing clarification context as not provided', async () => {
    devOutcomes = {
      a: {
        state: 'blocked',
        reason: '研发需要产品澄清：目标平台？',
        clarification: { question: '目标平台？', context: '' },
      },
    }
    const pipeline = makePipeline()

    const outcome = await pipeline.executeContinuousAdvance('req-1', new AbortController().signal)

    expect(outcome).toEqual({
      state: 'failed',
      detail: '研发需要产品澄清：目标平台？；已追加需求版本，等待回答后重新分析',
    })
    expect(versionAppends[0]).toMatchObject({
      text: '实现改动\n\n研发澄清请求：目标平台？\n已调查事实与无法确认之处：未提供',
      revisedBy: 'dev',
      source: 'dev-clarification:req-1',
    })
  })

  it('repairs a blocking report with no items instead of stopping at a configured attempt cap', async () => {
    config = configWith({ maxVerificationAttempts: 1 })
    verifyQueue = [
      {
        state: 'block',
        detail: '测试阻断但未给出条目',
        blocking: [],
        verification: verificationRecord('block', { reportJson: '{broken' }),
      },
    ]
    const pipeline = makePipeline()

    const outcome = await pipeline.executeContinuousAdvance('req-1', new AbortController().signal)

    expect(issueRecords).toHaveLength(1)
    const issue = requireValue(issueRecords[0])
    expect(issue.summary).toBe(
      '独立测试阻断（attempt 1）：独立测试判定为阻断，但测试报告没有给出具体阻断项',
    )
    expect(issue.evidence.blocking).toEqual(['独立测试判定为阻断，但测试报告没有给出具体阻断项'])
    expect(issue.evidence.summary).toBe('')
    expect(issue.evidence.commands).toEqual([])
    expect(issue.evidence.logs).toEqual(['/tmp/report.json'])
    expect(repairCalls).toHaveLength(1)
    expect(outcome.state).toBe('done')
    expect(statuses.at(-1)?.[1]).toBe('committed')
  })

  it('keeps a block without asking development to fix non-code failures', async () => {
    verifyQueue = [
      {
        state: 'block',
        detail: '环境缺少依赖',
        blocking: [],
        verification: { verdict: 'block' },
        repairRecommended: false,
      },
    ]
    const pipeline = makePipeline()

    const outcome = await pipeline.executeContinuousAdvance('req-1', new AbortController().signal)

    expect(outcome).toEqual({
      state: 'failed',
      detail: '测试未通过（undetermined）：环境缺少依赖；未要求研发修改代码',
    })
    expect(statuses.at(-1)).toEqual([
      'req-1',
      'blocked',
      '测试未通过（undetermined）：环境缺少依赖；环境缺少依赖',
    ])
    expect(issueRecords).toEqual([])
    expect(repairCalls).toEqual([])
    expect(commitCalls).toEqual([])
    expect(verifyInputs).toHaveLength(1)
  })

  it('reports the failure kind and blocking list when repair is not recommended', async () => {
    verifyQueue = [
      {
        state: 'block',
        detail: '依赖缺失导致验证无法运行',
        blocking: ['依赖缺失'],
        verification: { verdict: 'block' },
        repairRecommended: false,
        failureKind: 'environment',
      },
    ]
    const pipeline = makePipeline()

    const outcome = await pipeline.executeContinuousAdvance('req-1', new AbortController().signal)

    expect(outcome).toEqual({
      state: 'failed',
      detail: '测试未通过（environment）：依赖缺失；未要求研发修改代码',
    })
    expect(statuses.at(-1)).toEqual([
      'req-1',
      'blocked',
      '测试未通过（environment）：依赖缺失；依赖缺失导致验证无法运行',
    ])
    expect(issueRecords).toEqual([])
    expect(repairCalls).toEqual([])
  })

  it('keeps an environment_error block out of repair and failure counting', async () => {
    verifyQueue = [
      {
        state: 'block',
        detail: '独立测试阻断（environment_error）：sh: 1: patch: not found',
        blocking: ['sh: 1: patch: not found'],
        verification: { verdict: 'block' },
        repairRecommended: false,
        failureKind: 'environment_error',
      },
    ]
    const pipeline = makePipeline()

    const outcome = await pipeline.executeContinuousAdvance('req-1', new AbortController().signal)

    expect(outcome).toEqual({
      state: 'failed',
      detail: '测试未通过（environment_error）：sh: 1: patch: not found；未要求研发修改代码',
    })
    expect(statuses.at(-1)).toEqual([
      'req-1',
      'blocked',
      '测试未通过（environment_error）：sh: 1: patch: not found；独立测试阻断（environment_error）：sh: 1: patch: not found',
    ])
    expect(issueRecords).toEqual([])
    expect(repairCalls).toEqual([])
    expect(commitCalls).toEqual([])
    expect(failureRounds).toEqual([])
    expect(verifyInputs).toHaveLength(1)
  })

  it('repairs a business-review failure with no blocking items instead of stopping at the quota', async () => {
    remainingRounds = 0
    verifyQueue = [
      {
        state: 'block',
        detail: '业务验收未给出具体项',
        blocking: [],
        verification: verificationRecord('pass'),
      },
    ]
    const pipeline = makePipeline()

    const outcome = await pipeline.executeContinuousAdvance('req-1', new AbortController().signal)

    expect(repairCalls).toHaveLength(1)
    expect(outcome.state).toBe('done')
    expect(statuses.at(-1)?.[1]).toBe('committed')
    expect(issueRecords).toEqual([])
  })
})

describe('advance pipeline self verification and dev clarification', () => {
  function arrangeRepair() {
    boundSession = devSessionRecordStub({
      reqId: 'req-1',
      requirementVersion: 1,
      sessionId: 'session-1',
      selectedBy: 'requirement-binding',
      reason: '修复原候选',
    })
    codeCandidateRecords = [candidateFor(9)]
    latestOpenIssue = requirementIssueStub({
      issueId: 'issue-open-1',
      requirementId: 'req-1',
      project: 'demo',
      attempt: 2,
      candidateSha256: '9'.repeat(64),
      evidence: {
        blocking: ['缺陷仍在'],
        environment: {
          requirementVersion: 1,
          planVersion: 1,
          candidateSha256: '9'.repeat(64),
          devWorkspace: root,
        },
      },
    })
  }

  it.each(['missing', 'unavailable', 'workspace', 'plan', 'project'])(
    'blocks repair on %s evidence',
    async (kind) => {
      arrangeRepair()
      if (kind === 'plan') latestPlan = { ...plan, planVersion: 2 }
      if (kind === 'project' && latestOpenIssue)
        latestOpenIssue = { ...latestOpenIssue, project: 'other' }
      if (kind === 'missing') boundSession = null
      if (kind === 'unavailable')
        acquireQueue = [
          { ok: false, state: 'unavailable', sessionId: 'session-1', detail: '无法恢复' },
        ]
      if (kind === 'workspace' && acquireOutcome.ok)
        acquireOutcome = { ...acquireOutcome, workspace: join(root, 'other') }
      const result = await makePipeline().executeContinuousAdvance(
        'req-1',
        new AbortController().signal,
      )
      expect(result.state).toBe('failed')
      expect(statuses.at(-1)?.[1]).toBe('blocked')
      expect(devCalls).toEqual([])
      expect(repairCalls).toEqual([])
      expect(issueUpdates).toEqual([])
      expect(commitCalls).toEqual([])
    },
  )

  it('blocks an open issue whose matching candidate has disappeared', async () => {
    arrangeRepair()
    codeCandidateRecords = []
    const result = await makePipeline().executeContinuousAdvance(
      'req-1',
      new AbortController().signal,
    )
    expect(result).toEqual({
      state: 'failed',
      detail: '问题单 issue-open-1 缺少匹配的当前候选，不能复用旧验证结果',
    })
    expect(statuses.at(-1)?.[1]).toBe('blocked')
    expect(issueUpdates).toEqual([])
    expect(commitRecords).toEqual([])
  })
  it('resolves a superseded issue instead of blocking when a newer candidate exists', async () => {
    arrangeRepair()
    codeCandidateRecords.push(candidateFor(10))
    const pipeline = makePipeline()
    const result = await pipeline.executeContinuousAdvance('req-1', new AbortController().signal)
    expect(result.state).toBe('done')
    expect(issueUpdates).toEqual([['issue-open-1', 'resolved', NOW]])
    expect(repairCalls).toEqual([])
  })

  it('keeps an open issue on failed repair and fixes it on a later success', async () => {
    arrangeRepair()
    repairOutcome = { ok: false, reason: '没有可用改动' }
    const pipeline = makePipeline()

    const failed = await pipeline.executeContinuousAdvance('req-1', new AbortController().signal)

    expect(failed).toEqual({ state: 'failed', detail: '定向修复未完成：没有可用改动' })
    expect(statuses.at(-1)).toEqual([
      'req-1',
      'blocked',
      '定向修复未完成：没有可用改动；问题单 issue-open-1 保留在研发队列',
    ])
    expect(repairCalls[0]).toMatchObject({
      blocking: ['缺陷仍在'],
      round: 2,
      candidate: { candidateSha256: '9'.repeat(64) },
    })
    expect(issueUpdates).toEqual([])

    statuses = []
    repairCalls = []
    repairOutcome = { ok: true }
    verifyQueue = [passVerify()]

    const fixed = await pipeline.executeContinuousAdvance('req-1', new AbortController().signal)

    expect(fixed).toEqual({
      state: 'done',
      detail: `需求 req-1 已完成研发、独立测试与提交：${SHA.slice(0, 12)}`,
    })
    expect(issueUpdates).toEqual([['issue-open-1', ISSUE_FIXED, NOW]])
    expect(commitCalls).toHaveLength(1)
    expect(closed).toEqual(['verify-1'])
  })

  it('routes to an alternative session when the chosen one is unavailable', async () => {
    orchestratorChoices = [
      {
        sessionId: 'session-model',
        reason: '同模块',
        source: 'model',
        alternatives: ['session-alt'],
      },
    ]
    acquireQueue = [
      { ok: false, state: 'unavailable', sessionId: 'session-model', detail: '工作区已删除' },
      {
        ok: true,
        session: agentSessionStub({ sessionId: 'session-alt' }),
        sessionId: 'session-alt',
        workspace: root,
        baselineCommit: 'b'.repeat(40),
        snapshotCommit: 's'.repeat(40),
        selectedBy: 'orchestrator',
        reason: '同模块',
        fresh: false,
      },
    ]
    const pipeline = makePipeline()

    const outcome = await pipeline.executeContinuousAdvance('req-1', new AbortController().signal)

    expect(outcome.state).toBe('done')
    expect(orchestratorCalls).toBe(1)
    expect(acquireCalls).toHaveLength(2)
    expect(acquireCalls[0]).toMatchObject({
      selectedSessionId: 'session-model',
      selectedBy: 'orchestrator',
      selectionReason: '同模块',
    })
    expect(acquireCalls[1]).toMatchObject({
      selectedSessionId: 'session-alt',
      selectedBy: 'orchestrator',
      selectionReason: '同模块；选中的会话不可用（工作区已删除），改用备选会话',
    })
  })

  it('uses the bound requirement session without asking the orchestrator', async () => {
    boundSession = devSessionRecordStub({
      reqId: 'req-1',
      requirementVersion: 1,
      sessionId: 'session-bound',
      reason: '已绑定同一任务包',
      selectedBy: 'requirement-binding',
    })
    acquireOutcome = {
      ok: true,
      session: agentSessionStub({ sessionId: 'session-bound' }),
      sessionId: 'session-bound',
      workspace: root,
      baselineCommit: 'b'.repeat(40),
      snapshotCommit: 's'.repeat(40),
      selectedBy: 'requirement-binding',
      reason: '已绑定同一任务包',
      fresh: false,
    }
    const pipeline = makePipeline()

    const outcome = await pipeline.executeContinuousAdvance('req-1', new AbortController().signal)

    expect(outcome.state).toBe('done')
    expect(orchestratorCalls).toBe(0)
    expect(acquireCalls[0]).toMatchObject({
      selectedSessionId: 'session-bound',
      selectedBy: 'requirement-binding',
      selectionReason: '已绑定同一任务包',
    })
  })

  it('rethrows an unexpected development error and still finishes the session', async () => {
    latestPlan = null
    planThrows = new Error('planning exploded')
    const pipeline = makePipeline()

    await expect(
      pipeline.executeContinuousAdvance('req-1', new AbortController().signal),
    ).rejects.toThrow('planning exploded')

    expect(finished).toHaveLength(1)
    expect(finished[0]?.['outcome']).toBe('研发请求异常：planning exploded')
    expect(openCalls).toBe(0)
  })

  it('finalizes a candidate and commits it through controlled integration', async () => {
    const { projectPath, workspace, base } = prepareIntegrationRepo()

    config = configWith({
      allowCodeCommit: true,
      projectPath,
      recordsRoot: join(root, 'records'),
    })
    const pipeline = makePipeline({ stubFinalize: false, stubCommit: false })
    writeFileSync(join(workspace, 'docs', 'a.md'), 'candidate change\n')

    const candidate = await pipeline.finalizeCandidate({
      reqId: 'req-1',
      plan,
      workspace,
      baselineCommit: base,
      snapshotCommit: base,
    })

    expect(candidate).toMatchObject({
      reqId: 'req-1',
      planVersion: 1,
      candidateVersion: 1,
      requirementVersion: 1,
      baselineCommit: base,
      snapshotCommit: base,
      createdAt: NOW,
    })
    expect(candidate.candidateSha256).toMatch(/^[0-9a-f]{64}$/)
    expect(candidate.diffPath).toBe(join(candidatesDir(config, 'req-1', 1), 'candidate-1.diff'))
    expect(readFileSync(candidate.diffPath, 'utf8')).toContain('candidate change')
    expect(codeCandidateRecords).toHaveLength(1)
    expect(codeCandidateRecords[0]).toMatchObject({ requirementId: 'req-1', ...candidate })
    expect(
      execFileSync('git', ['status', '--porcelain'], { cwd: workspace, encoding: 'utf8' }),
    ).toBe('')
    expect(
      execFileSync('git', ['log', '-1', '--pretty=%s'], {
        cwd: workspace,
        encoding: 'utf8',
      }).trim(),
    ).toBe('forgeloop: candidate checkpoint')

    const committed = await pipeline.commitCandidate({
      reqId: 'req-1',
      plan,
      candidate,
      requirementTitle: '实现改动',
    })

    expect(committed.ok).toBe(true)
    if (!committed.ok) throw new Error(committed.detail)
    expect(committed.commitSha).toMatch(/^[0-9a-f]{40}$/)
    const commitSha = committed.commitSha
    expect(
      execFileSync('git', ['rev-parse', 'HEAD'], { cwd: projectPath, encoding: 'utf8' }).trim(),
    ).toBe(commitSha)
    const message = execFileSync('git', ['log', '-1', '--pretty=%B'], {
      cwd: projectPath,
      encoding: 'utf8',
    })
    expect(message).toContain('feat: 实现改动')
    expect(message).toContain('ForgeLoop requirement: req-1')
    expect(message).toContain('Plan: v1')
    expect(message).toContain(`Candidate: ${candidate.candidateSha256}`)
    expect(message).toContain('Requirement version: v1')
    expect(commitRecords).toHaveLength(1)
    expect(commitRecords[0]).toMatchObject({
      requirementId: 'req-1',
      planVersion: 1,
      candidateSha256: candidate.candidateSha256,
      commitSha,
      commitMessage: '实现改动',
      checkCommand: ['node', '-e', 'process.exit(0)'],
    })
    const commitRecordPath = join(
      integrationDir(config, 'req-1', candidate.candidateSha256),
      'commit.json',
    )
    expect(JSON.parse(readFileSync(commitRecordPath, 'utf8'))).toMatchObject({
      reqId: 'req-1',
      planVersion: 1,
      candidateSha256: candidate.candidateSha256,
      commitSha,
      at: NOW,
    })

    const again = await pipeline.commitCandidate({
      reqId: 'req-1',
      plan,
      candidate,
      requirementTitle: '实现改动',
    })
    expect(again).toEqual({ ok: true, commitSha })
    expect(commitRecords).toHaveLength(1)
  })

  it('reuses the same candidate record when a re-finalize produces the same diff', async () => {
    const { projectPath, workspace, base } = prepareIntegrationRepo()
    config = configWith({
      allowCodeCommit: true,
      projectPath,
      recordsRoot: join(root, 'records'),
    })
    const pipeline = makePipeline({ stubFinalize: false, stubCommit: false })
    writeFileSync(join(workspace, 'docs', 'a.md'), 'candidate change\n')
    const input = {
      reqId: 'req-1',
      plan,
      workspace,
      baselineCommit: base,
      snapshotCommit: base,
    }
    const first = await pipeline.finalizeCandidate(input)
    expect(first.candidateVersion).toBe(1)
    const again = await pipeline.finalizeCandidate(input)
    expect(again.candidateVersion).toBe(1)
    expect(again.candidateSha256).toBe(first.candidateSha256)
    expect(codeCandidateRecords).toHaveLength(1)
  })
})

describe('commit check transient retry', () => {
  it('retries the commit check once when its output is a transient timeout', async () => {
    const { projectPath, workspace, base } = prepareIntegrationRepo()
    const counter = join(root, 'commit-check-count.txt')
    config = configWith({
      allowCodeCommit: true,
      projectPath,
      recordsRoot: join(root, 'records'),
    })
    config = {
      ...config,
      autonomy: {
        ...config.autonomy,
        commitCheckCommand: [
          'bash',
          '-c',
          `echo x >> ${counter}; echo "Test timed out in 20000ms"; exit 1`,
        ],
      },
    }
    const pipeline = makePipeline({ stubFinalize: false, stubCommit: false })
    writeFileSync(join(workspace, 'docs', 'a.md'), 'candidate change\n')
    const candidate = await pipeline.finalizeCandidate({
      reqId: 'req-1',
      plan,
      workspace,
      baselineCommit: base,
      snapshotCommit: base,
    })
    const result = await pipeline.commitCandidate({
      reqId: 'req-1',
      plan,
      candidate,
      requirementTitle: '实现改动',
    })
    expect(result.ok).toBe(false)
    expect(readFileSync(counter, 'utf8').trim().split('\n')).toHaveLength(2)
  })

  it('does not retry a deterministic commit check failure', async () => {
    const { projectPath, workspace, base } = prepareIntegrationRepo()
    const counter = join(root, 'commit-check-count.txt')
    config = configWith({
      allowCodeCommit: true,
      projectPath,
      recordsRoot: join(root, 'records'),
    })
    config = {
      ...config,
      autonomy: {
        ...config.autonomy,
        commitCheckCommand: ['bash', '-c', `echo x >> ${counter}; echo "assertion failed"; exit 1`],
      },
    }
    const pipeline = makePipeline({ stubFinalize: false, stubCommit: false })
    writeFileSync(join(workspace, 'docs', 'a.md'), 'candidate change\n')
    const candidate = await pipeline.finalizeCandidate({
      reqId: 'req-1',
      plan,
      workspace,
      baselineCommit: base,
      snapshotCommit: base,
    })
    const result = await pipeline.commitCandidate({
      reqId: 'req-1',
      plan,
      candidate,
      requirementTitle: '实现改动',
    })
    expect(result.ok).toBe(false)
    expect(readFileSync(counter, 'utf8').trim().split('\n')).toHaveLength(1)
  })
})

describe('candidate recovery evidence', () => {
  function reviseDuringAdvance() {
    const current = requirementOf()
    requirement = {
      ...current,
      versions: [
        ...current.versions,
        { ...requireValue(current.versions[0]), version: 2, text: '另一版本' },
      ],
    }
  }

  it.each(['assembly', 'verification'])(
    'does not let an open verification session advance a revision replaced during %s',
    async (stage) => {
      config = configWith({ deploymentTargetFor: 'req-1' })
      const pipeline = makePipeline(
        stage === 'assembly'
          ? { onFinalize: reviseDuringAdvance }
          : { onVerification: reviseDuringAdvance },
      )
      const result = await pipeline.executeContinuousAdvance('req-1', new AbortController().signal)
      expect(result).toMatchObject({ state: 'failed', detail: stringContaining('需求已修订') })
      expect(verifyInputs).toHaveLength(stage === 'assembly' ? 0 : 1)
      expect(closed).toEqual(['verify-1'])
      expect(commitCalls).toEqual([])
      expect(repairCalls).toEqual([])
      expect(failureRounds).toEqual([])
      expect(statuses.map(([, status]) => status)).toEqual(
        stage === 'assembly' ? [DEVELOPING] : [DEVELOPING, 'verifying'],
      )
    },
  )

  function lowRiskDiff() {
    writeFileSync(
      join(root, 'candidate-1.diff'),
      'diff --git a/docs/a.md b/docs/a.md\n--- a/docs/a.md\n+++ b/docs/a.md\n@@ -1 +1 @@\n-old\n+new\n',
    )
  }

  it.each(['abort', 'cancel', 'revision'])(
    'stops after %s while opening the deferred verification session',
    async (kind) => {
      const controller = new AbortController()
      const pipeline = makePipeline({
        onOpenVerification: () => {
          const current = requirementOf()
          if (kind === 'abort') controller.abort()
          if (kind === 'cancel') requirement = { ...current, status: 'cancelled' }
          if (kind === 'revision') reviseDuringAdvance()
        },
      })
      const result = await pipeline.executeContinuousAdvance('req-1', controller.signal)
      expect(result.state).toBe('failed')
      expect(verifyInputs).toEqual([])
      expect(commitCalls).toEqual([])
      expect(closed).toEqual(['verify-1'])
      expect(statuses.map(([, status]) => status)).toEqual([DEVELOPING])
    },
  )

  it('does not open a deferred session if cancelled during candidate assembly', async () => {
    const controller = new AbortController()
    const pipeline = makePipeline({ onFinalize: () => controller.abort() })
    const result = await pipeline.executeContinuousAdvance('req-1', controller.signal)
    expect(result).toEqual({ state: 'failed', detail: '验证已取消' })
    expect(openCalls).toBe(0)
    expect(verifyInputs).toEqual([])
    expect(commitCalls).toEqual([])
    expect(repairCalls).toEqual([])
    expect(failureRounds).toEqual([])
    expect(statuses.map(([, status]) => status)).toEqual([DEVELOPING])
  })

  it('discards a self-verification when the requirement changes during assembly', async () => {
    lowRiskDiff()
    devOutcomes = {
      a: { state: 'delivered', reason: '', selfVerification: selfVerification() },
      b: { state: 'delivered', reason: '', selfVerification: selfVerification() },
    }
    const pipeline = makePipeline({ onFinalize: reviseDuringAdvance })
    const result = await pipeline.executeContinuousAdvance('req-1', new AbortController().signal)
    expect(result).toMatchObject({ state: 'failed', detail: stringContaining('需求已修订') })
    expect(commitCalls).toEqual([])
    expect(statuses.map(([, status]) => status)).toEqual([DEVELOPING])
    expect(openCalls).toBe(0)
    expect(failureRounds).toEqual([])
  })

  it('delivers a self-verified documentation candidate even when the independent model is unavailable', async () => {
    lowRiskDiff()
    devOutcomes = {
      a: { state: 'delivered', reason: '', selfVerification: selfVerification() },
      b: { state: 'delivered', reason: '', selfVerification: selfVerification() },
    }
    openVerificationOutcome = { ok: false, result: { detail: '验证服务不可用' } }
    const result = await makePipeline().executeContinuousAdvance(
      'req-1',
      new AbortController().signal,
    )
    expect(result.state, result.detail).toBe('done')
    expect(commitCalls).toHaveLength(1)
    expect(openCalls).toBe(0)
    expect(failureRounds).toHaveLength(0)
  })

  it('keeps the pre-development gate for installable candidates', async () => {
    config = configWith({ deploymentTargetFor: 'auto' })
    openVerificationOutcome = { ok: false, result: { detail: '验证服务不可用' } }
    const result = await makePipeline().executeContinuousAdvance(
      'req-1',
      new AbortController().signal,
    )
    expect(result).toMatchObject({ state: 'failed', detail: '验证服务不可用' })
    expect(devCalls).toEqual([])
    expect(commitCalls).toEqual([])
    expect(openCalls).toBe(1)
  })

  it('injects an isolated candidate fault only once for the same requirement and plan version', () => {
    const pipeline = makePipeline()
    const source = join(root, 'file.txt')
    writeFileSync(source, 'baseline')
    vi.stubEnv('FORGELOOP_FAULT_INJECT', JSON.stringify({ file: 'file.txt', append: '-fault' }))
    try {
      pipeline.injectCandidateFault('req-1', 1, root)
      const marker = join(candidatesDir(config, 'req-1', 1), 'fault-injection.json')
      const first = readFileSync(marker, 'utf8')
      expect(JSON.parse(first)).toMatchObject({
        reqId: 'req-1',
        planVersion: 1,
        kind: 'isolated-fault-injection',
        file: 'file.txt',
      })
      pipeline.injectCandidateFault('req-1', 1, root)
      expect(readFileSync(source, 'utf8')).toBe('baseline-fault')
      expect(readFileSync(marker, 'utf8')).toBe(first)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it.each(['missing', 'malformed'])(
    'requires independent review when a delivered task self report is %s',
    async (kind) => {
      lowRiskDiff()
      artifactsByTask.set('a', { taskId: 'a' })
      if (kind === 'malformed') {
        const dir = evidenceDir(config, 'req-1', 1, 'a')
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, 'self-verification.json'), '{')
      }
      devOutcomes = { b: { state: 'delivered', reason: '', selfVerification: selfVerification() } }
      const outcome = await makePipeline().executeContinuousAdvance(
        'req-1',
        new AbortController().signal,
      )
      expect(outcome.state).toBe('done')
      expect(outcome.detail).toContain('独立测试')
      expect(statuses.map(([, state]) => state)).toEqual([DEVELOPING, VERIFYING, COMMITTED])
    },
  )

  it('keeps the self-verification report and blocks when the commit is declined', async () => {
    lowRiskDiff()
    devOutcomes = {
      a: { state: 'delivered', reason: '', selfVerification: selfVerification() },
      b: { state: 'delivered', reason: '', selfVerification: selfVerification() },
    }
    commitResult = { ok: false, detail: '候选已变化' }
    const outcome = await makePipeline().executeContinuousAdvance(
      'req-1',
      new AbortController().signal,
    )
    expect(outcome).toEqual({ state: 'failed', detail: '受控提交未完成：候选已变化' })
    expect(statuses.at(-1)).toEqual(['req-1', 'blocked', outcome.detail])
    expect(
      existsSync(
        join(candidatesDir(config, 'req-1', 1), 'self-verification-' + '1'.repeat(16) + '.json'),
      ),
    ).toBe(true)
    expect(commitRecords).toEqual([])
  })

  it('does not start verification when the requirement is cancelled during candidate assembly', async () => {
    const pipeline = makePipeline({
      onFinalize: () => {
        requirement = { ...requirementOf(), status: 'cancelled' }
      },
    })
    const outcome = await pipeline.executeContinuousAdvance('req-1', new AbortController().signal)
    expect(outcome.state).toBe('failed')
    expect(outcome.detail).toContain('已取消')
    expect(statuses.map(([, status]) => status)).toEqual([DEVELOPING])
    expect(commitRecords).toEqual([])
  })

  it('refuses a candidate whose allowed-file header cannot be interpreted', async () => {
    lowRiskDiff()
    requirement = {
      ...requirementOf(),
      versions: [
        {
          version: 1,
          text: '允许修改的文件（仅限）：\n- ../outside.md',
          createdAt: NOW,
          revisedBy: 'owner',
          source: 'test',
        },
      ],
    }
    const outcome = await makePipeline().executeContinuousAdvance(
      'req-1',
      new AbortController().signal,
    )
    expect(outcome.state).toBe('failed')
    expect(outcome.detail).toContain('候选需求范围声明无效')
    expect(commitRecords).toEqual([])
  })

  it.each([
    { kind: 'different failure', failureKind: 'environment', workspaceSha256: 'original' },
    { kind: 'missing classification', failureKind: '', workspaceSha256: 'original' },
    { kind: 'changed workspace', failureKind: 'test_error', workspaceSha256: 'updated' },
  ])(
    'does not consider two blocks identical for $kind',
    async ({ failureKind, workspaceSha256 }) => {
      const previous = {
        verdict: 'block',
        requirementVersion: 1,
        failureKind,
        workspaceSha256,
        blocking: ['校验失败'],
        reason: '',
        verifiedAt: NOW,
      }
      const current = { ...previous, failureKind: 'test_error', workspaceSha256: 'original' }
      const pipeline = makePipeline({ attempts: [previous, current] })
      const outcome = await pipeline.executeContinuousAdvance('req-1', new AbortController().signal)
      expect(outcome.state, outcome.detail).toBe('done')
      expect(outcome.detail).toContain('独立测试')
      expect(statuses.at(-1)?.[1]).toBe(COMMITTED)
    },
  )

  it.each(['deferred', 'already open'])(
    'stops repeated deterministic failures when verification is %s',
    async (mode) => {
      if (mode === 'already open') config = configWith({ deploymentTargetFor: 'req-1' })
      const previous = {
        verdict: 'block',
        requirementVersion: 1,
        failureKind: 'test_error',
        workspaceSha256: 'original',
        blocking: [],
        reason: '',
        verifiedAt: NOW,
        attemptNumber: 1,
      }
      const pipeline = makePipeline({ attempts: [previous, { ...previous, attemptNumber: 2 }] })
      const outcome = await pipeline.executeContinuousAdvance('req-1', new AbortController().signal)
      expect(outcome.state).toBe('failed')
      expect(outcome.detail).toContain('同一候选的同一确定性失败已重复（test_error：无阻断项）')
      expect(openCalls).toBe(mode === 'already open' ? 1 : 0)
      expect(verifyInputs).toEqual([])
      expect(repairCalls).toEqual([])
      expect(statuses.at(-1)?.[1]).toBe('blocked')
      expect(commitRecords).toEqual([])
    },
  )
})

describe('candidate identity while independent verification is pending', () => {
  function revise() {
    const current = requireValue(requirement)
    requirement = {
      ...current,
      versions: [
        ...current.versions,
        { ...requireValue(current.versions[0]), version: 2, text: '替换原始交付范围' },
      ],
    }
  }

  it.each(['cancel', 'revise'])(
    'stops on %s when a repair produces a new candidate',
    async (action) => {
      verifyQueue = [
        {
          state: 'block',
          detail: '测试失败',
          blocking: ['缺少断言'],
          verification: verificationRecord('block'),
        },
      ]
      const pipeline = makePipeline({
        onFinalize: () => {
          if (finalizeCalls.length !== 1) return
          if (action === 'revise') revise()
          else requirement = { ...requireValue(requirement), status: 'cancelled' }
        },
      })
      const result = await pipeline.executeContinuousAdvance('req-1', new AbortController().signal)
      expect(result.state, result.detail).toBe('failed')
      expect(result.detail).toContain(action === 'revise' ? '需求已修订' : '已取消')
      expect(verifyInputs).toHaveLength(1)
      expect(commitCalls).toEqual([])
      expect(closed).toEqual(['verify-1'])
    },
  )

  it('never submits a passing result for a requirement revised during verification', async () => {
    const pipeline = makePipeline({ onVerification: revise })
    const result = await pipeline.executeContinuousAdvance('req-1', new AbortController().signal)
    expect(result).toEqual({ state: 'failed', detail: '需求已修订，不能使用旧验证方案' })
    expect(verifyInputs).toHaveLength(1)
    expect(commitCalls).toEqual([])
    expect(statuses.some(([, status]) => status === COMMITTED)).toBe(false)
  })

  it('rechecks durable failure history when a deferred session opens', async () => {
    const attempts: Array<Record<string, unknown>> = []
    const pipeline = makePipeline({
      attempts,
      onOpenVerification: () => {
        const failure = {
          verdict: 'block',
          requirementVersion: 1,
          failureKind: 'test_error',
          workspaceSha256: 'original',
          blocking: ['重复失败'],
          reason: '',
          verifiedAt: NOW,
        }
        attempts.push({ ...failure, attemptNumber: 1 }, { ...failure, attemptNumber: 2 })
      },
    })
    const result = await pipeline.executeContinuousAdvance('req-1', new AbortController().signal)
    expect(result.state).toBe('failed')
    expect(result.detail).toContain('同一候选的同一确定性失败已重复')
    expect(statuses.at(-1)?.[1]).toBe('blocked')
    expect(verifyInputs).toEqual([])
    expect(commitCalls).toEqual([])
    expect(closed).toEqual(['verify-1'])
  })
})

describe('controlled commit evidence and architecture interruptions', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  function governed() {
    config = {
      ...config,
      architectureGovernance: {
        checkerPath: join(root, 'checker.mjs'),
        policyText: '{}',
        policySha256: 'a'.repeat(64),
        checkerSha256: 'b'.repeat(64),
      },
    }
    return vi.spyOn(architecture, 'assessCandidateArchitecture')
  }

  it('falls back to independent checks for an unreadable self-verification report', async () => {
    artifactsByTask.set('a', { taskId: 'a' })
    mkdirSync(join(evidenceDir(config, 'req-1', 1, 'a'), 'self-verification.json'), {
      recursive: true,
    })
    const result = await makePipeline().executeContinuousAdvance(
      'req-1',
      new AbortController().signal,
    )
    expect(result.state).toBe('done')
    expect(result.detail).toContain('独立测试')
    expect(statuses.map(([, state]) => state)).toEqual([DEVELOPING, VERIFYING, COMMITTED])
  })

  it.each([
    { label: 'missing', log: undefined, expected: '' },
    { label: 'empty', log: ' \n ', expected: '' },
    { label: 'short', log: '\ncompiler stopped\n', expected: 'compiler stopped' },
    {
      label: 'long',
      log: 'omit-prefix' + 'x'.repeat(1496) + 'tail',
      expected: 'x'.repeat(1496) + 'tail',
    },
    { label: 'diagnostic', log: 'setup\nError: bad format', expected: 'Error: bad format' },
  ])(
    'retains a failed commit as a single repair issue with a $label log',
    async ({ log, expected }) => {
      config = configWith({ allowCodeCommit: true })
      const candidate = candidateFor(1)
      writeFileSync(
        candidate.diffPath,
        'diff --git a/docs/a.md b/docs/a.md\n--- a/docs/a.md\n+++ b/docs/a.md\n@@ -1 +1 @@\n-old\n+new\n',
      )
      const dir = integrationDir(config, 'req-1', candidate.candidateSha256)
      const checkLogPath = join(dir, 'commit-check.log')
      mkdirSync(dir, { recursive: true })
      if (log !== undefined) writeFileSync(checkLogPath, log)
      const integrationBoundary = vi.spyOn(integration, 'integrateCandidate').mockResolvedValue({
        ok: false,
        checkPassed: false,
        commitSha: '',
        files: [],
        checkLogPath,
        checkSha256: '',
        detail: '提交检查退出码 2',
      })
      const outcome = await makePipeline({ stubCommit: false }).executeContinuousAdvance(
        'req-1',
        new AbortController().signal,
      )
      expect(outcome.state).toBe('failed')
      expect(outcome.detail).toContain('提交检查退出码 2')
      expect(issueRecords).toHaveLength(1)
      const issue = requireValue(issueRecords[0])
      const failure = '提交检查退出码 2：受控提交前的检查未通过，提交被拒绝'
      expect(issue.evidence.blocking).toEqual(
        expected === '' ? [failure] : [failure, '提交检查输出（尾部）：' + expected],
      )
      expect(issue.evidence.logs).toEqual([checkLogPath])
      expect(issue.evidence.environment).toMatchObject({
        verificationReportPath: '',
        verificationReportSha256: '',
        verificationEvidenceDir: '',
      })
      expect(issue.verificationSha256).toBe('')
      expect(failureRounds).toMatchObject([{ stage: 'formal_test' }])
      expect(commitRecords).toEqual([])
      expect(integrationBoundary).toHaveBeenCalledTimes(1)
    },
  )

  it('honors a stop after candidate assembly and before architecture evaluation', async () => {
    const controller = new AbortController()
    const assessment = governed().mockResolvedValue({
      status: 'passed',
      sourceSha256: 'c'.repeat(64),
    })
    const result = await makePipeline({
      onFinalize: () => controller.abort(),
    }).executeContinuousAdvance('req-1', controller.signal)
    expect(result).toEqual({ state: 'failed', detail: '架构检查已取消' })
    expect(assessment).not.toHaveBeenCalled()
    expect(statuses.at(-1)?.[1]).toBe('blocked')
    expect(commitRecords).toEqual([])
  })

  it('preserves cancellation when the architecture result arrives after withdrawal', async () => {
    governed().mockImplementationOnce(() => {
      requirement = { ...requirementOf(), status: 'cancelled' }
      return Promise.resolve({ status: 'passed', sourceSha256: 'c'.repeat(64) })
    })
    const result = await makePipeline().executeContinuousAdvance(
      'req-1',
      new AbortController().signal,
    )
    expect(result.state).toBe('failed')
    expect(result.detail).toContain('已取消')
    expect(statuses.map(([, state]) => state)).toEqual([DEVELOPING])
    expect(commitRecords).toEqual([])
  })

  it('does not run an architecture repair after plan authorization was revoked', async () => {
    governed().mockImplementationOnce(() => {
      authorizedPlanResult = { ok: false, result: { message: '任务包已撤销' } }
      return Promise.resolve({ status: 'violations', details: ['layer violation'] })
    })
    const result = await makePipeline().executeContinuousAdvance(
      'req-1',
      new AbortController().signal,
    )
    expect(result).toEqual({ state: 'failed', detail: '任务包授权已失效：任务包已撤销' })
    expect(statuses.at(-1)?.[1]).toBe('blocked')
    expect(failureRounds).toHaveLength(1)
    expect(commitRecords).toEqual([])
  })

  it('rejects a repaired candidate that introduces an architecture violation without starting another repair', async () => {
    governed()
      .mockResolvedValueOnce({ status: 'passed', sourceSha256: '1'.repeat(64) })
      .mockResolvedValue({ status: 'violations', details: ['layer violation'] })
    verifyQueue = [
      {
        state: 'block',
        detail: '测试失败',
        blocking: ['缺少断言'],
        verification: verificationRecord('block'),
      },
    ]
    const result = await makePipeline().executeContinuousAdvance(
      'req-1',
      new AbortController().signal,
    )
    expect(result).toEqual({ state: 'failed', detail: '候选架构检查阻断：layer violation' })
    expect(statuses.at(-1)?.[1]).toBe('blocked')
    expect(repairCalls).toHaveLength(1)
    expect(commitRecords).toEqual([])
  })

  it('honors an explicit verification retry after two identical failed reports', async () => {
    const previous = {
      verdict: 'block',
      requirementVersion: 1,
      failureKind: 'test_error',
      workspaceSha256: 'same',
      blocking: ['检查失败'],
      reason: '',
      verifiedAt: NOW,
      attemptNumber: 1,
    }
    const pipeline = makePipeline({
      attempts: [previous, { ...previous, attemptNumber: 2 }],
      requests: [
        { action: 'verify', source: 'web-decision:retry', createdAt: '2026-11-03T10:01:00.000Z' },
      ],
    })
    const outcome = await pipeline.executeContinuousAdvance('req-1', new AbortController().signal)
    expect(outcome.state).toBe('done')
    expect(outcome.detail).toContain('独立测试')
    expect(statuses.at(-1)?.[1]).toBe(COMMITTED)
  })

  it.each([
    { fault: 'digest', reason: '提交前架构复核阻断：源码快照与候选验证记录不一致' },
    { fault: 'withdrawn', reason: '需求已不存在；旧候选不能提交' },
    { fault: 'superseded', reason: '已有更新的候选；旧候选不能提交' },
  ])(
    'keeps the original project unchanged for a late $fault failure at integration',
    async ({ fault, reason }) => {
      const { projectPath, workspace, base } = prepareIntegrationRepo()
      config = configWith({
        allowCodeCommit: true,
        projectPath,
        recordsRoot: join(root, 'records'),
      })
      governed().mockImplementation(() => {
        if (fault === 'withdrawn') requirement = null
        if (fault === 'superseded') codeCandidateRecords = []
        return Promise.resolve({
          status: 'passed',
          sourceSha256: (fault === 'digest' ? '2' : '1').repeat(64),
        })
      })
      const pipeline = makePipeline({ stubFinalize: false, stubCommit: false })
      writeFileSync(join(workspace, 'docs', 'a.md'), 'candidate content\n')
      const candidate = await pipeline.finalizeCandidate({
        reqId: 'req-1',
        plan,
        workspace,
        baselineCommit: base,
        snapshotCommit: base,
        predecessorCandidateSha256: '',
      })
      const outcome = await pipeline.commitCandidate({
        reqId: 'req-1',
        plan,
        candidate: { ...candidate, architectureSourceSha256: '1'.repeat(64) },
        requirementTitle: '更新文档',
      })
      expect(outcome).toMatchObject({ ok: false, detail: reason })
      expect(readFileSync(join(projectPath, 'docs', 'a.md'), 'utf8')).toBe('base\n')
      expect(
        execFileSync('git', ['rev-parse', 'HEAD'], { cwd: projectPath, encoding: 'utf8' }).trim(),
      ).toBe(base)
      expect(commitRecords).toEqual([])
    },
  )

  it('stops after the configured number of repairs and preserves the last verification detail', async () => {
    verifyQueue = Array.from({ length: 4 }, (_, i) => ({
      state: 'block',
      detail: '断言错误 ' + (i + 1),
      blocking: [],
      verification: verificationRecord('block'),
    }))
    const result = await makePipeline().executeContinuousAdvance(
      'req-1',
      new AbortController().signal,
    )
    expect(result.state).toBe('failed')
    expect(result.detail).toContain('断言错误 4')
    expect(issueRecords).toHaveLength(4)
    expect(statuses.at(-1)?.[1]).toBe('blocked')
    expect(repairCalls).toHaveLength(3)
    expect(commitRecords).toEqual([])
  })

  it('waits for an occupied alternative session instead of bypassing its lease', async () => {
    orchestratorChoices = [
      { sessionId: 'prior', reason: '同模块', source: 'model', alternatives: ['busy', 'other'] },
    ]
    acquireQueue = [
      { ok: false, state: 'unavailable', sessionId: 'prior', detail: '会话不存在' },
      { ok: false, state: 'busy', sessionId: 'busy', detail: '备选会话正忙' },
    ]
    const result = await makePipeline().executeContinuousAdvance(
      'req-1',
      new AbortController().signal,
    )
    expect(result).toEqual({ state: 'done', detail: '备选会话正忙' })
    expect(statuses.at(-1)).toEqual(['req-1', 'awaiting_dev_session', '备选会话正忙'])
    expect(commitRecords).toEqual([])
  })

  it.each(['independent', 'self'])(
    'does not overwrite a cancellation during a failed %s commit',
    async (mode) => {
      if (mode === 'self') {
        writeFileSync(
          join(root, 'candidate-1.diff'),
          'diff --git a/docs/a.md b/docs/a.md\n--- a/docs/a.md\n+++ b/docs/a.md\n@@ -1 +1 @@\n-old\n+new\n',
        )
        devOutcomes = {
          a: { state: 'delivered', reason: '', selfVerification: selfVerification() },
          b: { state: 'delivered', reason: '', selfVerification: selfVerification() },
        }
      }
      const pipeline = makePipeline({ stubCommit: false })
      vi.spyOn(pipeline, 'commitCandidate').mockImplementationOnce(() => {
        requirement = { ...requirementOf(), status: 'cancelled' }
        return Promise.resolve({ ok: false, detail: '提交前撤销需求' })
      })
      const result = await pipeline.executeContinuousAdvance('req-1', new AbortController().signal)
      expect(result).toEqual({ state: 'failed', detail: '受控提交未完成：提交前撤销需求' })
      expect(statuses.map(([, state]) => state)).toEqual(
        mode === 'self' ? [DEVELOPING] : [DEVELOPING, VERIFYING],
      )
      expect(commitRecords).toEqual([])
    },
  )
})

it('tries further sessions after unavailable alternatives before settling on a usable one', async () => {
  orchestratorChoices = [
    { sessionId: 'first', source: 'model', reason: '同模块', alternatives: ['deleted', 'live'] },
  ]
  acquireQueue = [
    { ok: false, state: 'unavailable', sessionId: 'first', detail: '无法恢复' },
    { ok: false, state: 'unavailable', sessionId: 'deleted', detail: '缺少工作区' },
    {
      ok: true,
      session: agentSessionStub({ sessionId: 'live' }),
      sessionId: 'live',
      workspace: root,
      baselineCommit: 'a'.repeat(40),
      snapshotCommit: 'b'.repeat(40),
      selectedBy: 'orchestrator',
      reason: '可用',
      fresh: false,
    },
  ]
  const result = await makePipeline().executeContinuousAdvance(
    'req-1',
    new AbortController().signal,
  )
  expect(result.state).toBe('done')
  expect(finished).toMatchObject([{ sessionId: 'live' }])
  expect(commitCalls).toHaveLength(1)
})
