import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import {
  loadLibrary,
  loadLibraryBaseline,
  libraryConsistencyReport,
  readLibraryDocument,
  refreshLibraryIndex,
} from '../src/runtime/library-docs.js'
import { libraryArchitectureEvidence } from '../src/runtime/architecture-library.js'
import { libraryVersionAt, resolveLibraryVersion } from '../src/runtime/library-versions.js'
import { loadLibraryFromStore, publishLibraryEntry } from '../src/runtime/library-storage.js'

const NOW = '2026-12-18T07:19:42.923Z'
const AT = '2026-12-18T08:00:00.000Z'

function entryBody(fields: Record<string, unknown>, text: string): string {
  return `<!-- library\n${JSON.stringify(fields)}\n-->\n\n${text}\n`
}

function header(
  id: string,
  status: 'draft' | 'confirmed' | 'superseded',
  source: string,
): Record<string, unknown> {
  return {
    id,
    title: id,
    status,
    domain: 'design',
    topics: ['architecture.storage', 'order.cancel'],
    summary: id + ' summary',
    source,
    updatedAt: '2026-12-12',
  }
}

function block(value: Record<string, unknown>): string {
  return '```forgeloop-architecture\n' + JSON.stringify(value) + '\n```'
}

function mappingBlock(commit: string, component: string, files: string[], capabilities: string[]) {
  return block({
    commit,
    components: [{ id: component, files, publicFiles: [], capabilities }],
  })
}

let root = ''
let records = ''
let db: Database
let repo: Repository

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-effective-version-'))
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
  status: 'draft' | 'confirmed' | 'superseded',
  text: string,
  options: { source?: string; sourcePath?: string; now?: string } = {},
) {
  const result = publishLibraryEntry({
    recordsRoot: records,
    repo,
    body: entryBody(
      header(
        id,
        status,
        options.source ?? (status === 'confirmed' ? 'owner-confirm:test' : 'library-rebuild:run-1'),
      ),
      text,
    ),
    changeReason: status + ' revision',
    changedBy: 'test',
    now: options.now ?? NOW,
    ...(options.sourcePath === undefined ? {} : { sourcePath: options.sourcePath }),
  })
  if (!result.ok) throw new Error(result.reason)
  return result
}

function initGit(files: Record<string, string>): string {
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  git('init', '-q')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Test')
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  git('add', '-A')
  git('commit', '-qm', 'fixture')
  return git('rev-parse', 'HEAD')
}

function graph(paths: string[]) {
  return paths.map((path): { path: string; layer: string; dependsOn: string[] } => ({
    path,
    layer: 'domain',
    dependsOn: [],
  }))
}

function evidence(commit: string, paths: string[]) {
  return libraryArchitectureEvidence(
    repo,
    { recordsRoot: records, projectPath: root, project: 'example' },
    { graph: graph(paths), commit, at: AT, isHead: true },
  )
}

function resolve(id: string) {
  const row = repo.libraryStore.byId(id)
  if (!row) throw new Error('missing row ' + id)
  return resolveLibraryVersion({ recordsRoot: records, library: repo.libraryStore, row })
}

