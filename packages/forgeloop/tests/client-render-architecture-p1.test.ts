import { beforeAll, describe, expect, it } from 'vitest'

import { ArchitectureObservations } from '../src/client/parts/architecture-observations'
import { ArchitectureP1Section } from '../src/client/parts/architecture-p1'
import {
  ArchitectureHistory,
  architectureEn,
  architectureZh,
} from '../src/client/parts/architecture-history'
import { ReliabilityPane } from '../src/client/parts/part-apply-03'

interface ElementNode {
  type: string | ((props: Record<string, unknown>) => unknown)
  props: Record<string, unknown>
  children: unknown[]
}

type ChangeHandler = (event: { currentTarget: { value: string } }) => void

const stateQueue: unknown[] = []
let stateWrites: unknown[][] = []
let setterIndex = 0

const fakeReact = {
  createElement(
    type: ElementNode['type'],
    props: Record<string, unknown> | null,
    ...children: unknown[]
  ): ElementNode {
    return { type, props: props ?? {}, children }
  },
  useState(initial: unknown): [unknown, (value: unknown) => void] {
    const index = setterIndex
    setterIndex += 1
    const value = stateQueue.length > 0 ? stateQueue.shift() : initial
    const setter = (next: unknown): void => {
      stateWrites[index] = [...(stateWrites[index] ?? []), next]
    }
    return [value, setter]
  },
  useEffect: () => undefined,
  useCallback: (callback: unknown) => callback,
  useRef: (initial: unknown) => ({ current: initial }),
  useMemo: (factory: () => unknown) => factory(),
}

beforeAll(async () => {
  Object.assign(globalThis, {
    window: {
      __ModuleLoader__: {
        load(options: { factory: (require: (name: string) => unknown) => unknown }) {
          options.factory((name) => {
            if (name === 'react') return fakeReact
            throw new Error(`客户端模块只允许 require('react')，收到 ${name}`)
          })
        },
      },
    },
  })
  await import('../src/client/parts/zzzz-register.ts')
})

function translatorFor(language: 0 | 1): Translator {
  const dictionary: Record<string, string> = language === 0 ? architectureZh : architectureEn
  return (key, params) => {
    let value = dictionary[key] ?? key
    if (params !== undefined) {
      for (const [name, replacement] of Object.entries(params)) {
        value = value.split('{' + name + '}').join(String(replacement))
      }
    }
    return value
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isElement(node: unknown): node is ElementNode {
  return (
    typeof node === 'object' &&
    node !== null &&
    'type' in node &&
    'props' in node &&
    'children' in node
  )
}

function childNodes(node: ElementNode): unknown[] {
  if (typeof node.type === 'function') {
    return [node.type({ ...node.props, children: node.children })]
  }
  return node.children
}

function walk(node: unknown, found: ElementNode[]): void {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, found)
    return
  }
  if (!isElement(node)) return
  found.push(node)
  for (const child of childNodes(node)) walk(child, found)
}

function elementsOf(node: unknown): ElementNode[] {
  const found: ElementNode[] = []
  walk(node, found)
  return found
}

function textOf(node: unknown): string {
  if (Array.isArray(node)) return node.map((child) => textOf(child)).join(' ')
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (!isElement(node)) return ''
  if (typeof node.type === 'function') return textOf(childNodes(node)[0])
  return node.children.map((child) => textOf(child)).join(' ')
}

function propText(element: ElementNode, name: string): string {
  const value = element.props[name]
  if (typeof value === 'string') return value
  if (typeof value === 'boolean') return String(value)
  return ''
}

function byAttr(node: unknown, name: string, value?: string): ElementNode[] {
  return elementsOf(node).filter((element) => {
    const current = element.props[name]
    if (current === undefined) return false
    return value === undefined || current === value
  })
}

function oneByAttr(node: unknown, name: string, value?: string): ElementNode {
  const found = byAttr(node, name, value).at(0)
  if (found === undefined)
    throw new Error(`missing ${name}${value === undefined ? '' : '=' + value}`)
  return found
}

function isChangeHandler(value: unknown): value is ChangeHandler {
  return typeof value === 'function'
}

function selectChange(select: ElementNode): ChangeHandler {
  const handler = select.props['onChange']
  if (!isChangeHandler(handler)) throw new Error('select has no onChange handler')
  return handler
}

function renderSection(
  view: ReliabilityContract.ArchitectureP1View,
  options: { readonly language?: 0 | 1; readonly windowKey?: string } = {},
): ElementNode {
  stateQueue.length = 0
  if (options.windowKey !== undefined) stateQueue.push(options.windowKey)
  stateWrites = []
  setterIndex = 0
  const rendered: unknown = ArchitectureP1Section({
    t: translatorFor(options.language ?? 0),
    view,
  })
  if (!isElement(rendered)) throw new Error('expected the P1 section to render an element')
  return rendered
}

const P1_HEAD = '983143d2fe5c21d0fddb4f62b3c9438b8e882867'
const P1_PREV = '615d801318d97f3046345ad8a457508c5b424232'
const P1_OLD = '6ad67e1a37fb865d0d13217564f885cc5ad00ec0'
const P1_AT = '2026-12-22T03:33:41.000Z'
const TOP_FILE = 'packages/forgeloop/src/runtime/advance-pipeline.ts'
const REPO_FILE = 'packages/forgeloop/src/records/repository.ts'
const DOMAIN_FILE = 'packages/forgeloop/src/domain/architecture-risks.ts'
const ENTRY_FILE = 'packages/forgeloop/src/client/parts/architecture-history.ts'

type SeriesPoint = ReliabilityContract.ArchitectureP1SeriesPoint
type FileRow = ReliabilityContract.ArchitectureP1FileRow
type FunctionRow = ReliabilityContract.ArchitectureP1FunctionRow
type RiskRow = ReliabilityContract.ArchitectureP1RiskRow
type WindowView = ReliabilityContract.ArchitectureP1WindowView
type SemanticView = ReliabilityContract.ArchitectureP1SemanticView

function seriesPoint(overrides: Partial<SeriesPoint> = {}): SeriesPoint {
  return {
    commit: P1_OLD,
    committedAt: P1_AT,
    moduleCount: 12,
    fileCount: 12,
    functionCount: 100,
    sloc: 900,
    cyclomaticSum: 480,
    cognitiveSum: 280,
    highComplexityCount: 6,
    highCognitiveCount: 4,
    hugeFunctionCount: 1,
    maxNestingDepth: 4,
    decouplingScore: 0.7,
    riskActive: 3,
    riskNew: 1,
    ...overrides,
  }
}

function fileRow(overrides: Partial<FileRow> = {}): FileRow {
  return {
    path: 'packages/forgeloop/src/example.ts',
    layer: 'domain',
    sloc: 10,
    functionCount: 1,
    classCount: 0,
    interfaceCount: 0,
    typeAliasCount: 0,
    publicExports: 1,
    cyclomaticSum: 1,
    cyclomaticMedian: 1,
    cyclomaticP90: 1,
    cyclomaticP95: 1,
    cyclomaticMax: 1,
    cognitiveSum: 0,
    cognitiveMedian: 0,
    cognitiveP90: 0,
    cognitiveP95: 0,
    cognitiveMax: 0,
    maxNestingDepth: 0,
    hugeFunctionCount: 0,
    hugeFunctionRatio: 0,
    highComplexityCount: 0,
    highComplexityRatio: 0,
    highCognitiveCount: 0,
    highCognitiveRatio: 0,
    fanIn: 0,
    fanOut: 0,
    transitiveImpactedFiles: 0,
    ...overrides,
  }
}

function functionRow(overrides: Partial<FunctionRow> = {}): FunctionRow {
  return {
    path: TOP_FILE,
    ordinal: 0,
    name: 'advanceRequirement',
    kind: 'function',
    async: false,
    startLine: 120,
    endLine: 210,
    sloc: 90,
    parameterCount: 3,
    cyclomatic: 18,
    cognitive: 22,
    conditionalBranches: 12,
    maxNesting: 4,
    returnPaths: 5,
    tryCatch: 2,
    directCalls: 14,
    stateMutations: 3,
    huge: true,
    highComplexity: true,
    highCognitive: true,
    ...overrides,
  }
}

function riskRow(overrides: Partial<RiskRow> = {}): RiskRow {
  return {
    id: 'god-module::' + TOP_FILE,
    kind: 'god-module',
    detectionObject: TOP_FILE,
    status: 'new',
    classification: 'candidate-risk',
    confidence: { min: 0.4, max: 0.7 },
    condition:
      'sloc >= godModuleSloc && (cyclomaticTotal >= godModuleCyclomatic || functionCount >= godModuleFunctions)',
    evidence: { sloc: 1235, cyclomaticTotal: 231, functionCount: 86, layer: 'runtime' },
    falsePositiveReasons: ['生成代码或数据表导致规模虚高', '稳定门面或注册表刻意大而全'],
    files: [TOP_FILE],
    functions: [],
    commits: [],
    firstSeen: '2026-12-16T07:09:54.000Z',
    lastSeen: P1_AT,
    sustainedCommitCount: 12,
    ...overrides,
  }
}

function windowView(key: string, overrides: Partial<WindowView> = {}): WindowView {
  return {
    key,
    label: key,
    status: 'measured',
    selectedCommitCount: 0,
    effectiveProductionCommitCount: 0,
    modifiedProductionFileCount: 0,
    totalEffectiveChangeCount: 0,
    missingReasons: [],
    changeBreakdown: null,
    intersections: null,
    topFiles: [],
    coChanges: [],
    ...overrides,
  }
}

