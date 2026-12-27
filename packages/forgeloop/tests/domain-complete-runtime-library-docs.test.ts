import { beforeEach, afterEach, describe, expect, it } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LIBRARY_DOC_DIR, parseLibraryEntry } from '../src/domain/library.js'
import { sha256OfText } from '../src/domain/delivery.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import {
  libraryConsistencyReport,
  loadLibrary,
  loadLibraryBaseline,
  publishLibraryDocuments,
  readLibraryDocument,
} from '../src/runtime/library-docs.js'
import { publishLibraryEntry } from '../src/runtime/library-storage.js'
import { historyOf, diffLibraryVersions } from '../src/runtime/library-history.js'
import { gapsFromReviewText, writeAnswerDecisions } from '../src/runtime/library-writeback.js'

const now = '2026-12-09T10:00:00Z'
const id = 'rules.invoice'
const path = LIBRARY_DOC_DIR + '/invoice.md'
let projectPath: string
let recordsRoot: string
let repo: Repository
let db: Database

beforeEach(() => {
  projectPath = mkdtempSync(join(tmpdir(), 'fl-library-docs-'))
  recordsRoot = join(projectPath, '.forgeloop')
  mkdirSync(join(projectPath, LIBRARY_DOC_DIR), { recursive: true })
  const database = join(recordsRoot, 'projects', 'demo')
  mkdirSync(database, { recursive: true })
  db = Database.open(join(database, 'records.sqlite'))
  repo = new Repository(db)
})
afterEach(() => {
  db.close()
  rmSync(projectPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 })
})
function header(entryId = id, status = 'confirmed', source = 'user:invoice') {
  return (
    '<!-- library\n' +
    JSON.stringify({
      id: entryId,
      title: 'Invoices',
      topics: ['invoice'],
      summary: 'Provide an invoice',
      source,
      status,
      updatedAt: '2026-12-09',
    }) +
    '\n-->\nInvoice after payment'
  )
}
function index(location: string) {
  const content = header()
  repo.libraryStore.upsertOne(
    {
      entry: parseLibraryEntry(content, location),
      sha256: sha256OfText(content),
      bytes: Buffer.byteLength(content),
    },
    now,
  )
}
function publish(body: string) {
  const result = publishLibraryEntry({
    repo,
    recordsRoot,
    body,
    changeReason: 'change invoicing rules',
    changedBy: 'user:test',
    now,
  })
  expect(result.ok).toBe(true)
}

describe('library project identity and metadata-only reads', () => {
  it('distinguishes a project database mismatch from a local document that has not been indexed', () => {
    writeFileSync(join(projectPath, path), header())
    const input = { repo, recordsRoot, projectPath }
    const mismatched = libraryConsistencyReport({
      ...input,
      project: 'demo',
      databasePath: 'projects/other/records.sqlite',
    })
    expect(mismatched).toMatchObject({
      project: 'demo',
      incomplete: true,
      counts: { readable: 0 },
      issues: [{ kind: 'project-database-mismatch' }],
      unregisteredProjectEntries: [],
    })
    expect(
      libraryConsistencyReport({
        ...input,
        project: 'demo',
        databasePath: 'projects\\demo\\records.sqlite',
      }),
    ).toMatchObject({
      project: 'demo',
      counts: { readable: 1, indexed: 0 },
      unregisteredProjectEntries: [id],
    })
    expect(libraryConsistencyReport(input)).toMatchObject({
      project: null,
      unregisteredProjectEntries: [id],
      issues: [],
    })
    expect(repo.libraryStore.byId(id)).toBeNull()
  })
  it('does not substitute an unrelated document when the indexed path disappears or changes identity', () => {
    index(path)
    const read = () => readLibraryDocument({ repo, projectPath, recordsRoot, id })
    expect(read).toThrow('需求库条目不可读')
    const full = join(projectPath, path)
    writeFileSync(full, header('other.entry'))
    expect(read()).toBeNull()
    writeFileSync(full, '# Notes')
    expect(read()).toBeNull()
    writeFileSync(full, header())
    expect(read()?.entry.id).toBe(id)
  })
  it('keeps a pathless metadata-only entry distinct from a same-ID project file', () => {
    index('')
    writeFileSync(join(projectPath, path), header())
    expect(readLibraryDocument({ repo, recordsRoot, projectPath, id })).toBeNull()
    expect(readLibraryDocument({ recordsRoot, projectPath, id })?.entry.id).toBe(id)
  })
  it('only reuses a project file with a digest matching the indexed original', () => {
    index(path)
    const full = join(projectPath, path)
    const read = () => loadLibraryBaseline({ projectPath, recordsRoot, library: repo.libraryStore })
    const content = header()
    db.prepare('UPDATE library_entries SET body_sha256 = ? WHERE id = ?').run(
      sha256OfText(content),
      id,
    )
    writeFileSync(full, content + ' modified')
    expect(read()).toMatchObject({ entries: [], issues: [{ id, kind: 'metadata-only' }] })
    writeFileSync(full, content)
    expect(read()).toMatchObject({
      entries: [{ entry: { id } }],
      issues: [{ id, kind: 'project-fallback' }],
    })
  })
})

