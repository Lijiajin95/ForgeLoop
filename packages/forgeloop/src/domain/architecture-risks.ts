/**
 * Candidate architecture-risk detection from structured facts.
 *
 * Every finding is a `candidate-risk` (never an architecture-corruption verdict). Thresholds are
 * ForgeLoop experimental heuristics (`ARCHITECTURE_RISK_THRESHOLD_SOURCES`) configurable per call.
 * Missing or incomplete inputs make a kind `evaluated: false` with a reason; such a kind is never
 * reported as a measured zero (`summary.*` is `null` when no kind is evaluable).
 *
 * Lifecycle: pass the previous result's `findings`, `resolved` and `unobserved` back as
 * `previousFindings`; findings match by `id` (`kind::detectionObject`). `sustainedCommitCount` counts
 * consecutive observation points in the current episode (one evaluation is normally one commit).
 */
export const ARCHITECTURE_RISK_ALGORITHM = {
  id: 'forgeloop-architecture-candidate-risks',
  version: '1.0.0',
  classification: 'candidate-risk',
  thresholdStatus: 'experimental',
  confidence: 'heuristic-prior-range',
} as const

export const ARCHITECTURE_RISK_KINDS = [
  'god-module',
  'hub-like-dependency',
  'god-function',
  'shotgun-surgery',
  'divergent-change',
  'change-coupling',
  'unstable-dependency',
  'high-churn-shared-module',
  'scattered-error-handling',
  'duplicated-business-rule',
  'growing-state-machine',
  'coordinator-absorbing-responsibilities',
  'cross-component-responsibility-spread',
] as const

export type ArchitectureRiskKind = (typeof ARCHITECTURE_RISK_KINDS)[number]

export type ArchitectureRiskStatus = 'new' | 'persisting' | 'resolved' | 'reappeared'

export type RiskInputBasis =
  | 'file-facts'
  | 'function-facts'
  | 'commit-history'
  | 'dependency-graph'
  | 'layers'
  | 'error-handling-evidence'
  | 'business-rule-evidence'
  | 'state-machine-evidence'
  | 'responsibility-evidence'

export interface ArchitectureRiskThresholds {
  readonly minHistoryCommits: number
  readonly minGraphNodes: number
  readonly godModuleSloc: number
  readonly godModuleCyclomatic: number
  readonly godModuleFunctions: number
  readonly hubFanOut: number
  readonly hubFanOutShare: number
  readonly godFunctionCyclomatic: number
  readonly godFunctionCognitive: number
  readonly godFunctionSloc: number
  readonly godFunctionNesting: number
  readonly shotgunFilesPerCommit: number
  readonly shotgunLayersPerCommit: number
  readonly divergentChangeCommits: number
  readonly divergentChangePartners: number
  readonly divergentChangeMaxJaccard: number
  readonly changeCouplingCoChanges: number
  readonly changeCouplingJaccard: number
  readonly unstableDependencySourceMax: number
  readonly unstableDependencyTargetMin: number
  readonly highChurnSharedFanIn: number
  readonly highChurnSharedCommits: number
  readonly highChurnSharedLines: number
  readonly scatteredErrorHandlingFiles: number
  readonly scatteredErrorHandlingSites: number
  readonly duplicatedBusinessRuleFiles: number
  readonly duplicatedBusinessRuleSimilarity: number
  readonly stateMachineMinObservations: number
  readonly stateMachineGrowthDelta: number
  readonly stateMachineMinBranches: number
  readonly coordinatorMinObservations: number
  readonly coordinatorGrowthDelta: number
  readonly coordinatorMinResponsibilities: number
  readonly responsibilitySpreadComponents: number
}

export const DEFAULT_ARCHITECTURE_RISK_THRESHOLDS: ArchitectureRiskThresholds = {
  minHistoryCommits: 5,
  minGraphNodes: 2,
  godModuleSloc: 800,
  godModuleCyclomatic: 120,
  godModuleFunctions: 25,
  hubFanOut: 5,
  hubFanOutShare: 0.15,
  godFunctionCyclomatic: 15,
  godFunctionCognitive: 20,
  godFunctionSloc: 80,
  godFunctionNesting: 4,
  shotgunFilesPerCommit: 8,
  shotgunLayersPerCommit: 3,
  divergentChangeCommits: 6,
  divergentChangePartners: 4,
  divergentChangeMaxJaccard: 0.5,
  changeCouplingCoChanges: 4,
  changeCouplingJaccard: 0.6,
  unstableDependencySourceMax: 0.25,
  unstableDependencyTargetMin: 0.75,
  highChurnSharedFanIn: 5,
  highChurnSharedCommits: 5,
  highChurnSharedLines: 200,
  scatteredErrorHandlingFiles: 3,
  scatteredErrorHandlingSites: 4,
  duplicatedBusinessRuleFiles: 2,
  duplicatedBusinessRuleSimilarity: 0.8,
  stateMachineMinObservations: 2,
  stateMachineGrowthDelta: 2,
  stateMachineMinBranches: 6,
  coordinatorMinObservations: 2,
  coordinatorGrowthDelta: 2,
  coordinatorMinResponsibilities: 5,
  responsibilitySpreadComponents: 3,
}

export const ARCHITECTURE_RISK_THRESHOLD_SOURCES: Readonly<
  Record<keyof ArchitectureRiskThresholds, string>
> = {
  minHistoryCommits: 'ForgeLoop experimental: fewer than 5 commits is not a pattern.',
  minGraphNodes: 'ForgeLoop experimental: < 2 nodes cannot express a dependency.',
  godModuleSloc: 'ForgeLoop experimental heuristic v1: 800 SLOC (God Class size strategy).',
  godModuleCyclomatic: 'ForgeLoop experimental heuristic v1: total cyclomatic >= 120.',
  godModuleFunctions: 'ForgeLoop experimental heuristic v1: >= 25 functions in one file.',
  hubFanOut: 'Arcan hub-like concept; numeric cutoff >= 5 is ForgeLoop experimental v1.',
  hubFanOutShare: 'ForgeLoop experimental: hub reaches >= 15% of the other nodes.',
  godFunctionCyclomatic: 'McCabe 1976 recommends <= 10; experimental candidate cutoff 15.',
  godFunctionCognitive: 'SonarSource S3776 default 15; ForgeLoop cognitive v1 variant, so 20.',
  godFunctionSloc: 'ForgeLoop experimental: 80 effective lines (ESLint default 50).',
  godFunctionNesting: 'ForgeLoop experimental: nesting depth 4 combined with 80 SLOC.',
  shotgunFilesPerCommit: 'Fowler Shotgun Surgery concept; >= 8 files per commit (experimental).',
  shotgunLayersPerCommit: 'ForgeLoop experimental: a change spans >= 3 design-rule layers.',
  divergentChangeCommits: 'Fowler Divergent Change concept; >= 6 changes (experimental).',
  divergentChangePartners: 'ForgeLoop experimental: >= 4 distinct co-change partners.',
  divergentChangeMaxJaccard: 'ForgeLoop experimental: max Jaccard <= 0.5 rules out a companion.',
  changeCouplingCoChanges: "D'Ambros et al. change coupling; >= 4 co-changes (experimental).",
  changeCouplingJaccard: 'ForgeLoop experimental: Jaccard >= 0.6 without dependency path.',
  unstableDependencySourceMax:
    'Martin SDP (I = Ce/(Ca+Ce)); source <= 0.25 = stable (experimental).',
  unstableDependencyTargetMin: 'Martin SDP; target >= 0.75 = unstable (experimental).',
  highChurnSharedFanIn: 'ForgeLoop experimental: >= 5 dependents makes a module shared.',
  highChurnSharedCommits: 'ForgeLoop experimental: >= 5 changes in the window.',
  highChurnSharedLines: 'ForgeLoop experimental: >= 200 changed lines in the window.',
  scatteredErrorHandlingFiles: 'ForgeLoop experimental: same concern handled in >= 3 files.',
  scatteredErrorHandlingSites: 'ForgeLoop experimental: >= 4 handling sites for one concern.',
  duplicatedBusinessRuleFiles: 'ForgeLoop experimental: one rule implemented in >= 2 files.',
  duplicatedBusinessRuleSimilarity: 'ForgeLoop experimental: similarity < 0.8 is not duplicate.',
  stateMachineMinObservations: 'ForgeLoop experimental: >= 2 branch-count observations.',
  stateMachineGrowthDelta: 'ForgeLoop experimental: branch count grew by >= 2.',
  stateMachineMinBranches: 'ForgeLoop experimental: final branch count >= 6.',
  coordinatorMinObservations: 'ForgeLoop experimental: >= 2 responsibility observations.',
  coordinatorGrowthDelta: 'ForgeLoop experimental: coordinator gained >= 2 responsibilities.',
  coordinatorMinResponsibilities: 'ForgeLoop experimental: final responsibility count >= 5.',
  responsibilitySpreadComponents:
    'ForgeLoop experimental: one responsibility across >= 3 components.',
}

export interface RiskFunctionFact {
  readonly name: string
  readonly line?: number
  readonly sloc: number
  readonly cyclomaticComplexity: number
  readonly cognitiveComplexity?: number
  readonly maxNestingDepth?: number
  readonly parameterCount?: number
}

export interface RiskFileFact {
  readonly path: string
  readonly layer?: string | null
  readonly sloc?: number
  readonly functionCount?: number
  readonly cyclomaticTotal?: number
  readonly cognitiveTotal?: number
  readonly fanIn?: number
  readonly fanOut?: number
  readonly changeCount?: number
  readonly churn?: number
  readonly functions?: readonly RiskFunctionFact[]
}

export interface RiskGraphNode {
  readonly path: string
  readonly layer?: string | null
  readonly dependsOn: readonly string[]
}

export interface RiskGraphInput {
  readonly nodes: readonly RiskGraphNode[]
  readonly complete?: boolean
}

export interface RiskCommitFact {
  readonly sha: string
  readonly at: string
  readonly files: readonly string[]
}

export interface RiskHistoryInput {
  readonly commits: readonly RiskCommitFact[]
  readonly complete?: boolean
}

