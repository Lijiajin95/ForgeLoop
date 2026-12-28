/**
 * 把 CI 工件（Actions artifact 目录）映射成可靠性快照。
 *
 * 页面只读 `reports/reliability/latest.json`；本模块让同一份 schema 也能承载 CI 结果：
 * - 行为测试：优先读 `vitest.json`（若 CI 上传），否则用 `reliability-advanced.json` 里
 *   coverage 段的 PASS/FAIL 推断（该 job 的 `just coverage` 会跑全量行为测试）。
 * - 覆盖率：`coverage-summary.json`（istanbul 格式，路径带 `/home/runner/...` 前缀，需归一）。
 * - 变异：`mutation-incremental.json`（受控范围）的 score / threshold。
 * 只读文件，不执行命令；不把缺失的数据伪造成通过。
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import {
  assessCoverage,
  COVERAGE_METRICS,
  coverageGaps,
  coverageGatePasses,
  coveragePolicyFrom,
} from '../../packages/forgeloop/src/domain/coverage.ts'
import type { ReliabilityCoverage } from '../../packages/forgeloop/src/domain/reliability.ts'
import { summarizeStability } from '../../packages/forgeloop/src/domain/stability.ts'
import config from '../../packages/forgeloop/vitest.config.ts'
import { coveragePercentagesOf, parseCoverageCounts } from './coverage-counts.ts'
import { isRecord, requireValue } from './support/runtime.ts'

export interface CiSnapshotInput {
  readonly dir: string
  readonly now?: Date
  readonly runId?: string
  readonly workflow?: string
  readonly runAttempt?: number
  readonly event?: string
  readonly conclusion?: string
  readonly runUrl?: string
  readonly branch?: string
  readonly head?: string
}

export interface CiSnapshotResult {
  readonly snapshot: Record<string, unknown>
  readonly warnings: readonly string[]
  readonly sources: {
    readonly reliabilityAdvanced: string | null
    readonly coverage: string | null
    readonly mutation: string | null
    readonly vitest: string | null
    readonly stability: string | null
    readonly junit: string | null
  }
}

const ARTIFACT_NAMES = requireValue({
  reliabilityAdvanced: 'reliability-advanced.json',
  stability: 'stability.json',
  mutation: 'mutation-incremental.json',
  coverage: 'coverage-summary.json',
  vitest: 'vitest.json',
  junit: 'junit.xml',
})

const STATIC_GATES: readonly { id: string; label: string }[] = [
  { id: 'typecheck', label: '类型检查' },
  { id: 'lint', label: 'oxlint' },
  { id: 'format', label: '格式' },
  { id: 'contracts', label: '架构契约' },
  { id: 'token-budget', label: 'Token 预算' },
  { id: 'assertion-budget', label: '断言预算' },
]

function record(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value)
}

function unknownArray(value: unknown): readonly unknown[] | null {
  return isUnknownArray(value) ? value : null
}

function num(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

/** 在 artifact 目录里按文件名找（最多三层，容忍 nightly-* / 直接平铺两种结构）。 */
export function findArtifactFile(root: string, name: string, depth = 3): string | null {
  const walk = (dir: string, remaining: number): string | null => {
    let entries: string[]
    try {
      entries = readdirSync(dir).sort()
    } catch {
      return null
    }
    for (const entry of entries) {
      const full = join(dir, entry)
      let stat
      try {
        stat = statSync(full)
      } catch {
        continue
      }
      if (stat.isFile() && entry === name) return full
      if (stat.isDirectory() && remaining > 0) {
        const found = walk(full, remaining - 1)
        if (found !== null) return found
      }
    }
    return null
  }
  return walk(root, depth)
}

function readJson(path: string): Record<string, unknown> | null {
  try {
    return record(JSON.parse(readFileSync(path, 'utf8')))
  } catch {
    return null
  }
}

function relativeArtifact(root: string, path: string): string {
  return path
    .slice(root.length)
    .replace(/^[\\/]+/, '')
    .split('\\')
    .join('/')
}

const DISPLAYED_COVERAGE_FILES = 200

function coveragePath(path: string): string | null {
  const normalized = path.replaceAll('\\', '/')
  const marker = '/packages/forgeloop/'
  const index = normalized.indexOf(marker)
  const relative =
    index >= 0
      ? normalized.slice(index + 1)
      : normalized.startsWith('packages/forgeloop/')
        ? normalized
        : normalized.startsWith('src/')
          ? `packages/forgeloop/${normalized}`
          : null
  if (relative === null || !relative.startsWith('packages/forgeloop/src/')) return null
  return relative
}

