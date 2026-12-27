import { expect, it } from 'vitest'
import { detectArchitectureRisks } from '../src/domain/architecture-risks.js'

const observedAt = '2026-12-09T00:00:00Z'
it('keeps evidence for both co-change pairs when a display separator also occurs in a file name', () => {
  const pairs = [
    ['api.ts', 'cache.ts <-> store.ts'],
    ['api.ts <-> cache.ts', 'store.ts'],
  ]
  const commits = pairs.flatMap((files, index) =>
    Array.from({ length: 4 }, (_, i) => ({ sha: index + '-' + i, at: observedAt, files })),
  )
  const nodes = [
    { path: 'api.ts', dependsOn: [] },
    { path: 'store.ts', dependsOn: [] },
  ]
  const result = detectArchitectureRisks({ observedAt, graph: { nodes }, history: { commits } })
  const excluded = result.exclusions.filter((row) => row.kind === 'change-coupling')
  const entry = {
    kind: 'change-coupling',
    object: 'api.ts <-> cache.ts <-> store.ts',
    reason: 'unknown-graph-node',
  }
  expect(excluded).toEqual([entry, entry])
  expect(result.findings.filter((row) => row.kind === 'change-coupling')).toEqual([])
})
it('retains isolated modules and ignores a self-loop when assessing external fan-out', () => {
  const graph = {
    nodes: [
      { path: 'core', dependsOn: ['core'] },
      { path: 'api', dependsOn: ['core', 'core'] },
      { path: 'alone', dependsOn: [] },
    ],
  }
  const result = detectArchitectureRisks({
    observedAt,
    graph,
    thresholds: { hubFanOut: 1, hubFanOutShare: 0.5 },
  })
  expect(result.findings.filter((row) => row.kind === 'hub-like-dependency')).toMatchObject([
    { detectionObject: 'api', evidence: { fanOut: 1 } },
  ])
  expect(result.sample.graphNodes).toBe(3)
  expect(
    detectArchitectureRisks({
      observedAt,
      graph: { nodes: [...graph.nodes, { path: 'new', dependsOn: ['missing'] }] },
    }).assessments.find((row) => row.kind === 'hub-like-dependency'),
  ).toMatchObject({ evaluated: false })
})
