import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  outsideRequirementFiles,
  requirementFileScope,
} from '../../packages/forgeloop/src/domain/file-scope.ts'

export type UpgradeRow = Record<string, unknown>

function isRow(value: unknown): value is UpgradeRow {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function countOf(value: unknown): number {
  return typeof value === 'number' ? value : 0
}

function rowOfQuery(db: DatabaseSync, sql: string, reqId: string): UpgradeRow | undefined {
  const row = db.prepare(sql).get(reqId)
  return isRow(row) ? row : undefined
}

export interface SuccessorEvidence {
  readonly requirement: UpgradeRow | undefined
  readonly candidate: UpgradeRow | undefined
  readonly commit: UpgradeRow | undefined
  readonly build: UpgradeRow | undefined
  readonly review: UpgradeRow | undefined
  readonly verification: UpgradeRow | undefined
  readonly admission: UpgradeRow | undefined
  readonly planVersion: number
  readonly requirementVersionCount: number
}

export function readSuccessorEvidence(dbPath: string, reqId: string): SuccessorEvidence {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const count = db
      .prepare('SELECT COUNT(*) AS n FROM requirement_versions WHERE req_id = ?')
      .get(reqId)
    const latestPlan = db
      .prepare('SELECT MAX(plan_version) AS n FROM requirement_task_plans WHERE req_id = ?')
      .get(reqId)
    const planVersion = countOf(isRow(latestPlan) ? latestPlan['n'] : 0)
    const requirementVersionCount = countOf(isRow(count) ? count['n'] : 0)
    const candidate = rowOfQuery(
      db,
      'SELECT candidate_version, candidate_sha256, requirement_version, plan_version, snapshot_commit FROM requirement_code_candidates WHERE req_id = ? ORDER BY plan_version DESC, candidate_version DESC LIMIT 1',
      reqId,
    )
    const candidateSha256 = text(candidate?.['candidate_sha256'])
    const candidatePlanVersion = countOf(candidate?.['plan_version'])
    const candidateRequirementVersion = countOf(candidate?.['requirement_version'])
    const currentCandidate =
      candidateSha256 !== '' &&
      candidatePlanVersion === planVersion &&
      candidateRequirementVersion === requirementVersionCount
    const verificationRow = currentCandidate
      ? db
          .prepare(
            `SELECT verdict, candidate_sha256, requirement_version, report_path, report_sha256
             FROM requirement_verifications
             WHERE req_id = ? AND plan_version = ? AND candidate_sha256 = ? AND requirement_version = ?`,
          )
          .get(reqId, planVersion, candidateSha256, requirementVersionCount)
      : undefined
    const verification = isRow(verificationRow)
      ? { ...verificationRow, report_ok: reportFileOk(verificationRow) }
      : undefined
    const reviewRow = currentCandidate
      ? db
          .prepare(
            `SELECT verdict, candidate_sha256, requirement_version, verification_sha256,
                    report_path, report_sha256
             FROM requirement_business_reviews
             WHERE req_id = ? AND plan_version = ? AND candidate_sha256 = ? AND requirement_version = ?`,
          )
          .get(reqId, planVersion, candidateSha256, requirementVersionCount)
      : undefined
    const review = isRow(reviewRow)
      ? { ...reviewRow, report_ok: reportFileOk(reviewRow) }
      : undefined
    const admissionRow = db
      .prepare(
        `SELECT decision, requirement_version FROM requirement_admissions
         WHERE req_id = ? AND requirement_version = ? ORDER BY created_at DESC LIMIT 1`,
      )
      .get(reqId, requirementVersionCount)
    return {
      requirement: rowOfQuery(db, 'SELECT * FROM requirements WHERE req_id = ?', reqId),
      candidate,
      commit: rowOfQuery(
        db,
        'SELECT candidate_sha256, commit_sha, committed_at FROM requirement_commits WHERE req_id = ? ORDER BY committed_at DESC LIMIT 1',
        reqId,
      ),
      build: rowOfQuery(
        db,
        'SELECT candidate_sha256, artifact_sha256, package_version, tarball, built_at FROM requirement_candidate_builds WHERE req_id = ? ORDER BY built_at DESC LIMIT 1',
        reqId,
      ),
      review,
      verification,
      admission: isRow(admissionRow) ? admissionRow : undefined,
      planVersion,
      requirementVersionCount,
    }
  } finally {
    db.close()
  }
}

