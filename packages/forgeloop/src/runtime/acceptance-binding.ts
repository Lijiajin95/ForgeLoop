import type { Repository } from '../records/repository.js'
import type { TaskPlan } from '../domain/task-plan.js'
import type { VerificationRecord } from '../records/repository.js'
import type { BusinessReviewRecord } from '../records/repository.js'
import { RuleViolationError } from '../domain/errors.js'
import { candidateIdentityOf, sha256OfText } from '../domain/delivery.js'

export interface AcceptanceBindingInput {
  readonly plan: TaskPlan
  readonly artifacts: ReturnType<Repository['taskArtifacts']>
  readonly verification: VerificationRecord
  readonly businessReview: BusinessReviewRecord & object
  readonly artifactSha256?: string | undefined
  readonly candidateSha256: string
}

export function buildAcceptanceBinding(input: AcceptanceBindingInput) {
  const { plan, artifacts, verification, businessReview, artifactSha256, candidateSha256 } = input
  const ordered = plan.tasks.map((task) => {
    const artifact = artifacts.find((candidate) => candidate.taskId === task.taskId)
    if (!artifact) throw new RuleViolationError(`任务 ${task.taskId} 缺少交付产物`)
    return artifact
  })
  return {
    candidateSha256,
    testEvidenceSha256: sha256OfText(
      ordered.map((artifact) => artifact.testEvidenceSha256).join(':'),
    ),
    reviewSha256: sha256OfText(ordered.map((artifact) => artifact.reviewSha256).join(':')),
    verificationSha256: verification.reportSha256,
    verificationCandidateSha256: verification.candidateSha256,
    businessReviewSha256: businessReview.reportSha256,
    artifactSha256: artifactSha256 ?? '',
    baselineCommit: ordered[0]?.baselineCommit ?? '',
  }
}

export interface CandidateAcceptanceInput {
  readonly requirementVersion: number
  readonly candidateSha256: string
  readonly verificationSha256: string
  readonly businessReviewSha256: string
  readonly commitSha: string
  readonly artifactSha256?: string | undefined
}

export function candidateAcceptanceBinding(input: CandidateAcceptanceInput) {
  return {
    mode: 'candidate',
    requirementVersion: input.requirementVersion,
    candidateSha256: input.candidateSha256,
    verificationSha256: input.verificationSha256,
    businessReviewSha256: input.businessReviewSha256,
    commitSha: input.commitSha,
    artifactSha256: input.artifactSha256 ?? '',
  }
}

export function candidateAcceptanceFingerprints(
  repo: Repository,
  reqId: string,
  artifactSha256: string,
): string[] {
  const build = repo.latestCandidateBuild(reqId)
  if (!build) return []
  const requirement = repo.getRequirement(reqId)
  const verification = repo.verificationForCandidate(
    reqId,
    build.planVersion,
    build.candidateSha256,
  )
  const businessReview = repo.businessReviewForCandidate(
    reqId,
    build.planVersion,
    build.candidateSha256,
  )
  const commit = repo.commitForCandidate(reqId, build.planVersion, build.candidateSha256)
  if (!requirement || !verification || !businessReview || !commit) return []
  const base = {
    requirementVersion: requirement.versions.length,
    candidateSha256: build.candidateSha256,
    verificationSha256: verification.reportSha256,
    businessReviewSha256: businessReview.reportSha256,
    commitSha: commit.commitSha,
  }
  const fingerprints = new Set<string>()
  for (const digest of ['', artifactSha256]) {
    fingerprints.add(
      sha256OfText(JSON.stringify(candidateAcceptanceBinding({ ...base, artifactSha256: digest }))),
    )
  }
  return [...fingerprints]
}

export function expectedAcceptanceFingerprints(
  repo: Repository,
  reqId: string,
  artifactSha256: string,
): string[] {
  const candidate = candidateAcceptanceFingerprints(repo, reqId, artifactSha256)
  if (candidate.length > 0) return candidate
  return legacyAcceptanceFingerprints(repo, reqId, artifactSha256)
}

function legacyAcceptanceFingerprints(
  repo: Repository,
  reqId: string,
  artifactSha256: string,
): string[] {
  const build = repo.latestCandidateBuild(reqId)
  if (!build) return []
  const plan = repo.taskPlan(reqId, build.planVersion)
  if (!plan) return []
  const artifacts = repo.taskArtifacts(reqId, build.planVersion)
  let bindingIdentity: string
  try {
    const ordered = plan.tasks.map((task) => {
      const artifact = artifacts.find((candidate) => candidate.taskId === task.taskId)
      if (!artifact) throw new RuleViolationError(`任务 ${task.taskId} 缺少交付产物`)
      return artifact
    })
    bindingIdentity = candidateIdentityOf({
      planVersion: plan.planVersion,
      requirementVersion: plan.requirementVersion,
      baselineCommit: ordered[0]?.baselineCommit ?? '',
      candidateHashes: ordered.map((artifact) => artifact.candidateSha256),
    })
  } catch {
    return []
  }
  const identity = build.candidateSha256
  const verification =
    repo.verificationForCandidate(reqId, build.planVersion, identity) ??
    repo.verification(reqId, build.planVersion)
  const businessReview = repo.businessReviewForCandidate(reqId, build.planVersion, identity)
  if (!verification || !businessReview) return []
  const fingerprints = new Set<string>()
  try {
    for (const digest of ['', artifactSha256]) {
      fingerprints.add(
        sha256OfText(
          JSON.stringify(
            buildAcceptanceBinding({
              plan,
              artifacts,
              verification,
              businessReview,
              ...(digest ? { artifactSha256: digest } : {}),
              candidateSha256: bindingIdentity,
            }),
          ),
        ),
      )
    }
  } catch {
    return []
  }
  return [...fingerprints]
}
