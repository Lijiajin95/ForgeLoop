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

function requirementView(overrides: Partial<RequirementView>): RequirementView {
  return { reqId: 'req-1', status: 'draft', version: 1, planVersion: null, ...overrides }
}

function taskView(overrides: Partial<TaskView>): TaskView {
  return {
    taskId: 't1',
    reqId: 'req-1',
    planVersion: 1,
    state: 'pending',
    goal: '实现告警',
    dependsOn: [],
    files: [],
    ...overrides,
  }
}

function libraryEntry(overrides: Partial<LibraryEntryView>): LibraryEntryView {
  return { id: 'entry-1', title: '条目', domain: 'domain', ...overrides }
}

function detailState(overrides: Partial<DetailStateView>): DetailStateView {
  return { phase: 'ready', data: null, error: '', ...overrides }
}

function reliabilityGate(
  status: ReliabilityContract.ReliabilityGate['status'],
): ReliabilityContract.ReliabilityGate {
  return {
    id: status,
    label: status,
    status,
    command: 'npm test',
    measured: null,
    unit: '',
    threshold: null,
    durationMs: null,
    at: '2026-12-03T00:00:00.000Z',
  }
}

function emptyFaultInjection(): ReliabilityContract.FaultInjectionMetrics {
  return {
    scenarios: [],
    totalScenarios: 15,
    coveredScenarios: 0,
    scenarioCoverageRate: null,
    records: 0,
    byLevel: {},
    detectionRate: null,
    classificationAccuracy: null,
    recoveryCorrectRate: null,
    autoRecoverySuccessRate: null,
    duplicateSideEffects: 0,
    consistencyAnomalies: 0,
    recoveryP50Ms: null,
    recoveryP95Ms: null,
    recoverySamples: 0,
    failed: 0,
    alerts: 0,
    humanInterventions: 0,
  }
}

