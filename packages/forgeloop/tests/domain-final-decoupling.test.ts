import { expect, it } from 'vitest'
import { structuralDecoupling } from '../src/domain/architecture-decoupling.js'

it('keeps files in path order across disjoint components sharing a layer, including incomplete graphs', () => {
  const nodes = [
    { path: 'z', layer: 'core', dependsOn: ['a'] },
    { path: 'y', dependsOn: ['u'] },
    { path: 'b', layer: 'core', dependsOn: [] },
    { path: 'a', layer: 'core', dependsOn: ['z'] },
    { path: 'u', dependsOn: ['y'] },
    { path: 'view', layer: 'ui', dependsOn: ['a', 'b'] },
  ]
  const layerOrder = ['ui', 'core']
  const complete = structuralDecoupling({ nodes, layerOrder })
  expect(complete.status).toBe('measured')
  expect(complete.modules).toMatchObject([
    { id: 'ui', files: ['view'], outgoingEdges: 2 },
    { id: 'core', files: ['a', 'b', 'z'], internalEdges: 2, incomingEdges: 2, cyclicFiles: 2 },
    { id: 'unlayered:u', files: ['u', 'y'], internalEdges: 2, cyclicFiles: 2 },
  ])
  const incomplete = structuralDecoupling({
    nodes: nodes.map((node) =>
      node.path === 'view' ? { ...node, dependsOn: ['missing', 'b', 'a'] } : node,
    ),
    layerOrder,
  })
  expect(incomplete).toMatchObject({
    status: 'incomplete-graph',
    score: null,
    counts: { unresolvedDependencies: 1 },
  })
  expect(incomplete.modules.map((module) => module.files)).toEqual([
    ['view'],
    ['a', 'b', 'z'],
    ['u', 'y'],
  ])
  expect(incomplete.assignments).toEqual(complete.assignments)
})
