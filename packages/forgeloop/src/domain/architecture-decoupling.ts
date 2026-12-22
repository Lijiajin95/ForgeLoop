/**
 * ForgeLoop Layered-SCC Structural Partition Decoupling Index (FL-LSPDI).
 *
 * This is an independent, named structural-partition variant. It is NOT the standard Decoupling
 * Level (DL) algorithm and its score must not be compared with or reported as DL.
 *
 * Partition: compute strongly connected components (SCCs) of the directed file graph, assign every
 * SCC the highest-ranked design-rule layer among its members (or keep it as its own unlayered SCC
 * module when no member has a ranked layer), build the layer dependency graph from cross-layer
 * edges, and merge mutually reachable layers into one structural module by taking SCCs of that layer
 * graph. Every file therefore belongs to exactly one module.
 *
 * Score (0..1, higher = more decoupled): 1 - normalized penalty where
 *   boundaryCrossingShare = cross-module edges / all edges
 *   upwardLayerShare      = edges from a lower-ranked layer to a higher-ranked layer / all edges
 *   cyclicFileShare       = files in non-trivial SCCs (or with a self-edge) / all files
 * and penalty = (boundaryWeight * boundaryCrossingShare + upwardWeight * upwardLayerShare +
 * cyclicWeight * cyclicFileShare) / (boundaryWeight + upwardWeight + cyclicWeight).
 *
 * Per-module score contributions are additive: score = sum(module.scoreContribution), where
 * module.scoreContribution = 1 / moduleCount - module.penaltyContribution. A score change between
 * two comparable results is explained by per-module contribution deltas (`change.modules`).
 *
 * `layerOrder` runs from highest-level (callers) to lowest-level (providers); an edge from an
 * earlier layer to a later layer is downward/conforming, an edge from a later layer to an earlier
 * layer is an upward layer violation. Empty graphs return `score: null`; incomplete graphs return
 * `score: null` while still exposing the partition and counts.
 */
export interface StructuralDecouplingAlgorithm {
  readonly id: string
  readonly metricId: string
  readonly name: string
  readonly shortName: string
  readonly version: string
  readonly variant: string
  readonly partition: string
  readonly scoreFormula: string
}

export const STRUCTURAL_DECOUPLING_ALGORITHM: StructuralDecouplingAlgorithm = {
  id: 'forgeloop-structural-partition-decoupling',
  metricId: 'structural-partition-decoupling',
  name: 'ForgeLoop Layered-SCC Structural Partition Decoupling Index',
  shortName: 'FL-LSPDI',
  version: '1.0.0',
  variant: 'independent structural partition variant; not standard Decoupling Level (DL)',
  partition: 'file SCCs -> assigned design-rule layer -> SCCs of the layer dependency graph',
  scoreFormula:
    '1 - (boundaryWeight*crossModuleEdgeShare + upwardWeight*upwardLayerShare + cyclicWeight*cyclicFileShare) / (boundaryWeight + upwardWeight + cyclicWeight)',
}

export interface StructuralDecouplingParameters {
  readonly boundaryWeight: number
  readonly upwardWeight: number
  readonly cyclicWeight: number
  readonly topContributors: number
}

export const DEFAULT_STRUCTURAL_DECOUPLING_PARAMETERS: StructuralDecouplingParameters = {
  boundaryWeight: 0.5,
  upwardWeight: 0.3,
  cyclicWeight: 0.2,
  topContributors: 5,
}

export interface StructuralDecouplingNode {
  readonly path: string
  readonly layer?: string | null
  readonly dependsOn: readonly string[]
}

export interface StructuralDecouplingInput {
  readonly nodes: readonly StructuralDecouplingNode[]
  /** Design-rule layer order from highest-level (callers) to lowest-level (providers). */
  readonly layerOrder: readonly string[]
  readonly complete?: boolean
  readonly parameters?: Partial<StructuralDecouplingParameters>
  /** Previous result for `change`; only comparable results (same algorithm, weights, layer order) get a delta. */
  readonly previous?: StructuralDecouplingResult
}

export interface StructuralDecouplingFileAssignment {
  readonly path: string
  readonly declaredLayer: string | null
  readonly assignedLayer: string | null
  readonly module: string
  readonly scc: string
  readonly cyclic: boolean
  readonly layerConflict: boolean
  readonly layerRanked: boolean
}

export interface StructuralDecouplingModule {
  readonly id: string
  readonly kind: 'layer-block' | 'unlayered-scc'
  readonly layers: readonly string[]
  readonly files: readonly string[]
  readonly internalEdges: number
  readonly outgoingEdges: number
  readonly incomingEdges: number
  readonly upwardOutgoingEdges: number
  readonly cyclicFiles: number
  readonly boundaryPenalty: number | null
  readonly upwardPenalty: number | null
  readonly cyclicPenalty: number | null
  readonly penaltyContribution: number | null
  readonly scoreContribution: number | null
  readonly penaltyShare: number | null
}

