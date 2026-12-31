import { architectureAlerts, type ArchitectureAlerts } from '../domain/architecture-alerts.js'
import { architectureSyncStatus } from '../records/architecture-mainline.js'
import type { RiskHistory } from '../domain/architecture-risk-history.js'
import { asRecord } from '../domain/json.js'
import { comparableRiskSnapshots, readRiskHistory } from '../records/architecture-risk-history.js'
import type { Repository } from '../records/repository.js'

export interface ArchitectureP1SeriesPoint {
  readonly commit: string
  readonly committedAt: string
  readonly moduleCount: number | null
  readonly fileCount: number
  readonly functionCount: number
  readonly sloc: number
  readonly cyclomaticSum: number
  readonly cognitiveSum: number
  readonly highComplexityCount: number
  readonly highCognitiveCount: number
  readonly hugeFunctionCount: number
  readonly maxNestingDepth: number
  readonly decouplingScore: number | null
  readonly riskActive: number | null
  readonly riskNew: number | null
}

export interface ArchitectureP1FileRow {
  readonly path: string
  readonly layer: string | null
  readonly sloc: number
  readonly functionCount: number
  readonly classCount: number
  readonly interfaceCount: number
  readonly typeAliasCount: number
  readonly publicExports: number
  readonly cyclomaticSum: number
  readonly cyclomaticMedian: number | null
  readonly cyclomaticP90: number | null
  readonly cyclomaticP95: number | null
  readonly cyclomaticMax: number | null
  readonly cognitiveSum: number
  readonly cognitiveMedian: number | null
  readonly cognitiveP90: number | null
  readonly cognitiveP95: number | null
  readonly cognitiveMax: number | null
  readonly maxNestingDepth: number
  readonly hugeFunctionCount: number
  readonly hugeFunctionRatio: number | null
  readonly highComplexityCount: number
  readonly highComplexityRatio: number | null
  readonly highCognitiveCount: number
  readonly highCognitiveRatio: number | null
  readonly fanIn: number | null
  readonly fanOut: number | null
  readonly transitiveImpactedFiles: number | null
}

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

export interface ArchitectureP1RiskRow {
  readonly id: string
  readonly kind: string
  readonly detectionObject: string
  readonly status: string
  readonly classification: string
  readonly confidence: { readonly min: number; readonly max: number }
  readonly condition: string
  readonly evidence: unknown
  readonly falsePositiveReasons: readonly string[]
  readonly files: readonly string[]
  readonly functions: readonly unknown[]
  readonly commits: readonly string[]
  readonly firstSeen: string | null
  readonly lastSeen: string | null
  readonly sustainedCommitCount: number
}

export interface ArchitectureP1WindowView {
  readonly key: string
  readonly label: string
  readonly status: string
  readonly selectedCommitCount: number
  readonly effectiveProductionCommitCount: number | null
  readonly modifiedProductionFileCount: number | null
  readonly totalEffectiveChangeCount: number | null
  readonly missingReasons: readonly string[]
  readonly changeBreakdown: unknown
  readonly intersections: unknown
  readonly topFiles: readonly unknown[]
  readonly coChanges: readonly unknown[]
}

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

export interface ArchitectureP1View {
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
  readonly riskHistory?: RiskHistory | undefined
  readonly riskAlerts?: (ArchitectureAlerts & { comparable: boolean }) | undefined
  readonly windows: readonly ArchitectureP1WindowView[]
  readonly propagationByWindow?: Readonly<Record<string, ArchitectureP1PropagationView | null>>
  readonly propagation: ArchitectureP1PropagationView | null
  readonly semantic: ArchitectureP1SemanticView | null
}

type SnapshotRow = {
  readonly commitSha: string
  readonly generatedAt: string
  readonly payload: unknown
}

function asArray(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : []
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' ? value : null
}

