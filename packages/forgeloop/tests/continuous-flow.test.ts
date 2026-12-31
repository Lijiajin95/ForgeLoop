import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as ciGate from '../src/runtime/ci-gate.js'
import { seedPriorTaskFailures } from './support/continuous-task-history.js'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { ForgeLoopRuntime, type AgentLike } from '../src/runtime/service.js'
import { evidenceDir, resolveConfig, type RawCiConfig } from '../src/config.js'
import type {
  AgentOpenRequest,
  AgentRunRequest,
  AgentRunResult,
  AgentSession,
} from '../src/runtime/agent-runner.js'
import { COMMITTED } from '../src/domain/status.js'
import {
  structuredSpecOf,
  structuredPlanOf,
  structuredVerificationOf,
  structuredReviewOf,
  withPromptRequirementSource,
} from './spec-fixture.js'
import {
  arrayFieldOf,
  asyncResult,
  parseJsonRecord,
  recordFieldOf,
  recordOf,
  requireValue,
  stringFieldOf,
} from './support/runtime.js'

const SCENARIO = '需求功能可用'
const CRITERION = '命令输出证明功能可用'
const RULE = '金额必须包含税费'
const EDGE = '输入为空时给出明确错误'
const SMOKE = 'verified ok'

let project = ''
let runtime: ForgeLoopRuntime
let runner: ReturnType<typeof fakeRunner>

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function makeProject(): Promise<string> {
  return asyncResult(() => {
    const dir = mkdtempSync(join(tmpdir(), 'forgeloop-continuous-'))
    git(dir, ['init', '-q'])
    git(dir, ['config', 'user.email', 'test@example.com'])
    git(dir, ['config', 'user.name', 'Test'])
    writeFileSync(join(dir, '.gitignore'), '.forgeloop/\n')
    writeFileSync(join(dir, 'README.md'), 'fixture\n')
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-qm', 'base'])
    return dir
  })
}

function submitReq(source: string): ReturnType<ForgeLoopRuntime['submit']> {
  return runtime.submit({ text: '实现一个可验证的小功能', by: 'owner', source })
}

function reqIdOf(outcome: { data?: unknown }): string {
  return stringFieldOf(requireValue(outcome.data, '需求结果'), 'reqId')
}

function result(request: { role: string; transcriptPath?: string }, text: string): AgentRunResult {
  return {
    status: 'completed',
    text,
    sessionId: `session-fake-${request.role}`,
    reason: '',
    transcriptPath: request.transcriptPath ?? '',
    durationMs: 1,
    toolCalls: [],
  }
}

const ANALYSIS = structuredSpecOf({
  goal: '实现一个可验证的小功能',
  scenarios: [SCENARIO],
  business_rules: [RULE],
  exceptions: [EDGE],
  acceptance_criteria: [CRITERION],
  clarifications: [],
})

/** 自验门禁用：只有第二次研发回合写入 docs/ready 才通过，用来证明自验失败在同一会话修。 */
const GATED_TEST_COMMAND = [
  'node',
  '-e',
  "process.exit(require('fs').existsSync('docs/ready') ? 0 : 1)",
]

function planText(gated = false): string {
  const first = gated ? GATED_TEST_COMMAND : ['node', '-e', 'process.exit(0)']
  return structuredPlanOf({
    tasks: [
      {
        task_id: 'a',
        goal: '实现功能 A',
        files: ['docs/a.md'],
        acceptance: CRITERION,
        test_command: first,
      },
      {
        task_id: 'b',
        goal: '实现功能 B',
        files: ['docs/b.md'],
        depends_on: ['a'],
        acceptance: CRITERION,
        test_command: ['node', '-e', 'process.exit(0)'],
      },
    ],
  })
}

const BUSINESS_REVIEW = structuredReviewOf({
  verdict: 'pass',
  summary: '业务场景通过',
  findings: [],
  blocking: [],
  scenarios: [
    { scenario: SCENARIO, status: 'pass', evidence: SMOKE, commands: ['smoke', 'smoke-negative'] },
  ],
  acceptance: [
    {
      criterion: CRITERION,
      status: 'pass',
      evidence: SMOKE,
      commands: ['smoke', 'smoke-negative'],
    },
  ],
  business_rules: [
    { rule: RULE, status: 'pass', evidence: SMOKE, commands: ['smoke', 'smoke-negative'] },
  ],
  exceptions: [
    { exception: EDGE, status: 'pass', evidence: SMOKE, commands: ['smoke', 'smoke-negative'] },
  ],
})

function verificationSmokeArgv(fail: boolean, outside: boolean): string[] {
  const faultCheck =
    "const fs=require('node:fs');if(fs.existsSync('verification-fault.txt')){console.error('target rule broken: fault injected');process.exit(1)}"
  const repaired = `${faultCheck}const t=fs.existsSync('docs/a.md')?fs.readFileSync('docs/a.md','utf8'):'';if(t.startsWith('fixed')){console.log('verified ok');process.exit(0)}console.error('AssertionError: expected fixed content, got broken');process.exit(1)`
  return outside
    ? [
        'node',
        '-e',
        `${faultCheck}fs.mkdirSync('docs',{recursive:true});fs.writeFileSync('docs/outside.md','outside');`,
      ]
    : ['node', '-e', fail ? repaired : `${faultCheck}console.log('${SMOKE}')`]
}

function verificationPlan(
  fail = false,
  outside = false,
  failureClosures?: readonly {
    argv: readonly string[]
    reason: string
    replacement_label: string
  }[],
  script?: string,
): string {
  const missingDocument =
    "if (!require('node:fs').existsSync('docs/absent-control.md')) {console.error('DOCUMENT_MISSING');process.exitCode=1}"
  const argv = script !== undefined ? ['node', script] : verificationSmokeArgv(fail, outside)
  return structuredVerificationOf({
    ...(failureClosures ? { failure_closures: failureClosures } : {}),
    scenarios: [
      {
        scenario: SCENARIO,
        acceptance_criterion: CRITERION,
        method: `运行冒烟命令并核对输出；业务规则：${RULE}；异常与边界：${EDGE}`,
        required: true,
        checks: [
          {
            label: 'smoke',
            argv,
            ...(outside ? {} : { expected_output: SMOKE }),
          },
          {
            label: 'smoke-negative',
            argv: ['node', '-e', missingDocument],
            expected_output: 'DOCUMENT_MISSING',
            expect_failure: true,
          },
        ],
      },
    ],
  })
}

const LANGUAGE_VIOLATION_PLAN = JSON.stringify({
  technical_solution: { summary: '方案', approach: ['步骤'], risks: [] },
  tasks: [
    {
      task_id: 'a',
      goal: '实现 A',
      files: ['src/forgeloop/app.py'],
      acceptance: CRITERION,
      test_command: ['node', '-e', 'process.exit(0)'],
    },
    {
      task_id: 'b',
      goal: '实现 B',
      files: ['docs/b.md'],
      acceptance: CRITERION,
      test_command: ['node', '-e', 'process.exit(0)'],
      depends_on: ['a'],
    },
  ],
})

const CLARIFICATION_REVIEW = JSON.stringify({
  mode: 'independent',
  risk: 'unknown',
  white_box: [],
  black_box: [],
  red_green: {
    required: false,
    failing_before: false,
    passing_after: false,
    evidence: '',
  },
  reason: '业务预期无法确认',
  needs_clarification: {
    question: '是否必须支持离线模式？',
    context: '现有说明没有可核对依据。',
  },
})

const BLOCKED_REVIEW = structuredReviewOf({
  verdict: 'block',
  summary: '业务不通过',
  findings: [],
  blocking: ['业务结果不符合预期'],
  scenarios: [{ scenario: SCENARIO, status: 'fail', evidence: SMOKE, commands: ['smoke'] }],
  acceptance: [{ criterion: CRITERION, status: 'fail', evidence: SMOKE, commands: ['smoke'] }],
})

const PASSING_REVIEW = JSON.stringify({
  verdict: 'pass',
  summary: '看起来通过',
  findings: [],
  blocking: [],
  scenarios: [],
  acceptance: [],
})

interface FakeRunner extends AgentLike {
  readonly open: NonNullable<AgentLike['open']>
  readonly closedRoles: string[]
  readonly roleTrace: string[]
  readonly devPrompts: string[]
  readonly devWorkspaces: string[]
}

interface FakeRunnerOptions {
  failFirstVerification?: boolean
  verifyMode?: 'malformed' | 'outside' | 'business-malformed'
  repairNoChange?: boolean
  devTimeout?: boolean
  devTimeoutAfterEdit?: boolean
  devAborted?: boolean
  badPlanFirst?: boolean
  languageViolationFirst?: boolean
  verifyError?: boolean
  verifyAborted?: boolean
  script?: 'present' | 'missing'
  businessError?: boolean
  planTimeout?: boolean
  planError?: boolean
  planAborted?: boolean
  repairTimeout?: boolean
  devNoChange?: boolean
  businessIncomplete?: boolean
  businessBlock?: boolean
  onBusinessReview?: () => void
  clarification?: boolean
  devExtraFile?: string
  orchestratorSessionId?: () => string | null
  resumeFails?: boolean
  selfTestGate?: boolean
}

interface FakeRunnerState {
  verifications: number
  plans: number
  devAttempts: number
  readonly closed: string[]
  readonly roleTrace: string[]
  readonly devPrompts: string[]
  readonly devWorkspaces: string[]
}

type FakeReply = (
  text: string,
  status?: AgentRunResult['status'],
  reason?: string,
) => AgentRunResult

