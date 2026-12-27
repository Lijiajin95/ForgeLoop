import { join } from 'node:path'
import type { ForgeLoopConfig } from '../config.js'
import { sessionsDir } from '../config.js'
import type { AnalysisDraft, Requirement, RequirementAnalysis } from '../domain/requirement.js'
import { nextAttemptNumber } from '../domain/analysis-attempt.js'
import { parseAnalysisDraft, requirementTextOf, statusForAnalysis } from '../domain/requirement.js'
import type { TaskPlan } from '../domain/task-plan.js'
import { parseTaskPlanDraft } from '../domain/task-plan.js'
import { AGENT_DEV, AGENT_PRODUCT } from '../domain/agents.js'
import {
  ANALYSIS_FAILED,
  AWAITING_CLARIFICATION,
  BLOCKED,
  PLAN_PROPOSED,
  isTerminal,
} from '../domain/status.js'
import {
  ANALYSIS_PROMPT_VERSION,
  MAX_ANALYSIS_MODEL_CALLS,
  MAX_AUTO_ANALYSIS_RETRIES,
  PRODUCT_TOOL_ALLOWLIST,
  type AnalysisAttempt,
  type AnalysisFailureKind,
  type AnalysisMode,
  type ClarificationQuestion,
  type ClarificationUpdate,
} from '../domain/analysis.js'
import { projectDocExists, readProjectDoc, writeProjectDoc } from './project-docs.js'
import { sha256OfText } from '../domain/delivery.js'
import { outsideActiveSource, unknownPackages } from '../domain/language.js'
import {
  ForgeLoopError,
  MalformedError,
  errorMessage,
  malformedFailureOf,
} from '../domain/errors.js'
import type { PlanReview } from '../domain/verification.js'
import type { Repository } from '../records/repository.js'
import { readPersistedChildEvents, completedTurnText } from './agent-runner.js'
import type { AgentRunner } from './agent-runner.js'
import {
  analysisHistoryContext,
  analysisPrompt,
  analysisSpecContext,
  clarificationContext,
  devPlanningPrompt,
  requirementReviewPrompt,
} from './prompts.js'
import { parseReviewDraft, REVIEW_PROMPT_VERSION } from '../domain/review.js'
import { buildProjectFacts } from './board.js'
import { sourceTrusted, type AdmissionDecision } from '../domain/admission.js'
import {
  classifySpecChange,
  specChanges,
  analysisSpecOf,
  planCoverageIssues,
  validateSpec,
} from '../domain/spec.js'
import {
  renderLibraryDigest,
  LibraryError,
  validateLibraryReview,
  type LibraryEntry,
} from '../domain/library.js'
import { refreshLibraryIndex } from './library-docs.js'
import { resolveLibraryVersion } from './library-versions.js'
import {
  applicableLibraryEntries,
  loadTaxonomy,
  renderAnalysisLibraryBatches,
} from './library-taxonomy.js'

type PreparedAnalysis = RequirementAnalysis & {
  reqId: string
  conflicts: AnalysisDraft['conflicts']
}
type RecordedAnalysis = Omit<AnalysisAttempt, 'outcome' | 'detail'>

type AnalysisCorrection = { code: string; path: string; message: string }

const MAX_PLANNING_ATTEMPTS = 3

function describeViolation(violation: {
  taskId: string
  field: string
  value: string
  reason: string
}): string {
  return `${violation.taskId}.${violation.field}=${violation.value}（${violation.reason}）`
}

function applyClarificationUpdates(
  open: readonly ClarificationQuestion[],
  updates: readonly ClarificationUpdate[],
): { remaining: readonly ClarificationQuestion[]; resolved: readonly ClarificationUpdate[] } {
  const byId = new Map(open.map((question) => [question.questionId, question]))
  for (const update of updates) {
    if (!byId.has(update.questionId)) {
      throw new MalformedError(
        `clarification_updates 引用了不存在或已解决的问题 ${update.questionId}；只能处置上面列出的未解决问题`,
      )
    }
  }
  const byQuestion = new Map(updates.map((update) => [update.questionId, update]))
  const missing = open.filter((question) => !byQuestion.has(question.questionId))
  if (missing.length > 0) {
    throw new MalformedError(
      `clarification_updates 遗漏了未解决问题：${missing
        .map((question) => `${question.questionId}（${question.text}）`)
        .join('；')}`,
    )
  }
  return {
    remaining: open.filter((question) => byQuestion.get(question.questionId)?.status === 'open'),
    resolved: updates.filter((update) => update.status === 'resolved'),
  }
}

export interface ExecutionPlanDeps {
  config: ForgeLoopConfig
  repo: Repository
  now: () => string
  charge: (reqId: string, started: number) => void
  runner: { run: AgentRunner['run'] }
  existingPackages: () => string[]
  admitRequirement: (
    reqId: string,
  ) => { ok: true; admitted: boolean; decision: AdmissionDecision } | { ok: false; message: string }
  reviewPlan: (
    requirement: Requirement,
    analysis: RequirementAnalysis,
    plan: TaskPlan,
    signal: AbortSignal,
  ) => Promise<{ state: 'done'; review: PlanReview } | { state: 'failed'; detail: string }>
}

