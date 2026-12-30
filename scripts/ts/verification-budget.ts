import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { VERIFICATION_TARGETS, type VerificationTarget } from './verification-container.ts'

interface Budget {
  readonly batch: string
  readonly maxStarts: number
  readonly timeoutSeconds: number
}

export interface StartReceipt extends Budget {
  readonly number: number
  readonly startedAt: string
  status: 'reserved' | 'completed' | 'failed' | 'timed_out' | 'cancelled'
  elapsedMs: number | null
}

function positive(env: NodeJS.ProcessEnv, key: string, max = Number.MAX_SAFE_INTEGER): number {
  const raw = env[key] ?? ''
  const n = Number(raw)
  if (!/^[1-9]\d*$/u.test(raw) || !Number.isSafeInteger(n) || n > max)
    throw new Error(`付费验收需要 ${key} 为不超过 ${max} 的正整数`)
  return n
}

export function timeoutSeconds(env: NodeJS.ProcessEnv): number {
  return positive(env, 'FORGELOOP_VERIFY_TIMEOUT_SECONDS', 2_147_483)
}

export function paidBudget(target: VerificationTarget, env: NodeJS.ProcessEnv): Budget | null {
  const model = VERIFICATION_TARGETS[target].model
  if (model === 'none' || model === 'preflight') return null
  const batch = env['FORGELOOP_VERIFY_BATCH'] ?? ''
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/u.test(batch))
    throw new Error(
      '付费验收需要明确的 FORGELOOP_VERIFY_BATCH（1 至 64 位小写字母、数字、下划线或连字符）',
    )
  return {
    batch,
    maxStarts: positive(env, 'FORGELOOP_VERIFY_MAX_STARTS'),
    timeoutSeconds: timeoutSeconds(env),
  }
}

function nextNumber(db: DatabaseSync, budget: Budget): number {
  const row = db
    .prepare(
      'SELECT max_starts, timeout_seconds, number FROM starts WHERE batch=? ORDER BY number DESC LIMIT 1',
    )
    .get(budget.batch)
  if (!row) return 1
  if (row['max_starts'] !== budget.maxStarts || row['timeout_seconds'] !== budget.timeoutSeconds)
    throw new Error('同批次付费验收不能变更次数或时长上限')
  const used = Number(row['number'])
  if (used >= budget.maxStarts) throw new Error('本批付费验收启动次数已耗尽')
  return used + 1
}

export function checkBudget(dir: string, budget: Budget): void {
  const path = join(dir, 'starts.sqlite')
  if (!existsSync(path)) return
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    nextNumber(db, budget)
  } finally {
    db.close()
  }
}

export function reserveStart(
  dir: string,
  budget: Budget,
  target: VerificationTarget,
  run: string,
): StartReceipt {
  mkdirSync(dir, { recursive: true })
  const db = new DatabaseSync(join(dir, 'starts.sqlite'))
  try {
    db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS starts (
      batch TEXT NOT NULL, number INTEGER NOT NULL, max_starts INTEGER NOT NULL,
      timeout_seconds INTEGER NOT NULL, target TEXT NOT NULL, run TEXT NOT NULL UNIQUE,
      started_at TEXT NOT NULL, PRIMARY KEY(batch,number)
    ) STRICT;
    BEGIN IMMEDIATE`)
    const number = nextNumber(db, budget)
    const startedAt = new Date().toISOString()
    db.prepare('INSERT INTO starts VALUES (?,?,?,?,?,?,?)').run(
      budget.batch,
      number,
      budget.maxStarts,
      budget.timeoutSeconds,
      target,
      run,
      startedAt,
    )
    db.exec('COMMIT')
    return { ...budget, number, startedAt, status: 'reserved', elapsedMs: null }
  } finally {
    db.close()
  }
}

export async function runWithBudget(
  receipt: StartReceipt,
  signal: AbortSignal,
  start: (signal: AbortSignal) => Promise<number>,
  stop: () => void,
): Promise<number> {
  const deadline = new AbortController()
  const elapsed = performance.now()
  const timer = setTimeout(() => deadline.abort(), receipt.timeoutSeconds * 1000)
  const combined = AbortSignal.any([signal, deadline.signal])
  combined.addEventListener('abort', stop, { once: true })
  let code = 1
  try {
    if (!combined.aborted) code = await start(combined)
  } catch (error) {
    if (!combined.aborted) throw error
  } finally {
    clearTimeout(timer)
    combined.removeEventListener('abort', stop)
    receipt.elapsedMs = Math.round(performance.now() - elapsed)
    if (deadline.signal.aborted || code === 124) {
      receipt.status = 'timed_out'
      code = 124
    } else if (signal.aborted) {
      receipt.status = 'cancelled'
      code = 130
    } else receipt.status = code === 0 ? 'completed' : 'failed'
  }
  return code
}
