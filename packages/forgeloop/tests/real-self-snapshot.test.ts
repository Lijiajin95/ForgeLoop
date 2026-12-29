import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it } from 'vitest'
import {
  DELIVERED_TASK_STATES,
  planRequirementVersion,
  readSnapshot,
  taskRunCounts,
} from '../../../scripts/ts/real-self-snapshot.ts'

it('counts delivered runs of the latest plan version as completed', () => {
  const runs = [
    { planVersion: 1, state: 'delivered' },
    { planVersion: 2, state: 'delivered' },
    { planVersion: 2, state: 'running' },
    { planVersion: 2, state: 'delivered' },
  ]
  expect(taskRunCounts(runs, 2)).toEqual({ total: 3, completed: 2 })
})

it('does not treat completed or failed runs as a delivered success', () => {
  expect(
    taskRunCounts(
      [
        { planVersion: 1, state: 'delivered' },
        { planVersion: 1, state: 'completed' },
        { planVersion: 1, state: 'failed' },
        { planVersion: 1, state: 'blocked' },
      ],
      1,
    ),
  ).toEqual({ total: 4, completed: 1 })
})

it('reports zero when the requirement has no plan version yet', () => {
  expect(taskRunCounts([{ planVersion: 1, state: 'delivered' }], 0)).toEqual({
    total: 0,
    completed: 0,
  })
  expect(taskRunCounts([], 0)).toEqual({ total: 0, completed: 0 })
})

it('treats delivered as the only success terminal, matching the runtime task states', () => {
  expect([...DELIVERED_TASK_STATES].sort()).toEqual(['delivered'])
})

it('reads the requirement version bound to a task plan and falls back to zero', () => {
  expect(planRequirementVersion('{"requirement_version":3,"tasks":[]}')).toBe(3)
  expect(planRequirementVersion('')).toBe(0)
  expect(planRequirementVersion('not-json')).toBe(0)
  expect(planRequirementVersion('{"tasks":[]}')).toBe(0)
})

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function report(dir: string, name: string, content: string) {
  const path = join(dir, name)
  writeFileSync(path, content, 'utf8')
  return { path, sha256: createHash('sha256').update(content).digest('hex') }
}

function snapshotDb(): { dir: string; path: string; db: DatabaseSync } {
  const dir = mkdtempSync(join(tmpdir(), 'fl-snapshot-'))
  dirs.push(dir)
  const path = join(dir, 'records.sqlite')
  const db = new DatabaseSync(path)
  db.exec(`
    CREATE TABLE requirements (req_id TEXT, status TEXT, blocked_reason TEXT);
    CREATE TABLE requirement_analyses (req_id TEXT);
    CREATE TABLE requirement_admissions (req_id TEXT, decision TEXT, created_at TEXT);
    CREATE TABLE requirement_task_plans (req_id TEXT, plan_version INTEGER, plan TEXT);
    CREATE TABLE requirement_task_runs (req_id TEXT, plan_version INTEGER, state TEXT);
    CREATE TABLE requirement_versions (req_id TEXT, version INTEGER);
    CREATE TABLE requirement_code_candidates (req_id TEXT, plan_version INTEGER, candidate_version INTEGER, candidate_sha256 TEXT, requirement_version INTEGER);
    CREATE TABLE requirement_verifications (req_id TEXT, plan_version INTEGER, candidate_sha256 TEXT, requirement_version INTEGER, verdict TEXT, report_path TEXT, report_sha256 TEXT);
    CREATE TABLE requirement_verification_attempts (req_id TEXT, plan_version INTEGER, candidate_sha256 TEXT, requirement_version INTEGER, attempt_number INTEGER, report_json TEXT, report_path TEXT, report_sha256 TEXT, verdict TEXT);
    CREATE TABLE requirement_business_reviews (req_id TEXT, plan_version INTEGER, candidate_sha256 TEXT, requirement_version INTEGER, verification_sha256 TEXT, verdict TEXT, report_path TEXT, report_sha256 TEXT, reviewed_at TEXT);
    CREATE TABLE requirement_commits (req_id TEXT, plan_version INTEGER, candidate_sha256 TEXT, commit_sha TEXT, committed_at TEXT);
    CREATE TABLE requirement_candidate_builds (req_id TEXT, plan_version INTEGER, candidate_sha256 TEXT, verification_sha256 TEXT, artifact_sha256 TEXT, built_at TEXT);
    CREATE TABLE deployment_intents (requirement_id TEXT, artifact_sha256 TEXT, state TEXT, created_at TEXT);
    CREATE TABLE delivery_handoffs (req_id TEXT, candidate_sha256 TEXT, state TEXT, detail TEXT, updated_at TEXT);
  `)
  return { dir, path, db }
}

