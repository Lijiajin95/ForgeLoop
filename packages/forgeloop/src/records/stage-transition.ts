import { RuleViolationError } from '../domain/errors.js'
import type { StageTransition } from '../domain/status.js'
import type { Database } from './db.js'
import { isoNow } from './db.js'
import { text } from './rows.js'

export type StageTransitionHandler = (transition: StageTransition) => void

interface RequirementStore {
  readonly db: Database
}

const handlers = new WeakMap<RequirementStore, StageTransitionHandler>()

export function setStageTransitionHandler(
  store: RequirementStore | undefined,
  handler: StageTransitionHandler,
): void {
  if (store === undefined || typeof store !== 'object') return
  handlers.set(store, handler)
}

export function setRequirementStatus(
  store: RequirementStore,
  reqId: string,
  status: string,
  reason = '',
): void {
  const row = store.db.prepare('SELECT status FROM requirements WHERE req_id = ?').get(reqId)
  const before = text(row ?? {}, 'status')
  const result = store.db
    .prepare('UPDATE requirements SET status = ?, blocked_reason = ? WHERE req_id = ?')
    .run(status, reason, reqId)
  if (result.changes === 0) throw new RuleViolationError(`未找到需求 ${reqId}`)
  if (before === status) return
  try {
    handlers.get(store)?.({ reqId, from: before, to: status, at: isoNow() })
  } catch {
    return
  }
}
