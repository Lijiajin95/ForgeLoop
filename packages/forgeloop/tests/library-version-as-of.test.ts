import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { semanticLibraryInput } from '../src/runtime/architecture-semantic-input.js'
import { publishLibraryEntry } from '../src/runtime/library-storage.js'

const project = 'example'
const commits: never[] = []

function day(value: number): string {
  return `2026-12-${String(value).padStart(2, '0')}T00:00:00.000Z`
}

function document(
  id: string,
  status: 'confirmed' | 'draft' | 'superseded',
  source: string,
  text: string,
): string {
  return (
    '<!-- library\n' +
    JSON.stringify({
      id,
      status,
      title: id,
      source,
      topics: ['rule'],
      summary: id,
      updatedAt: '2026-12-01',
    }) +
    '\n-->\n\n' +
    text +
    '\n'
  )
}

let root = ''
let db: Database
let repo: Repository

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'fl-version-as-of-'))
  db = Database.open(join(root, 'projects', project, 'records.sqlite'))
  repo = new Repository(db)
})

afterEach(() => {
  db.close()
  rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function publish(
  id: string,
  revision: number,
  content: {
    readonly status: 'confirmed' | 'draft' | 'superseded'
    readonly source: string
    readonly text: string
  },
) {
  const result = publishLibraryEntry({
    repo,
    recordsRoot: root,
    body: document(id, content.status, content.source, content.text),
    changeReason: 'fixture revision',
    changedBy: 'fixture',
    now: day(revision),
  })
  if (!result.ok) throw new Error(result.reason)
  return result
}

function at(revision: number) {
  return semanticLibraryInput({
    recordsRoot: root,
    project,
    cutoff: day(revision),
    commits,
  })
}

function entryAt(id: string, revision: number) {
  return at(revision).library.find((item) => item.id === id)
}

describe('as-of library version evidence', () => {
  it('keeps an earlier owner-confirmed revision confirmed after a later confirmation advances the pointer', () => {
    publish('rules.ship', 10, { status: 'confirmed', source: 'owner-confirm:test', text: 'first' })
    publish('rules.ship', 12, { status: 'confirmed', source: 'owner-confirm:test', text: 'second' })
    db.handle
      .prepare(
        "UPDATE library_entries SET confirmed_version = 2, confirmed_by = 'owner', confirmed_at = ? WHERE id = 'rules.ship'",
      )
      .run(day(12))

    expect(entryAt('rules.ship', 11)).toMatchObject({
      status: 'confirmed',
      versions: [{ version: 1, status: 'confirmed' }],
    })
    expect(entryAt('rules.ship', 12)).toMatchObject({
      status: 'confirmed',
      versions: [{ version: 2, status: 'confirmed' }],
    })
  })

  it('stops the as-of walk at a superseded revision and returns the newer draft', () => {
    publish('rules.revive', 10, { status: 'superseded', source: 'code:legacy', text: 'retired' })
    publish('rules.revive', 12, { status: 'draft', source: 'code:proposal', text: 'revived' })

    expect(entryAt('rules.revive', 13)).toMatchObject({
      status: 'draft',
      versions: [{ version: 2, status: 'draft' }],
    })
  })

  it('keeps the newest pending draft when older drafts are still visible', () => {
    publish('rules.draft', 10, { status: 'draft', source: 'code:first', text: 'draft one' })
    publish('rules.draft', 12, { status: 'draft', source: 'code:second', text: 'draft two' })

    expect(entryAt('rules.draft', 13)).toMatchObject({
      status: 'draft',
      versions: [{ version: 2, status: 'draft' }],
    })
  })

  it('falls back to an older confirmed revision when the newest is an unconfirmed draft', () => {
    publish('rules.confirmed-draft', 10, {
      status: 'confirmed',
      source: 'owner-confirm:test',
      text: 'confirmed',
    })
    publish('rules.confirmed-draft', 12, {
      status: 'draft',
      source: 'code:proposal',
      text: 'draft',
    })

    expect(entryAt('rules.confirmed-draft', 13)).toMatchObject({
      status: 'confirmed',
      versions: [{ version: 1, status: 'confirmed' }],
    })
  })

  it('keeps the newer draft when an older confirmation cannot be verified', () => {
    publish('rules.unverified-older', 10, {
      status: 'confirmed',
      source: 'code:legacy',
      text: 'older',
    })
    publish('rules.unverified-older', 12, {
      status: 'draft',
      source: 'code:proposal',
      text: 'newer draft',
    })
    db.handle.exec(
      'DROP TRIGGER IF EXISTS architecture_preserve_confirmation; DROP TABLE architecture_confirmation_history;',
    )

    expect(entryAt('rules.unverified-older', 13)).toMatchObject({
      status: 'draft',
      versions: [{ version: 2, status: 'draft' }],
    })
  })

  it('reports a damaged older revision instead of returning the newer draft', () => {
    const confirmed = publish('rules.damaged-older', 10, {
      status: 'confirmed',
      source: 'owner-confirm:test',
      text: 'confirmed',
    })
    publish('rules.damaged-older', 12, {
      status: 'draft',
      source: 'code:proposal',
      text: 'draft',
    })
    publish('rules.damaged-older', 15, {
      status: 'draft',
      source: 'code:later',
      text: 'later draft',
    })
    rmSync(confirmed.path)
    const result = at(13)
    expect(result.library.find((item) => item.id === 'rules.damaged-older')).toBeUndefined()
    expect(result.diagnostics).toEqual(['rules.damaged-older · version-body-missing'])
  })

  it('reports an unverifiable historical revision instead of falling back to a draft', () => {
    const first = publish('rules.damaged', 10, {
      status: 'confirmed',
      source: 'owner-confirm:test',
      text: 'first',
    })
    publish('rules.damaged', 12, {
      status: 'confirmed',
      source: 'owner-confirm:test',
      text: 'second',
    })
    rmSync(first.path)

    const result = at(11)
    expect(result.library.find((item) => item.id === 'rules.damaged')).toBeUndefined()
    expect(result.diagnostics).toEqual(['rules.damaged · version-body-missing'])
  })

  it('treats a confirmation as draft when the confirmation audit table is unavailable', () => {
    publish('rules.legacy', 10, { status: 'confirmed', source: 'code:legacy', text: 'legacy' })
    db.handle.exec(
      'DROP TRIGGER IF EXISTS architecture_preserve_confirmation; DROP TABLE architecture_confirmation_history;',
    )

    const result = at(11)
    expect(result.diagnostics).toEqual([])
    expect(result.library.find((item) => item.id === 'rules.legacy')).toMatchObject({
      status: 'draft',
      versions: [{ version: 1, status: 'draft' }],
    })
  })
})
