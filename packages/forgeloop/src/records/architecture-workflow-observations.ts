import type { DatabaseSync } from 'node:sqlite'
import type {
  ObservationBatch,
  ObservationExclusion,
  ObservationSample,
  ObservationWindow,
} from '../domain/architecture-observations.js'
import { taskEvidenceChains, type TaskEvidenceChain } from './architecture-evidence-chain.js'

function timestamp(raw: unknown): string | null {
  if (typeof raw !== 'string' || !Number.isFinite(Date.parse(raw))) return null
  return new Date(raw).toISOString()
}

type BatchInput = {
  readonly metric: string
  readonly cohort: string
  readonly source: string | ObservationBatch['source']
  readonly samples: readonly ObservationSample[]
  readonly exclusions?: readonly ObservationExclusion[]
  readonly window?: ObservationWindow
}

function batchRange(
  samples: readonly ObservationSample[],
  window: ObservationWindow | undefined,
): { readonly from: string; readonly to: string } | undefined {
  const from = samples.at(0)?.at ?? window?.from ?? window?.to
  const to = samples.at(-1)?.at ?? window?.to
  if (from === undefined || to === undefined) return undefined
  return { from, to }
}

function batchSource(source: string | ObservationBatch['source']): ObservationBatch['source'] {
  return typeof source === 'string' ? { kind: 'workflow', ref: source } : source
}

function batch(input: BatchInput): ObservationBatch | undefined {
  const exclusions = input.exclusions ?? []
  if (input.samples.length === 0 && exclusions.length === 0) return undefined
  const range = batchRange(input.samples, input.window)
  if (range === undefined) return undefined
  return {
    metric: input.metric,
    cohort: input.cohort,
    from: range.from,
    to: range.to,
    source: batchSource(input.source),
    samples: input.samples,
    completeness: 'partial',
    ...(exclusions.length === 0 ? {} : { exclusions }),
  }
}

function countExclusions(reasons: Iterable<string>): ObservationExclusion[] {
  const counts = new Map<string, number>()
  for (const reason of reasons) counts.set(reason, (counts.get(reason) ?? 0) + 1)
  return [...counts.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([reason, count]) => ({ reason, count }))
}

function retentionBatch(
  chains: readonly TaskEvidenceChain[],
  window: ObservationWindow,
): ObservationBatch | undefined {
  const samples: ObservationSample[] = []
  const reasons: string[] = []
  for (const chain of chains) {
    if (chain.commitSha === null) {
      reasons.push(...chain.reasons)
      continue
    }
    const assessed = chain.retention !== 'unknown'
    samples.push({
      id: chain.id,
      at: chain.at,
      values: {
        assessed: assessed ? 1 : 0,
        fullyRetained: assessed ? Number(chain.retention === 'full') : null,
        partiallyRetained: assessed ? Number(chain.retention === 'partial') : null,
        removed: assessed
          ? Number(chain.retention === 'overwritten' || chain.retention === 'removed')
          : null,
        unassessed: assessed ? 0 : 1,
        filesTotal: assessed ? (chain.retentionDetail?.filesTotal ?? 0) : null,
        filesRetained: assessed ? (chain.retentionDetail?.filesRetained ?? 0) : null,
      },
    })
  }
  return batch({
    metric: 'task-retention',
    cohort: '已关联提交的任务 / 变化保留证据',
    source: 'SQLite / requirement_task_change_evidence',
    samples,
    exclusions: countExclusions(reasons),
    window,
  })
}

function taskBatches(db: DatabaseSync, project: string, window: ObservationWindow) {
  const chains = taskEvidenceChains(db, { project, from: window.from, to: window.to })
  const traceSamples: ObservationSample[] = chains.map((chain) => ({
    id: chain.id,
    at: chain.at,
    values: {
      complete: Number(chain.reasons.length === 0),
      eligible: 1,
      unmatched: Number(chain.reasons.length > 0),
    },
  }))
  const trace = batch({
    metric: 'traceability',
    cohort: '已记录执行的任务 / 完整证据链',
    source:
      'SQLite / requirement_task_runs + requirement_task_artifacts + requirement_task_evidence + requirement_candidate_lineage + requirement_commits',
    samples: traceSamples,
    exclusions: countExclusions(chains.flatMap((chain) => chain.reasons)),
    window,
  })
  const impactSamples: ObservationSample[] = []
  const impactReasons: string[] = chains.flatMap((chain) => chain.reasons)
  for (const chain of chains) {
    if (chain.reasons.length > 0) continue
    const files =
      chain.files.length > 0 ? chain.files : chain.singleTaskDirect ? chain.commitFiles : []
    if (files.length === 0) {
      impactReasons.push('task-files-unrecorded')
      continue
    }
    impactSamples.push({
      id: chain.id,
      at: chain.at,
      values: { touchedFiles: new Set(files).size },
    })
  }
  const impact = batch({
    metric: 'task-impact',
    cohort: '候选摘要与任务精确匹配的变更文件',
    source:
      'SQLite / requirement_task_artifacts + requirement_task_candidate_links + requirement_candidate_lineage + requirement_commits',
    samples: impactSamples,
    exclusions: countExclusions(impactReasons),
    window,
  })
  return [trace, impact, retentionBatch(chains, window)].filter(
    (item): item is ObservationBatch => item !== undefined,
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
  return batch({
    metric: 'event-coupling',
    cohort: '服务请求创建至领取',
    source: { kind: 'runtime', ref: 'SQLite / service_requests.created_at + claimed_at' },
    samples,
  })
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
    const anchored = batch({
      metric: 'dora-outcomes',
      cohort: '部署 apply 尝试 / ' + target,
      source: 'SQLite / deployment_attempts + deployment_intents',
      samples,
    })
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
  return batch({
    metric: 'change-burden-debt',
    cohort: '已计费任务的基础工时，返工归因另计',
    source: 'SQLite / requirement_task_runs.executed_seconds',
    samples,
  })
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
  return batch({
    metric: 'coordinated-release',
    cohort: '同一需求及产物的已核验目标，协调要求另计',
    source: 'SQLite / verified deployment_intents',
    samples,
  })
}

export function workflowObservationBatches(
  db: DatabaseSync,
  project: string,
  window: ObservationWindow,
): readonly ObservationBatch[] {
  const additional = [
    dispatchBatch(db, project, window),
    effortBatch(db, project, window),
    releaseBatch(db, project, window),
  ].filter((item) => item !== undefined)
  return [...applyBatches(db, project, window), ...taskBatches(db, project, window), ...additional]
}
