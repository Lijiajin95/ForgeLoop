import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { resolveConfig, type ForgeLoopConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import {
  VerificationPipeline,
  type VerificationPipelineDeps,
} from '../src/runtime/verification-pipeline.js'
import { applyDiffFile } from '../src/runtime/diff-apply.js'
import type { AgentRunRequest, AgentRunResult } from '../src/runtime/agent-runner.js'
import type { TaskPlan } from '../src/domain/task-plan.js'
import type { PlanReview } from '../src/domain/verification.js'
import { candidateIdentityOf, sha256OfText } from '../src/domain/delivery.js'
import {
  arrayFieldOf,
  asyncResult,
  booleanFieldOf,
  numberFieldOf,
  parseJsonRecord,
  recordOf,
  requireValue,
  stringFieldOf,
} from './support/runtime.js'

const REQ = 'req-scenario-checks'
const NOW = '2026-12-18T03:00:00.000Z'
const SCENARIO = '候选同时满足通过项与断言项'
const CRITERION = '两条验证命令都执行并留下证据'
const PASS = 'happy'
const FAIL = 'assert'
const PASS_OUTPUT = 'happy path verified: candidate works'
const FAIL_OUTPUT = 'AssertionError: expected total 12, received 9'
let project = ''
let repo: Repository

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function makeProject(): Promise<string> {
  return asyncResult(() => {
    const dir = mkdtempSync(join(tmpdir(), 'forgeloop-scenario-checks-'))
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

function configOf(root: string): ForgeLoopConfig {
  return resolveConfig(
    {
      project: 'demo',
      projectPath: root,
      recordsRoot: join(root, '.forgeloop'),
      owner: 'owner',
      pollSeconds: 1,
      agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
      formalTestTimeoutSeconds: 30,
      maxTaskAttempts: 2,
      failureRoundsPerGrant: 2,
    },
    root,
  )
}

function planOf(): TaskPlan {
  return {
    taskPlanId: `plan-${REQ}-v1`,
    requirementId: REQ,
    project: 'demo',
    planVersion: 1,
    requirementVersion: 1,
    createdAt: NOW,
    tasks: [
      {
        taskId: 'a',
        goal: '写 a',
        files: ['docs/a.md'],
        acceptance: 'a 存在',
        testCommand: ['node', '-e', 'process.exit(0)'],
        dependsOn: [],
        limits: { limitSeconds: -1, maxFailureRounds: 2 },
        authorizationSource: 'plan-approval:owner',
      },
    ],
  }
}

function identityOf(plan: TaskPlan, artifacts: ReturnType<Repository['taskArtifacts']>): string {
  return candidateIdentityOf({
    planVersion: plan.planVersion,
    requirementVersion: plan.requirementVersion,
    baselineCommit: artifacts[0]?.baselineCommit ?? '',
    candidateHashes: plan.tasks.map((task) => {
      const artifact = artifacts.find((candidate) => candidate.taskId === task.taskId)
      if (!artifact) throw new Error(`任务 ${task.taskId} 缺少交付产物`)
      return artifact.candidateSha256
    }),
  })
}

const baseline: PlanReview = {
  verdict: 'pass',
  blocking: [],
  findings: [],
  summary: '由独立测试基线生成',
  verificationPlan: [
    {
      scenario: SCENARIO,
      acceptanceCriterion: CRITERION,
      method: '逐条执行验证命令并核对输出',
      required: true,
    },
  ],
}

beforeEach(async () => {
  project = await makeProject()
  repo = new Repository(Database.open(join(project, '.forgeloop', 'records.sqlite')))
})

afterEach(() => {
  repo.close()
  rmSync(project, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('verification failure repair evidence', () => {
  it('returns only failing command logs when another planned command passed', async () => {
    const config = configOf(project)
    const plan = planOf()
    repo.submit({
      reqId: REQ,
      project: 'demo',
      text: '验证两个测试命令的候选',
      submittedBy: 'owner',
      source: 'test',
      now: NOW,
    })
    repo.recordAnalysis({
      reqId: REQ,
      analysisVersion: 1,
      requirementVersion: 1,
      goal: '验证两个测试命令的候选',
      scenarios: [SCENARIO],
      businessRules: [],
      exceptions: [],
      nonGoals: [],
      acceptanceCriteria: [CRITERION],
      clarifications: [],
      model: 'fake',
      promptVersion: 'v1',
      transcriptPath: '',
      toolCalls: [],
      createdAt: NOW,
    })
    repo.recordTaskArtifact({
      requirementId: REQ,
      planVersion: 1,
      taskId: 'a',
      candidateSha256: 'candidate-a',
      testEvidenceSha256: 'test-a',
      reviewSha256: 'review-a',
      acceptance: 'a 存在',
      authorizationSource: 'plan-approval:owner',
      recordedAt: NOW,
      baselineCommit: 'base',
    })
    const diffPath = join(project, '.forgeloop', 'diffs', 'a.diff')
    mkdirSync(dirname(diffPath), { recursive: true })
    writeFileSync(diffPath, '', 'utf8')
    repo.recordEvidence({
      requirementId: REQ,
      planVersion: 1,
      taskId: 'a',
      baselineCommit: 'base',
      workspacePath: join(project, '.forgeloop', 'workspaces', 'a'),
      candidatePath: diffPath,
      testLogPath: join(project, '.forgeloop', 'logs', 'a.log'),
      reviewPath: join(project, '.forgeloop', 'reviews', 'a.json'),
      devSession: 'dev-session',
      reviewSession: 'review-session',
      recordedAt: NOW,
    })
    const reopened: Array<{ identity: string; reason: string }> = []
    const runner = {
      run(request: AgentRunRequest): Promise<AgentRunResult> {
        return asyncResult(() => {
          const verification = join(request.cwd, 'verification')
          mkdirSync(verification, { recursive: true })
          writeFileSync(
            join(verification, 'commands.json'),
            JSON.stringify({
              commands: [
                { label: PASS, argv: [process.execPath, '-e', 'process.exit(0)'] },
                { label: FAIL, argv: [process.execPath, '-e', 'process.exit(1)'] },
              ],
            }),
            'utf8',
          )
          writeFileSync(
            join(verification, 'report.json'),
            JSON.stringify({
              verdict: 'block',
              summary: '存在业务断言失败',
              findings: [],
              blocking: ['独立测试发现实现缺陷'],
              scenarios: [
                { scenario: SCENARIO, status: 'fail', evidence: FAIL_OUTPUT, commands: [FAIL] },
              ],
            }),
            'utf8',
          )
          return {
            status: 'completed',
            text: '{}',
            sessionId: 'session-scenario-verify',
            reason: '',
            transcriptPath: request.transcriptPath,
            durationMs: 1,
            toolCalls: [],
          }
        })
      },
    }
    const formalTest: VerificationPipelineDeps['formalTest'] = (request) =>
      asyncResult(() => {
        const failed = request.argv.at(-1) === 'process.exit(1)'
        const output = failed ? FAIL_OUTPUT : PASS_OUTPUT
        mkdirSync(dirname(request.logPath), { recursive: true })
        writeFileSync(request.logPath, output, 'utf8')
        return {
          exitCode: failed ? 1 : 0,
          timedOut: false,
          aborted: false,
          logPath: request.logPath,
          logSha256: sha256OfText(output),
          durationMs: 1,
          output,
        }
      })
    const deps: VerificationPipelineDeps = {
      config,
      repo,
      now: () => NOW,
      charge: () => undefined,
      runner,
      formalTest,
      ctx: {},
      candidateIdentity: identityOf,
      requireAuthorizedPlan: () => ({ ok: true, value: { plan } }),
      applyDiffFile,
      reopenDeliveredTasks: (input) => {
        reopened.push({ identity: input.identity, reason: input.reason })
        return [
          { taskId: 'a', attempt: 1, archivedPath: join(project, '.forgeloop', 'archived', 'a') },
        ]
      },
      verificationBaseline: () => baseline,
      remainingFailureRounds: () => 2,
      openBlackBoxSession: () => Promise.reject(new Error('不应进入黑盒验证')),
      verifyCandidateBlackBox: () => Promise.reject(new Error('不应进入黑盒验证')),
    }
    const outcome = await new VerificationPipeline(deps).executeVerification(
      REQ,
      new AbortController().signal,
    )
    expect(outcome.state).toBe('repair')
    expect(outcome.detail).toContain('已返回研发修复，任务包 v1 不变')
    expect(reopened).toHaveLength(1)
    const reason = requireValue(reopened[0]).reason
    expect(reason).toContain(`日志：${FAIL}:`)
    expect(reason).not.toContain(`${PASS}:`)
    expect(requireValue(reopened[0]).identity).toBe(identityOf(plan, repo.taskArtifacts(REQ, 1)))
    expect(repo.getRequirement(REQ)?.status).toBe('blocked')
    expect(repo.getRequirement(REQ)?.blockedReason).toContain('已返回研发修复')
    const rounds = repo.failureRounds(REQ)
    expect(rounds).toHaveLength(1)
    expect(rounds[0]?.stage).toBe('verification')
    expect(rounds[0]?.summary).toContain(`测试命令失败：${FAIL}`)
    const record = requireValue(repo.verification(REQ, 1))
    expect(record.verdict).toBe('block')
    expect(
      repo.verificationAttemptsForCandidate(REQ, 1, record.candidateSha256).at(-1)?.failureKind,
    ).toBe('implementation_defect')
    expect(existsSync(record.reportPath)).toBe(true)
    const report = parseJsonRecord(record.reportJson)
    const commands = arrayFieldOf(report, 'commands').map((entry) => recordOf(entry))
    expect(commands.map((entry) => stringFieldOf(entry, 'label'))).toEqual([PASS, FAIL])
    expect(commands.map((entry) => numberFieldOf(entry, 'exitCode'))).toEqual([0, 1])
    expect(commands.map((entry) => booleanFieldOf(entry, 'timedOut'))).toEqual([false, false])
    expect(commands.map((entry) => stringFieldOf(entry, 'outputTail'))).toEqual([
      PASS_OUTPUT,
      FAIL_OUTPUT,
    ])
  })
})
