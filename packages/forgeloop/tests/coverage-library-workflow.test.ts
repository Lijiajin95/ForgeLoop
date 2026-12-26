import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseLibraryEntry, type LibraryStatus } from '../src/domain/library.js'
import { Database } from '../src/records/db.js'
import { type LibraryEntryRow, LibraryStore } from '../src/records/library-store.js'
import { LibraryRebuildStore } from '../src/records/library-rebuild-store.js'
import { resolveLibraryVersion } from '../src/runtime/library-versions.js'

const now = '2026-12-20T00:00:00.000Z'
const id = 'rules.delivery'
let root: string
let db: Database
let library: LibraryStore

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-library-workflow-'))
  db = Database.open(':memory:')
  library = new LibraryStore(db)
})

afterEach(() => {
  db.close()
  rmSync(root, { recursive: true, force: true })
})

function document(status: LibraryStatus, source: string, entryId = id) {
  const header = {
    id: entryId,
    status,
    source,
    topics: ['delivery'],
    title: 'Delivery',
    summary: 'Verify the delivery package',
    updatedAt: now,
  }
  return '<!-- library\n' + JSON.stringify(header) + '\n-->\n\n交付包需要通过验证。\n'
}

function publish(status: LibraryStatus, source: string, content = document(status, source)) {
  const version = library.latestVersion(id) + 1
  const path = 'v' + version + '.md'
  writeFileSync(join(root, path), content)
  library.publishVersion(
    {
      id,
      version,
      status,
      domain: 'rule',
      bodySha256: createHash('sha256').update(content).digest('hex'),
      bytes: Buffer.byteLength(content),
      path,
      changeReason: 'Revise package requirements',
      changedBy: 'fixture',
      triggerReq: 'delivery',
      createdAt: now,
    },
    parseLibraryEntry(document(status, source), 'rules.md'),
  )
  const row = library.byId(id)
  if (!row) throw new Error('Missing entry')
  return row
}

function resolve(row: LibraryEntryRow) {
  return resolveLibraryVersion({ recordsRoot: root, library, row })
}

