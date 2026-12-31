import { afterEach, beforeEach, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { replayVerification } from '../../../scripts/ts/verification-replay.ts'

let dir = ''
let dbPath = ''
const candidate = 'c'.repeat(64)
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fl-replay-'))
  const project = join(dir, 'real-self-evidence', 'records', 'projects', 'm1-self')
  mkdirSync(project, { recursive: true })
  dbPath = join(project, 'records.sqlite')
  const db = new DatabaseSync(dbPath)
  db.exec(
    'CREATE TABLE requirement_verification_attempts(req_id,requirement_version,plan_version,candidate_sha256,attempt_number,verdict,report_sha256,report_json)',
  )
  db.close()
  writeFileSync(
    join(dir, 'container.json'),
    JSON.stringify({ target: 'real-self-e2e', exitCode: 1 }),
  )
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function attempt(options: { hash?: string; patch?: Record<string, unknown> } = {}) {
  const report = JSON.stringify({
    reqId: 'req',
    requirementVersion: 1,
    planVersion: 2,
    candidateSha256: candidate,
    attemptNumber: 1,
    verdict: 'block',
    commands: [
      {
        label: 'a',
        argv: ['pnpm', '--filter', 'forgeloop-dsh', 'run', 'test'],
        durationMs: 300137,
        timedOut: true,
        exitCode: null,
        aborted: false,
      },
      {
        label: 'b',
        argv: ['pnpm', '--filter', 'forgeloop-dsh', 'run', 'test'],
        durationMs: 300077,
        timedOut: true,
        exitCode: null,
        aborted: false,
      },
      {
        label: 'secret',
        argv: [
          process.execPath,
          '-e',
          "require('node:fs').writeFileSync(" +
            JSON.stringify(join(dir, 'side-effect')) +
            ",'secret')",
        ],
        durationMs: 12,
        timedOut: false,
        exitCode: 0,
        aborted: false,
      },
    ],
    ...options.patch,
  })
  const db = new DatabaseSync(dbPath)
  db.prepare('INSERT INTO requirement_verification_attempts VALUES (?,?,?,?,?,?,?,?)').run(
    'req',
    1,
    2,
    candidate,
    1,
    'block',
    options.hash ?? createHash('sha256').update(report).digest('hex'),
    report,
  )
  db.close()
}

it('evaluates recorded commands offline without executing or echoing the archived arguments', () => {
  attempt()
  const report = replayVerification(dir)
  expect(report).toMatchObject({
    exitCode: 1,
    attempts: 1,
    commands: 3,
    unscoped: 2,
    timeouts: 2,
    unscopedDurationMs: 600214,
    usage: { status: 'unknown' },
  })
  expect(JSON.stringify(report)).not.toContain('secret')
  expect(existsSync(join(dir, 'side-effect'))).toBe(false)
})
it('keeps a pre-intake process failure distinct from an accepted requirement', () => {
  writeFileSync(
    join(dir, 'real-self-stages.jsonl'),
    JSON.stringify({
      stage: 'submission',
      submission: { kind: 'process', exitCode: 1, idObserved: false },
    }),
  )
  expect(replayVerification(dir)).toMatchObject({
    exitCode: 1,
    attempts: 0,
    commands: 0,
    submissionFailures: 1,
    usage: { status: 'unknown', total: null },
  })
})
it.each([
  { hash: 'wrong' },
  { patch: { candidateSha256: 'a'.repeat(64) } },
  { patch: { attemptNumber: 2 } },
  { patch: { commands: [{ argv: 'unknown' }] } },
])('rejects unbound or malformed evidence %j', (options) => {
  attempt(options)
  expect(() => replayVerification(dir)).toThrow()
})
it('refuses missing and redirected archives', () => {
  rmSync(dbPath)
  expect(() => replayVerification(dir)).toThrow()
  symlinkSync(dir, dbPath, 'junction')
  expect(() => replayVerification(dir)).toThrow()
})

it('leaves an archived WAL database without new shared-memory or journal files', () => {
  attempt()
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA journal_mode=WAL')
  db.close()
  expect(existsSync(dbPath + '-shm')).toBe(false)
  expect(replayVerification(dir).commands).toBe(3)
  expect(existsSync(dbPath + '-shm')).toBe(false)
  expect(existsSync(dbPath + '-wal')).toBe(false)
})

it('rejects nonempty WAL state instead of ignoring unfinished writes', () => {
  attempt()
  writeFileSync(dbPath + '-wal', 'uncheckpointed')
  expect(() => replayVerification(dir)).toThrow(/快照/)
})
