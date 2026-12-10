#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, type Stats } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import vitestConfig from '../../packages/forgeloop/vitest.config.ts'
import { launch } from './platform.ts'
import { errorOf, isRecord, recordOf } from './support/runtime.ts'

export type CoverageMetric = 'lines' | 'functions' | 'branches' | 'statements'

export interface RunSummary {
  readonly id: string
  readonly attempt: number
  readonly sha: string
  readonly branch: string
  readonly workflow: string
  readonly url: string
  readonly conclusion: string | null
}

export interface JunitFailure {
  readonly file: string
  readonly name: string
  readonly message: string
}

export interface CoverageViolation {
  readonly file: string
  readonly metric: CoverageMetric
  readonly actual: number
  readonly threshold: number
  readonly deficit: number
}

export interface JobFailure {
  readonly job: string
  readonly step: string
}

export interface StabilityTestFinding {
  readonly file: string
  readonly status: string
  readonly reason: string
}

export interface StabilityRegressionFinding {
  readonly status: string | null
  readonly detail: string
}

export interface StabilityFinding {
  readonly status: string | null
  readonly failing: readonly StabilityTestFinding[]
  readonly regression: StabilityRegressionFinding | null
}

export interface ReliabilitySectionFinding {
  readonly id: string
  readonly title: string
  readonly status: string
  readonly detail: string
  readonly command: string
}

export interface ReliabilityFinding {
  readonly overall: string | null
  readonly failing: readonly ReliabilitySectionFinding[]
}

export interface MutationFinding {
  readonly status: string | null
  readonly score: number | null
  readonly killed: number
  readonly survived: number
  readonly threshold: number | null
  readonly passes: boolean
}

export interface LogExcerpt {
  readonly file: string
  readonly scenario: string
  readonly lines: readonly string[]
}

export interface CiFeedbackReport {
  readonly schemaVersion: 1
  readonly run: RunSummary
  readonly generatedAt: string
  readonly pass: boolean
  readonly jobs: readonly JobFailure[]
  readonly tests: readonly JunitFailure[]
  readonly coverage: readonly CoverageViolation[]
  readonly stability: StabilityFinding
  readonly reliability: ReliabilityFinding
  readonly mutation: MutationFinding | null
  readonly logs: readonly LogExcerpt[]
  readonly infrastructure: boolean
}

interface Evidence {
  readonly tests: readonly JunitFailure[]
  readonly coverage: readonly CoverageViolation[]
  readonly stability: StabilityFinding
  readonly reliability: ReliabilityFinding
  readonly mutation: MutationFinding | null
  readonly logs: readonly LogExcerpt[]
}

const ROOT = resolve(import.meta.dirname, '../..')
const ARTIFACT_ROOT = join(ROOT, '.cache', 'ci')
const DEFAULT_WORKFLOW = 'quality.yml'
const LIST_FIELDS = 'databaseId,status,conclusion,headSha,headBranch,workflowName,url,attempt'
const VIEW_FIELDS = 'databaseId,status,conclusion,headSha,headBranch,workflowName,url,attempt,jobs'
const VIEW_FIELDS_WITHOUT_ATTEMPT =
  'databaseId,status,conclusion,headSha,headBranch,workflowName,url,jobs'
const TEST_FILE_MARKER = 'packages/forgeloop/tests/'
const PACKAGE_MARKER = '/packages/forgeloop/'
const ANSI_PATTERN = /\u001b\[[0-9;]*[A-Za-z]/g
const TESTCASE_PATTERN = /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g
const FAILURE_PATTERN = /<(?:failure|error)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:failure|error)>)/
const COVERAGE_METRICS: readonly CoverageMetric[] = ['lines', 'functions', 'branches', 'statements']
const FALLBACK_COVERAGE_THRESHOLDS: Readonly<Record<CoverageMetric, number>> = {
  lines: 90,
  functions: 95,
  branches: 85,
  statements: 90,
}
const EMPTY_STABILITY: StabilityFinding = { status: null, failing: [], regression: null }
const EMPTY_RELIABILITY: ReliabilityFinding = { overall: null, failing: [] }
const EMPTY_EVIDENCE: Evidence = {
  tests: [],
  coverage: [],
  stability: EMPTY_STABILITY,
  reliability: EMPTY_RELIABILITY,
  mutation: null,
  logs: [],
}

const USAGE = `用法：node scripts/ts/ci-feedback.ts [--run <id>] [--sha <sha>] [--branch <branch>] [--workflow <file>] [--no-download] [--json] [--out <dir>]
       node scripts/ts/ci-feedback.ts --from-dir <工件目录> --run-id <id> [--attempt <n>] [--sha <sha>] [--branch <branch>] [--workflow <name>] [--conclusion <success|failure>] [--json] [--out <dir>]

--from-dir 直接解析已下载的工件目录（调度任务在同一次运行内使用），不调用 gh。
退出码：0=运行结论为 success（全绿）；1=有真实失败；2=基础设施错误（gh 不可用、退出非 0、JSON 无法解析、工件缺失且无法下载）。`

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value)
}

