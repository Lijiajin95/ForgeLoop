import { describe, expect, it } from 'vitest'
import { parseLibraryEntry } from '../src/domain/library.js'

function text(header: Record<string, unknown>, body = '正文'): string {
  return `<!-- library
${JSON.stringify(header, null, 2)}
-->

# 标题

${body}
`
}

const BASE = {
  id: 'a.b',
  title: '标题',
  status: 'confirmed',
  topics: ['t'],
  summary: '摘要',
  source: 'owner-confirm:x',
  updatedAt: '2026-12-04',
}

describe('条目头字段白名单', () => {
  it('接受 domain 字段并解析出对应领域', () => {
    const entry = parseLibraryEntry(
      text({ ...BASE, domain: 'glossary' }),
      'docs/product/library/a.b.md',
    )
    expect(entry.domain).toBe('glossary')
  })

  it('缺少 domain 时回落到 rule', () => {
    const entry = parseLibraryEntry(text(BASE), 'docs/product/library/a.b.md')
    expect(entry.domain).toBe('rule')
  })

  it('仍然拒绝真正未知的字段', () => {
    expect(() =>
      parseLibraryEntry(text({ ...BASE, unknownField: 'x' }), 'docs/product/library/a.b.md'),
    ).toThrow('未知字段')
  })

  it('拒绝非法的 domain 取值', () => {
    expect(() =>
      parseLibraryEntry(text({ ...BASE, domain: 'bogus' }), 'docs/product/library/a.b.md'),
    ).toThrow('domain 取值非法')
  })
})
