import { describe, expect, it } from 'vitest'
import { planSlimming, renderSlimPlan, type DocCandidate } from '../src/domain/repo-slim.js'

function doc(path: string, coveredBy: readonly string[] = []): DocCandidate {
  return { path, coveredBy }
}

describe('瘦身分类：状态快照与指针文件', () => {
  it('状态快照覆盖的文件可删', () => {
    const plan = planSlimming({
      docs: [doc('docs/verification/status.md')],
      keepPaths: [],
      stateCovered: new Set(['docs/verification/status.md']),
    })
    expect(plan.deletable.map((item) => item.path)).toContain('docs/verification/status.md')
  })

  it('未覆盖的文件仍阻塞', () => {
    const plan = planSlimming({
      docs: [doc('docs/unknown.md')],
      keepPaths: [],
      stateCovered: new Set(['docs/verification/status.md']),
    })
    expect(plan.blocked).toHaveLength(1)
  })

  it('指针文件列为保留而不是可删', () => {
    const plan = planSlimming({
      docs: [doc('docs/product/library/README.md')],
      keepPaths: [],
      pointerPaths: ['docs/product/library/README.md'],
    })
    expect(plan.keep.map((item) => item.path)).toContain('docs/product/library/README.md')
    expect(plan.deletable).toEqual([])
    expect(plan.blocked).toEqual([])
  })

  it('承载来源在报告里写明是状态快照', () => {
    const plan = planSlimming({
      docs: [doc('docs/verification/status.md')],
      keepPaths: [],
      stateCovered: new Set(['docs/verification/status.md']),
    })
    expect(renderSlimPlan(plan)).toContain('状态快照')
  })

  it('三类同时给出时互不干扰', () => {
    const plan = planSlimming({
      docs: [
        doc('docs/a.md'),
        doc('docs/b.md'),
        doc('docs/pointer.md'),
      ],
      keepPaths: [],
      entryIds: new Set(['a']),
      stateCovered: new Set(['docs/b.md']),
      pointerPaths: ['docs/pointer.md'],
    })
    expect(plan.deletable).toHaveLength(2)
    expect(plan.keep).toHaveLength(1)
    expect(plan.blocked).toEqual([])
  })
})
