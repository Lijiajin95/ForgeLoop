import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Queue } from '../../../scripts/ts/branch-queue.ts'
import { inspectTask } from '../../../scripts/ts/worktree-local.ts'
import { advance } from '../../../scripts/ts/worktree-remote.ts'
import { requireValue } from '../../../scripts/ts/support/runtime.ts'

const mock = vi.hoisted(() => ({
  request: vi.fn<(args: string[]) => string>(),
  run: vi.fn<(ref?: string) => unknown>(),
  head: vi.fn<(repo: string, ref: string) => string>(),
  api: vi.fn<(path: string) => unknown>(),
}))
vi.mock('node:child_process', async (load) => {
  const actual = await load<typeof import('node:child_process')>()
  return {
    ...actual,
    execFileSync: (file: string, args: string[], opts: { encoding: 'utf8' }) =>
      file === 'gh' ? mock.request(args) : actual.execFileSync(file, args, opts),
  }
})
vi.mock('../../../scripts/ts/ci-gate.ts', async (load) => ({
  ...(await load<typeof import('../../../scripts/ts/ci-gate.ts')>()),
  readRemoteBranchSha: mock.head,
  ghApi: mock.api,
  readRuns: (_repo: string, _sha: string, ref: string) => [mock.run(ref)],
  readRun: (_repo: string, id: number) => mock.run(id === 124 ? 'feat/one' : 'main'),
  readJobs: () =>
    ['quality', 'security'].map((name) => ({ name, status: 'completed', conclusion: 'success' })),
}))
const repo = 'example/project'
const branch = 'feat/one'
let home = ''
let project = ''
let remote = ''
let server = ''
let workspace = ''
let db: Queue

function git(dir: string, ...args: string[]) {
  return execFileSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}
function onServer(ref: string) {
  return git(remote, 'rev-parse', 'refs/heads/' + ref)
}
function identity(dir: string) {
  git(dir, 'config', 'user.name', 'fixture')
  git(dir, 'config', 'user.email', 'test@example.org')
  git(dir, 'config', 'core.hooksPath', 'unused')
}

it('only accepts an older PR base for a same-repository update, never for merge', async () => {
  const { assertUpdate, assertPull } = await import('../../../scripts/ts/worktree-remote.ts')
  const task = { ...requireValue(db.first()), pr: 8 }
  const tip = onServer('main')
  git(server, 'commit', '--allow-empty', '-m', 'new verified base')
  git(server, 'push', 'origin', 'main')
  git(project, 'fetch', 'origin', 'main')
  const current = onServer('main')
  const pr = {
    number: 8,
    state: 'open',
    draft: false,
    mergeable: true,
    mergeable_state: 'behind',
    head: { ref: branch, sha: task.sha, repo: { full_name: repo } },
    base: { ref: 'main', sha: tip, repo: { full_name: repo } },
  }
  expect(() => assertUpdate(project, task, current, pr)).not.toThrow()
  expect(() =>
    assertUpdate(project, task, current, { ...pr, base: { ...pr.base, sha: current } }),
  ).not.toThrow()
  expect(() => assertPull({ ...pr, mergeable_state: 'clean' }, task, current)).toThrow()
  for (const change of [
    { number: 9 },
    { state: 'closed' },
    { draft: true },
    { mergeable_state: 'dirty' },
    { mergeable_state: 'unknown' },
    { mergeable: false },
    { head: { ...pr.head, sha: tip } },
    { head: { ...pr.head, repo: { full_name: 'other/repo' } } },
    { base: { ...pr.base, ref: 'other' } },
    { base: { ...pr.base, sha: task.sha } },
    { base: { ...pr.base, sha: 'HEAD' } },
    { base: { ...pr.base, repo: { full_name: 'other/repo' } } },
  ])
    expect(() => assertUpdate(project, task, current, { ...pr, ...change })).toThrow()
})

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'queue-remote-')))
  remote = join(home, 'origin')
  project = join(home, 'checkout')
  server = join(home, 'server')
  workspace = join(project, '.cache', 'worktrees', 'one')
  git(home, 'init', '-b', 'main', '--bare', remote)
  git(home, 'init', '-b', 'main', project)
  identity(project)
  git(project, 'remote', 'add', 'origin', remote)
  writeFileSync(join(project, '.gitignore'), '.cache/\n')
  git(project, 'add', '.gitignore')
  git(project, 'commit', '-m', 'baseline')
  git(project, 'push', 'origin', 'main')
  git(project, 'worktree', 'add', '-b', branch, workspace, 'HEAD')
  writeFileSync(join(workspace, 'one'), 'task')
  git(workspace, 'add', 'one')
  git(workspace, 'commit', '-m', 'task')
  git(workspace, 'push', 'origin', branch)
  git(home, 'clone', remote, server)
  identity(server)
  db = new Queue(join(project, '.git'))
  db.submit(inspectTask(project, branch, repo))
})
afterEach(() => {
  db.close()
  vi.resetAllMocks()
  rmSync(home, { recursive: true, force: true, maxRetries: 8 })
})

