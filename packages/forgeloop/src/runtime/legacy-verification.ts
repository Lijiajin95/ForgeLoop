import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ForgeLoopConfig } from '../config.js'
import { verificationAttemptDir, verificationPlanDir } from '../config.js'
import { linkDependencyLayout } from './workspace-modules.js'
import type { Requirement, RequirementAnalysis } from '../domain/requirement.js'
import type { TaskPlan } from '../domain/task-plan.js'
import type { VerificationPlan, VerificationResult } from '../domain/verification.js'
import {
  engineeringCheckIssue,
  judgeVerificationResult,
  needsExecutionPreparation,
  parseRequirementVerificationPlan,
  parseVerificationCheckPreparation,
  unclosedFailureMessage,
  unclosedVerificationFailures,
  validateRequirementVerificationPlan,
  verificationPlanChange,
} from '../domain/verification.js'
import {
  CONTROLS_FILE,
  parseVerificationControls,
  validateControlCoverage,
} from '../domain/verification-controls.js'
import { classifyVerificationFailure } from '../domain/verification-failure.js'
import {
  candidateIntegrityFacts,
  decideVerificationOutcome,
} from '../domain/verification-outcome.js'
import {
  describeVerificationToolActivity,
  summarizeVerificationToolCalls,
} from '../domain/verification-tool-activity.js'
import {
  parseBusinessReview,
  validateBusinessReview,
  type BusinessReview,
} from '../domain/business-review.js'
import { sha256OfText } from '../domain/delivery.js'
import { errorMessage } from '../domain/errors.js'
import { classifyFailure } from '../domain/failure-classification.js'
import { asRecord, parseJsonObject } from '../domain/json.js'
import { FAILURE_BUSINESS_REVIEW, FAILURE_VERIFICATION } from '../domain/counting.js'
import type { Repository, VerificationRecord } from '../records/repository.js'
import { VerificationAgent } from '../agents/verification-agent.js'
import type { VerificationSession } from '../agents/verification-agent.js'
import type { AgentOpenRequest, AgentRunResult, AgentSession } from './agent-runner.js'
import type { CandidateFile } from './integration.js'
import {
  BUSINESS_REVIEW_PROMPT_BUDGET_CHARS,
  boundedBusinessReviewPrompt,
  verificationExecutionPrompt,
} from './prompts.js'
import {
  alignVerificationSession,
  openVerificationSession,
  reviewWithRecovery,
} from './verification-session.js'
import { verificationPreparationPrompt } from './verification-preparation-prompt.js'
import {
  VERIFICATION_CHECK_TOOL,
  VERIFICATION_EVIDENCE_TOOL,
  VerificationCheckRegistry,
  verificationMaterialsDigest,
  type VerificationCheckRecord,
  type VerificationCheckSnapshot,
} from './verification-checks.js'
import { VERIFICATION_MATERIAL_DIR, workspaceChanges } from './service-helpers.js'
import { requireGit, runCommand } from './workspace.js'
import { blockingOf } from './review-facts.js'

function commandExecutionSummary(runs: readonly VerificationCheckRecord[]): {
  records: number
  executed: number
  reused: number
  executedDurationMs: number
  reusedOriginalDurationMs: number
} {
  const reused = runs.filter((run) => run.reusedFrom !== undefined)
  return {
    records: runs.length,
    executed: runs.length - reused.length,
    reused: reused.length,
    executedDurationMs: runs
      .filter((run) => run.reusedFrom === undefined)
      .reduce((sum, run) => sum + run.durationMs, 0),
    reusedOriginalDurationMs: reused.reduce((sum, run) => sum + (run.originalDurationMs ?? 0), 0),
  }
}

export interface LegacyVerificationDeps {
  config: ForgeLoopConfig
  repo: Repository
  now: () => string
  charge: (reqId: string, started: number) => void
  openAgent: (request: AgentOpenRequest) => Promise<AgentSession>
  checks: VerificationCheckRegistry
}

export const PREPARATION_TURNS = 2

export interface LegacyVerifyInput {
  reqId: string
  requirement: Requirement
  analysis: RequirementAnalysis
  plan: TaskPlan
  candidate: CandidateFile
  devWorkspace: string
  signal: AbortSignal
  verification: LegacyVerificationSession
  requestId?: string
}

export interface LegacyBusinessReviewInput {
  readonly reqId: string
  readonly requirement: Requirement
  readonly analysis: RequirementAnalysis
  readonly plan: TaskPlan
  readonly verificationPlan: VerificationPlan
  readonly candidate: CandidateFile
  readonly session: AgentSession
  readonly dir: string
  readonly signal: AbortSignal
  readonly runs: readonly VerificationCheckRecord[]
  readonly verification: VerificationRecord
  readonly attemptId: string
}

export interface LegacyVerificationSession {
  session: AgentSession
  sessionId: string
  readonly plan: VerificationPlan
  candidateVersion?: number
  close(): Promise<void>
}

function failureKindOf(detail: string): string {
  return classifyFailure(detail) === 'context_overflow' ? 'context_overflow' : 'test_error'
}

function latestCandidateVersion(repo: Repository, reqId: string, planVersion: number): number {
  const maybe: Partial<Repository> = repo
  if (typeof maybe.latestCodeCandidate !== 'function') return 0
  return repo.latestCodeCandidate(reqId, planVersion)?.candidateVersion ?? 0
}

function agentNoteOf(text: string): string {
  const line = text.replace(/\s+/gu, ' ').trim()
  return line.length > 240 ? `${line.slice(0, 240)}…` : line
}

type LegacyExecutionOutcome =
  | {
      readonly ok: true
      readonly snapshot: VerificationCheckSnapshot
      readonly controlOutcome: NonNullable<
        Awaited<ReturnType<VerificationCheckRegistry['executeControls']>>
      >
      readonly toolActivity: string
      readonly agentNote: string
    }
  | {
      readonly ok: false
      readonly detail: string
      readonly failureKind: string
      readonly runs: VerificationCheckSnapshot['runs']
    }

export class LegacyVerification {
  constructor(private readonly deps: LegacyVerificationDeps) {}

  async openVerification(input: {
    reqId: string
    requirement: Requirement
    analysis: RequirementAnalysis
    plan: TaskPlan
    signal: AbortSignal
  }): Promise<
    | { ok: true; value: LegacyVerificationSession }
    | {
        ok: false
        result: {
          state: 'block'
          detail: string
          blocking: string[]
          verification: null
        }
      }
  > {
    const dir = verificationPlanDir(this.deps.config, input.reqId, input.plan.planVersion)
    mkdirSync(dir, { recursive: true })
    const candidateVersion =
      latestCandidateVersion(this.deps.repo, input.reqId, input.plan.planVersion) + 1
    let session: AgentSession
    try {
      session = await openVerificationSession({
        reqId: input.reqId,
        requirement: input.requirement,
        plan: input.plan,
        generation: `candidate-${candidateVersion}`,
        projectPath: this.deps.config.projectPath,
        openAgent: this.deps.openAgent,
      })
    } catch (error) {
      const detail = `测试方案未取得可用结果：${errorMessage(error)}`
      return {
        ok: false,
        result: { state: 'block', detail, blocking: [detail], verification: null },
      }
    }
    const started = Date.now()
    let plan: VerificationPlan
    try {
      const agent = new VerificationAgent({
        session: {
          sessionId: session.sessionId,
          send: (turn) => session.send(turn),
        },
        timeoutMs: this.deps.config.agent.timeoutSeconds * 1000,
        projectPath: this.deps.config.projectPath,
      })
      plan = await agent.plan({
        requirement: input.requirement,
        analysis: input.analysis,
        plan: input.plan,
        transcriptPath: join(dir, 'verify-plan.jsonl'),
        signal: input.signal,
      })
    } catch (error) {
      await session.close()
      const detail = `测试方案未取得可用结果：${errorMessage(error)}`
      return {
        ok: false,
        result: { state: 'block', detail, blocking: [detail], verification: null },
      }
    } finally {
      this.deps.charge(input.reqId, started)
    }
    writeFileSync(join(dir, 'verification-plan.json'), `${JSON.stringify(plan, null, 2)}\n`, 'utf8')
    const handle: LegacyVerificationSession = {
      session,
      sessionId: session.sessionId,
      plan,
      candidateVersion,
      close: () => handle.session.close(),
    }
    return {
      ok: true,
      value: handle,
    }
  }

