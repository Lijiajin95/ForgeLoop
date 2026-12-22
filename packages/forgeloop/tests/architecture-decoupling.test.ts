import { describe, expect, it } from 'vitest'
import {
  DEFAULT_STRUCTURAL_DECOUPLING_PARAMETERS,
  STRUCTURAL_DECOUPLING_ALGORITHM,
  structuralDecoupling,
  type StructuralDecouplingModule,
  type StructuralDecouplingNode,
  type StructuralDecouplingResult,
} from '../src/domain/architecture-decoupling.js'

const layerOrder = ['ui', 'runtime', 'domain', 'data']

function node(
  path: string,
  layer: string | null,
  dependsOn: readonly string[] = [],
): StructuralDecouplingNode {
  return { path, layer, dependsOn }
}

function moduleOf(result: StructuralDecouplingResult, id: string): StructuralDecouplingModule {
  const module = result.modules.find((candidate) => candidate.id === id)
  if (module === undefined) throw new Error('missing module ' + id)
  return module
}

function numberOrThrow(value: number | null): number {
  if (value === null) throw new Error('expected a measured number')
  return value
}

function sumContributions(result: StructuralDecouplingResult): number {
  return result.modules.reduce(
    (total, module) => total + numberOrThrow(module.scoreContribution),
    0,
  )
}

function sumPenalties(result: StructuralDecouplingResult): number {
  return result.modules.reduce(
    (total, module) => total + numberOrThrow(module.penaltyContribution),
    0,
  )
}

describe('结构分区解耦变体（FL-LSPDI，独立于标准 DL）', () => {
  it('算法名称、版本、参数与口径明确且不冒充标准 Decoupling Level', () => {
    expect(STRUCTURAL_DECOUPLING_ALGORITHM.id).toBe('forgeloop-structural-partition-decoupling')
    expect(STRUCTURAL_DECOUPLING_ALGORITHM.version).toBe('1.0.0')
    expect(STRUCTURAL_DECOUPLING_ALGORITHM.shortName).toBe('FL-LSPDI')
    expect(STRUCTURAL_DECOUPLING_ALGORITHM.variant).toContain('not standard Decoupling Level')
    expect(STRUCTURAL_DECOUPLING_ALGORITHM.scoreFormula).toContain('boundaryWeight')
    expect(DEFAULT_STRUCTURAL_DECOUPLING_PARAMETERS).toEqual({
      boundaryWeight: 0.5,
      upwardWeight: 0.3,
      cyclicWeight: 0.2,
      topContributors: 5,
    })
  })

  it('空图：明确返回 empty-graph 与 null 分数，而不是 0 或 1', () => {
    const result = structuralDecoupling({ nodes: [], layerOrder })
    expect(result.status).toBe('empty-graph')
    expect(result.score).toBeNull()
    expect(result.penalty).toBeNull()
    expect(result.components.boundaryCrossingShare).toBeNull()
    expect(result.components.upwardLayerShare).toBeNull()
    expect(result.components.cyclicFileShare).toBeNull()
    expect(result.modules).toEqual([])
    expect(result.assignments).toEqual([])
    expect(result.counts.files).toBe(0)
    expect(result.counts.modules).toBe(0)
    expect(result.reasons).toContain('空图：没有文件节点')
    expect(result.change).toBeNull()
  })

  it('孤立节点：全部唯一归属，无依赖时得分为 1，未分层节点各自成模块', () => {
    const result = structuralDecoupling({
      nodes: [node('a.ts', 'ui'), node('b.ts', 'domain'), node('c.ts', 'ui'), node('d.ts', null)],
      layerOrder,
    })
    expect(result.status).toBe('measured')
    expect(result.score).toBe(1)
    expect(result.penalty).toBe(0)
    expect(result.counts.files).toBe(4)
    expect(result.counts.edges).toBe(0)
    expect(result.counts.modules).toBe(3)
    expect(result.counts.layerBlocks).toBe(2)
    expect(result.counts.unlayeredModules).toBe(1)
    expect(result.modules.map((module) => module.id)).toEqual(['ui', 'domain', 'unlayered:d.ts'])
    expect(moduleOf(result, 'ui').files).toEqual(['a.ts', 'c.ts'])
    expect(moduleOf(result, 'domain').files).toEqual(['b.ts'])
    expect(moduleOf(result, 'unlayered:d.ts').kind).toBe('unlayered-scc')
    expect(moduleOf(result, 'unlayered:d.ts').files).toEqual(['d.ts'])
    expect(moduleOf(result, 'ui').scoreContribution).toBeCloseTo(1 / 3, 12)
    expect(moduleOf(result, 'unlayered:d.ts').penaltyShare).toBeNull()
    expect(sumContributions(result)).toBeCloseTo(1, 12)
    const assigned = result.assignments.map((assignment) => assignment.path).sort()
    expect(assigned).toEqual(['a.ts', 'b.ts', 'c.ts', 'd.ts'])
    const d = result.assignments.find((assignment) => assignment.path === 'd.ts')
    expect(d?.module).toBe('unlayered:d.ts')
    expect(d?.declaredLayer).toBeNull()
    expect(d?.layerRanked).toBe(false)
  })
})

