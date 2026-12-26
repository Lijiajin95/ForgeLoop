import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, linkSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  LibraryError,
  domainOf,
  normalizeProjectDocPath,
  parseLibraryEntry,
  type LibraryEntry,
} from '../domain/library.js'
import { resolveLibraryVersion } from './library-versions.js'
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
  readonly expected?: { readonly version: number; readonly sha256: string } | null
  readonly afterWrite?: () => void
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
  const temp = `${path}.${randomUUID()}.tmp`
  try {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(temp, input.body, { encoding: 'utf8', flag: 'wx' })
    linkSync(temp, path)
  } catch (error) {
    return { ok: false, reason: `写入版本文件失败：${errorMessage(error)}` }
  } finally {
    rmSync(temp, { force: true })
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
    input.repo.libraryStore.publishVersion(row, entry, input.expected, input.afterWrite)
  } catch (error) {
    rmSync(path, { force: true })
    return { ok: false, reason: `登记版本失败：${errorMessage(error)}` }
  }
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

/** 从系统目录装载全部条目；不读取项目内 Markdown。 */
export function loadLibraryFromStore(
  recordsRoot: string,
  repo: Repository,
): { readonly entries: readonly LoadedEntry[] } {
  const entries: LoadedEntry[] = []
  for (const row of repo.libraryStore.list()) {
    if (row.missing) continue
    if (repo.libraryStore.latestVersion(row.id) === 0) {
      if (row.bodySha256 === '') continue
      throw new LibraryError(`条目 ${row.id} 缺少版本记录`)
    }
    const resolution = resolveLibraryVersion({
      recordsRoot,
      library: repo.libraryStore,
      row,
    })
    if (!resolution.ok) {
      throw new LibraryError(resolution.issues[0]?.message ?? `条目 ${row.id} 版本正文不可用`)
    }
    entries.push({
      entry: resolution.value.entry,
      content: resolution.value.content,
    })
  }
  return { entries }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
