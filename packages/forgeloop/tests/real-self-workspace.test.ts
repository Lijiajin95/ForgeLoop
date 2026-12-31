import { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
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
  createSelfProject,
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

function stagedSource() {
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: source, encoding: 'utf8', stdio: 'pipe' }).trim()
  git('init', '-q')
  git('config', 'user.email', 'fixture@example.invalid')
  git('config', 'user.name', 'Self verification fixture')
  mkdirSync(join(source, '.githooks'))
  const hook = join(source, '.githooks/pre-commit')
  writeFileSync(hook, '#!/bin/sh\necho commit-check-light >&2\nexit 1\n')
  chmodSync(hook, 0o755)
  writeFileSync(join(source, '.gitignore'), 'node_modules/\nreports/\n')
  writeFileSync(
    join(source, '.forgeloop.json'),
    JSON.stringify({ activeRoots: ['scripts/ts/', 'packages/', 'justfile'] }),
  )
  writeFileSync(join(source, 'package.json'), '{}')
  git('add', '-A')
  git('update-index', '--chmod=+x', '.githooks/pre-commit')
  return git
}

it('creates one clean fixture snapshot and enforces the real hook on subsequent delivery commits', () => {
  const git = stagedSource()
  const destination = join(site, 'delivery')
  const records = join(site, 'self-records')
  mkdirSync(join(source, 'reports'))
  writeFileSync(join(source, 'reports', 'model-availability.json'), 'untracked')
  const commit = createSelfProject(source, destination, records, {
    check: 'self-check',
    pack: 'self-pack',
  })
  expect(git('rev-list', '--count', 'HEAD')).toBe('1')
  expect(git('rev-parse', 'HEAD')).toBe(commit)
  expect(git('show', 'HEAD:scripts/m1-check.mjs')).toBe('self-check')
  expect(git('show', 'HEAD:scripts/m1-package.mjs')).toBe('self-pack')
  expect(JSON.parse(git('show', 'HEAD:.forgeloop.json'))).toEqual({ activeRoots: ['packages/'] })
  expect(git('ls-files', 'reports', 'node_modules')).toBe('')
  expect(readFileSync(join(records, 'documents/m1-self-requirement.md'), 'utf8')).toContain(
    'FL-001',
  )
  expect(git('-C', destination, 'status', '--porcelain')).toBe('')
  expect(git('-C', destination, 'rev-parse', 'HEAD')).toBe(commit)
  writeFileSync(join(destination, 'feature.ts'), 'new behavior')
  git('-C', destination, 'add', 'feature.ts')
  expect(() => git('-C', destination, 'commit', '-qm', 'fixture change')).toThrow(
    /commit-check-light/,
  )
  expect(git('-C', destination, 'rev-parse', 'HEAD')).toBe(commit)
})

it('refuses an existing history or a modified staged source without rewriting its configuration', () => {
  const git = stagedSource()
  const prepare = () =>
    createSelfProject(source, join(site, 'delivery'), join(site, 'records-out'), {
      check: 'check',
      pack: 'pack',
    })
  const config = readFileSync(join(source, '.forgeloop.json'), 'utf8')
  writeFileSync(join(source, 'package.json'), 'changed')
  expect(prepare).toThrow(/快照/)
  git('restore', 'package.json')
  git('commit', '-qm', 'existing')
  expect(prepare).toThrow(/快照/)
  expect(readFileSync(join(source, '.forgeloop.json'), 'utf8')).toBe(config)
  expect(git('rev-list', '--count', 'HEAD')).toBe('1')
})

it('rejects an unavailable commit hook before starting the self project', () => {
  const git = stagedSource()
  git('rm', '-q', '.githooks/pre-commit', '-f')
  expect(() =>
    createSelfProject(source, join(site, 'delivery'), join(site, 'docs'), {
      check: 'check',
      pack: 'pack',
    }),
  ).toThrow(/pre-commit/)
  expect(git('rev-list', '--all', '--count')).toBe('0')
})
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
