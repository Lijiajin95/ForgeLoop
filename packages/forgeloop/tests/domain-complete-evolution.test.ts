import { describe, expect, it } from 'vitest'
import {
  evaluateEvolutionWindow,
  evaluateWeightedPropagationCost,
  type EvolutionCommit,
  type EvolutionFileChange,
  type EvolutionHotspotInput,
} from '../src/domain/architecture-evolution.js'

const a = 'src/a.ts'
const b = 'src/b.ts'
const c = 'src/c.ts'
const edit: EvolutionFileChange = { path: a, status: 'modified', added: 4, removed: 0 }
const head: EvolutionCommit = { sha: 'head', committedAt: 3000, files: [edit] }
const input: EvolutionHotspotInput = {
  commits: [head],
  cutoff: 'head',
  window: { kind: 'commits', count: 1 },
}
const node = { path: a, dependsOn: [b] }

describe('evolution evidence validation', () => {
  it.each([
    [{ sha: '' }, '提交 SHA 不能为空'],
    [{ committedAt: 'invalid' }, '提交时间无效'],
    [{ files: [{ ...edit, path: '' }] }, '变更文件路径不能为空'],
    [{ files: [{ ...edit, added: 1.1 }] }, '行数必须是非负整数'],
    [{ files: [{ ...edit, removed: -1 }] }, '行数必须是非负整数'],
    [{ files: [{ ...edit, status: 'renamed', oldPath: a }] }, 'oldPath 不能等于 path'],
  ] as const)('rejects bad commit evidence %o', (fields, reason) => {
    expect(() => evaluateEvolutionWindow({ ...input, commits: [{ ...head, ...fields }] })).toThrow(
      reason,
    )
  })

  it.each([
    [{ cutoff: '' }, 'cutoff 不能为空'],
    [{ window: { kind: 'days', days: 0 } }, 'window.days 必须是正数'],
    [{ window: { kind: 'range', from: 'head', to: '' } }, 'range 窗口必须提供 from 与 to'],
    [{ complexitySnapshots: [{ commit: 'head', files: [{ path: '' }] }] }, '复杂度快照包含空路径'],
    [
      { complexitySnapshots: [{ commit: 'head', files: [{ path: a }, { path: a }] }] },
      '复杂度快照包含重复路径',
    ],
    [
      { complexitySnapshots: [{ commit: 'head', files: [{ path: a, complexity: -1 }] }] },
      'snapshot.complexity 必须是非负有限数',
    ],
    [
      { graphSnapshots: [{ commit: 'head', nodes: [{ path: '', dependsOn: [] }] }] },
      '依赖图快照包含空路径',
    ],
    [
      {
        graphSnapshots: [
          { commit: 'head', nodes: [] },
          { commit: 'head', nodes: [] },
        ],
      },
      '依赖图快照提交重复',
    ],
  ] as const)('rejects ambiguous measurements %o', (overrides, reason) => {
    expect(() => evaluateEvolutionWindow({ ...input, ...overrides })).toThrow(reason)
  })

  it('marks duplicate graph nodes incomplete even when all endpoints are present', () => {
    const report = evaluateWeightedPropagationCost({
      ...input,
      graphSnapshots: [{ commit: 'head', nodes: [node, node, { path: b, dependsOn: [] }] }],
    })
    expect(report.graph.complete).toBe(false)
    expect(report.missingReasons.map((r) => r.code)).toEqual(['graph-incomplete'])
    expect(report.files[0]?.exposure).toBeNull()
  })

  it('keeps the graph and normalization undefined without any history', () => {
    const report = evaluateWeightedPropagationCost({ ...input, commits: [] })
    expect(report.graph).toEqual({
      snapshotCommit: null,
      complete: false,
      moduleCount: null,
      uncoveredFileCount: null,
    })
    expect(report.missingReasons.map((r) => r.code)).toEqual(['empty-history'])
    expect(report.normalizedWeightedPropagationCost).toBeNull()
  })
})

