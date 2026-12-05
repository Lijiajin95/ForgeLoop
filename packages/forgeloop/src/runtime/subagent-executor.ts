import { asRecord } from '../domain/json.js'
import { errorMessage } from '../domain/errors.js'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { resolveParentAgent } from './parent-session.js'
import { parentSelectionOf } from './agent-runner.js'

export { parseParentSessionId } from './parent-session.js'

type AnyRecord = Record<string, unknown>

export type SubagentPhase = 'analysis' | 'review'

export interface SubagentRunRequest {
  readonly role: string
  readonly parentSessionId: string
  readonly reqId: string
  readonly requirementVersion: number
  readonly attempt: number
  readonly phase: SubagentPhase
  readonly prompt: string
  readonly cwd: string
  readonly provider: string
  readonly model: string
  readonly timeoutMs?: number | undefined
  readonly signal?: AbortSignal | undefined
  readonly transcriptPath: string
  /** 子 Agent 真正启动前回调预留的子会话 ID，供执行账本先落盘。 */
  readonly onStart?: ((childId: string) => void) | undefined
}

export interface SubagentRunResult {
  readonly status: 'completed' | 'aborted' | 'timeout' | 'error'
  readonly text: string
  readonly childSessionId: string
  readonly provider: string
  readonly model: string
  readonly reason: string
  readonly durationMs: number
  readonly toolCalls: readonly string[]
}

export interface SubagentRecoveryInput {
  readonly childSessionId: string
  readonly parentSessionId: string
  readonly reqId: string
  readonly requirementVersion: number
  readonly attempt: number
  readonly phase: SubagentPhase
}

export interface SubagentExecutor {
  run(request: SubagentRunRequest): Promise<SubagentRunResult>
  /** 宿主重启后从已接受的子会话恢复结果；无法恢复返回 undefined。 */
  recover?(input: SubagentRecoveryInput): Promise<SubagentRunResult | undefined>
}

const PRODUCT_PRESET_ID = 'forgeloop-product'
const SPAWN_PROVIDER = 'spawn'

function serviceOf(ctx: AnyRecord, name: string): unknown {
  const getter = ctx['get']
  if (typeof getter === 'function') return Reflect.apply(getter, ctx, [name])
  return ctx[name]
}

function isRecord(value: unknown): value is AnyRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function textOfOutput(output: unknown): string {
  if (!Array.isArray(output)) return ''
  return output
    .filter(isRecord)
    .filter((block) => block['type'] === 'text' && typeof block['text'] === 'string')
    .map((block) => String(block['text']))
    .join('\n')
    .trim()
}

function toolCallsOf(events: readonly AnyRecord[]): string[] {
  const names: string[] = []
  for (const event of events) {
    if (event['type'] !== 'tool/call') continue
    const name = asRecord(event['data'])?.['name']
    if (typeof name === 'string') names.push(name)
  }
  return names
}

function isAcceptedChild(record: AnyRecord | undefined, input: SubagentRecoveryInput): boolean {
  const header = asRecord((record ?? {})['header'])
  if (header === undefined) return false
  return header['parentSession'] === input.parentSessionId && header['origin'] === 'subagent'
}

function recoveredResult(
  events: readonly AnyRecord[],
  childSessionId: string,
): SubagentRunResult | undefined {
  const lastEnd = [...events].reverse().find((event) => event['type'] === 'turn/end')
  if (lastEnd === undefined) return undefined
  const reason = asRecord(asRecord(lastEnd['data'])?.['reason'])
  if (reason?.['kind'] !== 'completed') return undefined
  const text = extractAssistantText(events)
  if (text === '') return undefined
  return {
    status: 'completed',
    text,
    childSessionId,
    provider: '',
    model: '',
    reason: '',
    durationMs: 0,
    toolCalls: toolCallsOf(events),
  }
}

function extractAssistantText(events: readonly AnyRecord[]): string {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event?.['type'] !== 'assistant/message') continue
    const content = asRecord(asRecord(event['data'])?.['message'])?.['content']
    if (!Array.isArray(content)) continue
    const text = content
      .filter(isRecord)
      .filter((block) => block['type'] === 'text' && typeof block['text'] === 'string')
      .map((block) => String(block['text']))
      .join('\n')
      .trim()
    if (text !== '') return text
  }
  return ''
}

