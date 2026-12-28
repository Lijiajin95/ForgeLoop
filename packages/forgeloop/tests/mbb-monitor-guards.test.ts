import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import {
  architectureSyncStatus,
  claimArchitectureWrite,
  queueArchitectureSync,
  libraryStamp,
  type ArchitectureSyncStatus,
} from '../src/records/architecture-mainline.js'
import {
  architectureWriter,
  currentMainline,
  failureStatus,
  mainlineInputs,
  MainlineMonitor,
} from '../src/runtime/architecture-mainline.js'
import * as workspace from '../src/runtime/workspace.js'

const project = 'monitor-guards'
const tip = 'a'.repeat(40)
const sha = (char: string) => char.repeat(40)

let root = ''
let repo: Repository

function config() {
  return { project, projectPath: root, recordsRoot: join(root, 'records') }
}

function commandBoundary() {
  const current = { head: tip, contract: true, lsTree: true }
  const worker = vi
    .fn<() => Promise<workspace.CommandResult>>()
    .mockResolvedValue({ code: 0, stdout: '', stderr: '' })
  vi.spyOn(workspace, 'runCommand').mockImplementation((cmd, args) => {
    if (cmd === process.execPath) return worker()
    const response = (stdout: string, code = 0) => Promise.resolve({ stdout, code, stderr: '' })
    if (cmd === 'git') {
      if (args.includes('rev-parse')) return current.head ? response(current.head) : response('', 1)
      if (args.includes('ls-tree'))
        return response(current.lsTree ? 'contract' : '', current.lsTree ? 0 : 1)
      if (args.includes('show'))
        return current.contract && args.some((arg) => arg.startsWith(current.head + ':'))
          ? response('{}')
          : response('', 1)
      if (args.includes('log')) return response(current.head + '\t2026-01-01T00:00:00Z\t')
    }
    throw new Error('Unexpected command')
  })
  return { current, worker }
}

function state() {
  return architectureSyncStatus(repo.architectureP1.db, project)
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'fl-monitor-guard-'))
  mkdirSync(join(root, '.git'))
  repo = new Repository(Database.open(':memory:'))
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  if (root !== '') {
    repo.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    root = ''
  }
})

it('rejects persisted sync status rows whose fields are missing or malformed', () => {
  const memory = new DatabaseSync(':memory:')
  try {
    expect(architectureSyncStatus(memory, project)).toBeUndefined()
  } finally {
    memory.close()
  }
  const db = repo.architectureP1.db
  expect(architectureSyncStatus(db, project)).toBeUndefined()
  db.prepare('INSERT INTO architecture_mainline_sync(project,status_json) VALUES(?,?)').run(
    project,
    null,
  )
  expect(architectureSyncStatus(db, project)).toBeUndefined()
  const updatedAt = '2030-01-01T00:00:00.000Z'
  const malformed = [
    '[]',
    '{}',
    JSON.stringify({ head: 'short', state: 'ready', total: 1, complete: 1, updatedAt }),
    JSON.stringify({ head: sha('a'), state: 'done', total: 1, complete: 1, updatedAt }),
    JSON.stringify({ head: sha('a'), state: 'ready', total: '1', complete: 1, updatedAt }),
    JSON.stringify({ head: sha('a'), state: 'ready', total: 1, complete: 1 }),
  ]
  for (const raw of malformed) {
    db.prepare('UPDATE architecture_mainline_sync SET status_json=? WHERE project=?').run(
      raw,
      project,
    )
    expect(architectureSyncStatus(db, project)).toBeUndefined()
  }
  const valid: ArchitectureSyncStatus = {
    head: sha('a'),
    state: 'ready',
    total: 2,
    complete: 1,
    updatedAt,
    attempts: 1,
  }
  db.prepare('UPDATE architecture_mainline_sync SET status_json=? WHERE project=?').run(
    JSON.stringify(valid),
    project,
  )
  expect(architectureSyncStatus(db, project)).toEqual(valid)
})

