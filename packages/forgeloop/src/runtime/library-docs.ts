import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { errorMessage } from '../domain/errors.js'
import {
  LIBRARY_DOC_DIR,
  LIBRARY_HEADER,
  LibraryError,
  parseLibraryEntry,
  provenanceOfSource,
  validateLibrary,
  type LibraryDigest,
  type LibraryEntry,
  type LibraryStatus,
} from '../domain/library.js'
import { MAX_DOC_READ_BYTES, readProjectDoc, resolveProjectDoc } from './project-docs.js'
import { acquireHostLock } from './lock.js'
import { resolveLibraryVersion } from './library-versions.js'
import type { Repository } from '../records/repository.js'
import type { LibraryEntryRow, LibraryStore } from '../records/library-store.js'

/** 读取需求库所需的现场：记录根决定系统存储位置，项目路径只用于引导回落。 */
export interface LibrarySource {
  readonly recordsRoot: string
  readonly projectPath: string
  readonly repo: Repository
  readonly now: string
}

export interface LoadedLibraryEntry {
  readonly entry: LibraryEntry
  readonly sha256: string
  readonly bytes: number
  readonly content: string
}

export interface LoadedLibrary {
  readonly entries: readonly LoadedLibraryEntry[]
  readonly digest: LibraryDigest
  readonly warnings: readonly string[]
}

type CachedFile = {
  readonly stamp: string
  readonly refStamp: string
  readonly item: LoadedLibraryEntry | null
}

const loadedFiles = new Map<string, Map<string, CachedFile>>()
const syncedLibraries = new WeakMap<Repository, string>()

function projectFiles(projectPath: string): Map<string, CachedFile> {
  const current = loadedFiles.get(projectPath)
  if (current) return current
  if (loadedFiles.size >= 32) {
    const oldest = loadedFiles.keys().next().value
    if (oldest !== undefined) loadedFiles.delete(oldest)
  }
  const files = new Map<string, CachedFile>()
  loadedFiles.set(projectPath, files)
  return files
}

function stampOf(projectPath: string, path: string): string {
  if (!path) return ''
  const full = join(projectPath, path)
  if (!existsSync(full)) return ''
  const stat = statSync(full, { bigint: true })
  return `${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`
}

function loadEntryFile(projectPath: string, path: string): LoadedLibraryEntry | null {
  const project = projectFiles(projectPath)
  const stamp = stampOf(projectPath, path)
  const existing = project.get(path)
  if (
    existing &&
    stamp === existing.stamp &&
    stampOf(projectPath, existing.item?.entry.ref ?? '') === existing.refStamp
  ) {
    return existing.item
  }
  const read = readProjectDoc(projectPath, path)
  if (!read.ok) throw new LibraryError(`需求库条目不可读：${path}（${read.reason}）`)
  if (read.truncated) throw new LibraryError(`需求库条目超过读取上限：${path}`)
  if (!read.content.replace(/^\uFEFF/, '').startsWith(LIBRARY_HEADER)) {
    project.set(path, { stamp, refStamp: '', item: null })
    return null
  }
  const entry = parseLibraryEntry(read.content, path)
  const refStamp = stampOf(projectPath, entry.ref)
  const content = entry.ref ? refContent(projectPath, entry) : entry.body
  const item = {
    entry,
    sha256: digestOf(content),
    bytes: Buffer.byteLength(content, 'utf8'),
    content,
  }
  project.set(path, { stamp, refStamp, item })
  return item
}

export interface LibraryBaselineIssue {
  readonly id: string
  readonly kind: string
  readonly reason: string
}

export interface LibraryBaselineEntry {
  readonly id: string
  readonly path: string
  readonly status: LibraryStatus
  readonly domain: string
  readonly source: string
  readonly indexedVersion: number
  readonly latestEditedVersion: number
  readonly currentVersion: number
  readonly historicalMaxVersion: number
  readonly latestConfirmedVersion: number
  readonly pendingVersion: number
  readonly confirmedVersion: number
  readonly bodySha256: string
  readonly confirmed: boolean
  readonly confirmationBasis: string
  readonly legacyDigest: boolean
}

