import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { metricsEvidenceEn, metricsEvidenceZh } from '../src/client/parts/metrics-evidence-locale'
import { workbenchZh } from '../src/client/parts/part-02'
import { workbenchEn } from '../src/client/parts/part-03'
import { initReactRuntime } from '../src/client/parts/runtime'
import { TestMetricsPanel } from '../src/client/parts/test-metrics-panel'
import {
  computeVerificationEvidence,
  type VerificationReportFact,
} from '../src/domain/test-metrics.js'
import { makeTestMetrics } from './support/test-metrics-fixture.js'

type Snapshot = ReliabilityContract.ReliabilitySnapshotView
type Metrics = ReliabilityContract.TestMetricsView
type Gate = ReliabilityContract.ReliabilityGate
type Props = Record<string, unknown>

const at = '2026-12-01T08:00:00Z'
const commit = 'a'.repeat(40)
function translator(messages: Record<string, string>): Translator {
  return (key, params) => {
    let value = messages[key] ?? key
    for (const [name, replacement] of Object.entries(params ?? {}))
      value = value.replaceAll('{' + name + '}', String(replacement))
    return value
  }
}

const t = translator({ ...workbenchZh, ...metricsEvidenceZh })

function gate(id: string, status: Gate['status'], label = ''): Gate {
  return {
    id,
    status,
    label,
    command: id,
    measured: null,
    threshold: null,
    unit: '',
    durationMs: null,
    at,
  }
}

const coverage: ReliabilityContract.ReliabilityCoverage = {
  statements: 98,
  lines: 99,
  branches: 89,
  functions: 96,
  thresholds: { statements: 90, lines: 90, branches: 85, functions: 95 },
  files: [],
}
const mutation: ReliabilityContract.ReliabilityMutation = {
  score: 80,
  killed: 8,
  survived: 2,
  noCoverage: 0,
  timeout: 0,
  thresholds: { break: 80, low: 85, high: 95 },
}
const stability: ReliabilityContract.ReliabilityStability = {
  generatedAt: at,
  rounds: 2,
  seed: 'retry-42',
  status: 'failed',
  files: 4,
  attempts: 8,
  passed: 7,
  failed: 1,
  errors: 0,
  flakyFiles: 1,
  consistentFiles: 3,
  flakyRate: 25,
  repeatConsistency: 75,
}

function textOf(value: unknown): string {
  if (Array.isArray(value)) return value.map(textOf).join(' ')
  return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
}

function panel(
  snapshot: Partial<Snapshot>,
  metrics: Partial<Metrics> = {},
  project = 'ForgeLoop',
  translate = t,
) {
  const nodes: { tag: string; props: Props; text: string }[] = []
  initReactRuntime(() => ({
    createElement(
      tag: string | ((props: Props) => unknown),
      props: Props | null,
      ...children: unknown[]
    ) {
      if (typeof tag === 'function') return tag({ ...props, children })
      const text = textOf(children).replace(/\s+/g, ' ').trim()
      nodes.push({ tag, props: props ?? {}, text })
      return text
    },
  }))
  const result = TestMetricsPanel({
    t: translate,
    project,
    metrics: { ...makeTestMetrics(), ...metrics },
    measurement: { source: 'snapshot', asOf: at, commit, branch: 'main' },
    snapshot: {
      availability: 'fresh',
      path: 'quality.json',
      generatedAt: at,
      commit,
      branch: 'main',
      dirty: false,
      behindCommits: 0,
      ageSeconds: 15,
      packageVersion: '0.0.2',
      gates: [],
      tests: null,
      coverage: null,
      keyCoverage: null,
      mutation: null,
      budgets: null,
      suppressions: 0,
      provenance: null,
      environment: null,
      stability: null,
      error: '',
      warnings: [],
      ...snapshot,
    },
  })
  function tone(text: string) {
    const node = nodes.find((e) => e.props['data-tone'] !== undefined && e.text.startsWith(text))
    if (!node) throw new Error('Missing indicator ' + text)
    return node.props['data-tone']
  }
  function section(label: string) {
    const node = nodes.find((e) => e.tag === 'section' && e.text.startsWith(label))
    if (!node) throw new Error('Missing section ' + label)
    return node.text
  }
  return {
    text: textOf(result),
    tone,
    section,
    details: nodes.filter((e) => e.tag === 'details').map((e) => e.text),
    rows: nodes.filter((e) => e.tag === 'tr').map((e) => e.text),
  }
}

