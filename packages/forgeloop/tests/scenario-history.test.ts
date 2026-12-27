import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { evaluateEvolutionWindow } from '../src/domain/architecture-evolution.js'
import { taskEvidenceChains } from '../src/records/architecture-evidence-chain.js'
import { ArchitectureP1Store } from '../src/records/architecture-p1.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'

const NOW = '2026-12-21T12:00:00.000Z'
const BASELINE = 'b'.repeat(40)
const COMMIT = 'c'.repeat(40)
const SHA = (value: string) => createHash('sha256').update(value).digest('hex')
function incompressible(length: number): string {
  return Array.from({ length }, (_, i) => String.fromCharCode(0x4e00 + ((i * 7919) % 20011))).join(
    '',
  )
}

let root = ''
let db: Database
let repo: Repository
let store: ArchitectureP1Store

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-scenario-history-'))
  db = Database.open(join(root, 'records.sqlite'))
  repo = new Repository(db)
  store = repo.architectureP1
})

afterEach(() => {
  db.close()
  rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

it('attributes a legacy commit whose candidate identity is the task diff without inventing a candidate', () => {
  db.handle
    .prepare('INSERT INTO requirements(req_id,project,created_at,status) VALUES(?,?,?,?)')
    .run('legacy', 'p', '2026-12-21T09:00:00.000Z', 'committed')
  db.handle
    .prepare(
      'INSERT INTO requirement_task_plans(req_id,plan_version,task_plan_id,plan,created_at) VALUES(?,?,?,?,?)',
    )
    .run(
      'legacy',
      1,
      'plan-legacy',
      JSON.stringify({
        plan_version: 1,
        requirement_version: 1,
        tasks: [{ task_id: 't1' }],
      }),
      '2026-12-21T09:01:00.000Z',
    )
  const diff = SHA('legacy-task-diff')
  repo.recordTaskArtifact({
    requirementId: 'legacy',
    planVersion: 1,
    taskId: 't1',
    candidateSha256: diff,
    testEvidenceSha256: SHA('legacy-test'),
    reviewSha256: SHA('legacy-review'),
    acceptance: 'accepted',
    authorizationSource: 'system-admission:adm-1',
    recordedAt: '2026-12-21T09:20:00.000Z',
    baselineCommit: BASELINE,
    diffFiles: ['src/legacy.ts'],
  })
  repo.recordEvidence({
    requirementId: 'legacy',
    planVersion: 1,
    taskId: 't1',
    baselineCommit: BASELINE,
    workspacePath: '',
    candidatePath: '',
    testLogPath: '',
    reviewPath: '',
    devSession: '',
    reviewSession: '',
    recordedAt: '2026-12-21T09:20:00.000Z',
  })
  repo.recordCommit({
    requirementId: 'legacy',
    planVersion: 1,
    candidateSha256: diff,
    commitSha: COMMIT,
    commitMessage: 'legacy delivery',
    checkCommand: ['node', 'scripts/m1-check.mjs'],
    checkLogPath: '',
    checkSha256: '',
    files: ['src/legacy.ts'],
    committedAt: '2026-12-21T10:00:00.000Z',
  })

  expect(taskEvidenceChains(db.handle, { project: 'p', from: null, to: NOW })).toMatchObject([
    {
      id: 'legacy/1/t1',
      requirementStatus: 'committed',
      taskDiffSha256: diff,
      commitSha: COMMIT,
      linkedCandidateSha256: diff,
      evidenceCandidateSha256: diff,
      linkRelation: 'legacy',
      singleTaskDirect: true,
      commitFiles: ['src/legacy.ts'],
      files: ['src/legacy.ts'],
      reasons: [],
    },
  ])
})

it('stores an evolution window verbatim when compression does not shorten its payload', () => {
  const message = incompressible(8192)
  const report = {
    ...evaluateEvolutionWindow({
      commits: [
        {
          sha: BASELINE,
          committedAt: '2026-12-21T09:00:00.000Z',
          files: [
            {
              path: 'packages/forgeloop/src/a.ts',
              status: 'added',
              added: 10,
              removed: 0,
              fileClass: 'production',
            },
          ],
        },
        {
          sha: COMMIT,
          committedAt: '2026-12-21T10:00:00.000Z',
          files: [
            {
              path: 'packages/forgeloop/src/a.ts',
              status: 'modified',
              added: 5,
              removed: 2,
              fileClass: 'production',
            },
          ],
        },
      ],
      cutoff: COMMIT,
      window: { kind: 'commits', count: 2 },
    }),
    missingReasons: [{ code: 'incompressible', message }],
  }
  store.replaceEvolution('p', COMMIT, 'incompressible-window', report)

  const row = db.handle
    .prepare(
      'SELECT payload_json FROM architecture_evolution_windows WHERE project=? AND commit_sha=? AND window_key=?',
    )
    .get('p', COMMIT, 'incompressible-window')
  const stored = row?.['payload_json']
  expect(stored).toContain(message)
  expect(stored).not.toContain('deflateV1')
  expect(store.evolutionWindows('p', COMMIT)).toMatchObject([
    {
      windowKey: 'incompressible-window',
      algorithmVersion: report.algorithmVersion,
      status: report.status,
      payload: { missingReasons: report.missingReasons },
    },
  ])
})
