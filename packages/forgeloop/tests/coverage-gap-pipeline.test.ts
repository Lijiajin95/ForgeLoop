import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { PassThrough } from 'node:stream'
import { resolveConfig, verificationAttemptDir, type ForgeLoopConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import {
  runFormalTest,
  type TestRunRequest,
  type TestRunResult,
} from '../src/runtime/formal-test.js'
import type { AgentRunResult, AgentSession, AgentTurnRequest } from '../src/runtime/agent-runner.js'
import type { Requirement, RequirementAnalysis } from '../src/domain/requirement.js'
import type { PlannedTask, TaskPlan } from '../src/domain/task-plan.js'
import type { SessionLinkRecord } from '../src/records/session-lineage-store.js'
import { candidateIdentityOf, sha256OfText } from '../src/domain/delivery.js'
import {
  MAX_AUTO_ANALYSIS_RETRIES,
  type AnalysisAttempt,
  type AnalysisFailureKind,
} from '../src/domain/analysis.js'
import type { AdmissionBasis } from '../src/domain/admission.js'
import { structuredPlanOf, structuredSpecOf, withPromptRequirementSource } from './spec-fixture.js'
import {
  recoverInterruptedSubagents,
  type SubagentRecoveryDeps,
} from '../src/runtime/subagent-recovery.js'
import {
  ExecutionDev,
  turnTimeoutSeconds,
  type ExecutionDevDeps,
} from '../src/runtime/execution-dev.js'
import { ExecutionPlan, type ExecutionPlanDeps } from '../src/runtime/execution-plan.js'
import { applyDiffFile } from '../src/runtime/diff-apply.js'
import {
  VerificationPipeline,
  type VerificationPipelineDeps,
} from '../src/runtime/verification-pipeline.js'
import type { PlanReview } from '../src/domain/verification.js'
import { EXECUTING } from '../src/domain/status.js'
import type { OperationResult } from '../src/runtime/operation-result.js'
import { asyncResult, errorOf } from './support/runtime.js'
import type { ReviewCheck } from '../src/domain/review.js'

const NOW = '2026-12-03T10:00:00.000Z'
const EARLIER = '2026-12-03T09:00:00.000Z'

let root = ''
let repo: Repository

function baseConfig(overrides: Record<string, unknown> = {}): ForgeLoopConfig {
  return resolveConfig(
    {
      project: 'demo',
      projectPath: root,
      recordsRoot: join(root, '.forgeloop'),
      owner: 'owner',
      pollSeconds: 1,
      agent: { provider: 'fake', model: 'fake-model', timeoutSeconds: 30 },
      ...overrides,
    },
    root,
  )
}

function admissionBasis(trusted = true): AdmissionBasis {
  return {
    policyVersion: 'test',
    source: 'test',
    submittedBy: 'owner',
    owner: 'owner',
    project: 'demo',
    projectPath: root,
    requirementVersion: 1,
    analysisVersion: 1,
    trustedSource: trusted,
    allowAnySource: false,
    requireOwner: false,
    codeCommitAllowed: trusted,
  }
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function initRepoAt(dir: string, files: Record<string, string>): void {
  mkdirSync(dir, { recursive: true })
  git(dir, ['init', '-q'])
  git(dir, ['config', 'user.email', 'test@example.com'])
  git(dir, ['config', 'user.name', 'Test'])
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), content, 'utf8')
  }
  git(dir, ['add', ...Object.keys(files)])
  git(dir, ['commit', '-qm', 'base'])
}

function taskOf(taskId: string, overrides: Partial<PlannedTask> = {}): PlannedTask {
  return {
    taskId,
    goal: `写 ${taskId}`,
    files: [`docs/${taskId}.md`],
    acceptance: `${taskId} 存在`,
    testCommand: ['node', '-e', 'process.exit(0)'],
    dependsOn: [],
    limits: { limitSeconds: -1, maxFailureRounds: 2 },
    authorizationSource: 'plan-approval:owner',
    ...overrides,
  }
}

function planOf(reqId: string, tasks: readonly PlannedTask[] = [taskOf('a')]): TaskPlan {
  return {
    taskPlanId: `plan-${reqId}-v1`,
    requirementId: reqId,
    project: 'demo',
    planVersion: 1,
    requirementVersion: 1,
    tasks,
    createdAt: NOW,
  }
}

function testResult(
  request: TestRunRequest,
  overrides: Partial<TestRunResult> = {},
): TestRunResult {
  const output = overrides.output ?? 'ok'
  mkdirSync(dirname(request.logPath), { recursive: true })
  writeFileSync(request.logPath, output, 'utf8')
  return {
    exitCode: 0,
    timedOut: false,
    aborted: false,
    logPath: request.logPath,
    logSha256: sha256OfText(output),
    durationMs: 1,
    output,
    ...overrides,
  }
}

const CONTROL_CHECK = [
  "const { existsSync } = require('node:fs')",
  "if (existsSync('docs/policy-broken.md')) {",
  "  console.log('target rule broken: unexpected policy override')",
  '  process.exit(1)',
  '}',
  "console.log('target rule holds')",
].join('; ')

/**
 * 受控对照：真实应用 verification/controls/fault.patch，再用真实子进程跑目标规则检查。
 * 先确认未打补丁时规则成立，再确认补丁使同一规则失败，失败原文可核对。
 */
async function controlFormalTest(request: TestRunRequest): Promise<TestRunResult> {
  const target = join(request.cwd, 'docs', 'policy-broken.md')
  const runCheck = (logPath: string): Promise<TestRunResult> =>
    runFormalTest({
      cwd: request.cwd,
      argv: [process.execPath, '-e', CONTROL_CHECK],
      timeoutMs: request.timeoutMs,
      logPath,
      ...(request.ctx ? { ctx: request.ctx } : {}),
      ...(request.config ? { config: request.config } : {}),
      ...(request.signal ? { signal: request.signal } : {}),
    })
  if (!existsSync(target)) {
    const baseline = await runCheck(join(dirname(request.logPath), 'control-baseline.log'))
    if (baseline.exitCode !== 0) {
      throw new Error(`对照基线本身失败，无法证明补丁是唯一原因：${baseline.output.trim()}`)
    }
    try {
      execFileSync(
        'git',
        [
          'apply',
          '--whitespace=nowarn',
          join(request.cwd, 'verification', 'controls', 'fault.patch'),
        ],
        { cwd: request.cwd, encoding: 'utf8' },
      )
    } catch (error) {
      throw new Error(`对照补丁未应用：${errorOf(error).message}`, { cause: error })
    }
    if (!existsSync(target)) throw new Error('对照补丁没有生成目标文件')
  }
  return runCheck(request.logPath)
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-cov-pipeline-'))
  repo = new Repository(Database.open(join(root, 'records.sqlite')))
})

