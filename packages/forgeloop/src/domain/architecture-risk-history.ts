export interface RiskSample {
  readonly commits?: readonly string[] | undefined
  readonly id: string
  readonly object: string
  readonly kind: string
  readonly status: string
  readonly thresholds: string
  readonly evidence: Readonly<Record<string, unknown>>
  readonly identified: boolean
}

export interface RiskFrame {
  readonly productionChanged?: boolean | undefined
  readonly expiredCommit?: string | undefined
  readonly commit: string
  readonly parent: string | null
  readonly method: string | null
  readonly evaluated: readonly string[]
  readonly samples: readonly RiskSample[]
}

type State =
  | 'observed'
  | 'new'
  | 'persisting'
  | 'worsening'
  | 'improving'
  | 'mixed'
  | 'resolved'
  | 'reappeared'
  | 'unobserved'
  | 'incomparable'
type Change = { key: string; before: number; after: number }
type Event = {
  reason?: string | undefined
  id: string
  object: string
  kind: string
  commit: string
  state: State
  changes: Change[]
}
interface Instance {
  id: string
  object: string
  kind: string
  state: State
  first: string | null
  last: string | null
  leftTruncated: boolean
  rightTruncated: boolean
  activeCommits: number
  recurrences: number
}
export interface RiskHistory {
  counts: Record<Exclude<State, 'persisting'>, number>
  events: Event[]
  instances: Instance[]
  latest: { new: number; resolved: number; reappeared: number }
}

const fields: Readonly<Record<string, readonly string[]>> = {
  'god-module': ['sloc', 'cyclomaticTotal', 'functionCount'],
  'god-function': ['sloc', 'cyclomaticComplexity', 'cognitiveComplexity', 'maxNestingDepth'],
  'hub-like-dependency': ['fanOut', 'fanOutShare'],
  'shotgun-surgery': ['qualifyingCommitCount'],
  'divergent-change': ['changeCount', 'distinctPartners'],
  'change-coupling': ['coChangeCount', 'jaccard'],
  'high-churn-shared-module': ['fanIn', 'changeCount', 'churn'],
  'scattered-error-handling': ['sites'],
  'growing-state-machine': ['lastBranchCount'],
  'coordinator-absorbing-responsibilities': ['lastResponsibilityCount'],
}

function changeOf(prior: RiskSample, current: RiskSample): { state: State; changes: Change[] } {
  const changes: Change[] = []
  for (const key of fields[current.kind] ?? []) {
    const before = prior.evidence[key]
    const after = current.evidence[key]
    if (typeof before === 'number' && typeof after === 'number' && before !== after)
      changes.push({ key, before, after })
  }
  const up = changes.some((change) => change.after > change.before)
  const down = changes.some((change) => change.after < change.before)
  if (up && down) return { state: 'mixed', changes }
  if (up) return { state: 'worsening', changes }
  return { state: down ? 'improving' : 'persisting', changes }
}

function isActive(row: RiskSample) {
  return row.status === 'new' || row.status === 'persisting' || row.status === 'reappeared'
}

function continuity(frame: RiskFrame, previous: RiskFrame | undefined, kind: string) {
  return (
    previous !== undefined &&
    frame.method !== null &&
    frame.parent === previous.commit &&
    frame.method === previous.method &&
    previous.evaluated.includes(kind)
  )
}

function initialState(row: RiskSample, frame: RiskFrame, previous: RiskFrame | undefined): State {
  if (!isActive(row)) return 'incomparable'
  if (!previous) return 'observed'
  if (!continuity(frame, previous, row.kind) || !row.identified || row.status !== 'new')
    return 'incomparable'
  return 'new'
}

function transition(
  row: RiskSample,
  prior: RiskSample,
  instance: Instance,
  continuous: boolean,
): State {
  if (
    !continuous ||
    !row.identified ||
    !prior.identified ||
    !row.thresholds ||
    prior.thresholds !== row.thresholds
  )
    return 'incomparable'
  if (prior.status === 'resolved') {
    if (instance.state !== 'resolved') return 'incomparable'
    return row.status === 'resolved' ? 'resolved' : 'reappeared'
  }
  if (!isActive(prior)) return 'incomparable'
  if (row.status === 'resolved') return 'resolved'
  return 'persisting'
}

function instanceOf(row: RiskSample): Instance {
  return {
    id: row.id,
    object: row.object,
    kind: row.kind,
    state: 'observed',
    first: null,
    last: null,
    activeCommits: 0,
    recurrences: 0,
    leftTruncated: false,
    rightTruncated: false,
  }
}

