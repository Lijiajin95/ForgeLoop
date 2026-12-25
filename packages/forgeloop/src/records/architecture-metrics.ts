import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ArchitectureCommitPoint, ArchitectureMetricEvidence } from '../domain/reliability.js'

export const ARCHITECTURE_HISTORY_LIMIT = 90

export const ARCHITECTURE_METRICS_SCHEMA = `
CREATE TABLE IF NOT EXISTS architecture_commit_points (
    project TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0 AND position < 90),
    commit_sha TEXT NOT NULL,
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
    PRIMARY KEY (project, position),
    UNIQUE (project, commit_sha)
);
CREATE TABLE IF NOT EXISTS architecture_measurement_sources (
    project TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('history', 'audit', 'ci')),
    sha256 TEXT NOT NULL,
    commit_sha TEXT NOT NULL,
    imported_at TEXT NOT NULL,
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
    PRIMARY KEY (project, kind, sha256)
);
CREATE TABLE IF NOT EXISTS architecture_commit_comparisons (
    project TEXT NOT NULL,
    base_commit TEXT NOT NULL,
    target_commit TEXT NOT NULL,
    algorithm_version TEXT NOT NULL,
    status TEXT NOT NULL,
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
    created_at TEXT NOT NULL,
    PRIMARY KEY (project, base_commit, target_commit, algorithm_version)
);
CREATE TABLE IF NOT EXISTS architecture_metric_evidence (
    project TEXT NOT NULL,
    commit_sha TEXT NOT NULL,
    metric_key TEXT NOT NULL,
    observed_at TEXT NOT NULL,
    source_sha256 TEXT NOT NULL,
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
    PRIMARY KEY (project, commit_sha, metric_key)
);
`

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function record(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined
}

export function architectureCommitSha(value: unknown): value is string {
  return typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value)
}

function parsed(value: unknown): unknown {
  return typeof value === 'string' ? JSON.parse(value) : undefined
}

