import { asRecord } from '../domain/json.js'
import { createHash } from 'node:crypto'
import type { ForgeLoopConfig } from '../config.js'
import { errorMessage } from '../domain/errors.js'
import { documentDirectiveOf, documentIntakeResultOf } from '../domain/design-document.js'
import { classifyDialogue, dialogueParts, type DialogueIntent } from '../domain/dialogue.js'
import { queryStageOf, referencedCandidateOf, stageEvidenceOf } from '../domain/dialogue-stage.js'
import { designDocumentIntakeOf } from '../runtime/design-document-intake.js'
import type { OperationResult } from '../runtime/operation-result.js'
import type { RequirementAnalysis } from '../domain/requirement.js'
import type { ForgeLoopRuntime } from '../runtime/service.js'
import {
  FORGELOOP_ANALYSIS_EVENT,
  FORGELOOP_ANSWER_EVENT,
  FORGELOOP_CLARIFICATION_EVENT,
  FORGELOOP_DIALOGUE_EVENT,
  FORGELOOP_ERROR_EVENT,
  FORGELOOP_INTAKE_EVENT,
  analysisEventData,
  appendSessionEvent,
  type AnswerEventData,
  type ClarificationEventData,
  type DialogueEventData,
  type ErrorEventData,
  type IntakeEventData,
  type SessionEventLogger,
} from './events.js'

type AnyRecord = Record<string, unknown>

interface DialogueView {
  readonly answer: string
  readonly meta: string
  readonly source: AnyRecord
  readonly reqId: string
  readonly status: string
  readonly version: number
}

const STATUS_LABELS: Readonly<Record<string, string>> = {
  draft: '草稿',
  awaiting_clarification: '待澄清',
  specified: '说明就绪',
  analysis_failed: '分析失败',
  admitted: '已准入',
  plan_proposed: '任务包已提出',
  approved: '需求已批准',
  awaiting_dev_session: '等待研发会话',
  executing: '研发中',
  verifying: '验证中',
  blocked: '已阻塞',
  stopped: '已停止',
  failed: '失败',
  accepted: '已验收',
  cancelled: '已取消',
  delivered: '已交付',
}

function statusLabelOf(status: string): string {
  return STATUS_LABELS[status] ?? (status || '未知状态')
}

function updatedLabelOf(value: unknown): string {
  if (typeof value !== 'string' || value === '') return ''
  const at = new Date(value)
  return Number.isNaN(at.getTime()) ? '' : at.toISOString().slice(0, 16).replace('T', ' ')
}

function handoverTextOf(intent: DialogueIntent, text: string): string {
  if (intent.shape === 'handover') return text
  return dialogueParts(text)
    .filter((part) => part.kind === 'handover')
    .map((part) => part.text)
    .join('，')
}

export const FORGELOOP_PRESET_ID = 'forgeloop'
export const FORGELOOP_PRESET_NAME = 'ForgeLoop 业务会话'
export const FORGELOOP_PRESET_DESCRIPTION =
  '描述业务目标或问题；ForgeLoop 会把它拆解为需求并交给产品 Agent 分析，不进入普通聊天。'

export interface SessionViewLike {
  readonly id?: string
  readonly header?: AnyRecord
  append?(type: string, data: Record<string, unknown>): unknown
}

export interface AgentViewLike {
  readonly session?: SessionViewLike
  readonly ctx?: AnyRecord
}

export interface UserMessageLike {
  readonly id?: string
  readonly role?: string
  readonly content?: unknown
  readonly source?: { readonly kind?: string }
}

export interface PreStepPayloadLike {
  readonly agent?: AgentViewLike
  readonly messages?: readonly unknown[]
  readonly turn?: number
  readonly signal?: AbortSignal | undefined
}

export type PreStepDecision = { kind: 'reject' } | { kind: 'enter'; messages: readonly unknown[] }

export type PreStepNext = () => Promise<PreStepDecision>