  private async sendBusinessReviewTurn(input: {
    readonly input: LegacyBusinessReviewInput
    readonly basePrompt: string
    readonly chargeFrom: number
    readonly transcript: string
  }): Promise<
    | { readonly ok: true; readonly run: AgentRunResult }
    | {
        readonly ok: false
        readonly result: {
          ok: false
          result: {
            state: 'block'
            detail: string
            blocking: string[]
            verification: VerificationRecord
            failureKind?: string
            repairRecommended?: boolean
          }
        }
      }
  > {
    let run: AgentRunResult
    try {
      run = await input.input.session.send({
        prompt: input.basePrompt,
        timeoutMs: this.deps.config.agent.timeoutSeconds * 1000,
        transcriptPath: join(input.input.dir, input.transcript),
        signal: input.input.signal,
      })
    } catch (error) {
      const detail = `业务验收未取得结论：${errorMessage(error)}`
      this.recordBusinessReviewError({
        ...input.input,
        detail,
        kind: failureKindOf(detail),
        blocking: [detail],
      })
      return { ok: false, result: this.businessReviewBlock(detail, input.input.verification) }
    } finally {
      this.deps.charge(input.input.reqId, input.chargeFrom)
    }
    if (run.status === 'completed') return { ok: true, run }
    const detail = `业务验收未取得结论：${run.reason}`
    this.recordBusinessReviewError({
      ...input.input,
      detail,
      kind: failureKindOf(detail),
      blocking: [run.reason],
    })
    return {
      ok: false,
      result: {
        ok: false,
        result: {
          state: 'block',
          detail,
          blocking: [run.reason],
          verification: input.input.verification,
          failureKind: failureKindOf(detail),
          repairRecommended: false,
        },
      },
    }
  }

  private async repairBusinessReviewJson(input: {
    readonly input: LegacyBusinessReviewInput
    readonly basePrompt: string
    readonly verification: VerificationRecord
    readonly parseError: string
  }): Promise<
    | { readonly ok: true; readonly review: BusinessReview; readonly run: AgentRunResult }
    | {
        readonly ok: false
        readonly result: {
          ok: false
          result: {
            state: 'block'
            detail: string
            blocking: string[]
            verification: VerificationRecord
            failureKind?: string
            repairRecommended: boolean
          }
        }
      }
  > {
    const repairStarted = Date.now()
    let repairRun: AgentRunResult
    try {
      repairRun = await input.input.session.send({
        prompt: `${input.basePrompt}

上一次输出不是可解析的 JSON：${input.parseError}。
必须只输出完整、合法的 JSON 对象：不要解释、不要代码块、不要省略字段，字符串中的引号必须转义。`,
        timeoutMs: this.deps.config.agent.timeoutSeconds * 1000,
        transcriptPath: join(input.input.dir, 'business-review-repair.jsonl'),
        signal: input.input.signal,
      })
    } catch (error) {
      const detail = `业务验收补充未取得结论：${errorMessage(error)}`
      this.recordBusinessReviewError({
        ...input.input,
        detail,
        kind: failureKindOf(detail),
        blocking: [detail],
      })
      return { ok: false, result: this.businessReviewBlock(detail, input.verification) }
    } finally {
      this.deps.charge(input.input.reqId, repairStarted)
    }
    if (repairRun.status !== 'completed') {
      const detail = `业务验收补充未取得结论：${repairRun.reason}`
      this.recordBusinessReviewError({
        ...input.input,
        detail,
        kind: failureKindOf(detail),
        blocking: [detail],
      })
      return { ok: false, result: this.businessReviewBlock(detail, input.verification) }
    }
    try {
      return { ok: true, review: parseBusinessReview(repairRun.text), run: repairRun }
    } catch (error) {
      const detail = `业务验收材料畸形：${errorMessage(error)}`
      this.recordBusinessReviewError({
        ...input.input,
        detail,
        kind: 'insufficient_evidence',
        blocking: [detail],
      })
      return {
        ok: false,
        result: this.businessReviewBlock(detail, input.verification, 'insufficient_evidence'),
      }
    }
  }

  private businessReviewBlock(
    detail: string,
    verification: VerificationRecord,
    kind = failureKindOf(detail),
  ): {
    ok: false
    result: {
      state: 'block'
      detail: string
      blocking: string[]
      verification: VerificationRecord
      failureKind: string
      repairRecommended: boolean
    }
  } {
    return {
      ok: false,
      result: {
        state: 'block',
        detail,
        blocking: [detail],
        verification,
        failureKind: kind,
        repairRecommended: false,
      },
    }
  }

  async runLegacyBusinessReview(input: {
    reqId: string
    requirement: Requirement
    analysis: RequirementAnalysis
    plan: TaskPlan
    verificationPlan: VerificationPlan
    candidate: CandidateFile
    session: AgentSession
    dir: string
    signal: AbortSignal
    runs: readonly VerificationCheckRecord[]
    verification: VerificationRecord
    attemptId: string
  }): Promise<
    | {
        ok: true
        review: BusinessReview
        businessRun: Awaited<ReturnType<AgentSession['send']>>
        issues: readonly string[]
      }
    | {
        ok: false
        result: {
          state: 'block'
          detail: string
          blocking: string[]
          verification: VerificationRecord
          failureKind?: string
          repairRecommended?: boolean
        }
      }
  > {
    const { runs, verification } = input
    const bounded = boundedBusinessReviewPrompt({
      requirement: input.requirement,
      analysis: input.analysis,
      plan: input.plan,
      verificationPlan: input.verificationPlan,
      candidateSha256: input.candidate.candidateSha256,
      evidenceTool: VERIFICATION_EVIDENCE_TOOL,
      commands: runs.map((item) => ({
        label: item.label,
        argv: item.argv,
        exitCode: item.exitCode,
        output: item.output,
        logPath: item.logPath,
        logSha256: item.logSha256,
        candidateSha256: input.candidate.candidateSha256,
        attemptId: input.attemptId,
      })),
    })
    if (!bounded.ok) {
      const detail = `业务验收未取得结论（上下文超限，context_overflow）：输入 ${bounded.chars} 字符超过上下文预算 ${BUSINESS_REVIEW_PROMPT_BUDGET_CHARS}；未发送给模型`
      const kind = 'test_error'
      this.recordBusinessReviewError({
        ...input,
        verification,
        detail,
        kind,
        blocking: [detail],
      })
      return this.businessReviewBlock(detail, verification, kind)
    }
    const businessStarted = Date.now()
    const basePrompt = bounded.prompt
    const first = await this.sendBusinessReviewTurn({
      input,
      basePrompt,
      chargeFrom: businessStarted,
      transcript: 'business-review.jsonl',
    })
    if (!first.ok) return first.result
    let businessRun = first.run
    let review: BusinessReview
    try {
      review = parseBusinessReview(businessRun.text)
    } catch (error) {
      const repaired = await this.repairBusinessReviewJson({
        input,
        basePrompt,
        verification,
        parseError: errorMessage(error),
      })
      if (!repaired.ok) return repaired.result
      review = repaired.review
      businessRun = repaired.run
    }
    const checkRuns = runs.map((run) => ({
      label: run.label,
      output: run.output,
      exitCode: run.exitCode,
    }))
    let issues = this.validateReview(input, review, checkRuns)
    if (review.verdict === 'pass' && issues.length > 0) {
      const retried = await this.retryBusinessReview({
        input,
        basePrompt,
        verification,
        issues,
        checkRuns,
      })
      if (!retried.ok) return retried.result
      review = retried.review
      businessRun = retried.run
      issues = retried.issues
    }
    return { ok: true, review, businessRun, issues }
  }

  private validateReview(
    input: LegacyBusinessReviewInput,
    review: BusinessReview,
    runs: readonly {
      readonly label: string
      readonly output: string
      readonly exitCode: number | null
    }[],
  ): string[] {
    return validateBusinessReview({
      scenarios: input.analysis.scenarios,
      acceptanceCriteria: input.analysis.acceptanceCriteria,
      businessRules: input.analysis.businessRules,
      exceptions: input.analysis.exceptions,
      businessPoints: input.analysis.businessPoints,
      acceptanceItems: input.analysis.acceptanceItems,
      review,
      runs,
    })
  }

