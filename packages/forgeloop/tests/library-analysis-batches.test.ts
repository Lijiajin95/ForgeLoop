import { describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  applicableLibraryEntries,
  loadTaxonomy,
  renderAnalysisLibraryBatches,
} from '../src/runtime/library-taxonomy.js'
import { renderLibraryIndex, type LibraryEntry } from '../src/domain/library.js'
import { FORGELOOP_LIBRARY_TAXONOMY } from '../src/domain/forgeloop-library-taxonomy.js'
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

describe('检索优先级与复用边界', () => {
  const broad = entries(32).map((x) => entry(x.id, { status: 'draft', topics: ['orders'] }))
  const target = entry('orders.notify', { status: 'draft', title: '订单状态变化时只通知一次' })
  const other = entry('orders.notify-v2', { status: 'draft', title: '订单状态变更的通知策略' })
  const select = (q: string) =>
    applicableLibraryEntries([...broad, other, target], EMPTY_TAXONOMY, q)

  it('finds the same topic under a translated or full-width label', () => {
    const topic = entry('scope', { topics: ['产品范围'], status: 'draft' })
    expect(
      applicableLibraryEntries([...broad, topic], EMPTY_TAXONOMY, 'ＰＲＯＤＵＣＴ．ＳＣＯＰＥ'),
    ).toEqual([topic])
    expect(applicableLibraryEntries([...broad, topic], EMPTY_TAXONOMY, '产品适用范围')).toEqual([
      topic,
    ])
  })

  it.each([
    'orders.notify',
    ' ORDERS.NOTIFY ',
    '请核对 orders.notify 和 orders',
    'orders 里的订单状态变化时只通知一次',
  ])('精确目标在宽泛主题之前：%s', (q) => {
    const result = select(q)
    expect(result[0]?.id).toBe(target.id)
    expect(result).toHaveLength(16)
  })

  it('同名草稿都能选入，保留已确认和必读项并剔除退役项', () => {
    const same = entry('orders.copy', { title: target.title, status: 'draft' })
    const retired = entry('orders.old', { title: target.title, status: 'superseded' })
    const required = entry('project.scope', { always: true })
    const result = applicableLibraryEntries(
      [...entries(30), required, ...broad, target, same, retired],
      EMPTY_TAXONOMY,
      'orders ' + target.title,
    )
    expect(result.filter((x) => x.status === 'confirmed')).toHaveLength(31)
    expect(result.filter((x) => x.status === 'draft')).toHaveLength(16)
    expect(result.slice(0, 16)).toEqual(expect.arrayContaining([target, same, required]))
    expect(result).not.toContain(retired)
  })

  it('产品目标、需求和重建设计优先于同类宽泛命中', () => {
    const docs = [
      entry('manual.aim', { title: '首版方案', status: 'draft', topics: ['product.goals'] }),
      entry('manual.scope', {
        title: '首版细化稿',
        status: 'draft',
        topics: ['product.requirements'],
      }),
      entry('manual.rebuild', {
        title: '需求库一键重建设计',
        status: 'draft',
        topics: ['design.library-rebuild'],
      }),
    ]
    const items = broad.map((x) => ({ ...x, topics: ['library'] }))
    const taxonomy: LibraryTaxonomy = {
      nodes: [{ id: 'library', name: '需求库', scope: '', parent: '', aliases: [] }],
      assignments: items.map((x) => ({
        entryId: x.id,
        type: 'rule',
        crossRefs: [],
        domain: 'library',
      })),
    }
    const result = applicableLibraryEntries(
      [...items, ...docs],
      taxonomy,
      '分析产品需求库的目标和现状',
    )
    expect(result).toEqual(expect.arrayContaining(docs))
    expect(result).toHaveLength(16)
  })

  it('分类只作召回线索，直接点名的主题优先，不能把短 ID 当前缀', () => {
    const direct = entry('orders.refund', { status: 'draft', topics: ['refund.deadline'] })
    const result = applicableLibraryEntries(
      [...broad, target, direct],
      EMPTY_TAXONOMY,
      'orders.notify-v2 和 refund.deadline',
    )
    expect(result[0]).toEqual(direct)
    expect(result).not.toContain(target)
  })

  it('复用只提示当前已确认且摘录仍在的知识，不带入草稿、过期原文或退役结论', () => {
    const items = [
      entry('known'),
      entry('replaced'),
      entry('retired', { status: 'superseded' }),
      entry('draft', { status: 'draft' }),
      ...broad,
    ]
    const taxonomy: LibraryTaxonomy = {
      nodes: [],
      assignments: items.map((x) => ({
        entryId: x.id,
        domain: 'other',
        type: 'rule',
        crossRefs: [],
      })),
    }
    const selected = applicableLibraryEntries(items, taxonomy, '新增条目', [
      { id: 'known', excerpt: '正文' },
      { id: 'replaced', excerpt: '旧事实' },
      { id: 'draft', excerpt: '正文' },
      { id: 'retired', excerpt: '正文' },
    ])
    expect(selected.map((x) => x.id)).toEqual(['known'])
  })
})

