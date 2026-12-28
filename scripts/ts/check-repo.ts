/**
 * 跨平台仓库检查：与 just check / just commit-check 的步骤保持一致，供 commitCheckCommand
 * 在 Linux/Windows 使用。不依赖 just；pnpm 与 node 通过 scripts/ts/platform.ts 启动。
 *
 * 三种模式，最后一步分别是：
 * - 默认 `pnpm run test`：全量行为测试，用于本地手工核对；
 * - `--fast`：快速用例（`pnpm run test:fast`，排除依赖真实 Git/构建/多进程的慢文件），
 *   本地提交与 Agent 自动提交使用；
 * - `--coverage`：全量行为测试 + 逐文件四项 100% 原始计数覆盖率门槛与 Git 源码清单核对，
 *   GitHub Actions 的完整门禁使用，不能用一个跳过未覆盖源码的“报告生成成功”代替。
 *
 * `--fast` 与 `--coverage` 互斥：快速用例不带覆盖率统计，混用会得到虚假的覆盖率结论。
 */
import { spawnSync } from 'node:child_process'
import { launch, pnpmLaunch, type Launch } from './platform.ts'

interface Step {
  readonly name: string
  readonly command: Launch
}

const node = (...args: string[]): Launch => launch(process.execPath, args)

const withCoverage = process.argv.includes('--coverage')
const fast = process.argv.includes('--fast')
const staticOnly = process.argv.includes('--static')

if (withCoverage && fast) {
  process.stderr.write('[check-repo] --fast 与 --coverage 不能同时使用\n')
  process.exit(2)
}
if (staticOnly && (withCoverage || fast)) {
  process.stderr.write('[check-repo] --static 不能与 --fast 或 --coverage 同时使用\n')
  process.exit(2)
}

const staticSteps: readonly Step[] = [
  {
    name: 'verify-image-static',
    command: node('scripts/ts/verification-image.ts', 'check-static'),
  },
  { name: 'document-policy', command: node('scripts/ts/document-policy.ts') },
  { name: 'hook-check', command: node('scripts/ts/hook-check.ts') },
  {
    name: 'build-server',
    command: pnpmLaunch(['--filter', 'forgeloop-dsh', 'run', 'build:server']),
  },
  {
    name: 'build-client',
    command: pnpmLaunch(['--filter', 'forgeloop-dsh', 'run', 'build:client']),
  },
  { name: 'typecheck', command: pnpmLaunch(['--filter', 'forgeloop-dsh', 'run', 'typecheck']) },
  {
    name: 'typecheck-tests',
    command: pnpmLaunch(['--filter', 'forgeloop-dsh', 'run', 'typecheck:tests']),
  },
  { name: 'lint', command: pnpmLaunch(['run', 'lint']) },
  { name: 'contracts', command: node('scripts/ts/contracts.ts') },
  { name: 'budget', command: node('scripts/ts/token-budget.ts') },
  { name: 'assertions', command: node('scripts/ts/assertion-budget.ts') },
  { name: 'reliability-registry', command: node('scripts/ts/reliability-registry.ts') },
]

const testStep: Step = {
  name: withCoverage ? 'coverage' : fast ? 'test:fast' : 'test',
  command: pnpmLaunch([
    '--filter',
    'forgeloop-dsh',
    'run',
    withCoverage ? 'coverage' : fast ? 'test:fast' : 'test',
  ]),
}

const coverageGateStep: Step = {
  name: 'coverage-gate',
  command: node('scripts/ts/coverage-gate.ts'),
}

const testSteps = withCoverage ? [testStep, coverageGateStep] : [testStep]
const steps: readonly Step[] = staticOnly ? staticSteps : [...staticSteps, ...testSteps]

let failed = false
for (const step of steps) {
  process.stdout.write(`[check-repo] ${step.name}\n`)
  const result = spawnSync(step.command.file, [...step.command.args], {
    stdio: 'inherit',
    ...(step.command.spawnOptions ?? {}),
  })
  if (result.status !== 0) {
    failed = true
    process.stderr.write(`[check-repo] ${step.name} 失败（退出码 ${result.status ?? 'null'}）\n`)
    break
  }
}
if (failed) process.exit(1)
process.stdout.write(
  `[check-repo] 全部通过${withCoverage ? '（含逐文件覆盖率门槛）' : fast ? '（快速用例）' : staticOnly ? '（静态检查）' : ''}\n`,
)
