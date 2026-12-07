/**
 * 主工作树的提交后自检：代码提交在创建后立刻撤销。
 *
 * `pre-commit` 能被 `git commit --no-verify` 跳过，`post-commit` 不会。
 * 因此这里兜底：主工作树里非合并、且触及代码路径的提交，自动 `git reset --soft`
 * 回提交前状态（改动保留在暂存区），交给人或 Agent 移到 worktree 重做。
 */
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { errorOf } from './support/runtime.ts'
import { isCodePath } from './worktree-guard.ts'

export interface MainCommitInput {
  readonly root: string
  readonly mainRoot: string
  readonly parents: number
  readonly changed: readonly string[]
  readonly previousHead: string
}

export type MainCommitDecision =
  | { readonly action: 'allow'; readonly reason: string }
  | { readonly action: 'revert'; readonly reason: string }

function normalized(path: string): string {
  return resolve(path).replace(/\\/g, '/').replace(/\/$/, '')
}

export function mainCommitDecision(input: MainCommitInput): MainCommitDecision {
  if (normalized(input.root) !== normalized(input.mainRoot)) {
    return { action: 'allow', reason: 'linked worktree' }
  }
  if (input.parents >= 2) return { action: 'allow', reason: 'merge commit' }
  const code = input.changed.filter(isCodePath)
  if (code.length === 0) return { action: 'allow', reason: 'docs-only' }
  return {
    action: 'revert',
    reason:
      `主工作树禁止直接提交代码：${code.join('、')}\n` +
      '该提交已被撤销，改动仍在暂存区。请执行 make worktree-start TASK=<task>，' +
      '在 .cache/worktrees/<task> 中提交，再用 make worktree-merge 快进合并。',
  }
}

function git(args: readonly string[]): string {
  return execFileSync('git', args, { encoding: 'utf8' }).trim()
}

function mainWorktree(): string {
  const first = git(['worktree', 'list', '--porcelain'])
    .split('\n')
    .find((line) => line.startsWith('worktree '))
  if (first === undefined) throw new Error('无法确定主工作树')
  return first.slice('worktree '.length)
}

function previousHeadOf(): string {
  try {
    return git(['rev-parse', '--quiet', '--verify', 'HEAD@{1}'])
  } catch {
    return ''
  }
}

function revert(previousHead: string): void {
  if (previousHead === '') {
    execFileSync('git', ['update-ref', '-d', 'HEAD'], { stdio: 'inherit' })
    return
  }
  execFileSync('git', ['reset', '--soft', previousHead], { stdio: 'inherit' })
}

function runCli(): void {
  const head = git(['rev-parse', '--quiet', '--verify', 'HEAD'])
  if (head === '') return
  const root = git(['rev-parse', '--show-toplevel'])
  const mainRoot = mainWorktree()
  const parents = git(['rev-list', '--parents', '-n', '1', 'HEAD']).split(/\s+/).length - 1
  const changed = git(['diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD'])
    .split('\n')
    .filter(Boolean)
  const previousHead = previousHeadOf()
  const decision = mainCommitDecision({ root, mainRoot, parents, changed, previousHead })
  if (decision.action === 'allow') return
  revert(previousHead)
  console.error(`[main-branch-guard] ${decision.reason}`)
  process.exit(1)
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    runCli()
  } catch (error) {
    console.error(`[main-branch-guard] ${errorOf(error).message}`)
    process.exit(1)
  }
}
