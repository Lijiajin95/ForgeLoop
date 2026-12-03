import { execFileSync } from 'node:child_process'
import { ESLint } from 'eslint'

const CLIENT_PREFIX = 'packages/forgeloop/src/client/'
const staged = process.argv.includes('--staged')

function clientFiles(): string[] {
  if (!staged) {
    return ['packages/forgeloop/src/client']
  }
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

const eslint = new ESLint({ overrideConfigFile: 'eslint.client.config.ts' })
const results = await eslint.lintFiles(files)
const formatter = await eslint.loadFormatter('stylish')
const text = await formatter.format(results)
if (text) process.stdout.write(text)
const errors = results.reduce((sum, result) => sum + result.errorCount, 0)
if (errors > 0) {
  console.error(`[lint-client] 失败：${errors} 个错误`)
  process.exit(1)
}
console.log(`[lint-client] OK：${results.length} 个文件`)