function makeSemantic(overrides: Partial<SemanticView> = {}): SemanticView {
  return {
    counts: {
      confirmedFormal: 2,
      ruleDeclared: 1,
      gitHistoryCandidates: 2,
      sourceInferenceCandidates: 1,
      stale: 0,
      unconfirmed: 1,
      testCoverage: 4,
      formal: 3,
      candidates: 3,
    },
    formalSummary: {
      componentsPerCapability: {
        value: 0.5,
        numerator: 1,
        denominator: 2,
        state: 'measured',
        reason: null,
      },
      productionFilesPerCapability: {
        value: 2,
        numerator: 4,
        denominator: 2,
        state: 'measured',
        reason: null,
      },
      capabilitiesPerComponent: {
        value: null,
        numerator: null,
        denominator: null,
        state: 'missing',
        reason: 'no-applicable-samples',
      },
      implementationLocationsPerRule: {
        value: null,
        numerator: null,
        denominator: null,
        state: 'missing',
        reason: 'no-applicable-samples',
      },
      rulesPerFile: {
        value: null,
        numerator: null,
        denominator: null,
        state: 'missing',
        reason: 'no-applicable-samples',
      },
      capabilitySemanticCohesion: {
        value: null,
        numerator: null,
        denominator: null,
        state: 'missing',
        reason: 'no-applicable-samples',
      },
      responsibilityConcentration: {
        value: null,
        numerator: null,
        denominator: null,
        state: 'missing',
        reason: 'no-applicable-samples',
      },
      responsibilitySpread: {
        value: null,
        numerator: null,
        denominator: null,
        state: 'missing',
        reason: 'no-applicable-samples',
      },
      unmappedProductionFileRatio: {
        value: null,
        numerator: null,
        denominator: null,
        state: 'missing',
        reason: 'no-applicable-samples',
      },
      requirementsWithoutImplementationReferenceRatio: {
        value: null,
        numerator: null,
        denominator: null,
        state: 'missing',
        reason: 'no-applicable-samples',
      },
      ruleTestCoverageRatio: {
        value: null,
        numerator: null,
        denominator: null,
        state: 'missing',
        reason: 'no-applicable-samples',
      },
    },
    exploratorySummary: null,
    gaps: {
      requirementsWithoutImplementationReference: 2,
      rulesWithoutTestCoverage: 1,
      rulesWithoutImplementation: 3,
      staleMappingIds: 0,
      unconfirmedMappingIds: 1,
      unmappedProductionFiles: 12,
    },
    diagnostics: ['library entry req-x has no confirmed version'],
    taskImpactSummary: null,
    ...overrides,
  }
}

function makeView(
  overrides: Partial<ReliabilityContract.ArchitectureP1View> = {},
): ReliabilityContract.ArchitectureP1View {
  return {
    head: P1_HEAD,
    generatedAt: P1_AT,
    algorithmVersion: 'architecture-p1-v1',
    algorithms: null,
    layerOrder: ['entry', 'runtime', 'config', 'agents', 'records', 'domain'],
    timingsMs: null,
    counts: null,
    series: [
      seriesPoint({
        commit: P1_OLD,
        committedAt: '2026-12-22T02:23:29.000Z',
        functionCount: 85,
        sloc: 850,
        cyclomaticSum: 450,
        cognitiveSum: 260,
        highComplexityCount: 5,
        maxNestingDepth: 4,
        decouplingScore: null,
        riskActive: null,
        riskNew: null,
      }),
      seriesPoint({
        commit: P1_PREV,
        committedAt: '2026-12-22T03:20:39.000Z',
        functionCount: 90,
      }),
      seriesPoint({
        commit: P1_HEAD,
        committedAt: P1_AT,
        functionCount: 100,
        sloc: 1000,
        cyclomaticSum: 500,
        cognitiveSum: 300,
        highComplexityCount: 8,
        maxNestingDepth: 5,
        decouplingScore: 0.75,
        riskActive: 4,
        riskNew: 2,
      }),
    ],
    complexity: makeComplexity(),
    decoupling: makeDecoupling(),
    riskSummary: makeRiskSummary(),
    files: makeFiles(),
    functions: makeFunctions(),
    risks: makeRisks(),
    riskTotal: 4,
    windows: makeWindows(),
    propagation: makePropagation(),
    semantic: makeSemantic(),
    ...overrides,
  }
}

function makeComplexity() {
  return {
    algorithm: 'typescript-ast-complexity-v1',
    thresholds: { highCyclomatic: 10, highCognitive: 15, hugeFunctionSloc: 60 },
    fileCount: 4,
    functionCount: 100,
    sloc: 1000,
    cyclomatic: { count: 100, sum: 500, max: 30, p90: 9, p95: 12, median: 3, min: 1, mean: 5 },
    cognitive: { count: 100, sum: 300, max: 25, p90: 8, p95: 10, median: 2, min: 0, mean: 3 },
    maxNestingDepth: 5,
    highComplexity: { count: 8, ratio: 0.08, threshold: 10 },
    highCognitive: { count: 5, ratio: 0.05, threshold: 15 },
    hugeFunctions: { count: 2, ratio: 0.02, threshold: 60 },
    concentration: { gini: 0.42, topFileShare: 0.18, topDecileShare: 0.55 },
    growth: { added: 120, removed: 20, net: 100, growthRate: 0.2 },
    layers: [
      {
        layer: 'entry',
        fileCount: 1,
        functionCount: 5,
        sloc: 60,
        cyclomatic: { sum: 60, max: 12 },
        cognitive: { sum: 40 },
        maxNestingDepth: 2,
        highComplexity: { count: 0, ratio: 0 },
        hugeFunctions: { count: 0, ratio: 0 },
      },
      {
        layer: 'runtime',
        fileCount: 1,
        functionCount: 12,
        sloc: 420,
        cyclomatic: { sum: 210, max: 30 },
        cognitive: { sum: 160 },
        maxNestingDepth: 5,
        highComplexity: { count: 4, ratio: 0.3333 },
        hugeFunctions: { count: 1, ratio: 0.0833 },
      },
      {
        layer: 'records',
        fileCount: 1,
        functionCount: 9,
        sloc: 260,
        cyclomatic: { sum: 150, max: 22 },
        cognitive: { sum: 90 },
        maxNestingDepth: 4,
        highComplexity: { count: 3, ratio: 0.3333 },
        hugeFunctions: { count: 1, ratio: 0.1111 },
      },
      {
        layer: 'domain',
        fileCount: 1,
        functionCount: 6,
        sloc: 180,
        cyclomatic: { sum: 95, max: 18 },
        cognitive: { sum: 70 },
        maxNestingDepth: 3,
        highComplexity: { count: 1, ratio: 0.1667 },
        hugeFunctions: { count: 0, ratio: 0 },
      },
    ],
  }
}

function makeDecoupling() {
  return {
    algorithm: {
      id: 'forgeloop-structural-partition-decoupling',
      shortName: 'FL-LSPDI',
      version: '1.0.0',
      name: 'ForgeLoop Layered-SCC Structural Partition Decoupling Index',
      variant: 'independent structural partition variant; not standard Decoupling Level (DL)',
    },
    layerOrder: ['entry', 'runtime', 'config', 'agents', 'records', 'domain'],
    status: 'measured',
    reasons: [],
    score: 0.75,
    penalty: 0.25,
    components: {
      boundaryCrossingShare: 0.5,
      upwardLayerShare: 0.1,
      cyclicFileShare: 0,
      boundaryPenalty: 0.25,
      upwardPenalty: 0.03,
      cyclicPenalty: 0,
    },
    counts: {
      files: 12,
      edges: 40,
      internalEdges: 20,
      crossModuleEdges: 20,
      upwardEdges: 4,
      cyclicFiles: 0,
      modules: 2,
      layerBlocks: 2,
      unlayeredModules: 0,
      sccs: 12,
      unresolvedDependencies: 0,
      unrankedLayerFiles: 0,
      layerConflictSccs: 0,
    },
    modules: [
      {
        id: 'entry',
        kind: 'layer-block',
        layers: ['entry'],
        files: [ENTRY_FILE],
        internalEdges: 8,
        outgoingEdges: 12,
        incomingEdges: 0,
        upwardOutgoingEdges: 0,
        cyclicFiles: 0,
        boundaryPenalty: 0.25,
        upwardPenalty: 0.03,
        cyclicPenalty: 0,
        penaltyContribution: 0.04,
        scoreContribution: 0.46,
        penaltyShare: 0.16,
      },
      {
        id: 'domain',
        kind: 'layer-block',
        layers: ['domain'],
        files: [DOMAIN_FILE],
        internalEdges: 4,
        outgoingEdges: 3,
        incomingEdges: 3,
        upwardOutgoingEdges: 0,
        cyclicFiles: 0,
        boundaryPenalty: 0.21,
        upwardPenalty: 0,
        cyclicPenalty: 0,
        penaltyContribution: 0.21,
        scoreContribution: 0.29,
        penaltyShare: 0.84,
      },
    ],
    assignments: [],
    change: null,
  }
}

function makeRiskSummary() {
  return {
    status: 'measured',
    summary: {
      active: 3,
      new: 1,
      persisting: 1,
      reappeared: 1,
      resolved: 1,
      newlyResolved: 1,
      unobserved: 0,
      evaluatedKinds: 8,
      notEvaluatedKinds: 5,
      totalKinds: 13,
    },
    kinds: { 'god-module': 1, 'god-function': 1, 'shotgun-surgery': 1, 'change-coupling': 1 },
    statuses: { new: 1, persisting: 1, resolved: 1, reappeared: 1 },
    assessments: [
      { kind: 'god-module', evaluated: true, active: 1, reason: null },
      {
        kind: 'scattered-error-handling',
        evaluated: false,
        active: null,
        reason: '未提供错误处理证据',
      },
      {
        kind: 'duplicated-business-rule',
        evaluated: false,
        active: null,
        reason: '未提供业务规则重复证据',
      },
    ],
  }
}

function makeFiles() {
  return [
    fileRow({
      path: TOP_FILE,
      layer: 'runtime',
      sloc: 420,
      functionCount: 12,
      cyclomaticSum: 210,
      cyclomaticMax: 30,
      cognitiveSum: 160,
      highComplexityCount: 4,
      fanIn: 3,
      fanOut: 9,
      transitiveImpactedFiles: 12,
    }),
    fileRow({
      path: REPO_FILE,
      layer: 'records',
      sloc: 260,
      functionCount: 9,
      cyclomaticSum: 150,
      cyclomaticMax: 22,
      cognitiveSum: 90,
      highComplexityCount: 3,
      fanIn: 7,
      fanOut: 5,
      transitiveImpactedFiles: 20,
    }),
    fileRow({
      path: DOMAIN_FILE,
      layer: 'domain',
      sloc: 180,
      functionCount: 6,
      cyclomaticSum: 95,
      cyclomaticMax: 18,
      cognitiveSum: 70,
      highComplexityCount: 1,
      fanIn: 2,
      fanOut: 2,
      transitiveImpactedFiles: 4,
    }),
    fileRow({
      path: ENTRY_FILE,
      layer: 'entry',
      sloc: 60,
      functionCount: 5,
      cyclomaticSum: 60,
      cyclomaticMax: 12,
      cognitiveSum: 40,
      highComplexityCount: 0,
      fanIn: 1,
      fanOut: 3,
      transitiveImpactedFiles: 2,
    }),
  ]
}

