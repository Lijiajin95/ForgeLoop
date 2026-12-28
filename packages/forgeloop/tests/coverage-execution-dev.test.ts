import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { runFormalTest } from '../src/runtime/formal-test.js'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { evidenceDir, resolveConfig, type ForgeLoopConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { ExecutionDev } from '../src/runtime/execution-dev.js'
import type { AgentSession } from '../src/runtime/agent-runner.js'
import type { Requirement } from '../src/domain/requirement.js'
import type { PlannedTask, TaskPlan } from '../src/domain/task-plan.js'
import { asyncResult } from './support/runtime.js'

const NOW = '2026-11-03T10:00:00.000Z'
const REQ_ID = 'req-exec-1'

let dir = ''
let config: ForgeLoopConfig
let repo: Repository
let dev: ExecutionDev
let task: PlannedTask
let plan: TaskPlan
let requirement: Requirement

function recordRun(
  reqId: string,
  value: TaskPlan,
  item: PlannedTask,
  outcome: {
    state: 'running' | 'delivered' | 'awaiting_user' | 'failed' | 'blocked'
    reason: string
  },
): void {
  repo.recordTaskRun({
    requirementId: reqId,
    planVersion: value.planVersion,
    taskId: item.taskId,
    state: outcome.state,
    reason: outcome.reason,
    executedSeconds: 0,
    updatedAt: NOW,
  })
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-execution-dev-'))
  config = resolveConfig(
    { project: 'demo', projectPath: dir, recordsRoot: join(dir, '.forgeloop') },
    dir,
  )
  repo = new Repository(Database.open(join(dir, 'records.sqlite')))
  requirement = {
    reqId: REQ_ID,
    project: 'demo',
    status: 'developing',
    blockedReason: '',
    versions: [
      { version: 1, text: '实现一个改动', createdAt: NOW, revisedBy: 'owner', source: 'test' },
    ],
    submittedBy: 'owner',
    source: 'test',
  }
  task = {
    taskId: 't1',
    goal: '写文档',
    files: ['docs/a.md'],
    acceptance: '文档存在',
    testCommand: ['node', '-e', 'process.exit(0)'],
    dependsOn: [],
    limits: { limitSeconds: 60, maxFailureRounds: 1 },
    authorizationSource: '',
  }
  plan = {
    taskPlanId: 'plan-1',
    requirementId: REQ_ID,
    project: 'demo',
    planVersion: 1,
    requirementVersion: 1,
    tasks: [task],
    createdAt: NOW,
  }
  dev = new ExecutionDev({
    config,
    repo,
    now: () => NOW,
    recordRun,
    previousTaskFailure: () => '',
    formalTest: () => {
      throw new Error('formal test must not run for an aborted turn')
    },
    existingPackages: () => [],
    ctx: {},
    authorizedPlan: (value) => value,
    applyDiffFile: () => asyncResult(() => ({ ok: true, detail: '' })),
  })
})

