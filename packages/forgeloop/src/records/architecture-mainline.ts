import { randomUUID, createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { asRecord } from '../domain/json.js'
import { architectureCommitOf, architectureCommitSha } from './architecture-metrics.js'
import { decodeWindow } from './architecture-p1.js'

export interface ArchitectureSyncStatus {
  readonly state: 'queued' | 'scan' | 'history' | 'publish' | 'ready' | 'failed'
  readonly head: string
  readonly total: number
  readonly complete: number
  readonly updatedAt: string
  readonly startedAt?: string
  readonly elapsedMs?: number
  readonly lastSuccessAt?: string
  readonly nextAt?: string
  readonly error?: string
  readonly cacheHits?: number
  readonly cacheTotal?: number
  readonly attempts?: number
  readonly windowAuditBaseAt?: string
  readonly auditWindows?: true | undefined
}

function validStatus(value: unknown): value is ArchitectureSyncStatus {
  const r = asRecord(value)
  return (
    !!r &&
    architectureCommitSha(r['head']) &&
    typeof r['updatedAt'] === 'string' &&
    typeof r['total'] === 'number' &&
    typeof r['complete'] === 'number' &&
    ['queued', 'scan', 'history', 'publish', 'ready', 'failed'].includes(String(r['state']))
  )
}

export function architectureSyncStatus(db: DatabaseSync, project: string) {
  if (
    !db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE name='architecture_mainline_sync' AND type='table'",
      )
      .get()
  )
    return undefined
  const raw = db
    .prepare('SELECT status_json FROM architecture_mainline_sync WHERE project=?')
    .get(project)?.['status_json']
  if (typeof raw !== 'string') return undefined
  const status: unknown = JSON.parse(raw)
  return validStatus(status) ? status : undefined
}

export function queueArchitectureSync(
  db: DatabaseSync,
  project: string,
  status: ArchitectureSyncStatus,
) {
  return (
    db
      .prepare(
        `INSERT INTO architecture_mainline_sync(project,status_json) VALUES(?,?)
 ON CONFLICT(project) DO UPDATE SET status_json=excluded.status_json WHERE expires_ms<=?`,
      )
      .run(project, JSON.stringify(status), Date.now()).changes === 1
  )
}

export function claimArchitectureWrite(db: DatabaseSync, project: string) {
  const owner = randomUUID()
  const now = Date.now()
  const ttl = 120_000
  const row = db
    .prepare(
      `INSERT INTO architecture_mainline_sync(project,owner,expires_ms) VALUES(?,?,?)
 ON CONFLICT(project) DO UPDATE SET owner=excluded.owner,expires_ms=excluded.expires_ms WHERE expires_ms<=?`,
    )
    .run(project, owner, now + ttl, now)
  if (row.changes !== 1) return undefined
  const update = db.prepare(
    'UPDATE architecture_mainline_sync SET expires_ms=?,status_json=coalesce(?,status_json) WHERE project=? AND owner=? AND expires_ms>?',
  )
  let running: ArchitectureSyncStatus | undefined
  function guard(status?: ArchitectureSyncStatus) {
    const time = Date.now()
    if (
      update.run(time + ttl, status ? JSON.stringify(status) : null, project, owner, time)
        .changes !== 1
    )
      throw new Error('架构评估写入权已失效')
    running = status
  }
  return {
    guard,
    renew() {
      const current = running
      if (current?.startedAt === undefined) return guard()
      guard({
        ...current,
        updatedAt: new Date().toISOString(),
        elapsedMs: Date.now() - Date.parse(current.startedAt),
      })
    },
    release() {
      db.prepare(
        "UPDATE architecture_mainline_sync SET owner='',expires_ms=0 WHERE project=? AND owner=?",
      ).run(project, owner)
    },
  }
}

export interface MainlinePoint {
  readonly sha: string
  readonly parent: string | null
  readonly at: string
  readonly key: string
}

export function libraryStamp(db: DatabaseSync, project: string) {
  const entries = db
    .prepare(
      'SELECT id,sha256,status,missing,confirmed_version,confirmed_at,confirmed_by FROM library_entries ORDER BY id',
    )
    .all()
  const versions = db
    .prepare(
      'SELECT id,version,status,body_sha256,created_at FROM library_entry_versions ORDER BY id,version',
    )
    .all()
  const reviews = db
    .prepare(
      'SELECT revision,commit_sha,candidate_digest,action,target_path,component,capability,reviewed_at,source,actor FROM architecture_semantic_reviews WHERE project=? ORDER BY revision',
    )
    .all(project)
  const hash = (raw: unknown) => createHash('sha256').update(JSON.stringify(raw)).digest('hex')
  const all = hash([entries, versions, reviews])
  const missing = entries.filter((r) => r['missing'] === 1).map((r) => r['id'])
  function at(cutoff: string) {
    const ms = Date.parse(cutoff)
    const visible = versions.filter((r) => Date.parse(String(r['created_at'])) <= ms)
    const confirmed = entries.filter((r) => Date.parse(String(r['confirmed_at'])) <= ms)
    const reviewed = reviews.filter((r) => Date.parse(String(r['reviewed_at'])) <= ms)
    return hash([visible, confirmed, reviewed, missing])
  }
  return { all, at }
}

