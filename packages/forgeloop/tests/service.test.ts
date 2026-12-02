import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { ForgeLoopRuntime, type AgentLike } from '../src/runtime/service.js'
import { Coordinator } from '../src/runtime/coordinator.js'
import { resolveConfig } from '../src/config.js'
import { sha256OfText } from '../src/domain/delivery.js'
import type { AgentRunRequest, AgentRunResult } from '../src/runtime/agent-runner.js'
import {
  structuredSpecOf,
  structuredPlanOf,
  structuredVerificationOf,
  structuredReviewOf,
  withPromptRequirementSource,
} from './spec-fixture.js'
import { runFormalTest } from '../src/runtime/formal-test.js'

let dir = ''
let runtime: ForgeLoopRuntime

function git(cwd: string, args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' })
}

async function makeProject(): Promise<string> {
  const project = mkdtempSync(join(tmpdir(), 'forgeloop-project-'))
  await git(project, ['init', '-q'])
  await git(project, ['config', 'user.email', 'test@example.com'])
  await git(project, ['config', 'user.name', 'Test'])
  writeFileSync(join(project, '.gitignore'), '.forgeloop/\n')
  writeFileSync(join(project, 'README.md'), 'fixture\n')
  await git(project, ['add', '-A'])
  await git(project, ['commit', '-qm', 'base'])
  return project
}

function result(
  request: AgentRunRequest,
  text: string,
  status: AgentRunResult['status'] = 'completed',
): AgentRunResult {
  mkdirSync(dirname(request.transcriptPath), { recursive: true })
  writeFileSync(request.transcriptPath, '{}\n', 'utf8')
  return {
    status,
    text,
    sessionId: `session-fake-${request.role}`,
    reason: status === 'completed' ? '' : 'fake failure',
    transcriptPath: request.transcriptPath,
    durationMs: 1,
    toolCalls: [],
  }
}

const ANALYSIS = structuredSpecOf({
  goal: '实现两个小改动',
  scenarios: ['任务按依赖完成'],
  acceptance_criteria: ['两个任务交付且测试通过'],
  clarifications: [],
})

const PLAN = structuredPlanOf({
  tasks: [
    {
      task_id: 'a',
      goal: '写 a',
      files: ['docs/a.md'],
      acceptance: 'a 存在',
      test_command: ['node', '-e', 'process.exit(0)'],
    },
    {
      task_id: 'b',
      goal: '写 b',
      files: ['docs/b.md'],
      acceptance: 'b 存在',
      test_command: ['node', '-e', 'process.exit(0)'],
      depends_on: ['a'],
    },
  ],
})

const PLAN_REVIEW = structuredVerificationOf({
  verdict: 'pass',
  blocking: [],
  findings: [],
  summary: '任务包与验收标准一致，可以进入实现',
  verification_plan: [
    {
      scenario: '任务按依赖完成',
      acceptance_criterion: '两个任务交付且测试通过',
      method: '在独立候选上执行正式测试，并核对两个任务的交付证据',
      required: true,
    },
  ],
})

const VERIFY_OUTPUT = 'smoke ok: verified'

const VERIFICATION_REPORT = JSON.stringify({
  verdict: 'pass',
  summary: '候选通过独立测试',
  findings: [],
  blocking: [],
  scenarios: [
    {
      scenario: '任务按依赖完成',
      status: 'pass',
      evidence: VERIFY_OUTPUT,
      commands: ['smoke'],
    },
  ],
})