function reportFileOk(row: UpgradeRow): boolean {
  const path = text(row['report_path'])
  const sha = text(row['report_sha256'])
  if (path === '' || sha === '' || !existsSync(path)) return false
  try {
    return createHash('sha256').update(readFileSync(path)).digest('hex') === sha
  } catch {
    return false
  }
}

function candidateIdentityProblems(evidence: SuccessorEvidence): string[] {
  const problems: string[] = []
  const sha = text(evidence.candidate?.['candidate_sha256'])
  if (text(evidence.requirement?.['status']) !== 'committed') {
    problems.push(
      `FL-002 需求状态不是 committed：${text(evidence.requirement?.['status']) || '缺失'}`,
    )
  }
  if (sha === '') problems.push('FL-002 没有最终候选记录')
  if (text(evidence.commit?.['candidate_sha256']) !== sha) {
    problems.push('FL-002 受控提交的候选与最终候选不一致')
  }
  if (text(evidence.build?.['candidate_sha256']) !== sha) {
    problems.push('FL-002 候选构建的候选与最终候选不一致')
  }
  if (countOf(evidence.candidate?.['plan_version']) !== evidence.planVersion) {
    problems.push('FL-002 最终候选的 plan_version 与最新方案不一致')
  }
  if (countOf(evidence.candidate?.['requirement_version']) !== evidence.requirementVersionCount) {
    problems.push('FL-002 最终候选的 requirement_version 与需求版本数不一致')
  }
  return problems
}

function verificationProblems(evidence: SuccessorEvidence): string[] {
  const sha = text(evidence.candidate?.['candidate_sha256'])
  const verification = evidence.verification
  if (
    verification === undefined ||
    text(verification['verdict']) !== 'pass' ||
    text(verification['candidate_sha256']) !== sha
  ) {
    return ['FL-002 最新验证不是针对最终候选的 pass']
  }
  const problems: string[] = []
  if (countOf(verification['requirement_version']) !== evidence.requirementVersionCount) {
    problems.push('FL-002 独立测试绑定的需求版本已过期')
  }
  if (verification['report_ok'] !== true) {
    problems.push('FL-002 独立测试报告文件缺失或摘要不一致')
  }
  if (text(verification['report_sha256']) === '') {
    problems.push('FL-002 独立测试记录缺少可核对的报告摘要')
  }
  return problems
}

function reviewProblems(evidence: SuccessorEvidence): string[] {
  const sha = text(evidence.candidate?.['candidate_sha256'])
  const review = evidence.review
  if (
    review === undefined ||
    text(review['verdict']) !== 'pass' ||
    text(review['candidate_sha256']) !== sha
  ) {
    return ['FL-002 没有针对最终候选的业务终审 pass']
  }
  const problems: string[] = []
  if (countOf(review['requirement_version']) !== evidence.requirementVersionCount) {
    problems.push('FL-002 业务终审绑定的需求版本已过期')
  }
  if (text(review['verification_sha256']) !== text(evidence.verification?.['report_sha256'])) {
    problems.push('FL-002 业务终审绑定的验证与当前验证不一致')
  }
  if (review['report_ok'] !== true) {
    problems.push('FL-002 业务终审报告文件缺失或摘要不一致')
  }
  return problems
}

function admissionProblems(evidence: SuccessorEvidence): string[] {
  if (text(evidence.admission?.['decision']) !== 'admit') {
    return ['FL-002 没有 admit 的系统准入记录']
  }
  return countOf(evidence.admission?.['requirement_version']) !== evidence.requirementVersionCount
    ? ['FL-002 系统准入绑定的需求版本已过期']
    : []
}

function verificationIdentityProblems(evidence: SuccessorEvidence): string[] {
  return [
    ...verificationProblems(evidence),
    ...reviewProblems(evidence),
    ...admissionProblems(evidence),
  ]
}

