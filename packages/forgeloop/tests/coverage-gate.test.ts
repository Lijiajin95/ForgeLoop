import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import config from '../vitest.config.js'
import {
  evaluateCoverageGate,
  normalizeCoverageSourcePath,
  trackedSourcePaths,
} from '../../../scripts/ts/coverage-gate.ts'
import {
  parseCoverageCounts,
  parseCoverageMetric,
  recountFinalCoverageFile,
} from '../../../scripts/ts/coverage-counts.ts'
import { isRecord } from '../../../scripts/ts/support/runtime.ts'

type Metric = 'lines' | 'statements' | 'functions' | 'branches'
type MetricCounts = Record<Metric, { readonly covered: number; readonly total: number }>

const METRICS: readonly Metric[] = ['lines', 'statements', 'functions', 'branches']
const SCRIPT = resolve(import.meta.dirname, '../../../scripts/ts/coverage-gate.ts')
const REPO_ROOT = resolve(import.meta.dirname, '../../..')
const temporaries: string[] = []

function makeTemporary(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temporaries.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of temporaries.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function metrics(
  overrides: Partial<Record<Metric, readonly [covered: number, total: number]>> = {},
): MetricCounts {
  const base = {
    lines: [1, 1] as const,
    statements: [1, 1] as const,
    functions: [1, 1] as const,
    branches: [1, 1] as const,
  }
  const lines = overrides.lines ?? base.lines
  const statements = overrides.statements ?? lines
  return {
    lines: { covered: lines[0], total: lines[1] },
    statements: { covered: statements[0], total: statements[1] },
    functions: {
      covered: (overrides.functions ?? base.functions)[0],
      total: (overrides.functions ?? base.functions)[1],
    },
    branches: {
      covered: (overrides.branches ?? base.branches)[0],
      total: (overrides.branches ?? base.branches)[1],
    },
  }
}

function percent(covered: number, total: number): number {
  return total === 0 ? 100 : (covered / total) * 100
}

function summaryMetrics(
  counts: MetricCounts,
  pctOverrides: Partial<Record<Metric, number>> = {},
): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const metric of METRICS) {
    result[metric] = {
      total: counts[metric].total,
      covered: counts[metric].covered,
      skipped: 0,
      pct: pctOverrides[metric] ?? percent(counts[metric].covered, counts[metric].total),
    }
  }
  return result
}

function sumCounts(files: readonly MetricCounts[]): MetricCounts {
  const result: Record<Metric, { covered: number; total: number }> = {
    lines: { covered: 0, total: 0 },
    statements: { covered: 0, total: 0 },
    functions: { covered: 0, total: 0 },
    branches: { covered: 0, total: 0 },
  }
  for (const file of files) {
    for (const metric of METRICS) {
      result[metric].covered += file[metric].covered
      result[metric].total += file[metric].total
    }
  }
  return result
}

function absoluteSource(name: string): string {
  return `/runner/packages/forgeloop/src/${name}`
}

function sourcePath(name: string): string {
  return `packages/forgeloop/src/${name}`
}

interface FinalFixture {
  readonly statementMap: Record<string, unknown>
  readonly s: Record<string, number>
  readonly fnMap: Record<string, unknown>
  readonly f: Record<string, number>
  readonly branchMap: Record<string, unknown>
  readonly b: Record<string, number[]>
}

function finalFile(counts: MetricCounts): FinalFixture {
  if (
    counts.lines.total !== counts.statements.total ||
    counts.lines.covered !== counts.statements.covered
  ) {
    throw new Error('fixture lines and statements must have the same shape')
  }
  const statementMap: Record<string, unknown> = {}
  const s: Record<string, number> = {}
  for (let index = 0; index < counts.statements.total; index += 1) {
    statementMap[`s${index}`] = {
      start: { line: index + 1, column: 0 },
      end: { line: index + 1, column: 1 },
    }
    s[`s${index}`] = index < counts.statements.covered ? 1 : 0
  }
  const fnMap: Record<string, unknown> = {}
  const f: Record<string, number> = {}
  for (let index = 0; index < counts.functions.total; index += 1) {
    fnMap[`f${index}`] = { name: `f${index}` }
    f[`f${index}`] = index < counts.functions.covered ? 1 : 0
  }
  const branchMap: Record<string, unknown> = {}
  const b: Record<string, number[]> = {}
  for (let index = 0; index < counts.branches.total; index += 1) {
    branchMap[`b${index}`] = { type: 'if' }
    b[`b${index}`] = [index < counts.branches.covered ? 1 : 0]
  }
  return { statementMap, s, fnMap, f, branchMap, b }
}

