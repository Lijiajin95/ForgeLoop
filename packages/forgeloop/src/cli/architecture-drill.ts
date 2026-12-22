import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { Database } from '../records/db.js'
import { Repository } from '../records/repository.js'
import { ReliabilityDashboard } from '../runtime/reliability.js'
import { ArchitectureObservationStore } from '../records/architecture-observations.js'
import type { ObservationBatch } from '../domain/architecture-observations.js'
import { asRecord } from '../domain/json.js'

type OpenLegacy = (path: string) => Database
type LegacyModule = { open: OpenLegacy }

function legacyOf(value: unknown): value is LegacyModule {
  return typeof value === 'function' && 'open' in value && typeof value.open === 'function'
}

function recordLegacy(db: Database): void {
  db.handle
    .prepare('INSERT INTO requirements (req_id, project, created_at) VALUES (?, ?, ?)')
    .run('historical-schema-witness', 'drill', new Date().toISOString())
}

function legacyRecordPresent(db: Database): boolean {
  return (
    db.handle
      .prepare('SELECT 1 FROM requirements WHERE req_id = ? AND project = ?')
      .get('historical-schema-witness', 'drill') !== undefined
  )
}

function measurement(
  metric: string,
  cohort: string,
  ref: string,
  values: Record<string, number>,
): ObservationBatch {
  const at = new Date().toISOString()
  return {
    metric,
    cohort,
    from: at,
    to: at,
    source: { kind: 'scenario', ref },
    completeness: 'partial',
    samples: [{ id: cohort, at, values }],
  }
}

function migration(root: string, legacy: LegacyModule, ref: string): ObservationBatch {
  const path = join(root, 'migration.sqlite')
  const old = legacy.open(path)
  try {
    recordLegacy(old)
  } finally {
    old.close()
  }
  const started = performance.now()
  const current = Database.open(path)
  const migrationMs = performance.now() - started
  try {
    if (!legacyRecordPresent(current)) throw new Error('升级前记录在新版本中不可读')
  } finally {
    current.close()
  }
  const rollback = legacy.open(path)
  try {
    return measurement('migration-impact', '隔离 SQLite / 历史 schema 升级与旧实现回读', ref, {
      migrationMs,
      rollbackTried: 1,
      rollbackPassed: Number(legacyRecordPresent(rollback)),
      lostRecords: Number(!legacyRecordPresent(rollback)),
    })
  } finally {
    rollback.close()
  }
}

function isBusy(error: unknown): boolean {
  return error instanceof Error && 'errcode' in error && error.errcode === 5
}

function isolation(root: string, ref: string): ObservationBatch {
  const a = Database.open(join(root, 'project-a.sqlite'))
  const b = Database.open(join(root, 'project-b.sqlite'))
  const challenger = new DatabaseSync(a.path)
  try {
    challenger.exec('PRAGMA busy_timeout = 20')
    a.handle.exec('BEGIN IMMEDIATE')
    let aAffected = false
    try {
      new ArchitectureObservationStore(challenger).recordBoardRequest(
        'project-a',
        new Date().toISOString(),
        1,
      )
    } catch (error) {
      if (!isBusy(error)) throw error
      aAffected = true
    }
    let bAffected = false
    try {
      new ArchitectureObservationStore(b.handle).recordBoardRequest(
        'project-b',
        new Date().toISOString(),
        1,
      )
    } catch (error) {
      if (!isBusy(error)) throw error
      bAffected = true
    }
    if (!aAffected) throw new Error('预期的写锁没有生效')
    return measurement('isolation', '隔离 SQLite / 两个项目的写入竞争演练', ref, {
      affected: Number(aAffected) + Number(bAffected),
      eligible: 2,
    })
  } finally {
    a.handle.exec('ROLLBACK')
    challenger.close()
    b.close()
    a.close()
  }
}

async function clockTrial(repository: Repository, root: string, now: () => Date): Promise<boolean> {
  const before = Math.min(Date.now(), Math.floor(performance.timeOrigin + performance.now()))
  const dashboard = new ReliabilityDashboard({
    repository,
    project: 'drill',
    projectPath: root,
    now,
    currentHead: () => Promise.resolve(null),
  })
  const report = await dashboard.report('7d')
  const actual = Date.parse(report.generatedAt)
  return Number.isFinite(actual) && actual >= before - 5 && actual <= Date.now() + 5
}

async function replacement(root: string, ref: string): Promise<ObservationBatch> {
  const repository = new Repository(Database.open(join(root, 'clock.sqlite')))
  try {
    const baseline = await clockTrial(repository, root, () => new Date())
    if (!baseline) throw new Error('基准时钟未通过验收')
    const start = performance.now()
    const passed = await clockTrial(
      repository,
      root,
      () => new Date(performance.timeOrigin + performance.now()),
    )
    return measurement('replacement-cost', '隔离可靠性看板 / 可注入时钟实现替换', ref, {
      elapsedMs: performance.now() - start,
      components: 1,
      contracts: 0,
      lines: 0,
      attempted: 1,
      passed: Number(passed),
    })
  } finally {
    repository.close()
  }
}

function loadReceipt(file: string): string {
  const entry = asRecord(JSON.parse(readFileSync(file, 'utf8')))
  const source = entry?.['commit']
  if (
    typeof source !== 'string' ||
    !/^[a-f0-9]{40}$/.test(source) ||
    entry?.['status'] !== 'runtime_verified'
  ) {
    throw new Error('需要已验证的历史本机安装回执')
  }
  return source
}

const oldModule = process.argv[2]
const receipt = process.argv[3]
if (oldModule === undefined || receipt === undefined)
  throw new Error('用法：architecture-drill.js <历史包 lib/records/db.js> <已核验的历史安装回执>')
const root = mkdtempSync(join(tmpdir(), 'forgeloop-architecture-drill-'))
try {
  const commit = loadReceipt(receipt)
  const imported: unknown = await import(pathToFileURL(resolve(oldModule)).href)
  const legacy = asRecord(imported)?.['Database']
  if (!legacyOf(legacy)) throw new Error('历史包缺少数据库入口')
  const ref = 'ForgeLoop isolated architecture-drill / historical ' + commit
  const observations = [
    migration(root, legacy, ref),
    isolation(root, ref),
    await replacement(root, ref),
  ]
  console.log(JSON.stringify({ schemaVersion: 1, observations }))
} finally {
  rmSync(root, { recursive: true, force: true })
}