export interface RiskErrorHandlingInput {
  readonly concern: string
  readonly files: readonly string[]
  readonly sites: number
  readonly functions?: readonly {
    readonly file: string
    readonly name: string
    readonly line?: number
  }[]
  readonly commits?: readonly string[]
}

export interface RiskDuplicateRuleLocation {
  readonly file: string
  readonly function?: string
  readonly line?: number
}

export interface RiskDuplicateRuleInput {
  readonly rule: string
  readonly locations: readonly RiskDuplicateRuleLocation[]
  readonly similarity?: number
  readonly evidenceSource?: string
  readonly commits?: readonly string[]
}

export interface RiskStateMachineObservation {
  readonly at: string
  readonly branchCount: number
  readonly commit?: string
}

export interface RiskStateMachineInput {
  readonly machine: string
  readonly observations: readonly RiskStateMachineObservation[]
  readonly file?: string
  readonly function?: string
}

export interface RiskCoordinatorObservation {
  readonly at: string
  readonly responsibilities: readonly string[]
  readonly commit?: string
}

export interface RiskCoordinatorInput {
  readonly coordinator: string
  readonly observations: readonly RiskCoordinatorObservation[]
  readonly layer?: string | null
}

export interface RiskResponsibilitySpreadInput {
  readonly responsibility: string
  readonly components: readonly string[]
  readonly files?: readonly string[]
  readonly commits?: readonly string[]
}

export interface ArchitectureRiskInput {
  readonly observedAt: string
  readonly commit?: string | null
  readonly files?: readonly RiskFileFact[]
  readonly graph?: RiskGraphInput
  readonly history?: RiskHistoryInput
  readonly layers?: Readonly<Record<string, string>>
  /** Evidence arrays: `undefined` = not collected (kind not evaluated); `[]` = collected, no evidence. */
  readonly errorHandling?: readonly RiskErrorHandlingInput[]
  readonly duplicatedRules?: readonly RiskDuplicateRuleInput[]
  readonly stateMachines?: readonly RiskStateMachineInput[]
  readonly coordinators?: readonly RiskCoordinatorInput[]
  readonly responsibilitySpreads?: readonly RiskResponsibilitySpreadInput[]
  /** Previous result's `findings`, `resolved` and `unobserved` findings (any order). */
  readonly previousFindings?: readonly ArchitectureRiskFinding[]
  readonly thresholds?: Partial<ArchitectureRiskThresholds>
}

export interface RiskFunctionRef {
  readonly file: string
  readonly name: string
  readonly line: number | null
}

export interface RiskEvidenceCommit {
  readonly sha: string
  readonly at: string
  readonly fileCount: number
  readonly layerCount: number
  readonly files: readonly string[]
  readonly layers: readonly string[]
}

export interface GodModuleEvidence {
  readonly sloc: number
  readonly cyclomaticTotal: number | null
  readonly functionCount: number | null
  readonly layer: string | null
}

export interface HubLikeDependencyEvidence {
  readonly fanOut: number
  readonly nodeCount: number
  readonly fanOutShare: number
}

export interface GodFunctionEvidence {
  readonly file: string
  readonly functionName: string
  readonly line: number | null
  readonly sloc: number
  readonly cyclomaticComplexity: number
  readonly cognitiveComplexity: number | null
  readonly maxNestingDepth: number | null
}

export interface ShotgunSurgeryEvidence {
  readonly qualifyingCommits: readonly RiskEvidenceCommit[]
  readonly qualifyingCommitCount: number
}

export interface DivergentChangePartner {
  readonly path: string
  readonly coChanges: number
  readonly jaccard: number
}

export interface DivergentChangeEvidence {
  readonly changeCount: number
  readonly distinctPartners: number
  readonly maxCoChangeJaccard: number
  readonly partners: readonly DivergentChangePartner[]
}

export interface ChangeCouplingEvidence {
  readonly fileA: string
  readonly fileB: string
  readonly coChangeCount: number
  readonly jaccard: number
  readonly dependencyPath: false
}

export interface UnstableDependencyEvidence {
  readonly from: string
  readonly to: string
  readonly fromInstability: number
  readonly toInstability: number
  readonly fromFanIn: number
  readonly fromFanOut: number
  readonly toFanIn: number
  readonly toFanOut: number
}

export interface HighChurnSharedModuleEvidence {
  readonly fanIn: number
  readonly changeCount: number
  readonly churn: number
  readonly changeCountSource: 'history' | 'file-fact'
}

export interface ScatteredErrorHandlingEvidence {
  readonly concern: string
  readonly files: readonly string[]
  readonly sites: number
}

export interface DuplicatedRuleLocation {
  readonly file: string
  readonly function: string | null
  readonly line: number | null
}

export interface DuplicatedBusinessRuleEvidence {
  readonly rule: string
  readonly files: readonly string[]
  readonly locations: readonly DuplicatedRuleLocation[]
  readonly similarity: number | null
  readonly evidenceSource: string | null
}

export interface StateMachineObservation {
  readonly at: string
  readonly branchCount: number
  readonly commit: string | null
}

export interface GrowingStateMachineEvidence {
  readonly machine: string
  readonly observations: readonly StateMachineObservation[]
  readonly firstBranchCount: number
  readonly lastBranchCount: number
  readonly growth: number
}

export interface CoordinatorObservation {
  readonly at: string
  readonly responsibilities: readonly string[]
  readonly responsibilityCount: number
  readonly commit: string | null
}

export interface CoordinatorEvidence {
  readonly coordinator: string
  readonly observations: readonly CoordinatorObservation[]
  readonly firstResponsibilityCount: number
  readonly lastResponsibilityCount: number
  readonly growth: number
  readonly addedResponsibilities: readonly string[]
}

export interface ResponsibilitySpreadEvidence {
  readonly responsibility: string
  readonly components: readonly string[]
  readonly files: readonly string[]
}

export interface RiskFindingBase<K extends ArchitectureRiskKind, E> {
  readonly id: string
  readonly kind: K
  /** Machine-readable label: findings are always candidate risks, never confirmed corruption. */
  readonly classification: 'candidate-risk'
  readonly candidateRisk: true
  readonly detectionObject: string
  readonly inputBasis: readonly RiskInputBasis[]
  readonly condition: string
  readonly thresholds: Readonly<Record<string, number>>
  readonly evidence: E
  readonly confidence: { readonly min: number; readonly max: number }
  readonly falsePositiveReasons: readonly string[]
  readonly files: readonly string[]
  readonly functions: readonly RiskFunctionRef[]
  readonly commits: readonly string[]
  readonly firstSeen: string
  readonly lastSeen: string
  readonly observedAt: string
  readonly sustainedCommitCount: number
  readonly status: ArchitectureRiskStatus
}

export type ArchitectureRiskFinding =
  | RiskFindingBase<'god-module', GodModuleEvidence>
  | RiskFindingBase<'hub-like-dependency', HubLikeDependencyEvidence>
  | RiskFindingBase<'god-function', GodFunctionEvidence>
  | RiskFindingBase<'shotgun-surgery', ShotgunSurgeryEvidence>
  | RiskFindingBase<'divergent-change', DivergentChangeEvidence>
  | RiskFindingBase<'change-coupling', ChangeCouplingEvidence>
  | RiskFindingBase<'unstable-dependency', UnstableDependencyEvidence>
  | RiskFindingBase<'high-churn-shared-module', HighChurnSharedModuleEvidence>
  | RiskFindingBase<'scattered-error-handling', ScatteredErrorHandlingEvidence>
  | RiskFindingBase<'duplicated-business-rule', DuplicatedBusinessRuleEvidence>
  | RiskFindingBase<'growing-state-machine', GrowingStateMachineEvidence>
  | RiskFindingBase<'coordinator-absorbing-responsibilities', CoordinatorEvidence>
  | RiskFindingBase<'cross-component-responsibility-spread', ResponsibilitySpreadEvidence>

export interface RiskExclusion {
  readonly kind: ArchitectureRiskKind
  readonly object: string
  readonly reason: string
}

export interface ArchitectureRiskKindAssessment {
  readonly kind: ArchitectureRiskKind
  readonly evaluated: boolean
  readonly active: number | null
  readonly reason: string | null
}

export interface ArchitectureRiskSample {
  readonly files: number
  readonly functions: number
  readonly graphNodes: number | null
  readonly graphEdges: number | null
  readonly historyCommits: number | null
}

export interface ArchitectureRiskSummary {
  readonly active: number | null
  readonly new: number | null
  readonly persisting: number | null
  readonly reappeared: number | null
  readonly resolved: number | null
  readonly newlyResolved: number | null
  readonly unobserved: number
  readonly evaluatedKinds: number
  readonly notEvaluatedKinds: number
  readonly totalKinds: number
}

export interface ArchitectureRiskDetection {
  readonly algorithm: typeof ARCHITECTURE_RISK_ALGORITHM
  readonly classification: 'candidate-risk'
  readonly observedAt: string
  readonly commit: string | null
  readonly window: { readonly from: string | null; readonly to: string | null } | null
  readonly status: 'measured' | 'insufficient-samples'
  readonly thresholds: ArchitectureRiskThresholds
  readonly thresholdsExperimental: true
  readonly thresholdSources: Readonly<Record<keyof ArchitectureRiskThresholds, string>>
  readonly findings: readonly ArchitectureRiskFinding[]
  readonly resolved: readonly ArchitectureRiskFinding[]
  readonly unobserved: readonly ArchitectureRiskFinding[]
  readonly assessments: readonly ArchitectureRiskKindAssessment[]
  readonly exclusions: readonly RiskExclusion[]
  readonly sample: ArchitectureRiskSample
  readonly summary: ArchitectureRiskSummary
}

interface RiskKindMeta {
  readonly inputBasis: readonly RiskInputBasis[]
  readonly confidence: { readonly min: number; readonly max: number }
  readonly falsePositiveReasons: readonly string[]
  readonly thresholdKeys: readonly (keyof ArchitectureRiskThresholds)[]
  readonly condition: string
}

