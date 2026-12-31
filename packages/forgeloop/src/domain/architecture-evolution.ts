/** Deterministic, side-effect-free evolution hotspot and frequency-weighted propagation cost metrics. */

import {
  propagationStatistics,
  type EvolutionPropagationFile,
  type DependentExposure,
} from './architecture-propagation.ts'
export type { EvolutionPropagationFile } from './architecture-propagation.ts'
import { reachablePaths } from './architecture-reachability.ts'

export type EvolutionFileClass = 'production' | 'test' | 'build' | 'generated' | 'docs' | 'other'
export type EvolutionExcludedClass = Exclude<EvolutionFileClass, 'production'>
export type EvolutionChangeStatus = 'added' | 'modified' | 'deleted' | 'renamed'
export type EvolutionChangeKind = 'add' | 'delete' | 'modify' | 'rename' | 'move'

export interface EvolutionFileChange {
  readonly path: string
  readonly oldPath?: string | undefined
  readonly status: EvolutionChangeStatus
  readonly added: number | null
  readonly removed: number | null
  readonly fileClass?: EvolutionFileClass | undefined
  readonly formattingOnly?: boolean | undefined
}

export interface EvolutionCommit {
  readonly sha: string
  readonly committedAt: string | number
  readonly files: readonly EvolutionFileChange[]
}

export interface EvolutionComplexityFileSnapshot {
  readonly path: string
  readonly lines?: number | undefined
  readonly complexity?: number | undefined
}

export interface EvolutionComplexitySnapshot {
  readonly commit: string
  readonly files: readonly EvolutionComplexityFileSnapshot[]
}

export interface EvolutionGraphNode {
  readonly path: string
  readonly layer?: string | undefined
  readonly dependsOn: readonly string[]
}

export interface EvolutionGraphSnapshot {
  readonly commit: string
  readonly nodes: readonly EvolutionGraphNode[]
  readonly complete?: boolean | undefined
}

export type EvolutionWindow =
  | { readonly kind: 'commits'; readonly count: number }
  | { readonly kind: 'days'; readonly days: number }
  | { readonly kind: 'range'; readonly from: string; readonly to: string }

export interface EvolutionThresholds {
  readonly highFrequencyMinChanges: number
  readonly highComplexityMin: number
  readonly highPropagationMinImpact: number
}

interface EvolutionInput {
  readonly commits: readonly EvolutionCommit[]
  readonly cutoff: string
  readonly graphSnapshots?: readonly EvolutionGraphSnapshot[] | undefined
  readonly thresholds?: Partial<EvolutionThresholds> | undefined
  readonly classifyPath?: ((path: string) => EvolutionFileClass) | undefined
}

export interface EvolutionHotspotInput extends EvolutionInput {
  readonly window: EvolutionWindow
  readonly complexitySnapshots?: readonly EvolutionComplexitySnapshot[] | undefined
  readonly layerMap?: Readonly<Record<string, string>> | undefined
}

export interface EvolutionPropagationInput extends EvolutionInput {
  readonly window: EvolutionWindow
  readonly businessCriticality?: Readonly<Record<string, number>> | undefined
  readonly topLimit?: number | undefined
}

type EvolutionSeries = Omit<EvolutionHotspotInput & EvolutionPropagationInput, 'window'>

export interface EvolutionMissingReason {
  readonly code: string
  readonly message: string
}

export class EvolutionInputError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'EvolutionInputError'
    this.code = code
  }
}

export const EVOLUTION_ALGORITHM_VERSION = 'architecture-evolution-v1'
export const WEIGHTED_PROPAGATION_ALGORITHM_VERSION = 'architecture-weighted-propagation-v2'
export const EVOLUTION_THRESHOLD_SOURCE = 'experimental-default-v1'

export const DEFAULT_EVOLUTION_THRESHOLDS: EvolutionThresholds = {
  highFrequencyMinChanges: 3,
  highComplexityMin: 20,
  highPropagationMinImpact: 5,
}

export const STANDARD_EVOLUTION_WINDOWS: readonly EvolutionWindow[] = [
  ...[10, 30, 90].map((count) => ({ kind: 'commits' as const, count })),
  ...[7, 30, 90].map((days) => ({ kind: 'days' as const, days })),
]

const DAY_MS = 86_400_000
const DEFAULT_TOP_LIMIT = 10

const GENERATED_PATTERNS: readonly RegExp[] = [
  /\.(generated|gen)\.[cm]?[jt]sx?$/,
  /(^|\/)(generated|__generated__)\//,
  /\.min\.(js|css)$/,
  /(^|\/)(dist|coverage|node_modules)\//,
]
const TEST_PATTERNS: readonly RegExp[] = [
  /(^|\/)(tests?|__tests__|spec)\//,
  /\.(test|spec)\.[cm]?[jt]sx?$/,
]
const BUILD_PATTERNS: readonly RegExp[] = [
  /(^|\/)(scripts|\.github|\.githooks)\//,
  /\.config\.[cm]?[jt]s$/,
  /\.(sh|bash|zsh|ps1)$/,
  /^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|justfile|Dockerfile|tsconfig(\..+)?\.json|\.oxlintrc\.json|\.prettierrc\.json|\.prettierignore|\.gitignore|skills-lock\.json)$/,
]
const DOCS_PATTERNS: readonly RegExp[] = [/(^|\/)(docs?|reports?)\//, /\.(md|mdx|txt)$/]

function matchesAny(patterns: readonly RegExp[], path: string): boolean {
  return patterns.some((pattern) => pattern.test(path))
}

export function classifyEvolutionPath(path: string): EvolutionFileClass {
  if (matchesAny(GENERATED_PATTERNS, path)) return 'generated'
  if (matchesAny(TEST_PATTERNS, path)) return 'test'
  if (matchesAny(BUILD_PATTERNS, path)) return 'build'
  if (matchesAny(DOCS_PATTERNS, path)) return 'docs'
  if (/(^|\/)src\//.test(path)) return 'production'
  return 'other'
}

export function evolutionWindowLabel(window: EvolutionWindow): string {
  switch (window.kind) {
    case 'commits':
      return 'last-' + window.count + '-commits'
    case 'days':
      return 'last-' + window.days + '-days'
    case 'range':
      return 'range:' + window.from + '..' + window.to
  }
}

function compareText(left: string, right: string): number {
  return Number(left > right) - Number(left < right)
}

function directoryOf(path: string): string {
  const slash = path.lastIndexOf('/')
  return slash < 0 ? '' : path.slice(0, slash)
}

function formatIso(time: number): string {
  return new Date(time).toISOString()
}

function sumNullable(current: number | null, value: number | null): number | null {
  if (current === null || value === null) return null
  return current + value
}

function reason(code: string, message: string): EvolutionMissingReason {
  return { code, message }
}

function assertFiniteNonNegative(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new EvolutionInputError('invalid-number', label + ' 必须是非负有限数')
  }
}

function assertPositiveInteger(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new EvolutionInputError('invalid-integer', label + ' 必须是正整数')
  }
}

function parseCommitTime(value: string | number, sha: string): number {
  const time = typeof value === 'number' ? value : Date.parse(value)
  if (!Number.isFinite(time))
    throw new EvolutionInputError('invalid-commit-time', '提交时间无效：' + sha)
  return time
}

function requireLineCount(value: number | null, label: string, sha: string): number | null {
  if (value === null) return null
  if (!Number.isInteger(value) || value < 0) {
    throw new EvolutionInputError('invalid-line-count', '行数必须是非负整数：' + sha + ' ' + label)
  }
  return value
}

