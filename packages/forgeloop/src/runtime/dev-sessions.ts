import { randomUUID } from 'node:crypto'
import { bestEffortAsync } from './best-effort.js'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ForgeLoopConfig } from '../config.js'
import { devSessionDir, devSessionWorkspaceDir } from '../config.js'
import type { Requirement } from '../domain/requirement.js'
import type { TaskPlan } from '../domain/task-plan.js'
import { AGENT_DEV } from '../domain/agents.js'
import { sha256OfText } from '../domain/delivery.js'
import { errorMessage } from '../domain/errors.js'
import type { Repository } from '../records/repository.js'
import type { RequirementDevSessionRecord } from '../records/rows.js'
import type { AgentOpenRequest, AgentResumeRequest, AgentSession } from './agent-runner.js'
import type { ExecutionDev } from './execution-dev.js'
import { devSessionSummaryPrompt } from './prompts.js'

export interface DevSessionsDeps {
  config: ForgeLoopConfig
  repo: Repository
  now: () => string
  openAgent: (request: AgentOpenRequest) => Promise<AgentSession>
  resumeAgent?: ((request: AgentResumeRequest) => Promise<AgentSession>) | undefined
  executionDev: ExecutionDev
}

export type AcquireDevSessionResult =
  | {
      ok: true
      session: AgentSession
      sessionId: string
      workspace: string
      baselineCommit: string
      snapshotCommit: string
      selectedBy: string
      reason: string
      fresh: boolean
    }
  | {
      ok: false
      state: 'busy' | 'unavailable'
      sessionId: string
      detail: string
    }

export interface AcquireRequest {
  readonly reqId: string
  readonly requirementVersion: number
  readonly selectedSessionId: string | null
  readonly selectionReason: string
  readonly selectedBy: string
  readonly requestId: string
  readonly signal: AbortSignal
  readonly allowRebind?: boolean
}

export interface FinishDevSessionResult {
  readonly summary: string
  readonly summaryPath: string
  readonly summarySha256: string
  readonly source: 'agent' | 'fallback'
}

export class DevSessionRegistry {
  private readonly live = new Map<string, AgentSession>()

  constructor(private readonly deps: DevSessionsDeps) {}

  liveSession(sessionId: string): AgentSession | undefined {
    return this.live.get(sessionId)
  }

  private async sessionFor(
    sessionId: string,
    workspace: string,
    requirementSource?: string,
    parentSessionId?: string,
  ): Promise<AgentSession> {
    const existing = this.live.get(sessionId)
    if (existing) return existing
    if (!this.deps.resumeAgent) {
      throw new Error('宿主没有原生子 Agent 续发入口；不能新建同名会话冒充恢复')
    }
    let resumed: AgentSession | undefined
    try {
      resumed = await this.deps.resumeAgent({
        role: AGENT_DEV,
        sessionId,
        permission: 'workspace-write',
        tools: 'default',
        cwd: workspace,
        ...(hasText(parentSessionId) ? { parentSessionId } : {}),
        ...(hasText(requirementSource) ? { source: requirementSource } : {}),
        workKey: `dev-session:${sessionId}`,
      })
    } catch (error) {
      throw new Error(
        `研发会话 ${sessionId} 无法从宿主恢复：${errorMessage(error)}；记录与工作区保留，不冒充恢复`,
        { cause: error },
      )
    }
    await resumed.ensureReady?.()
    const resumedParentSessionId = resumed.parentSessionId
    if (hasText(resumedParentSessionId)) {
      this.deps.repo.updateDevSession(sessionId, {
        parentSessionId: resumedParentSessionId,
        updatedAt: this.deps.now(),
      })
    }
    this.live.set(sessionId, resumed)
    return resumed
  }

