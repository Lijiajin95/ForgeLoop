import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { libraryStamp } from '../src/records/architecture-mainline.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { semanticLibraryInput } from '../src/runtime/architecture-semantic-input.js'
import { publishLibraryEntry } from '../src/runtime/library-storage.js'

const project = 'p'
const sha = 'a'.repeat(40)
const file = 'src/a.ts'

function entryBody(input: {
  readonly id: string
  readonly status: 'confirmed' | 'draft' | 'superseded'
  readonly source: string
  readonly date: string
  readonly text: string
}) {
  return (
    '<!-- library\n' +
    JSON.stringify({
      id: input.id,
      status: input.status,
      title: input.id,
      source: input.source,
      topics: ['rule'],
      summary: input.id,
      updatedAt: input.date,
    }) +
    '\n-->\n\n' +
    input.text
  )
}

it('invalidates the library stamp when a metadata repair changes semantic input', () => {
  const root = mkdtempSync(join(tmpdir(), 'mbb-stamp-'))
  const db = Database.open(join(root, 'projects', project, 'records.sqlite'))
  const repo = new Repository(db)
  try {
    const id = 'rules.map'
    const published = publishLibraryEntry({
      repo,
      recordsRoot: root,
      body: entryBody({
        id,
        status: 'confirmed',
        source: 'user:fixture',
        date: '2026-12-10',
        text: '[git] ' + sha + ' · ' + file + ' · 2026-12-10',
      }),
      changeReason: 'fixture',
      changedBy: 'fixture',
      now: '2026-12-10T00:00:00.000Z',
    })
    if (!published.ok) throw new Error(published.reason)
    const version = repo.libraryStore.version(id, 1)
    if (!version) throw new Error('missing version')
    db.handle
      .prepare("UPDATE library_entries SET source='code:stale', provenance_kind='code' WHERE id=?")
      .run(id)
    const input = {
      recordsRoot: root,
      project,
      cutoff: '2026-12-12T00:00:00.000Z',
      commits: [{ sha, files: [file] }],
      productionFiles: [file],
    }
    const stale = semanticLibraryInput(input)
    expect(stale.library).toEqual([])
    expect(stale.diagnostics.length).toBeGreaterThan(0)
    const before = libraryStamp(repo.architectureP1.db, project)
    const beforeAll = before.all
    const beforeAt = before.at(input.cutoff)
    repo.libraryStore.reconcileVersioned(
      [
        {
          id,
          version: 1,
          bodySha256: version.bodySha256,
          bytes: version.bytes,
          source: 'user:fixture',
          provenanceKind: 'user',
          status: 'confirmed',
        },
      ],
      '2026-12-12T00:00:00.000Z',
    )
    const repaired = semanticLibraryInput(input)
    expect(repaired.library.map((item) => item.id)).toEqual([id])
    expect(repaired.citations).toHaveLength(1)
    const after = libraryStamp(repo.architectureP1.db, project)
    expect(after.all).not.toBe(beforeAll)
    expect(after.at(input.cutoff)).not.toBe(beforeAt)
  } finally {
    repo.close()
    rmSync(root, { recursive: true, force: true })
  }
})

it('keeps a historical confirmed version when a later confirmation advances the entry pointer', () => {
  const root = mkdtempSync(join(tmpdir(), 'mbb-confirmed-'))
  const db = Database.open(join(root, 'projects', project, 'records.sqlite'))
  const repo = new Repository(db)
  try {
    const id = 'rules.history'
    const publish = (date: string, text: string) => {
      const result = publishLibraryEntry({
        repo,
        recordsRoot: root,
        body: entryBody({
          id,
          status: 'confirmed',
          source: 'code:legacy',
          date,
          text,
        }),
        changeReason: 'fixture',
        changedBy: 'fixture',
        now: date + 'T00:00:00.000Z',
      })
      if (!result.ok) throw new Error(result.reason)
    }
    publish('2026-12-10', 'revision 10')
    db.handle
      .prepare(
        "UPDATE library_entries SET confirmed_version=1, confirmed_by='owner', confirmed_at='2026-12-11T00:00:00.000Z' WHERE id=?",
      )
      .run(id)
    const input = {
      recordsRoot: root,
      project,
      cutoff: '2026-12-12T12:00:00.000Z',
      commits: [],
    }
    const before = semanticLibraryInput(input).library.find((item) => item.id === id)
    expect(before).toMatchObject({
      status: 'confirmed',
      versions: [{ version: 1, status: 'confirmed' }],
    })
    publish('2026-12-13', 'revision 13')
    db.handle
      .prepare(
        "UPDATE library_entries SET confirmed_version=2, confirmed_by='owner', confirmed_at='2026-12-13T00:00:00.000Z' WHERE id=?",
      )
      .run(id)
    const after = semanticLibraryInput(input).library.find((item) => item.id === id)
    expect(after).toMatchObject({
      status: 'confirmed',
      versions: [{ version: 1, status: 'confirmed' }],
    })
  } finally {
    repo.close()
    rmSync(root, { recursive: true, force: true })
  }
})
