import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { LibraryStore, type LibrarySyncEntry } from '../src/records/library-store.js'
import type { LibraryEntry } from '../src/domain/library.js'

let dir = ''
let db: Database
let store: LibraryStore

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-library-store-'))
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
    topics: ['a', 'b'],
    summary: 'A 摘要',
    path: 'docs/product/library/a.md',
    ref: '',
    always: false,
    source: 'docs/product/product.md',
    provenanceKind: 'code',
    updatedAt: '2026-11-13',
    body: '正文',
    ...overrides,
  }
}

function syncEntry(value: LibraryEntry, sha256 = 'aa', bytes = 2): LibrarySyncEntry {
  return { entry: value, sha256, bytes }
}

describe('library index store', () => {
  it('refuses an imported draft without a provenance kind before storing it', () => {
    const draft = entry({ provenanceKind: undefined })
    expect(() => store.upsertOne(syncEntry(draft), 't1')).toThrow('来源无法核实')
    expect(store.byId(draft.id)).toBeNull()
  })

  it('preserves confirmed content across stale writes and project-file refreshes', () => {
    const version = {
      id: 'a',
      version: 1,
      status: 'confirmed',
      domain: 'rule',
      bodySha256: 'digest',
      bytes: 4,
      path: 'entries/a/1.md',
      changeReason: 'publish',
      changedBy: 'editor',
      triggerReq: '',
      createdAt: 't1',
    } as const
    store.publishVersion(version, entry(), null)
    const expected = { version: 1, sha256: 'digest' }
    expect(() => store.publishVersion({ ...version, version: 3 }, entry(), expected)).toThrow(
      '版本号已变化',
    )
    expect(() =>
      store.publishVersion({ ...version, version: 2 }, entry({ status: 'draft' }), expected),
    ).toThrow('不能将已确认条目降级')
    for (const number of [0, -1, 1.5]) {
      expect(() => store.insertVersion({ ...version, version: number })).toThrow(
        '版本号必须是正整数',
      )
    }
    store.syncProjectFiles(
      [
        syncEntry(entry({ title: 'legacy' })),
        syncEntry(entry({ id: 'b', bodySha256: 'unpublished' })),
      ],
      't2',
    )
    expect(store.byId('a')).toMatchObject({
      title: 'A',
      status: 'confirmed',
      entryVersion: 1,
      missing: false,
    })
    expect(store.byId('b')).toBeNull()
    expect(store.versions('a')).toHaveLength(1)
    for (const always of [true, false]) {
      store.reconcileVersioned(
        [{ ...version, source: 'code', provenanceKind: 'code', always }],
        't3',
      )
      expect(store.byId('a')?.always).toBe(always)
    }
  })

  it('restores a missing published entry without replacing its version with a scanned draft', () => {
    const version = {
      id: 'a',
      version: 1,
      status: 'confirmed',
      domain: 'rule',
      bodySha256: 'published-digest',
      bytes: 6,
      path: 'entries/a/1.md',
      changeReason: 'publish',
      changedBy: 'editor',
      triggerReq: '',
      createdAt: 't1',
    } as const
    store.publishVersion(version, entry({ title: 'Published' }), null)
    store.sync([], 't2')
    expect(store.byId('a')?.missing).toBe(true)

    store.sync(
      [
        syncEntry(entry({ title: 'Old draft', status: 'draft' }), 'stale-digest', 91),
        syncEntry(entry({ id: 'b', title: 'New source' }), 'new-digest', 10),
      ],
      't3',
    )
    expect(store.byId('a')).toMatchObject({
      title: 'Published',
      status: 'confirmed',
      entryVersion: 1,
      sha256: 'published-digest',
      bodySha256: 'published-digest',
      bytes: 6,
      missing: false,
      syncedAt: 't3',
    })
    expect(store.versions('a')).toEqual([version])
    expect(store.byId('b')).toMatchObject({
      title: 'New source',
      sha256: 'new-digest',
      missing: false,
      syncedAt: 't3',
    })
  })

  it('round-trips entries and reads one by id', () => {
    store.sync(
      [
        syncEntry(entry({ id: 'a', always: true }), 'sha-a', 10),
        syncEntry(entry({ id: 'b', status: 'draft', ref: 'docs/product/b.md' }), 'sha-b', 20),
      ],
      '2026-11-13T00:00:00.000Z',
    )
    expect(store.list().map((row) => row.id)).toEqual(['a', 'b'])
    expect(store.byId('a')).toMatchObject({
      id: 'a',
      status: 'confirmed',
      topics: ['a', 'b'],
      always: true,
      sha256: 'sha-a',
      bytes: 10,
      missing: false,
      syncedAt: '2026-11-13T00:00:00.000Z',
    })
    expect(store.byId('b')).toMatchObject({
      status: 'draft',
      ref: 'docs/product/b.md',
      always: false,
    })
    expect(store.byId('missing')).toBeNull()
  })

  it('marks removed entries missing and clears the flag on return', () => {
    store.sync([syncEntry(entry({ id: 'a' })), syncEntry(entry({ id: 'b' }))], 't1')
    store.sync([syncEntry(entry({ id: 'a' }))], 't2')
    expect(store.byId('a')?.missing).toBe(false)
    expect(store.byId('b')?.missing).toBe(true)

    store.sync([syncEntry(entry({ id: 'a' })), syncEntry(entry({ id: 'b' }))], 't3')
    expect(store.byId('b')?.missing).toBe(false)
  })

  it('marks every entry missing when the library is emptied', () => {
    store.sync([syncEntry(entry({ id: 'a' }))], 't1')
    store.sync([], 't2')
    expect(store.list().every((row) => row.missing)).toBe(true)
  })

  it('fails closed when a stored row is corrupted', () => {
    store.sync([syncEntry(entry({ id: 'a' }))], 't1')
    db.prepare("UPDATE library_entries SET status = 'active' WHERE id = 'a'").run()
    expect(() => store.byId('a')).toThrow('status 取值非法')

    db.prepare(
      "UPDATE library_entries SET status = 'confirmed', topics_json = 'x' WHERE id = 'a'",
    ).run()
    expect(() => store.byId('a')).toThrow('topics_json')
  })
})