  async acquire(input: AcquireRequest): Promise<AcquireDevSessionResult> {
    const binding = this.deps.repo.requirementDevSession(input.reqId, input.requirementVersion)
    const requestedSessionId = binding?.sessionId ?? input.selectedSessionId
    const selectedSessionId = hasText(requestedSessionId) ? requestedSessionId : null
    const selectedBy = binding?.selectedBy ?? input.selectedBy
    const reason = binding?.reason ?? input.selectionReason
    if (selectedSessionId === null) return await this.createFresh({ ...input, selectedBy, reason })
    return await this.acquireSelected({
      ...input,
      binding,
      sessionId: selectedSessionId,
      selectedBy,
      reason,
    })
  }

  private async acquireSelected(
    input: AcquireRequest & {
      binding: RequirementDevSessionRecord | null
      sessionId: string
      selectedBy: string
      reason: string
    },
  ): Promise<AcquireDevSessionResult> {
    const record = this.deps.repo.devSession(input.sessionId)
    const recover = input.allowRebind === true
    if (record && record.sessionKind === 'legacy') {
      return await this.handoffLegacy(input, record)
    }
    if (!record) {
      if (input.binding && !recover) {
        return {
          ok: false,
          state: 'unavailable',
          sessionId: input.sessionId,
          detail: `需求绑定的研发会话 ${input.sessionId} 不存在；不能静默换会话`,
        }
      }
      if (input.binding) return await this.rebindAfterFailure(input, '会话记录缺失')
      return await this.createFresh({
        ...input,
        selectedBy: input.selectedBy,
        reason: input.reason,
      })
    }
    const acquired = await this.acquireExisting({
      ...input,
      workspace: record.workspace,
      reason: input.reason,
    })
    if (acquired.ok || acquired.state === 'busy' || !recover) return acquired
    return await this.rebindAfterFailure(input, acquired.detail)
  }

  private async rebindAfterFailure(
    input: { reqId: string; requirementVersion: number; requestId: string; signal: AbortSignal },
    detail: string,
  ): Promise<AcquireDevSessionResult> {
    const reason = `原研发会话不可用（${clipDetail(detail)}），改派新会话`
    return await this.createFresh({
      ...input,
      selectedBy: 'recovery',
      reason: reason.length > 500 ? reason.slice(0, 500) : reason,
    })
  }

  private async handoffLegacy(
    input: AcquireRequest & {
      binding: RequirementDevSessionRecord | null
      sessionId: string
      selectedBy: string
      reason: string
    },
    record: { workspace: string },
  ): Promise<AcquireDevSessionResult> {
    const reason = `历史顶层研发会话 ${input.sessionId} 保留原身份；在父会话下建立新的原生子 Agent，工作区与候选继续沿用`
    return await this.createFresh({
      ...input,
      selectedBy: 'recovery',
      reason,
      workspace: record.workspace,
      handoffFrom: input.sessionId,
      reuseWorkspace: true,
    })
  }