const RISK_KIND_META: Readonly<Record<ArchitectureRiskKind, RiskKindMeta>> = {
  'god-module': {
    inputBasis: ['file-facts', 'function-facts'],
    confidence: { min: 0.4, max: 0.7 },
    falsePositiveReasons: ['生成代码或数据表导致规模虚高', '稳定门面或注册表刻意大而全'],
    thresholdKeys: ['godModuleSloc', 'godModuleCyclomatic', 'godModuleFunctions'],
    condition:
      'sloc >= godModuleSloc && (cyclomaticTotal >= godModuleCyclomatic || functionCount >= godModuleFunctions)',
  },
  'hub-like-dependency': {
    inputBasis: ['dependency-graph'],
    confidence: { min: 0.35, max: 0.65 },
    falsePositiveReasons: ['组合根或路由表天然高扇出', '机械迁移或注册表造成集中'],
    thresholdKeys: ['hubFanOut', 'hubFanOutShare'],
    condition: 'fanOut >= hubFanOut && fanOut / (nodeCount - 1) >= hubFanOutShare',
  },
  'god-function': {
    inputBasis: ['file-facts', 'function-facts'],
    confidence: { min: 0.45, max: 0.75 },
    falsePositiveReasons: ['解析器或分派函数分支不可避免', '长线性校验函数高规模低分支'],
    thresholdKeys: [
      'godFunctionCyclomatic',
      'godFunctionCognitive',
      'godFunctionSloc',
      'godFunctionNesting',
    ],
    condition:
      'cyclomaticComplexity >= godFunctionCyclomatic || cognitiveComplexity >= godFunctionCognitive || (sloc >= godFunctionSloc && maxNestingDepth >= godFunctionNesting)',
  },
  'shotgun-surgery': {
    inputBasis: ['commit-history', 'layers'],
    confidence: { min: 0.3, max: 0.6 },
    falsePositiveReasons: ['重命名或升级机械触及大量文件', '跨层交付本就需要多处修改'],
    thresholdKeys: ['shotgunFilesPerCommit', 'shotgunLayersPerCommit'],
    condition:
      'per commit: files >= shotgunFilesPerCommit && distinctKnownLayers >= shotgunLayersPerCommit',
  },
  'divergent-change': {
    inputBasis: ['commit-history'],
    confidence: { min: 0.3, max: 0.6 },
    falsePositiveReasons: ['共享基础设施被多功能正常共用', '密集修复或格式化推高变更次数'],
    thresholdKeys: [
      'divergentChangeCommits',
      'divergentChangePartners',
      'divergentChangeMaxJaccard',
    ],
    condition:
      'changeCount >= divergentChangeCommits && distinctPartners >= divergentChangePartners && maxCoChangeJaccard <= divergentChangeMaxJaccard',
  },
  'change-coupling': {
    inputBasis: ['commit-history', 'dependency-graph'],
    confidence: { min: 0.35, max: 0.7 },
    falsePositiveReasons: ['共享契约或夹具同步修改合理', '迁移或批量重命名制造假共变'],
    thresholdKeys: ['changeCouplingCoChanges', 'changeCouplingJaccard'],
    condition:
      'coChangeCount >= changeCouplingCoChanges && jaccard >= changeCouplingJaccard && no directed dependency path between the files',
  },
  'unstable-dependency': {
    inputBasis: ['dependency-graph'],
    confidence: { min: 0.35, max: 0.65 },
    falsePositiveReasons: ['稳定层依赖策略接口是刻意设计', '未计运行时频率与变更频率'],
    thresholdKeys: ['unstableDependencySourceMax', 'unstableDependencyTargetMin'],
    condition:
      'instability(source) <= unstableDependencySourceMax && instability(target) >= unstableDependencyTargetMin',
  },
  'high-churn-shared-module': {
    inputBasis: ['file-facts', 'commit-history', 'dependency-graph'],
    confidence: { min: 0.4, max: 0.75 },
    falsePositiveReasons: ['公共契约或工具本就广泛依赖', '行数可能来自注释或生成代码'],
    thresholdKeys: ['highChurnSharedFanIn', 'highChurnSharedCommits', 'highChurnSharedLines'],
    condition:
      'fanIn >= highChurnSharedFanIn && changeCount >= highChurnSharedCommits && churn >= highChurnSharedLines',
  },
  'scattered-error-handling': {
    inputBasis: ['error-handling-evidence'],
    confidence: { min: 0.3, max: 0.6 },
    falsePositiveReasons: ['边界各自翻译错误是合理分层', '文本相似不代表同一错误语义'],
    thresholdKeys: ['scatteredErrorHandlingFiles', 'scatteredErrorHandlingSites'],
    condition: 'files >= scatteredErrorHandlingFiles && sites >= scatteredErrorHandlingSites',
  },
  'duplicated-business-rule': {
    inputBasis: ['business-rule-evidence'],
    confidence: { min: 0.35, max: 0.7 },
    falsePositiveReasons: ['版本迁移或兼容层刻意保留副本', '相似实现可能服务于不同约束'],
    thresholdKeys: ['duplicatedBusinessRuleFiles', 'duplicatedBusinessRuleSimilarity'],
    condition:
      'distinctFiles >= duplicatedBusinessRuleFiles && (similarity is null || similarity >= duplicatedBusinessRuleSimilarity)',
  },
  'growing-state-machine': {
    inputBasis: ['state-machine-evidence'],
    confidence: { min: 0.35, max: 0.65 },
    falsePositiveReasons: ['新增状态可能是正常能力扩展', '分支计数可能混入校验或格式化'],
    thresholdKeys: [
      'stateMachineMinObservations',
      'stateMachineGrowthDelta',
      'stateMachineMinBranches',
    ],
    condition:
      'observations >= stateMachineMinObservations && nonDecreasing && last - first >= stateMachineGrowthDelta && last >= stateMachineMinBranches',
  },
  'coordinator-absorbing-responsibilities': {
    inputBasis: ['responsibility-evidence'],
    confidence: { min: 0.3, max: 0.65 },
    falsePositiveReasons: ['编排器按设计本就需要了解多能力', '职责清单口径变化造成数量增长'],
    thresholdKeys: [
      'coordinatorMinObservations',
      'coordinatorGrowthDelta',
      'coordinatorMinResponsibilities',
    ],
    condition:
      'observations >= coordinatorMinObservations && nonDecreasing && last - first >= coordinatorGrowthDelta && last >= coordinatorMinResponsibilities',
  },
  'cross-component-responsibility-spread': {
    inputBasis: ['responsibility-evidence'],
    confidence: { min: 0.3, max: 0.6 },
    falsePositiveReasons: ['横切关注点本就分散在多个组件', '组件粒度不一致拆分同一职责'],
    thresholdKeys: ['responsibilitySpreadComponents'],
    condition: 'distinctComponents >= responsibilitySpreadComponents',
  },
}

const KIND_INDEX = new Map<ArchitectureRiskKind, number>(
  ARCHITECTURE_RISK_KINDS.map((kind, index): [ArchitectureRiskKind, number] => [kind, index]),
)

interface FindingSeed<K extends ArchitectureRiskKind, E> {
  readonly kind: K
  readonly detectionObject: string
  readonly evidence: E
  readonly files: readonly string[]
  readonly functions?: readonly RiskFunctionRef[]
  readonly commits?: readonly string[]
  readonly firstSeen: string
  readonly lastSeen: string
}

interface RiskContext {
  readonly observedAt: string
  readonly commit: string | null
  readonly thresholds: ArchitectureRiskThresholds
  readonly files: readonly RiskFileFact[]
  readonly fileByPath: ReadonlyMap<string, RiskFileFact>
  readonly graph: PreparedGraph | null
  readonly history: PreparedHistory | null
  readonly layerByPath: ReadonlyMap<string, string>
  readonly errorHandling: readonly RiskErrorHandlingInput[] | undefined
  readonly duplicatedRules: readonly RiskDuplicateRuleInput[] | undefined
  readonly stateMachines: readonly RiskStateMachineInput[] | undefined
  readonly coordinators: readonly RiskCoordinatorInput[] | undefined
  readonly responsibilitySpreads: readonly RiskResponsibilitySpreadInput[] | undefined
  readonly previousFindings: readonly ArchitectureRiskFinding[]
}

interface RiskGraphEdge {
  readonly from: string
  readonly to: string
}

interface PreparedGraph {
  readonly nodes: readonly RiskGraphNode[]
  readonly byPath: ReadonlyMap<string, RiskGraphNode>
  readonly fanIn: ReadonlyMap<string, number>
  readonly fanOut: ReadonlyMap<string, number>
  readonly outgoing: ReadonlyMap<string, readonly string[]>
  readonly edges: readonly RiskGraphEdge[]
  readonly complete: boolean
  readonly reason: string | null
}

interface PreparedCommit {
  readonly sha: string
  readonly at: string
  readonly files: readonly string[]
}

interface CoChangePair {
  readonly a: string
  readonly b: string
  readonly commits: readonly string[]
}

interface PreparedHistory {
  readonly commits: readonly PreparedCommit[]
  readonly evaluable: boolean
  readonly reason: string | null
  readonly changeCounts: ReadonlyMap<string, number>
  readonly fileCommits: ReadonlyMap<string, readonly string[]>
  readonly atBySha: ReadonlyMap<string, string>
  readonly partners: ReadonlyMap<string, ReadonlyMap<string, number>>
  readonly pairs: readonly CoChangePair[]
}

interface DetectionOutcome {
  readonly kind: ArchitectureRiskKind
  readonly evaluated: boolean
  readonly reason: string | null
  readonly findings: readonly ArchitectureRiskFinding[]
  readonly exclusions: readonly RiskExclusion[]
}

interface LifecycleResult {
  readonly findings: readonly ArchitectureRiskFinding[]
  readonly resolved: readonly ArchitectureRiskFinding[]
  readonly unobserved: readonly ArchitectureRiskFinding[]
  readonly newlyResolved: number
}

function compareText(left: string, right: string): number {
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort(compareText)
}

function uniqueInOrder(values: readonly string[]): string[] {
  return [...new Set(values)]
}

function firstOf<T>(values: readonly T[], label: string): T {
  const value = values[0]
  if (value === undefined) throw new Error('缺少' + label)
  return value
}

