import { DatabaseSync } from 'node:sqlite'
import { isRecord } from './support/runtime.ts'
import { existsSync, copyFileSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'

const SOURCE =
  '需求来源：FL-001，packages/forgeloop/src/runtime/coordinator.ts 看门狗收口说明缺少最后进展信息。'

export const REQUIREMENT = [
  '在看门狗收口挂起请求时，把“最后一次可观测进展时间”写进请求与动作的收口说明',
  SOURCE,
  '',
  '背景：协调器现在能判定“无进展”并收口动作与请求，但收口说明只写了动作心跳早于哪个截止时间，',
  '没有记录该请求最后一次真正有进展的时刻，也没有说明是“从未有过进展”还是“进展后停滞”。',
  '排查时无法区分这两种情况，也无法回看模型最后动作的时间点。',
  '',
  '要求：',
  '1. 收口说明必须包含最后一次可观测进展的时间（ISO 8601）；从未有过进展时写明“无进展记录”。',
  '2. 说明中必须写明本次停滞阈值与该阈值来源（配置的每回合上限 + 宽限）。',
  '3. 收口行为不变：动作、请求、研发会话租约与取消信号仍按同一规则处理，迟到结果仍被拒绝。',
  '4. 新增行为测试覆盖“有进展后停滞”和“从未有进展”两种收口说明。',
  '',
  '允许修改的文件（仅限）：',
  '- packages/forgeloop/src/runtime/coordinator.ts',
  '- packages/forgeloop/tests/coordinator-stall.test.ts',
  '',
  '非目标：不改状态机、不改记录表结构、不改看门狗阈值判定逻辑。',
  '',
  '验收标准：',
  '- 有进展后停滞时，收口说明包含最后进展时间；从未有进展时写明“无进展记录”。',
  '- 现有协调器与看门狗相关测试通过。',
  '- TypeScript 类型检查通过。',
  '',
  '测试命令：node scripts/m1-check.mjs',
  '提交者：脚本 Agent（m1-self-e2e）；不是 owner 批准，也不代表所有者验收。',
].join('\n')

export const REQUIREMENT_DOC = [
  '# M1-2 真实自身需求基线：看门狗收口说明中的最后进展时间',
  '',
  `- ${SOURCE}`,
  '- 提交者：脚本 Agent（m1-self-e2e）。本文不是 owner 批准，也不代表所有者验收。',
  '- 生成方式：由 scripts/ts/real-self-e2e.ts 写入并随现场基线提交；提交给 ForgeLoop 的原文与下方完全一致。',
  '',
  '## 需求原文',
  '',
  REQUIREMENT,
  '',
].join('\n')

export function checkSelfRequirement(text: string) {
  return { source: text.split('\n').includes(SOURCE), exact: text === REQUIREMENT }
}

/** 验证阶段拒绝类别是运行时固定文案，属于可公开诊断；其余模型文本不进入报告。 */
const VERIFICATION_REFUSAL_CATEGORIES: ReadonlySet<string> = new Set([
  '会话或验证尝试不匹配',
  '命令不在方案中',
  '提交门命令禁止执行',
])

/**
 * 把失败原因收敛成可公开的分类，未知文本一律记为“未分类失败”，避免把路径、
 * 提示词与模型输出带进上传工件。
 */
export function safeDiagnostic(reason: string): string {
  const selfCheck =
    /已尝试多次仍未通过自验，(末轮(?:研发回合未完成|未产生改动|读取工作区状态失败|候选改动为空|自验无退出码|自验退出码 -?[0-9]{1,10}))；现场保留，等待自动重试$/u.exec(
      reason,
    )
  if (selfCheck?.[1] !== undefined) return selfCheck[1]
  if (reason.includes('测试 Agent 没有通过工具执行方案中的命令')) {
    const refused = /本轮工具拒绝：([^；\n]*)/u.exec(reason)?.[1] ?? ''
    const categories = refused
      .split('、')
      .map((item) => item.trim())
      .filter((item) => VERIFICATION_REFUSAL_CATEGORIES.has(item))
    return categories.length > 0
      ? `独立验证未执行方案命令（工具拒绝：${categories.join('、')}）`
      : '独立验证未执行方案命令'
  }
  return stageFailure(reason)
}

function submissionFailure(reason: string): string | undefined {
  const submission =
    /^执行失败：需求提交失败：(authentication|rate_limit|upstream|network|timeout|process|tool_unobserved|id_missing)$/u.exec(
      reason,
    )
  if (submission) return '需求提交失败：' + submission[1]
  if (reason.startsWith('执行失败：协调宿主没有可消费的租户：注册工作区')) return '工作区注册失败'
  if (reason.startsWith('执行失败：协调宿主没有可消费的租户：工作区')) return '租户建库失败'

  return undefined
}
function stageFailure(reason: string): string {
  const early = submissionFailure(reason)
  if (early !== undefined) return early
  if (reason.includes('等待需求到 verified 超时')) return '等待交付超时'
  if (reason.includes('独立测试 Agent 超时') || reason.includes('测试命令超时'))
    return '独立测试超时'
  if (reason.includes('业务终审 Agent 超时')) return '业务终审超时'
  if (reason.includes('独立测试阻断')) {
    const kind = /独立测试阻断（([^，）]+)[，）]/u.exec(reason)?.[1]
    const label = kind === '实现缺陷' ? 'implementation_defect' : kind
    return label !== undefined && failureKinds.has(label)
      ? `独立验证阻断（${label}）`
      : '独立验证阻断'
  }
  if (reason.startsWith('测试未通过（test_error）：')) return '独立验证报错（test_error）'
  if (reason.includes('独立验证未通过')) return '独立验证未通过'
  if (reason.includes('业务终审未通过')) return '业务终审未通过'
  return '未分类失败'
}

export function publicSelfReport(summary: Record<string, unknown>) {
  const reqId = summary['reqId']
  const failures = summary['failures']
  const values = summary['values']
  const rounds = summary['verificationRounds']
  const safeRounds = Array.isArray(rounds)
    ? rounds.slice(-MAX_VERIFICATION_DIAGNOSTIC_ROUNDS).flatMap(publicRound)
    : []
  const hashes = publicHashes(values)
  return {
    mode: 'real-self-e2e',
    ...(safeRounds.length ? { verificationRounds: safeRounds } : {}),
    ...(summary['intentState'] === 'verified' ? { intentState: 'verified' } : {}),
    ...(Object.keys(hashes).length ? { values: hashes } : {}),
    ...(typeof reqId === 'string' && /^req-[0-9]{14}-[a-f0-9]{6}$/u.test(reqId) ? { reqId } : {}),
    failures: Array.isArray(failures)
      ? failures.map((item: unknown) => safeDiagnostic(typeof item === 'string' ? item : ''))
      : ['未分类失败'],
  }
}

const SKIPPED_DIRECTORIES = new Set(['node_modules', '.git', 'dist', 'coverage'])

const EVIDENCE_PRIORITY: readonly RegExp[] = [
  /verification-execution[^/\\]*\.jsonl$/u,
  /verification-plan[^/\\]*\.jsonl$/u,
  /dev\.jsonl$/u,
  /records\.sqlite$/u,
  /[^/\\]*\.jsonl$/u,
]

export const EVIDENCE_ARCHIVE_LIMIT_BYTES = 24 * 1024 * 1024
const EVIDENCE_MAX_FILE_BYTES = 8 * 1024 * 1024
const EVIDENCE_MAX_SQLITE_BYTES = 16 * 1024 * 1024

export interface EvidenceArchiveSelection {
  readonly files: readonly string[]
  readonly skipped: readonly string[]
  readonly bytes: number
}

function listEvidenceFiles(root: string, current: string, out: string[]): void {
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    if (SKIPPED_DIRECTORIES.has(entry.name)) continue
    const path = join(current, entry.name)
    if (entry.isDirectory()) listEvidenceFiles(root, path, out)
    else if (entry.isFile()) out.push(relative(root, path))
  }
}