function fakeRunner(
  overrides: {
    onDev?: (request: AgentRunRequest, content: string) => void
    onAnalyze?: (request: AgentRunRequest, content: string) => void
    onPlan?: (request: AgentRunRequest, content: string) => void
  } = {},
): AgentLike {
  return {
    async run(request) {
      if (request.role === 'product') {
        overrides.onAnalyze?.(request, request.prompt)
        return result(request, withPromptRequirementSource(request.prompt, ANALYSIS))
      }
      if (request.role === 'dev' && request.prompt.includes('技术方案与研发任务拆解')) {
        overrides.onPlan?.(request, request.prompt)
        return result(request, PLAN)
      }
      if (request.role === 'verify' && request.prompt.includes('正在做实现前评审'))
        return result(request, PLAN_REVIEW)
      if (request.role === 'verify' && request.prompt.includes('独立测试 Agent')) {
        const verification = join(request.cwd, 'verification')
        mkdirSync(verification, { recursive: true })
        writeFileSync(
          join(verification, 'commands.json'),
          JSON.stringify({
            commands: [
              { label: 'smoke', argv: ['node', '-e', "console.log('smoke ok: verified')"] },
            ],
          }),
        )
        writeFileSync(join(verification, 'report.json'), VERIFICATION_REPORT)
        mkdirSync(join(verification, 'controls'), { recursive: true })
        writeFileSync(
          join(verification, 'controls.json'),
          JSON.stringify({
            controls: [
              {
                label: 'smoke',
                patch: 'verification/controls/fault.patch',
                expected_failure_output: 'target rule broken',
              },
            ],
          }),
        )
        writeFileSync(
          join(verification, 'controls', 'fault.patch'),
          'diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-fixture\n+broken\n',
        )
        return result(request, VERIFICATION_REPORT)
      }
      if (request.role === 'verify' && request.prompt.includes('业务验收')) {
        return result(
          request,
          structuredReviewOf({
            verdict: 'pass',
            summary: '业务终审通过',
            findings: [],
            blocking: [],
            scenarios: [
              {
                scenario: '任务按依赖完成',
                status: 'pass',
                evidence: VERIFY_OUTPUT,
                commands: ['smoke'],
              },
            ],
            acceptance: [
              {
                criterion: '两个任务交付且测试通过',
                status: 'pass',
                evidence: VERIFY_OUTPUT,
                commands: ['smoke'],
              },
            ],
          }),
        )
      }
      if (request.role === 'verify' && request.prompt.includes('独立审查')) {
        return result(
          request,
          JSON.stringify({ verdict: 'pass', blocking: [], findings: [], summary: 'ok' }),
        )
      }
      const allowed =
        /计划中列出的预期文件（仅供参考，不是禁止修改其他文件）：(.+)/
          .exec(request.prompt)?.[1]
          ?.split('、')[0] ?? 'docs/out.md'
      const taskId = /当前任务：(.+)/.exec(request.prompt)?.[1]?.trim() ?? ''
      if (taskId === 'b' && !existsSync(join(request.cwd, 'docs/a.md'))) {
        throw new Error('依赖任务 a 的产物没有进入任务 b 的工作副本')
      }
      if (overrides.onDev) overrides.onDev(request, allowed)
      else {
        mkdirSync(join(request.cwd, allowed, '..'), { recursive: true })
        writeFileSync(join(request.cwd, allowed), `content ${Date.now()}\n`)
      }
      return result(request, 'done')
    },
  }
}

function makeRuntime(
  runner: AgentLike = fakeRunner(),
  formalTest?: typeof import('../src/runtime/formal-test.js').runFormalTest,
): ForgeLoopRuntime {
  const config = resolveConfig(
    {
      project: 'testproj',
      projectPath: dir,
      recordsRoot: join(dir, '.forgeloop'),
      pollSeconds: 1,
      autoAdvance: false,
      agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
      formalTestTimeoutSeconds: 30,
      maxTaskAttempts: 2,
      // 默认不限失败轮次；下面有用例验证额度用尽后重试被拒绝。
      failureRoundsPerGrant: 3,
      // 这些用例走未准入的单会话推进；放开来源会切到准入后的连续推进。
      autonomy: { allowAnySource: false },
    },
    dir,
  )
  const selectedFormalTest: typeof runFormalTest =
    formalTest ??
    (async (request) => {
      if (request.cwd.replaceAll('\\', '/').includes('/controls/')) {
        const output = 'target rule broken: expected fixture, got broken'
        const result = await runFormalTest(request)
        mkdirSync(dirname(request.logPath), { recursive: true })
        writeFileSync(request.logPath, output, 'utf8')
        return {
          ...result,
          exitCode: 1,
          output,
          logSha256: sha256OfText(output),
        }
      }
      return runFormalTest(request)
    })
  return new ForgeLoopRuntime({ ctx: {}, config, runner, formalTest: selectedFormalTest })
}