const REQ = 'req-snapshot'
const CANDIDATE_3 = '3'.repeat(64)
const CANDIDATE_4 = '4'.repeat(64)
const BUILD_3 = 'b'.repeat(64)
const BUILD_4 = 'c'.repeat(64)

function seedVersions(
  db: DatabaseSync,
  dir: string,
  options: {
    readonly reviewVerificationSha?: string
    readonly planRequirementVersion?: number
    readonly candidateRequirementVersion?: number
    readonly attemptReportSha?: string
  },
) {
  const verification3 = report(dir, 'verification-v3.json', '{"v":3}')
  const verification4 = report(dir, 'verification-v4.json', '{"v":4}')
  const review3 = report(dir, 'review-v3.json', '{"r":3}')
  const review4 = report(dir, 'review-v4.json', '{"r":4}')
  db.prepare('INSERT INTO requirements VALUES (?,?,?)').run(REQ, 'verifying', '测试中')
  db.prepare('INSERT INTO requirement_task_plans VALUES (?,?,?)').run(
    REQ,
    1,
    JSON.stringify({ requirement_version: options.planRequirementVersion ?? 1, tasks: [] }),
  )
  db.prepare('INSERT INTO requirement_versions VALUES (?, ?)').run(REQ, 1)
  db.prepare('INSERT INTO requirement_code_candidates VALUES (?,?,?,?,?)').run(
    REQ,
    1,
    3,
    CANDIDATE_3,
    1,
  )
  db.prepare('INSERT INTO requirement_code_candidates VALUES (?,?,?,?,?)').run(
    REQ,
    1,
    4,
    CANDIDATE_4,
    options.candidateRequirementVersion ?? 1,
  )
  db.prepare('INSERT INTO requirement_verifications VALUES (?,?,?,?,?,?,?)').run(
    REQ,
    1,
    CANDIDATE_3,
    1,
    'pass',
    verification3.path,
    verification3.sha256,
  )
  db.prepare('INSERT INTO requirement_verifications VALUES (?,?,?,?,?,?,?)').run(
    REQ,
    1,
    CANDIDATE_4,
    1,
    'pass',
    verification4.path,
    verification4.sha256,
  )
  db.prepare('INSERT INTO requirement_verification_attempts VALUES (?,?,?,?,?,?,?,?,?)').run(
    REQ,
    1,
    CANDIDATE_3,
    1,
    1,
    '{"candidateVersion":3}',
    verification3.path,
    verification3.sha256,
    'pass',
  )
  db.prepare('INSERT INTO requirement_verification_attempts VALUES (?,?,?,?,?,?,?,?,?)').run(
    REQ,
    1,
    CANDIDATE_4,
    1,
    2,
    '{"candidateVersion":4}',
    verification4.path,
    options.attemptReportSha ?? verification4.sha256,
    'pass',
  )
  db.prepare('INSERT INTO requirement_business_reviews VALUES (?,?,?,?,?,?,?,?,?)').run(
    REQ,
    1,
    CANDIDATE_3,
    1,
    verification3.sha256,
    'pass',
    review3.path,
    review3.sha256,
    '2026-12-28T08:56:21.540Z',
  )
  db.prepare('INSERT INTO requirement_business_reviews VALUES (?,?,?,?,?,?,?,?,?)').run(
    REQ,
    1,
    CANDIDATE_4,
    1,
    options.reviewVerificationSha ?? verification4.sha256,
    'pass',
    review4.path,
    review4.sha256,
    '2026-12-28T09:10:00.000Z',
  )
  db.prepare('INSERT INTO requirement_commits VALUES (?,?,?,?,?)').run(
    REQ,
    1,
    CANDIDATE_3,
    '1'.repeat(40),
    '2026-12-28T08:44:00.000Z',
  )
  db.prepare('INSERT INTO requirement_candidate_builds VALUES (?,?,?,?,?,?)').run(
    REQ,
    1,
    CANDIDATE_3,
    verification3.sha256,
    BUILD_3,
    '2026-12-28T08:45:00.000Z',
  )
  db.prepare('INSERT INTO deployment_intents VALUES (?,?,?,?)').run(
    REQ,
    BUILD_3,
    'verified',
    '2026-12-28T08:46:00.000Z',
  )
  db.prepare('INSERT INTO delivery_handoffs VALUES (?,?,?,?,?)').run(
    REQ,
    CANDIDATE_3,
    'build_failed',
    '旧候选失败',
    '2026-12-28T08:47:00.000Z',
  )
  return { verification4, review4 }
}