describe('effective version selection', () => {
  it('keeps v5 confirmed effective while a newer v6 draft stays a pending candidate', () => {
    const commit = initGit({ 'src/a.ts': 'export const a = 1\n' })
    publish('cap.requirement', 'confirmed', 'capability v1')
    for (let version = 1; version <= 4; version += 1)
      publish('design.map', 'confirmed', 'map v' + version)
    publish(
      'design.map',
      'confirmed',
      'map v5\n\n' +
        mappingBlock(commit, 'core', ['src/a.ts'], ['cap.requirement@1']) +
        '\n\n引用 [git] ' +
        commit +
        ' · src/a.ts',
    )
    refreshLibraryIndex({ recordsRoot: records, projectPath: root, repo, now: NOW })
    expect(repo.libraryStore.byId('design.map')).toMatchObject({
      entryVersion: 5,
      status: 'confirmed',
    })
    publish(
      'design.map',
      'draft',
      'map v6 draft\n\n' +
        mappingBlock(commit, 'draft-component', ['src/a.ts'], ['cap.requirement@1']),
    )
    expect(repo.libraryStore.byId('design.map')).toMatchObject({
      entryVersion: 6,
      status: 'draft',
    })
    const v5Row = repo.libraryStore.version('design.map', 5)
    const v6Row = repo.libraryStore.version('design.map', 6)
    if (!v5Row || !v6Row) throw new Error('missing mapping versions')

    const resolved = resolve('design.map')
    expect(resolved.ok).toBe(true)
    if (!resolved.ok) return
    expect(resolved.value).toMatchObject({
      indexedVersion: 6,
      latestEditedVersion: 6,
      historicalMaxVersion: 6,
      latestConfirmedVersion: 5,
      currentVersion: 5,
      confirmedVersion: 5,
      confirmed: true,
      pendingVersion: 6,
      confirmationBasis: 'source:owner-confirm:test',
      legacyDigest: false,
    })
    expect(resolved.value.version.version).toBe(5)
    expect(resolved.value.sha256).toBe(v5Row.bodySha256)
    expect(resolved.value.entry.body).toContain('map v5')
    expect(resolved.value.entry.entryVersion).toBe(5)
    expect(resolved.value.confirmedVersions.map((item) => item.version)).toEqual([1, 2, 3, 4, 5])
    expect(resolved.value.issues.map((item) => item.kind)).toContain('pending-draft-version')
    expect(resolved.value.issues.map((item) => item.kind)).toContain('index-version-stale')
    expect(
      resolved.value.issues.find((item) => item.kind === 'pending-draft-version')?.version,
    ).toBe(6)

    const result = evidence(commit, ['src/a.ts'])
    const cohesion = result.batches.find((batch) => batch.metric === 'semantic-cohesion')
    expect(cohesion?.source.ref).toBe('Library / design.map@5 · SHA256 ' + v5Row.bodySha256)
    const review = JSON.stringify(result.review)
    expect(review).toContain('design.map@5')
    expect(review).not.toContain('design.map@6')
    expect(review).not.toContain('draft-component')
    expect(review).toContain('commit=' + commit)
    expect(review).toContain('Library version binding')
  })

  it('repairs the index to effective v5 while keeping the pending v6 version', () => {
    const commit = initGit({ 'src/a.ts': 'export const a = 1\n' })
    publish('cap.requirement', 'confirmed', 'capability v1')
    for (let version = 1; version <= 4; version += 1)
      publish('design.map', 'confirmed', 'map v' + version)
    publish(
      'design.map',
      'confirmed',
      'map v5\n\n' +
        mappingBlock(commit, 'core', ['src/a.ts'], ['cap.requirement@1']) +
        '\n\n引用 [git] ' +
        commit +
        ' · src/a.ts',
    )
    publish(
      'design.map',
      'draft',
      'map v6 draft\n\n' +
        mappingBlock(commit, 'draft-component', ['src/a.ts'], ['cap.requirement@1']),
    )
    const v5Row = repo.libraryStore.version('design.map', 5)
    const v6Row = repo.libraryStore.version('design.map', 6)
    if (!v5Row || !v6Row) throw new Error('missing mapping versions')
    const refreshed = refreshLibraryIndex({
      recordsRoot: records,
      projectPath: root,
      repo,
      now: NOW,
    })
    const loadedMap = refreshed.entries.find((item) => item.entry.id === 'design.map')
    expect(loadedMap?.entry.body).toContain('map v5')
    expect(loadedMap?.entry.entryVersion).toBe(5)
    expect(repo.libraryStore.byId('design.map')).toMatchObject({
      entryVersion: 5,
      status: 'confirmed',
      bodySha256: v5Row.bodySha256,
      sha256: v5Row.bodySha256,
      source: 'owner-confirm:test',
      provenanceKind: 'user',
    })
    expect(repo.libraryStore.versions('design.map').map((item) => item.version)).toEqual([
      1, 2, 3, 4, 5, 6,
    ])
    expect(repo.libraryStore.version('design.map', 6)?.bodySha256).toBe(v6Row.bodySha256)

    const report = libraryConsistencyReport({
      recordsRoot: records,
      projectPath: root,
      repo,
      now: NOW,
      project: 'example',
    })
    expect(report.entries.find((item) => item.id === 'design.map')).toMatchObject({
      indexedVersion: 5,
      latestEditedVersion: 6,
      historicalMaxVersion: 6,
      latestConfirmedVersion: 5,
      currentVersion: 5,
      confirmedVersion: 5,
      confirmed: true,
      pendingVersion: 6,
      confirmationBasis: 'source:owner-confirm:test',
    })
    expect(report.counts.pending).toBe(1)
    expect(report.counts.confirmed).toBe(2)

    for (let round = 0; round < 3; round += 1) {
      refreshLibraryIndex({ recordsRoot: records, projectPath: root, repo, now: NOW })
      expect(repo.libraryStore.byId('design.map')).toMatchObject({
        entryVersion: 5,
        status: 'confirmed',
        bodySha256: v5Row.bodySha256,
        source: 'owner-confirm:test',
        provenanceKind: 'user',
      })
      expect(repo.libraryStore.versions('design.map')).toHaveLength(6)
    }
    const after = evidence(commit, ['src/a.ts'])
    expect(after.batches.find((batch) => batch.metric === 'semantic-cohesion')?.source.ref).toBe(
      'Library / design.map@5 · SHA256 ' + v5Row.bodySha256,
    )
    expect(
      readLibraryDocument({ recordsRoot: records, projectPath: root, id: 'design.map', repo })
        ?.content,
    ).toContain('map v5')
    expect(
      loadLibraryFromStore(records, repo).entries.find((item) => item.entry.id === 'design.map')
        ?.entry.body,
    ).toContain('map v5')
  })

  it('promotes a newly confirmed version to effective and binds the evaluated commit to the version it used', () => {
    const commit = initGit({ 'src/a.ts': 'export const a = 1\n' })
    publish('cap.requirement', 'confirmed', 'capability v1')
    for (let version = 1; version <= 4; version += 1)
      publish('design.map', 'confirmed', 'map v' + version)
    publish(
      'design.map',
      'confirmed',
      'map v5\n\n' + mappingBlock(commit, 'core-v5', ['src/a.ts'], ['cap.requirement@1']),
    )
    publish(
      'design.map',
      'draft',
      'map v6 draft\n\n' + mappingBlock(commit, 'core-v6', ['src/a.ts'], ['cap.requirement@1']),
    )
    const before = evidence(commit, ['src/a.ts'])
    expect(JSON.stringify(before.review)).toContain('design.map@5')

    const v7 = publish(
      'design.map',
      'confirmed',
      'map v7 confirmed\n\n' + mappingBlock(commit, 'core-v7', ['src/a.ts'], ['cap.requirement@1']),
    )
    const v7Row = repo.libraryStore.version('design.map', 7)
    if (!v7Row) throw new Error('missing v7')
    const resolved = resolve('design.map')
    expect(resolved.ok).toBe(true)
    if (!resolved.ok) return
    expect(resolved.value).toMatchObject({
      latestEditedVersion: 7,
      historicalMaxVersion: 7,
      latestConfirmedVersion: 7,
      currentVersion: 7,
      confirmedVersion: 7,
      confirmed: true,
      pendingVersion: 0,
      confirmationBasis: 'source:owner-confirm:test',
    })
    expect(resolved.value.sha256).toBe(v7Row.bodySha256)
    const after = evidence(commit, ['src/a.ts'])
    const cohesion = after.batches.find((batch) => batch.metric === 'semantic-cohesion')
    expect(cohesion?.source.ref).toBe('Library / design.map@7 · SHA256 ' + v7Row.bodySha256)
    const review = JSON.stringify(after.review)
    expect(review).toContain('design.map@7')
    expect(review).not.toContain('design.map@5')
    expect(review).toContain('commit=' + commit)
    expect(v7.ok).toBe(true)
  })

  it('honours explicit confirmation metadata and reports a mismatched confirmed version', () => {
    publish('explicit.entry', 'confirmed', 'confirmed from code', { source: 'code:abc123' })
    let resolved = resolve('explicit.entry')
    expect(resolved.ok).toBe(true)
    if (!resolved.ok) return
    expect(resolved.value).toMatchObject({
      currentVersion: 1,
      latestConfirmedVersion: 0,
      confirmed: false,
      confirmationBasis: '',
    })
    expect(resolved.value.issues.map((item) => item.kind)).toContain('confirmation-basis-missing')

    db.handle
      .prepare(
        "UPDATE library_entries SET confirmed_version = 1, confirmed_by = 'owner', confirmed_at = '2026-12-18T00:00:00.000Z' WHERE id = 'explicit.entry'",
      )
      .run()
    resolved = resolve('explicit.entry')
    expect(resolved.ok).toBe(true)
    if (!resolved.ok) return
    expect(resolved.value).toMatchObject({
      currentVersion: 1,
      latestConfirmedVersion: 1,
      confirmedVersion: 1,
      confirmed: true,
      confirmationBasis: 'confirmed_version=1 by=owner at=2026-12-18T00:00:00.000Z',
    })

    db.handle
      .prepare("UPDATE library_entries SET confirmed_version = 2 WHERE id = 'explicit.entry'")
      .run()
    resolved = resolve('explicit.entry')
    expect(resolved.ok).toBe(true)
    if (!resolved.ok) return
    expect(resolved.value.issues.map((item) => item.kind)).toContain('confirmed-version-mismatch')
  })
})

