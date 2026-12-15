import { expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  REQUIREMENT,
  REQUIREMENT_DOC,
  checkSelfRequirement,
  copyEvidence,
  selectEvidenceFiles,
} from '../../../scripts/ts/real-self-evidence.ts'

it('accepts the exact FL-001 request recorded in the isolated baseline', () => {
  expect(REQUIREMENT_DOC).toContain(REQUIREMENT)
  expect(REQUIREMENT).toContain('FL-001')
  expect(REQUIREMENT).toContain('packages/forgeloop/src/runtime/coordinator.ts')
  expect(checkSelfRequirement(REQUIREMENT)).toEqual({ source: true, exact: true })
})

it('rejects a substituted source even when the goal is unchanged', () => {
  expect(checkSelfRequirement(REQUIREMENT.replaceAll('FL-001', 'FL-002'))).toEqual({
    source: false,
    exact: false,
  })
})

it('rejects changed instructions even with the original source', () => {
  expect(checkSelfRequirement(REQUIREMENT + '\n扩大范围')).toEqual({ source: true, exact: false })
})

function withSite<T>(build: (root: string) => void, check: (root: string) => T): T {
  const root = mkdtempSync(join(tmpdir(), 'forgeloop-evidence-'))
  try {
    build(root)
    return check(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

it('selects verification and dev transcripts ahead of other site files', () => {
  const selection = withSite(
    (root) => {
      const records = join(root, 'projects', 'm1-self', 'verifications', 'req-1', 'v1', 'plan')
      mkdirSync(records, { recursive: true })
      writeFileSync(join(records, 'verification-execution.jsonl'), '{"step":1}\n')
      writeFileSync(join(records, 'verification-execution-retry.jsonl'), '{"step":2}\n')
      writeFileSync(join(root, 'projects', 'm1-self', 'records.sqlite'), 'sqlite')
      writeFileSync(join(root, 'notes.txt'), 'other')
    },
    (root) => selectEvidenceFiles(root),
  )
  expect(selection.files.slice(0, 2)).toEqual([
    join(
      'projects',
      'm1-self',
      'verifications',
      'req-1',
      'v1',
      'plan',
      'verification-execution-retry.jsonl',
    ),
    join(
      'projects',
      'm1-self',
      'verifications',
      'req-1',
      'v1',
      'plan',
      'verification-execution.jsonl',
    ),
  ])
  expect(selection.files).toContain(join('projects', 'm1-self', 'records.sqlite'))
  expect(selection.skipped).toEqual([])
})

it('skips a site file that exceeds the whole archive budget instead of truncating it', () => {
  const selection = withSite(
    (root) => {
      writeFileSync(join(root, 'big.jsonl'), 'x'.repeat(2048))
      writeFileSync(join(root, 'small.jsonl'), 'y')
    },
    (root) => selectEvidenceFiles(root, 64),
  )
  expect(selection.files).toEqual(['small.jsonl'])
  expect(selection.skipped).toEqual(['big.jsonl'])
  expect(selection.bytes).toBe(1)
})

it('copies the selected evidence under the report directory', () => {
  const text = withSite(
    (root) => {
      mkdirSync(join(root, 'projects', 'm1-self'), { recursive: true })
      writeFileSync(join(root, 'projects', 'm1-self', 'dev.jsonl'), '{"turn":1}\n')
      const target = join(root, 'out')
      const files = selectEvidenceFiles(root).files
      copyEvidence({ root, targetDir: target, files })
    },
    (root) => {
      const target = join(root, 'out')
      return readFileSync(join(target, 'projects', 'm1-self', 'dev.jsonl'), 'utf8')
    },
  )
  expect(text).toBe('{"turn":1}\n')
})