afterEach(() => {
  repo.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('ExecutionDev turn activity', () => {
  it('heartbeats the running task when the session reports activity', async () => {
    const heartbeat = vi.spyOn(repo, 'heartbeatTaskRun')
    const workspace = join(dir, 'workspace')
    const session: AgentSession = {
      sessionId: 'session-dev',
      send(turn) {
        return asyncResult(() => {
          turn.onActivity?.([{ type: 'tool/call', data: { name: 'bash' } }])
          return {
            status: 'aborted',
            text: '',
            sessionId: 'session-dev',
            reason: '宿主停止',
            transcriptPath: turn.transcriptPath,
            durationMs: 1,
            toolCalls: [],
          }
        })
      },
      close() {
        return asyncResult(() => {})
      },
    }

    const outcome = await dev.developTaskInSession({
      reqId: REQ_ID,
      requirement,
      plan,
      task,
      workspace,
      session,
      authorizationSource: 'test',
      inputKind: 'requirement',
      signal: new AbortController().signal,
    })

    expect(outcome).toMatchObject({ state: 'blocked' })
    expect(heartbeat).toHaveBeenCalledWith(
      expect.objectContaining({
        requirementId: REQ_ID,
        planVersion: 1,
        taskId: 't1',
        reason: '正在调用工具 bash',
        updatedAt: NOW,
      }),
    )
    expect(repo.taskRuns(REQ_ID, 1)[0]).toMatchObject({ state: 'blocked' })
  })

  it('skips tasks without delivered artifacts when restoring a workspace', async () => {
    const restored = await dev.restoreDeliveredArtifacts(
      REQ_ID,
      plan,
      join(dir, 'workspace'),
      'baseline',
    )
    expect(restored).toEqual({ ok: true })
  })
})

describe('development evidence and process boundaries', () => {
  let prompts: string[] = []
  function workspaceForTurn() {
    prompts = []
    const workspace = join(dir, 'workspace')
    mkdirSync(join(workspace, 'docs'), { recursive: true })
    const git = (...args: string[]) => execFileSync('git', args, { cwd: workspace })
    git('init', '-q')
    git('config', 'user.name', 'Test')
    git('config', 'user.email', 'test@example.invalid')
    git('commit', '--allow-empty', '-qm', 'baseline')
    config = { ...config, projectPath: workspace, devPrecheckCommand: [] }
    return workspace
  }

  function execute(
    workspace: string,
    formalTest: typeof runFormalTest,
    text = '{"mode":"independent"}',
  ) {
    const execution = new ExecutionDev({
      config,
      repo,
      now: () => NOW,
      recordRun,
      previousTaskFailure: () => '',
      formalTest,
      existingPackages: () => [],
      ctx: {},
      authorizedPlan: (value) => value,
      applyDiffFile: () => Promise.resolve({ ok: true, detail: '' }),
    })
    const session: AgentSession = {
      sessionId: 'dev-session',
      close: () => Promise.resolve(),
      send: (turn) => {
        writeFileSync(join(workspace, 'docs', 'a.md'), 'new document')
        prompts.push(turn.prompt)
        return Promise.resolve({
          status: prompts.length === 1 ? 'completed' : 'aborted',
          text,
          sessionId: 'dev-session',
          reason: prompts.length === 1 ? '' : '停止后续重试',
          transcriptPath: turn.transcriptPath,
          durationMs: 1,
          toolCalls: [],
        })
      },
    }
    return execution.developTaskInSession({
      reqId: REQ_ID,
      requirement,
      plan,
      task,
      workspace,
      session,
      authorizationSource: 'test',
      inputKind: 'requirement',
      signal: new AbortController().signal,
    })
  }

  it('preserves a useful failure after an unreadable Git status instead of recording a delivery', async () => {
    const workspace = workspaceForTurn()
    rmSync(join(workspace, '.git'), { recursive: true, force: true })
    const outcome = await execute(workspace, () => {
      throw new Error('a missing Git workspace cannot run checks')
    })
    expect(outcome.state).toBe('blocked')
    expect(prompts[1]).toContain('上一次研发没有产生任何文件改动')
    expect(repo.taskArtifact(REQ_ID, 1, 't1')).toBeNull()
  })

  it('retries on no exit code from development checks without treating it as a pass', async () => {
    const workspace = workspaceForTurn()
    const outcome = await execute(workspace, async (request) => {
      const test = await runFormalTest(request)
      return { ...test, exitCode: null }
    })
    expect(outcome.state).toBe('blocked')
    expect(prompts[1]).toContain('自验未通过（退出码 null）')
    expect(repo.taskArtifact(REQ_ID, 1, 't1')).toBeNull()
  })
  it.each(['EACCES', 'EPERM', 'EAGAIN'])(
    'records a blocked task for a failed spawn with %s',
    async (code) => {
      const workspace = workspaceForTurn()
      const outcome = await execute(workspace, () => {
        throw Object.assign(new Error('failed to spawn'), { code, syscall: 'spawn node' })
      })
      const reason =
        '研发自验命令启动失败（' +
        (code === 'EAGAIN' ? 'spawn' : code) +
        '），请核对任务包 argv 与执行环境'
      expect(outcome).toEqual({ state: 'blocked', reason })
      expect(repo.taskRuns(REQ_ID, 1)).toMatchObject([{ state: 'blocked', reason }])
      expect(repo.taskArtifact(REQ_ID, 1, 't1')).toBeNull()
    },
  )

  it.each([
    new Error('no execution context'),
    Object.assign(new Error('lost evidence'), { code: 'EIO', syscall: 'write' }),
    Object.assign(new Error('unknown syscall'), { code: 'EIO', syscall: 42 }),
    Object.assign(new Error('unknown code'), { code: 'EIO' }),
  ])(
    'propagates non-spawn errors without mislabeling them as environment faults',
    async (error) => {
      const workspace = workspaceForTurn()
      await expect(
        execute(workspace, () => {
          throw error
        }),
      ).rejects.toBe(error)
      expect(repo.taskArtifact(REQ_ID, 1, 't1')).toBeNull()
    },
  )

  it('blocks a path allowed by an earlier revision but excluded from the current scope', async () => {
    const workspace = workspaceForTurn()
    const version = { revisedBy: 'owner', source: 'test', createdAt: NOW }
    requirement = {
      ...requirement,
      versions: [
        { ...version, version: 1, text: '允许修改的文件（仅限）：\n- docs/a.md' },
        { ...version, version: 2, text: '允许修改的文件（仅限）：\n- docs/b.md' },
      ],
    }
    plan = { ...plan, requirementVersion: 2 }
    const outcome = await execute(workspace, runFormalTest)
    expect(outcome).toMatchObject({
      state: 'blocked',
      reason: '实际改动超出需求允许修改的文件：docs/a.md',
    })
    expect(repo.taskArtifact(REQ_ID, 1, 't1')).toBeNull()
  })

  it('blocks a malformed requirement file scope after a passing developer check', async () => {
    const workspace = workspaceForTurn()
    requirement = {
      ...requirement,
      versions: [
        {
          version: 1,
          text: '允许修改的文件（仅限）：\n- ../invalid.md',
          revisedBy: 'owner',
          source: 'test',
          createdAt: NOW,
        },
      ],
    }
    const outcome = await execute(workspace, runFormalTest)
    expect(outcome.state).toBe('blocked')
    expect(outcome.reason).toContain('实际改动无法核对需求范围声明')
    expect(repo.taskRuns(REQ_ID, 1)).toMatchObject([{ state: 'failed', reason: outcome.reason }])
    expect(repo.taskArtifact(REQ_ID, 1, 't1')).toBeNull()
  })

  it.each(['aborted', 'timedOut'])(
    'retains the precheck failure in repair feedback when %s',
    async (mode) => {
      const workspace = workspaceForTurn()
      config = { ...config, devPrecheckCommand: ['node', '--version'] }
      const outcome = await execute(workspace, async (request) => {
        const record = await runFormalTest(request)
        return request.argv.includes('--version')
          ? {
              ...record,
              exitCode: null,
              aborted: mode === 'aborted',
              timedOut: mode === 'timedOut',
            }
          : record
      })
      expect(outcome.state).toBe('blocked')
      expect(prompts[1]).toContain(mode === 'aborted' ? '研发预检被停止' : '研发预检超时')
      expect(repo.taskArtifact(REQ_ID, 1, 't1')).toBeNull()
    },
  )

  it.each(['{"mode":"independent","reason":"分离核对"}', 'unparseable report'])(
    'restores the original self-check evidence to both locations after tests for %s',
    async (message) => {
      const workspace = workspaceForTurn()
      const taskFile = join(evidenceDir(config, REQ_ID, 1, 't1'), 'self-verification.json')
      let attemptFile = ''
      let saved = ''
      const result = await execute(
        workspace,
        async (request) => {
          attemptFile = join(dirname(request.logPath), 'self-verification.json')
          saved = readFileSync(attemptFile, 'utf8')
          expect(readFileSync(taskFile, 'utf8')).toBe(saved)
          for (const path of [attemptFile, taskFile]) writeFileSync(path, 'damaged')
          return await runFormalTest(request)
        },
        message,
      )
      expect(result.state).toBe('delivered')
      expect(saved).toContain('"mode": "independent"')
      expect(saved).toContain(message.startsWith('{') ? '分离核对' : '保守要求独立测试')
      expect(readFileSync(attemptFile, 'utf8')).toBe(saved)
      expect(readFileSync(taskFile, 'utf8')).toBe(saved)
      expect(repo.taskArtifact(REQ_ID, 1, 't1')).not.toBeNull()
    },
  )

  it.each([
    ['{"mode":"self","risk":"high"}', '研发自验证不足'],
    [
      '{"mode":"independent","needs_clarification":{"question":"需要离线模式吗？"}}',
      '研发需要产品澄清',
    ],
  ])(
    'keeps the original refusal before running any candidate command for %s',
    async (text, detail) => {
      const workspace = workspaceForTurn()
      const outcome = await execute(
        workspace,
        () => {
          throw new Error('rejected developer evidence must not start a command')
        },
        text,
      )
      expect(outcome.state).toBe('blocked')
      expect(outcome.reason).toContain(detail)
      expect(repo.taskRuns(REQ_ID, 1)).toMatchObject([{ state: 'blocked', reason: outcome.reason }])
      expect(repo.taskArtifact(REQ_ID, 1, 't1')).toBeNull()
    },
  )

  it('runs configured prechecks and rejects a repair when stopped or the tree changes', async () => {
    const workspace = workspaceForTurn()
    const logs: string[] = []
    let drift = false
    const repairedConfig = {
      ...config,
      devPrecheckCommand: [process.execPath, '-e', 'process.exit(0)'],
    }
    const execution = new ExecutionDev({
      config: repairedConfig,
      repo,
      now: () => NOW,
      recordRun,
      previousTaskFailure: () => '',
      formalTest: (request) => {
        logs.push(request.logPath)
        if (drift) writeFileSync(join(workspace, 'docs/a.md'), 'changed during precheck')
        return Promise.resolve({
          exitCode: 0,
          timedOut: false,
          aborted: false,
          logPath: request.logPath,
          logSha256: 'hash',
          durationMs: 1,
          output: '',
        })
      },
      existingPackages: () => [],
      ctx: {},
      authorizedPlan: (value) => value,
      applyDiffFile: () => Promise.resolve({ ok: true, detail: '' }),
    })
    const input = { workspace, signal: new AbortController().signal, plan }
    const attemptDir = join(dir, 'attempt')
    expect(await execution.checkRepair(input, ['docs/a.md'], attemptDir, () => null)).toBeNull()
    expect(logs.map((path) => path.split(/[\\/]/).pop())).toEqual([
      'repair-test-1.log',
      'dev-precheck.log',
    ])
    let calls = 0
    expect(
      await execution.checkRepair(input, ['docs/a.md'], attemptDir, () =>
        ++calls === 2 ? '停止请求' : null,
      ),
    ).toEqual({ stop: true, failure: '停止请求', retry: '' })
    drift = true
    expect(await execution.checkRepair(input, ['docs/a.md'], attemptDir, () => null)).toEqual({
      stop: true,
      failure: '预检期间修复内容发生变化，已保留现场，未提交',
      retry: '',
    })
  })
})
