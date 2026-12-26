import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as workspaceCommands from '../src/runtime/workspace.js'
import { replayDelivery } from '../../../scripts/ts/architecture-delivery-replay.ts'
import { projectDeliveryCosts } from '../src/records/architecture-delivery.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { captureExecutionBaseline } from '../src/runtime/architecture-execution-baseline.js'
import { exportCandidate } from '../src/runtime/integration.js'
import { prepareSnapshotWorkspace } from '../src/runtime/workspace.js'

let root: string
let source: string
let workspace: string
let db: Database
let repo: Repository
const start = '2026-12-20T00:00:00.000Z'
const at = '2026-12-20T00:00:02.000Z'
const end = '2026-12-20T00:00:05.000Z'

function git(path: string, ...args: string[]) {
  return execFileSync('git', args, { cwd: path, encoding: 'utf8' }).trim()
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'fl-execution-baseline-'))
  source = join(root, 'source')
  workspace = join(root, 'workspace')
  mkdirSync(join(source, 'packages/example/src'), { recursive: true })
  git(source, 'init', '-q')
  git(source, 'config', 'user.name', 'baseline')
  git(source, 'config', 'user.email', 'baseline@example.test')
  db = Database.open(join(root, 'records.sqlite'))
  repo = new Repository(db)
  db.handle
    .prepare("INSERT INTO requirements(req_id,project,created_at) VALUES('r','example',?)")
    .run(start)
})
afterEach(() => {
  db.close()
  rmSync(root, { recursive: true, force: true })
})

async function fixture(withContract = true) {
  if (withContract) {
    mkdirSync(join(source, 'contracts'))
    writeFileSync(
      join(source, 'contracts/architecture.json'),
      JSON.stringify({
        schema_version: 3,
        runtime: { package: 'packages/example' },
        layers: [{ name: 'domain', path: 'packages/example/src', may_import: [] }],
      }),
    )
  }
  writeFileSync(join(source, 'packages/example/package.json'), '{}')
  writeFileSync(join(source, 'packages/example/src/a.ts'), 'export const a = 1\n')
  git(source, 'add', '.')
  git(source, 'commit', '-qm', 'source')
  const baselineCommit = git(source, 'rev-parse', 'HEAD')
  writeFileSync(join(source, 'packages/example/src/b.ts'), "export { a } from './a.js'\n")
  await prepareSnapshotWorkspace({ projectPath: source, workspacePath: workspace, baselineCommit })
  const snapshotCommit = git(workspace, 'rev-parse', 'HEAD')
  return {
    repo,
    config: { project: 'example', projectPath: source },
    reqId: 'r',
    planVersion: 1,
    requirementVersion: 1,
    workspace,
    baselineCommit,
    snapshotCommit,
    now: () => at,
    signal: new AbortController().signal,
  }
}

function read(to = end) {
  return projectDeliveryCosts(db.handle, 'example', { from: null, to }).items[0]?.baselines
}

it('records a distinct unavailable baseline for failed policy reads and malformed evaluator output', async () => {
  const input = await fixture()
  const native = workspaceCommands.runCommand
  let mode = 'policy'
  const exit = { code: 1, stdout: '', stderr: 'failed' }
  const stub = vi
    .spyOn(workspaceCommands, 'runCommand')
    .mockImplementation(async (bin, args, dir, options) => {
      if (mode === 'policy' && args.includes('cat-file')) return exit
      if (bin === process.execPath) {
        if (mode === 'abort') controller.abort()
        return mode === 'evaluator' ? exit : { code: 0, stdout: 'broken report', stderr: '' }
      }
      return native(bin, args, dir, options)
    })
  const controller = new AbortController()
  try {
    await captureExecutionBaseline(input)
    mode = 'evaluator'
    await captureExecutionBaseline({ ...input, planVersion: 2 })
    mode = 'invalid'
    await captureExecutionBaseline({ ...input, planVersion: 3 })
    mode = 'abort'
    await captureExecutionBaseline({ ...input, planVersion: 4, signal: controller.signal })
    expect(read()?.map((row) => row.reason)).toEqual([
      'unreadable-policy',
      'evaluator-unavailable',
      'baseline-collection-failed',
    ])
  } finally {
    stub.mockRestore()
  }
})

