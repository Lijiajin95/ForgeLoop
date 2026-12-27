#!/usr/bin/env node
/** 从第一父提交采集架构度量到项目记录库。 */

import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, posix, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import {
  ARCHITECTURE_HISTORY_LIMIT,
  architectureCommitSha,
  withArchitectureMetrics,
} from '../../packages/forgeloop/src/records/architecture-metrics.ts'
import {
  observationPolicyPath,
  observedSource,
  removedSurfaceObservations,
} from './support/architecture-observed-source.ts'
import type { ObservationBatch } from '../../packages/forgeloop/src/domain/architecture-observations.js'
import { inspectArchitecture, measureDependencies } from './support/architecture.ts'
import { architectureFitness } from './support/architecture-history.ts'
import {
  architectureFileChanges,
  changeWindowEvidence,
  compareMeasurements,
  completeGraph,
  cycleCatalogEvidence,
  findingHistoryEvidence,
  type FindingObservation,
  graphCatalogEvidence,
  graphMeasurements,
} from './support/architecture-measurements.ts'
import {
  apiCatalogEvidence,
  apiSurface,
  sourceCatalogEvidence,
} from './support/architecture-source-facts.ts'
import {
  isRecord,
  parseJsonRecord,
  recordFieldOf,
  requireValue,
  stringFieldOf,
} from './support/runtime.ts'

const DEFAULT_LIMIT = ARCHITECTURE_HISTORY_LIMIT

interface CommitSource {
  readonly root: string
  readonly scratch: string
  readonly policyPath: string
  readonly source: string
  readonly manifest: string
  readonly toolPrefix: string | undefined
  readonly firstParentChanges?: ReadonlyMap<string, ReturnType<typeof architectureFileChanges>>
}

function git(root: string, args: readonly string[], input?: string): Buffer {
  return execFileSync('git', ['--no-replace-objects', ...args], {
    cwd: root,
    input,
    timeout: 30_000,
    maxBuffer: 32 * 1024 * 1024,
  })
}

function readTree(input: CommitSource, commit: string) {
  const files = git(input.root, [
    'ls-tree',
    '-rz',
    commit,
    '--',
    input.source,
    input.manifest,
    observationPolicyPath,
  ])
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
  return files.map((file) => {
    const tab = file.indexOf('\t')
    const path = file.slice(tab + 1)
    const header = /^(100644|100755) blob ([a-f0-9]{40}|[a-f0-9]{64})$/.exec(file.slice(0, tab))
    if (
      !header ||
      (!path.startsWith(input.source + '/') &&
        path !== input.manifest &&
        path !== observationPolicyPath) ||
      path !== posix.normalize(path) ||
      path.includes('\\')
    ) {
      throw new Error('历史源码包含不支持的路径或文件类型：' + path)
    }
    return { path, oid: requireValue(header[2], 'Git blob') }
  })
}

function materialize(input: CommitSource, directory: string, commit: string): number {
  const files = readTree(input, commit)
  if (files.length === 0) return 0
  const blobs = git(
    input.root,
    ['cat-file', '--batch'],
    files.map(({ oid }) => oid).join('\n') + '\n',
  )
  let offset = 0
  for (const file of files) {
    const newline = blobs.indexOf(10, offset)
    if (newline < 0) throw new Error('Git blob 响应不完整')
    const header = blobs.subarray(offset, newline).toString('ascii')
    const size = Number(header.slice(header.lastIndexOf(' ') + 1))
    const end = newline + 1 + size
    if (
      !header.startsWith(file.oid + ' blob ') ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      blobs[end] !== 10
    ) {
      throw new Error('Git blob 内容身份或长度不符')
    }
    const target = join(directory, file.path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, blobs.subarray(newline + 1, end))
    offset = end + 1
  }
  return files.filter(({ path }) => path.endsWith('.ts')).length
}

