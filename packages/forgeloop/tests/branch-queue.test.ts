import { execFileSync } from 'node:child_process'
import { realpathSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, beforeEach, afterEach } from 'vitest'
import {
  Queue,
  verifyProtection,
  nextAction,
  type Observation,
} from '../../../scripts/ts/branch-queue.ts'
import { checkWorkspace, inspectTask, fastForward } from '../../../scripts/ts/worktree-local.ts'

let dir = ''
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'fl-queue-')))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 })
})
const sha = 'a'.repeat(40)
const base = 'b'.repeat(40)
const task = { repo: 'test/project', branch: 'fix/one', sha, workspace: 'one', gitDir: 'id' }
const protection = {
  enforce_admins: { enabled: true },
  required_status_checks: {
    strict: true,
    checks: [
      { context: 'quality', app_id: 15368 },
      { context: 'security', app_id: 15368 },
    ],
  },
  required_pull_request_reviews: { required_approving_review_count: 0 },
  allow_force_pushes: { enabled: false },
  allow_deletions: { enabled: false },
}
it('requires strict GitHub checks, pull requests, no bypass for admins and no destructive pushes', () => {
  expect(() => verifyProtection(protection)).not.toThrow()
  for (const missing of Object.keys(protection))
    expect(() => verifyProtection({ ...protection, [missing]: undefined })).toThrow()
  for (const patch of [
    { enforce_admins: { enabled: false } },
    { required_status_checks: { ...protection.required_status_checks, strict: false } },
    {
      required_status_checks: {
        strict: true,
        checks: [
          { context: 'quality', app_id: 1 },
          { context: 'security', app_id: 15368 },
        ],
      },
    },
    { allow_force_pushes: { enabled: true } },
    { allow_deletions: { enabled: true } },
  ])
    expect(() => verifyProtection({ ...protection, ...patch })).toThrow()
})
it('serializes two explicitly submitted tasks, pins their heads and recovers interrupted work', () => {
  const q = new Queue(dir)
  const id = q.submit(task).id
  expect(q.submit(task).id).toBe(id)
  expect(() => q.submit({ ...task, sha: base })).toThrow()
  const second = q.submit({ ...task, branch: 'fix/two', workspace: 'two' })
  const item = q.first()
  if (!item) throw Error('missing')
  q.update({ ...item, pr: 17, head: base })
  q.close()
  const resumed = new Queue(dir)
  const next = resumed.first()
  expect(next).toMatchObject({ id, pr: 17, head: base, sha })
  if (!next) throw Error('expected pending task')
  resumed.update({ ...next, blocked: 'dirty' })
  expect(resumed.first()?.id).toBe(second.id)
  expect(resumed.submit(task)).toMatchObject({ id, blocked: '' })
  resumed.update({ ...next, blocked: '', done: true })
  expect(resumed.first()?.id).toBe(second.id)
  resumed.close()
})
const ready: Observation = {
  base,
  local: base,
  head: sha,
  expected: sha,
  contained: false,
  upToDate: true,
  mainGate: 'pass',
  prGate: 'pass',
  busy: false,
  pr: 15,
}
it('waits for main and PR, detects drift, refreshes stale bases, only cleans after synchronization', () => {
  expect(nextAction(ready)).toBe('merge')
  expect(nextAction({ ...ready, pr: 0 })).toBe('open')
  expect(nextAction({ ...ready, upToDate: false })).toBe('update')
  expect(nextAction({ ...ready, contained: true })).toBe('clean')
  expect(nextAction({ ...ready, local: sha, contained: true })).toBe('sync')
  expect(nextAction({ ...ready, head: base })).toBe('blocked')
  expect(nextAction({ ...ready, mainGate: 'fail', contained: true })).toBe('blocked')
  expect(nextAction({ ...ready, prGate: 'fail' })).toBe('blocked')
  expect(nextAction({ ...ready, mainGate: 'pending', contained: true })).toBe('wait')
  expect(nextAction({ ...ready, busy: true, contained: true })).toBe('wait')
  expect(nextAction({ ...ready, prGate: 'pending' })).toBe('wait')
})
function git(...args: string[]) {
  return execFileSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}
function setup() {
  git('init', '-b', 'main')
  git('config', 'core.hooksPath', 'unused')
  git('config', 'user.name', 'test')
  git('config', 'user.email', 'test@example.org')
  git('commit', '--allow-empty', '-m', 'base')
  const path = join(dir, '.cache', 'worktrees', 'one')
  mkdirSync(join(dir, '.cache', 'worktrees'), { recursive: true })
  writeFileSync(join(dir, '.git', 'info', 'exclude'), '.cache/\n')
  git('worktree', 'add', '-b', 'fix/one', path, 'HEAD')
  git('-C', path, 'commit', '--allow-empty', '-m', 'first')
  return path
}
it('does not clean dirty, parked, locked, or moved worktrees, including untracked and staged changes', () => {
  const path = setup()
  const original = inspectTask(dir, 'fix/one', 'test/project')
  expect(original.workspace).toBe(path)
  expect(() => checkWorkspace(original)).not.toThrow()
  git('worktree', 'lock', path)
  expect(() => checkWorkspace(original)).toThrow()
  git('worktree', 'unlock', path)
  writeFileSync(join(path, 'work'), 'new')
  expect(() => checkWorkspace(original)).toThrow()
  git('-C', path, 'add', 'work')
  expect(() => checkWorkspace(original)).toThrow()
  git('-C', path, 'commit', '-m', 'next')
  expect(() => checkWorkspace(original)).toThrow()
  expect(git('-C', path, 'show', 'HEAD:work')).toBe('new')
  expect(() => inspectTask(dir, 'main', 'test/project')).toThrow()
})
it('fast-forwards the primary checkout only from the exact clean base, preserving local work', () => {
  setup()
  const old = git('rev-parse', 'HEAD')
  const head = git('rev-parse', 'fix/one')
  writeFileSync(join(dir, 'local'), 'save')
  expect(() => fastForward(dir, old, head)).toThrow()
  expect(git('rev-parse', 'HEAD')).toBe(old)
  rmSync(join(dir, 'local'))
  expect(() => fastForward(dir, head, old)).toThrow()
  fastForward(dir, old, head)
  expect(git('rev-parse', 'HEAD')).toBe(head)
  expect(() => fastForward(dir, head, old)).toThrow()
})

