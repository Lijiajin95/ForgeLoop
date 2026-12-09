import { measureDependencies } from './architecture.ts'
import { arrayFieldOf, recordOf, requireValue, stringFieldOf } from './runtime.ts'

interface Edge {
  readonly source: string
  readonly target: string
}

function digestOf(record: Record<string, unknown>, key: string): string {
  const value = stringFieldOf(record, key)
  if (!/^[a-f0-9]{64}$/.test(value)) throw new Error('无效的 ' + key)
  return value
}

function readSnapshot(value: unknown) {
  const record = recordOf(value, '架构报告')
  if (record['kind'] !== 'architecture-report' || record['schemaVersion'] !== 1) {
    throw new Error('不支持的架构报告版本')
  }
  return record
}

function readGraph(report: Record<string, unknown>) {
  const modules = arrayFieldOf(report, 'moduleGraph').map((value) => {
    const node = recordOf(value, '模块')
    return {
      path: stringFieldOf(node, 'path'),
      layer: stringFieldOf(node, 'layer'),
      dependsOn: arrayFieldOf(node, 'dependsOn'),
    }
  })
  if (modules.length === 0) throw new Error('架构报告缺少模块图')
  const paths = new Set(modules.map(({ path }) => path))
  if (paths.size !== modules.length) throw new Error('架构报告含重复模块')
  const edges = new Map<string, Edge>()
  const nodes = modules.map(({ path: source, layer, dependsOn }) => {
    const targets = new Set<string>()
    for (const target of dependsOn) {
      if (typeof target !== 'string' || !paths.has(target)) {
        throw new Error('架构报告含无效依赖目标：' + source)
      }
      edges.set(JSON.stringify([source, target]), { source, target })
      targets.add(target)
    }
    return { path: source, layer, dependsOn: [...targets] }
  })
  return { modules: nodes, edges }
}

function readFindings(report: Record<string, unknown>) {
  const findings = new Map<string, Record<string, unknown> & { rule: string }>()
  for (const raw of arrayFieldOf(report, 'violations')) {
    const record = recordOf(raw, '架构违规')
    const id = digestOf(record, 'id')
    for (const key of ['rule', 'source', 'target', 'message']) stringFieldOf(record, key)
    if (findings.has(id)) throw new Error('架构报告含重复违规标识')
    findings.set(id, { ...record, rule: stringFieldOf(record, 'rule') })
  }
  if ((report['status'] === 'passed') !== (findings.size === 0)) {
    throw new Error('架构报告结论和违规清单不一致')
  }
  return findings
}

function select<T>(entries: ReadonlyMap<string, T>, predicate: (key: string) => boolean): T[] {
  return [...entries].filter(([key]) => predicate(key)).map(([, value]) => value)
}

const coverageRules = ['unassigned-layer', 'empty-layer', 'unresolved-import', 'outside-source']

const fitnessDefinitions = [
  { id: 'dependency-direction', label: '禁止的层间依赖', rules: ['dependency-direction'] },
  { id: 'dependency-cycle', label: '循环依赖分量', rules: ['dependency-cycle'] },
  { id: 'forbidden-module', label: '禁止的宿主模块依赖', rules: ['forbidden-module'] },
  { id: 'scope-integrity', label: '结构扫描缺口', rules: coverageRules },
]

export function architectureFitness(findings: readonly { readonly rule: string }[] | null) {
  const incomplete = findings?.some(({ rule }) => coverageRules.includes(rule)) === true
  return fitnessDefinitions.map(({ id, label, rules }) => {
    const count = findings?.filter(({ rule }) => rules.includes(rule)).length ?? null
    const observed = incomplete && id !== 'scope-integrity' && count === 0 ? null : count
    return {
      id,
      label,
      threshold: 0,
      observed,
      status: observed === null ? 'unavailable' : observed === 0 ? 'passed' : 'violated',
    } as const
  })
}

function countDelta(baseline: number, candidate: number) {
  return { baseline, candidate, delta: candidate - baseline }
}

function graphMetrics(graph: ReturnType<typeof readGraph>) {
  const counts = measureDependencies(graph.modules)
  return {
    ...counts,
    crossLayerShare:
      counts.dependencyCount === 0
        ? null
        : counts.crossLayerDependencyCount / counts.dependencyCount,
  }
}

