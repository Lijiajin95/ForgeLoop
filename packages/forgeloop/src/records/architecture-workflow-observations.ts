import type { DatabaseSync } from 'node:sqlite'
import type {
  ObservationBatch,
  ObservationSample,
  ObservationWindow,
} from '../domain/architecture-observations.js'

function timestamp(raw: unknown): string | null {
  if (typeof raw !== 'string' || !Number.isFinite(Date.parse(raw))) return null
  return new Date(raw).toISOString()
}

function batch(
  metric: string,
  cohort: string,
  source: string | ObservationBatch['source'],
  samples: readonly ObservationSample[],
): ObservationBatch | undefined {
  const from = samples.at(0)?.at
  const to = samples.at(-1)?.at
  if (from === undefined || to === undefined) return undefined
  return {
    metric,
    cohort,
    from,
    to,
    source: typeof source === 'string' ? { kind: 'workflow', ref: source } : source,
    samples,
    completeness: 'partial',
  }
}

function statusKnown(row: Record<string, unknown>, key: string): boolean {
  const value = row[key]
  return typeof value === 'string' && value !== ''
}

function taskBatches(db: DatabaseSync, project: string, window: ObservationWindow) {
  const rows = db
    .prepare(
      `SELECT a.req_id, a.plan_version, a.task_id, a.candidate_sha256, a.recorded_at,
            a.test_evidence_sha256, a.review_sha256, a.authorization_source,
            e.baseline_commit, c.commit_sha, CASE WHEN json_valid(c.files_json) THEN c.files_json END AS files_json
     FROM requirement_task_artifacts a
     JOIN requirements r ON a.req_id = r.req_id
     LEFT JOIN requirement_task_evidence e ON e.req_id = a.req_id AND e.plan_version = a.plan_version AND e.task_id = a.task_id
     LEFT JOIN requirement_commits c ON c.req_id = a.req_id AND c.plan_version = a.plan_version AND c.candidate_sha256 = a.candidate_sha256
     WHERE r.project = ? AND julianday(a.recorded_at) BETWEEN julianday(?) AND julianday(?)
     ORDER BY julianday(a.recorded_at), a.rowid`,
    )
    .all(project, window.from ?? '0001-01-01T00:00:00.000Z', window.to)
  const fields = [
    'candidate_sha256',
    'test_evidence_sha256',
    'review_sha256',
    'authorization_source',
    'baseline_commit',
    'commit_sha',
  ]
  const samples = rows.flatMap((row) => {
    const at = timestamp(row['recorded_at'])
    if (at === null) return []
    const joined = fields.every((key) => statusKnown(row, key))
    return [
      {
        id: [row['req_id'], row['plan_version'], row['task_id']].map(String).join('/'),
        at,
        values: { unmatched: Number(!joined), eligible: 1 },
      },
    ]
  })
  return [
    batch(
      'traceability',
      '任务产物 · 基线、提交、测试、审查及授权来源',
      'SQLite / requirement_task_artifacts + requirement_task_evidence + requirement_commits',
      samples,
    ),
    batch(
      'task-impact',
      '候选摘要与任务精确匹配的变更文件',
      'SQLite / requirement_task_artifacts + requirement_commits.files_json',
      taskSamples(rows),
    ),
  ].filter((item) => item !== undefined)
}

function taskSamples(rows: readonly Record<string, unknown>[]): readonly ObservationSample[] {
  return rows.flatMap((row) => {
    const at = timestamp(row['recorded_at'])
    const files = row['files_json']
    if (at === null || typeof files !== 'string') return []
    const paths: unknown = JSON.parse(files)
    if (!Array.isArray(paths) || paths.some((item: unknown) => typeof item !== 'string')) return []
    return [
      {
        id: [row['req_id'], row['plan_version'], row['task_id']].map(String).join('/'),
        at,
        values: { touchedFiles: new Set(paths).size },
      },
    ]
  })
}

function executionTrace(db: DatabaseSync, project: string, window: ObservationWindow) {
  const rows = db
    .prepare(
      `SELECT t.req_id,t.plan_version,t.task_id,t.updated_at,
      a.candidate_sha256,a.test_evidence_sha256,a.review_sha256,a.authorization_source,e.baseline_commit,c.commit_sha
    FROM requirement_task_runs t JOIN requirements r ON r.req_id=t.req_id
    LEFT JOIN requirement_task_artifacts a ON a.req_id=t.req_id AND a.plan_version=t.plan_version AND a.task_id=t.task_id AND julianday(a.recorded_at)<=julianday(:cutoff)
    LEFT JOIN requirement_task_evidence e ON e.req_id=t.req_id AND e.plan_version=t.plan_version AND e.task_id=t.task_id AND julianday(e.recorded_at)<=julianday(:cutoff)
    LEFT JOIN requirement_commits c ON c.req_id=t.req_id AND c.plan_version=t.plan_version AND c.candidate_sha256=a.candidate_sha256 AND julianday(c.committed_at)<=julianday(:cutoff)
    WHERE r.project=:project AND julianday(t.updated_at) BETWEEN julianday(:start) AND julianday(:cutoff)
    ORDER BY julianday(t.updated_at),t.rowid`,
    )
    .all({ project, start: window.from ?? '0001-01-01', cutoff: window.to })
  const samples = rows.flatMap((row) => {
    const at = timestamp(row['updated_at'])
    if (at === null) return []
    const complete =
      ['candidate_sha256', 'test_evidence_sha256', 'review_sha256'].every((key) =>
        /^[a-f0-9]{64}$/.test(String(row[key])),
      ) &&
      ['baseline_commit', 'commit_sha'].every((key) =>
        /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(String(row[key])),
      ) &&
      statusKnown(row, 'authorization_source')
    return [
      {
        id: JSON.stringify([row['req_id'], row['plan_version'], row['task_id']]),
        at,
        values: { complete: Number(complete), unmatched: Number(!complete), eligible: 1 },
      },
    ]
  })
  return batch(
    'traceability',
    '已记录执行的任务 / 完整证据链',
    'SQLite / requirement_task_runs + artifacts + evidence + commits',
    samples,
  )
}

