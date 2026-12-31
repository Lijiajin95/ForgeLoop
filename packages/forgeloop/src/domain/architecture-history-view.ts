import { asRecord } from './json.js'
export type ArchitectureP1SeriesPoint = Readonly<ReturnType<typeof seriesPoint>>
export type ArchitectureP1FileRow = Readonly<ReturnType<typeof fileRow>>

export interface ArchitectureP1FunctionRow {
  readonly path: string
  readonly ordinal: number
  readonly name: string
  readonly kind: string
  readonly async: boolean
  readonly startLine: number
  readonly endLine: number
  readonly sloc: number
  readonly parameterCount: number
  readonly cyclomatic: number
  readonly cognitive: number
  readonly conditionalBranches: number
  readonly maxNesting: number
  readonly returnPaths: number
  readonly tryCatch: number
  readonly directCalls: number
  readonly stateMutations: number
  readonly huge: boolean
  readonly highComplexity: boolean
  readonly highCognitive: boolean
}
export type ArchitectureP1RiskRow = Readonly<ReturnType<typeof riskRow>>
export type ArchitectureP1WindowView = Readonly<ReturnType<typeof windowView>>

export interface ArchitectureP1PropagationView {
  readonly windowKey: string
  readonly status: string
  readonly effectiveProductionCommitCount: number | null
  readonly weightSum: number | null
  readonly normalizedWeightSum: number | null
  readonly totalExposure: number | null
  readonly weightedAverageImpact: number | null
  readonly normalizedWeightedPropagationCost: number | null
  readonly normalizedDependentExposure?: number | null
  readonly topDependents?: readonly unknown[]
  readonly graph: unknown
  readonly missingReasons: readonly string[]
  readonly topExposure: readonly unknown[]
  readonly topHighFrequencyHighImpact: readonly unknown[]
}

export interface ArchitectureP1SemanticView {
  readonly candidates?: readonly unknown[]
  readonly counts: unknown
  readonly capabilities?: readonly unknown[]
  readonly testCoverage?: readonly unknown[]
  readonly formalSummary: unknown
  readonly exploratorySummary: unknown
  readonly gaps: {
    readonly requirementsWithoutImplementationReference: number
    readonly rulesWithoutTestCoverage: number
    readonly rulesWithoutImplementation: number
    readonly staleMappingIds: number
    readonly unconfirmedMappingIds: number
    readonly unmappedProductionFiles: number
  }
  readonly diagnostics: readonly string[]
  readonly taskImpactSummary: unknown
}

export interface ArchitectureP1Summary {
  readonly head: string | null
  readonly generatedAt: string | null
  readonly algorithmVersion: string | null
  readonly algorithms: unknown
  readonly layerOrder: readonly string[]
  readonly timingsMs: unknown
  readonly counts: unknown
  readonly series: readonly ArchitectureP1SeriesPoint[]
  readonly complexity: unknown
  readonly decoupling: unknown
  readonly riskSummary: unknown
  readonly files: readonly ArchitectureP1FileRow[]
  readonly functions: readonly ArchitectureP1FunctionRow[]
  readonly risks: readonly ArchitectureP1RiskRow[]
  readonly riskTotal: number
  readonly windows: readonly ArchitectureP1WindowView[]
  readonly propagationByWindow?: Readonly<Record<string, ArchitectureP1PropagationView | null>>
  readonly propagation: ArchitectureP1PropagationView | null
  readonly semantic: ArchitectureP1SemanticView | null
}

export type SnapshotRow = {
  readonly commitSha: string
  readonly generatedAt: string
  readonly payload: unknown
}

export function asArray(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : []
}

export function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' ? value : null
}

