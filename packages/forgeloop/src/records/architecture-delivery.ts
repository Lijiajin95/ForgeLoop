import { createHash } from 'node:crypto'
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import type { CodeCandidateRecord } from './rows.js'

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}
type Row = Record<string, SQLOutputValue>

function delay(a: unknown, b: unknown) {
  const t = Date.parse(String(b)) - Date.parse(String(a))
  return Number.isFinite(t) && t >= 0 ? t : null
}

function identity(row: Row) {
  return JSON.stringify([row['plan_version'], row['candidate_sha256']])
}

function report(row: Row) {
  const text = String(row['report_json'])
  if (createHash('sha256').update(text).digest('hex') !== row['report_sha256'])
    throw new Error('报告摘要不匹配')
  const record = asRecord(JSON.parse(text))
  if (
    !record ||
    record['reqId'] !== row['req_id'] ||
    record['planVersion'] !== row['plan_version'] ||
    record['requirementVersion'] !== row['requirement_version'] ||
    record['candidateSha256'] !== row['candidate_sha256'] ||
    record['verdict'] !== row['verdict']
  )
    throw new Error('验证报告身份不一致')
  return record
}

function commandCost(record: Record<string, unknown>) {
  const items = record['commands']
  if (!Array.isArray(items)) return null
  let executed = 0,
    reused = 0,
    ms = 0
  for (const raw of items) {
    const cmd = asRecord(raw)
    if (!cmd) return null
    if (typeof cmd['reusedFrom'] === 'string' && cmd['reusedFrom'].trim() !== '') {
      reused++
      continue
    }
    const duration = cmd['durationMs']
    if (typeof duration !== 'number' || !Number.isFinite(duration) || duration < 0) return null
    ms += duration
    executed++
  }
  return { executed, reused, ms }
}

function attemptFacts(attempts: Row[]) {
  const facts = attempts.map((row) => ({
    id: row['attempt_id'],
    candidate: row['candidate_sha256'],
    plan: row['plan_version'],
    verdict: row['verdict'],
    failure: row['failure_kind'],
    at: row['verified_at'],
    digest: row['report_sha256'],
    commands: commandCost(report(row)),
  }))
  const commands = facts.map((fact) => fact.commands).filter((item) => item !== null)
  const complete = commands.length > 0 && commands.length === facts.length
  return {
    verification: facts,
    attempts: facts.length,
    firstVerification: facts[0]?.verdict ?? null,
    blockedAttempts: facts.filter((a) => a.verdict === 'block').length,
    executed: complete ? commands.reduce((n, item) => n + item.executed, 0) : null,
    reused: complete ? commands.reduce((n, item) => n + item.reused, 0) : null,
    commandMs: complete ? commands.reduce((n, item) => n + item.ms, 0) : null,
  }
}

function matchedReviews(rows: Row[], attempts: Row[]) {
  return rows.map((row) => {
    const raw = report(row)
    const attempt = attempts.find(
      (a) =>
        a['report_sha256'] === row['verification_sha256'] &&
        identity(a) === identity(row) &&
        a['requirement_version'] === row['requirement_version'],
    )
    if (!attempt) throw new Error('终审未关联验证尝试')
    return {
      at: row['reviewed_at'],
      verdict: row['verdict'],
      attempt: attempt['attempt_id'],
      digest: row['report_sha256'],
      kind: asRecord(raw['attribution'])?.['kind'] ?? null,
    }
  })
}

function committedFiles(commits: Row[]) {
  if (!commits.length) return null
  const paths = new Set<string>()
  for (const commit of commits) {
    const files: unknown = JSON.parse(String(commit['files_json']))
    if (
      !Array.isArray(files) ||
      !files.every((p: unknown): p is string => typeof p === 'string' && p !== '')
    )
      throw new Error('提交文件清单无效')
    for (const path of files) paths.add(path)
  }
  return [...paths].sort()
}