function makeFunctions() {
  return [
    functionRow(),
    functionRow({
      ordinal: 1,
      name: 'pickNextTask',
      kind: 'method',
      startLine: 240,
      endLine: 280,
      sloc: 40,
      parameterCount: 2,
      cyclomatic: 9,
      cognitive: 8,
      conditionalBranches: 5,
      maxNesting: 2,
      returnPaths: 3,
      tryCatch: 1,
      directCalls: 6,
      stateMutations: 1,
      huge: false,
      highComplexity: false,
      highCognitive: false,
    }),
    functionRow({
      path: REPO_FILE,
      ordinal: 0,
      name: 'recordDecision',
      kind: 'arrow',
      startLine: 80,
      endLine: 110,
      sloc: 30,
      parameterCount: 1,
      cyclomatic: 7,
      cognitive: 6,
      conditionalBranches: 3,
      maxNesting: 1,
      returnPaths: 2,
      tryCatch: 0,
      directCalls: 4,
      stateMutations: 2,
      huge: false,
      highComplexity: false,
      highCognitive: false,
    }),
  ]
}

function makeRisks() {
  return [
    riskRow(),
    riskRow({
      id: 'god-function::' + TOP_FILE + '::advanceRequirement',
      kind: 'god-function',
      detectionObject: TOP_FILE + '::advanceRequirement',
      status: 'persisting',
      confidence: { min: 0.45, max: 0.75 },
      condition: 'sloc >= godFunctionSloc && cyclomaticComplexity >= godFunctionCyclomatic',
      evidence: {
        file: TOP_FILE,
        functionName: 'advanceRequirement',
        line: 120,
        sloc: 90,
        cyclomaticComplexity: 18,
        cognitiveComplexity: 22,
        maxNestingDepth: 4,
      },
      falsePositiveReasons: ['复杂状态机或解析器天然分支多'],
      functions: [{ file: TOP_FILE, name: 'advanceRequirement', line: 120 }],
      commits: [P1_HEAD, P1_PREV],
      firstSeen: '2026-12-20T08:00:00.000Z',
      sustainedCommitCount: 3,
    }),
    riskRow({
      id: 'shotgun-surgery::domain',
      kind: 'shotgun-surgery',
      detectionObject: 'packages/forgeloop/src/domain',
      status: 'resolved',
      confidence: { min: 0.35, max: 0.65 },
      condition: 'qualifyingCommitCount >= 3',
      evidence: { qualifyingCommitCount: 2 },
      falsePositiveReasons: ['跨层重构'],
      files: [DOMAIN_FILE],
      commits: [P1_OLD],
      firstSeen: '2026-12-18T08:00:00.000Z',
      lastSeen: '2026-12-21T08:00:00.000Z',
      sustainedCommitCount: 0,
    }),
    riskRow({
      id: 'change-coupling::advance-pipeline::repository',
      kind: 'change-coupling',
      detectionObject: TOP_FILE + ' ↔ ' + REPO_FILE,
      status: 'reappeared',
      confidence: { min: 0.3, max: 0.6 },
      condition: 'coChangeCount >= 2 && jaccard >= 0.5',
      evidence: {
        fileA: TOP_FILE,
        fileB: REPO_FILE,
        coChangeCount: 2,
        jaccard: 0.67,
        dependencyPath: false,
      },
      falsePositiveReasons: ['同一次重构'],
      files: [TOP_FILE, REPO_FILE],
      firstSeen: '2026-12-19T08:00:00.000Z',
      sustainedCommitCount: 2,
    }),
  ]
}

function makeWindows() {
  return [
    windowView('last-10-commits', {
      selectedCommitCount: 10,
      effectiveProductionCommitCount: 10,
      modifiedProductionFileCount: 4,
      totalEffectiveChangeCount: 7,
      missingReasons: ['complexity-baseline-snapshot-missing', 'graph-baseline-snapshot-missing'],
      changeBreakdown: {
        production: { changeCount: 7, commitCount: 10, fileCount: 4, added: 30, removed: 5 },
        formattingOnly: null,
        excluded: { test: { changeCount: 9, commitCount: 4, fileCount: 5 } },
        operations: { add: { changeCount: 3 } },
        note: '',
      },
      topFiles: [
        {
          rank: 1,
          path: ENTRY_FILE,
          modificationFrequency: 3,
          codeChurn: 88,
          complexityGrowth: null,
          transitiveImpactGrowth: null,
          coChangeCount: 1,
          highFrequency: true,
          highComplexity: false,
          highPropagation: false,
          highFrequencyHighComplexity: false,
          highFrequencyHighPropagation: false,
          addedInWindow: false,
          deletedAtEnd: false,
        },
      ],
    }),
    windowView('last-30-commits', {
      selectedCommitCount: 30,
      effectiveProductionCommitCount: 25,
      modifiedProductionFileCount: 12,
      totalEffectiveChangeCount: 20,
    }),
    windowView('last-90-commits', {
      selectedCommitCount: 90,
      effectiveProductionCommitCount: 52,
      modifiedProductionFileCount: 38,
      totalEffectiveChangeCount: 53,
      changeBreakdown: {
        production: { changeCount: 53, commitCount: 52, fileCount: 38, added: 500, removed: 100 },
        formattingOnly: { changeCount: 2, commitCount: 2, fileCount: 2, added: 4, removed: 4 },
        excluded: {
          test: { changeCount: 23, commitCount: 10, fileCount: 21 },
          build: { changeCount: 4, commitCount: 2, fileCount: 3 },
          docs: { changeCount: 1, commitCount: 1, fileCount: 1 },
        },
        operations: {
          add: { changeCount: 16 },
          modify: { changeCount: 30 },
          delete: { changeCount: 2 },
        },
        note: 'production 只统计有效生产源码变更；多文件提交在每个文件上各计一次。',
      },
      intersections: {
        highFrequencyHighComplexity: [TOP_FILE],
        highFrequencyHighPropagation: [TOP_FILE],
      },
      topFiles: [
        {
          rank: 1,
          path: TOP_FILE,
          modificationFrequency: 11,
          codeChurn: 420,
          complexityGrowth: 63,
          transitiveImpactGrowth: 5,
          coChangeCount: 7,
          highFrequency: true,
          highComplexity: true,
          highPropagation: true,
          highFrequencyHighComplexity: true,
          highFrequencyHighPropagation: true,
          addedInWindow: false,
          deletedAtEnd: false,
        },
        {
          rank: 2,
          path: REPO_FILE,
          modificationFrequency: 6,
          codeChurn: 180,
          complexityGrowth: null,
          transitiveImpactGrowth: null,
          coChangeCount: 4,
          highFrequency: true,
          highComplexity: false,
          highPropagation: false,
          highFrequencyHighComplexity: false,
          highFrequencyHighPropagation: false,
          addedInWindow: true,
          deletedAtEnd: false,
        },
      ],
      coChanges: [
        {
          left: TOP_FILE,
          right: REPO_FILE,
          coChangeCount: 5,
          conditionalProbabilityLeftGivenRight: 0.83,
          conditionalProbabilityRightGivenLeft: 0.71,
          jaccard: 0.5,
          support: 0.25,
          crossComponent: true,
        },
        {
          left: TOP_FILE,
          right: DOMAIN_FILE,
          coChangeCount: 2,
          conditionalProbabilityLeftGivenRight: 0.4,
          conditionalProbabilityRightGivenLeft: 0.3,
          jaccard: 0.2,
          support: 0.1,
          crossComponent: false,
        },
      ],
    }),
    windowView('last-7-days', {
      selectedCommitCount: 7,
      effectiveProductionCommitCount: 6,
      modifiedProductionFileCount: 3,
      totalEffectiveChangeCount: 5,
    }),
    windowView('last-30-days', {
      selectedCommitCount: 30,
      effectiveProductionCommitCount: 20,
      modifiedProductionFileCount: 10,
      totalEffectiveChangeCount: 14,
    }),
    windowView('last-90-days', {
      selectedCommitCount: 90,
      effectiveProductionCommitCount: 52,
      modifiedProductionFileCount: 38,
      totalEffectiveChangeCount: 53,
    }),
    windowView('range:' + P1_OLD + '..' + P1_HEAD, {
      selectedCommitCount: 3,
      effectiveProductionCommitCount: 3,
      modifiedProductionFileCount: 2,
      totalEffectiveChangeCount: 4,
    }),
  ]
}

function makePropagation() {
  const highestExposure = {
    rank: 1,
    path: TOP_FILE,
    modificationFrequency: 11,
    weight: 0.21153846153846154,
    normalizedWeight: 0.088,
    impactedFileCount: 113,
    exposure: 23.903846153846153,
    highFrequency: true,
    highImpact: true,
    highFrequencyHighImpact: true,
    commitShas: [P1_HEAD],
    impactedFiles: [],
    businessCriticality: null,
  }
  return {
    windowKey: 'last-90-commits',
    status: 'measured',
    effectiveProductionCommitCount: 52,
    weightSum: 2.4038461538461537,
    normalizedWeightSum: 1.0000000000000004,
    totalExposure: 94.0576923076923,
    weightedAverageImpact: 39.12800000000001,
    normalizedWeightedPropagationCost: 0.16509704641350215,
    graph: { snapshotCommit: P1_HEAD, complete: true, moduleCount: 238, uncoveredFileCount: 0 },
    missingReasons: [],
    topExposure: [
      highestExposure,
      {
        rank: 2,
        path: REPO_FILE,
        modificationFrequency: 6,
        weight: 0.11538461538461539,
        normalizedWeight: 0.048,
        impactedFileCount: 20,
        exposure: 2.3076923076923075,
        highFrequency: true,
        highImpact: false,
        highFrequencyHighImpact: false,
        commitShas: [],
        impactedFiles: [],
        businessCriticality: null,
      },
    ],
    topHighFrequencyHighImpact: [highestExposure],
  }
}

