export const COVERAGE_METRICS = ['lines', 'statements', 'functions', 'branches'] as const

export type CoverageMetric = (typeof COVERAGE_METRICS)[number]

export interface CoverageThresholds {
  readonly lines: number
  readonly statements: number
  readonly functions: number
  readonly branches: number
}

export interface CoveragePercentages {
  readonly lines: number | null
  readonly statements: number | null
  readonly functions: number | null
  readonly branches: number | null
}

export interface CoverageFile extends CoveragePercentages {
  readonly path: string
}

export interface CoverageGap {
  readonly metric: CoverageMetric
  readonly actual: number | null
  readonly target: number
}

export interface CoverageFailure {
  readonly path: string
  readonly gaps: readonly CoverageGap[]
}

export interface PerFileCoverage {
  readonly total: number
  readonly passed: number
  readonly failures: readonly CoverageFailure[]
  readonly omittedFailures: number
}

export interface CoveragePolicy {
  readonly thresholds: CoverageThresholds
  readonly overrides: Readonly<Record<string, Partial<CoverageThresholds>>>
}

export const COVERAGE_FAILURE_LIMIT = 200

export function isCoverageMetric(value: unknown): value is CoverageMetric {
  return COVERAGE_METRICS.some((metric) => metric === value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function thresholdOf(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/** 读取 vitest coverage.thresholds 配置；精确路径覆盖与全局门槛取较高者，结果与逐文件门禁一致。 */
export function coveragePolicyFrom(configured: Readonly<Record<string, unknown>>): CoveragePolicy {
  const thresholds: CoverageThresholds = {
    lines: thresholdOf(configured['lines'], 100),
    statements: thresholdOf(configured['statements'], 100),
    functions: thresholdOf(configured['functions'], 100),
    branches: thresholdOf(configured['branches'], 100),
  }
  const overrides: Record<string, Partial<CoverageThresholds>> = {}
  for (const [key, value] of Object.entries(configured)) {
    if (isCoverageMetric(key)) continue
    if (!isRecord(value)) continue
    if (/[*?[\]{}()!+@]/.test(key)) {
      throw new Error(`覆盖率阈值暂不支持通配符写法：${key}`)
    }
    const override: Partial<Record<CoverageMetric, number>> = {}
    for (const metric of COVERAGE_METRICS) {
      const threshold = value[metric]
      if (typeof threshold === 'number' && Number.isFinite(threshold)) {
        override[metric] = threshold
      }
    }
    if (Object.keys(override).length > 0) overrides[key] = override
  }
  return { thresholds, overrides }
}

/** 某个源码文件的四项有效门槛；支持完整仓库路径与包内相对路径。 */
export function coverageTargets(path: string, policy: CoveragePolicy): CoverageThresholds {
  const relative = path.replace(/^packages\/forgeloop\//, '')
  const override = policy.overrides[path] ?? policy.overrides[relative]
  if (override === undefined) return policy.thresholds
  return {
    lines: Math.max(policy.thresholds.lines, override.lines ?? 0),
    statements: Math.max(policy.thresholds.statements, override.statements ?? 0),
    functions: Math.max(policy.thresholds.functions, override.functions ?? 0),
    branches: Math.max(policy.thresholds.branches, override.branches ?? 0),
  }
}

export function coverageGaps(file: CoverageFile, targets: CoverageThresholds): CoverageGap[] {
  const gaps: CoverageGap[] = []
  for (const metric of COVERAGE_METRICS) {
    const actual = file[metric]
    if (actual === null || actual < targets[metric]) {
      gaps.push({ metric, actual, target: targets[metric] })
    }
  }
  return gaps
}

/** 对完整文件清单（不是页面截断后的清单）逐文件核对四项门槛。 */
export function assessCoverage(
  files: readonly CoverageFile[],
  policy: CoveragePolicy,
  limit = COVERAGE_FAILURE_LIMIT,
): PerFileCoverage {
  const failed: CoverageFailure[] = []
  for (const file of files) {
    const gaps = coverageGaps(file, coverageTargets(file.path, policy))
    if (gaps.length > 0) failed.push({ path: file.path, gaps })
  }
  const shown = failed.slice(0, Math.max(0, limit))
  return {
    total: files.length,
    passed: files.length - failed.length,
    failures: shown,
    omittedFailures: failed.length - shown.length,
  }
}

export function coverageGatePasses(input: {
  readonly totals: CoveragePercentages
  readonly thresholds: CoverageThresholds
  readonly perFile: PerFileCoverage | null | undefined
}): boolean {
  for (const metric of COVERAGE_METRICS) {
    const actual = input.totals[metric]
    if (actual === null || actual < input.thresholds[metric]) return false
  }
  const perFile = input.perFile
  return (
    perFile !== undefined &&
    perFile !== null &&
    perFile.total > 0 &&
    perFile.passed === perFile.total
  )
}
