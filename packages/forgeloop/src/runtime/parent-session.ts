import { asRecord } from '../domain/json.js'
import { errorMessage } from '../domain/errors.js'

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

const SESSION_SOURCE = /^dsh-session:([^:\s]+):(.+)$/u

/** 业务会话来源形如 `dsh-session:<sessionId>:<messageId>`；其他来源没有可绑定的父会话。 */
export function parseParentSessionId(source: string): string | undefined {
  return SESSION_SOURCE.exec(source.trim())?.[1]
}

function serviceOf(ctx: AnyRecord, name: string): unknown {
  const getter = ctx.get
  if (typeof getter === 'function') return Reflect.apply(getter, ctx, [name])
  return ctx[name]
}

export interface ResolvedParent {
  readonly agent: unknown
  /** 仅当本进程恢复了该会话时存在；子 Agent 结束后必须释放，避免长期占用业务会话。 */
  readonly owned?: { dispose(): Promise<void> } | undefined
}

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

interface ObservationLike {
  readonly header: { readonly id?: string } | undefined
  readonly preset: string | undefined
  dispose: (() => Promise<void>) | undefined
}

/** 只读取会话身份与 preset；观察句柄无论成败都释放。 */
async function observeParent(
  ctx: AnyRecord,
  sessionId: string,
  signal: AbortSignal,
): Promise<ObservationLike> {
  const query = asRecord(serviceOf(ctx, 'sessionQuery'))
  const observe = query?.observeSession
  if (typeof observe !== 'function')
    return { header: undefined, preset: undefined, dispose: undefined }
  let observation: unknown
  try {
    observation = await Reflect.apply(observe, query, [sessionId, { signal }])
  } catch {
    return { header: undefined, preset: undefined, dispose: undefined }
  }
  const record = asRecord(observation)
  const dispose = record?.dispose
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
  const id = stringOf(asRecord(record?.header)?.id)
  return {
    header: id === undefined ? undefined : { id },
    preset: stringOf(asRecord(asRecord(record?.projections)?.values)?.agentPreset),
    dispose: ownedDispose,
  }
}

function ownedHandle(value: unknown): { dispose(): Promise<void> } | undefined {
  const handle = asRecord(value)
  const dispose = handle?.dispose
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
  const mount = presets?.mount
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
          `恢复业务会话 ${sessionId} 超过 ${timeoutMs}ms；保留请求等待重试`,
        ),
      )
    }, timeoutMs)
    timer.unref()
  })
  const resume = agents.resume
  if (typeof resume !== 'function') {
    throw new ParentSessionError('parent_unavailable', '宿主没有 agents.resume，无法恢复业务会话')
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
      `恢复业务会话 ${sessionId} 失败：${errorMessage(error)}`,
    )
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * 取得业务会话的精确活 Agent：优先复用宿主里已挂载的 Agent；浏览器关闭等导致 Agent
 * 不在时，按会话记录的 preset 走宿主恢复路径。恢复出的句柄由调用方释放。
 */
export async function resolveParentAgent(
  ctx: AnyRecord,
  sessionId: string,
  signal: AbortSignal,
  timeoutMs = 60_000,
): Promise<ResolvedParent> {
  if (!sessionId) {
    throw new ParentSessionError(
      'parent_missing',
      '需求来源没有 DSH 业务会话；后台分析与评审必须绑定原业务会话，不能静默创建顶层会话',
    )
  }
  const agents = asRecord(serviceOf(ctx, 'agents'))
  if (!agents || typeof agents.get !== 'function') {
    throw new ParentSessionError('parent_unavailable', '宿主没有 agents 服务，无法解析原业务会话')
  }
  const live: unknown = Reflect.apply(agents.get, agents, [sessionId])
  if (live !== undefined && live !== null) return { agent: live }
  if (typeof agents.resume !== 'function') {
    throw new ParentSessionError(
      'parent_unavailable',
      `原业务会话 ${sessionId} 当前没有活 Agent，且宿主不支持 agents.resume；保留请求等待重试`,
    )
  }
  const observed = await observeParent(ctx, sessionId, signal)
  try {
    if (observed.header?.id !== undefined && observed.header.id !== sessionId) {
      throw new ParentSessionError(
        'parent_mismatch',
        `业务会话身份不一致：期望 ${sessionId}，宿主返回 ${observed.header.id}`,
      )
    }
    const presets = asRecord(serviceOf(ctx, 'agentPresets'))
    const handle = await resumeParent(agents, {
      sessionId,
      signal,
      timeoutMs,
      setup: resumeSetup(presets, observed.preset),
    })
    const agent = asRecord(handle)?.agent
    if (agent === undefined) {
      throw new ParentSessionError(
        'parent_unavailable',
        `宿主恢复了业务会话 ${sessionId} 但没有返回 Agent；保留请求等待重试`,
      )
    }
    const owned = ownedHandle(handle)
    return { agent, ...(owned ? { owned } : {}) }
  } finally {
    if (observed.dispose) await observed.dispose()
  }
}
