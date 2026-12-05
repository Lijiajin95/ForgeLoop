import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { publishLibraryEntry } from '../src/runtime/library-storage.js'
import { diffLibraryVersions, historyOf } from '../src/runtime/library-history.js'

let dir = ''
let records = ''
let db: Database
let repo: Repository

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-history-'))
  records = join(dir, 'records')
  mkdirSync(records, { recursive: true })
  db = Database.open(join(records, 'records.sqlite'))
  repo = new Repository(db)
})

afterEach(() => {
  db.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function body(id: string, text: string): string {
  return `<!-- library
{
  "id": "${id}",
  "title": "${id}",
  "status": "confirmed",
  "domain": "rule",
  "topics": ["t"],
  "summary": "摘要",
  "source": "owner-confirm:x",
  "updatedAt": "2026-12-04"
}
-->

# ${id}

${text}
`
}

function publish(text: string, changeReason: string): void {
  const result = publishLibraryEntry({
    recordsRoot: records,
    repo,
    body: body('a.b', text),
    changeReason,
    changedBy: 'owner',
    now: '2026-12-04T00:00:00.000Z',
  })
  if (!result.ok) throw new Error(result.reason)
}

describe('版本历史', () => {
  it('列出所有版本及其变更理由', () => {
    publish('第一版', '建立')
    publish('第二版', '修订')
    const rows = historyOf(records, repo, 'a.b')
    expect(rows).toHaveLength(2)
    expect(rows[0]?.changeReason).toBe('建立')
    expect(rows[1]?.changeReason).toBe('修订')
  })

  it('不存在的条目返回空历史', () => {
    expect(historyOf(records, repo, 'missing')).toEqual([])
  })

  it('两个版本之间给出差异', () => {
    publish('第一版', '建立')
    publish('第二版', '修订')
    const diff = diffLibraryVersions({ recordsRoot: records, repo, id: 'a.b', from: 1, to: 2 })
    expect(diff.summary.changed).toBe(true)
    expect(diff.summary.added).toBeGreaterThan(0)
    expect(diff.summary.removed).toBeGreaterThan(0)
  })

  it('相同版本比对无差异', () => {
    publish('第一版', '建立')
    const diff = diffLibraryVersions({ recordsRoot: records, repo, id: 'a.b', from: 1, to: 1 })
    expect(diff.summary.changed).toBe(false)
  })

  it('版本不存在时拒绝比对', () => {
    publish('第一版', '建立')
    expect(() =>
      diffLibraryVersions({ recordsRoot: records, repo, id: 'a.b', from: 1, to: 99 }),
    ).toThrow()
  })

  it('条目不存在时拒绝比对', () => {
    expect(() =>
      diffLibraryVersions({ recordsRoot: records, repo, id: 'missing', from: 1, to: 2 }),
    ).toThrow()
  })

  it('版本正文缺失时拒绝比对', () => {
    publish('第一版', '建立')
    const version = repo.libraryStore.version('a.b', 1)
    if (!version) throw new Error('缺少版本行')
    rmSync(join(records, version.path), { force: true })
    expect(() =>
      diffLibraryVersions({ recordsRoot: records, repo, id: 'a.b', from: 1, to: 1 }),
    ).toThrow('正文缺失')
  })

  it('旧版绝对路径的版本行仍能读取', () => {
    const legacyDir = join(records, 'legacy')
    mkdirSync(legacyDir, { recursive: true })
    const legacyPath = join(legacyDir, 'v0001.md')
    writeFileSync(legacyPath, body('legacy', '旧版正文'), 'utf8')
    repo.libraryStore.insertVersion({
      id: 'legacy',
      version: 1,
      status: 'confirmed',
      domain: 'rule',
      bodySha256: 'legacy-sha',
      bytes: 10,
      path: legacyPath,
      changeReason: '迁移',
      changedBy: 'owner',
      triggerReq: '',
      createdAt: '2026-12-04T00:00:00.000Z',
    })
    const diff = diffLibraryVersions({ recordsRoot: records, repo, id: 'legacy', from: 1, to: 1 })
    expect(diff.summary.changed).toBe(false)
  })
})