describe('Quality snapshot and test scope', () => {
  it('reports all failed metrics, separates skipped gates and excludes skipped tests from the pass rate', () => {
    const view = panel({
      availability: 'stale',
      dirty: true,
      warnings: ['missing seed', 'missing profile'],
      gates: [
        gate('tests', 'pass'),
        { ...gate('coverage', 'fail'), measured: 75, threshold: 85 },
        gate('mutation', 'skipped'),
        gate('ci-native', 'not_run'),
      ],
      tests: { files: 3, total: 12, passed: 7, failed: 1, skipped: 4, durationMs: 1450 },
      coverage: {
        ...coverage,
        perFile: {
          total: 3,
          passed: 2,
          omittedFailures: 0,
          failures: [
            {
              path: 'src/actions.ts',
              gaps: [
                { metric: 'functions', actual: 90, target: 95 },
                { metric: 'branches', actual: 75, target: 85 },
              ],
            },
          ],
        },
      },
      mutation: { ...mutation, score: 70, killed: 7, survived: 3 },
      stability,
      provenance: {
        source: 'actions',
        runId: '12346',
        workflow: 'quality',
        head: commit,
        conclusion: 'failure',
        event: 'push',
        runUrl: 'https://example.org/run/12346',
      },
      environment: {
        nodeVersion: '26.14.0',
        platform: 'linux',
        pnpmVersion: '11.28.5',
        lockfileSha256: 'lock-digest',
        dshVersion: '0.3.0',
        baseImageDigest: 'base-digest',
        baseImage: 'node',
        basePinBuiltAt: at,
      },
    })
    expect(view.tone('1/2 门禁通过 通过 1 · 失败 1 · 跳过 1 · 未运行 1')).toBe('error')
    expect(view.tone('87.5% 测试通过率 n=8')).toBe('brand')
    expect(view.tone('66.7% 逐文件覆盖达标 2/3')).toBe('error')
    expect(view.tone('70% 变异得分 break 80')).toBe('warn')
    expect(view.tone('3 存活')).toBe('warn')
    expect(view.section('测试验证总览')).toContain(
      '快照过期 coverage · 失败 1 个源码文件未达覆盖门槛 包含未提交改动',
    )
    expect(view.section('代码覆盖率')).toContain(
      'src/actions.ts · 函数 90% < 95% src/actions.ts · 分支 75% < 85%',
    )
    expect(view.rows).toEqual(
      expect.arrayContaining([
        '耗时 1.5s',
        'coverage 失败 75 85',
        '工作树有未提交改动 是',
        'CI run 12346',
        'Node 版本 26.14.0',
        'base 镜像摘要 base-digest',
        '属性测试 seed retry-42',
      ]),
    )
    expect(view.section('验证版本与证据状态')).toContain('missing seed；missing profile')
    expect(view.tone('25% Flaky 文件率 1/4')).toBe('brand')
    expect(view.tone('75% 重复执行一致率 3/4')).toBe('brand')
    expect(view.section('测试项与范围')).toContain('无单项记录')
    expect(view.section('测试项与范围')).toContain('跨平台原生兼容')
    expect(view.tone('未运行')).toBe('idle')
  })

  it('accepts scores at the threshold and limits a different project to its reported gate types', () => {
    const view = panel(
      {
        gates: [gate('coverage', 'pass', 'coverage check'), gate('ci-native', 'pass')],
        tests: { files: 1, total: 1, passed: 1, failed: 0, skipped: 0, durationMs: 20 },
        coverage: {
          ...coverage,
          perFile: { passed: 2, total: 2, omittedFailures: 0, failures: [] },
        },
        mutation,
      },
      {},
      'project-b',
    )
    expect(view.section('测试验证总览')).toContain('当前质量快照没有已报告的阻断风险')
    expect(view.tone('2/2 门禁通过')).toBe('success')
    expect(view.tone('100% 逐文件覆盖达标 2/2')).toBe('success')
    expect(view.tone('80% 变异得分 break 80')).toBe('success')
    expect(view.section('测试项与范围')).toContain('逐文件覆盖率')
    expect(view.section('测试项与范围')).not.toContain('行为与集成测试')
    expect(view.section('测试项与范围')).not.toContain('跨平台原生兼容')
    expect(view.rows).toContain('coverage check 通过 — —')
  })

  it('keeps missing data and zero denominators distinct from a measured zero', () => {
    const view = panel({
      gates: [gate('tests', 'skipped')],
      tests: { files: null, total: null, passed: 0, failed: 0, skipped: 0, durationMs: null },
      coverage: { ...coverage, perFile: { passed: 0, total: 0, omittedFailures: 0, failures: [] } },
      mutation: { ...mutation, score: null, survived: 0, killed: 0 },
      stability: {
        ...stability,
        files: 0,
        attempts: 0,
        passed: 0,
        failed: 0,
        flakyFiles: 0,
        consistentFiles: 0,
        flakyRate: null,
        repeatConsistency: null,
      },
    })
    expect(view.tone('— 门禁通过')).toBe('idle')
    expect(view.tone('— 测试通过率 n=0')).toBe('idle')
    expect(view.tone('— 逐文件覆盖达标 0/0')).toBe('idle')
    expect(view.tone('— 变异得分')).toBe('idle')
    expect(view.tone('0 存活')).toBe('success')
    expect(view.tone('— Flaky 文件率 0/0')).toBe('idle')
    expect(view.tone('— 重复执行一致率 0/0')).toBe('idle')
    expect(view.rows).toContain('用例总数 —')
    const legacy = panel({
      coverage,
      tests: { files: 2, total: 7, passed: null, failed: 1, skipped: 0, durationMs: 200 },
    })
    expect(legacy.section('代码覆盖率')).toContain('旧快照没有该数据')
    expect(legacy.tone('— 测试通过率 未采集')).toBe('idle')
    const zero = panel({
      tests: { files: 1, total: 1, passed: 0, failed: 1, skipped: 0, durationMs: 20 },
    })
    expect(zero.tone('0% 测试通过率 n=1')).toBe('brand')
  })
})

