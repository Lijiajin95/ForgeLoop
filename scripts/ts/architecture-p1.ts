#!/usr/bin/env node

import { recordedRuleTests } from './support/architecture-rule-cases.ts'
import { riskSignals, type FileSignals } from './support/architecture-risk-signals.ts'
import { riskEvidence } from './support/architecture-risk-evidence.ts'
import {
  analysisScope,
  loadFacts,
  storeFacts,
  type StoredFacts,
} from './support/architecture-fact-cache.ts'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { semanticLibraryInput } from '../../packages/forgeloop/lib/runtime/architecture-semantic-input.js'
import { DatabaseSync } from 'node:sqlite'
import { asRecord } from '../../packages/forgeloop/src/domain/json.ts'
import {
  ArchitectureP1Store,
  ARCHITECTURE_P1_SCHEMA,
} from '../../packages/forgeloop/src/records/architecture-p1.ts'
import { architectureCommitSha } from '../../packages/forgeloop/src/records/architecture-metrics.ts'
import { inspectCommittedSources } from './architecture-commits.ts'
import {
  aggregateComplexity,
  COMPLEXITY_ALGORITHM,
  COMPLEXITY_THRESHOLD_SOURCES,
  DEFAULT_COMPLEXITY_THRESHOLDS,
  applyGraphComplexity,
  measureFileComplexity,
  type FileComplexity,
} from './support/architecture-complexity.ts'
import {
  classifyEvolutionPath,
  EVOLUTION_ALGORITHM_VERSION,
  STANDARD_EVOLUTION_WINDOWS,
  WEIGHTED_PROPAGATION_ALGORITHM_VERSION,
  evaluateEvolutionWindow,
  evaluateWeightedPropagationCost,
  evolutionWindowLabel,
  type EvolutionCommit,
  type EvolutionComplexitySnapshot,
  type EvolutionFileChange,
  type EvolutionGraphSnapshot,
  type EvolutionWindow,
} from '../../packages/forgeloop/src/domain/architecture-evolution.ts'
import {
  ARCHITECTURE_RISK_ALGORITHM,
  detectArchitectureRisks,
  type ArchitectureRiskDetection,
  type RiskCommitFact,
  type RiskFileFact,
} from '../../packages/forgeloop/src/domain/architecture-risks.ts'
import {
  STRUCTURAL_DECOUPLING_ALGORITHM,
  structuralDecoupling,
  type StructuralDecouplingResult,
} from '../../packages/forgeloop/src/domain/architecture-decoupling.ts'
import {
  analyzeSemanticMapping,
  SEMANTIC_MAPPING_ALGORITHM_VERSION,
  type SemanticMappingAnalysis,
} from '../../packages/forgeloop/lib/domain/architecture-semantic-mapping.js'

export const P1_ALGORITHM_VERSION = 'architecture-p1-v1'
const DAY_MS = 86_400_000
const SOURCE_ROOT = 'packages/forgeloop/src'

export interface CommitInfo {
  readonly sha: string
  readonly committedAt: string
  readonly time: number
  readonly parent: string | null
}

type GraphNode = { readonly path: string; readonly layer: string; readonly dependsOn: string[] }

export interface P1CommitFacts {
  readonly sha: string
  readonly committedAt: string
  readonly parent: string | null
  readonly graph: readonly GraphNode[] | null
  readonly files: readonly FileComplexity[] | null
  readonly signals: readonly FileSignals[] | null
  readonly changes: readonly EvolutionFileChange[]
  readonly addedRanges: Readonly<Record<string, readonly { start: number; end: number }[]>>
  readonly evaluatorDigests: {
    readonly policySha256: string | null
    readonly checkerSha256: string | null
    readonly measurementSha256: string | null
  }
}

export type SourceFacts = { complexity: FileComplexity; signals: FileSignals }
export interface P1FactCache {
  scope: string
  policyRef?: string | undefined
  cacheHits: { snapshots: number; files: number; changes: number }
  readonly used: Set<string>
  readonly snapshots: Map<string, StoredFacts>
  readonly sourceFacts: Map<string, SourceFacts>
  readonly facts: Map<string, P1CommitFacts>
  readonly changes: Map<string, readonly EvolutionFileChange[]>
  readonly timings: { evaluatorMs: number; complexityMs: number; gitMs: number }
}

export function newP1Cache(): P1FactCache {
  return {
    scope: '',
    cacheHits: { snapshots: 0, files: 0, changes: 0 },
    used: new Set(),
    snapshots: new Map(),
    sourceFacts: new Map(),
    facts: new Map(),
    changes: new Map(),
    timings: { evaluatorMs: 0, complexityMs: 0, gitMs: 0 },
  }
}

function git(root: string, args: readonly string[]): string {
  return execFileSync('git', ['--no-replace-objects', ...args], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
  })
}

export function firstParentCommits(root: string, cutoff: string, count: number): CommitInfo[] {
  const lines = git(root, [
    'log',
    '--first-parent',
    '-n',
    String(count),
    '--format=%H%x09%cI%x09%P',
    cutoff,
  ])
    .trim()
    .split('\n')
    .filter((line) => line !== '')
  const commits: CommitInfo[] = []
  for (const line of lines) {
    const [sha, at, parents] = line.split('\t')
    if (sha === undefined || at === undefined) throw new Error('unexpected log line: ' + line)
    commits.push({
      sha,
      committedAt: at,
      time: Date.parse(at),
      parent: parents === undefined || parents === '' ? null : (parents.split(' ')[0] ?? null),
    })
  }
  return commits.reverse()
}

function numstatOf(
  root: string,
  sha: string,
): Map<string, { added: number | null; removed: number | null }> {
  const result = new Map<string, { added: number | null; removed: number | null }>()
  const lines = git(root, ['show', '--first-parent', '--format=', '--numstat', '-M', sha])
    .split('\n')
    .filter((line) => line !== '')
  for (const line of lines) {
    const parts = line.split('\t')
    const addedRaw = parts[0] ?? '-'
    const removedRaw = parts[1] ?? '-'
    const rawPath = parts.slice(2).join('\t')
    const path = rawPath.includes(' => ') ? rawPath.slice(rawPath.lastIndexOf(' => ') + 4) : rawPath
    result.set(path, {
      added: addedRaw === '-' ? null : Number(addedRaw),
      removed: removedRaw === '-' ? null : Number(removedRaw),
    })
  }
  return result
}

function changeFromStatus(
  line: string,
  numstat: ReadonlyMap<string, { added: number | null; removed: number | null }>,
): EvolutionFileChange | null {
  const parts = line.split('\t')
  const code = parts[0] ?? ''
  const kind = code.charAt(0)
  if (kind === 'R') {
    const oldPath = parts[1]
    const path = parts[2]
    if (oldPath === undefined || path === undefined) return null
    const counts = numstat.get(path) ?? { added: 0, removed: 0 }
    return {
      path,
      oldPath,
      status: 'renamed',
      added: counts.added,
      removed: counts.removed,
      fileClass: classifyEvolutionPath(path),
    }
  }
  const path = parts[1]
  if (path === undefined) return null
  const counts = numstat.get(path) ?? { added: 0, removed: 0 }
  const status = kind === 'A' || kind === 'C' ? 'added' : kind === 'D' ? 'deleted' : 'modified'
  return {
    path,
    status,
    added: counts.added,
    removed: counts.removed,
    fileClass: classifyEvolutionPath(path),
  }
}

