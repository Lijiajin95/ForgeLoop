import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { parseLibraryEntry, provenanceOfSource, type LibraryEntry } from '../domain/library.js'
import type { LibraryEntryRow, LibraryStore, LibraryVersionRow } from '../records/library-store.js'

export interface LibraryVersionIssue {
  readonly kind: string
  readonly message: string
  readonly version?: number
}

export interface ResolvedLibraryVersion {
  readonly row: LibraryEntryRow
  readonly version: LibraryVersionRow
  readonly entry: LibraryEntry
  readonly content: string
  readonly sha256: string
  readonly bytes: number
  readonly indexedVersion: number
  readonly currentVersion: number
  readonly historicalMaxVersion: number
  readonly confirmedVersion: number
  readonly confirmed: boolean
  readonly confirmationBasis: string
  readonly legacyDigest: boolean
  readonly issues: readonly LibraryVersionIssue[]
}

export type LibraryVersionResolution =
  | { readonly ok: true; readonly value: ResolvedLibraryVersion }
  | {
      readonly ok: false
      readonly indexedVersion: number
      readonly historicalMaxVersion: number
      readonly issues: readonly LibraryVersionIssue[]
    }

function digest(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function versionPath(recordsRoot: string, path: string): string {
  return isAbsolute(path) ? path : join(recordsRoot, path)
}

function issue(kind: string, message: string, version?: number): LibraryVersionIssue {
  return version === undefined ? { kind, message } : { kind, message, version }
}

function failure(
  indexedVersion: number,
  historicalMaxVersion: number,
  issues: readonly LibraryVersionIssue[],
): LibraryVersionResolution {
  return { ok: false, indexedVersion, historicalMaxVersion, issues }
}

function confirmationOf(
  row: LibraryEntryRow,
  version: LibraryVersionRow,
  entry: LibraryEntry,
  currentVersion: number,
): { confirmed: boolean; confirmedVersion: number; basis: string; issues: LibraryVersionIssue[] } {
  const issues: LibraryVersionIssue[] = []
  const explicit = row.confirmedVersion > 0 ? row.confirmedVersion : 0
  if (explicit > 0 && explicit !== currentVersion) {
    issues.push(
      issue(
        'confirmed-version-mismatch',
        `确认版本 v${explicit} 与当前生效版本 v${currentVersion} 不一致`,
      ),
    )
  }
  if (entry.status !== 'confirmed' || version.status !== 'confirmed') {
    return { confirmed: false, confirmedVersion: 0, basis: '', issues }
  }
  const metadata =
    explicit === currentVersion && row.confirmedBy.trim() !== '' && row.confirmedAt.trim() !== ''
  if (metadata) {
    return {
      confirmed: true,
      confirmedVersion: explicit,
      basis: `confirmed_version=${explicit} by=${row.confirmedBy} at=${row.confirmedAt}`,
      issues,
    }
  }
  const provenance = provenanceOfSource(entry.source)
  if (explicit === 0 && provenance === 'user' && row.provenanceKind === 'user') {
    return {
      confirmed: true,
      confirmedVersion: currentVersion,
      basis: `source:${entry.source}`,
      issues,
    }
  }
  issues.push(
    issue(
      'confirmation-basis-missing',
      `条目 ${row.id} 的确认状态缺少可核实的确认版本、确认人或用户来源`,
    ),
  )
  return { confirmed: false, confirmedVersion: 0, basis: '', issues }
}

function parseLatest(input: {
  readonly recordsRoot: string
  readonly row: LibraryEntryRow
  readonly latest: LibraryVersionRow
}):
  | {
      readonly ok: true
      readonly content: string
      readonly parsed: LibraryEntry
      readonly bytes: number
    }
  | { readonly ok: false; readonly issues: readonly LibraryVersionIssue[] } {
  const { recordsRoot, row, latest } = input
  const fullPath = versionPath(recordsRoot, latest.path)
  if (!existsSync(fullPath)) {
    return {
      ok: false,
      issues: [
        issue(
          'version-body-missing',
          `条目 ${row.id} 版本 ${latest.version} 正文缺失：${latest.path}`,
          latest.version,
        ),
      ],
    }
  }
  const content = readFileSync(fullPath, 'utf8')
  if (digest(content) !== latest.bodySha256) {
    return {
      ok: false,
      issues: [
        issue(
          'version-body-digest-mismatch',
          `条目 ${row.id} 版本 ${latest.version} 正文摘要不符`,
          latest.version,
        ),
      ],
    }
  }
  let parsed: LibraryEntry
  try {
    parsed = parseLibraryEntry(content, row.path)
  } catch (error) {
    return {
      ok: false,
      issues: [
        issue(
          'version-body-invalid',
          `条目 ${row.id} 版本 ${latest.version} 正文无法解析：${error instanceof Error ? error.message : String(error)}`,
          latest.version,
        ),
      ],
    }
  }
  const mismatch = bodyMismatch(row, latest, parsed)
  return mismatch
    ? { ok: false, issues: [mismatch] }
    : { ok: true, content, parsed, bytes: Buffer.byteLength(content, 'utf8') }
}

function bodyMismatch(
  row: LibraryEntryRow,
  latest: LibraryVersionRow,
  parsed: LibraryEntry,
): LibraryVersionIssue | null {
  if (parsed.id !== row.id)
    return issue(
      'identity-mismatch',
      `条目 ${row.id} 版本 ${latest.version} 的 id 为 ${parsed.id}`,
      latest.version,
    )
  if (parsed.status !== latest.status)
    return issue(
      'version-status-mismatch',
      `条目 ${row.id} 版本 ${latest.version} 状态为 ${latest.status}，正文状态为 ${parsed.status}`,
      latest.version,
    )
  if (parsed.status !== row.status)
    return issue(
      'status-mismatch',
      `条目 ${row.id} 索引状态为 ${row.status}，正文状态为 ${parsed.status}`,
      latest.version,
    )
  return null
}

function legacySourceMatches(input: {
  readonly recordsRoot: string
  readonly row: LibraryEntryRow
  readonly versions: readonly LibraryVersionRow[]
}): boolean {
  const { recordsRoot, row, versions } = input
  return versions.some((candidate) => {
    if (candidate.version === row.entryVersion && candidate.status !== row.status) return false
    const path = versionPath(recordsRoot, candidate.path)
    if (!existsSync(path)) return false
    try {
      const content = readFileSync(path, 'utf8')
      if (digest(content) !== candidate.bodySha256) return false
      const entry = parseLibraryEntry(content, row.path)
      return entry.id === row.id && entry.status === row.status && entry.source === row.source
    } catch {
      return false
    }
  })
}

function sourceIssues(input: {
  readonly recordsRoot: string
  readonly row: LibraryEntryRow
  readonly latest: LibraryVersionRow
  readonly parsed: LibraryEntry
  readonly versions: readonly LibraryVersionRow[]
}): { readonly fatal: boolean; readonly issue?: LibraryVersionIssue } {
  const { recordsRoot, row, latest, parsed, versions } = input
  if (parsed.source !== row.source) {
    if (
      row.entryVersion !== latest.version &&
      legacySourceMatches({ recordsRoot, row, versions })
    ) {
      return {
        fatal: false,
        issue: issue(
          'index-metadata-stale',
          `条目 ${row.id} 索引来源 ${row.source} 落后于当前生效版本 v${latest.version} 的来源 ${parsed.source}`,
          latest.version,
        ),
      }
    }
    return {
      fatal: true,
      issue: issue(
        'source-mismatch',
        `条目 ${row.id} 索引来源与版本正文来源不一致`,
        latest.version,
      ),
    }
  }
  const provenance = provenanceOfSource(parsed.source)
  if (provenance === 'unknown' || row.provenanceKind !== provenance)
    return {
      fatal: true,
      issue: issue(
        'provenance-mismatch',
        `条目 ${row.id} 来源 ${parsed.source} 与索引来源类型 ${row.provenanceKind} 不一致`,
        latest.version,
      ),
    }
  return { fatal: false }
}

function digestIssues(
  row: LibraryEntryRow,
  versions: readonly LibraryVersionRow[],
  latest: LibraryVersionRow,
): { readonly compatible: boolean; readonly issues: readonly LibraryVersionIssue[] } {
  if (row.bodySha256 === '') {
    const verifiable = versions.some(
      (candidate) =>
        candidate.bodySha256 === row.sha256 &&
        candidate.status === row.status &&
        candidate.bodySha256.length === 64,
    )
    if (!verifiable)
      return {
        compatible: false,
        issues: [
          issue(
            'legacy-digest-unverifiable',
            `条目 ${row.id} 旧索引 sha256 无法核对到任何版本正文`,
          ),
        ],
      }
    const issues: LibraryVersionIssue[] = [
      issue('index-body-digest-missing', `条目 ${row.id} 索引缺少正文摘要，旧摘要可核对到历史版本`),
    ]
    if (row.entryVersion !== latest.version)
      issues.push(
        issue(
          'index-version-stale',
          `条目 ${row.id} 索引版本 v${row.entryVersion} 落后于当前生效版本 v${latest.version}`,
          latest.version,
        ),
      )
    return { compatible: true, issues }
  }
  if (row.bodySha256 !== latest.bodySha256 || row.sha256 !== latest.bodySha256)
    return {
      compatible: false,
      issues: [
        issue(
          'index-digest-conflict',
          `条目 ${row.id} 索引摘要与当前生效版本 v${latest.version} 不一致`,
          latest.version,
        ),
      ],
    }
  if (row.entryVersion !== latest.version)
    return {
      compatible: true,
      issues: [
        issue(
          'index-version-stale',
          `条目 ${row.id} 索引版本 v${row.entryVersion} 落后于当前生效版本 v${latest.version}`,
          latest.version,
        ),
      ],
    }
  return { compatible: true, issues: [] }
}

export function resolveLibraryVersion(input: {
  readonly recordsRoot: string
  readonly library: LibraryStore
  readonly row: LibraryEntryRow
}): LibraryVersionResolution {
  const { recordsRoot, library, row } = input
  const versions = library.versions(row.id)
  const indexedVersion = row.entryVersion
  const historicalMaxVersion = versions.at(-1)?.version ?? 0
  const latest = versions.at(-1)
  if (!latest) {
    return failure(indexedVersion, historicalMaxVersion, [
      issue('version-record-missing', `条目 ${row.id} 缺少版本记录`),
    ])
  }
  const body = parseLatest({ recordsRoot, row, latest })
  if (!body.ok) return failure(indexedVersion, historicalMaxVersion, body.issues)
  const sourceResult = sourceIssues({
    recordsRoot,
    row,
    latest,
    parsed: body.parsed,
    versions,
  })
  if (sourceResult.fatal) {
    return failure(indexedVersion, historicalMaxVersion, [
      ...(sourceResult.issue === undefined ? [] : [sourceResult.issue]),
    ])
  }
  const legacy = digestIssues(row, versions, latest)
  if (!legacy.compatible) return failure(indexedVersion, historicalMaxVersion, legacy.issues)
  const issues = [
    ...legacy.issues,
    ...(sourceResult.issue === undefined ? [] : [sourceResult.issue]),
  ]
  if (latest.bytes !== body.bytes) {
    issues.push(
      issue(
        'version-bytes-mismatch',
        `条目 ${row.id} 版本 ${latest.version} 记录字节数与正文不一致`,
        latest.version,
      ),
    )
  }
  const confirmation = confirmationOf(row, latest, body.parsed, latest.version)
  issues.push(...confirmation.issues)
  return {
    ok: true,
    value: {
      row,
      version: latest,
      entry: { ...body.parsed, entryVersion: latest.version, bodySha256: latest.bodySha256 },
      content: body.content,
      sha256: latest.bodySha256,
      bytes: body.bytes,
      indexedVersion,
      currentVersion: latest.version,
      historicalMaxVersion,
      confirmedVersion: confirmation.confirmedVersion,
      confirmed: confirmation.confirmed,
      confirmationBasis: confirmation.basis,
      legacyDigest: row.bodySha256 === '',
      issues,
    },
  }
}
