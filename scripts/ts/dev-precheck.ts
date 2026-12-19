import { spawnSync } from 'node:child_process'

const steps: readonly (readonly [string, readonly string[]])[] = [
  ['token-budget', ['scripts/ts/token-budget.ts']],
  ['lint', ['scripts/ts/run-oxlint.ts']],
]

for (const [name, argv] of steps) {
  const result = spawnSync(process.execPath, [...argv], { cwd: process.cwd(), stdio: 'inherit' })
  if (result.status !== 0) {
    console.error(`[dev-precheck] ${name} 未通过（退出码 ${result.status ?? 'null'}）`)
    process.exit(result.status ?? 1)
  }
}
console.log('[dev-precheck] OK：token 预算与 lint 通过')