describe('evolution measurement with partial snapshots', () => {
  it('uses the latest baseline and in-window points and counts each cycle peer once', () => {
    const commits = [
      { ...head, sha: 'early', committedAt: 0 },
      { ...head, sha: 'base', committedAt: 1000 },
      { ...head, sha: 'first', committedAt: 2000 },
      head,
    ]
    const graphSnapshots = [
      {
        commit: 'head',
        nodes: [node, { path: b, dependsOn: [a, c] }, { path: c, dependsOn: [b] }],
      },
      { commit: 'other-branch', nodes: [] },
    ]
    const report = evaluateEvolutionWindow({
      ...input,
      commits,
      window: { kind: 'commits', count: 2 },
      graphSnapshots,
      thresholds: { highFrequencyMinChanges: 2, highPropagationMinImpact: 2 },
      complexitySnapshots: [
        { commit: 'head', files: [{ path: a, complexity: 21 }] },
        { commit: 'early', files: [{ path: a, complexity: 2 }] },
        { commit: 'other-branch', files: [{ path: a, complexity: 100 }] },
        { commit: 'first', files: [{ path: a, complexity: 18 }] },
        { commit: 'base', files: [{ path: a, complexity: 13 }] },
      ],
    })
    expect(report.snapshots).toMatchObject({
      complexityStartCommit: 'base',
      complexityEndCommit: 'head',
      graphEndCommit: 'head',
    })
    expect(report.files[0]).toMatchObject({
      path: a,
      complexityGrowth: 8,
      modificationFrequency: 2,
      linesAtStart: null,
      linesAtEnd: null,
    })
    expect(report.intersections).toEqual({
      highFrequencyHighComplexity: [a],
      highFrequencyHighPropagation: [a],
    })
    expect(
      evaluateWeightedPropagationCost({ ...input, graphSnapshots }).files[0]?.impactedFiles,
    ).toEqual([b, c])
  })

  it('does not infer negative line counts or zero complexity from incomplete snapshots', () => {
    const report = evaluateEvolutionWindow({
      ...input,
      commits: [
        { ...head, sha: 'base', committedAt: 0 },
        { ...head, files: [edit, { ...edit, path: b, added: 0, removed: 3 }] },
      ],
      layerMap: { [a]: '' },
      complexitySnapshots: [
        { commit: 'base', files: [{ path: b, lines: 1 }] },
        { commit: 'head', files: [{ path: a, lines: 3 }] },
      ],
    })
    expect(report.files).toMatchObject([
      { path: a, linesAtStart: null, linesAtEnd: 3, highComplexity: null },
      { path: b, linesAtStart: 1, linesAtEnd: null, highComplexity: null },
    ])
    expect(report.missingReasons.map((r) => r.code)).toContain('complexity-entry-missing')
    expect(report.coChanges[0]?.crossComponent).toBeNull()
  })

  it('sorts unmeasurable churn last and distinguishes missing exposure from zero', () => {
    const commits = [
      {
        ...head,
        files: [{ ...edit, path: c, added: null }, edit, { ...edit, path: b, removed: null }],
      },
    ]
    const partial = {
      ...input,
      commits,
      graphSnapshots: [{ commit: 'head', nodes: [node, { path: b, dependsOn: [] }] }],
    }
    expect(
      evaluateEvolutionWindow(partial).files.map((file) => [file.path, file.codeChurn]),
    ).toEqual([
      [a, 4],
      [b, null],
      [c, null],
    ])
    const cost = evaluateWeightedPropagationCost(partial)
    expect(cost.files.map((file) => [file.path, file.exposure])).toEqual([
      [a, 1],
      [b, 0],
      [c, null],
    ])
    expect(cost.totalExposure).toBeNull()
  })

  it('retains the alias when a root-level file replaces an already tracked target', () => {
    const first = { ...edit, path: 'current.ts', fileClass: 'production' as const }
    const report = evaluateEvolutionWindow({
      ...input,
      window: { kind: 'commits', count: 2 },
      commits: [
        { sha: 'start', committedAt: 0, files: [first] },
        { ...head, files: [{ ...first, status: 'renamed', oldPath: 'next.ts' }] },
      ],
    })
    expect(report.files).toMatchObject([
      {
        path: 'current.ts',
        modificationFrequency: 2,
        aliases: [{ from: 'next.ts', to: 'current.ts', commit: 'head' }],
      },
    ])
  })
})
