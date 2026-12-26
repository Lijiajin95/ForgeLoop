import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { beforeEach, afterEach, it, expect } from 'vitest'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import {
  architectureSyncStatus,
  claimArchitectureWrite,
  missingMainline,
} from '../src/records/architecture-mainline.js'
import { syncArchitectureMainline } from '../src/runtime/architecture-collector.js'
import { mainlineInputs, MainlineMonitor } from '../src/runtime/architecture-mainline.js'
import { architectureP1View } from '../src/runtime/architecture-p1-view.js'
import { evaluateArchitecture } from '../src/runtime/architecture-evaluation.js'
import { ReliabilityDashboard } from '../src/runtime/reliability.js'

let root: string
let repo: Repository
const project = 'example'
function config() {
  return { project, projectPath: root, recordsRoot: join(root, 'records') }
}
function git(...args: string[]) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim()
}
const source = 'packages/forgeloop/src'
function commit(name: string, body: string) {
  writeFileSync(join(root, source, name + '.ts'), body + '\n')
  git('add', source, 'contracts', 'packages/forgeloop/package.json')
  git('commit', '-qm', name)
  return git('rev-parse', 'HEAD')
}
function setup() {
  const first = commit('one', 'export function one(){return 1}')
  const second = commit('two', "export {one} from './one.js'")
  const tip = commit('three', 'export function three(){return 3}')
  return [first, second, tip] as const
}
function sync(head: string) {
  return syncArchitectureMainline(repo, config(), head, new AbortController().signal)
}
function state() {
  return architectureSyncStatus(repo.architectureP1.db, project)
}
function points() {
  return repo.architectureMetrics.history(project).map((p) => p.commit)
}
function version(id: string) {
  return repo.architectureP1.snapshot(project, id)?.generatedAt
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'fl-mainline-'))
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'fixture')
  git('config', 'user.email', 'fixture@example.test')
  mkdirSync(join(root, 'contracts'))
  mkdirSync(join(root, source), { recursive: true })
  writeFileSync(
    join(root, 'contracts/architecture.json'),
    JSON.stringify({
      schema_version: 3,
      runtime: { package: 'packages/forgeloop' },
      layers: [{ name: 'entry', path: source, may_import: [] }],
    }),
  )
  writeFileSync(join(root, 'packages/forgeloop/package.json'), '{}')
  repo = new Repository(
    Database.open(join(config().recordsRoot, 'projects', project, 'records.sqlite')),
  )
})
afterEach(() => {
  repo.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
})

it('builds a contiguous chain, reuses complete points and repairs missing details on the next audit', async () => {
  const ids = setup()
  const [first, second, tip] = ids
  await sync(tip)
  expect(points()).toEqual(ids)
  expect(state()).toMatchObject({ state: 'ready', head: tip, total: 3, complete: 3, cacheHits: 0 })
  for (const id of ids) {
    const point = architectureP1View(repo, project, id)
    expect(point?.head).toBe(id)
    expect(point?.windows).toHaveLength(7)
    expect(point?.functions.length).toBeGreaterThan(0)
  }
  const dates = ids.map(version)
  const cached = await evaluateArchitecture(repo, config(), tip)
  expect(cached.ok).toBe(true)
  expect(version(tip)).toBe(dates[2])
  await sync(tip)
  expect(ids.map(version)).toEqual(dates)
  const db = repo.architectureP1.db
  const inputs = await mainlineInputs(repo, config(), tip)
  expect(missingMainline(db, project, inputs.points)).toEqual([])
  db.prepare(
    "UPDATE architecture_commit_points SET payload_json = json_set(payload_json, '$.commit', ?) WHERE project = ? AND commit_sha = ?",
  ).run(first, project, second)
  expect(missingMainline(db, project, inputs.points)).toEqual(
    inputs.points.filter(({ sha }) => sha === second),
  )
  db.prepare('delete from architecture_function_complexity where project=? and commit_sha=?').run(
    project,
    second,
  )
  db.prepare('delete from architecture_commit_points where project=? and commit_sha=?').run(
    project,
    second,
  )
  db.prepare(
    "insert into architecture_semantic_reviews (project,commit_sha,entry_id,entry_version,body_sha256,original_path,candidate_digest,action,target_path,capability,component,reason,actor,source,reviewed_at) values(?,?,'r',1,'test','f','digest','reject','f','','','test','web-session:test','architecture-mapping-review','2099-01-01')",
  ).run(project, first)
  await sync(tip)
  expect(version(first)).toBe(dates[0])
  expect(version(second)).not.toBe(dates[1])
  expect(points()).toEqual(ids)
  expect(repo.architectureP1.functions(project, second)).toHaveLength(1)
  expect(db.prepare('select count(*) n from architecture_semantic_reviews').get()?.['n']).toBe(1)
  expect(state()?.cacheHits).toBeGreaterThan(0)
  const dashboard = new ReliabilityDashboard({
    repository: repo,
    project,
    projectPath: root,
    now: () => new Date(),
    currentHead: () => Promise.resolve(tip),
  })
  const view = await dashboard.report('all')
  expect(view.history.architectureSync).toMatchObject({ head: tip, complete: 3 })
}, 60000)

