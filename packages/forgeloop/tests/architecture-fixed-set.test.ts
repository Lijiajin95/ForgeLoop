import { describe, expect, it } from 'vitest'
import {
  fixedSetPropagationCost,
  type FixedSetNode,
  type FixedSetReachablePair,
} from '../src/domain/architecture-fixed-set.js'

function node(path: string, dependsOn: readonly string[] = [], layer = 'core'): FixedSetNode {
  return { path, layer, dependsOn }
}

function pairList(pairs: readonly FixedSetReachablePair[]): string[] {
  return pairs.map(({ from, to }) => from + ' -> ' + to)
}

describe('固定集合传播成本', () => {
  it('无依赖模块：只计自可达对，PC = |S| / |S|²', () => {
    const graph = [node('a.ts'), node('b.ts'), node('c.ts')]
    const result = fixedSetPropagationCost({ baseline: graph, target: graph })
    expect(result.status).toBe('measured')
    expect(result.selfPairsIncluded).toBe(true)
    expect(result.commonModules).toEqual(['a.ts', 'b.ts', 'c.ts'])
    expect(result.commonModuleCount).toBe(3)
    expect(result.addedModuleCount).toBe(0)
    expect(result.removedModuleCount).toBe(0)
    expect(result.baselineFixedReachablePairs).toBe(3)
    expect(result.targetFixedReachablePairs).toBe(3)
    expect(result.pcFixedBaseline).toBeCloseTo(1 / 3, 12)
    expect(result.pcFixedTarget).toBeCloseTo(1 / 3, 12)
    expect(result.pcFixedDelta).toBe(0)
    expect(result.rawReachablePairsBaseline).toBe(3)
    expect(result.rawPcBaseline).toBeCloseTo(1 / 3, 12)
    expect(result.addedReachablePairs).toEqual([])
    expect(result.removedReachablePairs).toEqual([])
    expect(result.topContributingFiles).toEqual([])
  })

  it('线性依赖 a→b→c：6 个可达对，固定集合 PC 与原始 PC 一致', () => {
    const graph = [node('a.ts', ['b.ts']), node('b.ts', ['c.ts']), node('c.ts')]
    const result = fixedSetPropagationCost({ baseline: graph, target: graph })
    expect(result.baselineFixedReachablePairs).toBe(6)
    expect(result.targetFixedReachablePairs).toBe(6)
    expect(result.pcFixedBaseline).toBeCloseTo(6 / 9, 12)
    expect(result.pcFixedTarget).toBeCloseTo(6 / 9, 12)
    expect(result.pcFixedDelta).toBe(0)
    expect(result.rawReachablePairsBaseline).toBe(6)
    expect(result.rawPcBaseline).toBeCloseTo(6 / 9, 12)
    expect(result.pcFixedBaseline).toBe(result.rawPcBaseline)
    expect(result.pcFixedTarget).toBe(result.rawPcTarget)
    expect(result.addedReachablePairs).toEqual([])
    expect(result.removedReachablePairs).toEqual([])
  })

  it('星形依赖：三个叶子依赖枢纽，共 7 个可达对', () => {
    const graph = [
      node('leaf-1.ts', ['hub.ts']),
      node('leaf-2.ts', ['hub.ts']),
      node('leaf-3.ts', ['hub.ts']),
      node('hub.ts'),
    ]
    const result = fixedSetPropagationCost({ baseline: graph, target: graph })
    expect(result.baselineFixedReachablePairs).toBe(7)
    expect(result.targetFixedReachablePairs).toBe(7)
    expect(result.pcFixedBaseline).toBeCloseTo(7 / 16, 12)
    expect(result.pcFixedDelta).toBe(0)
  })

  it('菱形依赖：9 个可达对，PC = 9/16', () => {
    const graph = [
      node('a.ts', ['b.ts', 'c.ts']),
      node('b.ts', ['d.ts']),
      node('c.ts', ['d.ts']),
      node('d.ts'),
    ]
    const result = fixedSetPropagationCost({ baseline: graph, target: graph })
    expect(result.baselineFixedReachablePairs).toBe(9)
    expect(result.targetFixedReachablePairs).toBe(9)
    expect(result.pcFixedBaseline).toBeCloseTo(9 / 16, 12)
    expect(result.pcFixedDelta).toBe(0)
  })

  it('循环依赖：所有模块互相可达，PC = 1，自可达对计入', () => {
    const graph = [node('a.ts', ['b.ts']), node('b.ts', ['c.ts']), node('c.ts', ['a.ts'])]
    const result = fixedSetPropagationCost({ baseline: graph, target: graph })
    expect(result.selfPairsIncluded).toBe(true)
    expect(result.baselineFixedReachablePairs).toBe(9)
    expect(result.pcFixedBaseline).toBe(1)
    expect(result.pcFixedTarget).toBe(1)
    expect(result.pcFixedDelta).toBe(0)
    expect(result.addedReachablePairs).toEqual([])
    expect(result.removedReachablePairs).toEqual([])
  })

  it('新增孤立模块：固定集合 PC 不变，只新增该模块自身的可达对', () => {
    const baseline = [node('a.ts', ['b.ts']), node('b.ts')]
    const target = [...baseline, node('new.ts')]
    const result = fixedSetPropagationCost({ baseline, target })
    expect(result.commonModules).toEqual(['a.ts', 'b.ts'])
    expect(result.addedModules).toEqual(['new.ts'])
    expect(result.removedModules).toEqual([])
    expect(result.commonModuleCount).toBe(2)
    expect(result.addedModuleCount).toBe(1)
    expect(result.removedModuleCount).toBe(0)
    expect(result.baselineFixedReachablePairs).toBe(3)
    expect(result.targetFixedReachablePairs).toBe(3)
    expect(result.pcFixedBaseline).toBeCloseTo(3 / 4, 12)
    expect(result.pcFixedTarget).toBeCloseTo(3 / 4, 12)
    expect(result.pcFixedDelta).toBe(0)
    expect(result.addedReachablePairs).toEqual([])
    expect(pairList(result.addedModuleReachablePairs)).toEqual(['new.ts -> new.ts'])
    expect(result.newModuleIntroducedPaths).toEqual([])
    expect(result.existingModuleOnlyNewPaths).toEqual([])
  })

  it('删除低耦合模块：固定集合 PC 不变', () => {
    const baseline = [node('a.ts', ['b.ts']), node('b.ts'), node('orphan.ts')]
    const target = [node('a.ts', ['b.ts']), node('b.ts')]
    const result = fixedSetPropagationCost({ baseline, target })
    expect(result.commonModules).toEqual(['a.ts', 'b.ts'])
    expect(result.addedModules).toEqual([])
    expect(result.removedModules).toEqual(['orphan.ts'])
    expect(result.addedModuleCount).toBe(0)
    expect(result.removedModuleCount).toBe(1)
    expect(result.pcFixedBaseline).toBeCloseTo(3 / 4, 12)
    expect(result.pcFixedTarget).toBeCloseTo(3 / 4, 12)
    expect(result.pcFixedDelta).toBe(0)
    expect(result.removedReachablePairs).toEqual([])
    expect(pairList(result.removedModuleReachablePairs)).toEqual(['orphan.ts -> orphan.ts'])
  })

  it('删除高耦合中介模块：原有模块之间的可达关系被消除', () => {
    const baseline = [node('a.ts', ['mid.ts']), node('mid.ts', ['b.ts']), node('b.ts')]
    const target = [node('a.ts'), node('b.ts')]
    const result = fixedSetPropagationCost({ baseline, target })
    expect(result.removedModules).toEqual(['mid.ts'])
    expect(result.baselineFixedReachablePairs).toBe(3)
    expect(result.targetFixedReachablePairs).toBe(2)
    expect(pairList(result.removedReachablePairs)).toEqual(['a.ts -> b.ts'])
    expect(result.addedReachablePairs).toEqual([])
    expect(result.pcFixedBaseline).toBeCloseTo(3 / 4, 12)
    expect(result.pcFixedTarget).toBeCloseTo(2 / 4, 12)
    expect(result.pcFixedDelta).toBeCloseTo(-1 / 4, 12)
    expect(pairList(result.removedModuleReachablePairs)).toEqual([
      'a.ts -> mid.ts',
      'mid.ts -> b.ts',
      'mid.ts -> mid.ts',
    ])
  })

  it('确认的文件重命名：映射后仍是同一共同模块', () => {
    const baseline = [node('old.ts', ['shared.ts']), node('shared.ts')]
    const target = [node('new.ts', ['shared.ts']), node('shared.ts')]
    const result = fixedSetPropagationCost({
      baseline,
      target,
      renames: { 'old.ts': 'new.ts' },
    })
    expect(result.commonModules).toEqual(['new.ts', 'shared.ts'])
    expect(result.addedModules).toEqual([])
    expect(result.removedModules).toEqual([])
    expect(result.commonModuleCount).toBe(2)
    expect(result.appliedRenames).toEqual([{ from: 'old.ts', to: 'new.ts' }])
    expect(result.ignoredRenames).toEqual([])
    expect(result.baselineFixedReachablePairs).toBe(3)
    expect(result.targetFixedReachablePairs).toBe(3)
    expect(result.pcFixedBaseline).toBeCloseTo(3 / 4, 12)
    expect(result.pcFixedTarget).toBeCloseTo(3 / 4, 12)
    expect(result.pcFixedDelta).toBe(0)
    expect(result.addedReachablePairs).toEqual([])
  })

  it('重命名后依赖变化：固定集合内新增可达关系', () => {
    const baseline = [node('old.ts', ['shared.ts']), node('shared.ts')]
    const target = [node('new.ts', ['shared.ts']), node('shared.ts', ['new.ts'])]
    const result = fixedSetPropagationCost({
      baseline,
      target,
      renames: { 'old.ts': 'new.ts' },
    })
    expect(result.commonModules).toEqual(['new.ts', 'shared.ts'])
    expect(result.baselineFixedReachablePairs).toBe(3)
    expect(result.targetFixedReachablePairs).toBe(4)
    expect(pairList(result.addedReachablePairs)).toEqual(['shared.ts -> new.ts'])
    expect(result.pcFixedBaseline).toBeCloseTo(3 / 4, 12)
    expect(result.pcFixedTarget).toBe(1)
    expect(result.pcFixedDelta).toBeCloseTo(1 / 4, 12)
  })

  it('重命名未经确认：删除与新增不强行关联', () => {
    const baseline = [node('old.ts', ['shared.ts']), node('shared.ts')]
    const target = [node('new.ts', ['shared.ts']), node('shared.ts')]
    const result = fixedSetPropagationCost({ baseline, target })
    expect(result.commonModules).toEqual(['shared.ts'])
    expect(result.addedModules).toEqual(['new.ts'])
    expect(result.removedModules).toEqual(['old.ts'])
    expect(result.commonModuleCount).toBe(1)
    expect(result.addedModuleCount).toBe(1)
    expect(result.removedModuleCount).toBe(1)
    expect(result.appliedRenames).toEqual([])
    expect(result.ignoredRenames).toEqual([])
    expect(result.baselineFixedReachablePairs).toBe(1)
    expect(result.targetFixedReachablePairs).toBe(1)
    expect(result.pcFixedDelta).toBe(0)
  })

  it('无法确认的重命名条目不产生关联，并给出原因', () => {
    const baseline = [node('a.ts', ['b.ts']), node('b.ts')]
    const target = [node('x.ts', ['b.ts']), node('b.ts')]
    const result = fixedSetPropagationCost({
      baseline,
      target,
      renames: {
        'a.ts': 'missing.ts',
        'b.ts': 'x.ts',
        'ghost.ts': 'x.ts',
      },
    })
    expect(result.commonModules).toEqual(['b.ts'])
    expect(result.addedModules).toEqual(['x.ts'])
    expect(result.removedModules).toEqual(['a.ts'])
    expect(result.appliedRenames).toEqual([])
    expect(result.ignoredRenames).toEqual([
      { from: 'a.ts', to: 'missing.ts', reason: 'target-missing' },
      { from: 'b.ts', to: 'x.ts', reason: 'source-still-present' },
      { from: 'ghost.ts', to: 'x.ts', reason: 'source-missing' },
    ])
  })

  it('重命名目标已存在或互相争抢时不强行合并', () => {
    const baseline = [node('a.ts', ['b.ts']), node('b.ts')]
    const target = [node('x.ts', ['b.ts']), node('b.ts')]
    const existingTarget = fixedSetPropagationCost({
      baseline,
      target,
      renames: { 'a.ts': 'b.ts' },
    })
    expect(existingTarget.ignoredRenames).toEqual([
      { from: 'a.ts', to: 'b.ts', reason: 'target-already-present' },
    ])
    expect(existingTarget.commonModules).toEqual(['b.ts'])
    expect(existingTarget.addedModules).toEqual(['x.ts'])
    expect(existingTarget.removedModules).toEqual(['a.ts'])

    const ambiguous = fixedSetPropagationCost({
      baseline: [node('a.ts'), node('b.ts')],
      target: [node('x.ts')],
      renames: { 'a.ts': 'x.ts', 'b.ts': 'x.ts' },
    })
    expect(ambiguous.status).toBe('missing')
    expect(ambiguous.ignoredRenames).toEqual([
      { from: 'a.ts', to: 'x.ts', reason: 'ambiguous-target' },
      { from: 'b.ts', to: 'x.ts', reason: 'ambiguous-target' },
    ])
    expect(ambiguous.reasons.map(({ code }) => code)).toEqual(['empty-common-set'])
  })
})

