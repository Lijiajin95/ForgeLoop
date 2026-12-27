import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { resolveConfig, verificationAttemptDir, type ForgeLoopConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { VerificationPipeline } from '../src/runtime/verification-pipeline.js'
import { reviewFacts } from '../src/runtime/review-facts.js'
import { candidateIdentityOf, sha256OfText } from '../src/domain/delivery.js'
import type { TaskPlan } from '../src/domain/task-plan.js'

const REQ_ID = 'req-scenario-review'
const NOW = '2026-12-07T00:00:00.000Z'
const SIGNAL = new AbortController().signal
const PLAN: TaskPlan = {
  taskPlanId: 'plan-review',
  requirementId: REQ_ID,
  project: 'demo',
  planVersion: 1,
  requirementVersion: 1,
  createdAt: NOW,
  tasks: [
    {
      taskId: 'a',
      goal: '写文档',
      files: ['docs/a.md'],
      acceptance: '文档存在',
      testCommand: ['node', '-e', '0'],
      dependsOn: [],
      limits: { limitSeconds: -1, maxFailureRounds: 2 },
      authorizationSource: 'plan-approval:owner',
    },
  ],
}

let root = ''
let config: ForgeLoopConfig
let repo: Repository

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-scenario-review-'))
  config = resolveConfig(
    {
      project: 'demo',
      projectPath: root,
      recordsRoot: join(root, '.forgeloop'),
      owner: 'owner',
      pollSeconds: 1,
      agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
      formalTestTimeoutSeconds: 30,
    },
    root,
  )
  repo = new Repository(Database.open(join(root, 'records.sqlite')))
})

