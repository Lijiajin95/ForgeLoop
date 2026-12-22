import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  EXPECTED_REQUIREMENTS,
  attributionOf,
  collectHistoryEvidence,
  commitCheckTimeoutOf,
  defaultArchivesRoot,
  evaluateExpectations,
  evidenceFieldBlockedOf,
  type AttemptEvidence,
  type FailureRoundEvidence,
  type IssueEvidence,
  type RequirementExpectation,
  type RequirementFacts,
} from '../../../scripts/ts/architecture-history-evidence.ts'

function expectationOf(runKey: string, label: string): RequirementExpectation {
  const found = EXPECTED_REQUIREMENTS.find((item) => item.runKey === runKey && item.label === label)
  if (found === undefined) throw new Error('缺少预期需求 ' + runKey + '/' + label)
  return found
}

function claimValue(spec: RequirementExpectation, kind: string): unknown {
  return spec.claims.find((claim) => claim.kind === kind)?.value
}

function facts(overrides: Partial<RequirementFacts> = {}): RequirementFacts {
  return {
    requirementId: 'req-20261221094413-152dc3',
    project: 'm1-self',
    status: 'committed',
    candidateRecords: 1,
    distinctCandidateIdentities: 1,
    taskCount: 1,
    attempts: 1,
    blockedAttempts: 0,
    commitShas: ['67b11efad7f1e6b2f4072b2166bdbacca34aab0b'],
    commitFileCount: 2,
    finalAttemptVerdict: 'pass',
    verificationVerdict: 'pass',
    commitCheckTimeout: false,
    evidenceFieldBlocked: false,
    attribution: 'single-task-direct',
    countedAsSuccess: true,
    ...overrides,
  }
}

function attempt(blocking: readonly string[]): AttemptEvidence {
  return {
    attemptId: 'attempt-1',
    attemptNumber: 1,
    candidateSha256: 'a'.repeat(64),
    previousAttemptId: '',
    verdict: 'block',
    failureKind: 'undetermined',
    blocking,
    reason: '',
    verifiedAt: '2026-12-22T04:42:20.222Z',
  }
}

function issue(blocking: readonly string[]): IssueEvidence {
  return {
    issueId: 'issue-1',
    stage: 'verification',
    status: 'open',
    summary: '提交检查阻断（attempt 1）：提交检查退出码 1',
    blocking,
    candidateSha256: 'a'.repeat(64),
    createdAt: '2026-12-22T02:07:29.041Z',
    updatedAt: '2026-12-22T02:07:29.041Z',
  }
}

function formalTestRound(): FailureRoundEvidence {
  return {
    roundId: 'commit-check-1',
    stage: 'formal_test',
    summary: '受控提交前检查失败：提交检查退出码 1',
    occurredAt: '2026-12-22T02:07:29.041Z',
  }
}