function updateInstance(instance: Instance, row: RiskSample, frame: RiskFrame, state: State) {
  const active = isActive(row) && state !== 'unobserved'
  if (active) {
    if (instance.first === null) {
      instance.first = frame.commit
      instance.leftTruncated = state !== 'new'
    }
    instance.last = frame.commit
    instance.activeCommits = state === 'incomparable' ? 1 : instance.activeCommits + 1
  } else instance.activeCommits = 0
  instance.rightTruncated = active
  if (state === 'reappeared') instance.recurrences++
  instance.state = state
}

function classify(
  row: RiskSample,
  prior: RiskSample | undefined,
  instance: Instance,
  frames: { current: RiskFrame; previous: RiskFrame | undefined },
): { state: State; changes: Change[] } {
  const { current, previous } = frames
  if (!current.evaluated.includes(row.kind) || row.status === 'unobserved')
    return { state: 'unobserved', changes: [] }
  if (!prior) return { state: initialState(row, current, previous), changes: [] }
  if (!isActive(row) && row.status !== 'resolved') return { state: 'incomparable', changes: [] }
  const state = transition(row, prior, instance, continuity(current, previous, row.kind))
  if (state === 'persisting') return changeOf(prior, row)
  return { state, changes: [] }
}

const rollingKinds = new Set([
  'high-churn-shared-module',
  'divergent-change',
  'change-coupling',
  'shotgun-surgery',
])

function incomparableReason(
  row: RiskSample,
  prior: RiskSample | undefined,
  current: RiskFrame,
  previous: RiskFrame | undefined,
) {
  if (
    previous?.method !== current.method ||
    (prior !== undefined && prior.thresholds !== row.thresholds)
  )
    return 'method-change'
  if (!row.identified || prior?.identified === false) return 'identity-gap'
  return undefined
}

function windowExit(row: RiskSample, prior: RiskSample | undefined, current: RiskFrame) {
  if (!rollingKinds.has(row.kind) || current.expiredCommit === undefined) return undefined
  if (prior?.commits?.includes(current.expiredCommit) !== true) return undefined
  return current.productionChanged === true ? 'mixed-inputs' : 'window-roll'
}

function exitReason(
  state: State,
  row: RiskSample,
  prior: RiskSample | undefined,
  { current, previous }: { current: RiskFrame; previous: RiskFrame | undefined },
) {
  if (state === 'incomparable') return incomparableReason(row, prior, current, previous)
  if (state !== 'resolved') return undefined
  if (current.productionChanged === undefined) return 'unknown'
  return (
    windowExit(row, prior, current) ?? (current.productionChanged ? 'source-change' : 'unknown')
  )
}

function eventChanged(state: State, instance: Instance) {
  if (state === 'persisting') return false
  if (state === 'resolved' || state === 'incomparable' || state === 'unobserved')
    return instance.state !== state
  return true
}

export function riskHistory(frames: readonly RiskFrame[]): RiskHistory {
  const counts = {
    new: 0,
    observed: 0,
    resolved: 0,
    reappeared: 0,
    worsening: 0,
    improving: 0,
    mixed: 0,
    unobserved: 0,
    incomparable: 0,
  }
  const events: Event[] = []
  const instances = new Map<string, Instance>()
  let previous: RiskFrame | undefined
  let prior = new Map<string, RiskSample>()
  let latest = { new: 0, resolved: 0, reappeared: 0 }
  for (const current of frames) {
    latest = { new: 0, resolved: 0, reappeared: 0 }
    const rows = new Map(current.samples.map((row) => [row.id, row]))
    for (const [id, row] of prior) {
      if (!rows.has(id)) rows.set(id, { ...row, status: 'unobserved' })
    }
    for (const [id, row] of rows) {
      const instance = instances.get(id) ?? instanceOf(row)
      const { state, changes } = classify(row, prior.get(id), instance, { current, previous })
      if (state !== 'persisting' && eventChanged(state, instance)) {
        counts[state]++
        if (state === 'new' || state === 'resolved' || state === 'reappeared') latest[state]++
        events.push({
          id,
          kind: row.kind,
          object: row.object,
          state,
          changes,
          reason: exitReason(state, row, prior.get(id), { current, previous }),
          commit: current.commit,
        })
      }
      updateInstance(instance, row, current, state)
      instances.set(id, instance)
    }
    previous = current
    prior = rows
  }
  return { counts, events, instances: [...instances.values()], latest }
}