  private async retryBusinessReview(input: {
    readonly input: LegacyBusinessReviewInput
    readonly basePrompt: string
    readonly verification: VerificationRecord
    readonly issues: readonly string[]
    readonly checkRuns: readonly {
      readonly label: string
      readonly output: string
      readonly exitCode: number | null
    }[]
  }): Promise<
    | {
        readonly ok: true
        readonly review: BusinessReview
        readonly run: AgentRunResult
        readonly issues: string[]
      }
    | {
        readonly ok: false
        readonly result: {
          ok: false
          result: {
            state: 'block'
            detail: string
            blocking: string[]
            verification: VerificationRecord
            failureKind?: string
          }
        }
      }
  > {
    const retryStarted = Date.now()
    let retryRun: AgentRunResult
    try {
      retryRun = await input.input.session.send({
        prompt: `${input.basePrompt}

上一次终审未通过校验，必须补齐以下条目后重新输出完整 JSON（不要只输出差异）：
${input.issues.map((issue) => `- ${issue}`).join('\n')}`,
        timeoutMs: this.deps.config.agent.timeoutSeconds * 1000,
        transcriptPath: join(input.input.dir, 'business-review-retry.jsonl'),
        signal: input.input.signal,
      })
    } catch (error) {
      const detail = `业务验收补充未取得结论：${errorMessage(error)}`
      this.recordBusinessReviewError({
        ...input.input,
        detail,
        kind: failureKindOf(detail),
        blocking: [detail],
      })
      return { ok: false, result: this.businessReviewBlock(detail, input.verification) }
    } finally {
      this.deps.charge(input.input.reqId, retryStarted)
    }
    if (retryRun.status !== 'completed') {
      const detail = `业务验收补充未取得结论：${retryRun.reason}`
      this.recordBusinessReviewError({
        ...input.input,
        detail,
        kind: failureKindOf(detail),
        blocking: [detail],
      })
      return { ok: false, result: this.businessReviewBlock(detail, input.verification) }
    }
    try {
      const review = parseBusinessReview(retryRun.text)
      return {
        ok: true,
        review,
        run: retryRun,
        issues: this.validateReview(input.input, review, input.checkRuns),
      }
    } catch (error) {
      const detail = `业务验收材料畸形：${errorMessage(error)}`
      this.recordBusinessReviewError({
        ...input.input,
        detail,
        kind: 'insufficient_evidence',
        blocking: [detail],
      })
      return {
        ok: false,
        result: this.businessReviewBlock(detail, input.verification, 'insufficient_evidence'),
      }
    }
  }

  private recordBusinessReviewError(input: {
    reqId: string
    plan: TaskPlan
    candidate: CandidateFile
    dir: string
    attemptId: string
    verification: VerificationRecord
    detail: string
    kind: string
    blocking: readonly string[]
  }): void {
    const report = {
      kind: 'business-review-error',
      reqId: input.reqId,
      planVersion: input.plan.planVersion,
      candidateSha256: input.candidate.candidateSha256,
      verificationSha256: input.verification.reportSha256,
      attemptId: input.attemptId,
      failureKind: input.kind,
      detail: input.detail,
      blocking: input.blocking,
      at: this.deps.now(),
    }
    writeFileSync(
      join(input.dir, 'business-review-error.json'),
      `${JSON.stringify(report, null, 2)}\n`,
      'utf8',
    )
    this.deps.repo.recordFailureRound(input.reqId, {
      roundId: `business-review-${input.plan.planVersion}-${input.candidate.candidateSha256.slice(0, 12)}-a${input.attemptId}`,
      stage: FAILURE_BUSINESS_REVIEW,
      summary: input.detail.slice(0, 1000),
      occurredAt: this.deps.now(),
    })
  }

  private recordLegacyBusinessReview(input: {
    reqId: string
    plan: TaskPlan
    candidate: CandidateFile
    verification: VerificationRecord
    attemptId: string
    review: BusinessReview
    businessRun: Awaited<ReturnType<AgentSession['send']>>
    issues: readonly string[]
    runs: readonly VerificationCheckRecord[]
  }): {
    state: 'pass' | 'block'
    detail: string
    blocking: string[]
    verification: VerificationRecord
    failureKind?: string
    repairRecommended?: boolean
  } {
    const { issues, verification, review, businessRun, runs } = input
    const businessVerdict: 'pass' | 'block' =
      review.verdict === 'pass' && issues.length === 0 ? 'pass' : 'block'
    const businessBlocking = blockingOf(businessVerdict, issues, review.blocking)
    const businessReport = {
      kind: 'business-review',
      attribution: review.attribution,
      reqId: input.reqId,
      planVersion: input.plan.planVersion,
      requirementVersion: input.plan.requirementVersion,
      candidateSha256: input.candidate.candidateSha256,
      verificationSha256: verification.reportSha256,
      verdict: businessVerdict,
      summary: review.summary,
      findings: review.findings,
      blocking: [...businessBlocking],
      scenarios: review.scenarios,
      acceptance: review.acceptance,
      businessRules: review.businessRules,
      exceptions: review.exceptions,
      sessionId: businessRun.sessionId,
      evidenceReferences: runs.map((run) => ({
        commandId: run.label,
        exitCode: run.exitCode,
        logPath: run.logPath,
        logSha256: run.logSha256,
        candidateSha256: input.candidate.candidateSha256,
        attemptId: input.attemptId,
      })),
      at: this.deps.now(),
    }
    const businessJson = `${JSON.stringify(businessReport, null, 2)}\n`
    const businessPath = join(verification.evidenceDir, 'business-review.json')
    writeFileSync(businessPath, businessJson, 'utf8')
    this.deps.repo.recordBusinessReview({
      requirementId: input.reqId,
      planVersion: input.plan.planVersion,
      candidateSha256: input.candidate.candidateSha256,
      requirementVersion: input.plan.requirementVersion,
      verificationSha256: verification.reportSha256,
      verdict: businessVerdict,
      reportJson: businessJson,
      reportPath: businessPath,
      reportSha256: sha256OfText(businessJson),
      sessionId: businessRun.sessionId,
      reviewedAt: this.deps.now(),
    })
    if (businessVerdict === 'block') {
      const reason = businessBlocking.join('；')
      this.deps.repo.recordFailureRound(input.reqId, {
        roundId: `business-review-${input.plan.planVersion}-${input.candidate.candidateSha256.slice(0, 12)}`,
        stage: FAILURE_BUSINESS_REVIEW,
        summary: `业务验收阻断：${reason}`.slice(0, 1000),
        occurredAt: this.deps.now(),
      })
      const attribution = review.attribution
      return {
        state: 'block',
        detail: `业务验收阻断：${reason}；证据 ${businessPath}`,
        blocking: [...businessBlocking],
        verification,
        failureKind: attribution?.kind ?? 'undetermined',
        repairRecommended: review.verdict === 'block' && attribution?.requiresCodeChange === true,
      }
    }
    return {
      state: 'pass',
      detail: `候选 ${input.candidate.candidateSha256.slice(0, 16)}… 通过独立测试与业务验收（${runs.length} 条命令）`,
      blocking: [],
      verification,
      failureKind: '',
      repairRecommended: false,
    }
  }

  private failureClosureGate(input: {
    reqId: string
    verificationPlan: VerificationPlan
    commands: readonly VerificationCheckRecord[]
    verdict: 'pass' | 'block'
    classification: ReturnType<LegacyVerification['legacyConclusion']>['classification']
  }): {
    verdict: 'pass' | 'block'
    classification: ReturnType<LegacyVerification['legacyConclusion']>['classification']
    issue: string | null
  } {
    if (input.verdict !== 'pass') {
      return { verdict: input.verdict, classification: input.classification, issue: null }
    }
    let open: ReturnType<typeof unclosedVerificationFailures>
    try {
      open = unclosedVerificationFailures({
        attempts: this.deps.repo.verificationAttempts(input.reqId),
        plan: input.verificationPlan,
        commands: input.commands,
      })
    } catch {
      const issue = '历史验证记录无法核对，请恢复记录后再验证'
      return {
        verdict: 'block',
        classification: classifyVerificationFailure({
          blocking: [issue],
          commandRuns: input.commands,
        }),
        issue,
      }
    }
    if (open.length === 0) {
      return { verdict: 'pass', classification: input.classification, issue: null }
    }
    const issue = unclosedFailureMessage(open)
    return {
      verdict: 'block',
      classification: classifyVerificationFailure({
        blocking: [issue],
        commandRuns: input.commands,
      }),
      issue,
    }
  }

