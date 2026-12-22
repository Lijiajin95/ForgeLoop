import { workflowObservationBatches } from './architecture-workflow-observations.js'
import { createHash } from 'node:crypto'
import { asRecord } from '../domain/json.js'
import type { DatabaseSync } from 'node:sqlite'
import {
  architectureObservationCatalog,
  type ObservationScope,
} from '../domain/architecture-observation-catalog.js'
import {
  observationBatchOf,
  observationView,
  type ArchitectureObservationView,
  type ObservationBatch,
  type ObservationWindow,
} from '../domain/architecture-observations.js'

export const ARCHITECTURE_OBSERVATIONS_SCHEMA = `
CREATE TABLE IF NOT EXISTS architecture_observation_batches (
    project TEXT NOT NULL,
    metric_key TEXT NOT NULL,
    digest TEXT NOT NULL,
    source_kind TEXT NOT NULL,
    cohort TEXT NOT NULL,
    commit_sha TEXT NOT NULL,
    window_from TEXT NOT NULL,
    window_to TEXT NOT NULL,
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
    PRIMARY KEY (project, metric_key, digest)
);
CREATE INDEX IF NOT EXISTS architecture_observation_window
    ON architecture_observation_batches(project, metric_key, window_to);
CREATE TABLE IF NOT EXISTS architecture_request_samples (
    project TEXT NOT NULL,
    id INTEGER PRIMARY KEY,
    cohort TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    latency_ms REAL NOT NULL CHECK (latency_ms >= 0)
);
CREATE INDEX IF NOT EXISTS architecture_request_sample_window
    ON architecture_request_samples(project, recorded_at);
`

function textOf(raw: unknown): string {
  if (typeof raw === 'string') return raw
  throw new Error('架构度量记录缺少文本字段')
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  const record = asRecord(value)
  if (record !== undefined)
    return (
      '{' +
      Object.keys(record)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + canonical(record[key]))
        .join(',') +
      '}'
    )
  return JSON.stringify(value)
}

function storedBatch(raw: unknown): ObservationBatch[] {
  try {
    return [observationBatchOf(JSON.parse(textOf(raw)))]
  } catch {
    return []
  }
}

export class ArchitectureObservationStore {
  readonly db: DatabaseSync

  constructor(db: DatabaseSync) {
    this.db = db
  }

