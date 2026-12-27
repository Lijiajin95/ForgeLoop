import { runFormalTest } from '../src/runtime/formal-test.js'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { resolveConfig } from '../src/config.js'
import { parseTaskPlanDraft, type TaskPlan } from '../src/domain/task-plan.js'
import type { AgentSession } from '../src/runtime/agent-runner.js'
import { afterEach, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { unlimitedWork, workLimitOfSeconds, workLimitSeconds } from '../src/domain/budget.js'
import { invalidScopeReason, requirementFileScope } from '../src/domain/file-scope.js'
import { linkDependencyLayout } from '../src/runtime/workspace-modules.js'
import { integrateCandidate } from '../src/runtime/integration.js'
import { resolveParentAgent } from '../src/runtime/parent-session.js'

const dirs: string[] = []
function temp() {
  const path = mkdtempSync(join(tmpdir(), 'fl-delivery-boundaries-'))
  dirs.push(path)
  return path
}
afterEach(() => {
  vi.useRealTimers()
  for (const runtime of runtimes.splice(0)) runtime.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
})
it('distinguishes an exhausted budget from unbounded work and carries invalid scope details', () => {
  expect(unlimitedWork(workLimitOfSeconds(0))).toBe(false)
  expect(unlimitedWork(workLimitOfSeconds(-1))).toBe(true)
  expect(workLimitSeconds('unlimited')).toBe(-1)
  expect(workLimitSeconds(workLimitOfSeconds(30))).toBe(30)
  expect(
    invalidScopeReason(requirementFileScope('允许修改的文件（仅限）：\n- ../outside')),
  ).toContain('越界路径')
  expect(
    invalidScopeReason(requirementFileScope('允许修改的文件（仅限）：\n- notes.txt')),
  ).toBeNull()
  expect(invalidScopeReason(requirementFileScope('No constraints'))).toBeNull()
})
it('stops waiting on a busy parent when cancelled without creating a new parent', async () => {
  vi.useFakeTimers()
  const controller = new AbortController()
  const ctx = {
    agents: { get: () => undefined },
    sessionController: { resolveAgent: () => ({ error: { message: 'session is busy' } }) },
  }
  const pending = resolveParentAgent(ctx, 'session-1', controller.signal)
  const result = expect(pending).rejects.toMatchObject({
    code: 'parent_unavailable',
  })
  await vi.advanceTimersByTimeAsync(5)
  controller.abort()
  await result
  await expect(pending).rejects.toThrow(/busy/)
  expect(vi.getTimerCount()).toBe(0)
})
it('falls back to shared package dependencies while retaining real local entries', () => {
  const store = temp(),
    project = temp(),
    target = temp()
  mkdirSync(join(store, 'node_modules/keep'), { recursive: true })
  mkdirSync(join(store, 'packages/feature/node_modules/shared'), { recursive: true })
  mkdirSync(join(project, 'packages/feature'), { recursive: true })
  mkdirSync(join(project, 'packages/no-deps'), { recursive: true })
  mkdirSync(join(target, 'node_modules/keep'), { recursive: true })
  writeFileSync(join(target, 'node_modules/keep/user.txt'), 'mine')
  symlinkSync(join(store, 'node_modules'), join(project, 'node_modules'), 'junction')
  expect(linkDependencyLayout(project, target)).toBe('')
  expect(readFileSync(join(target, 'node_modules/keep/user.txt'), 'utf8')).toBe('mine')
  expect(realpathSync(join(target, 'packages/feature/node_modules/shared'))).toBe(
    realpathSync(join(store, 'packages/feature/node_modules/shared')),
  )
  expect(existsSync(join(target, 'packages/no-deps/node_modules'))).toBe(false)
})
it('handles non-directory package roots and reports conflicting broken dependency links', () => {
  const project = temp(),
    target = temp()
  writeFileSync(join(project, 'packages'), 'not a directory')
  expect(linkDependencyLayout(project, target)).toBe('')
  rmSync(join(project, 'packages'))
  const dep = 'packages/a/node_modules'
  mkdirSync(join(project, dep, 'util'), { recursive: true })
  mkdirSync(join(target, dep), { recursive: true })
  symlinkSync(join(project, 'missing'), join(target, dep, 'util'), 'junction')
  expect(linkDependencyLayout(project, target)).toContain('无法链接依赖 util')
})
function git(cwd: string, ...args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' })
}
function fixture() {
  const projectPath = temp(),
    evidenceDir = temp()
  git(projectPath, 'init', '-q')
  git(projectPath, 'config', 'user.name', 'Fixture')
  git(projectPath, 'config', 'user.email', 'test@example.invalid')
  git(projectPath, 'config', 'core.autocrlf', 'false')
  writeFileSync(join(projectPath, 'source.txt'), 'before\n')
  git(projectPath, 'add', 'source.txt')
  git(projectPath, 'commit', '-qm', 'baseline')
  const candidateBaseline = git(projectPath, 'rev-parse', 'HEAD').trim()
  writeFileSync(join(projectPath, 'source.txt'), 'after\n')
  const diff = git(projectPath, 'diff', '--binary')
  writeFileSync(join(projectPath, 'source.txt'), 'before\n')
  const candidateDiffPath = join(evidenceDir, 'change.diff')
  writeFileSync(candidateDiffPath, diff)
  return {
    projectPath,
    candidateBaseline,
    candidateDiffPath,
    expectedDiffSha256: createHash('sha256').update(diff).digest('hex'),
    checkCommand: [
      process.execPath,
      '-e',
      "require('node:assert').equal(require('node:fs').readFileSync('source.txt','utf8').trim(),'after')",
    ],
    commitMessage: 'fix: apply verified change',
    evidenceDir,
    timeoutMs: 30000,
  }
}
it('keeps the designated staged document out of a real candidate merge', async () => {
  const input = fixture()
  writeFileSync(join(input.projectPath, 'draft.md'), 'local')
  git(input.projectPath, 'add', 'draft.md')
  const outcome = await integrateCandidate({ ...input, projectDocPath: './draft.md' })
  expect(outcome.ok, outcome.detail).toBe(true)
  expect(git(input.projectPath, 'diff', '--cached', '--name-only').trim()).toBe('draft.md')
  expect(git(input.projectPath, 'show', 'HEAD:source.txt')).toBe('after\n')
  expect(git(input.projectPath, 'show', '--pretty=format:', '--name-only', 'HEAD').trim()).toBe(
    'source.txt',
  )
})
it('withdraws a staged candidate after a late stop and leaves the target intact', async () => {
  const input = fixture()
  let permitted = true
  const result = await integrateCandidate({
    ...input,
    preWrite: () => {
      if (!permitted) return { ok: false, detail: 'stopped after staging' }
      permitted = false
      return { ok: true }
    },
  })
  expect(result).toMatchObject({
    ok: false,
    detail: 'stopped after staging',
    checkPassed: true,
    commitSha: '',
    files: ['source.txt'],
  })
  expect(git(input.projectPath, 'rev-parse', 'HEAD').trim()).toBe(input.candidateBaseline)
  expect(git(input.projectPath, 'status', '--porcelain')).toBe('')
  expect(readFileSync(join(input.projectPath, 'source.txt'), 'utf8')).toBe('before\n')
})
const now = '2026-12-01T00:00:00.000Z'
const runtimes: ForgeLoopRuntime[] = []
function pipelineCase(
  text: string,
  allowCodeCommit = true,
  activeRoots: string[] = [],
  {
    devPrecheckCommand = [],
    formalTest = runFormalTest,
  }: { devPrecheckCommand?: string[]; formalTest?: typeof runFormalTest } = {},
) {
  const { projectPath, candidateBaseline } = fixture()
  const runtime = new ForgeLoopRuntime({
    ctx: {},
    formalTest,
    config: resolveConfig({
      project: 'demo',
      projectPath,
      recordsRoot: temp(),
      agent: { timeoutSeconds: 10 },
      activeRoots,
      devPrecheckCommand,
      autonomy: {
        allowCodeCommit,
        commitCheckCommand: [process.execPath, '-e', 'process.exit(0)'],
      },
    }),
    now: () => new Date(now),
  })
  runtimes.push(runtime)
  const reqId = 'r1'
  const repo = runtime.repo
  const { requirement } = repo.submit({
    project: 'demo',
    reqId,
    text,
    source: 'test',
    submittedBy: 'fixture',
    now,
  })
  const plan: TaskPlan = {
    taskPlanId: 'p1',
    requirementId: reqId,
    project: 'demo',
    planVersion: 1,
    requirementVersion: 1,
    createdAt: now,
    tasks: [
      {
        taskId: 't1',
        goal: 'change source',
        files: ['source.txt'],
        acceptance: 'file updated',
        testCommand: ['node', '--version'],
        dependsOn: [],
        limits: { limitSeconds: 60, maxFailureRounds: 3 },
        authorizationSource: 'fixture',
      },
    ],
  }
  repo.recordTaskPlan(plan)
  const workspace = temp()
  git(workspace, 'clone', '-q', projectPath, '.')
  git(workspace, 'config', 'user.email', 'fixture@example.invalid')
  git(workspace, 'config', 'user.name', 'Fixture')
  const advance = runtime['advancePipeline']
  return {
    advance,
    repo,
    requirement,
    reqId,
    plan,
    projectPath,
    input: {
      reqId,
      plan,
      workspace,
      snapshotCommit: candidateBaseline,
      baselineCommit: candidateBaseline,
    },
  }
}
it('retains unknown task evidence and records re-verification without inventing a new candidate', async () => {
  const { advance, repo, input } = pipelineCase('Update source')
  repo.recordTaskArtifact({
    requirementId: 'r1',
    planVersion: 1,
    taskId: 't1',
    candidateSha256: 'b'.repeat(64),
    testEvidenceSha256: 'c'.repeat(64),
    reviewSha256: 'd'.repeat(64),
    recordedAt: now,
    acceptance: 'file updated',
    authorizationSource: 'fixture',
    baselineCommit: input.baselineCommit,
    diffFiles: ['source.txt'],
  })
  writeFileSync(join(input.workspace, 'source.txt'), 'candidate\n')
  const first = await advance.finalizeCandidate(input)
  expect(repo.taskEvidence.taskChangeEvidence('r1', 1, 't1')).toMatchObject([
    { state: 'unknown', level: 'unknown' },
  ])
  const repeated = await advance.finalizeCandidate({
    ...input,
    predecessorCandidateSha256: first.candidateSha256,
  })
  expect(repeated).toEqual(first)
  expect(repo.taskEvidence.candidateLineage('r1', 1)).toMatchObject([
    { relation: 'reverify', source: 'verification-repair' },
  ])
})
it.each([
  ['允许修改的文件（仅限）：\n- ../source.txt', '需求范围声明无效'],
  ['允许修改的文件（仅限）：\n- other.txt', '超出需求允许修改的文件'],
])('refuses to integrate a candidate when the request says %s', async (text, reason) => {
  const { advance, input, projectPath } = pipelineCase(text)
  writeFileSync(join(input.workspace, 'source.txt'), 'wrong file\n')
  const candidate = await advance.finalizeCandidate(input)
  const result = await advance.commitCandidate({ ...input, candidate, requirementTitle: 'Update' })
  expect(result.ok).toBe(false)
  expect(result.ok ? '' : result.detail).toContain(reason)
  expect(git(projectPath, 'rev-parse', 'HEAD').trim()).toBe(input.baselineCommit)
})
it('asks for a scoped architecture repair and retains prior work when the turn is stopped', async () => {
  const { advance, requirement, input } = pipelineCase('允许修改的文件（仅限）：\n- source.txt')
  const prompts: string[] = []
  const session: AgentSession = {
    sessionId: 'dev',
    close: () => Promise.resolve(),
    send: ({ prompt, transcriptPath }) => {
      prompts.push(prompt)
      writeFileSync(join(input.workspace, 'unrelated.txt'), 'hold for review')
      return Promise.resolve({
        status: prompts.length === 1 ? 'completed' : 'aborted',
        sessionId: 'dev',
        text: '',
        reason: 'cancelled',
        transcriptPath,
        durationMs: 10,
        toolCalls: [],
      })
    },
  }
  const outcome = await advance.repairCandidate({
    ...input,
    requirement,
    blocking: [],
    session,
    signal: new AbortController().signal,
    source: 'architecture',
    candidate: { candidateSha256: 'b'.repeat(64) },
    round: 1,
  })
  expect(outcome.ok).toBe(false)
  expect(outcome.ok ? '' : outcome.reason).toContain('被停止')
  expect(prompts[0]).toContain('确定性架构检查')
  expect(prompts[1]).toContain('unrelated.txt')
  expect(git(input.workspace, 'diff', '--cached', '--name-only')).toBe('')
  expect(readFileSync(join(input.workspace, 'unrelated.txt'), 'utf8')).toBe('hold for review')
})

it('blocks missing or stale candidates, stop requests and terminal requirements before any writes', async () => {
  const { advance, repo, input, projectPath } = pipelineCase('Update source.txt')
  writeFileSync(join(input.workspace, 'source.txt'), 'updated')
  const candidate = await advance.finalizeCandidate(input)
  const request = { ...input, candidate, requirementTitle: 'Update' }
  const absent = await advance.commitCandidate({ ...request, reqId: 'no-such-id' })
  expect(absent.ok ? '' : absent.detail).toContain('未找到需求')
  const missing = await advance.commitCandidate({
    ...request,
    candidate: { ...candidate, diffPath: join(input.workspace, 'absent.diff') },
  })
  expect(missing.ok ? '' : missing.detail).toContain('候选 diff 不存在')
  repo.recordStop({
    requirementId: 'r1',
    requestedBy: 'fixture',
    reason: 'pause',
    requestedAt: now,
  })
  const stopped = await advance.commitCandidate(request)
  expect(stopped.ok ? '' : stopped.detail).toContain('停止请求')
  repo.setStatus('r1', 'committed')
  const terminal = await advance.commitCandidate(request)
  expect(terminal.ok ? '' : terminal.detail).toContain('终态')
  expect(git(projectPath, 'rev-parse', 'HEAD').trim()).toBe(input.baselineCommit)
})

it.each([
  { allowed: false, roots: [], reason: '系统授权不允许代码提交' },
  { allowed: true, roots: ['packages/'], reason: '越过活动工程范围' },
])('retains the original checkout on refusal: $reason', async ({ allowed, roots, reason }) => {
  const { advance, input, projectPath } = pipelineCase('Update source.txt', allowed, roots)
  writeFileSync(join(input.workspace, 'source.txt'), 'updated')
  const candidate = await advance.finalizeCandidate(input)
  const result = await advance.commitCandidate({ ...input, candidate, requirementTitle: 'Update' })
  expect(result.ok ? '' : result.detail).toContain(reason)
  expect(readFileSync(join(projectPath, 'source.txt'), 'utf8')).toBe('before\n')
})

const taskContext = {
  requirementId: 'command-scope',
  project: 'demo',
  planVersion: 1,
  requirementVersion: 1,
  now: '2026-12-01T00:00:00.000Z',
}

function commandPlan(testCommand: string[]) {
  return {
    tasks: [
      {
        taskId: 'check-source',
        goal: 'Validate the source update',
        files: ['source.txt'],
        acceptance: 'The focused check succeeds',
        testCommand,
      },
    ],
  }
}

it.each([
  ['node', 'test\u0000file.ts'],
  ['no\u0000de', 'test.ts'],
  ['/usr/bin/node\nversion', 'file.ts'],
  ['node ./check.js', 'test.ts'],
  ['1:\\Tools With Spaces\\node.exe', 'test.ts'],
  ['C:Tools With Spaces\\node.exe', 'test.ts'],
])('rejects an invalid executable or argument before dispatch: %s, %s', (executable, argument) => {
  expect(() => parseTaskPlanDraft(commandPlan([executable, argument]), taskContext)).toThrow(
    /test_command.*argv/u,
  )
})

it.each([
  'C:\\Program Files\\nodejs\\node.exe',
  'd:/Node Tools/node.exe',
  '/opt/Project Tools/check',
  './test scripts/check',
  '../test scripts/check',
])('preserves executable and argument boundaries for %s', (executable) => {
  const command = [executable, 'input with spaces.txt']
  expect(parseTaskPlanDraft(commandPlan(command), taskContext).tasks[0]?.testCommand).toEqual(
    command,
  )
})

it('distinguishes an absent full suite from a configured command with blank separators', () => {
  const task = commandPlan(['pnpm', 'test'])
  expect(parseTaskPlanDraft(task, taskContext).tasks[0]?.testCommand).toEqual(['pnpm', 'test'])
  expect(() =>
    parseTaskPlanDraft(task, { ...taskContext, fullSuiteCommand: [' pnpm ', ' ', ' test '] }),
  ).toThrow(/check-source.*提交门全量命令/u)
})

it.each([true, false])(
  'rechecks affected tasks before checkpointing (extra precheck %s)',
  async (extra) => {
    const { advance, input, requirement } = pipelineCase('Update source.txt', true, [], {
      devPrecheckCommand: extra
        ? [
            process.execPath,
            '-e',
            `const body=require('node:fs').readFileSync('source.txt','utf8'); if (body==='lint') {console.error('lint rejected the repair');process.exit(1)}`,
          ]
        : [],
    })
    const checks = join(temp(), 'calls')
    const targeted = [
      process.execPath,
      '-e',
      `const fs=require('node:fs');fs.appendFileSync(${JSON.stringify(checks)},'x');if(fs.readFileSync('source.txt','utf8')==='broken') {console.error('targeted check rejected the repair');process.exit(1)}`,
    ]
    const plan = {
      ...input.plan,
      tasks: input.plan.tasks.flatMap((t) => [
        { ...t, testCommand: targeted },
        { ...t, taskId: 't2', testCommand: targeted },
        {
          ...t,
          taskId: 'other',
          files: ['unrelated.txt'],
          testCommand: [process.execPath, '-e', 'process.exit(1)'],
        },
      ]),
    }
    const prompts: string[] = []
    const session: AgentSession = {
      sessionId: 'dev',
      close: () => Promise.resolve(),
      send: ({ prompt, transcriptPath }) => {
        prompts.push(prompt)
        expect(git(input.workspace, 'rev-parse', 'HEAD').trim()).toBe(input.baselineCommit)
        writeFileSync(
          join(input.workspace, 'source.txt'),
          prompts.length === 1 ? 'broken' : extra && prompts.length === 2 ? 'lint' : 'fixed',
        )
        return Promise.resolve({
          status: prompts.length <= 3 ? 'completed' : 'aborted',
          sessionId: 'dev',
          text: '',
          reason: 'stop',
          transcriptPath,
          durationMs: 10,
          toolCalls: [],
        })
      },
    }
    const result = await advance.repairCandidate({
      ...input,
      plan,
      requirement,
      session,
      blocking: ['fix source'],
      candidate: { candidateSha256: 'a'.repeat(64) },
      signal: new AbortController().signal,
      round: 2,
    })
    expect(result).toEqual({ ok: true })
    expect(prompts).toHaveLength(extra ? 3 : 2)
    expect(prompts[1]).toContain('targeted check rejected the repair')
    if (extra) expect(prompts[2]).toContain('lint rejected the repair')
    expect(readFileSync(checks, 'utf8')).toBe(extra ? 'xxx' : 'xx')
    expect(git(input.workspace, 'show', 'HEAD:source.txt')).toBe('fixed')
    expect(
      git(input.workspace, 'rev-list', '--count', input.baselineCommit + '..HEAD').trim(),
    ).toBe('1')
  },
)

it.each(['index', 'HEAD'])(
  'stops the repair when an engineering command changes %s',
  async (target) => {
    const { advance, input, requirement } = pipelineCase('Change source.txt', true, [], {
      devPrecheckCommand: [
        process.execPath,
        '-e',
        target === 'HEAD'
          ? "require('node:child_process').execFileSync('git',['commit','-qm','external commit'])"
          : "require('node:fs').writeFileSync('unexpected.txt','unexpected'); require('node:child_process').execFileSync('git',['add','unexpected.txt'])",
      ],
    })
    const session: AgentSession = {
      sessionId: 'dev',
      close: () => Promise.resolve(),
      send: ({ transcriptPath }) => {
        writeFileSync(join(input.workspace, 'source.txt'), 'updated')
        return Promise.resolve({
          status: 'completed',
          text: '',
          sessionId: 'dev',
          reason: '',
          toolCalls: [],
          durationMs: 5,
          transcriptPath,
        })
      },
    }
    const result = await advance.repairCandidate({
      ...input,
      requirement,
      session,
      blocking: ['repair'],
      candidate: { candidateSha256: 'a'.repeat(64) },
      signal: new AbortController().signal,
      round: 1,
    })
    expect(result.ok).toBe(false)
    expect(result.ok ? '' : result.reason).toContain('预检期间')
    if (target === 'HEAD') {
      expect(git(input.workspace, 'log', '-1', '--format=%s').trim()).toBe('external commit')
      expect(git(input.workspace, 'show', 'HEAD:source.txt')).toBe('updated')
    } else {
      expect(git(input.workspace, 'rev-parse', 'HEAD').trim()).toBe(input.baselineCommit)
      expect(readFileSync(join(input.workspace, 'unexpected.txt'), 'utf8')).toBe('unexpected')
    }
  },
)

it.each(['stop', 'abort', 'after-test'])(
  'retains repair work without committing when %s arrives during repair',
  async (trigger) => {
    const controller = new AbortController()
    const { advance, input, requirement, repo } = pipelineCase('Update source.txt', true, [], {
      devPrecheckCommand: trigger === 'after-test' ? ['node', '--version'] : [],
      formalTest: async (request) => {
        const result = await runFormalTest(request)
        controller.abort()
        return result
      },
    })
    const session: AgentSession = {
      sessionId: 'dev',
      close: () => Promise.resolve(),
      send: ({ transcriptPath }) => {
        writeFileSync(join(input.workspace, 'source.txt'), 'repair\n')
        if (trigger === 'stop') {
          repo.recordStop({
            requirementId: 'r1',
            requestedBy: 'fixture',
            reason: 'pause',
            requestedAt: now,
          })
        } else if (trigger === 'abort') {
          controller.abort()
        }
        return Promise.resolve({
          status: 'completed',
          sessionId: 'dev',
          text: '',
          reason: '',
          transcriptPath,
          durationMs: 10,
          toolCalls: [],
        })
      },
    }
    const outcome = await advance.repairCandidate({
      ...input,
      requirement,
      blocking: ['repair'],
      session,
      signal: controller.signal,
      candidate: { candidateSha256: 'a'.repeat(64) },
      round: 1,
    })
    expect(outcome).toEqual({
      ok: false,
      reason:
        trigger === 'stop'
          ? '需求 r1 已收到停止请求；不再产生新提交'
          : '停止请求：修复未完成，现场保留',
    })
    if (trigger !== 'after-test')
      expect(git(input.workspace, 'diff', '--cached', '--name-only')).toBe('')
    expect(readFileSync(join(input.workspace, 'source.txt'), 'utf8')).toBe('repair\n')
    expect(git(input.workspace, 'rev-parse', 'HEAD').trim()).toBe(input.baselineCommit)
  },
)
