import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { controlAwareFormalTest, registerSmokeControl } from './control-fixture.js'
import { ForgeLoopRuntime, type AgentLike } from '../src/runtime/service.js'
import { resolveConfig } from '../src/config.js'
import type {
  AgentOpenRequest,
  AgentRunRequest,
  AgentRunResult,
} from '../src/runtime/agent-runner.js'
import { COMMITTED } from '../src/domain/status.js'
import { Database } from '../src/records/db.js'
import { IssueStore } from '../src/records/issues.js'
import {
  buildRequirementIssue,
  nextIssueAttempt,
  ISSUE_FIXED,
  ISSUE_OPEN,
  ISSUE_RESOLVED,
  ISSUE_STAGE_VERIFICATION,
  type RequirementIssue,
  type RequirementIssueEvidence,
} from '../src/domain/issue.js'
import {
  structuredSpecOf,
  structuredPlanOf,
  structuredVerificationOf,
  structuredReviewOf,
  withPromptRequirementSource,
} from './spec-fixture.js'
import { requireValue, stringFieldOf } from './support/runtime.js'
import { asyncResult } from './support/runtime.js'

const SCENARIO = '需求功能可用'
const CRITERION = '命令输出证明功能可用'
const SMOKE = 'verified ok'

let project = ''
let runtime: ForgeLoopRuntime

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function makeProject(): Promise<string> {
  return asyncResult(() => {
    const dir = mkdtempSync(join(tmpdir(), 'forgeloop-issue-loop-'))
    git(dir, ['init', '-q'])
    git(dir, ['config', 'user.email', 'test@example.com'])
    git(dir, ['config', 'user.name', 'Test'])
    writeFileSync(join(dir, '.gitignore'), '.forgeloop/\n')
    writeFileSync(join(dir, 'README.md'), 'fixture\n')
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-qm', 'base'])
    return dir
  })
}

function result(request: { role: string; transcriptPath: string }, text: string): AgentRunResult {
  mkdirSync(dirname(request.transcriptPath), { recursive: true })
  writeFileSync(request.transcriptPath, '{}\n', 'utf8')
  return {
    status: 'completed',
    text,
    sessionId: `session-fake-${request.role}`,
    reason: '',
    transcriptPath: request.transcriptPath,
    durationMs: 1,
    toolCalls: [],
  }
}

const ANALYSIS = structuredSpecOf({
  goal: '实现一个可验证的小功能',
  scenarios: [SCENARIO],
  acceptance_criteria: [CRITERION],
  clarifications: [],
})

const PLAN = structuredPlanOf({
  tasks: [
    {
      task_id: 'a',
      goal: '实现功能 A',
      files: ['docs/a.md'],
      acceptance: CRITERION,
      test_command: ['node', '-e', 'process.exit(0)'],
    },
    {
      task_id: 'b',
      goal: '实现功能 B',
      files: ['docs/b.md'],
      depends_on: ['a'],
      acceptance: CRITERION,
      test_command: ['node', '-e', 'process.exit(0)'],
    },
  ],
})

const BUSINESS_REVIEW = structuredReviewOf({
  verdict: 'pass',
  summary: '业务场景通过',
  findings: [],
  blocking: [],
  scenarios: [{ scenario: SCENARIO, status: 'pass', evidence: SMOKE, commands: ['smoke'] }],
  acceptance: [{ criterion: CRITERION, status: 'pass', evidence: SMOKE, commands: ['smoke'] }],
})

/** 需求说明派生的测试方案：候选修复前命令退出码 1，修复后输出 SMOKE。 */
function verificationPlan(fail: boolean): string {
  const repaired =
    "const fs=require('node:fs');const t=fs.existsSync('docs/a.md')?fs.readFileSync('docs/a.md','utf8'):'';if(t.startsWith('fixed')){console.log('verified ok');process.exit(0)}console.error('AssertionError: expected fixed content, got broken');process.exit(1)"
  return structuredVerificationOf({
    scenarios: [
      {
        scenario: SCENARIO,
        acceptance_criterion: CRITERION,
        method: '运行冒烟命令并核对输出',
        required: true,
        checks: [
          {
            label: 'smoke',
            argv: ['node', '-e', fail ? repaired : `console.log('${SMOKE}')`],
            expected_output: SMOKE,
          },
        ],
      },
    ],
  })
}

