import { afterEach, expect, it } from 'vitest'
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { replaySessionCosts } from '../../../scripts/ts/architecture-session-costs.ts'
import { SCHEMA } from '../src/records/db.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function trace(start: number, end: number, totalTokens: number) {
  const message = JSON.stringify({
    seq: 1,
    time: start + 1,
    type: 'assistant/message',
    data: {
      turn: 1,
      usage: { totalTokens },
      message: 'private-response',
      stream: [{ chunk: { usage: { totalTokens } } }],
    },
  })
  return [
    JSON.stringify({ seq: 0, time: start, type: 'turn/start', data: { turn: 1 } }),
    message,
    message,
    JSON.stringify({ seq: 2, time: end, type: 'turn/end', data: { turn: 1 } }),
  ].join('\n')
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'session-costs-'))
  roots.push(root)
  const dir = join(root, 'run-88')
  const project = join(dir, 'real-self-evidence', 'records', 'projects', 'p')
  mkdirSync(project, { recursive: true })
  const source = join(project, 'records.sqlite')
  const dest = join(root, 'metrics.sqlite')
  const db = new DatabaseSync(source)
  db.exec('BEGIN')
  db.exec(SCHEMA)
  db.exec(`INSERT INTO requirements(req_id,project,created_at,status) VALUES('r','p','2026-12-22','blocked'),('other','p','2026-12-22','blocked');
 INSERT INTO session_links(child_session_id,parent_session_id,project,role,req_id,requirement_version,model,transcript_path,state,created_at,settled_at)
 VALUES('a','parent','p','product','r',2,'m','/host/projects/p/a.jsonl','completed','2026-12-21','2026-12-22'),
 ('b','parent','p','dev','r',0,'m','/host/projects/p/b.jsonl','completed','2026-12-21','2026-12-22')`)
  db.exec(
    `INSERT INTO requirement_dev_sessions(req_id,requirement_version,session_id,workspace,baseline_commit,snapshot_commit,selected_by,reason,assigned_at) VALUES('r',2,'b','w','base','snapshot','agent','test','2026-12-21')`,
  )
  db.exec('COMMIT')
  db.close()
  const a = join(project, 'a.jsonl')
  const b = join(project, 'b.jsonl')
  writeFileSync(a, trace(10, 30, 17))
  return { root, dir, source, dest, project, a, b, run: () => replaySessionCosts(dest, [dir]) }
}

it('deduplicates by session and event, resolves a missing version from its exact session and unions overlapping turns', () => {
  const { b, run, dest, source } = setup()
  const before = readFileSync(source)
  writeFileSync(b, trace(20, 50, 41))
  const rows = run()
  expect(rows.find((row) => row.reqId === 'r')).toMatchObject({
    runId: 'run-88',
    project: 'p',
    requirementVersion: 2,
    sessionCount: 2,
    assistantMessages: 2,
    registeredSessionTokens: 58,
    registeredTurnMs: 40,
  })
  expect(rows.find((row) => row.reqId === 'other')).toMatchObject({
    sessionCount: 0,
    registeredSessionTokens: null,
    registeredTurnMs: null,
  })
  expect(readFileSync(source).equals(before)).toBe(true)
  const db = new DatabaseSync(dest, { readOnly: true })
  try {
    expect(db.prepare('SELECT count(*) AS n FROM architecture_session_costs').get()?.['n']).toBe(2)
  } finally {
    db.close()
  }
  expect(readFileSync(dest).includes('private-response')).toBe(false)
})

it('retains partial observations without labelling missing, truncated or conflicting evidence as complete', () => {
  const { run, b } = setup()
  const rows = run()
  expect(rows.find((row) => row.reqId === 'r')).toMatchObject({
    sessionCount: 2,
    observedTokens: 17,
    observedTurnMs: 20,
    registeredSessionTokens: null,
    registeredTurnMs: null,
  })
  expect(existsSync(b)).toBe(false)
  for (const damaged of [
    trace(10, 20, 3).split('\n').slice(0, 2).join('\n'),
    trace(10, 20, 3).replace('"totalTokens":3', '"totalTokens":4'),
    trace(10, 20, 3).replaceAll('"totalTokens":3', '"totalTokens":-1'),
    'not JSON',
  ]) {
    const fixture = setup()
    writeFileSync(fixture.b, damaged)
    expect(fixture.run().find((row) => row.reqId === 'r')).toMatchObject({
      registeredSessionTokens: null,
      registeredTurnMs: null,
    })
  }
})

it('fails closed on transcript traversal, symlinks, reused destinations and hard links', () => {
  const { source, root, b, dir, dest, run } = setup()
  const outside = join(root, 'outside.jsonl')
  writeFileSync(outside, trace(80, 90, 3))
  symlinkSync(outside, b)
  expect(run).toThrow()
  expect(existsSync(dest)).toBe(false)
  const db = new DatabaseSync(source)
  db.exec(
    "UPDATE session_links SET transcript_path='/host/projects/p/../outside.jsonl' WHERE child_session_id='b'",
  )
  db.close()
  expect(run).toThrow()
  expect(() => replaySessionCosts(source, [dir])).toThrow()
  const clean = setup()
  linkSync(clean.source, clean.dest)
  expect(clean.run).toThrow()
  expect(() => replaySessionCosts(join(clean.dir, 'output.sqlite'), [clean.dir])).toThrow()
})

it('keeps conflicting versions unresolved and refuses destinations with existing sidecars', () => {
  const { run, source, b, dest } = setup()
  writeFileSync(b, trace(20, 50, 41))
  const db = new DatabaseSync(source)
  db.exec("UPDATE session_links SET requirement_version=1 WHERE child_session_id='b'")
  db.close()
  const rows = run().filter((row) => row.reqId === 'r')
  expect(
    rows.map((row) => [row.requirementVersion, row.unresolvedVersion, row.registeredSessionTokens]),
  ).toEqual([
    [0, true, null],
    [2, true, null],
  ])
  const clean = setup()
  symlinkSync(dest, clean.dest + '-journal')
  expect(clean.run).toThrow()
  expect(existsSync(clean.dest)).toBe(false)
})
