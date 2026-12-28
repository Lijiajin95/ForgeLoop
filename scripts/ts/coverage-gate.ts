#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  COVERAGE_METRICS,
  type CoverageMetric,
} from '../../packages/forgeloop/src/domain/coverage.ts'
import {
  parseCoverageCounts,
  recountFinalCoverageFile,
  zeroEntityMetricsOf,
  type CoverageCounts,
} from './coverage-counts.ts'
import { errorOf, isRecord } from './support/runtime.ts'

const ROOT = resolve(import.meta.dirname, '../..')
const DEFAULT_SUMMARY = 'packages/forgeloop/coverage/coverage-summary.json'
const DEFAULT_FINAL = 'packages/forgeloop/coverage/coverage-final.json'

export interface CoverageGateResult {
  readonly ok: boolean
  readonly errors: readonly string[]
  readonly inventory: readonly string[] | null
  readonly summaryFiles: number
  readonly finalFiles: number
  readonly passedFiles: number
  readonly zeroEntity: readonly {
    readonly path: string
    readonly metrics: readonly CoverageMetric[]
  }[]
  readonly totals: CoverageCounts | null
}

interface GateInput {
  readonly summary: unknown
  readonly final: unknown
  readonly inventory: readonly string[] | null
}

export function normalizeCoverageSourcePath(key: string): string | null {
  const normalized = key.replaceAll('\\', '/')
  let relativePath: string
  if (normalized.startsWith('packages/forgeloop/')) {
    relativePath = normalized.slice('packages/forgeloop/'.length)
  } else if (normalized.startsWith('src/')) {
    relativePath = normalized
  } else {
    const marker = '/packages/forgeloop/'
    const index = normalized.lastIndexOf(marker)
    if (index < 0) return null
    relativePath = normalized.slice(index + marker.length)
  }
  if (!relativePath.startsWith('src/')) return null
  const segments = relativePath.split('/')
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return null
  if (!relativePath.endsWith('.ts') || relativePath.endsWith('.d.ts')) return null
  return `packages/forgeloop/${relativePath}`
}

function isCountedSource(path: string): boolean {
  if (!path.startsWith('packages/forgeloop/src/')) return false
  if (!path.endsWith('.ts') || path.endsWith('.d.ts')) return false
  const name = path.slice(path.lastIndexOf('/') + 1)
  return !name.startsWith('__assertion_probe_')
}

export function trackedSourcePaths(root: string): string[] {
  const result = spawnSync('git', ['ls-files', '-z', '--', 'packages/forgeloop/src'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 30_000,
    maxBuffer: 16 * 1024 * 1024,
  })
  if (result.status !== 0) {
    const stderr = result.stderr.trim()
    const detail = stderr === '' ? (result.error?.message ?? '') : stderr
    throw new Error(`无法读取 Git 应计源码清单：${detail}`)
  }
  return result.stdout
    .split('\0')
    .filter((path) => isCountedSource(path))
    .sort()
}

function readSourceMap(
  raw: unknown,
  label: string,
  errors: string[],
  parse: (value: unknown) => CoverageCounts | null,
): Map<string, CoverageCounts> {
  const files = new Map<string, CoverageCounts>()
  if (!isRecord(raw)) {
    errors.push(`缺少 ${label} 报告`)
    return files
  }
  for (const [key, value] of Object.entries(raw)) {
    if (key === 'total') continue
    const path = normalizeCoverageSourcePath(key)
    if (path === null) {
      errors.push(`${label} 包含非应计源码文件：${key}`)
      continue
    }
    if (files.has(path)) {
      errors.push(`${label} 存在重复路径：${path}`)
      continue
    }
    const counts = parse(value)
    if (counts === null) {
      errors.push(`${label} 计数无效：${path}`)
      continue
    }
    files.set(path, counts)
  }
  return files
}

function compareCounts(expected: CoverageCounts, actual: CoverageCounts): CoverageMetric[] {
  return COVERAGE_METRICS.filter(
    (metric) =>
      expected[metric].covered !== actual[metric].covered ||
      expected[metric].total !== actual[metric].total,
  )
}

function countTotal(counts: readonly CoverageCounts[], metric: CoverageMetric): number {
  return counts.reduce((sum, item) => sum + item[metric].covered, 0)
}

