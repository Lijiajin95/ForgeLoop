import { describe, expect, it } from 'vitest'
import {
  filterRequirements,
  isTerminalStatus,
  libraryTypes,
  messageOf,
  reliabilityRateTone,
  reliabilityVerdict,
  requirementFocus,
  searchScopeText,
  shortReqId,
  stageActionsFor,
  stageStatuses,
  stringList,
  verificationAnomaly,
  verificationScenarioRows,
} from '../src/client/parts/part-01'

function translate(key: string): string {
  return key
}

describe('client value normalization', () => {
  it('keeps only string entries from arrays', () => {
    expect(stringList(['a', 1, null, undefined, true, 'b', { text: 'c' }])).toEqual(['a', 'b'])
    expect(stringList([])).toEqual([])
  })

  it('returns an empty list for non-array values', () => {
    expect(stringList('a')).toEqual([])
    expect(stringList(null)).toEqual([])
    expect(stringList(undefined)).toEqual([])
    expect(stringList({ 0: 'a', length: 1 })).toEqual([])
  })

  it('extracts error messages and falls back to string conversion', () => {
    expect(messageOf(new Error('boom'))).toBe('boom')
    expect(messageOf(new RangeError('range failed'))).toBe('range failed')
    expect(messageOf('plain failure')).toBe('plain failure')
    expect(messageOf(404)).toBe('404')
    expect(messageOf(null)).toBe('null')
    expect(messageOf(undefined)).toBe('undefined')
    expect(messageOf({ message: 'not an error instance' })).toBe('[object Object]')
  })
})

describe('client terminal status', () => {
  it('treats committed, accepted, rejected and cancelled as terminal', () => {
    for (const status of ['committed', 'accepted', 'rejected', 'cancelled']) {
      expect(isTerminalStatus(status), status).toBe(true)
    }
  })

  it('does not treat in-flight or unknown statuses as terminal', () => {
    for (const status of ['draft', 'specified', 'developing', 'verifying', 'Committed', '']) {
      expect(isTerminalStatus(status), status).toBe(false)
    }
  })
})

describe('client stage action filtering', () => {
  it('keeps stage order instead of incoming action order', () => {
    expect(stageActionsFor(['cancel', 'verify', 'approve'], 'all')).toEqual(['approve', 'verify'])
    expect(stageActionsFor(['plan', 'retry-analysis', 'approve'], 'product')).toEqual([
      'plan',
      'retry-analysis',
    ])
  })

  it('drops actions from other stages and unknown stages', () => {
    expect(stageActionsFor(['plan'], 'development')).toEqual([])
    expect(stageActionsFor(['verify'], 'verification')).toEqual(['verify'])
    expect(stageActionsFor(['plan'], 'no-such-stage')).toEqual([])
    expect(stageActionsFor([], 'all')).toEqual([])
  })
})

describe('client requirement filters', () => {
  const requirements = [
    { reqId: 'draft', status: 'draft' },
    { reqId: 'specified', status: 'specified' },
    { reqId: 'planned', status: 'plan_proposed' },
    { reqId: 'blocked', status: 'blocked' },
    { reqId: 'running', status: 'executing' },
    { reqId: 'done', status: 'committed' },
    { reqId: 'cancelled', status: 'cancelled' },
    { reqId: 'draft-with-issue', status: 'draft' },
  ]
  const issues = [{ reqId: 'draft-with-issue' }, { reqId: 'not-required' }]

  it('keeps active work without drafts or terminal requirements', () => {
    expect(
      filterRequirements(requirements, 'active', issues).map((requirement) => requirement.reqId),
    ).toEqual(['specified', 'planned', 'blocked', 'running'])
  })

  it('includes requirements that have an issue in the attention filter', () => {
    expect(
      filterRequirements(requirements, 'attention', issues).map((requirement) => requirement.reqId),
    ).toEqual(['planned', 'blocked', 'running', 'draft-with-issue'])
  })

  it('selects drafts and returns everything for an unknown filter', () => {
    expect(
      filterRequirements(requirements, 'draft', []).map((requirement) => requirement.reqId),
    ).toEqual(['draft', 'draft-with-issue'])
    expect(filterRequirements(requirements, 'all', [])).toEqual(requirements)
    expect(filterRequirements([], 'active', [])).toEqual([])
  })
})

