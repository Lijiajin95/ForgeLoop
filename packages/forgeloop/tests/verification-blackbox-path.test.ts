import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { resolveConfig } from '../src/config.js'
import { VerificationPipeline } from '../src/runtime/verification-pipeline.js'
import { Repository } from '../src/records/repository.js'
import { Database } from '../src/records/db.js'
import type { Requirement, RequirementAnalysis } from '../src/domain/requirement.js'
import type { TaskPlan } from '../src/domain/task-plan.js'
import type {
  LegacyVerificationSession,
  LegacyVerifyInput,
} from '../src/runtime/legacy-verification.js'
import { asyncResult } from './support/runtime.js'

/**
 * 黑盒验证路径（ADR 0012 选项 A）：显式 verify 把已交付候选交给连续推进的受限测试会话。
 * 这里固定三件事：结果翻译（pass/block/repair）、失败关闭（打不开会话即阻断），
 * 以及交给 legacy 的候选身份（候选已烘焙进 snapshotCommit，补丁为空）。
 */

let root = ''
let projectPath = ''

function git(args: string[], cwd: string): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function only<T>(items: readonly T[], message: string): T {
  const [item] = items
  if (items.length !== 1 || item === undefined) throw new Error(message)
  return item
}

const requirement: Requirement = {
  reqId: 'req-blackbox',
  project: 'demo',
  status: 'developing',
  blockedReason: '',
  versions: [
    {
      version: 1,
      text: '黑盒验证',
      createdAt: '2026-11-11T00:00:00.000Z',
      revisedBy: 'owner',
      source: 'test',
    },
  ],
  submittedBy: 'owner',
  source: 'test',
}

const analysis: RequirementAnalysis = {
  analysisVersion: 1,
  requirementVersion: 1,
  goal: '黑盒验证',
  scenarios: [],
  acceptanceCriteria: [],
  clarifications: [],
  createdAt: '2026-11-11T00:00:00.000Z',
}

const plan: TaskPlan = {
  taskPlanId: 'plan-1',
  requirementId: 'req-blackbox',
  project: 'demo',
  planVersion: 1,
  requirementVersion: 1,
  createdAt: '2026-11-11T00:00:00.000Z',
  tasks: [],
}

class BlackBoxRepository extends Repository {
  constructor(private readonly statuses: string[]) {
    super(Database.open(':memory:'))
  }

  override getRequirement(): Requirement {
    return requirement
  }

  override latestAnalysis(): RequirementAnalysis {
    return analysis
  }

  override setStatus(_reqId: string, status: string): void {
    this.statuses.push(status)
  }
}

interface Harness {
  pipeline: VerificationPipeline
  opened: LegacyVerificationSession[]
  received: LegacyVerifyInput[]
  statuses: string[]
}

function harness(
  outcome:
    | { ok: true; state?: 'pass' | 'block'; repairRecommended?: boolean; detail?: string }
    | { ok: false; detail: string },
): Harness {
  const opened: LegacyVerificationSession[] = []
  const received: LegacyVerifyInput[] = []
  const statuses: string[] = []
  const repo = new BlackBoxRepository(statuses)
  const config = resolveConfig(
    {
      project: 'demo',
      projectPath,
      recordsRoot: join(root, 'records'),
      pollSeconds: 1,
      agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
      formalTestTimeoutSeconds: 30,
    },
    root,
  )
  const pipeline = new VerificationPipeline({
    config,
    repo,
    now: () => '2026-11-11T00:00:00.000Z',
    charge: () => undefined,
    runner: {
      run: () => {
        throw new Error('黑盒路径不应启动默认工具面的 Agent')
      },
    },
    formalTest: () => {
      throw new Error('黑盒路径的命令由 legacy 注册表执行')
    },
    ctx: {},
    candidateIdentity: () => 'candidate-blackbox',
    requireAuthorizedPlan: () => ({ ok: true, value: { plan } }),
    applyDiffFile: () => asyncResult(() => ({ ok: true, detail: '' })),
    reopenDeliveredTasks: () => [],
    verificationBaseline: () => {
      throw new Error('黑盒路径不重新计算验证基线')
    },
    remainingFailureRounds: () => 3,
    openBlackBoxSession: () =>
      asyncResult(() => {
        if (!outcome.ok) {
          return {
            ok: false,
            result: { state: 'block', detail: outcome.detail, blocking: [outcome.detail] },
          }
        }
        const session: LegacyVerificationSession = {
          session: {
            sessionId: 'verify-session',
            send: () =>
              asyncResult(() => ({
                status: 'completed',
                text: '',
                sessionId: 'verify-session',
                reason: '',
                transcriptPath: '',
                durationMs: 1,
                toolCalls: [],
              })),
            close: () => asyncResult(() => undefined),
          },
          sessionId: 'verify-session',
          plan: { scenarios: [] },
          close: () => asyncResult(() => undefined),
        }
        opened.push(session)
        return { ok: true, value: session }
      }),
    verifyCandidateBlackBox: (input) =>
      asyncResult(() => {
        received.push(input)
        const repairRecommended = outcome.ok ? outcome.repairRecommended : undefined
        return {
          state: outcome.ok && outcome.state === 'block' ? 'block' : 'pass',
          detail: outcome.ok && outcome.detail !== undefined ? outcome.detail : '黑盒验证结论',
          blocking: outcome.ok && outcome.state === 'block' ? ['候选未满足需求'] : [],
          ...(repairRecommended === undefined ? {} : { repairRecommended }),
        }
      }),
  })
  return { pipeline, opened, received, statuses }
}