export interface SessionIntakeOptions {
  readonly runtime: ForgeLoopRuntime
  readonly config: ForgeLoopConfig
  readonly log?: SessionEventLogger
  readonly now?: () => Date
  readonly presetOf?: ((agent: AgentViewLike) => string | undefined) | undefined
}

export function isRestrictedSession(header: AnyRecord): boolean {
  const origin = header['origin']
  const depth = header['delegationDepth']
  if (origin === 'subagent' || (depth !== undefined && depth !== 0)) return true
  if (origin === 'rewind') return false
  return typeof header['parentSession'] === 'string' && header['parentSession'] !== ''
}

export function isForgeLoopSession(
  agent: AgentViewLike | undefined,
  presetOf?: (agent: AgentViewLike) => string | undefined,
): boolean {
  if (!agent) return false
  const header = agent.session?.header
  if (!header) return false
  if (isRestrictedSession(header)) return false
  const current = presetOf?.(agent)
  if (current === FORGELOOP_PRESET_ID) return true
  // 宿主可能因 preset 未组合出插件而回退到标准组合；创建时声明的业务 preset 仍应接管输入。
  if (header['agentPreset'] === FORGELOOP_PRESET_ID && current === 'standard') return true
  if (current !== undefined) return false
  return header['agentPreset'] === FORGELOOP_PRESET_ID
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

export function humanMessages(messages: readonly unknown[]): UserMessageLike[] {
  return messages.filter((message): message is UserMessageLike => {
    const record = asRecord(message)
    return record?.['role'] === 'user' && asRecord(record['source'])?.['kind'] === 'user'
  })
}

export function messageText(message: UserMessageLike): string {
  return textOfContent(message.content)
}

export type IntakeDirective =
  | { readonly kind: 'new'; readonly text: string }
  | { readonly kind: 'invalid_answer'; readonly reqId: string }
  | {
      readonly kind: 'answer'
      readonly reqId: string
      readonly questionIds: readonly string[]
      readonly text: string
    }
  | { readonly kind: 'auto'; readonly text: string }

const NEW_REQUIREMENT_PREFIX = /^\s*(?:新需求|新问题|新缺陷)\s*[：:]\s*/i
/** 支持“回答 req-x：…”与“回答 req-x [Q1-1,Q1-2]：…”，编号必须显式可回查。 */
const ANSWER_TARGET_PREFIX =
  /^\s*(?:回答|答复|澄清)\s*(req-[A-Za-z0-9-]+)\s*(?:\[([^\]]*)\]|((?:\s*Q\d+-\d+)+))?\s*[：:]\s*/i

function questionIdsOf(bracket: string | undefined, repeated: string | undefined): string[] {
  const source = bracket ?? repeated ?? ''
  return [...new Set(source.match(/Q\d+-\d+/gi) ?? [])].map((id) => id.toUpperCase())
}

export function parseIntakeDirective(text: string): IntakeDirective {
  const answer = ANSWER_TARGET_PREFIX.exec(text)
  if (answer?.[1] !== undefined) {
    const remainder = text.slice(answer[0].length).trim()
    if (remainder.split(/\r?\n/).some((line) => ANSWER_TARGET_PREFIX.test(line))) {
      return { kind: 'invalid_answer', reqId: answer[1] }
    }
    return {
      kind: 'answer',
      reqId: answer[1],
      questionIds: questionIdsOf(answer[2], answer[3]),
      text: remainder,
    }
  }
  const next = NEW_REQUIREMENT_PREFIX.exec(text)
  if (next) {
    return { kind: 'new', text: text.slice(next[0].length).trim() }
  }
  return { kind: 'auto', text }
}

export class SessionIntake {
  private readonly runtime: ForgeLoopRuntime
  private readonly config: ForgeLoopConfig
  private readonly log: SessionEventLogger
  private readonly now: () => Date
  private readonly presetOf: ((agent: AgentViewLike) => string | undefined) | undefined
  private readonly processed = new Set<string>()

  constructor(options: SessionIntakeOptions) {
    this.runtime = options.runtime
    this.config = options.config
    this.log = options.log ?? (() => undefined)
    this.now = options.now ?? (() => new Date())
    this.presetOf = options.presetOf
  }

