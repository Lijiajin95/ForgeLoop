import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { evidenceDir, resolveConfig } from '../src/config.js'
import type { AdmissionDecision } from '../src/domain/admission.js'
import type { TaskPlan } from '../src/domain/task-plan.js'
import { ForgeLoopRuntime, type AgentLike } from '../src/runtime/service.js'
import type { AgentRunRequest, AgentRunResult, AgentSession } from '../src/runtime/agent-runner.js'
import { structuredSpecOf, withPromptRequirementSource } from './spec-fixture.js'

const NOW = '2026-12-18T10:00:00.000Z'
const roots: string[] = []
const runtimes: ForgeLoopRuntime[] = []

afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.close()
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

function git(cwd: string, args: readonly string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' })
}

function makeRuntime(options: { runner?: AgentLike; now?: () => Date; gitRepo?: boolean } = {}): {
  runtime: ForgeLoopRuntime
  dir: string
} {
  const dir = mkdtempSync(join(tmpdir(), 'forgeloop-scenario-'))
  roots.push(dir)
  if (options.gitRepo === true) {
    writeFileSync(join(dir, '.gitignore'), '.forgeloop/\n')
    writeFileSync(join(dir, 'README.md'), 'fixture\n')
    git(dir, ['init', '-q'])
    git(dir, ['config', 'user.email', 'test@example.com'])
    git(dir, ['config', 'user.name', 'Test'])
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-qm', 'base'])
  }
  const config = resolveConfig(
    {
      project: 'demo',
      projectPath: dir,
      recordsRoot: join(dir, '.forgeloop'),
      owner: 'owner',
      pollSeconds: 3600,
      autoAdvance: false,
      agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
      formalTestTimeoutSeconds: 30,
      autonomy: {
        enabled: true,
        allowAnySource: true,
        requireOwner: false,
        allowCodeCommit: true,
        commitCheckCommand: ['node', '-e', 'process.exit(0)'],
      },
    },
    dir,
  )
  const runner = options.runner
  const now = options.now
  const runtime = new ForgeLoopRuntime({
    ctx: {},
    config,
    ...(runner === undefined ? {} : { runner }),
    ...(now === undefined ? {} : { now }),
  })
  runtimes.push(runtime)
  return { runtime, dir }
}

function seedRequirement(runtime: ForgeLoopRuntime, reqId: string, source = 'test:trusted'): void {
  runtime.repo.submit({
    reqId,
    project: 'demo',
    text: `需求 ${reqId}`,
    submittedBy: 'owner',
    source,
    now: NOW,
  })
}

function seedAnalysis(runtime: ForgeLoopRuntime, reqId: string): void {
  runtime.repo.recordAnalysis({
    reqId,
    analysisVersion: 1,
    requirementVersion: 1,
    goal: '实现目标',
    scenarios: ['场景一'],
    businessRules: [],
    exceptions: [],
    nonGoals: [],
    acceptanceCriteria: ['验收一'],
    clarifications: [],
    createdAt: NOW,
  })
}

function oneTaskPlan(reqId: string): TaskPlan {
  return {
    taskPlanId: `plan-${reqId}`,
    requirementId: reqId,
    project: 'demo',
    planVersion: 1,
    requirementVersion: 1,
    createdAt: NOW,
    tasks: [
      {
        taskId: 't1',
        goal: '实现功能',
        files: ['docs/a.md'],
        acceptance: '验收一',
        testCommand: ['node', '-e', 'process.exit(0)'],
        dependsOn: [],
        limits: { limitSeconds: -1, maxFailureRounds: -1 },
        authorizationSource: '',
      },
    ],
  }
}

function analysisRunner(): AgentLike {
  return {
    run(request) {
      return Promise.resolve<AgentRunResult>({
        status: 'completed',
        text: withPromptRequirementSource(
          request.prompt,
          structuredSpecOf({
            goal: '实现目标',
            scenarios: ['场景一'],
            acceptance_criteria: ['验收一'],
            clarifications: [],
          }),
        ),
        sessionId: 'session-product',
        reason: '',
        transcriptPath: request.transcriptPath,
        durationMs: 1,
        toolCalls: [],
      })
    },
  }
}