afterEach(() => {
  repo.close()
  rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

interface FakeHandle {
  stdout: PassThrough
  stderr: PassThrough
  done: Promise<{ exitCode: number | null }>
  terminate(): void
}

function fakeSubprocess(options: { terminateExit?: number | null } = {}): {
  ctx: Record<string, unknown>
  handle: FakeHandle
  finish(exitCode: number): void
  terminated(): boolean
} {
  let resolveDone: (value: { exitCode: number | null }) => void = () => undefined
  let terminated = false
  const handle: FakeHandle = {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    done: new Promise((resolve) => {
      resolveDone = resolve
    }),
    terminate() {
      terminated = true
      resolveDone({ exitCode: options.terminateExit ?? null })
    },
  }
  return {
    ctx: {
      get: (name: string) => (name === 'subprocess' ? { spawn: () => handle } : undefined),
    },
    handle,
    finish(exitCode: number) {
      resolveDone({ exitCode })
    },
    terminated: () => terminated,
  }
}

describe('formal test runner evidence and stream handling', () => {
  it('captures stderr as part of the command output', async () => {
    const result = await runFormalTest({
      cwd: root,
      argv: ['node', '-e', 'console.error("stderr-line")'],
      timeoutMs: 5000,
      logPath: join(root, 'logs', 'stderr.log'),
    })
    expect(result.exitCode).toBe(0)
    expect(result.output).toContain('stderr-line')
    expect(readFileSync(result.logPath, 'utf8')).toContain('stderr-line')
  })

  it('writes start and end debug events when debug logging is configured', async () => {
    const debugConfig = baseConfig({ logging: { level: 'debug' } })
    const result = await runFormalTest({
      config: debugConfig,
      cwd: root,
      argv: ['node', '-e', 'console.log("debug-run")'],
      timeoutMs: 5000,
      logPath: join(root, 'logs', 'debug.log'),
    })
    expect(result.exitCode).toBe(0)
    expect(readFileSync(result.logPath, 'utf8')).toContain('exit_code: 0')
  })

  it('stops capturing output once the capture budget is exhausted', async () => {
    const fake = fakeSubprocess()
    const run = runFormalTest({
      ctx: fake.ctx,
      cwd: root,
      argv: ['node', '-e', 'process.exit(0)'],
      timeoutMs: 5000,
      logPath: join(root, 'logs', 'huge.log'),
    })
    // 16 MiB 上限之外的部分不再进入证据，避免日志把内存撑爆。
    fake.handle.stdout.write(Buffer.alloc(16 * 1024 * 1024 - 2, 'a'))
    fake.handle.stdout.write('tail')
    fake.handle.stdout.write('ignored')
    fake.finish(0)
    const result = await run
    expect(result.exitCode).toBe(0)
    expect(result.output.endsWith('ta')).toBe(true)
    expect(result.output).not.toContain('ignored')
    expect(result.output.length).toBe(16 * 1024 * 1024)
  })
})

function linkOf(overrides: Partial<SessionLinkRecord> = {}): SessionLinkRecord {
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
    createdAt: NOW,
    settledAt: '',
    ...overrides,
  }
}

function analysisOf(requirementVersion = 1): RequirementAnalysis {
  return {
    analysisVersion: 1,
    requirementVersion,
    goal: '实现筛选',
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
    model: 'fake',
    promptVersion: 'analysis-v12',
    transcriptPath: '',
    toolCalls: [],
    failureKind,
    createdAt: NOW,
  }
}

interface RecoveryFixture {
  deps: SubagentRecoveryDeps
  settled: Array<{ childSessionId: string; state: string; detail: string }>
  statuses: Array<{ reqId: string; status: string; reason: string }>
  executed: () => number
  published: () => number
}

function recoveryFixture(options: {
  reqId: string
  links?: SessionLinkRecord[]
  analysis?: { requirementVersion: number } | null
  executeSequence?: Array<{ state: 'done' | 'failed'; detail: string }>
  attempts?: Array<{ failureKind: AnalysisFailureKind }>
  publisher?: 'reject-first' | 'reject-second' | 'none'
}): RecoveryFixture {
  const settled: RecoveryFixture['settled'] = []
  const statuses: RecoveryFixture['statuses'] = []
  const state = { executed: 0, published: 0 }
  const requirement: Requirement = {
    reqId: options.reqId,
    project: 'demo',
    status: 'draft',
    blockedReason: '',
    versions: [{ version: 1, text: '需求', createdAt: NOW, revisedBy: 'owner', source: 'test' }],
    submittedBy: 'owner',
    source: 'test',
  }
  repo.lineage.pendingLinks = () =>
    (options.links ?? []).map((link) => ({ ...link, reqId: options.reqId }))
  repo.lineage.settleSessionLink = (input) => {
    settled.push({
      childSessionId: input.childSessionId,
      state: input.state,
      detail: input.detail ?? '',
    })
  }
  repo.getRequirement = () => requirement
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
    config: baseConfig(),
    repo,
    now: () => NOW,
    charge: () => undefined,
    runner: {
      run: () => {
        throw new Error('恢复夹具不调用 Agent')
      },
    },
    existingPackages: () => [],
    admitRequirement: () => {
      throw new Error('恢复夹具不执行准入')
    },
    reviewPlan: () => {
      throw new Error('恢复夹具不执行评审')
    },
  })
  executionPlan.executeAnalysis = () =>
    asyncResult(() => {
      state.executed += 1
      const sequence = options.executeSequence
      if (sequence) {
        return (
          sequence[Math.min(state.executed - 1, sequence.length - 1)] ?? {
            state: 'done',
            detail: '',
          }
        )
      }
      return { state: 'done', detail: '' }
    })
  executionPlan.recoverInterruptedReview = () => asyncResult(() => true)
  const publisher =
    options.publisher === 'none'
      ? undefined
      : () =>
          asyncResult(() => {
            state.published += 1
            if (options.publisher === 'reject-first' && state.published === 1) {
              throw new Error('publish failed')
            }
            if (options.publisher === 'reject-second' && state.published === 2) {
              throw new Error('retried publish failed')
            }
          })
  return {
    deps: {
      repo,
      config: baseConfig(),
      executionPlan,
      publisher,
      now: () => NOW,
    },
    settled,
    statuses,
    executed: () => state.executed,
    published: () => state.published,
  }
}

describe('subagent recovery edge paths', () => {
  it('treats a link without a recorded requirement version as version zero', async () => {
    const fixture = recoveryFixture({
      reqId: 'req-ver-zero',
      links: [linkOf({ reqId: 'req-ver-zero', requirementVersion: 0 })],
      analysis: { requirementVersion: 0 },
    })
    expect(await recoverInterruptedSubagents(fixture.deps)).toEqual(['req-ver-zero:done'])
    expect(fixture.settled).toHaveLength(0)
    expect(fixture.executed()).toBe(1)
  })

  it('recovers an analysis without a publisher configured', async () => {
    const fixture = recoveryFixture({
      reqId: 'req-no-publisher',
      links: [linkOf()],
      publisher: 'none',
    })
    expect(await recoverInterruptedSubagents(fixture.deps)).toEqual(['req-no-publisher:done'])
    expect(fixture.published()).toBe(0)
  })

  it('keeps the retried analysis result when the first publish fails', async () => {
    const fixture = recoveryFixture({
      reqId: 'req-publish-first',
      links: [linkOf()],
      attempts: [{ failureKind: 'transient' }],
      executeSequence: [
        { state: 'failed', detail: '网络超时，稍后重试' },
        { state: 'done', detail: '' },
      ],
      publisher: 'reject-first',
    })
    expect(await recoverInterruptedSubagents(fixture.deps)).toEqual(['req-publish-first:done'])
    expect(fixture.executed()).toBe(2)
    expect(fixture.published()).toBe(2)
  })

  it('keeps the retried analysis result when the retried publish fails', async () => {
    const fixture = recoveryFixture({
      reqId: 'req-publish-second',
      links: [linkOf()],
      attempts: [{ failureKind: 'transient' }],
      executeSequence: [
        { state: 'failed', detail: '网络超时，稍后重试' },
        { state: 'done', detail: '' },
      ],
      publisher: 'reject-second',
    })
    expect(await recoverInterruptedSubagents(fixture.deps)).toEqual(['req-publish-second:done'])
    expect(fixture.executed()).toBe(2)
    expect(fixture.published()).toBe(2)
  })

  it('retries a transient failure once even without a publisher', async () => {
    const fixture = recoveryFixture({
      reqId: 'req-retry-no-publisher',
      links: [linkOf()],
      attempts: [{ failureKind: 'transient' }],
      executeSequence: [
        { state: 'failed', detail: '网络超时，稍后重试' },
        { state: 'done', detail: '' },
      ],
      publisher: 'none',
    })
    expect(await recoverInterruptedSubagents(fixture.deps)).toEqual(['req-retry-no-publisher:done'])
    expect(fixture.executed()).toBe(2)
    expect(fixture.published()).toBe(0)
  })
})

interface DevFixture {
  project: string
  workspace: string
  config: ForgeLoopConfig
  dev: ExecutionDev
  task: PlannedTask
  plan: TaskPlan
  requirement: Requirement
}

function devFixture(
  options: {
    task?: Partial<PlannedTask>
    agent?: Record<string, unknown>
    formalTest?: ExecutionDevDeps['formalTest']
    sleep?: (ms: number) => Promise<void>
    workspaceFiles?: Record<string, string>
    configTransform?: (value: ForgeLoopConfig) => ForgeLoopConfig
  } = {},
): DevFixture {
  const project = join(root, 'dev-project')
  initRepoAt(project, { 'README.md': 'project\n' })
  const workspace = join(root, 'dev-workspace')
  initRepoAt(workspace, options.workspaceFiles ?? { 'README.md': 'workspace\n' })
  const resolved = baseConfig({
    projectPath: project,
    recordsRoot: join(root, 'dev-records'),
    activeRoots: ['docs'],
    maxTaskAttempts: -1,
    formalTestTimeoutSeconds: -1,
    agent: {
      provider: 'fake',
      model: 'fake-model',
      timeoutSeconds: -1,
      maxTurnSeconds: -1,
      ...options.agent,
    },
  })
  const devConfig = options.configTransform ? options.configTransform(resolved) : resolved
  const task = taskOf('t1', options.task)
  const plan = planOf('req-dev-1', [task])
  const requirement: Requirement = {
    reqId: 'req-dev-1',
    project: 'demo',
    status: 'developing',
    blockedReason: '',
    versions: [
      { version: 1, text: '实现筛选', createdAt: NOW, revisedBy: 'owner', source: 'test' },
    ],
    submittedBy: 'owner',
    source: 'test',
  }
  const dev = new ExecutionDev({
    config: devConfig,
    repo,
    now: () => NOW,
    recordRun: (reqId, value, item, outcome) => {
      repo.recordTaskRun({
        requirementId: reqId,
        planVersion: value.planVersion,
        taskId: item.taskId,
        state: outcome.state,
        reason: outcome.reason,
        executedSeconds: 0,
        updatedAt: NOW,
      })
    },
    previousTaskFailure: () => '',
    formalTest: options.formalTest ?? ((request) => asyncResult(() => testResult(request))),
    existingPackages: () => [],
    ctx: {},
    authorizedPlan: (value) => value,
    applyDiffFile: () => Promise.resolve({ ok: true, detail: '' }),
    ...(options.sleep ? { sleep: options.sleep } : {}),
  })
  repo.submit({
    reqId: requirement.reqId,
    project: 'demo',
    text: '实现筛选',
    submittedBy: 'owner',
    source: 'test',
    now: NOW,
  })
  return { project, workspace, config: devConfig, dev, task, plan, requirement }
}

