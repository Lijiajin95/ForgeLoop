import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import * as workspace from '../src/runtime/workspace.js'
import { syncArchitectureMainline } from '../src/runtime/architecture-collector.js'
import { MainlineMonitor, scanPath, historyPath } from '../src/runtime/architecture-mainline.js'
import {
  architectureSyncStatus,
  claimArchitectureWrite,
  queueArchitectureSync,
} from '../src/records/architecture-mainline.js'
import { appendReview } from '../src/records/architecture-semantic-reviews.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { recordOf, requireValue } from './support/runtime.js'
import { collectArchitectureP1 } from '../../../scripts/ts/architecture-p1.ts'
import { ArchitectureP1Store } from '../src/records/architecture-p1.js'

const cliPath = fileURLToPath(new URL('../../../scripts/ts/architecture-p1.ts', import.meta.url))
const workerPath = fileURLToPath(new URL('../lib/cli/architecture-sync.js', import.meta.url))
const src = 'packages/forgeloop/src'
const project = 'sample'
let root: string

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true, maxRetries: 10 })
})

it('rejects incomplete worker receipts without publishing even the first valid point', async () => {
  const { base, complex, fix, ref } = fixture()
  const config = { project, projectPath: root, recordsRoot: join(root, 'records') }
  const repo = new Repository(Database.open(':memory:'))
  const original = workspace.runCommand
  const selected = [base, complex, fix, ref].join(',')
  const scan = await original(
    process.execPath,
    [scanPath, '--mainline', ref, '--selected', selected],
    root,
  )
  expect(scan.code, scan.stderr).toBe(0)
  const raw: unknown = JSON.parse(scan.stdout)
  if (!Array.isArray(raw)) throw new Error('Missing observations')
  const points = raw.map((row: unknown) => recordOf(row, 'point'))
  const last = recordOf(points[3], 'last')
  const batches = last['observationBatches']
  if (!Array.isArray(batches) || !batches.length) throw new Error('No observation batch')
  let result = scan
  let summary: unknown = {}
  vi.spyOn(workspace, 'runCommand').mockImplementation((bin, args, cwd, options) => {
    if (args[0] === scanPath) return Promise.resolve(result)
    if (args[0] === historyPath)
      return Promise.resolve({ code: 0, stdout: JSON.stringify(summary), stderr: '' })
    return original(bin, args, cwd, options)
  })
  const run = () => syncArchitectureMainline(repo, config, ref, new AbortController().signal)
  const replaced = (delta: Record<string, unknown>) =>
    JSON.stringify([...points.slice(0, 3), { ...last, ...delta }])
  try {
    result = { code: 2, stdout: '', stderr: 'scan failed\nprivate details' }
    await expect(run()).rejects.toThrow('scan failed')
    expect(architectureSyncStatus(repo.architectureP1.db, project)?.error).toBe('scan failed')
    for (const [stdout, reason] of [
      ['[]', '基础读数数量'],
      [replaced({ commit: base }), '第一父身份不符'],
      [replaced({ policySha256: 'b'.repeat(64) }), '扫描不完整'],
      [replaced({ libraryGraph: [] }), '缺少依赖图'],
      [
        replaced({ observationBatches: [{ ...recordOf(batches[0], 'batch'), commit: base }] }),
        '观测批次提交不匹配',
      ],
    ] as const) {
      result = { code: 0, stdout, stderr: '' }
      await expect(run()).rejects.toThrow(reason)
      expect(repo.architectureMetrics.history(project)).toEqual([])
    }
    result = scan
    await expect(run()).rejects.toThrow('结果身份不匹配')
    for (const [hits, reads] of [
      [1, 0],
      [2, 1],
      [-1, 1],
      [0, 0],
      [0, null],
      [null, 1],
    ]) {
      summary = { project, ref, cacheHits: { snapshots: hits }, snapshotReads: reads }
      await expect(run()).rejects.toThrow('缓存读数无效')
    }
    summary = { project, ref, cacheHits: { snapshots: 0 }, snapshotReads: 1 }
    git('branch', '-f', 'main', fix)
    await expect(run()).rejects.toThrow('计划提交不符')
    expect(repo.architectureMetrics.history(project)).toEqual([])
  } finally {
    repo.close()
  }
}, 60000)