export function coverageScopeDigest(
  files: readonly { readonly path: string }[],
  policy: unknown,
): string {
  return createHash('sha256')
    .update(JSON.stringify({ method: 1, policy, paths: files.map((file) => file.path).sort() }))
    .digest('hex')
}

/** istanbul 汇总 → 快照覆盖率结构；把 CI 绝对路径归一成 packages/forgeloop/...。 */
export function coverageSummaryOf(
  raw: Record<string, unknown>,
  localRoot?: string,
): ReliabilityCoverage | null {
  const totalCounts = parseCoverageCounts(raw['total'])
  if (totalCounts === null) return null
  const records = new Map<string, Record<string, unknown>>()
  for (const [path, value] of Object.entries(raw)) {
    if (path === 'total') continue
    const normalized =
      localRoot === undefined
        ? coveragePath(path)
        : relative(localRoot, resolve(localRoot, path)).replaceAll('\\', '/')
    if (normalized === null || !normalized.startsWith('packages/forgeloop/src/')) continue
    const metrics = record(value)
    if (metrics === null || records.has(normalized)) return null
    records.set(normalized, metrics)
  }
  const policy = coveragePolicyFrom(record(config.test?.coverage?.thresholds) ?? {})
  const files = [...records]
    .map(([path, stats]) => {
      const counts = parseCoverageCounts(stats)
      return counts === null ? null : { path, ...coveragePercentagesOf(counts) }
    })
    .filter((file): file is NonNullable<typeof file> => file !== null)
    .sort((left, right) => left.path.localeCompare(right.path))
  if (files.length !== records.size) return null
  return {
    ...coveragePercentagesOf(totalCounts),
    thresholds: policy.thresholds,
    scopeSha256: coverageScopeDigest(files, policy),
    files: files.slice(0, DISPLAYED_COVERAGE_FILES),
    perFile: assessCoverage(files, policy),
  }
}

function coveragePasses(coverage: ReliabilityCoverage | null): boolean {
  if (!coverage) return false
  return coverageGatePasses({
    totals: coverage,
    thresholds: coverage.thresholds,
    perFile: coverage.perFile,
  })
}

export function localCoverageGate(raw: Record<string, unknown>, root: string) {
  const coverage = coverageSummaryOf(raw, root)
  const files = coverage?.perFile
  if (!coverage || !files || files.total === 0) {
    return {
      status: 'ERROR' as const,
      numerator: null,
      denominator: null,
      scope: 'just coverage',
      detail: '覆盖率汇总无效、存在重复路径或缺少本工作树的源码记录',
    }
  }
  const thresholds = coverage.thresholds
  const totals = coverageGaps({ ...coverage, path: 'total' }, thresholds)
  const failures = files.failures.map(
    ({ path, gaps }) => path + ' (' + gaps.map((gap) => gap.metric).join(', ') + ')',
  )
  if (totals.length) failures.unshift('total (' + totals.map((gap) => gap.metric).join(', ') + ')')
  if (files.omittedFailures) failures.push('另有 ' + files.omittedFailures + ' 个文件未达标')
  return {
    status: coveragePasses(coverage) ? ('PASS' as const) : ('FAIL' as const),
    numerator: files.passed,
    denominator: files.total,
    scope:
      'per-file ' + COVERAGE_METRICS.map((metric) => metric + '>=' + thresholds[metric]).join(' '),
    detail: failures.length ? failures.join('、') : '全部达标',
  }
}