/**
 * 从失败现场里挑出可核对的最小证据集合：先取验证与研发轨迹，再取记录库；
 * 超过单文件或总量上限的文件记入 skipped，不静默截断内容。
 */
export function selectEvidenceFiles(
  root: string,
  limitBytes = EVIDENCE_ARCHIVE_LIMIT_BYTES,
): EvidenceArchiveSelection {
  const found: string[] = []
  listEvidenceFiles(root, root, found)
  const ranked = found
    .map((file) => {
      const rank = EVIDENCE_PRIORITY.findIndex((pattern) => pattern.test(file))
      return { file, rank: rank < 0 ? EVIDENCE_PRIORITY.length : rank }
    })
    .sort((left, right) => left.rank - right.rank || left.file.localeCompare(right.file))
  const files: string[] = []
  const skipped: string[] = []
  let bytes = 0
  for (const item of ranked) {
    const size = statSync(join(root, item.file)).size
    const cap = /records\.sqlite$/u.test(item.file)
      ? EVIDENCE_MAX_SQLITE_BYTES
      : EVIDENCE_MAX_FILE_BYTES
    if (size > cap || bytes + size > limitBytes) {
      skipped.push(item.file)
      continue
    }
    files.push(item.file)
    bytes += size
  }
  return { files, skipped, bytes }
}

