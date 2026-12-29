import { parseJsonObject } from '../domain/json.js'
import { asRecord } from '../domain/json.js'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ForgeLoopConfig } from '../config.js'
import { candidatesDir, evidenceDir, integrationDir, verificationDir } from '../config.js'
import type { Requirement, RequirementAnalysis } from '../domain/requirement.js'
import { inputKindOf, requirementTextOf } from '../domain/requirement.js'
import {
  candidateSelfVerification,
  changedPathsFromDiff,
  parseSelfVerificationReport,
  selfModeAllowedByDiff,
  type SelfVerificationReport,
} from '../domain/self-verification.js'
import type { PlannedTask, TaskPlan } from '../domain/task-plan.js'
import { executionOrder, findTask, planLimitSeconds } from '../domain/task-plan.js'
import {
  AWAITING_DEV_SESSION,
  CANCELLED,
  COMMITTED,
  DEVELOPING,
  VERIFYING,
  isTerminal,
  type TaskRunState,
} from '../domain/status.js'
import { attemptAllowed } from '../domain/limits.js'
import { commitBindingDecision } from '../domain/commit-binding.js'
import {
  FAILURE_FORMAL_TEST,
  FAILURE_PLANNING,
  FAILURE_USER_ACCEPTANCE,
  FAILURE_VERIFICATION,
} from '../domain/counting.js'
import { classifyFailure } from '../domain/failure-classification.js'
import { MAX_AUTO_RETRIES } from '../domain/auto-retry.js'

const MAX_REPAIR_ROUNDS = 3

function businessReviewStopped(state: string, detail: string): boolean {
  return (
    state === 'block' &&
    (detail.startsWith('业务验收未取得结论') || detail.startsWith('业务验收材料畸形'))
  )
}
import { RuleViolationError, errorMessage } from '../domain/errors.js'
import type { Repository } from '../records/repository.js'
import type { IssueStore } from '../records/issues.js'
import type { RequirementDevSessionRecord, VerificationAttemptRecord } from '../records/rows.js'
import type { AgentSession } from './agent-runner.js'
import type { ExecutionDev } from './execution-dev.js'
import type { VerificationPipeline } from './verification-pipeline.js'
import type {
  LegacyVerification,
  LegacyVerificationSession,
  LegacyVerifyInput,
} from './legacy-verification.js'
import type { OperationResult } from './operation-result.js'
import { changedFilesFromDiff, outsideActiveFiles } from '../domain/language.js'
import { outsideRequirementFiles, requirementFileScope } from '../domain/file-scope.js'
import { requirementTitle } from './board.js'
import type { AcquireDevSessionResult, DevSessionRegistry } from './dev-sessions.js'
import type { OrchestratorChoice, SessionOrchestrator } from './orchestrator.js'
import { PLUGIN_VERSION } from './version.js'
import { sha256OfText } from '../domain/delivery.js'
import { exportCandidate, integrateCandidate, type CandidateFile } from './integration.js'
import {
  compareTaskRetention,
  RETENTION_ALGORITHM_VERSION,
} from '../domain/architecture-retention.js'
import { git, requireGit, runCommand } from './workspace.js'
import type { CiGate } from './ci-gate.js'
import { captureExecutionBaseline } from './architecture-execution-baseline.js'
import { assessCandidateArchitecture } from './architecture-governance.js'
import type { VerificationRecord } from '../records/repository.js'
import {
  buildRequirementIssue,
  nextIssueAttempt,
  ISSUE_FIXED,
  ISSUE_RESOLVED,
  ISSUE_OPEN,
  ISSUE_STAGE_VERIFICATION,
  type IssueCommandEvidence,
  type IssueEnvironment,
  type RequirementIssue,
  type RequirementIssueEvidence,
} from '../domain/issue.js'
import { parseVerificationReport } from '../domain/verification.js'

const COMMIT_CHECK_EXCERPT_LIMIT = 1500
const COMMIT_CHECK_SIGNAL =
  /^(?:x|×|✗)\s|^(?:error|Error)(?::|\s+TS\d+)|^FAIL\b|^(?:AssertionError|TypeError|ReferenceError|SyntaxError|RangeError)\b|^Expected\b|^Received\b/u