function reliabilityReport(
  snapshot: Partial<ReliabilityContract.ReliabilitySnapshotView>,
): ReliabilityContract.ReliabilityReportView {
  const at = '2026-12-03T00:00:00.000Z'
  const rate: ReliabilityContract.ReliabilityRateView = { pass: 0, total: 0, rate: null }
  const ratio: ReliabilityContract.RatioValue = {
    state: 'no-sample',
    numerator: 0,
    denominator: 0,
    value: null,
  }
  const quantile: ReliabilityContract.QuantileValue = {
    state: 'no-sample',
    samples: 0,
    p50Minutes: null,
    p90Minutes: null,
  }
  return {
    project: 'forgeloop',
    generatedAt: at,
    revision: 'abcdef0',
    measurement: { asOf: at, commit: 'abcdef0', branch: 'main', source: 'snapshot' },
    window: { key: 'all', from: null, to: at },
    snapshot: {
      availability: 'fresh',
      path: '.forgeloop/reliability.json',
      generatedAt: at,
      commit: 'abcdef0',
      branch: 'main',
      dirty: false,
      behindCommits: 0,
      ageSeconds: 0,
      packageVersion: '0.1.0',
      gates: [],
      tests: null,
      coverage: null,
      keyCoverage: null,
      mutation: null,
      budgets: null,
      suppressions: 0,
      provenance: null,
      environment: null,
      stability: null,
      error: '',
      warnings: [],
      ...snapshot,
    },
    runtime: {
      verification: rate,
      firstPassVerification: rate,
      businessReview: rate,
      deployment: rate,
      failureRounds: { total: 0, requirements: 0, perRequirement: null, byStage: {} },
      tasks: { total: 0, delivered: 0, failed: 0, blocked: 0, awaitingUser: 0, running: 0 },
      ops: { opened: 0, closed: 0, recovered: 0, unresolved: 0, mttrSeconds: null },
      candidateBuilds: 0,
      deploymentFailures: [],
      deploymentIntents: {
        verified: 0,
        failed: 0,
        rolledBack: 0,
        pending: 0,
        total: 0,
        rate,
        byState: {},
      },
      trend: [],
      recentEvents: [],
    },
    history: { samples: [], snapshots: [], sampleLimit: 0, snapshotHistoryLimit: 0 },
    dev: {
      definitionVersion: 0,
      window: { key: 'all', from: null, to: at },
      previous: null,
      startup: { state: 'no-sample', started: ratio, waits: quantile, notStarted: [] },
      commit: { state: 'no-sample', completed: ratio, cycle: quantile, pending: [] },
      firstPass: { state: 'no-sample', passed: ratio, environmentBlocked: 0, noResult: 0 },
      manual: {
        state: 'no-sample',
        rate: ratio,
        minutes: null,
        samples: 0,
        unknownDuration: 0,
        requirements: [],
      },
    },
    delivery: {
      cutoff: at,
      groups: [],
      durations: { samples: 0, medianMinutes: null, p90Minutes: null, delivered: [], pending: [] },
      interventions: { requirements: [], totalRequirements: 0, totalMinutes: 0, unknownCount: 0 },
    },
    failureStages: [],
    dispatch: [],
    scenarioCoverage: [],
    testMetrics: {
      window: { key: 'all', from: null, to: at },
      verification: {
        attempts: 0,
        passed: 0,
        blocked: 0,
        passRate: null,
        requirements: 0,
        attemptsPerRequirement: null,
        distinctCandidates: 0,
        repeatedAttempts: 0,
        firstAttempt: rate,
        firstCandidateSuccess: rate,
        firstCandidateVerification: rate,
        firstCandidateReview: rate,
        firstCandidateDelivery: rate,
        finalDeliverySuccess: rate,
        repairSuccess: rate,
        failureKinds: [],
      },
      evidence: {
        evaluatedRequirements: 0,
        unreadableReports: 0,
        attemptsWithReport: 0,
        identityMismatches: 0,
        identityMismatchFields: [],
        identityIncomplete: 0,
        missingReports: 0,
        reportHashMismatches: 0,
        legacyReports: 0,
        validReports: 0,
        invalidReports: 0,
        invalidLatestReports: 0,
        requiredScenarios: 0,
        requiredScenariosPassed: 0,
        requiredScenarioRate: null,
        acceptanceCriteria: 0,
        acceptanceCovered: 0,
        acceptanceCoverage: null,
        positiveCovered: 0,
        positiveCoverage: null,
        negativeCovered: 0,
        negativeCoverage: null,
        integrityViolations: 0,
        planChangeReasons: 0,
        planChangesWithoutReason: 0,
      },
      efficiency: {
        attempts: 0,
        attemptsWithCommandStats: 0,
        commandRecords: 0,
        commandsExecuted: 0,
        commandsReused: 0,
        commandReuseRate: null,
        executedDurationMs: 0,
        reusedOriginalDurationMs: 0,
        wallClockSamples: 0,
        wallClockP50Ms: null,
        wallClockP95Ms: null,
        reuseViolations: 0,
      },
      faultInjection: emptyFaultInjection(),
      deliveryArchive: null,
    },
    warnings: [],
  }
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
    expect(stageActionsFor(['cancel', 'verify', 'requeue'], 'all')).toEqual(['requeue', 'verify'])
    expect(stageActionsFor(['advance', 'retry-analysis'], 'product')).toEqual(['retry-analysis'])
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
    requirementView({ reqId: 'draft', status: 'draft' }),
    requirementView({ reqId: 'specified', status: 'specified' }),
    requirementView({ reqId: 'planned', status: 'plan_proposed' }),
    requirementView({ reqId: 'blocked', status: 'blocked' }),
    requirementView({ reqId: 'running', status: 'executing' }),
    requirementView({ reqId: 'done', status: 'committed' }),
    requirementView({ reqId: 'cancelled', status: 'cancelled' }),
    requirementView({ reqId: 'draft-with-issue', status: 'draft' }),
  ]
  const issues = [
    {
      issueId: 'issue-draft-with-issue',
      reqId: 'draft-with-issue',
      title: '草稿需要补充输入',
      severity: 'blocking',
    },
    { issueId: 'issue-not-required', reqId: 'not-required', title: '无关问题', severity: 'info' },
  ]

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
      calls.push(params === undefined ? { key } : { key, params })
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
      libraryEntry({ id: 'a', title: '指南', type: 'guide' }),
      libraryEntry({ id: 'b', title: '规则', type: 'rule' }),
      libraryEntry({ id: 'c', title: '指南二', type: 'guide' }),
      libraryEntry({ id: 'd', title: '空类型', type: '' }),
      libraryEntry({ id: 'e', title: '无类型' }),
      libraryEntry({ id: 'f', title: '分析', type: 'analysis' }),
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
    expect(
      requirementFocus(translate, requirementView({ status: 'executing', actions: ['requeue'] })),
    ).toEqual({
      tone: 'warn',
      text: 'focus.requeue',
    })
    expect(
      requirementFocus(
        translate,
        requirementView({ status: 'analysis_failed', actions: ['retry-analysis'] }),
      ),
    ).toEqual({ tone: 'warn', text: 'focus.analyze' })
  })

  it('falls back to status words when no action is available', () => {
    expect(
      requirementFocus(translate, requirementView({ status: 'accepted', actions: [] })),
    ).toEqual({
      tone: 'success',
      text: 'focus.accepted',
    })
    expect(
      requirementFocus(translate, requirementView({ status: 'analysis_failed', actions: [] })),
    ).toEqual({
      tone: 'warn',
      text: 'focus.needsInput',
    })
    expect(
      requirementFocus(translate, requirementView({ status: 'specified', actions: [] })),
    ).toEqual({
      tone: 'idle',
      text: 'focus.running',
    })
  })

  it('hides the focus line for cancelled requirements', () => {
    expect(
      requirementFocus(translate, requirementView({ status: 'cancelled', actions: ['cancel'] })),
    ).toBeNull()
  })
})