function summaryIdentityProblems(successor: UpgradeRow, evidence: SuccessorEvidence): string[] {
  const problems: string[] = []
  if (text(successor['commitSha']) !== text(evidence.commit?.['commit_sha'])) {
    problems.push('summary.successor.commitSha 与记录库提交不一致')
  }
  if (text(successor['buildSha']) !== text(evidence.build?.['artifact_sha256'])) {
    problems.push('summary.successor.buildSha 与候选构建摘要不一致')
  }
  if (text(successor['tarball']) !== text(evidence.build?.['tarball'])) {
    problems.push('summary.successor.tarball 与候选构建记录不一致')
  }
  return problems
}

/** M3 第 1/2 项：FL-002 的需求、方案、最终候选、提交、验证、终审、构建必须是同一身份。 */
export function successorIdentityProblems(
  successor: UpgradeRow,
  evidence: SuccessorEvidence,
): string[] {
  return [
    ...candidateIdentityProblems(evidence),
    ...verificationIdentityProblems(evidence),
    ...summaryIdentityProblems(successor, evidence),
  ]
}

export interface InstallExpectation {
  readonly buildSha256: string
  readonly version: string
  readonly previousPid: number
}

/** M3 第 3/4 项：tarball 存在且重新计算的 sha256 与候选构建一致。 */
export function tarballProblems(input: {
  readonly tarball: string
  readonly existence: boolean
  readonly actualSha256: string
  readonly expectedSha256: string
  readonly bytes: number
}): string[] {
  const problems: string[] = []
  if (input.tarball === '' || !input.existence) {
    problems.push(`FL-002 真实 tarball 不存在：${input.tarball || '未记录路径'}`)
    return problems
  }
  if (input.bytes <= 0) problems.push('FL-002 tarball 为空文件')
  if (input.actualSha256 !== input.expectedSha256) {
    problems.push(
      `FL-002 tarball 重新计算的 sha256 不符：实际 ${input.actualSha256}，记录 ${input.expectedSha256}`,
    )
  }
  return problems
}

/** M3 第 5/7 项：第二次受控安装（installer apply）成功并把宿主换成了新进程。 */
export function upgradeApplyProblems(applied: UpgradeRow, expected: InstallExpectation): string[] {
  const problems: string[] = []
  if (applied['ok'] !== true) {
    problems.push(`第二次安装 apply 未成功：${text(applied['detail']) || '无 detail'}`)
  }
  if (text(applied['state']) !== 'applied') {
    problems.push(`第二次安装 state 不是 applied：${text(applied['state']) || '缺失'}`)
  }
  if (text(applied['artifactSha256']) !== expected.buildSha256) {
    problems.push('第二次安装产物摘要不是 FL-002 的 buildSha')
  }
  if (text(applied['runningArtifactSha256']) !== expected.buildSha256) {
    problems.push('第二次安装后运行身份摘要不是 FL-002 的 buildSha')
  }
  if (text(applied['version']) !== expected.version) {
    problems.push(`第二次安装版本不是 ${expected.version}：${text(applied['version']) || '缺失'}`)
  }
  const runningPid = countOf(applied['runningPid'])
  if (runningPid <= 0) problems.push('第二次安装没有返回运行 pid')
  if (runningPid === expected.previousPid) {
    problems.push('第二次安装后 runningPid 与升级前相同，无法证明宿主已重启')
  }
  if (text(applied['runningStartedAt']) === '') {
    problems.push('第二次安装没有返回运行身份 startedAt')
  }
  return problems
}

function statusStateProblems(status: UpgradeRow): string[] {
  const problems: string[] = []
  if (status['ok'] !== true) {
    problems.push(`第二次安装后 installer status 不 ok：${text(status['detail']) || '无 detail'}`)
  }
  if (text(status['state']) !== 'running') {
    problems.push(`第二次安装后宿主状态不是 running：${text(status['state']) || '缺失'}`)
  }
  if (text(status['identityKind']) !== 'forgeloop-runtime-identity') {
    problems.push('installer status.identityKind 不是 forgeloop-runtime-identity')
  }
  return problems
}