export interface LibraryBaseline {
  readonly entries: readonly LoadedLibraryEntry[]
  readonly metadata: readonly LibraryEntryRow[]
  readonly issues: readonly LibraryBaselineIssue[]
  readonly warnings?: readonly string[]
  readonly incomplete: boolean
  readonly source: 'empty' | 'store' | 'docs' | 'mixed' | 'metadata'
  readonly resolved: readonly {
    readonly id: string
    readonly version: number
    readonly bodySha256: string
    readonly bytes: number
    readonly source: string
    readonly provenanceKind: string
    readonly status?: LibraryStatus | undefined
    readonly title?: string | undefined
    readonly domain?: string | undefined
    readonly topics?: readonly string[] | undefined
    readonly summary?: string | undefined
    readonly always?: boolean | undefined
    readonly path?: string | undefined
    readonly ref?: string | undefined
    readonly provenanceDetail?: string | undefined
    readonly declaredAt?: string | undefined
  }[]
  readonly versions: readonly LibraryBaselineEntry[]
}

function baselineFiles(projectPath: string, issues: LibraryBaselineIssue[], warnings: string[]) {
  const files = new Map<string, LoadedLibraryEntry>()
  const duplicates = new Set<string>()
  for (const path of markdownFiles(projectPath)) {
    try {
      const item = loadEntryFile(projectPath, path)
      if (!item) {
        warnings.push(`跳过非条目文档：${path}`)
        continue
      }
      const id = item.entry.id
      if (files.has(id) || duplicates.has(id)) {
        files.delete(id)
        duplicates.add(id)
        issues.push({ id, kind: 'duplicate-id', reason: '项目文件的条目 id 重复' })
        continue
      }
      const raw = readProjectDoc(projectPath, path)
      if (!raw.ok || raw.truncated) throw new LibraryError('无法读取原始条目')
      files.set(id, {
        ...item,
        sha256: digestOf(raw.content),
        bytes: Buffer.byteLength(raw.content, 'utf8'),
      })
    } catch (error) {
      issues.push({
        id: path,
        kind: 'project-doc-unreadable',
        reason: `项目文档不可读：${errorMessage(error)}`,
      })
    }
  }
  return files
}

function resolveVersionMetadata(input: {
  readonly recordsRoot: string
  readonly library: LibraryStore
  readonly row: LibraryEntryRow
}) {
  const resolution = resolveLibraryVersion(input)
  if (!resolution.ok) return { ok: false as const, issues: resolution.issues }
  const value = resolution.value
  const effective = value.entry
  const provenanceKind = provenanceOfSource(effective.source)
  return {
    ok: true as const,
    entry: {
      entry: value.entry,
      sha256: value.sha256,
      bytes: value.bytes,
      content: value.content,
    },
    resolved: {
      id: value.row.id,
      version: value.currentVersion,
      bodySha256: value.version.bodySha256,
      bytes: value.bytes,
      source: effective.source,
      provenanceKind,
      status: effective.status,
      title: effective.title,
      domain: effective.domain ?? value.row.domain,
      topics: effective.topics,
      summary: effective.summary,
      always: effective.always,
      path: effective.path,
      ref: effective.ref,
      provenanceDetail: effective.provenanceDetail ?? '{}',
      declaredAt: effective.updatedAt,
    },
    metadata: {
      id: value.row.id,
      path: effective.path,
      status: effective.status,
      domain: effective.domain ?? value.row.domain,
      source: effective.source,
      indexedVersion: value.indexedVersion,
      latestEditedVersion: value.latestEditedVersion,
      currentVersion: value.currentVersion,
      historicalMaxVersion: value.historicalMaxVersion,
      latestConfirmedVersion: value.latestConfirmedVersion,
      pendingVersion: value.pendingVersion,
      confirmedVersion: value.confirmedVersion,
      bodySha256: value.sha256,
      confirmed: value.confirmed,
      confirmationBasis: value.confirmationBasis,
      legacyDigest: value.legacyDigest,
    } satisfies LibraryBaselineEntry,
    issues: value.issues.map((item) => ({
      id: value.row.id,
      kind: item.kind,
      reason: item.message,
    })),
  }
}