describe('client reliability verdict', () => {
  it('reports missing or invalid snapshots without inventing a verdict', () => {
    expect(reliabilityVerdict(null)).toEqual({ tone: 'idle', code: 'missing' })
    expect(reliabilityVerdict(undefined)).toEqual({ tone: 'idle', code: 'missing' })
    expect(reliabilityVerdict(reliabilityReport({ availability: 'missing' }))).toEqual({
      tone: 'idle',
      code: 'missing',
    })
    expect(reliabilityVerdict(reliabilityReport({ availability: 'invalid' }))).toEqual({
      tone: 'error',
      code: 'invalid',
    })
  })

  it('counts every failing gate, test and coverage rule in one verdict', () => {
    expect(
      reliabilityVerdict(
        reliabilityReport({
          availability: 'fresh',
          gates: [reliabilityGate('fail'), reliabilityGate('fail'), reliabilityGate('pass')],
          tests: {
            files: null,
            total: null,
            passed: null,
            failed: 3,
            skipped: null,
            durationMs: null,
          },
          coverage: {
            lines: 80,
            statements: 95,
            functions: 95,
            branches: 70,
            thresholds: { lines: 90, statements: 90, functions: 90, branches: 85 },
            files: [],
          },
        }),
      ),
    ).toEqual({ tone: 'error', code: 'failed', failedGates: 2, failedTests: 3, lowCoverage: 2 })
  })

  it('passes only when gates, tests and coverage are all clean', () => {
    expect(
      reliabilityVerdict(
        reliabilityReport({
          availability: 'fresh',
          gates: [reliabilityGate('pass')],
          tests: {
            files: null,
            total: null,
            passed: null,
            failed: 0,
            skipped: null,
            durationMs: null,
          },
          coverage: {
            lines: 95,
            statements: 95,
            functions: 95,
            branches: 95,
            thresholds: { lines: 90, statements: 90, functions: 90, branches: 90 },
            files: [],
          },
        }),
      ),
    ).toEqual({ tone: 'success', code: 'pass' })
    expect(reliabilityVerdict(reliabilityReport({ availability: 'stale', gates: [] }))).toEqual({
      tone: 'warn',
      code: 'stale',
    })
  })
})

