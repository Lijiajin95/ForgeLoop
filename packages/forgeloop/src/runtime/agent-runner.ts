import { asRecord } from '../domain/json.js'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { errorMessage } from '../domain/errors.js'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { zstdDecompressSync } from 'node:zlib'
import type { AgentConfig, ForgeLoopConfig } from '../config.js'
import type { AgentIdentity } from '../domain/agents.js'
import { presetForRole } from '../domain/agents.js'
import { sha256OfText } from '../domain/delivery.js'
import { resolveSubagentSelection, type SubagentSelection } from '../domain/subagent-models.js'
import type { SessionLineageStore, SessionLinkState } from '../records/session-lineage-store.js'
import { createPluginLogger, type PluginLogger } from './log.js'
import { ParentSessions, type ResolvedParent } from './parent-session.js'

type AnyRecord = Record<string, unknown>

export interface AgentRunRequest {
  readonly role: AgentIdentity
  readonly cwd: string
  readonly prompt: string
  readonly permission: 'workspace-write' | 'danger-full-access'
  readonly timeoutMs?: number | undefined
  readonly idleTimeoutMs?: number | undefined
  readonly transcriptPath: string
  readonly signal?: AbortSignal | undefined
  readonly tools?: 'none' | 'default'
  readonly allowTools?: readonly string[]
  readonly onActivity?: (events: readonly AnyRecord[]) => void
  readonly parentSessionId?: string | undefined
  readonly source?: string | undefined
  readonly workKey?: string | undefined
  readonly parentWorkKey?: string | undefined
  readonly attempt?: number | undefined
  readonly phase?: string | undefined
  readonly childSessionId?: string | undefined
  readonly presetId?: string | undefined
  readonly candidateSha256?: string | undefined
  readonly dispatchKey?: string | undefined
  readonly reqId?: string | undefined
  readonly requirementVersion?: number | undefined
}

export interface AgentOpenRequest {
  readonly role: AgentIdentity
  readonly cwd: string
  readonly permission: 'workspace-write' | 'danger-full-access'
  readonly tools?: 'none' | 'default'
  readonly allowTools?: readonly string[]
  readonly sessionId?: string
  readonly reqId?: string
  readonly parentSessionId?: string | undefined
  readonly source?: string | undefined
  readonly workKey?: string | undefined
  readonly parentWorkKey?: string | undefined
  readonly attempt?: number | undefined
  readonly phase?: string | undefined
  readonly presetId?: string | undefined
  readonly candidateSha256?: string | undefined
  readonly requirementVersion?: number | undefined
}

export interface AgentResumeRequest {
  readonly role: AgentIdentity
  readonly sessionId: string
  readonly permission: 'workspace-write' | 'danger-full-access'
  readonly tools?: 'none' | 'default'
  readonly allowTools?: readonly string[]
  readonly cwd?: string
  readonly parentSessionId?: string | undefined
  readonly source?: string | undefined
  readonly workKey?: string | undefined
  readonly parentWorkKey?: string | undefined
  readonly attempt?: number | undefined
  readonly phase?: string | undefined
  readonly presetId?: string | undefined
  readonly candidateSha256?: string | undefined
  readonly reqId?: string | undefined
  readonly requirementVersion?: number | undefined
}

export interface AgentTurnRequest {
  readonly prompt: string
  readonly timeoutMs?: number | undefined
  readonly idleTimeoutMs?: number | undefined
  readonly transcriptPath: string
  readonly signal?: AbortSignal | undefined
  readonly onActivity?: (events: readonly AnyRecord[]) => void
  readonly key?: string | undefined
}

export interface AgentSession {
  readonly sessionId: string
  readonly parentSessionId?: string
  ensureReady?(): Promise<void>
  send(turn: AgentTurnRequest): Promise<AgentRunResult>
  close(): Promise<void>
}

export interface AgentRunResult {
  readonly status: 'completed' | 'aborted' | 'timeout' | 'error'
  readonly text: string
  readonly sessionId: string
  readonly reason: string
  readonly transcriptPath: string
  readonly durationMs: number
  readonly toolCalls: readonly string[]
  readonly parentSessionId?: string
  readonly provider?: string
  readonly model?: string
}

export interface AgentRunnerOptions {
  readonly ctx: AnyRecord
  readonly agent: AgentConfig
  readonly config?: ForgeLoopConfig
  readonly resumeTimeoutMs?: number
  readonly lineage?: SessionLineageStore
  readonly parentTimeoutMs?: number
}

function serviceOf(ctx: AnyRecord, name: string): unknown {
  const getter = ctx['get']
  if (typeof getter === 'function') return Reflect.apply(getter, ctx, [name])
  return ctx[name]
}

function isCallable(value: unknown): value is (...args: readonly unknown[]) => unknown {
  return typeof value === 'function'
}

function callableOf(
  record: AnyRecord | undefined,
  name: string,
): ((...args: readonly unknown[]) => unknown) | undefined {
  const value = record?.[name]
  return isCallable(value) ? value : undefined
}

function hasText(value: string | undefined): value is string {
  return value !== undefined && value !== ''
}

type ToolsService = { schemas(scope?: unknown): Array<{ name?: string }> }
type RestrictService = { restrict(filter: { deny: string[] }): unknown }

function selectionOf(value: unknown): { provider?: string; model?: string } {
  const record = asRecord(value)
  const provider = record?.['provider']
  const model = record?.['model']
  return {
    ...(typeof provider === 'string' ? { provider } : {}),
    ...(typeof model === 'string' ? { model } : {}),
  }
}

function restrictService(ctx: AnyRecord): RestrictService | undefined {
  const service = asRecord(serviceOf(ctx, 'tools'))
  const restrict = service?.['restrict']
  if (!isCallable(restrict)) return undefined
  return { restrict: (filter) => Reflect.apply(restrict, service, [filter]) }
}