describe('client search scope copy', () => {
  it('asks for the default board limit and honors an explicit limit', () => {
    const calls: Array<{ key: string; params?: Readonly<Record<string, string | number>> }> = []
    const t = (key: string, params?: Readonly<Record<string, string | number>>): string => {
      calls.push({ key, params })
      return 'scope'
    }
    expect(searchScopeText(t)).toBe('scope')
    expect(calls[0]).toEqual({ key: 'overview.searchScope', params: { limit: 100 } })
    expect(searchScopeText(t, 25)).toBe('scope')
    expect(calls[1]).toEqual({ key: 'overview.searchScope', params: { limit: 25 } })
  })
})

describe('client requirement short ids', () => {
  it('keeps the last segment behind an ellipsis', () => {
    expect(shortReqId('req-20261203120000-a0b4bc')).toBe('…a0b4bc')
    expect(shortReqId('plain')).toBe('plain')
    expect(shortReqId('trailing-')).toBe('…')
    expect(shortReqId('')).toBe('')
  })
})

describe('client library type list', () => {
  it('returns distinct non-empty types in sorted order', () => {
    const entries = [
      { id: 'a', type: 'guide' },
      { id: 'b', type: 'rule' },
      { id: 'c', type: 'guide' },
      { id: 'd', type: '' },
      { id: 'e' },
      { id: 'f', type: 'analysis' },
    ]
    expect(libraryTypes(entries)).toEqual(['analysis', 'guide', 'rule'])
    expect(libraryTypes([])).toEqual([])
  })
})

describe('client reliability rate tone', () => {
  it('marks missing rates as idle before looking at samples', () => {
    expect(reliabilityRateTone({ rate: null, total: 20 }, 90)).toBe('idle')
    expect(reliabilityRateTone({ rate: null, total: null }, 90)).toBe('idle')
  })

  it('treats fewer than five samples as insufficient', () => {
    expect(reliabilityRateTone({ rate: 100, total: 4 }, 90)).toBe('warn')
    expect(reliabilityRateTone({ rate: 100, total: null }, 90)).toBe('warn')
  })

  it('classifies rates against the threshold and its ten point band', () => {
    expect(reliabilityRateTone({ rate: 90, total: 5 }, 90)).toBe('success')
    expect(reliabilityRateTone({ rate: 89.9, total: 5 }, 90)).toBe('warn')
    expect(reliabilityRateTone({ rate: 80, total: 5 }, 90)).toBe('warn')
    expect(reliabilityRateTone({ rate: 79.9, total: 5 }, 90)).toBe('error')
  })
})

describe('client requirement focus', () => {
  it('prefers requeue and retry actions over the status fallback', () => {
    expect(requirementFocus(translate, { status: 'executing', actions: ['requeue'] })).toEqual({
      tone: 'warn',
      text: 'focus.requeue',
    })
    expect(
      requirementFocus(translate, { status: 'analysis_failed', actions: ['retry-analysis'] }),
    ).toEqual({ tone: 'warn', text: 'focus.analyze' })
  })

  it('falls back to status words when no action is available', () => {
    expect(requirementFocus(translate, { status: 'accepted', actions: [] })).toEqual({
      tone: 'success',
      text: 'focus.accepted',
    })
    expect(requirementFocus(translate, { status: 'analysis_failed', actions: [] })).toEqual({
      tone: 'warn',
      text: 'focus.needsInput',
    })
    expect(requirementFocus(translate, { status: 'specified', actions: [] })).toEqual({
      tone: 'idle',
      text: 'focus.running',
    })
  })

  it('hides the focus line for cancelled requirements', () => {
    expect(requirementFocus(translate, { status: 'cancelled', actions: ['cancel'] })).toBeNull()
  })
})

describe('client reliability verdict', () => {
  it('reports missing or invalid snapshots without inventing a verdict', () => {
    expect(reliabilityVerdict(null)).toEqual({ tone: 'idle', code: 'missing' })
    expect(reliabilityVerdict(undefined)).toEqual({ tone: 'idle', code: 'missing' })
    expect(reliabilityVerdict({})).toEqual({ tone: 'idle', code: 'missing' })
    expect(reliabilityVerdict({ snapshot: { availability: 'invalid' } })).toEqual({
      tone: 'error',
      code: 'invalid',
    })
  })

  it('counts every failing gate, test and coverage rule in one verdict', () => {
    expect(
      reliabilityVerdict({
        snapshot: {
          availability: 'fresh',
          gates: [{ status: 'fail' }, { status: 'fail' }, { status: 'pass' }],
          tests: { failed: 3 },
          coverage: { lines: 80, branches: 70, thresholds: { lines: 90, branches: 85 } },
        },
      }),
    ).toEqual({ tone: 'error', code: 'failed', failedGates: 2, failedTests: 3, lowCoverage: 2 })
  })

  it('passes only when gates, tests and coverage are all clean', () => {
    expect(
      reliabilityVerdict({
        snapshot: {
          availability: 'fresh',
          gates: [{ status: 'pass' }],
          tests: { failed: 0 },
          coverage: { lines: 95, thresholds: { lines: 90 } },
        },
      }),
    ).toEqual({ tone: 'success', code: 'pass' })
    expect(reliabilityVerdict({ snapshot: { availability: 'stale', gates: [] } })).toEqual({
      tone: 'warn',
      code: 'stale',
    })
  })
})