  private legacyConclusion(input: {
    result: VerificationResult
    blocking: readonly string[]
    integrityIssues: readonly string[]
    controlIssues: readonly string[]
  }): {
    verdict: 'pass' | 'block'
    classification: ReturnType<typeof classifyVerificationFailure> | null
  } {
    const outcome = decideVerificationOutcome({
      reportedPassed: input.result.verdict === 'passed',
      blocking: input.result.failures,
      integrityIssues: input.integrityIssues,
      controlIssues: input.controlIssues,
    })
    if (outcome.verdict === 'pass') return { verdict: 'pass', classification: null }
    return {
      verdict: 'block',
      classification: classifyVerificationFailure({
        blocking: input.blocking,
        commandRuns: input.result.scenarios.flatMap((scenario) => scenario.checks),
        failedScenarios: input.result.scenarios
          .filter((scenario) => scenario.status === 'fail')
          .map((scenario) => scenario.scenario),
        integrityIssues: input.integrityIssues,
        controlIssues: input.controlIssues,
      }),
    }
  }

  private recordBlockedAttempt(input: {
    reqId: string
    plan: TaskPlan
    verificationPlan: VerificationPlan
    candidate: CandidateFile
    workspaceSha256: string
    dir: string
    attempt: { number: number; id: string; previousAttemptId: string }
    sessionId: string
    detail: string
    blocking: readonly string[]
    failureKind: string
    runs: readonly VerificationCheckRecord[]
  }): {
    state: 'block'
    detail: string
    blocking: string[]
    verification: VerificationRecord
    failureKind: string
    repairRecommended: false
  } {
    const canonical = {
      kind: 'verification',
      reqId: input.reqId,
      planVersion: input.plan.planVersion,
      requirementVersion: input.plan.requirementVersion,
      candidateSha256: input.candidate.candidateSha256,
      candidateVersion: input.candidate.candidateVersion,
      snapshotCommit: input.candidate.snapshotCommit,
      attemptId: input.attempt.id,
      attemptNumber: input.attempt.number,
      previousAttemptId: input.attempt.previousAttemptId,
      workspaceSha256: input.workspaceSha256,
      verificationPlan: input.verificationPlan,
      verdict: 'block',
      failureKind: input.failureKind,
      blocking: input.blocking,
      detail: input.detail,
      commands: input.runs.map((run) => ({
        label: run.label,
        argv: run.argv,
        category: run.category ?? 'acceptance',
        materialsSha256: run.materialsSha256,
        exitCode: run.exitCode,
        timedOut: run.timedOut,
        aborted: run.aborted,
        durationMs: run.durationMs,
        logPath: run.logPath,
        logSha256: run.logSha256,
        ...(run.reusedFrom === undefined
          ? {}
          : { reusedFrom: run.reusedFrom, originalDurationMs: run.originalDurationMs }),
      })),
      commandExecution: commandExecutionSummary(input.runs),
      sessionId: input.sessionId,
      at: this.deps.now(),
    }
    const reportJson = `${JSON.stringify(canonical, null, 2)}\n`
    const reportPath = join(input.dir, 'verification.json')
    writeFileSync(reportPath, reportJson, 'utf8')
    const verification: VerificationRecord = {
      requirementId: input.reqId,
      planVersion: input.plan.planVersion,
      candidateSha256: input.candidate.candidateSha256,
      requirementVersion: input.plan.requirementVersion,
      workspaceSha256: input.workspaceSha256,
      verdict: 'block',
      failureKind: input.failureKind,
      blocking: input.blocking,
      reportJson,
      reportPath,
      reportSha256: sha256OfText(reportJson),
      evidenceDir: input.dir,
      sessionId: input.sessionId,
      verifiedAt: this.deps.now(),
      attemptId: input.attempt.id,
      attemptNumber: input.attempt.number,
      previousAttemptId: input.attempt.previousAttemptId,
    }
    this.deps.repo.recordVerification(verification)
    this.deps.repo.recordFailureRound(input.reqId, {
      roundId: `verification-${input.plan.planVersion}-${input.candidate.candidateSha256.slice(0, 12)}-a${input.attempt.number}`,
      stage: FAILURE_VERIFICATION,
      summary: `验证未取得结论（${input.failureKind}）：${input.detail}`.slice(0, 1000),
      occurredAt: this.deps.now(),
    })
    return {
      state: 'block',
      detail: input.detail,
      blocking: [...input.blocking],
      verification,
      failureKind: input.failureKind,
      repairRecommended: false,
    }
  }

  private recordAgentVerification(input: {
    reqId: string
    plan: TaskPlan
    candidate: CandidateFile
    dir: string
    workspaceSha256: string
    verificationPlan: VerificationPlan
    result: VerificationResult
    checks: readonly VerificationCheckRecord[]
    integrityIssues: readonly string[]
    afterHead: string
    afterChanges: readonly string[]
    sessionId: string
    controls: readonly {
      label: string
      patch: string
      controlDir: string
      applied: boolean
      exitCode: number | null
      timedOut: boolean
      aborted: boolean
      durationMs: number
      output: string
      logPath: string
      logSha256: string
      issue: string
    }[]
    controlIssues: readonly string[]
    attempt: { number: number; id: string; previousAttemptId: string; dir: string }
  }): Promise<
    | {
        ok: true
        verification: VerificationRecord
        failureKind: ''
        repairRecommended: false
      }
    | {
        ok: false
        result: {
          state: 'block'
          detail: string
          blocking: string[]
          verification: VerificationRecord
          failureKind: string
          repairRecommended: boolean
        }
      }
  > {
    const { dir, workspaceSha256, result, integrityIssues, afterHead, afterChanges } = input
    const scenarios = result.scenarios.map((scenario) => ({
      scenario: scenario.scenario,
      status: scenario.status,
      evidence: scenario.evidence,
      commands: scenario.checks.map((check) => check.label),
    }))
    const blocking = [...result.failures, ...integrityIssues, ...input.controlIssues]
    const conclusion = this.legacyConclusion({
      result,
      blocking,
      integrityIssues,
      controlIssues: input.controlIssues,
    })
    const closed = this.failureClosureGate({
      reqId: input.reqId,
      verificationPlan: input.verificationPlan,
      commands: input.checks,
      verdict: conclusion.verdict,
      classification: conclusion.classification,
    })
    const verdict = closed.verdict
    const classification = closed.classification
    if (closed.issue !== null) blocking.push(closed.issue)
    const commands = input.checks.map((check) => ({
      label: check.label,
      argv: check.argv,
      category: check.category ?? 'acceptance',
      materialsSha256: check.materialsSha256,
      exitCode: check.exitCode,
      timedOut: check.timedOut,
      aborted: check.aborted,
      durationMs: check.durationMs,
      logPath: check.logPath,
      logSha256: check.logSha256,
      ...(check.reusedFrom === undefined
        ? {}
        : { reusedFrom: check.reusedFrom, originalDurationMs: check.originalDurationMs }),
    }))
    const kind = classification?.kind ?? 'undetermined'
    const failureGuidance = classification?.guidance ?? ''
    const repairRecommended = classification?.requiresCodeChange ?? false
    const canonical = {
      kind: 'verification',
      reqId: input.reqId,
      planVersion: input.plan.planVersion,
      requirementVersion: input.plan.requirementVersion,
      candidateSha256: input.candidate.candidateSha256,
      candidateVersion: input.candidate.candidateVersion,
      snapshotCommit: input.candidate.snapshotCommit,
      attemptNumber: input.attempt.number,
      previousAttemptId: input.attempt.previousAttemptId,
      workspaceSha256,
      verificationMaterialsSha256: verificationMaterialsDigest(join(input.dir, 'workspace')),
      verificationPlan: input.verificationPlan,
      businessPoints: [
        ...new Set(input.verificationPlan.scenarios.flatMap((scenario) => scenario.pointIds ?? [])),
      ],
      acceptanceItems: [
        ...new Set(
          input.verificationPlan.scenarios.flatMap((scenario) => scenario.acceptanceIds ?? []),
        ),
      ],
      environment: result.environment,
      verdict,
      ...(classification
        ? {
            failureKind: classification.kind,
            failureReasons: classification.reasons,
            failureGuidance: classification.guidance,
          }
        : {}),
      summary: result.summary,
      findings: [],
      blocking,
      scenarios,
      commands,
      commandExecution: commandExecutionSummary(input.checks),
      checksByCategory: Object.fromEntries(
        ['acceptance', 'regression', 'integration', 'artifact'].map((category) => [
          category,
          commands.filter((command) => command.category === category).length,
        ]),
      ),
      controls: input.controls,
      candidateIntegrity: {
        head: afterHead,
        changes: afterChanges,
        allowedPaths: [VERIFICATION_MATERIAL_DIR],
      },
      sessionId: input.sessionId,
      at: this.deps.now(),
    }
    const reportJson = `${JSON.stringify(canonical, null, 2)}\n`
    const verificationPath = join(dir, 'verification.json')
    writeFileSync(verificationPath, reportJson, 'utf8')
    const verification: VerificationRecord = {
      requirementId: input.reqId,
      planVersion: input.plan.planVersion,
      candidateSha256: input.candidate.candidateSha256,
      requirementVersion: input.plan.requirementVersion,
      workspaceSha256,
      verdict,
      failureKind: classification?.kind ?? '',
      blocking,
      reportJson,
      reportPath: verificationPath,
      reportSha256: sha256OfText(reportJson),
      evidenceDir: dir,
      sessionId: input.sessionId,
      verifiedAt: this.deps.now(),
      attemptId: input.attempt.id,
      attemptNumber: input.attempt.number,
      previousAttemptId: input.attempt.previousAttemptId,
    }
    this.deps.repo.recordVerification(verification)
    if (verdict === 'block') {
      const blockingText = blocking.join('；')
      if (repairRecommended) {
        this.deps.repo.recordFailureRound(input.reqId, {
          roundId: `verification-${input.plan.planVersion}-${input.candidate.candidateSha256.slice(0, 12)}-a${input.attempt.number}`,
          stage: FAILURE_VERIFICATION,
          summary: `独立测试阻断（${kind}）：${blockingText}`.slice(0, 1000),
          occurredAt: this.deps.now(),
        })
      }
      return Promise.resolve({
        ok: false,
        result: {
          state: 'block',
          detail: `独立测试阻断（${kind}）：${blockingText}；${failureGuidance}；证据 ${verificationPath}`,
          blocking,
          verification,
          failureKind: kind,
          repairRecommended,
        },
      })
    }
    return Promise.resolve({ ok: true, verification, failureKind: '', repairRecommended: false })
  }

