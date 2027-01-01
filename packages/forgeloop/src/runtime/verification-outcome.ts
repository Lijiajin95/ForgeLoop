import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Repository, VerificationRecord } from '../records/repository.js'
import type { BusinessReview } from '../domain/business-review.js'

import type { VerificationReport } from '../domain/verification.js'
import {
  candidateIntegrityFacts,
  decideVerificationOutcome,
} from '../domain/verification-outcome.js'
import { sha256OfText } from '../domain/delivery.js'
import { requireGit } from './workspace.js'
import { VERIFICATION_MATERIAL_DIR, workspaceChanges } from './service-helpers.js'

export function verificationVerdict(input: {
  report: VerificationReport
  failedCommands: readonly string[]
  coverageIssues: readonly string[]
  evidenceIssues: readonly string[]
  integrityIssues: readonly string[]
  controlIssues?: readonly string[]
}): { verdict: 'pass' | 'block'; blocking: string[] } {
  return decideVerificationOutcome({
    reportedPassed: input.report.verdict === 'pass',
    blocking: input.report.blocking,
    scenarioFailed: input.report.scenarios.some((scenario) => scenario.status === 'fail'),
    failedCommands: input.failedCommands,
    coverageIssues: input.coverageIssues,
    evidenceIssues: input.evidenceIssues,
    integrityIssues: input.integrityIssues,
    controlIssues: input.controlIssues ?? [],
  })
}

export async function verificationIntegrity(
  workspace: string,
  workspaceHead: string,
): Promise<
  | {
      ok: true
      integrityIssues: string[]
      afterHead: string
      afterChanges: string[]
      candidateContentSha256: string
    }
  | { ok: false; detail: string }
> {
  const afterHead = await requireGit(workspace, ['rev-parse', 'HEAD'])
  if (afterHead !== workspaceHead) {
    return {
      ok: false,
      detail: `验证期间候选提交发生变化（fail-closed）：${workspaceHead.slice(0, 12)} → ${afterHead.slice(0, 12)}`,
    }
  }
  const afterChanges = await workspaceChanges(workspace)
  const facts = candidateIntegrityFacts({
    expectedHead: workspaceHead,
    actualHead: afterHead,
    changes: afterChanges,
    allowedPrefix: VERIFICATION_MATERIAL_DIR,
  })
  const integrityIssues: string[] = []
  if (facts.outside.length > 0) {
    integrityIssues.push(`测试命令修改了固定候选：${facts.outside.join('、')}`)
  }
  return {
    ok: true,
    integrityIssues,
    afterHead,
    afterChanges,
    candidateContentSha256: sha256OfText(await requireGit(workspace, ['diff', 'HEAD', '--binary'])),
  }
}

interface ReportStore {
  repo: Repository
  now: () => string
}

interface ReportIdentity {
  reqId: string
  planVersion: number
  requirementVersion: number
  candidateSha256: string
  verdict: 'pass' | 'block'
  sessionId: string
}

export function writeReport(dir: string, name: string, report: object) {
  const reportPath = join(dir, name)
  const reportJson = JSON.stringify(report, null, 2) + '\n'
  writeFileSync(reportPath, reportJson, 'utf8')
  return { reportJson, reportPath, reportSha256: sha256OfText(reportJson) }
}

function recordFields(dir: string, name: string, report: ReportIdentity) {
  const { reqId, planVersion, requirementVersion, candidateSha256, verdict, sessionId } = report
  return {
    requirementId: reqId,
    planVersion,
    requirementVersion,
    candidateSha256,
    verdict,
    sessionId,
    ...writeReport(dir, name, report),
  }
}

export function saveVerification(
  store: ReportStore,
  dir: string,
  report: ReportIdentity & {
    workspaceSha256: string
    failureKind?: string
    blocking: readonly string[]
    attemptNumber: number
    previousAttemptId: string
  },
  attemptId?: string,
): VerificationRecord {
  const record = {
    ...recordFields(dir, 'verification.json', report),
    workspaceSha256: report.workspaceSha256,
    failureKind: report.failureKind ?? '',
    blocking: report.blocking,
    evidenceDir: dir,
    verifiedAt: store.now(),
    ...(attemptId === undefined ? {} : { attemptId }),
    attemptNumber: report.attemptNumber,
    previousAttemptId: report.previousAttemptId,
  }
  store.repo.recordVerification(record)
  return record
}

export function saveReview(
  store: ReportStore,
  dir: string,
  input: ReportIdentity & {
    verificationSha256: string
    review: BusinessReview
    blocking: readonly string[]
    evidenceReferences?: readonly {
      commandId: string
      exitCode: number | null
      logPath: string
      logSha256: string
      candidateSha256: string
      attemptId: string
    }[]
  },
) {
  const { review, evidenceReferences } = input
  const report = {
    kind: 'business-review',
    ...(evidenceReferences ? { attribution: review.attribution } : {}),
    reqId: input.reqId,
    planVersion: input.planVersion,
    requirementVersion: input.requirementVersion,
    candidateSha256: input.candidateSha256,
    verificationSha256: input.verificationSha256,
    verdict: input.verdict,
    summary: review.summary,
    findings: review.findings,
    blocking: input.blocking,
    scenarios: review.scenarios,
    acceptance: review.acceptance,
    businessRules: review.businessRules,
    exceptions: review.exceptions,
    ...(evidenceReferences ? {} : { points: review.points }),
    sessionId: input.sessionId,
    ...(evidenceReferences ? { evidenceReferences } : {}),
    at: store.now(),
  }
  const fields = recordFields(dir, 'business-review.json', report)
  store.repo.recordBusinessReview({
    ...fields,
    verificationSha256: report.verificationSha256,
    reviewedAt: store.now(),
  })
  return fields.reportPath
}
