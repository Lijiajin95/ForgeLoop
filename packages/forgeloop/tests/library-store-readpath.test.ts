import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { publishLibraryEntry, loadLibraryFromStore } from '../src/runtime/library-storage.js'
import { readLibraryDocument, refreshLibraryIndex } from '../src/runtime/library-docs.js'
import { requireValue } from './support/runtime.js'

let dir = ''
let records = ''
let db: Database
let repo: Repository

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-readpath-'))
  records = join(dir, 'records')
  mkdirSync(records, { recursive: true })
  db = Database.open(join(records, 'records.sqlite'))
  repo = new Repository(db)
})

afterEach(() => {
  db.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function bodyOf(id: string, text: string): string {
  return `<!-- library
{
  "id": "${id}",
  "title": "${id} 标题",
  "status": "confirmed",
  "topics": ["t"],
  "summary": "摘要",
  "source": "owner-confirm:req-1",
  "updatedAt": "2026-12-04"
}
-->

# ${id}

${text}
`
}

function seed(id: string, text: string): void {
  const result = publishLibraryEntry({
    recordsRoot: records,
    repo,
    body: bodyOf(id, text),
    changeReason: '从项目文档迁入',
    changedBy: 'migration:project',
    now: '2026-12-04T00:00:00.000Z',
  })
  if (!result.ok) throw new Error(result.reason)
}

describe('需求库读取以系统存储为准', () => {
  it('存储条目缺少正文摘要时按正文计算，等字节的正文变化会改变分析摘要', () => {
    seed('product.goals', '目标正文AAAA。')
    const first = refreshLibraryIndex({
      recordsRoot: records,
      projectPath: dir,
      repo,
      now: '2026-12-05T00:00:00.000Z',
    })
    const firstEntry = first.entries.find((item) => item.entry.id === 'product.goals')
    expect(firstEntry?.entry.bodySha256).toBeTruthy()
    expect(firstEntry?.sha256).toBe(firstEntry?.entry.bodySha256)

    seed('product.goals', '目标正文BBBB。')
    const second = refreshLibraryIndex({
      recordsRoot: records,
      projectPath: dir,
      repo,
      now: '2026-12-05T00:00:01.000Z',
    })
    const secondEntry = second.entries.find((item) => item.entry.id === 'product.goals')
    expect(secondEntry?.entry.bodySha256).toBeTruthy()
    expect(secondEntry?.entry.bodySha256).not.toBe(firstEntry?.entry.bodySha256)
    expect(secondEntry?.sha256).not.toBe(firstEntry?.sha256)
    expect(secondEntry?.sha256).toBeTruthy()
  })

  it('项目内没有 Markdown 时仍能从系统存储读出条目', () => {
    seed('product.goals', '目标正文。')
    const loaded = refreshLibraryIndex({
      recordsRoot: records,
      projectPath: dir,
      repo,
      now: '2026-12-05T00:00:00.000Z',
    })
    expect(loaded.entries.map(({ entry }) => entry.id)).toEqual(['product.goals'])
    expect(loaded.warnings).toEqual([])
  })

  it('按 id 读取的正文来自系统存储的版本文件', () => {
    seed('rules.input-triage', '先判重再判范围。')
    const found = readLibraryDocument({
      recordsRoot: records,
      projectPath: dir,
      id: 'rules.input-triage',
      repo,
    })
    expect(found).not.toBeNull()
    expect(requireValue(found).content).toContain('先判重再判范围。')
    expect(requireValue(found).entry.id).toBe('rules.input-triage')
  })

  it('系统存储为空时回落到项目内 Markdown 引导', () => {
    const target = join(dir, 'docs/product/library/bootstrap.md')
    mkdirSync(join(dir, 'docs/product/library'), { recursive: true })
    writeFileSync(target, bodyOf('bootstrap.entry', '引导正文。'), 'utf8')
    const loaded = refreshLibraryIndex({
      recordsRoot: records,
      projectPath: dir,
      repo,
      now: '2026-12-05T00:00:00.000Z',
    })
    expect(loaded.entries.map(({ entry }) => entry.id)).toEqual(['bootstrap.entry'])
    expect(repo.libraryStore.byId('bootstrap.entry')?.missing).toBe(false)
  })

  it('读取系统存储不会把其它条目标记为缺失', () => {
    seed('a.one', '一。')
    seed('a.two', '二。')
    expect(repo.libraryStore.list().filter((row) => row.missing)).toHaveLength(0)
    refreshLibraryIndex({
      recordsRoot: records,
      projectPath: dir,
      repo,
      now: '2026-12-05T00:00:00.000Z',
    })
    expect(repo.libraryStore.list().filter((row) => row.missing)).toHaveLength(0)
  })

  it('系统存储声明的版本正文缺失时读取失败而不是静默跳过', () => {
    seed('a.broken', '正文。')
    const row = requireValue(repo.libraryStore.byId('a.broken'))
    const version = requireValue(repo.libraryStore.version('a.broken', row.entryVersion))
    rmSync(join(records, version.path), { force: true })
    expect(() => loadLibraryFromStore(records, repo)).toThrow('正文缺失')
    expect(() =>
      refreshLibraryIndex({
        recordsRoot: records,
        projectPath: dir,
        repo,
        now: '2026-12-05T00:00:00.000Z',
      }),
    ).toThrow('正文缺失')
  })
})
