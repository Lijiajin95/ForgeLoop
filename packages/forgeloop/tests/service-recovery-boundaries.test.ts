import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { evidenceDir, planReviewDir, resolveConfig } from '../src/config.js'
import { candidateIdentityOf, sha256OfText } from '../src/domain/delivery.js'
import * as verification from '../src/domain/verification.js'
import type { AgentRunResult } from '../src/runtime/agent-runner.js'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import {
  structuredPlanOf,
  structuredSpecOf,
  structuredVerificationOf,
  withPromptRequirementSource,
} from './spec-fixture.js'
import { requireValue } from './support/runtime.js'

const reqId = 'req-recovery'
const project = 'runtime-recovery'
const source = 'dsh-session:runtime:input'
const scenario = '离线打开订单列表'
const criterion = '显示本地订单'
const design = {
  scenario,
  acceptance_criterion: criterion,
  method: '断开网络后重新打开',
  required: true,
}
const analysis = structuredSpecOf({
  goal: '离线查看订单',
  scenarios: [scenario],
  acceptance_criteria: [criterion],
  clarifications: [],
})
const plan = structuredPlanOf({
  tasks: [
    {
      task_id: 'query',
      goal: '展示本地订单',
      files: ['docs/query.md'],
      acceptance: criterion,
      test_command: ['node', '--version'],
    },
  ],
})
const review = structuredVerificationOf({
  verdict: 'pass',
  summary: '覆盖离线查询',
  blocking: [],
  findings: [],
  verification_plan: [design],
})
const checkPlan = structuredVerificationOf({ scenarios: [{ ...design, checks: [] }] })

let root = ''
let runtime: ForgeLoopRuntime
let clock = 0
let elapsed = 0
let prompts: string[] = []
let reviews: string[] = []

function response(sessionId: string, transcriptPath: string, text: string): AgentRunResult {
  return {
    status: 'completed',
    text,
    sessionId,
    reason: '',
    durationMs: 1,
    transcriptPath,
    toolCalls: [],
  }
}

beforeEach(async () => {
  clock = Date.parse('2026-12-01T00:00:00.000Z')
  elapsed = 0
  prompts = []
  reviews = []
  root = mkdtempSync(join(tmpdir(), 'forgeloop-service-recovery-'))
  runtime = new ForgeLoopRuntime({
    ctx: {},
    now: () => new Date(clock),
    config: resolveConfig(
      {
        project,
        projectPath: root,
        recordsRoot: join(root, '.forgeloop'),
        owner: 'owner',
        autoAdvance: false,
        autonomy: {
          enabled: true,
          allowAnySource: false,
          requireOwner: true,
          allowCodeCommit: true,
        },
      },
      root,
    ),
    runner: {
      run: (request) => {
        if (request.phase === 'plan-review') reviews.push(request.prompt)
        const text =
          request.phase === 'planning'
            ? plan
            : request.phase === 'plan-review'
              ? review
              : withPromptRequirementSource(request.prompt, analysis)
        return Promise.resolve(response('session-' + request.role, request.transcriptPath, text))
      },
      open: (request) => {
        const sessionId = request.sessionId ?? 'session-verify'
        return Promise.resolve({
          sessionId,
          close: () => Promise.resolve(),
          send: (turn) => {
            if (request.role === 'verify')
              return Promise.resolve(response(sessionId, turn.transcriptPath, checkPlan))
            if (turn.transcriptPath.endsWith('-summary.jsonl'))
              return Promise.resolve(response(sessionId, turn.transcriptPath, '停止，保留现场'))
            prompts.push(turn.prompt)
            clock += elapsed
            return Promise.resolve({
              ...response(sessionId, turn.transcriptPath, ''),
              status: 'aborted' as const,
              reason: '本轮停止',
            })
          },
        })
      },
    },
  })
  runtime.repo.submit({
    reqId,
    project,
    text: '离线查看订单列表',
    submittedBy: 'owner',
    source,
    now: runtime.now(),
  })
  const analyzed = await runtime.analyzeRequirement(reqId)
  expect(analyzed.ok, analyzed.message).toBe(true)
  expect(runtime.repo.latestAdmission(reqId)?.decision).toBe('admit')
})