  private async acquireExisting(input: {
    reqId: string
    requirementVersion: number
    selectedBy: string
    requestId: string
    signal: AbortSignal
    sessionId: string
    workspace: string
    reason: string
  }): Promise<AcquireDevSessionResult> {
    const now = this.deps.now()
    if (!this.deps.repo.leaseDevSession(input.sessionId, input.requestId, now)) {
      return {
        ok: false,
        state: 'busy',
        sessionId: input.sessionId,
        detail: `研发会话 ${input.sessionId} 正忙；需求进入队列等待会话空闲`,
      }
    }
    try {
      const binding = this.deps.repo.requirementDevSession(input.reqId, input.requirementVersion)
      const status = await this.deps.executionDev.workspaceStatus(input.workspace)
      let baselineCommit = binding?.baselineCommit ?? ''
      let snapshotCommit = binding?.snapshotCommit ?? ''
      let fresh = false
      if (baselineCommit === '' || snapshotCommit === '' || !status.exists) {
        if (status.exists && !status.clean) {
          throw new Error(
            `研发会话 ${input.sessionId} 的工作区有未提交改动，不能按新需求基线刷新；保留现场等待人工处理`,
          )
        }
        const prepared = await this.deps.executionDev.prepareDevWorkspace(input.workspace)
        baselineCommit = prepared.baselineCommit
        snapshotCommit = prepared.snapshotCommit
        fresh = true
      }
      const bound = this.deps.repo.bindRequirementDevSession({
        reqId: input.reqId,
        requirementVersion: input.requirementVersion,
        sessionId: input.sessionId,
        workspace: input.workspace,
        baselineCommit,
        snapshotCommit,
        selectedBy: input.selectedBy,
        reason: input.reason,
        now,
      })
      const requirement = this.deps.repo.getRequirement(input.reqId)
      const session = await this.sessionFor(
        input.sessionId,
        input.workspace,
        requirement?.source,
        this.deps.repo.devSession(input.sessionId)?.parentSessionId,
      )
      return {
        ok: true,
        session,
        sessionId: input.sessionId,
        workspace: bound.workspace,
        baselineCommit: bound.baselineCommit,
        snapshotCommit: bound.snapshotCommit,
        selectedBy: bound.selectedBy,
        reason: bound.reason,
        fresh,
      }
    } catch (error) {
      this.deps.repo.releaseDevSession(input.sessionId, this.deps.now())
      return {
        ok: false,
        state: 'unavailable',
        sessionId: input.sessionId,
        detail: errorMessage(error),
      }
    }
  }

  private async createFresh(input: {
    reqId: string
    requirementVersion: number
    selectedBy: string
    reason: string
    requestId: string
    signal: AbortSignal
    workspace?: string | undefined
    handoffFrom?: string | undefined
    reuseWorkspace?: boolean | undefined
  }): Promise<AcquireDevSessionResult> {
    const sessionId = `session-fl-dev-${randomUUID()}`
    const workspace = input.workspace ?? devSessionWorkspaceDir(this.deps.config, sessionId)
    try {
      const prepared =
        input.reuseWorkspace === true
          ? {
              baselineCommit:
                this.deps.repo.requirementDevSession(input.reqId, input.requirementVersion)
                  ?.baselineCommit ??
                (await this.deps.executionDev.workspaceStatus(workspace)).head,
              snapshotCommit:
                this.deps.repo.requirementDevSession(input.reqId, input.requirementVersion)
                  ?.snapshotCommit ??
                (await this.deps.executionDev.workspaceStatus(workspace)).head,
              workspace,
            }
          : await this.deps.executionDev.prepareDevWorkspace(workspace)
      this.deps.repo.upsertDevSession({
        sessionId,
        project: this.deps.config.project,
        workspace,
        now: this.deps.now(),
        sessionKind: 'native',
        ...(hasText(input.handoffFrom) ? { handoffFrom: input.handoffFrom } : {}),
      })
      if (!this.deps.repo.leaseDevSession(sessionId, input.requestId, this.deps.now())) {
        throw new Error(`新建研发会话 ${sessionId} 后无法占用`)
      }
      this.deps.repo.bindRequirementDevSession({
        reqId: input.reqId,
        requirementVersion: input.requirementVersion,
        sessionId,
        workspace,
        baselineCommit: prepared.baselineCommit,
        snapshotCommit: prepared.snapshotCommit,
        selectedBy: input.selectedBy,
        reason: input.reason,
        now: this.deps.now(),
      })
      const requirement = this.deps.repo.getRequirement(input.reqId)
      const requirementSource = requirement?.source
      const session = await this.deps.openAgent({
        role: AGENT_DEV,
        cwd: workspace,
        permission: 'workspace-write',
        tools: 'default',
        sessionId,
        reqId: input.reqId,
        workKey: `dev-session:${sessionId}`,
        ...(hasText(requirementSource) ? { source: requirementSource } : {}),
      })
      await session.ensureReady?.()
      const parentSessionId = session.parentSessionId
      if (hasText(parentSessionId)) {
        this.deps.repo.updateDevSession(sessionId, {
          parentSessionId,
          updatedAt: this.deps.now(),
        })
      }
      this.live.set(sessionId, session)
      return {
        ok: true,
        session,
        sessionId,
        workspace,
        baselineCommit: prepared.baselineCommit,
        snapshotCommit: prepared.snapshotCommit,
        selectedBy: input.selectedBy,
        reason: input.reason,
        fresh: true,
      }
    } catch (error) {
      this.deps.repo.releaseDevSession(sessionId, this.deps.now())
      return {
        ok: false,
        state: 'unavailable',
        sessionId,
        detail: errorMessage(error),
      }
    }
  }

