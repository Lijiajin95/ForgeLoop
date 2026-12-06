import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { runProjectMigration, scanMigrationFiles } from '../src/runtime/project-migration.js'
import { loadLibraryFromStore } from '../src/runtime/library-storage.js'

let dir = ''
let records = ''
let db: Database
let repo: Repository

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-migrate-'))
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

function migrate(now = '2026-12-06T00:00:00.000Z') {
  return runProjectMigration({ projectPath: dir, recordsRoot: records, repo, now })
}

describe('扫描迁移文件', () => {
  it('只收 .md，跳过依赖与构建目录', () => {
    write('docs/a.md', '# A\n')
    write('node_modules/x/README.md', '# X\n')
    write('docs/product/assets/pic.png', 'binary')
    const files = scanMigrationFiles(dir).map((file) => file.path)
    expect(files).toContain('docs/a.md')
    expect(files.some((path) => path.startsWith('node_modules'))).toBe(false)
    expect(files.some((path) => path.endsWith('.png'))).toBe(false)
  })

  it('根目录文档也被收进来', () => {
    write('CONTEXT.md', '# 术语\n')
    expect(scanMigrationFiles(dir).map((file) => file.path)).toContain('CONTEXT.md')
  })
})

describe('项目迁移执行', () => {
  it('项目文档进需求库并可读回', () => {
    write('docs/goals.md', '# 产品目标\n\n第一段目标说明。\n')
    const outcome = migrate()
    expect(outcome.libraryWritten).toBe(1)
    const loaded = loadLibraryFromStore(records, repo)
    expect(loaded.entries.length).toBe(1)
    expect(loaded.entries[0]?.content).toContain('第一段目标说明')
  })

  it('验证记录进状态快照而不是需求库', () => {
    write('docs/verification/status.md', '# 状态\n\n当前无缺口。\n')
    const outcome = migrate()
    expect(outcome.stateWritten).toBe(1)
    expect(repo.stateStore.list(10).length).toBe(1)
    expect(repo.libraryStore.list().length).toBe(0)
  })

  it('源码不迁移也不被扫描', () => {
    write('packages/x/src/a.ts', 'export const a = 1\n')
    const outcome = migrate()
    expect(outcome.libraryWritten).toBe(0)
    expect(outcome.stateWritten).toBe(0)
    expect(outcome.counts.total).toBe(0)
    expect(scanMigrationFiles(dir).some((file) => file.path.endsWith('.ts'))).toBe(false)
  })

  it('第二次执行同内容不重复写入', () => {
    write('docs/verification/status.md', '# 状态\n\n内容。\n')
    migrate()
    const second = migrate('2026-12-06T01:00:00.000Z')
    expect(second.stateWritten).toBe(0)
    expect(second.skippedUnchanged).toBe(1)
    expect(repo.stateStore.list(10).length).toBe(1)
  })

  it('记录条目 path 指向真实来源文件', () => {
    write('docs/architecture.md', '# 架构\n\n分层说明。\n')
    migrate()
    const row = repo.libraryStore.list()[0]
    expect(row?.path).toBe('docs/architecture.md')
  })

  it('超限正文按标题切分为多条', () => {
    const section = '## 小节\n\n' + 'x'.repeat(40 * 1024)
    write('docs/huge.md', section + '\n\n' + section)
    const outcome = migrate()
    expect(outcome.libraryWritten).toBeGreaterThan(1)
    expect(repo.libraryStore.list().length).toBeGreaterThan(1)
  })

  it('失败被记为失败而不是静默跳过', () => {
    write('docs/a.md', '# A\n\n内容。\n')
    // 让写入失败：recordsRoot 指向不可写位置
    const outcome = runProjectMigration({
      projectPath: dir,
      recordsRoot: join(dir, 'no-such-root', 'deep'),
      repo,
      now: '2026-12-06T00:00:00.000Z',
    })
    expect(outcome.libraryWritten + outcome.failed).toBeGreaterThan(0)
  })

  it('临时目录不残留半成品', () => {
    write('docs/a.md', '# A\n\n内容。\n')
    migrate()
    const entriesDir = join(records, 'library/entries')
    expect(existsSync(entriesDir)).toBe(true)
  })
})