  async handlePreStep(payload: PreStepPayloadLike, next: PreStepNext): Promise<PreStepDecision> {
    const agent = payload.agent
    if (!isForgeLoopSession(agent, this.presetOf)) return next()
    if (typeof this.runtime.recoverInterruptedSubagentAnalyses === 'function') {
      void this.runtime.recoverInterruptedSubagentAnalyses().catch(() => undefined)
    }

    const messages = humanMessages(payload.messages ?? [])
    if (messages.length === 0) {
      return { kind: 'reject' }
    }
    const session = agent?.session
    for (const [index, message] of messages.entries()) {
      try {
        await this.intakeOne({
          session,
          message,
          index,
          turn: payload.turn ?? 0,
          signal: payload.signal,
        })
      } catch (error) {
        this.appendError(session, `forgeloop:error:${payload.turn ?? 0}:${index}`, {
          reqId: '',
          message: `需求受理异常：${errorMessage(error)}`,
          at: this.now().toISOString(),
        })
      }
    }
    return { kind: 'reject' }
  }

  private async intakeOne(input: {
    session: SessionViewLike | undefined
    message: UserMessageLike
    index: number
    turn: number
    signal?: AbortSignal | undefined
  }): Promise<void> {
    const session = input.session
    const sessionId = typeof session?.id === 'string' && session.id ? session.id : 'unknown-session'
    const messageId =
      typeof input.message.id === 'string' && input.message.id
        ? input.message.id
        : `turn-${input.turn}-message-${input.index}`
    const dedupeKey = `${sessionId}:${messageId}`
    if (this.processed.has(dedupeKey)) return
    this.processed.add(dedupeKey)

    const text = messageText(input.message)
    const at = this.now().toISOString()
    if (!text) {
      this.appendError(session, `forgeloop:error:${dedupeKey}`, {
        reqId: '',
        message: '输入没有可受理的文本内容',
        at,
      })
      return
    }

    const directive = parseIntakeDirective(text)
    if (directive.kind === 'invalid_answer') {
      this.appendError(session, `forgeloop:error:${dedupeKey}`, {
        reqId: directive.reqId,
        message: '发现多条澄清回答。请在对应问题下逐题提交，或每条消息回复一个问题。',
        at,
      })
      return
    }
    const pending = this.runtime.pendingClarifications(sessionId)
    const target = { session, sessionId, messageId, turn: input.turn, signal: input.signal, at }
    if (directive.kind === 'new') {
      const document = documentDirectiveOf(directive.text)
      if (document) {
        await this.submitDocument({ ...target, path: document.path, text: directive.text })
        return
      }
      await this.submitNewDirective({ ...target, text: directive.text, dedupeKey })
      return
    }
    if (directive.kind === 'answer') {
      await this.answerDirective({ ...target, directive, pending, dedupeKey })
      return
    }
    const document = documentDirectiveOf(text)
    if (document) {
      await this.submitDocument({ ...target, path: document.path, text })
      return
    }
    await this.classifyAndRoute({ ...target, text, pending, dedupeKey })
  }

  private async classifyAndRoute(input: {
    session: SessionViewLike | undefined
    sessionId: string
    messageId: string
    turn: number
    signal?: AbortSignal | undefined
    at: string
    text: string
    dedupeKey: string
    pending: Awaited<ReturnType<ForgeLoopRuntime['pendingClarifications']>>
  }): Promise<void> {
    const { session, text, pending, dedupeKey, at } = input
    const intent = classifyDialogue(text)
    if (pending.length > 1) {
      this.appendError(session, `forgeloop:error:${dedupeKey}`, {
        reqId: '',
        message: `本会话有 ${pending.length} 条需求等待澄清；请用“回答 <需求编号>：<回答>”指定对象，或写成“新需求：<内容>”提交独立需求。待回答：${pending
          .map((item) => item.reqId)
          .join('、')}`,
        at,
      })
      return
    }
    const only = pending[0]
    if (intent.shape === 'handover' || (!only && intent.write)) {
      await this.submitOne({ ...input, text: handoverTextOf(intent, text) })
      return
    }
    const dialogue = { ...intent, shape: intent.shape }
    if (only) return this.answerOpenQuestion({ ...input, only, intent: dialogue })
    this.appendDialogue(session, input, dialogue, text)
  }