interface FakeTurnContext {
  readonly request: AgentOpenRequest
  readonly turn: { prompt: string; transcriptPath: string }
  readonly options: FakeRunnerOptions
  readonly state: FakeRunnerState
  readonly reply: FakeReply
}

function turnResult(
  transcriptPath: string,
  sessionId: string,
  status: AgentRunResult['status'],
  reason: string,
): AgentRunResult {
  return { status, text: '', sessionId, reason, transcriptPath, durationMs: 1, toolCalls: [] }
}

function fakeReply(role: string, transcriptPath: string): FakeReply {
  return (text, status = 'completed', reason = '') => ({
    status,
    text,
    sessionId: `session-fl-${role}-test`,
    reason,
    transcriptPath,
    durationMs: 1,
    toolCalls: [],
  })
}

function taskIdOf(prompt: string): string {
  return /当前任务：(.+)/.exec(prompt)?.[1]?.trim() ?? 'a'
}

function answerVerifyPlan(context: FakeTurnContext): AgentRunResult {
  const { options, reply, state } = context
  if (options.verifyError === true) return reply('', 'error', 'model unavailable')
  if (options.verifyAborted === true) return reply('', 'aborted', 'verify aborted')
  if (options.script) {
    return reply(verificationPlan(false, false, undefined, 'verification/check.cjs'))
  }
  state.verifications += 1
  const failing = options.failFirstVerification === true && state.verifications === 1
  const failureClosures = [
    {
      argv: verificationSmokeArgv(true, options.verifyMode === 'outside'),
      reason: '上一轮验证失败，本轮改写检查脚本并改跑冒烟检查',
      replacement_label: 'smoke',
    },
  ]
  return reply(
    options.verifyMode === 'malformed'
      ? 'not json'
      : verificationPlan(failing, options.verifyMode === 'outside', failureClosures),
  )
}

function devPlanResult(
  request: { role: string; transcriptPath: string },
  options: FakeRunnerOptions,
  state: FakeRunnerState,
): AgentRunResult {
  const transcriptPath = request.transcriptPath
  if (options.planAborted === true) {
    return turnResult(transcriptPath, 'plan-aborted', 'aborted', 'plan aborted')
  }
  if (options.planError === true) {
    return turnResult(transcriptPath, 'plan-error', 'error', 'plan model error')
  }
  if (options.planTimeout === true) {
    return turnResult(transcriptPath, 'plan-timeout', 'timeout', 'plan timeout')
  }
  state.plans += 1
  if (options.badPlanFirst === true && state.plans === 1) {
    return result(
      { role: request.role, transcriptPath },
      JSON.stringify({ tasks: [{ task_id: 'a' }] }),
    )
  }
  if (options.languageViolationFirst === true && state.plans === 1) {
    return result({ role: request.role, transcriptPath }, LANGUAGE_VIOLATION_PLAN)
  }
  return result({ role: request.role, transcriptPath }, planText(options.selfTestGate === true))
}

function answerDevPlan(context: FakeTurnContext): AgentRunResult {
  const { request, turn } = context
  return devPlanResult(
    { role: request.role, transcriptPath: turn.transcriptPath },
    context.options,
    context.state,
  )
}

function answerDevTask(context: FakeTurnContext): AgentRunResult {
  const { options, request, state, turn } = context
  const transcriptPath = turn.transcriptPath
  const role = request.role
  if (options.devAborted === true) {
    return turnResult(transcriptPath, 'dev-aborted', 'aborted', 'aborted')
  }
  if (options.devTimeoutAfterEdit === true) {
    const taskId = taskIdOf(turn.prompt)
    mkdirSync(join(request.cwd, 'docs'), { recursive: true })
    writeFileSync(join(request.cwd, `docs/${taskId}.md`), `partial ${Date.now()}\n`)
    return turnResult(transcriptPath, 'dev-timeout-after-edit', 'timeout', 'timeout')
  }
  if (options.devTimeout === true) {
    return turnResult(transcriptPath, 'dev-timeout', 'timeout', 'timeout')
  }
  if (options.devNoChange === true) {
    return result({ role, transcriptPath }, 'no change')
  }
  if (options.clarification === true) {
    return result({ role, transcriptPath }, CLARIFICATION_REVIEW)
  }
  const taskId = taskIdOf(turn.prompt)
  state.devAttempts += 1
  state.devPrompts.push(turn.prompt)
  state.devWorkspaces.push(request.cwd)
  mkdirSync(join(request.cwd, 'docs'), { recursive: true })
  writeFileSync(join(request.cwd, `docs/${taskId}.md`), `content ${Date.now()}\n`)
  if (options.devExtraFile !== undefined && options.devExtraFile !== '') {
    mkdirSync(join(request.cwd, options.devExtraFile, '..'), { recursive: true })
    writeFileSync(join(request.cwd, options.devExtraFile), 'outside\n')
  }
  if (options.selfTestGate === true && state.devAttempts >= 2) {
    writeFileSync(join(request.cwd, 'docs/ready'), 'ready\n')
  }
  return result({ role, transcriptPath }, 'done')
}

function answerDevRepair(context: FakeTurnContext): AgentRunResult {
  const { options, request, state, turn } = context
  const transcriptPath = turn.transcriptPath
  const role = request.role
  state.devPrompts.push(turn.prompt)
  if (options.repairTimeout === true) {
    return turnResult(transcriptPath, 'repair-timeout', 'timeout', 'repair timeout')
  }
  if (options.repairNoChange === true) {
    return result({ role, transcriptPath }, 'no change')
  }
  writeFileSync(join(request.cwd, 'docs/a.md'), `fixed ${Date.now()}\n`)
  return result({ role, transcriptPath }, 'fixed')
}

function answerBusinessReview(context: FakeTurnContext): AgentRunResult {
  const { options, reply } = context
  options.onBusinessReview?.()
  if (options.businessError === true) return reply('', 'error', 'business model unavailable')
  if (options.businessBlock === true) return reply(BLOCKED_REVIEW)
  if (options.businessIncomplete === true) return reply(PASSING_REVIEW)
  return reply(options.verifyMode === 'business-malformed' ? 'not json' : BUSINESS_REVIEW)
}

function prepareScript(context: FakeTurnContext): AgentRunResult {
  if (context.options.script === 'present') {
    const reqId = requireValue(/需求身份：(\S+)/.exec(context.turn.prompt)?.[1])
    const outcome = runtime.verificationTool.writeMaterial(
      reqId,
      {
        path: 'verification/check.cjs',
        content: `if (!require('node:fs').existsSync('docs/a.md')) process.exit(1); console.log('${SMOKE}')`,
      },
      { sessionId: 'session-fl-verify-test' },
    )
    if (!outcome.ok) throw new Error(outcome.text)
  }
  return context.reply('{"summary":"所有检查都已通过"}')
}

function answerTurn(context: FakeTurnContext): AgentRunResult | null {
  const { request, turn } = context
  if (request.role === 'verify' && turn.prompt.includes('现在只依据需求说明')) {
    return answerVerifyPlan(context)
  }
  if (request.role === 'verify' && turn.prompt.includes('只准备测试材料')) {
    return prepareScript(context)
  }
  if (request.role === 'dev' && turn.prompt.includes('技术方案与研发任务拆解')) {
    return answerDevPlan(context)
  }
  if (request.role === 'dev' && turn.prompt.includes('当前任务：')) {
    return answerDevTask(context)
  }
  if (request.role === 'dev' && turn.prompt.includes('发现缺陷')) {
    return answerDevRepair(context)
  }
  if (request.role === 'verify' && turn.prompt.includes('业务验收')) {
    return answerBusinessReview(context)
  }
  return null
}

function fakeSession(
  request: AgentOpenRequest,
  options: FakeRunnerOptions,
  state: FakeRunnerState,
): AgentSession {
  return {
    sessionId: `session-fl-${request.role}-test`,
    send(turn: { prompt: string; transcriptPath: string }): Promise<AgentRunResult> {
      return asyncResult(() => {
        state.roleTrace.push(request.role)
        const reply = fakeReply(request.role, turn.transcriptPath)
        const outcome = answerTurn({ request, turn, options, state, reply })
        return outcome ?? reply('')
      })
    },
    close() {
      return asyncResult(() => {
        state.closed.push(request.role)
      })
    },
  }
}

function singleTurnResult(
  request: AgentRunRequest,
  options: FakeRunnerOptions,
  state: FakeRunnerState,
): AgentRunResult {
  if (request.role === 'orchestrator') {
    return result(
      request,
      JSON.stringify({
        session_id: options.orchestratorSessionId?.() ?? null,
        reason: 'test route',
      }),
    )
  }
  if (request.role === 'product') {
    return result(request, withPromptRequirementSource(request.prompt, ANALYSIS))
  }
  if (request.role === 'dev' && request.prompt.includes('技术方案与研发任务拆解')) {
    return devPlanResult(request, options, state)
  }
  throw new Error(`unexpected single-turn role ${request.role}`)
}

function fakeRunner(options: FakeRunnerOptions = {}): FakeRunner {
  const state: FakeRunnerState = {
    verifications: 0,
    plans: 0,
    devAttempts: 0,
    closed: [],
    roleTrace: [],
    devPrompts: [],
    devWorkspaces: [],
  }
  return {
    run(request) {
      return asyncResult(() => singleTurnResult(request, options, state))
    },
    open(request) {
      return asyncResult(() => fakeSession(request, options, state))
    },
    resume(request) {
      return asyncResult(() => {
        if (options.resumeFails === true) throw new Error('session not found on host')
        return fakeSession(
          {
            role: request.role,
            cwd: request.cwd ?? '',
            permission: request.permission,
            ...(request.tools ? { tools: request.tools } : {}),
          },
          options,
          state,
        )
      })
    },
    closedRoles: state.closed,
    roleTrace: state.roleTrace,
    devPrompts: state.devPrompts,
    devWorkspaces: state.devWorkspaces,
  }
}

