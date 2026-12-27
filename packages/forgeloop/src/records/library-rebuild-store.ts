import type { Database } from './db.js'
import { num, text, type Row } from './rows.js'
import { asRecord } from '../domain/json.js'
import { RuleViolationError } from '../domain/errors.js'

export type LibraryRebuildStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled'

export const LIBRARY_REBUILD_STATUSES: readonly LibraryRebuildStatus[] = [
  'queued',
  'running',
  'done',
  'failed',
  'cancelled',
]

export type LibraryRebuildStage =
  'archive' | 'collect' | 'synthesize' | 'review' | 'publish' | 'done'

export const LIBRARY_REBUILD_STAGES: readonly LibraryRebuildStage[] = [
  'archive',
  'collect',
  'synthesize',
  'review',
  'publish',
  'done',
]

export interface LibraryRebuildRun {
  readonly runId: string
  readonly project: string
  readonly status: LibraryRebuildStatus
  readonly stage: LibraryRebuildStage
  readonly requestedBy: string
  readonly source: string
  readonly pid: number
  /** 逐批进度：[{index,materials,candidates,status,durationMs,error}]。 */
  readonly batchLogJson: string
  readonly materials: number
  readonly batches: number
  readonly batchesDone: number
  readonly candidates: number
  readonly published: number
  readonly drafts: number
  readonly conflicts: number
  readonly unresolved: number
  readonly error: string
  readonly startedAt: string
  readonly finishedAt: string
  readonly reportPath: string
  /** 发布清单：[{ id, sha256, fingerprint }]；重跑与人工改动保护依赖它。 */
  readonly publishedJson: string
}

export interface ProposalKey {
  readonly runId: string
  readonly entryId: string
  readonly digest: string
}

export interface LibraryProposal extends ProposalKey {
  readonly kind: 'proposed' | 'stale'
  readonly baseVersion: number
  readonly baseSha256: string
  readonly draftBody: string
  readonly sourceJson: string
  readonly reason: string
  readonly confirmedAt: string
}

function proposalRow(row: Row): LibraryProposal {
  const kind = text(row, 'kind')
  if (kind !== 'proposed' && kind !== 'stale') throw new RuleViolationError('无效提案类型')
  return {
    runId: text(row, 'run_id'),
    entryId: text(row, 'entry_id'),
    kind,
    baseVersion: num(row, 'base_version'),
    baseSha256: text(row, 'base_sha256'),
    draftBody: text(row, 'draft_body'),
    sourceJson: text(row, 'source_json'),
    reason: text(row, 'reason'),
    digest: text(row, 'digest'),
    confirmedAt: text(row, 'confirmed_at'),
  }
}

const currentProposal = `NOT EXISTS (
  SELECT 1 FROM library_rebuild_proposals newer
  JOIN library_rebuilds finished ON finished.run_id=newer.run_id AND finished.project=newer.project
  WHERE newer.project=p.project AND newer.entry_id=p.entry_id AND newer.rowid>p.rowid AND finished.status='done'
)`

export class LibraryRebuildStore {
  constructor(readonly db: Database) {}

  save(run: LibraryRebuildRun): void {
    this.db
      .prepare(
        `INSERT INTO library_rebuilds
          (run_id, project, status, stage, requested_by, source, pid, batch_log_json, materials,
           batches, batches_done, candidates, published, drafts, conflicts, unresolved, error,
           started_at, finished_at, report_path, published_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(run_id) DO UPDATE SET
           status = excluded.status,
           stage = excluded.stage,
           requested_by = excluded.requested_by,
           source = excluded.source,
           pid = excluded.pid,
           batch_log_json = excluded.batch_log_json,
           materials = excluded.materials,
           batches = excluded.batches,
           batches_done = excluded.batches_done,
           candidates = excluded.candidates,
           published = excluded.published,
           drafts = excluded.drafts,
           conflicts = excluded.conflicts,
           unresolved = excluded.unresolved,
           error = excluded.error,
           finished_at = excluded.finished_at,
           report_path = excluded.report_path,
           published_json = excluded.published_json`,
      )
      .run(
        run.runId,
        run.project,
        run.status,
        run.stage,
        run.requestedBy,
        run.source,
        run.pid,
        run.batchLogJson,
        run.materials,
        run.batches,
        run.batchesDone,
        run.candidates,
        run.published,
        run.drafts,
        run.conflicts,
        run.unresolved,
        run.error,
        run.startedAt,
        run.finishedAt,
        run.reportPath,
        run.publishedJson,
      )
  }