function resolveThresholds(input: Partial<EvolutionThresholds> | undefined): EvolutionThresholds & {
  readonly source: string
} {
  const resolved: EvolutionThresholds = { ...DEFAULT_EVOLUTION_THRESHOLDS, ...(input ?? {}) }
  assertPositiveInteger(resolved.highFrequencyMinChanges, 'highFrequencyMinChanges')
  assertFiniteNonNegative(resolved.highComplexityMin, 'highComplexityMin')
  assertFiniteNonNegative(resolved.highPropagationMinImpact, 'highPropagationMinImpact')
  const customized = input !== undefined && Object.keys(input).length > 0
  return { ...resolved, source: customized ? 'explicit' : EVOLUTION_THRESHOLD_SOURCE }
}

function resolveTopLimit(value: number | undefined): number {
  if (value === undefined) return DEFAULT_TOP_LIMIT
  assertPositiveInteger(value, 'topLimit')
  return value
}

function emptyOperationCounts(): Record<EvolutionChangeKind, number> {
  return { add: 0, delete: 0, modify: 0, rename: 0, move: 0 }
}

type ChangeOrigin =
  | { readonly kind: 'rename' | 'move'; readonly oldPath: string }
  | { readonly kind: 'add' | 'delete' | 'modify'; readonly oldPath: null }

type PreparedChange = ChangeOrigin & {
  readonly path: string
  readonly added: number | null
  readonly removed: number | null
  readonly fileClass: EvolutionFileClass
  readonly formattingOnly: boolean
}

interface PreparedCommit {
  readonly index: number
  readonly position: number
  readonly sha: string
  readonly time: number
  readonly at: string
  readonly changes: readonly PreparedChange[]
}

function changeOrigin(change: EvolutionFileChange, sha: string): ChangeOrigin {
  switch (change.status) {
    case 'added':
      return { kind: 'add', oldPath: null }
    case 'deleted':
      return { kind: 'delete', oldPath: null }
    case 'modified':
      return { kind: 'modify', oldPath: null }
    case 'renamed': {
      const oldPath = change.oldPath ?? null
      if (oldPath === null || oldPath === '') {
        throw new EvolutionInputError(
          'rename-old-path-missing',
          '重命名变更必须提供 oldPath：' + sha + ' ' + change.path,
        )
      }
      if (oldPath === change.path) {
        throw new EvolutionInputError(
          'rename-old-path-equal',
          '重命名变更的 oldPath 不能等于 path：' + sha + ' ' + change.path,
        )
      }
      return {
        kind: directoryOf(oldPath) === directoryOf(change.path) ? 'rename' : 'move',
        oldPath,
      }
    }
  }
}

function prepareChange(
  change: EvolutionFileChange,
  classifyPath: (path: string) => EvolutionFileClass,
  sha: string,
): PreparedChange {
  if (change.path === '')
    throw new EvolutionInputError('invalid-path', '变更文件路径不能为空：' + sha)
  const added = requireLineCount(change.added, 'added', sha)
  const removed = requireLineCount(change.removed, 'removed', sha)
  return {
    ...changeOrigin(change, sha),
    path: change.path,
    added,
    removed,
    fileClass: change.fileClass ?? classifyPath(change.path),
    formattingOnly: change.formattingOnly === true,
  }
}

function prepareCommits(
  commits: readonly EvolutionCommit[],
  classifyPath: (path: string) => EvolutionFileClass,
): readonly PreparedCommit[] {
  const prepared: PreparedCommit[] = []
  const seen = new Set<string>()
  for (let index = 0; index < commits.length; index += 1) {
    const commit = commits[index]
    if (commit === undefined) continue
    if (commit.sha === '') throw new EvolutionInputError('invalid-commit-sha', '提交 SHA 不能为空')
    if (seen.has(commit.sha)) {
      throw new EvolutionInputError('duplicate-commit-sha', '提交序列包含重复 SHA：' + commit.sha)
    }
    seen.add(commit.sha)
    const time = parseCommitTime(commit.committedAt, commit.sha)
    prepared.push({
      index,
      position: prepared.length,
      sha: commit.sha,
      time,
      at: formatIso(time),
      changes: commit.files.map((change) => prepareChange(change, classifyPath, commit.sha)),
    })
  }
  return prepared
}

export interface EvolutionWindowSummary {
  readonly spec: EvolutionWindow
  readonly label: string
  readonly cutoff: string
  readonly cutoffAt: string | null
  readonly selectedCommits: readonly string[]
  readonly selectedCommitCount: number
  readonly availableCommitCount: number
  readonly ignoredFutureCommitCount: number
  readonly baselineCommit: string | null
  readonly windowStartAt: string | null
  readonly windowEndAt: string | null
  readonly truncated: boolean
}

export interface ResolvedEvolutionWindow extends EvolutionWindowSummary {
  readonly selectedIndices: readonly number[]
  readonly firstSelectedIndex: number | null
  readonly lastSelectedIndex: number | null
  readonly baselineIndex: number | null
}

function validateWindow(window: EvolutionWindow): void {
  switch (window.kind) {
    case 'commits':
      assertPositiveInteger(window.count, 'window.count')
      return
    case 'days':
      if (!Number.isFinite(window.days) || window.days <= 0) {
        throw new EvolutionInputError('invalid-window', 'window.days 必须是正数')
      }
      return
    case 'range':
      if (window.from === '' || window.to === '') {
        throw new EvolutionInputError('invalid-window', 'range 窗口必须提供 from 与 to')
      }
      return
  }
}

function selectRangeWindow(
  prepared: readonly PreparedCommit[],
  cutoffIndex: number,
  from: string,
  to: string,
): readonly PreparedCommit[] {
  let fromIndex = -1
  let toIndex = -1
  for (const [index, commit] of prepared.entries()) {
    if (index > cutoffIndex) break
    if (commit.sha === from) fromIndex = index
    if (commit.sha === to) toIndex = index
  }
  if (fromIndex < 0) {
    throw new EvolutionInputError(
      'range-start-not-found',
      'range.from 不在 cutoff 之前的第一父提交序列中：' + from,
    )
  }
  if (toIndex < 0) {
    throw new EvolutionInputError(
      'range-end-not-found',
      'range.to 不在 cutoff 之前的第一父提交序列中：' + to,
    )
  }
  if (fromIndex > toIndex) {
    throw new EvolutionInputError('range-invalid-order', 'range.from 必须不晚于 range.to')
  }
  return prepared.slice(fromIndex, toIndex + 1)
}

function selectWindow(
  prepared: readonly PreparedCommit[],
  window: EvolutionWindow,
  cutoff: PreparedCommit,
): readonly PreparedCommit[] {
  switch (window.kind) {
    case 'commits':
      return prepared.slice(Math.max(0, cutoff.position + 1 - window.count), cutoff.position + 1)
    case 'range':
      return selectRangeWindow(prepared, cutoff.position, window.from, window.to)
    case 'days': {
      const threshold = cutoff.time - window.days * DAY_MS
      const selected: PreparedCommit[] = []
      for (const commit of prepared) {
        if (commit.position > cutoff.position) break
        if (commit.time >= threshold && commit.time <= cutoff.time) selected.push(commit)
      }
      return selected
    }
  }
}

function windowBoundaries(
  prepared: readonly PreparedCommit[],
  selected: readonly PreparedCommit[],
) {
  const first = selected[0]
  const last = selected.at(-1)
  const baselineIndex = first !== undefined && first.position > 0 ? first.position - 1 : null
  const baseline = baselineIndex === null ? undefined : prepared[baselineIndex]
  return {
    baselineCommit: baseline?.sha ?? null,
    windowStartAt: first?.at ?? null,
    windowEndAt: last?.at ?? null,
    firstSelectedIndex: first?.position ?? null,
    lastSelectedIndex: last?.position ?? null,
    baselineIndex,
  }
}

