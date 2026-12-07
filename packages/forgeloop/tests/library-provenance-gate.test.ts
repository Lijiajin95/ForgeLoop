import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { refreshLibraryIndex, loadLibrary } from '../src/runtime/library-docs.js'
import { provenanceOfSource } from '../src/domain/library.js'

let dir = ''
let db: Database
let repo: Repository

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-provenance-gate-'))
  db = Database.open(join(dir, 'records.sqlite'))
  repo = new Repository(db)
  mkdirSync(join(dir, 'docs/product/library'), { recursive: true })
})

afterEach(() => {
  db.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function writeEntry(id: string, source: string): void {
  writeFileSync(
    join(dir, `docs/product/library/${id}.md`),
    `<!-- library
{
  "id": "${id}",
  "title": "${id}",
  "status": "confirmed",
  "topics": ["${id}"],
  "summary": "摘要",
  "source": "${source}",
  "updatedAt": "2026-12-04"
}
-->

# ${id}

正文
`,
    'utf8',
  )
}

describe('source 到 provenance 的派生', () => {
  it('owner-confirm 与 owner-answer 视为 user', () => {
    expect(provenanceOfSource('owner-confirm:web-decision:x')).toBe('user')
    expect(provenanceOfSource('owner-answer:req-1#Q1-1')).toBe('user')
    expect(provenanceOfSource('user:manual')).toBe('user')
  })

  it('library-rebuild 视为 code', () => {
    expect(provenanceOfSource('library-rebuild:lrb-2026#entry')).toBe('code')
  })

  it('无法识别的来源返回 unknown', () => {
    expect(provenanceOfSource('docs/product/product.md')).toBe('unknown')
    expect(provenanceOfSource('')).toBe('unknown')
    expect(provenanceOfSource('legacy:whatever')).toBe('unknown')
  })
})

describe('来源拦截在需求库同步入口生效', () => {
  it('只带文档引用的条目被拒绝写入索引', () => {
    writeEntry('doc-only', 'docs/product/product.md')
    expect(() =>
      refreshLibraryIndex({
        recordsRoot: dir,
        projectPath: dir,
        repo,
        now: '2026-12-04T00:00:00.000Z',
      }),
    ).toThrow('来源无法核实')
    expect(repo.libraryStore.byId('doc-only')).toBeNull()
  })

  it('user 来源条目可以写入索引', () => {
    writeEntry('from-owner', 'owner-confirm:web-decision:x')
    const loaded = refreshLibraryIndex({
      recordsRoot: dir,
      projectPath: dir,
      repo,
      now: '2026-12-04T00:00:00.000Z',
    })
    expect(loaded.entries).toHaveLength(1)
    expect(repo.libraryStore.byId('from-owner')?.provenanceKind).toBe('user')
  })

  it('code 来源条目可以写入索引', () => {
    writeEntry('from-code', 'library-rebuild:lrb-1#x')
    refreshLibraryIndex({
      recordsRoot: dir,
      projectPath: dir,
      repo,
      now: '2026-12-04T00:00:00.000Z',
    })
    expect(repo.libraryStore.byId('from-code')?.provenanceKind).toBe('code')
  })

  it('混入一条 unknown 时整批同步失败且不落库', () => {
    writeEntry('ok-owner', 'owner-confirm:x')
    writeEntry('bad-doc', 'docs/product/product.md')
    expect(() =>
      refreshLibraryIndex({
        recordsRoot: dir,
        projectPath: dir,
        repo,
        now: '2026-12-04T00:00:00.000Z',
      }),
    ).toThrow()
    expect(repo.libraryStore.byId('ok-owner')).toBeNull()
  })
})

describe('解析层保留来源字段', () => {
  it('loadLibrary 读出的条目带 provenanceKind', () => {
    writeEntry('a', 'owner-confirm:x')
    const loaded = loadLibrary(dir)
    expect(loaded.entries[0]?.entry.provenanceKind).toBe('user')
  })
})