it('queues sync updates only once the previous write lease expires', () => {
  const db = repo.architectureP1.db
  const first: ArchitectureSyncStatus = {
    head: sha('a'),
    state: 'queued',
    total: 2,
    complete: 0,
    updatedAt: '2030-01-01T00:00:00.000Z',
  }
  const second: ArchitectureSyncStatus = {
    ...first,
    state: 'failed',
    complete: 1,
    updatedAt: '2030-01-01T00:01:00.000Z',
  }
  expect(queueArchitectureSync(db, project, first)).toBe(true)
  db.prepare('UPDATE architecture_mainline_sync SET owner=?,expires_ms=? WHERE project=?').run(
    'holder',
    Date.now() + 60000,
    project,
  )
  expect(queueArchitectureSync(db, project, second)).toBe(false)
  expect(state()).toEqual(first)
  db.prepare('UPDATE architecture_mainline_sync SET expires_ms=? WHERE project=?').run(
    Date.now() - 1,
    project,
  )
  expect(queueArchitectureSync(db, project, second)).toBe(true)
  expect(state()).toEqual(second)
})

it('renews a write lease with running progress and releases only its own ownership', () => {
  vi.useFakeTimers()
  const start = Date.parse('2030-05-01T00:00:00.000Z')
  vi.setSystemTime(start)
  const db = repo.architectureP1.db
  const lease = claimArchitectureWrite(db, project)
  if (lease === undefined) throw new Error('expected write lease')
  try {
    expect(claimArchitectureWrite(db, project)).toBeUndefined()
    const startedAt = new Date(start).toISOString()
    lease.guard({
      head: sha('b'),
      state: 'scan',
      total: 4,
      complete: 1,
      updatedAt: startedAt,
      startedAt,
    })
    vi.setSystemTime(start + 4500)
    lease.renew()
    const renewed = state()
    expect(renewed).toMatchObject({
      head: sha('b'),
      state: 'scan',
      total: 4,
      complete: 1,
      updatedAt: new Date(start + 4500).toISOString(),
      elapsedMs: 4500,
    })
    const row = db
      .prepare('SELECT expires_ms FROM architecture_mainline_sync WHERE project=?')
      .get(project)
    expect(row?.['expires_ms']).toBe(start + 4500 + 120000)
    lease.release()
    const released = db
      .prepare('SELECT owner,expires_ms FROM architecture_mainline_sync WHERE project=?')
      .get(project)
    expect(released).toMatchObject({ owner: '', expires_ms: 0 })
    expect(state()).toEqual(renewed)
    const next = claimArchitectureWrite(db, project)
    if (next === undefined) throw new Error('expected replacement lease')
    vi.setSystemTime(start + 5000)
    next.renew()
    const extended = db
      .prepare('SELECT owner,expires_ms FROM architecture_mainline_sync WHERE project=?')
      .get(project)
    expect(extended?.['expires_ms']).toBe(start + 5000 + 120000)
    expect(state()).toEqual(renewed)
    next.release()
  } finally {
    lease.release()
  }
})

it('caps failure retry backoff and records bounded redacted failure details', () => {
  vi.useFakeTimers()
  const now = Date.parse('2030-06-01T12:00:00.000Z')
  vi.setSystemTime(now)
  const base: ArchitectureSyncStatus = {
    head: sha('c'),
    state: 'publish',
    total: 3,
    complete: 1,
    updatedAt: '2030-05-01T00:00:00.000Z',
    lastSuccessAt: '2030-04-01T00:00:00.000Z',
  }
  const first = failureStatus(
    { ...base, startedAt: new Date(now - 1500).toISOString() },
    new Error('token=secret ' + 'x'.repeat(500)),
  )
  expect(first).toMatchObject({
    state: 'failed',
    head: sha('c'),
    total: 3,
    complete: 1,
    attempts: 1,
    elapsedMs: 1500,
    lastSuccessAt: '2030-04-01T00:00:00.000Z',
    updatedAt: new Date(now).toISOString(),
    nextAt: new Date(now + 60000).toISOString(),
  })
  expect(first.error).toHaveLength(380)
  expect(first.error).toContain('token=[REDACTED]')
  expect(first.error).not.toContain('secret')
  const future = failureStatus(
    { ...base, startedAt: new Date(now + 5000).toISOString() },
    new Error('future start'),
  )
  expect(future.elapsedMs).toBe(0)
  const noStart = failureStatus(base, new Error('plain'))
  expect(noStart.elapsedMs).toBeUndefined()
  expect(noStart.attempts).toBe(1)
  expect(noStart.nextAt).toBe(new Date(now + 60000).toISOString())
  const sixth = failureStatus({ ...first, attempts: 5 }, new Error('sixth'))
  expect(sixth.attempts).toBe(6)
  expect(sixth.nextAt).toBe(new Date(now + 32 * 60000).toISOString())
  const capped = failureStatus({ ...sixth, attempts: 6 }, new Error('capped'))
  expect(capped.attempts).toBe(7)
  expect(capped.nextAt).toBe(new Date(now + 60 * 60000).toISOString())
  const huge = failureStatus({ ...capped, attempts: 100 }, new Error('huge'))
  expect(huge.attempts).toBe(101)
  expect(huge.nextAt).toBe(new Date(now + 60 * 60000).toISOString())
})

