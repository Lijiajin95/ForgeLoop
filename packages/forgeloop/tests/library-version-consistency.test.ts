import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import {
  libraryConsistencyReport,
  loadLibraryBaseline,
  readLibraryDocument,
  refreshLibraryIndex,
} from '../src/runtime/library-docs.js'
import { libraryArchitectureEvidence } from '../src/runtime/architecture-library.js'
import { loadLibraryFromStore, publishLibraryEntry } from '../src/runtime/library-storage.js'

const NOW = '2026-12-18T07:19:42.923Z'

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function body(fields: Record<string, unknown>, text = '正文'): string {
  return `<!-- library\n${JSON.stringify(fields)}\n-->\n\n${text}\n`
}

let root = ''
let records = ''
let db: Database
let repo: Repository

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-library-consistency-'))
  records = join(root, 'records')
  mkdirSync(records, { recursive: true })
  db = Database.open(join(records, 'records.sqlite'))
  repo = new Repository(db)
})

afterEach(() => {
  db.close()
  rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function publish(
  id: string,
  status: 'draft' | 'confirmed',
  versions: readonly string[],
  source?: string | ((index: number) => string),
) {
  let last: Extract<ReturnType<typeof publishLibraryEntry>, { ok: true }> | undefined
  for (const [index, text] of versions.entries()) {
    const fields = {
      id,
      title: id,
      status,
      domain: 'design',
      topics: ['architecture.storage', 'order.cancel'],
      summary: id + ' summary',
      source:
        typeof source === 'function'
          ? source(index)
          : (source ?? `owner-confirm:web-decision:session-${id}`),
      updatedAt: '2026-12-12',
    }
    const result = publishLibraryEntry({
      recordsRoot: records,
      repo,
      body: body(fields, text),
      changeReason: '第 ' + String(index + 1) + ' 版',
      changedBy: 'test',
      now: NOW,
    })
    if (!result.ok) throw new Error(result.reason)
    last = result
  }
  if (last === undefined) throw new Error('publish failed')
  return last
}

describe('library version consistency', () => {
  it('repairs a stale index pointer and empty body digest from verified version history without losing versions', () => {
    const published = publish('architecture.storage', 'draft', ['第一版', '第六版'], (index) =>
      index === 0 ? 'code:old' : 'code:new',
    )
    const versions = repo.libraryStore.versions('architecture.storage')
    expect(versions.map((item) => item.version)).toEqual([1, 2])
    const first = versions[0]
    if (!first) throw new Error('missing first version')
    db.handle
      .prepare(
        `UPDATE library_entries SET entry_version = 1, body_sha256 = '', sha256 = ?, bytes = ?,
           source = 'code:old', provenance_kind = 'code'
         WHERE id = 'architecture.storage'`,
      )
      .run(first.bodySha256, first.bytes)
    const input = {
      recordsRoot: records,
      projectPath: root,
      repo,
      now: NOW,
      project: 'example',
    }
    const before = libraryConsistencyReport(input)
    expect(before.counts).toMatchObject({ indexed: 1, readable: 1, versions: 2 })
    expect(before.entries).toEqual([
      expect.objectContaining({
        id: 'architecture.storage',
        indexedVersion: 1,
        currentVersion: 2,
        historicalMaxVersion: 2,
        legacyDigest: true,
      }),
    ])
    expect(before.issues.map((issue) => issue.kind)).toContain('index-version-stale')
    expect(before.issues.map((issue) => issue.kind)).toContain('index-metadata-stale')
    expect(refreshLibraryIndex(input).entries[0]?.content).toContain('第六版')
    const repaired = repo.libraryStore.byId('architecture.storage')
    expect(repaired).toMatchObject({
      entryVersion: 2,
      bodySha256: versions[1]?.bodySha256,
      sha256: versions[1]?.bodySha256,
      source: 'code:new',
    })
    const firstRefresh = libraryConsistencyReport(input)
    expect(firstRefresh.entries[0]).toMatchObject({
      indexedVersion: 2,
      currentVersion: 2,
      legacyDigest: false,
    })
    refreshLibraryIndex(input)
    refreshLibraryIndex(input)
    expect(libraryConsistencyReport(input).entries[0]).toMatchObject({
      indexedVersion: 2,
      currentVersion: 2,
      bodySha256: versions[1]?.bodySha256,
    })
    expect(loadLibraryFromStore(records, repo).entries.map((item) => item.entry.id)).toEqual([
      'architecture.storage',
    ])
    expect(
      readLibraryDocument({
        recordsRoot: records,
        projectPath: root,
        id: 'architecture.storage',
        repo,
      })?.content,
    ).toContain('第六版')
    expect(published.ok).toBe(true)
  })

  it('fails closed with per-entry explanations for unverifiable legacy digests, corrupt bodies and identity conflicts', () => {
    publish('good.entry', 'draft', ['有效正文'])
    publish('bad.legacy', 'draft', ['旧摘要'])
    publish('bad.body', 'draft', ['损坏正文'])
    publish('bad.source', 'draft', ['来源冲突'])
    db.handle
      .prepare(
        "UPDATE library_entries SET entry_version = 1, body_sha256 = '', sha256 = ? WHERE id = 'bad.legacy'",
      )
      .run('f'.repeat(64))
    const badBody = repo.libraryStore.version('bad.body', 1)
    if (!badBody) throw new Error('missing bad body')
    writeFileSync(join(records, badBody.path), 'tampered')
    const sourceVersion = repo.libraryStore.version('bad.source', 1)
    if (!sourceVersion) throw new Error('missing source version')
    const tampered = readFileSync(join(records, sourceVersion.path), 'utf8').replace(
      'owner-confirm:web-decision:session-bad.source',
      'code:changed',
    )
    writeFileSync(join(records, sourceVersion.path), tampered)
    const tamperedDigest = sha256(tampered)
    db.handle
      .prepare(
        'UPDATE library_entry_versions SET body_sha256 = ?, bytes = ? WHERE id = ? AND version = 1',
      )
      .run(tamperedDigest, Buffer.byteLength(tampered, 'utf8'), 'bad.source')
    db.handle
      .prepare('UPDATE library_entries SET body_sha256 = ?, sha256 = ?, bytes = ? WHERE id = ?')
      .run(tamperedDigest, tamperedDigest, Buffer.byteLength(tampered, 'utf8'), 'bad.source')
    const report = libraryConsistencyReport({
      recordsRoot: records,
      projectPath: root,
      repo,
      now: NOW,
      project: 'example',
    })
    expect(report.counts).toMatchObject({ indexed: 4, readable: 1 })
    expect(report.entries.map((entry) => entry.id)).toEqual(['good.entry'])
    const issueOf = (id: string) =>
      report.issues.filter((issue) => issue.id === id).map((issue) => issue.kind)
    expect(issueOf('bad.legacy')).toContain('legacy-digest-unverifiable')
    expect(issueOf('bad.body')).toContain('version-body-digest-mismatch')
    expect(issueOf('bad.source')).toContain('source-mismatch')
    const baseline = loadLibraryBaseline({
      recordsRoot: records,
      projectPath: root,
      library: repo.libraryStore,
    })
    expect(baseline.metadata).toHaveLength(4)
    expect(baseline.entries.map((item) => item.entry.id)).toEqual(['good.entry'])
    expect(baseline.incomplete).toBe(true)
    expect(() =>
      readLibraryDocument({ recordsRoot: records, projectPath: root, id: 'bad.body', repo }),
    ).toThrow(/摘要/)
  })

  it('keeps confirmation traceable and does not treat a confirmed entry as component ownership', () => {
    const draft = publish('draft.entry', 'draft', ['草稿正文'])
    const confirmed = publish('confirmed.entry', 'confirmed', ['确认正文'])
    publish('code.confirmed', 'confirmed', ['代码确认'], 'code:abc123')
    expect(draft.ok).toBe(true)
    expect(confirmed.ok).toBe(true)
    mkdirSync(join(root, 'src'), { recursive: true })
    writeFileSync(join(root, 'src/a.ts'), 'export const a = 1\n')
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
    git('init', '-q')
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'Test')
    git('add', '-A')
    git('commit', '-qm', 'fixture')
    const COMMIT = git('rev-parse', 'HEAD')
    const report = libraryConsistencyReport({
      recordsRoot: records,
      projectPath: root,
      repo,
      now: NOW,
      project: 'example',
    })
    expect(report.entries.find((entry) => entry.id === 'draft.entry')).toMatchObject({
      confirmed: false,
      confirmationBasis: '',
    })
    expect(report.entries.find((entry) => entry.id === 'confirmed.entry')).toMatchObject({
      confirmed: true,
      confirmationBasis: 'source:owner-confirm:web-decision:session-confirmed.entry',
    })
    expect(
      report.issues.filter((issue) => issue.id === 'code.confirmed').map((issue) => issue.kind),
    ).toContain('confirmation-basis-missing')
    expect(report.entries.find((entry) => entry.id === 'code.confirmed')?.confirmed).toBe(false)
    const block = {
      commit: COMMIT,
      components: [
        {
          id: 'execution',
          files: ['src/a.ts'],
          publicFiles: [],
          capabilities: ['confirmed.entry@1'],
        },
      ],
    }
    publish('mapping.entry', 'confirmed', [
      '```forgeloop-architecture\n' +
        JSON.stringify(block) +
        '\n```\n\n引用 [git] ' +
        COMMIT +
        ' · src/a.ts',
    ])
    const result = libraryArchitectureEvidence(
      repo,
      { recordsRoot: records, projectPath: root, project: 'example' },
      {
        graph: [{ path: 'src/a.ts', layer: 'domain', dependsOn: [] }],
        commit: COMMIT,
        at: NOW,
        isHead: true,
      },
    )
    expect(result.batches.some((batch) => batch.metric === 'semantic-cohesion')).toBe(true)
    const mappingRow = repo.libraryStore.byId('mapping.entry')
    if (!mappingRow) throw new Error('missing mapping entry')
    const version = repo.libraryStore.version('mapping.entry', mappingRow.entryVersion)
    if (version === null || !existsSync(join(records, version.path)))
      throw new Error('missing mapping body')
    const withoutBlock = readFileSync(join(records, version.path), 'utf8').replace(
      /```forgeloop-architecture[\s\S]*?```/,
      '',
    )
    repo.libraryStore.insertVersion({
      ...version,
      version: version.version + 1,
      bodySha256: sha256(withoutBlock),
      bytes: Buffer.byteLength(withoutBlock, 'utf8'),
      path: version.path.replace(version.bodySha256.slice(0, 8), sha256(withoutBlock).slice(0, 8)),
      changeReason: '去声明保留引用',
      createdAt: NOW,
    })
    writeFileSync(
      join(records, repo.libraryStore.version('mapping.entry', 2)?.path ?? ''),
      withoutBlock,
    )
    repo.libraryStore.reconcileVersioned(
      [
        {
          id: 'mapping.entry',
          version: 2,
          bodySha256: sha256(withoutBlock),
          bytes: Buffer.byteLength(withoutBlock, 'utf8'),
          source: 'owner-confirm:web-decision:session-mapping.entry',
          provenanceKind: 'user',
        },
      ],
      NOW,
    )
    const citedOnly = libraryArchitectureEvidence(
      repo,
      { recordsRoot: records, projectPath: root, project: 'example' },
      {
        graph: [{ path: 'src/a.ts', layer: 'domain', dependsOn: [] }],
        commit: COMMIT,
        at: NOW,
        isHead: true,
      },
    )
    expect(citedOnly.batches.some((batch) => batch.metric === 'semantic-cohesion')).toBe(false)
    expect(JSON.stringify(citedOnly.review)).toContain('Suggested component mapping')
  })
})
