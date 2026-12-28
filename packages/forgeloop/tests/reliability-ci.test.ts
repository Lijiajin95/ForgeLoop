import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import {
  buildCiSnapshot,
  coverageSummaryOf,
  findArtifactFile,
  localCoverageGate,
} from '../../../scripts/ts/reliability-ci.ts'
import {
  arrayFieldOf,
  fieldOf,
  numberFieldOf,
  recordFieldOf,
  recordOf,
  requireValue,
  stringFieldOf,
} from './support/runtime.js'

/**
 * CI 工件 → 可靠性快照的映射：只读文件、不执行命令；缺失的数据标 not_run/skipped，
 * 不能伪造成通过。页面 schema 与本地快照一致（gates/tests/coverage/mutation）。
 */

let root = ''

const ADVANCED = {
  schemaVersion: 1,
  project: 'ForgeLoop',
  generatedAt: '2026-11-12T01:15:12.542Z',
  base: '7825135',
  head: 'abc1234def5678',
  overall: 'PASS',
  sections: [
    {
      id: 'coverage',
      title: '覆盖率',
      status: 'PASS',
      durationMs: 241_000,
      at: '2026-11-12T01:15:10.000Z',
      detail: '覆盖报告生成；未达标：无',
    },
    { id: 'properties', title: '属性测试', status: 'PASS', durationMs: 1300 },
  ],
}

const COVERAGE = {
  total: {
    lines: { total: 10, covered: 10, skipped: 0, pct: 100 },
    statements: { total: 10, covered: 10, skipped: 0, pct: 100 },
    functions: { total: 2, covered: 2, skipped: 0, pct: 100 },
    branches: { total: 4, covered: 4, skipped: 0, pct: 100 },
  },
  '/home/runner/work/ForgeLoop/ForgeLoop/packages/forgeloop/src/domain/work.ts': {
    lines: { total: 10, covered: 10, skipped: 0, pct: 100 },
    statements: { total: 10, covered: 10, skipped: 0, pct: 100 },
    functions: { total: 2, covered: 2, skipped: 0, pct: 100 },
    branches: { total: 4, covered: 4, skipped: 0, pct: 100 },
  },
  '/home/runner/work/ForgeLoop/ForgeLoop/packages/forgeloop/tests/x.ts': {
    lines: { total: 1, covered: 1, skipped: 0, pct: 100 },
  },
}

const MUTATION = {
  generatedAt: '2026-11-12T01:15:12.000Z',
  scope: 'controlled',
  base: '7825135',
  head: 'abc1234def5678',
  break: 80,
  status: 'PASS',
  score: 95.1,
  denominator: 837,
  totals: { killed: 790, timeout: 6, survived: 39, noCoverage: 2, excluded: 0 },
  durationMs: 1_142_976,
}

function writeArtifact(relativePath: string, value: unknown): void {
  const path = join(root, relativePath)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

function nightlyDir(): string {
  return join(root, 'ci', '43132824985')
}

function seedNightly(): string {
  const dir = nightlyDir()
  writeArtifact('ci/43132824985/nightly-reliability-advanced/reliability-advanced.json', ADVANCED)
  writeArtifact('ci/43132824985/nightly-mutation-controlled/mutation-incremental.json', MUTATION)
  writeArtifact('ci/43132824985/nightly-coverage/coverage-summary.json', COVERAGE)
  return dir
}

interface GateSnapshot {
  readonly id: string
  readonly status: string
  readonly measured: number | null
}

function gatesOf(snapshot: Record<string, unknown>): GateSnapshot[] {
  return arrayFieldOf(snapshot, 'gates').map((item) => {
    const record = recordOf(item)
    const measured = record['measured']
    return {
      id: stringFieldOf(record, 'id'),
      status: stringFieldOf(record, 'status'),
      measured: typeof measured === 'number' ? measured : null,
    }
  })
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-ci-report-'))
})