  async finish(input: {
    reqId: string
    requirementVersion: number
    sessionId: string
    session: AgentSession
    requirement: Requirement
    plan: TaskPlan | null
    outcome: string
  }): Promise<FinishDevSessionResult> {
    const dir = devSessionDir(this.deps.config, input.sessionId)
    mkdirSync(dir, { recursive: true })
    const transcriptPath = join(dir, `${input.reqId}-summary.jsonl`)
    let summary = ''
    let source: FinishDevSessionResult['source'] = 'agent'
    await bestEffortAsync(async () => {
      const result = await input.session.send({
        prompt: devSessionSummaryPrompt({
          requirement: input.requirement,
          plan: input.plan,
          outcome: input.outcome,
        }),
        timeoutMs: this.deps.config.agent.timeoutSeconds * 1000,
        transcriptPath,
      })
      if (result.status === 'completed' && result.text.trim()) {
        summary = result.text.trim().slice(0, 8_000)
      }
    })
    if (!summary) {
      source = 'fallback'
      summary = fallbackSummary(input.requirement, input.plan, input.outcome)
    }
    const summaryPath = join(dir, `${input.reqId}.md`)
    writeFileSync(summaryPath, `${summary}\n`, 'utf8')
    const summarySha256 = sha256OfText(summary)
    const now = this.deps.now()
    this.deps.repo.recordDevSessionSummary({
      sessionId: input.sessionId,
      reqId: input.reqId,
      summary,
      summarySha256,
      summaryPath,
      now,
    })
    const parentSessionId = input.session.parentSessionId
    this.deps.repo.updateDevSession(input.sessionId, {
      summary,
      summarySha256,
      summaryPath,
      lastReqId: input.reqId,
      state: 'idle',
      leaseRequestId: '',
      ...(hasText(parentSessionId) ? { parentSessionId } : {}),
      updatedAt: now,
    })
    this.deps.repo.releaseRequirementDevSession(input.reqId, input.requirementVersion, now)
    return { summary, summaryPath, summarySha256, source }
  }

  release(input: { sessionId: string }): void {
    this.deps.repo.releaseDevSession(input.sessionId, this.deps.now())
  }
}

function hasText(value: string | null | undefined): value is string {
  return value !== null && value !== undefined && value !== ''
}

function clipDetail(detail: string): string {
  const flattened = detail.trim().replace(/\s+/g, ' ')
  return flattened.length > 200 ? `${flattened.slice(0, 200)}…` : flattened
}

function fallbackSummary(requirement: Requirement, plan: TaskPlan | null, outcome: string): string {
  const latest = requirement.versions[requirement.versions.length - 1]
  const title = (latest?.text ?? '')
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line !== '')
    ?.slice(0, 120)
  const tasks =
    plan === null
      ? '本次未形成任务包。'
      : `任务包 v${plan.planVersion}：${plan.tasks.map((task) => task.taskId).join('、') || '无任务'}。`
  return [
    `需求 ${requirement.reqId}：${hasText(title) ? title : '（无标题）'}`,
    `需求原文：${(latest?.text ?? '').slice(0, 500)}`,
    tasks,
    `本次结局：${outcome}`,
    '会话总结由程序在模型总结不可用时生成；现场与证据目录仍可回查。',
  ].join('\n')
}