describe('FL-LSPDI 手工计算图：分层链、星形、循环与向上依赖', () => {
  it('分层链 ui→runtime→domain：2 条跨模块边、0 向上边，得分 0.5，模块贡献可加总', () => {
    const result = structuralDecoupling({
      nodes: [
        node('a.ts', 'ui', ['b.ts']),
        node('b.ts', 'runtime', ['c.ts']),
        node('c.ts', 'domain'),
      ],
      layerOrder,
    })
    expect(result.status).toBe('measured')
    expect(result.score).toBeCloseTo(0.5, 12)
    expect(result.penalty).toBeCloseTo(0.5, 12)
    expect(result.counts.edges).toBe(2)
    expect(result.counts.crossModuleEdges).toBe(2)
    expect(result.counts.internalEdges).toBe(0)
    expect(result.counts.upwardEdges).toBe(0)
    expect(result.components.boundaryCrossingShare).toBe(1)
    expect(result.components.upwardLayerShare).toBe(0)
    expect(result.components.cyclicFileShare).toBe(0)
    expect(result.modules.map((module) => module.id)).toEqual(['ui', 'runtime', 'domain'])
    expect(moduleOf(result, 'ui').outgoingEdges).toBe(1)
    expect(moduleOf(result, 'runtime').incomingEdges).toBe(1)
    expect(moduleOf(result, 'domain').incomingEdges).toBe(1)
    expect(moduleOf(result, 'ui').penaltyContribution).toBeCloseTo(0.25, 12)
    expect(moduleOf(result, 'runtime').penaltyContribution).toBeCloseTo(0.25, 12)
    expect(moduleOf(result, 'domain').penaltyContribution).toBe(0)
    expect(moduleOf(result, 'ui').scoreContribution).toBeCloseTo(1 / 3 - 0.25, 12)
    expect(moduleOf(result, 'runtime').scoreContribution).toBeCloseTo(1 / 3 - 0.25, 12)
    expect(moduleOf(result, 'domain').scoreContribution).toBeCloseTo(1 / 3, 12)
    expect(moduleOf(result, 'ui').penaltyShare).toBeCloseTo(0.5, 12)
    expect(sumContributions(result)).toBeCloseTo(result.score ?? Number.NaN, 12)
    expect(sumPenalties(result)).toBeCloseTo(result.penalty ?? Number.NaN, 12)
  })

  it('星形：ui 枢纽依赖 3 个 domain 叶子，得分 0.5，枢纽模块承担全部边界罚分', () => {
    const result = structuralDecoupling({
      nodes: [
        node('hub.ts', 'ui', ['l1.ts', 'l2.ts', 'l3.ts']),
        node('l1.ts', 'domain'),
        node('l2.ts', 'domain'),
        node('l3.ts', 'domain'),
      ],
      layerOrder,
    })
    expect(result.score).toBeCloseTo(0.5, 12)
    expect(result.counts.edges).toBe(3)
    expect(result.counts.crossModuleEdges).toBe(3)
    expect(result.counts.upwardEdges).toBe(0)
    expect(result.modules.map((module) => module.id)).toEqual(['ui', 'domain'])
    const hub = moduleOf(result, 'ui')
    expect(hub.files).toEqual(['hub.ts'])
    expect(hub.outgoingEdges).toBe(3)
    expect(hub.boundaryPenalty).toBeCloseTo(0.5, 12)
    expect(hub.scoreContribution).toBeCloseTo(0, 12)
    const leaves = moduleOf(result, 'domain')
    expect(leaves.files).toEqual(['l1.ts', 'l2.ts', 'l3.ts'])
    expect(leaves.incomingEdges).toBe(3)
    expect(leaves.penaltyContribution).toBe(0)
    expect(leaves.scoreContribution).toBeCloseTo(0.5, 12)
  })

  it('菱形依赖 a→b,c；b,c→d：4 条跨模块边，三层按出边占比扣分，得分 0.5', () => {
    const result = structuralDecoupling({
      nodes: [
        node('a.ts', 'ui', ['b.ts', 'c.ts']),
        node('b.ts', 'runtime', ['d.ts']),
        node('c.ts', 'runtime', ['d.ts']),
        node('d.ts', 'domain'),
      ],
      layerOrder,
    })
    expect(result.score).toBeCloseTo(0.5, 12)
    expect(result.counts.edges).toBe(4)
    expect(result.counts.crossModuleEdges).toBe(4)
    expect(result.counts.internalEdges).toBe(0)
    expect(result.counts.upwardEdges).toBe(0)
    expect(result.modules.map((module) => module.id)).toEqual(['ui', 'runtime', 'domain'])
    expect(moduleOf(result, 'ui').outgoingEdges).toBe(2)
    expect(moduleOf(result, 'runtime').outgoingEdges).toBe(2)
    expect(moduleOf(result, 'domain').outgoingEdges).toBe(0)
    expect(moduleOf(result, 'ui').penaltyContribution).toBeCloseTo(0.25, 12)
    expect(moduleOf(result, 'runtime').penaltyContribution).toBeCloseTo(0.25, 12)
    expect(moduleOf(result, 'ui').scoreContribution).toBeCloseTo(1 / 12, 12)
    expect(moduleOf(result, 'runtime').scoreContribution).toBeCloseTo(1 / 12, 12)
    expect(moduleOf(result, 'domain').scoreContribution).toBeCloseTo(1 / 3, 12)
    expect(sumContributions(result)).toBeCloseTo(0.5, 12)
  })

  it('同层星形：全部节点同层时只有一个模块，无跨模块边，得分为 1', () => {
    const result = structuralDecoupling({
      nodes: [
        node('hub.ts', 'domain', ['l1.ts', 'l2.ts']),
        node('l1.ts', 'domain'),
        node('l2.ts', 'domain'),
      ],
      layerOrder,
    })
    expect(result.score).toBe(1)
    expect(result.modules.map((module) => module.id)).toEqual(['domain'])
    expect(result.counts.internalEdges).toBe(2)
    expect(result.counts.crossModuleEdges).toBe(0)
    expect(moduleOf(result, 'domain').files).toEqual(['hub.ts', 'l1.ts', 'l2.ts'])
  })

  it('同层循环 a↔b：一个 SCC 模块，循环文件占比 1，得分 0.8', () => {
    const result = structuralDecoupling({
      nodes: [node('a.ts', 'domain', ['b.ts']), node('b.ts', 'domain', ['a.ts'])],
      layerOrder,
    })
    expect(result.score).toBeCloseTo(0.8, 12)
    expect(result.counts.sccs).toBe(1)
    expect(result.counts.cyclicFiles).toBe(2)
    expect(result.counts.internalEdges).toBe(2)
    expect(result.counts.crossModuleEdges).toBe(0)
    expect(result.counts.upwardEdges).toBe(0)
    expect(result.components.cyclicFileShare).toBe(1)
    expect(result.modules.map((module) => module.id)).toEqual(['domain'])
    expect(moduleOf(result, 'domain').cyclicFiles).toBe(2)
    expect(moduleOf(result, 'domain').cyclicPenalty).toBeCloseTo(0.2, 12)
    expect(moduleOf(result, 'domain').scoreContribution).toBeCloseTo(0.8, 12)
    expect(result.assignments.every((assignment) => assignment.cyclic)).toBe(true)
    expect(result.assignments[0]?.scc).toBe(result.assignments[1]?.scc)
    expect(sumContributions(result)).toBeCloseTo(0.8, 12)
  })

  it('跨层文件循环 a(ui)↔b(domain)：SCC 归最高层并标记层冲突，向上边与循环共同扣分', () => {
    const result = structuralDecoupling({
      nodes: [node('a.ts', 'ui', ['b.ts']), node('b.ts', 'domain', ['a.ts'])],
      layerOrder,
    })
    expect(result.score).toBeCloseTo(0.65, 12)
    expect(result.counts.sccs).toBe(1)
    expect(result.counts.cyclicFiles).toBe(2)
    expect(result.counts.upwardEdges).toBe(1)
    expect(result.counts.crossModuleEdges).toBe(0)
    expect(result.counts.layerConflictSccs).toBe(1)
    expect(result.modules.map((module) => module.id)).toEqual(['ui'])
    expect(moduleOf(result, 'ui').files).toEqual(['a.ts', 'b.ts'])
    expect(moduleOf(result, 'ui').layers).toEqual(['ui'])
    expect(moduleOf(result, 'ui').upwardOutgoingEdges).toBe(1)
    expect(moduleOf(result, 'ui').cyclicFiles).toBe(2)
    expect(moduleOf(result, 'ui').penaltyContribution).toBeCloseTo(0.35, 12)
    expect(moduleOf(result, 'ui').scoreContribution).toBeCloseTo(0.65, 12)
    const a = result.assignments.find((assignment) => assignment.path === 'a.ts')
    const b = result.assignments.find((assignment) => assignment.path === 'b.ts')
    expect(a?.assignedLayer).toBe('ui')
    expect(b?.assignedLayer).toBe('ui')
    expect(b?.declaredLayer).toBe('domain')
    expect(a?.layerConflict).toBe(true)
    expect(b?.layerConflict).toBe(true)
  })

  it('层图循环但文件无环：ui↔domain 互达被合并为同一结构模块，得分 0.85', () => {
    const result = structuralDecoupling({
      nodes: [
        node('a.ts', 'ui', ['b.ts']),
        node('b.ts', 'domain'),
        node('c.ts', 'domain', ['d.ts']),
        node('d.ts', 'ui'),
      ],
      layerOrder,
    })
    expect(result.score).toBeCloseTo(0.85, 12)
    expect(result.counts.sccs).toBe(4)
    expect(result.counts.cyclicFiles).toBe(0)
    expect(result.counts.upwardEdges).toBe(1)
    expect(result.counts.crossModuleEdges).toBe(0)
    expect(result.counts.modules).toBe(1)
    expect(result.modules.map((module) => module.id)).toEqual(['ui+domain'])
    expect(moduleOf(result, 'ui+domain').layers).toEqual(['ui', 'domain'])
    expect(moduleOf(result, 'ui+domain').files).toEqual(['a.ts', 'b.ts', 'c.ts', 'd.ts'])
    expect(moduleOf(result, 'ui+domain').upwardOutgoingEdges).toBe(1)
    expect(moduleOf(result, 'ui+domain').penaltyContribution).toBeCloseTo(0.15, 12)
    expect(moduleOf(result, 'ui+domain').scoreContribution).toBeCloseTo(0.85, 12)
  })

  it('单纯向上依赖 domain→ui：边界与向上各扣一次，得分 0.2，模块贡献可为负', () => {
    const result = structuralDecoupling({
      nodes: [node('a.ts', 'domain', ['b.ts']), node('b.ts', 'ui')],
      layerOrder,
    })
    expect(result.score).toBeCloseTo(0.2, 12)
    expect(result.counts.crossModuleEdges).toBe(1)
    expect(result.counts.upwardEdges).toBe(1)
    expect(result.modules.map((module) => module.id)).toEqual(['ui', 'domain'])
    expect(moduleOf(result, 'ui').scoreContribution).toBeCloseTo(0.5, 12)
    expect(moduleOf(result, 'domain').boundaryPenalty).toBeCloseTo(0.5, 12)
    expect(moduleOf(result, 'domain').upwardPenalty).toBeCloseTo(0.3, 12)
    expect(moduleOf(result, 'domain').scoreContribution).toBeCloseTo(-0.3, 12)
    expect(sumContributions(result)).toBeCloseTo(0.2, 12)
  })
})

