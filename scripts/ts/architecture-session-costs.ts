import { createHash } from 'node:crypto'
import { closeSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { asRecord } from '../../packages/forgeloop/src/domain/json.ts'

type Interval = { start: number; end: number }
type Row = ReturnType<ReturnType<DatabaseSync['prepare']>['all']>[number]

function child(dir: string, name: string) {
  if (!name || name === '.' || name === '..' || /[\\/:]/u.test(name) || name.includes('\0'))
    throw new Error('非法归档路径')
  const path = join(dir, name)
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true)
    throw new Error('拒绝归档符号链接')
  return path
}

function transcript(dir: string, raw: string) {
  const parts = raw.replaceAll('\\', '/').split('/projects/' + basename(dir) + '/')
  const suffix = parts[1]
  if (suffix === undefined || parts.length !== 2 || !suffix.endsWith('.jsonl')) return null
  const path = suffix.split('/').reduce(child, dir)
  if (lstatSync(path, { throwIfNoEntry: false })?.isFile() !== true) return null
  return readFileSync(path, 'utf8')
}

function union(intervals: Interval[]) {
  let total = 0
  let until = 0
  for (const { start, end } of intervals.sort((a, b) => a.start - b.start)) {
    total += Math.max(0, end - Math.max(until, start))
    until = Math.max(until, end)
  }
  return total
}

