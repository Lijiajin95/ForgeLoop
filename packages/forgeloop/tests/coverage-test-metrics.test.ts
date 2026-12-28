import { describe, expect, it } from 'vitest'
import { metricsEvidenceZh } from '../src/client/parts/metrics-evidence-locale'
import { workbenchZh } from '../src/client/parts/part-02'
import { initReactRuntime } from '../src/client/parts/runtime'
import { TestMetricsPanel } from '../src/client/parts/test-metrics-panel'
import { makeTestMetrics } from './support/test-metrics-fixture.js'

type Snapshot = ReliabilityContract.ReliabilitySnapshotView
type Metrics = ReliabilityContract.TestMetricsView
type Gate = ReliabilityContract.ReliabilityGate
type Props = Record<string, unknown>

const at = '2026-12-01T08:00:00Z'
const commit = 'a'.repeat(40)
const messages: Record<string, string> = { ...workbenchZh, ...metricsEvidenceZh }
const t: Translator = (key, params) => {
  let value = messages[key] ?? key
  for (const [name, replacement] of Object.entries(params ?? {}))
    value = value.replaceAll('{' + name + '}', String(replacement))
  return value
}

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
  thresholds: { statements: 100, lines: 100, branches: 100, functions: 100 },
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

function panel(snapshot: Partial<Snapshot>, metrics: Partial<Metrics> = {}, project = 'ForgeLoop') {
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
    t,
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
                { metric: 'functions', actual: 90, target: 100 },
                { metric: 'branches', actual: 75, target: 100 },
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
        runAttempt: 2,
        branch: 'main',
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
    expect(view.tone('87.5% 测试通过率 n=12')).toBe('brand')
    expect(view.tone('66.7% 逐文件四项 100% 达标 2/3')).toBe('error')
    expect(view.tone('70% 变异得分 break 80')).toBe('warn')
    expect(view.tone('3 存活')).toBe('warn')
    expect(view.section('测试验证总览')).toContain(
      '快照过期 coverage · 失败 1 个源码文件未达逐文件四项 100% 包含未提交改动',
    )
    expect(view.section('代码覆盖率')).toContain(
      'src/actions.ts · 函数 90% < 100% src/actions.ts · 分支 75% < 100%',
    )
    expect(view.rows).toEqual(
      expect.arrayContaining([
        '耗时 1.5s',
        'coverage 失败 75 85',
        '工作树有未提交改动 是',
        'CI run 12346',
        '验证运行类型 main push 工程门禁',
        '运行提交 SHA ' + commit,
        '运行 attempt 2',
        '重试次数 1',
        '跳过原因 未采集（仅有跳过数量）',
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
    expect(view.tone('100% 逐文件四项 100% 达标 2/2')).toBe('success')
    expect(view.tone('80% 变异得分 break 80')).toBe('success')
    expect(view.section('测试项与范围')).toContain('逐文件覆盖率')
    expect(view.section('测试项与范围')).not.toContain('行为与集成测试')
    expect(view.section('测试项与范围')).not.toContain('跨平台原生兼容')
    expect(view.rows).toContain('coverage check 通过 — —')
  })

  it('keeps missing data and zero denominators distinct from a measured zero', () => {
    const view = panel({
      gates: [gate('tests', 'skipped')],
      tests: { files: null, total: null, passed: 0, failed: 0, skipped: null, durationMs: null },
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
    expect(view.tone('— 逐文件四项 100% 达标 0/0')).toBe('idle')
    expect(view.tone('— 变异得分')).toBe('idle')
    expect(view.tone('0 存活')).toBe('success')
    expect(view.tone('— Flaky 文件率 0/0')).toBe('idle')
    expect(view.tone('— 重复执行一致率 0/0')).toBe('idle')
    expect(view.rows).toContain('用例总数 —')
    expect(view.rows).toContain('跳过原因 —')
    expect(view.rows).not.toContain('验证运行类型 未记录/无法判定')
    expect(view.section('验证版本与证据状态')).toContain('运行来源未采集')
    const legacy = panel({
      coverage,
      tests: { files: 2, total: 7, passed: null, failed: 1, skipped: 0, durationMs: 200 },
    })
    expect(legacy.section('代码覆盖率')).toContain('旧快照没有该数据')
    expect(legacy.tone('— 测试通过率 n=7')).toBe('idle')
    const zero = panel({
      tests: { files: 1, total: 1, passed: 0, failed: 1, skipped: 0, durationMs: 20 },
    })
    expect(zero.tone('0% 测试通过率 n=1')).toBe('brand')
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

describe('Metrics labels and stale states', () => {
  it('labels run kinds, run SHAs, attempts and retries from provenance', () => {
    const provenance = (
      workflow: string,
      event: string,
      overrides: Record<string, unknown> = {},
    ) => ({
      source: 'ci',
      runId: '12346',
      workflow,
      head: commit,
      conclusion: 'success',
      event,
      runUrl: 'https://example.org/run/12346',
      ...overrides,
    })
    const cases: readonly (readonly [string, string, Record<string, unknown>, string])[] = [
      ['Engineering quality', 'push', { runAttempt: 2 }, 'main push 工程门禁'],
      [
        'Engineering quality',
        'workflow_dispatch',
        { runAttempt: 1, branch: 'feat/topic' },
        '分支验证',
      ],
      ['Other workflow', 'schedule', {}, '每日重验'],
      ['Daily heavy verification', 'workflow_dispatch', { branch: 'main' }, '每日重验'],
      ['Release candidate', 'workflow_dispatch', { branch: 'main' }, '候选包验证'],
      ['Engineering quality', 'pull_request', { branch: '' }, '未记录/无法判定'],
      ['Engineering quality', '', { branch: 'main' }, '未记录/无法判定'],
      ['Engineering quality', 'push', { runAttempt: 2, branch: 'main' }, 'main push 工程门禁'],
    ]
    for (const [workflow, event, overrides, kind] of cases) {
      const view = panel({ provenance: provenance(workflow, event, overrides) })
      expect(view.rows).toContain(`验证运行类型 ${kind}`)
    }
    const main = panel({
      provenance: provenance('Engineering quality', 'push', { runAttempt: 2 }),
    })
    expect(main.rows).toEqual(
      expect.arrayContaining([`运行提交 SHA ${commit}`, '运行 attempt 2', '重试次数 1']),
    )
    const scheduled = panel({ provenance: provenance('Other workflow', 'schedule') })
    expect(scheduled.rows).toEqual(
      expect.arrayContaining(['运行 attempt 未采集', '重试次数 未采集']),
    )
    expect(panel({ provenance: null }).section('验证版本与证据状态')).toContain('运行来源未采集')
  })

  it('never shows stale or failed snapshots with green pass tones', () => {
    const fullCoverage = {
      ...coverage,
      perFile: { passed: 1, total: 1, failures: [], omittedFailures: 0 },
    }
    const fullTests = { files: 1, total: 2, passed: 2, failed: 0, skipped: 0, durationMs: 20 }
    const stale = panel({
      availability: 'stale',
      gates: [gate('tests', 'pass')],
      tests: fullTests,
      coverage: fullCoverage,
      mutation: {
        ...mutation,
        score: 90,
        status: 'PASS',
        survived: 0,
        liveSurvivors: 0,
        exemptedSurvivors: 0,
      },
    })
    expect(stale.tone('1/1 门禁通过')).toBe('warn')
    expect(stale.tone('100% 逐文件四项 100% 达标 1/1')).toBe('warn')
    expect(stale.tone('90% 变异得分 break 80')).toBe('warn')
    expect(stale.tone('0 有效存活 等价豁免 0')).toBe('warn')
    expect(stale.section('测试验证总览')).toContain('快照过期')
    const failed = panel({
      availability: 'fresh',
      gates: [gate('tests', 'pass')],
      tests: fullTests,
      coverage: fullCoverage,
      mutation: { ...mutation, score: 90, status: 'FAIL' },
    })
    expect(failed.tone('1/1 门禁通过')).toBe('success')
    expect(failed.tone('100% 逐文件四项 100% 达标 1/1')).toBe('success')
    expect(failed.tone('90% 变异得分 break 80')).toBe('error')
  })

  it('separates mutation scope, effective survivors, exemptions and mutant timeouts', () => {
    const controlled = {
      ...mutation,
      score: 97.36,
      killed: 914,
      survived: 25,
      timeout: 7,
      noCoverage: 0,
      scope: 'controlled',
      status: 'PASS',
      reason: '受控范围有效变异得分达到 break，关键不变量无存活变异。',
      denominator: 946,
      timeoutMinutes: 140,
      liveSurvivors: 0,
      exemptedSurvivors: 25,
      criticalSurvivors: 0,
    }
    const view = panel({ mutation: controlled })
    const section = view.section('变异测试与测试有效性')
    expect(section).toContain('变异范围 受控范围')
    expect(section).toContain('整体运行状态 PASS')
    expect(section).toContain('整体运行预算 140 min')
    expect(section).toContain('关键存活 0')
    expect(section).toContain('运行原因：受控范围有效变异得分达到 break')
    expect(section).toContain('7 单变异体超时')
    expect(section).toContain('等价豁免 25')
    expect(section).toContain('单变异体超时只计入超时数量')
    expect(view.tone('0 有效存活 等价豁免 25')).toBe('success')
    expect(view.tone('7 单变异体超时')).toBe('brand')

    const full = panel({
      mutation: {
        ...mutation,
        score: 97.36,
        killed: 914,
        survived: 25,
        timeout: 7,
        noCoverage: 0,
        scope: 'full',
        status: 'PASS',
        denominator: 946,
      },
    })
    expect(full.section('变异测试与测试有效性')).toContain('变异范围 全仓')
    expect(full.section('变异测试与测试有效性')).toContain('整体运行预算 未采集')
    expect(full.tone('25 存活 豁免未区分')).toBe('warn')
    const custom = panel({ mutation: { ...controlled, scope: 'custom-scope' } })
    expect(custom.section('变异测试与测试有效性')).toContain('变异范围 custom-scope')
    const emptyReason = panel({ mutation: { ...controlled, reason: '' } })
    expect(emptyReason.section('变异测试与测试有效性')).not.toContain('运行原因')
    const below = panel({ mutation: { ...mutation, score: 70, status: 'PASS' } })
    expect(below.tone('70% 变异得分 break 80')).toBe('warn')
  })
})
