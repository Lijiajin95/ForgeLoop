function isRecord(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
}

export interface ObservationNode {
  readonly path: string
  readonly layer: string
  readonly dependsOn: readonly string[]
}

export interface CollectedObservation {
  readonly metric: string
  readonly cohort: string
  readonly kind: 'contract' | 'git' | 'workflow'
  readonly values: readonly {
    readonly id: string
    readonly values: Readonly<Record<string, number>>
  }[]
}

interface Component {
  readonly id: string
  readonly files: readonly string[]
  readonly publicFiles: readonly string[]
  readonly capabilities: readonly string[]
}

function texts(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null
  const values: unknown[] = raw
  const names = values.filter(
    (item): item is string => typeof item === 'string' && item.trim() !== '',
  )
  return names.length === values.length && new Set(names).size === names.length ? names : null
}

function componentsOf(raw: unknown, known: ReadonlySet<string>): Component[] {
  if (!Array.isArray(raw) || raw.length === 0) return []
  const claimed = new Set<string>()
  const seen = new Set<string>()
  const result = []
  for (const item of raw) {
    if (!isRecord(item) || typeof item['id'] !== 'string' || seen.has(item['id'])) return []
    const files = texts(item['files'])
    const publicFiles = texts(item['publicFiles'])
    const capabilities = texts(item['capabilities'])
    if (
      files === null ||
      files.length === 0 ||
      !publicFiles ||
      !capabilities ||
      files.some((file) => !known.has(file) || claimed.has(file)) ||
      publicFiles.some((file) => !files.includes(file))
    )
      return []
    seen.add(item['id'])
    for (const file of files) claimed.add(file)
    result.push({ id: item['id'], files, publicFiles, capabilities })
  }
  return result
}

function componentBoundary(nodes: readonly ObservationNode[], components: readonly Component[]) {
  const byPath = new Map(
    components.flatMap((component) => component.files.map((path) => [path, component] as const)),
  )
  return nodes.flatMap(({ path, dependsOn }) => {
    const from = byPath.get(path)
    if (!from) return []
    return dependsOn.flatMap((target) => {
      const to = byPath.get(target)
      if (!to || from.id === to.id) return []
      const isPublic = to.publicFiles.includes(target)
      return [
        {
          id: path + '→' + target,
          values: { privateUses: Number(!isPublic), approved: Number(isPublic), classified: 1 },
        },
      ]
    })
  })
}

function componentCohesion(components: readonly Component[]) {
  const capabilities = new Map<string, number>()
  const distribution = components.flatMap(({ id, capabilities: declared }) => {
    for (const name of declared) capabilities.set(name, (capabilities.get(name) ?? 0) + 1)
    return declared.length === 0
      ? []
      : [{ id: 'component:' + id, values: { capabilitiesPerComponent: declared.length } }]
  })
  return [
    ...distribution,
    ...[...capabilities].map(([name, n]) => ({
      id: 'capability:' + name,
      values: { componentsPerCapability: n },
    })),
  ]
}

function reverseGraph(nodes: readonly ObservationNode[]) {
  const callers = new Map(nodes.map(({ path }): [string, string[]] => [path, []]))
  for (const { path, dependsOn } of nodes) {
    for (const target of dependsOn) callers.get(target)?.push(path)
  }
  return callers
}

function influence(
  seeds: readonly string[],
  reverse: ReadonlyMap<string, readonly string[]>,
): number {
  const reached = new Set(seeds)
  for (const path of reached) for (const caller of reverse.get(path) ?? []) reached.add(caller)
  return reached.size - seeds.length
}

function weightValues(raw: unknown, reverse: ReadonlyMap<string, readonly string[]>) {
  if (!isRecord(raw)) return []
  return Object.entries(raw).flatMap(([path, weight]) => {
    if (
      !reverse.has(path) ||
      typeof weight !== 'number' ||
      !Number.isFinite(weight) ||
      weight < 0 ||
      weight > 1_000_000
    )
      return []
    const unweightedImpact = influence([path], reverse)
    return [{ id: path, values: { unweightedImpact, weightedImpact: weight * unweightedImpact } }]
  })
}

function levelValues(raw: unknown, reverse: ReadonlyMap<string, readonly string[]>) {
  if (!Array.isArray(raw) || reverse.size === 0) return []
  const ids = new Set<string>()
  const used = new Set<string>()
  const values = []
  for (const item of raw) {
    if (
      !isRecord(item) ||
      typeof item['id'] !== 'string' ||
      ids.has(item['id']) ||
      typeof item['terminal'] !== 'boolean'
    )
      return []
    const files = texts(item['files'])
    if (
      files === null ||
      files.length === 0 ||
      files.some((file) => used.has(file) || !reverse.has(file))
    )
      return []
    ids.add(item['id'])
    for (const file of files) used.add(file)
    const share = files.length / reverse.size
    const contribution = item['terminal']
      ? share / Math.max(1, Math.log(files.length) / Math.log(5))
      : share * (1 - influence(files, reverse) / reverse.size)
    values.push({ id: item['id'], values: { contribution } })
  }
  return used.size === reverse.size ? values : []
}

export function declaredArchitectureObservations(
  nodes: readonly ObservationNode[],
  raw: unknown,
): readonly CollectedObservation[] {
  if (!isRecord(raw) || typeof raw['revision'] !== 'string' || raw['revision'].trim() === '')
    return []
  const callers = reverseGraph(nodes)
  const components = componentsOf(raw['components'], new Set(callers.keys()))
  const cohort = '项目登记口径 / ' + raw['revision'].slice(0, 150)
  const definitions: CollectedObservation[] = [
    {
      metric: 'boundary-leaks',
      cohort,
      kind: 'contract',
      values: componentBoundary(nodes, components),
    },
    {
      metric: 'semantic-cohesion',
      cohort,
      kind: 'contract',
      values: componentCohesion(components),
    },
    {
      metric: 'weighted-propagation',
      cohort,
      kind: 'contract',
      values: weightValues(raw['weights'], callers),
    },
    {
      metric: 'decoupling-level',
      cohort,
      kind: 'contract',
      values: levelValues(raw['designModules'], callers),
    },
  ]
  return definitions.filter(({ values }) => values.length > 0)
}

export function declaredPolicyExceptions(
  raw: unknown,
  timestamp: string,
): readonly CollectedObservation[] {
  if (!isRecord(raw) || !Array.isArray(raw['exceptions'])) return []
  const now = Date.parse(timestamp)
  const values = raw['exceptions'].flatMap((entry: unknown) => {
    if (
      !isRecord(entry) ||
      typeof entry['id'] !== 'string' ||
      typeof entry['approvalRef'] !== 'string' ||
      entry['approvalRef'].trim() === ''
    )
      return []
    const approved = date(entry['approvedAt'])
    const expires = date(entry['expiresAt'])
    const closedAt = date(entry['closedAt'])
    if (approved === null || expires === null || approved > now || expires < approved) return []
    const closed = closedAt !== null && approved <= closedAt && closedAt <= now
    return [
      {
        id: entry['id'] + ' / ' + entry['approvalRef'],
        values: {
          open: Number(!closed),
          overdue: Number(!closed && expires < now),
          closed: Number(closed),
        },
      },
    ]
  })
  if (values.length === 0 || new Set(values.map(({ id }) => id)).size !== values.length) return []
  return [
    { metric: 'policy-exceptions', cohort: '版本化例外登记与审批引用', kind: 'contract', values },
  ]
}

function date(raw: unknown): number | null {
  if (typeof raw !== 'string') return null
  const value = Date.parse(raw)
  return Number.isFinite(value) ? value : null
}