  private async answerOpenQuestion(input: {
    session: SessionViewLike | undefined
    sessionId: string
    messageId: string
    turn: number
    signal?: AbortSignal | undefined
    at: string
    text: string
    only: { reqId: string; questionIds: readonly string[]; questions: readonly string[] }
    intent: DialogueIntent & { shape: DialogueEventData['shape'] }
  }): Promise<void> {
    const statements = dialogueParts(input.text).filter((part) => part.kind === 'statement')
    const answerText = statements.map((part) => part.text).join('，')
    if (answerText) {
      await this.answerToTarget({
        session: input.session,
        sessionId: input.sessionId,
        messageId: input.messageId,
        turn: input.turn,
        signal: input.signal,
        at: input.at,
        text: answerText,
        reqId: input.only.reqId,
        pending: input.only,
      })
    }
    const rest = dialogueParts(input.text).some((part) => part.kind !== 'statement')
    if (rest || !answerText)
      this.appendDialogue(
        input.session,
        { ...input, pendingReqId: input.only.reqId },
        input.intent,
        input.text,
      )
  }

  private async submitNewDirective(input: {
    session: SessionViewLike | undefined
    sessionId: string
    messageId: string
    turn: number
    signal?: AbortSignal | undefined
    at: string
    text: string
    dedupeKey: string
  }): Promise<void> {
    if (!input.text) {
      this.appendError(input.session, `forgeloop:error:${input.dedupeKey}`, {
        reqId: '',
        message: '新需求入口后没有内容；请写成“新需求：<内容>”',
        at: input.at,
      })
      return
    }
    await this.submitOne({
      session: input.session,
      sessionId: input.sessionId,
      messageId: input.messageId,
      text: input.text,
      turn: input.turn,
      signal: input.signal,
      at: input.at,
    })
  }

  private async answerDirective(input: {
    session: SessionViewLike | undefined
    sessionId: string
    messageId: string
    turn: number
    signal?: AbortSignal | undefined
    at: string
    dedupeKey: string
    directive: Extract<IntakeDirective, { kind: 'answer' }>
    pending: Awaited<ReturnType<ForgeLoopRuntime['pendingClarifications']>>
  }): Promise<void> {
    const target = input.pending.find((item) => item.reqId === input.directive.reqId)
    if (!target) {
      this.appendError(input.session, `forgeloop:error:${input.dedupeKey}`, {
        reqId: input.directive.reqId,
        message:
          input.pending.length === 0
            ? `需求 ${input.directive.reqId} 当前没有待澄清项；如需提交新需求，请写成“新需求：<内容>”`
            : `需求 ${input.directive.reqId} 不在本会话待澄清列表中；当前待回答需求：${input.pending
                .map((item) => item.reqId)
                .join('、')}`,
        at: input.at,
      })
      return
    }
    if (!input.directive.text) {
      this.appendError(input.session, `forgeloop:error:${input.dedupeKey}`, {
        reqId: target.reqId,
        message: '澄清回答入口后没有内容；请写成“回答 <需求编号>：<回答>”',
        at: input.at,
      })
      return
    }
    const invalid = input.directive.questionIds.filter((id) => !target.questionIds.includes(id))
    if (invalid.length > 0) {
      this.appendError(input.session, `forgeloop:error:${input.dedupeKey}`, {
        reqId: target.reqId,
        message: `问题 ${invalid.join('、')} 不是当前开放问题；仍待回答：${target.questionIds.join('、')}`,
        at: input.at,
      })
      return
    }
    await this.answerToTarget({
      session: input.session,
      sessionId: input.sessionId,
      messageId: input.messageId,
      turn: input.turn,
      signal: input.signal,
      at: input.at,
      text: input.directive.text,
      reqId: target.reqId,
      pending: target,
      questionIds:
        input.directive.questionIds.length > 0 ? input.directive.questionIds : target.questionIds,
    })
  }

