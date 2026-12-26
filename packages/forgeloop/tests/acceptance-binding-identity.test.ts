import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import {
  candidateAcceptanceBinding,
  candidateAcceptanceFingerprints,
  expectedAcceptanceFingerprints,
} from '../src/runtime/acceptance-binding.js'
import { sha256OfText } from '../src/domain/delivery.js'
import type { TaskPlan } from '../src/domain/task-plan.js'

const REQ = 'req-abs-1'
const PROJECT = 'absproj'
const NOW = '2026-11-28T10:00:00.000Z'
const ARTIFACT_SHA = 'a'.repeat(64)
const CANDIDATE_SHA = 'candidate-abs'

let dir = ''
let repo: Repository

function plan(tasks: readonly string[]): TaskPlan {
  return {
    taskPlanId: `plan-${REQ}-1`,
    requirementId: REQ,
    project: PROJECT,
    planVersion: 1,
    requirementVersion: 1,
    tasks: tasks.map((taskId) => ({
      taskId,
      goal: `goal-${taskId}`,
      files: [`docs/${taskId}.md`],
      acceptance: `accept-${taskId}`,
      testCommand: ['true'],
      dependsOn: [],
      limits: { limitSeconds: -1, maxFailureRounds: -1 },
      authorizationSource: 'system-admission:test',
    })),
    createdAt: '2026-11-28T09:00:00.000Z',
  }
}

function artifact(taskId: string, candidate: string): void {
  repo.recordTaskArtifact({
    requirementId: REQ,
    planVersion: 1,
    taskId,
    candidateSha256: candidate,
    testEvidenceSha256: `ev-${taskId}`,
    reviewSha256: `rv-${taskId}`,
    acceptance: `accept-${taskId}`,
    authorizationSource: 'test',
    recordedAt: NOW,
    baselineCommit: `base-${taskId}`,
  })
  repo.recordEvidence({
    requirementId: REQ,
    planVersion: 1,
    taskId,
    baselineCommit: `base-${taskId}`,
    workspacePath: `/tmp/${taskId}/workspace`,
    candidatePath: `/tmp/${taskId}/candidate.diff`,
    testLogPath: `/tmp/${taskId}/test.log`,
    reviewPath: `/tmp/${taskId}/review.json`,
    devSession: `dev-${taskId}`,
    reviewSession: `review-${taskId}`,
    recordedAt: NOW,
  })
}

function verification(): void {
  repo.recordVerification({
    requirementId: REQ,
    planVersion: 1,
    candidateSha256: CANDIDATE_SHA,
    requirementVersion: 1,
    workspaceSha256: 'w'.repeat(64),
    verdict: 'pass',
    reportJson: '{}',
    reportPath: '/tmp/verification.json',
    reportSha256: 'v'.repeat(64),
    evidenceDir: '/tmp/verification',
    sessionId: 'session-v',
    verifiedAt: NOW,
  })
}

function review(): void {
  repo.recordBusinessReview({
    requirementId: REQ,
    planVersion: 1,
    candidateSha256: CANDIDATE_SHA,
    requirementVersion: 1,
    verificationSha256: 'v'.repeat(64),
    verdict: 'pass',
    reportJson: '{}',
    reportPath: '/tmp/review.json',
    reportSha256: 's'.repeat(64),
    sessionId: 'session-r',
    reviewedAt: NOW,
  })
}

function commit(): void {
  repo.recordCommit({
    requirementId: REQ,
    planVersion: 1,
    candidateSha256: CANDIDATE_SHA,
    commitSha: 'd'.repeat(40),
    commitMessage: `feat: ${REQ}`,
    checkCommand: [],
    checkLogPath: '/tmp/check.log',
    checkSha256: 'f'.repeat(64),
    files: ['docs/a.md'],
    committedAt: NOW,
  })
}

function build(): void {
  repo.recordCandidateBuild({
    reqId: REQ,
    planVersion: 1,
    candidateSha256: CANDIDATE_SHA,
    verificationSha256: 'v'.repeat(64),
    packageVersion: '1.0.0',
    artifactSha256: ARTIFACT_SHA,
    tarball: '/tmp/candidate.tgz',
    files: ['lib/index.js'],
    gitHead: 'head',
    builtAt: NOW,
    evidenceDir: '/tmp/build',
  })
}

function submit(): void {
  repo.submit({
    reqId: REQ,
    project: PROJECT,
    text: '验收指纹身份测试',
    submittedBy: 'owner',
    source: 'test',
    now: NOW,
  })
}

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex')
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-abs-'))
  repo = new Repository(Database.open(join(dir, 'records.sqlite')))
})