export function restrictToolNames(
  agentCtx: AnyRecord,
  tools: ToolsService,
  allowed?: readonly string[],
): void {
  const names = tools
    .schemas()
    .map((schema) => schema.name)
    .filter((name): name is string => Boolean(name))
  const deny = allowed ? names.filter((name) => !allowed.includes(name)) : names
  const service = restrictService(agentCtx)
  if (!service) {
    throw new Error('宿主未提供工具限制服务，拒绝以未受限工具运行')
  }
  if (deny.length === 0) return
  service.restrict({ deny })
}

export function parentSelectionOf(parent: unknown): { provider: string; model: string } | null {
  const model = asRecord(asRecord(parent)?.['model'])
  const current = model?.['current']
  if (!isCallable(current)) return null
  const selection = selectionOf(Reflect.apply(current, model, []))
  const provider = selection.provider
  const chosen = selection.model
  if (provider === undefined || provider === '' || chosen === undefined || chosen === '')
    return null
  return { provider, model: chosen }
}

function textOfContent(content: unknown): string {
  if (!Array.isArray(content)) return ''
  return content
    .filter((block): block is AnyRecord => typeof block === 'object' && block !== null)
    .filter((block) => block['type'] === 'text' && typeof block['text'] === 'string')
    .map((block) => String(block['text']))
    .join('\n')
    .trim()
}

function extractAssistantText(events: readonly AnyRecord[]): string {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (!event || event['type'] !== 'assistant/message') continue
    const data = asRecord(event['data'])
    const message = asRecord(data?.['message'])
    const text = textOfContent(message?.['content'])
    if (text) return text
  }
  return ''
}

function toolCallsOf(events: readonly AnyRecord[]): string[] {
  const names: string[] = []
  for (const event of events) {
    if (event['type'] !== 'tool/call') continue
    const data = asRecord(event['data'])
    if (typeof data?.['name'] === 'string') names.push(data['name'])
  }
  return names
}

const DEBUG_TEXT_LIMIT = 8_000

function clipDebug(value: unknown): string {
  let text: string
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value)
  } catch {
    text = String(value)
  }
  return text.length > DEBUG_TEXT_LIMIT ? `${text.slice(0, DEBUG_TEXT_LIMIT)}…[truncated]` : text
}

function closedSessionResult(sessionId: string, transcriptPath: string): AgentRunResult {
  return {
    status: 'error',
    text: '',
    sessionId,
    reason: '会话已结束，不能继续投递回合',
    transcriptPath,
    durationMs: 0,
    toolCalls: [],
  }
}

export class AgentRunner {
  private readonly ctx: AnyRecord
  private readonly agent: AgentConfig
  private readonly config: ForgeLoopConfig | undefined
  private readonly parents: ParentSessions
  private readonly lineage: SessionLineageStore | undefined
  private readonly toolLimit: number
  private logger: PluginLogger | null = null

  constructor(options: AgentRunnerOptions) {
    this.ctx = options.ctx
    this.agent = options.agent
    this.config = options.config
    this.lineage = options.lineage
    this.toolLimit = options.agent.maxToolCallsPerTurn ?? -1
    this.parents = new ParentSessions({
      ctx: options.ctx,
      project: options.config?.project ?? '',
      agent: options.agent,
      lineage: options.lineage,
      resolveSelection: () => this.resolveSelection(),
      timeoutMs: options.parentTimeoutMs ?? options.resumeTimeoutMs ?? 60_000,
    })
  }

  private debugLog(message: string, context: Record<string, unknown>): void {
    if (!this.config || this.config.logging.level !== 'debug') return
    this.logger ??= createPluginLogger(this.config)
    this.logger.debug(message, context)
  }

  resolveSelection(): { provider: string; model: string } {
    if (this.agent.provider && this.agent.model) {
      return { provider: this.agent.provider, model: this.agent.model }
    }
    const selection = this.selectionFor(null)
    if (selection.source === 'none') {
      throw new Error(
        '没有可用的模型选择：子 Agent 会继承父会话的模型；' +
          '父会话没有可用模型时，请在插件配置里设置 agent.provider 与 agent.model，' +
          '或设置 agent.subagentModels.defaultModel（需要先启用 agent.subagentModels.enabled）',
      )
    }
    return { provider: selection.provider, model: selection.model }
  }

  /** 子 Agent 的模型选择：按启用状态与白名单判定，parent 是宿主给定的事实，不参与白名单。 */
  selectionFor(
    parent: { provider: string; model: string } | null,
    requested?: { provider: string; model: string } | null,
  ): SubagentSelection {
    return resolveSubagentSelection({
      setting: this.agent.subagentModels,
      parent,
      requested: requested ?? null,
    })
  }

  /**
   * 子 Agent 的模型来源：父会话存在时返回 null，交给宿主 `resolveChildAgentOptions`
   * 用父 Agent 的会话级选择打底；只有宿主没有给出选择时才落到本插件配置的默认路由。
   */
  childSelectionFor(parent: unknown): { provider: string; model: string } | null {
    const inherited = parentSelectionOf(parent)
    if (inherited !== null) return null
    return this.resolveSelection()
  }

  private parentRequest(request: {
    parentSessionId?: string | undefined
    source?: string | undefined
    workKey?: string | undefined
    parentWorkKey?: string | undefined
    reqId?: string | undefined
    cwd: string
    signal?: AbortSignal | undefined
  }): {
    parentSessionId?: string
    source?: string
    workKey?: string
    cwd: string
    signal?: AbortSignal
  } {
    const reqId = request.reqId
    const parentWorkKey =
      request.parentWorkKey ?? (hasText(reqId) ? `requirement:${reqId}` : request.workKey)
    return {
      cwd: request.cwd,
      ...(hasText(request.parentSessionId) ? { parentSessionId: request.parentSessionId } : {}),
      ...(hasText(request.source) ? { source: request.source } : {}),
      ...(hasText(parentWorkKey) ? { workKey: parentWorkKey } : {}),
      ...(request.signal ? { signal: request.signal } : {}),
    }
  }

