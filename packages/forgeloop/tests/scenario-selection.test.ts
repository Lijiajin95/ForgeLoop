import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { architectureSyncStatus } from '../src/records/architecture-mainline.js'
import { projectDeliveryCosts } from '../src/records/architecture-delivery.js'
import { syncArchitectureMainline } from '../src/runtime/architecture-collector.js'
import { evaluateArchitecture } from '../src/runtime/architecture-evaluation.js'
import { captureExecutionBaseline } from '../src/runtime/architecture-execution-baseline.js'
import { prepareSnapshotWorkspace } from '../src/runtime/workspace.js'

const roots: string[] = []
const repos: Repository[] = []
const project = 'example'
const source = 'packages/forgeloop/src'
const at = '2026-12-20T00:00:02.000Z'
const end = '2026-12-20T00:00:05.000Z'

function temp(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

function git(root: string, ...args: string[]) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim()
}

function initRepo(root: string) {
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'config', 'user.name', 'fixture')
  git(root, 'config', 'user.email', 'fixture@example.test')
}

function openRepo(path: string) {
  const repo = new Repository(Database.open(path))
  repos.push(repo)
  return repo
}

function writePolicy(root: string, pkg: string, layerPath: string) {
  mkdirSync(join(root, 'contracts'))
  writeFileSync(
    join(root, 'contracts/architecture.json'),
    JSON.stringify({
      schema_version: 3,
      runtime: { package: pkg },
      layers: [{ name: 'entry', path: layerPath, may_import: [] }],
    }),
  )
}

function governance(policySha256: string, checkerSha256: string) {
  return { checkerPath: 'test', policySha256, checkerSha256, policyText: '{}' }
}

afterEach(() => {
  for (const repo of repos.splice(0)) repo.close()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5 })
})

function mainlineFixture() {
  const root = temp('fl-selection-mainline-')
  initRepo(root)
  mkdirSync(join(root, source), { recursive: true })
  writePolicy(root, 'packages/forgeloop', source)
  writeFileSync(join(root, 'packages/forgeloop/package.json'), '{}')
  function commit(name: string, body: string) {
    writeFileSync(join(root, source, name + '.ts'), body + '\n')
    git(root, 'add', source, 'contracts', 'packages/forgeloop/package.json')
    git(root, 'commit', '-qm', name)
    return git(root, 'rev-parse', 'HEAD')
  }
  commit('one', 'export function one(){return 1}')
  commit('two', "export {one} from './one.js'")
  const tip = commit('three', 'export function three(){return 3}')
  const repo = openRepo(join(root, 'records/projects', project, 'records.sqlite'))
  return { root, repo, tip, commit }
}

it('re-evaluates a ready mainline point when main advances past the synced head', async () => {
  const { root, repo, tip, commit } = mainlineFixture()
  const config = { project, projectPath: root, recordsRoot: join(root, 'records') }
  await syncArchitectureMainline(repo, config, tip, new AbortController().signal)
  expect(architectureSyncStatus(repo.architectureP1.db, project)).toMatchObject({
    state: 'ready',
    head: tip,
  })
  const before = repo.architectureP1.snapshot(project, tip)?.generatedAt
  expect(before).toBeTruthy()
  expect(commit('four', 'export const four=4')).not.toBe(tip)
  const result = await evaluateArchitecture(repo, config, tip)
  expect(result).toEqual({
    ok: true,
    code: 'ok',
    message: '已评估架构度量',
    data: { commit: tip },
  })
  expect(repo.architectureP1.snapshot(project, tip)?.generatedAt).not.toBe(before)
})

async function baselineFixture() {
  const root = temp('fl-selection-baseline-')
  const sourceRoot = join(root, 'source')
  const workspace = join(root, 'workspace')
  mkdirSync(join(sourceRoot, 'packages/example/src'), { recursive: true })
  initRepo(sourceRoot)
  writePolicy(sourceRoot, 'packages/example', 'packages/example/src')
  writeFileSync(join(sourceRoot, 'packages/example/package.json'), '{}')
  writeFileSync(join(sourceRoot, 'packages/example/src/a.ts'), 'export const a = 1\n')
  git(sourceRoot, 'add', '.')
  git(sourceRoot, 'commit', '-qm', 'source')
  const baselineCommit = git(sourceRoot, 'rev-parse', 'HEAD')
  writeFileSync(join(sourceRoot, 'packages/example/src/b.ts'), "export { a } from './a.js'\n")
  await prepareSnapshotWorkspace({
    projectPath: sourceRoot,
    workspacePath: workspace,
    baselineCommit,
  })
  const repo = openRepo(join(root, 'records.sqlite'))
  repo.db.handle
    .prepare("INSERT INTO requirements(req_id,project,created_at) VALUES('r',?,?)")
    .run(project, '2026-12-20T00:00:00.000Z')
  return {
    repo,
    input: {
      repo,
      config: { project, projectPath: sourceRoot },
      reqId: 'r',
      requirementVersion: 1,
      planVersion: 1,
      workspace,
      baselineCommit,
      snapshotCommit: git(workspace, 'rev-parse', 'HEAD'),
      now: () => at,
      signal: new AbortController().signal,
    },
  }
}

it('accepts matching architecture governance and rejects only a checker mismatch', async () => {
  const { repo, input } = await baselineFixture()
  const read = () =>
    projectDeliveryCosts(repo.db.handle, project, { from: null, to: end }).items[0]?.baselines
  await captureExecutionBaseline(input)
  const measured = read()?.find((row) => row.planVersion === 1)
  expect(measured).toMatchObject({ status: 'measured', reason: null })
  const policySha256 = measured?.policySha256 ?? ''
  const checkerSha256 = measured?.checkerSha256 ?? ''
  expect(policySha256).toMatch(/^[a-f0-9]{64}$/)
  expect(checkerSha256).toMatch(/^[a-f0-9]{64}$/)
  await captureExecutionBaseline({
    ...input,
    planVersion: 2,
    config: {
      ...input.config,
      architectureGovernance: governance(policySha256, checkerSha256),
    },
  })
  expect(read()?.find((row) => row.planVersion === 2)).toMatchObject({
    status: 'measured',
    reason: null,
    policySha256,
    checkerSha256,
    modules: 2,
    edges: 1,
  })
  await captureExecutionBaseline({
    ...input,
    planVersion: 3,
    config: {
      ...input.config,
      architectureGovernance: governance(policySha256, 'b'.repeat(64)),
    },
  })
  expect(read()?.find((row) => row.planVersion === 3)).toMatchObject({
    status: 'unavailable',
    reason: 'governance-mismatch',
    policySha256,
    checkerSha256: null,
    propagationCost: null,
  })
})
