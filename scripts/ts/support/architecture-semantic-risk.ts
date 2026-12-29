import type { FileSignals } from './architecture-risk-signals.ts'
import type {
  RiskDuplicateRuleInput,
  RiskDuplicateRuleLocation,
  RiskResponsibilitySpreadInput,
} from '../../../packages/forgeloop/src/domain/architecture-risks.ts'
import type {
  SemanticMappingRecord,
  SemanticMappingSets,
} from '../../../packages/forgeloop/src/domain/architecture-semantic-mapping.ts'

function addTo(map: Map<string, Set<string>>, key: string, value: string) {
  const members = map.get(key) ?? new Set<string>()
  members.add(value)
  map.set(key, members)
}

function responsibilities(
  records: readonly SemanticMappingRecord[],
  sha: string,
  production: ReadonlySet<string>,
): RiskResponsibilitySpreadInput[] {
  const components = new Map<string, Set<string>>()
  const paths = new Map<string, Set<string>>()
  for (const { from, to } of records) {
    if (from.kind === 'capability' && to.kind === 'component') addTo(components, from.id, to.id)
    if (from.kind === 'component' && to.kind === 'capability') addTo(components, to.id, from.id)
    if (
      from.kind === 'component' &&
      (to.kind === 'file' || to.kind === 'symbol') &&
      production.has(to.path)
    )
      addTo(paths, from.id, to.path)
  }
  const spreads: RiskResponsibilitySpreadInput[] = []
  for (const [responsibility, ids] of components) {
    const observed = [...ids].filter((id) => paths.has(id)).sort()
    if (observed.length !== ids.size) continue
    const files = [...new Set(observed.flatMap((id) => [...(paths.get(id) ?? [])]))].sort()
    spreads.push({ responsibility, components: observed, files, commits: [sha] })
  }
  return spreads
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
    for (const guard of file.guards) {
      if (to.kind === 'symbol' && guard.name !== to.symbol) continue
      addTo(scopes, from.id, file.path)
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
  const totals = new Map<string, number>()
  const matches: RiskDuplicateRuleInput[] = []
  for (const [rule, sites] of groups) {
    const locations = [...sites.values()]
    const id = rule.slice(0, rule.lastIndexOf('#'))
    totals.set(id, (totals.get(id) ?? 0) + locations.length)
    if (new Set(locations.map((site) => site.file)).size < 2) continue
    matches.push({
      rule,
      locations,
      similarity: 1,
      evidenceSource: 'declared-rule + identical rejection condition tokens',
      commits: [sha],
    })
  }
  const rules = [...scopes]
    .filter(([, members]) => members.size >= 2)
    .map(([id, members]) => ({
      id,
      files: [...members].sort(),
      conditions: totals.get(id),
    }))
  return { rules, matches }
}

export function semanticRiskEvidence(
  mappings: SemanticMappingSets,
  files: readonly FileSignals[],
  sha: string,
) {
  const records = [...mappings.confirmedFormal, ...mappings.ruleDeclared]
  const { rules, matches } = duplicateChecks(records, files, sha)
  const spreads = responsibilities(records, sha, new Set(files.map((file) => file.path)))
  const capabilities = spreads.map(({ responsibility, components, files }) => ({
    id: responsibility,
    components,
    files,
  }))
  return {
    semanticScope: { rules, capabilities },
    ...(rules.length ? { duplicatedRules: matches } : {}),
    ...(spreads.length ? { responsibilitySpreads: spreads } : {}),
  }
}
