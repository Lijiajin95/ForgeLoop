import { createHash } from 'node:crypto'
import type { DevCandidateFact, DevMetricFacts } from './dev-metrics.js'
import type { FaultInjectionMetrics } from './fault-injection.js'
import type { DeliveryArchive } from './delivery-archive.js'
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
  readonly firstCandidateVerification: ReliabilityRate
  readonly firstCandidateReview: ReliabilityRate
  readonly firstCandidateDelivery: ReliabilityRate
  readonly finalDeliverySuccess: ReliabilityRate
  readonly repairSuccess: ReliabilityRate
  readonly failureKinds: readonly VerificationFailureKind[]
}

export interface VerificationReviewFact {
  readonly reqId: string
  readonly planVersion: number
  readonly candidateSha256: string
  readonly verdict: 'pass' | 'block'
  readonly reviewedAt: string
}

export interface VerificationDeliveryFact {
  readonly reqId: string
  readonly requirementVersion: number
  readonly candidateSha256: string
  readonly availableAt: string
}

export interface ContainerRun {
  readonly run: string
  readonly recordedAt: string
  readonly exitCode: number
  readonly sourceSha256: string | null
  readonly evidenceSha256: string
}

export interface TestMetricsView {
  readonly containerRuns?: readonly ContainerRun[] | null
  readonly window: TestMetricsWindow
  readonly verification: VerificationAttemptMetrics
  readonly evidence: VerificationEvidenceMetrics
  readonly efficiency: VerificationEfficiencyMetrics
  readonly faultInjection: FaultInjectionMetrics
  readonly deliveryArchive: DeliveryArchive | null
}

export interface VerificationReportFact {
  readonly reviewedAt?: string
  readonly reviewVerdict?: string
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
  readonly preparedStartedAt: string | null
  readonly workspaceSha256: string
  readonly reportSha256: string
  readonly project: string
}

export interface VerificationEvidenceMetrics {
  readonly reviewBlockRate?: {
    readonly pass: number
    readonly total: number
    readonly rate: number | null
  }
  readonly trace?: readonly {
    readonly reqId: string
    readonly attemptId: string
    readonly candidate: string
    readonly at: string
    readonly verdict: string
    readonly valid: boolean
    readonly review: string | null
    readonly reportSha256: string
    readonly required: number | null
    readonly passed: number | null
    readonly failureKind: string
  }[]

