import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { LegacyVerification } from '../src/runtime/legacy-verification.js'
import { VerificationCheckRegistry } from '../src/runtime/verification-checks.js'
import { runFormalTest } from '../src/runtime/formal-test.js'
import { asRecord, parseJsonObject } from '../src/domain/json.js'
import {
  verificationAttemptDir,
  verificationPlanDir,
  resolveConfig,
  type ForgeLoopConfig,
} from '../src/config.js'
import type { VerificationPlan } from '../src/domain/verification.js'
import type { TaskPlan } from '../src/domain/task-plan.js'
import { asyncResult } from './support/runtime.js'
import { parseJsonRecord, requireValue, stringFieldOf } from './support/runtime.js'

/**
 * 验证链路缺口测试：只通过 LegacyVerification / VerificationPipeline 的公开方法、
 * 仓库记录与真实子进程命令观察结论。重点覆盖测试方案解析与覆盖校验、命令超时与失败、
 * 证据核对、候选固定与工作区摘要、未授权与终态守卫、失败轮次与回修问题单。
 */

const NOW = '2026-11-06T00:00:00.000Z'
const SCENARIO = '候选可用'
const CRITERION = '输出证明候选可用'
const MARKER = 'verified marker ok'
const CONTROL_FAILURE = 'target rule broken'

/** 读 README 的测试命令：正常候选打印标记；受控错误补丁下按目标规则失败。 */
const README_CHECK = [
  "const fs = require('node:fs')",
  "const text = fs.readFileSync('README.md', 'utf8')",
  `if (!text.includes('fixture')) { console.error('${CONTROL_FAILURE}'); process.exit(1) }`,
  `console.log('${MARKER}')`,
].join(';')

const CONTROL_PATCH = [
  'diff --git a/README.md b/README.md',
  '--- a/README.md',
  '+++ b/README.md',
  '@@ -1 +1 @@',
  '-fixture',
  '+broken',
  '',
].join('\n')

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

interface FixtureProject {
  dir: string
  /** 研发工作开始前的基线提交；测试工作区从它固定。 */
  baseline: string
  /** 基线到研发提交之间的真实 diff。 */
  diffPath: string
}

function makeProject(): Promise<FixtureProject> {
  return asyncResult(() => {
    const dir = mkdtempSync(join(tmpdir(), 'forgeloop-gap-deep-'))
    git(dir, ['init', '-q'])
    git(dir, ['config', 'user.email', 'test@example.com'])
    git(dir, ['config', 'user.name', 'Test'])
    writeFileSync(join(dir, '.gitignore'), '.forgeloop/\n')
    writeFileSync(join(dir, 'README.md'), 'fixture\n')
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-qm', 'base'])
    const baseline = git(dir, ['rev-parse', 'HEAD'])
    mkdirSync(join(dir, 'docs'), { recursive: true })
    writeFileSync(join(dir, 'docs', 'a.md'), 'doc a\n')
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-qm', 'work'])
    const diff = execFileSync('git', ['diff', `${baseline}..HEAD`, '--binary'], {
      cwd: dir,
      encoding: 'utf8',
    })
    const diffPath = join(dir, '.forgeloop', 'diffs', 'candidate.diff')
    mkdirSync(dirname(diffPath), { recursive: true })
    writeFileSync(diffPath, diff, 'utf8')
    return { dir, baseline, diffPath }
  })
}

function removeProject(dir: string): void {
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
}

function readJsonObject(path: string): Record<string, unknown> {
  return parseJsonObject(readFileSync(path, 'utf8'))
}