function textOf(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function unknownArrayOf(value: unknown, what: string): readonly unknown[] {
  if (!isUnknownArray(value)) throw new Error(`${what}不是数组`)
  return value
}

function decodeXml(value: string): string {
  return value
    .replace(/&#x([0-9a-fA-F]+);/g, (_match: string, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_match: string, decimal: string) =>
      String.fromCodePoint(Number.parseInt(decimal, 10)),
    )
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
}

function attributesOf(text: string): ReadonlyMap<string, string> {
  const attributes = new Map<string, string>()
  for (const match of text.matchAll(/\b([a-zA-Z_:][\w:.-]*)="([^"]*)"/g)) {
    const key = match[1]
    const value = match[2]
    if (key === undefined || value === undefined) continue
    attributes.set(key, decodeXml(value))
  }
  return attributes
}

function firstLine(value: string): string {
  const normalized = value.replace(ANSI_PATTERN, '').replaceAll('\r', '')
  return (normalized.split('\n')[0] ?? '').trim()
}

function normalizeTestFile(classname: string): string {
  const normalized = classname.replaceAll('\\', '/')
  const index = normalized.indexOf(TEST_FILE_MARKER)
  return index < 0 ? classname : normalized.slice(index)
}

export function parseJunit(xml: string): readonly JunitFailure[] {
  const failures: JunitFailure[] = []
  for (const match of xml.matchAll(TESTCASE_PATTERN)) {
    const attributes = attributesOf(match[1] ?? '')
    const body = match[2] ?? ''
    if (body.trim() === '') continue
    const failure = FAILURE_PATTERN.exec(body)
    if (failure === null) continue
    const failureAttributes = attributesOf(failure[1] ?? '')
    const message = failureAttributes.get('message') ?? failure[2] ?? ''
    failures.push({
      file: normalizeTestFile(attributes.get('classname') ?? ''),
      name: attributes.get('name') ?? '',
      message: firstLine(message),
    })
  }
  return failures
}

function configuredThresholds(): Record<string, unknown> {
  const thresholds = vitestConfig.test?.coverage?.thresholds
  return isRecord(thresholds) ? thresholds : {}
}

