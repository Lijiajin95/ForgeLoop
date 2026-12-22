/** Deterministic, side-effect-free evolution hotspot and frequency-weighted propagation cost metrics. */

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

export interface EvolutionHotspotInput {
  readonly commits: readonly EvolutionCommit[]
  readonly cutoff: string
  readonly window: EvolutionWindow
  readonly complexitySnapshots?: readonly EvolutionComplexitySnapshot[] | undefined
  readonly graphSnapshots?: readonly EvolutionGraphSnapshot[] | undefined
  readonly layerMap?: Readonly<Record<string, string>> | undefined
  readonly thresholds?: Partial<EvolutionThresholds> | undefined
  readonly classifyPath?: ((path: string) => EvolutionFileClass) | undefined
}

export interface EvolutionPropagationInput {
  readonly commits: readonly EvolutionCommit[]
  readonly cutoff: string
  readonly window: EvolutionWindow
  readonly graphSnapshots?: readonly EvolutionGraphSnapshot[] | undefined
  readonly businessCriticality?: Readonly<Record<string, number>> | undefined
  readonly thresholds?: Partial<EvolutionThresholds> | undefined
  readonly topLimit?: number | undefined
  readonly classifyPath?: ((path: string) => EvolutionFileClass) | undefined
}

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
export const WEIGHTED_PROPAGATION_ALGORITHM_VERSION = 'architecture-weighted-propagation-v1'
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

interface PreparedChange {
  readonly path: string
  readonly oldPath: string | null
  readonly added: number | null
  readonly removed: number | null
  readonly fileClass: EvolutionFileClass
  readonly formattingOnly: boolean
  readonly kind: EvolutionChangeKind
}

interface PreparedCommit {
  readonly index: number
  readonly sha: string
  readonly time: number
  readonly at: string
  readonly changes: readonly PreparedChange[]
}

