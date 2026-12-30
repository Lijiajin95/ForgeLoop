import { beforeEach, afterEach, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, symlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { summarizeUsage, writeUsage } from '../../../scripts/ts/verification-usage.ts'
let root = ''
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'fl-usage-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))
function message(id: string, time: number, totalTokens: number) {
  return JSON.stringify({
    type: 'assistant/message',
    time,
    data: {
      message: { id, content: 'sensitive raw response' },
      usage: { totalTokens, outputTokens: 3, cacheReadTokens: 4 },
    },
  })
}
function save(file: string, ...lines: string[]) {
  const p = join(root, 'projects', 'demo', file)
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, lines.join('\n'))
  return p
}
it('attributes each reply to its earliest snapshot even if files are visited in reverse order', () => {
  const plan = message('a', 1, 15)
  const check = message('b', 2, 26)
  const review = message('c', 3, 50)
  save('verifications/r/v1/plan/verify-plan.jsonl', plan)
  save('verifications/r/v1/a/attempt-1/verification-execution.jsonl', plan, check)
  save('verifications/r/v1/a/attempt-1/business-review.jsonl', plan, check, review)
  save('verifications/r/v1/a/repair/dev-1-a1.jsonl', message('e', 4, 17))
  save('evidence/r/v1/task/attempts/1/dev.jsonl', message('f', 5, 22))
  save('sessions/req-1-summary.jsonl', message('f', 5, 22), message('g', 6, 10))
  save(
    'verifications/r/v1/a/attempt-1/workspace/verification-execution.jsonl',
    message('poison', 7, 10000),
  )
  const result = summarizeUsage([root])
  expect(result.status).toBe('observed')
  expect(result.total).toMatchObject({
    messages: 6,
    totalTokens: 140,
    outputTokens: 18,
    cacheReadTokens: 24,
  })
  expect(result.verification).toMatchObject({ messages: 3, totalTokens: 91 })
  expect(result.byStage.review?.totalTokens).toBe(50)
  expect(result.byStage.execution?.totalTokens).toBe(26)
  expect(result.byStage.development?.totalTokens).toBe(39)
  expect(result.duplicates).toBe(4)
  expect(JSON.stringify(result)).not.toContain('sensitive')
})
it('does not turn absent or malformed evidence into zero cost', () => {
  expect(summarizeUsage([root])).toMatchObject({ status: 'unknown', total: null })
  save(
    'sessions/req-a.jsonl',
    '{bad data',
    message('bad', 1, -3),
    JSON.stringify({ type: 'assistant/message', data: {} }),
  )
  expect(summarizeUsage([root])).toMatchObject({ status: 'unknown', total: null, invalid: 3 })
})
it('excludes conflicting message usage while preserving unaffected observations', () => {
  save('sessions/req-a.jsonl', message('x', 1, 30), message('y', 2, 80), message('x', 1, 40))
  const result = summarizeUsage([root])
  expect(result.status).toBe('partial')
  expect(result.total).toMatchObject({ messages: 1, totalTokens: 80 })
  expect(result.verification).toBeNull()
})
it('does not follow links to other runs or expose prompt text in the public receipt', () => {
  const path = save('sessions/req-a.jsonl', message('x', 1, 12))
  const outside = join(root, 'elsewhere')
  mkdirSync(outside)
  writeFileSync(join(outside, 'dev.jsonl'), message('secret', 2, 300))
  symlinkSync(outside, join(dirname(path), 'foreign'), 'junction')
  writeUsage(root, [root], message('direct', 3, 20))
  const report = readFileSync(join(root, 'verification-usage.json'), 'utf8')
  expect(JSON.parse(report)).toMatchObject({ total: { messages: 2, totalTokens: 32 } })
  expect(report).not.toContain('secret')
  expect(report).not.toContain('sensitive')
})

function turn(id: string, n: number, tokens: number) {
  return JSON.stringify({
    type: 'assistant/message',
    time: n,
    data: { turn: n, message: { id }, usage: { totalTokens: tokens } },
  })
}
it('keeps the total and assigns only the final turn to review when earlier snapshots are missing', () => {
  save(
    'verifications/r/v1/a/attempt-1/business-review.jsonl',
    turn('a', 1, 40),
    turn('b', 2, 60),
    turn('c', 3, 90),
  )
  expect(summarizeUsage([root])).toMatchObject({
    status: 'observed',
    stageStatus: 'partial',
    total: { totalTokens: 190 },
    verification: { totalTokens: 190 },
    byStage: { review: { totalTokens: 90 }, unattributed: { totalTokens: 100 } },
  })
})
it('leaves an isolated cumulative legacy snapshot without turn boundaries unattributed', () => {
  save(
    'verifications/r/v1/a/attempt-1/business-review.jsonl',
    message('a', 1, 40),
    message('b', 2, 60),
    message('c', 3, 90),
  )
  expect(summarizeUsage([root])).toMatchObject({
    status: 'observed',
    stageStatus: 'unknown',
    total: { totalTokens: 190 },
    verification: { totalTokens: 190 },
    byStage: { review: null, unattributed: { totalTokens: 190 } },
  })
})
it('does not charge earlier replies to a failed final turn without a reply', () => {
  save(
    'verifications/r/v1/a/attempt-1/business-review.jsonl',
    turn('a', 1, 40),
    JSON.stringify({ type: 'turn/start', data: { turn: 2 } }),
  )
  expect(summarizeUsage([root]).byStage).toMatchObject({
    review: null,
    unattributed: { totalTokens: 40 },
  })
})
it('preserves every reply in the same preparation turn and ignores repetitions in review', () => {
  const first = turn('a', 1, 40)
  const second = turn('b', 1, 60)
  save('verifications/r/v1/a/attempt-1/verification-prep-material.jsonl', first, second)
  save('verifications/r/v1/a/attempt-1/business-review.jsonl', first, second, turn('c', 2, 90))
  expect(summarizeUsage([root])).toMatchObject({
    stageStatus: 'observed',
    total: { totalTokens: 190 },
    byStage: {
      preparation: { totalTokens: 100 },
      execution: null,
      review: { totalTokens: 90 },
      unattributed: null,
    },
  })
})
it('collects headless step totals and discloses missing usage', () => {
  const stream = [
    { type: 'session', sessionId: 's1' },
    {
      type: 'status',
      phase: 'step_end',
      turn: 1,
      step: 1,
      usage: { totalTokens: 100, outputTokens: 5 },
    },
    { type: 'status', phase: 'step_end', turn: 1, step: 2 },
    { type: 'final', sessionId: 's1', reason: { kind: 'completed' } },
  ]
    .map((x) => JSON.stringify(x))
    .join('\n')
  expect(summarizeUsage([root], stream)).toMatchObject({
    status: 'partial',
    total: { totalTokens: 100 },
    invalid: 1,
  })
})
