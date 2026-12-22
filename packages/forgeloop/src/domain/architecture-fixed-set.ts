export const FIXED_SET_ALGORITHM_VERSION = 'fixed-set-pc-v1'

export interface FixedSetNode {
  readonly path: string
  readonly layer: string
  readonly dependsOn: readonly string[]
}

export interface FixedSetGraph {
  readonly nodes: readonly FixedSetNode[]
  readonly complete?: boolean
}

export type FixedSetGraphInput = readonly FixedSetNode[] | FixedSetGraph

export interface FixedSetComponent {
  readonly id: string
  readonly files: readonly string[]
}

export interface FixedSetRename {
  readonly from: string
  readonly to: string
}

export type FixedSetRenameRejection =
  | 'source-missing'
  | 'target-missing'
  | 'source-still-present'
  | 'target-already-present'
  | 'ambiguous-target'

export interface FixedSetIgnoredRename extends FixedSetRename {
  readonly reason: FixedSetRenameRejection
}

export interface FixedSetReachablePair {
  readonly from: string
  readonly to: string
}

export interface FixedSetMissingReason {
  readonly code: 'empty-common-set' | 'incomplete-graph'
  readonly message: string
}

export interface FixedSetFileContribution {
  readonly path: string
  readonly layer: string
  readonly newModule: boolean
  readonly addedSource: number
  readonly addedTarget: number
  readonly addedBridge: number
  readonly contribution: number
  readonly removedSource: number
  readonly removedTarget: number
  readonly removedBridge: number
  readonly removedContribution: number
  readonly netContribution: number
}

export interface FixedSetComponentContribution {
  readonly id: string
  readonly addedSource: number
  readonly addedTarget: number
  readonly addedBridge: number
  readonly contribution: number
  readonly removedContribution: number
  readonly netContribution: number
}

export interface FixedSetPropagationCostInput {
  readonly baseline: FixedSetGraphInput
  readonly target: FixedSetGraphInput
  readonly renames?: Readonly<Record<string, string>>
  readonly components?: readonly FixedSetComponent[]
  readonly topLimit?: number
}

export interface FixedSetPropagationCostResult {
  readonly status: 'measured' | 'missing'
  readonly reasons: readonly FixedSetMissingReason[]
  readonly baselineComplete: boolean
  readonly targetComplete: boolean
  readonly selfPairsIncluded: true
  readonly commonModules: readonly string[]
  readonly addedModules: readonly string[]
  readonly removedModules: readonly string[]
  readonly commonModuleCount: number | null
  readonly addedModuleCount: number | null
  readonly removedModuleCount: number | null
  readonly baselineModuleCount: number | null
  readonly targetModuleCount: number | null
  readonly rawReachablePairsBaseline: number | null
  readonly rawReachablePairsTarget: number | null
  readonly rawPcBaseline: number | null
  readonly rawPcTarget: number | null
  readonly rawPcDelta: number | null
  readonly baselineFixedReachablePairs: number | null
  readonly targetFixedReachablePairs: number | null
  readonly pcFixedBaseline: number | null
  readonly pcFixedTarget: number | null
  readonly pcFixedDelta: number | null
  readonly addedReachablePairCount: number | null
  readonly removedReachablePairCount: number | null
  readonly netReachablePairCount: number | null
  readonly addedReachablePairs: readonly FixedSetReachablePair[]
  readonly removedReachablePairs: readonly FixedSetReachablePair[]
  readonly existingModuleNewPaths: readonly FixedSetReachablePair[]
  readonly newModuleIntroducedPaths: readonly FixedSetReachablePair[]
  readonly existingModuleOnlyNewPaths: readonly FixedSetReachablePair[]
  readonly addedModuleReachablePairs: readonly FixedSetReachablePair[]
  readonly removedModuleReachablePairs: readonly FixedSetReachablePair[]
  readonly topContributingFiles: readonly FixedSetFileContribution[]
  readonly topContributingComponents: readonly FixedSetComponentContribution[]
  readonly componentSource: 'declared' | 'layer'
  readonly appliedRenames: readonly FixedSetRename[]
  readonly ignoredRenames: readonly FixedSetIgnoredRename[]
}

