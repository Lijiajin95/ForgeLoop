import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { LegacyVerification } from '../src/runtime/legacy-verification.js'
import { resolveConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import type { ForgeLoopConfig } from '../src/config.js'
import type { VerificationPlan } from '../src/domain/verification.js'
import type { VerificationCheckRecord } from '../src/runtime/verification-checks.js'
import type { Requirement, RequirementAnalysis } from '../src/domain/requirement.js'
import { runFormalTest } from '../src/runtime/formal-test.js'
import { VerificationCheckRegistry } from '../src/runtime/verification-checks.js'
import {
  arrayFieldOf,
  parseJsonRecord,
  recordFieldOf,
  recordOf,
  requireValue,
  stringFieldOf,
} from './support/runtime.js'
import { asyncResult } from './support/runtime.js'

/**
 * 旧验证链路的执行准备、命令补执行、敏感性对照与业务验收分支。
 * 延续 coverage-legacy-verification.test.ts 的 fixture，但把工作区内容交给
 * runCommand 的 worktree add 步骤生成，从公共入口 verifyCandidate 观察结论。
 */

interface MockState {
  addCode: number
  addStdout: string
  addStderr: string
  applyCode: number
  applyStdout: string
  applyStderr: string
  prepareCode: number
  tree: string
  heads: string[]
  headCalls: number
  statusOutput: string
  packageJson: string | null
  controls: string | null
}

const state = vi.hoisted<MockState>(() => ({
  addCode: 0,
  addStdout: '',
  addStderr: '',
  applyCode: 0,
  applyStdout: '',
  applyStderr: '',
  prepareCode: 0,
  tree: 'tree-1',
  heads: ['head-1', 'head-1'],
  headCalls: 0,
  statusOutput: '',
  packageJson: null,
  controls: null,
}))

vi.mock('../src/runtime/workspace.js', async () => {
  const { mkdirSync, writeFileSync: write } = await import('node:fs')
  const pathModule = await import('node:path')
  const seedWorkspace = (workspace: string): void => {
    if (state.packageJson !== null) {
      mkdirSync(workspace, { recursive: true })
      write(pathModule.join(workspace, 'package.json'), state.packageJson)
    }
    if (state.controls !== null) {
      mkdirSync(pathModule.join(workspace, 'verification'), { recursive: true })
      write(pathModule.join(workspace, 'verification', 'controls.json'), state.controls)
    }
  }
  return {
    runCommand: (executable: string, args: readonly string[]) => {
      if (executable === 'git' && args[0] === 'worktree' && args[1] === 'add') {
        seedWorkspace(args[3] ?? '')
        return { code: state.addCode, stdout: state.addStdout, stderr: state.addStderr }
      }
      if (executable === 'git' && args[0] === 'apply') {
        return { code: state.applyCode, stdout: state.applyStdout, stderr: state.applyStderr }
      }
      if (executable === 'git' && args[0] === 'reset') {
        return { code: 0, stdout: '', stderr: '' }
      }
      return { code: state.prepareCode, stdout: '', stderr: '' }
    },
    requireGit: (_cwd: string, args: readonly string[]) => {
      if (args[0] === 'rev-parse' && args[1] === 'HEAD^{tree}') return `${state.tree}\n`
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
        const head = state.heads[Math.min(state.headCalls, state.heads.length - 1)] ?? 'head-1'
        state.headCalls += 1
        return `${head}\n`
      }
      return ''
    },
    git: () => ({ code: 0, stdout: state.statusOutput, stderr: '' }),
  }
})

let root = ''
let config: ForgeLoopConfig
let verification: LegacyVerification
let repository: Repository | undefined
let recorded: unknown[]
let failureRounds: unknown[]
let businessReviews: unknown[]
let snapshot: {
  runs: readonly VerificationCheckRecord[]
  integrityIssues: string[]
  startedAt: string
} | null
let sendStatus: 'completed' | 'aborted' | 'timeout' | 'error'
let attemptNumber = 1
let preparations: Array<Record<string, unknown>> = []
let prompts: string[] = []
let activityEvents: Array<Record<string, unknown>> = []
let preparationUpdates: Array<[string, Record<string, unknown>]> = []
let controlsMode: 'results' | 'null' = 'results'
let devPrecheckCommand: string[] = []
let responses: Array<{
  status: 'completed' | 'aborted' | 'timeout' | 'error'
  text: string
  reason?: string
}> = []

