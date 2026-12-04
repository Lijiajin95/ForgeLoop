import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { controlAwareFormalTest, registerSmokeControl } from './control-fixture.js'
import { ForgeLoopRuntime, type AgentLike } from '../src/runtime/service.js'
import { resolveConfig } from '../src/config.js'
import type {
  AgentOpenRequest,
  AgentRunRequest,
  AgentRunResult,
} from '../src/runtime/agent-runner.js'
import { COMMITTED } from '../src/domain/status.js'
import {
  structuredSpecOf,
  structuredPlanOf,
  structuredVerificationOf,
  structuredReviewOf,
  withPromptRequirementSource,
} from './spec-fixture.js'
import { asyncResult, requireValue, stringFieldOf } from './support/runtime.js'

/**
 * 需求级门禁：把需求队列、自动准入、验证判定与问题单回流放在同一条真实运行链路里，
 * 确认四个任务交付后仍能串行推进、超额度重试并可追溯。
 */

const SCENARIO = '需求功能可用'
const CRITERION = '命令输出证明功能可用'
const SMOKE = 'verified ok'

let project = ''
let runtime: ForgeLoopRuntime

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function makeProject(): Promise<string> {
  return asyncResult(() => {
    const dir = mkdtempSync(join(tmpdir(), 'forgeloop-requirement-gate-'))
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

function result(request: { role: string; transcriptPath: string }, text: string): AgentRunResult {
  mkdirSync(dirname(request.transcriptPath), { recursive: true })
  writeFileSync(request.transcriptPath, '{}\n', 'utf8')
  return {
    status: 'completed',
    text,
    sessionId: `session-gate-${request.role}`,
    reason: '',
    transcriptPath: request.transcriptPath,
    durationMs: 1,
    toolCalls: [],
  }
}

const ANALYSIS = structuredSpecOf({
  goal: '实现一个可验证的小功能',
  scenarios: [SCENARIO],
  acceptance_criteria: [CRITERION],
  clarifications: [],
})

const PLAN = structuredPlanOf({
  tasks: [
    {
      task_id: 'a',
      goal: '实现功能 A',
      files: ['docs/a.md'],
      acceptance: CRITERION,
      test_command: ['node', '-e', 'process.exit(0)'],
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

const BUSINESS_REVIEW = structuredReviewOf({
  verdict: 'pass',
  summary: '业务场景通过',
  findings: [],
  blocking: [],
  scenarios: [{ scenario: SCENARIO, status: 'pass', evidence: SMOKE, commands: ['smoke'] }],
  acceptance: [{ criterion: CRITERION, status: 'pass', evidence: SMOKE, commands: ['smoke'] }],
})

/** 需求说明派生的测试方案：候选修复前命令退出码 1，修复后输出 SMOKE。 */
function verificationPlan(fail: boolean): string {
  const repaired =
    "const fs=require('node:fs');const t=fs.existsSync('docs/a.md')?fs.readFileSync('docs/a.md','utf8'):'';if(t.startsWith('fixed')){console.log('verified ok');process.exit(0)}console.error('AssertionError: expected fixed content, got broken');process.exit(1)"
  return structuredVerificationOf({
    scenarios: [
      {
        scenario: SCENARIO,
        acceptance_criterion: CRITERION,
        method: '运行冒烟命令并核对输出',
        required: true,
        checks: [
          {
            label: 'smoke',
            argv: ['node', '-e', fail ? repaired : `console.log('${SMOKE}')`],
            expected_output: SMOKE,
          },
        ],
      },
    ],
  })
}

/**
 * 前 N 次测试执行判阻断，之后通过；研发修复回合写真实改动。
 * 同一个测试会话通过工具执行方案命令，程序按退出码判定。
 */
function gateRunner(options: { failVerifications: number }): AgentLike {
  const failUntil = options.failVerifications
  const state: GateState = { executions: 0 }
  const session = (request: AgentOpenRequest) => ({
    sessionId: `session-gate-${request.role}`,
    async send(turn: { prompt: string; transcriptPath: string }): Promise<AgentRunResult> {
      if (request.role === 'verify') return await verificationTurn(request, turn, state, failUntil)
      if (request.role === 'dev') return devTurn(request, turn, state, failUntil)
      throw new Error(`unexpected role ${request.role}`)
    },
    close() {
      return asyncResult(() => {})
    },
  })
  return {
    run(request: AgentRunRequest) {
      return asyncResult(() => {
        if (request.role === 'product')
          return result(request, withPromptRequirementSource(request.prompt, ANALYSIS))
        if (request.role === 'dev' && request.prompt.includes('技术方案与研发任务拆解')) {
          return result(request, PLAN)
        }
        throw new Error(`unexpected single-turn role ${request.role}`)
      })
    },
    open(request: AgentOpenRequest) {
      return asyncResult(() => {
        return session(request)
      })
    },
  }
}

interface GateState {
  executions: number
}

function reply(
  request: AgentOpenRequest,
  turn: { transcriptPath: string },
  text: string,
): AgentRunResult {
  return {
    status: 'completed',
    text,
    sessionId: `session-gate-${request.role}`,
    reason: '',
    transcriptPath: turn.transcriptPath,
    durationMs: 1,
    toolCalls: [],
  }
}

async function verificationTurn(
  request: AgentOpenRequest,
  turn: { prompt: string; transcriptPath: string },
  state: GateState,
  failUntil: number,
): Promise<AgentRunResult> {
  if (turn.prompt.includes('现在只依据需求说明')) {
    return reply(request, turn, verificationPlan(state.executions < failUntil))
  }
  if (turn.prompt.includes('你必须使用工具')) {
    return await runVerificationChecks(request, turn, state)
  }
  if (turn.prompt.includes('业务验收')) return reply(request, turn, BUSINESS_REVIEW)
  throw new Error(`unexpected role ${request.role}`)
}

async function runVerificationChecks(
  request: AgentOpenRequest,
  turn: { prompt: string; transcriptPath: string },
  state: GateState,
): Promise<AgentRunResult> {
  const reqId = /需求身份：(\S+)/.exec(turn.prompt)?.[1] ?? ''
  const labels = [...turn.prompt.matchAll(/- label: (.+)/g)].map((match) =>
    requireValue(match[1]).trim(),
  )
  for (const label of labels) {
    const outcome = await runtime.runVerificationCheck(reqId, label)
    if (!outcome.ok) throw new Error(outcome.text)
    state.executions += 1
  }
  await registerSmokeControl(runtime, reqId, labels[0] ?? 'smoke')
  return reply(request, turn, JSON.stringify({ executed: labels, summary: 'executed' }))
}

function devTurn(
  request: AgentOpenRequest,
  turn: { prompt: string; transcriptPath: string },
  state: GateState,
  failUntil: number,
): AgentRunResult {
  if (turn.prompt.includes('技术方案与研发任务拆解')) return reply(request, turn, PLAN)
  if (turn.prompt.includes('当前任务：')) {
    const taskId = /当前任务：(.+)/.exec(turn.prompt)?.[1]?.trim() ?? 'a'
    mkdirSync(join(request.cwd, 'docs'), { recursive: true })
    writeFileSync(join(request.cwd, `docs/${taskId}.md`), `content ${Date.now()}\n`)
    return reply(request, turn, 'done')
  }
  if (!turn.prompt.includes('发现缺陷')) throw new Error(`unexpected role ${request.role}`)
  // 验证次数没有达到目标前，修复回合只产生“仍在失败”的候选；达到后才真正修好。
  const content =
    state.executions >= failUntil
      ? `fixed ${Date.now()}\n`
      : `repair ${state.executions} ${Date.now()}\n`
  writeFileSync(join(request.cwd, 'docs/a.md'), content)
  return reply(request, turn, 'fixed')
}

function makeRuntime(runner: AgentLike): ForgeLoopRuntime {
  const config = resolveConfig(
    {
      project: 'demo',
      projectPath: project,
      recordsRoot: join(project, '.forgeloop'),
      owner: 'owner',
      pollSeconds: 1,
      autoAdvance: true,
      agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
      formalTestTimeoutSeconds: 30,
      maxTaskAttempts: 2,
      // 默认不限失败轮次；本用例按“每份授权 3 轮”验证建单与继续排队。
      failureRoundsPerGrant: 3,
      maxVerificationAttempts: 3,
      autonomy: {
        enabled: true,
        allowCodeCommit: true,
        commitCheckCommand: ['node', '-e', 'console.log("full-suite")'],
      },
    },
    project,
  )
  return new ForgeLoopRuntime({ ctx: {}, config, runner, formalTest: controlAwareFormalTest })
}

async function runNext(reqId: string, action: 'analyze' | 'advance') {
  const claimed = runtime.repo.claimNextRequest('gate-owner', new Date().toISOString())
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

function submit(text: string, session: string): string {
  const submitted = runtime.submit({
    text,
    by: 'owner',
    source: `dsh-session:${session}:msg-1`,
  })
  expect(submitted.ok, submitted.message).toBe(true)
  return stringFieldOf(submitted.data, 'reqId')
}

function expectIssuesBoundTo(reqId: string): void {
  for (const issue of runtime.issues.issuesFor(reqId)) {
    expect(issue.requirementId).toBe(reqId)
    expect(issue.evidence.environment.verificationReportPath).not.toBe('')
    expect(issue.evidence.commands.length).toBeGreaterThan(0)
  }
}

function expectNoHumanApproval(reqIds: readonly string[]): void {
  for (const reqId of reqIds) {
    expect(runtime.repo.planApproval(reqId, 1)).toBeNull()
    expect(
      runtime.repo
        .requestsFor(reqId)
        .every((request) => request.action === 'analyze' || request.action === 'advance'),
    ).toBe(true)
  }
}

beforeEach(async () => {
  project = await makeProject()
  runtime = makeRuntime(gateRunner({ failVerifications: 3 }))
})

afterEach(() => {
  runtime.close()
  rmSync(project, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('requirement pipeline gate', () => {
  it('runs queue, auto admission, verification issue retry and completion without human approval', async () => {
    const first = submit('实现第一个可验证功能', 'gate-first')
    const second = submit('实现第二个可验证功能', 'gate-second')

    // 需求队列：第一个领取，第二个等待；不接受人工批准或并发启动。
    expect(runtime.requirementQueue.inFlight()?.requirementId).toBe(first)
    expect(runtime.requirementQueue.pending().map((entry) => entry.requirementId)).toEqual([second])
    expect(runtime.repo.pendingRequests('demo').map((request) => request.reqId)).toEqual([first])

    // 自动分析 + 系统准入，不产生 plan/approve 请求。
    expect((await runNext(first, 'analyze')).state).toBe('done')
    expect(runtime.repo.latestAdmission(first)?.decision).toBe('admit')
    expect(runtime.repo.planApproval(first, 1)).toBeNull()
    expect(runtime.autoQueueRequests()).toEqual([first])

    // 第一轮推进：阻断后自动修复并提交，不需要追加授权。
    const firstAttempt = await runNext(first, 'advance')
    expect(firstAttempt.state, firstAttempt.detail).toBe('done')
    expect(runtime.repo.getRequirement(first)?.status).toBe(COMMITTED)
    expect(runtime.repo.latestCommit(first)).not.toBeNull()
    expect(runtime.issues.issuesFor(first).map((issue) => issue.attempt)).toEqual([1, 2, 3])
    expect(runtime.issues.issuesFor(first).every((issue) => issue.status === 'resolved')).toBe(true)
    expect(runtime.repo.grantCount(first)).toBe(1)
    expect(runtime.repo.failureRounds(first)).toHaveLength(3)
    // 第一个需求收口前，第二个需求仍保持排队且没有分析请求。
    expect(runtime.requirementQueue.pending().map((entry) => entry.requirementId)).toEqual([second])
    expect(runtime.repo.pendingRequests('demo').some((request) => request.reqId === second)).toBe(
      false,
    )
    expect(
      runtime.repo.verificationsFor(first).filter((item) => item.verdict === 'block'),
    ).toHaveLength(3)
    expect(
      runtime.repo.verificationsFor(first).filter((item) => item.verdict === 'pass'),
    ).toHaveLength(1)

    // 第一个需求完成后释放研发位，第二个需求自动领取并完成分析、验证与提交。
    expect(runtime.intakeQueuedRequirement()).toBe(second)
    expect(runtime.requirementQueue.pending()).toEqual([])
    expect((await runNext(second, 'analyze')).state).toBe('done')
    expect(runtime.repo.latestAdmission(second)?.decision).toBe('admit')
    expect(runtime.autoQueueRequests()).toEqual([second])
    const secondRequirement = await runNext(second, 'advance')
    expect(secondRequirement.state, secondRequirement.detail).toBe('done')
    expect(runtime.repo.getRequirement(second)?.status).toBe(COMMITTED)
    expect(runtime.repo.latestCommit(second)).not.toBeNull()
    expect(runtime.issues.issuesFor(second)).toEqual([])

    // 反查与收口：问题单、验证历史、提交都绑定各自需求；队列没有遗留。
    const verifications = runtime.repo.verificationsFor(second)
    expect(verifications).toHaveLength(1)
    expect(verifications[0]?.verdict).toBe('pass')
    expect(runtime.repo.verificationsFor(first)).toHaveLength(4)
    expectIssuesBoundTo(first)
    expect(runtime.intakeQueuedRequirement()).toBeNull()
    expect(runtime.requirementQueue.inFlight()).toBeNull()

    // 整条链路没有任何人工批准请求；每个需求只经过分析和推进。
    expectNoHumanApproval([first, second])
  }, 300_000)
})