function devSession(
  handler: (turn: AgentTurnRequest, index: number) => AgentRunResult,
): AgentSession & { calls: AgentTurnRequest[] } {
  const calls: AgentTurnRequest[] = []
  return {
    sessionId: 'session-dev',
    calls,
    send(turn) {
      return asyncResult(() => {
        calls.push(turn)
        return handler(turn, calls.length - 1)
      })
    },
    close() {
      return asyncResult(() => {})
    },
  }
}

function devResult(
  turn: AgentTurnRequest,
  overrides: Partial<AgentRunResult> = {},
): AgentRunResult {
  return {
    status: 'completed',
    text: 'done',
    sessionId: 'session-dev',
    reason: '',
    transcriptPath: turn.transcriptPath,
    durationMs: 1,
    toolCalls: [],
    ...overrides,
  }
}

function develop(
  fixture: DevFixture,
  session: AgentSession,
  signal: AbortSignal = new AbortController().signal,
): Promise<{ state: 'delivered' | 'blocked'; reason: string; selfVerification?: unknown }> {
  return fixture.dev.developTaskInSession({
    reqId: fixture.requirement.reqId,
    requirement: fixture.requirement,
    plan: fixture.plan,
    task: fixture.task,
    workspace: fixture.workspace,
    session,
    authorizationSource: 'test-grant',
    inputKind: 'requirement',
    signal,
  })
}

describe('execution dev timeout arithmetic', () => {
  it('combines the planned task limit with the configured turn cap', () => {
    expect(turnTimeoutSeconds(0, 300)).toBe(300)
    expect(turnTimeoutSeconds(-1, -1)).toBe(-1)
    expect(turnTimeoutSeconds(120, 300)).toBe(120)
    expect(turnTimeoutSeconds(600, 300)).toBe(300)
    expect(turnTimeoutSeconds(600, -1)).toBe(600)
  })
})

describe('execution dev planning turns', () => {
  it('feeds an out-of-scope task package back and accepts the corrected plan', async () => {
    const fixture = devFixture()
    const analysis = analysisOf()
    const session = devSession((turn, index) =>
      index === 0
        ? devResult(turn, {
            text: JSON.stringify({
              tasks: [
                {
                  task_id: 'a',
                  goal: '改脚本',
                  files: ['scripts/old.py'],
                  acceptance: '脚本存在',
                  test_command: ['node', '-e', '0'],
                  depends_on: [],
                },
              ],
            }),
          })
        : devResult(turn, {
            text: structuredPlanOf({
              tasks: [
                {
                  task_id: 'a',
                  goal: '写文档',
                  files: ['docs/a.md'],
                  acceptance: '文档存在',
                  test_command: ['node', '-e', '0'],
                  depends_on: [],
                },
              ],
            }),
          }),
    )
    const outcome = await fixture.dev.planInDevSession({
      reqId: fixture.requirement.reqId,
      requirement: fixture.requirement,
      analysis,
      session,
      authorizationSource: 'test-grant',
      signal: new AbortController().signal,
    })
    expect(outcome.ok).toBe(true)
    expect(session.calls[1]?.prompt).toContain('任务包越过授权边界')
    expect(repo.latestTaskPlan(fixture.requirement.reqId)?.planVersion).toBe(1)
  })

  it('keeps a turn failure reason and stops when the next turn is interrupted', async () => {
    const fixture = devFixture()
    const analysis = analysisOf()
    const session = devSession((turn, index) =>
      index === 0
        ? devResult(turn, { status: 'error', reason: '' })
        : devResult(turn, { status: 'aborted', reason: '宿主停止' }),
    )
    const outcome = await fixture.dev.planInDevSession({
      reqId: fixture.requirement.reqId,
      requirement: fixture.requirement,
      analysis,
      session,
      authorizationSource: 'test-grant',
      signal: new AbortController().signal,
    })
    expect(outcome).toEqual({ ok: false, code: 'interrupted', reason: '宿主停止' })
    expect(session.calls[1]?.prompt).toContain('研发 Agent 未正常完成')
  })
})

describe('execution dev task turns', () => {
  it('reports a stop without a checkpoint when the workspace is clean', async () => {
    const fixture = devFixture()
    const controller = new AbortController()
    controller.abort()
    const session = devSession(() => {
      throw new Error('a stopped turn must not start a session')
    })
    const outcome = await develop(fixture, session, controller.signal)
    expect(outcome.state).toBe('blocked')
    expect(outcome.reason).toContain('现场保留，可继续执行')
    expect(outcome.reason).not.toContain('未交付改动已保存到')
    expect(session.calls).toHaveLength(0)
  })

  it('saves a checkpoint when a stop request arrives with local changes', async () => {
    const fixture = devFixture()
    writeFileSync(join(fixture.workspace, 'docs-local.md'), 'work in progress\n', 'utf8')
    const controller = new AbortController()
    controller.abort()
    const outcome = await develop(
      fixture,
      devSession((turn) => devResult(turn)),
      controller.signal,
    )
    expect(outcome.state).toBe('blocked')
    expect(outcome.reason).toContain('未交付改动已保存到')
    expect(outcome.reason).toContain('checkpoint-a1.diff')
  })

  it('retries a transient session failure with the default backoff', async () => {
    const fixture = devFixture()
    const session = devSession((turn, index) =>
      index === 0
        ? devResult(turn, { status: 'error', reason: 'network timeout' })
        : devResult(turn, { status: 'aborted', reason: '宿主停止' }),
    )
    const outcome = await develop(fixture, session)
    expect(outcome.state).toBe('blocked')
    expect(outcome.reason).toContain('被停止')
    expect(session.calls).toHaveLength(2)
  })

  it('stops retrying transient failures after two retries', async () => {
    const fixture = devFixture({ sleep: () => asyncResult(() => undefined) })
    const session = devSession((turn) => devResult(turn, { status: 'error', reason: 'timeout' }))
    const outcome = await develop(fixture, session)
    expect(outcome.state).toBe('blocked')
    expect(outcome.reason).toContain('已尝试多次仍未通过自验')
    expect(outcome.reason).toContain('末轮研发回合未完成')
    expect(outcome.reason).not.toContain('timeout')
    expect(session.calls.length).toBe(60)
  })

  it('reports only the last failed test exit code after retries', async () => {
    const fixture = devFixture({
      formalTest: (request) =>
        asyncResult(() => testResult(request, { exitCode: 17, output: '授权 secret' })),
    })
    const session = devSession((turn, index) => {
      if (index === 0) return devResult(turn, { status: 'error', reason: 'private' })
      writeFileSync(join(fixture.workspace, 'change.md'), 'changed')
      return devResult(turn)
    })
    const outcome = await develop(fixture, session)
    expect(outcome.state).toBe('blocked')
    expect(outcome.reason).toContain('末轮自验退出码 17')
    expect(outcome.reason).not.toMatch(/secret|private|授权|formal-test.log/u)
  })

  it('delivers a task whose self verification covers the change', async () => {
    const fixture = devFixture()
    const selfReport = JSON.stringify({
      mode: 'self',
      risk: 'low',
      white_box: ['检查筛选结果'],
      black_box: [],
      red_green: { required: false },
      reason: '自测通过',
    })
    const session = devSession((turn) => {
      mkdirSync(join(fixture.workspace, 'docs'), { recursive: true })
      writeFileSync(join(fixture.workspace, 'docs', 'a.md'), 'delivered\n', 'utf8')
      return devResult(turn, { text: selfReport })
    })
    const outcome = await develop(fixture, session)
    expect(outcome.state).toBe('delivered')
    expect(outcome.selfVerification).toMatchObject({ mode: 'self', risk: 'low' })
    expect(repo.taskArtifact(fixture.requirement.reqId, 1, 't1')?.acceptance).toBe('t1 存在')
  })

  it('treats a config without a turn cap as unlimited', async () => {
    const fixture = devFixture({
      configTransform: (value) => {
        const { maxTurnSeconds: _maxTurnSeconds, ...agent } = value.agent
        return { ...value, agent }
      },
    })
    const controller = new AbortController()
    controller.abort()
    const outcome = await develop(
      fixture,
      devSession((turn) => devResult(turn)),
      controller.signal,
    )
    expect(outcome.state).toBe('blocked')
    expect(outcome.reason).toContain('现场保留')
  })
})