function changeKindOf(
  status: EvolutionChangeStatus,
  path: string,
  oldPath: string | null,
): EvolutionChangeKind {
  switch (status) {
    case 'added':
      return 'add'
    case 'deleted':
      return 'delete'
    case 'modified':
      return 'modify'
    case 'renamed':
      if (oldPath === null) {
        throw new EvolutionInputError(
          'rename-old-path-missing',
          '重命名变更必须提供 oldPath：' + path,
        )
      }
      return directoryOf(oldPath) === directoryOf(path) ? 'rename' : 'move'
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
  const oldPath = change.oldPath ?? null
  if (change.status === 'renamed') {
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
  }
  return {
    path: change.path,
    oldPath: change.status === 'renamed' ? oldPath : null,
    added,
    removed,
    fileClass: change.fileClass ?? classifyPath(change.path),
    formattingOnly: change.formattingOnly === true,
    kind: changeKindOf(change.status, change.path, oldPath),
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

type WindowSelection = {
  readonly selectedIndices: readonly number[]
  readonly baselineIndex: number | null
  readonly truncated: boolean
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

function selectCommitWindow(cutoffIndex: number, count: number): WindowSelection {
  const startIndex = Math.max(0, cutoffIndex + 1 - count)
  const selectedIndices: number[] = []
  for (let index = startIndex; index <= cutoffIndex; index += 1) selectedIndices.push(index)
  return {
    selectedIndices,
    baselineIndex: startIndex > 0 ? startIndex - 1 : null,
    truncated: cutoffIndex + 1 < count,
  }
}

function selectDayWindow(
  prepared: readonly PreparedCommit[],
  cutoffIndex: number,
  days: number,
): WindowSelection {
  const cutoffCommit = prepared[cutoffIndex]
  if (cutoffCommit === undefined)
    throw new EvolutionInputError('cutoff-not-found', '无法定位观察截止提交')
  const cutoffTime = cutoffCommit.time
  const threshold = cutoffTime - days * DAY_MS
  const selectedIndices: number[] = []
  for (let index = 0; index <= cutoffIndex; index += 1) {
    const commit = prepared[index]
    if (commit === undefined) continue
    if (commit.time >= threshold && commit.time <= cutoffTime) selectedIndices.push(index)
  }
  const first = selectedIndices[0]
  return {
    selectedIndices,
    baselineIndex: first !== undefined && first > 0 ? first - 1 : null,
    truncated: false,
  }
}

function selectRangeWindow(
  prepared: readonly PreparedCommit[],
  cutoffIndex: number,
  from: string,
  to: string,
): WindowSelection {
  let fromIndex = -1
  let toIndex = -1
  for (let index = 0; index <= cutoffIndex; index += 1) {
    const commit = prepared[index]
    if (commit === undefined) continue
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
  const selectedIndices: number[] = []
  for (let index = fromIndex; index <= toIndex; index += 1) selectedIndices.push(index)
  return { selectedIndices, baselineIndex: fromIndex > 0 ? fromIndex - 1 : null, truncated: false }
}

function emptyResolvedWindow(window: EvolutionWindow, cutoff: string): ResolvedEvolutionWindow {
  return {
    spec: window,
    label: evolutionWindowLabel(window),
    cutoff,
    cutoffAt: null,
    selectedCommits: [],
    selectedCommitCount: 0,
    availableCommitCount: 0,
    ignoredFutureCommitCount: 0,
    baselineCommit: null,
    windowStartAt: null,
    windowEndAt: null,
    truncated: window.kind === 'commits',
    selectedIndices: [],
    firstSelectedIndex: null,
    lastSelectedIndex: null,
    baselineIndex: null,
  }
}

function selectWindow(
  prepared: readonly PreparedCommit[],
  cutoffIndex: number,
  window: EvolutionWindow,
): WindowSelection {
  switch (window.kind) {
    case 'commits':
      return selectCommitWindow(cutoffIndex, window.count)
    case 'days':
      return selectDayWindow(prepared, cutoffIndex, window.days)
    case 'range':
      return selectRangeWindow(prepared, cutoffIndex, window.from, window.to)
  }
}

function findCommitIndex(prepared: readonly PreparedCommit[], sha: string): number {
  for (let index = 0; index < prepared.length; index += 1) {
    const commit = prepared[index]
    if (commit !== undefined && commit.sha === sha) return index
  }
  return -1
}

function buildResolvedWindow(
  prepared: readonly PreparedCommit[],
  window: EvolutionWindow,
  cutoffIndex: number,
  selection: WindowSelection,
): ResolvedEvolutionWindow {
  const cutoffCommit = prepared[cutoffIndex]
  if (cutoffCommit === undefined)
    throw new EvolutionInputError('cutoff-not-found', '无法定位观察截止提交')
  const firstIndex = selection.selectedIndices[0] ?? null
  const lastIndex = selection.selectedIndices.at(-1) ?? null
  const firstCommit = firstIndex === null ? undefined : prepared[firstIndex]
  const lastCommit = lastIndex === null ? undefined : prepared[lastIndex]
  const baselineCommit =
    selection.baselineIndex === null ? undefined : prepared[selection.baselineIndex]
  const selectedCommits = selection.selectedIndices.flatMap((index) => {
    const commit = prepared[index]
    return commit === undefined ? [] : [commit.sha]
  })
  return {
    spec: window,
    label: evolutionWindowLabel(window),
    cutoff: cutoffCommit.sha,
    cutoffAt: cutoffCommit.at,
    selectedCommits,
    selectedCommitCount: selectedCommits.length,
    availableCommitCount: cutoffIndex + 1,
    ignoredFutureCommitCount: prepared.length - cutoffIndex - 1,
    baselineCommit: baselineCommit?.sha ?? null,
    windowStartAt: firstCommit?.at ?? null,
    windowEndAt: lastCommit?.at ?? null,
    truncated: selection.truncated,
    selectedIndices: selection.selectedIndices,
    firstSelectedIndex: firstIndex,
    lastSelectedIndex: lastIndex,
    baselineIndex: selection.baselineIndex,
  }
}

function resolvePreparedWindow(
  prepared: readonly PreparedCommit[],
  cutoff: string,
  window: EvolutionWindow,
): ResolvedEvolutionWindow {
  validateWindow(window)
  if (cutoff === '') throw new EvolutionInputError('invalid-cutoff', 'cutoff 不能为空')
  if (prepared.length === 0) return emptyResolvedWindow(window, cutoff)
  const cutoffIndex = findCommitIndex(prepared, cutoff)
  if (cutoffIndex < 0)
    throw new EvolutionInputError('cutoff-not-found', 'cutoff 不在提交序列中：' + cutoff)
  return buildResolvedWindow(
    prepared,
    window,
    cutoffIndex,
    selectWindow(prepared, cutoffIndex, window),
  )
}

type SnapshotPoint<T> = { readonly commit: string; readonly index: number; readonly value: T }

interface PreparedComplexitySnapshot {
  readonly commit: string
  readonly index: number
  readonly files: ReadonlyMap<string, EvolutionComplexityFileSnapshot>
}

interface PreparedGraph {
  readonly commit: string
  readonly index: number
  readonly nodes: ReadonlyMap<string, EvolutionGraphNode>
  readonly dependencies: ReadonlyMap<string, readonly string[]>
  readonly impacts: ReadonlyMap<string, readonly string[]>
  readonly complete: boolean
  readonly issues: readonly string[]
}

function snapshotIndexBySha(prepared: readonly PreparedCommit[]): ReadonlyMap<string, number> {
  const map = new Map<string, number>()
  for (const commit of prepared) map.set(commit.sha, commit.index)
  return map
}

function prepareComplexitySnapshot(
  snapshot: EvolutionComplexitySnapshot,
  index: number,
): PreparedComplexitySnapshot {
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
  return { commit: snapshot.commit, index, files }
}

function computeImpacts(
  dependencies: ReadonlyMap<string, readonly string[]>,
): ReadonlyMap<string, readonly string[]> {
  const result = new Map<string, readonly string[]>()
  for (const path of dependencies.keys()) {
    const visited = new Set<string>()
    const queue: string[] = [...(dependencies.get(path) ?? [])]
    for (let position = 0; position < queue.length; position += 1) {
      const current = queue[position]
      if (current === undefined || visited.has(current)) continue
      visited.add(current)
      for (const next of dependencies.get(current) ?? []) {
        if (!visited.has(next)) queue.push(next)
      }
    }
    visited.delete(path)
    result.set(path, [...visited].sort(compareText))
  }
  return result
}

function prepareGraphSnapshot(snapshot: EvolutionGraphSnapshot, index: number): PreparedGraph {
  const nodes = new Map<string, EvolutionGraphNode>()
  const issues: string[] = []
  for (const node of snapshot.nodes) {
    if (node.path === '') {
      throw new EvolutionInputError(
        'invalid-snapshot-path',
        '依赖图快照包含空路径：' + snapshot.commit,
      )
    }
    if (nodes.has(node.path)) issues.push('重复模块路径：' + node.path)
    nodes.set(node.path, node)
  }
  const dependencies = new Map<string, readonly string[]>()
  for (const node of snapshot.nodes) {
    const targets = [...new Set(node.dependsOn)].sort(compareText)
    for (const target of targets) {
      if (!nodes.has(target)) issues.push('依赖目标不在图快照中：' + node.path + ' → ' + target)
    }
    dependencies.set(node.path, targets)
  }
  const complete = snapshot.complete !== false && issues.length === 0
  const impacts = complete ? computeImpacts(dependencies) : new Map<string, readonly string[]>()
  return { commit: snapshot.commit, index, nodes, dependencies, impacts, complete, issues }
}

function indexComplexitySnapshots(
  snapshots: readonly EvolutionComplexitySnapshot[] | undefined,
  prepared: readonly PreparedCommit[],
): readonly SnapshotPoint<PreparedComplexitySnapshot>[] {
  if (snapshots === undefined) return []
  const indexBySha = snapshotIndexBySha(prepared)
  const seen = new Set<string>()
  const points: SnapshotPoint<PreparedComplexitySnapshot>[] = []
  for (const snapshot of snapshots) {
    if (seen.has(snapshot.commit)) {
      throw new EvolutionInputError(
        'duplicate-snapshot-commit',
        '复杂度快照提交重复：' + snapshot.commit,
      )
    }
    seen.add(snapshot.commit)
    const index = indexBySha.get(snapshot.commit)
    if (index === undefined) continue
    points.push({
      commit: snapshot.commit,
      index,
      value: prepareComplexitySnapshot(snapshot, index),
    })
  }
  return points.sort((left, right) => left.index - right.index)
}

function indexGraphSnapshots(
  snapshots: readonly EvolutionGraphSnapshot[] | undefined,
  prepared: readonly PreparedCommit[],
): readonly SnapshotPoint<PreparedGraph>[] {
  if (snapshots === undefined) return []
  const indexBySha = snapshotIndexBySha(prepared)
  const seen = new Set<string>()
  const points: SnapshotPoint<PreparedGraph>[] = []
  for (const snapshot of snapshots) {
    if (seen.has(snapshot.commit)) {
      throw new EvolutionInputError(
        'duplicate-snapshot-commit',
        '依赖图快照提交重复：' + snapshot.commit,
      )
    }
    seen.add(snapshot.commit)
    const index = indexBySha.get(snapshot.commit)
    if (index === undefined) continue
    points.push({ commit: snapshot.commit, index, value: prepareGraphSnapshot(snapshot, index) })
  }
  return points.sort((left, right) => left.index - right.index)
}

function latestPointAt<T>(
  points: readonly SnapshotPoint<T>[],
  targetIndex: number | null,
): SnapshotPoint<T> | null {
  if (targetIndex === null) return null
  let best: SnapshotPoint<T> | null = null
  for (const point of points) {
    if (point.index <= targetIndex && (best === null || point.index > best.index)) best = point
  }
  return best
}

function latestPointInRange<T>(
  points: readonly SnapshotPoint<T>[],
  minIndex: number | null,
  maxIndex: number | null,
): SnapshotPoint<T> | null {
  if (minIndex === null || maxIndex === null) return null
  let best: SnapshotPoint<T> | null = null
  for (const point of points) {
    if (
      point.index >= minIndex &&
      point.index <= maxIndex &&
      (best === null || point.index > best.index)
    ) {
      best = point
    }
  }
  return best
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
  readonly effectiveCommitShas: readonly string[]
  readonly effectiveCommitIndices: readonly number[]
  readonly identities: readonly IdentityState[]
  readonly commitIdentityIds: ReadonlyMap<string, readonly number[]>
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
    if (oldPath === null) {
      throw new EvolutionInputError(
        'rename-old-path-missing',
        '重命名变更必须提供 oldPath：' + commit.sha,
      )
    }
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
  readonly effectiveCommitShas: string[]
  readonly effectiveCommitIndices: number[]
  readonly commitIdentityIds: Map<string, readonly number[]>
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
    effectiveCommitShas: [],
    effectiveCommitIndices: [],
    commitIdentityIds: new Map<string, readonly number[]>(),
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
  const touched = new Set<number>()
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
    touched.add(identity.id)
  }
  if (touched.size > 0) {
    state.effectiveCommitShas.push(commit.sha)
    state.effectiveCommitIndices.push(commit.index)
    state.commitIdentityIds.set(commit.sha, [...touched])
  }
}

function buildActivity(
  prepared: readonly PreparedCommit[],
  resolved: ResolvedEvolutionWindow,
): EvolutionActivity {
  const state = createActivityState()
  for (const index of resolved.selectedIndices) {
    const commit = prepared[index]
    if (commit === undefined) continue
    processActivityCommit(commit, state)
  }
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
    effectiveCommitShas: state.effectiveCommitShas,
    effectiveCommitIndices: state.effectiveCommitIndices,
    identities: state.identities,
    commitIdentityIds: state.commitIdentityIds,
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

function resolveHotspotSnapshots(
  prepared: readonly PreparedCommit[],
  resolved: ResolvedEvolutionWindow,
  complexitySnapshots: readonly EvolutionComplexitySnapshot[] | undefined,
  graphSnapshots: readonly EvolutionGraphSnapshot[] | undefined,
) {
  const complexityPoints = indexComplexitySnapshots(complexitySnapshots, prepared)
  const graphPoints = indexGraphSnapshots(graphSnapshots, prepared)
  const graphStartRaw = latestPointAt(graphPoints, resolved.baselineIndex)
  const graphEndRaw = latestPointInRange(
    graphPoints,
    resolved.firstSelectedIndex,
    resolved.lastSelectedIndex,
  )
  return {
    complexityStart: latestPointAt(complexityPoints, resolved.baselineIndex),
    complexityEnd: latestPointInRange(
      complexityPoints,
      resolved.firstSelectedIndex,
      resolved.lastSelectedIndex,
    ),
    graphStart: graphStartRaw !== null && graphStartRaw.value.complete ? graphStartRaw : null,
    graphEnd: graphEndRaw !== null && graphEndRaw.value.complete ? graphEndRaw : null,
    graphEndRaw,
  }
}

type HotspotSnapshots = ReturnType<typeof resolveHotspotSnapshots>

function complexityLines(
  point: SnapshotPoint<PreparedComplexitySnapshot> | null,
  path: string,
): number | null {
  if (point === null) return null
  const entry = point.value.files.get(path)
  return entry?.lines ?? null
}

function complexityValue(
  point: SnapshotPoint<PreparedComplexitySnapshot> | null,
  path: string,
): number | null {
  if (point === null) return null
  const entry = point.value.files.get(path)
  return entry?.complexity ?? null
}

function graphDependencies(
  point: SnapshotPoint<PreparedGraph> | null,
  path: string,
): number | null {
  if (point === null) return null
  const targets = point.value.dependencies.get(path)
  return targets === undefined ? null : targets.length
}

function graphImpact(point: SnapshotPoint<PreparedGraph> | null, path: string): number | null {
  if (point === null) return null
  const impacted = point.value.impacts.get(path)
  return impacted === undefined ? null : impacted.length
}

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
  const endNode = graphEnd === null ? undefined : graphEnd.value.nodes.get(identity.currentPath)
  if (endNode?.layer !== undefined && endNode.layer !== '') return endNode.layer
  const startNode = graphStart === null ? undefined : graphStart.value.nodes.get(identity.startPath)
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
  coChangeCommitCount: number
  coChangePartnerCount: number
  sameComponentCoChangeCount: number
  crossComponentCoChangeCount: number
  unknownComponentCoChangeCount: number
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

interface HotspotBuildContext {
  readonly resolved: ResolvedEvolutionWindow
  readonly activity: EvolutionActivity
  readonly snapshots: HotspotSnapshots
  readonly thresholds: EvolutionThresholds
  readonly layerMap: Readonly<Record<string, string>> | undefined
  readonly effectiveCommitCount: number
}

interface PairAccumulator {
  readonly leftId: number
  readonly rightId: number
  count: number
  readonly commits: Set<string>
}

function buildPairAccumulators(
  commitIdentityIds: ReadonlyMap<string, readonly number[]>,
): readonly PairAccumulator[] {
  const pairs = new Map<string, PairAccumulator>()
  for (const [sha, ids] of commitIdentityIds) {
    if (ids.length < 2) continue
    for (let left = 0; left < ids.length; left += 1) {
      for (let right = left + 1; right < ids.length; right += 1) {
        const first = ids[left]
        const second = ids[right]
        if (first === undefined || second === undefined) continue
        const leftId = Math.min(first, second)
        const rightId = Math.max(first, second)
        const key = leftId + ':' + rightId
        const current = pairs.get(key) ?? { leftId, rightId, count: 0, commits: new Set<string>() }
        current.count += 1
        current.commits.add(sha)
        pairs.set(key, current)
      }
    }
  }
  return [...pairs.values()]
}

function addCoMetrics(
  metricsById: ReadonlyMap<number, CoChangeMetrics>,
  id: number,
  count: number,
  crossComponent: boolean | null,
): void {
  const metrics = metricsById.get(id)
  if (metrics === undefined) return
  metrics.coChangeCount += count
  metrics.coChangePartnerCount += 1
  if (crossComponent === null) metrics.unknownComponentCoChangeCount += count
  else if (crossComponent) metrics.crossComponentCoChangeCount += count
  else metrics.sameComponentCoChangeCount += count
}

interface CoChangePairContext {
  readonly pathById: ReadonlyMap<number, string>
  readonly frequencyById: ReadonlyMap<number, number>
  readonly componentById: ReadonlyMap<number, string | null>
  readonly effectiveCommitCount: number
}

function buildCoChangePair(accumulator: PairAccumulator, context: CoChangePairContext) {
  const pathA = context.pathById.get(accumulator.leftId)
  const pathB = context.pathById.get(accumulator.rightId)
  if (pathA === undefined || pathB === undefined) return null
  const leftFirst = compareText(pathA, pathB) <= 0
  const left = leftFirst ? pathA : pathB
  const right = leftFirst ? pathB : pathA
  const leftId = leftFirst ? accumulator.leftId : accumulator.rightId
  const rightId = leftFirst ? accumulator.rightId : accumulator.leftId
  const leftCount = context.frequencyById.get(leftId) ?? 0
  const rightCount = context.frequencyById.get(rightId) ?? 0
  const co = accumulator.count
  const leftComponent = context.componentById.get(leftId) ?? null
  const rightComponent = context.componentById.get(rightId) ?? null
  const crossComponent =
    leftComponent !== null && rightComponent !== null ? leftComponent !== rightComponent : null
  return {
    leftId,
    rightId,
    pair: {
      left,
      right,
      coChangeCount: co,
      leftCommitCount: leftCount,
      rightCommitCount: rightCount,
      conditionalProbabilityLeftGivenRight: co / rightCount,
      conditionalProbabilityRightGivenLeft: co / leftCount,
      jaccard: co / (leftCount + rightCount - co),
      support: co / context.effectiveCommitCount,
      leftComponent,
      rightComponent,
      crossComponent,
      commitShas: [...accumulator.commits],
    },
  }
}

function buildCoChangeData(
  identities: readonly IdentityState[],
  commitIdentityIds: ReadonlyMap<string, readonly number[]>,
  effectiveCommitCount: number,
  componentById: ReadonlyMap<number, string | null>,
) {
  const frequencyById = new Map<number, number>()
  const pathById = new Map<number, string>()
  const metricsById = new Map<number, CoChangeMetrics>()
  for (const identity of identities) {
    frequencyById.set(identity.id, identity.commitShas.size)
    pathById.set(identity.id, identity.currentPath)
    metricsById.set(identity.id, {
      coChangeCount: 0,
      coChangeCommitCount: 0,
      coChangePartnerCount: 0,
      sameComponentCoChangeCount: 0,
      crossComponentCoChangeCount: 0,
      unknownComponentCoChangeCount: 0,
    })
  }
  let commitsWithCoChange = 0
  for (const ids of commitIdentityIds.values()) {
    if (ids.length < 2) continue
    commitsWithCoChange += 1
    for (const id of ids) {
      const metrics = metricsById.get(id)
      if (metrics !== undefined) metrics.coChangeCommitCount += 1
    }
  }
  const context: CoChangePairContext = {
    pathById,
    frequencyById,
    componentById,
    effectiveCommitCount,
  }
  const pairs: EvolutionCoChangePair[] = []
  for (const accumulator of buildPairAccumulators(commitIdentityIds)) {
    const built = buildCoChangePair(accumulator, context)
    if (built === null) continue
    pairs.push(built.pair)
    addCoMetrics(metricsById, built.leftId, built.pair.coChangeCount, built.pair.crossComponent)
    addCoMetrics(metricsById, built.rightId, built.pair.coChangeCount, built.pair.crossComponent)
  }
  pairs.sort(
    (left, right) =>
      right.coChangeCount - left.coChangeCount ||
      right.jaccard - left.jaccard ||
      compareText(left.left, right.left) ||
      compareText(left.right, right.right),
  )
  return { pairs, metricsById, commitsWithCoChange }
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

function resolveSizeMetrics(
  identity: IdentityState,
  snapshots: HotspotSnapshots,
  formatting: IdentityFormatting,
) {
  const linesAdded = identity.churnKnown ? identity.addedSum : null
  const linesRemoved = identity.churnKnown ? identity.removedSum : null
  const codeChurn = linesAdded !== null && linesRemoved !== null ? linesAdded + linesRemoved : null
  const netGrowth = linesAdded !== null && linesRemoved !== null ? linesAdded - linesRemoved : null
  const rawStart =
    identity.firstKind === 'add'
      ? 0
      : complexityLines(snapshots.complexityStart, identity.startPath)
  const rawEnd =
    identity.lastKind === 'delete'
      ? 0
      : complexityLines(snapshots.complexityEnd, identity.currentPath)
  const sizes = deriveBoundarySizes(rawStart, rawEnd, netGrowth, formatting.changes)
  return {
    linesAdded,
    linesRemoved,
    codeChurn,
    netGrowth,
    linesAtStart: sizes.start,
    linesAtEnd: sizes.end,
    relativeCodeChurn:
      codeChurn !== null && sizes.end !== null && sizes.end > 0 ? codeChurn / sizes.end : null,
    sizeGrowthRate:
      netGrowth !== null && sizes.start !== null && sizes.start > 0
        ? netGrowth / sizes.start
        : null,
    formattingOnlyChanges: formatting.changes,
  }
}

function resolveComplexityGrowth(identity: IdentityState, snapshots: HotspotSnapshots) {
  const complexityAtStart =
    identity.firstKind === 'add'
      ? 0
      : complexityValue(snapshots.complexityStart, identity.startPath)
  const complexityAtEnd =
    identity.lastKind === 'delete'
      ? 0
      : complexityValue(snapshots.complexityEnd, identity.currentPath)
  const complexityGrowth =
    complexityAtStart !== null && complexityAtEnd !== null
      ? complexityAtEnd - complexityAtStart
      : null
  return {
    complexityAtEnd,
    complexityGrowth,
    complexityGrowthRate:
      complexityGrowth !== null && complexityAtStart !== null && complexityAtStart > 0
        ? complexityGrowth / complexityAtStart
        : null,
  }
}

function resolveDependencyGrowth(identity: IdentityState, snapshots: HotspotSnapshots) {
  const added = identity.firstKind === 'add'
  const deleted = identity.lastKind === 'delete'
  const dependenciesAtStart = added
    ? 0
    : graphDependencies(snapshots.graphStart, identity.startPath)
  const dependenciesAtEnd = deleted
    ? 0
    : graphDependencies(snapshots.graphEnd, identity.currentPath)
  const transitiveImpactAtStart = added ? 0 : graphImpact(snapshots.graphStart, identity.startPath)
  const transitiveImpactAtEnd = deleted ? 0 : graphImpact(snapshots.graphEnd, identity.currentPath)
  return {
    dependencyGrowth:
      dependenciesAtStart !== null && dependenciesAtEnd !== null
        ? dependenciesAtEnd - dependenciesAtStart
        : null,
    transitiveImpactAtEnd,
    transitiveImpactGrowth:
      transitiveImpactAtStart !== null && transitiveImpactAtEnd !== null
        ? transitiveImpactAtEnd - transitiveImpactAtStart
        : null,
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
  const size = resolveSizeMetrics(identity, context.snapshots, formatting)
  const complexity = resolveComplexityGrowth(identity, context.snapshots)
  const dependencies = resolveDependencyGrowth(identity, context.snapshots)
  const rounds = consecutiveRounds(context.resolved.selectedIndices, identity.commitIndices)
  const activeSpanDays = Math.max(0, (identity.lastTime - identity.firstTime) / DAY_MS)
  const flags = resolveHotspotFlags({
    frequency,
    complexityAtEnd: complexity.complexityAtEnd,
    transitiveImpactAtEnd: dependencies.transitiveImpactAtEnd,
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
    modificationFrequencyShare:
      context.effectiveCommitCount > 0 ? frequency / context.effectiveCommitCount : 0,
    linesAdded: size.linesAdded,
    linesRemoved: size.linesRemoved,
    codeChurn: size.codeChurn,
    relativeCodeChurn: size.relativeCodeChurn,
    netGrowth: size.netGrowth,
    linesAtStart: size.linesAtStart,
    linesAtEnd: size.linesAtEnd,
    sizeGrowthRate: size.sizeGrowthRate,
    complexityGrowth: complexity.complexityGrowth,
    complexityGrowthRate: complexity.complexityGrowthRate,
    dependencyGrowth: dependencies.dependencyGrowth,
    transitiveImpactGrowth: dependencies.transitiveImpactGrowth,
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
    formattingOnlyChanges: size.formattingOnlyChanges,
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
  } else if (
    files.some((file) => !file.deletedAtEnd && !complexityEnd.value.files.has(file.path))
  ) {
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

function emptyWindowReasons(
  prepared: readonly PreparedCommit[],
  resolved: ResolvedEvolutionWindow,
  noProductionMessage: string,
): EvolutionMissingReason[] {
  if (resolved.selectedIndices.length === 0) {
    return [
      reason(
        prepared.length === 0 ? 'empty-history' : 'empty-window',
        '窗口内没有可观察的第一父提交。',
      ),
    ]
  }
  return [reason('no-production-changes', noProductionMessage)]
}

export function evaluateEvolutionWindow(input: EvolutionHotspotInput): EvolutionHotspotReport {
  const prepared = prepareCommits(input.commits, input.classifyPath ?? classifyEvolutionPath)
  const resolved = resolvePreparedWindow(prepared, input.cutoff, input.window)
  const thresholds = resolveThresholds(input.thresholds)
  const activity = buildActivity(prepared, resolved)
  const effectiveCommitCount = activity.effectiveCommitShas.length
  if (effectiveCommitCount === 0) {
    return {
      algorithmVersion: EVOLUTION_ALGORITHM_VERSION,
      status: 'missing',
      missingReasons: emptyWindowReasons(
        prepared,
        resolved,
        '窗口内没有有效的生产源码变更提交；生产指标为 null，而不是 0。',
      ),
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
  const snapshots = resolveHotspotSnapshots(
    prepared,
    resolved,
    input.complexitySnapshots,
    input.graphSnapshots,
  )
  const context: HotspotBuildContext = {
    resolved,
    activity,
    snapshots,
    thresholds,
    layerMap: input.layerMap,
    effectiveCommitCount,
  }
  const componentById = new Map<number, string | null>()
  for (const identity of activity.identities) {
    componentById.set(
      identity.id,
      componentForIdentity(identity, input.layerMap, snapshots.graphStart, snapshots.graphEnd),
    )
  }
  const coChange = buildCoChangeData(
    activity.identities,
    activity.commitIdentityIds,
    effectiveCommitCount,
    componentById,
  )
  const files = activity.identities
    .map((identity) =>
      buildHotspotFile(
        identity,
        context,
        coChange.metricsById.get(identity.id) ?? {
          coChangeCount: 0,
          coChangeCommitCount: 0,
          coChangePartnerCount: 0,
          sameComponentCoChangeCount: 0,
          crossComponentCoChangeCount: 0,
          unknownComponentCoChangeCount: 0,
        },
      ),
    )
    .sort(compareHotspotFiles)
    .map((file, index) => ({ ...file, rank: index + 1 }))
  return {
    algorithmVersion: EVOLUTION_ALGORITHM_VERSION,
    status: 'measured',
    missingReasons: hotspotMissingReasons(files, snapshots, coChange.pairs),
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
    coChanges: coChange.pairs,
    intersections: buildIntersections(files),
  }
}

export interface EvolutionPropagationFile {
  readonly rank: number
  readonly path: string
  readonly modificationFrequency: number
  readonly weight: number
  readonly normalizedWeight: number
  readonly impactedFileCount: number | null
  readonly exposure: number | null
  readonly highFrequency: boolean
  readonly highImpact: boolean | null
  readonly highFrequencyHighImpact: boolean
  readonly commitShas: readonly string[]
  readonly impactedFiles: readonly string[]
  readonly businessCriticality: number | null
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

function comparePropagationFiles(
  left: EvolutionPropagationFile,
  right: EvolutionPropagationFile,
): number {
  if (left.exposure !== null || right.exposure !== null) {
    if (left.exposure === null) return 1
    if (right.exposure === null) return -1
    if (right.exposure !== left.exposure) return right.exposure - left.exposure
  }
  if (right.modificationFrequency !== left.modificationFrequency) {
    return right.modificationFrequency - left.modificationFrequency
  }
  return compareText(left.path, right.path)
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
    topExposure: [],
    topHighFrequencyHighImpact: [],
  }
}

interface PropagationBuildContext {
  readonly activity: EvolutionActivity
  readonly graphEnd: SnapshotPoint<PreparedGraph> | null
  readonly thresholds: EvolutionThresholds
  readonly effectiveCommitCount: number
  readonly totalFrequency: number
  readonly business: EvolutionBusinessCriticality
}

function buildPropagationFile(
  identity: IdentityState,
  context: PropagationBuildContext,
): EvolutionPropagationFile {
  const frequency = identity.commitShas.size
  const weight = frequency / context.effectiveCommitCount
  const normalizedWeight = context.totalFrequency > 0 ? frequency / context.totalFrequency : 0
  let impactedFiles: readonly string[] = []
  let impactedFileCount: number | null = null
  if (context.graphEnd !== null) {
    if (identity.lastKind === 'delete') {
      impactedFileCount = 0
    } else {
      const impacts = context.graphEnd.value.impacts.get(identity.currentPath)
      if (impacts !== undefined) {
        impactedFiles = impacts
        impactedFileCount = impacts.length
      }
    }
  }
  const highFrequency = frequency >= context.thresholds.highFrequencyMinChanges
  const highImpact =
    impactedFileCount === null
      ? null
      : impactedFileCount >= context.thresholds.highPropagationMinImpact
  return {
    rank: 0,
    path: identity.currentPath,
    modificationFrequency: frequency,
    weight,
    normalizedWeight,
    impactedFileCount,
    exposure: impactedFileCount === null ? null : weight * impactedFileCount,
    highFrequency,
    highImpact,
    highFrequencyHighImpact: highFrequency && highImpact === true,
    commitShas: [...identity.commitShas],
    impactedFiles,
    businessCriticality: businessCriticalityForIdentity(context.business.weights, identity),
  }
}

function propagationAggregates(
  files: readonly EvolutionPropagationFile[],
  moduleCount: number | null,
  effectiveCommitCount: number,
  totalFrequency: number,
) {
  const covered = files.every((file) => file.impactedFileCount !== null)
  const weightSum = totalFrequency / effectiveCommitCount
  const normalizedWeightSum = files.reduce((sum, file) => sum + file.normalizedWeight, 0)
  if (!covered) {
    return {
      covered,
      weightSum,
      normalizedWeightSum,
      totalExposure: null,
      weightedAverageImpact: null,
      normalizedWeightedPropagationCost: null,
    }
  }
  const totalExposure = files.reduce((sum, file) => sum + (file.exposure ?? 0), 0)
  const weightedAverageImpact = files.reduce(
    (sum, file) => sum + file.normalizedWeight * (file.impactedFileCount ?? 0),
    0,
  )
  return {
    covered,
    weightSum,
    normalizedWeightSum,
    totalExposure,
    weightedAverageImpact,
    normalizedWeightedPropagationCost:
      moduleCount !== null && moduleCount > 1 ? weightedAverageImpact / (moduleCount - 1) : null,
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
  const prepared = prepareCommits(input.commits, input.classifyPath ?? classifyEvolutionPath)
  const resolved = resolvePreparedWindow(prepared, input.cutoff, input.window)
  const thresholds = resolveThresholds(input.thresholds)
  const topLimit = resolveTopLimit(input.topLimit)
  const activity = buildActivity(prepared, resolved)
  const business = resolveBusinessCriticality(input.businessCriticality)
  const graphPoints = indexGraphSnapshots(input.graphSnapshots, prepared)
  const graphEndRaw = latestPointInRange(
    graphPoints,
    resolved.firstSelectedIndex,
    resolved.lastSelectedIndex,
  )
  const graphEnd = graphEndRaw !== null && graphEndRaw.value.complete ? graphEndRaw : null
  const effectiveCommitCount = activity.effectiveCommitShas.length
  if (effectiveCommitCount === 0) {
    return propagationMissingReport({
      window: resolved,
      thresholds,
      graphEndRaw,
      business,
      reasons: emptyWindowReasons(
        prepared,
        resolved,
        '窗口内没有有效的生产源码变更提交；加权传播指标为 null，而不是 0。',
      ),
    })
  }
  const totalFrequency = activity.identities.reduce(
    (sum, identity) => sum + identity.commitShas.size,
    0,
  )
  const moduleCount = graphEnd === null ? null : graphEnd.value.nodes.size
  const context: PropagationBuildContext = {
    activity,
    graphEnd,
    thresholds,
    effectiveCommitCount,
    totalFrequency,
    business,
  }
  const files = activity.identities
    .map((identity) => buildPropagationFile(identity, context))
    .sort(comparePropagationFiles)
    .map((file, index) => ({ ...file, rank: index + 1 }))
  const aggregates = propagationAggregates(files, moduleCount, effectiveCommitCount, totalFrequency)
  const measured =
    aggregates.covered && graphEnd !== null && aggregates.normalizedWeightedPropagationCost !== null
  return {
    algorithmVersion: WEIGHTED_PROPAGATION_ALGORITHM_VERSION,
    status: measured ? 'measured' : 'partial',
    missingReasons: propagationMissingReasons({
      graphEndRaw,
      covered: aggregates.covered,
      moduleCount,
    }),
    window: resolved,
    thresholds,
    effectiveProductionCommitCount: effectiveCommitCount,
    weightSum: aggregates.weightSum,
    weightSumMayExceedOne: true,
    normalizedWeightSum: aggregates.normalizedWeightSum,
    totalExposure: aggregates.totalExposure,
    weightedAverageImpact: aggregates.weightedAverageImpact,
    normalizedWeightedPropagationCost: aggregates.normalizedWeightedPropagationCost,
    graph: {
      snapshotCommit: graphEndRaw?.commit ?? null,
      complete: graphEndRaw?.value.complete ?? false,
      moduleCount,
      uncoveredFileCount:
        graphEnd === null ? null : files.filter((file) => file.impactedFileCount === null).length,
    },
    businessCriticality: business,
    files,
    topExposure: files.filter((file) => file.exposure !== null).slice(0, topLimit),
    topHighFrequencyHighImpact: files
      .filter((file) => file.highFrequency && file.highFrequencyHighImpact)
      .slice(0, topLimit),
  }
}