describe('library storage faults and writeback', () => {
  it('lists only retained history and refuses a diff against a missing intermediate version', () => {
    for (const version of [1, 2, 3]) publish(header() + ' v' + version)
    db.prepare('DELETE FROM library_entry_versions WHERE id = ? AND version = 2').run(id)
    expect(historyOf(recordsRoot, repo, id).map((row) => row.version)).toEqual([1, 3])
    expect(() => diffLibraryVersions({ recordsRoot, repo, id, from: 2, to: 3 })).toThrow(
      '没有版本 2',
    )
  })
  it('rejects stale source information that cannot be verified against the indexed status', () => {
    publish(header(id, 'draft', 'code:preview'))
    publish(header())
    db.prepare(
      "UPDATE library_entries SET entry_version=1,body_sha256='',source='user:unrelated' WHERE id=?",
    ).run(id)
    const report = libraryConsistencyReport({ repo, recordsRoot, projectPath })
    expect(report.issues.map((issue) => issue.kind)).toContain('source-mismatch')
    expect(report.counts.readable).toBe(0)
  })
  it('reports blocked rollback and still restores unaffected writes after a sync failure', () => {
    const other = LIBRARY_DOC_DIR + '/other.md'
    const target = join(projectPath, other)
    expect(() =>
      publishLibraryDocuments(
        projectPath,
        [
          { path, content: header() },
          { path: other, content: header('other.rule') },
        ],
        () => {
          unlinkSync(target)
          mkdirSync(target)
          throw new Error('index sync failed')
        },
      ),
    ).toThrow('需求库恢复不完整：' + other)
    expect(statSync(target).isDirectory()).toBe(true)
    expect(existsSync(join(projectPath, path))).toBe(false)
  })
  it('writes answers for unresolved draft topics while protecting a confirmed topic', () => {
    expect(gapsFromReviewText('null')).toEqual([])
    const question = 'When are invoices available?'
    const gap = {
      question,
      topic: 'invoice',
      searched: [],
      blocking: 'scope' as const,
      reason: 'pending',
    }
    const input = {
      reqId: 'req-1',
      recordsRoot,
      repo,
      now,
      gaps: [gap],
      answers: [{ questionId: 'Q1-1', question, answer: 'After payment' }],
    }
    const existing = { id, topics: ['Invoice'] }
    expect(
      writeAnswerDecisions({ ...input, existing: [{ ...existing, status: 'confirmed' }] }),
    ).toEqual({ written: [], skipped: ['Q1-1：主题 invoice 已有 confirmed 结论'] })
    expect(
      writeAnswerDecisions({ ...input, existing: [{ ...existing, status: 'draft' }] }),
    ).toEqual({ written: ['Q1-1'], skipped: [] })
    const decision = 'decision.req-1.q1-1'
    expect(repo.libraryStore.latestVersion(decision)).toBe(1)
    const saved = readLibraryDocument({ repo, recordsRoot, projectPath, id: decision })
    expect(saved?.entry.id).toBe(decision)
    expect(saved?.content).toContain('After payment')
    expect(loadLibrary(projectPath).entries).toEqual([])
  })
})