function verificationSpy(
  base: FakeRunner,
  openRequests: AgentOpenRequest[],
  turns: Array<{ prompt: string; sessionId: string }>,
): AgentLike {
  return {
    run(request) {
      return asyncResult(() => {
        return base.run(request)
      })
    },
    async open(request) {
      if (request.role === 'verify') openRequests.push(request)
      const session = await base.open(request)
      if (request.role !== 'verify') return session
      return {
        sessionId: session.sessionId,
        async send(turn) {
          turns.push({ prompt: turn.prompt, sessionId: session.sessionId })
          // 真实会话把本轮结果归属到自己的会话；测试替身显式对齐。
          const outcome = await session.send(turn)
          return { ...outcome, sessionId: session.sessionId }
        },
        async close() {
          await session.close()
        },
      }
    },
  }
}

function expectVerificationPrompts(turns: Array<{ prompt: string; sessionId: string }>): void {
  expect(turns).toHaveLength(2)
  const planTurn = requireValue(turns[0])
  expect(planTurn.prompt).toContain(SCENARIO)
  expect(planTurn.prompt).toContain(CRITERION)
  expect(planTurn.prompt).toContain(RULE)
  expect(planTurn.prompt).toContain(EDGE)
  expect(planTurn.prompt).toContain('实现功能 A')
  expect(planTurn.prompt).not.toMatch(/diff --git|candidate\.diff|docs\/a\.md/)

  const reviewTurn = requireValue(turns[1])
  expect(reviewTurn.prompt).toContain('业务验收')
  expect(reviewTurn.prompt).toContain(SMOKE)
  expect(reviewTurn.prompt).toContain(RULE)
  expect(reviewTurn.prompt).toContain(EDGE)
  expect(reviewTurn.prompt).not.toContain('diff --git')
  expect(reviewTurn.prompt).not.toContain('content ')
  expect(new Set(turns.map((turn) => turn.sessionId))).toEqual(new Set(['session-fl-verify-test']))
}

function boundWorkspace(reqId: string, requirementVersion = 1): string {
  const binding = runtime.repo.requirementDevSession(reqId, requirementVersion)
  if (!binding) throw new Error(`需求 ${reqId} 没有研发会话绑定`)
  return binding.workspace
}

function boundSessionId(reqId: string, requirementVersion = 1): string {
  const binding = runtime.repo.requirementDevSession(reqId, requirementVersion)
  if (!binding) throw new Error(`需求 ${reqId} 没有研发会话绑定`)
  return binding.sessionId
}

function makeRuntime(
  runner: AgentLike,
  autonomy: {
    ci?: RawCiConfig
    allowCodeCommit?: boolean
    commitCheckCommand?: string[]
    failureRoundsPerGrant?: number
    activeRoots?: string[]
    architectureGovernance?: { checkerPath: string; policySha256: string; checkerSha256: string }
  } = {},
): ForgeLoopRuntime {
  const config = resolveConfig(
    {
      project: 'demo',
      projectPath: project,
      recordsRoot: join(project, '.forgeloop'),
      owner: 'owner',
      pollSeconds: 1,
      autoAdvance: true,
      ...(autonomy.ci ? { ci: autonomy.ci } : {}),
      agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
      formalTestTimeoutSeconds: 30,
      maxTaskAttempts: 2,
      // 这里的用例覆盖“限制生效时如何阻断”；默认不限的行为由 unlimited-execution.test.ts 覆盖。
      maxVerificationAttempts: 3,
      failureRoundsPerGrant: autonomy.failureRoundsPerGrant ?? 3,
      ...(autonomy.activeRoots ? { activeRoots: autonomy.activeRoots } : {}),
      ...(autonomy.architectureGovernance
        ? { architectureGovernance: autonomy.architectureGovernance }
        : {}),
      autonomy: {
        enabled: true,
        allowCodeCommit: autonomy.allowCodeCommit ?? true,
        commitCheckCommand: autonomy.commitCheckCommand ?? [
          'node',
          '-e',
          'console.log("full-suite")',
        ],
      },
    },
    project,
  )
  return new ForgeLoopRuntime({ ctx: {}, config, runner })
}

async function runNext(reqId: string, action: string) {
  const claimed = runtime.repo.claimNextRequest('test-owner', new Date().toISOString())
  expect(claimed).not.toBeNull()
  expect(requireValue(claimed).reqId).toBe(reqId)
  expect(requireValue(claimed).action).toBe(action)
  const outcome = await runtime.executeRequest(requireValue(claimed), new AbortController().signal)
  runtime.repo.resolveRequest(
    requireValue(claimed).requestId,
    outcome.state,
    outcome.detail,
    new Date().toISOString(),
  )
  return outcome
}

beforeEach(async () => {
  // 故障注入只由用例显式开启，避免宿主进程的外部环境变量污染临时夹具。
  delete process.env['FORGELOOP_FAULT_INJECT']
  project = await makeProject()
  runner = fakeRunner()
  runtime = makeRuntime(runner)
})