interface BaselineKey {
  readonly project: string
  readonly reqId: string
  readonly requirementVersion: number
  readonly planVersion: number
  readonly baselineCommit: string
  readonly snapshotCommit: string
}

function baselineKey(key: BaselineKey) {
  return [
    key.project,
    key.reqId,
    key.requirementVersion,
    key.planVersion,
    key.baselineCommit,
    key.snapshotCommit,
  ]
}

function baselineDigest(key: BaselineKey, at: string, payload: string) {
  return createHash('sha256')
    .update(JSON.stringify([...baselineKey(key), at, payload]))
    .digest('hex')
}

export function hasExecutionBaseline(db: DatabaseSync, key: BaselineKey) {
  return (
    db
      .prepare(
        `SELECT 1 FROM architecture_execution_baselines WHERE project=? AND req_id=?
 AND requirement_version=? AND plan_version=? AND baseline_commit=? AND snapshot_commit=?`,
      )
      .get(...baselineKey(key)) !== undefined
  )
}

export function recordExecutionBaseline(
  db: DatabaseSync,
  key: BaselineKey,
  at: string,
  measurement: object,
) {
  const payload = JSON.stringify(measurement)
  db.prepare(
    `INSERT INTO architecture_execution_baselines
 (project,req_id,requirement_version,plan_version,baseline_commit,snapshot_commit,measured_at,payload_json,digest)
 SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM requirements WHERE project=? AND req_id=?)
 ON CONFLICT DO NOTHING`,
  ).run(...baselineKey(key), at, payload, baselineDigest(key, at, payload), key.project, key.reqId)
}

function graphMetrics(raw: unknown) {
  if (!Array.isArray(raw) || !raw.length) return null
  const graph = new Map<string, string[]>()
  let edges = 0
  for (const item of raw) {
    const node = asRecord(item)
    const path = node?.['path']
    const targets = node?.['dependsOn']
    if (
      typeof path !== 'string' ||
      graph.has(path) ||
      !Array.isArray(targets) ||
      !targets.every((v: unknown): v is string => typeof v === 'string')
    )
      return null
    graph.set(path, targets)
    edges += targets.length
  }
  let reachablePairs = 0
  for (const path of graph.keys()) {
    const seen = new Set([path])
    for (const reached of seen) {
      const targets = graph.get(reached)
      if (!targets) return null
      for (const target of targets) seen.add(target)
    }
    reachablePairs += seen.size
  }
  return {
    modules: graph.size,
    edges,
    reachablePairs,
    propagationCost: reachablePairs / graph.size ** 2,
  }
}

function hex(raw: unknown) {
  return typeof raw === 'string' && /^[a-f0-9]{64}$/.test(raw) ? raw : null
}

function baselineData(key: BaselineKey, row: Row | undefined): Record<string, unknown> {
  if (!row) return { reason: 'baseline-not-captured' }
  const payload = String(row['payload_json'])
  if (baselineDigest(key, String(row['measured_at']), payload) !== row['digest'])
    return { reason: 'baseline-digest-mismatch' }
  return asRecord(JSON.parse(payload)) ?? { reason: 'invalid-baseline-graph' }
}

function baselineReading(key: BaselineKey, row: Row | undefined) {
  const data = baselineData(key, row)
  const policySha256 = hex(data['policySha256'])
  const checkerSha256 = hex(data['checkerSha256'])
  const measurementSha256 = hex(data['measurementSha256'])
  const readings =
    policySha256 !== null && checkerSha256 !== null && measurementSha256 !== null
      ? graphMetrics(data['graph'])
      : null
  return {
    ...key,
    measuredAt: row ? String(row['measured_at']) : null,
    policySha256,
    checkerSha256,
    measurementSha256,
    baselineTree: typeof data['baselineTree'] === 'string' ? data['baselineTree'] : null,
    snapshotTree: typeof data['snapshotTree'] === 'string' ? data['snapshotTree'] : null,
    status: readings ? 'measured' : 'unavailable',
    reason: readings
      ? null
      : typeof data['reason'] === 'string'
        ? data['reason']
        : 'invalid-baseline-graph',
    ...(readings ?? { modules: null, edges: null, reachablePairs: null, propagationCost: null }),
  }
}