function configuredNumber(
  source: Record<string, unknown>,
  metric: CoverageMetric,
  fallback: number,
): number {
  const value = source[metric]
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function thresholdsFor(
  file: string,
  configured: Record<string, unknown>,
): Readonly<Record<CoverageMetric, number>> {
  const thresholds: Record<CoverageMetric, number> = { ...FALLBACK_COVERAGE_THRESHOLDS }
  for (const metric of COVERAGE_METRICS) {
    thresholds[metric] = configuredNumber(configured, metric, FALLBACK_COVERAGE_THRESHOLDS[metric])
  }
  for (const [key, value] of Object.entries(configured)) {
    if (!isRecord(value)) continue
    if (!file.endsWith(`/${key}`)) continue
    for (const metric of COVERAGE_METRICS) {
      thresholds[metric] = Math.max(thresholds[metric], configuredNumber(value, metric, 0))
    }
    break
  }
  return thresholds
}

function normalizeCoverageFile(key: string): string {
  const normalized = key.replaceAll('\\', '/')
  const index = normalized.indexOf(PACKAGE_MARKER)
  return index < 0 ? normalized : normalized.slice(index + 1)
}

function isExcludedCoverageFile(file: string): boolean {
  const normalized = file.replaceAll('\\', '/')
  if (
    normalized.includes('/node_modules/') ||
    normalized.includes('/dist/') ||
    normalized.includes('/coverage/')
  ) {
    return true
  }
  if (normalized.endsWith('.d.ts')) return true
  return basename(normalized).startsWith('__assertion_probe_')
}

function percentageOf(value: unknown): number | null {
  if (!isRecord(value)) return null
  const pct = value['pct']
  return typeof pct === 'number' && Number.isFinite(pct) ? pct : null
}

function roundToCents(value: number): number {
  return Math.round(value * 100) / 100
}

export function coverageViolations(summary: unknown): readonly CoverageViolation[] {
  const report = recordOf(summary, '覆盖率报告')
  const configured = configuredThresholds()
  const violations: CoverageViolation[] = []
  for (const [key, value] of Object.entries(report)) {
    if (key === 'total') continue
    const file = normalizeCoverageFile(key)
    if (isExcludedCoverageFile(file)) continue
    if (!isRecord(value)) continue
    const thresholds = thresholdsFor(file, configured)
    for (const metric of COVERAGE_METRICS) {
      const actual = percentageOf(value[metric])
      if (actual === null) continue
      const threshold = thresholds[metric]
      if (actual >= threshold) continue
      const rounded = roundToCents(actual)
      violations.push({
        file,
        metric,
        actual: rounded,
        threshold,
        deficit: roundToCents(threshold - rounded),
      })
    }
  }
  violations.sort((left, right) => {
    const byFile = left.file.localeCompare(right.file)
    return byFile !== 0
      ? byFile
      : COVERAGE_METRICS.indexOf(left.metric) - COVERAGE_METRICS.indexOf(right.metric)
  })
  return violations
}

export function stabilityFindings(value: unknown): StabilityFinding {
  const raw = isRecord(value) ? value : {}
  const failing: StabilityTestFinding[] = []
  for (const item of unknownArrayOfIfPresent(raw['tests'])) {
    if (!isRecord(item)) continue
    const status = textOf(item['status'])
    if (status === 'PASS') continue
    failing.push({ file: textOf(item['file']), status, reason: textOf(item['reason']) })
  }
  const regressionRaw = raw['regression']
  const regression = isRecord(regressionRaw)
    ? { status: textOrNull(regressionRaw['status']), detail: textOf(regressionRaw['detail']) }
    : null
  return { status: textOrNull(raw['status']), failing, regression }
}

function unknownArrayOfIfPresent(value: unknown): readonly unknown[] {
  return isUnknownArray(value) ? value : []
}

export function reliabilityFindings(value: unknown): ReliabilityFinding {
  const raw = isRecord(value) ? value : {}
  const failing: ReliabilitySectionFinding[] = []
  for (const item of unknownArrayOfIfPresent(raw['sections'])) {
    if (!isRecord(item)) continue
    const status = textOf(item['status'])
    if (status !== 'FAIL' && status !== 'ERROR') continue
    failing.push({
      id: textOf(item['id']),
      title: textOf(item['title']),
      status,
      detail: textOf(item['detail']),
      command: textOf(item['command']),
    })
  }
  return { overall: textOrNull(raw['overall']), failing }
}

/**
 * GitHub Actions 不产出 reliability-advanced.json 时，用本次已上传的稳定性与变异证据
 * 还原可靠性结论：只有真实失败才出现在 failing 里，两者都通过时 overall 为 null。
 */
function stabilityFailureSections(stability: StabilityFinding): ReliabilitySectionFinding[] {
  const status = stability.status
  if (status === 'FAIL' || status === 'ERROR') {
    return [
      {
        id: 'stability',
        title: '稳定性（串行独立运行）',
        status,
        detail:
          stability.failing.length === 0
            ? '稳定性报告未通过'
            : stability.failing.map((test) => `${test.file}：${test.status}`).join('\n'),
        command: 'just stability',
      },
    ]
  }
  const regressionStatus = stability.regression?.status ?? null
  if (regressionStatus === null || regressionStatus === 'PASS') return []
  return [
    {
      id: 'regression',
      title: '已知 flaky 回归（seed 61697261）',
      status: regressionStatus,
      detail: stability.regression?.detail ?? '回归证据未通过',
      command: 'FORGELOOP_PROPERTY_SEED=61697261 just test',
    },
  ]
}

function mutationFailureSection(mutation: MutationFinding | null): ReliabilitySectionFinding[] {
  if (mutation === null || mutation.passes) return []
  return [
    {
      id: 'mutation',
      title: '受控范围变异',
      status: mutation.status ?? 'FAIL',
      detail: `score=${mutation.score ?? '—'} break=${mutation.threshold ?? '—'} survived=${mutation.survived}`,
      command: 'just mutation-incremental scope=controlled',
    },
  ]
}

/**
 * GitHub Actions 不产出 reliability-advanced.json 时，用本次已上传的稳定性与变异证据
 * 还原可靠性结论：只有真实失败才出现在 failing 里，两者都通过时 overall 为 null。
 */
export function derivedReliability(input: {
  readonly stability: StabilityFinding
  readonly mutation: MutationFinding | null
}): ReliabilityFinding {
  const failing = [
    ...stabilityFailureSections(input.stability),
    ...mutationFailureSection(input.mutation),
  ]
  const overall = failing.some((item) => item.status === 'ERROR')
    ? 'ERROR'
    : failing.length > 0
      ? 'FAIL'
      : null
  return { overall, failing }
}

function mutationCountOf(
  totals: Record<string, unknown>,
  statuses: Record<string, unknown>,
  totalKey: string,
  statusKey: string,
): number {
  const fromTotals = numberOrNull(totals[totalKey])
  if (fromTotals !== null) return fromTotals
  return numberOrNull(statuses[statusKey]) ?? 0
}

export function mutationFinding(value: unknown): MutationFinding | null {
  if (!isRecord(value)) return null
  const totals = isRecord(value['totals']) ? value['totals'] : {}
  const statuses = isRecord(value['statuses']) ? value['statuses'] : {}
  const status = textOrNull(value['status'])
  const score = numberOrNull(value['score'])
  const threshold = numberOrNull(value['break'])
  const passes =
    status !== null ? status === 'PASS' : score !== null && threshold !== null && score >= threshold
  return {
    status,
    score,
    killed: mutationCountOf(totals, statuses, 'killed', 'Killed'),
    survived: mutationCountOf(totals, statuses, 'survived', 'Survived'),
    threshold,
    passes,
  }
}

export function parseJobFailures(value: unknown): readonly JobFailure[] {
  if (!isRecord(value)) return []
  const failures: JobFailure[] = []
  for (const job of unknownArrayOfIfPresent(value['jobs'])) {
    if (!isRecord(job)) continue
    const jobName = textOf(job['name'], textOf(job['databaseId']))
    for (const step of unknownArrayOfIfPresent(job['steps'])) {
      if (!isRecord(step)) continue
      if (step['conclusion'] !== 'failure') continue
      failures.push({ job: jobName, step: textOf(step['name']) })
    }
  }
  return failures
}

export function parseRunView(value: unknown): RunSummary {
  const raw = recordOf(value, '运行信息')
  const rawId = raw['databaseId']
  const id =
    typeof rawId === 'number' && Number.isFinite(rawId)
      ? String(rawId)
      : typeof rawId === 'string'
        ? rawId
        : ''
  if (id === '') throw new Error('运行信息缺少 databaseId')
  const attemptValue = numberOrNull(raw['attempt']) ?? numberOrNull(raw['runAttempt'])
  const attempt = attemptValue === null ? 1 : Math.max(1, Math.trunc(attemptValue))
  return {
    id,
    attempt,
    sha: textOf(raw['headSha']),
    branch: textOf(raw['headBranch']),
    workflow: textOf(raw['workflowName']),
    url: textOf(raw['url']),
    conclusion: textOrNull(raw['conclusion']),
  }
}

export function scenarioOf(path: string): string {
  for (const segment of path.replaceAll('\\', '/').split('/')) {
    const match = /^docker-(.+)-evidence-attempt-\d+$/.exec(segment)
    if (match !== null) return match[1] ?? basename(path, '.log')
  }
  return basename(path, '.log')
}

export function logExcerpt(file: string, scenario: string, text: string): LogExcerpt {
  const lines = text.replaceAll('\r\n', '\n').split('\n')
  while (lines.length > 0 && (lines[lines.length - 1] ?? '') === '') lines.pop()
  return { file, scenario, lines: lines.slice(-40) }
}

function reproductionOfTest(failure: JunitFailure): string {
  const file = failure.file.startsWith('packages/forgeloop/')
    ? failure.file.slice('packages/forgeloop/'.length)
    : failure.file
  const name = failure.name.replaceAll('"', '\\"')
  return name === ''
    ? `pnpm --filter forgeloop-dsh exec vitest run ${file}`
    : `pnpm --filter forgeloop-dsh exec vitest run ${file} -t "${name}"`
}

function headerLines(report: CiFeedbackReport): string[] {
  const run = report.run
  return [
    `# CI 修复简报：运行 ${run.id}（attempt ${run.attempt}）`,
    '',
    `- 工作流：${run.workflow === '' ? '未知' : run.workflow}`,
    `- 提交：\`${run.sha === '' ? '未知' : run.sha}\`（分支：${run.branch === '' ? '未知' : run.branch}）`,
    `- 结论：${run.conclusion ?? '未知'}`,
    `- 运行链接：${run.url === '' ? '（无）' : run.url}`,
    `- 生成时间：${report.generatedAt}`,
    `- 通过：${report.pass ? '是' : '否'}${report.infrastructure ? '（基础设施错误，按未通过处理）' : ''}`,
    '',
  ]
}

function jobSection(jobs: readonly JobFailure[]): string[] {
  const lines = [`## 失败作业/步骤（${jobs.length}）`, '']
  for (const job of jobs) {
    lines.push(`- ${job.job}${job.step === '' ? '' : ` / ${job.step}`}`)
  }
  lines.push('')
  return lines
}

function testSection(tests: readonly JunitFailure[]): string[] {
  const lines = [`## P0 行为测试失败（${tests.length}）`, '']
  for (const test of tests) {
    lines.push(`### ${test.file === '' ? '未知文件' : test.file} › ${test.name}`)
    lines.push('')
    lines.push(`- 目标文件：\`${test.file}\``)
    lines.push(`- 复现命令：\`${reproductionOfTest(test)}\``)
    lines.push(`- 失败信息：${test.message === '' ? '（无）' : test.message}`)
    lines.push('- 优先级：P0')
    lines.push('')
  }
  return lines
}

function coverageSection(violations: readonly CoverageViolation[]): string[] {
  const lines = [`## P0 覆盖率越界（${violations.length}）`, '']
  for (const violation of violations) {
    lines.push(
      `- \`${violation.file}\` · ${violation.metric}：实际 ${violation.actual}% < 门槛 ${violation.threshold}%（差 ${violation.deficit}）`,
    )
  }
  lines.push('')
  lines.push('- 复现命令：`just coverage`')
  lines.push('- 优先级：P0')
  lines.push('')
  return lines
}

function stabilitySection(stability: StabilityFinding): string[] {
  const statusFailed = stability.status !== null && stability.status !== 'PASS'
  const regressionFailed = stability.regression !== null && stability.regression.status !== 'PASS'
  if (stability.failing.length === 0 && !statusFailed && !regressionFailed) return []
  const lines = ['## P0 稳定性失败', '']
  if (stability.status !== null && stability.status !== 'PASS') {
    lines.push(`- 总体状态：${stability.status}`)
  }
  for (const test of stability.failing) {
    lines.push(
      `- \`${test.file}\`：${test.status}${test.reason === '' ? '' : `（${test.reason}）`}`,
    )
  }
  if (stability.regression !== null && stability.regression.status !== 'PASS') {
    const detail =
      stability.regression.detail === '' ? '' : `：${firstLine(stability.regression.detail)}`
    lines.push(`- 已知 flaky 回归：${stability.regression.status ?? '未知'}${detail}`)
  }
  lines.push('')
  lines.push('- 复现命令：`just stability`')
  lines.push('- 优先级：P0')
  lines.push('')
  return lines
}

function reliabilitySection(reliability: ReliabilityFinding): string[] {
  if (reliability.failing.length === 0) return []
  const lines = [`## P0 可靠性门禁失败（${reliability.failing.length}）`, '']
  for (const item of reliability.failing) {
    const title = item.title === '' ? item.id : item.title
    const detail = item.detail === '' ? '' : ` — ${firstLine(item.detail)}`
    lines.push(`- ${title}（${item.id}）：${item.status}${detail}`)
    lines.push(
      `  - 复现命令：\`${item.command === '' ? 'just reliability-advanced' : item.command}\``,
    )
    lines.push('  - 优先级：P0')
  }
  lines.push('')
  return lines
}

function mutationSection(mutation: MutationFinding): string[] {
  return [
    '## P1 变异测试未达标',
    '',
    `- 状态：${mutation.status ?? '未知'}`,
    `- 得分：${mutation.score === null ? '未知' : `${mutation.score}%`}（break ${mutation.threshold === null ? '未知' : `${mutation.threshold}%`}）`,
    `- killed ${mutation.killed} / survived ${mutation.survived}`,
    '- 复现命令：`just mutation-incremental`',
    '- 优先级：P1',
    '',
  ]
}

function logSection(logs: readonly LogExcerpt[]): string[] {
  const lines = [`## P1 失败日志（${logs.length}，各取最后 40 行）`, '']
  for (const log of logs) {
    lines.push(`### ${log.file}`)
    lines.push('')
    lines.push(`- 复现命令：\`just ${log.scenario}\``)
    lines.push('- 优先级：P1')
    lines.push('')
    lines.push('```text')
    lines.push(...log.lines)
    lines.push('```')
    lines.push('')
  }
  return lines
}

function failureSections(report: CiFeedbackReport): string[] {
  const lines: string[] = []
  if (report.jobs.length > 0) lines.push(...jobSection(report.jobs))
  if (report.tests.length > 0) lines.push(...testSection(report.tests))
  if (report.coverage.length > 0) lines.push(...coverageSection(report.coverage))
  lines.push(...stabilitySection(report.stability))
  lines.push(...reliabilitySection(report.reliability))
  if (report.mutation !== null && !report.mutation.passes) {
    lines.push(...mutationSection(report.mutation))
  }
  if (report.logs.length > 0) lines.push(...logSection(report.logs))
  if (lines.length === 0) {
    lines.push(
      '## 未定位到具体失败项',
      '',
      '已采集的证据里没有可解析的失败项；请结合作业日志人工复核，缺失证据不能记作通过。',
      '',
    )
  }
  return lines
}

export function renderBrief(report: CiFeedbackReport): string {
  const lines = headerLines(report)
  if (report.pass) {
    lines.push('本次运行全部通过（全绿），无待修复项。', '')
    return lines.join('\n')
  }
  lines.push(...failureSections(report))
  return lines.join('\n')
}

interface CommandResult {
  readonly ok: boolean
  readonly stdout: string
  readonly stderr: string
  readonly code: number | null
  readonly spawnError: string
}

function runProcess(target: string, args: readonly string[], timeoutMs = 180_000): CommandResult {
  const command = launch(target, args)
  const result = spawnSync(command.file, [...command.args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    ...(command.spawnOptions ?? {}),
  })
  return {
    ok: result.status === 0 && result.error === undefined,
    stdout: result.stdout,
    stderr: result.stderr,
    code: result.status,
    spawnError: result.error === undefined ? '' : result.error.message,
  }
}

function detailOf(result: CommandResult): string {
  const stderr = result.stderr.trim()
  if (stderr !== '') return stderr.split('\n').slice(0, 3).join(' ')
  if (result.spawnError !== '') return result.spawnError
  return `退出码 ${String(result.code)}`
}

function parseJsonText(text: string, what: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed
  } catch {
    throw new Error(`${what}不是合法 JSON`)
  }
}

