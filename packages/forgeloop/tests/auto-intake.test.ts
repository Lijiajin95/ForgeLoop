import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { controlAwareFormalTest, registerSmokeControl } from './control-fixture.js'
import { ForgeLoopRuntime, type AgentLike } from '../src/runtime/service.js'
import { Coordinator } from '../src/runtime/coordinator.js'
import { resolveConfig } from '../src/config.js'
import type {
  AgentOpenRequest,
  AgentRunRequest,
  AgentRunResult,
} from '../src/runtime/agent-runner.js'
import { COMMITTED, SPECIFIED } from '../src/domain/status.js'
import {
  structuredSpecOf,
  structuredPlanOf,
  structuredVerificationOf,
  structuredReviewOf,
  withPromptRequirementSource,
} from './spec-fixture.js'
import { requireValue, stringFieldOf } from './support/runtime.js'
import { asyncResult } from './support/runtime.js'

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
    const dir = mkdtempSync(join(tmpdir(), 'forgeloop-auto-intake-'))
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

/** 需求说明派生的测试方案；命令由运行时在固定候选上实际执行。 */
const VERIFICATION_PLAN = structuredVerificationOf({
  scenarios: [
    {
      scenario: SCENARIO,
      acceptance_criterion: CRITERION,
      method: '运行冒烟命令并核对输出',
      required: true,
      checks: [
        {
          label: 'smoke',
          argv: ['node', '-e', `console.log('${SMOKE}')`],
          expected_output: SMOKE,
        },
        {
          label: 'smoke-negative',
          argv: ['node', '-e', 'process.exit(1)'],
          expect_failure: true,
        },
      ],
    },
  ],
})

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
})

async function runVerificationTools(
  turn: { prompt: string; transcriptPath: string },
  reply: (text: string) => AgentRunResult,
): Promise<AgentRunResult> {
  const reqId = /需求身份：(\S+)/.exec(turn.prompt)?.[1] ?? ''
  const labels = [...turn.prompt.matchAll(/- label: (.+)/g)].map((match) =>
    requireValue(match[1]).trim(),
  )
  for (const label of labels) {
    const outcome = await runtime.runVerificationCheck(reqId, label)
    if (!outcome.ok) throw new Error(outcome.text)
  }
  await registerSmokeControl(runtime, reqId, labels[0] ?? 'smoke')
  return reply(JSON.stringify({ executed: labels, summary: 'executed' }))
}