export interface ExecuteAnalysisResult {
  readonly state: 'done' | 'failed'
  readonly detail: string
  readonly stale?: boolean
  readonly code?: 'library_unavailable'
}

export class ExecutionPlan {
  private readonly inflight = new Map<string, Promise<ExecuteAnalysisResult>>()
  private readonly reservedAttempts = new Map<string, number>()

  constructor(private readonly deps: ExecutionPlanDeps) {}

  isAnalyzing(reqId: string, requirementVersion: number): boolean {
    return this.inflight.has(`${reqId}:${requirementVersion}`)
  }

  async executeAnalysis(
    reqId: string,
    signal: AbortSignal,
    mode: AnalysisMode = 'initial',
  ): Promise<ExecuteAnalysisResult> {
    const requirement = this.deps.repo.getRequirement(reqId)
    if (!requirement) return { state: 'failed', detail: `未找到需求 ${reqId}` }
    const version = requirement.versions.length
    const existing = this.deps.repo.latestAnalysis(reqId)
    if (existing && existing.requirementVersion === version) {
      return {
        state: 'done',
        detail: `需求 ${reqId} 已有 v${existing.analysisVersion} 分析，未重复调用模型`,
      }
    }
    const key = `${reqId}:${version}`
    const running = this.inflight.get(key)
    if (running) return running
    const task = this.runAnalysis({ reqId, requirement, version, signal, mode }).finally(() => {
      if (this.inflight.get(key) === task) this.inflight.delete(key)
    })
    this.inflight.set(key, task)
    return task
  }

  private analysisBudget(
    reqId: string,
    version: number,
    mode: AnalysisMode,
  ): { maxCalls: number; exhaustedDetail: string } {
    const attempts = this.deps.repo.analysisAttempts(reqId, version)
    const autoUsed = attempts.filter((attempt) => attempt.kind === 'auto').length
    const remaining =
      mode === 'auto' ? Math.max(0, MAX_AUTO_ANALYSIS_RETRIES - autoUsed) : MAX_ANALYSIS_MODEL_CALLS
    return {
      maxCalls: Math.min(MAX_ANALYSIS_MODEL_CALLS, remaining),
      exhaustedDetail:
        `需求 ${reqId} v${version} 的自动分析调用已用完（${MAX_AUTO_ANALYSIS_RETRIES} 次）；` +
        '自动排队结束，可从需求详情手动重新分析',
    }
  }

  private persistedAttemptMax(reqId: string, requirementVersion: number): number {
    return this.deps.repo
      .analysisAttempts(reqId, requirementVersion)
      .reduce((max, attempt) => Math.max(max, attempt.attempt), 0)
  }

  private async callAnalysis(input: {
    reqId: string
    requirement: Requirement
    version: number
    signal: AbortSignal
    mode: AnalysisMode
    library: ReturnType<ExecutionPlan['libraryContext']>
    correction: AnalysisCorrection | null
  }): Promise<{ recorded: RecordedAnalysis; result: Awaited<ReturnType<AgentRunner['run']>> }> {
    const { reqId, requirement, version, signal, mode, library } = input
    const attempt = nextAttemptNumber(
      this.persistedAttemptMax(reqId, version),
      this.reservedAttempts.get(`${reqId}:${version}`) ?? 0,
    )
    this.reservedAttempts.set(`${reqId}:${version}`, attempt)
    // 不带版本号会让 v2/a1 覆盖 v1/a1 的历史证据。
    const transcript = join(
      sessionsDir(this.deps.config),
      `${reqId}-v${version}-analyze-a${attempt}.jsonl`,
    )
    const prompt =
      this.analysisPromptFor(reqId, requirement, library.index) +
      correctionPromptNote(input.correction)
    let result: Awaited<ReturnType<AgentRunner['run']>>
    try {
      result = await this.deps.runner.run({
        role: AGENT_PRODUCT,
        cwd: this.deps.config.projectPath,
        prompt,
        permission: 'workspace-write',
        timeoutMs: this.deps.config.agent.timeoutSeconds * 1000,
        transcriptPath: transcript,
        signal,
        tools: 'default',
        allowTools: PRODUCT_TOOL_ALLOWLIST,
        source: requirement.source,
        workKey: `analysis:${reqId}:v${version}`,
        requirementVersion: version,
        attempt,
        phase: 'analysis',
        reqId,
      })
    } catch (error) {
      result = {
        status: 'error',
        text: '',
        sessionId: '',
        reason: errorMessage(error),
        transcriptPath: transcript,
        durationMs: 0,
        toolCalls: [],
      }
    }
    this.deps.charge(reqId, Date.now())
    const recorded = {
      reqId,
      requirementVersion: version,
      attempt,
      kind: mode,
      model: this.deps.config.agent.model,
      promptVersion: ANALYSIS_PROMPT_VERSION,
      transcriptPath: transcript,
      toolCalls: result.toolCalls,
      childSessionId: result.sessionId,
      libraryDigest: library.digest,
      libraryWarnings: library.warnings,
      createdAt: this.deps.now(),
    }
    return { recorded, result }
  }