function statusVersionProblems(status: UpgradeRow, expected: InstallExpectation): string[] {
  const problems: string[] = []
  for (const key of ['version', 'installedVersion', 'identityVersion'] as const) {
    if (text(status[key]) !== expected.version) {
      problems.push(`installer status.${key} 不是 ${expected.version}`)
    }
  }
  if (countOf(status['port']) <= 0) problems.push('installer status 没有运行端口')
  return problems
}

function statusProcessProblems(status: UpgradeRow, expected: InstallExpectation): string[] {
  const problems: string[] = []
  const runningPid = countOf(status['runningPid'])
  if (runningPid <= 0 || countOf(status['hostPid']) !== runningPid) {
    problems.push('installer status 的 hostPid 与 runningPid 不一致')
  }
  if (runningPid === expected.previousPid) {
    problems.push('installer status 的 runningPid 仍是升级前的进程')
  }
  return problems
}

function statusDigestProblems(status: UpgradeRow, expected: InstallExpectation): string[] {
  const problems: string[] = []
  for (const key of ['artifactSha256', 'runningArtifactSha256'] as const) {
    if (text(status[key]) !== expected.buildSha256) {
      problems.push(`installer status.${key} 不是 FL-002 的 buildSha`)
    }
  }
  const pairs = [
    ['indexSha256', 'installedIndexSha256'],
    ['serviceSha256', 'installedServiceSha256'],
    ['clientSha256', 'installedClientSha256'],
  ] as const
  for (const [live, installed] of pairs) {
    if (text(status[live]) === '' || text(status[live]) !== text(status[installed])) {
      problems.push(`installer status 的 ${live} 与安装内容摘要不一致`)
    }
  }
  return problems
}

/** M3 第 6/7 项：安装器 status 证明真实加载的模块身份与升级前宿主进程。 */
export function upgradeIdentityProblems(
  status: UpgradeRow,
  expected: InstallExpectation,
): string[] {
  return [
    ...statusStateProblems(status),
    ...statusVersionProblems(status, expected),
    ...statusProcessProblems(status, expected),
    ...statusDigestProblems(status, expected),
  ]
}

export const CONTINUITY_TABLES: readonly string[] = [
  'requirements',
  'requirement_versions',
  'requirement_code_candidates',
  'requirement_commits',
  'requirement_candidate_builds',
  'requirement_verification_attempts',
  'requirement_business_reviews',
  'requirement_task_artifacts',
  'requirement_admissions',
]

/** M3 第 8 项：历史业务记录、需求与任务的连续性指纹（升级前后必须相等）。 */
export function continuityDigest(dbPath: string): string {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const parts: string[] = []
    for (const table of CONTINUITY_TABLES) {
      const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()
      parts.push(`${table}=${countOf(isRow(row) ? row['n'] : 0)}`)
    }
    const requirements = db
      .prepare('SELECT req_id, status, blocked_reason FROM requirements ORDER BY req_id')
      .all()
    for (const requirement of requirements) {
      if (!isRow(requirement)) continue
      parts.push(
        `${text(requirement['req_id'])}:${text(requirement['status'])}:${text(requirement['blocked_reason'])}`,
      )
    }
    return createHash('sha256').update(parts.join('\n')).digest('hex')
  } finally {
    db.close()
  }
}

export function workspaceOfRequirement(dbPath: string, reqId: string): string {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const row = db
      .prepare(
        'SELECT workspace FROM requirement_dev_sessions WHERE req_id = ? ORDER BY assigned_at DESC LIMIT 1',
      )
      .get(reqId)
    return isRow(row) ? text(row['workspace']) : ''
  } finally {
    db.close()
  }
}

export interface FollowupAcceptance {
  readonly reqId: string
  readonly status: string
  readonly source: string
  readonly accepted: boolean
}