describe('client stage statuses', () => {
  it('renders reading and error phases for all three stages', () => {
    const loading = stageStatuses(
      translate,
      requirementView({ status: 'executing' }),
      [],
      detailState({ phase: 'loading', data: null }),
    )
    expect(loading).toEqual({
      product: { tone: 'idle', label: 'stage.loading' },
      development: { tone: 'idle', label: 'stage.loading' },
      verification: { tone: 'idle', label: 'stage.loading' },
    })
    const failed = stageStatuses(
      translate,
      requirementView({ status: 'executing' }),
      [],
      detailState({ phase: 'error', data: null }),
    )
    expect(failed).toEqual({
      product: { tone: 'error', label: 'wb.error' },
      development: { tone: 'error', label: 'wb.error' },
      verification: { tone: 'error', label: 'wb.error' },
    })
  })

  it('asks for clarification instead of reading an empty product stage', () => {
    const statuses = stageStatuses(
      translate,
      requirementView({ status: 'awaiting_clarification' }),
      [],
      detailState({ phase: 'ready', data: {} }),
    )
    expect(statuses.product).toEqual({ tone: 'warn', label: 'stage.product.clarify' })
    expect(statuses.development).toEqual({ tone: 'idle', label: 'stage.dev.planning' })
    expect(statuses.verification).toEqual({ tone: 'idle', label: 'stage.verify.none' })
  })

  it('derives the development tone from delivered, failed and pending tasks', () => {
    const delivered = stageStatuses(
      translate,
      requirementView({ status: 'executing' }),
      [taskView({ state: 'delivered' }), taskView({ state: 'delivered' })],
      detailState({ phase: 'ready', data: {} }),
    )
    expect(delivered.development).toEqual({ tone: 'success', label: 'stage.dev.delivered' })

    const failed = stageStatuses(
      translate,
      requirementView({ status: 'executing' }),
      [taskView({ state: 'delivered' }), taskView({ state: 'failed' })],
      detailState({ phase: 'ready', data: {} }),
    )
    expect(failed.development).toEqual({ tone: 'error', label: 'stage.dev.failed' })

    const pending = stageStatuses(
      translate,
      requirementView({ status: 'executing' }),
      [taskView({ state: 'pending' })],
      detailState({ phase: 'ready', data: {} }),
    )
    expect(pending.development).toEqual({ tone: 'idle', label: 'stage.dev.pending' })
  })
})

describe('client verification anomaly', () => {
  it('returns nothing without recorded verification activity', () => {
    expect(verificationAnomaly(detailState({ phase: 'ready', data: null }))).toBeNull()
    expect(
      verificationAnomaly(detailState({ phase: 'ready', data: { verificationActivity: [] } })),
    ).toBeNull()
  })

  it('keeps unknown failure details empty instead of guessing', () => {
    expect(
      verificationAnomaly(
        detailState({
          phase: 'ready',
          data: { verificationActivity: [{ attemptNumber: 1, candidateSha256: 'sha-b' }] },
        }),
      ),
    ).toEqual({ blocking: [], failureKind: '', verifiedAt: '' })
  })
})

describe('client verification scenario rows', () => {
  it('maps recorded scenarios and defaults missing evidence to an empty string', () => {
    const rows = verificationScenarioRows(
      detailState({
        phase: 'ready',
        data: {
          verification: {
            scenarios: [
              { scenario: '核对名称', status: 'pass' },
              { status: 'fail', evidence: '断言失败' },
            ],
          },
        },
      }),
    )
    expect(rows).toHaveLength(2)
    expect(rows[0]?.name).toBe('核对名称')
    expect(rows[0]?.evidence).toBe('')
    expect(rows[1]?.status).toBe('fail')
    expect(rows[1]?.evidence).toBe('断言失败')
  })

  it('returns an empty list without verification data', () => {
    expect(verificationScenarioRows(detailState({ phase: 'ready', data: null }))).toEqual([])
    expect(
      verificationScenarioRows(detailState({ phase: 'ready', data: { verification: {} } })),
    ).toEqual([])
  })
})