function ghJson(args: readonly string[]): unknown {
  const result = runProcess('gh', args)
  if (!result.ok) throw new Error(`gh ${args.slice(0, 2).join(' ')} 失败：${detailOf(result)}`)
  return parseJsonText(result.stdout, 'gh 输出')
}

function readGitHead(): string {
  const result = runProcess('git', ['rev-parse', 'HEAD'])
  if (!result.ok) throw new Error(`无法读取当前提交：${detailOf(result)}`)
  const head = result.stdout.trim()
  if (head === '') throw new Error('git rev-parse HEAD 没有输出')
  return head
}

function runIdOf(record: Record<string, unknown>): string {
  const raw = record['databaseId']
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw)
  if (typeof raw === 'string' && raw !== '') return raw
  throw new Error('运行信息缺少 databaseId')
}

function resolveRunId(options: CliOptions): string {
  if (options.run !== null) return options.run
  const args = [
    'run',
    'list',
    '--workflow',
    options.workflow,
    '--limit',
    '1',
    '--json',
    LIST_FIELDS,
  ]
  if (options.branch !== null && options.sha === null) {
    args.push('--branch', options.branch)
  } else {
    args.push('--commit', options.sha === null ? readGitHead() : options.sha)
  }
  const list = ghJson(args)
  const entries = unknownArrayOf(list, '运行列表')
  const first = entries[0]
  if (first === undefined) {
    throw new Error(`没有找到 ${options.workflow} 的运行（按提交或分支过滤）`)
  }
  return runIdOf(recordOf(first, '运行列表条目'))
}

