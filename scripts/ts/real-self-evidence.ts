import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  statfsSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'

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

export function parseStringArray(json: string): string[] {
  try {
    const value: unknown = JSON.parse(json)
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === 'string')
      : []
  } catch {
    return []
  }
}

export function checkSelfRequirement(text: string) {
  return { source: text.split('\n').includes(SOURCE), exact: text === REQUIREMENT }
}

/** 验证阶段拒绝类别是运行时固定文案，属于可公开诊断；其余模型文本不进入报告。 */
const VERIFICATION_REFUSAL_CATEGORIES: ReadonlySet<string> = new Set([
  '会话或验证尝试不匹配',
  '命令不在方案中',
  '提交门命令禁止执行',
])

const CHECK_TOOL_NAME = 'forgeloop_run_verification_check'

/**
 * 从 block detail 里还原可公开的工具活动：只接受固定句式与方案 label（字符集、
 * 长度与条数受限），其他文本一律丢弃，因此可以随脱敏报告上传。
 */
export function sanitizedToolActivity(reason: string): string {
  const parts: string[] = []
  if (reason.includes('本轮没有调用任何工具')) {
    parts.push('本轮没有调用任何工具')
  } else {
    const other = /本轮调用了 (\d{1,3}) 次其他工具/u.exec(reason)
    if (other?.[1] !== undefined) parts.push(`本轮调用 ${other[1]} 次其他工具`)
    const calls = new RegExp(`本轮调用 ${CHECK_TOOL_NAME} (\\d{1,3}) 次`, 'u').exec(reason)
    if (calls?.[1] !== undefined) parts.push(`检查工具调用 ${calls[1]} 次`)
  }
  const missingId = /其中 (\d{1,3}) 次缺少 req_id/u.exec(reason)
  if (missingId?.[1] !== undefined) parts.push(`${missingId[1]} 次缺少 req_id`)
  const labels = /尝试的 label：([a-z0-9-]{1,64}(?:、[a-z0-9-]{1,64}){0,7})/u.exec(reason)
  if (labels?.[1] !== undefined) parts.push(`尝试的 label：${labels[1]}`)
  const notExecuted = /其中 (\d{1,3}) 个 label 未在方案中执行/u.exec(reason)
  if (notExecuted?.[1] !== undefined) parts.push(`其中 ${notExecuted[1]} 个 label 未在方案中执行`)
  return parts.join('；')
}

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
  const stage = stageFailure(reason)
  if (stage !== undefined) return stage
  if (reason.includes('测试 Agent 没有通过工具执行方案中的命令')) {
    const refused = /本轮工具拒绝：([^；\n]*)/u.exec(reason)?.[1] ?? ''
    const categories = refused
      .split('、')
      .map((item) => item.trim())
      .filter((item) => VERIFICATION_REFUSAL_CATEGORIES.has(item))
    const activity = sanitizedToolActivity(reason)
    const base =
      categories.length > 0
        ? `独立验证未执行方案命令（工具拒绝：${categories.join('、')}）`
        : '独立验证未执行方案命令'
    return activity === '' ? base : `${base}；${activity}`
  }
  if (reason.startsWith('测试未通过（test_error）：')) return '独立验证报错（test_error）'
  if (reason.includes('独立验证未通过')) return '独立验证未通过'
  if (reason.includes('业务终审未通过')) return '业务终审未通过'
  return '未分类失败'
}

function stageFailure(reason: string): string | undefined {
  const submission =
    /需求提交失败：(authentication|rate_limit|upstream|network|timeout|process|tool_unobserved|id_missing)$/u.exec(
      reason,
    )
  if (submission?.[1] !== undefined) return `需求提交失败：${submission[1]}`
  if (reason.includes('协调宿主没有可消费的租户：注册工作区')) return '工作区注册失败'
  if (reason.includes('协调宿主没有可消费的租户：工作区')) return '租户建库失败'
  return undefined
}