export interface StructuralDecouplingComponents {
  readonly boundaryCrossingShare: number | null
  readonly upwardLayerShare: number | null
  readonly cyclicFileShare: number | null
  readonly boundaryPenalty: number | null
  readonly upwardPenalty: number | null
  readonly cyclicPenalty: number | null
}

export interface StructuralDecouplingCounts {
  readonly files: number
  readonly edges: number
  readonly internalEdges: number
  readonly crossModuleEdges: number
  readonly upwardEdges: number
  readonly cyclicFiles: number
  readonly modules: number
  readonly layerBlocks: number
  readonly unlayeredModules: number
  readonly sccs: number
  readonly unresolvedDependencies: number
  readonly unrankedLayerFiles: number
  readonly layerConflictSccs: number
}

export interface StructuralDecouplingModuleDelta {
  readonly module: string
  readonly change: 'added' | 'removed' | 'changed' | 'unchanged'
  readonly before: number | null
  readonly after: number | null
  readonly delta: number
  readonly boundaryDelta: number
  readonly upwardDelta: number
  readonly cyclicDelta: number
  readonly fileCountBefore: number | null
  readonly fileCountAfter: number | null
}

export interface StructuralDecouplingChange {
  readonly comparable: boolean
  readonly reason: string | null
  readonly scoreBefore: number | null
  readonly scoreAfter: number | null
  readonly scoreDelta: number | null
  readonly explainedDelta: number | null
  readonly residualDelta: number | null
  readonly modules: readonly StructuralDecouplingModuleDelta[]
  readonly topDecrease: readonly StructuralDecouplingModuleDelta[]
  readonly topIncrease: readonly StructuralDecouplingModuleDelta[]
}

export interface StructuralDecouplingResult {
  readonly algorithm: StructuralDecouplingAlgorithm
  readonly parameters: StructuralDecouplingParameters
  readonly layerOrder: readonly string[]
  readonly status: 'measured' | 'empty-graph' | 'incomplete-graph'
  readonly reasons: readonly string[]
  readonly score: number | null
  readonly penalty: number | null
  readonly components: StructuralDecouplingComponents
  readonly counts: StructuralDecouplingCounts
  readonly modules: readonly StructuralDecouplingModule[]
  readonly assignments: readonly StructuralDecouplingFileAssignment[]
  readonly change: StructuralDecouplingChange | null
}

interface GraphEdge {
  readonly from: string
  readonly to: string
}

interface PreparedGraph {
  readonly paths: readonly string[]
  readonly outgoing: ReadonlyMap<string, readonly string[]>
  readonly incoming: ReadonlyMap<string, readonly string[]>
  readonly edges: readonly GraphEdge[]
  readonly unresolved: readonly string[]
  readonly selfLoops: ReadonlySet<string>
}

interface SccRecord {
  readonly id: string
  readonly files: readonly string[]
  readonly cyclic: boolean
  readonly assignedLayer: string | null
  readonly layerConflict: boolean
}

interface ModuleDraft {
  readonly id: string
  readonly kind: 'layer-block' | 'unlayered-scc'
  readonly layers: readonly string[]
  readonly files: readonly string[]
  readonly layerRank: number
}

interface ModuleAccumulator {
  readonly internalEdges: number
  readonly outgoingEdges: number
  readonly incomingEdges: number
  readonly upwardOutgoingEdges: number
  readonly cyclicFiles: number
}

interface EdgeAccounting {
  readonly accumulators: ReadonlyMap<string, ModuleAccumulator>
  readonly internalEdges: number
  readonly crossModuleEdges: number
  readonly upwardEdges: number
}

interface LayerAssignments {
  readonly layerByPath: ReadonlyMap<string, string>
  readonly declaredLayerByPath: ReadonlyMap<string, string | null>
  readonly unrankedLayerFiles: number
}

interface ScoreState {
  readonly score: number | null
  readonly penalty: number | null
  readonly components: StructuralDecouplingComponents
}

function compareText(left: string, right: string): number {
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort(compareText)
}

function firstOf<T>(values: readonly T[], label: string): T {
  const value = values[0]
  if (value === undefined) throw new Error('缺少' + label)
  return value
}

function resolveParameters(
  overrides: Partial<StructuralDecouplingParameters> | undefined,
): StructuralDecouplingParameters {
  const parameters: StructuralDecouplingParameters = {
    ...DEFAULT_STRUCTURAL_DECOUPLING_PARAMETERS,
    ...overrides,
  }
  for (const key of ['boundaryWeight', 'upwardWeight', 'cyclicWeight'] as const) {
    const value = parameters[key]
    if (!Number.isFinite(value) || value < 0) throw new Error('无效的结构解耦权重: ' + key)
  }
  if (
    !Number.isFinite(parameters.topContributors) ||
    !Number.isInteger(parameters.topContributors) ||
    parameters.topContributors < 0
  )
    throw new Error('无效的结构解耦 topContributors')
  const weightSum = parameters.boundaryWeight + parameters.upwardWeight + parameters.cyclicWeight
  if (weightSum <= 0) throw new Error('结构解耦权重之和必须大于 0')
  return parameters
}