function loadRunView(options: CliOptions): Record<string, unknown> {
  const runId = resolveRunId(options)
  const preferred = runProcess('gh', ['run', 'view', runId, '--json', VIEW_FIELDS])
  if (preferred.ok) return recordOf(parseJsonText(preferred.stdout, 'gh 输出'), '运行信息')
  // gh 的 JSON 字段名是 attempt；runAttempt 仅作旧版本兼容。
  const fallback = runProcess('gh', ['run', 'view', runId, '--json', VIEW_FIELDS_WITHOUT_ATTEMPT])
  if (!fallback.ok) throw new Error(`gh run view ${runId} 失败：${detailOf(fallback)}`)
  return recordOf(parseJsonText(fallback.stdout, 'gh 输出'), '运行信息')
}

function isNonEmptyDir(path: string): boolean {
  try {
    return readdirSync(path).length > 0
  } catch {
    return false
  }
}

function ensureArtifactDir(summary: RunSummary, options: CliOptions): string {
  const dir = join(ARTIFACT_ROOT, `${summary.id}-${summary.attempt}`)
  if (isNonEmptyDir(dir)) return dir
  if (options.noDownload) {
    throw new Error(`--no-download 且工件目录不存在或为空：${dir}`)
  }
  const result = runProcess('gh', ['run', 'download', summary.id, '--dir', dir], 600_000)
  if (!result.ok) throw new Error(`gh run download ${summary.id} 失败：${detailOf(result)}`)
  if (!isNonEmptyDir(dir)) throw new Error(`工件下载后目录为空：${dir}`)
  return dir
}