/** M3 第 12 项：V3 能受理新的已授权需求——目标库里出现该需求，且不是 rejected/cancelled。 */
export async function waitForFollowupAcceptance(input: {
  readonly dbPath: string
  readonly reqId: string
  readonly sleep: (ms: number) => Promise<void>
  readonly timeoutMs?: number
}): Promise<FollowupAcceptance> {
  const deadline = Date.now() + (input.timeoutMs ?? 180_000)
  let last: FollowupAcceptance = {
    reqId: input.reqId,
    status: '',
    source: '',
    accepted: false,
  }
  for (;;) {
    const db = new DatabaseSync(input.dbPath, { readOnly: true })
    try {
      const row = db
        .prepare('SELECT status, source FROM requirements WHERE req_id = ?')
        .get(input.reqId)
      if (isRow(row)) {
        const status = text(row['status'])
        const source = text(row['source'])
        last = {
          reqId: input.reqId,
          status,
          source,
          accepted: source !== '' && status !== 'rejected' && status !== 'cancelled',
        }
      }
    } finally {
      db.close()
    }
    if (last.accepted) return last
    if (Date.now() >= deadline) return last
    await input.sleep(2_000)
  }
}

export interface UpgradeCheckOptions {
  readonly root: string
  readonly targetDir: string
  readonly targetHome: string
  readonly targetConfig: string
  readonly project: string
  readonly successorDb: string
  readonly coordinatorDb: string
  readonly successorReqId: string
  readonly firstReqId: string
  readonly successor: UpgradeRow
  readonly installer: (op: string, planPath: string) => UpgradeRow
  readonly sleep: (ms: number) => Promise<void>
  readonly now: () => string
  readonly log: (message: string) => void
  readonly settleMs?: number
  readonly submitFollowup?: (() => string) | undefined
}

export interface UpgradeCheckResult {
  readonly summary: UpgradeRow
  readonly failures: string[]
}

interface RunOutcome {
  readonly code: number
  readonly tail: string
}

function runWorkspaceCheck(
  workspace: string,
  projectNodeModules: string,
  argv: readonly string[],
  cwd = workspace,
): RunOutcome {
  const result = spawnSync(process.execPath, [...argv], {
    cwd,
    env: { ...process.env, FORGELOOP_SELF_NODE_MODULES: projectNodeModules },
    encoding: 'utf8',
    timeout: 600_000,
    maxBuffer: 32 * 1024 * 1024,
  })
  const output = `${result.stdout}${result.stderr}`
  return { code: result.status ?? 1, tail: output.slice(-1500) }
}

interface UpgradeState {
  readonly targetDir: string
  readonly buildSha: string
  readonly tarball: string
  readonly version: string
}

function planFor(op: string, state: UpgradeState): UpgradeRow {
  return {
    intentId: `m3-upgrade-${op}`,
    op,
    artifact: { sha256: state.buildSha, path: state.tarball, version: state.version },
    previous: null,
    params: { target: state.targetDir },
    device: { id: 'local', transport: 'local' },
    data: { volumes: [], migrations: [] },
    timeoutSeconds: 300,
  }
}

function pick(row: UpgradeRow, keys: readonly string[]): UpgradeRow {
  const out: UpgradeRow = {}
  for (const key of keys) {
    if (key in row) out[key] = row[key]
  }
  return out
}

const STATUS_KEYS = [
  'ok',
  'state',
  'version',
  'artifactSha256',
  'runningArtifactSha256',
  'runningPid',
  'runningStartedAt',
  'hostPid',
  'port',
  'detail',
] as const

export function configSnapshot(configPath: string): { digest: string; problems: string[] } {
  const raw = readFileSync(configPath, 'utf8')
  const digest = createHash('sha256').update(raw).digest('hex')
  const problems: string[] = []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { digest, problems: ['目标配置不是合法 JSON'] }
  }
  if (!isRow(parsed)) return { digest, problems: ['目标配置不是对象'] }
  const autonomy = parsed['autonomy']
  if (!isRow(autonomy) || autonomy['enabled'] !== true || autonomy['allowCodeCommit'] !== true) {
    problems.push('目标配置的 autonomy 授权在升级后不可用')
  }
  if (
    !isRow(autonomy) ||
    !Array.isArray(autonomy['commitCheckCommand']) ||
    autonomy['commitCheckCommand'].length === 0
  ) {
    problems.push('目标配置缺少 commitCheckCommand')
  }
  const agent = parsed['agent']
  if (!isRow(agent) || text(agent['provider']) === '' || text(agent['model']) === '') {
    problems.push('目标配置缺少模型路由')
  }
  return { digest, problems }
}

