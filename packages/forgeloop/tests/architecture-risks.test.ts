import { describe, expect, it } from 'vitest'
import {
  ARCHITECTURE_RISK_ALGORITHM,
  ARCHITECTURE_RISK_KINDS,
  ARCHITECTURE_RISK_THRESHOLD_SOURCES,
  DEFAULT_ARCHITECTURE_RISK_THRESHOLDS,
  detectArchitectureRisks,
  type ArchitectureRiskDetection,
  type ArchitectureRiskFinding,
  type ArchitectureRiskInput,
  type ArchitectureRiskKind,
  type RiskCommitFact,
  type RiskFileFact,
  type RiskGraphNode,
} from '../src/domain/architecture-risks.js'

const observedAt = '2026-01-10T00:00:00.000Z'

function commitDay(index: number): string {
  return `2026-01-${String(index + 1).padStart(2, '0')}T00:00:00.000Z`
}

function commits(filesByCommit: readonly (readonly string[])[]): RiskCommitFact[] {
  return filesByCommit.map((files, index) => ({
    sha: 'c' + String(index + 1).padStart(2, '0'),
    at: commitDay(index),
    files,
  }))
}

function node(
  path: string,
  layer: string | null,
  dependsOn: readonly string[] = [],
): RiskGraphNode {
  return { path, layer, dependsOn }
}

function file(path: string, overrides: Partial<RiskFileFact> = {}): RiskFileFact {
  return { path, ...overrides }
}

function onlyFinding(
  result: ArchitectureRiskDetection,
  kind: ArchitectureRiskKind,
): ArchitectureRiskFinding {
  const matches = result.findings.filter((finding) => finding.kind === kind)
  if (matches.length !== 1) throw new Error('expected one ' + kind + ', got ' + matches.length)
  const finding = matches[0]
  if (finding === undefined) throw new Error('missing ' + kind)
  return finding
}

function findingsOf(
  result: ArchitectureRiskDetection,
  kind: ArchitectureRiskKind,
): ArchitectureRiskFinding[] {
  return result.findings.filter((finding) => finding.kind === kind)
}

function assessmentOf(result: ArchitectureRiskDetection, kind: ArchitectureRiskKind) {
  const assessment = result.assessments.find((candidate) => candidate.kind === kind)
  if (assessment === undefined) throw new Error('missing assessment ' + kind)
  return assessment
}

function previousOf(result: ArchitectureRiskDetection): ArchitectureRiskFinding[] {
  return [...result.findings, ...result.resolved, ...result.unobserved]
}

function expectLifecycle(
  finding: ArchitectureRiskFinding | undefined,
  expected: {
    readonly status: ArchitectureRiskFinding['status']
    readonly sustainedCommitCount: number
    readonly firstSeen: string
    readonly lastSeen: string
    readonly observedAt: string
  },
): void {
  if (finding === undefined) throw new Error('missing finding')
  expect(finding.status).toBe(expected.status)
  expect(finding.sustainedCommitCount).toBe(expected.sustainedCommitCount)
  expect(finding.firstSeen).toBe(expected.firstSeen)
  expect(finding.lastSeen).toBe(expected.lastSeen)
  expect(finding.observedAt).toBe(expected.observedAt)
}

const highGodModule: RiskFileFact = file('src/big.ts', { sloc: 800, cyclomaticTotal: 120 })
const lowGodModule: RiskFileFact = file('src/big.ts', { sloc: 100, cyclomaticTotal: 10 })

