import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { controlAwareFormalTest, registerSmokeControl } from './control-fixture.js'
import { ForgeLoopRuntime, type AgentLike } from '../src/runtime/service.js'
import { resolveConfig, type RawConfig } from '../src/config.js'
import type {
  AgentOpenRequest,
  AgentResumeRequest,
  AgentRunRequest,
  AgentRunResult,
  AgentSession,
  AgentTurnRequest,
} from '../src/runtime/agent-runner.js'
import { COMMITTED } from '../src/domain/status.js'
import {
  structuredSpecOf,
  withPromptRequirementSource,
  structuredPlanOf,
  structuredVerificationOf,
  structuredReviewOf,
} from './spec-fixture.js'
import { requireValue } from './support/runtime.js'
import {
  arrayFieldOf,
  isRecord,
  recordFieldOf,
  recordOf,
  stringFieldOf,
} from './support/runtime.js'
import { asyncResult } from './support/runtime.js'

/**
 * 研发场景下的真实执行链路：产品、验证与业务回合用脚本化房间，
 * 研发回合走真实 `AgentRunner`（真实定时器、真实工作区、真实正式测试进程）。
 *
 * 覆盖两件事：
 * 1. 默认 `-1`（MAX）：慢回合不被回合定时器打断，超过 3 次尝试仍继续，慢的正式测试不被杀掉；
 * 2. 把限额写成正数后，研发回合仍会按上限取消。
 */

const SCENARIO = '需求功能可用'
const CRITERION = '命令输出证明功能可用'
const RULE = '金额必须包含税费'
const EDGE = '输入为空时给出明确错误'
const SMOKE = 'verified ok'
/** 正式测试故意慢于 0.6 秒：限额为 -1 时不应被杀掉。 */
const SLOW_TEST = ['node', '-e', 'setTimeout(() => process.exit(0), 600)']

const ANALYSIS = structuredSpecOf({
  goal: '实现一个可验证的小功能',
  scenarios: [SCENARIO],
  business_rules: [RULE],
  exceptions: [EDGE],
  acceptance_criteria: [CRITERION],
  clarifications: [],
})

const PLAN = structuredPlanOf({
  technical_solution: { summary: '最小实现', approach: ['写文档', '跑测试'], risks: [] },
  tasks: [
    {
      task_id: 'a',
      goal: '实现功能 A',
      files: ['docs/a.md'],
      acceptance: CRITERION,
      test_command: SLOW_TEST,
    },
    {
      task_id: 'b',
      goal: '实现功能 B',
      files: ['docs/b.md'],
      depends_on: ['a'],
      acceptance: CRITERION,
      test_command: SLOW_TEST,
    },
  ],
})