  private childIdFor(request: {
    role: AgentIdentity
    workKey?: string | undefined
    phase?: string | undefined
    attempt?: number | undefined
    cwd: string
    prompt: string
  }): string {
    const trimmedWorkKey = request.workKey?.trim()
    const key = hasText(trimmedWorkKey)
      ? trimmedWorkKey
      : `${request.role}:${request.phase ?? ''}:${request.cwd}:${request.prompt.slice(0, 120)}`
    const digest = sha256OfText(
      `${this.config?.project ?? ''}\u0000${key}\u0000${request.attempt ?? 1}`,
    ).slice(0, 20)
    return `session-fl-${request.role}-${digest}`
  }

  private linkStateFor(status: AgentRunResult['status']): SessionLinkState {
    if (status === 'completed') return 'completed'
    if (status === 'aborted') return 'aborted'
    if (status === 'timeout') return 'timeout'
    return 'failed'
  }

  private recordLink(input: {
    request: AgentRunRequest
    parentSessionId: string
    childSessionId: string
    state: SessionLinkState
    detail?: string
  }): void {
    this.lineage?.recordSessionLink({
      childSessionId: input.childSessionId,
      parentSessionId: input.parentSessionId,
      project: this.config?.project ?? '',
      role: input.request.role,
      reqId: input.request.reqId,
      requirementVersion: input.request.requirementVersion ?? 0,
      attempt: input.request.attempt ?? 0,
      phase: input.request.phase ?? '',
      workKey: input.request.workKey ?? '',
      candidateSha256: input.request.candidateSha256 ?? '',
      provider: this.resolveSelection().provider,
      model: this.resolveSelection().model,
      transcriptPath: input.request.transcriptPath,
      state: input.state,
      detail: input.detail ?? '',
      now: new Date().toISOString(),
    })
  }

  private presetFor(input: {
    readonly role: AgentIdentity
    readonly tools?: 'none' | 'default' | undefined
    readonly presetId?: string | undefined
  }): string {
    return presetForRole(input.role, {
      ...(input.tools ? { tools: input.tools } : {}),
      ...(hasText(input.presetId) ? { presetId: input.presetId } : {}),
    })
  }

  private sessionOptions(input: {
    readonly childId: string
    readonly role: AgentIdentity
    readonly cwd: string
    readonly tools?: 'none' | 'default' | undefined
    readonly presetId?: string | undefined
    readonly parent: Parameters<AgentRunner['parentRequest']>[0]
    readonly mode: 'reconcile' | 'continue'
    readonly allowCreate: boolean
    readonly workKey?: string | undefined
    readonly reqId?: string | undefined
    readonly requirementVersion?: number | undefined
    readonly attempt?: number | undefined
    readonly phase?: string | undefined
    readonly candidateSha256?: string | undefined
  }): NativeSessionOptions {
    return {
      runner: this,
      childId: input.childId,
      role: input.role,
      cwd: input.cwd,
      presetId: this.presetFor(input),
      parent: this.parentRequest(input.parent),
      mode: input.mode,
      allowCreate: input.allowCreate,
      ...(hasText(input.workKey) ? { workKey: input.workKey } : {}),
      ...(hasText(input.reqId) ? { reqId: input.reqId } : {}),
      ...(input.requirementVersion === undefined
        ? {}
        : { requirementVersion: input.requirementVersion }),
      ...(input.attempt === undefined ? {} : { attempt: input.attempt }),
      ...(hasText(input.phase) ? { phase: input.phase } : {}),
      ...(hasText(input.candidateSha256) ? { candidateSha256: input.candidateSha256 } : {}),
    }
  }

  private turnOptions(turn: AgentTurnRequest): {
    prompt: string
    timeoutMs?: number
    idleTimeoutMs?: number
    transcriptPath: string
    signal?: AbortSignal
    onActivity?: (events: readonly AnyRecord[]) => void
    key?: string
  } {
    return {
      prompt: turn.prompt,
      ...(turn.timeoutMs === undefined ? {} : { timeoutMs: turn.timeoutMs }),
      ...(turn.idleTimeoutMs === undefined ? {} : { idleTimeoutMs: turn.idleTimeoutMs }),
      transcriptPath: turn.transcriptPath,
      ...(turn.signal ? { signal: turn.signal } : {}),
      ...(turn.onActivity ? { onActivity: turn.onActivity } : {}),
      ...(hasText(turn.key) ? { key: turn.key } : {}),
    }
  }

  open(request: AgentOpenRequest): Promise<AgentSession> {
    const childId =
      request.sessionId ??
      this.childIdFor({
        role: request.role,
        ...(hasText(request.workKey) ? { workKey: request.workKey } : {}),
        ...(hasText(request.phase) ? { phase: request.phase } : {}),
        cwd: request.cwd,
        prompt: '',
      })
    return Promise.resolve(
      new NativeSubagentSession(
        this.sessionOptions({
          childId,
          role: request.role,
          cwd: request.cwd,
          ...(request.tools ? { tools: request.tools } : {}),
          ...(hasText(request.presetId) ? { presetId: request.presetId } : {}),
          parent: request,
          mode: 'continue',
          allowCreate: true,
          ...(hasText(request.workKey) ? { workKey: request.workKey } : {}),
          ...(hasText(request.reqId) ? { reqId: request.reqId } : {}),
          ...(request.requirementVersion === undefined
            ? {}
            : { requirementVersion: request.requirementVersion }),
          ...(request.attempt === undefined ? {} : { attempt: request.attempt }),
          ...(hasText(request.phase) ? { phase: request.phase } : {}),
          ...(hasText(request.candidateSha256) ? { candidateSha256: request.candidateSha256 } : {}),
        }),
      ),
    )
  }

