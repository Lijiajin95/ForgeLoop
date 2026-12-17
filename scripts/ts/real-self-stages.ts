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
