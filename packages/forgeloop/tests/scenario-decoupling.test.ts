import { expect, it } from 'vitest'
import {
  structuralDecoupling,
  type StructuralDecouplingNode,
} from '../src/domain/architecture-decoupling.js'

function node(
  path: string,
  layer: string | null,
  dependsOn: readonly string[] = [],
): StructuralDecouplingNode {
  return { path, layer, dependsOn }
}

it('merges a three-layer dependency cycle into one module ordered by design layer rank', () => {
  const layerOrder = ['shell', 'service', 'store']
  const result = structuralDecoupling({
    layerOrder,
    nodes: [
      node('a.ts', 'shell', ['b.ts']),
      node('b.ts', 'service'),
      node('c.ts', 'service', ['d.ts']),
      node('d.ts', 'store'),
      node('e.ts', 'store', ['f.ts']),
      node('f.ts', 'shell'),
    ],
  })
  expect(result.status).toBe('measured')
  expect(result.score).toBeCloseTo(0.9, 12)
  expect(result.penalty).toBeCloseTo(0.1, 12)
  expect(result.components).toMatchObject({
    boundaryCrossingShare: 0,
    upwardLayerShare: 1 / 3,
    cyclicFileShare: 0,
  })
  expect(result.modules.map((module) => module.id)).toEqual(['shell+service+store'])
  expect(result.modules[0]?.penaltyContribution).toBeCloseTo(0.1, 12)
  expect(result.modules[0]).toMatchObject({
    kind: 'layer-block',
    layers: ['shell', 'service', 'store'],
    files: ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts'],
    internalEdges: 3,
    upwardOutgoingEdges: 1,
    scoreContribution: 0.9,
    penaltyShare: 1,
  })
  expect(result.assignments.map((row) => [row.path, row.assignedLayer, row.module])).toEqual([
    ['a.ts', 'shell', 'shell+service+store'],
    ['b.ts', 'service', 'shell+service+store'],
    ['c.ts', 'service', 'shell+service+store'],
    ['d.ts', 'store', 'shell+service+store'],
    ['e.ts', 'store', 'shell+service+store'],
    ['f.ts', 'shell', 'shell+service+store'],
  ])
  expect(result.counts).toMatchObject({
    files: 6,
    edges: 3,
    internalEdges: 3,
    crossModuleEdges: 0,
    upwardEdges: 1,
    modules: 1,
    layerBlocks: 1,
    unlayeredModules: 0,
    sccs: 6,
  })
})

it('assigns a cycle with ranked and unranked declarations to its ranked layer without conflict', () => {
  const result = structuralDecoupling({
    layerOrder: ['shell', 'service'],
    nodes: [node('x.ts', 'shell', ['y.ts']), node('y.ts', 'legacy', ['x.ts'])],
  })
  expect(result.status).toBe('measured')
  expect(result.score).toBeCloseTo(0.8, 12)
  expect(result.components).toMatchObject({
    boundaryCrossingShare: 0,
    upwardLayerShare: 0,
    cyclicFileShare: 1,
  })
  expect(result.modules.map((module) => module.id)).toEqual(['shell'])
  expect(result.modules[0]).toMatchObject({
    files: ['x.ts', 'y.ts'],
    internalEdges: 2,
    cyclicFiles: 2,
    scoreContribution: 0.8,
  })
  expect(
    result.assignments.map((row) => [
      row.path,
      row.declaredLayer,
      row.assignedLayer,
      row.layerConflict,
      row.layerRanked,
    ]),
  ).toEqual([
    ['x.ts', 'shell', 'shell', false, true],
    ['y.ts', 'legacy', 'shell', false, false],
  ])
  expect(result.counts).toMatchObject({
    files: 2,
    edges: 2,
    internalEdges: 2,
    upwardEdges: 0,
    cyclicFiles: 2,
    modules: 1,
    sccs: 1,
    unrankedLayerFiles: 1,
    layerConflictSccs: 0,
  })
})

it('charges edges from unlayered files as module boundaries without counting upward violations', () => {
  const result = structuralDecoupling({
    layerOrder: ['shell', 'service'],
    nodes: [
      node('hub.ts', 'shell'),
      node('u.ts', null, ['hub.ts']),
      node('v.ts', 'legacy', ['hub.ts']),
    ],
  })
  expect(result.status).toBe('measured')
  expect(result.score).toBeCloseTo(0.5, 12)
  expect(result.components).toMatchObject({
    boundaryCrossingShare: 1,
    upwardLayerShare: 0,
    cyclicFileShare: 0,
  })
  expect(result.modules.map((module) => module.id)).toEqual([
    'shell',
    'unlayered:u.ts',
    'unlayered:v.ts',
  ])
  expect(result.modules[1]).toMatchObject({
    outgoingEdges: 1,
    upwardOutgoingEdges: 0,
    boundaryPenalty: 0.25,
  })
  expect(result.modules[1]?.scoreContribution).toBeCloseTo(1 / 12, 12)
  expect(
    result.assignments.map((row) => [
      row.path,
      row.declaredLayer,
      row.assignedLayer,
      row.module,
      row.layerRanked,
    ]),
  ).toEqual([
    ['hub.ts', 'shell', 'shell', 'shell', true],
    ['u.ts', null, null, 'unlayered:u.ts', false],
    ['v.ts', 'legacy', null, 'unlayered:v.ts', false],
  ])
  expect(result.counts).toMatchObject({
    files: 3,
    edges: 2,
    internalEdges: 0,
    crossModuleEdges: 2,
    upwardEdges: 0,
    modules: 3,
    unlayeredModules: 2,
    sccs: 3,
    unrankedLayerFiles: 1,
  })
})

it('keeps every file as an unlayered module when the design layer order is empty', () => {
  const result = structuralDecoupling({
    layerOrder: [],
    nodes: [node('a.ts', 'shell', ['b.ts']), node('b.ts', 'service')],
  })
  expect(result.status).toBe('measured')
  expect(result.score).toBeCloseTo(0.5, 12)
  expect(result.modules.map((module) => module.id)).toEqual(['unlayered:a.ts', 'unlayered:b.ts'])
  expect(result.counts).toMatchObject({
    files: 2,
    edges: 1,
    crossModuleEdges: 1,
    upwardEdges: 0,
    modules: 2,
    layerBlocks: 0,
    unlayeredModules: 2,
    unrankedLayerFiles: 2,
  })
  expect(result.assignments.every((row) => row.assignedLayer === null)).toBe(true)
  expect(result.assignments.every((row) => row.layerRanked === false)).toBe(true)
})