export function copyEvidence(input: {
  readonly root: string
  readonly targetDir: string
  readonly files: readonly string[]
}): readonly string[] {
  const copied: string[] = []
  for (const file of input.files) {
    const target = join(input.targetDir, file)
    mkdirSync(dirname(target), { recursive: true })
    copyFileSync(join(input.root, file), target)
    copied.push(file)
  }
  return copied
}

export const MAX_VERIFICATION_DIAGNOSTIC_ROUNDS = 20
const failureKinds = new Set([
  'implementation_defect',
  'test_error',
  'environment_error',
  'insufficient_evidence',
  'requirement_dispute',
  'undetermined',
  'timeout',
])
type Diagnostic = Record<string, unknown>
function digest(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value)
}
function bounded(value: unknown, max: number, min = 0): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
}
function publicRound(value: unknown): Diagnostic[] {
  if (!isRecord(value)) return []
  const {
    candidateVersion,
    attemptNumber,
    candidateSha256,
    verdict,
    failureKind,
    reportSha256,
    commandCount,
    exitCodes,
    timedOutCommands,
  } = value
  if (
    !bounded(attemptNumber, 1_000_000, 1) ||
    !digest(candidateSha256) ||
    (verdict !== 'block' && verdict !== 'pass')
  )
    return []
  const result: Diagnostic = { attemptNumber, candidateSha256, verdict }
  if (candidateVersion === undefined) return [result]
  if (!bounded(candidateVersion, 1_000_000, 1)) return []
  result['candidateVersion'] = candidateVersion
  if (typeof failureKind === 'string' && failureKinds.has(failureKind))
    result['failureKind'] = failureKind
  if (digest(reportSha256)) result['reportSha256'] = reportSha256
  if (
    bounded(commandCount, 30) &&
    Array.isArray(exitCodes) &&
    exitCodes.length <= commandCount &&
    bounded(timedOutCommands, commandCount)
  ) {
    result['commandCount'] = commandCount
    result['exitCodes'] = exitCodes.map((code: unknown) => (bounded(code, 255, -255) ? code : null))
    result['timedOutCommands'] = timedOutCommands
  }
  return [result]
}

function parseReport(text: unknown): Diagnostic | undefined {
  if (typeof text !== 'string') return
  try {
    const value: unknown = JSON.parse(text)
    return isRecord(value) ? value : undefined
  } catch {
    return
  }
}

function matchesAttempt(report: Diagnostic, row: Diagnostic, base: Diagnostic): boolean {
  if (report['kind'] !== 'verification') return false
  if (row['req_id'] !== undefined && report['reqId'] !== row['req_id']) return false
  if (row['plan_version'] !== undefined && report['planVersion'] !== row['plan_version'])
    return false
  return Object.entries(base).every(([key, value]) => report[key] === value)
}

export function sanitizeVerificationRounds(rows: readonly Diagnostic[]): Diagnostic[] {
  return rows.slice(-MAX_VERIFICATION_DIAGNOSTIC_ROUNDS).flatMap((row) => {
    const base = {
      candidateVersion: row['candidate_version'] ?? row['reported_version'],
      candidateSha256: row['candidate_sha256'],
      attemptNumber: row['attempt_number'],
      verdict: row['verdict'],
    }
    const report = parseReport(row['report_json'])
    if (report && !matchesAttempt(report, row, base)) {
      return publicRound({ ...base, candidateVersion: row['candidate_version'] ?? undefined })
    }
    const diagnostic: Diagnostic = {
      ...base,
      failureKind: row['failure_kind'],
      reportSha256: row['report_sha256'],
    }
    const commands = report?.['commands']
    if (Array.isArray(commands) && commands.length <= 30 && commands.every(isRecord)) {
      diagnostic['commandCount'] = commands.length
      diagnostic['exitCodes'] = commands.map((command) => command['exitCode'])
      if (commands.every((command) => typeof command['timedOut'] === 'boolean')) {
        const timeouts = commands.filter((command) => command['timedOut'] === true).length
        diagnostic['timedOutCommands'] = timeouts
        if (timeouts > 0) diagnostic['failureKind'] = 'timeout'
      }
    }
    return publicRound(diagnostic)
  })
}