const VERIFICATION_PLAN = structuredVerificationOf({
  scenarios: [
    {
      scenario: SCENARIO,
      acceptance_criterion: CRITERION,
      method: `运行冒烟命令并核对输出；业务规则：${RULE}；异常与边界：${EDGE}`,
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
  business_rules: [
    { rule: RULE, status: 'pass', evidence: SMOKE, commands: ['smoke', 'smoke-negative'] },
  ],
  exceptions: [
    { exception: EDGE, status: 'pass', evidence: SMOKE, commands: ['smoke', 'smoke-negative'] },
  ],
})

function event(type: string, data: unknown) {
  return { type, seq: 0, time: 0, data }
}

interface DevTurn {
  readonly prompt: string
  readonly kind: 'plan' | 'task' | 'summary'
  readonly taskId: string
  readonly elapsedMs: number
  readonly outcome: 'completed' | 'cancelled'
}

interface ScriptedSession {
  readonly seq: number
  readonly inheritedEventCount: number
  snapshotEvents(fromSeq: number, toSeqExclusive: number): Array<Record<string, unknown>>
}

interface ScriptedAgent {
  readonly session: ScriptedSession
  followup(message: {
    id?: string
    role?: string
    content?: readonly { type?: string; text?: string }[]
  }): void
  whenIdle(): Promise<void>
  cancel(): void
}

function assistantTextOf(events: readonly Record<string, unknown>[]): string {
  return events
    .filter((event) => event['type'] === 'assistant/message')
    .map((event) => {
      const data = recordOf(event['data'])
      const message = recordFieldOf(data, 'message')
      return arrayFieldOf(message, 'content')
        .map((part) => stringFieldOf(part, 'text'))
        .join('')
    })
    .join('\n')
}

function turnEndReasonOf(events: readonly Record<string, unknown>[]): string {
  const end = [...events].reverse().find((event) => event['type'] === 'turn/end')
  if (end === undefined) return ''
  const reason = recordOf(end['data'])['reason']
  if (!isRecord(reason)) return ''
  const kind = reason['kind']
  return typeof kind === 'string' ? kind : ''
}

function turnStatusOf(
  timedOut: boolean,
  aborted: boolean,
  reason: string,
  text: string,
): AgentRunResult['status'] {
  if (timedOut) return 'timeout'
  if (aborted) return 'aborted'
  return reason === 'completed' && text !== '' ? 'completed' : 'error'
}

function turnFailureReasonOf(
  status: AgentRunResult['status'],
  timeoutMs: number | undefined,
): string {
  if (status === 'timeout') {
    return `Agent 回合超过 ${Math.round((timeoutMs ?? 0) / 1000)} 秒上限，已取消`
  }
  if (status === 'aborted') return 'Agent 回合因停止请求被取消；回合未正常完成'
  return ''
}

/** 脚本化宿主：研发回合按固定延迟产出事件与文件改动，取消时立即收口。 */
function devHost(options: {
  planDelayMs: number
  turnDelayMs: number
  noChangeAttempts: number
  plan?: string
}) {
  const turns: DevTurn[] = []
  let taskAttempts = 0
  const ctx = {
    agents: {
      create: (createOptions: Record<string, unknown>) =>
        asyncResult(() => {
          const cwd = stringFieldOf(recordOf(createOptions['meta']), 'cwd')
          const events: Array<Record<string, unknown>> = []
          let settle: (() => void) | undefined
          let finished = true
          let timer: NodeJS.Timeout | undefined
          let startedAt = 0
          let current: DevTurn | undefined

          const finish = (outcome: 'completed' | 'cancelled'): void => {
            if (!current) return
            finished = true
            turns.push({ ...current, elapsedMs: Date.now() - startedAt, outcome })
            current = undefined
            settle?.()
          }

          const agent = {
            session: {
              get seq() {
                return events.length
              },
              inheritedEventCount: 0,
              snapshotEvents: (fromSeq: number, toSeqExclusive: number) =>
                events.slice(fromSeq, toSeqExclusive),
            },
            followup: (message: { content?: readonly { type?: string; text?: string }[] }) => {
              const prompt = (message.content ?? []).map((part) => part.text ?? '').join('')
              const plan = prompt.includes('技术方案与研发任务拆解')
              const summary = prompt.includes('本次研发会话即将结束')
              const taskId = /当前任务：(.+)/.exec(prompt)?.[1]?.trim() ?? 'a'
              // 尝试次数在回合开始时计，超时取消也算一次尝试。
              const attempt = plan || summary ? 0 : (taskAttempts += 1)
              current = {
                prompt,
                kind: plan ? 'plan' : summary ? 'summary' : 'task',
                taskId,
                elapsedMs: 0,
                outcome: 'completed',
              }
              startedAt = Date.now()
              finished = false
              timer = setTimeout(
                () => {
                  if (finished) return
                  if (plan) {
                    events.push(
                      event('assistant/message', {
                        message: { content: [{ type: 'text', text: options.plan ?? PLAN }] },
                      }),
                    )
                  } else if (!summary) {
                    // 只读任务按类型不改文件，模拟真实模型“只核对、不落盘”的回合。
                    const readOnlyTask = prompt.includes('类型：验证任务')
                    const changed = !readOnlyTask && attempt > options.noChangeAttempts
                    if (changed) {
                      mkdirSync(join(cwd, 'docs'), { recursive: true })
                      writeFileSync(join(cwd, `docs/${taskId}.md`), `content ${attempt}\n`)
                    }
                    events.push(
                      event('assistant/message', {
                        message: {
                          content: [{ type: 'text', text: changed ? 'done' : '没有改动' }],
                        },
                      }),
                    )
                  } else {
                    events.push(
                      event('assistant/message', {
                        message: { content: [{ type: 'text', text: '本次会话完成 A 与 B。' }] },
                      }),
                    )
                  }
                  events.push(event('turn/end', { reason: { kind: 'completed' } }))
                  finish('completed')
                },
                plan ? options.planDelayMs : options.turnDelayMs,
              )
              timer.unref()
            },
            whenIdle: () => {
              if (finished) return Promise.resolve()
              return new Promise<void>((resolve) => {
                settle = resolve
              })
            },
            cancel: () => {
              if (timer) clearTimeout(timer)
              if (finished) return
              events.push(event('turn/end', { reason: { kind: 'aborted' } }))
              finish('cancelled')
            },
          }
          return { agent, dispose: () => asyncResult(() => undefined) }
        }),
    },
    agentPresets: { mount: () => asyncResult(() => undefined) },
    tools: { schemas: () => [] },
    agentDefaultModel: { currentSelection: () => ({ provider: 'fake', model: 'fake' }) },
  }
  return { ctx, turns, attempts: () => taskAttempts }
}

/** 研发会话适配脚本化宿主：保留回合超时、取消与轨迹，不改变业务流水线。 */
function nativeDevRunner(host: ReturnType<typeof devHost>): {
  run(request: AgentRunRequest): Promise<AgentRunResult>
  open(request: AgentOpenRequest): Promise<AgentSession>
  resume(request: AgentResumeRequest): Promise<AgentSession>
} {
  const sessionFor = (request: AgentOpenRequest | AgentResumeRequest): AgentSession => {
    let agent: ScriptedAgent | undefined
    return {
      sessionId: request.sessionId ?? 'session-fl-dev-scenario',
      async send(turn: AgentTurnRequest): Promise<AgentRunResult> {
        if (!agent) {
          const handle = await host.ctx.agents.create({
            sessionId: request.sessionId,
            meta: { cwd: request.cwd },
          })
          agent = handle.agent
        }
        const target = agent
        let timedOut = false
        let aborted = false
        const timer =
          (turn.timeoutMs ?? -1) > 0
            ? setTimeout(() => {
                timedOut = true
                target.cancel()
              }, turn.timeoutMs)
            : undefined
        const onAbort = (): void => {
          aborted = true
          target.cancel()
        }
        turn.signal?.addEventListener('abort', onAbort, { once: true })
        try {
          target.followup({
            id: 'test-turn',
            role: 'user',
            content: [{ type: 'text', text: turn.prompt }],
          })
          await target.whenIdle()
        } finally {
          if (timer) clearTimeout(timer)
          turn.signal?.removeEventListener('abort', onAbort)
        }
        const events = target.session.snapshotEvents(0, target.session.seq)
        const text = assistantTextOf(events)
        const status = turnStatusOf(timedOut, aborted, turnEndReasonOf(events), text)
        return {
          status,
          text,
          sessionId: request.sessionId ?? 'session-fl-dev-scenario',
          reason: turnFailureReasonOf(status, turn.timeoutMs),
          transcriptPath: turn.transcriptPath,
          durationMs: 0,
          toolCalls: [],
        }
      },
      close() {
        return asyncResult(() => {
          // 脚本化宿主不持有额外资源。
        })
      },
    }
  }
  return {
    run: async (request) => {
      const turn = sessionFor({
        role: request.role,
        cwd: request.cwd,
        permission: request.permission,
      })
      return await turn.send({
        prompt: request.prompt,
        transcriptPath: request.transcriptPath,
        ...(request.timeoutMs === undefined ? {} : { timeoutMs: request.timeoutMs }),
        ...(request.signal === undefined ? {} : { signal: request.signal }),
      })
    },
    open: (request) => asyncResult(() => sessionFor(request)),
    resume: (request) => asyncResult(() => sessionFor(request)),
  }
}

/** 非研发身份：产品分析、测试方案、工具执行与业务验收都用确定性脚本回答。 */
function otherRoles(runtimeOf: () => ForgeLoopRuntime): AgentLike {
  const reply = (
    request: { role: string; transcriptPath?: string },
    text: string,
    toolCalls: readonly string[] = [],
  ): AgentRunResult => ({
    status: 'completed',
    text,
    sessionId: `session-${request.role}`,
    reason: '',
    transcriptPath: request.transcriptPath ?? '',
    durationMs: 1,
    toolCalls: [...toolCalls],
  })
  const answer = async (turn: { prompt: string; transcriptPath: string }, role: string) => {
    if (turn.prompt.includes('现在只依据需求说明')) return reply({ role }, VERIFICATION_PLAN)
    if (turn.prompt.includes('你必须使用工具')) {
      const reqId = /需求身份：(\S+)/.exec(turn.prompt)?.[1] ?? ''
      const labels = [...turn.prompt.matchAll(/- label: (.+)/g)].map((match) =>
        requireValue(match[1]).trim(),
      )
      for (const label of labels) {
        const outcome = await runtimeOf().runVerificationCheck(reqId, label)
        if (!outcome.ok) throw new Error(outcome.text)
      }
      await registerSmokeControl(runtimeOf(), reqId, labels[0] ?? 'smoke')
      return reply({ role }, JSON.stringify({ executed: labels, summary: 'executed' }), [
        'forgeloop_run_verification_check',
      ])
    }
    if (turn.prompt.includes('业务验收')) return reply({ role }, BUSINESS_REVIEW)
    return reply({ role }, '')
  }
  return {
    async run(request: AgentRunRequest) {
      if (request.role === 'product')
        return reply(request, withPromptRequirementSource(request.prompt, ANALYSIS))
      if (request.role === 'orchestrator') {
        return reply(request, JSON.stringify({ session_id: null, reason: 'test route' }))
      }
      return await answer(
        { prompt: request.prompt, transcriptPath: request.transcriptPath },
        request.role,
      )
    },
    open(request: AgentOpenRequest) {
      return asyncResult(() => {
        return {
          sessionId: `session-${request.role}`,
          async send(turn) {
            return await answer(turn, request.role)
          },
          close() {
            return asyncResult(() => {
              // 脚本化会话没有需要收口的宿主资源。
            })
          },
        }
      })
    },
  }
}

let project = ''
let runtime: ForgeLoopRuntime | undefined

function makeProject(): Promise<string> {
  return asyncResult(() => {
    const dir = mkdtempSync(join(tmpdir(), 'forgeloop-dev-scenario-'))
    const git = (args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' })
    git(['init', '-q'])
    git(['config', 'user.email', 'test@example.com'])
    git(['config', 'user.name', 'Test'])
    writeFileSync(join(dir, '.gitignore'), '.forgeloop/\n')
    writeFileSync(join(dir, 'README.md'), 'fixture\n')
    git(['add', '-A'])
    git(['commit', '-qm', 'base'])
    return dir
  })
}

function makeRuntime(
  host: ReturnType<typeof devHost>,
  overrides: RawConfig = {},
): ForgeLoopRuntime {
  const config = resolveConfig(
    {
      project: 'demo',
      projectPath: project,
      recordsRoot: join(project, '.forgeloop'),
      owner: 'owner',
      pollSeconds: 1,
      autoAdvance: true,
      agent: { provider: 'fake', model: 'fake' },
      autonomy: {
        enabled: true,
        allowCodeCommit: true,
        commitCheckCommand: ['node', '-e', 'process.exit(0)'],
      },
      ...overrides,
    },
    project,
  )
  const real = nativeDevRunner(host)
  const holder: { current?: ForgeLoopRuntime } = {}
  const fake = otherRoles(() => requireValue(holder.current))
  const runner: AgentLike = {
    run: (request) => (request.role === 'dev' ? real.run(request) : fake.run(request)),
    open: (request) =>
      request.role === 'dev'
        ? real.open(request)
        : (fake.open?.(request) ?? Promise.reject(new Error('unsupported'))),
    resume: (request) =>
      request.role === 'dev' ? real.resume(request) : Promise.reject(new Error('unsupported')),
  }
  holder.current = new ForgeLoopRuntime({
    ctx: {},
    config,
    runner,
    formalTest: controlAwareFormalTest,
  })
  return holder.current
}

async function runNext(reqId: string, action: string) {
  const claimed = requireValue(runtime).repo.claimNextRequest(
    'test-owner',
    new Date().toISOString(),
  )
  expect(claimed, `没有可领取的请求：${action}`).not.toBeNull()
  expect(requireValue(claimed).reqId).toBe(reqId)
  expect(requireValue(claimed).action).toBe(action)
  const outcome = await requireValue(runtime).executeRequest(
    requireValue(claimed),
    new AbortController().signal,
  )
  requireValue(runtime).repo.resolveRequest(
    requireValue(claimed).requestId,
    outcome.state,
    outcome.detail,
    new Date().toISOString(),
  )
  return outcome
}

async function submitAndAnalyze(): Promise<string> {
  const submitted = requireValue(runtime).submit({
    text: '实现一个可验证的小功能',
    by: 'owner',
    source: 'dsh-session:sess-1:msg-1',
  })
  expect(submitted.ok, submitted.message).toBe(true)
  const reqId = stringFieldOf(submitted.data, 'reqId')
  expect((await runNext(reqId, 'analyze')).state).toBe('done')
  // 系统准入后由自动推进队列排一次 advance（与协调器同一条路径）。
  expect(requireValue(runtime).autoQueueRequests()).toContain(reqId)
  return reqId
}

beforeEach(async () => {
  project = await makeProject()
  runtime = undefined
})

afterEach(() => {
  runtime?.close()
  runtime = undefined
  rmSync(project, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('development scenario under MAX limits', () => {
  it(
    'runs slow development turns, extra attempts and a slow formal test without stopping',
    { timeout: 60_000 },
    async () => {
      const host = devHost({ planDelayMs: 200, turnDelayMs: 300, noChangeAttempts: 3 })
      runtime = makeRuntime(host)
      const reqId = await submitAndAnalyze()

      const advance = await runNext(reqId, 'advance')
      expect(advance.state, advance.detail).toBe('done')
      expect(runtime.repo.getRequirement(reqId)?.status).toBe(COMMITTED)

      // 默认 maxTaskAttempts = -1：任务 a 前 3 次没有改动也继续到第 4 次交付。
      const taskTurns = host.turns.filter((turn) => turn.kind === 'task')
      expect(taskTurns.filter((turn) => turn.taskId === 'a')).toHaveLength(4)
      expect(taskTurns.filter((turn) => turn.taskId === 'b')).toHaveLength(1)
      const taskRuns = runtime.repo.taskRuns(reqId, 1)
      expect(taskRuns.map((run) => [run.taskId, run.state])).toEqual([
        ['a', 'delivered'],
        ['b', 'delivered'],
      ])

      // 默认 agent.timeoutSeconds = -1：回合跑满自己的时长，没有被定时器取消。
      expect(host.turns.filter((turn) => turn.kind === 'plan')).toHaveLength(1)
      expect(host.turns.every((turn) => turn.outcome === 'completed')).toBe(true)
      expect(Math.min(...host.turns.map((turn) => turn.elapsedMs))).toBeGreaterThanOrEqual(150)

      // 默认 formalTestTimeoutSeconds = -1：每次 0.6 秒的正式测试跑完才判通过。
      expect(taskRuns.every((run) => run.state !== 'running')).toBe(true)

      // 看板把不限显示为 MAX。
      expect(runtime.statusBoard().requirements[0]?.remainingRounds).toBeNull()
      expect(runtime.repo.failureRounds(reqId)).toHaveLength(0)
    },
  )

  it(
    'cancels the development turn once a positive timeout is configured',
    { timeout: 60_000 },
    async () => {
      const host = devHost({ planDelayMs: 50, turnDelayMs: 2_000, noChangeAttempts: 0 })
      runtime = makeRuntime(host, {
        agent: { provider: 'fake', model: 'fake', timeoutSeconds: 1 },
        maxTaskAttempts: 1,
      })
      const reqId = await submitAndAnalyze()

      const advance = await runNext(reqId, 'advance')
      expect(advance.state).not.toBe('done')
      expect(runtime.repo.getRequirement(reqId)?.status).not.toBe(COMMITTED)
      const runs = runtime.repo.taskRuns(reqId, 1)
      expect(runs.some((run) => run.state === 'blocked')).toBe(true)
      expect(runs.some((run) => run.reason.includes('超时') && run.reason.includes('上限'))).toBe(
        true,
      )
      expect(runs.every((run) => run.state !== 'delivered')).toBe(true)
      expect(host.turns.some((turn) => turn.outcome === 'cancelled')).toBe(true)
      expect(host.attempts()).toBe(1)
    },
  )
})
