export const MAX_SUBMIT_ATTEMPTS = 2

export interface SubmitAttempt {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
}

export type SubmitOutcome =
  | { readonly kind: 'submitted'; readonly reqId: string }
  | { readonly kind: 'retry'; readonly reason: string }
  | { readonly kind: 'failed'; readonly detail: string }

const TOOL_MARKER = '"tool":"forgeloop_submit_requirement"'
const REQUIREMENT_ID = /req-\d{14}-[a-z0-9]{6}/i

/**
 * 一次真实模型提交调用的结果判定。
 *
 * 工具调用成功但传输在返回后断开时，stdout 里仍然有工具标记与需求 ID；此时按已提交处理，
 * 不重试。没有可用需求 ID 时用同一个 client_key 再试一次：服务端按 client_key 幂等，
 * 不会重复建单，而真实模型调用与传输本身都有偶发失败。
 */
export function submitOutcome(attempt: SubmitAttempt, attemptNumber: number): SubmitOutcome {
  const stdout = attempt.stdout
  const reqId = REQUIREMENT_ID.exec(stdout)?.[0] ?? ''
  if (reqId !== '' && stdout.includes(TOOL_MARKER)) return { kind: 'submitted', reqId }
  const output = (attempt.stderr || stdout).slice(-1200)
  if (attemptNumber < MAX_SUBMIT_ATTEMPTS) {
    return {
      kind: 'retry',
      reason:
        attempt.status === 0
          ? '模型没有调用提交工具或没有返回可解析的需求 ID'
          : `退出码 ${String(attempt.status)}`,
    }
  }
  if (attempt.status !== 0) {
    return {
      kind: 'failed',
      detail: `真实模型提交需求失败（退出码 ${String(attempt.status)}）：${output}`,
    }
  }
  if (!stdout.includes(TOOL_MARKER)) {
    return { kind: 'failed', detail: `模型没有调用 forgeloop_submit_requirement；输出：${output}` }
  }
  return { kind: 'failed', detail: `模型输出里没有需求 ID；输出：${output}` }
}