function historyPoint(): ReliabilityContract.ArchitectureCommitPoint {
  return {
    commit: P1_HEAD,
    committedAt: P1_AT,
    policySha256: 'a'.repeat(64),
    checkerSha256: 'b'.repeat(64),
    measurementSha256: 'c'.repeat(64),
    metrics: { modules: 10, dependencyEdges: 20, crossLayerEdges: 2, crossLayerRatio: 0.1 },
    fitnessFunctions: [],
    observations: { propagationCost: 0.2 },
  }
}

function renderHistory(
  options: {
    readonly view?: ReliabilityContract.ArchitectureP1View | undefined
    readonly language?: 0 | 1
    readonly onEvaluate?: (commit: string) => Promise<void>
  } = {},
): ElementNode {
  stateQueue.length = 0
  stateWrites = []
  setterIndex = 0
  const rendered: unknown = ArchitectureHistory({
    t: translatorFor(options.language ?? 0),
    points: [historyPoint()],
    architectureP1: options.view,
    onEvaluate: options.onEvaluate,
  })
  if (!isElement(rendered)) throw new Error('expected architecture history to render an element')
  return rendered
}

describe('architecture P1 local complexity and responsibility', () => {
  it('renders both new dimensions and the local comparison with baseline deltas', () => {
    const node = renderSection(makeView())
    const text = textOf(node)
    expect(text).toContain('局部复杂度与职责')
    expect(text).toContain('演进成本与治理效果')
    expect(
      byAttr(node, 'data-architecture-dimension').map(
        (el) => el.props['data-architecture-dimension'],
      ),
    ).toEqual(['local-complexity', 'evolution-cost'])

    const sloc = oneByAttr(node, 'data-p1-metric', 'sloc')
    expect(textOf(sloc)).toContain('总 SLOC')
    expect(textOf(sloc)).toContain('1000')
    expect(textOf(sloc)).toContain('900')
    expect(textOf(sloc)).toContain('+100')

    const ratio = oneByAttr(node, 'data-p1-metric', 'highComplexityRatio')
    expect(textOf(ratio)).toContain('8.00%')
    expect(textOf(ratio)).toContain('6.67%')
    expect(textOf(ratio)).toContain('+1.33 pp')

    const gini = oneByAttr(node, 'data-p1-metric', 'gini')
    expect(textOf(gini)).toContain('0.420')
    expect(
      elementsOf(gini)
        .filter((el) => el.type === 'td')
        .map(textOf),
    ).toEqual(['0.420', '—', '—'])

    const decoupling = oneByAttr(node, 'data-p1-metric', 'decouplingScore')
    expect(textOf(decoupling)).toContain('0.7500')
    expect(textOf(decoupling)).toContain('0.7000')
    expect(textOf(decoupling)).toContain('+0.0500')

    expect(text).toContain('算法推导的结构分区变体，非标准 DL')
    expect(text).toContain('基线与变化相对上一个序列点')
    expect(text).toContain('Gini 来自当前复杂度快照')
    const comparison = oneByAttr(node, 'data-p1-comparison')
    const codes = elementsOf(comparison).filter((el) => el.type === 'code')
    expect(codes.map((el) => propText(el, 'title'))).toEqual([P1_HEAD, P1_PREV])
    expect(codes.map((el) => textOf(el))).toEqual(['983143d2', '615d8013'])
  })

  it('renders the per-commit trend with 8-char commits and full SHA titles', () => {
    const node = renderSection(makeView())
    const trend = oneByAttr(node, 'data-p1-trend')
    expect(trend.type).toBe('details')
    const headRow = oneByAttr(trend, 'data-p1-series-commit', P1_HEAD)
    const headText = textOf(headRow)
    expect(headText).toContain('500')
    expect(headText).toContain('0.7500')
    expect(headText).toContain('4')
    expect(headText).toContain('2')
    const headCode = elementsOf(headRow).find((el) => el.type === 'code')
    expect(headCode).toBeDefined()
    expect(propText(headCode ?? headRow, 'title')).toBe(P1_HEAD)
    expect(textOf(headCode)).toBe('983143d2')
    const oldRow = oneByAttr(trend, 'data-p1-series-commit', P1_OLD)
    expect(textOf(oldRow)).toContain('—')
    expect(textOf(trend)).toContain('3 个提交')
    expect(textOf(trend)).toContain(new Date(P1_AT).toLocaleString())
  })

  it('renders layer distribution and the top files table with function drill-down', () => {
    const node = renderSection(makeView())
    const layers = byAttr(node, 'data-p1-layer').map((el) => el.props['data-p1-layer'])
    expect(layers).toEqual(['entry', 'runtime', 'records', 'domain'])
    const runtime = oneByAttr(node, 'data-p1-layer', 'runtime')
    const runtimeText = textOf(runtime)
    expect(runtimeText).toContain('runtime')
    expect(runtimeText).toContain('420')
    expect(runtimeText).toContain('210')
    expect(runtimeText).toContain('30')
    expect(runtimeText).toContain('33.33%')
    expect(runtimeText).toContain('160')
    expect(runtimeText).toContain('1 / 8.33%')

    const files = byAttr(node, 'data-p1-file').map((el) => el.props['data-p1-file'])
    expect(files).toEqual([TOP_FILE, REPO_FILE, DOMAIN_FILE, ENTRY_FILE])
    const topFile = oneByAttr(node, 'data-p1-file', TOP_FILE)
    const topText = textOf(topFile)
    for (const expected of [
      TOP_FILE,
      'runtime',
      '420',
      '12',
      '210',
      '30',
      '160',
      '4',
      '3',
      '9',
      '12',
    ])
      expect(topText).toContain(expected)

    const details = oneByAttr(node, 'data-p1-functions', TOP_FILE)
    expect(details.type).toBe('details')
    const detailsText = textOf(details)
    expect(detailsText).toContain('函数明细（2）')
    expect(detailsText).toContain('advanceRequirement')
    expect(detailsText).toContain('function')
    expect(detailsText).toContain('120')
    expect(detailsText).toContain('90')
    expect(detailsText).toContain('18')
    expect(detailsText).toContain('22')
    expect(detailsText).toContain('12')
    expect(detailsText).toContain('14')
    expect(detailsText).toContain('pickNextTask')
    expect(detailsText).toContain('method')
    expect(detailsText).toContain('240')
    expect(detailsText).toContain('状态写入')
    const fnRows = byAttr(details, 'data-p1-function')
    expect(fnRows.map((el) => el.props['data-p1-function'])).toEqual([
      'advanceRequirement',
      'pickNextTask',
    ])
    expect(byAttr(node, 'data-p1-functions', DOMAIN_FILE)).toHaveLength(0)
    expect(textOf(oneByAttr(node, 'data-p1-file', DOMAIN_FILE))).toContain('domain')
    expect(textOf(node)).toContain('该文件未出现在视图提供的函数明细中')
    expect(textOf(node)).not.toContain('全局前 150 个高复杂度函数')
  })

  it('labels risk candidates as candidates and renders evidence, lifecycle and false positives', () => {
    const node = renderSection(makeView())
    const riskSection = oneByAttr(node, 'data-p1-risks')
    expect(textOf(riskSection)).toContain('候选风险 4 条')
    expect(textOf(riskSection)).toContain('不是已确认的架构腐化或违规结论')
    const rows = byAttr(riskSection, 'data-p1-risk')
    expect(rows).toHaveLength(4)
    expect(rows.map((el) => el.props['data-p1-risk-status'])).toEqual([
      'new',
      'persisting',
      'resolved',
      'reappeared',
    ])
    expect(rows.map((el) => el.props['data-p1-risk-classification'])).toEqual([
      'candidate-risk',
      'candidate-risk',
      'candidate-risk',
      'candidate-risk',
    ])
    const first = rows[0]
    if (first === undefined) throw new Error('missing first risk row')
    const firstText = textOf(first)
    expect(firstText).toContain('候选风险')
    expect(firstText).toContain('god-module')
    expect(firstText).toContain('新增')
    expect(firstText).toContain('40%–70%')
    expect(firstText).toContain('sloc >= godModuleSloc')
    expect(firstText).toContain('sloc=1235')
    expect(firstText).toContain('cyclomaticTotal=231')
    expect(firstText).toContain(TOP_FILE)
    expect(firstText).toContain('12')
    expect(firstText).toContain('生成代码或数据表导致规模虚高')
    expect(firstText).not.toContain('已确认')
    expect(textOf(rows[1] ?? first)).toContain('持续')
    expect(textOf(rows[2] ?? first)).toContain('已消除')
    expect(textOf(rows[3] ?? first)).toContain('重现')
    const godFunction = rows[1] ?? first
    expect(textOf(godFunction)).toContain('advanceRequirement')
    expect(textOf(godFunction)).toContain('120')
    expect(textOf(godFunction)).toContain('983143d2')
    const commitCode = elementsOf(godFunction).find(
      (el) => el.type === 'code' && propText(el, 'title') === P1_HEAD,
    )
    expect(commitCode).toBeDefined()
  })

  it('renders FL-LSPDI decoupling contributions, layer order and the non-standard DL note', () => {
    const node = renderSection(makeView())
    const section = oneByAttr(node, 'data-p1-decoupling')
    const text = textOf(section)
    expect(text).toContain('FL-LSPDI 结构解耦')
    expect(text).toContain('算法推导的结构分区变体，非标准 DL')
    expect(text).toContain('分数不可与标准 DL 比较或等同')
    expect(text).toContain('entry → runtime → config → agents → records → domain')
    expect(text).toContain('0.7500')
    expect(text).toContain('0.2500')
    expect(text).toContain('50.00%')
    expect(text).toContain('10.00%')
    expect(text).toContain('文件 12 · 边 40')
    const modules = byAttr(section, 'data-p1-decoupling-module')
    expect(modules.map((el) => el.props['data-p1-decoupling-module'])).toEqual(['entry', 'domain'])
    expect(textOf(modules[0] ?? section)).toContain('0.4600')
    expect(textOf(modules[0] ?? section)).toContain('0.0400')
    expect(textOf(modules[0] ?? section)).toContain('16.00%')
    expect(textOf(modules[1] ?? section)).toContain('0.2900')
    expect(textOf(modules[1] ?? section)).toContain('0.2100')
    expect(textOf(modules[1] ?? section)).toContain('84.00%')
    expect(text).toContain('score = Σ(scoreContribution)')
  })

  it('renders semantic mapping counts, formal readings and gap counts', () => {
    const node = renderSection(makeView())
    const section = oneByAttr(node, 'data-p1-semantic')
    const text = textOf(section)
    expect(byAttr(section, 'data-p1-semantic-no-formal')).toHaveLength(0)
    expect(textOf(oneByAttr(section, 'data-p1-semantic-count', 'formal'))).toContain('正式映射')
    expect(textOf(oneByAttr(section, 'data-p1-semantic-count', 'formal'))).toContain('3')
    expect(textOf(oneByAttr(section, 'data-p1-semantic-count', 'candidates'))).toContain('候选映射')
    expect(textOf(oneByAttr(section, 'data-p1-semantic-count', 'candidates'))).toContain('3')
    expect(textOf(oneByAttr(section, 'data-p1-semantic-count', 'confirmedFormal'))).toContain(
      '已确认正式映射',
    )
    expect(textOf(oneByAttr(section, 'data-p1-semantic-count', 'ruleDeclared'))).toContain(
      '规则直接声明',
    )
    const measured = oneByAttr(section, 'data-p1-semantic-reading', 'componentsPerCapability')
    const measuredText = textOf(measured)
    expect(measuredText).toContain('每能力组件数')
    expect(measuredText).toContain('0.5')
    expect(measuredText).toContain('1 / 2')
    expect(measuredText).toContain('measured')
    const missing = oneByAttr(section, 'data-p1-semantic-reading', 'capabilitiesPerComponent')
    expect(textOf(missing)).toContain('no-applicable-samples')
    expect(textOf(missing)).toContain('— / —')
    expect(textOf(oneByAttr(section, 'data-p1-semantic-gap', 'unmappedProductionFiles'))).toContain(
      '12',
    )
    expect(
      textOf(oneByAttr(section, 'data-p1-semantic-gap', 'rulesWithoutTestCoverage')),
    ).toContain('1')
    expect(text).toContain('library entry req-x has no confirmed version')
  })

  it('shows an explicit note when no formal library mapping declarations exist', () => {
    const semantic = makeSemantic({
      counts: {
        confirmedFormal: 0,
        ruleDeclared: 0,
        gitHistoryCandidates: 2,
        sourceInferenceCandidates: 1,
        stale: 0,
        unconfirmed: 1,
        testCoverage: 0,
        formal: 0,
        candidates: 3,
      },
      formalSummary: null,
    })
    const node = renderSection(makeView({ semantic }))
    const note = oneByAttr(node, 'data-p1-semantic-no-formal')
    const text = textOf(note)
    expect(text).toContain('尚无正式需求库映射声明')
    expect(text).toContain('formal = 0')
    expect(text).toContain('候选映射单独计数')
    expect(textOf(oneByAttr(node, 'data-p1-semantic-count', 'candidates'))).toContain('3')
  })
})