afterEach(() => {
  repo.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('candidate acceptance binding', () => {
  it('defaults the artifact digest only when the input omits it', () => {
    const base = {
      requirementVersion: 1,
      candidateSha256: CANDIDATE_SHA,
      verificationSha256: 'v'.repeat(64),
      businessReviewSha256: 's'.repeat(64),
      commitSha: 'd'.repeat(40),
    }
    expect(candidateAcceptanceBinding(base)).toEqual({
      mode: 'candidate',
      ...base,
      artifactSha256: '',
    })
    expect(candidateAcceptanceBinding({ ...base, artifactSha256: ARTIFACT_SHA })).toMatchObject({
      artifactSha256: ARTIFACT_SHA,
    })
  })

  it('hashes the documented candidate binding for both artifact digests', () => {
    submit()
    verification()
    review()
    commit()
    build()

    const expected = {
      requirementVersion: 1,
      candidateSha256: CANDIDATE_SHA,
      verificationSha256: 'v'.repeat(64),
      businessReviewSha256: 's'.repeat(64),
      commitSha: 'd'.repeat(40),
    }
    expect(candidateAcceptanceFingerprints(repo, REQ, ARTIFACT_SHA)).toEqual([
      hash({ mode: 'candidate', ...expected, artifactSha256: '' }),
      hash({ mode: 'candidate', ...expected, artifactSha256: ARTIFACT_SHA }),
    ])
  })

  it('yields no candidate fingerprint when a binding source is missing', () => {
    submit()
    build()
    expect(candidateAcceptanceFingerprints(repo, REQ, ARTIFACT_SHA)).toEqual([])

    verification()
    expect(candidateAcceptanceFingerprints(repo, REQ, ARTIFACT_SHA)).toEqual([])

    review()
    expect(candidateAcceptanceFingerprints(repo, REQ, ARTIFACT_SHA)).toEqual([])

    commit()
    expect(candidateAcceptanceFingerprints(repo, REQ, ARTIFACT_SHA)).toHaveLength(2)
  })
})

describe('legacy acceptance binding', () => {
  it('hashes task artifacts in plan order with their baseline commit', () => {
    submit()
    repo.recordTaskPlan(plan(['t2', 't1']))
    artifact('t1', 'c1')
    artifact('t2', 'c2')
    verification()
    review()
    build()

    const identity = sha256OfText(
      JSON.stringify({
        planVersion: 1,
        requirementVersion: 1,
        baselineCommit: 'base-t2',
        candidateHashes: ['c2', 'c1'],
      }),
    )
    const expectation = (artifactSha256: string): string =>
      hash({
        candidateSha256: identity,
        testEvidenceSha256: sha256OfText('ev-t2:ev-t1'),
        reviewSha256: sha256OfText('rv-t2:rv-t1'),
        verificationSha256: 'v'.repeat(64),
        verificationCandidateSha256: CANDIDATE_SHA,
        businessReviewSha256: 's'.repeat(64),
        artifactSha256,
        baselineCommit: 'base-t2',
      })
    expect(expectedAcceptanceFingerprints(repo, REQ, ARTIFACT_SHA)).toEqual([
      expectation(''),
      expectation(ARTIFACT_SHA),
    ])
  })

  it('yields no legacy fingerprint when a task artifact or the plan is missing', () => {
    submit()
    repo.recordTaskPlan(plan(['t2', 't1']))
    artifact('t1', 'c1')
    verification()
    review()
    build()
    expect(expectedAcceptanceFingerprints(repo, REQ, ARTIFACT_SHA)).toEqual([])

    repo.close()
    rmSync(join(dir, 'records.sqlite'), { force: true })
    repo = new Repository(Database.open(join(dir, 'records.sqlite')))
    submit()
    review()
    commit()
    build()
    expect(expectedAcceptanceFingerprints(repo, REQ, ARTIFACT_SHA)).toEqual([])
  })

  it('yields no legacy fingerprint without verification or business review', () => {
    submit()
    repo.recordTaskPlan(plan(['t1']))
    artifact('t1', 'c1')
    build()
    expect(expectedAcceptanceFingerprints(repo, REQ, ARTIFACT_SHA)).toEqual([])

    verification()
    expect(expectedAcceptanceFingerprints(repo, REQ, ARTIFACT_SHA)).toEqual([])
  })

  it('yields no candidate fingerprint when verification is absent but review and commit exist', () => {
    submit()
    build()
    review()
    commit()
    expect(candidateAcceptanceFingerprints(repo, REQ, ARTIFACT_SHA)).toEqual([])
  })
})

it('does not bind an unrelated artifact to a historical row missing its tasks', () => {
  submit()
  expect(() => repo.recordTaskPlan(plan([]))).toThrow('任务包至少要有一个任务')
  repo.recordTaskPlan(plan(['missing']))
  const legacyDb = Database.open(join(dir, 'records.sqlite'))
  try {
    legacyDb.handle
      .prepare("UPDATE requirement_task_plans SET plan=json_remove(plan,'$.tasks') WHERE req_id=?")
      .run(REQ)
  } finally {
    legacyDb.close()
  }
  expect(repo.taskPlan(REQ, 1)?.tasks).toEqual([])
  verification()
  review()
  build()
  const legacy = expectedAcceptanceFingerprints(repo, REQ, ARTIFACT_SHA)
  expect(legacy).toHaveLength(2)
  expect(new Set(legacy).size).toBe(2)
  artifact('orphan', 'orphan-candidate')
  expect(expectedAcceptanceFingerprints(repo, REQ, ARTIFACT_SHA)).toEqual(legacy)
  expect(candidateAcceptanceFingerprints(repo, REQ, ARTIFACT_SHA)).toEqual([])
})
