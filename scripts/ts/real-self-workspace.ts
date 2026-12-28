import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  symlinkSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { isRecord } from './support/runtime.ts'

export type Row = Record<string, unknown>
export function prepareSelfWorkspace(source: string, project: string) {
  const cwd = realpathSync(project)
  const modules = join(dirname(cwd), 'node_modules')
  mkdirSync(modules)
  const names = new Set<string>()
  for (const root of [
    join(source, 'node_modules'),
    join(source, 'packages/forgeloop/node_modules'),
  ]) {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (names.has(entry.name) || (!entry.isDirectory() && !entry.isSymbolicLink())) continue
      symlinkSync(join(root, entry.name), join(modules, entry.name), 'junction')
      names.add(entry.name)
    }
  }
  return { cwd, modules }
}

function parse(value: unknown): Row | undefined {
  if (isRecord(value)) return value
  if (typeof value !== 'string') return
  try {
    const parsed: unknown = JSON.parse(value)
    return isRecord(parsed) ? parsed : undefined
  } catch {
    return
  }
}

export function currentVerification(db: DatabaseSync, reqId: string): Row | undefined {
  const row = db
    .prepare(
      `SELECT a.*, c.candidate_version
           FROM (SELECT * FROM requirement_code_candidates WHERE req_id = ?
                 ORDER BY plan_version DESC, candidate_version DESC LIMIT 1) c
           JOIN requirement_verification_attempts a
             ON a.req_id = c.req_id AND a.plan_version = c.plan_version
            AND a.candidate_sha256 = c.candidate_sha256
            AND a.requirement_version = c.requirement_version
          ORDER BY a.attempt_number DESC LIMIT 1`,
    )
    .get(reqId)
  if (!row || parse(row['report_json'])?.['candidateVersion'] !== row['candidate_version']) return
  return row
}

function reportDigestMatches(row: Row | undefined): boolean {
  const path = row?.['report_path']
  const sha = row?.['report_sha256']
  if (typeof path !== 'string' || path === '' || typeof sha !== 'string' || sha === '') return false
  if (!existsSync(path)) return false
  try {
    return createHash('sha256').update(readFileSync(path)).digest('hex') === sha
  } catch {
    return false
  }
}

function rowFor(
  db: DatabaseSync,
  sql: string,
  params: readonly (string | number)[],
): Row | undefined {
  const row = db.prepare(sql).get(...params)
  return isRecord(row) ? row : undefined
}

function candidateShaFor(
  db: DatabaseSync,
  reqId: string,
  planVersion: number,
  requirementVersion: number,
): string | undefined {
  const candidate = rowFor(
    db,
    `SELECT plan_version, candidate_sha256, requirement_version FROM requirement_code_candidates
     WHERE req_id = ? ORDER BY plan_version DESC, candidate_version DESC LIMIT 1`,
    [reqId],
  )
  if (
    candidate === undefined ||
    candidate['plan_version'] !== planVersion ||
    candidate['requirement_version'] !== requirementVersion
  ) {
    return undefined
  }
  const sha = candidate['candidate_sha256']
  return typeof sha === 'string' && /^[a-f0-9]{64}$/u.test(sha) ? sha : undefined
}

interface CandidateKey {
  readonly reqId: string
  readonly planVersion: number
  readonly candidateSha256: string
  readonly requirementVersion: number
}

function verificationRowFor(db: DatabaseSync, key: CandidateKey): Row | undefined {
  const row = rowFor(
    db,
    `SELECT verdict, report_path, report_sha256 FROM requirement_verifications
     WHERE req_id = ? AND plan_version = ? AND candidate_sha256 = ? AND requirement_version = ?`,
    [key.reqId, key.planVersion, key.candidateSha256, key.requirementVersion],
  )
  return row !== undefined && reportDigestMatches(row) ? row : undefined
}

function reviewRowFor(
  db: DatabaseSync,
  key: CandidateKey,
  verificationSha256: string,
): Row | undefined {
  const row = rowFor(
    db,
    `SELECT * FROM requirement_business_reviews
     WHERE req_id = ? AND plan_version = ? AND candidate_sha256 = ?
       AND requirement_version = ? AND verification_sha256 = ?`,
    [key.reqId, key.planVersion, key.candidateSha256, key.requirementVersion, verificationSha256],
  )
  return row !== undefined && reportDigestMatches(row) ? row : undefined
}

function artifactIntent(db: DatabaseSync, reqId: string, build: Row | undefined): Row | undefined {
  const artifactSha256 =
    build !== undefined && typeof build['artifact_sha256'] === 'string'
      ? build['artifact_sha256']
      : ''
  if (artifactSha256 === '') return undefined
  return rowFor(
    db,
    `SELECT * FROM deployment_intents
     WHERE requirement_id = ? AND artifact_sha256 = ?
     ORDER BY created_at DESC LIMIT 1`,
    [reqId, artifactSha256],
  )
}

export interface CandidateEvidence {
  readonly candidateSha256: string
  readonly verificationReportSha256: string
  readonly review?: Row | undefined
  readonly commit?: Row | undefined
  readonly build?: Row | undefined
  readonly intent?: Row | undefined
  readonly handoff?: Row | undefined
}