describe('architecture history evidence expectations', () => {
  it('covers the seven acceptance requirements with the prompt-stated facts', () => {
    expect(EXPECTED_REQUIREMENTS.map((item) => item.runKey + '/' + item.label)).toEqual([
      'run-84/FL-001',
      'run-84/FL-002',
      'run-85/FL-001',
      'run-85/FL-002',
      'run-86/FL-001',
      'run-87/FL-001',
      'run-87/FL-002',
    ])
    const fl001 = expectationOf('run-84', 'FL-001')
    expect(claimValue(fl001, 'commit-prefix')).toBe('67b11efa')
    expect(claimValue(fl001, 'commit-files')).toBe(2)
    expect(claimValue(fl001, 'attribution')).toBe('single-task-direct')

    const fl002 = expectationOf('run-84', 'FL-002')
    expect(claimValue(fl002, 'candidate-records')).toBe(5)
    expect(claimValue(fl002, 'distinct-candidate-identities')).toBe(4)
    expect(claimValue(fl002, 'commit-prefix')).toBe('2ae5fc9c')
    expect(claimValue(fl002, 'commit-files')).toBe(9)
    expect(claimValue(fl002, 'attribution')).toBe('unknown-missing-lineage')

    expect(claimValue(expectationOf('run-85', 'FL-001'), 'commit-prefix')).toBe('ac78b269')
    expect(claimValue(expectationOf('run-85', 'FL-001'), 'commit-files')).toBe(2)
    expect(claimValue(expectationOf('run-85', 'FL-002'), 'task-count')).toBe(3)
    expect(claimValue(expectationOf('run-85', 'FL-002'), 'blocked-attempts')).toBe(3)
    expect(claimValue(expectationOf('run-85', 'FL-002'), 'requirement-status')).toBe('blocked')

    expect(claimValue(expectationOf('run-86', 'FL-001'), 'distinct-candidate-identities')).toBe(1)
    expect(claimValue(expectationOf('run-86', 'FL-001'), 'final-verification-passed')).toBe(true)
    expect(claimValue(expectationOf('run-86', 'FL-001'), 'commit-check-timeout')).toBe(true)
    expect(claimValue(expectationOf('run-86', 'FL-001'), 'not-counted-as-success')).toBe(false)

    expect(claimValue(expectationOf('run-87', 'FL-001'), 'commit-prefix')).toBe('f6804f22')
    expect(claimValue(expectationOf('run-87', 'FL-001'), 'commit-files')).toBe(2)
    expect(claimValue(expectationOf('run-87', 'FL-002'), 'task-count')).toBe(2)
    expect(claimValue(expectationOf('run-87', 'FL-002'), 'evidence-field-blocked')).toBe(true)
    expect(claimValue(expectationOf('run-87', 'FL-002'), 'no-final-commit')).toBe(true)
  })

  it('matches commit prefixes against the full SHA and reports mismatches with actual values', () => {
    const spec = expectationOf('run-84', 'FL-001')
    const matched = evaluateExpectations(spec, facts())
    expect(matched.map((fact) => fact.matched)).toEqual([true, true, true])
    expect(matched[0]?.actual).toBe('67b11efad7f1e6b2f4072b2166bdbacca34aab0b')
    expect(matched[0]?.expected).toBe('67b11efa')

    const mismatched = evaluateExpectations(spec, facts({ commitShas: ['0'.repeat(40)] }))
    expect(mismatched[0]?.matched).toBe(false)
    expect(mismatched[0]?.actual).toBe('0'.repeat(40))
    expect(mismatched[1]?.matched).toBe(true)
    expect(mismatched.map((fact) => fact.id)).toEqual([
      'run-84/FL-001/commit-prefix',
      'run-84/FL-001/commit-files',
      'run-84/FL-001/attribution',
    ])
  })

  it('does not count a blocked requirement with zero commits as a successful delivery', () => {
    const spec = expectationOf('run-86', 'FL-001')
    const blocked = facts({
      requirementId: 'req-20261222012933-516065',
      status: 'blocked',
      distinctCandidateIdentities: 1,
      attempts: 3,
      blockedAttempts: 1,
      commitShas: [],
      commitFileCount: null,
      finalAttemptVerdict: 'pass',
      verificationVerdict: 'pass',
      commitCheckTimeout: true,
      attribution: 'no-final-commit',
      countedAsSuccess: false,
    })
    expect(evaluateExpectations(spec, blocked).every((fact) => fact.matched)).toBe(true)

    const wronglySucceeded = evaluateExpectations(spec, {
      ...blocked,
      status: 'committed',
      commitShas: ['f'.repeat(40)],
      countedAsSuccess: true,
    })
    const successFact = wronglySucceeded.find((fact) => fact.kind === 'not-counted-as-success')
    expect(successFact?.matched).toBe(false)
    expect(successFact?.actual).toBe(true)

    const noTimeout = evaluateExpectations(spec, { ...blocked, commitCheckTimeout: false })
    expect(noTimeout.find((fact) => fact.kind === 'commit-check-timeout')?.matched).toBe(false)
    expect(noTimeout.filter((fact) => !fact.matched)).toHaveLength(1)
  })
})

