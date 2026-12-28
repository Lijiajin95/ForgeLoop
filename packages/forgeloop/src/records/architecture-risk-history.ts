import type { DatabaseSync } from 'node:sqlite'
import { asRecord, parseJsonObject } from '../domain/json.js'
import {
  riskHistory,
  type RiskSample,
  type RiskFrame,
} from '../domain/architecture-risk-history.js'

interface Snapshot {
  readonly commitSha: string
  readonly payload: unknown
}

function method(payload: Record<string, unknown>) {
  const version = payload['algorithmVersion']
  const algorithm = asRecord(payload['riskAlgorithm'])
  const digests = asRecord(payload['evaluatorDigests'])
  if (typeof version !== 'string' || version === '' || (!algorithm && !digests)) return null
  return JSON.stringify([version, algorithm, payload['riskThresholds'], digests])
}

export function comparableRiskSnapshots(history: readonly Snapshot[]) {
  const end = history.at(-1)
  const before = history.at(-2)
  if (!end || !before) return false
  const previous = frameOf(before, [])
  const now = frameOf(end, [])
  return (
    now.parent === previous.commit &&
    now.method !== null &&
    now.method === previous.method &&
    now.evaluated.some((k) => previous.evaluated.includes(k))
  )
}

function frameOf(snapshot: Snapshot, samples: RiskSample[]): RiskFrame {
  const payload = asRecord(snapshot.payload) ?? {}
  const risks = asRecord(payload['riskSummary'])
  const assessments = risks?.['assessments']
  const parent = payload['parent']
  const evaluated: string[] = []
  if (Array.isArray(assessments)) {
    for (const item of assessments) {
      const check = asRecord(item)
      if (check?.['evaluated'] === true && typeof check['kind'] === 'string')
        evaluated.push(check['kind'])
    }
  }
  return {
    productionChanged:
      typeof payload['productionChanged'] === 'boolean' ? payload['productionChanged'] : undefined,
    expiredCommit:
      typeof payload['expiredCommit'] === 'string' ? payload['expiredCommit'] : undefined,
    commit: snapshot.commitSha,
    parent: typeof parent === 'string' ? parent : null,
    method: method(payload),
    evaluated,
    samples,
  }
}

function observationObject(value: unknown) {
  if (typeof value !== 'string' || !value.startsWith('{')) return {}
  return parseJsonObject(value)
}

function observationPaths(value: unknown): unknown {
  if (typeof value !== 'string' || !value.startsWith('[')) return null
  return JSON.parse(value)
}

function stableFunction(evidence: Record<string, unknown>, object: string) {
  const name = evidence['functionName']
  return (
    typeof name === 'string' &&
    name !== '' &&
    !name.includes('<anonymous@') &&
    typeof evidence['file'] === 'string' &&
    object === evidence['file'] + '#' + name
  )
}

export function readRiskHistory(db: DatabaseSync, project: string, history: readonly Snapshot[]) {
  const rows = db
    .prepare(
      `SELECT commit_sha,finding_id,kind,detection_object,status,
    json_extract(payload_json,'$.thresholds') AS limits,
    json_extract(payload_json,'$.evidence') AS evidence,
    json_extract(payload_json,'$.commits') AS commits,
    json_extract(payload_json,'$.files') AS files
    FROM architecture_risk_instances
    WHERE project=? AND commit_sha IN (SELECT value FROM json_each(?))
    ORDER BY commit_sha,finding_id`,
    )
    .all(project, JSON.stringify(history.map((row) => row.commitSha)))
  const file = db.prepare(
    'SELECT 1 FROM architecture_file_complexity WHERE project=? AND commit_sha=? AND path=?',
  )
  const named = db.prepare(
    'SELECT COUNT(*) AS n FROM architecture_function_complexity WHERE project=? AND commit_sha=? AND path=? AND name=?',
  )
  const samples = new Map<string, RiskSample[]>()
  for (const row of rows) {
    const commit = String(row['commit_sha'])
    const values = samples.get(commit) ?? []
    const evidence = observationObject(row['evidence'])
    const files = observationPaths(row['files'])
    const commits = observationPaths(row['commits'])
    const kind = String(row['kind'])
    const status = String(row['status'])
    const object = String(row['detection_object'])
    let identified = true
    if (kind === 'god-function') {
      identified = stableFunction(evidence, object)
      if (identified && status === 'resolved')
        identified =
          named.get(project, commit, String(evidence['file']), String(evidence['functionName']))?.[
            'n'
          ] === 1
    } else if (status === 'resolved' && kind !== 'shotgun-surgery') {
      identified =
        Array.isArray(files) &&
        files.length > 0 &&
        files.every(
          (path: unknown) =>
            typeof path === 'string' && file.get(project, commit, path) !== undefined,
        )
    }
    values.push({
      id: String(row['finding_id']),
      kind,
      object,
      status,
      commits: Array.isArray(commits)
        ? commits.filter((sha: unknown): sha is string => typeof sha === 'string')
        : undefined,
      thresholds: typeof row['limits'] === 'string' ? row['limits'] : '',
      evidence,
      identified,
    })
    samples.set(commit, values)
  }
  return riskHistory(history.map((row) => frameOf(row, samples.get(row.commitSha) ?? [])))
}