afterEach(() => {
  runtime.close()
  rmSync(project, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function fixtureArchitecture(trusted: string) {
  const checkerPath = join(trusted, 'scripts/ts/contracts.mjs')
  const policyText = '{"layers":[{"name":"governed-domain"}]}'
  const policySha256 = createHash('sha256').update(policyText).digest('hex')
  const checkerSha256 = 'a'.repeat(64)
  const header = { kind: 'architecture-report', schemaVersion: 1, policySha256, checkerSha256 }
  mkdirSync(join(trusted, 'scripts/ts'), { recursive: true })
  mkdirSync(join(trusted, 'contracts'))
  writeFileSync(join(trusted, 'contracts/architecture.json'), policyText)
  writeFileSync(
    checkerPath,
    [
      "import { readFileSync } from 'node:fs'",
      "import { join } from 'node:path'",
      "const path = join(process.argv.at(-1), 'docs/a.md')",
      "const fixed = readFileSync(path, 'utf8').startsWith('fixed ')",
      "const status = fixed ? 'passed' : 'violations'",
      "const violations = fixed ? [] : [{ message: 'domain-to-runtime' }]",
      "const sourceSha256 = fixed ? '1'.repeat(64) : '2'.repeat(64)",
      'console.log(JSON.stringify({ ...' +
        JSON.stringify(header) +
        ', status, sourceSha256, violations }))',
      'process.exit(fixed ? 0 : 1)',
    ].join('\n'),
  )
  return { checkerPath, policySha256, checkerSha256 }
}

describe('continuous four-Agent flow', { timeout: 600_000 }, () => {
  it('takes one trusted requirement from product analysis to a controlled commit without human approvals', async () => {
    const submitted = submitReq('dsh-session:sess-1:msg-1')
    expect(submitted.ok, submitted.message).toBe(true)
    const reqId = reqIdOf(submitted)

    const analysis = await runNext(reqId, 'analyze')
    expect(analysis.state).toBe('done')
    expect(runtime.repo.latestAdmission(reqId)?.decision).toBe('admit')
    expect(runtime.repo.planApproval(reqId, 1)).toBeNull()
    expect(runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())).toContain(reqId)

    const advance = await runNext(reqId, 'advance')
    expect(advance.state, advance.detail).toBe('done')
    expect(runtime.repo.getRequirement(reqId)?.status).toBe(COMMITTED)
    expect(runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())).not.toContain(
      reqId,
    )
    expect(runtime.repo.taskArtifacts(reqId, 1).map((artifact) => artifact.taskId)).toEqual([
      'a',
      'b',
    ])

    const commit = runtime.repo.latestCommit(reqId)
    expect(commit).not.toBeNull()
    expect(commit?.files).toEqual(['docs/a.md', 'docs/b.md'])
    const committed = git(project, [
      'show',
      '--name-only',
      '--pretty=format:',
      requireValue(commit).commitSha,
    ])
      .split('\n')
      .filter(Boolean)
    expect(committed.sort()).toEqual(['docs/a.md', 'docs/b.md'])
    expect(git(project, ['status', '--porcelain'])).toBe('')

    // 准入需求不需要任务包批准；所有者在交付后显式验收，部署门禁依赖这条记录。
    const accepted = runtime.accept({ reqId, by: 'owner', source: 'test:accept' })
    expect(accepted.ok, accepted.message).toBe(true)
    expect(runtime.repo.acceptance(reqId)['accepted_at']).not.toBe('')

    // 研发会话不因需求结束而销毁，只回到空闲并留下与会话 ID 关联的总结；测试会话验完即关。
    expect(runner.closedRoles).not.toContain('dev')
    expect(runner.closedRoles).toContain('verify')
    const sessionId = boundSessionId(reqId)
    expect(runtime.repo.devSession(sessionId)?.state).toBe('idle')
    expect(runtime.repo.latestDevSessionSummary(sessionId)?.reqId).toBe(reqId)
  })

  it('uses only planning and business review turns for registered commands without materials', async () => {
    const openRequests: AgentOpenRequest[] = []
    const turns: Array<{ prompt: string; sessionId: string }> = []
    const base = fakeRunner()
    const spying = verificationSpy(base, openRequests, turns)
    runtime.close()
    runtime = makeRuntime(spying)
    const submitted = submitReq('dsh-session:sess-split:msg-1')
    const reqId = reqIdOf(submitted)

    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    expect(advance.state, advance.detail).toBe('done')

    expect(openRequests).toHaveLength(1)
    const openRequest = requireValue(openRequests[0])
    expect(openRequest.tools).toBeUndefined()
    expect(openRequest.allowTools).toEqual([
      'forgeloop_run_verification_check',
      'forgeloop_write_verification_material',
      'forgeloop_read_verification_evidence',
    ])
    expect(openRequest.cwd).toBe(project)

    expectVerificationPrompts(turns)

    const verification = requireValue(runtime.repo.verification(reqId, 1))
    const business = requireValue(runtime.repo.businessReview(reqId, 1))
    expect(verification.sessionId).toBe('session-fl-verify-test')
    expect(business.sessionId).toBe(verification.sessionId)
    expect(business.reportJson).toContain(RULE)
    expect(business.reportJson).toContain(EDGE)

    const report = parseJsonRecord(readFileSync(verification.reportPath, 'utf8'), '验证报告')
    const plan = recordFieldOf(report, 'verificationPlan')
    const firstScenario = recordOf(arrayFieldOf(plan, 'scenarios')[0], '测试场景')
    const firstCheck = recordOf(arrayFieldOf(firstScenario, 'checks')[0], '测试检查')
    expect(stringFieldOf(firstCheck, 'label')).toBe('smoke')
    expect(arrayFieldOf(report, 'commands')).toMatchObject([
      { label: 'smoke', exitCode: 0 },
      { label: 'smoke-negative', exitCode: 1 },
    ])
    expect(stringFieldOf(recordFieldOf(report, 'environment'), 'nodeVersion')).toBe(process.version)
    expect(arrayFieldOf(recordFieldOf(report, 'candidateIntegrity'), 'allowedPaths')).toEqual([
      'verification/',
    ])
  })

  it.each(['functional', 'architecture'])(
    'repairs the %s defect before committing a new candidate',
    async (kind) => {
      const trusted = mkdtempSync(join(tmpdir(), 'forgeloop-architecture-checker-'))
      try {
        const agent = fakeRunner({ failFirstVerification: kind === 'functional' })
        const settings =
          kind === 'architecture' ? { architectureGovernance: fixtureArchitecture(trusted) } : {}
        runtime.close()
        runtime = makeRuntime(agent, settings)
        const reqId = reqIdOf(
          runtime.submit({
            text: '实现一个需要修复的小功能',
            by: 'owner',
            source: 'dsh-session:sess-2:msg-1',
          }),
        )
        await runNext(reqId, 'analyze')
        runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
        const advance = await runNext(reqId, 'advance')
        expect(advance.state, advance.detail).toBe('done')
        expect(runtime.repo.getRequirement(reqId)?.status).toBe(COMMITTED)
        expect(runtime.repo.codeCandidates(reqId, 1)).toHaveLength(2)
        expect(runtime.repo.taskArtifacts(reqId, 1)).toHaveLength(2)
        expect(runtime.repo.failureRounds(reqId)).toHaveLength(1)
        expect(runtime.repo.failureRounds(reqId)[0]?.stage).toBe('verification')
        expect(agent.devPrompts.some((prompt) => prompt.includes('governed-domain'))).toBe(
          kind === 'architecture',
        )
      } finally {
        rmSync(trusted, { recursive: true, force: true })
      }
    },
  )

  it('blocks a dirty real project instead of mixing other work into the commit', async () => {
    const submitted = submitReq('dsh-session:sess-3:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests()
    // 在研发期间保留一个与本需求无关的在途改动。
    writeFileSync(join(project, 'README.md'), 'unrelated in-flight change\n')
    const advance = await runNext(reqId, 'advance')
    expect(advance.state).toBe('failed')
    expect(advance.detail).toContain('未提交改动')
    expect(runtime.repo.latestCommit(reqId)).toBeNull()
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('blocked')
  })
  it('blocks before commit when code commit is not authorized', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner(), { allowCodeCommit: false })
    const submitted = submitReq('dsh-session:sess-4:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    expect(advance.state).toBe('failed')
    expect(advance.detail).toContain('不允许代码提交')
    expect(runtime.repo.latestCommit(reqId)).toBeNull()
    expect(runtime.repo.codeCandidates(reqId, 1).length).toBeGreaterThan(0)
  })

  it('blocks without committing when the configured commit check fails', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner(), { commitCheckCommand: ['node', '-e', 'process.exit(2)'] })
    const submitted = submitReq('dsh-session:sess-5:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    expect(advance.state).toBe('failed')
    expect(advance.detail).toContain('受控提交未完成')
    expect(runtime.repo.latestCommit(reqId)).toBeNull()
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('blocked')
  })

  it('feeds a failing commit check back to the dev session and commits after the repair', async () => {
    runtime.close()
    const agent = fakeRunner()
    runtime = makeRuntime(agent, {
      commitCheckCommand: [
        'node',
        '-e',
        "const fs=require('node:fs');const t=fs.existsSync('docs/a.md')?fs.readFileSync('docs/a.md','utf8'):'';if(!t.startsWith('fixed')){console.log('noise '.repeat(400));console.error('  x eslint(max-statements): function has too many statements (46). Maximum allowed is 40.');console.error('     ,-[packages/forgeloop/tests/coordinator-stall.test.ts:177:84]');console.error('noise '.repeat(400));process.exit(1)}console.log('commit check ok')",
      ],
    })
    const submitted = submitReq('dsh-session:sess-5b:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const first = await runNext(reqId, 'advance')
    expect(first.state).toBe('failed')
    expect(first.detail).toContain('受控提交未完成')
    const issue = runtime.issues.latestOpen(reqId)
    expect(issue).not.toBeNull()
    expect(issue?.evidence.blocking.join('\n')).toContain('eslint(max-statements)')
    expect(issue?.evidence.blocking.join('\n')).toContain('coordinator-stall.test.ts:177:84')
    expect(issue?.candidateSha256).toBe(
      requireValue(runtime.repo.latestCodeCandidate(reqId, 1)).candidateSha256,
    )
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('blocked')
    expect(runtime.repo.latestCommit(reqId)).toBeNull()

    expect(runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())).toContain(reqId)
    const second = await runNext(reqId, 'advance')
    expect(second.state, second.detail).toBe('done')
    expect(runtime.repo.getRequirement(reqId)?.status).toBe(COMMITTED)
    expect(agent.devPrompts.some((prompt) => prompt.includes('eslint(max-statements)'))).toBe(true)
  })

  it('records a verifiable failure when the verification agent produces no usable plan', async () => {
    const base = fakeRunner()
    const silent: AgentLike = {
      run(request) {
        return asyncResult(() => {
          return base.run(request)
        })
      },
      async open(request) {
        const session = await base.open(request)
        if (request.role !== 'verify') return session
        return {
          sessionId: session.sessionId,
          send(turn) {
            return asyncResult(() => {
              // 测试方案阶段拿不到可解析的方案：程序按畸形方案阻断，而不是先执行再猜。
              return {
                status: 'completed',
                text: '{}',
                sessionId: session.sessionId,
                reason: '',
                transcriptPath: turn.transcriptPath,
                durationMs: 1,
                toolCalls: [],
              }
            })
          },
          async close() {
            await session.close()
          },
        }
      },
    }
    runtime.close()
    runtime = makeRuntime(silent)
    const submitted = submitReq('dsh-session:sess-6:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    expect(advance.state).toBe('failed')
    expect(advance.detail).toContain('测试方案')
    expect(runtime.repo.failureRounds(reqId).length).toBeGreaterThan(0)
  })

  it('does not admit a requirement that still has clarification questions', async () => {
    const base = fakeRunner()
    const asking: AgentLike = {
      run(request) {
        return asyncResult(() => {
          return result(
            request,
            JSON.stringify({
              goal: '需要澄清',
              scenarios: [SCENARIO],
              acceptance_criteria: [CRITERION],
              clarifications: ['目标用户是谁？'],
            }),
          )
        })
      },
      open(request) {
        return asyncResult(() => {
          return base.open(request)
        })
      },
    }
    runtime.close()
    runtime = makeRuntime(asking)
    const submitted = runtime.submit({
      text: '一个还有歧义的需求',
      by: 'owner',
      source: 'dsh-session:sess-7:msg-1',
    })
    const reqId = reqIdOf(submitted)
    const analysis = await runNext(reqId, 'analyze')
    expect(analysis.state).toBe('done')
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('awaiting_clarification')
    expect(runtime.repo.latestAdmission(reqId)).toBeNull()
    expect(runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())).not.toContain(
      reqId,
    )
  })
})

