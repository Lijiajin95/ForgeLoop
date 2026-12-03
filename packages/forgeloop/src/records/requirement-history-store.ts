import type { Database } from './db.js'
import { num, text } from './rows.js'
import { asRecord } from '../domain/json.js'
import type { SpecChanges } from '../domain/spec.js'
import type { ChangeImpactRecord, SpecCheckRecord } from '../domain/requirement-history.js'

function parseStringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

function parseChanges(raw: string): SpecChanges {
  const data = asRecord(JSON.parse(raw)) ?? {}
  return {
    addedPoints: parseStringList(data['addedPoints']),
    changedPoints: parseStringList(data['changedPoints']),
    removedPoints: parseStringList(data['removedPoints']),
    addedAcceptance: parseStringList(data['addedAcceptance']),
    changedAcceptance: parseStringList(data['changedAcceptance']),
    removedAcceptance: parseStringList(data['removedAcceptance']),
    resolvedClarifications: parseStringList(data['resolvedClarifications']),
    remainingClarifications: parseStringList(data['remainingClarifications']),
    newClarifications: parseStringList(data['newClarifications']),
    addedAssumptions: parseStringList(data['addedAssumptions']),
    changedAssumptions: parseStringList(data['changedAssumptions']),
  }
}

export class RequirementHistoryStore {
  constructor(readonly db: Database) {}

  recordChangeImpact(record: ChangeImpactRecord): void {
    this.db
      .prepare(
        `INSERT INTO requirement_change_impacts
          (req_id, to_analysis_version, from_analysis_version, from_requirement_version,
           to_requirement_version, kind, changed_groups_json, changes_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(req_id, to_analysis_version) DO UPDATE SET
           kind = excluded.kind,
           changed_groups_json = excluded.changed_groups_json,
           changes_json = excluded.changes_json,
           created_at = excluded.created_at`,
      )
      .run(
        record.reqId,
        record.toAnalysisVersion,
        record.fromAnalysisVersion,
        record.fromRequirementVersion,
        record.toRequirementVersion,
        record.kind,
        JSON.stringify(record.changedGroups),
        JSON.stringify(record.changes),
        record.createdAt,
      )
  }

  changeImpacts(reqId: string): ChangeImpactRecord[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM requirement_change_impacts WHERE req_id = ? ORDER BY to_analysis_version',
      )
      .all(reqId)
    return rows
      .map(asRecord)
      .filter((row) => row !== undefined)
      .map((row) => ({
        reqId,
        fromAnalysisVersion: num(row, 'from_analysis_version'),
        toAnalysisVersion: num(row, 'to_analysis_version'),
        fromRequirementVersion: num(row, 'from_requirement_version'),
        toRequirementVersion: num(row, 'to_requirement_version'),
        kind: text(row, 'kind') === 'invalid' ? 'invalid' : 'none',
        changedGroups: parseStringList(JSON.parse(text(row, 'changed_groups_json'))),
        changes: parseChanges(text(row, 'changes_json')),
        createdAt: text(row, 'created_at'),
      }))
  }

  recordSpecCheck(record: SpecCheckRecord): void {
    this.db
      .prepare(
        `INSERT INTO requirement_spec_checks (req_id, analysis_version, findings_json, checked_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(req_id, analysis_version) DO UPDATE SET
           findings_json = excluded.findings_json,
           checked_at = excluded.checked_at`,
      )
      .run(record.reqId, record.analysisVersion, JSON.stringify(record.findings), record.checkedAt)
  }

  specCheck(reqId: string, analysisVersion: number): SpecCheckRecord | null {
    const row = asRecord(
      this.db
        .prepare('SELECT * FROM requirement_spec_checks WHERE req_id = ? AND analysis_version = ?')
        .get(reqId, analysisVersion),
    )
    if (!row) return null
    return {
      reqId,
      analysisVersion: num(row, 'analysis_version'),
      findings: parseStringList(JSON.parse(text(row, 'findings_json'))),
      checkedAt: text(row, 'checked_at'),
    }
  }
}
