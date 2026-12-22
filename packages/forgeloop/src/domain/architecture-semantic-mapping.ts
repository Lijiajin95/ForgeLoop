export const SEMANTIC_MAPPING_ALGORITHM_VERSION = 'semantic-mapping-v1'

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

export type LibraryStatus = 'confirmed' | 'draft' | 'superseded'

export type LibraryVersionRef = { readonly entryId: string; readonly version: number }
export type SymbolReference = { readonly path: string; readonly symbol: string }

export type SemanticRef =
  | { readonly kind: 'requirement'; readonly id: string }
  | { readonly kind: 'capability'; readonly id: string }
  | { readonly kind: 'rule'; readonly id: string }
  | { readonly kind: 'component'; readonly id: string }
  | { readonly kind: 'file'; readonly path: string }
  | { readonly kind: 'symbol'; readonly path: string; readonly symbol: string }

export type SemanticMappingBlock =
  | { readonly kind: 'capability'; readonly id: string; readonly goal?: string | null }
  | {
      readonly kind: 'rule'
      readonly id: string
      readonly capability?: string | null
      readonly files?: readonly string[]
      readonly symbols?: readonly SymbolReference[]
      readonly components?: readonly string[]
    }
  | {
      readonly kind: 'component'
      readonly id: string
      readonly files: readonly string[]
      readonly capabilities?: readonly string[]
      readonly rules?: readonly string[]
    }
  | { readonly kind: 'mapping'; readonly from: SemanticRef; readonly to: SemanticRef }

export type ParsedSemanticBlocks = {
  readonly blocks: readonly SemanticMappingBlock[]
  readonly errors: readonly string[]
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  return text === '' ? null : text
}

function stringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null
  const values: unknown[] = value
  const items: string[] = []
  for (const item of values) {
    const text = nonEmptyString(item)
    if (text === null) return null
    items.push(text)
  }
  return items
}

function optionalStringArray(value: unknown): string[] | null {
  if (value === undefined || value === null) return []
  return stringArray(value)
}

function optionalSymbolArray(value: unknown): SymbolReference[] | null {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) return null
  const values: unknown[] = value
  const items: SymbolReference[] = []
  for (const item of values) {
    const record = asRecord(item)
    if (record === undefined) return null
    const path = nonEmptyString(record['path'])
    const symbol = nonEmptyString(record['symbol'])
    if (path === null || symbol === null) return null
    items.push({ path, symbol })
  }
  return items
}

function semanticRefOf(raw: unknown): SemanticRef | null {
  const record = asRecord(raw)
  if (record === undefined) return null
  const kind = record['kind']
  if (kind === 'requirement' || kind === 'capability' || kind === 'rule' || kind === 'component') {
    const id = nonEmptyString(record['id'])
    return id === null ? null : { kind, id }
  }
  if (kind === 'file') {
    const path = nonEmptyString(record['path'])
    return path === null ? null : { kind: 'file', path }
  }
  if (kind === 'symbol') {
    const path = nonEmptyString(record['path'])
    const symbol = nonEmptyString(record['symbol'])
    return path === null || symbol === null ? null : { kind: 'symbol', path, symbol }
  }
  return null
}

function capabilityBlockOf(record: Record<string, unknown>): SemanticMappingBlock | null {
  const id = nonEmptyString(record['id'])
  return id === null ? null : { kind: 'capability', id, goal: nonEmptyString(record['goal']) }
}

function ruleBlockOf(record: Record<string, unknown>): SemanticMappingBlock | null {
  const id = nonEmptyString(record['id'])
  const files = optionalStringArray(record['files'])
  const symbols = optionalSymbolArray(record['symbols'])
  const components = optionalStringArray(record['components'])
  if (id === null || files === null || symbols === null || components === null) return null
  return {
    kind: 'rule',
    id,
    capability: nonEmptyString(record['capability']),
    files,
    symbols,
    components,
  }
}

function componentBlockOf(record: Record<string, unknown>): SemanticMappingBlock | null {
  const id = nonEmptyString(record['id'])
  const files = stringArray(record['files'])
  const capabilities = optionalStringArray(record['capabilities'])
  const rules = optionalStringArray(record['rules'])
  if (id === null || files === null || capabilities === null || rules === null) return null
  return { kind: 'component', id, files, capabilities, rules }
}

function mappingBlockOf(record: Record<string, unknown>): SemanticMappingBlock | null {
  const from = semanticRefOf(record['from'])
  const to = semanticRefOf(record['to'])
  return from === null || to === null ? null : { kind: 'mapping', from, to }
}

function blockOf(raw: unknown): SemanticMappingBlock | null {
  const record = asRecord(raw)
  if (record === undefined) return null
  const kind = record['kind']
  if (kind === 'capability') return capabilityBlockOf(record)
  if (kind === 'rule') return ruleBlockOf(record)
  if (kind === 'component') return componentBlockOf(record)
  if (kind === 'mapping') return mappingBlockOf(record)
  return null
}

/** Parse fenced `forgeloop-semantic-mapping` blocks from a library entry body. */
export function parseSemanticMappingBlocks(body: string): ParsedSemanticBlocks {
  const blocks: SemanticMappingBlock[] = []
  const errors: string[] = []
  const pattern = /^```forgeloop-semantic-mapping[ \t]*\r?\n([\s\S]*?)^```[ \t]*\r?$/gm
  let index = 0
  for (const match of body.matchAll(pattern)) {
    index += 1
    let parsed: unknown
    try {
      parsed = JSON.parse(match[1] ?? '')
    } catch {
      errors.push(`block ${index}: invalid JSON`)
      continue
    }
    const values: unknown[] = Array.isArray(parsed) ? parsed : [parsed]
    for (const value of values) {
      const block = blockOf(value)
      if (block === null) errors.push(`block ${index}: invalid semantic mapping block`)
      else blocks.push(block)
    }
  }
  return { blocks, errors }
}

export type LibraryVersionSnapshot = {
  readonly version: number
  readonly status: LibraryStatus
  readonly body?: string
  readonly blocks?: readonly SemanticMappingBlock[]
}

export type LibraryEntrySnapshot = {
  readonly id: string
  readonly status: LibraryStatus
  readonly versions: readonly LibraryVersionSnapshot[]
}

export type ComponentDeclaration = {
  readonly id: string
  readonly files: readonly string[]
  readonly capabilities?: readonly string[]
  readonly rules?: readonly string[]
  readonly declaredIn?: LibraryVersionRef
}

export type MappingDeclaration = {
  readonly from: SemanticRef
  readonly to: SemanticRef
  readonly basis: 'confirmed-formal' | 'rule-declared'
  readonly declaredIn?: LibraryVersionRef
  readonly requirementIds?: readonly string[]
  readonly evidence?: readonly string[]
}

export type CommitEvidence = { readonly sha: string; readonly files: readonly string[] }

export type SourceReference = {
  readonly path: string
  readonly symbol?: string
  readonly targetPath: string
  readonly targetSymbol?: string
  readonly kind?: 'import' | 'call' | 'type' | 'citation' | 'export' | 'other'
}

export type TestStatus = 'passed' | 'failed' | 'skipped' | 'unknown'

export type TestCoverageTarget =
  | { readonly kind: 'rule'; readonly id: string }
  | { readonly kind: 'file'; readonly path: string }
  | { readonly kind: 'symbol'; readonly path: string; readonly symbol: string }

export type TestEvidence = {
  readonly testPath: string
  readonly status?: TestStatus
  readonly covers?: readonly TestCoverageTarget[]
}

export type TaskChangeEvidence = {
  readonly taskId: string
  readonly requirementId?: string
  readonly actualChangedFiles?: readonly string[]
  readonly expectedImpactFiles?: readonly string[]
}

export type FileRename = {
  readonly from: string
  readonly to: string
}

export type SemanticMappingInput = {
  readonly library?: readonly LibraryEntrySnapshot[]
  readonly components?: readonly ComponentDeclaration[]
  readonly mappings?: readonly MappingDeclaration[]
  readonly commits?: readonly CommitEvidence[]
  readonly sourceReferences?: readonly SourceReference[]
  readonly tests?: readonly TestEvidence[]
  readonly tasks?: readonly TaskChangeEvidence[]
  readonly productionFiles?: readonly string[]
  readonly renames?: readonly FileRename[]
  readonly requirementIds?: readonly string[]
}

export type MappingCategory =
  'confirmed-formal' | 'rule-declared' | 'git-history-candidate' | 'source-inference-candidate'

export type StaleReason = 'renamed' | 'file-missing' | 'non-production-target'

export type UnconfirmedReason =
  | 'no-declaration-version'
  | 'unknown-entry'
  | 'unknown-version'
  | 'no-confirmed-version'
  | 'draft-version'
  | 'superseded-version'
  | 'superseded-entry'

/** Traceable evidence reference: `library:entry@version`, `git-history:co-change:path@sha,...`, `source-inference:from->to#symbol:kind`, `manual:note`. */
export type MappingEvidence = string

export interface SemanticMappingRecord {
  readonly id: string
  readonly from: SemanticRef
  readonly to: SemanticRef
  readonly category: MappingCategory
  readonly requirementIds: readonly string[]
  readonly declaredIn: LibraryVersionRef | null
  readonly evidence: readonly MappingEvidence[]
}

export interface StaleMappingRecord {
  readonly id: string
  readonly from: SemanticRef
  readonly to: SemanticRef
  readonly declaredCategory: 'confirmed-formal' | 'rule-declared'
  readonly reason: StaleReason
  readonly suggestedPath: string | null
  readonly requirementIds: readonly string[]
  readonly declaredIn: LibraryVersionRef | null
  readonly evidence: readonly MappingEvidence[]
}