/**
 * 前 N 次测试执行判阻断，之后通过；研发修复回合写真实文件改动。
 * 同一个测试会话通过工具执行方案命令，程序按退出码判定。
 */
function repairContent(executions: number, failUntil: number): string {
  return executions >= failUntil ? `fixed ${Date.now()}\n` : `repair ${executions} ${Date.now()}\n`
}

type TurnKind =
  | 'verify-plan'
  | 'verify-tools'
  | 'dev-plan'
  | 'dev-task'
  | 'dev-repair'
  | 'verify-business'
  | 'unexpected'

function turnKindOf(request: AgentOpenRequest, prompt: string): TurnKind {
  if (request.role === 'verify') {
    if (prompt.includes('现在只依据需求说明')) return 'verify-plan'
    if (prompt.includes('你必须使用工具')) return 'verify-tools'
    if (prompt.includes('业务验收')) return 'verify-business'
    return 'unexpected'
  }
  if (request.role === 'dev') {
    if (prompt.includes('技术方案与研发任务拆解')) return 'dev-plan'
    if (prompt.includes('当前任务：')) return 'dev-task'
    if (prompt.includes('发现缺陷')) return 'dev-repair'
  }
  return 'unexpected'
}

function writeDevTask(request: AgentOpenRequest, turn: { prompt: string }): string {
  const taskId = /当前任务：(.+)/.exec(turn.prompt)?.[1]?.trim() ?? 'a'
  mkdirSync(join(request.cwd, 'docs'), { recursive: true })
  writeFileSync(join(request.cwd, `docs/${taskId}.md`), `content ${Date.now()}\n`)
  return 'done'
}

function fakeRunner(
  options: { failVerifications?: number; repairNoChange?: boolean } = {},
): AgentLike {
  const failUntil = options.failVerifications ?? 0
  let executions = 0
  const executeChecks = async (turn: {
    prompt: string
    transcriptPath: string
  }): Promise<string> => {
    const reqId = /需求身份：(\S+)/.exec(turn.prompt)?.[1] ?? ''
    const labels = [...turn.prompt.matchAll(/- label: (.+)/g)].map((match) =>
      requireValue(match[1]).trim(),
    )
    for (const label of labels) {
      const outcome = await runtime.runVerificationCheck(reqId, label)
      if (!outcome.ok) throw new Error(outcome.text)
      executions += 1
    }
    await registerSmokeControl(runtime, reqId, labels[0] ?? 'smoke')
    return JSON.stringify({ executed: labels, summary: 'executed' })
  }
  const repairDefect = (request: AgentOpenRequest): string => {
    if (options.repairNoChange === true) return 'no change'
    // 验证次数没有达到目标前，修复回合只产生“仍在失败”的候选；达到后才真正修好。
    writeFileSync(join(request.cwd, 'docs/a.md'), repairContent(executions, failUntil))
    return 'fixed'
  }
  const session = (request: AgentOpenRequest) => ({
    sessionId: `session-fl-${request.role}-test`,
    async send(turn: { prompt: string; transcriptPath: string }): Promise<AgentRunResult> {
      const reply = (text: string): AgentRunResult => ({
        status: 'completed',
        text,
        sessionId: `session-fl-${request.role}-test`,
        reason: '',
        transcriptPath: turn.transcriptPath,
        durationMs: 1,
        toolCalls: [],
      })
      switch (turnKindOf(request, turn.prompt)) {
        case 'verify-plan':
          return reply(verificationPlan(executions < failUntil))
        case 'verify-tools':
          return reply(await executeChecks(turn))
        case 'dev-plan':
          return reply(PLAN)
        case 'dev-task':
          return reply(writeDevTask(request, turn))
        case 'dev-repair':
          return reply(repairDefect(request))
        case 'verify-business':
          return reply(BUSINESS_REVIEW)
        case 'unexpected':
          throw new Error(`unexpected role ${request.role}`)
      }
    },
    close() {
      return asyncResult(() => {})
    },
  })
  return {
    run(request: AgentRunRequest) {
      return asyncResult(() => {
        if (request.role === 'product')
          return result(request, withPromptRequirementSource(request.prompt, ANALYSIS))
        if (request.role === 'dev' && request.prompt.includes('技术方案与研发任务拆解')) {
          return result(request, PLAN)
        }
        throw new Error(`unexpected single-turn role ${request.role}`)
      })
    },
    open(request: AgentOpenRequest) {
      return asyncResult(() => {
        return session(request)
      })
    },
  }
}