  readonly evaluatedRequirements: number
  readonly requirementsToEvaluate?: number
  readonly unreadableReports: number
  readonly attemptsWithReport: number
  readonly identityMismatches: number
  readonly identityMismatchFields: readonly VerificationIdentityMismatch[]
  readonly identityIncomplete: number
  readonly missingReports: number
  readonly missingReportDigests?: number
  readonly reportHashMismatches: number
  readonly legacyReports: number
  readonly validReports: number
  readonly invalidReports: number
  readonly invalidLatestReports: number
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

export interface VerificationIdentityMismatch {
  readonly field: string
  readonly count: number
}

export interface VerificationEfficiencyMetrics {
  readonly attempts: number
  readonly attemptsWithCommandStats: number
  readonly commandRecords: number
  readonly commandsExecuted: number
  readonly commandsReused: number
  readonly commandReuseRate: number | null
  readonly executedDurationMs: number
  readonly reusedOriginalDurationMs: number
  readonly wallClockSamples: number
  readonly wallClockP50Ms: number | null
  readonly wallClockP95Ms: number | null
  readonly reuseViolations: number
}

interface ReportEvidence {
  readonly candidateSha256: string | null
  readonly requirementVersion: number | null
  readonly attemptNumber: number | null
  readonly reqId: string | null
  readonly planVersion: number | null
  readonly attemptId: string | null
  readonly workspaceSha256: string | null
  readonly project: string | null
  readonly materialsSha256: string | null
  readonly requiredScenarios: number
  readonly requiredScenariosPassed: number
  readonly acceptanceCriteria: number
  readonly acceptanceCovered: number
  readonly positiveCovered: number
  readonly negativeCovered: number
  readonly integrityViolations: number
  readonly changeReason: string
  readonly planDigest: string
  readonly commandStats: CommandStats | null
  readonly reuseViolations: number
}

interface CommandStats {
  readonly records: number
  readonly executed: number
  readonly reused: number
  readonly executedDurationMs: number
  readonly reusedOriginalDurationMs: number
}

function inWindow(at: string, from: Date | null, to: Date): boolean {
  const value = Date.parse(at)
  if (!Number.isFinite(value)) return false
  if (from !== null && value < from.getTime()) return false
  return value <= to.getTime()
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

function attemptGroupKey(attempt: Attempt): string {
  return `${attempt.reqId}\u0000${String(attempt.requirementVersion)}`
}

function attemptTimeSort(left: Attempt, right: Attempt): number {
  const leftMs = Date.parse(left.at)
  const rightMs = Date.parse(right.at)
  return (
    leftMs - rightMs ||
    left.attemptNumber - right.attemptNumber ||
    left.candidateSha256.localeCompare(right.candidateSha256)
  )
}

function firstAttemptPasses(
  allAttempts: readonly Attempt[],
  cohort: ReadonlySet<string>,
  to: Date,
): number {
  const ordered = allAttempts
    .filter((attempt) => cohort.has(attemptGroupKey(attempt)) && inWindow(attempt.at, null, to))
    .sort(attemptTimeSort)
  const seen = new Set<string>()
  let firstPass = 0
  for (const attempt of ordered) {
    const key = attemptGroupKey(attempt)
    if (seen.has(key)) continue
    seen.add(key)
    if (attempt.verdict === 'pass') firstPass += 1
  }
  return firstPass
}

function candidateGroupKey(candidate: DevCandidateFact): string {
  return `${candidate.reqId}\u0000${String(candidate.requirementVersion)}`
}

function candidateTimeSort(left: DevCandidateFact, right: DevCandidateFact): number {
  const leftMs = Date.parse(left.at)
  const rightMs = Date.parse(right.at)
  return (
    left.candidateVersion - right.candidateVersion ||
    leftMs - rightMs ||
    left.candidateSha256.localeCompare(right.candidateSha256)
  )
}

interface FirstCandidateOutcomes {
  readonly total: number
  readonly verified: number
  readonly reviewed: number
  readonly committed: number
  readonly delivered: number
}

function firstCandidateOutcomes(input: {
  readonly facts: DevMetricFacts
  readonly reviews?: readonly VerificationReviewFact[]
  readonly deliveries?: readonly VerificationDeliveryFact[]
  readonly from: Date | null
  readonly to: Date
}): FirstCandidateOutcomes {
  const cohort = new Set<string>()
  for (const candidate of input.facts.candidates) {
    if (inWindow(candidate.at, input.from, input.to)) cohort.add(candidateGroupKey(candidate))
  }
  const firstByGroup = new Map<string, DevCandidateFact>()
  const ordered = input.facts.candidates
    .filter(
      (candidate) =>
        cohort.has(candidateGroupKey(candidate)) && inWindow(candidate.at, null, input.to),
    )
    .sort(candidateTimeSort)
  for (const candidate of ordered) {
    const key = candidateGroupKey(candidate)
    if (!firstByGroup.has(key)) firstByGroup.set(key, candidate)
  }
  let verified = 0
  let reviewed = 0
  let committed = 0
  let delivered = 0
  for (const first of firstByGroup.values()) {
    const committedFirst = input.facts.commits.some(
      (commit) =>
        commit.reqId === first.reqId &&
        commit.planVersion === first.planVersion &&
        commit.candidateSha256 === first.candidateSha256 &&
        inWindow(commit.at, null, input.to),
    )
    if (committedFirst) committed += 1
    if (
      input.facts.attempts.some(
        (attempt) =>
          attempt.reqId === first.reqId &&
          attempt.requirementVersion === first.requirementVersion &&
          attempt.candidateSha256 === first.candidateSha256 &&
          attempt.verdict === 'pass' &&
          inWindow(attempt.at, null, input.to),
      )
    ) {
      verified += 1
    }
    if (
      (input.reviews ?? []).some(
        (review) =>
          review.reqId === first.reqId &&
          review.planVersion === first.planVersion &&
          review.candidateSha256 === first.candidateSha256 &&
          review.verdict === 'pass' &&
          inWindow(review.reviewedAt, null, input.to),
      )
    ) {
      reviewed += 1
    }
    if (
      (input.deliveries ?? []).some(
        (delivery) =>
          delivery.reqId === first.reqId &&
          delivery.requirementVersion === first.requirementVersion &&
          delivery.candidateSha256 === first.candidateSha256 &&
          inWindow(delivery.availableAt, null, input.to),
      )
    ) {
      delivered += 1
    }
  }
  return { total: cohort.size, verified, reviewed, committed, delivered }
}

function finalDeliverySuccesses(input: {
  readonly requirements: ReadonlyMap<string, readonly Attempt[]>
  readonly deliveries?: readonly VerificationDeliveryFact[]
  readonly to: Date
}): { readonly pass: number; readonly total: number } {
  let pass = 0
  for (const attempts of input.requirements.values()) {
    const matched = input.deliveries?.some(
      (delivery) =>
        inWindow(delivery.availableAt, null, input.to) &&
        attempts.some(
          (attempt) =>
            attempt.reqId === delivery.reqId &&
            attempt.requirementVersion === delivery.requirementVersion &&
            attempt.candidateSha256 === delivery.candidateSha256 &&
            attempt.verdict === 'pass' &&
            Date.parse(attempt.at) <= Date.parse(delivery.availableAt),
        ),
    )
    if (matched === true) pass += 1
  }
  return { pass, total: input.requirements.size }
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
  readonly reviews?: readonly VerificationReviewFact[]
  readonly deliveries?: readonly VerificationDeliveryFact[]
}): VerificationAttemptMetrics {
  const attempts = input.facts.attempts.filter((attempt) =>
    inWindow(attempt.at, input.from, input.to),
  )
  const byRequirement = groupAttempts(attempts)
  const attemptCohort = new Set(attempts.map(attemptGroupKey))
  const candidateKeys = new Set(
    attempts.map((item) => `${item.reqId}\u0000${item.candidateSha256}`),
  )
  const firstCandidate = firstCandidateOutcomes(input)
  const finalDelivery = finalDeliverySuccesses({
    requirements: byRequirement,
    deliveries: input.deliveries ?? [],
    to: input.to,
  })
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
    firstAttempt: rateOf(
      firstAttemptPasses(input.facts.attempts, attemptCohort, input.to),
      attemptCohort.size,
    ),
    firstCandidateSuccess: rateOf(firstCandidate.committed, firstCandidate.total),
    firstCandidateVerification: rateOf(firstCandidate.verified, firstCandidate.total),
    firstCandidateReview: rateOf(firstCandidate.reviewed, firstCandidate.total),
    firstCandidateDelivery: rateOf(firstCandidate.delivered, firstCandidate.total),
    finalDeliverySuccess: rateOf(finalDelivery.pass, finalDelivery.total),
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

function checkKinds(
  checks: readonly Record<string, unknown>[],
  labels: readonly string[],
  commands: readonly Record<string, unknown>[],
) {
  let positive = false
  let negative = false
  for (const check of checks) {
    const label = check['label']
    if (typeof label !== 'string' || !labels.includes(label)) continue
    const matching = commands.filter((row) => row['label'] === label)
    const command = matching[0]
    if (
      matching.length !== 1 ||
      !command ||
      command['timedOut'] !== false ||
      command['aborted'] !== false
    )
      continue
    const code = command['exitCode']
    if (check['expectFailure'] === true) {
      if (typeof code === 'number' && Number.isInteger(code) && code > 0) negative = true
    } else if (code === 0) positive = true
  }
  return { positive, negative }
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

function nonNegativeNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

function commandStatsOf(report: Record<string, unknown>): CommandStats | null {
  const row = asRecord(report['commandExecution'])
  if (row === undefined || typeof row['records'] !== 'number') return null
  return {
    records: nonNegativeNumber(row['records']),
    executed: nonNegativeNumber(row['executed']),
    reused: nonNegativeNumber(row['reused']),
    executedDurationMs: nonNegativeNumber(row['executedDurationMs']),
    reusedOriginalDurationMs: nonNegativeNumber(row['reusedOriginalDurationMs']),
  }
}

function reuseViolationsOf(report: Record<string, unknown>): number {
  const commands = records(report['commands'])
  const byLabel = new Map<string, Record<string, unknown>>()
  for (const command of commands) {
    if (typeof command['label'] === 'string') byLabel.set(command['label'], command)
  }
  let violations = 0
  for (const command of commands) {
    const from = command['reusedFrom']
    if (typeof from !== 'string' || from === '') continue
    const source = byLabel.get(from)
    const sourceReused =
      source !== undefined &&
      typeof source['reusedFrom'] === 'string' &&
      source['reusedFrom'] !== ''
    if (
      source === undefined ||
      sourceReused ||
      JSON.stringify(source['argv']) !== JSON.stringify(command['argv'])
    ) {
      violations += 1
    }
  }
  return violations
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
  const results = records(report['scenarios'])
  const commands = records(report['commands'])
  const passed = passedScenarioNames(results)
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
    const result = results.find((row) => row['scenario'] === name && row['status'] === 'pass')
    const kinds = checkKinds(
      records(scenario['checks']),
      stringList(result?.['commands']),
      commands,
    )
    if (kinds.positive) positive += 1
    if (kinds.negative) negative += 1
  }
  const validation = changedValidation(report)
  return {
    ...reportIdentityOf(report),
    requiredScenarios: required,
    requiredScenariosPassed: passedCount,
    acceptanceCriteria: acceptance.size,
    acceptanceCovered: [...acceptance].filter((id) => covered.has(id)).length,
    positiveCovered: positive,
    negativeCovered: negative,
    integrityViolations: validation.violations,
    changeReason: validation.changeReason,
    planDigest: JSON.stringify(plans),
    commandStats: commandStatsOf(report),
    reuseViolations: reuseViolationsOf(report),
  }
}

function reportIdentityOf(report: Record<string, unknown>): {
  readonly candidateSha256: string | null
  readonly requirementVersion: number | null
  readonly attemptNumber: number | null
  readonly reqId: string | null
  readonly planVersion: number | null
  readonly attemptId: string | null
  readonly workspaceSha256: string | null
  readonly project: string | null
  readonly materialsSha256: string | null
} {
  const attemptId =
    typeof report['attemptId'] === 'string'
      ? report['attemptId']
      : typeof report['attempt_id'] === 'string'
        ? report['attempt_id']
        : null
  return {
    candidateSha256:
      typeof report['candidateSha256'] === 'string' ? report['candidateSha256'] : null,
    requirementVersion:
      typeof report['requirementVersion'] === 'number' ? report['requirementVersion'] : null,
    attemptNumber: typeof report['attemptNumber'] === 'number' ? report['attemptNumber'] : null,
    reqId: typeof report['reqId'] === 'string' ? report['reqId'] : null,
    planVersion: typeof report['planVersion'] === 'number' ? report['planVersion'] : null,
    attemptId,
    workspaceSha256:
      typeof report['workspaceSha256'] === 'string' ? report['workspaceSha256'] : null,
    project: typeof report['project'] === 'string' ? report['project'] : null,
    materialsSha256:
      typeof report['verificationMaterialsSha256'] === 'string'
        ? report['verificationMaterialsSha256']
        : null,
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
  return Date.parse(attempt.verifiedAt) * 1000 + attempt.attemptNumber
}

interface IdentityCheck {
  readonly mismatches: readonly string[]
  readonly missing: readonly string[]
}

interface EvidenceCheck extends IdentityCheck {
  readonly digest: 'missing' | 'mismatch' | 'verified'
  readonly legacy: boolean
  readonly accepted: boolean
}

function identityCheck(fact: VerificationReportFact, evidence: ReportEvidence): IdentityCheck {
  const mismatches: string[] = []
  const missing: string[] = []
  const pairs: readonly (readonly [string, string | number | null, string | number])[] = [
    ['reqId', evidence.reqId, fact.reqId],
    ['planVersion', evidence.planVersion, fact.planVersion],
    ['requirementVersion', evidence.requirementVersion, fact.requirementVersion],
    ['candidateSha256', evidence.candidateSha256, fact.candidateSha256],
    ['attemptNumber', evidence.attemptNumber, fact.attemptNumber],
    ['workspaceSha256', evidence.workspaceSha256, fact.workspaceSha256],
  ]
  for (const [field, actual, expected] of pairs) {
    if (actual === null || actual === '') {
      missing.push(field)
      continue
    }
    if (actual !== expected) mismatches.push(field)
  }
  if (evidence.attemptId !== null && evidence.attemptId !== fact.attemptId) {
    mismatches.push('attemptId')
  }
  if (evidence.project !== null && fact.project !== '' && evidence.project !== fact.project) {
    mismatches.push('project')
  }
  if (
    evidence.materialsSha256 !== null &&
    evidence.materialsSha256 !== '' &&
    !/^[0-9a-f]{64}$/i.test(evidence.materialsSha256)
  ) {
    mismatches.push('verificationMaterialsSha256')
  }
  return { mismatches, missing }
}

function evidenceCheck(fact: VerificationReportFact, evidence: ReportEvidence): EvidenceCheck {
  const identity = identityCheck(fact, evidence)
  const digest = reportDigestStatus(fact)
  const identityMatches = identity.mismatches.length === 0 && identity.missing.length === 0
  return {
    ...identity,
    digest,
    legacy:
      identityMatches &&
      digest !== 'mismatch' &&
      (evidence.attemptId === null || digest === 'missing'),
    accepted: identityMatches && digest === 'verified',
  }
}

function reportDigestStatus(fact: VerificationReportFact): EvidenceCheck['digest'] {
  if (fact.reportSha256.trim() === '') return 'missing'
  return createHash('sha256').update(fact.reportJson).digest('hex') === fact.reportSha256
    ? 'verified'
    : 'mismatch'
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
    let previous: ReportEvidence | null | undefined
    for (const attempt of ordered) {
      const before = previous
      const evidence = parsed.get(attempt.attemptId)
      const after = evidence && evidenceAccepted(attempt, evidence) ? evidence : null
      previous = after
      if (!before || !after || before.planDigest === after.planDigest) continue
      if (after.changeReason === '') withoutReason += 1
      else withReason += 1
    }
  }
  return { withReason, withoutReason }
}

function reviewedOutcome(attempt: VerificationReportFact, to: Date) {
  if (
    attempt.verdict !== 'pass' ||
    attempt.reviewedAt === undefined ||
    attempt.reviewedAt === '' ||
    !attempt.reportSha256
  )
    return null
  if (!inWindow(attempt.reviewedAt, new Date(attempt.verifiedAt), to)) return null
  const verdict = attempt.reviewVerdict
  return verdict === 'block' || verdict === 'pass' ? verdict : null
}

function verificationTrace(
  attempts: readonly VerificationReportFact[],
  parsed: ReadonlyMap<string, ReportEvidence | null>,
  to: Date,
) {
  let reviewed = 0
  let blocked = 0
  const trace = [...attempts]
    .sort((a, b) => attemptOrder(b) - attemptOrder(a))
    .map((attempt) => {
      const evidence = parsed.get(attempt.attemptId)
      const valid = !!evidence && evidenceAccepted(attempt, evidence)
      const review = valid ? reviewedOutcome(attempt, to) : null
      if (review !== null) reviewed++
      if (review === 'block') blocked++
      return {
        reqId: attempt.reqId,
        attemptId: attempt.attemptId,
        candidate: attempt.candidateSha256,
        at: attempt.verifiedAt,
        verdict: attempt.verdict,
        valid,
        review,
        reportSha256: attempt.reportSha256,
        required: valid ? evidence.requiredScenarios : null,
        passed: valid ? evidence.requiredScenariosPassed : null,
        failureKind: attempt.failureKind,
      }
    })
  return { trace: trace.slice(0, 50), reviewBlockRate: rateOf(blocked, reviewed) }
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
  const { missingReportDigests, ...summary } = evidenceValidationSummary(attempts, parsed)
  const coverage = latestEvidenceCoverage(attempts, parsed)
  const changes = planChangeCounts(attempts, parsed)
  const requiredScenarios = coverage.requiredScenarios
  const coverageRate = (pass: number, total: number): number | null =>
    coverage.invalidLatestReports === 0 ? rateOf(pass, total).rate : null
  return {
    ...summary,
    ...(attempts.length > 0
      ? {
          ...verificationTrace(attempts, parsed, input.to),
          requirementsToEvaluate: coverage.evaluatedRequirements + coverage.invalidLatestReports,
          missingReportDigests,
        }
      : {}),
    evaluatedRequirements: coverage.evaluatedRequirements,
    unreadableReports: coverage.unreadableReports,
    invalidLatestReports: coverage.invalidLatestReports,
    requiredScenarios,
    requiredScenariosPassed: coverage.requiredScenariosPassed,
    requiredScenarioRate: coverageRate(coverage.requiredScenariosPassed, requiredScenarios),
    acceptanceCriteria: coverage.acceptanceCriteria,
    acceptanceCovered: coverage.acceptanceCovered,
    acceptanceCoverage: coverageRate(coverage.acceptanceCovered, coverage.acceptanceCriteria),
    positiveCovered: coverage.positiveCovered,
    positiveCoverage: coverageRate(coverage.positiveCovered, requiredScenarios),
    negativeCovered: coverage.negativeCovered,
    negativeCoverage: coverageRate(coverage.negativeCovered, requiredScenarios),
    integrityViolations: coverage.integrityViolations,
    planChangeReasons: changes.withReason,
    planChangesWithoutReason: changes.withoutReason,
  }
}

interface EvidenceValidationSummary {
  readonly attemptsWithReport: number
  readonly identityMismatches: number
  readonly identityMismatchFields: readonly VerificationIdentityMismatch[]
  readonly identityIncomplete: number
  readonly missingReports: number
  readonly missingReportDigests: number
  readonly reportHashMismatches: number
  readonly legacyReports: number
  readonly validReports: number
  readonly invalidReports: number
}

function evidenceAccepted(attempt: VerificationReportFact, evidence: ReportEvidence): boolean {
  return evidenceCheck(attempt, evidence).accepted
}

function evidenceValidationSummary(
  attempts: readonly VerificationReportFact[],
  parsed: ReadonlyMap<string, ReportEvidence | null>,
): EvidenceValidationSummary {
  let attemptsWithReport = 0
  let identityMismatches = 0
  let identityIncomplete = 0
  let missingReportDigests = 0
  let reportHashMismatches = 0
  let legacyReports = 0
  let validReports = 0
  const mismatchCounts = new Map<string, number>()
  for (const attempt of attempts) {
    const evidence = parsed.get(attempt.attemptId)
    if (evidence === undefined || evidence === null) continue
    attemptsWithReport += 1
    const check = evidenceCheck(attempt, evidence)
    if (check.mismatches.length > 0) identityMismatches += 1
    for (const field of check.mismatches) {
      mismatchCounts.set(field, (mismatchCounts.get(field) ?? 0) + 1)
    }
    if (check.missing.length > 0) identityIncomplete += 1
    if (check.digest === 'missing') missingReportDigests += 1
    if (check.digest === 'mismatch') reportHashMismatches += 1
    if (check.legacy) legacyReports += 1
    if (check.accepted) validReports += 1
  }
  return {
    attemptsWithReport,
    identityMismatches,
    identityMismatchFields: [...mismatchCounts.entries()]
      .map(([field, count]) => ({ field, count }))
      .sort((left, right) => right.count - left.count || left.field.localeCompare(right.field)),
    identityIncomplete,
    missingReports: attempts.filter((attempt) => attempt.reportJson.trim() === '').length,
    missingReportDigests,
    reportHashMismatches,
    legacyReports,
    validReports,
    invalidReports: attempts.length - validReports,
  }
}

interface LatestEvidenceCoverage {
  evaluatedRequirements: number
  unreadableReports: number
  invalidLatestReports: number
  requiredScenarios: number
  requiredScenariosPassed: number
  acceptanceCriteria: number
  acceptanceCovered: number
  positiveCovered: number
  negativeCovered: number
  integrityViolations: number
}

function latestEvidenceCoverage(
  attempts: readonly VerificationReportFact[],
  parsed: ReadonlyMap<string, ReportEvidence | null>,
): LatestEvidenceCoverage {
  const coverage: LatestEvidenceCoverage = {
    evaluatedRequirements: 0,
    unreadableReports: 0,
    invalidLatestReports: 0,
    requiredScenarios: 0,
    requiredScenariosPassed: 0,
    acceptanceCriteria: 0,
    acceptanceCovered: 0,
    positiveCovered: 0,
    negativeCovered: 0,
    integrityViolations: 0,
  }
  for (const attempt of latestAttemptPerRequirement(attempts).values()) {
    const evidence = parsed.get(attempt.attemptId)
    if (evidence === undefined || evidence === null) {
      coverage.invalidLatestReports += 1
      if (attempt.reportJson.trim() !== '') coverage.unreadableReports += 1
      continue
    }
    if (!evidenceAccepted(attempt, evidence)) {
      coverage.invalidLatestReports += 1
      continue
    }
    coverage.evaluatedRequirements += 1
    coverage.requiredScenarios += evidence.requiredScenarios
    coverage.requiredScenariosPassed += evidence.requiredScenariosPassed
    coverage.acceptanceCriteria += evidence.acceptanceCriteria
    coverage.acceptanceCovered += evidence.acceptanceCovered
    coverage.positiveCovered += evidence.positiveCovered
    coverage.negativeCovered += evidence.negativeCovered
    coverage.integrityViolations += evidence.integrityViolations
  }
  return coverage
}

function percentile(values: readonly number[], fraction: number): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((left, right) => left - right)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))
  return Math.round(sorted[index] ?? 0)
}