const PAIR_SEPARATOR = '\u0000'
const DEFAULT_TOP_LIMIT = 10

interface PreparedGraph {
  readonly nodes: readonly FixedSetNode[]
  readonly byPath: ReadonlyMap<string, FixedSetNode>
  readonly outgoing: ReadonlyMap<string, readonly string[]>
  readonly complete: boolean
  readonly issues: readonly string[]
}

interface RenameResolution {
  readonly baselineIdentity: ReadonlyMap<string, string>
  readonly applied: readonly FixedSetRename[]
  readonly ignored: readonly FixedSetIgnoredRename[]
}

interface ModuleSets {
  readonly common: ReadonlySet<string>
  readonly commonModules: readonly string[]
  readonly addedModules: readonly string[]
  readonly removedModules: readonly string[]
  readonly baselineModuleCount: number
  readonly targetModuleCount: number
}

interface Counts {
  addedSource: number
  addedTarget: number
  addedBridge: number
  removedSource: number
  removedTarget: number
  removedBridge: number
}

interface ContributionContext {
  readonly layer: ReadonlyMap<string, string>
  readonly added: ReadonlySet<string>
}

interface ComponentResolver {
  readonly source: 'declared' | 'layer'
  readonly idOf: (path: string, layer: string) => string | null
}

interface MissingFacts {
  readonly reasons: readonly FixedSetMissingReason[]
  readonly baselineComplete: boolean
  readonly targetComplete: boolean
  readonly moduleSets: ModuleSets | null
  readonly appliedRenames: readonly FixedSetRename[]
  readonly ignoredRenames: readonly FixedSetIgnoredRename[]
  readonly componentSource: 'declared' | 'layer'
}

interface MeasuredFacts {
  readonly baseline: PreparedGraph
  readonly target: PreparedGraph
  readonly sets: ModuleSets
  readonly renames: RenameResolution
  readonly topLimit: number
  readonly resolver: ComponentResolver
}

function compareText(left: string, right: string): number {
  return Number(left > right) - Number(left < right)
}

function isNodeArray(input: FixedSetGraphInput): input is readonly FixedSetNode[] {
  return Array.isArray(input)
}

function prepareGraph(input: FixedSetGraphInput): PreparedGraph {
  const nodes = isNodeArray(input) ? input : input.nodes
  const declaredComplete = isNodeArray(input) ? true : input.complete !== false
  const byPath = new Map<string, FixedSetNode>()
  const issues: string[] = []
  for (const node of nodes) {
    if (byPath.has(node.path)) issues.push('重复模块路径：' + node.path)
    byPath.set(node.path, node)
  }
  const outgoing = new Map<string, readonly string[]>()
  for (const node of nodes) {
    const targets = [...new Set(node.dependsOn)].sort()
    for (const target of targets) {
      if (!byPath.has(target)) issues.push('依赖目标不在模块集合中：' + node.path + ' → ' + target)
    }
    outgoing.set(node.path, targets)
  }
  return { nodes, byPath, outgoing, complete: declaredComplete && issues.length === 0, issues }
}

function closuresOf(graph: PreparedGraph, allowed?: ReadonlySet<string>): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>()
  for (const { path } of graph.nodes) {
    if (allowed !== undefined && !allowed.has(path)) continue
    const visited = new Set([path])
    for (const node of visited) {
      for (const target of graph.outgoing.get(node) ?? []) {
        if (allowed === undefined || allowed.has(target)) visited.add(target)
      }
    }
    result.set(path, visited)
  }
  return result
}

function rawPairCount(closures: ReadonlyMap<string, ReadonlySet<string>>): number {
  let count = 0
  for (const reached of closures.values()) count += reached.size
  return count
}

