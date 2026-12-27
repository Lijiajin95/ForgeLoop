import { expect, it } from 'vitest'
import { fixedSetPropagationCost } from '../src/domain/architecture-fixed-set.js'
import { structuralDecoupling } from '../src/domain/architecture-decoupling.js'
import { evaluateWeightedPropagationCost } from '../src/domain/architecture-evolution.js'

function node(path: string, dependsOn: string[] = [], layer = 'core') {
  return { path, dependsOn, layer }
}
it('preserves stable identities while reporting mixed rejected and accepted renames in source order', () => {
  const baseline = [
    node('store'),
    node('ui', ['billing']),
    node('billing', ['store']),
    node('a'),
    node('z'),
  ]
  const target = [
    node('store'),
    node('ui', ['payments']),
    node('payments', ['store']),
    node('merged'),
  ]
  const report = fixedSetPropagationCost({
    baseline,
    target,
    renames: { z: 'merged', a: 'merged', billing: 'payments', ui: 'payments', ghost: 'missing' },
  })
  expect(report.appliedRenames).toEqual([{ from: 'billing', to: 'payments' }])
  expect(report.ignoredRenames).toEqual([
    { from: 'a', to: 'merged', reason: 'ambiguous-target' },
    { from: 'ghost', to: 'missing', reason: 'source-missing' },
    { from: 'ui', to: 'payments', reason: 'source-still-present' },
    { from: 'z', to: 'merged', reason: 'ambiguous-target' },
  ])
  expect(report.commonModules).toEqual(['payments', 'store', 'ui'])
  expect(report.pcFixedDelta).toBe(0)
  expect(report.addedModules).toEqual(['merged'])
  expect(report.removedModules).toEqual(['a', 'z'])
})
it('retains file ordering and layers when a cycle straddles isolated and unranked files', () => {
  const layerOrder = ['api', 'core']
  const nodes = [node('z', ['a']), node('b'), node('a', ['z'], 'api'), node('m', [], 'external')]
  const result = structuralDecoupling({ nodes, layerOrder })
  expect(
    result.assignments.map((item) => [item.path, item.module, item.cyclic, item.layerConflict]),
  ).toEqual([
    ['a', 'api', true, true],
    ['b', 'core', false, false],
    ['m', 'unlayered:m', false, false],
    ['z', 'api', true, true],
  ])
  expect(result.counts).toMatchObject({
    files: 4,
    internalEdges: 2,
    crossModuleEdges: 0,
    cyclicFiles: 2,
    unrankedLayerFiles: 1,
  })
  expect(structuralDecoupling({ nodes: [...nodes].reverse(), layerOrder })).toEqual(result)
  const incomplete = structuralDecoupling({ nodes: [...nodes, node('x', ['missing'])], layerOrder })
  expect(incomplete).toMatchObject({
    status: 'incomplete-graph',
    score: null,
    counts: { unresolvedDependencies: 1 },
  })
})
it('preserves total exposure only for fully measured node sets, including zero-impact leaves', () => {
  const file = (path: string) => ({ path, status: 'modified' as const, added: 1, removed: 1 })
  const input = {
    commits: [
      { sha: 'first', committedAt: 10, files: [file('src/api'), file('src/model')] },
      { sha: 'second', committedAt: 20, files: [file('src/api')] },
    ],
    cutoff: 'second',
    window: { kind: 'days' as const, days: 1 },
  }
  const run = (nodes: ReturnType<typeof node>[]) =>
    evaluateWeightedPropagationCost({ ...input, graphSnapshots: [{ commit: 'second', nodes }] })
  expect(run([node('src/api', ['src/model']), node('src/model')])).toMatchObject({
    status: 'measured',
    totalExposure: 1,
    weightedAverageImpact: 2 / 3,
    normalizedWeightedPropagationCost: 2 / 3,
  })
  expect(run([node('src/api')])).toMatchObject({
    status: 'partial',
    totalExposure: null,
    weightedAverageImpact: null,
    graph: { uncoveredFileCount: 1 },
  })
  expect(run([node('src/api', ['src/model'])])).toMatchObject({
    status: 'partial',
    totalExposure: null,
    graph: { complete: false },
  })
})