function statsOf(path: string): Stats | null {
  try {
    return statSync(path)
  } catch {
    return null
  }
}

function readdirOf(path: string): readonly string[] {
  try {
    return readdirSync(path).sort()
  } catch {
    return []
  }
}

function walkFiles(root: string, depth = 8): readonly string[] {
  const files: string[] = []
  const visit = (dir: string, remaining: number): void => {
    for (const entry of readdirOf(dir)) {
      const absolute = join(dir, entry)
      const stats = statsOf(absolute)
      if (stats === null) continue
      if (stats.isDirectory()) {
        if (remaining > 0) visit(absolute, remaining - 1)
        continue
      }
      if (stats.isFile()) files.push(absolute)
    }
  }
  visit(root, depth)
  return files
}

function groupByBasename(files: readonly string[]): ReadonlyMap<string, readonly string[]> {
  const groups = new Map<string, string[]>()
  for (const file of files) {
    const name = basename(file)
    const existing = groups.get(name)
    if (existing === undefined) groups.set(name, [file])
    else existing.push(file)
  }
  return groups
}

function relativeArtifactPath(root: string, path: string): string {
  return relative(root, path).replaceAll('\\', '/')
}

function readText(path: string): string {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    throw new Error(`无法读取工件文件：${path}`)
  }
}

function readJsonFile(path: string): unknown {
  const text = readText(path)
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed
  } catch {
    throw new Error(`无法解析工件 JSON：${path}`)
  }
}

function firstJson(paths: readonly string[]): unknown | null {
  let lastError: Error | null = null
  for (const path of paths) {
    try {
      return readJsonFile(path)
    } catch (error) {
      lastError = errorOf(error)
    }
  }
  if (lastError !== null) throw lastError
  return null
}

function uniqueOf<T>(items: readonly T[], keyOf: (item: T) => string): T[] {
  const seen = new Set<string>()
  const result: T[] = []
  for (const item of items) {
    const key = keyOf(item)
    if (seen.has(key)) continue
    seen.add(key)
    result.push(item)
  }
  return result
}

