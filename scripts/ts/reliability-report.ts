/**
 * 生成代码可靠性看板使用的质量快照。
 *
 * 显式运行，不在页面请求中执行检查：
 *   node scripts/ts/reliability-report.ts [--fast]
 *   node scripts/ts/reliability-report.ts --from-ci <artifact 目录> [--out <快照路径>]
 *
 * `--fast` 跳过变异测试，并把该项记为 not_run；其余检查照常执行。
 * `--from-ci` 不执行任何命令，只把已下载的 CI 工件映射成同一份快照 schema
 * （行为测试/覆盖率/变异），快照里带 `source: "ci"`、runId 与提交身份。
 * 快照写入 reports/reliability/latest.json（reports/ 已被忽略），历史保留 30 份。
 */

import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import config from '../../packages/forgeloop/vitest.config.ts'
import { assertArtifactDir, buildCiSnapshot } from './reliability-ci.ts'
import { collectArchitectureCommits } from './architecture-commits.ts'
import { recordOf } from './support/runtime.ts'

const ROOT = process.cwd()
const PKG_DIR = join(ROOT, 'packages', 'forgeloop')
const REPORT_DIR = join(ROOT, 'reports', 'reliability')
const HISTORY_DIR = join(REPORT_DIR, 'history')
const LATEST = join(REPORT_DIR, 'latest.json')
const VITEST_REPORT = join(ROOT, 'reports', 'vitest.json')
const COVERAGE_REPORT = join(PKG_DIR, 'coverage', 'coverage-summary.json')
const MUTATION_REPORT = join(PKG_DIR, 'reports', 'mutation.json')
const HISTORY_LIMIT = 30
const VITEST_BIN = join(
  dirname(fileURLToPath(import.meta.resolve('vitest/package.json'))),
  'vitest.mjs',
)

function argValue(flag: string): string | null {
  const index = process.argv.indexOf(flag)
  const value = index >= 0 ? process.argv[index + 1] : undefined
  return value !== undefined && !value.startsWith('--') ? value : null
}

const FAST = process.argv.includes('--fast')
const FROM_CI = argValue('--from-ci')
const OUT = argValue('--out')

interface RunResult {
  readonly ok: boolean
  readonly code: number | null
  readonly stdout: string
  readonly stderr: string
  readonly durationMs: number
}

interface GateRow {
  readonly id: string
  readonly label: string
  readonly status: 'pass' | 'fail' | 'skipped' | 'not_run'
  readonly command: string
  readonly measured: number | null
  readonly unit: string
  readonly threshold: number | null
  readonly durationMs: number | null
  readonly at: string
}

interface TestsSummary {
  readonly files: number
  readonly total: number
  readonly passed: number
  readonly failed: number
  readonly skipped: number
  readonly durationMs: number
}

interface CoverageFileRow {
  readonly path: string
  readonly lines: number | null
  readonly statements: number | null
  readonly functions: number | null
  readonly branches: number | null
}

interface CoverageSummary {
  readonly lines: number | null
  readonly statements: number | null
  readonly functions: number | null
  readonly branches: number | null
  readonly thresholds: {
    readonly lines: number
    readonly statements: number
    readonly functions: number
    readonly branches: number
  }
  readonly files: CoverageFileRow[]
}

interface MutationSummary {
  readonly score: number | null
  readonly killed: number
  readonly survived: number
  readonly timeout: number
  readonly noCoverage: number
  readonly thresholds: { readonly break: number; readonly low: number; readonly high: number }
}