describe('candidate integrity and capability versions', () => {
  it('keeps v5 when a newer candidate body is missing or tampered, and fails closed when v5 itself is unverifiable', () => {
    const commit = initGit({ 'src/a.ts': 'export const a = 1\n' })
    publish('cap.requirement', 'confirmed', 'capability v1')
    for (let version = 1; version <= 4; version += 1)
      publish('design.map', 'confirmed', 'map v' + version)
    publish(
      'design.map',
      'confirmed',
      'map v5\n\n' + mappingBlock(commit, 'core', ['src/a.ts'], ['cap.requirement@1']),
    )
    const draft = publish(
      'design.map',
      'draft',
      'map v6 draft\n\n' +
        mappingBlock(commit, 'draft-component', ['src/a.ts'], ['cap.requirement@1']),
    )
    rmSync(draft.path, { force: true })
    let resolved = resolve('design.map')
    expect(resolved.ok).toBe(true)
    if (!resolved.ok) return
    expect(resolved.value).toMatchObject({ currentVersion: 5, confirmed: true, pendingVersion: 6 })
    expect(resolved.value.issues.map((item) => item.kind)).toContain('version-body-missing')
    let result = evidence(commit, ['src/a.ts'])
    expect(result.batches.some((batch) => batch.metric === 'semantic-cohesion')).toBe(true)
    expect(JSON.stringify(result.review)).toContain('正文缺失')

    writeFileSync(draft.path, 'tampered')
    resolved = resolve('design.map')
    expect(resolved.ok).toBe(true)
    if (!resolved.ok) return
    expect(resolved.value).toMatchObject({ currentVersion: 5, confirmed: true })
    expect(resolved.value.issues.map((item) => item.kind)).toContain('version-body-digest-mismatch')
    result = evidence(commit, ['src/a.ts'])
    expect(result.batches.some((batch) => batch.metric === 'semantic-cohesion')).toBe(true)

    const v5 = repo.libraryStore.version('design.map', 5)
    if (!v5) throw new Error('missing v5')
    writeFileSync(join(records, v5.path), 'tampered effective body')
    resolved = resolve('design.map')
    expect(resolved.ok).toBe(false)
    if (resolved.ok) return
    expect(resolved.issues.map((item) => item.kind)).toContain('version-body-digest-mismatch')
    result = evidence(commit, ['src/a.ts'])
    expect(result.batches.some((batch) => batch.metric === 'semantic-cohesion')).toBe(false)
    expect(JSON.stringify(result.review)).toContain('摘要')
  })

  it('fails closed when the latest confirmed candidate body is missing even if an older version is verified', () => {
    const commit = initGit({ 'src/a.ts': 'export const a = 1\n' })
    publish('cap.requirement', 'confirmed', 'capability v1')
    for (let version = 1; version <= 4; version += 1)
      publish('design.map', 'confirmed', 'map v' + version)
    publish(
      'design.map',
      'confirmed',
      'map v5\n\n' + mappingBlock(commit, 'core', ['src/a.ts'], ['cap.requirement@1']),
    )
    const v6 = publish(
      'design.map',
      'confirmed',
      'map v6\n\n' + mappingBlock(commit, 'core-v6', ['src/a.ts'], ['cap.requirement@1']),
    )
    rmSync(v6.path, { force: true })
    const resolved = resolve('design.map')
    expect(resolved.ok).toBe(false)
    if (resolved.ok) return
    expect(resolved.latestEditedVersion).toBe(6)
    expect(resolved.latestConfirmedVersion).toBe(5)
    expect(resolved.issues.map((item) => item.kind)).toContain('version-body-missing')
    const result = evidence(commit, ['src/a.ts'])
    expect(result.batches.some((batch) => batch.metric === 'semantic-cohesion')).toBe(false)
    expect(JSON.stringify(result.review)).toContain('正文缺失')
  })

  it('validates version-exact capability references when one capability has several confirmed versions', () => {
    const commit = initGit({ 'src/a.ts': 'export const a = 1\n' })
    publish('cap.requirement', 'confirmed', 'capability v1')
    publish('cap.requirement', 'confirmed', 'capability v2')
    publish('cap.requirement', 'draft', 'capability v3 draft')
    const v1 = repo.libraryStore.version('cap.requirement', 1)
    const v2 = repo.libraryStore.version('cap.requirement', 2)
    if (!v1 || !v2) throw new Error('missing capability versions')

    const cap = resolve('cap.requirement')
    expect(cap.ok).toBe(true)
    if (!cap.ok) return
    expect(cap.value).toMatchObject({
      currentVersion: 2,
      latestEditedVersion: 3,
      latestConfirmedVersion: 2,
      confirmed: true,
      pendingVersion: 3,
    })
    expect(cap.value.confirmedVersions.map((item) => item.version)).toEqual([1, 2])

    publish(
      'design.map',
      'confirmed',
      'mapping v1 cites v1\n\n' + mappingBlock(commit, 'core', ['src/a.ts'], ['cap.requirement@1']),
    )
    let result = evidence(commit, ['src/a.ts'])
    expect(result.batches.some((batch) => batch.metric === 'semantic-cohesion')).toBe(true)
    const capability = result.review.values?.find((item) => item.label[0] === 'cap.requirement@1')
    expect(capability?.value).toContain('SHA256 ' + v1.bodySha256)
    expect(capability?.value).toContain('historical confirmed version')

    publish(
      'design.map',
      'confirmed',
      'mapping v2 cites v2\n\n' + mappingBlock(commit, 'core', ['src/a.ts'], ['cap.requirement@2']),
    )
    result = evidence(commit, ['src/a.ts'])
    expect(result.batches.some((batch) => batch.metric === 'semantic-cohesion')).toBe(true)
    const current = result.review.values?.find((item) => item.label[0] === 'cap.requirement@2')
    expect(current?.value).toBe('SHA256 ' + v2.bodySha256)

    publish(
      'design.map',
      'confirmed',
      'mapping v3 cites draft\n\n' +
        mappingBlock(commit, 'core', ['src/a.ts'], ['cap.requirement@3']),
    )
    result = evidence(commit, ['src/a.ts'])
    expect(result.batches.some((batch) => batch.metric === 'semantic-cohesion')).toBe(false)
    expect(JSON.stringify(result.review)).toContain('unconfirmed capability reference')
  })
})