export interface UnconfirmedMappingRecord {
  readonly id: string
  readonly from: SemanticRef
  readonly to: SemanticRef
  readonly declaredCategory: 'confirmed-formal' | 'rule-declared'
  readonly reason: UnconfirmedReason
  readonly requirementIds: readonly string[]
  readonly declaredIn: LibraryVersionRef | null
  readonly evidence: readonly MappingEvidence[]
}

export interface TestCoverageRelation {
  readonly testPath: string
  readonly ruleId: string
  readonly via: 'direct' | 'file' | 'symbol'
  readonly status: TestStatus
}

export interface SemanticMappingSets {
  readonly confirmedFormal: readonly SemanticMappingRecord[]
  readonly ruleDeclared: readonly SemanticMappingRecord[]
  readonly gitHistoryCandidates: readonly SemanticMappingRecord[]
  readonly sourceInferenceCandidates: readonly SemanticMappingRecord[]
  readonly stale: readonly StaleMappingRecord[]
  readonly unconfirmed: readonly UnconfirmedMappingRecord[]
  readonly testCoverage: readonly TestCoverageRelation[]
}

export interface SemanticMappingCounts {
  readonly confirmedFormal: number
  readonly ruleDeclared: number
  readonly gitHistoryCandidates: number
  readonly sourceInferenceCandidates: number
  readonly stale: number
  readonly unconfirmed: number
  readonly testCoverage: number
  readonly formal: number
  readonly candidates: number
}

export interface MetricReading {
  readonly value: number | null
  readonly numerator: number | null
  readonly denominator: number | null
  readonly state: 'measured' | 'missing'
  readonly reason: string | null
}

export interface CapabilityMetric {
  readonly capabilityId: string
  readonly componentCount: number
  readonly productionFileCount: number
  readonly ruleCount: number
  readonly cohesion: number | null
}

export interface ComponentMetric {
  readonly componentId: string
  readonly capabilityCount: number
  readonly ruleCount: number
  readonly fileCount: number
}

export interface RuleMetric {
  readonly ruleId: string
  readonly locationCount: number
  readonly fileCount: number
  readonly componentCount: number
  readonly tested: boolean
}

export interface FileMetric {
  readonly path: string
  readonly ruleCount: number
}

export interface ResponsibilityMetricSummary {
  readonly componentsPerCapability: MetricReading
  readonly productionFilesPerCapability: MetricReading
  readonly capabilitiesPerComponent: MetricReading
  readonly implementationLocationsPerRule: MetricReading
  readonly rulesPerFile: MetricReading
  readonly capabilitySemanticCohesion: MetricReading
  readonly responsibilityConcentration: MetricReading
  readonly responsibilitySpread: MetricReading
  readonly unmappedProductionFileRatio: MetricReading
  readonly requirementsWithoutImplementationReferenceRatio: MetricReading
  readonly ruleTestCoverageRatio: MetricReading
}

export interface ResponsibilityMetrics {
  readonly evidenceClass: 'formal'
  readonly basis: 'formal-only'
  readonly capabilities: readonly CapabilityMetric[]
  readonly components: readonly ComponentMetric[]
  readonly rules: readonly RuleMetric[]
  readonly files: readonly FileMetric[]
  readonly summary: ResponsibilityMetricSummary
}

export interface ExploratoryMetrics {
  readonly evidenceClass: 'exploratory'
  readonly basis: 'formal-and-candidates'
  readonly candidateMappingsIncluded: number
  readonly summary: ResponsibilityMetricSummary
}

export interface RequirementResolution {
  readonly id: string
  readonly status: LibraryStatus
  readonly effectiveVersion: number | null
  readonly confirmed: boolean
  readonly implementationReferenceCount: number
  readonly hasImplementationReference: boolean
}

export type UnmappedFile = { readonly path: string; readonly coveredByCandidate: boolean }

export interface SemanticMappingGaps {
  readonly requirementsWithoutImplementationReference: readonly string[]
  readonly rulesWithoutTestCoverage: readonly string[]
  readonly rulesWithoutImplementation: readonly string[]
  readonly staleMappingIds: readonly string[]
  readonly unconfirmedMappingIds: readonly string[]
  readonly unmappedProductionFiles: readonly string[]
}

export interface TaskImpactDeviation {
  readonly taskId: string
  readonly requirementId: string | null
  readonly actualFileCount: number
  readonly expectedFileCount: number
  readonly unexpectedFileCount: number
  readonly missingExpectedFileCount: number
  readonly deviation: number | null
  readonly state: 'measured' | 'missing'
  readonly reason: string | null
}

export interface TaskImpactReport {
  readonly tasks: readonly TaskImpactDeviation[]
  readonly measuredTaskCount: number
  readonly missingTaskCount: number
  readonly meanDeviation: MetricReading
}

export interface SemanticMappingAnalysis {
  readonly algorithmVersion: string
  readonly diagnostics: readonly string[]
  readonly requirements: readonly RequirementResolution[]
  readonly productionFiles: readonly string[]
  readonly mappings: SemanticMappingSets
  readonly counts: SemanticMappingCounts
  readonly unmappedFiles: readonly UnmappedFile[]
  readonly formal: ResponsibilityMetrics
  readonly exploratory: ExploratoryMetrics
  readonly taskImpact: TaskImpactReport
  readonly gaps: SemanticMappingGaps
}

const TEST_PATH_PATTERN = /(?:^|\/)(?:tests?|__tests__|fixtures)(?:\/)|\.(?:test|spec)\.[^/]+$/i
const MIN_CO_CHANGES = 1
const MAX_CANDIDATES_PER_SOURCE = 20