function identityClosures(
  closures: ReadonlyMap<string, ReadonlySet<string>>,
  identityOf: (path: string) => string,
): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>()
  for (const [path, reached] of closures) {
    const targets = new Set<string>()
    for (const target of reached) targets.add(identityOf(target))
    result.set(identityOf(path), targets)
  }
  return result
}

function pairKey(from: string, to: string): string {
  return from + PAIR_SEPARATOR + to
}

function pairFromKey(key: string): FixedSetReachablePair {
  const index = key.indexOf(PAIR_SEPARATOR)
  return { from: key.slice(0, index), to: key.slice(index + 1) }
}

function sortedPairs(keys: Iterable<string>): FixedSetReachablePair[] {
  return [...keys].sort().map(pairFromKey)
}

function fixedPairKeys(
  identityClosuresByPath: ReadonlyMap<string, ReadonlySet<string>>,
  common: ReadonlySet<string>,
): Set<string> {
  const keys = new Set<string>()
  for (const [from, targets] of identityClosuresByPath) {
    if (!common.has(from)) continue
    for (const to of targets) {
      if (common.has(to)) keys.add(pairKey(from, to))
    }
  }
  return keys
}

function moduleReachablePairKeys(
  identityClosuresByPath: ReadonlyMap<string, ReadonlySet<string>>,
  modules: ReadonlySet<string>,
): Set<string> {
  const keys = new Set<string>()
  for (const [from, targets] of identityClosuresByPath) {
    for (const to of targets) {
      if (modules.has(from) || modules.has(to)) keys.add(pairKey(from, to))
    }
  }
  return keys
}

function splitAddedPairs(
  addedKeys: ReadonlySet<string>,
  restricted: ReadonlyMap<string, ReadonlySet<string>>,
): { readonly mediated: Set<string>; readonly existingOnly: Set<string> } {
  const mediated = new Set<string>()
  const existingOnly = new Set<string>()
  for (const key of addedKeys) {
    const { from, to } = pairFromKey(key)
    if (restricted.get(from)?.has(to) === true) existingOnly.add(key)
    else mediated.add(key)
  }
  return { mediated, existingOnly }
}

function renameRejection(
  baseline: PreparedGraph,
  target: PreparedGraph,
  from: string,
  to: string,
): FixedSetRenameRejection | null {
  if (!baseline.byPath.has(from)) return 'source-missing'
  if (!target.byPath.has(to)) return 'target-missing'
  if (target.byPath.has(from)) return 'source-still-present'
  if (baseline.byPath.has(to)) return 'target-already-present'
  return null
}

function resolveRenames(
  baseline: PreparedGraph,
  target: PreparedGraph,
  renames: Readonly<Record<string, string>> | undefined,
): RenameResolution {
  const entries = Object.entries(renames ?? {})
    .filter(([from, to]) => from !== to)
    .sort(([left], [right]) => compareText(left, right))
  const candidates: FixedSetRename[] = []
  const ignored: FixedSetIgnoredRename[] = []
  for (const [from, to] of entries) {
    const reason = renameRejection(baseline, target, from, to)
    if (reason === null) candidates.push({ from, to })
    else ignored.push({ from, to, reason })
  }
  const claims = new Map<string, number>()
  for (const { to } of candidates) claims.set(to, (claims.get(to) ?? 0) + 1)
  const applied: FixedSetRename[] = []
  for (const candidate of candidates) {
    if ((claims.get(candidate.to) ?? 0) > 1) {
      ignored.push({ ...candidate, reason: 'ambiguous-target' })
    } else {
      applied.push(candidate)
    }
  }
  ignored.sort(
    (left, right) => compareText(left.from, right.from) || compareText(left.to, right.to),
  )
  const baselineIdentity = new Map<string, string>()
  for (const { path } of baseline.nodes) baselineIdentity.set(path, path)
  for (const { from, to } of applied) baselineIdentity.set(from, to)
  return { baselineIdentity, applied, ignored }
}

