import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { LibraryError } from '../domain/library.js'
import {
  diffLines,
  summarizeDiff,
  type DiffLine,
  type DiffSummary,
} from '../domain/library-diff.js'
import type { LibraryVersionRow } from '../records/library-store.js'
import type { Repository } from '../records/repository.js'

export interface VersionHistoryRow {
  readonly version: number
  readonly status: string
  readonly changeReason: string
  readonly changedBy: string
  readonly createdAt: string
  readonly bytes: number
}

/** 一个条目的全部版本，按版本号升序。 */
export function historyOf(_recordsRoot: string, repo: Repository, id: string): VersionHistoryRow[] {
  const latest = repo.libraryStore.latestVersion(id)
  if (latest === 0) return []
  const rows: VersionHistoryRow[] = []
  for (let version = 1; version <= latest; version += 1) {
    const row = repo.libraryStore.version(id, version)
    if (row === null) continue
    rows.push({
      version: row.version,
      status: row.status,
      changeReason: row.changeReason,
      changedBy: row.changedBy,
      createdAt: row.createdAt,
      bytes: row.bytes,
    })
  }
  return rows
}

export interface VersionDiff {
  readonly from: number
  readonly to: number
  readonly summary: DiffSummary
  readonly lines: readonly DiffLine[]
}

export interface DiffVersionsInput {
  readonly recordsRoot: string
  readonly repo: Repository
  readonly id: string
  readonly from: number
  readonly to: number
}

/** 两个已登记版本之间的逐行差异；任一版本缺失都拒绝。 */
export function diffLibraryVersions(input: DiffVersionsInput): VersionDiff {
  const { recordsRoot, repo, id, from, to } = input
  const left = requireVersion(repo, id, from)
  const right = requireVersion(repo, id, to)
  const lines = diffLines(readVersionBody(recordsRoot, left), readVersionBody(recordsRoot, right))
  return { from, to, summary: summarizeDiff(lines), lines }
}

function requireVersion(repo: Repository, id: string, version: number): LibraryVersionRow {
  const row = repo.libraryStore.version(id, version)
  if (row === null) throw new LibraryError(`需求库条目 ${id} 没有版本 ${version}`)
  return row
}

function readVersionBody(recordsRoot: string, row: LibraryVersionRow): string {
  const path = isAbsolute(row.path) ? row.path : join(recordsRoot, row.path)
  if (!existsSync(path)) {
    throw new LibraryError(`需求库条目 ${row.id} 版本 ${row.version} 正文缺失`)
  }
  return readFileSync(path, 'utf8')
}
