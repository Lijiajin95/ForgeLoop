import { describe, expect, it } from 'vitest'
import { observationBatchOf } from '../src/domain/architecture-observations.js'
import { declaredArchitectureObservations } from '../src/domain/architecture-declarations.js'
import { parseUnifiedDiff } from '../src/domain/architecture-retention.js'

const from = '2026-12-01T00:00:00.000Z'
const to = '2026-12-02T00:00:00.000Z'
const sample = { id: 'orders', at: from, values: { expected: 3, missing: 1 } }
const batch = {
  metric: 'required-relations',
  cohort: 'order-scope',
  from,
  to,
  commit: 'a'.repeat(40),
  source: { kind: 'contract', ref: 'contracts/architecture.json' },
  completeness: 'complete',
  samples: [sample],
}
describe('observation input and evidence scope', () => {
  it('accepts both observation window endpoints and complete 64-character Git identities', () => {
    const samples = [sample, { ...sample, id: 'returns', at: to }]
    const candidate = { ...batch, samples, commit: 'b'.repeat(64) }
    expect(observationBatchOf(candidate)).toEqual(candidate)
  })
  it.each([
    [null, '观察批次必须是对象'],
    [{ ...batch, metric: 'unknown-metric' }, '未登记的架构指标 unknown-metric'],
    [{ ...batch, from: 'yesterday' }, '无效的起始时间'],
    [{ ...batch, from: to, to: from }, '观察窗口的起始时间晚于结束时间'],
    [{ ...batch, samples: [] }, '观察证据批次的样本数应为 1–10000'],
    [{ ...batch, samples: 'none' }, '观察证据批次的样本数应为 1–10000'],
    [{ ...batch, samples: [sample, sample] }, '同一批次包含重复样本身份'],
    [{ ...batch, commit: undefined }, '提交观测需要完整的 Git SHA'],
    [{ ...batch, commit: 'abcdefg' }, '提交观测需要完整的 Git SHA'],
    [{ ...batch, completeness: 'unknown' }, '需注明样本覆盖范围'],
  ] as const)('rejects invalid batch %o', (raw, reason) => {
    expect(() => observationBatchOf(raw)).toThrow(reason)
  })
  it('rejects an excessive sample count before deduplicating identities', () => {
    const samples = Array.from({ length: 10001 }, () => sample)
    expect(() => observationBatchOf({ ...batch, samples })).toThrow(
      '观察证据批次的样本数应为 1–10000',
    )
  })
  it.each([
    [undefined, '样本缺少原始字段'],
    [{}, '样本缺少原始字段'],
    [{ extra: 3 }, '无效的样本字段 extra'],
    [{ expected: -1 }, '无效的样本字段 expected'],
    [{ missing: Number.POSITIVE_INFINITY }, '无效的样本字段 missing'],
    [{ missing: Number.MAX_SAFE_INTEGER + 1 }, '无效的样本字段 missing'],
  ] as const)('requires registered, bounded raw measurements %o', (values, reason) => {
    expect(() => observationBatchOf({ ...batch, samples: [{ ...sample, values }] })).toThrow(reason)
  })
  it('accepts a fully excluded cohort only with explicit reasons and counts', () => {
    expect(
      observationBatchOf({
        ...batch,
        samples: [],
        exclusions: [{ reason: '  incomplete input  ', count: 2 }],
      }),
    ).toMatchObject({ samples: [], exclusions: [{ reason: 'incomplete input', count: 2 }] })
    for (const exclusions of [
      {},
      Array.from({ length: 65 }, () => ({ reason: 'missing', count: 1 })),
    ]) {
      expect(() => observationBatchOf({ ...batch, exclusions })).toThrow(
        '排除原因必须是数组且不超过 64 项',
      )
    }
    for (const exclusion of [
      null,
      { reason: ' ', count: 2 },
      { reason: 'x'.repeat(401), count: 1 },
      { reason: 'missing', count: '2' },
      { reason: 'missing', count: 0.5 },
      { reason: 'missing', count: -1 },
    ]) {
      expect(() => observationBatchOf({ ...batch, exclusions: [exclusion] })).toThrow(
        '排除原因需要非空原因和有效数量',
      )
    }
  })
  it('does not infer component boundaries from an incomplete declaration', () => {
    const nodes = [
      { path: 'src/order.ts', layer: 'api', dependsOn: ['src/billing.ts'] },
      { path: 'src/billing.ts', layer: 'core', dependsOn: [] },
    ]
    const components = [
      { id: 'order', files: ['src/order.ts'], capabilities: [], publicFiles: [] },
      {
        id: 'billing',
        files: ['src/billing.ts'],
        capabilities: [],
        publicFiles: ['src/billing.ts'],
      },
    ]
    expect(declaredArchitectureObservations(nodes, { revision: 'v1', components })).toMatchObject([
      { metric: 'boundary-leaks', values: [{ values: { approved: 1, privateUses: 0 } }] },
    ])
    const incomplete = components.map((component) => ({
      ...component,
      publicFiles: 'src/billing.ts',
    }))
    expect(
      declaredArchitectureObservations(nodes, { revision: 'v1', components: incomplete }),
    ).toEqual([])
  })
})

it('retains the old deletion path when a nonstandard diff prefix supplies no b/ path', () => {
  const diff = [
    'diff --git invoice.ts invoice.ts',
    'deleted file mode 100644',
    '--- invoice.ts',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-old',
    'diff --git detached-fragment',
    'GIT binary patch',
  ].join('\n')
  expect(parseUnifiedDiff(diff)).toEqual([
    { path: 'invoice.ts', oldPath: 'invoice.ts', kind: 'deleted', removed: ['old'], added: [] },
    { path: '', oldPath: null, kind: 'binary', removed: [], added: [] },
  ])
})