function moduleSets(
  baseline: PreparedGraph,
  target: PreparedGraph,
  baselineIdentity: ReadonlyMap<string, string>,
): ModuleSets {
  const common = new Set<string>()
  for (const { path } of baseline.nodes) {
    const identity = baselineIdentity.get(path) ?? path
    if (target.byPath.has(identity)) common.add(identity)
  }
  const commonModules = [...common].sort()
  const addedModules = target.nodes
    .map(({ path }) => path)
    .filter((path) => !common.has(path))
    .sort()
  const removedModules = baseline.nodes
    .map(({ path }) => baselineIdentity.get(path) ?? path)
    .filter((identity) => !common.has(identity))
    .sort()
  return {
    common,
    commonModules,
    addedModules,
    removedModules,
    baselineModuleCount: baseline.nodes.length,
    targetModuleCount: target.nodes.length,
  }
}

function emptyCounts(): Counts {
  return {
    addedSource: 0,
    addedTarget: 0,
    addedBridge: 0,
    removedSource: 0,
    removedTarget: 0,
    removedBridge: 0,
  }
}

function countsFor(counts: Map<string, Counts>, path: string): Counts {
  const existing = counts.get(path)
  if (existing !== undefined) return existing
  const created = emptyCounts()
  counts.set(path, created)
  return created
}

function attributePairs(
  keys: Iterable<string>,
  closures: ReadonlyMap<string, ReadonlySet<string>>,
  counts: Map<string, Counts>,
  role: 'added' | 'removed',
): void {
  const sourceKey = role === 'added' ? 'addedSource' : 'removedSource'
  const targetKey = role === 'added' ? 'addedTarget' : 'removedTarget'
  const bridgeKey = role === 'added' ? 'addedBridge' : 'removedBridge'
  for (const key of keys) {
    const { from, to } = pairFromKey(key)
    countsFor(counts, from)[sourceKey] += 1
    countsFor(counts, to)[targetKey] += 1
    for (const bridge of closures.get(from) ?? []) {
      if (bridge === from || bridge === to) continue
      if (closures.get(bridge)?.has(to) === true) countsFor(counts, bridge)[bridgeKey] += 1
    }
  }
}

function fileContributions(
  counts: ReadonlyMap<string, Counts>,
  context: ContributionContext,
): FixedSetFileContribution[] {
  const rows: FixedSetFileContribution[] = []
  for (const [path, value] of counts) {
    const contribution = value.addedSource + value.addedTarget + value.addedBridge
    const removedContribution = value.removedSource + value.removedTarget + value.removedBridge
    rows.push({
      path,
      layer: context.layer.get(path) ?? '',
      newModule: context.added.has(path),
      addedSource: value.addedSource,
      addedTarget: value.addedTarget,
      addedBridge: value.addedBridge,
      contribution,
      removedSource: value.removedSource,
      removedTarget: value.removedTarget,
      removedBridge: value.removedBridge,
      removedContribution,
      netContribution: contribution - removedContribution,
    })
  }
  rows.sort(
    (left, right) => right.contribution - left.contribution || compareText(left.path, right.path),
  )
  return rows
}

function componentResolver(
  components: readonly FixedSetComponent[] | undefined,
): ComponentResolver {
  if (components === undefined) {
    return { source: 'layer', idOf: (_path, layer) => (layer === '' ? null : layer) }
  }
  const byFile = new Map<string, string>()
  for (const component of [...components].sort((left, right) => compareText(left.id, right.id))) {
    for (const file of component.files) {
      if (!byFile.has(file)) byFile.set(file, component.id)
    }
  }
  return { source: 'declared', idOf: (path) => byFile.get(path) ?? null }
}