function fallbackBaselineEntry(
  row: LibraryEntryRow,
  file: LoadedLibraryEntry | undefined,
  latestVersion: number,
): { readonly entry?: LoadedLibraryEntry; readonly issue: LibraryBaselineIssue } {
  if (
    !row.missing &&
    file &&
    latestVersion === 0 &&
    file.entry.status === row.status &&
    (!row.bodySha256 || file.sha256 === row.bodySha256)
  ) {
    return {
      entry: file,
      issue: { id: row.id, kind: 'project-fallback', reason: '系统正文不可用，读取项目文件' },
    }
  }
  return { issue: { id: row.id, kind: 'metadata-only', reason: '正文缺失，仅保留元数据' } }
}

function sourceOfBaseline(
  entries: number,
  metadata: number,
  storedCount: number,
): LibraryBaseline['source'] {
  if (entries === 0) return metadata > 0 ? 'metadata' : 'empty'
  if (storedCount === 0) return 'docs'
  return storedCount < entries ? 'mixed' : 'store'
}

export function loadLibraryBaseline(input: {
  readonly recordsRoot: string
  readonly projectPath: string
  readonly library: LibraryStore
}): LibraryBaseline {
  const metadata = input.library.list()
  const issues: LibraryBaselineIssue[] = []
  const warnings: string[] = []
  const files = baselineFiles(input.projectPath, issues, warnings)
  const entries: LoadedLibraryEntry[] = []
  const versions: LibraryBaselineEntry[] = []
  const resolved: LibraryBaseline['resolved'][number][] = []
  let storedCount = 0
  for (const row of metadata) {
    const file = files.get(row.id)
    files.delete(row.id)
    const latestVersion = input.library.latestVersion(row.id)
    if (!row.missing && latestVersion > 0) {
      const result = resolveVersionMetadata({
        recordsRoot: input.recordsRoot,
        library: input.library,
        row,
      })
      if (result.ok) {
        entries.push(result.entry)
        resolved.push(result.resolved)
        versions.push(result.metadata)
        issues.push(...result.issues)
        storedCount += 1
        continue
      }
      issues.push(
        ...result.issues.map((item) => ({ id: row.id, kind: item.kind, reason: item.message })),
      )
    }
    const fallback = fallbackBaselineEntry(row, file, latestVersion)
    if (fallback.entry) entries.push(fallback.entry)
    issues.push(fallback.issue)
  }
  for (const item of files.values()) {
    entries.push(item)
    issues.push({
      id: item.entry.id,
      kind: 'unregistered-project-entry',
      reason: '项目条目尚未登记到系统存储',
    })
  }
  return {
    entries,
    metadata,
    issues,
    warnings,
    incomplete: issues.length > 0,
    source: sourceOfBaseline(entries.length, metadata.length, storedCount),
    resolved,
    versions,
  }
}

function loadedLibraryOf(
  entries: readonly LoadedLibraryEntry[],
  warnings: readonly string[],
): LoadedLibrary {
  validateLibrary(entries.map((item) => item.entry))
  return {
    entries,
    digest: {
      entries: entries.map((item) => ({
        id: item.entry.id,
        status: item.entry.status,
        sha256: item.sha256,
        bytes: item.bytes,
        path: item.entry.path,
        ref: item.entry.ref,
      })),
    },
    warnings,
  }
}

