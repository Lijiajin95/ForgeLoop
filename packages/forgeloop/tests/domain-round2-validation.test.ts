import { expect, it } from 'vitest'
import { parseJsonText } from '../src/domain/json.js'
import { parseBusinessReview, validateBusinessReview } from '../src/domain/business-review.js'
import { requirementFileScope, REQUIREMENT_FILE_SCOPE_HEADER } from '../src/domain/file-scope.js'
import { parseTaskPlanDraft, executionOrder } from '../src/domain/task-plan.js'
import {
  computeCommitMetric,
  computeManualMetric,
  computeStartupMetric,
} from '../src/domain/dev-metrics.js'
import { interventionMinutes } from '../src/domain/delivery-metrics.js'
import { latestAvailableAt } from '../src/domain/installable-delivery.js'
import { computeVerificationMetrics } from '../src/domain/test-metrics.js'
import { classifyVerificationFailure } from '../src/domain/verification-failure.js'

const from = '2026-12-01T12:00:00Z'
const to = '2026-12-01T13:00:00Z'
const middle = '2026-12-01T12:20:00Z'
it('repairs only raw control characters inside JSON strings and preserves supplementary Unicode', () => {
  const value = '🧭\x00\x1f\t\b\f\n\r汉字'
  expect(parseJsonText('{"text":"' + value + '"}')).toEqual({ text: value })
  expect(parseJsonText('{"text":"🧭\\n"}')).toEqual({ text: '🧭\n' })
  expect(() => parseJsonText('{"text":\x00"raw"}')).toThrow(SyntaxError)
  expect(() => parseJsonText('{"text":"unclosed\x01}')).toThrow(SyntaxError)
})
it('refuses malformed scope declarations and treats equivalent lists as a single declaration', () => {
  const header = REQUIREMENT_FILE_SCOPE_HEADER
  const first = header + '\n -  ./src/order.ts\n* src/billing.ts'
  expect(
    requirementFileScope(first + '\n\n' + header + '\n- src/billing.ts\n- src/order.ts'),
  ).toEqual({ kind: 'declared', files: ['src/order.ts', 'src/billing.ts'] })
  expect(requirementFileScope(first + '\n\n' + header + '\n* ../other.ts')).toMatchObject({
    kind: 'invalid',
    reason: '范围声明包含越界路径：../other.ts',
  })
  expect(requirementFileScope(header + '\nsource.ts')).toMatchObject({
    kind: 'invalid',
    reason: '范围声明包含无法解析的行：source.ts',
  })
})
it('retains declaration order among simultaneously ready tasks and rejects unresolved dependencies', () => {
  const task = (taskId: string, dependsOn: string[] = []) => ({
    taskId,
    dependsOn,
    goal: taskId,
    files: ['src/' + taskId + '.ts'],
    acceptance: 'works',
    testCommand: ['node', 'verify.js'],
  })
  const tasks = [task('z', ['a']), task('a'), task('b')]
  const plan = parseTaskPlanDraft(
    { tasks },
    { requirementId: 'r', requirementVersion: 1, project: 'demo', planVersion: 1, now: from },
  )
  expect(executionOrder(plan)).toEqual(['a', 'b', 'z'])
  expect(() =>
    executionOrder({ tasks: plan.tasks.map((item) => ({ ...item, dependsOn: ['missing'] })) }),
  ).toThrow('任务包依赖存在环')
})
it('preserves both structured and legacy review rejection reasons when coverage is absent', () => {
  const review = parseBusinessReview(
    JSON.stringify({ verdict: 'pass', summary: 'ok', scenarios: [], acceptance: [] }),
  )
  const base = { runs: [], review, scenarios: ['invoice'], acceptanceCriteria: [] }
  expect(validateBusinessReview({ ...base, businessPoints: [] })).toContain(
    '业务终审缺少业务场景：invoice',
  )
  expect(validateBusinessReview({ ...base, businessPoints: [{ id: 'BP-9' }] })).toContain(
    '业务终审缺少业务要点：BP-9',
  )
})
it('keeps invalid timestamps out of all effort and verification cohorts', () => {
  const point = { reqId: 'order', requirementVersion: 1, at: from }
  const invalid = { ...point, reqId: 'bad', at: 'invalid' }
  const facts = {
    admissions: [invalid, point],
    bindings: [invalid, point],
    requirements: [{ reqId: 'order', status: 'draft', blockedReason: '', createdAt: from }],
    candidates: [{ ...invalid, candidateVersion: 1, candidateSha256: 'bad', planVersion: 1 }],
    attempts: [
      {
        ...invalid,
        candidateSha256: 'bad',
        attemptNumber: 1,
        verdict: 'pass' as const,
        failureKind: '',
      },
    ],
    commits: [],
    interventions: [{ reqId: 'order', actor: 'admin', startedAt: 'invalid', endedAt: to }],
  }
  const input = { from, to, asOf: to, facts }
  expect(computeStartupMetric(input)).toMatchObject({
    waits: { samples: 1, p50Minutes: 0 },
    notStarted: [],
  })
  expect(computeCommitMetric(input).pending).toMatchObject([{ reqId: 'order', waitedMinutes: 60 }])
  expect(computeManualMetric(input)).toMatchObject({
    requirements: [],
    minutes: 0,
    samples: 0,
    unknownDuration: 0,
  })
  expect(
    computeVerificationMetrics({ from: new Date(from), to: new Date(to), facts }).firstAttempt
      .total,
  ).toBe(0)
})
it('merges overlapping interventions by actor and rejects an invalid availability date', () => {
  const interval = { reqId: 'r', actor: 'owner', reason: 'review', startedAt: from, endedAt: to }
  expect(
    interventionMinutes([
      interval,
      { ...interval, startedAt: middle },
      { ...interval, actor: 'peer', endedAt: middle },
    ]),
  ).toEqual({ minutes: 80, unknown: false, reasons: ['review'] })
  expect(interventionMinutes([{ ...interval, endedAt: null }])).toMatchObject({
    minutes: null,
    unknown: true,
  })
  expect(latestAvailableAt([to, middle, from, to])).toBe(to)
  expect(latestAvailableAt([to, 'invalid'])).toBe('')
  expect(latestAvailableAt([])).toBe('')
})
it('prioritizes aborted and timed out command evidence over a missing exit code', () => {
  const command = {
    label: 'invoice',
    output: 'missing',
    durationMs: 10,
    exitCode: null,
    argv: ['node', 'check.js'],
    timedOut: false,
    aborted: false,
  }
  const classify = (extra: Partial<typeof command>) =>
    classifyVerificationFailure({ commandRuns: [{ ...command, ...extra }], blocking: [] })
  expect(classify({ aborted: true, timedOut: true }).evidence).toEqual(['invoice（被中止）'])
  expect(classify({ timedOut: true }).evidence).toEqual(['invoice（超时）'])
  expect(classify({})).toMatchObject({ kind: 'environment_error', evidence: ['invoice: missing'] })
})