export function mutationSummaryOf(raw: Record<string, unknown>): Record<string, unknown> | null {
  const totals = record(raw['totals'])
  const statuses = record(raw['statuses'])
  const scope = optionalText(raw, 'scope')
  const status = optionalText(raw, 'status')
  const reason = optionalText(raw, 'reason')
  if (!totals && !statuses && scope === undefined && status === undefined) return null
  const denominator = optionalFiniteNumber(raw, 'denominator')
  const timeoutMinutes = optionalFiniteNumber(raw, 'timeoutMinutes')
  const liveSurvivors = arrayCount(raw, 'survivors')
  const exemptedSurvivors = arrayCount(raw, 'exemptedSurvivors')
  const criticalSurvivors = arrayCount(raw, 'criticalSurvivors')
  return {
    score: typeof raw['score'] === 'number' ? raw['score'] : null,
    killed: mutationCountOf(totals, statuses, 'killed', 'Killed'),
    survived: mutationCountOf(totals, statuses, 'survived', 'Survived'),
    timeout: mutationCountOf(totals, statuses, 'timeout', 'Timeout'),
    noCoverage: mutationCountOf(totals, statuses, 'noCoverage', 'NoCoverage'),
    thresholds: {
      break: num(raw['break'], 80),
      low: num(raw['low'], 85),
      high: num(raw['high'], 95),
    },
    ...(scope === undefined ? {} : { scope }),
    ...(status === undefined ? {} : { status }),
    ...(reason === undefined ? {} : { reason }),
    ...(denominator === undefined ? {} : { denominator }),
    ...(timeoutMinutes === undefined ? {} : { timeoutMinutes }),
    ...(liveSurvivors === undefined ? {} : { liveSurvivors }),
    ...(exemptedSurvivors === undefined ? {} : { exemptedSurvivors }),
    ...(criticalSurvivors === undefined ? {} : { criticalSurvivors }),
  }
}