describe('FL-LSPDI：确定性、未登记图层、不完整图与输入校验', () => {
  it('确定性：打乱节点与依赖顺序得到逐字节相同的结果，且每个文件唯一归属', () => {
    const nodes = [
      node('a.ts', 'ui', ['c.ts', 'b.ts', 'b.ts']),
      node('b.ts', 'runtime', ['d.ts']),
      node('c.ts', 'domain', ['d.ts']),
      node('d.ts', 'data'),
      node('e.ts', 'ui'),
      node('f.ts', null, ['a.ts']),
    ]
    const first = structuralDecoupling({ nodes, layerOrder })
    const shuffled = [...nodes]
      .reverse()
      .map((item) => ({ ...item, dependsOn: [...item.dependsOn].reverse() }))
    const second = structuralDecoupling({ nodes: shuffled, layerOrder })
    expect(JSON.stringify(second)).toBe(JSON.stringify(first))
    const assigned = first.modules.flatMap((module) => module.files)
    expect(assigned).toHaveLength(nodes.length)
    expect([...assigned].sort()).toEqual(nodes.map((item) => item.path).sort())
    expect(new Set(assigned).size).toBe(nodes.length)
    expect(first.assignments.map((assignment) => assignment.path)).toEqual([
      'a.ts',
      'b.ts',
      'c.ts',
      'd.ts',
      'e.ts',
      'f.ts',
    ])
    expect(first.counts.files).toBe(6)
    expect(first.counts.unrankedLayerFiles).toBe(0)
  })

  it('未登记图层：按未分层 SCC 成模块并计数，不进入设计规则层块', () => {
    const cyclic = structuralDecoupling({
      nodes: [node('x.ts', 'mystery', ['y.ts']), node('y.ts', 'mystery', ['x.ts'])],
      layerOrder,
    })
    expect(cyclic.status).toBe('measured')
    expect(cyclic.score).toBeCloseTo(0.8, 12)
    expect(cyclic.counts.unrankedLayerFiles).toBe(2)
    expect(cyclic.counts.layerBlocks).toBe(0)
    expect(cyclic.counts.unlayeredModules).toBe(1)
    expect(cyclic.modules.map((module) => module.id)).toEqual(['unlayered:x.ts'])
    expect(moduleOf(cyclic, 'unlayered:x.ts').files).toEqual(['x.ts', 'y.ts'])
    expect(cyclic.assignments.every((assignment) => assignment.layerRanked === false)).toBe(true)

    const acyclic = structuralDecoupling({
      nodes: [node('x.ts', 'mystery', ['y.ts']), node('y.ts', 'mystery')],
      layerOrder,
    })
    expect(acyclic.counts.unlayeredModules).toBe(2)
    expect(acyclic.modules.map((module) => module.id)).toEqual(['unlayered:x.ts', 'unlayered:y.ts'])
    expect(acyclic.counts.crossModuleEdges).toBe(1)
    expect(acyclic.score).toBeCloseTo(0.5, 12)
  })

  it('不完整图：显式 complete=false 或存在未解析依赖时分数为 null，但分区仍可见', () => {
    const flagged = structuralDecoupling({
      nodes: [node('a.ts', 'ui', ['b.ts']), node('b.ts', 'domain')],
      layerOrder,
      complete: false,
    })
    expect(flagged.status).toBe('incomplete-graph')
    expect(flagged.score).toBeNull()
    expect(flagged.penalty).toBeNull()
    expect(flagged.components.boundaryCrossingShare).toBeNull()
    expect(flagged.modules).toHaveLength(2)
    expect(flagged.modules.every((module) => module.penaltyContribution === null)).toBe(true)
    expect(flagged.modules.every((module) => module.scoreContribution === null)).toBe(true)
    expect(flagged.reasons).toContain('依赖图被标记为不完整')

    const unresolved = structuralDecoupling({
      nodes: [node('a.ts', 'ui', ['ghost.ts']), node('b.ts', 'domain')],
      layerOrder,
    })
    expect(unresolved.status).toBe('incomplete-graph')
    expect(unresolved.score).toBeNull()
    expect(unresolved.counts.unresolvedDependencies).toBe(1)
    expect(unresolved.counts.files).toBe(2)
    expect(unresolved.reasons.some((reason) => reason.includes('ghost.ts'))).toBe(true)
    expect(unresolved.assignments).toHaveLength(2)
  })

  it('评分权重可配置并归一化：权重不要求和为 1；全零权重被拒绝', () => {
    const nodes = [
      node('a.ts', 'ui', ['b.ts']),
      node('b.ts', 'runtime', ['c.ts']),
      node('c.ts', 'domain'),
    ]
    const boundaryOnly = structuralDecoupling({
      nodes,
      layerOrder,
      parameters: { boundaryWeight: 1, upwardWeight: 0, cyclicWeight: 0 },
    })
    expect(boundaryOnly.score).toBeCloseTo(0, 12)
    const normalized = structuralDecoupling({
      nodes,
      layerOrder,
      parameters: { boundaryWeight: 2, upwardWeight: 1, cyclicWeight: 1 },
    })
    expect(normalized.score).toBeCloseTo(0.5, 12)
    expect(() =>
      structuralDecoupling({
        nodes,
        layerOrder,
        parameters: { boundaryWeight: 0, upwardWeight: 0, cyclicWeight: 0 },
      }),
    ).toThrow(/权重/)
    expect(() =>
      structuralDecoupling({
        nodes,
        layerOrder,
        parameters: { boundaryWeight: -1 },
      }),
    ).toThrow(/权重/)
  })

  it('输入校验：重复节点、重复图层、空路径被拒绝', () => {
    expect(() =>
      structuralDecoupling({
        nodes: [node('a.ts', 'ui'), node('a.ts', 'domain')],
        layerOrder,
      }),
    ).toThrow(/重复的图节点/)
    expect(() =>
      structuralDecoupling({ nodes: [node('a.ts', 'ui')], layerOrder: ['ui', 'ui'] }),
    ).toThrow(/重复图层/)
    expect(() => structuralDecoupling({ nodes: [node('', 'ui')], layerOrder })).toThrow(/缺少路径/)
  })
})