  resume(request: AgentResumeRequest): Promise<AgentSession> {
    const cwd = request.cwd ?? this.config?.projectPath ?? process.cwd()
    return Promise.resolve(
      new NativeSubagentSession(
        this.sessionOptions({
          childId: request.sessionId,
          role: request.role,
          cwd,
          ...(request.tools ? { tools: request.tools } : {}),
          ...(hasText(request.presetId) ? { presetId: request.presetId } : {}),
          parent: { ...request, cwd },
          mode: 'continue',
          allowCreate: true,
          ...(hasText(request.workKey) ? { workKey: request.workKey } : {}),
          ...(hasText(request.reqId) ? { reqId: request.reqId } : {}),
          ...(request.requirementVersion === undefined
            ? {}
            : { requirementVersion: request.requirementVersion }),
          ...(request.attempt === undefined ? {} : { attempt: request.attempt }),
          ...(hasText(request.phase) ? { phase: request.phase } : {}),
          ...(hasText(request.candidateSha256) ? { candidateSha256: request.candidateSha256 } : {}),
        }),
      ),
    )
  }

  private runSession(request: AgentRunRequest, childId: string): NativeSubagentSession {
    return new NativeSubagentSession(
      this.sessionOptions({
        childId,
        role: request.role,
        cwd: request.cwd,
        ...(request.tools ? { tools: request.tools } : {}),
        ...(hasText(request.presetId) ? { presetId: request.presetId } : {}),
        parent: request,
        mode: hasText(request.childSessionId) ? 'continue' : 'reconcile',
        allowCreate: !hasText(request.childSessionId),
        ...(hasText(request.workKey) ? { workKey: request.workKey } : {}),
        ...(hasText(request.reqId) ? { reqId: request.reqId } : {}),
        ...(request.requirementVersion === undefined
          ? {}
          : { requirementVersion: request.requirementVersion }),
        ...(request.attempt === undefined ? {} : { attempt: request.attempt }),
        ...(hasText(request.phase) ? { phase: request.phase } : {}),
        ...(hasText(request.candidateSha256) ? { candidateSha256: request.candidateSha256 } : {}),
      }),
    )
  }

  async run(request: AgentRunRequest): Promise<AgentRunResult> {
    let childId = request.childSessionId
    if (childId === undefined) {
      childId = this.childIdFor({
        role: request.role,
        ...(hasText(request.workKey) ? { workKey: request.workKey } : {}),
        ...(hasText(request.phase) ? { phase: request.phase } : {}),
        ...(request.attempt === undefined ? {} : { attempt: request.attempt }),
        cwd: request.cwd,
        prompt: request.prompt,
      })
    }
    const session = this.runSession(request, childId)
    const started = Date.now()
    const turn = this.turnOptions(request)
    const result = await session.send({
      ...turn,
      ...(hasText(request.dispatchKey) ? { key: request.dispatchKey } : {}),
    })
    this.logTurn({ request, result, started })
    return result
  }

  private logTurn(input: {
    request: AgentRunRequest
    result: AgentRunResult
    started: number
  }): void {
    const selection = this.resolveSelection()
    this.debugLog('agent.turn', {
      event: 'agent.turn',
      role: input.request.role,
      provider: selection.provider,
      model: selection.model,
      sessionId: input.result.sessionId,
      parentSessionId: input.result.parentSessionId ?? '',
      status: input.result.status,
      reason: input.result.reason,
      durationMs: input.result.durationMs,
      toolCalls: input.result.toolCalls,
      prompt: clipDebug(input.request.prompt),
      output: clipDebug(input.result.text),
    })
  }
}

interface NativeSessionOptions {
  readonly runner: AgentRunner
  readonly childId: string
  readonly role: AgentIdentity
  readonly cwd: string
  readonly presetId: string
  readonly parent: {
    parentSessionId?: string
    source?: string
    workKey?: string
    cwd: string
    signal?: AbortSignal
  }
  readonly mode: 'reconcile' | 'continue'
  readonly allowCreate: boolean
  readonly reqId?: string
  readonly requirementVersion?: number
  readonly workKey?: string
  readonly attempt?: number
  readonly phase?: string
  readonly candidateSha256?: string
}

interface TurnWait {
  readonly kind: 'turn' | 'aborted' | 'timeout' | 'budget'
  readonly events: readonly AnyRecord[]
}

function dispatchMarker(childId: string, prompt: string): string {
  return `<!-- forgeloop-dispatch:${sha256OfText(`${childId}\u0000${prompt}`).slice(0, 24)} -->`
}

const DISPATCH_MARKER_PREFIX = '<!-- forgeloop-dispatch:'

function dispatchHashes(text: string): string[] {
  const hashes: string[] = []
  let index = text.indexOf(DISPATCH_MARKER_PREFIX)
  while (index >= 0) {
    const start = index + DISPATCH_MARKER_PREFIX.length
    hashes.push(text.slice(start, start + 24))
    index = text.indexOf(DISPATCH_MARKER_PREFIX, start)
  }
  return hashes
}

function dispatchOnlyEvents(events: readonly AnyRecord[], marker: string): readonly AnyRecord[] {
  const ours = dispatchHashes(marker)
  const dispatch: AnyRecord[] = []
  for (const event of events) {
    if (
      dispatch.length > 0 &&
      dispatchHashes(JSON.stringify(event)).some((hash) => !ours.includes(hash))
    )
      break
    dispatch.push(event)
    if (event['type'] === 'turn/end') break
  }
  return dispatch
}

function withMarker(prompt: string, marker: string): string {
  return `${marker}\n${prompt}`
}

function eventList(value: unknown): readonly AnyRecord[] {
  return Array.isArray(value)
    ? value.filter((event): event is AnyRecord => typeof event === 'object' && event !== null)
    : []
}

function turnEndOf(events: readonly AnyRecord[]): { kind: string; detail: string } {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (!event || event['type'] !== 'turn/end') continue
    const data = asRecord(event['data'])
    const reason = asRecord(data?.['reason'])
    const kind = typeof reason?.['kind'] === 'string' ? reason['kind'] : ''
    const error = asRecord(reason?.['error'])
    return { kind, detail: typeof error?.['message'] === 'string' ? error['message'] : '' }
  }
  return { kind: '', detail: '回合未给出结束原因' }
}

