import type { Database } from './db.js'
import { num, text, type Row } from './rows.js'
import { RuleViolationError } from '../domain/errors.js'
import { asRecord } from '../domain/json.js'
import {
  domainOf,
  isEntryProvenance,
  type LibraryDomain,
  type LibraryEntry,
  type LibraryStatus,
} from '../domain/library.js'

export interface LibrarySyncEntry {
  readonly entry: LibraryEntry
  readonly sha256: string
  readonly bytes: number
}

export interface LibraryEntryRow {
  readonly id: string
  readonly path: string
  readonly ref: string
  readonly title: string
  readonly status: LibraryStatus
  readonly domain: LibraryDomain
  readonly topics: readonly string[]
  readonly summary: string
  readonly always: boolean
  readonly source: string
  readonly provenanceKind: string
  readonly provenanceDetail: string
  readonly entryVersion: number
  readonly bodySha256: string
  readonly sha256: string
  readonly bytes: number
  readonly declaredAt: string
  readonly syncedAt: string
  readonly missing: boolean
  readonly confirmedVersion: number
  readonly confirmedBy: string
  readonly confirmedAt: string
  readonly reviewedBy: string
  readonly reviewedAt: string
}

export interface LibraryVersionRow {
  readonly id: string
  readonly version: number
  readonly status: LibraryStatus
  readonly domain: LibraryDomain
  readonly bodySha256: string
  readonly bytes: number
  readonly path: string
  readonly changeReason: string
  readonly changedBy: string
  readonly triggerReq: string
  readonly createdAt: string
}

const STATUSES: readonly LibraryStatus[] = ['confirmed', 'draft', 'superseded']

export class LibraryStore {
  constructor(readonly db: Database) {}

  sync(entries: readonly LibrarySyncEntry[], now: string): void {
    this.db.transaction(() => {
      this.db.prepare('UPDATE library_entries SET missing = 1 WHERE missing = 0').run()
      for (const item of entries) {
        if (this.latestVersion(item.entry.id) > 0) {
          this.db
            .prepare('UPDATE library_entries SET missing = 0, synced_at = ? WHERE id = ?')
            .run(now, item.entry.id)
          continue
        }
        this.upsert(item, now)
      }
    })
  }

  /**
   * 单条写入/更新，不影响其它条目的缺失标记。
   * 与 `sync` 的全量语义区分：同步用于“目录扫描结果即全集”，
   * 逐条发布只代表本条有新版本。
   */
  upsertOne(item: LibrarySyncEntry, now: string): void {
    this.db.transaction(() => {
      this.upsert(item, now)
    })
  }

