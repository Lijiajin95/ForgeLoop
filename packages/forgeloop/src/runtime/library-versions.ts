import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { errorMessage } from '../domain/errors.js'
import { parseLibraryEntry, provenanceOfSource, type LibraryEntry } from '../domain/library.js'
import type { LibraryEntryRow, LibraryStore, LibraryVersionRow } from '../records/library-store.js'

export interface LibraryVersionIssue {
  readonly kind: string
  readonly message: string
  readonly version?: number
}

export interface ConfirmedLibraryVersion {
  readonly version: number
  readonly sha256: string
}

export interface ResolvedLibraryVersion {
  readonly row: LibraryEntryRow
  readonly version: LibraryVersionRow
  readonly entry: LibraryEntry
  readonly content: string
  readonly sha256: string
  readonly bytes: number
  readonly indexedVersion: number
  readonly latestEditedVersion: number
  readonly historicalMaxVersion: number
  readonly latestConfirmedVersion: number
  readonly currentVersion: number
  readonly confirmedVersion: number
  readonly confirmed: boolean
  readonly confirmationBasis: string
  readonly pendingVersion: number
  readonly confirmedVersions: readonly ConfirmedLibraryVersion[]
  readonly legacyDigest: boolean
  readonly issues: readonly LibraryVersionIssue[]
}

export interface LibraryVersionFailure {
  readonly ok: false
  readonly indexedVersion: number
  readonly latestEditedVersion: number
  readonly historicalMaxVersion: number
  readonly latestConfirmedVersion: number
  readonly issues: readonly LibraryVersionIssue[]
}

export type LibraryVersionResolution =
  { readonly ok: true; readonly value: ResolvedLibraryVersion } | LibraryVersionFailure