it('retries a rejected check on a single interval and never restarts a stopped monitor', async () => {
  vi.useFakeTimers()
  const watcher = new MainlineMonitor(repo, config())
  const check = vi
    .spyOn(watcher, 'check')
    .mockRejectedValue(new Error('tracking temporarily unavailable'))
  expect(watcher.start()).toBe(watcher)
  expect(check).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(1)
  expect(watcher.start()).toBe(watcher)
  expect(check).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(1)
  await vi.advanceTimersByTimeAsync(29999)
  expect(check).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(check).toHaveBeenCalledTimes(2)
  await watcher.stop()
  expect(vi.getTimerCount()).toBe(0)
  await vi.advanceTimersByTimeAsync(60000)
  expect(check).toHaveBeenCalledTimes(2)
  expect(watcher.start()).toBe(watcher)
  expect(check).toHaveBeenCalledTimes(2)
  expect(vi.getTimerCount()).toBe(0)
})

it('coalesces concurrent checks and discards an in-flight poll after stop', async () => {
  commandBoundary()
  const watcher = new MainlineMonitor(repo, config())
  const now = Date.now()
  const first = watcher.check(now)
  const second = watcher.check(now + 1000)
  expect(second).toBe(first)
  await first
  expect(state()).toMatchObject({ head: tip, state: 'queued', total: 1, complete: 0 })
  const before = state()
  const stopped = new MainlineMonitor(repo, config())
  const pending = stopped.check(now + 2000)
  await stopped.stop()
  await pending
  expect(state()).toEqual(before)
  await stopped.check(now + 3000)
  expect(state()).toEqual(before)
  expect(stopped.start()).toBe(stopped)
  await stopped.check(now + 4000)
  expect(state()).toEqual(before)
  await watcher.stop()
})

it('accumulates failed contract reads and honors retry deadlines through the monitor', async () => {
  const { current } = commandBoundary()
  const watcher = new MainlineMonitor(repo, config())
  const start = Date.now()
  await watcher.check(start)
  expect(state()).toMatchObject({ head: tip, state: 'queued', total: 1, complete: 0 })
  const broken = sha('b')
  current.head = broken
  current.contract = false
  await watcher.check(start + 1000)
  expect(state()).toMatchObject({
    head: broken,
    state: 'failed',
    attempts: 1,
    total: 0,
    complete: 0,
  })
  const failureOne = state()
  if (failureOne?.nextAt === undefined) throw new Error('expected retry deadline')
  expect(failureOne.error).toContain('无法读取主线架构契约或第一父链')
  expect(Date.parse(failureOne.nextAt) - Date.parse(failureOne.updatedAt)).toBe(60000)
  await watcher.check(Date.parse(failureOne.nextAt) - 1)
  expect(state()).toEqual(failureOne)
  await watcher.check(Date.parse(failureOne.nextAt))
  const failureTwo = state()
  if (failureTwo?.nextAt === undefined) throw new Error('expected retry deadline')
  expect(failureTwo).toMatchObject({ head: broken, state: 'failed', attempts: 2 })
  expect(Date.parse(failureTwo.nextAt) - Date.parse(failureTwo.updatedAt)).toBe(120000)
  await watcher.stop()
})