function record(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  return recordOf(value)
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function num(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function pct(value: unknown): number | null {
  const row = record(value)
  if (!row) return null
  return typeof row['pct'] === 'number' && Number.isFinite(row['pct']) ? row['pct'] : null
}

function run(command: string, args: readonly string[], cwd: string, timeoutMs: number): RunResult {
  const started = Date.now()
  const result = spawnSync(command, [...args], {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, CI: '1', FORCE_COLOR: '0' },
  })
  return {
    ok: result.status === 0,
    code: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    durationMs: Date.now() - started,
  }
}

function runJust(target: string, timeoutMs: number): RunResult {
  return run('just', [target], ROOT, timeoutMs)
}

interface GateInput {
  readonly id: string
  readonly label: string
  readonly result: RunResult
  readonly command: string
  readonly measured?: number | null
  readonly unit?: string
  readonly threshold?: number | null
  readonly status?: GateRow['status']
}

function gate(input: GateInput): GateRow {
  return {
    id: input.id,
    label: input.label,
    status: input.status ?? (input.result.ok ? 'pass' : 'fail'),
    command: input.command,
    measured: input.measured ?? null,
    unit: input.unit ?? '',
    threshold: input.threshold ?? null,
    durationMs: input.result.durationMs,
    at: new Date().toISOString(),
  }
}

function notRun(id: string, label: string, command: string): GateRow {
  return {
    id,
    label,
    status: 'not_run',
    command,
    measured: null,
    unit: '',
    threshold: null,
    durationMs: null,
    at: new Date().toISOString(),
  }
}

function isFresh(path: string, since: number): boolean {
  try {
    return statSync(path).mtimeMs >= since - 2_000
  } catch {
    return false
  }
}

function parseTests(since: number): TestsSummary | null {
  if (!isFresh(VITEST_REPORT, since)) return null
  try {
    const raw: unknown = JSON.parse(readFileSync(VITEST_REPORT, 'utf8'))
    const row = record(raw)
    if (!row) return null
    const files = Array.isArray(row['testResults']) ? row['testResults'].length : 0
    return {
      files,
      total: num(row['numTotalTests']),
      passed: num(row['numPassedTests']),
      failed: num(row['numFailedTests']),
      skipped: num(row['numPendingTests']),
      durationMs: 0,
    }
  } catch {
    return null
  }
}

function coverageFilesOf(row: Record<string, unknown>): CoverageFileRow[] {
  const files: CoverageFileRow[] = []
  for (const [absolute, value] of Object.entries(row)) {
    if (absolute === 'total') continue
    const rel = relative(ROOT, absolute)
    if (rel.startsWith('..') || rel.includes(`..${sep}`)) continue
    if (!rel.startsWith(`packages${sep}forgeloop${sep}src${sep}`)) continue
    const metrics = record(value)
    if (!metrics) continue
    files.push({
      path: rel.split(sep).join('/'),
      lines: pct(metrics['lines']),
      statements: pct(metrics['statements']),
      functions: pct(metrics['functions']),
      branches: pct(metrics['branches']),
    })
  }
  files.sort((left, right) => left.path.localeCompare(right.path))
  return files.slice(0, 200)
}

function parseCoverage(since: number): CoverageSummary | null {
  if (!isFresh(COVERAGE_REPORT, since)) return null
  try {
    const raw: unknown = JSON.parse(readFileSync(COVERAGE_REPORT, 'utf8'))
    const row = record(raw)
    if (!row) return null
    const total = record(row['total'])
    const thresholdsRow = record(config.test?.coverage?.thresholds) ?? {}
    return {
      lines: pct(total?.['lines']),
      statements: pct(total?.['statements']),
      functions: pct(total?.['functions']),
      branches: pct(total?.['branches']),
      thresholds: {
        lines: num(thresholdsRow['lines'], 90),
        statements: num(thresholdsRow['statements'], 90),
        functions: num(thresholdsRow['functions'], 95),
        branches: num(thresholdsRow['branches'], 85),
      },
      files: coverageFilesOf(row),
    }
  } catch {
    return null
  }
}

interface CoverageThresholds {
  readonly lines: number
  readonly functions: number
  readonly branches: number
}

function filePasses(file: CoverageFileRow, expected: CoverageThresholds): boolean {
  if (file.lines === null || file.functions === null || file.branches === null) return false
  return (
    file.lines >= expected.lines &&
    file.functions >= expected.functions &&
    file.branches >= expected.branches
  )
}

function fileMeetsExpected(file: CoverageFileRow, expected: Record<string, unknown>): boolean {
  return (
    file.lines !== null &&
    file.branches !== null &&
    file.functions !== null &&
    file.lines >= num(expected['lines']) &&
    file.branches >= num(expected['branches']) &&
    file.functions >= num(expected['functions'])
  )
}

function coverageOverridesOf(
  configured: Record<string, unknown>,
  coverage: CoverageSummary,
  defaults: CoverageThresholds,
): Map<string, CoverageThresholds> | null {
  const overrides = new Map<string, CoverageThresholds>()
  for (const [path, expectedValue] of Object.entries(configured)) {
    if (path === 'lines' || path === 'statements' || path === 'functions' || path === 'branches') {
      continue
    }
    // perFile 之类的开关是布尔值，不是按文件门槛，跳过。
    if (typeof expectedValue !== 'object' || expectedValue === null) continue
    const expected = record(expectedValue)
    const file = coverage.files.find(
      (item) => item.path.endsWith(`/${path}`) || item.path.endsWith(path),
    )
    if (!expected || !file) return null
    if (!fileMeetsExpected(file, expected)) return null
    const threshold = {
      lines: num(expected['lines'], defaults.lines),
      functions: num(expected['functions'], defaults.functions),
      branches: num(expected['branches'], defaults.branches),
    }
    overrides.set(file.path, threshold)
  }
  return overrides
}

function coveragePasses(coverage: CoverageSummary | null): boolean {
  if (!coverage) return false
  if (coverage.lines === null || coverage.functions === null || coverage.branches === null) {
    return false
  }
  if (coverage.lines < coverage.thresholds.lines) return false
  if (coverage.functions < coverage.thresholds.functions) return false
  if (coverage.branches < coverage.thresholds.branches) return false
  const configured = record(config.test?.coverage?.thresholds)
  if (!configured) return true
  const defaults = {
    lines: num(configured['lines'], 90),
    functions: num(configured['functions'], 95),
    branches: num(configured['branches'], 85),
  }
  const overrides = coverageOverridesOf(configured, coverage, defaults)
  if (overrides === null) return false
  // 配置开启 perFile 时，每个源文件都要达到默认门槛，快照必须与真实门禁一致。
  if (configured['perFile'] === true) {
    return coverage.files.every((file) => filePasses(file, overrides.get(file.path) ?? defaults))
  }
  return true
}

function countMutants(files: Record<string, unknown>): {
  killed: number
  survived: number
  timeout: number
  noCoverage: number
} {
  const counts = { killed: 0, survived: 0, timeout: 0, noCoverage: 0 }
  for (const value of Object.values(files)) {
    const file = record(value)
    const mutants = Array.isArray(file?.['mutants']) ? file['mutants'] : []
    for (const mutant of mutants) {
      const status = record(mutant)?.['status']
      if (status === 'Killed') counts.killed += 1
      else if (status === 'Survived') counts.survived += 1
      else if (status === 'Timeout') counts.timeout += 1
      else if (status === 'NoCoverage') counts.noCoverage += 1
    }
  }
  return counts
}

function parseMutation(since: number): MutationSummary | null {
  if (!isFresh(MUTATION_REPORT, since)) return null
  try {
    const raw: unknown = JSON.parse(readFileSync(MUTATION_REPORT, 'utf8'))
    const row = record(raw)
    if (!row) return null
    const files = record(row['files']) ?? {}
    const { killed, survived, timeout, noCoverage } = countMutants(files)
    const denominator = killed + timeout + survived + noCoverage
    const thresholds = record(row['thresholds']) ?? {}
    return {
      score:
        denominator === 0 ? null : Math.round(((killed + timeout) / denominator) * 10000) / 100,
      killed,
      survived,
      timeout,
      noCoverage,
      thresholds: {
        break: num(thresholds['break'], 80),
        low: num(thresholds['low'], 85),
        high: num(thresholds['high'], 95),
      },
    }
  } catch {
    return null
  }
}

function parseTokens(text: string): {
  overLimit: number
  maxFile: string
  maxTokens: number | null
} {
  const maxMatch = /最大：[^]*?([^\s，]+)\s+(\d+)/.exec(text)
  const maxFile = maxMatch?.[1]?.split('/').pop() ?? ''
  const maxTokens = maxMatch?.[2] !== undefined ? Number(maxMatch[2]) : null
  const overLimit = text.split('\n').filter((line) => line.includes('tokens >')).length
  return { overLimit, maxFile, maxTokens }
}

function parseAssertions(text: string): { current: number; baseline: number } {
  const match = /合计\s+(\d+)（baseline\s+(\d+)）/.exec(text)
  return {
    current: match?.[1] !== undefined ? Number(match[1]) : 0,
    baseline: match?.[2] !== undefined ? Number(match[2]) : 0,
  }
}

function suppressionCount(): number {
  const result = run(
    'git',
    [
      'grep',
      '-c',
      '-E',
      'oxlint-disable',
      '--',
      'packages/forgeloop/src',
      'packages/forgeloop/tests',
      'scripts/ts',
    ],
    ROOT,
    10_000,
  )
  if (!result.ok) return 0
  return result.stdout
    .split('\n')
    .filter(Boolean)
    .reduce((sum, line) => sum + Number(line.slice(line.lastIndexOf(':') + 1)), 0)
}

function gitText(args: readonly string[]): string {
  const result = run('git', args, ROOT, 10_000)
  return result.ok ? result.stdout.trim() : ''
}

function gitStatusLines(): string[] {
  const result = run('git', ['status', '--porcelain'], ROOT, 10_000)
  return result.ok ? result.stdout.split('\n').filter(Boolean) : []
}

function dirtyStatus(): boolean {
  // 不能用 gitText：它去掉首尾空白时会把 porcelain 首行开头的空格也删掉，路径随之错位。
  const lines = gitStatusLines()
  return lines.some((line) => {
    const path = line.slice(3).trim()
    return !(
      path.startsWith('packages/forgeloop/coverage/') ||
      path.startsWith('packages/forgeloop/reports/') ||
      path.startsWith('reports/') ||
      path.startsWith('.forgeloop/')
    )
  })
}

function pruneHistory(historyDir = HISTORY_DIR): void {
  try {
    const files = readdirSync(historyDir)
      .filter((name) => name.endsWith('.json'))
      .sort()
    for (const name of files.slice(0, Math.max(0, files.length - HISTORY_LIMIT))) {
      unlinkSync(join(historyDir, name))
    }
  } catch {
    // 历史清理失败不阻断本次快照。
  }
}

/** 写快照与历史；`--out` 指向部署宿主的 projectPath 时也写它自己的 history。 */
function writeSnapshot(snapshot: Record<string, unknown>, outPath: string): void {
  mkdirSync(dirname(outPath), { recursive: true })
  const historyDir = join(dirname(outPath), 'history')
  mkdirSync(historyDir, { recursive: true })
  const content = `${JSON.stringify(snapshot, null, 2)}\n`
  writeFileSync(outPath, content, 'utf8')
  const generatedAt = text(snapshot['generatedAt'], new Date().toISOString())
  const stamp = generatedAt.replace(/[:.]/g, '-')
  const headValue = record(snapshot['git'])?.['head']
  const head = typeof headValue === 'string' ? headValue.slice(0, 7) : ''
  writeFileSync(join(historyDir, `${stamp}-${head || 'nogit'}.json`), content, 'utf8')
  pruneHistory(historyDir)
}

function isGateRow(value: unknown): value is GateRow {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const row = recordOf(value)
  return (
    typeof row['id'] === 'string' &&
    typeof row['label'] === 'string' &&
    typeof row['status'] === 'string' &&
    typeof row['command'] === 'string' &&
    typeof row['unit'] === 'string' &&
    typeof row['at'] === 'string'
  )
}

function gateListOf(snapshot: Record<string, unknown>): readonly GateRow[] {
  const gates = snapshot['gates']
  if (!Array.isArray(gates)) return []
  return gates.flatMap((item): GateRow[] => (isGateRow(item) ? [item] : []))
}

/** `--from-ci`：只映射已下载的 CI 工件，不执行任何命令。 */
function reportFromCi(dir: string): void {
  assertArtifactDir(dir)
  const built = buildCiSnapshot({ dir })
  for (const warning of built.warnings) console.warn(`[reliability] 警告：${warning}`)
  const target = OUT ?? LATEST
  writeSnapshot(built.snapshot, target)
  const gates = gateListOf(built.snapshot)
  const failed = gates.filter((item) => item.status === 'fail')
  const passed = gates.filter((item) => item.status === 'pass')
  const skipped = gates.filter((item) => item.status === 'skipped' || item.status === 'not_run')
  const ci = record(built.snapshot['ci']) ?? {}
  const workflow = text(ci['workflow'], 'ci')
  const runId = text(ci['runId'])
  console.log(
    `[reliability] 已从 CI 工件生成快照 ${relative(ROOT, target)}；` +
      `来源 ${workflow}${runId ? `#${runId}` : ''} ` +
      `提交 ${text(ci['head']).slice(0, 7) || '未知'}；` +
      `门禁 ${passed.length}/${passed.length + failed.length} 通过` +
      (failed.length > 0 ? `，失败：${failed.map((item) => item.label).join('、')}` : '') +
      (skipped.length > 0 ? `，未包含：${skipped.map((item) => item.label).join('、')}` : ''),
  )
  if (failed.length > 0) process.exitCode = 1
}

interface StaticGates {
  readonly gates: GateRow[]
  readonly tokens: ReturnType<typeof parseTokens>
  readonly assertions: ReturnType<typeof parseAssertions>
}

function staticGates(): StaticGates {
  const gates: GateRow[] = []
  const typecheck = runJust('typecheck', 180_000)
  gates.push(
    gate({
      id: 'typecheck',
      label: '类型检查',
      result: typecheck,
      command: 'just typecheck',
      measured: null,
      unit: 'errors',
      threshold: 0,
    }),
  )
  const lint = runJust('lint', 180_000)
  gates.push(
    gate({
      id: 'lint',
      label: 'oxlint',
      result: lint,
      command: 'just lint',
      measured: null,
      unit: 'errors',
      threshold: 0,
    }),
  )
  const format = runJust('format', 120_000)
  gates.push(
    gate({
      id: 'format',
      label: '格式',
      result: format,
      command: 'just format',
      measured: null,
      unit: 'files',
      threshold: 0,
    }),
  )
  const contracts = runJust('contracts', 120_000)
  gates.push(
    gate({
      id: 'contracts',
      label: '架构契约',
      result: contracts,
      command: 'just contracts',
      measured: null,
      unit: 'violations',
      threshold: 0,
    }),
  )
  const budget = runJust('budget', 120_000)
  const tokens = parseTokens(`${budget.stdout}\n${budget.stderr}`)
  gates.push(
    gate({
      id: 'token-budget',
      label: 'Token 预算',
      result: budget,
      command: 'just budget',
      measured: tokens.overLimit,
      unit: 'over-limit files',
      threshold: 0,
    }),
  )
  const assertionsRun = runJust('assertions', 120_000)
  const assertions = parseAssertions(`${assertionsRun.stdout}\n${assertionsRun.stderr}`)
  gates.push(
    gate({
      id: 'assertion-budget',
      label: '断言预算',
      result: assertionsRun,
      command: 'just assertions',
      measured: assertions.current,
      unit: 'assertions',
      threshold: assertions.baseline,
    }),
  )
  return { gates, tokens, assertions }
}

interface TestGates {
  readonly gates: GateRow[]
  readonly coverage: CoverageSummary | null
  readonly summary: TestsSummary | null
  readonly durationMs: number
}

function testGates(): TestGates {
  const started = Date.now()
  const tests = run(
    process.execPath,
    [
      VITEST_BIN,
      'run',
      '--coverage',
      '--reporter=default',
      '--reporter=json',
      `--outputFile=${VITEST_REPORT}`,
    ],
    PKG_DIR,
    900_000,
  )
  const summary = parseTests(started)
  const coverage = parseCoverage(started)
  const gates = [
    gate({
      id: 'tests',
      label: '行为测试',
      result: tests,
      command: 'vitest run --coverage --reporter=json',
      measured: summary?.failed ?? null,
      unit: 'failed tests',
      threshold: 0,
      status: summary?.failed === 0 ? 'pass' : 'fail',
    }),
    gate({
      id: 'coverage',
      label: '覆盖率',
      result: tests,
      command: 'vitest run --coverage',
      measured: coverage?.lines ?? null,
      unit: '% lines',
      threshold: coverage?.thresholds.lines ?? 90,
      status: coveragePasses(coverage) ? 'pass' : 'fail',
    }),
  ]
  return { gates, coverage, summary, durationMs: tests.durationMs }
}

function mutationGate(): { gate: GateRow; mutation: MutationSummary | null } {
  if (FAST) return { gate: notRun('mutation', '变异测试', 'just mutation'), mutation: null }
  const started = Date.now()
  const result = runJust('mutation', 1_800_000)
  const mutation = parseMutation(started)
  const passing =
    mutation !== null && mutation.score !== null && mutation.score >= mutation.thresholds.break
  return {
    gate: gate({
      id: 'mutation',
      label: '变异测试',
      result,
      command: 'just mutation',
      measured: mutation?.score ?? null,
      unit: '% score',
      threshold: mutation?.thresholds.break ?? 80,
      status: passing ? 'pass' : 'fail',
    }),
    mutation,
  }
}

function architectureMetrics(): unknown {
  const result = run(process.execPath, ['scripts/ts/contracts.ts', '--metrics'], ROOT, 30_000)
  if (!result.ok) return null
  try {
    return JSON.parse(result.stdout)
  } catch {
    return null
  }
}

function buildSnapshot(
  gates: readonly GateRow[],
  staticParts: StaticGates,
  testParts: TestGates,
  mutation: MutationSummary | null,
): Record<string, unknown> {
  const packageRow = record(JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8')))
  return {
    schemaVersion: 1,
    project: 'ForgeLoop',
    generatedAt: new Date().toISOString(),
    git: {
      head: gitText(['rev-parse', 'HEAD']),
      branch: gitText(['branch', '--show-current']),
      dirty: dirtyStatus(),
    },
    package: {
      name: typeof packageRow?.['name'] === 'string' ? packageRow['name'] : 'forgeloop-dsh',
      version: typeof packageRow?.['version'] === 'string' ? packageRow['version'] : '',
    },
    gates: [...gates],
    tests:
      testParts.summary !== null
        ? { ...testParts.summary, durationMs: testParts.durationMs }
        : null,
    coverage: testParts.coverage,
    mutation,
    budgets: {
      assertions: {
        current: staticParts.assertions.current,
        baseline: staticParts.assertions.baseline,
      },
      tokens: {
        fileLimit: 25_000,
        overLimit: staticParts.tokens.overLimit,
        maxFile: staticParts.tokens.maxFile,
        maxTokens: staticParts.tokens.maxTokens,
      },
    },
    suppressions: suppressionCount(),
    architecture: architectureMetrics(),
    artifacts: {
      vitest: 'reports/vitest.json',
      coverage: 'packages/forgeloop/coverage/coverage-summary.json',
      mutation: 'packages/forgeloop/reports/mutation.json',
    },
  }
}

function printSnapshotSummary(gates: readonly GateRow[], target: string): void {
  const failed = gates.filter((item) => item.status === 'fail')
  const passed = gates.filter((item) => item.status === 'pass')
  console.log(
    `[reliability] 快照 ${relative(ROOT, target)}；门禁 ${passed.length}/${passed.length + failed.length} 通过` +
      (failed.length > 0 ? `，失败：${failed.map((item) => item.label).join('、')}` : '') +
      (FAST ? '；变异测试未运行' : ''),
  )
  if (failed.length > 0) process.exitCode = 1
}

function main(): void {
  if (FROM_CI !== null) {
    reportFromCi(FROM_CI)
    return
  }
  mkdirSync(HISTORY_DIR, { recursive: true })
  const staticParts = staticGates()
  const testParts = testGates()
  const mutation = mutationGate()
  const gates = [...staticParts.gates, ...testParts.gates, mutation.gate]
  const target = OUT ?? LATEST
  writeSnapshot(buildSnapshot(gates, staticParts, testParts, mutation.mutation), target)
  try {
    collectArchitectureCommits(ROOT, join(dirname(target), 'architecture-history.json'))
  } catch (error) {
    console.warn(
      '[reliability] 架构历史未采集：' + (error instanceof Error ? error.message : String(error)),
    )
  }
  printSnapshotSummary(gates, target)
}

main()