describe('continuous four-Agent flow', () => {
  it('blocks when the development turn times out and keeps the workspace for recovery', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner({ devTimeout: true }))
    const submitted = submitReq('dsh-session:sess-8:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    expect(advance.state).toBe('failed')
    expect(advance.detail).toContain('现场保留')
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('blocked')
  })

  it('blocks when verification materials are malformed or modify outside verification', async () => {
    const verifierModes: readonly ('malformed' | 'outside')[] = ['malformed', 'outside']
    for (const mode of verifierModes) {
      runtime.close()
      runtime = makeRuntime(fakeRunner({ verifyMode: mode }))
      const submitted = submitReq(`dsh-session:sess-${mode}:msg-1`)
      const reqId = reqIdOf(submitted)
      await runNext(reqId, 'analyze')
      runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
      const advance = await runNext(reqId, 'advance')
      expect(advance.state).toBe('failed')
      expect(advance.detail).toMatch(/测试方案|测试命令修改了固定候选|业务终审/)
    }
  })

  it('blocks when business acceptance is malformed', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner({ verifyMode: 'business-malformed' }))
    const submitted = submitReq('dsh-session:sess-9:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    expect(advance.state).toBe('failed')
    expect(advance.detail).toContain('业务验收材料畸形')
  })

  it('repairs a verification failure without waiting for a new grant', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner({ failFirstVerification: true }), {
      failureRoundsPerGrant: 1,
    })
    const submitted = submitReq('dsh-session:sess-1:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests()
    const first = await runNext(reqId, 'advance')
    expect(first.state, first.detail).toBe('done')
    expect(runtime.repo.getRequirement(reqId)?.status).toBe(COMMITTED)
  })

  it('stops after a repair round that produces no changes', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner({ failFirstVerification: true, repairNoChange: true }))
    const submitted = submitReq('dsh-session:sess-10:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    expect(advance.state).toBe('failed')
    expect(advance.detail).toContain('定向修复未完成')
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('blocked')
  })

  it('retries an invalid plan in the same development session', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner({ badPlanFirst: true }))
    const submitted = submitReq('dsh-session:sess-11:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    expect(advance.state, advance.detail).toBe('done')
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('committed')
  })

  it('reuses the persisted development workspace after an interrupted task', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner({ devTimeout: true }))
    const submitted = submitReq('dsh-session:sess-12:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests()
    expect((await runNext(reqId, 'advance')).state).toBe('failed')
    const sessionId = boundSessionId(reqId)
    const workspace = boundWorkspace(reqId)
    mkdirSync(join(workspace, 'docs'), { recursive: true })
    writeFileSync(join(workspace, 'docs', 'continued.txt'), 'continued\n')
    runtime.close()
    runtime = makeRuntime(fakeRunner())
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    expect(advance.state, advance.detail).toBe('done')
    expect(boundSessionId(reqId)).toBe(sessionId)
    expect(
      git(project, [
        'show',
        '--name-only',
        '--pretty=format:',
        requireValue(runtime.repo.latestCommit(reqId)).commitSha,
      ]),
    ).toContain('docs/continued.txt')
  })

  it('writes a session summary bound to the session and requirement', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner())
    const submitted = submitReq('dsh-session:sess-13:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    expect(advance.state, advance.detail).toBe('done')
    const sessionId = boundSessionId(reqId)
    const summaries = runtime.repo.devSessionSummaries(sessionId)
    expect(summaries).toHaveLength(1)
    expect(summaries[0]?.reqId).toBe(reqId)
    expect(summaries[0]?.summaryPath).toContain(sessionId)
    expect(existsSync(requireValue(summaries[0]).summaryPath)).toBe(true)
    expect(runtime.repo.devSession(sessionId)).toMatchObject({
      state: 'idle',
      lastReqId: reqId,
    })
  })

  it('records a stopped development turn without leaving the task running', async () => {
    const submitted = submitReq('dsh-session:sess-14:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests()
    const claimed = requireValue(
      runtime.repo.claimNextRequest('test-owner', new Date().toISOString()),
    )
    const controller = new AbortController()
    controller.abort()
    const outcome = await runtime.executeRequest(claimed, controller.signal)
    runtime.repo.resolveRequest(
      claimed.requestId,
      outcome.state,
      outcome.detail,
      new Date().toISOString(),
    )
    expect(outcome.state).toBe('failed')
    expect(outcome.detail).toContain('停止请求')
    expect(runtime.repo.taskRuns(reqId, 1).every((run) => run.state !== 'running')).toBe(true)
  })

  it('saves an undelivered diff when the development turn times out', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner({ devTimeoutAfterEdit: true }))
    const submitted = submitReq('dsh-session:sess-13b:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    expect(advance.state).toBe('failed')
    const taskDir = evidenceDir(runtime.config, reqId, 1, 'a')
    const diffPath = join(taskDir, 'checkpoint-a1.diff')
    expect(existsSync(diffPath)).toBe(true)
    expect(readFileSync(diffPath, 'utf8')).toContain('docs/a.md')
    expect(existsSync(join(taskDir, 'checkpoint-a1.json'))).toBe(true)
  })

  it('blocks when the verification model itself fails', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner({ verifyError: true }))
    const submitted = submitReq('dsh-session:sess-15:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    expect(advance.state).toBe('failed')
    expect(advance.detail).toContain('model unavailable')
    expect(runtime.repo.failureRounds(reqId).length).toBeGreaterThan(0)
  })

  it('prepares a missing script once and judges both commands without asking the agent to run them', async () => {
    const turns: Array<{ prompt: string; sessionId: string }> = []
    runtime.close()
    runtime = makeRuntime(verificationSpy(fakeRunner({ script: 'present' }), [], turns))
    const reqId = reqIdOf(submitReq('dsh-session:script:msg-1'))
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    expect(advance.state, advance.detail).toBe('done')
    expect(turns).toHaveLength(3)
    expect(turns[1]?.prompt).toContain('只准备测试材料')
    expect(turns[1]?.prompt).not.toContain('forgeloop_run_verification_check')
    expect(turns[2]?.prompt).toContain(SMOKE)
    const report = parseJsonRecord(requireValue(runtime.repo.verification(reqId, 1)).reportJson)
    expect(arrayFieldOf(report, 'commands')).toMatchObject([
      { label: 'smoke', exitCode: 0 },
      { label: 'smoke-negative', exitCode: 1 },
    ])
  })

  it('blocks a false model success claim when the required test script is missing', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner({ script: 'missing' }))
    const submitted = submitReq('dsh-session:sess-15b:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    expect(advance.state).toBe('failed')
    expect(advance.detail).toContain('验证脚本未创建：verification/check.cjs')
    const attempts = runtime.repo.verificationsFor(reqId)
    expect(attempts).toHaveLength(1)
    expect(attempts[0]?.verdict).toBe('block')
    expect(attempts[0]?.reportJson).toContain('test_error')
    expect(runtime.issues.issuesFor(reqId)).toEqual([])
  })

  it('blocks when the business acceptance model fails', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner({ businessError: true }))
    const submitted = submitReq('dsh-session:sess-16:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    expect(advance.state).toBe('failed')
    expect(advance.detail).toContain('business model unavailable')
  }, 120_000)

  it('rejects a plan that leaves the TypeScript project boundary and retries', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner({ languageViolationFirst: true }))
    const submitted = submitReq('dsh-session:sess-17:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    expect(advance.state, advance.detail).toBe('done')
    const plan = requireValue(runtime.repo.latestTaskPlan(reqId))
    expect(plan.tasks.flatMap((task) => task.files).some((file) => file.endsWith('.py'))).toBe(
      false,
    )
  })
})

