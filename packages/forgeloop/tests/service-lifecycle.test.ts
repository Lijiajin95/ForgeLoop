import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { extendWorkBudget } from '../src/runtime/budget.js'
import { grantFailureRounds } from '../src/runtime/grants.js'
import { resolveConfig, type ForgeLoopConfig } from '../src/config.js'
import { candidateIdentityOf, sha256OfText } from '../src/domain/delivery.js'
import type { TaskPlan } from '../src/domain/task-plan.js'
import type { OperationResult } from '../src/runtime/operation-result.js'
import type { ServiceRequestRecord } from '../src/records/rows.js'
import { requireValue } from './support/runtime.js'
import { asyncResult } from './support/runtime.js'

let dir = ''
let runtime: ForgeLoopRuntime
let config: ForgeLoopConfig

function makeRuntime(overrides: Partial<ForgeLoopConfig> = {}): ForgeLoopRuntime {
  config = {
    ...resolveConfig(
      {
        project: 'testproj',
        projectPath: dir,
        recordsRoot: join(dir, '.forgeloop'),
        pollSeconds: 1,
        agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
        formalTestTimeoutSeconds: 30,
        maxTaskAttempts: 2,
        // 这些用例验证显式请求恢复，保持仅信任显式来源。
        autonomy: { allowAnySource: false },
        failureRoundsPerGrant: 3,
        maxVerificationAttempts: 3,
      },
      dir,
    ),
    ...overrides,
  }
  return new ForgeLoopRuntime({ ctx: {}, config })
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-lifecycle-'))
  runtime = makeRuntime()
})