/** 子 Agent 的会话日志就是原始轨迹：结果落定后按需抄一份 JSONL，记录子会话身份。 */
async function writeChildTranscript(
  ctx: AnyRecord,
  childId: string,
  path: string,
): Promise<string[]> {
  const query = asRecord(serviceOf(ctx, 'sessionQuery'))
  const observe = query?.['observeSession']
  if (typeof observe !== 'function') return []
  let observation: unknown
  try {
    observation = await Reflect.apply(observe, query, [childId, {}])
  } catch {
    return []
  }
  try {
    const record = asRecord(observation)
    const events = Array.isArray(record?.['events']) ? record['events'].filter(isRecord) : []
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, `${events.map((event) => JSON.stringify(event)).join('\n')}\n`)
    return toolCallsOf(events)
  } catch {
    return []
  } finally {
    const dispose = asRecord(observation)?.['dispose']
    if (typeof dispose === 'function') {
      try {
        await Reflect.apply(dispose, observation, [])
      } catch {
        // 释放失败不影响已取得的结果。
      }
    }
  }
}

interface WaitResult {
  readonly kind: 'result' | 'aborted' | 'timeout'
  readonly result?: unknown
}

interface SettleInput {
  readonly request: SubagentRunRequest
  readonly activation: AnyRecord
  readonly waited: WaitResult
  readonly childId: string
  readonly started: number
}

interface ResultInput {
  readonly status: SubagentRunResult['status']
  readonly text?: string
  readonly reason: string
  readonly request: SubagentRunRequest
  readonly childId: string
  readonly started: number
  readonly toolCalls?: readonly string[]
}

function makeResult(input: ResultInput): SubagentRunResult {
  return {
    status: input.status,
    text: input.text ?? '',
    childSessionId: input.childId,
    provider: input.request.provider,
    model: input.request.model,
    reason: input.reason,
    durationMs: Date.now() - input.started,
    toolCalls: input.toolCalls ?? [],
  }
}

export class DshSubagentExecutor implements SubagentExecutor {
  readonly provider: string
  readonly presetId: string
  readonly parentTimeoutMs: number
  private readonly ctx: AnyRecord

  constructor(deps: {
    readonly ctx: AnyRecord
    readonly provider?: string
    readonly presetId?: string
    readonly parentTimeoutMs?: number
  }) {
    this.ctx = deps.ctx
    this.provider = deps.provider ?? SPAWN_PROVIDER
    this.presetId = deps.presetId ?? PRODUCT_PRESET_ID
    this.parentTimeoutMs = deps.parentTimeoutMs ?? 60_000
  }

  async run(request: SubagentRunRequest): Promise<SubagentRunResult> {
    const started = Date.now()
    const callerSignal = request.signal ?? new AbortController().signal
    const parent = await resolveParentAgent(
      this.ctx,
      request.parentSessionId,
      callerSignal,
      this.parentTimeoutMs,
    )
    try {
      return await this.execute(request, parent.agent, callerSignal, started)
    } finally {
      if (parent.owned) await parent.owned.dispose().catch(() => undefined)
    }
  }

  private async execute(
    request: SubagentRunRequest,
    parent: unknown,
    callerSignal: AbortSignal,
    started: number,
  ): Promise<SubagentRunResult> {
    const subagents = asRecord(serviceOf(this.ctx, 'subagents'))
    const startActivation = subagents?.['startActivation']
    if (typeof startActivation !== 'function') {
      throw new Error('宿主没有 subagents.startActivation；无法以原生子 Agent 执行后台分析')
    }
    const childId = `session-fl-${request.role}-${randomUUID()}`
    const inherited = parentSelectionOf(parent)
    request.onStart?.(childId)
    const controller = new AbortController()
    const onAbort = (): void => {
      controller.abort()
    }
    callerSignal.addEventListener('abort', onAbort, { once: true })
    if (callerSignal.aborted) controller.abort()
    try {
      const activation = asRecord(
        await Reflect.apply(startActivation, subagents, [
          {
            provider: this.provider,
            label: `forgeloop ${request.phase} ${request.reqId} v${request.requirementVersion} a${request.attempt}`,
            name: `forgeloop-${request.phase}-${request.attempt}`,
            childId,
            parent,
            prompt: [{ type: 'text', text: request.prompt }],
            agentPreset: this.presetId,
            // 父会话有会话级选择时省略 agentOptions，由宿主按父 Agent 路由解析子 Agent。
            ...(inherited === null
              ? { agentOptions: { provider: request.provider, model: request.model } }
              : {}),
            delivery: 'caller',
            signal: controller.signal,
          },
        ]),
      )
      if (!activation) throw new Error('宿主启动子 Agent 后没有返回 activation')
      const waited = await this.waitFor(activation, request.timeoutMs ?? -1, controller.signal)
      return await this.settle({ request, activation, waited, childId, started })
    } catch (error) {
      throw new Error(`启动后台子 Agent 失败：${errorMessage(error)}`, { cause: error })
    } finally {
      callerSignal.removeEventListener('abort', onAbort)
    }
  }