describe('固定集合传播成本 · 缺失与不完整', () => {
  it('相同依赖图、不同内部复杂度与输入顺序：固定集合 PC 不变', () => {
    const baseline = [
      node('a.ts', ['b.ts', 'c.ts'], 'alpha'),
      node('b.ts', ['d.ts'], 'beta'),
      node('c.ts', ['d.ts'], 'gamma'),
      node('d.ts', [], 'delta'),
    ]
    const target = [
      node('d.ts', [], 'other'),
      node('c.ts', ['d.ts'], 'other'),
      node('b.ts', ['d.ts'], 'other'),
      node('a.ts', ['c.ts', 'b.ts'], 'other'),
    ]
    const same = fixedSetPropagationCost({ baseline, target: baseline })
    const shuffled = fixedSetPropagationCost({ baseline, target })
    expect(shuffled.pcFixedBaseline).toBe(same.pcFixedBaseline)
    expect(shuffled.pcFixedTarget).toBe(same.pcFixedTarget)
    expect(shuffled.pcFixedBaseline).toBeCloseTo(9 / 16, 12)
    expect(shuffled.pcFixedDelta).toBe(0)
    expect(shuffled.addedReachablePairs).toEqual([])
    expect(shuffled.removedReachablePairs).toEqual([])
    expect(shuffled.commonModules).toEqual(['a.ts', 'b.ts', 'c.ts', 'd.ts'])
  })

  it('共同模块集合为空：给出缺失原因与 null，而不是零值', () => {
    const result = fixedSetPropagationCost({ baseline: [node('a.ts')], target: [node('b.ts')] })
    expect(result.status).toBe('missing')
    expect(result.reasons.map(({ code }) => code)).toEqual(['empty-common-set'])
    expect(result.pcFixedBaseline).toBeNull()
    expect(result.pcFixedTarget).toBeNull()
    expect(result.pcFixedDelta).toBeNull()
    expect(result.rawPcBaseline).toBeNull()
    expect(result.rawPcTarget).toBeNull()
    expect(result.rawPcDelta).toBeNull()
    expect(result.baselineFixedReachablePairs).toBeNull()
    expect(result.targetFixedReachablePairs).toBeNull()
    expect(result.addedReachablePairCount).toBeNull()
    expect(result.removedReachablePairCount).toBeNull()
    expect(result.netReachablePairCount).toBeNull()
    expect(result.commonModuleCount).toBe(0)
    expect(result.addedModuleCount).toBe(1)
    expect(result.removedModuleCount).toBe(1)
    expect(result.addedModules).toEqual(['b.ts'])
    expect(result.removedModules).toEqual(['a.ts'])
    expect(result.addedReachablePairs).toEqual([])
    expect(result.topContributingFiles).toEqual([])
  })

  it('目标依赖图不完整：给出缺失原因与 null，而不是零值', () => {
    const baseline = [node('a.ts', ['b.ts']), node('b.ts')]
    const target = { nodes: [node('a.ts', ['b.ts']), node('b.ts')], complete: false }
    const result = fixedSetPropagationCost({ baseline, target })
    expect(result.status).toBe('missing')
    expect(result.reasons.map(({ code }) => code)).toEqual(['incomplete-graph'])
    expect(result.targetComplete).toBe(false)
    expect(result.baselineComplete).toBe(true)
    expect(result.pcFixedBaseline).toBeNull()
    expect(result.pcFixedTarget).toBeNull()
    expect(result.pcFixedDelta).toBeNull()
    expect(result.rawPcBaseline).toBeNull()
    expect(result.rawPcTarget).toBeNull()
    expect(result.commonModuleCount).toBeNull()
    expect(result.addedModuleCount).toBeNull()
    expect(result.removedModuleCount).toBeNull()
    expect(result.commonModules).toEqual([])
    expect(result.addedModules).toEqual([])
    expect(result.removedModules).toEqual([])
    expect(result.topContributingFiles).toEqual([])
  })

  it('基线显式标记不完整时同样缺失，且不报告模块计数', () => {
    const result = fixedSetPropagationCost({
      baseline: { nodes: [node('a.ts')], complete: false },
      target: [node('a.ts')],
    })
    expect(result.status).toBe('missing')
    expect(result.baselineComplete).toBe(false)
    expect(result.targetComplete).toBe(true)
    expect(result.reasons).toEqual([
      { code: 'incomplete-graph', message: '基线依赖图不完整：评估未提供完整依赖图' },
    ])
    expect(result.commonModuleCount).toBeNull()
    expect(result.pcFixedBaseline).toBeNull()
    expect(result.pcFixedTarget).toBeNull()
  })

  it('依赖目标缺失等结构缺口视为不完整依赖图，不产生零值', () => {
    const result = fixedSetPropagationCost({
      baseline: { nodes: [node('a.ts', ['ghost.ts'])], complete: true },
      target: [node('a.ts')],
    })
    expect(result.status).toBe('missing')
    expect(result.baselineComplete).toBe(false)
    expect(result.reasons.map(({ code }) => code)).toEqual(['incomplete-graph'])
    expect(result.pcFixedBaseline).toBeNull()

    const both = fixedSetPropagationCost({
      baseline: { nodes: [node('a.ts'), node('a.ts')], complete: false },
      target: { nodes: [node('a.ts')], complete: false },
    })
    expect(both.status).toBe('missing')
    expect(both.reasons).toHaveLength(2)
    expect(both.baselineComplete).toBe(false)
    expect(both.targetComplete).toBe(false)
    expect(both.pcFixedTarget).toBeNull()
  })
})