it('coalesces rapid advances, follows the pinned main branch and retries after a stopped collector', async () => {
  const [one, two, tip] = setup()
  const watcher = new MainlineMonitor(repo, config())
  const now = Date.now()
  await watcher.check(now)
  expect(state()).toMatchObject({ state: 'queued', total: 3, complete: 0, head: tip })
  const next = commit('four', 'export const four=4')
  await watcher.check(now + 20000)
  await watcher.check(now + 65000)
  expect(points()).toEqual([])
  expect(state()).toMatchObject({ head: next, state: 'queued' })
  git('switch', '-qc', 'feature')
  const branch = commit('feature', 'export const local=1')
  const resumed = new MainlineMonitor(repo, config())
  await resumed.check(now + 82000)
  expect(state()).toMatchObject({ head: next, state: 'ready', complete: 4, total: 4 })
  expect(points()).toEqual([one, two, tip, next])
  expect(points()).not.toContain(branch)
  const date = version(next)
  await resumed.check(now + 180000)
  expect(version(next)).toBe(date)
  await resumed.stop()
  await watcher.stop()
}, 60000)

it('allows one writer, keeps the last good history on failure and recovers from an invalid tip', async () => {
  const [one, two, tip] = setup()
  await sync(tip)
  const db = repo.architectureP1.db
  const lease = claimArchitectureWrite(db, project)
  expect(lease).toBeDefined()
  try {
    expect((await evaluateArchitecture(repo, config(), tip)).code).toBe('busy')
    await expect(sync(tip)).rejects.toThrow(/评估/)
  } finally {
    lease?.release()
  }
  const last = state()?.lastSuccessAt
  const broken = commit('four', "import './absent.js'")
  await expect(sync(broken)).rejects.toThrow()
  expect(points()).toEqual([one, two, tip])
  expect(state()).toMatchObject({ state: 'failed', head: broken, lastSuccessAt: last })
  expect(state()?.nextAt).toBeTruthy()
  expect(repo.architectureP1.snapshot(project, broken)).toBeNull()
  git('switch', '-qc', 'replacement', tip)
  const valid = commit('five', 'export const ok=1')
  git('branch', '-f', 'main', valid)
  await expect(sync(broken)).rejects.toThrow(/主线/)
  await sync(valid)
  expect(points()).toEqual([one, two, tip, valid])
  expect(state()).toMatchObject({ state: 'ready', complete: 4 })
  expect(version(one)).toBeTruthy()
}, 60000)

it('does not count a partial window or a missing semantic record as a successful point', async () => {
  const ids = setup()
  await sync(ids[2])
  const db = repo.architectureP1.db
  db.prepare(
    "DELETE FROM architecture_weighted_propagation WHERE project=? AND commit_sha=? AND window_key='last-10-commits'",
  ).run(project, ids[0])
  db.prepare('DELETE FROM architecture_semantic_mappings WHERE project=? AND commit_sha=?').run(
    project,
    ids[1],
  )
  const watcher = new MainlineMonitor(repo, config())
  const start = Date.now()
  await watcher.check(start)
  expect(state()).toMatchObject({ state: 'queued', total: 3, complete: 1 })
  await watcher.check(start + 60010)
  expect(state()).toMatchObject({ state: 'ready', total: 3, complete: 3 })
  expect(repo.architectureP1.semanticMapping(project, ids[1])).toBeTruthy()
  expect(repo.architectureP1.weightedPropagation(project, ids[0], 'last-10-commits')).toBeTruthy()
  await watcher.stop()
}, 60000)