it('withdraws the old plan progress and delivery evidence immediately on revision', () => {
  const { dir, path, db } = snapshotDb()
  try {
    seedVersions(db, dir, {})
    db.prepare('INSERT INTO requirement_task_runs VALUES (?, 1, ?)').run(REQ, 'delivered')
    db.prepare('DELETE FROM requirement_code_candidates WHERE candidate_sha256 = ?').run(
      CANDIDATE_4,
    )
    const initial = readSnapshot(path, REQ)
    expect(initial.tasksCompleted).toBe(1)
    expect(initial.intent?.['state']).toBe('verified')
    expect(initial.review?.['verdict']).toBe('pass')
    db.prepare('INSERT INTO requirement_versions VALUES (?, 2)').run(REQ)
    const revised = readSnapshot(path, REQ)
    expect(revised.requirementVersionCount).toBe(2)
    expect(revised.planRequirementVersion).toBe(1)
    expect(revised.verification).toBeUndefined()
    expect(revised.review).toBeUndefined()
    expect(revised.commit).toBeUndefined()
    expect(revised.build).toBeUndefined()
    expect(revised.intent).toBeUndefined()
    expect(revised.handoff).toBeUndefined()
    expect(revised.tasksCompleted).toBe(0)
    expect(revised.tasksTotal).toBe(0)
  } finally {
    db.close()
  }
})

it('rejects a plan that cannot be bound to a recorded requirement version', () => {
  const { dir, path, db } = snapshotDb()
  try {
    seedVersions(db, dir, {})
    db.prepare('UPDATE requirement_versions SET version = 3 WHERE req_id = ?').run(REQ)
    expect(readSnapshot(path, REQ).review).toBeUndefined()
    db.prepare('DELETE FROM requirement_versions WHERE req_id = ?').run(REQ)
    expect(readSnapshot(path, REQ).review).toBeUndefined()
  } finally {
    db.close()
  }
})

it('does not present the previous candidate review pass for a newer candidate without a review', () => {
  const { dir, path, db } = snapshotDb()
  try {
    const { verification4 } = seedVersions(db, dir, {})
    db.prepare('DELETE FROM requirement_business_reviews WHERE candidate_sha256 = ?').run(
      CANDIDATE_4,
    )
    const snapshot = readSnapshot(path, REQ)
    expect(snapshot.review).toBeUndefined()
    expect(snapshot.verification?.['candidate_sha256']).toBe(CANDIDATE_4)
    expect(snapshot.verification?.['report_sha256']).toBe(verification4.sha256)
    expect(snapshot.commit).toBeUndefined()
    expect(snapshot.build).toBeUndefined()
    expect(snapshot.intent).toBeUndefined()
    expect(snapshot.handoff).toBeUndefined()
  } finally {
    db.close()
  }
})

it('hides a candidate review that was not bound to the current verification report', () => {
  const { dir, path, db } = snapshotDb()
  try {
    seedVersions(db, dir, { reviewVerificationSha: 'f'.repeat(64) })
    const snapshot = readSnapshot(path, REQ)
    expect(snapshot.review).toBeUndefined()
    expect(snapshot.verification?.['candidate_sha256']).toBe(CANDIDATE_4)
  } finally {
    db.close()
  }
})