export function parseEvolutionChanges(root: string, sha: string): EvolutionFileChange[] {
  const numstat = numstatOf(root, sha)
  const lines = git(root, ['show', '--first-parent', '--format=', '--name-status', '-M', sha])
    .split('\n')
    .filter((line) => line !== '')
  const changes: EvolutionFileChange[] = []
  for (const line of lines) {
    const change = changeFromStatus(line, numstat)
    if (change !== null) changes.push(change)
  }
  return changes
}

export function parseAddedRanges(
  diffText: string,
): Record<string, { start: number; end: number }[]> {
  const result: Record<string, { start: number; end: number }[]> = {}
  let path = ''
  for (const line of diffText.split('\n')) {
    if (line.startsWith('+++ b/')) {
      path = line.slice('+++ b/'.length).trim()
      continue
    }
    if (!line.startsWith('@@ ') || path === '') continue
    const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (match === null) continue
    const start = Number(match[1])
    const count = match[2] === undefined ? 1 : Number(match[2])
    if (count <= 0) continue
    const list = result[path] ?? []
    list.push({ start, end: start + count - 1 })
    result[path] = list
  }
  for (const key of Object.keys(result)) result[key] = mergeRanges(result[key] ?? [])
  return result
}

function mergeRanges(
  ranges: readonly { start: number; end: number }[],
): { start: number; end: number }[] {
  const sorted = [...ranges].sort((left, right) => left.start - right.start)
  const merged: { start: number; end: number }[] = []
  for (const range of sorted) {
    const last = merged.at(-1)
    if (last !== undefined && range.start <= last.end + 1) last.end = Math.max(last.end, range.end)
    else merged.push({ ...range })
  }
  return merged
}

function addedRangesFor(
  root: string,
  commit: string,
  parent: string | null,
): Record<string, { start: number; end: number }[]> {
  if (parent === null) return {}
  const text = git(root, [
    'diff',
    '-U0',
    '--no-ext-diff',
    '--no-textconv',
    parent,
    commit,
    '--',
    SOURCE_ROOT,
  ])
  return parseAddedRanges(text)
}

function changesFor(root: string, sha: string, cache: P1FactCache): readonly EvolutionFileChange[] {
  const cached = cache.changes.get(sha)
  if (cached !== undefined && !cache.used.has(sha)) cache.cacheHits.changes++
  cache.used.add(sha)
  if (cached !== undefined) return cached
  const started = performance.now()
  const changes = parseEvolutionChanges(root, sha)
  cache.timings.gitMs += Math.round(performance.now() - started)
  cache.changes.set(sha, changes)
  return changes
}

function restoreSnapshot(
  info: CommitInfo,
  changes: readonly EvolutionFileChange[],
  cache: P1FactCache,
): P1CommitFacts | undefined {
  const previous = cache.snapshots.get(info.sha)
  if (
    !previous?.graph ||
    previous.parent !== info.parent ||
    previous.committedAt !== info.committedAt
  )
    return undefined
  const sources = previous.keys.map((key) => cache.sourceFacts.get(key))
  if (!sources.every((item): item is SourceFacts => item !== undefined)) return undefined
  const facts = {
    ...previous,
    changes,
    signals: sources.map((s) => s.signals),
    files: applyGraphComplexity(
      sources.map((s) => s.complexity),
      previous.graph,
    ),
  }
  cache.facts.set(info.sha, facts)
  cache.cacheHits.snapshots++
  cache.cacheHits.files += sources.length
  return facts
}

function factsFor(
  root: string,
  info: CommitInfo,
  cache: P1FactCache,
  log: (line: string) => void,
): P1CommitFacts {
  const cached = cache.facts.get(info.sha)
  if (cached !== undefined) {
    cache.used.add(info.sha)
    return cached
  }
  const changes = changesFor(root, info.sha, cache)

  const restored = restoreSnapshot(info, changes, cache)
  if (restored) return restored
  const keys: string[] = []
  let files: readonly FileComplexity[] | null = null
  let signals: readonly FileSignals[] | null = null
  let graph: readonly GraphNode[] | null = null
  let digests: P1CommitFacts['evaluatorDigests'] = {
    policySha256: null,
    checkerSha256: null,
    measurementSha256: null,
  }
  const evalStart = performance.now()
  try {
    const scan = inspectCommittedSources(root, info.sha, cache.policyRef)
    cache.timings.evaluatorMs += Math.round(performance.now() - evalStart)
    graph = scan.graph.map((node) => ({ ...node, dependsOn: [...node.dependsOn] }))
    digests = {
      policySha256: scan.policySha256,
      checkerSha256: scan.checkerSha256,
      measurementSha256: scan.measurementSha256,
    }
    const start = performance.now()
    const raw = scan.sources.map(({ path, source }) => {
      const key = path + '@' + createHash('sha256').update(source).digest('hex')
      keys.push(key)
      const prior = cache.sourceFacts.get(key)
      if (prior) return prior
      const measured = {
        complexity: measureFileComplexity(path, source),
        signals: riskSignals(path, source),
      }
      cache.sourceFacts.set(key, measured)
      return measured
    })
    files = applyGraphComplexity(
      raw.map((s) => s.complexity),
      graph,
    )
    signals = raw.map((s) => s.signals)
    cache.timings.complexityMs += Math.round(performance.now() - start)
  } catch (error) {
    log('历史图不可用 ' + info.sha + ' ' + String(error))
  }
  const facts: P1CommitFacts = {
    sha: info.sha,
    committedAt: info.committedAt,
    parent: info.parent,
    graph,
    files,
    signals,
    changes,
    addedRanges: addedRangesFor(root, info.sha, info.parent),
    evaluatorDigests: digests,
  }
  if (graph && files) {
    cache.snapshots.set(info.sha, {
      sha: info.sha,
      parent: info.parent,
      committedAt: info.committedAt,
      graph,
      keys,
      addedRanges: facts.addedRanges,
      evaluatorDigests: digests,
    })
  }
  cache.facts.set(info.sha, facts)
  return facts
}

function layerDefinitions(
  root: string,
  policyRef?: string,
): readonly { name: string; mayImport: readonly string[] }[] {
  const contract = asRecord(
    JSON.parse(
      policyRef === undefined
        ? readFileSync(join(root, 'contracts/architecture.json'), 'utf8')
        : git(root, ['show', policyRef + ':contracts/architecture.json']),
    ),
  )
  const layers = contract?.['layers']
  if (!Array.isArray(layers)) return []
  const result: { name: string; mayImport: readonly string[] }[] = []
  for (const item of layers) {
    const record = asRecord(item)
    const name = record?.['name']
    const mayImport = record?.['may_import']
    if (typeof name !== 'string') continue
    result.push({
      name,
      mayImport: Array.isArray(mayImport)
        ? mayImport.filter((dependency): dependency is string => typeof dependency === 'string')
        : [],
    })
  }
  return result
}