function seriesPoint(row: SnapshotRow): ArchitectureP1SeriesPoint {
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

function fileRow(raw: Record<string, unknown>): ArchitectureP1FileRow {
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

function windowView(raw: Record<string, unknown>): ArchitectureP1WindowView {
  const window = asRecord(raw['window']) ?? {}
  const denominators = asRecord(raw['denominators']) ?? {}
  const missing = asArray(raw['missingReasons']).map((item) =>
    String(asRecord(item)?.['code'] ?? ''),
  )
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
    missingReasons: missing.filter((code) => code !== ''),
    changeBreakdown: raw['changeBreakdown'],
    intersections: raw['intersections'],
    topFiles: files.slice(0, 20),
    coChanges: coChanges.slice(0, 10),
  }
}

function propagationView(
  raw: Record<string, unknown> | null,
  windowKey: string,
): ArchitectureP1PropagationView | null {
  if (raw === null) return null
  const missing = asArray(raw['missingReasons']).map((item) =>
    String(asRecord(item)?.['code'] ?? ''),
  )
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
    missingReasons: missing.filter((code) => code !== ''),
    topExposure: asArray(raw['topExposure']).slice(0, 20),
    topHighFrequencyHighImpact: asArray(raw['topHighFrequencyHighImpact']).slice(0, 20),
  }
}