const SIGNAL = new AbortController().signal
const ANALYSIS_BASE = {
  goal: '门店订单列表支持按状态筛选',
  scenarios: ['店长在订单列表按状态筛选'],
  acceptance_criteria: ['筛选后只显示匹配状态的订单'],
  clarifications: [],
}
const PLAN_PAYLOAD = {
  tasks: [
    {
      task_id: 'a',
      goal: '实现筛选',
      files: ['docs/a.md'],
      acceptance: '筛选可用',
      test_command: ['node', '-e', '0'],
      depends_on: [],
    },
  ],
}
const REVIEW_CHECKS: readonly ReviewCheck[] = [
  'goal',
  'acceptance',
  'evidence',
  'samples',
  'quality',
  'data',
  'assumptions',
  'discovery',
]

function agentResult(
  request: { transcriptPath: string; phase?: string | undefined },
  text: string,
  status: AgentRunResult['status'] = 'completed',
  reason = '',
): AgentRunResult {
  return {
    status,
    text,
    sessionId: `session-${request.phase ?? 'agent'}`,
    reason,
    transcriptPath: request.transcriptPath,
    durationMs: 1,
    toolCalls: [],
  }
}

function reviewJson(): string {
  return JSON.stringify({
    verdict: 'pass',
    summary: '评审通过',
    checks: REVIEW_CHECKS.map((check) => ({ check, status: 'pass', detail: '' })),
  })
}

function analysisDraft(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { ...ANALYSIS_BASE, ...overrides }
}

interface PlanFixture {
  config: ForgeLoopConfig
  reqId: string
  calls: Array<{ phase?: string | undefined; prompt: string; transcriptPath: string }>
  executionPlan: ExecutionPlan
}

function planFixture(
  options: {
    reqId?: string
    submit?: boolean
    source?: string
    rawConfig?: Record<string, unknown>
    run?: (request: {
      phase?: string | undefined
      prompt: string
      transcriptPath: string
    }) => AgentRunResult | Promise<AgentRunResult>
    admit?: ExecutionPlanDeps['admitRequirement']
    reviewPlan?: ExecutionPlanDeps['reviewPlan']
  } = {},
): PlanFixture {
  const reqId = options.reqId ?? 'req-plan-1'
  const planConfig = baseConfig({
    autoAdvance: false,
    autoReview: false,
    activeRoots: ['docs'],
    ...options.rawConfig,
  })
  if (options.submit !== false) {
    repo.submit({
      reqId,
      project: 'demo',
      text: ANALYSIS_BASE.goal,
      submittedBy: 'owner',
      source: options.source ?? 'test',
      now: NOW,
    })
  }
  const calls: PlanFixture['calls'] = []
  const executionPlan = new ExecutionPlan({
    config: planConfig,
    repo,
    now: () => NOW,
    charge: () => undefined,
    runner: {
      run: async (request) => {
        calls.push({
          phase: request.phase,
          prompt: request.prompt,
          transcriptPath: request.transcriptPath,
        })
        if (options.run) return await options.run(request)
        if (request.phase === 'review') return agentResult(request, reviewJson())
        if (request.phase === 'planning')
          return agentResult(request, structuredPlanOf(PLAN_PAYLOAD))
        return agentResult(
          request,
          withPromptRequirementSource(request.prompt, structuredSpecOf(ANALYSIS_BASE)),
        )
      },
    },
    existingPackages: () => [],
    admitRequirement:
      options.admit ??
      (() => ({
        ok: true,
        admitted: true,
        decision: { admit: true, code: 'ok', reason: '系统准入通过', basis: admissionBasis() },
      })),
    reviewPlan:
      options.reviewPlan ??
      (() =>
        asyncResult(() => ({
          state: 'done',
          review: {
            verdict: 'pass',
            blocking: [],
            findings: [],
            summary: '评审通过',
            verificationPlan: [],
          },
        }))),
  })
  return { config: planConfig, reqId, calls, executionPlan }
}

function analysisRecord(reqId: string): RequirementAnalysis & { reqId: string } {
  return {
    reqId,
    analysisVersion: 1,
    requirementVersion: 1,
    goal: '并发写入的分析',
    scenarios: [],
    businessRules: [],
    exceptions: [],
    nonGoals: [],
    acceptanceCriteria: [],
    clarifications: [],
    model: 'fake',
    promptVersion: 'v1',
    transcriptPath: '',
    toolCalls: [],
    createdAt: NOW,
  }
}

function analysisReply(
  request: { prompt: string; transcriptPath: string },
  overrides: Record<string, unknown> = {},
): AgentRunResult {
  return agentResult(
    request,
    withPromptRequirementSource(request.prompt, structuredSpecOf(analysisDraft(overrides))),
  )
}

describe('execution plan analysis outcomes', () => {
  it('fails analysis when the requirement does not exist', async () => {
    const fixture = planFixture({ submit: false })
    const outcome = await fixture.executionPlan.executeAnalysis('req-absent', SIGNAL)
    expect(outcome).toEqual({ state: 'failed', detail: '未找到需求 req-absent' })
  })

  it('feeds a structural failure back with a targeted correction note', async () => {
    let analysisCalls = 0
    const fixture = planFixture({
      reqId: 'req-structural',
      run: (request) => {
        if (request.phase !== 'analysis') return agentResult(request, reviewJson())
        analysisCalls += 1
        if (analysisCalls === 1) {
          return agentResult(
            request,
            withPromptRequirementSource(
              request.prompt,
              structuredSpecOf({
                goal: ANALYSIS_BASE.goal,
                scenarios: ANALYSIS_BASE.scenarios,
                clarifications: [],
              }),
            ),
          )
        }
        return analysisReply(request)
      },
    })
    const outcome = await fixture.executionPlan.executeAnalysis(fixture.reqId, SIGNAL)
    expect(outcome.state).toBe('done')
    expect(repo.analysisAttempts(fixture.reqId, 1)[0]).toMatchObject({
      outcome: 'failed',
      failureKind: 'structural',
    })
    expect(fixture.calls[1]?.prompt).toContain('## 上一次输出未通过结构校验')
    expect(fixture.calls[1]?.prompt).toContain('path=（未定位到字段）')
  })

  it('retries a non-structural validation error as transient', async () => {
    let analysisCalls = 0
    const fixture = planFixture({
      reqId: 'req-transient',
      run: (request) => {
        if (request.phase !== 'analysis') return agentResult(request, reviewJson())
        analysisCalls += 1
        if (analysisCalls === 1) {
          return analysisReply(request, {
            business_context: { changed: true, document: '# 背景\n', reason: '需求原文' },
          })
        }
        return analysisReply(request)
      },
    })
    repo.recordBusinessContextDraft = () => {
      throw new Error('db unavailable')
    }
    const outcome = await fixture.executionPlan.executeAnalysis(fixture.reqId, SIGNAL)
    expect(outcome.state).toBe('done')
    expect(repo.analysisAttempts(fixture.reqId, 1)[0]).toMatchObject({
      outcome: 'failed',
      failureKind: 'transient',
      failureCode: '',
    })
    expect(fixture.calls[1]?.prompt).not.toContain('## 上一次输出未通过结构校验')
  })

  it('stops automatic analysis once the auto budget is exhausted', async () => {
    const fixture = planFixture({ reqId: 'req-auto-budget' })
    for (let attempt = 1; attempt <= MAX_AUTO_ANALYSIS_RETRIES; attempt += 1) {
      repo.recordAnalysisAttempt({
        reqId: fixture.reqId,
        requirementVersion: 1,
        attempt,
        kind: 'auto',
        outcome: 'failed',
        detail: '',
        model: 'fake',
        promptVersion: 'v1',
        transcriptPath: '',
        toolCalls: [],
        createdAt: NOW,
      })
    }
    const attemptsBefore = repo.analysisAttempts(fixture.reqId, 1)
    const outcome = await fixture.executionPlan.executeAnalysis(fixture.reqId, SIGNAL, 'auto')
    expect(outcome.state).toBe('failed')
    expect(repo.analysisAttempts(fixture.reqId, 1)).toEqual(attemptsBefore)
    expect(outcome.detail).toContain('自动分析调用已用完')
    expect(fixture.calls).toHaveLength(0)
  })

  it('records a model call that did not complete', async () => {
    const fixture = planFixture({
      reqId: 'req-model-error',
      run: (request) => agentResult(request, '', 'error', '模型限流'),
    })
    const outcome = await fixture.executionPlan.executeAnalysis(fixture.reqId, SIGNAL)
    expect(outcome).toEqual({ state: 'failed', detail: '模型调用未完成：模型限流' })
    expect(repo.getRequirement(fixture.reqId)?.status).toBe('analysis_failed')
  })

  it('records a runner exception as a transient model failure', async () => {
    const fixture = planFixture({
      reqId: 'req-runner-throw',
      run: () => {
        throw new Error('子进程崩溃')
      },
    })
    const outcome = await fixture.executionPlan.executeAnalysis(fixture.reqId, SIGNAL)
    expect(outcome.state).toBe('failed')
    expect(outcome.detail).toContain('子进程崩溃')
    expect(repo.analysisAttempts(fixture.reqId, 1)[0]?.failureKind).toBe('transient')
  })
})