const check = {
  label: 'check-1',
  argv: ['node', '-e', 'process.exit(0)'],
  expectedOutput: '',
  expectFailure: false,
}

const designWithChecks: VerificationPlan = {
  scenarios: [
    {
      scenario: '完成改动',
      acceptanceCriterion: '改动可见',
      method: '检查文件',
      required: true,
      checks: [check],
    },
  ],
}

const designWithoutChecks: VerificationPlan = {
  scenarios: [
    {
      scenario: '完成改动',
      acceptanceCriterion: '改动可见',
      method: '检查文件',
      required: true,
      checks: [],
    },
  ],
}

// 一个场景已有命令、另一个场景还没有命令：保持设计原样进入执行，
// 用来观察旧方案里省略 checks 的场景在各处按空命令处理。
const designMixed: VerificationPlan = {
  scenarios: [
    {
      scenario: '完成改动',
      acceptanceCriterion: '改动可见',
      method: '检查文件',
      required: true,
      checks: [check],
    },
    {
      scenario: '补充场景',
      acceptanceCriterion: '也可观察',
      method: '稍后再准备命令',
      required: true,
    },
  ],
}

function runRecord(overrides: Partial<VerificationCheckRecord> = {}): VerificationCheckRecord {
  return {
    label: 'check-1',
    argv: ['node', '-e', 'process.exit(0)'],
    exitCode: 0,
    timedOut: false,
    aborted: false,
    durationMs: 1,
    output: 'prepared ok',
    logPath: join(root, 'check-1.log'),
    logSha256: 'sha',
    ...overrides,
  }
}

function buildVerification(prepareCommand: readonly string[] = []): LegacyVerification {
  repository?.close()
  config = resolveConfig({
    project: 'demo',
    projectPath: root,
    recordsRoot: join(root, '.forgeloop'),
    agent: { timeoutSeconds: 10 },
    formalTestTimeoutSeconds: 10,
    worktreePrepareCommand: [...prepareCommand],
    ...(devPrecheckCommand.length > 0 ? { devPrecheckCommand } : {}),
  })
  const repo = new Repository(Database.open(':memory:'))
  repository = repo
  repo.recordVerification = (value) => {
    recorded.push(value)
  }
  repo.recordBusinessReview = (value) => {
    businessReviews.push(value)
  }
  repo.recordFailureRound = (_reqId, round) => {
    failureRounds.push(round)
    return true
  }
  repo.verifications.beginPreparation = (input) => {
    preparations.push(recordOf(input))
  }
  repo.verifications.updatePreparation = (attemptId, patch) => {
    preparationUpdates.push([attemptId, recordOf(patch)])
  }
  repo.nextVerificationAttempt = () => {
    const current = attemptNumber
    attemptNumber += 1
    return {
      attemptNumber: current,
      previousAttemptId: current > 1 ? `verification-v1-${'c'.repeat(12)}-a${current - 1}` : '',
    }
  }
  const checks = new VerificationCheckRegistry({
    ctx: {},
    config,
    formalTest: runFormalTest,
    now: () => '2026-11-03T10:00:00.000Z',
  })
  checks.activate = () => ({ token: 'token-1', release: () => undefined })
  checks.snapshot = () => snapshot
  checks.executeControls = () =>
    asyncResult(() =>
      controlsMode === 'null'
        ? null
        : {
            results: [
              {
                label: 'check-1',
                patch: 'verification/controls/fault.patch',
                controlDir: join(root, 'control'),
                applied: true,
                changedFiles: [],
                exitCode: 1,
                timedOut: false,
                aborted: false,
                durationMs: 1,
                output: 'target rule broken',
                logPath: join(root, 'control.log'),
                logSha256: 'sha',
                issue: '',
              },
            ],
            issues: [],
          },
    )
  return new LegacyVerification({
    config,
    repo,
    now: () => '2026-11-03T10:00:00.000Z',
    charge: () => undefined,
    openAgent: () => {
      throw new Error('not used')
    },
    checks,
  })
}

function businessReview(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    verdict: 'pass',
    summary: '业务通过',
    findings: [],
    blocking: [],
    scenarios: [
      {
        scenario: '完成改动',
        status: 'pass',
        evidence: 'prepared ok',
        commands: ['check-1'],
      },
    ],
    acceptance: [
      {
        criterion: '改动可见',
        status: 'pass',
        evidence: 'prepared ok',
        commands: ['check-1'],
      },
    ],
    ...overrides,
  })
}