function negativeShaProbe(
  options: UpgradeCheckOptions,
  state: { readonly buildSha: string; readonly version: string; readonly tarball: string },
  previousPid: number,
  report: UpgradeRow,
): string[] {
  const failures: string[] = []
  const plan = planFor('apply', { targetDir: options.targetDir, ...state })
  plan['artifact'] = { sha256: '0'.repeat(64), path: state.tarball, version: state.version }
  const rejected = options.installer(
    'apply',
    writePlan(options.root, 'm3-upgrade-negative-sha.json', plan),
  )
  report['negativeShaMismatch'] = pick(rejected, [...STATUS_KEYS])
  if (rejected['ok'] !== false) failures.push('制品摘要不符的安装计划没有被拒绝')
  const still = options.installer(
    'status',
    writePlan(
      options.root,
      'm3-status-after-negative.json',
      planFor('status', { targetDir: options.targetDir, ...state }),
    ),
  )
  report['afterNegativeSha'] = pick(still, [...STATUS_KEYS])
  if (still['ok'] !== true || countOf(still['runningPid']) !== previousPid) {
    failures.push('制品摘要不符的安装尝试破坏了现有宿主（不是安全停止）')
  }
  return failures
}

function tarballState(evidence: SuccessorEvidence): {
  readonly buildSha: string
  readonly version: string
  readonly tarball: string
  readonly problems: string[]
  readonly report: UpgradeRow
} {
  const buildSha = text(evidence.build?.['artifact_sha256'])
  const version = text(evidence.build?.['package_version'])
  const tarball = text(evidence.build?.['tarball'])
  const exists = tarball !== '' && existsSync(tarball)
  const bytes = exists ? readFileSync(tarball).byteLength : 0
  const actualSha256 = exists
    ? createHash('sha256').update(readFileSync(tarball)).digest('hex')
    : ''
  const problems = tarballProblems({
    tarball,
    existence: exists,
    actualSha256,
    expectedSha256: buildSha,
    bytes,
  })
  return {
    buildSha,
    version,
    tarball,
    problems,
    report: { path: tarball, sha256: actualSha256, expectedSha256: buildSha, bytes },
  }
}

function applySecondUpgrade(
  options: UpgradeCheckOptions,
  state: { readonly buildSha: string; readonly version: string; readonly tarball: string },
  previous: {
    readonly tarball: string
    readonly sha256: string
    readonly version: string
    pid: number
  },
  report: UpgradeRow,
): string[] {
  const failures: string[] = []
  const before = options.installer(
    'status',
    writePlan(
      options.root,
      'm3-status-before.json',
      planFor('status', { targetDir: options.targetDir, ...state }),
    ),
  )
  report['before'] = pick(before, [...STATUS_KEYS])
  previous.pid = countOf(before['runningPid'])
  if (before['ok'] !== true) failures.push('第二次安装前 installer status 不 ok')
  if (text(before['runningArtifactSha256']) !== previous.sha256) {
    failures.push('第二次安装前宿主运行的不是 FL-001 的 buildSha，不是 V2→V3 升级')
  }
  failures.push(...negativeShaProbe(options, state, previous.pid, report))
  const plan = planFor('apply', { targetDir: options.targetDir, ...state })
  plan['intentId'] = `m3-upgrade-${options.now()}`
  plan['previous'] = { path: previous.tarball, sha256: previous.sha256, version: previous.version }
  const applied = options.installer('apply', writePlan(options.root, 'm3-upgrade-apply.json', plan))
  report['applied'] = pick(applied, [...STATUS_KEYS])
  failures.push(
    ...upgradeApplyProblems(applied, {
      buildSha256: state.buildSha,
      version: state.version,
      previousPid: previous.pid,
    }),
  )
  const after = options.installer(
    'status',
    writePlan(
      options.root,
      'm3-status-after.json',
      planFor('status', { targetDir: options.targetDir, ...state }),
    ),
  )
  report['after'] = pick(after, [...STATUS_KEYS])
  failures.push(
    ...upgradeIdentityProblems(after, {
      buildSha256: state.buildSha,
      version: state.version,
      previousPid: previous.pid,
    }),
  )
  return failures
}