it('shows the trusted and total requirement counts and withholds coverage for a partial cohort', () => {
  const view = panel(
    {},
    {
      evidence: {
        ...makeTestMetrics().evidence,
        evaluatedRequirements: 1,
        requirementsToEvaluate: 2,
        missingReportDigests: 1,
        invalidReports: 1,
        invalidLatestReports: 1,
        requiredScenarios: 1,
        requiredScenariosPassed: 1,
        requiredScenarioRate: 100,
        acceptanceCriteria: 1,
        acceptanceCovered: 1,
        acceptanceCoverage: 100,
        positiveCovered: 1,
        positiveCoverage: 100,
        negativeCovered: 1,
        negativeCoverage: 100,
      },
    },
  )
  const evidence = view.section('验收场景与验证证据')
  expect(view.tone('— 必过场景通过覆盖率')).toBe('idle')
  expect(view.tone('— 验收标准覆盖率')).toBe('idle')
  expect(view.tone('— 有效负向对照覆盖率')).toBe('idle')
  expect(evidence).not.toContain('100%')
  expect(evidence).not.toContain('1/1')
  expect(view.rows).toContain('有可信证据的需求数 / 全部应评估需求数 1/2')
  expect(view.rows).toContain('报告 SHA-256 未采集 · 1')
})

function verificationFact(
  reqId: string,
  attemptNumber: number,
  hasDigest: boolean,
): VerificationReportFact {
  const identity = {
    attemptId: `${reqId}-${String(attemptNumber)}`,
    reqId,
    planVersion: 1,
    requirementVersion: 1,
    candidateSha256: commit,
    attemptNumber,
    workspaceSha256: 'b'.repeat(64),
    project: 'ForgeLoop',
  }
  const verificationPlan = { scenarios: [{ scenario: 'release', required: true }] }
  const reportJson = JSON.stringify({
    ...identity,
    verificationPlan,
    scenarios: [{ scenario: 'release', status: 'pass' }],
  })
  return {
    ...identity,
    reportJson,
    reportSha256: hasDigest ? createHash('sha256').update(reportJson).digest('hex') : '',
    verifiedAt: at,
    preparedStartedAt: null,
    verdict: 'pass',
    failureKind: '',
  }
}