  async recover(input: SubagentRecoveryInput): Promise<SubagentRunResult | undefined> {
    const query = asRecord(serviceOf(this.ctx, 'sessionQuery'))
    const observe = query?.['observeSession']
    if (typeof observe !== 'function') return undefined
    let observation: unknown
    try {
      observation = await Reflect.apply(observe, query, [input.childSessionId, {}])
    } catch {
      return undefined
    }
    try {
      const record = asRecord(observation)
      if (!isAcceptedChild(record, input)) return undefined
      const events = Array.isArray(record?.['events']) ? record['events'].filter(isRecord) : []
      return recoveredResult(events, input.childSessionId)
    } finally {
      const dispose = asRecord(observation)?.['dispose']
      if (typeof dispose === 'function') {
        try {
          await Reflect.apply(dispose, observation, [])
        } catch {
          // 释放观察句柄失败不影响恢复结果。
        }
      }
    }
  }

  private async settle(input: SettleInput): Promise<SubagentRunResult> {
    const { request, activation, waited, childId, started } = input
    if (waited.kind === 'aborted') {
      await this.dispose(activation)
      return makeResult({
        status: 'aborted',
        reason: '后台子 Agent 因停止请求被取消；回合未正常完成',
        request,
        childId,
        started,
      })
    }
    if (waited.kind === 'timeout') {
      await this.dispose(activation)
      const seconds = Math.round((request.timeoutMs ?? 0) / 1000)
      return makeResult({
        status: 'timeout',
        reason: `后台子 Agent 超过 ${seconds} 秒上限，已取消`,
        request,
        childId,
        started,
      })
    }
    const resultRecord = asRecord(waited.result)
    const output = textOfOutput(resultRecord?.['output'])
    const stopReason =
      typeof resultRecord?.['stopReason'] === 'string' ? resultRecord['stopReason'] : 'error'
    const diagnostic =
      typeof resultRecord?.['diagnostic'] === 'string' ? resultRecord['diagnostic'] : ''
    const toolCalls = await writeChildTranscript(this.ctx, childId, request.transcriptPath)
    if (stopReason !== 'completed') {
      const aborted = stopReason === 'aborted'
      return makeResult({
        status: aborted ? 'aborted' : 'error',
        text: output,
        reason: aborted
          ? '后台子 Agent 被取消；回合未正常完成'
          : `后台子 Agent 未正常完成：${diagnostic || stopReason}`,
        request,
        childId,
        started,
        toolCalls,
      })
    }
    if (!output) {
      return makeResult({
        status: 'error',
        reason: '后台子 Agent 完成但没有产出可用文本',
        request,
        childId,
        started,
        toolCalls,
      })
    }
    return makeResult({
      status: 'completed',
      text: output,
      reason: '',
      request,
      childId,
      started,
      toolCalls,
    })
  }

  private waitFor(
    activation: AnyRecord,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<WaitResult> {
    const pending = activation['result']
    if (pending === undefined) return Promise.resolve({ kind: 'result', result: undefined })
    const promise = Promise.resolve(pending)
    return new Promise<WaitResult>((resolve) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const finish = (value: WaitResult): void => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      }
      const onAbort = (): void => {
        finish({ kind: 'aborted' })
      }
      if (signal.aborted) {
        finish({ kind: 'aborted' })
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          finish({ kind: 'timeout' })
        }, timeoutMs)
        timer.unref()
      }
      promise.then(
        (result) => {
          finish({ kind: 'result', result })
        },
        (error: unknown) => {
          finish({
            kind: 'result',
            result: { output: [], stopReason: 'error', diagnostic: errorMessage(error) },
          })
        },
      )
    })
  }

  private async dispose(activation: AnyRecord): Promise<void> {
    const dispose = activation['dispose']
    if (typeof dispose !== 'function') return
    try {
      await Reflect.apply(dispose, activation, [])
    } catch {
      // 收口失败由调用方按超时/取消记录，不再抛给业务回合。
    }
  }
}