function lastOf<T>(values: readonly T[], label: string): T {
  const value = values[values.length - 1]
  if (value === undefined) throw new Error('缺少' + label)
  return value
}

function latestText(left: string, right: string): string {
  return left >= right ? left : right
}

function toIso(value: string, label: string): string {
  if (value.trim() === '') throw new Error('缺少或无效的' + label)
  const parsed = Date.parse(value)
  if (!Number.isFinite(parsed)) throw new Error('无效的' + label)
  return new Date(parsed).toISOString()
}

function checkCount(value: number | undefined, label: string): void {
  if (value === undefined) return
  if (!Number.isFinite(value) || value < 0) throw new Error('无效的' + label)
}

function checkFunctionFact(fn: RiskFunctionFact, label: string): void {
  if (fn.name.trim() === '') throw new Error(label + ' 缺少函数名')
  checkCount(fn.line, label + ' 的行号')
  checkCount(fn.sloc, label + ' 的 SLOC')
  checkCount(fn.cyclomaticComplexity, label + ' 的圈复杂度')
  checkCount(fn.cognitiveComplexity, label + ' 的认知复杂度')
  checkCount(fn.maxNestingDepth, label + ' 的嵌套深度')
  checkCount(fn.parameterCount, label + ' 的参数数量')
}

function validateFileFact(file: RiskFileFact): void {
  if (file.path.trim() === '') throw new Error('文件事实缺少路径')
  const label = file.path
  checkCount(file.sloc, label + ' 的 SLOC')
  checkCount(file.functionCount, label + ' 的函数数量')
  checkCount(file.cyclomaticTotal, label + ' 的圈复杂度总量')
  checkCount(file.cognitiveTotal, label + ' 的认知复杂度总量')
  checkCount(file.fanIn, label + ' 的扇入')
  checkCount(file.fanOut, label + ' 的扇出')
  checkCount(file.changeCount, label + ' 的变更次数')
  checkCount(file.churn, label + ' 的变更行数')
  if (file.functions === undefined) return
  for (const fn of file.functions) checkFunctionFact(fn, label)
}

function normalizeFiles(input: readonly RiskFileFact[] | undefined): readonly RiskFileFact[] {
  if (input === undefined) return []
  const seen = new Set<string>()
  for (const file of input) {
    validateFileFact(file)
    if (seen.has(file.path)) throw new Error('重复的文件事实: ' + file.path)
    seen.add(file.path)
  }
  return [...input].sort((left, right) => compareText(left.path, right.path))
}

function prepareGraph(input: RiskGraphInput | undefined): PreparedGraph | null {
  if (input === undefined) return null
  const nodes = [...input.nodes].sort((left, right) => compareText(left.path, right.path))
  const byPath = new Map<string, RiskGraphNode>()
  for (const node of nodes) {
    if (node.path.trim() === '') throw new Error('图节点缺少路径')
    if (byPath.has(node.path)) throw new Error('重复的图节点: ' + node.path)
    byPath.set(node.path, node)
  }
  const outgoing = new Map<string, readonly string[]>()
  const fanInCounts = new Map<string, number>()
  const fanOutCounts = new Map<string, number>()
  const edges: RiskGraphEdge[] = []
  const unresolved: string[] = []
  for (const node of nodes) {
    const targets = uniqueSorted(node.dependsOn)
    outgoing.set(node.path, targets)
    let externalTargets = 0
    for (const target of targets) {
      if (!byPath.has(target)) {
        unresolved.push(node.path + ' -> ' + target)
        continue
      }
      edges.push({ from: node.path, to: target })
      if (target === node.path) continue
      externalTargets += 1
      fanInCounts.set(target, (fanInCounts.get(target) ?? 0) + 1)
    }
    fanOutCounts.set(node.path, externalTargets)
  }
  let reason: string | null = null
  if (input.complete === false) reason = '依赖图被标记为不完整'
  else if (unresolved.length > 0)
    reason = '依赖图包含未解析的依赖目标: ' + unresolved.slice(0, 5).join(', ')
  return {
    nodes,
    byPath,
    fanIn: fanInCounts,
    fanOut: fanOutCounts,
    outgoing,
    edges,
    complete: reason === null,
    reason,
  }
}

function addPartner(
  partners: Map<string, Map<string, number>>,
  from: string,
  to: string,
  coChanges: number,
): void {
  const existing = partners.get(from)
  if (existing === undefined) {
    partners.set(from, new Map([[to, coChanges]]))
    return
  }
  existing.set(to, (existing.get(to) ?? 0) + coChanges)
}

function normalizeHistoryCommits(input: readonly RiskCommitFact[]): PreparedCommit[] {
  const seen = new Set<string>()
  const commits: PreparedCommit[] = []
  for (const commit of input) {
    if (commit.sha.trim() === '') throw new Error('提交缺少 SHA')
    if (seen.has(commit.sha)) throw new Error('重复的提交: ' + commit.sha)
    seen.add(commit.sha)
    commits.push({
      sha: commit.sha,
      at: toIso(commit.at, '提交时间'),
      files: uniqueSorted(commit.files),
    })
  }
  return commits.sort(
    (left, right) => compareText(left.at, right.at) || compareText(left.sha, right.sha),
  )
}

function collectFileHistory(commits: readonly PreparedCommit[]): {
  readonly changeCounts: Map<string, number>
  readonly fileCommits: Map<string, string[]>
  readonly atBySha: Map<string, string>
} {
  const changeCounts = new Map<string, number>()
  const fileCommits = new Map<string, string[]>()
  const atBySha = new Map<string, string>()
  for (const commit of commits) {
    atBySha.set(commit.sha, commit.at)
    for (const file of commit.files) {
      changeCounts.set(file, (changeCounts.get(file) ?? 0) + 1)
      const list = fileCommits.get(file)
      if (list === undefined) fileCommits.set(file, [commit.sha])
      else list.push(commit.sha)
    }
  }
  return { changeCounts, fileCommits, atBySha }
}

function collectCoChangePairs(commits: readonly PreparedCommit[]): CoChangePair[] {
  const pairMap = new Map<string, { a: string; b: string; commits: string[] }>()
  for (const commit of commits) {
    for (const left of commit.files) {
      for (const right of commit.files) {
        if (compareText(left, right) >= 0) continue
        const key = left + '\u0000' + right
        const existing = pairMap.get(key)
        if (existing === undefined) pairMap.set(key, { a: left, b: right, commits: [commit.sha] })
        else existing.commits.push(commit.sha)
      }
    }
  }
  return [...pairMap.values()].sort(
    (left, right) => compareText(left.a, right.a) || compareText(left.b, right.b),
  )
}

function prepareHistory(
  input: RiskHistoryInput | undefined,
  thresholds: ArchitectureRiskThresholds,
): PreparedHistory | null {
  if (input === undefined) return null
  const commits = normalizeHistoryCommits(input.commits)
  const history = collectFileHistory(commits)
  const pairs = collectCoChangePairs(commits)
  const partners = new Map<string, Map<string, number>>()
  for (const pair of pairs) {
    addPartner(partners, pair.a, pair.b, pair.commits.length)
    addPartner(partners, pair.b, pair.a, pair.commits.length)
  }
  const complete = input.complete !== false
  const evaluable = complete && commits.length >= thresholds.minHistoryCommits
  let reason: string | null = null
  if (!complete) reason = '提交历史被标记为不完整'
  else if (commits.length < thresholds.minHistoryCommits)
    reason = `提交历史样本不足: ${commits.length} < ${thresholds.minHistoryCommits}`
  return { commits, evaluable, reason, ...history, partners, pairs }
}

function resolveThresholds(
  overrides: Partial<ArchitectureRiskThresholds> | undefined,
): ArchitectureRiskThresholds {
  const resolved: ArchitectureRiskThresholds = {
    ...DEFAULT_ARCHITECTURE_RISK_THRESHOLDS,
    ...overrides,
  }
  for (const [key, value] of Object.entries(resolved)) {
    if (!Number.isFinite(value) || value < 0) throw new Error('无效的风险阈值: ' + key)
  }
  return resolved
}

function buildLayerMap(
  input: ArchitectureRiskInput,
  files: readonly RiskFileFact[],
  graph: PreparedGraph | null,
): ReadonlyMap<string, string> {
  const map = new Map<string, string>()
  if (input.layers !== undefined) {
    for (const [path, layer] of Object.entries(input.layers)) {
      if (layer.trim() !== '') map.set(path, layer)
    }
  }
  if (graph !== null) {
    for (const node of graph.nodes) {
      if (node.layer !== undefined && node.layer !== null && node.layer.trim() !== '')
        map.set(node.path, node.layer)
    }
  }
  for (const file of files) {
    if (file.layer !== undefined && file.layer !== null && file.layer.trim() !== '')
      map.set(file.path, file.layer)
  }
  return map
}

function prepareContext(input: ArchitectureRiskInput): RiskContext {
  const observedAt = toIso(input.observedAt, '观察时间')
  const thresholds = resolveThresholds(input.thresholds)
  const files = normalizeFiles(input.files)
  const fileByPath = new Map(files.map((file) => [file.path, file] as const))
  const graph = prepareGraph(input.graph)
  const history = prepareHistory(input.history, thresholds)
  const layerByPath = buildLayerMap(input, files, graph)
  const commit = input.commit === undefined || input.commit === null ? null : input.commit
  return {
    observedAt,
    commit,
    thresholds,
    files,
    fileByPath,
    graph,
    history,
    layerByPath,
    errorHandling: input.errorHandling,
    duplicatedRules: input.duplicatedRules,
    stateMachines: input.stateMachines,
    coordinators: input.coordinators,
    responsibilitySpreads: input.responsibilitySpreads,
    previousFindings: input.previousFindings ?? [],
  }
}

function findingId(kind: ArchitectureRiskKind, detectionObject: string): string {
  return kind + '::' + detectionObject
}

function pickThresholds(
  keys: readonly (keyof ArchitectureRiskThresholds)[],
  thresholds: ArchitectureRiskThresholds,
): Readonly<Record<string, number>> {
  const picked: Record<string, number> = {}
  for (const key of keys) picked[key] = thresholds[key]
  return picked
}

