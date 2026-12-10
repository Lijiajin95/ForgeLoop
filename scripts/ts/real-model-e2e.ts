#!/usr/bin/env node
/**
 * 真实模型闭环 E2E（opt-in，会产生模型费用）：
 * 隔离 DSH_HOME 与临时 Git 项目 → 安装插件 → 启动 web 协调器 →
 * 由真实模型通过 forgeloop_submit_requirement 提交需求 →
 * 轮询权威 SQLite，直到需求完成准入、研发、独立验证与受控提交。
 *
 * 默认跳过；`make real-model-e2e` 或 `FORGELOOP_REAL_MODEL=1` 才运行。
 * 设置 FORGELOOP_REAL_MODEL_DEPLOY=1 时，提交后继续构建候选、所有者验收并调用登记部署工具
 * 部署到隔离目标 profile；默认只验证到受控提交。
 * 派生 profile 默认沿用官方模板的模型；把 `FORGELOOP_REAL_MODEL_PATCH` 指向一个
 * loader patch 文件，即可改用启动环境里有凭据的 provider（例如 Qwen Token Plan）。
 * 需要启动环境提供对应密钥；脚本不改动生产记录与正式 profile。
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { ForgeLoopRuntime } from '../../packages/forgeloop/lib/runtime/service.js'
import { resolveConfig } from '../../packages/forgeloop/lib/config.js'

import { requireVerificationContainer } from './verification-container.ts'
import {
  MAX_VERIFICATION_EVIDENCE_FILE_BYTES,
  verificationEvidenceFiles,
} from './verification-evidence.ts'
import { mintSessionCookie, readBrowserSecret } from './web-credential.ts'
import {
  credentialsSourcePath,
  seedCredentialsInto,
} from '../../packages/forgeloop/src/runtime/credentials-seed.ts'
import { pnpmLaunch } from './platform.ts'
import {
  asyncResult,
  isRecord,
  parseJsonRecord,
  recordOf,
  requireValue,
} from './support/runtime.ts'

requireVerificationContainer()

const ROOT = resolve(import.meta.dirname, '../..')
const PROFILE = process.env['FORGELOOP_REAL_MODEL_PROFILE'] ?? 'forgeloop-real-model'
const WEB_PROFILE = `${PROFILE}-web`
const HEADLESS_PROFILE = `${PROFILE}-headless`
const DSH = process.env['FORGELOOP_DSH'] ?? 'dsh'
/** Windows/开发环境可指向 `apps/cli/lib/bin.js`，用当前 node 启动，绕开 .cmd 限制。 */
const DSH_CLI = process.env['FORGELOOP_DSH_CLI'] ?? ''

function dshCommand(args: string[]): [string, string[]] {
  return DSH_CLI ? [process.execPath, [DSH_CLI, ...args]] : [DSH, args]
}
const PROJECT = 'forgeloop-real-model'
/** 用既有 git 目录当受控项目（真实仓库副本）；用于以自身缺陷为需求的自举闭环。 */
const PROJECT_DIR = process.env['FORGELOOP_REAL_MODEL_PROJECT_DIR']?.trim() ?? ''
/** 受控提交门禁命令（JSON 数组）；缺省沿用夹具的 docs 标记检查。 */
const COMMIT_CHECK = process.env['FORGELOOP_REAL_MODEL_COMMIT_CHECK']?.trim() ?? ''
/** 子 Agent 继承插件侧的模型路由；经 HTTP 会话提交时宿主不会替它推断，必须显式配置。 */
const AGENT_PROVIDER = process.env['FORGELOOP_REAL_MODEL_AGENT_PROVIDER']?.trim() ?? 'opendesign-go'
const AGENT_MODEL =
  process.env['FORGELOOP_REAL_MODEL_AGENT_MODEL']?.trim() ?? 'deepseek-v4.1-flash-eco'
/** 回滚保留版本数：验收按所有者要求默认 3。 */
const DEPLOY_KEEP = Number(process.env['FORGELOOP_REAL_MODEL_DEPLOY_KEEP'] ?? 3)
/** 候选工作区依赖准备命令（JSON 数组），例如把主仓库 node_modules 链接进来。 */
const WORKTREE_PREPARE = process.env['FORGELOOP_REAL_MODEL_WORKTREE_PREPARE']?.trim() ?? ''
/** 可选 loader patch：叠加在派生 profile 之后，只影响隔离实例的模型路由。 */
let PATCH = process.env['FORGELOOP_REAL_MODEL_PATCH']
/** opt-in：提交后再构建候选、验收并走真实部署工具到隔离目标。 */
const DEPLOY = process.env['FORGELOOP_REAL_MODEL_DEPLOY'] === '1'
const TIMEOUT_MS = Number(process.env['FORGELOOP_REAL_MODEL_TIMEOUT_MS'] ?? 1_800_000)
/** blocked 的宽限期：默认可自动重排，持续阻塞超过该时长才判失败。 */
const BLOCKED_GRACE_MS = Number(process.env['FORGELOOP_REAL_MODEL_BLOCKED_GRACE_MS'] ?? 240_000)
/** 需求阶段允许分析失败后被协调器自动重排的观察窗口。 */
const STAGE_RETRY_GRACE_MS = 420_000
const REVIEW_WAIT_MS = 300_000
const EXPECTED_ANALYSIS_PROMPT = 'analysis-v10'
/** 单回合上限：真实模型规划/实现可能超过 10 分钟，默认放宽到 30 分钟。 */
const TURN_TIMEOUT_SECONDS = Number(
  process.env['FORGELOOP_REAL_MODEL_TURN_TIMEOUT_SECONDS'] ?? 1800,
)
/**
 * 验收范围：`delivery` 走完整研发闭环；`requirement` 只验需求阶段（分析、产物、准入）。
 * 后者用于宿主缺少 agent preset 能力时仍可稳定验证需求阶段，不把“研发被宿主能力阻塞”当成需求失败。
 */
const SCOPE =
  process.env['FORGELOOP_REAL_MODEL_SCOPE']?.trim() === 'requirement' ? 'requirement' : 'delivery'
/** E2E 的研发尝试次数：有界，避免真实模型判断异常时空转到超时；默认 3。 */
const MAX_TASK_ATTEMPTS = Number(process.env['FORGELOOP_REAL_MODEL_MAX_TASK_ATTEMPTS'] ?? 3)
/** 失败轮次上限：避免业务终审重复阻断时无限重建候选。 */
const MAX_FAILURE_ROUNDS = Number(process.env['FORGELOOP_REAL_MODEL_MAX_FAILURE_ROUNDS'] ?? 5)

const REQUIREMENT_OVERRIDE = process.env['FORGELOOP_REAL_MODEL_REQUIREMENT']?.trim() ?? ''
const REQUIREMENT =
  REQUIREMENT_OVERRIDE !== ''
    ? REQUIREMENT_OVERRIDE
    : [
        '在 docs/real-model-e2e.md 中写入一行 real model e2e ok。',
        '非目标：不要新增测试文件，也不要修改 docs/real-model-e2e.md 以外的任何文件。',
        '验收标准：docs/real-model-e2e.md 存在，且内容包含 real model e2e ok。',
        '负向行为说明：文件存在但缺少标记时，测试命令输出 missing 并以非零退出；',
        '文件不存在或不可读时，测试命令因读取失败以非零退出（不要求输出特定文字）。',
        `测试命令：node -e "const fs=require('node:fs');const t=fs.readFileSync('docs/real-model-e2e.md','utf8');if(!t.includes('real model e2e ok')){console.log('missing');process.exit(1)}console.log('real-model-e2e-ok')"`,
        '验证异常分支时，请用自建的临时目录复制该测试命令的行为，不要读取本仓库当前状态。',
      ].join('\n')

