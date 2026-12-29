import { semanticRiskEvidence } from './architecture-semantic-risk.ts'
import type { FileSignals } from './architecture-risk-signals.ts'
import type {
  ArchitectureRiskInput,
  RiskErrorHandlingInput,
  RiskCoordinatorInput,
  RiskStateMachineInput,
} from '../../../packages/forgeloop/src/domain/architecture-risks.ts'
import type { SemanticMappingSets } from '../../../packages/forgeloop/src/domain/architecture-semantic-mapping.ts'

type Snapshot = {
  readonly signals: readonly FileSignals[] | null
  readonly committedAt: string
  readonly sha: string
  readonly parent?: string | null
}
type Inputs = Pick<
  ArchitectureRiskInput,
  'errorHandling' | 'duplicatedRules' | 'stateMachines' | 'coordinators' | 'responsibilitySpreads'
> & { semanticScope?: ReturnType<typeof semanticRiskEvidence>['semanticScope'] }
type Pair = { file: FileSignals; commit: string; at: string; order?: number }

function errors(files: readonly FileSignals[], sha: string): RiskErrorHandlingInput[] {
  const byConcern = new Map<string, { file: string; name: string; line: number }[]>()
  for (const file of files)
    for (const { name, line, concern } of file.errors) {
      const sites = byConcern.get(concern) ?? []
      sites.push({ name, line, file: file.path })
      byConcern.set(concern, sites)
    }
  return [...byConcern].map(([concern, functions]) => ({
    concern,
    functions,
    files: [...new Set(functions.map((site) => site.file))].sort(),
    sites: functions.length,
    commits: [sha],
  }))
}

function growth(
  samples: Pair[],
  file: FileSignals,
  machines: RiskStateMachineInput[],
  coordinators: RiskCoordinatorInput[],
) {
  for (const machine of file.machines) {
    const observations = samples.flatMap(({ file: source, at, commit, order }) => {
      const reading = source.machines.find((item) => item.name === machine.name)
      return reading
        ? [{ at, commit, branchCount: reading.branches, ...(order === undefined ? {} : { order }) }]
        : []
    })
    machines.push({ machine: file.path + '#' + machine.name, file: file.path, observations })
  }
  if (
    /(?:^|[/-])(?:coordinator|orchestrator|dispatcher|route|router|pipeline|controller|handler)\.[cm]?[jt]sx?$/.test(
      file.path,
    ) &&
    file.actions.length > 0
  )
    coordinators.push({
      coordinator: file.path,
      observations: samples
        .filter((item) => item.file.actions.length > 0)
        .map(({ file: source, at, commit, order }) => ({
          at,
          commit,
          responsibilities: source.actions,
          ...(order === undefined ? {} : { order }),
        })),
    })
}

function priorSnapshot(current: Snapshot, previous: Snapshot | undefined) {
  if (previous === undefined) return undefined
  if (previous.sha === current.sha) return undefined
  if (current.parent === undefined)
    return Date.parse(previous.committedAt) < Date.parse(current.committedAt)
      ? { snapshot: previous, chained: false }
      : undefined
  if (typeof current.parent !== 'string' || current.parent === '') return undefined
  if (current.parent !== previous.sha) return undefined
  return { snapshot: previous, chained: true }
}

export function riskEvidence(
  current: Snapshot,
  previous: Snapshot | undefined,
  mappings: SemanticMappingSets,
): Inputs {
  const files = current.signals
  if (!files) return {}
  const relation = priorSnapshot(current, previous)
  const prior = relation?.snapshot
  const chained = relation?.chained === true
  const originals = new Map(prior?.signals?.map((file) => [file.path, file]))
  const stateMachines: RiskStateMachineInput[] = []
  const coordinators: RiskCoordinatorInput[] = []
  for (const file of files) {
    const samples: Pair[] = []
    const old = originals.get(file.path)
    if (old && prior)
      samples.push({
        file: old,
        at: prior.committedAt,
        commit: prior.sha,
        ...(chained ? { order: 0 } : {}),
      })
    samples.push({
      file,
      at: current.committedAt,
      commit: current.sha,
      ...(chained ? { order: 1 } : {}),
    })
    growth(samples, file, stateMachines, coordinators)
  }
  return {
    errorHandling: errors(files, current.sha),
    stateMachines,
    coordinators,
    ...semanticRiskEvidence(mappings, files, current.sha),
  }
}