describe('execution plan staleness guards', () => {
  it('discards an analysis that arrived after the requirement was cancelled', async () => {
    const reqId = 'req-stale-cancel'
    const fixture = planFixture({
      reqId,
      run: (request) => {
        repo.recordCancellation({ reqId, cancelledBy: 'owner', reason: '取消', now: NOW })
        return analysisReply(request)
      },
    })
    const outcome = await fixture.executionPlan.executeAnalysis(reqId, SIGNAL)
    expect(outcome).toMatchObject({ state: 'failed', stale: true })
    expect(outcome.detail).toContain('需求已取消')
    expect(repo.analysisAttempts(reqId)[0]?.outcome).toBe('stale')
  })

  it('discards an analysis for a requirement that reached a terminal status', async () => {
    const reqId = 'req-stale-terminal'
    const fixture = planFixture({
      reqId,
      run: (request) => {
        repo.setStatus(reqId, 'cancelled', '所有者取消')
        return analysisReply(request)
      },
    })
    const outcome = await fixture.executionPlan.executeAnalysis(reqId, SIGNAL)
    expect(outcome).toMatchObject({ state: 'failed', stale: true })
    expect(outcome.detail).toContain('需求已处于终态 cancelled')
  })

  it('discards an analysis for a requirement revised while the model ran', async () => {
    const reqId = 'req-stale-revised'
    const fixture = planFixture({
      reqId,
      run: (request) => {
        repo.appendVersion({
          reqId,
          text: '门店订单列表支持按状态与时间筛选',
          revisedBy: 'owner',
          source: 'test',
          now: NOW,
        })
        return analysisReply(request)
      },
    })
    const outcome = await fixture.executionPlan.executeAnalysis(reqId, SIGNAL)
    expect(outcome).toMatchObject({ state: 'failed', stale: true })
    expect(outcome.detail).toContain('修订为 v2')
  })

  it('discards an analysis for a requirement with an active stop request', async () => {
    const reqId = 'req-stale-stop'
    const fixture = planFixture({
      reqId,
      run: (request) => {
        repo.recordStop({
          requirementId: reqId,
          requestedBy: 'owner',
          reason: '停止',
          requestedAt: NOW,
        })
        return analysisReply(request)
      },
    })
    const outcome = await fixture.executionPlan.executeAnalysis(reqId, SIGNAL)
    expect(outcome).toMatchObject({ state: 'failed', stale: true })
    expect(outcome.detail).toContain('需求已请求停止')
  })

  it('discards an analysis when another analysis was recorded meanwhile', async () => {
    const reqId = 'req-stale-recorded'
    const fixture = planFixture({
      reqId,
      run: (request) => {
        repo.recordAnalysis(analysisRecord(reqId))
        return analysisReply(request)
      },
    })
    const outcome = await fixture.executionPlan.executeAnalysis(reqId, SIGNAL)
    expect(outcome).toMatchObject({ state: 'failed', stale: true })
    expect(outcome.detail).toContain('已有分析结论')
  })
})

describe('execution plan settlement paths', () => {
  it('waits for clarification answers before planning', async () => {
    const reqId = 'req-clarify'
    const fixture = planFixture({
      reqId,
      run: (request) => analysisReply(request, { clarifications: ['范围是否包含历史订单？'] }),
    })
    const outcome = await fixture.executionPlan.executeAnalysis(reqId, SIGNAL)
    expect(outcome.state).toBe('done')
    expect(outcome.detail).toContain('待澄清')
    expect(repo.getRequirement(reqId)?.status).toBe('awaiting_clarification')
    expect(repo.openClarifications(reqId)).toHaveLength(1)
  })

  it('applies a business context document from the analysis', async () => {
    const reqId = 'req-business-context'
    const fixture = planFixture({
      reqId,
      run: (request) =>
        analysisReply(request, {
          business_context: {
            changed: true,
            document: '# 业务背景\n\n门店订单筛选属于运营能力。\n',
            reason: '需求原文',
          },
        }),
    })
    const outcome = await fixture.executionPlan.executeAnalysis(reqId, SIGNAL)
    expect(outcome.state).toBe('done')
    expect(outcome.detail).toContain('系统准入通过')
    expect(
      readFileSync(
        join(root, '.forgeloop/projects/demo/documents/managed/docs/product/business-context.md'),
        'utf8',
      ),
    ).toContain('# 业务背景')
  })

  it('fails the analysis when the business context document cannot be written', async () => {
    const reqId = 'req-business-context-fail'
    mkdirSync(
      join(root, '.forgeloop/projects/demo/documents/managed/docs/product/business-context.md'),
      { recursive: true },
    )
    const fixture = planFixture({
      reqId,
      run: (request) =>
        analysisReply(request, {
          business_context: {
            changed: true,
            document: '# 业务背景\n',
            reason: '需求原文',
          },
        }),
    })
    const outcome = await fixture.executionPlan.executeAnalysis(reqId, SIGNAL)
    expect(outcome.state).toBe('failed')
    expect(outcome.detail).toContain('业务背景文档同步失败')
    expect(repo.getRequirement(reqId)?.status).toBe('analysis_failed')
  })

  it('pauses on a commitment conflict until the owner decides', async () => {
    repo.submit({
      reqId: 'req-existing',
      project: 'demo',
      text: '已有承诺：每月输出报表',
      submittedBy: 'owner',
      source: 'test',
      now: NOW,
    })
    const reqId = 'req-conflict'
    const fixture = planFixture({
      reqId,
      run: (request) =>
        analysisReply(request, {
          conflicts: [
            {
              existing_req_id: 'req-existing',
              commitment: '每月输出报表',
              conflict: '筛选口径与已有承诺冲突',
              options: ['按门店', '按区域'],
              decision_needed: '所有者决定口径',
            },
          ],
        }),
    })
    const outcome = await fixture.executionPlan.executeAnalysis(reqId, SIGNAL)
    expect(outcome.state).toBe('done')
    expect(outcome.detail).toContain('承诺冲突')
    expect(repo.getRequirement(reqId)?.status).toBe('blocked')
  })

  it('blocks an analysis whose source is not trusted by autonomy', async () => {
    const reqId = 'req-untrusted'
    const fixture = planFixture({
      reqId,
      rawConfig: { autonomy: { enabled: false } },
    })
    const outcome = await fixture.executionPlan.executeAnalysis(reqId, SIGNAL)
    expect(outcome.state).toBe('done')
    expect(outcome.detail).toContain('未获得系统准入')
    expect(repo.getRequirement(reqId)?.status).toBe('blocked')
  })

  it('fails the analysis when admission cannot decide', async () => {
    const fixture = planFixture({
      reqId: 'req-admit-fail',
      admit: () => ({ ok: false, message: '准入服务不可用' }),
    })
    const outcome = await fixture.executionPlan.executeAnalysis(fixture.reqId, SIGNAL)
    expect(outcome).toEqual({ state: 'failed', detail: '准入服务不可用' })
  })

  it('blocks an analysis that admission rejects', async () => {
    const fixture = planFixture({
      reqId: 'req-admit-reject',
      admit: () => ({
        ok: true,
        admitted: false,
        decision: {
          admit: false,
          code: 'blocked',
          reason: '来源未登记',
          basis: admissionBasis(false),
        },
      }),
    })
    const outcome = await fixture.executionPlan.executeAnalysis(fixture.reqId, SIGNAL)
    expect(outcome.state).toBe('done')
    expect(outcome.detail).toContain('系统准入未通过：来源未登记')
    expect(repo.getRequirement(fixture.reqId)?.status).toBe('blocked')
  })

  it('reports whether automatic advance will pick the requirement up', async () => {
    const on = planFixture({
      reqId: 'req-handoff-on',
      rawConfig: { autoAdvance: true, autoReview: false },
    })
    const onOutcome = await on.executionPlan.executeAnalysis(on.reqId, SIGNAL)
    expect(onOutcome.detail).toContain('等待协调器自动排入研发')
    const off = planFixture({ reqId: 'req-handoff-off', rawConfig: { autoAdvance: false } })
    const offOutcome = await off.executionPlan.executeAnalysis(off.reqId, SIGNAL)
    expect(offOutcome.detail).toContain('自动推进已关闭')
  })
})