function summaryOf(
  files: Record<string, MetricCounts>,
  options: {
    readonly totals?: MetricCounts
    readonly pctOverrides?: Record<string, Partial<Record<Metric, number>>>
  } = {},
): Record<string, unknown> {
  const totals = options.totals ?? sumCounts(Object.values(files))
  const result: Record<string, unknown> = {
    total: summaryMetrics(totals, options.pctOverrides?.['total']),
  }
  for (const [name, counts] of Object.entries(files)) {
    result[absoluteSource(name)] = summaryMetrics(counts, options.pctOverrides?.[name])
  }
  return result
}

function finalOf(files: Record<string, MetricCounts>): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const [name, counts] of Object.entries(files)) {
    result[absoluteSource(name)] = finalFile(counts)
  }
  return result
}

describe('coverage raw count parsing', () => {
  it('requires non-negative integer counts with covered never above total', () => {
    expect(parseCoverageCounts(metrics())).toMatchObject({
      lines: { covered: 1, total: 1 },
      branches: { covered: 1, total: 1 },
    })
    expect(
      parseCoverageCounts({ ...summaryMetrics(metrics()), lines: { total: -1, covered: 0 } }),
    ).toBeNull()
    expect(
      parseCoverageCounts({ ...summaryMetrics(metrics()), lines: { total: 2, covered: -1 } }),
    ).toBeNull()
    expect(
      parseCoverageCounts({ ...summaryMetrics(metrics()), lines: { total: 2, covered: 3 } }),
    ).toBeNull()
    expect(
      parseCoverageCounts({ ...summaryMetrics(metrics()), lines: { total: 2.5, covered: 1 } }),
    ).toBeNull()
    expect(parseCoverageMetric({ total: 0, covered: 0 })).toEqual({ total: 0, covered: 0 })
    expect(parseCoverageMetric({ total: 1, covered: 1.5 })).toBeNull()
  })

  it('recounts final maps without trusting coverage-summary percentages', () => {
    const counts = metrics({ lines: [2, 3], functions: [1, 2], branches: [1, 3] })
    expect(recountFinalCoverageFile(finalFile(counts))).toEqual(counts)
    const malformed = finalFile(counts)
    expect(recountFinalCoverageFile({ ...malformed, s: {} })).toBeNull()
    expect(
      recountFinalCoverageFile({
        ...malformed,
        b: { ...malformed.b, b0: ['bad'] },
      }),
    ).toBeNull()
  })
})