describe('候选架构风险检测：元数据、阈值与样本充分性', () => {
  it('13 类风险、候选风险标签、实验性阈值与来源齐全', () => {
    expect(ARCHITECTURE_RISK_KINDS).toEqual([
      'god-module',
      'hub-like-dependency',
      'god-function',
      'shotgun-surgery',
      'divergent-change',
      'change-coupling',
      'unstable-dependency',
      'high-churn-shared-module',
      'scattered-error-handling',
      'duplicated-business-rule',
      'growing-state-machine',
      'coordinator-absorbing-responsibilities',
      'cross-component-responsibility-spread',
    ])
    expect(ARCHITECTURE_RISK_ALGORITHM.id).toBe('forgeloop-architecture-candidate-risks')
    expect(ARCHITECTURE_RISK_ALGORITHM.version).toBe('1.0.0')
    expect(ARCHITECTURE_RISK_ALGORITHM.classification).toBe('candidate-risk')
    expect(ARCHITECTURE_RISK_ALGORITHM.thresholdStatus).toBe('experimental')
    const sourceKeys = Object.keys(ARCHITECTURE_RISK_THRESHOLD_SOURCES).sort()
    expect(sourceKeys).toEqual(Object.keys(DEFAULT_ARCHITECTURE_RISK_THRESHOLDS).sort())
    for (const [key, source] of Object.entries(ARCHITECTURE_RISK_THRESHOLD_SOURCES)) {
      expect(source.length, key).toBeGreaterThan(15)
      expect(source, key).toMatch(/experimental|McCabe|SonarSource|Martin|Fowler|Arcan|D'Ambros/)
    }
    for (const [key, value] of Object.entries(DEFAULT_ARCHITECTURE_RISK_THRESHOLDS)) {
      expect(Number.isFinite(value), key).toBe(true)
      expect(value, key).toBeGreaterThan(0)
    }
    const result = detectArchitectureRisks({ observedAt })
    expect(result.algorithm).toEqual(ARCHITECTURE_RISK_ALGORITHM)
    expect(result.classification).toBe('candidate-risk')
    expect(result.thresholdsExperimental).toBe(true)
    expect(result.thresholds).toEqual(DEFAULT_ARCHITECTURE_RISK_THRESHOLDS)
    expect(result.thresholdSources).toEqual(ARCHITECTURE_RISK_THRESHOLD_SOURCES)
  })

  it('空输入：状态为样本不足，计数为 null 而不是 0，每类给出原因', () => {
    const result = detectArchitectureRisks({ observedAt })
    expect(result.status).toBe('insufficient-samples')
    expect(result.summary.active).toBeNull()
    expect(result.summary.new).toBeNull()
    expect(result.summary.persisting).toBeNull()
    expect(result.summary.reappeared).toBeNull()
    expect(result.summary.resolved).toBeNull()
    expect(result.summary.newlyResolved).toBeNull()
    expect(result.summary.evaluatedKinds).toBe(0)
    expect(result.summary.notEvaluatedKinds).toBe(ARCHITECTURE_RISK_KINDS.length)
    expect(result.findings).toEqual([])
    expect(result.resolved).toEqual([])
    expect(result.assessments).toHaveLength(ARCHITECTURE_RISK_KINDS.length)
    for (const assessment of result.assessments) {
      expect(assessment.evaluated).toBe(false)
      expect(assessment.active).toBeNull()
      expect(assessment.reason).not.toBeNull()
    }
    expect(result.sample).toEqual({
      files: 0,
      functions: 0,
      graphNodes: null,
      graphEdges: null,
      historyCommits: null,
    })
  })

  it('显式空证据数组表示已采集且无证据（测得 0），undefined 表示未评估', () => {
    const measuredZero = detectArchitectureRisks({ observedAt, errorHandling: [] })
    expect(measuredZero.status).toBe('measured')
    expect(measuredZero.summary.active).toBe(0)
    expect(measuredZero.summary.new).toBe(0)
    expect(measuredZero.assessments.filter((item) => item.evaluated)).toHaveLength(1)
    expect(assessmentOf(measuredZero, 'scattered-error-handling').evaluated).toBe(true)
    expect(assessmentOf(measuredZero, 'scattered-error-handling').active).toBe(0)
    expect(assessmentOf(measuredZero, 'god-module').evaluated).toBe(false)

    const notCollected = detectArchitectureRisks({ observedAt })
    expect(assessmentOf(notCollected, 'scattered-error-handling').evaluated).toBe(false)
    expect(notCollected.summary.active).toBeNull()
  })

  it('样本不足：历史提交少于 5 个或依赖图不完整时对应类别不评估、不报告为 0', () => {
    const shortHistory = detectArchitectureRisks({
      observedAt,
      history: { commits: commits([['a.ts'], ['b.ts']]) },
    })
    expect(shortHistory.status).toBe('insufficient-samples')
    expect(shortHistory.summary.active).toBeNull()
    for (const kind of [
      'shotgun-surgery',
      'divergent-change',
      'change-coupling',
      'high-churn-shared-module',
    ] as const) {
      const assessment = assessmentOf(shortHistory, kind)
      expect(assessment.evaluated, kind).toBe(false)
      expect(assessment.active, kind).toBeNull()
      expect(assessment.reason, kind).not.toBeNull()
    }
    for (const kind of ['shotgun-surgery', 'divergent-change', 'change-coupling'] as const) {
      expect(assessmentOf(shortHistory, kind).reason, kind).toContain('样本不足')
    }

    const incompleteGraph = detectArchitectureRisks({
      observedAt,
      graph: { nodes: [node('a.ts', 'ui', ['b.ts']), node('b.ts', 'domain')], complete: false },
    })
    expect(incompleteGraph.status).toBe('insufficient-samples')
    for (const kind of [
      'hub-like-dependency',
      'change-coupling',
      'unstable-dependency',
      'high-churn-shared-module',
    ] as const) {
      expect(assessmentOf(incompleteGraph, kind).evaluated, kind).toBe(false)
      expect(assessmentOf(incompleteGraph, kind).reason, kind).not.toBeNull()
    }
    for (const kind of [
      'hub-like-dependency',
      'unstable-dependency',
      'high-churn-shared-module',
    ] as const) {
      expect(assessmentOf(incompleteGraph, kind).reason, kind).toContain('不完整')
    }

    const oneNodeGraph = detectArchitectureRisks({
      observedAt,
      graph: { nodes: [node('a.ts', 'ui')] },
    })
    expect(assessmentOf(oneNodeGraph, 'hub-like-dependency').evaluated).toBe(false)
    expect(assessmentOf(oneNodeGraph, 'hub-like-dependency').reason).toContain('节点不足')
  })

  it('阈值可按调用覆盖，发现中记录覆盖后的阈值，条件与来源保持显式', () => {
    const result = detectArchitectureRisks({
      observedAt,
      files: [file('src/medium.ts', { sloc: 100, cyclomaticTotal: 20 })],
      thresholds: { godModuleSloc: 100, godModuleCyclomatic: 20 },
    })
    const finding = onlyFinding(result, 'god-module')
    expect(result.thresholds.godModuleSloc).toBe(100)
    expect(result.thresholds.godModuleCyclomatic).toBe(20)
    expect(finding.thresholds).toEqual({
      godModuleSloc: 100,
      godModuleCyclomatic: 20,
      godModuleFunctions: 25,
    })
    expect(finding.condition).toContain('godModuleSloc')
    expect(finding.condition).toContain('godModuleCyclomatic')
    expect(finding.condition).toContain('godModuleFunctions')
    expect(result.thresholdSources.godModuleSloc).toContain('experimental')
    expect(() =>
      detectArchitectureRisks({ observedAt, thresholds: { godModuleSloc: -1 } }),
    ).toThrow(/阈值/)
  })
})

describe('God Module 与 Hub-like Dependency', () => {
  it('God Module 正例：SLOC=800 且总圈复杂度=120 恰好达到阈值；发现完整暴露候选风险字段', () => {
    const result = detectArchitectureRisks({
      observedAt,
      files: [file('src/big.ts', { layer: 'domain', sloc: 800, cyclomaticTotal: 120 })],
    })
    expect(result.status).toBe('measured')
    expect(result.summary.active).toBe(1)
    expect(result.summary.new).toBe(1)
    expect(assessmentOf(result, 'god-module').evaluated).toBe(true)
    expect(assessmentOf(result, 'god-module').active).toBe(1)
    const finding = onlyFinding(result, 'god-module')
    expect(finding).toMatchObject({
      kind: 'god-module',
      classification: 'candidate-risk',
      candidateRisk: true,
      detectionObject: 'src/big.ts',
      inputBasis: ['file-facts', 'function-facts'],
      files: ['src/big.ts'],
      functions: [],
      commits: [],
      confidence: { min: 0.4, max: 0.7 },
      status: 'new',
      sustainedCommitCount: 1,
      firstSeen: observedAt,
      lastSeen: observedAt,
      observedAt,
      evidence: {
        sloc: 800,
        cyclomaticTotal: 120,
        functionCount: null,
        layer: 'domain',
      },
    })
    expect(finding.falsePositiveReasons.length).toBeGreaterThanOrEqual(2)
    expect(finding.falsePositiveReasons.every((reason) => reason.length > 0)).toBe(true)
    expect(finding.id).toBe('god-module::src/big.ts')
    expect(JSON.stringify(finding)).not.toContain('corrupt')
  })

  it('God Module 阈值边缘：SLOC 799 或复杂度 119 且函数 24 均不触发；函数数 25 可触发', () => {
    const result = detectArchitectureRisks({
      observedAt,
      files: [
        file('a.ts', { sloc: 799, cyclomaticTotal: 500 }),
        file('b.ts', { sloc: 800, cyclomaticTotal: 119, functionCount: 24 }),
        file('c.ts', { sloc: 800, cyclomaticTotal: 10, functionCount: 25 }),
      ],
    })
    expect(findingsOf(result, 'god-module').map((finding) => finding.detectionObject)).toEqual([
      'c.ts',
    ])
  })

  it('God Module 可从函数事实推导函数数与圈复杂度总量', () => {
    const result = detectArchitectureRisks({
      observedAt,
      files: [
        file('src/derived.ts', {
          sloc: 800,
          functions: [
            { name: 'f1', sloc: 10, cyclomaticComplexity: 40 },
            { name: 'f2', sloc: 10, cyclomaticComplexity: 40 },
            { name: 'f3', sloc: 10, cyclomaticComplexity: 40 },
          ],
        }),
      ],
    })
    const finding = onlyFinding(result, 'god-module')
    expect(finding.evidence).toMatchObject({
      sloc: 800,
      cyclomaticTotal: 120,
      functionCount: 3,
      layer: null,
    })
  })

  it('God Module 缺数据时记录排除项；只有不可评估文件时该类别不评估', () => {
    const result = detectArchitectureRisks({
      observedAt,
      files: [file('x.ts', { sloc: 900 })],
    })
    expect(assessmentOf(result, 'god-module').evaluated).toBe(false)
    expect(result.status).toBe('insufficient-samples')
    expect(result.exclusions).toEqual([
      { kind: 'god-module', object: 'x.ts', reason: 'missing-complexity-and-function-count' },
    ])
  })

  it('Hub-like Dependency 正例：6 节点中扇出 5，扇出占比 1.0', () => {
    const graph = {
      nodes: [
        node('hub.ts', 'ui', ['l1.ts', 'l2.ts', 'l3.ts', 'l4.ts', 'l5.ts', 'l5.ts']),
        node('l1.ts', 'domain'),
        node('l2.ts', 'domain'),
        node('l3.ts', 'domain'),
        node('l4.ts', 'domain'),
        node('l5.ts', 'domain'),
      ],
    }
    const result = detectArchitectureRisks({ observedAt, graph })
    const finding = onlyFinding(result, 'hub-like-dependency')
    expect(finding).toMatchObject({
      detectionObject: 'hub.ts',
      inputBasis: ['dependency-graph'],
      files: ['hub.ts'],
      confidence: { min: 0.35, max: 0.65 },
      evidence: { fanOut: 5, nodeCount: 6, fanOutShare: 1 },
    })
    expect(result.sample.graphNodes).toBe(6)
    expect(result.sample.graphEdges).toBe(5)
  })

  it('Hub-like Dependency 阈值边缘：扇出 4 不触发；大图中 5/39 低于 15% 不触发，覆盖阈值后触发', () => {
    const small = detectArchitectureRisks({
      observedAt,
      graph: {
        nodes: [
          node('hub.ts', 'ui', ['l1.ts', 'l2.ts', 'l3.ts', 'l4.ts']),
          node('l1.ts', 'domain'),
          node('l2.ts', 'domain'),
          node('l3.ts', 'domain'),
          node('l4.ts', 'domain'),
        ],
      },
    })
    expect(findingsOf(small, 'hub-like-dependency')).toEqual([])

    const leaves = ['l1.ts', 'l2.ts', 'l3.ts', 'l4.ts', 'l5.ts']
    const isolated = Array.from({ length: 34 }, (_, index) => node(`iso-${index}.ts`, 'domain'))
    const nodes = [
      node('hub.ts', 'ui', leaves),
      ...leaves.map((path) => node(path, 'domain')),
      ...isolated,
    ]
    const large = detectArchitectureRisks({ observedAt, graph: { nodes } })
    expect(findingsOf(large, 'hub-like-dependency')).toEqual([])
    const overridden = detectArchitectureRisks({
      observedAt,
      graph: { nodes },
      thresholds: { hubFanOutShare: 0.1 },
    })
    const finding = onlyFinding(overridden, 'hub-like-dependency')
    expect(finding.evidence).toMatchObject({ fanOut: 5, nodeCount: 40, fanOutShare: 5 / 39 })
    expect(finding.thresholds).toEqual({ hubFanOut: 5, hubFanOutShare: 0.1 })
  })
})

describe('God Function', () => {
  it('God Function 正例：圈复杂度 15 达到阈值，证据含函数位置', () => {
    const result = detectArchitectureRisks({
      observedAt,
      files: [
        file('src/logic.ts', {
          functions: [
            { name: 'mega', line: 42, sloc: 12, cyclomaticComplexity: 15, parameterCount: 3 },
          ],
        }),
      ],
    })
    const finding = onlyFinding(result, 'god-function')
    expect(finding).toMatchObject({
      detectionObject: 'src/logic.ts#mega',
      inputBasis: ['file-facts', 'function-facts'],
      files: ['src/logic.ts'],
      functions: [{ file: 'src/logic.ts', name: 'mega', line: 42 }],
      confidence: { min: 0.45, max: 0.75 },
      evidence: {
        file: 'src/logic.ts',
        functionName: 'mega',
        line: 42,
        sloc: 12,
        cyclomaticComplexity: 15,
        cognitiveComplexity: null,
        maxNestingDepth: null,
      },
    })
    expect(finding.thresholds).toEqual({
      godFunctionCyclomatic: 15,
      godFunctionCognitive: 20,
      godFunctionSloc: 80,
      godFunctionNesting: 4,
    })
  })

  it('God Function 三条判定边界：认知复杂度 20 与 SLOC 80+嵌套 4 可触发；低于任一条件不触发', () => {
    const result = detectArchitectureRisks({
      observedAt,
      files: [
        file('src/a.ts', {
          functions: [
            { name: 'cognitive', sloc: 10, cyclomaticComplexity: 1, cognitiveComplexity: 20 },
            {
              name: 'nested',
              sloc: 80,
              cyclomaticComplexity: 1,
              maxNestingDepth: 4,
            },
            {
              name: 'below',
              sloc: 80,
              cyclomaticComplexity: 14,
              cognitiveComplexity: 19,
              maxNestingDepth: 3,
            },
            { name: 'just-below', sloc: 80, cyclomaticComplexity: 1, maxNestingDepth: 3 },
          ],
        }),
      ],
    })
    expect(findingsOf(result, 'god-function').map((finding) => finding.detectionObject)).toEqual([
      'src/a.ts#cognitive',
      'src/a.ts#nested',
    ])
  })

  it('同名函数用出现序号区分检测对象，并保留各自行号', () => {
    const result = detectArchitectureRisks({
      observedAt,
      files: [
        file('src/dup.ts', {
          functions: [
            { name: 'dup', line: 50, sloc: 10, cyclomaticComplexity: 15 },
            { name: 'dup', line: 10, sloc: 10, cyclomaticComplexity: 15 },
          ],
        }),
      ],
    })
    const findings = findingsOf(result, 'god-function')
    expect(findings.map((finding) => finding.detectionObject)).toEqual([
      'src/dup.ts#dup#1',
      'src/dup.ts#dup#2',
    ])
    expect(findings[0]?.functions).toEqual([{ file: 'src/dup.ts', name: 'dup', line: 10 }])
    expect(findings[1]?.functions).toEqual([{ file: 'src/dup.ts', name: 'dup', line: 50 }])
  })

  it('没有函数事实时 God Function 不评估，不把缺少数据当作没有风险', () => {
    const result = detectArchitectureRisks({
      observedAt,
      files: [file('src/no-functions.ts', { sloc: 10 })],
    })
    expect(assessmentOf(result, 'god-function').evaluated).toBe(false)
    expect(assessmentOf(result, 'god-function').active).toBeNull()
    expect(assessmentOf(result, 'god-function').reason).toContain('函数级事实')
  })
})

describe('Shotgun Surgery 与 Divergent Change', () => {
  const layers = {
    'ui-1.ts': 'ui',
    'ui-2.ts': 'ui',
    'ui-3.ts': 'ui',
    'domain-1.ts': 'domain',
    'domain-2.ts': 'domain',
    'domain-3.ts': 'domain',
    'records-1.ts': 'records',
    'records-2.ts': 'records',
    'single.ts': 'domain',
  }

  it('Shotgun Surgery 正例：单次提交修改 8 文件且跨 3 层；7 文件或 2 层不触发', () => {
    const eightAcrossThree = [
      'ui-1.ts',
      'ui-2.ts',
      'ui-3.ts',
      'domain-1.ts',
      'domain-2.ts',
      'domain-3.ts',
      'records-1.ts',
      'records-2.ts',
    ]
    const result = detectArchitectureRisks({
      observedAt,
      layers,
      history: {
        commits: commits([
          ['single.ts'],
          eightAcrossThree,
          ['single.ts'],
          ['single.ts'],
          ['single.ts'],
        ]),
      },
    })
    const finding = onlyFinding(result, 'shotgun-surgery')
    expect(finding).toMatchObject({
      detectionObject: 'window-change-set',
      inputBasis: ['commit-history', 'layers'],
      files: [...eightAcrossThree].sort(),
      commits: ['c02'],
      firstSeen: commitDay(1),
      lastSeen: commitDay(1),
      evidence: {
        qualifyingCommitCount: 1,
        qualifyingCommits: [
          {
            sha: 'c02',
            at: commitDay(1),
            fileCount: 8,
            layerCount: 3,
            layers: ['domain', 'records', 'ui'],
          },
        ],
      },
    })
    expect(finding.functions).toEqual([])

    const sevenFiles = detectArchitectureRisks({
      observedAt,
      layers,
      history: {
        commits: commits([
          eightAcrossThree.slice(0, 7),
          ['single.ts'],
          ['single.ts'],
          ['single.ts'],
          ['single.ts'],
        ]),
      },
    })
    expect(findingsOf(sevenFiles, 'shotgun-surgery')).toEqual([])

    const twoLayers = detectArchitectureRisks({
      observedAt,
      layers,
      history: {
        commits: commits([
          [
            'ui-1.ts',
            'ui-2.ts',
            'ui-3.ts',
            'domain-1.ts',
            'domain-2.ts',
            'domain-3.ts',
            'single.ts',
            'ui-1.ts',
          ],
          ['single.ts'],
          ['single.ts'],
          ['single.ts'],
          ['single.ts'],
        ]),
      },
    })
    expect(findingsOf(twoLayers, 'shotgun-surgery')).toEqual([])
  })

  it('Shotgun Surgery 多次符合条件时累计提交与首末时间', () => {
    const eight = [
      'ui-1.ts',
      'ui-2.ts',
      'ui-3.ts',
      'domain-1.ts',
      'domain-2.ts',
      'domain-3.ts',
      'records-1.ts',
      'records-2.ts',
    ]
    const result = detectArchitectureRisks({
      observedAt,
      layers,
      history: {
        commits: commits([['single.ts'], eight, ['single.ts'], eight, ['single.ts']]),
      },
    })
    const finding = onlyFinding(result, 'shotgun-surgery')
    expect(finding.evidence).toMatchObject({ qualifyingCommitCount: 2 })
    expect(finding.commits).toEqual(['c02', 'c04'])
    expect(finding.firstSeen).toBe(commitDay(1))
    expect(finding.lastSeen).toBe(commitDay(3))
  })

  it('Shotgun Surgery 缺少图层归属时不评估', () => {
    const eight = Array.from({ length: 8 }, (_, index) => `f${index}.ts`)
    const result = detectArchitectureRisks({
      observedAt,
      history: {
        commits: commits([eight, ['a.ts'], ['b.ts'], ['c.ts'], ['d.ts']]),
      },
    })
    expect(assessmentOf(result, 'shotgun-surgery').evaluated).toBe(false)
    expect(assessmentOf(result, 'shotgun-surgery').reason).toContain('图层')
  })

  it('Divergent Change 正例：变更 6 次、4 个伙伴、最大 Jaccard=0.5 恰在边界触发', () => {
    const result = detectArchitectureRisks({
      observedAt,
      history: {
        commits: commits([
          ['core.ts', 'p1.ts'],
          ['core.ts', 'p1.ts'],
          ['core.ts', 'p1.ts'],
          ['core.ts', 'p2.ts'],
          ['core.ts', 'p3.ts'],
          ['core.ts', 'p4.ts'],
        ]),
      },
    })
    const finding = onlyFinding(result, 'divergent-change')
    expect(finding).toMatchObject({
      detectionObject: 'core.ts',
      files: ['core.ts'],
      commits: ['c01', 'c02', 'c03', 'c04', 'c05', 'c06'],
      firstSeen: commitDay(0),
      lastSeen: commitDay(5),
      evidence: {
        changeCount: 6,
        distinctPartners: 4,
        maxCoChangeJaccard: 0.5,
      },
    })
    expect(finding.thresholds).toEqual({
      divergentChangeCommits: 6,
      divergentChangePartners: 4,
      divergentChangeMaxJaccard: 0.5,
    })
  })

  it('Divergent Change 反例：伙伴过少、Jaccard 过高或变更次数不足均不触发', () => {
    const fewPartners = detectArchitectureRisks({
      observedAt,
      history: {
        commits: commits([
          ['core.ts', 'p1.ts'],
          ['core.ts', 'p1.ts'],
          ['core.ts', 'p1.ts'],
          ['core.ts', 'p1.ts'],
          ['core.ts', 'p2.ts'],
          ['core.ts', 'p3.ts'],
        ]),
      },
    })
    expect(findingsOf(fewPartners, 'divergent-change')).toEqual([])

    const stickyPartner = detectArchitectureRisks({
      observedAt,
      history: {
        commits: commits([
          ['core.ts', 'p1.ts'],
          ['core.ts', 'p1.ts'],
          ['core.ts', 'p1.ts'],
          ['core.ts', 'p1.ts'],
          ['core.ts', 'p2.ts'],
          ['core.ts', 'p3.ts'],
          ['core.ts', 'p4.ts'],
        ]),
      },
    })
    expect(findingsOf(stickyPartner, 'divergent-change')).toEqual([])

    const fiveChanges = detectArchitectureRisks({
      observedAt,
      history: {
        commits: commits([
          ['core.ts', 'p1.ts'],
          ['core.ts', 'p2.ts'],
          ['core.ts', 'p3.ts'],
          ['core.ts', 'p4.ts'],
          ['core.ts', 'p5.ts'],
        ]),
      },
    })
    expect(findingsOf(fiveChanges, 'divergent-change')).toEqual([])
  })
})

describe('Change Coupling 与 Unstable Dependency', () => {
  it('Change Coupling 正例：4 次共变、Jaccard=1、无依赖路径；依赖或传递路径存在时不触发', () => {
    const history = commits([
      ['a.ts', 'b.ts'],
      ['a.ts', 'b.ts'],
      ['a.ts', 'b.ts'],
      ['a.ts', 'b.ts'],
      ['x.ts'],
    ])
    const result = detectArchitectureRisks({
      observedAt,
      history: { commits: history },
      graph: { nodes: [node('a.ts', 'ui'), node('b.ts', 'domain'), node('x.ts', 'domain')] },
    })
    const finding = onlyFinding(result, 'change-coupling')
    expect(finding).toMatchObject({
      detectionObject: 'a.ts <-> b.ts',
      inputBasis: ['commit-history', 'dependency-graph'],
      files: ['a.ts', 'b.ts'],
      commits: ['c01', 'c02', 'c03', 'c04'],
      firstSeen: commitDay(0),
      lastSeen: commitDay(3),
      evidence: {
        fileA: 'a.ts',
        fileB: 'b.ts',
        coChangeCount: 4,
        jaccard: 1,
        dependencyPath: false,
      },
    })

    const directDependency = detectArchitectureRisks({
      observedAt,
      history: { commits: history },
      graph: {
        nodes: [node('a.ts', 'ui', ['b.ts']), node('b.ts', 'domain'), node('x.ts', 'domain')],
      },
    })
    expect(findingsOf(directDependency, 'change-coupling')).toEqual([])

    const transitiveDependency = detectArchitectureRisks({
      observedAt,
      history: { commits: history },
      graph: {
        nodes: [
          node('a.ts', 'ui', ['m.ts']),
          node('m.ts', 'runtime', ['b.ts']),
          node('b.ts', 'domain'),
          node('x.ts', 'domain'),
        ],
      },
    })
    expect(findingsOf(transitiveDependency, 'change-coupling')).toEqual([])
  })

  it('Change Coupling 阈值边缘：3 次共变不触发；Jaccard=4/7 不触发；Jaccard=0.6 恰好触发', () => {
    const threeCoChanges = detectArchitectureRisks({
      observedAt,
      history: {
        commits: commits([
          ['a.ts', 'b.ts'],
          ['a.ts', 'b.ts'],
          ['a.ts', 'b.ts'],
          ['x.ts'],
          ['y.ts'],
        ]),
      },
      graph: {
        nodes: [
          node('a.ts', 'ui'),
          node('b.ts', 'domain'),
          node('x.ts', 'domain'),
          node('y.ts', 'domain'),
        ],
      },
    })
    expect(findingsOf(threeCoChanges, 'change-coupling')).toEqual([])

    const lowJaccard = detectArchitectureRisks({
      observedAt,
      history: {
        commits: commits([
          ['a.ts', 'b.ts'],
          ['a.ts', 'b.ts'],
          ['a.ts', 'b.ts'],
          ['a.ts', 'b.ts'],
          ['a.ts', 'x.ts'],
          ['a.ts', 'x.ts'],
          ['a.ts', 'x.ts'],
        ]),
      },
      graph: { nodes: [node('a.ts', 'ui'), node('b.ts', 'domain'), node('x.ts', 'domain')] },
    })
    expect(findingsOf(lowJaccard, 'change-coupling')).toEqual([])

    const boundary = detectArchitectureRisks({
      observedAt,
      history: {
        commits: commits([
          ['a.ts', 'b.ts'],
          ['a.ts', 'b.ts'],
          ['a.ts', 'b.ts'],
          ['a.ts', 'b.ts'],
          ['a.ts', 'b.ts'],
          ['a.ts', 'b.ts'],
          ['a.ts', 'x.ts'],
          ['a.ts', 'x.ts'],
          ['a.ts', 'x.ts'],
          ['a.ts', 'x.ts'],
        ]),
      },
      graph: { nodes: [node('a.ts', 'ui'), node('b.ts', 'domain'), node('x.ts', 'domain')] },
    })
    const finding = onlyFinding(boundary, 'change-coupling')
    expect(finding.evidence).toMatchObject({ coChangeCount: 6, jaccard: 0.6 })
  })

  it('Change Coupling 对未知图节点给出排除项；缺依赖图时整类不评估', () => {
    const unknownNode = detectArchitectureRisks({
      observedAt,
      history: {
        commits: commits([
          ['a.ts', 'b.ts'],
          ['a.ts', 'b.ts'],
          ['a.ts', 'b.ts'],
          ['a.ts', 'b.ts'],
          ['x.ts'],
        ]),
      },
      graph: { nodes: [node('a.ts', 'ui'), node('x.ts', 'domain')] },
    })
    expect(findingsOf(unknownNode, 'change-coupling')).toEqual([])
    expect(unknownNode.exclusions).toContainEqual({
      kind: 'change-coupling',
      object: 'a.ts <-> b.ts',
      reason: 'unknown-graph-node',
    })
    expect(assessmentOf(unknownNode, 'change-coupling').evaluated).toBe(true)

    const noGraph = detectArchitectureRisks({
      observedAt,
      history: {
        commits: commits([
          ['a.ts', 'b.ts'],
          ['a.ts', 'b.ts'],
          ['a.ts', 'b.ts'],
          ['a.ts', 'b.ts'],
          ['x.ts'],
        ]),
      },
    })
    expect(assessmentOf(noGraph, 'change-coupling').evaluated).toBe(false)
    expect(assessmentOf(noGraph, 'change-coupling').reason).toContain('依赖图')
  })

  it('Unstable Dependency 边界：稳定源 I=0.25 依赖不稳定目标 I=0.75 恰好触发', () => {
    const nodes = [
      node('s.ts', 'domain', ['t.ts']),
      node('a1.ts', 'ui', ['s.ts']),
      node('a2.ts', 'ui', ['s.ts']),
      node('a3.ts', 'ui', ['s.ts']),
      node('t.ts', 'domain', ['b1.ts', 'b2.ts', 'b3.ts']),
      node('b1.ts', 'data'),
      node('b2.ts', 'data'),
      node('b3.ts', 'data'),
    ]
    const result = detectArchitectureRisks({ observedAt, graph: { nodes } })
    const finding = onlyFinding(result, 'unstable-dependency')
    expect(finding).toMatchObject({
      detectionObject: 's.ts -> t.ts',
      inputBasis: ['dependency-graph'],
      files: ['s.ts', 't.ts'],
      evidence: {
        from: 's.ts',
        to: 't.ts',
        fromInstability: 0.25,
        toInstability: 0.75,
        fromFanIn: 3,
        fromFanOut: 1,
        toFanIn: 1,
        toFanOut: 3,
      },
    })
    expect(finding.thresholds).toEqual({
      unstableDependencySourceMax: 0.25,
      unstableDependencyTargetMin: 0.75,
    })
  })

  it('Unstable Dependency 反例：源 I=1/3 不满足稳定条件；孤立节点图测得 0', () => {
    const nodes = [
      node('s.ts', 'domain', ['t.ts']),
      node('a1.ts', 'ui', ['s.ts']),
      node('a2.ts', 'ui', ['s.ts']),
      node('t.ts', 'domain', ['b1.ts', 'b2.ts', 'b3.ts']),
      node('b1.ts', 'data'),
      node('b2.ts', 'data'),
      node('b3.ts', 'data'),
    ]
    const result = detectArchitectureRisks({ observedAt, graph: { nodes } })
    expect(findingsOf(result, 'unstable-dependency')).toEqual([])
    expect(assessmentOf(result, 'unstable-dependency').evaluated).toBe(true)
    expect(assessmentOf(result, 'unstable-dependency').active).toBe(0)

    const isolated = detectArchitectureRisks({
      observedAt,
      graph: { nodes: [node('a.ts', 'ui'), node('b.ts', 'domain')] },
    })
    expect(isolated.status).toBe('measured')
    expect(findingsOf(isolated, 'unstable-dependency')).toEqual([])
    expect(assessmentOf(isolated, 'unstable-dependency').active).toBe(0)
  })
})

describe('高频变更公共模块与证据型风险', () => {
  const sharedGraph = (dependents: number) => {
    const callers = Array.from({ length: dependents }, (_, index) => `caller-${index}.ts`)
    return {
      nodes: [
        node('shared.ts', 'domain'),
        ...callers.map((path) => node(path, 'runtime', ['shared.ts'])),
      ],
    }
  }

  it('High-churn Shared Module 边界：fanIn=5、变更 5 次、churn=200 恰好触发', () => {
    const history = {
      commits: commits([['shared.ts'], ['shared.ts'], ['shared.ts'], ['shared.ts'], ['shared.ts']]),
    }
    const result = detectArchitectureRisks({
      observedAt,
      graph: sharedGraph(5),
      files: [file('shared.ts', { churn: 200, layer: 'domain' })],
      history,
    })
    const finding = onlyFinding(result, 'high-churn-shared-module')
    expect(finding).toMatchObject({
      detectionObject: 'shared.ts',
      files: ['shared.ts'],
      commits: ['c01', 'c02', 'c03', 'c04', 'c05'],
      firstSeen: commitDay(0),
      lastSeen: commitDay(4),
      evidence: {
        fanIn: 5,
        changeCount: 5,
        churn: 200,
        changeCountSource: 'history',
      },
    })
    expect(finding.thresholds).toEqual({
      highChurnSharedFanIn: 5,
      highChurnSharedCommits: 5,
      highChurnSharedLines: 200,
    })
  })

  it('High-churn Shared Module 反例：fanIn 4、churn 199 或窗口内仅 4 次变更不触发', () => {
    const fiveCommits = commits([
      ['shared.ts'],
      ['shared.ts'],
      ['shared.ts'],
      ['shared.ts'],
      ['shared.ts'],
    ])
    const lowFanIn = detectArchitectureRisks({
      observedAt,
      graph: sharedGraph(4),
      files: [file('shared.ts', { churn: 200 })],
      history: { commits: fiveCommits },
    })
    expect(findingsOf(lowFanIn, 'high-churn-shared-module')).toEqual([])

    const lowChurn = detectArchitectureRisks({
      observedAt,
      graph: sharedGraph(5),
      files: [file('shared.ts', { churn: 199 })],
      history: { commits: fiveCommits },
    })
    expect(findingsOf(lowChurn, 'high-churn-shared-module')).toEqual([])

    const lowFrequency = detectArchitectureRisks({
      observedAt,
      graph: sharedGraph(5),
      files: [file('shared.ts', { churn: 200 })],
      history: {
        commits: commits([
          ['shared.ts'],
          ['shared.ts'],
          ['shared.ts'],
          ['shared.ts'],
          ['other.ts'],
        ]),
      },
    })
    expect(findingsOf(lowFrequency, 'high-churn-shared-module')).toEqual([])
  })

  it('High-churn Shared Module 在无历史时回退到文件事实的 changeCount 并标明来源', () => {
    const result = detectArchitectureRisks({
      observedAt,
      graph: sharedGraph(5),
      files: [file('shared.ts', { churn: 200, changeCount: 5 })],
    })
    const finding = onlyFinding(result, 'high-churn-shared-module')
    expect(finding.evidence).toMatchObject({
      fanIn: 5,
      changeCount: 5,
      churn: 200,
      changeCountSource: 'file-fact',
    })
    expect(finding.commits).toEqual([])
    expect(finding.firstSeen).toBe(observedAt)
  })
})

describe('证据型风险：错误处理、重复规则、状态机、协调器与职责扩散', () => {
  it('Scattered Error Handling：3 文件 4 处触发；2 文件或 3 处不触发', () => {
    const result = detectArchitectureRisks({
      observedAt,
      errorHandling: [
        {
          concern: 'verification-timeout',
          files: ['c.ts', 'a.ts', 'b.ts'],
          sites: 4,
          functions: [{ file: 'a.ts', name: 'handleTimeout', line: 12 }],
          commits: ['c01'],
        },
        { concern: 'too-few-files', files: ['a.ts', 'b.ts'], sites: 10 },
        { concern: 'too-few-sites', files: ['a.ts', 'b.ts', 'c.ts'], sites: 3 },
      ],
    })
    const finding = onlyFinding(result, 'scattered-error-handling')
    expect(finding).toMatchObject({
      detectionObject: 'verification-timeout',
      files: ['a.ts', 'b.ts', 'c.ts'],
      functions: [{ file: 'a.ts', name: 'handleTimeout', line: 12 }],
      commits: ['c01'],
      evidence: {
        concern: 'verification-timeout',
        files: ['a.ts', 'b.ts', 'c.ts'],
        sites: 4,
      },
    })
    expect(finding.thresholds).toEqual({
      scatteredErrorHandlingFiles: 3,
      scatteredErrorHandlingSites: 4,
    })
  })

  it('Duplicated Business Rule：2 文件且 similarity=0.8 边界触发；同文件、0.79 或未给相似度时的处理', () => {
    const result = detectArchitectureRisks({
      observedAt,
      duplicatedRules: [
        {
          rule: 'timeout-budget',
          locations: [
            { file: 'b.ts', function: 'compute', line: 20 },
            { file: 'a.ts', function: 'budget', line: 10 },
          ],
          similarity: 0.8,
          evidenceSource: 'token-similarity',
          commits: ['c02', 'c01'],
        },
        {
          rule: 'single-file-copy',
          locations: [{ file: 'a.ts' }, { file: 'a.ts' }],
        },
        {
          rule: 'below-similarity',
          locations: [{ file: 'a.ts' }, { file: 'b.ts' }],
          similarity: 0.79,
        },
        { rule: 'no-similarity', locations: [{ file: 'a.ts' }, { file: 'b.ts' }] },
      ],
    })
    const findings = findingsOf(result, 'duplicated-business-rule')
    expect(findings.map((finding) => finding.detectionObject)).toEqual([
      'no-similarity',
      'timeout-budget',
    ])
    const finding = findings[1]
    if (finding === undefined) throw new Error('missing duplicated rule finding')
    expect(finding).toMatchObject({
      files: ['a.ts', 'b.ts'],
      functions: [
        { file: 'a.ts', name: 'budget', line: 10 },
        { file: 'b.ts', name: 'compute', line: 20 },
      ],
      commits: ['c01', 'c02'],
      evidence: {
        rule: 'timeout-budget',
        files: ['a.ts', 'b.ts'],
        similarity: 0.8,
        evidenceSource: 'token-similarity',
      },
    })
  })

  it('Growing State Machine：4,4,6 非降且增长 2、终值 6 边界触发；非单调或终值不足不触发', () => {
    const result = detectArchitectureRisks({
      observedAt,
      stateMachines: [
        {
          machine: 'verification-state',
          file: 'src/verify.ts',
          function: 'nextState',
          observations: [
            { at: commitDay(2), branchCount: 6, commit: 'c03' },
            { at: commitDay(0), branchCount: 4, commit: 'c01' },
            { at: commitDay(1), branchCount: 4, commit: 'c02' },
          ],
        },
        {
          machine: 'non-monotonic',
          observations: [
            { at: commitDay(0), branchCount: 6 },
            { at: commitDay(1), branchCount: 5 },
            { at: commitDay(2), branchCount: 6 },
          ],
        },
        {
          machine: 'small-growth',
          observations: [
            { at: commitDay(0), branchCount: 4 },
            { at: commitDay(1), branchCount: 5 },
          ],
        },
        {
          machine: 'too-small',
          observations: [
            { at: commitDay(0), branchCount: 4 },
            { at: commitDay(1), branchCount: 5 },
            { at: commitDay(2), branchCount: 5 },
          ],
        },
      ],
    })
    const finding = onlyFinding(result, 'growing-state-machine')
    expect(finding).toMatchObject({
      detectionObject: 'verification-state',
      files: ['src/verify.ts'],
      functions: [{ file: 'src/verify.ts', name: 'nextState', line: null }],
      commits: ['c01', 'c02', 'c03'],
      firstSeen: commitDay(0),
      lastSeen: commitDay(2),
      evidence: {
        machine: 'verification-state',
        firstBranchCount: 4,
        lastBranchCount: 6,
        growth: 2,
      },
    })
    expect(finding.thresholds).toEqual({
      stateMachineMinObservations: 2,
      stateMachineGrowthDelta: 2,
      stateMachineMinBranches: 6,
    })
  })

  it('Growing State Machine 单观测点记为排除项；仅此类证据时整类不评估', () => {
    const result = detectArchitectureRisks({
      observedAt,
      stateMachines: [
        { machine: 'one-point', observations: [{ at: commitDay(0), branchCount: 6 }] },
      ],
    })
    expect(assessmentOf(result, 'growing-state-machine').evaluated).toBe(false)
    expect(result.exclusions).toContainEqual({
      kind: 'growing-state-machine',
      object: 'one-point',
      reason: '观测点不足: 1 < 2',
    })
    expect(result.status).toBe('insufficient-samples')
  })

  it('Coordinator：职责 3→5 增长 2 边界触发；增长 1 或终值 4 不触发', () => {
    const result = detectArchitectureRisks({
      observedAt,
      coordinators: [
        {
          coordinator: 'src/coordinator.ts',
          observations: [
            { at: commitDay(2), responsibilities: ['e', 'a', 'b', 'c', 'd'], commit: 'c03' },
            { at: commitDay(0), responsibilities: ['a', 'b', 'c'], commit: 'c01' },
            { at: commitDay(1), responsibilities: ['a', 'b', 'c', 'd'], commit: 'c02' },
          ],
        },
        {
          coordinator: 'src/stable.ts',
          observations: [
            { at: commitDay(0), responsibilities: ['a', 'b', 'c'] },
            { at: commitDay(1), responsibilities: ['a', 'b', 'c', 'd'] },
          ],
        },
      ],
    })
    const finding = onlyFinding(result, 'coordinator-absorbing-responsibilities')
    expect(finding).toMatchObject({
      detectionObject: 'src/coordinator.ts',
      files: ['src/coordinator.ts'],
      commits: ['c01', 'c02', 'c03'],
      firstSeen: commitDay(0),
      lastSeen: commitDay(2),
      evidence: {
        coordinator: 'src/coordinator.ts',
        firstResponsibilityCount: 3,
        lastResponsibilityCount: 5,
        growth: 2,
        addedResponsibilities: ['d', 'e'],
      },
    })
    expect(finding.thresholds).toEqual({
      coordinatorMinObservations: 2,
      coordinatorGrowthDelta: 2,
      coordinatorMinResponsibilities: 5,
    })
  })

  it('Cross-component Responsibility Spread：3 组件边界触发；2 组件不触发', () => {
    const result = detectArchitectureRisks({
      observedAt,
      responsibilitySpreads: [
        {
          responsibility: 'verification',
          components: ['runtime', 'domain', 'records'],
          files: ['src/runtime/a.ts', 'src/domain/b.ts', 'src/records/c.ts'],
          commits: ['c01'],
        },
        { responsibility: 'logging', components: ['runtime', 'domain'] },
      ],
    })
    const finding = onlyFinding(result, 'cross-component-responsibility-spread')
    expect(finding).toMatchObject({
      detectionObject: 'verification',
      files: ['src/domain/b.ts', 'src/records/c.ts', 'src/runtime/a.ts'],
      commits: ['c01'],
      evidence: {
        responsibility: 'verification',
        components: ['domain', 'records', 'runtime'],
        files: ['src/domain/b.ts', 'src/records/c.ts', 'src/runtime/a.ts'],
      },
    })
    expect(finding.thresholds).toEqual({ responsibilitySpreadComponents: 3 })
  })
})

describe('风险生命周期与确定性', () => {
  it('new → persisting → resolved → reappeared → resolved，并保持 firstSeen 与持续计数', () => {
    const at1 = '2026-02-01T00:00:00.000Z'
    const at2 = '2026-02-02T00:00:00.000Z'
    const at3 = '2026-02-03T00:00:00.000Z'
    const at4 = '2026-02-04T00:00:00.000Z'
    const at5 = '2026-02-05T00:00:00.000Z'
    const at6 = '2026-02-06T00:00:00.000Z'

    const first = detectArchitectureRisks({ observedAt: at1, files: [highGodModule] })
    expectLifecycle(onlyFinding(first, 'god-module'), {
      status: 'new',
      sustainedCommitCount: 1,
      firstSeen: at1,
      lastSeen: at1,
      observedAt: at1,
    })

    const second = detectArchitectureRisks({
      observedAt: at2,
      files: [highGodModule],
      previousFindings: previousOf(first),
    })
    expectLifecycle(onlyFinding(second, 'god-module'), {
      status: 'persisting',
      sustainedCommitCount: 2,
      firstSeen: at1,
      lastSeen: at2,
      observedAt: at2,
    })
    expect(second.summary.persisting).toBe(1)

    const third = detectArchitectureRisks({
      observedAt: at3,
      files: [lowGodModule],
      previousFindings: previousOf(second),
    })
    expect(third.findings).toEqual([])
    expect(third.resolved).toHaveLength(1)
    expectLifecycle(third.resolved[0], {
      status: 'resolved',
      sustainedCommitCount: 2,
      firstSeen: at1,
      lastSeen: at2,
      observedAt: at3,
    })
    expect(third.summary).toMatchObject({ active: 0, resolved: 1, newlyResolved: 1 })

    const fourth = detectArchitectureRisks({
      observedAt: at4,
      files: [highGodModule],
      previousFindings: previousOf(third),
    })
    expectLifecycle(onlyFinding(fourth, 'god-module'), {
      status: 'reappeared',
      sustainedCommitCount: 1,
      firstSeen: at1,
      lastSeen: at4,
      observedAt: at4,
    })
    expect(fourth.resolved).toEqual([])
    expect(fourth.summary).toMatchObject({ reappeared: 1, newlyResolved: 0 })

    const fifth = detectArchitectureRisks({
      observedAt: at5,
      files: [lowGodModule],
      previousFindings: previousOf(fourth),
    })
    expect(fifth.summary.newlyResolved).toBe(1)
    expect(fifth.resolved[0]?.status).toBe('resolved')

    const sixth = detectArchitectureRisks({
      observedAt: at6,
      files: [lowGodModule],
      previousFindings: previousOf(fifth),
    })
    expect(sixth.resolved).toHaveLength(1)
    expect(sixth.resolved[0]?.status).toBe('resolved')
    expect(sixth.summary).toMatchObject({ newlyResolved: 0, resolved: 1 })
  })

  it('未评估类别的前次发现进入 unobserved，不被误判为已消除', () => {
    const first = detectArchitectureRisks({ observedAt, files: [highGodModule] })
    const result = detectArchitectureRisks({
      observedAt,
      errorHandling: [],
      previousFindings: previousOf(first),
    })
    expect(result.findings).toEqual([])
    expect(result.resolved).toEqual([])
    expect(result.unobserved).toHaveLength(1)
    expect(result.unobserved[0]?.id).toBe('god-module::src/big.ts')
    expect(result.unobserved[0]?.status).toBe('new')
    expect(result.summary.unobserved).toBe(1)
    expect(result.summary.resolved).toBe(0)
    expect(result.summary.evaluatedKinds).toBe(1)
  })

  it('输入顺序无关：打乱文件、函数、图节点、依赖与证据数组后结果完全一致，发现按目录顺序排序', () => {
    const input: ArchitectureRiskInput = {
      observedAt,
      files: [
        file('big.ts', {
          sloc: 800,
          cyclomaticTotal: 120,
          functions: [{ name: 'mega', sloc: 10, cyclomaticComplexity: 15 }],
        }),
        file('shared.ts', { churn: 200, changeCount: 5 }),
        file('a.ts'),
        file('b.ts'),
        file('c.ts'),
      ],
      graph: {
        nodes: [
          node('big.ts', 'ui', ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts']),
          node('a.ts', 'domain'),
          node('b.ts', 'domain'),
          node('c.ts', 'domain'),
          node('d.ts', 'domain'),
          node('e.ts', 'domain'),
          node('shared.ts', 'domain'),
        ],
      },
      errorHandling: [
        { concern: 'timeout', files: ['a.ts', 'b.ts', 'c.ts'], sites: 4 },
        { concern: 'retry', files: ['a.ts', 'b.ts', 'c.ts'], sites: 5 },
      ],
      duplicatedRules: [
        {
          rule: 'rule-b',
          locations: [{ file: 'b.ts' }, { file: 'a.ts' }],
          similarity: 0.9,
        },
        { rule: 'rule-a', locations: [{ file: 'a.ts' }, { file: 'c.ts' }] },
      ],
      stateMachines: [
        {
          machine: 'machine-b',
          observations: [
            { at: commitDay(0), branchCount: 4 },
            { at: commitDay(1), branchCount: 6 },
          ],
        },
        {
          machine: 'machine-a',
          observations: [
            { at: commitDay(0), branchCount: 4 },
            { at: commitDay(1), branchCount: 6 },
          ],
        },
      ],
      coordinators: [
        {
          coordinator: 'coord.ts',
          observations: [
            { at: commitDay(0), responsibilities: ['a', 'b', 'c'] },
            { at: commitDay(1), responsibilities: ['a', 'b', 'c', 'd', 'e'] },
          ],
        },
      ],
      responsibilitySpreads: [
        { responsibility: 'cap-b', components: ['a', 'b', 'c'] },
        { responsibility: 'cap-a', components: ['a', 'b', 'c'] },
      ],
    }
    const first = detectArchitectureRisks(input)
    const shuffled: ArchitectureRiskInput = {
      ...input,
      files: [...(input.files ?? [])].reverse(),
      graph: {
        nodes: [...(input.graph?.nodes ?? [])]
          .reverse()
          .map((item) => ({ ...item, dependsOn: [...item.dependsOn].reverse() })),
      },
      errorHandling: [...(input.errorHandling ?? [])].reverse(),
      duplicatedRules: [...(input.duplicatedRules ?? [])].reverse().map((rule) => ({
        ...rule,
        locations: [...rule.locations].reverse(),
      })),
      stateMachines: [...(input.stateMachines ?? [])].reverse().map((machine) => ({
        ...machine,
        observations: [...machine.observations].reverse(),
      })),
      coordinators: [...(input.coordinators ?? [])].reverse(),
      responsibilitySpreads: [...(input.responsibilitySpreads ?? [])].reverse(),
    }
    const second = detectArchitectureRisks(shuffled)
    expect(JSON.stringify(second)).toBe(JSON.stringify(first))
    expect(first.findings.map((finding) => finding.kind)).toEqual([
      'god-module',
      'hub-like-dependency',
      'god-function',
      'scattered-error-handling',
      'scattered-error-handling',
      'duplicated-business-rule',
      'duplicated-business-rule',
      'growing-state-machine',
      'growing-state-machine',
      'coordinator-absorbing-responsibilities',
      'cross-component-responsibility-spread',
      'cross-component-responsibility-spread',
    ])
    expect(first.summary.active).toBe(12)
    expect(first.summary.new).toBe(12)
    const withinKind = first.findings
      .filter((finding) => finding.kind === 'scattered-error-handling')
      .map((finding) => finding.detectionObject)
    expect(withinKind).toEqual(['retry', 'timeout'])
  })

  it('同一依赖图、不同内部复杂度：风险只随复杂度变化，依赖类发现不变', () => {
    const graph = {
      nodes: [
        node('hub.ts', 'ui', ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts']),
        node('a.ts', 'domain'),
        node('b.ts', 'domain'),
        node('c.ts', 'domain'),
        node('d.ts', 'domain'),
        node('e.ts', 'domain'),
      ],
    }
    const simple = detectArchitectureRisks({
      observedAt,
      graph,
      files: [file('hub.ts', { sloc: 100, cyclomaticTotal: 10 })],
    })
    const complex = detectArchitectureRisks({
      observedAt,
      graph,
      files: [file('hub.ts', { sloc: 800, cyclomaticTotal: 120 })],
    })
    expect(findingsOf(simple, 'god-module')).toEqual([])
    expect(findingsOf(complex, 'god-module')).toHaveLength(1)
    expect(findingsOf(simple, 'hub-like-dependency')).toHaveLength(1)
    expect(findingsOf(complex, 'hub-like-dependency')).toHaveLength(1)
    expect(simple.sample.graphEdges).toBe(complex.sample.graphEdges)
  })

  it('引入公共枢纽：线性依赖不触发 Hub-like，星形枢纽触发', () => {
    const linear = detectArchitectureRisks({
      observedAt,
      graph: {
        nodes: [
          node('a.ts', 'ui', ['b.ts']),
          node('b.ts', 'runtime', ['c.ts']),
          node('c.ts', 'domain'),
        ],
      },
    })
    expect(findingsOf(linear, 'hub-like-dependency')).toEqual([])
    const star = detectArchitectureRisks({
      observedAt,
      graph: {
        nodes: [
          node('a.ts', 'ui', ['b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts']),
          node('b.ts', 'domain'),
          node('c.ts', 'domain'),
          node('d.ts', 'domain'),
          node('e.ts', 'domain'),
          node('f.ts', 'domain'),
        ],
      },
    })
    expect(findingsOf(star, 'hub-like-dependency')).toHaveLength(1)
  })
})

describe('同秒观测：只按已核实的顺序判断增长', () => {
  it('uses explicit order for same-second state machines and coordinators even when the SHA order is reversed', () => {
    const at = commitDay(0)
    const parentSha = 'f'.repeat(40)
    const childSha = '0'.repeat(40)
    const result = detectArchitectureRisks({
      observedAt,
      stateMachines: [
        {
          machine: 'same-second-state',
          file: 'src/verify.ts',
          observations: [
            { at, branchCount: 6, commit: childSha, order: 1 },
            { at, branchCount: 4, commit: parentSha, order: 0 },
          ],
        },
      ],
      coordinators: [
        {
          coordinator: 'src/coordinator.ts',
          observations: [
            { at, responsibilities: ['a', 'b', 'c', 'd', 'e'], commit: childSha, order: 1 },
            { at, responsibilities: ['a', 'b', 'c'], commit: parentSha, order: 0 },
          ],
        },
      ],
    })
    const state = onlyFinding(result, 'growing-state-machine')
    expect(state).toMatchObject({
      detectionObject: 'same-second-state',
      commits: [parentSha, childSha],
      firstSeen: at,
      lastSeen: at,
      evidence: { firstBranchCount: 4, lastBranchCount: 6, growth: 2 },
    })
    const coordinator = onlyFinding(result, 'coordinator-absorbing-responsibilities')
    expect(coordinator).toMatchObject({
      detectionObject: 'src/coordinator.ts',
      commits: [parentSha, childSha],
    })
    expect(assessmentOf(result, 'growing-state-machine').evaluated).toBe(true)
    expect(assessmentOf(result, 'coordinator-absorbing-responsibilities').evaluated).toBe(true)
  })

  it('keeps same-second observations without a verified order unknown instead of guessing from SHA or branch count', () => {
    const at = commitDay(0)
    const result = detectArchitectureRisks({
      observedAt,
      stateMachines: [
        {
          machine: 'same-second-unknown',
          observations: [
            { at, branchCount: 6, commit: '0'.repeat(40) },
            { at, branchCount: 4, commit: 'f'.repeat(40) },
          ],
        },
      ],
      coordinators: [
        {
          coordinator: 'src/coordinator.ts',
          observations: [
            { at, responsibilities: ['a', 'b', 'c', 'd', 'e'], commit: '0'.repeat(40) },
            { at, responsibilities: ['a', 'b', 'c'], commit: 'f'.repeat(40) },
          ],
        },
      ],
    })
    expect(assessmentOf(result, 'growing-state-machine').evaluated).toBe(false)
    expect(assessmentOf(result, 'coordinator-absorbing-responsibilities').evaluated).toBe(false)
    expect(result.exclusions).toContainEqual({
      kind: 'growing-state-machine',
      object: 'same-second-unknown',
      reason: '观测顺序无法核实',
    })
    expect(result.exclusions).toContainEqual({
      kind: 'coordinator-absorbing-responsibilities',
      object: 'src/coordinator.ts',
      reason: '观测顺序无法核实',
    })
  })

  it('rejects contradictory orders: duplicated order values, duplicated commits and partial ordering', () => {
    const at = commitDay(0)
    const result = detectArchitectureRisks({
      observedAt,
      stateMachines: [
        {
          machine: 'duplicated-order',
          observations: [
            { at, branchCount: 4, commit: 'f'.repeat(40), order: 0 },
            { at, branchCount: 6, commit: '0'.repeat(40), order: 0 },
          ],
        },
        {
          machine: 'duplicated-commit',
          observations: [
            { at, branchCount: 4, commit: 'f'.repeat(40), order: 0 },
            { at, branchCount: 6, commit: 'f'.repeat(40), order: 1 },
          ],
        },
        {
          machine: 'partial-order',
          observations: [
            { at, branchCount: 4, commit: 'f'.repeat(40), order: 0 },
            { at, branchCount: 6, commit: '0'.repeat(40) },
          ],
        },
      ],
    })
    expect(assessmentOf(result, 'growing-state-machine').evaluated).toBe(false)
    expect(result.exclusions.filter((item) => item.kind === 'growing-state-machine')).toHaveLength(
      3,
    )
  })
})

describe('异常父提交与重复提交：不可核实的观测顺序保持未知', () => {
  it('rejects duplicated non-empty commits in time-ordered observations instead of counting growth', () => {
    const at = commitDay(0)
    const later = commitDay(1)
    const sha = 'c'.repeat(40)
    const result = detectArchitectureRisks({
      observedAt,
      stateMachines: [
        {
          machine: 'duplicated-commit-time-ordered',
          observations: [
            { at, branchCount: 4, commit: sha },
            { at: later, branchCount: 6, commit: sha },
          ],
        },
      ],
      coordinators: [
        {
          coordinator: 'src/coordinator.ts',
          observations: [
            { at, responsibilities: ['a', 'b', 'c'], commit: sha },
            { at: later, responsibilities: ['a', 'b', 'c', 'd', 'e'], commit: sha },
          ],
        },
      ],
    })
    expect(result.findings).toEqual([])
    expect(assessmentOf(result, 'growing-state-machine').evaluated).toBe(false)
    expect(assessmentOf(result, 'coordinator-absorbing-responsibilities').evaluated).toBe(false)
    expect(result.exclusions).toContainEqual({
      kind: 'growing-state-machine',
      object: 'duplicated-commit-time-ordered',
      reason: '观测顺序无法核实',
    })
    expect(result.exclusions).toContainEqual({
      kind: 'coordinator-absorbing-responsibilities',
      object: 'src/coordinator.ts',
      reason: '观测顺序无法核实',
    })
  })

  it('keeps historical observations without commit identity time-ordered when timestamps differ', () => {
    const result = detectArchitectureRisks({
      observedAt,
      stateMachines: [
        {
          machine: 'legacy-without-commit',
          observations: [
            { at: commitDay(1), branchCount: 6 },
            { at: commitDay(0), branchCount: 4 },
          ],
        },
      ],
    })
    const finding = onlyFinding(result, 'growing-state-machine')
    expect(finding.commits).toEqual([])
    expect(finding.evidence).toMatchObject({
      firstBranchCount: 4,
      lastBranchCount: 6,
      growth: 2,
    })
    expect(assessmentOf(result, 'growing-state-machine').evaluated).toBe(true)
  })
})
