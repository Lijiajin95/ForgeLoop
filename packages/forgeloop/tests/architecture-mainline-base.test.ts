import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  evaluateArchitectureCommit,
  evaluateArchitectureMainline,
  inspectCommittedSources,
} from '../../../scripts/ts/architecture-commits.ts'
import { arrayFieldOf, recordOf } from './support/runtime.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import {
  architectureSyncStatus,
  queueArchitectureSync,
} from '../src/records/architecture-mainline.js'
import {
  architectureWriter,
  currentMainline,
  MainlineMonitor,
  mainlineInputs,
} from '../src/runtime/architecture-mainline.js'
import * as workspace from '../src/runtime/workspace.js'

const dirs: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const cli = resolve(import.meta.dirname, '../../../scripts/ts/architecture-commits.ts')

it('renews a live writer during a long batch and stops renewal after ownership is lost', () => {
  const db = Database.open(':memory:')
  const storage = new Repository(db)
  vi.useFakeTimers()
  try {
    const lease = architectureWriter(storage, 'example')
    if (!lease) throw new Error('Missing writer')
    const start = new Date().toISOString()
    lease.guard({
      head: 'c'.repeat(40),
      complete: 0,
      total: 1,
      state: 'scan',
      updatedAt: start,
      startedAt: start,
    })
    vi.advanceTimersByTime(150_000)
    expect(architectureSyncStatus(db.handle, 'example')?.elapsedMs).toBe(150_000)
    expect(architectureWriter(storage, 'example')).toBeUndefined()
    vi.setSystemTime(Date.now() + 130_000)
    const successor = architectureWriter(storage, 'example')
    expect(successor).toBeDefined()
    vi.advanceTimersByTime(30_000)
    expect(() => lease.guard()).toThrow('写入权已失效')
    lease.release()
    expect(architectureWriter(storage, 'example')).toBeUndefined()
    successor?.release()
  } finally {
    vi.useRealTimers()
    db.close()
  }
})

it('rejects invalid revisions, broken first-parent chains and unreadable contracts', async () => {
  const { root, first, second } = repo()
  const storage = new Repository(Database.open(':memory:'))
  const config = { project: 'example', projectPath: root, recordsRoot: root }
  const original = workspace.runCommand
  const bad = { code: 2, stdout: '', stderr: 'read failed' }
  let fault = 'ref'
  vi.spyOn(workspace, 'runCommand').mockImplementation(async (bin, args, cwd, opts) => {
    if (fault === 'ref' || (fault === 'contract' && args.includes('show'))) return bad
    if (args.includes('log')) {
      const parentLine = first + '\t2026-01-01T00:00:00Z\t'
      const last = second + '\t2026-01-02T00:00:00Z\t'
      const stdout =
        fault === 'bad-date'
          ? second + '\tinvalid\t'
          : fault === 'gap'
            ? parentLine + '\n' + last + 'a'.repeat(40)
            : parentLine
      return { code: 0, stdout, stderr: '' }
    }
    return original(bin, args, cwd, opts)
  })
  try {
    await expect(currentMainline(root)).rejects.toThrow('无法读取主线')
    await expect(mainlineInputs(storage, config, 'main')).rejects.toThrow('身份无效')
    fault = 'contract'
    await expect(mainlineInputs(storage, config, second)).rejects.toThrow('契约或第一父链')
    fault = 'bad-date'
    await expect(mainlineInputs(storage, config, second)).rejects.toThrow('信息不完整')
    for (fault of ['other-head', 'gap'])
      await expect(mainlineInputs(storage, config, second)).rejects.toThrow('提交不连续')
    expect(storage.architectureMetrics.history('example')).toEqual([])
  } finally {
    storage.close()
  }
})

