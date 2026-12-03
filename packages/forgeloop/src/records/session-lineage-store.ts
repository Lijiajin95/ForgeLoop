import { RuleViolationError } from '../domain/errors.js'
import { ReliabilityStore } from './reliability-store.js'
import { num, text, type Row } from './rows.js'

export interface WorkParentRecord {
  readonly workKey: string
  readonly project: string
  readonly parentSessionId: string
  readonly createdAt: string
  readonly updatedAt: string
}

export type SessionLinkState =
  'dispatching' | 'running' | 'completed' | 'failed' | 'aborted' | 'timeout' | 'pending_reconcile'

export interface SessionLinkRecord {
  readonly childSessionId: string
  readonly parentSessionId: string
  readonly project: string
  readonly role: string
  readonly reqId: string
  readonly requirementVersion: number
  readonly attempt: number
  readonly phase: string
  readonly workKey: string
  readonly candidateSha256: string
  readonly provider: string
  readonly model: string
  readonly transcriptPath: string
  readonly state: SessionLinkState
  readonly detail: string
  readonly createdAt: string
  readonly settledAt: string
}

export interface SessionLinkInput {
  readonly childSessionId: string
  readonly parentSessionId: string
  readonly project: string
  readonly role: string
  readonly reqId?: string | undefined
  readonly requirementVersion?: number | undefined
  readonly attempt?: number | undefined
  readonly phase?: string | undefined
  readonly workKey?: string | undefined
  readonly candidateSha256?: string | undefined
  readonly provider?: string | undefined
  readonly model?: string | undefined
  readonly transcriptPath?: string | undefined
  readonly state: SessionLinkState
  readonly detail?: string | undefined
  readonly now: string
}

const STATES: readonly SessionLinkState[] = [
  'dispatching',
  'running',
  'completed',
  'failed',
  'aborted',
  'timeout',
  'pending_reconcile',
]

function stateOf(value: string): SessionLinkState {
  return STATES.find((state) => state === value) ?? 'failed'
}

function workParentFromRow(row: Row): WorkParentRecord {
  return {
    workKey: text(row, 'work_key'),
    project: text(row, 'project'),
    parentSessionId: text(row, 'parent_session_id'),
    createdAt: text(row, 'created_at'),
    updatedAt: text(row, 'updated_at'),
  }
}

function linkFromRow(row: Row): SessionLinkRecord {
  return {
    childSessionId: text(row, 'child_session_id'),
    parentSessionId: text(row, 'parent_session_id'),
    project: text(row, 'project'),
    role: text(row, 'role'),
    reqId: text(row, 'req_id'),
    requirementVersion: num(row, 'requirement_version'),
    attempt: num(row, 'attempt'),
    phase: text(row, 'phase'),
    workKey: text(row, 'work_key'),
    candidateSha256: text(row, 'candidate_sha256'),
    provider: text(row, 'provider'),
    model: text(row, 'model'),
    transcriptPath: text(row, 'transcript_path'),
    state: stateOf(text(row, 'state')),
    detail: text(row, 'detail'),
    createdAt: text(row, 'created_at'),
    settledAt: text(row, 'settled_at'),
  }
}

export class SessionLineageStore extends ReliabilityStore {
  workParent(workKey: string): WorkParentRecord | null {
    const row = this.db.prepare('SELECT * FROM work_parents WHERE work_key = ?').get(workKey)
    return row ? workParentFromRow(row) : null
  }

  recordWorkParent(input: {
    workKey: string
    project: string
    parentSessionId: string
    now: string
  }): WorkParentRecord {
    this.db
      .prepare(
        `INSERT INTO work_parents (work_key, project, parent_session_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(work_key) DO UPDATE SET updated_at = excluded.updated_at`,
      )
      .run(input.workKey, input.project, input.parentSessionId, input.now, input.now)
    const record = this.workParent(input.workKey)
    if (!record) throw new RuleViolationError(`工作父会话 ${input.workKey} 写入后不可读`)
    return record
  }

  sessionLink(childSessionId: string): SessionLinkRecord | null {
    const row = this.db
      .prepare('SELECT * FROM session_links WHERE child_session_id = ?')
      .get(childSessionId)
    return row ? linkFromRow(row) : null
  }

  pendingLinks(project: string): SessionLinkRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM session_links
          WHERE project = ? AND req_id <> ''
            AND state IN ('dispatching', 'running', 'pending_reconcile')
          ORDER BY created_at`,
      )
      .all(project)
    return rows.map(linkFromRow)
  }

  /** 跨运行时认领一次启动核对；同一 owner 只成功一次，新宿主可接管旧认领。 */
  claimRecovery(reqId: string, phase: string, owner: string, now: string): boolean {
    const result = this.db
      .prepare(
        `INSERT INTO session_recovery_claims (req_id, phase, owner, claimed_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(req_id, phase) DO UPDATE SET
           owner = excluded.owner,
           claimed_at = excluded.claimed_at
         WHERE session_recovery_claims.owner <> excluded.owner`,
      )
      .run(reqId, phase, owner, now)
    return result.changes > 0
  }

  sessionLinksForRequirement(reqId: string): SessionLinkRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM session_links WHERE req_id = ? ORDER BY created_at')
      .all(reqId)
    return rows.map(linkFromRow)
  }

  sessionLinkForWork(workKey: string, attempt: number): SessionLinkRecord | null {
    const row = this.db
      .prepare(
        'SELECT * FROM session_links WHERE work_key = ? AND attempt = ? ORDER BY created_at DESC LIMIT 1',
      )
      .get(workKey, attempt)
    return row ? linkFromRow(row) : null
  }

  recordSessionLink(input: SessionLinkInput): SessionLinkRecord {
    this.db
      .prepare(
        `INSERT INTO session_links
           (child_session_id, parent_session_id, project, role, req_id, requirement_version,
            attempt, phase, work_key, candidate_sha256, provider, model, transcript_path, state,
            detail, created_at, settled_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '')
         ON CONFLICT(child_session_id) DO UPDATE SET
           parent_session_id = excluded.parent_session_id,
           state = excluded.state,
           detail = excluded.detail,
           transcript_path = excluded.transcript_path,
           settled_at = ''`,
      )
      .run(
        input.childSessionId,
        input.parentSessionId,
        input.project,
        input.role,
        input.reqId ?? '',
        input.requirementVersion ?? 0,
        input.attempt ?? 0,
        input.phase ?? '',
        input.workKey ?? '',
        input.candidateSha256 ?? '',
        input.provider ?? '',
        input.model ?? '',
        input.transcriptPath ?? '',
        input.state,
        input.detail ?? '',
        input.now,
      )
    const record = this.sessionLink(input.childSessionId)
    if (!record) throw new RuleViolationError(`子会话 ${input.childSessionId} 写入后不可读`)
    return record
  }

  settleSessionLink(input: {
    childSessionId: string
    state: SessionLinkState
    detail?: string
    transcriptPath?: string
    now: string
  }): void {
    this.db
      .prepare(
        `UPDATE session_links
            SET state = ?, detail = ?, transcript_path = COALESCE(NULLIF(?, ''), transcript_path),
                settled_at = ?
          WHERE child_session_id = ?`,
      )
      .run(
        input.state,
        input.detail ?? '',
        input.transcriptPath ?? '',
        input.now,
        input.childSessionId,
      )
  }
}
