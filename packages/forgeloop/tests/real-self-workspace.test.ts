import { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'
import {
  lstatSync,
  realpathSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  currentVerification,
  linkDependencies,
  prepareSelfWorkspace,
  workspaceRefusal,
} from '../../../scripts/ts/real-self-workspace.ts'

let site: string
let project: string
let source: string
let evidence: string
const reqId = 'req-20261216034352-e98a3e'
const attemptId = 'ver-attempt-2'
const denial = '当前会话没有绑定 DSH 工作区；ForgeLoop 不跨工作区读写'
beforeEach(() => {
  site = realpathSync(mkdtempSync(join(tmpdir(), 'fl-workspace-')))
  project = join(site, 'project')
  source = join(site, 'image')
  evidence = join(
    site,
    'records',
    'projects',
    'm1-self',
    'verifications',
    reqId,
    'v1',
    'a'.repeat(16),
    'attempt-2',
  )
  mkdirSync(evidence, { recursive: true })
  mkdirSync(project)
  execFileSync('git', ['init', '-q', project])
  for (const [dir, name] of [
    ['node_modules', 'typescript'],
    ['packages/forgeloop/node_modules', 'pino'],
  ] as const) {
    const folder = join(source, dir, name)
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'index.js'), '')
  }
})
afterEach(() => rmSync(site, { recursive: true, force: true }))
it('gives pnpm real task state directories without staging host dependency links', () => {
  writeFileSync(join(project, '.gitignore'), 'node_modules/\n')
  linkDependencies(source, project)
  const root = join(project, 'node_modules')
  const local = join(project, 'packages', 'forgeloop', 'node_modules')
  expect(lstatSync(root).isDirectory()).toBe(true)
  expect(lstatSync(local).isDirectory()).toBe(true)
  expect(realpathSync(join(root, 'typescript'))).toBe(join(source, 'node_modules', 'typescript'))
  expect(realpathSync(join(local, 'pino'))).toBe(
    join(source, 'packages/forgeloop/node_modules/pino'),
  )
  execFileSync('git', ['add', '-A'], { cwd: project })
  expect(execFileSync('git', ['ls-files'], { cwd: project, encoding: 'utf8' }).trim()).toBe(
    '.gitignore',
  )
})

it('refuses missing dependencies before preparing the project', () => {
  expect(() => linkDependencies(join(site, 'absent'), project)).toThrow(/依赖不存在/)
})

it('launches from the registered project and resolves both dependency levels in detached trees', () => {
  const launch = prepareSelfWorkspace(source, project)
  expect(
    execFileSync(process.execPath, ['-p', 'process.cwd()'], {
      cwd: launch.cwd,
      encoding: 'utf8',
    }).trim(),
  ).toBe(project)
  for (const work of [project, join(evidence, 'workspace')]) {
    const entry = join(work, 'packages/forgeloop/src/runtime/log.ts')
    const resolve = createRequire(entry).resolve
    expect(resolve('pino')).toBe(join(source, 'packages/forgeloop/node_modules/pino/index.js'))
    expect(resolve('typescript')).toBe(join(source, 'node_modules/typescript/index.js'))
  }
  expect(execFileSync('git', ['-C', project, 'status', '--porcelain'], { encoding: 'utf8' })).toBe(
    '',
  )
})
it('fails before starting DSH when plugin dependencies are unavailable', () => {
  rmSync(join(source, 'packages'), { recursive: true })
  expect(() => prepareSelfWorkspace(source, project)).toThrow(/node_modules/u)
})
it('never replaces an existing dependency directory', () => {
  mkdirSync(join(site, 'node_modules'))
  const file = join(site, 'node_modules', 'keep')
  writeFileSync(file, 'keep')
  expect(() => prepareSelfWorkspace(source, project)).toThrow()
  expect(readFileSync(file, 'utf8')).toBe('keep')
})

