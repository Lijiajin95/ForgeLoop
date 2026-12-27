import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { parseLibraryEntry } from '../src/domain/library.js'
import {
  loadLibrary,
  readLibraryDocument,
  refreshLibraryIndex,
} from '../src/runtime/library-docs.js'
import { loadLibraryFromStore, publishLibraryEntry } from '../src/runtime/library-storage.js'
import { requireValue } from './support/runtime.js'

const roots: string[] = []
const databases: Database[] = []

afterEach(() => {
  for (const db of databases.splice(0)) db.close()
  for (const root of roots.splice(0))
    rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function tempRoot(label: string): string {
  const root = mkdtempSync(join(tmpdir(), `forgeloop-scenario-docs-${label}-`))
  roots.push(root)
  return root
}

function setup(label: string) {
  const root = tempRoot(label)
  const records = join(root, 'records')
  mkdirSync(records, { recursive: true })
  const db = Database.open(join(records, 'records.sqlite'))
  databases.push(db)
  return { root, records, db, repo: new Repository(db) }
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function libraryBody(id: string, text: string): string {
  return `<!-- library
${JSON.stringify({
  id,
  title: id,
  status: 'confirmed',
  topics: ['scenario.docs'],
  summary: '边界摘要',
  source: 'owner-confirm:scenario-docs',
  updatedAt: '2026-12-05',
})}
-->

${text}
`
}

describe('需求库文档与存储边界', () => {
  it('超过三十二个项目根后淘汰旧缓存且各项目条目互不串读', () => {
    const base = tempRoot('cache')
    const first = join(base, 'project-0')
    for (let n = 0; n < 33; n += 1) {
      const root = join(base, `project-${n}`)
      const path = join(root, 'docs/product/library/entry.md')
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, libraryBody(`rule.p${n}`, `正文 ${n}`), 'utf8')
      const loaded = loadLibrary(root)
      expect(loaded.entries.map((item) => item.entry.id)).toEqual([`rule.p${n}`])
      expect(loaded.entries[0]?.content).toContain(`正文 ${n}`)
    }
    writeFileSync(
      join(first, 'docs/product/library/entry.md'),
      libraryBody('rule.p0', '更新正文'),
      'utf8',
    )
    expect(loadLibrary(first).entries[0]?.content).toContain('更新正文')
  })

  it('记录根带尾部分隔符时仍能发布并从系统存储读回正文', () => {
    const { records, repo } = setup('separator')
    const recordsRoot = records.endsWith(sep) ? records : `${records}${sep}`
    const body = libraryBody('rule.separator', '尾部分隔符正文')
    const published = publishLibraryEntry({
      recordsRoot,
      repo,
      body,
      changeReason: '边界写入',
      changedBy: 'test',
      now: '2026-12-05T00:00:00.000Z',
    })
    expect(published.ok).toBe(true)
    if (!published.ok) return
    const version = requireValue(repo.libraryStore.version('rule.separator', 1), '版本行')
    const suffix = `library/entries/rule.separator/v0001-${sha256(body).slice(0, 8)}.md`
    expect(version.path.replaceAll('\\', '/').endsWith(suffix)).toBe(true)
    expect(existsSync(published.path)).toBe(true)
    const loaded = loadLibraryFromStore(recordsRoot, repo)
    expect(loaded.entries.map((item) => item.entry.id)).toEqual(['rule.separator'])
    expect(requireValue(loaded.entries[0]).content).toContain('尾部分隔符正文')
  })

  it('仅有元数据且正文摘要非空时刷新拒绝静默丢失正文', () => {
    const { root, records, repo } = setup('metadata-only')
    const body = libraryBody('rule.metadata-only', '缺失正文')
    const entry = parseLibraryEntry(body, '')
    repo.libraryStore.upsertOne(
      {
        entry: { ...entry, entryVersion: 1, bodySha256: sha256(body) },
        sha256: sha256(body),
        bytes: Buffer.byteLength(body, 'utf8'),
      },
      '2026-12-05T00:00:00.000Z',
    )
    expect(() =>
      refreshLibraryIndex({
        recordsRoot: records,
        projectPath: root,
        repo,
        now: '2026-12-05T00:00:01.000Z',
      }),
    ).toThrow('正文缺失，仅保留元数据')
    expect(repo.libraryStore.byId('rule.metadata-only')?.missing).toBe(false)
  })

  it('系统条目存在时刷新保留非条目警告与重复 id 条目告警', () => {
    const { root, records, repo } = setup('warnings')
    const published = publishLibraryEntry({
      recordsRoot: records,
      repo,
      body: libraryBody('rule.kept', '存储正文'),
      changeReason: '入库',
      changedBy: 'test',
      now: '2026-12-05T00:00:00.000Z',
    })
    expect(published.ok).toBe(true)
    const dir = join(root, 'docs/product/library')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'README.md'), '# 说明\n', 'utf8')
    writeFileSync(join(dir, 'dup-a.md'), libraryBody('rule.dup', 'A'), 'utf8')
    writeFileSync(join(dir, 'dup-b.md'), libraryBody('rule.dup', 'B'), 'utf8')
    const loaded = refreshLibraryIndex({
      recordsRoot: records,
      projectPath: root,
      repo,
      now: '2026-12-05T00:00:02.000Z',
    })
    expect(loaded.entries.map((item) => item.entry.id)).toEqual(['rule.kept'])
    expect(loaded.warnings).toEqual([
      '跳过非条目文档：docs/product/library/README.md',
      'rule.dup：项目文件的条目 id 重复',
    ])
  })

  it('版本正文身份与版本行不一致时按 id 读取和系统装载都失败关闭', () => {
    const { root, records, db, repo } = setup('identity')
    const published = publishLibraryEntry({
      recordsRoot: records,
      repo,
      body: libraryBody('rule.identity', '原正文'),
      changeReason: '入库',
      changedBy: 'test',
      now: '2026-12-05T00:00:00.000Z',
    })
    expect(published.ok).toBe(true)
    if (!published.ok) return
    const version = requireValue(repo.libraryStore.version('rule.identity', 1), '版本行')
    const other = libraryBody('rule.other', '他条目正文')
    writeFileSync(join(records, version.path), other, 'utf8')
    const digest = sha256(other)
    const bytes = Buffer.byteLength(other, 'utf8')
    db.handle
      .prepare('UPDATE library_entry_versions SET body_sha256 = ?, bytes = ? WHERE id = ?')
      .run(digest, bytes, 'rule.identity')
    db.handle
      .prepare('UPDATE library_entries SET body_sha256 = ?, sha256 = ?, bytes = ? WHERE id = ?')
      .run(digest, digest, bytes, 'rule.identity')
    expect(() => loadLibraryFromStore(records, repo)).toThrow('id 为 rule.other')
    expect(() =>
      readLibraryDocument({
        recordsRoot: records,
        projectPath: root,
        id: 'rule.identity',
        repo,
      }),
    ).toThrow('id 为 rule.other')
  })
})