interface RequirementRow {
  readonly req_id: string
  readonly status: string
  readonly source: string
  readonly submitted_by: string
  readonly blocked_reason: string
}

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer()
    server.once('error', fail)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => {
        done(port)
      })
    })
  })
}

function dshSync(args: string[], env: NodeJS.ProcessEnv): void {
  const [command, argv] = dshCommand(args)
  const result = spawnSync(command, argv, { cwd: ROOT, env, encoding: 'utf8', timeout: 300_000 })
  if (result.status !== 0) {
    throw new Error(`dsh ${args.join(' ')} 失败：${result.stderr || result.stdout}`)
  }
}

/** 给一次启动拼上 profile 与可选的覆盖层；`--patch` 放在 `--profile` 之后、app 参数之前。 */
function launchArgs(profile: string, appArgs: string[]): string[] {
  return ['--profile', profile, ...patchArgs(), ...appArgs]
}

function patchArgs(): string[] {
  return PATCH === undefined || PATCH === '' ? [] : ['--patch', PATCH]
}

function waitForToken(child: ReturnType<typeof spawn>, timeoutMs: number): Promise<string> {
  let buffer = ''
  return new Promise((done, fail) => {
    const timer = setTimeout(() => {
      fail(new Error(`等待 web 启动超时；输出：${buffer.slice(-800)}`))
    }, timeoutMs)
    const onData = (chunk: Buffer): void => {
      buffer += chunk.toString('utf8')
      const match = /dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=\S+)/.exec(buffer)
      const token = match?.[1]
      if (token !== undefined && token !== '') {
        clearTimeout(timer)
        child.stdout?.off('data', onData)
        done(token)
      }
    }
    child.stdout?.on('data', onData)
    child.once('exit', (code) => {
      clearTimeout(timer)
      fail(new Error(`web 进程提前退出（code=${String(code)}）：${buffer.slice(-800)}`))
    })
  })
}

/**
 * 隔离项目要像一个真实项目：有根 workspace 与包级 check 脚本。
 * 否则模型会写出 `pnpm --filter forgeloop-dsh run check` 这类引用宿主仓库的命令，
 * 在真实项目里成立、在裸目录里必然失败。
 */
function writeProjectSkeleton(projectDir: string): void {
  writeFileSync(
    join(projectDir, 'package.json'),
    `${JSON.stringify({ name: 'forgeloop-real-model', private: true, workspaces: ['packages/*'] }, null, 2)}\n`,
  )
  mkdirSync(join(projectDir, 'packages', 'forgeloop'), { recursive: true })
  writeFileSync(
    join(projectDir, 'packages', 'forgeloop', 'package.json'),
    `${JSON.stringify(
      {
        name: 'forgeloop-dsh',
        version: '1.0.0',
        scripts: {
          check:
            "node -e \"const fs=require('node:fs');const p=require('node:path').resolve(process.cwd(),'../..','docs/real-model-e2e.md');const t=fs.readFileSync(p,'utf8');if(!t.includes('real model e2e ok')){console.log('missing');process.exit(1)}console.log('real-model-e2e-ok')\"",
        },
      },
      null,
      2,
    )}\n`,
  )
}

function initProject(projectDir: string): void {
  mkdirSync(join(projectDir, 'docs'), { recursive: true })
  writeFileSync(join(projectDir, 'README.md'), '# ForgeLoop real-model E2E\n')
  writeFileSync(join(projectDir, '.gitignore'), 'docs/product/\nverification/\n')
  writeFileSync(join(projectDir, 'docs', 'baseline.md'), 'baseline\n')
  writeProjectSkeleton(projectDir)
  const git = (args: string[]): void => {
    const result = spawnSync('git', args, { cwd: projectDir, encoding: 'utf8' })
    if (result.status !== 0) throw new Error(`git ${args.join(' ')} 失败：${result.stderr}`)
  }
  git(['init', '-q'])
  git(['config', 'user.email', 'real-model-e2e@example.com'])
  git(['config', 'user.name', 'Real Model E2E'])
  git(['add', '-A'])
  git(['commit', '-qm', 'baseline'])
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') {
    return String(value)
  }
  return ''
}

function textOrUnknown(value: unknown): string {
  return value === null || value === undefined ? '未知' : textOf(value)
}

function isBlank(value: unknown): boolean {
  if (value === null || value === undefined) return true
  return typeof value === 'string' && value === ''
}

function commandOf(text: string, what: string): string[] {
  const parsed: unknown = JSON.parse(text)
  if (!Array.isArray(parsed)) throw new Error(`${what} 不是 JSON 数组`)
  return parsed.map((item: unknown) => {
    if (typeof item !== 'string') throw new Error(`${what} 含非字符串项`)
    return item
  })
}

function queryOne<T>(
  db: DatabaseSync,
  sql: string,
  read: (row: Record<string, unknown>) => T,
  params: SQLInputValue[] = [],
): T | undefined {
  const row = db.prepare(sql).get(...params)
  return row === undefined ? undefined : read(recordOf(row, '查询行'))
}

function dumpAnalysisAttempts(db: DatabaseSync, reqId: string): void {
  const reports = join(ROOT, 'reports')
  mkdirSync(reports, { recursive: true })
  const rows = db
    .prepare(
      'SELECT attempt, kind, outcome, detail, child_session_id FROM requirement_analysis_attempts WHERE req_id = ? ORDER BY attempt',
    )
    .all(reqId)
  writeFileSync(
    join(reports, 'real-model-analysis.json'),
    `${JSON.stringify({ reqId, rows }, null, 2)}\n`,
  )
}

function count(db: DatabaseSync, sql: string, params: SQLInputValue[] = []): number {
  const row = db.prepare(sql).get(...params)
  const value = row?.['count']
  return typeof value === 'number' ? value : 0
}

function numberOf(value: unknown): number {
  return typeof value === 'number' ? value : 0
}

function requirementRowOf(row: Record<string, unknown>): RequirementRow {
  return {
    req_id: textOf(row['req_id']),
    status: textOf(row['status']),
    source: textOf(row['source']),
    submitted_by: textOf(row['submitted_by']),
    blocked_reason: textOf(row['blocked_reason']),
  }
}

function verdictOf(row: Record<string, unknown>): string | null {
  const verdict = row['verdict']
  return typeof verdict === 'string' ? verdict : null
}

/**
 * 工具提交的来源有两种合法形态：宿主给了会话 id 时记 `dsh-session:<id>:tool`，
 * 旧版宿主没有会话 id 时记 `dsh-tool:submit_requirement`。
 */
function toolSubmittedSource(source: string): boolean {
  return (
    source === 'dsh-tool:submit_requirement' || /^dsh-session:session-[\w-]+:[^:\s]+$/u.test(source)
  )
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms))
}

interface DeliverySummary {
  readonly status: string
  readonly source: string
  readonly submittedBy: string
  readonly admissions: number
  readonly plans: number
  readonly verifications: number
  readonly commits: number
  readonly deployments: number
  readonly verdict: string | null
  readonly blockedReason: string
}

interface PollResult {
  readonly requirement: RequirementRow
  readonly summary: DeliverySummary
}