  update(
    runId: string,
    patch: Partial<Omit<LibraryRebuildRun, 'runId' | 'project' | 'startedAt'>>,
  ): void {
    const current = this.get(runId)
    if (!current) throw new RuleViolationError(`重建运行不存在：${runId}`)
    this.save({ ...current, ...patch })
  }

  get(runId: string): LibraryRebuildRun | null {
    const row = asRecord(
      this.db.prepare('SELECT * FROM library_rebuilds WHERE run_id = ?').get(runId),
    )
    return row ? runRow(row) : null
  }

  latest(project: string): LibraryRebuildRun | null {
    const row = asRecord(
      this.db
        .prepare(
          'SELECT * FROM library_rebuilds WHERE project = ? ORDER BY started_at DESC, run_id DESC LIMIT 1',
        )
        .get(project),
    )
    return row ? runRow(row) : null
  }

  latestDone(project: string): LibraryRebuildRun | null {
    const row = asRecord(
      this.db
        .prepare(
          "SELECT * FROM library_rebuilds WHERE project = ? AND status = 'done' ORDER BY started_at DESC, run_id DESC LIMIT 1",
        )
        .get(project),
    )
    return row ? runRow(row) : null
  }

  saveProposals(project: string, items: readonly LibraryProposal[]): void {
    if (!items.length) return
    this.db.transaction(() => {
      const insert = this.db.prepare(`INSERT INTO library_rebuild_proposals
        (project,run_id,entry_id,kind,base_version,base_sha256,draft_body,source_json,reason,digest)
        VALUES(?,?,?,?,?,?,?,?,?,?)`)
      for (const item of items) {
        insert.run(
          project,
          item.runId,
          item.entryId,
          item.kind,
          item.baseVersion,
          item.baseSha256,
          item.draftBody,
          item.sourceJson,
          item.reason,
          item.digest,
        )
      }
    })
  }

  pendingProposals(project: string): LibraryProposal[] {
    return this.db
      .prepare(
        `SELECT p.* FROM library_rebuild_proposals p
      JOIN library_rebuilds r ON r.run_id=p.run_id AND r.project=p.project
      LEFT JOIN library_entries e ON e.id=p.entry_id
      WHERE p.project=? AND p.confirmed_at='' AND r.status='done' AND ${currentProposal}
      AND (e.id IS NULL OR (e.entry_version=p.base_version AND e.sha256=p.base_sha256))
      ORDER BY r.started_at DESC,p.entry_id`,
      )
      .all(project)
      .map(proposalRow)
  }

  proposal(project: string, key: ProposalKey): LibraryProposal | null {
    const row = this.db
      .prepare(
        `SELECT p.* FROM library_rebuild_proposals p
      JOIN library_rebuilds r ON r.run_id=p.run_id AND r.project=p.project
      WHERE p.project=? AND p.run_id=? AND p.entry_id=? AND p.digest=? AND r.status='done' AND (p.confirmed_at<>'' OR ${currentProposal})`,
      )
      .get(project, key.runId, key.entryId, key.digest)
    return row ? proposalRow(row) : null
  }

