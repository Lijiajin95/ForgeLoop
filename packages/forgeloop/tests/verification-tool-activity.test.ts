import { expect, it } from 'vitest'
import {
  describeVerificationToolActivity,
  summarizeVerificationToolCalls,
} from '../src/domain/verification-tool-activity.js'

const TOOL = 'forgeloop_run_verification_check'

function call(name: string, args: unknown) {
  return { type: 'tool/call', data: { name, arguments: args } }
}

function summarize(events: readonly Record<string, unknown>[]) {
  return summarizeVerificationToolCalls(events, TOOL)
}

it('reports a turn that called no tools at all', () => {
  const activity = summarize([])
  expect(activity).toEqual({
    totalCalls: 0,
    checkCalls: 0,
    otherCalls: 0,
    attemptedLabels: [],
    missingRequirementId: 0,
  })
  expect(describeVerificationToolActivity(activity, [], TOOL)).toBe('本轮没有调用任何工具')
})

it('reports a turn that used other tools but never the check tool', () => {
  const activity = summarize([call('bash', {}), call('read', { path: 'a.ts' })])
  expect(activity.otherCalls).toBe(2)
  expect(describeVerificationToolActivity(activity, [], TOOL)).toBe(
    `本轮调用了 2 次其他工具，但没有调用 ${TOOL}`,
  )
})

it('reports the labels a rejected check call tried', () => {
  const activity = summarize([
    call(TOOL, { req_id: 'req-1', label: 'v4-s1-acceptance-check' }),
    call(TOOL, { req_id: 'req-1', label: 'v4-s2-acceptance-check' }),
  ])
  expect(activity.attemptedLabels).toEqual(['v4-s1-acceptance-check', 'v4-s2-acceptance-check'])
  expect(describeVerificationToolActivity(activity, [], TOOL)).toBe(
    `本轮调用 ${TOOL} 2 次；尝试的 label：v4-s1-acceptance-check、v4-s2-acceptance-check；其中 2 个 label 未在方案中执行`,
  )
})

it('accepts JSON-encoded arguments and counts labels already executed', () => {
  const activity = summarize([call(TOOL, '{"req_id":"req-1","label":"v4-s1-acceptance-check"}')])
  expect(activity.attemptedLabels).toEqual(['v4-s1-acceptance-check'])
  expect(describeVerificationToolActivity(activity, ['v4-s1-acceptance-check'], TOOL)).toBe(
    `本轮调用 ${TOOL} 1 次；尝试的 label：v4-s1-acceptance-check`,
  )
})

it('reports calls that dropped req_id', () => {
  const activity = summarize([call(TOOL, { label: 'v4-s1-acceptance-check' })])
  expect(activity.missingRequirementId).toBe(1)
  expect(describeVerificationToolActivity(activity, [], TOOL)).toContain('其中 1 次缺少 req_id')
})

it('ignores label text that is not a plan label and caps the list', () => {
  const activity = summarize([
    call(TOOL, { req_id: 'req-1', label: '把结果写在回答里' }),
    call(TOOL, { req_id: 'req-1', label: 'a'.repeat(80) }),
    ...Array.from({ length: 12 }, (_value, index) =>
      call(TOOL, { req_id: 'req-1', label: `s-${String(index)}` }),
    ),
  ])
  expect(activity.checkCalls).toBe(14)
  expect(activity.attemptedLabels).toHaveLength(8)
  expect(activity.attemptedLabels.every((label) => /^[a-z0-9-]+$/u.test(label))).toBe(true)
  const description = describeVerificationToolActivity(activity, [], TOOL)
  expect(description).toContain('尝试的 label：s-0')
  expect(description).not.toContain('把结果写在回答里')
})