  private async answerToTarget(input: {
    session: SessionViewLike | undefined
    sessionId: string
    messageId: string
    turn: number
    signal?: AbortSignal | undefined
    at: string
    text: string
    reqId: string
    pending: { questionIds: readonly string[]; questions: readonly string[] }
    questionIds?: readonly string[]
  }): Promise<void> {
    await this.answerOne({
      session: input.session,
      sessionId: input.sessionId,
      messageId: input.messageId,
      text: input.text,
      turn: input.turn,
      signal: input.signal,
      reqId: input.reqId,
      questionIds: input.questionIds ?? input.pending.questionIds,
      questions: input.pending.questions,
      at: input.at,
    })
  }

  private async submitOne(input: {
    session: SessionViewLike | undefined
    sessionId: string
    messageId: string
    text: string
    turn: number
    signal?: AbortSignal | undefined
    at: string
  }): Promise<void> {
    const { session, sessionId, messageId, text, turn, at } = input
    const source = `dsh-session:${sessionId}:${messageId}`
    // 重发同一条交办只应复用原需求：clientKey 必须由会话与原文决定，
    // 否则每条消息都会拿到新的 clientKey，重复受理成多条需求。
    const clientKey = `dsh-handover:${sessionId}:${createHash('sha256')
      .update(text.trim())
      .digest('hex')
      .slice(0, 32)}`
    let submitted: ReturnType<ForgeLoopRuntime['submit']>
    try {
      submitted = this.runtime.submit({
        text,
        by: this.config.owner,
        source,
        clientKey,
        analyze: false,
      })
    } catch (error) {
      this.appendError(session, `forgeloop:error:${sessionId}:${messageId}`, {
        reqId: '',
        message: `需求受理异常：${errorMessage(error)}`,
        at: at,
      })
      return
    }
    if (!submitted.ok) {
      this.appendError(session, `forgeloop:error:${sessionId}:${messageId}`, {
        reqId: '',
        message: submitted.message,
        at: at,
      })
      return
    }
    const reqId = this.reqIdOf(submitted.data)
    if (!reqId) {
      this.appendError(session, `forgeloop:error:${sessionId}:${messageId}`, {
        reqId: '',
        message: '需求已写入但没有返回身份',
        at: at,
      })
      return
    }

    const intake: IntakeEventData = {
      eventId: `forgeloop:intake:${sessionId}:${messageId}`,
      reqId,
      text,
      sessionId,
      messageId,
      turn,
      status: 'accepted',
      at,
    }
    appendSessionEvent(session, FORGELOOP_INTAKE_EVENT, intake, this.log)
    await this.analyzeAndShow({ session, reqId, at, signal: input.signal })
    // 否则会并行生成第二份任务包并把需求打回 plan_proposed。
  }

  private async submitDocument(input: {
    session: SessionViewLike | undefined
    sessionId: string
    messageId: string
    turn: number
    signal?: AbortSignal | undefined
    at: string
    path: string
    text: string
  }): Promise<void> {
    const { session, sessionId, messageId, at } = input
    const source = `dsh-session:${sessionId}:${messageId}`
    let submitted: OperationResult
    try {
      submitted = designDocumentIntakeOf(this.runtime, () => this.now().toISOString()).intake({
        path: input.path,
        by: this.config.owner,
        source,
        clientKey: source,
        analyze: false,
      })
    } catch (error) {
      this.appendError(session, `forgeloop:error:${sessionId}:${messageId}`, {
        reqId: '',
        message: `设计文档受理异常：${errorMessage(error)}`,
        at,
      })
      return
    }
    if (!submitted.ok) {
      this.appendError(session, `forgeloop:error:${sessionId}:${messageId}`, {
        reqId: '',
        message: submitted.message,
        at,
      })
      return
    }
    const data = documentIntakeResultOf(submitted.data)
    if (!data) {
      this.appendError(session, `forgeloop:error:${sessionId}:${messageId}`, {
        reqId: '',
        message: '设计文档已写入但没有返回需求身份',
        at,
      })
      return
    }
    const intake: IntakeEventData = {
      eventId: `forgeloop:intake:${sessionId}:${messageId}`,
      reqId: data.reqId,
      text: input.text,
      sessionId,
      messageId,
      turn: input.turn,
      status: data.outcome === 'duplicate' ? 'duplicate' : 'accepted',
      document: { ...data.document, outcome: data.outcome },
      at,
    }
    appendSessionEvent(session, FORGELOOP_INTAKE_EVENT, intake, this.log)
    if (data.outcome === 'duplicate') return
    await this.analyzeAndShow({ session, reqId: data.reqId, at, signal: input.signal })
  }