describe('architecture P1 evolution cost and governance', () => {
  it('renders window labels and switches the evolution window through state', () => {
    const node = renderSection(makeView())
    const select = oneByAttr(node, 'data-p1-window')
    expect(select.type).toBe('select')
    expect(select.props['value']).toBe('last-90-commits')
    const options = elementsOf(select)
      .filter((el) => el.type === 'option')
      .map((el) => textOf(el))
    expect(options).toEqual([
      '最近 10 个提交',
      '最近 30 个提交',
      '最近 90 个提交',
      '最近 7 天',
      '最近 30 天',
      '最近 90 天',
      '范围 6ad67e1a..983143d2',
    ])
    expect(
      byAttr(node, 'data-p1-window-panel').map((el) => el.props['data-p1-window-panel']),
    ).toEqual(['last-90-commits'])

    const switched = renderSection(makeView(), { windowKey: 'last-10-commits' })
    const panel = oneByAttr(switched, 'data-p1-window-panel', 'last-10-commits')
    const panelText = textOf(panel)
    expect(panelText).toContain('complexity-baseline-snapshot-missing')
    expect(panelText).toContain('graph-baseline-snapshot-missing')
    expect(panelText).toContain(ENTRY_FILE)
    expect(panelText).toContain('排除 · 测试')
    expect(panelText).toContain('9 / 4 / 5')
    expect(textOf(oneByAttr(panel, 'data-p1-window-stat', 'selectedCommits'))).toContain('10')
    expect(textOf(oneByAttr(panel, 'data-p1-window-stat', 'effectiveCommits'))).toContain('10')
    expect(textOf(oneByAttr(switched, 'data-p1-propagation'))).not.toContain('最近 90 个提交')
    const ten = makeView().propagation
    if (!ten) throw new Error('Missing test propagation')
    const matching = renderSection(
      makeView({
        propagationByWindow: {
          'last-10-commits': {
            ...ten,
            windowKey: 'last-10-commits',
            effectiveProductionCommitCount: 7,
          },
        },
      }),
      { windowKey: 'last-10-commits' },
    )
    expect(textOf(oneByAttr(matching, 'data-p1-propagation'))).toContain('最近 10 个提交')

    const handler = selectChange(select)
    handler({ currentTarget: { value: 'last-30-commits' } })
    expect(stateWrites[0]).toEqual(['last-30-commits'])
  })

  it('renders hotspots, co-change pairs and exclusions', () => {
    const node = renderSection(makeView())
    const hotspots = oneByAttr(node, 'data-p1-hotspots')
    const hotspotRows = byAttr(hotspots, 'data-p1-hotspot')
    expect(hotspotRows.map((el) => el.props['data-p1-hotspot'])).toEqual([TOP_FILE, REPO_FILE])
    const topHotspot = textOf(hotspotRows[0] ?? hotspots)
    expect(topHotspot).toContain('11')
    expect(topHotspot).toContain('420')
    expect(topHotspot).toContain('63')
    expect(topHotspot).toContain('5')
    expect(topHotspot).toContain('7')
    expect(topHotspot).toContain('高频×高复杂')
    expect(topHotspot).toContain('高频×高传播')
    expect(textOf(hotspotRows[1] ?? hotspots)).toContain('窗口内新增')
    expect(textOf(hotspots)).toContain('null 表示缺少对应快照或分母，不等同于 0')

    const coChanges = oneByAttr(node, 'data-p1-cochanges')
    const pair = oneByAttr(coChanges, 'data-p1-cochange', TOP_FILE + '|' + REPO_FILE)
    const pairText = textOf(pair)
    expect(pairText).toContain('5')
    expect(pairText).toContain('83.00%')
    expect(pairText).toContain('71.00%')
    expect(pairText).toContain('50.00%')
    expect(pairText).toContain('25.00%')
    expect(pairText).toContain('跨组件')
    expect(
      textOf(oneByAttr(coChanges, 'data-p1-cochange', TOP_FILE + '|' + DOMAIN_FILE)),
    ).toContain('同组件')

    const exclusions = oneByAttr(node, 'data-p1-exclusions')
    const exclusionText = textOf(exclusions)
    expect(exclusionText).toContain('生产源码变更')
    expect(exclusionText).toContain('53 次变更')
    expect(exclusionText).toContain('52 个提交')
    expect(exclusionText).toContain('38 个文件')
    expect(exclusionText).toContain('+500 / -100')
    expect(exclusionText).toContain('纯格式化变更')
    expect(exclusionText).toContain('排除 · 测试')
    expect(exclusionText).toContain('排除 · 构建脚本')
    expect(exclusionText).toContain('新增 16')
    expect(exclusionText).toContain('修改 30')
    expect(exclusionText).toContain('production 只统计有效生产源码变更')

    const intersections = oneByAttr(node, 'data-p1-intersections')
    expect(textOf(intersections)).toContain('高频 × 高复杂')
    expect(textOf(intersections)).toContain('高频 × 高传播')
  })

  it('renders weighted propagation numbers and high-frequency high-impact files', () => {
    const node = renderSection(makeView())
    const propagation = oneByAttr(node, 'data-p1-propagation')
    const propagationText = textOf(propagation)
    for (const expected of [
      '52',
      '2.4038',
      '1.0000',
      '94.06',
      '39.13',
      '0.1651',
      '983143d2',
      '完整',
    ])
      expect(propagationText).toContain(expected)
    expect(propagationText).toContain('多文件提交')
    expect(propagationText).toContain('ΣW_i 可能大于 1')
    const graphCode = elementsOf(propagation).find(
      (el) => el.type === 'code' && propText(el, 'title') === P1_HEAD,
    )
    expect(graphCode).toBeDefined()
    expect(textOf(graphCode)).toBe('983143d2')
    const exposure = oneByAttr(propagation, 'data-p1-exposure', TOP_FILE)
    const exposureText = textOf(exposure)
    expect(exposureText).toContain('0.2115')
    expect(exposureText).toContain('113')
    expect(exposureText).toContain('23.90')
    expect(exposureText).toContain('高影响')
    expect(exposureText).toContain('高频×高影响')
    const hfhi = oneByAttr(propagation, 'data-p1-hfhi', TOP_FILE)
    expect(textOf(hfhi)).toContain('0.2115')
    expect(textOf(hfhi)).toContain('113')
    expect(textOf(hfhi)).toContain('23.90')
    expect(byAttr(node, 'data-p1-propagation-window-note')).toHaveLength(0)
  })

  it('explains source scope and hides the missing-evidence list when all checks ran', () => {
    const node = renderSection(
      makeView({
        riskSummary: {
          ...makeRiskSummary(),
          evidenceVersion: 'typescript-guards-and-declared-relationships-v1',
          assessments: [
            { kind: 'growing-state-machine', evaluated: true, active: 0, reason: null },
          ],
        },
      }),
    )
    const section = oneByAttr(node, 'data-p1-risk-lifecycle')
    expect(byAttr(section, 'data-p1-risk-assessments')).toHaveLength(0)
    expect(textOf(section)).toContain('静态分支')
    expect(textOf(section)).toContain('已确认')
  })

  it('renders risk lifecycle counts and not-evaluated reasons', () => {
    const node = renderSection(makeView())
    const section = oneByAttr(node, 'data-p1-risk-lifecycle')
    const count = (key: string): string =>
      textOf(oneByAttr(section, 'data-p1-lifecycle-count', key))
    expect(count('active')).toContain('活跃')
    expect(count('active')).toContain('3')
    expect(count('new')).toContain('1')
    expect(count('resolved')).toContain('已消除')
    expect(count('resolved')).toContain('1')
    expect(count('newlyResolved')).toContain('本次消除')
    expect(count('evaluatedKinds')).toContain('8')
    expect(count('notEvaluatedKinds')).toContain('5')
    expect(count('totalKinds')).toContain('13')
    const text = textOf(section)
    expect(text).toContain('god-module × 1')
    expect(text).toContain('新增 × 1')
    expect(text).toContain('已消除 × 1')
    const notEvaluated = oneByAttr(section, 'data-p1-risk-assessment', 'scattered-error-handling')
    expect(textOf(notEvaluated)).toContain('未提供错误处理证据')
  })
})