  private recordVerificationPlanChange(input: {
    dir: string
    attempt: { number: number }
    plan: VerificationPlan
  }): {
    state: 'block'
    detail: string
    blocking: string[]
    verification: null
    failureKind: string
  } | null {
    if (input.attempt.number <= 1) return null
    const previousDir = join(dirname(input.dir), `attempt-${input.attempt.number - 1}`)
    const previousPath = join(previousDir, 'verification-plan.json')
    const block = (detail: string) => ({
      state: 'block' as const,
      detail,
      blocking: [detail],
      verification: null,
      failureKind: 'test_error',
    })
    if (!existsSync(previousPath)) {
      if (!existsSync(join(previousDir, 'verification-execution.jsonl'))) return null
      return block(
        '上一轮验证计划缺失，无法确认本次变更是否保留必要业务断言与覆盖；补证：恢复上一轮 verification-plan.json 后重试，或重新开始新的验证尝试',
      )
    }
    let previous: VerificationPlan
    try {
      previous = parseRequirementVerificationPlan(readFileSync(previousPath, 'utf8'))
    } catch {
      return block(
        '上一轮验证计划无法解析，无法确认本次变更是否保留必要业务断言与覆盖；补证：修复上一轮 verification-plan.json 后重试',
      )
    }
    const change = verificationPlanChange(previous, input.plan)
    if (change === null) return null
    const reason = input.plan.changeReason ?? ''
    writeFileSync(
      join(input.dir, 'verification-plan-change.json'),
      `${JSON.stringify({ ...change, changeReason: reason }, null, 2)}\n`,
      'utf8',
    )
    if (reason === '') {
      return block(
        `验证计划在同候选重验中发生变化（移除检查：${change.removedChecks.join('、') || '无'}；变更检查：${change.changedChecks.join('、') || '无'}），但方案未提供 change_reason；请在测试方案顶层补充 change_reason（变更依据与新旧覆盖对照）后重试`,
      )
    }
    const shrunk = [
      ...change.removedRequiredScenarios.map((item) => `必需场景：${item}`),
      ...change.removedPointIds.map((item) => `业务点：${item}`),
      ...change.removedAcceptanceIds.map((item) => `验收项：${item}`),
    ]
    if (shrunk.length === 0) return null
    const detail = `验证计划变更缩水了原需求覆盖：${shrunk.join('、')}；同一候选不得放宽验收要求`
    return block(detail)
  }

  private async prepareLegacyVerificationWorkspace(input: LegacyVerifyInput): Promise<
    | {
        ok: true
        dir: string
        workspace: string
        workspaceSha256: string
        workspaceHead: string
        attempt: { number: number; id: string; previousAttemptId: string; dir: string }
      }
    | {
        ok: false
        result: { state: 'block'; detail: string; blocking: string[]; verification: null }
      }
  > {
    const attempt = this.deps.repo.nextVerificationAttempt(
      input.reqId,
      input.plan.planVersion,
      input.candidate.candidateSha256,
    )
    const dir = verificationAttemptDir(this.deps.config, {
      reqId: input.reqId,
      planVersion: input.plan.planVersion,
      candidateSha256: input.candidate.candidateSha256,
      attemptNumber: attempt.attemptNumber,
    })
    const workspace = join(dir, 'workspace')
    mkdirSync(dir, { recursive: true })
    const attemptId = `verification-v${input.plan.planVersion}-${input.candidate.candidateSha256.slice(0, 12)}-a${attempt.attemptNumber}`
    this.deps.repo.verifications.beginPreparation({
      attemptId,
      reqId: input.reqId,
      planVersion: input.plan.planVersion,
      candidateSha256: input.candidate.candidateSha256,
      attemptNumber: attempt.attemptNumber,
      requirementVersion: input.plan.requirementVersion,
      requestId: input.requestId ?? '',
      sessionId: input.verification.sessionId,
      evidenceDir: dir,
      startedAt: this.deps.now(),
    })
    rmSync(workspace, { recursive: true, force: true })
    // 否则重试验证会永久卡在“丢失但已注册的工作区”。
    await runCommand(
      'git',
      ['worktree', 'remove', '--force', workspace],
      input.devWorkspace,
      30_000,
    )
    await runCommand('git', ['worktree', 'prune'], input.devWorkspace, 30_000)
    const added = await runCommand(
      'git',
      ['worktree', 'add', '--detach', workspace, input.candidate.snapshotCommit],
      input.devWorkspace,
      60_000,
    )
    if (added.code !== 0) {
      const detail = `无法从研发现场创建独立测试工作区：${added.stderr.trim() || added.stdout.trim()}`
      this.failPreparation({ attemptId, dir, detail, label: '独立测试工作区创建失败' })
      return {
        ok: false,
        result: {
          state: 'block',
          detail,
          blocking: ['独立测试工作区创建失败'],
          verification: null,
        },
      }
    }
    linkDependencyLayout(this.deps.config.projectPath, workspace)
    const applied = await runCommand(
      'git',
      ['apply', '--binary', input.candidate.diffPath],
      workspace,
      60_000,
    )
    if (applied.code !== 0) {
      const detail = `候选 diff 无法应用到独立测试工作区：${applied.stderr.trim() || applied.stdout.trim()}`
      this.failPreparation({ attemptId, dir, detail, label: '候选 diff 无法应用' })
      return {
        ok: false,
        result: {
          state: 'block',
          detail,
          blocking: ['候选 diff 无法应用'],
          verification: null,
        },
      }
    }
    await runCommand('git', ['add', '-A'], workspace)
    await runCommand('git', ['commit', '-qm', 'forgeloop: verification candidate'], workspace)
    const [prepareCommand, ...prepareArgs] = this.deps.config.worktreePrepareCommand
    if (prepareCommand !== undefined) {
      const prepare = await runCommand(
        prepareCommand,
        prepareArgs,
        workspace,
        this.deps.config.formalTestTimeoutSeconds * 1000,
      )
      if (prepare.code !== 0) {
        const detail = `测试工作区准备命令失败（退出码 ${prepare.code}）`
        this.failPreparation({ attemptId, dir, detail, label: '测试工作区准备命令失败' })
        return {
          ok: false,
          result: {
            state: 'block',
            detail,
            blocking: [detail],
            verification: null,
          },
        }
      }
      await runCommand('git', ['reset', '--hard', 'HEAD'], workspace)
      await runCommand('git', ['clean', '-fd'], workspace)
    }
    const workspaceSha256 = (await requireGit(workspace, ['rev-parse', 'HEAD^{tree}'])).trim()
    const workspaceHead = (await requireGit(workspace, ['rev-parse', 'HEAD'])).trim()
    const diff = readFileSync(input.candidate.diffPath, 'utf8')
    writeFileSync(join(dir, 'candidate.diff'), diff, 'utf8')
    writeFileSync(
      join(dir, 'candidate.json'),
      `${JSON.stringify(
        {
          reqId: input.reqId,
          planVersion: input.plan.planVersion,
          requirementVersion: input.plan.requirementVersion,
          candidateSha256: input.candidate.candidateSha256,
          candidateVersion: input.candidate.candidateVersion,
          baselineCommit: input.candidate.baselineCommit,
          snapshotCommit: input.candidate.snapshotCommit,
          workspaceSha256,
          at: this.deps.now(),
        },
        null,
        2,
      )}\n`,
      'utf8',
    )
    this.deps.repo.verifications.updatePreparation(attemptId, {
      state: 'prepared',
      updatedAt: this.deps.now(),
    })
    return {
      ok: true,
      dir,
      workspace,
      workspaceSha256,
      workspaceHead,
      attempt: {
        number: attempt.attemptNumber,
        id: `verification-v${input.plan.planVersion}-${input.candidate.candidateSha256.slice(0, 12)}-a${attempt.attemptNumber}`,
        previousAttemptId: attempt.previousAttemptId,
        dir,
      },
    }
  }