async function poll(dbPath: string, startedAt: string): Promise<PollResult> {
  const deadline = Date.now() + TIMEOUT_MS
  let lastLine = ''
  /** 首次进入 blocked 的时间；离开 blocked 即清零。 */
  let blockedSince: number | null = null
  let dumpedFailure = false
  while (Date.now() < deadline) {
    if (!existsSync(dbPath)) {
      await sleep(5_000)
      continue
    }
    const db = new DatabaseSync(dbPath, { readOnly: true })
    try {
      const requirement = queryOne(
        db,
        'SELECT req_id, status, source, submitted_by, blocked_reason FROM requirements ORDER BY created_at DESC LIMIT 1',
        requirementRowOf,
      )
      if (requirement !== undefined) {
        await settleClarifications(dbPath)
        if (!dumpedFailure && requirement.status === 'analysis_failed') {
          dumpedFailure = true
          dumpAnalysisAttempts(db, requirement.req_id)
        }
        const verdict =
          queryOne(
            db,
            'SELECT verdict FROM requirement_verifications WHERE req_id = ? ORDER BY verified_at DESC LIMIT 1',
            verdictOf,
            [requirement.req_id],
          ) ?? null
        const summary: DeliverySummary = {
          status: requirement.status,
          source: requirement.source,
          submittedBy: requirement.submitted_by,
          admissions: count(
            db,
            "SELECT COUNT(*) AS count FROM requirement_admissions WHERE req_id = ? AND decision = 'admit'",
            [requirement.req_id],
          ),
          plans: count(
            db,
            'SELECT COUNT(*) AS count FROM requirement_task_plans WHERE req_id = ?',
            [requirement.req_id],
          ),
          verifications: count(
            db,
            'SELECT COUNT(*) AS count FROM requirement_verifications WHERE req_id = ?',
            [requirement.req_id],
          ),
          commits: count(db, 'SELECT COUNT(*) AS count FROM requirement_commits WHERE req_id = ?', [
            requirement.req_id,
          ]),
          deployments: count(
            db,
            'SELECT COUNT(*) AS count FROM requirement_deployments WHERE req_id = ?',
            [requirement.req_id],
          ),
          verdict,
          blockedReason: requirement.blocked_reason,
        }
        const line = JSON.stringify(summary)
        if (line !== lastLine) {
          console.log(`[real-model-e2e] 进度：${line}`)
          lastLine = line
        }
        if (requirement.status === 'committed' || requirement.status === 'accepted') {
          return { requirement, summary }
        }
        await settleClarifications(dbPath)
        if (requirement.status === 'cancelled' || requirement.status === 'rejected') {
          throw new Error(`需求停在 ${requirement.status}：${line}`)
        }
        // blocked 不是终态：默认 MAX 限额下协调器会自动重排。只有持续阻塞超过宽限期才判失败。
        if (requirement.status === 'blocked') {
          blockedSince ??= Date.now()
          if (Date.now() - blockedSince > BLOCKED_GRACE_MS) {
            throw new Error(`需求持续阻塞超过 ${BLOCKED_GRACE_MS / 1000} 秒：${line}`)
          }
        } else {
          blockedSince = null
        }
      }
    } finally {
      db.close()
    }
    await sleep(5_000)
  }
  throw new Error(
    `等待闭环超时（${Math.round(TIMEOUT_MS / 1000)} 秒）；需求创建于 ${startedAt}，最后状态：${lastLine}`,
  )
}

interface StageAdmission {
  readonly decision: string
  readonly code: string
  readonly reason: string
  readonly createdAt: string
}

interface StageAnalysis {
  readonly analysisVersion: number
  readonly goal: string
  readonly promptVersion: string
  readonly model: string
  readonly createdAt: string
}

interface StageAttempt {
  readonly attempt: number
  readonly outcome: string
  readonly detail: string
  readonly promptVersion: string
}

interface StageReview {
  readonly verdict: string
  readonly reviewVersion: number
}

interface RequirementStageSnapshot {
  readonly requirement: RequirementRow
  readonly admission: StageAdmission | null
  readonly analysis: StageAnalysis | null
  readonly attempt: StageAttempt | null
  readonly spec: Record<string, unknown> | null
  readonly review: StageReview | null
}

interface StageProbe {
  readonly admission: StageAdmission | undefined
  readonly analysis: StageAnalysis | undefined
  readonly spec: Record<string, unknown> | null
  readonly attempt: StageAttempt | undefined
  readonly review: StageReview | undefined
}

function admissionOf(row: Record<string, unknown>): StageAdmission {
  return {
    decision: textOf(row['decision']),
    code: textOf(row['code']),
    reason: textOf(row['reason']),
    createdAt: textOf(row['createdAt']),
  }
}

function analysisOf(row: Record<string, unknown>): StageAnalysis {
  return {
    analysisVersion: numberOf(row['analysisVersion']),
    goal: textOf(row['goal']),
    promptVersion: textOf(row['promptVersion']),
    model: textOf(row['model']),
    createdAt: textOf(row['createdAt']),
  }
}

function attemptOf(row: Record<string, unknown>): StageAttempt {
  return {
    attempt: numberOf(row['attempt']),
    outcome: textOf(row['outcome']),
    detail: textOf(row['detail']),
    promptVersion: textOf(row['promptVersion']),
  }
}

function reviewOf(row: Record<string, unknown>): StageReview {
  return { verdict: textOf(row['verdict']), reviewVersion: numberOf(row['reviewVersion']) }
}

function specOf(row: Record<string, unknown>): Record<string, unknown> {
  const json = row['specJson']
  if (typeof json !== 'string') throw new Error('分析产物不是 JSON 文本')
  return parseJsonRecord(json, '分析产物')
}

function specCount(spec: Record<string, unknown> | null, key: string): number {
  if (spec === null) return 0
  const value = spec[key]
  return Array.isArray(value) ? value.length : 0
}

function counterExampleCount(spec: Record<string, unknown> | null): number {
  if (spec === null) return 0
  const samples = spec['samples']
  if (!Array.isArray(samples)) return 0
  return samples.filter((sample) => isRecord(sample) && sample['kind'] === 'counter_example').length
}

function untestedAssumptionCount(spec: Record<string, unknown> | null): number {
  if (spec === null) return 0
  const assumptions = spec['assumptions']
  if (!Array.isArray(assumptions)) return 0
  return assumptions.filter(
    (assumption) =>
      !isRecord(assumption) ||
      isBlank(assumption['test_method']) ||
      isBlank(assumption['success_threshold']),
  ).length
}

function probeStage(db: DatabaseSync, requirement: RequirementRow): StageProbe {
  const reqId = requirement.req_id
  const admission = queryOne(
    db,
    'SELECT decision, code, reason, created_at AS createdAt FROM requirement_admissions WHERE req_id = ? ORDER BY created_at DESC LIMIT 1',
    admissionOf,
    [reqId],
  )
  const analysis = queryOne(
    db,
    'SELECT analysis_version AS analysisVersion, goal, prompt_version AS promptVersion, model, created_at AS createdAt FROM requirement_analyses WHERE req_id = ? ORDER BY analysis_version DESC LIMIT 1',
    analysisOf,
    [reqId],
  )
  const specRow =
    analysis === undefined
      ? undefined
      : queryOne(
          db,
          'SELECT spec_json AS specJson FROM requirement_analysis_specs WHERE req_id = ? AND analysis_version = ?',
          specOf,
          [reqId, analysis.analysisVersion],
        )
  const attempt = queryOne(
    db,
    'SELECT attempt, outcome, detail, prompt_version AS promptVersion FROM requirement_analysis_attempts WHERE req_id = ? ORDER BY attempt DESC LIMIT 1',
    attemptOf,
    [reqId],
  )
  const review =
    analysis === undefined
      ? undefined
      : queryOne(
          db,
          'SELECT verdict, review_version AS reviewVersion FROM requirement_reviews WHERE req_id = ? ORDER BY review_version DESC LIMIT 1',
          reviewOf,
          [reqId],
        )
  return { admission, analysis, spec: specRow ?? null, attempt, review }
}

