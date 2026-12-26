import { asRecord } from '../domain/json.js'
import { errorMessage } from '../domain/errors.js'
import { sha256OfText } from '../domain/delivery.js'
import type { SessionLineageStore } from '../records/session-lineage-store.js'

type AnyRecord = Record<string, unknown>

export type ParentSessionErrorCode = 'parent_missing' | 'parent_unavailable' | 'parent_mismatch'

export class ParentSessionError extends Error {
  readonly code: ParentSessionErrorCode

  constructor(code: ParentSessionErrorCode, message: string) {
    super(message)
    this.name = 'ParentSessionError'
    this.code = code
  }
}

const DSH_SESSION_SOURCE = /^dsh-session:([^:\s]+):(.+)$/u

/** 业务会话来源形如 `dsh-session:<sessionId>:<messageId>`。 */
export function parseParentSessionId(source: string): string | undefined {
  return DSH_SESSION_SOURCE.exec(source.trim())?.[1]
}

/**
 * 能定位真实 DSH 会话的来源：人类业务消息与工具调用。`web-decision` 的会话身份由
 * 看板路由按工作区校验，仍必须解析成宿主里的真实会话后才能作为父会话。
 */
export function parseSourceSessionId(source: string): string | undefined {
  const trimmed = source.trim()
  const direct = parseParentSessionId(trimmed)
  if (direct !== undefined && direct !== '') return direct
  const match = /^web-decision:([^:\s]+)(?::|$)/u.exec(trimmed)
  const webDecisionId = match?.[1]
  if (webDecisionId !== undefined && webDecisionId !== '') return webDecisionId
  const tool = /^dsh-tool:(session-[^:\s]+)(?::|$)/u.exec(trimmed)
  return tool?.[1]
}

function serviceOf(ctx: AnyRecord, name: string): unknown {
  const getter = ctx['get']
  if (typeof getter === 'function') return Reflect.apply(getter, ctx, [name])
  return ctx[name]
}

export interface ResolvedParent {
  readonly sessionId: string
  readonly agent: unknown
  /** 仅当本进程恢复了该会话时存在；子 Agent 结束后必须释放，避免长期占用业务会话。 */
  readonly owned?: { dispose(): Promise<void> } | undefined
}

export interface ParentResolveRequest {
  readonly parentSessionId?: string | undefined
  readonly source?: string | undefined
  readonly workKey?: string | undefined
  readonly cwd: string
  readonly signal?: AbortSignal | undefined
}

export interface ParentSessionOptions {
  readonly ctx: AnyRecord
  readonly project: string
  readonly lineage?: SessionLineageStore | undefined
  readonly agent: { readonly provider?: string | undefined; readonly model?: string | undefined }
  readonly resolveSelection: () => { provider: string; model: string }
  readonly timeoutMs?: number
}

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

interface ObservationLike {
  readonly available: boolean
  readonly header: { readonly id?: string } | undefined
  readonly preset: string | undefined
  dispose: (() => Promise<void>) | undefined
}

async function observeParent(
  ctx: AnyRecord,
  sessionId: string,
  signal: AbortSignal,
): Promise<ObservationLike> {
  const query = asRecord(serviceOf(ctx, 'sessionQuery'))
  const observe = query?.['observeSession']
  if (typeof observe !== 'function')
    return { available: false, header: undefined, preset: undefined, dispose: undefined }
  let observation: unknown
  try {
    observation = await Reflect.apply(observe, query, [sessionId, { signal }])
  } catch {
    return { available: true, header: undefined, preset: undefined, dispose: undefined }
  }
  const record = asRecord(observation)
  const dispose = record?.['dispose']
  const ownedDispose =
    typeof dispose === 'function'
      ? async (): Promise<void> => {
          try {
            await Reflect.apply(dispose, record, [])
          } catch {
            // 释放失败不影响已读取的观察结果。
          }
        }
      : undefined
  const id = stringOf(asRecord(record?.['header'])?.['id'])
  return {
    available: true,
    header: id === undefined ? undefined : { id },
    preset: stringOf(asRecord(asRecord(record?.['projections'])?.['values'])?.['agentPreset']),
    dispose: ownedDispose,
  }
}

const WRITE_HANDLE_RETRY_MS = [1000, 2000, 4000, 8000, 15000, 15000, 15000] as const