it('restores a missing ready status from intact data without invoking a background scan', async () => {
  const { ref } = fixture()
  const config = { project, projectPath: root, recordsRoot: join(root, 'records') }
  const db = Database.open(join(config.recordsRoot, 'projects', project, 'records.sqlite'))
  const repo = new Repository(db)
  const sync = () => syncArchitectureMainline(repo, config, ref, new AbortController().signal)
  const monitor = new MainlineMonitor(repo, config)
  try {
    await sync()
    const date = repo.architectureP1.snapshot(project, ref)?.generatedAt
    expect(date).toBeTruthy()
    const status = {
      head: ref,
      updatedAt: new Date().toISOString(),
      total: 4,
      complete: 4,
      state: 'queued',
    } as const
    expect(queueArchitectureSync(db.handle, project, status)).toBe(true)
    await sync()
    expect(architectureSyncStatus(db.handle, project)?.state).toBe('ready')
    expect(queueArchitectureSync(db.handle, project, status)).toBe(true)
    await monitor.check()
    expect(architectureSyncStatus(db.handle, project)).toMatchObject({
      state: 'ready',
      complete: 4,
    })
    await monitor.check(Date.now() + 86400001)
    expect(repo.architectureP1.snapshot(project, ref)?.generatedAt).toBe(date)

    expect(queueArchitectureSync(db.handle, project, { ...status, auditWindows: true })).toBe(true)
    await sync()
    expect(architectureSyncStatus(db.handle, project)).toMatchObject({
      state: 'ready',
      complete: 4,
    })
    expect(architectureSyncStatus(db.handle, project)?.auditWindows).toBeUndefined()
    expect(repo.architectureP1.snapshot(project, ref)?.generatedAt).toBe(date)
  } finally {
    await monitor.stop()
    repo.close()
  }
}, 60000)

