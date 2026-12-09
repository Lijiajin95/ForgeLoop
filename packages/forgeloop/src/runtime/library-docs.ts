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
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { errorMessage } from '../domain/errors.js'
import {
  LIBRARY_DOC_DIR,
  LIBRARY_HEADER,
  LibraryError,
  parseLibraryEntry,
  validateLibrary,
  type LibraryDigest,
  type LibraryEntry,
} from '../domain/library.js'
import { MAX_DOC_READ_BYTES, readProjectDoc, resolveProjectDoc } from './project-docs.js'
import { acquireHostLock } from './lock.js'
import { loadLibraryFromStore } from './library-storage.js'
import type { Repository } from '../records/repository.js'
import type { LibraryEntryRow } from '../records/library-store.js'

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

/**
 * 需求库读取入口：条目一旦发布到系统存储，存储就是权威，不再扫项目目录。
 * 索引里只有项目内文件同步来的条目（尚无版本行）时，仍未迁入系统，按文件读取。
 */
function loadAuthoritativeLibrary(input: LibrarySource): LoadedLibrary {
  return hasStoredVersions(input.repo) ? loadStoredLibrary(input) : loadLibrary(input.projectPath)
}

/**
 * 部分条目有版本行、部分没有，说明迁移只做了一半：此时按存储严格读取，
 * 缺版本行的那条会作为损坏报出来，而不是静默回落到项目文件。
 */
function hasStoredVersions(repo: Repository): boolean {
  return repo.libraryStore
    .list()
    .some((row) => !row.missing && repo.libraryStore.version(row.id, row.entryVersion) !== null)
}

function loadStoredLibrary(input: LibrarySource): LoadedLibrary {
  const entries: LoadedLibraryEntry[] = []
  for (const item of loadLibraryFromStore(input.recordsRoot, input.repo).entries) {
    entries.push({
      entry: item.entry,
      sha256:
        item.entry.bodySha256 === undefined || item.entry.bodySha256 === ''
          ? digestOf(item.content)
          : item.entry.bodySha256,
      bytes: Buffer.byteLength(item.content, 'utf8'),
      content: item.content,
    })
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
    warnings: [],
  }
}

export function refreshLibraryIndex(input: LibrarySource): LoadedLibrary {
  const loaded = loadAuthoritativeLibrary(input)
  const identity = digestOf(
    JSON.stringify(
      loaded.entries.map(({ entry, sha256 }) => ({
        ...entry,
        body: undefined,
        sha256,
      })),
    ),
  )
  if (syncedLibraries.get(input.repo) !== identity) {
    input.repo.syncLibrary(loaded.entries, input.now)
    syncedLibraries.set(input.repo, identity)
  }
  return loaded
}

/**
 * 按 id 读一条正文。系统存储有该条的版本行就只认它；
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
    const found = storedEntry(input.repo, input.recordsRoot, snapshot)
    if (found) return found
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

function storedEntry(
  repo: Repository,
  recordsRoot: string,
  snapshot: LibraryEntryRow,
): LoadedLibraryEntry | null {
  const version = repo.libraryStore.version(snapshot.id, snapshot.entryVersion)
  if (!version) return null
  const full = isAbsolute(version.path) ? version.path : join(recordsRoot, version.path)
  if (!existsSync(full)) {
    throw new LibraryError(`条目 ${snapshot.id} 版本 ${version.version} 正文缺失：${version.path}`)
  }
  const content = readFileSync(full, 'utf8')
  if (digestOf(content) !== version.bodySha256) {
    throw new LibraryError(`条目 ${snapshot.id} 版本 ${version.version} 正文摘要不符`)
  }
  const entry = parseLibraryEntry(content, snapshot.path)
  return {
    entry: { ...entry, entryVersion: snapshot.entryVersion, bodySha256: version.bodySha256 },
    sha256: version.bodySha256,
    bytes: Buffer.byteLength(content, 'utf8'),
    content,
  }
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