it('accepts a review only when candidate, requirement and verification report all match', () => {
  const { dir, path, db } = snapshotDb()
  try {
    seedVersions(db, dir, {})
    db.prepare('INSERT INTO requirement_commits VALUES (?,?,?,?,?)').run(
      REQ,
      1,
      CANDIDATE_4,
      '4'.repeat(40),
      '2026-12-28T09:12:00.000Z',
    )
    db.prepare('INSERT INTO requirement_candidate_builds VALUES (?,?,?,?,?,?)').run(
      REQ,
      1,
      CANDIDATE_4,
      seedVerificationSha(db, CANDIDATE_4),
      BUILD_4,
      '2026-12-28T09:13:00.000Z',
    )
    db.prepare('INSERT INTO deployment_intents VALUES (?,?,?,?)').run(
      REQ,
      BUILD_4,
      'verified',
      '2026-12-28T09:14:00.000Z',
    )
    db.prepare('INSERT INTO delivery_handoffs VALUES (?,?,?,?,?)').run(
      REQ,
      CANDIDATE_4,
      'build_failed',
      '新候选失败',
      '2026-12-28T09:15:00.000Z',
    )
    const snapshot = readSnapshot(path, REQ)
    expect(snapshot.review?.['candidate_sha256']).toBe(CANDIDATE_4)
    expect(snapshot.review?.['verdict']).toBe('pass')
    expect(snapshot.commit?.['commit_sha']).toBe('4'.repeat(40))
    expect(snapshot.build?.['artifact_sha256']).toBe(BUILD_4)
    expect(snapshot.intent?.['artifact_sha256']).toBe(BUILD_4)
    expect(snapshot.handoff?.['candidate_sha256']).toBe(CANDIDATE_4)
  } finally {
    db.close()
  }
})

function seedVerificationSha(db: DatabaseSync, candidateSha256: string): string {
  const row = db
    .prepare('SELECT report_sha256 FROM requirement_verifications WHERE candidate_sha256 = ?')
    .get(candidateSha256)
  return typeof row?.['report_sha256'] === 'string' ? row['report_sha256'] : ''
}

it('does not carry a review or verification across a plan or requirement version change', () => {
  const planChanged = snapshotDb()
  try {
    seedVersions(planChanged.db, planChanged.dir, { planRequirementVersion: 2 })
    const snapshot = readSnapshot(planChanged.path, REQ)
    expect(snapshot.review).toBeUndefined()
    expect(snapshot.verification).toBeUndefined()
    expect(snapshot.commit).toBeUndefined()
    expect(snapshot.build).toBeUndefined()
  } finally {
    planChanged.db.close()
  }

  const candidateChanged = snapshotDb()
  try {
    seedVersions(candidateChanged.db, candidateChanged.dir, { candidateRequirementVersion: 2 })
    const snapshot = readSnapshot(candidateChanged.path, REQ)
    expect(snapshot.review).toBeUndefined()
    expect(snapshot.verification).toBeUndefined()
    expect(snapshot.commit).toBeUndefined()
    expect(snapshot.build).toBeUndefined()
  } finally {
    candidateChanged.db.close()
  }
})

it('does not surface a pass when the verification report digest or file is missing', () => {
  const mismatched = snapshotDb()
  try {
    seedVersions(mismatched.db, mismatched.dir, { attemptReportSha: 'e'.repeat(64) })
    const snapshot = readSnapshot(mismatched.path, REQ)
    expect(snapshot.verification).toBeUndefined()
    expect(snapshot.review).toBeUndefined()
  } finally {
    mismatched.db.close()
  }

  const missingFile = snapshotDb()
  try {
    const { verification4 } = seedVersions(missingFile.db, missingFile.dir, {})
    rmSync(verification4.path)
    const snapshot = readSnapshot(missingFile.path, REQ)
    expect(snapshot.verification).toBeUndefined()
    expect(snapshot.review).toBeUndefined()
  } finally {
    missingFile.db.close()
  }
})
