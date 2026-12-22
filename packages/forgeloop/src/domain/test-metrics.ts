import type { DevCandidateFact, DevMetricFacts } from './dev-metrics.js'
import { rateOf, type ReliabilityRate } from './reliability.js'

export interface TestMetricsWindow {
  readonly key: string
  readonly from: string | null
  readonly to: string
}

export interface VerificationFailureKind {
  readonly kind: string
  readonly count: number
}

export interface VerificationAttemptMetrics {
  readonly attempts: number
  readonly passed: number
  readonly blocked: number
  readonly passRate: number | null
  readonly requirements: number
  readonly attemptsPerRequirement: number | null
  readonly distinctCandidates: number
  readonly repeatedAttempts: number
  readonly firstAttempt: ReliabilityRate
  readonly firstCandidateSuccess: ReliabilityRate
  readonly repairSuccess: ReliabilityRate
  readonly failureKinds: readonly VerificationFailureKind[]
}

export interface TestMetricsView {
  readonly window: TestMetricsWindow
  readonly verification: VerificationAttemptMetrics
}

function inWindow(at: string, from: Date | null, to: Date): boolean {
  const value = Date.parse(at)
  if (!Number.isFinite(value)) return false
  if (from !== null && value < from.getTime()) return false
  return value <= to.getTime()
}

function firstOf<T>(items: readonly T[], key: (item: T) => number): T | null {
  let best: T | null = null
  let bestKey = Number.POSITIVE_INFINITY
  for (const item of items) {
    const value = key(item)
    if (value < bestKey) {
      best = item
      bestKey = value
    }
  }
  return best
}

type Attempt = DevMetricFacts['attempts'][number]

function groupAttempts(attempts: readonly Attempt[]): Map<string, Attempt[]> {
  const byRequirement = new Map<string, Attempt[]>()
  for (const attempt of attempts) {
    const list = byRequirement.get(attempt.reqId) ?? []
    list.push(attempt)
    byRequirement.set(attempt.reqId, list)
  }
  return byRequirement
}

function firstAttemptPasses(byRequirement: ReadonlyMap<string, Attempt[]>): number {
  let firstPass = 0
  for (const list of byRequirement.values()) {
    const first = firstOf(list, (item) => {
      const time = Date.parse(item.at)
      return (Number.isFinite(time) ? time : 0) * 1000 + item.attemptNumber
    })
    if (first?.verdict === 'pass') firstPass += 1
  }
  return firstPass
}

function firstCandidateSuccesses(input: {
  readonly facts: DevMetricFacts
  readonly from: Date | null
  readonly to: Date
}): { readonly pass: number; readonly total: number } {
  const candidatesByRequirement = new Map<string, DevCandidateFact[]>()
  const candidates = input.facts.candidates.filter((candidate) =>
    inWindow(candidate.at, input.from, input.to),
  )
  for (const candidate of candidates) {
    const list = candidatesByRequirement.get(candidate.reqId) ?? []
    list.push(candidate)
    candidatesByRequirement.set(candidate.reqId, list)
  }
  let firstCandidatePass = 0
  for (const [reqId, list] of candidatesByRequirement) {
    const first = firstOf(list, (item) => item.candidateVersion)
    if (first === null) continue
    const committed = input.facts.commits.some(
      (commit) =>
        commit.reqId === reqId &&
        commit.candidateSha256 === first.candidateSha256 &&
        inWindow(commit.at, null, input.to),
    )
    if (committed) firstCandidatePass += 1
  }
  return { pass: firstCandidatePass, total: candidatesByRequirement.size }
}

function repairSuccesses(
  byRequirement: ReadonlyMap<string, Attempt[]>,
  commits: DevMetricFacts['commits'],
  to: Date,
): { readonly pass: number; readonly total: number } {
  let repairPass = 0
  let total = 0
  for (const [reqId, list] of byRequirement) {
    if (!list.some((attempt) => attempt.verdict === 'block')) continue
    total += 1
    const fixed = commits.some((commit) => commit.reqId === reqId && inWindow(commit.at, null, to))
    if (fixed) repairPass += 1
  }
  return { pass: repairPass, total }
}

function failureKindsOf(attempts: readonly Attempt[]): VerificationFailureKind[] {
  const kinds = new Map<string, number>()
  for (const attempt of attempts) {
    if (attempt.verdict !== 'block') continue
    const kind = attempt.failureKind.trim() === '' ? 'unspecified' : attempt.failureKind
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1)
  }
  return [...kinds.entries()]
    .map(([kind, count]) => ({ kind, count }))
    .sort((left, right) => right.count - left.count || left.kind.localeCompare(right.kind))
}

export function computeVerificationMetrics(input: {
  readonly facts: DevMetricFacts
  readonly from: Date | null
  readonly to: Date
}): VerificationAttemptMetrics {
  const attempts = input.facts.attempts.filter((attempt) =>
    inWindow(attempt.at, input.from, input.to),
  )
  const byRequirement = groupAttempts(attempts)
  const candidateKeys = new Set(
    attempts.map((item) => `${item.reqId}\u0000${item.candidateSha256}`),
  )
  const firstCandidate = firstCandidateSuccesses(input)
  const repair = repairSuccesses(byRequirement, input.facts.commits, input.to)
  const passed = attempts.filter((attempt) => attempt.verdict === 'pass').length
  return {
    attempts: attempts.length,
    passed,
    blocked: attempts.length - passed,
    passRate: rateOf(passed, attempts.length).rate,
    requirements: byRequirement.size,
    attemptsPerRequirement:
      byRequirement.size === 0
        ? null
        : Math.round((attempts.length / byRequirement.size) * 10) / 10,
    distinctCandidates: candidateKeys.size,
    repeatedAttempts: attempts.length - candidateKeys.size,
    firstAttempt: rateOf(firstAttemptPasses(byRequirement), byRequirement.size),
    firstCandidateSuccess: rateOf(firstCandidate.pass, firstCandidate.total),
    repairSuccess: rateOf(repair.pass, repair.total),
    failureKinds: failureKindsOf(attempts),
  }
}