export function publicSelfReport(summary: Record<string, unknown>) {
  const reqId = summary['reqId']
  const failures = summary['failures']
  const values = summary['values']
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
  return {
    mode: 'real-self-e2e',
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
  let entries: Dirent[]
  try {
    entries = readdirSync(current, { withFileTypes: true })
  } catch (error) {
    if (isMissingFileError(error)) return
    throw error
  }
  for (const entry of entries) {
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
  const stable = found.filter((file) => !/(^|\/)host\.lock(\/|$)/u.test(file))
  const ranked = stable
    .map((file) => {
      const rank = EVIDENCE_PRIORITY.findIndex((pattern) => pattern.test(file))
      return { file, rank: rank < 0 ? EVIDENCE_PRIORITY.length : rank }
    })
    .sort((left, right) => left.rank - right.rank || left.file.localeCompare(right.file))
  const files: string[] = []
  const skipped: string[] = []
  let bytes = 0
  for (const item of ranked) {
    let size: number
    try {
      size = statSync(join(root, item.file)).size
    } catch (error) {
      if (isMissingFileError(error)) continue
      throw error
    }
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

function isMissingFileError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string' &&
    error.code === 'ENOENT'
  )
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
    try {
      copyFileSync(join(input.root, file), target)
    } catch (error) {
      if (isMissingFileError(error)) continue
      throw error
    }
    copied.push(file)
  }
  return copied
}

export interface ArchivedArtifactRecord {
  readonly label: string
  readonly file: string
  readonly sha256: string
  readonly expectedSha256: string
  readonly ok: boolean
  readonly detail: string
}

/** 归档交付的候选 tarball 并复算摘要；原件缺失或摘要不符必须显式记失败，不能只留摘要。 */
export function archiveBuildArtifact(input: {
  readonly label: string
  readonly tarball: string
  readonly expectedSha256: string
  readonly archiveDir: string
}): ArchivedArtifactRecord {
  const file = join('artifacts', `${input.label}-${basename(input.tarball)}`)
  if (input.tarball === '' || !existsSync(input.tarball)) {
    return {
      label: input.label,
      file,
      sha256: '',
      expectedSha256: input.expectedSha256,
      ok: false,
      detail: `候选 tarball 不存在：${input.tarball === '' ? '未记录路径' : input.tarball}`,
    }
  }
  const target = join(input.archiveDir, file)
  mkdirSync(dirname(target), { recursive: true })
  copyFileSync(input.tarball, target)
  const sha256 = createHash('sha256').update(readFileSync(target)).digest('hex')
  const ok = sha256 === input.expectedSha256
  return {
    label: input.label,
    file,
    sha256,
    expectedSha256: input.expectedSha256,
    ok,
    detail: ok ? '已归档并复算摘要一致' : '归档 tarball 摘要与候选构建摘要不一致',
  }
}

/** 把归档失败的候选制品转成验收失败原因；健康的记录不产生噪音。 */
export function archivedArtifactProblems(records: readonly ArchivedArtifactRecord[]): string[] {
  return records
    .filter((record) => !record.ok)
    .map((record) => `候选制品归档失败（${record.label}）：${record.detail}`)
}

export const EVIDENCE_MIN_FREE_BYTES = 256 * 1024 * 1024

/** 归档前检查磁盘余量；低于保留值时明确失败，不把写满磁盘当成成功。 */
export function evidenceDiskProblems(
  path: string,
  requiredBytes = EVIDENCE_MIN_FREE_BYTES,
): string[] {
  const stats = statfsSync(path)
  const freeBytes = stats.bavail * stats.bsize
  if (freeBytes >= requiredBytes) return []
  return [`归档磁盘剩余空间不足：${freeBytes} 字节 < 需要保留 ${requiredBytes} 字节`]
}

/** 按调用方给出的 FL-001 / FL-002 制品信息归档；缺失的条目记 null，不伪造。 */
export function archiveSelfArtifacts(input: {
  readonly archiveDir: string
  readonly first: { readonly tarball: string; readonly expectedSha256: string } | null
  readonly successor: { readonly tarball: string; readonly expectedSha256: string } | null
}): ArchivedArtifactRecord[] {
  const records: ArchivedArtifactRecord[] = []
  if (input.first !== null) {
    records.push(
      archiveBuildArtifact({
        label: 'fl-001',
        tarball: input.first.tarball,
        expectedSha256: input.first.expectedSha256,
        archiveDir: input.archiveDir,
      }),
    )
  }
  if (input.successor !== null) {
    records.push(
      archiveBuildArtifact({
        label: 'fl-002',
        tarball: input.successor.tarball,
        expectedSha256: input.successor.expectedSha256,
        archiveDir: input.archiveDir,
      }),
    )
  }
  return records
}

/** 升级后实例的轨迹包含多次验证与修复，24MB 装不下 plan/dev/prep；只放宽归档预算，不改验收门槛。 */
export const SUCCESSOR_EVIDENCE_LIMIT_BYTES = 96 * 1024 * 1024

export function archiveSuccessorEvidence(input: {
  readonly targetDir: string
  readonly archiveDir: string
  readonly summary: Record<string, unknown>
}): void {
  const root = join(input.targetDir, 'records')
  if (!existsSync(root)) return
  const selection = selectEvidenceFiles(root, SUCCESSOR_EVIDENCE_LIMIT_BYTES)
  copyEvidence({
    root,
    targetDir: join(input.archiveDir, 'successor-records'),
    files: selection.files,
  })
  input.summary['successorEvidence'] = {
    dir: join(input.archiveDir, 'successor-records'),
    bytes: selection.bytes,
    files: selection.files.length,
    skipped: selection.skipped.length,
  }
}

function artifactField(value: Record<string, unknown> | undefined, key: string): string {
  const field = value?.[key]
  return typeof field === 'string' ? field : ''
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function archiveSummaryArtifacts(
  summary: Record<string, unknown>,
  archiveDir: string,
): ArchivedArtifactRecord[] {
  const first = summary['values']
  const successor = summary['successor']
  const firstRow = isPlainRecord(first) ? first : undefined
  const successorRow = isPlainRecord(successor) ? successor : undefined
  const records = archiveSelfArtifacts({
    archiveDir,
    first:
      firstRow === undefined
        ? null
        : {
            tarball: artifactField(firstRow, 'tarball'),
            expectedSha256: artifactField(firstRow, 'buildSha'),
          },
    successor:
      successorRow === undefined
        ? null
        : {
            tarball: artifactField(successorRow, 'tarball'),
            expectedSha256: artifactField(successorRow, 'buildSha'),
          },
  })
  if (records.length > 0) summary['archivedArtifacts'] = records
  return records
}