function turnResult(
  transcriptPath: string,
  status: AgentRunResult['status'],
  text: string,
  reason = '',
): AgentRunResult {
  return {
    status,
    text,
    sessionId: 'session-scenario',
    reason,
    transcriptPath,
    durationMs: 1,
    toolCalls: [],
  }
}

describe('runtime service boundary scenarios', () => {
  it('explains impact for an unapproved plan and omits an empty requirement source', async () => {
    const seen: AgentRunRequest[] = []
    const runner: AgentLike = {
      run(request) {
        seen.push(request)
        return Promise.resolve<AgentRunResult>(
          turnResult(request.transcriptPath, 'completed', '推断结果'),
        )
      },
    }
    const { runtime } = makeRuntime({ runner })
    const reqId = 'req-impact-unapproved'
    seedRequirement(runtime, reqId, '')
    runtime.repo.recordTaskPlan(oneTaskPlan(reqId))
    const outcome = await runtime.impact(reqId, { explain: true })
    expect(outcome).toMatchObject({
      ok: true,
      data: {
        explainRequested: true,
        facts: { plans: [{ planVersion: 1 }], approvals: [] },
        inference: { status: 'completed', text: '推断结果' },
      },
    })
    expect(seen).toHaveLength(1)
    expect(seen[0]).not.toHaveProperty('source')

    const raced = 'req-impact-missing-requirement'
    seedRequirement(runtime, raced)
    runtime.repo.recordTaskPlan(oneTaskPlan(raced))
    const visible = runtime.repo.getRequirement(raced)
    if (visible === null) throw new Error('缺少需求')
    const lookup = vi.spyOn(runtime.repo, 'getRequirement')
    lookup.mockReturnValueOnce(visible).mockReturnValueOnce(null)
    try {
      expect(await runtime.impact(raced, { explain: true })).toMatchObject({
        ok: true,
        data: { inference: { status: 'completed' } },
      })
    } finally {
      lookup.mockRestore()
    }
    expect(seen).toHaveLength(2)
    expect(seen[1]).not.toHaveProperty('source')
  })

  it('covers analysis assumptions, admission recording and a requirement disappearance race', async () => {
    const { runtime } = makeRuntime({ runner: analysisRunner() })
    const legacy = 'req-legacy-assumption'
    seedRequirement(runtime, legacy)
    seedAnalysis(runtime, legacy)
    expect(runtime.repo.latestAnalysis(legacy)?.assumptions).toBeUndefined()
    expect(
      runtime.recordAssumptionResult({
        reqId: legacy,
        assumptionId: 'AS-1',
        status: 'validated',
        evidence: '访谈记录',
        by: 'owner',
      }),
    ).toEqual({ ok: false, code: 'not_found', message: '分析 v1 没有假设 AS-1' })

    const same = 'req-admit-same'
    const codeChanged = 'req-admit-code'
    const decisionChanged = 'req-admit-decision'
    const template = 'req-admit-template'
    for (const reqId of [template, same, codeChanged, decisionChanged])
      seedRequirement(runtime, reqId)
    const templateOutcome = await runtime.analyzeRequirement(template)
    expect(templateOutcome.ok, templateOutcome.message).toBe(true)
    const admitted = runtime.admissionDecision(template)
    if (admitted === null) throw new Error('缺少准入结论')
    const seed = (reqId: string, decision: AdmissionDecision, decidedBy: string): void => {
      runtime.repo.recordAdmission({
        requirementId: reqId,
        requirementVersion: 1,
        decision,
        decidedBy,
        createdAt: NOW,
      })
    }
    seed(same, admitted, 'seed:matching')
    seed(codeChanged, { ...admitted, code: 'legacy_admit' }, 'seed:code')
    seed(decisionChanged, { ...admitted, admit: false, code: 'admitted' }, 'seed:decision')
    for (const reqId of [same, codeChanged, decisionChanged]) {
      const outcome = await runtime.analyzeRequirement(reqId)
      expect(outcome.ok, outcome.message).toBe(true)
    }
    expect(runtime.repo.admissionsFor(same)).toMatchObject([
      { decision: 'admit', code: 'admitted', decidedBy: 'seed:matching' },
    ])
    expect(runtime.repo.admissionsFor(codeChanged)).toMatchObject([
      { code: 'legacy_admit' },
      { decision: 'admit', code: 'admitted', decidedBy: 'system:admission' },
    ])
    expect(runtime.repo.admissionsFor(decisionChanged)).toMatchObject([
      { decision: 'block' },
      { decision: 'admit', code: 'admitted', decidedBy: 'system:admission' },
    ])

    const race = 'req-analysis-race'
    seedRequirement(runtime, race)
    runtime.repo.db
      .prepare(
        `CREATE TEMP TRIGGER remove_after_specified AFTER UPDATE ON requirements ` +
          `WHEN NEW.req_id = '${race}' AND NEW.status = 'specified' ` +
          `BEGIN DELETE FROM requirements WHERE req_id = NEW.req_id; END`,
      )
      .run()
    const outcome = await runtime.analyzeRequirement(race)
    expect(outcome).toMatchObject({ ok: true, code: 'ok', requirement: null })
    expect(outcome.analysis).toMatchObject({ analysisVersion: 1, requirementVersion: 1 })
    expect(runtime.repo.getRequirement(race)).toBeNull()
  })

  it('omits an empty prior test log from the dev prompt and records zero elapsed time at a frozen clock', async () => {
    const prompts: string[] = []
    const verificationPlan = JSON.stringify({
      scenarios: [
        {
          scenario: '场景一',
          acceptance_criterion: '验收一',
          method: '验证场景一',
          required: true,
          checks: [],
        },
      ],
    })
    const runner: AgentLike = {
      run(request) {
        return Promise.resolve<AgentRunResult>(
          turnResult(request.transcriptPath, 'completed', '{}'),
        )
      },
      open(request) {
        return Promise.resolve<AgentSession>({
          sessionId: `session-${request.role}`,
          send(turn) {
            if (request.role === 'verify')
              return Promise.resolve<AgentRunResult>(
                turnResult(turn.transcriptPath, 'completed', verificationPlan),
              )
            prompts.push(turn.prompt)
            return Promise.resolve<AgentRunResult>(
              turnResult(turn.transcriptPath, 'aborted', '', 'stopped'),
            )
          },
          close: () => Promise.resolve(),
        })
      },
    }
    const clock = new Date(NOW)
    const { runtime } = makeRuntime({ runner, now: () => clock, gitRepo: true })
    const reqId = 'req-prior-log-empty'
    seedRequirement(runtime, reqId)
    seedAnalysis(runtime, reqId)
    const admitted = runtime.admissionDecision(reqId)
    if (admitted === null) throw new Error('缺少准入结论')
    runtime.repo.recordAdmission({
      requirementId: reqId,
      requirementVersion: 1,
      decision: admitted,
      decidedBy: 'seed:execution',
      createdAt: NOW,
    })
    runtime.repo.recordTaskPlan(oneTaskPlan(reqId))
    runtime.repo.recordTaskRun({
      requirementId: reqId,
      planVersion: 1,
      taskId: 't1',
      state: 'failed',
      reason: '',
      executedSeconds: 0,
      updatedAt: NOW,
    })
    const taskDir = evidenceDir(runtime.config, reqId, 1, 't1')
    mkdirSync(taskDir, { recursive: true })
    writeFileSync(join(taskDir, 'formal-test.log'), '  \n')
    runtime.repo.recordRequest({
      requestId: 'rq-empty-log',
      reqId,
      project: 'demo',
      planVersion: 1,
      action: 'advance',
      requestedBy: 'owner',
      source: 'test',
      now: NOW,
    })
    const claimed = runtime.repo.claimNextRequest('test-owner', NOW)
    if (claimed === null) throw new Error('缺少待执行推进请求')
    const outcome = await runtime.executeRequest(claimed, new AbortController().signal)
    expect(outcome.state, outcome.detail).toBe('failed')
    expect(outcome.detail).toContain('研发回合被停止')
    expect(prompts.some((prompt) => prompt.includes('上一次任务运行（failed）：未记录原因'))).toBe(
      true,
    )
    expect(prompts.some((prompt) => prompt.includes('正式测试日志尾部'))).toBe(false)
    expect(runtime.repo.taskRuns(reqId, 1)[0]).toMatchObject({
      state: 'blocked',
      executedSeconds: 0,
    })
  })
})