describe('continuous four-Agent flow', () => {
  it('records a blocked planning timeout that the auto queue retries after backoff', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner({ planTimeout: true }))
    const submitted = submitReq('dsh-session:sess-18:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    expect(advance.state).toBe('failed')
    expect(advance.detail).toContain('技术方案未形成')
    expect(runtime.repo.failureRounds(reqId).length).toBe(1)
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('blocked')
    expect(runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())).toContain(reqId)
  })

  it('blocks when the repair turn times out', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner({ failFirstVerification: true, repairTimeout: true }))
    const submitted = submitReq('dsh-session:sess-19:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    expect(advance.state).toBe('failed')
    expect(advance.detail).toContain('定向修复未完成')
  })

  it('blocks after repeated development turns that produce no file changes', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner({ devNoChange: true }))
    const submitted = submitReq('dsh-session:sess-20:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    expect(advance.state).toBe('failed')
    expect(advance.detail).toContain('已尝试多次仍未通过自验，末轮未产生改动')
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('blocked')
  })

  it('rejects a business acceptance that skips every required scenario', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner({ businessIncomplete: true }))
    const submitted = submitReq('dsh-session:sess-21:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    expect(advance.state).toBe('failed')
    expect(advance.detail).toContain('测试未通过（undetermined）')
    expect(advance.detail).toContain('未要求研发修改代码')
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('blocked')
  }, 300_000)

  it('blocks when the business acceptance reports a real failure', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner({ businessBlock: true }))
    const submitted = submitReq('dsh-session:sess-22:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    expect(advance.state).toBe('failed')
    expect(advance.detail).toContain('测试未通过（undetermined）')
    expect(advance.detail).toContain('未要求研发修改代码')
  }, 300_000)

  it('does not duplicate an advance request that is already queued', async () => {
    const submitted = submitReq('dsh-session:sess-23:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    expect(
      runtime.requestOperation({
        reqId,
        action: 'advance',
        by: 'owner',
        source: 'dsh-session:sess-fault:msg-1',
      }).ok,
    ).toBe(true)
    expect(runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())).not.toContain(
      reqId,
    )
  })

  it('retries a model error during planning before forming the plan', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner({ planError: true }))
    const submitted = submitReq('dsh-session:sess-24:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    // 规划模型错误会反馈重试；第三次仍无有效方案时阻塞，而不是伪造成功。
    expect(advance.state).toBe('failed')
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('blocked')
  })

  it('auto-requeues an interrupted plan within quota but stops at exhausted quota', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner({ devTimeout: true }))
    const submitted = submitReq('dsh-session:sess-25:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests()
    expect((await runNext(reqId, 'advance')).state).toBe('failed')
    expect(runtime.repo.latestTaskPlan(reqId)).not.toBeNull()
    expect(runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())).toContain(reqId)
    for (let index = 0; index < 3; index += 1) {
      runtime.repo.recordFailureRound(reqId, {
        roundId: `quota-${index}`,
        stage: 'formal_test',
        summary: 'quota',
        occurredAt: new Date().toISOString(),
      })
    }
    expect(runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())).not.toContain(
      reqId,
    )
  })

  it('records an aborted planning turn without creating a plan', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner({ planAborted: true }))
    const submitted = submitReq('dsh-session:sess-26:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    expect(advance.state).toBe('failed')
    expect(advance.detail).toContain('技术方案未形成')
    expect(runtime.repo.latestTaskPlan(reqId)).toBeNull()
  })

  it('blocks when verification is aborted', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner({ verifyAborted: true }))
    const submitted = submitReq('dsh-session:sess-27:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    expect(advance.state).toBe('failed')
    expect(advance.detail).toContain('verify aborted')
  })

  it('rebuilds a workspace whose git metadata disappeared', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner({ devTimeout: true }))
    const submitted = submitReq('dsh-session:sess-28:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests()
    expect((await runNext(reqId, 'advance')).state).toBe('failed')
    const sessionId = boundSessionId(reqId)
    rmSync(join(boundWorkspace(reqId), '.git'), {
      maxRetries: 10,
      retryDelay: 50,
      recursive: true,
      force: true,
    })
    runtime.close()
    runtime = makeRuntime(fakeRunner())
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    expect(advance.state, advance.detail).toBe('done')
    expect(boundSessionId(reqId)).toBe(sessionId)
  })

  it('waits for a busy development session instead of starting another', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner())
    const first = submitReq('dsh-session:sess-29a:msg-1')
    const firstId = reqIdOf(first)
    await runNext(firstId, 'analyze')
    runtime.autoQueueRequests()
    expect((await runNext(firstId, 'advance')).state).toBe('done')
    const sessionId = boundSessionId(firstId)
    const workspace = boundWorkspace(firstId)

    const second = runtime.submit({
      text: '继续完善同一个功能',
      by: 'owner',
      source: 'dsh-session:sess-29b:msg-1',
    })
    const secondId = reqIdOf(second)
    await runNext(secondId, 'analyze')
    const now = new Date().toISOString()
    runtime.repo.bindRequirementDevSession({
      reqId: secondId,
      requirementVersion: 1,
      sessionId,
      workspace,
      selectedBy: 'test',
      reason: '等待忙碌会话',
      now,
    })
    expect(runtime.repo.leaseDevSession(sessionId, 'other-request', now)).toBe(true)

    runtime.autoQueueRequests()
    const waiting = await runNext(secondId, 'advance')
    expect(waiting.state).toBe('done')
    expect(waiting.detail).toContain('等待')
    expect(runtime.repo.getRequirement(secondId)?.status).toBe('awaiting_dev_session')
    expect(runtime.autoQueueRequests()).not.toContain(secondId)

    runtime.repo.releaseDevSession(sessionId, new Date().toISOString())
    expect(runtime.autoQueueRequests()).toContain(secondId)
    const advance = await runNext(secondId, 'advance')
    expect(advance.state, advance.detail).toBe('done')
    expect(boundSessionId(secondId)).toBe(sessionId)
  })

  it('restores delivered task diffs into a fresh workspace before continuing', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner({ failFirstVerification: true, repairNoChange: true }))
    const submitted = submitReq('dsh-session:sess-30:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests()
    expect((await runNext(reqId, 'advance')).state).toBe('failed')
    expect(runtime.repo.taskArtifacts(reqId, 1)).toHaveLength(2)
    const sessionId = boundSessionId(reqId)
    rmSync(boundWorkspace(reqId), { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
    runtime.close()
    runtime = makeRuntime(fakeRunner({ failFirstVerification: true }))
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    expect(advance.state, advance.detail).toBe('done')
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('committed')
    expect(boundSessionId(reqId)).toBe(sessionId)
  })
})

describe('continuous four-Agent flow', () => {
  it('routes a new requirement into the development session chosen by the orchestrator', async () => {
    let routed = ''
    runtime.close()
    runtime = makeRuntime(fakeRunner({ orchestratorSessionId: () => routed || null }))
    const first = submitReq('dsh-session:sess-31a:msg-1')
    const firstId = reqIdOf(first)
    await runNext(firstId, 'analyze')
    runtime.autoQueueRequests()
    expect((await runNext(firstId, 'advance')).state).toBe('done')
    const sessionId = boundSessionId(firstId)
    const workspace = boundWorkspace(firstId)
    routed = sessionId

    const second = runtime.submit({
      text: '在同一个功能上增加一个验收点',
      by: 'owner',
      source: 'dsh-session:sess-31b:msg-1',
    })
    const secondId = reqIdOf(second)
    await runNext(secondId, 'analyze')
    runtime.autoQueueRequests()
    const advance = await runNext(secondId, 'advance')
    expect(advance.state, advance.detail).toBe('done')
    expect(boundSessionId(secondId)).toBe(sessionId)
    expect(boundWorkspace(secondId)).toBe(workspace)
    expect(runtime.repo.requirementDevSession(secondId, 1)?.selectedBy).toBe('orchestrator')
  })

  it('blocks before development when the execution budget is exhausted', async () => {
    const submitted = submitReq('dsh-session:sess-32:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    // 显式设一个已经用尽的 1 秒限额；额度只记录，不再阻断推进。
    runtime.repo.ensureBudget(reqId, 1)
    runtime.repo.chargeBudget(reqId, 1)
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    expect(advance.state, advance.detail).toBe('done')
    expect(runtime.repo.latestTaskPlan(reqId)).not.toBeNull()
  })

  it('records an aborted development turn as blocked without a running task', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner({ devAborted: true }))
    const submitted = submitReq('dsh-session:sess-33:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    expect(advance.state).toBe('failed')
    expect(advance.detail).toContain('被停止')
    expect(runtime.repo.taskRuns(reqId, 1).every((run) => run.state !== 'running')).toBe(true)
  })

  it('does not auto-resume an explicitly stopped requirement until an explicit decision', async () => {
    const submitted = submitReq('dsh-session:sess-stop:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    expect(runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())).toContain(reqId)
    const stopped = runtime.stop({ reqId, by: 'owner', reason: '暂停一下' })
    expect(stopped.ok).toBe(true)
    expect(runtime.repo.activeStop(reqId)?.requestedAt).toBeTruthy()
    expect(runtime.repo.activeStop(reqId)?.settledAt).toBeTruthy()
    expect(runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())).not.toContain(
      reqId,
    )
    expect(runtime.retryDecisionFor(reqId).allowed).toBe(false)
    const resumed = runtime.requestOperation({
      reqId,
      action: 'advance',
      by: 'owner',
      source: 'test-explicit-resume',
    })
    expect(resumed.ok, resumed.message).toBe(true)
    expect(runtime.repo.stop(reqId)?.resumedAt).toBeTruthy()
  })

  it('keeps a stop request open while a claimed request is still winding down', async () => {
    const submitted = submitReq('dsh-session:sess-stop-live:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests()
    const claimed = runtime.repo.claimNextRequest('owner', runtime.now())
    expect(claimed?.reqId).toBe(reqId)
    runtime.stop({ reqId, by: 'owner', reason: '在途时停止' })
    expect(runtime.repo.activeStop(reqId)?.settledAt).toBe('')
    runtime.repo.resolveRequest(requireValue(claimed).requestId, 'failed', 'test', runtime.now())
    runtime.settleStopIfQuiet(reqId)
    expect(runtime.repo.activeStop(reqId)?.settledAt).not.toBe('')
    expect(runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())).not.toContain(
      reqId,
    )
  })

  it('records, settles, resumes and re-records a stop without losing audit fields', () =>
    asyncResult(() => {
      const submitted = submitReq('dsh-session:sess-fault:msg-1')
      const reqId = reqIdOf(submitted)
      runtime.stop({ reqId, by: 'owner', reason: '' })
      expect(runtime.repo.stop(reqId)?.reason).toBe('未说明')
      runtime.repo.markStopSettled(reqId, runtime.now())
      expect(runtime.repo.stop(reqId)?.settledAt).not.toBe('')
      runtime.repo.resumeStop({
        requirementId: reqId,
        resumedBy: 'owner',
        reason: '恢复',
        resumedAt: runtime.now(),
      })
      expect(runtime.repo.activeStop(reqId)).toBeNull()
      runtime.repo.resumeStop({
        requirementId: reqId,
        resumedBy: 'owner',
        reason: '重复恢复',
        resumedAt: runtime.now(),
      })
      runtime.repo.markStopSettled(reqId, runtime.now())
      runtime.repo.recordStop({
        requirementId: reqId,
        requestedBy: 'owner',
        reason: '再次停止',
        requestedAt: runtime.now(),
      })
      expect(runtime.repo.activeStop(reqId)?.resumedAt).toBe('')
      expect(runtime.repo.activeStop(reqId)?.settledAt).toBe('')
    }))

  it('refuses stop on missing or terminal requirements and ignores active requests when scanning', () =>
    asyncResult(() => {
      expect(runtime.stop({ reqId: 'req-missing', by: 'owner', reason: 'x' })).toMatchObject({
        ok: false,
        code: 'not_found',
      })
      const submitted = submitReq('dsh-session:sess-fault:msg-1')
      const reqId = reqIdOf(submitted)
      expect(runtime.cancel({ reqId, by: 'owner', reason: 'test' }).ok).toBe(true)
      expect(runtime.stop({ reqId, by: 'owner', reason: 'x' })).toMatchObject({
        ok: false,
        code: 'terminal',
      })
      expect(runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())).not.toContain(
        reqId,
      )
      const other = runtime.submit({
        text: '另一个需求',
        by: 'owner',
        source: 'dsh-session:sess-fault:msg-1',
      })
      const otherId = reqIdOf(other)
      runtime.requestOperation({
        reqId: otherId,
        action: 'analyze',
        by: 'owner',
        source: 'dsh-session:sess-fault:msg-1',
      })
      expect(runtime.autoQueueRequests()).not.toContain(otherId)
    }))

  it('returns deterministic retry and build errors for missing requirements', async () => {
    expect(runtime.retryDecisionFor('req-missing')).toMatchObject({ allowed: false })
    expect(await runtime.buildCandidate({ reqId: 'req-missing', by: 'owner' })).toMatchObject({
      ok: false,
      code: 'not_found',
    })
    const submitted = runtime.submit({
      text: '一个需求',
      by: 'owner',
      source: 'dsh-session:sess-fault:msg-1',
    })
    const reqId = reqIdOf(submitted)
    runtime.cancel({ reqId, by: 'owner', reason: 'test' })
    expect(runtime.retryDecisionFor(reqId).allowed).toBe(false)
  })

  it('injects an explicitly requested fault once and records its evidence', async () => {
    process.env['FORGELOOP_FAULT_INJECT'] = JSON.stringify({
      file: 'README.md',
      append: '\nfault-injected\n',
    })
    try {
      runtime.close()
      runtime = makeRuntime(fakeRunner())
      const submitted = submitReq('dsh-session:sess-fault:msg-1')
      const reqId = reqIdOf(submitted)
      await runNext(reqId, 'analyze')
      runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
      const advance = await runNext(reqId, 'advance')
      expect(advance.state, advance.detail).toBe('done')
      const marker = join(
        project,
        '.forgeloop/projects/demo/candidates',
        reqId,
        'v1',
        'fault-injection.json',
      )
      expect(existsSync(marker)).toBe(true)
      const record = parseJsonRecord(readFileSync(marker, 'utf8'), '故障注入记录')
      expect(stringFieldOf(record, 'kind')).toBe('isolated-fault-injection')
      expect(stringFieldOf(record, 'file')).toBe('README.md')
    } finally {
      delete process.env['FORGELOOP_FAULT_INJECT']
    }
  })

  it('rejects malformed or ineffective fault specs without creating a candidate', async () => {
    const specs = [
      {},
      { file: '../outside.txt', append: 'x' },
      { file: 'missing.txt', append: 'x' },
      { file: 'README.md', append: '' },
    ]
    for (const spec of specs) {
      process.env['FORGELOOP_FAULT_INJECT'] = JSON.stringify(spec)
      let reqId = ''
      try {
        // 每个 spec 用独立运行时；先关闭上一个，否则 Windows 下 SQLite 句柄
        // 会让 afterEach 的 rmSync 报 EPERM。
        runtime.close()
        runtime = makeRuntime(fakeRunner())
        const submitted = submitReq('dsh-session:sess-fault-bad:msg-1')
        reqId = reqIdOf(submitted)
        await runNext(reqId, 'analyze')
        runtime.autoQueueRequests()
        await expect(runNext(reqId, 'advance')).rejects.toThrow()
        expect(runtime.repo.codeCandidates(reqId, 1)).toHaveLength(0)
      } finally {
        delete process.env['FORGELOOP_FAULT_INJECT']
        // 需求队列按提出时间串行：收口本轮需求，避免它作为在研需求阻塞下一轮新需求。
        if (reqId) runtime.cancel({ reqId, by: 'owner', reason: '故障注入用例隔离' })
      }
    }
  })
})