export function layerOrderOf(root: string, policyRef?: string): readonly string[] {
  const layers = layerDefinitions(root, policyRef)
  const names = layers.map((layer) => layer.name)
  const incoming = new Map<string, number>(names.map((name) => [name, 0]))
  for (const layer of layers)
    for (const dependency of layer.mayImport)
      if (incoming.has(dependency)) incoming.set(dependency, (incoming.get(dependency) ?? 0) + 1)
  const order: string[] = []
  const remaining = new Set(names)
  while (remaining.size > 0) {
    const next = names.find((name) => remaining.has(name) && (incoming.get(name) ?? 0) === 0)
    if (next === undefined) {
      order.push(...[...remaining].sort())
      break
    }
    order.push(next)
    remaining.delete(next)
    const picked = layers.find((layer) => layer.name === next)
    for (const dependency of picked?.mayImport ?? []) {
      if (!remaining.has(dependency)) continue
      incoming.set(dependency, (incoming.get(dependency) ?? 1) - 1)
    }
  }
  return order
}

function riskFileFacts(files: readonly FileComplexity[]): RiskFileFact[] {
  return files.map((file) => ({
    path: file.path,
    layer: file.layer,
    sloc: file.sloc,
    functionCount: file.functionCount,
    cyclomaticTotal: file.cyclomatic.sum,
    cognitiveTotal: file.cognitive.sum,
    ...(file.fanIn === null ? {} : { fanIn: file.fanIn }),
    ...(file.fanOut === null ? {} : { fanOut: file.fanOut }),
    functions: file.functions.map((fn) => ({
      name: fn.name,
      line: fn.line,
      sloc: fn.sloc,
      cyclomaticComplexity: fn.cyclomaticComplexity,
      cognitiveComplexity: fn.cognitiveComplexity,
      maxNestingDepth: fn.maxNestingDepth,
      parameterCount: fn.parameterCount,
    })),
  }))
}

interface ChangeHistory {
  readonly commits: readonly RiskCommitFact[]
  readonly changeCount: ReadonlyMap<string, number>
  readonly churn: ReadonlyMap<string, number>
}

function changeHistory(history: readonly EvolutionCommit[], index: number): ChangeHistory {
  const commits: RiskCommitFact[] = []
  const changeCount = new Map<string, number>()
  const churn = new Map<string, number>()
  for (let position = Math.max(0, index - 89); position <= index; position += 1) {
    const commit = history[position]
    if (commit === undefined) continue
    const production = commit.files
      .filter((file) => file.fileClass === 'production')
      .map((file) => file.path)
    commits.push({
      sha: commit.sha,
      at:
        typeof commit.committedAt === 'string'
          ? commit.committedAt
          : new Date(commit.committedAt).toISOString(),
      files: production,
    })
    for (const file of commit.files) {
      if (file.fileClass !== 'production') continue
      changeCount.set(file.path, (changeCount.get(file.path) ?? 0) + 1)
      churn.set(file.path, (churn.get(file.path) ?? 0) + (file.added ?? 0) + (file.removed ?? 0))
    }
  }
  return { commits, changeCount, churn }
}

function semanticMappingOf(input: {
  readonly commit: string
  readonly cutoff: string
  readonly project: string
  readonly history: readonly EvolutionCommit[]
  readonly files: readonly FileComplexity[]
  readonly graph: readonly GraphNode[]
  readonly libraryRoot: string | null
}): SemanticMappingAnalysis {
  const commits = input.history.map((commit) => ({
    sha: commit.sha,
    files: commit.files.map((file) => file.path),
  }))
  const sourceReferences = input.graph.flatMap((node) =>
    node.dependsOn.map((target) => ({
      path: node.path,
      targetPath: target,
      kind: 'import' as const,
    })),
  )
  const productionFiles = input.files.map((file) => file.path)
  const libraryQuery = {
    recordsRoot: input.libraryRoot,
    project: input.project,
    cutoff: input.cutoff,
    commits,
    productionFiles,
  }
  const evidence = semanticLibraryInput(libraryQuery)
  const tests = recordedRuleTests(
    input.libraryRoot,
    input.project,
    input.commit,
    'mappings' in evidence ? evidence.mappings : [],
  )
  return analyzeSemanticMapping({
    ...evidence,
    commits,
    sourceReferences,
    tests,
    productionFiles,
  })
}

interface SeriesEntry {
  readonly productionChanged: boolean
  readonly expiredCommit: string | null
  readonly commit: string
  readonly committedAt: string
  readonly fileCount: number
  readonly functionCount: number
  readonly sloc: number
  readonly cyclomaticSum: number
  readonly cognitiveSum: number
  readonly highComplexityCount: number
  readonly highCognitiveCount: number
  readonly hugeFunctionCount: number
  readonly maxNestingDepth: number
  readonly decouplingScore: number | null
  readonly riskActive: number | null
  readonly riskNew: number | null
}

function complexityTotals(files: readonly FileComplexity[]) {
  return {
    fileCount: files.length,
    functionCount: files.reduce((sum, file) => sum + file.functionCount, 0),
    sloc: files.reduce((sum, file) => sum + file.sloc, 0),
    cyclomaticSum: files.reduce((sum, file) => sum + file.cyclomatic.sum, 0),
    cognitiveSum: files.reduce((sum, file) => sum + file.cognitive.sum, 0),
    highComplexityCount: files.reduce((sum, file) => sum + file.highComplexityFunctionCount, 0),
    highCognitiveCount: files.reduce((sum, file) => sum + file.highCognitiveFunctionCount, 0),
    hugeFunctionCount: files.reduce((sum, file) => sum + file.hugeFunctionCount, 0),
    maxNestingDepth: files.reduce((max, file) => Math.max(max, file.maxNestingDepth), 0),
  }
}

type MeasuredRisks = ArchitectureRiskDetection & {
  readonly semanticScope: ReturnType<typeof riskEvidence>['semanticScope']
}

const RISK_INPUTS = 'typescript-guards-and-declared-relationships-v2'

