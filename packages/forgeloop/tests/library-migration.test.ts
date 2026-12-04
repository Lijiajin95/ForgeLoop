import { describe, expect, it } from 'vitest'
import {
  classifyCandidate,
  extractIdentifiers,
  extractKeyPhrases,
  renderReviewReport,
  type CodeIndex,
  type MigrationCandidate,
} from '../src/domain/library-migration.js'

function index(overrides: Partial<CodeIndex> = {}): CodeIndex {
  return {
    symbols: new Set(['allowAnySource', 'already_analyzed', 'requireOwner']),
    testTitles: ['admits any non-empty source when the policy is open'],
    ...overrides,
  }
}

function candidate(overrides: Partial<MigrationCandidate> = {}): MigrationCandidate {
  return {
    id: 'a',
    status: 'confirmed',
    summary: '摘要',
    body: '正文',
    evidenceLines: [],
    ...overrides,
  }
}

describe('标识符提取', () => {
  it('提取驼峰与下划线标识符', () => {
    const found = extractIdentifiers('默认 allowAnySource 为真，错误码 already_analyzed')
    expect(found).toContain('allowAnySource')
    expect(found).toContain('already_analyzed')
  })

  it('忽略普通英文单词', () => {
    expect(extractIdentifiers('the quick brown fox')).toEqual([])
  })

  it('驼峰同时产出下划线变体', () => {
    expect(extractIdentifiers('allowAnySource')).toContain('allow_any_source')
  })

  it('条目元字段与通用头字段不算代码锚点', () => {
    const found = extractIdentifiers('updatedAt、created_at、summary、topics、provenanceKind')
    expect(found).toEqual([])
  })
})

describe('关键短语提取', () => {
  it('按标点切分并保留足够长的片段', () => {
    const phrases = extractKeyPhrases('默认放开来源准入：任何非空来源都可进入系统准入')
    expect(phrases.length).toBeGreaterThan(0)
    expect(phrases.every((phrase) => phrase.length >= 3)).toBe(true)
  })
})

describe('候选判定', () => {
  it('已声明提交或测试证据的直接判为 code', () => {
    const result = classifyCandidate(
      candidate({ evidenceLines: ['- [git] abc1234 · 说明'] }),
      index(),
    )
    expect(result.kind).toBe('code')
    if (result.kind === 'code') expect(result.method).toBe('evidence')
  })

  it('命中两个以上标识符判为 code/identifier', () => {
    const result = classifyCandidate(
      candidate({ summary: 'allowAnySource 为真且 requireOwner 为假' }),
      index(),
    )
    expect(result.kind).toBe('code')
    if (result.kind === 'code') {
      expect(result.method).toBe('identifier')
      expect(result.anchors.length).toBeGreaterThanOrEqual(2)
    }
  })

  it('只命中一个标识符不足以判定', () => {
    const result = classifyCandidate(
      candidate({ summary: 'allowAnySource 为真' }),
      index(),
    )
    expect(result.kind).toBe('unknown')
  })

  it('按测试标题命中判为 code/test', () => {
    const result = classifyCandidate(
      candidate({ summary: 'admits any non-empty source when the policy is open' }),
      index(),
    )
    expect(result.kind).toBe('code')
    if (result.kind === 'code') expect(result.method).toBe('test')
  })

  it('无任何锚点时判为 unknown 并记录尝试过的标识符', () => {
    const result = classifyCandidate(
      candidate({ summary: '普通需求不再以所有者批准作为任务包门禁', body: '不 push、不打 tag' }),
      index(),
    )
    expect(result.kind).toBe('unknown')
    if (result.kind === 'unknown') expect(result.method).toBe('no-anchor')
  })
})

describe('审查报告', () => {
  it('分成待审与已判定两段', () => {
    const rows = [
      { id: 'x', status: 'confirmed', classification: classifyCandidate(candidate({ id: 'x' }), index()), summary: 's' },
      {
        id: 'y',
        status: 'draft',
        classification: classifyCandidate(
          candidate({ id: 'y', evidenceLines: ['- [git] abc'] }),
          index(),
        ),
        summary: 's',
      },
    ]
    const text = renderReviewReport(rows)
    expect(text).toContain('待人工确认来源')
    expect(text).toContain('已判定有代码依据')
    expect(text).toContain('`x`')
    expect(text).toContain('`y`')
  })

  it('报告为空也不崩', () => {
    expect(renderReviewReport([])).toContain('待人工审查 0 条')
  })
})