export function seriesPoint(row: SnapshotRow) {
  const payload = asRecord(row.payload) ?? {}
  return {
    commit: row.commitSha,
    committedAt: typeof payload['committedAt'] === 'string' ? payload['committedAt'] : '',
    moduleCount: numberOrNull(payload['moduleCount']),
    fileCount: numberOrNull(payload['fileCount']) ?? 0,
    functionCount: numberOrNull(payload['functionCount']) ?? 0,
    sloc: numberOrNull(payload['sloc']) ?? 0,
    cyclomaticSum: numberOrNull(payload['cyclomaticSum']) ?? 0,
    cognitiveSum: numberOrNull(payload['cognitiveSum']) ?? 0,
    highComplexityCount: numberOrNull(payload['highComplexityCount']) ?? 0,
    highCognitiveCount: numberOrNull(payload['highCognitiveCount']) ?? 0,
    hugeFunctionCount: numberOrNull(payload['hugeFunctionCount']) ?? 0,
    maxNestingDepth: numberOrNull(payload['maxNestingDepth']) ?? 0,
    decouplingScore: numberOrNull(payload['decouplingScore']),
    riskActive: numberOrNull(payload['riskActive']),
    riskNew: numberOrNull(payload['riskNew']),
  }
}

function distributionOf(value: unknown) {
  const record = asRecord(value) ?? {}
  return {
    sum: numberOrNull(record['sum']) ?? 0,
    median: numberOrNull(record['median']),
    p90: numberOrNull(record['p90']),
    p95: numberOrNull(record['p95']),
    max: numberOrNull(record['max']),
  }
}

export function fileRow(raw: Record<string, unknown>) {
  const cyclomatic = distributionOf(raw['cyclomatic'])
  const cognitive = distributionOf(raw['cognitive'])
  return {
    path: String(raw['path'] ?? ''),
    layer: nullableString(raw['layer']),
    sloc: numberOrNull(raw['sloc']) ?? 0,
    functionCount: numberOrNull(raw['functionCount']) ?? 0,
    classCount: numberOrNull(raw['classCount']) ?? 0,
    interfaceCount: numberOrNull(raw['interfaceCount']) ?? 0,
    typeAliasCount: numberOrNull(raw['typeAliasCount']) ?? 0,
    publicExports: numberOrNull(raw['publicExports']) ?? 0,
    cyclomaticSum: cyclomatic.sum,
    cyclomaticMedian: cyclomatic.median,
    cyclomaticP90: cyclomatic.p90,
    cyclomaticP95: cyclomatic.p95,
    cyclomaticMax: cyclomatic.max,
    cognitiveSum: cognitive.sum,
    cognitiveMedian: cognitive.median,
    cognitiveP90: cognitive.p90,
    cognitiveP95: cognitive.p95,
    cognitiveMax: cognitive.max,
    maxNestingDepth: numberOrNull(raw['maxNestingDepth']) ?? 0,
    hugeFunctionCount: numberOrNull(raw['hugeFunctionCount']) ?? 0,
    hugeFunctionRatio: numberOrNull(raw['hugeFunctionRatio']),
    highComplexityCount: numberOrNull(raw['highComplexityFunctionCount']) ?? 0,
    highComplexityRatio: numberOrNull(raw['highComplexityFunctionRatio']),
    highCognitiveCount: numberOrNull(raw['highCognitiveFunctionCount']) ?? 0,
    highCognitiveRatio: numberOrNull(raw['highCognitiveFunctionRatio']),
    fanIn: numberOrNull(raw['fanIn']),
    fanOut: numberOrNull(raw['fanOut']),
    transitiveImpactedFiles: numberOrNull(raw['transitiveImpactedFiles']),
  }
}

function missingReasons(raw: Record<string, unknown>) {
  const missing = asArray(raw['missingReasons']).map((item) =>
    String(asRecord(item)?.['code'] ?? ''),
  )
  return missing.filter((code) => code !== '')
}

export function windowView(raw: Record<string, unknown>) {
  const window = asRecord(raw['window']) ?? {}
  const denominators = asRecord(raw['denominators']) ?? {}
  const files = asArray(raw['files'])
  const coChanges = asArray(raw['coChanges'])
  return {
    key: String(window['label'] ?? ''),
    label: String(window['label'] ?? ''),
    status: String(raw['status'] ?? 'missing'),
    selectedCommitCount: numberOrNull(window['selectedCommitCount']) ?? 0,
    effectiveProductionCommitCount: numberOrNull(denominators['effectiveProductionCommitCount']),
    modifiedProductionFileCount: numberOrNull(denominators['modifiedProductionFileCount']),
    totalEffectiveChangeCount: numberOrNull(denominators['totalEffectiveChangeCount']),
    missingReasons: missingReasons(raw),
    changeBreakdown: raw['changeBreakdown'],
    intersections: raw['intersections'],
    topFiles: files.slice(0, 20),
    coChanges: coChanges.slice(0, 10),
  }
}

