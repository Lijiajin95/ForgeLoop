import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkGuidance } from '../src/runtime/verification-checks.js'

const dirs: string[] = []

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'forgeloop-guidance-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('verification check guidance', () => {
  it('returns the inline eval script that failed', () => {
    const script = 'const ok = check()\nif (!ok) process.exit(1)'
    expect(checkGuidance(['node', '-e', script], '/tmp', 1)).toBe(script)
  })

  it('returns the referenced script file from the workspace', () => {
    const workspace = temp()
    mkdirSync(join(workspace, 'verification/checks'), { recursive: true })
    writeFileSync(join(workspace, 'verification/checks/a.mjs'), 'process.exit(1)\n')
    expect(checkGuidance(['node', 'verification/checks/a.mjs'], workspace, 1)).toContain(
      'process.exit(1)',
    )
  })

  it('keeps the tail of a long script so the assertion stays visible', () => {
    const script = `${'const filler = 1\n'.repeat(200)}process.exit(7)`
    const guidance = checkGuidance(['node', '-e', script], '/tmp', 7)
    expect(guidance).toContain('process.exit(7)')
    expect(guidance.length).toBeLessThan(2600)
  })

  it('returns nothing for successful checks or unrelated commands', () => {
    expect(checkGuidance(['node', '-e', 'x'], '/tmp', 0)).toBe('')
    expect(checkGuidance(['npm', 'run', 'test'], '/tmp', 1)).toBe('')
    expect(checkGuidance(['node', '-e', 'x'], '/tmp', null)).toBe('')
  })
})
