import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  coverageViolations,
  derivedReliability,
  localReport,
  localSummary,
  parseJunit,
  renderBrief,
  type CiFeedbackReport,
  type CoverageViolation,
  type JunitFailure,
  type MutationFinding,
  type StabilityFinding,
} from '../../../scripts/ts/ci-feedback.ts'
import { commitShaOf, evaluateChecks, type CheckRun } from '../../../scripts/ts/ci-gate.ts'

function makeReport(): CiFeedbackReport {
  return {
    schemaVersion: 1,
    run: {
      id: '1234567890',
      attempt: 1,
      sha: 'abc1234def',
      branch: 'feat/ci-light',
      workflow: 'Engineering quality',
      url: 'https://github.com/example/ForgeLoop/actions/runs/1234567890',
      conclusion: 'failure',
    },
    generatedAt: '2026-12-10T00:00:00.000Z',
    pass: false,
    jobs: [],
    tests: [],
    coverage: [],
    stability: { status: 'PASS', failing: [], regression: null },
    reliability: { overall: 'PASS', failing: [] },
    mutation: null,
    logs: [],
    infrastructure: false,
  }
}

function coverageMetrics(pct: {
  readonly lines: number
  readonly functions: number
  readonly branches: number
  readonly statements: number
}): Record<string, unknown> {
  const covered = (
    value: number,
  ): { total: number; covered: number; skipped: number; pct: number } => ({
    total: 1000,
    covered: Math.round(value * 10),
    skipped: 0,
    pct: value,
  })
  return {
    lines: covered(pct.lines),
    functions: covered(pct.functions),
    branches: covered(pct.branches),
    statements: covered(pct.statements),
  }
}

const WORK = '/home/runner/work/ForgeLoop/ForgeLoop/packages/forgeloop/src'

