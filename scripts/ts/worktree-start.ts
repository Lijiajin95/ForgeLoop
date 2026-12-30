import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { acquireMergeLock } from './merge-lock.ts'
import { ensureClean } from './worktree-local.ts'

function fail(message: string): never {
  console.error(`[worktree-start] ${message}`)
  process.exit(1)
}

function git(args: readonly string[]): string {
  return execFileSync('git', args, { encoding: 'utf8' }).trim()
}

const task = (process.argv[2] ?? '').trim()
const branch = (process.argv[3] ?? `feat/${task}`).trim()
if (!/^[a-z0-9][a-z0-9-]*$/.test(task)) {
  fail('用法：just worktree-start <task> [branch]；task 只允许小写字母、数字和连字符')
}
if (!/^[a-z][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/.test(branch)) {
  fail(`分支名不合法：${branch}`)
}
const root = git(['rev-parse', '--show-toplevel'])
const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir'])
if (common !== join(root, '.git')) fail('必须从主工作树开始')
const lock = acquireMergeLock(common)
process.on('exit', () => lock.release())
if (git(['rev-parse', '--abbrev-ref', 'HEAD']) !== 'main') {
  fail('必须在 main 工作树中执行')
}
ensureClean(root)
const base = git(['rev-parse', 'HEAD'])
if (
  git(['remote']).split('\n').includes('origin') &&
  git(['rev-parse', '--verify', 'refs/remotes/origin/main']) !== base
)
  fail('本地 main 与已知远端不一致，请核对 just worktree-sync')

if (git(['branch', '--list', branch])) fail(`分支已存在：${branch}`)

const path = join(root, '.cache', 'worktrees', task)
if (existsSync(path)) fail(`worktree 目录已存在：${path}`)
mkdirSync(join(root, '.cache', 'worktrees'), { recursive: true })
git(['worktree', 'add', path, '-b', branch, base])
console.log(`[worktree-start] 已创建 ${path}`)
console.log('[worktree-start] 进入后先运行 pnpm install（共享 pnpm store）')
console.log(
  `[worktree-start] 分支 ${branch}；完成后按授权推送任务分支，再回主工作树执行 just worktree-merge ${branch}`,
)
