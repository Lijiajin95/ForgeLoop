import { it, expect } from 'vitest'
import { resolveRequirementAuthorization } from '../src/domain/authorization.js'
import { autoQueueDecision, type AutoQueueFacts } from '../src/domain/auto-queue.js'
import { GrantLedger } from '../src/domain/counting.js'
import {
  unlimitedWork,
  workLimitOfSeconds,
  workLimitSeconds,
  UNLIMITED_WORK,
} from '../src/domain/budget.js'
const start = '2026-12-01T00:00:00Z'
const facts: AutoQueueFacts = {
  autoAdvance: true,
  status: 'blocked',
  blockedReason: '',
  requirementVersion: 1,
  versionCreatedAt: start,
  terminal: false,
  activeStop: false,
  inFlight: false,
  sideEffectPending: false,
  sessionBusy: false,
  latestFailureStage: null,
  latestFailureAt: '',
  lastActivityAt: null,
  authorized: true,
  planVersion: 3,
  planCurrent: false,
  latestRequest: null,
  retryAttempts: 0,
  lastRetryCreatedAt: 0,
  now: Date.parse('2026-12-02T00:00:00Z'),
}
it('distinguishes zero time from unlimited time and rejects an empty grant history', () => {
  expect(workLimitOfSeconds(-2)).toBe(UNLIMITED_WORK)
  expect(workLimitSeconds(UNLIMITED_WORK)).toBe(-1)
  expect(workLimitOfSeconds(0)).toBe(0)
  expect(workLimitSeconds(12)).toBe(12)
  expect(unlimitedWork(UNLIMITED_WORK)).toBe(true)
  expect(unlimitedWork(0)).toBe(false)
  expect(() => new GrantLedger(0)).toThrow('至少需要一次初始授权')
})
it('does not schedule a retry with an invalid time and never reuses a stale plan', () => {
  expect(autoQueueDecision({ ...facts, now: Number.NaN })).toBeNull()
  expect(autoQueueDecision({ ...facts, versionCreatedAt: 'unknown' })).toBeNull()
  expect(autoQueueDecision(facts)).toMatchObject({ retry: true, planVersion: 0, lastAt: start })
  expect(autoQueueDecision({ ...facts, status: 'specified' })).toMatchObject({
    retry: false,
    planVersion: 0,
  })
  const latestRequest = {
    action: 'analyze',
    state: 'failed',
    detail: '',
    planVersion: 0,
    resolvedAt: '',
  }
  expect(autoQueueDecision({ ...facts, status: 'analysis_pending', latestRequest })).toMatchObject({
    action: 'analyze',
    retry: true,
    lastAt: start,
  })
})
it('explains a failed admission even when no owner approval exists', () => {
  const view = resolveRequirementAuthorization({
    requirementVersion: 1,
    plan: null,
    approval: null,
    admission: {
      admissionId: 'id',
      requirementVersion: 1,
      decision: 'block',
      reason: 'identity unknown',
    },
  })
  expect(view).toMatchObject({
    status: 'missing',
    authorization: null,
    reason: '系统准入未通过：identity unknown',
  })
})