describe('固定集合传播成本 · 路径与归因', () => {
  it('可达路径允许经过集合外的新增模块', () => {
    const baseline = [node('a.ts', ['b.ts']), node('b.ts')]
    const target = [node('a.ts', ['x.ts']), node('x.ts', ['b.ts']), node('b.ts')]
    const result = fixedSetPropagationCost({ baseline, target })
    expect(result.commonModules).toEqual(['a.ts', 'b.ts'])
    expect(result.addedModules).toEqual(['x.ts'])
    expect(result.baselineFixedReachablePairs).toBe(3)
    expect(result.targetFixedReachablePairs).toBe(3)
    expect(result.pcFixedDelta).toBe(0)
    expect(result.addedReachablePairs).toEqual([])
    expect(pairList(result.addedModuleReachablePairs)).toEqual([
      'a.ts -> x.ts',
      'x.ts -> b.ts',
      'x.ts -> x.ts',
    ])
  })

  it('可达路径允许经过集合外的已删除模块', () => {
    const baseline = [node('a.ts', ['x.ts']), node('x.ts', ['b.ts']), node('b.ts')]
    const target = [node('a.ts', ['b.ts']), node('b.ts')]
    const result = fixedSetPropagationCost({ baseline, target })
    expect(result.removedModules).toEqual(['x.ts'])
    expect(result.baselineFixedReachablePairs).toBe(3)
    expect(result.targetFixedReachablePairs).toBe(3)
    expect(result.pcFixedDelta).toBe(0)
    expect(result.removedReachablePairs).toEqual([])
    expect(pairList(result.removedModuleReachablePairs)).toEqual([
      'a.ts -> x.ts',
      'x.ts -> b.ts',
      'x.ts -> x.ts',
    ])
  })

  it('拆分新模块引入的路径与原有模块间新增路径，并归因到文件和组件', () => {
    const baseline = [
      node('a.ts', ['b.ts'], 'alpha'),
      node('b.ts', [], 'alpha'),
      node('c.ts', [], 'beta'),
    ]
    const target = [
      node('a.ts', ['b.ts', 'x.ts'], 'alpha'),
      node('x.ts', ['c.ts'], 'alpha'),
      node('b.ts', [], 'alpha'),
      node('c.ts', [], 'beta'),
    ]
    const result = fixedSetPropagationCost({ baseline, target })
    expect(result.addedReachablePairCount).toBe(1)
    expect(pairList(result.addedReachablePairs)).toEqual(['a.ts -> c.ts'])
    expect(pairList(result.existingModuleNewPaths)).toEqual(['a.ts -> c.ts'])
    expect(pairList(result.newModuleIntroducedPaths)).toEqual(['a.ts -> c.ts'])
    expect(result.existingModuleOnlyNewPaths).toEqual([])
    expect(result.removedReachablePairs).toEqual([])
    expect(pairList(result.addedModuleReachablePairs)).toEqual([
      'a.ts -> x.ts',
      'x.ts -> c.ts',
      'x.ts -> x.ts',
    ])
    expect(
      result.topContributingFiles.map(({ path, contribution, newModule }) => [
        path,
        contribution,
        newModule,
      ]),
    ).toEqual([
      ['a.ts', 1, false],
      ['c.ts', 1, false],
      ['x.ts', 1, true],
    ])
    expect(result.componentSource).toBe('layer')
    expect(
      result.topContributingComponents.map(({ id, contribution }) => [id, contribution]),
    ).toEqual([
      ['alpha', 2],
      ['beta', 1],
    ])

    const declared = fixedSetPropagationCost({
      baseline,
      target,
      components: [
        { id: 'two', files: ['c.ts'] },
        { id: 'one', files: ['a.ts', 'x.ts'] },
      ],
    })
    expect(declared.componentSource).toBe('declared')
    expect(
      declared.topContributingComponents.map(({ id, contribution }) => [id, contribution]),
    ).toEqual([
      ['one', 2],
      ['two', 1],
    ])

    const limited = fixedSetPropagationCost({ baseline, target, topLimit: 1 })
    expect(limited.topContributingFiles.map(({ path }) => path)).toEqual(['a.ts'])
    expect(limited.topContributingComponents.map(({ id }) => id)).toEqual(['alpha'])
  })

  it('消除可达关系与净变化', () => {
    const baseline = [node('a.ts', ['b.ts']), node('b.ts', ['c.ts']), node('c.ts')]
    const target = [node('a.ts', ['b.ts']), node('b.ts'), node('c.ts')]
    const result = fixedSetPropagationCost({ baseline, target })
    expect(result.baselineFixedReachablePairs).toBe(6)
    expect(result.targetFixedReachablePairs).toBe(4)
    expect(result.addedReachablePairCount).toBe(0)
    expect(result.removedReachablePairCount).toBe(2)
    expect(result.netReachablePairCount).toBe(-2)
    expect(pairList(result.removedReachablePairs)).toEqual(['a.ts -> c.ts', 'b.ts -> c.ts'])
    expect(result.pcFixedBaseline).toBeCloseTo(6 / 9, 12)
    expect(result.pcFixedTarget).toBeCloseTo(4 / 9, 12)
    expect(result.pcFixedDelta).toBeCloseTo(-2 / 9, 12)
    expect(result.topContributingFiles).toEqual([])
  })

  it('同时存在新增与消除：net 为差值，增长贡献按新增计', () => {
    const baseline = [node('a.ts', ['b.ts']), node('b.ts'), node('c.ts')]
    const target = [node('a.ts', ['c.ts']), node('b.ts'), node('c.ts')]
    const result = fixedSetPropagationCost({ baseline, target })
    expect(pairList(result.addedReachablePairs)).toEqual(['a.ts -> c.ts'])
    expect(pairList(result.removedReachablePairs)).toEqual(['a.ts -> b.ts'])
    expect(result.netReachablePairCount).toBe(0)
    expect(result.pcFixedDelta).toBe(0)
    expect(
      result.topContributingFiles.map(
        ({ path, contribution, removedContribution, netContribution }) => [
          path,
          contribution,
          removedContribution,
          netContribution,
        ],
      ),
    ).toEqual([
      ['a.ts', 1, 1, 0],
      ['c.ts', 1, 0, 1],
    ])
  })

  it('原始 PC 随新模块加入变化，固定集合 PC 只比较同一组模块', () => {
    const baseline = [node('a.ts', ['b.ts']), node('b.ts')]
    const target = [node('a.ts', ['b.ts']), node('b.ts'), node('n.ts', ['a.ts'])]
    const result = fixedSetPropagationCost({ baseline, target })
    expect(result.rawReachablePairsBaseline).toBe(3)
    expect(result.rawReachablePairsTarget).toBe(6)
    expect(result.rawPcBaseline).toBeCloseTo(3 / 4, 12)
    expect(result.rawPcTarget).toBeCloseTo(6 / 9, 12)
    expect(result.rawPcDelta).toBeCloseTo(6 / 9 - 3 / 4, 12)
    expect(result.baselineFixedReachablePairs).toBe(3)
    expect(result.targetFixedReachablePairs).toBe(3)
    expect(result.pcFixedBaseline).toBeCloseTo(3 / 4, 12)
    expect(result.pcFixedTarget).toBeCloseTo(3 / 4, 12)
    expect(result.pcFixedDelta).toBe(0)
  })
})