function prepareGraph(nodes: readonly StructuralDecouplingNode[]): PreparedGraph {
  const sorted = [...nodes].sort((left, right) => compareText(left.path, right.path))
  const byPath = new Map<string, StructuralDecouplingNode>()
  for (const node of sorted) {
    if (node.path.trim() === '') throw new Error('图节点缺少路径')
    if (byPath.has(node.path)) throw new Error('重复的图节点: ' + node.path)
    byPath.set(node.path, node)
  }
  const outgoing = new Map<string, readonly string[]>()
  const incomingLists = new Map<string, string[]>()
  for (const path of byPath.keys()) incomingLists.set(path, [])
  const edges: GraphEdge[] = []
  const unresolved: string[] = []
  const selfLoops = new Set<string>()
  for (const node of sorted) {
    const targets = uniqueSorted(node.dependsOn)
    const known: string[] = []
    for (const target of targets) {
      if (!byPath.has(target)) {
        unresolved.push(node.path + ' -> ' + target)
        continue
      }
      known.push(target)
      edges.push({ from: node.path, to: target })
      if (target === node.path) selfLoops.add(node.path)
      else {
        const list = incomingLists.get(target)
        if (list !== undefined) list.push(node.path)
      }
    }
    outgoing.set(node.path, known)
  }
  const incoming = new Map<string, readonly string[]>()
  for (const [path, list] of incomingLists) incoming.set(path, uniqueSorted(list))
  return {
    paths: sorted.map((node) => node.path),
    outgoing,
    incoming,
    edges,
    unresolved,
    selfLoops,
  }
}

function finishOrderOf(graph: PreparedGraph): string[] {
  const visited = new Set<string>()
  const finishOrder: string[] = []
  for (const start of graph.paths) {
    if (visited.has(start)) continue
    visited.add(start)
    const stack: { node: string; index: number }[] = [{ node: start, index: 0 }]
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]
      if (frame === undefined) break
      const neighbours = graph.outgoing.get(frame.node) ?? []
      const next = neighbours[frame.index]
      if (next === undefined) {
        finishOrder.push(frame.node)
        stack.pop()
        continue
      }
      frame.index += 1
      if (visited.has(next)) continue
      visited.add(next)
      stack.push({ node: next, index: 0 })
    }
  }
  return finishOrder
}

function collectScc(graph: PreparedGraph, start: string, assigned: Set<string>): string[] {
  const component: string[] = []
  const stack = [start]
  assigned.add(start)
  while (stack.length > 0) {
    const current = stack.pop()
    if (current === undefined) continue
    component.push(current)
    for (const previous of graph.incoming.get(current) ?? []) {
      if (assigned.has(previous)) continue
      assigned.add(previous)
      stack.push(previous)
    }
  }
  component.sort(compareText)
  return component
}

function computeSccs(graph: PreparedGraph): string[][] {
  const finishOrder = finishOrderOf(graph)
  const assigned = new Set<string>()
  const components: string[][] = []
  for (let index = finishOrder.length - 1; index >= 0; index -= 1) {
    const start = finishOrder[index]
    if (start === undefined || assigned.has(start)) continue
    components.push(collectScc(graph, start, assigned))
  }
  components.sort((left, right) =>
    compareText(firstOf(left, '强连通分量'), firstOf(right, '强连通分量')),
  )
  return components
}

function computeLayerSccs(layers: readonly string[], layerEdges: readonly GraphEdge[]): string[][] {
  const outgoing = new Map<string, string[]>()
  const incoming = new Map<string, string[]>()
  for (const layer of layers) {
    outgoing.set(layer, [])
    incoming.set(layer, [])
  }
  for (const edge of layerEdges) {
    const outList = outgoing.get(edge.from)
    if (outList !== undefined) outList.push(edge.to)
    const inList = incoming.get(edge.to)
    if (inList !== undefined) inList.push(edge.from)
  }
  const graph: PreparedGraph = {
    paths: layers,
    outgoing: new Map([...outgoing].map(([key, list]) => [key, uniqueSorted(list)] as const)),
    incoming: new Map([...incoming].map(([key, list]) => [key, uniqueSorted(list)] as const)),
    edges: [],
    unresolved: [],
    selfLoops: new Set<string>(),
  }
  return computeSccs(graph)
}

function declaredLayerOf(node: StructuralDecouplingNode): string | null {
  const layer = node.layer
  if (layer === undefined || layer === null) return null
  const trimmed = layer.trim()
  return trimmed === '' ? null : trimmed
}