it('honors retry deadlines and restores the last complete set after a stopped writer', async () => {
  const [one] = setup()
  const watcher = new MainlineMonitor(repo, config())
  const time = Date.now()
  const bad = commit('broken', "export {other} from './absent.js'")
  await watcher.check(time)
  await watcher.check(time + 61000)
  const failed = state()
  expect(failed).toMatchObject({ state: 'failed', head: bad })
  await watcher.check(Date.parse(failed?.nextAt ?? '') - 1)
  expect(state()).toEqual(failed)
  const db = repo.architectureP1.db
  db.prepare(
    "update architecture_mainline_sync set owner='orphan',expires_ms=1,status_json=json_set(status_json,'$.state','history') where project=?",
  ).run(project)
  git('switch', '-qc', 'unrelated')
  git('branch', '-f', 'main', one)
  await watcher.check(time + 190000)
  await watcher.check(time + 261000)
  expect(points()).toEqual([one])
  expect(state()).toMatchObject({ state: 'ready', head: one, complete: 1 })
  await watcher.stop()
}, 60000)

it('chooses the actual mainline tip over an unrelated later timestamp, retaining independent data', async () => {
  const [one, , tip] = setup()
  await sync(tip)
  repo.architectureP1.replaceSnapshot({
    project,
    commit: 'f'.repeat(40),
    algorithmVersion: 'archived',
    generatedAt: '2099-01-01',
    payload: { commit: 'f'.repeat(40), committedAt: '2099-01-01', parent: null },
  })
  expect(architectureP1View(repo, project)?.head).toBe(tip)
  expect(architectureP1View(repo, project, one)?.series).toHaveLength(1)
  expect(repo.architectureP1.snapshot(project, 'f'.repeat(40))).not.toBeNull()
})

it('audits compressed window bodies when due and repairs only the damaged points and tip', async () => {
  const [first, second, tip] = setup()
  await sync(tip)
  const period = 86_400_000
  const started = Date.parse(state()?.lastSuccessAt ?? '')
  expect(Number.isFinite(started)).toBe(true)
  const watcher = new MainlineMonitor(repo, config())
  try {
    await watcher.check(started + 30_000)
    expect(state()).toMatchObject({ head: tip, state: 'ready', complete: 3 })
    const next = commit('four', 'export const four=4')
    await watcher.check(started + 90_000)
    await watcher.check(started + 150_001)
    expect(state()).toMatchObject({ head: next, state: 'ready', complete: 4 })

    const db = repo.architectureP1.db
    const otherWindow = repo.architectureP1
      .evolutionWindows(project, first)
      .find(({ windowKey }) => windowKey === 'last-10-commits')
    if (otherWindow === undefined) throw new Error('missing comparison window')
    const wrongBody = JSON.stringify({
      deflateV1: deflateSync(JSON.stringify(otherWindow.payload)).toString('base64'),
    })
    db.prepare(
      'UPDATE architecture_evolution_windows SET payload_json=? WHERE project=? AND commit_sha=? AND window_key=?',
    ).run(wrongBody, project, first, 'last-30-days')
    db.prepare(
      'UPDATE architecture_weighted_propagation SET payload_json=? WHERE project=? AND commit_sha=? AND window_key=?',
    ).run(JSON.stringify({ deflateV1: 'AAAA' }), project, second, 'last-30-days')

    await watcher.check(started + 180_001)
    expect(state()).toMatchObject({ head: next, state: 'ready', complete: 4 })
    expect(() => repo.architectureP1.weightedPropagation(project, second, 'last-30-days')).toThrow(
      '架构窗口记录损坏',
    )
    const before = [first, second, tip, next].map(version)

    await watcher.check(started + period)
    expect(state()).toMatchObject({ head: next, state: 'queued' })
    await watcher.check(started + period + 60_001)
    expect(state()).toMatchObject({ head: next, state: 'ready', total: 4, complete: 4 })
    expect(version(first)).not.toBe(before[0])
    expect(version(second)).not.toBe(before[1])
    expect(version(tip)).toBe(before[2])
    expect(version(next)).not.toBe(before[3])
    expect(repo.architectureP1.weightedPropagation(project, second, 'last-30-days')).toMatchObject({
      window: { cutoff: second, spec: { kind: 'days', days: 30 } },
    })
    expect(
      repo.architectureP1
        .evolutionWindows(project, first)
        .find(({ windowKey }) => windowKey === 'last-30-days')?.payload,
    ).toMatchObject({ window: { cutoff: first, spec: { kind: 'days', days: 30 } } })
  } finally {
    await watcher.stop()
  }
}, 60000)

