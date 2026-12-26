import { describe, expect, it } from 'vitest'
import {
  sessionVerificationHistory,
  verificationHistoryOf,
} from '../src/runtime/execution-views.js'
import { Repository } from '../src/records/repository.js'

function isRepository(value: unknown): value is Repository {
  return typeof value === 'object' && value !== null
}

function repositoryOf(overrides: Record<string, unknown> = {}): Repository {
  const members: Record<string, unknown> = {
    verificationsFor: () => [],
    latestTaskPlan: () => null,
    ...overrides,
  }
  if (!isRepository(members)) throw new Error('仓库桩必须是对象')
  return members
}

function recordAt(
  candidateSha256: string,
  planVersion: number,
  verifiedAt: string,
  verdict = 'block',
) {
  return {
    reqId: 'req-1',
    planVersion,
    candidateSha256,
    workspaceSha256: 'sha-workspace',
    verdict,
    reportJson: JSON.stringify({
      verdict,
      summary: verdict === 'block' ? '用例失败' : '全部通过',
      blocking: verdict === 'block' ? ['用例失败'] : [],
      findings: [],
      scenarios: [{ scenario: '筛选', status: verdict === 'block' ? 'fail' : 'pass' }],
    }),
    reportPath: `reports/${candidateSha256}.json`,
    reportSha256: 'sha-report',
    sessionId: 'session-verify',
    verifiedAt,
  }
}

describe('session verification history', () => {
  it('lists one entry per candidate newest first', () => {
    const history = sessionVerificationHistory(
      repositoryOf({
        verificationsFor: () => [
          recordAt('sha-v2', 1, '2026-01-03T00:00:00.000Z', 'pass'),
          recordAt('sha-v1', 1, '2026-01-02T00:00:00.000Z', 'block'),
        ],
      }),
      'req-1',
    )
    expect(history.map((entry) => entry.candidateSha256)).toEqual(['sha-v2', 'sha-v1'])
    expect(history.map((entry) => entry.verdict)).toEqual(['pass', 'block'])
  })

  it('resolves a named candidate instead of always returning the newest', () => {
    const history = sessionVerificationHistory(
      repositoryOf({
        verificationsFor: () => [
          recordAt('sha-v2', 1, '2026-01-03T00:00:00.000Z', 'pass'),
          recordAt('sha-v1', 1, '2026-01-02T00:00:00.000Z', 'block'),
        ],
      }),
      'req-1',
      'sha-v1',
    )
    expect(history).toHaveLength(1)
    expect(history[0]).toMatchObject({ candidateSha256: 'sha-v1', verdict: 'block' })
    expect(history[0]?.blocking).toEqual(['用例失败'])
  })

  it('reports nothing when the requirement has no verification yet', () => {
    expect(sessionVerificationHistory(repositoryOf({}), 'req-1')).toEqual([])
  })

  it('keeps an unparsable report as a verdict without inventing blocking items', () => {
    const history = sessionVerificationHistory(
      repositoryOf({
        verificationsFor: () => [
          {
            ...recordAt('sha-bad', 1, '2026-01-02T00:00:00.000Z', 'block'),
            reportJson: 'not json',
          },
        ],
      }),
      'req-1',
    )
    expect(history[0]).toMatchObject({ verdict: 'block', blocking: [] })
  })
})

it('resolves an exact previous candidate once even after duplicate verification runs', () => {
  const repo = repositoryOf({
    verificationsFor: () => [
      recordAt('new', 2, '2026-01-04T00:00:00Z', 'pass'),
      recordAt('new', 2, '2026-01-03T00:00:00Z', 'block'),
      recordAt('previous-hash', 1, '2026-01-02T00:00:00Z', 'block'),
    ],
  })
  expect(verificationHistoryOf(repo, 'req-1', 'new')).toMatchObject([
    { candidateSha256: 'new', verdict: 'pass' },
  ])
  expect(verificationHistoryOf(repo, 'req-1', 'previous')).toMatchObject([
    { candidateSha256: 'previous-hash', verdict: 'block' },
  ])
  expect(verificationHistoryOf(repo, 'req-1', 'absent')).toEqual([])
})