export function refreshLibraryIndex(input: LibrarySource): LoadedLibrary {
  const baseline = loadLibraryBaseline({
    recordsRoot: input.recordsRoot,
    projectPath: input.projectPath,
    library: input.repo.libraryStore,
  })
  const damaged = baseline.issues.find(
    (item) => item.kind === 'project-doc-unreadable' || item.kind === 'duplicate-id',
  )
  if (damaged && baseline.source !== 'store' && baseline.source !== 'mixed')
    throw new LibraryError(damaged.reason)
  if (
    !baseline.entries.length &&
    baseline.metadata.some((row) => !row.missing && row.bodySha256 !== '')
  ) {
    throw new LibraryError(baseline.issues[0]?.reason ?? '需求库正文缺失')
  }
  const loaded = loadedLibraryOf(baseline.entries, [
    ...(baseline.warnings ?? []),
    ...baseline.issues
      .filter((item) => item.kind !== 'unregistered-project-entry')
      .map((item) => (item.id ? `${item.id}：${item.reason}` : item.reason)),
  ])
  const identity = digestOf(
    JSON.stringify({
      entries: loaded.entries.map(({ entry, sha256 }) => ({
        ...entry,
        body: undefined,
        sha256,
      })),
      index: baseline.metadata.map((row) => ({
        id: row.id,
        entryVersion: row.entryVersion,
        bodySha256: row.bodySha256,
        sha256: row.sha256,
        source: row.source,
        provenanceKind: row.provenanceKind,
        status: row.status,
        missing: row.missing,
      })),
    }),
  )
  if (syncedLibraries.get(input.repo) !== identity) {
    input.repo.libraryStore.syncProjectFiles(loaded.entries, input.now)
    input.repo.libraryStore.reconcileVersioned(baseline.resolved, input.now)
    syncedLibraries.set(input.repo, identity)
  }
  return loaded
}

export interface LibraryConsistencyIssue {
  readonly id: string
  readonly kind: string
  readonly reason: string
}

export interface LibraryConsistencyReport {
  readonly project: string | null
  readonly counts: {
    readonly indexed: number
    readonly readable: number
    readonly missing: number
    readonly confirmed: number
    readonly draft: number
    readonly superseded: number
    readonly pending: number
    readonly versions: number
  }
  readonly entries: readonly LibraryBaselineEntry[]
  readonly issues: readonly LibraryConsistencyIssue[]
  readonly unregisteredProjectEntries: readonly string[]
  readonly incomplete: boolean
}

export function libraryConsistencyReport(input: {
  readonly recordsRoot: string
  readonly projectPath: string
  readonly repo: Repository
  readonly now?: string
  readonly project?: string
  readonly databasePath?: string
}): LibraryConsistencyReport {
  if (
    input.project !== undefined &&
    input.databasePath !== undefined &&
    !input.databasePath
      .replaceAll('\\', '/')
      .endsWith(`/projects/${input.project}/records.sqlite`) &&
    !input.databasePath.replaceAll('\\', '/').endsWith(`projects/${input.project}/records.sqlite`)
  ) {
    return {
      project: input.project,
      counts: {
        indexed: 0,
        readable: 0,
        missing: 0,
        confirmed: 0,
        draft: 0,
        superseded: 0,
        pending: 0,
        versions: 0,
      },
      entries: [],
      issues: [
        {
          id: input.project,
          kind: 'project-database-mismatch',
          reason: `记录库路径 ${input.databasePath} 不属于项目 ${input.project}`,
        },
      ],
      unregisteredProjectEntries: [],
      incomplete: true,
    }
  }
  const baseline = loadLibraryBaseline({
    recordsRoot: input.recordsRoot,
    projectPath: input.projectPath,
    library: input.repo.libraryStore,
  })
  const metadata = baseline.metadata
  const readable = baseline.entries.length
  const effective = new Map(baseline.versions.map((entry) => [entry.id, entry]))
  const effectiveStatus = (row: LibraryEntryRow): LibraryStatus =>
    effective.get(row.id)?.status ?? row.status
  return {
    project: input.project ?? null,
    counts: {
      indexed: metadata.filter((row) => !row.missing).length,
      readable,
      missing: metadata.filter((row) => row.missing).length,
      confirmed: metadata.filter((row) => !row.missing && effectiveStatus(row) === 'confirmed')
        .length,
      draft: metadata.filter((row) => !row.missing && effectiveStatus(row) === 'draft').length,
      superseded: metadata.filter((row) => !row.missing && effectiveStatus(row) === 'superseded')
        .length,
      pending: baseline.versions.filter((entry) => entry.pendingVersion > 0).length,
      versions: metadata.reduce(
        (sum, row) => sum + input.repo.libraryStore.versions(row.id).length,
        0,
      ),
    },
    entries: baseline.versions,
    issues: baseline.issues.filter((item) => item.kind !== 'unregistered-project-entry'),
    unregisteredProjectEntries: baseline.issues
      .filter((item) => item.kind === 'unregistered-project-entry')
      .map((item) => item.id),
    incomplete: baseline.incomplete,
  }
}