function logPathsOf(byName: ReadonlyMap<string, readonly string[]>): readonly string[] {
  const paths: string[] = []
  for (const [name, entries] of byName) {
    if (name.endsWith('.log')) paths.push(...entries)
  }
  return paths.sort()
}

function collectEvidenceFrom(dir: string): Evidence {
  const byName = groupByBasename(walkFiles(dir))
  const junitPaths = byName.get('junit.xml') ?? []
  const coveragePaths = byName.get('coverage-summary.json') ?? []
  const stabilityPaths = byName.get('stability.json') ?? []
  const reliabilityPaths = byName.get('reliability-advanced.json') ?? []
  const mutationPaths = byName.get('mutation-incremental.json') ?? []
  const logPaths = logPathsOf(byName)
  const artifactCount =
    junitPaths.length +
    coveragePaths.length +
    stabilityPaths.length +
    reliabilityPaths.length +
    mutationPaths.length +
    logPaths.length
  if (artifactCount === 0) {
    throw new Error(
      `运行结论不是 success，但工件里没有可识别证据（junit.xml / coverage-summary.json / stability.json / reliability-advanced.json / mutation-incremental.json / *.log）：${dir}`,
    )
  }
  const tests = uniqueOf(
    junitPaths.flatMap((path) => parseJunit(readText(path))),
    (item) => `${item.file}\u0000${item.name}\u0000${item.message}`,
  )
  const coverage = uniqueOf(
    coveragePaths.flatMap((path) => coverageViolations(readJsonFile(path))),
    (item) => `${item.file}\u0000${item.metric}`,
  )
  const stabilityRaw = firstJson(stabilityPaths)
  const reliabilityRaw = firstJson(reliabilityPaths)
  const mutationRaw = firstJson(mutationPaths)
  const stability = stabilityRaw === null ? EMPTY_STABILITY : stabilityFindings(stabilityRaw)
  const mutation = mutationRaw === null ? null : mutationFinding(mutationRaw)
  const logs = logPaths.map((path) => {
    const relativePath = relativeArtifactPath(dir, path)
    return logExcerpt(relativePath, scenarioOf(relativePath), readText(path))
  })
  return {
    tests,
    coverage,
    stability,
    reliability:
      reliabilityRaw === null
        ? derivedReliability({ stability, mutation })
        : reliabilityFindings(reliabilityRaw),
    mutation,
    logs,
  }
}

interface ReportInput {
  readonly summary: RunSummary
  readonly jobs: readonly JobFailure[]
  readonly evidence: Evidence
  readonly infrastructure: boolean
}

function buildReport(input: ReportInput): CiFeedbackReport {
  return {
    schemaVersion: 1,
    run: input.summary,
    generatedAt: new Date().toISOString(),
    pass: input.summary.conclusion === 'success',
    jobs: input.jobs,
    tests: input.evidence.tests,
    coverage: input.evidence.coverage,
    stability: input.evidence.stability,
    reliability: input.evidence.reliability,
    mutation: input.evidence.mutation,
    logs: input.evidence.logs,
    infrastructure: input.infrastructure,
  }
}

function writeReport(report: CiFeedbackReport, options: CliOptions, print = true): void {
  const outDir =
    options.out === null ? join(ROOT, 'reports', 'ci-feedback') : resolve(ROOT, options.out)
  mkdirSync(outDir, { recursive: true })
  const jsonPath = join(outDir, `${report.run.id}.json`)
  const markdownPath = join(outDir, `${report.run.id}.md`)
  const brief = renderBrief(report)
  writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  writeFileSync(markdownPath, `${brief}\n`, 'utf8')
  if (!print) return
  if (options.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
    return
  }
  process.stdout.write(`${brief}\n`)
  process.stdout.write(`报告：${relative(ROOT, jsonPath)}\n`)
  process.stdout.write(`简报：${relative(ROOT, markdownPath)}\n`)
}

interface CliOptions {
  readonly run: string | null
  readonly sha: string | null
  readonly branch: string | null
  readonly workflow: string
  readonly noDownload: boolean
  readonly json: boolean
  readonly out: string | null
  readonly fromDir: string | null
  readonly runId: string | null
  readonly attempt: number
  readonly conclusion: string
}

type ParsedArguments =
  { readonly help: true } | { readonly help: false; readonly options: CliOptions }

function valueAt(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1]
  if (value === undefined || value.startsWith('-')) throw new Error(`${flag} 缺少参数值`)
  return value
}

function positiveInteger(value: string, flag: string): number {
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`${flag} 必须是正整数`)
  return parsed
}

const LOCAL_CONCLUSIONS = ['success', 'failure', 'cancelled', 'timed_out', 'startup_failure']

export function localSummary(input: {
  readonly runId: string
  readonly attempt: number
  readonly sha: string
  readonly branch: string
  readonly workflow: string
  readonly conclusion: string
}): RunSummary {
  if (!LOCAL_CONCLUSIONS.includes(input.conclusion)) {
    throw new Error(`无法识别的运行结论：${input.conclusion}`)
  }
  return {
    id: input.runId,
    attempt: input.attempt,
    sha: input.sha,
    branch: input.branch,
    workflow: input.workflow,
    url: '',
    conclusion: input.conclusion,
  }
}

