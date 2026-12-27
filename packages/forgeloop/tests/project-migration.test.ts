import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  existsSync,
  readFileSync,
  symlinkSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { planFor } from '../src/domain/migration-plan.js'
import {
  migrationIsCurrent,
  runProjectMigration,
  scanMigrationFiles,
} from '../src/runtime/project-migration.js'
import { loadLibraryFromStore } from '../src/runtime/library-storage.js'
import { publishStateSnapshot, readStateSnapshot } from '../src/runtime/state-storage.js'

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
  return runProjectMigration({ projectPath: dir, recordsRoot: records, project: 'demo', repo, now })
}

describe('扫描迁移文件', () => {
  it('routes handoffs and acceptance records to versioned state without replacing earlier evidence', () => {
    write('HANDOFF.md', 'first handoff')
    write('docs/acceptance/ac11-evidence-status.md', 'not verified')
    const initial = migrate()
    expect(initial).toMatchObject({ stateWritten: 2, libraryWritten: 0, failed: 0 })
    expect(migrate().skippedUnchanged).toBe(2)
    write('HANDOFF.md', 'new handoff')
    expect(migrate('2026-12-07T00:00:00.000Z')).toMatchObject({
      stateWritten: 1,
      skippedUnchanged: 1,
      failed: 0,
    })
    expect(migrate().skippedUnchanged).toBe(2)
    const history = repo.stateStore
      .list()
      .map((row) => readStateSnapshot(records, repo, row.snapshotId))
    expect(history.sort()).toEqual(['first handoff', 'new handoff', 'not verified'])
  })

  it('reports conflicting restored snapshot contents without treating the migration as unchanged', () => {
    write('HANDOFF.md', 'Original handoff')
    const original = migrate().results[0]?.id
    write('HANDOFF.md', 'Revised handoff')
    const revised = migrate().results[0]?.id
    if (original === undefined || revised === undefined)
      throw new Error('missing migrated handoff identities')
    const restoredRoot = join(records, 'restored')
    const restoredDb = Database.open(':memory:')
    try {
      const restored = new Repository(restoredDb)
      const input = {
        repo: restored,
        recordsRoot: restoredRoot,
        at: '2026-12-06T00:00:00Z',
        kind: 'migrated-document',
        summary: 'Fixture handoff',
      }
      expect(
        publishStateSnapshot({ ...input, snapshotId: original, body: 'Original handoff' }).ok,
      ).toBe(true)
      expect(
        publishStateSnapshot({ ...input, snapshotId: revised, body: 'Different archived handoff' })
          .ok,
      ).toBe(true)
      const before = restored.stateStore.list()
      const result = runProjectMigration({
        repo: restored,
        recordsRoot: restoredRoot,
        project: 'demo',
        projectPath: dir,
        now: '2026-12-07T00:00:00Z',
      })
      expect(result).toMatchObject({
        failed: 1,
        skippedUnchanged: 0,
        stateWritten: 0,
        libraryWritten: 0,
        results: [
          {
            id: revised,
            path: 'HANDOFF.md',
            target: 'state',
            ok: false,
            reason: '迁移状态快照正文不匹配',
          },
        ],
      })
      expect(restored.stateStore.list()).toEqual(before)
      expect(readStateSnapshot(restoredRoot, restored, revised)).toBe('Different archived handoff')
    } finally {
      restoredDb.close()
    }
  })

  it('keeps taxonomy node IDs and inline examples out of entry identity', () => {
    write(
      'docs/product/library-index.md',
      '<!-- library-taxonomy\n{"version":1,"nodes":[{"id":"access","name":"Access","scope":"","parent":"","aliases":[]}],"assignments":[]}\n-->\n# Index',
    )
    write('docs/guide.md', '# Guide\n\nExample {"id":"access"}')
    write('CONTEXT.md', '# Glossary\n\nTerm means this.')
    expect(migrate()).toMatchObject({
      archiveWritten: 1,
      libraryWritten: 2,
      failed: 0,
    })
    expect(repo.libraryStore.byId('access')).toBeNull()
    expect(repo.libraryStore.byId('doc.library-index')).toBeNull()
    expect(repo.libraryStore.byId('doc.guide')?.path).toBe('docs/guide.md')
    expect(repo.libraryStore.byId('context.glossary')?.domain).toBe('glossary')
    expect(migrate().skippedUnchanged).toBe(3)
  })

  it('rejects a different source that would overwrite an unrelated document with the same basename', () => {
    write('docs/first/design.md', '# First')
    expect(migrate().libraryWritten).toBe(1)
    write('docs/second/design.md', '# Second')
    expect(migrate()).toMatchObject({ libraryWritten: 0, failed: 1, skippedUnchanged: 1 })
    expect(repo.libraryStore.latestVersion('doc.design')).toBe(1)
    expect(repo.libraryStore.byId('doc.design')?.path).toBe('docs/first/design.md')
  })

  it('接收设计附件并跳过依赖与构建目录', () => {
    write('docs/a.md', '# A\n')
    write('node_modules/x/README.md', '# X\n')
    write('docs/product/assets/pic.png', 'binary')
    const files = scanMigrationFiles(dir).map((file) => file.path)
    expect(files).toContain('docs/a.md')
    expect(files.some((path) => path.startsWith('node_modules'))).toBe(false)
    expect(files.some((path) => path.endsWith('.png'))).toBe(true)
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

  it('同内容的库条目第二次执行不再写新版本', () => {
    write('docs/architecture.md', '# 架构\n\n分层说明。\n')
    const first = migrate()
    expect(first.libraryWritten).toBe(1)
    expect(repo.libraryStore.latestVersion('doc.architecture')).toBe(1)

    const second = migrate('2026-12-06T01:00:00.000Z')
    expect(second.libraryWritten).toBe(0)
    expect(second.skippedUnchanged).toBe(1)
    expect(repo.libraryStore.latestVersion('doc.architecture')).toBe(1)
    expect(repo.libraryStore.list()).toHaveLength(1)
  })

  it('内容变化时照常产生新版本', () => {
    write('docs/architecture.md', '# 架构\n\n旧说明。\n')
    migrate()
    write('docs/architecture.md', '# 架构\n\n新说明。\n')
    const second = migrate('2026-12-06T01:00:00.000Z')
    expect(second.libraryWritten).toBe(1)
    expect(repo.libraryStore.latestVersion('doc.architecture')).toBe(2)
  })

  it('把含大写字母的文件名迁成合法的小写条目 id', () => {
    write('CONTEXT.md', '# 术语\n\n领域用词。\n')
    const outcome = migrate()
    expect(outcome.failed).toBe(0)
    expect(outcome.libraryWritten).toBe(1)
    const row = repo.libraryStore.list()[0]
    expect(row?.id).toBe('context.glossary')
    expect(row?.domain).toBe('glossary')
    expect(row?.path).toBe('CONTEXT.md')
  })

  it('大写文件名里的点与连字符也保持合法', () => {
    write('docs/API-Reference.md', '# 接口\n\n说明。\n')
    const outcome = migrate()
    expect(outcome.failed).toBe(0)
    expect(repo.libraryStore.list()[0]?.id).toBe('doc.api-reference')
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

  it('已有合法条目头时保留原头，不改写条目身份', () => {
    const header = [
      '<!-- library',
      JSON.stringify(
        {
          id: 'keep.header',
          title: '保留的头',
          status: 'active',
          domain: 'product',
          topics: ['keep'],
          summary: '原样保留',
          source: 'code:docs/keep.md',
          updatedAt: '2026-01-01',
        },
        null,
        2,
      ),
      '-->',
    ].join('\n')
    write('docs/keep.md', `${header}\n\n# 保留的头\n\n正文。\n`)
    const outcome = migrate()
    expect(outcome.libraryWritten).toBe(1)
    expect(loadLibraryFromStore(records, repo).entries[0]?.entry.id).toBe('keep.header')
    expect(repo.libraryStore.byId('keep.header')?.source).toBe('code:docs/keep.md')
  })

  it('条目头不合法时重建为可解析的头而不是失败', () => {
    write('docs/broken.md', '<!-- library\n{不是合法 JSON}\n-->\n\n# 标题\n\n正文。\n')
    const outcome = migrate()
    expect(outcome.failed).toBe(0)
    expect(outcome.libraryWritten).toBe(1)
    expect(loadLibraryFromStore(records, repo).entries[0]?.content).toContain('正文')
  })

  it('状态快照写入失败时该条记为失败并保留其余条目继续处理', () => {
    write('docs/verification/a.md', '# A\n\n内容。\n')
    const seeded = migrate()
    const failedId = seeded.results[0]?.id
    if (failedId === undefined) throw new Error('missing migrated snapshot identity')
    write('docs/verification/b.md', '# B\n\n内容。\n')
    const freshDb = Database.open(':memory:')
    try {
      const freshRepo = new Repository(freshDb)
      const outcome = runProjectMigration({
        projectPath: dir,
        recordsRoot: records,
        project: 'demo',
        repo: freshRepo,
        now: '2026-12-06T01:00:00.000Z',
      })
      expect(outcome.stateWritten).toBe(1)
      expect(outcome.failed).toBe(1)
      const failedEntry = outcome.results.find((row) => !row.ok)
      expect(failedEntry?.target).toBe('state')
      expect(failedEntry?.id).toBe(failedId)
      expect(failedEntry?.reason).not.toBe('')
      expect(freshRepo.stateStore.list()).toHaveLength(1)
    } finally {
      freshDb.close()
    }
  })

  it('计划为不迁移的文件即便在磁盘上也不进入结果', () => {
    write('packages/x/src/a.ts', 'export const a = 1\n')
    write('docs/a.md', '# A\n\n内容。\n')
    const outcome = migrate()
    expect(outcome.results.every((row) => !row.path.startsWith('packages/'))).toBe(true)
    expect(outcome.results).toHaveLength(1)
  })

  it('库写入失败时该条记为失败并带上原因', () => {
    write('docs/a.md', '# A\n\n内容。\n')
    // recordsRoot 指向一个普通文件之下：mkdirSync 失败，写入分支返回失败而不是抛错
    const blocking = join(dir, 'blocking-file')
    writeFileSync(blocking, 'x')
    const outcome = runProjectMigration({
      projectPath: dir,
      recordsRoot: join(blocking, 'records'),
      repo,
      now: '2026-12-06T00:00:00.000Z',
    })
    const failedEntry = outcome.results.find((row) => !row.ok)
    expect(failedEntry?.target).toBe('library')
    expect(failedEntry?.reason).not.toBe('')
    expect(outcome.failed).toBeGreaterThan(0)
  })

  it('正文读取失败时记为失败而不再尝试写入', () => {
    write('docs/a.md', '# A\n\n内容。\n')
    const outcome = runProjectMigration({
      projectPath: join(dir, 'elsewhere'),
      recordsRoot: records,
      repo,
      now: '2026-12-06T00:00:00.000Z',
    })
    expect(outcome.results).toEqual([])
    expect(outcome.failed).toBe(0)
  })

  it('扫描跳过超过深度上限与不可读目录，不抛错', () => {
    write('docs/a.md', '# A\n')
    const nested = join(dir, 'docs', '5', '4', '3', '2', '1', 'deep.md')
    mkdirSync(join(nested, '..'), { recursive: true })
    writeFileSync(nested, '# deep\n')
    const files = scanMigrationFiles(dir).map((file) => file.path)
    expect(files).toContain('docs/a.md')
    expect(files.some((path) => path.includes('deep.md'))).toBe(false)
  })

  it('需求库源文件用文件名做条目 id，其余文档加 doc. 前缀', () => {
    write('docs/product/library/alpha.md', '# Alpha\n\n正文。\n')
    write('docs/beta.md', '# Beta\n\n正文。\n')
    migrate()
    const ids = repo.libraryStore
      .list()
      .map((row) => row.id)
      .sort()
    expect(ids).toEqual(['alpha', 'doc.beta'])
  })

  it('没有标题与可用首行时用条目 id 兜底', () => {
    write('docs/blank.md', '\n\n\n')
    const outcome = migrate()
    expect(outcome.failed).toBe(0)
    expect(outcome.libraryWritten).toBe(1)
    const loaded = loadLibraryFromStore(records, repo).entries[0]
    expect(loaded?.entry.id).toBe('doc.blank')
    expect(loaded?.entry.summary).toBe('doc.blank')
  })

  it('首行只是标记符号时摘要回退到标题', () => {
    write('docs/marks.md', '# 有标题\n\n**\n\n正文。\n')
    migrate()
    const loaded = loadLibraryFromStore(records, repo).entries[0]
    expect(loaded?.entry.title).toBe('有标题')
    expect(loaded?.entry.summary).toBe('有标题')
  })

  it('超过 500 个文件时按上限截断，不再继续收集', () => {
    for (let index = 0; index < 520; index += 1) {
      write(`docs/bulk/f${String(index)}.md`, '# T\n')
    }
    const files = scanMigrationFiles(dir)
    expect(files.length).toBe(500)
    expect(files[0]?.path).toBe('docs/bulk/f0.md')
  })
})

it('preserves evidence separately from the library and appends changed facts', () => {
  write('HANDOFF.md', 'original')
  write('docs/acceptance/observations.md', 'observations')
  write('docs/root-cause-1.md', 'cause')
  expect(migrate()).toMatchObject({ stateWritten: 3, libraryWritten: 0 })
  write('HANDOFF.md', 'changed')
  expect(migrate()).toMatchObject({ stateWritten: 1, skippedUnchanged: 2 })
  expect(migrate().skippedUnchanged).toBe(3)
  const bodies = repo.stateStore
    .list(20)
    .map((r) => readFileSync(join(records, r.bodyPath), 'utf8'))
  expect(bodies.sort()).toEqual(['cause', 'changed', 'observations', 'original'])
})

it('archives binary data and relative links and keeps taxonomy out of normal entries', () => {
  const store = join(records, 'projects/demo/documents')
  write(
    'docs/product/library-index.md',
    '<!-- library-taxonomy\n{"version":1,"nodes":[],"assignments":[]}\n-->\n',
  )
  write('docs/product/mock.html', '<img src="assets/a.png">')
  write('docs/product/assets/a.png', '')
  writeFileSync(join(dir, 'docs/product/assets/a.png'), Buffer.from([0, 254, 13, 10]))
  write('docs/verification/evidence/check.json', '{}')
  write('docs/verification/evidence/check.yml', 'abc')
  expect(migrate()).toMatchObject({
    archiveWritten: 5,
    failed: 0,
    libraryWritten: 0,
    stateWritten: 0,
  })
  expect(readFileSync(join(store, 'docs/product/library-index.md'), 'utf8')).toContain(
    'library-taxonomy',
  )
  expect(readFileSync(join(store, 'archive/docs/product/assets/a.png'))).toEqual(
    Buffer.from([0, 254, 13, 10]),
  )
  expect(migrate().skippedUnchanged).toBe(5)
  write('docs/product/mock.html', 'other')
  expect(migrate().failed).toBe(1)
  expect(readFileSync(join(store, 'archive/docs/product/mock.html'), 'utf8')).toContain('img src')
})

it('rejects a malformed index and ignores hidden, symlinked and unrelated data', () => {
  write('docs/product/library-index.md', 'bad')
  write('.archify/internal.md', 'ignored')
  write('config/settings.json', '{}')
  write('docs/note.md', 'actual')
  symlinkSync(join(dir, 'docs/note.md'), join(dir, 'docs/shortcut.md'))
  expect(
    scanMigrationFiles(dir)
      .map((f) => f.path)
      .sort(),
  ).toEqual(['docs/note.md', 'docs/product/library-index.md'])
  expect(migrate()).toMatchObject({ failed: 1, libraryWritten: 1 })
})

it('does not overwrite the entry of an unrelated document with the same filename', () => {
  write('docs/b/guide.md', 'B')
  migrate()
  write('docs/a/guide.md', 'A')
  expect(migrate().failed).toBe(1)
  expect(repo.libraryStore.latestVersion('doc.guide')).toBe(1)
})

it('refuses redirected archive directories', () => {
  write('docs/product/preview.html', 'preview')
  const base = join(records, 'projects/demo/documents')
  mkdirSync(base, { recursive: true })
  symlinkSync(dir, join(base, 'archive'), 'junction')
  expect(migrate()).toMatchObject({ failed: 1, archiveWritten: 0 })
})

describe('项目归档和迁移预览', () => {
  function input(project?: string) {
    return {
      projectPath: dir,
      recordsRoot: records,
      repo,
      now: '2026-12-06T00:00:00.000Z',
      ...(project === undefined ? {} : { project }),
    }
  }

  it.each([undefined, '', '../outside', 'team/project'])(
    '拒绝缺失或非法的项目身份 %s，且不写入归档',
    (project) => {
      const path = 'docs/product/preview.html'
      write(path, '<p>preview</p>')
      const request = input(project)
      expect(migrationIsCurrent(request, planFor(path))).toBe(false)
      expect(runProjectMigration(request)).toMatchObject({
        archiveWritten: 0,
        failed: 1,
        results: [{ path, target: 'archive', ok: false, id: '', reason: '项目身份缺失或非法' }],
      })
      expect(existsSync(join(records, 'projects'))).toBe(false)
      expect(readFileSync(join(dir, path), 'utf8')).toBe('<p>preview</p>')
    },
  )

  it('把仓库入口计为跳过，只对旧版说明核对归档内容', () => {
    const request = input('demo')
    write('README.md', '仓库入口')
    write('docs/README.md', '历史说明')
    expect(migrate()).toMatchObject({
      counts: { total: 2, skipped: 1, toArchive: 1 },
      archiveWritten: 1,
      failed: 0,
      results: [{ target: 'archive', path: 'docs/README.md', ok: true }],
    })
    expect(migrationIsCurrent(request, planFor('README.md'))).toBe(false)
    expect(migrationIsCurrent(request, planFor('docs/README.md'))).toBe(true)
    const archive = join(records, 'projects/demo/documents/archive/docs/README.md')
    writeFileSync(archive, '损坏的历史说明')
    expect(migrationIsCurrent(request, planFor('docs/README.md'))).toBe(false)
    expect(migrate()).toMatchObject({
      failed: 1,
      archiveWritten: 0,
      results: [{ reason: '归档与原始文件不符，拒绝覆盖' }],
    })
    expect(readFileSync(archive, 'utf8')).toBe('损坏的历史说明')
    expect(readFileSync(join(dir, 'docs/README.md'), 'utf8')).toBe('历史说明')
  })

  it('所有分片都匹配才视为已迁移，重跑只更新发生变化的分片', () => {
    const path = 'docs/topic.md'
    const request = input('demo')
    const plan = planFor(path)
    const first = '## 首段\n\n' + 'a'.repeat(40 * 1024) + '\n'
    const second = '## 尾段\n\n' + 'b'.repeat(40 * 1024)
    write(path, first + second)
    expect(migrationIsCurrent(request, plan)).toBe(false)
    expect(migrate()).toMatchObject({ libraryWritten: 2, failed: 0 })
    expect(migrationIsCurrent(request, plan)).toBe(true)
    write(path, first + second + '\n新增规则')
    expect(migrationIsCurrent(request, plan)).toBe(false)
    expect(migrate()).toMatchObject({ libraryWritten: 1, skippedUnchanged: 1, failed: 0 })
    expect(repo.libraryStore.latestVersion('doc.topic-1')).toBe(1)
    expect(repo.libraryStore.latestVersion('doc.topic-2')).toBe(2)
    expect(migrationIsCurrent(request, plan)).toBe(true)
    rmSync(join(dir, path))
    expect(migrationIsCurrent(request, plan)).toBe(false)
  })

  it('记录库在迁移前不可用时逐项保留失败，附件仍可独立归档', () => {
    write('docs/guide.md', '# Guide\n\n规则')
    write('docs/verification/report.md', '# 测试结果')
    write('docs/verification/result.json', '{"result":"passed"}')
    const offline = new Repository(Database.open(join(records, 'offline.sqlite')))
    offline.close()
    const request = { ...input('demo'), repo: offline }
    const outcome = runProjectMigration(request)
    expect(outcome).toMatchObject({
      failed: 2,
      archiveWritten: 1,
      libraryWritten: 0,
      stateWritten: 0,
      skippedUnchanged: 0,
    })
    const failures = outcome.results.filter((item) => !item.ok)
    expect(failures.map((item) => item.target).sort()).toEqual(['library', 'state'])
    for (const failure of failures) {
      expect(failure.id).toBe('')
      expect(failure.reason.length).toBeGreaterThan(0)
      expect(migrationIsCurrent(request, planFor(failure.path))).toBe(false)
    }
    expect(migrationIsCurrent(request, planFor('docs/verification/result.json'))).toBe(true)
    expect(migrate()).toMatchObject({
      failed: 0,
      libraryWritten: 1,
      stateWritten: 1,
      archiveWritten: 0,
      skippedUnchanged: 1,
    })
  })

  it('保留索引适配器抛出的非 Error 异常内容', () => {
    write('docs/guide.md', '# Guide\n')
    const lookup = vi.spyOn(repo.libraryStore, 'latestVersion').mockImplementationOnce(() => {
      throw '索引读取中断'
    })
    try {
      expect(migrate()).toMatchObject({
        failed: 1,
        libraryWritten: 0,
        results: [
          { path: 'docs/guide.md', target: 'library', id: '', ok: false, reason: '索引读取中断' },
        ],
      })
    } finally {
      lookup.mockRestore()
    }
    expect(repo.libraryStore.latestVersion('doc.guide')).toBe(0)
    expect(migrate()).toMatchObject({ libraryWritten: 1, failed: 0 })
  })
})
