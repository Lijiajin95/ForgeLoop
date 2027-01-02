import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Queue } from '../../../scripts/ts/branch-queue.ts'
import { inspectTask } from '../../../scripts/ts/worktree-local.ts'
import { advance } from '../../../scripts/ts/worktree-remote.ts'
import { processOne } from '../../../scripts/ts/worktree-merge.ts'
import { requireValue } from '../../../scripts/ts/support/runtime.ts'

const mock = vi.hoisted(() => ({
  readRef: vi.fn<() => void>(),
  request: vi.fn<(args: string[]) => string>(),
  run: vi.fn<(ref?: string) => unknown>(),
  head: vi.fn<(repo: string, ref: string) => string>(),
  api: vi.fn<(path: string) => unknown>(),
}))
vi.mock('node:child_process', async (load) => {
  const actual = await load<typeof import('node:child_process')>()
  return {
    ...actual,
    execFileSync: (file: string, args: string[], opts: { encoding: 'utf8' }) => {
      if (file === 'gh') return mock.request(args)
      if (file === 'git' && args[0] === 'ls-remote') mock.readRef()
      return actual.execFileSync(file, args, opts)
    },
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

function prepareQueuePair(readPull?: () => unknown) {
  const initial = requireValue(db.first())
  db.submit({
    ...initial,
    branch: 'feat/next',
    workspace: join(project, '.cache', 'worktrees', 'next'),
  })
  mock.head.mockImplementation((_: string, name: string) => onServer(name))
  mock.api.mockImplementation((path: string) => {
    if (path.endsWith('/pulls/11') && readPull) return readPull()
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
    if (path.includes('actions/runs?')) return { workflow_runs: [] }
    if (path.includes('pulls?')) return []
    throw new Error(path)
  })
  mock.request.mockReturnValue('{"number":11}')
  return {
    id: 123,
    headBranch: 'main',
    headSha: onServer('main'),
    event: 'push',
    path: '.github/workflows/quality.yml',
    status: 'completed',
    runAttempt: 1,
    conclusion: 'failure',
    createdAt: '',
  }
}

function prepareRefresh() {
  const task = db.update({ ...requireValue(db.first()), pr: 11 })
  const previous = onServer('main')
  git(server, 'commit', '--allow-empty', '-m', 'parallel task')
  git(server, 'push', 'origin', 'main')
  const current = onServer('main')
  const pending = {
    number: task.pr,
    state: 'open',
    draft: false,
    mergeable: null,
    mergeable_state: 'unknown',
    head: { ref: branch, sha: task.head, repo: { full_name: repo } },
    base: { ref: 'main', sha: previous, repo: { full_name: repo } },
  }
  const read = vi.fn<() => unknown>().mockReturnValueOnce(pending)
  mock.run.mockReturnValue({ ...prepareQueuePair(read), conclusion: 'success' })
  return { task, current, pending, read }
}

it('rechecks a recalculating older base before issuing one update for the same PR', () => {
  const { current, pending, read } = prepareRefresh()
  read.mockReturnValue({ ...pending, mergeable: true, mergeable_state: 'behind' })
  processOne(db, project, repo)
  expect(db.first()).toMatchObject({ branch, pr: 11, updating: current, blocked: '' })
  expect(mock.request).toHaveBeenCalledExactlyOnceWith([
    'api',
    'repos/example/project/pulls/11/update-branch',
    '--method',
    'PUT',
    '--input',
    '-',
  ])
})

it('bounds unresolved PR reads and refuses an update even if the base SHA becomes current', () => {
  const { current, pending, read, task } = prepareRefresh()
  read.mockReturnValue({ ...pending, base: { ...pending.base, sha: current } })
  processOne(db, project, repo)
  expect(read).toHaveBeenCalledTimes(3)
  const preserved = requireValue(db.pending()[0])
  expect(preserved.blocked).toContain('可合并状态')
  expect({ ...preserved, blocked: '' }).toEqual(task)
  expect(db.first()?.branch).toBe('feat/next')
  expect(mock.request).not.toHaveBeenCalled()
  expect(onServer(branch)).toBe(task.head)
})

it('rejects a changed task head during PR recalculation before any write', () => {
  const { current, pending, read } = prepareRefresh()
  read.mockReturnValue({
    ...pending,
    head: { ...pending.head, sha: current },
    mergeable: true,
    mergeable_state: 'behind',
  })
  processOne(db, project, repo)
  expect(db.pending()[0]?.blocked).toContain('不允许更新')
  expect(mock.request).not.toHaveBeenCalled()
})

it('keeps FIFO handoffs intact across a failed main run and a later successful attempt', () => {
  const failure = prepareQueuePair()
  const submitted = db.pending()
  mock.run.mockReturnValue(failure)
  expect(processOne(db, project, repo)).toBe(true)
  expect(db.pending()).toEqual(submitted)
  expect(mock.request).not.toHaveBeenCalled()
  db.close()
  db = new Queue(join(project, '.git'))
  mock.run.mockReturnValue({ ...failure, runAttempt: 2, conclusion: 'success' })
  expect(processOne(db, project, repo)).toBe(false)
  expect(db.first()).toMatchObject({ branch, pr: 11, blocked: '' })
  expect(db.pending()[1]).toEqual(submitted[1])
})

it('does not assign a shared checkout error to a task but isolates a changed task workspace', () => {
  const run = prepareQueuePair()
  const submitted = db.pending()
  mock.run.mockReturnValue({ ...run, conclusion: 'success' })
  writeFileSync(join(project, 'local-draft'), 'keep')
  expect(() => processOne(db, project, repo)).toThrow('未提交')
  expect(db.pending()).toEqual(submitted)
  rmSync(join(project, 'local-draft'))
  writeFileSync(join(workspace, 'task-draft'), 'keep')
  expect(processOne(db, project, repo)).toBe(false)
  expect(db.pending()[0]?.blocked).toContain('未提交')
  expect(db.first()?.branch).toBe('feat/next')
  expect(existsSync(join(workspace, 'task-draft'))).toBe(true)
  expect(mock.request).not.toHaveBeenCalled()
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

function waitForRemote() {
  const head = onServer('main')
  mock.head.mockReturnValue(head)
  mock.run.mockReturnValue({
    id: 123,
    headSha: head,
    headBranch: 'main',
    event: 'push',
    path: '.github/workflows/quality.yml',
    status: 'completed',
    runAttempt: 1,
    conclusion: 'success',
    createdAt: '',
  })
  mock.api.mockReturnValue({ workflow_runs: [{ status: 'in_progress' }] })
  return advance(project, db, requireValue(db.first()))
}

const readFailure = 'LibreSSL SSL_connect: SSL_ERROR_SYSCALL in connection to github.com:443'

const sshClosed =
  'Connection closed by 192.0.2.10 port 443\r\nfatal: Could not read from remote repository.'

it.each([readFailure, sshClosed])(
  'recovers a transient remote read without losing the registered task or opening a duplicate PR: %s',
  (failure) => {
    const sha = onServer(branch)
    mock.readRef.mockImplementationOnce(() => {
      throw new Error(failure)
    })
    expect(waitForRemote()).toBe('wait')
    expect(db.first()).toMatchObject({ sha, head: sha, pr: 0, blocked: '' })
    expect(onServer(branch)).toBe(sha)
    expect(mock.request).not.toHaveBeenCalled()
  },
)

it.each([
  [readFailure, 3],
  [sshClosed, 3],
  ['Permission denied (publickey).\n' + sshClosed, 1],
  ['Host key verification failed.\n' + sshClosed, 1],
  [
    'fatal: unable to access origin: SSL certificate problem: unable to get local issuer certificate',
    1,
  ],
  ['fatal: Authentication failed', 1],
  ['Host key verification failed.', 1],
] as const)('keeps the worktree on unresolved remote reads: %s', (failure, limit) => {
  const sha = onServer(branch)
  mock.readRef.mockImplementation(() => {
    throw new Error(failure)
  })
  expect(waitForRemote).toThrow(failure)
  expect(mock.readRef).toHaveBeenCalledTimes(limit)
  expect(existsSync(workspace)).toBe(true)
  expect(onServer(branch)).toBe(sha)
  expect(mock.request).not.toHaveBeenCalled()
})