describe('大库分析按需求中的完整业务短语选取条目', () => {
  const catalog = FORGELOOP_LIBRARY_TAXONOMY.assignments.map(({ entryId }) =>
    entry(entryId, { always: entryId === 'product.summary' }),
  )
  const select = (text: string) =>
    applicableLibraryEntries(catalog, FORGELOOP_LIBRARY_TAXONOMY, text).map((item) => item.id)

  it.each(['历史对比', '度量标签页的指标增加支持历史数据对比，支持使用折线图查看历史数据变化'])(
    '%s 需要可靠性、测量点和趋势口径',
    (text) => {
      expect(select(text)).toEqual([
        'product.summary',
        'metrics.reliability',
        'rules.reliability-measurement-point',
        'rules.reliability-trend-append-only',
      ])
    },
  )

  it.each(['部署门禁', '运行部署前门禁'])('%s 保留部署约束', (text) => {
    expect(select(text)).toEqual([
      'rules.installable-delivery',
      'rules.auto-deployment-prerequisites',
      'rules.deployment-gate-before-apply',
      'rules.data-scope-requires-restore-point',
      'product.summary',
    ])
  })

  it.each(['历史', '对比', '部署', '门禁部署', '历史。对比', '历史查询结果对比'])(
    '%s 不应由词片段或跨句推断分类',
    (text) => {
      expect(select(text)).toEqual(['product.summary'])
    },
  )

  it('未分类草稿可按复合标题的一项命中，不由两字片段命中，不纳入退役项', () => {
    const title = '需求库增量重建、差异提案与版本存储'
    const items = [
      ...catalog,
      entry('architecture.library-incremental', { title, status: 'draft' }),
      entry('architecture.previous', { title, status: 'superseded' }),
      entry('architecture.other', { title: '计划与重建', status: 'draft' }),
    ]
    const drafts = applicableLibraryEntries(
      items,
      FORGELOOP_LIBRARY_TAXONOMY,
      '请支持需求库增量重建',
    )
    expect(
      drafts.filter((item) => item.id.startsWith('architecture.')).map((item) => item.id),
    ).toEqual(['architecture.library-incremental'])
  })

  it('自定义项目同样支持限定短语，不扩大草稿上限', () => {
    const items = entries(20).map((item) => ({ ...item, status: 'draft' as const }))
    const taxonomy: LibraryTaxonomy = {
      nodes: [{ id: 'orders', name: '订单通知', scope: '', parent: '', aliases: [] }],
      assignments: items.map(({ id }) => ({
        entryId: id,
        domain: 'orders',
        type: 'rule',
        crossRefs: [],
      })),
    }
    expect(applicableLibraryEntries(items, taxonomy, '开启订单退款通知')).toEqual(
      items.slice(0, 16),
    )
  })
})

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
      mkdirSync(join(dir, 'docs/product'), { recursive: true })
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
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({ name: 'forgeloop-workspace' }),
        'utf8',
      )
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