  private validateAnalysisOutput(input: {
    result: Awaited<ReturnType<AgentRunner['run']>>
    reqId: string
    requirement: Requirement
    version: number
    openQuestions: readonly ClarificationQuestion[]
    previousAnalysis: RequirementAnalysis | null
    historicalIds: readonly string[]
    libraryEntries: readonly LibraryEntry[]
  }):
    | { ok: true; prepared: ReturnType<ExecutionPlan['validatedDraft']> }
    | {
        ok: false
        detail: string
        kind: AnalysisFailureKind
        code: string
        correction: AnalysisCorrection | null
      } {
    try {
      const prepared = this.validatedDraft({
        text: input.result.text,
        reqId: input.reqId,
        requirement: input.requirement,
        version: input.version,
        openQuestions: input.openQuestions,
        previousAnalysis: input.previousAnalysis,
        historicalIds: input.historicalIds,
        libraryEntries: input.libraryEntries,
      })
      return { ok: true, prepared }
    } catch (error) {
      const failure = validationFailureOf(error)
      const detail = failure
        ? `结构校验未通过（${failure.code}${failure.path ? ` @ ${failure.path}` : ''}）：${failure.message}`
        : errorMessage(error)
      return {
        ok: false,
        detail,
        kind: failure ? 'structural' : 'transient',
        code: failure?.code ?? '',
        correction: failure,
      }
    }
  }

  private async settleRun(input: {
    reqId: string
    requirement: Requirement
    version: number
    recorded: RecordedAnalysis
    prepared: ReturnType<ExecutionPlan['validatedDraft']>
    signal: AbortSignal
  }): Promise<ExecuteAnalysisResult> {
    const { reqId, requirement, version, recorded, prepared, signal } = input
    const { draft, openAfter, analysisVersion } = prepared
    const analysis = this.analysisOf({
      reqId,
      analysisVersion,
      requirementVersion: version,
      draft,
      openAfter,
      recorded,
    })
    const attemptWithReview = {
      ...recorded,
      libraryReview: draft.libraryReview ? JSON.stringify(draft.libraryReview) : '',
    }
    const settled = this.settleAnalysis({
      requirement,
      analysis,
      attempt: attemptWithReview,
      newQuestions: draft.clarifications,
      updates: draft.clarificationUpdates,
      businessContext: draft.businessContext,
    })
    if (
      settled.state === 'done' &&
      analysis.clarifications.length === 0 &&
      this.deps.config.autoAdvance &&
      this.deps.config.autoReview
    ) {
      const reviewed = await this.autoReview(requirement, analysis, signal)
      return reviewed ? settled : { ...settled, detail: `${settled.detail}；自动评审未完成` }
    }
    return settled
  }

  private async runAnalysis(input: {
    reqId: string
    requirement: Requirement
    version: number
    signal: AbortSignal
    mode: AnalysisMode
  }): Promise<ExecuteAnalysisResult> {
    const { reqId, requirement, version, signal, mode } = input
    let library: ReturnType<ExecutionPlan['libraryContext']>
    try {
      library = this.libraryContext(requirement)
    } catch (error) {
      const detail = `需求库不可用：${errorMessage(error)}`
      this.deps.repo.analysisStore.recordPreparation(reqId, version, {
        outcome: 'blocked',
        detail,
        createdAt: this.deps.now(),
      })
      return { state: 'failed', code: 'library_unavailable', detail }
    }
    if (this.deps.repo.analysisStore.preparation(reqId, version)?.outcome === 'blocked') {
      this.deps.repo.analysisStore.recordPreparation(reqId, version, {
        outcome: 'ready',
        detail: '',
        createdAt: this.deps.now(),
      })
    }
    const budget = this.analysisBudget(reqId, version, mode)
    const readHistory = () => ({
      previousAnalysis: this.deps.repo.latestAnalysis(reqId),
      openQuestions: this.deps.repo.openClarifications(reqId),
      historicalIds: this.historicalSpecIds(reqId),
    })
    let history: ReturnType<typeof readHistory> | undefined
    // 每次调用仍落独立尝试与轨迹，不能覆盖第一次失败证据；轮内定向补正也计入自动额度。
    let correction: AnalysisCorrection | null = null
    for (let call = 0; call < budget.maxCalls; call += 1) {
      history ??= readHistory()
      const { recorded, result } = await this.callAnalysis({
        reqId,
        requirement,
        version,
        signal,
        mode,
        library,
        correction,
      })
      // 不能更新需求状态、系统准入或业务背景。
      const stale = this.stalenessOf(reqId, version)
      if (stale) return this.recordStale(recorded, stale)
      if (result.status !== 'completed') {
        return this.failAnalysis(recorded, `模型调用未完成：${result.reason}`, 'transient')
      }
      const prepared = this.validateAnalysisOutput({
        result,
        reqId,
        requirement,
        version,
        ...history,
        libraryEntries: library.entries,
      })
      if (!prepared.ok) {
        if (call + 1 < budget.maxCalls) {
          this.retryAttempt(recorded, prepared.detail, prepared.kind, prepared.code)
          correction = prepared.correction
          continue
        }
        return this.failAnalysis(recorded, prepared.detail, prepared.kind, prepared.code)
      }
      return this.settleRun({
        reqId,
        requirement,
        version,
        recorded,
        prepared: prepared.prepared,
        signal,
      })
    }
    return { state: 'failed', detail: budget.exhaustedDetail }
  }