describe('architecture P1 resilience and locale', () => {
  it('degrades to explicit empty notes when optional P1 data is missing', () => {
    const node = renderSection(
      makeView({
        series: [],
        complexity: null,
        decoupling: null,
        riskSummary: {},
        files: [],
        functions: [],
        risks: [],
        riskTotal: 0,
        windows: [],
        propagation: null,
        semantic: null,
      }),
    )
    const text = textOf(node)
    for (const expected of [
      '暂无逐提交趋势数据。',
      '当前快照未提供层分布。',
      '当前快照未提供文件复杂度。',
      '当前快照没有候选风险。',
      '当前快照未提供解耦模块贡献。',
      '当前报告未提供语义映射结果。',
      '当前报告未提供演进窗口。',
      '当前报告未提供加权传播读数。',
      '当前快照未提供风险生命周期计数。',
    ])
      expect(text).toContain(expected)
    expect(byAttr(node, 'data-p1-window')).toHaveLength(0)
    expect(textOf(oneByAttr(node, 'data-p1-metric', 'sloc'))).toContain('—')
  })

  it('renders English labels for both dimensions', () => {
    const node = renderSection(makeView(), { language: 1 })
    const text = textOf(node)
    expect(text).toContain('Local complexity and responsibility')
    expect(text).toContain('Evolution cost and governance effects')
    expect(text).toContain('Candidate risks')
    expect(text).toContain(
      'FL-LSPDI is an algorithm-derived structural partition variant, not standard Decoupling Level (DL)',
    )
    expect(text).toContain('Last 10 commits')
  })
})

it.each([
  ['observed', '起点已见', 'Present at start'],
  ['incomparable', '不可比', 'Incomparable'],
] as const)('labels historical risk state %s', (status, zh, en) => {
  const view = makeView({ risks: [riskRow({ status })], riskTotal: 1 })
  for (const language of [0, 1] as const) {
    const row = oneByAttr(renderSection(view, { language }), 'data-p1-risk')
    expect(row.props['data-p1-risk-status']).toBe(status)
    expect(textOf(row)).toContain(language === 0 ? zh : en)
  }
})

describe('architecture P1 sparse payloads', () => {
  it('handles a single series point without a baseline and missing ratios', () => {
    const view = makeView({
      series: [
        seriesPoint({
          commit: P1_HEAD,
          committedAt: P1_AT,
          functionCount: 0,
          highComplexityCount: 0,
          decouplingScore: null,
          riskActive: null,
          riskNew: null,
        }),
      ],
      complexity: {
        ...makeComplexity(),
        highComplexity: { count: 0, ratio: null, threshold: 10 },
        concentration: { gini: null },
      },
    })
    const node = renderSection(view)
    expect(textOf(node)).toContain('暂无上一个序列点')
    expect(textOf(oneByAttr(node, 'data-p1-metric', 'highComplexityRatio'))).toContain('—')
    expect(textOf(oneByAttr(node, 'data-p1-metric', 'gini'))).toContain('—')
    const score = textOf(oneByAttr(node, 'data-p1-metric', 'decouplingScore'))
    expect(score).toContain('0.7500')
    expect(score).toContain('—')
    expect(textOf(oneByAttr(node, 'data-p1-trend'))).toContain('—')
  })

  it('handles negative and zero deltas', () => {
    const view = makeView({
      complexity: { ...makeComplexity(), highComplexity: { count: 6, ratio: 0.06, threshold: 10 } },
      series: [
        seriesPoint({
          commit: P1_PREV,
          committedAt: P1_AT,
          functionCount: 100,
          sloc: 900,
          cyclomaticSum: 480,
          cognitiveSum: 280,
          highComplexityCount: 6,
          maxNestingDepth: 4,
          decouplingScore: 0.7,
          riskActive: 3,
          riskNew: 1,
        }),
        seriesPoint({
          commit: P1_HEAD,
          committedAt: P1_AT,
          functionCount: 100,
          sloc: 800,
          cyclomaticSum: 480,
          cognitiveSum: 280,
          highComplexityCount: 6,
          maxNestingDepth: 4,
          decouplingScore: 0.7,
          riskActive: 3,
          riskNew: 1,
        }),
      ],
    })
    const node = renderSection(view)
    expect(textOf(oneByAttr(node, 'data-p1-metric', 'sloc'))).toContain('-100')
    expect(textOf(oneByAttr(node, 'data-p1-metric', 'functions'))).toContain('0')
    expect(textOf(oneByAttr(node, 'data-p1-metric', 'highComplexityRatio'))).toContain('0.00 pp')
    expect(textOf(oneByAttr(node, 'data-p1-metric', 'decouplingScore'))).toContain('0.0000')
  })

  it('renders sparse candidate risks and unknown status labels', () => {
    const risks = [
      riskRow({
        id: 'mystery::x',
        kind: 'mystery-kind',
        status: 'mystery-status',
        evidence: 'plain-string-evidence',
        falsePositiveReasons: [],
        files: [],
        functions: ['freeFunctionRef'],
        commits: [{ sha: P1_HEAD }],
      }),
      riskRow({
        id: 'empty::y',
        status: 'persisting',
        evidence: { nested: { a: 1 } },
        functions: [{ file: '', name: 'noLine', line: null }],
        commits: [{ nope: true }, { sha: '' }],
      }),
      riskRow({ id: 'scalar::z', status: 'new', evidence: 42 }),
    ]
    const node = renderSection(
      makeView({
        risks,
        riskTotal: 10,
        riskSummary: {
          status: 'measured',
          summary: { active: 0 },
          kinds: { alpha: null, beta: null },
          statuses: { persisting: null, resolved: null },
          assessments: [
            { kind: 'god-module', evaluated: true, active: 0, reason: null },
            { kind: 'mystery-kind', evaluated: false, active: null, reason: null },
          ],
        },
      }),
    )
    const section = oneByAttr(node, 'data-p1-risks')
    expect(textOf(section)).toContain('候选风险 10 条')
    expect(textOf(section)).toContain('显示前 3 条（共 10 条）')
    const rows = byAttr(section, 'data-p1-risk')
    const first = textOf(rows[0] ?? section)
    expect(first).toContain('mystery-kind')
    expect(first).toContain('mystery-status')
    expect(first).toContain('plain-string-evidence')
    expect(first).toContain('freeFunctionRef')
    expect(first).toContain('983143d2')
    const second = textOf(rows[1] ?? section)
    expect(second).toContain('noLine')
    expect(second).toContain('nope')
    expect(textOf(rows[2] ?? section)).toContain('42')
    const lifecycle = oneByAttr(node, 'data-p1-risk-lifecycle')
    expect(textOf(lifecycle)).toContain('alpha × —')
    expect(textOf(lifecycle)).toContain('未提供评估原因')
  })

  it('renders sparse decoupling modules and custom semantic readings', () => {
    const view = makeView({
      layerOrder: [],
      files: [
        fileRow({ path: 'a.ts', cyclomaticSum: 5, sloc: 5 }),
        fileRow({ path: 'b.ts', cyclomaticSum: 5, sloc: 6 }),
      ],
      functions: [
        functionRow({ path: 'a.ts', name: 'bFn', cyclomatic: 5, cognitive: 5, startLine: 10 }),
        functionRow({
          path: 'a.ts',
          ordinal: 1,
          name: 'aFn',
          cyclomatic: 5,
          cognitive: 5,
          startLine: 10,
        }),
      ],
      decoupling: {
        status: 'incomplete-graph',
        reasons: ['graph-incomplete'],
        layerOrder: ['entry', 'domain'],
        score: null,
        penalty: null,
        components: {},
        counts: {},
        modules: [
          { id: 'solo', kind: 'unlayered-scc', layers: [], files: null },
          {
            id: 'entry',
            kind: 'layer-block',
            layers: ['entry'],
            files: [],
            scoreContribution: 0.1,
            penaltyContribution: 0.2,
            penaltyShare: 0.3,
          },
        ],
      },
      semantic: makeSemantic({
        counts: { confirmedFormal: 1 },
        formalSummary: {
          componentsPerCapability: {
            value: 0.5,
            numerator: 1,
            denominator: 2,
            state: 'measured',
            reason: null,
          },
          customMetric: { value: 1, numerator: null, denominator: null, state: null, reason: null },
        },
        diagnostics: [],
      }),
    })
    const node = renderSection(view)
    const decoupling = oneByAttr(node, 'data-p1-decoupling')
    const decouplingText = textOf(decoupling)
    expect(decouplingText).toContain('依赖图不完整')
    expect(decouplingText).toContain('graph-incomplete')
    expect(decouplingText).toContain('entry → domain')
    expect(decouplingText).toContain('solo')
    expect(decouplingText).toContain('—')
    expect(textOf(oneByAttr(node, 'data-p1-semantic'))).toContain('customMetric')
    expect(textOf(oneByAttr(node, 'data-p1-semantic-count', 'formal'))).toContain('—')
    expect(textOf(oneByAttr(node, 'data-p1-semantic'))).not.toContain('尚无正式需求库映射声明')
    expect(byAttr(node, 'data-p1-function')).toHaveLength(2)
    expect(byAttr(node, 'data-p1-file').map((el) => el.props['data-p1-file'])).toEqual([
      'a.ts',
      'b.ts',
    ])
  })

  it('renders sparse windows, unknown window keys and incomplete propagation', () => {
    const view = makeView({
      windows: [
        windowView('custom-window', {
          changeBreakdown: null,
          intersections: {
            highFrequencyHighComplexity: [],
            highFrequencyHighPropagation: ['p.ts'],
          },
          topFiles: [
            {
              path: 'x.ts',
              modificationFrequency: 0,
              codeChurn: null,
              complexityGrowth: null,
              transitiveImpactGrowth: null,
              coChangeCount: 0,
            },
            {
              path: 'y.ts',
              highFrequency: false,
              highComplexity: false,
              highPropagation: false,
              highFrequencyHighComplexity: false,
              highFrequencyHighPropagation: false,
              addedInWindow: false,
              deletedAtEnd: false,
            },
          ],
          coChanges: [
            {
              left: 'a',
              right: 'b',
              coChangeCount: 1,
              conditionalProbabilityLeftGivenRight: null,
              conditionalProbabilityRightGivenLeft: null,
              jaccard: null,
              support: null,
              crossComponent: null,
            },
          ],
        }),
      ],
      propagation: {
        windowKey: 'custom-window',
        status: 'partial',
        effectiveProductionCommitCount: null,
        weightSum: null,
        normalizedWeightSum: null,
        totalExposure: null,
        weightedAverageImpact: null,
        normalizedWeightedPropagationCost: null,
        graph: {},
        missingReasons: ['graph-incomplete'],
        topExposure: [{ path: 'z.ts' }],
        topHighFrequencyHighImpact: [],
      },
    })
    const node = renderSection(view, { windowKey: 'custom-window' })
    expect(oneByAttr(node, 'data-p1-window-panel', 'custom-window')).toBeDefined()
    expect(textOf(oneByAttr(node, 'data-p1-window'))).toContain('custom-window')
    const hotspots = oneByAttr(node, 'data-p1-hotspots')
    expect(textOf(oneByAttr(hotspots, 'data-p1-hotspot', 'x.ts'))).toContain('—')
    expect(textOf(oneByAttr(hotspots, 'data-p1-hotspot', 'y.ts'))).toContain('—')
    expect(textOf(oneByAttr(node, 'data-p1-cochange', 'a|b'))).toContain('未知')
    const propagation = oneByAttr(node, 'data-p1-propagation')
    const propagationText = textOf(propagation)
    expect(propagationText).toContain('graph-incomplete')
    expect(propagationText).toContain('依赖图快照')
    expect(propagationText).toContain('暂无高频 × 高影响文件')
    expect(textOf(oneByAttr(propagation, 'data-p1-exposure', 'z.ts'))).toContain('—')
  })

  it('renders empty hotspot, co-change and exposure notes', () => {
    const node = renderSection(
      makeView({
        windows: [windowView('last-90-commits', { changeBreakdown: null })],
        propagation: {
          windowKey: 'last-90-commits',
          status: 'measured',
          effectiveProductionCommitCount: 0,
          weightSum: 0,
          normalizedWeightSum: 0,
          totalExposure: 0,
          weightedAverageImpact: 0,
          normalizedWeightedPropagationCost: 0,
          graph: { complete: false },
          missingReasons: [],
          topExposure: [],
          topHighFrequencyHighImpact: [],
        },
      }),
    )
    const text = textOf(node)
    expect(text).toContain('该窗口没有热点文件数据。')
    expect(text).toContain('该窗口没有共变文件对。')
    expect(text).toContain('暂无暴露文件读数。')
    expect(text).toContain('暂无高频 × 高影响文件。')
    expect(text).toContain('不完整')
  })
})

