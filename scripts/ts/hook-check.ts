/**
 * 检查本仓库是否真的通过 .githooks 执行约束。
 *
 * 约束依赖 `core.hooksPath=.githooks` 与两个 Hook 文件；配置缺失时
 * pre-commit / post-commit 都不会运行，规则退化为文档说明。
 */
import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { errorOf } from './support/runtime.ts'

export interface HookCheckInput {
  readonly root: string
  readonly hooksPath: string
  readonly present: readonly string[]
}

export interface HookCheckResult {
  readonly ok: boolean
  readonly message: string
}

const REQUIRED_HOOKS = ['pre-commit', 'post-commit'] as const

export function checkHookInstallation(input: HookCheckInput): HookCheckResult {
  const expected = resolve(input.root, '.githooks').replace(/\\/g, '/')
  const configured = input.hooksPath.trim()
  const actual = configured === '' ? '' : resolve(input.root, configured).replace(/\\/g, '/')
  if (actual !== expected) {
    return {
      ok: false,
      message:
        `core.hooksPath 未指向 .githooks（当前：${configured === '' ? '未设置' : configured}）；` +
        '请运行 make hooks 安装提交约束。',
    }
  }
  const missing = REQUIRED_HOOKS.filter((hook) => !input.present.includes(hook))
  if (missing.length > 0) {
    return { ok: false, message: `缺少 Hook：${missing.join('、')}；请运行 make hooks。` }
  }
  return { ok: true, message: 'hooks installed' }
}

function gitConfig(key: string, cwd: string): string {
  try {
    return execFileSync('git', ['config', '--get', key], { cwd, encoding: 'utf8' }).trim()
  } catch {
    return ''
  }
}

function runCli(): void {
  const ci = (process.env['CI'] ?? '').trim()
  if (ci !== '' && ci !== '0') {
    console.log('[hook-check] CI 环境跳过本地 Hook 安装检查')
    return
  }
  const cwd = process.cwd()
  const root = worktreeRoot(cwd)
  if (root === undefined) {
    console.log('[hook-check] 不在 Git 工作树中，跳过')
    return
  }
  const hooksPath = gitConfig('core.hooksPath', root)
  const present = readdirSync(resolve(root, '.githooks')).filter((name) => !name.startsWith('.'))
  const result = checkHookInstallation({ root, hooksPath, present })
  if (!result.ok) {
    console.error(`[hook-check] ${result.message}`)
    process.exit(1)
  }
  console.log('[hook-check] OK')
}

function worktreeRoot(cwd: string): string | undefined {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8' }).trim()
  } catch {
    return undefined
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    runCli()
  } catch (error) {
    console.error(`[hook-check] ${errorOf(error).message}`)
    process.exit(1)
  }
}