/** 只返回当前方案/需求版本下最新候选、且报告摘要仍可核对的记录。 */
export function currentCandidateEvidence(
  db: DatabaseSync,
  reqId: string,
  planVersion: number,
  requirementVersion: number,
): CandidateEvidence | undefined {
  const candidateSha256 = candidateShaFor(db, reqId, planVersion, requirementVersion)
  if (candidateSha256 === undefined) return undefined
  const key: CandidateKey = { reqId, planVersion, candidateSha256, requirementVersion }
  const verification = verificationRowFor(db, key)
  if (verification === undefined) return { candidateSha256, verificationReportSha256: '' }
  const verificationReportSha256 =
    typeof verification['report_sha256'] === 'string' ? verification['report_sha256'] : ''
  const review =
    verification['verdict'] === 'pass' ? reviewRowFor(db, key, verificationReportSha256) : undefined
  const commit = rowFor(
    db,
    `SELECT * FROM requirement_commits
     WHERE req_id = ? AND plan_version = ? AND candidate_sha256 = ?`,
    [reqId, planVersion, candidateSha256],
  )
  const build = rowFor(
    db,
    `SELECT * FROM requirement_candidate_builds
     WHERE req_id = ? AND plan_version = ? AND candidate_sha256 = ? AND verification_sha256 = ?`,
    [reqId, planVersion, candidateSha256, verificationReportSha256],
  )
  const intent = artifactIntent(db, reqId, build)
  const handoff = rowFor(
    db,
    `SELECT * FROM delivery_handoffs
     WHERE req_id = ? AND candidate_sha256 = ?
     ORDER BY updated_at DESC LIMIT 1`,
    [reqId, candidateSha256],
  )
  return {
    candidateSha256,
    verificationReportSha256,
    ...(review === undefined ? {} : { review }),
    ...(commit === undefined ? {} : { commit }),
    ...(build === undefined ? {} : { build }),
    ...(intent === undefined ? {} : { intent }),
    ...(handoff === undefined ? {} : { handoff }),
  }
}

function workspaceDenied(message: Row): boolean {
  const content = message['content']
  return (
    Array.isArray(content) &&
    content.some(
      (block: unknown) =>
        isRecord(block) &&
        block['type'] === 'text' &&
        typeof block['text'] === 'string' &&
        block['text'].split('\n', 1)[0] === '当前会话没有绑定 DSH 工作区；ForgeLoop 不跨工作区读写',
    )
  )
}

function checkId(data: Row, reqId: string, attemptId: string) {
  const args = parse(data['arguments'])
  const id = data['callId']
  if (
    typeof id === 'string' &&
    id !== '' &&
    args?.['req_id'] === reqId &&
    args['attempt_id'] === attemptId
  )
    return id
  return undefined
}

function refusedChecks(text: string, reqId: string, attemptId: string): boolean {
  const calls = new Set<string>()
  const denied = new Set<string>()
  for (const line of text.split('\n')) {
    const event = parse(line)
    const data = event?.['data']
    if (!isRecord(data)) continue
    if (event?.['type'] === 'tool/call' && data['name'] === 'forgeloop_run_verification_check') {
      const id = checkId(data, reqId, attemptId)
      if (id !== undefined) calls.add(id)
    }
    if (event?.['type'] === 'tool/result' && isRecord(data['message'])) {
      const message = data['message']
      const id = message['toolCallId']
      if (typeof id === 'string' && calls.has(id) && workspaceDenied(message)) denied.add(id)
    }
  }
  return calls.size > 0 && denied.size === calls.size
}

function failedAttempt(row: Row, reqId: string) {
  const report = parse(row['report_json'])
  if (
    !report ||
    report['kind'] !== 'verification' ||
    report['reqId'] !== reqId ||
    report['verdict'] !== 'block' ||
    report['failureKind'] !== 'test_error'
  )
    return
  if (
    report['planVersion'] !== row['plan_version'] ||
    report['candidateSha256'] !== row['candidate_sha256']
  )
    return
  if (
    report['candidateVersion'] !== row['candidate_version'] ||
    report['attemptId'] !== row['attempt_id'] ||
    report['attemptNumber'] !== row['attempt_number']
  )
    return
  if (!Array.isArray(report['commands']) || report['commands'].length !== 0) return
  return report
}

export function workspaceRefusal(dbPath: string, reqId: string, row: Row | undefined): boolean {
  if (!row || row['req_id'] !== reqId || row['verdict'] !== 'block') return false
  const report = failedAttempt(row, reqId)
  const attempt = report?.['attemptNumber']
  const attemptId = report?.['attemptId']
  const sha = row['candidate_sha256']
  if (
    typeof sha !== 'string' ||
    !/^[a-f0-9]{64}$/u.test(sha) ||
    typeof attempt !== 'number' ||
    typeof attemptId !== 'string' ||
    !attemptId
  )
    return false
  const dir = join(
    dirname(dbPath),
    'verifications',
    reqId,
    'v' + String(row['plan_version']),
    sha.slice(0, 16),
    'attempt-' + attempt,
  )
  if (row['evidence_dir'] !== dir) return false
  try {
    return refusedChecks(
      readFileSync(join(dir, 'verification-execution-retry.jsonl'), 'utf8'),
      reqId,
      attemptId,
    )
  } catch {
    return false
  }
}

/** 依赖复用仓库现有的 node_modules，不复制记录、缓存或构建产物。 */
export function linkDependencies(source: string, project: string): void {
  const link = join(project, 'node_modules')
  if (existsSync(link)) return
  const target = join(source, 'node_modules')
  if (!existsSync(target)) throw new Error(`仓库依赖不存在：${target}`)
  if (process.platform === 'win32') {
    const command = `mklink /J "${link}" "${target}"`
    const result = spawnSync(process.env['ComSpec'] ?? 'cmd.exe', ['/d', '/s', '/c', command], {
      encoding: 'utf8',
      windowsVerbatimArguments: true,
    })
    if (result.status !== 0) {
      throw new Error(
        `建立 node_modules junction 失败（${command}）：${result.stderr || result.stdout || '无输出'}`,
      )
    }
  } else {
    symlinkSync(target, link, 'dir')
  }
  if (!existsSync(link)) throw new Error(`node_modules 链接没有建立：${link}`)
}