function componentContributions(
  files: readonly FixedSetFileContribution[],
  resolver: ComponentResolver,
  limit: number,
): FixedSetComponentContribution[] {
  const totals = new Map<string, Counts>()
  for (const file of files) {
    const id = resolver.idOf(file.path, file.layer)
    if (id === null) continue
    const total = countsFor(totals, id)
    total.addedSource += file.addedSource
    total.addedTarget += file.addedTarget
    total.addedBridge += file.addedBridge
    total.removedSource += file.removedSource
    total.removedTarget += file.removedTarget
    total.removedBridge += file.removedBridge
  }
  const rows: FixedSetComponentContribution[] = []
  for (const [id, total] of totals) {
    const contribution = total.addedSource + total.addedTarget + total.addedBridge
    if (contribution === 0) continue
    const removedContribution = total.removedSource + total.removedTarget + total.removedBridge
    rows.push({
      id,
      addedSource: total.addedSource,
      addedTarget: total.addedTarget,
      addedBridge: total.addedBridge,
      contribution,
      removedContribution,
      netContribution: contribution - removedContribution,
    })
  }
  rows.sort(
    (left, right) => right.contribution - left.contribution || compareText(left.id, right.id),
  )
  return rows.slice(0, limit)
}

function readTopLimit(value: number | undefined): number {
  if (value === undefined) return DEFAULT_TOP_LIMIT
  if (!Number.isInteger(value) || value < 1) throw new Error('topLimit 必须是正整数')
  return value
}

function incompleteGraphReasons(
  baseline: PreparedGraph,
  target: PreparedGraph,
): FixedSetMissingReason[] {
  const reasons: FixedSetMissingReason[] = []
  if (!baseline.complete) {
    reasons.push({
      code: 'incomplete-graph',
      message: '基线依赖图不完整：' + (baseline.issues.join('；') || '评估未提供完整依赖图'),
    })
  }
  if (!target.complete) {
    reasons.push({
      code: 'incomplete-graph',
      message: '目标依赖图不完整：' + (target.issues.join('；') || '评估未提供完整依赖图'),
    })
  }
  return reasons
}

interface MissingModuleFields {
  readonly commonModules: readonly string[]
  readonly addedModules: readonly string[]
  readonly removedModules: readonly string[]
  readonly commonModuleCount: number | null
  readonly addedModuleCount: number | null
  readonly removedModuleCount: number | null
  readonly baselineModuleCount: number | null
  readonly targetModuleCount: number | null
}

function missingModuleFields(sets: ModuleSets | null): MissingModuleFields {
  if (sets === null) {
    return {
      commonModules: [],
      addedModules: [],
      removedModules: [],
      commonModuleCount: null,
      addedModuleCount: null,
      removedModuleCount: null,
      baselineModuleCount: null,
      targetModuleCount: null,
    }
  }
  return {
    commonModules: sets.commonModules,
    addedModules: sets.addedModules,
    removedModules: sets.removedModules,
    commonModuleCount: sets.commonModules.length,
    addedModuleCount: sets.addedModules.length,
    removedModuleCount: sets.removedModules.length,
    baselineModuleCount: sets.baselineModuleCount,
    targetModuleCount: sets.targetModuleCount,
  }
}

function missingResult(facts: MissingFacts): FixedSetPropagationCostResult {
  return {
    status: 'missing',
    reasons: facts.reasons,
    baselineComplete: facts.baselineComplete,
    targetComplete: facts.targetComplete,
    selfPairsIncluded: true,
    ...missingModuleFields(facts.moduleSets),
    rawReachablePairsBaseline: null,
    rawReachablePairsTarget: null,
    rawPcBaseline: null,
    rawPcTarget: null,
    rawPcDelta: null,
    baselineFixedReachablePairs: null,
    targetFixedReachablePairs: null,
    pcFixedBaseline: null,
    pcFixedTarget: null,
    pcFixedDelta: null,
    addedReachablePairCount: null,
    removedReachablePairCount: null,
    netReachablePairCount: null,
    addedReachablePairs: [],
    removedReachablePairs: [],
    existingModuleNewPaths: [],
    newModuleIntroducedPaths: [],
    existingModuleOnlyNewPaths: [],
    addedModuleReachablePairs: [],
    removedModuleReachablePairs: [],
    topContributingFiles: [],
    topContributingComponents: [],
    componentSource: facts.componentSource,
    appliedRenames: facts.appliedRenames,
    ignoredRenames: facts.ignoredRenames,
  }
}