function createFinding<K extends ArchitectureRiskKind, E>(
  context: RiskContext,
  seed: FindingSeed<K, E>,
): RiskFindingBase<K, E> {
  const meta = RISK_KIND_META[seed.kind]
  const commits = seed.commits ?? []
  return {
    id: findingId(seed.kind, seed.detectionObject),
    kind: seed.kind,
    classification: 'candidate-risk',
    candidateRisk: true,
    detectionObject: seed.detectionObject,
    inputBasis: meta.inputBasis,
    condition: meta.condition,
    thresholds: pickThresholds(meta.thresholdKeys, context.thresholds),
    evidence: seed.evidence,
    confidence: meta.confidence,
    falsePositiveReasons: meta.falsePositiveReasons,
    files: seed.files,
    functions: seed.functions ?? [],
    commits,
    firstSeen: seed.firstSeen,
    lastSeen: seed.lastSeen,
    observedAt: context.observedAt,
    sustainedCommitCount: 1,
    status: 'new',
  }
}

function evaluatedOutcome(
  kind: ArchitectureRiskKind,
  findings: readonly ArchitectureRiskFinding[],
  exclusions: readonly RiskExclusion[],
): DetectionOutcome {
  return { kind, evaluated: true, reason: null, findings, exclusions }
}

function notEvaluatedOutcome(
  kind: ArchitectureRiskKind,
  reason: string,
  exclusions: readonly RiskExclusion[] = [],
): DetectionOutcome {
  return { kind, evaluated: false, reason, findings: [], exclusions }
}

function graphUnavailable(context: RiskContext): string | null {
  const graph = context.graph
  if (graph === null) return '缺少依赖图'
  if (!graph.complete) return graph.reason ?? '依赖图不完整'
  if (graph.nodes.length < context.thresholds.minGraphNodes)
    return `依赖图节点不足: ${graph.nodes.length} < ${context.thresholds.minGraphNodes}`
  return null
}

function historyUnavailable(context: RiskContext): string | null {
  const history = context.history
  if (history === null) return '缺少提交历史'
  if (!history.evaluable) return history.reason ?? '提交历史不可用'
  return null
}

function evidenceRange(
  history: PreparedHistory | null,
  commits: readonly string[],
  fallback: string,
): { readonly firstSeen: string; readonly lastSeen: string } {
  if (history === null || commits.length === 0) return { firstSeen: fallback, lastSeen: fallback }
  const firstSha = firstOf(commits, '证据提交')
  const lastSha = lastOf(commits, '证据提交')
  return {
    firstSeen: history.atBySha.get(firstSha) ?? fallback,
    lastSeen: history.atBySha.get(lastSha) ?? fallback,
  }
}

function compareFunctionRefs(left: RiskFunctionRef, right: RiskFunctionRef): number {
  return (
    compareText(left.file, right.file) ||
    compareText(left.name, right.name) ||
    (left.line ?? 0) - (right.line ?? 0)
  )
}

function compareFunctions(left: RiskFunctionFact, right: RiskFunctionFact): number {
  return compareText(left.name, right.name) || (left.line ?? 0) - (right.line ?? 0)
}

function isNonDecreasing(counts: readonly number[]): boolean {
  for (let index = 1; index < counts.length; index += 1) {
    const previous = counts[index - 1]
    const current = counts[index]
    if (previous !== undefined && current !== undefined && current < previous) return false
  }
  return true
}

type GodModuleAssessment =
  | { readonly evaluated: false; readonly reason: string }
  | {
      readonly evaluated: true
      readonly qualifies: boolean
      readonly sloc: number
      readonly cyclomaticTotal: number | null
      readonly functionCount: number | null
    }

function assessGodModule(
  file: RiskFileFact,
  thresholds: ArchitectureRiskThresholds,
): GodModuleAssessment {
  const functions = file.functions
  const functionCount = file.functionCount ?? (functions === undefined ? null : functions.length)
  const cyclomaticTotal =
    file.cyclomaticTotal ??
    (functions === undefined
      ? null
      : functions.reduce((total, fn) => total + fn.cyclomaticComplexity, 0))
  if (file.sloc === undefined) return { evaluated: false, reason: 'missing-sloc' }
  if (cyclomaticTotal === null && functionCount === null)
    return { evaluated: false, reason: 'missing-complexity-and-function-count' }
  const exceedsComplexity =
    cyclomaticTotal !== null && cyclomaticTotal >= thresholds.godModuleCyclomatic
  const exceedsFunctions = functionCount !== null && functionCount >= thresholds.godModuleFunctions
  return {
    evaluated: true,
    qualifies: file.sloc >= thresholds.godModuleSloc && (exceedsComplexity || exceedsFunctions),
    sloc: file.sloc,
    cyclomaticTotal,
    functionCount,
  }
}

function detectGodModules(context: RiskContext): DetectionOutcome {
  const kind = 'god-module'
  const findings: ArchitectureRiskFinding[] = []
  const exclusions: RiskExclusion[] = []
  let considered = 0
  for (const file of context.files) {
    const assessment = assessGodModule(file, context.thresholds)
    if (!assessment.evaluated) {
      exclusions.push({ kind, object: file.path, reason: assessment.reason })
      continue
    }
    considered += 1
    if (!assessment.qualifies) continue
    findings.push(
      createFinding(context, {
        kind,
        detectionObject: file.path,
        evidence: {
          sloc: assessment.sloc,
          cyclomaticTotal: assessment.cyclomaticTotal,
          functionCount: assessment.functionCount,
          layer: context.layerByPath.get(file.path) ?? null,
        },
        files: [file.path],
        firstSeen: context.observedAt,
        lastSeen: context.observedAt,
      }),
    )
  }
  if (considered === 0)
    return notEvaluatedOutcome(kind, '没有同时具备 SLOC 与复杂度或函数数量数据的文件', exclusions)
  return evaluatedOutcome(kind, findings, exclusions)
}

function detectHubLikeDependencies(context: RiskContext): DetectionOutcome {
  const kind = 'hub-like-dependency'
  const unavailable = graphUnavailable(context)
  const graph = context.graph
  if (unavailable !== null || graph === null)
    return notEvaluatedOutcome(kind, unavailable ?? '缺少依赖图')
  const t = context.thresholds
  const nodeCount = graph.nodes.length
  const findings: ArchitectureRiskFinding[] = []
  for (const node of graph.nodes) {
    const fanOut = graph.fanOut.get(node.path) ?? 0
    const fanOutShare = fanOut / (nodeCount - 1)
    if (fanOut < t.hubFanOut || fanOutShare < t.hubFanOutShare) continue
    findings.push(
      createFinding(context, {
        kind,
        detectionObject: node.path,
        evidence: { fanOut, nodeCount, fanOutShare },
        files: [node.path],
        firstSeen: context.observedAt,
        lastSeen: context.observedAt,
      }),
    )
  }
  return evaluatedOutcome(kind, findings, [])
}

function godFunctionQualifies(
  fn: RiskFunctionFact,
  thresholds: ArchitectureRiskThresholds,
): boolean {
  const cognitive = fn.cognitiveComplexity ?? null
  const nesting = fn.maxNestingDepth ?? null
  return (
    fn.cyclomaticComplexity >= thresholds.godFunctionCyclomatic ||
    (cognitive !== null && cognitive >= thresholds.godFunctionCognitive) ||
    (fn.sloc >= thresholds.godFunctionSloc &&
      nesting !== null &&
      nesting >= thresholds.godFunctionNesting)
  )
}

function collectGodFunctions(context: RiskContext, file: RiskFileFact): ArchitectureRiskFinding[] {
  const functions = file.functions
  if (functions === undefined) return []
  const sorted = [...functions].sort(compareFunctions)
  const nameCounts = new Map<string, number>()
  for (const fn of sorted) nameCounts.set(fn.name, (nameCounts.get(fn.name) ?? 0) + 1)
  const seenNames = new Map<string, number>()
  const findings: ArchitectureRiskFinding[] = []
  for (const fn of sorted) {
    const totalWithName = nameCounts.get(fn.name) ?? 0
    const ordinal = (seenNames.get(fn.name) ?? 0) + 1
    seenNames.set(fn.name, ordinal)
    const detectionObject =
      totalWithName > 1 ? `${file.path}#${fn.name}#${ordinal}` : `${file.path}#${fn.name}`
    if (!godFunctionQualifies(fn, context.thresholds)) continue
    const cognitive = fn.cognitiveComplexity ?? null
    findings.push(
      createFinding(context, {
        kind: 'god-function',
        detectionObject,
        evidence: {
          file: file.path,
          functionName: fn.name,
          line: fn.line ?? null,
          sloc: fn.sloc,
          cyclomaticComplexity: fn.cyclomaticComplexity,
          cognitiveComplexity: cognitive,
          maxNestingDepth: fn.maxNestingDepth ?? null,
        },
        files: [file.path],
        functions: [{ file: file.path, name: fn.name, line: fn.line ?? null }],
        firstSeen: context.observedAt,
        lastSeen: context.observedAt,
      }),
    )
  }
  return findings
}

function detectGodFunctions(context: RiskContext): DetectionOutcome {
  const kind = 'god-function'
  const findings: ArchitectureRiskFinding[] = []
  const exclusions: RiskExclusion[] = []
  const hasAnyFunctions = context.files.some((file) => file.functions !== undefined)
  let evaluatedFiles = 0
  for (const file of context.files) {
    if (file.functions === undefined) {
      if (hasAnyFunctions)
        exclusions.push({ kind, object: file.path, reason: 'missing-function-facts' })
      continue
    }
    evaluatedFiles += 1
    findings.push(...collectGodFunctions(context, file))
  }
  if (evaluatedFiles === 0) return notEvaluatedOutcome(kind, '没有提供函数级事实', exclusions)
  return evaluatedOutcome(kind, findings, exclusions)
}

