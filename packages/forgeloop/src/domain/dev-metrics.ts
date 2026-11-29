export const DEV_METRICS_DEFINITION_VERSION = 1

export type DevMetricState = 'measured' | 'no-sample' | 'not-run' | 'stale' | 'incomparable'

export interface DevMetricWindow {
  readonly key: string
  readonly from: string | null
  readonly to: string
}

export interface RatioValue {
  readonly state: DevMetricState
  readonly numerator: number
  readonly denominator: number
  readonly value: number | null
}

export interface QuantileValue {
  readonly state: DevMetricState
  readonly samples: number
  readonly p50Minutes: number | null
  readonly p90Minutes: number | null
}

export interface DevWaitFact {
  readonly reqId: string
  readonly waitedMinutes: number
  readonly blockedReason: string
  readonly status: string
}

export interface DevAdmissionFact {
  readonly reqId: string
  readonly requirementVersion: number
  readonly at: string
}

export interface DevBindingFact {
  readonly reqId: string
  readonly requirementVersion: number
  readonly at: string
}

export interface DevCandidateFact {
  readonly reqId: string
  readonly planVersion: number
  readonly candidateVersion: number
  readonly candidateSha256: string
  readonly requirementVersion: number
  readonly at: string
}

export interface DevCommitFact {
  readonly reqId: string
  readonly planVersion: number
  readonly candidateSha256: string
  readonly at: string
}

export interface DevAttemptFact {
  readonly reqId: string
  readonly requirementVersion: number
  readonly candidateSha256: string
  readonly attemptNumber: number
  readonly verdict: 'pass' | 'block'
  readonly failureKind: string
  readonly at: string
}

export interface DevInterventionFact {
  readonly reqId: string
  readonly startedAt: string
  readonly endedAt: string | null
  readonly actor: string
}

export interface DevRequirementFact {
  readonly reqId: string
  readonly status: string
  readonly blockedReason: string
  readonly createdAt: string
}

export interface DevMetricFacts {
  readonly admissions: readonly DevAdmissionFact[]
  readonly bindings: readonly DevBindingFact[]
  readonly candidates: readonly DevCandidateFact[]
  readonly commits: readonly DevCommitFact[]
  readonly attempts: readonly DevAttemptFact[]
  readonly interventions: readonly DevInterventionFact[]
  readonly requirements: readonly DevRequirementFact[]
}

export interface DevStartupMetric {
  readonly state: DevMetricState
  readonly started: RatioValue
  readonly waits: QuantileValue
  readonly notStarted: readonly DevWaitFact[]
}

export interface DevCommitMetric {
  readonly state: DevMetricState
  readonly completed: RatioValue
  readonly cycle: QuantileValue
  readonly pending: readonly DevWaitFact[]
}

export interface DevFirstPassMetric {
  readonly state: DevMetricState
  readonly passed: RatioValue
  readonly environmentBlocked: number
  readonly noResult: number
}

export interface DevManualMetric {
  readonly state: DevMetricState
  readonly rate: RatioValue
  readonly minutes: number | null
  readonly samples: number
  readonly unknownDuration: number
  readonly requirements: readonly {
    readonly reqId: string
    readonly minutes: number | null
    readonly unknown: boolean
  }[]
}

export interface DevMetricsView {
  readonly definitionVersion: number
  readonly window: DevMetricWindow
  readonly previous: DevMetricsView | null
  readonly startup: DevStartupMetric
  readonly commit: DevCommitMetric
  readonly firstPass: DevFirstPassMetric
  readonly manual: DevManualMetric
}

const MINUTE_MS = 60_000