  private async analyzeAndShow(input: {
    session: SessionViewLike | undefined
    reqId: string
    at: string
    signal?: AbortSignal | undefined
  }): Promise<void> {
    const { session, reqId, at } = input
    let outcome: Awaited<ReturnType<ForgeLoopRuntime['analyzeRequirement']>>
    try {
      outcome = await this.runtime.analyzeRequirement(reqId, input.signal)
    } catch (error) {
      this.appendError(session, `forgeloop:error:${reqId}`, {
        reqId: reqId,
        message: `产品分析失败：${errorMessage(error)}`,
        kind: 'analysis',
        at: at,
      })
      return
    }
    if (!outcome.ok || !outcome.analysis) {
      this.appendError(session, `forgeloop:error:${reqId}`, {
        reqId: reqId,
        message: outcome.message,
        kind: 'analysis',
        at: at,
      })
      return
    }
    this.appendAnalysis(session, reqId, outcome.analysis, at)
    this.appendClarificationIfNeeded(session, reqId, outcome.analysis, at)
    this.enqueueIfReady(reqId, outcome.analysis)
  }

  private async answerOne(input: {
    session: SessionViewLike | undefined
    sessionId: string
    messageId: string
    text: string
    turn: number
    signal?: AbortSignal | undefined
    reqId: string
    questionIds: readonly string[]
    questions: readonly string[]
    at: string
  }): Promise<void> {
    const { session, sessionId, messageId, text, at, reqId } = input
    const source = `dsh-session:${sessionId}:${messageId}`
    let outcome: Awaited<ReturnType<ForgeLoopRuntime['answerClarifications']>>
    try {
      outcome = await this.runtime.answerClarifications({
        reqId,
        answer: text,
        by: this.config.owner,
        source,
        questionIds: input.questionIds,
        signal: input.signal,
      })
    } catch (error) {
      this.appendError(session, `forgeloop:error:${reqId}`, {
        reqId: reqId,
        message: `澄清回答后的产品分析失败：${errorMessage(error)}`,
        kind: 'analysis',
        at: at,
      })
      return
    }
    if (!outcome.ok || !outcome.analysis) {
      this.appendError(session, `forgeloop:error:${reqId}`, {
        reqId: reqId,
        message: outcome.message,
        kind: 'analysis',
        at: at,
      })
      return
    }
    const answeredIds = outcome.answeredQuestionIds ?? input.questionIds
    const answer: AnswerEventData = {
      eventId: `forgeloop:answer:${sessionId}:${messageId}`,
      reqId,
      requirementVersion: outcome.requirementVersion ?? 0,
      answer: text,
      questionIds: answeredIds,
      questions: answeredIds.map((id) => input.questions[input.questionIds.indexOf(id)] ?? id),
      at,
    }
    appendSessionEvent(session, FORGELOOP_ANSWER_EVENT, answer, this.log)
    this.appendAnalysis(session, reqId, outcome.analysis, at)
    this.appendClarificationIfNeeded(session, reqId, outcome.analysis, at)
    this.enqueueIfReady(reqId, outcome.analysis)
    // 否则会并行生成第二份任务包并把需求打回 plan_proposed。
  }