describe('execution plan automatic review', () => {
  it('records the automatic review after a settled analysis', async () => {
    const fixture = planFixture({
      reqId: 'req-autoreview',
      rawConfig: { autoAdvance: true, autoReview: true },
    })
    const outcome = await fixture.executionPlan.executeAnalysis(fixture.reqId, SIGNAL)
    expect(outcome.state).toBe('done')
    expect(outcome.detail).toContain('系统准入通过')
    expect(repo.reviews(fixture.reqId)).toHaveLength(1)
  })

  it('reports an automatic review that did not complete', async () => {
    const failed = planFixture({
      reqId: 'req-autoreview-fail',
      rawConfig: { autoAdvance: true, autoReview: true },
      run: (request) =>
        request.phase === 'review'
          ? agentResult(request, '', 'error', '评审超时')
          : analysisReply(request),
    })
    const failedOutcome = await failed.executionPlan.executeAnalysis(failed.reqId, SIGNAL)
    expect(failedOutcome.detail).toContain('自动评审未完成')
    expect(repo.reviews(failed.reqId)).toHaveLength(0)
    const thrown = planFixture({
      reqId: 'req-autoreview-throw',
      rawConfig: { autoAdvance: true, autoReview: true },
      run: (request) => {
        if (request.phase === 'review') throw new Error('review crashed')
        return analysisReply(request)
      },
    })
    const thrownOutcome = await thrown.executionPlan.executeAnalysis(thrown.reqId, SIGNAL)
    expect(thrownOutcome.detail).toContain('自动评审未完成')
  })
})

describe('execution plan review recovery', () => {
  it('returns false without a requirement or analysis', async () => {
    const missing = planFixture({ submit: false })
    expect(await missing.executionPlan.recoverInterruptedReview('req-absent', SIGNAL)).toBe(false)
    const noAnalysis = planFixture({ reqId: 'req-no-analysis' })
    expect(await noAnalysis.executionPlan.recoverInterruptedReview('req-no-analysis', SIGNAL)).toBe(
      false,
    )
  })

  it('runs a fresh automatic review when no review link is pending', async () => {
    const fixture = planFixture({ reqId: 'req-recover-nolink' })
    await fixture.executionPlan.executeAnalysis(fixture.reqId, SIGNAL)
    expect(repo.reviews(fixture.reqId)).toHaveLength(0)
    expect(await fixture.executionPlan.recoverInterruptedReview(fixture.reqId, SIGNAL)).toBe(true)
    expect(repo.reviews(fixture.reqId)).toHaveLength(1)
  })

  it('recovers the newest pending review link and settles it', async () => {
    const reqId = 'req-recover-link'
    const fixture = planFixture({ reqId })
    await fixture.executionPlan.executeAnalysis(reqId, SIGNAL)
    repo.lineage.recordSessionLink({
      childSessionId: 'child-review-old',
      parentSessionId: 'parent',
      project: 'demo',
      role: 'product',
      reqId,
      requirementVersion: 1,
      attempt: 1,
      phase: 'review',
      workKey: 'review:auto',
      state: 'running',
      transcriptPath: '',
      now: EARLIER,
    })
    repo.lineage.recordSessionLink({
      childSessionId: 'child-review-new',
      parentSessionId: 'parent',
      project: 'demo',
      role: 'product',
      reqId,
      requirementVersion: 1,
      attempt: 2,
      phase: 'review',
      workKey: 'review:auto',
      state: 'running',
      transcriptPath: join(root, 'review-2.jsonl'),
      now: NOW,
    })
    expect(await fixture.executionPlan.recoverInterruptedReview(reqId, SIGNAL)).toBe(true)
    expect(repo.reviews(reqId).map((review) => review.reviewVersion)).toEqual([2])
    expect(repo.lineage.sessionLink('child-review-new')?.state).toBe('completed')
    expect(repo.lineage.sessionLink('child-review-old')?.state).toBe('running')
  })

  it('derives the transcript path when the pending link has none', async () => {
    const reqId = 'req-recover-empty-transcript'
    const fixture = planFixture({ reqId })
    await fixture.executionPlan.executeAnalysis(reqId, SIGNAL)
    repo.lineage.recordSessionLink({
      childSessionId: 'child-review-1',
      parentSessionId: 'parent',
      project: 'demo',
      role: 'product',
      reqId,
      requirementVersion: 1,
      attempt: 1,
      phase: 'review',
      workKey: 'review:auto',
      state: 'running',
      transcriptPath: '',
      now: NOW,
    })
    expect(await fixture.executionPlan.recoverInterruptedReview(reqId, SIGNAL)).toBe(true)
    expect(repo.lineage.sessionLink('child-review-1')?.state).toBe('completed')
    expect(fixture.calls.at(-1)?.transcriptPath).toContain('review-auto-r1.jsonl')
  })

  it('does not duplicate a review already recorded for the same attempt', async () => {
    const reqId = 'req-recover-existing'
    const fixture = planFixture({ reqId })
    await fixture.executionPlan.executeAnalysis(reqId, SIGNAL)
    repo.recordReview({
      reqId,
      reviewVersion: 1,
      analysisVersion: 1,
      reviewer: 'agent:auto',
      verdict: 'pass',
      summary: '已有评审',
      checks: REVIEW_CHECKS.map((check) => ({ check, status: 'pass', detail: '' })),
      promptVersion: 'v1',
      createdAt: NOW,
    })
    repo.lineage.recordSessionLink({
      childSessionId: 'child-review-1',
      parentSessionId: 'parent',
      project: 'demo',
      role: 'product',
      reqId,
      requirementVersion: 1,
      attempt: 1,
      phase: 'review',
      workKey: 'review:auto',
      state: 'running',
      now: NOW,
    })
    expect(await fixture.executionPlan.recoverInterruptedReview(reqId, SIGNAL)).toBe(true)
    expect(repo.reviews(reqId)).toHaveLength(1)
    expect(repo.lineage.sessionLink('child-review-1')?.state).toBe('completed')
  })

  it('falls back to a fresh automatic review when the link run did not finish', async () => {
    const reqId = 'req-recover-fallback'
    let reviewCalls = 0
    const fixture = planFixture({
      reqId,
      run: (request) => {
        if (request.phase !== 'review') return analysisReply(request)
        reviewCalls += 1
        return reviewCalls === 1
          ? agentResult(request, '', 'error', '评审中断')
          : agentResult(request, reviewJson())
      },
    })
    await fixture.executionPlan.executeAnalysis(reqId, SIGNAL)
    repo.lineage.recordSessionLink({
      childSessionId: 'child-review-1',
      parentSessionId: 'parent',
      project: 'demo',
      role: 'product',
      reqId,
      requirementVersion: 1,
      attempt: 1,
      phase: 'review',
      workKey: 'review:auto',
      state: 'running',
      now: NOW,
    })
    expect(await fixture.executionPlan.recoverInterruptedReview(reqId, SIGNAL)).toBe(true)
    expect(reviewCalls).toBe(2)
    expect(repo.reviews(reqId).map((review) => review.reviewVersion)).toEqual([2])
  })
})

describe('execution plan planning gates', () => {
  it('feeds coverage gaps back and blocks after three attempts', async () => {
    const reqId = 'req-planning-coverage'
    const fixture = planFixture({
      reqId,
      run: (request) =>
        request.phase === 'planning'
          ? agentResult(
              request,
              structuredPlanOf({ tasks: [{ ...PLAN_PAYLOAD.tasks[0], covers: [] }] }),
            )
          : analysisReply(request),
    })
    await fixture.executionPlan.executeAnalysis(reqId, SIGNAL)
    const outcome = await fixture.executionPlan.executeDevPlanning(reqId, SIGNAL)
    expect(outcome.state).toBe('failed')
    expect(outcome.detail).toContain('missing_point')
    expect(repo.getRequirement(reqId)?.status).toBe('blocked')
    expect(fixture.calls.filter((call) => call.phase === 'planning')).toHaveLength(3)
  })

  it('records a plan that covers the analysis and keeps the review advisory', async () => {
    const reqId = 'req-planning-ok'
    const fixture = planFixture({ reqId })
    await fixture.executionPlan.executeAnalysis(reqId, SIGNAL)
    const outcome = await fixture.executionPlan.executeDevPlanning(reqId, SIGNAL)
    expect(outcome.state).toBe('done')
    expect(outcome.detail).toContain('已生成任务包 v1')
    expect(repo.latestTaskPlan(reqId)?.planVersion).toBe(1)
    expect(repo.getRequirement(reqId)?.status).toBe('plan_proposed')
  })
})