export function propagationView(
  raw: Record<string, unknown> | null,
  windowKey: string,
): ArchitectureP1PropagationView | null {
  if (raw === null) return null
  return {
    windowKey,
    status: String(raw['status'] ?? 'missing'),
    effectiveProductionCommitCount: numberOrNull(raw['effectiveProductionCommitCount']),
    weightSum: numberOrNull(raw['weightSum']),
    normalizedWeightSum: numberOrNull(raw['normalizedWeightSum']),
    totalExposure: numberOrNull(raw['totalExposure']),
    weightedAverageImpact: numberOrNull(raw['weightedAverageImpact']),
    normalizedWeightedPropagationCost: numberOrNull(raw['normalizedWeightedPropagationCost']),
    normalizedDependentExposure: numberOrNull(raw['normalizedDependentExposure']),
    topDependents: asArray(raw['topDependents']).slice(0, 20),
    graph: raw['graph'],
    missingReasons: missingReasons(raw),
    topExposure: asArray(raw['topExposure']).slice(0, 20),
    topHighFrequencyHighImpact: asArray(raw['topHighFrequencyHighImpact']).slice(0, 20),
  }
}

export function semanticView(
  raw: Record<string, unknown> | null,
): ArchitectureP1SemanticView | null {
  if (raw === null) return null
  const gaps = asRecord(raw['gaps']) ?? {}
  const formal = asRecord(raw['formal']) ?? {}
  const exploratory = asRecord(raw['exploratory']) ?? {}
  const taskImpact = asRecord(raw['taskImpact']) ?? {}
  return {
    candidates: asArray(asRecord(raw['mappings'])?.['gitHistoryCandidates']),
    counts: raw['counts'],
    capabilities: asArray(formal['capabilities']),
    testCoverage: asArray(asRecord(raw['mappings'])?.['testCoverage']),
    formalSummary: formal['summary'] ?? null,
    exploratorySummary: exploratory['summary'] ?? null,
    gaps: {
      requirementsWithoutImplementationReference: asArray(
        gaps['requirementsWithoutImplementationReference'],
      ).length,
      rulesWithoutTestCoverage: asArray(gaps['rulesWithoutTestCoverage']).length,
      rulesWithoutImplementation: asArray(gaps['rulesWithoutImplementation']).length,
      staleMappingIds: asArray(gaps['staleMappingIds']).length,
      unconfirmedMappingIds: asArray(gaps['unconfirmedMappingIds']).length,
      unmappedProductionFiles: asArray(gaps['unmappedProductionFiles']).length,
    },
    diagnostics: asArray(raw['diagnostics'])
      .slice(0, 20)
      .map((item) => String(item)),
    taskImpactSummary: taskImpact['summary'] ?? null,
  }
}

export function stringOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function nullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function stringList(value: unknown): readonly string[] {
  return asArray(value).filter((item): item is string => typeof item === 'string')
}

function confidenceOf(value: unknown): { readonly min: number; readonly max: number } {
  const record = asRecord(value) ?? {}
  return {
    min: numberOrNull(record['min']) ?? 0,
    max: numberOrNull(record['max']) ?? 0,
  }
}

export function riskRow(raw: unknown) {
  const record = asRecord(raw) ?? {}
  return {
    id: stringOf(record['id']),
    kind: stringOf(record['kind']),
    detectionObject: stringOf(record['detectionObject']),
    status: stringOf(record['status']),
    classification: stringOf(record['classification']),
    confidence: confidenceOf(record['confidence']),
    condition: stringOf(record['condition']),
    evidence: record['evidence'] ?? null,
    falsePositiveReasons: stringList(record['falsePositiveReasons']),
    files: stringList(record['files']),
    functions: asArray(record['functions']),
    commits: stringList(record['commits']),
    firstSeen: nullableString(record['firstSeen']),
    lastSeen: nullableString(record['lastSeen']),
    sustainedCommitCount: numberOrNull(record['sustainedCommitCount']) ?? 0,
  }
}