afterEach(() => {
  vi.restoreAllMocks()
  runtime.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

async function run(action: 'plan' | 'advance') {
  const { request } = runtime.repo.recordRequest({
    requestId: 'request-' + action,
    reqId,
    planVersion: action === 'plan' ? 0 : 1,
    action,
    project,
    source,
    requestedBy: 'owner',
    now: runtime.now(),
  })
  const result = await runtime.executeRequest(request, new AbortController().signal)
  runtime.repo.resolveRequest(request.requestId, result.state, result.detail, runtime.now())
  return result
}

describe('service recovery boundaries', () => {
  it('includes a historical approval but does not attribute it to a later plan version', async () => {
    expect((await run('plan')).state).toBe('done')
    const first = requireValue(runtime.repo.latestTaskPlan(reqId))
    runtime.repo.recordPlanApproval({
      requirementId: reqId,
      planVersion: 1,
      approvedBy: 'owner',
      approvedAt: runtime.now(),
      source: 'fixture',
    })
    runtime.repo.recordTaskPlan({ ...first, taskPlanId: 'new-plan', planVersion: 2 })
    const result = await runtime.impact(reqId)
    expect(result.data).toMatchObject({
      facts: {
        summary: { plans: 2, approvals: 1 },
        approvals: [{ planVersion: 1, requirementVersion: 1 }],
      },
    })
    expect(runtime.repo.planApproval(reqId, 2)).toBeNull()
  })

  it('marks verification stale if an older artifact snapshot omits the baseline commit', async () => {
    expect((await run('plan')).state).toBe('done')
    const baselineCommit = 'a'.repeat(40)
    const hash = 'b'.repeat(64)
    runtime.repo.recordTaskArtifact({
      requirementId: reqId,
      planVersion: 1,
      taskId: 'query',
      candidateSha256: hash,
      testEvidenceSha256: 'c'.repeat(64),
      reviewSha256: 'd'.repeat(64),
      acceptance: criterion,
      authorizationSource: 'system:admission',
      baselineCommit,
      recordedAt: runtime.now(),
    })

    runtime.repo.recordEvidence({
      requirementId: reqId,
      planVersion: 1,
      taskId: 'query',
      baselineCommit,
      workspacePath: root,
      candidatePath: join(root, 'query.diff'),
      testLogPath: join(root, 'query.log'),
      reviewPath: join(root, 'query-review.json'),
      devSession: 'development',
      reviewSession: 'verify',
      recordedAt: runtime.now(),
    })
    const identity = candidateIdentityOf({
      planVersion: 1,
      requirementVersion: 1,
      baselineCommit,
      candidateHashes: [hash],
    })
    runtime.repo.recordVerification({
      requirementId: reqId,
      planVersion: 1,
      requirementVersion: 1,
      candidateSha256: identity,
      workspaceSha256: 'workspace',
      verdict: 'pass',
      reportJson: '{}',
      reportPath: 'report.json',
      reportSha256: 'e'.repeat(64),
      evidenceDir: 'evidence',
      sessionId: 'verify',
      verifiedAt: runtime.now(),
    })
    expect(runtime.status(reqId).data).toMatchObject({ verification: { fresh: true } })
    const historical = runtime.repo.taskArtifacts(reqId, 1)
    Reflect.deleteProperty(requireValue(historical[0]), 'baselineCommit')
    vi.spyOn(runtime.repo, 'taskArtifacts').mockReturnValueOnce(historical)
    expect(runtime.status(reqId).data).toMatchObject({
      verification: { fresh: false, candidateSha256: identity },
    })
    expect(runtime.status(reqId).data).toMatchObject({ verification: { fresh: true } })
  })

  it('binds the review to the submitted plan when a read immediately after writing it misses', async () => {
    const plans = vi.spyOn(runtime.repo, 'recordTaskPlan')
    vi.spyOn(runtime.repo, 'taskPlan').mockReturnValueOnce(null)
    const result = await run('plan')
    expect(result.state, result.detail).toBe('done')
    const submitted = requireValue(plans.mock.calls[0]?.[0])
    const recorded = requireValue(runtime.repo.planReview(reqId, 1))
    expect(recorded.verdict).toBe('pass')
    expect(recorded.planSha256).toBe(sha256OfText(JSON.stringify(submitted)))
    expect(sha256OfText(readFileSync(recorded.reportPath, 'utf8'))).toBe(recorded.reportSha256)
    expect(runtime.repo.planApproval(reqId, 1)).toBeNull()
  })

  it('retains the proposed plan without a review record when both parses fail without diagnostic text', async () => {
    vi.spyOn(verification, 'parsePlanReview').mockImplementation(() => {
      throw new Error()
    })
    const result = await run('plan')
    expect(result.state).toBe('done')
    expect(result.detail).toContain('实现前评审只记录')
    expect(reviews).toHaveLength(2)
    expect(reviews[1]).toContain('上一次输出无法解析')
    expect(runtime.repo.latestTaskPlan(reqId)?.planVersion).toBe(1)
    expect(runtime.repo.planReview(reqId, 1)).toBeNull()
    expect(existsSync(join(planReviewDir(runtime.config, reqId, 1), 'plan-review.json'))).toBe(
      false,
    )
    expect(runtime.repo.planApproval(reqId, 1)).toBeNull()
  })

  it.each([
    { milliseconds: 0, seconds: 7, log: '   \n  ' },
    { milliseconds: -3000, seconds: 7, log: '\t\n' },
    { milliseconds: 2600, seconds: 10, log: '断言失败：缺少本地订单' },
  ])(
    'preserves previously recorded execution time after a $milliseconds ms turn',
    async ({ milliseconds, seconds, log }) => {
      const git = (...args: string[]) => execFileSync('git', args, { cwd: root })
      git('init', '-q')
      git('config', 'user.name', 'Test')
      git('config', 'user.email', 'test@example.invalid')
      writeFileSync(join(root, '.gitignore'), '.forgeloop/\n')
      git('add', '.gitignore')
      git('commit', '-qm', 'baseline')
      const planned = await run('plan')
      expect(planned.state, planned.detail).toBe('done')
      runtime.repo.recordTaskRun({
        requirementId: reqId,
        planVersion: 1,
        taskId: 'query',
        state: 'failed',
        reason: '离线查询失败',
        executedSeconds: 7,
        updatedAt: runtime.now(),
      })
      const folder = evidenceDir(runtime.config, reqId, 1, 'query')
      mkdirSync(folder, { recursive: true })
      writeFileSync(join(folder, 'formal-test.log'), log)
      elapsed = milliseconds
      const result = await run('advance')
      expect(result.state).toBe('failed')
      expect(result.detail).toContain('本轮停止')
      expect(prompts).toHaveLength(1)
      expect(prompts[0]).toContain('上一次任务运行（failed）：离线查询失败')
      if (log.trim()) expect(prompts[0]).toContain('上一次正式测试日志尾部：\n' + log)
      else expect(prompts[0]).not.toContain('上一次正式测试日志尾部')
      expect(runtime.repo.taskRuns(reqId, 1)).toMatchObject([
        { taskId: 'query', state: 'blocked', executedSeconds: seconds },
      ])
      expect(runtime.repo.taskArtifact(reqId, 1, 'query')).toBeNull()
    },
  )
})
