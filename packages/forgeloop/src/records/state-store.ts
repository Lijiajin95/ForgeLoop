import { RuleViolationError } from '../domain/errors.js'
import type { Database } from './db.js'
import { text, type Row } from './rows.js'

export interface StateSnapshotRow {
  readonly snapshotId: string
  readonly at: string
  readonly kind: string
  readonly summary: string
  readonly bodyPath: string
  readonly bodySha256: string
}

/** 系统状态快照：运行事实的追加记录，不进需求库、不参与闸门。 */
export class StateStore {
  constructor(readonly db: Database) {}

  append(row: StateSnapshotRow): void {
    if (row.snapshotId.trim() === '') throw new RuleViolationError('状态快照 id 不能为空')
    if (row.summary.trim() === '') throw new RuleViolationError('状态快照摘要不能为空')
    this.db
      .prepare(
        `INSERT INTO system_state_snapshots
          (snapshot_id, at, kind, summary, body_path, body_sha256)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(row.snapshotId, row.at, row.kind, row.summary, row.bodyPath, row.bodySha256)
  }

  byId(snapshotId: string): StateSnapshotRow | null {
    const row = this.db
      .prepare('SELECT * FROM system_state_snapshots WHERE snapshot_id = ?')
      .get(snapshotId)
    return row === undefined ? null : rowOf(row)
  }

  current(): StateSnapshotRow | null {
    const row = this.db
      .prepare('SELECT * FROM system_state_snapshots ORDER BY at DESC, snapshot_id DESC LIMIT 1')
      .get()
    return row === undefined ? null : rowOf(row)
  }

  list(limit = 20): StateSnapshotRow[] {
    const rows = this.db
      .prepare('SELECT * FROM system_state_snapshots ORDER BY at DESC, snapshot_id DESC LIMIT ?')
      .all(limit)
    return rows.map(rowOf)
  }
}

function rowOf(row: Row): StateSnapshotRow {
  return {
    snapshotId: text(row, 'snapshot_id'),
    at: text(row, 'at'),
    kind: text(row, 'kind'),
    summary: text(row, 'summary'),
    bodyPath: text(row, 'body_path'),
    bodySha256: text(row, 'body_sha256'),
  }
}