describe('continuous four-Agent flow', () => {
  it('supports a replacement fault and does not inject it twice', async () => {
    process.env['FORGELOOP_FAULT_INJECT'] = JSON.stringify({
      file: 'README.md',
      replaceFrom: 'fixture',
      replaceTo: 'fault-replaced',
    })
    try {
      // 换新运行时前先关闭旧库句柄：Windows 下未释放的 SQLite 会让 afterEach 清理报 EPERM。
      runtime.close()
      runtime = makeRuntime(fakeRunner())
      const submitted = submitReq('dsh-session:sess-fault-replace:msg-1')
      const reqId = reqIdOf(submitted)
      await runNext(reqId, 'analyze')
      runtime.autoQueueRequests()
      expect((await runNext(reqId, 'advance')).state).toBe('done')
      const candidate = requireValue(runtime.repo.codeCandidates(reqId, 1)[0])
      expect(candidate.diffPath).toBeTruthy()
      const marker = join(
        project,
        '.forgeloop/projects/demo/candidates',
        reqId,
        'v1',
        'fault-injection.json',
      )
      expect(existsSync(marker)).toBe(true)
    } finally {
      delete process.env['FORGELOOP_FAULT_INJECT']
    }
  })
})

/** 造一个“既有研发会话”的工作区：真实 Git 仓库，可按需留下未提交现场。 */
function seedDevSession(sessionId: string, options: { dirty?: boolean } = {}): Promise<string> {
  return asyncResult(() => {
    // 放在被忽略的 .forgeloop/ 下：夹具自身的 Git 仓库不能把真实项目工作树弄脏。
    const workspace = join(project, '.forgeloop/seeded-sessions', sessionId)
    mkdirSync(workspace, { recursive: true })
    git(workspace, ['init', '-q'])
    git(workspace, ['config', 'user.email', 'test@example.com'])
    git(workspace, ['config', 'user.name', 'Test'])
    writeFileSync(join(workspace, 'README.md'), 'session fixture\n')
    git(workspace, ['add', '-A'])
    git(workspace, ['commit', '-qm', 'session base'])
    if (options.dirty === true) writeFileSync(join(workspace, 'leftover.txt'), 'uncommitted\n')
    runtime.repo.upsertDevSession({
      sessionId,
      project: 'demo',
      workspace,
      now: new Date().toISOString(),
    })
    return workspace
  })
}