describe('version history and confirmation evidence', () => {
  it('keeps the last verifiable confirmation when later records have no basis or unreadable bodies', () => {
    const first = publish('confirmed', 'user:request')
    publish('confirmed', 'code:broken', 'invalid body')
    publish('draft', 'code:proposal')
    publish('superseded', 'code:archived')
    const latest = publish('confirmed', 'code:scanner')
    writeFileSync(join(root, 'v3.md'), 'altered')
    const result = resolve({ ...latest, confirmedVersion: 5, confirmedBy: '', confirmedAt: now })
    expect(result).toMatchObject({
      ok: true,
      value: {
        currentVersion: 1,
        confirmed: true,
        confirmationBasis: 'source:user:request',
        confirmedVersions: [{ version: 1, sha256: first.bodySha256 }],
        latestEditedVersion: 5,
        pendingVersion: 5,
        sha256: first.bodySha256,
      },
    })
    if (!result.ok) throw new Error('Expected confirmed fallback')
    expect(result.value.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'version-body-invalid', version: 2 }),
        expect.objectContaining({ kind: 'pending-draft-version', version: 3 }),
        expect.objectContaining({ kind: 'version-body-digest-mismatch', version: 3 }),
        expect.objectContaining({ kind: 'confirmation-basis-missing', version: 5 }),
        expect.objectContaining({ kind: 'confirmed-version-mismatch', version: 5 }),
        expect.objectContaining({ kind: 'index-metadata-stale', version: 1 }),
      ]),
    )
  })

  it('does not treat code provenance or an incomplete confirmation as human confirmation', () => {
    const row = publish('confirmed', 'code:scan')
    expect(
      resolve({ ...row, confirmedVersion: 1, confirmedBy: 'reviewer', confirmedAt: '  ' }),
    ).toMatchObject({
      ok: true,
      value: {
        currentVersion: 1,
        confirmed: false,
        confirmedVersions: [],
        confirmationBasis: '',
        issues: [{ kind: 'confirmation-basis-missing', version: 1 }],
      },
    })
    expect(
      resolve({ ...row, confirmedVersion: 1, confirmedBy: 'reviewer', confirmedAt: now }),
    ).toMatchObject({
      ok: true,
      value: {
        confirmed: true,
        confirmedVersion: 1,
        confirmationBasis: 'confirmed_version=1 by=reviewer at=' + now,
        issues: [],
      },
    })
  })

  it('does not silently fall back from a missing confirmed body to an earlier confirmation', () => {
    publish('confirmed', 'user:request')
    const latest = publish('confirmed', 'user:revision')
    db.prepare("UPDATE library_entry_versions SET path='missing.md' WHERE version=2").run()
    expect(resolve(latest)).toMatchObject({
      ok: false,
      latestConfirmedVersion: 1,
      latestEditedVersion: 2,
      issues: [{ kind: 'version-body-missing', version: 2 }],
    })
  })

  it.each([
    ['bad header', 'version-body-invalid'],
    [document('draft', 'code:scan', 'rules.other'), 'identity-mismatch'],
    [document('confirmed', 'code:scan'), 'version-status-mismatch'],
  ])('rejects a matching digest with invalid metadata (%s)', (content, kind) => {
    const row = publish('draft', 'code:scan', content)
    expect(resolve(row)).toMatchObject({ ok: false, issues: [{ kind, version: 1 }] })
  })

  it('requires a version record and a consistent index digest and provenance', () => {
    const row = publish('draft', 'code:scan')
    expect(resolve({ ...row, sha256: '0'.repeat(64) })).toMatchObject({
      ok: false,
      issues: [{ kind: 'index-digest-conflict', version: 1 }],
    })
    expect(resolve({ ...row, provenanceKind: 'user' })).toMatchObject({
      ok: false,
      issues: [{ kind: 'provenance-mismatch', version: 1 }],
    })
    expect(resolve({ ...row, id: 'missing.entry' })).toMatchObject({
      ok: false,
      indexedVersion: 1,
      historicalMaxVersion: 1,
      latestEditedVersion: 0,
      issues: [{ kind: 'version-record-missing' }],
    })
  })

  it('recognizes a stale source only from readable history with a matching digest, identity and status', () => {
    publish('draft', 'code:missing')
    publish('draft', 'code:tampered')
    publish('draft', 'code:broken', 'no metadata')
    publish('draft', 'code:other', document('draft', 'code:other', 'rules.other'))
    publish('draft', 'code:earlier')
    const row = publish('draft', 'code:latest')
    db.prepare("UPDATE library_entry_versions SET path='missing.md' WHERE version=1").run()
    writeFileSync(join(root, 'v2.md'), 'tampered')
    const legacy = { ...row, entryVersion: 0 }
    expect(resolve({ ...legacy, source: 'code:earlier' })).toMatchObject({
      ok: true,
      value: {
        currentVersion: 6,
        entry: { source: 'code:latest' },
        issues: [
          { kind: 'index-metadata-stale', version: 6 },
          { kind: 'index-version-stale', version: 6 },
        ],
      },
    })
    for (const source of ['code:missing', 'code:tampered', 'code:broken', 'code:other']) {
      expect(resolve({ ...legacy, source })).toMatchObject({
        ok: false,
        issues: [{ kind: 'source-mismatch', version: 6 }],
      })
    }
  })

  it('reports stale byte counts and status without reviving superseded requirements', () => {
    const first = publish('confirmed', 'user:request')
    const row = publish('superseded', 'code:retired')
    const body = document('superseded', 'code:retired')
    db.prepare('UPDATE library_entry_versions SET path=?,bytes=1 WHERE version=2').run(
      join(root, 'v2.md'),
    )
    expect(resolve({ ...row, status: first.status })).toMatchObject({
      ok: true,
      value: {
        currentVersion: 2,
        latestConfirmedVersion: 1,
        confirmed: false,
        pendingVersion: 0,
        bytes: Buffer.byteLength(body),
        entry: { status: 'superseded' },
        issues: [
          { kind: 'index-status-stale', version: 2 },
          { kind: 'version-bytes-mismatch', version: 2 },
        ],
      },
    })
  })
})

it('rejects a wrong digest or replayed proposal without replacing its original confirmation', () => {
  const store = new LibraryRebuildStore(db)
  db.prepare(
    "INSERT INTO library_rebuilds(run_id,project,status,stage,started_at) VALUES('scan','p','done','done',?)",
  ).run(now)
  const key = { runId: 'scan', entryId: id, digest: 'a'.repeat(64) }
  store.saveProposals('p', [
    {
      ...key,
      kind: 'stale',
      baseVersion: 0,
      baseSha256: '',
      draftBody: '',
      sourceJson: '[]',
      reason: 'retired',
      confirmedAt: '',
    },
  ])
  expect(() =>
    store.recordConfirmation('p', { ...key, digest: 'b'.repeat(64) }, 'fixture', now),
  ).toThrow('提案已过期')
  expect(store.pendingProposals('p')).toMatchObject([key])
  store.recordConfirmation('p', key, 'fixture', now)
  expect(store.pendingProposals('p')).toEqual([])
  expect(() => store.recordConfirmation('p', key, 'fixture', '2026-12-21T00:00:00.000Z')).toThrow(
    '提案已处理或已变化',
  )
  expect(store.proposal('p', key)).toMatchObject({ confirmedAt: now })
})