function digest(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function versionPath(recordsRoot: string, path: string): string {
  return isAbsolute(path) ? path : join(recordsRoot, path)
}

function issue(kind: string, message: string, version?: number): LibraryVersionIssue {
  return version === undefined ? { kind, message } : { kind, message, version }
}

interface VerifiedVersion {
  readonly version: LibraryVersionRow
  readonly entry: LibraryEntry
  readonly content: string
  readonly bytes: number
}

type VersionCheck =
  | {
      readonly ok: true
      readonly value: VerifiedVersion
      readonly issues: readonly LibraryVersionIssue[]
    }
  | { readonly ok: false; readonly issues: readonly LibraryVersionIssue[] }

function verifyVersion(input: {
  readonly recordsRoot: string
  readonly row: LibraryEntryRow
  readonly version: LibraryVersionRow
}): VersionCheck {
  const { recordsRoot, row, version } = input
  const fullPath = versionPath(recordsRoot, version.path)
  if (!existsSync(fullPath)) {
    return {
      ok: false,
      issues: [
        issue(
          'version-body-missing',
          `条目 ${row.id} 版本 ${version.version} 正文缺失：${version.path}`,
          version.version,
        ),
      ],
    }
  }
  const content = readFileSync(fullPath, 'utf8')
  if (digest(content) !== version.bodySha256) {
    return {
      ok: false,
      issues: [
        issue(
          'version-body-digest-mismatch',
          `条目 ${row.id} 版本 ${version.version} 正文摘要不符`,
          version.version,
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
          `条目 ${row.id} 版本 ${version.version} 正文无法解析：${errorMessage(error)}`,
          version.version,
        ),
      ],
    }
  }
  if (parsed.id !== row.id) {
    return {
      ok: false,
      issues: [
        issue(
          'identity-mismatch',
          `条目 ${row.id} 版本 ${version.version} 的 id 为 ${parsed.id}`,
          version.version,
        ),
      ],
    }
  }
  if (parsed.status !== version.status) {
    return {
      ok: false,
      issues: [
        issue(
          'version-status-mismatch',
          `条目 ${row.id} 版本 ${version.version} 状态为 ${version.status}，正文状态为 ${parsed.status}`,
          version.version,
        ),
      ],
    }
  }
  const bytes = Buffer.byteLength(content, 'utf8')
  const issues: LibraryVersionIssue[] = []
  if (version.bytes !== bytes) {
    issues.push(
      issue(
        'version-bytes-mismatch',
        `条目 ${row.id} 版本 ${version.version} 记录字节数与正文不一致`,
        version.version,
      ),
    )
  }
  return { ok: true, value: { version, entry: parsed, content, bytes }, issues }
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

interface IndexCheckInput {
  readonly recordsRoot: string
  readonly row: LibraryEntryRow
  readonly versions: readonly LibraryVersionRow[]
  readonly indexed: LibraryVersionRow | undefined
  readonly indexedEntry: LibraryEntry | undefined
  readonly latestEdited: LibraryVersionRow
  readonly latestEntry: LibraryEntry | undefined
  readonly effective: LibraryVersionRow
  readonly effectiveEntry: LibraryEntry | undefined
}

function digestCheck(input: IndexCheckInput): {
  readonly fatal: boolean
  readonly legacyDigest: boolean
  readonly issues: readonly LibraryVersionIssue[]
} {
  const { row, versions, indexed, latestEdited } = input
  if (row.bodySha256 === '') {
    const verifiable = versions.some(
      (candidate) =>
        candidate.bodySha256 === row.sha256 &&
        candidate.status === row.status &&
        candidate.bodySha256.length === 64,
    )
    if (!verifiable) {
      return {
        fatal: true,
        legacyDigest: true,
        issues: [
          issue(
            'legacy-digest-unverifiable',
            `条目 ${row.id} 旧索引 sha256 无法核对到任何版本正文`,
          ),
        ],
      }
    }
    return {
      fatal: false,
      legacyDigest: true,
      issues: [
        issue(
          'index-body-digest-missing',
          `条目 ${row.id} 索引缺少正文摘要，旧摘要可核对到历史版本`,
        ),
      ],
    }
  }
  const reference = indexed ?? latestEdited
  if (row.bodySha256 !== reference.bodySha256 || row.sha256 !== reference.bodySha256) {
    return {
      fatal: true,
      legacyDigest: false,
      issues: [
        issue(
          'index-digest-conflict',
          `条目 ${row.id} 索引摘要与索引版本 v${reference.version} 不一致`,
          reference.version,
        ),
      ],
    }
  }
  return { fatal: false, legacyDigest: false, issues: [] }
}

function sourceCheck(input: IndexCheckInput): {
  readonly fatal: boolean
  readonly issues: readonly LibraryVersionIssue[]
} {
  const { recordsRoot, row, versions, indexed, indexedEntry, latestEdited, latestEntry } = input
  const { effective, effectiveEntry } = input
  const reference = indexed ?? latestEdited
  const referenceEntry = indexedEntry ?? latestEntry
  if (referenceEntry === undefined) return { fatal: false, issues: [] }
  const issues: LibraryVersionIssue[] = []
  if (row.source !== referenceEntry.source) {
    if (
      row.entryVersion !== latestEdited.version &&
      legacySourceMatches({ recordsRoot, row, versions })
    ) {
      issues.push(
        issue(
          'index-metadata-stale',
          `条目 ${row.id} 索引来源 ${row.source} 落后于当前生效版本 v${effective.version} 的来源 ${referenceEntry.source}`,
          effective.version,
        ),
      )
    } else {
      return {
        fatal: true,
        issues: [
          issue(
            'source-mismatch',
            `条目 ${row.id} 索引来源与版本正文来源不一致`,
            reference.version,
          ),
        ],
      }
    }
  }
  const provenance = provenanceOfSource(referenceEntry.source)
  if (provenance === 'unknown' || row.provenanceKind !== provenance) {
    return {
      fatal: true,
      issues: [
        issue(
          'provenance-mismatch',
          `条目 ${row.id} 来源 ${referenceEntry.source} 与索引来源类型 ${row.provenanceKind} 不一致`,
          reference.version,
        ),
      ],
    }
  }
  if (row.status !== reference.status) {
    issues.push(
      issue(
        'index-status-stale',
        `条目 ${row.id} 索引状态 ${row.status} 与索引版本 v${reference.version} 状态 ${reference.status} 不一致`,
        reference.version,
      ),
    )
  }
  if (
    effectiveEntry !== undefined &&
    row.source === referenceEntry.source &&
    row.source !== effectiveEntry.source
  ) {
    issues.push(
      issue(
        'index-metadata-stale',
        `条目 ${row.id} 索引来源 ${row.source} 对应版本 v${reference.version}，当前生效版本 v${effective.version} 的来源为 ${effectiveEntry.source}`,
        effective.version,
      ),
    )
  }
  return { fatal: false, issues }
}

function checkIndex(input: IndexCheckInput): {
  readonly fatal: boolean
  readonly legacyDigest: boolean
  readonly issues: readonly LibraryVersionIssue[]
} {
  const digestResult = digestCheck(input)
  if (digestResult.fatal) return digestResult
  const sourceResult = sourceCheck(input)
  return {
    fatal: sourceResult.fatal,
    legacyDigest: digestResult.legacyDigest,
    issues: [...digestResult.issues, ...sourceResult.issues],
  }
}

function confirmationBasisOf(
  row: LibraryEntryRow,
  version: LibraryVersionRow,
  entry: LibraryEntry,
): string | null {
  if (version.status !== 'confirmed' || entry.status !== 'confirmed') return null
  if (
    row.confirmedVersion === version.version &&
    row.confirmedBy.trim() !== '' &&
    row.confirmedAt.trim() !== ''
  )
    return `confirmed_version=${version.version} by=${row.confirmedBy} at=${row.confirmedAt}`
  if (provenanceOfSource(entry.source) === 'user') return `source:${entry.source}`
  return null
}

function confirmedVersionsOf(input: {
  readonly row: LibraryEntryRow
  readonly versions: readonly LibraryVersionRow[]
  readonly verify: (version: LibraryVersionRow) => VersionCheck
}): {
  readonly confirmedVersions: readonly ConfirmedLibraryVersion[]
  readonly latestConfirmedVersion: number
  readonly latestConfirmedBasis: string
  readonly latestConfirmedRecorded: LibraryVersionRow | undefined
} {
  const { row, versions, verify } = input
  const confirmedVersions: ConfirmedLibraryVersion[] = []
  let latestConfirmedVersion = 0
  let latestConfirmedBasis = ''
  let latestConfirmedRecorded: LibraryVersionRow | undefined
  for (const version of [...versions].reverse()) {
    if (version.status !== 'confirmed') continue
    latestConfirmedRecorded ??= version
    const check = verify(version)
    if (!check.ok) continue
    const basis = confirmationBasisOf(row, version, check.value.entry)
    if (basis === null) continue
    confirmedVersions.push({ version: version.version, sha256: version.bodySha256 })
    if (latestConfirmedVersion === 0) {
      latestConfirmedVersion = version.version
      latestConfirmedBasis = basis
    }
  }
  confirmedVersions.reverse()
  return {
    confirmedVersions,
    latestConfirmedVersion,
    latestConfirmedBasis,
    latestConfirmedRecorded,
  }
}

function effectiveVersionOf(input: {
  readonly row: LibraryEntryRow
  readonly latestEdited: LibraryVersionRow
  readonly latestConfirmedRecorded: LibraryVersionRow | undefined
  readonly latestConfirmedVersion: number
  readonly byVersion: ReadonlyMap<number, LibraryVersionRow>
  readonly verify: (version: LibraryVersionRow) => VersionCheck
}): LibraryVersionRow {
  const { row, latestEdited, latestConfirmedRecorded, latestConfirmedVersion, byVersion } = input
  if (latestEdited.status === 'superseded') return latestEdited
  if (latestConfirmedRecorded === undefined) return latestEdited
  const recordedCheck = input.verify(latestConfirmedRecorded)
  if (!recordedCheck.ok) return latestConfirmedRecorded
  if (confirmationBasisOf(row, latestConfirmedRecorded, recordedCheck.value.entry) !== null)
    return latestConfirmedRecorded
  return byVersion.get(latestConfirmedVersion) ?? latestEdited
}

function pendingIssues(input: {
  readonly row: LibraryEntryRow
  readonly versions: readonly LibraryVersionRow[]
  readonly effective: LibraryVersionRow
  readonly latestConfirmedVersion: number
  readonly verify: (version: LibraryVersionRow) => VersionCheck
}): LibraryVersionIssue[] {
  const { row, versions, effective, latestConfirmedVersion, verify } = input
  const issues: LibraryVersionIssue[] = []
  for (const version of versions) {
    if (version.version <= effective.version) continue
    if (version.status === 'draft') {
      issues.push(
        issue(
          'pending-draft-version',
          `条目 ${row.id} 版本 v${version.version} 为待确认草稿，当前生效版本仍为 v${effective.version}`,
          version.version,
        ),
      )
      const check = verify(version)
      if (!check.ok) issues.push(...check.issues)
      continue
    }
    if (version.status !== 'confirmed' || latestConfirmedVersion >= version.version) continue
    const check = verify(version)
    if (!check.ok) {
      issues.push(...check.issues)
      continue
    }
    issues.push(
      issue(
        'confirmation-basis-missing',
        `条目 ${row.id} 版本 v${version.version} 已标记确认但缺少可核实的确认依据，未作为当前生效版本`,
        version.version,
      ),
    )
  }
  return issues
}

function confirmationIssues(input: {
  readonly row: LibraryEntryRow
  readonly effective: LibraryVersionRow
  readonly effectiveStatus: string
  readonly isConfirmed: boolean
}): LibraryVersionIssue[] {
  const { row, effective, effectiveStatus, isConfirmed } = input
  const issues: LibraryVersionIssue[] = []
  if (effectiveStatus === 'confirmed' && !isConfirmed) {
    issues.push(
      issue(
        'confirmation-basis-missing',
        `条目 ${row.id} 版本 v${effective.version} 的确认状态缺少可核实的确认版本、确认人或用户来源`,
        effective.version,
      ),
    )
  }
  if (row.confirmedVersion > 0 && row.confirmedVersion !== effective.version) {
    issues.push(
      issue(
        'confirmed-version-mismatch',
        `确认版本 v${row.confirmedVersion} 与当前生效版本 v${effective.version} 不一致`,
        row.confirmedVersion,
      ),
    )
  }
  return issues
}

function verifiedEntry(check: VersionCheck | undefined): LibraryEntry | undefined {
  return check !== undefined && check.ok ? check.value.entry : undefined
}

function dedupeIssues(issues: readonly LibraryVersionIssue[]): LibraryVersionIssue[] {
  const seen = new Set<string>()
  const result: LibraryVersionIssue[] = []
  for (const item of issues) {
    const key = item.kind + ':' + String(item.version ?? '') + ':' + item.message
    if (seen.has(key)) continue
    seen.add(key)
    result.push(item)
  }
  return result
}

export function resolveLibraryVersion(input: {
  readonly recordsRoot: string
  readonly library: LibraryStore
  readonly row: LibraryEntryRow
}): LibraryVersionResolution {
  const { recordsRoot, library, row } = input
  const versions = library.versions(row.id)
  const indexedVersion = row.entryVersion
  const latestEditedVersion = versions.at(-1)?.version ?? 0
  const historicalMaxVersion = Math.max(latestEditedVersion, indexedVersion)
  const fail = (
    issues: readonly LibraryVersionIssue[],
    latestConfirmedVersion = 0,
  ): LibraryVersionFailure => ({
    ok: false,
    indexedVersion,
    latestEditedVersion,
    historicalMaxVersion,
    latestConfirmedVersion,
    issues: dedupeIssues(issues),
  })
  const latestEdited = versions[versions.length - 1]
  if (latestEdited === undefined) {
    return fail([issue('version-record-missing', `条目 ${row.id} 缺少版本记录`)])
  }

  const checks = new Map<number, VersionCheck>()
  const verify = (version: LibraryVersionRow): VersionCheck => {
    const cached = checks.get(version.version)
    if (cached) return cached
    const result = verifyVersion({ recordsRoot, row, version })
    checks.set(version.version, result)
    return result
  }
  const byVersion = new Map<number, LibraryVersionRow>(
    versions.map((version): [number, LibraryVersionRow] => [version.version, version]),
  )
  const indexed = byVersion.get(indexedVersion)
  const indexedCheck = indexed === undefined ? undefined : verify(indexed)
  const latestCheck = verify(latestEdited)
  const confirmed = confirmedVersionsOf({ row, versions, verify })
  const effective = effectiveVersionOf({
    row,
    latestEdited,
    latestConfirmedRecorded: confirmed.latestConfirmedRecorded,
    latestConfirmedVersion: confirmed.latestConfirmedVersion,
    byVersion,
    verify,
  })
  const effectiveCheck = verify(effective)
  const indexResult = checkIndex({
    recordsRoot,
    row,
    versions,
    indexed,
    indexedEntry: verifiedEntry(indexedCheck),
    latestEdited,
    latestEntry: verifiedEntry(latestCheck),
    effective,
    effectiveEntry: verifiedEntry(effectiveCheck),
  })
  if (indexResult.fatal) return fail(indexResult.issues, confirmed.latestConfirmedVersion)
  if (!effectiveCheck.ok) {
    return fail([...indexResult.issues, ...effectiveCheck.issues], confirmed.latestConfirmedVersion)
  }
  const effectiveEntry = effectiveCheck.value.entry
  const isConfirmed = confirmed.latestConfirmedVersion === effective.version
  const issues: LibraryVersionIssue[] = [
    ...indexResult.issues,
    ...effectiveCheck.issues,
    ...(indexedVersion !== effective.version
      ? [
          issue(
            'index-version-stale',
            `条目 ${row.id} 索引版本 v${indexedVersion} 不是当前生效版本 v${effective.version}`,
            effective.version,
          ),
        ]
      : []),
    ...confirmationIssues({
      row,
      effective,
      effectiveStatus: effectiveEntry.status,
      isConfirmed,
    }),
    ...pendingIssues({
      row,
      versions,
      effective,
      latestConfirmedVersion: confirmed.latestConfirmedVersion,
      verify,
    }),
  ]
  return {
    ok: true,
    value: {
      row,
      version: effective,
      entry: {
        ...effectiveEntry,
        entryVersion: effective.version,
        bodySha256: effective.bodySha256,
      },
      content: effectiveCheck.value.content,
      sha256: effective.bodySha256,
      bytes: effectiveCheck.value.bytes,
      indexedVersion,
      latestEditedVersion,
      historicalMaxVersion,
      latestConfirmedVersion: confirmed.latestConfirmedVersion,
      currentVersion: effective.version,
      confirmedVersion: confirmed.latestConfirmedVersion,
      confirmed: isConfirmed,
      confirmationBasis: isConfirmed ? confirmed.latestConfirmedBasis : '',
      pendingVersion: latestEditedVersion > effective.version ? latestEditedVersion : 0,
      confirmedVersions: confirmed.confirmedVersions,
      legacyDigest: indexResult.legacyDigest,
      issues: dedupeIssues(issues),
    },
  }
}

interface AsOfVersion {
  readonly version: number
  readonly digest: string
  readonly body: string
  readonly confirmed: boolean
}

function confirmedByCutoff(row: LibraryEntryRow, version: number, cutoff: number) {
  if (row.confirmedAt === '') return true
  if (row.confirmedVersion > 0 && row.confirmedVersion !== version) return true
  return Date.parse(row.confirmedAt) <= cutoff
}

function wasConfirmed(library: LibraryStore, version: LibraryVersionRow, cutoff: number) {
  const db = library.db.handle
  if (
    !db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='architecture_confirmation_history'",
      )
      .get()
  )
    return false
  const at = new Date(cutoff).toISOString()
  return (
    db
      .prepare(
        `SELECT 1 FROM architecture_confirmation_history
   WHERE entry_id=? AND version=? AND body_sha256=? AND trim(confirmed_by)<>''
   AND julianday(confirmed_at)<=julianday(?) AND julianday(replaced_at)>julianday(?)`,
      )
      .get(version.id, version.version, version.bodySha256, at, at) !== undefined
  )
}

function confirmedAtTime(
  row: LibraryEntryRow,
  version: LibraryVersionRow,
  entry: LibraryEntry,
  input: { library: LibraryStore; cutoff: number },
) {
  if (
    confirmationBasisOf(row, version, entry) !== null &&
    confirmedByCutoff(row, version.version, input.cutoff)
  )
    return true
  return (
    version.status === 'confirmed' &&
    entry.status === 'confirmed' &&
    wasConfirmed(input.library, version, input.cutoff)
  )
}

export function libraryVersionAt(input: {
  readonly library: LibraryStore
  readonly recordsRoot: string
  readonly row: LibraryEntryRow
  readonly cutoff: number
}): AsOfVersion | string {
  const { row, cutoff, library } = input
  const versions = library.versions(row.id)
  const visible = versions.filter((version) => Date.parse(version.createdAt) <= cutoff)
  const last = visible.at(-1)
  if (!last) return 'version-outside-window'
  if (last.status === 'superseded') return 'superseded'
  if (versions.length === visible.length) {
    const current = resolveLibraryVersion(input)
    if (!current.ok) return current.issues.map((issue) => issue.kind).join(', ')
  }
  const initial = asOfVersion(input, last)
  if (typeof initial === 'string') return initial
  if (initial.confirmed) return initial
  let draft = initial
  for (const version of visible.slice(0, -1).reverse()) {
    if (version.status === 'superseded') break
    if (version.status === 'draft') continue
    const older = asOfVersion(input, version)
    if (typeof older === 'string') return older
    if (older.confirmed) return older
  }
  return draft
}

function asOfVersion(
  input: {
    readonly library: LibraryStore
    readonly recordsRoot: string
    readonly row: LibraryEntryRow
    readonly cutoff: number
  },
  version: LibraryVersionRow,
): AsOfVersion | string {
  const checked = verifyVersion({ recordsRoot: input.recordsRoot, row: input.row, version })
  if (!checked.ok) return checked.issues.map((issue) => issue.kind).join(', ')
  const { entry } = checked.value
  return {
    version: version.version,
    digest: version.bodySha256,
    body: entry.body,
    confirmed: confirmedAtTime(input.row, version, entry, input),
  }
}