beforeEach(() =>
  asyncResult(() => {
    root = mkdtempSync(join(tmpdir(), 'forgeloop-blackbox-'))
    projectPath = join(root, 'project')
    mkdirSync(projectPath, { recursive: true })
    writeFileSync(join(projectPath, 'README.md'), 'fixture\n', 'utf8')
    git(['init', '-q'], projectPath)
    git(['config', 'user.email', 'forgeloop@localhost'], projectPath)
    git(['config', 'user.name', 'ForgeLoop Test'], projectPath)
    git(['add', '-A'], projectPath)
    git(['commit', '-qm', 'baseline'], projectPath)
  }),
)

afterEach(() => {
  rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('black box verification path', () => {
  it('hands the delivered candidate to the restricted session and reports success', async () => {
    const { pipeline, opened, received } = harness({ ok: true })
    const outcome = await pipeline.executeVerificationBlackBox(
      'req-blackbox',
      new AbortController().signal,
    )
    expect(outcome).toEqual({ state: 'done', detail: '黑盒验证结论' })
    expect(opened).toHaveLength(1)
    const openedSession = only(opened, '未打开黑盒验证会话')
    expect(openedSession.plan.scenarios).toEqual([])
    expect(received).toHaveLength(1)
    const legacyInput = only(received, '未收到 legacy 验证输入')
    // 候选已经包含在 snapshotCommit 里，补丁必须为空，避免二次应用。
    expect(legacyInput.candidate.diffSha256).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    )
    expect(legacyInput.candidate.snapshotCommit).toBe(
      git(['rev-parse', 'HEAD'], legacyInput.devWorkspace),
    )
    expect(legacyInput.candidate.candidateSha256).toBe('candidate-blackbox')
  })

  it('maps a repairable block back to development and an unrepairable one to failure', async () => {
    const repairable = harness({ ok: true, state: 'block', repairRecommended: true })
    expect(
      await repairable.pipeline.executeVerificationBlackBox(
        'req-blackbox',
        new AbortController().signal,
      ),
    ).toMatchObject({ state: 'repair' })
    expect(repairable.opened[0]).toBeDefined()

    const blocked = harness({ ok: true, state: 'block', repairRecommended: false })
    expect(
      await blocked.pipeline.executeVerificationBlackBox(
        'req-blackbox',
        new AbortController().signal,
      ),
    ).toMatchObject({ state: 'failed' })
  })

  it('reports an environment_error block as failure without asking development to repair', async () => {
    const detail = '独立测试阻断（environment_error）：sh: 1: patch: not found'
    const environment = harness({
      ok: true,
      state: 'block',
      repairRecommended: false,
      detail,
    })
    const outcome = await environment.pipeline.executeVerificationBlackBox(
      'req-blackbox',
      new AbortController().signal,
    )
    expect(outcome).toEqual({ state: 'failed', detail })
    expect(environment.received).toHaveLength(1)
  })

  it('fails closed when the restricted session cannot be opened', async () => {
    const { pipeline, statuses, received } = harness({
      ok: false,
      detail: '宿主未提供工具限制服务',
    })
    const outcome = await pipeline.executeVerificationBlackBox(
      'req-blackbox',
      new AbortController().signal,
    )
    expect(outcome).toEqual({ state: 'failed', detail: '宿主未提供工具限制服务' })
    expect(statuses).toContain('blocked')
    expect(received).toHaveLength(0)
  })
})