function detectShotgunSurgery(context: RiskContext): DetectionOutcome {
  const kind = 'shotgun-surgery'
  const unavailable = historyUnavailable(context)
  const history = context.history
  if (unavailable !== null || history === null)
    return notEvaluatedOutcome(kind, unavailable ?? '缺少提交历史')
  const historyFiles = uniqueSorted(history.commits.flatMap((commit) => commit.files))
  if (!historyFiles.some((path) => context.layerByPath.has(path)))
    return notEvaluatedOutcome(kind, '提交历史中的文件缺少图层归属，无法判断跨层修改')
  const t = context.thresholds
  const qualifying: RiskEvidenceCommit[] = []
  for (const commit of history.commits) {
    const layers = uniqueSorted(
      commit.files.flatMap((path) => {
        const layer = context.layerByPath.get(path)
        return layer === undefined ? [] : [layer]
      }),
    )
    if (commit.files.length < t.shotgunFilesPerCommit || layers.length < t.shotgunLayersPerCommit)
      continue
    qualifying.push({
      sha: commit.sha,
      at: commit.at,
      fileCount: commit.files.length,
      layerCount: layers.length,
      files: commit.files,
      layers,
    })
  }
  if (qualifying.length === 0) return evaluatedOutcome(kind, [], [])
  const first = firstOf(qualifying, '霰弹式修改提交')
  const last = lastOf(qualifying, '霰弹式修改提交')
  const commits = qualifying.map((commit) => commit.sha)
  const files = uniqueSorted(qualifying.flatMap((commit) => commit.files))
  const findings = [
    createFinding(context, {
      kind,
      detectionObject: 'window-change-set',
      evidence: { qualifyingCommits: qualifying, qualifyingCommitCount: qualifying.length },
      files,
      commits,
      firstSeen: first.at,
      lastSeen: last.at,
    }),
  ]
  return evaluatedOutcome(kind, findings, [])
}

function detectDivergentChange(context: RiskContext): DetectionOutcome {
  const kind = 'divergent-change'
  const unavailable = historyUnavailable(context)
  const history = context.history
  if (unavailable !== null || history === null)
    return notEvaluatedOutcome(kind, unavailable ?? '缺少提交历史')
  const t = context.thresholds
  const findings: ArchitectureRiskFinding[] = []
  const files = [...history.changeCounts.keys()].sort(compareText)
  for (const file of files) {
    const changeCount = history.changeCounts.get(file) ?? 0
    if (changeCount < t.divergentChangeCommits) continue
    const partnerCounts = history.partners.get(file)
    if (partnerCounts === undefined) continue
    const partners = [...partnerCounts.entries()]
      .map(([partner, coChanges]) => {
        const partnerChangeCount = history.changeCounts.get(partner) ?? 0
        const union = changeCount + partnerChangeCount - coChanges
        return { path: partner, coChanges, jaccard: union === 0 ? 0 : coChanges / union }
      })
      .sort((left, right) => compareText(left.path, right.path))
    const distinctPartners = partners.length
    const maxCoChangeJaccard = partners.reduce((max, partner) => Math.max(max, partner.jaccard), 0)
    if (
      distinctPartners < t.divergentChangePartners ||
      maxCoChangeJaccard > t.divergentChangeMaxJaccard
    )
      continue
    const commits = history.fileCommits.get(file) ?? []
    const range = evidenceRange(history, commits, context.observedAt)
    findings.push(
      createFinding(context, {
        kind,
        detectionObject: file,
        evidence: {
          changeCount,
          distinctPartners,
          maxCoChangeJaccard,
          partners: partners.slice(0, 20),
        },
        files: [file],
        commits,
        firstSeen: range.firstSeen,
        lastSeen: range.lastSeen,
      }),
    )
  }
  return evaluatedOutcome(kind, findings, [])
}

function reachableFrom(graph: PreparedGraph, start: string): ReadonlySet<string> {
  const visited = new Set<string>([start])
  const stack = [start]
  while (stack.length > 0) {
    const current = stack.pop()
    if (current === undefined) continue
    for (const next of graph.outgoing.get(current) ?? []) {
      if (visited.has(next)) continue
      visited.add(next)
      stack.push(next)
    }
  }
  return visited
}

function changeCouplingMetrics(
  pair: CoChangePair,
  history: PreparedHistory,
): { readonly coChangeCount: number; readonly jaccard: number } {
  const coChangeCount = pair.commits.length
  const changeCountA = history.changeCounts.get(pair.a) ?? 0
  const changeCountB = history.changeCounts.get(pair.b) ?? 0
  const union = changeCountA + changeCountB - coChangeCount
  return { coChangeCount, jaccard: union === 0 ? 0 : coChangeCount / union }
}

function detectChangeCoupling(context: RiskContext): DetectionOutcome {
  const kind = 'change-coupling'
  const unavailable = historyUnavailable(context)
  const history = context.history
  if (unavailable !== null || history === null)
    return notEvaluatedOutcome(kind, unavailable ?? '缺少提交历史')
  const graphIssue = graphUnavailable(context)
  const graph = context.graph
  if (graphIssue !== null || graph === null)
    return notEvaluatedOutcome(kind, graphIssue ?? '缺少依赖图')
  const t = context.thresholds
  const reachableCache = new Map<string, ReadonlySet<string>>()
  const reachable = (path: string): ReadonlySet<string> => {
    const cached = reachableCache.get(path)
    if (cached !== undefined) return cached
    const computed = reachableFrom(graph, path)
    reachableCache.set(path, computed)
    return computed
  }
  const findings: ArchitectureRiskFinding[] = []
  const exclusions: RiskExclusion[] = []
  for (const pair of history.pairs) {
    const metrics = changeCouplingMetrics(pair, history)
    if (
      metrics.coChangeCount < t.changeCouplingCoChanges ||
      metrics.jaccard < t.changeCouplingJaccard
    )
      continue
    const object = pair.a + ' <-> ' + pair.b
    if (!graph.byPath.has(pair.a) || !graph.byPath.has(pair.b)) {
      exclusions.push({ kind, object, reason: 'unknown-graph-node' })
      continue
    }
    if (reachable(pair.a).has(pair.b) || reachable(pair.b).has(pair.a)) continue
    const range = evidenceRange(history, pair.commits, context.observedAt)
    findings.push(
      createFinding(context, {
        kind,
        detectionObject: object,
        evidence: {
          fileA: pair.a,
          fileB: pair.b,
          coChangeCount: metrics.coChangeCount,
          jaccard: metrics.jaccard,
          dependencyPath: false as const,
        },
        files: [pair.a, pair.b],
        commits: pair.commits,
        firstSeen: range.firstSeen,
        lastSeen: range.lastSeen,
      }),
    )
  }
  return evaluatedOutcome(kind, findings, exclusions)
}

function detectUnstableDependencies(context: RiskContext): DetectionOutcome {
  const kind = 'unstable-dependency'
  const unavailable = graphUnavailable(context)
  const graph = context.graph
  if (unavailable !== null || graph === null)
    return notEvaluatedOutcome(kind, unavailable ?? '缺少依赖图')
  const t = context.thresholds
  const findings: ArchitectureRiskFinding[] = []
  for (const edge of graph.edges) {
    if (edge.from === edge.to) continue
    const fromFanIn = graph.fanIn.get(edge.from) ?? 0
    const fromFanOut = graph.fanOut.get(edge.from) ?? 0
    const toFanIn = graph.fanIn.get(edge.to) ?? 0
    const toFanOut = graph.fanOut.get(edge.to) ?? 0
    const fromDenominator = fromFanIn + fromFanOut
    const toDenominator = toFanIn + toFanOut
    if (fromDenominator === 0 || toDenominator === 0) continue
    const fromInstability = fromFanOut / fromDenominator
    const toInstability = toFanOut / toDenominator
    if (
      fromInstability > t.unstableDependencySourceMax ||
      toInstability < t.unstableDependencyTargetMin
    )
      continue
    findings.push(
      createFinding(context, {
        kind,
        detectionObject: edge.from + ' -> ' + edge.to,
        evidence: {
          from: edge.from,
          to: edge.to,
          fromInstability,
          toInstability,
          fromFanIn,
          fromFanOut,
          toFanIn,
          toFanOut,
        },
        files: uniqueSorted([edge.from, edge.to]),
        firstSeen: context.observedAt,
        lastSeen: context.observedAt,
      }),
    )
  }
  return evaluatedOutcome(kind, findings, [])
}

type HighChurnAssessment =
  | { readonly evaluated: false; readonly reason: string }
  | {
      readonly evaluated: true
      readonly qualifies: boolean
      readonly fanIn: number
      readonly changeCount: number
      readonly churn: number
      readonly changeCountSource: 'history' | 'file-fact'
    }

function assessHighChurnShared(
  context: RiskContext,
  path: string,
  fact: RiskFileFact | undefined,
  history: PreparedHistory | null,
): HighChurnAssessment {
  const graph = context.graph
  if (graph === null) return { evaluated: false, reason: 'missing-graph' }
  if (fact === undefined) return { evaluated: false, reason: 'missing-file-fact' }
  if (fact.churn === undefined) return { evaluated: false, reason: 'missing-churn' }
  const historyCount =
    history !== null && history.evaluable ? (history.changeCounts.get(path) ?? 0) : undefined
  const changeCount = historyCount ?? fact.changeCount
  const changeCountSource: 'history' | 'file-fact' | null =
    historyCount !== undefined ? 'history' : fact.changeCount !== undefined ? 'file-fact' : null
  if (changeCount === undefined || changeCountSource === null)
    return { evaluated: false, reason: 'missing-change-count' }
  const fanIn = graph.fanIn.get(path) ?? 0
  const thresholds = context.thresholds
  return {
    evaluated: true,
    qualifies:
      fanIn >= thresholds.highChurnSharedFanIn &&
      changeCount >= thresholds.highChurnSharedCommits &&
      fact.churn >= thresholds.highChurnSharedLines,
    fanIn,
    changeCount,
    churn: fact.churn,
    changeCountSource,
  }
}

