import { createHash } from 'node:crypto'
import { DatabaseSync, type SQLOutputValue } from 'node:sqlite'
import { resolve } from 'node:path'
import { asRecord } from '../../packages/forgeloop/src/domain/json.ts'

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
  const complete = facts.length > 0 && facts.every((f) => f.commands !== null)
  return {
    verification: facts,
    attempts: facts.length,
    firstVerification: facts[0]?.verdict ?? null,
    blockedAttempts: facts.filter((a) => a.verdict === 'block').length,
    executed: complete ? facts.reduce((n, a) => n + (a.commands?.executed ?? 0), 0) : null,
    reused: complete ? facts.reduce((n, a) => n + (a.commands?.reused ?? 0), 0) : null,
    commandMs: complete ? facts.reduce((n, a) => n + (a.commands?.ms ?? 0), 0) : null,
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

function measureRequirement(db: DatabaseSync, req: Row) {
  const id = String(req['req_id'])
  const select = (table: string, order: string) =>
    db.prepare('SELECT * FROM requirement_' + table + ' WHERE req_id=? ORDER BY ' + order).all(id)
  const records = select('code_candidates', 'julianday(created_at),plan_version,candidate_version')
  const tasks = select('task_runs', 'plan_version,task_id')
  const attempts = select('verification_attempts', 'julianday(verified_at),attempt_id')
  const reviews = matchedReviews(select('business_reviews', 'julianday(reviewed_at)'), attempts)
  const commits = select('commits', 'julianday(committed_at)')
  const builds = select('candidate_builds', 'julianday(built_at)')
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

export function replayDelivery(source: DatabaseSync, output: DatabaseSync, run: string) {
  if (!run.trim() || source === output) throw new Error('需要独立的回放库和运行身份')
  source.exec('BEGIN')
  try {
    const rows = source
      .prepare('SELECT * FROM requirements ORDER BY project,req_id')
      .all()
      .map((req) => measureRequirement(source, req))
    output.exec('BEGIN IMMEDIATE')
    try {
      output.exec(`CREATE TABLE IF NOT EXISTS architecture_delivery_replay (
 run_id TEXT NOT NULL,project TEXT NOT NULL,req_id TEXT NOT NULL,payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
 PRIMARY KEY(run_id,project,req_id))`)
      const insert = output.prepare(
        'INSERT INTO architecture_delivery_replay VALUES(?,?,?,?) ON CONFLICT(run_id,project,req_id) DO UPDATE SET payload_json=excluded.payload_json',
      )
      for (const row of rows) insert.run(run, row.project, row.id, JSON.stringify(row))
      output.exec('COMMIT')
      return rows
    } catch (error) {
      output.exec('ROLLBACK')
      throw error
    }
  } finally {
    source.exec('ROLLBACK')
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  const [run = '', source = '', dest = ''] = process.argv.slice(2)
  if (!source || !dest || !run || resolve(source) === resolve(dest))
    throw new Error('需要运行标识、只读归档库和独立的目标 SQLite')
  const input = new DatabaseSync(source, { readOnly: true })
  try {
    const output = new DatabaseSync(dest)
    try {
      const rows = replayDelivery(input, output, run)
      console.log(run, rows.length)
    } finally {
      output.close()
    }
  } finally {
    input.close()
  }
}