describe('FL-LSPDI：分数变化解释、可比性与参数', () => {
  it('分数变化解释：模块贡献增量之和等于分数变化，可定位主要增减模块', () => {
    const baseline = structuralDecoupling({
      nodes: [node('a.ts', 'ui', ['b.ts']), node('b.ts', 'domain')],
      layerOrder,
    })
    expect(baseline.score).toBeCloseTo(0.5, 12)
    expect(moduleOf(baseline, 'ui').scoreContribution).toBeCloseTo(0, 12)
    expect(moduleOf(baseline, 'domain').scoreContribution).toBeCloseTo(0.5, 12)

    const current = structuralDecoupling({
      nodes: [node('a.ts', 'ui', ['b.ts']), node('b.ts', 'domain', ['a.ts'])],
      layerOrder,
      previous: baseline,
    })
    expect(current.score).toBeCloseTo(0.65, 12)
    const change = current.change
    expect(change).not.toBeNull()
    if (change === null) return
    expect(change.comparable).toBe(true)
    expect(change.reason).toBeNull()
    expect(change.scoreBefore).toBeCloseTo(0.5, 12)
    expect(change.scoreAfter).toBeCloseTo(0.65, 12)
    expect(change.scoreDelta).toBeCloseTo(0.15, 12)
    expect(change.explainedDelta).toBeCloseTo(0.15, 12)
    expect(change.residualDelta).toBeCloseTo(0, 12)
    const byModule = new Map(change.modules.map((module) => [module.module, module]))
    expect(byModule.get('ui')?.delta).toBeCloseTo(0.65, 12)
    expect(byModule.get('ui')?.change).toBe('changed')
    expect(byModule.get('ui')?.fileCountBefore).toBe(1)
    expect(byModule.get('ui')?.fileCountAfter).toBe(2)
    expect(byModule.get('domain')?.delta).toBeCloseTo(-0.5, 12)
    expect(byModule.get('domain')?.change).toBe('removed')
    expect(byModule.get('domain')?.after).toBeNull()
    expect(change.topIncrease.map((module) => module.module)).toEqual(['ui'])
    expect(change.topDecrease.map((module) => module.module)).toEqual(['domain'])
    expect(change.modules.reduce((total, module) => total + module.delta, 0)).toBeCloseTo(0.15, 12)
  })

  it('新增孤立模块（新层）：分数不变但模块基数与贡献变化，增量仍可加总', () => {
    const baseline = structuralDecoupling({
      nodes: [node('a.ts', 'ui', ['b.ts']), node('b.ts', 'domain')],
      layerOrder,
    })
    expect(baseline.score).toBeCloseTo(0.5, 12)
    expect(moduleOf(baseline, 'ui').scoreContribution).toBeCloseTo(0, 12)
    expect(moduleOf(baseline, 'domain').scoreContribution).toBeCloseTo(0.5, 12)

    const current = structuralDecoupling({
      nodes: [node('a.ts', 'ui', ['b.ts']), node('b.ts', 'domain'), node('c.ts', 'data')],
      layerOrder,
      previous: baseline,
    })
    expect(current.score).toBeCloseTo(0.5, 12)
    expect(current.counts.modules).toBe(3)
    expect(current.modules.map((module) => module.id)).toEqual(['ui', 'domain', 'data'])
    expect(moduleOf(current, 'ui').scoreContribution).toBeCloseTo(1 / 3 - 0.5, 12)
    expect(moduleOf(current, 'domain').scoreContribution).toBeCloseTo(1 / 3, 12)
    expect(moduleOf(current, 'data').scoreContribution).toBeCloseTo(1 / 3, 12)
    expect(sumContributions(current)).toBeCloseTo(0.5, 12)
    const change = current.change
    expect(change?.comparable).toBe(true)
    expect(change?.scoreDelta).toBeCloseTo(0, 12)
    expect(change?.explainedDelta).toBeCloseTo(0, 12)
    expect(change?.residualDelta).toBeCloseTo(0, 12)
    const byModule = new Map(change?.modules.map((module) => [module.module, module]))
    expect(byModule.get('ui')?.delta).toBeCloseTo(-1 / 6, 12)
    expect(byModule.get('domain')?.delta).toBeCloseTo(-1 / 6, 12)
    expect(byModule.get('data')?.change).toBe('added')
    expect(byModule.get('data')?.delta).toBeCloseTo(1 / 3, 12)
  })

  it('分数不变但模块贡献变化时，变化解释仍给出各模块增减（净和为 0）', () => {
    const baseline = structuralDecoupling({
      nodes: [
        node('a.ts', 'ui', ['b.ts']),
        node('b.ts', 'runtime', ['c.ts']),
        node('c.ts', 'domain'),
      ],
      layerOrder,
    })
    const current = structuralDecoupling({
      nodes: [
        node('a.ts', 'ui', ['b.ts', 'c.ts']),
        node('b.ts', 'runtime', ['c.ts']),
        node('c.ts', 'domain'),
      ],
      layerOrder,
      previous: baseline,
    })
    expect(current.score).toBeCloseTo(baseline.score ?? Number.NaN, 12)
    expect(current.change?.scoreDelta).toBeCloseTo(0, 12)
    const byModule = new Map(current.change?.modules.map((module) => [module.module, module]))
    expect(byModule.get('ui')?.delta).toBeCloseTo(-1 / 12, 12)
    expect(byModule.get('runtime')?.delta).toBeCloseTo(1 / 12, 12)
    expect(byModule.get('domain')?.delta).toBeCloseTo(0, 12)
    expect(current.change?.residualDelta).toBeCloseTo(0, 12)
  })

  it('不可比结果不给出分数变化：算法版本、权重、层序不同或前次未测得', () => {
    const baseline = structuralDecoupling({
      nodes: [node('a.ts', 'ui', ['b.ts']), node('b.ts', 'domain')],
      layerOrder,
    })
    const nodes = [node('a.ts', 'ui', ['b.ts']), node('b.ts', 'domain')]

    const differentVersion = structuralDecoupling({
      nodes,
      layerOrder,
      previous: {
        ...baseline,
        algorithm: { ...baseline.algorithm, version: '0.9.0' },
      },
    })
    expect(differentVersion.change?.comparable).toBe(false)
    expect(differentVersion.change?.scoreDelta).toBeNull()
    expect(differentVersion.change?.reason).toContain('版本')

    const differentWeights = structuralDecoupling({
      nodes,
      layerOrder,
      parameters: { boundaryWeight: 0.4 },
      previous: baseline,
    })
    expect(differentWeights.change?.comparable).toBe(false)
    expect(differentWeights.change?.reason).toContain('权重')

    const differentOrder = structuralDecoupling({
      nodes,
      layerOrder: ['ui', 'domain'],
      previous: baseline,
    })
    expect(differentOrder.change?.comparable).toBe(false)
    expect(differentOrder.change?.reason).toContain('层序')

    const emptyBaseline = structuralDecoupling({ nodes: [], layerOrder })
    const afterEmpty = structuralDecoupling({ nodes, layerOrder, previous: emptyBaseline })
    expect(afterEmpty.change?.comparable).toBe(false)
    expect(afterEmpty.change?.scoreDelta).toBeNull()
  })

  it('topContributors 限制增减榜单长度，modules 仍保留全部模块增量', () => {
    const baseline = structuralDecoupling({
      nodes: [
        node('a.ts', 'ui', ['b.ts']),
        node('b.ts', 'runtime', ['c.ts']),
        node('c.ts', 'domain', ['d.ts']),
        node('d.ts', 'data'),
      ],
      layerOrder,
    })
    const current = structuralDecoupling({
      nodes: [
        node('a.ts', 'ui', ['b.ts']),
        node('b.ts', 'runtime', ['c.ts']),
        node('c.ts', 'domain'),
        node('d.ts', 'data'),
      ],
      layerOrder,
      parameters: { topContributors: 1 },
      previous: baseline,
    })
    expect(current.change?.modules.length).toBeGreaterThan(1)
    expect(current.change?.topDecrease.length).toBeLessThanOrEqual(1)
    expect(current.change?.topIncrease.length).toBeLessThanOrEqual(1)
    expect(current.change?.residualDelta).toBeCloseTo(0, 12)
  })

  it('相同依赖图得到相同结构分数；结构分数只依赖图与层序', () => {
    const graph = [
      node('a.ts', 'ui', ['b.ts']),
      node('b.ts', 'runtime', ['c.ts']),
      node('c.ts', 'domain'),
    ]
    const first = structuralDecoupling({ nodes: graph, layerOrder })
    const second = structuralDecoupling({ nodes: graph, layerOrder })
    expect(second.score).toBe(first.score)
    expect(second.modules).toEqual(first.modules)
    expect(first.counts.edges).toBe(2)
  })
})