  private failPreparation(input: {
    attemptId: string
    dir: string
    detail: string
    label: string
  }): void {
    const logPath = join(input.dir, 'workspace-prepare.log')
    writeFileSync(logPath, `${input.detail}\n`, 'utf8')
    this.deps.repo.verifications.updatePreparation(input.attemptId, {
      state: 'failed',
      detail: input.detail,
      firstFailurePath: logPath,
      firstFailureLabel: input.label,
      updatedAt: this.deps.now(),
    })
  }

  private async candidateIntegrity(
    workspace: string,
    workspaceHead: string,
    recorded: VerificationCheckSnapshot,
  ): Promise<{ issues: string[]; head: string; changes: string[] }> {
    const head = (await requireGit(workspace, ['rev-parse', 'HEAD'])).trim()
    const issues = [...recorded.integrityIssues]
    const changes = await workspaceChanges(workspace)
    const facts = candidateIntegrityFacts({
      expectedHead: workspaceHead,
      actualHead: head,
      changes,
      allowedPrefix: VERIFICATION_MATERIAL_DIR,
    })
    if (facts.headChanged) {
      const issue = '验证期间候选提交发生变化'
      if (!issues.includes(issue)) issues.push(issue)
    }
    if (facts.outside.length > 0) {
      const issue = `测试命令修改了固定候选：${facts.outside.join('、')}`
      if (!issues.includes(issue)) issues.push(issue)
    }
    return { issues, head, changes }
  }

  private previousVerificationIssues(
    reqId: string,
    plan: TaskPlan,
    candidate: { readonly candidateSha256: string },
  ): string[] {
    let attempts: Array<{ blocking?: readonly string[]; reportJson?: string }>
    try {
      attempts = this.deps.repo.verificationAttemptsForCandidate(
        reqId,
        plan.planVersion,
        candidate.candidateSha256,
      )
    } catch {
      return []
    }
    const latest = attempts[attempts.length - 1]
    if (!latest) return []
    return [
      ...[...(latest.blocking ?? [])].slice(0, 8),
      ...this.previousFailureEvidence(latest.reportJson ?? ''),
    ].slice(0, 14)
  }

  private previousFailureEvidence(reportJson: string): string[] {
    let report: Record<string, unknown>
    try {
      report = parseJsonObject(reportJson)
    } catch {
      return []
    }
    const evidence: string[] = []
    const guidance =
      typeof report['failureGuidance'] === 'string' ? report['failureGuidance'].trim() : ''
    if (guidance !== '') evidence.push(`上一次失败指引：${guidance.slice(0, 200)}`)
    const scenarios = Array.isArray(report['scenarios']) ? report['scenarios'] : []
    for (const raw of scenarios.slice(0, 4)) {
      const scenario = asRecord(raw)
      const output = scenario?.['evidence']
      const text = typeof output === 'string' ? output.trim() : ''
      if (text !== '') evidence.push(`上一次命令输出：${text.slice(0, 200)}`)
    }
    return evidence
  }

  private async ensureCommandsExecuted(input: {
    sessionId: string
    attemptId: string
    reqId: string
    dir: string
    plan: VerificationPlan
    token: string
    session: VerificationSession
    signal: AbortSignal
    events: readonly Record<string, unknown>[]
  }): Promise<{ ok: true } | { ok: false; detail: string }> {
    const planned = input.plan.scenarios.flatMap((scenario) => scenario.checks ?? [])
    const before = this.deps.checks.snapshot(input.reqId, input.token)
    const executed = new Set((before?.runs ?? []).map((item) => item.label))
    const activity = describeVerificationToolActivity(
      summarizeVerificationToolCalls(input.events, VERIFICATION_CHECK_TOOL),
      [...executed],
      VERIFICATION_CHECK_TOOL,
    )
    const missing = planned
      .filter((check) => !executed.has(check.label))
      .map((check) => check.label)
    if (missing.length === 0) return { ok: true }
    const retry = await input.session.send({
      prompt: [
        '你还没有用测试工具执行下列命令，因此不能给出结论：',
        `逐条调用 ${VERIFICATION_CHECK_TOOL}，每次使用下列一组完整参数：`,
        ...missing.map((label) =>
          JSON.stringify({
            req_id: input.reqId,
            session_id: input.sessionId,
            attempt_id: input.attemptId,
            label,
          }),
        ),
        ...(before?.rejections ? [`本轮工具拒绝：${before.rejections.join('、')}`] : []),
        `本轮工具活动：${activity}`,
        '',
        '请逐条调用测试工具执行它们（不要新写命令、不要只描述结果），执行完再给出结论。',
      ].join('\n'),
      timeoutMs: this.deps.config.agent.timeoutSeconds * 1000,
      transcriptPath: join(input.dir, 'verification-execution-retry.jsonl'),
      signal: input.signal,
    })
    if (retry.status !== 'completed') {
      return { ok: false, detail: `测试命令补充执行未完成：${retry.reason}；${activity}` }
    }
    return { ok: true }
  }

  private preJudgeBlock(
    snapshot: VerificationCheckSnapshot,
    plan: VerificationPlan,
    toolActivity: string,
    agentNote: string,
  ): { state: 'block'; detail: string; blocking: string[] } | null {
    const byLabel = new Map(snapshot.runs.map((run) => [run.label, run]))
    const missing = plan.scenarios
      .flatMap((scenario) => scenario.checks ?? [])
      .filter((check) => !byLabel.has(check.label))
      .map((check) => check.label)
    if (missing.length > 0) {
      const refused = snapshot.rejections ? `本轮工具拒绝：${snapshot.rejections.join('、')}；` : ''
      const note = agentNote === '' ? '' : `；测试 Agent 结论：${agentNote}`
      const detail = `${refused}测试 Agent 没有通过工具执行方案中的命令：${missing.join('、')}；${toolActivity}${note}`
      return { state: 'block', detail, blocking: [detail] }
    }
    if (snapshot.runs.some((run) => run.aborted)) {
      return {
        state: 'block',
        detail: '独立测试命令被停止；测试工作区可丢弃，可重新验证',
        blocking: ['独立测试命令被停止'],
      }
    }
    return null
  }

