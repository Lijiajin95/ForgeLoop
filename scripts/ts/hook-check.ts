/**
 * 检查本仓库是否真的通过 .githooks 执行约束。
 *
 * 约束依赖 `core.hooksPath=.githooks` 与两个 Hook 文件；配置缺失时
 * pre-commit / post-commit 都不会运行，规则退化为文档说明。
 */
import { execFileSync } from 'node:child_process'
import { accessSync, constants, existsSync, lstatSync } from 'node:fs'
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
        '请运行 just hooks 安装提交约束。',
    }
  }
  return checkHookFiles(input.present)
}

function checkHookFiles(present: readonly string[]): HookCheckResult {
  const missing = REQUIRED_HOOKS.filter((hook) => !present.includes(hook))
  if (missing.length > 0) {
    return {
      ok: false,
      message: `Hook 缺失或不可执行：${missing.join('、')}，请恢复文件并运行 just hooks。`,
    }
  }
  return { ok: true, message: 'hooks ready' }
}

function executableHook(path: string): boolean {
  try {
    if (!lstatSync(path).isFile()) return false
    accessSync(path, process.platform === 'win32' ? constants.R_OK : constants.X_OK)
    return true
  } catch {
    return false
  }
}

function gitConfig(key: string, cwd: string): string {
  try {
    return execFileSync('git', ['config', '--get', key], { cwd, encoding: 'utf8' }).trim()
  } catch {
    return ''
  }
}

function isSnapshot(root: string): boolean {
  if (
    process.env['FORGELOOP_VERIFICATION_CONTAINER'] === '1' &&
    process.platform === 'linux' &&
    existsSync('/.dockerenv')
  )
    return true
  if (gitConfig('user.email', root) !== 'forgeloop@localhost') return false
  const remote = execFileSync('git', ['remote'], { cwd: root, encoding: 'utf8' }).trim()
  if (remote !== '') return false
  const initial = execFileSync('git', ['log', '--max-parents=0', '--format=%s', 'HEAD'], {
    cwd: root,
    encoding: 'utf8',
  })
  return initial.trim() === 'forgeloop baseline snapshot'
}

function runCli(): void {
  const root = worktreeRoot(process.cwd())
  if (root === undefined) {
    console.log('[hook-check] 不在 Git 工作树中，跳过')
    return
  }
  const present = REQUIRED_HOOKS.filter((hook) => executableHook(resolve(root, '.githooks', hook)))
  const ci = (process.env['CI'] ?? '').trim()
  const filesOnly = (ci !== '' && ci !== '0') || isSnapshot(root)
  const result = filesOnly
    ? checkHookFiles(present)
    : checkHookInstallation({ root, hooksPath: gitConfig('core.hooksPath', root), present })
  if (!result.ok) {
    console.error(`[hook-check] ${result.message}`)
    process.exit(1)
  }
  console.log(filesOnly ? '[hook-check] CI 或隔离快照的 Hook 文件检查通过' : '[hook-check] OK')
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