function preparation(checks: unknown[]): string {
  return JSON.stringify({
    scenarios: [{ scenario: '完成改动', checks }],
  })
}

function verify(planOverride?: VerificationPlan, requirementText = '实现改动') {
  const diffPath = join(root, 'candidate.diff')
  writeFileSync(diffPath, 'diff --git a/a.ts b/a.ts\n', 'utf8')
  const requirement: Requirement = {
    reqId: 'req-1',
    project: 'demo',
    status: 'specified',
    blockedReason: '',
    versions: [
      {
        version: 1,
        text: requirementText,
        createdAt: '2026-11-03T10:00:00.000Z',
        revisedBy: 'owner',
        source: 'test',
      },
    ],
    submittedBy: 'owner',
    source: 'test',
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
    createdAt: '2026-11-03T10:00:00.000Z',
  }
  return verification.verifyCandidate({
    reqId: 'req-1',
    requirement,
    analysis,
    plan: {
      taskPlanId: 'plan-1',
      requirementId: 'req-1',
      project: 'demo',
      planVersion: 1,
      requirementVersion: 1,
      tasks: [],
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    candidate: {
      reqId: 'req-1',
      planVersion: 1,
      candidateVersion: 1,
      candidateSha256: 'c'.repeat(64),
      requirementVersion: 1,
      baselineCommit: 'b'.repeat(40),
      snapshotCommit: 's'.repeat(40),
      diffPath,
      diffSha256: 'd'.repeat(64),
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    devWorkspace: join(root, 'dev'),
    signal: new AbortController().signal,
    verification: {
      session: {
        sessionId: 'session-verify',
        send: (turn: {
          prompt: string
          onActivity?: (events: readonly Record<string, unknown>[]) => void
        }) => {
          prompts.push(turn.prompt)
          turn.onActivity?.(activityEvents)
          const next = responses.shift()
          return Promise.resolve({
            status: next?.status ?? sendStatus,
            text: next?.text ?? '',
            sessionId: 'session-verify',
            reason: next?.reason ?? 'verification stopped',
            transcriptPath: join(root, 'transcript.jsonl'),
            durationMs: 1,
            toolCalls: [],
          })
        },
        close: () => Promise.resolve(),
      },
      sessionId: 'session-verify',
      plan: planOverride ?? designWithChecks,
      close: () => Promise.resolve(),
    },
  })
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-legacy-branches-'))
  activityEvents = []
  state.addCode = 0
  state.addStdout = ''
  state.addStderr = ''
  state.applyCode = 0
  state.applyStdout = ''
  state.applyStderr = ''
  state.prepareCode = 0
  state.tree = 'tree-1'
  state.heads = ['head-1', 'head-1']
  state.headCalls = 0
  state.statusOutput = ''
  state.packageJson = null
  state.controls = null
  recorded = []
  failureRounds = []
  businessReviews = []
  attemptNumber = 1
  preparations = []
  preparationUpdates = []
  prompts = []
  controlsMode = 'results'
  devPrecheckCommand = []
  responses = []
  snapshot = { runs: [runRecord()], integrityIssues: [], startedAt: '2026-11-03T10:00:00.000Z' }
  sendStatus = 'completed'
  verification = buildVerification()
})

afterEach(() => {
  repository?.close()
  repository = undefined
  rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('legacy verification workspace failures', () => {
  it('surfaces git stdout when worktree add has no stderr', async () => {
    state.addCode = 1
    state.addStdout = 'fatal: worktree locked'
    const outcome = await verify()
    expect(outcome).toMatchObject({ state: 'block', blocking: ['独立测试工作区创建失败'] })
    expect(outcome.detail).toContain('fatal: worktree locked')
  })

  it('surfaces git stdout when the candidate diff cannot be applied', async () => {
    state.applyCode = 1
    state.applyStdout = 'error: patch failed'
    const outcome = await verify()
    expect(outcome).toMatchObject({ state: 'block', blocking: ['候选 diff 无法应用'] })
    expect(outcome.detail).toContain('error: patch failed')
  })

  it('persists the attempt before workspace preparation and records the failed command output', async () => {
    verification = buildVerification(['prepare-workspace'])
    state.prepareCode = 3
    const outcome = await verify()
    expect(outcome.state).toBe('block')
    expect(preparations).toHaveLength(1)
    const begin = preparations[0] ?? {}
    expect(begin).toMatchObject({
      reqId: 'req-1',
      candidateSha256: 'c'.repeat(64),
      requirementVersion: 1,
      sessionId: 'session-verify',
    })
    const last = preparationUpdates.at(-1)
    expect(last?.[0]).toBe(begin['attemptId'])
    expect(last?.[1]).toMatchObject({ state: 'failed' })
    const recordedFailurePath = last?.[1]?.['firstFailurePath']
    const failurePath = typeof recordedFailurePath === 'string' ? recordedFailurePath : ''
    expect(failurePath).toContain('workspace-prepare.log')
    expect(readFileSync(failurePath, 'utf8')).toContain('测试工作区准备命令失败')
  })

  it('prepares the workspace and continues after the preparation command succeeds', async () => {
    verification = buildVerification(['prepare-workspace'])
    responses = [{ status: 'completed', text: '' }]
    const outcome = await verify()
    // 准备命令成功后继续执行验证；业务终审收到空材料时按畸形阻断，说明已走到终审。
    expect(outcome.state).toBe('block')
    expect(outcome.detail).toContain('业务验收材料畸形')
  })
})

describe('legacy verification execution preparation', () => {
  it('repairs the preparation plan after a validation failure instead of blocking', async () => {
    responses = [
      { status: 'completed', text: '{}' },
      { status: 'completed', text: preparation([check]) },
    ]
    const outcome = await verify(designWithoutChecks)
    expect(prompts.length).toBeGreaterThanOrEqual(2)
    expect(prompts[0]).not.toContain('未通过校验')
    expect(prompts[1]).toContain('未通过校验')
    expect(prompts[1]).toContain('expect_failure')
    expect(outcome.detail).not.toContain('测试执行准备未通过校验')
  })

  it('records the attempt when the preparation turn does not complete', async () => {
    responses = [{ status: 'aborted', text: '', reason: 'prep stopped' }]
    const outcome = await verify(designWithoutChecks)
    expect(outcome).toMatchObject({
      state: 'block',
      blocking: ['测试执行准备未完成：prep stopped'],
      failureKind: 'test_error',
    })
    expect(recorded).toHaveLength(1)
    expect(failureRounds).toHaveLength(1)
  })

  it('records the attempt when the preparation material is malformed', async () => {
    responses = [{ status: 'completed', text: 'not json' }]
    const outcome = await verify(designWithoutChecks)
    expect(outcome.state).toBe('block')
    expect(outcome.detail).toContain('测试执行准备材料畸形')
    expect(recorded).toHaveLength(1)
  })

  it('blocks when prepared checks fail the same plan validation', async () => {
    responses = [
      {
        status: 'completed',
        text: preparation([
          { label: 'regression-only', argv: ['node', '-e', '0'], category: 'regression' },
        ]),
      },
    ]
    const outcome = await verify(designWithoutChecks)
    expect(outcome.state).toBe('block')
    expect(outcome.detail).toContain('测试执行准备未通过校验')
    expect(outcome.detail).toContain('测试方案缺少本次验收（acceptance）检查')
  })
})

describe('legacy verification commands and controls', () => {
  it('retries missing commands and records the attempt when the retry does not complete', async () => {
    snapshot = { runs: [], integrityIssues: [], startedAt: '2026-11-03T10:00:00.000Z' }
    responses = [
      { status: 'completed', text: '' },
      { status: 'aborted', text: '', reason: 'retry stopped' },
    ]
    const outcome = await verify()
    expect(outcome).toMatchObject({
      state: 'block',
      blocking: ['测试命令补充执行未完成：retry stopped；本轮没有调用任何工具'],
      failureKind: 'test_error',
    })
    expect(recorded).toHaveLength(1)
  })

  it('reports what the test agent did with the check tool when commands stay unexecuted', async () => {
    snapshot = { runs: [], integrityIssues: [], startedAt: '2026-11-03T10:00:00.000Z' }
    activityEvents = [
      {
        type: 'tool/call',
        data: {
          name: 'forgeloop_run_verification_check',
          arguments: JSON.stringify({ req_id: 'req-1', label: 'check-1' }),
        },
      },
      { type: 'tool/call', data: { name: 'read', arguments: '{}' } },
    ]
    responses = [
      { status: 'completed', text: '' },
      { status: 'completed', text: '' },
    ]
    const outcome = await verify()
    expect(outcome.state).toBe('block')
    expect(outcome.detail).toContain('本轮调用 forgeloop_run_verification_check 1 次')
    expect(outcome.detail).toContain('尝试的 label：check-1')
    expect(outcome.detail).toContain('其中 1 个 label 未在方案中执行')
    expect(recorded).toHaveLength(1)
  })

  it('records the test agent conclusion when the plan commands stay unexecuted', async () => {
    snapshot = { runs: [], integrityIssues: [], startedAt: '2026-11-03T10:00:00.000Z' }
    responses = [
      {
        status: 'completed',
        text: '{"executed":[],"summary":"工具报错：当前会话没有绑定 DSH 工作区"}',
      },
      { status: 'completed', text: '' },
    ]
    const outcome = await verify()
    expect(outcome.state).toBe('block')
    expect(outcome.detail).toContain('测试 Agent 结论')
    expect(outcome.detail).toContain('当前会话没有绑定 DSH 工作区')
  })

  it('treats scenarios without checks as empty when part of the plan already has commands', async () => {
    responses = [{ status: 'completed', text: '' }]
    const outcome = await verify(designMixed)
    expect(outcome.state).toBe('block')
    expect(outcome.detail).toContain('测试场景没有可执行命令：补充场景')
    expect(recorded).toHaveLength(1)
  })

  it('blocks when the sensitivity controls material is malformed', async () => {
    state.controls = 'not json'
    responses = [{ status: 'completed', text: '' }]
    const outcome = await verify()
    expect(outcome.state).toBe('block')
    expect(outcome.detail).toContain('验证敏感性对照材料畸形')
    expect(recorded).toHaveLength(1)
  })

  it('blocks when the sensitivity control outcome was lost before the verdict', async () => {
    controlsMode = 'null'
    responses = [{ status: 'completed', text: '' }]
    const outcome = await verify()
    expect(outcome).toMatchObject({
      state: 'block',
      blocking: ['验证敏感性对照上下文在结论前丢失；无法核对用例有效性'],
      failureKind: 'undetermined',
    })
  })

  it('records an attempt with no command runs when the execution context was lost', async () => {
    snapshot = null
    sendStatus = 'aborted'
    const outcome = await verify()
    expect(outcome).toMatchObject({
      state: 'block',
      blocking: ['测试执行未取得结论：verification stopped'],
      failureKind: 'test_error',
    })
    expect(recorded).toHaveLength(1)
  })

  it('blocks a failing planned command as an independent verification defect', async () => {
    snapshot = {
      runs: [runRecord({ exitCode: 1, output: 'boom' })],
      integrityIssues: [],
      startedAt: '2026-11-03T10:00:00.000Z',
    }
    responses = [{ status: 'completed', text: '' }]
    const outcome = await verify()
    expect(outcome.state).toBe('block')
    expect(outcome.detail).toContain('独立测试阻断')
    expect(outcome.failureKind).toBeTruthy()
    expect(recorded).toHaveLength(1)
    expect(recorded[0]).toMatchObject({ verdict: 'block' })
  })
})

describe('legacy verification public interface facts', () => {
  it('blocks an already executable plan that omits the configured precheck before sending a turn', async () => {
    devPrecheckCommand = ['node', 'scripts/ts/dev-precheck.ts']
    verification = buildVerification()
    responses = [
      { status: 'completed', text: '' },
      { status: 'completed', text: businessReview() },
    ]
    const outcome = await verify(designWithChecks)
    expect(outcome.state).toBe('block')
    expect(outcome.detail).toContain('缺少工程静态门禁')
    expect(prompts).toEqual([])
    expect(recorded).toMatchObject([{ verdict: 'block' }])
    expect(businessReviews).toEqual([])
  })

  it('rejects a successful receipt with the precheck label but different arguments', async () => {
    devPrecheckCommand = check.argv
    verification = buildVerification()
    snapshot = {
      integrityIssues: [],
      startedAt: '2026-11-03T10:00:00Z',
      runs: [runRecord({ argv: ['node', '-e', 'void 0'] })],
    }
    responses = [
      { status: 'completed', text: '' },
      { status: 'completed', text: businessReview() },
    ]
    const outcome = await verify(designWithChecks)
    expect(outcome.state).toBe('block')
    expect(outcome.detail).toContain('命令与验证计划不一致：check-1')
    expect(recorded).toMatchObject([{ verdict: 'block' }])
    expect(businessReviews).toEqual([])
  })

  it('preserves positive static receipts for an existing plan', async () => {
    devPrecheckCommand = check.argv
    verification = buildVerification()
    state.controls = JSON.stringify({
      controls: [
        {
          label: 'check-1',
          patch: 'verification/controls/fault.patch',
          expected_failure_output: 'marker-missing',
        },
      ],
    })
    responses = [
      { status: 'completed', text: '' },
      { status: 'completed', text: businessReview() },
    ]
    const outcome = await verify(designWithChecks)
    expect(outcome.state, outcome.detail).toBe('pass')
    expect(businessReviews).toMatchObject([{ verdict: 'pass' }])
  })

  it('prepares commands from package scripts and a bin map, then passes business review', async () => {
    state.packageJson = JSON.stringify({
      name: 'demo',
      scripts: { test: 'vitest run', build: 'tsc -p .' },
      bin: { demo: 'bin/demo.js' },
    })
    state.controls = JSON.stringify({
      controls: [
        {
          label: 'check-1',
          patch: 'verification/controls/fault.patch',
          expected_failure_output: 'marker-missing',
        },
      ],
    })
    responses = [
      { status: 'completed', text: preparation([check]) },
      { status: 'completed', text: '' },
      { status: 'completed', text: businessReview() },
    ]
    const outcome = await verify(designWithoutChecks)
    expect(outcome.state).toBe('pass')
    expect(outcome.detail).toContain('通过独立测试与业务验收')
    const report = parseJsonRecord(
      readFileSync(requireValue(outcome.verification).reportPath, 'utf8'),
    )
    const scenario = recordOf(
      arrayFieldOf(recordFieldOf(report, 'verificationPlan'), 'scenarios')[0],
    )
    expect(stringFieldOf(recordOf(arrayFieldOf(scenario, 'checks')[0]), 'label')).toBe('check-1')
    expect(businessReviews).toHaveLength(1)
    expect(businessReviews[0]).toMatchObject({ verdict: 'pass' })
    const businessReport = parseJsonRecord(
      readFileSync(stringFieldOf(recordOf(businessReviews[0]), 'reportPath'), 'utf8'),
    )
    const references = arrayFieldOf(businessReport, 'evidenceReferences')
    expect(references).toHaveLength(1)
    expect(recordOf(references[0])).toMatchObject({
      commandId: 'check-1',
      exitCode: 0,
      logSha256: 'sha',
    })
    expect(stringFieldOf(recordOf(references[0]), 'candidateSha256')).toBe('c'.repeat(64))
    expect(stringFieldOf(recordOf(references[0]), 'attemptId')).not.toBe('')
  })

  it('requires the configured engineering static gate in the prepared verification plan', async () => {
    state.packageJson = JSON.stringify({ name: 'demo', scripts: { test: 'vitest run' } })
    state.controls = JSON.stringify({
      controls: [
        {
          label: 'check-1',
          patch: 'verification/controls/fault.patch',
          expected_failure_output: 'marker-missing',
        },
      ],
    })
    devPrecheckCommand = ['node', 'scripts/ts/dev-precheck.ts']
    verification = buildVerification()
    snapshot = {
      runs: [
        runRecord(),
        runRecord({ label: 'engineering-static', argv: ['node', 'scripts/ts/dev-precheck.ts'] }),
      ],
      integrityIssues: [],
      startedAt: '2026-11-03T10:00:00.000Z',
    }
    const gate = {
      label: 'engineering-static',
      argv: ['node', 'scripts/ts/dev-precheck.ts'],
      expectedOutput: '',
      expectFailure: false,
      category: 'regression',
    }
    responses = [
      { status: 'completed', text: preparation([check]) },
      { status: 'completed', text: preparation([check, gate]) },
      { status: 'completed', text: '' },
      { status: 'completed', text: businessReview() },
    ]
    const outcome = await verify(designWithoutChecks)
    expect(outcome.state, outcome.detail).toBe('pass')
    expect(prompts[0]).toContain('scripts/ts/dev-precheck.ts')
    expect(prompts[0]).toContain('重新执行原检查（相同 argv）')
    expect(prompts[0]).not.toContain('上一次已失败的命令必须改写')
    expect(prompts[0]).not.toContain('顶层须给 "failure_closures"')
    expect(prompts[1]).toContain('验证计划缺少工程静态门禁检查')
  })

  it('leaves field-value judgement to the business review instead of a token gate', async () => {
    state.packageJson = JSON.stringify({ name: 'demo', scripts: { test: 'vitest run' } })
    state.controls = JSON.stringify({
      controls: [
        {
          label: 'check-1',
          patch: 'verification/controls/fault.patch',
          expected_failure_output: 'marker-missing',
        },
      ],
    })
    responses = [
      { status: 'completed', text: preparation([check]) },
      { status: 'completed', text: '' },
      { status: 'completed', text: businessReview() },
    ]
    const outcome = await verify(
      designWithoutChecks,
      '返回 state（状态标识）与 evidence（相关证据）字段',
    )
    expect(outcome.state).toBe('pass')
    expect(businessReviews).toHaveLength(1)
  })

  it('accepts a string bin entry as a public interface fact', async () => {
    state.packageJson = JSON.stringify({ name: 'demo', bin: 'bin/demo.js' })
    controlsMode = 'null'
    responses = [
      { status: 'completed', text: preparation([check]) },
      { status: 'completed', text: '' },
    ]
    const outcome = await verify(designWithoutChecks)
    // 准备阶段已读取 package.json（字符串 bin + 缺省 scripts），随后因对照上下文丢失阻断。
    expect(outcome.state).toBe('block')
    expect(outcome.detail).toContain('验证敏感性对照上下文在结论前丢失')
  })

  it('records a business review block with its blocking reasons', async () => {
    state.packageJson = JSON.stringify({ name: 'demo', scripts: { test: 'vitest run' } })
    state.controls = JSON.stringify({
      controls: [
        {
          label: 'check-1',
          patch: 'verification/controls/fault.patch',
          expected_failure_output: 'marker-missing',
        },
      ],
    })
    responses = [
      { status: 'completed', text: preparation([check]) },
      { status: 'completed', text: '' },
      {
        status: 'completed',
        text: businessReview({
          verdict: 'block',
          blocking: ['业务不达标'],
          summary: '阻断',
        }),
      },
    ]
    const outcome = await verify(designWithoutChecks)
    expect(outcome.state).toBe('block')
    expect(outcome.detail).toContain('业务验收阻断：业务终审结论为 block：业务不达标')
    expect(failureRounds).toHaveLength(1)
    expect(businessReviews[0]).toMatchObject({ verdict: 'block' })
  })

  it('does not send a missing-evidence business review block to code repair', async () => {
    state.packageJson = JSON.stringify({ name: 'demo', scripts: { test: 'vitest run' } })
    state.controls = JSON.stringify({
      controls: [
        {
          label: 'check-1',
          patch: 'verification/controls/fault.patch',
          expected_failure_output: 'marker-missing',
        },
      ],
    })
    responses = [
      { status: 'completed', text: preparation([check]) },
      { status: 'completed', text: '' },
      {
        status: 'completed',
        text: businessReview({
          verdict: 'block',
          blocking: ['缺少可核对的业务字段'],
          summary: '阻断',
          attribution: {
            kind: 'missing_evidence',
            requires_code_change: true,
            reason: '命令输出缺少字段实际取值',
          },
        }),
      },
    ]
    const outcome = await verify(designWithoutChecks)
    expect(outcome.state).toBe('block')
    expect(outcome.failureKind).toBe('missing_evidence')
    expect(outcome.repairRecommended).toBe(false)
  })

  it('routes an implementation-defect business review block to code repair', async () => {
    state.packageJson = JSON.stringify({ name: 'demo', scripts: { test: 'vitest run' } })
    state.controls = JSON.stringify({
      controls: [
        {
          label: 'check-1',
          patch: 'verification/controls/fault.patch',
          expected_failure_output: 'marker-missing',
        },
      ],
    })
    responses = [
      { status: 'completed', text: preparation([check]) },
      { status: 'completed', text: '' },
      {
        status: 'completed',
        text: businessReview({
          verdict: 'block',
          blocking: ['业务不达标'],
          summary: '阻断',
          attribution: {
            kind: 'implementation_defect',
            requires_code_change: true,
            reason: '候选实现与已批准验收标准矛盾',
          },
        }),
      },
    ]
    const outcome = await verify(designWithoutChecks)
    expect(outcome.state).toBe('block')
    expect(outcome.failureKind).toBe('implementation_defect')
    expect(outcome.repairRecommended).toBe(true)
  })
})

describe('legacy attempt recovery and canonical evidence', () => {
  it('keeps original timing only where available and does not count reused checks as new runs', async () => {
    snapshot = {
      runs: [
        runRecord({ durationMs: 8 }),
        runRecord({ label: 'second', reusedFrom: 'check-1', durationMs: 0, originalDurationMs: 8 }),
        runRecord({ label: 'third', reusedFrom: 'check-1', durationMs: 0 }),
      ],
      startedAt: '2026-11-03T10:00:00Z',
      integrityIssues: [],
    }
    responses = [{ status: 'aborted', text: '', reason: 'stopped' }]
    const outcome = await verify()
    expect(outcome.state).toBe('block')
    const data = parseJsonRecord(requireValue(outcome.verification).reportJson)
    expect(data['commandExecution']).toEqual({
      records: 3,
      executed: 1,
      reused: 2,
      executedDurationMs: 8,
      reusedOriginalDurationMs: 8,
    })
    expect(arrayFieldOf(data, 'commands')[1]).toMatchObject({
      label: 'second',
      reusedFrom: 'check-1',
      originalDurationMs: 8,
    })
    expect(arrayFieldOf(data, 'commands')[2]).not.toHaveProperty('originalDurationMs')
    expect(businessReviews).toEqual([])
  })

  it('bounds the visible agent conclusion when no planned command was executed', async () => {
    snapshot = { runs: [], startedAt: '2026-11-03T10:00:00Z', integrityIssues: [] }
    responses = [
      { status: 'completed', text: '长'.repeat(240) + '末尾未核验声明' },
      { status: 'completed', text: '' },
    ]
    const result = await verify()
    expect(result.state).toBe('block')
    expect(result.detail).toContain(
      '本轮没有调用任何工具；测试 Agent 结论：' + '长'.repeat(240) + '…',
    )
    expect(result.detail).not.toContain('末尾未核验声明')
  })

  it.each(['retry', 'controls'])(
    'does not invent runs if the validation context disappears before a %s failure',
    async (stage) => {
      snapshot = null
      state.controls = stage === 'controls' ? 'bad json' : null
      responses = [
        { status: 'completed', text: '' },
        { status: stage === 'retry' ? 'aborted' : 'completed', text: '', reason: 'disconnected' },
      ]
      const result = await verify()
      expect(result.state).toBe('block')
      expect(result.detail).toContain(
        stage === 'retry' ? '补充执行未完成：disconnected' : '验证敏感性对照材料畸形',
      )
      const evidence = parseJsonRecord(requireValue(result.verification).reportJson)
      expect(evidence['commands']).toEqual([])
      expect(evidence['commandExecution']).toMatchObject({ records: 0, executed: 0, reused: 0 })
    },
  )

  it('keeps only executable package metadata when discovering public interfaces', async () => {
    state.packageJson = JSON.stringify({
      name: 'demo',
      scripts: { check: 'node verify.js', bad: false },
      bin: { app: 'cli.js', missing: 42 },
    })
    responses = [{ status: 'aborted', text: '', reason: 'stopped' }]
    const result = await verify(designWithoutChecks)
    expect(result.state).toBe('block')
    expect(prompts[0]).toContain('script check: node verify.js')
    expect(prompts[0]).toContain('bin app: cli.js')
    expect(prompts[0]).not.toContain('script bad:')
    expect(prompts[0]).not.toContain('bin missing:')
  })

  it('does not duplicate a candidate mutation reported by both the command and the final Git check', async () => {
    const issue = '测试命令修改了固定候选：src/target.ts'
    state.statusOutput = ' M src/target.ts\0'
    snapshot = { runs: [runRecord()], startedAt: '2026-11-03T10:00:00Z', integrityIssues: [issue] }
    const result = await verify()
    expect(result.state).toBe('block')
    expect(result.blocking.filter((reason) => reason === issue)).toEqual([issue])
    expect(businessReviews).toHaveLength(0)
  })

  it('reports only removals when a later attempt drops a named check without a reason', async () => {
    const first: VerificationPlan = {
      scenarios: designWithChecks.scenarios.map((row) => ({
        ...row,
        checks: [check, { ...check, label: 'extra' }],
      })),
    }
    await verify(first)
    const result = await verify(designWithChecks)
    expect(result.state).toBe('block')
    expect(result.detail).toContain('移除检查：extra；变更检查：无')
    expect(result.detail).toContain('未提供 change_reason')
    expect(result.verification).toBeNull()
  })
})
