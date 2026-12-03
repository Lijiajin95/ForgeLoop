import { execFileSync, spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '../..')
const OXLINT = join(ROOT, 'node_modules', 'oxlint', 'bin', 'oxlint')
const CONFIG = join(ROOT, '.oxlintrc.json')
const CLIENT_PREFIX = 'packages/forgeloop/src/client/'
const staged = process.argv.includes('--staged')

function clientFiles(): string[] {
  if (!staged) return ['packages/forgeloop/src/client']
  const output = execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR'], {
    encoding: 'utf8',
  })
  return output
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith(CLIENT_PREFIX) && line.endsWith('.ts'))
}

const files = clientFiles()
if (files.length === 0) {
  console.log('[lint-client] 没有客户端文件')
  process.exit(0)
}

const result = spawnSync(
  process.execPath,
  [
    OXLINT,
    `--config=${CONFIG}`,
    `--tsconfig=${join(ROOT, 'packages', 'forgeloop', 'tsconfig.client.json')}`,
    '--type-aware',
    '--deny-warnings',
    ...files,
  ],
  { cwd: ROOT, stdio: 'inherit' },
)
if (result.error !== undefined) throw result.error
if (result.status !== 0) process.exit(result.status ?? 1)
console.log(`[lint-client] OK：${files.length} 个入口`)