  private validatedDraft(input: {
    text: string
    reqId: string
    requirement: Requirement
    version: number
    openQuestions: readonly ClarificationQuestion[]
    previousAnalysis: RequirementAnalysis | null
    historicalIds: readonly string[]
    libraryEntries: readonly LibraryEntry[]
  }): {
    draft: AnalysisDraft
    openAfter: readonly string[]
    analysisVersion: number
  } {
    const draft = this.analysisFromResult(input.text)
    const updates = applyClarificationUpdates(input.openQuestions, draft.clarificationUpdates)
    const analysisVersion = this.deps.repo.nextAnalysisVersion(input.reqId)
    const openAfter = [
      ...updates.remaining.map((question) => question.text),
      ...draft.clarifications,
    ]
    if (draft.businessContext.changed) {
      this.deps.repo.recordBusinessContextDraft({
        reqId: input.reqId,
        analysisVersion,
        requirementVersion: input.version,
        document: draft.businessContext.document,
        reason: draft.businessContext.reason,
        createdAt: this.deps.now(),
      })
    }
    validateSpec({
      spec: {
        points: draft.businessPoints,
        acceptance: draft.acceptanceItems,
        assumptions: draft.assumptions,
        conflicts: draft.conflicts,
        references: draft.references,
        uiMap: draft.uiMap,
        samples: draft.samples,
        scope: draft.scope,
        ...(draft.problem ? { problem: draft.problem } : {}),
        ...(draft.prototype ? { prototype: draft.prototype } : {}),
        ...(draft.problem ? { problem: draft.problem } : {}),
        ...(draft.prototype ? { prototype: draft.prototype } : {}),
        quality: draft.quality,
        data: draft.data,
        opportunities: draft.opportunities,
        solutions: draft.solutions,
      },
      complete: openAfter.length === 0,
      inputKind: draft.inputKind,
      previous: input.previousAnalysis ? analysisSpecOf(input.previousAnalysis) : null,
      requirementTexts: input.requirement.versions.map((version) => version.text),
      projectDocExists: (relative) => projectDocExists(this.deps.config, relative),
      lookupLibraryEntry: (id) => {
        const library = this.deps.repo.libraryStore
        const original = input.libraryEntries.find((item) => item.id === id)
        const row = library.byId(id)
        if (!original || !row || row.missing) return undefined
        const found = resolveLibraryVersion({
          recordsRoot: this.deps.config.recordsRoot,
          library,
          row,
        })
        if (!found.ok) return undefined
        const { entry, currentVersion, confirmed, sha256 } = found.value
        if (original.entryVersion !== currentVersion || original.bodySha256 !== sha256)
          return undefined
        return { id: entry.id, version: currentVersion, body: entry.body, confirmed }
      },
      resolveLibraryCitation: (citation) => {
        const library = this.deps.repo.libraryStore
        const row = library.byId(citation.id)
        if (!row || row.missing || row.status === 'superseded') return false
        const result = resolveLibraryVersion({
          recordsRoot: this.deps.config.recordsRoot,
          library,
          row,
        })
        if (!result.ok) return false
        const { value } = result
        return (
          value.confirmed &&
          value.entry.status === 'confirmed' &&
          value.currentVersion === citation.version &&
          value.confirmedVersion === citation.version &&
          value.sha256 === citation.sha256
        )
      },
      knownRequirementIds: this.deps.repo
        .listRequirements(this.deps.config.project)
        .map((item) => item.reqId),
      currentReqId: input.reqId,
      historicalIds: input.historicalIds,
    })
    validateLibraryReview({
      review: draft.libraryReview,
      entries: input.libraryEntries,
      clarifications: draft.clarifications,
    })
    return { draft, openAfter, analysisVersion }
  }

  private analysisOf(input: {
    reqId: string
    analysisVersion: number
    requirementVersion: number
    draft: AnalysisDraft
    openAfter: readonly string[]
    recorded: RecordedAnalysis
  }): PreparedAnalysis {
    const { draft, recorded } = input
    return {
      reqId: input.reqId,
      analysisVersion: input.analysisVersion,
      requirementVersion: input.requirementVersion,
      inputKind: draft.inputKind,
      goal: draft.goal,
      scope: draft.scope,
      ...(draft.problem ? { problem: draft.problem } : {}),
      ...(draft.prototype ? { prototype: draft.prototype } : {}),
      scenarios: draft.scenarios,
      businessRules: draft.businessRules,
      exceptions: draft.exceptions,
      nonGoals: draft.nonGoals,
      acceptanceCriteria: draft.acceptanceCriteria,
      businessPoints: draft.businessPoints,
      acceptanceItems: draft.acceptanceItems,
      assumptions: draft.assumptions,
      conflicts: draft.conflicts,
      references: draft.references,
      uiMap: draft.uiMap,
      samples: draft.samples,
      quality: draft.quality,
      data: draft.data,
      opportunities: draft.opportunities,
      solutions: draft.solutions,
      clarifications: input.openAfter,
      model: recorded.model,
      promptVersion: recorded.promptVersion,
      transcriptPath: recorded.transcriptPath,
      toolCalls: recorded.toolCalls,
      createdAt: this.deps.now(),
    }
  }

  private historicalSpecIds(reqId: string): string[] {
    const ids: string[] = []
    for (const analysis of this.deps.repo.analyses(reqId)) {
      for (const point of analysis.businessPoints ?? []) ids.push(point.id)
      for (const item of analysis.acceptanceItems ?? []) ids.push(item.id)
    }
    return [...new Set(ids)]
  }