describe('coverage gate', () => {
  it('pins all four per-file thresholds to 100 percent and wires both gate entry points', () => {
    expect(config.test?.coverage?.thresholds).toMatchObject({
      lines: 100,
      statements: 100,
      functions: 100,
      branches: 100,
      perFile: true,
    })
    const justfile = readFileSync(join(REPO_ROOT, 'justfile'), 'utf8')
    expect(justfile).toMatch(
      /coverage:\n\s+\{\{ pnpm \}\} --filter forgeloop-dsh run coverage\n\s+\{\{ node \}\} scripts\/ts\/coverage-gate\.ts/,
    )
    const checkRepo = readFileSync(join(REPO_ROOT, 'scripts/ts/check-repo.ts'), 'utf8')
    expect(checkRepo).toContain("node('scripts/ts/coverage-gate.ts')")
    expect(checkRepo).toContain(
      'const testSteps = withCoverage ? [testStep, coverageGateStep] : [testStep]',
    )
  })

  it('passes only when every tracked source file matches all four raw counts', () => {
    const files = {
      'a.ts': metrics({ lines: [3, 3], functions: [2, 2], branches: [2, 2] }),
      'b.ts': metrics(),
    }
    const result = evaluateCoverageGate({
      summary: summaryOf(files),
      final: finalOf(files),
      inventory: Object.keys(files).map(sourcePath),
    })
    expect(result.errors).toEqual([])
    expect(result.ok).toBe(true)
    expect(result.passedFiles).toBe(2)
    expect(result.summaryFiles).toBe(2)
    expect(result.finalFiles).toBe(2)
    expect(result.zeroEntity).toEqual([])
  })

  it('rejects a single uncovered branch and ignores a rounded 100 percent', () => {
    const files = { 'missing.ts': metrics({ branches: [2, 3] }) }
    const result = evaluateCoverageGate({
      summary: summaryOf(files, { pctOverrides: { 'missing.ts': { branches: 100 } } }),
      final: finalOf(files),
      inventory: [sourcePath('missing.ts')],
    })
    expect(result.ok).toBe(false)
    expect(result.errors).toContain(`${sourcePath('missing.ts')} 覆盖率未满：branches 2/3`)
  })

  it('rejects 99999/100000 even when the summary rounds pct to 100', () => {
    const files = { 'almost.ts': metrics({ lines: [99_999, 100_000] }) }
    const result = evaluateCoverageGate({
      summary: summaryOf(files, {
        pctOverrides: {
          'almost.ts': { lines: 100, statements: 100 },
          total: { lines: 100, statements: 100 },
        },
      }),
      final: finalOf(files),
      inventory: [sourcePath('almost.ts')],
    })
    expect(result.ok).toBe(false)
    expect(result.errors).toContain(`${sourcePath('almost.ts')} 覆盖率未满：lines 99999/100000`)
    expect(result.errors).toContain(
      `${sourcePath('almost.ts')} 覆盖率未满：statements 99999/100000`,
    )
  })

  it('accepts 0/0 metrics as full coverage and lists them separately', () => {
    const files = {
      'labels.ts': metrics({ functions: [0, 0], branches: [0, 0] }),
      'logic.ts': metrics(),
    }
    const result = evaluateCoverageGate({
      summary: summaryOf(files),
      final: finalOf(files),
      inventory: Object.keys(files).map(sourcePath),
    })
    expect(result.errors).toEqual([])
    expect(result.ok).toBe(true)
    expect(result.passedFiles).toBe(2)
    expect(result.zeroEntity).toEqual([
      { path: sourcePath('labels.ts'), metrics: ['functions', 'branches'] },
    ])
  })

  it('fails closed on missing, extra, negative, and total-inconsistent files', () => {
    const files = { 'a.ts': metrics(), 'b.ts': metrics() }
    const summary = summaryOf(files)
    const final = finalOf(files)
    expect(
      evaluateCoverageGate({
        summary,
        final,
        inventory: [sourcePath('a.ts')],
      }).errors,
    ).toContain(`${sourcePath('b.ts')} 存在覆盖率记录，但不在 Git 应计源码中`)
    expect(
      evaluateCoverageGate({
        summary: summaryOf({ 'a.ts': metrics() }),
        final: finalOf({ 'a.ts': metrics() }),
        inventory: [sourcePath('a.ts'), sourcePath('b.ts')],
      }).errors,
    ).toContain(`缺少覆盖率文件：${sourcePath('b.ts')}`)

    const negative = summaryOf(files)
    negative[absoluteSource('a.ts')] = {
      ...summaryMetrics(metrics()),
      lines: { total: -1, covered: 0, skipped: 0, pct: 0 },
    }
    expect(
      evaluateCoverageGate({
        summary: negative,
        final,
        inventory: Object.keys(files).map(sourcePath),
      }).errors.join('\n'),
    ).toContain('summary 计数无效')

    const wrongTotal = summaryOf(files, {
      totals: metrics({ lines: [2, 3] }),
    })
    expect(
      evaluateCoverageGate({
        summary: wrongTotal,
        final,
        inventory: Object.keys(files).map(sourcePath),
      }).errors.join('\n'),
    ).toContain('summary.total 与文件汇总不一致：lines')
  })

  it('fails closed when coverage-final is missing, extra, or disagrees with the summary', () => {
    const files = { 'a.ts': metrics({ branches: [1, 2] }) }
    const summary = summaryOf({ 'a.ts': metrics({ branches: [2, 2] }) })
    expect(
      evaluateCoverageGate({
        summary,
        final: finalOf(files),
        inventory: [sourcePath('a.ts')],
      }).errors.join('\n'),
    ).toContain(`${sourcePath('a.ts')} final 与 summary 不一致：branches`)
    expect(
      evaluateCoverageGate({
        summary,
        final: finalOf({}),
        inventory: [sourcePath('a.ts')],
      }).errors.join('\n'),
    ).toContain(`${sourcePath('a.ts')} 缺少 coverage-final 记录`)
    expect(
      evaluateCoverageGate({ summary: null, final: null, inventory: [] }).errors.join('\n'),
    ).toContain('缺少 coverage-summary.json 报告')
    expect(
      evaluateCoverageGate({ summary: null, final: null, inventory: [] }).errors.join('\n'),
    ).toContain('缺少 coverage-final.json 报告')
  })

  it('normalizes only counted source files and rejects traversal or declaration files', () => {
    expect(normalizeCoverageSourcePath('/runner/packages/forgeloop/src/runtime/a.ts')).toBe(
      'packages/forgeloop/src/runtime/a.ts',
    )
    expect(normalizeCoverageSourcePath('src/client/a.ts')).toBe(
      'packages/forgeloop/src/client/a.ts',
    )
    expect(normalizeCoverageSourcePath('/runner/packages/forgeloop/src/../package.json')).toBeNull()
    expect(normalizeCoverageSourcePath('/runner/packages/forgeloop/src/a.d.ts')).toBeNull()
    expect(normalizeCoverageSourcePath('/runner/packages/forgeloop/tests/a.test.ts')).toBeNull()
  })
})