export function localReport(input: {
  readonly dir: string
  readonly summary: RunSummary
}): CiFeedbackReport {
  const absolute = resolve(ROOT, input.dir)
  if (!isNonEmptyDir(absolute)) {
    throw new Error(`工件目录不存在或为空：${absolute}`)
  }
  const evidence = collectEvidenceFrom(absolute)
  return buildReport({ summary: input.summary, jobs: [], evidence, infrastructure: false })
}

interface LocalArguments {
  readonly fromDir: string | null
  readonly runId: string | null
  readonly attempt: number
  readonly conclusion: string
  readonly rest: readonly string[]
}

function splitLocalArguments(argv: readonly string[]): LocalArguments {
  const rest: string[] = []
  let fromDir: string | null = null
  let runId: string | null = null
  let attempt = 1
  let conclusion = 'failure'
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? ''
    const value = argv[index + 1]
    const take = (): string => {
      if (value === undefined || value.startsWith('-')) throw new Error(`${arg} 缺少参数值`)
      return value
    }
    if (arg === '--from-dir') {
      fromDir = take()
      index += 1
    } else if (arg === '--run-id') {
      runId = take()
      index += 1
    } else if (arg === '--attempt') {
      attempt = positiveInteger(take(), arg)
      index += 1
    } else if (arg === '--conclusion') {
      conclusion = take()
      index += 1
    } else {
      rest.push(arg)
    }
  }
  return { fromDir, runId, attempt, conclusion, rest }
}

function parseArguments(argv: readonly string[]): ParsedArguments {
  const local = splitLocalArguments(argv)
  const args = local.rest
  let run: string | null = null
  let sha: string | null = null
  let branch: string | null = null
  let workflow = DEFAULT_WORKFLOW
  let out: string | null = null
  let noDownload = false
  let json = false
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? ''
    switch (arg) {
      case '--help':
      case '-h':
        return { help: true }
      case '--run':
        run = valueAt(args, index, '--run')
        index += 1
        break
      case '--sha':
        sha = valueAt(args, index, '--sha')
        index += 1
        break
      case '--branch':
        branch = valueAt(args, index, '--branch')
        index += 1
        break
      case '--workflow':
        workflow = valueAt(args, index, '--workflow')
        index += 1
        break
      case '--out':
        out = valueAt(args, index, '--out')
        index += 1
        break
      case '--no-download':
        noDownload = true
        break
      case '--json':
        json = true
        break
      default:
        throw new Error(`未知参数：${arg}`)
    }
  }
  if (local.fromDir !== null && local.runId === null) {
    throw new Error('--from-dir 需要同时提供 --run-id')
  }
  return {
    help: false,
    options: {
      run,
      sha,
      branch,
      workflow,
      noDownload,
      json,
      out,
      fromDir: local.fromDir,
      runId: local.runId,
      attempt: local.attempt,
      conclusion: local.conclusion,
    },
  }
}

function runFeedback(options: CliOptions): number {
  if (options.fromDir !== null && options.runId !== null) {
    const report = localReport({
      dir: options.fromDir,
      summary: localSummary({
        runId: options.runId,
        attempt: options.attempt,
        sha: options.sha ?? '',
        branch: options.branch ?? '',
        workflow: options.workflow,
        conclusion: options.conclusion,
      }),
    })
    writeReport(report, options)
    return report.pass ? 0 : 1
  }
  const view = loadRunView(options)
  const summary = parseRunView(view)
  const jobs = parseJobFailures(view)
  if (summary.conclusion === 'success') {
    writeReport(
      buildReport({ summary, jobs, evidence: EMPTY_EVIDENCE, infrastructure: false }),
      options,
    )
    return 0
  }
  let evidence: Evidence
  try {
    evidence = collectEvidenceFrom(ensureArtifactDir(summary, options))
  } catch (error) {
    writeReport(
      buildReport({ summary, jobs, evidence: EMPTY_EVIDENCE, infrastructure: true }),
      options,
      false,
    )
    throw error
  }
  writeReport(buildReport({ summary, jobs, evidence, infrastructure: false }), options)
  return 1
}

function main(argv: readonly string[]): number {
  const json = argv.includes('--json')
  try {
    const parsed = parseArguments(argv)
    if (parsed.help) {
      process.stdout.write(`${USAGE}\n`)
      return 0
    }
    return runFeedback(parsed.options)
  } catch (error) {
    const message = errorOf(error).message
    if (json) {
      process.stdout.write(`${JSON.stringify({ infrastructure: true, error: message }, null, 2)}\n`)
    } else {
      process.stderr.write(`[ci-feedback] ${message}\n`)
    }
    return 2
  }
}

const entry = process.argv[1]
if (entry !== undefined && entry !== '' && resolve(entry) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)))
}