function commitSeriesEntry(input: {
  readonly info: CommitInfo
  readonly facts: P1CommitFacts
  readonly layerOrder: readonly string[]
  readonly layerMap: Readonly<Record<string, string>>
  readonly windowCommits: readonly EvolutionCommit[]
  readonly windowIndex: number
  readonly previousDecoupling: StructuralDecouplingResult | undefined
  readonly previousRisk: ArchitectureRiskDetection | undefined
  readonly evidence: ReturnType<typeof riskEvidence>
}): {
  readonly entry: SeriesEntry
  readonly decoupling: StructuralDecouplingResult
  readonly risks: MeasuredRisks
} {
  const files = input.facts.files ?? []
  const historyForRisk = changeHistory(input.windowCommits, input.windowIndex)
  const graphNodes = (input.facts.graph ?? []).map((node) => ({ ...node }))
  const decoupling = structuralDecoupling({
    nodes: graphNodes,
    layerOrder: input.layerOrder,
    complete: input.facts.graph !== null,
    ...(input.previousDecoupling === undefined ? {} : { previous: input.previousDecoupling }),
  })
  const fileFacts = riskFileFacts(files).map((fact) => ({
    ...fact,
    changeCount: historyForRisk.changeCount.get(fact.path) ?? 0,
    churn: historyForRisk.churn.get(fact.path) ?? 0,
  }))
  const { semanticScope, ...riskInputs } = input.evidence
  const risks = detectArchitectureRisks({
    ...riskInputs,
    observedAt: input.info.committedAt,
    commit: input.info.sha,
    files: fileFacts,
    graph: { nodes: graphNodes, complete: input.facts.graph !== null },
    history: { commits: historyForRisk.commits },
    layers: Object.fromEntries(graphNodes.map((node) => [node.path, node.layer])),
    ...(input.previousRisk === undefined
      ? {}
      : {
          previousFindings: [
            ...input.previousRisk.findings,
            ...input.previousRisk.resolved,
            ...input.previousRisk.unobserved,
          ],
        }),
  })
  const active = risks.findings.length
  return {
    entry: {
      commit: input.info.sha,
      committedAt: input.info.committedAt,
      productionChanged:
        input.windowCommits[input.windowIndex]?.files.some(
          (file) => file.fileClass === 'production',
        ) ?? false,
      expiredCommit: input.windowCommits[input.windowIndex - 90]?.sha ?? null,
      ...complexityTotals(files),
      decouplingScore: decoupling.score,
      riskActive: risks.status === 'insufficient-samples' && active === 0 ? null : active,
      riskNew: risks.findings.filter((finding) => finding.status === 'new').length,
    },
    decoupling,
    risks: { ...risks, semanticScope },
  }
}

function riskSummaryOf(risks: MeasuredRisks) {
  const count = (kind: string) =>
    risks.assessments.find((item) => item.kind === kind)?.active ?? null
  return {
    evidenceVersion: RISK_INPUTS,
    semanticScope: risks.semanticScope
      ? {
          ...risks.semanticScope,
          componentThreshold: risks.thresholds.responsibilitySpreadComponents,
          duplicateMatches: count('duplicated-business-rule'),
          spreadMatches: count('cross-component-responsibility-spread'),
        }
      : null,
    status: risks.status,
    summary: risks.summary,
    kinds: countBy(risks.findings, (finding) => finding.kind),
    statuses: countBy(risks.findings, (finding) => finding.status),
    assessments: risks.assessments.map((item) => ({
      kind: item.kind,
      evaluated: item.evaluated,
      active: item.active,
      reason: item.reason,
    })),
  }
}

function buildSeries(input: {
  readonly project: string
  readonly libraryRoot: string | null
  readonly root: string
  readonly history: readonly CommitInfo[]
  readonly windowStart: number
  readonly cutoffIndex: number
  readonly ref: string
  readonly windowCommits: readonly EvolutionCommit[]
  readonly layerOrder: readonly string[]
  readonly layerMap: Readonly<Record<string, string>>
  readonly cache: P1FactCache
  readonly log: (line: string) => void
}): {
  readonly series: readonly SeriesEntry[]
  readonly riskHistory: ReadonlyMap<string, MeasuredRisks>
  readonly semantics: ReadonlyMap<string, SemanticMappingAnalysis>
  readonly refDecoupling: StructuralDecouplingResult | null
  readonly riskSummary: Record<string, unknown>
  readonly refRisks: ArchitectureRiskDetection | undefined
} {
  const series: SeriesEntry[] = []
  const riskHistory = new Map<string, MeasuredRisks>()
  const semantics = new Map<string, SemanticMappingAnalysis>()
  let previous: P1CommitFacts | undefined
  let previousDecoupling: StructuralDecouplingResult | undefined
  let previousRisk: ArchitectureRiskDetection | undefined
  let riskSummary: Record<string, unknown> = {}
  let refDecoupling: StructuralDecouplingResult | null = null
  const contextStart = input.windowStart > 0 ? input.windowStart - 1 : input.windowStart
  for (let index = contextStart; index <= input.cutoffIndex; index += 1) {
    const info = input.history[index]
    if (info === undefined) continue
    const facts = factsFor(input.root, info, input.cache, input.log)
    const analysis = semanticMappingOf({
      commit: info.sha,
      project: input.project,
      libraryRoot: input.libraryRoot,
      cutoff: info.committedAt,
      history: input.windowCommits.slice(0, index + 1),
      graph: facts.graph ?? [],
      files: facts.files ?? [],
    })
    semantics.set(info.sha, analysis)
    const point = commitSeriesEntry({
      evidence: riskEvidence(facts, previous, analysis.mappings),
      info,
      facts,
      layerOrder: input.layerOrder,
      layerMap: input.layerMap,
      windowCommits: input.windowCommits,
      windowIndex: index,
      previousDecoupling,
      previousRisk,
    })
    previous = facts
    previousDecoupling = point.decoupling
    previousRisk = point.risks
    if (index < input.windowStart) continue
    riskHistory.set(info.sha, point.risks)
    series.push(point.entry)
    if (info.sha === input.ref) {
      refDecoupling = point.decoupling
      riskSummary = riskSummaryOf(point.risks)
    }
  }
  return { series, riskHistory, semantics, refDecoupling, riskSummary, refRisks: previousRisk }
}

function baselineIndexOf(
  history: readonly CommitInfo[],
  cutoffIndex: number,
  cutoffTime: number,
  spec: EvolutionWindow,
): number | null {
  if (spec.kind === 'commits') {
    const index = cutoffIndex - spec.count
    return index >= 0 ? index : null
  }
  if (spec.kind === 'days') {
    const threshold = cutoffTime - spec.days * DAY_MS
    for (let index = 0; index <= cutoffIndex; index += 1) {
      const commit = history[index]
      if (commit !== undefined && commit.time >= threshold && commit.time <= cutoffTime)
        return index > 0 ? index - 1 : null
    }
    return null
  }
  const fromIndex = history.findIndex((commit) => commit.sha === spec.from)
  return fromIndex > 0 ? fromIndex - 1 : null
}