function stageLine(probe: StageProbe, requirement: RequirementRow): string {
  return JSON.stringify({
    status: requirement.status,
    admission: probe.admission?.decision ?? null,
    analysis: probe.analysis?.analysisVersion ?? null,
    promptVersion: probe.analysis?.promptVersion ?? null,
    attempt: probe.attempt?.outcome ?? null,
    points: specCount(probe.spec, 'business_points'),
    review: probe.review?.verdict ?? null,
  })
}

function stageIsReady(probe: StageProbe): boolean {
  return probe.review !== undefined || specCount(probe.spec, 'clarifications') > 0
}

function stageSnapshotOf(requirement: RequirementRow, probe: StageProbe): RequirementStageSnapshot {
  return {
    requirement,
    admission: probe.admission ?? null,
    analysis: probe.analysis ?? null,
    attempt: probe.attempt ?? null,
    spec: probe.spec,
    review: probe.review ?? null,
  }
}

function stageFailureMessage(probe: StageProbe): string {
  const attempt = probe.attempt
  const seconds = Math.round(STAGE_RETRY_GRACE_MS / 1000)
  return `分析持续失败超过 ${seconds} 秒（attempt=${attempt?.attempt ?? 0}，${attempt?.outcome ?? 'unknown'}）：${(attempt?.detail ?? '').slice(0, 1200)}`
}

async function pollRequirementStage(
  dbPath: string,
  startedAt: string,
): Promise<RequirementStageSnapshot> {
  const deadline = Date.now() + TIMEOUT_MS
  let lastLine = ''
  let failedSince: number | null = null
  let analysisSeenAt: number | null = null
  while (Date.now() < deadline) {
    if (!existsSync(dbPath)) {
      await sleep(2_000)
      continue
    }
    const db = new DatabaseSync(dbPath, { readOnly: true })
    try {
      const requirement = queryOne(
        db,
        'SELECT req_id, status, source, submitted_by, blocked_reason FROM requirements ORDER BY created_at DESC LIMIT 1',
        requirementRowOf,
      )
      if (requirement !== undefined) {
        const probe = probeStage(db, requirement)
        const line = stageLine(probe, requirement)
        if (line !== lastLine) {
          console.log(`[real-model-e2e] 需求阶段：${line}`)
          lastLine = line
        }
        if (requirement.status === 'cancelled' || requirement.status === 'rejected') {
          throw new Error(`需求停在 ${requirement.status}：${line}`)
        }
        if (requirement.status === 'analysis_failed') {
          failedSince ??= Date.now()
          if (Date.now() - failedSince > STAGE_RETRY_GRACE_MS) {
            throw new Error(stageFailureMessage(probe))
          }
          await sleep(2_000)
          continue
        }
        failedSince = null
        if (probe.analysis !== undefined) {
          if (stageIsReady(probe)) return stageSnapshotOf(requirement, probe)
          analysisSeenAt ??= Date.now()
          if (Date.now() - analysisSeenAt > REVIEW_WAIT_MS) {
            throw new Error(
              `自动评审未在 ${Math.round(REVIEW_WAIT_MS / 1000)} 秒内落库（analysis v${probe.analysis.analysisVersion}）`,
            )
          }
        }
      }
    } finally {
      db.close()
    }
    await sleep(2_000)
  }
  throw new Error(
    `等待需求阶段超时（${Math.round(TIMEOUT_MS / 1000)} 秒）；需求创建于 ${startedAt}，最后状态：${lastLine}`,
  )
}

interface DeploymentFixture {
  readonly toolPath: string
  readonly targetDir: string
  readonly port: number
} /** 真实运行体：从制品里加载 app.mjs，用 /identity 暴露启动时缓存的介质摘要。 */
const SERVER_SOURCE = `import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { message, VERSION } from './app.mjs'

const here = dirname(fileURLToPath(import.meta.url))
// 启动时读取并缓存安装介质摘要：进程活着就只报告它启动时加载的那一份。
const artifactSha256 = createHash('sha256').update(readFileSync(join(here, 'bundle.tgz'))).digest('hex')
const startedAt = new Date().toISOString()
const port = Number(process.env.FORGELOOP_M1_PORT || 0)
const server = createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end('ok')
    return
  }
  if (req.url === '/identity') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ version: VERSION, artifactSha256, pid: process.pid, startedAt, message: message() }))
    return
  }
  res.writeHead(404)
  res.end()
})
server.listen(port, '127.0.0.1', () => {
  process.stdout.write('listening ' + String(server.address().port) + '\\n')
})
`

/**
 * 真实安装器：解包制品、替换安装目录、重启真实 node 进程，
 * status 通过 HTTP 观测运行进程启动时缓存的介质摘要，而不是复制计划里的期望值。
 */
