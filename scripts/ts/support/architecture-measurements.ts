import type { inspectArchitecture } from './architecture.ts'
import { architectureFitness } from './architecture-history.ts'
import { requireValue } from './runtime.ts'

type Report = ReturnType<typeof inspectArchitecture>
type Graph = Report['moduleGraph']

export function completeGraph(report: Report): boolean {
  const readings = architectureFitness(report.status === 'unavailable' ? null : report.violations)
  return readings.some(({ id, status }) => id === 'scope-integrity' && status === 'passed')
}

function closure(start: string, outgoing: ReadonlyMap<string, readonly string[]>): Set<string> {
  const visited = new Set([start])
  for (const node of visited) {
    for (const target of requireValue(outgoing.get(node))) visited.add(target)
  }
  return visited
}

function stronglyConnected(reaches: ReadonlyMap<string, ReadonlySet<string>>): string[][] {
  const groups: string[][] = []
  const assigned = new Set<string>()
  for (const [node, targets] of reaches) {
    if (assigned.has(node)) continue
    const group = [...targets].filter((target) => requireValue(reaches.get(target)).has(node))
    for (const member of group) assigned.add(member)
    groups.push(group)
  }
  return groups
}

function dependencyDepth(
  groups: readonly (readonly string[])[],
  outgoing: ReadonlyMap<string, readonly string[]>,
): number {
  const componentByPath = new Map(
    groups.flatMap((group, index) => group.map((path) => [path, index] as const)),
  )
  const depths = new Map<number, number>()
  function depth(index: number): number {
    const cached = depths.get(index)
    if (cached !== undefined) return cached
    let longest = 0
    for (const path of requireValue(groups[index])) {
      for (const target of requireValue(outgoing.get(path))) {
        const next = requireValue(componentByPath.get(target))
        if (next !== index) longest = Math.max(longest, 1 + depth(next))
      }
    }
    depths.set(index, longest)
    return longest
  }
  return groups.reduce((longest, _, index) => Math.max(longest, depth(index)), 0)
}

export function graphMeasurements(report: Report) {
  if (!completeGraph(report)) return {}
  const modules = report.moduleGraph
  const count = modules.length
  const layerByPath = new Map(modules.map(({ path, layer }) => [path, layer]))
  const outgoing = new Map(modules.map(({ path, dependsOn }) => [path, dependsOn]))
  const reaches = new Map(modules.map(({ path }) => [path, closure(path, outgoing)]))
  const fanIn = new Map(modules.map(({ path }) => [path, 0]))
  const impact = new Map(fanIn)
  let reachablePairs = 0
  let withinLayerEdges = 0
  let directNonSelf = 0
  let maxFanOut = 0
  for (const { path, layer, dependsOn } of modules) {
    let fanOut = 0
    for (const target of dependsOn) {
      if (layerByPath.get(target) === layer) withinLayerEdges += 1
      if (target === path) continue
      fanIn.set(target, requireValue(fanIn.get(target)) + 1)
      fanOut += 1
    }
    directNonSelf += fanOut
    maxFanOut = Math.max(maxFanOut, fanOut)
    const reached = requireValue(reaches.get(path))
    reachablePairs += reached.size
    for (const target of reached) {
      if (target !== path) impact.set(target, requireValue(impact.get(target)) + 1)
    }
  }
  const groups = stronglyConnected(reaches)
  const cycles = groups.filter(
    (group) =>
      group.length > 1 || group.some((path) => outgoing.get(path)?.includes(path) === true),
  )
  const maximum = (values: Iterable<number>) => {
    let max = 0
    for (const value of values) max = Math.max(max, value)
    return max
  }
  const cyclicModules = cycles.reduce((sum, group) => sum + group.length, 0)
  return {
    layers: report.layerCount,
    withinLayerEdges,
    density: count < 2 ? null : directNonSelf / (count * (count - 1)),
    averageFanOut: count === 0 ? null : directNonSelf / count,
    maxFanIn: maximum(fanIn.values()),
    maxFanOut,
    maxPropagationImpact: maximum(impact.values()),
    propagationCost: count === 0 ? null : reachablePairs / count ** 2,
    reachablePairs,
    maximumCycleSize: maximum(cycles.map((group) => group.length)),
    cyclicModules,
    cyclicModuleRatio: count === 0 ? null : cyclicModules / count,
    crossLayerCycles: cycles.filter(
      (group) => new Set(group.map((path) => layerByPath.get(path))).size > 1,
    ).length,
    longestDependencyPath: dependencyDepth(groups, outgoing),
  }
}

function edgesFor(graph: Graph) {
  return new Set(
    graph.flatMap(({ path, dependsOn }) =>
      dependsOn.map((target) => JSON.stringify([path, target])),
    ),
  )
}

function differenceCount(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  let count = 0
  for (const key of left) if (!right.has(key)) count += 1
  return count
}

export function compareMeasurements(before: Report, after: Report, stats: string) {
  const changes = stats
    .split('\0')
    .filter(Boolean)
    .flatMap((item) => {
      const match = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(item)
      if (!match) throw new Error('无法解析 Git numstat')
      const [, added, removed, path] = match
      return path?.endsWith('.ts') === true
        ? [{ path, added: Number(added), removed: Number(removed) }]
        : []
    })
  const churnKnown = changes.every(
    ({ added, removed }) => Number.isSafeInteger(added) && Number.isSafeInteger(removed),
  )
  const churn = {
    changedFiles: changes.length,
    linesAdded: churnKnown ? changes.reduce((sum, change) => sum + change.added, 0) : null,
    linesRemoved: churnKnown ? changes.reduce((sum, change) => sum + change.removed, 0) : null,
  }
  if (!completeGraph(before) || !completeGraph(after)) return churn
  const beforeLayers = new Map(before.moduleGraph.map(({ path, layer }) => [path, layer]))
  const afterLayers = new Map(after.moduleGraph.map(({ path, layer }) => [path, layer]))
  const touched = new Set(
    changes.flatMap(({ path }) => {
      const result: string[] = []
      const previous = beforeLayers.get(path)
      const current = afterLayers.get(path)
      if (previous !== undefined) result.push(previous)
      if (current !== undefined) result.push(current)
      return result
    }),
  )
  const leftEdges = edgesFor(before.moduleGraph)
  const rightEdges = edgesFor(after.moduleGraph)
  const addedEdges = differenceCount(rightEdges, leftEdges)
  const unionSize = leftEdges.size + addedEdges
  const leftViolations = new Set(before.violations.map(({ id }) => id))
  const rightViolations = new Set(after.violations.map(({ id }) => id))
  const introducedViolations = differenceCount(rightViolations, leftViolations)
  return {
    ...churn,
    changedLayers: touched.size,
    edgesAdded: addedEdges,
    edgesRemoved: differenceCount(leftEdges, rightEdges),
    'edge-jaccard': unionSize === 0 ? null : (rightEdges.size - addedEdges) / unionSize,
    introducedViolations,
    persistentViolations: rightViolations.size - introducedViolations,
    resolvedViolations: differenceCount(leftViolations, rightViolations),
  }
}