/**
 * 按 id 读一条正文。系统存储有版本行时按版本历史核实当前生效版本；
 * 没有版本行（尚未迁入系统）时读这一条的项目文件，不受同目录其它文件影响。
 */
export function readLibraryDocument(input: {
  readonly recordsRoot: string
  readonly projectPath: string
  readonly id: string
  readonly repo?: Repository | undefined
}): LoadedLibraryEntry | null {
  const snapshot = input.repo?.libraryStore.byId(input.id)
  if (input.repo && snapshot && !snapshot.missing) {
    if (input.repo.libraryStore.latestVersion(snapshot.id) > 0) {
      const resolution = resolveLibraryVersion({
        recordsRoot: input.recordsRoot,
        library: input.repo.libraryStore,
        row: snapshot,
      })
      if (resolution.ok) {
        const value = resolution.value
        return {
          entry: value.entry,
          sha256: value.sha256,
          bytes: value.bytes,
          content: value.content,
        }
      }
      throw new LibraryError(resolution.issues[0]?.message ?? `条目 ${input.id} 正文不可用`)
    }
    return readOneProjectEntry(input.projectPath, snapshot.path, input.id)
  }
  if (snapshot && snapshot.path)
    return readOneProjectEntry(input.projectPath, snapshot.path, input.id)
  try {
    return loadLibrary(input.projectPath).entries.find(({ entry }) => entry.id === input.id) ?? null
  } catch (error) {
    if (!snapshot || snapshot.missing) throw error
    throw new LibraryError(`条目 ${input.id} 与上次有效版本不同：${errorMessage(error)}`)
  }
}

function readOneProjectEntry(
  projectPath: string,
  path: string,
  id: string,
): LoadedLibraryEntry | null {
  if (!path) return null
  const loaded = loadEntryFile(projectPath, path)
  return loaded && loaded.entry.id === id ? loaded : null
}

export interface LibraryDocumentChange {
  readonly path: string
  readonly content: string
  readonly expectedSha256?: string | undefined
}

