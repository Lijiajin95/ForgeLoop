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
  | 'rate_limit'
  | 'upstream'
  | 'network'
  | 'timeout'
  | 'process'
  | 'tool_unobserved'
  | 'id_missing'

export interface SubmissionDiagnostic {
  readonly kind: SubmissionKind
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

function failureHint(text: string): SubmissionKind | undefined {
  if (/ETIMEDOUT|timed? ?out/i.test(text)) return 'timeout'
  if (/\b(?:401|403)\b|unauthori[sz]ed|invalid api key/i.test(text)) return 'authentication'
  if (/\b429\b|rate limit/i.test(text)) return 'rate_limit'
  if (/\b5\d\d\b/.test(text)) return 'upstream'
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
  const hint = failureHint([attempt.errorCode, attempt.stderr].join('\n'))
  const kind: SubmissionKind =
    toolObserved && idObserved
      ? 'receipt'
      : (hint ??
        (attempt.status !== 0 ? 'process' : toolObserved ? 'id_missing' : 'tool_unobserved'))
  return {
    kind,
    exitCode: attempt.status,
    signalled: attempt.signal !== null && attempt.signal !== undefined,
    toolObserved,
    idObserved,
  }
}

/**
 * 一次真实模型提交调用的结果判定。
 *
 * 工具调用成功但传输在返回后断开时，stdout 里仍然有工具标记与需求 ID；此时按已提交处理，
 * 不重试。没有可用需求 ID 时用同一个 client_key 再试一次：服务端按 client_key 幂等，
 * 不会重复建单，而真实模型调用与传输本身都有偶发失败。
 */
export function submitOutcome(attempt: SubmitAttempt, attemptNumber: number): SubmitOutcome {
  const diagnostic = submissionDiagnostic(attempt)
  if (diagnostic.kind === 'receipt') {
    const reqId = REQUIREMENT_ID.exec(attempt.stdout)?.[0] ?? ''
    if (reqId !== '') return { kind: 'submitted', reqId }
  }
  if (attemptNumber < MAX_SUBMIT_ATTEMPTS) {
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