function snapshotFacts(input: {
  readonly root: string
  readonly history: readonly CommitInfo[]
  readonly cutoffIndex: number
  readonly cutoffTime: number
  readonly windowSpecs: readonly EvolutionWindow[]
  readonly cache: P1FactCache
  readonly log: (line: string) => void
}): {
  readonly indices: ReadonlySet<number>
  readonly complexitySnapshots: readonly EvolutionComplexitySnapshot[]
  readonly graphSnapshots: readonly EvolutionGraphSnapshot[]
} {
  const indices = new Set<number>([input.cutoffIndex])
  for (const spec of input.windowSpecs) {
    const index = baselineIndexOf(input.history, input.cutoffIndex, input.cutoffTime, spec)
    if (index !== null && index >= 0) indices.add(index)
  }
  const complexitySnapshots: EvolutionComplexitySnapshot[] = []
  const graphSnapshots: EvolutionGraphSnapshot[] = []
  for (const index of [...indices].sort((left, right) => left - right)) {
    const info = input.history[index]
    if (info === undefined) continue
    const facts = factsFor(input.root, info, input.cache, input.log)
    if (facts.files !== null)
      complexitySnapshots.push({
        commit: info.sha,
        files: facts.files.map((file) => ({
          path: file.path,
          lines: file.totalLines,
          complexity: file.cyclomatic.sum,
        })),
      })
    if (facts.graph !== null)
      graphSnapshots.push({ commit: info.sha, nodes: facts.graph.map((node) => ({ ...node })) })
  }
  return { indices, complexitySnapshots, graphSnapshots }
}

interface Prepared {
  readonly ref: string
  readonly limit: number
  readonly window: readonly CommitInfo[]
  readonly first: CommitInfo
  readonly last: CommitInfo
  readonly history: readonly CommitInfo[]
  readonly cutoffIndex: number
  readonly windowStart: number
  readonly windowSpecs: readonly EvolutionWindow[]
  readonly historyCommits: readonly EvolutionCommit[]
  readonly layerOrder: readonly string[]
}

export function historicalRange(root: string, base: string, target: string) {
  const history = firstParentCommits(root, target, 4000)
  const index = history.findIndex((info) => info.sha === base)
  const first = history[index + 1]
  const last = history.at(-1)
  if (index < 0 || !first || !last) return null
  const interval = history.slice(index)
  const window: EvolutionWindow = { kind: 'range', from: first.sha, to: target }
  const cache = newP1Cache()
  const snapshots = snapshotFacts({
    root,
    history: interval,
    cutoffIndex: interval.length - 1,
    cutoffTime: last.time,
    windowSpecs: [window],
    cache,
    log: () => undefined,
  })
  const commits = interval.map((info) => ({
    sha: info.sha,
    committedAt: info.committedAt,
    files: changesFor(root, info.sha, cache),
  }))
  const args = { window, commits, cutoff: target, graphSnapshots: snapshots.graphSnapshots }
  const layerMap: Record<string, string> = {}
  for (const snapshot of snapshots.graphSnapshots)
    for (const node of snapshot.nodes)
      if (node.layer !== undefined) layerMap[node.path] = node.layer
  return {
    evolution: evaluateEvolutionWindow({
      ...args,
      layerMap,
      complexitySnapshots: snapshots.complexitySnapshots,
    }),
    propagation: evaluateWeightedPropagationCost(args),
  }
}

function prepareCollection(
  root: string,
  refInput: string,
  limit: number,
  cache: P1FactCache,
): Prepared {
  const ref = git(root, ['rev-parse', refInput]).trim()
  const all = firstParentCommits(root, ref, 4000)
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 4000) throw new Error('无效历史窗口')
  limit = Math.min(all.length, limit)
  const window = all.slice(-limit)
  const first = window[0]
  const last = window.at(-1)
  if (first === undefined || last === undefined) throw new Error('empty window')
  const threshold90 = Math.min(...window.map((item) => item.time)) - 90 * DAY_MS
  let firstWithin90 = all.findIndex((commit) => commit.time >= threshold90)
  if (firstWithin90 < 0) firstWithin90 = 0
  const history = all.slice(Math.max(0, Math.min(firstWithin90, all.length - limit - 90) - 1))
  const cutoffIndex = history.length - 1
  const windowSpecs: EvolutionWindow[] = [
    ...STANDARD_EVOLUTION_WINDOWS,
    { kind: 'range', from: first.sha, to: ref },
  ]
  const historyCommits: EvolutionCommit[] = history.map((info) => ({
    sha: info.sha,
    committedAt: info.committedAt,
    files: changesFor(root, info.sha, cache),
  }))
  return {
    ref,
    limit,
    window,
    first,
    last,
    history,
    cutoffIndex,
    windowStart: Math.max(0, cutoffIndex - limit + 1),
    windowSpecs,
    historyCommits,
    layerOrder: layerOrderOf(root, cache.policyRef),
  }
}

function refComplexity(input: {
  readonly root: string
  readonly history: readonly CommitInfo[]
  readonly windowStart: number
  readonly first: CommitInfo
  readonly endFacts: P1CommitFacts
  readonly cache: P1FactCache
  readonly log: (line: string) => void
}) {
  const baselineInfo = input.history[input.windowStart - 1] ?? input.first
  const baselineFiles = factsFor(input.root, baselineInfo, input.cache, input.log).files ?? []
  return aggregateComplexity(input.endFacts.files ?? [], {
    graph: (input.endFacts.graph ?? []).map((node) => ({ ...node })),
    baseline: baselineFiles,
    addedLines: input.endFacts.addedRanges,
    topN: 20,
  })
}

interface PersistInput {
  readonly selected: ReadonlySet<string> | undefined
  readonly root: string
  readonly databasePath: string
  readonly project: string
  readonly generatedAt: string
  readonly started: number
  readonly prepared: Prepared
  readonly cache: P1FactCache
  readonly log: (line: string) => void
  readonly refFiles: readonly FileComplexity[]
  readonly snapshotIndices: ReadonlySet<number>
  readonly reports: ReturnType<typeof evaluateEvolutionWindow>[]
  readonly propagationReports: ReturnType<typeof evaluateWeightedPropagationCost>[]
  readonly series: readonly SeriesEntry[]
  readonly riskHistory: ReadonlyMap<string, MeasuredRisks>
  readonly semantics: ReadonlyMap<string, SemanticMappingAnalysis>
  readonly refAggregate: ReturnType<typeof aggregateComplexity>
  readonly refDecoupling: StructuralDecouplingResult | null
  readonly riskSummary: Record<string, unknown>
  readonly refRisks: ArchitectureRiskDetection | undefined
  readonly semantic: SemanticMappingAnalysis
  readonly layerMap: Readonly<Record<string, string>>
}