describe('固定集合传播成本 · 排序与组件归因', () => {
  it('输入顺序不影响结果，可达对按 from、to 排序', () => {
    const baseline = [
      node('a.ts', ['b.ts', 'c.ts']),
      node('b.ts', ['d.ts']),
      node('c.ts', ['d.ts']),
      node('d.ts'),
    ]
    const target = [
      node('a.ts', ['c.ts']),
      node('b.ts', ['c.ts']),
      node('c.ts', ['d.ts']),
      node('d.ts'),
      node('e.ts', ['a.ts']),
    ]
    const first = fixedSetPropagationCost({ baseline, target })
    const second = fixedSetPropagationCost({
      baseline: [...baseline]
        .reverse()
        .map((item) => ({ ...item, dependsOn: [...item.dependsOn].reverse() })),
      target: [...target]
        .reverse()
        .map((item) => ({ ...item, dependsOn: [...item.dependsOn].reverse() })),
    })
    expect(second).toEqual(first)
    expect(first.addedReachablePairCount).toBe(1)
    expect(pairList(first.addedReachablePairs)).toEqual(['b.ts -> c.ts'])
    expect(pairList(first.removedReachablePairs)).toEqual(['a.ts -> b.ts'])
    expect(first.existingModuleOnlyNewPaths).toEqual(first.addedReachablePairs)
    expect(first.newModuleIntroducedPaths).toEqual([])
    const pairs = pairList(first.addedReachablePairs)
    expect(pairs).toEqual([...pairs].sort())
  })

  it('消除可达对的归因计入组件净贡献，中间节点计为桥接', () => {
    const baseline = [
      node('a.ts', ['m.ts']),
      node('m.ts', ['b.ts']),
      node('b.ts'),
      node('c.ts'),
      node('d.ts'),
    ]
    const target = [
      node('a.ts'),
      node('b.ts'),
      node('c.ts', ['n.ts']),
      node('n.ts', ['d.ts']),
      node('d.ts'),
    ]
    const result = fixedSetPropagationCost({ baseline, target })
    expect(result.commonModules).toEqual(['a.ts', 'b.ts', 'c.ts', 'd.ts'])
    expect(result.addedModules).toEqual(['n.ts'])
    expect(result.removedModules).toEqual(['m.ts'])
    expect(result.baselineFixedReachablePairs).toBe(5)
    expect(result.targetFixedReachablePairs).toBe(5)
    expect(pairList(result.addedReachablePairs)).toEqual(['c.ts -> d.ts'])
    expect(pairList(result.removedReachablePairs)).toEqual(['a.ts -> b.ts'])
    expect(pairList(result.newModuleIntroducedPaths)).toEqual(['c.ts -> d.ts'])
    expect(
      result.topContributingFiles.map(
        ({ path, contribution, removedContribution, netContribution }) => [
          path,
          contribution,
          removedContribution,
          netContribution,
        ],
      ),
    ).toEqual([
      ['c.ts', 1, 0, 1],
      ['d.ts', 1, 0, 1],
      ['n.ts', 1, 0, 1],
    ])
    expect(result.topContributingComponents).toEqual([
      {
        id: 'core',
        addedSource: 1,
        addedTarget: 1,
        addedBridge: 1,
        contribution: 3,
        removedContribution: 3,
        netContribution: 0,
      },
    ])
  })

  it('声明组件只统计其文件，未归属文件不计入组件', () => {
    const baseline = [
      node('a.ts', ['b.ts'], 'alpha'),
      node('b.ts', [], 'alpha'),
      node('c.ts', [], 'beta'),
    ]
    const target = [
      node('a.ts', ['b.ts', 'x.ts'], 'alpha'),
      node('x.ts', ['c.ts'], 'alpha'),
      node('b.ts', [], 'alpha'),
      node('c.ts', [], 'beta'),
    ]
    const result = fixedSetPropagationCost({
      baseline: { nodes: baseline, complete: true },
      target: { nodes: target, complete: true },
      components: [{ id: 'one', files: ['a.ts'] }],
    })
    expect(result.status).toBe('measured')
    expect(result.componentSource).toBe('declared')
    expect(
      result.topContributingComponents.map(({ id, contribution }) => [id, contribution]),
    ).toEqual([['one', 1]])
  })

  it('组件同分按 id 排序，未归属文件不计入组件，空 layer 不归入组件', () => {
    const baseline = [node('a.ts', ['b.ts']), node('b.ts'), node('c.ts')]
    const target = [
      node('a.ts', ['b.ts', 'x.ts']),
      node('x.ts', ['c.ts']),
      node('b.ts'),
      node('c.ts'),
    ]
    const tied = fixedSetPropagationCost({
      baseline,
      target,
      components: [
        { id: 'zeta', files: ['c.ts'] },
        { id: 'alpha', files: ['a.ts'] },
      ],
    })
    expect(
      tied.topContributingComponents.map(({ id, contribution }) => [id, contribution]),
    ).toEqual([
      ['alpha', 1],
      ['zeta', 1],
    ])

    const duplicate = fixedSetPropagationCost({
      baseline,
      target,
      components: [
        { id: 'zeta', files: ['a.ts', 'x.ts'] },
        { id: 'alpha', files: ['a.ts', 'c.ts'] },
      ],
    })
    expect(
      duplicate.topContributingComponents.map(({ id, contribution }) => [id, contribution]),
    ).toEqual([
      ['alpha', 2],
      ['zeta', 1],
    ])

    const blankLayers = fixedSetPropagationCost({
      baseline: [node('a.ts', ['b.ts'], ''), node('b.ts', [], ''), node('c.ts', [], '')],
      target: [node('a.ts', ['b.ts'], ''), node('b.ts', ['c.ts'], ''), node('c.ts', [], '')],
    })
    expect(blankLayers.componentSource).toBe('layer')
    expect(blankLayers.addedReachablePairCount).toBe(2)
    expect(blankLayers.topContributingComponents).toEqual([])
  })

  it('topLimit 必须为正整数', () => {
    const graph = [node('a.ts')]
    expect(() => fixedSetPropagationCost({ baseline: graph, target: graph, topLimit: 0 })).toThrow(
      'topLimit',
    )
    expect(() =>
      fixedSetPropagationCost({ baseline: graph, target: graph, topLimit: 1.5 }),
    ).toThrow('topLimit')
  })
})
