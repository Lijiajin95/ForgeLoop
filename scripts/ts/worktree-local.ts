import { execFileSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Task, Ticket } from './branch-queue.ts'
import { findWorkspaceLinks } from './worktree-links.ts'
export function git(root: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 120000,
    maxBuffer: 16 * 1024 * 1024,
  }).trimEnd()
}

export function ensureClean(root: string) {
  if (git(root, 'status', '--porcelain=v1', '-uall', '--ignore-submodules=none') !== '')
    throw new Error('工作树有未提交内容，保留现场 ' + root)
  if (
    git(root, 'ls-files', '-v', '-z')
      .split('\0')
      .some((name) => /^[a-zS] /u.test(name))
  )
    throw new Error('索引隐藏了可能的本地改动，拒绝快进或清理')
  const path = git(root, 'rev-parse', '--absolute-git-dir')
  const markers = [
    'locked',
    'index.lock',
    'MERGE_HEAD',
    'REBASE_HEAD',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'rebase-merge',
    'rebase-apply',
    'sequencer',
    'BISECT_LOG',
  ]
  if (markers.some((item) => existsSync(join(path, item))))
    throw new Error('工作树正在执行其他任务 ' + root)
}

export function inspectTask(root: string, branch: string, repo: string): Task {
  if (!/^[a-z][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/u.test(branch)) throw new Error('仅接受任务分支')
  const ref = 'refs/heads/' + branch
  const workspace = git(root, 'for-each-ref', '--format=%(worktreepath)', ref)
  if (
    !workspace ||
    dirname(workspace) !== join(root, '.cache', 'worktrees') ||
    realpathSync(workspace) !== workspace
  )
    throw new Error('分支不属于当前仓库的独立工作树')
  if (
    git(workspace, 'rev-parse', '--path-format=absolute', '--git-common-dir') !== join(root, '.git')
  )
    throw new Error('工作树所属仓库不匹配')
  const sha = git(root, 'rev-parse', '--verify', ref)
  const gitDir = git(workspace, 'rev-parse', '--absolute-git-dir')
  const task = { branch, repo, workspace, gitDir, sha }
  checkWorkspace(task)
  return task
}

export function checkWorkspace(task: Task) {
  const w = task.workspace
  if (
    realpathSync(w) !== w ||
    git(w, 'rev-parse', '--absolute-git-dir') !== task.gitDir ||
    git(w, 'symbolic-ref', 'HEAD') !== 'refs/heads/' + task.branch ||
    git(w, 'rev-parse', 'HEAD') !== task.sha
  )
    throw new Error('提交或工作树发生变化，拒绝继续')
  ensureClean(w)
}

export function fastForward(root: string, base: string, sha: string) {
  ensureClean(root)
  if (
    git(root, 'symbolic-ref', 'HEAD') !== 'refs/heads/main' ||
    git(root, 'rev-parse', 'HEAD') !== base
  )
    throw new Error('主工作树已改变')
  git(root, 'merge-base', '--is-ancestor', base, sha)
  git(root, 'merge', '--ff-only', '--no-overwrite-ignore', sha)
  if (git(root, 'rev-parse', 'HEAD') !== sha) throw new Error('快进后的 main 不匹配')
}

export function allowRemoval(root: string, task: Ticket, base: string) {
  if (
    !/^[a-z][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/u.test(task.branch) ||
    dirname(task.workspace) !== join(root, '.cache', 'worktrees') ||
    dirname(task.gitDir) !== join(root, '.git', 'worktrees')
  )
    throw new Error('任务目录身份不匹配')
  if (base === '' || git(root, 'rev-parse', 'refs/heads/main') !== base)
    throw new Error('清理凭据与主线不匹配')
  git(root, 'merge-base', '--is-ancestor', task.sha, base)
  git(root, 'merge-base', '--is-ancestor', task.head, base)
  if (existsSync(task.workspace)) {
    checkWorkspace(task)
    const ignored = git(
      task.workspace,
      'ls-files',
      '-o',
      '-i',
      '--exclude-standard',
      '--directory',
      '--no-empty-directory',
      '-z',
    )
      .split('\0')
      .filter(Boolean)
    const outputs = new Set([
      'node_modules/',
      'packages/forgeloop/node_modules/',
      'packages/forgeloop/client.js',
      'packages/forgeloop/lib/',
      'packages/forgeloop/dist/',
      'packages/forgeloop/reports/',
      'packages/forgeloop/runtime-identity.json',
    ])
    if (ignored.some((f) => !outputs.has(f)) || findWorkspaceLinks(task.workspace).length > 0)
      throw new Error('存在额外忽略文件或外部链接，保留工作树')
    checkWorkspace(task)
  } else if (task.cleaning === '' || existsSync(task.gitDir))
    throw new Error('工作树状态不明，保留分支')
}
export function removeLocal(root: string, task: Ticket) {
  allowRemoval(root, task, task.cleaning)
  const ref = 'refs/heads/' + task.branch
  if (existsSync(task.workspace)) git(root, 'worktree', 'remove', task.workspace)
  const branch = git(root, 'for-each-ref', '--format=%(objectname)', ref)
  if (branch === '') return
  if (branch !== task.sha || git(root, 'for-each-ref', '--format=%(worktreepath)', ref) !== '')
    throw new Error('本地分支已变化')
  git(root, 'merge-base', '--is-ancestor', branch, 'refs/heads/main')
  git(root, 'update-ref', '-d', ref, branch)
}
