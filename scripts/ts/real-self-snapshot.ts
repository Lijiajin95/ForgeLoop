import { DatabaseSync } from 'node:sqlite'
import { classifyFailure } from '../../packages/forgeloop/src/domain/failure-classification.ts'
import { safeDiagnostic } from './real-self-evidence.ts'
import { isRecord } from './support/runtime.ts'
import { currentCandidateEvidence, currentVerification, type Row } from './real-self-workspace.ts'

export const DELIVERED_TASK_STATES: ReadonlySet<string> = new Set(['delivered'])

export interface TaskRunCountRow {
  readonly planVersion: number
  readonly state: string
}

export interface TaskRunCounts {
  readonly total: number
  readonly completed: number
}

export function taskRunCounts(
  runs: readonly TaskRunCountRow[],
  latestPlanVersion: number,
): TaskRunCounts {
  const current = runs.filter((run) => run.planVersion === latestPlanVersion)
  return {
    total: current.length,
    completed: current.filter((run) => DELIVERED_TASK_STATES.has(run.state)).length,
  }
}

export function planRequirementVersion(planJson: string): number {
  if (planJson === '') return 0
  try {
    const parsed: unknown = JSON.parse(planJson)
    if (typeof parsed !== 'object' || parsed === null) return 0
    if (!('requirement_version' in parsed)) return 0
    const value = parsed.requirement_version
    return typeof value === 'number' ? value : 0
  } catch {
    return 0
  }
}

function asRow(value: unknown): Row | undefined {
  return isRecord(value) ? value : undefined
}

function rowString(row: Row | undefined, key: string): string {
  const value = row?.[key]
  return typeof value === 'string' ? value : ''
}

function rowNumber(row: Row | undefined, key: string): number {
  const value = row?.[key]
  if (typeof value === 'number') return value
  if (typeof value === 'string') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : 0
  }
  return 0
}

function queryOne(
  db: DatabaseSync,
  sql: string,
  params: readonly (string | number)[] = [],
): Row | undefined {
  return asRow(db.prepare(sql).get(...params))
}

function queryAll(db: DatabaseSync, sql: string, params: readonly (string | number)[] = []): Row[] {
  return db
    .prepare(sql)
    .all(...params)
    .map((row) => asRow(row))
    .filter((row): row is Row => row !== undefined)
}

function queryCount(
  db: DatabaseSync,
  sql: string,
  params: readonly (string | number)[] = [],
): number {
  return rowNumber(queryOne(db, sql, params), 'count')
}

export interface Snapshot {
  readonly requirement?: Row | undefined
  readonly reviewExhausted: boolean
  readonly analysisCount: number
  readonly admission?: Row | undefined
  readonly planCount: number
  readonly planVersion: number
  readonly planRequirementVersion: number
  readonly requirementVersionCount: number
  readonly tasksTotal: number
  readonly tasksCompleted: number
  readonly codeCandidateCount: number
  readonly verification?: Row | undefined
  readonly review?: Row | undefined
  readonly commit?: Row | undefined
  readonly build?: Row | undefined
  readonly intent?: Row | undefined
  readonly handoff?: Row | undefined
}

function verifiedAttempt(
  db: DatabaseSync,
  reqId: string,
  evidence: ReturnType<typeof currentCandidateEvidence>,
): Row | undefined {
  if (evidence === undefined || evidence.verificationReportSha256 === '') return undefined
  const attempt = currentVerification(db, reqId)
  if (
    !attempt ||
    rowString(attempt, 'candidate_sha256') !== evidence.candidateSha256 ||
    rowString(attempt, 'report_sha256') !== evidence.verificationReportSha256
  ) {
    return undefined
  }
  return attempt
}

function settledOverflow(
  db: DatabaseSync,
  reqId: string,
  planVersion: number,
  state: {
    status: string
    verification: Row | undefined
    evidence: ReturnType<typeof currentCandidateEvidence>
  },
): boolean {
  const { status, verification, evidence } = state
  if (
    (status !== 'verifying' && status !== 'blocked') ||
    verification?.['verdict'] !== 'pass' ||
    evidence?.review ||
    evidence?.commit
  )
    return false
  const verifiedAt = rowString(verification, 'verified_at')
  const failure = queryOne(
    db,
    `
    SELECT detail FROM service_requests
    WHERE rowid=(SELECT rowid FROM service_requests WHERE req_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1)
      AND state='failed' AND action='advance' AND plan_version IN (0,?)
      AND julianday(resolved_at) >= julianday(?)
      AND NOT EXISTS (SELECT 1 FROM service_requests WHERE req_id=? AND state IN ('pending','claimed'))
      AND NOT EXISTS (SELECT 1 FROM actions WHERE task_id=? AND state='started')
    `,
    [reqId, planVersion, verifiedAt, reqId, reqId],
  )
  const detail = rowString(failure, 'detail')
  return /业务(?:终审|验收)/u.test(detail) && classifyFailure(detail) === 'context_overflow'
}