it('rolls back the entire combined publication on a late write error, then adds all queued points in one run', async () => {
  const [one, two, tip] = setup()
  await sync(tip)
  const old = version(tip)
  const db = repo.architectureP1.db
  db.exec(
    "CREATE TRIGGER interrupt_publish BEFORE UPDATE OF status_json ON architecture_mainline_sync WHEN json_extract(NEW.status_json,'$.state')='ready' BEGIN SELECT RAISE(ABORT,'reject completion'); END;",
  )
  const middle = commit('four', 'export function four(){return 4}')
  const end = commit('five', 'export const five=5')
  await expect(sync(end)).rejects.toThrow('reject completion')
  expect(points()).toEqual([one, two, tip])
  expect(version(tip)).toBe(old)
  expect(version(middle)).toBeUndefined()
  expect(repo.architectureP1.functions(project, middle)).toEqual([])
  expect(state()?.state).toBe('failed')
  db.exec('DROP TRIGGER interrupt_publish')
  await sync(end)
  expect(points()).toEqual([one, two, tip, middle, end])
  expect(version(tip)).toBe(old)
  expect(
    repo.architectureP1
      .functions(project, middle)
      .map((item) => item.name)
      .sort(),
  ).toEqual(['four', 'one', 'three'])
  expect(state()?.complete).toBe(5)
}, 60000)

it('invalidates the whole method scope after a policy change', async () => {
  const [one, , tip] = setup()
  await sync(tip)
  const old = version(one)
  writeFileSync(
    join(root, 'contracts/architecture.json'),
    JSON.stringify({
      schema_version: 3,
      runtime: { package: 'packages/forgeloop' },
      layers: [{ name: 'service', path: source, may_import: [] }],
    }),
  )
  const current = commit('four', 'export const four=4')
  await sync(current)
  expect(version(one)).not.toBe(old)
  expect(repo.architectureP1.files(project, one)[0]).toMatchObject({ layer: 'service' })
  expect(state()).toMatchObject({ state: 'ready', cacheHits: 0, complete: 4 })
}, 60000)

it('prevents an expired writer from committing or releasing its successor and ignores a stopped monitor', async () => {
  const db = repo.architectureP1.db
  const lease = claimArchitectureWrite(db, project)
  expect(lease).toBeTruthy()
  db.prepare('update architecture_mainline_sync set expires_ms=1 where project=?').run(project)
  const next = claimArchitectureWrite(db, project)
  expect(next).toBeTruthy()
  const auditing = {
    head: 'a'.repeat(40),
    state: 'queued',
    total: 90,
    complete: 0,
    updatedAt: new Date().toISOString(),
    auditWindows: true,
  } as const
  next?.guard(auditing)
  expect(() =>
    lease?.guard({ ...auditing, state: 'ready', complete: 90, auditWindows: undefined }),
  ).toThrow('写入权已失效')
  expect(state()).toEqual(auditing)
  lease?.release()
  expect(claimArchitectureWrite(db, project)).toBeUndefined()
  next?.release()
  const watcher = new MainlineMonitor(repo, config())
  await watcher.stop()
  await watcher.check()
  expect(state()).toEqual(auditing)
})

it('does not schedule unsupported repositories and stops its timer cleanly', async () => {
  git('commit', '-qm', 'empty', '--allow-empty')
  const watcher = new MainlineMonitor(repo, config()).start()
  await watcher.check()
  expect(state()).toBeUndefined()
  await watcher.stop()
})