  private retryAttempt(
    attempt: RecordedAnalysis,
    detail: string,
    failureKind: AnalysisFailureKind,
    failureCode: string,
  ): void {
    this.deps.repo.recordAnalysisAttempt({
      ...attempt,
      outcome: 'failed',
      detail: `校验未通过，准备定向补正：${detail}`,
      failureKind,
      failureCode,
    })
  }

  private stalenessOf(reqId: string, version: number): string {
    const requirement = this.deps.repo.getRequirement(reqId)
    if (!requirement) return '需求已不存在'
    if (this.deps.repo.cancellation(reqId)) return '需求已取消'
    if (isTerminal(requirement.status)) return `需求已处于终态 ${requirement.status}`
    if (requirement.versions.length !== version) {
      return `需求已从 v${version} 修订为 v${requirement.versions.length}`
    }
    if (this.deps.repo.activeStop(reqId)) return '需求已请求停止'
    const recorded = this.deps.repo.latestAnalysis(reqId)
    if (recorded && recorded.requirementVersion === version) {
      return `需求 v${version} 已有分析结论`
    }
    return ''
  }

  private recordStale(recorded: RecordedAnalysis, reason: string): ExecuteAnalysisResult {
    this.deps.repo.recordAnalysisAttempt({
      ...recorded,
      outcome: 'stale',
      detail: `结果迟到已丢弃：${reason}`,
    })
    return {
      state: 'failed',
      detail: `分析结果已过期，只保留审计记录：${reason}`,
      stale: true,
    }
  }

  private analysisPromptFor(reqId: string, requirement: Requirement, libraryIndex: string): string {
    const open = this.deps.repo.openClarifications(reqId)
    const history = this.deps.repo.clarificationQuestions(reqId)
    const answers = this.deps.repo.clarificationAnswers(reqId)
    const facts = buildProjectFacts({
      repository: this.deps.repo,
      project: this.deps.config.project,
      currentReqId: reqId,
      now: this.deps.now(),
      currentText: requirement.versions.map((version) => version.text).join('\n'),
    })
    const docPath = this.deps.config.businessContextDoc
    const business = readProjectDoc(this.deps.config, docPath)
    return analysisPrompt(requirement, facts, {
      businessContext: business.ok ? business.content : '',
      businessContextDoc: docPath,
      history: analysisHistoryContext({
        clarifications: clarificationContext({
          questions: history.length > 0 ? history : open,
          answers,
        }),
        previousSpec: analysisSpecContext(this.deps.repo.latestAnalysis(reqId)),
      }),
      library: libraryIndex,
    })
  }

  private libraryContext(requirement: Requirement): {
    entries: readonly LibraryEntry[]
    index: string
    digest: string
    warnings: readonly string[]
  } {
    const loaded = refreshLibraryIndex({
      recordsRoot: this.deps.config.recordsRoot,
      projectPath: this.deps.config.projectPath,
      repo: this.deps.repo,
      now: this.deps.now(),
    })
    const taxonomy = loadTaxonomy(this.deps.config)
    const entries = applicableLibraryEntries(
      loaded.entries.map((item) => item.entry),
      taxonomy,
      requirementTextOf(requirement),
    )
    const applicable = new Set(entries.map((entry) => entry.id))
    return {
      entries,
      index: renderAnalysisLibraryBatches(entries),
      digest: renderLibraryDigest({
        entries: loaded.digest.entries.filter((entry) => applicable.has(entry.id)),
      }),
      warnings: loaded.warnings,
    }
  }

  private recordAnalysisHistory(
    previous: RequirementAnalysis | null,
    analysis: RequirementAnalysis & { reqId: string },
  ): void {
    this.deps.repo.requirementHistoryStore.recordSpecCheck({
      reqId: analysis.reqId,
      analysisVersion: analysis.analysisVersion,
      findings: [],
      checkedAt: this.deps.now(),
    })
    if (!previous) return
    const impact = classifySpecChange(previous, analysis)
    this.deps.repo.requirementHistoryStore.recordChangeImpact({
      reqId: analysis.reqId,
      fromAnalysisVersion: previous.analysisVersion,
      toAnalysisVersion: analysis.analysisVersion,
      fromRequirementVersion: previous.requirementVersion,
      toRequirementVersion: analysis.requirementVersion,
      kind: impact.kind,
      changedGroups: impact.changed,
      changes: specChanges(previous, analysis),
      createdAt: this.deps.now(),
    })
  }

