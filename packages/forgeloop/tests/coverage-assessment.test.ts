import { describe, expect, it } from 'vitest'
import {
  assessCoverage,
  coverageGatePasses,
  coverageGaps,
  coveragePolicyFrom,
  coverageTargets,
  type CoverageFile,
  type CoverageThresholds,
} from '../src/domain/coverage.js'
import { parseReliabilitySnapshot } from '../src/domain/reliability.js'

const THRESHOLDS: CoverageThresholds = {
  lines: 90,
  statements: 90,
  functions: 95,
  branches: 85,
}

const TOTALS = { lines: 95, statements: 95, functions: 96, branches: 90 }

function file(path: string, value = 100): CoverageFile {
  return { path, lines: value, statements: value, functions: value, branches: value }
}

describe('coverage policy', () => {
  it('reads the four global thresholds and exact-path overrides', () => {
    const policy = coveragePolicyFrom({
      ...THRESHOLDS,
      perFile: true,
      'src/runtime/service.ts': { lines: 97, branches: 99 },
    })
    expect(policy.thresholds).toEqual(THRESHOLDS)
    expect(coverageTargets('packages/forgeloop/src/runtime/service.ts', policy)).toEqual({
      lines: 97,
      statements: 90,
      functions: 95,
      branches: 99,
    })
  })

  it('keeps a higher global threshold when an override is lower', () => {
    const policy = coveragePolicyFrom({
      ...THRESHOLDS,
      'src/a.ts': { lines: 50 },
    })
    expect(coverageTargets('packages/forgeloop/src/a.ts', policy).lines).toBe(90)
  })

  it('fails closed on glob thresholds it cannot evaluate', () => {
    expect(() => coveragePolicyFrom({ ...THRESHOLDS, 'src/**/*.ts': { lines: 95 } })).toThrow(
      /通配符/,
    )
  })
})

describe('per-file coverage assessment', () => {
  it('reports every gap with actual and target, including null actuals', () => {
    expect(
      coverageGaps(
        { ...file('packages/forgeloop/src/a.ts'), lines: 80, branches: null },
        THRESHOLDS,
      ),
    ).toEqual([
      { metric: 'lines', actual: 80, target: 90 },
      { metric: 'branches', actual: null, target: 85 },
    ])
  })

  it('assesses all files before truncating the failure list', () => {
    const files = Array.from({ length: 201 }, (_, index) =>
      file(`packages/forgeloop/src/f${index}.ts`, index === 200 ? 80 : 100),
    )
    const assessment = assessCoverage(files, coveragePolicyFrom({ ...THRESHOLDS }), 1)
    expect(assessment.total).toBe(201)
    expect(assessment.passed).toBe(200)
    expect(assessment.failures).toHaveLength(1)
    expect(assessment.failures[0]?.path).toBe('packages/forgeloop/src/f200.ts')
    expect(assessment.omittedFailures).toBe(0)
  })

  it('counts omitted failures separately from the displayed ones', () => {
    const files = [file('a.ts', 80), file('b.ts', 70), file('c.ts', 100)]
    const assessment = assessCoverage(files, coveragePolicyFrom({ ...THRESHOLDS }), 1)
    expect(assessment).toMatchObject({ total: 3, passed: 1, omittedFailures: 1 })
    expect(assessment.failures.map((failure) => failure.path)).toEqual(['a.ts'])
  })

  it('applies the configured higher threshold per file', () => {
    const policy = coveragePolicyFrom({ ...THRESHOLDS, 'src/a.ts': { functions: 100 } })
    const assessment = assessCoverage(
      [{ ...file('packages/forgeloop/src/a.ts'), functions: 99 }],
      policy,
    )
    expect(assessment.failures).toEqual([
      {
        path: 'packages/forgeloop/src/a.ts',
        gaps: [{ metric: 'functions', actual: 99, target: 100 }],
      },
    ])
  })
})