function prepareLayerRanks(layerOrder: readonly string[]): Map<string, number> {
  const layerRank = new Map<string, number>()
  for (let index = 0; index < layerOrder.length; index += 1) {
    const layer = layerOrder[index]
    if (layer === undefined) continue
    if (layer.trim() === '') throw new Error('设计规则层序包含空图层名')
    if (layerRank.has(layer)) throw new Error('设计规则层序包含重复图层: ' + layer)
    layerRank.set(layer, index)
  }
  return layerRank
}

function collectLayerAssignments(
  nodes: readonly StructuralDecouplingNode[],
  layerRank: ReadonlyMap<string, number>,
): LayerAssignments {
  const layerByPath = new Map<string, string>()
  const declaredLayerByPath = new Map<string, string | null>()
  let unrankedLayerFiles = 0
  for (const node of nodes) {
    const declared = declaredLayerOf(node)
    declaredLayerByPath.set(node.path, declared)
    if (declared === null) continue
    if (layerRank.has(declared)) layerByPath.set(node.path, declared)
    else unrankedLayerFiles += 1
  }
  return { layerByPath, declaredLayerByPath, unrankedLayerFiles }
}

function readSccRecords(
  graph: PreparedGraph,
  components: readonly string[][],
  layerRank: ReadonlyMap<string, number>,
  layerByPath: ReadonlyMap<string, string>,
): readonly SccRecord[] {
  return components.map((files, index) => {
    const declaredLayers = uniqueSorted(
      files.flatMap((path) => {
        const layer = layerByPath.get(path)
        return layer === undefined ? [] : [layer]
      }),
    )
    let assignedLayer: string | null = null
    let bestRank = Number.POSITIVE_INFINITY
    for (const layer of declaredLayers) {
      const rank = layerRank.get(layer)
      if (rank !== undefined && rank < bestRank) {
        bestRank = rank
        assignedLayer = layer
      }
    }
    const cyclic = files.length > 1 || files.some((path) => graph.selfLoops.has(path))
    return {
      id: 'scc-' + String(index + 1),
      files,
      cyclic,
      assignedLayer,
      layerConflict: declaredLayers.length > 1,
    }
  })
}

function sortLayers(layers: readonly string[], layerRank: ReadonlyMap<string, number>): string[] {
  return [...layers].sort(
    (left, right) =>
      (layerRank.get(left) ?? Number.MAX_SAFE_INTEGER) -
        (layerRank.get(right) ?? Number.MAX_SAFE_INTEGER) || compareText(left, right),
  )
}

function fileAssignedLayers(sccs: readonly SccRecord[]): Map<string, string> {
  const map = new Map<string, string>()
  for (const scc of sccs) {
    if (scc.assignedLayer === null) continue
    for (const file of scc.files) map.set(file, scc.assignedLayer)
  }
  return map
}

function buildLayerEdges(
  graph: PreparedGraph,
  fileAssignedLayer: ReadonlyMap<string, string>,
): GraphEdge[] {
  const seen = new Set<string>()
  const edges: GraphEdge[] = []
  for (const edge of graph.edges) {
    const fromLayer = fileAssignedLayer.get(edge.from)
    const toLayer = fileAssignedLayer.get(edge.to)
    if (fromLayer === undefined || toLayer === undefined || fromLayer === toLayer) continue
    const key = fromLayer + '\u0000' + toLayer
    if (seen.has(key)) continue
    seen.add(key)
    edges.push({ from: fromLayer, to: toLayer })
  }
  edges.sort((left, right) => compareText(left.from, right.from) || compareText(left.to, right.to))
  return edges
}

function buildLayerBlocks(
  layers: readonly string[],
  layerEdges: readonly GraphEdge[],
  layerRank: ReadonlyMap<string, number>,
): { readonly modules: ModuleDraft[]; readonly moduleByLayer: Map<string, string> } {
  const components = computeLayerSccs(layers, layerEdges)
  const moduleByLayer = new Map<string, string>()
  const modules: ModuleDraft[] = []
  for (const component of components) {
    const ordered = sortLayers(component, layerRank)
    const id = ordered.join('+')
    for (const layer of ordered) moduleByLayer.set(layer, id)
    modules.push({
      id,
      kind: 'layer-block',
      layers: ordered,
      files: [],
      layerRank: layerRank.get(firstOf(ordered, '图层')) ?? Number.MAX_SAFE_INTEGER,
    })
  }
  return { modules, moduleByLayer }
}

function buildUnlayeredModules(sccs: readonly SccRecord[]): ModuleDraft[] {
  return sccs
    .filter((scc) => scc.assignedLayer === null)
    .map((scc) => ({
      id: 'unlayered:' + firstOf(scc.files, '未分层文件'),
      kind: 'unlayered-scc' as const,
      layers: [],
      files: [],
      layerRank: Number.MAX_SAFE_INTEGER,
    }))
    .sort((left, right) => compareText(left.id, right.id))
}