function makeRuntime(runner: AgentLike = fakeRunner()): ForgeLoopRuntime {
  const config = resolveConfig(
    {
      project: 'demo',
      projectPath: project,
      recordsRoot: join(project, '.forgeloop'),
      owner: 'owner',
      pollSeconds: 1,
      autoAdvance: true,
      agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
      formalTestTimeoutSeconds: 30,
      maxTaskAttempts: 2,
      // 默认不限失败轮次；这些用例按“每份授权 3 轮”验证重试与额度用尽。
      failureRoundsPerGrant: 3,
      maxVerificationAttempts: 3,
      autonomy: {
        enabled: true,
        allowCodeCommit: true,
        commitCheckCommand: ['node', '-e', 'console.log("full-suite")'],
      },
    },
    project,
  )
  return new ForgeLoopRuntime({ ctx: {}, config, runner, formalTest: controlAwareFormalTest })
}

async function runNext(reqId: string, action: 'analyze' | 'advance') {
  const claimed = runtime.repo.claimNextRequest('test-owner', new Date().toISOString())
  expect(claimed).not.toBeNull()
  expect(requireValue(claimed).reqId).toBe(reqId)
  expect(requireValue(claimed).action).toBe(action)
  const outcome = await runtime.executeRequest(requireValue(claimed), new AbortController().signal)
  runtime.repo.resolveRequest(
    requireValue(claimed).requestId,
    outcome.state,
    outcome.detail,
    new Date().toISOString(),
  )
  return outcome
}

async function analyzeRequirement(): Promise<string> {
  const submitted = runtime.submit({
    text: '实现一个可验证的小功能',
    by: 'owner',
    source: 'dsh-session:sess-issue:msg-1',
  })
  expect(submitted.ok, submitted.message).toBe(true)
  const reqId = stringFieldOf(submitted.data, 'reqId')
  expect((await runNext(reqId, 'analyze')).state).toBe('done')
  runtime.autoQueueRequests()
  return reqId
}

beforeEach(async () => {
  project = await makeProject()
  runtime = makeRuntime()
})