afterEach(() => {
  repo.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

function identityOf(plan: TaskPlan, artifacts: ReturnType<Repository['taskArtifacts']>): string {
  return candidateIdentityOf({
    planVersion: plan.planVersion,
    requirementVersion: plan.requirementVersion,
    baselineCommit: artifacts[0]?.baselineCommit ?? '',
    candidateHashes: artifacts.map((artifact) => artifact.candidateSha256),
  })
}

function seedState(): string {
  repo.submit({
    reqId: REQ_ID,
    project: 'demo',
    text: '交付文档',
    submittedBy: 'owner',
    source: 'test',
    now: NOW,
  })
  repo.recordAnalysis({
    reqId: REQ_ID,
    analysisVersion: 1,
    requirementVersion: 1,
    goal: '交付文档',
    scenarios: ['候选按文档交付'],
    acceptanceCriteria: ['命令输出证明候选可用'],
    clarifications: [],
    createdAt: NOW,
  })
  repo.recordTaskArtifact({
    requirementId: REQ_ID,
    planVersion: 1,
    taskId: 'a',
    candidateSha256: 'candidate-a',
    testEvidenceSha256: 'test-a',
    reviewSha256: 'review-a',
    acceptance: '文档存在',
    authorizationSource: 'plan-approval:owner',
    recordedAt: NOW,
    baselineCommit: 'base',
  })
  return identityOf(PLAN, repo.taskArtifacts(REQ_ID, 1))
}

function seedVerification(
  candidateSha256: string,
  verdict: 'pass' | 'block' = 'pass',
): { reportPath: string; reportSha256: string } {
  const dir = verificationAttemptDir(config, {
    reqId: REQ_ID,
    planVersion: 1,
    candidateSha256,
    attemptNumber: 1,
  })
  mkdirSync(dir, { recursive: true })
  const reportPath = join(dir, 'verification.json')
  const reportJson = `${JSON.stringify({
    kind: 'verification',
    reqId: REQ_ID,
    planVersion: 1,
    requirementVersion: 1,
    candidateSha256,
    verdict,
    summary: '候选通过独立测试',
    blocking: verdict === 'block' ? ['未通过'] : [],
    scenarios: [],
  })}\n`
  writeFileSync(reportPath, reportJson, 'utf8')
  const reportSha256 = sha256OfText(reportJson)
  repo.recordVerification({
    requirementId: REQ_ID,
    planVersion: 1,
    candidateSha256,
    requirementVersion: 1,
    workspaceSha256: 'tree',
    verdict,
    reportJson,
    reportPath,
    reportSha256,
    evidenceDir: dir,
    sessionId: 'session-verify',
    verifiedAt: NOW,
  })
  return { reportPath, reportSha256 }
}

function seedBusinessReview(
  candidateSha256: string,
  verificationSha256: string,
  reportPath: string,
  materialize: boolean,
): void {
  const reportJson = `${JSON.stringify({
    kind: 'business-review',
    verdict: 'pass',
    summary: '业务通过',
    blocking: [],
  })}\n`
  if (materialize) writeFileSync(reportPath, reportJson, 'utf8')
  repo.recordBusinessReview({
    requirementId: REQ_ID,
    planVersion: 1,
    candidateSha256,
    requirementVersion: 1,
    verificationSha256,
    verdict: 'pass',
    reportJson,
    reportPath,
    reportSha256: sha256OfText(reportJson),
    sessionId: 'session-business',
    reviewedAt: NOW,
  })
}

function pipelineFor(authorized = true): VerificationPipeline {
  return new VerificationPipeline({
    config,
    repo,
    now: () => NOW,
    charge: () => undefined,
    ctx: {},
    runner: {
      run: () => {
        throw new Error('不应启动模型')
      },
    },
    formalTest: () => {
      throw new Error('不应执行命令')
    },
    candidateIdentity: identityOf,
    requireAuthorizedPlan: () =>
      authorized
        ? { ok: true, value: { plan: PLAN } }
        : { ok: false, result: { ok: false, code: 'blocked', message: '任务包尚未批准' } },
    applyDiffFile: () => {
      throw new Error('不应应用补丁')
    },
    openBlackBoxSession: () => {
      throw new Error('黑盒路径未使用')
    },
    verifyCandidateBlackBox: () => {
      throw new Error('黑盒路径未使用')
    },
  })
}

describe('review facts command boundaries', () => {
  it('skips array command entries and keeps later valid commands', () => {
    const log = join(root, 'smoke.log')
    writeFileSync(log, 'verified ok\n', 'utf8')
    const report = join(root, 'verification.json')
    writeFileSync(
      report,
      JSON.stringify({
        commands: [[], ['label', log], { label: 'smoke', logPath: log }],
      }),
      'utf8',
    )
    const outcome = reviewFacts(report)
    expect(outcome.ok).toBe(true)
    if (outcome.ok) {
      expect(outcome.facts).toHaveLength(1)
      expect(outcome.facts[0]?.label).toBe('smoke')
    }
  })
})

describe('business review persisted verification boundaries', () => {
  it('rejects a stored blocking verification before starting review', async () => {
    const candidateSha256 = seedState()
    seedVerification(candidateSha256, 'block')
    const outcome = await pipelineFor().executeBusinessReview(REQ_ID, SIGNAL)
    expect(outcome).toEqual({ state: 'failed', detail: '独立测试未通过；不能做业务终审' })
    expect(repo.businessReview(REQ_ID, 1)).toBeNull()
  })

  it('rejects a verification report whose contents no longer match the recorded digest', async () => {
    const candidateSha256 = seedState()
    const { reportPath } = seedVerification(candidateSha256)
    writeFileSync(reportPath, '{"verdict":"pass","tampered":true}\n', 'utf8')
    const outcome = await pipelineFor().executeBusinessReview(REQ_ID, SIGNAL)
    expect(outcome).toEqual({
      state: 'failed',
      detail: '独立测试报告文件缺失或摘要不一致；不能做业务终审',
    })
  })

  it('rejects stored business reviews bound to stale verification or missing report files', async () => {
    const candidateSha256 = seedState()
    const { reportSha256 } = seedVerification(candidateSha256)
    seedBusinessReview(
      candidateSha256,
      'stale-verification-sha',
      join(root, 'business-review.json'),
      true,
    )
    const pipeline = pipelineFor()
    const expected = {
      state: 'failed',
      detail: '业务终审报告缺失、摘要不一致或未绑定当前独立测试；需重新终审',
    }
    expect(await pipeline.executeBusinessReview(REQ_ID, SIGNAL)).toEqual(expected)
    seedBusinessReview(candidateSha256, reportSha256, join(root, 'missing-review.json'), false)
    expect(await pipeline.executeBusinessReview(REQ_ID, SIGNAL)).toEqual(expected)
  })

  it('rejects black-box verification before workspace setup when the plan is unauthorized', async () => {
    seedState()
    const outcome = await pipelineFor(false).executeVerificationBlackBox(REQ_ID, SIGNAL)
    expect(outcome).toEqual({ state: 'failed', detail: '任务包尚未批准' })
    expect(repo.verification(REQ_ID, 1)).toBeNull()
  })
})
