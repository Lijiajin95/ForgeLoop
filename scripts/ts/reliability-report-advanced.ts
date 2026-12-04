#!/usr/bin/env node
/**
 * 进阶可靠性报告：真实运行并汇总 registry / 稳定性 / 属性 / 状态机 / 场景 / 回归 / 覆盖率 / 增量变异。
 *
 * 用法：
 *   node scripts/ts/reliability-report-advanced.ts
 *   node scripts/ts/reliability-report-advanced.ts --scope controlled   # 受控范围变异
 *
 * 输出：
 *   reports/reliability-advanced.json（机器可读，reports/ 已被忽略）
 *   控制台 Markdown 摘要
 *
 * 状态只有 PASS / FAIL / ERROR / NOT_APPLICABLE：
 * - ERROR（工具没跑起来、报告缺失、JSON 不可解析）一律不算 PASS；
 * - NOT_APPLICABLE 必须带理由，且总体不计为该项通过。
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import vitestConfig from '../../packages/forgeloop/vitest.config.ts'
import {
  loadContract,
  REPORTS,
  ROOT,
  run,
  runVitestFiles,
  writeJson,
  type Status,
} from './reliability-lib.ts'
import { isRecord } from './support/runtime.ts'

interface Section {
  readonly id: string
  readonly title: string
  readonly status: Status
  readonly numerator: number | null
  readonly denominator: number | null
  readonly unit: string
  readonly scope: string
  readonly command: string
  readonly durationMs: number | null
  readonly at: string
  readonly detail: string
  readonly reportPath: string | null
}

const contract = loadContract()
const scopeArgIndex = process.argv.indexOf('--scope')
const mutationScope =
  scopeArgIndex >= 0 ? (process.argv[scopeArgIndex + 1] ?? 'incremental') : 'incremental'
const startedAt = Date.now()

function gitText(args: readonly string[]): string {
  const result = run('git', args, { cwd: ROOT, timeoutMs: 30_000 })
  return result.ok ? result.stdout.trim() : ''
}

function resolveBase(): string {
  const configuredBase = process.env['FORGELOOP_BASE']
  if (configuredBase !== undefined && configuredBase !== '') {
    const resolved = gitText(['rev-parse', configuredBase])
    if (resolved !== '') return resolved
  }
  for (const candidate of ['origin/main', 'main', 'HEAD~1']) {
    const base = gitText(['merge-base', candidate, 'HEAD'])
    if (base !== '') return base
  }
  return gitText(['rev-parse', 'HEAD'])
}

function readJson(path: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

function section(input: Omit<Section, 'at'>): Section {
  return { ...input, at: new Date().toISOString() }
}

function envOr(name: string, fallback: string): string {
  const value = process.env[name]
  return value === undefined || value === '' ? fallback : value
}

function testPassed(test: unknown): boolean {
  return isRecord(test) && test['status'] === 'PASS'
}

function testAttempts(test: unknown): unknown[] {
  if (!isRecord(test)) return []
  const attempts = test['attempts']
  return Array.isArray(attempts) ? attempts : []
}

interface GateSpec {
  readonly id: string
  readonly title: string
  readonly command: string
  readonly args: readonly string[]
  readonly unit: string
  readonly scope: string
  readonly reportPath: string | null
}

interface GateMeasurement {
  status: Status
  numerator: number | null
  denominator: number | null
  detail: string[]
}

function statusFromReportedStatus(status: Status, reported: unknown): Status {
  if (reported === undefined) return status
  if (reported === 'ERROR') return 'ERROR'
  if (reported === 'FAIL') return 'FAIL'
  if (reported === 'NOT_APPLICABLE') return status === 'PASS' ? 'NOT_APPLICABLE' : status
  if (reported === 'PASS') return status
  return status === 'PASS' ? 'ERROR' : status
}

function gateMeasurement(
  report: Record<string, unknown> | null,
  resultOk: boolean,
): GateMeasurement {
  const measured: GateMeasurement = {
    status: resultOk ? 'PASS' : 'FAIL',
    numerator: null,
    denominator: null,
    detail: [],
  }
  if (report === null) return measured
  measured.status = statusFromReportedStatus(measured.status, report['status'])
  applyCounts(measured, report)
  if (typeof report['reason'] === 'string') measured.detail.push(report['reason'])
  if (typeof report['detail'] === 'string' && report['detail'].trim() !== '') {
    measured.detail.push(report['detail'])
  }
  applyMutationMetrics(measured, report)
  return measured
}

function applyCounts(measured: GateMeasurement, report: Record<string, unknown>): void {
  const counts = report['counts']
  if (!isRecord(counts) || typeof counts['total'] !== 'number') return
  measured.numerator = typeof counts['passed'] === 'number' ? counts['passed'] : null
  measured.denominator = counts['total']
}

function applyMutationMetrics(measured: GateMeasurement, report: Record<string, unknown>): void {
  if (typeof report['score'] === 'number' || report['score'] === null) {
    const totals = report['totals']
    measured.numerator =
      isRecord(totals) &&
      typeof totals['killed'] === 'number' &&
      typeof totals['timeout'] === 'number'
        ? totals['killed'] + totals['timeout']
        : null
    measured.denominator = typeof report['denominator'] === 'number' ? report['denominator'] : null
    if (typeof report['score'] === 'number') {
      measured.detail.push(`有效变异得分 ${report['score']}%`)
    }
    const survivors = report['criticalSurvivors']
    if (Array.isArray(survivors)) {
      measured.detail.push(`关键存活 ${survivors.length}`)
    }
  }
}

function runGateScript(spec: GateSpec): Section {
  const result = run(process.execPath, spec.args, { cwd: ROOT, timeoutMs: 60 * 60_000 })
  const report =
    spec.reportPath !== null && existsSync(join(ROOT, spec.reportPath))
      ? readJson(join(ROOT, spec.reportPath))
      : null
  const measured = gateMeasurement(report, result.ok)
  if (spec.reportPath !== null && report === null && !result.ok) {
    measured.status = 'ERROR'
    measured.detail.push('门禁进程失败且缺少机器可读报告')
  }
  if (!result.ok && measured.status === 'PASS') measured.status = 'FAIL'
  if (result.timedOut) measured.status = 'ERROR'
  if (!result.ok) {
    const tailText = `${result.stdout}\n${result.stderr}`.trim().split('\n').slice(-10).join('\n')
    if (tailText !== '') measured.detail.push(tailText)
  }
  return section({
    id: spec.id,
    title: spec.title,
    status: measured.status,
    numerator: measured.numerator,
    denominator: measured.denominator,
    unit: spec.unit,
    scope: spec.scope,
    command: spec.command,
    durationMs: result.durationMs,
    detail: measured.detail.join('\n'),
    reportPath: spec.reportPath,
  })
}

// ---------------------------------------------------------------- 1. 清单
const registry = runGateScript({
  id: 'registry',
  title: '可靠性清单校验',
  command: 'node scripts/ts/reliability-registry.ts',
  args: ['scripts/ts/reliability-registry.ts'],
  unit: 'checks',
  scope: 'contracts/reliability.json',
  reportPath: null,
})
const registrySection: Section = {
  ...registry,
  numerator: registry.status === 'PASS' ? 1 : 0,
  denominator: 1,
  detail: registry.detail || '结构、文件、门禁/NA、状态机闭包与变异门槛一致',
}

// ---------------------------------------------------------------- 2. 属性
const properties = runGateScript({
  id: 'properties',
  title: '属性测试',
  command: 'node scripts/ts/reliability-tests.ts properties',
  args: ['scripts/ts/reliability-tests.ts', 'properties'],
  unit: 'property tests',
  scope: `${contract.invariants.length} invariants, seed ${envOr(
    'FORGELOOP_PROPERTY_SEED',
    String(contract.stability.seed),
  )}, runs>=${envOr('FORGELOOP_PROPERTY_RUNS', '200')}`,
  reportPath: 'reports/reliability-properties-tests.json',
})

// ---------------------------------------------------------------- 3/4. 状态机与场景
const stateMachines = runGateScript({
  id: 'state-machine',
  title: '状态机测试',
  command: 'node scripts/ts/reliability-tests.ts state-machine',
  args: ['scripts/ts/reliability-tests.ts', 'state-machine'],
  unit: 'state machine tests',
  scope: `${contract.state_machines.length} machines`,
  reportPath: 'reports/reliability-state-machine-tests.json',
})
const scenarios = runGateScript({
  id: 'scenarios',
  title: 'P0 边界与异常场景',
  command: 'node scripts/ts/reliability-tests.ts scenarios',
  args: ['scripts/ts/reliability-tests.ts', 'scenarios'],
  unit: 'scenario tests',
  scope: `${contract.scenarios.length} scenarios`,
  reportPath: 'reports/reliability-scenarios-tests.json',
})

// ---------------------------------------------------------------- 5. 回归（已知 flaky seed）
const regressionOutcome = runVitestFiles(
  [
    'packages/forgeloop/tests/property-invariants.test.ts',
    'packages/forgeloop/tests/property-invariants-advanced.test.ts',
  ],
  {
    group: 'regression-seed-61697261',
    env: {
      FORGELOOP_PROPERTY_RUNS: process.env['FORGELOOP_PROPERTY_RUNS'] ?? '200',
      FORGELOOP_PROPERTY_SEED: '61697261',
    },
  },
)
const regression = section({
  id: 'regression',
  title: '已知 flaky 回归（seed 61697261）',
  status: regressionOutcome.status,
  numerator: regressionOutcome.counts.passed,
  denominator: regressionOutcome.counts.total,
  unit: 'property tests',
  scope: 'property-invariants + advanced, fixed seed 61697261',
  command: 'vitest run <property files> FORGELOOP_PROPERTY_SEED=61697261',
  durationMs: regressionOutcome.durationMs,
  detail: regressionOutcome.detail || '原失败 seed 下属性测试通过',
  reportPath: relative(ROOT, join(REPORTS, 'reliability-regression-seed-61697261.json')),
})

// ---------------------------------------------------------------- 6. 稳定性
const stabilityRun = run(process.execPath, ['scripts/ts/stability.ts'], {
  cwd: ROOT,
  timeoutMs: 60 * 60_000,
})
const stabilityReport = readJson(join(REPORTS, 'stability.json'))
let stabilityStatus: Status
let stabilityDetail: string
let stabilityNumerator: number | null = null
let stabilityDenominator: number | null = null
if (stabilityReport) {
  const rawStatus = stabilityReport['status']
  const reported = typeof rawStatus === 'string' ? rawStatus : ''
  stabilityStatus =
    reported === 'PASS' || reported === 'FAIL' || reported === 'ERROR' ? reported : 'ERROR'
  const rawTests = stabilityReport['tests']
  const tests: unknown[] = Array.isArray(rawTests) ? rawTests : []
  stabilityDenominator = tests.length
  stabilityNumerator = tests.filter(testPassed).length
  const attempts = tests.flatMap(testAttempts)
  stabilityDetail = `${tests.length} 个文件 × ${String(stabilityReport['rounds'])} 轮，共 ${attempts.length} 次；失败 ${
    stabilityRun.ok ? 0 : 1
  }`
} else {
  stabilityStatus = 'ERROR'
  stabilityDetail = '未生成 reports/stability.json'
}
if (stabilityRun.timedOut) stabilityStatus = 'ERROR'
const stability = section({
  id: 'stability',
  title: '稳定性（串行独立运行）',
  status: stabilityStatus,
  numerator: stabilityNumerator,
  denominator: stabilityDenominator,
  unit: 'test files',
  scope: `${contract.stability.rounds} rounds, serial, isolated TMPDIR`,
  command: 'node scripts/ts/stability.ts',
  durationMs: stabilityRun.durationMs,
  detail: stabilityDetail,
  reportPath: 'reports/stability.json',
})

// ---------------------------------------------------------------- 7. 变异
const mutation = runGateScript({
  id: 'mutation',
  title: '增量/受控变异',
  command: `node scripts/ts/mutation-incremental.ts --scope ${mutationScope}`,
  args: ['scripts/ts/mutation-incremental.ts', '--scope', mutationScope],
  unit: 'effective mutants',
  scope: `scope=${mutationScope}, break=${contract.mutation.break}`,
  reportPath: 'reports/mutation-incremental.json',
})

// ---------------------------------------------------------------- 8. 覆盖率（最近一次真实运行）
interface CoverageFile {
  readonly path: string
  readonly lines: number | null
  readonly functions: number | null
  readonly branches: number | null
}

function coverageFallback(input: {
  reportPath: string
  status: Status
  numerator: number | null
  denominator: number | null
  scope: string
  detail: string
}): Section {
  return section({
    id: 'coverage',
    title: '逐文件覆盖率',
    status: input.status,
    numerator: input.numerator,
    denominator: input.denominator,
    unit: 'source files',
    scope: input.scope,
    command: 'make coverage',
    durationMs: null,
    detail: input.detail,
    reportPath: input.reportPath,
  })
}

function pctOf(metrics: unknown, name: string): number | null {
  if (!isRecord(metrics)) return null
  const metric = metrics[name]
  if (!isRecord(metric)) return null
  const pct = metric['pct']
  return typeof pct === 'number' ? pct : null
}

function coverageFilesOf(raw: Record<string, unknown>): CoverageFile[] {
  const files: CoverageFile[] = []
  for (const [key, value] of Object.entries(raw)) {
    if (key === 'total') continue
    const rel = relative(ROOT, key).split('\\').join('/')
    if (!rel.startsWith('packages/forgeloop/src/')) continue
    files.push({
      path: rel,
      lines: pctOf(value, 'lines'),
      functions: pctOf(value, 'functions'),
      branches: pctOf(value, 'branches'),
    })
  }
  return files
}

function expectedThresholds(
  configured: Record<string, unknown>,
  defaults: { lines: number; functions: number; branches: number },
  path: string,
): { lines: number; functions: number; branches: number } {
  const overrideKey = Object.keys(configured).find(
    (key) =>
      !['lines', 'functions', 'branches', 'statements', 'perFile'].includes(key) &&
      path.endsWith(`/${key}`),
  )
  const rawOverride = overrideKey === undefined ? undefined : configured[overrideKey]
  const override = isRecord(rawOverride) ? rawOverride : {}
  return {
    lines: typeof override['lines'] === 'number' ? override['lines'] : defaults.lines,
    functions:
      typeof override['functions'] === 'number' ? override['functions'] : defaults.functions,
    branches: typeof override['branches'] === 'number' ? override['branches'] : defaults.branches,
  }
}

function filePasses(file: CoverageFile, expected: ReturnType<typeof expectedThresholds>): boolean {
  return (
    file.lines !== null &&
    file.functions !== null &&
    file.branches !== null &&
    file.lines >= expected.lines &&
    file.functions >= expected.functions &&
    file.branches >= expected.branches
  )
}

function coverageSection(): Section {
  const reportPath = 'packages/forgeloop/coverage/coverage-summary.json'
  const absolute = join(ROOT, reportPath)
  if (!existsSync(absolute)) {
    return coverageFallback({
      reportPath,
      status: 'NOT_APPLICABLE',
      numerator: null,
      denominator: null,
      scope: 'make coverage（独立门禁）',
      detail:
        '本次未生成 coverage-summary.json；覆盖率由 make coverage 单独门禁，未运行不记为通过。',
    })
  }
  const ageMs = Date.now() - statSync(absolute).mtimeMs
  if (ageMs > 24 * 60 * 60 * 1000) {
    return coverageFallback({
      reportPath,
      status: 'NOT_APPLICABLE',
      numerator: null,
      denominator: null,
      scope: 'make coverage（独立门禁）',
      detail: '覆盖率报告超过 24 小时，未用于本次结论；请先运行 make coverage。',
    })
  }
  const raw = readJson(absolute)
  if (raw === null) {
    return coverageFallback({
      reportPath,
      status: 'ERROR',
      numerator: 0,
      denominator: 0,
      scope: 'make coverage',
      detail: '覆盖率报告无法解析',
    })
  }
  const rawThresholds: unknown = vitestConfig.test?.coverage?.thresholds
  const configured = isRecord(rawThresholds) ? rawThresholds : {}
  const defaults = {
    lines: typeof configured['lines'] === 'number' ? configured['lines'] : 90,
    functions: typeof configured['functions'] === 'number' ? configured['functions'] : 95,
    branches: typeof configured['branches'] === 'number' ? configured['branches'] : 85,
  }
  const files = coverageFilesOf(raw)
  const passing = files.filter((file) =>
    filePasses(file, expectedThresholds(configured, defaults, file.path)),
  )
  const failing = files.filter((file) => !passing.includes(file))
  const generatedAt = new Date(statSync(absolute).mtimeMs).toISOString()
  const failingText = failing.map((file) => file.path).join('、')
  return section({
    id: 'coverage',
    title: '逐文件覆盖率',
    status: files.length > 0 && failing.length === 0 ? 'PASS' : 'FAIL',
    numerator: passing.length,
    denominator: files.length,
    unit: 'source files',
    scope: `per-file lines>=${defaults.lines} functions>=${defaults.functions} branches>=${defaults.branches}`,
    command: 'make coverage',
    durationMs: null,
    detail:
      files.length === 0
        ? '报告中没有任何 src 文件'
        : `覆盖报告生成于 ${generatedAt}；未达标：${failingText === '' ? '无' : failingText}`,
    reportPath,
  })
}
const coverage = coverageSection()

const sections = [
  registrySection,
  stability,
  properties,
  stateMachines,
  scenarios,
  regression,
  mutation,
  coverage,
]

const errorSections = sections.filter((item) => item.status === 'ERROR')
const failedSections = sections.filter((item) => item.status === 'FAIL')
const notApplicable = sections.filter((item) => item.status === 'NOT_APPLICABLE')
const overall: Status =
  errorSections.length > 0 ? 'ERROR' : failedSections.length > 0 ? 'FAIL' : 'PASS'

const base = resolveBase()
const head = gitText(['rev-parse', 'HEAD'])
const registrySha = createHash('sha256')
  .update(readFileSync(join(ROOT, 'contracts', 'reliability.json'), 'utf8'))
  .digest('hex')
const report = {
  schemaVersion: 1,
  project: 'ForgeLoop',
  generatedAt: new Date().toISOString(),
  base,
  head,
  branch: gitText(['branch', '--show-current']),
  registrySha256: registrySha,
  overall,
  startedAtMs: startedAt,
  sections,
  summary: {
    pass: sections.filter((item) => item.status === 'PASS').length,
    fail: failedSections.length,
    error: errorSections.length,
    notApplicable: notApplicable.length,
  },
}
const reportPath = join(REPORTS, 'reliability-advanced.json')
writeJson(reportPath, report)

const icon = (status: Status): string =>
  status === 'PASS'
    ? '✅ PASS'
    : status === 'FAIL'
      ? '❌ FAIL'
      : status === 'ERROR'
        ? '⛔ ERROR'
        : '➖ N/A'
console.log('')
console.log('## ForgeLoop 进阶可靠性门禁')
console.log('')
console.log(`- base: \`${base.slice(0, 12)}\`  head: \`${head.slice(0, 12)}\``)
console.log(`- registry sha256: \`${registrySha.slice(0, 16)}…\``)
console.log(
  `- 结论: **${overall}**（PASS ${report.summary.pass} / FAIL ${report.summary.fail} / ERROR ${report.summary.error} / N/A ${report.summary.notApplicable}）`,
)
console.log('')
console.log('| 门禁 | 状态 | 数值 | 范围 | 耗时 |')
console.log('| --- | --- | --- | --- | --- |')
for (const item of sections) {
  const value =
    item.denominator === null ? '—' : `${item.numerator ?? '—'}/${item.denominator} ${item.unit}`
  console.log(
    `| ${item.title} | ${icon(item.status)} | ${value} | ${item.scope} | ${
      item.durationMs === null ? '—' : `${(item.durationMs / 1000).toFixed(1)}s`
    } |`,
  )
}
console.log('')
for (const item of sections.filter((entry) => entry.status !== 'PASS')) {
  console.log(`### ${item.title}：${item.status}`)
  console.log('')
  console.log(item.detail || '（无细节）')
  console.log('')
}
console.log(`报告：${relative(ROOT, reportPath)}`)
if (overall !== 'PASS') process.exit(overall === 'ERROR' ? 2 : 1)