  private enqueueIfReady(reqId: string, analysis: RequirementAnalysis): void {
    if (analysis.clarifications.length > 0) return
    const outcome = this.runtime.analysisQueue.enqueue(reqId, 'after-analysis')
    if (!outcome.ok) this.log(`[forgeloop] 需求 ${reqId} 入队失败：${outcome.message}`)
  }

  private appendClarificationIfNeeded(
    session: SessionViewLike | undefined,
    reqId: string,
    analysis: RequirementAnalysis,
    at: string,
  ): void {
    if (analysis.clarifications.length === 0) return
    const open = this.runtime.openClarifications(reqId)
    const data: ClarificationEventData = {
      eventId: `forgeloop:clarification:${reqId}:v${analysis.analysisVersion}`,
      reqId,
      requirementVersion: analysis.requirementVersion,
      analysisVersion: analysis.analysisVersion,
      questions: analysis.clarifications,
      questionIds: open.map((question) => question.questionId),
      hint: `直接回复按澄清回答处理；如需提交独立需求，请写成“新需求：<内容>”。本会话有多条待澄清或只想回答部分问题时，用“回答 ${reqId} [Q1-1]：<回答>”指定对象。`,
      at,
    }
    appendSessionEvent(session, FORGELOOP_CLARIFICATION_EVENT, data, this.log)
  }

  private appendAnalysis(
    session: SessionViewLike | undefined,
    reqId: string,
    analysis: RequirementAnalysis,
    at: string,
  ): void {
    const data = analysisEventData(reqId, analysis, at)
    appendSessionEvent(session, FORGELOOP_ANALYSIS_EVENT, data, this.log)
  }

  private appendDialogue(
    session: SessionViewLike | undefined,
    target: {
      sessionId: string
      messageId: string
      turn: number
      at: string
      pendingReqId?: string | undefined
    },
    intent: DialogueIntent & { shape: DialogueEventData['shape'] },
    text: string,
  ): void {
    const requirements = this.sessionRequirements(target.sessionId)
    const viewed =
      intent.shape === 'query'
        ? this.viewedRequirement(requirements, text, target.pendingReqId)
        : undefined
    const data: DialogueEventData = {
      eventId: `forgeloop:dialogue:${target.sessionId}:${target.messageId}`,
      sessionId: target.sessionId,
      messageId: target.messageId,
      turn: target.turn,
      shape: intent.shape,
      text,
      answer: this.dialogueAnswer({ intent, text, requirements, viewed }),
      ...this.dialogueEvidence(viewed, text),
      at: target.at,
    }
    appendSessionEvent(session, FORGELOOP_DIALOGUE_EVENT, data, this.log)
  }

  private dialogueAnswer(input: {
    intent: DialogueIntent
    text: string
    requirements: readonly AnyRecord[]
    viewed: DialogueView | undefined
  }): string {
    const { intent, text, requirements, viewed } = input
    if (intent.shape === 'discussion') {
      const scope = text.trim()
      const head = `本轮按讨论处理，讨论的范围是「${scope}」`
      return `${head}，没有建立需求。需要正式交办时说“请把……改成……”或“按刚才确认的范围做”。`
    }
    if (intent.shape !== 'query') return intent.reason
    if (requirements.length === 0) {
      return '本会话还没有需求记录；可以先用一句话交办需要改动的事。'
    }
    if (viewed === undefined) {
      return /req-[A-Za-z0-9-]+/u.test(text)
        ? '本会话没有与这处查询对应的对象；请指明需求编号或说清要查的阶段。'
        : `本会话有 ${requirements.length} 条需求，无法判断这处查询指向哪一条；请指明需求编号。`
    }
    const stage = queryStageOf(text)
    const reference = referencedCandidateOf(text)
    const history =
      reference === null ? [] : this.runtime.verificationHistory(viewed.reqId, reference)
    const source =
      reference === null || history.length === 0
        ? viewed.source
        : { ...viewed.source, verificationHistory: history }
    const missing =
      reference !== null && history.length === 0
        ? '未找到该候选的验证记录，可能尚未核对或已被替换'
        : ''
    return [viewed.answer, stageEvidenceOf(source, stage), missing, viewed.meta]
      .filter(Boolean)
      .join(' · ')
  }

