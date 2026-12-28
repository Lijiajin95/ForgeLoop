import {
  COVERAGE_METRICS,
  type CoverageMetric,
  type CoveragePercentages,
} from '../../packages/forgeloop/src/domain/coverage.ts'
import { isRecord } from './support/runtime.ts'

export interface CoverageCount {
  readonly covered: number
  readonly total: number
}

export type CoverageCounts = Record<CoverageMetric, CoverageCount>

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

export function parseCoverageMetric(value: unknown): CoverageCount | null {
  if (!isRecord(value)) return null
  const total = value['total']
  const covered = value['covered']
  if (!isCount(total) || !isCount(covered) || covered > total) return null
  const skipped = value['skipped']
  if (skipped !== undefined && !isCount(skipped)) return null
  return { total, covered }
}

export function parseCoverageCounts(value: unknown): CoverageCounts | null {
  if (!isRecord(value)) return null
  const lines = parseCoverageMetric(value['lines'])
  const statements = parseCoverageMetric(value['statements'])
  const functions = parseCoverageMetric(value['functions'])
  const branches = parseCoverageMetric(value['branches'])
  if (lines === null || statements === null || functions === null || branches === null) return null
  return { lines, statements, functions, branches }
}

export function coveragePercentagesOf(counts: CoverageCounts): CoveragePercentages {
  const percentage = (metric: CoverageMetric): number => {
    const count = counts[metric]
    return count.total === 0 ? 100 : (count.covered / count.total) * 100
  }
  return {
    lines: percentage('lines'),
    statements: percentage('statements'),
    functions: percentage('functions'),
    branches: percentage('branches'),
  }
}

export function zeroEntityMetricsOf(counts: CoverageCounts): CoverageMetric[] {
  return COVERAGE_METRICS.filter((metric) => counts[metric].total === 0)
}

function sameKeys(left: Record<string, unknown>, right: Record<string, unknown>): boolean {
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  return leftKeys.length === rightKeys.length && leftKeys.every((key) => Object.hasOwn(right, key))
}

function nonNegativeCount(value: unknown): number | null {
  return isCount(value) ? value : null
}

function countsFromMap(
  map: Record<string, unknown>,
  counts: Record<string, unknown>,
): number[] | null {
  if (!sameKeys(map, counts)) return null
  const values: number[] = []
  for (const key of Object.keys(map)) {
    const count = nonNegativeCount(counts[key])
    if (count === null) return null
    values.push(count)
  }
  return values
}

function recountBranches(
  branchMap: Record<string, unknown>,
  branchCounts: Record<string, unknown>,
): { covered: number; total: number } | null {
  if (!sameKeys(branchMap, branchCounts)) return null
  let covered = 0
  let total = 0
  for (const key of Object.keys(branchMap)) {
    const arms = branchCounts[key]
    if (!Array.isArray(arms)) return null
    for (const arm of arms) {
      const count = nonNegativeCount(arm)
      if (count === null) return null
      total += 1
      if (count > 0) covered += 1
    }
  }
  return { covered, total }
}

function statementLine(value: unknown): number | null {
  if (!isRecord(value)) return null
  const start = value['start']
  if (!isRecord(start)) return null
  const line = start['line']
  return typeof line === 'number' && Number.isInteger(line) && line > 0 ? line : null
}

interface FinalMaps {
  readonly statementMap: Record<string, unknown>
  readonly statements: Record<string, unknown>
  readonly fnMap: Record<string, unknown>
  readonly functions: Record<string, unknown>
  readonly branchMap: Record<string, unknown>
  readonly branches: Record<string, unknown>
}

function finalMapsOf(value: unknown): FinalMaps | null {
  if (!isRecord(value)) return null
  const statementMap = value['statementMap']
  const statements = value['s']
  const fnMap = value['fnMap']
  const functions = value['f']
  const branchMap = value['branchMap']
  const branches = value['b']
  if (
    !isRecord(statementMap) ||
    !isRecord(statements) ||
    !isRecord(fnMap) ||
    !isRecord(functions) ||
    !isRecord(branchMap) ||
    !isRecord(branches)
  ) {
    return null
  }
  return { statementMap, statements, fnMap, functions, branchMap, branches }
}

export function recountFinalCoverageFile(value: unknown): CoverageCounts | null {
  const maps = finalMapsOf(value)
  if (maps === null) return null
  const statementCounts = countsFromMap(maps.statementMap, maps.statements)
  const functionCounts = countsFromMap(maps.fnMap, maps.functions)
  const branchCounts = recountBranches(maps.branchMap, maps.branches)
  if (statementCounts === null || functionCounts === null || branchCounts === null) return null

  const lines = new Map<number, number>()
  for (const [index, key] of Object.keys(maps.statementMap).entries()) {
    const line = statementLine(maps.statementMap[key])
    if (line === null) return null
    lines.set(line, (lines.get(line) ?? 0) + (statementCounts[index] ?? 0))
  }
  return {
    lines: {
      total: lines.size,
      covered: [...lines.values()].filter((count) => count > 0).length,
    },
    statements: {
      total: statementCounts.length,
      covered: statementCounts.filter((count) => count > 0).length,
    },
    functions: {
      total: functionCounts.length,
      covered: functionCounts.filter((count) => count > 0).length,
    },
    branches: branchCounts,
  }
}