function commitCheckExcerpt(output: string): string {
  const text = output.replace(/\u001b\[[0-9;]*m/g, '')
  const lines = text
    .split('\n')
    .map((line) => line.replace(/\s+$/, ''))
    .filter((line) => line.trim() !== '')
  const signals: string[] = []
  for (const [index, rawLine] of lines.entries()) {
    const line = rawLine.trim()
    if (!COMMIT_CHECK_SIGNAL.test(line)) continue
    const next = (lines[index + 1] ?? '').trim()
    const locator = /^(?:,-|-)\[.+\]$/u.test(next) ? next.replace(/^(?:,-|-)\[|\]$/gu, '') : ''
    signals.push(locator === '' ? line : `${line} @ ${locator}`)
  }
  if (signals.length > 0) {
    const summary = lines
      .map((line) => line.trim())
      .filter((line) => /^Found \d+ warnings? and \d+ errors?/u.test(line))
    return [...summary, ...signals].join('\n').slice(0, COMMIT_CHECK_EXCERPT_LIMIT)
  }
  return text.trim().slice(-COMMIT_CHECK_EXCERPT_LIMIT)
}

function commandEvidence(raw: unknown): IssueCommandEvidence | null {
  const item = asRecord(raw)
  if (!item) return null
  const label = typeof item['label'] === 'string' ? item['label'] : ''
  if (!label) return null
  return {
    label,
    argv: Array.isArray(item['argv'])
      ? item['argv'].filter((value): value is string => typeof value === 'string')
      : [],
    exitCode: typeof item['exitCode'] === 'number' ? item['exitCode'] : null,
    timedOut: item['timedOut'] === true,
    aborted: item['aborted'] === true,
    logPath: typeof item['logPath'] === 'string' ? item['logPath'] : '',
    logSha256: typeof item['logSha256'] === 'string' ? item['logSha256'] : '',
    durationMs: typeof item['durationMs'] === 'number' ? item['durationMs'] : 0,
  }
}

export interface AdvancePipelineDeps {
  config: ForgeLoopConfig
  repo: Repository
  now: () => string
  issues: IssueStore
  executionDev: ExecutionDev
  recordRun: (
    reqId: string,
    plan: TaskPlan,
    task: PlannedTask,
    outcome: { state: TaskRunState; reason: string },
  ) => void
  verificationPipeline: VerificationPipeline
  legacyVerification: LegacyVerification
  devSessions: DevSessionRegistry
  orchestrator: SessionOrchestrator
  currentAdmission: (reqId: string) => ReturnType<Repository['latestAdmission']>
  requireAuthorizedPlan: (
    reqId: string,
  ) =>
    | { ok: true; value: { plan: TaskPlan; authorizationSource: string } }
    | { ok: false; result: OperationResult }
  remainingFailureRounds: (reqId: string) => number
  readonly ciGate: CiGate
}

function verificationPrepBlocked(verification: {
  state: 'pass' | 'block'
  verification: unknown
}): boolean {
  return verification.verification === null && verification.state === 'block'
}

function normalizedBlocking(items: readonly string[]): string {
  return [...new Set(items.map((item) => item.trim()).filter((item) => item !== ''))]
    .sort()
    .join('\n')
}

/** 同一候选、同一 workspace 身份、同一 failureKind、同一阻断原文，且不是瞬态网络故障。 */
function sameVerificationFailure(
  previous: VerificationAttemptRecord,
  last: VerificationAttemptRecord,
): boolean {
  if (previous.failureKind === '' || previous.failureKind !== last.failureKind) return false
  if (previous.workspaceSha256 !== last.workspaceSha256) return false
  if (normalizedBlocking(previous.blocking) !== normalizedBlocking(last.blocking)) return false
  const text = `${last.blocking.join('\n')}\n${last.reason}`
  return classifyFailure(text) !== 'transient'
}

interface BlockedVerificationContext {
  readonly reqId: string
  readonly requirement: Requirement
  readonly plan: TaskPlan
  readonly workspace: string
  readonly workspaceInfo: {
    readonly workspace: string
    readonly baselineCommit: string
    readonly snapshotCommit: string
    readonly fresh: boolean
  }
  readonly session: AgentSession
  readonly signal: AbortSignal
  readonly candidate: Awaited<ReturnType<AdvancePipeline['finalizeCandidate']>>
  readonly round: number
  readonly verification: {
    readonly detail: string
    readonly blocking: string[]
    readonly verification: VerificationRecord | null
    readonly failureKind?: string
    readonly repairRecommended?: boolean
  }
}

export class AdvancePipeline {
  constructor(private readonly deps: AdvancePipelineDeps) {}

  injectCandidateFault(reqId: string, planVersion: number, workspace: string): void {
    const raw = process.env['FORGELOOP_FAULT_INJECT']?.trim()
    if (raw === undefined || raw === '') return
    const dir = candidatesDir(this.deps.config, reqId, planVersion)
    const marker = join(dir, 'fault-injection.json')
    if (existsSync(marker)) return
    const spec = parseJsonObject(raw)
    if (typeof spec['file'] !== 'string' || spec['file'].trim() === '') {
      throw new RuleViolationError('FORGELOOP_FAULT_INJECT 需要 file')
    }
    const root = resolve(workspace)
    const target = resolve(root, spec['file'])
    if (target !== root && !target.startsWith(`${root}${sep}`)) {
      throw new RuleViolationError('FORGELOOP_FAULT_INJECT 只能写需求工作区')
    }
    if (!existsSync(target)) throw new RuleViolationError(`故障注入目标不存在：${spec['file']}`)
    const before = readFileSync(target, 'utf8')
    let after = before
    if (typeof spec['replaceFrom'] === 'string' && typeof spec['replaceTo'] === 'string') {
      after = after.replace(spec['replaceFrom'], spec['replaceTo'])
    }
    if (typeof spec['append'] === 'string') after += spec['append']
    if (after === before) throw new RuleViolationError('故障注入没有改变工作区内容')
    writeFileSync(target, after, 'utf8')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      marker,
      `${JSON.stringify(
        {
          kind: 'isolated-fault-injection',
          reqId,
          planVersion,
          file: spec['file'],
          beforeSha256: sha256OfText(before),
          afterSha256: sha256OfText(after),
          at: this.deps.now(),
        },
        null,
        2,
      )}\n`,
      'utf8',
    )
  }

  async finalizeCandidate(input: {
    reqId: string
    plan: TaskPlan
    workspace: string
    baselineCommit: string
    snapshotCommit: string
    predecessorCandidateSha256?: string
    lineageSource?: string
  }): Promise<CandidateFile> {
    this.injectCandidateFault(input.reqId, input.plan.planVersion, input.workspace)
    const status = await git(input.workspace, ['status', '--porcelain=v1', '--untracked-files=all'])
    if (status.code === 0 && status.stdout.trim()) {
      await runCommand('git', ['add', '-A'], input.workspace)
      await runCommand('git', ['commit', '-qm', 'forgeloop: candidate checkpoint'], input.workspace)
    }
    const candidateVersion =
      this.deps.repo.codeCandidates(input.reqId, input.plan.planVersion).length + 1
    const outputPath = join(
      candidatesDir(this.deps.config, input.reqId, input.plan.planVersion),
      `candidate-${candidateVersion}.diff`,
    )
    const candidate = await exportCandidate({
      workspace: input.workspace,
      snapshotCommit: input.snapshotCommit,
      baselineCommit: input.baselineCommit,
      reqId: input.reqId,
      planVersion: input.plan.planVersion,
      requirementVersion: input.plan.requirementVersion,
      candidateVersion,
      outputPath,
      now: this.deps.now(),
    })
    const latest = this.deps.repo.latestCodeCandidate(input.reqId, input.plan.planVersion)
    let resolved: CandidateFile = candidate
    if (latest !== null && latest.candidateSha256 === candidate.candidateSha256) {
      rmSync(outputPath, { force: true })
      resolved = {
        reqId: latest.requirementId,
        planVersion: latest.planVersion,
        candidateVersion: latest.candidateVersion,
        candidateSha256: latest.candidateSha256,
        requirementVersion: latest.requirementVersion,
        baselineCommit: latest.baselineCommit,
        snapshotCommit: latest.snapshotCommit,
        diffPath: latest.diffPath,
        diffSha256: latest.diffSha256,
        createdAt: latest.createdAt,
      }
    } else {
      this.deps.repo.recordCodeCandidate({ requirementId: candidate.reqId, ...candidate })
    }
    this.recordCandidateIdentity(input, resolved)
    return resolved
  }

  private readDiffText(path: string): string | null {
    if (path === '' || !existsSync(path)) return null
    try {
      return readFileSync(path, 'utf8')
    } catch {
      return null
    }
  }

  private candidateTaskIdentity(
    input: { readonly reqId: string; readonly planVersion: number },
    taskId: string,
    candidateDiff: string | null,
    candidate: CandidateFile,
  ) {
    const artifact = this.deps.repo.taskArtifact(input.reqId, input.planVersion, taskId)
    if (artifact === null || artifact.candidateSha256 === '') return undefined
    const evidence = this.deps.repo.evidence(input.reqId, input.planVersion, taskId)
    const taskDiff = this.readDiffText(evidence?.candidatePath ?? '')
    const retention =
      taskDiff === null || candidateDiff === null
        ? {
            level: 'unknown' as const,
            state: 'unknown' as const,
            filesTotal: 0,
            filesRetained: 0,
            addedTotal: 0,
            addedRetained: 0,
            files: [],
          }
        : compareTaskRetention(taskDiff, candidateDiff)
    return {
      taskId,
      taskDiffSha256: artifact.candidateSha256,
      relation:
        artifact.candidateSha256 === candidate.diffSha256
          ? ('direct' as const)
          : ('integration' as const),
      retention: {
        level: retention.level,
        state: retention.state,
        filesTotal: retention.filesTotal,
        filesRetained: retention.filesRetained,
        addedTotal: retention.addedTotal,
        addedRetained: retention.addedRetained,
        details: JSON.stringify({ files: retention.files }),
        algorithmVersion: RETENTION_ALGORITHM_VERSION,
      },
    }
  }

  private recordCandidateIdentity(
    input: {
      reqId: string
      plan: TaskPlan
      baselineCommit: string
      predecessorCandidateSha256?: string
      lineageSource?: string
    },
    candidate: CandidateFile,
  ): void {
    const createdAt = this.deps.now()
    const candidateDiff = this.readDiffText(candidate.diffPath)
    const tasks = []
    for (const task of input.plan.tasks) {
      const identity = this.candidateTaskIdentity(
        { reqId: input.reqId, planVersion: input.plan.planVersion },
        task.taskId,
        candidateDiff,
        candidate,
      )
      if (identity !== undefined) tasks.push(identity)
    }
    const predecessor = input.predecessorCandidateSha256
    if (tasks.length === 0 && (predecessor === undefined || predecessor === '')) return
    this.deps.repo.taskEvidence.recordCandidateIdentity({
      requirementId: input.reqId,
      planVersion: input.plan.planVersion,
      requirementVersion: input.plan.requirementVersion,
      baselineCommit: input.baselineCommit,
      candidateSha256: candidate.candidateSha256,
      diffSha256: candidate.diffSha256,
      createdAt,
      tasks,
      ...(predecessor === undefined || predecessor === ''
        ? {}
        : {
            lineage: {
              predecessorCandidateSha256: predecessor,
              relation:
                predecessor === candidate.candidateSha256
                  ? ('reverify' as const)
                  : ('repair' as const),
              source: input.lineageSource ?? 'verification-repair',
            },
          }),
    })
  }

  private async verifyCandidate(input: LegacyVerifyInput): Promise<{
    state: 'pass' | 'block'
    detail: string
    blocking: string[]
    verification: VerificationRecord | null
    failureKind?: string
    repairRecommended?: boolean
  }> {
    try {
      return await this.verifyLegacy(input)
    } catch (error) {
      const detail = `独立测试或业务终审异常：${errorMessage(error)}`
      return {
        state: 'block',
        detail,
        blocking: [detail],
        verification: null,
        failureKind: 'test_error',
        repairRecommended: false,
      }
    }
  }

  private verifyLegacy(
    input: LegacyVerifyInput,
  ): ReturnType<LegacyVerification['verifyCandidate']> {
    return this.deps.legacyVerification.verifyCandidate(input)
  }

  private inactiveReason(reqId: string, expectedVersion?: number): string | null {
    const requirement = this.deps.repo.getRequirement(reqId)
    if (!requirement) return `未找到需求 ${reqId}`
    if (requirement.status === CANCELLED) {
      return `需求 ${reqId} 已取消；不再产生新请求、修复或提交`
    }
    if (isTerminal(requirement.status)) {
      return `需求 ${reqId} 已处于终态 ${requirement.status}；不再推进`
    }
    if (this.deps.repo.activeStop(reqId)) {
      return `需求 ${reqId} 已收到停止请求；不再产生新提交`
    }
    if (expectedVersion !== undefined && requirement.versions.length !== expectedVersion) {
      return '需求已修订，不能使用旧验证方案'
    }
    return null
  }

  private needsInstallableDelivery(reqId: string): boolean {
    const { enabled, targets } = this.deps.config.deployments
    if (!enabled) return false
    return targets.some(
      (target) =>
        target.requirementId === reqId || (target.requirementId === '' && target.autoDeliver),
    )
  }

  private commitBindingGuard(input: {
    reqId: string
    plan: TaskPlan
    candidate: CandidateFile
  }): { ok: true } | { ok: false; detail: string } {
    const requirement = this.deps.repo.getRequirement(input.reqId)
    const authorized = this.deps.requireAuthorizedPlan(input.reqId)
    return commitBindingDecision({
      requirementExists: requirement !== null,
      status: requirement?.status ?? '',
      stopped: this.deps.repo.activeStop(input.reqId) !== null,
      requirementVersion: requirement?.versions.length ?? 0,
      planVersion: input.plan.planVersion,
      planRequirementVersion: input.plan.requirementVersion,
      candidateRequirementVersion: input.candidate.requirementVersion,
      authorizedPlanVersion: authorized.ok ? authorized.value.plan.planVersion : null,
      authorizationDetail: authorized.ok ? '' : authorized.result.message,
      latestCandidateSha256:
        this.deps.repo.latestCodeCandidate(input.reqId, input.plan.planVersion)?.candidateSha256 ??
        null,
      candidateSha256: input.candidate.candidateSha256,
    })
  }

  async commitCandidate(input: {
    reqId: string
    plan: TaskPlan
    candidate: CandidateFile
    requirementTitle: string
  }): Promise<{ ok: true; commitSha: string } | { ok: false; detail: string }> {
    const inactive = this.inactiveReason(input.reqId)
    if (inactive !== null) return { ok: false, detail: inactive }
    if (!this.deps.config.autonomy.allowCodeCommit) {
      return { ok: false, detail: '系统授权不允许代码提交；等待所有者授权' }
    }
    if (!existsSync(input.candidate.diffPath)) {
      return { ok: false, detail: `候选 diff 不存在：${input.candidate.diffPath}` }
    }
    const changedFiles = changedFilesFromDiff(readFileSync(input.candidate.diffPath, 'utf8'))
    const outside = outsideActiveFiles(changedFiles, this.deps.config.activeRoots)
    if (outside.length > 0) {
      return { ok: false, detail: `候选越过活动工程范围：${outside.join('、')}` }
    }
    const scope = requirementFileScope(
      requirementTextOf(this.deps.repo.getRequirement(input.reqId)),
    )
    if (scope.kind === 'invalid') {
      return { ok: false, detail: `需求范围声明无效：${scope.reason}` }
    }
    const outOfScope = outsideRequirementFiles(
      scope.kind === 'declared' ? scope.files : null,
      changedFiles,
    )
    if (outOfScope.length > 0) {
      return { ok: false, detail: `候选超出需求允许修改的文件：${outOfScope.join('、')}` }
    }
    const existing = this.deps.repo.commitForCandidate(
      input.reqId,
      input.plan.planVersion,
      input.candidate.candidateSha256,
    )
    if (existing) return { ok: true, commitSha: existing.commitSha }
    const integration: Parameters<typeof integrateCandidate>[0] = {
      projectPath: this.deps.config.projectPath,
      candidateDiffPath: input.candidate.diffPath,
      candidateBaseline: input.candidate.baselineCommit,
      expectedDiffSha256: input.candidate.diffSha256,
      checkCommand: this.deps.config.autonomy.commitCheckCommand,
      commitMessage: [
        `feat: ${input.requirementTitle}`.slice(0, 120),
        '',
        `ForgeLoop requirement: ${input.reqId}`,
        `Plan: v${input.plan.planVersion}`,
        `Candidate: ${input.candidate.candidateSha256}`,
        `Requirement version: v${input.candidate.requirementVersion}`,
      ].join('\n'),
      evidenceDir: integrationDir(this.deps.config, input.reqId, input.candidate.candidateSha256),
      timeoutMs: this.deps.config.formalTestTimeoutSeconds * 1000,
      preWrite: () => this.commitBindingGuard(input),
      ...(this.deps.config.architectureGovernance
        ? {
            checkArchitecture: async (worktree: string) => {
              const result = await assessCandidateArchitecture({
                config: this.deps.config,
                candidate: input.candidate,
                workspace: worktree,
                phase: 'integration',
              })
              if (result.status !== 'passed') {
                return { ok: false, detail: '提交前架构复核阻断：' + result.details.join('、') }
              }
              return result.sourceSha256 === input.candidate.architectureSourceSha256
                ? { ok: true }
                : { ok: false, detail: '提交前架构复核阻断：源码快照与候选验证记录不一致' }
            },
          }
        : {}),
    }
    let commit = await integrateCandidate(integration)
    if (!commit.ok && commit.checkLogPath !== '') {
      let transient: boolean
      try {
        transient = classifyFailure(readFileSync(commit.checkLogPath, 'utf8')) === 'transient'
      } catch {
        transient = false
      }
      if (transient) commit = await integrateCandidate(integration)
    }
    if (!commit.ok) return { ok: false, detail: commit.detail }
    this.deps.repo.recordCommit({
      requirementId: input.reqId,
      planVersion: input.plan.planVersion,
      candidateSha256: input.candidate.candidateSha256,
      commitSha: commit.commitSha,
      commitMessage: input.requirementTitle,
      checkCommand: this.deps.config.autonomy.commitCheckCommand,
      checkLogPath: commit.checkLogPath,
      checkSha256: commit.checkSha256,
      files: commit.files,
      committedAt: this.deps.now(),
    })
    writeFileSync(
      join(
        integrationDir(this.deps.config, input.reqId, input.candidate.candidateSha256),
        'commit.json',
      ),
      `${JSON.stringify(
        {
          reqId: input.reqId,
          planVersion: input.plan.planVersion,
          candidateSha256: input.candidate.candidateSha256,
          commitSha: commit.commitSha,
          files: commit.files,
          checkCommand: this.deps.config.autonomy.commitCheckCommand,
          checkLogPath: commit.checkLogPath,
          checkSha256: commit.checkSha256,
          at: this.deps.now(),
        },
        null,
        2,
      )}\n`,
      'utf8',
    )
    return { ok: true, commitSha: commit.commitSha }
  }

  private recordCommitCheckIssue(input: {
    reqId: string
    requirement: Requirement
    plan: TaskPlan
    candidate: CandidateFile
    detail: string
    workspace: string
  }): RequirementIssue | null {
    if (!input.detail.startsWith('提交检查退出码')) return null
    const checkLogPath = join(
      integrationDir(this.deps.config, input.reqId, input.candidate.candidateSha256),
      'commit-check.log',
    )
    let output: string
    try {
      output = readFileSync(checkLogPath, 'utf8')
    } catch {
      output = ''
    }
    const excerpt = commitCheckExcerpt(output)
    const blocking = [
      `${input.detail}：受控提交前的检查未通过，提交被拒绝`,
      ...(excerpt === '' ? [] : [`提交检查输出（尾部）：${excerpt}`]),
    ]
    const now = this.deps.now()
    const attempt = nextIssueAttempt(this.deps.issues.issuesFor(input.reqId))
    const verification = this.deps.repo.verification(input.reqId, input.plan.planVersion)
    const issue = buildRequirementIssue({
      issueId: `issue-${now.replace(/[-:TZ.]/g, '').slice(0, 14)}-${randomUUID().slice(0, 6)}`,
      requirementId: input.reqId,
      project: this.deps.config.project,
      attempt,
      stage: ISSUE_STAGE_VERIFICATION,
      status: ISSUE_OPEN,
      summary: `提交检查阻断（attempt ${attempt}）：${input.detail}`.slice(0, 1000),
      evidence: {
        blocking,
        summary: '受控提交前的检查未通过，提交被拒绝',
        commands: [],
        logs: [checkLogPath],
        environment: {
          project: this.deps.config.project,
          projectPath: this.deps.config.projectPath,
          platform: process.platform,
          nodeVersion: process.version,
          pid: process.pid,
          hostname: hostname(),
          pluginVersion: PLUGIN_VERSION,
          requirementStatus: input.requirement.status,
          requirementVersion: input.requirement.versions.length,
          planVersion: input.plan.planVersion,
          candidateSha256: input.candidate.candidateSha256,
          candidateVersion: input.candidate.candidateVersion,
          candidateDiffPath: input.candidate.diffPath,
          verificationReportPath: verification?.reportPath ?? '',
          verificationReportSha256: verification?.reportSha256 ?? '',
          verificationEvidenceDir: verification?.evidenceDir ?? '',
          devWorkspace: input.workspace,
        },
        state: {
          attempt,
          stage: ISSUE_STAGE_VERIFICATION,
          verificationVerdict: verification?.verdict ?? '',
        },
      },
      verificationSha256: verification?.reportSha256 ?? '',
      candidateSha256: input.candidate.candidateSha256,
      createdAt: now,
      updatedAt: now,
      resolvedAt: '',
    })
    this.deps.issues.record(issue)
    this.deps.repo.recordFailureRound(input.reqId, {
      roundId: `commit-check-${input.candidate.candidateSha256}-${attempt}`,
      stage: FAILURE_FORMAL_TEST,
      summary: `受控提交前检查失败：${input.detail}`.slice(0, 1000),
      occurredAt: now,
    })
    return issue
  }

  recordVerificationIssue(input: {
    reqId: string
    requirement: Requirement
    plan: TaskPlan
    candidate: CandidateFile
    verification: VerificationRecord
    blocking: readonly string[]
    devWorkspace: string
  }): RequirementIssue {
    const attempt = nextIssueAttempt(this.deps.issues.issuesFor(input.reqId))
    const now = this.deps.now()
    const blocking =
      input.blocking.length > 0
        ? [...input.blocking]
        : ['独立测试判定为阻断，但测试报告没有给出具体阻断项']
    const commands = this.issueCommands(input.verification.reportJson)
    let verificationSummary: string
    try {
      verificationSummary = parseVerificationReport(input.verification.reportJson).summary
    } catch {
      verificationSummary = ''
    }
    const environment: IssueEnvironment = {
      project: this.deps.config.project,
      projectPath: this.deps.config.projectPath,
      platform: process.platform,
      nodeVersion: process.version,
      pid: process.pid,
      hostname: hostname(),
      pluginVersion: PLUGIN_VERSION,
      requirementStatus: input.requirement.status,
      requirementVersion: input.requirement.versions.length,
      planVersion: input.plan.planVersion,
      candidateSha256: input.candidate.candidateSha256,
      candidateVersion: input.candidate.candidateVersion,
      candidateDiffPath: input.candidate.diffPath,
      verificationReportPath: input.verification.reportPath,
      verificationReportSha256: input.verification.reportSha256,
      verificationEvidenceDir: input.verification.evidenceDir,
      devWorkspace: input.devWorkspace,
    }
    const evidence: RequirementIssueEvidence = {
      blocking,
      summary: verificationSummary,
      commands,
      logs: [
        ...commands.map((command) => command.logPath).filter((path) => path !== ''),
        input.verification.reportPath,
      ],
      environment,
      state: {
        attempt,
        stage: ISSUE_STAGE_VERIFICATION,
        verificationVerdict: input.verification.verdict,
      },
    }
    const issue = buildRequirementIssue({
      issueId: `issue-${now.replace(/[-:TZ.]/g, '').slice(0, 14)}-${randomUUID().slice(0, 6)}`,
      requirementId: input.reqId,
      project: this.deps.config.project,
      attempt,
      stage: ISSUE_STAGE_VERIFICATION,
      status: ISSUE_OPEN,
      summary: `独立测试阻断（attempt ${attempt}）：${blocking.join('；')}`.slice(0, 1000),
      evidence,
      verificationSha256: input.verification.reportSha256,
      candidateSha256: input.candidate.candidateSha256,
      createdAt: now,
      updatedAt: now,
      resolvedAt: '',
    })
    this.deps.issues.record(issue)
    return issue
  }

  private issueCommands(reportJson: string): IssueCommandEvidence[] {
    let data: unknown
    try {
      data = JSON.parse(reportJson)
    } catch {
      return []
    }
    if (typeof data !== 'object' || data === null) return []
    const commands = asRecord(data)?.['commands']
    if (!Array.isArray(commands)) return []
    const collected: IssueCommandEvidence[] = []
    for (const raw of commands) {
      const command = commandEvidence(raw)
      if (command) collected.push(command)
    }
    return collected
  }

  async repairCandidate(input: {
    reqId: string
    requirement: Requirement
    plan: TaskPlan
    workspace: string
    session: AgentSession
    blocking: readonly string[]
    candidate: { readonly candidateSha256: string }
    signal: AbortSignal
    round: number
    source?: 'architecture'
  }): Promise<{ ok: true } | { ok: false; reason: string }> {
    const stopReason = () =>
      this.inactiveReason(input.reqId) ??
      (input.signal.aborted ? '停止请求：修复未完成，现场保留' : null)
    const reportDir = join(
      verificationDir(
        this.deps.config,
        input.reqId,
        input.plan.planVersion,
        input.candidate.candidateSha256,
      ),
      'repair',
    )
    const basePrompt = `你是 ForgeLoop 的研发 Agent。${input.source === 'architecture' ? '确定性架构检查' : '测试 Agent'}在候选 ${input.candidate.candidateSha256.slice(0, 16)}… 上发现缺陷。
当前工作区就是候选的工作现场，已有成果必须保留；只修复下面列出的缺陷，不要重做全部任务，不要修改需求或验收标准，不要改版本号。

需求：${requirementTitle(input.requirement)}

缺陷与阻断证据：
${input.blocking.map((item) => `- ${item}`).join('\n') || '- 测试 Agent 未给出具体阻断项'}

请在同一工作区定位并修复，完成后用简短文本说明改了什么、如何验证。不要执行 git commit/push，程序会采集并固定新候选。`
    let prompt = basePrompt
    let lastRejection = ''
    let lastFailure = ''
    for (let attempt = 1; attemptAllowed(attempt, MAX_AUTO_RETRIES); attempt += 1) {
      const stopped = stopReason()
      if (stopped !== null) return { ok: false, reason: stopped }
      mkdirSync(reportDir, { recursive: true })
      const result = await input.session.send({
        prompt,
        timeoutMs: this.deps.config.agent.timeoutSeconds * 1000,
        transcriptPath: join(reportDir, `dev-${input.round}-a${attempt}.jsonl`),
        signal: input.signal,
      })
      if (result.status === 'aborted' || result.status === 'timeout') {
        return {
          ok: false,
          reason: `修复回合${result.status === 'aborted' ? '被停止' : '超时'}：${result.reason}`,
        }
      }
      if (result.status !== 'completed') {
        lastFailure = result.reason
        continue
      }
      const afterTurn = stopReason()
      if (afterTurn !== null) return { ok: false, reason: afterTurn }
      const check = await this.prepareRepair(
        input,
        join(reportDir, 'attempt-' + input.round + '-' + attempt),
        stopReason,
      )
      const afterCheck = stopReason()
      if (afterCheck !== null) return { ok: false, reason: afterCheck }
      if (check) {
        if (check.stop) return { ok: false, reason: check.failure }
        lastRejection = check.failure
        prompt = basePrompt + check.retry
        continue
      }
      await requireGit(input.workspace, ['commit', '-qm', `forgeloop: repair round ${input.round}`])
      return { ok: true }
    }
    if (lastRejection !== '') return { ok: false, reason: lastRejection }
    return {
      ok: false,
      reason:
        lastFailure === ''
          ? '修复回合没有产生可用改动'
          : `修复回合没有产生可用改动：${lastFailure}`,
    }
  }

  private async prepareRepair(
    input: Parameters<AdvancePipeline['repairCandidate']>[0],
    attemptDir: string,
    stopReason: () => string | null,
  ) {
    const status = await git(input.workspace, ['status', '--porcelain=v1', '--untracked-files=all'])
    if (status.code !== 0 || status.stdout.trim() === '') {
      return { stop: false, failure: '', retry: '' }
    }
    await requireGit(input.workspace, ['add', '-A'])
    const staged = await requireGit(input.workspace, ['diff', '--cached', '--name-only'])
    const changed = staged
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '')
    const scopeRejection = this.repairScopeRejection(input.requirement, changed)
    if (scopeRejection !== null) {
      await runCommand('git', ['reset', '-q'], input.workspace)
      return {
        stop: false,
        failure: scopeRejection,
        retry: `

上一次${scopeRejection}。
这些文件不在允许修改的范围内（活动工程范围与需求正文的「允许修改的文件（仅限）」都是硬性约束）；
请撤销它们的改动（例如 git checkout -- <file> 或删除新增文件），只在允许的范围内完成修复。
若修复确实需要范围外文件，请停止并说明需要的范围变更，由所有者决定；不得自行扩大范围。`,
      }
    }
    return this.deps.executionDev.checkRepair(input, changed, attemptDir, stopReason)
  }

  private continuousInputs(reqId: string):
    | {
        ok: true
        requirement: Requirement
        analysis: RequirementAnalysis
        admission: NonNullable<ReturnType<Repository['latestAdmission']>>
      }
    | { ok: false; outcome: { state: 'failed'; detail: string } } {
    const requirement = this.deps.repo.getRequirement(reqId)
    if (!requirement) {
      return { ok: false, outcome: { state: 'failed', detail: `未找到需求 ${reqId}` } }
    }
    if (isTerminal(requirement.status)) {
      return {
        ok: false,
        outcome: { state: 'failed', detail: `需求已处于终态 ${requirement.status}` },
      }
    }
    const admission = this.deps.currentAdmission(reqId)
    if (!admission) {
      return { ok: false, outcome: { state: 'failed', detail: '需求没有系统准入，不能自动研发' } }
    }
    const analysis = this.deps.repo.latestAnalysis(reqId)
    if (!analysis || analysis.requirementVersion !== requirement.versions.length) {
      this.deps.repo.setStatus(reqId, 'blocked', '需求说明缺失或已过期；需要产品 Agent 重新澄清')
      return { ok: false, outcome: { state: 'failed', detail: '需求说明缺失或已过期' } }
    }
    return { ok: true, requirement, analysis, admission }
  }

  private async ensureContinuousPlan(input: {
    reqId: string
    requirement: Requirement
    analysis: RequirementAnalysis
    session: AgentSession
    authorizationSource: string
    signal: AbortSignal
  }): Promise<
    { ok: true; plan: TaskPlan } | { ok: false; outcome: { state: 'failed'; detail: string } }
  > {
    const { reqId, requirement, analysis, session, authorizationSource, signal } = input
    const existing = this.deps.repo.latestTaskPlan(reqId)
    if (existing && existing.requirementVersion === requirement.versions.length) {
      return { ok: true, plan: existing }
    }
    const planned = await this.deps.executionDev.planInDevSession({
      reqId,
      requirement,
      analysis,
      session,
      authorizationSource,
      signal,
    })
    if (planned.ok) return { ok: true, plan: planned.plan }
    // 不自动整轮重放，避免同样的畸形输出无限循环。
    this.deps.repo.recordFailureRound(reqId, {
      roundId: `planning-${randomUUID()}`,
      stage: FAILURE_PLANNING,
      summary: `技术方案未形成：${planned.reason}`.slice(0, 1000),
      occurredAt: this.deps.now(),
    })
    this.deps.repo.setStatus(reqId, 'blocked', `技术方案未形成：${planned.reason}`)
    return {
      ok: false,
      outcome: { state: 'failed', detail: `技术方案未形成：${planned.reason}` },
    }
  }

  private async developContinuousTasks(input: {
    reqId: string
    requirement: Requirement
    analysis: RequirementAnalysis
    plan: TaskPlan
    workspace: string
    session: AgentSession
    authorizationSource: string
    signal: AbortSignal
  }): Promise<
    | { ok: true; reports: Array<{ taskId: string; report: SelfVerificationReport | null }> }
    | { ok: false; detail: string; clarification?: { question: string; context: string } }
  > {
    const { reqId, requirement, analysis, plan, workspace, session, authorizationSource, signal } =
      input
    const reports: Array<{ taskId: string; report: SelfVerificationReport | null }> = []
    for (const taskId of executionOrder(plan)) {
      const task = findTask(plan, taskId)
      if (this.deps.repo.taskArtifact(reqId, plan.planVersion, taskId)) {
        reports.push({ taskId, report: this.readSelfVerification(reqId, plan, taskId) })
        continue
      }
      const outcome = await this.deps.executionDev.developTaskInSession({
        reqId,
        requirement,
        plan,
        task,
        workspace,
        session,
        authorizationSource,
        inputKind: inputKindOf(analysis),
        signal,
      })
      reports.push({ taskId, report: outcome.selfVerification ?? null })
      if (outcome.state !== 'delivered') {
        this.deps.repo.setStatus(reqId, 'blocked', outcome.reason)
        return {
          ok: false,
          detail: outcome.reason,
          ...(outcome.clarification ? { clarification: outcome.clarification } : {}),
        }
      }
    }
    return { ok: true, reports }
  }

  private async repairOpenIssue(input: {
    reqId: string
    requirement: Requirement
    plan: TaskPlan
    workspace: string
    session: AgentSession
    signal: AbortSignal
  }): Promise<{ ok: true } | { ok: false; detail: string }> {
    const { reqId, requirement, plan, workspace, session, signal } = input
    const openIssue = this.deps.issues.latestOpen(reqId)
    if (!openIssue) return { ok: true }
    this.deps.repo.setStatus(
      reqId,
      DEVELOPING,
      `按问题单 ${openIssue.issueId}（attempt ${openIssue.attempt}）定向修复`,
    )
    const repaired = await this.repairCandidate({
      reqId,
      requirement,
      plan,
      workspace,
      session,
      blocking: openIssue.evidence.blocking,
      candidate: { candidateSha256: openIssue.candidateSha256 },
      signal,
      round: openIssue.attempt,
    })
    if (!repaired.ok) {
      this.deps.repo.setStatus(
        reqId,
        'blocked',
        `定向修复未完成：${repaired.reason}；问题单 ${openIssue.issueId} 保留在研发队列`,
      )
      return { ok: false, detail: `定向修复未完成：${repaired.reason}` }
    }
    this.deps.issues.updateStatus(openIssue.issueId, ISSUE_FIXED, this.deps.now())
    return { ok: true }
  }

  private recordVerificationPrepFailure(
    reqId: string,
    detail: string,
  ): { state: 'failed'; detail: string } {
    this.deps.repo.recordFailureRound(reqId, {
      roundId: `verification-prep-${randomUUID()}`,
      stage: FAILURE_VERIFICATION,
      summary: detail.slice(0, 1000),
      occurredAt: this.deps.now(),
    })
    this.deps.repo.setStatus(reqId, 'blocked', detail)
    return { state: 'failed', detail }
  }

  private async handleBlockedOutcome(
    input: BlockedVerificationContext,
  ): Promise<
    | { stop: true; result: { state: 'failed'; detail: string } }
    | { stop: false; candidate: Awaited<ReturnType<AdvancePipeline['finalizeCandidate']>> }
    | null
  > {
    const recorded = input.verification.verification
    if (recorded !== null && recorded.verdict === 'block') {
      return this.handleBlockedVerification({
        ...input,
        recorded,
        verification: input.verification,
      })
    }
    if (input.verification.repairRecommended === false) {
      return { stop: true, result: this.verificationWithoutRepair(input.reqId, input.verification) }
    }
    return null
  }

  private async handleBlockedVerification(
    input: BlockedVerificationContext & { readonly recorded: VerificationRecord },
  ): Promise<
    | { stop: true; result: { state: 'failed'; detail: string } }
    | { stop: false; candidate: Awaited<ReturnType<AdvancePipeline['finalizeCandidate']>> }
  > {
    const { reqId, requirement, plan, workspace, workspaceInfo, session, signal, round } = input
    const { verification } = input
    if (verification.repairRecommended === false) {
      return { stop: true, result: this.verificationWithoutRepair(reqId, verification) }
    }
    const { recorded } = input
    const issue = this.recordVerificationIssue({
      reqId,
      requirement,
      plan,
      candidate: input.candidate,
      verification: recorded,
      blocking: verification.blocking,
      devWorkspace: workspace,
    })
    if (round > MAX_REPAIR_ROUNDS) {
      const blocking = verification.blocking.join('；') || verification.detail
      this.deps.repo.setStatus(
        reqId,
        'blocked',
        `测试未通过，已创建问题单 ${issue.issueId}（attempt ${issue.attempt}）：${blocking}；单次推进自动修复达到 ${MAX_REPAIR_ROUNDS} 轮上限，将自动重试`,
      )
      return {
        stop: true,
        result: {
          state: 'failed',
          detail: `测试未通过：${blocking}；问题单 ${issue.issueId}（attempt ${issue.attempt}）保留，将自动重试`,
        },
      }
    }
    const repaired = await this.repairCandidate({
      reqId,
      requirement,
      plan,
      workspace,
      session,
      blocking: verification.blocking,
      candidate: input.candidate,
      signal,
      round,
    })
    if (!repaired.ok) {
      this.deps.repo.setStatus(
        reqId,
        'blocked',
        `定向修复未完成：${repaired.reason}；问题单 ${issue.issueId} 保留在研发队列`,
      )
      return {
        stop: true,
        result: { state: 'failed', detail: `定向修复未完成：${repaired.reason}` },
      }
    }
    this.deps.issues.updateStatus(issue.issueId, ISSUE_FIXED, this.deps.now())
    return {
      stop: false,
      candidate: await this.finalizeCandidate({
        reqId,
        plan,
        workspace,
        baselineCommit: workspaceInfo.baselineCommit,
        snapshotCommit: workspaceInfo.snapshotCommit,
        predecessorCandidateSha256: input.candidate.candidateSha256,
        lineageSource: 'verification-repair',
      }),
    }
  }

  private verificationWithoutRepair(
    reqId: string,
    verification: {
      detail: string
      blocking: string[]
      verification: { verdict: 'pass' | 'block' } | null
      failureKind?: string
    },
  ): { state: 'failed'; detail: string } {
    const blocking = verification.blocking.join('；') || verification.detail
    const kind = verification.failureKind ?? 'undetermined'
    this.deps.repo.setStatus(
      reqId,
      'blocked',
      `测试未通过（${kind}）：${blocking}；${verification.detail}`,
    )
    return {
      state: 'failed',
      detail: `测试未通过（${kind}）：${blocking}；未要求研发修改代码`,
    }
  }

  private readSelfVerification(
    reqId: string,
    plan: TaskPlan,
    taskId: string,
  ): SelfVerificationReport | null {
    const path = join(
      evidenceDir(this.deps.config, reqId, plan.planVersion, taskId),
      'self-verification.json',
    )
    if (!existsSync(path)) return null
    try {
      return parseSelfVerificationReport(readFileSync(path, 'utf8'))
    } catch {
      return null
    }
  }

  private recordSelfVerification(
    reqId: string,
    plan: TaskPlan,
    candidate: CandidateFile,
    reports: ReadonlyArray<{ taskId: string; report: SelfVerificationReport | null }>,
  ): string {
    const dir = candidatesDir(this.deps.config, reqId, plan.planVersion)
    mkdirSync(dir, { recursive: true })
    const path = join(dir, `self-verification-${candidate.candidateSha256.slice(0, 16)}.json`)
    writeFileSync(
      path,
      `${JSON.stringify(
        {
          kind: 'dev-self-verification',
          reqId,
          planVersion: plan.planVersion,
          candidateSha256: candidate.candidateSha256,
          reports,
          at: this.deps.now(),
        },
        null,
        2,
      )}\n`,
      'utf8',
    )
    return path
  }

  private requestDevClarification(input: {
    reqId: string
    requirement: Requirement
    clarification: { question: string; context: string }
  }): { state: 'failed'; detail: string } {
    this.deps.repo.appendVersion({
      reqId: input.reqId,
      text: `${requirementTextOf(input.requirement)}\n\n研发澄清请求：${input.clarification.question}\n已调查事实与无法确认之处：${input.clarification.context || '未提供'}`,
      revisedBy: 'dev',
      source: `dev-clarification:${input.reqId}`,
      now: this.deps.now(),
    })
    this.deps.repo.recordDevClarification({
      reqId: input.reqId,
      requirementVersion: input.requirement.versions.length + 1,
      question: input.clarification.question,
      context: input.clarification.context,
      now: this.deps.now(),
    })
    this.deps.repo.setStatus(
      input.reqId,
      'awaiting_clarification',
      `研发请求产品澄清：${input.clarification.question}`,
    )
    return {
      state: 'failed',
      detail: `研发需要产品澄清：${input.clarification.question}；已追加需求版本，等待回答后重新分析`,
    }
  }

  private async commitVerifiedCandidate(input: {
    reqId: string
    plan: TaskPlan
    requirement: Requirement
    candidate: Awaited<ReturnType<AdvancePipeline['finalizeCandidate']>>
    requirementTitle: string
    workspace: string
  }): Promise<{ state: 'done' | 'failed'; detail: string }> {
    const commit = await this.commitCandidate({
      reqId: input.reqId,
      plan: input.plan,
      candidate: input.candidate,
      requirementTitle: input.requirementTitle,
    })
    if (!commit.ok) {
      const issue = this.recordCommitCheckIssue({
        reqId: input.reqId,
        requirement: input.requirement,
        plan: input.plan,
        candidate: input.candidate,
        detail: commit.detail,
        workspace: input.workspace,
      })
      const suffix =
        issue === null ? '' : `；问题单 ${issue.issueId} 保留在研发队列，等待按提交检查输出修复`
      if (this.deps.repo.getRequirement(input.reqId)?.status !== CANCELLED) {
        this.deps.repo.setStatus(
          input.reqId,
          'blocked',
          `受控提交未完成：${commit.detail}${suffix}`,
        )
      }
      return { state: 'failed', detail: `受控提交未完成：${commit.detail}${suffix}` }
    }
    this.deps.repo.setStatus(input.reqId, COMMITTED, `已提交 ${commit.commitSha.slice(0, 12)}`)
    return {
      state: 'done',
      detail: `需求 ${input.reqId} 已完成研发、独立测试与提交：${commit.commitSha.slice(0, 12)}`,
    }
  }

  private async verifyContinuousCandidate(input: {
    reqId: string
    requestId: string
    requirement: Requirement
    analysis: RequirementAnalysis
    plan: TaskPlan
    candidate: Awaited<ReturnType<AdvancePipeline['finalizeCandidate']>>
    workspace: string
    workspaceInfo: BlockedVerificationContext['workspaceInfo']
    session: AgentSession
    verification: LegacyVerificationSession
    signal: AbortSignal
  }): Promise<{ state: 'done' | 'failed'; detail: string }> {
    const { reqId, requirement, analysis, plan, workspace, workspaceInfo, session, signal } = input
    let candidate = input.candidate
    for (let round = 1; ; round += 1) {
      if (round > MAX_REPAIR_ROUNDS + 1) {
        this.deps.repo.setStatus(
          reqId,
          'blocked',
          `测试未通过且自动修复达到 ${MAX_REPAIR_ROUNDS} 轮上限；将自动重试`,
        )
        return {
          state: 'failed',
          detail: `测试未通过且自动修复达到 ${MAX_REPAIR_ROUNDS} 轮上限`,
        }
      }
      if (round > 1) {
        const governed = await this.governCandidate({ ...input, candidate, allowRepair: false })
        if (!governed.ok) return this.blockArchitecture(reqId, governed.detail)
        candidate = governed.candidate
      }
      const entryBlock = this.verificationEntryBlock({ reqId, plan, requirement, candidate })
      if (entryBlock !== null) return entryBlock
      this.deps.repo.setStatus(
        reqId,
        VERIFYING,
        `测试 Agent 正在验证候选 v${candidate.candidateVersion}`,
      )
      const verification = await this.verifyCandidate({
        reqId,
        requestId: input.requestId,
        requirement,
        analysis,
        plan,
        candidate,
        devWorkspace: workspace,
        signal,
        verification: input.verification,
      })
      const afterVerifyInactive = this.inactiveReason(reqId, plan.requirementVersion)
      if (afterVerifyInactive !== null) return { state: 'failed', detail: afterVerifyInactive }
      if (verificationPrepBlocked(verification)) {
        return this.recordVerificationPrepFailure(reqId, verification.detail)
      }
      if (businessReviewStopped(verification.state, verification.detail)) {
        this.deps.repo.setStatus(reqId, 'blocked', verification.detail)
        return { state: 'failed', detail: verification.detail }
      }
      if (verification.state === 'pass') {
        this.deps.issues.resolveOpen(reqId, this.deps.now())
        return await this.commitVerifiedCandidate({
          reqId,
          plan,
          requirement,
          candidate,
          requirementTitle: requirementTitle(requirement),
          workspace,
        })
      }
      const handled = await this.handleBlockedOutcome({
        reqId,
        requirement,
        plan,
        workspace,
        workspaceInfo,
        session,
        signal,
        candidate,
        round,
        verification,
      })
      if (handled !== null) {
        if (handled.stop) return handled.result
        candidate = handled.candidate
        continue
      }

      const repaired = await this.repairCandidate({
        reqId,
        requirement,
        plan,
        workspace,
        session,
        blocking: verification.blocking,
        candidate,
        signal,
        round,
      })
      if (!repaired.ok) {
        this.deps.repo.setStatus(reqId, 'blocked', `定向修复未完成：${repaired.reason}`)
        return { state: 'failed', detail: `定向修复未完成：${repaired.reason}` }
      }
      candidate = await this.finalizeCandidate({
        reqId,
        plan,
        workspace,
        baselineCommit: workspaceInfo.baselineCommit,
        snapshotCommit: workspaceInfo.snapshotCommit,
        predecessorCandidateSha256: candidate.candidateSha256,
        lineageSource: 'verification-repair',
      })
    }
  }

  private stagnantVerificationBlock(input: {
    reqId: string
    plan: TaskPlan
    candidate: CandidateFile
  }): { state: 'failed'; detail: string } | null {
    const attempts = this.deps.repo.verificationAttemptsForCandidate(
      input.reqId,
      input.plan.planVersion,
      input.candidate.candidateSha256,
    )
    const last = attempts.at(-1)
    const previous = attempts.at(-2)
    if (last?.verdict !== 'block' || previous?.verdict !== 'block') return null
    if (
      last.requirementVersion !== input.plan.requirementVersion ||
      previous.requirementVersion !== input.plan.requirementVersion
    )
      return null
    if (!sameVerificationFailure(previous, last)) return null
    if (this.ownerRequestedRetry(input.reqId, last.verifiedAt)) return null
    const blocking = last.blocking.join('；') || last.reason || '无阻断项'
    const detail =
      `同一候选的同一确定性失败已重复（${last.failureKind}：${blocking}）；` +
      `候选 ${input.candidate.candidateSha256.slice(0, 12)}… 的代码与失败指纹均未变化，不再自动重验。` +
      '请按该反馈修复并产生新候选，或确认环境已修复后由所有者重新推进。'
    this.deps.repo.recordFailureRound(input.reqId, {
      roundId: `verification-stagnant-${input.candidate.candidateSha256.slice(0, 12)}-${last.attemptNumber}`,
      stage: FAILURE_USER_ACCEPTANCE,
      summary: detail.slice(0, 1000),
      occurredAt: this.deps.now(),
    })
    this.deps.repo.setStatus(input.reqId, 'blocked', detail)
    return { state: 'failed', detail }
  }

  private ownerRequestedRetry(reqId: string, since: string): boolean {
    return this.deps.repo
      .requestsFor(reqId)
      .some(
        (request) =>
          (request.action === 'advance' || request.action === 'verify') &&
          request.createdAt > since &&
          request.source.startsWith('web-decision:'),
      )
  }

  private async finishDevSession(input: {
    reqId: string
    requirementVersion: number
    sessionId: string
    session: AgentSession
    requirement: Requirement
    plan: TaskPlan | null
    outcome: string
  }): Promise<void> {
    try {
      await this.deps.devSessions.finish(input)
    } catch {
      this.deps.repo.releaseDevSession(input.sessionId, this.deps.now())
      this.deps.repo.releaseRequirementDevSession(
        input.reqId,
        input.requirementVersion,
        this.deps.now(),
      )
    }
  }

  private async developInDevSession(input: {
    reqId: string
    requirement: Requirement
    analysis: RequirementAnalysis
    authorizationSource: string
    requestId: string
    workspaceInfo: {
      workspace: string
      baselineCommit: string
      snapshotCommit: string
      fresh: boolean
    }
    session: AgentSession
    planRef: { plan: TaskPlan | null }
    signal: AbortSignal
  }): Promise<{ state: 'done' | 'failed'; detail: string }> {
    const { reqId, requirement, analysis, signal } = input
    const planned = await this.ensureContinuousPlan(input)
    if (!planned.ok) return planned.outcome
    const plan = planned.plan
    input.planRef.plan = plan
    this.deps.repo.ensureBudget(reqId, planLimitSeconds(plan.tasks))
    if (this.canDeferVerification(reqId, analysis, plan)) {
      return this.developUnderVerification({ ...input, plan, verification: null })
    }
    return this.withVerificationSession(
      { reqId, requirement, analysis, plan, signal },
      (verification) => this.developUnderVerification({ ...input, plan, verification }),
    )
  }

  private async withVerificationSession(
    input: Parameters<LegacyVerification['openVerification']>[0],
    run: (
      verification: LegacyVerificationSession,
    ) => Promise<{ state: 'done' | 'failed'; detail: string }>,
  ): Promise<{ state: 'done' | 'failed'; detail: string }> {
    const { reqId, signal, plan } = input
    const blocked = () =>
      signal.aborted ? '验证已取消' : this.inactiveReason(reqId, plan.requirementVersion)
    const before = blocked()
    if (before !== null) return { state: 'failed', detail: before }
    const opened = await this.deps.legacyVerification.openVerification(input)
    try {
      const after = blocked()
      if (after !== null) return { state: 'failed', detail: after }
      if (opened.ok) return await run(opened.value)
      this.deps.repo.recordFailureRound(reqId, {
        roundId: `verification-plan-${randomUUID()}`,
        stage: FAILURE_VERIFICATION,
        summary: opened.result.detail.slice(0, 1000),
        occurredAt: this.deps.now(),
      })
      this.deps.repo.setStatus(reqId, 'blocked', opened.result.detail)
      return { state: 'failed', detail: opened.result.detail }
    } finally {
      if (opened.ok) await opened.value.close()
    }
  }

  private canDeferVerification(
    reqId: string,
    analysis: RequirementAnalysis,
    plan: TaskPlan,
  ): boolean {
    const delivered = plan.tasks.every(
      (task) => this.deps.repo.taskArtifact(reqId, plan.planVersion, task.taskId) !== null,
    )
    if (delivered && !this.deps.issues.latestOpen(reqId)) return true
    if (inputKindOf(analysis) === 'problem' || this.needsInstallableDelivery(reqId)) return false
    return plan.tasks.every(
      (task) =>
        task.files.length > 0 && selfModeAllowedByDiff({ paths: task.files, reports: [] }).ok,
    )
  }

  private async restoreFreshWorkspace(input: {
    reqId: string
    plan: TaskPlan
    workspace: string
    baselineCommit: string
    fresh: boolean
  }): Promise<{ state: 'failed'; detail: string } | null> {
    if (!input.fresh) return null
    const restored = await this.deps.executionDev.restoreDeliveredArtifacts(
      input.reqId,
      input.plan,
      input.workspace,
      input.baselineCommit,
    )
    if (restored.ok) return null
    this.deps.repo.setStatus(input.reqId, 'blocked', restored.reason)
    return { state: 'failed', detail: restored.reason }
  }

  private async ciGateOutcome(input: {
    reqId: string
    workspace: string
    signal: AbortSignal
  }): Promise<{ state: 'failed'; detail: string } | null> {
    if (!this.deps.config.ci.enabled) return null
    const head = await runCommand('git', ['rev-parse', 'HEAD'], input.workspace)
    const gate = await this.deps.ciGate.wait({ sha: head.stdout.trim(), signal: input.signal })
    if (gate.ok) return null
    this.deps.repo.setStatus(input.reqId, 'blocked', gate.detail)
    return { state: 'failed', detail: gate.detail }
  }

  private governanceStopReason(reqId: string, signal: AbortSignal): string | null {
    return this.inactiveReason(reqId) ?? (signal.aborted ? '架构检查已取消' : null)
  }

  private blockArchitecture(reqId: string, detail: string): { state: 'failed'; detail: string } {
    if (this.inactiveReason(reqId) === null) this.deps.repo.setStatus(reqId, 'blocked', detail)
    return { state: 'failed', detail }
  }

  private canSelfVerify(input: {
    analysis: RequirementAnalysis
    plan: TaskPlan
    candidate: CandidateFile
    reports: ReadonlyArray<{ taskId: string; report: SelfVerificationReport | null }>
  }): boolean {
    const { analysis, plan, candidate, reports } = input
    if (this.needsInstallableDelivery(candidate.reqId) || !existsSync(candidate.diffPath))
      return false
    const diffGate = selfModeAllowedByDiff({
      paths: changedPathsFromDiff(readFileSync(candidate.diffPath, 'utf8')),
      reports: reports.flatMap((item) => (item.report ? [item.report] : [])),
    })
    return (
      diffGate.ok &&
      reports.length === plan.tasks.length &&
      candidateSelfVerification({ inputKind: inputKindOf(analysis), reports }).ok
    )
  }

  private requirementScopeRejection(
    requirement: Requirement,
    changed: readonly string[],
    prefix: string,
  ): string | null {
    const scope = requirementFileScope(requirementTextOf(requirement))
    if (scope.kind === 'invalid') return `${prefix}需求范围声明无效：${scope.reason}`
    const outOfScope = outsideRequirementFiles(
      scope.kind === 'declared' ? scope.files : null,
      changed,
    )
    return outOfScope.length > 0
      ? `${prefix}超出需求允许修改的文件：${outOfScope.join('、')}`
      : null
  }

  private repairScopeRejection(
    requirement: Requirement,
    changed: readonly string[],
  ): string | null {
    const outside = outsideActiveFiles(changed, this.deps.config.activeRoots)
    if (outside.length > 0) return `修复改动越过活动工程范围：${outside.join('、')}`
    return this.requirementScopeRejection(requirement, changed, '修复改动')
  }

  private candidateScopeViolation(
    requirement: Requirement,
    candidate: { readonly diffPath: string },
  ): string | null {
    if (!existsSync(candidate.diffPath)) return null
    return this.requirementScopeRejection(
      requirement,
      changedFilesFromDiff(readFileSync(candidate.diffPath, 'utf8')),
      '候选',
    )
  }

  private verificationEntryBlock(input: {
    reqId: string
    plan: TaskPlan
    requirement: Requirement
    candidate: CandidateFile
  }): { state: 'failed'; detail: string } | null {
    const inactive = this.inactiveReason(input.reqId, input.plan.requirementVersion)
    if (inactive !== null) return { state: 'failed', detail: inactive }
    const stagnant = this.stagnantVerificationBlock({
      reqId: input.reqId,
      plan: input.plan,
      candidate: input.candidate,
    })
    if (stagnant !== null) return stagnant
    const scopeViolation = this.candidateScopeViolation(input.requirement, input.candidate)
    return scopeViolation === null ? null : { state: 'failed', detail: scopeViolation }
  }

  private async governCandidate(input: {
    reqId: string
    requirement: Requirement
    plan: TaskPlan
    workspaceInfo: { workspace: string; baselineCommit: string; snapshotCommit: string }
    session: AgentSession
    signal: AbortSignal
    candidate: CandidateFile
    allowRepair?: false
  }): Promise<
    { ok: true; candidate: CandidateFile; repaired: boolean } | { ok: false; detail: string }
  > {
    const { workspace } = input.workspaceInfo
    let candidate = input.candidate
    if (!this.deps.config.architectureGovernance) return { ok: true, candidate, repaired: false }
    for (let repaired = false; ; repaired = true) {
      const inactive = this.governanceStopReason(input.reqId, input.signal)
      if (inactive !== null) return { ok: false, detail: inactive }
      const result = await assessCandidateArchitecture({
        config: this.deps.config,
        candidate,
        workspace,
        phase: 'candidate',
      })
      const stopped = this.governanceStopReason(input.reqId, input.signal)
      if (stopped !== null) return { ok: false, detail: stopped }
      if (result.status === 'passed') {
        return {
          ok: true,
          candidate: { ...candidate, architectureSourceSha256: result.sourceSha256 },
          repaired,
        }
      }
      const detail = '候选架构检查阻断：' + result.details.join('、')
      if (result.status === 'unavailable') return { ok: false, detail }
      const recorded = this.deps.repo.recordFailureRound(input.reqId, {
        roundId: 'architecture-' + candidate.candidateSha256,
        stage: FAILURE_VERIFICATION,
        summary: detail.slice(0, 1000),
        occurredAt: this.deps.now(),
      })
      if (repaired || input.allowRepair === false || !recorded) return { ok: false, detail }
      const binding = this.commitBindingGuard({ reqId: input.reqId, plan: input.plan, candidate })
      if (!binding.ok) return binding
      const repair = await this.repairCandidate({
        ...input,
        workspace,
        candidate,
        blocking: result.details,
        round: 1,
        source: 'architecture',
      })
      if (!repair.ok) return { ok: false, detail: '架构定向修复未完成：' + repair.reason }
      candidate = await this.finalizeCandidate({
        reqId: input.reqId,
        plan: input.plan,
        ...input.workspaceInfo,
        predecessorCandidateSha256: candidate.candidateSha256,
        lineageSource: 'architecture-repair',
      })
    }
  }

  private async developUnderVerification(input: {
    reqId: string
    requestId: string
    requirement: Requirement
    analysis: RequirementAnalysis
    plan: TaskPlan
    authorizationSource: string
    workspaceInfo: BlockedVerificationContext['workspaceInfo']
    session: AgentSession
    verification: LegacyVerificationSession | null
    signal: AbortSignal
  }): Promise<{ state: 'done' | 'failed'; detail: string }> {
    const { reqId, requirement, analysis, plan, workspaceInfo, session, authorizationSource } =
      input
    const { signal } = input
    const workspace = workspaceInfo.workspace
    this.deps.repo.setStatus(reqId, DEVELOPING, '研发 Agent 在同一会话与工作区实现并自验')
    await captureExecutionBaseline({
      repo: this.deps.repo,
      config: this.deps.config,
      reqId,
      requirementVersion: plan.requirementVersion,
      planVersion: plan.planVersion,
      ...workspaceInfo,
      signal,
      now: this.deps.now,
    })
    const restoreBlocked = await this.restoreFreshWorkspace({
      reqId,
      plan,
      workspace,
      baselineCommit: workspaceInfo.baselineCommit,
      fresh: workspaceInfo.fresh,
    })
    if (restoreBlocked) return restoreBlocked
    const developed = await this.developContinuousTasks({
      reqId,
      requirement,
      analysis,
      plan,
      workspace,
      session,
      authorizationSource,
      signal,
    })
    if (!developed.ok) {
      if (developed.clarification) {
        return this.requestDevClarification({
          reqId,
          requirement,
          clarification: developed.clarification,
        })
      }
      return { state: 'failed', detail: developed.detail }
    }
    const repairedIssue = await this.repairOpenIssue({
      reqId,
      requirement,
      plan,
      workspace,
      session,
      signal,
    })
    if (!repairedIssue.ok) return { state: 'failed', detail: repairedIssue.detail }
    const initial = await this.finalizeCandidate({
      reqId,
      plan,
      workspace,
      baselineCommit: workspaceInfo.baselineCommit,
      snapshotCommit: workspaceInfo.snapshotCommit,
    })
    const governed = await this.governCandidate({ ...input, candidate: initial })
    if (!governed.ok) return this.blockArchitecture(reqId, governed.detail)
    const { candidate } = governed
    const ciBlocked = await this.ciGateOutcome({ reqId, workspace, signal })
    if (ciBlocked) return ciBlocked
    if (
      !governed.repaired &&
      this.canSelfVerify({ analysis, plan, candidate, reports: developed.reports })
    ) {
      const inactive = this.inactiveReason(reqId, plan.requirementVersion)
      if (inactive !== null) return { state: 'failed', detail: inactive }
      const reportPath = this.recordSelfVerification(reqId, plan, candidate, developed.reports)
      const commit = await this.commitCandidate({
        reqId,
        plan,
        candidate,
        requirementTitle: requirementTitle(requirement),
      })
      if (!commit.ok) {
        if (this.deps.repo.getRequirement(reqId)?.status !== CANCELLED) {
          this.deps.repo.setStatus(reqId, 'blocked', `受控提交未完成：${commit.detail}`)
        }
        return { state: 'failed', detail: `受控提交未完成：${commit.detail}` }
      }
      this.deps.repo.setStatus(
        reqId,
        COMMITTED,
        `研发自测试通过并已提交 ${commit.commitSha.slice(0, 12)}；自验证证据 ${reportPath}`,
      )
      return {
        state: 'done',
        detail: `需求 ${reqId} 已完成研发自验证与提交：${commit.commitSha.slice(0, 12)}（研发选择 self）`,
      }
    }
    const verify = (verification: LegacyVerificationSession) =>
      this.verifyContinuousCandidate({ ...input, candidate, workspace, verification })
    if (input.verification) return verify(input.verification)
    const blocked = this.verificationEntryBlock({ reqId, plan, requirement, candidate })
    if (blocked) return blocked
    return this.withVerificationSession(
      { reqId, requirement, analysis, plan, signal, candidate },
      verify,
    )
  }

  async executeContinuousAdvance(
    reqId: string,
    signal: AbortSignal,
    requestId = '',
  ): Promise<{ state: 'done' | 'failed'; detail: string }> {
    const inputs = this.continuousInputs(reqId)
    if (!inputs.ok) return inputs.outcome
    const { requirement, analysis, admission } = inputs
    const authorizationSource = `system-admission:${admission.admissionId}`
    const requirementVersion = requirement.versions.length
    const acquired = await this.resolveDevSession({
      reqId,
      requirement,
      analysis,
      requirementVersion,
      requestKey: requestId || `advance-${randomUUID()}`,
      signal,
    })
    if (!acquired.ok) {
      if (acquired.state === 'busy') {
        this.deps.repo.setStatus(reqId, AWAITING_DEV_SESSION, acquired.detail)
        return { state: 'done', detail: acquired.detail }
      }
      const detail = `研发会话不可用：${acquired.detail}`
      this.deps.repo.setStatus(reqId, 'blocked', detail)
      return { state: 'failed', detail }
    }
    const workspaceInfo = {
      workspace: acquired.workspace,
      baselineCommit: acquired.baselineCommit,
      snapshotCommit: acquired.snapshotCommit,
      fresh: acquired.fresh,
    }
    const planRef: { plan: TaskPlan | null } = { plan: null }
    let outcome = '研发请求未正常结束'
    try {
      const blocker = this.repairBlocker(
        reqId,
        requirementVersion,
        acquired.sessionId,
        acquired.workspace,
      )
      if (blocker !== null) {
        outcome = blocker
        this.deps.repo.setStatus(reqId, 'blocked', blocker)
        return { state: 'failed', detail: blocker }
      }
      const result = await this.developInDevSession({
        reqId,
        requirement,
        analysis,
        authorizationSource,
        requestId,
        workspaceInfo,
        session: acquired.session,
        planRef,
        signal,
      })
      outcome = result.detail
      return result
    } catch (error) {
      outcome = `研发请求异常：${errorMessage(error)}`
      throw error
    } finally {
      await this.finishDevSession({
        reqId,
        requirementVersion,
        sessionId: acquired.sessionId,
        session: acquired.session,
        requirement,
        plan: planRef.plan,
        outcome,
      })
    }
  }

  private routingSelection(
    bound: RequirementDevSessionRecord | null,
    choice: OrchestratorChoice | null,
  ): { selectedSessionId: string | null; selectionReason: string; selectedBy: string } {
    if (choice) {
      const source = choice.source === 'model' ? 'orchestrator' : 'orchestrator:new'
      return {
        selectedSessionId: choice.sessionId,
        selectionReason: choice.reason,
        selectedBy: source,
      }
    }
    return {
      selectedSessionId: bound?.sessionId ?? null,
      selectionReason: bound?.reason ?? '',
      selectedBy: bound?.selectedBy ?? 'requirement-binding',
    }
  }

  private repairBlocker(
    reqId: string,
    requirementVersion: number,
    sessionId: string,
    workspace: string,
  ): string | null {
    const issue = this.deps.issues.latestOpen(reqId)
    if (!issue) return null
    const { repo } = this.deps
    const bound = repo.requirementDevSession(reqId, requirementVersion)
    const env = issue.evidence.environment
    const plan = repo.latestTaskPlan(reqId)
    if (!bound || bound.sessionId !== sessionId || env.devWorkspace !== workspace || !workspace) {
      return `问题单 ${issue.issueId} 原研发会话或工作区不匹配，保留现场等待核对`
    }
    if (
      issue.requirementId !== reqId ||
      issue.project !== this.deps.config.project ||
      !plan ||
      plan.requirementVersion !== requirementVersion ||
      env.requirementVersion !== requirementVersion ||
      env.planVersion !== plan.planVersion
    ) {
      return `问题单 ${issue.issueId} 与当前项目、需求或任务包版本不匹配`
    }
    return this.repairCandidateBlocker(issue, plan)
  }

  private repairCandidateBlocker(issue: RequirementIssue, plan: TaskPlan): string | null {
    const env = issue.evidence.environment
    const candidate = this.deps.repo.latestCodeCandidate(issue.requirementId, plan.planVersion)
    if (!candidate) {
      return `问题单 ${issue.issueId} 缺少匹配的当前候选，不能复用旧验证结果`
    }
    if (
      candidate.requirementVersion !== plan.requirementVersion ||
      candidate.candidateSha256 !== issue.candidateSha256 ||
      env.candidateSha256 !== issue.candidateSha256
    ) {
      this.deps.issues.updateStatus(
        issue.issueId,
        ISSUE_RESOLVED,
        this.deps.now(),
        '候选已更新，旧问题单不再用于修复',
      )
      return null
    }
    return null
  }

  private async resolveDevSession(input: {
    reqId: string
    requirement: Requirement
    analysis: RequirementAnalysis
    requirementVersion: number
    requestKey: string
    signal: AbortSignal
  }): Promise<AcquireDevSessionResult> {
    const { reqId, requirement, analysis, requirementVersion, requestKey, signal } = input
    const bound = this.deps.repo.requirementDevSession(reqId, requirementVersion)
    const repair = this.deps.issues.latestOpen(reqId)
    if (repair && !bound) {
      return {
        ok: false,
        state: 'unavailable',
        sessionId: '',
        detail: `问题单 ${repair.issueId} 缺少原研发会话绑定，不能自动改派`,
      }
    }
    const choice =
      bound === null
        ? await this.deps.orchestrator.choose({
            requirement,
            analysis,
            signal,
          })
        : null
    const selection = this.routingSelection(bound, choice)
    const acquire = (
      sessionId: string | null,
      overrides: { reason?: string; allowRebind?: boolean } = {},
    ) =>
      this.deps.devSessions.acquire({
        reqId,
        requirementVersion,
        ...selection,
        selectedSessionId: sessionId,
        selectionReason: overrides.reason ?? selection.selectionReason,
        requestId: requestKey,
        signal,
        allowRebind: overrides.allowRebind === true,
      })
    const first = await acquire(selection.selectedSessionId)
    if (first.ok || first.state === 'busy' || repair) return first
    for (const alternative of choice?.alternatives ?? []) {
      const retried = await acquire(alternative, {
        reason: `${selection.selectionReason}；选中的会话不可用（${first.detail}），改用备选会话`,
      })
      if (retried.ok || retried.state === 'busy') return retried
    }
    return acquire(null, { allowRebind: true })
  }
}