class NativeSubagentSession implements AgentSession {
  readonly sessionId: string
  parentSessionId = ''
  private readonly options: NativeSessionOptions
  private closed = false

  constructor(options: NativeSessionOptions) {
    this.options = options
    this.sessionId = options.childId
  }

  private refuseUnmarkedResume(existing: boolean, missingMarker: boolean): boolean {
    if (this.options.mode !== 'reconcile' || !existing || !missingMarker) return false
    return this.options.runner['lineage']?.sessionLink(this.sessionId) !== null
  }

  private toolLimitOf(): number {
    const limit = this.options.runner['toolLimit']
    return typeof limit === 'number' ? limit : -1
  }

  private budgetReason(events: readonly AnyRecord[]): string {
    return `Agent 回合工具调用 ${toolCallsOf(events).length} 次，超过上限 ${this.toolLimitOf()} 次；已取消`
  }

  async send(turn: AgentTurnRequest): Promise<AgentRunResult> {
    const started = Date.now()
    if (this.closed) return closedSessionResult(this.sessionId, turn.transcriptPath)
    const runner = this.options.runner
    let parent: ResolvedParent | null = null
    try {
      parent = await runner['parents'].resolve({
        ...this.options.parent,
        ...(turn.signal ? { signal: turn.signal } : {}),
      })
      this.parentSessionId = parent.sessionId
      const marker = dispatchMarker(this.sessionId, turn.prompt)
      const prompt = withMarker(turn.prompt, marker)
      const subagents = asRecord(serviceOf(runner['ctx'], 'subagents'))
      const startActivation = callableOf(subagents, 'startActivation')
      if (!subagents || startActivation === undefined) {
        throw new Error('宿主没有 subagents.startActivation；拒绝以顶层角色会话冒充原生子 Agent')
      }
      const existing = await this.childExists()
      if (!existing && !this.options.allowCreate) {
        throw new Error(
          `子会话 ${this.sessionId} 不存在或不可续发；拒绝用同一身份新建执行或冒充恢复`,
        )
      }
      const prior = existing ? await this.readMarker(this.sessionId, marker) : undefined
      if (this.refuseUnmarkedResume(existing, prior === undefined)) {
        const refused = this.resultFromEvents({
          events: [],
          started,
          turn,
          status: 'error',
          reason: `子会话 ${this.sessionId} 已存在但没有本次派发记录；保留现场等待核对，不重复派发`,
        })
        this.markPending(refused)
        return refused
      }
      if (existing && prior !== undefined) {
        if (prior.completed) {
          const result = this.resultFromEvents({
            events: prior.events,
            started,
            turn,
            status: 'completed',
            reason: '已有同一派发的完成结果；按证据复用，不重复派发',
          })
          this.settleLink(result)
          return result
        }
        if (!prior.ended) {
          const result = this.resultFromEvents({
            events: prior.events,
            started,
            turn,
            status: 'error',
            reason: '已有同一派发但回合未收口；保留现场等待核对，不重复派发',
          })
          this.markPending(result)
          return result
        }
      }
      const linkParent = parent.sessionId
      runner['recordLink']({
        request: this.linkRequest(turn),
        parentSessionId: linkParent,
        childSessionId: this.sessionId,
        state: 'dispatching',
      })
      if (existing) {
        return await this.sendToExisting(parent, turn, prompt, started)
      }
      return await this.startChild({
        subagents,
        startActivation,
        parent,
        turn,
        prompt,
        started,
      })
    } finally {
      await runner['parents'].release(parent)
    }
  }

  private linkRequest(turn: AgentTurnRequest): AgentRunRequest {
    return {
      role: this.options.role,
      cwd: this.options.cwd,
      prompt: turn.prompt,
      permission: 'workspace-write',
      transcriptPath: turn.transcriptPath,
      ...(hasText(this.options.workKey) ? { workKey: this.options.workKey } : {}),
      ...(this.options.attempt === undefined ? {} : { attempt: this.options.attempt }),
      ...(hasText(this.options.phase) ? { phase: this.options.phase } : {}),
      ...(hasText(this.options.reqId) ? { reqId: this.options.reqId } : {}),
      ...(this.options.requirementVersion === undefined
        ? {}
        : { requirementVersion: this.options.requirementVersion }),
    }
  }

  private async childExists(): Promise<boolean> {
    const query = asRecord(serviceOf(this.options.runner['ctx'], 'sessionQuery'))
    const observe = query?.['observeSession']
    if (typeof observe !== 'function') return false
    try {
      const observation = asRecord(await Reflect.apply(observe, query, [this.sessionId, {}]))
      const id = asRecord(asRecord(observation?.['header']))?.['id']
      const dispose = observation?.['dispose']
      if (typeof dispose === 'function') {
        try {
          await Reflect.apply(dispose, observation, [])
        } catch {
          // 观察句柄释放失败不影响存在性判断。
        }
      }
      return id === this.sessionId
    } catch {
      return false
    }
  }

  private async readMarker(
    childId: string,
    marker: string,
  ): Promise<{ completed: boolean; ended: boolean; events: readonly AnyRecord[] } | undefined> {
    const events = await readChildEvents(this.options.runner['ctx'], childId)
    let markerIndex = -1
    for (let index = events.length - 1; index >= 0; index -= 1) {
      if (JSON.stringify(events[index]).includes(marker)) {
        markerIndex = index
        break
      }
    }
    if (markerIndex < 0) return undefined
    const after = dispatchOnlyEvents(events.slice(markerIndex), marker)
    return {
      completed: turnEndOf(after).kind === 'completed',
      ended: after.some((event) => event['type'] === 'turn/end'),
      events: after,
    }
  }

