import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { completeGraph } from './architecture-measurements.ts'
import type { inspectArchitecture } from './architecture.ts'
import {
  declaredArchitectureObservations,
  declaredPolicyExceptions,
  type CollectedObservation,
} from './architecture-declared-observations.ts'

type Report = ReturnType<typeof inspectArchitecture>
type Surface = { label: readonly [string, string]; names: readonly string[] }
export const observationPolicyPath = 'contracts/architecture-observation-policy.json'

function staticSql(source: ts.SourceFile): readonly string[] {
  const sql: string[] = []
  function visit(node: ts.Node): void {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ['prepare', 'exec'].includes(node.expression.name.text)
    ) {
      const argument = node.arguments[0]
      if (
        argument &&
        ts.isStringLiteralLike(argument) &&
        /^\s*(?:SELECT|INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|PRAGMA|WITH|DROP|BEGIN|COMMIT|ROLLBACK)\b/i.test(
          argument.text,
        )
      ) {
        sql.push(argument.text)
      }
    }
    ts.forEachChild(node, visit)
  }
  ts.forEachChild(source, visit)
  return sql
}

function dataFacts(root: string, report: Report): CollectedObservation {
  const writers = new Map<string, Set<string>>()
  let staticSqlSites = 0
  for (const { path } of report.moduleGraph) {
    const script = ts.createSourceFile(
      path,
      readFileSync(join(root, path), 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    )
    for (const query of staticSql(script)) {
      staticSqlSites += 1
      for (const match of query.matchAll(
        /(?:^|;)\s*(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM|REPLACE\s+INTO)\s+([\w.]+)/gi,
      )) {
        const table = match[1]
        if (table === undefined) continue
        const paths = writers.get(table) ?? new Set<string>()
        paths.add(path)
        writers.set(table, paths)
      }
    }
  }
  return {
    metric: 'data-ownership-coupling',
    cohort: '提交源码 / 字面量 SQL 及多文件写入位点',
    kind: 'git',
    values: [
      {
        id: 'TypeScript SQL literal sites',
        values: {
          staticSqlSites,
          staticMultiFileWrites: [...writers.values()].filter((paths) => paths.size > 1).length,
        },
      },
    ],
  }
}

function crossLayerFacts(report: Report): CollectedObservation[] {
  const layer = new Map(report.moduleGraph.map((node) => [node.path, node.layer]))
  const crossings = report.moduleGraph.reduce(
    (n, node) => n + node.dependsOn.filter((path) => layer.get(path) !== node.layer).length,
    0,
  )
  if (crossings === 0) return []
  const violations = report.violations.filter(({ rule }) => rule === 'dependency-direction').length
  return [
    {
      metric: 'boundary-leaks',
      cohort: '架构层契约 / 禁止的跨层引用',
      kind: 'contract',
      values: [
        {
          id: 'declared-layer-policy',
          values: { disallowed: violations, layerCrossings: crossings },
        },
      ],
    },
  ]
}

function smellFacts(report: Report): CollectedObservation {
  const incoming = new Map<string, number>()
  for (const node of report.moduleGraph)
    for (const target of node.dependsOn) incoming.set(target, (incoming.get(target) ?? 0) + 1)
  const hubs = report.moduleGraph.filter(
    ({ path, dependsOn }) => (incoming.get(path) ?? 0) >= 10 && dependsOn.length >= 10,
  )
  const cycles = report.violations.filter(({ rule }) => rule === 'dependency-cycle')
  return {
    metric: 'architectural-smells',
    cohort: '静态候选 / 循环分量与扇入扇出均至少 10 的文件',
    kind: 'git',
    values: [
      { id: 'cycle-rule', values: { open: cycles.length } },
      { id: 'fan-in-out-10-rule', values: { open: hubs.length } },
    ],
  }
}

export function observedSource(root: string, report: Report): readonly CollectedObservation[] {
  if (!completeGraph(report)) return []
  const policy = join(root, observationPolicyPath)
  const declared: unknown = existsSync(policy) ? JSON.parse(readFileSync(policy, 'utf8')) : null
  const configured = declaredArchitectureObservations(report.moduleGraph, declared)
  return [
    ...configured,
    ...declaredPolicyExceptions(declared, new Date().toISOString()),
    ...crossLayerFacts(report).filter(
      (row) => !configured.some((item) => item.metric === row.metric),
    ),
    dataFacts(root, report),
    smellFacts(report),
  ]
}

export function removedSurfaceObservations(
  current: readonly Surface[],
  previous: readonly Surface[] | undefined,
): readonly CollectedObservation[] {
  if (!previous) return []
  const values = current.flatMap(({ label, names }) => {
    const earlier = previous.find((item) => item.label[1] === label[1])
    if (!earlier) return []
    const retained = new Set(names)
    return [
      {
        id: label[1],
        values: { removedNames: earlier.names.filter((name) => !retained.has(name)).length },
      },
    ]
  })
  return values.length === 0
    ? []
    : [
        {
          metric: 'api-breaking-impact',
          cohort: '第一父提交 / 已登记公开名称删除',
          kind: 'git',
          values,
        },
      ]
}