function persistCollection(input: PersistInput): void {
  const database = new DatabaseSync(input.databasePath)
  try {
    database.exec('PRAGMA busy_timeout = 5000')
    database.exec(ARCHITECTURE_P1_SCHEMA)
    const store = new ArchitectureP1Store(database)
    database.exec('BEGIN IMMEDIATE')
    writeWindowRows(store, input)
    writeRefRows(store, input)
    storeFacts(database, input.project, input.cache)
    store.recordRun({
      project: input.project,
      refCommit: input.prepared.ref,
      generatedAt: input.generatedAt,
      payload: {
        ref: input.prepared.ref,
        generatedAt: input.generatedAt,
        limit: input.prepared.limit,
        firstCommit: input.prepared.first.sha,
        lastCommit: input.prepared.last.sha,
        historyCommits: input.prepared.history.length,
        windowCommits: input.prepared.window.length,
        layerOrder: input.prepared.layerOrder,
        algorithms: {
          complexity: COMPLEXITY_ALGORITHM,
          thresholds: DEFAULT_COMPLEXITY_THRESHOLDS,
          thresholdSources: COMPLEXITY_THRESHOLD_SOURCES,
          evolution: EVOLUTION_ALGORITHM_VERSION,
          weightedPropagation: WEIGHTED_PROPAGATION_ALGORITHM_VERSION,
          risks: ARCHITECTURE_RISK_ALGORITHM,
          decoupling: STRUCTURAL_DECOUPLING_ALGORITHM,
          semanticMapping: SEMANTIC_MAPPING_ALGORITHM_VERSION,
        },
        timingsMs: { ...input.cache.timings, total: Math.round(performance.now() - input.started) },
        counts: {
          snapshotCommits: input.snapshotIndices.size,
          windowCommits: input.prepared.window.length,
          historyCommits: input.prepared.history.length,
        },
      },
    })
    if (input.cache.policyRef !== undefined) assertMainline(input.root, input.prepared.ref)
    database.exec('COMMIT')
  } finally {
    database.close()
  }
}

function writeHistoricalDetails(
  store: ArchitectureP1Store,
  input: PersistInput,
  info: CommitInfo,
  facts: P1CommitFacts,
) {
  const index = input.prepared.history.findIndex((item) => item.sha === info.sha)
  const first = input.prepared.history[Math.max(0, index - 89)] ?? info
  const history = input.prepared.historyCommits.slice(0, index + 1)
  const windowSpecs: EvolutionWindow[] = [
    ...STANDARD_EVOLUTION_WINDOWS,
    { kind: 'range', from: first.sha, to: info.sha },
  ]
  const snapshot = snapshotFacts({
    root: input.root,
    history: input.prepared.history,
    cutoffIndex: index,
    cutoffTime: info.time,
    windowSpecs,
    cache: input.cache,
    log: input.log,
  })
  const graph = facts.graph ?? []
  const layerMap = Object.fromEntries(graph.map((node) => [node.path, node.layer]))
  let hotspotRows = 0
  for (const window of windowSpecs) {
    const params = {
      commits: history,
      cutoff: info.sha,
      window,
      graphSnapshots: snapshot.graphSnapshots,
    }
    const label = evolutionWindowLabel(window)
    const report = evaluateEvolutionWindow({
      ...params,
      complexitySnapshots: snapshot.complexitySnapshots,
      layerMap,
    })
    hotspotRows += report.files.length
    store.replaceEvolution(input.project, info.sha, label, report)
    store.replaceWeightedPropagation(
      input.project,
      info.sha,
      label,
      evaluateWeightedPropagationCost({ ...params, topLimit: 20 }),
    )
  }
  const semantic = input.semantics.get(info.sha)
  if (!semantic) throw new Error('历史语义快照缺失 ' + info.sha)
  store.replaceSemanticMapping(
    input.project,
    info.sha,
    SEMANTIC_MAPPING_ALGORITHM_VERSION,
    semantic,
  )
  return {
    hotspotRows,
    windowStart: first.sha,
    windowEnd: info.sha,
    layerOrder: input.prepared.layerOrder,
    complexity: aggregateComplexity(facts.files ?? [], { graph, topN: 20 }),
  }
}

function stageRiskWindow(store: ArchitectureP1Store, input: PersistInput) {
  if (input.cache.policyRef === undefined) return
  store.db.exec(
    'CREATE TABLE IF NOT EXISTS risk_refresh (project TEXT,commit_sha TEXT,head TEXT,active INTEGER,new_count INTEGER,rows INTEGER,summary TEXT,PRIMARY KEY(project,commit_sha))',
  )
  const insert = store.db.prepare('INSERT OR REPLACE INTO risk_refresh VALUES (?,?,?,?,?,?,?)')
  for (const point of input.series) {
    if (input.selected?.has(point.commit) === true) continue
    const risk = input.riskHistory.get(point.commit)
    if (!risk) throw new Error('复用提交缺少风险历史 ' + point.commit)
    store.replaceRisks(input.project, point.commit, risk)
    insert.run(
      input.project,
      point.commit,
      input.prepared.ref,
      point.riskActive,
      point.riskNew,
      risk.findings.length + risk.resolved.length + risk.unobserved.length,
      JSON.stringify(riskSummaryOf(risk)),
    )
  }
}

function writeWindowRows(store: ArchitectureP1Store, input: PersistInput): void {
  stageRiskWindow(store, input)
  const { prepared } = input
  for (const info of prepared.window) {
    if (input.selected && !input.selected.has(info.sha)) continue
    const facts = factsFor(input.root, info, input.cache, input.log)
    const point = input.series.find((entry) => entry.commit === info.sha)
    const isRef = info.sha === prepared.ref
    if (facts.files === null || facts.graph === null) throw new Error('历史快照不完整 ' + info.sha)
    const risk = input.riskHistory.get(info.sha)
    if (!risk || !point) throw new Error('历史度量不完整 ' + info.sha)
    const detail = isRef
      ? { hotspotRows: input.reports.reduce((sum, report) => sum + report.files.length, 0) }
      : writeHistoricalDetails(store, input, info, facts)
    store.replaceSnapshot({
      project: input.project,
      commit: info.sha,
      algorithmVersion: P1_ALGORITHM_VERSION,
      generatedAt: input.generatedAt,
      payload: {
        ...point,
        parent: info.parent,
        algorithmVersion: P1_ALGORITHM_VERSION,
        riskAlgorithm: {
          ...ARCHITECTURE_RISK_ALGORITHM,
          inputs: RISK_INPUTS,
        },
        riskThresholds: risk.thresholds,
        riskRows: risk.findings.length + risk.resolved.length + risk.unobserved.length,
        moduleCount: facts.graph.length,
        evaluatorDigests: facts.evaluatorDigests,
        windowStart: prepared.first.sha,
        windowEnd: prepared.ref,
        ...detail,
        riskSummary: riskSummaryOf(risk),
        ...(isRef
          ? {
              complexity: input.refAggregate,
              decoupling: input.refDecoupling,
              riskSummary: input.riskSummary,
              layerOrder: prepared.layerOrder,
            }
          : {}),
      },
    })
    store.replaceFileComplexity(input.project, info.sha, facts.files)
    store.replaceFunctionComplexity(
      input.project,
      info.sha,
      facts.files.flatMap((file) =>
        file.functions.map((value, ordinal) => ({ path: file.path, ordinal, value })),
      ),
    )
    store.replaceRisks(input.project, info.sha, risk)
  }
}

