export interface DeliveryRunArchive {
  readonly run: string
  readonly main: string
  readonly startedAt: string
  readonly finishedAt: string
  readonly outcome: string
  readonly exitCode: number
  readonly requirements: number
  readonly committed: number
  readonly blocked: number
  readonly candidates: number
  readonly distinctCandidates: number
  readonly attempts: number
  readonly passedAttempts: number
  readonly blockedAttempts: number
  readonly firstAttemptPass: number
  readonly firstCandidateSuccess: number
  readonly selfUpgrade: string
  readonly durationSeconds: number
  readonly evidence: string
  readonly note: string
}

export interface DeliveryArchiveTotals {
  readonly runs: number
  readonly passedRuns: number
  readonly failedRuns: number
  readonly invalidRuns: number
  readonly requirements: number
  readonly committed: number
  readonly blocked: number
  readonly candidates: number
  readonly distinctCandidates: number
  readonly attempts: number
  readonly passedAttempts: number
  readonly blockedAttempts: number
  readonly firstAttemptPass: number
  readonly firstCandidateSuccess: number
  readonly selfUpgradeComplete: number
  readonly selfUpgradePartial: number
  readonly totalDurationSeconds: number
}

export interface DeliveryArchive {
  readonly generatedAt: string
  readonly source: string
  readonly runs: readonly DeliveryRunArchive[]
  readonly totals: DeliveryArchiveTotals
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function countOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

function runOf(item: unknown): DeliveryRunArchive | null {
  if (!isRecord(item)) return null
  const run = textOf(item['run'])
  const main = textOf(item['main'])
  if (run === '' || main === '') return null
  return {
    run,
    main,
    startedAt: textOf(item['startedAt']),
    finishedAt: textOf(item['finishedAt']),
    outcome: textOf(item['outcome']),
    exitCode: countOf(item['exitCode']),
    requirements: countOf(item['requirements']),
    committed: countOf(item['committed']),
    blocked: countOf(item['blocked']),
    candidates: countOf(item['candidates']),
    distinctCandidates: countOf(item['distinctCandidates']),
    attempts: countOf(item['attempts']),
    passedAttempts: countOf(item['passedAttempts']),
    blockedAttempts: countOf(item['blockedAttempts']),
    firstAttemptPass: countOf(item['firstAttemptPass']),
    firstCandidateSuccess: countOf(item['firstCandidateSuccess']),
    selfUpgrade: textOf(item['selfUpgrade']),
    durationSeconds: countOf(item['durationSeconds']),
    evidence: textOf(item['evidence']),
    note: textOf(item['note']),
  }
}

/** 汇总 M1–M4 真实 run 台账（由归档审计整理）；结构不对时返回 null。 */
export function summarizeDeliveryArchive(value: unknown): DeliveryArchive | null {
  if (!isRecord(value) || !Array.isArray(value['runs'])) return null
  const runs: DeliveryRunArchive[] = []
  for (const item of value['runs']) {
    const run = runOf(item)
    if (run === null) return null
    runs.push(run)
  }
  return {
    generatedAt: textOf(value['generatedAt']),
    source: textOf(value['source']),
    runs,
    totals: deliveryTotals(runs),
  }
}

export function deliveryTotals(runs: readonly DeliveryRunArchive[]): DeliveryArchiveTotals {
  let passedRuns = 0
  let failedRuns = 0
  let invalidRuns = 0
  let requirements = 0
  let committed = 0
  let blocked = 0
  let candidates = 0
  let distinctCandidates = 0
  let attempts = 0
  let passedAttempts = 0
  let blockedAttempts = 0
  let firstAttemptPass = 0
  let firstCandidateSuccess = 0
  let selfUpgradeComplete = 0
  let selfUpgradePartial = 0
  let totalDurationSeconds = 0
  for (const run of runs) {
    if (run.outcome === 'pass') passedRuns += 1
    else if (run.outcome === 'invalid') invalidRuns += 1
    else failedRuns += 1
    requirements += run.requirements
    committed += run.committed
    blocked += run.blocked
    candidates += run.candidates
    distinctCandidates += run.distinctCandidates
    attempts += run.attempts
    passedAttempts += run.passedAttempts
    blockedAttempts += run.blockedAttempts
    firstAttemptPass += run.firstAttemptPass
    firstCandidateSuccess += run.firstCandidateSuccess
    if (run.selfUpgrade === 'complete') selfUpgradeComplete += 1
    else if (run.selfUpgrade === 'partial') selfUpgradePartial += 1
    totalDurationSeconds += run.durationSeconds
  }
  return {
    runs: runs.length,
    passedRuns,
    failedRuns,
    invalidRuns,
    requirements,
    committed,
    blocked,
    candidates,
    distinctCandidates,
    attempts,
    passedAttempts,
    blockedAttempts,
    firstAttemptPass,
    firstCandidateSuccess,
    selfUpgradeComplete,
    selfUpgradePartial,
    totalDurationSeconds,
  }
}

export function windowDeliveryArchive(
  archive: DeliveryArchive,
  from: Date | null,
  to: Date,
): DeliveryArchive {
  const runs = archive.runs.filter((run) => {
    const finished = Date.parse(run.finishedAt)
    if (Number.isFinite(finished)) {
      return (from === null || finished >= from.getTime()) && finished <= to.getTime()
    }
    const started = Date.parse(run.startedAt)
    if (Number.isFinite(started)) {
      return (from === null || started >= from.getTime()) && started <= to.getTime()
    }
    return from === null
  })
  return { ...archive, runs, totals: deliveryTotals(runs) }
}