function compareMetrics(before: ReturnType<typeof readGraph>, after: ReturnType<typeof readGraph>) {
  const baseline = graphMetrics(before)
  const candidate = graphMetrics(after)
  const beforeShare = baseline.crossLayerShare
  const afterShare = candidate.crossLayerShare
  return {
    moduleCount: countDelta(baseline.moduleCount, candidate.moduleCount),
    dependencyCount: countDelta(baseline.dependencyCount, candidate.dependencyCount),
    crossLayerDependencyCount: countDelta(
      baseline.crossLayerDependencyCount,
      candidate.crossLayerDependencyCount,
    ),
    crossLayerShare: {
      baseline: beforeShare,
      candidate: afterShare,
      delta: beforeShare === null || afterShare === null ? null : afterShare - beforeShare,
    },
  }
}

function layerPairCounts(graph: ReturnType<typeof readGraph>) {
  const layers = new Map(graph.modules.map(({ path, layer }) => [path, layer]))
  const pairs = new Map<string, { from: string; to: string; count: number }>()
  for (const { source, target } of graph.edges.values()) {
    const from = requireValue(layers.get(source))
    const to = requireValue(layers.get(target))
    const key = JSON.stringify([from, to])
    const current = pairs.get(key)
    if (current) current.count += 1
    else pairs.set(key, { from, to, count: 1 })
  }
  return pairs
}

function compareLayerPairs(
  before: ReturnType<typeof readGraph>,
  after: ReturnType<typeof readGraph>,
) {
  const baseline = layerPairCounts(before)
  const candidate = layerPairCounts(after)
  const keys = new Set([...baseline.keys(), ...candidate.keys()])
  return [...keys].sort().map((key) => {
    const left = baseline.get(key)
    const right = candidate.get(key)
    const { from, to } = requireValue(left ?? right)
    return { from, to, ...countDelta(left?.count ?? 0, right?.count ?? 0) }
  })
}

function compareFitness(
  before: ReturnType<typeof readFindings>,
  after: ReturnType<typeof readFindings>,
) {
  const candidate = architectureFitness([...after.values()])
  return architectureFitness([...before.values()]).map((baseline, index) => {
    const { id, label, threshold } = baseline
    const current = requireValue(candidate[index])
    return {
      id,
      label,
      threshold,
      baseline: { observed: baseline.observed, status: baseline.status },
      candidate: { observed: current.observed, status: current.status },
    }
  })
}

export function compareArchitectureReports(baselineValue: unknown, candidateValue: unknown) {
  const baseline = readSnapshot(baselineValue)
  const candidate = readSnapshot(candidateValue)
  const format = { kind: 'architecture-comparison', schemaVersion: 1 } as const
  if (baseline['status'] === 'unavailable' || candidate['status'] === 'unavailable') {
    return { ...format, status: 'incomparable', reason: 'scan-unavailable' } as const
  }
  for (const report of [baseline, candidate]) {
    if (report['status'] !== 'passed' && report['status'] !== 'violations') {
      throw new Error('不支持的架构报告结论')
    }
  }
  const policySha256 = digestOf(candidate, 'policySha256')
  if (digestOf(baseline, 'policySha256') !== policySha256) {
    return { ...format, status: 'incomparable', reason: 'policy-changed' } as const
  }
  const checkerSha256 = digestOf(candidate, 'checkerSha256')
  if (digestOf(baseline, 'checkerSha256') !== checkerSha256) {
    return { ...format, status: 'incomparable', reason: 'checker-changed' } as const
  }
  const before = readGraph(baseline)
  const after = readGraph(candidate)
  const added = select(after.edges, (key) => !before.edges.has(key))
  const removed = select(before.edges, (key) => !after.edges.has(key))
  const beforeFindings = readFindings(baseline)
  const afterFindings = readFindings(candidate)
  return {
    ...format,
    status: 'compared',
    policySha256,
    checkerSha256,
    baselineSourceSha256: digestOf(baseline, 'sourceSha256'),
    candidateSourceSha256: digestOf(candidate, 'sourceSha256'),
    metrics: compareMetrics(before, after),
    edgeChanges: {
      added: added.length,
      removed: removed.length,
      retained: after.edges.size - added.length,
    },
    layerPairs: compareLayerPairs(before, after),
    fitnessFunctions: compareFitness(beforeFindings, afterFindings),
    edges: { added, removed },
    violations: {
      introduced: select(afterFindings, (key) => !beforeFindings.has(key)),
      persistent: select(afterFindings, (key) => beforeFindings.has(key)),
      resolved: select(beforeFindings, (key) => !afterFindings.has(key)),
    },
  } as const
}

type Comparison = ReturnType<typeof compareArchitectureReports>

