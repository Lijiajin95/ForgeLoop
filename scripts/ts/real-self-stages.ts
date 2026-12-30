import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { safeDshCode, type SubmissionDiagnostic } from './real-self-submit.ts'

export type SelfRunStage =
  | 'snapshot'
  | 'dependencies'
  | 'package'
  | 'web_profile'
  | 'headless_profile'
  | 'coordinator'
  | 'tenant'
  | 'submission'
  | 'record_lookup'
type SubmissionStage = SubmissionDiagnostic & { readonly attempt?: number }

export function stageLine(
  stage: SelfRunStage,
  submission?: SubmissionStage,
  at: Date = new Date(),
): string {
  const time = at.toISOString()
  if (!submission) return JSON.stringify({ stage, at: time })
  const { kind, exitCode, signalled, toolObserved, idObserved, httpStatus, dshCode, attempt } =
    submission
  return JSON.stringify({
    stage,
    at: time,
    submission: {
      kind,
      exitCode,
      signalled,
      toolObserved,
      idObserved,
      httpStatus,
      dshCode: safeDshCode(dshCode),
      attempt,
    },
  })
}

export function recordStage(
  reportsDir: string,
  stage: SelfRunStage,
  submission?: SubmissionStage,
): string {
  mkdirSync(reportsDir, { recursive: true })
  const line = stageLine(stage, submission)
  appendFileSync(join(reportsDir, 'real-self-stages.jsonl'), `${line}\n`)
  return line
}

export function submissionPrompt(text: string, clientKey: string) {
  return [
    'You are running a ForgeLoop end-to-end check.',
    'Call the forgeloop_submit_requirement tool exactly once with these arguments:',
    `text: ${JSON.stringify(text)}`,
    `client_key: ${JSON.stringify(clientKey)}`,
    'After the tool returns, answer with the requirement id exactly as returned. Do not call other tools and do not modify files.',
  ].join('\n')
}
