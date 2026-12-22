import type { DevCandidateFact, DevMetricFacts } from './dev-metrics.js'
import { asRecord } from './json.js'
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
  readonly evidence: VerificationEvidenceMetrics
}

export interface VerificationReportFact {
  readonly attemptId: string
  readonly reqId: string
  readonly planVersion: number
  readonly candidateSha256: string
  readonly attemptNumber: number
  readonly requirementVersion: number
  readonly verdict: 'pass' | 'block'
  readonly failureKind: string
  readonly reportJson: string
  readonly verifiedAt: string
}

export interface VerificationEvidenceMetrics {
  readonly evaluatedRequirements: number
  readonly unreadableReports: number
  readonly attemptsWithReport: number
  readonly identityMismatches: number
  readonly requiredScenarios: number
  readonly requiredScenariosPassed: number
  readonly requiredScenarioRate: number | null
  readonly acceptanceCriteria: number
  readonly acceptanceCovered: number
  readonly acceptanceCoverage: number | null
  readonly positiveCovered: number
  readonly positiveCoverage: number | null
  readonly negativeCovered: number
  readonly negativeCoverage: number | null
  readonly integrityViolations: number
  readonly planChangeReasons: number
  readonly planChangesWithoutReason: number
}

interface ReportEvidence {
  readonly candidateSha256: string | null
  readonly requirementVersion: number | null
  readonly attemptNumber: number | null
  readonly requiredScenarios: number
  readonly requiredScenariosPassed: number
  readonly acceptanceCriteria: number
  readonly acceptanceCovered: number
  readonly positiveCovered: number
  readonly negativeCovered: number
  readonly integrityViolations: number
  readonly changeReason: string
  readonly planDigest: string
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

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string')
}

function records(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    const record = asRecord(item)
    return record === undefined ? [] : [record]
  })
}

function passedScenarioNames(results: readonly Record<string, unknown>[]): Set<string> {
  const names = new Set<string>()
  for (const result of results) {
    if (result['status'] === 'pass' && typeof result['scenario'] === 'string') {
      names.add(result['scenario'])
    }
  }
  return names
}

function checkKinds(checks: readonly Record<string, unknown>[]): {
  positive: boolean
  negative: boolean
} {
  return {
    positive: checks.some((check) => check['expectFailure'] !== true),
    negative: checks.some((check) => check['expectFailure'] === true),
  }
}

function allowedChange(path: string, allowed: readonly string[]): boolean {
  return allowed.some((prefix) =>
    prefix.endsWith('/') ? path.startsWith(prefix) : path === prefix,
  )
}

function changedValidation(report: Record<string, unknown>): {
  readonly violations: number
  readonly changeReason: string
} {
  const integrity = asRecord(report['candidateIntegrity'])
  const changes = stringList(integrity?.['changes'])
  const allowed = stringList(integrity?.['allowedPaths'])
  const plan = asRecord(report['verificationPlan'])
  const reason = plan?.['changeReason']
  return {
    violations: changes.filter((path) => !allowedChange(path, allowed)).length,
    changeReason: typeof reason === 'string' ? reason.trim() : '',
  }
}

function parseReportEvidence(json: string): ReportEvidence | null {
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch {
    return null
  }
  const report = asRecord(raw)
  if (report === undefined) return null
  const plan = asRecord(report['verificationPlan'])
  const plans = records(plan?.['scenarios'])
  const passed = passedScenarioNames(records(report['scenarios']))
  const acceptance = new Set(stringList(report['acceptanceItems']))
  const covered = new Set<string>()
  let required = 0
  let passedCount = 0
  let positive = 0
  let negative = 0
  for (const scenario of plans) {
    if (scenario['required'] !== true) continue
    required += 1
    const name = typeof scenario['scenario'] === 'string' ? scenario['scenario'] : ''
    if (!passed.has(name)) continue
    passedCount += 1
    for (const id of stringList(scenario['acceptanceIds'])) covered.add(id)
    const kinds = checkKinds(records(scenario['checks']))
    if (kinds.positive) positive += 1
    if (kinds.negative) negative += 1
  }
  const validation = changedValidation(report)
  return {
    candidateSha256:
      typeof report['candidateSha256'] === 'string' ? report['candidateSha256'] : null,
    requirementVersion:
      typeof report['requirementVersion'] === 'number' ? report['requirementVersion'] : null,
    attemptNumber: typeof report['attemptNumber'] === 'number' ? report['attemptNumber'] : null,
    requiredScenarios: required,
    requiredScenariosPassed: passedCount,
    acceptanceCriteria: acceptance.size,
    acceptanceCovered: [...acceptance].filter((id) => covered.has(id)).length,
    positiveCovered: positive,
    negativeCovered: negative,
    integrityViolations: validation.violations,
    changeReason: validation.changeReason,
    planDigest: JSON.stringify(plans),
  }
}

