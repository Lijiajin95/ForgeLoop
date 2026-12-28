import type { Database } from './db.js'
import { num, text, type Row } from './rows.js'
import { RuleViolationError } from '../domain/errors.js'
import { QUEUE_CLAIMED, QUEUE_QUEUED } from '../domain/requirement-queue.js'
import type {
  NewQueueEntry,
  RequirementQueueEntry,
  RequirementQueueStore,
} from '../domain/requirement-queue.js'

function entryFromRow(row: Row): RequirementQueueEntry {
  return {
    requirementId: text(row, 'req_id'),
    project: text(row, 'project'),
    enqueuedAt: text(row, 'enqueued_at'),
    sequence: num(row, 'sequence'),
    state: text(row, 'state') === QUEUE_CLAIMED ? QUEUE_CLAIMED : QUEUE_QUEUED,
    claimedAt: text(row, 'claimed_at'),
  }
}

export class SqliteRequirementQueueStore implements RequirementQueueStore {
  private readonly db: Database

  constructor(db: Database) {
    this.db = db
  }

  append(entry: NewQueueEntry): RequirementQueueEntry {
    return this.db.transaction(() => this.insert(entry))
  }

  reschedule(entry: NewQueueEntry): RequirementQueueEntry {
    return this.db.transaction(() => {
      const existing = this.find(entry.requirementId)
      if (!existing) return this.insert(entry)
      if (existing.project !== entry.project) {
        throw new RuleViolationError(
          `队列中的需求 ${entry.requirementId} 属于项目 ${existing.project}`,
        )
      }
      this.db.handle
        .prepare("UPDATE requirement_queue SET state = 'queued', claimed_at = '' WHERE req_id = ?")
        .run(entry.requirementId)
      return { ...existing, state: QUEUE_QUEUED, claimedAt: '' }
    })
  }

  private insert(entry: NewQueueEntry): RequirementQueueEntry {
    const row = this.db
      .prepare('SELECT COALESCE(MAX(sequence), 0) + 1 AS next FROM requirement_queue')
      .get()
    const sequence = num(row, 'next', 1)
    this.db.handle
      .prepare(
        `INSERT INTO requirement_queue (req_id, project, enqueued_at, sequence, state, claimed_at)
         VALUES (?, ?, ?, ?, ?, '')`,
      )
      .run(entry.requirementId, entry.project, entry.enqueuedAt, sequence, QUEUE_QUEUED)
    return { ...entry, sequence, state: QUEUE_QUEUED, claimedAt: '' }
  }

  find(requirementId: string): RequirementQueueEntry | null {
    const row = this.db
      .prepare('SELECT * FROM requirement_queue WHERE req_id = ?')
      .get(requirementId)
    return row ? entryFromRow(row) : null
  }

  list(): readonly RequirementQueueEntry[] {
    const rows = this.db
      .prepare('SELECT * FROM requirement_queue ORDER BY enqueued_at ASC, sequence ASC')
      .all()
    return rows.map(entryFromRow)
  }

  claimNext(claimedAt: string): RequirementQueueEntry | null {
    return this.db.transaction(() => {
      const busy = this.db.handle
        .prepare("SELECT req_id FROM requirement_queue WHERE state = 'claimed' LIMIT 1")
        .get()
      if (busy) return null
      const row = this.db.handle
        .prepare(
          `SELECT * FROM requirement_queue WHERE state = 'queued'
           ORDER BY enqueued_at ASC, sequence ASC LIMIT 1`,
        )
        .get()
      if (!row) return null
      this.db.handle
        .prepare("UPDATE requirement_queue SET state = 'claimed', claimed_at = ? WHERE req_id = ?")
        .run(claimedAt, text(row, 'req_id'))
      return { ...entryFromRow(row), state: QUEUE_CLAIMED, claimedAt }
    })
  }

  requeueRevision(requirementId: string, project: string): boolean {
    const result = this.db
      .prepare("UPDATE requirement_queue SET state=?, claimed_at='' WHERE req_id=? AND project=?")
      .run(QUEUE_QUEUED, requirementId, project)
    return result.changes > 0
  }

  remove(requirementId: string): boolean {
    const result = this.db
      .prepare('DELETE FROM requirement_queue WHERE req_id = ?')
      .run(requirementId)
    return result.changes > 0
  }
}