function timeOf(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

function metricEvidenceOf(raw: unknown): Record<string, ArchitectureMetricEvidence> {
  const result: Record<string, ArchitectureMetricEvidence> = {}
  for (const [key, value] of Object.entries(record(raw) ?? {})) {
    const entry = record(value)
    const status = entry?.['status']
    const source = entry?.['source']
    const summary = evidenceText(entry?.['summary'])
    if (
      (status !== 'partial' && status !== 'pass' && status !== 'fail') ||
      typeof source !== 'string' ||
      !summary
    )
      continue
    const values = entry?.['values']
    result[key] = {
      status,
      source,
      summary,
      ...(Array.isArray(values)
        ? {
            values: values.flatMap((value: unknown) => {
              const item = record(value)
              const label = evidenceText(item?.['label'])
              const text = item?.['value']
              return label && typeof text === 'string' ? [{ label, value: text }] : []
            }),
          }
        : {}),
    }
  }
  return result
}

function evidenceText(raw: unknown): readonly [string, string] | null {
  if (!Array.isArray(raw) || raw.length !== 2) return null
  const texts: readonly unknown[] = raw
  const [zh, en] = texts
  return typeof zh === 'string' && typeof en === 'string' ? [zh, en] : null
}

type Source = {
  readonly kind: 'history' | 'audit' | 'ci'
  readonly commit: string
  readonly raw: string
}

export class ArchitectureMetricsStore {
  private readonly db: DatabaseSync

  constructor(db: DatabaseSync) {
    this.db = db
  }

  history(project: string): readonly ArchitectureCommitPoint[] {
    const rows = this.db
      .prepare(
        `SELECT p.payload_json, (
         SELECT json_group_object(e.metric_key, json(e.payload_json))
         FROM architecture_metric_evidence e
         WHERE e.project = p.project AND e.commit_sha = p.commit_sha
       ) AS evidence_json
       FROM architecture_commit_points p WHERE p.project = ? ORDER BY p.position`,
      )
      .all(project)
    return rows.flatMap((row) => {
      const point = architectureCommitOf(parsed(row['payload_json']))
      if (!point) return []
      const evidence = { ...point.evidence, ...metricEvidenceOf(parsed(row['evidence_json'])) }
      if (Object.keys(evidence).length === 0) return [point]
      return [{ ...point, evidence }]
    })
  }

  replaceHistory(project: string, values: readonly unknown[], source?: Source): void {
    const points = values.map(architectureCommitOf)
    if (
      points.length < 1 ||
      points.length > ARCHITECTURE_HISTORY_LIMIT ||
      points.some((point) => point === null) ||
      new Set(points.map((point) => point?.commit)).size !== points.length
    ) {
      throw new Error('架构历史为空、超过数量上限、提交身份无效或重复')
    }
    this.transaction(() => {
      if (source) this.archiveSource(project, source)
      this.writePoints(project, points)
    })
  }

  hasPoint(project: string, commit: string): boolean {
    return (
      this.db
        .prepare('SELECT 1 FROM architecture_commit_points WHERE project = ? AND commit_sha = ?')
        .get(project, commit) !== undefined
    )
  }

  savePoint(
    project: string,
    point: ArchitectureCommitPoint,
    persistObservations?: () => void,
  ): void {
    this.transaction(() => {
      persistObservations?.()
      const rows = this.db
        .prepare(
          'SELECT commit_sha, payload_json FROM architecture_commit_points WHERE project = ? ORDER BY position',
        )
        .all(project)
      const previous = rows.find((row) => row['commit_sha'] === point.commit)
      if (previous) {
        const evidence = architectureCommitOf(parsed(previous['payload_json']))?.evidence
        const window = Object.fromEntries(
          Object.entries(evidence ?? {}).filter(
            ([key]) =>
              key === 'change-concentration' ||
              key === 'historical-cochange' ||
              key === 'finding-lifetime',
          ),
        )
        this.db
          .prepare(
            'UPDATE architecture_commit_points SET payload_json = ? WHERE project = ? AND commit_sha = ?',
          )
          .run(
            JSON.stringify({ ...point, evidence: { ...point.evidence, ...window } }),
            project,
            point.commit,
          )
        return
      }
      if (rows.length < ARCHITECTURE_HISTORY_LIMIT) {
        this.insertPoint(project, rows.length, point)
        return
      }
      const retained = rows.slice(1).map((row) => architectureCommitOf(parsed(row['payload_json'])))
      this.writePoints(project, [...retained, point])
    })
  }

  private writePoints(project: string, points: readonly (ArchitectureCommitPoint | null)[]): void {
    this.db.prepare('DELETE FROM architecture_commit_points WHERE project = ?').run(project)
    let position = 0
    for (const point of points) {
      if (point) this.insertPoint(project, position++, point)
    }
  }

  private insertPoint(project: string, position: number, point: ArchitectureCommitPoint): void {
    this.db
      .prepare(
        'INSERT INTO architecture_commit_points (project, position, commit_sha, payload_json) VALUES (?, ?, ?, ?)',
      )
      .run(project, position, point.commit, JSON.stringify(point))
  }

  recordComparison(input: {
    readonly project: string
    readonly baseCommit: string
    readonly targetCommit: string
    readonly algorithmVersion: string
    readonly status: string
    readonly payload: unknown
    readonly createdAt: string
  }): void {
    this.db
      .prepare(
        `INSERT INTO architecture_commit_comparisons
          (project, base_commit, target_commit, algorithm_version, status, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project, base_commit, target_commit, algorithm_version) DO UPDATE SET
           status = excluded.status,
           payload_json = excluded.payload_json,
           created_at = excluded.created_at`,
      )
      .run(
        input.project,
        input.baseCommit,
        input.targetCommit,
        input.algorithmVersion,
        input.status,
        JSON.stringify(input.payload),
        input.createdAt,
      )
  }

  comparisons(project: string, targetCommit?: string) {
    const rows =
      targetCommit === undefined
        ? this.db
            .prepare(
              `SELECT * FROM architecture_commit_comparisons WHERE project = ?
               ORDER BY target_commit, base_commit, algorithm_version`,
            )
            .all(project)
        : this.db
            .prepare(
              `SELECT * FROM architecture_commit_comparisons WHERE project = ? AND target_commit = ?
               ORDER BY base_commit, algorithm_version`,
            )
            .all(project, targetCommit)
    return rows.map((row) => ({
      project: String(row['project']),
      baseCommit: String(row['base_commit']),
      targetCommit: String(row['target_commit']),
      algorithmVersion: String(row['algorithm_version']),
      status: String(row['status']),
      payload: parsed(String(row['payload_json'])),
      createdAt: String(row['created_at']),
    }))
  }

  recordEvidence(
    project: string,
    source: Source,
    observedAt: string,
    evidence: Readonly<Record<string, ArchitectureMetricEvidence>>,
  ): void {
    if (!architectureCommitSha(source.commit) || !timeOf(observedAt)) {
      throw new Error('架构证据缺少有效的提交或观测时间')
    }
    const at = new Date(observedAt).toISOString()
    this.transaction(() => {
      const sha = this.archiveSource(project, source)
      const insert = this.db.prepare(
        `INSERT INTO architecture_metric_evidence
          (project, commit_sha, metric_key, observed_at, source_sha256, payload_json)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (project, commit_sha, metric_key) DO UPDATE SET
           observed_at = excluded.observed_at, source_sha256 = excluded.source_sha256,
           payload_json = excluded.payload_json
         WHERE excluded.observed_at >= architecture_metric_evidence.observed_at`,
      )
      for (const [key, item] of Object.entries(evidence)) {
        insert.run(project, source.commit, key, at, sha, JSON.stringify(item))
      }
    })
  }

  private archiveSource(project: string, { kind, commit, raw }: Source): string {
    const sha = createHash('sha256').update(raw).digest('hex')
    this.db
      .prepare(
        `INSERT OR IGNORE INTO architecture_measurement_sources
        (project, kind, sha256, commit_sha, imported_at, payload_json) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(project, kind, sha, commit, new Date().toISOString(), raw)
    return sha
  }

  private transaction(write: () => void): void {
    if (this.db.isTransaction) return write()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      write()
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
}

export function withArchitectureMetrics<T>(
  path: string,
  run: (store: ArchitectureMetricsStore) => T,
): T {
  mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    db.exec(ARCHITECTURE_METRICS_SCHEMA)
    return run(new ArchitectureMetricsStore(db))
  } finally {
    db.close()
  }
}

function digestOfArchitecture(value: unknown): string | null {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) ? value : null
}

function metricCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function architectureMetricsOf(raw: unknown): ArchitectureCommitPoint['metrics'] {
  const metrics = record(raw)
  if (!metrics) return null
  const modules = metricCount(metrics['modules'])
  const dependencyEdges = metricCount(metrics['dependencyEdges'])
  const crossLayerEdges = metricCount(metrics['crossLayerEdges'])
  if (
    modules === null ||
    dependencyEdges === null ||
    crossLayerEdges === null ||
    crossLayerEdges > dependencyEdges
  ) {
    return null
  }
  return {
    modules,
    dependencyEdges,
    crossLayerEdges,
    crossLayerRatio: dependencyEdges === 0 ? null : crossLayerEdges / dependencyEdges,
  }
}

function architectureFitnessOf(raw: unknown): ArchitectureCommitPoint['fitnessFunctions'] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((value: unknown): ArchitectureCommitPoint['fitnessFunctions'] => {
    const rule = record(value)
    const id = rule?.['id']
    const status = rule?.['status']
    const threshold = metricCount(rule?.['threshold'])
    const observed = metricCount(rule?.['observed'])
    if (typeof id !== 'string' || id === '' || threshold === null) return []
    if (status === 'unavailable') return [{ id, status, threshold, observed: null }]
    if (observed === null) return []
    const verdict = observed <= threshold ? 'passed' : 'violated'
    if (status !== verdict) return []
    return [{ id, status: verdict, threshold, observed }]
  })
}

function validArchitectureObservation(key: string, value: unknown): value is number | null {
  if (value === null) return true
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return false
  if (
    ['density', 'propagationCost', 'cyclicModuleRatio', 'edge-jaccard', 'scan-coverage'].includes(
      key,
    )
  )
    return value <= 1
  return key === 'averageFanOut' || Number.isSafeInteger(value)
}

export function architectureCommitOf(raw: unknown): ArchitectureCommitPoint | null {
  const point = record(raw)
  if (!point) return null
  const commit = point['commit']
  const committedAt = point['committedAt']
  if (!architectureCommitSha(commit)) return null
  if (!timeOf(committedAt)) return null
  const measurementSha256 = digestOfArchitecture(point['measurementSha256'])
  const observations = record(point['observations'])
  const evidence = Object.fromEntries(
    Object.entries(metricEvidenceOf(point['evidence'])).filter(
      ([, item]) => item.status === 'partial',
    ),
  )
  const parent = point['parentCommit']
  const parentCommit = architectureCommitSha(parent) ? parent : null
  return {
    commit,
    committedAt,
    ...(Object.keys(evidence).length > 0 ? { evidence } : {}),
    policySha256: digestOfArchitecture(point['policySha256']),
    checkerSha256: digestOfArchitecture(point['checkerSha256']),
    metrics: architectureMetricsOf(point['metrics']),
    fitnessFunctions: architectureFitnessOf(point['fitnessFunctions']),
    ...(measurementSha256 !== null && observations !== undefined
      ? {
          measurementSha256,
          parentCommit,
          observations: Object.fromEntries(
            Object.entries(observations).filter((entry): entry is [string, number | null] =>
              validArchitectureObservation(...entry),
            ),
          ),
        }
      : {}),
  }
}
