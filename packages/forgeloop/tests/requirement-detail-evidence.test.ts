import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { resolveConfig } from '../src/config.js'
import { recordExecutionBaseline } from '../src/records/architecture-delivery.js'
import type { AdmissionDecision } from '../src/domain/admission.js'

/**
 * 需求详情中的只读证据：
 * - admission 是最近一次系统准入的 decision/code/reason/createdAt；
 * - commit 是最近一次受控提交的 commitSha/files/committedAt；
 * - 无记录时两组字段都为 null，旧需求不报错。
 */

interface AdmissionEvidenceView {
  readonly decision: 'admit' | 'block'
  readonly code: string
  readonly reason: string
  readonly createdAt: string
}

interface CommitEvidenceView {
  readonly commitSha: string
  readonly commitMessage: string
  readonly files: readonly string[]
  readonly committedAt: string
}

interface RequirementDetailView {
  readonly admission: AdmissionEvidenceView | null
  readonly commit: CommitEvidenceView | null
  readonly latestPlan: unknown
  readonly artifacts: unknown[]
}

let dir = ''
let runtime: ForgeLoopRuntime

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isAdmissionEvidenceView(value: unknown): value is AdmissionEvidenceView {
  return (
    isRecord(value) &&
    (value['decision'] === 'admit' || value['decision'] === 'block') &&
    typeof value['code'] === 'string' &&
    typeof value['reason'] === 'string' &&
    typeof value['createdAt'] === 'string'
  )
}

function isCommitEvidenceView(value: unknown): value is CommitEvidenceView {
  if (!isRecord(value)) return false
  const files = value['files']
  return (
    typeof value['commitSha'] === 'string' &&
    typeof value['commitMessage'] === 'string' &&
    Array.isArray(files) &&
    files.every((file: unknown) => typeof file === 'string') &&
    typeof value['committedAt'] === 'string'
  )
}

function isRequirementDetailView(value: unknown): value is RequirementDetailView {
  if (!isRecord(value)) return false
  const admission = value['admission']
  const commit = value['commit']
  return (
    (admission === null || isAdmissionEvidenceView(admission)) &&
    (commit === null || isCommitEvidenceView(commit)) &&
    'latestPlan' in value &&
    Array.isArray(value['artifacts'])
  )
}

function makeRuntime(): ForgeLoopRuntime {
  const config = resolveConfig(
    {
      project: 'testproj',
      projectPath: dir,
      recordsRoot: join(dir, '.forgeloop'),
      pollSeconds: 1,
      agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
      formalTestTimeoutSeconds: 30,
      maxTaskAttempts: 2,
      failureRoundsPerGrant: 3,
      maxVerificationAttempts: 3,
    },
    dir,
  )
  return new ForgeLoopRuntime({ ctx: {}, config })
}

function submitRequirement(): string {
  const submitted = runtime.submit({ text: '需求详情证据', by: 'owner', source: 'test' })
  expect(submitted.ok, submitted.message).toBe(true)
  if (!isRecord(submitted.data) || typeof submitted.data['reqId'] !== 'string') {
    throw new Error('提交需求未返回需求 ID')
  }
  return submitted.data['reqId']
}

function detail(reqId: string): RequirementDetailView {
  const result = runtime.requirementDetail(reqId)
  expect(result.ok, result.message).toBe(true)
  if (!isRequirementDetailView(result.data)) throw new Error('需求详情数据结构不符')
  return result.data
}

function admissionDecision(admit: boolean, code: string, reason: string): AdmissionDecision {
  return {
    admit,
    code,
    reason,
    basis: {
      policyVersion: 'test-policy',
      source: 'test',
      submittedBy: 'owner',
      owner: 'owner',
      project: 'testproj',
      projectPath: dir,
      requirementVersion: 1,
      analysisVersion: 1,
      trustedSource: true,
      allowAnySource: false,
      requireOwner: true,
      codeCommitAllowed: admit,
    },
  }
}

function recordAdmission(reqId: string, decision: AdmissionDecision, createdAt: string): void {
  runtime.repo.recordAdmission({
    requirementId: reqId,
    requirementVersion: 1,
    decision,
    decidedBy: 'system',
    createdAt,
  })
}

function recordCommit(
  reqId: string,
  commitSha: string,
  files: readonly string[],
  committedAt: string,
): void {
  runtime.repo.recordCommit({
    requirementId: reqId,
    planVersion: 1,
    candidateSha256: `candidate-${commitSha}`,
    commitSha,
    commitMessage: `commit ${commitSha}`,
    checkCommand: ['npx', 'vitest', 'run'],
    checkLogPath: `/tmp/${commitSha}.log`,
    checkSha256: `check-${commitSha}`,
    files,
    committedAt,
  })
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-detail-evidence-'))
  runtime = makeRuntime()
})