afterEach(() => {
  runtime.close()
  rmSync(project, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('verification failure issue loop', () => {
  it('creates an internal issue with logs, environment and requirement link, then re-verifies after repair', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner({ failVerifications: 1 }))
    const reqId = await analyzeRequirement()

    const advance = await runNext(reqId, 'advance')
    expect(advance.state, advance.detail).toBe('done')
    expect(runtime.repo.getRequirement(reqId)?.status).toBe(COMMITTED)

    const issues = runtime.issues.issuesFor(reqId)
    expect(issues).toHaveLength(1)
    const issue = requireValue(issues[0])
    expect(issue).toMatchObject({
      requirementId: reqId,
      project: 'demo',
      attempt: 1,
      stage: 'verification',
      status: 'resolved',
    })
    expect(issue.resolvedAt).not.toBe('')
    expect(issue.verificationSha256).toMatch(/^[0-9a-f]{64}$/)
    expect(issue.candidateSha256).toMatch(/^[0-9a-f]{64}$/)

    // 证据包含测试命令、退出码、日志路径、环境与状态。
    expect(
      issue.evidence.blocking.some((entry) => entry.startsWith('测试命令失败：smoke（退出码 1）')),
    ).toBe(true)
    expect(issue.evidence.commands).toHaveLength(1)
    expect(issue.evidence.commands[0]).toMatchObject({
      label: 'smoke',
      exitCode: 1,
      timedOut: false,
    })
    expect(issue.evidence.commands[0]?.logPath).not.toBe('')
    expect(existsSync(requireValue(issue.evidence.commands[0]).logPath)).toBe(true)
    expect(issue.evidence.logs).toContain(requireValue(issue.evidence.commands[0]).logPath)
    expect(issue.evidence.logs).toContain(issue.evidence.environment.verificationReportPath)
    expect(existsSync(issue.evidence.environment.verificationReportPath)).toBe(true)
    expect(issue.evidence.environment).toMatchObject({
      project: 'demo',
      projectPath: project,
      platform: process.platform,
      nodeVersion: process.version,
      pid: process.pid,
      requirementVersion: 1,
      planVersion: 1,
      candidateSha256: issue.candidateSha256,
    })
    expect(issue.evidence.environment.devWorkspace).toBe(
      runtime.repo.requirementDevSession(reqId, 1)?.workspace,
    )
    expect(issue.evidence.state).toMatchObject({
      attempt: 1,
      stage: 'verification',
      verificationVerdict: 'block',
    })

    // 验证历史累积；问题单与验证结果都能反查需求。
    const verifications = runtime.repo.verificationsFor(reqId)
    expect(verifications.map((verification) => verification.verdict)).toEqual(['block', 'pass'])
    expect(runtime.issues.get(issue.issueId)?.requirementId).toBe(reqId)
    expect(
      runtime.repo.verificationForCandidate(reqId, 1, issue.candidateSha256)?.requirementId,
    ).toBe(reqId)
    expect(runtime.repo.failureRounds(reqId).some((round) => round.stage === 'verification')).toBe(
      true,
    )
  })

  it('keeps retrying without a failure quota and accumulates attempts and verification history', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner({ failVerifications: 3 }))
    const reqId = await analyzeRequirement()

    const first = await runNext(reqId, 'advance')
    expect(first.state, first.detail).toBe('done')
    expect(runtime.repo.getRequirement(reqId)?.status).toBe(COMMITTED)

    const issues = runtime.issues.issuesFor(reqId)
    expect(issues.map((issue) => issue.attempt)).toEqual([1, 2, 3])
    expect(issues.every((issue) => issue.status === 'resolved')).toBe(true)
    expect(runtime.repo.failureRounds(reqId)).toHaveLength(3)
    const verifications = runtime.repo.verificationsFor(reqId)
    expect(verifications).toHaveLength(4)
    expect(verifications.filter((verification) => verification.verdict === 'block')).toHaveLength(3)
    expect(verifications.filter((verification) => verification.verdict === 'pass')).toHaveLength(1)
    for (const issue of issues) {
      expect(issue.verificationSha256).not.toBe('')
      expect(issue.candidateSha256).not.toBe('')
      expect(
        runtime.repo
          .verificationsFor(reqId)
          .some((verification) => verification.reportSha256 === issue.verificationSha256),
      ).toBe(true)
    }
  })

  it('stops one advance at the automatic repair limit and leaves the rest to automatic retry', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner({ failVerifications: 99 }))
    const reqId = await analyzeRequirement()

    expect((await runNext(reqId, 'advance')).state).toBe('failed')
    const issues = runtime.issues.issuesFor(reqId)
    expect(issues).toHaveLength(4)
    expect(issues.map((issue) => issue.attempt)).toEqual(
      Array.from({ length: 4 }, (_, index) => index + 1),
    )
    expect(issues[3]?.status).toBe('open')
    expect(runtime.repo.failureRounds(reqId)).toHaveLength(4)
    expect(runtime.issues.latestOpen(reqId)?.attempt).toBe(4)
    expect(runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())).toContain(reqId)
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('blocked')
  })

  it('keeps the issue open when the repair round produces no change and retries automatically', async () => {
    runtime.close()
    runtime = makeRuntime(fakeRunner({ failVerifications: 1, repairNoChange: true }))
    const reqId = await analyzeRequirement()

    const advance = await runNext(reqId, 'advance')
    expect(advance.state).toBe('failed')
    expect(advance.detail).toContain('定向修复未完成')

    const issues = runtime.issues.issuesFor(reqId)
    expect(issues).toHaveLength(1)
    expect(issues[0]?.status).toBe('open')
    expect(
      issues[0]?.evidence.blocking.some((entry) =>
        entry.startsWith('测试命令失败：smoke（退出码 1）'),
      ),
    ).toBe(true)
    expect(runtime.autoQueueRequests(new Date(Date.now() + 31_000).toISOString())).toContain(reqId)
    expect(runtime.issues.latestOpen(reqId)?.issueId).toBe(issues[0]?.issueId)
  })
})