function measuredResult(facts: MeasuredFacts): FixedSetPropagationCostResult {
  const { baseline, target, sets, renames, topLimit, resolver } = facts
  const baselineClosures = closuresOf(baseline)
  const targetClosures = closuresOf(target)
  const identityOf = (path: string): string => renames.baselineIdentity.get(path) ?? path
  const baselineIdentityClosures = identityClosures(baselineClosures, identityOf)
  const baselineFixedKeys = fixedPairKeys(baselineIdentityClosures, sets.common)
  const targetFixedKeys = fixedPairKeys(targetClosures, sets.common)
  const addedKeys = new Set([...targetFixedKeys].filter((key) => !baselineFixedKeys.has(key)))
  const removedKeys = new Set([...baselineFixedKeys].filter((key) => !targetFixedKeys.has(key)))
  const split = splitAddedPairs(addedKeys, closuresOf(target, sets.common))
  const addedModuleSet = new Set(sets.addedModules)
  const removedModuleSet = new Set(sets.removedModules)
  const addedModuleKeys = moduleReachablePairKeys(targetClosures, addedModuleSet)
  const removedModuleKeys = moduleReachablePairKeys(baselineIdentityClosures, removedModuleSet)
  const counts = new Map<string, Counts>()
  attributePairs(addedKeys, targetClosures, counts, 'added')
  attributePairs(removedKeys, baselineIdentityClosures, counts, 'removed')
  const layer = new Map<string, string>()
  for (const { path, layer: name } of baseline.nodes) layer.set(identityOf(path), name)
  for (const { path, layer: name } of target.nodes) layer.set(path, name)
  const files = fileContributions(counts, { layer, added: addedModuleSet })
  const baselineRaw = rawPairCount(baselineClosures)
  const targetRaw = rawPairCount(targetClosures)
  const rawPcBaseline = baselineRaw / baseline.nodes.length ** 2
  const rawPcTarget = targetRaw / target.nodes.length ** 2
  const size = sets.commonModules.length
  const pcFixedBaseline = baselineFixedKeys.size / size ** 2
  const pcFixedTarget = targetFixedKeys.size / size ** 2
  return {
    status: 'measured',
    reasons: [],
    baselineComplete: true,
    targetComplete: true,
    selfPairsIncluded: true,
    commonModules: sets.commonModules,
    addedModules: sets.addedModules,
    removedModules: sets.removedModules,
    commonModuleCount: size,
    addedModuleCount: sets.addedModules.length,
    removedModuleCount: sets.removedModules.length,
    baselineModuleCount: baseline.nodes.length,
    targetModuleCount: target.nodes.length,
    rawReachablePairsBaseline: baselineRaw,
    rawReachablePairsTarget: targetRaw,
    rawPcBaseline,
    rawPcTarget,
    rawPcDelta: rawPcTarget - rawPcBaseline,
    baselineFixedReachablePairs: baselineFixedKeys.size,
    targetFixedReachablePairs: targetFixedKeys.size,
    pcFixedBaseline,
    pcFixedTarget,
    pcFixedDelta: pcFixedTarget - pcFixedBaseline,
    addedReachablePairCount: addedKeys.size,
    removedReachablePairCount: removedKeys.size,
    netReachablePairCount: addedKeys.size - removedKeys.size,
    addedReachablePairs: sortedPairs(addedKeys),
    removedReachablePairs: sortedPairs(removedKeys),
    existingModuleNewPaths: sortedPairs(addedKeys),
    newModuleIntroducedPaths: sortedPairs(split.mediated),
    existingModuleOnlyNewPaths: sortedPairs(split.existingOnly),
    addedModuleReachablePairs: sortedPairs(addedModuleKeys),
    removedModuleReachablePairs: sortedPairs(removedModuleKeys),
    topContributingFiles: files.filter(({ contribution }) => contribution > 0).slice(0, topLimit),
    topContributingComponents: componentContributions(files, resolver, topLimit),
    componentSource: resolver.source,
    appliedRenames: renames.applied,
    ignoredRenames: renames.ignored,
  }
}

