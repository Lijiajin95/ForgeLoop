import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { resolveConfig, type ForgeLoopConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { ExecutionDev, type ExecutionDevDeps } from '../src/runtime/execution-dev.js'
import type { AgentRunResult, AgentSession, AgentTurnRequest } from '../src/runtime/agent-runner.js'
import type { Requirement, RequirementAnalysis } from '../src/domain/requirement.js'
import type { PlannedTask, TaskPlan } from '../src/domain/task-plan.js'

const NOW = '2026-11-03T10:00:00.000Z'
const REQ = 'req-dispatch'
const REQ_DEV = 'req-dev'
let root = ''
let config: ForgeLoopConfig
let repo: Repository

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-scenario-dispatch-'))
  config = resolveConfig(
    {
      project: 'demo',
      projectPath: root,
      recordsRoot: join(root, '.forgeloop'),
      agent: { timeoutSeconds: 10 },
    },
    root,
  )
  repo = new Repository(Database.open(join(root, 'records.sqlite')))
})

afterEach(() => {
  repo.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

function requirementOf(texts: readonly string[] = ['实现改动']): Requirement {
  return {
    reqId: REQ,
    project: 'demo',
    status: 'specified',
    blockedReason: '',
    versions: texts.map((text, index) => ({
      version: index + 1,
      text,
      createdAt: NOW,
      revisedBy: 'owner',
      source: 'test',
    })),
    submittedBy: 'owner',
    source: 'test',
  }
}

function taskOf(): PlannedTask {
  return {
    taskId: 'a',
    goal: '写文档',
    files: ['docs/a.md'],
    acceptance: '文档存在',
    testCommand: ['node', '-e', '0'],
    dependsOn: [],
    limits: { limitSeconds: 60, maxFailureRounds: 3 },
    authorizationSource: 'test',
  }
}

function planOf(requirementVersion = 1): TaskPlan {
  return {
    taskPlanId: 'plan-1',
    requirementId: REQ,
    project: 'demo',
    planVersion: 1,
    requirementVersion,
    tasks: [taskOf()],
    createdAt: NOW,
  }
}

function analysisOf(requirementVersion: number): RequirementAnalysis {
  return {
    analysisVersion: 1,
    requirementVersion,
    goal: '实现改动',
    scenarios: ['完成'],
    acceptanceCriteria: ['通过'],
    clarifications: [],
    createdAt: NOW,
  }
}

function agentResult(
  turn: AgentTurnRequest,
  overrides: Partial<AgentRunResult> = {},
): AgentRunResult {
  return {
    status: 'completed',
    text: '{"mode":"independent"}',
    sessionId: 'session-dev',
    reason: '',
    transcriptPath: turn.transcriptPath,
    durationMs: 1,
    toolCalls: [],
    ...overrides,
  }
}

function scriptedSession(
  handler: (turn: AgentTurnRequest, call: number) => AgentRunResult,
): AgentSession & { turns: AgentTurnRequest[] } {
  const turns: AgentTurnRequest[] = []
  return {
    sessionId: 'session-dev',
    turns,
    send(turn: AgentTurnRequest) {
      turns.push(turn)
      return Promise.resolve(handler(turn, turns.length))
    },
    close() {
      return Promise.resolve()
    },
  }
}

function execRequirement(texts: readonly string[] = ['实现改动']): Requirement {
  return { ...requirementOf(texts), reqId: REQ_DEV, status: 'developing' }
}

function execTask(): PlannedTask {
  return { ...taskOf(), taskId: 't1' }
}

function execPlan(requirementVersion = 1): TaskPlan {
  return {
    ...planOf(requirementVersion),
    taskPlanId: 'plan-dev',
    requirementId: REQ_DEV,
    tasks: [execTask()],
  }
}

function makeDev(formalTest: ExecutionDevDeps['formalTest']): ExecutionDev {
  return new ExecutionDev({
    config,
    repo,
    now: () => NOW,
    recordRun: (reqId, plan, task, outcome) => {
      repo.recordTaskRun({
        requirementId: reqId,
        planVersion: plan.planVersion,
        taskId: task.taskId,
        state: outcome.state,
        reason: outcome.reason,
        executedSeconds: 0,
        updatedAt: NOW,
      })
    },
    previousTaskFailure: () => '',
    formalTest,
    existingPackages: () => [],
    ctx: {},
    authorizedPlan: (value) => value,
    applyDiffFile: () => Promise.resolve({ ok: true, detail: '' }),
  })
}

function developIn(
  dev: ExecutionDev,
  workspace: string,
  session: AgentSession,
  requirement: Requirement = execRequirement(),
) {
  const plan = execPlan(requirement.versions.length)
  return dev.developTaskInSession({
    reqId: REQ_DEV,
    requirement,
    plan,
    task: plan.tasks[0] ?? execTask(),
    workspace,
    session,
    authorizationSource: 'test',
    inputKind: 'requirement',
    signal: new AbortController().signal,
  })
}

function gitWorkspace(): string {
  const workspace = join(root, 'workspace')
  mkdirSync(workspace, { recursive: true })
  writeFileSync(join(workspace, 'README.md'), 'base\n')
  const git = (...args: string[]) => execFileSync('git', args, { cwd: workspace })
  git('init', '-q')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Test')
  git('add', '-A')
  git('commit', '-qm', 'base')
  return workspace
}

function writeChange(workspace: string): void {
  mkdirSync(join(workspace, 'src'), { recursive: true })
  writeFileSync(join(workspace, 'src/a.ts'), 'changed\n')
}

function passedTest(request: { readonly logPath: string }) {
  writeFileSync(request.logPath, 'passed')
  return {
    exitCode: 0,
    timedOut: false,
    aborted: false,
    logPath: request.logPath,
    logSha256: '0'.repeat(64),
    durationMs: 1,
    output: '',
  }
}

describe('execution dev boundary dispatch', () => {
  beforeEach(() => {
    repo.submit({
      reqId: REQ_DEV,
      project: 'demo',
      text: '实现改动',
      submittedBy: 'owner',
      source: 'test',
      now: NOW,
    })
  })

  it('reports a failed plan after three unusable turns without persisting a plan', async () => {
    const session = scriptedSession((turn) => agentResult(turn, { status: 'error', reason: '' }))
    const outcome = await makeDev(() => {
      throw new Error('unused')
    }).planInDevSession({
      reqId: REQ_DEV,
      requirement: execRequirement(),
      analysis: analysisOf(1),
      session,
      authorizationSource: 'system-admission:test',
      signal: new AbortController().signal,
    })
    expect(outcome).toEqual({ ok: false, code: 'plan_failed', reason: '研发 Agent 未正常完成' })
    expect(session.turns).toHaveLength(3)
    expect(session.turns[1]?.prompt).toEqual(
      expect.stringContaining('上一次输出未完成：研发 Agent 未正常完成'),
    )
    expect(repo.latestTaskPlan(REQ_DEV)).toBeNull()
  })

  it('retries a formal self-test without an exit code and reports that code is missing', async () => {
    const workspace = gitWorkspace()
    const dev = makeDev((request) => Promise.resolve({ ...passedTest(request), exitCode: null }))
    const session = scriptedSession((turn) => {
      writeChange(workspace)
      return agentResult(turn)
    })
    const outcome = await developIn(dev, workspace, session)
    expect(outcome.state).toBe('blocked')
    expect(outcome.reason).toContain('末轮自验无退出码')
    expect(repo.taskArtifact(REQ_DEV, 1, 't1')).toBeNull()
    expect(repo.taskRuns(REQ_DEV, 1)).toMatchObject([{ state: 'blocked', reason: outcome.reason }])
  })

  it.each([
    { aborted: true, timedOut: false, text: '研发预检被停止' },
    { aborted: false, timedOut: true, text: '研发预检超时' },
  ])('does not pass an exit-zero precheck that was $text', async (mode) => {
    config = { ...config, devPrecheckCommand: ['precheck'] }
    const workspace = gitWorkspace()
    let call = 0
    const dev = makeDev((request) => {
      call += 1
      return Promise.resolve({
        ...passedTest(request),
        timedOut: call > 1 && mode.timedOut,
        aborted: call > 1 && mode.aborted,
      })
    })
    const session = scriptedSession((turn, index) => {
      if (index > 1) return agentResult(turn, { status: 'aborted', reason: '停止后续重试' })
      writeChange(workspace)
      return agentResult(turn)
    })
    const outcome = await developIn(dev, workspace, session)
    expect(outcome.state).toBe('blocked')
    expect(session.turns[1]?.prompt).toEqual(expect.stringContaining(mode.text))
    expect(repo.taskArtifact(REQ_DEV, 1, 't1')).toBeNull()
  })

  it('blocks actual changes outside the latest declared requirement file scope', async () => {
    const workspace = gitWorkspace()
    const dev = makeDev((request) => Promise.resolve(passedTest(request)))
    const session = scriptedSession((turn) => {
      writeChange(workspace)
      return agentResult(turn)
    })
    const requirement = execRequirement(['实现改动', '允许修改的文件（仅限）：\n- docs/a.md'])
    const outcome = await developIn(dev, workspace, session, requirement)
    expect(outcome.state).toBe('blocked')
    expect(outcome.reason).toContain('实际改动超出需求允许修改的文件：src/a.ts')
    expect(repo.taskArtifact(REQ_DEV, 1, 't1')).toBeNull()
    expect(repo.taskRuns(REQ_DEV, 1)).toMatchObject([{ state: 'failed', reason: outcome.reason }])
  })
})
