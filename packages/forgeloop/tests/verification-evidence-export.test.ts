import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { verificationEvidenceFiles } from '../../../scripts/ts/verification-evidence.ts'

let base = ''
let root = ''

function makeFile(relative: string): void {
  const path = join(root, relative)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${relative}\n`)
}

afterEach(() => {
  if (base !== '') rmSync(base, { recursive: true, force: true })
  base = ''
  root = ''
})

describe('verification evidence export', () => {
  it('selects plan transcripts and evidence JSON while skipping workspace and command logs', () => {
    base = mkdtempSync(join(tmpdir(), 'forgeloop-evidence-'))
    root = join(base, 'verifications')
    for (const relative of [
      'req-1/v1/plan/verify-plan.jsonl',
      'req-1/v1/plan/verify-plan-a2.jsonl',
      'req-1/v1/plan/verify-plan-a3.jsonl',
      'req-1/v1/plan/verification-execution-retry.jsonl',
      'req-1/v1/plan/verification-execution.jsonl',
      'req-1/v1/plan/verification-plan.json',
      'req-1/v1/plan/notes.txt',
      'req-1/v1/candidate16/attempt-1/verification.json',
      'req-1/v1/candidate16/attempt-1/business-review.json',
      'req-1/v1/candidate16/attempt-1/candidate.json',
      'req-1/v1/candidate16/attempt-1/candidate.diff',
      'req-1/v1/candidate16/attempt-1/verification-1-happy-path.log',
      'req-1/v1/candidate16/attempt-1/workspace/verification.json',
      'req-1/v1/candidate16/attempt-1/workspace/plan/verify-plan.jsonl',
      'req-1/v1/candidate16/attempt-1/workspace/.git/config',
    ]) {
      makeFile(relative)
    }

    expect(verificationEvidenceFiles(root)).toEqual([
      'req-1/v1/candidate16/attempt-1/business-review.json',
      'req-1/v1/candidate16/attempt-1/verification.json',
      'req-1/v1/plan/verification-execution-retry.jsonl',
      'req-1/v1/plan/verification-execution.jsonl',
      'req-1/v1/plan/verification-plan.json',
      'req-1/v1/plan/verify-plan-a2.jsonl',
      'req-1/v1/plan/verify-plan-a3.jsonl',
      'req-1/v1/plan/verify-plan.jsonl',
    ])
  })

  it('returns nothing when the verifications directory does not exist', () => {
    base = mkdtempSync(join(tmpdir(), 'forgeloop-evidence-'))
    root = join(base, 'verifications')

    expect(verificationEvidenceFiles(root)).toEqual([])
  })
})