const VREQ = 'req-cov-verify'
const SCENARIO = '候选按文档交付'
const CRITERION = '命令输出证明候选可用'
const LABEL = 'smoke'
const OUTPUT = 'verified ok: candidate works'

function verifyReportJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    verdict: 'pass',
    summary: '候选通过独立测试',
    findings: [],
    blocking: [],
    scenarios: [{ scenario: SCENARIO, status: 'pass', evidence: OUTPUT, commands: [LABEL] }],
    ...overrides,
  })
}

function commandsJson(): string {
  return JSON.stringify({ commands: [{ label: LABEL, argv: ['node', '-e', '0'] }] })
}

function baselineReview(): PlanReview {
  return {
    verdict: 'pass',
    blocking: [],
    findings: [],
    summary: '验证基线',
    verificationPlan: [
      {
        scenario: SCENARIO,
        acceptanceCriterion: CRITERION,
        method: '在独立候选上执行测试命令',
        required: true,
      },
    ],
  }
}

function writeVerificationMaterials(workspace: string, reportJson = verifyReportJson()): void {
  const verification = join(workspace, 'verification')
  mkdirSync(join(verification, 'controls'), { recursive: true })
  writeFileSync(join(verification, 'commands.json'), commandsJson(), 'utf8')
  writeFileSync(join(verification, 'report.json'), reportJson, 'utf8')
  writeFileSync(
    join(verification, 'controls.json'),
    JSON.stringify({
      controls: [
        {
          label: LABEL,
          patch: 'verification/controls/fault.patch',
          expected_failure_output: 'target rule broken',
        },
      ],
    }),
    'utf8',
  )
  writeFileSync(
    join(verification, 'controls', 'fault.patch'),
    'diff --git a/docs/policy-broken.md b/docs/policy-broken.md\nnew file mode 100644\n--- /dev/null\n+++ b/docs/policy-broken.md\n@@ -0,0 +1 @@\n+policy-broken\n',
    'utf8',
  )
}

function identityOf(plan: TaskPlan, artifacts: ReturnType<Repository['taskArtifacts']>): string {
  const ordered = plan.tasks.map((task) => {
    const artifact = artifacts.find((candidate) => candidate.taskId === task.taskId)
    if (!artifact) throw new Error(`任务 ${task.taskId} 缺少交付产物`)
    return artifact
  })
  return candidateIdentityOf({
    planVersion: plan.planVersion,
    requirementVersion: plan.requirementVersion,
    baselineCommit: ordered[0]?.baselineCommit ?? '',
    candidateHashes: ordered.map((artifact) => artifact.candidateSha256),
  })
}

interface VerifyFixture {
  pipeline: VerificationPipeline
  config: ForgeLoopConfig
  plan: TaskPlan
  verifyPrompts: string[]
  businessPrompts: string[]
  reopened: unknown[]
  identity(): string
}

function recordAnalysisForFixture(options: {
  analyze?: boolean
  analysisVersion?: number
  clarifications?: string[]
}): void {
  if (options.analyze === false) return
  repo.recordAnalysis({
    reqId: VREQ,
    analysisVersion: 1,
    requirementVersion: options.analysisVersion ?? 1,
    goal: '交付文档',
    scenarios: [SCENARIO],
    businessRules: [],
    exceptions: [],
    nonGoals: [],
    acceptanceCriteria: [CRITERION],
    clarifications: options.clarifications ?? [],
    model: 'fake',
    promptVersion: 'v1',
    transcriptPath: '',
    toolCalls: [],
    createdAt: NOW,
  })
}

function recordArtifactsForFixture(
  plan: TaskPlan,
  options: { artifacts?: boolean; artifactTasks?: readonly string[] },
): void {
  if (options.artifacts === false) return
  for (const task of plan.tasks) {
    if (options.artifactTasks !== undefined && !options.artifactTasks.includes(task.taskId)) {
      continue
    }
    repo.recordTaskArtifact({
      requirementId: VREQ,
      planVersion: plan.planVersion,
      taskId: task.taskId,
      candidateSha256: `candidate-${task.taskId}`,
      testEvidenceSha256: `test-${task.taskId}`,
      reviewSha256: `review-${task.taskId}`,
      acceptance: task.acceptance,
      authorizationSource: 'plan-approval:owner',
      recordedAt: NOW,
      baselineCommit: 'base',
    })
  }
}

function verifyFixture(
  options: {
    plan?: TaskPlan
    artifacts?: boolean
    artifactTasks?: readonly string[]
    evidence?: readonly string[]
    candidatePath?: string
    authorize?: () =>
      { ok: true; value: { plan: TaskPlan } } | { ok: false; result: OperationResult }
    remainingRounds?: number | null
    reopen?: 'absent' | 'empty' | 'one'
    baseline?: 'absent' | PlanReview
    verify?: (request: { prompt: string; cwd: string; transcriptPath: string }) => AgentRunResult
    business?: (request: { prompt: string; cwd: string; transcriptPath: string }) => AgentRunResult
    formalTest?: (request: TestRunRequest, call: number) => TestRunResult
    analyze?: boolean
    analysisVersion?: number
    requirementVersions?: number
    clarifications?: string[]
  } = {},
): VerifyFixture {
  initRepoAt(root, { 'README.md': 'fixture\n', '.gitignore': '.forgeloop/\nrecords.sqlite\n' })
  const verifyConfig = baseConfig({
    formalTestTimeoutSeconds: 30,
    maxTaskAttempts: 2,
    failureRoundsPerGrant: 2,
  })
  const plan = options.plan ?? planOf(VREQ, [taskOf('a')])
  repo.submit({
    reqId: VREQ,
    project: 'demo',
    text: '交付一份文档',
    submittedBy: 'owner',
    source: 'test',
    now: NOW,
  })
  for (let version = 2; version <= (options.requirementVersions ?? 1); version += 1) {
    repo.appendVersion({
      reqId: VREQ,
      text: `交付文档 v${version}`,
      revisedBy: 'owner',
      source: 'test',
      now: NOW,
    })
  }
  recordAnalysisForFixture(options)
  recordArtifactsForFixture(plan, options)
  const evidenceTasks = options.evidence ?? plan.tasks.map((task) => task.taskId)
  for (const taskId of evidenceTasks) {
    const candidatePath =
      options.candidatePath ?? join(root, '.forgeloop', 'diffs', `${taskId}.diff`)
    if (!existsSync(candidatePath)) {
      mkdirSync(dirname(candidatePath), { recursive: true })
      writeFileSync(candidatePath, '', 'utf8')
    }
    repo.recordEvidence({
      requirementId: VREQ,
      planVersion: plan.planVersion,
      taskId,
      baselineCommit: 'base',
      workspacePath: '/tmp/nowhere',
      candidatePath,
      testLogPath: '/tmp/nowhere.log',
      reviewPath: '/tmp/nowhere.json',
      devSession: 'dev-session',
      reviewSession: 'review-session',
      recordedAt: NOW,
    })
  }
  const verifyPrompts: string[] = []
  const businessPrompts: string[] = []
  const reopened: unknown[] = []
  let testCalls = 0
  const runner: VerificationPipelineDeps['runner'] = {
    run(request) {
      return asyncResult(() => {
        if (request.prompt.includes('独立测试 Agent')) {
          verifyPrompts.push(request.prompt)
          if (options.verify) return options.verify(request)
          writeVerificationMaterials(request.cwd)
          return agentResult(request, verifyReportJson())
        }
        businessPrompts.push(request.prompt)
        if (options.business) return options.business(request)
        return agentResult(
          request,
          JSON.stringify({
            verdict: 'pass',
            summary: '业务终审通过',
            findings: [],
            blocking: [],
            scenarios: [
              { scenario: SCENARIO, status: 'pass', evidence: OUTPUT, commands: [LABEL] },
            ],
            acceptance: [
              { criterion: CRITERION, status: 'pass', evidence: OUTPUT, commands: [LABEL] },
            ],
          }),
        )
      })
    },
  }
  const formalTest = (request: TestRunRequest): Promise<TestRunResult> =>
    asyncResult(() => {
      testCalls += 1
      if (request.cwd.replaceAll('\\', '/').includes('/controls/')) {
        return controlFormalTest(request)
      }
      return options.formalTest
        ? options.formalTest(request, testCalls)
        : testResult(request, { output: OUTPUT })
    })
  const baseline = options.baseline
  const deps: VerificationPipelineDeps = {
    config: verifyConfig,
    repo,
    now: () => NOW,
    charge: () => undefined,
    runner,
    formalTest,
    ctx: {},
    candidateIdentity: identityOf,
    requireAuthorizedPlan: options.authorize ?? (() => ({ ok: true, value: { plan } })),
    applyDiffFile,
    ...(options.reopen === 'absent'
      ? {}
      : {
          reopenDeliveredTasks: (input: { reqId: string; identity: string; reason: string }) => {
            reopened.push(input)
            return options.reopen === 'empty'
              ? []
              : [{ taskId: 'a', attempt: 1, archivedPath: '/tmp/archived' }]
          },
        }),
    ...(baseline === 'absent' ? {} : { verificationBaseline: () => baseline ?? baselineReview() }),
    ...(options.remainingRounds === null
      ? {}
      : { remainingFailureRounds: () => options.remainingRounds ?? 2 }),
    openBlackBoxSession: () =>
      asyncResult(() => ({
        ok: false,
        result: { state: 'block', detail: 'not used', blocking: ['not used'] },
      })),
    verifyCandidateBlackBox: () => {
      throw new Error('黑盒验证不在本夹具覆盖范围')
    },
  }
  return {
    pipeline: new VerificationPipeline(deps),
    config: verifyConfig,
    plan,
    verifyPrompts,
    businessPrompts,
    reopened,
    identity: () => identityOf(plan, repo.taskArtifacts(VREQ, plan.planVersion)),
  }
}