it('retains the earlier success on failed contract lookup and reconciles missing worker receipts', async () => {
  const { root, first, second } = repo()
  const db = Database.open(':memory:')
  const storage = new Repository(db)
  const config = { project: 'sample', projectPath: root, recordsRoot: root }
  const monitor = new MainlineMonitor(storage, config)
  const earlier = '2026-01-01T00:00:00.000Z'
  queueArchitectureSync(db.handle, config.project, {
    head: first,
    state: 'ready',
    total: 1,
    complete: 1,
    updatedAt: earlier,
    lastSuccessAt: earlier,
  })
  const native = workspace.runCommand
  let fault = 'contract'
  vi.spyOn(workspace, 'runCommand').mockImplementation((bin, args, cwd, opts) => {
    if (args.includes('ls-tree') && fault === 'contract')
      return Promise.resolve({ code: 1, stdout: '', stderr: 'failed' })
    if (bin === process.execPath) {
      if (fault === 'abort') void monitor.stop()
      return Promise.resolve({
        code: 1,
        stdout: '',
        stderr: fault === 'no-output' ? '' : 'worker refused',
      })
    }
    return native(bin, args, cwd, opts)
  })
  const state = () => architectureSyncStatus(db.handle, config.project)
  try {
    await monitor.check()
    expect(state()).toMatchObject({
      state: 'failed',
      head: second,
      lastSuccessAt: earlier,
      error: '无法读取主线契约',
    })
    fault = 'no-output'
    await monitor.check(Date.now() + 3600_000)
    expect(state()).toMatchObject({ state: 'failed', error: '后台架构采集未完成' })
    fault = 'worker'
    await monitor.check(Date.now() + 3600_000)
    expect(state()?.error).toBe('worker refused')
    const last = state()
    fault = 'abort'
    await monitor.check(Date.now() + 3600_000)
    expect(state()).toEqual(last)
  } finally {
    await monitor.stop()
    db.close()
  }
})