describe('coverage gate', () => {
  const passed = assessCoverage([file('a.ts')], coveragePolicyFrom({ ...THRESHOLDS }))

  it('requires both global totals and every per-file threshold', () => {
    expect(coverageGatePasses({ totals: TOTALS, thresholds: THRESHOLDS, perFile: passed })).toBe(
      true,
    )
    expect(
      coverageGatePasses({
        totals: { ...TOTALS, statements: 89 },
        thresholds: THRESHOLDS,
        perFile: passed,
      }),
    ).toBe(false)
    expect(
      coverageGatePasses({
        totals: TOTALS,
        thresholds: THRESHOLDS,
        perFile: assessCoverage([file('a.ts', 89)], coveragePolicyFrom({ ...THRESHOLDS })),
      }),
    ).toBe(false)
  })

  it('fails closed when per-file data or files are missing', () => {
    expect(coverageGatePasses({ totals: TOTALS, thresholds: THRESHOLDS, perFile: undefined })).toBe(
      false,
    )
    expect(
      coverageGatePasses({
        totals: TOTALS,
        thresholds: THRESHOLDS,
        perFile: { total: 0, passed: 0, failures: [], omittedFailures: 0 },
      }),
    ).toBe(false)
  })
})

describe('snapshot per-file parsing', () => {
  function snapshot(coverage: Record<string, unknown>) {
    return {
      schemaVersion: 1,
      project: 'forgeloop',
      generatedAt: '2026-12-22T00:00:00.000Z',
      git: { head: 'abc123', branch: 'main', dirty: false },
      package: { name: 'forgeloop-dsh', version: '0.0.2' },
      gates: [
        {
          id: 'coverage',
          label: '覆盖率',
          status: 'pass',
          command: 'just coverage',
          measured: null,
          unit: '%',
          threshold: null,
          durationMs: null,
          at: '2026-12-22T00:00:00.000Z',
        },
      ],
      tests: null,
      coverage,
      mutation: null,
      budgets: null,
      suppressions: 0,
      artifacts: {},
    }
  }

  it('parses the detailed failure list', () => {
    const parsed = parseReliabilitySnapshot(
      snapshot({
        ...TOTALS,
        thresholds: THRESHOLDS,
        files: [{ ...file('packages/forgeloop/src/a.ts'), lines: 80 }],
        perFile: {
          total: 1,
          passed: 0,
          failures: [
            {
              path: 'packages/forgeloop/src/a.ts',
              gaps: [{ metric: 'lines', actual: 80, target: 90 }],
            },
          ],
          omittedFailures: 0,
        },
      }),
    )
    expect(parsed.coverage?.perFile).toEqual({
      total: 1,
      passed: 0,
      failures: [
        {
          path: 'packages/forgeloop/src/a.ts',
          gaps: [{ metric: 'lines', actual: 80, target: 90 }],
        },
      ],
      omittedFailures: 0,
    })
  })

  it('keeps legacy snapshots with failedFiles readable', () => {
    const parsed = parseReliabilitySnapshot(
      snapshot({
        ...TOTALS,
        thresholds: THRESHOLDS,
        files: [file('packages/forgeloop/src/a.ts', 80)],
        perFile: {
          total: 2,
          passed: 1,
          failedFiles: ['packages/forgeloop/src/a.ts'],
        },
      }),
    )
    expect(parsed.coverage?.perFile).toMatchObject({
      total: 2,
      passed: 1,
      omittedFailures: 0,
    })
    expect(parsed.coverage?.perFile?.failures[0]?.gaps).toEqual([])
  })

  it('rejects inconsistent per-file counts', () => {
    expect(() =>
      parseReliabilitySnapshot(
        snapshot({
          ...TOTALS,
          thresholds: THRESHOLDS,
          files: [],
          perFile: { total: 2, passed: 2, failures: [], omittedFailures: 1 },
        }),
      ),
    ).toThrow(/不一致/)
  })
})