describe('architecture history evidence classification', () => {
  it('classifies chain attribution without guessing across missing lineage', () => {
    expect(
      attributionOf([{ commitSha: 'a'.repeat(40), singleTaskDirect: true, reasons: [] }]),
    ).toBe('single-task-direct')
    expect(
      attributionOf([
        { commitSha: null, singleTaskDirect: false, reasons: ['missing-candidate-lineage'] },
      ]),
    ).toBe('unknown-missing-lineage')
    expect(
      attributionOf([
        {
          commitSha: null,
          singleTaskDirect: false,
          reasons: ['no-linked-candidate', 'no-final-commit'],
        },
        { commitSha: null, singleTaskDirect: false, reasons: ['no-final-commit'] },
      ]),
    ).toBe('no-final-commit')
    expect(
      attributionOf([
        { commitSha: null, singleTaskDirect: false, reasons: ['ambiguous-final-commit'] },
      ]),
    ).toBe('ambiguous')
    expect(attributionOf([])).toBe('other')
    expect(
      attributionOf([{ commitSha: 'b'.repeat(40), singleTaskDirect: false, reasons: [] }]),
    ).toBe('other')
  })

  it('requires both the timeout marker and the formal-test failure round', () => {
    const timeout = issue([
      '提交检查退出码 1：受控提交前的检查未通过，提交被拒绝',
      'FAIL tests/dev-precheck.test.ts > runs the cheap dev precheck\nError: Test timed out in 20000ms.',
    ])
    expect(commitCheckTimeoutOf([timeout], [formalTestRound()])).toBe(true)
    expect(commitCheckTimeoutOf([issue(['提交检查退出码 1'])], [formalTestRound()])).toBe(false)
    expect(commitCheckTimeoutOf([timeout], [])).toBe(false)
    expect(commitCheckTimeoutOf([], [])).toBe(false)
  })

  it('recognises the field-evidence gate wording on blocking attempts', () => {
    const blocked = attempt([
      '必过场景的证据未包含需求点名的业务字段取值（state、evidence、waitingFor、handler）；请补充字段级可核对证据',
    ])
    expect(evidenceFieldBlockedOf([blocked])).toBe(true)
    expect(evidenceFieldBlockedOf([attempt(['测试执行准备未完成'])])).toBe(false)
    expect(evidenceFieldBlockedOf([])).toBe(false)
  })
})

const worktreeRoot = resolve(import.meta.dirname, '../../..')
const archivesRoot = defaultArchivesRoot(worktreeRoot)
const archivesAvailable = existsSync(
  join(archivesRoot, 'forgeloop-verify-da14d76d-f2bd-42c6-a10d-48cc6fd86eae'),
)

describe.skipIf(!archivesAvailable)('run-84..87 real archives', () => {
  it('collects all expected facts into JSON and Markdown without touching originals', async () => {
    const outputDir = mkdtempSync(join(tmpdir(), 'forgeloop-history-evidence-test-'))
    try {
      const report = await collectHistoryEvidence({
        archivesRoot,
        outputDir,
        generatedAt: '2026-12-22T00:00:00.000Z',
      })
      expect(report.summary).toMatchObject({
        runCount: 4,
        databaseCount: 7,
        requirementCount: 7,
        expectedFactCount: 25,
        matchedFactCount: 25,
        mismatchedFactCount: 0,
        archiveShaUnchanged: true,
      })
      expect(report.archiveIntegrity.databases.every((database) => database.unchanged)).toBe(true)
      expect(report.runs.map((run) => run.runKey)).toEqual(['run-84', 'run-85', 'run-86', 'run-87'])
      expect(
        report.runs.find((run) => run.runKey === 'run-86')?.databases.map((db) => db.role),
      ).toEqual(['records'])
      expect(existsSync(join(outputDir, 'history-evidence.json'))).toBe(true)
      expect(existsSync(join(outputDir, 'history-evidence.md'))).toBe(true)
      expect(existsSync(join(outputDir, 'archive-sha256.txt'))).toBe(true)
    } finally {
      rmSync(outputDir, { recursive: true, force: true })
    }
  })
})
