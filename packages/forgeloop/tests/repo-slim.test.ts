import { describe, expect, it } from 'vitest'
import { planSlimming, renderSlimPlan } from '../src/domain/repo-slim.js'

describe('仓库瘦身计划', () => {
  it('已承载的文档列入可删', () => {
    const plan = planSlimming({
      docs: [
        { path: 'docs/product/product.md', coveredBy: ['product.goals', 'product.plan'] },
      ],
      keepPaths: ['docs/README.md'],
    })
    expect(plan.deletable.map((item) => item.path)).toContain('docs/product/product.md')
    expect(plan.blocked).toEqual([])
  })

  it('无承载的文档列入阻塞而不是可删', () => {
    const plan = planSlimming({
      docs: [{ path: 'docs/verification/status.md', coveredBy: [] }],
      keepPaths: ['docs/README.md'],
    })
    expect(plan.blocked.map((item) => item.path)).toContain('docs/verification/status.md')
    expect(plan.deletable).toEqual([])
  })

  it('保留路径永不删除', () => {
    const plan = planSlimming({
      docs: [{ path: 'docs/README.md', coveredBy: ['anything'] }],
      keepPaths: ['docs/README.md'],
    })
    expect(plan.keep.map((item) => item.path)).toContain('docs/README.md')
    expect(plan.deletable).toEqual([])
  })

  it('dry-run 永不声明已执行', () => {
    const plan = planSlimming({
      docs: [{ path: 'docs/a.md', coveredBy: ['x'] }],
      keepPaths: [],
    })
    expect(plan.executed).toBe(false)
  })

  it('报告列出可删、阻塞与保留三段', () => {
    const plan = planSlimming({
      docs: [
        { path: 'docs/a.md', coveredBy: ['x'] },
        { path: 'docs/b.md', coveredBy: [] },
        { path: 'docs/README.md', coveredBy: ['y'] },
      ],
      keepPaths: ['docs/README.md'],
    })
    const text = renderSlimPlan(plan)
    expect(text).toContain('可删')
    expect(text).toContain('阻塞')
    expect(text).toContain('保留')
    expect(text).toContain('docs/b.md')
  })
})
