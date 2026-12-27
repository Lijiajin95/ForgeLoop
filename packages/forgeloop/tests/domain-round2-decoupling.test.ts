import { it, expect } from 'vitest'
import { structuralDecoupling } from '../src/domain/architecture-decoupling.js'

const layerOrder = ['app', 'core']
it('deduplicates a self-loop while treating a blank file layer as unassigned', () => {
  const result = structuralDecoupling({
    layerOrder,
    nodes: [{ path: 'a', layer: '  ', dependsOn: ['a', 'a'] }],
  })
  expect(result.counts).toMatchObject({
    files: 1,
    edges: 1,
    internalEdges: 1,
    crossModuleEdges: 0,
    cyclicFiles: 1,
    unrankedLayerFiles: 0,
    unlayeredModules: 1,
  })
  expect(result.assignments).toMatchObject([
    { path: 'a', declaredLayer: null, assignedLayer: null, module: 'unlayered:a', cyclic: true },
  ])
  expect(result.components).toMatchObject({ cyclicFileShare: 1, boundaryCrossingShare: 0 })
  expect(result.score).toBeCloseTo(0.8)
})
it('assigns a cycle to its earliest design layer regardless of alphabetical traversal order', () => {
  const result = structuralDecoupling({
    layerOrder,
    nodes: [
      { path: 'a', layer: 'app', dependsOn: ['b'] },
      { path: 'b', layer: 'core', dependsOn: ['a'] },
    ],
  })
  expect(result.counts).toMatchObject({ cyclicFiles: 2, layerConflictSccs: 1, modules: 1 })
  expect(result.assignments.map((row) => [row.path, row.assignedLayer, row.layerConflict])).toEqual(
    [
      ['a', 'app', true],
      ['b', 'app', true],
    ],
  )
})
it('keeps score changes available for a measured baseline with an absent historical module penalty', () => {
  const nodes = [{ path: 'a', layer: 'core', dependsOn: [] }]
  const baseline = structuralDecoupling({ layerOrder, nodes })
  const previous = {
    ...baseline,
    modules: baseline.modules.map((module) => ({ ...module, cyclicPenalty: null })),
  }
  const result = structuralDecoupling({
    layerOrder,
    nodes: [{ path: 'a', layer: 'core', dependsOn: ['a'] }],
    previous,
  })
  expect(result.change?.comparable).toBe(true)
  expect(result.change?.scoreDelta).toBeCloseTo(-0.2)
  expect(result.change?.modules).toMatchObject([{ module: 'core', cyclicDelta: 0.2 }])
})