  private sessionRequirements(sessionId: string): readonly AnyRecord[] {
    if (typeof this.runtime.sessionSummary !== 'function') return []
    const summary = this.runtime.sessionSummary(sessionId)
    const requirements = asRecord(summary)?.['requirements']
    return Array.isArray(requirements)
      ? requirements.filter((item): item is AnyRecord => asRecord(item) !== undefined)
      : []
  }

  private viewedRequirement(
    requirements: readonly AnyRecord[],
    text: string,
    pendingReqId: string | undefined,
  ): DialogueView | undefined {
    const match = /req-[A-Za-z0-9-]+/u.exec(text)
    if (match !== null) {
      const explicit = requirements.find((item) => item['reqId'] === match[0])
      return explicit === undefined ? undefined : this.dialogueViewOf(explicit)
    }
    const only = requirements.length === 1 ? requirements[0] : undefined
    if (only) return this.dialogueViewOf(only)
    const awaiting =
      pendingReqId === undefined
        ? undefined
        : requirements.find((item) => item['reqId'] === pendingReqId)
    if (awaiting !== undefined) return this.dialogueViewOf(awaiting)
    const latest = this.latestVersionRequirement(requirements)
    return latest === undefined ? undefined : this.dialogueViewOf(latest)
  }

  private latestVersionRequirement(requirements: readonly AnyRecord[]): AnyRecord | undefined {
    let best: AnyRecord | undefined
    let bestAt = ''
    let tied = false
    for (const item of requirements) {
      const updatedAt = typeof item['updatedAt'] === 'string' ? item['updatedAt'] : ''
      if (updatedAt === '') continue
      if (updatedAt > bestAt) {
        best = item
        bestAt = updatedAt
        tied = false
      } else if (updatedAt === bestAt) {
        tied = true
      }
    }
    return tied ? undefined : best
  }

  private dialogueViewOf(target: AnyRecord): DialogueView {
    const reqId = typeof target['reqId'] === 'string' ? target['reqId'] : ''
    const status = typeof target['status'] === 'string' ? target['status'] : ''
    const version = typeof target['version'] === 'number' ? target['version'] : 0
    const goal = typeof target['goal'] === 'string' ? target['goal'] : ''
    const title = typeof target['title'] === 'string' ? target['title'] : reqId
    return {
      reqId,
      status,
      version,
      source: target,
      answer: `「${title}」当前为 ${statusLabelOf(status)}`,
      meta: [reqId, `v${version}`, updatedLabelOf(target['updatedAt']), goal]
        .filter(Boolean)
        .join(' · '),
    }
  }

  private dialogueEvidence(
    viewed: DialogueView | undefined,
    text: string,
  ): Pick<DialogueEventData, 'evidence'> {
    if (viewed === undefined) return {}
    const stage = queryStageOf(text)
    return {
      evidence: {
        ...(viewed.reqId === '' ? {} : { reqId: viewed.reqId }),
        ...(viewed.status === '' ? {} : { status: viewed.status }),
        ...(viewed.version > 0 ? { version: viewed.version } : {}),
        ...(stage === 'unknown' ? {} : { stage }),
        recordedAt: this.now().toISOString(),
      },
    }
  }

  private appendError(
    session: SessionViewLike | undefined,
    eventId: string,
    detail: { reqId: string; message: string; at: string; kind?: 'intake' | 'analysis' | 'review' },
  ): void {
    const { reqId, message, at, kind } = detail
    const data: ErrorEventData = { eventId, reqId, message, ...(kind ? { kind } : {}), at }
    appendSessionEvent(session, FORGELOOP_ERROR_EVENT, data, this.log)
  }

  private reqIdOf(view: unknown): string {
    const data = asRecord(view)
    const reqId = data?.['reqId']
    return typeof reqId === 'string' ? reqId : ''
  }
}