function semanticView(raw: Record<string, unknown> | null): ArchitectureP1SemanticView | null {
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

function stringOf(value: unknown): string {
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

function riskRow(raw: unknown): ArchitectureP1RiskRow {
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

function seriesThrough(rows: readonly SnapshotRow[], end: SnapshotRow) {
  const bySha = new Map(rows.map((row) => [row.commitSha, row]))
  const history: SnapshotRow[] = []
  let cursor: SnapshotRow | undefined = end
  if (!Object.hasOwn(asRecord(end.payload) ?? {}, 'parent'))
    return rows.slice(0, rows.indexOf(end) + 1)
  while (cursor && history.length < 90) {
    history.push(cursor)
    bySha.delete(cursor.commitSha)
    cursor = bySha.get(stringOf(asRecord(cursor.payload)?.['parent']))
  }
  return history.reverse()
}

function rankingsFor(
  store: Repository['architectureP1'],
  project: string,
  head: string,
  full: boolean,
) {
  const files = store.files(project, head).map((raw) => fileRow(asRecord(raw) ?? {}))
  const functions: readonly ArchitectureP1FunctionRow[] = store
    .functions(project, head)
    .slice()
    .sort(
      (left, right) =>
        right.cyclomatic - left.cyclomatic ||
        right.cognitive - left.cognitive ||
        left.path.localeCompare(right.path) ||
        left.startLine - right.startLine,
    )
    .slice(0, full ? undefined : 150)
  const riskRows: readonly ArchitectureP1RiskRow[] = store
    .risks(project, head)
    .map(riskRow)
    .filter((row) => row.status !== 'resolved' && row.status !== 'unobserved')
  const riskSorted = riskRows
    .slice()
    .sort(
      (left, right) =>
        right.confidence.max - left.confidence.max ||
        left.kind.localeCompare(right.kind) ||
        left.detectionObject.localeCompare(right.detectionObject),
    )
  return {
    files,
    functions,
    risks: full ? riskSorted : riskSorted.slice(0, 80),
    riskTotal: riskRows.length,
  }
}

function selectedHistory(
  store: Repository['architectureP1'],
  project: string,
  history: SnapshotRow[],
  selected: string | undefined,
) {
  if (
    selected === undefined ||
    !history.every((row) => Object.hasOwn(asRecord(row.payload) ?? {}, 'parent'))
  )
    return undefined
  const selectedRow = history.at(-1)
  const summary = asRecord(asRecord(asRecord(selectedRow?.payload)?.['riskSummary'])?.['summary'])
  const active = numberOrNull(summary?.['active'])
  if (active === null) return undefined
  const result = readRiskHistory(store.db, project, history)
  return result.instances.filter((item) => item.rightTruncated).length === active
    ? result
    : undefined
}

function applyHistory(row: ArchitectureP1RiskRow, history: RiskHistory | undefined) {
  const instance = history?.instances.find((item) => item.id === row.id)
  if (!instance) return row
  const status =
    instance.state === 'worsening' || instance.state === 'improving' || instance.state === 'mixed'
      ? 'persisting'
      : instance.state
  return { ...row, status, sustainedCommitCount: instance.activeCommits }
}

function historySeries(rows: SnapshotRow[], history: RiskHistory | undefined) {
  if (!history) return rows.map(seriesPoint)
  const added = new Map<string, number>()
  for (const event of history.events) {
    if (event.state === 'new') added.set(event.commit, (added.get(event.commit) ?? 0) + 1)
  }
  return rows.map((row, index) => {
    const point = seriesPoint(row)
    return {
      ...point,
      riskNew: index === 0 || point.riskNew === null ? null : (added.get(row.commitSha) ?? 0),
    }
  })
}

function visibleSnapshots(
  store: Repository['architectureP1'],
  project: string,
): readonly SnapshotRow[] {
  const progress = architectureSyncStatus(store.db, project)
  const synchronized = progress?.state === 'ready' || progress?.lastSuccessAt !== undefined
  return store.snapshots(project, synchronized)
}

function alertsAt(history: SnapshotRow[], risk: RiskHistory | undefined, head: string) {
  if (!risk) return undefined
  return { ...architectureAlerts(risk, head), comparable: comparableRiskSnapshots(history) }
}

export function architectureP1View(
  repository: Repository,
  project: string,
  selected?: string,
): ArchitectureP1View | null {
  const store = repository.architectureP1
  const snapshots = visibleSnapshots(store, project)
  const latest =
    selected === undefined
      ? snapshots.at(-1)
      : snapshots.findLast((row) => row.commitSha === selected)
  if (latest === undefined) return null
  const head = latest.commitSha
  const payload = asRecord(latest.payload) ?? {}
  const runs = store.runs(project)
  const run = runs.find((item) => item.refCommit === head)
  const runPayload = asRecord(run?.payload) ?? {}
  const history = seriesThrough(snapshots, latest)
  const riskHistory = selectedHistory(store, project, history, selected)
  const rankings = rankingsFor(store, project, head, selected !== undefined)
  const windows = store
    .evolutionWindows(project, head)
    .map((row) => windowView(asRecord(row.payload) ?? {}))
  const propagationRaw = asRecord(store.weightedPropagation(project, head, 'last-90-commits'))
  const semanticRaw = asRecord(store.semanticMapping(project, head))
  return {
    head,
    generatedAt: latest.generatedAt,
    algorithmVersion:
      typeof payload['algorithmVersion'] === 'string' ? payload['algorithmVersion'] : null,
    algorithms: runPayload['algorithms'] ?? null,
    layerOrder: asArray(runPayload['layerOrder']).map((item) => String(item)),
    timingsMs: runPayload['timingsMs'] ?? null,
    counts: runPayload['counts'] ?? null,
    series: historySeries(history, riskHistory),
    riskHistory,
    riskAlerts: alertsAt(history, riskHistory, head),
    complexity: payload['complexity'] ?? null,
    decoupling: payload['decoupling'] ?? null,
    riskSummary: payload['riskSummary'] ?? null,
    ...rankings,
    risks: rankings.risks.map((row) => applyHistory(row, riskHistory)),
    windows,
    propagationByWindow: Object.fromEntries(
      windows.map(({ key }) => [
        key,
        propagationView(asRecord(store.weightedPropagation(project, head, key)) ?? null, key),
      ]),
    ),
    propagation: propagationView(propagationRaw ?? null, 'last-90-commits'),
    semantic: semanticView(semanticRaw ?? null),
  }
}