  private resultFromEvents(input: {
    events: readonly AnyRecord[]
    started: number
    turn: AgentTurnRequest
    status: AgentRunResult['status']
    reason: string
  }): AgentRunResult {
    const text = extractAssistantText(input.events)
    return {
      status: input.status,
      text,
      sessionId: this.sessionId,
      reason: input.reason,
      transcriptPath: input.turn.transcriptPath,
      durationMs: Date.now() - input.started,
      toolCalls: toolCallsOf(input.events),
      parentSessionId: this.parentSessionId,
      provider: this.options.runner['resolveSelection']().provider,
      model: this.options.runner['resolveSelection']().model,
    }
  }

  private settleLink(result: AgentRunResult): void {
    this.options.runner['lineage']?.settleSessionLink({
      childSessionId: this.sessionId,
      state: this.options.runner['linkStateFor'](result.status),
      detail: result.reason,
      transcriptPath: result.transcriptPath,
      now: new Date().toISOString(),
    })
  }

  private markPending(result: AgentRunResult): void {
    this.options.runner['lineage']?.settleSessionLink({
      childSessionId: this.sessionId,
      state: 'pending_reconcile',
      detail: result.reason,
      transcriptPath: result.transcriptPath,
      now: new Date().toISOString(),
    })
  }

  private async sendToExisting(
    parent: ResolvedParent,
    turn: AgentTurnRequest,
    prompt: string,
    started: number,
  ): Promise<AgentRunResult> {
    const ctx = this.options.runner['ctx']
    const subagents = asRecord(serviceOf(ctx, 'subagents'))
    const sendMessage = subagents?.['sendMessage']
    if (typeof sendMessage !== 'function') {
      throw new Error('宿主没有 subagents.sendMessage；不能续发已有的原生子 Agent')
    }
    const wait = this.waitForTurn(turn)
    try {
      await Reflect.apply(sendMessage, subagents, [
        parent.agent,
        this.sessionId,
        [{ type: 'text', text: prompt }],
        { signal: turn.signal ?? new AbortController().signal },
      ])
    } catch (error) {
      wait.cancel()
      throw new Error(`续发子 Agent ${this.sessionId} 失败：${errorMessage(error)}`, {
        cause: error,
      })
    }
    const observed = await wait.promise
    return await this.finishTurn(observed, turn, started)
  }

  private activationSpec(input: {
    parent: ResolvedParent
    turn: AgentTurnRequest
    prompt: string
  }): AnyRecord {
    const fallback = this.options.runner['childSelectionFor'](input.parent.agent)
    const controllerSignal = input.turn.signal ?? new AbortController().signal
    return {
      provider: 'spawn',
      label: `forgeloop ${this.options.role} ${this.options.phase ?? ''}`.trim(),
      name: `${nameFor(this.options.role, this.options.phase ?? '').slice(0, 23)}-${this.sessionId.slice(-8)}`,
      childId: this.sessionId,
      parent: input.parent.agent,
      prompt: [{ type: 'text', text: input.prompt }],
      agentPreset: this.options.presetId,
      cwd: this.options.cwd,
      // 父会话有选择时省略 agentOptions，让宿主按父 Agent 的会话级选择解析子路由。
      ...(fallback === null ? {} : { agentOptions: fallback }),
      delivery: 'caller',
      signal: controllerSignal,
    }
  }

  private async startChild(input: {
    subagents: AnyRecord
    startActivation: (...args: readonly unknown[]) => unknown
    parent: ResolvedParent
    turn: AgentTurnRequest
    prompt: string
    started: number
  }): Promise<AgentRunResult> {
    const { subagents, startActivation, parent, turn, prompt, started } = input
    const ctx = this.options.runner['ctx']
    const controller = new AbortController()
    const caller = turn.signal
    const onAbort = (): void => {
      controller.abort()
    }
    caller?.addEventListener('abort', onAbort, { once: true })
    if (caller?.aborted === true) controller.abort()
    const wait = this.waitForActivation(turn)
    try {
      let activation: unknown
      try {
        activation = await Reflect.apply(startActivation, subagents, [
          this.activationSpec({ parent, turn, prompt }),
        ])
      } catch (error) {
        wait.cancel()
        const message = errorMessage(error)
        if (!this.options.allowCreate && /already exists|DUPLICATE_CHILD/u.test(message)) {
          throw new Error(`子会话 ${this.sessionId} 已存在但不可续发：${message}`, { cause: error })
        }
        throw new Error(`启动原生子 Agent 失败：${message}`, { cause: error })
      }
      const record = asRecord(activation)
      if (!record) {
        wait.cancel()
        throw new Error('宿主启动子 Agent 后没有返回 activation')
      }
      wait.attach(record)
      const observed = await wait.promise
      if (observed.kind !== 'turn') {
        await disposeActivation(record)
        return await this.finishTurn(observed, turn, started)
      }
      const captured = await readChildEvents(ctx, this.sessionId)
      if (captured.length > 0) {
        return await this.finishTurn({ kind: 'turn', events: captured }, turn, started)
      }
      const resultRecord = asRecord(await Promise.resolve(record['result']).catch(() => undefined))
      const output = Array.isArray(resultRecord?.['output']) ? resultRecord['output'] : []
      const stopReason =
        typeof resultRecord?.['stopReason'] === 'string' ? resultRecord['stopReason'] : 'error'
      const synthetic: AnyRecord[] = [
        {
          type: 'assistant/message',
          data: { message: { content: output } },
        },
        { type: 'turn/end', data: { reason: { kind: stopReason } } },
      ]
      return await this.finishTurn({ kind: 'turn', events: synthetic }, turn, started)
    } finally {
      caller?.removeEventListener('abort', onAbort)
    }
  }

