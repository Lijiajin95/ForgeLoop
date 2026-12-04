import { describe, expect, it } from 'vitest'
import {
  decideVerificationReuse,
  type VerificationReuseFacts,
} from '../src/domain/verification-outcome.js'
import { requireValue } from './support/runtime.js'

const current = { requirementVersion: 3, candidateSha256: 'cand-abc' }

function facts(overrides: Partial<VerificationReuseFacts> = {}): VerificationReuseFacts {
  return {
    attempts: 1,
    latest: {
      verdict: 'pass',
      failureKind: '',
      attemptNumber: 1,
      blocking: '',
      reportSha256: 'sha-report',
      requirementVersion: 3,
      candidateSha256: 'cand-abc',
    },
    current,
    verificationMaterialValid: true,
    business: {
      verdict: 'pass',
      verificationSha256: 'sha-report',
      materialValid: true,
    },
    maxAttempts: 5,
    retryableKinds: ['environment_error', 'test_error', 'insufficient_evidence'],
    ...overrides,
  }
}

describe('verification reuse decision', () => {
  it('reuses only when technical and business evidence match the same candidate and report', () => {
    expect(decideVerificationReuse(facts())).toMatchObject({ action: 'reuse' })
  })

  it('does not return complete when business acceptance blocked the same candidate', () => {
    const decision = decideVerificationReuse(
      facts({
        business: { verdict: 'block', verificationSha256: 'sha-report', materialValid: true },
      }),
    )
    expect(decision.action).toBe('failed')
    expect(decision.detail).toContain('业务验收')
  })

  it('requires the legal review path when business acceptance is missing', () => {
    const decision = decideVerificationReuse(facts({ business: null }))
    expect(decision.action).toBe('review')
  })

  it('reviews again when business evidence references an older verification report', () => {
    const decision = decideVerificationReuse(
      facts({ business: { verdict: 'pass', verificationSha256: 'sha-old', materialValid: true } }),
    )
    expect(decision.action).toBe('review')
  })

  it('does not reuse evidence from another requirement version or candidate', () => {
    expect(
      decideVerificationReuse(
        facts({ latest: { ...requireValue(facts().latest), requirementVersion: 2 } }),
      ).action,
    ).toBe('retry')
    expect(
      decideVerificationReuse(
        facts({ latest: { ...requireValue(facts().latest), candidateSha256: 'cand-old' } }),
      ).action,
    ).toBe('retry')
  })

  it('retries a passed technical report whose material is missing, and blocks exhausted failures', () => {
    expect(decideVerificationReuse(facts({ verificationMaterialValid: false })).action).toBe(
      'failed',
    )
    const failed = facts({
      attempts: 3,
      latest: {
        verdict: 'block',
        failureKind: 'environment_error',
        attemptNumber: 3,
        blocking: '环境失败',
        reportSha256: 'sha-report',
        requirementVersion: 3,
        candidateSha256: 'cand-abc',
      },
    })
    expect(decideVerificationReuse(failed).action).toBe('retry')
    expect(decideVerificationReuse({ ...failed, attempts: 5 }).action).toBe('failed')
  })
})