function buildModules(
  graph: PreparedGraph,
  sccs: readonly SccRecord[],
  layerRank: ReadonlyMap<string, number>,
): {
  readonly modules: readonly ModuleDraft[]
  readonly moduleByFile: ReadonlyMap<string, string>
} {
  const fileAssignedLayer = fileAssignedLayers(sccs)
  const layerEdges = buildLayerEdges(graph, fileAssignedLayer)
  const presentLayers = sortLayers([...new Set(fileAssignedLayer.values())], layerRank)
  const { modules: layerBlocks, moduleByLayer } = buildLayerBlocks(
    presentLayers,
    layerEdges,
    layerRank,
  )
  const unlayered = buildUnlayeredModules(sccs)
  const moduleByFile = new Map<string, string>()
  for (const scc of sccs) {
    const moduleId =
      scc.assignedLayer === null
        ? 'unlayered:' + firstOf(scc.files, '未分层文件')
        : (moduleByLayer.get(scc.assignedLayer) ?? scc.assignedLayer)
    for (const file of scc.files) moduleByFile.set(file, moduleId)
  }
  const filesByModule = new Map<string, string[]>()
  for (const file of graph.paths) {
    const moduleId = moduleByFile.get(file)
    if (moduleId === undefined) continue
    const list = filesByModule.get(moduleId)
    if (list === undefined) filesByModule.set(moduleId, [file])
    else list.push(file)
  }
  const modules = [...layerBlocks, ...unlayered]
    .map((module) => ({ ...module, files: filesByModule.get(module.id) ?? [] }))
    .sort((left, right) => left.layerRank - right.layerRank || compareText(left.id, right.id))
  return { modules, moduleByFile }
}

function layerRankOf(
  path: string,
  layerByPath: ReadonlyMap<string, string>,
  assignedLayerByFile: ReadonlyMap<string, string | null>,
  layerRank: ReadonlyMap<string, number>,
): number | undefined {
  const declared = layerByPath.get(path)
  if (declared !== undefined) return layerRank.get(declared)
  const assigned = assignedLayerByFile.get(path)
  if (assigned === undefined || assigned === null) return undefined
  return layerRank.get(assigned)
}

function accountEdges(
  graph: PreparedGraph,
  moduleByFile: ReadonlyMap<string, string>,
  sccs: readonly SccRecord[],
  context: {
    readonly moduleIds: readonly string[]
    readonly layerByPath: ReadonlyMap<string, string>
    readonly assignedLayerByFile: ReadonlyMap<string, string | null>
    readonly layerRank: ReadonlyMap<string, number>
  },
): EdgeAccounting {
  const accumulators = new Map<string, ModuleAccumulator>()
  for (const moduleId of context.moduleIds) {
    accumulators.set(moduleId, {
      internalEdges: 0,
      outgoingEdges: 0,
      incomingEdges: 0,
      upwardOutgoingEdges: 0,
      cyclicFiles: 0,
    })
  }
  const bump = (moduleId: string, field: keyof ModuleAccumulator, amount: number): void => {
    const current = accumulators.get(moduleId)
    if (current === undefined) return
    accumulators.set(moduleId, { ...current, [field]: current[field] + amount })
  }
  for (const scc of sccs) {
    if (!scc.cyclic) continue
    for (const file of scc.files) bump(moduleByFile.get(file) ?? '', 'cyclicFiles', 1)
  }
  let internalEdges = 0
  let crossModuleEdges = 0
  let upwardEdges = 0
  for (const edge of graph.edges) {
    const fromModule = moduleByFile.get(edge.from)
    const toModule = moduleByFile.get(edge.to)
    if (fromModule === undefined || toModule === undefined) continue
    const fromRank = layerRankOf(
      edge.from,
      context.layerByPath,
      context.assignedLayerByFile,
      context.layerRank,
    )
    const toRank = layerRankOf(
      edge.to,
      context.layerByPath,
      context.assignedLayerByFile,
      context.layerRank,
    )
    if (fromRank !== undefined && toRank !== undefined && toRank < fromRank) {
      upwardEdges += 1
      bump(fromModule, 'upwardOutgoingEdges', 1)
    }
    if (fromModule === toModule) {
      internalEdges += 1
      bump(fromModule, 'internalEdges', 1)
      continue
    }
    crossModuleEdges += 1
    bump(fromModule, 'outgoingEdges', 1)
    bump(toModule, 'incomingEdges', 1)
  }
  return { accumulators, internalEdges, crossModuleEdges, upwardEdges }
}

function emptyComponents(): StructuralDecouplingComponents {
  return {
    boundaryCrossingShare: null,
    upwardLayerShare: null,
    cyclicFileShare: null,
    boundaryPenalty: null,
    upwardPenalty: null,
    cyclicPenalty: null,
  }
}