  /** 宿主重启后恢复未收口的评审子任务：先按原尝试复用子会话，无法复用时再重试。 */
  async recoverInterruptedReview(reqId: string, signal: AbortSignal): Promise<boolean> {
    const requirement = this.deps.repo.getRequirement(reqId)
    const analysis = this.deps.repo.latestAnalysis(reqId)
    if (!requirement || analysis === null) return false
    const pending = this.deps.repo.lineage
      .sessionLinksForRequirement(reqId)
      .filter(
        (link) =>
          link.phase === 'review' &&
          (link.state === 'dispatching' ||
            link.state === 'running' ||
            link.state === 'pending_reconcile'),
      )
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
    const link = pending[pending.length - 1]
    if (link === undefined)
      return await this.autoReview(requirement, { ...analysis, reqId }, signal)
    const transcriptPath =
      link.transcriptPath ||
      join(
        sessionsDir(this.deps.config),
        `${reqId}-v${analysis.analysisVersion}-review-auto-r${link.attempt}.jsonl`,
      )
    const persistedText = completedTurnText(readPersistedChildEvents(link.childSessionId))
    if (persistedText !== undefined) {
      const draft = parseReviewDraft(persistedText)
      if (!this.deps.repo.reviews(reqId).some((review) => review.reviewVersion === link.attempt)) {
        this.deps.repo.recordReview({
          reqId,
          reviewVersion: link.attempt,
          analysisVersion: analysis.analysisVersion,
          reviewer: 'agent:auto',
          verdict: draft.verdict,
          summary: draft.summary,
          checks: draft.checks,
          promptVersion: REVIEW_PROMPT_VERSION,
          childSessionId: link.childSessionId,
          createdAt: this.deps.now(),
        })
      }
      this.deps.repo.lineage.settleSessionLink({
        childSessionId: link.childSessionId,
        state: 'completed',
        detail: '从已完成的评审子会话日志恢复结果',
        transcriptPath,
        now: this.deps.now(),
      })
      return true
    }
    const result = await this.deps.runner.run({
      role: AGENT_PRODUCT,
      cwd: this.deps.config.projectPath,
      prompt: requirementReviewPrompt(requirement, analysis),
      permission: 'workspace-write',
      timeoutMs: this.deps.config.agent.timeoutSeconds * 1000,
      transcriptPath,
      signal,
      tools: 'none',
      source: requirement.source,
      workKey: `review:auto:${reqId}:v${analysis.analysisVersion}`,
      requirementVersion: analysis.requirementVersion,
      attempt: link.attempt,
      phase: 'review',
      reqId,
    })
    if (result.status !== 'completed') {
      return await this.autoReview(requirement, { ...analysis, reqId }, signal)
    }
    const draft = parseReviewDraft(result.text)
    if (!this.deps.repo.reviews(reqId).some((review) => review.reviewVersion === link.attempt)) {
      this.deps.repo.recordReview({
        reqId,
        reviewVersion: link.attempt,
        analysisVersion: analysis.analysisVersion,
        reviewer: 'agent:auto',
        verdict: draft.verdict,
        summary: draft.summary,
        checks: draft.checks,
        promptVersion: REVIEW_PROMPT_VERSION,
        childSessionId: result.sessionId,
        createdAt: this.deps.now(),
      })
    }
    this.deps.repo.lineage.settleSessionLink({
      childSessionId: link.childSessionId,
      state: 'completed',
      detail: '从已接受的评审子会话恢复结果',
      transcriptPath,
      now: this.deps.now(),
    })
    return true
  }

  private async autoReview(
    requirement: Requirement,
    analysis: RequirementAnalysis & { reqId: string },
    signal: AbortSignal,
  ): Promise<boolean> {
    try {
      const lastRunAttempt = this.deps.repo.lineage
        .sessionLinksForRequirement(analysis.reqId)
        .filter((link) => link.phase === 'review')
        .reduce((max, link) => Math.max(max, link.attempt), 0)
      const reviewVersion = Math.max(
        this.deps.repo.nextReviewVersion(analysis.reqId),
        lastRunAttempt + 1,
      )
      const transcriptPath = join(
        sessionsDir(this.deps.config),
        `${analysis.reqId}-v${analysis.analysisVersion}-review-auto-r${reviewVersion}.jsonl`,
      )
      const result = await this.deps.runner.run({
        role: AGENT_PRODUCT,
        cwd: this.deps.config.projectPath,
        prompt: requirementReviewPrompt(requirement, analysis),
        permission: 'workspace-write',
        timeoutMs: this.deps.config.agent.timeoutSeconds * 1000,
        transcriptPath,
        signal,
        tools: 'none',
        source: requirement.source,
        workKey: `review:auto:${analysis.reqId}:v${analysis.analysisVersion}`,
        requirementVersion: analysis.requirementVersion,
        attempt: reviewVersion,
        phase: 'review',
        reqId: analysis.reqId,
      })
      if (result.status !== 'completed') return false
      const draft = parseReviewDraft(result.text)
      this.deps.repo.recordReview({
        reqId: analysis.reqId,
        reviewVersion,
        analysisVersion: analysis.analysisVersion,
        reviewer: 'agent:auto',
        verdict: draft.verdict,
        summary: draft.summary,
        checks: draft.checks,
        promptVersion: REVIEW_PROMPT_VERSION,
        childSessionId: result.sessionId,
        createdAt: this.deps.now(),
      })
      return true
    } catch {
      return false
    }
  }