function resolvePreparedWindow(
  prepared: readonly PreparedCommit[],
  cutoff: string,
  window: EvolutionWindow,
): { resolved: ResolvedEvolutionWindow; selected: readonly PreparedCommit[] } {
  validateWindow(window)
  if (cutoff === '') throw new EvolutionInputError('invalid-cutoff', 'cutoff 不能为空')
  const cutoffCommit = prepared.find((commit) => commit.sha === cutoff)
  if (cutoffCommit === undefined && prepared.length > 0)
    throw new EvolutionInputError('cutoff-not-found', 'cutoff 不在提交序列中：' + cutoff)
  const selected = cutoffCommit === undefined ? [] : selectWindow(prepared, window, cutoffCommit)
  const bounds = windowBoundaries(prepared, selected)
  const availableCommitCount = cutoffCommit === undefined ? 0 : cutoffCommit.position + 1
  return {
    selected,
    resolved: {
      spec: window,
      label: evolutionWindowLabel(window),
      cutoff,
      cutoffAt: cutoffCommit?.at ?? null,
      selectedCommits: selected.map((commit) => commit.sha),
      selectedCommitCount: selected.length,
      availableCommitCount,
      ignoredFutureCommitCount: prepared.length - availableCommitCount,
      baselineCommit: bounds.baselineCommit,
      windowStartAt: bounds.windowStartAt,
      windowEndAt: bounds.windowEndAt,
      truncated: window.kind === 'commits' && selected.length < window.count,
      selectedIndices: selected.map((commit) => commit.position),
      firstSelectedIndex: bounds.firstSelectedIndex,
      lastSelectedIndex: bounds.lastSelectedIndex,
      baselineIndex: bounds.baselineIndex,
    },
  }
}

type SnapshotPoint<T> = { readonly commit: string; readonly index: number; readonly value: T }

function prepareComplexitySnapshot(snapshot: EvolutionComplexitySnapshot) {
  const files = new Map<string, EvolutionComplexityFileSnapshot>()
  for (const file of snapshot.files) {
    if (file.path === '') {
      throw new EvolutionInputError(
        'invalid-snapshot-path',
        '复杂度快照包含空路径：' + snapshot.commit,
      )
    }
    if (files.has(file.path)) {
      throw new EvolutionInputError(
        'duplicate-snapshot-path',
        '复杂度快照包含重复路径：' + snapshot.commit + ' ' + file.path,
      )
    }
    if (file.lines !== undefined) assertFiniteNonNegative(file.lines, 'snapshot.lines')
    if (file.complexity !== undefined)
      assertFiniteNonNegative(file.complexity, 'snapshot.complexity')
    files.set(file.path, file)
  }
  return files
}

function computeImpacts(
  dependencies: ReadonlyMap<string, readonly string[]>,
): ReadonlyMap<string, readonly string[]> {
  const result = new Map<string, readonly string[]>()
  for (const path of dependencies.keys()) {
    const visited = reachablePaths([path], dependencies)
    visited.delete(path)
    result.set(path, [...visited].sort(compareText))
  }
  return result
}

function prepareGraphSnapshot(snapshot: EvolutionGraphSnapshot) {
  const nodes = new Map<string, EvolutionGraphNode>()
  let complete = snapshot.complete !== false
  for (const node of snapshot.nodes) {
    if (node.path === '') {
      throw new EvolutionInputError(
        'invalid-snapshot-path',
        '依赖图快照包含空路径：' + snapshot.commit,
      )
    }
    if (nodes.has(node.path)) complete = false
    nodes.set(node.path, node)
  }
  const dependencies = new Map<string, readonly string[]>()
  for (const node of snapshot.nodes) {
    const targets = [...new Set(node.dependsOn)].sort(compareText)
    for (const target of targets) {
      if (!nodes.has(target)) complete = false
    }
    dependencies.set(node.path, targets)
  }
  const impacts = complete ? computeImpacts(dependencies) : new Map<string, readonly string[]>()
  return { nodes, dependencies, impacts, complete }
}

type PreparedGraph = ReturnType<typeof prepareGraphSnapshot>
type PreparedComplexitySnapshot = ReturnType<typeof prepareComplexitySnapshot>

function indexSnapshots<T extends { readonly commit: string }, U>(
  snapshots: readonly T[] | undefined,
  indexBySha: ReadonlyMap<string, number>,
  label: string,
  prepare: (snapshot: T) => U,
) {
  const seen = new Set<string>()
  const points: SnapshotPoint<U>[] = []
  for (const snapshot of snapshots ?? []) {
    const { commit } = snapshot
    if (seen.has(commit))
      throw new EvolutionInputError('duplicate-snapshot-commit', label + '快照提交重复：' + commit)
    seen.add(commit)
    const index = indexBySha.get(commit)
    if (index !== undefined) points.push({ commit, index, value: prepare(snapshot) })
  }
  return points.sort((left, right) => left.index - right.index)
}

function latestPoint<T>(
  points: readonly SnapshotPoint<T>[],
  end: number | null,
  start: number | null = 0,
) {
  if (start === null || end === null) return null
  return points.findLast((point) => point.index >= start && point.index <= end) ?? null
}

export interface EvolutionRenameAlias {
  readonly from: string
  readonly to: string
  readonly commit: string
}

export interface EvolutionFileChangeTrace {
  readonly commit: string
  readonly committedAt: string
  readonly path: string
  readonly oldPath: string | null
  readonly kind: EvolutionChangeKind
  readonly added: number | null
  readonly removed: number | null
}

interface IdentityState {
  readonly id: number
  currentPath: string
  readonly startPath: string
  readonly firstKind: EvolutionChangeKind
  lastKind: EvolutionChangeKind
  readonly aliases: EvolutionRenameAlias[]
  readonly co: CoChangeMetrics
  readonly traces: EvolutionFileChangeTrace[]
  readonly commitShas: Set<string>
  readonly commitIndices: Set<number>
  addedSum: number
  removedSum: number
  churnKnown: boolean
  readonly operationCounts: Record<EvolutionChangeKind, number>
  firstTime: number
  lastTime: number
}

type FormattingAccumulator = { changes: number; added: number | null; removed: number | null }

interface CategoryAccumulator {
  changeCount: number
  readonly commits: Set<string>
  readonly files: Set<string>
  added: number | null
  removed: number | null
}

export interface EvolutionChangeCategory {
  readonly changeCount: number
  readonly commitCount: number
  readonly fileCount: number
  readonly added: number | null
  readonly removed: number | null
  readonly churn: number | null
  readonly churnKnown: boolean
  readonly commits: readonly string[]
  readonly files: readonly string[]
}

export interface EvolutionChangeBreakdown {
  readonly production: EvolutionChangeCategory
  readonly formattingOnly: EvolutionChangeCategory
  readonly excluded: Readonly<Record<EvolutionExcludedClass, EvolutionChangeCategory>>
  readonly operations: Readonly<Record<EvolutionChangeKind, EvolutionChangeCategory>>
  readonly note: string
}

interface EvolutionActivity {
  readonly identities: readonly IdentityState[]
  readonly commitIdentities: ReadonlyMap<string, readonly IdentityState[]>
  readonly breakdown: EvolutionChangeBreakdown
  readonly formattingByPath: ReadonlyMap<string, FormattingAccumulator>
}

function emptyCategory(): CategoryAccumulator {
  return {
    changeCount: 0,
    commits: new Set<string>(),
    files: new Set<string>(),
    added: 0,
    removed: 0,
  }
}