  private async runSensitivityControls(input: {
    reqId: string
    workspace: string
    token: string
    plan: VerificationPlan
    caller: { sessionId: string; attemptId: string }
  }): Promise<
    | { ok: true; outcome: Awaited<ReturnType<VerificationCheckRegistry['executeControls']>> }
    | { ok: false; detail: string }
  > {
    const controlsPath = join(input.workspace, CONTROLS_FILE)
    let controls: ReturnType<typeof parseVerificationControls>
    try {
      controls = existsSync(controlsPath)
        ? parseVerificationControls(readFileSync(controlsPath, 'utf8'))
        : []
    } catch (error) {
      return { ok: false, detail: errorMessage(error) }
    }
    const outcome = await this.deps.checks.executeControls(input.reqId, input.token, {
      commands: input.plan.scenarios.flatMap((scenario) => scenario.checks ?? []),
      controls,
      caller: input.caller,
    })
    return { ok: true, outcome }
  }

  private async prepareVerificationPlan(input: {
    reqId: string
    analysis: RequirementAnalysis
    plan: VerificationPlan
    taskPlan: TaskPlan
    candidateSha256: string
    workspace: string
    dir: string
    session: AgentSession
    signal: AbortSignal
  }): Promise<{ ok: true; plan: VerificationPlan } | { ok: false; detail: string }> {
    const priorFailures = this.previousVerificationIssues(input.reqId, input.taskPlan, {
      candidateSha256: input.candidateSha256,
    })
    const priorText =
      priorFailures.length > 0
        ? `同一候选上一次测试执行未通过：\n${priorFailures.map((item) => `- ${item}`).join('\n')}\n\n`
        : ''
    const basePrompt = verificationPreparationPrompt({
      reqId: input.reqId,
      candidateSha256: input.candidateSha256,
      plan: input.plan,
      interfaceFacts: this.publicInterfaceFacts(input.workspace),
      previousIssues: priorFailures,
      engineeringCheck: this.deps.config.devPrecheckCommand,
    })
    let previousIssues = ''
    const failures: string[] = []
    for (let turn = 1; turn <= PREPARATION_TURNS; turn += 1) {
      const started = Date.now()
      let run: Awaited<ReturnType<AgentSession['send']>>
      try {
        run = await input.session.send({
          prompt:
            turn === 1
              ? basePrompt
              : `${priorText}上一次测试执行准备未通过校验：\n${previousIssues}\n\n请只输出修正后的完整 JSON：` +
                `每个 required 场景至少一条 category=acceptance 且 expect_failure=false 的检查；` +
                `引用 acceptance_ids 的必过场景必须自带该正向检查；每个 required 场景至少一条 ` +
                `expect_failure=true 的真实错误对照；场景原文不得改写。只输出 JSON。`,
          timeoutMs: this.deps.config.agent.timeoutSeconds * 1000,
          transcriptPath: join(
            input.dir,
            turn === 1 ? 'verification-prep.jsonl' : `verification-prep-repair-${turn - 1}.jsonl`,
          ),
          signal: input.signal,
        })
      } catch (error) {
        return { ok: false, detail: `测试执行准备未完成：${errorMessage(error)}` }
      } finally {
        this.deps.charge(input.reqId, started)
      }
      if (run.status !== 'completed') {
        return { ok: false, detail: `测试执行准备未完成：${run.reason}` }
      }
      try {
        const plan = parseVerificationCheckPreparation(run.text, input.plan)
        const issues = validateRequirementVerificationPlan(input.analysis, plan)
        const engineeringIssue = engineeringCheckIssue(plan, this.deps.config.devPrecheckCommand)
        if (engineeringIssue !== null) issues.push(engineeringIssue)
        if (issues.length === 0) {
          writeFileSync(
            join(input.dir, 'verification-plan.json'),
            `${JSON.stringify(plan, null, 2)}\n`,
          )
          return { ok: true, plan }
        }
        previousIssues = issues.join('；')
        failures.push(previousIssues)
      } catch (error) {
        previousIssues = `测试执行准备材料畸形：${errorMessage(error)}`
        failures.push(previousIssues)
      }
    }
    return { ok: false, detail: `测试执行准备未通过校验：${failures.join('；')}` }
  }

  private publicInterfaceFacts(workspace: string): string[] {
    const facts: string[] = []
    try {
      const pkg = parseJsonObject(readFileSync(join(workspace, 'package.json'), 'utf8'))
      const scripts = asRecord(pkg['scripts']) ?? {}
      for (const [name, command] of Object.entries(scripts)) {
        if (typeof command === 'string') facts.push(`script ${name}: ${command}`)
      }
      if (typeof pkg['bin'] === 'string') facts.push(`bin: ${pkg['bin']}`)
      else {
        for (const [name, path] of Object.entries(asRecord(pkg['bin']) ?? {})) {
          if (typeof path === 'string') facts.push(`bin ${name}: ${path}`)
        }
      }
      facts.push(
        ...readdirSync(workspace, { withFileTypes: true })
          .filter((entry) => !entry.name.startsWith('.') && entry.name !== 'node_modules')
          .map((entry) => `${entry.isDirectory() ? 'dir' : 'file'} ${entry.name}`)
          .slice(0, 30),
      )
    } catch {
      return facts
    }
    return facts
  }

