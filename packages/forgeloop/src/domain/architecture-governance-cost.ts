export interface CostItem {
  readonly candidates: number
  readonly committed: boolean
  readonly attempts: number
  readonly blockedAttempts: number
  readonly reviewBlocks: number
  readonly executed: number | null
  readonly reused: number | null
  readonly commandMs: number | null
  readonly verification: readonly {
    readonly commands: {
      readonly executed?: number
      readonly reused?: number
      readonly ms: number
    } | null
  }[]
  readonly leadMs: number | null
}

export interface GovernanceCost {
  readonly requirements: number
  readonly delivered: number
  readonly measured: number
  readonly attempts: number
  readonly blocked: number
  readonly reviewBlocks: number
  readonly executed: number | null
  readonly reused: number | null
  readonly commandMs: number | null
  readonly repeatMs: number | null
  readonly medianLeadMs: number | null
  readonly p90LeadMs: number | null
  readonly leadSamples: number
}

function validDuration(value: number | null): value is number {
  return value !== null && Number.isFinite(value) && value >= 0
}

function totalsOf(item: CostItem): {
  readonly executed: number
  readonly reused: number
  readonly commandMs: number
} | null {
  if (
    !validDuration(item.executed) ||
    !validDuration(item.reused) ||
    !validDuration(item.commandMs)
  )
    return null
  return { executed: item.executed, reused: item.reused, commandMs: item.commandMs }
}

function repeatMsOf(item: CostItem): number | null {
  let total = 0
  for (const [index, attempt] of item.verification.entries()) {
    const ms = attempt.commands?.ms ?? null
    if (ms === null || !Number.isFinite(ms) || ms < 0) return null
    if (index > 0) total += ms
  }
  return total
}

function medianOf(sorted: readonly number[]): number | null {
  const count = sorted.length
  if (count === 0) return null
  const middle = Math.floor(count / 2)
  if (count % 2 === 1) {
    return sorted.reduce((selected, value, index) => (index === middle ? value : selected), 0)
  }
  return sorted.reduce(
    (selected, value, index) =>
      index === middle - 1 || index === middle ? selected + value / 2 : selected,
    0,
  )
}

function p90Of(sorted: readonly number[]): number | null {
  const count = sorted.length
  if (count === 0) return null
  const target = Math.ceil((count * 9) / 10) - 1
  return sorted.reduce((selected, value, index) => (index === target ? value : selected), 0)
}

export function governanceCost(items: readonly CostItem[]): GovernanceCost {
  const active = items.filter((item) => item.candidates > 0)
  const leads: number[] = []
  let delivered = 0
  let measured = 0
  let attempts = 0
  let blocked = 0
  let reviewBlocks = 0
  let complete = true
  let executed = 0
  let reused = 0
  let commandMs = 0
  let repeatMs = 0
  for (const item of active) {
    attempts += item.attempts
    blocked += item.blockedAttempts
    reviewBlocks += item.reviewBlocks
    if (item.committed) delivered += 1
    const totals = totalsOf(item)
    if (totals !== null) measured += 1
    const repeat = repeatMsOf(item)
    if (totals === null || repeat === null) {
      complete = false
    } else {
      executed += totals.executed
      reused += totals.reused
      commandMs += totals.commandMs
      repeatMs += repeat
    }
    const lead = item.leadMs
    if (item.committed && validDuration(lead)) leads.push(lead)
  }
  leads.sort((left, right) => left - right)
  return {
    requirements: active.length,
    delivered,
    measured,
    attempts,
    blocked,
    reviewBlocks,
    executed: complete ? executed : null,
    reused: complete ? reused : null,
    commandMs: complete ? commandMs : null,
    repeatMs: complete ? repeatMs : null,
    medianLeadMs: medianOf(leads),
    p90LeadMs: p90Of(leads),
    leadSamples: leads.length,
  }
}
