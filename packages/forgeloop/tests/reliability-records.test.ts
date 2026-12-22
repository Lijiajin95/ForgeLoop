import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import type { TaskPlan } from '../src/domain/task-plan.js'

const PROJECT = 'forgeloop'
const NOW = '2026-11-03T10:00:00.000Z'

let dir = ''
let repository: Repository

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-reliability-'))
  repository = new Repository(Database.open(join(dir, 'records.sqlite')))
  repository.db
    .prepare(
      `INSERT INTO requirements (req_id, project, created_at, status, blocked_reason)
       VALUES ('req-a', ?, ?, 'in_progress', '')`,
    )
    .run(PROJECT, NOW)
})

afterEach(() => {
  repository.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function plan(reqId: string, version = 1): TaskPlan {
  return {
    taskPlanId: `plan-${reqId}-${version}`,
    requirementId: reqId,
    project: PROJECT,
    planVersion: version,
    requirementVersion: 1,
    createdAt: NOW,
    tasks: [
      {
        taskId: 't1',
        goal: '目标',
        files: ['docs/a.md'],
        acceptance: '完成',
        testCommand: ['node', '-e', '0'],
        dependsOn: [],
        limits: { limitSeconds: 60, maxFailureRounds: 2 },
        authorizationSource: '',
      },
    ],
  }
}

function verification(reqId: string, verdict: 'pass' | 'block', at: string): void {
  repository.recordVerification({
    requirementId: reqId,
    planVersion: 1,
    candidateSha256: `candidate-${reqId}-${at}`,
    requirementVersion: 1,
    workspaceSha256: 'workspace',
    verdict,
    reportJson: '{}',
    reportPath: 'report.json',
    reportSha256: 'sha',
    evidenceDir: 'evidence',
    sessionId: 'session',
    verifiedAt: at,
  })
}

function review(reqId: string, verdict: 'pass' | 'block', at: string): void {
  repository.recordBusinessReview({
    requirementId: reqId,
    planVersion: 1,
    candidateSha256: `candidate-${reqId}-${at}`,
    requirementVersion: 1,
    verificationSha256: 'verification',
    verdict,
    reportJson: '{}',
    reportPath: 'report.json',
    reportSha256: 'sha',
    sessionId: 'session',
    reviewedAt: at,
  })
}

function deployment(
  reqId: string,
  state: 'verified' | 'failed',
  at: string,
  checks: unknown[],
): void {
  repository.recordDeployment({
    reqId,
    planVersion: 1,
    candidateSha256: `candidate-${reqId}-${at}`,
    packageVersion: '0.0.2',
    targetProfile: 'web',
    artifactSha256: 'artifact',
    runtimeVersion: '0.0.2',
    state,
    checks,
    evidenceDir: 'evidence',
    recordedBy: 'owner',
    source: 'test',
    recordedAt: at,
  })
}

describe('reliability records', () => {
  it('projects verification and business review facts in chronological order', () => {
    verification('req-a', 'block', '2026-10-05T00:00:00.000Z')
    verification('req-a', 'pass', '2026-10-06T00:00:00.000Z')
    review('req-a', 'pass', '2026-10-07T00:00:00.000Z')

    expect(repository.reliabilityVerifications(PROJECT)).toEqual([
      { reqId: 'req-a', verdict: 'block', verifiedAt: '2026-10-05T00:00:00.000Z' },
      { reqId: 'req-a', verdict: 'pass', verifiedAt: '2026-10-06T00:00:00.000Z' },
    ])
    expect(repository.reliabilityBusinessReviews(PROJECT)).toEqual([
      { reqId: 'req-a', verdict: 'pass', reviewedAt: '2026-10-07T00:00:00.000Z' },
    ])
  })

  it('projects deployment checks and counts only latest-plan task runs', () => {
    repository.recordTaskPlan(plan('req-a', 1))
    repository.recordTaskPlan(plan('req-a', 2))
    repository.recordTaskRun({
      requirementId: 'req-a',
      planVersion: 1,
      taskId: 'old',
      state: 'failed',
      reason: '',
      executedSeconds: 0,
      updatedAt: NOW,
    })
    repository.recordTaskRun({
      requirementId: 'req-a',
      planVersion: 2,
      taskId: 't1',
      state: 'delivered',
      reason: '',
      executedSeconds: 0,
      updatedAt: NOW,
    })
    deployment('req-a', 'failed', '2026-10-05T00:00:00.000Z', [
      { id: 'board', ok: false },
      { id: 'plugin', ok: true },
    ])

    expect(repository.reliabilityTaskRuns(PROJECT)).toEqual([
      { reqId: 'req-a', state: 'delivered' },
    ])
    expect(repository.reliabilityDeployments(PROJECT)).toEqual([
      {
        reqId: 'req-a',
        state: 'failed',
        recordedAt: '2026-10-05T00:00:00.000Z',
        checks: [
          { id: 'board', ok: false },
          { id: 'plugin', ok: true },
        ],
      },
    ])
  })

  it('projects failure rounds, ops events and candidate builds', () => {
    repository.recordFailureRound('req-a', {
      roundId: 'round-1',
      stage: 'formal_test',
      summary: '测试失败',
      occurredAt: NOW,
    })
    repository.createOpsEvent({
      eventId: 'ops-1',
      project: PROJECT,
      resourceId: 'web',
      checkId: 'health',
      signature: 'web/health/1',
      severity: 'major',
      state: 'open',
      title: '页面不可用',
      openedAt: NOW,
      updatedAt: NOW,
    })
    repository.updateOpsEvent('ops-1', {
      state: 'recovered',
      recoveredAt: NOW,
      updatedAt: NOW,
    })
    repository.recordCandidateBuild({
      reqId: 'req-a',
      planVersion: 1,
      candidateSha256: 'candidate',
      verificationSha256: 'verification',
      packageVersion: '0.0.2',
      artifactSha256: 'artifact',
      tarball: 'candidate.tgz',
      files: ['a.ts'],
      gitHead: 'abc123',
      builtAt: NOW,
      evidenceDir: 'evidence',
    })

    expect(repository.reliabilityFailureRounds(PROJECT)).toEqual([
      { reqId: 'req-a', stage: 'formal_test', occurredAt: NOW },
    ])
    expect(repository.reliabilityOpsEvents(PROJECT)).toEqual([
      {
        eventId: 'ops-1',
        state: 'recovered',
        title: '页面不可用',
        openedAt: NOW,
        recoveredAt: NOW,
        closedAt: '',
        updatedAt: NOW,
      },
    ])
    expect(repository.reliabilityCandidateBuilds(PROJECT)).toEqual([
      { reqId: 'req-a', builtAt: NOW },
    ])
  })

  it('keeps every attempt after the candidate verdict is overwritten', () => {
    const record = (verdict: 'block' | 'pass', verifiedAt: string): void => {
      repository.recordVerification({
        requirementId: 'req-a',
        planVersion: 1,
        candidateSha256: 'same-candidate',
        requirementVersion: 1,
        workspaceSha256: 'workspace',
        verdict,
        reportJson: '{}',
        reportPath: 'report.json',
        reportSha256: 'sha',
        evidenceDir: 'evidence',
        sessionId: 'session',
        verifiedAt,
      })
    }
    record('block', '2026-10-05T00:00:00.000Z')
    record('pass', '2026-10-06T00:00:00.000Z')

    expect(repository.reliabilityVerifications(PROJECT)).toEqual([
      { reqId: 'req-a', verdict: 'block', verifiedAt: '2026-10-05T00:00:00.000Z' },
      { reqId: 'req-a', verdict: 'pass', verifiedAt: '2026-10-06T00:00:00.000Z' },
    ])
    expect(repository.verificationsFor('req-a')).toHaveLength(1)
  })

  it('keeps reliability facts inside the requested project', () => {
    repository.db
      .prepare(
        `INSERT INTO requirements (req_id, project, created_at, status, blocked_reason)
         VALUES ('req-b', 'other', ?, 'in_progress', '')`,
      )
      .run(NOW)
    repository.recordVerification({
      requirementId: 'req-b',
      planVersion: 1,
      candidateSha256: 'other-candidate',
      requirementVersion: 1,
      workspaceSha256: 'workspace',
      verdict: 'pass',
      reportJson: '{}',
      reportPath: 'report.json',
      reportSha256: 'sha',
      evidenceDir: 'evidence',
      sessionId: 'session',
      verifiedAt: '2026-10-05T00:00:00.000Z',
    })

    expect(repository.reliabilityVerifications(PROJECT)).toEqual([])
    expect(repository.reliabilityVerifications('other')).toHaveLength(1)
  })

  it('reads structured fault-injection records for one project', () => {
    const insert = repository.db.prepare(
      `INSERT INTO fault_injection_runs
         (run_id, project, scenario_id, level, commit_sha, at, detected, classified_correctly,
          recovery_correct, duplicate_side_effects, consistency_anomalies, auto_recovered,
          recovery_ms, failed, alert, human_intervention, evidence)
       VALUES (?, ?, 'claim-crash', 'isolated-real', 'abc', ?, 1, 1, 0, 0, 1, 0, 250, 0, 1, 0, 'ev')`,
    )
    insert.run('run-1', PROJECT, NOW)
    insert.run('run-2', 'other', NOW)

    expect(repository.faultInjectionRecords(PROJECT)).toEqual([
      {
        runId: 'run-1',
        scenarioId: 'claim-crash',
        level: 'isolated-real',
        commitSha: 'abc',
        at: NOW,
        detected: true,
        classifiedCorrectly: true,
        recoveryCorrect: false,
        duplicateSideEffects: 0,
        consistencyAnomalies: 1,
        autoRecovered: false,
        recoveryMs: 250,
        failed: false,
        alert: true,
        humanIntervention: false,
        evidence: 'ev',
      },
    ])
    expect(repository.faultInjectionRecords('other').map((record) => record.runId)).toEqual([
      'run-2',
    ])
  })
})