function prepareDeployment(
  projectDir: string,
  recordsRoot: string,
  home: string,
): DeploymentFixture {
  // 候选构建要求项目内有插件包清单；这是隔离夹具的基线内容，不属于需求改动。
  mkdirSync(join(projectDir, 'packages', 'forgeloop'), { recursive: true })
  writeFileSync(
    join(projectDir, 'packages', 'forgeloop', 'package.json'),
    `${JSON.stringify({ name: 'forgeloop-dsh', version: '1.0.0' }, null, 2)}\n`,
  )
  const scripts = join(projectDir, 'scripts')
  mkdirSync(scripts, { recursive: true })
  writeFileSync(
    join(scripts, 'package.mjs'),
    [
      "import { createHash } from 'node:crypto'",
      "import { execFileSync } from 'node:child_process'",
      "import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'",
      '// 制品必须包含本次需求的真实产物：把需求写入的标记行编进可运行模块。',
      "const doc = readFileSync('docs/real-model-e2e.md', 'utf8')",
      "const occurrences = doc.split('real model e2e ok').length - 1",
      "if (occurrences < 1) throw new Error('需求产物缺少 real model e2e ok')",
      "rmSync('dist/bundle', { recursive: true, force: true })",
      "mkdirSync('dist/bundle', { recursive: true })",
      `writeFileSync('dist/bundle/app.mjs', "export const VERSION = '1.0.0'\\nexport const MARKER = 'real model e2e ok'\\nexport const OCCURRENCES = " + String(occurrences) + "\\nexport function message() { return MARKER + ':' + String(OCCURRENCES) }\\n")`,
      "writeFileSync('dist/bundle/server.mjs', process.env.FORGELOOP_M1_SERVER_SOURCE)",
      "execFileSync('tar', ['-czf', 'dist/bundle.tgz', '-C', 'dist/bundle', '.'])",
      "const sha = createHash('sha256').update(readFileSync('dist/bundle.tgz')).digest('hex')",
      "let gitHead = ''",
      "try { gitHead = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() } catch {}",
      "writeFileSync('dist/artifact.json', JSON.stringify({ sha256: sha, tarball: process.cwd() + '/dist/bundle.tgz', version: '1.0.0', files: ['app.mjs', 'server.mjs'], gitHead }))",
    ].join('\n'),
  )
  const toolDir = join(recordsRoot, 'projects', PROJECT, 'deployments', 'tools')
  mkdirSync(toolDir, { recursive: true })
  const toolPath = join(toolDir, 'install.py')
  writeFileSync(
    toolPath,
    [
      'import hashlib, json, os, shutil, signal, socket, subprocess, sys, tarfile, time, urllib.request',
      'args = sys.argv',
      'op = args[args.index("--op") + 1]',
      'plan = json.load(open(args[args.index("--plan") + 1]))',
      'target = plan["params"]["target"]',
      'current = os.path.join(target, "current")',
      'previous = os.path.join(target, "previous")',
      'pidfile = os.path.join(target, "process.pid")',
      'portfile = os.path.join(target, "port")',
      'def sha(path):',
      '    h = hashlib.sha256()',
      '    with open(path, "rb") as f:',
      '        for chunk in iter(lambda: f.read(65536), b""):',
      '            h.update(chunk)',
      '    return h.hexdigest()',
      'def alive(pid):',
      '    try:',
      '        os.kill(pid, 0)',
      '        return True',
      '    except Exception:',
      '        return False',
      'def stop():',
      '    try:',
      '        pid = int(open(pidfile).read().strip())',
      '    except Exception:',
      '        return',
      '    if pid and alive(pid):',
      '        try:',
      '            os.kill(pid, signal.SIGKILL)',
      '        except Exception:',
      '            pass',
      '        for _ in range(50):',
      '            if not alive(pid):',
      '                break',
      '            time.sleep(0.1)',
      'def free_port():',
      '    s = socket.socket()',
      '    s.bind(("127.0.0.1", 0))',
      '    port = s.getsockname()[1]',
      '    s.close()',
      '    return port',
      'def probe(port):',
      '    with urllib.request.urlopen("http://127.0.0.1:%d/identity" % port, timeout=2) as r:',
      '        return json.loads(r.read().decode("utf-8"))',
      'def start(port):',
      '    log = open(os.path.join(target, "server.log"), "w")',
      '    env = dict(os.environ)',
      '    env["FORGELOOP_M1_PORT"] = str(port)',
      '    proc = subprocess.Popen(["node", os.path.join(current, "server.mjs")], cwd=current, stdout=log, stderr=log, env=env, start_new_session=True)',
      '    open(pidfile, "w").write(str(proc.pid))',
      '    open(portfile, "w").write(str(port))',
      '    for _ in range(100):',
      '        try:',
      '            return probe(port)',
      '        except Exception:',
      '            if proc.poll() is not None:',
      '                raise RuntimeError("服务进程已退出：" + open(os.path.join(target, "server.log")).read()[-300:])',
      '            time.sleep(0.1)',
      '    raise RuntimeError("服务在 10 秒内没有提供 /identity")',
      'if op == "preflight":',
      '    restorable = os.path.isdir(current)',
      '    print(json.dumps({"ok": True, "state": "ready", "detail": "preflight ok", "restorePoint": "previous-1" if restorable else ""}))',
      'elif op == "apply":',
      '    stop()',
      '    if os.path.isdir(previous):',
      '        shutil.rmtree(previous)',
      '    if os.path.isdir(current):',
      '        shutil.move(current, previous)',
      '    os.makedirs(current)',
      '    with tarfile.open(plan["artifact"]["path"]) as tar:',
      '        tar.extractall(current)',
      '    shutil.copyfile(plan["artifact"]["path"], os.path.join(current, "bundle.tgz"))',
      '    port = free_port()',
      '    identity = start(port)',
      '    json.dump({"version": plan["artifact"]["version"], "artifactSha256": sha(os.path.join(current, "bundle.tgz")), "port": port}, open(os.path.join(target, "install.json"), "w"))',
      '    print(json.dumps({"ok": True, "state": "applied", "version": identity.get("version", ""), "detail": "installed and restarted pid=" + str(identity.get("pid"))}))',
      'elif op == "status":',
      '    try:',
      '        installed = sha(os.path.join(current, "bundle.tgz"))',
      '    except Exception:',
      '        installed = ""',
      '    try:',
      '        port = int(open(portfile).read().strip())',
      '        identity = probe(port)',
      '        print(json.dumps({"ok": True, "state": "running", "version": identity.get("version", ""), "artifactSha256": installed, "runningArtifactSha256": identity.get("artifactSha256", ""), "runningPid": identity.get("pid", 0), "runningStartedAt": identity.get("startedAt", ""), "detail": "identity=" + str(identity.get("message", ""))}))',
      '    except Exception as error:',
      '        print(json.dumps({"ok": False, "state": "unknown", "detail": "无法观测运行身份：" + str(error)}))',
      'elif op == "rollback":',
      '    stop()',
      '    if not os.path.isdir(previous):',
      '        print(json.dumps({"ok": False, "state": "failed", "detail": "no previous install"}))',
      '    else:',
      '        shutil.rmtree(current, ignore_errors=True)',
      '        shutil.move(previous, current)',
      '        port = free_port()',
      '        identity = start(port)',
      '        print(json.dumps({"ok": True, "state": "rolled_back", "version": identity.get("version", ""), "detail": "rolled back and restarted"}))',
      'elif op == "data-rollback":',
      '    print(json.dumps({"ok": True, "state": "rolled_back", "detail": "no data scope"}))',
      'else:',
      '    print(json.dumps({"ok": False, "state": "failed", "detail": "unknown op"}))',
    ].join('\n'),
  )
  const targetDir = join(home, 'profiles', 'real-model-target')
  mkdirSync(targetDir, { recursive: true })
  return { toolPath, targetDir, port: 0 }
}

function configFor(projectDir: string, recordsRoot: string, deploy?: DeploymentFixture) {
  return {
    project: PROJECT,
    projectPath: projectDir,
    recordsRoot,
    pollSeconds: 1,
    autoAdvance: true,
    owner: 'real-model-e2e',
    agent: {
      provider: AGENT_PROVIDER,
      model: AGENT_MODEL,
      timeoutSeconds: TURN_TIMEOUT_SECONDS,
      maxTurnSeconds: TURN_TIMEOUT_SECONDS,
    },
    formalTestTimeoutSeconds: 120,
    // 无限失败轮次会让“业务终审重复阻断同一证据缺口”变成无限重建候选；
    // 这里给出有界额度，失败时停在 blocked 并留下原因，便于人工判断。
    failureRoundsPerGrant: MAX_FAILURE_ROUNDS,
    maxVerificationAttempts: -1,
    maxTaskAttempts: MAX_TASK_ATTEMPTS,
    autonomy: {
      enabled: true,
      allowAnySource: true,
      allowCodeCommit: true,
      requireOwner: false,
      commitCheckCommand:
        COMMIT_CHECK === ''
          ? [
              'node',
              '-e',
              "const fs=require('node:fs');const t=fs.readFileSync('docs/real-model-e2e.md','utf8');if(!t.includes('real model e2e ok'))process.exit(1)",
            ]
          : commandOf(COMMIT_CHECK, 'FORGELOOP_REAL_MODEL_COMMIT_CHECK'),
    },
    ...(WORKTREE_PREPARE === ''
      ? {}
      : {
          worktreePrepareCommand: commandOf(
            WORKTREE_PREPARE,
            'FORGELOOP_REAL_MODEL_WORKTREE_PREPARE',
          ),
        }),
    ...(deploy
      ? {
          candidateBuildCommand: ['node', '-e', 'process.exit(0)'],
          candidatePackageCommand: ['node', 'scripts/package.mjs'],
          candidateArtifactPath: 'dist/artifact.json',
          deployments: {
            enabled: true,
            alerts: { webhook: 'http://127.0.0.1:9/unreachable', timeoutSeconds: 5 },
            tools: [
              {
                id: 'real-model-tool',
                kind: 'python',
                path: deploy.toolPath,
                capabilities: ['preflight', 'apply', 'status', 'rollback', 'data-rollback'],
                timeoutSeconds: 60,
              },
            ],
            targets: [
              {
                id: 'real-model-target',
                toolId: 'real-model-tool',
                requirementId: '',
                approval: 'auto',
                autoDeliver: true,
                params: { target: deploy.targetDir },
                rollback: { keep: DEPLOY_KEEP },
              },
            ],
          },
        }
      : {}),
  }
}

