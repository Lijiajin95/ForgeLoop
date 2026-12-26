#!/usr/bin/env node

import { historicalRange } from './architecture-p1.ts'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import {
  architectureCommitSha,
  withArchitectureMetrics,
} from '../../packages/forgeloop/src/records/architecture-metrics.ts'
import {
  fixedSetPropagationCost,
  FIXED_SET_ALGORITHM_VERSION,
  type FixedSetNode,
} from '../../packages/forgeloop/src/domain/architecture-fixed-set.ts'
import { asRecord } from '../../packages/forgeloop/src/domain/json.ts'
import { evaluateArchitectureCommit } from './architecture-commits.ts'

export interface RenameStatus {
  readonly renames: Readonly<Record<string, string>>
  readonly added: readonly string[]
  readonly deleted: readonly string[]
  readonly modified: readonly string[]
}

function git(root: string, args: readonly string[]): string {
  return execFileSync('git', ['--no-replace-objects', ...args], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
}

export function parseRenameStatus(output: string): RenameStatus {
  const tokens = output.split('\0').filter((token) => token !== '')
  const renames: Record<string, string> = {}
  const added: string[] = []
  const deleted: string[] = []
  const modified: string[] = []
  let index = 0
  while (index < tokens.length) {
    const status = tokens[index] ?? ''
    index += 1
    if (status.startsWith('R') || status.startsWith('C')) {
      const from = tokens[index] ?? ''
      const to = tokens[index + 1] ?? ''
      index += 2
      if (status.startsWith('R') && from !== '' && to !== '') renames[from] = to
      continue
    }
    const path = tokens[index] ?? ''
    index += 1
    if (path === '') continue
    if (status.startsWith('A')) added.push(path)
    else if (status.startsWith('D')) deleted.push(path)
    else modified.push(path)
  }
  return { renames, added, deleted, modified }
}

function graphOf(point: unknown): {
  readonly nodes: readonly FixedSetNode[]
  readonly complete: boolean
} {
  const record = asRecord(point)
  const graph = record?.['libraryGraph']
  if (!Array.isArray(graph)) return { nodes: [], complete: false }
  const nodes = graph.flatMap((item): FixedSetNode[] => {
    const node = asRecord(item)
    const path = node?.['path']
    const layer = node?.['layer']
    const dependsOn = node?.['dependsOn']
    if (typeof path !== 'string' || typeof layer !== 'string' || !Array.isArray(dependsOn))
      return []
    const dependencies = dependsOn.filter((value): value is string => typeof value === 'string')
    return [{ path, layer, dependsOn: dependencies }]
  })
  return { nodes, complete: nodes.length === graph.length }
}

function digestOf(point: unknown, field: string): string | null {
  const value = asRecord(point)?.[field]
  return typeof value === 'string' ? value : null
}

export function compareCommitPoints(input: {
  readonly base: unknown
  readonly target: unknown
  readonly baseCommit: string
  readonly targetCommit: string
  readonly renameStatus: RenameStatus
}) {
  const baseline = graphOf(input.base)
  const target = graphOf(input.target)
  const result = fixedSetPropagationCost({
    baseline,
    target,
    renames: input.renameStatus.renames,
  })
  const basePolicy = digestOf(input.base, 'policySha256')
  const targetPolicy = digestOf(input.target, 'policySha256')
  const baseChecker = digestOf(input.base, 'checkerSha256')
  const targetChecker = digestOf(input.target, 'checkerSha256')
  const baseMeasurement = digestOf(input.base, 'measurementSha256')
  const targetMeasurement = digestOf(input.target, 'measurementSha256')
  const algorithmComparable =
    baseChecker !== null &&
    baseChecker === targetChecker &&
    baseMeasurement !== null &&
    baseMeasurement === targetMeasurement
  return {
    algorithmVersion: FIXED_SET_ALGORITHM_VERSION,
    baseCommit: input.baseCommit,
    targetCommit: input.targetCommit,
    comparable: algorithmComparable,
    policySha256: { base: basePolicy, target: targetPolicy },
    checkerSha256: { base: baseChecker, target: targetChecker },
    measurementSha256: { base: baseMeasurement, target: targetMeasurement },
    renameStatus: input.renameStatus,
    result,
  }
}

export function architectureComparison(root: string, base: string, target: string) {
  if (!architectureCommitSha(base) || !architectureCommitSha(target))
    throw new Error('需要完整的 Git 提交 SHA')
  const basePoint = evaluateArchitectureCommit(root, base)
  const targetPoint = evaluateArchitectureCommit(root, target)
  const sourceRoot = 'packages/forgeloop/src'
  const renameStatus = parseRenameStatus(
    git(root, ['diff', '--name-status', '-M', '-z', base, target, '--', sourceRoot]),
  )
  return compareCommitPoints({
    base: basePoint,
    target: targetPoint,
    baseCommit: base,
    targetCommit: target,
    renameStatus,
  })
}

export function compareRange(root: string, base: string, target: string) {
  const comparison = architectureComparison(root, base, target)
  return { ...comparison, range: historicalRange(root, base, target) }
}

function flag(name: string): string {
  const index = process.argv.indexOf(name)
  const value = index < 0 ? undefined : process.argv[index + 1]
  if (value === undefined || value === '' || value.startsWith('--'))
    throw new Error('需要指定 ' + name)
  return value
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  try {
    const root = process.cwd()
    const base = flag('--base')
    const target = flag('--target')
    const comparison = process.argv.includes('--range')
      ? compareRange(root, base, target)
      : architectureComparison(root, base, target)
    const database = process.argv.indexOf('--db') < 0 ? null : flag('--db')
    const project = process.argv.indexOf('--project') < 0 ? '' : flag('--project')
    if (database !== null) {
      if (project === '') throw new Error('写入 SQLite 需要 --project')
      withArchitectureMetrics(database, (store) => {
        store.recordComparison({
          project,
          baseCommit: comparison.baseCommit,
          targetCommit: comparison.targetCommit,
          algorithmVersion: comparison.algorithmVersion,
          status: comparison.result.status,
          payload: comparison,
          createdAt: new Date().toISOString(),
        })
      })
    }
    console.log(JSON.stringify(comparison))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 2
  }
}
