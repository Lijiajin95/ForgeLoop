import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { LibraryStore, type LibrarySyncEntry } from '../src/records/library-store.js'
import { RuleViolationError } from '../src/domain/errors.js'
import {
  domainOf,
  gatesClarification,
  isEntryProvenance,
  type LibraryEntry,
} from '../src/domain/library.js'

let dir = ''
let db: Database
let store: LibraryStore

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-library-provenance-'))
  db = Database.open(join(dir, 'records.sqlite'))
  store = new LibraryStore(db)
})

afterEach(() => {
  db.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function entry(overrides: Partial<LibraryEntry> = {}): LibraryEntry {
  return {
    id: 'a',
    title: 'A',
    status: 'confirmed',
    topics: ['a'],
    summary: '摘要',
    path: 'docs/product/library/a.md',
    ref: '',
    always: false,
    source: 'migration:2026-12',
    updatedAt: '2026-12-04',
    body: '正文',
    domain: 'rule',
    provenanceKind: 'code',
    provenanceDetail: '{}',
    entryVersion: 1,
    bodySha256: 'e'.repeat(64),
    ...overrides,
  }
}

function sync(items: readonly LibraryEntry[]): void {
  const entries: LibrarySyncEntry[] = items.map((item) => ({
    entry: item,
    sha256: 'f'.repeat(64),
    bytes: 4,
  }))
  store.sync(entries, '2026-12-04T00:00:00.000Z')
}

describe('需求库来源字段', () => {
  it('持久化 user 与 code 两种来源', () => {
    sync([entry({ id: 'a', provenanceKind: 'user' }), entry({ id: 'b', provenanceKind: 'code' })])
    expect(store.byId('a')?.provenanceKind).toBe('user')
    expect(store.byId('b')?.provenanceKind).toBe('code')
  })

  // 入库前来源审查（拒绝 unknown 写入）在批次 2 与全部写入方改造同批启用。
  it('持久化 unknown 取值但不由本层拦截（审查在批次 2 启用）', () => {
    sync([entry({ id: 'c', provenanceKind: 'unknown' })])
    expect(store.byId('c')?.provenanceKind).toBe('unknown')
  })

  it('拒绝未知的 domain 取值', () => {
    expect(() => domainOf('bogus')).toThrow('domain 取值非法')
  })

  it('只有纯说明性领域不参与澄清闸门', () => {
    expect(gatesClarification('rule')).toBe(true)
    expect(gatesClarification('design')).toBe(true)
    expect(gatesClarification('reference')).toBe(false)
  })

  it('只把 user 与 code 视为可入库来源', () => {
    expect(isEntryProvenance('user')).toBe(true)
    expect(isEntryProvenance('code')).toBe(true)
    expect(isEntryProvenance('unknown')).toBe(false)
  })

  it('未给出 domain 时按 rule 入库', () => {
    sync([entry({ id: 'e', domain: undefined })])
    expect(store.byId('e')?.domain).toBe('rule')
  })
})

describe('需求库版本指针', () => {
  it('同步时写入当前版本号与正文摘要', () => {
    sync([entry({ id: 'a', entryVersion: 2, bodySha256: 'a'.repeat(64) })])
    expect(store.byId('a')?.entryVersion).toBe(2)
    expect(store.byId('a')?.bodySha256).toBe('a'.repeat(64))
  })

  it('缺少版本记录时读取返回空', () => {
    sync([entry({ id: 'a', entryVersion: 7 })])
    expect(store.version('a', 7)).toBeNull()
  })

  it('写入版本行后可按下标读取', () => {
    store.insertVersion({
      id: 'a',
      version: 1,
      status: 'confirmed',
      domain: 'rule',
      bodySha256: 'b'.repeat(64),
      bytes: 10,
      path: 'library/entries/a/v0001-bbbbbbbb.md',
      changeReason: '首次迁移',
      changedBy: 'migration:2026-12',
      triggerReq: '',
      createdAt: '2026-12-04T00:00:00.000Z',
    })
    expect(store.version('a', 1)?.changeReason).toBe('首次迁移')
    expect(store.latestVersion('a')).toBe(1)
  })

  it('拒绝同一 id 同一版本重复写入', () => {
    const row = {
      id: 'a',
      version: 1,
      status: 'confirmed' as const,
      domain: 'rule' as const,
      bodySha256: 'b'.repeat(64),
      bytes: 10,
      path: 'library/entries/a/v0001-bbbbbbbb.md',
      changeReason: '首次迁移',
      changedBy: 'migration:2026-12',
      triggerReq: '',
      createdAt: '2026-12-04T00:00:00.000Z',
    }
    store.insertVersion(row)
    expect(() => store.insertVersion({ ...row, changeReason: '重复' })).toThrow()
  })

  it('拒绝空的变更理由', () => {
    expect(() =>
      store.insertVersion({
        id: 'a',
        version: 1,
        status: 'confirmed',
        domain: 'rule',
        bodySha256: 'b'.repeat(64),
        bytes: 10,
        path: 'library/entries/a/v0001-bbbbbbbb.md',
        changeReason: '   ',
        changedBy: 'migration:2026-12',
        triggerReq: '',
        createdAt: '2026-12-04T00:00:00.000Z',
      }),
    ).toThrow(RuleViolationError)
  })
})