function writeRefRows(store: ArchitectureP1Store, input: PersistInput): void {
  const { prepared } = input
  for (const report of input.reports) {
    store.replaceEvolution(
      input.project,
      prepared.ref,
      evolutionWindowLabel(report.window.spec),
      report,
    )
  }
  for (const report of input.propagationReports) {
    store.replaceWeightedPropagation(
      input.project,
      prepared.ref,
      evolutionWindowLabel(report.window.spec),
      report,
    )
  }

  store.replaceSemanticMapping(
    input.project,
    prepared.ref,
    SEMANTIC_MAPPING_ALGORITHM_VERSION,
    input.semantic,
  )
}

export interface P1CollectionSummary {
  readonly snapshotReads: number
  readonly cacheHits: P1FactCache['cacheHits']
  readonly project: string
  readonly ref: string
  readonly generatedAt: string
  readonly window: {
    readonly limit: number
    readonly firstCommit: string
    readonly lastCommit: string
  }
  readonly counts: {
    readonly windowCommits: number
    readonly historyCommits: number
    readonly snapshotCommits: number
    readonly fileComplexityRows: number
    readonly functionComplexityRows: number
    readonly evolutionWindows: number
    readonly evolutionHotspotRows: number
    readonly riskFindings: number
    readonly comparisons: number
  }
  readonly algorithms: {
    readonly complexity: typeof COMPLEXITY_ALGORITHM
    readonly evolution: string
    readonly weightedPropagation: string
    readonly risks: typeof ARCHITECTURE_RISK_ALGORITHM
    readonly decoupling: typeof STRUCTURAL_DECOUPLING_ALGORITHM
    readonly semanticMapping: string
    readonly thresholds: typeof DEFAULT_COMPLEXITY_THRESHOLDS
  }
  readonly timingsMs: {
    readonly evaluator: number
    readonly complexity: number
    readonly git: number
    readonly total: number
  }
  readonly refSummary: {
    readonly complexity: Record<string, unknown>
    readonly decoupling: { readonly score: number | null; readonly penalty: number | null }
    readonly risks: Record<string, unknown>
    readonly windows: readonly {
      readonly label: string
      readonly status: string
      readonly selectedCommitCount: number
      readonly effectiveProductionCommitCount: number | null
      readonly missingReasons: readonly string[]
    }[]
    readonly weightedPropagation: Record<string, unknown>
    readonly semanticMapping: Record<string, unknown>
  }
}

function growthSummary(aggregate: ReturnType<typeof aggregateComplexity>) {
  const growth = aggregate.growth
  return growth === null
    ? null
    : {
        added: growth.added,
        removed: growth.removed,
        net: growth.net,
        growthRate: growth.growthRate,
      }
}

function propagationSummary(last: ReturnType<typeof evaluateWeightedPropagationCost> | undefined) {
  return {
    status: last?.status ?? 'missing',
    totalExposure: last?.totalExposure ?? null,
    normalizedWeightedPropagationCost: last?.normalizedWeightedPropagationCost ?? null,
    normalizedDependentExposure: last?.normalizedDependentExposure ?? null,
  }
}

function summaryOf(input: {
  readonly project: string
  readonly generatedAt: string
  readonly started: number
  readonly prepared: Prepared
  readonly cache: P1FactCache
  readonly snapshotIndices: ReadonlySet<number>
  readonly reports: ReturnType<typeof evaluateEvolutionWindow>[]
  readonly propagationReports: ReturnType<typeof evaluateWeightedPropagationCost>[]
  readonly refAggregate: ReturnType<typeof aggregateComplexity>
  readonly refDecoupling: StructuralDecouplingResult | null
  readonly riskSummary: Record<string, unknown>
  readonly refRisks: ArchitectureRiskDetection | undefined
  readonly semantic: SemanticMappingAnalysis
  readonly refFiles: readonly FileComplexity[]
}): P1CollectionSummary {
  const last = input.propagationReports.at(-1)
  return {
    snapshotReads: input.cache.facts.size,
    cacheHits: input.cache.cacheHits,
    project: input.project,
    ref: input.prepared.ref,
    generatedAt: input.generatedAt,
    window: {
      limit: input.prepared.limit,
      firstCommit: input.prepared.first.sha,
      lastCommit: input.prepared.last.sha,
    },
    counts: {
      windowCommits: input.prepared.window.length,
      historyCommits: input.prepared.history.length,
      snapshotCommits: input.snapshotIndices.size,
      fileComplexityRows: input.refFiles.length,
      functionComplexityRows: input.refFiles.reduce((sum, file) => sum + file.functions.length, 0),
      evolutionWindows: input.reports.length,
      evolutionHotspotRows: input.reports.reduce((sum, report) => sum + report.files.length, 0),
      riskFindings: input.refRisks?.findings.length ?? 0,
      comparisons: 0,
    },
    algorithms: {
      complexity: COMPLEXITY_ALGORITHM,
      evolution: EVOLUTION_ALGORITHM_VERSION,
      weightedPropagation: WEIGHTED_PROPAGATION_ALGORITHM_VERSION,
      risks: ARCHITECTURE_RISK_ALGORITHM,
      decoupling: STRUCTURAL_DECOUPLING_ALGORITHM,
      semanticMapping: SEMANTIC_MAPPING_ALGORITHM_VERSION,
      thresholds: DEFAULT_COMPLEXITY_THRESHOLDS,
    },
    timingsMs: {
      evaluator: input.cache.timings.evaluatorMs,
      complexity: input.cache.timings.complexityMs,
      git: input.cache.timings.gitMs,
      total: Math.round(performance.now() - input.started),
    },
    refSummary: {
      complexity: {
        fileCount: input.refAggregate.fileCount,
        functionCount: input.refAggregate.functionCount,
        sloc: input.refAggregate.sloc,
        cyclomatic: input.refAggregate.cyclomatic,
        cognitive: input.refAggregate.cognitive,
        highComplexity: input.refAggregate.highComplexity,
        hugeFunctions: input.refAggregate.hugeFunctions,
        concentration: input.refAggregate.concentration,
        growth: growthSummary(input.refAggregate),
      },
      decoupling: {
        score: input.refDecoupling?.score ?? null,
        penalty: input.refDecoupling?.penalty ?? null,
      },
      risks: input.riskSummary,
      windows: input.reports.map((report) => ({
        label: report.window.label,
        status: report.status,
        selectedCommitCount: report.window.selectedCommitCount,
        effectiveProductionCommitCount: report.denominators.effectiveProductionCommitCount,
        missingReasons: report.missingReasons.map((reason) => reason.code),
      })),
      weightedPropagation: propagationSummary(last),
      semanticMapping: {
        formalMappings: input.semantic.counts.confirmedFormal,
        candidateMappings: input.semantic.counts.candidates,
        counts: input.semantic.counts,
      },
    },
  }
}

function assertMainline(root: string, ref: string): void {
  if (git(root, ['rev-parse', '--verify', 'refs/heads/main']).trim() !== ref)
    throw new Error('refs/heads/main 与目标提交不一致')
}

