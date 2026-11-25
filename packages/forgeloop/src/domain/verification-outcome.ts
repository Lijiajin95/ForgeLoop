export interface VerificationOutcomeFacts {
  readonly reportedPassed: boolean
  readonly blocking?: readonly string[]
  readonly scenarioFailed?: boolean
  readonly failedCommands?: readonly string[]
  readonly coverageIssues?: readonly string[]
  readonly evidenceIssues?: readonly string[]
  readonly integrityIssues?: readonly string[]
  readonly controlIssues?: readonly string[]
}

export interface VerificationOutcome {
  readonly verdict: 'pass' | 'block'
  readonly blocking: string[]
}

function list<T>(value: readonly T[] | undefined): readonly T[] {
  return value ?? []
}

export function decideVerificationOutcome(facts: VerificationOutcomeFacts): VerificationOutcome {
  const integrityIssues = list(facts.integrityIssues)
  const controlIssues = list(facts.controlIssues)
  const evidenceIssues = list(facts.evidenceIssues)
  const failedCommands = list(facts.failedCommands)
  const coverageIssues = list(facts.coverageIssues)
  const scenarioBlocking = facts.scenarioFailed === true ? ['报告存在未通过的测试场景'] : []
  const blocking = [
    ...list(facts.blocking),
    ...integrityIssues,
    ...controlIssues,
    ...evidenceIssues,
    ...scenarioBlocking,
    ...failedCommands.map((failure) => `测试命令失败：${failure}`),
    ...coverageIssues,
  ]
  const passed =
    facts.reportedPassed &&
    scenarioBlocking.length === 0 &&
    failedCommands.length === 0 &&
    coverageIssues.length === 0 &&
    evidenceIssues.length === 0 &&
    integrityIssues.length === 0 &&
    controlIssues.length === 0
  return { verdict: passed ? 'pass' : 'block', blocking }
}

export interface CandidateIntegrityFactsInput {
  readonly expectedHead: string
  readonly actualHead: string
  /** 测试结束后的工作区改动路径（已归一化为 `/`）。 */
  readonly changes: readonly string[]
  readonly allowedPrefix: string
}

export interface CandidateIntegrityFacts {
  readonly headChanged: boolean
  readonly outside: string[]
}

export function candidateIntegrityFacts(
  input: CandidateIntegrityFactsInput,
): CandidateIntegrityFacts {
  return {
    headChanged: input.actualHead !== input.expectedHead,
    outside: input.changes.filter((path) => !path.startsWith(input.allowedPrefix)),
  }
}

export interface VerificationReuseFacts {
  readonly attempts: number
  readonly latest: {
    readonly verdict: 'pass' | 'block'
    readonly failureKind: string
    readonly attemptNumber: number
    readonly blocking: string
    readonly reportSha256: string
    readonly requirementVersion: number
    readonly candidateSha256: string
  } | null
  readonly current: {
    readonly requirementVersion: number
    readonly candidateSha256: string
  }
  readonly verificationMaterialValid: boolean
  readonly business: {
    readonly verdict: 'pass' | 'block'
    readonly verificationSha256: string
    readonly materialValid: boolean
  } | null
  readonly maxAttempts: number
  readonly retryableKinds: readonly string[]
}

export type VerificationReuse =
  | { readonly action: 'reuse'; readonly detail: string }
  | { readonly action: 'review'; readonly detail: string }
  | { readonly action: 'retry'; readonly detail: string }
  | { readonly action: 'failed'; readonly detail: string }

export function decideVerificationReuse(facts: VerificationReuseFacts): VerificationReuse {
  const { latest, current, business } = facts
  if (!latest) return { action: 'retry', detail: '没有可复用的验证记录；开始独立测试' }
  if (latest.verdict === 'pass') {
    if (latest.requirementVersion !== current.requirementVersion) {
      return {
        action: 'retry',
        detail: `已有报告绑定需求 v${latest.requirementVersion}，当前为 v${current.requirementVersion}；旧报告只作历史，需重新验证`,
      }
    }
    if (latest.candidateSha256 !== current.candidateSha256) {
      return {
        action: 'retry',
        detail: '已有报告绑定其他候选；旧报告只作历史，需重新验证',
      }
    }
    if (!facts.verificationMaterialValid) {
      return { action: 'failed', detail: '独立测试报告文件缺失或摘要不一致；需重新验证' }
    }
    if (!business) {
      return {
        action: 'review',
        detail: '技术测试已通过但缺少本轮业务验收；进入业务复核，不直接返回完成',
      }
    }
    if (business.verificationSha256 !== latest.reportSha256) {
      return {
        action: 'review',
        detail: '业务验收引用旧验证报告摘要；需按当前报告重新验收',
      }
    }
    if (!business.materialValid) {
      return { action: 'review', detail: '业务验收报告文件缺失或摘要不一致；需重新验收' }
    }
    if (business.verdict === 'block') {
      return {
        action: 'failed',
        detail: '业务验收已阻断当前候选；需修复后产生新候选再验证',
      }
    }
    return {
      action: 'reuse',
      detail: `候选 ${latest.candidateSha256.slice(0, 16)}… 已通过独立测试（业务验收已通过），可复用本轮报告`,
    }
  }
  const retryable =
    facts.retryableKinds.includes(latest.failureKind) && facts.attempts < facts.maxAttempts
  return retryable
    ? { action: 'retry', detail: '同一候选的独立测试可复验' }
    : {
        action: 'failed',
        detail: `候选 ${latest.candidateSha256.slice(0, 16)}… 的独立测试已阻断（尝试 ${latest.attemptNumber}，${latest.failureKind || '未分类'}）：${latest.blocking || '未记录阻塞原因'}；需修复后产生新候选再验证`,
      }
}
