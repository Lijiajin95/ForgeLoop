import { it, expect } from 'vitest'
import { detectArchitectureRisks } from '../src/domain/architecture-risks.js'
import { fixedSetPropagationCost } from '../src/domain/architecture-fixed-set.js'
import { declaredArchitectureObservations } from '../src/domain/architecture-declarations.js'
const observedAt = '2026-12-19T00:00:00.000Z'
function node(path: string, dependsOn: string[] = [], layer = 'domain') {
  return { path, dependsOn, layer }
}
it('anchors co-change history to observed commits despite duplicate file names and non-chronological input', () => {
  const commits = Array.from({ length: 6 }, (_, i) => ({
    sha: 'c' + i,
    at: '2026-12-0' + (i + 1) + 'T01:00:00Z',
    files: i < 4 ? ['b', 'a', 'a'] : i === 4 ? ['a'] : ['b'],
  })).reverse()
  const graph = { nodes: [node('a'), node('b'), node('c', ['c'])] }
  const report = detectArchitectureRisks({ observedAt, history: { commits }, graph })
  expect(report.findings.filter((item) => item.kind === 'change-coupling')).toMatchObject([
    {
      files: ['a', 'b'],
      commits: ['c0', 'c1', 'c2', 'c3'],
      firstSeen: '2026-12-01T01:00:00.000Z',
      lastSeen: '2026-12-04T01:00:00.000Z',
      evidence: { coChangeCount: 4, jaccard: 2 / 3 },
    },
  ])
  expect(() =>
    detectArchitectureRisks({ observedAt, history: { commits: [...commits, ...commits] }, graph }),
  ).toThrow('重复的提交')
})
it('numbers overloaded methods by source line before applying a function risk cutoff', () => {
  const functions = [
    { name: 'render', line: 9, sloc: 80, cyclomaticComplexity: 68 },
    { name: 'render', line: 2, sloc: 1, cyclomaticComplexity: 1 },
    { name: 'store', line: 13, sloc: 90, cyclomaticComplexity: 85 },
  ]
  const report = detectArchitectureRisks({ observedAt, files: [{ path: 'api', functions }] })
  expect(
    report.findings.filter((row) => row.kind === 'god-function').map((row) => row.detectionObject),
  ).toEqual(['api#render#2', 'api#store'])
})
it('retains removed bridge attribution and target layer precedence after a rename', () => {
  const result = fixedSetPropagationCost({
    baseline: [node('a', ['bridge']), node('bridge', ['c'], 'legacy'), node('c'), node('d')],
    target: [node('b', ['bridge'], 'new'), node('c'), node('bridge', ['d'], 'legacy'), node('d')],
    renames: { a: 'b' },
  })
  expect(result.removedReachablePairs).toEqual([
    { from: 'b', to: 'c' },
    { from: 'bridge', to: 'c' },
  ])
  expect(result.topContributingFiles.find((item) => item.path === 'bridge')).toMatchObject({
    removedBridge: 1,
    layer: 'legacy',
  })
  expect(result.topContributingFiles.find((item) => item.path === 'b')).toMatchObject({
    removedSource: 1,
    layer: 'new',
  })
})
it('does not count a cycle twice or include a seed when calculating reverse influence', () => {
  const nodes = [node('a', ['b', 'b']), node('b', ['a']), node('c', ['a']), node('isolated')]
  const readings = declaredArchitectureObservations(nodes, {
    revision: 'r1',
    weights: { a: 2, isolated: 4 },
  })
  expect(readings.find((row) => row.metric === 'weighted-propagation')?.values).toMatchObject([
    { id: 'a', values: { unweightedImpact: 2, weightedImpact: 4 } },
    { id: 'isolated', values: { unweightedImpact: 0, weightedImpact: 0 } },
  ])
})