function call(id: string, attempt = attemptId) {
  return {
    type: 'tool/call',
    data: {
      name: 'forgeloop_run_verification_check',
      callId: id,
      arguments: JSON.stringify({ req_id: reqId, attempt_id: attempt, label: 'test' }),
    },
  }
}
function result(id: string, text = denial) {
  return {
    type: 'tool/result',
    data: { message: { toolCallId: id, content: [{ type: 'text', text }] } },
  }
}
function trace(events: unknown[]) {
  writeFileSync(
    join(evidence, 'verification-execution-retry.jsonl'),
    events.map((e) => JSON.stringify(e)).join('\n'),
  )
}
function record() {
  return {
    req_id: reqId,
    plan_version: 1,
    candidate_version: 1,
    attempt_id: attemptId,
    attempt_number: 2,
    candidate_sha256: 'a'.repeat(64),
    verdict: 'block',
    evidence_dir: evidence,
    report_json: JSON.stringify({
      kind: 'verification',
      reqId,
      planVersion: 1,
      candidateVersion: 1,
      candidateSha256: 'a'.repeat(64),
      attemptNumber: 2,
      attemptId,
      commands: [],
      failureKind: 'test_error',
      verdict: 'block',
    }),
  }
}
function blocked(row = record()) {
  return workspaceRefusal(
    join(site, 'records', 'projects', 'm1-self', 'records.sqlite'),
    reqId,
    row,
  )
}
it('stops on a confirmed workspace rejection for this attempt with no executed checks', () => {
  trace([
    call('prior', 'old'),
    result('prior'),
    call('current'),
    result('current', denial + '\n\n```json\n{"ok":false}\n```'),
  ])
  expect(blocked()).toBe(true)
  expect(blocked({ ...record(), verdict: 'pass' })).toBe(false)
  const row = record()
  expect(
    blocked({ ...row, report_json: row.report_json.replace('"commands":[]', '"commands":[{}]') }),
  ).toBe(false)
  expect(blocked({ ...row, candidate_sha256: 'b'.repeat(64) })).toBe(false)
})
it('ignores stale, unrelated, incomplete and malformed records', () => {
  expect(blocked()).toBe(false)
  for (const events of [
    [call('prior', 'old'), result('prior')],
    [call('a'), result('b')],
    [call('a'), result('a', 'timeout')],
    [call('a'), result('a'), call('b'), result('b', 'other')],
    [{ type: 'assistant/message', text: denial }],
  ]) {
    trace(events)
    expect(blocked()).toBe(false)
  }
  trace([call('a'), result('a')])
  expect(blocked({ ...record(), report_json: '{' })).toBe(false)
})

it('does not stop a later candidate with the same digest or a different attempt', () => {
  trace([call('a'), result('a')])
  expect(blocked({ ...record(), candidate_version: 2 })).toBe(false)
  expect(blocked({ ...record(), attempt_id: 'new' })).toBe(false)
  expect(blocked({ ...record(), attempt_number: 3 })).toBe(false)
})

it('does not reuse stale SQLite verification evidence when the same candidate is retried', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec(`CREATE TABLE requirement_code_candidates(req_id,plan_version,candidate_version,candidate_sha256,requirement_version);
 CREATE TABLE requirement_verification_attempts(req_id,plan_version,candidate_sha256,requirement_version,attempt_number,report_json);`)
    const candidate = db.prepare('INSERT INTO requirement_code_candidates VALUES (?,1,?,?,1)')
    const verification = db.prepare(
      'INSERT INTO requirement_verification_attempts VALUES (?,1,?,1,?,?)',
    )
    const sha = 'a'.repeat(64)
    candidate.run(reqId, 1, sha)
    verification.run(reqId, sha, 1, JSON.stringify({ candidateVersion: 1 }))
    expect(currentVerification(db, reqId)?.['attempt_number']).toBe(1)
    candidate.run(reqId, 2, sha)
    expect(currentVerification(db, reqId)).toBeUndefined()
    verification.run(reqId, sha, 2, JSON.stringify({ candidateVersion: 2 }))
    expect(currentVerification(db, reqId)?.['attempt_number']).toBe(2)
    verification.run(reqId, sha, 3, '{broken')
    expect(currentVerification(db, reqId)).toBeUndefined()
    expect(currentVerification(db, 'unrelated')).toBeUndefined()
  } finally {
    db.close()
  }
})