describe('architecture P1 wiring', () => {
  it('ArchitectureHistory renders the new section when architectureP1 is present and keeps the four existing dimensions', () => {
    const node = renderHistory({ view: makeView(), onEvaluate: () => Promise.resolve() })
    const text = textOf(node)
    expect(text).toContain('局部复杂度与职责')
    expect(text).toContain('演进成本与治理效果')
    expect(
      byAttr(node, 'data-architecture-dimension').map(
        (el) => el.props['data-architecture-dimension'],
      ),
    ).toEqual(['local-complexity', 'evolution-cost'])
    expect(
      byAttr(node, 'data-arch-observation').map((el) => el.props['data-arch-observation']),
    ).toEqual(['boundary', 'propagation', 'diffusion', 'capabilities'])
    expect(text).toContain('架构边界')
    expect(text).toContain('立即评估')
    expect(text).toContain('架构演进')
  })

  it('ArchitectureHistory omits the P1 section when architectureP1 is absent', () => {
    const node = renderHistory({ onEvaluate: () => Promise.resolve() })
    const text = textOf(node)
    expect(byAttr(node, 'data-architecture-p1')).toHaveLength(0)
    expect(byAttr(node, 'data-architecture-dimension')).toHaveLength(0)
    expect(text).not.toContain('局部复杂度与职责')
    expect(text).not.toContain('演进成本与治理效果')
    expect(
      byAttr(node, 'data-arch-observation').map((el) => el.props['data-arch-observation']),
    ).toEqual(['boundary', 'propagation', 'diffusion', 'capabilities'])
    expect(text).toContain('立即评估')
  })
})

type Overrides = Record<string, unknown>

const paneReportJson = [
  '{"project":"forgeloop",',
  '"generatedAt":"2026-12-01T08:00:00Z",',
  '"revision":"rev-1",',
  '"measurement":{"asOf":"2026-12-01T08:00:00Z","commit":"abcdef1234567890abcdef1234567890abcdef12","branch":"main","source":"snapshot"},',
  '"window":{"key":"30d","from":"2026-11-01T00:00:00Z","to":"2026-12-01T00:00:00Z"},',
  '"snapshot":{"availability":"fresh","path":"/repo/.cache/reliability.json","generatedAt":"2026-12-01T08:00:00Z","commit":"abcdef1234567890abcdef1234567890abcdef12","branch":"main","dirty":false,"behindCommits":null,"ageSeconds":42,"packageVersion":"0.0.2","gates":[{"id":"gate-lines","label":"行覆盖率","status":"pass","command":"npx vitest run","measured":93.4,"unit":"percent","threshold":90,"durationMs":1500,"at":"2026-12-01T08:00:00Z"}],"tests":{"files":12,"total":200,"passed":198,"failed":2,"skipped":1,"durationMs":3200},"coverage":{"lines":93.2,"statements":92.4,"functions":95.5,"branches":86.1,"thresholds":{"lines":90,"statements":90,"functions":95,"branches":85},"files":[{"path":"src/covered.ts","lines":93.2,"statements":92.4,"functions":95.5,"branches":86.1}]},"keyCoverage":{"total":3,"passed":1,"files":[{"path":"src/covered.ts","present":true,"passed":true,"lines":91,"statements":91,"functions":96,"branches":88,"thresholds":{"lines":90,"functions":95,"branches":85}},{"path":"src/low.ts","present":true,"passed":false,"lines":60,"statements":60,"functions":70,"branches":50,"thresholds":{"lines":90,"functions":95,"branches":85}},{"path":"src/absent.ts","present":false,"passed":false,"lines":null,"statements":null,"functions":null,"branches":null,"thresholds":{"lines":90,"functions":95,"branches":85}}]},"mutation":{"score":86,"killed":300,"survived":40,"timeout":2,"noCoverage":1,"thresholds":{"break":85,"low":80,"high":95}},"budgets":{"assertions":{"current":120,"baseline":130},"tokens":{"fileLimit":2000,"overLimit":0,"maxFile":"src/part.ts","maxTokens":1800}},"suppressions":0,"error":"","warnings":[]},',
  '"runtime":{"verification":{"pass":9,"total":10,"rate":90},"firstPassVerification":{"pass":8,"total":10,"rate":80},"businessReview":{"pass":10,"total":10,"rate":100},"deployment":{"pass":5,"total":5,"rate":100},"failureRounds":{"total":12,"requirements":6,"perRequirement":2,"byStage":{"planning":3,"implementation_review":2,"formal_test":4,"interrupted":0,"verification":3,"business_review":0,"user_acceptance":0}},"tasks":{"total":20,"delivered":15,"failed":1,"blocked":1,"awaitingUser":1,"running":2},"ops":{"opened":4,"closed":4,"recovered":3,"unresolved":1,"mttrSeconds":120},"candidateBuilds":3,"deploymentFailures":[{"checkId":"smoke","count":2}],"deploymentIntents":{"verified":3,"failed":1,"rolledBack":1,"pending":1,"total":6,"rate":{"pass":3,"total":6,"rate":50},"byState":{"verified":3}},"trend":[{"weekStart":"2026-11-24T00:00:00Z","verificationPass":3,"verificationBlock":1,"failureRounds":2,"deploymentsVerified":1,"deploymentsFailed":0}],"recentEvents":[{"kind":"verification","at":"2026-12-01T08:00:00Z","reqId":"req-1","title":"验证通过","detail":"细节"},{"kind":"deployment","at":"2026-12-01T08:00:00Z","reqId":"req-2","title":"部署失败","detail":""},{"kind":"ops","at":"2026-12-01T08:00:00Z","reqId":"req-3","title":"告警","detail":"CPU 高"}]},',
  '"history":{"samples":[{"sampleId":1,"project":"forgeloop","sampledAt":"2026-12-01T08:00:00Z","revision":"rev-1","asOf":"2026-11-30T08:00:00Z","commit":"abcdef1234567890abcdef1234567890abcdef12","verification":{"pass":9,"total":10,"rate":90},"firstPassVerification":{"pass":8,"total":10,"rate":80},"businessReview":{"pass":10,"total":10,"rate":100},"deployment":{"pass":5,"total":5,"rate":100},"failureRounds":{"total":4,"requirements":2},"tasks":{"total":10,"delivered":8,"failed":1,"blocked":0,"awaitingUser":0,"running":1},"ops":{"opened":2,"closed":2,"recovered":1,"unresolved":1,"mttrSeconds":90},"candidateBuilds":2,"deploymentIntents":{"verified":1,"failed":0,"rolledBack":0,"pending":1}}],"snapshots":[{"schemaVersion":1,"generatedAt":"2026-12-01T08:00:00Z","commit":"abcdef1234567890abcdef1234567890abcdef12","branch":"main","dirty":false,"gates":{"pass":9,"fail":1,"skipped":0,"notRun":0},"tests":{"passed":198,"total":200,"failed":2,"skipped":1,"durationMs":3200},"coverage":{"lines":93.2,"functions":95.5,"branches":86.1},"mutation":{"score":88},"architecture":{"modules":40,"layers":5,"localEdges":80,"crossLayerEdges":4,"crossLayerRatio":0.05},"gateDurationMs":1500,"budgets":{"assertionsCurrent":120,"assertionsBaseline":130,"tokensOverLimit":0}}],"sampleLimit":20,"snapshotHistoryLimit":10},',
  '"dev":{"definitionVersion":1,"window":{"key":"30d","from":"2026-11-01T00:00:00Z","to":"2026-12-01T00:00:00Z"},"startup":{"state":"measured","started":{"state":"measured","numerator":9,"denominator":10,"value":0.9},"waits":{"state":"measured","samples":0,"p50Minutes":null,"p90Minutes":null},"notStarted":[]},"commit":{"state":"measured","completed":{"state":"measured","numerator":7,"denominator":10,"value":0.7},"cycle":{"state":"measured","samples":12,"p50Minutes":4,"p90Minutes":9},"pending":[]},"firstPass":{"state":"measured","passed":{"state":"no-sample","numerator":0,"denominator":0,"value":null},"environmentBlocked":0,"noResult":0},"manual":{"state":"measured","rate":{"state":"stale","numerator":1,"denominator":2,"value":0.5},"minutes":30,"samples":3,"unknownDuration":0,"requirements":[]},"previous":{"definitionVersion":1,"window":{"key":"30d","from":"2026-10-01T00:00:00Z","to":"2026-11-01T00:00:00Z"},"startup":{"state":"measured","started":{"state":"measured","numerator":8,"denominator":10,"value":0.8},"waits":{"state":"measured","samples":12,"p50Minutes":3,"p90Minutes":9},"notStarted":[]},"commit":{"state":"measured","completed":{"state":"measured","numerator":8,"denominator":10,"value":0.8},"cycle":{"state":"measured","samples":12,"p50Minutes":4,"p90Minutes":9},"pending":[]},"firstPass":{"state":"measured","passed":{"state":"measured","numerator":6,"denominator":10,"value":0.6},"environmentBlocked":1,"noResult":0},"manual":{"state":"measured","rate":{"state":"measured","numerator":1,"denominator":2,"value":0.5},"minutes":40,"samples":4,"unknownDuration":1,"requirements":[]}}},',
  '"delivery":{"cutoff":"2026-12-01T08:00:00Z","groups":[{"project":"forgeloop","acceptedDate":"2026-11-01","cutoff":"2026-12-01","accepted":4,"delivered":3,"rate":75,"undelivered":[]}],"durations":{"samples":12,"medianMinutes":30,"p90Minutes":60,"delivered":[],"pending":[{"reqId":"req-9","status":"blocked","waitedMinutes":30}]},"interventions":{"requirements":[],"totalRequirements":0,"totalMinutes":0,"unknownCount":0}},',
  '"failureStages":[{"stage":"formal_test","current":4,"previous":2},{"stage":"verification","current":1,"previous":1}],',
  '"dispatch":[{"key":"requests.total","current":12,"previous":10},{"key":"requests.autoAdvance","current":null,"previous":null},{"key":"requests.failed","current":3},{"key":"custom.key","current":1,"previous":0}],',
  '"scenarioCoverage":[{"key":"scenarios.total","current":5,"previous":4},{"key":"scenarios.passed","current":4,"previous":4}],',
  '"warnings":[]}',
].join('')

