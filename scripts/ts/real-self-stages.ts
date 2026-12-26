import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { SubmissionDiagnostic } from './real-self-submit.ts'

export type SelfRunStage = 'tenant' | 'submission' | 'record_lookup'

export function stageLine(
  stage: SelfRunStage,
  submission?: SubmissionDiagnostic,
  at: Date = new Date(),
): string {
  return JSON.stringify({
    stage,
    at: at.toISOString(),
    ...(submission === undefined ? {} : { submission }),
  })
}

export function recordStage(
  reportsDir: string,
  stage: SelfRunStage,
  submission?: SubmissionDiagnostic,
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
