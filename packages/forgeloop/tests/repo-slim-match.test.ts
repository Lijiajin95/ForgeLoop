import { describe, expect, it } from 'vitest'
import { planSlimming, renderSlimPlan, type DocCandidate } from '../src/domain/repo-slim.js'

function doc(path: string, coveredBy: readonly string[] = []): DocCandidate {
  return { path, coveredBy }
}

describe('瘦身分类：按条目 id 与路径双通道匹配', () => {
  it('条目正文来自 owner-confirm 时靠 id 匹配文件', () => {
    const plan = planSlimming({
      docs: [doc('docs/product/library/rules.input-triage.md')],
      keepPaths: [],
      entryIds: new Set(['rules.input-triage']),
    })
    expect(plan.deletable.map((item) => item.path)).toContain(
      'docs/product/library/rules.input-triage.md',
    )
  })

  it('条目正文来自 library-rebuild 时同样能匹配', () => {
    const plan = planSlimming({
      docs: [doc('docs/product/library/analysis.assumption-result.md')],
      keepPaths: [],
      entryIds: new Set(['analysis.assumption-result']),
    })
    expect(plan.deletable).toHaveLength(1)
  })

  it('id 不匹配且无承载时仍阻塞', () => {
    const plan = planSlimming({
      docs: [doc('docs/product/library/product.summary.md')],
      keepPaths: [],
      entryIds: new Set(['something.else']),
    })
    expect(plan.blocked).toHaveLength(1)
  })

  it('同时给出 coveredBy 与 entryIds 时仍判为可删', () => {
    const plan = planSlimming({
      docs: [doc('docs/development/architecture.md', ['architecture.layers'])],
      keepPaths: [],
      entryIds: new Set(['architecture.layers']),
    })
    expect(plan.deletable).toHaveLength(1)
  })

  it('保留路径优先于 id 匹配', () => {
    const plan = planSlimming({
      docs: [doc('docs/README.md')],
      keepPaths: ['docs/README.md'],
      entryIds: new Set(['README']),
    })
    expect(plan.keep).toHaveLength(1)
    expect(plan.deletable).toEqual([])
  })

  it('报告写明可删项的承载来源', () => {
    const plan = planSlimming({
      docs: [doc('docs/product/library/rules.input-triage.md')],
      keepPaths: [],
      entryIds: new Set(['rules.input-triage']),
    })
    expect(renderSlimPlan(plan)).toContain('rules.input-triage')
  })
})
