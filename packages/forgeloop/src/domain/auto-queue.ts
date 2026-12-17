import {
  MAX_AUTO_RETRIES,
  autoRetryDelayMs,
  humanBlockedReason,
  retryableFailureStage,
} from './auto-retry.js'
import { classifyFailure } from './failure-classification.js'
import {
  ACTION_ADVANCE,
  ACTION_VERIFY,
  AUTO_ADVANCE_STATUSES,
  AWAITING_CLARIFICATION,
  BLOCKED,
} from './status.js'

export interface AutoQueueRequestFact {
  readonly action: string
  readonly state: string
  readonly detail: string
  readonly resolvedAt: string
  readonly planVersion: number
}

export interface AutoQueueFacts {
  readonly autoAdvance: boolean
  readonly status: string
  readonly blockedReason: string
  readonly requirementVersion: number
  readonly versionCreatedAt: string
  readonly terminal: boolean
  readonly activeStop: boolean
  readonly inFlight: boolean
  readonly sideEffectPending: boolean
  readonly sessionBusy: boolean
  readonly latestFailureStage: string | null
  readonly latestFailureAt: string
  readonly lastActivityAt: string | null
  readonly authorized: boolean
  readonly planVersion: number
  readonly planCurrent: boolean
  readonly latestRequest: AutoQueueRequestFact | null
  readonly retryAttempts: number
  readonly lastRetryCreatedAt: number
  readonly now: number
}

export interface AutoQueueDecision {
  readonly action: string
  readonly planVersion: number
  readonly retry: boolean
  readonly attempt: number
  readonly lastAt: string
}

const TRANSIENT_RETRY_ACTIONS: ReadonlySet<string> = new Set([
  ACTION_ADVANCE,
  ACTION_VERIFY,
  'plan',
  'analyze',
])

export function autoQueueDecision(facts: AutoQueueFacts): AutoQueueDecision | null {
  if (!eligible(facts)) return null
  const intent =
    (facts.status === BLOCKED ? blockedRetry(facts) : null) ??
    transientRetry(facts) ??
    forwardAdvance(facts)
  if (!intent) return null
  if (!intent.retry) return intent
  return dueRetry(facts, intent) ? intent : null
}

function eligible(facts: AutoQueueFacts): boolean {
  if (!facts.autoAdvance) return false
  if (facts.terminal || facts.activeStop || facts.inFlight) return false
  if (facts.status === AWAITING_CLARIFICATION) return false
  if (facts.status === BLOCKED && humanBlockedReason(facts.blockedReason)) return false
  return !facts.sideEffectPending && !facts.sessionBusy
}

function dueRetry(facts: AutoQueueFacts, intent: AutoQueueDecision): boolean {
  if (facts.retryAttempts >= MAX_AUTO_RETRIES) return false
  const base = Math.max(Date.parse(intent.lastAt), facts.lastRetryCreatedAt)
  if (!Number.isFinite(facts.now) || !Number.isFinite(base)) return false
  return facts.now >= base + autoRetryDelayMs(facts.retryAttempts)
}

function blockedRetry(facts: AutoQueueFacts): AutoQueueDecision | null {
  if (!facts.authorized) return null
  if (facts.latestFailureStage !== null && !retryableFailureStage(facts.latestFailureStage)) {
    return null
  }
  const lastAt =
    facts.latestFailureAt !== ''
      ? facts.latestFailureAt
      : facts.lastActivityAt !== null && facts.lastActivityAt !== ''
        ? facts.lastActivityAt
        : facts.versionCreatedAt
  return {
    action: ACTION_ADVANCE,
    planVersion: facts.planCurrent ? facts.planVersion : 0,
    retry: true,
    attempt: facts.retryAttempts + 1,
    lastAt,
  }
}

function transientRetry(facts: AutoQueueFacts): AutoQueueDecision | null {
  const request = facts.latestRequest
  if (!request || request.state !== 'failed') return null
  if (!TRANSIENT_RETRY_ACTIONS.has(request.action)) return null
  // 分析请求幂等且自带调用额度：主控异常（评审未完成等）一律按原动作重排，避免需求永久停住。
  if (request.action !== 'analyze' && classifyFailure(request.detail) !== 'transient') {
    return null
  }
  return {
    action: request.action,
    planVersion: request.planVersion,
    retry: true,
    attempt: facts.retryAttempts + 1,
    lastAt: request.resolvedAt || facts.versionCreatedAt,
  }
}

function forwardAdvance(facts: AutoQueueFacts): AutoQueueDecision | null {
  if (!AUTO_ADVANCE_STATUSES.has(facts.status)) return null
  if (!facts.authorized) return null
  if (facts.latestRequest?.state === 'failed') return null
  return {
    action: ACTION_ADVANCE,
    planVersion: facts.planCurrent ? facts.planVersion : 0,
    retry: false,
    attempt: 0,
    lastAt: '',
  }
}