function totalCount(counts: readonly CoverageCounts[], metric: CoverageMetric): number {
  return counts.reduce((sum, item) => sum + item[metric].total, 0)
}

function evaluateInventory(
  inventory: readonly string[] | null,
  summaryFiles: ReadonlyMap<string, CoverageCounts>,
  errors: string[],
): void {
  if (inventory === null) {
    errors.push('无法读取 Git 应计源码清单')
    return
  }
  const seen = new Set<string>()
  for (const path of inventory) {
    if (!isCountedSource(path)) {
      errors.push(`Git 源码清单包含不应计文件：${path}`)
      continue
    }
    if (seen.has(path)) {
      errors.push(`Git 源码清单存在重复路径：${path}`)
      continue
    }
    seen.add(path)
  }
  for (const path of seen) {
    if (!summaryFiles.has(path)) errors.push(`缺少覆盖率文件：${path}`)
  }
  for (const path of summaryFiles.keys()) {
    if (!seen.has(path)) errors.push(`${path} 存在覆盖率记录，但不在 Git 应计源码中`)
  }
}

interface ParsedSummary {
  readonly files: Map<string, CoverageCounts>
  readonly total: CoverageCounts | null
}

function parseSummary(raw: unknown, errors: string[]): ParsedSummary {
  if (!isRecord(raw)) {
    errors.push('缺少 coverage-summary.json 报告')
    return { files: new Map(), total: null }
  }
  const files = readSourceMap(raw, 'summary', errors, parseCoverageCounts)
  const total = parseCoverageCounts(raw['total'])
  if (total === null) errors.push('coverage-summary.json 的 total 计数无效')
  return { files, total }
}

function checkTotal(
  total: CoverageCounts | null,
  files: ReadonlyMap<string, CoverageCounts>,
  errors: string[],
): void {
  if (total === null) return
  const counts = [...files.values()]
  for (const metric of COVERAGE_METRICS) {
    const covered = countTotal(counts, metric)
    const expectedTotal = totalCount(counts, metric)
    if (covered !== total[metric].covered || expectedTotal !== total[metric].total) {
      errors.push(
        `summary.total 与文件汇总不一致：${metric} ${total[metric].covered}/${total[metric].total}，文件汇总 ${covered}/${expectedTotal}`,
      )
    }
  }
}

function measureCoverage(
  files: ReadonlyMap<string, CoverageCounts>,
  errors: string[],
): Pick<CoverageGateResult, 'passedFiles' | 'zeroEntity'> {
  let passedFiles = 0
  const zeroEntity: { path: string; metrics: CoverageMetric[] }[] = []
  for (const [path, counts] of files) {
    let full = true
    for (const metric of COVERAGE_METRICS) {
      if (counts[metric].covered !== counts[metric].total) {
        full = false
        errors.push(
          `${path} 覆盖率未满：${metric} ${counts[metric].covered}/${counts[metric].total}`,
        )
      }
    }
    if (full) passedFiles += 1
    const zeroMetrics = zeroEntityMetricsOf(counts)
    if (zeroMetrics.length > 0) zeroEntity.push({ path, metrics: zeroMetrics })
  }
  zeroEntity.sort((left, right) => left.path.localeCompare(right.path))
  return { passedFiles, zeroEntity }
}

function evaluateFinal(
  raw: unknown,
  summaryFiles: ReadonlyMap<string, CoverageCounts>,
  errors: string[],
): Map<string, CoverageCounts> {
  if (!isRecord(raw)) {
    errors.push('缺少 coverage-final.json 报告')
    return new Map()
  }
  const finalFiles = readSourceMap(raw, 'final', errors, recountFinalCoverageFile)
  for (const path of summaryFiles.keys()) {
    if (!finalFiles.has(path)) errors.push(`${path} 缺少 coverage-final 记录`)
  }
  for (const path of finalFiles.keys()) {
    if (!summaryFiles.has(path)) errors.push(`${path} 存在多余的 coverage-final 记录`)
  }
  for (const [path, counts] of summaryFiles) {
    const finalCounts = finalFiles.get(path)
    if (finalCounts === undefined) continue
    const mismatched = compareCounts(counts, finalCounts)
    if (mismatched.length > 0) {
      errors.push(`${path} final 与 summary 不一致：${mismatched.join(', ')}`)
    }
  }
  return finalFiles
}

