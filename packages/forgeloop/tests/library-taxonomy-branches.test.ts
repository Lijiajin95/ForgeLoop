import { describe, expect, it } from 'vitest'
import {
  TAXONOMY_HEADER,
  mergeTaxonomyNodes,
  parseTaxonomy,
  renderTaxonomy,
  validateTaxonomy,
  type LibraryTaxonomy,
} from '../src/domain/library-taxonomy.js'
import { requireValue } from './support/runtime.js'

function base(): LibraryTaxonomy {
  return {
    nodes: [
      { id: 'orders', name: '订单', scope: '订单', parent: '', aliases: ['order'] },
      { id: 'orders.cancel', name: '取消', scope: '', parent: 'orders', aliases: [] },
    ],
    assignments: [
      { entryId: 'rules.cancel', domain: 'orders.cancel', type: 'rule', crossRefs: ['orders'] },
    ],
  }
}

function header(payload: unknown): string {
  return `<!-- library-taxonomy\n${JSON.stringify(payload)}\n-->\n`
}

describe('library taxonomy branch edges', () => {
  it('rejects alias conflicts, duplicate assignments and invalid ids', () => {
    expect(() => {
      validateTaxonomy({
        ...base(),
        nodes: [
          { id: 'orders', name: '订单', scope: '', parent: '', aliases: ['cancel'] },
          { id: 'cancel', name: '取消', scope: '', parent: '', aliases: [] },
        ],
      })
    }).toThrow('别名与节点 id 冲突')
    expect(() => {
      validateTaxonomy({
        ...base(),
        nodes: [
          { id: 'a', name: 'A', scope: '', parent: '', aliases: ['same'] },
          { id: 'b', name: 'B', scope: '', parent: '', aliases: ['same'] },
        ],
      })
    }).toThrow('被多个节点使用')
    expect(() => {
      validateTaxonomy({
        ...base(),
        assignments: [...base().assignments, requireValue(base().assignments[0])],
      })
    }).toThrow('多个主要归属')
    expect(() =>
      parseTaxonomy(header({ nodes: [{ id: 'Bad Id', name: 'x' }], assignments: [] })),
    ).toThrow('id 不合法')
    expect(() =>
      parseTaxonomy(header({ nodes: [], assignments: [{ entry_id: 'Bad Id' }] })),
    ).toThrow('条目 id 不合法')
  })

  it('parses optional node fields and camelCase assignment fields', () => {
    const parsed = parseTaxonomy(
      header({
        nodes: [{ id: 'orders', name: '订单', scope: 1, parent: 2, aliases: null }],
        assignments: [{ entryId: 'rules.one', domain: 'orders', type: 'rule', crossRefs: null }],
      }),
    )
    expect(parsed.nodes[0]).toEqual({
      id: 'orders',
      name: '订单',
      scope: '',
      parent: '',
      aliases: [],
    })
    expect(parsed.assignments[0]).toEqual({
      entryId: 'rules.one',
      domain: 'orders',
      type: 'rule',
      crossRefs: [],
    })
  })

  it('reports malformed headers, payloads and field types', () => {
    expect(() => parseTaxonomy(header([]))).toThrow('必须是 JSON 对象')
    expect(() => parseTaxonomy('<!-- library-taxonomy\n{bad}\n-->')).toThrow('不是合法 JSON')
    expect(() => parseTaxonomy(header({ nodes: {}, assignments: [] }))).toThrow('nodes 必须是数组')
    expect(() => parseTaxonomy(header({ nodes: [] }))).toThrow('assignments 必须是数组')
    expect(() => parseTaxonomy(header({ nodes: [1], assignments: [] }))).toThrow('必须是对象')
    expect(() => parseTaxonomy(header({ nodes: [], assignments: [1] }))).toThrow('必须是对象')
    expect(() =>
      parseTaxonomy(header({ nodes: [{ id: 'a', name: 'A', aliases: 'x' }], assignments: [] })),
    ).toThrow('必须是字符串数组')
    expect(() =>
      parseTaxonomy(
        header({ nodes: [], assignments: [{ entry_id: 'a.b', domain: 'missing', type: 'rule' }] }),
      ),
    ).toThrow('业务域不存在')
  })

  it('renders domains without scope and subtopics without scope', () => {
    const rendered = renderTaxonomy({
      ...base(),
      nodes: [
        { id: 'orders', name: '订单', scope: '', parent: '', aliases: [] },
        { id: 'orders.cancel', name: '取消', scope: '', parent: 'orders', aliases: [] },
      ],
      assignments: [],
    })
    expect(rendered).toContain('## 订单（orders）')
    expect(rendered).toContain('- 取消（orders.cancel）')
    expect(rendered).toContain(TAXONOMY_HEADER)
  })

  it('keeps sorting stable for merge and missing ids', () => {
    const merged = mergeTaxonomyNodes(
      [{ id: 'b', name: 'B', scope: '', parent: '', aliases: [] }],
      [
        { id: 'a', name: 'A', scope: '', parent: '', aliases: [] },
        { id: 'b', name: 'B2', scope: '', parent: '', aliases: [] },
      ],
    )
    expect(merged.map((node) => node.name)).toEqual(['A', 'B'])
  })
})
