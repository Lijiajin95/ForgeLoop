import { describe, expect, it } from 'vitest'
import {
  domainOf,
  GATE_DOMAINS,
  renderLibraryIndex,
  renderLibraryIndexWithDomains,
  type LibraryEntry,
} from '../src/domain/library.js'

function entry(overrides: Partial<LibraryEntry> = {}): LibraryEntry {
  return {
    id: 'a.b',
    title: '标题',
    status: 'confirmed',
    domain: 'rule',
    topics: ['t'],
    summary: '摘要',
    path: 'docs/product/library/a.b.md',
    ref: '',
    always: false,
    source: 'owner-confirm:x',
    provenanceKind: 'user',
    provenanceDetail: '{}',
    updatedAt: '2026-12-04',
    body: '正文',
    entryVersion: 1,
    bodySha256: '',
    ...overrides,
  }
}

describe('需求库索引注入', () => {
  it('参与闸门的领域在索引里标出领域名', () => {
    const text = renderLibraryIndexWithDomains([entry({ domain: 'design' })])
    expect(text).toContain('｜领域 design')
  })

  it('纯说明条目标为“说明”而不是领域名', () => {
    const text = renderLibraryIndexWithDomains([entry({ domain: 'reference' })])
    expect(text).toContain('｜说明')
    expect(text).not.toContain('｜领域 reference')
  })

  it('索引只含摘要，不含正文', () => {
    const text = renderLibraryIndexWithDomains([entry({ body: '这是不应出现在索引里的正文' })])
    expect(text).not.toContain('这是不应出现在索引里的正文')
  })

  it('always 条目在索引里带 always 标记', () => {
    expect(renderLibraryIndexWithDomains([entry({ always: true })]).includes('always')).toBe(true)
  })

  it('空库返回空字符串', () => {
    expect(renderLibraryIndex([])).toBe('')
  })
})

describe('领域与闸门的关系', () => {
  it('design 参与闸门', () => {
    expect(GATE_DOMAINS.includes('design')).toBe(true)
  })

  it('reference 不参与闸门', () => {
    expect(GATE_DOMAINS.includes('reference')).toBe(false)
  })

  it('六类领域都能解析', () => {
    for (const d of ['rule', 'goal', 'decision', 'glossary', 'design', 'reference']) {
      expect(domainOf(d)).toBe(d)
    }
  })
})