  private settleAnalysis(input: {
    requirement: Requirement
    analysis: PreparedAnalysis
    attempt: RecordedAnalysis
    newQuestions: readonly string[]
    updates: readonly ClarificationUpdate[]
    businessContext: AnalysisDraft['businessContext']
  }): { state: 'done' | 'failed'; detail: string } {
    const { requirement, analysis } = input
    const reqId = analysis.reqId
    const status = statusForAnalysis(analysis)
    if (status === AWAITING_CLARIFICATION) {
      this.deps.repo.recordAnalysis(analysis, {
        questions: input.newQuestions,
        updates: input.updates,
      })
      this.deps.repo.recordAnalysisAttempt({ ...input.attempt, outcome: 'done', detail: '' })
      this.deps.repo.setStatus(reqId, status, `待澄清：${analysis.clarifications.join('；')}`)
      return {
        state: 'done',
        detail: `分析 v${analysis.analysisVersion} 完成，有 ${analysis.clarifications.length} 条待澄清；等待人工回答后修订需求`,
      }
    }
    const applied = this.applyBusinessContext({
      requirementVersion: analysis.requirementVersion,
      analysisVersion: analysis.analysisVersion,
      businessContext: input.businessContext,
    })
    if (!applied.ok) return this.failAnalysis(input.attempt, applied.reason, 'transient')
    const previousAnalysis = this.deps.repo.latestAnalysis(reqId)
    this.deps.repo.recordAnalysis(analysis, {
      questions: input.newQuestions,
      updates: input.updates,
    })
    this.recordAnalysisHistory(previousAnalysis, analysis)
    this.deps.repo.recordAnalysisAttempt({ ...input.attempt, outcome: 'done', detail: '' })
    if (applied.sha256) {
      this.deps.repo.markBusinessContextApplied({
        reqId,
        analysisVersion: analysis.analysisVersion,
        docSha256: applied.sha256,
        appliedAt: this.deps.now(),
      })
    }
    const conflict = this.conflictPause(analysis)
    if (conflict) {
      this.deps.repo.setStatus(reqId, 'blocked', conflict)
      return {
        state: 'done',
        detail: `分析 v${analysis.analysisVersion} 完成；${conflict}；等待所有者决定后修订需求`,
      }
    }
    const trusted =
      this.deps.config.autonomy.enabled &&
      sourceTrusted(requirement.source, this.deps.config.autonomy)
    if (!trusted) {
      const reason = `需求来源 ${requirement.source || '（空）'} 未获得系统准入，等待所有者授权`
      this.deps.repo.setStatus(reqId, BLOCKED, reason)
      return {
        state: 'done',
        detail: `分析 v${analysis.analysisVersion} 完成；${reason}`,
      }
    }
    const admission = this.deps.admitRequirement(reqId)
    if (!admission.ok) return { state: 'failed', detail: admission.message }
    if (!admission.admitted) {
      this.deps.repo.setStatus(reqId, BLOCKED, `系统准入未通过：${admission.decision.reason}`)
      return {
        state: 'done',
        detail: `分析 v${analysis.analysisVersion} 完成；系统准入未通过：${admission.decision.reason}`,
      }
    }
    this.deps.repo.setStatus(reqId, status, admission.decision.reason)
    const handoff = this.deps.config.autoAdvance ? '等待协调器自动排入研发' : '自动推进已关闭'
    return {
      state: 'done',
      detail: `分析 v${analysis.analysisVersion} 完成；系统准入通过，${handoff}`,
    }
  }

  private analysisFromResult(text: string): AnalysisDraft {
    try {
      return parseAnalysisDraft(text)
    } catch (error) {
      throw new MalformedError(`分析结果畸形：${errorMessage(error)}`)
    }
  }

  private conflictPause(analysis: PreparedAnalysis): string {
    const count = analysis.conflicts.length
    if (count === 0) return ''
    const admission = this.deps.admitRequirement(analysis.reqId)
    if (admission.ok && !admission.admitted) return admission.decision.reason
    return `与已有 ${count} 处承诺冲突，需要所有者决定取舍`
  }

  private applyBusinessContext(input: {
    requirementVersion: number
    analysisVersion: number
    businessContext: AnalysisDraft['businessContext']
  }): { ok: true; sha256: string } | { ok: false; reason: string } {
    if (!input.businessContext.changed) return { ok: true, sha256: '' }
    const written = writeProjectDoc(
      this.deps.config,
      this.deps.config.businessContextDoc,
      input.businessContext.document,
    )
    if (!written.ok) {
      return { ok: false, reason: `业务背景文档同步失败：${written.reason}` }
    }
    return { ok: true, sha256: sha256OfText(input.businessContext.document) }
  }

  private failAnalysis(
    recorded: RecordedAnalysis,
    detail: string,
    failureKind: AnalysisFailureKind,
    failureCode = '',
  ): { state: 'failed'; detail: string } {
    this.deps.repo.recordAnalysisAttempt({
      ...recorded,
      outcome: 'failed',
      detail,
      failureKind,
      failureCode,
    })
    this.deps.repo.setStatus(
      recorded.reqId,
      ANALYSIS_FAILED,
      `产品分析失败（第 ${recorded.attempt} 次）：${detail}`,
    )
    return { state: 'failed', detail }
  }

