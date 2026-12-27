import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import * as versionReader from '../src/runtime/library-versions.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { loadLibraryBaseline, refreshLibraryIndex } from '../src/runtime/library-docs.js'
import { loadLibraryFromStore, publishLibraryEntry } from '../src/runtime/library-storage.js'

const NOW = '2026-12-12T10:00:00.000Z'

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

const FIELDS = {
  id: 'rules.cancel-shipped-order',
  title: '已发货订单的取消',
  status: 'confirmed',
  topics: ['order.cancel'],
  summary: '已发货订单在签收前可以取消。',
  source: 'owner-confirm:test',
  updatedAt: '2026-12-12',
}

function body(fields: Record<string, unknown> = FIELDS): string {
  return `<!-- library\n${JSON.stringify(fields)}\n-->\n\n# 标题\n\n正文\n`
}

let root = ''
let records = ''
let db: Database
let repo: Repository

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-baseline-'))
  records = join(root, 'records')
  mkdirSync(records, { recursive: true })
  db = Database.open(join(records, 'records.sqlite'))
  repo = new Repository(db)
})

afterEach(() => {
  vi.restoreAllMocks()
  db.close()
  rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function writeDoc(id: string, content: string): string {
  const path = `docs/product/library/${id}.md`
  const full = join(root, path)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, content, 'utf8')
  return path
}

function baseline() {
  return loadLibraryBaseline({
    recordsRoot: records,
    projectPath: root,
    library: repo.libraryStore,
  })
}

describe('library baseline', () => {
  it('keeps the current version and digest on mixed-library refresh', () => {
    for (const version of [1, 2]) {
      const result = publishLibraryEntry({
        recordsRoot: records,
        repo,
        body: body().replace('正文', '正文' + String(version)),
        changeReason: '更新',
        changedBy: 'test',
        now: NOW,
      })
      expect(result.ok).toBe(true)
    }
    const before = repo.libraryStore.byId(FIELDS.id)
    writeDoc('extra', body({ ...FIELDS, id: 'extra' }))
    const input = { recordsRoot: records, projectPath: root, repo, now: NOW }
    refreshLibraryIndex(input)
    expect(repo.libraryStore.byId(FIELDS.id)).toMatchObject({
      entryVersion: 2,
      bodySha256: before?.bodySha256,
    })
    expect(
      refreshLibraryIndex(input).entries.find((x) => x.entry.id === FIELDS.id)?.content,
    ).toContain('正文2')
    expect(loadLibraryFromStore(records, repo).entries.map((x) => x.entry.id)).toEqual([FIELDS.id])
  })

  it('isolates a broken file and retains a metadata-only baseline', () => {
    writeDoc('bad', '<!-- library\n{bad}\n-->')
    writeDoc('good', body())
    expect(baseline().entries.map((x) => x.entry.id)).toEqual([FIELDS.id])
    const result = publishLibraryEntry({
      recordsRoot: records,
      repo,
      body: body(),
      changeReason: '入库',
      changedBy: 'test',
      now: NOW,
    })
    if (!result.ok) throw new Error(result.reason)
    unlinkSync(result.path)
    unlinkSync(join(root, 'docs/product/library/good.md'))
    expect(baseline()).toMatchObject({
      source: 'metadata',
      incomplete: true,
      entries: [],
      metadata: [{ id: FIELDS.id }],
    })
  })

  it('reports an empty baseline for a project without entries', () => {
    const result = baseline()
    expect(result.source).toBe('empty')
    expect(result.entries).toEqual([])
    expect(result.metadata).toEqual([])
    expect(result.incomplete).toBe(false)
  })

  it('reads project files before they have versions and marks the baseline incomplete', () => {
    writeDoc(FIELDS.id, body())
    const result = baseline()
    expect(result.source).toBe('docs')
    expect(result.entries.map((item) => item.entry.id)).toEqual([FIELDS.id])
    expect(result.entries[0]?.sha256).toBe(sha256(body()))
    expect(result.issues.map((issue) => issue.reason)).toContain('项目条目尚未登记到系统存储')
    expect(result.incomplete).toBe(true)
  })

  it('prefers stored versions and stops marking the baseline incomplete', () => {
    const path = writeDoc(FIELDS.id, body())
    const published = publishLibraryEntry({
      recordsRoot: records,
      repo,
      body: body(),
      sourcePath: path,
      changeReason: '测试',
      changedBy: 'test',
      now: NOW,
    })
    expect(published.ok).toBe(true)
    const result = baseline()
    expect(result.source).toBe('store')
    expect(result.entries.map((item) => item.entry.id)).toEqual([FIELDS.id])
    expect(result.issues).toEqual([])
    expect(result.incomplete).toBe(false)
  })

  it('keeps metadata when a version body is missing and reports the issue', () => {
    const path = writeDoc(FIELDS.id, body())
    const published = publishLibraryEntry({
      recordsRoot: records,
      repo,
      body: body(),
      sourcePath: path,
      changeReason: '测试',
      changedBy: 'test',
      now: NOW,
    })
    if (!published.ok) throw new Error('发布失败')
    unlinkSync(published.path)
    unlinkSync(join(root, path))
    const result = baseline()
    expect(result.entries).toEqual([])
    expect(result.metadata.map((row) => row.id)).toEqual([FIELDS.id])
    expect(result.issues.map((issue) => issue.reason)).toContain('正文缺失，仅保留元数据')
    expect(result.incomplete).toBe(true)
  })
})

it('retains the indexed domain and initializes absent provenance on an older version response', () => {
  const saved = publishLibraryEntry({
    recordsRoot: records,
    repo,
    body: body(),
    changeReason: 'original',
    changedBy: 'test',
    now: NOW,
  })
  expect(saved.ok).toBe(true)
  const indexed = repo.libraryStore.byId(FIELDS.id)
  if (!indexed) throw new Error('Entry not indexed')
  const resolve = versionReader.resolveLibraryVersion
  vi.spyOn(versionReader, 'resolveLibraryVersion').mockImplementationOnce((input) => {
    const result = resolve(input)
    if (!result.ok) throw new Error('Version unavailable')
    return {
      ...result,
      value: {
        ...result.value,
        entry: { ...result.value.entry, domain: undefined, provenanceDetail: undefined },
      },
    }
  })
  const current = baseline()
  expect(current.resolved).toMatchObject([
    { id: FIELDS.id, domain: indexed.domain, provenanceDetail: '{}' },
  ])
  expect(current.versions).toMatchObject([
    { id: FIELDS.id, domain: indexed.domain, confirmed: true },
  ])
})

it('reports a metadata-only warning without an empty identifier prefix', () => {
  expect(
    publishLibraryEntry({
      recordsRoot: records,
      repo,
      body: body(),
      changeReason: 'original',
      changedBy: 'test',
      now: NOW,
    }).ok,
  ).toBe(true)
  const indexed = repo.libraryStore.byId(FIELDS.id)
  if (!indexed) throw new Error('Entry not indexed')
  vi.spyOn(repo.libraryStore, 'list').mockReturnValueOnce([
    indexed,
    { ...indexed, id: '', missing: true, path: '', entryVersion: 0, bodySha256: '' },
  ])
  const library = refreshLibraryIndex({ repo, projectPath: root, recordsRoot: records, now: NOW })
  expect(library.entries.map((item) => item.entry.id)).toEqual([FIELDS.id])
  expect(library.warnings).toContain('正文缺失，仅保留元数据')
})

it('loads an entry after publication through a root path with a trailing separator', () => {
  const saved = publishLibraryEntry({
    recordsRoot: records + '/',
    repo,
    body: body(),
    changeReason: 'original',
    changedBy: 'test',
    now: NOW,
  })
  expect(saved.ok).toBe(true)
  const result = loadLibraryFromStore(records, repo)
  expect(result.entries.map((item) => item.entry.id)).toEqual([FIELDS.id])
  expect(result.entries[0]?.content).toBe(body())
})

it('rejects an unavailable body even when copying an Error stripped its non-enumerable diagnostic', () => {
  const saved = publishLibraryEntry({
    recordsRoot: records,
    repo,
    body: body(),
    changeReason: 'original',
    changedBy: 'fixture',
    now: NOW,
  })
  if (!saved.ok) throw new Error(saved.reason)
  const row = repo.libraryStore.byId(FIELDS.id)
  if (!row) throw new Error('Missing library index')
  unlinkSync(saved.path)
  const failed = versionReader.resolveLibraryVersion({
    recordsRoot: records,
    library: repo.libraryStore,
    row,
  })
  if (failed.ok) throw new Error('Missing body was accepted')
  const input = { repo, recordsRoot: records, projectPath: root, now: NOW }
  const problem = Object.assign(new Error('storage diagnostic'), {
    kind: 'version-body-missing',
    version: 1,
  })
  const copied = { ...problem }
  expect(copied).not.toHaveProperty('message')
  vi.spyOn(versionReader, 'resolveLibraryVersion').mockReturnValueOnce({
    ...failed,
    issues: [copied],
  })
  expect(() => refreshLibraryIndex(input)).toThrow(/^需求库正文缺失$/u)
  expect(() => refreshLibraryIndex(input)).toThrow(/版本 1 正文缺失/u)
  expect(repo.libraryStore.byId(FIELDS.id)).toEqual(row)
})