function timeOf(value: string): number | null {
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

function minutesBetween(from: number, to: number): number {
  return Math.max(0, Math.round(((to - from) / MINUTE_MS) * 10) / 10)
}

export function ratio(
  numerator: number,
  denominator: number,
  emptyState: DevMetricState = 'no-sample',
): RatioValue {
  if (denominator <= 0) {
    return { state: emptyState, numerator: 0, denominator: 0, value: null }
  }
  return {
    state: 'measured',
    numerator,
    denominator,
    value: Math.round((numerator / denominator) * 1000) / 1000,
  }
}

export function quantile(
  values: readonly number[],
  emptyState: DevMetricState = 'no-sample',
): QuantileValue {
  if (values.length === 0) {
    return { state: emptyState, samples: 0, p50Minutes: null, p90Minutes: null }
  }
  const sorted = [...values].sort((left, right) => left - right)
  const pick = (percent: number): number =>
    sorted[
      Math.min(sorted.length - 1, Math.max(0, Math.ceil((percent / 100) * sorted.length) - 1))
    ] ??
    sorted[0] ??
    0
  return {
    state: 'measured',
    samples: sorted.length,
    p50Minutes: pick(50),
    p90Minutes: pick(90),
  }
}

/** 左闭右开，避免相邻窗口把边界事件算两次；`to` 为空表示截至测量点。 */
export function inWindow(at: string, from: string | null, to: string | null): boolean {
  const ms = timeOf(at)
  if (ms === null) return false
  const lower = from === null ? null : timeOf(from)
  const upper = to === null ? null : timeOf(to)
  if (lower !== null && ms < lower) return false
  if (upper !== null && ms >= upper) return false
  return true
}

function firstBy<T>(items: readonly T[], key: (item: T) => number | null): T | null {
  let best: T | null = null
  let bestKey = Number.POSITIVE_INFINITY
  for (const item of items) {
    const value = key(item)
    if (value === null) continue
    if (value < bestKey) {
      best = item
      bestKey = value
    }
  }
  return best
}

function groupKey(reqId: string, requirementVersion: number): string {
  return `${reqId}@${requirementVersion}`
}

function firstPerVersion<T extends { reqId: string; requirementVersion: number; at: string }>(
  items: readonly T[],
): Map<string, T> {
  const map = new Map<string, T>()
  for (const item of items) {
    const key = groupKey(item.reqId, item.requirementVersion)
    const current = map.get(key)
    if (!current || (timeOf(item.at) ?? Infinity) < (timeOf(current.at) ?? Infinity)) {
      map.set(key, item)
    }
  }
  return map
}

function startOutcome(
  admission: DevAdmissionFact,
  binding: DevBindingFact | undefined,
  asOfMs: number,
  requirement: DevRequirementFact | undefined,
): { started: true; minutes: number } | { started: false; pending: DevWaitFact } {
  const admissionMs = timeOf(admission.at)
  const bindingMs = binding ? timeOf(binding.at) : null
  if (admissionMs !== null && bindingMs !== null && bindingMs >= admissionMs) {
    return { started: true, minutes: minutesBetween(admissionMs, bindingMs) }
  }
  return {
    started: false,
    pending: {
      reqId: admission.reqId,
      waitedMinutes: admissionMs === null ? 0 : minutesBetween(admissionMs, asOfMs),
      blockedReason: requirement?.blockedReason || '',
      status: requirement?.status ?? 'unknown',
    },
  }
}

export function computeStartupMetric(input: {
  facts: DevMetricFacts
  from: string | null
  to: string
  asOf: string
}): DevStartupMetric {
  const admissions = firstPerVersion(input.facts.admissions)
  const bindings = firstPerVersion(input.facts.bindings)
  const requirements = new Map(input.facts.requirements.map((item) => [item.reqId, item]))
  const asOfMs = timeOf(input.asOf) ?? 0
  const waits: number[] = []
  const notStarted: DevWaitFact[] = []
  let started = 0
  let inWindowAdmissions = 0
  for (const [key, admission] of admissions) {
    if (!inWindow(admission.at, input.from, input.to)) continue
    inWindowAdmissions += 1
    const outcome = startOutcome(
      admission,
      bindings.get(key),
      asOfMs,
      requirements.get(admission.reqId),
    )
    if (outcome.started) {
      started += 1
      waits.push(outcome.minutes)
    } else {
      notStarted.push(outcome.pending)
    }
  }
  const state: DevMetricState =
    inWindowAdmissions === 0
      ? input.facts.admissions.length === 0
        ? 'not-run'
        : 'no-sample'
      : 'measured'
  return {
    state,
    started: { ...ratio(started, inWindowAdmissions), state },
    waits: { ...quantile(waits), state },
    notStarted: notStarted.sort((left, right) => right.waitedMinutes - left.waitedMinutes),
  }
}

function validCommitOf(input: {
  candidates: readonly DevCandidateFact[]
  commits: readonly DevCommitFact[]
  reqId: string
  requirementVersion: number
  since: string
}): DevCommitFact | null {
  const candidates = input.candidates.filter(
    (candidate) =>
      candidate.reqId === input.reqId && candidate.requirementVersion === input.requirementVersion,
  )
  const commits = input.commits
    .filter((commit) => commit.reqId === input.reqId)
    .filter((commit) => {
      const candidate = candidates.find(
        (item) =>
          item.planVersion === commit.planVersion &&
          item.candidateSha256 === commit.candidateSha256,
      )
      if (!candidate) return false
      const commitMs = timeOf(commit.at)
      const candidateMs = timeOf(candidate.at)
      const sinceMs = timeOf(input.since)
      if (commitMs === null || candidateMs === null || sinceMs === null) return false
      if (commitMs < sinceMs || candidateMs > commitMs) return false
      const newer = candidates.filter(
        (item) =>
          item.planVersion === candidate.planVersion &&
          item.candidateVersion > candidate.candidateVersion &&
          (timeOf(item.at) ?? Infinity) <= commitMs,
      )
      return newer.length === 0
    })
    .sort((left, right) => (timeOf(left.at) ?? 0) - (timeOf(right.at) ?? 0))
  return commits[0] ?? null
}

function commitOutcome(input: {
  facts: DevMetricFacts
  binding: DevBindingFact
  asOfMs: number
  requirement: DevRequirementFact | undefined
}): { completed: true; minutes: number } | { completed: false; pending: DevWaitFact } {
  const commit = validCommitOf({
    candidates: input.facts.candidates,
    commits: input.facts.commits,
    reqId: input.binding.reqId,
    requirementVersion: input.binding.requirementVersion,
    since: input.binding.at,
  })
  const bindingMs = timeOf(input.binding.at)
  const commitMs = commit ? timeOf(commit.at) : null
  if (bindingMs !== null && commitMs !== null) {
    return { completed: true, minutes: minutesBetween(bindingMs, commitMs) }
  }
  return {
    completed: false,
    pending: {
      reqId: input.binding.reqId,
      waitedMinutes: bindingMs === null ? 0 : minutesBetween(bindingMs, input.asOfMs),
      blockedReason: input.requirement?.blockedReason || '',
      status: input.requirement?.status ?? 'unknown',
    },
  }
}

export function computeCommitMetric(input: {
  facts: DevMetricFacts
  from: string | null
  to: string
  asOf: string
}): DevCommitMetric {
  const firstBindings = firstPerVersion(input.facts.bindings)
  const requirements = new Map(input.facts.requirements.map((item) => [item.reqId, item]))
  const asOfMs = timeOf(input.asOf) ?? 0
  const cycles: number[] = []
  const pending: DevWaitFact[] = []
  let denominator = 0
  let completed = 0
  for (const [, binding] of firstBindings) {
    if (!inWindow(binding.at, input.from, input.to)) continue
    denominator += 1
    const outcome = commitOutcome({
      facts: input.facts,
      binding,
      asOfMs,
      requirement: requirements.get(binding.reqId),
    })
    if (outcome.completed) {
      completed += 1
      cycles.push(outcome.minutes)
    } else {
      pending.push(outcome.pending)
    }
  }
  const state: DevMetricState =
    denominator === 0 ? (input.facts.bindings.length === 0 ? 'not-run' : 'no-sample') : 'measured'
  return {
    state,
    completed: { ...ratio(completed, denominator), state },
    cycle: { ...quantile(cycles), state },
    pending: pending.sort((left, right) => right.waitedMinutes - left.waitedMinutes),
  }
}

export function computeFirstPassMetric(input: {
  facts: DevMetricFacts
  from: string | null
  to: string
}): DevFirstPassMetric {
  const byVersion = new Map<string, DevAttemptFact[]>()
  for (const attempt of input.facts.attempts) {
    const key = groupKey(attempt.reqId, attempt.requirementVersion)
    const list = byVersion.get(key) ?? []
    list.push(attempt)
    byVersion.set(key, list)
  }
  let pass = 0
  let evaluated = 0
  let environmentBlocked = 0
  for (const [, attempts] of byVersion) {
    const first = firstBy(attempts, (attempt) => {
      const ms = timeOf(attempt.at)
      return ms === null ? null : ms * 1000 + attempt.attemptNumber
    })
    if (!first) continue
    if (!inWindow(first.at, input.from, input.to)) continue
    evaluated += 1
    if (first.verdict === 'pass') pass += 1
    if (first.failureKind === 'environment' || first.failureKind === 'env') {
      environmentBlocked += 1
    }
  }
  const noResult = input.facts.requirements.filter(
    (requirement) =>
      inWindow(requirement.createdAt, input.from, input.to) &&
      !input.facts.attempts.some((attempt) => attempt.reqId === requirement.reqId),
  ).length
  const rate = ratio(pass, evaluated)
  const state: DevMetricState =
    evaluated === 0 ? (input.facts.attempts.length === 0 ? 'not-run' : 'no-sample') : 'measured'
  return {
    state,
    passed: { ...rate, state },
    environmentBlocked,
    noResult,
  }
}

function mergedMinutes(intervals: readonly { start: number; end: number | null }[]): {
  minutes: number
  unknown: boolean
} {
  const known = intervals
    .filter((interval): interval is { start: number; end: number } => interval.end !== null)
    .sort((left, right) => left.start - right.start)
  let total = 0
  let cursor: { start: number; end: number } | null = null
  for (const interval of known) {
    if (!cursor) {
      cursor = { ...interval }
      continue
    }
    if (interval.start <= cursor.end) {
      cursor.end = Math.max(cursor.end, interval.end)
      continue
    }
    total += minutesBetween(cursor.start, cursor.end)
    cursor = { ...interval }
  }
  if (cursor) total += minutesBetween(cursor.start, cursor.end)
  return { minutes: Math.round(total * 10) / 10, unknown: intervals.length > known.length }
}

export function computeManualMetric(input: {
  facts: DevMetricFacts
  from: string | null
  to: string
}): DevManualMetric {
  const inWindowRequirements = input.facts.requirements.filter((requirement) =>
    inWindow(requirement.createdAt, input.from, input.to),
  )
  const interventionsByReq = new Map<string, DevInterventionFact[]>()
  for (const intervention of input.facts.interventions) {
    if (!inWindow(intervention.startedAt, input.from, input.to)) continue
    const list = interventionsByReq.get(intervention.reqId) ?? []
    list.push(intervention)
    interventionsByReq.set(intervention.reqId, list)
  }
  const requirements = inWindowRequirements.map((requirement) => {
    const interventions = interventionsByReq.get(requirement.reqId) ?? []
    if (interventions.length === 0) {
      return { reqId: requirement.reqId, minutes: 0, unknown: false }
    }
    const merged = mergedMinutes(
      interventions.map((intervention) => ({
        start: timeOf(intervention.startedAt) ?? 0,
        end: intervention.endedAt === null ? null : timeOf(intervention.endedAt),
      })),
    )
    return { reqId: requirement.reqId, minutes: merged.minutes, unknown: merged.unknown }
  })
  const involved = requirements.filter((item) => item.minutes !== 0 || item.unknown)
  const totalMinutes = requirements.reduce((sum, item) => sum + item.minutes, 0)
  const unknown = requirements.filter((item) => item.unknown).length
  const rate = ratio(involved.length, requirements.length)
  const state: DevMetricState =
    requirements.length === 0
      ? input.facts.requirements.length === 0
        ? 'not-run'
        : 'no-sample'
      : 'measured'
  return {
    state,
    rate: { ...rate, state },
    minutes: Math.round(totalMinutes * 10) / 10,
    samples: requirements.filter((item) => item.minutes !== 0).length,
    unknownDuration: unknown,
    requirements: requirements.filter((item) => item.minutes !== 0 || item.unknown),
  }
}

export function computeDevMetrics(input: {
  facts: DevMetricFacts
  window: DevMetricWindow
  asOf: string
  previous: { from: string; to: string } | null
}): DevMetricsView {
  const current = {
    definitionVersion: DEV_METRICS_DEFINITION_VERSION,
    window: input.window,
    previous: null,
    startup: computeStartupMetric({
      facts: input.facts,
      ...windowBounds(input.window),
      asOf: input.asOf,
    }),
    commit: computeCommitMetric({
      facts: input.facts,
      ...windowBounds(input.window),
      asOf: input.asOf,
    }),
    firstPass: computeFirstPassMetric({ facts: input.facts, ...windowBounds(input.window) }),
    manual: computeManualMetric({ facts: input.facts, ...windowBounds(input.window) }),
  }
  if (!input.previous) return current
  const previous = computeDevMetrics({
    facts: input.facts,
    window: {
      key: `${input.window.key}-previous`,
      from: input.previous.from,
      to: input.previous.to,
    },
    asOf: input.asOf,
    previous: null,
  })
  return { ...current, previous }
}

function windowBounds(window: DevMetricWindow): { from: string | null; to: string } {
  return { from: window.from, to: window.to }
}

/** 有限窗口的前一同长窗口；`all` 没有默认基准。事件按左闭右开归属，边界只算一次。 */
export function previousWindow(window: {
  from: string | null
  to: string
}): { from: string; to: string } | null {
  if (window.from === null) return null
  const fromMs = timeOf(window.from)
  const toMs = timeOf(window.to)
  if (fromMs === null || toMs === null || toMs <= fromMs) return null
  const span = toMs - fromMs
  return { from: new Date(fromMs - span).toISOString(), to: window.from }
}