function natural(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function* uniqueEvents(text: string) {
  const seen = new Map<number, string>()
  let last = -1
  for (const line of text.split(/\r?\n/u)) {
    if (!line.trim()) continue
    const event = asRecord(JSON.parse(line))
    const seq = event?.['seq']
    const time = event?.['time']
    if (!event || !natural(seq) || !natural(time)) throw new Error('invalid-event')
    if (seen.get(seq) === line) continue
    if (seq !== seen.size || time < last) throw new Error('inconsistent-sequence')
    last = time
    seen.set(seq, line)
    const type = event['type']
    if (type !== 'assistant/message' && type !== 'turn/start' && type !== 'turn/end') continue
    yield { time, type, data: asRecord(event['data']) }
  }
}

function events(text: string) {
  const open = new Map<number, number>()
  const intervals: Interval[] = []
  let messages = 0
  let tokens = 0
  for (const { time, type, data } of uniqueEvents(text)) {
    const turn = data?.['turn']
    if (!natural(turn)) throw new Error('invalid-turn')
    if (type === 'turn/start') {
      if (open.has(turn)) throw new Error('duplicate-turn')
      open.set(turn, time)
    } else {
      const start = open.get(turn)
      if (start === undefined) throw new Error('missing-start')
      if (type === 'turn/end') {
        intervals.push({ start, end: time })
        open.delete(turn)
      } else {
        const count = asRecord(data?.['usage'])?.['totalTokens']
        if (!natural(count) || !natural(tokens + count)) throw new Error('missing-usage')
        messages++
        tokens += count
      }
    }
  }
  if (open.size || !messages) throw new Error('incomplete-transcript')
  return { messages, tokens, intervals }
}

function session(dir: string, row: Row) {
  const id = String(row['child_session_id'])
  const model = String(row['model'])
  const text = transcript(dir, String(row['transcript_path']))
  const sha256 = text === null ? null : createHash('sha256').update(text).digest('hex')
  const meta = { id, model, sha256 }
  if (text === null || text === '') return { ...meta, reason: 'missing-transcript', reading: null }
  if (typeof row['settled_at'] !== 'string' || !Number.isFinite(Date.parse(row['settled_at'])))
    return { ...meta, reason: 'unsettled-session', reading: null }
  try {
    return { ...meta, reason: null, reading: events(text) }
  } catch (error) {
    return {
      ...meta,
      reason: error instanceof SyntaxError ? 'invalid-json' : 'invalid-or-incomplete-events',
      reading: null,
    }
  }
}

const links = `WITH versions AS (
 SELECT req_id,child_session_id AS session_id,requirement_version FROM session_links WHERE requirement_version>0
 UNION SELECT req_id,session_id,requirement_version FROM requirement_dev_sessions
 UNION SELECT req_id,session_id,requirement_version FROM requirement_verification_attempts
 UNION SELECT req_id,session_id,requirement_version FROM requirement_plan_reviews
)
SELECT r.req_id,l.child_session_id,l.model,l.transcript_path,l.settled_at,
 CASE WHEN COUNT(DISTINCT v.requirement_version)=1 AND MIN(v.req_id)=r.req_id AND MAX(v.req_id)=r.req_id
 THEN MIN(v.requirement_version) ELSE 0 END AS version
 FROM requirements r LEFT JOIN session_links l ON l.req_id=r.req_id AND l.project=r.project
 LEFT JOIN versions v ON v.session_id=l.child_session_id AND v.requirement_version>0
 WHERE r.project=? GROUP BY r.req_id,l.child_session_id ORDER BY r.req_id,version,l.child_session_id`

function projectRows(dir: string) {
  const source = child(dir, 'records.sqlite')
  if (!lstatSync(source).isFile()) throw new Error('缺失只读记录库')
  for (const ext of ['-shm', '-wal', '-journal']) child(dir, 'records.sqlite' + ext)
  const db = new DatabaseSync(source, { readOnly: true })
  try {
    db.exec('PRAGMA trusted_schema=OFF; BEGIN')
    return db.prepare(links).all(basename(dir))
  } finally {
    db.close()
  }
}

function projectCosts(dir: string, runId: string) {
  const rows = projectRows(dir)
  const grouped = Map.groupBy(rows, (r) => JSON.stringify([r['req_id'], r['version']]))
  const seen = new Set<string>()
  return [...grouped.values()].map((group) => {
    const reqId = String(group[0]?.['req_id'])
    const requirementVersion = Number(group[0]?.['version'])
    const sessions = group.filter((r) => r['child_session_id'] !== null).map((r) => session(dir, r))
    for (const { sha256 } of sessions) {
      if (sha256 !== null && seen.has(sha256)) throw new Error('同一轨迹匹配多个会话')
      if (sha256 !== null) seen.add(sha256)
    }
    const readings = sessions.flatMap((s) => (s.reading ? [s.reading] : []))
    const observedTokens = readings.length ? readings.reduce((n, r) => n + r.tokens, 0) : null
    const observedTurnMs = readings.length ? union(readings.flatMap((r) => r.intervals)) : null
    const unresolved = rows.some((r) => r['req_id'] === reqId && r['version'] === 0)
    if (observedTokens !== null && !natural(observedTokens))
      throw new Error('用量合计超出安全整数范围')
    const complete = !unresolved && sessions.length > 0 && sessions.length === readings.length
    return {
      runId,
      project: basename(dir),
      reqId,
      requirementVersion,
      sessionCount: sessions.length,
      assistantMessages: readings.reduce((n, r) => n + r.messages, 0),
      observedTokens,
      observedTurnMs,
      registeredSessionTokens: complete ? observedTokens : null,
      registeredTurnMs: complete ? observedTurnMs : null,
      unresolvedVersion: unresolved,
      sessions,
    }
  })
}

function archive(root: string) {
  const base = child(root, 'real-self-evidence')
  const rows = []
  for (const part of ['records', 'successor-records']) {
    const area = child(base, part)
    if (!lstatSync(area, { throwIfNoEntry: false })) continue
    const projects = child(area, 'projects')
    for (const name of readdirSync(projects).sort()) {
      const dir = child(projects, name)
      if (lstatSync(dir).isDirectory()) rows.push(...projectCosts(dir, basename(root)))
    }
  }
  if (!rows.length) throw new Error('归档中没有可关联的需求')
  return rows
}

export function replaySessionCosts(destination: string, inputs: string[]) {
  if (!inputs.length || !destination) throw new Error('需要新的输出库和明确的归档运行目录')
  const output = join(realpathSync(dirname(destination)), basename(destination))
  const roots = [
    ...new Set(
      inputs.map((p) => {
        if (lstatSync(resolve(p)).isSymbolicLink()) throw new Error('拒绝归档目录符号链接')
        return realpathSync(p)
      }),
    ),
  ]
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    if (lstatSync(output + suffix, { throwIfNoEntry: false }))
      throw new Error('输出必须为全新的独立 SQLite')
  }
  if (new Set(roots.map((p) => basename(p))).size !== roots.length)
    throw new Error('归档运行身份重复')
  if (roots.some((root) => output === root || output.startsWith(root + sep)))
    throw new Error('输出必须在归档外部')
  const rows = roots.flatMap(archive)
  closeSync(openSync(output, 'wx', 0o600))
  const db = new DatabaseSync(output)
  try {
    db.exec(`BEGIN IMMEDIATE;
 CREATE TABLE architecture_session_costs(
 run_id TEXT NOT NULL,project TEXT NOT NULL,req_id TEXT NOT NULL,requirement_version INTEGER NOT NULL,
 payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),PRIMARY KEY(run_id,project,req_id,requirement_version))`)
    const insert = db.prepare('INSERT INTO architecture_session_costs VALUES(?,?,?,?,?)')
    for (const row of rows)
      insert.run(row.runId, row.project, row.reqId, row.requirementVersion, JSON.stringify(row))
    db.exec('COMMIT')
    return rows
  } finally {
    db.close()
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  const rows = replaySessionCosts(process.argv[2] ?? '', process.argv.slice(3))
  console.log(
    '需求版本记录',
    rows.length,
    '登记会话齐全',
    rows.filter((r) => r.registeredSessionTokens !== null).length,
  )
}