it('retries a leased in-process audit without publishing a corrupt repair', async () => {
  const { base, complex, fix, ref } = fixture()
  const config = { project, projectPath: root, recordsRoot: join(root, 'records') }
  const db = Database.open(join(config.recordsRoot, 'projects', project, 'records.sqlite'))
  const repo = new Repository(db)
  const monitor = new MainlineMonitor(repo, config)
  const original = workspace.runCommand
  const now = Date.now()
  const state = () => architectureSyncStatus(db.handle, project)
  const versions = () =>
    [base, complex, fix, ref].map(
      (commit) => repo.architectureP1.snapshot(project, commit)?.generatedAt,
    )
  const damaged = JSON.stringify({ deflateV1: 'AAAA' })
  let corruptStage = true
  let workerCalls = 0
  try {
    await syncArchitectureMainline(repo, config, ref, new AbortController().signal)
    const before = versions()
    db.prepare(
      "UPDATE architecture_weighted_propagation SET payload_json=? WHERE project=? AND commit_sha=? AND window_key='last-30-days'",
    ).run(damaged, project, complex)
    const previous = {
      ...requireValue(state()),
      state: 'queued',
      windowAuditBaseAt: new Date(now - 86_400_001).toISOString(),
      nextAt: new Date(now - 1).toISOString(),
    } as const
    expect(queueArchitectureSync(db.handle, project, previous)).toBe(true)

    vi.spyOn(workspace, 'runCommand').mockImplementation(async (bin, args, cwd, options) => {
      if (args[0] === workerPath) {
        workerCalls += 1
        expect(args.slice(1)).toEqual([project, config.recordsRoot, ref])
        expect(state()).toMatchObject({
          state: workerCalls === 1 ? 'queued' : 'failed',
          complete: workerCalls === 1 ? 0 : 3,
          auditWindows: true,
        })
        try {
          await syncArchitectureMainline(repo, config, ref, new AbortController().signal)
          return { code: 0, stdout: '', stderr: '' }
        } catch (error) {
          return {
            code: 1,
            stdout: '',
            stderr: error instanceof Error ? error.message : String(error),
          }
        }
      }
      const result = await original(bin, args, cwd, options)
      if (corruptStage && args[0] === historyPath && result.code === 0) {
        const stage = new DatabaseSync(requireValue(args[args.indexOf('--db') + 1]))
        try {
          const changed = stage
            .prepare(
              "UPDATE architecture_weighted_propagation SET payload_json=? WHERE project=? AND commit_sha=? AND window_key='last-30-days'",
            )
            .run(damaged, project, complex)
          expect(changed.changes).toBe(1)
        } finally {
          stage.close()
        }
      }
      return result
    })

    const holder = requireValue(claimArchitectureWrite(db.handle, project))
    try {
      await monitor.check(now)
      expect(workerCalls).toBe(0)
      expect(state()).toEqual(previous)
    } finally {
      holder.release()
    }

    await monitor.check(now)
    expect(workerCalls).toBe(1)
    expect(state()).toMatchObject({
      state: 'failed',
      auditWindows: true,
      complete: 3,
      error: '主线发布校验未通过，窗口正文损坏',
    })
    expect(versions()).toEqual(before)
    expect(() => repo.architectureP1.weightedPropagation(project, complex, 'last-30-days')).toThrow(
      '窗口记录损坏',
    )
    corruptStage = false
    await monitor.check(Date.parse(requireValue(state()?.nextAt)) + 1)
    expect(workerCalls).toBe(2)
    expect(state()).toMatchObject({ state: 'ready', complete: 4, total: 4 })
    expect(state()?.auditWindows).toBeUndefined()
    expect(versions().map((date, index) => date !== before[index])).toEqual([
      false,
      true,
      false,
      true,
    ])
    expect(repo.architectureP1.weightedPropagation(project, complex, 'last-30-days')).toMatchObject(
      {
        window: { cutoff: complex, spec: { kind: 'days', days: 30 } },
      },
    )
  } finally {
    await monitor.stop()
    repo.close()
  }
}, 60000)

it.each([
  ['changed main ref', '主线已更新'],
  ['new library review', '需求库或复核证据已更新'],
  ['missing batch timestamp', '主线明细与批次时间不匹配'],
  ['missing window pair', '主线发布校验未通过，缺少完整明细'],
  ['noncontiguous history order', '主线发布校验未通过，缺少完整明细'],
] as const)(
  'rejects a publish after %s without keeping staged rows',
  async (fault, message) => {
    const { ref, fix } = fixture()
    const config = { project, projectPath: root, recordsRoot: join(root, 'records') }
    const repo = new Repository(Database.open(':memory:'))
    if (fault === 'noncontiguous history order') {
      repo.db.handle.exec(
        `CREATE TRIGGER displace_first_point AFTER INSERT ON architecture_commit_points
           WHEN NEW.position=0 BEGIN
             UPDATE architecture_commit_points SET position=9 WHERE project=NEW.project AND commit_sha=NEW.commit_sha;
           END`,
      )
    }
    const original = workspace.runCommand
    vi.spyOn(workspace, 'runCommand').mockImplementation(async (bin, args, cwd, options) => {
      const result = await original(bin, args, cwd, options)
      if (args[0] !== historyPath || result.code !== 0) return result
      if (fault === 'changed main ref') {
        git('branch', '-f', 'main', fix)
      } else if (fault === 'new library review') {
        appendReview(
          repo.db.handle,
          project,
          {
            id: 'rules.mapping',
            version: 1,
            digest: 'a'.repeat(64),
            path: 'src/service.ts',
            commit: ref,
            action: 'reject',
            target: 'src/service.ts',
            capability: '',
            component: '',
            reason: 'fixture reassessment',
            reviewedAt: new Date().toISOString(),
          },
          { candidate: 'b'.repeat(64), sessionId: 'fixture' },
        )
      } else if (fault !== 'noncontiguous history order') {
        const stage = new DatabaseSync(requireValue(args[args.indexOf('--db') + 1]))
        try {
          const statement =
            fault === 'missing batch timestamp'
              ? "UPDATE architecture_p1_snapshots SET generated_at='2000-01-01T00:00:00Z' WHERE project=? AND commit_sha=?"
              : "DELETE FROM architecture_weighted_propagation WHERE project=? AND commit_sha=? AND window_key='last-30-days'"
          expect(
            stage.prepare(statement).run(project, fault === 'missing batch timestamp' ? fix : ref)
              .changes,
          ).toBe(1)
        } finally {
          stage.close()
        }
      }
      return result
    })
    try {
      await expect(
        syncArchitectureMainline(repo, config, ref, new AbortController().signal),
      ).rejects.toThrow(message)
      expect(repo.architectureMetrics.history(project)).toEqual([])
      expect(repo.architectureP1.snapshots(project)).toEqual([])
      expect(architectureSyncStatus(repo.db.handle, project)).toMatchObject({
        state: 'failed',
        complete: 0,
      })
    } finally {
      repo.close()
    }
  },
  60000,
)

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim()
}