function seedPassingVerification(identity: string, verifyConfig: ForgeLoopConfig): string {
  const dir = verificationAttemptDir(verifyConfig, {
    reqId: VREQ,
    planVersion: 1,
    candidateSha256: identity,
    attemptNumber: 1,
  })
  mkdirSync(dir, { recursive: true })
  const logPath = join(dir, 'verification-1-smoke.log')
  writeFileSync(logPath, OUTPUT, 'utf8')
  const reportJson = `${JSON.stringify(
    {
      kind: 'verification',
      reqId: VREQ,
      planVersion: 1,
      requirementVersion: 1,
      candidateSha256: identity,
      workspaceSha256: 'tree',
      verdict: 'pass',
      summary: '候选通过独立测试',
      blocking: [],
      scenarios: [{ scenario: SCENARIO, status: 'pass', evidence: OUTPUT, commands: [LABEL] }],
      commands: [
        {
          label: LABEL,
          argv: ['node', '-e', '0'],
          exitCode: 0,
          timedOut: false,
          aborted: false,
          logPath,
          logSha256: sha256OfText(OUTPUT),
          durationMs: 1,
        },
      ],
    },
    null,
    2,
  )}\n`
  const reportPath = join(dir, 'verification.json')
  writeFileSync(reportPath, reportJson, 'utf8')
  repo.recordVerification({
    requirementId: VREQ,
    planVersion: 1,
    candidateSha256: identity,
    requirementVersion: 1,
    workspaceSha256: 'tree',
    verdict: 'pass',
    reportJson,
    reportPath,
    reportSha256: sha256OfText(reportJson),
    evidenceDir: dir,
    sessionId: 'session-verify',
    verifiedAt: NOW,
  })
  return reportJson
}

const FAILING_TEST = (request: TestRunRequest): TestRunResult =>
  testResult(request, {
    exitCode: 1,
    output: 'AssertionError: expected fixture, got broken candidate',
  })

describe('verification pipeline input gates', () => {
  it('uses an empty verification baseline when none is configured', async () => {
    const fixture = verifyFixture({ baseline: 'absent' })
    const outcome = await fixture.pipeline.executeVerification(VREQ, SIGNAL)
    expect(outcome.state).toBe('done')
    expect(fixture.businessPrompts).toHaveLength(1)
  })

  it('refuses a plan whose requirement version is stale', async () => {
    const fixture = verifyFixture({ requirementVersions: 2, analysisVersion: 2 })
    const outcome = await fixture.pipeline.executeVerification(VREQ, SIGNAL)
    expect(outcome.state).toBe('failed')
    expect(outcome.detail).toContain('版本不一致，不能开始独立测试')
  })

  it('refuses a requirement that still has open clarifications', async () => {
    const fixture = verifyFixture({ clarifications: ['范围是否包含历史订单？'] })
    const outcome = await fixture.pipeline.executeVerification(VREQ, SIGNAL)
    expect(outcome).toEqual({
      state: 'failed',
      detail: '需求仍有待澄清项；不能开始独立测试',
    })
  })
})

describe('verification pipeline candidate assembly', () => {
  it('records a non-empty delivered diff as the verification candidate', async () => {
    const diffPath = join(root, '.forgeloop', 'diffs', 'a.diff')
    mkdirSync(dirname(diffPath), { recursive: true })
    writeFileSync(
      diffPath,
      'diff --git a/docs/a.md b/docs/a.md\nnew file mode 100644\nindex 0000000..1111111\n--- /dev/null\n+++ b/docs/a.md\n@@ -0,0 +1 @@\n+delivered\n',
      'utf8',
    )
    const fixture = verifyFixture({ candidatePath: diffPath })
    const expectedIdentity = createHash('sha256')
      .update(
        JSON.stringify({
          planVersion: fixture.plan.planVersion,
          requirementVersion: fixture.plan.requirementVersion,
          baselineCommit: 'base',
          candidateHashes: fixture.plan.tasks.map((task) => `candidate-${task.taskId}`),
        }),
      )
      .digest('hex')
    expect(fixture.identity()).toBe(expectedIdentity)
    const outcome = await fixture.pipeline.executeVerification(VREQ, SIGNAL)
    expect(outcome.state).toBe('done')
    const dir = verificationAttemptDir(fixture.config, {
      reqId: VREQ,
      planVersion: 1,
      candidateSha256: fixture.identity(),
      attemptNumber: 1,
    })
    expect(readFileSync(join(dir, 'candidate.diff'), 'utf8')).toContain('docs/a.md')
  })
})

describe('verification pipeline blocking outcomes', () => {
  it('keeps a code-defect block when reopening delivered tasks is not configured', async () => {
    const fixture = verifyFixture({
      reopen: 'absent',
      remainingRounds: 2,
      formalTest: FAILING_TEST,
    })
    const outcome = await fixture.pipeline.executeVerification(VREQ, SIGNAL)
    expect(outcome.state).toBe('failed')
    expect(repo.getRequirement(VREQ)?.blockedReason).toContain('独立测试阻断')
    expect(fixture.reopened).toHaveLength(0)
  })

  it('keeps a code-defect block when the failure budget is unknown', async () => {
    const fixture = verifyFixture({
      reopen: 'one',
      remainingRounds: null,
      formalTest: FAILING_TEST,
    })
    const outcome = await fixture.pipeline.executeVerification(VREQ, SIGNAL)
    expect(outcome.state).toBe('failed')
    expect(fixture.reopened).toHaveLength(0)
  })

  it('classifies a failed scenario without failed commands as insufficient evidence', async () => {
    const fixture = verifyFixture({
      verify: (request) => {
        const report = verifyReportJson({
          scenarios: [
            { scenario: SCENARIO, status: 'fail', evidence: 'nothing works', commands: [LABEL] },
          ],
        })
        writeVerificationMaterials(request.cwd, report)
        return agentResult(request, report)
      },
    })
    const outcome = await fixture.pipeline.executeVerification(VREQ, SIGNAL)
    expect(outcome.state).toBe('failed')
    expect(outcome.detail).toContain('insufficient_evidence')
  })

  it('returns the business review failure after a fresh verification passes', async () => {
    const fixture = verifyFixture({
      business: (request) => agentResult(request, '', 'timeout', 'no output'),
    })
    const outcome = await fixture.pipeline.executeVerification(VREQ, SIGNAL)
    expect(outcome.state).toBe('failed')
    expect(outcome.detail).toContain('业务终审未取得结论：no output')
    expect(repo.getRequirement(VREQ)?.status).toBe('blocked')
  })

  it('reviews an already passing candidate through the business gate', async () => {
    const fixture = verifyFixture({
      business: (request) => agentResult(request, '', 'timeout', 'no output'),
    })
    seedPassingVerification(fixture.identity(), fixture.config)
    const outcome = await fixture.pipeline.executeVerification(VREQ, SIGNAL)
    expect(outcome.state).toBe('failed')
    expect(outcome.detail).toContain('业务终审未取得结论：no output')
    expect(repo.getRequirement(VREQ)?.status).not.toBe(EXECUTING)
    expect(repo.getRequirement(VREQ)?.status).toBe('blocked')
  })
})