function jsonItems(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

// ---------------------------------------------------------------------------
// LegacyVerification：同一测试会话里的方案、命令执行与业务验收
// ---------------------------------------------------------------------------

const LEGACY_REQ = 'req-gap-legacy'
const LEGACY_CANDIDATE = 'c'.repeat(64)

interface LegacyFixture {
  project: FixtureProject
  config: ForgeLoopConfig
  charges: number[]
  verifications: Array<Record<string, unknown>>
  failureRounds: Array<Record<string, unknown>>
  businessReviews: Array<Record<string, unknown>>
  sent: string[]
  recordsRoot: string
  dir: string
  workspace: string
  closedCount: () => number
  verify: () => ReturnType<LegacyVerification['verifyCandidate']>
}

interface LegacyOptions {
  readonly historyUnavailable?: boolean
  plan?: VerificationPlan
  /** controls 缺省为不写敏感性对照文件。 */
  controls?: 'valid' | 'malformed'
  business?:
    | {
        status: 'aborted' | 'timeout' | 'error' | 'completed'
        text?: string
        reason?: string
        /** 依次返回的终审结果；用尽后回落到 text。 */
        turns?: Array<{ status: 'completed'; text: string }>
      }
    | undefined
  phase?: { status: 'aborted' | 'timeout' | 'error'; reason: string }
  formalTestTimeoutSeconds?: number
  signal?: AbortSignal
  diffPath?: string
  snapshotCommit?: string
}

function defaultLegacyPlan(): VerificationPlan {
  return {
    scenarios: [
      {
        scenario: SCENARIO,
        acceptanceCriterion: CRITERION,
        method: '执行 node 命令并核对输出',
        required: true,
        checks: [
          {
            label: 'ok',
            argv: [process.execPath, '-e', README_CHECK],
            expectedOutput: MARKER,
            expectFailure: false,
          },
        ],
      },
    ],
  }
}

function legacyAnalysis() {
  return {
    reqId: LEGACY_REQ,
    analysisVersion: 1,
    requirementVersion: 1,
    goal: '交付文档',
    scenarios: [SCENARIO],
    acceptanceCriteria: [CRITERION],
    businessRules: [],
    exceptions: [],
    nonGoals: [],
    clarifications: [],
    businessPoints: [],
    acceptanceItems: [],
    model: 'fake',
    promptVersion: 'v1',
    transcriptPath: '',
    toolCalls: [],
    createdAt: NOW,
  }
}

function legacyRequirement() {
  return {
    reqId: LEGACY_REQ,
    project: 'demo',
    status: 'executing',
    versions: [
      { version: 1, text: '交付文档', createdAt: NOW, revisedBy: 'owner', source: 'test' },
    ],
  }
}

function legacyTaskPlan(): TaskPlan {
  return {
    taskPlanId: 'plan-gap-legacy',
    requirementId: LEGACY_REQ,
    project: 'demo',
    planVersion: 1,
    requirementVersion: 1,
    tasks: [],
    createdAt: NOW,
  }
}

function businessReviewText(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    verdict: 'pass',
    summary: '业务通过',
    findings: [],
    blocking: [],
    scenarios: [{ scenario: SCENARIO, status: 'pass', evidence: MARKER, commands: ['ok'] }],
    acceptance: [{ criterion: CRITERION, status: 'pass', evidence: MARKER, commands: ['ok'] }],
    ...overrides,
  })
}

type LegacyVerificationDeps = ConstructorParameters<typeof LegacyVerification>[0]
type VerifyCandidateInput = Parameters<LegacyVerification['verifyCandidate']>[0]
type OpenVerificationInput = Parameters<LegacyVerification['openVerification']>[0]

function isLegacyDeps(value: unknown): value is LegacyVerificationDeps {
  return typeof value === 'object' && value !== null
}

function legacyDeps(value: Record<string, unknown>): LegacyVerificationDeps {
  if (!isLegacyDeps(value)) throw new Error('验证依赖桩必须是对象')
  return value
}

function isVerifyCandidateInput(value: unknown): value is VerifyCandidateInput {
  return typeof value === 'object' && value !== null
}

function verifyCandidateInput(value: Record<string, unknown>): VerifyCandidateInput {
  if (!isVerifyCandidateInput(value)) throw new Error('验证入参桩必须是对象')
  return value
}

function isOpenVerificationInput(value: unknown): value is OpenVerificationInput {
  return typeof value === 'object' && value !== null
}

function openVerificationInput(value: Record<string, unknown>): OpenVerificationInput {
  if (!isOpenVerificationInput(value)) throw new Error('开启验证入参桩必须是对象')
  return value
}

function isForgeLoopConfigStub(value: unknown): value is ForgeLoopConfig {
  return typeof value === 'object' && value !== null
}

function configStub(value: Record<string, unknown>): ForgeLoopConfig {
  if (!isForgeLoopConfigStub(value)) throw new Error('配置桩必须是对象')
  return value
}

function businessReplyOf(business: NonNullable<LegacyOptions['business']>): {
  status: string
  text: string
  reason: string
} {
  const queued = business.turns?.shift()
  return {
    status: queued?.status ?? business.status,
    text: queued?.text ?? business.text ?? businessReviewText(),
    reason: business.reason ?? '',
  }
}

