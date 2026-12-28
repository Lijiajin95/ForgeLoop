import type { RiskHistory } from './architecture-risk-history.js'

type HistoryEvent = RiskHistory['events'][number]

export type ArchitectureAlertState = 'new' | 'worsening' | 'reappeared'

export interface ArchitectureAlertChange {
  readonly key: string
  readonly before: number
  readonly after: number
}

export interface ArchitectureAlertItem {
  readonly id: string
  readonly kind: string
  readonly object: string
  readonly state: ArchitectureAlertState
  readonly changes: readonly ArchitectureAlertChange[]
}

export interface ArchitectureAlerts {
  readonly added: number
  readonly worsened: number
  readonly reappeared: number
  readonly resolved: number
  readonly incomparable: number
  readonly items: readonly ArchitectureAlertItem[]
}

type OutcomeState = ArchitectureAlertState | 'resolved' | 'incomparable'

function outcomeStateOf(state: HistoryEvent['state']): OutcomeState | null {
  switch (state) {
    case 'new':
    case 'worsening':
    case 'reappeared':
    case 'resolved':
    case 'incomparable':
      return state
    default:
      return null
  }
}

function priorityOf(state: OutcomeState): number {
  switch (state) {
    case 'reappeared':
      return 0
    case 'worsening':
      return 1
    case 'new':
      return 2
    case 'resolved':
      return 3
    case 'incomparable':
      return 4
  }
}

export function architectureAlerts(history: RiskHistory, commit: string): ArchitectureAlerts {
  const selected = new Map<string, { readonly event: HistoryEvent; readonly state: OutcomeState }>()
  for (const event of history.events) {
    if (event.commit !== commit) continue
    const state = outcomeStateOf(event.state)
    if (state === null) continue
    const existing = selected.get(event.id)
    if (existing === undefined) {
      selected.set(event.id, { event, state })
      continue
    }
    if (priorityOf(state) < priorityOf(existing.state)) selected.set(event.id, { event, state })
  }
  let added = 0
  let worsened = 0
  let reappeared = 0
  let resolved = 0
  let incomparable = 0
  const items: ArchitectureAlertItem[] = []
  for (const { event, state } of selected.values()) {
    if (state === 'resolved') {
      resolved += 1
      continue
    }
    if (state === 'incomparable') {
      incomparable += 1
      continue
    }
    if (state === 'new') added += 1
    else if (state === 'worsening') worsened += 1
    else reappeared += 1
    items.push({
      id: event.id,
      kind: event.kind,
      object: event.object,
      state,
      changes: event.changes.map((change) => ({
        key: change.key,
        before: change.before,
        after: change.after,
      })),
    })
  }
  items.sort(
    (left, right) =>
      priorityOf(left.state) - priorityOf(right.state) || left.id.localeCompare(right.id),
  )
  return { added, worsened, reappeared, resolved, incomparable, items }
}
