import { afterEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '../../..')
const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function workspace(baseline: string | null, source = 'export const value = 1\n'): string {
  const dir = mkdtempSync(join(tmpdir(), 'forgeloop-token-budget-'))
  dirs.push(dir)
  mkdirSync(join(dir, 'scripts/ts/support'), { recursive: true })
  mkdirSync(join(dir, 'packages/forgeloop/src'), { recursive: true })
  cpSync(join(ROOT, 'scripts/ts/token-budget.ts'), join(dir, 'scripts/ts/token-budget.ts'))
  cpSync(join(ROOT, 'scripts/ts/support/runtime.ts'), join(dir, 'scripts/ts/support/runtime.ts'))
  writeFileSync(join(dir, 'packages/forgeloop/src/a.ts'), source)
  if (baseline !== null) {
    writeFileSync(join(dir, 'scripts/token-budget-baseline.json'), baseline)
  }
  return dir
}

function runBudget(dir: string): { status: number; output: string } {
  const result = spawnSync(process.execPath, ['scripts/ts/token-budget.ts'], {
    cwd: dir,
    encoding: 'utf8',
  })
  return { status: result.status ?? 1, output: `${result.stdout}${result.stderr}` }
}

function tokensOf(dir: string): number {
  const match = /a\.ts (\d+)/u.exec(runBudget(dir).output)
  expect(match).not.toBeNull()
  return Number(match?.[1])
}

describe('authoritative token budget boundary', () => {
  it('accepts a file exactly at its configured budget and rejects one token over', () => {
    const probe = workspace('{}')
    const tokens = tokensOf(probe)
    expect(tokens).toBeGreaterThan(0)

    const atLimit = workspace(JSON.stringify({ 'packages/forgeloop/src/a.ts': tokens }))
    expect(runBudget(atLimit).status).toBe(0)

    const overLimit = workspace(JSON.stringify({ 'packages/forgeloop/src/a.ts': tokens - 1 }))
    const rejected = runBudget(overLimit)
    expect(rejected.status).toBe(1)
    expect(rejected.output).toContain(
      `packages/forgeloop/src/a.ts: ${tokens} tokens > ${tokens - 1}（文件上限 25000）`,
    )
  })

  it('fails closed with a readable message when the baseline is malformed or missing', () => {
    const malformed = workspace('{"oops":')
    expect(runBudget(malformed).status).toBe(1)
    const wrongShape = workspace('{"packages/forgeloop/src/a.ts":"x"}')
    expect(runBudget(wrongShape).output).toContain('token 预算基线格式无效')
    const missing = workspace(null)
    expect(runBudget(missing).status).toBe(1)
  })
})