/** FL-002 受控提交的文件的清单（用于动态推导要核对的模块与回归测试，不硬编码某一轮的命名）。 */
export function committedFiles(dbPath: string, reqId: string): string[] {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const row = db
      .prepare(
        'SELECT files_json FROM requirement_commits WHERE req_id = ? ORDER BY committed_at DESC LIMIT 1',
      )
      .get(reqId)
    if (!isRow(row)) return []
    const raw = row['files_json']
    if (typeof raw !== 'string') return []
    try {
      const parsed: unknown = JSON.parse(raw)
      return Array.isArray(parsed)
        ? parsed.filter((item): item is string => typeof item === 'string')
        : []
    } catch {
      return []
    }
  } finally {
    db.close()
  }
}

/** M3 第 2 项：受控提交的文件必须落在需求正文「允许修改的文件（仅限）」的声明范围内。 */
export function committedScopeProblems(dbPath: string, reqId: string): string[] {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const version = db
      .prepare(
        'SELECT text FROM requirement_versions WHERE req_id = ? ORDER BY version DESC LIMIT 1',
      )
      .get(reqId)
    if (!isRow(version)) return []
    const scope = requirementFileScope(text(version['text']))
    if (scope.kind === 'invalid') return [`需求 ${reqId} 范围声明无效：${scope.reason}`]
    if (scope.kind === 'undeclared') return []
    const files = committedFiles(dbPath, reqId)
    if (files.length === 0) return [`需求 ${reqId} 缺少受控提交文件清单，无法核对允许的文件范围`]
    return outsideRequirementFiles(scope.files, files).map(
      (file) => `受控提交超出需求允许修改的文件（${reqId}）：${file}`,
    )
  } finally {
    db.close()
  }
}

export function fl002ModuleFiles(files: readonly string[]): string[] {
  return files
    .filter(
      (file) =>
        file.startsWith('packages/forgeloop/src/') &&
        !file.startsWith('packages/forgeloop/src/client/') &&
        file.endsWith('.ts') &&
        !file.endsWith('.d.ts'),
    )
    .map((file) => `lib/${file.slice('packages/forgeloop/src/'.length).replace(/\.ts$/, '.js')}`)
}

export function fl002TestFiles(files: readonly string[]): string[] {
  return files
    .filter((file) => file.startsWith('packages/forgeloop/tests/') && file.endsWith('.test.ts'))
    .map((file) => file.slice('packages/forgeloop/'.length))
}

function runRegressionChecks(options: UpgradeCheckOptions, report: UpgradeRow): string[] {
  const failures: string[] = []
  const workspace = workspaceOfRequirement(options.successorDb, options.successorReqId)
  report['workspace'] = workspace
  const moduleRoot = join(
    options.targetHome,
    'profiles',
    'm1-self-target',
    'node_modules',
    'forgeloop-dsh',
  )
  const files = committedFiles(options.successorDb, options.successorReqId)
  const moduleFiles = fl002ModuleFiles(files)
  const missingModules = moduleFiles.filter((file) => !existsSync(join(moduleRoot, file)))
  report['installedModule'] = { expected: moduleFiles, missing: missingModules }
  if (moduleFiles.length === 0) {
    failures.push('FL-002 受控提交里没有可核对的 src 模块文件')
  } else if (missingModules.length > 0) {
    failures.push(`第二次安装后的模块缺少 FL-002 实现文件：${missingModules.join('、')}`)
  }
  if (workspace === '' || !existsSync(workspace)) {
    failures.push('找不到 FL-002 的回归工作区')
    return failures
  }
  const deps = join(options.project, 'node_modules')
  const m1 = runWorkspaceCheck(workspace, deps, ['scripts/m1-check.mjs'])
  report['m1Check'] = m1
  if (m1.code !== 0) failures.push('第二次升级后 FL-001 回归（m1-check）未通过')
  const tests = fl002TestFiles(files)
  report['fl002Tests'] = tests
  if (tests.length === 0) {
    failures.push('FL-002 受控提交里没有行为测试文件可回归')
    return failures
  }
  const fl002 = runWorkspaceCheck(
    workspace,
    deps,
    [join(deps, 'vitest', 'vitest.mjs'), 'run', ...tests, '--reporter=default'],
    join(workspace, 'packages', 'forgeloop'),
  )
  report['fl002Blockers'] = fl002
  if (fl002.code !== 0) failures.push('第二次升级后 FL-002 四种阻塞状态行为测试未通过')
  return failures
}

