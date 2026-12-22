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

export function architectureFileChanges(stats: string) {
  return stats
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
}

export function compareMeasurements(
  before: Report,
  after: Report,
  changes: ReturnType<typeof architectureFileChanges>,
) {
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

export type Evidence =
  import('../../../packages/forgeloop/src/domain/reliability.js').ArchitectureMetricEvidence
type Values = NonNullable<Evidence['values']>
type Label = Evidence['summary']

export function detail(label: Label, value: number | string) {
  return { label, value: String(value) }
}

export function reading(source: string, summary: Label, values: Values): Evidence {
  return { status: 'partial', source, summary, values }
}

export function percentage(n: number, denominator: number): string {
  return denominator === 0 ? '—' : ((100 * n) / denominator).toFixed(2) + '%'
}

export function graphCatalogEvidence(report: Report): Readonly<Record<string, Evidence>> {
  if (!completeGraph(report)) return {}
  const byFile = new Map(report.moduleGraph.map(({ path, layer }) => [path, layer]))
  const layers = new Map<string, { files: number; outgoing: Map<string, number> }>()
  for (const { layer, dependsOn } of report.moduleGraph) {
    const current = layers.get(layer) ?? { files: 0, outgoing: new Map<string, number>() }
    current.files += 1
    for (const target of dependsOn) {
      const destination = requireValue(byFile.get(target))
      current.outgoing.set(destination, (current.outgoing.get(destination) ?? 0) + 1)
    }
    layers.set(layer, current)
  }
  const source = 'TypeScript · contracts/architecture.json'
  const entries = [...layers].sort(([a], [b]) => a.localeCompare(b))
  const pairs = entries.flatMap(([from, { outgoing }]) =>
    [...outgoing].map(([to, count]) => ({ from, to, count })),
  )
  const edgeCount = pairs.reduce((sum, pair) => sum + pair.count, 0)
  let modularity = 0
  const size = []
  const instability = []
  const cohesion = []
  for (const [layer, { files, outgoing }] of entries) {
    const contained = outgoing.get(layer) ?? 0
    const totalOut = [...outgoing.values()].reduce((sum, n) => sum + n, 0)
    const incoming = pairs.filter(({ to }) => to === layer)
    const totalIn = incoming.reduce((sum, pair) => sum + pair.count, 0)
    const ca = incoming.filter(({ from }) => from !== layer).length
    const ce = outgoing.size - Number(outgoing.has(layer))
    const label: Label = [layer, layer]
    size.push(detail(label, files))
    instability.push(detail(label, ca + ' / ' + ce + ' / ' + percentage(ce, ca + ce)))
    const loops = report.moduleGraph.filter(
      ({ path, layer: nodeLayer, dependsOn }) => nodeLayer === layer && dependsOn.includes(path),
    ).length
    cohesion.push(
      detail(
        label,
        [
          percentage(contained - loops, files * (files - 1)),
          percentage(contained, totalOut),
          totalOut - contained,
        ].join(' / '),
      ),
    )
    if (edgeCount > 0) modularity += contained / edgeCount - (totalIn * totalOut) / edgeCount ** 2
  }
  return {
    'layer-pair-and-node-detail': reading(
      source,
      ['所选提交的非空有向层对。', 'Nonempty directed layer pairs in the selected commit.'],
      pairs.map(({ from, to, count }) => detail([from + ' → ' + to, from + ' → ' + to], count)),
    ),
    'component-size': reading(
      source,
      ['各契约层的 TypeScript 文件数。', 'TypeScript file count by contract layer.'],
      size,
    ),
    instability: reading(
      source,
      ['按相邻契约层计 Ca / Ce / I。', 'Ca / Ce / I by distinct neighboring contract layers.'],
      instability,
    ),
    'cohesion-and-cut-edges': reading(
      source,
      [
        '各契约层的内部密度、依赖内聚率和跨层出边。',
        'Internal density, dependency cohesion and outgoing cross-layer edges by contract layer.',
      ],
      cohesion,
    ),
    ...(edgeCount === 0
      ? {}
      : {
          'clustered-cost-modularity': reading(
            source,
            ['有向模块度 Q 按契约层划分。', 'Directed modularity Q uses the contract layering.'],
            [detail(['有向模块度 Q', 'Directed modularity Q'], modularity.toFixed(4))],
          ),
        }),
  }
}

export function cycleCatalogEvidence(
  before: Report | undefined,
  after: Report,
): Readonly<Record<string, Evidence>> {
  if (!before || !completeGraph(before) || !completeGraph(after)) return {}
  const earlier = before.violations.filter(({ rule }) => rule === 'dependency-cycle')
  const current = after.violations.filter(({ rule }) => rule === 'dependency-cycle')
  const knownCycles = new Set(earlier.map(({ id }) => id))
  const group = new Map<string, string>()
  for (const finding of current) {
    const paths: unknown = JSON.parse(finding.target)
    if (!Array.isArray(paths)) continue
    for (const path of paths) {
      if (typeof path === 'string') group.set(path, finding.id)
    }
  }
  const earlierEdges = edgesFor(before.moduleGraph)
  const closingEdges = after.moduleGraph.flatMap(({ path, dependsOn }) => {
    const component = group.get(path)
    if (component === undefined) return []
    return dependsOn.flatMap((target) =>
      group.get(target) === component && !earlierEdges.has(JSON.stringify([path, target]))
        ? [path + ' → ' + target]
        : [],
    )
  })
  return {
    'cycle-change-detail': reading(
      'Git · TypeScript',
      [
        '和第一父提交比较。闭环边为处于当前循环分量内的新增边。',
        'Compared with the first parent. Closing edges are new edges inside current cyclic components.',
      ],
      [
        detail(['循环分量', 'Cyclic components'], earlier.length + ' → ' + current.length),
        detail(['新增闭环边', 'Added cycle-closing edges'], closingEdges.length),
        detail(
          ['新增循环分量身份', 'New cyclic component identities'],
          current.filter(({ id }) => !knownCycles.has(id)).length,
        ),
        ...closingEdges.slice(0, 5).map((edge) => detail([edge, edge], 1)),
      ],
    ),
  }
}

export interface FindingObservation {
  readonly at: string
  readonly findings: ReadonlySet<string> | null
}

export function findingHistoryEvidence(
  samples: readonly FindingObservation[],
): Readonly<Record<string, Evidence>> {
  const first = samples[0]
  const last = samples.at(-1)
  const covered = samples.filter(({ findings }) => findings !== null).length
  if (!first || !last || covered < 2) return {}
  const distinct = new Set<string>()
  let validIntervals = 0
  let findingMs = 0
  let previous: FindingObservation | undefined
  for (const sample of samples) {
    for (const finding of sample.findings ?? []) distinct.add(finding)
    if (previous?.findings && sample.findings) {
      const elapsed = Date.parse(sample.at) - Date.parse(previous.at)
      if (Number.isFinite(elapsed) && elapsed >= 0) {
        validIntervals += 1
        for (const finding of previous.findings) {
          if (sample.findings.has(finding)) findingMs += elapsed
        }
      }
    }
    previous = sample
  }
  return {
    'finding-lifetime': reading(
      'Git · ' + first.at + ' → ' + last.at,
      [
        '按连续且可比采样点之间的同一违规身份累计观测时长。',
        'Observed durations are attributed to the same finding ID at adjacent comparable samples.',
      ],
      [
        detail(
          ['有效采样点 / 全部采样点', 'Valid snapshots / all snapshots'],
          covered + ' / ' + samples.length,
        ),
        detail(['有效相邻区间', 'Valid adjacent intervals'], validIntervals),
        detail(['不同违规身份', 'Distinct findings'], distinct.size),
        ...(validIntervals === 0
          ? []
          : [
              detail(
                ['观测违规天数', 'Observed finding-days'],
                (findingMs / 86_400_000).toFixed(4),
              ),
            ]),
      ],
    ),
  }
}

export function changeWindowEvidence(
  window: readonly { readonly committedAt: string; readonly files: readonly string[] }[],
): Readonly<Record<string, Evidence>> {
  const first = window[0]
  const last = window.at(-1)
  if (!first || !last) return {}
  const touches = new Map<string, number>()
  const pairs = new Map<string, { readonly a: string; readonly b: string; count: number }>()
  let active = 0
  for (const entry of window) {
    const files = [...new Set(entry.files)].sort()
    if (files.length > 0) active += 1
    for (const [index, file] of files.entries()) {
      touches.set(file, (touches.get(file) ?? 0) + 1)
      for (const other of files.slice(index + 1)) {
        const key = JSON.stringify([file, other])
        const pair = pairs.get(key)
        if (pair) pair.count += 1
        else pairs.set(key, { a: file, b: other, count: 1 })
      }
    }
  }
  const source = 'Git · ' + first.committedAt + ' → ' + last.committedAt
  const hotspots = [...touches].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  const repeated = [...pairs.values()]
    .filter(({ count }) => count >= 2)
    .sort((a, b) => b.count - a.count)
  return {
    'change-concentration': reading(
      source,
      [
        '窗口内活动 TypeScript 文件的提交次数。',
        'Commit counts for active TypeScript files in the window.',
      ],
      [
        detail(
          ['活动源码改动提交 / 全部提交', 'Source-changing commits / all commits'],
          active + ' / ' + window.length,
        ),
        detail(['变更文件数', 'Distinct changed files'], touches.size),
        ...hotspots.slice(0, 5).map(([file, n]) => detail([file, file], n)),
      ],
    ),
    'historical-cochange': reading(
      source,
      [
        '文件对按提交统计。支持度与 Lift 以活动源码提交为分母。',
        'File pairs by commit. Support and lift use source-changing commits.',
      ],
      [
        detail(
          ['共变文件对 / 至少两次的文件对', 'Observed pairs / repeated pairs'],
          pairs.size + ' / ' + repeated.length,
        ),
        ...repeated.slice(0, 5).map(({ a, b, count }) => {
          const countA = requireValue(touches.get(a))
          const countB = requireValue(touches.get(b))
          const name = a + ' ↔ ' + b
          return detail(
            [name, name],
            [
              count + '/' + active,
              'support ' + percentage(count, active),
              'confidence ' + percentage(count, countA) + '/' + percentage(count, countB),
              'Jaccard ' + (count / (countA + countB - count)).toFixed(2),
              'Lift ' + ((active * count) / (countA * countB)).toFixed(2),
            ].join(' · '),
          )
        }),
      ],
    ),
  }
}