function issueEvidenceFor(attempt: number): RequirementIssueEvidence {
  return {
    blocking: ['测试命令退出码 1'],
    summary: '候选未满足需求',
    commands: [
      {
        label: 'smoke',
        argv: ['node', '-e', 'process.exit(1)'],
        exitCode: 1,
        timedOut: false,
        aborted: false,
        logPath: '/tmp/verification-1-smoke.log',
        logSha256: 'c'.repeat(64),
        durationMs: 5,
      },
    ],
    logs: ['/tmp/verification-1-smoke.log', '/tmp/verification.json'],
    environment: {
      project: 'demo',
      projectPath: '/tmp/demo',
      platform: 'linux',
      nodeVersion: 'v22',
      pid: 1,
      hostname: 'host',
      pluginVersion: '0.0.2',
      requirementStatus: 'verifying',
      requirementVersion: 1,
      planVersion: 1,
      candidateSha256: 'a'.repeat(64),
      candidateVersion: 1,
      candidateDiffPath: '/tmp/candidate.diff',
      verificationReportPath: '/tmp/verification.json',
      verificationReportSha256: 'e'.repeat(64),
      verificationEvidenceDir: '/tmp/verification',
      devWorkspace: '/tmp/dev',
    },
    state: { attempt, stage: ISSUE_STAGE_VERIFICATION, verificationVerdict: 'block' },
  }
}

function validIssue(overrides: Partial<RequirementIssue> = {}): RequirementIssue {
  return {
    issueId: 'issue-1',
    requirementId: 'req-1',
    project: 'demo',
    attempt: 1,
    stage: ISSUE_STAGE_VERIFICATION,
    status: ISSUE_OPEN,
    summary: '独立测试阻断',
    evidence: issueEvidenceFor(1),
    verificationSha256: 'e'.repeat(64),
    candidateSha256: 'a'.repeat(64),
    createdAt: '2026-10-31T00:00:00.000Z',
    updatedAt: '2026-10-31T00:00:00.000Z',
    resolvedAt: '',
    ...overrides,
  }
}

function invalidIssue(overrides: Record<string, unknown>): RequirementIssue {
  return Object.assign(validIssue(), overrides)
}