export function inspectCommittedSources(root: string, commit: string, policyRef = 'HEAD') {
  if (!architectureCommitSha(commit)) throw new Error('需要完整 Git SHA')
  if (policyRef !== 'HEAD' && !architectureCommitSha(policyRef))
    throw new Error('需要完整契约版本 SHA')
  return withCommitSource(root, policyRef, (input) => {
    const directory = join(input.scratch, commit)
    mkdirSync(directory)
    materialize(input, directory, commit)
    const report = inspectArchitecture(directory, input.policyPath)
    if (!completeGraph(report)) throw new Error('依赖图不完整')
    return {
      graph: report.moduleGraph,
      policySha256: report.policySha256,
      checkerSha256: report.checkerSha256,
      measurementSha256: measurementDigest(),
      sources: report.moduleGraph.map(({ path }) => ({
        path,
        source: readFileSync(join(directory, path), 'utf8'),
      })),
    }
  })
}

function readCommit(input: CommitSource, commit: string, collectObservations: boolean) {
  const directory = join(input.scratch, commit)
  mkdirSync(directory)
  try {
    const expectedFiles = materialize(input, directory, commit)
    const report = inspectArchitecture(directory, input.policyPath)
    return {
      report,
      expectedFiles,
      scopedObservations: collectObservations ? observedSource(directory, report) : [],
      sourceEvidence: sourceCatalogEvidence(directory, report),
      surfaces: apiSurface(directory, input.source, input.manifest, input.toolPrefix),
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

function measureCommit(report: ReturnType<typeof inspectArchitecture>) {
  const counts = measureDependencies(report.moduleGraph)
  const metrics = !completeGraph(report)
    ? null
    : {
        modules: counts.moduleCount,
        dependencyEdges: counts.dependencyCount,
        crossLayerEdges: counts.crossLayerDependencyCount,
        crossLayerRatio:
          counts.dependencyCount === 0
            ? null
            : counts.crossLayerDependencyCount / counts.dependencyCount,
      }
  return {
    policySha256: report.policySha256,
    checkerSha256: report.checkerSha256,
    metrics,
    fitnessFunctions: architectureFitness(
      report.status === 'unavailable' ? null : report.violations,
    ).map(({ id, threshold, observed, status }) => ({ id, threshold, observed, status })),
  }
}

declare const __forgeloopMeasurementSha256: string | undefined

function measurementDigest(): string {
  if (typeof __forgeloopMeasurementSha256 === 'string') return __forgeloopMeasurementSha256
  return createHash('sha256')
    .update(readFileSync(import.meta.filename))
    .update(
      readFileSync(
        new URL(
          '../../packages/forgeloop/src/domain/architecture-declarations.ts',
          import.meta.url,
        ),
      ),
    )
    .update(
      readFileSync(
        new URL(
          '../../packages/forgeloop/src/domain/architecture-reachability.ts',
          import.meta.url,
        ),
      ),
    )
    .update(readFileSync(new URL('./support/architecture-measurements.ts', import.meta.url)))
    .update(readFileSync(new URL('./support/architecture-source-facts.ts', import.meta.url)))
    .update(
      readFileSync(new URL('./support/architecture-declared-observations.ts', import.meta.url)),
    )
    .update(readFileSync(new URL('./support/architecture-observed-source.ts', import.meta.url)))
    .digest('hex')
}

type CommitReport = ReturnType<typeof readCommit>

function scopedEvidence(input: {
  commit: string
  current: CommitReport
  previous: CommitReport | undefined
  method: string
}): readonly ObservationBatch[] {
  if (input.current.scopedObservations.length === 0) return []
  const related = [
    ...input.current.scopedObservations,
    ...removedSurfaceObservations(input.current.surfaces, input.previous?.surfaces),
  ]
  const at = new Date().toISOString()
  return related.map(({ metric, cohort, kind, values }) => ({
    metric,
    cohort,
    commit: input.commit,
    from: at,
    to: at,
    completeness: 'partial',
    source: { kind, ref: 'Git ' + input.commit + ' / collector ' + input.method },
    samples: values.map((sample) => ({ ...sample, at })),
  }))
}

function pointOf(input: {
  commit: string
  committedAt: string
  measurementSha256: string
  current: CommitReport
  previous: (CommitReport & { commit: string }) | undefined
  files: ReturnType<typeof architectureFileChanges>
  findingSamples: readonly FindingObservation[]
}) {
  const { commit, committedAt, measurementSha256, current, previous, files, findingSamples } = input
  const { report, expectedFiles, sourceEvidence, surfaces } = current
  const changes = previous ? compareMeasurements(previous.report, report, files) : {}
  return {
    commit,
    committedAt,
    parentCommit: previous?.commit ?? null,
    measurementSha256,
    ...measureCommit(report),
    observationBatches: scopedEvidence({ commit, current, previous, method: measurementSha256 }),
    evidence: {
      ...graphCatalogEvidence(report),
      ...sourceEvidence,
      ...apiCatalogEvidence(surfaces, previous?.surfaces),
      ...cycleCatalogEvidence(previous?.report, report),
      ...findingHistoryEvidence(findingSamples),
    },
    observations: {
      expectedFiles,
      'scan-coverage':
        report.status === 'unavailable' || expectedFiles === 0
          ? null
          : report.moduleGraph.length / expectedFiles,
      ...graphMeasurements(report),
      ...changes,
    },
  }
}

function selectionForLibrary(history: boolean, commits: readonly string[][]) {
  if (history) return undefined
  return commits.at(-1)?.[0]
}

function graphForSelection(
  report: ReturnType<typeof inspectArchitecture>,
  commit: string,
  selected: string | undefined,
) {
  return selected === commit && completeGraph(report) ? { libraryGraph: report.moduleGraph } : {}
}

function commitChanges(input: CommitSource, parent: string, commit: string) {
  return (
    input.firstParentChanges?.get(commit) ??
    architectureFileChanges(
      git(input.root, [
        'diff',
        '--numstat',
        '-z',
        '--no-ext-diff',
        '--no-textconv',
        '--no-renames',
        '--diff-algorithm=myers',
        parent,
        commit,
        '--',
        input.source,
      ]).toString('utf8'),
    )
  )
}

function measureCommits(
  input: CommitSource,
  commits: readonly string[][],
  options: { includeFirst: boolean; includeWindow: boolean; read?: typeof readCommit },
) {
  const { includeFirst, includeWindow, read = readCommit } = options
  const measurementSha256 = measurementDigest()
  const points = []
  const selected = selectionForLibrary(includeWindow, commits)
  const window: { committedAt: string; files: readonly string[] }[] = []
  const findingSamples: FindingObservation[] = []
  let previous: (CommitReport & { commit: string }) | undefined
  for (const [object, at] of commits) {
    const commit = requireValue(object)
    const current = read(input, commit, !includeWindow)
    const { report } = current
    const committedAt = requireValue(at)
    if (!includeWindow || previous || includeFirst) {
      findingSamples.push({
        at: committedAt,
        findings: completeGraph(report) ? new Set(report.violations.map(({ id }) => id)) : null,
      })
    }
    if (previous || includeFirst) {
      const files = previous ? commitChanges(input, previous.commit, commit) : []
      if (includeWindow && previous)
        window.push({ committedAt, files: files.map(({ path }) => path) })
      points.push({
        ...graphForSelection(report, commit, selected),
        ...pointOf({
          commit,
          committedAt,
          measurementSha256,
          current,
          previous,
          files,
          findingSamples,
        }),
      })
    }
    previous = { commit, ...current }
  }
  const latest = points.at(-1)
  if (includeWindow && latest)
    latest.evidence = { ...latest.evidence, ...changeWindowEvidence(window) }
  return points
}

function withCommitSource<T>(
  root: string,
  base: string,
  operation: (source: CommitSource) => T,
): T {
  const policy = git(root, ['show', base + ':contracts/architecture.json']).toString('utf8')
  const contract = parseJsonRecord(policy)
  const registry = contract['model_surface']
  const prefix = isRecord(registry) ? registry['prefix'] : undefined
  const pkg = stringFieldOf(recordFieldOf(contract, 'runtime'), 'package')
  const source = pkg + '/src'
  if (
    !pkg ||
    pkg === '.' ||
    pkg.startsWith('/') ||
    pkg.startsWith('..') ||
    pkg.includes('\\') ||
    pkg.includes(':') ||
    source !== posix.normalize(source)
  ) {
    throw new Error('架构契约的源码目录不合法')
  }
  const scratch = mkdtempSync(join(tmpdir(), 'forgeloop-architecture-commits-'))
  try {
    const policyPath = join(scratch, 'policy.json')
    writeFileSync(policyPath, policy)
    return operation({
      root,
      scratch,
      policyPath,
      source,
      manifest: pkg + '/package.json',
      toolPrefix: typeof prefix === 'string' && prefix !== '' ? prefix : undefined,
    })
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

function firstParentCommits(root: string, commit: string, limit: number): readonly string[][] {
  return git(root, [
    'log',
    '--first-parent',
    '-n',
    String(limit),
    '--format=%H%x09%cI',
    commit,
    '--',
  ])
    .toString('utf8')
    .trim()
    .split('\n')
    .map((line) => line.split('\t'))
    .reverse()
}

function assertRepositoryRoot(root: string) {
  const repository = git(root, ['rev-parse', '--show-toplevel']).toString('utf8').trim()
  if (realpathSync(repository) !== realpathSync(root))
    throw new Error('工作区不是 Git 项目的根目录')
}

function evaluatePair(
  source: CommitSource,
  commits: readonly string[][],
  base: string,
  read = readCommit,
) {
  const point = requireValue(
    measureCommits(source, commits, {
      includeFirst: commits.length === 1,
      includeWindow: false,
      read,
    }).at(-1),
  )
  if (point.fitnessFunctions.every(({ status }) => status === 'unavailable')) {
    throw new Error('架构评估无法读取该提交的有效源码和契约')
  }
  return point.commit === base
    ? point
    : {
        ...point,
        observationBatches: point.observationBatches.filter(
          ({ metric }) => metric !== 'policy-exceptions',
        ),
      }
}

export function evaluateArchitectureCommit(root: string, commit: string) {
  if (!architectureCommitSha(commit)) throw new Error('需要完整的 Git 提交 SHA')
  assertRepositoryRoot(root)
  const base = git(root, ['rev-parse', 'HEAD']).toString('utf8').trim()
  const commits = firstParentCommits(root, commit, 2)
  if (commits.at(-1)?.[0] !== commit) throw new Error('Git 提交身份不匹配')
  return withCommitSource(root, base, (source) => evaluatePair(source, commits, base))
}

function mainTip(root: string) {
  return git(root, ['show-ref', '--verify', '--hash', 'refs/heads/main']).toString('utf8').trim()
}

function selectedPairs(root: string, tip: string, selected: readonly string[]) {
  const requested = new Set(selected)
  if (
    !selected.length ||
    selected.length > DEFAULT_LIMIT ||
    requested.size !== selected.length ||
    !selected.every(architectureCommitSha)
  )
    throw new Error('需要 1 到 ' + String(DEFAULT_LIMIT) + ' 个不重复的完整提交 SHA')
  const history = firstParentCommits(root, tip, DEFAULT_LIMIT + 1)
  const pairs = []
  for (let index = Math.max(0, history.length - DEFAULT_LIMIT); index < history.length; index++) {
    if (requested.has(requireValue(history[index]?.[0])))
      pairs.push(history.slice(Math.max(0, index - 1), index + 1))
  }
  if (pairs.length !== selected.length) throw new Error('选中提交超出 main 第一父窗口')
  return { pairs, history }
}

function mainlineWindow(source: CommitSource, history: readonly string[][]) {
  const firstParentChanges = new Map<string, ReturnType<typeof architectureFileChanges>>()
  const window = history.slice(1).map(([object, at], index) => {
    const commit = requireValue(object)
    const files = commitChanges(source, requireValue(history[index]?.[0]), commit)
    firstParentChanges.set(commit, files)
    return { committedAt: requireValue(at), files: files.map(({ path }) => path) }
  })
  return { firstParentChanges, evidence: changeWindowEvidence(window) }
}

export function evaluateArchitectureMainline(
  root: string,
  tip: string,
  selected: readonly string[],
) {
  assertRepositoryRoot(root)
  if (!architectureCommitSha(tip) || mainTip(root) !== tip)
    throw new Error('main 顶端与指定 SHA 不符')
  const { pairs, history } = selectedPairs(root, tip, selected)
  const points = withCommitSource(root, tip, (source) => {
    let latest: { commit: string; value: CommitReport } | undefined
    const read: typeof readCommit = (input, commit, observations) => {
      if (latest?.commit === commit) return latest.value
      const value = readCommit(input, commit, observations)
      latest = { commit, value }
      return value
    }
    const window = selected.includes(tip) ? mainlineWindow(source, history) : undefined
    const input = window ? { ...source, firstParentChanges: window.firstParentChanges } : source
    const batch = pairs.map((pair) => evaluatePair(input, pair, tip, read))
    const last = batch.at(-1)
    if (last && window) last.evidence = { ...last.evidence, ...window.evidence }
    return batch
  })
  if (mainTip(root) !== tip) throw new Error('采集期间 main 已切换，请重新采集')
  return points
}

export function collectArchitectureCommits(
  root: string,
  databasePath: string,
  project: string,
  limit = DEFAULT_LIMIT,
): number {
  if (!Number.isInteger(limit) || limit < 1 || limit > ARCHITECTURE_HISTORY_LIMIT) {
    throw new Error('历史快照数量必须在 1 到 ' + String(ARCHITECTURE_HISTORY_LIMIT) + ' 之间')
  }
  const base = git(root, ['rev-parse', 'HEAD']).toString('utf8').trim()
  const commits = firstParentCommits(root, base, limit + 1)
  const points = withCommitSource(root, base, (source) =>
    measureCommits(source, commits, { includeFirst: commits.length <= limit, includeWindow: true }),
  )
  if (git(root, ['rev-parse', 'HEAD']).toString('utf8').trim() !== base) {
    throw new Error('采集期间 HEAD 已切换，请重新采集')
  }
  withArchitectureMetrics(databasePath, (store) => {
    store.replaceHistory(project, points)
  })
  return points.length
}

if (
  !import.meta.filename.endsWith('architecture-p1.js') &&
  !import.meta.filename.endsWith('architecture-compare.js') &&
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === import.meta.filename
) {
  try {
    const root = process.cwd()
    const limitIndex = process.argv.indexOf('--limit')
    const flag = (name: string) => {
      const index = process.argv.indexOf(name)
      const value = index < 0 ? undefined : process.argv[index + 1]
      if (value === undefined || value === '' || value.startsWith('--'))
        throw new Error('需要指定 ' + name)
      return value
    }
    if (process.argv.includes('--mainline') || process.argv.includes('--selected')) {
      if (process.argv.length !== 6) throw new Error('批量评估只接受 --mainline 与 --selected')
      const points = evaluateArchitectureMainline(
        root,
        flag('--mainline'),
        flag('--selected').split(','),
      )
      console.log(JSON.stringify(points))
    } else if (process.argv.includes('--commit')) {
      const evaluated = evaluateArchitectureCommit(root, flag('--commit'))
      const output = process.argv.includes('--observation-artifact')
        ? { schemaVersion: 1, observations: evaluated.observationBatches }
        : evaluated
      console.log(JSON.stringify(output))
    } else {
      collectHistoryFromArgs(root, flag, limitIndex)
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 2
  }
}

function collectHistoryFromArgs(root: string, flag: (name: string) => string, limitIndex: number) {
  if (process.argv.includes('--out')) throw new Error('请用 --db 指定项目 SQLite')
  const path = resolve(flag('--db'))
  const project = flag('--project')
  const limit = limitIndex < 0 ? DEFAULT_LIMIT : Number(flag('--limit'))
  console.log(
    '已写入 ' +
      collectArchitectureCommits(root, path, project, limit) +
      ' 个提交的架构度量：' +
      path,
  )
}
