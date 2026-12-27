import { expect, it } from 'vitest'
import {
  evaluateEvolutionWindow,
  evaluateWeightedPropagationCost,
  evolutionActivityMissingReason,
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
it.each([
  [0, 0, 0, { code: 'empty-history', message: '窗口内没有可观察的第一父提交。' }],
  [5, 0, 0, { code: 'empty-window', message: '窗口内没有可观察的第一父提交。' }],
  [5, 2, 0, { code: 'no-production-changes', message: '没有生产源码变更' }],
  [5, 2, 1, null],
] as const)(
  'classifies the activity summary alone for available=%i, selected=%i, effective=%i',
  (availableCommitCount, selectedCommitCount, effective, expected) => {
    expect(
      evolutionActivityMissingReason(
        { availableCommitCount, selectedCommitCount },
        effective,
        '没有生产源码变更',
      ),
    ).toEqual(expected)
  },
)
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
      expect(empty.missingReasons).toEqual([
        { code: 'empty-history', message: '窗口内没有可观察的第一父提交。' },
      ])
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
  for (const window of windows) {
    const input = { commits: docs, window, cutoff }
    expect(evaluateEvolutionWindow(input)).toMatchObject({
      status: 'missing',
      denominators: { effectiveProductionCommitCount: null },
      missingReasons: [
        {
          code: 'no-production-changes',
          message: '窗口内没有有效的生产源码变更提交；生产指标为 null，而不是 0。',
        },
      ],
    })
    expect(evaluateWeightedPropagationCost(input)).toMatchObject({
      status: 'missing',
      effectiveProductionCommitCount: null,
      missingReasons: [
        {
          code: 'no-production-changes',
          message: '窗口内没有有效的生产源码变更提交；加权传播指标为 null，而不是 0。',
        },
      ],
    })
  }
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
