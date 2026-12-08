/**
 * 模型输出常把裸控制字符（换行、制表符）写进 JSON 字符串，严格解析会直接失败。
 * 先按原样解析；失败后只转义字符串内部的裸控制字符再试一次，其余损坏照旧报错。
 */
export function parseJsonText(text: string): unknown {
  try {
    const strict: unknown = JSON.parse(text)
    return strict
  } catch (strictError) {
    const repaired = escapeControlCharsInStrings(text)
    if (repaired === text) throw strictError
    try {
      const lenient: unknown = JSON.parse(repaired)
      return lenient
    } catch {
      throw strictError
    }
  }
}

function escapeControlCharsInStrings(text: string): string {
  let output = ''
  let inString = false
  let escaped = false
  for (const char of text) {
    if (inString) {
      if (escaped) {
        escaped = false
        output += char
        continue
      }
      if (char === '\\') {
        escaped = true
        output += char
        continue
      }
      if (char === '"') {
        inString = false
        output += char
        continue
      }
      const code = char.codePointAt(0) ?? 0
      if (code < 0x20) {
        output += controlEscape(char)
        continue
      }
      output += char
      continue
    }
    if (char === '"') inString = true
    output += char
  }
  return output
}

function controlEscape(char: string): string {
  if (char === '\n') return '\\n'
  if (char === '\r') return '\\r'
  if (char === '\t') return '\\t'
  if (char === '\b') return '\\b'
  if (char === '\f') return '\\f'
  return `\\u${(char.codePointAt(0) ?? 0).toString(16).padStart(4, '0')}`
}

export function parseJsonArray(text: string): unknown[] {
  const value: unknown = JSON.parse(text)
  return Array.isArray(value) ? value : []
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined
}

export function parseJsonObject(text: string): Record<string, unknown> {
  const value: unknown = JSON.parse(text)
  return isRecord(value) ? value : {}
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