function latestAttemptPerRequirement(
  attempts: readonly VerificationReportFact[],
): Map<string, VerificationReportFact> {
  const latest = new Map<string, VerificationReportFact>()
  for (const attempt of attempts) {
    const current = latest.get(attempt.reqId)
    if (current === undefined || attemptOrder(attempt) >= attemptOrder(current)) {
      latest.set(attempt.reqId, attempt)
    }
  }
  return latest
}

function attemptOrder(attempt: VerificationReportFact): number {
  const time = Date.parse(attempt.verifiedAt)
  return (Number.isFinite(time) ? time : 0) * 1000 + attempt.attemptNumber
}

function identityMatches(fact: VerificationReportFact, evidence: ReportEvidence): boolean {
  return (
    evidence.candidateSha256 === fact.candidateSha256 &&
    evidence.requirementVersion === fact.requirementVersion &&
    evidence.attemptNumber === fact.attemptNumber
  )
}

function planChangeCounts(
  attempts: readonly VerificationReportFact[],
  parsed: ReadonlyMap<string, ReportEvidence | null>,
): { readonly withReason: number; readonly withoutReason: number } {
  const byCandidate = new Map<string, VerificationReportFact[]>()
  for (const attempt of attempts) {
    const key = `${attempt.reqId}\u0000${String(attempt.planVersion)}\u0000${attempt.candidateSha256}`
    const list = byCandidate.get(key) ?? []
    list.push(attempt)
    byCandidate.set(key, list)
  }
  let withReason = 0
  let withoutReason = 0
  for (const list of byCandidate.values()) {
    const ordered = [...list].sort((left, right) => left.attemptNumber - right.attemptNumber)
    for (let index = 1; index < ordered.length; index += 1) {
      const before = parsed.get(ordered[index - 1]?.attemptId ?? '')
      const after = parsed.get(ordered[index]?.attemptId ?? '')
      if (
        before === undefined ||
        before === null ||
        after === undefined ||
        after === null ||
        before.planDigest === after.planDigest
      ) {
        continue
      }
      if (after.changeReason === '') withoutReason += 1
      else withReason += 1
    }
  }
  return { withReason, withoutReason }
}

export function computeVerificationEvidence(input: {
  readonly reports: readonly VerificationReportFact[]
  readonly from: Date | null
  readonly to: Date
}): VerificationEvidenceMetrics {
  const attempts = input.reports.filter((attempt) =>
    inWindow(attempt.verifiedAt, input.from, input.to),
  )
  const parsed = new Map<string, ReportEvidence | null>()
  for (const attempt of attempts) {
    parsed.set(attempt.attemptId, parseReportEvidence(attempt.reportJson))
  }
  let attemptsWithReport = 0
  let identityMismatches = 0
  for (const attempt of attempts) {
    const evidence = parsed.get(attempt.attemptId)
    if (evidence === undefined || evidence === null) continue
    attemptsWithReport += 1
    if (!identityMatches(attempt, evidence)) identityMismatches += 1
  }
  const latest = latestAttemptPerRequirement(attempts)
  let evaluatedRequirements = 0
  let unreadableReports = 0
  let requiredScenarios = 0
  let requiredScenariosPassed = 0
  let acceptanceCriteria = 0
  let acceptanceCovered = 0
  let positiveCovered = 0
  let negativeCovered = 0
  let integrityViolations = 0
  for (const attempt of latest.values()) {
    const evidence = parsed.get(attempt.attemptId)
    if (evidence === undefined || evidence === null) {
      unreadableReports += 1
      continue
    }
    evaluatedRequirements += 1
    requiredScenarios += evidence.requiredScenarios
    requiredScenariosPassed += evidence.requiredScenariosPassed
    acceptanceCriteria += evidence.acceptanceCriteria
    acceptanceCovered += evidence.acceptanceCovered
    positiveCovered += evidence.positiveCovered
    negativeCovered += evidence.negativeCovered
    integrityViolations += evidence.integrityViolations
  }
  const changes = planChangeCounts(attempts, parsed)
  return {
    evaluatedRequirements,
    unreadableReports,
    attemptsWithReport,
    identityMismatches,
    requiredScenarios,
    requiredScenariosPassed,
    requiredScenarioRate: rateOf(requiredScenariosPassed, requiredScenarios).rate,
    acceptanceCriteria,
    acceptanceCovered,
    acceptanceCoverage: rateOf(acceptanceCovered, acceptanceCriteria).rate,
    positiveCovered,
    positiveCoverage: rateOf(positiveCovered, requiredScenarios).rate,
    negativeCovered,
    negativeCoverage: rateOf(negativeCovered, requiredScenarios).rate,
    integrityViolations,
    planChangeReasons: changes.withReason,
    planChangesWithoutReason: changes.withoutReason,
  }
}