describe('development session routing failures', () => {
  it('falls back to another candidate when the chosen session cannot be reused', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner({ orchestratorSessionId: () => 'session-dirty' }))
    await seedDevSession('session-clean')
    await seedDevSession('session-dirty', { dirty: true })

    const submitted = runtime.submit({
      text: '在可用研发会话里实现功能',
      by: 'owner',
      source: 'dsh-session:sess-fallback:msg-1',
    })
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')

    expect(advance.state, advance.detail).toBe('done')
    expect(boundSessionId(reqId)).toBe('session-clean')
  })

  it('opens a new session when no candidate can be reused', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner({ orchestratorSessionId: () => 'session-broken' }))
    await seedDevSession('session-broken', { dirty: true })

    const submitted = runtime.submit({
      text: '所有候选都不可用时新建会话',
      by: 'owner',
      source: 'dsh-session:sess-new:msg-1',
    })
    expect(submitted.ok, submitted.message).toBe(true)
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')

    expect(advance.state, advance.detail).toBe('done')
    const sessionId = boundSessionId(reqId)
    expect(sessionId).not.toBe('session-broken')
    expect(sessionId.startsWith('session-fl-dev-')).toBe(true)
    // 旧会话记录与现场保留，只把需求改派到新会话。
    expect(runtime.repo.devSession('session-broken')).not.toBeNull()
  })

  it('keeps self-verification inside the development session', async () => {
    const gated = fakeRunner({ selfTestGate: true })
    runtime.close()
    runtime = makeRuntime(gated)

    const submitted = runtime.submit({
      text: '研发会话自己跑测试并修到通过',
      by: 'owner',
      source: 'dsh-session:sess-self:msg-1',
    })
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')

    expect(advance.state, advance.detail).toBe('done')
    // 自验失败的日志回到同一个研发会话继续修，不换工作区、不新开会话。
    expect(gated.devPrompts.some((prompt) => prompt.includes('研发自验未通过'))).toBe(true)
    expect(new Set(gated.devWorkspaces)).toEqual(new Set([boundWorkspace(reqId)]))
    expect(gated.devWorkspaces.length).toBeGreaterThan(1)
    // 修复在同一次研发里完成：自验失败后的回合仍在同一研发会话与工作区。
    const firstDev = gated.roleTrace.indexOf('dev')
    const secondDev = gated.roleTrace.indexOf('dev', firstDev + 1)
    expect(secondDev).toBeGreaterThan(firstDev)
    expect(gated.roleTrace.indexOf('verify')).toBeGreaterThan(secondDev)
    expect(gated.closedRoles).toContain('verify')
    expect(gated.closedRoles).not.toContain('dev')
  })

  it('recovers with a new session when the host cannot restore the bound one', async () => {
    const first = runtime.submit({
      text: '第一个需求占用研发会话',
      by: 'owner',
      source: 'dsh-session:sess-resume-1:msg-1',
    })
    const firstReq = reqIdOf(first)
    await runNext(firstReq, 'analyze')
    runtime.autoQueueRequests()
    expect((await runNext(firstReq, 'advance')).state).toBe('done')
    const firstSession = boundSessionId(firstReq)
    const firstWorkspace = boundWorkspace(firstReq)

    // 宿主重启：进程内没有句柄，agents.resume 又失败。
    runtime.close()
    runtime = makeRuntime(
      fakeRunner({ orchestratorSessionId: () => firstSession, resumeFails: true }),
    )
    const second = runtime.submit({
      text: '宿主无法恢复旧会话时继续新需求',
      by: 'owner',
      source: 'dsh-session:sess-resume-2:msg-1',
    })
    const secondReq = reqIdOf(second)
    await runNext(secondReq, 'analyze')
    runtime.autoQueueRequests()
    const advance = await runNext(secondReq, 'advance')

    expect(advance.state, advance.detail).toBe('done')
    const rebound = boundSessionId(secondReq)
    expect(rebound).not.toBe(firstSession)
    // 旧会话记录与工作区不删除，只换绑定。
    expect(runtime.repo.devSession(firstSession)?.workspace).toBe(firstWorkspace)
    expect(existsSync(firstWorkspace)).toBe(true)
  })

  it('keeps a cancelled requirement terminal when verification returns late', async () => {
    let reqId = ''
    let cancelled = false
    runner = fakeRunner({
      onBusinessReview: () => {
        if (cancelled) return
        cancelled = true
        runtime.cancel({ reqId, by: 'owner', reason: '验证中取消' })
      },
    })
    // 换新运行时前先关闭旧库句柄，否则 Windows 下 afterEach 清理会报 EPERM。
    runtime.close()
    runtime = makeRuntime(runner)
    const submitted = submitReq('dsh-session:sess-cancel:msg-1')
    reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    expect(advance.state).toBe('failed')
    expect(advance.detail).toContain('已取消')
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('cancelled')
    expect(runtime.repo.latestCommit(reqId)).toBeNull()
  })

  it('hands a clarification to the product flow with zero code changes', async () => {
    runner = fakeRunner({ clarification: true })
    runtime.close()
    runtime = makeRuntime(runner)
    const submitted = submitReq('dsh-session:sess-clarify:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    expect(advance.state).toBe('failed')
    expect(advance.detail).toContain('研发需要产品澄清')
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('awaiting_clarification')
    expect(runtime.repo.getRequirement(reqId)?.versions).toHaveLength(2)
    expect(runtime.repo.taskArtifacts(reqId, 1)).toEqual([])
  })

  it('rejects a candidate outside the requirement allowed-file declaration', async () => {
    runner = fakeRunner({ devExtraFile: 'src/evil.ts' })
    runtime.close()
    runtime = makeRuntime(runner)
    const submitted = runtime.submit({
      text: '实现一个可验证的小功能\n\n允许修改的文件（仅限）：\n- docs/\n\n非目标：不改状态机',
      by: 'owner',
      source: 'dsh-session:sess-req-scope:msg-1',
    })
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    expect(advance.state).toBe('failed')
    expect(advance.detail).toContain('实际改动超出需求允许修改的文件：src/evil.ts')
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('blocked')
    expect(runtime.repo.latestCommit(reqId)).toBeNull()
  })

  it('rejects an actual out-of-scope diff even when plan files are allowed', async () => {
    runner = fakeRunner({ devExtraFile: 'src/evil.ts' })
    runtime.close()
    runtime = makeRuntime(runner, { activeRoots: ['docs/'] })
    const submitted = submitReq('dsh-session:sess-scope:msg-1')
    const reqId = reqIdOf(submitted)
    await runNext(reqId, 'analyze')
    runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())
    const advance = await runNext(reqId, 'advance')
    expect(advance.state).toBe('failed')
    expect(advance.detail).toContain('实际改动越过活动工程范围：src/evil.ts')
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('blocked')
    expect(runtime.repo.latestCommit(reqId)).toBeNull()
  })
})

describe('legacy execution removal', () => {
  it('rejects an explicit advance for a requirement without admission', async () => {
    const submitted = runtime.submit({
      text: '未准入的需求',
      by: 'owner',
      source: 'dsh-session:sess-legacy:msg-1',
    })
    const reqId = reqIdOf(submitted)
    const now = new Date().toISOString()
    const pending = runtime.repo.claimNextRequest('tester', now)
    expect(pending).not.toBeNull()
    runtime.repo.resolveRequest(requireValue(pending).requestId, 'failed', 'skip', now)
    const recorded = runtime.repo.recordRequest({
      requestId: 'rq-legacy-advance',
      reqId,
      project: 'demo',
      planVersion: 0,
      action: 'advance',
      requestedBy: 'owner',
      source: 'test',
      now: new Date().toISOString(),
    })
    expect(recorded.created).toBe(true)
    const outcome = await runtime.executeRequest(recorded.request, new AbortController().signal)
    expect(outcome.state).toBe('failed')
    expect(outcome.detail).toContain('需求未准入')
  })
})

describe('continuous runtime gate evidence', { timeout: 60000 }, () => {
  async function queuedAdvance() {
    const reqId = reqIdOf(submitReq('dsh-session:runtime-gates:message-1'))
    expect((await runNext(reqId, 'analyze')).state).toBe('done')
    expect(runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())).toContain(reqId)
    return reqId
  }

  it.each(['success', 'failure'])(
    'waits for required checks on the same commit and honors %s',
    async (conclusion) => {
      const checks = vi
        .spyOn(ciGate, 'readGithubChecks')
        .mockResolvedValueOnce([{ name: 'quality', status: 'in_progress', conclusion: null }])
        .mockResolvedValue([{ name: 'quality', status: 'completed', conclusion }])
      try {
        runtime.close()
        runtime = makeRuntime(runner, {
          ci: {
            enabled: true,
            repo: 'test/fixture',
            requiredChecks: ['quality'],
            timeoutSeconds: 20,
            pollSeconds: 1,
          },
        })
        const original = git(project, ['rev-parse', 'HEAD'])
        const reqId = await queuedAdvance()
        const outcome = await runNext(reqId, 'advance')
        const checkpoint = git(boundWorkspace(reqId), ['rev-parse', 'HEAD'])
        expect(checks.mock.calls.map(([repo, sha, cwd]) => ({ repo, sha, cwd }))).toEqual([
          { repo: 'test/fixture', sha: checkpoint, cwd: project },
          { repo: 'test/fixture', sha: checkpoint, cwd: project },
        ])
        if (conclusion === 'failure') {
          expect(outcome).toEqual({ state: 'failed', detail: 'CI 检查未通过：quality' })
          expect(runtime.repo.getRequirement(reqId)?.status).toBe('blocked')
          expect(runtime.repo.latestCommit(reqId)).toBeNull()
          expect(git(project, ['rev-parse', 'HEAD'])).toBe(original)
        } else {
          expect(outcome.state, outcome.detail).toBe('done')
          expect(runtime.repo.getRequirement(reqId)?.status).toBe(COMMITTED)
          const candidate = requireValue(runtime.repo.latestCodeCandidate(reqId, 1))
          const handoff = await runtime.deliveryHandoff.tick()
          expect(handoff).toMatchObject({ failed: 1, built: 0, applied: 0 })
          const recorded = runtime.repo.deliveryStore.handoff(reqId, candidate.candidateSha256, '')
          expect(recorded?.state).toBe('build_failed')
          expect(recorded?.detail).toContain('未配置')
          expect(Date.parse(requireValue(recorded).updatedAt)).toBeGreaterThan(0)
          expect((await runtime.deliveryHandoff.tick()).failed).toBe(0)
        }
      } finally {
        checks.mockRestore()
      }
    },
  )

  it('includes the last two failures and only the tail of the prior formal test when retrying', async () => {
    const reqId = await queuedAdvance()
    seedPriorTaskFailures(runtime, reqId)
    const outcome = await runNext(reqId, 'advance')
    expect(outcome.state, outcome.detail).toBe('done')
    const first = requireValue(runner.devPrompts[0])
    expect(first).toContain('上一次任务运行（failed）：未记录原因')
    expect(first).toContain('a-failure-2 prior error 2；a-failure-3 prior error 3')
    expect(first).not.toContain('prior error 1')
    expect(first).toContain('specific final error')
    expect(first).not.toContain('omit-this-prefix')
  })

  it.each(['unavailable', 'repair-timeout', 'integration'])(
    'fails closed for architecture checkpoint %s',
    async (phase) => {
      const trusted = mkdtempSync(join(tmpdir(), 'forgeloop-checker-failure-'))
      try {
        const governance = fixtureArchitecture(trusted)
        const corruptChecker = () =>
          writeFileSync(governance.checkerPath, "console.log('malformed report')\n")
        runner = fakeRunner({
          repairTimeout: phase === 'repair-timeout',
          ...(phase === 'integration' ? { onBusinessReview: corruptChecker } : {}),
        })
        runtime.close()
        runtime = makeRuntime(runner, { architectureGovernance: governance })
        if (phase === 'unavailable') corruptChecker()
        const reqId = await queuedAdvance()
        const outcome = await runNext(reqId, 'advance')
        expect(outcome.state, outcome.detail).toBe('failed')
        const expected =
          phase === 'unavailable'
            ? '架构检查器没有生成可读报告'
            : phase === 'repair-timeout'
              ? '架构定向修复未完成'
              : '提交前架构复核阻断'
        expect(outcome.detail).toContain(expected)
        expect(runtime.repo.latestCommit(reqId)).toBeNull()
        expect(runtime.repo.getRequirement(reqId)?.status).toBe('blocked')
        expect(existsSync(join(project, 'docs', 'a.md'))).toBe(false)
      } finally {
        rmSync(trusted, { recursive: true, force: true })
      }
    },
  )
})