it('counts windowed evidence without falling back past a mismatched or missing latest digest', () => {
  const evidence = computeVerificationEvidence({
    reports: [
      verificationFact('stable', 1, true),
      verificationFact('regressed', 1, true),
      {
        ...verificationFact('regressed', 2, true),
        verifiedAt: '2026-12-01T12:00:00Z',
        reportSha256: '0'.repeat(64),
      },
      verificationFact('legacy', 1, false),
      { ...verificationFact('before', 1, false), verifiedAt: '2026-11-30T00:00:00Z' },
      {
        ...verificationFact('after', 1, true),
        verifiedAt: '2026-12-03T00:00:00Z',
        reportSha256: '0'.repeat(64),
      },
    ],
    from: new Date('2026-12-01T00:00:00Z'),
    to: new Date('2026-12-02T00:00:00Z'),
  })
  expect(evidence).toMatchObject({
    attemptsWithReport: 4,
    validReports: 2,
    invalidReports: 2,
    missingReportDigests: 1,
    reportHashMismatches: 1,
    legacyReports: 1,
    evaluatedRequirements: 1,
    requirementsToEvaluate: 3,
    invalidLatestReports: 2,
    requiredScenarios: 1,
    requiredScenariosPassed: 1,
    requiredScenarioRate: null,
  })
  const traceIds = evidence.trace?.map((row) => row.attemptId) ?? []
  expect(traceIds).not.toContain('before-1')
  expect(traceIds).not.toContain('after-1')
  expect(evidence.trace?.find((row) => row.attemptId === 'regressed-2')).toMatchObject({
    valid: false,
    required: null,
    passed: null,
  })
})

describe('Verification evidence wording', () => {
  it.each([
    {
      translate: t,
      evidenceTitle: '验收场景与验证证据',
      count: '有可信证据的需求数 / 全部应评估需求数 1/2',
      missing: '报告 SHA-256 未采集 · 1',
      coverageLabel: '— 必过场景通过覆盖率',
      digest: 'SHA-256 摘要已登记且与内容一致',
      totals: '全部应评估需求数包含窗口内有验证尝试的所有需求',
      oldReadable: '缺少摘要的旧报告仍可查阅',
      coverageUnavailable: '任一需求的最新尝试缺少可信证据时，窗口覆盖率显示「—」',
      legacyCount: '旧版报告 1',
    },
    {
      translate: translator({ ...workbenchEn, ...metricsEvidenceEn }),
      evidenceTitle: 'Acceptance scenarios and verification evidence',
      count: 'Requirements with trusted evidence / all requirements to assess 1/2',
      missing: 'Report SHA-256 Not collected · 1',
      coverageLabel: '— Required scenario pass coverage',
      digest: 'the recorded SHA-256 digest matches its contents',
      totals: 'The total includes every requirement with a verification attempt in the window',
      oldReadable: 'Older reports without a recorded digest remain available for inspection',
      coverageUnavailable:
        'Coverage for the window shows “—” when any latest attempt lacks trusted evidence',
      legacyCount: 'Legacy-format reports 1',
    },
  ])('explains which requirements count when a latest report has no digest (%#)', (expected) => {
    const evidence = computeVerificationEvidence({
      reports: [
        verificationFact('current', 1, true),
        verificationFact('unanchored', 1, true),
        verificationFact('unanchored', 2, false),
      ],
      from: null,
      to: new Date('2026-12-02T00:00:00Z'),
    })
    expect(evidence).toMatchObject({
      evaluatedRequirements: 1,
      requirementsToEvaluate: 2,
      missingReportDigests: 1,
      requiredScenarioRate: null,
    })
    const view = panel({}, { evidence }, 'ForgeLoop', expected.translate)
    expect(view.section(expected.evidenceTitle)).toContain(expected.totals)
    expect(view.rows).toContain(expected.count)
    expect(view.rows).toContain(expected.missing)
    expect(view.tone(expected.coverageLabel)).toBe('idle')
    for (const copy of [expected.digest, expected.oldReadable, expected.coverageUnavailable])
      expect(view.text).toContain(copy)
    expect(view.text).toContain('unanchored-1')
    const legacy = { ...evidence }
    delete legacy.missingReportDigests
    expect(panel({}, { evidence: legacy }, 'ForgeLoop', expected.translate).rows).toContain(
      expected.legacyCount,
    )
  })
})