describe('client stage statuses', () => {
  it('renders reading and error phases for all three stages', () => {
    const loading = stageStatuses(translate, { status: 'executing' }, [], {
      phase: 'loading',
      data: null,
    })
    expect(loading).toEqual({
      product: { tone: 'idle', label: 'stage.loading' },
      development: { tone: 'idle', label: 'stage.loading' },
      verification: { tone: 'idle', label: 'stage.loading' },
    })
    const failed = stageStatuses(translate, { status: 'executing' }, [], {
      phase: 'error',
      data: null,
    })
    expect(failed).toEqual({
      product: { tone: 'error', label: 'wb.error' },
      development: { tone: 'error', label: 'wb.error' },
      verification: { tone: 'error', label: 'wb.error' },
    })
  })

  it('asks for clarification instead of reading an empty product stage', () => {
    const statuses = stageStatuses(translate, { status: 'awaiting_clarification' }, [], {
      phase: 'ready',
      data: {},
    })
    expect(statuses.product).toEqual({ tone: 'warn', label: 'stage.product.clarify' })
    expect(statuses.development).toEqual({ tone: 'idle', label: 'stage.dev.planning' })
    expect(statuses.verification).toEqual({ tone: 'idle', label: 'stage.verify.none' })
  })

  it('derives the development tone from delivered, failed and pending tasks', () => {
    const delivered = stageStatuses(
      translate,
      { status: 'executing' },
      [{ state: 'delivered' }, { state: 'delivered' }],
      { phase: 'ready', data: {} },
    )
    expect(delivered.development).toEqual({ tone: 'success', label: 'stage.dev.delivered' })

    const failed = stageStatuses(
      translate,
      { status: 'executing' },
      [{ state: 'delivered' }, { state: 'failed' }],
      { phase: 'ready', data: {} },
    )
    expect(failed.development).toEqual({ tone: 'error', label: 'stage.dev.failed' })

    const pending = stageStatuses(translate, { status: 'executing' }, [{ state: 'pending' }], {
      phase: 'ready',
      data: {},
    })
    expect(pending.development).toEqual({ tone: 'idle', label: 'stage.dev.pending' })
  })
})

describe('client verification anomaly', () => {
  it('returns nothing without recorded verification activity', () => {
    expect(verificationAnomaly({ phase: 'ready', data: null })).toBeNull()
    expect(verificationAnomaly({ phase: 'ready', data: { verificationActivity: [] } })).toBeNull()
  })

  it('keeps unknown failure details empty instead of guessing', () => {
    expect(
      verificationAnomaly({
        phase: 'ready',
        data: { verificationActivity: [{ candidateSha256: 'sha-b' }] },
      }),
    ).toEqual({ blocking: [], failureKind: '', verifiedAt: '' })
  })
})

describe('client verification scenario rows', () => {
  it('maps recorded scenarios and defaults missing evidence to an empty string', () => {
    const rows = verificationScenarioRows({
      phase: 'ready',
      data: {
        verification: {
          scenarios: [
            { scenario: '核对名称', status: 'pass' },
            { status: 'fail', evidence: '断言失败' },
          ],
        },
      },
    })
    expect(rows).toHaveLength(2)
    expect(rows[0]?.name).toBe('核对名称')
    expect(rows[0]?.evidence).toBe('')
    expect(rows[1]?.status).toBe('fail')
    expect(rows[1]?.evidence).toBe('断言失败')
  })

  it('returns an empty list without verification data', () => {
    expect(verificationScenarioRows({ phase: 'ready', data: null })).toEqual([])
    expect(verificationScenarioRows({ phase: 'ready', data: { verification: {} } })).toEqual([])
  })
})