function computeScore(
  state: {
    readonly measured: boolean
    readonly fileCount: number
    readonly edgeCount: number
    readonly crossModuleEdges: number
    readonly upwardEdges: number
    readonly cyclicFiles: number
  },
  parameters: StructuralDecouplingParameters,
): ScoreState {
  if (!state.measured) return { score: null, penalty: null, components: emptyComponents() }
  const weightSum = parameters.boundaryWeight + parameters.upwardWeight + parameters.cyclicWeight
  const boundaryCrossingShare = state.edgeCount === 0 ? 0 : state.crossModuleEdges / state.edgeCount
  const upwardLayerShare = state.edgeCount === 0 ? 0 : state.upwardEdges / state.edgeCount
  const cyclicFileShare = state.fileCount === 0 ? 0 : state.cyclicFiles / state.fileCount
  const boundaryPenalty = (parameters.boundaryWeight * boundaryCrossingShare) / weightSum
  const upwardPenalty = (parameters.upwardWeight * upwardLayerShare) / weightSum
  const cyclicPenalty = (parameters.cyclicWeight * cyclicFileShare) / weightSum
  const penalty = boundaryPenalty + upwardPenalty + cyclicPenalty
  return {
    score: 1 - penalty,
    penalty,
    components: {
      boundaryCrossingShare,
      upwardLayerShare,
      cyclicFileShare,
      boundaryPenalty,
      upwardPenalty,
      cyclicPenalty,
    },
  }
}

function buildModulesOutput(
  modules: readonly ModuleDraft[],
  accumulators: ReadonlyMap<string, ModuleAccumulator>,
  context: {
    readonly measured: boolean
    readonly edgeCount: number
    readonly fileCount: number
    readonly weightSum: number
    readonly penalty: number | null
  },
  parameters: StructuralDecouplingParameters,
): StructuralDecouplingModule[] {
  const moduleCount = modules.length
  return modules.map((module) => {
    const accumulator = accumulators.get(module.id) ?? {
      internalEdges: 0,
      outgoingEdges: 0,
      incomingEdges: 0,
      upwardOutgoingEdges: 0,
      cyclicFiles: 0,
    }
    if (!context.measured || context.edgeCount === 0 || context.fileCount === 0) {
      const zero = context.measured ? 0 : null
      return {
        id: module.id,
        kind: module.kind,
        layers: module.layers,
        files: module.files,
        internalEdges: accumulator.internalEdges,
        outgoingEdges: accumulator.outgoingEdges,
        incomingEdges: accumulator.incomingEdges,
        upwardOutgoingEdges: accumulator.upwardOutgoingEdges,
        cyclicFiles: accumulator.cyclicFiles,
        boundaryPenalty: zero,
        upwardPenalty: zero,
        cyclicPenalty: zero,
        penaltyContribution: zero,
        scoreContribution: zero === null ? null : 1 / moduleCount,
        penaltyShare: null,
      }
    }
    const boundaryPenalty =
      (parameters.boundaryWeight * accumulator.outgoingEdges) /
      context.edgeCount /
      context.weightSum
    const upwardPenalty =
      (parameters.upwardWeight * accumulator.upwardOutgoingEdges) /
      context.edgeCount /
      context.weightSum
    const cyclicPenalty =
      (parameters.cyclicWeight * accumulator.cyclicFiles) / context.fileCount / context.weightSum
    const penaltyContribution = boundaryPenalty + upwardPenalty + cyclicPenalty
    return {
      id: module.id,
      kind: module.kind,
      layers: module.layers,
      files: module.files,
      internalEdges: accumulator.internalEdges,
      outgoingEdges: accumulator.outgoingEdges,
      incomingEdges: accumulator.incomingEdges,
      upwardOutgoingEdges: accumulator.upwardOutgoingEdges,
      cyclicFiles: accumulator.cyclicFiles,
      boundaryPenalty,
      upwardPenalty,
      cyclicPenalty,
      penaltyContribution,
      scoreContribution: 1 / moduleCount - penaltyContribution,
      penaltyShare:
        context.penalty !== null && context.penalty > 0
          ? penaltyContribution / context.penalty
          : null,
    }
  })
}

function buildAssignments(
  graph: PreparedGraph,
  sccByFile: ReadonlyMap<string, SccRecord>,
  context: {
    readonly declaredLayerByPath: ReadonlyMap<string, string | null>
    readonly layerRank: ReadonlyMap<string, number>
    readonly moduleByFile: ReadonlyMap<string, string>
  },
): StructuralDecouplingFileAssignment[] {
  return graph.paths.map((path) => {
    const scc = sccByFile.get(path)
    const declared = context.declaredLayerByPath.get(path) ?? null
    return {
      path,
      declaredLayer: declared,
      assignedLayer: scc?.assignedLayer ?? null,
      module: context.moduleByFile.get(path) ?? '',
      scc: scc?.id ?? '',
      cyclic: scc?.cyclic ?? false,
      layerConflict: scc?.layerConflict ?? false,
      layerRanked: declared !== null && context.layerRank.has(declared),
    }
  })
}

