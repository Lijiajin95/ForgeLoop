import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { verificationEvidenceFiles } from '../../../scripts/ts/verification-evidence.ts'

let base = ''
let root = ''

function makeFile(relative: string, bytes?: number): void {
  const path = join(root, relative)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, bytes === undefined ? `${relative}\n` : Buffer.alloc(bytes, 'x'))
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
      'req-1/v1/candidate16/attempt-1/verification-prep.jsonl',
      'req-1/v1/candidate16/attempt-1/verification-prep-repair-1.jsonl',
      'req-1/v1/candidate16/attempt-1/verification-execution.jsonl',
      'req-1/v1/candidate16/attempt-1/verification-execution-retry.jsonl',
      'req-1/v1/candidate16/attempt-1/candidate.json',
      'req-1/v1/candidate16/attempt-1/candidate.diff',
      'req-1/v1/candidate16/attempt-1/verification-1-happy-path.log',
      'req-1/v1/candidate16/attempt-1/workspace/verification.json',
      'req-1/v1/candidate16/attempt-1/workspace/verification-prep.jsonl',
      'req-1/v1/candidate16/attempt-1/workspace/verification-execution.jsonl',
      'req-1/v1/candidate16/attempt-1/workspace/plan/verify-plan.jsonl',
      'req-1/v1/candidate16/attempt-1/workspace/.git/config',
    ]) {
      makeFile(relative)
    }

    expect(verificationEvidenceFiles(root)).toEqual({
      files: [
        'req-1/v1/candidate16/attempt-1/business-review.json',
        'req-1/v1/candidate16/attempt-1/verification-execution-retry.jsonl',
        'req-1/v1/candidate16/attempt-1/verification-execution.jsonl',
        'req-1/v1/candidate16/attempt-1/verification-prep-repair-1.jsonl',
        'req-1/v1/candidate16/attempt-1/verification-prep.jsonl',
        'req-1/v1/candidate16/attempt-1/verification.json',
        'req-1/v1/plan/verification-execution-retry.jsonl',
        'req-1/v1/plan/verification-execution.jsonl',
        'req-1/v1/plan/verification-plan.json',
        'req-1/v1/plan/verify-plan-a2.jsonl',
        'req-1/v1/plan/verify-plan-a3.jsonl',
        'req-1/v1/plan/verify-plan.jsonl',
      ],
      skippedLarge: [],
    })
  })

  it('skips transcripts above the 2 MiB limit and reports them as skippedLarge', () => {
    base = mkdtempSync(join(tmpdir(), 'forgeloop-evidence-'))
    root = join(base, 'verifications')
    const limit = 2 * 1024 * 1024
    makeFile('req-1/v1/candidate16/attempt-1/verification-prep.jsonl', limit)
    makeFile('req-1/v1/candidate16/attempt-1/verification-execution.jsonl', limit + 1)
    makeFile('req-1/v1/candidate16/attempt-1/verification-execution-retry.jsonl', limit + 1)
    makeFile('req-1/v1/candidate16/attempt-1/verification.json')

    expect(verificationEvidenceFiles(root)).toEqual({
      files: [
        'req-1/v1/candidate16/attempt-1/verification-prep.jsonl',
        'req-1/v1/candidate16/attempt-1/verification.json',
      ],
      skippedLarge: [
        'req-1/v1/candidate16/attempt-1/verification-execution-retry.jsonl',
        'req-1/v1/candidate16/attempt-1/verification-execution.jsonl',
      ],
    })
  })

  it('returns nothing when the verifications directory does not exist', () => {
    base = mkdtempSync(join(tmpdir(), 'forgeloop-evidence-'))
    root = join(base, 'verifications')

    expect(verificationEvidenceFiles(root)).toEqual({ files: [], skippedLarge: [] })
  })
})