  private async finishTurn(
    observed: TurnWait,
    turn: AgentTurnRequest,
    started: number,
  ): Promise<AgentRunResult> {
    if (observed.kind === 'budget') {
      const result = this.resultFromEvents({
        events: observed.events,
        started,
        turn,
        status: 'error',
        reason: this.budgetReason(observed.events),
      })
      await this.writeTranscript(turn.transcriptPath)
      this.settleLink(result)
      return result
    }
    if (observed.kind === 'aborted') {
      const result = this.resultFromEvents({
        events: observed.events,
        started,
        turn,
        status: 'aborted',
        reason: '原生子 Agent 因停止请求被取消；回合未正常完成',
      })
      await this.writeTranscript(turn.transcriptPath)
      this.settleLink(result)
      return result
    }
    if (observed.kind === 'timeout') {
      const result = this.resultFromEvents({
        events: observed.events,
        started,
        turn,
        status: 'timeout',
        reason: `原生子 Agent 超过 ${Math.round((turn.timeoutMs ?? 0) / 1000)} 秒上限，已取消`,
      })
      await this.writeTranscript(turn.transcriptPath)
      this.settleLink(result)
      return result
    }
    const turnEnd = turnEndOf(observed.events)
    const text = extractAssistantText(observed.events)
    const toolCalls = toolCallsOf(observed.events)
    const toolLimit = this.toolLimitOf()
    if (toolLimit > 0 && toolCalls.length > toolLimit) {
      const result = this.resultFromEvents({
        events: observed.events,
        started,
        turn,
        status: 'error',
        reason: this.budgetReason(observed.events),
      })
      await this.writeTranscript(turn.transcriptPath)
      this.settleLink(result)
      return result
    }
    const status: AgentRunResult['status'] =
      turnEnd.kind === 'completed'
        ? text
          ? 'completed'
          : 'error'
        : turnEnd.kind === 'aborted'
          ? 'aborted'
          : 'error'
    const reason =
      status === 'completed'
        ? ''
        : status === 'aborted'
          ? '原生子 Agent 被取消；回合未正常完成'
          : turnEnd.kind === 'completed'
            ? '原生子 Agent 完成但没有产出可用文本'
            : `原生子 Agent 未正常完成：${turnEnd.kind || '未给出结束原因'}${turnEnd.detail ? `（${turnEnd.detail}）` : ''}`
    const result: AgentRunResult = {
      status,
      text,
      sessionId: this.sessionId,
      reason,
      transcriptPath: turn.transcriptPath,
      durationMs: Date.now() - started,
      toolCalls,
      parentSessionId: this.parentSessionId,
      provider: this.options.runner['resolveSelection']().provider,
      model: this.options.runner['resolveSelection']().model,
    }
    await this.writeTranscript(turn.transcriptPath)
    this.settleLink(result)
    return result
  }

  private async writeTranscript(path: string): Promise<void> {
    const events = await readChildEvents(this.options.runner['ctx'], this.sessionId)
    if (events.length === 0) return
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, `${events.map((event) => JSON.stringify(event)).join('\n')}\n`, 'utf8')
  }

  private waitForTurn(turn: AgentTurnRequest): {
    promise: Promise<TurnWait>
    cancel(): void
  } {
    const ctx = this.options.runner['ctx']
    const childId = this.sessionId
    const events: AnyRecord[] = []
    let settled = false
    let resolve!: (value: TurnWait) => void
    const promise = new Promise<TurnWait>((done) => {
      resolve = done
    })
    let disposer: (() => void) | undefined
    let poll: ReturnType<typeof setInterval> | undefined
    let deadline: ReturnType<typeof setTimeout> | undefined
    let idle: ReturnType<typeof setTimeout> | undefined
    const idleMs = turn.idleTimeoutMs ?? 0
    let activityCursor = 0
    const activity = turn.onActivity
      ? setInterval(() => {
          void readChildEvents(this.options.runner['ctx'], this.sessionId).then((items) => {
            const fresh = items.slice(activityCursor)
            if (fresh.length === 0) return
            activityCursor = items.length
            try {
              turn.onActivity?.(fresh)
            } catch {
              // 活动快照失败不能丢失回合结果。
            }
          })
        }, 1_000)
      : undefined
    activity?.unref()

    const finish = (kind: TurnWait['kind']): void => {
      if (settled) return
      settled = true
      if (deadline) clearTimeout(deadline)
      if (idle) clearTimeout(idle)
      if (poll) clearInterval(poll)
      disposer?.()
      resolve({ kind, events: [...events] })
    }
    const interrupt = (): void => {
      const subagents = asRecord(serviceOf(ctx, 'subagents'))
      const interruptFn = subagents?.['interrupt']
      if (typeof interruptFn === 'function') {
        try {
          Reflect.apply(interruptFn, subagents, [childId, { kind: 'user' }])
        } catch {
          // 中断失败仍按超时/取消收口，具体结果由宿主事件决定。
        }
      }
    }
    const armIdle = (): void => {
      if (idleMs <= 0) return
      if (idle) clearTimeout(idle)
      idle = setTimeout(() => {
        interrupt()
        finish('timeout')
      }, idleMs)
      idle.unref()
    }
    const budget = { calls: 0, limit: this.toolLimitOf() }
    const accept = (event: AnyRecord): void => {
      events.push(event)
      if (budget.limit > 0 && event['type'] === 'tool/call' && ++budget.calls > budget.limit) {
        interrupt()
        finish('budget')
        return
      }
      armIdle()
      try {
        turn.onActivity?.([event])
      } catch {
        // 活动快照失败不能丢失回合结果。
      }
      if (event['type'] === 'turn/end') finish('turn')
    }
    const on = ctx['on']
    if (typeof on === 'function') {
      const listener = (session: unknown, event: unknown): void => {
        if (asRecord(session)?.['id'] !== childId) return
        const record = asRecord(event)
        if (record) accept(record)
      }
      const dispose: unknown = Reflect.apply(on, ctx, ['session/event', listener])
      if (isCallable(dispose)) disposer = () => Reflect.apply(dispose, undefined, [])
    } else {
      let cursor = -1
      poll = setInterval(() => {
        void readChildEvents(ctx, childId).then((items) => {
          for (let index = 0; index < items.length; index += 1) {
            const event = items[index]
            if (!event) continue
            const seq = typeof event['seq'] === 'number' ? event['seq'] : index
            if (seq <= cursor) continue
            cursor = seq
            accept(event)
          }
        })
      }, 100)
      poll.unref()
    }
    const timeoutMs = turn.timeoutMs ?? -1
    if (timeoutMs > 0) {
      deadline = setTimeout(() => {
        interrupt()
        finish('timeout')
      }, timeoutMs)
      deadline.unref()
    }
    const signal = turn.signal
    const onAbort = (): void => {
      interrupt()
      finish('aborted')
    }
    if (signal?.aborted === true) {
      onAbort()
    } else {
      signal?.addEventListener('abort', onAbort, { once: true })
      const previous = disposer
      disposer = () => {
        previous?.()
        signal?.removeEventListener('abort', onAbort)
      }
    }
    armIdle()
    return {
      promise,
      cancel: () => {
        finish('aborted')
      },
    }
  }

  private waitForActivation(turn: AgentTurnRequest): {
    promise: Promise<TurnWait>
    attach(activation: AnyRecord): void
    cancel(): void
  } {
    const events: AnyRecord[] = []
    let settled = false
    let resolve!: (value: TurnWait) => void
    const promise = new Promise<TurnWait>((done) => {
      resolve = done
    })
    let activation: AnyRecord | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let idle: ReturnType<typeof setTimeout> | undefined
    let activityCursor = 0
    const activity = turn.onActivity
      ? setInterval(() => {
          void readChildEvents(this.options.runner['ctx'], this.sessionId).then((items) => {
            const fresh = items.slice(activityCursor)
            if (fresh.length === 0) return
            activityCursor = items.length
            try {
              turn.onActivity?.(fresh)
            } catch {
              // 活动快照失败不能丢失回合结果。
            }
          })
        }, 1_000)
      : undefined
    activity?.unref()
    const idleMs = turn.idleTimeoutMs ?? 0
    const finish = (kind: TurnWait['kind']): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (idle) clearTimeout(idle)
      if (activity) clearInterval(activity)
      resolve({ kind, events: [...events] })
    }
    const armIdle = (): void => {
      if (idleMs <= 0) return
      if (idle) clearTimeout(idle)
      idle = setTimeout(() => {
        void disposeActivation(activation)
        finish('timeout')
      }, idleMs)
      idle.unref()
    }
    const onAbort = (): void => {
      void disposeActivation(activation)
      finish('aborted')
    }
    const timeoutMs = turn.timeoutMs ?? -1
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        void disposeActivation(activation)
        finish('timeout')
      }, timeoutMs)
      timer.unref()
    }
    turn.signal?.addEventListener('abort', onAbort, { once: true })
    if (turn.signal?.aborted === true) onAbort()
    armIdle()
    return {
      promise,
      attach: (value) => {
        activation = value
        const pending = value['result']
        if (pending === undefined) {
          finish('turn')
          return
        }
        void Promise.resolve(pending).then(
          () => {
            finish('turn')
          },
          () => {
            finish('turn')
          },
        )
      },
      cancel: () => {
        finish('aborted')
      },
    }
  }

  async ensureReady(): Promise<void> {
    const parent = await this.options.runner['parents'].resolve(this.options.parent)
    this.parentSessionId = parent.sessionId
    await this.options.runner['parents'].release(parent)
  }

  close(): Promise<void> {
    this.closed = true
    return Promise.resolve()
  }
}