function fixture(first = 'export function run(){return 0}') {
  root = mkdtempSync(join(tmpdir(), 'p1-mainline-'))
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'fixture')
  git('config', 'user.email', 'fixture@example.test')
  mkdirSync(join(root, src), { recursive: true })
  mkdirSync(join(root, 'contracts'))
  writeFileSync(join(root, 'packages/forgeloop/package.json'), '{}')
  const policy = JSON.stringify({
    schema_version: 3,
    runtime: { package: 'packages/forgeloop' },
    layers: [{ name: 'primary', path: src, may_import: [] }],
  })
  const policyPath = join(root, 'contracts/architecture.json')
  writeFileSync(policyPath, policy)
  function commit(source: string): string {
    writeFileSync(join(root, src, 'service.ts'), source)
    git('add', '.')
    git('commit', '-qm', 'service')
    return git('rev-parse', 'HEAD')
  }
  const base = commit(first)
  const complex = commit(
    'export function run(x:number){' + 'if(x) return 1;'.repeat(16) + 'return 0}',
  )
  const fix = commit('export function run(){return 2}')
  const ref = commit('export function run(){return 3}')
  git('checkout', '-qb', 'unrelated')
  writeFileSync(policyPath, policy.replace('primary', 'branch'))
  git('commit', '-qam', 'change policy')
  writeFileSync(policyPath, policy.replace('primary', 'dirty'))
  return { base, complex, fix, ref, policy }
}

function run(ref: string, db: string, ...flags: string[]): unknown {
  const args = [
    '--ref',
    ref,
    '--db',
    db,
    '--project',
    project,
    '--limit',
    '3',
    '--library-root',
    root,
    ...flags,
  ]
  return JSON.parse(
    execFileSync(process.execPath, [cliPath, ...args], {
      cwd: root,
      encoding: 'utf8',
      stdio: 'pipe',
    }),
  )
}

