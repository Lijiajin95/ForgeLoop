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

type Impacts = ReadonlyMap<string, readonly string[]>

interface PropagationChange {
  readonly path: string
  readonly deleted: boolean
  readonly commitShas: ReadonlySet<string>
  readonly businessCriticality: number | null
}

interface PropagationInput {
  readonly changes: readonly PropagationChange[]
  readonly impacts: Impacts | null
  readonly effectiveCommitCount: number
  readonly topLimit: number
  readonly thresholds: {
    readonly highFrequencyMinChanges: number
    readonly highPropagationMinImpact: number
  }
}

function compareText(left: string, right: string): number {
  return Number(left > right) - Number(left < right)
}

export interface DependentExposure {
  readonly path: string
  readonly dependentCount: number
  readonly modificationFrequency: number
  readonly exposure: number
}

function dependentExposure(
  files: readonly EvolutionPropagationFile[],
  impacts: Impacts,
  limit: number,
  changes: readonly PropagationChange[],
) {
  const deleted = new Set(changes.filter((row) => row.deleted).map((row) => row.path))
  const counts = new Map<string, number>()
  for (const dependencies of impacts.values()) {
    for (const dependency of dependencies) counts.set(dependency, (counts.get(dependency) ?? 0) + 1)
  }
  let total = 0
  const rows = files.map(({ path, modificationFrequency, weight, normalizedWeight }) => {
    const dependentCount = deleted.has(path) ? 0 : (counts.get(path) ?? 0)
    total += normalizedWeight * dependentCount
    return { path, modificationFrequency, dependentCount, exposure: weight * dependentCount }
  })
  rows.sort((a, b) => b.exposure - a.exposure || compareText(a.path, b.path))
  return {
    normalizedDependentExposure: total / (impacts.size - 1),
    topDependents: rows.slice(0, limit),
  }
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

function buildPropagationFile(
  change: PropagationChange,
  context: PropagationInput,
  totalFrequency: number,
): EvolutionPropagationFile {
  const frequency = change.commitShas.size
  const weight = frequency / context.effectiveCommitCount
  const normalizedWeight = frequency / totalFrequency
  let impactedFiles: readonly string[] = []
  let impactedFileCount: number | null = null
  if (context.impacts !== null) {
    if (change.deleted) {
      impactedFileCount = 0
    } else {
      const impacts = context.impacts.get(change.path)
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
    path: change.path,
    modificationFrequency: frequency,
    weight,
    normalizedWeight,
    impactedFileCount,
    exposure: impactedFileCount === null ? null : weight * impactedFileCount,
    highFrequency,
    highImpact,
    highFrequencyHighImpact: highFrequency && highImpact === true,
    commitShas: [...change.commitShas],
    impactedFiles,
    businessCriticality: change.businessCriticality,
  }
}

function propagationAggregates(
  files: readonly EvolutionPropagationFile[],
  moduleCount: number | null,
  effectiveCommitCount: number,
  totalFrequency: number,
) {
  const weightSum = totalFrequency / effectiveCommitCount
  const normalizedWeightSum = files.reduce((sum, file) => sum + file.normalizedWeight, 0)
  let totalExposure = 0
  let weightedAverageImpact = 0
  for (const file of files) {
    if (file.impactedFileCount === null || file.exposure === null) {
      return {
        covered: false,
        weightSum,
        normalizedWeightSum,
        totalExposure: null,
        weightedAverageImpact: null,
        normalizedWeightedPropagationCost: null,
      }
    }
    totalExposure += file.exposure
    weightedAverageImpact += file.normalizedWeight * file.impactedFileCount
  }
  return {
    covered: true,
    weightSum,
    normalizedWeightSum,
    totalExposure,
    weightedAverageImpact,
    normalizedWeightedPropagationCost:
      moduleCount !== null && moduleCount > 1 ? weightedAverageImpact / (moduleCount - 1) : null,
  }
}

export function propagationStatistics(input: PropagationInput) {
  const { changes, impacts, effectiveCommitCount, topLimit } = input
  const totalFrequency = changes.reduce((sum, change) => sum + change.commitShas.size, 0)
  const files = changes
    .map((change) => buildPropagationFile(change, input, totalFrequency))
    .sort(comparePropagationFiles)
    .map((file, index) => ({ ...file, rank: index + 1 }))
  const aggregates = propagationAggregates(
    files,
    impacts?.size ?? null,
    effectiveCommitCount,
    totalFrequency,
  )
  const measured = impacts !== null && aggregates.normalizedWeightedPropagationCost !== null
  return {
    ...aggregates,
    measured,
    files,
    ...(measured
      ? dependentExposure(files, impacts, topLimit, changes)
      : { normalizedDependentExposure: null, topDependents: [] }),
    topExposure: files.filter((file) => file.exposure !== null).slice(0, topLimit),
    topHighFrequencyHighImpact: files
      .filter((file) => file.highFrequency && file.highFrequencyHighImpact)
      .slice(0, topLimit),
  }
}