function addCategoryChange(
  accumulator: CategoryAccumulator,
  commit: PreparedCommit,
  change: PreparedChange,
): void {
  accumulator.changeCount += 1
  accumulator.commits.add(commit.sha)
  accumulator.files.add(change.path)
  accumulator.added = sumNullable(accumulator.added, change.added)
  accumulator.removed = sumNullable(accumulator.removed, change.removed)
}

function toCategory(accumulator: CategoryAccumulator): EvolutionChangeCategory {
  const churn =
    accumulator.added !== null && accumulator.removed !== null
      ? accumulator.added + accumulator.removed
      : null
  return {
    changeCount: accumulator.changeCount,
    commitCount: accumulator.commits.size,
    fileCount: accumulator.files.size,
    added: accumulator.added,
    removed: accumulator.removed,
    churn,
    churnKnown: churn !== null,
    commits: [...accumulator.commits].sort(compareText),
    files: [...accumulator.files].sort(compareText),
  }
}

function recordFormattingChange(
  formattingByPath: Map<string, FormattingAccumulator>,
  change: PreparedChange,
): void {
  const current = formattingByPath.get(change.path) ?? { changes: 0, added: 0, removed: 0 }
  current.changes += 1
  current.added = sumNullable(current.added, change.added)
  current.removed = sumNullable(current.removed, change.removed)
  formattingByPath.set(change.path, current)
}

function createIdentity(
  id: number,
  change: PreparedChange,
  startPath: string,
  commit: PreparedCommit,
): IdentityState {
  return {
    id,
    currentPath: change.path,
    startPath,
    firstKind: change.kind,
    lastKind: change.kind,
    aliases:
      change.kind === 'rename' || change.kind === 'move'
        ? [{ from: startPath, to: change.path, commit: commit.sha }]
        : [],
    co: { coChangeCount: 0, sameComponentCoChangeCount: 0, crossComponentCoChangeCount: 0 },
    traces: [],
    commitShas: new Set<string>(),
    commitIndices: new Set<number>(),
    addedSum: 0,
    removedSum: 0,
    churnKnown: true,
    operationCounts: emptyOperationCounts(),
    firstTime: commit.time,
    lastTime: commit.time,
  }
}

function resolveIdentity(
  change: PreparedChange,
  commit: PreparedCommit,
  state: ActivityState,
): IdentityState {
  const existing = state.byPath.get(change.path)
  if (change.kind === 'rename' || change.kind === 'move') {
    const oldPath = change.oldPath
    const source = state.byPath.get(oldPath)
    if (existing !== undefined) {
      existing.aliases.push({ from: oldPath, to: change.path, commit: commit.sha })
      return existing
    }
    if (source !== undefined) {
      state.byPath.delete(oldPath)
      source.currentPath = change.path
      source.aliases.push({ from: oldPath, to: change.path, commit: commit.sha })
      state.byPath.set(change.path, source)
      return source
    }
    const created = createIdentity(state.identities.length, change, oldPath, commit)
    state.identities.push(created)
    state.byPath.set(change.path, created)
    return created
  }
  if (existing !== undefined) return existing
  const created = createIdentity(state.identities.length, change, change.path, commit)
  state.identities.push(created)
  state.byPath.set(change.path, created)
  return created
}

function applyIdentityChange(
  identity: IdentityState,
  change: PreparedChange,
  commit: PreparedCommit,
): void {
  identity.lastKind = change.kind
  identity.currentPath = change.path
  identity.traces.push({
    commit: commit.sha,
    committedAt: commit.at,
    path: change.path,
    oldPath: change.oldPath,
    kind: change.kind,
    added: change.added,
    removed: change.removed,
  })
  identity.commitShas.add(commit.sha)
  identity.commitIndices.add(commit.index)
  identity.operationCounts[change.kind] += 1
  if (change.added === null || change.removed === null) {
    identity.churnKnown = false
  } else {
    identity.addedSum += change.added
    identity.removedSum += change.removed
  }
  identity.lastTime = commit.time
}

interface ActivityState {
  readonly identities: IdentityState[]
  readonly byPath: Map<string, IdentityState>
  readonly commitIdentities: Map<string, readonly IdentityState[]>
  readonly formattingByPath: Map<string, FormattingAccumulator>
  readonly production: CategoryAccumulator
  readonly formattingOnly: CategoryAccumulator
  readonly excluded: Record<EvolutionExcludedClass, CategoryAccumulator>
  readonly operations: Record<EvolutionChangeKind, CategoryAccumulator>
}

function createActivityState(): ActivityState {
  return {
    identities: [],
    byPath: new Map<string, IdentityState>(),
    commitIdentities: new Map<string, readonly IdentityState[]>(),
    formattingByPath: new Map<string, FormattingAccumulator>(),
    production: emptyCategory(),
    formattingOnly: emptyCategory(),
    excluded: {
      test: emptyCategory(),
      build: emptyCategory(),
      generated: emptyCategory(),
      docs: emptyCategory(),
      other: emptyCategory(),
    },
    operations: {
      add: emptyCategory(),
      delete: emptyCategory(),
      modify: emptyCategory(),
      rename: emptyCategory(),
      move: emptyCategory(),
    },
  }
}

function processActivityCommit(commit: PreparedCommit, state: ActivityState): void {
  const touched = new Set<IdentityState>()
  for (const change of commit.changes) {
    if (change.fileClass !== 'production') {
      addCategoryChange(state.excluded[change.fileClass], commit, change)
      continue
    }
    if (change.formattingOnly) {
      addCategoryChange(state.formattingOnly, commit, change)
      recordFormattingChange(state.formattingByPath, change)
      continue
    }
    addCategoryChange(state.production, commit, change)
    addCategoryChange(state.operations[change.kind], commit, change)
    const identity = resolveIdentity(change, commit, state)
    applyIdentityChange(identity, change, commit)
    touched.add(identity)
  }
  if (touched.size > 0) {
    state.commitIdentities.set(commit.sha, [...touched])
  }
}

function buildActivity(selected: readonly PreparedCommit[]): EvolutionActivity {
  const state = createActivityState()
  for (const commit of selected) processActivityCommit(commit, state)
  const excluded: Record<EvolutionExcludedClass, EvolutionChangeCategory> = {
    test: toCategory(state.excluded.test),
    build: toCategory(state.excluded.build),
    generated: toCategory(state.excluded.generated),
    docs: toCategory(state.excluded.docs),
    other: toCategory(state.excluded.other),
  }
  const operations: Record<EvolutionChangeKind, EvolutionChangeCategory> = {
    add: toCategory(state.operations.add),
    delete: toCategory(state.operations.delete),
    modify: toCategory(state.operations.modify),
    rename: toCategory(state.operations.rename),
    move: toCategory(state.operations.move),
  }
  return {
    identities: state.identities,
    commitIdentities: state.commitIdentities,
    breakdown: {
      production: toCategory(state.production),
      formattingOnly: toCategory(state.formattingOnly),
      excluded,
      operations,
      note: 'production 只统计有效生产源码变更（排除测试、构建脚本、生成代码、文档、其他及纯格式化）；多文件提交在每个文件上各计一次，因此文件频率之和可以大于提交数。',
    },
    formattingByPath: state.formattingByPath,
  }
}

