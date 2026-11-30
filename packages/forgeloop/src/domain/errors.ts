export class ForgeLoopError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = new.target.name
    this.code = code
  }
}

export class RuleViolationError extends ForgeLoopError {
  constructor(message: string) {
    super('rule_violation', message)
  }
}

export class NotFoundError extends ForgeLoopError {
  constructor(message: string) {
    super('not_found', message)
  }
}

export interface MalformedOptions {
  /** 稳定失败码：定向补正提示与重试分类使用的标识，不随文案变化。 */
  readonly code?: string
  /** 失败字段路径，例如 problem.phenomenon。 */
  readonly path?: string
}

export class MalformedError extends ForgeLoopError {
  readonly failureCode: string
  readonly path: string

  constructor(message: string, options: MalformedOptions = {}) {
    super('malformed', message)
    this.failureCode = options.code ?? 'malformed'
    this.path = options.path ?? ''
  }
}

/** 结构校验失败的可回传事实；非结构错误返回 null，由调用方按暂态处理。 */
export function malformedFailureOf(
  error: unknown,
): { code: string; path: string; message: string } | null {
  if (!(error instanceof MalformedError)) return null
  return { code: error.failureCode, path: error.path, message: error.message }
}

export class GrantExhaustedError extends ForgeLoopError {
  constructor(message: string) {
    super('grant_exhausted', message)
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
