import { spawnSync } from 'node:child_process'

// 候选形成前的确定性工程门禁：与提交检查的静态步骤同源（check-repo --static）。
const result = spawnSync(process.execPath, ['scripts/ts/check-repo.ts', '--static'], {
  stdio: 'inherit',
})
if (result.status !== 0) {
  console.error(`[dev-precheck] 仓库静态门禁未通过（退出码 ${result.status ?? 'null'}）`)
  process.exit(result.status ?? 1)
}
console.log('[dev-precheck] OK：仓库静态门禁通过（check-repo --static）')