export function readVerificationRounds(db: DatabaseSync, reqId: string): Diagnostic[] {
  const rows = db
    .prepare(
      `SELECT a.req_id, a.plan_version, a.candidate_sha256, a.attempt_number, a.verdict,
              a.failure_kind, a.report_sha256, a.report_json,
              (SELECT CASE WHEN COUNT(*) = 1 THEN MIN(c.candidate_version) END
                 FROM requirement_code_candidates c
                WHERE c.req_id = a.req_id AND c.plan_version = a.plan_version
                  AND c.candidate_sha256 = a.candidate_sha256) AS candidate_version,
              (SELECT c.candidate_version FROM requirement_code_candidates c
                WHERE c.req_id = a.req_id AND c.plan_version = a.plan_version
                  AND c.candidate_sha256 = a.candidate_sha256
                  AND c.candidate_version = CASE WHEN json_valid(a.report_json)
                    THEN json_extract(a.report_json, '$.candidateVersion') END) AS reported_version
         FROM requirement_verification_attempts a
        WHERE a.req_id = ?
        ORDER BY a.verified_at DESC, a.rowid DESC LIMIT ?`,
    )
    .all(reqId, MAX_VERIFICATION_DIAGNOSTIC_ROUNDS)
  return sanitizeVerificationRounds(rows.reverse())
}

function publicHashes(values: unknown) {
  const hashes: Record<string, string> = {}
  if (values !== null && typeof values === 'object') {
    for (const [key, value] of Object.entries(values)) {
      if (typeof value !== 'string') continue
      if (key === 'commitSha' && /^[a-f0-9]{40}$/u.test(value)) hashes[key] = value
      if (
        ['candidateSha256', 'buildSha', 'moduleShaInTarball'].includes(key) &&
        /^[a-f0-9]{64}$/u.test(value)
      )
        hashes[key] = value
    }
  }
  return hashes
}

export function collectVerificationRounds(summary: Diagnostic, dbPath: string): void {
  const reqId = summary['reqId']
  if (typeof reqId === 'string' && existsSync(dbPath)) {
    try {
      const db = new DatabaseSync(dbPath, { readOnly: true })
      try {
        summary['verificationRounds'] = readVerificationRounds(db, reqId)
      } finally {
        db.close()
      }
    } catch {
      console.error('无法读取验证轮次，诊断证据缺失')
    }
  }
}

function failureHint(text: string) {
  if (/ETIMEDOUT|timeout|timed out/i.test(text)) return 'timeout'
  if (/\b(?:401|403)\b|unauthorized|invalid api key/i.test(text)) return 'authentication'
  if (/\b429\b|rate limit/i.test(text)) return 'rate_limit'
  if (/\b5\d\d\b/.test(text)) return 'upstream'
  if (/ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed|connection error/i.test(text))
    return 'network'
  return undefined
}

export function submissionDiagnostic(result: {
  status: number | null
  stdout: string | null
  stderr: string | null
  signal: string | null
  error?: NodeJS.ErrnoException
}) {
  const output = result.stdout ?? ''
  const toolObserved = output.includes('"tool":"forgeloop_submit_requirement"')
  const idObserved = /req-\d{14}-[a-z0-9]{6}/i.test(output)
  const hint = failureHint([result.error?.code, result.stderr, output].join('\n'))
  let kind = 'receipt'
  if (result.status !== 0 || result.error) kind = hint ?? 'process'
  else if (!toolObserved) kind = hint ?? 'tool_unobserved'
  else if (!idObserved) kind = hint ?? 'id_missing'
  return {
    kind,
    exitCode: result.status,
    signalled: result.signal !== null,
    toolObserved,
    idObserved,
  }
}