function verifyRunningIdentity(
  identity: Record<string, unknown>,
  artifactSha256: string,
  packageVersion: string,
): void {
  // 运行进程自己报告的介质摘要必须等于本次构建的制品，版本相同不足以证明。
  if (textOf(identity['artifactSha256']) !== artifactSha256) {
    throw new Error(
      `运行进程介质 ${textOrUnknown(identity['artifactSha256'])} 与制品 ${artifactSha256} 不一致`,
    )
  }
  if (textOf(identity['version']) !== packageVersion) {
    throw new Error(
      `运行版本 ${textOrUnknown(identity['version'])} 与候选 ${packageVersion} 不一致`,
    )
  }
  const pid = Number(identity['pid'] ?? 0)
  if (!(pid > 0)) throw new Error('运行进程没有报告 pid')
  // 业务行为来自需求产物：标记行在打包时进入可运行模块。
  const message = textOf(identity['message'])
  if (!message.startsWith('real model e2e ok')) {
    throw new Error(`运行进程业务输出不符合需求产物：${message}`)
  }
  const startedAt = Date.parse(textOf(identity['startedAt']))
  if (!Number.isFinite(startedAt) || Date.now() - startedAt > 30 * 60_000) {
    throw new Error(`运行进程启动时间不可信：${textOf(identity['startedAt'])}`)
  }
}

/** 提交后由所有者入口构建、验收并部署；不使用模型，工具与目标都是真实进程。 */
async function deployCommitted(input: {
  reqId: string
  projectDir: string
  recordsRoot: string
  deploy: DeploymentFixture
}): Promise<{ intentId: string; artifact: string }> {
  const config = resolveConfig(
    configFor(input.projectDir, input.recordsRoot, input.deploy),
    input.projectDir,
  )
  const runtime = new ForgeLoopRuntime({
    ctx: {},
    config,
    runner: {
      run() {
        return asyncResult(() => {
          throw new Error('部署 leg 不需要 Agent')
        })
      },
      open() {
        return asyncResult(() => {
          throw new Error('部署 leg 不需要 Agent')
        })
      },
    },
  })
  try {
    await runtime.deliveryHandoff.tick()
    // 构建/部署可能已在前一轮完成；这里只断言最终事实，不要求本轮一定发生构建。
    const build = runtime.repo.latestCandidateBuild(input.reqId)
    if (!build) throw new Error('候选构建记录缺失')
    const intent = runtime.deployments.list().find((item) => item.requirementId === input.reqId)
    if (!intent) throw new Error('协调器没有创建部署 intent')
    if (intent.state !== 'verified') throw new Error(`部署未核对通过：${intent.state}`)
    const portFile = join(input.deploy.targetDir, 'port')
    if (!existsSync(portFile)) throw new Error('安装器没有记录运行端口')
    const port = Number(readFileSync(portFile, 'utf8').trim())
    const response = await fetch(`http://127.0.0.1:${port}/identity`)
    if (!response.ok) throw new Error(`运行进程 /identity 返回 ${response.status}`)
    const payload: unknown = await response.json()
    verifyRunningIdentity(recordOf(payload, '运行身份'), build.artifactSha256, build.packageVersion)
    return { intentId: intent.intentId, artifact: build.artifactSha256 }
  } finally {
    runtime.close()
  }
}

interface RunSite {
  readonly workspace: string
  readonly home: string
  readonly projectDir: string
  readonly recordsRoot: string
  readonly dbPath: string
}

function runSiteOf(workspace: string): RunSite {
  const home = join(workspace, 'dsh-home')
  const projectDir = PROJECT_DIR === '' ? join(workspace, 'project') : PROJECT_DIR
  const recordsRoot = join(workspace, 'records')
  const dbPath = join(recordsRoot, 'projects', PROJECT, 'records.sqlite')
  return { workspace, home, projectDir, recordsRoot, dbPath }
}

function armModelPatch(workspace: string): void {
  // 未显式给模型补丁时，若环境已有 Qwen Token Plan 凭据，默认走 Qwen 模型，
  // 不强制要求 DEEPSEEK_API_KEY；模型 ID 可用 FORGELOOP_REAL_MODEL_ID 覆盖。
  const qwenKey = process.env['QWEN_TOKEN_PLAN_CN_API_KEY'] ?? ''
  if (PATCH === undefined && qwenKey !== '') {
    PATCH = join(workspace, 'qwen-model-patch.yml')
    const model = process.env['FORGELOOP_REAL_MODEL_ID'] ?? 'deepseek-v4.1-flash-1017'
    writeFileSync(
      PATCH,
      `- id: llm-pi-ai\n  config:\n    providers:\n      qwen-token-plan-cn:\n        apiKeyEnv: QWEN_TOKEN_PLAN_CN_API_KEY\n        models:\n          - id: ${model}\n            name: Qwen Token Plan ${model}\n            contextWindow: 1000000\n            maxTokens: 384000\n            input:\n              - text\n              - image\n- id: agent-default-model\n  config:\n    provider: qwen-token-plan-cn\n    model: ${model}\n`,
      'utf8',
    )
  }
  if (PATCH !== undefined && !existsSync(PATCH)) {
    throw new Error(`FORGELOOP_REAL_MODEL_PATCH 指向的文件不存在：${PATCH}`)
  }
}

function buildForgeloopPlugin(): void {
  const build = pnpmLaunch(['--filter', 'forgeloop-dsh', 'run', 'build'])
  execFileSync(build.file, [...build.args], {
    cwd: ROOT,
    stdio: 'inherit',
    env: process.env,
    ...build.spawnOptions,
  })
}

function prepareRunDirectories(site: RunSite): void {
  mkdirSync(site.home, { recursive: true })
  mkdirSync(site.recordsRoot, { recursive: true })
}

function installProfiles(env: NodeJS.ProcessEnv): void {
  const pluginDir = join(ROOT, 'packages/forgeloop')
  dshSync(['--profile', WEB_PROFILE, '--from-default-profile', 'web', '--dump-config'], env)
  dshSync(
    ['--profile', HEADLESS_PROFILE, '--from-default-profile', 'headless', '--dump-config'],
    env,
  )
  dshSync(['plugin', '--profile', WEB_PROFILE, 'add', '--offline', pluginDir], env)
  dshSync(['plugin', '--profile', HEADLESS_PROFILE, 'add', '--offline', pluginDir], env)
}

interface WebProbe {
  readonly base: string
  readonly headers: Record<string, string>
}

function webProbe(tokenUrl: string, home: string): WebProbe {
  const base = new URL(tokenUrl).origin
  const minted = recordOf(
    mintSessionCookie({
      baseUrl: base,
      secret: readBrowserSecret(join(home, '.credentials.yaml')),
      days: 1,
    }),
    'cookie',
  )
  return {
    base,
    headers: {
      cookie: `${String(minted['cookieName'])}=${String(minted['cookieValue'])}`,
      origin: base,
      'content-type': 'application/json',
    },
  }
}

async function webRpc(
  probe: WebProbe,
  endpoint: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const rpcId = randomUUID()
  const response = await fetch(`${probe.base}/api/${endpoint}`, {
    method: 'POST',
    headers: probe.headers,
    body: JSON.stringify({ type: 'client-request', rpcId, method: endpoint, payload: { args } }),
  })
  const body = parseJsonRecord(await response.text(), 'RPC 响应')
  const result = recordOf(requireValue(body['result']), 'RPC result')
  if (response.status !== 200 || result['ok'] !== true) {
    const error = recordOf(requireValue(result['error']), 'RPC error')
    throw new Error(
      `RPC ${endpoint} 失败：HTTP ${response.status} ${String(error['code'])} ${String(error['message'])}`.trim(),
    )
  }
  return result['value']
}