it('records a failed sync when the mainline contract tree cannot be read', async () => {
  const { current } = commandBoundary()
  current.lsTree = false
  const watcher = new MainlineMonitor(repo, config())
  const now = Date.parse('2030-02-01T00:00:00.000Z')

  await watcher.check(now)
  expect(state()).toMatchObject({
    head: tip,
    state: 'failed',
    attempts: 1,
    error: '无法读取主线契约',
  })
  await watcher.stop()
})

it('keeps the last success time when the mainline advances and queues the new head', async () => {
  const { current, worker } = commandBoundary()
  const previous: ArchitectureSyncStatus = {
    head: sha('c'),
    state: 'ready',
    total: 1,
    complete: 1,
    updatedAt: '2030-01-01T00:00:00.000Z',
    lastSuccessAt: '2029-12-31T00:00:00.000Z',
  }
  queueArchitectureSync(repo.architectureP1.db, project, previous)

  const now = Date.parse('2030-01-02T00:00:00.000Z')
  const watcher = new MainlineMonitor(repo, config())
  await watcher.check(now)
  expect(current.head).toBe(tip)
  expect(state()).toMatchObject({
    head: tip,
    state: 'queued',
    total: 1,
    complete: 0,
    lastSuccessAt: previous.lastSuccessAt,
    updatedAt: new Date(now).toISOString(),
  })
  expect(worker).not.toHaveBeenCalled()
  await watcher.stop()
})

