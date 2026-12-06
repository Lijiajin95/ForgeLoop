import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { loadLibraryFromStore } from '../src/runtime/library-storage.js'

interface MigrateEndpoint {
  readonly counts: {
    readonly toLibrary: number
    readonly toState: number
    readonly skipped: number
  }
  readonly libraryWritten: number
  readonly stateWritten: number
  readonly skippedUnchanged: number
}

let dir = ''
let records = ''
let db: Database
let repo: Repository

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-migrate-route-'))
  records = join(dir, '.forgeloop')
  mkdirSync(records, { recursive: true })
  db = Database.open(join(records, 'records.sqlite'))
  repo = new Repository(db)
})

afterEach(() => {
  db.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function write(relative: string, text: string): void {
  const absolute = join(dir, relative)
  mkdirSync(join(absolute, '..'), { recursive: true })
  writeFileSync(absolute, text, 'utf8')
}

describe('项目迁移的工作台端点', () => {
  it('计划端点给出三份去向统计', async () => {
    write('docs/goals.md', '# 目标\n')
    write('docs/verification/status.md', '# 状态\n')
    write('packages/x/a.ts', 'export const a = 1\n')
    const { planFor, summarizePlan } = await import('../src/domain/migration-plan.js')
    const { scanMigrationFiles } = await import('../src/runtime/project-migration.js')
    const planned = scanMigrationFiles(dir).map((file) => planFor(file.path))
    const counts = summarizePlan(planned)
    expect(counts.toLibrary).toBe(1)
    expect(counts.toState).toBe(1)
    expect(counts.total).toBe(2)
  })

  it('执行端点返回写入计数并可读回条目', async () => {
    write('docs/goals.md', '# 目标\n\n第一段说明。\n')
    const { runProjectMigration } = await import('../src/runtime/project-migration.js')
    const outcome = runProjectMigration({
      projectPath: dir,
      recordsRoot: records,
      repo,
      now: '2026-12-06T00:00:00.000Z',
    })
    const view: MigrateEndpoint = outcome
    expect(view.libraryWritten).toBe(1)
    expect(loadLibraryFromStore(records, repo).entries.length).toBe(1)
  })

  it('重复执行报告跳过而不是重复写入', async () => {
    write('docs/verification/status.md', '# 状态\n\n内容。\n')
    const { runProjectMigration } = await import('../src/runtime/project-migration.js')
    runProjectMigration({
      projectPath: dir,
      recordsRoot: records,
      repo,
      now: '2026-12-06T00:00:00.000Z',
    })
    const second = runProjectMigration({
      projectPath: dir,
      recordsRoot: records,
      repo,
      now: '2026-12-06T01:00:00.000Z',
    })
    expect(second.stateWritten).toBe(0)
    expect(second.skippedUnchanged).toBe(1)
    expect(repo.stateStore.list(10).length).toBe(1)
  })
})
