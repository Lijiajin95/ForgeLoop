import { isRecord } from './support/runtime.ts'

export const MAX_SUBMIT_ATTEMPTS = 2

export interface SubmitAttempt {
  readonly status: number | null
  readonly signal?: NodeJS.Signals | null
  readonly errorCode?: string
  readonly stdout: string
  readonly stderr: string
}

export type SubmissionKind =
  | 'receipt'
  | 'authentication'
  | 'invalid_request'
  | 'payment_required'
  | 'not_found'
  | 'payload_too_large'
  | 'conflict'
  | 'rate_limit'
  | 'upstream'
  | 'network'
  | 'timeout'
  | 'process'
  | 'tool_unobserved'
  | 'id_missing'

export interface SubmissionDiagnostic {
  readonly kind: SubmissionKind
  readonly httpStatus?: number
  readonly dshCode?: string
  readonly exitCode: number | null
  readonly signalled: boolean
  readonly toolObserved: boolean
  readonly idObserved: boolean
}

export function observeSubmission(result: {
  readonly status: number | null
  readonly signal?: NodeJS.Signals | null
  readonly error?: Error | undefined
  readonly stdout: string
  readonly stderr: string
}): SubmitAttempt {
  const code =
    result.error !== undefined && 'code' in result.error && typeof result.error.code === 'string'
      ? result.error.code
      : undefined
  return {
    status: result.status,
    signal: result.signal ?? null,
    ...(code === undefined ? {} : { errorCode: code }),
    stdout: result.stdout,
    stderr: result.stderr,
  }
}

export type SubmitOutcome =
  | { readonly kind: 'submitted'; readonly reqId: string }
  | { readonly kind: 'retry'; readonly reason: string }
  | { readonly kind: 'failed'; readonly diagnostic: SubmissionDiagnostic }

const TOOL_MARKER = '"tool":"forgeloop_submit_requirement"'
const REQUIREMENT_ID = /req-\d{14}-[a-z0-9]{6}/i

const DSH_CODES = new Map<string, SubmissionKind>([
  ['INVALID_REQUEST', 'invalid_request'],
  ['AUTH', 'authentication'],
  ['PI_AI_ERROR', 'process'],
  ['CONTEXT_WINDOW_EXCEEDED', 'payload_too_large'],
  ['RATE_LIMIT', 'rate_limit'],
  ['SERVER', 'upstream'],
  ['TRANSPORT', 'network'],
  ['TIMEOUT', 'timeout'],
])

export function safeDshCode(code: unknown): string | undefined {
  return typeof code === 'string' && DSH_CODES.has(code) ? code : undefined
}

export function httpSubmissionKind(status: number): Exclude<SubmissionKind, 'receipt'> {
  if (status >= 500) return 'upstream'
  if (status === 401 || status === 403) return 'authentication'
  if (status === 402) return 'payment_required'
  if (status === 404) return 'not_found'
  if (status === 408) return 'timeout'
  if (status === 409) return 'conflict'
  if (status === 413) return 'payload_too_large'
  if (status === 429) return 'rate_limit'
  return 'invalid_request'
}

function terminalError(stdout: string): Record<string, unknown> | undefined {
  for (const line of stdout.split('\n').reverse()) {
    if (!line.trimStart().startsWith('{')) continue
    let event: unknown
    try {
      event = JSON.parse(line)
    } catch {
      continue
    }
    if (!isRecord(event)) continue
    if (event['type'] !== 'final' && !(event['type'] === 'status' && event['phase'] === 'turn_end'))
      continue
    const reason = event['reason']
    return isRecord(reason) && reason['kind'] === 'error' && isRecord(reason['error'])
      ? reason['error']
      : undefined
  }
  return undefined
}

function failureFields(attempt: SubmitAttempt) {
  const error = terminalError(attempt.stdout)
  const envelope = /^(?:dsh: ([A-Z_]+): |HTTP(?:\/\d(?:\.\d)?)?\s+)([45]\d{2})(?=[:\s]|$)/mu.exec(
    attempt.stderr,
  )
  const status = error?.['status'] ?? Number(envelope?.[2])
  const code = error?.['code'] ?? envelope?.[1]
  const httpStatus =
    typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599
      ? status
      : undefined
  const dshCode = safeDshCode(code)
  return {
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    ...(dshCode !== undefined ? { dshCode } : {}),
  }
}

function failureHint(text: string): SubmissionKind | undefined {
  if (/ETIMEDOUT|timed? ?out/i.test(text)) return 'timeout'
  if (/unauthori[sz]ed|invalid api key/i.test(text)) return 'authentication'
  if (/rate limit/i.test(text)) return 'rate_limit'
  if (
    /ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|fetch failed|socket hang up|connection error/i.test(
      text,
    )
  )
    return 'network'
  return undefined
}

export function submissionDiagnostic(attempt: SubmitAttempt): SubmissionDiagnostic {
  const stdout = attempt.stdout
  const toolObserved = stdout.includes(TOOL_MARKER)
  const idObserved = REQUIREMENT_ID.test(stdout)
  const receipt = toolObserved && idObserved
  const fields = receipt ? {} : failureFields(attempt)
  const hint =
    fields.httpStatus !== undefined
      ? httpSubmissionKind(fields.httpStatus)
      : (DSH_CODES.get(fields.dshCode ?? '') ??
        failureHint([attempt.errorCode, attempt.stderr].join('\n')))
  const kind: SubmissionKind = receipt
    ? 'receipt'
    : (hint ?? (attempt.status !== 0 ? 'process' : toolObserved ? 'id_missing' : 'tool_unobserved'))
  return {
    kind,
    ...fields,
    exitCode: attempt.status,
    signalled: attempt.signal !== null && attempt.signal !== undefined,
    toolObserved,
    idObserved,
  }
}

export function submitOutcome(
  attempt: SubmitAttempt,
  attemptNumber: number,
  record?: (diagnostic: SubmissionDiagnostic) => void,
  allowRetry = true,
): SubmitOutcome {
  const diagnostic = submissionDiagnostic(attempt)
  record?.(diagnostic)
  if (diagnostic.kind === 'receipt') {
    const reqId = REQUIREMENT_ID.exec(attempt.stdout)?.[0] ?? ''
    if (reqId !== '') return { kind: 'submitted', reqId }
  }
  if (
    diagnostic.httpStatus !== undefined &&
    [400, 401, 402, 403, 404, 413, 422].includes(diagnostic.httpStatus)
  ) {
    return { kind: 'failed', diagnostic }
  }
  if (allowRetry && attemptNumber < MAX_SUBMIT_ATTEMPTS) {
    return {
      kind: 'retry',
      reason:
        attempt.status === 0
          ? '模型没有调用提交工具或没有返回可解析的需求 ID'
          : `退出码 ${String(attempt.status)}`,
    }
  }
  return { kind: 'failed', diagnostic }
}