  recordConfirmation(project: string, key: ProposalKey, source: string, now: string): void {
    if (!this.proposal(project, key)) throw new RuleViolationError('提案已过期')
    const change = this.db
      .prepare(
        `UPDATE library_rebuild_proposals SET confirmed_at=?,confirmed_by=?
      WHERE project=? AND run_id=? AND entry_id=? AND digest=? AND confirmed_at=''`,
      )
      .run(now, source, project, key.runId, key.entryId, key.digest)
    if (change.changes !== 1) throw new RuleViolationError('提案已处理或已变化')
  }

  claimRecovery(run: LibraryRebuildRun, pid: number): void {
    const updated = this.db
      .prepare(
        `UPDATE library_rebuilds SET status='queued',pid=?,finished_at='',error=''
       WHERE run_id=? AND project=? AND status='failed' AND pid=? AND finished_at=?
       AND batch_log_json=? AND published=0 AND published_json='[]'`,
      )
      .run(pid, run.runId, run.project, run.pid, run.finishedAt, run.batchLogJson)
    if (updated.changes !== 1) throw new RuleViolationError('重建回执或运行归属已变化，待核对')
  }

  markInterrupted(project: string, pid: number, now: string): number {
    const result = this.db
      .prepare(
        "UPDATE library_rebuilds SET status = 'failed', stage = 'done', error = '宿主重启导致运行中断', finished_at = ? WHERE project = ? AND status IN ('queued','running') AND pid <> ?",
      )
      .run(now, project, pid)
    return result.changes
  }

  checkpoint(project: string, runId: string): string {
    const row = this.db
      .prepare('SELECT checkpoint_json FROM library_rebuilds WHERE project=? AND run_id=?')
      .get(project, runId)
    return row ? text(row, 'checkpoint_json') : ''
  }

  saveCheckpoint(project: string, runId: string, state: string): void {
    const result = this.db
      .prepare(
        "UPDATE library_rebuilds SET checkpoint_json=? WHERE project=? AND run_id=? AND status='running' AND pid=?",
      )
      .run(state, project, runId, process.pid)
    if (result.changes !== 1) throw new RuleViolationError('重建已停止，无法更新批次记录')
  }

  recent(project: string, limit = 10): LibraryRebuildRun[] {
    return this.db
      .prepare(
        'SELECT * FROM library_rebuilds WHERE project = ? ORDER BY started_at DESC, run_id DESC LIMIT ?',
      )
      .all(project, limit)
      .map((row: Row) => runRow(row))
  }
}

function statusOf(value: string): LibraryRebuildStatus {
  const found = LIBRARY_REBUILD_STATUSES.find((status) => status === value)
  if (!found) throw new RuleViolationError(`记录损坏：重建状态非法（${value}）`)
  return found
}

function stageOf(value: string): LibraryRebuildStage {
  const found = LIBRARY_REBUILD_STAGES.find((stage) => stage === value)
  if (!found) throw new RuleViolationError(`记录损坏：重建阶段非法（${value}）`)
  return found
}

function runRow(row: Row): LibraryRebuildRun {
  return {
    runId: text(row, 'run_id'),
    project: text(row, 'project'),
    status: statusOf(text(row, 'status')),
    stage: stageOf(text(row, 'stage')),
    requestedBy: text(row, 'requested_by'),
    source: text(row, 'source'),
    pid: num(row, 'pid'),
    batchLogJson: text(row, 'batch_log_json'),
    materials: num(row, 'materials'),
    batches: num(row, 'batches'),
    batchesDone: num(row, 'batches_done'),
    candidates: num(row, 'candidates'),
    published: num(row, 'published'),
    drafts: num(row, 'drafts'),
    conflicts: num(row, 'conflicts'),
    unresolved: num(row, 'unresolved'),
    error: text(row, 'error'),
    startedAt: text(row, 'started_at'),
    finishedAt: text(row, 'finished_at'),
    reportPath: text(row, 'report_path'),
    publishedJson: text(row, 'published_json'),
  }
}