/** 只走成功路径的确定性执行器：分析、规划、实现、独立测试与业务验收。 */
function fakeRunner(): AgentLike {
  const session = (request: AgentOpenRequest) => ({
    sessionId: `session-fl-${request.role}-test`,
    async send(turn: { prompt: string; transcriptPath: string }): Promise<AgentRunResult> {
      const reply = (text: string): AgentRunResult => ({
        status: 'completed',
        text,
        sessionId: `session-fl-${request.role}-test`,
        reason: '',
        transcriptPath: turn.transcriptPath,
        durationMs: 1,
        toolCalls: [],
      })
      if (request.role === 'verify' && turn.prompt.includes('现在只依据需求说明')) {
        return reply(VERIFICATION_PLAN)
      }
      if (request.role === 'verify' && turn.prompt.includes('你必须使用工具')) {
        return runVerificationTools(turn, reply)
      }
      if (request.role === 'dev' && turn.prompt.includes('技术方案与研发任务拆解')) {
        return reply(PLAN)
      }
      if (request.role === 'dev' && turn.prompt.includes('当前任务：')) {
        const taskId = /当前任务：(.+)/.exec(turn.prompt)?.[1]?.trim() ?? 'a'
        mkdirSync(join(request.cwd, 'docs'), { recursive: true })
        writeFileSync(join(request.cwd, `docs/${taskId}.md`), `content ${Date.now()}\n`)
        return reply('done')
      }
      if (request.role === 'verify' && turn.prompt.includes('业务验收')) {
        return reply(BUSINESS_REVIEW)
      }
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

function makeRuntime(
  runner: AgentLike = fakeRunner(),
  options: { autoAdvance?: boolean } = {},
): ForgeLoopRuntime {
  const config = resolveConfig(
    {
      project: 'demo',
      projectPath: project,
      recordsRoot: join(project, '.forgeloop'),
      owner: 'owner',
      pollSeconds: 1,
      ...(options.autoAdvance === undefined ? {} : { autoAdvance: options.autoAdvance }),
      agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
      formalTestTimeoutSeconds: 30,
      maxTaskAttempts: 2,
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

let sourceSeq = 0

/** 可信人类会话来源：进入需求队列并允许系统准入。 */
function submit(text: string): string {
  sourceSeq += 1
  const submitted = runtime.submit({
    text,
    by: 'owner',
    source: `dsh-session:sess-${sourceSeq}:msg-${sourceSeq}`,
  })
  expect(submitted.ok, submitted.message).toBe(true)
  return stringFieldOf(submitted.data, 'reqId')
}

async function runNext(reqId: string, action: 'analyze' | 'advance') {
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
  sourceSeq = 0
  project = await makeProject()
  runtime = makeRuntime()
})

afterEach(() => {
  runtime.close()
  rmSync(project, { recursive: true, force: true, maxRetries: 5 })
})

describe('requirement queue intake', () => {
  it('starts an idle queued requirement without any human approval', async () => {
    const coordinator = new Coordinator({ runtime, pollSeconds: 60 })
    coordinator.start()
    try {
      const reqId = submit('实现一个可验证的小功能')
      expect(runtime.repo.getRequirement(reqId)?.status).toBe('analysis_pending')
      expect(runtime.requirementQueue.inFlight()?.requirementId).toBe(reqId)
      expect(runtime.repo.pendingRequests('demo').map((request) => request.action)).toEqual([
        'analyze',
      ])

      await coordinator.kick()
      expect(runtime.repo.latestAdmission(reqId)?.decision).toBe('admit')
      expect(runtime.repo.getRequirement(reqId)?.status).toBe(SPECIFIED)

      await coordinator.kick()
      expect(runtime.repo.requestsFor(reqId)).toMatchObject([
        { action: 'advance', source: 'auto-advance', state: 'done' },
        { action: 'analyze', state: 'done' },
      ])
      expect(runtime.repo.getRequirement(reqId)?.status).toBe(COMMITTED)
      expect(runtime.repo.latestCommit(reqId)).not.toBeNull()
      expect(runtime.repo.planApproval(reqId, 1)).toBeNull()
      await coordinator.kick()
      expect(runtime.requirementQueue.inFlight()).toBeNull()
    } finally {
      await coordinator.stop()
    }
  })

  it('queues new requirements while development is busy and starts them in submission order', async () => {
    const first = submit('第一个需求')
    const second = submit('第二个需求')
    const third = submit('第三个需求')

    expect(runtime.requirementQueue.inFlight()?.requirementId).toBe(first)
    expect(runtime.requirementQueue.pending().map((entry) => entry.requirementId)).toEqual([
      second,
      third,
    ])
    // 研发忙时只保留队首的分析请求，后两个不并发启动。
    expect(runtime.repo.pendingRequests('demo').map((request) => request.reqId)).toEqual([first])
    expect(runtime.repo.pendingRequests('demo').some((request) => request.reqId === second)).toBe(
      false,
    )

    const analyzedFirst = await runNext(first, 'analyze')
    expect(analyzedFirst.state, analyzedFirst.detail).toBe('done')
    expect(runtime.autoQueueRequests()).toEqual([first])
    // 队首仍在研发位，即使当前没有在途请求也不提前领取第二个需求。
    expect(runtime.intakeQueuedRequirement()).toBeNull()
    expect(runtime.requirementQueue.inFlight()?.requirementId).toBe(first)
    expect(runtime.requirementQueue.pending().map((entry) => entry.requirementId)).toEqual([
      second,
      third,
    ])

    const advancedFirst = await runNext(first, 'advance')
    expect(advancedFirst.state, advancedFirst.detail).toBe('done')
    expect(runtime.repo.getRequirement(first)?.status).toBe(COMMITTED)

    expect(runtime.intakeQueuedRequirement()).toBe(second)
    expect(runtime.requirementQueue.inFlight()?.requirementId).toBe(second)
    expect(runtime.requirementQueue.pending().map((entry) => entry.requirementId)).toEqual([third])
    expect(runtime.repo.pendingRequests('demo').map((request) => request.reqId)).toEqual([second])

    await runNext(second, 'analyze')
    expect(runtime.autoQueueRequests()).toEqual([second])
    expect(runtime.intakeQueuedRequirement()).toBeNull()
    await runNext(second, 'advance')
    expect(runtime.repo.getRequirement(second)?.status).toBe(COMMITTED)

    expect(runtime.intakeQueuedRequirement()).toBe(third)
    expect(runtime.requirementQueue.inFlight()?.requirementId).toBe(third)
    expect(runtime.requirementQueue.pending()).toEqual([])
    expect(runtime.repo.pendingRequests('demo').map((request) => request.reqId)).toEqual([third])

    // 三个需求都只经过分析与推进，没有任何人工批准节点。
    for (const reqId of [first, second, third]) {
      expect(runtime.repo.planApproval(reqId, 1)).toBeNull()
      expect(runtime.repo.requestsFor(reqId).every((request) => request.action !== 'plan')).toBe(
        true,
      )
    }
  })

  it('skips a cancelled queued requirement instead of blocking the queue', () =>
    asyncResult(() => {
      const first = submit('会取消的需求')
      const second = submit('后续需求')
      expect(runtime.intakeQueuedRequirement()).toBeNull()

      expect(runtime.cancel({ reqId: first, by: 'owner', reason: '不再需要' }).ok).toBe(true)
      // 取消后该需求已成为终态，下一次空闲领取跳过它并启动第二个需求。
      expect(runtime.intakeQueuedRequirement()).toBe(second)
      expect(runtime.requirementQueue.inFlight()?.requirementId).toBe(second)
      expect(runtime.repo.pendingRequests('demo').map((request) => request.reqId)).toEqual([second])
    }))

  it('does not start a new requirement while the first is still in progress', () => {
    const first = submit('正在研发的需求')
    const second = submit('等待中的需求')
    // 队首尚未完成分析时，第二个需求只能排队。
    expect(runtime.repo.pendingRequests('demo').map((request) => request.reqId)).toEqual([first])
    expect(runtime.requirementQueue.pending().map((entry) => entry.requirementId)).toEqual([second])
  })

  it('starts the next queued requirement on a coordinator tick after the busy one finishes', async () => {
    const first = submit('先完成的需求')
    const second = submit('随后自动启动的需求')

    await runNext(first, 'analyze')
    runtime.autoQueueRequests()
    await runNext(first, 'advance')
    expect(runtime.repo.getRequirement(first)?.status).toBe(COMMITTED)
    // 完成后的下一拍由协调器收口队首占用并领取第二个需求。
    expect(runtime.requirementQueue.inFlight()?.requirementId).toBe(first)

    const coordinator = new Coordinator({ runtime, pollSeconds: 60 })
    coordinator.start()
    try {
      await coordinator.kick()
    } finally {
      await coordinator.stop()
    }

    expect(runtime.requirementQueue.inFlight()?.requirementId).toBe(second)
    expect(runtime.repo.getRequirement(second)?.status).toBe(SPECIFIED)
    expect(runtime.repo.latestAdmission(second)?.decision).toBe('admit')
    expect(runtime.repo.planApproval(second, 1)).toBeNull()
  })
})