describe('internal issue model and store', () => {
  it('validates issue fields and computes the next attempt without resetting history', () => {
    const built = buildRequirementIssue(validIssue())
    expect(built).toMatchObject({ issueId: 'issue-1', attempt: 1, status: ISSUE_OPEN })
    expect(buildRequirementIssue(validIssue({ issueId: ' issue-trimmed ' })).issueId).toBe(
      'issue-trimmed',
    )

    expect(() => buildRequirementIssue(validIssue({ attempt: 0 }))).toThrow('attempt 必须是正整数')
    expect(() => buildRequirementIssue(validIssue({ attempt: 1.5 }))).toThrow(
      'attempt 必须是正整数',
    )
    expect(() => buildRequirementIssue(invalidIssue({ status: 'bad' }))).toThrow('问题单状态未知')
    expect(() => buildRequirementIssue(invalidIssue({ stage: 'bad' }))).toThrow('问题单阶段未知')
    expect(() => buildRequirementIssue(validIssue({ issueId: '  ' }))).toThrow('issueId 不能为空')
    expect(() =>
      buildRequirementIssue(validIssue({ evidence: { ...issueEvidenceFor(1), blocking: ['  '] } })),
    ).toThrow('阻断项必须是非空字符串数组')

    expect(nextIssueAttempt([])).toBe(1)
    expect(nextIssueAttempt([validIssue(), validIssue({ issueId: 'issue-3', attempt: 3 })])).toBe(4)
  })

  it('stores issues idempotently and updates the lifecycle without losing history', () => {
    const db = Database.open(join(project, 'issues.sqlite'))
    try {
      const store = new IssueStore(db)
      expect(store.get('missing')).toBeNull()
      expect(store.latestOpen('req-1')).toBeNull()
      expect(store.resolveOpen('req-1', '2026-10-31T00:00:00.000Z')).toBe(0)

      const first = validIssue()
      const second = validIssue({ issueId: 'issue-2', attempt: 2 })
      store.record(first)
      store.record(first)
      store.record(second)
      expect(store.get(first.issueId)).toMatchObject({ attempt: 1, status: ISSUE_OPEN })
      expect(store.issuesFor('req-1').map((issue) => issue.attempt)).toEqual([1, 2])
      expect(store.latestOpen('req-1')?.issueId).toBe('issue-2')

      expect(
        store.updateStatus(first.issueId, ISSUE_FIXED, '2026-10-31T00:01:00.000Z', '已修复'),
      ).toBe(true)
      expect(store.get(first.issueId)).toMatchObject({
        status: ISSUE_FIXED,
        summary: '已修复',
        updatedAt: '2026-10-31T00:01:00.000Z',
      })
      expect(store.updateStatus(first.issueId, ISSUE_OPEN, '2026-10-31T00:02:00.000Z')).toBe(true)
      expect(store.get(first.issueId)).toMatchObject({ status: ISSUE_OPEN, summary: '已修复' })
      expect(store.updateStatus('missing', ISSUE_FIXED, '2026-10-31T00:02:00.000Z')).toBe(false)

      expect(store.resolveOpen('req-1', '2026-10-31T00:03:00.000Z')).toBe(2)
      expect(store.issuesFor('req-1')).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            status: ISSUE_RESOLVED,
            resolvedAt: '2026-10-31T00:03:00.000Z',
          }),
        ]),
      )
      expect(store.latestOpen('req-1')).toBeNull()
    } finally {
      db.close()
    }
  })

  it('tolerates SQLite text/number affinity when reading stored rows', () => {
    const db = Database.open(join(project, 'issues-raw.sqlite'))
    try {
      db.handle
        .prepare(
          `INSERT INTO requirement_issues
            (issue_id, req_id, project, attempt, stage, status, summary, evidence_json,
             verification_sha256, candidate_sha256, created_at, updated_at, resolved_at)
           VALUES (?, ?, CAST(? AS BLOB), ?, ?, ?, ?, ?, ?, ?, ?, ?, '')`,
        )
        .run(
          'issue-raw',
          'req-1',
          'demo',
          '2',
          'verification',
          'open',
          'raw',
          '{}',
          '',
          '',
          'now',
          'now',
        )
      const store = new IssueStore(db)
      const issue = store.get('issue-raw')
      expect(issue?.attempt).toBe(2)
      expect(issue?.project).toBe('')
    } finally {
      db.close()
    }
  })

  it('rejects a stored issue whose evidence is not valid JSON', () => {
    const db = Database.open(join(project, 'issues-bad.sqlite'))
    try {
      db.handle
        .prepare(
          `INSERT INTO requirement_issues
            (issue_id, req_id, project, attempt, stage, status, summary, evidence_json,
             verification_sha256, candidate_sha256, created_at, updated_at, resolved_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '')`,
        )
        .run(
          'issue-bad',
          'req-1',
          'demo',
          1,
          'verification',
          'open',
          'summary',
          'not-json',
          '',
          '',
          'now',
          'now',
        )
      const store = new IssueStore(db)
      expect(() => store.get('issue-bad')).toThrow('证据不是可解析 JSON')
    } finally {
      db.close()
    }
  })
})
