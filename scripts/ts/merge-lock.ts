/**
 * 合并落地锁：同一仓库同一时间只允许一个 worktree 合并进 main。
 *
 * 多个 Agent 并行开发时，落地必须串行：锁文件放在 `.cache/worktrees/.merge.lock`，
 * 进程异常退出留下的锁按开始时间或已死 pid 判定为陈旧并接管。
 */
import { randomUUID } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs'
import { join } from 'node:path'

export interface MergeLock {
  readonly path: string
  readonly token: string
  release(): void
}

export interface AcquireOptions {
  readonly pid?: number
  readonly now?: number
  readonly staleMs?: number
}

interface LockFile {
  readonly token: string
  readonly pid: number
  readonly startedAt: number
}

export function lockPath(dir: string): string {
  return join(dir, '.merge.lock')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readLock(path: string): LockFile | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (!isRecord(parsed)) return undefined
    const record = parsed
    const token = record['token']
    const pid = record['pid']
    const startedAt = record['startedAt']
    if (typeof token !== 'string' || typeof pid !== 'number' || typeof startedAt !== 'number') {
      return undefined
    }
    return { token, pid, startedAt }
  } catch {
    return undefined
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return !(error instanceof Error && 'code' in error && error.code === 'ESRCH')
  }
}

function isStale(lock: LockFile, now: number, staleMs: number): boolean {
  return now - lock.startedAt > staleMs || !pidAlive(lock.pid)
}

function isExistsError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'EEXIST'
}

export function acquireMergeLock(dir: string, options: AcquireOptions = {}): MergeLock {
  const path = lockPath(dir)
  const token = randomUUID()
  const pid = options.pid ?? process.pid
  const now = options.now ?? Date.now()
  const staleMs = options.staleMs ?? 10 * 60_000
  mkdirSync(dir, { recursive: true })
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(path, 'wx')
      writeSync(fd, JSON.stringify({ token, pid, startedAt: now }))
      closeSync(fd)
      return makeLock(path, token)
    } catch (error) {
      if (!isExistsError(error)) throw error
      const existing = readLock(path)
      if (existing !== undefined && !isStale(existing, now, staleMs)) {
        throw new Error(
          `另一个合并正在进行（pid=${existing.pid}，开始于 ${new Date(existing.startedAt).toISOString()}）；` +
            '等它结束后重试，或确认进程已退出后删除 .cache/worktrees/.merge.lock',
        )
      }
      rmSync(path, { force: true })
    }
  }
  throw new Error('无法取得合并锁；请检查 .cache/worktrees/.merge.lock')
}

function makeLock(path: string, token: string): MergeLock {
  const release = (): void => {
    const current = readLock(path)
    if (current !== undefined && current.token !== token) return
    rmSync(path, { force: true })
  }
  return { path, token, release }
}