  record(project: string, raw: unknown): string {
    const batch = observationBatchOf(raw)
    const payload = JSON.stringify(batch)
    const digest = createHash('sha256').update(payload).digest('hex')
    this.db
      .prepare(
        `INSERT OR IGNORE INTO architecture_observation_batches
       (project, metric_key, digest, source_kind, cohort, commit_sha, window_from, window_to, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        project,
        batch.metric,
        digest,
        batch.source.kind,
        batch.cohort,
        batch.commit ?? '',
        batch.from,
        batch.to,
        payload,
      )
    return digest
  }

  replaceLibraryBatches(
    project: string,
    commit: string,
    batches: readonly ObservationBatch[],
  ): void {
    this.db
      .prepare(
        `DELETE FROM architecture_observation_batches WHERE project=? AND commit_sha=?
      AND metric_key <> 'policy-exceptions' AND json_extract(payload_json,'$.source.ref') LIKE 'Library / %' AND cohort LIKE '需求库 / %'`,
      )
      .run(project, commit)
    for (const batch of batches) this.record(project, batch)
  }

  replaceEvaluatorBatches(
    project: string,
    commit: string,
    batches: readonly ObservationBatch[],
  ): void {
    const prefix = 'Git ' + commit + ' / collector '
    this.db
      .prepare(
        `DELETE FROM architecture_observation_batches WHERE project = ? AND commit_sha = ?
           AND metric_key <> 'policy-exceptions'
           AND substr(json_extract(payload_json, '$.source.ref'), 1, ?) = ?`,
      )
      .run(project, commit, prefix.length, prefix)
    for (const batch of batches) this.record(project, batch)
  }

  recordBoardRequest(project: string, at: string, latencyMs: number): void {
    this.db
      .prepare(
        'INSERT INTO architecture_request_samples (project, cohort, recorded_at, latency_ms) VALUES (?, ?, ?, ?)',
      )
      .run(project, 'DSH Web / board / PID ' + String(process.pid), at, latencyMs)
  }

  private boardBatch(project: string, window: ObservationWindow): ObservationBatch | undefined {
    const rows = this.db
      .prepare(
        `SELECT id, recorded_at, latency_ms, cohort FROM architecture_request_samples
       WHERE project = ? AND recorded_at BETWEEN ? AND ?
       ORDER BY recorded_at DESC, id DESC LIMIT 10000`,
      )
      .all(project, window.from ?? '', window.to)
    const cohort = rows[0]?.['cohort']
    if (typeof cohort !== 'string') return undefined
    const samples = rows.flatMap((row) => {
      if (row['cohort'] !== cohort) return []
      const elapsed = row['latency_ms']
      if (typeof elapsed !== 'number') return []
      return [
        {
          id: 'board-request:' + String(row['id']),
          at: textOf(row['recorded_at']),
          values: { latencyMs: elapsed },
        },
      ]
    })
    const first = samples.at(-1)
    const last = samples[0]
    if (!first || !last) return undefined
    return {
      metric: 'runtime-performance',
      cohort,
      from: first.at,
      to: last.at,
      source: { kind: 'runtime', ref: 'SQLite / architecture_request_samples / board handler' },
      completeness: 'partial',
      samples,
    }
  }

  private batchesFor(
    project: string,
    key: string,
    window: ObservationWindow,
    input: { scope: ObservationScope; native: readonly ObservationBatch[] },
  ) {
    const { scope, native } = input
    const commitBound = scope === 'commit'
    const fixed = commitBound || scope === 'scenario' || scope === 'experiment'
    const rows = this.db
      .prepare(
        `SELECT payload_json FROM architecture_observation_batches
       WHERE project = ? AND metric_key = ? AND window_to <= ?
         AND window_to >= ? AND (? = 0 OR commit_sha = ?)
       ORDER BY window_to DESC, digest LIMIT 512`,
      )
      .all(
        project,
        key,
        window.to,
        fixed ? '' : (window.from ?? ''),
        Number(commitBound),
        window.commit ?? '',
      )
    const batches = rows.flatMap((row) => storedBatch(row['payload_json']))
    batches.push(...native.filter(({ metric }) => metric === key))
    if (key === 'runtime-performance') {
      const observed = this.boardBatch(project, window)
      if (observed) batches.push(observed)
    }
    const seen = new Set<string>()
    const unique = batches.filter((batch) => {
      const digest = canonical(batch)
      if (seen.has(digest)) return false
      seen.add(digest)
      return true
    })
    unique.sort((a, b) => b.to.localeCompare(a.to))
    const first = unique[0]
    if (!first) return []
    if (scope === 'experiment')
      return unique.filter((batch) => batch.source.ref === first.source.ref)
    if (commitBound) return [first]
    if (scope === 'scenario') return unique
    return unique.map((batch) => ({
      ...batch,
      samples: batch.samples.filter(
        ({ at }) => (window.from === null || at >= window.from) && at <= window.to,
      ),
    }))
  }

  commitHistory(
    project: string,
    window: ObservationWindow,
    commits: readonly string[],
  ): readonly ArchitectureObservationView[] {
    if (commits.length === 0) return []
    const rows = this.db
      .prepare(
        `SELECT payload_json FROM (
         SELECT payload_json, row_number() OVER (
           PARTITION BY metric_key, commit_sha ORDER BY window_to DESC, digest
         ) AS newest
         FROM architecture_observation_batches
         WHERE project = ? AND window_to <= ?
           AND commit_sha IN (SELECT value FROM json_each(?))
       ) WHERE newest = 1`,
      )
      .all(project, window.to, JSON.stringify(commits))
    return rows
      .flatMap((row) => storedBatch(row['payload_json']))
      .flatMap((fact) => {
        const definition = architectureObservationCatalog[fact.metric]
        if (definition?.scope !== 'commit' || fact.commit === undefined) return []
        return [
          observationView(fact.metric, definition, { ...window, commit: fact.commit }, [fact]),
        ]
      })
  }

  read(project: string, window: ObservationWindow): readonly ArchitectureObservationView[] {
    const native = workflowObservationBatches(this.db, project, window)
    return Object.entries(architectureObservationCatalog).flatMap(([key, definition]) => {
      const batches = this.batchesFor(project, key, window, { scope: definition.scope, native })
      if (definition.scope !== 'commit' && batches.length > 0) {
        const cohorts = [...new Set(batches.map(({ cohort }) => cohort))].sort()
        return cohorts.map((cohort) => {
          const group = batches.filter((batch) => batch.cohort === cohort)
          return observationView(
            key,
            definition,
            window,
            definition.scope === 'scenario' || key === 'policy-exceptions'
              ? group.slice(0, 1)
              : group,
          )
        })
      }
      return [observationView(key, definition, window, batches)]
    })
  }
}