function detectHighChurnSharedModules(context: RiskContext): DetectionOutcome {
  const kind = 'high-churn-shared-module'
  const unavailable = graphUnavailable(context)
  const graph = context.graph
  if (unavailable !== null || graph === null)
    return notEvaluatedOutcome(kind, unavailable ?? '缺少依赖图')
  const history = context.history
  const findings: ArchitectureRiskFinding[] = []
  const exclusions: RiskExclusion[] = []
  let considered = 0
  for (const node of graph.nodes) {
    const path = node.path
    const fact = context.fileByPath.get(path)
    const assessment = assessHighChurnShared(context, path, fact, history)
    if (!assessment.evaluated) {
      exclusions.push({ kind, object: path, reason: assessment.reason })
      continue
    }
    considered += 1
    if (!assessment.qualifies) continue
    const commits = history === null ? [] : (history.fileCommits.get(path) ?? [])
    const range = evidenceRange(history, commits, context.observedAt)
    findings.push(
      createFinding(context, {
        kind,
        detectionObject: path,
        evidence: {
          fanIn: assessment.fanIn,
          changeCount: assessment.changeCount,
          churn: assessment.churn,
          changeCountSource: assessment.changeCountSource,
        },
        files: [path],
        commits,
        firstSeen: range.firstSeen,
        lastSeen: range.lastSeen,
      }),
    )
  }
  if (considered === 0)
    return notEvaluatedOutcome(kind, '没有文件同时具备扇入、变更次数与变更行数数据', exclusions)
  return evaluatedOutcome(kind, findings, exclusions)
}

function detectScatteredErrorHandling(context: RiskContext): DetectionOutcome {
  const kind = 'scattered-error-handling'
  const entries = context.errorHandling
  if (entries === undefined) return notEvaluatedOutcome(kind, '未提供错误处理证据')
  const t = context.thresholds
  const findings: ArchitectureRiskFinding[] = []
  const seen = new Set<string>()
  const sorted = [...entries].sort((left, right) => compareText(left.concern, right.concern))
  for (const entry of sorted) {
    if (entry.concern.trim() === '') throw new Error('错误处理证据缺少关注点名称')
    if (seen.has(entry.concern)) throw new Error('重复的错误处理关注点: ' + entry.concern)
    seen.add(entry.concern)
    const files = uniqueSorted(entry.files)
    if (files.length < t.scatteredErrorHandlingFiles || entry.sites < t.scatteredErrorHandlingSites)
      continue
    const functions = (entry.functions ?? [])
      .map((fn): RiskFunctionRef => ({ file: fn.file, name: fn.name, line: fn.line ?? null }))
      .sort(compareFunctionRefs)
    const commits = uniqueSorted(entry.commits ?? [])
    findings.push(
      createFinding(context, {
        kind,
        detectionObject: entry.concern,
        evidence: {
          concern: entry.concern,
          files,
          sites: entry.sites,
        },
        files,
        functions,
        commits,
        firstSeen: context.observedAt,
        lastSeen: context.observedAt,
      }),
    )
  }
  return evaluatedOutcome(kind, findings, [])
}

function detectDuplicatedBusinessRules(context: RiskContext): DetectionOutcome {
  const kind = 'duplicated-business-rule'
  const entries = context.duplicatedRules
  if (entries === undefined) return notEvaluatedOutcome(kind, '未提供业务规则重复证据')
  const t = context.thresholds
  const findings: ArchitectureRiskFinding[] = []
  const seen = new Set<string>()
  const sorted = [...entries].sort((left, right) => compareText(left.rule, right.rule))
  for (const entry of sorted) {
    if (entry.rule.trim() === '') throw new Error('业务规则证据缺少规则名称')
    if (seen.has(entry.rule)) throw new Error('重复的业务规则证据: ' + entry.rule)
    seen.add(entry.rule)
    const locations: DuplicatedRuleLocation[] = entry.locations
      .map((location) => ({
        file: location.file,
        function: location.function ?? null,
        line: location.line ?? null,
      }))
      .sort(
        (left, right) =>
          compareText(left.file, right.file) ||
          compareText(left.function ?? '', right.function ?? '') ||
          (left.line ?? 0) - (right.line ?? 0),
      )
    const files = uniqueSorted(locations.map((location) => location.file))
    const similarity = entry.similarity ?? null
    if (files.length < t.duplicatedBusinessRuleFiles) continue
    if (similarity !== null && similarity < t.duplicatedBusinessRuleSimilarity) continue
    const functions = locations.flatMap((location) =>
      location.function === null
        ? []
        : [{ file: location.file, name: location.function, line: location.line }],
    )
    const commits = uniqueSorted(entry.commits ?? [])
    findings.push(
      createFinding(context, {
        kind,
        detectionObject: entry.rule,
        evidence: {
          rule: entry.rule,
          files,
          locations,
          similarity,
          evidenceSource: entry.evidenceSource ?? null,
        },
        files,
        functions,
        commits,
        firstSeen: context.observedAt,
        lastSeen: context.observedAt,
      }),
    )
  }
  return evaluatedOutcome(kind, findings, [])
}

function normalizeStateMachineObservations(
  entry: RiskStateMachineInput,
): StateMachineObservation[] {
  return entry.observations
    .map((observation) => ({
      at: toIso(observation.at, '状态机观测时间'),
      branchCount: observation.branchCount,
      commit: observation.commit ?? null,
    }))
    .sort(
      (left, right) =>
        compareText(left.at, right.at) ||
        compareText(left.commit ?? '', right.commit ?? '') ||
        left.branchCount - right.branchCount,
    )
}

function stateMachineGrows(
  observations: readonly StateMachineObservation[],
  thresholds: ArchitectureRiskThresholds,
): boolean {
  if (!isNonDecreasing(observations.map((observation) => observation.branchCount))) return false
  const first = firstOf(observations, '状态机观测')
  const last = lastOf(observations, '状态机观测')
  return (
    last.branchCount - first.branchCount >= thresholds.stateMachineGrowthDelta &&
    last.branchCount >= thresholds.stateMachineMinBranches
  )
}

function detectGrowingStateMachines(context: RiskContext): DetectionOutcome {
  const kind = 'growing-state-machine'
  const entries = context.stateMachines
  if (entries === undefined) return notEvaluatedOutcome(kind, '未提供状态机分支证据')
  if (entries.length === 0) return evaluatedOutcome(kind, [], [])
  const t = context.thresholds
  const findings: ArchitectureRiskFinding[] = []
  const exclusions: RiskExclusion[] = []
  const seen = new Set<string>()
  const sorted = [...entries].sort((left, right) => compareText(left.machine, right.machine))
  let considered = 0
  for (const entry of sorted) {
    if (entry.machine.trim() === '') throw new Error('状态机证据缺少名称')
    if (seen.has(entry.machine)) throw new Error('重复的状态机证据: ' + entry.machine)
    seen.add(entry.machine)
    const observations = normalizeStateMachineObservations(entry)
    if (observations.length < t.stateMachineMinObservations) {
      exclusions.push({
        kind,
        object: entry.machine,
        reason: `观测点不足: ${observations.length} < ${t.stateMachineMinObservations}`,
      })
      continue
    }
    considered += 1
    if (!stateMachineGrows(observations, t)) continue
    const first = firstOf(observations, '状态机观测')
    const last = lastOf(observations, '状态机观测')
    const commits = uniqueInOrder(
      observations.flatMap((observation) =>
        observation.commit === null ? [] : [observation.commit],
      ),
    )
    const file = entry.file ?? null
    const functionName = entry.function ?? null
    findings.push(
      createFinding(context, {
        kind,
        detectionObject: entry.machine,
        evidence: {
          machine: entry.machine,
          observations,
          firstBranchCount: first.branchCount,
          lastBranchCount: last.branchCount,
          growth: last.branchCount - first.branchCount,
        },
        files: file === null ? [] : [file],
        functions:
          file !== null && functionName !== null ? [{ file, name: functionName, line: null }] : [],
        commits,
        firstSeen: first.at,
        lastSeen: last.at,
      }),
    )
  }
  if (considered === 0) return notEvaluatedOutcome(kind, '没有状态机具备足够的观测点', exclusions)
  return evaluatedOutcome(kind, findings, exclusions)
}

function detectCoordinatorAbsorption(context: RiskContext): DetectionOutcome {
  const kind = 'coordinator-absorbing-responsibilities'
  const entries = context.coordinators
  if (entries === undefined) return notEvaluatedOutcome(kind, '未提供协调器职责证据')
  if (entries.length === 0) return evaluatedOutcome(kind, [], [])
  const t = context.thresholds
  const findings: ArchitectureRiskFinding[] = []
  const exclusions: RiskExclusion[] = []
  const seen = new Set<string>()
  const sorted = [...entries].sort((left, right) =>
    compareText(left.coordinator, right.coordinator),
  )
  let considered = 0
  for (const entry of sorted) {
    if (entry.coordinator.trim() === '') throw new Error('协调器证据缺少路径')
    if (seen.has(entry.coordinator)) throw new Error('重复的协调器证据: ' + entry.coordinator)
    seen.add(entry.coordinator)
    const observations: CoordinatorObservation[] = entry.observations
      .map((observation) => {
        const responsibilities = uniqueSorted(observation.responsibilities)
        return {
          at: toIso(observation.at, '协调器观测时间'),
          responsibilities,
          responsibilityCount: responsibilities.length,
          commit: observation.commit ?? null,
        }
      })
      .sort(
        (left, right) =>
          compareText(left.at, right.at) ||
          compareText(left.commit ?? '', right.commit ?? '') ||
          left.responsibilityCount - right.responsibilityCount,
      )
    if (observations.length < t.coordinatorMinObservations) {
      exclusions.push({
        kind,
        object: entry.coordinator,
        reason: `观测点不足: ${observations.length} < ${t.coordinatorMinObservations}`,
      })
      continue
    }
    considered += 1
    const first = firstOf(observations, '协调器观测')
    const last = lastOf(observations, '协调器观测')
    const nonDecreasing = isNonDecreasing(
      observations.map((observation) => observation.responsibilityCount),
    )
    const growth = last.responsibilityCount - first.responsibilityCount
    if (
      !nonDecreasing ||
      growth < t.coordinatorGrowthDelta ||
      last.responsibilityCount < t.coordinatorMinResponsibilities
    )
      continue
    const firstSet = new Set(first.responsibilities)
    const addedResponsibilities = last.responsibilities.filter(
      (responsibility) => !firstSet.has(responsibility),
    )
    const commits = uniqueInOrder(
      observations.flatMap((observation) =>
        observation.commit === null ? [] : [observation.commit],
      ),
    )
    findings.push(
      createFinding(context, {
        kind,
        detectionObject: entry.coordinator,
        evidence: {
          coordinator: entry.coordinator,
          observations,
          firstResponsibilityCount: first.responsibilityCount,
          lastResponsibilityCount: last.responsibilityCount,
          growth,
          addedResponsibilities,
        },
        files: [entry.coordinator],
        commits,
        firstSeen: first.at,
        lastSeen: last.at,
      }),
    )
  }
  if (considered === 0) return notEvaluatedOutcome(kind, '没有协调器具备足够的观测点', exclusions)
  return evaluatedOutcome(kind, findings, exclusions)
}

