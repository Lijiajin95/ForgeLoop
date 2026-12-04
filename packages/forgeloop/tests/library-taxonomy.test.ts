import { describe, expect, it } from 'vitest'
import {
  TAXONOMY_PATH,
  mergeTaxonomyNodes,
  parseTaxonomy,
  renderTaxonomy,
  unclassifiedEntryIds,
  validateTaxonomy,
  type LibraryTaxonomy,
} from '../src/domain/library-taxonomy.js'
import { requireValue } from './support/runtime.js'

function taxonomy(overrides: Partial<LibraryTaxonomy> = {}): LibraryTaxonomy {
  return {
    nodes: [
      {
        id: 'orders',
        name: '订单',
        scope: '订单查询、取消与售后',
        parent: '',
        aliases: ['order'],
      },
      {
        id: 'orders.cancel',
        name: '取消',
        scope: '已发货与未发货订单的取消',
        parent: 'orders',
        aliases: [],
      },
    ],
    assignments: [
      {
        entryId: 'rules.cancel-shipped-order',
        domain: 'orders.cancel',
        type: 'rule',
        crossRefs: ['orders'],
      },
    ],
    ...overrides,
  }
}

function isLibraryTaxonomy(value: unknown): value is LibraryTaxonomy {
  return typeof value === 'object' && value !== null
}

function libraryTaxonomyStub(value: Record<string, unknown>): LibraryTaxonomy {
  if (!isLibraryTaxonomy(value)) throw new Error('分类索引桩必须是对象')
  return value
}

describe('library taxonomy', () => {
  it('keeps a project -> domain -> subtopic -> entry shape', () => {
    expect(TAXONOMY_PATH).toBe('docs/product/library-index.md')
    expect(() => {
      validateTaxonomy(taxonomy())
    }).not.toThrow()
  })

  it('rejects deep nesting, duplicate ids and unknown parents', () => {
    expect(() => {
      validateTaxonomy(
        taxonomy({
          nodes: [
            ...taxonomy().nodes,
            {
              id: 'orders.cancel.late',
              name: '深度',
              scope: '',
              parent: 'orders.cancel',
              aliases: [],
            },
          ],
        }),
      )
    }).toThrow('两级')
    expect(() => {
      validateTaxonomy({
        ...taxonomy(),
        nodes: [...taxonomy().nodes, { ...requireValue(taxonomy().nodes[0]), name: '重复' }],
      })
    }).toThrow('重复')
    expect(() => {
      validateTaxonomy({
        ...taxonomy(),
        nodes: [{ ...requireValue(taxonomy().nodes[1]), parent: 'missing' }],
      })
    }).toThrow('上级')
  })

  it('requires a known domain and knowledge type for every assignment', () => {
    expect(() => {
      validateTaxonomy({
        ...taxonomy(),
        assignments: [{ ...requireValue(taxonomy().assignments[0]), domain: 'missing' }],
      })
    }).toThrow('业务域')
    expect(() => {
      validateTaxonomy(
        libraryTaxonomyStub({
          ...taxonomy(),
          assignments: [{ ...requireValue(taxonomy().assignments[0]), type: 'other' }],
        }),
      )
    }).toThrow('类型')
    expect(() => {
      validateTaxonomy({
        ...taxonomy(),
        assignments: [{ ...requireValue(taxonomy().assignments[0]), crossRefs: ['missing'] }],
      })
    }).toThrow('跨域')
  })

  it('round-trips through the markdown index and keeps aliases', () => {
    const text = renderTaxonomy(taxonomy())
    const parsed = parseTaxonomy(text)
    expect(parsed.nodes).toHaveLength(2)
    expect(parsed.nodes[0]).toMatchObject({ id: 'orders', aliases: ['order'] })
    expect(parsed.assignments[0]).toMatchObject({
      entryId: 'rules.cancel-shipped-order',
      domain: 'orders.cancel',
      type: 'rule',
    })
  })

  it('rejects unknown header fields and malformed json', () => {
    expect(() => parseTaxonomy('# 无头')).toThrow('分类索引')
    expect(() =>
      parseTaxonomy('<!-- library-taxonomy\n{"nodes": [], "assignments": [], "extra": 1}\n-->'),
    ).toThrow('未知字段')
  })

  it('keeps existing nodes when merging proposals and adds new ones', () => {
    const merged = mergeTaxonomyNodes(taxonomy().nodes, [
      { id: 'orders', name: '订单（人工改名）', scope: '人工改写', parent: '', aliases: [] },
      { id: 'payments', name: '支付', scope: '支付与退款', parent: '', aliases: [] },
    ])
    expect(merged.find((node) => node.id === 'orders')?.name).toBe('订单')
    expect(merged.some((node) => node.id === 'payments')).toBe(true)
  })

  it('reports entries that have no placement', () => {
    expect(
      unclassifiedEntryIds(taxonomy(), ['rules.cancel-shipped-order', 'rules.refund']),
    ).toEqual(['rules.refund'])
  })
})