describe('JUnit 解析', () => {
  it('同时收集 failure 与 error，message 只保留首行', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8" ?>
<testsuites>
  <testsuite name="tests/admission.test.ts">
    <testcase classname="packages/forgeloop/tests/admission.test.ts" name="rejects empty id" time="0.01">
      <failure message="expected 1 to be 2&#10;at src/domain/admission.ts:42">stack</failure>
    </testcase>
    <testcase classname="packages/forgeloop/tests/admission.test.ts" name="reports boom" time="0.01">
      <error message="Cannot read properties of undefined">stack</error>
    </testcase>
    <testcase classname="packages/forgeloop/tests/admission.test.ts" name="passes" time="0.01"/>
  </testsuite>
</testsuites>`
    expect(parseJunit(xml)).toEqual([
      {
        file: 'packages/forgeloop/tests/admission.test.ts',
        name: 'rejects empty id',
        message: 'expected 1 to be 2',
      },
      {
        file: 'packages/forgeloop/tests/admission.test.ts',
        name: 'reports boom',
        message: 'Cannot read properties of undefined',
      },
    ])
  })

  it('classname 里的仓库绝对路径归一成仓库相对路径，并去掉 ANSI', () => {
    const xml = `<testsuite>
  <testcase classname="/home/runner/work/ForgeLoop/ForgeLoop/packages/forgeloop/tests/domain/work.test.ts" name="fails">
    <failure message="\u001b[31mexpected 2 to be 1\u001b[0m"/>
  </testcase>
  <testcase classname="tests/relative.test.ts" name="kept">
    <failure message="boom"/>
  </testcase>
</testsuite>`
    const failures = parseJunit(xml)
    expect(failures).toEqual([
      {
        file: 'packages/forgeloop/tests/domain/work.test.ts',
        name: 'fails',
        message: 'expected 2 to be 1',
      },
      { file: 'tests/relative.test.ts', name: 'kept', message: 'boom' },
    ])
  })

  it('没有失败用例时返回空列表', () => {
    expect(
      parseJunit('<testsuite><testcase classname="tests/a.test.ts" name="ok"/></testsuite>'),
    ).toEqual([])
  })
})

describe('逐文件覆盖率越界', () => {
  it('按原始计数与四项 100% 门槛报告越界，忽略 total 与排除路径', () => {
    const summary: Record<string, unknown> = {
      total: {
        lines: { total: 1000, covered: 1000, skipped: 0, pct: 100 },
        functions: { total: 1000, covered: 1000, skipped: 0, pct: 100 },
        branches: { total: 1000, covered: 1000, skipped: 0, pct: 100 },
        statements: { total: 1000, covered: 1000, skipped: 0, pct: 100 },
      },
      [`${WORK}/domain/at-threshold.ts`]: coverageMetrics({
        lines: 100,
        functions: 100,
        branches: 100,
        statements: 100,
      }),
      [`${WORK}/domain/short.ts`]: coverageMetrics({
        lines: 99.5,
        functions: 100,
        branches: 100,
        statements: 100,
      }),
      [`${WORK}/records/repository.ts`]: coverageMetrics({
        lines: 100,
        functions: 100,
        branches: 100,
        statements: 100,
      }),
      [`${WORK}/domain/verification.ts`]: coverageMetrics({
        lines: 100,
        functions: 100,
        branches: 100,
        statements: 100,
      }),
      [`${WORK}/domain/partial.ts`]: { lines: { total: 4, covered: 2, skipped: 0, pct: 50 } },
      [`${WORK}/node_modules/dep/index.ts`]: coverageMetrics({
        lines: 0,
        functions: 0,
        branches: 0,
        statements: 0,
      }),
      [`${WORK}/dist/bundle.ts`]: coverageMetrics({
        lines: 0,
        functions: 0,
        branches: 0,
        statements: 0,
      }),
      [`${WORK}/coverage/tmp.ts`]: coverageMetrics({
        lines: 0,
        functions: 0,
        branches: 0,
        statements: 0,
      }),
      [`${WORK}/types.d.ts`]: coverageMetrics({
        lines: 0,
        functions: 0,
        branches: 0,
        statements: 0,
      }),
      [`${WORK}/__assertion_probe_1.ts`]: coverageMetrics({
        lines: 0,
        functions: 0,
        branches: 0,
        statements: 0,
      }),
    }
    expect(coverageViolations(summary)).toEqual([
      {
        file: 'packages/forgeloop/src/domain/partial.ts',
        metric: 'lines',
        actual: 50,
        threshold: 100,
        deficit: 50,
      },
      {
        file: 'packages/forgeloop/src/domain/short.ts',
        metric: 'lines',
        actual: 99.5,
        threshold: 100,
        deficit: 0.5,
      },
    ])
  })

  it('报告 pct 被四舍五入成 100 但原始计数未满的文件', () => {
    const summary: Record<string, unknown> = {
      total: { lines: { total: 1000, covered: 1000, skipped: 0, pct: 100 } },
      [`${WORK}/domain/almost.ts`]: {
        ...coverageMetrics({ lines: 100, functions: 100, branches: 100, statements: 100 }),
        lines: { total: 100_000, covered: 99_999, skipped: 0, pct: 100 },
      },
    }
    expect(coverageViolations(summary)).toEqual([
      {
        file: 'packages/forgeloop/src/domain/almost.ts',
        metric: 'lines',
        actual: 99.999,
        threshold: 100,
        deficit: 0.001,
      },
    ])
  })

  it('四项原始计数全满时不报告', () => {
    const summary: Record<string, unknown> = {
      total: { lines: { total: 1000, covered: 1000, skipped: 0, pct: 100 } },
      [`${WORK}/records/repository.ts`]: coverageMetrics({
        lines: 100,
        functions: 100,
        branches: 100,
        statements: 100,
      }),
    }
    expect(coverageViolations(summary)).toEqual([])
  })

  it('拒绝不是对象的覆盖率报告', () => {
    expect(() => coverageViolations([1, 2, 3])).toThrow('覆盖率报告不是对象')
  })
})

describe('修复简报渲染', () => {
  const tests: readonly JunitFailure[] = [
    {
      file: 'packages/forgeloop/tests/admission.test.ts',
      name: 'rejects empty id',
      message: 'expected 1 to be 2',
    },
  ]
  const coverage: readonly CoverageViolation[] = [
    {
      file: 'packages/forgeloop/src/domain/admission.ts',
      metric: 'branches',
      actual: 70,
      threshold: 100,
      deficit: 30,
    },
  ]

  it('给出复现命令、目标文件与 P0/P1 优先级', () => {
    const mutation: MutationFinding = {
      status: 'FAIL',
      score: 72.5,
      killed: 29,
      survived: 11,
      threshold: 80,
      passes: false,
    }
    const brief = renderBrief({
      ...makeReport(),
      tests,
      coverage,
      mutation,
      logs: [
        {
          file: 'docker-e2e-evidence-attempt-1/e2e.log',
          scenario: 'e2e',
          lines: ['[e2e] failed'],
        },
      ],
    })
    expect(brief).toContain('P0')
    expect(brief).toContain('P1')
    expect(brief).toContain('packages/forgeloop/tests/admission.test.ts')
    expect(brief).toContain(
      'pnpm --filter forgeloop-dsh exec vitest run tests/admission.test.ts -t "rejects empty id"',
    )
    expect(brief).toContain('just coverage')
    expect(brief).toContain('just mutation-incremental')
    expect(brief).toContain('just e2e')
    expect(brief).toContain('72.5')
  })

  it('全部通过时返回带“全绿”的简报', () => {
    const brief = renderBrief({
      ...makeReport(),
      run: { ...makeReport().run, conclusion: 'success' },
      pass: true,
    })
    expect(brief).toContain('全绿')
    expect(brief).not.toContain('P0')
    expect(brief).not.toContain('复现命令')
  })
})

describe('CI 门禁判定', () => {
  const required = ['quality', 'security'] as const
  const success: readonly CheckRun[] = [
    { name: 'quality', status: 'completed', conclusion: 'success' },
    { name: 'security', status: 'completed', conclusion: 'success' },
  ]

  it('必需 check 全部 success 时通过', () => {
    expect(evaluateChecks({ required, checks: success }).state).toBe('pass')
  })

  it('含 failure 时失败，且不受非必需 check 影响', () => {
    const verdict = evaluateChecks({
      required,
      checks: [
        { name: 'quality', status: 'completed', conclusion: 'failure' },
        { name: 'security', status: 'completed', conclusion: 'success' },
        { name: 'unlisted', status: 'completed', conclusion: 'failure' },
      ],
    })
    expect(verdict.state).toBe('fail')
    expect(verdict.failed).toEqual(['quality'])
  })

  it('含 in_progress 时待定', () => {
    expect(
      evaluateChecks({
        required,
        checks: [
          { name: 'quality', status: 'in_progress', conclusion: null },
          { name: 'security', status: 'completed', conclusion: 'success' },
        ],
      }).state,
    ).toBe('pending')
  })

  it('必需 check 缺失时待定，不会当作通过', () => {
    const verdict = evaluateChecks({
      required,
      checks: [{ name: 'quality', status: 'completed', conclusion: 'success' }],
    })
    expect(verdict.state).toBe('pending')
    expect(verdict.pending).toEqual(['security'])
  })

  it('读不到 check 时标记 unavailable', () => {
    const verdict = evaluateChecks({ required, checks: null })
    expect(verdict.state).toBe('unavailable')
    expect(verdict.state).not.toBe('pass')
  })
})

describe('未上传 reliability-advanced.json 时的可靠性推断', () => {
  const passingStability: StabilityFinding = { status: 'PASS', failing: [], regression: null }

  it('稳定性报告失败时还原为稳定性门禁失败', () => {
    const finding = derivedReliability({
      stability: {
        status: 'FAIL',
        failing: [{ file: 'tests/property-invariants.test.ts', status: 'FAIL', reason: 'flaky' }],
        regression: null,
      },
      mutation: null,
    })
    expect(finding.overall).toBe('FAIL')
    expect(finding.failing).toEqual([
      expect.objectContaining({ id: 'stability', command: 'just stability' }),
    ])
  })

  it('只有回归证据失败时指向回归门禁', () => {
    const finding = derivedReliability({
      stability: {
        ...passingStability,
        regression: { status: 'FAIL', detail: 'seed 61697261 失败' },
      },
      mutation: null,
    })
    expect(finding.overall).toBe('FAIL')
    expect(finding.failing[0]?.id).toBe('regression')
    expect(finding.failing[0]?.detail).toContain('61697261')
  })

  it('变异低于门槛时给出分数与复现命令', () => {
    const finding = derivedReliability({
      stability: passingStability,
      mutation: {
        status: 'FAIL',
        score: 75,
        killed: 30,
        survived: 10,
        threshold: 80,
        passes: false,
      },
    })
    expect(finding.overall).toBe('FAIL')
    expect(finding.failing[0]).toMatchObject({
      id: 'mutation',
      command: 'just mutation-incremental controlled',
    })
    expect(finding.failing[0]?.detail).toContain('score=75')
  })

  it('稳定性与变异都通过时不产生失败项', () => {
    const finding = derivedReliability({
      stability: passingStability,
      mutation: { status: 'PASS', score: 92, killed: 40, survived: 2, threshold: 80, passes: true },
    })
    expect(finding).toEqual({ overall: null, failing: [] })
  })
})

describe('云端门禁的提交解析', () => {
  it('把本地引用解析成完整 SHA，而不是交给远端解释', () => {
    expect(commitShaOf('HEAD')).toMatch(/^[0-9a-f]{40}$/)
    expect(commitShaOf('HEAD~0')).toBe(commitShaOf('HEAD'))
  })

  it('无法解析的引用返回 null，不冒充某个提交', () => {
    expect(commitShaOf('no-such-ref-4c1d2e')).toBeNull()
  })
})

describe('--from-dir：同一次运行内直接解析工件', () => {
  function artifactDir(): string {
    return mkdtempSync(join(tmpdir(), 'forgeloop-ci-feedback-'))
  }

  function stableSummary(conclusion: string) {
    return localSummary({
      runId: '9001',
      attempt: 2,
      sha: 'abc1234def',
      branch: 'main',
      workflow: 'heavy-daily.yml',
      conclusion,
    })
  }

  it('把失败工件解析成与 gh 路径一致的报告', () => {
    const dir = artifactDir()
    try {
      writeFileSync(
        join(dir, 'junit.xml'),
        `<?xml version="1.0"?><testsuites><testsuite name="suite">
          <testcase classname="packages/forgeloop/tests/property-invariants.test.ts" name="only allows retry">
            <failure message="expected false to be true">stack</failure>
          </testcase>
        </testsuite></testsuites>`,
      )
      writeFileSync(
        join(dir, 'stability.json'),
        JSON.stringify({ status: 'FAIL', tests: [{ file: 'tests/a.test.ts', status: 'FAIL' }] }),
      )
      const report = localReport({ dir, summary: stableSummary('failure') })
      expect(report.pass).toBe(false)
      expect(report.tests).toHaveLength(1)
      expect(report.stability.status).toBe('FAIL')
      expect(report.reliability.overall).toBe('FAIL')
      expect(renderBrief(report)).toContain('just stability')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('结论为 success 时报告全绿，不制造失败项', () => {
    const dir = artifactDir()
    try {
      writeFileSync(join(dir, 'coverage-summary.json'), JSON.stringify({ total: {} }))
      const report = localReport({ dir, summary: stableSummary('success') })
      expect(report.pass).toBe(true)
      expect(report.tests).toEqual([])
      expect(renderBrief(report)).toContain('全部通过')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('工件目录为空时失败，不当成通过', () => {
    const dir = artifactDir()
    try {
      expect(() => localReport({ dir, summary: stableSummary('failure') })).toThrow('工件目录')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('拒绝无法识别的运行结论', () => {
    expect(() => stableSummary('weird')).toThrow('无法识别的运行结论')
  })
})