function digestOf(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function contentAt(path: string): string | null {
  return existsSync(path) ? readFileSync(path, 'utf8') : null
}

function prepareChange(projectPath: string, change: LibraryDocumentChange) {
  const target = resolveProjectDoc(projectPath, change.path)
  if (!target.ok) throw new LibraryError(target.reason)
  if (!target.relative.startsWith(`${LIBRARY_DOC_DIR}/`)) {
    throw new LibraryError(`需求库写入目标越界：${target.relative}`)
  }
  if (Buffer.byteLength(change.content, 'utf8') > MAX_DOC_READ_BYTES) {
    throw new LibraryError(`需求库条目超过读取上限：${target.relative}`)
  }
  const entry = parseLibraryEntry(change.content, target.relative)
  if (entry.ref) refContent(projectPath, entry)
  const previous = contentAt(target.path)
  const previousSha256 = previous === null ? undefined : digestOf(previous)
  if (previous !== change.content && previousSha256 !== change.expectedSha256) {
    throw new LibraryError(`需求库条目已变化：${target.relative}`)
  }
  return { entry, full: target.path, previous, content: change.content }
}

function writeLibraryFile(file: string, content: string): void {
  const temp = `${file}.${randomUUID()}.tmp`
  mkdirSync(dirname(file), { recursive: true })
  try {
    writeFileSync(temp, content, { encoding: 'utf8', flag: 'wx' })
    renameSync(temp, file)
  } finally {
    rmSync(temp, { force: true })
  }
}

function applyLibraryChanges(
  projectPath: string,
  changes: readonly LibraryDocumentChange[],
  sync?: (library: LoadedLibrary) => void,
): LoadedLibrary {
  const current = loadLibrary(projectPath)
  const prepared = changes.map((change) => prepareChange(projectPath, change))
  const paths = new Set(prepared.map((change) => change.entry.path))
  if (paths.size !== prepared.length) throw new LibraryError('需求库发布包含重复路径')
  validateLibrary([
    ...current.entries.filter(({ entry }) => !paths.has(entry.path)).map(({ entry }) => entry),
    ...prepared.map(({ entry }) => entry),
  ])
  const written: typeof prepared = []
  try {
    for (const change of prepared) {
      if (change.previous === change.content) continue
      if (contentAt(change.full) !== change.previous) {
        throw new LibraryError(`需求库条目已变化：${change.entry.path}`)
      }
      writeLibraryFile(change.full, change.content)
      written.push(change)
    }
    const next = loadLibrary(projectPath)
    sync?.(next)
    return next
  } catch (error) {
    restoreLibraryChanges(written)
    throw error
  }
}

function restoreLibraryChanges(changes: ReturnType<typeof prepareChange>[]): void {
  const errors: string[] = []
  for (const change of changes.reverse()) {
    try {
      if (contentAt(change.full) !== change.content) {
        errors.push(`${change.entry.path} 已被其他写入更新`)
      } else if (change.previous === null) {
        rmSync(change.full, { force: true })
      } else {
        writeLibraryFile(change.full, change.previous)
      }
    } catch (error) {
      errors.push(`${change.entry.path} ${errorMessage(error)}`)
    }
  }
  if (errors.length) throw new LibraryError(`需求库恢复不完整：${errors.join('，')}`)
}

export function publishLibraryDocuments(
  projectPath: string,
  changes: readonly LibraryDocumentChange[],
  sync?: (library: LoadedLibrary) => void,
): LoadedLibrary {
  const lockPath = resolveProjectDoc(projectPath, `${LIBRARY_DOC_DIR}/.publication/lock.md`)
  if (!lockPath.ok) throw new LibraryError(lockPath.reason)
  const lockRoot = dirname(lockPath.path)
  mkdirSync(lockRoot, { recursive: true })
  const lock = acquireHostLock(lockRoot, randomUUID())
  if (!lock.acquired) throw new LibraryError(`需求库正在发布：${lock.reason}`)
  try {
    return applyLibraryChanges(projectPath, changes, sync)
  } finally {
    lock.release()
  }
}

export function loadLibrary(projectPath: string): LoadedLibrary {
  const entries: LoadedLibraryEntry[] = []
  const warnings: string[] = []
  const paths = new Set(markdownFiles(projectPath))
  const files = projectFiles(projectPath)
  for (const path of files.keys()) if (!paths.has(path)) files.delete(path)
  for (const path of paths) {
    const loaded = loadEntryFile(projectPath, path)
    if (loaded) entries.push(loaded)
    else warnings.push(`跳过非条目文档：${path}`)
  }
  validateLibrary(entries.map((item) => item.entry))
  return {
    entries,
    digest: {
      entries: entries.map((item) => ({
        id: item.entry.id,
        status: item.entry.status,
        sha256: item.sha256,
        bytes: item.bytes,
        path: item.entry.path,
        ref: item.entry.ref,
      })),
    },
    warnings,
  }
}

function refContent(projectPath: string, entry: LibraryEntry): string {
  const read = readProjectDoc(projectPath, entry.ref)
  if (!read.ok) {
    throw new LibraryError(`引用条目 ${entry.path} 的文档不可读：${entry.ref}（${read.reason}）`)
  }
  if (read.truncated) {
    throw new LibraryError(`引用条目 ${entry.path} 的文档超过读取上限：${entry.ref}`)
  }
  return read.content
}

export function markdownFiles(projectPath: string): string[] {
  const root = join(projectPath, LIBRARY_DOC_DIR)
  if (!existsSync(root)) return []
  const files: string[] = []
  const walk = (dir: string): void => {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, item.name)
      if (item.isSymbolicLink()) continue
      if (item.isDirectory()) {
        walk(full)
        continue
      }
      if (!item.isFile() || !item.name.toLowerCase().endsWith('.md')) continue
      files.push(relative(projectPath, full).split(sep).join('/'))
    }
  }
  walk(root)
  return files.sort()
}
