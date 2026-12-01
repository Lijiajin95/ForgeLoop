import type { Database } from './db.js'
import { num, text } from './rows.js'
import { asRecord } from '../domain/json.js'
import type {
  SubagentPhase,
  SubagentRun,
  SubagentRunStart,
  SubagentRunStatus,
} from '../domain/subagent-run.js'

function phaseOf(value: string): SubagentPhase {
  return value === 'review' ? 'review' : 'analysis'
}

function statusOf(value: string): SubagentRunStatus {
  switch (value) {
    case 'completed':
    case 'aborted':
    case 'timeout':
    case 'error':
    case 'recovered':
    case 'interrupted':
    case 'running':
      return value
    default:
      return 'running'
  }
}

function runFromRow(row: unknown): SubagentRun {
  const value = asRecord(row) ?? {}
  return {
    runId: text(value, 'run_id'),
    reqId: text(value, 'req_id'),
    requirementVersion: num(value, 'requirement_version'),
    phase: phaseOf(text(value, 'phase')),
    attempt: num(value, 'attempt'),
    parentSessionId: text(value, 'parent_session_id'),
    provider: text(value, 'provider'),
    model: text(value, 'model'),
    startedAt: text(value, 'started_at'),
    endedAt: text(value, 'ended_at'),
    status: statusOf(text(value, 'status')),
    detail: text(value, 'detail'),
  }
}

export class SubagentRunStore {
  constructor(readonly db: Database) {}

  start(run: SubagentRunStart): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO requirement_subagent_runs
          (run_id, req_id, requirement_version, phase, attempt, parent_session_id, provider, model,
           started_at, ended_at, status, detail)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', 'running', '')`,
      )
      .run(
        run.runId,
        run.reqId,
        run.requirementVersion,
        run.phase,
        run.attempt,
        run.parentSessionId,
        run.provider,
        run.model,
        run.startedAt,
      )
  }

  finish(runId: string, status: SubagentRunStatus, detail: string, endedAt: string): void {
    this.db
      .prepare(
        'UPDATE requirement_subagent_runs SET status = ?, detail = ?, ended_at = ? WHERE run_id = ?',
      )
      .run(status, detail, endedAt, runId)
  }

  running(reqId: string, requirementVersion: number, phase: SubagentPhase): SubagentRun[] {
    return this.db
      .prepare(
        `SELECT * FROM requirement_subagent_runs
         WHERE req_id = ? AND requirement_version = ? AND phase = ? AND status = 'running'
         ORDER BY started_at`,
      )
      .all(reqId, requirementVersion, phase)
      .map(runFromRow)
  }

  list(reqId: string): SubagentRun[] {
    return this.db
      .prepare('SELECT * FROM requirement_subagent_runs WHERE req_id = ? ORDER BY started_at')
      .all(reqId)
      .map(runFromRow)
  }
}