afterEach(() => {
  runtime.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('current requirement architecture evidence', () => {
  const start = '2026-12-20T00:00:00Z'
  const end = '2026-12-20T00:01:00Z'
  const baselineCommit = 'b'.repeat(40)
  const snapshotCommit = 'a'.repeat(40)
  const candidateSha256 = 'c'.repeat(64)
  const observation = {
    baselineTree: '1'.repeat(40),
    snapshotTree: '2'.repeat(40),
    policySha256: '3'.repeat(64),
    checkerSha256: '4'.repeat(64),
    measurementSha256: '5'.repeat(64),
    graph: [
      { path: 'a', dependsOn: ['b'] },
      { path: 'b', dependsOn: [] },
    ],
  }
  function setup() {
    const reqId = submitRequirement()
    const key = {
      project: 'testproj',
      reqId,
      requirementVersion: 1,
      planVersion: 1,
      baselineCommit,
      snapshotCommit,
    }
    const candidate = {
      requirementId: reqId,
      requirementVersion: 1,
      planVersion: 1,
      baselineCommit,
      snapshotCommit,
      candidateVersion: 1,
      candidateSha256,
      diffPath: 'candidate.diff',
      diffSha256: 'd'.repeat(64),
      createdAt: end,
    }
    runtime.repo.recordTaskPlan({
      taskPlanId: 'plan',
      requirementId: reqId,
      project: key.project,
      requirementVersion: 1,
      planVersion: 1,
      createdAt: start,
      tasks: [
        {
          taskId: 'task',
          goal: 'report progress',
          files: ['a.ts'],
          acceptance: 'display',
          testCommand: ['node', 'test'],
          dependsOn: [],
          limits: { limitSeconds: 60, maxFailureRounds: 2 },
          authorizationSource: '',
        },
      ],
    })
    runtime.repo.recordCodeCandidate(candidate)
    return { key, candidate, reqId }
  }
  it('shows the exact pre-development snapshot only and drops the old candidate on revision', () => {
    const { reqId, key, candidate } = setup()
    const db = runtime.repo.architectureObservations.db
    recordExecutionBaseline(db, { ...key, snapshotCommit: 'e'.repeat(40) }, start, observation)
    expect(detail(reqId)).toMatchObject({
      executionBaseline: { reason: 'baseline-not-captured', propagationCost: null },
    })
    recordExecutionBaseline(db, key, start, observation)
    expect(detail(reqId)).toMatchObject({
      executionBaseline: {
        ...key,
        status: 'measured',
        candidateIds: [candidateSha256],
        modules: 2,
        edges: 1,
        propagationCost: 0.75,
      },
    })
    runtime.repo.recordCodeCandidate({
      ...candidate,
      candidateVersion: 2,
      candidateSha256: 'f'.repeat(64),
      snapshotCommit: '7'.repeat(40),
    })
    expect(detail(reqId)).toMatchObject({
      executionBaseline: { candidateIds: ['f'.repeat(64)], reason: 'baseline-not-captured' },
    })
    runtime.repo.appendVersion({
      reqId,
      text: 'changed',
      revisedBy: 'tester',
      source: 'test',
      now: end,
    })
    expect(detail(reqId)).not.toHaveProperty('executionBaseline')
  })
  it('does not carry a baseline across mismatched versions or incomplete candidate identities', () => {
    const { reqId, key, candidate } = setup()
    const db = runtime.repo.architectureObservations.db
    recordExecutionBaseline(db, key, start, observation)
    const changes = [
      { requirementVersion: 2 },
      { baselineCommit: '' },
      { snapshotCommit: 'HEAD' },
      { candidateSha256: 'partial' },
    ]
    for (const [i, change] of changes.entries()) {
      runtime.repo.recordCodeCandidate({ ...candidate, ...change, candidateVersion: i + 2 })
      expect(detail(reqId)).not.toHaveProperty('executionBaseline')
    }
  })

  it('reads a legacy project without inventing a measured baseline', () => {
    const { reqId } = setup()
    runtime.repo.architectureObservations.db.exec('DROP TABLE architecture_execution_baselines')
    expect(detail(reqId)).toMatchObject({
      executionBaseline: { status: 'unavailable', reason: 'baseline-not-captured' },
    })
  })

  it('keeps damaged and post-candidate readings unavailable', () => {
    const { reqId, key } = setup()
    const db = runtime.repo.architectureObservations.db
    recordExecutionBaseline(db, key, '2026-12-20T00:02:00Z', observation)
    expect(detail(reqId)).toMatchObject({
      executionBaseline: { status: 'unavailable', propagationCost: null },
    })
    db.exec('DELETE FROM architecture_execution_baselines')
    recordExecutionBaseline(db, key, start, observation)
    db.exec("UPDATE architecture_execution_baselines SET payload_json='{}'")
    expect(detail(reqId)).toMatchObject({
      executionBaseline: { reason: 'baseline-digest-mismatch', propagationCost: null },
    })
  })
})

describe('requirement detail admission and commit evidence', () => {
  it('returns null for both evidence fields when the requirement has no records', () => {
    const reqId = submitRequirement()

    const view = detail(reqId)

    expect('admission' in view).toBe(true)
    expect('commit' in view).toBe(true)
    expect(view.admission).toBeNull()
    expect(view.commit).toBeNull()
    expect(view.latestPlan).toBeNull()
    expect(view.artifacts).toEqual([])
  })

  it('maps the recorded system admission and keeps commit null when no commit exists', () => {
    const reqId = submitRequirement()
    recordAdmission(
      reqId,
      admissionDecision(true, 'admitted', '可信来源与需求说明齐备'),
      '2026-10-31T02:00:00.000Z',
    )

    const view = detail(reqId)

    expect(view.admission).toEqual({
      decision: 'admit',
      code: 'admitted',
      reason: '可信来源与需求说明齐备',
      createdAt: '2026-10-31T02:00:00.000Z',
    })
    expect(view.commit).toBeNull()
  })

  it('maps the recorded controlled commit and keeps admission null when no admission exists', () => {
    const reqId = submitRequirement()
    recordCommit(reqId, 'abc1234', ['packages/forgeloop/src/a.ts'], '2026-10-31T03:00:00.000Z')

    const view = detail(reqId)

    expect(view.admission).toBeNull()
    expect(view.commit).toEqual({
      commitSha: 'abc1234',
      commitMessage: 'commit abc1234',
      files: ['packages/forgeloop/src/a.ts'],
      committedAt: '2026-10-31T03:00:00.000Z',
    })
  })

  it('returns only the most recent admission when a requirement has several', () => {
    const reqId = submitRequirement()
    recordAdmission(
      reqId,
      admissionDecision(true, 'latest', '最近一次准入'),
      '2026-10-31T03:00:00.000Z',
    )
    recordAdmission(
      reqId,
      admissionDecision(false, 'terminal', '最早一次准入'),
      '2026-10-31T01:00:00.000Z',
    )
    recordAdmission(
      reqId,
      admissionDecision(false, 'analysis_stale', '中间一次准入'),
      '2026-10-31T02:00:00.000Z',
    )

    const view = detail(reqId)

    expect(view.admission).toEqual({
      decision: 'admit',
      code: 'latest',
      reason: '最近一次准入',
      createdAt: '2026-10-31T03:00:00.000Z',
    })
  })

  it('breaks equal admission timestamps by insertion order', () => {
    const reqId = submitRequirement()
    const stamp = '2026-10-31T05:00:00.000Z'
    recordAdmission(reqId, admissionDecision(false, 'first', '同秒第一次'), stamp)
    recordAdmission(reqId, admissionDecision(true, 'second', '同秒第二次'), stamp)

    const view = detail(reqId)

    expect(view.admission?.code).toBe('second')
    expect(view.admission?.decision).toBe('admit')
  })

  it('maps a block decision without turning it into an admission', () => {
    const reqId = submitRequirement()
    recordAdmission(
      reqId,
      admissionDecision(true, 'admitted', '较早的准入'),
      '2026-10-31T01:00:00.000Z',
    )
    recordAdmission(
      reqId,
      admissionDecision(false, 'terminal', '需求已处于终态 accepted'),
      '2026-10-31T04:00:00.000Z',
    )

    const view = detail(reqId)

    expect(view.admission).toEqual({
      decision: 'block',
      code: 'terminal',
      reason: '需求已处于终态 accepted',
      createdAt: '2026-10-31T04:00:00.000Z',
    })
  })

  it('returns only the most recent commit when a requirement has several', () => {
    const reqId = submitRequirement()
    recordCommit(reqId, 'newest1', ['docs/new.md'], '2026-10-31T03:00:00.000Z')
    recordCommit(reqId, 'oldest1', ['docs/old.md'], '2026-10-31T01:00:00.000Z')
    recordCommit(reqId, 'middle1', ['docs/mid.md'], '2026-10-31T02:00:00.000Z')

    const view = detail(reqId)

    expect(view.commit).toEqual({
      commitSha: 'newest1',
      commitMessage: 'commit newest1',
      files: ['docs/new.md'],
      committedAt: '2026-10-31T03:00:00.000Z',
    })
  })

  it('returns both evidence groups together for a requirement with records', () => {
    const reqId = submitRequirement()
    recordAdmission(
      reqId,
      admissionDecision(true, 'admitted', '准入通过'),
      '2026-10-31T01:00:00.000Z',
    )
    recordCommit(reqId, 'feed123', ['a.ts', 'b.ts'], '2026-10-31T02:00:00.000Z')

    const view = detail(reqId)

    expect(view.admission).toMatchObject({ decision: 'admit', code: 'admitted' })
    expect(view.commit).toMatchObject({ commitSha: 'feed123', files: ['a.ts', 'b.ts'] })
  })
})