describe('mapping trust and refresh stability', () => {
  it('does not treat a confirmed business requirement as a confirmed component mapping, and flags stale mappings after a rename', () => {
    const commitA = initGit({ 'src/a.ts': 'export const a = 1\n' })
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
    git('mv', 'src/a.ts', 'src/b.ts')
    git('commit', '-qm', 'rename')
    const commitB = git('rev-parse', 'HEAD')

    publish('product.delivery', 'confirmed', '业务能力 [git] ' + commitA + ' · src/a.ts')
    let result = evidence(commitA, ['src/a.ts'])
    expect(result.batches.some((batch) => batch.metric === 'semantic-cohesion')).toBe(false)
    let review = JSON.stringify(result.review)
    expect(review).toContain('Suggested component mapping')
    expect(review).toContain('0 confirmed component mappings')

    publish(
      'design.map',
      'draft',
      'draft mapping\n\n' + mappingBlock(commitA, 'core', ['src/a.ts'], ['product.delivery@1']),
    )
    result = evidence(commitA, ['src/a.ts'])
    expect(result.batches.some((batch) => batch.metric === 'semantic-cohesion')).toBe(false)
    expect(JSON.stringify(result.review)).toContain('Confirmed version required')

    publish(
      'design.map',
      'confirmed',
      'confirmed mapping for A\n\n' +
        mappingBlock(commitA, 'core', ['src/a.ts'], ['product.delivery@1']) +
        '\n\n[git] ' +
        commitA +
        ' · src/a.ts\n\n[git] ' +
        commitB +
        ' · src/b.ts',
    )
    result = evidence(commitA, ['src/a.ts'])
    expect(result.batches.some((batch) => batch.metric === 'semantic-cohesion')).toBe(true)
    review = JSON.stringify(result.review)
    expect(review).toContain('1 confirmed component mappings')
    expect(review).toContain('1 mapped capabilities')

    const renamed = evidence(commitB, ['src/b.ts'])
    expect(renamed.batches.some((batch) => batch.metric === 'semantic-cohesion')).toBe(false)
    review = JSON.stringify(renamed.review)
    expect(review).toContain('stale mapping')
    expect(review).toContain('src/a.ts → src/b.ts')
    expect(review).toContain('Suggested component mapping')
    expect(review).toContain('src/b.ts')

    publish(
      'design.map',
      'confirmed',
      'confirmed mapping for B\n\n' +
        mappingBlock(commitB, 'core', ['src/b.ts'], ['product.delivery@1']),
    )
    const remapped = evidence(commitB, ['src/b.ts'])
    expect(remapped.batches.some((batch) => batch.metric === 'semantic-cohesion')).toBe(true)
    expect(JSON.stringify(remapped.review)).toContain('design.map@3')
  })

  it('does not lose version metadata across repeated refresh and project-document sync', () => {
    const docPath = 'docs/product/library/design.map.md'
    mkdirSync(join(root, 'docs/product/library'), { recursive: true })
    for (let version = 1; version <= 5; version += 1) {
      const content = entryBody(
        header('design.map', 'confirmed', 'owner-confirm:test'),
        'map v' + version,
      )
      writeFileSync(join(root, docPath), content)
      publish('design.map', 'confirmed', 'map v' + version, { sourcePath: docPath })
    }
    publish('design.map', 'draft', 'map v6 draft', { sourcePath: docPath })
    const v5 = repo.libraryStore.version('design.map', 5)
    if (!v5) throw new Error('missing v5')

    refreshLibraryIndex({ recordsRoot: records, projectPath: root, repo, now: NOW })
    expect(repo.libraryStore.byId('design.map')).toMatchObject({
      entryVersion: 5,
      status: 'confirmed',
      bodySha256: v5.bodySha256,
      provenanceKind: 'user',
    })

    repo.syncLibrary(loadLibrary(root).entries, NOW)
    let resolved = resolve('design.map')
    expect(resolved.ok).toBe(true)
    if (!resolved.ok) return
    expect(resolved.value).toMatchObject({
      currentVersion: 5,
      confirmed: true,
      latestEditedVersion: 6,
    })

    for (let round = 0; round < 3; round += 1) {
      refreshLibraryIndex({ recordsRoot: records, projectPath: root, repo, now: NOW })
      resolved = resolve('design.map')
      expect(resolved.ok).toBe(true)
      if (!resolved.ok) return
      expect(resolved.value).toMatchObject({
        currentVersion: 5,
        latestEditedVersion: 6,
        latestConfirmedVersion: 5,
        confirmed: true,
        indexedVersion: 5,
      })
      expect(repo.libraryStore.versions('design.map')).toHaveLength(6)
      expect(repo.libraryStore.byId('design.map')).toMatchObject({
        entryVersion: 5,
        bodySha256: v5.bodySha256,
        source: 'owner-confirm:test',
        provenanceKind: 'user',
      })
    }
    const baseline = loadLibraryBaseline({
      recordsRoot: records,
      projectPath: root,
      library: repo.libraryStore,
    })
    expect(baseline.entries.map((item) => item.entry.id)).toEqual(['design.map'])
    expect(baseline.versions[0]).toMatchObject({
      currentVersion: 5,
      latestEditedVersion: 6,
      latestConfirmedVersion: 5,
      pendingVersion: 6,
      confirmed: true,
    })
    expect(baseline.issues.map((item) => item.kind)).toContain('pending-draft-version')
    expect(baseline.issues.map((item) => item.kind)).not.toContain('legacy-digest-unverifiable')
  })
})