async function makeLegacy(options: LegacyOptions = {}): Promise<LegacyFixture> {
  const project = await makeProject()
  // 记录根必须在被验证仓库之外：敏感性对照在复制目录里执行 git apply，
  // 位于仓库子目录时 git 会静默忽略仓库根相对路径，无法证明对照有效。
  const recordsRoot = mkdtempSync(join(tmpdir(), 'forgeloop-gap-records-'))
  const plan = options.plan ?? defaultLegacyPlan()
  const config = resolveConfig(
    {
      project: 'demo',
      projectPath: project.dir,
      recordsRoot,
      owner: 'owner',
      pollSeconds: 1,
      agent: { provider: 'fake', model: 'fake', timeoutSeconds: 10 },
      formalTestTimeoutSeconds: options.formalTestTimeoutSeconds ?? 10,
    },
    project.dir,
  )
  const dir = verificationAttemptDir(config, {
    reqId: LEGACY_REQ,
    planVersion: 1,
    candidateSha256: LEGACY_CANDIDATE,
    attemptNumber: 1,
  })
  const workspace = join(dir, 'workspace')
  const charges: number[] = []
  const verifications: Array<Record<string, unknown>> = []
  const failureRounds: Array<Record<string, unknown>> = []
  const businessReviews: Array<Record<string, unknown>> = []
  const sent: string[] = []
  let closes = 0

  const checks = new VerificationCheckRegistry({
    ctx: {},
    config: configStub({ autonomy: { commitCheckCommand: [] }, logging: { level: 'info' } }),
    formalTest: runFormalTest,
    now: () => NOW,
  })

  const session = {
    sessionId: 'session-legacy-verify',
    close: () =>
      asyncResult(() => {
        closes += 1
      }),
    send: (turn: { prompt: string; transcriptPath: string }) =>
      asyncResult(() => {
        sent.push(turn.prompt)
        if (turn.prompt.includes('做业务验收')) {
          const business = options.business ?? { status: requireValue('completed') }
          const reply = businessReplyOf(business)
          return {
            status: reply.status,
            text: reply.text,
            sessionId: 'session-legacy-verify',
            reason: reply.reason,
            transcriptPath: turn.transcriptPath,
            durationMs: 1,
            toolCalls: [],
          }
        }
        if (options.phase) {
          return {
            status: options.phase.status,
            text: '',
            sessionId: 'session-legacy-verify',
            reason: options.phase.reason,
            transcriptPath: turn.transcriptPath,
            durationMs: 1,
            toolCalls: [],
          }
        }
        if (options.controls === 'valid') {
          mkdirSync(join(workspace, 'verification', 'controls'), { recursive: true })
          writeFileSync(
            join(workspace, 'verification', 'controls.json'),
            JSON.stringify({
              controls: [
                {
                  label: 'ok',
                  patch: 'verification/controls/fault.patch',
                  expected_failure_output: CONTROL_FAILURE,
                },
              ],
            }),
            'utf8',
          )
          writeFileSync(
            join(workspace, 'verification', 'controls', 'fault.patch'),
            CONTROL_PATCH,
            'utf8',
          )
        } else if (options.controls === 'malformed') {
          mkdirSync(join(workspace, 'verification'), { recursive: true })
          writeFileSync(join(workspace, 'verification', 'controls.json'), '{not json', 'utf8')
        }
        return {
          status: 'completed',
          text: '',
          sessionId: 'session-legacy-verify',
          reason: '',
          transcriptPath: turn.transcriptPath,
          durationMs: 1,
          toolCalls: [],
        }
      }),
  }

  const repo = {
    verifications: {
      beginPreparation: () => undefined,
      updatePreparation: () => undefined,
    },
    verificationAttempts: () => {
      if (options.historyUnavailable === true) throw new Error('history unavailable')
      return []
    },
    nextVerificationAttempt: () => ({ attemptNumber: 1, previousAttemptId: '' }),
    recordVerification: (value: Record<string, unknown>) => verifications.push(value),
    recordFailureRound: (_reqId: string, value: Record<string, unknown>) =>
      failureRounds.push(value),
    recordBusinessReview: (value: Record<string, unknown>) => businessReviews.push(value),
  }

  const verification = new LegacyVerification(
    legacyDeps({
      config,
      repo,
      now: () => NOW,
      charge: (_reqId: string, started: number) => charges.push(started),
      openAgent: () =>
        asyncResult(() => {
          throw new Error('verifyCandidate 不新开会话')
        }),
      checks,
    }),
  )

  return {
    project,
    recordsRoot,
    config,
    charges,
    verifications,
    failureRounds,
    businessReviews,
    sent,
    dir,
    workspace,
    closedCount: () => closes,
    verify: () =>
      verification.verifyCandidate(
        verifyCandidateInput({
          reqId: LEGACY_REQ,
          requirement: legacyRequirement(),
          analysis: legacyAnalysis(),
          plan: legacyTaskPlan(),
          candidate: {
            reqId: LEGACY_REQ,
            planVersion: 1,
            candidateVersion: 1,
            candidateSha256: LEGACY_CANDIDATE,
            requirementVersion: 1,
            baselineCommit: project.baseline,
            snapshotCommit: options.snapshotCommit ?? project.baseline,
            diffPath: options.diffPath ?? project.diffPath,
            diffSha256: 'd'.repeat(64),
            createdAt: NOW,
          },
          devWorkspace: project.dir,
          signal: options.signal ?? new AbortController().signal,
          verification: {
            session,
            sessionId: 'session-legacy-verify',
            plan,
            close: () =>
              asyncResult(() => {
                closes += 1
              }),
          },
        }),
      ),
  }
}