async function submitViaWeb(probe: WebProbe, projectPath: string): Promise<string> {
  const workspace = recordOf(
    requireValue(await webRpc(probe, 'workspace/create', { request: { path: projectPath } })),
    'workspace',
  )
  const workspaceId = String(
    recordOf(requireValue(workspace['workspace']), 'workspace 值')['workspaceId'],
  )
  const created = recordOf(
    requireValue(
      await webRpc(probe, 'session/create', { request: { workspaceId, agentPreset: 'forgeloop' } }),
    ),
    'session',
  )
  const sessionId = String(created['sessionId'])
  await webRpc(probe, 'session/prompt', {
    request: {
      requestId: randomUUID(),
      sessionId,
      mode: 'queue',
      content: [{ type: 'text', text: REQUIREMENT }],
    },
  })
  return sessionId
}

function beginClarificationSession(probe: WebProbe, sessionId: string): void {
  clarificationProbe = probe
  clarificationSessionId = sessionId
}

let clarificationProbe: WebProbe | undefined
let clarificationSessionId = ''

async function settleClarifications(dbPath: string): Promise<void> {
  const probe = clarificationProbe
  if (probe === undefined || clarificationSessionId === '') return
  // 答完一条会刷新问题集，所以要逐条重读；每个问题最多重试一次，避免被「问题已更新」反复拒绝。
  const attempted = new Set<string>()
  for (let round = 0; round < 6; round += 1) {
    const pending = pendingClarifications(dbPath)
    if (pending.length === 0) return
    const question = pending.find((item) => !attempted.has(item.questionId)) ?? pending[0]
    if (question === undefined) return
    attempted.add(question.questionId)
    const request = {
      endpoint: 'answer-clarification',
      reqId: question.reqId,
      sessionId: clarificationSessionId,
      questionId: question.questionId,
      requirementVersion: question.requirementVersion,
      answer: '按产品文档与现有实现处理，不需要额外确认。',
    }
    const response = await fetch(`${probe.base}/api/forgeloop/board`, {
      method: 'POST',
      headers: probe.headers,
      body: JSON.stringify(request),
    })
    if (response.status !== 200) {
      const body = await response.text().catch(() => '')
      const line = `[real-model-e2e] 澄清作答未受理：${request.questionId} HTTP ${response.status} ${body.slice(0, 300)}\n`
      process.stderr.write(line)
      appendFileSync(join(ROOT, 'reports', 'real-model-clarifications.log'), line)
    }
  }
}

function pendingClarifications(dbPath: string): readonly {
  readonly reqId: string
  readonly questionId: string
  readonly requirementVersion: number
}[] {
  let db: DatabaseSync
  try {
    db = new DatabaseSync(dbPath, { readOnly: true })
  } catch {
    return []
  }
  try {
    const requirement = queryOne(
      db,
      'SELECT req_id, status FROM requirements ORDER BY created_at DESC LIMIT 1',
      (row) => ({ reqId: textOf(row['req_id']), status: textOf(row['status']) }),
    )
    if (requirement === undefined || requirement.status !== 'awaiting_clarification') return []
    const version = count(
      db,
      'SELECT COALESCE(MAX(version), 0) AS count FROM requirement_versions WHERE req_id = ?',
      [requirement.reqId],
    )
    const rows = db
      .prepare(
        "SELECT analysis_version, question_index FROM requirement_clarification_questions WHERE req_id = ? AND status <> 'resolved' ORDER BY analysis_version, question_index",
      )
      .all(requirement.reqId)
    return rows.map((row) => ({
      reqId: requirement.reqId,
      questionId: `Q${String(row['analysis_version'])}-${String(row['question_index'])}`,
      requirementVersion: version,
    }))
  } finally {
    db.close()
  }
}

async function prepareWebHost(child: ReturnType<typeof spawn>): Promise<string> {
  captureHostLog(child, join(ROOT, 'reports', 'real-model-web.log'))
  return await waitForToken(child, 90_000)
}

async function waitForSubmittedRequirement(dbPath: string, output: string): Promise<void> {
  let submittedRequirement = false
  for (let attempt = 0; attempt < 15 && !submittedRequirement; attempt += 1) {
    if (existsSync(dbPath)) {
      const db = new DatabaseSync(dbPath, { readOnly: true })
      try {
        submittedRequirement = count(db, 'SELECT COUNT(*) AS count FROM requirements') > 0
      } finally {
        db.close()
      }
    }
    if (!submittedRequirement) await sleep(1_000)
  }
  if (!submittedRequirement) {
    throw new Error(`真实模型没有调用 forgeloop_submit_requirement；输出：${output.slice(-800)}`)
  }
}

async function runRequirementScope(dbPath: string, startedAt: string): Promise<void> {
  const stage = await pollRequirementStage(dbPath, startedAt)
  if (!toolSubmittedSource(stage.requirement.source)) {
    throw new Error(`需求来源未按工具记录：${stage.requirement.source}`)
  }
  if (stage.analysis === null || stage.analysis.promptVersion !== EXPECTED_ANALYSIS_PROMPT) {
    throw new Error(`分析未使用 ${EXPECTED_ANALYSIS_PROMPT}：${JSON.stringify(stage.analysis)}`)
  }
  const points = specCount(stage.spec, 'business_points')
  if (points === 0) throw new Error('分析缺少业务要点')
  const counts = {
    points,
    acceptance: specCount(stage.spec, 'acceptance_criteria'),
    references: specCount(stage.spec, 'references'),
    uiMap: specCount(stage.spec, 'ui_map'),
    samples: specCount(stage.spec, 'samples'),
    counterExamples: counterExampleCount(stage.spec),
    quality: specCount(stage.spec, 'quality_attributes'),
    data: specCount(stage.spec, 'data_requirements'),
    opportunities: specCount(stage.spec, 'opportunities'),
    solutions: specCount(stage.spec, 'solutions'),
    assumptions: specCount(stage.spec, 'assumptions'),
  }
  const untestedAssumptions = untestedAssumptionCount(stage.spec)
  if (stage.review === null) {
    throw new Error('分析没有澄清时未自动产出需求评审')
  }
  const reports = join(ROOT, 'reports')
  mkdirSync(reports, { recursive: true })
  writeFileSync(
    join(reports, 'real-model-requirement.json'),
    `${JSON.stringify(
      {
        scope: 'requirement',
        requirement: stage.requirement,
        admission: stage.admission,
        analysis: stage.analysis,
        attempt: stage.attempt,
        counts,
        untestedAssumptions,
        review: stage.review,
        spec: stage.spec,
      },
      null,
      2,
    )}\n`,
  )
  const clarifications = specCount(stage.spec, 'clarifications')
  console.log(
    `[real-model-e2e] OK：需求阶段完成（analysis-v10 结构化分析 + 自动评审）；产物 ${JSON.stringify(counts)}；待澄清 ${clarifications}；准入 ${stage.admission?.decision ?? '未发生'}`,
  )
}