describe('library snapshot consistency under repeated storage rows', () => {
  it('reports only one pending change for a duplicate draft record', () => {
    const id = 'design.repeat'
    publish(id, 'confirmed', 'confirmed baseline')
    publish(id, 'draft', 'pending draft')
    const rows = repo.libraryStore.versions(id)
    const draft = rows.at(-1)
    if (!draft) throw new Error('missing draft')
    const history = vi.spyOn(repo.libraryStore, 'versions').mockReturnValueOnce([...rows, draft])
    try {
      const result = resolve(id)
      if (!result.ok) throw new Error(JSON.stringify(result.issues))
      expect(result.value).toMatchObject({
        currentVersion: 1,
        confirmedVersion: 1,
        pendingVersion: 2,
      })
      expect(
        result.value.issues.filter((item) => item.kind === 'pending-draft-version'),
      ).toMatchObject([{ version: 2 }])
    } finally {
      history.mockRestore()
    }
  })

  it('does not promote a draft whose version number also appears in a contradictory confirmation row', () => {
    const id = 'design.conflicting'
    publish(id, 'confirmed', 'approved baseline')
    publish(id, 'draft', 'unconfirmed revision', { source: 'owner-confirm:test' })
    const [baseline, draft] = repo.libraryStore.versions(id)
    if (!baseline || !draft) throw new Error('missing version history')
    const history = vi
      .spyOn(repo.libraryStore, 'versions')
      .mockReturnValueOnce([baseline, { ...draft, status: 'confirmed' }, draft])
    try {
      const result = resolve(id)
      if (!result.ok) throw new Error(JSON.stringify(result.issues))
      expect(result.value).toMatchObject({
        currentVersion: 1,
        latestConfirmedVersion: 1,
        pendingVersion: 2,
      })
      expect(result.value.confirmedVersions).toEqual([{ version: 1, sha256: baseline.bodySha256 }])
      expect(result.value.content).toContain('approved baseline')
      expect(result.value.content).not.toContain('unconfirmed revision')
      expect(result.value.issues.map((item) => item.kind)).toContain('confirmation-basis-missing')
    } finally {
      history.mockRestore()
    }
  })
})

