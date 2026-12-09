import { arrayFieldOf, recordOf, stringFieldOf } from './runtime.ts'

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

function readEdges(report: Record<string, unknown>): ReadonlyMap<string, Edge> {
  const modules = arrayFieldOf(report, 'moduleGraph').map((value) => recordOf(value, '模块'))
  if (modules.length === 0) throw new Error('架构报告缺少模块图')
  const paths = new Set(modules.map((node) => stringFieldOf(node, 'path')))
  if (paths.size !== modules.length) throw new Error('架构报告含重复模块')
  const edges = new Map<string, Edge>()
  for (const node of modules) {
    const source = stringFieldOf(node, 'path')
    for (const target of arrayFieldOf(node, 'dependsOn')) {
      if (typeof target !== 'string' || !paths.has(target)) {
        throw new Error('架构报告含无效依赖目标：' + source)
      }
      edges.set(JSON.stringify([source, target]), { source, target })
    }
  }
  return edges
}

function readFindings(
  report: Record<string, unknown>,
): ReadonlyMap<string, Record<string, unknown>> {
  const findings = new Map<string, Record<string, unknown>>()
  for (const raw of arrayFieldOf(report, 'violations')) {
    const record = recordOf(raw, '架构违规')
    const id = digestOf(record, 'id')
    for (const key of ['rule', 'source', 'target', 'message']) stringFieldOf(record, key)
    if (findings.has(id)) throw new Error('架构报告含重复违规标识')
    findings.set(id, record)
  }
  if ((report['status'] === 'passed') !== (findings.size === 0)) {
    throw new Error('架构报告结论和违规清单不一致')
  }
  return findings
}

function select<T>(entries: ReadonlyMap<string, T>, predicate: (key: string) => boolean): T[] {
  return [...entries].filter(([key]) => predicate(key)).map(([, value]) => value)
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
  const beforeEdges = readEdges(baseline)
  const afterEdges = readEdges(candidate)
  const beforeFindings = readFindings(baseline)
  const afterFindings = readFindings(candidate)
  return {
    ...format,
    status: 'compared',
    policySha256,
    checkerSha256,
    baselineSourceSha256: digestOf(baseline, 'sourceSha256'),
    candidateSourceSha256: digestOf(candidate, 'sourceSha256'),
    edges: {
      added: select(afterEdges, (key) => !beforeEdges.has(key)),
      removed: select(beforeEdges, (key) => !afterEdges.has(key)),
    },
    violations: {
      introduced: select(afterFindings, (key) => !beforeFindings.has(key)),
      persistent: select(afterFindings, (key) => beforeFindings.has(key)),
      resolved: select(beforeFindings, (key) => !afterFindings.has(key)),
    },
  } as const
}