it('does not keep polling when the database goes away during shutdown', async () => {
  const { root } = repo()
  const storage = new Repository(Database.open(':memory:'))
  storage.close()
  const watcher = new MainlineMonitor(storage, {
    project: 'test',
    projectPath: root,
    recordsRoot: root,
  })
  vi.useFakeTimers()
  try {
    watcher.start().start()
    await vi.advanceTimersByTimeAsync(30000)
    const active = watcher.check()
    await watcher.stop()
    await expect(active).rejects.toThrow()
    watcher.start()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

it('preserves accepted status when the ref lookup fails after polling stops', async () => {
  const { root, second } = repo()
  const storage = new Repository(Database.open(':memory:'))
  const project = 'sample'
  const monitor = new MainlineMonitor(storage, { project, projectPath: root, recordsRoot: root })
  const previous = {
    head: second,
    state: 'ready',
    updatedAt: '2026-12-01T00:00:00.000Z',
    complete: 2,
    total: 2,
  } as const
  const refLookup = Promise.withResolvers<{ code: number; stdout: string; stderr: string }>()
  vi.spyOn(workspace, 'runCommand').mockReturnValue(refLookup.promise)
  try {
    expect(queueArchitectureSync(storage.db.handle, project, previous)).toBe(true)
    const checking = monitor.check()
    const stopped = monitor.stop()
    refLookup.resolve({ code: 2, stdout: '', stderr: 'ref unavailable' })
    await Promise.all([checking, stopped])
    expect(architectureSyncStatus(storage.db.handle, project)).toEqual(previous)
  } finally {
    await monitor.stop()
    storage.close()
  }
})

function repo() {
  const root = mkdtempSync(join(tmpdir(), 'mainline-base-'))
  dirs.push(root)
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  git('init', '-qb', 'main')
  git('config', 'user.name', 'fixture')
  git('config', 'user.email', 'test@example.test')
  mkdirSync(join(root, 'contracts'))
  mkdirSync(join(root, 'pkg/src'), { recursive: true })
  const policy = (name: string) =>
    writeFileSync(
      join(root, 'contracts/architecture.json'),
      JSON.stringify({
        schema_version: 3,
        runtime: { package: 'pkg' },
        layers: [{ name, path: 'pkg/src', may_import: [] }],
      }),
    )
  const observations = (value: string) =>
    writeFileSync(join(root, 'contracts/architecture-observation-policy.json'), value)
  const exceptions = JSON.stringify({
    exceptions: [
      {
        id: 'fixture',
        approvalRef: 'fixture-only',
        approvedAt: '2020-01-01',
        expiresAt: '2035-01-01',
      },
    ],
  })
  const commit = () => {
    git('add', '-A')
    git('commit', '-qm', 'fixture')
    return git('rev-parse', 'HEAD')
  }
  policy('old')
  observations(exceptions)
  writeFileSync(join(root, 'pkg/src/a.ts'), 'export const a=1')
  const first = commit()
  writeFileSync(join(root, 'pkg/src/b.ts'), "export {a} from './a.js'")
  const second = commit()
  return { root, git, first, second, observations, exceptions, policy, commit }
}

it('emits only requested points, uses main policy off branch and compares each point to its own first parent', () => {
  const { root, git, first, second, observations, exceptions, policy, commit } = repo()
  observations('malformed unselected policy')
  commit()
  observations(exceptions)
  writeFileSync(join(root, 'pkg/src/c.ts'), 'export const c=3')
  const parent = commit()
  policy('main')
  writeFileSync(join(root, 'pkg/src/d.ts'), "export {c} from './c.js'")
  const tip = commit()
  const expected = [first, second, tip].map((sha) => evaluateArchitectureCommit(root, sha))
  git('checkout', '--detach', '-q', first)
  const before = readdirSync(root)
  const run = spawnSync(
    process.execPath,
    [cli, '--mainline', tip, '--selected', [tip, first, second].join(',')],
    { cwd: root, encoding: 'utf8' },
  )
  expect(run.status, run.stderr).toBe(0)
  const points: unknown = JSON.parse(run.stdout)
  expect(points).toMatchObject([
    { commit: first, parentCommit: null },
    { commit: second, parentCommit: first, observations: { propagationCost: 0.75 } },
    { commit: tip, parentCommit: parent, observations: { changedFiles: 1 } },
  ])
  const rows = arrayFieldOf({ points }, 'points')
  for (const [index, row] of rows.entries()) {
    const single = expected[index]
    expect(row).toMatchObject({
      policySha256: single?.policySha256,
      metrics: single?.metrics,
      evidence: single?.evidence,
      libraryGraph: single?.libraryGraph,
    })
    const metrics = arrayFieldOf(row, 'observationBatches').map((item) => recordOf(item)['metric'])
    expect(metrics.includes('policy-exceptions')).toBe(index === 2)
    if (index !== 2) expect(recordOf(row)['evidence']).not.toHaveProperty('change-concentration')
    else
      expect(recordOf(row)['evidence']).toMatchObject({
        'change-concentration': {
          values: [
            { value: '3 / 4' },
            { value: '3' },
            { value: '1' },
            { value: '1' },
            { value: '1' },
          ],
        },
        'historical-cochange': { values: [{ value: '0 / 0' }] },
      })
  }
  expect(inspectCommittedSources(root, first, tip).policySha256).toBe(expected[0]?.policySha256)
  expect(inspectCommittedSources(root, first).policySha256).not.toBe(expected[0]?.policySha256)
  expect(readdirSync(root)).toEqual(before)
})

it('rejects duplicate, malformed, empty, non-main and outside-window identities', () => {
  const { root, git, first, second } = repo()
  const run = (tip: string, selected: string[]) => () =>
    evaluateArchitectureMainline(root, tip, selected)
  expect(run(first, [first])).toThrow(/main/)
  expect(run(second, [])).toThrow()
  expect(run(second, [first, first])).toThrow()
  expect(run(second, [first.slice(0, 8)])).toThrow()
  const side = git('commit-tree', 'HEAD^{tree}', '-p', first, '-m', 'side')
  expect(run(second, [side])).toThrow()
  const commits = Array.from(
    { length: 89 },
    (_, i) =>
      'commit refs/heads/main\ncommitter test <test@example.test> 1740000000 +0000\ndata 1\nx\n' +
      (i === 0 ? 'from ' + second + '\n' : '') +
      '\n',
  ).join('')
  execFileSync('git', ['fast-import', '--quiet'], { cwd: root, input: commits })
  const top = git('rev-parse', 'main')
  expect(run(top, [first])).toThrow()
  expect(evaluateArchitectureMainline(root, top, [second, top])).toMatchObject([
    { commit: second, parentCommit: first },
    {
      commit: top,
      evidence: {
        'change-concentration': {
          values: [{ value: '1 / 90' }, { value: '1' }, { value: '1' }],
        },
      },
    },
  ])
  const mixed = spawnSync(
    process.execPath,
    [cli, '--mainline', top, '--selected', top, '--commit', top],
    { cwd: root, encoding: 'utf8' },
  )
  expect(mixed.status).toBe(2)
  expect(mixed.stdout).toBe('')
})

it('rejects a moved main ref before publishing any points', () => {
  const { root, git, first, second } = repo()
  const clock = Date.prototype.toISOString
  vi.spyOn(Date.prototype, 'toISOString').mockImplementationOnce(function (this: Date) {
    git('update-ref', 'refs/heads/main', first, second)
    return clock.call(this)
  })
  expect(() => evaluateArchitectureMainline(root, second, [second])).toThrow(/采集期间/)
  expect(git('rev-parse', 'main')).toBe(first)
})
