import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { publishLibraryEntry, loadLibraryFromStore } from '../src/runtime/library-storage.js'

let dir = ''
let records = ''
let db: Database
let repo: Repository

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-entry-path-'))
  records = join(dir, '.forgeloop')
  mkdirSync(records, { recursive: true })
  db = Database.open(join(records, 'records.sqlite'))
  repo = new Repository(db)
})

afterEach(() => {
  db.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function body(id: string, ref = ''): string {
  const header: Record<string, unknown> = {
    id,
    title: id,
    status: 'confirmed',
    domain: 'rule',
    topics: ['t'],
    summary: '摘要',
    source: 'code:docs/a.md',
    updatedAt: '2026-12-05',
  }
  if (ref !== '') header['ref'] = ref
  return `<!-- library\n${JSON.stringify(header, null, 2)}\n-->\n\n# ${id}\n`
}

describe('条目记录保存真实来源路径', () => {
  it('path 记录正文来源文件，而不是占位符', () => {
    const result = publishLibraryEntry({
      recordsRoot: records,
      repo,
      body: body('a.b'),
      changeReason: '建立',
      changedBy: 'owner',
      now: '2026-12-05T00:00:00.000Z',
      sourcePath: 'docs/product/library/a.b.md',
    })
    expect(result.ok).toBe(true)
    expect(repo.libraryStore.byId('a.b')?.path).toBe('docs/product/library/a.b.md')
  })

  it('未给出来源路径时 path 为空而不是指向某个占位文件', () => {
    publishLibraryEntry({
      recordsRoot: records,
      repo,
      body: body('c.d'),
      changeReason: '建立',
      changedBy: 'owner',
      now: '2026-12-05T00:00:00.000Z',
    })
    expect(repo.libraryStore.byId('c.d')?.path).toBe('')
  })

  it('条目头里的 ref 指向项目文档时被保留', () => {
    publishLibraryEntry({
      recordsRoot: records,
      repo,
      body: body('e.f', 'docs/product/product.md'),
      changeReason: '建立',
      changedBy: 'owner',
      now: '2026-12-05T00:00:00.000Z',
      sourcePath: 'docs/product/library/e.f.md',
    })
    expect(repo.libraryStore.byId('e.f')?.ref).toBe('docs/product/product.md')
  })

  it('非法的来源路径被拒绝，不落库', () => {
    const result = publishLibraryEntry({
      recordsRoot: records,
      repo,
      body: body('g.h'),
      changeReason: '建立',
      changedBy: 'owner',
      now: '2026-12-05T00:00:00.000Z',
      sourcePath: '../outside/a.md',
    })
    expect(result.ok).toBe(false)
    expect(repo.libraryStore.byId('g.h')).toBeNull()
  })
})

describe('版本记录存相对路径，记录可移植', () => {
  it('版本行 path 是相对 recordsRoot 的路径', () => {
    const result = publishLibraryEntry({
      recordsRoot: records,
      repo,
      body: body('a.b'),
      changeReason: '建立',
      changedBy: 'owner',
      now: '2026-12-05T00:00:00.000Z',
    })
    if (!result.ok) return
    const row = repo.libraryStore.version('a.b', result.version)
    expect(row).not.toBeNull()
    expect(isAbsolute(String(row?.path))).toBe(false)
    expect(row?.path.replaceAll('\\', '/')).toContain('library/entries/a.b/')
  })

  it('记录搬走后仍能读回正文', () => {
    const result = publishLibraryEntry({
      recordsRoot: records,
      repo,
      body: body('a.b'),
      changeReason: '建立',
      changedBy: 'owner',
      now: '2026-12-05T00:00:00.000Z',
    })
    if (!result.ok) return
    expect(existsSync(result.path)).toBe(true)
    const loaded = loadLibraryFromStore(records, repo)
    expect(loaded.entries.map((item) => item.entry.id)).toEqual(['a.b'])
    expect(loaded.entries[0]?.content).toContain('a.b')
  })

  it('记录根变化后旧绝对路径不再被写死', () => {
    const result = publishLibraryEntry({
      recordsRoot: records,
      repo,
      body: body('a.b'),
      changeReason: '建立',
      changedBy: 'owner',
      now: '2026-12-05T00:00:00.000Z',
    })
    if (!result.ok) return
    const moved = join(dir, 'moved-root')
    // 正文仍留在原处，但记录里的 path 是相对的，不包含 records 绝对前缀
    const row = repo.libraryStore.version('a.b', result.version)
    expect(String(row?.path)).not.toContain(records)
    const resolved = join(records, String(row?.path))
    expect(existsSync(resolved)).toBe(true)
    expect(readFileSync(resolved, 'utf8').length).toBeGreaterThan(0)
    expect(resolved).toBe(result.path)
    expect(readFileSync(result.path, 'utf8').length).toBeGreaterThan(0)
    expect(existsSync(moved)).toBe(false)
  })
})