/** M3 第二次自身升级（V2→V3）的独立验收；任何一项失败都进入 failures 使整体验收失败。 */
export async function runUpgradeCheck(options: UpgradeCheckOptions): Promise<UpgradeCheckResult> {
  const failures: string[] = []
  const report: UpgradeRow = {}
  const evidence = readSuccessorEvidence(options.successorDb, options.successorReqId)
  const first = readSuccessorEvidence(options.coordinatorDb, options.firstReqId)
  failures.push(...successorIdentityProblems(options.successor, evidence))
  failures.push(...committedScopeProblems(options.coordinatorDb, options.firstReqId))
  failures.push(...committedScopeProblems(options.successorDb, options.successorReqId))
  if (text(first.requirement?.['status']) !== 'committed') {
    failures.push('升级后 FL-001 需求不再保留 committed 状态')
  }
  const state = tarballState(evidence)
  failures.push(...state.problems)
  report['tarball'] = state.report
  report['buildSha'] = state.buildSha
  report['version'] = state.version
  if (failures.length > 0) return { summary: report, failures }

  const beforeDigest = continuityDigest(options.successorDb)
  const configBefore = configSnapshot(options.targetConfig)
  const previous = {
    tarball: text(first.build?.['tarball']),
    sha256: text(first.build?.['artifact_sha256']),
    version: text(first.build?.['package_version']),
    pid: 0,
  }
  failures.push(...applySecondUpgrade(options, state, previous, report))
  const configAfter = configSnapshot(options.targetConfig)
  report['config'] = {
    digestBefore: configBefore.digest,
    digestAfter: configAfter.digest,
    ok: configBefore.digest === configAfter.digest,
  }
  if (configBefore.digest !== configAfter.digest) failures.push('升级后目标配置发生变化')
  failures.push(...configAfter.problems)
  const afterDigest = continuityDigest(options.successorDb)
  report['continuity'] = {
    before: beforeDigest,
    after: afterDigest,
    ok: beforeDigest === afterDigest,
  }
  if (beforeDigest !== afterDigest) failures.push('第二次升级破坏了历史业务记录的连续性')
  await options.sleep(options.settleMs ?? 8000)
  const settledDigest = continuityDigest(options.successorDb)
  report['settle'] = { digest: settledDigest, changed: settledDigest !== afterDigest }
  if (settledDigest !== afterDigest)
    failures.push('第二次升级后仍有业务记录变化（可能存在重复执行）')
  failures.push(...runRegressionChecks(options, report))
  if (options.submitFollowup !== undefined) {
    const followupReqId = options.submitFollowup()
    report['followupReqId'] = followupReqId
    const acceptance = await waitForFollowupAcceptance({
      dbPath: options.successorDb,
      reqId: followupReqId,
      sleep: options.sleep,
    })
    report['followupAcceptance'] = acceptance
    if (!acceptance.accepted) failures.push(`V3 升级后没有受理新的已授权需求：${followupReqId}`)
  }
  options.log(`M3 第二次升级检查：${failures.length === 0 ? '通过' : `失败 ${failures.length} 项`}`)
  return { summary: report, failures }
}

function writePlan(root: string, name: string, plan: UpgradeRow): string {
  const path = join(root, name)
  writeFileSync(path, `${JSON.stringify(plan, null, 2)}\n`, 'utf8')
  return path
}
