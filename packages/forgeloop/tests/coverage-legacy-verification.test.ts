import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { LegacyVerification } from '../src/runtime/legacy-verification.js'
import { resolveConfig } from '../src/config.js'
import type { ForgeLoopConfig } from '../src/config.js'
import type { VerificationPlan } from '../src/domain/verification.js'
import type { VerificationCheckRecord } from '../src/runtime/verification-checks.js'
import { VerificationCheckRegistry } from '../src/runtime/verification-checks.js'
import { runFormalTest } from '../src/runtime/formal-test.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import type { Requirement, RequirementAnalysis } from '../src/domain/requirement.js'
import type { VerificationRecord } from '../src/records/rows.js'
import type { AgentRunResult, AgentSession } from '../src/runtime/agent-runner.js'
import {
  arrayFieldOf,
  asyncResult,
  numberFieldOf,
  parseJsonRecord,
  recordOf,
  recordFieldOf,
  requireValue,
  stringFieldOf,
} from './support/runtime.js'

const state = vi.hoisted(() => ({
  addCode: 0,
  addStderr: '',
  applyCode: 0,
  applyStderr: '',
  prepareCode: 0,
  tree: 'tree-1',
  heads: ['head-1', 'head-1'],
  headCalls: 0,
  statusOutput: '',
}))