function waitForTurnRelease(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve()
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function ownedHandle(value: unknown): { dispose(): Promise<void> } | undefined {
  const handle = asRecord(value)
  const dispose = handle?.['dispose']
  if (typeof dispose !== 'function') return undefined
  return {
    dispose: async () => {
      await Reflect.apply(dispose, handle, [])
    },
  }
}

function resumeSetup(
  presets: AnyRecord | undefined,
  presetId: string | undefined,
): ((agentCtx: AnyRecord) => Promise<void>) | undefined {
  const mount = presets?.['mount']
  if (presetId === undefined || typeof mount !== 'function') return undefined
  return async (agentCtx: AnyRecord): Promise<void> => {
    await Reflect.apply(mount, presets, [agentCtx, presetId])
  }
}

interface ResumeInput {
  readonly sessionId: string
  readonly signal: AbortSignal
  readonly timeoutMs: number
  readonly setup: ((agentCtx: AnyRecord) => Promise<void>) | undefined
}

async function resumeParent(agents: AnyRecord, input: ResumeInput): Promise<unknown> {
  const { sessionId, signal, timeoutMs, setup } = input
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new ParentSessionError(
          'parent_unavailable',
          `恢复父会话 ${sessionId} 超过 ${timeoutMs}ms；保留请求等待重试`,
        ),
      )
    }, timeoutMs)
    timer.unref()
  })
  const resume = agents['resume']
  if (typeof resume !== 'function') {
    throw new ParentSessionError('parent_unavailable', '宿主没有 agents.resume，无法恢复父会话')
  }
  const pending: unknown = Reflect.apply(resume, agents, [
    { resumeSessionId: sessionId, signal, ...(setup ? { setup } : {}) },
  ])
  try {
    return await Promise.race([Promise.resolve(pending), deadline])
  } catch (error) {
    if (error instanceof ParentSessionError) throw error
    throw new ParentSessionError(
      'parent_unavailable',
      `恢复父会话 ${sessionId} 失败：${errorMessage(error)}`,
    )
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function permissionService(
  ctx: AnyRecord,
): { set(session: unknown, preset: string): void } | undefined {
  const service = asRecord(serviceOf(ctx, 'permissionPresets'))
  const set = service?.['set']
  if (typeof set !== 'function') return undefined
  return {
    set: (session, preset) => {
      Reflect.apply(set, service, [session, preset])
    },
  }
}

function failureReason(record: AnyRecord | undefined): string {
  const failure = asRecord(record?.['error'])
  if (typeof failure?.['message'] === 'string') return failure['message']
  if (typeof failure?.['code'] === 'string') return failure['code']
  return '宿主未返回 Agent'
}

export function autoParentSessionId(project: string, workKey: string): string {
  return `session-fl-parent-${sha256OfText(`${project}\u0000${workKey}`).slice(0, 20)}`
}

/**
 * 无来源工作的根会话没有可继承的父选择：只有在插件配置给出完整路由时才显式建立，
 * 否则交给宿主按自己的机制解析，避免把空路由写进会话。
 */
function createRootOptions(selection: {
  provider: string
  model: string
}): { provider: string; model: string } | undefined {
  if (selection.provider === '' || selection.model === '') return undefined
  return { provider: selection.provider, model: selection.model }
}

/**
 * 解析任务来源的真实父 Agent。业务会话与工具调用来源必须恢复原会话；已知父会话恢复
 * 失败时保留身份和具体原因。只有完全没有发起会话的工作才按 workKey 自动建立根会话。
 */
export class ParentSessions {
  private readonly ctx: AnyRecord
  private readonly project: string
  private readonly lineage: SessionLineageStore | undefined
  private readonly resolveSelection: () => { provider: string; model: string }
  private readonly timeoutMs: number
  private readonly pendingWork = new Map<string, Promise<ResolvedParent>>()

  constructor(options: ParentSessionOptions) {
    this.ctx = options.ctx
    this.project = options.project
    this.lineage = options.lineage
    this.resolveSelection = options.resolveSelection
    this.timeoutMs = options.timeoutMs ?? 60_000
  }

  async resolve(request: ParentResolveRequest): Promise<ResolvedParent> {
    const explicit = request.parentSessionId?.trim()
    const sourceSessionId =
      request.source === undefined ? undefined : parseSourceSessionId(request.source)
    const known = explicit !== undefined && explicit !== '' ? explicit : sourceSessionId
    if (known !== undefined && known !== '') {
      return await this.resolveExisting(known, request.signal, true)
    }
    const workKey = request.workKey?.trim()
    if (workKey === undefined || workKey === '') {
      throw new ParentSessionError(
        'parent_missing',
        '这项工作没有可定位的发起会话，也没有工作键；拒绝创建无法归属的顶层角色会话',
      )
    }
    return await this.resolveWorkParent(workKey, request.cwd, request.signal)
  }

  async resolveExisting(
    sessionId: string,
    signal?: AbortSignal,
    allowUnobservedResume = false,
  ): Promise<ResolvedParent> {
    if (!sessionId) {
      throw new ParentSessionError('parent_missing', '父会话身份为空')
    }
    const agents = asRecord(serviceOf(this.ctx, 'agents'))
    if (!agents || typeof agents['get'] !== 'function') {
      throw new ParentSessionError('parent_unavailable', '宿主没有 agents 服务，无法解析父会话')
    }
    const live: unknown = Reflect.apply(agents['get'], agents, [sessionId])
    if (live !== undefined && live !== null) return { sessionId, agent: live }

    const controller = asRecord(serviceOf(this.ctx, 'sessionController'))
    if (typeof controller?.['resolveAgent'] === 'function') {
      return await this.resolveViaController(controller, sessionId, signal)
    }
    return await this.resolveViaResume(agents, sessionId, signal, allowUnobservedResume)
  }

  private async resolveViaController(
    controller: AnyRecord,
    sessionId: string,
    signal?: AbortSignal,
  ): Promise<ResolvedParent> {
    const resolveAgent = controller['resolveAgent']
    if (typeof resolveAgent !== 'function') {
      throw new ParentSessionError('parent_unavailable', '宿主没有 sessionController.resolveAgent')
    }
    let lastReason = ''
    for (const waitMs of WRITE_HANDLE_RETRY_MS) {
      let resolved: unknown
      try {
        resolved = await Reflect.apply(resolveAgent, controller, [sessionId])
      } catch (error) {
        throw new ParentSessionError(
          'parent_unavailable',
          `恢复父会话 ${sessionId} 失败：${errorMessage(error)}`,
        )
      }
      const record = asRecord(resolved)
      const agent = record?.['agent']
      if (agent !== undefined && agent !== null) return { sessionId, agent }
      lastReason = failureReason(record)
      if (!/already owned by an active write handle|session (?:.* )?(?:is )?busy/i.test(lastReason))
        break
      await waitForTurnRelease(waitMs, signal)
    }
    throw new ParentSessionError(
      'parent_unavailable',
      `父会话 ${sessionId} 当前不可用：${lastReason}；保留请求等待恢复或重试`,
    )
  }

  private async resolveViaResume(
    agents: AnyRecord,
    sessionId: string,
    signal: AbortSignal | undefined,
    allowUnobservedResume: boolean,
  ): Promise<ResolvedParent> {
    const observed = await observeParent(
      this.ctx,
      sessionId,
      signal ?? new AbortController().signal,
    )
    try {
      if (observed.header?.id !== undefined && observed.header.id !== sessionId) {
        throw new ParentSessionError(
          'parent_mismatch',
          `父会话身份不一致：期望 ${sessionId}，宿主返回 ${observed.header.id}`,
        )
      }
      if (!allowUnobservedResume && observed.available && observed.header === undefined) {
        throw new ParentSessionError(
          'parent_unavailable',
          `父会话 ${sessionId} 不存在或无法观察；保留请求等待恢复或重试`,
        )
      }
      if (typeof agents['resume'] !== 'function') {
        throw new ParentSessionError(
          'parent_unavailable',
          `父会话 ${sessionId} 当前没有活 Agent，且宿主不支持 agents.resume；保留请求等待重试`,
        )
      }
      const presets = asRecord(serviceOf(this.ctx, 'agentPresets'))
      const handle = await resumeParent(agents, {
        sessionId,
        signal: signal ?? new AbortController().signal,
        timeoutMs: this.timeoutMs,
        setup: resumeSetup(presets, observed.preset),
      })
      const agent = asRecord(handle)?.['agent']
      if (agent === undefined || agent === null) {
        throw new ParentSessionError(
          'parent_unavailable',
          `宿主恢复了父会话 ${sessionId} 但没有返回 Agent；保留请求等待重试`,
        )
      }
      const owned = ownedHandle(handle)
      return { sessionId, agent, ...(owned ? { owned } : {}) }
    } finally {
      if (observed.dispose) await observed.dispose()
    }
  }

  private async resolveWorkParent(
    workKey: string,
    cwd: string,
    signal?: AbortSignal,
  ): Promise<ResolvedParent> {
    const pending = this.pendingWork.get(workKey)
    if (pending) return await pending
    const task = this.doResolveWorkParent(workKey, cwd, signal)
    this.pendingWork.set(workKey, task)
    try {
      return await task
    } finally {
      if (this.pendingWork.get(workKey) === task) this.pendingWork.delete(workKey)
    }
  }

  private async doResolveWorkParent(
    workKey: string,
    cwd: string,
    signal?: AbortSignal,
  ): Promise<ResolvedParent> {
    const recorded = this.lineage?.workParent(workKey)
    if (recorded) {
      try {
        return await this.resolveExisting(recorded.parentSessionId, signal)
      } catch (error) {
        if (error instanceof ParentSessionError && error.code === 'parent_unavailable') {
          throw new ParentSessionError(
            'parent_unavailable',
            `工作 ${workKey} 的父会话 ${recorded.parentSessionId} 暂时无法恢复：${error.message}；保留原身份，不新建父会话`,
          )
        }
        throw error
      }
    }
    const sessionId = autoParentSessionId(this.project, workKey)
    const existing = await this.tryResolveExisting(sessionId, signal)
    if (existing) {
      this.lineage?.recordWorkParent({
        workKey,
        project: this.project,
        parentSessionId: existing.sessionId,
        now: new Date().toISOString(),
      })
      return existing
    }
    const created = await this.createRoot(sessionId, cwd)
    this.lineage?.recordWorkParent({
      workKey,
      project: this.project,
      parentSessionId: created.sessionId,
      now: new Date().toISOString(),
    })
    return created
  }

  private async tryResolveExisting(
    sessionId: string,
    signal?: AbortSignal,
  ): Promise<ResolvedParent | null> {
    try {
      return await this.resolveExisting(sessionId, signal)
    } catch (error) {
      if (error instanceof ParentSessionError && error.code === 'parent_unavailable') return null
      throw error
    }
  }

  private async createRoot(sessionId: string, cwd: string): Promise<ResolvedParent> {
    const agents = asRecord(serviceOf(this.ctx, 'agents'))
    const create = agents?.['create']
    if (!agents || typeof create !== 'function') {
      throw new ParentSessionError(
        'parent_unavailable',
        '宿主没有 agents.create；无法为无来源工作建立父会话',
      )
    }
    const agentOptions = createRootOptions(this.resolveSelection())
    let handle: unknown
    try {
      handle = await Reflect.apply(create, agents, [
        {
          sessionId,
          meta: { cwd },
          ...(agentOptions === undefined ? {} : { agentOptions }),
        },
      ])
    } catch (error) {
      const raced = await this.tryResolveExisting(sessionId)
      if (raced) return raced
      throw new ParentSessionError(
        'parent_unavailable',
        `建立父会话 ${sessionId} 失败：${errorMessage(error)}`,
      )
    }
    const record = asRecord(handle)
    const agent = record?.['agent']
    if (agent === undefined || agent === null) {
      throw new ParentSessionError(
        'parent_unavailable',
        `宿主建立父会话 ${sessionId} 后没有返回 Agent`,
      )
    }
    const session = asRecord(asRecord(agent)?.['session'])
    try {
      permissionService(this.ctx)?.set(session, 'workspace-write')
    } catch (error) {
      throw new ParentSessionError(
        'parent_unavailable',
        `父会话 ${sessionId} 建立后无法设置工作区权限：${errorMessage(error)}`,
      )
    }
    const owned = ownedHandle(handle)
    return { sessionId, agent, ...(owned ? { owned } : {}) }
  }

  async release(parent: ResolvedParent | null | undefined): Promise<void> {
    if (!parent?.owned) return
    await parent.owned.dispose().catch(() => undefined)
  }
}

/** 兼容旧调用点：解析一个明确的父会话，不自动建立根会话。 */
export async function resolveParentAgent(
  ctx: AnyRecord,
  sessionId: string,
  signal: AbortSignal,
  timeoutMs = 60_000,
): Promise<ResolvedParent> {
  const parents = new ParentSessions({
    ctx,
    project: '',
    agent: {},
    resolveSelection: () => ({ provider: '', model: '' }),
    timeoutMs,
  })
  return await parents.resolveExisting(sessionId, signal, true)
}