describe('Candidate verification and delivery rates', () => {
  it('keeps the verification window, candidate stage rates and blocked attempt evidence distinct', () => {
    const metrics = makeTestMetrics()
    const candidate = 'c'.repeat(64)
    const reportSha256 = 'd'.repeat(64)
    const view = panel(
      {},
      {
        window: { key: '7d', from: '2026-11-24T08:00:00Z', to: at },
        verification: {
          ...metrics.verification,
          firstCandidateVerification: { pass: 3, total: 4, rate: 75 },
          firstCandidateReview: { pass: 0, total: 0, rate: null },
          firstCandidateDelivery: { pass: 0, total: 3, rate: 0 },
          finalDeliverySuccess: { pass: 2, total: 3, rate: 66.7 },
        },
        evidence: {
          ...metrics.evidence,
          reviewBlockRate: { pass: 1, total: 2, rate: 50 },
          trace: [
            {
              reqId: 'FL-002',
              attemptId: 'FL-002-v2-1',
              candidate,
              at,
              verdict: 'block',
              valid: true,
              review: null,
              reportSha256,
              required: 4,
              passed: 3,
              failureKind: 'test_error',
            },
          ],
        },
      },
      'ForgeLoop',
      translator({ ...workbenchEn, ...metricsEvidenceEn }),
    )
    expect(view.text).toContain('Development and drills · 7d · through')
    expect(view.tone('25% First-candidate commit rate n=4')).toBe('brand')
    expect(view.tone('75% First-candidate verification rate n=4')).toBe('brand')
    expect(view.tone('— First-candidate review rate n=0')).toBe('idle')
    expect(view.tone('0% First-candidate delivery rate n=3')).toBe('brand')
    expect(view.tone('66.7% Final delivery success rate n=3')).toBe('brand')
    const detail = view.details.find((text) => text.includes('FL-002 · Blocked'))
    expect(detail).toContain(`Attempt FL-002-v2-1 Candidate SHA-256 ${candidate}`)
    expect(detail).toContain(`Report SHA-256 ${reportSha256}`)
    expect(detail).toContain('test_error')
  })
})

