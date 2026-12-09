import { describe, expect, it } from 'vitest'
import { parseJsonText } from '../src/domain/json.js'

function thrownBy(run: () => unknown): unknown {
  try {
    run()
  } catch (error) {
    return error
  }
  throw new Error('用例预期调用抛错，但调用正常返回')
}

function errorSignature(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error)
}

describe('lenient JSON repair edge cases', () => {
  it('只转义裸控制字符，保留字符串里已有的反斜杠转义', () => {
    const raw = '{"goal":"第一行\n第二行","note":"c\\\\nd","quote":"say \\"hi\\""}'

    expect(parseJsonText(raw)).toEqual({
      goal: '第一行\n第二行',
      note: 'c\\nd',
      quote: 'say "hi"',
    })
  })

  it('覆盖回车、退格、换页与任意控制字符的转义，并放行 DEL 与普通空格', () => {
    const raw = '{"text":"a\rb\bc\fd\u0001e\u001ff\u007fg h"}'

    expect(parseJsonText(raw)).toEqual({ text: 'a\rb\bc\fd\u0001e\u001ff\u007fg h' })
  })

  it('修复后仍是损坏 JSON 时抛回原始严格解析错误', () => {
    const raw = '{"goal":"第一行\n第二行" 多出来的内容}'
    const strictError = thrownBy(() => JSON.parse(raw))

    expect(strictError).toBeInstanceOf(SyntaxError)
    const actual = thrownBy(() => parseJsonText(raw))
    expect(errorSignature(actual)).toBe(errorSignature(strictError))
  })

  it('字符串外的裸控制字符不属于修复范围，仍按严格错误失败', () => {
    const raw = '{"a":1}\u0001'
    const strictError = thrownBy(() => JSON.parse(raw))

    expect(errorSignature(thrownBy(() => parseJsonText(raw)))).toBe(errorSignature(strictError))
  })
})