it('accepts only the expected remote update and both ordered parents of an unchanged local task', async () => {
  const { checkUpdate } = await import('../../../scripts/ts/worktree-remote.ts')
  const tree = '1'.repeat(40)
  const update = { parents: [{ sha }, { sha: base }], commit: { tree: { sha: tree } } }
  expect(() => checkUpdate(update, sha, base, tree)).not.toThrow()
  expect(() => checkUpdate(update, base, sha, tree)).toThrow()
  expect(() => checkUpdate(update, sha, base, '2'.repeat(40))).toThrow()
  expect(() =>
    checkUpdate({ ...update, parents: [{ sha }, { sha: base }, { sha: tree }] }, sha, base, tree),
  ).toThrow()
})
it('will not merge a draft, a moved head, a foreign repository or a stale base', async () => {
  const { assertPull } = await import('../../../scripts/ts/worktree-remote.ts')
  const head = { repo: { full_name: task.repo }, sha, ref: task.branch }
  const pr = {
    head,
    base: { ref: 'main', sha: base },
    draft: false,
    state: 'open',
    number: 15,
    mergeable: true,
    mergeable_state: 'clean',
  }
  const ticket = {
    ...task,
    id: 1,
    pr: 15,
    head: sha,
    done: false,
    cleaning: '',
    updating: '',
    blocked: '',
  }
  expect(() => assertPull(pr, ticket, base)).not.toThrow()
  for (const patch of [
    { draft: true },
    { head: { ...head, sha: base } },
    { number: 16 },
    { base: { ref: 'main', sha } },
    { head: { ...head, repo: { full_name: 'other/project' } } },
    { state: 'closed' },
    { mergeable_state: 'blocked' },
  ]) {
    expect(() => assertPull({ ...pr, ...patch }, ticket, base)).toThrow()
  }
})

it('retains ignored personal files and never removes an unmerged task', async () => {
  const { removeLocal } = await import('../../../scripts/ts/worktree-local.ts')
  const path = setup()
  const saved = inspectTask(dir, 'fix/one', 'test/project')
  const original = git('rev-parse', 'main')
  const t = {
    ...saved,
    head: saved.sha,
    id: 1,
    pr: 15,
    blocked: '',
    updating: '',
    cleaning: original,
    done: false,
  }
  expect(() => removeLocal(dir, t)).toThrow()
  expect(git('-C', path, 'rev-parse', 'HEAD')).toBe(saved.sha)
  fastForward(dir, original, saved.sha)
  writeFileSync(join(dir, '.git', 'info', 'exclude'), '.cache/\n.env\n')
  writeFileSync(join(path, '.env'), 'personal')
  expect(() => removeLocal(dir, { ...t, cleaning: saved.sha })).toThrow()
  expect(git('-C', path, 'branch', '--show-current')).toBe(saved.branch)
  rmSync(join(path, '.env'))
  removeLocal(dir, { ...t, cleaning: saved.sha })
  expect(git('branch', '--list', saved.branch)).toBe('')
  expect(git('rev-parse', 'main')).toBe(saved.sha)
})

it('will not overwrite ignored local data on an otherwise clean fast-forward', () => {
  const path = setup()
  writeFileSync(join(dir, '.git', 'info', 'exclude'), '.cache/\n.env\n')
  writeFileSync(join(dir, '.env'), 'do not replace')
  writeFileSync(join(path, '.env'), 'new')
  git('-C', path, 'add', '-f', '.env')
  git('-C', path, 'commit', '-m', 'include file')
  const original = git('rev-parse', 'main')
  expect(() => fastForward(dir, original, git('rev-parse', 'fix/one'))).toThrow()
  expect(git('rev-parse', 'main')).toBe(original)
})

it('keeps a modified file hidden behind an index flag out of automatic cleanup', () => {
  const path = setup()
  writeFileSync(join(path, 'guide'), 'stored')
  git('-C', path, 'add', 'guide')
  git('-C', path, 'commit', '-m', 'add guide')
  const frozen = inspectTask(dir, 'fix/one', 'test/project')
  git('-C', path, 'update-index', '--assume-unchanged', 'guide')
  writeFileSync(join(path, 'guide'), 'uncommitted')
  expect(() => checkWorkspace(frozen)).toThrow()
})

it('keeps recovery explicit when a submitted task is replaced', () => {
  const q = new Queue(dir)
  const first = q.submit(task)
  q.update({ ...first, blocked: 'worker moved' })
  expect(() => q.submit({ ...task, sha: base })).toThrow()
  expect(() => q.withdraw(task.branch, base)).toThrow()
  q.withdraw(task.branch, task.sha)
  expect(q.pending()).toHaveLength(0)
  expect(q.submit({ ...task, sha: base }).id).not.toBe(first.id)
  q.close()
})