function buildCounts(
  graph: PreparedGraph,
  state: {
    readonly accounting: EdgeAccounting
    readonly modules: readonly StructuralDecouplingModule[]
    readonly sccs: readonly SccRecord[]
    readonly unrankedLayerFiles: number
  },
): StructuralDecouplingCounts {
  return {
    files: graph.paths.length,
    edges: graph.edges.length,
    internalEdges: state.accounting.internalEdges,
    crossModuleEdges: state.accounting.crossModuleEdges,
    upwardEdges: state.accounting.upwardEdges,
    cyclicFiles: state.sccs.reduce((total, scc) => total + (scc.cyclic ? scc.files.length : 0), 0),
    modules: state.modules.length,
    layerBlocks: state.modules.filter((module) => module.kind === 'layer-block').length,
    unlayeredModules: state.modules.filter((module) => module.kind === 'unlayered-scc').length,
    sccs: state.sccs.length,
    unresolvedDependencies: graph.unresolved.length,
    unrankedLayerFiles: state.unrankedLayerFiles,
    layerConflictSccs: state.sccs.filter((scc) => scc.layerConflict).length,
  }
}

function penaltyValue(
  module: StructuralDecouplingModule | undefined,
  field: 'boundaryPenalty' | 'upwardPenalty' | 'cyclicPenalty',
): number {
  if (module === undefined) return 0
  return module[field] ?? 0
}

function penaltyDelta(
  previous: StructuralDecouplingModule | undefined,
  current: StructuralDecouplingModule | undefined,
  field: 'boundaryPenalty' | 'upwardPenalty' | 'cyclicPenalty',
): number {
  return penaltyValue(current, field) - penaltyValue(previous, field)
}

function moduleChange(
  previous: StructuralDecouplingModule | undefined,
  current: StructuralDecouplingModule | undefined,
  delta: number,
): StructuralDecouplingModuleDelta['change'] {
  if (previous === undefined) return 'added'
  if (current === undefined) return 'removed'
  return delta === 0 ? 'unchanged' : 'changed'
}

function moduleDelta(
  id: string,
  previous: StructuralDecouplingModule | undefined,
  current: StructuralDecouplingModule | undefined,
): StructuralDecouplingModuleDelta {
  const before = previous === undefined ? null : previous.scoreContribution
  const after = current === undefined ? null : current.scoreContribution
  const delta = (after ?? 0) - (before ?? 0)
  return {
    module: id,
    change: moduleChange(previous, current, delta),
    before,
    after,
    delta,
    boundaryDelta: penaltyDelta(previous, current, 'boundaryPenalty'),
    upwardDelta: penaltyDelta(previous, current, 'upwardPenalty'),
    cyclicDelta: penaltyDelta(previous, current, 'cyclicPenalty'),
    fileCountBefore: previous === undefined ? null : previous.files.length,
    fileCountAfter: current === undefined ? null : current.files.length,
  }
}

function comparabilityReason(
  previous: StructuralDecouplingResult,
  parameters: StructuralDecouplingParameters,
  layerOrder: readonly string[],
): string | null {
  if (
    previous.algorithm.id !== STRUCTURAL_DECOUPLING_ALGORITHM.id ||
    previous.algorithm.version !== STRUCTURAL_DECOUPLING_ALGORITHM.version
  )
    return '算法 ID 或版本不同，分数不可直接比较'
  for (const key of ['boundaryWeight', 'upwardWeight', 'cyclicWeight'] as const) {
    if (previous.parameters[key] !== parameters[key]) return '评分权重不同，分数不可直接比较'
  }
  if (
    previous.layerOrder.length !== layerOrder.length ||
    previous.layerOrder.some((layer, index) => layer !== layerOrder[index])
  )
    return '设计规则层序不同，分数不可直接比较'
  if (previous.status !== 'measured') return '前一次结果没有测得分数'
  return null
}

function incomparableChange(
  reason: string,
  scoreBefore: number | null,
  scoreAfter: number | null,
): StructuralDecouplingChange {
  return {
    comparable: false,
    reason,
    scoreBefore,
    scoreAfter,
    scoreDelta: null,
    explainedDelta: null,
    residualDelta: null,
    modules: [],
    topDecrease: [],
    topIncrease: [],
  }
}

