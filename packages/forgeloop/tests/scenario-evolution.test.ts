import { describe, expect, it } from 'vitest'
import {
  evaluateEvolutionWindow,
  evaluateWeightedPropagationCost,
  type EvolutionCommit,
  type EvolutionFileChange,
  type EvolutionWindow,
} from '../src/domain/architecture-evolution.js'

const BASE = Date.parse('2026-01-01T00:00:00.000Z')
const DAY = 86_400_000

function iso(dayOffset: number): string {
  return new Date(BASE + dayOffset * DAY).toISOString()
}

function changeOf(path: string): EvolutionFileChange {
  return { path, status: 'modified', added: 2, removed: 1 }
}

function commitWithChange(sha: string, dayOffset: number, path: string): EvolutionCommit {
  return { sha, committedAt: iso(dayOffset), files: [changeOf(path)] }
}

describe('evolution window boundary fallbacks', () => {
  const windows: readonly EvolutionWindow[] = [
    { kind: 'commits', count: 10 },
    { kind: 'days', days: 7 },
    { kind: 'range', from: 'c1', to: 'c2' },
  ]

  it('returns empty-history with null bounds for every window kind and both evaluators', () => {
    for (const window of windows) {
      const hotspots = evaluateEvolutionWindow({ commits: [], cutoff: 'missing', window })
      expect(hotspots.status).toBe('missing')
      expect(hotspots.missingReasons.map((item) => item.code)).toEqual(['empty-history'])
      expect(hotspots.window.selectedCommits).toEqual([])
      expect(hotspots.window.selectedCommitCount).toBe(0)
      expect(hotspots.window.availableCommitCount).toBe(0)
      expect(hotspots.window.cutoff).toBe('missing')
      expect(hotspots.window.cutoffAt).toBeNull()
      expect(hotspots.window.windowStartAt).toBeNull()
      expect(hotspots.window.windowEndAt).toBeNull()
      expect(hotspots.window.baselineCommit).toBeNull()
      expect(hotspots.window.truncated).toBe(window.kind === 'commits')
      expect(hotspots.files).toEqual([])
      expect(hotspots.denominators.effectiveProductionCommitCount).toBeNull()

      const propagation = evaluateWeightedPropagationCost({
        commits: [],
        cutoff: 'missing',
        window,
        graphSnapshots: [{ commit: 'c1', nodes: [{ path: 'src/a.ts', dependsOn: [] }] }],
      })
      expect(propagation.status).toBe('missing')
      expect(propagation.missingReasons.map((item) => item.code)).toEqual(['empty-history'])
      expect(propagation.window.selectedCommits).toEqual([])
      expect(propagation.window.cutoffAt).toBeNull()
      expect(propagation.window.windowStartAt).toBeNull()
      expect(propagation.window.windowEndAt).toBeNull()
      expect(propagation.effectiveProductionCommitCount).toBeNull()
      expect(propagation.weightSum).toBeNull()
      expect(propagation.normalizedWeightSum).toBeNull()
      expect(propagation.totalExposure).toBeNull()
      expect(propagation.weightedAverageImpact).toBeNull()
      expect(propagation.normalizedWeightedPropagationCost).toBeNull()
      expect(propagation.graph).toEqual({
        snapshotCommit: null,
        complete: false,
        moduleCount: null,
        uncoveredFileCount: null,
      })
      expect(propagation.files).toEqual([])
    }
  })

  it('anchors a days window on the cutoff when older commits fall outside it', () => {
    const history = [
      commitWithChange('old', 0, 'src/a.ts'),
      commitWithChange('cut', 10, 'src/a.ts'),
      commitWithChange('future', 11, 'src/a.ts'),
    ]
    const hotspots = evaluateEvolutionWindow({
      commits: history,
      cutoff: 'cut',
      window: { kind: 'days', days: 7 },
    })
    expect(hotspots.window.selectedCommits).toEqual(['cut'])
    expect(hotspots.window.selectedCommitCount).toBe(1)
    expect(hotspots.window.baselineCommit).toBe('old')
    expect(hotspots.window.windowStartAt).toBe(iso(10))
    expect(hotspots.window.windowEndAt).toBe(iso(10))
    expect(hotspots.window.ignoredFutureCommitCount).toBe(1)
    expect(hotspots.denominators.effectiveProductionCommitCount).toBe(1)
    expect(hotspots.files.map((file) => file.path)).toEqual(['src/a.ts'])

    const propagation = evaluateWeightedPropagationCost({
      commits: history,
      cutoff: 'cut',
      window: { kind: 'days', days: 7 },
      graphSnapshots: [
        {
          commit: 'cut',
          nodes: [
            { path: 'src/a.ts', layer: 'core', dependsOn: ['src/b.ts'] },
            { path: 'src/b.ts', layer: 'core', dependsOn: [] },
          ],
        },
      ],
    })
    expect(propagation.window.selectedCommits).toEqual(['cut'])
    expect(propagation.window.windowStartAt).toBe(iso(10))
    expect(propagation.window.windowEndAt).toBe(iso(10))
    expect(propagation.effectiveProductionCommitCount).toBe(1)
    expect(propagation.graph.snapshotCommit).toBe('cut')
    expect(propagation.graph.complete).toBe(true)
    expect(propagation.files.map((file) => [file.path, file.impactedFileCount])).toEqual([
      ['src/a.ts', 1],
    ])
  })

  it('reports no-production-changes for a singleton range with only excluded changes', () => {
    const history = [
      commitWithChange('c1', 0, 'src/a.ts'),
      commitWithChange('c2', 1, 'docs/guide.md'),
      commitWithChange('c3', 2, 'src/a.ts'),
    ]
    const hotspots = evaluateEvolutionWindow({
      commits: history,
      cutoff: 'c3',
      window: { kind: 'range', from: 'c2', to: 'c2' },
    })
    expect(hotspots.status).toBe('missing')
    expect(hotspots.missingReasons.map((item) => item.code)).toEqual(['no-production-changes'])
    expect(hotspots.window.selectedCommits).toEqual(['c2'])
    expect(hotspots.window.baselineCommit).toBe('c1')
    expect(hotspots.window.windowStartAt).toBe(iso(1))
    expect(hotspots.window.windowEndAt).toBe(iso(1))
    expect(hotspots.files).toEqual([])
    expect(hotspots.changeBreakdown.excluded.docs.changeCount).toBe(1)

    const propagation = evaluateWeightedPropagationCost({
      commits: history,
      cutoff: 'c3',
      window: { kind: 'range', from: 'c2', to: 'c2' },
      graphSnapshots: [{ commit: 'c2', nodes: [{ path: 'src/a.ts', dependsOn: [] }] }],
    })
    expect(propagation.status).toBe('missing')
    expect(propagation.missingReasons.map((item) => item.code)).toEqual(['no-production-changes'])
    expect(propagation.window.selectedCommits).toEqual(['c2'])
    expect(propagation.window.windowStartAt).toBe(iso(1))
    expect(propagation.window.windowEndAt).toBe(iso(1))
    expect(propagation.graph).toEqual({
      snapshotCommit: 'c2',
      complete: true,
      moduleCount: null,
      uncoveredFileCount: null,
    })
    expect(propagation.effectiveProductionCommitCount).toBeNull()
    expect(propagation.files).toEqual([])
  })
})