  async verifyCandidate(input: LegacyVerifyInput): Promise<{
    state: 'pass' | 'block'
    detail: string
    blocking: string[]
    verification: VerificationRecord | null
    failureKind?: string
    repairRecommended?: boolean
  }> {
    const aligned = await alignVerificationSession({
      session: input.verification,
      candidateVersion: input.candidate.candidateVersion,
      open: () =>
        openVerificationSession({
          reqId: input.reqId,
          requirement: input.requirement,
          plan: input.plan,
          generation: `candidate-${input.candidate.candidateVersion}`,
          projectPath: this.deps.config.projectPath,
          openAgent: this.deps.openAgent,
        }),
    })
    if (!aligned.ok) {
      return {
        state: 'block',
        detail: aligned.detail,
        blocking: [aligned.detail],
        verification: null,
        failureKind: 'test_error',
        repairRecommended: false,
      }
    }
    const prepared = await this.prepareLegacyVerificationWorkspace(input)
    if (!prepared.ok) return prepared.result
    const { dir, workspace, workspaceSha256, workspaceHead, attempt } = prepared
    const verificationSession = input.verification
    let verificationPlan = verificationSession.plan
    if (needsExecutionPreparation(verificationPlan)) {
      const prep = await this.prepareVerificationPlan({
        reqId: input.reqId,
        analysis: input.analysis,
        plan: verificationPlan,
        taskPlan: input.plan,
        candidateSha256: input.candidate.candidateSha256,
        workspace,
        dir,
        session: verificationSession.session,
        signal: input.signal,
      })
      if (!prep.ok) {
        return this.recordBlockedAttempt({
          reqId: input.reqId,
          plan: input.plan,
          verificationPlan,
          candidate: input.candidate,
          workspaceSha256,
          dir,
          attempt,
          sessionId: verificationSession.sessionId,
          detail: prep.detail,
          blocking: [prep.detail],
          failureKind: failureKindOf(prep.detail),
          runs: [],
        })
      }
      verificationPlan = prep.plan
    } else {
      writeFileSync(
        join(dir, 'verification-plan.json'),
        `${JSON.stringify(verificationPlan, null, 2)}\n`,
        'utf8',
      )
    }
    const planChangeBlock = this.recordVerificationPlanChange({
      dir,
      attempt,
      plan: verificationPlan,
    })
    if (planChangeBlock !== null) return planChangeBlock
    const executed = await this.executeVerification({
      request: input,
      workspace,
      dir,
      plan: verificationPlan,
      session: verificationSession,
      attempt,
      workspaceHead,
    })
    if (!executed.ok) {
      return this.recordBlockedAttempt({
        reqId: input.reqId,
        plan: input.plan,
        verificationPlan,
        candidate: input.candidate,
        workspaceSha256,
        dir,
        attempt,
        sessionId: verificationSession.sessionId,
        detail: executed.detail,
        blocking: [executed.detail],
        failureKind: executed.failureKind,
        runs: executed.runs,
      })
    }
    const { snapshot, controlOutcome } = executed
    const recorded = snapshot
    const preJudge = this.preJudgeBlock(
      recorded,
      verificationPlan,
      executed.toolActivity,
      executed.agentNote,
    )
    if (preJudge) {
      return this.recordBlockedAttempt({
        reqId: input.reqId,
        plan: input.plan,
        verificationPlan,
        candidate: input.candidate,
        workspaceSha256,
        dir,
        attempt,
        sessionId: verificationSession.sessionId,
        detail: preJudge.detail,
        blocking: preJudge.blocking,
        failureKind: failureKindOf(preJudge.detail),
        runs: recorded.runs,
      })
    }
    const integrity = await this.candidateIntegrity(workspace, workspaceHead, recorded)
    const result = judgeVerificationResult({
      plan: verificationPlan,
      artifact: {
        requirementVersion: input.plan.requirementVersion,
        analysisVersion: input.analysis.analysisVersion,
        candidateSha256: input.candidate.candidateSha256,
        workspace,
      },
      checks: recorded.runs,
      environment: {
        platform: process.platform,
        nodeVersion: process.version,
        startedAt: recorded.startedAt,
      },
      finishedAt: this.deps.now(),
    })
    const controlCoverageIssues = validateControlCoverage({
      requiredScenarios: verificationPlan.scenarios
        .filter((scenario) => scenario.required)
        .map((scenario) => scenario.scenario),
      reportScenarios: result.scenarios.map((scenario) => ({
        scenario: scenario.scenario,
        status: scenario.status,
        commands: scenario.checks.map((check) => check.label),
      })),
      controls: controlOutcome.results,
      negativeLabels: result.scenarios
        .filter((scenario) => scenario.status === 'pass')
        .flatMap((scenario) => scenario.checks)
        .filter((check) => check.expectFailure === true)
        .map((check) => check.label),
    })
    const recordedVerification = await this.recordAgentVerification({
      reqId: input.reqId,
      plan: input.plan,
      candidate: input.candidate,
      dir,
      workspaceSha256,
      verificationPlan: verificationPlan,
      result,
      checks: recorded.runs,
      integrityIssues: integrity.issues,
      afterHead: integrity.head,
      afterChanges: integrity.changes,
      sessionId: verificationSession.sessionId,
      controls: controlOutcome.results,
      controlIssues: [...controlCoverageIssues, ...controlOutcome.issues],
      attempt,
    })
    if (!recordedVerification.ok) return recordedVerification.result
    const verification = recordedVerification.verification

    const reviewInput = {
      reqId: input.reqId,
      requirement: input.requirement,
      analysis: input.analysis,
      plan: input.plan,
      verificationPlan: verificationPlan,
      candidate: input.candidate,
      dir,
      signal: input.signal,
      runs: recorded.runs,
      verification,
      attemptId: attempt.id,
    }
    const business = await reviewWithRecovery({
      session: verificationSession,
      review: () =>
        this.deps.checks.withReviewEvidence(
          {
            reqId: input.reqId,
            sessionId: verificationSession.sessionId,
            signal: input.signal,
            records: recorded.runs,
          },
          () =>
            this.runLegacyBusinessReview({
              ...reviewInput,
              session: verificationSession.session,
            }),
        ),
      open: () =>
        openVerificationSession({
          reqId: input.reqId,
          requirement: input.requirement,
          plan: input.plan,
          generation: `candidate-${input.candidate.candidateVersion}-review-recovery`,
          projectPath: this.deps.config.projectPath,
          openAgent: this.deps.openAgent,
        }),
      isOverflow: (outcome) => !outcome.ok && outcome.result.failureKind === 'context_overflow',
      onUnavailable: (detail) => {
        const message = `业务验收未取得结论（上下文超限，context_overflow）：${detail}`
        return {
          ok: false,
          result: {
            state: 'block' as const,
            detail: message,
            blocking: [message],
            verification,
            failureKind: 'context_overflow',
            repairRecommended: false,
          },
        }
      },
    })
    if (!business.ok) return business.result
    const { review, businessRun, issues } = business
    return this.recordLegacyBusinessReview({
      reqId: input.reqId,
      attemptId: attempt.id,
      plan: input.plan,
      candidate: input.candidate,
      verification,
      review,
      businessRun,
      issues,
      runs: recorded.runs,
    })
  }

  private async executeVerification(context: {
    request: LegacyVerifyInput
    workspace: string
    dir: string
    plan: VerificationPlan
    session: LegacyVerificationSession
    attempt: { readonly id: string }
    workspaceHead: string
  }): Promise<LegacyExecutionOutcome> {
    const { request, workspace, dir, plan, session, attempt, workspaceHead } = context
    const handle = this.deps.checks.activate({
      reqId: request.reqId,
      candidateSha256: request.candidate.candidateSha256,
      workspace,
      dir,
      head: workspaceHead,
      plan,
      signal: request.signal,
      timeoutMs: this.deps.config.formalTestTimeoutSeconds * 1000,
      sessionId: session.sessionId,
      attemptId: attempt.id,
    })
    let snapshot: VerificationCheckSnapshot | null
    let controlOutcome: Awaited<ReturnType<VerificationCheckRegistry['executeControls']>>
    const activityEvents: Record<string, unknown>[] = []
    let agentNote = ''
    const executionStarted = Date.now()
    try {
      const run = await session.session.send({
        prompt: verificationExecutionPrompt({
          reqId: request.reqId,
          candidateSha256: request.candidate.candidateSha256,
          plan,
          sessionId: session.sessionId,
          attemptId: attempt.id,
          previousIssues: this.previousVerificationIssues(
            request.reqId,
            request.plan,
            request.candidate,
          ),
        }),
        timeoutMs: this.deps.config.agent.timeoutSeconds * 1000,
        transcriptPath: join(dir, 'verification-execution.jsonl'),
        signal: request.signal,
        onActivity: (events) => activityEvents.push(...events),
      })
      agentNote = agentNoteOf(run.text)
      if (run.status !== 'completed') {
        const detail = `测试执行未取得结论：${run.reason}`
        return {
          ok: false,
          detail,
          failureKind: failureKindOf(detail),
          runs: this.deps.checks.snapshot(request.reqId, handle.token)?.runs ?? [],
        }
      }
      const executedRetry = await this.ensureCommandsExecuted({
        sessionId: session.sessionId,
        attemptId: attempt.id,
        reqId: request.reqId,
        dir,
        plan,
        token: handle.token,
        session: session.session,
        signal: request.signal,
        events: activityEvents,
      })
      if (!executedRetry.ok) {
        return {
          ok: false,
          detail: executedRetry.detail,
          failureKind: failureKindOf(executedRetry.detail),
          runs: this.deps.checks.snapshot(request.reqId, handle.token)?.runs ?? [],
        }
      }
      const controlsResult = await this.runSensitivityControls({
        reqId: request.reqId,
        workspace,
        token: handle.token,
        plan,
        caller: { sessionId: session.sessionId, attemptId: attempt.id },
      })
      if (!controlsResult.ok) {
        const detail = `验证敏感性对照材料畸形：${controlsResult.detail}`
        return {
          ok: false,
          detail,
          failureKind: 'test_error',
          runs: this.deps.checks.snapshot(request.reqId, handle.token)?.runs ?? [],
        }
      }
      controlOutcome = controlsResult.outcome
    } catch (error) {
      const detail = `测试执行未取得结论：${errorMessage(error)}`
      return {
        ok: false,
        detail,
        failureKind: failureKindOf(detail),
        runs: this.deps.checks.snapshot(request.reqId, handle.token)?.runs ?? [],
      }
    } finally {
      this.deps.charge(request.reqId, executionStarted)
      snapshot = this.deps.checks.snapshot(request.reqId, handle.token)
      handle.release()
    }
    if (!snapshot) {
      return {
        ok: false,
        detail: '测试执行上下文在结论前丢失；无法核对命令结果',
        failureKind: 'undetermined',
        runs: [],
      }
    }
    if (!controlOutcome) {
      return {
        ok: false,
        detail: '验证敏感性对照上下文在结论前丢失；无法核对用例有效性',
        failureKind: 'undetermined',
        runs: snapshot.runs,
      }
    }
    return {
      ok: true,
      snapshot,
      controlOutcome,
      agentNote,
      toolActivity: describeVerificationToolActivity(
        summarizeVerificationToolCalls(activityEvents, VERIFICATION_CHECK_TOOL),
        snapshot.runs.map((run) => run.label),
        VERIFICATION_CHECK_TOOL,
      ),
    }
  }
}
