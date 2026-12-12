import { describe, expect, it } from 'vitest'
import {
  compareToLibrary,
  domainOfMaterial,
  groupMaterialsByDomain,
  planDomainBatches,
} from '../src/domain/library-coverage.js'
import type { TaxonomyNode } from '../src/domain/library-taxonomy.js'
import type { RebuildCandidate, RebuildEntrySnapshot } from '../src/domain/library-rebuild.js'

const NODES: TaxonomyNode[] = [
  { id: 'orders', name: '订单', scope: '订单', parent: '', aliases: ['order'] },
  { id: 'orders.cancel', name: '取消', scope: '取消与退款', parent: 'orders', aliases: [] },
  { id: 'payments', name: '支付', scope: '支付与退款', parent: '', aliases: ['refund'] },
]

function material(ref: string, text: string, locator = '正文') {
  return { ref, locator, text }
}

describe('domain material inventory', () => {
  it('fills batches across small domains and reserves room for unclassified evidence', () => {
    const mixed = [
      material('a', '订单'),
      material('b', '取消'),
      material('c', '支付'),
      material('d', '其它'),
    ]
    const plan = planDomainBatches(mixed, NODES, { perBatch: 3, maxBatches: 2 })
    expect(plan.batches.map((group) => group.materials.length)).toEqual([3, 1])
    expect(plan.overBudget).toEqual({})
    const limited = planDomainBatches(
      [...Array.from({ length: 10 }, (_, i) => material(String(i), '订单')), ...mixed],
      NODES,
      { perBatch: 3, maxBatches: 1 },
    )
    expect(limited.batches[0]?.materials.map((m) => m.ref)).toContain('d')
    expect(new Set(limited.batches.flatMap((b) => b.materials)).size).toBe(3)
  })

  it('assigns materials to the most specific matching domain', () => {
    expect(domainOfMaterial(material('docs/cancel.md', '已发货订单取消规则'), NODES)).toBe(
      'orders.cancel',
    )
    expect(domainOfMaterial(material('docs/pay.md', '支付与退款处理'), NODES)).toBe('payments')
    expect(domainOfMaterial(material('docs/other.md', '与业务无关'), NODES)).toBe('')
  })

  it('groups materials and keeps unclassified ones separate', () => {
    const groups = groupMaterialsByDomain(
      [
        material('docs/cancel.md', '取消规则'),
        material('docs/pay.md', '支付退款'),
        material('docs/other.md', '未归类说明'),
      ],
      NODES,
    )
    expect(groups.groups.map((group) => group.domainId)).toEqual(['orders.cancel', 'payments'])
    expect(groups.unclassified).toHaveLength(1)
  })

  it('plans batches per domain and reports budget overflow and empty domains', () => {
    const plan = planDomainBatches(
      Array.from({ length: 5 }, (_, index) => material(`docs/cancel-${index}.md`, '取消规则')),
      NODES,
      { perBatch: 2, maxBatches: 2 },
    )
    expect(plan.batches).toHaveLength(2)
    expect(plan.batches.every((batch) => batch.domainId === 'orders.cancel')).toBe(true)
    expect(plan.overBudget['orders.cancel']).toBe(1)
    expect(plan.insufficient).toEqual(['orders', 'payments'])
  })
})

function candidate(overrides: Partial<RebuildCandidate> = {}): RebuildCandidate {
  return {
    id: 'rules.cancel-shipped-order',
    title: '已发货订单的取消',
    topics: ['order.cancel'],
    summary: '已发货订单在签收前可以取消。',
    scope: '订单履约',
    goal: '允许用户取消已发货订单。',
    actors: ['下单用户'],
    trigger: '订单已发货且未签收。',
    behavior: '系统接受取消并生成退款。',
    rules: ['签收后不允许取消'],
    exceptions: ['已签收：拒绝取消'],
    acceptance: ['用户看到“已取消，退款处理中”'],
    evidence: [],
    confidence: 'high',
    gaps: [],
    ...overrides,
  }
}

function snapshot(overrides: Partial<RebuildEntrySnapshot> = {}): RebuildEntrySnapshot {
  return {
    id: 'rules.cancel-shipped-order',
    status: 'confirmed',
    path: 'docs/product/library/rules.cancel-shipped-order.md',
    sha256: 'sha',
    source: 'owner-decision',
    title: '已发货订单的取消',
    topics: ['order.cancel'],
    summary: '已发货订单在签收前可以取消。',
    ...overrides,
  }
}

describe('pre-publish library comparison', () => {
  it('classifies new rules, synonyms and conflict suggestions', () => {
    expect(compareToLibrary(candidate({ id: 'rules.new' }), []).kind).toBe('new')
    expect(compareToLibrary(candidate({ id: 'rules.new' }), [snapshot()]).kind).toBe('synonym')
    expect(
      compareToLibrary(
        candidate({
          id: 'rules.new',
          title: '已发货订单的取消（补充）',
          summary: '增加部分取消的说明。',
        }),
        [snapshot()],
      ).kind,
    ).toBe('supplement')
    expect(
      compareToLibrary(
        candidate({
          id: 'rules.new',
          topics: ['order.cancel'],
          title: '已发货订单的取消',
          summary: '已发货订单不可取消。',
          behavior: '系统拒绝取消。',
        }),
        [snapshot()],
      ).kind,
    ).toBe('conflict')
  })
})