function nameFor(role: AgentIdentity, phase: string): string {
  const suffix = phase ? `-${phase}` : ''
  return `forgeloop-${role}${suffix}`.replace(/[^a-z0-9-]/gu, '-').slice(0, 32)
}

export function completedTurnText(events: readonly AnyRecord[]): string | undefined {
  const turn = turnEndOf(events)
  if (turn.kind !== 'completed') return undefined
  const text = extractAssistantText(events)
  return text.trim() === '' ? undefined : text
}

async function readChildEvents(ctx: AnyRecord, childId: string): Promise<readonly AnyRecord[]> {
  const query = asRecord(serviceOf(ctx, 'sessionQuery'))
  const observe = query?.['observeSession']
  if (typeof observe !== 'function') return []
  try {
    const observation = asRecord(await Reflect.apply(observe, query, [childId, {}]))
    const events = eventList(observation?.['events'])
    const dispose = observation?.['dispose']
    if (typeof dispose === 'function') {
      try {
        await Reflect.apply(dispose, observation, [])
      } catch {
        // 观察句柄释放失败不影响已取得的轨迹。
      }
    }
    if (events.length > 0) return events
  } catch {
    // 冷会话或观察失败时继续读持久化轨迹。
  }
  return readPersistedChildEvents(childId)
}

/** 宿主重启后子会话不在内存：从 DSH 会话目录读取已落盘事件，供派发标记核对。 */
export function readPersistedChildEvents(childId: string): readonly AnyRecord[] {
  if (!/^[A-Za-z0-9_-]+$/u.test(childId)) return []
  const configuredHome = process.env['DSH_HOME']?.trim()
  const home = hasText(configuredHome) ? configuredHome : join(homedir(), '.dsh')
  const root = join(home, 'sessions')
  if (!existsSync(root)) return []
  try {
    for (const workspace of readdirSync(root, { withFileTypes: true })) {
      if (!workspace.isDirectory()) continue
      const file = join(root, workspace.name, childId, 'session.v4.jsonl.zstd')
      if (!existsSync(file)) continue
      const text = zstdDecompressSync(readFileSync(file)).toString('utf8')
      const lines = text.split('\n').filter((line) => line.trim() !== '')
      return lines
        .map((line): unknown => JSON.parse(line))
        .filter((value): value is AnyRecord => asRecord(value) !== undefined)
    }
  } catch {
    return []
  }
  return []
}

async function disposeActivation(activation: AnyRecord | undefined): Promise<void> {
  const dispose = activation?.['dispose']
  if (typeof dispose !== 'function') return
  try {
    await Reflect.apply(dispose, activation, [])
  } catch {
    // 收口失败由调用方按超时/取消记录。
  }
}
