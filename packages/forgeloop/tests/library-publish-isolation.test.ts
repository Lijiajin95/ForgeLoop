import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { loadLibraryFromStore, publishLibraryEntry } from '../src/runtime/library-storage.js'

let dir = ''
let records = ''
let db: Database
let repo: Repository

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-missing-flag-'))
  records = join(dir, 'records')
  mkdirSync(records, { recursive: true })
  db = Database.open(join(records, 'records.sqlite'))
  repo = new Repository(db)
})

afterEach(() => {
  db.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function body(id: string): string {
  return `<!-- library
{
  "id": "${id}",
  "title": "${id}",
  "status": "confirmed",
  "topics": ["${id}"],
  "summary": "摘要",
  "source": "owner-confirm:x",
  "updatedAt": "2026-12-04"
}
-->

# ${id}
`
}

describe('逐条发布不误标记其它条目缺失', () => {
  it('连续发布 3 条后仍能读回 3 条', () => {
    for (const id of ['a.one', 'b.two', 'c.three']) {
      const result = publishLibraryEntry({
        recordsRoot: records,
        repo,
        body: body(id),
        changeReason: '迁移',
        changedBy: 'migration',
        now: '2026-12-04T00:00:00.000Z',
      })
      expect(result.ok).toBe(true)
    }
    const loaded = loadLibraryFromStore(records, repo)
    expect(loaded.entries).toHaveLength(3)
    expect(loaded.entries.map((item) => item.entry.id).sort()).toEqual([
      'a.one',
      'b.two',
      'c.three',
    ])
  })

  it('全量 sync 仍按“未出现即缺失”判定', () => {
    publishLibraryEntry({
      recordsRoot: records,
      repo,
      body: body('keep.me'),
      changeReason: '迁移',
      changedBy: 'migration',
      now: '2026-12-04T00:00:00.000Z',
    })
    repo.libraryStore.sync([], '2026-12-05T00:00:00.000Z')
    expect(repo.libraryStore.byId('keep.me')?.missing).toBe(true)
  })
})