  syncProjectFiles(entries: readonly LibrarySyncEntry[], now: string): void {
    this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE library_entries SET missing = 1
           WHERE missing = 0 AND body_sha256 = '' AND NOT EXISTS (
             SELECT 1 FROM library_entry_versions WHERE id = library_entries.id
           )`,
        )
        .run()
      for (const item of entries) {
        if ((item.entry.bodySha256 ?? '') !== '' || this.latestVersion(item.entry.id) > 0) continue
        this.upsert(item, now)
      }
    })
  }

  reconcileVersioned(
    entries: readonly {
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
    }[],
    now: string,
  ): void {
    this.db.transaction(() => {
      const update = this.db.prepare(
        `UPDATE library_entries
         SET entry_version = ?, body_sha256 = ?, sha256 = ?, bytes = ?, source = ?,
             provenance_kind = ?, synced_at = ?,
             status = COALESCE(?, status),
             title = COALESCE(?, title),
             domain = COALESCE(?, domain),
             topics_json = COALESCE(?, topics_json),
             summary = COALESCE(?, summary),
             always = COALESCE(?, always),
             path = COALESCE(?, path),
             ref = COALESCE(?, ref),
             provenance_detail = COALESCE(?, provenance_detail),
             declared_at = COALESCE(?, declared_at)
         WHERE id = ?`,
      )
      for (const item of entries) {
        update.run(
          item.version,
          item.bodySha256,
          item.bodySha256,
          item.bytes,
          item.source,
          item.provenanceKind,
          now,
          item.status ?? null,
          item.title ?? null,
          item.domain ?? null,
          item.topics === undefined ? null : JSON.stringify(item.topics),
          item.summary ?? null,
          item.always === undefined ? null : item.always ? 1 : 0,
          item.path ?? null,
          item.ref ?? null,
          item.provenanceDetail ?? null,
          item.declaredAt ?? null,
          item.id,
        )
      }
    })
  }

  list(): LibraryEntryRow[] {
    return this.db
      .prepare('SELECT * FROM library_entries ORDER BY id')
      .all()
      .map((row: Row) => entryRow(row))
  }

  byId(id: string): LibraryEntryRow | null {
    const row = asRecord(this.db.prepare('SELECT * FROM library_entries WHERE id = ?').get(id))
    return row ? entryRow(row) : null
  }

  private upsert(item: LibrarySyncEntry, now: string): void {
    const { entry } = item
    if (!isEntryProvenance(entry.provenanceKind ?? '')) {
      throw new RuleViolationError(
        `需求库条目 ${entry.id} 来源无法核实（${entry.source}）：须由人或代码依据确认后才能入库`,
      )
    }
    const domain = domainOf(entry.domain)
    const entryVersion = entry.entryVersion ?? 1
    const bodySha256 = entry.bodySha256 ?? ''
    const provenanceKind = entry.provenanceKind ?? ''
    const provenanceDetail = entry.provenanceDetail ?? '{}'
    this.db
      .prepare(
        `INSERT INTO library_entries
          (id, path, ref, title, status, domain, topics_json, summary, always, source,
           provenance_kind, provenance_detail, entry_version, body_sha256,
           sha256, bytes, declared_at, synced_at, missing)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
         ON CONFLICT(id) DO UPDATE SET
           path = excluded.path,
           ref = excluded.ref,
           title = excluded.title,
           status = excluded.status,
           domain = excluded.domain,
           topics_json = excluded.topics_json,
           summary = excluded.summary,
           always = excluded.always,
           source = excluded.source,
           provenance_kind = excluded.provenance_kind,
           provenance_detail = excluded.provenance_detail,
           entry_version = excluded.entry_version,
           body_sha256 = excluded.body_sha256,
           sha256 = excluded.sha256,
           bytes = excluded.bytes,
           declared_at = excluded.declared_at,
           synced_at = excluded.synced_at,
           missing = 0`,
      )
      .run(
        entry.id,
        entry.path,
        entry.ref,
        entry.title,
        entry.status,
        domain,
        JSON.stringify(entry.topics),
        entry.summary,
        entry.always ? 1 : 0,
        entry.source,
        provenanceKind,
        provenanceDetail,
        entryVersion,
        bodySha256,
        item.sha256,
        item.bytes,
        entry.updatedAt,
        now,
      )
  }

  version(id: string, version: number): LibraryVersionRow | null {
    const row = asRecord(
      this.db
        .prepare('SELECT * FROM library_entry_versions WHERE id = ? AND version = ?')
        .get(id, version),
    )
    return row ? versionRow(row) : null
  }

  latestVersion(id: string): number {
    const row = asRecord(
      this.db
        .prepare('SELECT MAX(version) AS version FROM library_entry_versions WHERE id = ?')
        .get(id),
    )
    return row ? num(row, 'version') : 0
  }

  versions(id: string): LibraryVersionRow[] {
    return this.db
      .prepare('SELECT * FROM library_entry_versions WHERE id = ? ORDER BY version')
      .all(id)
      .map((row: Row) => versionRow(row))
  }

  publishVersion(
    row: LibraryVersionRow,
    entry: LibraryEntry,
    expected?: { readonly version: number; readonly sha256: string } | null,
    afterWrite?: () => void,
  ): void {
    this.db.transaction(() => {
      const current = this.byId(row.id)
      if (expected === null && current) throw new RuleViolationError('条目已存在，拒绝重复创建')
      if (
        expected &&
        (!current ||
          current.entryVersion !== expected.version ||
          current.sha256 !== expected.sha256)
      ) {
        throw new RuleViolationError('条目版本或摘要已变化，需重新核对后再写入')
      }
      if (this.latestVersion(row.id) + 1 !== row.version)
        throw new RuleViolationError('版本号已变化')
      if (expected !== undefined && current?.status === 'confirmed' && entry.status === 'draft')
        throw new RuleViolationError('不能将已确认条目降级为草稿')
      this.insertVersion(row)
      this.upsert(
        {
          entry: { ...entry, entryVersion: row.version, bodySha256: row.bodySha256 },
          sha256: row.bodySha256,
          bytes: row.bytes,
        },
        row.createdAt,
      )
      afterWrite?.()
    })
  }

  insertVersion(row: LibraryVersionRow): void {
    if (row.changeReason.trim() === '') {
      throw new RuleViolationError(`需求库条目 ${row.id} 版本 ${row.version} 必须给出变更理由`)
    }
    if (!Number.isInteger(row.version) || row.version <= 0) {
      throw new RuleViolationError(`需求库条目 ${row.id} 版本号必须是正整数`)
    }
    this.db
      .prepare(
        `INSERT INTO library_entry_versions
          (id, version, status, domain, body_sha256, bytes, path,
           change_reason, changed_by, trigger_req, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.version,
        row.status,
        row.domain,
        row.bodySha256,
        row.bytes,
        row.path,
        row.changeReason,
        row.changedBy,
        row.triggerReq,
        row.createdAt,
      )
  }
}

