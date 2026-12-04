/** 脚本用运行时校验：以返回值类型收窄替代非空断言与类型断言。 */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function requireValue<T>(value: T | null | undefined, what = '值'): T {
  if (value === null || value === undefined) throw new Error(`缺少${what}`)
  return value
}

export function recordOf(value: unknown, what = '对象'): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`${what}不是对象`)
  return value
}

export function fieldOf(value: unknown, key: string): unknown {
  const record = recordOf(value)
  if (!(key in record)) throw new Error(`缺少字段 ${key}`)
  return record[key]
}

export function stringFieldOf(value: unknown, key: string): string {
  const field = fieldOf(value, key)
  if (typeof field !== 'string') throw new Error(`字段 ${key} 不是字符串`)
  return field
}

export function numberFieldOf(value: unknown, key: string): number {
  const field = fieldOf(value, key)
  if (typeof field !== 'number' || !Number.isFinite(field)) throw new Error(`字段 ${key} 不是数字`)
  return field
}

export function booleanFieldOf(value: unknown, key: string): boolean {
  const field = fieldOf(value, key)
  if (typeof field !== 'boolean') throw new Error(`字段 ${key} 不是布尔值`)
  return field
}

export function arrayFieldOf(value: unknown, key: string): readonly unknown[] {
  const field = fieldOf(value, key)
  if (!Array.isArray(field)) throw new Error(`字段 ${key} 不是数组`)
  return field
}

export function recordFieldOf(value: unknown, key: string): Record<string, unknown> {
  return recordOf(fieldOf(value, key), `字段 ${key}`)
}

export function parseJsonRecord(text: string, what = 'JSON'): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text)
  return recordOf(parsed, what)
}

export function errorOf(value: unknown): Error {
  const error: unknown = value
  if (error instanceof Error) return error
  throw new Error(`不是 Error：${String(error)}`)
}

/**
 * 非 async 的 Promise 返回器：函数体同步执行，抛错转成 rejected promise，
 * 与去掉多余 `async` 之前的行为一致。
 */
export function asyncResult<T>(run: () => T): Promise<Awaited<T>> {
  try {
    return Promise.resolve(run())
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)))
  }
}
