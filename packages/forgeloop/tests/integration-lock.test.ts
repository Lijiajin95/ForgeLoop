import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  acquireCommitLock,
  classifyCommitLockError,
  exportCandidate,
  integrateCandidate,
} from '../src/runtime/integration.js'
import { asyncResult } from './support/runtime.js'

const dirs: string[] = []

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function temp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function repo(): Promise<string> {
  return asyncResult(() => {
    const dir = temp('forgeloop-lock-')
    git(dir, ['init', '-q'])
    git(dir, ['config', 'user.email', 'test@example.com'])
    git(dir, ['config', 'user.name', 'Test'])
    writeFileSync(join(dir, 'README.md'), 'base\n')
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-qm', 'base'])
    return dir
  })
}

async function candidate(repoPath: string) {
  const workspace = temp('forgeloop-lock-candidate-')
  const baseline = git(repoPath, ['rev-parse', 'HEAD'])
  git(workspace, ['clone', '-q', repoPath, '.'])
  git(workspace, ['config', 'user.email', 'test@example.com'])
  git(workspace, ['config', 'user.name', 'Test'])
  const snapshot = git(workspace, ['rev-parse', 'HEAD'])
  mkdirSync(join(workspace, 'docs'), { recursive: true })
  writeFileSync(join(workspace, 'docs/a.md'), 'change\n')
  git(workspace, ['add', '-A'])
  git(workspace, ['commit', '-qm', 'candidate'])
  const record = await exportCandidate({
    workspace,
    snapshotCommit: snapshot,
    baselineCommit: baseline,
    reqId: 'req-1',
    planVersion: 1,
    requirementVersion: 1,
    candidateVersion: 1,
    outputPath: join(temp('forgeloop-lock-evidence-'), 'candidate.diff'),
    now: 'now',
  })
  return { record }
}

function input(projectPath: string, record: Awaited<ReturnType<typeof candidate>>['record']) {
  return {
    projectPath,
    candidateDiffPath: record.diffPath,
    candidateBaseline: record.baselineCommit,
    expectedDiffSha256: record.diffSha256,
    checkCommand: ['node', '-e', 'process.exit(0)'],
    commitMessage: 'feat: test',
    evidenceDir: temp('forgeloop-lock-evidence-'),
    timeoutMs: 30_000,
  }
}

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('commit lock shared by linked worktrees', () => {
  it('commits in a linked worktree using the shared common-dir lock', async () => {
    const project = await repo()
    const linked = temp('forgeloop-lock-linked-')
    git(project, ['worktree', 'add', '-q', '-b', 'task', linked, 'HEAD'])
    const { record } = await candidate(project)
    const result = await integrateCandidate(input(linked, record))
    expect(result.detail).not.toContain('另一个 ForgeLoop 提交正在进行')
    expect(result.ok).toBe(true)
    expect(git(linked, ['rev-parse', 'HEAD'])).toBe(result.commitSha)
    expect(existsSync(join(linked, 'docs/a.md'))).toBe(true)
    const common = git(linked, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
    expect(existsSync(join(common, 'forgeloop-commit.lock'))).toBe(false)
  })

  it('reports a held lock in the common dir as a conflict', async () => {
    const project = await repo()
    const { record } = await candidate(project)
    const common = git(project, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
    mkdirSync(join(common, 'forgeloop-commit.lock'))
    const result = await integrateCandidate(input(project, record))
    expect(result.ok).toBe(false)
    expect(result.detail).toContain('另一个 ForgeLoop 提交正在进行')
    rmSync(join(common, 'forgeloop-commit.lock'), {
      maxRetries: 10,
      retryDelay: 50,
      recursive: true,
      force: true,
    })
  })

  it('reports a missing git common dir as a path error, not a lock conflict', async () => {
    const project = await repo()
    const { record } = await candidate(project)
    const noGit = temp('forgeloop-lock-nogit-')
    const result = await integrateCandidate(input(noGit, record))
    expect(result.detail).toContain('无法定位 Git 公共目录')
    expect(result.detail).not.toContain('另一个 ForgeLoop 提交正在进行')
  })

  it('classifies lock acquisition failures by kind', () => {
    expect(classifyCommitLockError(Object.assign(new Error('x'), { code: 'EEXIST' }))).toBe(
      'conflict',
    )
    expect(classifyCommitLockError(Object.assign(new Error('x'), { code: 'EACCES' }))).toBe(
      'permission',
    )
    expect(classifyCommitLockError(Object.assign(new Error('x'), { code: 'EPERM' }))).toBe(
      'permission',
    )
    expect(classifyCommitLockError(Object.assign(new Error('x'), { code: 'ENOTDIR' }))).toBe('path')
    expect(classifyCommitLockError(Object.assign(new Error('x'), { code: 'ENOENT' }))).toBe('path')
    expect(classifyCommitLockError(new Error('x'))).toBe('path')
  })

  it('reports an unusable lock path without claiming a concurrent commit', () => {
    const parent = temp('forgeloop-lock-file-')
    const file = join(parent, 'blocker')
    writeFileSync(file, 'x\n')
    const result = acquireCommitLock(join(file, 'lock'))
    expect(result?.ok).toBe(false)
    expect(result?.detail).toContain('提交锁路径不可用')
    expect(result?.detail).not.toContain('另一个 ForgeLoop 提交正在进行')
  })
})