vi.mock('../src/runtime/workspace.js', () => ({
  runCommand: (executable: string, args: readonly string[]) => {
    if (executable === 'git' && args[0] === 'worktree' && args[1] === 'add') {
      return { code: state.addCode, stdout: '', stderr: state.addStderr }
    }
    if (executable === 'git' && args[0] === 'apply') {
      return { code: state.applyCode, stdout: '', stderr: state.applyStderr }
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
}))

let root = ''
let config: ForgeLoopConfig
let verification: LegacyVerification
let registry: VerificationCheckRegistry
let verificationRepo: Repository
let recorded: VerificationRecord[]
let preparationSessions: string[]
let failureRounds: unknown[]
let snapshot: {
  rejections?: string[]
  runs: readonly VerificationCheckRecord[]
  integrityIssues: string[]
  startedAt: string
} | null
let sendStatus: 'completed' | 'aborted' | 'timeout' | 'error'
let attemptNumber = 1
let responses: Array<{ status: 'completed' | 'aborted' | 'timeout' | 'error'; text: string }> = []

const plan: VerificationPlan = {
  scenarios: [
    {
      scenario: '完成改动',
      acceptanceCriterion: '改动可见',
      method: '检查文件',
      required: true,
      checks: [
        {
          label: 'check-1',
          argv: ['node', '-e', 'process.exit(0)'],
          expectedOutput: '',
          expectFailure: false,
        },
      ],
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
    output: 'ok',
    logPath: join(root, 'check-1.log'),
    logSha256: 'sha',
    ...overrides,
  }
}

function buildVerification(prepareCommand: readonly string[] = []): LegacyVerification {
  config = resolveConfig({
    project: 'demo',
    projectPath: root,
    recordsRoot: join(root, '.forgeloop'),
    agent: { timeoutSeconds: 10 },
    formalTestTimeoutSeconds: 10,
    worktreePrepareCommand: [...prepareCommand],
  })
  const repo = Object.assign(new Repository(Database.open(':memory:')), {
    recordVerification: (value: VerificationRecord): void => {
      recorded.push(value)
    },
    verificationAttempts: () =>
      recorded.map((value, index) => ({
        ...value,
        attemptId: `ver-attempt-${index + 1}`,
        attemptNumber: index + 1,
        previousAttemptId: '',
        failureKind: value.failureKind ?? '',
        blocking: value.blocking ?? [],
        reason: '',
      })),
    verificationAttemptsForCandidate: () =>
      recorded.map((value, index) => ({
        ...value,
        attemptId: `ver-attempt-${index + 1}`,
        attemptNumber: index + 1,
        previousAttemptId: '',
        failureKind: value.failureKind ?? '',
        blocking: value.blocking ?? [],
        reason: '',
      })),
    recordFailureRound: (value: unknown) => failureRounds.push(value),
    verifications: {
      beginPreparation: (entry: { sessionId: string }) => {
        preparationSessions.push(entry.sessionId)
      },
      updatePreparation: () => undefined,
    },
    nextVerificationAttempt: () => {
      const current = attemptNumber
      attemptNumber += 1
      return {
        attemptNumber: current,
        previousAttemptId: current > 1 ? `verification-v1-${'c'.repeat(12)}-a${current - 1}` : '',
      }
    },
  })
  const checks = Object.assign(
    new VerificationCheckRegistry({
      ctx: {},
      config,
      formalTest: runFormalTest,
      now: () => '2026-11-03T10:00:00.000Z',
    }),
    {
      activate: () => ({ token: 'token-1', release: () => undefined }),
      snapshot: () => snapshot,
      executePlan: () => Promise.resolve(),
      materialsDigest: () => '',
      executeControls: () =>
        asyncResult(() => ({
          results: [
            {
              label: 'check-1',
              patch: 'verification/controls/fault.patch',
              controlDir: join(root, 'control'),
              applied: true,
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
        })),
    },
  )
  registry = checks
  verificationRepo = repo
  return new LegacyVerification({
    config,
    repo,
    now: () => '2026-11-03T10:00:00.000Z',
    charge: () => undefined,
    openAgent: () => {
      throw new Error('verifier unavailable')
    },
    checks,
  })
}

function requirementRecord(): Requirement {
  return {
    reqId: 'req-1',
    project: 'demo',
    status: 'specified',
    blockedReason: '',
    versions: [
      {
        version: 1,
        text: '实现改动',
        createdAt: '2026-11-03T10:00:00.000Z',
        revisedBy: 'owner',
        source: 'test',
      },
    ],
    submittedBy: 'owner',
    source: 'test',
  }
}

function analysisRecord(): RequirementAnalysis {
  return {
    analysisVersion: 1,
    requirementVersion: 1,
    goal: '完成改动',
    scenarios: ['完成改动'],
    acceptanceCriteria: ['改动可见'],
    businessRules: [],
    exceptions: [],
    clarifications: [],
    createdAt: '2026-11-03T10:00:00.000Z',
  }
}

function completed(text: string): AgentRunResult {
  return {
    status: 'completed',
    text,
    sessionId: 'session-verify',
    reason: '',
    transcriptPath: join(root, 'transcript.jsonl'),
    durationMs: 1,
    toolCalls: [],
  }
}

function verify(planOverride?: VerificationPlan, agentSend?: AgentSession['send']) {
  const diffPath = join(root, 'candidate.diff')
  writeFileSync(diffPath, 'diff --git a/a.ts b/a.ts\n', 'utf8')
  return verification.verifyCandidate({
    reqId: 'req-1',
    requirement: requirementRecord(),
    analysis: analysisRecord(),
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
        send:
          agentSend ??
          (() => {
            const next = responses.shift()
            return Promise.resolve({
              status: next?.status ?? sendStatus,
              text: next?.text ?? '',
              sessionId: 'session-verify',
              reason: 'verification stopped',
              transcriptPath: join(root, 'transcript.jsonl'),
              durationMs: 1,
              toolCalls: [],
            })
          }),
        close: () => Promise.resolve(),
      },
      sessionId: 'session-verify',
      plan: planOverride ?? plan,
      close: () => Promise.resolve(),
    },
  })
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-legacy-verify-'))
  state.addCode = 0
  state.addStderr = ''
  state.applyCode = 0
  state.applyStderr = ''
  state.prepareCode = 0
  state.tree = 'tree-1'
  state.heads = ['head-1', 'head-1']
  state.headCalls = 0
  state.statusOutput = ''
  recorded = []
  preparationSessions = []
  failureRounds = []
  attemptNumber = 1
  responses = []
  snapshot = { runs: [runRecord()], integrityIssues: [], startedAt: '2026-11-03T10:00:00.000Z' }
  sendStatus = 'completed'
  verification = buildVerification()
})

afterEach(() => {
  rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('legacy verification failure paths', () => {
  it('blocks when the independent worktree cannot be created', async () => {
    state.addCode = 1
    state.addStderr = 'fatal: cannot add worktree'
    const outcome = await verify()
    expect(outcome).toMatchObject({
      state: 'block',
      blocking: ['独立测试工作区创建失败'],
      verification: null,
    })
    expect(outcome.detail).toContain('cannot add worktree')
  })

  it('blocks when the candidate diff cannot be applied', async () => {
    state.applyCode = 1
    state.applyStderr = 'patch does not apply'
    const outcome = await verify()
    expect(outcome).toMatchObject({
      state: 'block',
      blocking: ['候选 diff 无法应用'],
      verification: null,
    })
    expect(outcome.detail).toContain('patch does not apply')
  })

  it('blocks when the verification workspace preparation command fails', async () => {
    state.prepareCode = 2
    verification = buildVerification(['prepare-workspace'])
    const outcome = await verify()
    expect(outcome).toMatchObject({
      state: 'block',
      blocking: ['测试工作区准备命令失败（退出码 2）'],
      verification: null,
    })
  })

  it('records the attempt when the verification turn does not complete', async () => {
    sendStatus = 'aborted'
    const outcome = await verify()
    expect(outcome).toMatchObject({
      state: 'block',
      blocking: ['测试执行未取得结论：verification stopped'],
      failureKind: 'test_error',
    })
    expect(outcome.verification).not.toBeNull()
    expect(recorded).toHaveLength(1)
    expect(recorded[0]).toMatchObject({
      attemptNumber: 1,
      failureKind: 'test_error',
      verdict: 'block',
    })
    expect(failureRounds).toHaveLength(1)
    const report = parseJsonRecord(
      readFileSync(requireValue(outcome.verification).reportPath, 'utf8'),
      '验证报告',
    )
    expect(numberFieldOf(report, 'attemptNumber')).toBe(1)
    expect(stringFieldOf(report, 'attemptId')).toContain('a1')
    expect(existsSync(requireValue(outcome.verification).reportPath)).toBe(true)
  })

  it('records the attempt when the verification snapshot was lost', async () => {
    snapshot = null
    const outcome = await verify()
    expect(outcome).toMatchObject({
      state: 'block',
      blocking: ['测试执行上下文在结论前丢失；无法核对命令结果'],
      failureKind: 'undetermined',
    })
    expect(recorded).toHaveLength(1)
    expect(failureRounds).toHaveLength(1)
  })

  it('reports refusals without asking the model to retry missing commands', async () => {
    snapshot = {
      runs: [],
      integrityIssues: [],
      rejections: ['命令不在方案中'],
      startedAt: '2026-11-03T10:00:00.000Z',
    }
    const prompts: string[] = []
    const result = await verify(plan, (turn) => {
      prompts.push(turn.prompt)
      return Promise.resolve(completed(''))
    })
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toContain('验证尝试：verification-v1-cccccccccccc-a1')
    expect(prompts[0]).not.toContain('forgeloop_run_verification_check')
    expect(result.detail).toContain('工具拒绝：命令不在方案中')
    expect(result.verification?.failureKind).toBe('test_error')
    expect(result.state).toBe('block')
  })

  it('blocks when the runtime lacks evidence for a planned command', async () => {
    snapshot = { runs: [], integrityIssues: [], startedAt: '2026-11-03T10:00:00.000Z' }
    const outcome = await verify()
    expect(outcome.state).toBe('block')
    expect(outcome.detail).toContain('验证计划缺少命令执行记录')
    expect(recorded).toHaveLength(1)
    expect(outcome.verification?.failureKind).toBe('test_error')
  })

  it('blocks when a verification command was aborted', async () => {
    snapshot = {
      runs: [runRecord({ aborted: true, exitCode: null })],
      integrityIssues: [],
      startedAt: '2026-11-03T10:00:00.000Z',
    }
    const outcome = await verify()
    expect(outcome).toMatchObject({
      state: 'block',
      blocking: ['独立测试命令被停止'],
      failureKind: 'test_error',
    })
    expect(recorded).toHaveLength(1)
    const report = parseJsonRecord(
      readFileSync(requireValue(outcome.verification).reportPath, 'utf8'),
      '验证报告',
    )
    const command = recordOf(requireValue(arrayFieldOf(report, 'commands')[0]))
    expect(command).toMatchObject({ label: 'check-1', aborted: true })
    expect(stringFieldOf(command, 'logPath')).toContain('check-1.log')
  })

  it('projects reusedFrom and separated durations into the verification report', async () => {
    snapshot = {
      runs: [
        runRecord({ label: 'check-1', durationMs: 120 }),
        runRecord({
          label: 'check-2',
          durationMs: 0,
          originalDurationMs: 120,
          reusedFrom: 'check-1',
        }),
      ],
      integrityIssues: ['验证期间候选提交发生变化'],
      startedAt: '2026-11-03T10:00:00.000Z',
    }
    const outcome = await verify()
    expect(outcome.state).toBe('block')
    const report = parseJsonRecord(
      readFileSync(requireValue(outcome.verification).reportPath, 'utf8'),
      '验证报告',
    )
    const commands = arrayFieldOf(report, 'commands')
    expect(recordOf(commands[1])).toMatchObject({
      label: 'check-2',
      reusedFrom: 'check-1',
      originalDurationMs: 120,
      durationMs: 0,
    })
    expect(recordOf(report['commandExecution'])).toMatchObject({
      records: 2,
      executed: 1,
      reused: 1,
      executedDurationMs: 120,
      reusedOriginalDurationMs: 120,
    })
  })

  it('blocks a same-candidate plan change without a change reason and allows one with it', async () => {
    snapshot = {
      runs: [runRecord({ aborted: true, exitCode: null })],
      integrityIssues: [],
      startedAt: '2026-11-03T10:00:00.000Z',
    }
    const first = await verify()
    expect(first.state).toBe('block')

    const baseScenario = plan.scenarios[0]
    if (baseScenario === undefined) throw new Error('missing scenario fixture')
    const changed: VerificationPlan = {
      scenarios: [
        {
          ...baseScenario,
          checks: [
            {
              label: 'check-1-v2',
              argv: ['node', '-e', 'process.exit(0)'],
              expectedOutput: '',
              expectFailure: false,
            },
          ],
        },
      ],
    }
    snapshot = {
      runs: [runRecord({ label: 'check-1-v2' })],
      integrityIssues: [],
      startedAt: '2026-11-03T10:00:00.000Z',
    }
    const second = await verify(changed)
    expect(second.state).toBe('block')
    expect(second.blocking.join('；')).toContain('change_reason')

    const withReason: VerificationPlan = {
      ...changed,
      changeReason: '上一轮命令被中止，重写等价检查',
    }
    const third = await verify(withReason)
    expect(third.blocking.join('；')).not.toContain('change_reason')
  })

  it('prepares execution commands after the candidate is fixed', async () => {
    snapshot = {
      runs: [runRecord({ label: 'prepared-check', output: 'prepared ok' })],
      integrityIssues: [],
      startedAt: '2026-11-03T10:00:00.000Z',
    }
    responses = [
      {
        status: 'completed',
        text: JSON.stringify({
          scenarios: [
            {
              scenario: '完成改动',
              checks: [{ label: 'prepared-check', argv: ['node', '-e', 'process.exit(0)'] }],
            },
          ],
        }),
      },
      { status: 'completed', text: '{"executed":["prepared-check"],"summary":"ok"}' },
      { status: 'completed', text: 'not json' },
    ]
    const design: VerificationPlan = {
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
    const outcome = await verify(design)
    expect(outcome.state).toBe('block')
    expect(responses).toHaveLength(1)
    const report = parseJsonRecord(
      readFileSync(requireValue(outcome.verification).reportPath, 'utf8'),
      '验证报告',
    )
    const verificationPlanRecord = recordFieldOf(report, 'verificationPlan')
    const scenario = recordOf(requireValue(arrayFieldOf(verificationPlanRecord, 'scenarios')[0]))
    const check = recordOf(requireValue(arrayFieldOf(scenario, 'checks')[0]))
    expect(stringFieldOf(check, 'label')).toBe('prepared-check')
    expect(recorded).toHaveLength(1)
  })

  it('keeps both attempts and their logs when the same candidate is re-verified', async () => {
    snapshot = {
      runs: [runRecord({ aborted: true, exitCode: null })],
      integrityIssues: [],
      startedAt: '2026-11-03T10:00:00.000Z',
    }
    const first = await verify()
    expect(first.verification?.attemptNumber).toBe(1)
    const firstPath = requireValue(first.verification).reportPath
    expect(existsSync(firstPath)).toBe(true)

    snapshot = { runs: [runRecord()], integrityIssues: [], startedAt: '2026-11-03T10:00:00.000Z' }
    const second = await verify()
    expect(second.verification?.attemptNumber).toBe(2)
    const secondPath = requireValue(second.verification).reportPath
    expect(secondPath).not.toBe(firstPath)
    expect(existsSync(secondPath)).toBe(true)
    expect(recorded).toHaveLength(2)
    expect(recorded.map((item) => item.attemptNumber)).toEqual([1, 2])
    const firstReport = parseJsonRecord(readFileSync(firstPath, 'utf8'), '第一次验证报告')
    const secondReport = parseJsonRecord(readFileSync(secondPath, 'utf8'), '第二次验证报告')
    expect(numberFieldOf(firstReport, 'attemptNumber')).toBe(1)
    expect(numberFieldOf(secondReport, 'attemptNumber')).toBe(2)
    expect(stringFieldOf(secondReport, 'previousAttemptId')).toContain('a1')
    const firstCommand = recordOf(requireValue(arrayFieldOf(firstReport, 'commands')[0]))
    expect(stringFieldOf(firstCommand, 'logPath')).toContain('check-1.log')
  })

  it('records a block when the candidate commit changed during verification', async () => {
    state.heads = ['head-1', 'head-2']
    const outcome = await verify()
    expect(outcome.state).toBe('block')
    expect(outcome.blocking.join('；')).toContain('验证期间候选提交发生变化')
    expect(recorded).toHaveLength(1)
    expect(failureRounds).toHaveLength(0)
    // 完整性问题不是实现缺陷，不计入正式失败轮次。
  })

  it('records a block when the verification command changed the candidate workspace', async () => {
    state.statusOutput = ' M extra.ts\0'
    const outcome = await verify()
    expect(outcome.state).toBe('block')
    expect(outcome.blocking.join('；')).toContain('测试命令修改了固定候选：extra.ts')
  })
})

function omitArchivedDetails() {
  const lookup = verificationRepo.verificationAttemptsForCandidate.bind(verificationRepo)
  return vi
    .spyOn(verificationRepo, 'verificationAttemptsForCandidate')
    .mockImplementation((...args) =>
      lookup(...args).map((item) => {
        const old = { ...item }
        Reflect.deleteProperty(old, 'blocking')
        Reflect.deleteProperty(old, 'reportJson')
        return old
      }),
    )
}

const repairDesign: VerificationPlan = {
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

function preparation(kind: 'broken' | 'fixed', closures = true): string {
  const checks =
    kind === 'fixed'
      ? [
          {
            label: 'check-ok',
            argv: ['node', '-e', 'console.log("check ok")'],
            expected_output: 'check ok',
            category: 'acceptance',
            expect_failure: false,
          },
        ]
      : [
          {
            label: 'check-broken',
            argv: ['node', '-e', 'process.exit(4)'],
            expected_output: '',
            category: 'acceptance',
            expect_failure: false,
          },
        ]
  return JSON.stringify({
    scenarios: [
      {
        scenario: '完成改动',
        checks: [
          ...checks,
          {
            label: 'check-guard',
            argv: [
              'node',
              '-e',
              "if(!process.argv[1]){console.error('missing input');process.exitCode=1}",
            ],
            expected_output: 'missing input',
            category: 'regression',
            expect_failure: true,
          },
        ],
      },
    ],
    ...(kind === 'fixed'
      ? {
          change_reason: '上一轮脚本在 ESM 下 require 报错，等价重写检查脚本',
          ...(closures
            ? {
                failure_closures: [
                  {
                    argv: ['node', '-e', 'process.exit(4)'],
                    reason: '上一轮脚本自身 ESM 报错，等价重写为 check-ok',
                    replacement_label: 'check-ok',
                  },
                ],
              }
            : {}),
        }
      : {}),
  })
}

const repairedBusinessReview = JSON.stringify({
  verdict: 'pass',
  summary: '改动可见',
  findings: [],
  blocking: [],
  scenarios: [
    {
      scenario: '完成改动',
      status: 'pass',
      evidence: 'check ok',
      commands: ['check-ok', 'check-guard'],
    },
  ],
  acceptance: [
    {
      criterion: '改动可见',
      status: 'pass',
      evidence: 'check ok',
      commands: ['check-ok', 'check-guard'],
    },
  ],
  business_rules: [],
  exceptions: [],
  points: [],
})

describe('legacy verification script repair', () => {
  const executionSummary = JSON.stringify({ executed: 'done', summary: 'done' })

  const scripts = {
    runs: [
      runRecord({
        label: 'check-broken',
        category: 'acceptance',
        exitCode: 4,
        output: 'ReferenceError: require is not defined in ES module scope',
      }),
      runRecord({
        label: 'check-ok',
        category: 'acceptance',
        exitCode: 0,
        output: 'check ok',
      }),
      runRecord({
        label: 'check-guard',
        category: 'regression',
        expectFailure: true,
        exitCode: 1,
        output: 'missing input',
      }),
    ],
    integrityIssues: [],
    startedAt: '2026-11-03T10:00:00.000Z',
  }

  it('rejects a live business review that cites only the positive result', async () => {
    snapshot = { ...scripts, runs: scripts.runs.filter((r) => r.label !== 'check-broken') }
    const prompts: string[] = []
    const outcome = await verify(repairDesign, (turn) => {
      if (turn.prompt.includes('只做执行准备'))
        return Promise.resolve(completed(preparation('fixed', false)))
      prompts.push(turn.prompt)
      return Promise.resolve(completed(repairedBusinessReview.replaceAll(',"check-guard"', '')))
    })
    expect(prompts[0]).toContain('### check-ok\n正向检查')
    expect(prompts[0]).toContain('### check-guard\n错误对照（预期失败）')
    expect(prompts[0]).toContain('同时引用正向检查和错误对照')
    expect(outcome.state).toBe('block')
    expect(outcome.detail).toContain('错误对照')
  })

  it('serves omitted output only during the matching read-only business review', async () => {
    const output = 'A'.repeat(4200) + 'hidden-fact' + 'B'.repeat(4200) + 'check ok'
    snapshot = {
      ...scripts,
      runs: scripts.runs.map((r) => (r.label === 'check-ok' ? { ...r, output } : r)),
    }
    const read = () =>
      registry.readEvidence(
        'req-1',
        { label: 'check-ok', offset: 4200, limit: 11 },
        { sessionId: 'session-verify' },
      )
    let observed = ''
    const send: AgentSession['send'] = (turn) => {
      if (turn.prompt.includes('只做执行准备'))
        return Promise.resolve(completed(preparation('fixed', false)))
      if (turn.prompt.includes('只准备测试材料'))
        return Promise.resolve(completed(executionSummary))
      observed = read().text
      return Promise.resolve(completed(repairedBusinessReview))
    }
    expect(read().ok).toBe(false)
    await verify(repairDesign, send)
    expect(observed).toContain('hidden-fact')
    expect(read().ok).toBe(false)
  })

  it('handles missing archived report fields without losing the prior failed attempt', async () => {
    snapshot = scripts
    const prompts: string[] = []
    const send: AgentSession['send'] = (turn) => {
      prompts.push(turn.prompt)
      return Promise.resolve(
        completed(turn.prompt.includes('只做执行准备') ? preparation('broken') : executionSummary),
      )
    }
    expect((await verify(repairDesign, send)).state).toBe('block')
    const history = omitArchivedDetails()
    prompts.length = 0
    try {
      expect((await verify(repairDesign, send)).state).toBe('block')
      expect(prompts[0]).toContain('只做执行准备')
      expect(prompts[0]).not.toContain('上一次命令输出')
      expect(recorded.map((item) => item.attemptNumber)).toEqual([1, 2])
    } finally {
      history.mockRestore()
    }
  })

  it('feeds the failed command output back so the test agent repairs its scripts', async () => {
    snapshot = scripts
    const send: AgentSession['send'] = (turn) => {
      if (turn.prompt.includes('只做执行准备')) {
        const repaired = turn.prompt.includes('require is not defined in ES module scope')
        return Promise.resolve(completed(preparation(repaired ? 'fixed' : 'broken')))
      }
      if (turn.prompt.includes('只准备测试材料'))
        return Promise.resolve(completed(executionSummary))
      return Promise.resolve(completed(repairedBusinessReview))
    }
    const first = await verify(repairDesign, send)
    expect(first.state).toBe('block')
    expect(first.failureKind).toBe('test_error')
    expect(first.blocking.join('；')).toContain('测试命令失败：check-broken（退出码 4）')

    const second = await verify(repairDesign, send)
    expect(recorded).toHaveLength(2)
    expect(recorded[0]?.verdict).toBe('block')
    expect(recorded[1]?.verdict).toBe('pass')
    expect(second.state).toBe('pass')
  })

  it('blocks a pass when a previous failed check is dropped without a declared closure', async () => {
    snapshot = {
      ...scripts,
      runs: scripts.runs.map((run) =>
        run.label === 'check-ok'
          ? { ...run, argv: ['node', '-e', 'console.log("check ok")'] }
          : run,
      ),
    }
    const send: AgentSession['send'] = (turn) => {
      if (turn.prompt.includes('只做执行准备')) {
        const repaired = turn.prompt.includes('require is not defined in ES module scope')
        return Promise.resolve(completed(preparation(repaired ? 'fixed' : 'broken', false)))
      }
      if (turn.prompt.includes('只准备测试材料'))
        return Promise.resolve(completed(executionSummary))
      return Promise.resolve(completed(repairedBusinessReview))
    }
    const first = await verify(repairDesign, send)
    expect(first.state).toBe('block')
    const second = await verify(repairDesign, send)
    expect(second.state).toBe('block')
    expect(second.blocking.join('；')).toContain('历史失败项未闭环')
  })

  it('stays blocked when the repaired preparation still cannot pass', async () => {
    snapshot = scripts
    const send: AgentSession['send'] = (turn) => {
      if (turn.prompt.includes('只做执行准备')) {
        return Promise.resolve(completed(preparation('broken')))
      }
      if (turn.prompt.includes('只准备测试材料'))
        return Promise.resolve(completed(executionSummary))
      return Promise.resolve(completed(repairedBusinessReview))
    }
    const first = await verify(repairDesign, send)
    expect(first.state).toBe('block')
    const second = await verify(repairDesign, send)
    expect(second.state).toBe('block')
    expect(recorded[1]?.verdict).toBe('block')
    expect(recorded[1]?.failureKind).toBe('test_error')
  })

  it.each([
    '{',
    'null',
    '[]',
    JSON.stringify({ scenarios: [{}, null, { evidence: '  ' }, { evidence: 'valid stderr' }] }),
  ])(
    'preserves the prior block when the archived report has incomplete evidence (%s)',
    async (reportJson) => {
      snapshot = scripts
      const send: AgentSession['send'] = (turn) =>
        Promise.resolve(
          completed(
            turn.prompt.includes('只做执行准备') ? preparation('broken') : executionSummary,
          ),
        )
      expect((await verify(repairDesign, send)).state).toBe('block')
      const first = requireValue(recorded[0])
      recorded[0] = { ...first, reportJson }
      const prompts: string[] = []
      const outcome = await verify(repairDesign, (turn) => {
        prompts.push(turn.prompt)
        return send(turn)
      })
      expect(outcome.state).toBe('block')
      expect(prompts[0]).toContain('测试命令失败：check-broken')
      expect(prompts[0]).not.toContain('上一次命令输出：undefined')
      if (reportJson.includes('valid stderr'))
        expect(prompts[0]).toContain('上一次命令输出：valid stderr')
      else expect(prompts[0]).not.toContain('上一次命令输出：')
    },
  )
  it.each([
    ['malformed', 'timeout', '业务验收补充未取得结论'],
    ['unsupported', 'timeout', '业务验收补充未取得结论'],
    ['unsupported', 'malformed', '业务验收材料畸形'],
  ])(
    'keeps a %s business review blocked if the correction is %s',
    async (initial, repair, reason) => {
      snapshot = scripts
      const prompts: string[] = []
      const outcome = await verify(repairDesign, (turn) => {
        if (turn.prompt.includes('只做执行准备'))
          return Promise.resolve(completed(preparation('fixed', false)))
        if (turn.prompt.includes('只准备测试材料'))
          return Promise.resolve(completed(executionSummary))
        prompts.push(turn.prompt)
        if (prompts.length === 1)
          return Promise.resolve(
            completed(
              initial === 'malformed'
                ? '{'
                : repairedBusinessReview.replaceAll('check-ok', 'absent-check'),
            ),
          )
        if (repair === 'timeout')
          return Promise.resolve({ ...completed(''), status: 'timeout', reason: 'host timeout' })
        return Promise.resolve(completed('{'))
      })
      expect(prompts).toHaveLength(2)
      expect(prompts[1]).toContain(
        initial === 'malformed' ? '上一次输出不是可解析的 JSON' : '上一次终审未通过校验',
      )
      expect(outcome.state).toBe('block')
      expect(outcome.detail).toContain(reason)
      const result = requireValue(outcome.verification)
      expect(result.verdict).toBe('pass')
      const path = join(dirname(result.reportPath), 'business-review-error.json')
      expect(parseJsonRecord(readFileSync(path, 'utf8'), '业务验收错误')).toMatchObject({
        kind: 'business-review-error',
        candidateSha256: result.candidateSha256,
        verificationSha256: result.reportSha256,
        attemptId: result.attemptId,
        detail: outcome.detail,
      })
      expect(failureRounds).toHaveLength(1)
    },
  )
})

describe('legacy verification attempt boundaries', () => {
  it('blocks without recording a candidate result if the independent verifier cannot open', async () => {
    const result = await verification.openVerification({
      reqId: 'req-1',
      requirement: requirementRecord(),
      analysis: analysisRecord(),
      signal: new AbortController().signal,
      plan: {
        taskPlanId: 'plan-1',
        requirementId: 'req-1',
        project: 'demo',
        planVersion: 1,
        requirementVersion: 1,
        tasks: [],
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    })
    expect(result).toMatchObject({
      ok: false,
      result: {
        state: 'block',
        verification: null,
        detail: '测试方案未取得可用结果：verifier unavailable',
      },
    })
    expect(recorded).toHaveLength(0)
  })

  it.each(['missing', 'malformed'])(
    'blocks a same-candidate retry when an executed plan is %s',
    async (kind) => {
      sendStatus = 'aborted'
      const first = requireValue((await verify()).verification)
      const dir = dirname(first.reportPath)
      writeFileSync(join(dir, 'verification-execution.jsonl'), '{}\n')
      const file = join(dir, 'verification-plan.json')
      if (kind === 'missing') rmSync(file)
      else writeFileSync(file, '{')
      const retried = await verify()
      expect(retried).toMatchObject({
        state: 'block',
        failureKind: 'test_error',
        verification: null,
      })
      expect(retried.detail).toContain(
        kind === 'missing' ? '上一轮验证计划缺失' : '上一轮验证计划无法解析',
      )
      expect(recorded).toHaveLength(1)
    },
  )

  it('requires the previous plan when commands ran without a model execution transcript', async () => {
    const first = requireValue((await verify()).verification)
    const dir = dirname(first.reportPath)
    expect(existsSync(join(dir, 'verification-execution.jsonl'))).toBe(false)
    rmSync(join(dir, 'verification-plan.json'))
    const result = await verify()
    expect(result.detail).toContain('上一轮验证计划缺失')
    expect(recorded).toHaveLength(1)
  })

  it.each(['{', '{}'])(
    'fails closed if previous execution evidence is unreadable (%s)',
    async (invalid) => {
      const first = requireValue((await verify()).verification)
      const dir = dirname(first.reportPath)
      rmSync(join(dir, 'verification-plan.json'))
      writeFileSync(first.reportPath, invalid)
      expect((await verify()).detail).toContain('上一轮验证计划缺失')
      expect(recorded).toHaveLength(1)
    },
  )

  it('allows a preparation retry when the prior report has no command results', async () => {
    snapshot = { runs: [], integrityIssues: [], startedAt: '2026-11-03T10:00:00.000Z' }
    const first = requireValue((await verify()).verification)
    rmSync(join(dirname(first.reportPath), 'verification-plan.json'))
    writeFileSync(join(dirname(first.reportPath), 'verification-prep-material.jsonl'), '{}\n')
    const next = await verify()
    expect(next.verification?.attemptNumber).toBe(2)
    expect(next.detail).toContain('验证计划缺少命令执行记录')
  })

  it('keeps cancellation as the cause when later labels were not started', async () => {
    snapshot = {
      runs: [runRecord({ aborted: true, exitCode: null })],
      integrityIssues: [],
      startedAt: '2026-11-03T10:00:00.000Z',
    }
    const scenario = requireValue(plan.scenarios[0])
    const check = requireValue(scenario.checks?.[0])
    const result = await verify({
      scenarios: [{ ...scenario, checks: [check, { ...check, label: 'not-started' }] }],
    })
    expect(result.blocking).toEqual(['独立测试命令被停止'])
  })

  it('allows another attempt after a preparation failed before executing a plan', async () => {
    state.addCode = 1
    expect((await verify()).state).toBe('block')
    state.addCode = 0
    sendStatus = 'aborted'
    const retried = await verify()
    expect(retried.verification?.attemptNumber).toBe(2)
    expect(retried.detail).toContain('verification stopped')
  })

  it('blocks a justified plan change if it removes required scenarios, business points and acceptance criteria', async () => {
    const base = requireValue(plan.scenarios[0])
    const previous: VerificationPlan = {
      scenarios: [{ ...base, scenario: '保留原始记录', pointIds: ['P1'], acceptanceIds: ['AC1'] }],
    }
    sendStatus = 'aborted'
    expect((await verify(previous)).verification?.attemptNumber).toBe(1)
    const retried = await verify({ ...plan, changeReason: '移除冗余检查' })
    expect(retried).toMatchObject({ state: 'block', failureKind: 'test_error', verification: null })
    expect(retried.detail).toContain('必需场景：保留原始记录')
    expect(retried.detail).toContain('业务点：P1')
    expect(retried.detail).toContain('验收项：AC1')
    expect(recorded).toHaveLength(1)
  })
})

it('requires a change reason when the same label now runs a different assertion', async () => {
  sendStatus = 'aborted'
  expect((await verify()).state).toBe('block')
  const scenario = requireValue(plan.scenarios[0])
  const check = requireValue(scenario.checks?.[0])
  const changed = { ...scenario, checks: [{ ...check, argv: ['node', '-e', 'process.exit(1)'] }] }
  const outcome = await verify({ scenarios: [changed] })
  expect(outcome.state).toBe('block')
  expect(outcome.detail).toContain('移除检查：无')
  expect(outcome.detail).toContain('变更检查：check-1')
  expect(outcome.detail).toContain('change_reason')
  expect(recorded).toHaveLength(1)
})

it('binds preparation to the verification session and reports a repeated HEAD change once', async () => {
  const issue = '验证期间候选提交发生变化'
  state.heads = ['head-1', 'head-2']
  snapshot = {
    runs: [runRecord()],
    integrityIssues: [issue],
    startedAt: '2026-11-03T10:00:00.000Z',
  }
  const outcome = await verify()
  expect(preparationSessions).toEqual(['session-verify'])
  expect(outcome.state).toBe('block')
  expect(outcome.blocking.filter((text) => text.includes(issue))).toEqual([issue])
  expect(failureRounds).toEqual([])
})

it('deduplicates an integrity issue already recorded in the verification snapshot', async () => {
  const issue = '测试命令修改了固定候选：extra.ts'
  state.statusOutput = ' M extra.ts\0'
  snapshot = {
    runs: [runRecord()],
    integrityIssues: [issue],
    startedAt: '2026-11-03T10:00:00.000Z',
  }
  const outcome = await verify()
  expect(outcome.state).toBe('block')
  expect(outcome.blocking.filter((text) => text.includes(issue))).toEqual([issue])
  expect(recorded).toHaveLength(1)
})

describe('environment attribution and recovery', () => {
  it('keeps a missing external command out of code repair and preserves earlier failure rounds', async () => {
    failureRounds.push({
      roundId: 'earlier-round',
      stage: 'verification',
      summary: 'earlier failure',
      occurredAt: '2026-11-03T09:00:00.000Z',
    })
    snapshot = {
      runs: [
        runRecord({
          exitCode: 127,
          output: [
            ' Failed Tests 1 ',
            ' FAIL  tests/fuzzy.test.ts > workspace runtime boundaries > applies a fuzzy patch',
            'Error: spawn patch ENOENT',
          ].join('\n'),
        }),
      ],
      integrityIssues: [],
      startedAt: '2026-11-03T10:00:00.000Z',
    }
    const outcome = await verify()
    expect(outcome).toMatchObject({
      state: 'block',
      failureKind: 'environment_error',
      repairRecommended: false,
    })
    expect(outcome.detail).toContain('恢复')
    expect(recorded).toHaveLength(1)
    expect(recorded[0]?.failureKind).toBe('environment_error')
    expect(failureRounds).toHaveLength(1)
    expect(failureRounds[0]).toMatchObject({ roundId: 'earlier-round' })
  })

  it('still routes a real business assertion to code repair and counts it as a failure round', async () => {
    snapshot = {
      runs: [
        runRecord({
          exitCode: 1,
          output: [
            ' Failed Tests 1 ',
            ' FAIL  tests/coordinator-stall.test.ts > stall closeout > identifies stalled requests',
            'AssertionError: expected 1 to be 2',
          ].join('\n'),
        }),
      ],
      integrityIssues: [],
      startedAt: '2026-11-03T10:00:00.000Z',
    }
    const outcome = await verify()
    expect(outcome).toMatchObject({
      state: 'block',
      failureKind: 'implementation_defect',
      repairRecommended: true,
    })
    expect(recorded[0]?.failureKind).toBe('implementation_defect')
    expect(failureRounds).toHaveLength(1)
  })

  it('lets the same candidate pass when the environment recovers', async () => {
    snapshot = {
      runs: [runRecord({ exitCode: 127, output: 'sh: 1: patch: not found' })],
      integrityIssues: [],
      startedAt: '2026-11-03T10:00:00.000Z',
    }
    const first = await verify()
    expect(first).toMatchObject({
      state: 'block',
      failureKind: 'environment_error',
      repairRecommended: false,
    })
    expect(failureRounds).toEqual([])

    snapshot = {
      runs: [runRecord()],
      integrityIssues: [],
      startedAt: '2026-11-03T10:00:00.000Z',
    }
    const second = await verify()
    expect(second.verification?.attemptNumber).toBe(2)
    expect(second.verification?.failureKind).toBe('')
    expect(recorded.map((item) => item.verdict)).toEqual(['block', 'pass'])
  })
})
