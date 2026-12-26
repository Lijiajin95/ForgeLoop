import { expect, it } from 'vitest'
import {
  evaluateEvolutionWindow,
  evaluateWeightedPropagationCost,
  type EvolutionWindow,
} from '../src/domain/architecture-evolution.js'
import { structuralDecoupling } from '../src/domain/architecture-decoupling.js'
const endpoint = '2026-12-02T12:00:00.000Z'
const day = 86400000
const file = { path: 'src/entry.ts', status: 'modified' as const, added: 1, removed: 1 }
const commits = [
  ['base', -2],
  ['start', -1],
  ['skew', 2],
  ['end', 0],
  ['future', 0],
].map(([sha, offset]) => ({
  sha: String(sha),
  committedAt: Date.parse(endpoint) + Number(offset) * day,
  files: [file],
}))
const cutoff = 'end'
const windows: readonly EvolutionWindow[] = [
  { kind: 'commits', count: 6 },
  { kind: 'days', days: 1 },
  { kind: 'range', from: 'start', to: 'end' },
]
it.each(windows)(
  'preserves empty history and rejects an unknown cutoff in a populated $kind window',
  (window) => {
    for (const evaluate of [evaluateEvolutionWindow, evaluateWeightedPropagationCost]) {
      const empty = evaluate({ commits: [], window, cutoff })
      expect(empty.window).toMatchObject({
        selectedCommits: [],
        availableCommitCount: 0,
        ignoredFutureCommitCount: 0,
        cutoffAt: null,
        windowStartAt: null,
        windowEndAt: null,
        baselineCommit: null,
        truncated: window.kind === 'commits',
      })
      expect(empty.missingReasons.map((reason) => reason.code)).toEqual(['empty-history'])
      expect(() => evaluate({ commits, window, cutoff: 'bad' })).toThrow('cutoff 不在提交序列中')
    }
  },
)
it('uses identical selected changes for time-window activity and propagation, excluding later ancestors with earlier dates', () => {
  const window = { kind: 'days' as const, days: 1 }
  for (const evaluate of [evaluateEvolutionWindow, evaluateWeightedPropagationCost]) {
    const result = evaluate({ commits, window, cutoff })
    expect(result.window).toMatchObject({
      selectedCommits: ['start', 'end'],
      windowStartAt: '2026-12-01T12:00:00.000Z',
      windowEndAt: endpoint,
      baselineCommit: 'base',
      ignoredFutureCommitCount: 1,
    })
    expect(result.files).toMatchObject([{ path: 'src/entry.ts', modificationFrequency: 2 }])
  }
})
it('treats a window containing only docs as no production changes, not empty history', () => {
  const docs = commits.map((c) => ({ ...c, files: [{ ...file, path: 'docs/readme.md' }] }))
  for (const window of windows)
    expect(
      evaluateEvolutionWindow({ commits: docs, window, cutoff }).missingReasons.map(
        (row) => row.code,
      ),
    ).toEqual(['no-production-changes'])
})
it('preserves known edge counts and singleton modules when some targets are missing', () => {
  const nodes = [
    { path: 'view', layer: 'ui', dependsOn: ['model', 'missing', 'model'] },
    { path: 'model', layer: 'core', dependsOn: [] },
    { path: 'isolated', dependsOn: [] },
  ]
  const result = structuralDecoupling({ nodes, layerOrder: ['ui', 'empty', 'core'] })
  expect(result).toMatchObject({
    status: 'incomplete-graph',
    score: null,
    counts: { files: 3, edges: 1, crossModuleEdges: 1, unresolvedDependencies: 1, modules: 3 },
  })
  expect(result.modules).toMatchObject([
    { id: 'ui', outgoingEdges: 1 },
    { id: 'core', incomingEdges: 1 },
    { id: 'unlayered:isolated', internalEdges: 0, incomingEdges: 0, outgoingEdges: 0 },
  ])
})