function isTestPath(path: string): boolean {
  return TEST_PATH_PATTERN.test(path)
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function uniqueSorted(values: Iterable<string>): string[] {
  return [...new Set(values)].sort(compareText)
}

function semanticRefKey(ref: SemanticRef): string {
  switch (ref.kind) {
    case 'requirement':
      return 'requirement:' + ref.id
    case 'capability':
      return 'capability:' + ref.id
    case 'rule':
      return 'rule:' + ref.id
    case 'component':
      return 'component:' + ref.id
    case 'file':
      return 'file:' + ref.path
    case 'symbol':
      return 'symbol:' + ref.path + '#' + ref.symbol
  }
}

function mappingId(from: SemanticRef, to: SemanticRef): string {
  return semanticRefKey(from) + '->' + semanticRefKey(to)
}

function isEntityRef(ref: SemanticRef): boolean {
  return ref.kind !== 'file' && ref.kind !== 'symbol'
}

function isFileTarget(ref: SemanticRef): boolean {
  return ref.kind === 'file' || ref.kind === 'symbol'
}

function targetPathOf(ref: SemanticRef): string | null {
  if (ref.kind === 'file' || ref.kind === 'symbol') return ref.path
  return null
}

function measured(
  value: number,
  numerator: number | null,
  denominator: number | null,
): MetricReading {
  return { value, numerator, denominator, state: 'measured', reason: null }
}

function missing(reason: string): MetricReading {
  return { value: null, numerator: null, denominator: null, state: 'missing', reason }
}

function ratioReading(numerator: number, denominator: number): MetricReading {
  return measured(numerator / denominator, numerator, denominator)
}

function meanReading(values: readonly number[]): MetricReading {
  if (values.length === 0) return missing('no-applicable-samples')
  let sum = 0
  for (const value of values) sum += value
  return measured(sum / values.length, sum, values.length)
}

interface DeclaredMapping {
  readonly from: SemanticRef
  readonly to: SemanticRef
  readonly category: 'confirmed-formal' | 'rule-declared'
  readonly requirementIds: readonly string[]
  readonly declaredIn: LibraryVersionRef | null
  readonly evidence: readonly MappingEvidence[]
}

interface UnconfirmedDraft {
  readonly from: SemanticRef
  readonly to: SemanticRef
  readonly declaredCategory: 'confirmed-formal' | 'rule-declared'
  readonly reason: UnconfirmedReason
  readonly requirementIds: readonly string[]
  readonly declaredIn: LibraryVersionRef | null
  readonly evidence: readonly MappingEvidence[]
}

interface EntityAccumulator {
  readonly capabilities: Set<string>
  readonly rules: Set<string>
  readonly components: Map<
    string,
    { files: Set<string>; capabilities: Set<string>; rules: Set<string> }
  >
  readonly confirmed: DeclaredMapping[]
  readonly unconfirmed: UnconfirmedDraft[]
}

function emptyAccumulator(): EntityAccumulator {
  return {
    capabilities: new Set(),
    rules: new Set(),
    components: new Map(),
    confirmed: [],
    unconfirmed: [],
  }
}

function addToSetMap(map: Map<string, Set<string>>, key: string, value: string): void {
  const set = map.get(key)
  if (set !== undefined) {
    set.add(value)
    return
  }
  map.set(key, new Set([value]))
}

function unionInto(
  map: Map<string, Set<string>>,
  key: string,
  values: Iterable<string> | undefined,
): void {
  if (values === undefined) return
  for (const value of values) addToSetMap(map, key, value)
}

function recordComponent(accumulator: EntityAccumulator, declaration: ComponentDeclaration): void {
  const existing = accumulator.components.get(declaration.id)
  if (existing === undefined) {
    accumulator.components.set(declaration.id, {
      files: new Set(declaration.files),
      capabilities: new Set(declaration.capabilities ?? []),
      rules: new Set(declaration.rules ?? []),
    })
    return
  }
  for (const file of declaration.files) existing.files.add(file)
  for (const capability of declaration.capabilities ?? []) existing.capabilities.add(capability)
  for (const rule of declaration.rules ?? []) existing.rules.add(rule)
}

function libraryEvidence(ref: LibraryVersionRef | null): MappingEvidence[] {
  return ref === null ? [] : ['library:' + ref.entryId + '@' + ref.version]
}

interface MappingSeed {
  readonly from: SemanticRef
  readonly to: SemanticRef
  readonly category: 'confirmed-formal' | 'rule-declared'
}

function ruleSeeds(block: SemanticMappingBlock & { readonly kind: 'rule' }): MappingSeed[] {
  const from: SemanticRef = { kind: 'rule', id: block.id }
  const seeds: MappingSeed[] = []
  if (block.capability !== undefined && block.capability !== null) {
    seeds.push({
      from,
      to: { kind: 'capability', id: block.capability },
      category: 'rule-declared',
    })
  }
  for (const file of block.files ?? []) {
    seeds.push({ from, to: { kind: 'file', path: file }, category: 'rule-declared' })
  }
  for (const symbol of block.symbols ?? []) {
    seeds.push({
      from,
      to: { kind: 'symbol', path: symbol.path, symbol: symbol.symbol },
      category: 'rule-declared',
    })
  }
  for (const component of block.components ?? []) {
    seeds.push({ from, to: { kind: 'component', id: component }, category: 'rule-declared' })
  }
  return seeds
}

function componentSeeds(id: string, declaration: ComponentDeclaration): MappingSeed[] {
  const from: SemanticRef = { kind: 'component', id }
  return [
    ...declaration.files.map((file): MappingSeed => ({
      from,
      to: { kind: 'file', path: file },
      category: 'confirmed-formal',
    })),
    ...(declaration.capabilities ?? []).map((capability): MappingSeed => ({
      from,
      to: { kind: 'capability', id: capability },
      category: 'confirmed-formal',
    })),
    ...(declaration.rules ?? []).map((rule): MappingSeed => ({
      from,
      to: { kind: 'rule', id: rule },
      category: 'confirmed-formal',
    })),
  ]
}

function blockSeeds(block: SemanticMappingBlock): MappingSeed[] {
  if (block.kind === 'capability') return []
  if (block.kind === 'rule') return ruleSeeds(block)
  if (block.kind === 'component') return componentSeeds(block.id, block)
  return [
    {
      from: block.from,
      to: block.to,
      category: block.from.kind === 'rule' ? 'rule-declared' : 'confirmed-formal',
    },
  ]
}

function recordBlockEntities(accumulator: EntityAccumulator, block: SemanticMappingBlock): void {
  if (block.kind === 'capability') accumulator.capabilities.add(block.id)
  else if (block.kind === 'rule') accumulator.rules.add(block.id)
  else if (block.kind === 'component') recordComponent(accumulator, block)
}

interface BlockContext {
  readonly accumulator: EntityAccumulator
  readonly ref: LibraryVersionRef
  readonly entryId: string
}

function applyBlock(context: BlockContext, block: SemanticMappingBlock, confirmed: boolean): void {
  const { accumulator, ref, entryId } = context
  if (confirmed) recordBlockEntities(accumulator, block)
  const requirementIds = [entryId]
  const evidence = libraryEvidence(ref)
  for (const seed of blockSeeds(block)) {
    if (confirmed) {
      accumulator.confirmed.push({ ...seed, requirementIds, declaredIn: ref, evidence })
      continue
    }
    accumulator.unconfirmed.push({
      ...seed,
      declaredCategory: seed.category,
      reason: 'draft-version',
      requirementIds,
      declaredIn: ref,
      evidence,
    })
  }
}

interface ResolvedEntry {
  readonly id: string
  readonly status: LibraryStatus
  readonly versions: readonly LibraryVersionSnapshot[]
  readonly effectiveVersion: LibraryVersionSnapshot | null
  readonly latestVersion: number | null
  readonly pendingDraftVersion: number | null
  readonly confirmedBlocks: readonly SemanticMappingBlock[]
  readonly draftBlocks: readonly SemanticMappingBlock[]
  readonly blockErrors: readonly string[]
}

function blocksOfVersion(version: LibraryVersionSnapshot): ParsedSemanticBlocks {
  if (version.blocks !== undefined) return { blocks: version.blocks, errors: [] }
  if (version.body !== undefined) return parseSemanticMappingBlocks(version.body)
  return { blocks: [], errors: [] }
}

function effectiveVersionOf(
  entry: LibraryEntrySnapshot,
  versions: readonly LibraryVersionSnapshot[],
  latest: LibraryVersionSnapshot | null,
): LibraryVersionSnapshot | null {
  if (entry.status === 'superseded' || (latest !== null && latest.status === 'superseded')) {
    return null
  }
  for (let index = versions.length - 1; index >= 0; index -= 1) {
    const candidate = versions[index]
    if (candidate !== undefined && candidate.status === 'confirmed') return candidate
  }
  return null
}

function resolveEntry(entry: LibraryEntrySnapshot): ResolvedEntry {
  const versions = [...entry.versions].sort((left, right) => left.version - right.version)
  const latest = versions.length > 0 ? (versions[versions.length - 1] ?? null) : null
  const effective = effectiveVersionOf(entry, versions, latest)
  const draft = latest !== null && latest !== effective && latest.status === 'draft' ? latest : null
  const confirmed = effective === null ? { blocks: [], errors: [] } : blocksOfVersion(effective)
  const pending = draft === null ? { blocks: [], errors: [] } : blocksOfVersion(draft)
  return {
    id: entry.id,
    status: entry.status,
    versions,
    effectiveVersion: effective,
    latestVersion: latest === null ? null : latest.version,
    pendingDraftVersion: draft === null ? null : draft.version,
    confirmedBlocks: confirmed.blocks,
    draftBlocks: pending.blocks,
    blockErrors: [...confirmed.errors, ...pending.errors],
  }
}

interface ConfirmationLookup {
  readonly entryIds: ReadonlySet<string>
  readonly states: ReadonlyMap<string, UnconfirmedReason | null>
}

function versionState(
  entry: ResolvedEntry,
  version: LibraryVersionSnapshot,
): UnconfirmedReason | null {
  if (entry.status === 'superseded') return 'superseded-entry'
  if (entry.effectiveVersion !== null && entry.effectiveVersion.version === version.version) {
    return null
  }
  if (entry.pendingDraftVersion === version.version) return 'draft-version'
  if (entry.effectiveVersion === null) return 'no-confirmed-version'
  return 'superseded-version'
}

function buildConfirmationLookup(entries: readonly ResolvedEntry[]): ConfirmationLookup {
  const entryIds = new Set<string>()
  const states = new Map<string, UnconfirmedReason | null>()
  for (const entry of entries) {
    entryIds.add(entry.id)
    for (const version of entry.versions) {
      states.set(entry.id + '@' + version.version, versionState(entry, version))
    }
  }
  return { entryIds, states }
}

function confirmationOf(
  lookup: ConfirmationLookup,
  ref: LibraryVersionRef | undefined,
): { confirmed: boolean; reason: UnconfirmedReason | null } {
  if (ref === undefined) return { confirmed: false, reason: 'no-declaration-version' }
  const key = ref.entryId + '@' + ref.version
  if (lookup.states.has(key)) {
    const reason = lookup.states.get(key) ?? null
    return reason === null ? { confirmed: true, reason: null } : { confirmed: false, reason }
  }
  return {
    confirmed: false,
    reason: lookup.entryIds.has(ref.entryId) ? 'unknown-version' : 'unknown-entry',
  }
}

interface SeedContext {
  readonly accumulator: EntityAccumulator
  readonly requirementIds: readonly string[]
  readonly ref: LibraryVersionRef | null
  readonly confirmed: boolean
  readonly reason: UnconfirmedReason | null
}

function pushSeeds(context: SeedContext, seeds: readonly MappingSeed[]): void {
  const evidence = libraryEvidence(context.ref)
  for (const seed of seeds) {
    if (context.confirmed) {
      context.accumulator.confirmed.push({
        ...seed,
        requirementIds: context.requirementIds,
        declaredIn: context.ref,
        evidence,
      })
      continue
    }
    context.accumulator.unconfirmed.push({
      ...seed,
      declaredCategory: seed.category,
      reason: context.reason ?? 'no-declaration-version',
      requirementIds: context.requirementIds,
      declaredIn: context.ref,
      evidence,
    })
  }
}

function addExplicitComponents(
  accumulator: EntityAccumulator,
  declarations: readonly ComponentDeclaration[],
  lookup: ConfirmationLookup,
): void {
  for (const declaration of declarations) {
    const ref = declaration.declaredIn ?? null
    const state = confirmationOf(lookup, declaration.declaredIn)
    if (state.confirmed) recordComponent(accumulator, declaration)
    pushSeeds(
      {
        accumulator,
        requirementIds: ref === null ? [] : [ref.entryId],
        ref,
        confirmed: state.confirmed,
        reason: state.reason,
      },
      componentSeeds(declaration.id, declaration),
    )
  }
}

function addExplicitMappings(
  accumulator: EntityAccumulator,
  declarations: readonly MappingDeclaration[],
  lookup: ConfirmationLookup,
): void {
  for (const declaration of declarations) {
    const ref = declaration.declaredIn ?? null
    const state = confirmationOf(lookup, declaration.declaredIn)
    const requirementIds =
      declaration.requirementIds !== undefined
        ? [...declaration.requirementIds]
        : ref === null
          ? []
          : [ref.entryId]
    const evidence: MappingEvidence[] = [
      ...libraryEvidence(ref),
      ...(declaration.evidence ?? []).map((note): MappingEvidence => 'manual:' + note),
    ]
    if (state.confirmed) {
      accumulator.confirmed.push({
        from: declaration.from,
        to: declaration.to,
        category: declaration.basis,
        requirementIds,
        declaredIn: ref,
        evidence,
      })
      continue
    }
    accumulator.unconfirmed.push({
      from: declaration.from,
      to: declaration.to,
      declaredCategory: declaration.basis,
      reason: state.reason ?? 'no-declaration-version',
      requirementIds,
      declaredIn: ref,
      evidence,
    })
  }
}

interface ProductionContext {
  readonly productionFiles: readonly string[]
  readonly productionSet: ReadonlySet<string>
  readonly renames: ReadonlyMap<string, FileRename>
}

function mappingPaths(mappings: readonly { from: SemanticRef; to: SemanticRef }[]): string[] {
  const paths: string[] = []
  for (const mapping of mappings) {
    const fromPath = targetPathOf(mapping.from)
    const toPath = targetPathOf(mapping.to)
    if (fromPath !== null) paths.push(fromPath)
    if (toPath !== null) paths.push(toPath)
  }
  return paths
}

function collectMentionedFiles(
  input: SemanticMappingInput,
  accumulator: EntityAccumulator,
): string[] {
  if (input.productionFiles !== undefined) {
    return uniqueSorted(input.productionFiles.filter((path) => !isTestPath(path)))
  }
  const paths = [
    ...(input.components ?? []).flatMap((declaration) => declaration.files),
    ...mappingPaths(input.mappings ?? []),
    ...(input.commits ?? []).flatMap((commit) => commit.files),
    ...(input.sourceReferences ?? []).flatMap((reference) => [
      reference.path,
      reference.targetPath,
    ]),
    ...(input.renames ?? []).flatMap((rename) => [rename.from, rename.to]),
    ...(input.tasks ?? []).flatMap((task) => [
      ...(task.actualChangedFiles ?? []),
      ...(task.expectedImpactFiles ?? []),
    ]),
    ...mappingPaths(accumulator.confirmed),
    ...mappingPaths(accumulator.unconfirmed),
  ]
  return uniqueSorted(paths.filter((path) => path !== '' && !isTestPath(path)))
}

function productionContextOf(
  input: SemanticMappingInput,
  accumulator: EntityAccumulator,
): ProductionContext {
  const productionFiles = collectMentionedFiles(input, accumulator)
  const renames = new Map<string, FileRename>()
  for (const rename of input.renames ?? []) {
    if (rename.from === '' || rename.to === '' || rename.from === rename.to) continue
    if (!renames.has(rename.from)) renames.set(rename.from, rename)
  }
  return { productionFiles, productionSet: new Set(productionFiles), renames }
}

function dedupeConfirmed(mappings: readonly DeclaredMapping[]): DeclaredMapping[] {
  const merged = new Map<string, DeclaredMapping>()
  for (const mapping of mappings) {
    const key = mappingId(mapping.from, mapping.to) + '|' + mapping.category
    const existing = merged.get(key)
    if (existing === undefined) {
      merged.set(key, {
        ...mapping,
        requirementIds: uniqueSorted(mapping.requirementIds),
        evidence: uniqueSorted(mapping.evidence),
      })
      continue
    }
    merged.set(key, {
      ...existing,
      requirementIds: uniqueSorted([...existing.requirementIds, ...mapping.requirementIds]),
      evidence: uniqueSorted([...existing.evidence, ...mapping.evidence]),
      declaredIn: existing.declaredIn ?? mapping.declaredIn,
    })
  }
  return [...merged.values()].sort(
    (left, right) =>
      compareText(left.category, right.category) ||
      compareText(mappingId(left.from, left.to), mappingId(right.from, right.to)),
  )
}

interface TargetCheck {
  readonly state: 'active' | 'stale'
  readonly reason: StaleReason | null
  readonly suggestedPath: string | null
}

function checkTarget(ref: SemanticRef, context: ProductionContext): TargetCheck {
  const path = targetPathOf(ref)
  if (path === null) return { state: 'active', reason: null, suggestedPath: null }
  if (context.productionSet.has(path)) return { state: 'active', reason: null, suggestedPath: null }
  if (isTestPath(path)) {
    return { state: 'stale', reason: 'non-production-target', suggestedPath: null }
  }
  const rename = context.renames.get(path)
  if (rename !== undefined && context.productionSet.has(rename.to)) {
    return { state: 'stale', reason: 'renamed', suggestedPath: rename.to }
  }
  return { state: 'stale', reason: 'file-missing', suggestedPath: null }
}

interface StaleClassification {
  readonly active: readonly DeclaredMapping[]
  readonly stale: readonly StaleMappingRecord[]
}

function classifyConfirmedMappings(
  mappings: readonly DeclaredMapping[],
  context: ProductionContext,
): StaleClassification {
  const active: DeclaredMapping[] = []
  const stale: StaleMappingRecord[] = []
  for (const mapping of mappings) {
    const check = checkTarget(mapping.to, context)
    if (check.state === 'active') {
      active.push(mapping)
      continue
    }
    stale.push({
      id: mappingId(mapping.from, mapping.to),
      from: mapping.from,
      to: mapping.to,
      declaredCategory: mapping.category,
      reason: check.reason ?? 'file-missing',
      suggestedPath: check.suggestedPath,
      requirementIds: mapping.requirementIds,
      declaredIn: mapping.declaredIn,
      evidence: mapping.evidence,
    })
  }
  stale.sort(
    (left, right) =>
      compareText(left.id, right.id) || compareText(left.declaredCategory, right.declaredCategory),
  )
  return { active, stale }
}

function dedupeUnconfirmed(mappings: readonly UnconfirmedDraft[]): UnconfirmedMappingRecord[] {
  const merged = new Map<string, UnconfirmedMappingRecord>()
  for (const mapping of mappings) {
    const id = mappingId(mapping.from, mapping.to)
    const key = id + '|' + mapping.declaredCategory + '|' + mapping.reason
    const existing = merged.get(key)
    if (existing === undefined) {
      merged.set(key, {
        id,
        from: mapping.from,
        to: mapping.to,
        declaredCategory: mapping.declaredCategory,
        reason: mapping.reason,
        requirementIds: uniqueSorted(mapping.requirementIds),
        declaredIn: mapping.declaredIn,
        evidence: uniqueSorted(mapping.evidence),
      })
      continue
    }
    merged.set(key, {
      ...existing,
      requirementIds: uniqueSorted([...existing.requirementIds, ...mapping.requirementIds]),
      evidence: uniqueSorted([...existing.evidence, ...mapping.evidence]),
    })
  }
  return [...merged.values()].sort(
    (left, right) =>
      compareText(left.id, right.id) ||
      compareText(left.declaredCategory, right.declaredCategory) ||
      compareText(left.reason, right.reason),
  )
}

function activeRecords(mappings: readonly DeclaredMapping[]): SemanticMappingRecord[] {
  return mappings
    .map((mapping) => ({
      id: mappingId(mapping.from, mapping.to),
      from: mapping.from,
      to: mapping.to,
      category: mapping.category,
      requirementIds: mapping.requirementIds,
      declaredIn: mapping.declaredIn,
      evidence: mapping.evidence,
    }))
    .sort(
      (left, right) => compareText(left.category, right.category) || compareText(left.id, right.id),
    )
}

interface MappingGraph {
  readonly ruleLocations: ReadonlyMap<string, ReadonlySet<string>>
  readonly ruleFiles: ReadonlyMap<string, ReadonlySet<string>>
  readonly ruleComponents: ReadonlyMap<string, ReadonlySet<string>>
  readonly ruleCapabilities: ReadonlyMap<string, ReadonlySet<string>>
  readonly capabilityRules: ReadonlyMap<string, ReadonlySet<string>>
  readonly capabilityComponents: ReadonlyMap<string, ReadonlySet<string>>
  readonly capabilityFiles: ReadonlyMap<string, ReadonlySet<string>>
  readonly componentFiles: ReadonlyMap<string, ReadonlySet<string>>
  readonly componentCapabilities: ReadonlyMap<string, ReadonlySet<string>>
  readonly componentRules: ReadonlyMap<string, ReadonlySet<string>>
}

type MutableGraph = { [K in keyof MappingGraph]: Map<string, Set<string>> }

function emptyGraph(): MutableGraph {
  return {
    ruleLocations: new Map(),
    ruleFiles: new Map(),
    ruleComponents: new Map(),
    ruleCapabilities: new Map(),
    capabilityRules: new Map(),
    capabilityComponents: new Map(),
    capabilityFiles: new Map(),
    componentFiles: new Map(),
    componentCapabilities: new Map(),
    componentRules: new Map(),
  }
}

function applyMappingToGraph(graph: MutableGraph, mapping: SemanticMappingRecord): void {
  const { from, to } = mapping
  if (from.kind === 'rule') {
    if (to.kind === 'file') {
      addToSetMap(graph.ruleLocations, from.id, to.path)
      addToSetMap(graph.ruleFiles, from.id, to.path)
    } else if (to.kind === 'symbol') {
      addToSetMap(graph.ruleLocations, from.id, to.path + '#' + to.symbol)
      addToSetMap(graph.ruleFiles, from.id, to.path)
    } else if (to.kind === 'component') {
      addToSetMap(graph.ruleComponents, from.id, to.id)
    } else if (to.kind === 'capability') {
      addToSetMap(graph.ruleCapabilities, from.id, to.id)
      addToSetMap(graph.capabilityRules, to.id, from.id)
    }
    return
  }
  if (from.kind === 'component') {
    if (to.kind === 'file') addToSetMap(graph.componentFiles, from.id, to.path)
    else if (to.kind === 'capability') {
      addToSetMap(graph.componentCapabilities, from.id, to.id)
      addToSetMap(graph.capabilityComponents, to.id, from.id)
    } else if (to.kind === 'rule') {
      addToSetMap(graph.componentRules, from.id, to.id)
      addToSetMap(graph.ruleComponents, to.id, from.id)
    }
    return
  }
  if (from.kind === 'capability') {
    if (to.kind === 'file') addToSetMap(graph.capabilityFiles, from.id, to.path)
    else if (to.kind === 'component') {
      addToSetMap(graph.capabilityComponents, from.id, to.id)
      addToSetMap(graph.componentCapabilities, to.id, from.id)
    } else if (to.kind === 'rule') {
      addToSetMap(graph.capabilityRules, from.id, to.id)
      addToSetMap(graph.ruleCapabilities, to.id, from.id)
    }
  }
}

function invertSetMap(source: ReadonlyMap<string, ReadonlySet<string>>): Map<string, Set<string>> {
  const inverted = new Map<string, Set<string>>()
  for (const [key, values] of source) {
    for (const value of values) addToSetMap(inverted, value, key)
  }
  return inverted
}

function deriveRuleGraph(
  graph: MutableGraph,
  owners: ReadonlyMap<string, ReadonlySet<string>>,
): void {
  for (const [rule, components] of graph.ruleComponents) {
    for (const component of components) {
      for (const file of graph.componentFiles.get(component) ?? []) {
        addToSetMap(graph.ruleLocations, rule, file)
        addToSetMap(graph.ruleFiles, rule, file)
      }
    }
  }
  for (const [rule, files] of graph.ruleFiles) {
    for (const file of files) unionInto(graph.ruleComponents, rule, owners.get(file))
  }
  for (const [rule, components] of graph.ruleComponents) {
    for (const component of components) addToSetMap(graph.componentRules, component, rule)
  }
}

function deriveCapabilityGraph(
  graph: MutableGraph,
  owners: ReadonlyMap<string, ReadonlySet<string>>,
): void {
  for (const [capability, rules] of graph.capabilityRules) {
    for (const rule of rules) {
      unionInto(graph.capabilityComponents, capability, graph.ruleComponents.get(rule))
    }
  }
  for (const [capability, components] of graph.capabilityComponents) {
    for (const component of components) {
      unionInto(graph.capabilityFiles, capability, graph.componentFiles.get(component))
    }
  }
  for (const [capability, rules] of graph.capabilityRules) {
    for (const rule of rules)
      unionInto(graph.capabilityFiles, capability, graph.ruleFiles.get(rule))
  }
  for (const [capability, files] of graph.capabilityFiles) {
    for (const file of files) unionInto(graph.capabilityComponents, capability, owners.get(file))
  }
  for (const [capability, components] of graph.capabilityComponents) {
    for (const component of components) {
      unionInto(graph.capabilityFiles, capability, graph.componentFiles.get(component))
    }
  }
}

function deriveComponentGraph(graph: MutableGraph): void {
  for (const [capability, components] of graph.capabilityComponents) {
    for (const component of components) {
      addToSetMap(graph.componentCapabilities, component, capability)
    }
  }
  for (const [component, rules] of graph.componentRules) {
    for (const rule of rules) {
      unionInto(graph.componentCapabilities, component, graph.ruleCapabilities.get(rule))
    }
  }
}

function deriveGraph(graph: MutableGraph): void {
  const owners = invertSetMap(graph.componentFiles)
  deriveRuleGraph(graph, owners)
  deriveCapabilityGraph(graph, owners)
  deriveComponentGraph(graph)
}

interface DeclaredComponent {
  readonly id: string
  readonly files: readonly string[]
  readonly capabilities: readonly string[]
  readonly rules: readonly string[]
}

function declaredComponentsOf(accumulator: EntityAccumulator): DeclaredComponent[] {
  return [...accumulator.components.entries()]
    .sort((left, right) => compareText(left[0], right[0]))
    .map(([id, data]) => ({
      id,
      files: uniqueSorted(data.files),
      capabilities: uniqueSorted(data.capabilities),
      rules: uniqueSorted(data.rules),
    }))
}

function buildGraph(
  mappings: readonly SemanticMappingRecord[],
  components: readonly DeclaredComponent[],
): MappingGraph {
  const graph = emptyGraph()
  for (const component of components) {
    for (const file of component.files) addToSetMap(graph.componentFiles, component.id, file)
    for (const capability of component.capabilities) {
      addToSetMap(graph.componentCapabilities, component.id, capability)
      addToSetMap(graph.capabilityComponents, capability, component.id)
    }
    for (const rule of component.rules) {
      addToSetMap(graph.componentRules, component.id, rule)
      addToSetMap(graph.ruleComponents, rule, component.id)
    }
  }
  for (const mapping of mappings) applyMappingToGraph(graph, mapping)
  deriveGraph(graph)
  return graph
}

function knownSorted(
  values: ReadonlySet<string> | undefined,
  allowed: ReadonlySet<string>,
): string[] {
  if (values === undefined) return []
  return [...values].filter((value) => allowed.has(value)).sort(compareText)
}

interface MetricsParams {
  readonly graph: MappingGraph
  readonly capabilities: readonly string[]
  readonly rules: readonly string[]
  readonly components: readonly string[]
  readonly productionFiles: readonly string[]
  readonly mappings: readonly SemanticMappingRecord[]
  readonly requirementIds: readonly string[]
  readonly requirementAttributionExists: boolean
  readonly testRelations: readonly TestCoverageRelation[]
  readonly testsProvided: boolean
}

function capabilityMetricsOf(
  params: MetricsParams,
  production: ReadonlySet<string>,
  rulesAtFile: ReadonlyMap<string, ReadonlySet<string>>,
): CapabilityMetric[] {
  const ruleSet = new Set(params.rules)
  const componentSet = new Set(params.components)
  const result: CapabilityMetric[] = []
  for (const capabilityId of [...params.capabilities].sort(compareText)) {
    const components = knownSorted(
      params.graph.capabilityComponents.get(capabilityId),
      componentSet,
    )
    const files = knownSorted(params.graph.capabilityFiles.get(capabilityId), production)
    const capabilityRules = new Set(
      knownSorted(params.graph.capabilityRules.get(capabilityId), ruleSet),
    )
    let cohesion: number | null = null
    if (files.length > 0) {
      let total = 0
      for (const file of files) {
        const fileRules = rulesAtFile.get(file)
        if (fileRules === undefined || fileRules.size === 0) continue
        let shared = 0
        for (const rule of fileRules) if (capabilityRules.has(rule)) shared += 1
        total += shared / fileRules.size
      }
      cohesion = total / files.length
    }
    result.push({
      capabilityId,
      componentCount: components.length,
      productionFileCount: files.length,
      ruleCount: capabilityRules.size,
      cohesion,
    })
  }
  return result
}

function componentMetricsOf(
  params: MetricsParams,
  production: ReadonlySet<string>,
): ComponentMetric[] {
  const capabilitySet = new Set(params.capabilities)
  const ruleSet = new Set(params.rules)
  return [...params.components].sort(compareText).map((componentId) => ({
    componentId,
    capabilityCount: knownSorted(params.graph.componentCapabilities.get(componentId), capabilitySet)
      .length,
    ruleCount: knownSorted(params.graph.componentRules.get(componentId), ruleSet).length,
    fileCount: knownSorted(params.graph.componentFiles.get(componentId), production).length,
  }))
}

function ruleMetricsOf(
  params: MetricsParams,
  production: ReadonlySet<string>,
  testedRules: ReadonlySet<string>,
): RuleMetric[] {
  const componentSet = new Set(params.components)
  return [...params.rules].sort(compareText).map((ruleId) => ({
    ruleId,
    locationCount: params.graph.ruleLocations.get(ruleId)?.size ?? 0,
    fileCount: knownSorted(params.graph.ruleFiles.get(ruleId), production).length,
    componentCount: knownSorted(params.graph.ruleComponents.get(ruleId), componentSet).length,
    tested: testedRules.has(ruleId),
  }))
}

function fileMetricsOf(
  params: MetricsParams,
  rulesAtFile: ReadonlyMap<string, ReadonlySet<string>>,
): FileMetric[] {
  return [...params.productionFiles].sort(compareText).map((path) => ({
    path,
    ruleCount: rulesAtFile.get(path)?.size ?? 0,
  }))
}

function concentrationOf(params: MetricsParams): MetricReading {
  const counts = new Map<string, number>()
  let pairs = 0
  for (const ruleId of params.rules) {
    for (const component of params.graph.ruleComponents.get(ruleId) ?? []) {
      counts.set(component, (counts.get(component) ?? 0) + 1)
      pairs += 1
    }
  }
  if (pairs === 0) return missing('no-rule-component-attribution')
  let hhi = 0
  for (const count of counts.values()) {
    const share = count / pairs
    hhi += share * share
  }
  return measured(hhi, null, null)
}

function spreadOf(params: MetricsParams): MetricReading {
  let rulesWithComponents = 0
  let pairs = 0
  for (const ruleId of params.rules) {
    const count = params.graph.ruleComponents.get(ruleId)?.size ?? 0
    if (count === 0) continue
    rulesWithComponents += 1
    pairs += count
  }
  if (rulesWithComponents === 0) return missing('no-rule-component-attribution')
  return measured(pairs / rulesWithComponents, pairs, rulesWithComponents)
}

function mappedFilesOf(
  mappings: readonly SemanticMappingRecord[],
  production: ReadonlySet<string>,
): Set<string> {
  const mapped = new Set<string>()
  for (const mapping of mappings) {
    const path = targetPathOf(mapping.to)
    if (path !== null && production.has(path)) mapped.add(path)
  }
  return mapped
}

function unmappedRatioOf(params: MetricsParams, production: ReadonlySet<string>): MetricReading {
  if (params.productionFiles.length === 0) return missing('no-production-files')
  if (params.mappings.length === 0) return missing('no-mapping-evidence')
  const mapped = mappedFilesOf(params.mappings, production)
  return ratioReading(params.productionFiles.length - mapped.size, params.productionFiles.length)
}

function requirementsRatioOf(params: MetricsParams): MetricReading {
  if (params.requirementIds.length === 0) return missing('no-requirements')
  if (!params.requirementAttributionExists) return missing('no-requirement-attribution-evidence')
  const allowed = new Set(params.requirementIds)
  const referenced = new Set<string>()
  for (const mapping of params.mappings) {
    if (!isFileTarget(mapping.to)) continue
    for (const id of mapping.requirementIds) if (allowed.has(id)) referenced.add(id)
  }
  const without = params.requirementIds.filter((id) => !referenced.has(id))
  return ratioReading(without.length, params.requirementIds.length)
}

function coveredRuleSet(params: MetricsParams): Set<string> {
  const ruleSet = new Set(params.rules)
  const covered = new Set<string>()
  for (const relation of params.testRelations) {
    if (relation.status !== 'skipped' && ruleSet.has(relation.ruleId)) covered.add(relation.ruleId)
  }
  return covered
}

function buildMetrics(params: MetricsParams): ResponsibilityMetrics {
  const production = new Set(params.productionFiles)
  const rulesAtFile = invertSetMap(params.graph.ruleFiles)
  const capabilities = capabilityMetricsOf(params, production, rulesAtFile)
  const components = componentMetricsOf(params, production)
  const testedRules = coveredRuleSet(params)
  const rules = ruleMetricsOf(params, production, testedRules)
  const files = fileMetricsOf(params, rulesAtFile)
  const cohesionValues = capabilities.flatMap((item) =>
    item.cohesion === null ? [] : [item.cohesion],
  )
  const coverage = !params.testsProvided
    ? missing('no-test-evidence')
    : params.rules.length === 0
      ? missing('no-rules')
      : ratioReading(testedRules.size, params.rules.length)
  return {
    evidenceClass: 'formal',
    basis: 'formal-only',
    capabilities,
    components,
    rules,
    files,
    summary: {
      componentsPerCapability: meanReading(capabilities.map((item) => item.componentCount)),
      productionFilesPerCapability: meanReading(
        capabilities.map((item) => item.productionFileCount),
      ),
      capabilitiesPerComponent: meanReading(components.map((item) => item.capabilityCount)),
      implementationLocationsPerRule: meanReading(rules.map((item) => item.locationCount)),
      rulesPerFile: meanReading(files.map((item) => item.ruleCount)),
      capabilitySemanticCohesion: meanReading(cohesionValues),
      responsibilityConcentration: concentrationOf(params),
      responsibilitySpread: spreadOf(params),
      unmappedProductionFileRatio: unmappedRatioOf(params, production),
      requirementsWithoutImplementationReferenceRatio: requirementsRatioOf(params),
      ruleTestCoverageRatio: coverage,
    },
  }
}

interface Anchor {
  readonly path: string
  readonly symbol: string | null
}

function anchorOf(mapping: SemanticMappingRecord): Anchor | null {
  if (mapping.to.kind === 'file') return { path: mapping.to.path, symbol: null }
  if (mapping.to.kind === 'symbol') return { path: mapping.to.path, symbol: mapping.to.symbol }
  return null
}

function formalTargetIndex(mappings: readonly SemanticMappingRecord[]): Map<string, Set<string>> {
  const index = new Map<string, Set<string>>()
  for (const mapping of mappings) {
    const path = targetPathOf(mapping.to)
    if (path === null) continue
    addToSetMap(index, semanticRefKey(mapping.from), path)
  }
  return index
}

interface CandidateDraft {
  readonly from: SemanticRef
  readonly to: SemanticRef
  readonly requirementIds: Set<string>
  readonly evidence: MappingEvidence[]
}

function candidateDraft(
  drafts: Map<string, CandidateDraft>,
  from: SemanticRef,
  to: SemanticRef,
): CandidateDraft {
  const key = mappingId(from, to)
  const existing = drafts.get(key)
  if (existing !== undefined) return existing
  const created: CandidateDraft = { from, to, requirementIds: new Set(), evidence: [] }
  drafts.set(key, created)
  return created
}

function addCoChange(
  index: Map<string, Map<string, Set<string>>>,
  from: string,
  to: string,
  sha: string,
): void {
  const partners = index.get(from) ?? new Map<string, Set<string>>()
  const commits = partners.get(to) ?? new Set<string>()
  commits.add(sha)
  partners.set(to, commits)
  index.set(from, partners)
}

function coChangeIndex(
  commits: readonly CommitEvidence[],
  production: ReadonlySet<string>,
): Map<string, Map<string, Set<string>>> {
  const index = new Map<string, Map<string, Set<string>>>()
  for (const commit of commits) {
    if (commit.sha === '') continue
    const files = uniqueSorted(commit.files.filter((file) => production.has(file)))
    for (let left = 0; left < files.length; left += 1) {
      for (let right = left + 1; right < files.length; right += 1) {
        const first = files[left]
        const second = files[right]
        if (first === undefined || second === undefined) continue
        addCoChange(index, first, second, commit.sha)
        addCoChange(index, second, first, commit.sha)
      }
    }
  }
  return index
}

function addGitCandidate(
  drafts: Map<string, CandidateDraft>,
  mapping: { readonly from: SemanticRef; readonly requirementIds: readonly string[] },
  partner: string,
  evidence: MappingEvidence,
): void {
  const draft = candidateDraft(drafts, mapping.from, { kind: 'file', path: partner })
  for (const id of mapping.requirementIds) draft.requirementIds.add(id)
  draft.evidence.push(evidence)
}

function coChangeCandidates(
  drafts: Map<string, CandidateDraft>,
  active: readonly SemanticMappingRecord[],
  commits: readonly CommitEvidence[],
  production: ReadonlySet<string>,
): void {
  const coChange = coChangeIndex(commits, production)
  const formalTargets = formalTargetIndex(active)
  for (const mapping of active) {
    if (!isEntityRef(mapping.from)) continue
    const anchor = anchorOf(mapping)
    if (anchor === null) continue
    const fromKey = semanticRefKey(mapping.from)
    for (const [partner, shas] of coChange.get(anchor.path) ?? []) {
      if (shas.size < MIN_CO_CHANGES) continue
      if (formalTargets.get(fromKey)?.has(partner) === true) continue
      const commits = [...shas].sort(compareText).join(',')
      addGitCandidate(
        drafts,
        mapping,
        partner,
        'git-history:co-change:' + anchor.path + '@' + commits,
      )
    }
  }
}

interface GitCandidateInput {
  readonly active: readonly SemanticMappingRecord[]
  readonly commits: readonly CommitEvidence[]
  readonly production: ReadonlySet<string>
}

function gitCandidateDrafts(params: GitCandidateInput): Map<string, CandidateDraft> {
  const drafts = new Map<string, CandidateDraft>()
  coChangeCandidates(drafts, params.active, params.commits, params.production)
  return drafts
}

function sourceCandidateDrafts(
  active: readonly SemanticMappingRecord[],
  references: readonly SourceReference[],
  production: ReadonlySet<string>,
): Map<string, CandidateDraft> {
  const drafts = new Map<string, CandidateDraft>()
  const outgoing = new Map<string, SourceReference[]>()
  const incoming = new Map<string, SourceReference[]>()
  for (const reference of references) {
    const out = outgoing.get(reference.path) ?? []
    out.push(reference)
    outgoing.set(reference.path, out)
    const into = incoming.get(reference.targetPath) ?? []
    into.push(reference)
    incoming.set(reference.targetPath, into)
  }
  const formalTargets = formalTargetIndex(active)
  for (const mapping of active) {
    if (!isEntityRef(mapping.from)) continue
    const anchor = anchorOf(mapping)
    if (anchor === null) continue
    const fromKey = semanticRefKey(mapping.from)
    const add = (targetPath: string, reference: SourceReference) => {
      if (targetPath === '' || targetPath === anchor.path) return
      if (!production.has(targetPath)) return
      if (formalTargets.get(fromKey)?.has(targetPath) === true) return
      const draft = candidateDraft(drafts, mapping.from, { kind: 'file', path: targetPath })
      for (const id of mapping.requirementIds) draft.requirementIds.add(id)
      const symbol = reference.symbol ?? reference.targetSymbol ?? null
      const target = anchor.path + '->' + targetPath + (symbol === null ? '' : '#' + symbol)
      draft.evidence.push('source-inference:' + target + ':' + (reference.kind ?? 'other'))
    }
    for (const reference of outgoing.get(anchor.path) ?? []) {
      if (anchor.symbol === null || reference.symbol === anchor.symbol) {
        add(reference.targetPath, reference)
      }
    }
    for (const reference of incoming.get(anchor.path) ?? []) {
      if (anchor.symbol === null || reference.targetSymbol === anchor.symbol) {
        add(reference.path, reference)
      }
    }
  }
  return drafts
}

function candidateScore(draft: CandidateDraft): number {
  return draft.evidence.length
}

function finalizeCandidates(
  drafts: Map<string, CandidateDraft>,
  category: 'git-history-candidate' | 'source-inference-candidate',
): SemanticMappingRecord[] {
  const grouped = new Map<string, CandidateDraft[]>()
  for (const draft of drafts.values()) {
    const key = semanticRefKey(draft.from)
    const list = grouped.get(key) ?? []
    list.push(draft)
    grouped.set(key, list)
  }
  const kept: CandidateDraft[] = []
  for (const list of grouped.values()) {
    list.sort(
      (left, right) =>
        candidateScore(right) - candidateScore(left) ||
        compareText(semanticRefKey(left.to), semanticRefKey(right.to)),
    )
    for (const draft of list.slice(0, MAX_CANDIDATES_PER_SOURCE)) kept.push(draft)
  }
  return kept
    .sort(
      (left, right) =>
        compareText(semanticRefKey(left.from), semanticRefKey(right.from)) ||
        compareText(semanticRefKey(left.to), semanticRefKey(right.to)),
    )
    .map((draft) => ({
      id: mappingId(draft.from, draft.to),
      from: draft.from,
      to: draft.to,
      category,
      requirementIds: uniqueSorted(draft.requirementIds),
      declaredIn: null,
      evidence: uniqueSorted(draft.evidence),
    }))
}

function rulesForCover(
  cover: TestCoverageTarget,
  graph: MappingGraph,
  ruleUniverse: ReadonlySet<string>,
): string[] {
  if (cover.kind === 'rule') return ruleUniverse.has(cover.id) ? [cover.id] : []
  if (cover.kind === 'file') {
    return [...ruleUniverse].filter(
      (ruleId) => graph.ruleFiles.get(ruleId)?.has(cover.path) === true,
    )
  }
  const location = cover.path + '#' + cover.symbol
  return [...ruleUniverse].filter(
    (ruleId) => graph.ruleLocations.get(ruleId)?.has(location) === true,
  )
}

function testRelationsOf(
  tests: readonly TestEvidence[],
  graph: MappingGraph,
  ruleUniverse: ReadonlySet<string>,
): TestCoverageRelation[] {
  const relations: TestCoverageRelation[] = []
  const sortedTests = [...tests].sort((left, right) => compareText(left.testPath, right.testPath))
  for (const test of sortedTests) {
    const status = test.status ?? 'unknown'
    for (const cover of test.covers ?? []) {
      for (const ruleId of rulesForCover(cover, graph, ruleUniverse).sort(compareText)) {
        relations.push({
          testPath: test.testPath,
          ruleId,
          via: cover.kind === 'rule' ? 'direct' : cover.kind,
          status,
        })
      }
    }
  }
  const seen = new Set<string>()
  const unique: TestCoverageRelation[] = []
  for (const relation of relations) {
    const key = [relation.testPath, relation.ruleId, relation.via, relation.status].join('|')
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(relation)
  }
  return unique.sort(
    (left, right) =>
      compareText(left.testPath, right.testPath) ||
      compareText(left.ruleId, right.ruleId) ||
      compareText(left.via, right.via),
  )
}

function taskDeviation(task: TaskChangeEvidence): TaskImpactDeviation {
  const base = { taskId: task.taskId, requirementId: task.requirementId ?? null }
  const actual = task.actualChangedFiles
  const expected = task.expectedImpactFiles
  if (actual === undefined || expected === undefined) {
    return {
      ...base,
      actualFileCount: actual?.length ?? 0,
      expectedFileCount: expected?.length ?? 0,
      unexpectedFileCount: 0,
      missingExpectedFileCount: 0,
      deviation: null,
      state: 'missing',
      reason: actual === undefined ? 'actual-files-missing' : 'expected-impact-missing',
    }
  }
  const actualSet = new Set(actual)
  const expectedSet = new Set(expected)
  const union = new Set([...actualSet, ...expectedSet])
  const unexpected = [...actualSet].filter((file) => !expectedSet.has(file)).length
  const missing = [...expectedSet].filter((file) => !actualSet.has(file)).length
  if (union.size === 0) {
    return {
      ...base,
      actualFileCount: 0,
      expectedFileCount: 0,
      unexpectedFileCount: 0,
      missingExpectedFileCount: 0,
      deviation: null,
      state: 'missing',
      reason: 'empty-impact-scope',
    }
  }
  return {
    ...base,
    actualFileCount: actualSet.size,
    expectedFileCount: expectedSet.size,
    unexpectedFileCount: unexpected,
    missingExpectedFileCount: missing,
    deviation: (unexpected + missing) / union.size,
    state: 'measured',
    reason: null,
  }
}

/** Compare each task's actual changed files with its expected impact files. */
export function compareTaskImpact(tasks: readonly TaskChangeEvidence[]): TaskImpactReport {
  const deviations = [...tasks]
    .map((task) => taskDeviation(task))
    .sort((left, right) => compareText(left.taskId, right.taskId))
  const measuredTasks = deviations.filter((task) => task.state === 'measured')
  const deviationsOnly = measuredTasks.flatMap((task) =>
    task.deviation === null ? [] : [task.deviation],
  )
  return {
    tasks: deviations,
    measuredTaskCount: measuredTasks.length,
    missingTaskCount: deviations.length - measuredTasks.length,
    meanDeviation: meanReading(deviationsOnly),
  }
}

interface RequirementSelection {
  readonly ids: readonly string[]
  readonly entries: readonly ResolvedEntry[]
}

function selectRequirements(
  input: SemanticMappingInput,
  entries: readonly ResolvedEntry[],
  diagnostics: string[],
): RequirementSelection {
  const byId = new Map(entries.map((entry) => [entry.id, entry]))
  if (input.requirementIds !== undefined) {
    const ids: string[] = []
    for (const id of uniqueSorted(input.requirementIds)) {
      if (byId.has(id)) {
        ids.push(id)
        continue
      }
      diagnostics.push('unknown-requirement:' + id)
    }
    return { ids, entries: ids.flatMap((id) => byId.get(id) ?? []) }
  }
  const selected = entries.filter((entry) => entry.status !== 'superseded')
  return { ids: selected.map((entry) => entry.id), entries: selected }
}

function requirementResolutions(
  selection: RequirementSelection,
  active: readonly SemanticMappingRecord[],
): RequirementResolution[] {
  const referenceCounts = new Map<string, number>()
  for (const mapping of active) {
    if (!isFileTarget(mapping.to)) continue
    for (const id of mapping.requirementIds) {
      referenceCounts.set(id, (referenceCounts.get(id) ?? 0) + 1)
    }
  }
  return selection.entries.map((entry) => {
    const count = referenceCounts.get(entry.id) ?? 0
    return {
      id: entry.id,
      status: entry.status,
      effectiveVersion: entry.effectiveVersion === null ? null : entry.effectiveVersion.version,
      confirmed: entry.effectiveVersion !== null,
      implementationReferenceCount: count,
      hasImplementationReference: count > 0,
    }
  })
}

function unmappedFileRecords(
  productionFiles: readonly string[],
  formalMappings: readonly SemanticMappingRecord[],
  candidateMappings: readonly SemanticMappingRecord[],
): UnmappedFile[] {
  const production = new Set(productionFiles)
  const formalMapped = mappedFilesOf(formalMappings, production)
  const candidateMapped = mappedFilesOf(candidateMappings, production)
  return productionFiles
    .filter((path) => !formalMapped.has(path))
    .map((path) => ({ path, coveredByCandidate: candidateMapped.has(path) }))
}

function resolveLibrary(input: SemanticMappingInput): ResolvedEntry[] {
  return [...(input.library ?? [])]
    .map((entry) => resolveEntry(entry))
    .sort((left, right) => compareText(left.id, right.id))
}

function collectAllDeclarations(
  input: SemanticMappingInput,
  entries: readonly ResolvedEntry[],
  lookup: ConfirmationLookup,
  diagnostics: string[],
): EntityAccumulator {
  const accumulator = emptyAccumulator()
  for (const entry of entries) {
    if (entry.effectiveVersion !== null) {
      const context: BlockContext = {
        accumulator,
        ref: { entryId: entry.id, version: entry.effectiveVersion.version },
        entryId: entry.id,
      }
      for (const block of entry.confirmedBlocks) applyBlock(context, block, true)
    }
    if (entry.pendingDraftVersion !== null) {
      const context: BlockContext = {
        accumulator,
        ref: { entryId: entry.id, version: entry.pendingDraftVersion },
        entryId: entry.id,
      }
      for (const block of entry.draftBlocks) applyBlock(context, block, false)
    }
  }
  addExplicitComponents(accumulator, input.components ?? [], lookup)
  addExplicitMappings(accumulator, input.mappings ?? [], lookup)
  for (const entry of entries) {
    for (const error of entry.blockErrors) diagnostics.push(entry.id + ': ' + error)
  }
  return accumulator
}

interface MappingSets {
  readonly active: readonly SemanticMappingRecord[]
  readonly stale: readonly StaleMappingRecord[]
  readonly unconfirmed: readonly UnconfirmedMappingRecord[]
  readonly gitCandidates: readonly SemanticMappingRecord[]
  readonly sourceCandidates: readonly SemanticMappingRecord[]
  readonly candidateMappings: readonly SemanticMappingRecord[]
}

interface MappingSetsInput {
  readonly accumulator: EntityAccumulator
  readonly context: ProductionContext
  readonly input: SemanticMappingInput
}

function mappingSetsOf(params: MappingSetsInput): MappingSets {
  const confirmed = dedupeConfirmed(params.accumulator.confirmed)
  const classification = classifyConfirmedMappings(confirmed, params.context)
  const active = activeRecords(classification.active)
  const unconfirmed = dedupeUnconfirmed(params.accumulator.unconfirmed)
  const gitCandidates = finalizeCandidates(
    gitCandidateDrafts({
      active,
      commits: params.input.commits ?? [],
      production: params.context.productionSet,
    }),
    'git-history-candidate',
  )
  const sourceCandidates = finalizeCandidates(
    sourceCandidateDrafts(
      active,
      params.input.sourceReferences ?? [],
      params.context.productionSet,
    ),
    'source-inference-candidate',
  )
  const candidateMappings = [...gitCandidates, ...sourceCandidates].sort(
    (left, right) => compareText(left.category, right.category) || compareText(left.id, right.id),
  )
  return {
    active,
    stale: classification.stale,
    unconfirmed,
    gitCandidates,
    sourceCandidates,
    candidateMappings,
  }
}

interface Graphs {
  readonly formalGraph: MappingGraph
  readonly exploratoryGraph: MappingGraph
}

function graphsOf(accumulator: EntityAccumulator, sets: MappingSets): Graphs {
  const declared = declaredComponentsOf(accumulator)
  return {
    formalGraph: buildGraph(sets.active, declared),
    exploratoryGraph: buildGraph([...sets.active, ...sets.candidateMappings], declared),
  }
}

interface Universes {
  readonly rules: readonly string[]
  readonly capabilities: readonly string[]
  readonly components: readonly string[]
}

function universesOf(accumulator: EntityAccumulator, graph: MappingGraph): Universes {
  return {
    rules: uniqueSorted([
      ...accumulator.rules.keys(),
      ...graph.ruleLocations.keys(),
      ...graph.ruleComponents.keys(),
      ...graph.ruleCapabilities.keys(),
    ]),
    capabilities: uniqueSorted([
      ...accumulator.capabilities.keys(),
      ...graph.capabilityRules.keys(),
      ...graph.capabilityFiles.keys(),
      ...graph.capabilityComponents.keys(),
    ]),
    components: uniqueSorted([
      ...accumulator.components.keys(),
      ...graph.componentFiles.keys(),
      ...graph.componentCapabilities.keys(),
      ...graph.componentRules.keys(),
      ...[...graph.ruleComponents.values()].flatMap((set) => [...set]),
    ]),
  }
}

interface MetricsBundleInput {
  readonly input: SemanticMappingInput
  readonly context: ProductionContext
  readonly selection: RequirementSelection
  readonly sets: MappingSets
  readonly graphs: Graphs
  readonly accumulator: EntityAccumulator
}

interface MetricsBundle {
  readonly formal: ResponsibilityMetrics
  readonly exploratory: ExploratoryMetrics
  readonly formalTestRelations: readonly TestCoverageRelation[]
  readonly formalRules: readonly string[]
}

function metricsOf(params: MetricsBundleInput): MetricsBundle {
  const tests = params.input.tests ?? []
  const testsProvided = tests.length > 0
  const { formalGraph, exploratoryGraph } = params.graphs
  const formalUniverse = universesOf(params.accumulator, formalGraph)
  const allMappings = [...params.sets.active, ...params.sets.candidateMappings]
  const exploratoryUniverse = universesOf(params.accumulator, exploratoryGraph)
  const formalTestRelations = testRelationsOf(tests, formalGraph, new Set(formalUniverse.rules))
  const exploratoryTestRelations = testRelationsOf(
    tests,
    exploratoryGraph,
    new Set(exploratoryUniverse.rules),
  )
  const attributionExists = params.sets.active.some((mapping) => mapping.requirementIds.length > 0)
  const exploratoryAttributionExists = allMappings.some(
    (mapping) => mapping.requirementIds.length > 0,
  )
  const common = {
    productionFiles: params.context.productionFiles,
    requirementIds: params.selection.ids,
    testsProvided,
  }
  const formal = buildMetrics({
    ...common,
    graph: formalGraph,
    capabilities: formalUniverse.capabilities,
    rules: formalUniverse.rules,
    components: formalUniverse.components,
    mappings: params.sets.active,
    requirementAttributionExists: attributionExists,
    testRelations: formalTestRelations,
  })
  const exploratoryFull = buildMetrics({
    ...common,
    graph: exploratoryGraph,
    capabilities: exploratoryUniverse.capabilities,
    rules: exploratoryUniverse.rules,
    components: exploratoryUniverse.components,
    mappings: allMappings,
    requirementAttributionExists: exploratoryAttributionExists,
    testRelations: exploratoryTestRelations,
  })
  return {
    formal,
    exploratory: {
      evidenceClass: 'exploratory',
      basis: 'formal-and-candidates',
      candidateMappingsIncluded: params.sets.candidateMappings.length,
      summary: exploratoryFull.summary,
    },
    formalTestRelations,
    formalRules: formalUniverse.rules,
  }
}

function countsOf(
  sets: MappingSets,
  testRelations: readonly TestCoverageRelation[],
): SemanticMappingCounts {
  return {
    confirmedFormal: sets.active.filter((mapping) => mapping.category === 'confirmed-formal')
      .length,
    ruleDeclared: sets.active.filter((mapping) => mapping.category === 'rule-declared').length,
    gitHistoryCandidates: sets.gitCandidates.length,
    sourceInferenceCandidates: sets.sourceCandidates.length,
    stale: sets.stale.length,
    unconfirmed: sets.unconfirmed.length,
    testCoverage: testRelations.length,
    formal: sets.active.length,
    candidates: sets.candidateMappings.length,
  }
}

interface GapsInput {
  readonly requirements: readonly RequirementResolution[]
  readonly formalRules: readonly string[]
  readonly formalGraph: MappingGraph
  readonly sets: MappingSets
  readonly unmappedFiles: readonly UnmappedFile[]
  readonly testRelations: readonly TestCoverageRelation[]
}

function gapsOf(params: GapsInput): SemanticMappingGaps {
  const coveredRules = new Set(
    params.testRelations
      .filter((relation) => relation.status !== 'skipped')
      .map((relation) => relation.ruleId),
  )
  return {
    requirementsWithoutImplementationReference: params.requirements
      .filter((requirement) => !requirement.hasImplementationReference)
      .map((requirement) => requirement.id),
    rulesWithoutTestCoverage: params.formalRules.filter((ruleId) => !coveredRules.has(ruleId)),
    rulesWithoutImplementation: params.formalRules.filter(
      (ruleId) => (params.formalGraph.ruleLocations.get(ruleId)?.size ?? 0) === 0,
    ),
    staleMappingIds: params.sets.stale.map((mapping) => mapping.id),
    unconfirmedMappingIds: params.sets.unconfirmed.map((mapping) => mapping.id),
    unmappedProductionFiles: params.unmappedFiles.map((file) => file.path),
  }
}

export function analyzeSemanticMapping(input: SemanticMappingInput): SemanticMappingAnalysis {
  const diagnostics: string[] = []
  const entries = resolveLibrary(input)
  const lookup = buildConfirmationLookup(entries)
  const accumulator = collectAllDeclarations(input, entries, lookup, diagnostics)
  const context = productionContextOf(input, accumulator)
  const sets = mappingSetsOf({ accumulator, context, input })
  const graphs = graphsOf(accumulator, sets)
  const selection = selectRequirements(input, entries, diagnostics)
  const requirements = requirementResolutions(selection, sets.active)
  const bundle = metricsOf({ input, context, selection, sets, graphs, accumulator })
  const unmappedFiles = unmappedFileRecords(
    context.productionFiles,
    sets.active,
    sets.candidateMappings,
  )
  return {
    algorithmVersion: SEMANTIC_MAPPING_ALGORITHM_VERSION,
    diagnostics: diagnostics.sort(compareText),
    requirements,
    productionFiles: context.productionFiles,
    mappings: {
      confirmedFormal: sets.active.filter((mapping) => mapping.category === 'confirmed-formal'),
      ruleDeclared: sets.active.filter((mapping) => mapping.category === 'rule-declared'),
      gitHistoryCandidates: sets.gitCandidates,
      sourceInferenceCandidates: sets.sourceCandidates,
      stale: sets.stale,
      unconfirmed: sets.unconfirmed,
      testCoverage: bundle.formalTestRelations,
    },
    counts: countsOf(sets, bundle.formalTestRelations),
    unmappedFiles,
    formal: bundle.formal,
    exploratory: bundle.exploratory,
    taskImpact: compareTaskImpact(input.tasks ?? []),
    gaps: gapsOf({
      requirements,
      formalRules: bundle.formalRules,
      formalGraph: graphs.formalGraph,
      sets,
      unmappedFiles,
      testRelations: bundle.formalTestRelations,
    }),
  }
}
