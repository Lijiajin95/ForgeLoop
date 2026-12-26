import { expect, it } from 'vitest'
import {
  MAX_SUBMIT_ATTEMPTS,
  observeSubmission,
  submissionDiagnostic,
  submitOutcome,
  type SubmitAttempt,
} from '../../../scripts/ts/real-self-submit.ts'

const TOOL_CALL = '{"tool":"forgeloop_submit_requirement","ok":true}'
const REQUIREMENT_ID = 'req-20261215083918-4b812e'

function attempt(overrides: Partial<SubmitAttempt> = {}): SubmitAttempt {
  return { status: 0, stdout: '', stderr: '', signal: null, ...overrides }
}

it('observes the spawn result fields the diagnostic needs', () => {
  const observed = observeSubmission({
    status: null,
    signal: 'SIGTERM',
    error: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }),
    stdout: 'out',
    stderr: 'err',
  })
  expect(observed).toEqual({
    status: null,
    signal: 'SIGTERM',
    errorCode: 'ETIMEDOUT',
    stdout: 'out',
    stderr: 'err',
  })
  expect(observeSubmission({ status: 0, stdout: '', stderr: '' })).toMatchObject({
    status: 0,
    signal: null,
  })
})

it('accepts a submission whose tool result arrived before a dropped transport', () => {
  expect(
    submitOutcome(
      attempt({
        status: 1,
        stdout: `${TOOL_CALL}\n{"requirementId":"${REQUIREMENT_ID}"}`,
        stderr: 'dsh: TRANSPORT: Connection error.: other side closed',
      }),
      1,
    ),
  ).toEqual({ kind: 'submitted', reqId: REQUIREMENT_ID })
})

it.each([
  [1, 'HTTP 401 Unauthorized', 'authentication'],
  [1, 'HTTP 403 Forbidden', 'authentication'],
  [1, 'HTTP 429 Too Many Requests', 'rate_limit'],
  [1, 'HTTP 503 Service Unavailable', 'upstream'],
  [1, 'connect ECONNREFUSED 198.18.0.23:443', 'network'],
  [1, 'getaddrinfo EAI_AGAIN amr-link.open-design.ai', 'network'],
  [1, 'socket hang up', 'network'],
  [1, 'ETIMEDOUT', 'timeout'],
  [1, 'unexpected coordinator crash', 'process'],
  [0, '', 'tool_unobserved'],
] as const)('classifies a submission exit %s with %s as %s', (status, stderr, kind) => {
  const diagnostic = submissionDiagnostic(attempt({ status, stderr }))
  expect(diagnostic.kind).toBe(kind)
  expect(diagnostic.exitCode).toBe(status)
  expect(diagnostic.signalled).toBe(false)
})

it('classifies a tool call without a requirement id as id_missing', () => {
  const diagnostic = submissionDiagnostic(attempt({ status: 0, stdout: TOOL_CALL }))
  expect(diagnostic.kind).toBe('id_missing')
  expect(diagnostic.toolObserved).toBe(true)
  expect(diagnostic.idObserved).toBe(false)
})

it('classifies a receipt from the tool marker and requirement id', () => {
  const diagnostic = submissionDiagnostic(
    attempt({ status: 1, stdout: `${TOOL_CALL} ${REQUIREMENT_ID}` }),
  )
  expect(diagnostic).toEqual({
    kind: 'receipt',
    exitCode: 1,
    signalled: false,
    toolObserved: true,
    idObserved: true,
  })
})

it('classifies a killed submission as a timeout without copying its output', () => {
  const diagnostic = submissionDiagnostic(
    attempt({
      status: null,
      signal: 'SIGTERM',
      stdout: 'sk-private /private/path',
      stderr: 'sk-private /private/path',
      errorCode: 'ETIMEDOUT',
    }),
  )
  expect(diagnostic.kind).toBe('timeout')
  expect(diagnostic.exitCode).toBeNull()
  expect(diagnostic.signalled).toBe(true)
  expect(JSON.stringify(diagnostic)).not.toContain('private')
})

it('retries once with the same client key when no requirement id came back', () => {
  expect(
    submitOutcome(
      attempt({ status: 1, stderr: 'dsh: TRANSPORT: Connection error.: other side closed' }),
      1,
    ),
  ).toEqual({ kind: 'retry', reason: '退出码 1' })
})

it('retries when the model answered without calling the submit tool', () => {
  expect(submitOutcome(attempt({ stdout: '我无法执行' }), 1)).toEqual({
    kind: 'retry',
    reason: '模型没有调用提交工具或没有返回可解析的需求 ID',
  })
})

it('fails with a sanitized diagnostic instead of the raw model output', () => {
  const outcome = submitOutcome(
    attempt({
      status: 1,
      stderr: 'getaddrinfo EAI_AGAIN amr-link.open-design.ai /private/path',
      stdout: 'sk-private',
    }),
    MAX_SUBMIT_ATTEMPTS,
  )
  expect(outcome.kind).toBe('failed')
  const diagnostic = 'diagnostic' in outcome ? outcome.diagnostic : undefined
  expect(diagnostic?.kind).toBe('network')
  expect(JSON.stringify(outcome)).not.toContain('private')
  expect(JSON.stringify(outcome)).not.toContain('EAI_AGAIN')
})

it('fails a missing identifier with its own diagnostic', () => {
  const outcome = submitOutcome(attempt({ stdout: TOOL_CALL }), MAX_SUBMIT_ATTEMPTS)
  expect(outcome.kind).toBe('failed')
  expect('diagnostic' in outcome ? outcome.diagnostic.kind : '').toBe('id_missing')
})

it('fails a missing tool call with its own diagnostic', () => {
  const outcome = submitOutcome(attempt({ stdout: '没有调用' }), MAX_SUBMIT_ATTEMPTS)
  expect(outcome.kind).toBe('failed')
  expect('diagnostic' in outcome ? outcome.diagnostic.kind : '').toBe('tool_unobserved')
})
