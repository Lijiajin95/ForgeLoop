import { MalformedError, errorMessage } from '../domain/errors.js'
import { asRecord } from '../domain/json.js'
import type { Database } from './db.js'
import { issueStageOf, issueStatusOf } from './rows.js'
import {
  ISSUE_FIXED,
  ISSUE_OPEN,
  ISSUE_RESOLVED,
  ISSUE_STAGE_VERIFICATION,
  type IssueCommandEvidence,
  type IssueEnvironment,
  type IssueStatus,
  type RequirementIssue,
  type RequirementIssueEvidence,
} from '../domain/issue.js'

type Row = Record<string, unknown>

function text(row: Row, key: string): string {
  const value = row[key]
  return typeof value === 'string' ? value : ''
}

function num(row: Row, key: string): number {
  const value = row[key]
  return typeof value === 'number' ? value : Number(value)
}

function stringList(value: unknown): string[] {
  const items: unknown[] = Array.isArray(value) ? value : []
  return items.filter((item): item is string => typeof item === 'string')
}

function countOf(value: unknown): number {
  return typeof value === 'number' ? value : 0
}

function commandsOf(value: unknown): readonly IssueCommandEvidence[] {
  const items: unknown[] = Array.isArray(value) ? value : []
  const commands: IssueCommandEvidence[] = []
  for (const item of items) {
    const record = asRecord(item)
    if (record === undefined) continue
    commands.push({
      label: text(record, 'label'),
      argv: stringList(record['argv']),
      exitCode: typeof record['exitCode'] === 'number' ? record['exitCode'] : null,
      timedOut: record['timedOut'] === true,
      aborted: record['aborted'] === true,
      logPath: text(record, 'logPath'),
      logSha256: text(record, 'logSha256'),
      durationMs: countOf(record['durationMs']),
    })
  }
  return commands
}

function environmentOf(value: unknown): IssueEnvironment {
  const record = asRecord(value) ?? {}
  return {
    project: text(record, 'project'),
    projectPath: text(record, 'projectPath'),
    platform: text(record, 'platform'),
    nodeVersion: text(record, 'nodeVersion'),
    pid: countOf(record['pid']),
    hostname: text(record, 'hostname'),
    pluginVersion: text(record, 'pluginVersion'),
    requirementStatus: text(record, 'requirementStatus'),
    requirementVersion: countOf(record['requirementVersion']),
    planVersion: countOf(record['planVersion']),
    candidateSha256: text(record, 'candidateSha256'),
    candidateVersion: countOf(record['candidateVersion']),
    candidateDiffPath: text(record, 'candidateDiffPath'),
    verificationReportPath: text(record, 'verificationReportPath'),
    verificationReportSha256: text(record, 'verificationReportSha256'),
    verificationEvidenceDir: text(record, 'verificationEvidenceDir'),
    devWorkspace: text(record, 'devWorkspace'),
  }
}

function stateOf(value: unknown): RequirementIssueEvidence['state'] {
  const record = asRecord(value) ?? {}
  return {
    attempt: countOf(record['attempt']),
    stage: ISSUE_STAGE_VERIFICATION,
    verificationVerdict: text(record, 'verificationVerdict'),
  }
}

function evidenceOf(value: unknown): RequirementIssueEvidence {
  const record = asRecord(value) ?? {}
  return {
    blocking: stringList(record['blocking']),
    summary: text(record, 'summary'),
    commands: commandsOf(record['commands']),
    logs: stringList(record['logs']),
    environment: environmentOf(record['environment']),
    state: stateOf(record['state']),
  }
}

function evidenceFromRow(row: Row): RequirementIssueEvidence {
  let parsed: unknown
  try {
    parsed = JSON.parse(text(row, 'evidence_json'))
  } catch (error) {
    throw new MalformedError(
      `问题单 ${text(row, 'issue_id')} 的证据不是可解析 JSON：${errorMessage(error)}`,
    )
  }
  return evidenceOf(parsed)
}

function issueFromRow(row: Row): RequirementIssue {
  return {
    issueId: text(row, 'issue_id'),
    requirementId: text(row, 'req_id'),
    project: text(row, 'project'),
    attempt: num(row, 'attempt'),
    stage: issueStageOf(row),
    status: issueStatusOf(row),
    summary: text(row, 'summary'),
    evidence: evidenceFromRow(row),
    verificationSha256: text(row, 'verification_sha256'),
    candidateSha256: text(row, 'candidate_sha256'),
    createdAt: text(row, 'created_at'),
    updatedAt: text(row, 'updated_at'),
    resolvedAt: text(row, 'resolved_at'),
  }
}

export class IssueStore {
  private readonly db: Database

  constructor(db: Database) {
    this.db = db
  }

  record(issue: RequirementIssue): void {
    this.db
      .prepare(
        `INSERT INTO requirement_issues
          (issue_id, req_id, project, attempt, stage, status, summary, evidence_json,
           verification_sha256, candidate_sha256, created_at, updated_at, resolved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(issue_id) DO NOTHING`,
      )
      .run(
        issue.issueId,
        issue.requirementId,
        issue.project,
        issue.attempt,
        issue.stage,
        issue.status,
        issue.summary,
        JSON.stringify(issue.evidence),
        issue.verificationSha256,
        issue.candidateSha256,
        issue.createdAt,
        issue.updatedAt,
        issue.resolvedAt,
      )
  }

  get(issueId: string): RequirementIssue | null {
    const row = this.db.prepare('SELECT * FROM requirement_issues WHERE issue_id = ?').get(issueId)
    return row ? issueFromRow(row) : null
  }

  issuesFor(reqId: string): RequirementIssue[] {
    const rows = this.db
      .prepare('SELECT * FROM requirement_issues WHERE req_id = ? ORDER BY attempt, created_at')
      .all(reqId)
    return rows.map(issueFromRow)
  }

  latestOpen(reqId: string): RequirementIssue | null {
    const row = this.db
      .prepare(
        `SELECT * FROM requirement_issues
         WHERE req_id = ? AND status IN (?, ?)
         ORDER BY attempt DESC LIMIT 1`,
      )
      .get(reqId, ISSUE_OPEN, ISSUE_FIXED)
    return row ? issueFromRow(row) : null
  }

  updateStatus(issueId: string, status: IssueStatus, now: string, summary?: string): boolean {
    const result =
      summary === undefined
        ? this.db.handle
            .prepare('UPDATE requirement_issues SET status = ?, updated_at = ? WHERE issue_id = ?')
            .run(status, now, issueId)
        : this.db.handle
            .prepare(
              'UPDATE requirement_issues SET status = ?, updated_at = ?, summary = ? WHERE issue_id = ?',
            )
            .run(status, now, summary, issueId)
    return result.changes > 0
  }

  resolveOpen(reqId: string, now: string): number {
    const result = this.db
      .prepare(
        `UPDATE requirement_issues
         SET status = ?, resolved_at = ?, updated_at = ?
         WHERE req_id = ? AND status IN (?, ?)`,
      )
      .run(ISSUE_RESOLVED, now, now, reqId, ISSUE_OPEN, ISSUE_FIXED)
    return result.changes
  }
}