it('leaves unsupported paths without a Git directory untouched', async () => {
  const unsupported = mkdtempSync(join(tmpdir(), 'fl-monitor-no-git-'))
  try {
    const watcher = new MainlineMonitor(repo, {
      project,
      projectPath: unsupported,
      recordsRoot: join(unsupported, 'records'),
    })
    await watcher.check(Date.now())
    expect(state()).toBeUndefined()
    await watcher.stop()
  } finally {
    rmSync(unsupported, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

it('rejects invalid heads, ignores malformed status rows, and ignores repositories without main', async () => {
  const { current } = commandBoundary()
  expect(await currentMainline(root)).toBe(tip)
  await expect(mainlineInputs(repo, config(), 'not-a-sha')).rejects.toThrow('主线提交身份无效')
  await expect(mainlineInputs(repo, config(), sha('f'))).rejects.toThrow(
    '无法读取主线架构契约或第一父链',
  )
  const db = repo.architectureP1.db
  db.prepare('INSERT INTO architecture_mainline_sync(project,status_json) VALUES(?,?)').run(
    project,
    JSON.stringify({
      head: 'bad',
      state: 'ready',
      total: 1,
      complete: 1,
      updatedAt: '2030-01-01T00:00:00.000Z',
    }),
  )
  const watcher = new MainlineMonitor(repo, config())
  const now = Date.now()
  await watcher.check(now)
  expect(state()).toMatchObject({ head: tip, state: 'queued', total: 1, complete: 0 })
  await watcher.stop()
  current.head = ''
  db.prepare('DELETE FROM architecture_mainline_sync WHERE project=?').run(project)
  expect(await currentMainline(root)).toBeUndefined()
  const watcherWithoutMain = new MainlineMonitor(repo, config())
  await watcherWithoutMain.check(now + 1000)
  expect(state()).toBeUndefined()
  await watcherWithoutMain.stop()
})

it('respects the library cutoff independently for version, confirmation and missing records', () => {
  const db = repo.architectureP1.db
  const before = '2026-01-01T00:00:00Z'
  const version = '2026-01-02T00:00:00Z'
  const confirmation = '2026-01-03T00:00:00Z'
  const initial = libraryStamp(db, project)
  repo.libraryStore.insertVersion({
    id: 'rule',
    version: 1,
    domain: 'rule',
    status: 'draft',
    bodySha256: 'a'.repeat(64),
    bytes: 3,
    path: 'rule.md',
    changeReason: 'new requirement',
    changedBy: 'fixture',
    triggerReq: '',
    createdAt: version,
  })
  const draft = libraryStamp(db, project)
  expect(draft.at(before)).toBe(initial.at(before))
  expect(draft.at(version)).not.toBe(initial.at(version))
  db.prepare(
    `INSERT INTO library_entries
    (id,path,title,status,topics_json,summary,source,sha256,bytes,declared_at,synced_at,confirmed_version,confirmed_at)
    VALUES('rule','rule.md','Rule','confirmed','[]','test','fixture',?,3,?,?,1,?)`,
  ).run('a'.repeat(64), version, confirmation, confirmation)
  const confirmed = libraryStamp(db, project)
  expect(confirmed.at(version)).toBe(draft.at(version))
  expect(confirmed.at(confirmation)).not.toBe(draft.at(confirmation))
  db.exec("UPDATE library_entries SET missing=1 WHERE id='rule'")
  const missing = libraryStamp(db, project)
  expect(missing.all).not.toBe(confirmed.all)
  expect(missing.at(before)).not.toBe(confirmed.at(before))
})

it('renews an active writer and stops heartbeats after it loses ownership', () => {
  vi.useFakeTimers()
  const db = repo.architectureP1.db
  const lease = architectureWriter(repo, project)
  if (!lease) throw new Error('expected lease')
  const now = new Date().toISOString()
  lease.guard({
    state: 'scan',
    head: sha('a'),
    total: 1,
    complete: 0,
    startedAt: now,
    updatedAt: now,
  })
  vi.advanceTimersByTime(30000)
  expect(state()).toMatchObject({ state: 'scan', elapsedMs: 30000 })
  db.prepare('UPDATE architecture_mainline_sync SET expires_ms=0 WHERE project=?').run(project)
  const next = claimArchitectureWrite(db, project)
  if (!next) throw new Error('expected successor')
  vi.advanceTimersByTime(30000)
  expect(vi.getTimerCount()).toBe(0)
  lease.release()
  expect(claimArchitectureWrite(db, project)).toBeUndefined()
  next.release()
})

it('does not count a worker exit without a ready receipt as success', async () => {
  commandBoundary()
  const watcher = new MainlineMonitor(repo, config())
  const now = Date.now()
  try {
    await watcher.check(now)
    await watcher.check(now + 60000)
    expect(state()).toMatchObject({
      head: tip,
      state: 'failed',
      error: '后台架构采集未完成',
      attempts: 1,
    })
  } finally {
    await watcher.stop()
  }
})

it('rejects malformed Git history and noncontiguous parent links before queuing work', async () => {
  const run = vi.spyOn(workspace, 'runCommand')
  const head = sha('a')
  const options = config()
  run.mockResolvedValue({ code: 0, stdout: 'bad hash', stderr: '' })
  await expect(currentMainline(root)).rejects.toThrow('无法读取主线提交')
  const line = head + '\t2026-01-01T00:00:00Z\t'
  for (const bad of ['truncated', head + '\tunknown\t', line + 'invalid']) {
    run.mockResolvedValue({ code: 0, stdout: bad, stderr: '' })
    await expect(mainlineInputs(repo, options, head)).rejects.toThrow('主线提交信息不完整')
  }
  run.mockResolvedValue({
    code: 0,
    stdout: line + sha('b') + '\n' + sha('c') + '\t2026-01-01T00:00:00Z\t',
    stderr: '',
  })
  await expect(mainlineInputs(repo, options, head)).rejects.toThrow('主线提交不连续')
  expect(state()).toBeUndefined()
})

it('cancels an active worker without writing a spurious failure or ready receipt', async () => {
  const { worker } = commandBoundary()
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<workspace.CommandResult>()
  worker.mockImplementation(() => {
    entered.resolve()
    return release.promise
  })
  const watcher = new MainlineMonitor(repo, config())
  const now = Date.now()
  await watcher.check(now)
  const pending = watcher.check(now + 60000)
  await Promise.race([
    entered.promise,
    pending.then(() => {
      throw new Error('worker was not launched')
    }),
  ])
  const stopped = watcher.stop()
  release.resolve({ code: 1, stdout: '', stderr: 'interrupted' })
  await stopped
  expect(state()).toMatchObject({ head: tip, state: 'queued', complete: 0, total: 1 })
})

it('can stop after a pending check loses its database connection', async () => {
  const watcher = new MainlineMonitor(repo, config())
  repo.close()
  const pending = watcher.check()
  await Promise.all([
    expect(pending).rejects.toThrow(),
    expect(watcher.stop()).resolves.toBeUndefined(),
  ])
  await expect(watcher.check()).resolves.toBeUndefined()
})