function mainlineSelection(input: P1CollectionInput): ReadonlySet<string> | undefined {
  if (input.mainlineOnly === undefined) return undefined
  if (input.referenceOnly === true) throw new Error('--mainline-only 不能与 --reference-only 混用')
  if (!architectureCommitSha(input.ref)) throw new Error('--mainline-only 需要 --ref 为完整 SHA')
  const selected = new Set(input.mainlineOnly)
  if (
    !selected.has(input.ref) ||
    selected.size !== input.mainlineOnly.length ||
    !input.mainlineOnly.every(architectureCommitSha)
  ) {
    throw new Error('--mainline-only 需要含主线 tip 且不重复的完整 SHA 清单')
  }
  assertMainline(input.root, input.ref)
  return selected
}

interface P1CollectionInput {
  readonly root: string
  readonly databasePath: string
  readonly project: string
  readonly ref: string
  readonly reuseDatabase?: string | undefined
  readonly referenceOnly?: boolean
  readonly mainlineOnly?: readonly string[] | undefined
  readonly limit?: number
  readonly libraryRoot?: string | null
  readonly cache?: P1FactCache
  readonly log?: (line: string) => void
}

function prepareRun(input: P1CollectionInput, cache: P1FactCache) {
  const selected = mainlineSelection(input)
  cache.policyRef = selected ? input.ref : undefined
  const policyPath = (cache.policyRef ?? 'HEAD') + ':contracts/architecture.json'
  const policy = git(input.root, ['show', policyPath])
  const scope = analysisScope(policy, input.project, resolve(input.root))
  loadFacts(input.reuseDatabase ?? input.databasePath, input.project, scope, cache)
  cache.facts.clear()
  const prepared = prepareCollection(input.root, input.ref, input.limit ?? 90, cache)
  if (selected && prepared.window.filter((info) => selected.has(info.sha)).length !== selected.size)
    throw new Error('--mainline-only 包含本次窗口外的提交')
  return {
    selected: input.referenceOnly === true ? new Set([prepared.ref]) : selected,
    policyPath,
    policy,
    prepared,
  }
}

export function collectArchitectureP1(input: P1CollectionInput): P1CollectionSummary {
  const started = performance.now()
  const cache = input.cache ?? newP1Cache()
  const log = input.log ?? (() => undefined)
  const generatedAt = new Date().toISOString()
  const { selected, policyPath, policy, prepared } = prepareRun(input, cache)
  const snapshot = snapshotFacts({
    root: input.root,
    history: prepared.history,
    cutoffIndex: prepared.cutoffIndex,
    cutoffTime: prepared.last.time,
    windowSpecs: prepared.windowSpecs,
    cache,
    log,
  })
  const endFacts = factsFor(input.root, prepared.last, cache, log)
  if (
    endFacts.graph === null ||
    endFacts.graph.length === 0 ||
    endFacts.files === null ||
    endFacts.files.length === 0
  )
    throw new Error('目标提交的 P1 源码或依赖图不可用')
  const layerMap: Record<string, string> = {}
  for (const node of endFacts.graph) layerMap[node.path] = node.layer
  const reports = prepared.windowSpecs.map((spec) =>
    evaluateEvolutionWindow({
      commits: prepared.historyCommits,
      cutoff: prepared.ref,
      window: spec,
      complexitySnapshots: snapshot.complexitySnapshots,
      graphSnapshots: snapshot.graphSnapshots,
      layerMap,
    }),
  )
  const propagationReports = prepared.windowSpecs.map((spec) =>
    evaluateWeightedPropagationCost({
      commits: prepared.historyCommits,
      cutoff: prepared.ref,
      window: spec,
      graphSnapshots: snapshot.graphSnapshots,
      topLimit: 20,
    }),
  )
  const built = buildSeries({
    project: input.project,
    libraryRoot: input.libraryRoot ?? null,
    root: input.root,
    history: prepared.history,
    windowStart: prepared.windowStart,
    cutoffIndex: prepared.cutoffIndex,
    ref: prepared.ref,
    windowCommits: prepared.historyCommits,
    layerOrder: prepared.layerOrder,
    layerMap,
    cache,
    log,
  })
  const refAggregate = refComplexity({
    root: input.root,
    history: prepared.history,
    windowStart: prepared.windowStart,
    first: prepared.first,
    endFacts,
    cache,
    log,
  })
  const refFiles = endFacts.files
  const semantic = built.semantics.get(prepared.ref)
  if (!semantic) throw new Error('目标提交缺少语义快照')
  if (git(input.root, ['show', policyPath]) !== policy) throw new Error('采集时架构契约发生变化')
  persistCollection({
    selected,
    semantics: built.semantics,
    root: input.root,
    databasePath: input.databasePath,
    project: input.project,
    generatedAt,
    started,
    prepared,
    cache,
    log,
    refFiles,
    snapshotIndices: snapshot.indices,
    reports,
    propagationReports,
    series: built.series,
    riskHistory: built.riskHistory,
    refAggregate,
    refDecoupling: built.refDecoupling,
    riskSummary: built.riskSummary,
    refRisks: built.refRisks,
    semantic,
    layerMap,
  })
  return summaryOf({
    project: input.project,
    generatedAt,
    started,
    prepared,
    cache,
    snapshotIndices: snapshot.indices,
    reports,
    propagationReports,
    refAggregate,
    refDecoupling: built.refDecoupling,
    riskSummary: built.riskSummary,
    refRisks: built.refRisks,
    semantic,
    refFiles,
  })
}

function countBy<T>(values: readonly T[], keyOf: (value: T) => string): Record<string, number> {
  const result: Record<string, number> = {}
  for (const value of values) {
    const key = keyOf(value)
    result[key] = (result[key] ?? 0) + 1
  }
  return result
}

function flag(name: string): string {
  const index = process.argv.indexOf(name)
  const value = index < 0 ? undefined : process.argv[index + 1]
  if (value === undefined || value === '' || value.startsWith('--'))
    throw new Error('需要指定 ' + name)
  return value
}

if (
  !import.meta.filename.endsWith('architecture-compare.js') &&
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === import.meta.filename
) {
  try {
    const summary = collectArchitectureP1({
      root: process.cwd(),
      databasePath: flag('--db'),
      project: flag('--project'),
      ref: flag('--ref'),
      reuseDatabase: process.argv.includes('--reuse-db') ? flag('--reuse-db') : undefined,
      referenceOnly: process.argv.includes('--reference-only'),
      mainlineOnly: process.argv.includes('--mainline-only')
        ? flag('--mainline-only').split(',')
        : undefined,
      limit: process.argv.includes('--limit') ? Number(flag('--limit')) : 90,
      libraryRoot: process.argv.includes('--library-root')
        ? flag('--library-root')
        : join(homedir(), '.forgeloop', 'records'),
      log: (line) => process.stderr.write('[p1] ' + line + '\n'),
    })
    const out = process.argv.includes('--json-out') ? flag('--json-out') : null
    if (out !== null) writeFileSync(out, JSON.stringify(summary, null, 2) + '\n')
    console.log(JSON.stringify(summary, null, 2))
  } catch (error) {
    console.error(error instanceof Error ? (error.stack ?? error.message) : String(error))
    process.exitCode = 2
  }
}