function optionalText(raw: Record<string, unknown>, key: string): string | undefined {
  const value = raw[key]
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function optionalFiniteNumber(raw: Record<string, unknown>, key: string): number | undefined {
  const value = raw[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function arrayCount(raw: Record<string, unknown>, key: string): number | undefined {
  const value = raw[key]
  return Array.isArray(value) ? value.length : undefined
}

function mutationCountOf(
  totals: Record<string, unknown> | null,
  statuses: Record<string, unknown> | null,
  totalKey: string,
  statusKey: string,
): number {
  const fromTotals = totals === null ? undefined : totals[totalKey]
  if (fromTotals !== null && fromTotals !== undefined) return num(fromTotals)
  return statuses === null ? 0 : num(statuses[statusKey])
}

function gate(input: {
  id: string
  label: string
  status: 'pass' | 'fail' | 'skipped' | 'not_run'
  command: string
  measured: number | null
  unit: string
  threshold: number | null
  durationMs: number | null
  at: string
}): Record<string, unknown> {
  return { ...input }
}

function sectionOf(
  advanced: Record<string, unknown> | null,
  id: string,
): Record<string, unknown> | null {
  const sections = unknownArray(advanced === null ? undefined : advanced['sections']) ?? []
  for (const item of sections) {
    const row = record(item)
    if (row && row['id'] === id) return row
  }
  return null
}

interface CiArtifacts {
  readonly advanced: Record<string, unknown> | null
  readonly coverageRaw: Record<string, unknown> | null
  readonly mutationRaw: Record<string, unknown> | null
  readonly vitestRaw: Record<string, unknown> | null
  readonly stabilityRaw: Record<string, unknown> | null
  readonly junitTests: CiTestsSummary | null
}

function artifactPathsOf(dir: string): CiSnapshotResult['sources'] {
  return {
    reliabilityAdvanced: findArtifactFile(dir, ARTIFACT_NAMES.reliabilityAdvanced),
    coverage: findArtifactFile(dir, ARTIFACT_NAMES.coverage),
    mutation: findArtifactFile(dir, ARTIFACT_NAMES.mutation),
    vitest: findArtifactFile(dir, ARTIFACT_NAMES.vitest),
    stability: findArtifactFile(dir, ARTIFACT_NAMES.stability),
    junit: findArtifactFile(dir, ARTIFACT_NAMES.junit),
  }
}

function readCiArtifacts(paths: CiSnapshotResult['sources']): CiArtifacts {
  const vitestRaw = paths.vitest === null ? null : readJson(paths.vitest)
  return {
    advanced: paths.reliabilityAdvanced === null ? null : readJson(paths.reliabilityAdvanced),
    coverageRaw: paths.coverage === null ? null : readJson(paths.coverage),
    mutationRaw: paths.mutation === null ? null : readJson(paths.mutation),
    vitestRaw,
    stabilityRaw: paths.stability === null ? null : readJson(paths.stability),
    junitTests: vitestRaw === null && paths.junit !== null ? readJUnitTests(paths.junit) : null,
  }
}

function artifactWarningsOf(paths: CiSnapshotResult['sources'], raws: CiArtifacts): string[] {
  const warnings: string[] = []
  if (paths.reliabilityAdvanced !== null && raws.advanced === null) {
    warnings.push('reliability-advanced.json 无法解析')
  }
  if (paths.coverage !== null && raws.coverageRaw === null) {
    warnings.push('coverage-summary.json 无法解析')
  }
  if (paths.mutation !== null && raws.mutationRaw === null) {
    warnings.push('mutation-incremental.json 无法解析')
  }
  if (paths.stability !== null && raws.stabilityRaw === null) {
    warnings.push('stability.json 无法解析')
  }
  if (paths.junit !== null && raws.vitestRaw === null && raws.junitTests === null) {
    warnings.push('junit.xml 无法解析用例计数')
  }
  return warnings
}

interface CiTestsSummary {
  readonly files: number
  readonly total: number
  readonly passed: number
  readonly failed: number
  readonly skipped: number
  readonly durationMs: number
}

function junitAttributes(tag: string): ReadonlyMap<string, string> {
  const values = new Map<string, string>()
  for (const match of tag.matchAll(/(?:^|\s)(\w+)="([^"]*)"/g)) {
    const key = match[1]
    const value = match[2]
    if (key !== undefined && value !== undefined) values.set(key, value)
  }
  return values
}

function junitCount(attributes: ReadonlyMap<string, string>, name: string): number | null {
  const raw = attributes.get(name)
  if (raw === undefined || !/^\d+$/.test(raw)) return null
  const value = Number(raw)
  return Number.isSafeInteger(value) ? value : null
}

function junitSuiteTotals(body: string): {
  readonly files: number
  readonly cases: number
  readonly failures: number
  readonly errors: number
  readonly skipped: number
} | null {
  let files = 0
  let cases = 0
  let failures = 0
  let errors = 0
  let skipped = 0
  for (const suite of body.matchAll(/<testsuite\b([^>]*)>/g)) {
    const attributes = junitAttributes(suite[1] ?? '')
    const suiteTotal = junitCount(attributes, 'tests')
    const suiteFailures = junitCount(attributes, 'failures')
    const suiteErrors = junitCount(attributes, 'errors') ?? 0
    const suiteSkipped = junitCount(attributes, 'skipped') ?? 0
    if (suiteTotal === null || suiteFailures === null) return null
    files += 1
    cases += suiteTotal
    failures += suiteFailures
    errors += suiteErrors
    skipped += suiteSkipped
  }
  return { files, cases, failures, errors, skipped }
}

function readJUnitTests(path: string): CiTestsSummary | null {
  try {
    const xml = readFileSync(path, 'utf8')
    const match = /<testsuites\b([^>]*)>([\s\S]*)<\/testsuites>\s*$/.exec(xml)
    if (match === null) return null
    const root = junitAttributes(match[1] ?? '')
    const total = junitCount(root, 'tests')
    const failures = junitCount(root, 'failures')
    const errors = junitCount(root, 'errors') ?? 0
    const seconds = root.get('time')
    if (total === null || failures === null || seconds === undefined) return null
    if (!/^\d+(?:\.\d+)?$/.test(seconds)) return null
    const totals = junitSuiteTotals(match[2] ?? '')
    if (totals === null) return null
    if (totals.cases !== total || totals.failures !== failures || totals.errors !== errors) {
      return null
    }
    const failed = failures + errors
    return {
      files: totals.files,
      total,
      passed: Math.max(0, total - failed - totals.skipped),
      failed,
      skipped: totals.skipped,
      durationMs: Math.round(Number(seconds) * 1000),
    }
  } catch {
    return null
  }
}

function testsSummaryOf(vitestRaw: Record<string, unknown> | null): CiTestsSummary | null {
  if (vitestRaw === null) return null
  const results = vitestRaw['testResults']
  return {
    files: Array.isArray(results) ? results.length : 0,
    total: num(vitestRaw['numTotalTests']),
    passed: num(vitestRaw['numPassedTests']),
    failed: num(vitestRaw['numFailedTests']),
    skipped: num(vitestRaw['numPendingTests']),
    durationMs: num(vitestRaw['durationMs']),
  }
}

function testsGateOf(input: {
  readonly tests: CiTestsSummary | null
  readonly junit: boolean
  readonly coverageSection: Record<string, unknown> | null
  readonly generatedAt: string
  readonly warnings: string[]
}): Record<string, unknown> {
  const tests = input.tests
  if (tests !== null) {
    return gate({
      id: 'tests',
      label: '行为测试',
      status: tests.failed === 0 ? 'pass' : 'fail',
      command: input.junit ? 'CI: junit.xml' : 'CI: vitest run',
      measured: tests.failed,
      unit: 'failed tests',
      threshold: 0,
      durationMs: tests.durationMs || null,
      at: input.generatedAt,
    })
  }
  const coverageSection = input.coverageSection
  if (coverageSection !== null) {
    const passed = coverageSection['status'] === 'PASS'
    input.warnings.push('没有 vitest.json；行为测试结果由 coverage 段推断（job 失败即证据）')
    return gate({
      id: 'tests',
      label: '行为测试',
      status: passed ? 'pass' : 'fail',
      command: 'CI: just coverage（内含全量行为测试）',
      measured: passed ? 0 : null,
      unit: 'failed tests',
      threshold: 0,
      durationMs:
        typeof coverageSection['durationMs'] === 'number' ? coverageSection['durationMs'] : null,
      at: typeof coverageSection['at'] === 'string' ? coverageSection['at'] : input.generatedAt,
    })
  }
  return gate({
    id: 'tests',
    label: '行为测试',
    status: 'not_run',
    command: 'CI artifact 未包含行为测试结果',
    measured: null,
    unit: 'failed tests',
    threshold: 0,
    durationMs: null,
    at: input.generatedAt,
  })
}

function coverageGateOf(
  coverage: ReliabilityCoverage | null,
  generatedAt: string,
): Record<string, unknown> {
  if (coverage === null) {
    return gate({
      id: 'coverage',
      label: '覆盖率',
      status: 'not_run',
      command: 'CI artifact 未包含 coverage-summary.json',
      measured: null,
      unit: '% lines',
      threshold: 90,
      durationMs: null,
      at: generatedAt,
    })
  }
  return gate({
    id: 'coverage',
    label: '覆盖率',
    status: coveragePasses(coverage) ? 'pass' : 'fail',
    command: 'CI: just coverage',
    measured: typeof coverage['lines'] === 'number' ? coverage['lines'] : null,
    unit: '% lines',
    threshold: num(record(coverage['thresholds'])?.['lines'], 100),
    durationMs: null,
    at: generatedAt,
  })
}

function mutationGateOf(
  mutation: Record<string, unknown> | null,
  mutationRaw: Record<string, unknown> | null,
  generatedAt: string,
): Record<string, unknown> {
  if (mutation === null) {
    return gate({
      id: 'mutation',
      label: '变异测试',
      status: 'not_run',
      command: 'CI artifact 未包含 mutation-incremental.json',
      measured: null,
      unit: '% score',
      threshold: 80,
      durationMs: null,
      at: generatedAt,
    })
  }
  const score = mutation['score']
  const passed =
    mutationRaw !== null &&
    mutationRaw['status'] === 'PASS' &&
    typeof score === 'number' &&
    score >= num(record(mutation['thresholds'])?.['break'], 80)
  return gate({
    id: 'mutation',
    label: '变异测试',
    status: passed ? 'pass' : 'fail',
    command: `CI: mutation-incremental（${text(mutationRaw === null ? undefined : mutationRaw['scope'], 'unknown')}）`,
    measured: typeof score === 'number' ? score : null,
    unit: '% score',
    threshold: num(record(mutation['thresholds'])?.['break'], 80),
    durationMs:
      mutationRaw !== null && typeof mutationRaw['durationMs'] === 'number'
        ? mutationRaw['durationMs']
        : null,
    at: generatedAt,
  })
}

function artifactsOf(
  dir: string,
  paths: CiSnapshotResult['sources'],
): Record<string, string | null> {
  return {
    vitest: paths.vitest === null ? null : relativeArtifact(dir, paths.vitest),
    coverage: paths.coverage === null ? null : relativeArtifact(dir, paths.coverage),
    mutation: paths.mutation === null ? null : relativeArtifact(dir, paths.mutation),
    stability: paths.stability === null ? null : relativeArtifact(dir, paths.stability),
    junit: paths.junit === null ? null : relativeArtifact(dir, paths.junit),
    reliability:
      paths.reliabilityAdvanced === null ? null : relativeArtifact(dir, paths.reliabilityAdvanced),
  }
}

// 工作流名按 artifact 目录名判断：gh 下载后的目录形如 nightly-* / reliability-advanced。
function workflowOf(input: CiSnapshotInput, artifacts: Record<string, string | null>): string {
  if (input.workflow !== undefined) return input.workflow
  const artifactPaths = Object.values(artifacts).filter((path): path is string => path !== null)
  return artifactPaths.some((path) =>
    path.split('/').some((segment) => segment.startsWith('nightly-')),
  )
    ? 'Nightly quality'
    : 'Engineering quality'
}

function hasRecognizableReport(paths: CiSnapshotResult['sources']): boolean {
  return (
    paths.reliabilityAdvanced !== null ||
    paths.coverage !== null ||
    paths.mutation !== null ||
    paths.vitest !== null ||
    paths.stability !== null ||
    paths.junit !== null
  )
}

export function buildCiSnapshot(input: CiSnapshotInput): CiSnapshotResult {
  const now = input.now ?? new Date()
  const generatedAt = now.toISOString()
  const paths = artifactPathsOf(input.dir)
  if (!hasRecognizableReport(paths)) {
    throw new Error(
      `CI artifact 目录里没有可识别的报告（需要 ${Object.values(ARTIFACT_NAMES).join(' / ')}）：${input.dir}`,
    )
  }
  const raws = readCiArtifacts(paths)
  const warnings = artifactWarningsOf(paths, raws)
  const advanced = raws.advanced
  const head = ciHeadOf(advanced, input)
  const branch = input.branch ?? ''
  if (head === '') warnings.push('artifact 里没有提交身份（head），快照会按过期处理')

  const gates: Record<string, unknown>[] = STATIC_GATES.map((item) =>
    gate({
      id: item.id,
      label: item.label,
      status: 'skipped',
      command: 'CI artifact 未包含静态门禁结果',
      measured: null,
      unit: '',
      threshold: null,
      durationMs: null,
      at: generatedAt,
    }),
  )

  const coverage = raws.coverageRaw === null ? null : coverageSummaryOf(raws.coverageRaw)
  const mutation = raws.mutationRaw === null ? null : mutationSummaryOf(raws.mutationRaw)
  const vitestTests = testsSummaryOf(raws.vitestRaw)
  const tests = vitestTests ?? raws.junitTests
  gates.push(
    testsGateOf({
      tests,
      junit: vitestTests === null && raws.junitTests !== null,
      coverageSection: sectionOf(advanced, 'coverage'),
      generatedAt,
      warnings,
    }),
  )
  gates.push(coverageGateOf(coverage, generatedAt))
  gates.push(mutationGateOf(mutation, raws.mutationRaw, generatedAt))

  const dirName =
    input.dir
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .pop() ?? ''
  const runId = input.runId ?? (/^\d+$/.test(dirName) ? dirName : '')
  const artifacts = artifactsOf(input.dir, paths)
  const workflow = workflowOf(input, artifacts)

  const snapshot: Record<string, unknown> = {
    schemaVersion: 1,
    project: 'ForgeLoop',
    source: 'ci',
    generatedAt,
    ci: ciMetadataOf(input, { runId, workflow, head, branch }),
    git: { head, branch, dirty: false },
    package: { name: 'forgeloop-dsh', version: '' },
    gates,
    tests,
    stability: summarizeStability(raws.stabilityRaw),
    coverage,
    mutation,
    budgets: null,
    suppressions: null,
    artifacts,
  }
  return { snapshot, warnings, sources: paths }
}

function ciHeadOf(advanced: Record<string, unknown> | null, input: CiSnapshotInput): string {
  const advancedHead = advanced?.['head']
  if (typeof advancedHead === 'string' && advancedHead !== '') return advancedHead
  return input.head ?? ''
}

function ciMetadataOf(
  input: CiSnapshotInput,
  identity: { runId: string; workflow: string; head: string; branch: string },
): Record<string, unknown> {
  return {
    ...identity,
    artifactDir: input.dir,
    ...(input.runAttempt === undefined ? {} : { runAttempt: input.runAttempt }),
    ...(input.event === undefined ? {} : { event: input.event }),
    ...(input.conclusion === undefined ? {} : { conclusion: input.conclusion }),
    ...(input.runUrl === undefined ? {} : { runUrl: input.runUrl }),
  }
}

/** 判断目录是否存在，供 CLI 提前给出明确错误。 */
export function assertArtifactDir(dir: string): void {
  if (!existsSync(dir)) throw new Error(`CI artifact 目录不存在：${dir}`)
}
