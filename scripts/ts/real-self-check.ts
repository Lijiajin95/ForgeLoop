import { execFileSync } from 'node:child_process'

export const SELF_CHECK_CONFIG = {
  engineeringFacts: [
    '插件源码位于 packages/forgeloop/src/，行为测试位于 packages/forgeloop/tests/，使用 TypeScript 与 Vitest。',
    '按需求指定的命令，在项目根目录运行。每个任务的 test_command 均为 ["node","scripts/m1-check.mjs"]。',
    '验收入口会自动选取变更的测试。保留工程门禁、脚本和依赖配置，只修改需求允许的文件。',
  ],
  formalTestTimeoutSeconds: 1200,
}

export const REAL_SELF_CHECK_SCRIPT = `#!/usr/bin/env node
import { requireSelfCommitHook, selfCheckTargets } from './ts/real-self-scope.ts'
import { execFileSync } from 'node:child_process'
import { existsSync, rmdirSync, symlinkSync, unlinkSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const cwd = process.cwd()
const deps = resolve(process.env.FORGELOOP_SELF_NODE_MODULES || findDeps(cwd) || join(cwd, 'node_modules'))
function findDeps(start) {
  let dir = start
  for (;;) {
    const candidate = join(dir, 'node_modules')
    if (existsSync(candidate)) return candidate
    const parent = dirname(dir)
    if (parent === dir) return ''
    dir = parent
  }
}
const tsc = join(deps, 'typescript', 'bin', 'tsc')
if (!existsSync(tsc)) {
  console.error('[m1-check] 依赖根不可用：' + deps + '；需要 FORGELOOP_SELF_NODE_MODULES')
  process.exit(1)
}

const link = join(cwd, 'node_modules')
let created = false
if (!existsSync(link)) {
  // 验证/提交工作树通常没有 node_modules；优先使用祖先目录中预先建立的依赖链接，
  // 不在候选工作树内创建 junction，避免被宿主沙箱拒绝。
  const ancestor = findDeps(cwd)
  if (ancestor && resolve(ancestor) !== resolve(link)) {
    process.env.FORGELOOP_SELF_NODE_MODULES = ancestor
  } else {
    try {
      symlinkSync(deps, link, 'junction')
      created = true
    } catch (error) {
      console.error('[m1-check] 无法建立 node_modules：' + (error && error.message ? error.message : String(error)))
      process.exit(1)
    }
  }
}

let code = 0
try {
  execFileSync(process.execPath, [tsc, '-p', 'packages/forgeloop/tsconfig.json', '--noEmit'], { cwd, stdio: 'inherit' })
  execFileSync(process.execPath, ['--experimental-strip-types', join(cwd, 'packages', 'forgeloop', 'scripts', 'build-client.ts')], { cwd: join(cwd, 'packages', 'forgeloop'), stdio: 'inherit' })
  const tests = selfCheckTargets(cwd, dirname(deps))
  console.log('[m1-check] ' + JSON.stringify(tests))
  execFileSync(process.execPath, [join(deps, 'vitest', 'vitest.mjs'), 'run', ...tests, '--reporter=default'], {
    cwd: join(cwd, 'packages', 'forgeloop'),
    stdio: 'inherit',
  })
  if (process.argv.includes('--prepare-commit')) requireSelfCommitHook(cwd)
  if (process.argv.includes('--commit')) {
    execFileSync(process.execPath, ['scripts/ts/check-repo.ts', '--fast'], { cwd, stdio: 'inherit' })
  }
} catch (error) {
  console.error('[m1-check] ' + (error instanceof Error ? error.message : String(error)))
  code = error && typeof error.status === 'number' && error.status > 0 ? error.status : 1
} finally {
  if (created) {
    try {
      rmdirSync(link)
    } catch {
      try {
        unlinkSync(link)
      } catch {
        // 链接已被移除；没有需要清理的副作用。
      }
    }
  }
}
process.exit(code)
`

export function configureProjectHooks(project: string): void {
  try {
    execFileSync(
      process.platform === 'win32' ? 'git.exe' : 'git',
      ['config', 'core.hooksPath', '.githooks'],
      {
        cwd: project,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`设置项目 Hook 配置失败：${detail}`)
  }
}
