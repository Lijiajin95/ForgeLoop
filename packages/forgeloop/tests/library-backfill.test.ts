import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { parseLibraryEntry } from '../src/domain/library.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { backfillLibraryVersions } from '../src/cli/library-backfill.js'

const NOW = '2026-12-12T10:00:00.000Z'

function body(id: string): string {
  return `<!-- library
{
  "id": "${id}",
  "title": "${id}",
  "status": "draft",
  "topics": ["test"],
  "summary": "摘要",
  "source": "library-rebuild:run-1#${id}",
  "updatedAt": "2026-12-12"
}
-->

# ${id}

正文
`
}

let root = ''
let records = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-backfill-'))
  records = join(root, 'records')
  mkdirSync(records, { recursive: true })
  db = Database.open(join(records, 'projects', 'p', 'records.sqlite'))
  new Repository(db)
  for (const id of ['a.one', 'a.two']) {
    const path = join(root, 'docs/product/library', `${id}.md`)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, body(id), 'utf8')
  }
})

let db: Database

afterEach(() => {
  db.close()
  rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function versionCount(id: string): number {
  const repo = new Repository(db)
  return repo.libraryStore.latestVersion(id)
}

describe('library backfill', () => {
  it('reports what would be written in dry-run without changing storage', () => {
    const report = backfillLibraryVersions({
      projectPath: root,
      recordsRoot: records,
      project: 'p',
      dryRun: true,
      now: NOW,
    })
    expect(report).toMatchObject({ scanned: 2, written: 2, skipped: 0, failed: [] })
    expect(versionCount('a.one')).toBe(0)
  })

  it('writes versions once and then skips them on a repeat run', () => {
    const first = backfillLibraryVersions({
      projectPath: root,
      recordsRoot: records,
      project: 'p',
      now: NOW,
    })
    expect(first).toMatchObject({ scanned: 2, written: 2, skipped: 0, failed: [] })
    expect(versionCount('a.one')).toBe(1)
    expect(versionCount('a.two')).toBe(1)

    const second = backfillLibraryVersions({
      projectPath: root,
      recordsRoot: records,
      project: 'p',
      now: NOW,
    })
    expect(second).toMatchObject({ scanned: 2, written: 0, skipped: 2, failed: [] })
  })

  it('will not backfill a different body for an indexed entry', () => {
    const repo = new Repository(db)
    const path = 'docs/product/library/a.one.md'
    const content = body('a.one')
    repo.libraryStore.upsertOne(
      { entry: parseLibraryEntry(content, path), sha256: 'changed', bytes: content.length },
      NOW,
    )
    const opts = { projectPath: root, recordsRoot: records, project: 'p', now: NOW }
    const preview = backfillLibraryVersions({ ...opts, dryRun: true })
    expect(preview.failed).toMatchObject([{ id: 'a.one' }])
    expect(backfillLibraryVersions(opts).failed).toEqual(preview.failed)
    expect(versionCount('a.one')).toBe(0)
  })

  it('rejects project traversal before opening a database', () => {
    expect(() =>
      backfillLibraryVersions({
        projectPath: root,
        recordsRoot: records,
        project: '../projects/p',
      }),
    ).toThrow(/项目标识/)
  })

  it('reports a missing project database', () => {
    expect(() =>
      backfillLibraryVersions({
        projectPath: root,
        recordsRoot: join(root, 'missing'),
        project: 'p',
      }),
    ).toThrow(/项目记录库不存在/)
  })
})