export function computeVerificationEfficiency(input: {
  readonly reports: readonly VerificationReportFact[]
  readonly from: Date | null
  readonly to: Date
}): VerificationEfficiencyMetrics {
  const attempts = input.reports.filter((attempt) =>
    inWindow(attempt.verifiedAt, input.from, input.to),
  )
  let attemptsWithCommandStats = 0
  let commandRecords = 0
  let commandsExecuted = 0
  let commandsReused = 0
  let executedDurationMs = 0
  let reusedOriginalDurationMs = 0
  let reuseViolations = 0
  const wallClocks: number[] = []
  for (const attempt of attempts) {
    const evidence = parseReportEvidence(attempt.reportJson)
    if (evidence !== null && evidenceAccepted(attempt, evidence)) {
      reuseViolations += evidence.reuseViolations
      if (evidence.commandStats !== null) {
        attemptsWithCommandStats += 1
        commandRecords += evidence.commandStats.records
        commandsExecuted += evidence.commandStats.executed
        commandsReused += evidence.commandStats.reused
        executedDurationMs += evidence.commandStats.executedDurationMs
        reusedOriginalDurationMs += evidence.commandStats.reusedOriginalDurationMs
      }
    }
    if (attempt.preparedStartedAt !== null && attempt.preparedStartedAt !== '') {
      const start = Date.parse(attempt.preparedStartedAt)
      const end = Date.parse(attempt.verifiedAt)
      if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
        wallClocks.push(end - start)
      }
    }
  }
  return {
    attempts: attempts.length,
    attemptsWithCommandStats,
    commandRecords,
    commandsExecuted,
    commandsReused,
    commandReuseRate: rateOf(commandsReused, commandRecords).rate,
    executedDurationMs,
    reusedOriginalDurationMs,
    wallClockSamples: wallClocks.length,
    wallClockP50Ms: percentile(wallClocks, 0.5),
    wallClockP95Ms: percentile(wallClocks, 0.95),
    reuseViolations,
  }
}