describe('coverage gate CLI source inventory', () => {
  function makeRepository(files: readonly string[]): string {
    const root = makeTemporary('forgeloop-coverage-gate-')
    execFileSync('git', ['init', '-q'], { cwd: root })
    for (const file of files) {
      const path = join(root, file)
      mkdirSync(join(path, '..'), { recursive: true })
      writeFileSync(path, 'export const value = 1\n', 'utf8')
    }
    if (files.length > 0) execFileSync('git', ['add', '--', ...files], { cwd: root })
    return root
  }

  function writeCoverage(root: string, files: Record<string, MetricCounts>): void {
    const dir = join(root, 'packages/forgeloop/coverage')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'coverage-summary.json'), JSON.stringify(summaryOf(files)), 'utf8')
    writeFileSync(join(dir, 'coverage-final.json'), JSON.stringify(finalOf(files)), 'utf8')
  }

  function runCli(root: string): { status: number | null; body: Record<string, unknown> } {
    const result = spawnSync(process.execPath, [SCRIPT, '--root', root, '--json'], {
      encoding: 'utf8',
      timeout: 30_000,
    })
    const parsed: unknown = JSON.parse(result.stdout)
    if (!isRecord(parsed)) throw new Error('coverage-gate JSON 输出不是对象')
    return { status: result.status, body: parsed }
  }

  it('lists only tracked non-declaration sources', () => {
    const root = makeRepository([
      'packages/forgeloop/src/a.ts',
      'packages/forgeloop/src/a.d.ts',
      'packages/forgeloop/src/__assertion_probe_1.ts',
      'packages/forgeloop/tests/a.test.ts',
    ])
    expect(trackedSourcePaths(root)).toEqual(['packages/forgeloop/src/a.ts'])
  })

  it('fails closed when coverage reports are missing', () => {
    const root = makeRepository(['packages/forgeloop/src/a.ts'])
    const run = runCli(root)
    expect(run.status).toBe(1)
    expect(run.body['ok']).toBe(false)
    expect(run.body['inventory']).toEqual(['packages/forgeloop/src/a.ts'])
    expect(String(run.body['errors'])).toContain('缺少 coverage-summary.json 报告')
  })

  it('passes a complete report that exactly covers the tracked source list', () => {
    const root = makeRepository(['packages/forgeloop/src/a.ts', 'packages/forgeloop/src/labels.ts'])
    writeCoverage(root, {
      'a.ts': metrics(),
      'labels.ts': metrics({ functions: [0, 0], branches: [0, 0] }),
    })
    const run = runCli(root)
    expect(run.body).toMatchObject({
      ok: true,
      inventory: ['packages/forgeloop/src/a.ts', 'packages/forgeloop/src/labels.ts'],
      passedFiles: 2,
      summaryFiles: 2,
      finalFiles: 2,
      zeroEntity: [
        {
          path: 'packages/forgeloop/src/labels.ts',
          metrics: ['functions', 'branches'],
        },
      ],
      errors: [],
    })
    expect(run.status).toBe(0)
  })
})
