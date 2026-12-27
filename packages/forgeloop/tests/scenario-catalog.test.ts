import { describe, expect, it } from 'vitest'
import { declaredArchitectureObservations } from '../src/domain/architecture-declarations.js'
import { fixedSetPropagationCost, type FixedSetNode } from '../src/domain/architecture-fixed-set.js'
import { parseSemanticMappingBlocks } from '../src/domain/architecture-semantic-blocks.js'

function node(path: string, dependsOn: readonly string[] = [], layer = 'core'): FixedSetNode {
  return { path, layer, dependsOn }
}

describe('声明架构观测边界', () => {
  it('零权重独立模块保留零影响，重复依赖不会放大影响范围', () => {
    const graph = [
      { path: 'entry.ts', layer: 'ui', dependsOn: ['left.ts', 'left.ts', 'right.ts'] },
      { path: 'left.ts', layer: 'domain', dependsOn: ['base.ts'] },
      { path: 'right.ts', layer: 'domain', dependsOn: ['base.ts'] },
      { path: 'base.ts', layer: 'domain', dependsOn: [] },
      { path: 'isolated.ts', layer: 'domain', dependsOn: [] },
    ]
    const observations = declaredArchitectureObservations(graph, {
      revision: 'rev-zero',
      weights: { 'base.ts': 2, 'isolated.ts': 0 },
    })
    expect(observations).toHaveLength(1)
    expect(observations[0]?.metric).toBe('weighted-propagation')
    expect(observations[0]?.values).toEqual([
      { id: 'base.ts', values: { unweightedImpact: 3, weightedImpact: 6 } },
      { id: 'isolated.ts', values: { unweightedImpact: 0, weightedImpact: 0 } },
    ])
  })

  it('循环依赖中的权重复用已迭代节点，不重复计数也不挂起', () => {
    const cycle = [
      { path: 'a.ts', layer: 'ui', dependsOn: ['b.ts'] },
      { path: 'b.ts', layer: 'domain', dependsOn: ['a.ts'] },
    ]
    expect(
      declaredArchitectureObservations(cycle, { revision: 'rev-cycle', weights: { 'a.ts': 2 } }),
    ).toMatchObject([
      {
        metric: 'weighted-propagation',
        values: [{ id: 'a.ts', values: { unweightedImpact: 1, weightedImpact: 2 } }],
      },
    ])
  })
})

describe('固定集合传播成本边界', () => {
  it('同一目标争抢被忽略时，其余唯一重命名仍生效并保留可测结果', () => {
    const baseline = [
      node('a.ts', ['b.ts'], 'legacy'),
      node('b.ts', [], 'legacy'),
      node('c.ts', ['shared.ts'], 'legacy'),
      node('shared.ts', [], 'core'),
    ]
    const target = [
      node('x.ts', ['shared.ts'], 'modern'),
      node('y.ts', ['shared.ts'], 'modern'),
      node('shared.ts', [], 'core'),
    ]
    const result = fixedSetPropagationCost({
      baseline,
      target,
      renames: { 'a.ts': 'x.ts', 'b.ts': 'x.ts', 'c.ts': 'y.ts' },
    })
    expect(result.status).toBe('measured')
    expect(result.appliedRenames).toEqual([{ from: 'c.ts', to: 'y.ts' }])
    expect(result.ignoredRenames).toEqual([
      { from: 'a.ts', to: 'x.ts', reason: 'ambiguous-target' },
      { from: 'b.ts', to: 'x.ts', reason: 'ambiguous-target' },
    ])
    expect(result.commonModules).toEqual(['shared.ts', 'y.ts'])
    expect(result.addedModules).toEqual(['x.ts'])
    expect(result.removedModules).toEqual(['a.ts', 'b.ts'])
    expect(result.pcFixedBaseline).toBeCloseTo(3 / 4, 12)
    expect(result.pcFixedTarget).toBeCloseTo(3 / 4, 12)
    expect(result.topContributingFiles).toEqual([])
  })

  it('同名重命名不进入忽略清单，重命名文件的层级与新增贡献按目标图对齐', () => {
    const baseline = [node('old.ts', ['base.ts'], 'legacy'), node('base.ts', [], 'core')]
    const target = [
      node('renamed.ts', ['base.ts'], 'modern'),
      node('base.ts', ['renamed.ts'], 'core'),
    ]
    const result = fixedSetPropagationCost({
      baseline,
      target,
      renames: { 'old.ts': 'renamed.ts', 'base.ts': 'base.ts' },
    })
    expect(result.status).toBe('measured')
    expect(result.appliedRenames).toEqual([{ from: 'old.ts', to: 'renamed.ts' }])
    expect(result.ignoredRenames).toEqual([])
    expect(result.addedReachablePairs).toEqual([{ from: 'base.ts', to: 'renamed.ts' }])
    expect(
      result.topContributingFiles.map(
        ({
          path,
          layer,
          newModule,
          addedSource,
          addedTarget,
          addedBridge,
          removedContribution,
          netContribution,
        }) => [
          path,
          layer,
          newModule,
          addedSource,
          addedTarget,
          addedBridge,
          removedContribution,
          netContribution,
        ],
      ),
    ).toEqual([
      ['base.ts', 'core', false, 1, 0, 0, 0, 1],
      ['renamed.ts', 'modern', false, 0, 1, 0, 0, 1],
    ])
  })
})

describe('语义映射块边界', () => {
  it('容忍围栏行尾空白与空的可选字段，并保持错误围栏编号和符号映射', () => {
    const body = [
      '```forgeloop-semantic-mapping  \t',
      JSON.stringify({
        kind: 'rule',
        id: 'audit',
        files: null,
        symbols: null,
        components: null,
        capability: '  ',
      }),
      '``` \t',
      '```forgeloop-semantic-mapping',
      JSON.stringify([
        {
          kind: 'component',
          id: 'worker',
          files: ['src/worker.ts'],
          capabilities: null,
          rules: null,
        },
        { kind: 'capability', id: 'dispatch', goal: null },
      ]),
      '```',
      '```forgeloop-semantic-mapping',
      '[{ not json',
      '```',
      '```forgeloop-semantic-mapping',
      JSON.stringify({
        kind: 'mapping',
        from: { kind: 'symbol', path: 'src/worker.ts', symbol: 'run' },
        to: { kind: 'component', id: 'worker' },
      }),
      '```',
    ].join('\r\n')
    expect(parseSemanticMappingBlocks(body)).toEqual({
      blocks: [
        {
          kind: 'rule',
          id: 'audit',
          capability: null,
          files: [],
          symbols: [],
          components: [],
        },
        {
          kind: 'component',
          id: 'worker',
          files: ['src/worker.ts'],
          capabilities: [],
          rules: [],
        },
        { kind: 'capability', id: 'dispatch', goal: null },
        {
          kind: 'mapping',
          from: { kind: 'symbol', path: 'src/worker.ts', symbol: 'run' },
          to: { kind: 'component', id: 'worker' },
        },
      ],
      errors: ['block 3: invalid JSON'],
    })
  })
})