export function candidateBaseline(
  db: DatabaseSync,
  project: string,
  candidate: CodeCandidateRecord,
) {
  const {
    requirementId: reqId,
    requirementVersion,
    planVersion,
    baselineCommit,
    snapshotCommit,
  } = candidate
  const key = { project, reqId, requirementVersion, planVersion, baselineCommit, snapshotCommit }
  const row = hasTable(db, 'architecture_execution_baselines')
    ? db
        .prepare(
          `SELECT * FROM architecture_execution_baselines WHERE project=? AND req_id=?
    AND requirement_version=? AND plan_version=? AND baseline_commit=? AND snapshot_commit=?
    AND julianday(measured_at)<=julianday(?)`,
        )
        .get(...baselineKey(key), candidate.createdAt)
    : undefined
  return { ...baselineReading(key, row), candidateIds: [candidate.candidateSha256] }
}

function hasTable(db: DatabaseSync, name: string) {
  return (
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name) !== undefined
  )
}

function baselineOf(req: Row, row: Row): BaselineKey {
  return {
    project: String(req['project']),
    reqId: String(req['req_id']),
    requirementVersion: Number(row['requirement_version']),
    planVersion: Number(row['plan_version']),
    baselineCommit: String(row['baseline_commit']),
    snapshotCommit: String(row['snapshot_commit']),
  }
}

function executionBaselines(
  db: DatabaseSync,
  req: Row,
  input: { records: Row[]; commits: Row[]; to: string | undefined },
) {
  const { records, commits, to } = input
  const measured = hasTable(db, 'architecture_execution_baselines')
    ? db
        .prepare(
          `SELECT * FROM architecture_execution_baselines WHERE project=? AND req_id=? AND (? IS NULL OR julianday(measured_at)<=julianday(?)) ORDER BY measured_at,plan_version`,
        )
        .all(String(req['project']), String(req['req_id']), to ?? null, to ?? null)
    : []
  const links = hasTable(db, 'requirement_task_candidate_links')
    ? db
        .prepare(
          `SELECT * FROM requirement_task_candidate_links WHERE req_id=? AND (? IS NULL OR julianday(created_at)<=julianday(?)) ORDER BY task_id`,
        )
        .all(String(req['req_id']), to ?? null, to ?? null)
    : []
  const keys = new Map<string, { key: BaselineKey; row?: Row; candidates: Set<string> }>()
  for (const row of measured) {
    const key = baselineOf(req, row)
    keys.set(JSON.stringify(baselineKey(key)), { key, row, candidates: new Set() })
  }
  for (const row of records) {
    const key = baselineOf(req, row)
    const id = JSON.stringify(baselineKey(key))
    const item = keys.get(id) ?? { key, candidates: new Set<string>() }
    item.candidates.add(String(row['candidate_sha256']))
    keys.set(id, item)
  }
  return [...keys.values()].map(({ key, row, candidates }) => {
    const matches = (item: Row) =>
      item['plan_version'] === key.planVersion && candidates.has(String(item['candidate_sha256']))
    const tasks = links.filter(
      (item) =>
        matches(item) &&
        item['requirement_version'] === key.requirementVersion &&
        item['baseline_commit'] === key.baselineCommit,
    )
    return {
      ...baselineReading(key, row),
      candidateIds: [...candidates],
      taskIds: [...new Set(tasks.map((t) => String(t['task_id'])))],
      commitShas: commits.filter(matches).map((c) => String(c['commit_sha'])),
    }
  })
}