const reasonLabels: Record<Extract<Comparison, { status: 'incomparable' }>['reason'], string> = {
  'scan-unavailable': '基线或候选无法评估',
  'policy-changed': '规则版本不同',
  'checker-changed': '检查器版本不同',
}

function signed(value: number): string {
  return value > 0 ? '+' + String(value) : String(value)
}

function percent(value: number | null): string {
  return value === null ? '—' : (value * 100).toFixed(2) + '%'
}

function percentagePoints(value: number | null): string {
  if (value === null) return '—'
  const points = (value * 100).toFixed(2)
  return (Number(points) > 0 ? '+' : '') + points + ' 个百分点'
}

function row(label: string, baseline: number, candidate: number, delta: number): string {
  return ['|', label, '|', baseline, '|', candidate, '|', signed(delta), '|'].join(' ')
}

function fitnessLabel(
  reading: Pick<ReturnType<typeof architectureFitness>[number], 'observed' | 'status'>,
): string {
  if (reading.observed === null) return '未评估'
  return String(reading.observed) + (reading.status === 'passed' ? '（通过）' : '（违规）')
}

function markdownCell(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replace(/[\\|`*_[\]]/g, '\\$&')
    .replace(/[\r\n]/g, ' ')
}

export function architectureComparisonMarkdown(comparison: Comparison): string {
  const title = '# 架构演进比较'
  if (comparison.status === 'incomparable') {
    return title + '\n\n无法比较。' + reasonLabels[comparison.reason] + '。\n'
  }
  const { metrics, edgeChanges, violations } = comparison
  const countRows = [
    row(
      '模块数',
      metrics.moduleCount.baseline,
      metrics.moduleCount.candidate,
      metrics.moduleCount.delta,
    ),
    row(
      '依赖边',
      metrics.dependencyCount.baseline,
      metrics.dependencyCount.candidate,
      metrics.dependencyCount.delta,
    ),
    row(
      '跨层依赖边',
      metrics.crossLayerDependencyCount.baseline,
      metrics.crossLayerDependencyCount.candidate,
      metrics.crossLayerDependencyCount.delta,
    ),
  ]
  const share = metrics.crossLayerShare
  const changedPairs = comparison.layerPairs.filter(({ delta }) => delta !== 0)
  return [
    title,
    '',
    '- 基线源码摘要 `' + comparison.baselineSourceSha256 + '`',
    '- 候选源码摘要 `' + comparison.candidateSourceSha256 + '`',
    '- 规则摘要 `' + comparison.policySha256 + '`',
    '- 检查器摘要 `' + comparison.checkerSha256 + '`',
    '',
    '## 结构度量',
    '',
    '| 指标 | 基线 | 候选 | 差值 |',
    '| --- | ---: | ---: | ---: |',
    ...countRows,
    '| 跨层依赖占比 | ' +
      percent(share.baseline) +
      ' | ' +
      percent(share.candidate) +
      ' | ' +
      percentagePoints(share.delta) +
      ' |',
    '',
    '跨层依赖占比为跨层依赖边除以全部已识别依赖边。无依赖时占比未定义。',
    '',
    '依赖边新增 ' +
      edgeChanges.added +
      ' 条，删除 ' +
      edgeChanges.removed +
      ' 条，保留 ' +
      edgeChanges.retained +
      ' 条。',
    '',
    ...layerPairRows(changedPairs),
    '## 架构适应度函数',
    '',
    '| 检查 | 允许上限 | 基线 | 候选 |',
    '| --- | ---: | ---: | ---: |',
    ...comparison.fitnessFunctions.map(
      ({ label, threshold, baseline, candidate }) =>
        '| ' +
        label +
        ' | ≤ ' +
        threshold +
        ' | ' +
        fitnessLabel(baseline) +
        ' | ' +
        fitnessLabel(candidate) +
        ' |',
    ),
    '',
    '违规新增 ' +
      violations.introduced.length +
      ' 项，持续 ' +
      violations.persistent.length +
      ' 项，消除 ' +
      violations.resolved.length +
      ' 项。',
    '',
  ].join('\n')
}

function layerPairRows(
  pairs: readonly {
    from: string
    to: string
    baseline: number
    candidate: number
    delta: number
  }[],
): string[] {
  if (pairs.length === 0) return []
  return [
    '## 有变化的层间与层内依赖',
    '',
    '| 依赖方向 | 基线 | 候选 | 差值 |',
    '| --- | ---: | ---: | ---: |',
    ...pairs.map(({ from, to, baseline, candidate, delta }) =>
      row(markdownCell(from) + ' → ' + markdownCell(to), baseline, candidate, delta),
    ),
    '',
  ]
}