function assertDeliverySummary(requirement: RequirementRow, summary: DeliverySummary): void {
  if (!toolSubmittedSource(requirement.source)) {
    throw new Error(`需求来源未按工具记录：${requirement.source}`)
  }
  if (summary.admissions === 0) throw new Error('需求没有系统准入记录')
  if (summary.plans === 0) throw new Error('需求没有任务包')
  if (summary.commits === 0) throw new Error('需求没有受控提交')
  if (summary.verifications > 0 && summary.verdict !== 'pass') {
    throw new Error(`独立验证未通过：${String(summary.verdict)}`)
  }
  console.log(
    `[real-model-e2e] 验证路径：${summary.verifications > 0 ? 'independent' : 'self'}；verdict=${String(summary.verdict)}`,
  )
  if (!DEPLOY && summary.deployments !== 0) throw new Error('研发链路不应产生部署记录')
}

async function runDeployment(input: {
  readonly requirement: RequirementRow
  readonly deploy: DeploymentFixture | undefined
  readonly projectDir: string
  readonly recordsRoot: string
  readonly webHost: ReturnType<typeof spawn>
}): Promise<{ intentId: string; artifact: string } | null> {
  if (!DEPLOY) return null
  if (input.deploy === undefined) throw new Error('部署现场没有初始化')
  await stopChild(input.webHost)
  const deployment = await deployCommitted({
    reqId: input.requirement.req_id,
    projectDir: input.projectDir,
    recordsRoot: input.recordsRoot,
    deploy: input.deploy,
  })
  console.log(
    `[real-model-e2e] 部署 OK：${deployment.intentId}；制品 ${deployment.artifact.slice(0, 12)}`,
  )
  return deployment
}

async function cleanupRun(input: {
  readonly site: RunSite
  readonly webChild: ReturnType<typeof spawn> | undefined
  readonly residentHost: ReturnType<typeof spawn> | undefined
}): Promise<void> {
  if (input.residentHost !== undefined) await stopChild(input.residentHost)
  if (input.webChild !== undefined) await stopChild(input.webChild)
  exportVerificationEvidence(input.site.recordsRoot)
  if (process.env['FORGELOOP_REAL_MODEL_KEEP'] === '1') {
    console.log(
      `[real-model-e2e] 保留现场：DSH_HOME=${input.site.home}；项目=${input.site.projectDir}；记录=${input.site.dbPath}`,
    )
    return
  }
  const reports = join(ROOT, 'reports')
  mkdirSync(reports, { recursive: true })
  const lockFile = join(input.site.recordsRoot, 'host.lock', 'owner.json')
  if (existsSync(lockFile)) {
    writeFileSync(join(reports, 'real-model-host-lock.json'), readFileSync(lockFile))
  }
  rmSync(input.site.workspace, { recursive: true, force: true })
}

function exportVerificationEvidence(recordsRoot: string): void {
  const source = join(recordsRoot, 'projects', PROJECT, 'verifications')
  const target = join(ROOT, 'reports', 'real-model-verifications')
  try {
    const evidence = verificationEvidenceFiles(source)
    for (const relative of evidence.files) {
      const destination = join(target, relative)
      mkdirSync(dirname(destination), { recursive: true })
      copyFileSync(join(source, relative), destination)
    }
    if (evidence.skippedLarge.length > 0) {
      const limitMb = MAX_VERIFICATION_EVIDENCE_FILE_BYTES / (1024 * 1024)
      process.stderr.write(
        `[real-model-e2e] 验证证据超过单文件 ${limitMb} MB 上限已跳过：${evidence.skippedLarge.join('、')}\n`,
      )
    }
  } catch (error) {
    process.stderr.write(
      `[real-model-e2e] 验证轨迹导出失败（${source} → ${target}）：${error instanceof Error ? error.message : String(error)}\n`,
    )
  }
}

async function main(): Promise<void> {
  if (process.env['FORGELOOP_REAL_MODEL'] !== '1') {
    console.log(
      '[real-model-e2e] 跳过：设置 FORGELOOP_REAL_MODEL=1 或运行 make real-model-e2e（会调用真实模型并产生费用）',
    )
    return
  }
  const workspace = mkdtempSync(join(tmpdir(), 'forgeloop-real-model-'))
  const site = runSiteOf(workspace)
  const { home, projectDir, recordsRoot, dbPath } = site
  const configPath = join(workspace, 'forgeloop.json')
  armModelPatch(workspace)
  buildForgeloopPlugin()
  prepareRunDirectories(site)
  if (!seedCredentialsInto({ home }).copied)
    process.stderr.write(
      `[real-model-e2e] 凭据未播种：来源=${credentialsSourcePath()}；变量=${process.env['FORGELOOP_VERIFICATION_CREDENTIALS'] ?? '(未设置)'}\n`,
    )
  // 打包脚本读取服务器模板：由本进程注入，不写入仓库。
  process.env['FORGELOOP_M1_SERVER_SOURCE'] = SERVER_SOURCE
  const deploy = DEPLOY ? prepareDeployment(projectDir, recordsRoot, home) : undefined
  if (PROJECT_DIR === '') initProject(projectDir)
  writeFileSync(configPath, `${JSON.stringify(configFor(projectDir, recordsRoot, deploy))}\n`)
  const env = { ...process.env, DSH_HOME: home, FORGELOOP_CONFIG: configPath }
  let child: ReturnType<typeof spawn> | undefined
  let residentHost: ReturnType<typeof spawn> | undefined
  try {
    installProfiles(env)
    const port = await freePort()
    const [webCommand, webArgs] = dshCommand(
      launchArgs(WEB_PROFILE, ['--port', String(port), '--no-open']),
    )
    child = spawn(webCommand, webArgs, {
      cwd: ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const tokenUrl = await prepareWebHost(child)
    const probe = webProbe(tokenUrl, home)
    const startedAt = new Date().toISOString()
    beginClarificationSession(probe, await submitViaWeb(probe, projectDir))
    await waitForSubmittedRequirement(dbPath, '')
    if (SCOPE === 'requirement') {
      await runRequirementScope(dbPath, startedAt)
      return
    }
    const result = await poll(dbPath, startedAt)
    assertDeliverySummary(result.requirement, result.summary)
    const deployment = await runDeployment({
      requirement: result.requirement,
      deploy,
      projectDir,
      recordsRoot,
      webHost: child,
    })
    const reports = join(ROOT, 'reports')
    mkdirSync(reports, { recursive: true })
    writeFileSync(
      join(reports, 'real-model-e2e.json'),
      `${JSON.stringify({ requirement: result.requirement, summary: result.summary, deployment }, null, 2)}\n`,
    )
    console.log(`[real-model-e2e] OK：${result.requirement.req_id} 完成准入、研发、验证与受控提交`)
    console.log(
      `[real-model-e2e] 记录：${dbPath}；项目：${projectDir}（默认在脚本结束时删除，FORGELOOP_REAL_MODEL_KEEP=1 保留）`,
    )
  } finally {
    await cleanupRun({ site, webChild: child, residentHost })
  }
}

/** 关闭隔离 web 进程：先 SIGTERM，5 秒内没退出就 SIGKILL，避免脚本卡在子进程回收上。 */

function captureHostLog(child: ReturnType<typeof spawn>, file: string): void {
  mkdirSync(dirname(file), { recursive: true })
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on('data', (chunk: Buffer) => {
      appendFileSync(file, chunk)
    })
  }
}

function isRunning(child: ReturnType<typeof spawn>): boolean {
  return child.exitCode === null
}

async function stopChild(child: ReturnType<typeof spawn>): Promise<void> {
  if (!isRunning(child)) return
  child.kill('SIGTERM')
  await Promise.race([
    new Promise<void>((done) =>
      child.once('exit', () => {
        done()
      }),
    ),
    new Promise<void>((done) => {
      setTimeout(done, 5_000).unref()
    }),
  ])
  if (isRunning(child)) child.kill('SIGKILL')
  child.unref()
}

main().catch((error: unknown) => {
  console.error(`[real-model-e2e] 失败：${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