let legacyFixture: LegacyFixture | null = null

afterEach(() => {
  if (legacyFixture !== null) {
    removeProject(legacyFixture.project.dir)
    rmSync(legacyFixture.recordsRoot, {
      maxRetries: 10,
      retryDelay: 50,
      recursive: true,
      force: true,
    })
  }
  legacyFixture = null
})

async function makeLegacyFixture(options: LegacyOptions = {}): Promise<LegacyFixture> {
  legacyFixture = await makeLegacy(options)
  return legacyFixture
}

describe('LegacyVerification plan opening', () => {
  let project: FixtureProject
  let config: ForgeLoopConfig

  beforeEach(async () => {
    project = await makeProject()
    config = resolveConfig(
      {
        project: 'demo',
        projectPath: project.dir,
        recordsRoot: join(project.dir, '.forgeloop'),
        owner: 'owner',
        pollSeconds: 1,
        agent: { provider: 'fake', model: 'fake', timeoutSeconds: 10 },
        formalTestTimeoutSeconds: 10,
      },
      project.dir,
    )
  })

  afterEach(() => {
    removeProject(project.dir)
  })

  function openHarness(planText: string) {
    const charges: number[] = []
    let closes = 0
    let sends = 0
    const verification = new LegacyVerification(
      legacyDeps({
        config,
        repo: {},
        now: () => NOW,
        charge: (_reqId: string, started: number) => charges.push(started),
        openAgent: () =>
          asyncResult(() => ({
            sessionId: 'session-plan',
            close: () =>
              asyncResult(() => {
                closes += 1
              }),
            send: (turn: { transcriptPath: string }) =>
              asyncResult(() => {
                sends += 1
                return {
                  status: 'completed',
                  text: planText,
                  sessionId: 'session-plan',
                  reason: '',
                  transcriptPath: turn.transcriptPath,
                  durationMs: 1,
                  toolCalls: [],
                }
              }),
          })),
        checks: {},
      }),
    )
    return {
      verification,
      charges,
      closes: () => closes,
      sends: () => sends,
    }
  }

  it('fails closed when the proposed plan does not cover the analysis text', async () => {
    const harness = openHarness(
      JSON.stringify({
        scenarios: [
          {
            scenario: '别的业务场景',
            acceptance_criterion: '别的验收标准',
            method: '执行其它命令',
            required: true,
            checks: [{ label: 'ok', argv: [process.execPath, '-e', "console.log('x')"] }],
          },
        ],
      }),
    )
    const opened = await harness.verification.openVerification(
      openVerificationInput({
        reqId: LEGACY_REQ,
        requirement: legacyRequirement(),
        analysis: legacyAnalysis(),
        plan: legacyTaskPlan(),
        signal: new AbortController().signal,
      }),
    )
    expect(opened.ok).toBe(false)
    if (opened.ok) throw new Error('unreachable')
    expect(opened.result.state).toBe('block')
    expect(opened.result.verification).toBeNull()
    expect(opened.result.detail).toContain('测试方案未取得可用结果')
    expect(opened.result.detail).toContain('验证计划缺少业务场景：候选可用')
    expect(opened.result.detail).toContain('验证计划缺少验收标准：输出证明候选可用')
    // 方案修复重试有上限：三次不合格后 fail-closed，且关闭会话、照常计工时。
    expect(harness.sends()).toBe(3)
    expect(harness.closes()).toBe(1)
    expect(harness.charges).toHaveLength(1)
    expect(
      existsSync(join(verificationPlanDir(config, LEGACY_REQ, 1), 'verification-plan.json')),
    ).toBe(false)
  })

  it('opens a session and persists the parsed plan when coverage holds', async () => {
    const planText = JSON.stringify({
      scenarios: [
        {
          scenario: `${SCENARIO}（独立副本）`,
          acceptance_criterion: `${CRITERION}：命令退出 0 且输出标记`,
          method: `验证：场景 ${SCENARIO}；标准 ${CRITERION}`,
          required: true,
          checks: [{ label: 'ok', argv: [process.execPath, '-e', README_CHECK] }],
        },
      ],
    })
    const harness = openHarness(planText)
    const opened = await harness.verification.openVerification(
      openVerificationInput({
        reqId: LEGACY_REQ,
        requirement: legacyRequirement(),
        analysis: legacyAnalysis(),
        plan: legacyTaskPlan(),
        signal: new AbortController().signal,
      }),
    )
    expect(opened.ok).toBe(true)
    if (!opened.ok) throw new Error('unreachable')
    expect(opened.value.sessionId).toBe('session-plan')
    expect(opened.value.plan.scenarios).toHaveLength(1)
    expect(opened.value.plan.scenarios[0]?.checks?.[0]?.label).toBe('ok')
    const planPath = join(verificationPlanDir(config, LEGACY_REQ, 1), 'verification-plan.json')
    expect(existsSync(planPath)).toBe(true)
    expect(JSON.parse(readFileSync(planPath, 'utf8'))).toEqual(opened.value.plan)
    expect(harness.charges).toHaveLength(1)
  })
})

