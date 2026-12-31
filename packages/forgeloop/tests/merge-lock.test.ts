import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { acquireMergeLock } from '../../../scripts/ts/merge-lock.ts'

const dirs: string[] = []
function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'fl-merge-lock-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 60 })
})

describe('repository merge ownership', () => {
  it('never steals a live lock by age, and an old release cannot release a new owner', () => {
    const dir = temp()
    const first = acquireMergeLock(dir)
    const now = Date.now
    try {
      Date.now = () => now() + 86400000
      expect(() => acquireMergeLock(dir)).toThrow('另一个合并正在进行')
    } finally {
      Date.now = now
      first.release()
    }
    const second = acquireMergeLock(dir)
    try {
      first.release()
      expect(() => acquireMergeLock(dir)).toThrow('另一个合并正在进行')
    } finally {
      second.release()
    }
  })
  it('uses a real process lock, released even when the subprocess exits without cleanup', () => {
    const dir = temp()
    const path = new URL('../../../scripts/ts/merge-lock.ts', import.meta.url).href
    const script =
      'import {acquireMergeLock} from ' +
      JSON.stringify(path) +
      '; acquireMergeLock(process.argv[1]);process.exit(0)'
    const run = () =>
      spawnSync(process.execPath, ['--input-type=module', '-e', script, dir], { encoding: 'utf8' })
    const lock = acquireMergeLock(dir)
    try {
      expect(run().stderr).toContain('另一个合并正在进行')
    } finally {
      lock.release()
    }
    expect(run().status).toBe(0)
    acquireMergeLock(dir).release()
  })
})