function prepareSeries(input: EvolutionSeries) {
  const prepared = prepareCommits(input.commits, input.classifyPath ?? classifyEvolutionPath)
  const indices = new Map(prepared.map((commit) => [commit.sha, commit.index]))
  let graphs: SnapshotPoint<PreparedGraph>[] | undefined
  let complexities: SnapshotPoint<PreparedComplexitySnapshot>[] | undefined
  return {
    window(spec: EvolutionWindow) {
      const { resolved, selected } = resolvePreparedWindow(prepared, input.cutoff, spec)
      const thresholds = resolveThresholds(input.thresholds)
      const activity = buildActivity(selected)
      return {
        resolved,
        thresholds,
        activity,
        effectiveCommitCount: activity.commitIdentities.size,
      }
    },
    get graphs() {
      return (graphs ??= indexSnapshots(
        input.graphSnapshots,
        indices,
        '依赖图',
        prepareGraphSnapshot,
      ))
    },
    get complexities() {
      return (complexities ??= indexSnapshots(
        input.complexitySnapshots,
        indices,
        '复杂度',
        prepareComplexitySnapshot,
      ))
    },
  }
}

type Series = ReturnType<typeof prepareSeries>
type WindowActivity = ReturnType<Series['window']>

function graphBoundaries(series: Series, window: ResolvedEvolutionWindow) {
  const start = latestPoint(series.graphs, window.baselineIndex)
  const end = latestPoint(series.graphs, window.lastSelectedIndex, window.firstSelectedIndex)
  return {
    graphStart: start?.value.complete === true ? start : null,
    graphEnd: end?.value.complete === true ? end : null,
    graphEndRaw: end,
  }
}

function resolveHotspotSnapshots(series: Series, window: ResolvedEvolutionWindow) {
  const points = series.complexities
  return {
    complexityStart: latestPoint(points, window.baselineIndex),
    complexityEnd: latestPoint(points, window.lastSelectedIndex, window.firstSelectedIndex),
    ...graphBoundaries(series, window),
  }
}

type HotspotSnapshots = ReturnType<typeof resolveHotspotSnapshots>

function identityPaths(identity: IdentityState): readonly string[] {
  const paths = new Set<string>([identity.currentPath, identity.startPath])
  for (const alias of identity.aliases) {
    paths.add(alias.from)
    paths.add(alias.to)
  }
  return [...paths]
}

function layerFromMap(
  layerMap: Readonly<Record<string, string>> | undefined,
  path: string,
): string | null {
  if (layerMap === undefined) return null
  const layer = layerMap[path]
  return layer === undefined || layer === '' ? null : layer
}

function componentForIdentity(
  identity: IdentityState,
  layerMap: Readonly<Record<string, string>> | undefined,
  graphStart: SnapshotPoint<PreparedGraph> | null,
  graphEnd: SnapshotPoint<PreparedGraph> | null,
): string | null {
  for (const path of identityPaths(identity)) {
    const layer = layerFromMap(layerMap, path)
    if (layer !== null) return layer
  }
  const endNode = graphEnd?.value.nodes.get(identity.currentPath)
  if (endNode?.layer !== undefined && endNode.layer !== '') return endNode.layer
  const startNode = graphStart?.value.nodes.get(identity.startPath)
  if (startNode?.layer !== undefined && startNode.layer !== '') return startNode.layer
  return null
}

function formattingForIdentity(
  identity: IdentityState,
  formattingByPath: ReadonlyMap<string, FormattingAccumulator>,
) {
  let changes = 0
  let added: number | null = 0
  let removed: number | null = 0
  for (const path of identityPaths(identity)) {
    const accumulator = formattingByPath.get(path)
    if (accumulator === undefined) continue
    changes += accumulator.changes
    added = sumNullable(added, accumulator.added)
    removed = sumNullable(removed, accumulator.removed)
  }
  return { changes, added, removed }
}

type IdentityFormatting = ReturnType<typeof formattingForIdentity>

function consecutiveRounds(
  selectedIndices: readonly number[],
  touched: ReadonlySet<number>,
): { readonly longest: number; readonly trailing: number } {
  let longest = 0
  let current = 0
  let trailing = 0
  for (const index of selectedIndices) {
    if (touched.has(index)) {
      current += 1
      if (current > longest) longest = current
      trailing = current
    } else {
      current = 0
      trailing = 0
    }
  }
  return { longest, trailing }
}

export interface EvolutionHotspotFile {
  readonly rank: number
  readonly path: string
  readonly aliases: readonly EvolutionRenameAlias[]
  readonly addedInWindow: boolean
  readonly deletedAtEnd: boolean
  readonly modificationFrequency: number
  readonly modificationFrequencyShare: number
  readonly linesAdded: number | null
  readonly linesRemoved: number | null
  readonly codeChurn: number | null
  readonly relativeCodeChurn: number | null
  readonly netGrowth: number | null
  readonly linesAtStart: number | null
  readonly linesAtEnd: number | null
  readonly sizeGrowthRate: number | null
  readonly complexityGrowth: number | null
  readonly complexityGrowthRate: number | null
  readonly dependencyGrowth: number | null
  readonly transitiveImpactGrowth: number | null
  readonly consecutiveChangeRounds: number
  readonly trailingChangeRounds: number
  readonly highFrequency: boolean
  readonly highFrequencyDurationDays: number | null
  readonly highComplexity: boolean | null
  readonly highPropagation: boolean | null
  readonly highFrequencyHighComplexity: boolean
  readonly highFrequencyHighPropagation: boolean
  readonly coChangeCount: number
  readonly crossComponentCoChangeRatio: number | null
  readonly formattingOnlyChanges: number
  readonly changes: readonly EvolutionFileChangeTrace[]
}

interface CoChangeMetrics {
  coChangeCount: number
  sameComponentCoChangeCount: number
  crossComponentCoChangeCount: number
}

export interface EvolutionCoChangePair {
  readonly left: string
  readonly right: string
  readonly coChangeCount: number
  readonly leftCommitCount: number
  readonly rightCommitCount: number
  readonly conditionalProbabilityLeftGivenRight: number
  readonly conditionalProbabilityRightGivenLeft: number
  readonly jaccard: number
  readonly support: number
  readonly leftComponent: string | null
  readonly rightComponent: string | null
  readonly crossComponent: boolean | null
  readonly commitShas: readonly string[]
}

interface HotspotBuildContext extends WindowActivity {
  readonly snapshots: HotspotSnapshots
  readonly layerMap: EvolutionHotspotInput['layerMap']
}

interface PairAccumulator {
  readonly left: IdentityState
  readonly right: IdentityState
  readonly commits: Set<string>
}

function buildPairAccumulators(
  commitIdentities: ReadonlyMap<string, readonly IdentityState[]>,
): readonly PairAccumulator[] {
  const pairs = new Map<string, PairAccumulator>()
  for (const [sha, identities] of commitIdentities) {
    if (identities.length < 2) continue
    const earlier: IdentityState[] = []
    for (const file of identities) {
      for (const other of earlier) {
        const left = file.id < other.id ? file : other
        const right = file.id < other.id ? other : file
        const key = left.id + ':' + right.id
        const pair = pairs.get(key) ?? { left, right, commits: new Set<string>() }
        pair.commits.add(sha)
        pairs.set(key, pair)
      }
      earlier.push(file)
    }
  }
  return [...pairs.values()]
}

function addCoMetrics(
  metrics: CoChangeMetrics,
  count: number,
  crossComponent: boolean | null,
): void {
  metrics.coChangeCount += count
  if (crossComponent === null) return
  if (crossComponent) metrics.crossComponentCoChangeCount += count
  else metrics.sameComponentCoChangeCount += count
}