function entryRow(row: Row): LibraryEntryRow {
  return {
    id: text(row, 'id'),
    path: text(row, 'path'),
    ref: text(row, 'ref'),
    title: text(row, 'title'),
    status: statusOf(text(row, 'status')),
    domain: domainOf(text(row, 'domain')),
    topics: topicsOf(text(row, 'topics_json')),
    summary: text(row, 'summary'),
    always: num(row, 'always') === 1,
    source: text(row, 'source'),
    provenanceKind: text(row, 'provenance_kind'),
    provenanceDetail: text(row, 'provenance_detail'),
    entryVersion: num(row, 'entry_version'),
    bodySha256: text(row, 'body_sha256'),
    sha256: text(row, 'sha256'),
    bytes: num(row, 'bytes'),
    declaredAt: text(row, 'declared_at'),
    syncedAt: text(row, 'synced_at'),
    missing: num(row, 'missing') === 1,
    confirmedVersion: num(row, 'confirmed_version'),
    confirmedBy: text(row, 'confirmed_by'),
    confirmedAt: text(row, 'confirmed_at'),
    reviewedBy: text(row, 'reviewed_by'),
    reviewedAt: text(row, 'reviewed_at'),
  }
}

function versionRow(row: Row): LibraryVersionRow {
  return {
    id: text(row, 'id'),
    version: num(row, 'version'),
    status: statusOf(text(row, 'status')),
    domain: domainOf(text(row, 'domain')),
    bodySha256: text(row, 'body_sha256'),
    bytes: num(row, 'bytes'),
    path: text(row, 'path'),
    changeReason: text(row, 'change_reason'),
    changedBy: text(row, 'changed_by'),
    triggerReq: text(row, 'trigger_req'),
    createdAt: text(row, 'created_at'),
  }
}

function statusOf(value: string): LibraryStatus {
  const found = STATUSES.find((status) => status === value)
  if (!found) throw new RuleViolationError(`记录损坏：library status 取值非法（${value}）`)
  return found
}

function topicsOf(value: string): string[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    throw new RuleViolationError('记录损坏：library topics_json 不是合法 JSON')
  }
  if (!Array.isArray(parsed)) {
    throw new RuleViolationError('记录损坏：library topics_json 不是字符串数组')
  }
  const topics: string[] = []
  for (const item of parsed) {
    if (typeof item !== 'string') {
      throw new RuleViolationError('记录损坏：library topics_json 不是字符串数组')
    }
    topics.push(item)
  }
  return topics
}