function measureRequirement(db: DatabaseSync, req: Row, to?: string) {
  const id = String(req['req_id'])
  const select = (table: string, stamp: string, secondary = '') => {
    const order = 'julianday(' + stamp + ')' + secondary
    const query =
      'SELECT * FROM requirement_' +
      table +
      ' WHERE req_id=? AND (? IS NULL OR julianday(' +
      stamp +
      ')<=julianday(?)) ORDER BY ' +
      order
    return db.prepare(query).all(id, to ?? null, to ?? null)
  }
  const records = select('code_candidates', 'created_at', ',plan_version,candidate_version')
  const tasks = select('task_runs', 'updated_at', ',plan_version,task_id')
  const attempts = select('verification_attempts', 'verified_at', ',attempt_id')
  const reviews = matchedReviews(select('business_reviews', 'reviewed_at'), attempts)
  const commits = select('commits', 'committed_at')
  const builds = select('candidate_builds', 'built_at')
  const ids = new Set(records.map(identity))
  for (const row of [...attempts, ...commits, ...builds]) {
    if (!ids.has(identity(row))) throw new Error('缺少候选关联 ' + id)
  }
  const verification = attemptFacts(attempts)
  const files = committedFiles(commits)
  const first = records[0]
  return {
    id,
    project: String(req['project']),
    status: String(req['status']),
    createdAt: req['created_at'],
    baselines: executionBaselines(db, req, { records, commits, to }),
    tasks: tasks.map((t) => ({
      task: t['task_id'],
      plan: t['plan_version'],
      state: t['state'],
      seconds: t['executed_seconds'],
    })),
    taskCount: tasks.length,
    taskSeconds: tasks.length ? tasks.reduce((n, t) => n + Number(t['executed_seconds']), 0) : null,
    candidateRecords: records.length,
    candidates: ids.size,
    duplicateRecords: records.length - ids.size,
    candidateHistory: records.map((r) => ({
      plan: r['plan_version'],
      sha: r['candidate_sha256'],
      version: r['candidate_version'],
      at: r['created_at'],
    })),
    ...verification,
    amplification: ids.size ? attempts.length / ids.size : null,
    reviews,
    reviewBlocks: reviews.filter((r) => r.verdict === 'block').length,
    committed: commits.length > 0,
    files,
    firstCandidateCommitted: first
      ? commits.some((row) => identity(row) === identity(first))
      : null,
    commitHistory: commits.map((r) => ({
      at: r['committed_at'],
      commit: r['commit_sha'],
      candidate: r['candidate_sha256'],
    })),
    builds: builds.map((r) => ({
      at: r['built_at'],
      artifact: r['artifact_sha256'],
      candidate: r['candidate_sha256'],
    })),
    candidateLeadMs: delay(req['created_at'], first?.['created_at']),
    leadMs: delay(req['created_at'], commits[0]?.['committed_at']),
    buildLeadMs: delay(req['created_at'], builds[0]?.['built_at']),
  }
}

export function archivedDeliveryCosts(source: DatabaseSync) {
  return source
    .prepare('SELECT * FROM requirements ORDER BY project,req_id')
    .all()
    .map((req) => measureRequirement(source, req))
}

export function projectDeliveryCosts(
  db: DatabaseSync,
  project: string,
  range: { from: string | null; to: string },
) {
  const items = []
  const exclusions = []
  const requirements = db
    .prepare(
      `SELECT * FROM requirements WHERE project=?
 AND julianday(created_at) BETWEEN julianday(?) AND julianday(?) ORDER BY julianday(created_at) DESC,req_id`,
    )
    .all(project, range.from ?? '0001-01-01', range.to)
  for (const row of requirements) {
    try {
      items.push(measureRequirement(db, row, range.to))
    } catch (error) {
      exclusions.push({
        id: String(row['req_id']),
        reason: error instanceof Error ? error.message : 'invalid record',
      })
    }
  }
  return { items, exclusions, range }
}