afterEach(() => {
  runtime.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function submit(): string {
  const result = runtime.submit({ text: '生命周期测试', by: 'owner', source: 'test' })
  expect(result.ok, result.message).toBe(true)
  return submittedReqId(result)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function recordOf(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`${label}数据不可用`)
  return value
}

function arrayOf(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new Error(`${label}不是数组`)
  return value
}

function submittedReqId(result: OperationResult): string {
  const reqId = recordOf(result.data, '提交结果')['reqId']
  if (typeof reqId !== 'string') throw new Error('提交结果缺少需求编号')
  return reqId
}

function requestsOf(result: OperationResult): readonly unknown[] {
  return arrayOf(recordOf(result.data, '请求列表')['requests'], '请求列表')
}

function plan(
  reqId: string,
  planVersion = 1,
  testCommand: string[] = ['node', '-e', 'process.exit(0)'],
): TaskPlan {
  return {
    taskPlanId: `plan-${reqId}-${planVersion}`,
    requirementId: reqId,
    project: 'testproj',
    planVersion,
    requirementVersion: 1,
    createdAt: '2026-10-23T00:00:01.000Z',
    tasks: [
      {
        taskId: 't1',
        goal: '写文档',
        files: ['docs/a.md'],
        acceptance: '文档存在',
        testCommand,
        dependsOn: [],
        limits: { limitSeconds: 60, maxFailureRounds: 2 },
        authorizationSource: '',
      },
      {
        taskId: 't2',
        goal: '补测试',
        files: ['docs/b.md'],
        acceptance: '测试存在',
        testCommand: ['node', '-e', 'process.exit(0)'],
        dependsOn: ['t1'],
        limits: { limitSeconds: 60, maxFailureRounds: 2 },
        authorizationSource: '',
      },
    ],
  }
}

function seedPlan(reqId: string, planVersion = 1, testCommand?: string[]): TaskPlan {
  const value = plan(reqId, planVersion, testCommand)
  runtime.repo.recordTaskPlan(value)
  return value
}

function approve(reqId: string, planVersion = 1): void {
  runtime.repo.recordPlanApproval({
    requirementId: reqId,
    planVersion,
    approvedBy: 'owner',
    approvedAt: '2026-10-23T00:00:02.000Z',
    source: 'test',
  })
}

function deliver(reqId: string, taskId: string, planVersion = 1): void {
  runtime.repo.recordTaskArtifact({
    requirementId: reqId,
    planVersion,
    taskId,
    candidateSha256: `candidate-${taskId}`,
    testEvidenceSha256: `test-${taskId}`,
    reviewSha256: `review-${taskId}`,
    acceptance: '达成',
    authorizationSource: `plan-approval:${reqId}:v${planVersion}:owner`,
    recordedAt: '2026-10-23T00:00:03.000Z',
    baselineCommit: 'abc',
  })
}

/** 验收必须绑定当前候选的独立测试结论；这里写入可核对的通过证据。 */
function verify(reqId: string, planVersion = 1): string {
  const plan = requireValue(runtime.repo.taskPlan(reqId, planVersion))
  const artifacts = plan.tasks.map((task) =>
    requireValue(runtime.repo.taskArtifact(reqId, planVersion, task.taskId)),
  )
  const candidateSha256 = candidateIdentityOf({
    planVersion,
    requirementVersion: plan.requirementVersion,
    baselineCommit: artifacts[0]?.baselineCommit ?? '',
    candidateHashes: artifacts.map((artifact) => artifact.candidateSha256),
  })
  const report = {
    kind: 'verification',
    reqId,
    planVersion,
    requirementVersion: plan.requirementVersion,
    candidateSha256,
    workspaceSha256: 'tree',
    planReviewSha256: 'plan-review',
    verdict: 'pass',
    summary: '候选通过独立测试',
    findings: [],
    blocking: [],
    scenarios: [
      { scenario: '场景', status: 'pass', evidence: '正式测试退出码 0', commands: ['smoke'] },
    ],
    commands: [],
    sessionId: 'session-verification',
    at: '2026-10-23T00:00:04.000Z',
  }
  const reportJson = `${JSON.stringify(report, null, 2)}\n`
  const reportPath = join(
    dir,
    'verifications',
    reqId,
    `v${planVersion}`,
    candidateSha256.slice(0, 16),
    'verification.json',
  )
  mkdirSync(join(reportPath, '..'), { recursive: true })
  writeFileSync(reportPath, reportJson, 'utf8')
  runtime.repo.recordVerification({
    requirementId: reqId,
    planVersion,
    candidateSha256,
    requirementVersion: plan.requirementVersion,
    workspaceSha256: 'tree',
    verdict: 'pass',
    reportJson,
    reportPath,
    reportSha256: sha256OfText(reportJson),
    evidenceDir: join(reportPath, '..'),
    sessionId: report.sessionId,
    verifiedAt: report.at,
  })
  const review = {
    kind: 'business-review',
    reqId,
    planVersion,
    requirementVersion: plan.requirementVersion,
    candidateSha256,
    verificationSha256: sha256OfText(reportJson),
    verdict: 'pass',
    summary: '业务终审通过',
    findings: [],
    blocking: [],
    scenarios: [
      { scenario: '场景', status: 'pass', evidence: '正式测试退出码 0', commands: ['smoke'] },
    ],
    acceptance: [
      { criterion: '验收', status: 'pass', evidence: '正式测试退出码 0', commands: ['smoke'] },
    ],
    sessionId: 'session-business-review',
    at: '2026-10-23T00:00:05.000Z',
  }
  const reviewJson = `${JSON.stringify(review, null, 2)}\n`
  const reviewPath = join(
    dir,
    'reviews',
    reqId,
    `v${planVersion}`,
    'business',
    'business-review.json',
  )
  mkdirSync(join(reviewPath, '..'), { recursive: true })
  writeFileSync(reviewPath, reviewJson, 'utf8')
  runtime.repo.recordBusinessReview({
    requirementId: reqId,
    planVersion,
    candidateSha256,
    requirementVersion: plan.requirementVersion,
    verificationSha256: sha256OfText(reportJson),
    verdict: 'pass',
    reportJson: reviewJson,
    reportPath: reviewPath,
    reportSha256: sha256OfText(reviewJson),
    sessionId: review.sessionId,
    reviewedAt: review.at,
  })
  return candidateSha256
}

describe('requirement lifecycle commands', () => {
  it('revises a requirement and rejects unknown or terminal identities', () => {
    const reqId = submit()
    const revised = runtime.revise({ reqId, text: '修订后的需求', by: 'owner', source: 'test' })
    expect(revised.ok).toBe(true)
    expect(recordOf(revised.data, '修订结果')['versions']).toHaveLength(2)

    expect(
      runtime.revise({ reqId: 'req-missing', text: 'x', by: 'owner', source: 'test' }),
    ).toMatchObject({
      ok: false,
      code: 'not_found',
    })

    runtime.repo.setStatus(reqId, 'accepted')
    expect(runtime.revise({ reqId, text: 'x', by: 'owner', source: 'test' })).toMatchObject({
      ok: false,
      code: 'terminal',
    })
  })

  it('cancels a requirement, dismisses pending work and refuses terminal ones', () =>
    asyncResult(() => {
      const reqId = submit()
      runtime.requestOperation({ reqId, action: 'analyze', by: 'owner', source: 'test' })
      const cancelled = runtime.cancel({ reqId, by: 'owner', reason: '方向变了' })
      expect(cancelled.ok).toBe(true)
      expect(
        runtime.repo.requestsFor(reqId).every((request) => request.state === 'dismissed'),
      ).toBe(true)
      expect(runtime.repo.cancellation(reqId)?.reason).toBe('方向变了')
      expect(runtime.cancel({ reqId, by: 'owner', reason: 'again' })).toMatchObject({
        ok: false,
        code: 'terminal',
      })
      expect(runtime.cancel({ reqId: 'req-missing', by: 'owner', reason: 'x' })).toMatchObject({
        ok: false,
        code: 'not_found',
      })
    }))

  it('stops a requirement into blocked state and records the reason', () => {
    const reqId = submit()
    const stopped = runtime.stop({ reqId, by: 'owner', reason: '先暂停' })
    expect(stopped.ok).toBe(true)
    const view = recordOf(runtime.status(reqId).data, '状态')
    expect(view['status']).toBe('blocked')
    expect(view['blockedReason']).toContain('先暂停')
    expect(runtime.stop({ reqId, by: 'owner', reason: '' }).ok).toBe(true)
    expect(runtime.stop({ reqId: 'req-missing', by: 'owner', reason: '' })).toMatchObject({
      ok: false,
      code: 'not_found',
    })
  })

  it('adds grants without clearing the failure count', () => {
    const reqId = submit()
    const granted = runtime.grant({ reqId, by: 'owner' })
    expect(granted.ok).toBe(true)
    expect(granted.data).toEqual({ grants: 2 })
    expect(runtime.grant({ reqId: 'req-missing', by: 'owner' })).toMatchObject({
      ok: false,
      code: 'not_found',
    })
  })
})

describe('operation requests', () => {
  it('rejects unknown and terminal requirements', () => {
    expect(
      runtime.requestOperation({
        reqId: 'req-missing',
        action: 'analyze',
        by: 'owner',
        source: 't',
      }),
    ).toMatchObject({
      ok: false,
      code: 'not_found',
    })
    const reqId = submit()
    runtime.repo.setStatus(reqId, 'accepted')
    expect(
      runtime.requestOperation({ reqId, action: 'analyze', by: 'owner', source: 't' }),
    ).toMatchObject({
      ok: false,
      code: 'terminal',
    })
  })

  it('requires an analysis before planning', () => {
    const reqId = submit()
    expect(
      runtime.requestOperation({ reqId, action: 'plan', by: 'owner', source: 't' }),
    ).toMatchObject({
      ok: false,
      code: 'analysis_missing',
    })
  })

  it('reuses a pending request of the same action and refuses a conflicting one', () => {
    const reqId = submit()
    const first = runtime.requestOperation({ reqId, action: 'analyze', by: 'owner', source: 't' })
    expect(first.ok).toBe(true)
    const again = runtime.requestOperation({ reqId, action: 'analyze', by: 'owner', source: 't' })
    expect(again.ok).toBe(true)
    expect(again.message).toContain('未重复排队')

    runtime.repo.recordAnalysis({
      reqId,
      analysisVersion: 1,
      requirementVersion: 1,
      goal: '目标',
      scenarios: ['场景'],
      acceptanceCriteria: ['标准'],
      clarifications: [],
      createdAt: '2026-10-23T00:00:02.000Z',
    })
    const conflicting = runtime.requestOperation({
      reqId,
      action: 'plan',
      by: 'owner',
      source: 't',
    })
    expect(conflicting.ok).toBe(false)
    expect(conflicting.message).toContain('不能同时排队')
  })

  it('requires system admission or a legacy approval before advancing', () => {
    const reqId = submit()
    expect(
      runtime.requestOperation({ reqId, action: 'advance', by: 'owner', source: 't' }),
    ).toMatchObject({
      ok: false,
      code: 'admission_required',
    })
    seedPlan(reqId)
    expect(
      runtime.requestOperation({ reqId, action: 'advance', by: 'owner', source: 't' }),
    ).toMatchObject({
      ok: false,
      code: 'admission_required',
    })
  })
})

describe('plan, evidence and request queries', () => {
  it('shows the latest or a specific plan with its authorization', () => {
    const reqId = submit()
    expect(runtime.showPlan(reqId)).toMatchObject({ ok: false, code: 'plan_missing' })
    expect(runtime.showPlan('req-missing')).toMatchObject({ ok: false, code: 'not_found' })

    seedPlan(reqId)
    approve(reqId)
    const view = recordOf(runtime.showPlan(reqId).data, '任务包')
    expect(recordOf(view['plan'], '任务包')['planVersion']).toBe(1)
    expect(recordOf(view['authorization'], '授权')['status']).toBe('approved')
    seedPlan(reqId, 2)
    const specific = recordOf(runtime.showPlan(reqId, 1).data, '任务包')
    expect(recordOf(specific['plan'], '任务包')['planVersion']).toBe(1)
    expect(runtime.showPlan(reqId, 9)).toMatchObject({ ok: false, code: 'plan_missing' })
  })

  it('reports delivery evidence per task', () => {
    const reqId = submit()
    expect(runtime.evidence(reqId)).toMatchObject({ ok: false, code: 'plan_missing' })
    expect(runtime.evidence('req-missing')).toMatchObject({ ok: false, code: 'not_found' })
    seedPlan(reqId)
    deliver(reqId, 't1')
    const view = recordOf(runtime.evidence(reqId).data, '交付证据')
    const evidence = arrayOf(view['evidence'], '交付证据明细')
    expect(evidence).toHaveLength(2)
    expect(recordOf(recordOf(evidence[0], '第一条证据')['artifact'], '第一条制品')['taskId']).toBe(
      't1',
    )
    expect(recordOf(evidence[1], '第二条证据')['artifact']).toBeNull()
  })

  it('lists requests for one requirement or the whole project', () => {
    const reqId = submit()
    runtime.requestOperation({ reqId, action: 'analyze', by: 'owner', source: 't' })
    expect(requestsOf(runtime.listRequests(reqId))).toHaveLength(1)
    expect(requestsOf(runtime.listRequests())).toHaveLength(1)
    expect(requestsOf(runtime.listRequests('req-missing'))).toHaveLength(0)
  })
})

describe('recovery and candidate preconditions', () => {
  it('closes an interrupted claimed request as failed and discards its workspace', () => {
    const reqId = submit()
    runtime.repo.recordRequest({
      requestId: 'rq-interrupted',
      reqId,
      project: 'testproj',
      planVersion: 0,
      action: 'analyze',
      requestedBy: 'owner',
      source: 'test',
      now: '2026-10-23T00:00:02.000Z',
    })
    runtime.repo.claimNextRequest('tester', '2026-10-23T00:00:03.000Z')
    const recovery = runtime.recoverInterrupted('2026-10-23T00:00:04.000Z')
    expect(recovery.interruptedRequests).toEqual(['rq-interrupted'])
    expect(runtime.repo.request('rq-interrupted')?.state).toBe('failed')
    expect(runtime.repo.request('rq-interrupted')?.detail).toContain('一次性工作副本已丢弃')
  })

  it('refuses to build a candidate without admission', async () => {
    expect(await runtime.buildCandidate({ reqId: 'req-missing', by: 'owner' })).toMatchObject({
      ok: false,
      code: 'not_found',
    })
    const reqId = submit()
    expect(await runtime.buildCandidate({ reqId, by: 'owner' })).toMatchObject({
      ok: false,
      code: 'not_admitted',
    })
  })
})

describe('requirement view identity', () => {
  it('derives the candidate identity from delivered artifacts', () => {
    const reqId = submit()
    seedPlan(reqId)
    deliver(reqId, 't1')
    deliver(reqId, 't2')
    const requirement = requireValue(runtime.repo.getRequirement(reqId))
    expect(runtime.requirementView(requirement)).toBeDefined()
  })
})

describe('acceptance rules', () => {
  it('requires materials and rejects legacy acceptance without admission', () => {
    expect(runtime.accept({ reqId: 'req-missing', by: 'owner', source: 't' })).toMatchObject({
      ok: false,
      code: 'not_found',
    })
    const reqId = submit()
    expect(runtime.accept({ reqId, by: 'owner', source: 't' })).toMatchObject({
      ok: false,
      code: 'plan_missing',
    })
    seedPlan(reqId)
    expect(runtime.accept({ reqId, by: 'owner', source: 't' })).toMatchObject({
      ok: false,
      code: 'plan_not_approved',
    })
    approve(reqId)
    expect(runtime.accept({ reqId, by: 'owner', source: 't' })).toMatchObject({
      ok: false,
      code: 'not_delivered',
    })
    deliver(reqId, 't1')
    expect(runtime.accept({ reqId, by: 'owner', source: 't' })).toMatchObject({
      ok: false,
      code: 'not_delivered',
    })
    deliver(reqId, 't2')
    expect(runtime.accept({ reqId, by: 'owner', source: 't' })).toMatchObject({
      ok: false,
      code: 'verification_required',
    })
    verify(reqId)
    expect(runtime.accept({ reqId, by: 'owner', source: 't' })).toMatchObject({
      ok: false,
      code: 'not_admitted',
    })
  })

  it('rejects acceptance once the requirement has moved past the approved version', () => {
    const reqId = submit()
    seedPlan(reqId)
    approve(reqId)
    deliver(reqId, 't1')
    deliver(reqId, 't2')
    runtime.revise({ reqId, text: '修订后需重新规划', by: 'owner', source: 't' })
    expect(runtime.accept({ reqId, by: 'owner', source: 't' })).toMatchObject({
      ok: false,
      code: 'stale_requirement',
    })
  })

  it('binds acceptance to the exact recorded candidate artifact', () => {
    const reqId = submit()
    seedPlan(reqId)
    approve(reqId)
    deliver(reqId, 't1')
    deliver(reqId, 't2')
    verify(reqId)
    const sha = 'a'.repeat(64)
    runtime.repo.recordCandidate({
      reqId,
      planVersion: 1,
      sha256: sha,
      tarball: 'dist/forgeloop.tgz',
      files: [],
      gitHead: 'abc',
      builtAt: '2026-10-23T00:00:04.000Z',
      evidenceDir: 'evidence',
    })
    expect(runtime.accept({ reqId, by: 'owner', source: 't' })).toMatchObject({
      ok: false,
      code: 'artifact_required',
    })
    expect(
      runtime.accept({ reqId, by: 'owner', source: 't', artifactSha256: 'b'.repeat(64) }),
    ).toMatchObject({
      ok: false,
      code: 'artifact_mismatch',
    })
    expect(runtime.accept({ reqId, by: 'owner', source: 't', artifactSha256: sha })).toMatchObject({
      ok: false,
      code: 'not_admitted',
    })
  })
})

describe('execution guards and directory summary', () => {
  it('refuses to execute work for unknown or terminal requirements', async () => {
    const missing: ServiceRequestRecord = runtime.repo.request('nope') ?? {
      requestId: 'rq-x',
      reqId: 'req-missing',
      project: 'testproj',
      planVersion: 0,
      action: 'analyze',
      state: 'pending',
      requestedBy: 'owner',
      source: 'test',
      createdAt: '2026-10-23T00:00:00.000Z',
      resolvedAt: '',
      detail: '',
      owner: '',
      claimedAt: '',
      attempts: 0,
    }
    expect(await runtime.executeRequest(missing, new AbortController().signal)).toEqual({
      state: 'failed',
      detail: '未找到需求 req-missing',
    })

    const reqId = submit()
    runtime.repo.setStatus(reqId, 'accepted')
    const request = {
      ...missing,
      reqId,
      requestId: 'rq-terminal',
    }
    expect((await runtime.executeRequest(request, new AbortController().signal)).state).toBe(
      'failed',
    )
  })

  it('summarizes the records layout and the resolved agent selection', () => {
    const summary = recordOf(runtime.directorySummary(), '目录摘要')
    expect(summary['recordsRoot']).toBe(config.recordsRoot)
    expect(summary['database']).toContain('records.sqlite')
    expect(summary['projectPath']).toBe(dir)
    expect(summary['autoAdvance']).toBe(true)
    expect(summary['agent']).toEqual({ provider: 'fake', model: 'fake' })
  })
})

describe('approval boundaries', () => {
  it('does not reject a Python test command at the boundary gate', () => {
    const reqId = submit()
    seedPlan(reqId, 1, ['python', '-m', 'pytest'])
    const result = runtime.approvePlan({ reqId, planVersion: 1, by: 'owner', source: 'test' })
    // 语言/解释器不再被禁止；通过边界后停在下一道真实门禁（实现前评审）。
    expect(result).toEqual({
      ok: false,
      code: 'plan_review_required',
      message: '任务包 v1 尚未通过测试 Agent 的实现前评审；不能批准进入实现',
    })
  })

  it('rejects an approval for a missing plan or stale requirement version', () => {
    const reqId = submit()
    expect(
      runtime.approvePlan({ reqId, planVersion: 1, by: 'owner', source: 'test' }),
    ).toMatchObject({
      ok: false,
      code: 'plan_missing',
    })
    seedPlan(reqId)
    runtime.revise({ reqId, text: '修订后重新规划', by: 'owner', source: 'test' })
    expect(
      runtime.approvePlan({ reqId, planVersion: 1, by: 'owner', source: 'test' }),
    ).toMatchObject({
      ok: false,
      code: 'stale_requirement',
    })
  })
})

describe('work budget extension', () => {
  it('raises the limit without clearing consumption and unblocks work-hours exhaustion', () => {
    const reqId = submit()
    runtime.repo.ensureBudget(reqId, 7200)
    runtime.repo.chargeBudget(reqId, 7300)
    runtime.repo.setStatus(reqId, 'blocked', '执行工时已用尽；需显式延长或拆分任务')
    const result = extendWorkBudget(runtime.repo, {
      reqId,
      seconds: 3600,
      by: 'owner',
      source: 'test',
    })
    expect(result.ok, result.message).toBe(true)
    const budget = runtime.repo.budget(reqId)
    expect(budget.limit).toBe(7200 + 3600)
    expect(budget.consumedSeconds).toBe(7300)
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('approved')
    expect(runtime.repo.getRequirement(reqId)?.blockedReason).not.toContain('工时已用尽')
  })

  it('refuses invalid durations and terminal requirements', () => {
    const reqId = submit()
    expect(
      extendWorkBudget(runtime.repo, { reqId, seconds: 30, by: 'owner', source: 'test' }),
    ).toMatchObject({
      ok: false,
      code: 'bad_seconds',
    })
    expect(
      extendWorkBudget(runtime.repo, { reqId, seconds: 90000, by: 'owner', source: 'test' }),
    ).toMatchObject({ ok: false, code: 'bad_seconds' })
    runtime.repo.setStatus(reqId, 'accepted')
    expect(
      extendWorkBudget(runtime.repo, { reqId, seconds: 3600, by: 'owner', source: 'test' }),
    ).toMatchObject({
      ok: false,
      code: 'terminal',
    })
  })
})

describe('failure round grants', () => {
  it('adds three rounds for a blocked requirement without clearing history', () => {
    const reqId = submit()
    const before = runtime.repo.grantCount(reqId)
    runtime.repo.setStatus(reqId, 'blocked', '失败轮次额度已用尽；需要追加授权')
    const result = grantFailureRounds(runtime.repo, {
      reqId,
      by: 'owner',
      source: 'test',
      now: '2026-11-02T00:00:00.000Z',
    })
    expect(result.ok, result.message).toBe(true)
    expect(runtime.repo.grantCount(reqId)).toBe(before + 1)
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('approved')
    expect(runtime.repo.getRequirement(reqId)?.blockedReason).toContain('追加授权')
  })

  it('records an unlimited grant with the current clock and rejects a missing requirement', () => {
    expect(
      grantFailureRounds(runtime.repo, { reqId: 'req-missing', by: 'owner', source: 'test' }),
    ).toMatchObject({ ok: false, code: 'not_found' })

    const reqId = submit()
    runtime.repo.setStatus(reqId, 'blocked', '失败轮次额度已用尽；需要追加授权')
    const unlimited = grantFailureRounds(runtime.repo, { reqId, by: 'owner', source: 'test' }, -1)
    expect(unlimited).toMatchObject({ ok: true, data: { addedRounds: 0 } })
    expect(unlimited.message).toContain('MAX')
    expect(runtime.repo.getRequirement(reqId)?.blockedReason).toContain('不限')
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('approved')
  })

  it('refuses grants while the requirement is not blocked or is terminal', () => {
    const reqId = submit()
    expect(grantFailureRounds(runtime.repo, { reqId, by: 'owner', source: 'test' })).toMatchObject({
      ok: false,
      code: 'not_blocked',
    })
    runtime.repo.setStatus(reqId, 'accepted')
    expect(grantFailureRounds(runtime.repo, { reqId, by: 'owner', source: 'test' })).toMatchObject({
      ok: false,
      code: 'terminal',
    })
  })
})
