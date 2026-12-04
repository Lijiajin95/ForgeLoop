/**
 * 在普通运行与 Stryker 沙箱中都找到仓库根的可靠性清单。
 *
 * Stryker 会把 packages/forgeloop 下的文件复制进 .stryker-tmp/sandbox-*，
 * 从 import.meta.url 固定上跳三级在沙箱里会落到 packages/forgeloop。
 * 这里从当前文件向上逐级查找 contracts/reliability.json，找不到就明确失败。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseJsonRecord } from './support/runtime.js'

function contractValue<T>(text: string): NoInfer<T> {
  const parsed = parseJsonRecord(text, '可靠性契约')
  const isContract = (value: unknown): value is T => typeof value === 'object' && value !== null
  if (!isContract(parsed)) throw new Error('可靠性契约必须是对象')
  return parsed
}

export function loadReliabilityContract<T>(): NoInfer<T> {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = join(dir, 'contracts', 'reliability.json')
    if (existsSync(candidate)) {
      return contractValue<T>(readFileSync(candidate, 'utf8'))
    }
    dir = resolve(dir, '..')
  }
  throw new Error('找不到 contracts/reliability.json（普通运行或 Stryker 沙箱）')
}