export function evaluateCoverageGate(input: GateInput): CoverageGateResult {
  const errors: string[] = []
  const summary = parseSummary(input.summary, errors)
  evaluateInventory(input.inventory, summary.files, errors)
  checkTotal(summary.total, summary.files, errors)
  const progress = measureCoverage(summary.files, errors)
  const finalFiles = evaluateFinal(input.final, summary.files, errors)
  return {
    ok: errors.length === 0,
    errors,
    inventory: input.inventory === null ? null : [...input.inventory],
    summaryFiles: summary.files.size,
    finalFiles: finalFiles.size,
    passedFiles: progress.passedFiles,
    zeroEntity: progress.zeroEntity,
    totals: summary.total,
  }
}

interface CliOptions {
  readonly root: string
  readonly summaryPath: string
  readonly finalPath: string
  readonly json: boolean
}

function parseArguments(argv: readonly string[]): CliOptions {
  let root = ROOT
  let summary: string | null = null
  let final: string | null = null
  let json = false
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    if (flag === '--json') {
      json = true
      continue
    }
    if (flag === '--root' || flag === '--summary' || flag === '--final') {
      const value = argv[index + 1]
      if (value === undefined || value.startsWith('-')) throw new Error(`${flag} 缺少参数值`)
      index += 1
      if (flag === '--root') root = resolve(value)
      else if (flag === '--summary') summary = resolve(value)
      else final = resolve(value)
      continue
    }
    throw new Error(`未知参数：${flag ?? ''}`)
  }
  return {
    root,
    summaryPath: summary ?? join(root, DEFAULT_SUMMARY),
    finalPath: final ?? join(root, DEFAULT_FINAL),
    json,
  }
}

function readReport(path: string, label: string): unknown {
  if (!existsSync(path)) return null
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    return parsed
  } catch (error) {
    throw new Error(`${label} 不是有效 JSON：${errorOf(error).message}`)
  }
}

function printResult(result: CoverageGateResult, options: CliOptions): void {
  if (options.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    return
  }
  if (result.ok) {
    const totals = result.totals
    const counts =
      totals === null
        ? ''
        : `；${COVERAGE_METRICS.map(
            (metric) => `${metric} ${totals[metric].covered}/${totals[metric].total}`,
          ).join('，')}`
    const zero = result.zeroEntity.flatMap((item) =>
      item.metrics.map((metric) => `${item.path}:${metric}`),
    )
    process.stdout.write(
      `[coverage-gate] PASS：${result.passedFiles}/${result.inventory?.length ?? 0} 个 Git 应计源码文件四项 100%（原始计数${counts}）${
        zero.length > 0 ? `；0/0 无实体 ${zero.length} 项：${zero.join('、')}` : ''
      }\n`,
    )
    return
  }
  process.stderr.write(
    `[coverage-gate] FAIL：${result.errors.length} 项问题（${result.passedFiles}/${result.inventory?.length ?? 0} 个文件四项 100%）\n`,
  )
  for (const error of result.errors.slice(0, 200)) process.stderr.write(`- ${error}\n`)
  if (result.errors.length > 200) {
    process.stderr.write(`- 另有 ${result.errors.length - 200} 项未显示\n`)
  }
}

function main(argv: readonly string[]): number {
  try {
    const options = parseArguments(argv)
    const summary = readReport(options.summaryPath, 'coverage-summary.json')
    const final = readReport(options.finalPath, 'coverage-final.json')
    const inventory = trackedSourcePaths(options.root)
    const result = evaluateCoverageGate({ summary, final, inventory })
    printResult(result, options)
    return result.ok ? 0 : 1
  } catch (error) {
    const message = errorOf(error).message
    if (argv.includes('--json')) {
      process.stdout.write(`${JSON.stringify({ ok: false, errors: [message] }, null, 2)}\n`)
    } else {
      process.stderr.write(`[coverage-gate] ERROR：${message}\n`)
    }
    return 2
  }
}

const entry = process.argv[1]
if (entry !== undefined && entry !== '' && resolve(entry) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)))
}