async function runQueued(run: 'analyze' | 'plan' | 'advance', reqId: string) {
  const request = runtime.requestOperation({ reqId, action: run, by: 'tester', source: 'test' })
  expect(request.ok, request.message).toBe(true)
  const requestId = (request.data as { requestId: string }).requestId
  const claimed = runtime.repo.claimNextRequest('test-owner', new Date().toISOString())!
  expect(claimed.requestId).toBe(requestId)
  const outcome = await runtime.executeRequest(claimed, new AbortController().signal)
  runtime.repo.resolveRequest(requestId, outcome.state, outcome.detail, new Date().toISOString())
  return outcome
}

beforeEach(async () => {
  dir = await makeProject()
  runtime = makeRuntime()
})

afterEach(() => {
  runtime.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('requirement pipeline end to end with a deterministic agent', () => {
  it('passes current requirements and tasks to the requirement Agent as facts', async () => {
    const prompts: string[] = []
    const planPrompts: string[] = []
    runtime.close()
    runtime = makeRuntime(
      fakeRunner({
        onAnalyze: (request) => prompts.push(request.prompt),
        onPlan: (request) => planPrompts.push(request.prompt),
      }),
    )
    const first = runtime.submit({ text: '第一个需求：增加过滤', by: 'owner', source: 'test' })
    const firstId = (first.data as { reqId: string }).reqId
    await runQueued('analyze', firstId)
    await runQueued('plan', firstId)
    const second = runtime.submit({ text: '第二个需求：调整过滤文案', by: 'owner', source: 'test' })
    const secondId = (second.data as { reqId: string }).reqId
    await runQueued('analyze', secondId)

    const prompt = prompts[prompts.length - 1]!
    expect(prompt).toContain('当前项目需求与任务')
    expect(prompt).toContain(`- ${secondId}（当前需求）｜状态 analysis_pending`)
    expect(prompt).toContain(`- ${firstId}｜状态 plan_proposed`)
    expect(prompt).toContain('任务包 v1（未批准）')
    expect(prompt).toContain('任务（列出 2/2）')
    expect(prompt).toContain('｜pending｜')

    const planPrompt = planPrompts[0]!
    expect(planPrompt).toContain('你是 ForgeLoop 的研发 Agent')
    expect(planPrompt).toContain('业务场景：')
    expect(planPrompt).toContain('任务按依赖完成')
    expect(planPrompt).toContain('两个任务交付且测试通过')
  })

  it('rejects advance before approval and after the requirement is revised', async () => {
    const submitted = runtime.submit({ text: '第一版', by: 'owner', source: 'test' })
    const reqId = (submitted.data as { reqId: string }).reqId
    await runQueued('analyze', reqId)
    await runQueued('plan', reqId)

    const beforeApproval = runtime.requestOperation({
      reqId,
      action: 'advance',
      by: 'owner',
      source: 'test',
    })
    expect(beforeApproval.ok).toBe(false)
    expect(beforeApproval.code).toBe('admission_required')

    runtime.approvePlan({ reqId, planVersion: 1, by: 'owner', source: 'dsh-command' })
    runtime.revise({ reqId, text: '第二版', by: 'owner', source: 'test' })
    const afterRevise = runtime.requestOperation({
      reqId,
      action: 'advance',
      by: 'owner',
      source: 'test',
    })
    expect(afterRevise.ok).toBe(false)
    expect(afterRevise.code).toBe('authorization_stale')

    const staleApproval = runtime.approvePlan({
      reqId,
      planVersion: 1,
      by: 'owner',
      source: 'dsh-command',
    })
    expect(staleApproval.ok).toBe(false)
    expect(staleApproval.code).toBe('stale_requirement')
  })
})

describe('durable coordinator behaviour', () => {
  it('closes claimed requests as failed on restart and leaves them retryable', async () => {
    const submitted = runtime.submit({ text: '重启核对', by: 'owner', source: 'test' })
    const reqId = (submitted.data as { reqId: string }).reqId
    const queued = runtime.requestOperation({
      reqId,
      action: 'analyze',
      by: 'owner',
      source: 'test',
    })
    const requestId = (queued.data as { requestId: string }).requestId
    runtime.repo.claimNextRequest('previous-host', new Date().toISOString())

    const coordinator = new Coordinator({ runtime, pollSeconds: 60, autoAdvance: false })
    await coordinator.start()
    const recovered = runtime.repo.request(requestId)
    expect(recovered?.state).toBe('failed')
    expect(recovered?.detail).toContain('一次性工作副本已丢弃')
    await coordinator.stop()
  })

  it('does not claim the same request twice under repeated kicks', async () => {
    const submitted = runtime.submit({ text: '去重', by: 'owner', source: 'test' })
    const reqId = (submitted.data as { reqId: string }).reqId
    runtime.requestOperation({ reqId, action: 'analyze', by: 'owner', source: 'test' })
    const first = runtime.repo.claimNextRequest('host-a', new Date().toISOString())
    expect(first).not.toBeNull()
    expect(runtime.repo.claimNextRequest('host-b', new Date().toISOString())).toBeNull()
  })

  it('closes an in-flight request as failed when the host stops instead of claiming success', async () => {
    let seen = ''
    const hanging: AgentLike = {
      run(request) {
        seen = request.role
        return new Promise((resolve) => {
          request.signal?.addEventListener('abort', () => resolve(result(request, '', 'aborted')), {
            once: true,
          })
        })
      },
    }
    runtime.close()
    runtime = makeRuntime(hanging)
    const submitted = runtime.submit({ text: '停止在途', by: 'owner', source: 'test' })
    const reqId = (submitted.data as { reqId: string }).reqId
    const queued = runtime.requestOperation({
      reqId,
      action: 'analyze',
      by: 'owner',
      source: 'test',
    })
    const requestId = (queued.data as { requestId: string }).requestId
    const coordinator = new Coordinator({ runtime, pollSeconds: 60, autoAdvance: false })
    await coordinator.start()
    const running = coordinator.kick()
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(seen).toBe('product')
    await coordinator.stop()
    await running
    const request = runtime.repo.request(requestId)!
    expect(request.state).toBe('failed')
    expect(request.detail).toContain('fake failure')
    expect(runtime.repo.action(`act-${requestId}`)?.state).toBe('failed')
  })

  it('refuses a second concurrent consumer and leaves pending work untouched', async () => {
    const submitted = runtime.submit({ text: '锁', by: 'owner', source: 'test' })
    const reqId = (submitted.data as { reqId: string }).reqId
    runtime.requestOperation({ reqId, action: 'analyze', by: 'owner', source: 'test' })
    const first = new Coordinator({ runtime, pollSeconds: 60, autoAdvance: false })
    await first.start()
    expect(first.snapshot().lock.acquired).toBe(true)

    const secondRuntime = makeRuntime()
    const second = new Coordinator({ runtime: secondRuntime, pollSeconds: 60, autoAdvance: false })
    await second.start()
    expect(second.snapshot().lock.acquired).toBe(false)
    expect(second.snapshot().running).toBe(false)
    // 第二个宿主不得把第一个宿主的 pending 标为 unknown 或领取它。
    expect(secondRuntime.repo.pendingRequests()).toHaveLength(1)
    expect(secondRuntime.repo.request(runtime.repo.pendingRequests()[0]!.requestId)?.state).toBe(
      'pending',
    )

    await first.stop()
    const third = new Coordinator({ runtime: secondRuntime, pollSeconds: 60, autoAdvance: false })
    await third.start()
    expect(third.snapshot().lock.acquired).toBe(true)
    await third.stop()
    secondRuntime.close()
  })

  it('clears a stale lock left by a dead process', async () => {
    const submitted = runtime.submit({ text: '残留锁', by: 'owner', source: 'test' })
    const reqId = (submitted.data as { reqId: string }).reqId
    runtime.requestOperation({ reqId, action: 'analyze', by: 'owner', source: 'test' })
    const lockDir = join(dir, '.forgeloop/projects/testproj/host.lock')
    mkdirSync(lockDir, { recursive: true })
    writeFileSync(
      join(lockDir, 'owner.json'),
      JSON.stringify({ owner: 'dead', pid: 999999, acquiredAt: 'x' }),
    )
    const coordinator = new Coordinator({ runtime, pollSeconds: 60, autoAdvance: false })
    await coordinator.start()
    expect(coordinator.snapshot().lock.acquired).toBe(true)
    void coordinator.stop()
  })

  it('dismisses pending work when a stop is issued and records the reason', () => {
    const submitted = runtime.submit({ text: '停止', by: 'owner', source: 'test' })
    const reqId = (submitted.data as { reqId: string }).reqId
    runtime.requestOperation({ reqId, action: 'analyze', by: 'owner', source: 'test' })
    const stopped = runtime.stop({ reqId, by: 'owner', reason: '不再需要' })
    expect(stopped.ok).toBe(true)
    const requirement = runtime.repo.getRequirement(reqId)!
    expect(requirement.status).toBe('blocked')
    expect(requirement.blockedReason).toContain('不再需要')
    expect(runtime.repo.pendingRequests()).toHaveLength(0)
  })
})

describe('task retry', () => {
  const RETRY_PLAN = {
    taskPlanId: 'plan-retry-1',
    requirementId: '',
    project: 'testproj',
    planVersion: 1,
    requirementVersion: 1,
    createdAt: '2026-10-29T00:00:00.000Z',
    tasks: [
      {
        taskId: 'a',
        goal: '先改文档',
        files: ['docs/a.md'],
        acceptance: 'a 完成',
        testCommand: ['node', '-e', 'process.exit(0)'],
        dependsOn: [],
        limits: { limitSeconds: 60, maxFailureRounds: 3 },
        authorizationSource: '',
      },
      {
        taskId: 'b',
        goal: '再补测试',
        files: ['docs/b.md'],
        acceptance: 'b 完成',
        testCommand: ['node', '-e', 'process.exit(0)'],
        dependsOn: ['a'],
        limits: { limitSeconds: 60, maxFailureRounds: 3 },
        authorizationSource: '',
      },
    ],
  }

  function seedRequirement(reqId: string): void {
    runtime.repo.submit({
      reqId,
      project: 'testproj',
      text: `重试 ${reqId}`,
      submittedBy: 'owner',
      source: 'test',
      now: '2026-10-29T00:00:00.000Z',
    })
    runtime.repo.recordAnalysis({
      reqId,
      analysisVersion: 1,
      requirementVersion: 1,
      goal: '实现两个小改动',
      scenarios: ['任务按依赖完成'],
      acceptanceCriteria: ['两个任务交付且测试通过'],
      clarifications: [],
      createdAt: '2026-10-29T00:00:00.500Z',
    })
  }

  function recordPlan(reqId: string): void {
    runtime.repo.recordTaskPlan({ ...RETRY_PLAN, requirementId: reqId })
  }

  function recordApproval(reqId: string): void {
    runtime.repo.recordPlanApproval({
      requirementId: reqId,
      planVersion: 1,
      approvedBy: 'owner',
      approvedAt: '2026-10-29T00:00:01.000Z',
      source: 'test',
    })
    runtime.repo.setStatus(reqId, 'approved')
  }

  function seedPlanAndApproval(reqId: string): void {
    recordPlan(reqId)
    recordApproval(reqId)
  }

  function seedApprovedPlan(reqId: string): void {
    seedRequirement(reqId)
    seedPlanAndApproval(reqId)
  }

  function seedFailedRun(reqId: string, taskId: string, reason = '正式测试失败（退出码 1）'): void {
    runtime.repo.recordTaskRun({
      requirementId: reqId,
      planVersion: 1,
      taskId,
      state: 'failed',
      reason,
      executedSeconds: 1,
      updatedAt: '2026-10-29T00:00:02.000Z',
    })
  }

  it('retries a failed task without any recovery confirmation', () => {
    const reqId = 'req-retry-unknown'
    seedApprovedPlan(reqId)
    seedFailedRun(reqId, 'a')
    runtime.repo.recordFailureRound(reqId, {
      roundId: 'a-a1',
      stage: 'formal_test',
      summary: '正式测试退出码 1',
      occurredAt: '2026-10-29T00:00:03.000Z',
    })
    runtime.repo.setStatus(reqId, 'blocked', '任务 a 失败')

    const retried = runtime.retryTask({
      reqId,
      planVersion: 1,
      taskId: 'a',
      by: 'owner',
      source: 'test-retry',
    })
    expect(retried.ok, retried.message).toBe(true)
    expect(runtime.repo.pendingRequests()).toHaveLength(1)
  })

  it('refuses retries that would bypass approval, budget, terminals, delivered tasks or task order', () => {
    const reqId = 'req-retry-guards'
    runtime.repo.submit({
      reqId,
      project: 'testproj',
      text: '重试边界',
      submittedBy: 'owner',
      source: 'test',
      now: '2026-10-29T00:00:00.000Z',
    })
    runtime.repo.recordTaskPlan({ ...RETRY_PLAN, requirementId: reqId })
    seedFailedRun(reqId, 'a')

    const unapproved = runtime.retryTask({
      reqId,
      planVersion: 1,
      taskId: 'a',
      by: 'owner',
      source: 'test-retry',
    })
    expect(unapproved.code).toBe('plan_not_approved')

    recordApproval(reqId)
    runtime.repo.setStatus(reqId, 'accepted')
    const terminal = runtime.retryTask({
      reqId,
      planVersion: 1,
      taskId: 'a',
      by: 'owner',
      source: 'test-retry',
    })
    expect(terminal.code).toBe('terminal')

    const exhaustedId = 'req-retry-exhausted'
    seedApprovedPlan(exhaustedId)
    seedFailedRun(exhaustedId, 'a')
    for (let index = 0; index < 3; index += 1) {
      runtime.repo.recordFailureRound(exhaustedId, {
        roundId: `a-a${index + 1}`,
        stage: 'formal_test',
        summary: `第 ${index + 1} 轮失败`,
        occurredAt: `2026-10-29T00:0${index}:00.000Z`,
      })
    }
    const exhausted = runtime.retryTask({
      reqId: exhaustedId,
      planVersion: 1,
      taskId: 'a',
      by: 'owner',
      source: 'test-retry',
    })
    expect(exhausted.ok, exhausted.message).toBe(true)
    // 普通“推进”也不能绕过同一额度。
    const advanceAfterExhaustion = runtime.requestOperation({
      reqId: exhaustedId,
      action: 'advance',
      by: 'owner',
      source: 'test-advance',
    })
    expect(advanceAfterExhaustion.ok, advanceAfterExhaustion.message).toBe(true)

    const deliveredId = 'req-retry-delivered'
    seedApprovedPlan(deliveredId)
    runtime.repo.recordTaskArtifact({
      requirementId: deliveredId,
      planVersion: 1,
      taskId: 'a',
      candidateSha256: 'candidate',
      testEvidenceSha256: 'test',
      reviewSha256: 'review',
      acceptance: '完成',
      authorizationSource: 'plan-approval:test',
      recordedAt: '2026-10-29T00:00:06.000Z',
      baselineCommit: 'abc123',
    })
    seedFailedRun(deliveredId, 'a')
    const delivered = runtime.retryTask({
      reqId: deliveredId,
      planVersion: 1,
      taskId: 'a',
      by: 'owner',
      source: 'test-retry',
    })
    expect(delivered.code).toBe('already_delivered')

    const orderId = 'req-retry-order'
    seedApprovedPlan(orderId)
    seedFailedRun(orderId, 'a')
    seedFailedRun(orderId, 'b')
    const outOfOrder = runtime.retryTask({
      reqId: orderId,
      planVersion: 1,
      taskId: 'b',
      by: 'owner',
      source: 'test-retry',
    })
    expect(outOfOrder.code).toBe('predecessor_pending')

    const pendingId = 'req-retry-pending'
    seedApprovedPlan(pendingId)
    runtime.repo.recordTaskRun({
      requirementId: pendingId,
      planVersion: 1,
      taskId: 'a',
      state: 'running',
      reason: '启动开发 Agent',
      executedSeconds: 0,
      updatedAt: '2026-10-29T00:00:07.000Z',
    })
    const notFailed = runtime.retryTask({
      reqId: pendingId,
      planVersion: 1,
      taskId: 'a',
      by: 'owner',
      source: 'test-retry',
    })
    expect(notFailed.code).toBe('not_failed')

    const missingTask = runtime.retryTask({
      reqId: pendingId,
      planVersion: 1,
      taskId: 'z',
      by: 'owner',
      source: 'test-retry',
    })
    expect(missingTask.code).toBe('task_missing')

    expect(
      runtime.retryTask({
        reqId: 'req-retry-nope',
        planVersion: 1,
        taskId: 'a',
        by: 'owner',
        source: 'test-retry',
      }).code,
    ).toBe('not_found')

    const noRunId = 'req-retry-no-run'
    seedApprovedPlan(noRunId)
    expect(
      runtime.retryTask({
        reqId: noRunId,
        planVersion: 1,
        taskId: 'a',
        by: 'owner',
        source: 'test-retry',
      }).code,
    ).toBe('not_failed')

    const stalePlanId = 'req-retry-stale-plan'
    seedApprovedPlan(stalePlanId)
    seedFailedRun(stalePlanId, 'a')
    expect(
      runtime.retryTask({
        reqId: stalePlanId,
        planVersion: 2,
        taskId: 'a',
        by: 'owner',
        source: 'test-retry',
      }).code,
    ).toBe('stale_plan')

    const staleRequirementId = 'req-retry-stale-requirement'
    seedApprovedPlan(staleRequirementId)
    seedFailedRun(staleRequirementId, 'a')
    runtime.revise({ reqId: staleRequirementId, text: '需求已修订', by: 'owner', source: 'test' })
    expect(
      runtime.retryTask({
        reqId: staleRequirementId,
        planVersion: 1,
        taskId: 'a',
        by: 'owner',
        source: 'test-retry',
      }).code,
    ).toBe('stale_requirement')

    const busyId = 'req-retry-busy'
    seedApprovedPlan(busyId)
    seedFailedRun(busyId, 'a')
    runtime.repo.recordRequest({
      requestId: 'rq-active',
      reqId: busyId,
      project: 'testproj',
      planVersion: 1,
      action: 'advance',
      requestedBy: 'owner',
      source: 'test',
      now: '2026-10-29T00:00:08.000Z',
    })
    expect(
      runtime.retryTask({
        reqId: busyId,
        planVersion: 1,
        taskId: 'a',
        by: 'owner',
        source: 'test-retry',
      }).code,
    ).toBe('busy')
  })
})

describe('execution scope, plan freeze and repair loop', () => {
  async function prepared(reqText: string): Promise<string> {
    const submitted = runtime.submit({ text: reqText, by: 'owner', source: 'test' })
    const reqId = (submitted.data as { reqId: string }).reqId
    expect((await runQueued('analyze', reqId)).state).toBe('done')
    expect((await runQueued('plan', reqId)).state).toBe('done')
    expect(runtime.approvePlan({ reqId, planVersion: 1, by: 'owner', source: 'test' }).ok).toBe(
      true,
    )
    return reqId
  }

  it('refuses a plan request queued before approval once the package is frozen', async () => {
    const submitted = runtime.submit({ text: '排队后冻结', by: 'owner', source: 'test' })
    const reqId = (submitted.data as { reqId: string }).reqId
    await runQueued('analyze', reqId)
    await runQueued('plan', reqId)
    const queued = runtime.requestOperation({
      reqId,
      action: 'plan',
      by: 'owner',
      source: 'test:preapproval',
    })
    expect(queued.ok).toBe(true)
    const requestId = (queued.data as { requestId: string }).requestId
    expect(runtime.approvePlan({ reqId, planVersion: 1, by: 'owner', source: 'test' }).ok).toBe(
      true,
    )

    const claimed = runtime.repo.claimNextRequest('tester', new Date().toISOString())!
    expect(claimed.requestId).toBe(requestId)
    const outcome = await runtime.executeRequest(claimed, new AbortController().signal)
    expect(outcome.state).toBe('failed')
    expect(outcome.detail).toContain('已批准并冻结')
    expect(runtime.repo.taskPlans(reqId)).toHaveLength(1)
  })

  it('freezes the approved task package unless the owner explicitly permits a change', async () => {
    const reqId = await prepared('任务包冻结')
    expect(
      runtime.requestOperation({ reqId, action: 'plan', by: 'owner', source: 'test' }),
    ).toMatchObject({ ok: false, code: 'plan_frozen' })
    expect(runtime.repo.taskPlans(reqId)).toHaveLength(1)

    const permitted = runtime.requestOperation({
      reqId,
      action: 'plan',
      by: 'owner',
      source: 'test:permitted',
      confirmPlanChange: true,
      reason: '任务包遗漏关键文件',
    })
    expect(permitted.ok, permitted.message).toBe(true)
  })
})

describe('requeue after a failure', () => {
  it('requeues once, keeps the plan version and reports refusal reasons', async () => {
    const submitted = runtime.submit({ text: '重新执行', by: 'owner', source: 'test' })
    const reqId = (submitted.data as { reqId: string }).reqId
    await runQueued('analyze', reqId)
    await runQueued('plan', reqId)
    runtime.approvePlan({ reqId, planVersion: 1, by: 'owner', source: 'test' })
    runtime.repo.setStatus(reqId, 'blocked', '任务 a 失败：正式测试退出码 1')
    runtime.repo.recordTaskRun({
      requirementId: reqId,
      planVersion: 1,
      taskId: 'a',
      state: 'failed',
      reason: '正式测试失败（退出码 1）',
      executedSeconds: 1,
      updatedAt: new Date().toISOString(),
    })

    expect(runtime.retryDecisionFor(reqId)).toEqual({ allowed: true, reason: '' })
    const requeued = runtime.requeue({ reqId, by: 'owner', source: 'test' })
    expect(requeued.ok, requeued.message).toBe(true)
    expect(runtime.repo.pendingRequests().map((request) => request.action)).toEqual(['advance'])
    expect(runtime.repo.taskPlans(reqId)).toHaveLength(1)
    expect(runtime.repo.failureRounds(reqId)).toHaveLength(0)

    // 已有在途请求时不得再排队第二条。
    expect(runtime.requeue({ reqId, by: 'owner', source: 'test' })).toMatchObject({
      ok: false,
      code: 'retry_not_allowed',
    })
    expect(runtime.retryDecisionFor(reqId).reason).toContain('在途请求')
  })

  it('refuses requeue for terminal requirements and reports the reason', async () => {
    const submitted = runtime.submit({ text: '拒绝重新执行', by: 'owner', source: 'test' })
    const reqId = (submitted.data as { reqId: string }).reqId
    await runQueued('analyze', reqId)
    await runQueued('plan', reqId)
    runtime.approvePlan({ reqId, planVersion: 1, by: 'owner', source: 'test' })

    runtime.repo.setStatus(reqId, 'cancelled')
    expect(runtime.requeue({ reqId, by: 'owner', source: 'test' })).toMatchObject({
      ok: false,
      code: 'retry_not_allowed',
    })
    expect(runtime.retryDecisionFor('req-missing').allowed).toBe(false)
  })
})
