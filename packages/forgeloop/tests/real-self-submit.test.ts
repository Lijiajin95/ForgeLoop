import { expect, it } from 'vitest'
import { stageLine } from '../../../scripts/ts/real-self-stages.ts'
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

function terminalError(status: unknown, code: string) {
  return JSON.stringify({
    type: 'final',
    reason: { kind: 'error', error: { code, status, message: 'private: 401 secret body' } },
    sessionId: 'private-session',
    text: 'private-output',
  })
}

it('stops a single-attempt submission even on retryable or ambiguous failures', () => {
  for (const stdout of ['', terminalError(429, 'RATE_LIMIT'), terminalError(503, 'SERVER')]) {
    const input = attempt({ status: 1, stdout })
    expect(submitOutcome(input, 1, undefined, false).kind).toBe('failed')
    expect(submitOutcome(input, 1).kind).toBe('retry')
  }
  const receipt = attempt({ stdout: TOOL_CALL + REQUIREMENT_ID })
  expect(submitOutcome(receipt, 1, undefined, false)).toEqual({
    kind: 'submitted',
    reqId: REQUIREMENT_ID,
  })
})

it.each([
  [400, 'INVALID_REQUEST', 'invalid_request', 'failed'],
  [401, 'AUTH', 'authentication', 'failed'],
  [402, 'PI_AI_ERROR', 'payment_required', 'failed'],
  [403, 'AUTH', 'authentication', 'failed'],
  [404, 'PI_AI_ERROR', 'not_found', 'failed'],
  [408, 'PI_AI_ERROR', 'timeout', 'retry'],
  [409, 'PI_AI_ERROR', 'conflict', 'retry'],
  [413, 'CONTEXT_WINDOW_EXCEEDED', 'payload_too_large', 'failed'],
  [422, 'PI_AI_ERROR', 'invalid_request', 'failed'],
  [429, 'RATE_LIMIT', 'rate_limit', 'retry'],
  [503, 'SERVER', 'upstream', 'retry'],
] as const)(
  'diagnoses DSH HTTP %i without persisting the response',
  (status, code, kind, action) => {
    const input = attempt({
      status: 1,
      stdout: 'not json\n' + terminalError(status, code) + '\n',
      stderr: 'private body mentions HTTP 401 Unauthorized',
    })
    const diagnostic = submissionDiagnostic(input)
    expect(diagnostic).toMatchObject({ kind, httpStatus: status, dshCode: code, exitCode: 1 })
    expect(submitOutcome(input, 1).kind).toBe(action)
    expect(submitOutcome(input, MAX_SUBMIT_ATTEMPTS)).toMatchObject({ kind: 'failed', diagnostic })
    const line = stageLine('submission', { ...diagnostic, attempt: 1 })
    expect(line).toContain('"httpStatus":' + status)
    expect(line).toContain('"attempt":1')
    expect(line).not.toContain('private')
  },
)

it('uses the last terminal event and accepts turn_end when the final event was lost', () => {
  const partial = JSON.stringify({
    type: 'status',
    phase: 'turn_end',
    reason: { kind: 'error', error: { status: 429, code: 'RATE_LIMIT' } },
  })
  expect(submissionDiagnostic(attempt({ status: 1, stdout: partial }))).toMatchObject({
    httpStatus: 429,
    kind: 'rate_limit',
  })
  expect(
    submissionDiagnostic(
      attempt({ status: 1, stdout: partial + '\n' + terminalError(404, 'PI_AI_ERROR') }),
    ),
  ).toMatchObject({
    httpStatus: 404,
    kind: 'not_found',
  })
  expect(
    submissionDiagnostic(attempt({ stdout: partial + '\n{"type":"final","text":"HTTP 400"}' }))
      .kind,
  ).toBe('tool_unobserved')
})

it('accepts the DSH stderr envelope without interpreting arbitrary numbers as HTTP status', () => {
  const failed = attempt({ status: 1, stderr: 'dsh: INVALID_REQUEST: 400: private api key' })
  expect(submissionDiagnostic(failed)).toMatchObject({ kind: 'invalid_request', httpStatus: 400 })
  expect(submitOutcome(failed, 1).kind).toBe('failed')
  for (const stderr of ['pid 401 crashed', 'at /tmp/private:503:17', 'payload bytes: 429']) {
    expect(submissionDiagnostic(attempt({ status: 1, stderr })).kind).toBe('process')
  }
})

it('does not infer failures from untrusted fields or expose unknown DSH codes', () => {
  for (const status of [399, 600, 413.5, '429', null, { status: 401 }]) {
    const diag = submissionDiagnostic(
      attempt({ status: 1, stdout: terminalError(status, 'private') }),
    )
    expect(diag.kind).toBe('process')
    expect(diag).not.toHaveProperty('httpStatus')
    expect(diag).not.toHaveProperty('dshCode')
  }
  const diag = submissionDiagnostic(
    attempt({ status: 1, stdout: terminalError(402, 'DO_NOT_EXPORT') }),
  )
  expect(diag).toMatchObject({ kind: 'payment_required', httpStatus: 402 })
  const extra = { ...diag, stderr: 'private', message: 'private', prompt: 'private' }
  const line = stageLine('submission', extra)
  expect(line).not.toContain('DO_NOT_EXPORT')
  expect(line).not.toContain('private')
  expect(
    submissionDiagnostic(attempt({ status: 1, stdout: '{"type":"text","error":{"status":402}}' }))
      .kind,
  ).toBe('process')
})

it('keeps an observed receipt ahead of a terminal error and never replays it', () => {
  const stdout = [TOOL_CALL, REQUIREMENT_ID, terminalError(402, 'PI_AI_ERROR')].join('\n')
  expect(submitOutcome(attempt({ status: 1, stdout }), 1)).toEqual({
    kind: 'submitted',
    reqId: REQUIREMENT_ID,
  })
})

it('records the diagnostic used for the retry decision exactly once', () => {
  const lines: string[] = []
  const input = attempt({ status: 1, stdout: terminalError(503, 'SERVER') })
  const outcome = submitOutcome(input, 1, (diagnostic) => {
    lines.push(stageLine('submission', diagnostic))
  })
  expect(outcome.kind).toBe('retry')
  expect(lines).toHaveLength(1)
  expect(lines[0]).toContain('"httpStatus":503')
  expect(lines[0]).not.toContain('private')
})

it('does not include an arbitrary upstream code in the stage file', () => {
  const diagnostic = submissionDiagnostic(attempt({ status: 1 }))
  expect(stageLine('submission', { ...diagnostic, dshCode: 'SECRET_RESPONSE' })).not.toContain(
    'SECRET_RESPONSE',
  )
})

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