  private planningInputs(
    reqId: string,
    permittedPlanChange: boolean,
  ):
    | {
        ok: true
        requirement: Requirement
        analysis: RequirementAnalysis
      }
    | { ok: false; outcome: { state: 'failed'; detail: string } } {
    const requirement = this.deps.repo.getRequirement(reqId)
    if (!requirement) {
      return { ok: false, outcome: { state: 'failed', detail: `未找到需求 ${reqId}` } }
    }
    const latestPlan = this.deps.repo.latestTaskPlan(reqId)
    const currentPlan =
      latestPlan !== null && latestPlan.requirementVersion === requirement.versions.length
    if (
      latestPlan &&
      currentPlan &&
      this.deps.repo.planApproval(reqId, latestPlan.planVersion) &&
      !permittedPlanChange
    ) {
      return {
        ok: false,
        outcome: {
          state: 'failed',
          detail: `任务包 v${latestPlan.planVersion} 已批准并冻结；修改任务包需要所有者显式许可并说明原因`,
        },
      }
    }
    const analysis = this.deps.repo.latestAnalysis(reqId)
    if (!analysis) {
      return { ok: false, outcome: { state: 'failed', detail: '尚无分析结论，不能规划' } }
    }
    if (analysis.requirementVersion !== requirement.versions.length) {
      return {
        ok: false,
        outcome: {
          state: 'failed',
          detail: `最新分析依据需求 v${analysis.requirementVersion}，当前是 v${requirement.versions.length}；请重新分析`,
        },
      }
    }
    if (analysis.clarifications.length > 0) {
      return {
        ok: false,
        outcome: { state: 'failed', detail: '分析仍有待澄清项；回答后修订需求并重新分析' },
      }
    }
    return { ok: true, requirement, analysis }
  }

  async executeDevPlanning(
    reqId: string,
    signal: AbortSignal,
    permittedPlanChange = false,
  ): Promise<{ state: 'done' | 'failed'; detail: string }> {
    const inputs = this.planningInputs(reqId, permittedPlanChange)
    if (!inputs.ok) return inputs.outcome
    const { requirement, analysis } = inputs
    let feedback = ''
    let lastError = ''
    for (let attempt = 1; attempt <= MAX_PLANNING_ATTEMPTS; attempt += 1) {
      const transcript = join(sessionsDir(this.deps.config), `${reqId}-plan-a${attempt}.jsonl`)
      const started = Date.now()
      const result = await this.deps.runner.run({
        role: AGENT_DEV,
        cwd: this.deps.config.projectPath,
        prompt:
          devPlanningPrompt(requirement, analysis, {
            engineeringFacts: this.deps.config.engineeringFacts,
          }) + feedback,
        permission: 'workspace-write',
        timeoutMs: this.deps.config.agent.timeoutSeconds * 1000,
        transcriptPath: transcript,
        signal,
        tools: 'none',
        source: requirement.source,
        workKey: `plan:${reqId}`,
        attempt,
        reqId,
        phase: 'planning',
      })
      this.deps.charge(reqId, started)
      if (result.status !== 'completed') {
        return { state: 'failed', detail: result.reason }
      }
      let plan: TaskPlan
      try {
        plan = parseTaskPlanDraft(result.text, {
          requirementId: reqId,
          project: requirement.project,
          planVersion: this.deps.repo.nextPlanVersion(reqId),
          requirementVersion: requirement.versions.length,
          now: this.deps.now(),
          fullSuiteCommand: this.deps.config.autonomy.commitCheckCommand,
        })
      } catch (error) {
        lastError = `任务包不合规：${errorMessage(error)}`
        feedback = `\n\n上一次输出的任务包被程序拒绝：${errorMessage(error)}。请修正后重新输出完整 JSON。`
        continue
      }
      const violations = [
        ...outsideActiveSource(plan, this.deps.config.activeRoots),
        ...unknownPackages(plan, this.deps.existingPackages(), this.deps.config.allowNewPackages),
        ...planCoverageIssues(analysis, plan).map((issue) => ({
          taskId: 'plan',
          field: 'covers',
          value: issue.code,
          reason: issue.detail,
        })),
      ]
      if (violations.length > 0) {
        lastError = `任务包越过活动工程边界：${violations.map(describeViolation).join('；')}`
        feedback = `\n\n上一次输出的任务包被程序拒绝：${lastError}。任务文件必须落在当前活动工程范围内，只引用已存在的包。重新输出完整 JSON。`
        continue
      }
      this.deps.repo.recordTaskPlan(plan)
      await this.deps.reviewPlan(requirement, analysis, plan, signal)
      this.deps.repo.setStatus(reqId, PLAN_PROPOSED)
      return {
        state: 'done',
        detail: `已生成任务包 v${plan.planVersion}（${plan.tasks.length} 个任务）；实现前评审只记录，不再阻断`,
      }
    }
    this.deps.repo.setStatus(reqId, 'blocked', lastError)
    return { state: 'failed', detail: lastError }
  }
}

function validationFailureOf(
  error: unknown,
): { code: string; path: string; message: string } | null {
  const malformed = malformedFailureOf(error)
  if (malformed) return malformed
  if (error instanceof LibraryError) {
    return { code: 'library_review.invalid', path: 'library_review', message: error.message }
  }
  if (error instanceof ForgeLoopError) {
    return { code: error.code, path: '', message: error.message }
  }
  return null
}

function correctionPromptNote(
  failure: { code: string; path: string; message: string } | null,
): string {
  if (!failure) return ''
  const location = failure.path ? `path=${failure.path}` : 'path=（未定位到字段）'
  return (
    `\n\n## 上一次输出未通过结构校验\n` +
    `code=${failure.code} ${location}\n` +
    `${failure.message}\n` +
    '只修正上述字段与错误，重新输出完整 JSON；不要解释，不要输出代码围栏以外的内容。'
  )
}