describe('historical library reads at a cutoff', () => {
  const id = 'policy.archive'
  const first = '2026-12-01T12:00:00.000Z'
  const second = '2026-12-02T12:00:00.000Z'
  const third = '2026-12-03T12:00:00.000Z'
  const fourth = '2026-12-04T12:00:00.000Z'

  function at(time: string) {
    const row = repo.libraryStore.byId(id)
    if (!row) throw new Error('missing history fixture')
    return libraryVersionAt({
      library: repo.libraryStore,
      recordsRoot: records,
      row,
      cutoff: Date.parse(time),
    })
  }

  it('keeps the earlier confirmed policy effective across successive drafts and a later confirmation', () => {
    publish(id, 'confirmed', 'Original policy', { now: first })
    publish(id, 'draft', 'First proposed change', { now: second })
    publish(id, 'draft', 'Second proposed change', { now: third })
    publish(id, 'confirmed', 'New policy', { now: fourth })
    db.prepare(
      'UPDATE library_entries SET confirmed_version=4, confirmed_by=?, confirmed_at=? WHERE id=?',
    ).run('fixture', fourth, id)
    const beforeApproval = at(third)
    expect(beforeApproval).toMatchObject({ version: 1, confirmed: true })
    expect(beforeApproval).toHaveProperty('body', expect.stringContaining('Original policy'))
    const afterApproval = at(fourth)
    expect(afterApproval).toMatchObject({ version: 4, confirmed: true })
    expect(afterApproval).toHaveProperty('body', expect.stringContaining('New policy'))
  })

  it('keeps an earlier retirement boundary when later edits are still drafts', () => {
    publish(id, 'confirmed', 'Retired policy', { now: first })
    publish(id, 'superseded', 'Retirement', { now: second })
    publish(id, 'draft', 'Replacement proposal', { now: third })
    publish(id, 'confirmed', 'Future approval', { now: fourth })
    expect(at(second)).toBe('superseded')
    const replacement = at(third)
    expect(replacement).toMatchObject({ version: 3, confirmed: false })
    expect(replacement).toHaveProperty('body', expect.stringContaining('Replacement proposal'))
  })

  it('reports a corrupted historical body without substituting the subsequently verified policy', () => {
    const old = publish(id, 'confirmed', 'Earlier policy', { now: first })
    publish(id, 'confirmed', 'Later policy', { now: fourth })
    writeFileSync(old.path, 'wrong historical body')
    expect(at(second)).toBe('version-body-digest-mismatch')
    expect(at(fourth)).toMatchObject({ version: 2, confirmed: true })
  })
})
