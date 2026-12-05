import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  applicableLibraryEntries,
  loadTaxonomy,
  renderAnalysisLibraryBatches,
} from '../src/runtime/library-taxonomy.js'
import { renderLibraryIndex, type LibraryEntry } from '../src/domain/library.js'
import type { LibraryTaxonomy } from '../src/domain/library-taxonomy.js'

function entry(id: string, overrides: Partial<LibraryEntry> = {}): LibraryEntry {
  return {
    id,
    title: id,
    status: 'confirmed',
    domain: 'rule',
    topics: ['t'],
    summary: '摘要',
    path: `docs/product/library/${id}.md`,
    ref: '',
    always: false,
    source: 'owner-confirm:x',
    updatedAt: '2026-12-05',
    body: '正文',
    ...overrides,
  }
}

function entries(count: number): LibraryEntry[] {
  return Array.from({ length: count }, (_, i) => entry(`rules.item-${String(i).padStart(3, '0')}`))
}

const EMPTY_TAXONOMY: LibraryTaxonomy = { nodes: [], assignments: [] }

describe('分析轮次的需求库批次', () => {
  it('不超过 16 条时直接给完整索引', () => {
    const small = entries(10)
    const text = renderAnalysisLibraryBatches(small)
    expect(text).toBe(renderLibraryIndex(small))
  })

  it('超过 16 条时首批给完整索引，其余只给 id', () => {
    const many = entries(40)
    const text = renderAnalysisLibraryBatches(many)
    expect(text).toContain('rules.item-000')
    // 第 17 条及之后只列 id，不带摘要
    expect(text).toContain('后续批次同样属于本次范围')
    expect(text).toContain('rules.item-039')
  })

  it('批次头部保留需求库索引标题', () => {
    expect(renderAnalysisLibraryBatches(entries(40)).split('\n')[0]).toContain('需求库索引')
  })

  it('空列表返回空字符串', () => {
    expect(renderAnalysisLibraryBatches([])).toBe('')
  })

  it('superseded 条目不进入分析范围', () => {
    const kept = applicableLibraryEntries(
      [entry('a.keep'), entry('b.gone', { status: 'superseded' })],
      EMPTY_TAXONOMY,
      '任意需求',
    )
    expect(kept.map((item) => item.id)).toEqual(['a.keep'])
  })

  it('条目数不超过批次时不做相关性筛选', () => {
    const small = entries(5)
    expect(applicableLibraryEntries(small, EMPTY_TAXONOMY, '完全无关的需求')).toHaveLength(5)
  })
})

describe('分类索引装载', () => {
  it('项目内存在分类文件时优先使用它', () => {
    const dir = mkdtempSync(join(tmpdir(), 'forgeloop-taxonomy-'))
    try {
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({ name: 'forgeloop-workspace' }),
        'utf8',
      )
      const path = join(dir, 'docs/product/library-index.md')
      const fs = require('node:fs') as typeof import('node:fs')
      fs.mkdirSync(join(dir, 'docs/product'), { recursive: true })
      writeFileSync(
        path,
        `<!-- library-taxonomy\n{"version":1,"nodes":[{"id":"x","name":"X","scope":"s","parent":"","aliases":[]}],"assignments":[]}\n-->\n`,
        'utf8',
      )
      expect(loadTaxonomy(dir).nodes.map((node) => node.id)).toEqual(['x'])
    } finally {
      rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
    }
  })

  it('无分类文件但清单是工作区时用内置分类', () => {
    const dir = mkdtempSync(join(tmpdir(), 'forgeloop-taxonomy-'))
    try {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'forgeloop-workspace' }), 'utf8')
      expect(loadTaxonomy(dir).nodes.length).toBeGreaterThan(10)
    } finally {
      rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
    }
  })

  it('两者都没有时返回空分类而不是报错', () => {
    const dir = mkdtempSync(join(tmpdir(), 'forgeloop-taxonomy-'))
    try {
      expect(loadTaxonomy(dir)).toEqual({ nodes: [], assignments: [] })
    } finally {
      rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
    }
  })
})
