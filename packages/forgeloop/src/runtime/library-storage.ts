import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  LibraryError,
  domainOf,
  normalizeProjectDocPath,
  parseLibraryEntry,
  type LibraryEntry,
} from '../domain/library.js'
import { RuleViolationError } from '../domain/errors.js'
import type { Repository } from '../records/repository.js'
import type { LibraryStore, LibraryVersionRow } from '../records/library-store.js'

export const LIBRARY_STORAGE_DIR = 'library/entries'

function sha256Of(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function padded(version: number): string {
  return `v${String(version).padStart(4, '0')}`
}

/** 版本化正文路径：`<recordsRoot>/library/entries/<id>/vNNNN-<sha8>.md`。 */
export function libraryEntryPath(
  recordsRoot: string,
  id: string,
  version: number,
  bodySha256: string,
): string {
  return join(
    recordsRoot,
    LIBRARY_STORAGE_DIR,
    id,
    `${padded(version)}-${bodySha256.slice(0, 8)}.md`,
  )
}

export interface PublishInput {
  readonly recordsRoot: string
  readonly repo: { readonly libraryStore: LibraryStore }
  readonly body: string
  readonly changeReason: string
  readonly changedBy: string
  readonly now: string
  readonly triggerReq?: string
  /**
   * 正文来源文件（项目内相对 Markdown 路径）。记录里保留它，便于从条目反查原始文档；
   * 缺省时记录为空而不是指向某个占位文件。
   */
  readonly sourcePath?: string
}

export type PublishResult =
  | { readonly ok: true; readonly id: string; readonly version: number; readonly path: string }
  | { readonly ok: false; readonly reason: string }

/**
 * 写入一条需求库正文为新版本：先落不可变版本文件，再在事务里更新指针与版本行。
 * 正文摘要必须与文件一致；同一 id 的版本号单调递增。
 */
export function publishLibraryEntry(input: PublishInput): PublishResult {
  if (input.changeReason.trim() === '') {
    return { ok: false, reason: '变更理由不能为空' }
  }
  const entryPath = input.sourcePath ?? ''
  if (entryPath !== '') {
    try {
      normalizeProjectDocPath(entryPath, 'sourcePath')
    } catch (error) {
      return { ok: false, reason: errorMessage(error) }
    }
  }
  let entry: LibraryEntry
  try {
    entry = parseLibraryEntry(input.body, entryPath)
  } catch (error) {
    return { ok: false, reason: `正文不是合法需求库条目：${errorMessage(error)}` }
  }
  const id = entry.id
  const nextVersion = input.repo.libraryStore.latestVersion(id) + 1
  const sha = sha256Of(input.body)
  const path = libraryEntryPath(input.recordsRoot, id, nextVersion, sha)
  if (existsSync(path)) {
    return { ok: false, reason: `版本文件已存在，拒绝覆盖：${path}` }
  }
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${randomUUID()}.tmp`
  try {
    writeFileSync(temp, input.body, { encoding: 'utf8', flag: 'wx' })
    renameSync(temp, path)
  } catch (error) {
    rmSync(temp, { force: true })
    return { ok: false, reason: `写入版本文件失败：${errorMessage(error)}` }
  }

  const row: LibraryVersionRow = {
    id,
    version: nextVersion,
    status: entry.status,
    domain: domainOf(entry.domain),
    bodySha256: sha,
    bytes: Buffer.byteLength(input.body, 'utf8'),
    path: relativeToRoot(input.recordsRoot, path),
    changeReason: input.changeReason,
    changedBy: input.changedBy,
    triggerReq: input.triggerReq ?? '',
    createdAt: input.now,
  }
  try {
    input.repo.libraryStore.insertVersion(row)
  } catch (error) {
    rmSync(path, { force: true })
    return { ok: false, reason: `登记版本失败：${errorMessage(error)}` }
  }
  input.repo.libraryStore.upsertOne(
    {
      entry: { ...entry, entryVersion: nextVersion, bodySha256: sha },
      sha256: sha,
      bytes: row.bytes,
    },
    input.now,
  )
  return { ok: true, id, version: nextVersion, path }
}

export interface LoadedEntry {
  readonly entry: LibraryEntry
  readonly content: string
}

/** 记录里只存相对 recordsRoot 的路径，搬移记录根后仍可解析。 */
function relativeToRoot(recordsRoot: string, absolutePath: string): string {
  const root = recordsRoot.replaceAll('\\', '/')
  const target = absolutePath.replaceAll('\\', '/')
  return target.startsWith(`${root}/`) ? target.slice(root.length + 1) : target
}

/** 把记录里的版本路径还原成可读取的绝对路径。 */
function toAbsolute(recordsRoot: string, storedPath: string): string {
  return isAbsolute(storedPath) ? storedPath : join(recordsRoot, storedPath)
}

/** 从系统目录装载全部条目；不读取项目内 Markdown。 */
export function loadLibraryFromStore(
  recordsRoot: string,
  repo: Repository,
): { readonly entries: readonly LoadedEntry[] } {
  const entries: LoadedEntry[] = []
  for (const row of repo.libraryStore.list()) {
    if (row.missing) continue
    const version = repo.libraryStore.version(row.id, row.entryVersion)
    if (!version) {
      if (!row.bodySha256 && repo.libraryStore.latestVersion(row.id) === 0) continue
      throw new LibraryError(`条目 ${row.id} 缺少版本 ${row.entryVersion} 记录`)
    }
    const bodyPath = toAbsolute(recordsRoot, version.path)
    if (!existsSync(bodyPath)) {
      throw new LibraryError(`条目 ${row.id} 版本 ${version.version} 正文缺失：${version.path}`)
    }
    const content = readFileSync(bodyPath, 'utf8')
    if (sha256Of(content) !== version.bodySha256) {
      throw new RuleViolationError(`条目 ${row.id} 版本 ${version.version} 正文摘要不符`)
    }
    const entry = parseLibraryEntry(content, row.path)
    if (entry.id !== row.id || entry.status !== version.status || row.status !== version.status)
      throw new LibraryError(`条目 ${row.id} 版本身份不匹配`)
    entries.push({
      entry: { ...entry, entryVersion: version.version, bodySha256: version.bodySha256 },
      content,
    })
  }
  return { entries }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