describe('Verification evidence and delivery', () => {
  it('shows an empty window without inferring success from absent reports, recovery samples or a missing ledger', () => {
    const none = { pass: 0, total: 0, rate: null }
    const view = panel(
      {
        availability: 'missing',
        path: '',
        branch: '',
        commit: '',
        behindCommits: null,
        ageSeconds: null,
      },
      {
        verification: {
          attempts: 0,
          passed: 0,
          blocked: 0,
          passRate: null,
          requirements: 0,
          attemptsPerRequirement: null,
          distinctCandidates: 0,
          repeatedAttempts: 0,
          firstAttempt: none,
          firstCandidateSuccess: none,
          firstCandidateVerification: none,
          firstCandidateReview: none,
          firstCandidateDelivery: none,
          finalDeliverySuccess: none,
          repairSuccess: none,
          failureKinds: [],
        },
        evidence: {
          ...makeTestMetrics().evidence,
          evaluatedRequirements: 0,
          attemptsWithReport: 0,
          validReports: 0,
          requiredScenarios: 0,
          requiredScenariosPassed: 0,
          requiredScenarioRate: null,
          acceptanceCriteria: 0,
          acceptanceCovered: 0,
          acceptanceCoverage: null,
          negativeCovered: 0,
          negativeCoverage: null,
          positiveCovered: 0,
          positiveCoverage: null,
          planChangeReasons: 0,
        },
        efficiency: {
          ...makeTestMetrics().efficiency,
          attempts: 0,
          attemptsWithCommandStats: 0,
          commandRecords: 0,
          commandsExecuted: 0,
          commandsReused: 0,
          commandReuseRate: null,
          executedDurationMs: 0,
          reusedOriginalDurationMs: 0,
          wallClockSamples: 0,
          wallClockP50Ms: null,
          wallClockP95Ms: null,
        },
        faultInjection: {
          ...makeTestMetrics().faultInjection,
          records: 0,
          scenarios: [],
          coveredScenarios: 0,
          scenarioCoverageRate: null,
          byLevel: {},
          detectionRate: null,
          recoveryCorrectRate: null,
          classificationAccuracy: null,
          autoRecoverySuccessRate: null,
          recoverySamples: 0,
          recoveryP50Ms: null,
          recoveryP95Ms: null,
          failed: 0,
          alerts: 0,
          humanInterventions: 0,
        },
        deliveryArchive: null,
        containerRuns: null,
      },
      'project-b',
    )
    expect(view.text).toContain('测试结果未采集')
    expect(view.text).toContain('覆盖率未采集')
    expect(view.text).toContain('变异报告未采集')
    expect(view.text).toContain('快照未包含 stability.json 摘要')
    expect(view.text).toContain('窗口内没有验证尝试记录')
    expect(view.text).toContain('窗口内没有可解析的验证证据报告')
    expect(view.text).toContain('尚无结构化故障注入记录')
    expect(view.text).toContain('容器运行索引不可用')
    expect(view.text).toContain('缺少可读取的交付审计台账')
    expect(view.text).not.toContain('测试项与范围')
    expect(view.text).not.toContain('阻断原因分布')
    expect(view.rows).toContain('单需求验证尝试次数 —')
    expect(view.rows).toContain('快照提交 未采集')
    expect(view.rows).not.toContain('平台 未采集')
    for (const label of [
      '验证尝试通过率',
      '首候选验证通过率',
      '必过场景通过覆盖率',
      '验收标准覆盖率',
      '有效负向对照覆盖率',
      '命令复用率',
      '故障注入场景覆盖率',
      '故障检出率',
      '恢复正确率',
      '重复副作用次数',
    ])
      expect(view.tone('— ' + label)).toBe('idle')
    expect(view.tone('0 身份不一致')).toBe('idle')
    expect(view.section('测试项、测试范围及度量方法')).toContain(
      '故障注入真实记录导入 交付审计台账',
    )
  })

  it('separates invalid reports from passed verification with a blocked review', () => {
    const metrics = makeTestMetrics()
    const trace = {
      reqId: 'REQ-5',
      attemptId: 'attempt-4',
      candidate: 'patch-a',
      at,
      verdict: 'pass',
      valid: true,
      review: 'block',
      reportSha256: 'report-a',
      required: 3,
      passed: 3,
      failureKind: '',
    }
    const view = panel(
      {},
      {
        verification: {
          ...metrics.verification,
          attempts: 10,
          passed: 9,
          blocked: 1,
          passRate: 90,
          failureKinds: [{ kind: 'test_error', count: 1 }],
        },
        evidence: {
          ...metrics.evidence,
          reviewBlockRate: { pass: 1, total: 2, rate: 50 },
          attemptsWithReport: 10,
          invalidReports: 1,
          identityMismatches: 1,
          identityMismatchFields: [{ field: 'candidate', count: 1 }],
          trace: [
            trace,
            {
              ...trace,
              reqId: 'REQ-6',
              attemptId: 'attempt-5',
              candidate: 'patch-b',
              valid: false,
              review: null,
              reportSha256: '',
              required: null,
              passed: null,
              failureKind: 'identity_mismatch',
            },
          ],
        },
        efficiency: { ...metrics.efficiency, reuseViolations: 1 },
        faultInjection: {
          ...metrics.faultInjection,
          duplicateSideEffects: 1,
          scenarios: [
            { id: 'claim-crash', title: 'claim', level: 'simulated', runs: 3, lastAt: at },
          ],
        },
      },
    )
    expect(view.tone('90% 验证尝试通过率')).toBe('success')
    expect(view.text).toContain('验证通过后终审阻断率 50% · 1/2')
    expect(view.text).toContain(
      'REQ-5 · 通过 验证尝试 attempt-4 候选 SHA-256 patch-a 报告 SHA-256 report-a 必过场景通过覆盖率 3 / 3 · 终审 阻断',
    )
    expect(view.text).toContain(
      'REQ-6 · 证据无效 验证尝试 attempt-5 候选 SHA-256 patch-b 报告 SHA-256 — 必过场景通过覆盖率 — / — · 终审 — 阻断原因分布 identity_mismatch',
    )
    expect(view.tone('1 身份不一致')).toBe('error')
    expect(view.section('验收场景与验证证据')).toContain('身份不符字段: candidate×1')
    expect(view.tone('1 复用疑点数')).toBe('error')
    expect(view.tone('1 重复副作用次数')).toBe('idle')
    expect(view.section('测试项、测试范围及度量方法')).toContain('故障注入真实记录导入')
    expect(view.section('测试项、测试范围及度量方法')).not.toContain('交付审计台账')
  })

  it('caps container details at 30 while preserving total, original evidence and missing source identity', () => {
    const containerRuns = Array.from({ length: 31 }, (_, i) => ({
      run: 'forgeloop-verify-' + String(i).padStart(8, '0'),
      recordedAt: at,
      exitCode: i === 0 ? 1 : 0,
      sourceSha256: i === 0 ? null : 'candidate-' + String(i),
      evidenceSha256: 'digest-' + String(i),
    }))
    const view = panel({}, { containerRuns })
    const text = view.section('自身研发容器运行记录')
    expect(text).toContain('窗口内共 31 次，显示最近 30 次')
    expect(text).toContain(
      '00000000 · 退出码 1 reports/docker-verification/forgeloop-verify-00000000/container.json 源码 SHA-256 — 证据 SHA-256 digest-0',
    )
    expect(text).toContain('源码 SHA-256 candidate-29 证据 SHA-256 digest-29')
    expect(text.match(/container\.json/g)).toHaveLength(30)
    expect(text).not.toContain('digest-30')
    expect(view.tone('0 身份不一致')).toBe('success')
    expect(view.section('测试项、测试范围及度量方法')).not.toContain('故障注入真实记录导入')
  })

  it('preserves failure and invalid outcomes for runs with no accepted requirements', () => {
    const archive = makeTestMetrics().deliveryArchive
    const run = archive.runs[0]
    if (!run) throw new Error('Missing delivery fixture')
    const failed = {
      ...run,
      run: 'failed',
      outcome: 'fail',
      exitCode: 1,
      requirements: 0,
      committed: 0,
      candidates: 0,
      distinctCandidates: 0,
      attempts: 0,
      passedAttempts: 0,
      blockedAttempts: 0,
      selfUpgrade: 'none',
      durationSeconds: 90,
      note: 'missing tool',
      evidence: 'failed.json',
    }
    const view = panel(
      {},
      {
        deliveryArchive: {
          ...archive,
          runs: [
            failed,
            {
              ...failed,
              run: 'invalid',
              outcome: 'invalid',
              durationSeconds: 3660,
              note: 'wrong SHA',
              evidence: 'invalid.json',
            },
          ],
          totals: {
            ...archive.totals,
            runs: 2,
            passedRuns: 0,
            failedRuns: 1,
            invalidRuns: 1,
            requirements: 0,
            committed: 0,
            candidates: 0,
            distinctCandidates: 0,
            attempts: 0,
            passedAttempts: 0,
            blockedAttempts: 0,
            selfUpgradeComplete: 0,
            totalDurationSeconds: 3750,
          },
        },
      },
    )
    expect(view.tone('0/2 合规成功 run 失败 1 · 不合格 1')).toBe('idle')
    expect(view.tone('— 首次验证通过率 0/0')).toBe('idle')
    expect(view.tone('— 首候选交付成功率 0/0')).toBe('idle')
    expect(view.tone('失败')).toBe('error')
    expect(view.tone('不合格')).toBe('warn')
    expect(view.rows).toContain('failed e060304d 失败 0/0 0/0 0 (0/0) 0/0 0/0 无 2m')
    expect(view.rows).toContain('invalid e060304d 不合格 0/0 0/0 0 (0/0) 0/0 0/0 无 1h1m')
    const text = view.section('真实自主研发与交付验证')
    expect(text).toContain('每需求尝试 — 次，每需求去重候选 — 个')
    expect(text).toContain('全部 run 总耗时 1h3m')
    expect(text).toContain('invalid · wrong SHA · invalid.json')
    expect(text).not.toMatch(/NaN|Infinity/)
  })
})