function buildCoChangePair(
  accumulator: PairAccumulator,
  effectiveCommitCount: number,
  componentById: ReadonlyMap<number, string | null>,
): EvolutionCoChangePair {
  const leftFirst = compareText(accumulator.left.currentPath, accumulator.right.currentPath) <= 0
  const left = leftFirst ? accumulator.left : accumulator.right
  const right = leftFirst ? accumulator.right : accumulator.left
  const leftCount = left.commitShas.size
  const rightCount = right.commitShas.size
  const co = accumulator.commits.size
  const leftComponent = componentById.get(left.id) ?? null
  const rightComponent = componentById.get(right.id) ?? null
  const crossComponent =
    leftComponent !== null && rightComponent !== null ? leftComponent !== rightComponent : null
  return {
    left: left.currentPath,
    right: right.currentPath,
    coChangeCount: co,
    leftCommitCount: leftCount,
    rightCommitCount: rightCount,
    conditionalProbabilityLeftGivenRight: co / rightCount,
    conditionalProbabilityRightGivenLeft: co / leftCount,
    jaccard: co / (leftCount + rightCount - co),
    support: co / effectiveCommitCount,
    leftComponent,
    rightComponent,
    crossComponent,
    commitShas: [...accumulator.commits],
  }
}

function buildCoChangeData(
  commitIdentities: ReadonlyMap<string, readonly IdentityState[]>,
  effectiveCommitCount: number,
  componentById: ReadonlyMap<number, string | null>,
) {
  const pairs: EvolutionCoChangePair[] = []
  for (const accumulator of buildPairAccumulators(commitIdentities)) {
    const pair = buildCoChangePair(accumulator, effectiveCommitCount, componentById)
    pairs.push(pair)
    addCoMetrics(accumulator.left.co, pair.coChangeCount, pair.crossComponent)
    addCoMetrics(accumulator.right.co, pair.coChangeCount, pair.crossComponent)
  }
  return pairs.sort(
    (left, right) =>
      right.coChangeCount - left.coChangeCount ||
      right.jaccard - left.jaccard ||
      compareText(left.left, right.left) ||
      compareText(left.right, right.right),
  )
}

function deriveBoundarySizes(
  linesAtStart: number | null,
  linesAtEnd: number | null,
  netGrowth: number | null,
  formattingChanges: number,
): { readonly start: number | null; readonly end: number | null } {
  if (netGrowth === null || formattingChanges > 0) return { start: linesAtStart, end: linesAtEnd }
  if (linesAtStart === null && linesAtEnd !== null) {
    const derived = linesAtEnd - netGrowth
    return { start: derived >= 0 ? derived : null, end: linesAtEnd }
  }
  if (linesAtEnd === null && linesAtStart !== null) {
    const derived = linesAtStart + netGrowth
    return { start: linesAtStart, end: derived >= 0 ? derived : null }
  }
  return { start: linesAtStart, end: linesAtEnd }
}

function boundaryMetrics(
  path: string,
  complexity: SnapshotPoint<PreparedComplexitySnapshot> | null,
  graph: SnapshotPoint<PreparedGraph> | null,
) {
  const file = complexity?.value.get(path)
  return {
    lines: file?.lines ?? null,
    complexity: file?.complexity ?? null,
    dependencies: graph?.value.dependencies.get(path)?.length ?? null,
    impact: graph?.value.impacts.get(path)?.length ?? null,
  }
}

const absentFile = { lines: 0, complexity: 0, dependencies: 0, impact: 0 }

function growth(before: number | null, after: number | null) {
  return before === null || after === null ? null : after - before
}

function relative(value: number | null, base: number | null) {
  return value !== null && base !== null && base > 0 ? value / base : null
}

function fileGrowth(
  identity: IdentityState,
  snapshots: HotspotSnapshots,
  formatting: IdentityFormatting,
) {
  const start =
    identity.firstKind === 'add'
      ? absentFile
      : boundaryMetrics(identity.startPath, snapshots.complexityStart, snapshots.graphStart)
  const end =
    identity.lastKind === 'delete'
      ? absentFile
      : boundaryMetrics(identity.currentPath, snapshots.complexityEnd, snapshots.graphEnd)
  const { churnKnown, addedSum, removedSum } = identity
  const codeChurn = churnKnown ? addedSum + removedSum : null
  const netGrowth = churnKnown ? addedSum - removedSum : null
  const sizes = deriveBoundarySizes(start.lines, end.lines, netGrowth, formatting.changes)
  const complexityGrowth = growth(start.complexity, end.complexity)
  return {
    complexityAtEnd: end.complexity,
    transitiveImpactAtEnd: end.impact,
    metrics: {
      linesAdded: churnKnown ? addedSum : null,
      linesRemoved: churnKnown ? removedSum : null,
      codeChurn,
      relativeCodeChurn: relative(codeChurn, sizes.end),
      netGrowth,
      linesAtStart: sizes.start,
      linesAtEnd: sizes.end,
      sizeGrowthRate: relative(netGrowth, sizes.start),
      complexityGrowth,
      complexityGrowthRate: relative(complexityGrowth, start.complexity),
      dependencyGrowth: growth(start.dependencies, end.dependencies),
      transitiveImpactGrowth: growth(start.impact, end.impact),
    },
  }
}

function resolveHotspotFlags(input: {
  readonly frequency: number
  readonly complexityAtEnd: number | null
  readonly transitiveImpactAtEnd: number | null
  readonly activeSpanDays: number
  readonly thresholds: EvolutionThresholds
}) {
  const highFrequency = input.frequency >= input.thresholds.highFrequencyMinChanges
  const highComplexity =
    input.complexityAtEnd === null
      ? null
      : input.complexityAtEnd >= input.thresholds.highComplexityMin
  const highPropagation =
    input.transitiveImpactAtEnd === null
      ? null
      : input.transitiveImpactAtEnd >= input.thresholds.highPropagationMinImpact
  return {
    highFrequency,
    highComplexity,
    highPropagation,
    highFrequencyHighComplexity: highFrequency && highComplexity === true,
    highFrequencyHighPropagation: highFrequency && highPropagation === true,
    highFrequencyDurationDays: highFrequency ? input.activeSpanDays : null,
  }
}

function buildHotspotFile(
  identity: IdentityState,
  context: HotspotBuildContext,
  co: CoChangeMetrics,
): EvolutionHotspotFile {
  const frequency = identity.commitShas.size
  const formatting = formattingForIdentity(identity, context.activity.formattingByPath)
  const { metrics, complexityAtEnd, transitiveImpactAtEnd } = fileGrowth(
    identity,
    context.snapshots,
    formatting,
  )
  const rounds = consecutiveRounds(context.resolved.selectedIndices, identity.commitIndices)
  const activeSpanDays = Math.max(0, (identity.lastTime - identity.firstTime) / DAY_MS)
  const flags = resolveHotspotFlags({
    frequency,
    complexityAtEnd,
    transitiveImpactAtEnd,
    activeSpanDays,
    thresholds: context.thresholds,
  })
  const componentDenominator = co.sameComponentCoChangeCount + co.crossComponentCoChangeCount
  return {
    rank: 0,
    path: identity.currentPath,
    aliases: identity.aliases,
    addedInWindow: identity.firstKind === 'add',
    deletedAtEnd: identity.lastKind === 'delete',
    modificationFrequency: frequency,
    modificationFrequencyShare: frequency / context.effectiveCommitCount,
    ...metrics,
    consecutiveChangeRounds: rounds.longest,
    trailingChangeRounds: rounds.trailing,
    highFrequency: flags.highFrequency,
    highFrequencyDurationDays: flags.highFrequencyDurationDays,
    highComplexity: flags.highComplexity,
    highPropagation: flags.highPropagation,
    highFrequencyHighComplexity: flags.highFrequencyHighComplexity,
    highFrequencyHighPropagation: flags.highFrequencyHighPropagation,
    coChangeCount: co.coChangeCount,
    crossComponentCoChangeRatio:
      componentDenominator > 0 ? co.crossComponentCoChangeCount / componentDenominator : null,
    formattingOnlyChanges: formatting.changes,
    changes: identity.traces,
  }
}