it('replays a dirty execution snapshot after both repositories are gone and matches only the exact candidate and linked tasks', async () => {
  const input = await fixture()
  const baselineTree = git(source, 'rev-parse', 'HEAD^{tree}')
  const snapshotTree = git(workspace, 'rev-parse', 'HEAD^{tree}')
  expect(baselineTree).not.toBe(snapshotTree)
  await captureExecutionBaseline(input)
  expect(read(start)).toEqual([])
  expect(read()).toMatchObject([
    {
      baselineTree,
      snapshotTree,
      modules: 2,
      edges: 1,
      propagationCost: 0.75,
      status: 'measured',
      candidateIds: [],
      commitShas: [],
    },
  ])
  writeFileSync(join(workspace, 'packages/example/src/a.ts'), 'export const a = 2\n')
  git(workspace, 'commit', '-am', 'candidate')
  const candidate = await exportCandidate({
    ...input,
    candidateVersion: 1,
    outputPath: join(root, 'candidate.diff'),
    now: end,
  })
  repo.recordCodeCandidate({ ...candidate, requirementId: 'r' })
  repo.taskEvidence.recordTaskCandidateLink({
    requirementId: 'r',
    planVersion: 1,
    taskId: 'task',
    taskDiffSha256: candidate.diffSha256,
    candidateSha256: candidate.candidateSha256,
    relation: 'direct',
    requirementVersion: 1,
    baselineCommit: input.baselineCommit,
    createdAt: end,
  })
  const committed = git(workspace, 'rev-parse', 'HEAD')
  db.handle
    .prepare("INSERT INTO requirement_commits VALUES('r',1,?,?,'','[]','','',?,?)")
    .run(candidate.candidateSha256, committed, JSON.stringify(['packages/example/src/a.ts']), end)
  const other = await exportCandidate({
    ...input,
    snapshotCommit: committed,
    candidateVersion: 2,
    outputPath: join(root, 'other.diff'),
    now: end,
  })
  repo.recordCodeCandidate({ ...other, requirementId: 'r' })
  await captureExecutionBaseline({ ...input, now: () => end })
  expect(read(at)?.[0]?.candidateIds).toEqual([])
  expect(read()?.[0]).toMatchObject({
    candidateIds: [candidate.candidateSha256],
    taskIds: ['task'],
    commitShas: [committed],
    measuredAt: at,
  })
  expect(read()?.[0]?.policySha256).toMatch(/^[a-f0-9]{64}$/)
  expect(read()?.[1]).toMatchObject({
    status: 'unavailable',
    reason: 'baseline-not-captured',
    candidateIds: [other.candidateSha256],
  })
  rmSync(source, { recursive: true })
  rmSync(workspace, { recursive: true })
  const output = new DatabaseSync(':memory:')
  try {
    expect(replayDelivery(db.handle, output, 'isolated')[0]?.baselines).toEqual(read())
  } finally {
    output.close()
  }
  db.handle.exec("UPDATE architecture_execution_baselines SET payload_json='{}'")
  expect(read()?.[0]).toMatchObject({
    status: 'unavailable',
    reason: 'baseline-digest-mismatch',
    propagationCost: null,
  })
})

it('keeps missing contracts and old archives explicit, and never records a cancelled collection', async () => {
  const input = await fixture(false)
  await captureExecutionBaseline({ ...input, signal: AbortSignal.abort() })
  expect(read()).toEqual([])
  await captureExecutionBaseline(input)
  expect(read()).toMatchObject([
    { status: 'unavailable', reason: 'missing-architecture-policy', propagationCost: null },
  ])
  db.handle.exec('DROP TABLE architecture_execution_baselines')
  expect(read()).toEqual([])
})

it('refuses an evaluator using a policy modified after snapshot creation', async () => {
  const input = await fixture()
  const file = join(workspace, 'contracts/architecture.json')
  writeFileSync(
    file,
    JSON.stringify({
      schema_version: 3,
      runtime: { package: 'packages/example' },
      layers: [{ name: 'renamed', path: 'packages/example/src', may_import: [] }],
    }),
  )
  git(workspace, 'commit', '-am', 'changed policy')
  await captureExecutionBaseline(input)
  expect(read()).toMatchObject([
    { status: 'unavailable', reason: 'snapshot-or-policy-mismatch', propagationCost: null },
  ])
})

it('excludes unsupported identities, wrong projects and governance mismatches', async () => {
  const input = await fixture()
  await captureExecutionBaseline({ ...input, config: { ...input.config, project: 'unrelated' } })
  expect(read()).toEqual([])
  await captureExecutionBaseline({ ...input, baselineCommit: 'HEAD' })
  await captureExecutionBaseline({ ...input, planVersion: 2, snapshotCommit: 'd'.repeat(40) })
  await captureExecutionBaseline({
    ...input,
    planVersion: 3,
    config: {
      ...input.config,
      architectureGovernance: {
        policySha256: 'a'.repeat(64),
        checkerSha256: 'b'.repeat(64),
        checkerPath: 'test',
        policyText: '{}',
      },
    },
  })
  expect(read()?.map((row) => row.reason)).toEqual([
    'invalid-baseline-identity',
    'missing-git-tree',
    'governance-mismatch',
  ])
})

it('does not publish a partial graph after an unresolved import', async () => {
  const input = await fixture()
  writeFileSync(join(workspace, 'packages/example/src/b.ts'), "export { a } from './missing.js'\n")
  git(workspace, 'commit', '-am', 'incomplete import')
  await captureExecutionBaseline({ ...input, snapshotCommit: git(workspace, 'rev-parse', 'HEAD') })
  expect(read()).toMatchObject([
    { status: 'unavailable', reason: 'incomplete-graph', propagationCost: null },
  ])
})
