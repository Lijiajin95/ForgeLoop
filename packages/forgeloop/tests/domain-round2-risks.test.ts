import { describe, expect, it } from 'vitest'
import { detectArchitectureRisks } from '../src/domain/architecture-risks.js'

const observedAt = '2026-11-14T00:00:00.000Z'
function history(files: readonly string[], n = 6) {
  return {
    commits: Array.from({ length: n }, (_, i) => ({
      sha: 'commit-' + i,
      at: '2026-11-0' + (i + 1) + 'T00:00:00Z',
      files,
    })),
  }
}

describe('architecture risks with sparse or cyclic evidence', () => {
  it('recognizes only disconnected pairs in a repeatedly changed set containing a cycle', () => {
    const result = detectArchitectureRisks({
      observedAt,
      history: history(['a', 'b', 'c']),
      graph: {
        nodes: [
          { path: 'a', layer: 'app', dependsOn: ['b'] },
          { path: 'b', layer: 'app', dependsOn: ['a'] },
          { path: 'c', layer: 'data', dependsOn: [] },
        ],
      },
    })
    expect(result.findings.filter((row) => row.kind === 'change-coupling')).toMatchObject([
      { detectionObject: 'a <-> c', evidence: { coChangeCount: 6, jaccard: 1 } },
      { detectionObject: 'b <-> c', evidence: { coChangeCount: 6, jaccard: 1 } },
    ])
  })
  it('keeps a repeatedly edited file without co-change partners out of divergent changes', () => {
    const result = detectArchitectureRisks({ observedAt, history: history(['independent']) })
    expect(result.assessments.find((row) => row.kind === 'divergent-change')).toMatchObject({
      evaluated: true,
    })
    expect(result.findings.filter((row) => row.kind === 'divergent-change')).toEqual([])
  })
  it('distinguishes an absent history from a recorded empty window', () => {
    const result = detectArchitectureRisks({ observedAt, history: { commits: [] } })
    expect(result.window).toEqual({ from: null, to: null })
    expect(result.assessments.find((row) => row.kind === 'shotgun-surgery')).toMatchObject({
      evaluated: false,
      reason: '提交历史样本不足: 0 < 5',
    })
    expect(detectArchitectureRisks({ observedAt }).window).toBeNull()
  })
  it('uses zero observed changes in a complete window and falls back to file evidence in an incomplete window', () => {
    const graph = {
      nodes: [
        { path: 'base', layer: 'domain', dependsOn: [] },
        ...Array.from({ length: 5 }, (_, i) => ({
          path: 'caller-' + i,
          layer: 'runtime',
          dependsOn: ['base'],
        })),
      ],
    }
    const files = [{ path: 'base', churn: 400, changeCount: 20 }]
    const changes = history(['caller-1'])
    const analyze = (complete: boolean) =>
      detectArchitectureRisks({
        observedAt,
        graph,
        files,
        history: { ...changes, complete },
      }).findings.filter((row) => row.kind === 'high-churn-shared-module')
    expect(analyze(true)).toEqual([])
    expect(analyze(false)).toMatchObject([
      {
        detectionObject: 'base',
        commits: [],
        evidence: { fanIn: 5, changeCount: 20, changeCountSource: 'file-fact' },
      },
    ])
  })
  it('still requires an actual measurement when an experiment allows zero minimum observations', () => {
    expect(() =>
      detectArchitectureRisks({
        observedAt,
        thresholds: { coordinatorMinObservations: 0 },
        coordinators: [{ coordinator: 'api', observations: [] }],
      }),
    ).toThrow('缺少协调器观测')
  })
})