it('integrates a parallel base, rechecks after a lost merge response and protects local work until the main gate passes', () => {
  let opened = false
  let merged = false
  let waiting = false
  const original = onServer(branch)
  const oldBase = onServer('main')
  writeFileSync(join(server, 'parallel'), 'other')
  git(server, 'add', 'parallel')
  git(server, 'commit', '-m', 'parallel task')
  git(server, 'push', 'origin', 'main')
  const base = onServer('main')
  mock.head.mockImplementation((_: string, name: string) => onServer(name))
  mock.run.mockImplementation((ref = 'main') => ({
    id: ref === 'main' ? 123 : 124,
    headSha: onServer(ref),
    headBranch: ref,
    event: ref === 'main' ? 'push' : 'pull_request',
    path: '.github/workflows/quality.yml',
    status: waiting ? 'in_progress' : 'completed',
    runAttempt: 1,
    conclusion: waiting ? null : 'success',
    createdAt: '',
  }))
  const pull = () => ({
    number: 4,
    state: 'open',
    draft: false,
    mergeable: true,
    mergeable_state: onServer(branch) === original ? 'behind' : 'clean',
    head: { sha: onServer(branch), repo: { full_name: repo }, ref: branch },
    base: {
      ref: 'main',
      repo: { full_name: repo },
      sha: onServer(branch) === original ? oldBase : onServer('main'),
    },
  })
  mock.api.mockImplementation((path: string) => {
    if (path.includes('actions/runs?')) return { workflow_runs: [] }
    if (path.includes('pulls?')) return opened && !merged ? [pull()] : []
    if (path.endsWith('/pulls/4')) return pull()
    if (path.includes('/commits/'))
      return {
        parents: [{ sha: original }, { sha: base }],
        commit: { tree: { sha: git(remote, 'rev-parse', branch + '^{tree}') } },
      }
    if (path.includes('/actions/runs/')) return { pull_requests: [{ number: 4 }] }
    if (path.endsWith('/protection'))
      return {
        enforce_admins: { enabled: true },
        required_status_checks: {
          strict: true,
          checks: [
            { context: 'quality', app_id: 15368 },
            { context: 'security', app_id: 15368 },
          ],
        },
        required_pull_request_reviews: {},
        allow_force_pushes: { enabled: false },
        allow_deletions: { enabled: false },
      }
    throw new Error(path)
  })
  mock.request.mockImplementation((args: string[]) => {
    const path = args[1] ?? ''
    if (path.endsWith('/pulls')) {
      opened = true
      return JSON.stringify(pull())
    }
    if (path.endsWith('/update-branch')) {
      git(server, 'switch', branch)
      git(server, 'merge', '--no-ff', 'main', '-m', 'update')
      git(server, 'push', 'origin', branch)
      return '{}'
    }
    if (path.endsWith('/merge')) {
      git(server, 'switch', 'main')
      git(server, 'merge', '--no-ff', branch, '-m', 'pull')
      git(server, 'push', 'origin', 'main')
      merged = true
      waiting = true
      throw new Error('lost receipt')
    }
    throw new Error(path)
  })
  const step = () => advance(project, db, requireValue(db.first()))
  expect(step()).toBe('open')
  expect(step()).toBe('update')
  expect(db.first()?.updating).toBe(base)
  expect(step()).toBe('updated')
  expect(() => step()).toThrow('lost receipt')
  expect(git(project, 'rev-parse', 'HEAD')).toBe(base)
  db.close()
  db = new Queue(join(project, '.git'))
  expect(step()).toBe('wait')
  expect(onServer(branch)).not.toBe(original)
  waiting = false
  writeFileSync(join(workspace, 'in-flight'), 'keep')
  expect(() => step()).toThrow()
  expect(existsSync(join(workspace, 'in-flight'))).toBe(true)
  expect(onServer(branch)).not.toBe(original)
  rmSync(join(workspace, 'in-flight'))
  expect(step()).toBe('done')
  expect(git(project, 'rev-parse', 'main')).toBe(onServer('main'))
  expect(git(project, 'show', 'main:parallel')).toBe('other')
  expect(git(project, 'show', 'main:one')).toBe('task')
  expect(git(remote, 'branch', '--list', branch)).toBe('')
  expect(git(project, 'branch', '--list', branch)).toBe('')
  expect(existsSync(workspace)).toBe(false)
  expect(db.pending()).toEqual([])
})
