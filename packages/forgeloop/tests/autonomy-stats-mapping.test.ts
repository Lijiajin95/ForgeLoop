import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { buildAutonomyStats } from '../src/runtime/autonomy-stats.js'
import type { DeploymentAttemptState } from '../src/domain/deployment.js'
import type { TaskPlan } from '../src/domain/task-plan.js'

const PROJECT = 'autostatsproj'
const NOW = '2026-11-28T11:00:00.000Z'
const OWNER = 'owner'

let dir = ''
let repo: Repository

function submit(reqId: string): void {
  repo.submit({
    reqId,
    project: PROJECT,
    text: `需求 ${reqId}`,
    submittedBy: OWNER,
    source: 'test',
    now: NOW,
  })
}

function plan(reqId: string): TaskPlan {
  return {
    taskPlanId: `plan-${reqId}-1`,
    requirementId: reqId,
    project: PROJECT,
    planVersion: 1,
    requirementVersion: 1,
    tasks: [
      {
        taskId: 't1',
        goal: 'g',
        files: ['docs/a.md'],
        acceptance: 'a',
        testCommand: ['true'],
        dependsOn: [],
        limits: { limitSeconds: -1, maxFailureRounds: -1 },
        authorizationSource: 'system-admission:test',
      },
    ],
    createdAt: NOW,
  }
}

function verification(reqId: string, verdict: 'pass' | 'block'): void {
  repo.recordTaskPlan(plan(reqId))
  repo.recordVerification({
    requirementId: reqId,
    planVersion: 1,
    candidateSha256: 'candidate-1',
    requirementVersion: 1,
    workspaceSha256: 'w'.repeat(64),
    verdict,
    reportJson: '{}',
    reportPath: '/tmp/verification.json',
    reportSha256: 'v'.repeat(64),
    evidenceDir: '/tmp/verification',
    sessionId: 'session-v',
    verifiedAt: NOW,
  })
}

function commit(reqId: string): void {
  repo.recordCommit({
    requirementId: reqId,
    planVersion: 1,
    candidateSha256: 'candidate-1',
    commitSha: 'e'.repeat(40),
    commitMessage: `feat: ${reqId}`,
    checkCommand: [],
    checkLogPath: '/tmp/check.log',
    checkSha256: 'f'.repeat(64),
    files: ['docs/a.md'],
    committedAt: NOW,
  })
}

function build(reqId: string): void {
  repo.recordCandidateBuild({
    reqId,
    planVersion: 1,
    candidateSha256: 'candidate-1',
    verificationSha256: 'v'.repeat(64),
    packageVersion: '1.0.0',
    artifactSha256: 'artifact-1',
    tarball: '/tmp/candidate.tgz',
    files: ['lib/index.js'],
    gitHead: 'head',
    builtAt: NOW,
    evidenceDir: '/tmp/build',
  })
}

function intent(
  reqId: string,
  state: DeploymentAttemptState,
  artifactSha256 = 'artifact-1',
): string {
  const intentId = `dep-${reqId}`
  repo.deploymentStore.recordDeploymentIntent({
    intentId,
    project: PROJECT,
    targetId: 'auto',
    requirementId: reqId,
    artifactSha256,
    artifactPath: '/tmp/candidate.tgz',
    artifactVersion: '1.0.0',
    source: 'test',
    approval: 'auto',
    state,
    createdAt: NOW,
    updatedAt: NOW,
  })
  return intentId
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-autostats2-'))
  repo = new Repository(Database.open(join(dir, 'records.sqlite')))
})

afterEach(() => {
  repo.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('deployment outcome facts', () => {
  it('counts a failed deployment intent', () => {
    submit('req-failed')
    intent('req-failed', 'failed')
    expect(buildAutonomyStats(repo, PROJECT, OWNER).requirements.deploymentFailed).toBe(1)
  })

  it('counts a verification-failed deployment intent', () => {
    submit('req-verify-failed')
    intent('req-verify-failed', 'verify_failed')
    expect(buildAutonomyStats(repo, PROJECT, OWNER).requirements.deploymentFailed).toBe(1)
  })

  it('counts a rolled back deployment intent', () => {
    submit('req-rolled')
    intent('req-rolled', 'rolled_back')
    const stats = buildAutonomyStats(repo, PROJECT, OWNER)
    expect(stats.requirements.rolledBack).toBe(1)
  })

  it('counts a deployment decision made by a human as involvement', () => {
    submit('req-human-deploy')
    const intentId = intent('req-human-deploy', 'verified')
    repo.deploymentStore.recordDeploymentDecision({
      intentId,
      decision: 'verify',
      by: OWNER,
      at: NOW,
    })
    const stats = buildAutonomyStats(repo, PROJECT, OWNER)
    expect(stats.requirements.humanInvolved).toBe(1)
  })
})

describe('requirement facts', () => {
  it('does not count a non-owner request as human involvement', () => {
    submit('req-agent-request')
    repo.recordRequest({
      requestId: 'req-agent-request-1',
      reqId: 'req-agent-request',
      project: PROJECT,
      planVersion: 1,
      action: 'analyze',
      requestedBy: 'agent',
      source: 'dsh-session:s1',
      now: NOW,
    })
    expect(buildAutonomyStats(repo, PROJECT, OWNER).requirements.humanInvolved).toBe(0)
  })

  it('counts a cancellation as human involvement', () => {
    submit('req-cancelled')
    repo.recordCancellation({
      reqId: 'req-cancelled',
      cancelledBy: OWNER,
      reason: 'stop',
      now: NOW,
    })
    expect(buildAutonomyStats(repo, PROJECT, OWNER).requirements.humanInvolved).toBe(1)
  })

  it('requires both committed status and a commit record for research completion', () => {
    submit('req-commit-only')
    commit('req-commit-only')
    expect(buildAutonomyStats(repo, PROJECT, OWNER).requirements.researchCompleted).toBe(0)

    submit('req-committed-only')
    repo.setStatus('req-committed-only', 'committed')
    expect(buildAutonomyStats(repo, PROJECT, OWNER).requirements.researchCompleted).toBe(0)

    commit('req-committed-only')
    expect(buildAutonomyStats(repo, PROJECT, OWNER).requirements.researchCompleted).toBe(1)
  })

  it('does not count a requirement whose verification failed as autonomous success', () => {
    submit('req-verdict-fail')
    verification('req-verdict-fail', 'block')
    commit('req-verdict-fail')
    repo.setStatus('req-verdict-fail', 'committed')
    build('req-verdict-fail')
    const intentId = intent('req-verdict-fail', 'verified')
    repo.deploymentStore.recordDeploymentDecision({
      intentId,
      decision: 'verify',
      by: 'system:coordinator',
      at: NOW,
    })

    const stats = buildAutonomyStats(repo, PROJECT, OWNER)
    expect(stats.requirements.researchCompleted).toBe(1)
    expect(stats.requirements.deploymentCompleted).toBe(1)
    expect(stats.requirements.autonomousSuccess).toBe(0)
  })
})
