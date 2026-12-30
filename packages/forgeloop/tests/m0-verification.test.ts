import { expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { m0DocumentChecks, measureRepairLimit } from '../../../scripts/ts/m0-verification.ts'
import { requireValue } from './support/runtime.js'

it('runs both M0 checks against the same document reader and tests a real absence', () => {
  const root = mkdtempSync(join(tmpdir(), 'm0-reader-'))
  try {
    mkdirSync(join(root, 'docs'))
    for (const file of ['a', 'b']) writeFileSync(join(root, 'docs', file + '.txt'), 'content')
    const [normal, negative] = m0DocumentChecks(false)
    const execute = (argv: readonly string[]) =>
      spawnSync(requireValue(argv[0]), argv.slice(1), { cwd: root, encoding: 'utf8' })
    expect(execute(normal.argv).status).toBe(0)
    const rejected = execute(negative.argv)
    expect(rejected.status).toBe(1)
    expect(rejected.stderr).toContain(negative.expected_output)
    writeFileSync(join(root, 'docs', 'missing.txt'), 'present')
    expect(execute(negative.argv).status).toBe(0)
    rmSync(join(root, 'docs', 'b.txt'))
    expect(execute(normal.argv).status).toBe(1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

const reason =
  '测试未通过，已创建问题单 issue-1（attempt 4）：单次推进自动修复达到 3 轮上限，将自动重试'
const attempts = [1, 2, 3, 4].map((n) => ({ verdict: 'block', candidateSha256: 'candidate-' + n }))
it('measures the observed M0 automatic repair limit', () => {
  expect(measureRepairLimit(attempts, 3, reason)).toEqual({
    verificationAttempts: 4,
    repairRounds: 3,
    limitReason: reason,
  })
})
it('does not accept a blocked status alone as proof of the limit', () => {
  expect(() => measureRepairLimit(attempts.slice(0, 1), 3, reason)).toThrow()
  expect(() => measureRepairLimit(attempts, 1, reason)).toThrow()
  expect(() => measureRepairLimit(attempts, 3, '问题单未关闭')).toThrow()
  expect(() =>
    measureRepairLimit(
      attempts.map((a) => ({ ...a, verdict: 'pass' })),
      3,
      reason,
    ),
  ).toThrow()
  expect(() =>
    measureRepairLimit(
      attempts.map((a) => ({ ...a, candidateSha256: 'same' })),
      3,
      reason,
    ),
  ).toThrow()
})