function makePaneReport(overrides: Overrides = {}): Overrides {
  const value: unknown = JSON.parse(paneReportJson)
  return { ...(isRecord(value) ? value : {}), ...overrides }
}

function paneHistory(overrides: Overrides = {}): Overrides {
  const report = makePaneReport()
  const history = report['history']
  return { ...(isRecord(history) ? history : {}), ...overrides }
}

function renderPane(overrides: Overrides = {}): ElementNode {
  stateQueue.length = 0
  stateWrites = []
  setterIndex = 0
  const rendered: unknown = ReliabilityPane({
    t: translatorFor(0),
    onRetry: () => undefined,
    onOpenRequirement: () => undefined,
    ...overrides,
  })
  if (!isElement(rendered)) throw new Error('expected the reliability pane to render an element')
  return rendered
}

describe('reliability pane P1 wiring', () => {
  it('passes report.history.architectureP1 into the architecture page', () => {
    const node = renderPane({
      data: makePaneReport({ history: paneHistory({ architectureP1: makeView() }) }),
    })
    const text = textOf(node)
    expect(text).toContain('局部复杂度与职责')
    expect(text).toContain('演进成本与治理效果')
    expect(text).toContain('候选风险')
    expect(byAttr(node, 'data-architecture-p1')).toHaveLength(1)
  })

  it('keeps the existing architecture page when report.history.architectureP1 is absent', () => {
    const node = renderPane({ data: makePaneReport() })
    const text = textOf(node)
    expect(byAttr(node, 'data-architecture-p1')).toHaveLength(0)
    expect(text).not.toContain('局部复杂度与职责')
    expect(text).toContain('架构演进')
    expect(byAttr(node, 'data-arch-observation')).toHaveLength(4)
  })
})

describe('architecture evidence with partial or newer report data', () => {
  it('keeps just the selected commit for an unfamiliar reading and formats duration units', () => {
    const reading: ReliabilityContract.ArchitectureObservationView = {
      key: 'latency-budget',
      scope: 'commit',
      population: ['有效请求', 'Eligible requests'],
      status: 'measured',
      state: 'measured',
      completeness: 'complete',
      cohort: null,
      commit: P1_HEAD,
      from: null,
      to: P1_AT,
      sources: [],
      samples: 7,
      exclusions: [],
      values: [
        {
          label: ['响应时间', 'Response'],
          unit: 'ms',
          value: 82.34,
          numerator: null,
          denominator: 7,
        },
        {
          label: ['总耗时', 'Total'],
          unit: 'seconds',
          value: 2.97,
          numerator: null,
          denominator: 7,
        },
      ],
    }
    const node = ArchitectureObservations({
      readings: [reading, { ...reading, commit: P1_PREV, sources: ['outdated.json'], values: [] }],
      selected: P1_HEAD,
      language: 1,
    })
    const rows = byAttr(node, 'data-architecture-scope-metric', 'latency-budget')
    expect(rows).toHaveLength(1)
    const row = textOf(rows[0])
    expect(row).toContain('latency-budget')
    expect(row).toContain(P1_HEAD.slice(0, 8))
    expect(row).toContain('82.3 ms')
    expect(row).toContain('3.0 s')
    expect(row).not.toContain('outdated.json')
    expect(elementsOf(rows[0]).some((el) => el.type === 'details')).toBe(false)
  })

  it('keeps a measured risk total without inventing identity, layer order or categories', () => {
    const node = renderSection(
      makeView({
        head: null,
        generatedAt: null,
        algorithmVersion: null,
        layerOrder: [],
        decoupling: { ...makeDecoupling(), layerOrder: [] },
        riskSummary: { summary: { active: 2 } },
      }),
    )
    const identity = elementsOf(node).find((el) => el.props['className'] === 'flb-arch-identity')
    expect(identity).toBeDefined()
    expect(textOf(identity).trim()).toBe('')
    const decoupling = textOf(oneByAttr(node, 'data-p1-decoupling'))
    expect(decoupling).toMatch(/层顺序（调用方 → 提供方）\s+—/u)
    const lifecycle = oneByAttr(node, 'data-p1-risk-lifecycle')
    expect(textOf(oneByAttr(lifecycle, 'data-p1-lifecycle-count', 'active'))).toContain('2')
    expect(textOf(lifecycle)).not.toMatch(/按类型|按状态/u)
    expect(byAttr(lifecycle, 'data-p1-risk-assessments')).toHaveLength(0)
  })

  it('sorts added exclusion categories after standard ones and renders only measured intersections', () => {
    const node = renderSection(
      makeView({
        windows: [
          windowView('custom-window', {
            changeBreakdown: {
              excluded: {
                vendor: { changeCount: 19 },
                test: { changeCount: 4 },
                asset: { changeCount: 9 },
              },
            },
            intersections: {
              highFrequencyHighComplexity: [TOP_FILE],
              highFrequencyHighPropagation: [],
            },
          }),
        ],
      }),
    )
    const excluded = byAttr(node, 'data-p1-excluded')
    expect(excluded.map((el) => el.props['data-p1-excluded'])).toEqual(['test', 'asset', 'vendor'])
    expect(textOf(excluded[1])).toContain('9')
    const intersections = textOf(oneByAttr(node, 'data-p1-intersections'))
    expect(intersections).toContain(TOP_FILE)
    expect(intersections).toContain('高频 × 高复杂')
    expect(intersections).not.toContain('高频 × 高传播')
  })
})

it('displays resolution events separately from inactive observations and anchors the evidence on the selected history', () => {
  const node = renderSection(
    makeView({
      riskHistory: {
        counts: {
          observed: 1,
          resolved: 1,
          reappeared: 1,
          new: 0,
          mixed: 0,
          improving: 0,
          worsening: 0,
          unobserved: 0,
          incomparable: 0,
        },
        latest: { new: 0, resolved: 0, reappeared: 1 },
        events: [
          {
            id: 'risk-a',
            kind: 'god-module',
            object: TOP_FILE,
            state: 'resolved',
            commit: P1_PREV,
            changes: [],
          },
        ],
        instances: [
          {
            id: 'risk-a',
            kind: 'god-module',
            object: TOP_FILE,
            first: P1_OLD,
            last: P1_HEAD,
            leftTruncated: true,
            rightTruncated: true,
            state: 'reappeared',
            activeCommits: 1,
            recurrences: 1,
          },
        ],
      },
    }),
  )
  const panel = oneByAttr(node, 'data-p1-risk-history')
  expect(textOf(panel)).toContain('消除事件 1')
  expect(textOf(panel)).toContain('窗口起点')
  expect(textOf(panel)).toContain('复发 1')
  expect(textOf(panel)).toContain('615d8013')
  expect(elementsOf(panel).some((element) => element.props['title'] === P1_PREV)).toBe(true)
  expect(textOf(oneByAttr(node, 'data-p1-lifecycle-count', 'newlyResolved'))).toContain('0')
})
