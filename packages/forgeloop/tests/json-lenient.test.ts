import { describe, expect, it } from 'vitest'
import { asRecord, parseJsonText } from '../src/domain/json.js'

describe('lenient JSON parsing for model output', () => {
  it('接受字符串里含裸控制字符的载荷，并保留内容', () => {
    // 真实失败样本形态：模型在 JSON 字符串里写了裸换行。
    const raw = '{"goal":"第一行\n第二行","tabs":["a\tb"]}'
    const parsed = asRecord(parseJsonText(raw))
    expect(parsed?.['goal']).toBe('第一行\n第二行')
    expect(parsed?.['tabs']).toEqual(['a\tb'])
  })

  it('仍然拒绝真正损坏的 JSON', () => {
    expect(() => parseJsonText('{"goal": ')).toThrow()
  })

  it('正常 JSON 不受影响', () => {
    expect(parseJsonText('{"a":1}')).toEqual({ a: 1 })
  })
})