function compareHotspotFiles(left: EvolutionHotspotFile, right: EvolutionHotspotFile): number {
  if (right.modificationFrequency !== left.modificationFrequency) {
    return right.modificationFrequency - left.modificationFrequency
  }
  const leftChurn = left.codeChurn ?? -1
  const rightChurn = right.codeChurn ?? -1
  if (rightChurn !== leftChurn) return rightChurn - leftChurn
  return compareText(left.path, right.path)
}

export interface EvolutionSnapshotSummary {
  readonly complexityStartCommit: string | null
  readonly complexityEndCommit: string | null
  readonly graphStartCommit: string | null
  readonly graphEndCommit: string | null
  readonly graphEndComplete: boolean
}

export interface EvolutionIntersections {
  readonly highFrequencyHighComplexity: readonly string[]
  readonly highFrequencyHighPropagation: readonly string[]
}

export interface EvolutionHotspotReport {
  readonly algorithmVersion: string
  readonly status: 'measured' | 'missing'
  readonly missingReasons: readonly EvolutionMissingReason[]
  readonly window: EvolutionWindowSummary
  readonly thresholds: EvolutionThresholds & { readonly source: string }
  readonly snapshots: EvolutionSnapshotSummary
  readonly denominators: {
    readonly effectiveProductionCommitCount: number | null
    readonly modifiedProductionFileCount: number | null
    readonly totalEffectiveChangeCount: number | null
  }
  readonly changeBreakdown: EvolutionChangeBreakdown
  readonly files: readonly EvolutionHotspotFile[]
  readonly coChanges: readonly EvolutionCoChangePair[]
  readonly intersections: EvolutionIntersections
}

function hotspotMissingReasons(
  files: readonly EvolutionHotspotFile[],
  snapshots: HotspotSnapshots,
  coChanges: readonly EvolutionCoChangePair[],
): readonly EvolutionMissingReason[] {
  const reasons: EvolutionMissingReason[] = []
  const anyNonAdded = files.some((file) => !file.addedInWindow)
  const complexityEnd = snapshots.complexityEnd
  const graphEndRaw = snapshots.graphEndRaw
  if (complexityEnd === null) {
    reasons.push(
      reason('complexity-snapshot-missing', '无窗口结束复杂度快照；规模与复杂度增长为 null'),
    )
  } else if (files.some((file) => !file.deletedAtEnd && !complexityEnd.value.has(file.path))) {
    reasons.push(reason('complexity-entry-missing', '部分文件不在窗口结束复杂度快照中'))
  }
  if (snapshots.complexityStart === null && anyNonAdded) {
    reasons.push(
      reason('complexity-baseline-snapshot-missing', '无窗口基线复杂度快照；增长量为 null'),
    )
  }
  if (graphEndRaw === null) {
    reasons.push(reason('graph-snapshot-missing', '无窗口结束依赖图快照；依赖与传播影响为 null'))
  } else if (!graphEndRaw.value.complete) {
    reasons.push(reason('graph-incomplete', '窗口结束依赖图不完整；依赖与传播影响为 null'))
  } else {
    if (snapshots.graphStart === null && anyNonAdded) {
      reasons.push(reason('graph-baseline-snapshot-missing', '无窗口基线依赖图快照；增长量为 null'))
    }
    if (files.some((file) => !file.deletedAtEnd && !graphEndRaw.value.nodes.has(file.path))) {
      reasons.push(reason('graph-missing-changed-files', '部分变更文件不在窗口结束依赖图中'))
    }
  }
  if (coChanges.some((pair) => pair.crossComponent === null)) {
    reasons.push(reason('layer-map-missing', '缺少部分文件组件/层信息；跨组件共变比例不完整'))
  }
  return reasons
}

function buildIntersections(files: readonly EvolutionHotspotFile[]): EvolutionIntersections {
  return {
    highFrequencyHighComplexity: files
      .filter((file) => file.highFrequencyHighComplexity)
      .map((file) => file.path),
    highFrequencyHighPropagation: files
      .filter((file) => file.highFrequencyHighPropagation)
      .map((file) => file.path),
  }
}

function emptyIntersections(): EvolutionIntersections {
  return { highFrequencyHighComplexity: [], highFrequencyHighPropagation: [] }
}

export function evolutionActivityMissingReason(
  window: Pick<EvolutionWindowSummary, 'availableCommitCount' | 'selectedCommitCount'>,
  effectiveProductionCommitCount: number,
  noProductionMessage: string,
): EvolutionMissingReason | null {
  if (effectiveProductionCommitCount !== 0) return null
  if (window.selectedCommitCount !== 0) return reason('no-production-changes', noProductionMessage)
  return reason(
    window.availableCommitCount === 0 ? 'empty-history' : 'empty-window',
    '窗口内没有可观察的第一父提交。',
  )
}

export function evaluateEvolutionWindow(input: EvolutionHotspotInput): EvolutionHotspotReport {
  const series = prepareSeries(input)
  return hotspotReport(series, series.window(input.window), input.layerMap)
}

function hotspotReport(
  series: Series,
  window: WindowActivity,
  layerMap: EvolutionHotspotInput['layerMap'],
): EvolutionHotspotReport {
  const { resolved, thresholds, activity, effectiveCommitCount } = window
  const missingReason = evolutionActivityMissingReason(
    resolved,
    effectiveCommitCount,
    '窗口内没有有效的生产源码变更提交；生产指标为 null，而不是 0。',
  )
  if (missingReason !== null) {
    return {
      algorithmVersion: EVOLUTION_ALGORITHM_VERSION,
      status: 'missing',
      missingReasons: [missingReason],
      window: resolved,
      thresholds,
      snapshots: {
        complexityStartCommit: null,
        complexityEndCommit: null,
        graphStartCommit: null,
        graphEndCommit: null,
        graphEndComplete: false,
      },
      denominators: {
        effectiveProductionCommitCount: null,
        modifiedProductionFileCount: null,
        totalEffectiveChangeCount: null,
      },
      changeBreakdown: activity.breakdown,
      files: [],
      coChanges: [],
      intersections: emptyIntersections(),
    }
  }
  const snapshots = resolveHotspotSnapshots(series, resolved)
  const context = { ...window, snapshots, layerMap }
  const componentById = new Map<number, string | null>()
  for (const identity of activity.identities) {
    componentById.set(
      identity.id,
      componentForIdentity(identity, layerMap, snapshots.graphStart, snapshots.graphEnd),
    )
  }
  const pairs = buildCoChangeData(activity.commitIdentities, effectiveCommitCount, componentById)
  const files = activity.identities
    .map((identity) => buildHotspotFile(identity, context, identity.co))
    .sort(compareHotspotFiles)
    .map((file, index) => ({ ...file, rank: index + 1 }))
  return {
    algorithmVersion: EVOLUTION_ALGORITHM_VERSION,
    status: 'measured',
    missingReasons: hotspotMissingReasons(files, snapshots, pairs),
    window: resolved,
    thresholds,
    snapshots: {
      complexityStartCommit: snapshots.complexityStart?.commit ?? null,
      complexityEndCommit: snapshots.complexityEnd?.commit ?? null,
      graphStartCommit: snapshots.graphStart?.commit ?? null,
      graphEndCommit: snapshots.graphEndRaw?.commit ?? null,
      graphEndComplete: snapshots.graphEndRaw?.value.complete ?? false,
    },
    denominators: {
      effectiveProductionCommitCount: effectiveCommitCount,
      modifiedProductionFileCount: files.length,
      totalEffectiveChangeCount: activity.breakdown.production.changeCount,
    },
    changeBreakdown: activity.breakdown,
    files,
    coChanges: pairs,
    intersections: buildIntersections(files),
  }
}