/**
 * 固定集合传播成本（Fixed-set Propagation Cost）。
 *
 * 设 G0 为基线依赖图、G1 为目标依赖图，S = V(G0) ∩ V(G1)（按已确认的文件重命名对齐，
 * 共同模块以 G1 路径为规范身份）。可达性在各自完整图上计算，路径可以经过 S 之外的模块；
 * 闭包包含起点自身，因此自可达对计入，口径与既有全图 PC（reachablePairs / n²）一致。
 * PC_fixed(G0) 与 PC_fixed(G1) 的分子都是两端点均落在 S 内的可达有向对数量，分母为 |S|²。
 *
 * - addedReachablePairs / removedReachablePairs：S×S 内新增、消除的可达有向对。
 * - existingModuleNewPaths：原有模块之间的新增传播路径，等同于 addedReachablePairs。
 * - newModuleIntroducedPaths：新增可达对中，在 G1 里必须经过新增模块才能到达的那部分。
 * - existingModuleOnlyNewPaths：新增可达对中，只用共同模块即可到达的那部分；
 *   与 newModuleIntroducedPaths 互斥且并集为 addedReachablePairs。
 * - addedModuleReachablePairs / removedModuleReachablePairs：G1 / G0 中至少一端为
 *   新增 / 删除模块的可达有向对（含该模块自身的自可达对）。
 * - topContributingFiles / topContributingComponents：按新增可达对归因排序的贡献者。
 *   每个新增对给起点计 addedSource、终点计 addedTarget、中间节点计 addedBridge
 *   （在 G1 中 u 可达该节点且该节点可达 v）；贡献值为三者之和，净贡献再减去消除对
 *   在 G0 中的同口径归因。组件默认按 layer 聚合，传入 components 时按声明文件归属聚合。
 *
 * 重命名只在可确认时生效：from 在 G0 存在、to 在 G1 存在、from 已不在 G1、
 * to 原先不在 G0、且没有多个 from 指向同一 to；其余条目列入 ignoredRenames 而不建立关联。
 * 未提供映射的删除 + 新增不会被当作重命名。
 *
 * 两图任一不完整（complete 为 false，或存在重复路径、悬空依赖目标）或共同集合为空时，
 * status 为 'missing'，全部成本与可达对数值为 null（不返回 0），reasons 给出原因；
 * 共同集合为空时仍如实返回模块集合计数，不完整图则不返回任何模块计数。
 */
export function fixedSetPropagationCost(
  input: FixedSetPropagationCostInput,
): FixedSetPropagationCostResult {
  const baseline = prepareGraph(input.baseline)
  const target = prepareGraph(input.target)
  const topLimit = readTopLimit(input.topLimit)
  const resolver = componentResolver(input.components)
  const incomplete = incompleteGraphReasons(baseline, target)
  if (incomplete.length > 0) {
    return missingResult({
      reasons: incomplete,
      baselineComplete: baseline.complete,
      targetComplete: target.complete,
      moduleSets: null,
      appliedRenames: [],
      ignoredRenames: [],
      componentSource: resolver.source,
    })
  }
  const renames = resolveRenames(baseline, target, input.renames)
  const sets = moduleSets(baseline, target, renames.baselineIdentity)
  if (sets.commonModules.length === 0) {
    return missingResult({
      reasons: [
        {
          code: 'empty-common-set',
          message: '两个版本的共同模块集合为空，固定集合传播成本无法计算',
        },
      ],
      baselineComplete: true,
      targetComplete: true,
      moduleSets: sets,
      appliedRenames: renames.applied,
      ignoredRenames: renames.ignored,
      componentSource: resolver.source,
    })
  }
  return measuredResult({ baseline, target, sets, renames, topLimit, resolver })
}
