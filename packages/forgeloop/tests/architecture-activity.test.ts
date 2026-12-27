import { DatabaseSync } from 'node:sqlite'
import { beforeEach, afterEach, expect, it } from 'vitest'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { architectureActivity, activityRevision } from '../src/records/architecture-activity.js'
import { architectureP1View } from '../src/runtime/architecture-p1-view.js'
import { ReliabilityDashboard } from '../src/runtime/reliability.js'
import { governanceCost } from '../src/domain/architecture-governance-cost.js'
import { projectDeliveryCosts } from '../src/records/architecture-delivery.js'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'

const at = '2026-12-23T12:00:00.000Z'
const earlier = '2026-11-01T00:00:00.000Z'
const later = '2026-12-26T00:00:00.000Z'
const range = { from: at, to: later }
let dir: string
let db: Database
let repo: Repository
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fl-activity-'))
  db = Database.open(join(dir, 'records.sqlite'))
  repo = new Repository(db)
  db.handle
    .prepare(
      "INSERT INTO requirements(req_id,project,created_at) VALUES('r','p',?),('old','p',?),('other','q',?)",
    )
    .run(at, earlier, at)
})
afterEach(() => {
  repo.close()
  rmSync(dir, { recursive: true, force: true })
})
const revision = () => activityRevision(db.handle, 'p')
const read = () => architectureActivity(db.handle, 'p', range)
it('projects changes atomically by business time, even for older requirements; ignores other projects', async () => {
  const dashboard = new ReliabilityDashboard({
    repository: repo,
    project: 'p',
    projectPath: dir,
    now: () => new Date(later),
    currentHead: () => Promise.resolve(null),
  })
  const initial = await dashboard.report('all')
  const v = revision()
  const stmt = db.handle.prepare(
    "INSERT INTO requirement_task_runs(req_id,plan_version,task_id,state,updated_at) VALUES(?,1,'t','developing',?)",
  )
  stmt.run('other', at)
  expect(revision()).toBe(v)
  expect(() =>
    db.transaction(() => {
      stmt.run('r', at)
      throw new Error('rollback')
    }),
  ).toThrow('rollback')
  expect(revision()).toBe(v)
  expect(read()['tasks']).toBe(0)
  stmt.run('old', earlier)
  expect(read()['tasks']).toBe(0)
  db.handle
    .prepare("update requirement_task_runs set state='done',updated_at=? where req_id='old'")
    .run(at)
  expect(read()).toEqual({
    tasks: 1,
    candidates: 0,
    verifications: 0,
    reviews: 0,
    builds: 0,
    commits: 0,
    deployments: 0,
  })
  expect(revision()).not.toBe(v)
  expect((await dashboard.report('all')).revision).not.toBe(initial.revision)
  expect(projectDeliveryCosts(db.handle, 'p', range).items.map((i) => i.id)).toEqual(['r'])
  const last = revision()
  db.handle.exec("delete from requirement_task_runs where req_id='old'")
  expect(read()['tasks']).toBe(0)
  expect(revision()).not.toBe(last)
})

it('counts completed deployment attempts, accepted commands and revisions without replay inflation', () => {
  const insert = db.handle.prepare(
    "INSERT INTO requirement_code_candidates(req_id,plan_version,candidate_version,candidate_sha256,requirement_version,diff_path,diff_sha256,created_at) VALUES('r',1,?,?,1,'','d',?)",
  )
  insert.run(1, 'a', at)
  insert.run(2, 'b', at)
  const verify = db.handle.prepare(
    "INSERT INTO requirement_verification_attempts(attempt_id,req_id,plan_version,candidate_sha256,attempt_number,requirement_version,verdict,report_json,report_path,report_sha256,evidence_dir,verified_at) VALUES(?,'r',1,'a',?,1,'block',?,'',?,'',?)",
  )
  for (const n of [1, 2]) {
    const raw = JSON.stringify({
      reqId: 'r',
      candidateSha256: 'a',
      planVersion: 1,
      requirementVersion: 1,
      verdict: 'block',
      commands: [{ durationMs: n * 7 }, { durationMs: 1000, reusedFrom: 'earlier' }],
    })
    verify.run('v' + n, n, raw, createHash('sha256').update(raw).digest('hex'), at)
  }
  const costs = governanceCost(projectDeliveryCosts(db.handle, 'p', range).items)
  expect(costs).toMatchObject({
    requirements: 1,
    delivered: 0,
    attempts: 2,
    blocked: 2,
    executed: 2,
    reused: 2,
    commandMs: 21,
    repeatMs: 14,
  })
  db.handle
    .prepare(
      "INSERT INTO deployment_intents(intent_id,project,target_id,requirement_id,artifact_sha256,artifact_path,state,created_at,updated_at) VALUES('i','p','t','r','x','path','working',?,?)",
    )
    .run(at, at)
  const v = revision()
  const apply = db.handle.prepare(
    "INSERT INTO deployment_attempts(intent_id,op,state,started_at,finished_at) VALUES('i',?,?,?,?)",
  )
  apply.run('apply', 'running', at, '')
  apply.run('verify', 'ok', at, later)
  apply.run('apply', 'failed', at, later)
  expect(read()).toMatchObject({ candidates: 2, verifications: 2, deployments: 1 })
  expect(revision()).not.toBe(v)
  const snapshot = read()
  expect(read()).toEqual(snapshot)
  expect(architectureActivity(db.handle, 'q', { from: null, to: later })['deployments']).toBe(0)
})
it('does not mistake an observed start or a method change for a regression', () => {
  const store = repo.architectureP1
  for (const [commit, parent, version] of [
    ['a', null, 1],
    ['b', 'a', 1],
    ['c', 'b', 2],
  ] as const) {
    store.replaceSnapshot({
      project: 'p',
      commit,
      generatedAt: at,
      algorithmVersion: 'v1',
      payload: {
        commit,
        parent,
        committedAt: at,
        algorithmVersion: 'v1',
        riskAlgorithm: { version },
        riskSummary: {
          summary: { active: 0 },
          assessments: [{ kind: 'god-module', evaluated: true }],
        },
      },
    })
  }
  const alerts = (sha: string) => architectureP1View(repo, 'p', sha)?.riskAlerts
  expect(alerts('a')).toMatchObject({ comparable: false, items: [] })
  expect(alerts('b')).toMatchObject({ comparable: true, items: [] })
  expect(alerts('c')).toMatchObject({ comparable: false, items: [] })
})

it('reads a pre-upgrade archive without inventing an activity revision or migrating its schema', () => {
  const path = join(dir, 'legacy.sqlite')
  const legacy = new DatabaseSync(path)
  legacy.exec(
    "CREATE TABLE requirements(req_id TEXT PRIMARY KEY,project TEXT NOT NULL);INSERT INTO requirements VALUES('legacy','p')",
  )
  legacy.close()
  const archive = Database.open(path, { readOnly: true })
  try {
    expect(activityRevision(archive.handle, 'p')).toBe('')
    expect(archive.handle.prepare('SELECT req_id FROM requirements').get()?.['req_id']).toBe(
      'legacy',
    )
    expect(
      archive.handle
        .prepare("SELECT name FROM sqlite_master WHERE name='architecture_activity_revision'")
        .get(),
    ).toBeUndefined()
  } finally {
    archive.close()
  }
})