function buildChange(
  previous: StructuralDecouplingResult | undefined,
  current: {
    readonly score: number | null
    readonly modules: readonly StructuralDecouplingModule[]
  },
  parameters: StructuralDecouplingParameters,
  layerOrder: readonly string[],
): StructuralDecouplingChange | null {
  if (previous === undefined) return null
  const scoreBefore = previous.score
  const scoreAfter = current.score
  const reason = comparabilityReason(previous, parameters, layerOrder)
  if (reason !== null) return incomparableChange(reason, scoreBefore, scoreAfter)
  if (scoreBefore === null || scoreAfter === null)
    return incomparableChange('前后结果中至少一个没有测得分数', scoreBefore, scoreAfter)
  const previousModules = new Map(previous.modules.map((module) => [module.id, module] as const))
  const currentModules = new Map(current.modules.map((module) => [module.id, module] as const))
  const ids = uniqueSorted([...previousModules.keys(), ...currentModules.keys()])
  const modules = ids
    .map((id) => moduleDelta(id, previousModules.get(id), currentModules.get(id)))
    .sort(
      (left, right) =>
        Math.abs(right.delta) - Math.abs(left.delta) || compareText(left.module, right.module),
    )
  const scoreDelta = scoreAfter - scoreBefore
  const explainedDelta = modules.reduce((total, module) => total + module.delta, 0)
  const limit = parameters.topContributors
  return {
    comparable: true,
    reason: null,
    scoreBefore,
    scoreAfter,
    scoreDelta,
    explainedDelta,
    residualDelta: scoreDelta - explainedDelta,
    modules,
    topDecrease: modules
      .filter((module) => module.delta < 0)
      .sort((left, right) => left.delta - right.delta || compareText(left.module, right.module))
      .slice(0, limit),
    topIncrease: modules
      .filter((module) => module.delta > 0)
      .sort((left, right) => right.delta - left.delta || compareText(left.module, right.module))
      .slice(0, limit),
  }
}

/**
 * Compute the Layered-SCC structural partition and decoupling score for one graph snapshot.
 *
 * Deterministic: node and edge order in the input does not affect modules, assignments, score or
 * change explanation. Every input file appears in exactly one module; isolated nodes are still
 * assigned (by layer, or as their own unlayered SCC module). An empty graph returns
 * `status: 'empty-graph'` and `score: null`. An incomplete graph (explicitly incomplete or with
 * unresolved dependency targets) returns `status: 'incomplete-graph'` and `score: null` while the
 * partition of known files remains visible.
 */
export function structuralDecoupling(input: StructuralDecouplingInput): StructuralDecouplingResult {
  const parameters = resolveParameters(input.parameters)
  const layerOrder = [...input.layerOrder]
  const layerRank = prepareLayerRanks(layerOrder)
  const graph = prepareGraph(input.nodes)
  const empty = graph.paths.length === 0
  const incomplete = input.complete === false || graph.unresolved.length > 0
  const reasons: string[] = []
  if (empty) reasons.push('空图：没有文件节点')
  if (incomplete) {
    if (input.complete === false) reasons.push('依赖图被标记为不完整')
    if (graph.unresolved.length > 0)
      reasons.push('依赖图包含未解析的依赖目标: ' + graph.unresolved.slice(0, 5).join(', '))
  }
  const status: StructuralDecouplingResult['status'] = empty
    ? 'empty-graph'
    : incomplete
      ? 'incomplete-graph'
      : 'measured'
  const assignments = collectLayerAssignments(input.nodes, layerRank)
  const components = computeSccs(graph)
  const sccs = readSccRecords(graph, components, layerRank, assignments.layerByPath)
  const built = buildModules(graph, sccs, layerRank)
  const assignedLayerByFile = new Map<string, string | null>()
  for (const scc of sccs)
    for (const file of scc.files) assignedLayerByFile.set(file, scc.assignedLayer)
  const accounting = accountEdges(graph, built.moduleByFile, sccs, {
    moduleIds: built.modules.map((module) => module.id),
    layerByPath: assignments.layerByPath,
    assignedLayerByFile,
    layerRank,
  })
  const cyclicFiles = sccs.reduce((total, scc) => total + (scc.cyclic ? scc.files.length : 0), 0)
  const measured = status === 'measured'
  const scoreState = computeScore(
    {
      measured,
      fileCount: graph.paths.length,
      edgeCount: graph.edges.length,
      crossModuleEdges: accounting.crossModuleEdges,
      upwardEdges: accounting.upwardEdges,
      cyclicFiles,
    },
    parameters,
  )
  const weightSum = parameters.boundaryWeight + parameters.upwardWeight + parameters.cyclicWeight
  const modules = buildModulesOutput(
    built.modules,
    accounting.accumulators,
    {
      measured,
      edgeCount: graph.edges.length,
      fileCount: graph.paths.length,
      weightSum,
      penalty: scoreState.penalty,
    },
    parameters,
  )
  const sccByFile = new Map<string, SccRecord>()
  for (const scc of sccs) for (const file of scc.files) sccByFile.set(file, scc)
  const fileAssignments = buildAssignments(graph, sccByFile, {
    declaredLayerByPath: assignments.declaredLayerByPath,
    layerRank,
    moduleByFile: built.moduleByFile,
  })
  const counts = buildCounts(graph, {
    accounting,
    modules,
    sccs,
    unrankedLayerFiles: assignments.unrankedLayerFiles,
  })
  const change = buildChange(
    input.previous,
    { score: scoreState.score, modules },
    parameters,
    layerOrder,
  )
  return {
    algorithm: STRUCTURAL_DECOUPLING_ALGORITHM,
    parameters,
    layerOrder,
    status,
    reasons,
    score: scoreState.score,
    penalty: scoreState.penalty,
    components: scoreState.components,
    counts,
    modules,
    assignments: fileAssignments,
    change,
  }
}