describe('LegacyVerification candidate fixing and execution', () => {
  it('blocks when the independent worktree cannot be created from the snapshot', async () => {
    const built = await makeLegacyFixture({ snapshotCommit: 'd'.repeat(40) })
    const outcome = await built.verify()
    expect(outcome.state).toBe('block')
    expect(outcome.verification).toBeNull()
    expect(outcome.blocking).toEqual(['独立测试工作区创建失败'])
    expect(outcome.detail).toContain('无法从研发现场创建独立测试工作区')
    expect(built.failureRounds).toHaveLength(0)
  })

  it('blocks when the candidate diff cannot be applied to the fixed worktree', async () => {
    const brokenDir = mkdtempSync(join(tmpdir(), 'forgeloop-gap-broken-'))
    try {
      const broken = join(brokenDir, 'broken.diff')
      writeFileSync(broken, 'this is not a diff\n', 'utf8')
      const built = await makeLegacyFixture({ diffPath: broken })
      const outcome = await built.verify()
      expect(outcome.state).toBe('block')
      expect(outcome.verification).toBeNull()
      expect(outcome.blocking).toEqual(['候选 diff 无法应用'])
      expect(outcome.detail).toContain('候选 diff 无法应用到独立测试工作区')
    } finally {
      rmSync(brokenDir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
    }
  })

  it('stops before judgement when the verification turn does not complete', async () => {
    const built = await makeLegacyFixture({ phase: { status: 'timeout', reason: 'host timeout' } })
    const outcome = await built.verify()
    expect(outcome).toMatchObject({
      state: 'block',
      detail: '测试执行未取得结论：host timeout',
      blocking: ['测试执行未取得结论：host timeout'],
      failureKind: 'test_error',
    })
    expect(outcome.verification).not.toBeNull()
    expect(built.charges).toHaveLength(1)
    expect(built.verifications).toHaveLength(1)
    expect(built.failureRounds).toHaveLength(1)
  })

  it('executes the plan without model dispatch and blocks missing sensitivity evidence', async () => {
    const built = await makeLegacyFixture({})
    const outcome = await built.verify()
    expect(outcome.state).toBe('block')
    expect(outcome.detail).toContain('没有任何必过场景提供敏感性对照')
    expect(
      parseJsonRecord(requireValue(outcome.verification).reportJson)['commands'],
    ).toMatchObject([{ label: 'ok', exitCode: 0 }])
    expect(outcome.verification?.failureKind).toBe('test_error')
    expect(built.verifications).toHaveLength(1)
    expect(outcome.repairRecommended).toBe(false)
    expect(built.failureRounds).toHaveLength(0)
  })

  it('blocks a stopped validation command before any business verdict', async () => {
    const controller = new AbortController()
    controller.abort()
    const built = await makeLegacyFixture({ signal: controller.signal })
    const outcome = await built.verify()
    expect(outcome.state).toBe('block')
    expect(outcome.verification?.failureKind).toBe('test_error')
    expect(outcome.blocking).toEqual(['独立测试命令被停止'])
    expect(outcome.detail).toBe('独立测试命令被停止；测试工作区可丢弃，可重新验证')
  })

  it('classifies a timed-out command as undetermined and never asks for a code repair', async () => {
    const built = await makeLegacyFixture({
      formalTestTimeoutSeconds: 1,
      plan: {
        scenarios: [
          {
            scenario: SCENARIO,
            acceptanceCriterion: CRITERION,
            method: '执行会挂起的命令',
            required: true,
            checks: [
              {
                label: 'slow',
                argv: [process.execPath, '-e', 'setTimeout(function () {}, 30000)'],
                expectedOutput: '',
                expectFailure: false,
              },
            ],
          },
        ],
      },
    })
    const started = Date.now()
    const outcome = await built.verify()
    // 超时 1 秒必须杀子进程：命令自身要挂 30 秒；这里给工作区准备留足余量，回归时会超过 30 秒。
    expect(Date.now() - started).toBeLessThan(25000)
    expect(outcome.state).toBe('block')
    expect(outcome.failureKind).toBe('undetermined')
    expect(outcome.repairRecommended).toBe(false)
    expect(outcome.detail).toContain('测试命令超时：slow')
    const record = requireValue(built.verifications[0])
    expect(record['verdict']).toBe('block')
    expect(record['failureKind']).toBe('undetermined')
    const report = readJsonObject(String(record['reportPath']))
    expect(jsonItems(report['commands'])[0]).toMatchObject({ label: 'slow', timedOut: true })
    expect(jsonItems(report['failureReasons']).join('；')).toContain('测试命令超时：slow')
    // undetermined 不是实现缺陷，不累计可修复失败轮次。
    expect(built.failureRounds).toHaveLength(0)
  })

  it('classifies an assertion failure as an implementation defect with repair guidance', async () => {
    const built = await makeLegacyFixture({
      plan: {
        scenarios: [
          {
            scenario: SCENARIO,
            acceptanceCriterion: CRITERION,
            method: '执行断言命令',
            required: true,
            checks: [
              {
                label: 'smoke',
                argv: [
                  process.execPath,
                  '-e',
                  "console.error('AssertionError: expected fixture, got broken'); process.exit(1)",
                ],
                expectedOutput: '',
                expectFailure: false,
              },
            ],
          },
        ],
      },
    })
    const outcome = await built.verify()
    expect(outcome.state).toBe('block')
    expect(outcome.failureKind).toBe('implementation_defect')
    expect(outcome.repairRecommended).toBe(true)
    expect(outcome.detail).toContain('独立测试阻断（implementation_defect）')
    expect(outcome.detail).toContain('测试命令失败：smoke（退出码 1）')
    const record = requireValue(built.verifications[0])
    expect(record['failureKind']).toBe('implementation_defect')
    expect(built.failureRounds).toHaveLength(1)
    expect(String(built.failureRounds[0]?.['summary'])).toContain(
      '独立测试阻断（implementation_defect）',
    )
  })

  it('detects a command that modified the pinned candidate outside verification/', async () => {
    const built = await makeLegacyFixture({
      plan: {
        scenarios: [
          {
            scenario: SCENARIO,
            acceptanceCriterion: CRITERION,
            method: '执行会写业务文件的命令',
            required: true,
            checks: [
              {
                label: 'mutate',
                argv: [
                  process.execPath,
                  '-e',
                  [
                    "require('node:fs').writeFileSync('docs/extra.md', 'tampered\\n')",
                    `console.log('mutated candidate output')`,
                  ].join('; '),
                ],
                expectedOutput: '',
                expectFailure: false,
              },
            ],
          },
        ],
      },
    })
    const outcome = await built.verify()
    expect(outcome.state).toBe('block')
    expect(outcome.failureKind).toBe('test_error')
    expect(outcome.repairRecommended).toBe(false)
    expect(outcome.detail).toContain('测试命令修改了固定候选：docs/extra.md')
    const record = requireValue(built.verifications[0])
    const report = readJsonObject(String(record['reportPath']))
    const integrity = asRecord(report['candidateIntegrity'])
    expect(jsonItems(integrity?.['changes'])).toContain('docs/extra.md')
    expect(integrity?.['allowedPaths']).toEqual(['verification/'])
    // test_error 不可通过“修复实现”消除，不累计实现缺陷失败轮次。
    expect(built.failureRounds).toHaveLength(0)
  })

  it('blocks an otherwise passing attempt if verification history is unavailable', async () => {
    const built = await makeLegacyFixture({ controls: 'valid', historyUnavailable: true })
    const outcome = await built.verify()
    expect(outcome.state).toBe('block')
    expect(outcome.detail).toContain('历史验证记录无法核对')
  })

  it('passes with a proven sensitivity control and records pinned workspace evidence', async () => {
    const built = await makeLegacyFixture({ controls: 'valid' })
    const outcome = await built.verify()
    expect(outcome.state, outcome.detail).toBe('pass')
    expect(outcome.detail).toContain(
      `候选 ${LEGACY_CANDIDATE.slice(0, 16)}… 通过独立测试与业务验收（1 条命令）`,
    )

    const record = requireValue(built.verifications[0])
    const report = readJsonObject(String(record['reportPath']))
    const workspaceTree = git(built.workspace, ['rev-parse', 'HEAD^{tree}'])
    expect(report['workspaceSha256']).toBe(workspaceTree)
    expect(report['candidateSha256']).toBe(LEGACY_CANDIDATE)
    expect(report['snapshotCommit']).toBe(built.project.baseline)
    const controls = jsonItems(report['controls'])
    expect(controls).toHaveLength(1)
    expect(controls[0]).toMatchObject({ label: 'ok', applied: true, exitCode: 1, issue: '' })
    const verificationPlan = asRecord(report['verificationPlan'])
    expect(jsonItems(verificationPlan?.['scenarios'])[0]).toMatchObject({ scenario: SCENARIO })
    expect(asRecord(report['checksByCategory'])).toMatchObject({ acceptance: 1 })

    // 候选身份与工作区摘要同时落在 candidate.json 与 verification.json，二者必须一致。
    const candidate = readJsonObject(join(built.dir, 'candidate.json'))
    expect(candidate['candidateSha256']).toBe(LEGACY_CANDIDATE)
    expect(candidate['snapshotCommit']).toBe(built.project.baseline)
    expect(candidate['workspaceSha256']).toBe(workspaceTree)
    expect(report['workspaceSha256']).toBe(candidate['workspaceSha256'])

    expect(built.businessReviews).toHaveLength(1)
    const business = requireValue(built.businessReviews[0])
    expect(business['verdict']).toBe('pass')
    expect(business['verificationSha256']).toBe(record['reportSha256'])
    expect(existsSync(String(business['reportPath']))).toBe(true)
    const businessReport = readJsonObject(String(business['reportPath']))
    expect(businessReport['candidateSha256']).toBe(LEGACY_CANDIDATE)
    expect(jsonItems(businessReport['scenarios'])[0]).toMatchObject({
      text: SCENARIO,
      status: 'pass',
    })
    expect(built.failureRounds).toHaveLength(0)
  })

  it('blocks without controls and records that no sensitivity was proven', async () => {
    const built = await makeLegacyFixture()
    const outcome = await built.verify()
    expect(outcome.state).toBe('block')
    expect(outcome.failureKind).toBe('test_error')
    expect(outcome.repairRecommended).toBe(false)
    expect(outcome.detail).toContain('没有任何必过场景提供敏感性对照')
    expect(built.businessReviews).toHaveLength(0)
    expect(built.failureRounds).toHaveLength(0)
  })

  it('retries once when the business review omits a required acceptance item', async () => {
    const built = await makeLegacyFixture({
      controls: 'valid',
      business: {
        status: 'completed',
        turns: [
          {
            status: 'completed',
            text: businessReviewText({ acceptance: [] }),
          },
        ],
      },
    })
    const outcome = await built.verify()
    expect(outcome.state, outcome.detail).toBe('pass')
    expect(built.sent.filter((prompt) => prompt.includes('做业务验收'))).toHaveLength(2)
    expect(built.businessReviews).toHaveLength(1)
    expect(built.failureRounds).toHaveLength(0)
  })

  it('records a business-review failure round when the review turn does not finish', async () => {
    const built = await makeLegacyFixture({
      controls: 'valid',
      business: { status: 'aborted', reason: 'business stopped' },
    })
    const outcome = await built.verify()
    expect(outcome.state).toBe('block')
    expect(outcome.verification).not.toBeNull()
    expect(outcome.detail).toBe('业务验收未取得结论：business stopped')
    expect(outcome.blocking).toEqual(['business stopped'])
    expect(built.verifications).toHaveLength(1)
    expect(built.businessReviews).toHaveLength(0)
    expect(built.failureRounds).toHaveLength(1)
    expect(built.failureRounds[0]?.['stage']).toBe('business_review')
    expect(String(built.failureRounds[0]?.['summary'])).toContain(
      '业务验收未取得结论：business stopped',
    )
    const sidecar = parseJsonRecord(
      readFileSync(join(built.dir, 'business-review-error.json'), 'utf8'),
      '业务验收错误',
    )
    expect(stringFieldOf(sidecar, 'failureKind')).toBe('test_error')
    expect(stringFieldOf(sidecar, 'detail')).toContain('business stopped')
    expect(stringFieldOf(sidecar, 'attemptId')).toContain('a1')
  })

  it('fails closed and records a failure round for a malformed business review', async () => {
    const built = await makeLegacyFixture({
      controls: 'valid',
      business: { status: 'completed', text: 'not json' },
    })
    const outcome = await built.verify()
    expect(outcome.state).toBe('block')
    expect(outcome.detail).toContain('业务验收材料畸形：')
    expect(outcome.blocking[0]).toBe(outcome.detail)
    expect(built.businessReviews).toHaveLength(0)
    expect(built.failureRounds).toHaveLength(1)
    expect(built.failureRounds[0]?.['stage']).toBe('business_review')
    expect(String(built.failureRounds[0]?.['summary'])).toContain('业务验收材料畸形：')
    const sidecar = parseJsonRecord(
      readFileSync(join(built.dir, 'business-review-error.json'), 'utf8'),
      '业务验收错误',
    )
    expect(stringFieldOf(sidecar, 'failureKind')).toBe('insufficient_evidence')
    expect(stringFieldOf(sidecar, 'detail')).toContain('业务验收材料畸形')
    expect(stringFieldOf(sidecar, 'attemptId')).toContain('a1')
  })
})

// ---------------------------------------------------------------------------
// VerificationPipeline：候选固定、命令重放、证据核对与问题单生成
// ---------------------------------------------------------------------------

describe('business review JSON repair', () => {
  it('repairs a malformed business review JSON once before blocking', async () => {
    const built = await makeLegacyFixture({
      controls: 'valid',
      business: {
        status: 'completed',
        turns: [
          { status: 'completed', text: '{"verdict": "pass", "scenarios": [ broken' },
          { status: 'completed', text: businessReviewText() },
        ],
      },
    })
    const outcome = await built.verify()
    expect(outcome.state, outcome.detail).toBe('pass')
    expect(built.sent.filter((prompt) => prompt.includes('做业务验收'))).toHaveLength(2)
    expect(built.businessReviews).toHaveLength(1)
    expect(built.failureRounds).toHaveLength(0)
  })

  it('blocks with the parse error when the repaired review is still malformed', async () => {
    const built = await makeLegacyFixture({
      controls: 'valid',
      business: {
        status: 'completed',
        turns: [
          { status: 'completed', text: '{"verdict": "pass", "scenarios": [ broken' },
          { status: 'completed', text: 'still not json' },
        ],
      },
    })
    const outcome = await built.verify()
    expect(outcome.state).toBe('block')
    expect(outcome.detail).toContain('业务验收材料畸形')
    expect(built.businessReviews).toHaveLength(0)
    expect(built.failureRounds).toHaveLength(1)
  })
})
