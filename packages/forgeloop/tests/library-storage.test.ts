import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { parseLibraryEntry } from '../src/domain/library.js'
import {
  libraryEntryPath,
  loadLibraryFromStore,
  publishLibraryEntry,
} from '../src/runtime/library-storage.js'

function shaOf(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

let dir = ''
let db: Database
let repo: Repository
let records: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-library-storage-'))
  records = join(dir, 'records')
  mkdirSync(records, { recursive: true })
  db = Database.open(join(records, 'records.sqlite'))
  repo = new Repository(db)
})

afterEach(() => {
  db.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

const BODY = `<!-- library
{
  "id": "a.b",
  "title": "标题",
  "status": "confirmed",
  "topics": ["t"],
  "summary": "摘要",
  "source": "owner-confirm:x",
  "updatedAt": "2026-12-04"
}
-->

# 标题

正文
`

describe('需求库正文存入系统目录', () => {
  it('rejects stale version writes and rolls back both the pointer and file on failure', () => {
    const input = {
      recordsRoot: records,
      repo,
      body: BODY,
      changeReason: '首次',
      changedBy: 'migration',
      now: '2026-12-04T00:00:00Z',
    }
    expect(publishLibraryEntry({ ...input, expected: null })).toMatchObject({
      ok: true,
      version: 1,
    })
    const second = { ...input, body: BODY.replace('正文', '第二版') }
    expect(publishLibraryEntry({ ...second, expected: null })).toMatchObject({ ok: false })
    expect(
      publishLibraryEntry({ ...second, expected: { version: 2, sha256: shaOf(BODY) } }),
    ).toMatchObject({ ok: false })
    expect(
      publishLibraryEntry({ ...second, expected: { version: 1, sha256: 'wrong' } }),
    ).toMatchObject({ ok: false })
    db.handle.exec(
      "CREATE TRIGGER fail_pointer BEFORE UPDATE ON library_entries BEGIN SELECT RAISE(ABORT,'pointer failure'); END",
    )
    expect(publishLibraryEntry(second)).toMatchObject({ ok: false })
    expect(repo.libraryStore.latestVersion('a.b')).toBe(1)
    expect(repo.libraryStore.byId('a.b')?.bodySha256).toBe(shaOf(BODY))
    expect(existsSync(libraryEntryPath(records, 'a.b', 2, shaOf(second.body)))).toBe(false)
  })

  it('按 id 生成版本路径，落在 records 下', () => {
    const path = libraryEntryPath(records, 'a.b', 1, 'f'.repeat(64))
    expect(path.replaceAll('\\', '/')).toContain('library/entries/a.b/')
    expect(path.startsWith(records)).toBe(true)
  })

  it('发布后文件存在且可读回', () => {
    const result = publishLibraryEntry({
      recordsRoot: records,
      repo,
      body: BODY,
      changeReason: '首次迁移',
      changedBy: 'migration:2026-12',
      now: '2026-12-04T00:00:00.000Z',
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(existsSync(result.path)).toBe(true)
    expect(readFileSync(result.path, 'utf8')).toContain('正文')
  })

  it('同一 id 再次发布产生新版本', () => {
    publishLibraryEntry({
      recordsRoot: records,
      repo,
      body: BODY,
      changeReason: '首次',
      changedBy: 'migration',
      now: '2026-12-04T00:00:00Z',
    })
    const second = publishLibraryEntry({
      recordsRoot: records,
      repo,
      body: BODY.replace('正文', '新正文'),
      changeReason: '更新',
      changedBy: 'owner',
      now: '2026-12-05T00:00:00Z',
    })
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.version).toBe(2)
  })

  it('拒绝空变更理由', () => {
    const result = publishLibraryEntry({
      recordsRoot: records,
      repo,
      body: BODY,
      changeReason: '  ',
      changedBy: 'migration',
      now: '2026-12-04T00:00:00Z',
    })
    expect(result.ok).toBe(false)
  })

  it('从系统读回条目，不依赖项目内文件', () => {
    publishLibraryEntry({
      recordsRoot: records,
      repo,
      body: BODY,
      changeReason: '首次迁移',
      changedBy: 'migration',
      now: '2026-12-04T00:00:00Z',
    })
    const loaded = loadLibraryFromStore(records, repo)
    expect(loaded.entries).toHaveLength(1)
    expect(loaded.entries[0]?.entry.id).toBe('a.b')
  })

  it('正文被篡改时读取失败而不是静默返回', () => {
    const result = publishLibraryEntry({
      recordsRoot: records,
      repo,
      body: BODY,
      changeReason: '首次',
      changedBy: 'migration',
      now: '2026-12-04T00:00:00Z',
    })
    if (!result.ok) return
    writeFileSync(result.path, BODY.replace('正文', '被篡改'), 'utf8')
    expect(() => loadLibraryFromStore(records, repo)).toThrow()
  })

  it('非法正文与版本文件冲突都返回失败而不是抛错', () => {
    expect(
      publishLibraryEntry({
        recordsRoot: records,
        repo,
        body: 'not a library entry',
        changeReason: '首次',
        changedBy: 'migration',
        now: '2026-12-04T00:00:00Z',
      }).ok,
    ).toBe(false)
    const first = publishLibraryEntry({
      recordsRoot: records,
      repo,
      body: BODY,
      changeReason: '首次',
      changedBy: 'migration',
      now: '2026-12-04T00:00:00Z',
    })
    if (!first.ok) return
    const second = BODY.replace('正文', '第二版')
    const secondPath = libraryEntryPath(records, 'a.b', 2, shaOf(second))
    mkdirSync(join(secondPath, '..'), { recursive: true })
    writeFileSync(secondPath, '占位', 'utf8')
    const conflict = publishLibraryEntry({
      recordsRoot: records,
      repo,
      body: second,
      changeReason: '更新',
      changedBy: 'owner',
      now: '2026-12-05T00:00:00Z',
    })
    expect(conflict.ok).toBe(false)
    if (conflict.ok) return
    expect(conflict.reason).toContain('版本文件已存在')
  })

  it('版本行登记失败时删除已写入的文件', () => {
    const insertVersion = repo.libraryStore.insertVersion.bind(repo.libraryStore)
    repo.libraryStore.insertVersion = () => {
      throw new Error('版本表写入失败')
    }
    try {
      const result = publishLibraryEntry({
        recordsRoot: records,
        repo,
        body: BODY,
        changeReason: '首次',
        changedBy: 'migration',
        now: '2026-12-04T00:00:00Z',
      })
      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(result.reason).toContain('登记版本失败')
      expect(existsSync(libraryEntryPath(records, 'a.b', 1, shaOf(BODY)))).toBe(false)
    } finally {
      repo.libraryStore.insertVersion = insertVersion
    }
  })

  it('缺版本行或正文缺失时装载失败，missing 条目被跳过', () => {
    repo.libraryStore.upsertOne(
      {
        entry: {
          ...parseLibraryEntry(BODY, 'library/entries/a.b/v0001.md'),
          entryVersion: 1,
          bodySha256: shaOf(BODY),
        },
        sha256: shaOf(BODY),
        bytes: BODY.length,
      },
      '2026-12-04T00:00:00Z',
    )
    expect(() => loadLibraryFromStore(records, repo)).toThrow()
  })

  it('missing 条目被跳过，版本正文缺失时报错', () => {
    const result = publishLibraryEntry({
      recordsRoot: records,
      repo,
      body: BODY,
      changeReason: '首次',
      changedBy: 'migration',
      now: '2026-12-04T00:00:00Z',
    })
    if (!result.ok) return
    const version = repo.libraryStore.version('a.b', 1)
    if (!version) throw new Error('缺少版本行')
    rmSync(join(records, version.path), { force: true })
    expect(() => loadLibraryFromStore(records, repo)).toThrow('正文缺失')
    repo.libraryStore.sync([], '2026-12-05T00:00:00Z')
    expect(loadLibraryFromStore(records, repo).entries).toHaveLength(0)
  })

  it('非 Error 抛出时把值转成原因文本', () => {
    const insertVersion = repo.libraryStore.insertVersion.bind(repo.libraryStore)
    repo.libraryStore.insertVersion = () => {
      throw '字符串错误'
    }
    try {
      const result = publishLibraryEntry({
        recordsRoot: records,
        repo,
        body: BODY,
        changeReason: '首次',
        changedBy: 'migration',
        now: '2026-12-04T00:00:00Z',
      })
      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(result.reason).toContain('字符串错误')
    } finally {
      repo.libraryStore.insertVersion = insertVersion
    }
  })
})
