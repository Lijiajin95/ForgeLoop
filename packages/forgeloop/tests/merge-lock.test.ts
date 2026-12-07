import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { acquireMergeLock, lockPath } from '../../../scripts/ts/merge-lock.js'

const dirs: string[] = []

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'forgeloop-merge-lock-'))
  dirs.push(dir)
  return dir
}

function plant(dir: string, content: string): void {
  writeFileSync(lockPath(dir), content, 'utf8')
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
  }
})

describe('合并落地锁', () => {
  it('同一时间只允许一个合并', () => {
    const dir = temp()
    const first = acquireMergeLock(dir)
    expect(existsSync(lockPath(dir))).toBe(true)
    expect(() => acquireMergeLock(dir)).toThrow('另一个合并正在进行')
    first.release()
    expect(existsSync(lockPath(dir))).toBe(false)
    const second = acquireMergeLock(dir)
    second.release()
  })

  it('过期或进程已死的锁会被接管', () => {
    const dir = temp()
    plant(dir, JSON.stringify({ token: 'old', pid: process.pid, startedAt: 0 }))
    acquireMergeLock(dir, { now: 60 * 60_000 }).release()
    plant(dir, JSON.stringify({ token: 'dead', pid: 999999, startedAt: Date.now() }))
    acquireMergeLock(dir).release()
  })

  it('锁内容损坏时视为陈旧', () => {
    const dir = temp()
    plant(dir, 'not json')
    acquireMergeLock(dir).release()
  })

  it('只释放自己持有的锁', () => {
    const dir = temp()
    const lock = acquireMergeLock(dir)
    plant(dir, JSON.stringify({ token: 'other', pid: process.pid, startedAt: Date.now() }))
    lock.release()
    expect(existsSync(lockPath(dir))).toBe(true)
    expect(JSON.parse(readFileSync(lockPath(dir), 'utf8'))).toMatchObject({ token: 'other' })
  })
})
