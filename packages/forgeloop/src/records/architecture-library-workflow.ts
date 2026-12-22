import type { DatabaseSync } from 'node:sqlite'
import { asRecord } from '../domain/json.js'
import type { ObservationBatch, ObservationSample } from '../domain/architecture-observations.js'

type Definition = { ref: string; block: Record<string, unknown> }
type Selection = { project: string; commit: string; at: string }
type Task = ReturnType<typeof tasks>[number]

function tasks(db: DatabaseSync, project: string, commit: string) {
  return db
    .prepare(
      `SELECT a.req_id,a.task_id,a.plan_version,a.recorded_at,c.files_json,t.executed_seconds,t.updated_at
    FROM requirement_task_artifacts a JOIN requirements r ON r.req_id=a.req_id
    JOIN requirement_commits c ON c.req_id=a.req_id AND c.plan_version=a.plan_version AND c.candidate_sha256=a.candidate_sha256
    LEFT JOIN requirement_task_runs t ON t.req_id=a.req_id AND t.plan_version=a.plan_version AND t.task_id=a.task_id
    WHERE r.project=? AND c.commit_sha=? AND a.candidate_sha256<>''`,
    )
    .all(project, commit)
}
function taskId(row: Task) {
  return JSON.stringify([row['req_id'], row['plan_version'], row['task_id']])
}
function sample(
  id: string,
  time: unknown,
  values: ObservationSample['values'],
): ObservationSample[] {
  if (typeof time !== 'string' || !Number.isFinite(Date.parse(time))) return []
  return [{ id, at: new Date(time).toISOString(), values }]
}
function batch(
  metric: string,
  ref: string,
  selection: Selection,
  input: ObservationSample[],
): ObservationBatch[] {
  const samples = input.filter((s) => s.at <= selection.at).sort((a, b) => a.at.localeCompare(b.at))
  const from = samples.at(0)?.at,
    to = samples.at(-1)?.at
  if (
    from === undefined ||
    to === undefined ||
    new Set(samples.map((s) => s.id)).size !== samples.length
  )
    return []
  return [
    {
      metric,
      cohort: '需求库 / ' + metric,
      source: { kind: 'workflow', ref: 'Library / ' + ref },
      commit: selection.commit,
      from,
      to,
      completeness: 'partial',
      samples,
    },
  ]
}

function impactSamples(rows: Task[], components: unknown) {
  const ownership = new Map<string, string>()
  if (!Array.isArray(components)) return []
  for (const value of components) {
    const item = asRecord(value)
    if (typeof item?.['id'] !== 'string' || !Array.isArray(item['files'])) continue
    for (const file of item['files']) if (typeof file === 'string') ownership.set(file, item['id'])
  }
  return rows.flatMap((row) => {
    const raw = row['files_json']
    if (typeof raw !== 'string') return []
    let files: unknown
    try {
      files = JSON.parse(raw)
    } catch {
      return []
    }
    if (
      !Array.isArray(files) ||
      !files.length ||
      !files.every(
        (file: unknown): file is string => typeof file === 'string' && ownership.has(file),
      )
    )
      return []
    const n = new Set(files.map((file) => ownership.get(file))).size
    return sample(taskId(row), row['recorded_at'], {
      components: n,
      eligible: 1,
      cross: Number(n > 1),
      touchedFiles: new Set(files).size,
    })
  })
}

function validDuration(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max
}
function costs(rows: Task[], raw: unknown) {
  if (!Array.isArray(raw)) return []
  const byTask = new Map(rows.map((row) => [taskId(row), row]))
  return raw.flatMap((value: unknown) => {
    const item = asRecord(value)
    if (!item || typeof item['reason'] !== 'string' || !item['reason'].trim()) return []
    const id = JSON.stringify([item['requirement'], item['planVersion'], item['task']])
    const row = byTask.get(id)
    const seconds = row?.['executed_seconds']
    const rework = item['reworkMs'],
      debt = item['debtMs']
    if (
      !row ||
      typeof seconds !== 'number' ||
      seconds <= 0 ||
      !validDuration(rework, seconds * 1000) ||
      (debt !== undefined && !validDuration(debt, rework))
    )
      return []
    return sample(id, row['updated_at'], {
      totalMs: seconds * 1000,
      reworkMs: rework,
      ...(typeof debt === 'number' ? { debtMs: debt } : {}),
    })
  })
}

function releaseEntry(value: unknown) {
  const item = asRecord(value),
    units = asRecord(item?.['units']),
    required = item?.['requiredTogether']
  if (
    !units ||
    typeof required !== 'boolean' ||
    typeof item?.['requirement'] !== 'string' ||
    typeof item['reason'] !== 'string' ||
    !item['reason'].trim()
  )
    return undefined
  const intents = Object.values(units)
  if (
    !intents.length ||
    (required && intents.length < 2) ||
    new Set(intents).size !== intents.length
  )
    return undefined
  return { intents, required, requirement: item['requirement'] }
}
function releases(db: DatabaseSync, project: string, commit: string, raw: unknown) {
  if (!Array.isArray(raw)) return []
  const verify =
    db.prepare(`SELECT i.updated_at,i.requirement_id,i.artifact_sha256 FROM deployment_intents i
    WHERE i.project=? AND i.intent_id=? AND i.state='verified' AND EXISTS (
      SELECT 1 FROM requirement_installable_deliveries d WHERE d.req_id=i.requirement_id AND d.project=i.project
        AND d.artifact_sha256=i.artifact_sha256 AND d.commit_sha=?)`)
  const seen = new Set<string>()
  return raw.flatMap((value: unknown) => {
    const entry = releaseEntry(value)
    if (!entry) return []
    const { intents, requirement, required } = entry
    const times: string[] = []
    const artifacts = new Set<string>()
    for (const intent of intents) {
      if (typeof intent !== 'string' || seen.has(intent)) return []
      const row = verify.get(project, intent, commit)
      if (
        !row ||
        row['requirement_id'] !== requirement ||
        typeof row['updated_at'] !== 'string' ||
        typeof row['artifact_sha256'] !== 'string'
      )
        return []
      times.push(row['updated_at'])
      artifacts.add(row['artifact_sha256'])
    }
    if (required && artifacts.size < 2) return []
    for (const intent of intents) seen.add(String(intent))
    return sample(JSON.stringify(intents.sort()), times.sort().at(-1), {
      coordinated: Number(required),
      releases: 1,
    })
  })
}

export function libraryWorkflowEvidence(
  db: DatabaseSync,
  selection: Selection,
  binding: { definitions: readonly Definition[]; components: unknown; componentRef: string },
) {
  const { project, commit } = selection
  const { definitions, components, componentRef } = binding
  if (!definitions.length) return []
  const rows = tasks(db, project, commit)
  const batches = batch('task-impact', componentRef, selection, impactSamples(rows, components))
  for (const [key, metric] of [
    ['taskCosts', 'change-burden-debt'],
    ['releases', 'coordinated-release'],
  ] as const) {
    const matches = definitions.filter((d) => Object.hasOwn(d.block, key))
    const match = matches[0]
    if (!match || matches.length !== 1) continue
    const samples =
      key === 'taskCosts'
        ? costs(rows, match.block[key])
        : releases(db, project, commit, match.block[key])
    batches.push(...batch(metric, match.ref, selection, samples))
  }
  return batches
}
