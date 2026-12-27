import { expect, it } from 'vitest'
import { parseStabilitySummary } from '../src/domain/stability.js'
import { planDomainBatches } from '../src/domain/library-coverage.js'
import { parseTaxonomyNodeList } from '../src/domain/library-taxonomy.js'
import { computeVerificationMetrics } from '../src/domain/test-metrics.js'
import { autoQueueDecision } from '../src/domain/auto-queue.js'
import { classifyVerificationFailure } from '../src/domain/verification-failure.js'

const at = '2026-12-02T00:00:00Z'

it('keeps unavailable rates distinct from zero when no stability files ran', () => {
  const empty = {
    files: 0,
    attempts: 0,
    passed: 0,
    failed: 0,
    errors: 0,
    flakyFiles: 0,
    consistentFiles: 0,
    flakyRate: null,
    repeatConsistency: null,
  }
  expect(parseStabilitySummary(empty)).toMatchObject(empty)
  expect(parseStabilitySummary({ ...empty, repeatConsistency: undefined })).toBeNull()
})
it('keeps one unclassified sample and prefers source over other evidence in a capped batch', () => {
  const nodes = parseTaxonomyNodeList([{ id: 'billing', name: 'payment' }])
  const source = { kind: 'source', ref: 'payment.ts', text: 'payment', locator: '2' }
  const note = { kind: 'doc', ref: 'payment.md', text: 'payment', locator: '1' }
  const unknown = { kind: 'doc', ref: 'other.md', text: 'review', locator: '3' }
  expect(
    planDomainBatches([note, source, unknown], nodes, { perBatch: 2, maxBatches: 1 }),
  ).toMatchObject({
    batches: [{ domainId: 'mixed', materials: [unknown, source] }],
    overBudget: { billing: 1 },
  })
})
it('orders distinct failure categories deterministically when their counts are tied', () => {
  const point = {
    at,
    planVersion: 1,
    requirementVersion: 1,
    verdict: 'block' as const,
    attemptNumber: 1,
    candidateSha256: 'draft',
  }
  const attempts = [
    { ...point, reqId: 'r1', failureKind: 'test_error' },
    { ...point, reqId: 'r2', failureKind: 'environment_error' },
  ]
  const report = computeVerificationMetrics({
    from: null,
    to: new Date(at),
    facts: {
      attempts,
      candidates: [],
      commits: [],
      bindings: [],
      admissions: [],
      interventions: [],
      requirements: [],
    },
  })
  expect(report.failureKinds).toEqual([
    { kind: 'environment_error', count: 1 },
    { kind: 'test_error', count: 1 },
  ])
})
it('does not retry a failed deployment intent as a development action', () => {
  const latestRequest = {
    action: 'deploy',
    state: 'failed',
    planVersion: 1,
    resolvedAt: at,
    detail: 'timeout',
  }
  const result = autoQueueDecision({
    autoAdvance: true,
    status: 'specified',
    blockedReason: '',
    requirementVersion: 1,
    versionCreatedAt: at,
    terminal: false,
    activeStop: false,
    inFlight: false,
    sideEffectPending: false,
    sessionBusy: false,
    latestFailureStage: null,
    latestFailureAt: '',
    lastActivityAt: at,
    authorized: true,
    planVersion: 1,
    planCurrent: true,
    latestRequest,
    retryAttempts: 0,
    lastRetryCreatedAt: 0,
    now: Date.parse('2026-12-03T00:00:00Z'),
  })
  expect(result).toBeNull()
})
it('uses launch diagnostics as evidence when the process has no exit code', () => {
  const failed = {
    label: 'receipt',
    argv: ['node', 'receipt.js'],
    exitCode: null,
    timedOut: false,
    aborted: false,
    durationMs: 0,
    output: 'spawn failed',
  }
  expect(classifyVerificationFailure({ blocking: [], commandRuns: [failed] })).toMatchObject({
    kind: 'environment_error',
    evidence: ['receipt: spawn failed'],
    requiresCodeChange: false,
  })
})