function detectResponsibilitySpread(context: RiskContext): DetectionOutcome {
  const kind = 'cross-component-responsibility-spread'
  const entries = context.responsibilitySpreads
  if (entries === undefined) return notEvaluatedOutcome(kind, '未提供职责扩散证据')
  const t = context.thresholds
  const findings: ArchitectureRiskFinding[] = []
  const seen = new Set<string>()
  const sorted = [...entries].sort((left, right) =>
    compareText(left.responsibility, right.responsibility),
  )
  for (const entry of sorted) {
    if (entry.responsibility.trim() === '') throw new Error('职责扩散证据缺少职责名称')
    if (seen.has(entry.responsibility))
      throw new Error('重复的职责扩散证据: ' + entry.responsibility)
    seen.add(entry.responsibility)
    const components = uniqueSorted(entry.components)
    if (components.length < t.responsibilitySpreadComponents) continue
    const files = uniqueSorted(entry.files ?? [])
    const commits = uniqueSorted(entry.commits ?? [])
    findings.push(
      createFinding(context, {
        kind,
        detectionObject: entry.responsibility,
        evidence: { responsibility: entry.responsibility, components, files },
        files,
        commits,
        firstSeen: context.observedAt,
        lastSeen: context.observedAt,
      }),
    )
  }
  return evaluatedOutcome(kind, findings, [])
}

const DETECTORS: Readonly<
  Record<ArchitectureRiskKind, (context: RiskContext) => DetectionOutcome>
> = {
  'god-module': detectGodModules,
  'hub-like-dependency': detectHubLikeDependencies,
  'god-function': detectGodFunctions,
  'shotgun-surgery': detectShotgunSurgery,
  'divergent-change': detectDivergentChange,
  'change-coupling': detectChangeCoupling,
  'unstable-dependency': detectUnstableDependencies,
  'high-churn-shared-module': detectHighChurnSharedModules,
  'scattered-error-handling': detectScatteredErrorHandling,
  'duplicated-business-rule': detectDuplicatedBusinessRules,
  'growing-state-machine': detectGrowingStateMachines,
  'coordinator-absorbing-responsibilities': detectCoordinatorAbsorption,
  'cross-component-responsibility-spread': detectResponsibilitySpread,
}

function sortFindings(findings: readonly ArchitectureRiskFinding[]): ArchitectureRiskFinding[] {
  return [...findings].sort((left, right) => {
    const byKind = (KIND_INDEX.get(left.kind) ?? 0) - (KIND_INDEX.get(right.kind) ?? 0)
    if (byKind !== 0) return byKind
    return compareText(left.detectionObject, right.detectionObject)
  })
}

function dedupePrevious(
  findings: readonly ArchitectureRiskFinding[],
): readonly ArchitectureRiskFinding[] {
  const byId = new Map<string, ArchitectureRiskFinding>()
  for (const finding of findings) {
    const existing = byId.get(finding.id)
    if (existing === undefined || (existing.status === 'resolved' && finding.status !== 'resolved'))
      byId.set(finding.id, finding)
  }
  return [...byId.values()]
}

function applyLifecycle(
  current: readonly ArchitectureRiskFinding[],
  previousInput: readonly ArchitectureRiskFinding[],
  evaluatedKinds: ReadonlySet<ArchitectureRiskKind>,
  observedAt: string,
): LifecycleResult {
  const previous = dedupePrevious(previousInput)
  const previousById = new Map(previous.map((finding) => [finding.id, finding] as const))
  const currentIds = new Set(current.map((finding) => finding.id))
  const matched = new Set<string>()
  const findings: ArchitectureRiskFinding[] = current.map((candidate) => {
    const prior = previousById.get(candidate.id)
    if (prior === undefined) return candidate
    matched.add(prior.id)
    if (prior.status === 'resolved') {
      return {
        ...candidate,
        status: 'reappeared',
        firstSeen: prior.firstSeen,
        lastSeen: latestText(candidate.lastSeen, prior.lastSeen),
        observedAt,
        sustainedCommitCount: 1,
      }
    }
    return {
      ...candidate,
      status: 'persisting',
      firstSeen: prior.firstSeen,
      lastSeen: latestText(candidate.lastSeen, prior.lastSeen),
      observedAt,
      sustainedCommitCount: prior.sustainedCommitCount + 1,
    }
  })
  const resolved: ArchitectureRiskFinding[] = []
  const unobserved: ArchitectureRiskFinding[] = []
  let newlyResolved = 0
  for (const prior of previous) {
    if (!evaluatedKinds.has(prior.kind)) {
      unobserved.push(prior)
      continue
    }
    if (prior.status === 'resolved') {
      if (!currentIds.has(prior.id)) resolved.push({ ...prior, observedAt })
      continue
    }
    if (!matched.has(prior.id) && !currentIds.has(prior.id)) {
      newlyResolved += 1
      resolved.push({ ...prior, status: 'resolved', observedAt })
    }
  }
  return {
    findings: sortFindings(findings),
    resolved: sortFindings(resolved),
    unobserved: sortFindings(unobserved),
    newlyResolved,
  }
}

function sortExclusions(exclusions: readonly RiskExclusion[]): RiskExclusion[] {
  return [...exclusions].sort((left, right) => {
    const byKind = (KIND_INDEX.get(left.kind) ?? 0) - (KIND_INDEX.get(right.kind) ?? 0)
    if (byKind !== 0) return byKind
    const byObject = compareText(left.object, right.object)
    if (byObject !== 0) return byObject
    return compareText(left.reason, right.reason)
  })
}

/**
 * Detect candidate architecture risks for one observation point.
 *
 * The function is deterministic: input array order does not change the result; findings, resolved
 * findings and exclusions are sorted by the kind catalog order and then by detection object.
 */
function buildAssessments(
  outcomes: readonly DetectionOutcome[],
  lifecycle: LifecycleResult,
): ArchitectureRiskKindAssessment[] {
  return outcomes.map((outcome) => {
    const active = outcome.evaluated
      ? lifecycle.findings.filter((finding) => finding.kind === outcome.kind).length
      : null
    return {
      kind: outcome.kind,
      evaluated: outcome.evaluated,
      active,
      reason: outcome.reason,
    }
  })
}

function buildSummary(
  measured: boolean,
  lifecycle: LifecycleResult,
  evaluatedCount: number,
  totalKinds: number,
): ArchitectureRiskSummary {
  const statusCount = (status: ArchitectureRiskStatus): number | null =>
    measured ? lifecycle.findings.filter((finding) => finding.status === status).length : null
  return {
    active: measured ? lifecycle.findings.length : null,
    new: statusCount('new'),
    persisting: statusCount('persisting'),
    reappeared: statusCount('reappeared'),
    resolved: measured ? lifecycle.resolved.length : null,
    newlyResolved: measured ? lifecycle.newlyResolved : null,
    unobserved: lifecycle.unobserved.length,
    evaluatedKinds: evaluatedCount,
    notEvaluatedKinds: totalKinds - evaluatedCount,
    totalKinds,
  }
}

function buildSample(context: RiskContext): ArchitectureRiskSample {
  const graph = context.graph
  const history = context.history
  return {
    files: context.files.length,
    functions: context.files.reduce(
      (total, file) => total + (file.functions === undefined ? 0 : file.functions.length),
      0,
    ),
    graphNodes: graph === null ? null : graph.nodes.length,
    graphEdges: graph === null ? null : graph.edges.length,
    historyCommits: history === null ? null : history.commits.length,
  }
}

export function detectArchitectureRisks(input: ArchitectureRiskInput): ArchitectureRiskDetection {
  const context = prepareContext(input)
  const outcomes = ARCHITECTURE_RISK_KINDS.map((kind) => DETECTORS[kind](context))
  const current = outcomes.flatMap((outcome) => outcome.findings)
  const evaluatedKinds = new Set(
    outcomes.flatMap((outcome) => (outcome.evaluated ? [outcome.kind] : [])),
  )
  const lifecycle = applyLifecycle(
    current,
    context.previousFindings,
    evaluatedKinds,
    context.observedAt,
  )
  const evaluatedCount = evaluatedKinds.size
  const measured = evaluatedCount > 0
  const history = context.history
  return {
    algorithm: ARCHITECTURE_RISK_ALGORITHM,
    classification: 'candidate-risk',
    observedAt: context.observedAt,
    commit: context.commit,
    window:
      history === null
        ? null
        : {
            from: history.commits.at(0)?.at ?? null,
            to: history.commits.at(-1)?.at ?? null,
          },
    status: measured ? 'measured' : 'insufficient-samples',
    thresholds: context.thresholds,
    thresholdsExperimental: true,
    thresholdSources: ARCHITECTURE_RISK_THRESHOLD_SOURCES,
    findings: lifecycle.findings,
    resolved: lifecycle.resolved,
    unobserved: lifecycle.unobserved,
    assessments: buildAssessments(outcomes, lifecycle),
    exclusions: sortExclusions(outcomes.flatMap((outcome) => outcome.exclusions)),
    sample: buildSample(context),
    summary: buildSummary(measured, lifecycle, evaluatedCount, outcomes.length),
  }
}
