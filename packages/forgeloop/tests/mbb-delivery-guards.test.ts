import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { projectDeliveryCosts } from '../src/records/architecture-delivery.js'
import { SCHEMA } from '../src/records/db.js'
import { ArchitectureObservationStore } from '../src/records/architecture-observations.js'
import * as commands from '../src/runtime/workspace.js'
import { captureExecutionBaseline } from '../src/runtime/architecture-execution-baseline.js'

const start = '2026-12-20T00:00:00.000Z'
const t2 = '2026-12-20T00:00:02.000Z'
const end = '2026-12-20T00:00:10.000Z'
const policy = JSON.stringify({
  schema_version: 3,
  runtime: { package: 'packages/example' },
  layers: [{ name: 'domain', path: 'packages/example/src', may_import: [] }],
})

function hash(text: string) {
  return createHash('sha256').update(text).digest('hex')
}

describe('execution baseline capture guards', () => {
  let root: string
  let source: string
  let workspace: string
  let db: DatabaseSync

  function git(path: string, ...args: string[]) {
    return execFileSync('git', args, { cwd: path, encoding: 'utf8' }).trim()
  }

  function init(path: string) {
    mkdirSync(join(path, 'contracts'), { recursive: true })
    mkdirSync(join(path, 'packages/example/src'), { recursive: true })
    git(path, 'init', '-q')
    git(path, 'config', 'user.name', 'baseline')
    git(path, 'config', 'user.email', 'baseline@example.test')
  }

  function writePolicy(path: string, text = policy) {
    writeFileSync(join(path, 'contracts/architecture.json'), text)
    writeFileSync(join(path, 'packages/example/package.json'), '{}')
  }

  function commitAll(path: string, message: string) {
    git(path, 'add', '.')
    git(path, 'commit', '-qm', message)
    return git(path, 'rev-parse', 'HEAD')
  }

  function makeInput(baseline: string, snapshot: string) {
    return {
      repo: { architectureObservations: new ArchitectureObservationStore(db) },
      config: { project: 'example', projectPath: source },
      reqId: 'r',
      requirementVersion: 1,
      planVersion: 1,
      workspace,
      baselineCommit: baseline,
      snapshotCommit: snapshot,
      now: () => t2,
      signal: new AbortController().signal,
    }
  }

  function prepare() {
    init(source)
    writePolicy(source)
    writeFileSync(join(source, 'packages/example/src/a.ts'), 'export const a = 1\n')
    const baseline = commitAll(source, 'baseline')
    init(workspace)
    writePolicy(workspace)
    writeFileSync(join(workspace, 'packages/example/src/a.ts'), 'export const a = 1\n')
    writeFileSync(join(workspace, 'packages/example/src/b.ts'), "export { a } from './a.js'\n")
    const snapshot = commitAll(workspace, 'snapshot')
    return makeInput(baseline, snapshot)
  }

  function read(to = end) {
    return projectDeliveryCosts(db, 'example', { from: null, to }).items[0]?.baselines ?? []
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'fl-mbb-baseline-'))
    source = join(root, 'source')
    workspace = join(root, 'workspace')
    db = new DatabaseSync(':memory:')
    db.exec(SCHEMA)
    db.prepare("INSERT INTO requirements(req_id,project,created_at) VALUES('r','example',?)").run(
      start,
    )
  })

  afterEach(() => {
    vi.restoreAllMocks()
    db.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('records unavailable identities, missing baseline trees and unreadable policy blobs distinctly', async () => {
    const input = prepare()
    await captureExecutionBaseline({
      ...input,
      planVersion: 1,
      snapshotCommit: 'A'.repeat(40),
    })
    await captureExecutionBaseline({
      ...input,
      planVersion: 2,
      baselineCommit: 'a'.repeat(39),
    })
    await captureExecutionBaseline({
      ...input,
      planVersion: 3,
      baselineCommit: 'e'.repeat(40),
    })
    rmSync(join(workspace, 'contracts/architecture.json'))
    mkdirSync(join(workspace, 'contracts/architecture.json'))
    writeFileSync(join(workspace, 'contracts/architecture.json/file'), '{}')
    const unreadable = commitAll(workspace, 'unreadable policy')
    await captureExecutionBaseline({ ...input, planVersion: 4, snapshotCommit: unreadable })
    expect(read().map((row) => [row.planVersion, row.reason])).toEqual([
      [1, 'invalid-baseline-identity'],
      [2, 'invalid-baseline-identity'],
      [3, 'missing-git-tree'],
      [4, 'unreadable-policy'],
    ])
    for (const row of read())
      expect(row).toMatchObject({
        status: 'unavailable',
        policySha256: null,
        modules: null,
        propagationCost: null,
      })
    expect(read()[3]?.baselineTree).toMatch(/^[a-f0-9]{40}$/)
    expect(read()[3]?.snapshotTree).toMatch(/^[a-f0-9]{40}$/)
  })

  it('records evaluator-unavailable with verified trees and policy identity', async () => {
    const input = prepare()
    writePolicy(workspace, '{}')
    const snapshot = commitAll(workspace, 'broken policy')
    await captureExecutionBaseline({ ...input, snapshotCommit: snapshot })
    expect(read()).toMatchObject([
      {
        status: 'unavailable',
        reason: 'evaluator-unavailable',
        policySha256: hash('{}'),
        modules: null,
        propagationCost: null,
      },
    ])
    expect(read()[0]?.baselineTree).toMatch(/^[a-f0-9]{40}$/)
    expect(read()[0]?.snapshotTree).toMatch(/^[a-f0-9]{40}$/)
  })

  it('rejects a governance checker mismatch even when the policy hash matches', async () => {
    const input = prepare()
    await captureExecutionBaseline({
      ...input,
      config: {
        ...input.config,
        architectureGovernance: {
          policySha256: hash(policy),
          checkerSha256: 'f'.repeat(64),
          checkerPath: 'test',
          policyText: policy,
        },
      },
    })
    expect(read()).toMatchObject([
      {
        status: 'unavailable',
        reason: 'governance-mismatch',
        policySha256: hash(policy),
        modules: null,
        propagationCost: null,
      },
    ])
  })

  it('records malformed evaluator output without its private contents, but never publishes after in-flight cancellation', async () => {
    const input = prepare()
    const controller = new AbortController()
    const run = commands.runCommand
    vi.spyOn(commands, 'runCommand').mockImplementation((command, args, cwd, options) => {
      if (command !== process.execPath) return run(command, args, cwd, options)
      return Promise.resolve({ code: 0, stdout: 'private-malformed-output', stderr: '' })
    })
    await captureExecutionBaseline(input)
    expect(read()).toMatchObject([
      {
        planVersion: 1,
        status: 'unavailable',
        reason: 'baseline-collection-failed',
        modules: null,
        propagationCost: null,
      },
    ])
    const stored = db
      .prepare("SELECT payload_json FROM architecture_execution_baselines WHERE req_id='r'")
      .get()
    expect(stored?.['payload_json']).not.toContain('private-malformed-output')
    const pending = captureExecutionBaseline({
      ...input,
      planVersion: 2,
      signal: controller.signal,
    })
    controller.abort()
    await pending
    expect(read().map((row) => row.planVersion)).toEqual([1])
  })
})