afterEach(() => {
  rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('CI artifact ingestion', () => {
  it('maps a nightly artifact directory into the snapshot schema', () => {
    const built = buildCiSnapshot({ dir: seedNightly() })
    const snapshot = built.snapshot
    expect(snapshot['source']).toBe('ci')
    expect(stringFieldOf(recordFieldOf(snapshot, 'git'), 'head')).toBe('abc1234def5678')
    const ci = recordFieldOf(snapshot, 'ci')
    expect(stringFieldOf(ci, 'runId')).toBe('43132824985')
    expect(stringFieldOf(ci, 'workflow')).toBe('Nightly quality')

    const gates = gatesOf(snapshot)
    const byId = new Map(gates.map((item) => [item.id, item]))
    // 静态门禁不在 artifact 里：标 skipped，不计入通过率，也不伪造为 pass。
    for (const id of [
      'typecheck',
      'lint',
      'format',
      'contracts',
      'token-budget',
      'assertion-budget',
    ]) {
      expect(byId.get(id)?.status).toBe('skipped')
    }
    // 没有 vitest.json 时，行为测试由 coverage 段推断（job 的 just coverage 包含全量测试）。
    expect(byId.get('tests')).toMatchObject({ status: 'pass', measured: 0 })
    expect(byId.get('coverage')).toMatchObject({ status: 'pass', measured: 100 })
    expect(byId.get('mutation')).toMatchObject({ status: 'pass', measured: 95.1 })

    const coverage = recordFieldOf(snapshot, 'coverage')
    expect(numberFieldOf(coverage, 'lines')).toBe(100)
    // CI 绝对路径归一成仓库相对路径，测试目录被排除。
    expect(arrayFieldOf(coverage, 'files').map((file) => stringFieldOf(file, 'path'))).toEqual([
      'packages/forgeloop/src/domain/work.ts',
    ])
    const mutation = recordFieldOf(snapshot, 'mutation')
    expect(numberFieldOf(mutation, 'killed')).toBe(790)
    expect(numberFieldOf(mutation, 'survived')).toBe(39)
    expect(built.warnings.join('；')).toContain('coverage 段推断')
  })

  it('uses vitest.json counts when the workflow uploads them', () => {
    const dir = seedNightly()
    writeArtifact('ci/43132824985/test-report/vitest.json', {
      numTotalTests: 100,
      numPassedTests: 98,
      numFailedTests: 2,
      numPendingTests: 0,
      durationMs: 120_000,
      testResults: [{}, {}],
    })
    const built = buildCiSnapshot({ dir })
    const gates = gatesOf(built.snapshot)
    expect(gates.find((item) => item.id === 'tests')).toMatchObject({
      status: 'fail',
      measured: 2,
    })
    expect(built.snapshot['tests']).toMatchObject({ files: 2, failed: 2, total: 100 })
  })

  it('marks missing reports as not_run and rejects an empty directory', () => {
    const dir = join(root, 'ci', '999')
    mkdirSync(dir, { recursive: true })
    expect(() => buildCiSnapshot({ dir })).toThrow(/没有可识别的报告/)
  })
})

describe('CI provenance and coverage inputs', () => {
  it('records run metadata and separates effective survivors from exemptions', () => {
    const dir = seedNightly()
    writeArtifact('ci/43132824985/nightly-mutation-controlled/mutation-incremental.json', {
      ...MUTATION,
      survivors: [],
      exemptedSurvivors: [{}, {}],
      criticalSurvivors: [],
      timeoutMinutes: 140,
    })
    const built = buildCiSnapshot({
      dir,
      runId: '43132824985',
      runAttempt: 2,
      workflow: 'Engineering quality',
      event: 'push',
      conclusion: 'success',
      runUrl: 'https://example.org/run/43132824985',
      branch: 'main',
    })
    expect(recordFieldOf(built.snapshot, 'ci')).toMatchObject({
      runId: '43132824985',
      runAttempt: 2,
      workflow: 'Engineering quality',
      event: 'push',
      conclusion: 'success',
      runUrl: 'https://example.org/run/43132824985',
      branch: 'main',
    })
    expect(recordFieldOf(built.snapshot, 'mutation')).toMatchObject({
      scope: 'controlled',
      status: 'PASS',
      denominator: 837,
      liveSurvivors: 0,
      exemptedSurvivors: 2,
      criticalSurvivors: 0,
      timeoutMinutes: 140,
    })
  })

  it('keeps an ERROR mutation report visible when it has no counts', () => {
    const dir = seedNightly()
    writeArtifact('ci/43132824985/nightly-mutation-controlled/mutation-incremental.json', {
      scope: 'controlled',
      status: 'ERROR',
      reason: 'Stryker 未生成变异报告；不能判定为通过。',
      score: null,
      break: 80,
    })
    const built = buildCiSnapshot({ dir })
    expect(recordFieldOf(built.snapshot, 'mutation')).toMatchObject({
      scope: 'controlled',
      status: 'ERROR',
      reason: 'Stryker 未生成变异报告；不能判定为通过。',
      score: null,
    })
    expect(gatesOf(built.snapshot).find((item) => item.id === 'mutation')?.status).toBe('fail')
  })

  it('fails the mutation gate when the controlled run did not pass', () => {
    const dir = seedNightly()
    writeArtifact('ci/43132824985/nightly-mutation-controlled/mutation-incremental.json', {
      ...MUTATION,
      status: 'ERROR',
      score: 0,
      reason: 'Stryker 未生成变异报告',
    })
    const built = buildCiSnapshot({ dir })
    const gates = gatesOf(built.snapshot)
    expect(gates.find((item) => item.id === 'mutation')?.status).toBe('fail')
    expect(recordFieldOf(built.snapshot, 'mutation')).toMatchObject({
      status: 'ERROR',
      reason: 'Stryker 未生成变异报告',
    })
  })

  it('writes the snapshot and its history through the CLI', () => {
    const dir = seedNightly()
    const out = join(root, 'project', 'reports', 'reliability', 'latest.json')
    const script = resolve(import.meta.dirname, '../../../scripts/ts/reliability-report.ts')
    execFileSync(
      process.execPath,
      [
        script,
        '--from-ci',
        dir,
        '--out',
        out,
        '--run-id',
        '43132824985',
        '--run-attempt',
        '2',
        '--workflow',
        'Engineering quality',
        '--event',
        'push',
        '--conclusion',
        'success',
        '--run-url',
        'https://example.org/run/43132824985',
        '--branch',
        'main',
      ],
      {
        cwd: resolve(import.meta.dirname, '../../..'),
        encoding: 'utf8',
      },
    )
    const snapshot = recordOf(JSON.parse(readFileSync(out, 'utf8')))
    expect(snapshot['source']).toBe('ci')
    expect(recordFieldOf(snapshot, 'ci')).toMatchObject({
      runId: '43132824985',
      runAttempt: 2,
      event: 'push',
      conclusion: 'success',
      runUrl: 'https://example.org/run/43132824985',
      branch: 'main',
    })
    const gates = arrayFieldOf(snapshot, 'gates')
    const mutationGate = requireValue(gates.find((item) => fieldOf(item, 'id') === 'mutation'))
    expect(fieldOf(mutationGate, 'status')).toBe('pass')
    expect(readdirSync(join(root, 'project', 'reports', 'reliability', 'history'))).toHaveLength(1)
  })

  it('finds nested artifact files and normalizes coverage paths', () => {
    const dir = seedNightly()
    expect(findArtifactFile(dir, 'coverage-summary.json')).toContain('nightly-coverage')
    const summary = coverageSummaryOf(COVERAGE)
    expect(summary).not.toBeNull()
    expect(arrayFieldOf(summary, 'files')).toHaveLength(1)
  })

  it('fails the coverage gate on a per-file threshold gap and shows actual/target', () => {
    const dir = seedNightly()
    writeArtifact('ci/43132824985/nightly-coverage/coverage-summary.json', {
      ...COVERAGE,
      '/home/runner/work/ForgeLoop/ForgeLoop/packages/forgeloop/src/domain/work.ts': {
        ...COVERAGE['/home/runner/work/ForgeLoop/ForgeLoop/packages/forgeloop/src/domain/work.ts'],
        branches: { total: 4, covered: 3, skipped: 0, pct: 75 },
      },
    })
    const built = buildCiSnapshot({ dir })
    expect(gatesOf(built.snapshot).find((item) => item.id === 'coverage')?.status).toBe('fail')
    const coverage = recordFieldOf(built.snapshot, 'coverage')
    expect(recordFieldOf(coverage, 'perFile')).toMatchObject({ total: 1, passed: 0 })
    expect(arrayFieldOf(recordFieldOf(coverage, 'perFile'), 'failures')).toMatchObject([
      {
        path: 'packages/forgeloop/src/domain/work.ts',
        gaps: [{ metric: 'branches', actual: 75, target: 100 }],
      },
    ])
  })

  it('checks every file before capping the display list at 200', () => {
    const files: Record<string, unknown> = {}
    for (let index = 0; index < 200; index += 1) {
      files[`/home/runner/work/ForgeLoop/ForgeLoop/packages/forgeloop/src/domain/f${index}.ts`] = {
        lines: { total: 10, covered: 10, skipped: 0, pct: 100 },
        statements: { total: 10, covered: 10, skipped: 0, pct: 100 },
        functions: { total: 2, covered: 2, skipped: 0, pct: 100 },
        branches: { total: 4, covered: 4, skipped: 0, pct: 100 },
      }
    }
    const failing = '/home/runner/work/ForgeLoop/ForgeLoop/packages/forgeloop/src/domain/z-late.ts'
    files[failing] = {
      lines: { total: 10, covered: 10, skipped: 0, pct: 100 },
      statements: { total: 10, covered: 10, skipped: 0, pct: 100 },
      functions: { total: 2, covered: 2, skipped: 0, pct: 100 },
      branches: { total: 4, covered: 3, skipped: 0, pct: 75 },
    }
    const summary = coverageSummaryOf({ total: COVERAGE.total, ...files })
    expect(summary).not.toBeNull()
    if (summary === null) return
    expect(summary.scopeSha256).toMatch(/^[a-f0-9]{64}$/)
    const extra = coverageSummaryOf({
      total: COVERAGE.total,
      ...files,
      'src/z-extra.ts': files[failing],
    })
    expect(extra?.scopeSha256).not.toBe(summary.scopeSha256)
    expect(summary.files).toHaveLength(200)
    expect(summary.files.some((file) => file.path.endsWith('z-late.ts'))).toBe(false)
    expect(summary.perFile).toMatchObject({
      total: 201,
      passed: 200,
      omittedFailures: 0,
    })
    expect(summary.perFile?.failures.map((failure) => failure.path)).toEqual([
      'packages/forgeloop/src/domain/z-late.ts',
    ])
    const dir = seedNightly()
    writeArtifact('ci/43132824985/nightly-coverage/coverage-summary.json', {
      total: COVERAGE.total,
      ...files,
    })
    const built = buildCiSnapshot({ dir })
    expect(gatesOf(built.snapshot).find((item) => item.id === 'coverage')?.status).toBe('fail')
  })

  it('rejects duplicate normalized coverage paths instead of keeping both', () => {
    const raw = {
      total: COVERAGE.total,
      '/home/runner/work/ForgeLoop/ForgeLoop/packages/forgeloop/src/domain/work.ts':
        COVERAGE['/home/runner/work/ForgeLoop/ForgeLoop/packages/forgeloop/src/domain/work.ts'],
      'packages/forgeloop/src/domain/work.ts':
        COVERAGE['/home/runner/work/ForgeLoop/ForgeLoop/packages/forgeloop/src/domain/work.ts'],
    }
    expect(coverageSummaryOf(raw)).toBeNull()
  })

  it('uses junit.xml counts when vitest.json is absent', () => {
    const dir = seedNightly()
    const path = join(root, 'ci', '43132824985', 'test-report', 'junit.xml')
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(
      path,
      [
        '<?xml version="1.0" encoding="UTF-8" ?>',
        '<testsuites name="vitest tests" tests="5" failures="1" errors="0" time="2.5">',
        '  <testsuite name="a.test.ts" tests="3" failures="1" errors="0" skipped="1" time="1.0">',
        '    <testcase name="a" time="0.1"></testcase>',
        '  </testsuite>',
        '  <testsuite name="b.test.ts" tests="2" failures="0" errors="0" skipped="0" time="1.5" />',
        '</testsuites>',
      ].join('\n'),
      'utf8',
    )
    const built = buildCiSnapshot({ dir })
    expect(gatesOf(built.snapshot).find((item) => item.id === 'tests')).toMatchObject({
      status: 'fail',
      measured: 1,
    })
    expect(built.snapshot['tests']).toEqual({
      files: 2,
      total: 5,
      passed: 3,
      failed: 1,
      skipped: 1,
      durationMs: 2500,
    })
    expect(built.warnings.join('；')).not.toContain('coverage 段推断')
  })

  it('rejects a junit.xml whose suite counts disagree with the root', () => {
    const dir = seedNightly()
    const path = join(root, 'ci', '43132824985', 'test-report', 'junit.xml')
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(
      path,
      '<testsuites tests="5" failures="0" errors="0" time="1.0"><testsuite tests="1" failures="0" errors="0" skipped="0" time="1" /></testsuites>',
      'utf8',
    )
    const built = buildCiSnapshot({ dir })
    expect(built.warnings.join('；')).toContain('junit.xml 无法解析用例计数')
  })

  it('stores a summarized stability report and keeps error attempts separate', () => {
    const dir = seedNightly()
    writeArtifact('ci/43132824985/reliability-stability/stability.json', {
      generatedAt: '2026-11-12T01:20:00.000Z',
      rounds: 3,
      seed: '20261103',
      status: 'FAIL',
      tests: [
        { file: 'a.test.ts', attempts: [{ status: 'pass' }, { status: 'pass' }] },
        { file: 'b.test.ts', attempts: [{ status: 'pass' }, { status: 'fail' }] },
        { file: 'c.test.ts', attempts: [{ status: 'pass' }, { status: 'error' }] },
      ],
    })
    const built = buildCiSnapshot({ dir })
    expect(built.snapshot['stability']).toMatchObject({
      files: 3,
      attempts: 6,
      passed: 4,
      failed: 1,
      errors: 1,
      flakyFiles: 1,
      consistentFiles: 1,
      flakyRate: 33.3,
      repeatConsistency: 33.3,
    })
  })
})

describe('advanced report coverage gate', () => {
  const good = {
    lines: { total: 100, covered: 100, skipped: 0, pct: 100 },
    statements: { total: 100, covered: 100, skipped: 0, pct: 100 },
    functions: { total: 100, covered: 100, skipped: 0, pct: 100 },
    branches: { total: 100, covered: 100, skipped: 0, pct: 100 },
  }
  const source = 'packages/forgeloop/src/domain/work.ts'
  it('accepts full coverage and excludes files outside the workspace', () => {
    const gate = localCoverageGate(
      {
        total: good,
        [join(root, source)]: good,
        [join(root, '..', 'other', source)]: {},
        [join(root, 'packages/forgeloop/tests/example.ts')]: {},
      },
      root,
    )
    expect(gate).toMatchObject({ status: 'PASS', numerator: 1, denominator: 1 })
    expect(gate.scope).toContain('statements>=100')
  })

  it('fails on statements below 100 even if all other metrics pass', () => {
    const gate = localCoverageGate(
      {
        total: good,
        [source]: {
          ...good,
          statements: { total: 100, covered: 99, skipped: 0, pct: 99 },
        },
      },
      root,
    )
    expect(gate).toMatchObject({ status: 'FAIL', numerator: 0, denominator: 1 })
    expect(gate.detail).toContain(source)
    expect(gate.detail).toContain('statements')
    const missing = localCoverageGate(
      { total: good, [source]: { ...good, statements: undefined } },
      root,
    )
    expect(missing.status).toBe('ERROR')
  })

  it('reports global gaps even when every file passes', () => {
    const gate = localCoverageGate(
      {
        total: {
          ...good,
          statements: { total: 100, covered: 99, skipped: 0, pct: 99 },
        },
        [source]: good,
      },
      root,
    )
    expect(gate).toMatchObject({ status: 'FAIL', numerator: 1, denominator: 1 })
    expect(gate.detail).toContain('statements')
  })

  it('uses raw counts for every file and fails on missing or ambiguous evidence', () => {
    const raw = localCoverageGate(
      {
        total: good,
        'packages/forgeloop/src/domain/admission.ts': {
          ...good,
          lines: { total: 100, covered: 99, skipped: 0, pct: 99 },
        },
      },
      root,
    )
    expect(raw.status).toBe('FAIL')
    expect(raw.detail).toContain('lines')
    expect(localCoverageGate({ total: good }, root).status).toBe('ERROR')
    expect(localCoverageGate({ [source]: good }, root).status).toBe('ERROR')
    expect(
      localCoverageGate({ total: good, [source]: good, [join(root, source)]: good }, root).status,
    ).toBe('ERROR')
  })

  it('rejects a file whose raw counts round up to 100 percent', () => {
    const roundedSource = 'packages/forgeloop/src/domain/almost.ts'
    const rounded = {
      ...good,
      lines: { total: 100_000, covered: 99_999, skipped: 0, pct: 100 },
    }
    const summary = coverageSummaryOf({ total: good, [join(root, roundedSource)]: rounded }, root)
    expect(summary?.perFile?.passed).toBe(0)
    expect(summary?.perFile?.failures).toMatchObject([
      {
        path: roundedSource,
        gaps: [{ metric: 'lines', target: 100 }],
      },
    ])
    expect(summary?.perFile?.failures[0]?.gaps[0]?.actual).toBeCloseTo(99.999, 6)
    const gate = localCoverageGate({ total: good, [join(root, roundedSource)]: rounded }, root)
    expect(gate.status).toBe('FAIL')
    expect(gate.detail).toContain('lines')
  })
})