export interface EvolutionBusinessCriticality {
  readonly status: 'provided' | 'absent'
  readonly weights: Readonly<Record<string, number>>
  readonly appliedToFrequencyWeight: false
  readonly note: string
}

export interface EvolutionPropagationGraphInfo {
  readonly snapshotCommit: string | null
  readonly complete: boolean
  readonly moduleCount: number | null
  readonly uncoveredFileCount: number | null
}

export interface EvolutionPropagationReport {
  readonly normalizedDependentExposure: number | null
  readonly topDependents: readonly DependentExposure[]
  readonly algorithmVersion: string
  readonly status: 'measured' | 'partial' | 'missing'
  readonly missingReasons: readonly EvolutionMissingReason[]
  readonly window: EvolutionWindowSummary
  readonly thresholds: EvolutionThresholds & { readonly source: string }
  readonly effectiveProductionCommitCount: number | null
  readonly weightSum: number | null
  readonly weightSumMayExceedOne: true
  readonly normalizedWeightSum: number | null
  readonly totalExposure: number | null
  readonly weightedAverageImpact: number | null
  readonly normalizedWeightedPropagationCost: number | null
  readonly graph: EvolutionPropagationGraphInfo
  readonly businessCriticality: EvolutionBusinessCriticality
  readonly files: readonly EvolutionPropagationFile[]
  readonly topExposure: readonly EvolutionPropagationFile[]
  readonly topHighFrequencyHighImpact: readonly EvolutionPropagationFile[]
}

function resolveBusinessCriticality(
  input: Readonly<Record<string, number>> | undefined,
): EvolutionBusinessCriticality {
  if (input === undefined) {
    return {
      status: 'absent',
      weights: {},
      appliedToFrequencyWeight: false,
      note: '业务关键度未登记；客观历史变更权重指标仍可独立计算。',
    }
  }
  const weights: Record<string, number> = {}
  for (const path of Object.keys(input).sort(compareText)) {
    const value = input[path]
    if (value === undefined || !Number.isFinite(value)) {
      throw new EvolutionInputError(
        'invalid-business-criticality',
        '业务关键度权重必须是有限数：' + path,
      )
    }
    weights[path] = value
  }
  return {
    status: 'provided',
    weights,
    appliedToFrequencyWeight: false,
    note: '业务关键度权重独立保存与展示，不参与 W_i、归一化权重、传播暴露或传播成本计算。',
  }
}

function businessCriticalityForIdentity(
  weights: Readonly<Record<string, number>>,
  identity: IdentityState,
): number | null {
  for (const path of identityPaths(identity)) {
    const value = weights[path]
    if (value !== undefined) return value
  }
  return null
}

interface PropagationMissingInput {
  readonly window: EvolutionWindowSummary
  readonly thresholds: EvolutionThresholds & { readonly source: string }
  readonly graphEndRaw: SnapshotPoint<PreparedGraph> | null
  readonly business: EvolutionBusinessCriticality
  readonly reasons: readonly EvolutionMissingReason[]
}

function propagationMissingReport(input: PropagationMissingInput): EvolutionPropagationReport {
  return {
    algorithmVersion: WEIGHTED_PROPAGATION_ALGORITHM_VERSION,
    status: 'missing',
    missingReasons: input.reasons,
    window: input.window,
    thresholds: input.thresholds,
    effectiveProductionCommitCount: null,
    weightSum: null,
    weightSumMayExceedOne: true,
    normalizedWeightSum: null,
    totalExposure: null,
    weightedAverageImpact: null,
    normalizedWeightedPropagationCost: null,
    graph: {
      snapshotCommit: input.graphEndRaw?.commit ?? null,
      complete: input.graphEndRaw?.value.complete ?? false,
      moduleCount: null,
      uncoveredFileCount: null,
    },
    businessCriticality: input.business,
    files: [],
    normalizedDependentExposure: null,
    topDependents: [],
    topExposure: [],
    topHighFrequencyHighImpact: [],
  }
}

function propagationMissingReasons(input: {
  readonly graphEndRaw: SnapshotPoint<PreparedGraph> | null
  readonly covered: boolean
  readonly moduleCount: number | null
}): EvolutionMissingReason[] {
  if (input.graphEndRaw === null) {
    return [reason('graph-snapshot-missing', '无窗口结束依赖图快照；传播影响与成本为 null')]
  }
  if (!input.graphEndRaw.value.complete) {
    return [reason('graph-incomplete', '窗口结束依赖图不完整；传播影响与成本为 null')]
  }
  if (!input.covered) {
    return [reason('graph-missing-changed-files', '部分变更文件不在窗口结束依赖图中')]
  }
  if (input.moduleCount !== null && input.moduleCount <= 1) {
    return [reason('single-module-graph', '依赖图只有一个模块；归一化加权传播成本无定义')]
  }
  return []
}

export function evaluateWeightedPropagationCost(
  input: EvolutionPropagationInput,
): EvolutionPropagationReport {
  const series = prepareSeries(input)
  return propagationReport(series, series.window(input.window), input)
}

function propagationReport(
  series: Series,
  window: WindowActivity,
  input: EvolutionSeries,
): EvolutionPropagationReport {
  const { resolved, thresholds, activity, effectiveCommitCount } = window
  const topLimit = resolveTopLimit(input.topLimit)
  const business = resolveBusinessCriticality(input.businessCriticality)
  const { graphEnd, graphEndRaw } = graphBoundaries(series, resolved)
  const missingReason = evolutionActivityMissingReason(
    resolved,
    effectiveCommitCount,
    '窗口内没有有效的生产源码变更提交；加权传播指标为 null，而不是 0。',
  )
  if (missingReason !== null) {
    return propagationMissingReport({
      window: resolved,
      thresholds,
      graphEndRaw,
      business,
      reasons: [missingReason],
    })
  }
  const moduleCount = graphEnd === null ? null : graphEnd.value.nodes.size
  const { covered, measured, ...statistics } = propagationStatistics({
    changes: activity.identities.map((identity) => ({
      path: identity.currentPath,
      deleted: identity.lastKind === 'delete',
      commitShas: identity.commitShas,
      businessCriticality: businessCriticalityForIdentity(business.weights, identity),
    })),
    impacts: graphEnd?.value.impacts ?? null,
    effectiveCommitCount,
    thresholds,
    topLimit,
  })
  return {
    algorithmVersion: WEIGHTED_PROPAGATION_ALGORITHM_VERSION,
    status: measured ? 'measured' : 'partial',
    missingReasons: propagationMissingReasons({
      graphEndRaw,
      covered,
      moduleCount,
    }),
    window: resolved,
    thresholds,
    effectiveProductionCommitCount: effectiveCommitCount,
    ...statistics,
    weightSumMayExceedOne: true,
    graph: {
      snapshotCommit: graphEndRaw?.commit ?? null,
      complete: graphEndRaw?.value.complete ?? false,
      moduleCount,
      uncoveredFileCount:
        graphEnd === null
          ? null
          : statistics.files.filter((file) => file.impactedFileCount === null).length,
    },
    businessCriticality: business,
  }
}

export function evaluateEvolutionWindows(
  input: EvolutionSeries & { readonly windows: readonly EvolutionWindow[] },
) {
  const series = prepareSeries(input)
  return input.windows.map((spec) => {
    const window = series.window(spec)
    return {
      evolution: hotspotReport(series, window, input.layerMap),
      propagation: propagationReport(series, window, input),
    }
  })
}
