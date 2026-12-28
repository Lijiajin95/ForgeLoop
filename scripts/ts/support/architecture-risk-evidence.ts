import type { FileSignals } from './architecture-risk-signals.ts'
import type {
  ArchitectureRiskInput,
  RiskErrorHandlingInput,
  RiskDuplicateRuleInput,
  RiskDuplicateRuleLocation,
  RiskResponsibilitySpreadInput,
  RiskCoordinatorInput,
  RiskStateMachineInput,
} from '../../../packages/forgeloop/src/domain/architecture-risks.ts'
import type {
  SemanticMappingSets,
  SemanticMappingRecord,
} from '../../../packages/forgeloop/src/domain/architecture-semantic-mapping.ts'

type Snapshot = {
  readonly signals: readonly FileSignals[] | null
  readonly committedAt: string
  readonly sha: string
  readonly parent?: string | null
}
type Inputs = Pick<
  ArchitectureRiskInput,
  'errorHandling' | 'duplicatedRules' | 'stateMachines' | 'coordinators' | 'responsibilitySpreads'
>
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

function addTo(map: Map<string, Set<string>>, key: string, value: string) {
  const members = map.get(key) ?? new Set<string>()
  members.add(value)
  map.set(key, members)
}

function responsibilities(
  records: readonly SemanticMappingRecord[],
  sha: string,
): RiskResponsibilitySpreadInput[] | undefined {
  const components = new Map<string, Set<string>>()
  const paths = new Map<string, Set<string>>()
  for (const { from, to } of records) {
    if (from.kind === 'capability' && to.kind === 'component') addTo(components, from.id, to.id)
    if (from.kind === 'component' && to.kind === 'capability') addTo(components, to.id, from.id)
    if (from.kind === 'component' && (to.kind === 'file' || to.kind === 'symbol'))
      addTo(paths, from.id, to.path)
  }
  const spreads: RiskResponsibilitySpreadInput[] = []
  for (const [responsibility, ids] of components) {
    const observed = [...ids].filter((id) => paths.has(id)).sort()
    if (observed.length !== ids.size) continue
    const files = [...new Set(observed.flatMap((id) => [...(paths.get(id) ?? [])]))].sort()
    spreads.push({ responsibility, components: observed, files, commits: [sha] })
  }
  return spreads.length ? spreads : undefined
}

function duplicateChecks(
  records: readonly SemanticMappingRecord[],
  files: readonly FileSignals[],
  sha: string,
) {
  const lookup = new Map(files.map((file) => [file.path, file]))
  const scopes = new Map<string, Set<string>>()
  const groups = new Map<string, Map<string, RiskDuplicateRuleLocation>>()
  for (const { from, to } of records) {
    if (from.kind !== 'rule' || (to.kind !== 'file' && to.kind !== 'symbol')) continue
    const file = lookup.get(to.path)
    if (!file) continue
    addTo(scopes, from.id, file.path)
    for (const guard of file.guards) {
      if (to.kind === 'symbol' && guard.name !== to.symbol) continue
      const key = from.id + '#' + guard.digest
      const sites = groups.get(key) ?? new Map<string, RiskDuplicateRuleLocation>()
      sites.set(JSON.stringify([file.path, guard.line, guard.name]), {
        file: file.path,
        line: guard.line,
        function: guard.name,
      })
      groups.set(key, sites)
    }
  }
  if (![...scopes.values()].some((members) => members.size >= 2)) return undefined
  const matches: RiskDuplicateRuleInput[] = []
  for (const [rule, sites] of groups) {
    const locations = [...sites.values()]
    if (new Set(locations.map((site) => site.file)).size < 2) continue
    matches.push({
      rule,
      locations,
      similarity: 1,
      evidenceSource: 'declared-rule + identical rejection condition tokens',
      commits: [sha],
    })
  }
  return matches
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
  const active = [...mappings.confirmedFormal, ...mappings.ruleDeclared]
  const duplicatedRules = duplicateChecks(active, files, current.sha)
  const responsibilitySpreads = responsibilities(active, current.sha)
  return {
    errorHandling: errors(files, current.sha),
    stateMachines,
    coordinators,
    ...(duplicatedRules ? { duplicatedRules } : {}),
    ...(responsibilitySpreads ? { responsibilitySpreads } : {}),
  }
}