export function readSnapshot(dbPath: string, reqId: string): Snapshot {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    db.exec('BEGIN')
    const versions = queryOne(
      db,
      'SELECT COUNT(*) AS count, MAX(version) AS latest FROM requirement_versions WHERE req_id = ?',
      [reqId],
    )
    const latestPlan = queryOne(
      db,
      'SELECT plan_version, plan FROM requirement_task_plans WHERE req_id = ? ORDER BY plan_version DESC LIMIT 1',
      [reqId],
    )
    const planVersion = rowNumber(latestPlan, 'plan_version')
    const requirementVersion = planRequirementVersion(rowString(latestPlan, 'plan'))
    const latestVersion = rowNumber(versions, 'latest')
    const current = requirementVersion > 0 && requirementVersion === latestVersion
    const runs = queryAll(
      db,
      'SELECT plan_version, state FROM requirement_task_runs WHERE req_id = ?',
      [reqId],
    ).map((run) => ({
      planVersion: rowNumber(run, 'plan_version'),
      state: rowString(run, 'state'),
    }))
    const counts = current ? taskRunCounts(runs, planVersion) : { total: 0, completed: 0 }
    const evidence = current
      ? currentCandidateEvidence(db, reqId, planVersion, requirementVersion)
      : undefined
    const verification = verifiedAttempt(db, reqId, evidence)
    const requirement = queryOne(db, 'SELECT * FROM requirements WHERE req_id = ?', [reqId])
    const status = rowString(requirement, 'status')
    return {
      requirement,
      reviewExhausted: settledOverflow(db, reqId, planVersion, { status, verification, evidence }),
      analysisCount: queryCount(
        db,
        'SELECT COUNT(*) AS count FROM requirement_analyses WHERE req_id = ?',
        [reqId],
      ),
      admission:
        latestVersion > 0
          ? queryOne(
              db,
              'SELECT * FROM requirement_admissions WHERE req_id = ? AND requirement_version = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
              [reqId, latestVersion],
            )
          : undefined,
      planCount: queryCount(
        db,
        'SELECT COUNT(*) AS count FROM requirement_task_plans WHERE req_id = ?',
        [reqId],
      ),
      planVersion,
      planRequirementVersion: requirementVersion,
      requirementVersionCount: rowNumber(versions, 'count'),
      tasksTotal: counts.total,
      tasksCompleted: counts.completed,
      codeCandidateCount: queryCount(
        db,
        'SELECT COUNT(*) AS count FROM requirement_code_candidates WHERE req_id = ?',
        [reqId],
      ),
      verification,
      review: verification === undefined ? undefined : evidence?.review,
      commit: evidence?.commit,
      build: evidence?.build,
      intent: evidence?.intent,
      handoff: evidence?.handoff,
    }
  } finally {
    db.close()
  }
}

export function describeSnapshot(snapshot: Snapshot): string {
  return JSON.stringify({
    status: rowString(snapshot.requirement, 'status'),
    analyses: snapshot.analysisCount,
    admission: rowString(snapshot.admission, 'decision'),
    plans: snapshot.planCount,
    planVersion: snapshot.planVersion,
    requirementVersion: snapshot.requirementVersionCount,
    tasks: `${snapshot.tasksCompleted}/${snapshot.tasksTotal}`,
    candidates: snapshot.codeCandidateCount,
    verification: rowString(snapshot.verification, 'verdict'),
    review: rowString(snapshot.review, 'verdict'),
    ...(snapshot.reviewExhausted ? { reviewFailure: 'context_overflow' } : {}),
    commit: rowString(snapshot.commit, 'commit_sha').slice(0, 12),
    build: rowString(snapshot.build, 'artifact_sha256').slice(0, 12),
    intent: rowString(snapshot.intent, 'state'),
    handoff: rowString(snapshot.handoff, 'state'),
    blocked:
      rowString(snapshot.requirement, 'status') === 'blocked'
        ? safeDiagnostic(rowString(snapshot.requirement, 'blocked_reason'))
        : '',
  })
}
