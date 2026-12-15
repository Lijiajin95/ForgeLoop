import { expect, it } from 'vitest'
import { MAX_SUBMIT_ATTEMPTS, submitOutcome } from '../../../scripts/ts/real-self-submit.ts'

const TOOL_CALL = '{"tool":"forgeloop_submit_requirement","ok":true}'
const REQUIREMENT_ID = 'req-20261215083918-4b812e'

it('accepts a submission whose tool result arrived before a dropped transport', () => {
  expect(
    submitOutcome(
      {
        status: 1,
        stdout: `${TOOL_CALL}\n{"requirementId":"${REQUIREMENT_ID}"}`,
        stderr: 'dsh: TRANSPORT: Connection error.: other side closed',
      },
      1,
    ),
  ).toEqual({ kind: 'submitted', reqId: REQUIREMENT_ID })
})

it('retries once with the same client key when no requirement id came back', () => {
  expect(
    submitOutcome(
      { status: 1, stdout: '', stderr: 'dsh: TRANSPORT: Connection error.: other side closed' },
      1,
    ),
  ).toEqual({ kind: 'retry', reason: '退出码 1' })
})

it('retries when the model answered without calling the submit tool', () => {
  expect(submitOutcome({ status: 0, stdout: '我无法执行', stderr: '' }, 1)).toEqual({
    kind: 'retry',
    reason: '模型没有调用提交工具或没有返回可解析的需求 ID',
  })
})

it('reports the transport failure after the last attempt', () => {
  const outcome = submitOutcome(
    { status: 1, stdout: '', stderr: 'dsh: TRANSPORT: Connection error.: other side closed' },
    MAX_SUBMIT_ATTEMPTS,
  )
  expect(outcome.kind).toBe('failed')
  expect('detail' in outcome ? outcome.detail : '').toContain('退出码 1')
  expect('detail' in outcome ? outcome.detail : '').toContain('other side closed')
})

it('reports a missing identifier after the last attempt', () => {
  const outcome = submitOutcome({ status: 0, stdout: TOOL_CALL, stderr: '' }, MAX_SUBMIT_ATTEMPTS)
  expect(outcome.kind).toBe('failed')
  expect('detail' in outcome ? outcome.detail : '').toContain('没有需求 ID')
})

it('reports a missing tool call after the last attempt', () => {
  const outcome = submitOutcome({ status: 0, stdout: '没有调用', stderr: '' }, MAX_SUBMIT_ATTEMPTS)
  expect(outcome.kind).toBe('failed')
  expect('detail' in outcome ? outcome.detail : '').toContain(
    '模型没有调用 forgeloop_submit_requirement',
  )
})
