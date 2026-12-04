import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import {
  libraryEntryPath,
  loadLibraryFromStore,
  publishLibraryEntry,
} from '../src/runtime/library-storage.js'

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
      recordsRoot: records, repo, body: BODY,
      changeReason: '首次', changedBy: 'migration', now: '2026-12-04T00:00:00Z',
    })
    const second = publishLibraryEntry({
      recordsRoot: records, repo, body: BODY.replace('正文', '新正文'),
      changeReason: '更新', changedBy: 'owner', now: '2026-12-05T00:00:00Z',
    })
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.version).toBe(2)
  })

  it('拒绝空变更理由', () => {
    const result = publishLibraryEntry({
      recordsRoot: records, repo, body: BODY,
      changeReason: '  ', changedBy: 'migration', now: '2026-12-04T00:00:00Z',
    })
    expect(result.ok).toBe(false)
  })

  it('从系统读回条目，不依赖项目内文件', () => {
    publishLibraryEntry({
      recordsRoot: records, repo, body: BODY,
      changeReason: '首次迁移', changedBy: 'migration', now: '2026-12-04T00:00:00Z',
    })
    const loaded = loadLibraryFromStore(records, repo)
    expect(loaded.entries).toHaveLength(1)
    expect(loaded.entries[0]?.entry.id).toBe('a.b')
  })

  it('正文被篡改时读取失败而不是静默返回', () => {
    const result = publishLibraryEntry({
      recordsRoot: records, repo, body: BODY,
      changeReason: '首次', changedBy: 'migration', now: '2026-12-04T00:00:00Z',
    })
    if (!result.ok) return
    writeFileSync(result.path, BODY.replace('正文', '被篡改'), 'utf8')
    expect(() => loadLibraryFromStore(records, repo)).toThrow()
  })
})
