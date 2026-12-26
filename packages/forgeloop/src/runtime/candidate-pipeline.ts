import { parseJsonObject } from '../domain/json.js'
import {
  cpSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { basename, join } from 'node:path'
import { candidatesDir } from '../config.js'
import type { ForgeLoopConfig } from '../config.js'
import { sha256OfBytes, sha256OfText } from '../domain/delivery.js'
import { verificationBlocking } from './service-helpers.js'
import { linkDependencyLayout } from './workspace-modules.js'
import type { Requirement } from '../domain/requirement.js'
import { candidateAcceptanceBinding } from './acceptance-binding.js'
import { runCommand } from './workspace.js'
import { clipText, loggerFor, redactText } from './log.js'
import type { Repository, VerificationRecord, BusinessReviewRecord } from '../records/repository.js'
import { authorizePlan, type TaskPlan } from '../domain/task-plan.js'
import type { StatusBoardView } from './board.js'
import { type BuildMaterialsInput, type BuildMaterialsResult } from './build-materials.js'
import type { OperationResult } from './operation-result.js'
import { fail, ok } from './operation-result.js'
import type { CodeCandidateRecord, RequirementCommitRecord } from '../records/repository.js'

export interface AdmittedDelivery {
  plan: TaskPlan
  candidate: CodeCandidateRecord | null
  verification: VerificationRecord | null
  review: BusinessReviewRecord | null
  commit: RequirementCommitRecord | null
}

export interface CandidatePipelineDeps {
  config: ForgeLoopConfig
  repo: Repository
  now: () => string
  validateBuildMaterials: (input: BuildMaterialsInput) => Promise<BuildMaterialsResult>
  currentAdmission: (reqId: string) => ReturnType<Repository['latestAdmission']>
  candidateIdentity: (plan: TaskPlan, artifacts: ReturnType<Repository['taskArtifacts']>) => string
  statusBoard: (limit?: number, query?: string) => StatusBoardView
}

export class CandidatePipeline {
  constructor(private readonly deps: CandidatePipelineDeps) {}

  admittedDelivery(reqId: string): {
    plan: TaskPlan
    candidate: ReturnType<Repository['latestCodeCandidate']>
    verification: ReturnType<Repository['verificationForCandidate']>
    review: ReturnType<Repository['businessReviewForCandidate']>
    commit: ReturnType<Repository['commitForCandidate']>
  } | null {
    if (!this.deps.currentAdmission(reqId)) return null
    const plans = this.deps.repo.taskPlans(reqId)
    for (const plan of [...plans].reverse()) {
      const candidate = this.deps.repo.latestCodeCandidate(reqId, plan.planVersion)
      if (!candidate) continue
      const verification = this.deps.repo.verificationForCandidate(
        reqId,
        plan.planVersion,
        candidate.candidateSha256,
      )
      const review = this.deps.repo.businessReviewForCandidate(
        reqId,
        plan.planVersion,
        candidate.candidateSha256,
      )
      const commit = this.deps.repo.commitForCandidate(
        reqId,
        plan.planVersion,
        candidate.candidateSha256,
      )
      return { plan, candidate, verification, review, commit }
    }
    return null
  }

  protectedFileHashes(root: string, files: readonly string[]): Map<string, string> {
    const hashes = new Map<string, string>()
    for (const file of files) {
      const path = join(root, file)
      if (!existsSync(path)) {
        hashes.set(file, '')
        continue
      }
      hashes.set(file, sha256OfBytes(readFileSync(path)))
    }
    return hashes
  }

  protectedFilesChanged(
    root: string,
    before: ReadonlyMap<string, string>,
    ignored: readonly string[],
  ): string[] {
    const ignoredSet = new Set(ignored)
    const changed: string[] = []
    for (const [file, hash] of before) {
      if (ignoredSet.has(file)) continue
      const path = join(root, file)
      const now = existsSync(path) ? sha256OfBytes(readFileSync(path)) : ''
      if (now !== hash) changed.push(file)
    }
    return changed
  }

  buildReadiness(delivery: AdmittedDelivery, version: string | undefined): OperationResult | null {
    return this.buildInputs(delivery, version).failure
  }

  private buildInputs(
    delivery: AdmittedDelivery,
    version: string | undefined,
  ):
    | { failure: OperationResult }
    | {
        failure: null
        candidate: CodeCandidateRecord
        verification: VerificationRecord
        review: BusinessReviewRecord
      } {
    const { candidate, verification, review } = delivery
    if (!candidate || !verification || verification.verdict !== 'pass') {
      return { failure: fail('verification_required', '候选没有通过的独立测试；不能构建') }
    }
    if (!review || review.verdict !== 'pass') {
      return { failure: fail('business_review_required', '候选没有通过的业务验收；不能构建') }
    }
    const configured =
      this.deps.config.candidateBuildCommand.length > 0 &&
      this.deps.config.candidatePackageCommand.length > 0 &&
      Boolean(this.deps.config.candidateArtifactPath)
    if (!configured) {
      return {
        failure: fail(
          'candidate_not_configured',
          '未配置 candidateBuildCommand / candidatePackageCommand / candidateArtifactPath',
        ),
      }
    }
    if (version !== undefined && !/^\d+\.\d+\.\d+$/.test(version)) {
      return {
        failure: fail('version_invalid', `候选版本必须是 x.y.z，实际 ${JSON.stringify(version)}`),
      }
    }
    return { failure: null, candidate, verification, review }
  }

  private async buildAdmittedCandidate(input: {
    reqId: string
    by: string
    version?: string
  }): Promise<OperationResult> {
    const delivery = this.admittedDelivery(input.reqId)
    if (!delivery) return fail('candidate_missing', `需求 ${input.reqId} 没有可构建的新链路候选`)
    const { plan, commit } = delivery
    const checked = this.buildInputs(delivery, input.version)
    if (checked.failure !== null) return checked.failure
    const { candidate, verification, review } = checked
    const materials = await this.deps.validateBuildMaterials({
      reqId: input.reqId,
      plan,
      verification,
      review,
      commit,
      candidate,
      requireCommit: true,
    })
    if (!materials.ok) return fail(materials.code, materials.message)
    const prepared = await this.prepareCandidateBuild(input, {
      plan,
      candidate,
      verification,
      materials,
    })
    if (!prepared.ok) return prepared.result
    const { dir, source, packageVersion } = prepared
    const artifact = this.readCandidateArtifact(dir, packageVersion)
    if (!artifact.ok) return artifact.result
    const { artifactSha, tarball, files, gitHead, builtAt } = artifact.value
    const buildDir = join(candidatesDir(this.deps.config, input.reqId, plan.planVersion), 'build')
    mkdirSync(buildDir, { recursive: true })
    const recordPath = join(buildDir, 'candidate-build.json')
    const record = {
      kind: 'candidate-build',
      reqId: input.reqId,
      planVersion: plan.planVersion,
      candidateSha256: candidate.candidateSha256,
      verificationSha256: verification.reportSha256,
      packageVersion,
      artifactSha256: artifactSha,
      tarball,
      files,
      gitHead,
      builtAt: builtAt || this.deps.now(),
      commitSha: commit?.commitSha ?? '',
      sourceWorkspace: source,
      at: this.deps.now(),
    }
    writeFileSync(recordPath, `${JSON.stringify(record, null, 2)}\n`, 'utf8')
    this.deps.repo.recordCandidateBuild({
      reqId: input.reqId,
      planVersion: plan.planVersion,
      candidateSha256: candidate.candidateSha256,
      verificationSha256: verification.reportSha256,
      packageVersion,
      artifactSha256: artifactSha,
      tarball,
      files,
      gitHead,
      builtAt: record.builtAt,
      evidenceDir: dir,
    })
    return ok(`已从准入候选构建安装包 ${packageVersion}（sha256 ${artifactSha.slice(0, 16)}…）`, {
      sha256: artifactSha,
      tarball,
      files,
      evidenceDir: dir,
      packageVersion,
      candidateSha256: candidate.candidateSha256,
      verificationSha256: verification.reportSha256,
      commitSha: commit?.commitSha ?? '',
      recordPath,
    })
  }

  private patchCandidateVersion(dir: string, version: string | undefined): OperationResult | null {
    if (version === undefined) return null
    const relative = this.deps.config.candidateVersionFile
    if (!relative) return null
    const packageJsonPath = join(dir, relative)
    if (!existsSync(packageJsonPath)) {
      return fail('package_missing', `候选副本缺少版本清单 ${packageJsonPath}`)
    }
    const packageJson = parseJsonObject(readFileSync(packageJsonPath, 'utf8'))
    packageJson['version'] = version
    writeFileSync(packageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`, 'utf8')
    return null
  }

  private candidateVersionOf(
    dir: string,
    version: string | undefined,
  ): { ok: true; packageVersion: string } | { ok: false; result: OperationResult } {
    const relative = this.deps.config.candidateVersionFile
    if (!relative) return { ok: true, packageVersion: version ?? '' }
    const packageJsonPath = join(dir, relative)
    if (!existsSync(packageJsonPath)) {
      return {
        ok: false,
        result: fail('package_missing', `候选副本缺少版本清单 ${packageJsonPath}`),
      }
    }
    const packageJson = parseJsonObject(readFileSync(packageJsonPath, 'utf8'))
    const packageVersion = typeof packageJson['version'] === 'string' ? packageJson['version'] : ''
    if (!packageVersion) {
      return {
        ok: false,
        result: fail('package_missing', `候选版本清单缺少版本号：${packageJsonPath}`),
      }
    }
    return { ok: true, packageVersion }
  }

  async prepareCandidateBuild(
    input: { reqId: string; version?: string },
    context: {
      plan: TaskPlan
      candidate: CodeCandidateRecord
      verification: VerificationRecord
      materials: { diffPath: string; protectedFiles: string[] }
    },
  ): Promise<
    | { ok: true; dir: string; source: string; packageVersion: string; log: string }
    | { ok: false; result: OperationResult }
  > {
    const { plan, candidate, verification, materials } = context
    const source = join(verification.evidenceDir, 'workspace')
    const dir = candidatesDir(this.deps.config, input.reqId, plan.planVersion)
    const diffText = readFileSync(materials.diffPath, 'utf8')
    rmSync(dir, { recursive: true, force: true })
    cpSync(source, dir, { recursive: true })
    writeFileSync(join(dir, basename(candidate.diffPath)), diffText, 'utf8')
    rmSync(join(dir, 'node_modules'), { recursive: true, force: true })
    const linkError = linkDependencyLayout(this.deps.config.projectPath, dir)
    if (linkError) return { ok: false, result: fail('candidate_env_unavailable', linkError) }
    const versionError = this.patchCandidateVersion(dir, input.version)
    if (versionError) return { ok: false, result: versionError }
    const versioned = this.candidateVersionOf(dir, input.version)
    if (!versioned.ok) return { ok: false, result: versioned.result }
    const packageVersion = versioned.packageVersion
    const buildIgnore =
      input.version !== undefined && this.deps.config.candidateVersionFile
        ? [this.deps.config.candidateVersionFile]
        : []
    const protectedBefore = this.protectedFileHashes(dir, materials.protectedFiles)
    const log: string[] = []
    for (const [label, command] of [
      ['build', this.deps.config.candidateBuildCommand],
      ['package', this.deps.config.candidatePackageCommand],
    ] as const) {
      const [executable, ...args] = command
      if (executable === undefined || executable === '') {
        return {
          ok: false,
          result: fail('candidate_command_missing', `${label} 命令为空`),
        }
      }
      const result = await runCommand(
        executable,
        args,
        dir,
        this.deps.config.formalTestTimeoutSeconds * 1000,
      )
      if (this.deps.config.logging.level === 'debug') {
        loggerFor(this.deps.config).debug('command.end', {
          event: 'command.end',
          label,
          argv: command,
          exitCode: result.code,
          output: clipText(redactText(`${result.stdout}\n${result.stderr}`)),
        })
      }
      log.push(
        `=== ${label} (exit ${result.code})\n$ ${command.join(' ')}\n${result.stdout}\n${result.stderr}`,
      )
      if (result.code !== 0) {
        this.writeBuildLog(dir, log)
        return {
          ok: false,
          result: fail(
            'candidate_build_failed',
            `候选包 ${label} 失败（退出码 ${result.code}）；日志 ${join(dir, 'candidate-build.log')}`,
          ),
        }
      }
      const changed = this.protectedFilesChanged(dir, protectedBefore, buildIgnore)
      if (changed.length > 0) {
        this.writeBuildLog(dir, log)
        return {
          ok: false,
          result: fail(
            'candidate_content_changed',
            `候选构建过程修改了受保护内容：${changed.join('、')}；旧验证不能沿用，必须重新验证`,
          ),
        }
      }
    }
    this.writeBuildLog(dir, log)
    return { ok: true, dir, source, packageVersion, log: log.join('\n') }
  }

  readCandidateArtifact(
    dir: string,
    packageVersion: string,
  ):
    | {
        ok: true
        value: {
          artifactSha: string
          tarball: string
          files: string[]
          gitHead: string
          builtAt: string
        }
      }
    | { ok: false; result: OperationResult } {
    const artifactPath = join(dir, this.deps.config.candidateArtifactPath)
    if (!existsSync(artifactPath)) {
      return {
        ok: false,
        result: fail('artifact_missing', `打包完成但没有找到产物清单 ${artifactPath}`),
      }
    }
    const artifact = parseJsonObject(readFileSync(artifactPath, 'utf8'))
    const artifactSha256 = typeof artifact['sha256'] === 'string' ? artifact['sha256'] : ''
    const artifactTarball = typeof artifact['tarball'] === 'string' ? artifact['tarball'] : ''
    const artifactVersion = typeof artifact['version'] === 'string' ? artifact['version'] : ''
    const artifactFiles = Array.isArray(artifact['files'])
      ? artifact['files'].filter((file): file is string => typeof file === 'string')
      : []
    if (!artifactSha256 || !artifactTarball) {
      return {
        ok: false,
        result: fail('artifact_malformed', `产物清单缺少 sha256/tarball：${artifactPath}`),
      }
    }
    if (artifactVersion && artifactVersion !== packageVersion) {
      return {
        ok: false,
        result: fail(
          'artifact_version_mismatch',
          `产物版本 ${artifactVersion} 与包清单 ${packageVersion} 不一致`,
        ),
      }
    }
    const artifactSha = sha256OfBytes(readFileSync(artifactTarball))
    if (artifactSha !== artifactSha256) {
      return {
        ok: false,
        result: fail(
          'artifact_mismatch',
          `产物摘要与清单不一致：清单 ${artifactSha256}，实际 ${artifactSha}`,
        ),
      }
    }
    return {
      ok: true,
      value: {
        artifactSha,
        tarball: artifactTarball,
        files: artifactFiles,
        gitHead: typeof artifact['gitHead'] === 'string' ? artifact['gitHead'] : '',
        builtAt: typeof artifact['builtAt'] === 'string' ? artifact['builtAt'] : '',
      },
    }
  }

  async buildCandidate(input: {
    reqId: string
    by: string
    version?: string
  }): Promise<OperationResult> {
    const requirement = this.deps.repo.getRequirement(input.reqId)
    if (!requirement) return fail('not_found', `未找到需求 ${input.reqId}`)
    if (!this.deps.currentAdmission(input.reqId)) {
      return fail('not_admitted', '需求未准入；旧构建路径已停用，请先完成系统准入')
    }
    return this.buildAdmittedCandidate(input)
  }

  private writeBuildLog(dir: string, log: readonly string[]): void {
    const path = join(dir, 'candidate-build.log')
    writeFileSync(path, redactText(log.join('\n')), 'utf8')
    try {
      chmodSync(path, 0o600)
    } catch {
      // Windows 上无 POSIX 权限位。
    }
  }

  private businessReviewGuard(review: BusinessReviewRecord): OperationResult | null {
    if (!this.businessReviewMaterialValid(review)) {
      return fail('business_review_invalid', '业务终审报告文件缺失或摘要不一致；不能验收')
    }
    if (review.verdict === 'pass') return null
    return fail(
      'business_review_blocked',
      `业务终审未通过：${verificationBlocking(review.reportJson)}`,
    )
  }

  private businessReviewMaterialValid(record: {
    reportPath: string
    reportSha256: string
  }): boolean {
    return (
      existsSync(record.reportPath) &&
      sha256OfText(readFileSync(record.reportPath, 'utf8')) === record.reportSha256
    )
  }

  private acceptanceReview(
    reqId: string,
    plan: TaskPlan,
    requirement: Requirement,
    identity: string,
  ):
    | { ok: true; verification: VerificationRecord; businessReview: BusinessReviewRecord }
    | { ok: false; result: OperationResult } {
    const verification = this.deps.repo.verification(reqId, plan.planVersion)
    if (!verification) {
      return {
        ok: false,
        result: fail(
          'verification_required',
          `需求 ${reqId} 尚未完成测试 Agent 的独立测试；不能验收`,
        ),
      }
    }
    if (
      verification.candidateSha256 !== identity ||
      verification.requirementVersion !== requirement.versions.length
    ) {
      return {
        ok: false,
        result: fail(
          'verification_stale',
          '独立测试结论绑定的候选或需求版本与当前材料不一致；必须对当前候选重新验证后再验收',
        ),
      }
    }
    if (
      !existsSync(verification.reportPath) ||
      sha256OfText(readFileSync(verification.reportPath, 'utf8')) !== verification.reportSha256
    ) {
      return {
        ok: false,
        result: fail('verification_invalid', '独立测试报告文件缺失或摘要不一致；不能验收'),
      }
    }
    if (verification.verdict !== 'pass') {
      return {
        ok: false,
        result: fail(
          'verification_blocked',
          `独立测试未通过：${verificationBlocking(verification.reportJson)}`,
        ),
      }
    }
    const businessReview = this.deps.repo.businessReviewForCandidate(
      reqId,
      plan.planVersion,
      identity,
    )
    if (!businessReview) {
      return {
        ok: false,
        result: fail(
          'business_review_required',
          `需求 ${reqId} 尚未完成测试 Agent 的业务终审；不能验收`,
        ),
      }
    }
    if (
      businessReview.verificationSha256 !== verification.reportSha256 ||
      businessReview.requirementVersion !== requirement.versions.length
    ) {
      return {
        ok: false,
        result: fail(
          'business_review_stale',
          '业务终审绑定的验证或需求版本与当前材料不一致；必须重新终审',
        ),
      }
    }
    const reviewBlocked = this.businessReviewGuard(businessReview)
    if (reviewBlocked) return { ok: false, result: reviewBlocked }
    return { ok: true, verification, businessReview }
  }

  private acceptanceIdentity(
    reqId: string,
    plan: TaskPlan,
    artifacts: ReturnType<Repository['taskArtifacts']>,
    admitted: boolean,
  ): { ok: true; identity: string } | { ok: false; result: OperationResult } {
    const aggregate = this.deps.candidateIdentity(plan, artifacts)
    if (!admitted) return { ok: true, identity: aggregate }
    const latestCode = this.deps.repo.latestCodeCandidate(reqId, plan.planVersion)
    if (!latestCode) {
      return {
        ok: false,
        result: fail('candidate_missing', `需求 ${reqId} 还没有候选 diff；不能验收`),
      }
    }
    return { ok: true, identity: latestCode.candidateSha256 }
  }

  private acceptanceInputs(
    reqId: string,
    requirement: Requirement,
  ):
    | {
        ok: true
        latestPlan: TaskPlan
        artifacts: ReturnType<Repository['taskArtifacts']>
        identity: string
        verification: VerificationRecord
        businessReview: BusinessReviewRecord
      }
    | { ok: false; result: OperationResult } {
    const latestPlan = this.deps.repo.latestTaskPlan(reqId)
    if (!latestPlan) return { ok: false, result: fail('plan_missing', `需求 ${reqId} 没有任务包`) }
    const approval = this.deps.repo.planApproval(reqId, latestPlan.planVersion)
    // 不再要求旧的任务包批准。没有当前准入时才回退到旧批准校验。
    const admitted = this.deps.currentAdmission(reqId) !== null
    if (!admitted) {
      const authorization = authorizePlan(latestPlan, approval)
      if (authorization.status !== 'approved') {
        return { ok: false, result: fail('plan_not_approved', authorization.reason) }
      }
    }
    if (latestPlan.requirementVersion !== requirement.versions.length) {
      return {
        ok: false,
        result: fail('stale_requirement', '任务包所依据的需求版本已过期；需要重新规划并批准'),
      }
    }
    const artifacts = this.deps.repo.taskArtifacts(reqId, latestPlan.planVersion)
    const missing = latestPlan.tasks.filter(
      (task) => !artifacts.some((artifact) => artifact.taskId === task.taskId),
    )
    if (missing.length > 0) {
      return {
        ok: false,
        result: fail(
          'not_delivered',
          `仍有任务未交付：${missing.map((task) => task.taskId).join('、')}`,
        ),
      }
    }
    const resolved = this.acceptanceIdentity(reqId, latestPlan, artifacts, admitted)
    if (!resolved.ok) return { ok: false, result: resolved.result }
    const identity = resolved.identity
    const reviewed = this.acceptanceReview(reqId, latestPlan, requirement, identity)
    if (!reviewed.ok) return { ok: false, result: reviewed.result }
    const { verification, businessReview } = reviewed
    return { ok: true, latestPlan, artifacts, identity, verification, businessReview }
  }

  accept(input: {
    reqId: string
    by: string
    source: string
    artifactSha256?: string
  }): OperationResult {
    const requirement = this.deps.repo.getRequirement(input.reqId)
    if (!requirement) return fail('not_found', `未找到需求 ${input.reqId}`)
    const inputs = this.acceptanceInputs(input.reqId, requirement)
    if (!inputs.ok) return inputs.result
    const { latestPlan, verification, businessReview } = inputs
    const candidate = this.deps.repo.candidate(input.reqId, latestPlan.planVersion)
    if (candidate) {
      if (input.artifactSha256 === undefined || input.artifactSha256 === '') {
        return fail(
          'artifact_required',
          `需求 ${input.reqId} 已构建候选包 ${candidate.sha256.slice(0, 16)}…；验收必须显式给出产物 SHA256`,
        )
      }
      if (candidate.sha256 !== input.artifactSha256) {
        return fail(
          'artifact_mismatch',
          '给出的产物摘要与候选包记录不一致；原验收不能绑定另一个产物',
        )
      }
    }
    if (this.deps.currentAdmission(input.reqId) === null) {
      return fail('not_admitted', '需求未准入；旧整体验收已停用，请通过准入链路完成验收')
    }
    const commit = this.deps.repo.commitForCandidate(
      input.reqId,
      latestPlan.planVersion,
      inputs.identity,
    )
    if (!commit) {
      return fail('not_committed', `需求 ${input.reqId} 尚无受控提交；不能验收`)
    }
    const binding = candidateAcceptanceBinding({
      requirementVersion: requirement.versions.length,
      candidateSha256: inputs.identity,
      verificationSha256: verification.reportSha256,
      businessReviewSha256: businessReview.reportSha256,
      commitSha: commit.commitSha,
      artifactSha256: input.artifactSha256,
    })
    const fingerprint = sha256OfText(JSON.stringify(binding))
    this.deps.repo.recordAcceptance({
      reqId: input.reqId,
      acceptedBy: input.by,
      source: input.source,
      fingerprint,
      now: this.deps.now(),
    })
    return ok(`需求 ${input.reqId} 已通过整体验收；材料指纹 ${fingerprint.slice(0, 16)}…`, {
      fingerprint,
      binding,
    })
  }
}