it('evaluates the whole mainline with tip policy and stages only requested details plus caches', () => {
  const { complex, fix, ref, policy } = fixture()
  const original = join(root, 'original.sqlite')
  const stage = join(root, 'staged.sqlite')
  const first = run(ref, original, '--mainline-only', ref)
  expect(first).toMatchObject({ snapshotReads: 4, cacheHits: { snapshots: 0 } })
  const summary = run(ref, stage, '--reuse-db', original, '--mainline-only', ref + ',' + fix)
  expect(summary).toMatchObject({
    ref,
    snapshotReads: 4,
    cacheHits: { snapshots: 4 },
    window: { firstCommit: complex, lastCommit: ref },
    counts: { windowCommits: 3 },
  })
  const db = new DatabaseSync(stage, { readOnly: true })
  try {
    const store = new ArchitectureP1Store(db)
    expect(
      store
        .snapshots(project)
        .map((row) => row.commitSha)
        .sort(),
    ).toEqual([fix, ref].sort())
    for (const table of [
      'architecture_file_complexity',
      'architecture_function_complexity',
      'architecture_evolution_windows',
      'architecture_evolution_hotspots',
      'architecture_weighted_propagation',
      'architecture_risk_instances',
      'architecture_semantic_mappings',
    ]) {
      const rows = db
        .prepare('SELECT DISTINCT commit_sha FROM ' + table + ' ORDER BY commit_sha')
        .all()
      expect(
        rows.map((row) => row['commit_sha']),
        table,
      ).toEqual([fix, ref].sort())
    }
    for (const sha of [fix, ref]) {
      const hotspots = db
        .prepare('SELECT count(*) AS n FROM architecture_evolution_hotspots WHERE commit_sha=?')
        .get(sha)
      expect(store.risks(project, sha)).toMatchObject([{ status: 'resolved' }])
      expect(store.snapshot(project, sha)?.payload).toMatchObject({
        commit: sha,
        layerOrder: ['primary'],
        evaluatorDigests: { policySha256: createHash('sha256').update(policy).digest('hex') },
        riskRows: 1,
        hotspotRows: hotspots?.['n'],
      })
    }
    expect(db.prepare('SELECT ref_commit FROM architecture_p1_runs').all()).toEqual([
      { ref_commit: ref },
    ])
  } finally {
    db.close()
  }
})

it('rejects empty, duplicate, stale, outside-window or conflicting selections before opening the output', () => {
  const { ref, fix, base } = fixture()
  const databasePath = join(root, 'invalid.sqlite')
  const input = { root, project, ref, databasePath, limit: 3 }
  for (const mainlineOnly of [[], [ref, ref], [ref, base], [fix], [ref, fix.slice(0, 8)]]) {
    expect(() => collectArchitectureP1({ ...input, mainlineOnly })).toThrow(/mainline-only/)
  }
  expect(() =>
    collectArchitectureP1({ ...input, mainlineOnly: [ref], referenceOnly: true }),
  ).toThrow(/reference-only/)
  expect(() => collectArchitectureP1({ ...input, ref: fix, mainlineOnly: [fix] })).toThrow(
    /refs\/heads\/main/,
  )
  expect(() => collectArchitectureP1({ ...input, ref: 'main', mainlineOnly: [ref] })).toThrow(/SHA/)
  expect(existsSync(databasePath)).toBe(false)
})

it('keeps reference-only independent of mainline restrictions', () => {
  const { fix } = fixture()
  const dbPath = join(root, 'reference.sqlite')
  expect(run(fix, dbPath, '--reference-only')).toMatchObject({ ref: fix })
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    expect(new ArchitectureP1Store(db).snapshots(project).map((row) => row.commitSha)).toEqual([
      fix,
    ])
  } finally {
    db.close()
  }
})

it('rolls back every staged point and cache row when main moves during collection', () => {
  const { ref, fix } = fixture("export { missing } from './missing.js'")
  const databasePath = join(root, 'race.sqlite')
  expect(() =>
    collectArchitectureP1({
      root,
      ref,
      project,
      databasePath,
      mainlineOnly: [ref],
      limit: 3,
      log: () => {
        git('update-ref', 'refs/heads/main', fix, ref)
      },
    }),
  ).toThrow(/refs\/heads\/main/)
  expect(git('rev-parse', 'refs/heads/main')).toBe(fix)
  const db = new DatabaseSync(databasePath, { readOnly: true })
  try {
    for (const table of [
      'architecture_p1_runs',
      'architecture_p1_cache',
      'architecture_p1_snapshots',
    ]) {
      expect(db.prepare('SELECT count(*) AS n FROM ' + table).get()).toEqual({ n: 0 })
    }
  } finally {
    db.close()
  }
})