function dispatchBatch(db: DatabaseSync, project: string, window: ObservationWindow) {
  const rows = db
    .prepare(
      `SELECT request_id, created_at, claimed_at FROM service_requests
       WHERE project = ?
         AND julianday(claimed_at) BETWEEN julianday(?) AND julianday(?)
       ORDER BY julianday(claimed_at), request_id`,
    )
    .all(project, window.from ?? '0001-01-01T00:00:00.000Z', window.to)
  const samples = rows.flatMap((row) => {
    const from = timestamp(row['created_at'])
    const at = timestamp(row['claimed_at'])
    if (from === null || at === null || at < from) return []
    return [
      { id: String(row['request_id']), at, values: { delayMs: Date.parse(at) - Date.parse(from) } },
    ]
  })
  return batch(
    'event-coupling',
    '服务请求创建至领取',
    { kind: 'runtime', ref: 'SQLite / service_requests.created_at + claimed_at' },
    samples,
  )
}

function applyBatches(db: DatabaseSync, project: string, window: ObservationWindow) {
  const rows = db
    .prepare(
      `SELECT a.rowid AS attempt_id, a.finished_at, a.state, a.op, i.target_id
     FROM deployment_attempts a
     JOIN deployment_intents i ON a.intent_id = i.intent_id
     WHERE i.project = ? AND a.op = 'apply' AND a.state IN ('applied_pending_verify', 'failed')
       AND julianday(a.finished_at) BETWEEN julianday(?) AND julianday(?)
     ORDER BY julianday(a.finished_at), a.rowid`,
    )
    .all(project, window.from ?? '0001-01-01T00:00:00.000Z', window.to)
  const targets = new Map<string, ObservationSample[]>()
  for (const row of rows) {
    const at = timestamp(row['finished_at'])
    const target = row['target_id']
    if (at === null || typeof target !== 'string') continue
    const samples = targets.get(target) ?? []
    samples.push({
      id: 'deployment-attempt:' + String(row['attempt_id']),
      at,
      values: { attempts: 1, failed: Number(row['state'] === 'failed') },
    })
    targets.set(target, samples)
  }
  return [...targets].flatMap(([target, samples]) => {
    const anchored = batch(
      'dora-outcomes',
      '部署 apply 尝试 / ' + target,
      'SQLite / deployment_attempts + deployment_intents',
      samples,
    )
    return anchored === undefined ? [] : [anchored]
  })
}

function effortBatch(db: DatabaseSync, project: string, window: ObservationWindow) {
  const rows = db
    .prepare(
      `SELECT a.req_id, a.plan_version, a.task_id, a.executed_seconds, a.updated_at
     FROM requirement_task_runs a JOIN requirements r ON r.req_id = a.req_id
     WHERE r.project = ? AND a.executed_seconds > 0
       AND julianday(a.updated_at) BETWEEN julianday(?) AND julianday(?)
     ORDER BY julianday(a.updated_at), a.rowid`,
    )
    .all(project, window.from ?? '0001-01-01T00:00:00.000Z', window.to)
  const samples = rows.flatMap((row) => {
    const at = timestamp(row['updated_at'])
    const seconds = row['executed_seconds']
    if (at === null || typeof seconds !== 'number') return []
    return [
      {
        id: [row['req_id'], row['plan_version'], row['task_id']].map(String).join('/'),
        at,
        values: { taskEffortMs: seconds * 1000 },
      },
    ]
  })
  return batch(
    'change-burden-debt',
    '已计费任务的基础工时，返工归因另计',
    'SQLite / requirement_task_runs.executed_seconds',
    samples,
  )
}

function releaseBatch(db: DatabaseSync, project: string, window: ObservationWindow) {
  const rows = db
    .prepare(
      `SELECT requirement_id, artifact_sha256, count(DISTINCT target_id) AS target_count, max(updated_at) AS time
       FROM deployment_intents
       WHERE project = ? AND state = 'verified' AND artifact_sha256 <> ''
         AND julianday(updated_at) BETWEEN julianday(?) AND julianday(?)
       GROUP BY requirement_id, artifact_sha256 ORDER BY time, requirement_id, artifact_sha256`,
    )
    .all(project, window.from ?? '0001-01-01T00:00:00.000Z', window.to)
  const samples = rows.flatMap((row) => {
    const at = timestamp(row['time'])
    const targetCount = row['target_count']
    if (at === null || typeof targetCount !== 'number') return []
    return [
      {
        id: String(row['requirement_id']) + '/' + String(row['artifact_sha256']),
        at,
        values: { verifiedTargets: targetCount },
      },
    ]
  })
  return batch(
    'coordinated-release',
    '同一需求及产物的已核验目标，协调要求另计',
    'SQLite / verified deployment_intents',
    samples,
  )
}

export function workflowObservationBatches(
  db: DatabaseSync,
  project: string,
  window: ObservationWindow,
): readonly ObservationBatch[] {
  const additional = [
    executionTrace(db, project, window),
    dispatchBatch(db, project, window),
    effortBatch(db, project, window),
    releaseBatch(db, project, window),
  ].filter((item) => item !== undefined)
  return [...applyBatches(db, project, window), ...taskBatches(db, project, window), ...additional]
}