function countsFor(db: DatabaseSync) {
  return db.prepare(`SELECT
 (SELECT count(*) FROM architecture_file_complexity WHERE project=?1 AND commit_sha=?2) AS files,
 (SELECT count(*) FROM architecture_function_complexity WHERE project=?1 AND commit_sha=?2) AS functions,
 (SELECT count(*) FROM architecture_risk_instances WHERE project=?1 AND commit_sha=?2) AS risks,
 (SELECT count(*) FROM architecture_evolution_hotspots WHERE project=?1 AND commit_sha=?2) AS hotspots,
 (SELECT count(*) FROM architecture_semantic_mappings WHERE project=?1 AND commit_sha=?2 AND json_valid(payload_json) AND json_type(payload_json,'$.counts')='object') AS semantics,
 (SELECT count(*) FROM architecture_evolution_windows w JOIN architecture_weighted_propagation p USING(project,commit_sha,window_key)
   WHERE w.project=?1 AND w.commit_sha=?2 AND (w.window_key IN ('last-10-commits','last-30-commits','last-90-commits','last-7-days','last-30-days','last-90-days') OR w.window_key LIKE 'range:%..'||?2)) AS windows`)
}

function sameMeasurements(payload: Record<string, unknown>, raw: unknown, point: MainlinePoint) {
  const source = architectureCommitOf(raw)
  const digests = asRecord(payload['evaluatorDigests'])
  if (!source || !digests || source.commit !== point.sha || source.parentCommit !== point.parent)
    return false
  return (
    source.policySha256 === digests['policySha256'] &&
    source.checkerSha256 === digests['checkerSha256'] &&
    source.measurementSha256 === digests['measurementSha256'] &&
    source.observations?.['scan-coverage'] === 1 &&
    source.metrics?.modules === payload['fileCount'] &&
    source.fitnessFunctions.length === 4
  )
}

function sameCounts(row: Record<string, unknown>, payload: Record<string, unknown>) {
  return (
    row['files'] === payload['fileCount'] &&
    row['functions'] === payload['functionCount'] &&
    row['risks'] === payload['riskRows'] &&
    row['hotspots'] === payload['hotspotRows'] &&
    row['windows'] === 7 &&
    row['semantics'] === 1
  )
}

export function missingMainline(
  db: DatabaseSync,
  project: string,
  points: readonly MainlinePoint[],
) {
  const query = db.prepare(`SELECT p.payload_json AS point,s.payload_json AS snapshot
 FROM architecture_commit_points p JOIN architecture_p1_snapshots s USING(project,commit_sha)
 WHERE p.project=? AND p.commit_sha=? AND json_valid(s.payload_json) AND json_valid(p.payload_json)`)
  const counts = countsFor(db)
  return points.filter((point) => {
    const rows = query.all(project, point.sha)
    const row = rows[0]
    if (!row || rows.length !== 1) return true
    const payload = asRecord(JSON.parse(String(row['snapshot'])))
    if (
      !payload ||
      payload['commit'] !== point.sha ||
      payload['parent'] !== point.parent ||
      payload['syncInput'] !== point.key
    )
      return true
    if (!sameMeasurements(payload, JSON.parse(String(row['point'])), point)) return true
    const current = counts.get({ '?1': project, '?2': point.sha })
    return !current || !sameCounts(current, payload)
  })
}

export function mainlineOrderMatches(
  db: DatabaseSync,
  project: string,
  points: readonly MainlinePoint[],
) {
  const rows = db
    .prepare(
      'SELECT position,commit_sha FROM architecture_commit_points WHERE project=? ORDER BY position',
    )
    .all(project)
  return (
    rows.length === points.length &&
    rows.every(
      (row, index) => row['position'] === index && row['commit_sha'] === points[index]?.sha,
    )
  )
}

function windowKeyOf(spec: unknown): string | null {
  const window = asRecord(spec)
  if (window?.['kind'] === 'commits' && typeof window['count'] === 'number')
    return `last-${window['count']}-commits`
  if (window?.['kind'] === 'days' && typeof window['days'] === 'number')
    return `last-${window['days']}-days`
  if (
    window?.['kind'] === 'range' &&
    architectureCommitSha(window['from']) &&
    architectureCommitSha(window['to'])
  )
    return `range:${window['from']}..${window['to']}`
  return null
}

function matchingWindowBody(row: Record<string, unknown>): boolean {
  try {
    const body = asRecord(decodeWindow(row['payload_json']))
    const window = asRecord(body?.['window'])
    const selected = window?.['selectedCommits']
    return (
      body?.['algorithmVersion'] === row['algorithm_version'] &&
      body?.['status'] === row['status'] &&
      window?.['cutoff'] === row['commit_sha'] &&
      windowKeyOf(window?.['spec']) === row['window_key'] &&
      Array.isArray(selected) &&
      selected.length === window?.['selectedCommitCount'] &&
      selected.every(architectureCommitSha)
    )
  } catch {
    return false
  }
}

export function invalidWindowCommits(
  db: DatabaseSync,
  project: string,
  commits: readonly string[],
): ReadonlySet<string> {
  const rows = db
    .prepare(
      `SELECT commit_sha,window_key,algorithm_version,status,payload_json
       FROM architecture_evolution_windows WHERE project=?1 AND commit_sha IN (SELECT value FROM json_each(?2))
       UNION ALL
       SELECT commit_sha,window_key,algorithm_version,status,payload_json
       FROM architecture_weighted_propagation WHERE project=?1 AND commit_sha IN (SELECT value FROM json_each(?2))`,
    )
    .iterate({ '?1': project, '?2': JSON.stringify(commits) })
  const invalid = new Set<string>()
  for (const row of rows) {
    const commit = String(row['commit_sha'])
    if (!invalid.has(commit) && !matchingWindowBody(row)) invalid.add(commit)
  }
  return invalid
}
