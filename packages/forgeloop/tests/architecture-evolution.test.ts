import { describe, expect, it } from 'vitest'
import {
  classifyEvolutionPath,
  DEFAULT_EVOLUTION_THRESHOLDS,
  EVOLUTION_ALGORITHM_VERSION,
  EVOLUTION_THRESHOLD_SOURCE,
  EvolutionInputError,
  evaluateEvolutionWindow,
  evaluateEvolutionWindows,
  evaluateWeightedPropagationCost,
  evolutionWindowLabel,
  STANDARD_EVOLUTION_WINDOWS,
  WEIGHTED_PROPAGATION_ALGORITHM_VERSION,
  type EvolutionCoChangePair,
  type EvolutionCommit,
  type EvolutionComplexitySnapshot,
  type EvolutionFileChange,
  type EvolutionGraphSnapshot,
  type EvolutionHotspotFile,
  type EvolutionHotspotReport,
  type EvolutionPropagationReport,
} from '../src/domain/architecture-evolution.js'

const BASE = Date.parse('2026-01-01T00:00:00.000Z')
const DAY = 86_400_000

function iso(dayOffset: number, msOffset = 0): string {
  return new Date(BASE + dayOffset * DAY + msOffset).toISOString()
}

function commit(
  sha: string,
  dayOffset: number,
  files: readonly EvolutionFileChange[],
  msOffset = 0,
): EvolutionCommit {
  return { sha, committedAt: iso(dayOffset, msOffset), files }
}

function mod(path: string, added: number, removed: number): EvolutionFileChange {
  return { path, status: 'modified', added, removed }
}

function add(path: string, added: number): EvolutionFileChange {
  return { path, status: 'added', added, removed: 0 }
}

function del(path: string, removed: number): EvolutionFileChange {
  return { path, status: 'deleted', added: 0, removed }
}

function ren(oldPath: string, path: string, added = 0, removed = 0): EvolutionFileChange {
  return { path, oldPath, status: 'renamed', added, removed }
}

function fmt(path: string, added: number, removed: number): EvolutionFileChange {
  return { path, status: 'modified', added, removed, formattingOnly: true }
}

function fileOf(report: EvolutionHotspotReport, path: string): EvolutionHotspotFile {
  const file = report.files.find((candidate) => candidate.path === path)
  if (file === undefined) throw new Error('missing hotspot file ' + path)
  return file
}

function pairOf(
  report: EvolutionHotspotReport,
  left: string,
  right: string,
): EvolutionCoChangePair {
  const pair = report.coChanges.find(
    (candidate) => candidate.left === left && candidate.right === right,
  )
  if (pair === undefined) throw new Error('missing co-change pair ' + left + ' / ' + right)
  return pair
}

function expectInputError(action: () => unknown, code: string): void {
  try {
    action()
  } catch (error) {
    expect(error).toBeInstanceOf(EvolutionInputError)
    if (error instanceof EvolutionInputError) expect(error.code).toBe(code)
    return
  }
  throw new Error('expected EvolutionInputError with code ' + code)
}

function standardGraph(commitSha: string): EvolutionGraphSnapshot {
  return {
    commit: commitSha,
    nodes: [
      { path: 'src/a.ts', layer: 'core', dependsOn: ['src/b.ts'] },
      { path: 'src/b.ts', layer: 'core', dependsOn: ['src/c.ts'] },
      { path: 'src/c.ts', layer: 'core', dependsOn: [] },
      { path: 'src/d.ts', layer: 'ui', dependsOn: [] },
    ],
  }
}

describe('evolution path classification', () => {
  it('classifies production, test, build, generated, docs and other paths by default', () => {
    expect(classifyEvolutionPath('packages/forgeloop/src/domain/x.ts')).toBe('production')
    expect(classifyEvolutionPath('packages/forgeloop/tests/x.test.ts')).toBe('test')
    expect(classifyEvolutionPath('scripts/ts/x.ts')).toBe('build')
    expect(classifyEvolutionPath('packages/forgeloop/src/x.generated.ts')).toBe('generated')
    expect(classifyEvolutionPath('dist/x.js')).toBe('generated')
    expect(classifyEvolutionPath('docs/README.md')).toBe('docs')
    expect(classifyEvolutionPath('contracts/architecture.json')).toBe('other')
    expect(classifyEvolutionPath('package.json')).toBe('build')
  })

  it('honours explicit fileClass and a custom classifyPath', () => {
    const history = [
      commit('c1', 0, [
        {
          path: 'packages/forgeloop/src/a.ts',
          status: 'modified',
          added: 1,
          removed: 0,
          fileClass: 'test',
        },
        { path: 'scripts/tool.ts', status: 'modified', added: 2, removed: 0 },
        {
          path: 'packages/forgeloop/src/b.ts',
          status: 'modified',
          added: 3,
          removed: 0,
          fileClass: 'production',
        },
      ]),
    ]
    const report = evaluateEvolutionWindow({
      commits: history,
      cutoff: 'c1',
      window: { kind: 'commits', count: 10 },
      classifyPath: (path) => (path.startsWith('scripts/') ? 'production' : 'other'),
    })
    expect(report.files.map((file) => [file.path, file.linesAdded])).toEqual([
      ['packages/forgeloop/src/b.ts', 3],
      ['scripts/tool.ts', 2],
    ])
    expect(report.changeBreakdown.excluded.test.files).toEqual(['packages/forgeloop/src/a.ts'])
    expect(report.changeBreakdown.excluded.test.changeCount).toBe(1)
  })
})

describe('evolution windows and cutoff boundaries', () => {
  const twelve = Array.from({ length: 12 }, (_, index) =>
    commit('c' + (index + 1), index, [mod('src/a.ts', 1, 0)]),
  )

  it('takes exactly the last 10 commits and identifies the baseline commit', () => {
    const report = evaluateEvolutionWindow({
      commits: twelve,
      cutoff: 'c12',
      window: { kind: 'commits', count: 10 },
    })
    expect(report.window.selectedCommits).toEqual([
      'c3',
      'c4',
      'c5',
      'c6',
      'c7',
      'c8',
      'c9',
      'c10',
      'c11',
      'c12',
    ])
    expect(report.window.selectedCommitCount).toBe(10)
    expect(report.window.baselineCommit).toBe('c2')
    expect(report.window.truncated).toBe(false)
    expect(report.window.availableCommitCount).toBe(12)
    expect(report.window.ignoredFutureCommitCount).toBe(0)
    expect(report.denominators.effectiveProductionCommitCount).toBe(10)
    expect(fileOf(report, 'src/a.ts').modificationFrequency).toBe(10)
    expect(fileOf(report, 'src/a.ts').linesAdded).toBe(10)
  })

  it('truncates a 30/90 commit window when fewer commits are available and marks it truncated', () => {
    const small = evaluateEvolutionWindow({
      commits: twelve,
      cutoff: 'c8',
      window: { kind: 'commits', count: 30 },
    })
    expect(small.window.selectedCommits).toEqual(['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8'])
    expect(small.window.selectedCommitCount).toBe(8)
    expect(small.window.truncated).toBe(true)
    expect(small.window.baselineCommit).toBeNull()
    expect(small.window.ignoredFutureCommitCount).toBe(4)
    expect(small.denominators.effectiveProductionCommitCount).toBe(8)

    const ninety = evaluateEvolutionWindow({
      commits: twelve,
      cutoff: 'c12',
      window: { kind: 'commits', count: 90 },
    })
    expect(ninety.window.selectedCommitCount).toBe(12)
    expect(ninety.window.truncated).toBe(true)
  })

  it('never reads commits or snapshots after the explicit cutoff', () => {
    const withFuture = evaluateEvolutionWindow({
      commits: twelve,
      cutoff: 'c8',
      window: { kind: 'commits', count: 10 },
    })
    const withoutFuture = evaluateEvolutionWindow({
      commits: twelve.slice(0, 8),
      cutoff: 'c8',
      window: { kind: 'commits', count: 10 },
    })
    expect(withFuture.window.ignoredFutureCommitCount).toBe(4)
    expect({
      ...withFuture,
      window: { ...withFuture.window, ignoredFutureCommitCount: 0 },
    }).toEqual(withoutFuture)
  })

  it('applies inclusive 7/30/90 day boundaries relative to the cutoff commit time', () => {
    const history = [
      commit('c1', 9, [mod('src/a.ts', 1, 0)]),
      commit('c2', 10, [mod('src/a.ts', 1, 0)]),
      commit('c3', 40, [mod('src/a.ts', 1, 0)]),
      commit('c4', 70, [mod('src/a.ts', 1, 0)]),
      commit('c5', 93, [mod('src/a.ts', 1, 0)]),
      commit('c6', 94, [mod('src/a.ts', 1, 0)]),
      commit('c7', 100, [mod('src/a.ts', 1, 0)]),
      commit('c8', 101, [mod('src/a.ts', 1, 0)]),
    ]
    const seven = evaluateEvolutionWindow({
      commits: history,
      cutoff: 'c7',
      window: { kind: 'days', days: 7 },
    })
    expect(seven.window.selectedCommits).toEqual(['c5', 'c6', 'c7'])
    expect(seven.window.baselineCommit).toBe('c4')
    expect(seven.window.ignoredFutureCommitCount).toBe(1)

    const thirty = evaluateEvolutionWindow({
      commits: history,
      cutoff: 'c7',
      window: { kind: 'days', days: 30 },
    })
    expect(thirty.window.selectedCommits).toEqual(['c4', 'c5', 'c6', 'c7'])
    expect(thirty.window.baselineCommit).toBe('c3')

    const ninety = evaluateEvolutionWindow({
      commits: history,
      cutoff: 'c7',
      window: { kind: 'days', days: 90 },
    })
    expect(ninety.window.selectedCommits).toEqual(['c2', 'c3', 'c4', 'c5', 'c6', 'c7'])
    expect(ninety.window.baselineCommit).toBe('c1')
  })

  it('supports an explicit inclusive commit range and rejects ranges outside the cutoff', () => {
    const history = Array.from({ length: 5 }, (_, index) =>
      commit('c' + (index + 1), index, [mod('src/a.ts', 1, 0)]),
    )
    const report = evaluateEvolutionWindow({
      commits: history,
      cutoff: 'c5',
      window: { kind: 'range', from: 'c2', to: 'c4' },
    })
    expect(report.window.selectedCommits).toEqual(['c2', 'c3', 'c4'])
    expect(report.window.baselineCommit).toBe('c1')
    expect(report.denominators.effectiveProductionCommitCount).toBe(3)

    const fromStart = evaluateEvolutionWindow({
      commits: history,
      cutoff: 'c5',
      window: { kind: 'range', from: 'c1', to: 'c2' },
    })
    expect(fromStart.window.baselineCommit).toBeNull()

    expectInputError(
      () =>
        evaluateEvolutionWindow({
          commits: history,
          cutoff: 'c3',
          window: { kind: 'range', from: 'c1', to: 'c5' },
        }),
      'range-end-not-found',
    )
    expectInputError(
      () =>
        evaluateEvolutionWindow({
          commits: history,
          cutoff: 'c5',
          window: { kind: 'range', from: 'c3', to: 'c2' },
        }),
      'range-invalid-order',
    )
    expectInputError(
      () =>
        evaluateEvolutionWindow({
          commits: history,
          cutoff: 'c5',
          window: { kind: 'range', from: 'c9', to: 'c2' },
        }),
      'range-start-not-found',
    )
  })

  it('exposes resolved window metadata on the report window', () => {
    const report = evaluateEvolutionWindow({
      commits: twelve,
      cutoff: 'c12',
      window: { kind: 'commits', count: 10 },
    })
    expect(report.window.spec).toEqual({ kind: 'commits', count: 10 })
    expect(report.window.selectedCommits).toEqual([
      'c3',
      'c4',
      'c5',
      'c6',
      'c7',
      'c8',
      'c9',
      'c10',
      'c11',
      'c12',
    ])
    expect(report.window.baselineCommit).toBe('c2')
    expect(report.window.cutoffAt).toBe(iso(11))
    expect(report.window.windowStartAt).toBe(iso(2))
    expect(report.window.windowEndAt).toBe(iso(11))
    expect(report.window.selectedCommitCount).toBe(10)
    expect(report.window.availableCommitCount).toBe(12)
    expect(report.window.ignoredFutureCommitCount).toBe(0)
    expect(evolutionWindowLabel({ kind: 'commits', count: 10 })).toBe('last-10-commits')
    expect(evolutionWindowLabel({ kind: 'days', days: 7 })).toBe('last-7-days')
    expect(evolutionWindowLabel({ kind: 'range', from: 'a', to: 'b' })).toBe('range:a..b')
  })

  it('rejects malformed inputs with explicit error codes', () => {
    expectInputError(
      () =>
        evaluateEvolutionWindow({
          commits: twelve,
          cutoff: 'missing',
          window: { kind: 'commits', count: 10 },
        }),
      'cutoff-not-found',
    )
    expectInputError(
      () =>
        evaluateEvolutionWindow({
          commits: [commit('dup', 0, []), commit('dup', 1, [])],
          cutoff: 'dup',
          window: { kind: 'commits', count: 10 },
        }),
      'duplicate-commit-sha',
    )
    expectInputError(
      () =>
        evaluateEvolutionWindow({
          commits: twelve,
          cutoff: 'c12',
          window: { kind: 'commits', count: 0 },
        }),
      'invalid-integer',
    )
    expectInputError(
      () =>
        evaluateEvolutionWindow({
          commits: [
            commit('r1', 0, [{ path: 'src/b.ts', status: 'renamed', added: 0, removed: 0 }]),
          ],
          cutoff: 'r1',
          window: { kind: 'commits', count: 10 },
        }),
      'rename-old-path-missing',
    )
    expectInputError(
      () =>
        evaluateWeightedPropagationCost({
          commits: twelve,
          cutoff: 'c12',
          window: { kind: 'commits', count: 10 },
          topLimit: 0,
        }),
      'invalid-integer',
    )
    expectInputError(
      () =>
        evaluateEvolutionWindow({
          commits: twelve,
          cutoff: 'c12',
          window: { kind: 'commits', count: 10 },
          complexitySnapshots: [
            { commit: 'c1', files: [] },
            { commit: 'c1', files: [] },
          ],
        }),
      'duplicate-snapshot-commit',
    )
  })
})

describe('production denominator and change classification', () => {
  const history: EvolutionCommit[] = [
    commit('c1', 0, [
      mod('src/a.ts', 5, 1),
      { path: 'tests/a.test.ts', status: 'modified', added: 100, removed: 0 },
      { path: 'scripts/build.ts', status: 'modified', added: 50, removed: 0 },
      { path: 'src/gen.generated.ts', status: 'added', added: 30, removed: 0 },
      { path: 'docs/guide.md', status: 'modified', added: 20, removed: 0 },
      { path: 'package.json', status: 'modified', added: 1, removed: 0 },
    ]),
    commit('c2', 1, [mod('src/a.ts', 3, 1), mod('src/b.ts', 2, 0)]),
    commit('c3', 2, [{ path: 'tests/b.test.ts', status: 'added', added: 10, removed: 0 }]),
    commit('c4', 3, [fmt('src/a.ts', 4, 4)]),
  ]

  it('never mixes test, build, generated, docs or formatting-only changes into production metrics', () => {
    const report = evaluateEvolutionWindow({
      commits: history,
      cutoff: 'c4',
      window: { kind: 'commits', count: 10 },
    })
    expect(report.status).toBe('measured')
    expect(report.denominators.effectiveProductionCommitCount).toBe(2)
    expect(report.files.map((file) => file.path)).toEqual(['src/a.ts', 'src/b.ts'])

    const a = fileOf(report, 'src/a.ts')
    expect(a.modificationFrequency).toBe(2)
    expect(a.modificationFrequencyShare).toBe(1)
    expect(a.linesAdded).toBe(8)
    expect(a.linesRemoved).toBe(2)
    expect(a.codeChurn).toBe(10)
    expect(a.netGrowth).toBe(6)
    expect(a.formattingOnlyChanges).toBe(1)
    expect(a.changes.map((change) => change.commit)).toEqual(['c1', 'c2'])

    const b = fileOf(report, 'src/b.ts')
    expect(b.modificationFrequency).toBe(1)
    expect(b.modificationFrequencyShare).toBe(0.5)
    expect(b.linesAdded).toBe(2)
    expect(b.linesRemoved).toBe(0)

    const breakdown = report.changeBreakdown
    expect(breakdown.production).toMatchObject({
      changeCount: 3,
      commitCount: 2,
      fileCount: 2,
      added: 10,
      removed: 2,
      churn: 12,
      churnKnown: true,
    })
    expect(breakdown.formattingOnly).toMatchObject({
      changeCount: 1,
      commitCount: 1,
      fileCount: 1,
      added: 4,
      removed: 4,
      churn: 8,
    })
    expect(breakdown.excluded.test).toMatchObject({
      changeCount: 2,
      commitCount: 2,
      fileCount: 2,
      added: 110,
      removed: 0,
      churn: 110,
      commits: ['c1', 'c3'],
      files: ['tests/a.test.ts', 'tests/b.test.ts'],
    })
    expect(breakdown.excluded.build).toMatchObject({
      changeCount: 2,
      commitCount: 1,
      fileCount: 2,
      added: 51,
      files: ['package.json', 'scripts/build.ts'],
    })
    expect(breakdown.excluded.generated).toMatchObject({ changeCount: 1, added: 30 })
    expect(breakdown.excluded.docs).toMatchObject({ changeCount: 1, added: 20 })
    expect(breakdown.excluded.other.changeCount).toBe(0)
    expect(breakdown.operations.modify).toMatchObject({
      changeCount: 3,
      commitCount: 2,
      added: 10,
      removed: 2,
    })
    expect(breakdown.operations.add.changeCount).toBe(0)
    expect(report.snapshots.complexityEndCommit).toBeNull()
    expect(report.missingReasons.map((reason) => reason.code)).toEqual(
      expect.arrayContaining(['complexity-snapshot-missing', 'graph-snapshot-missing']),
    )
  })

  it('reports missing instead of zero when a window has no production changes', () => {
    const testOnly = evaluateEvolutionWindow({
      commits: [
        commit('t1', 0, [{ path: 'tests/a.test.ts', status: 'modified', added: 3, removed: 0 }]),
      ],
      cutoff: 't1',
      window: { kind: 'commits', count: 10 },
    })
    expect(testOnly.status).toBe('missing')
    expect(testOnly.missingReasons.map((reason) => reason.code)).toEqual(['no-production-changes'])
    expect(testOnly.denominators.effectiveProductionCommitCount).toBeNull()
    expect(testOnly.denominators.modifiedProductionFileCount).toBeNull()
    expect(testOnly.denominators.totalEffectiveChangeCount).toBeNull()
    expect(testOnly.files).toEqual([])
    expect(testOnly.changeBreakdown.production.changeCount).toBe(0)
    expect(testOnly.changeBreakdown.excluded.test.changeCount).toBe(1)

    const emptyHistory = evaluateEvolutionWindow({
      commits: [],
      cutoff: 'whatever',
      window: { kind: 'commits', count: 10 },
    })
    expect(emptyHistory.status).toBe('missing')
    expect(emptyHistory.missingReasons.map((reason) => reason.code)).toEqual(['empty-history'])
    expect(emptyHistory.window.selectedCommitCount).toBe(0)
    expect(emptyHistory.denominators.effectiveProductionCommitCount).toBeNull()

    const emptyCommit = evaluateEvolutionWindow({
      commits: [commit('e1', 0, [])],
      cutoff: 'e1',
      window: { kind: 'commits', count: 10 },
    })
    expect(emptyCommit.status).toBe('missing')
    expect(emptyCommit.window.selectedCommitCount).toBe(1)
    expect(emptyCommit.missingReasons.map((reason) => reason.code)).toEqual([
      'no-production-changes',
    ])
  })

  it('distinguishes add, delete, rename, move and formatting operations', () => {
    const report = evaluateEvolutionWindow({
      commits: [
        commit('c1', 0, [
          add('src/new.ts', 10),
          mod('src/a.ts', 2, 1),
          ren('src/old.ts', 'src/moved.ts', 0, 0),
          ren('src/deep/x.ts', 'src/y.ts', 1, 1),
          del('src/dead.ts', 5),
        ]),
      ],
      cutoff: 'c1',
      window: { kind: 'commits', count: 10 },
    })
    expect(report.files.map((file) => file.path)).toEqual([
      'src/new.ts',
      'src/dead.ts',
      'src/a.ts',
      'src/y.ts',
      'src/moved.ts',
    ])
    expect(report.changeBreakdown.operations).toMatchObject({
      add: { changeCount: 1, added: 10, removed: 0 },
      modify: { changeCount: 1, added: 2, removed: 1 },
      rename: { changeCount: 1, added: 0, removed: 0 },
      move: { changeCount: 1, added: 1, removed: 1 },
      delete: { changeCount: 1, added: 0, removed: 5 },
    })
    expect(report.changeBreakdown.production).toMatchObject({
      changeCount: 5,
      commitCount: 1,
      fileCount: 5,
      added: 13,
      removed: 7,
      churn: 20,
    })

    const created = fileOf(report, 'src/new.ts')
    expect(created.addedInWindow).toBe(true)
    expect(created.linesAtStart).toBe(0)
    expect(created.linesAtEnd).toBe(10)
    expect(created.relativeCodeChurn).toBe(1)
    expect(created.sizeGrowthRate).toBeNull()

    const moved = fileOf(report, 'src/moved.ts')
    expect(moved.aliases).toEqual([{ from: 'src/old.ts', to: 'src/moved.ts', commit: 'c1' }])
    expect(moved.changes[0]?.kind).toBe('rename')
    expect(moved.changes[0]).toMatchObject({
      commit: 'c1',
      path: 'src/moved.ts',
      oldPath: 'src/old.ts',
      kind: 'rename',
      added: 0,
      removed: 0,
    })

    const relocated = fileOf(report, 'src/y.ts')
    expect(relocated.aliases).toEqual([{ from: 'src/deep/x.ts', to: 'src/y.ts', commit: 'c1' }])
    expect(relocated.changes[0]?.kind).toBe('move')

    const deleted = fileOf(report, 'src/dead.ts')
    expect(deleted.deletedAtEnd).toBe(true)
    expect(deleted.linesAtStart).toBe(5)
    expect(deleted.linesAtEnd).toBe(0)
    expect(deleted.netGrowth).toBe(-5)
    expect(deleted.sizeGrowthRate).toBe(-1)
    expect(deleted.relativeCodeChurn).toBeNull()
  })

  it('keeps churn and derived sizes null when a line count is unknown', () => {
    const report = evaluateEvolutionWindow({
      commits: [
        commit('c1', 0, [{ path: 'src/a.ts', status: 'modified', added: null, removed: null }]),
      ],
      cutoff: 'c1',
      window: { kind: 'commits', count: 10 },
      complexitySnapshots: [
        { commit: 'c1', files: [{ path: 'src/a.ts', lines: 10, complexity: 5 }] },
      ],
    })
    const a = fileOf(report, 'src/a.ts')
    expect(a.linesAdded).toBeNull()
    expect(a.linesRemoved).toBeNull()
    expect(a.codeChurn).toBeNull()
    expect(a.netGrowth).toBeNull()
    expect(a.relativeCodeChurn).toBeNull()
    expect(a.sizeGrowthRate).toBeNull()
    expect(a.linesAtEnd).toBe(10)
    expect(a.highComplexity).toBe(false)
    expect(report.changeBreakdown.production).toMatchObject({
      added: null,
      removed: null,
      churn: null,
      churnKnown: false,
    })
  })
})

describe('rename identity history and growth snapshots', () => {
  const history: EvolutionCommit[] = [
    commit('c0', 0, [mod('src/old.ts', 10, 0)]),
    commit('c1', 1, [mod('src/old.ts', 5, 0)]),
    commit('c2', 2, [ren('src/old.ts', 'src/new.ts', 1, 1)]),
    commit('c3', 3, [mod('src/new.ts', 2, 0)]),
  ]
  const complexitySnapshots: EvolutionComplexitySnapshot[] = [
    { commit: 'c0', files: [{ path: 'src/old.ts', lines: 100, complexity: 10 }] },
    { commit: 'c3', files: [{ path: 'src/new.ts', lines: 107, complexity: 15 }] },
  ]
  const graphSnapshots: EvolutionGraphSnapshot[] = [
    {
      commit: 'c0',
      nodes: [
        { path: 'src/old.ts', layer: 'core', dependsOn: ['src/lib.ts'] },
        { path: 'src/lib.ts', layer: 'core', dependsOn: ['src/util.ts'] },
        { path: 'src/util.ts', layer: 'core', dependsOn: [] },
        { path: 'src/other.ts', layer: 'ui', dependsOn: [] },
      ],
    },
    {
      commit: 'c3',
      nodes: [
        { path: 'src/new.ts', layer: 'core', dependsOn: ['src/lib.ts', 'src/util.ts'] },
        { path: 'src/lib.ts', layer: 'core', dependsOn: ['src/util.ts'] },
        { path: 'src/util.ts', layer: 'core', dependsOn: [] },
        { path: 'src/other.ts', layer: 'ui', dependsOn: [] },
      ],
    },
  ]

  it('follows a rename as one file identity across the window and across snapshot paths', () => {
    const report = evaluateEvolutionWindow({
      commits: history,
      cutoff: 'c3',
      window: { kind: 'commits', count: 3 },
      complexitySnapshots,
      graphSnapshots,
    })
    expect(report.files.map((file) => file.path)).toEqual(['src/new.ts'])
    expect(report.denominators.effectiveProductionCommitCount).toBe(3)
    const file = fileOf(report, 'src/new.ts')
    expect(file.modificationFrequency).toBe(3)
    expect(file.changes.map((change) => change.commit)).toEqual(['c1', 'c2', 'c3'])
    expect(file.aliases).toEqual([{ from: 'src/old.ts', to: 'src/new.ts', commit: 'c2' }])
    expect(file.linesAdded).toBe(8)
    expect(file.linesRemoved).toBe(1)
    expect(file.codeChurn).toBe(9)
    expect(file.netGrowth).toBe(7)
    expect(file.linesAtStart).toBe(100)
    expect(file.linesAtEnd).toBe(107)
    expect(file.relativeCodeChurn).toBeCloseTo(9 / 107, 10)
    expect(file.sizeGrowthRate).toBeCloseTo(0.07, 10)
    expect(file.complexityGrowth).toBe(5)
    expect(file.complexityGrowthRate).toBe(0.5)
    expect(file.dependencyGrowth).toBe(1)
    expect(file.transitiveImpactGrowth).toBe(0)
    expect(
      file.changes.map((change) => [change.commit, change.path, change.oldPath, change.kind]),
    ).toEqual([
      ['c1', 'src/old.ts', null, 'modify'],
      ['c2', 'src/new.ts', 'src/old.ts', 'rename'],
      ['c3', 'src/new.ts', null, 'modify'],
    ])
    expect(report.snapshots).toEqual({
      complexityStartCommit: 'c0',
      complexityEndCommit: 'c3',
      graphStartCommit: 'c0',
      graphEndCommit: 'c3',
      graphEndComplete: true,
    })
    expect(report.missingReasons).toEqual([])
  })

  it('reports null growth when baseline snapshots are missing but still derives size from churn', () => {
    const report = evaluateEvolutionWindow({
      commits: history,
      cutoff: 'c3',
      window: { kind: 'commits', count: 3 },
      complexitySnapshots: complexitySnapshots.slice(1),
      graphSnapshots: graphSnapshots.slice(1),
    })
    const file = fileOf(report, 'src/new.ts')
    expect(file.linesAtStart).toBe(100)
    expect(file.linesAtEnd).toBe(107)
    expect(file.sizeGrowthRate).toBeCloseTo(0.07, 10)
    expect(file.complexityGrowth).toBeNull()
    expect(file.complexityGrowthRate).toBeNull()
    expect(file.dependencyGrowth).toBeNull()
    expect(file.transitiveImpactGrowth).toBeNull()
    expect(file.highPropagation).toBe(false)
    expect(report.missingReasons.map((reason) => reason.code)).toEqual(
      expect.arrayContaining([
        'complexity-baseline-snapshot-missing',
        'graph-baseline-snapshot-missing',
      ]),
    )
  })

  it('ignores future commits and future snapshots for a historical observation point', () => {
    const futureCommit = commit('c4', 4, [mod('src/new.ts', 50, 0)])
    const futureComplexity: EvolutionComplexitySnapshot = {
      commit: 'c4',
      files: [{ path: 'src/new.ts', lines: 999, complexity: 99 }],
    }
    const futureGraph: EvolutionGraphSnapshot = {
      commit: 'c4',
      nodes: [{ path: 'src/new.ts', layer: 'core', dependsOn: [] }],
    }
    const clean = evaluateEvolutionWindow({
      commits: history,
      cutoff: 'c3',
      window: { kind: 'commits', count: 3 },
      complexitySnapshots,
      graphSnapshots,
    })
    const withFuture = evaluateEvolutionWindow({
      commits: [...history, futureCommit],
      cutoff: 'c3',
      window: { kind: 'commits', count: 3 },
      complexitySnapshots: [...complexitySnapshots, futureComplexity],
      graphSnapshots: [...graphSnapshots, futureGraph],
    })
    expect(withFuture.window.ignoredFutureCommitCount).toBe(1)
    expect({
      ...withFuture,
      window: { ...withFuture.window, ignoredFutureCommitCount: 0 },
    }).toEqual(clean)
    expect(fileOf(withFuture, 'src/new.ts').complexityGrowth).toBe(5)
    expect(fileOf(withFuture, 'src/new.ts').linesAdded).toBe(8)
  })

  it('does not use an end snapshot that lies after an explicit range window', () => {
    const report = evaluateEvolutionWindow({
      commits: history,
      cutoff: 'c3',
      window: { kind: 'range', from: 'c1', to: 'c2' },
      complexitySnapshots,
      graphSnapshots,
    })
    expect(report.window.selectedCommits).toEqual(['c1', 'c2'])
    expect(report.window.baselineCommit).toBe('c0')
    expect(report.snapshots.complexityEndCommit).toBeNull()
    const file = fileOf(report, 'src/new.ts')
    expect(file.complexityGrowth).toBeNull()
    expect(file.linesAtStart).toBe(100)
    expect(file.linesAtEnd).toBe(105)
  })
})

describe('change rounds, high-frequency duration and thresholds', () => {
  const history: EvolutionCommit[] = [
    commit('c1', 0, [mod('src/a.ts', 1, 0)]),
    commit('c2', 1, [mod('src/a.ts', 1, 0)]),
    commit('c3', 2, [mod('src/a.ts', 1, 0)]),
    commit('c4', 3, [mod('src/b.ts', 1, 0)]),
    commit('c5', 4, [mod('src/a.ts', 1, 0)]),
    commit('c6', 5, [mod('src/a.ts', 1, 0)]),
  ]
  const complexitySnapshots: EvolutionComplexitySnapshot[] = [
    {
      commit: 'c6',
      files: [
        { path: 'src/a.ts', lines: 5, complexity: 25 },
        { path: 'src/b.ts', lines: 1, complexity: 30 },
      ],
    },
  ]

  it('computes consecutive change rounds, trailing streaks and high-frequency duration', () => {
    const report = evaluateEvolutionWindow({
      commits: history,
      cutoff: 'c6',
      window: { kind: 'commits', count: 6 },
      complexitySnapshots,
    })
    const a = fileOf(report, 'src/a.ts')
    expect(a.modificationFrequency).toBe(5)
    expect(a.consecutiveChangeRounds).toBe(3)
    expect(a.trailingChangeRounds).toBe(2)
    expect(a.changes[0]?.committedAt).toBe(iso(0))
    expect(a.changes.at(-1)?.committedAt).toBe(iso(5))
    expect(a.highFrequency).toBe(true)
    expect(a.highFrequencyDurationDays).toBe(5)
    expect(a.highComplexity).toBe(true)

    const b = fileOf(report, 'src/b.ts')
    expect(b.modificationFrequency).toBe(1)
    expect(b.consecutiveChangeRounds).toBe(1)
    expect(b.trailingChangeRounds).toBe(0)
    expect(b.highFrequency).toBe(false)
    expect(b.highFrequencyDurationDays).toBeNull()
    expect(b.highComplexity).toBe(true)

    expect(report.files.filter((file) => file.highFrequency).map((file) => file.path)).toEqual([
      'src/a.ts',
    ])
    expect(
      report.files.filter((file) => file.highComplexity === true).map((file) => file.path),
    ).toEqual(['src/a.ts', 'src/b.ts'])
    expect(report.intersections.highFrequencyHighComplexity).toEqual(['src/a.ts'])
    expect(report.intersections.highFrequencyHighPropagation).toEqual([])
    expect(report.thresholds.source).toBe(EVOLUTION_THRESHOLD_SOURCE)
    expect(report.thresholds).toMatchObject(DEFAULT_EVOLUTION_THRESHOLDS)
  })

  it('applies explicit thresholds to the high-frequency intersections', () => {
    const report = evaluateEvolutionWindow({
      commits: history,
      cutoff: 'c6',
      window: { kind: 'commits', count: 6 },
      complexitySnapshots,
      thresholds: { highFrequencyMinChanges: 6, highComplexityMin: 30 },
    })
    expect(report.thresholds.source).toBe('explicit')
    expect(report.thresholds.highFrequencyMinChanges).toBe(6)
    expect(fileOf(report, 'src/a.ts').highFrequency).toBe(false)
    expect(fileOf(report, 'src/a.ts').highFrequencyDurationDays).toBeNull()
    expect(report.files.filter((file) => file.highFrequency)).toEqual([])
    expect(
      report.files.filter((file) => file.highComplexity === true).map((file) => file.path),
    ).toEqual(['src/b.ts'])
    expect(report.intersections.highFrequencyHighComplexity).toEqual([])
  })
})

describe('co-change metrics', () => {
  const history: EvolutionCommit[] = [
    commit('c1', 0, [mod('src/a.ts', 1, 0), mod('src/b.ts', 1, 0)]),
    commit('c2', 1, [mod('src/a.ts', 1, 0), mod('src/c.ts', 1, 0)]),
    commit('c3', 2, [mod('src/a.ts', 1, 0), mod('src/b.ts', 1, 0), mod('src/c.ts', 1, 0)]),
    commit('c4', 3, [mod('src/b.ts', 1, 0)]),
    commit('c5', 4, [mod('src/d.ts', 1, 0)]),
  ]
  const layerMap = { 'src/a.ts': 'core', 'src/b.ts': 'core', 'src/c.ts': 'ui', 'src/d.ts': 'ui' }

  it('computes conditional probability, Jaccard, support and cross-component ratios by hand', () => {
    const report = evaluateEvolutionWindow({
      commits: history,
      cutoff: 'c5',
      window: { kind: 'commits', count: 10 },
      layerMap,
    })
    expect(report.denominators.effectiveProductionCommitCount).toBe(5)
    expect(report.coChanges.map((pair) => [pair.left, pair.right])).toEqual([
      ['src/a.ts', 'src/c.ts'],
      ['src/a.ts', 'src/b.ts'],
      ['src/b.ts', 'src/c.ts'],
    ])

    const ac = pairOf(report, 'src/a.ts', 'src/c.ts')
    expect(ac.coChangeCount).toBe(2)
    expect(ac.leftCommitCount).toBe(3)
    expect(ac.rightCommitCount).toBe(2)
    expect(ac.conditionalProbabilityLeftGivenRight).toBe(1)
    expect(ac.conditionalProbabilityRightGivenLeft).toBeCloseTo(2 / 3, 12)
    expect(ac.jaccard).toBeCloseTo(2 / 3, 12)
    expect(ac.support).toBeCloseTo(0.4, 12)
    expect(ac.leftComponent).toBe('core')
    expect(ac.rightComponent).toBe('ui')
    expect(ac.crossComponent).toBe(true)
    expect(ac.commitShas).toEqual(['c2', 'c3'])

    const ab = pairOf(report, 'src/a.ts', 'src/b.ts')
    expect(ab.coChangeCount).toBe(2)
    expect(ab.conditionalProbabilityLeftGivenRight).toBeCloseTo(2 / 3, 12)
    expect(ab.conditionalProbabilityRightGivenLeft).toBeCloseTo(2 / 3, 12)
    expect(ab.jaccard).toBeCloseTo(0.5, 12)
    expect(ab.support).toBeCloseTo(0.4, 12)
    expect(ab.crossComponent).toBe(false)
    expect(ab.commitShas).toEqual(['c1', 'c3'])

    const bc = pairOf(report, 'src/b.ts', 'src/c.ts')
    expect(bc.coChangeCount).toBe(1)
    expect(bc.conditionalProbabilityLeftGivenRight).toBe(0.5)
    expect(bc.conditionalProbabilityRightGivenLeft).toBeCloseTo(1 / 3, 12)
    expect(bc.jaccard).toBe(0.25)
    expect(bc.support).toBe(0.2)
    expect(bc.crossComponent).toBe(true)
  })

  it('aggregates co-change counts and cross-component ratios per file', () => {
    const report = evaluateEvolutionWindow({
      commits: history,
      cutoff: 'c5',
      window: { kind: 'commits', count: 10 },
      layerMap,
    })
    const a = fileOf(report, 'src/a.ts')
    expect(a.coChangeCount).toBe(4)
    expect(a.crossComponentCoChangeRatio).toBe(0.5)

    const b = fileOf(report, 'src/b.ts')
    expect(b.coChangeCount).toBe(3)
    expect(b.crossComponentCoChangeRatio).toBeCloseTo(1 / 3, 12)

    const c = fileOf(report, 'src/c.ts')
    expect(c.coChangeCount).toBe(3)
    expect(c.crossComponentCoChangeRatio).toBe(1)

    const d = fileOf(report, 'src/d.ts')
    expect(d.coChangeCount).toBe(0)
    expect(d.crossComponentCoChangeRatio).toBeNull()

    expect(
      report.coChanges
        .filter((pair) => pair.crossComponent === true)
        .map((pair) => [pair.left, pair.right]),
    ).toEqual([
      ['src/a.ts', 'src/c.ts'],
      ['src/b.ts', 'src/c.ts'],
    ])
  })

  it('leaves cross-component fields null when no layer or graph layer is available', () => {
    const report = evaluateEvolutionWindow({
      commits: history,
      cutoff: 'c5',
      window: { kind: 'commits', count: 10 },
    })
    expect(report.coChanges).toHaveLength(3)
    expect(report.coChanges.every((pair) => pair.crossComponent === null)).toBe(true)
    expect(fileOf(report, 'src/a.ts').crossComponentCoChangeRatio).toBeNull()
    expect(report.missingReasons.map((reason) => reason.code)).toContain('layer-map-missing')
  })

  it('derives components from graph node layers when no layerMap is supplied', () => {
    const report = evaluateEvolutionWindow({
      commits: history,
      cutoff: 'c5',
      window: { kind: 'commits', count: 10 },
      graphSnapshots: [
        {
          commit: 'c5',
          nodes: [
            { path: 'src/a.ts', layer: 'core', dependsOn: [] },
            { path: 'src/b.ts', layer: 'core', dependsOn: [] },
            { path: 'src/c.ts', layer: 'ui', dependsOn: [] },
            { path: 'src/d.ts', layer: 'ui', dependsOn: [] },
          ],
        },
      ],
    })
    expect(pairOf(report, 'src/a.ts', 'src/b.ts').crossComponent).toBe(false)
    expect(pairOf(report, 'src/a.ts', 'src/c.ts').crossComponent).toBe(true)
    expect(fileOf(report, 'src/a.ts').crossComponentCoChangeRatio).toBe(0.5)
    expect(report.missingReasons.map((reason) => reason.code)).not.toContain('layer-map-missing')
  })
})

describe('hotspot snapshot completeness and deterministic ordering', () => {
  it('marks graph and complexity fields null and reports reasons when snapshots are absent or incomplete', () => {
    const history = [
      commit('c1', 0, [mod('src/a.ts', 2, 1)]),
      commit('c2', 1, [mod('src/a.ts', 1, 0)]),
    ]
    const report = evaluateEvolutionWindow({
      commits: history,
      cutoff: 'c2',
      window: { kind: 'commits', count: 10 },
      graphSnapshots: [
        {
          commit: 'c2',
          nodes: [{ path: 'src/a.ts', layer: 'core', dependsOn: ['src/missing.ts'] }],
        },
      ],
    })
    const a = fileOf(report, 'src/a.ts')
    expect(a.complexityGrowth).toBeNull()
    expect(a.highComplexity).toBeNull()
    expect(a.dependencyGrowth).toBeNull()
    expect(a.transitiveImpactGrowth).toBeNull()
    expect(a.highPropagation).toBeNull()
    expect(a.highFrequencyHighComplexity).toBe(false)
    expect(a.highFrequencyHighPropagation).toBe(false)
    expect(report.snapshots.graphEndComplete).toBe(false)
    expect(report.missingReasons.map((reason) => reason.code)).toEqual(
      expect.arrayContaining(['complexity-snapshot-missing', 'graph-incomplete']),
    )

    const missingFile = evaluateEvolutionWindow({
      commits: history,
      cutoff: 'c2',
      window: { kind: 'commits', count: 10 },
      graphSnapshots: [
        {
          commit: 'c2',
          nodes: [
            { path: 'src/b.ts', layer: 'core', dependsOn: [] },
            { path: 'src/c.ts', layer: 'core', dependsOn: [] },
          ],
        },
      ],
    })
    expect(fileOf(missingFile, 'src/a.ts').highPropagation).toBeNull()
    expect(missingFile.missingReasons.map((reason) => reason.code)).toContain(
      'graph-missing-changed-files',
    )
  })

  it('produces identical results when input file order is permuted and ranks ties deterministically', () => {
    const history: EvolutionCommit[] = [
      commit('c1', 0, [mod('src/a.ts', 2, 0), mod('src/b.ts', 2, 0), mod('src/c.ts', 2, 0)]),
      commit('c2', 1, [mod('src/a.ts', 2, 0), mod('src/b.ts', 2, 0)]),
    ]
    const reversed = history.map((entry) => ({ ...entry, files: [...entry.files].reverse() }))
    const first = evaluateEvolutionWindow({
      commits: history,
      cutoff: 'c2',
      window: { kind: 'commits', count: 10 },
    })
    const second = evaluateEvolutionWindow({
      commits: reversed,
      cutoff: 'c2',
      window: { kind: 'commits', count: 10 },
    })
    expect(second).toEqual(first)
    expect(
      first.files.map((file) => [file.path, file.rank, file.modificationFrequency, file.codeChurn]),
    ).toEqual([
      ['src/a.ts', 1, 2, 4],
      ['src/b.ts', 2, 2, 4],
      ['src/c.ts', 3, 1, 2],
    ])
    expect(first.files.map((file) => file.path)).toEqual(['src/a.ts', 'src/b.ts', 'src/c.ts'])
  })

  it('sorts hotspot files and co-changes deterministically', () => {
    const history = [
      commit('c1', 0, [mod('src/a.ts', 1, 0), mod('src/b.ts', 1, 0), mod('src/c.ts', 1, 0)]),
      commit('c2', 1, [mod('src/a.ts', 1, 0), mod('src/b.ts', 1, 0)]),
    ]
    const report = evaluateEvolutionWindow({
      commits: history,
      cutoff: 'c2',
      window: { kind: 'commits', count: 10 },
    })
    expect(report.files.map((file) => [file.path, file.rank])).toEqual([
      ['src/a.ts', 1],
      ['src/b.ts', 2],
      ['src/c.ts', 3],
    ])
    expect(report.coChanges).toHaveLength(3)
    expect(report.coChanges[0]).toMatchObject({ left: 'src/a.ts', right: 'src/b.ts' })
  })
})

describe('frequency-weighted propagation cost', () => {
  const graph = standardGraph('c4')
  const history: EvolutionCommit[] = [
    commit('c1', 0, [mod('src/a.ts', 1, 0), mod('src/b.ts', 1, 0)]),
    commit('c2', 1, [mod('src/a.ts', 1, 0)]),
    commit('c3', 2, [mod('src/c.ts', 1, 0)]),
    commit('c4', 3, [mod('src/a.ts', 1, 0), mod('src/d.ts', 1, 0)]),
  ]

  function evaluate(
    overrides: Partial<Parameters<typeof evaluateWeightedPropagationCost>[0]> = {},
  ): EvolutionPropagationReport {
    return evaluateWeightedPropagationCost({
      commits: history,
      cutoff: 'c4',
      window: { kind: 'commits', count: 10 },
      graphSnapshots: [graph],
      ...overrides,
    })
  }

  it('distinguishes transitive consumers from dependencies using the same modification weights', () => {
    const report = evaluate()
    expect(report.normalizedDependentExposure).toBeCloseTo(1 / 6, 12)
    expect(report.topDependents.map((row) => [row.path, row.dependentCount])).toEqual([
      ['src/c.ts', 2],
      ['src/b.ts', 1],
      ['src/a.ts', 0],
      ['src/d.ts', 0],
    ])
    expect(report.topDependents[0]?.exposure).toBe(0.5)
    expect(evaluate({ topLimit: 1 }).topDependents).toHaveLength(1)
    expect(evaluate({ graphSnapshots: undefined })).toMatchObject({
      normalizedDependentExposure: null,
      topDependents: [],
    })
  })

  it('computes W_i, exposure, total exposure, weighted impact and normalized cost by hand', () => {
    const report = evaluate()
    expect(report.algorithmVersion).toBe(WEIGHTED_PROPAGATION_ALGORITHM_VERSION)
    expect(report.status).toBe('measured')
    expect(report.effectiveProductionCommitCount).toBe(4)
    expect(report.files).toHaveLength(4)
    expect(report.weightSum).toBe(1.5)
    expect(report.weightSumMayExceedOne).toBe(true)
    expect(report.normalizedWeightSum).toBeCloseTo(1, 12)
    expect(report.totalExposure).toBeCloseTo(1.75, 12)
    expect(report.weightedAverageImpact).toBeCloseTo(7 / 6, 12)
    expect(report.normalizedWeightedPropagationCost).toBeCloseTo(7 / 18, 12)
    expect(report.graph).toEqual({
      snapshotCommit: 'c4',
      complete: true,
      moduleCount: 4,
      uncoveredFileCount: 0,
    })

    expect(report.files.map((file) => file.path)).toEqual([
      'src/a.ts',
      'src/b.ts',
      'src/c.ts',
      'src/d.ts',
    ])
    const a = report.files[0]
    const b = report.files[1]
    const c = report.files[2]
    const d = report.files[3]
    expect(a).toMatchObject({
      rank: 1,
      modificationFrequency: 3,
      weight: 0.75,
      normalizedWeight: 0.5,
      impactedFileCount: 2,
      exposure: 1.5,
      highFrequency: true,
      highImpact: false,
      highFrequencyHighImpact: false,
    })
    expect(a?.impactedFiles).toEqual(['src/b.ts', 'src/c.ts'])
    expect(b).toMatchObject({
      rank: 2,
      modificationFrequency: 1,
      weight: 0.25,
      normalizedWeight: 1 / 6,
      impactedFileCount: 1,
      exposure: 0.25,
    })
    expect(c).toMatchObject({ rank: 3, impactedFileCount: 0, exposure: 0 })
    expect(d).toMatchObject({ rank: 4, impactedFileCount: 0, exposure: 0 })
    expect(report.topExposure.map((file) => file.path)).toEqual([
      'src/a.ts',
      'src/b.ts',
      'src/c.ts',
      'src/d.ts',
    ])
    expect(report.topHighFrequencyHighImpact).toEqual([])
    expect(report.missingReasons).toEqual([])
  })

  it('limits top exposure rankings with topLimit', () => {
    const report = evaluateWeightedPropagationCost({
      commits: history,
      cutoff: 'c4',
      window: { kind: 'commits', count: 10 },
      graphSnapshots: [graph],
      topLimit: 1,
    })
    expect(report.topExposure.map((file) => file.path)).toEqual(['src/a.ts'])
    expect(report.files).toHaveLength(4)
  })

  it('lists high-frequency and high-impact files only when both explicit thresholds are met', () => {
    const report = evaluate({ thresholds: { highPropagationMinImpact: 2 } })
    expect(report.topHighFrequencyHighImpact.map((file) => file.path)).toEqual(['src/a.ts'])
    expect(report.thresholds.source).toBe('explicit')
    const a = report.files.find((file) => file.path === 'src/a.ts')
    expect(a?.highImpact).toBe(true)
    expect(a?.highFrequencyHighImpact).toBe(true)
  })

  it('allows multi-file commits to make sum(W_i) exceed 1 while normalized weights sum to 1', () => {
    const report = evaluateWeightedPropagationCost({
      commits: [commit('m1', 0, [mod('src/a.ts', 1, 0), mod('src/b.ts', 1, 0)])],
      cutoff: 'm1',
      window: { kind: 'commits', count: 10 },
      graphSnapshots: [standardGraph('m1')],
    })
    expect(report.effectiveProductionCommitCount).toBe(1)
    expect(report.files.map((file) => [file.path, file.weight, file.normalizedWeight])).toEqual([
      ['src/a.ts', 1, 0.5],
      ['src/b.ts', 1, 0.5],
    ])
    expect(report.weightSum).toBe(2)
    expect(report.weightSum).toBeGreaterThan(1)
    expect(report.normalizedWeightSum).toBeCloseTo(1, 12)
    expect(report.totalExposure).toBe(3)
    expect(report.weightedAverageImpact).toBe(1.5)
    expect(report.normalizedWeightedPropagationCost).toBe(0.5)
  })

  it('keeps the graph fixed and changes frequency distribution: exposure and cost follow frequency', () => {
    const graphAtC2 = standardGraph('c2')
    const focused = evaluateWeightedPropagationCost({
      commits: [commit('c1', 0, [mod('src/a.ts', 1, 0)]), commit('c2', 1, [mod('src/a.ts', 1, 0)])],
      cutoff: 'c2',
      window: { kind: 'commits', count: 10 },
      graphSnapshots: [graphAtC2],
    })
    const spread = evaluateWeightedPropagationCost({
      commits: [commit('c1', 0, [mod('src/a.ts', 1, 0)]), commit('c2', 1, [mod('src/b.ts', 1, 0)])],
      cutoff: 'c2',
      window: { kind: 'commits', count: 10 },
      graphSnapshots: [graphAtC2],
    })
    expect(focused.graph.moduleCount).toBe(spread.graph.moduleCount)
    expect(focused.totalExposure).toBe(2)
    expect(spread.totalExposure).toBe(1.5)
    expect(focused.normalizedWeightedPropagationCost).toBeCloseTo(2 / 3, 12)
    expect(spread.normalizedWeightedPropagationCost).toBe(0.5)
    expect(focused.files.map((file) => [file.path, file.exposure])).toEqual([['src/a.ts', 2]])
    expect(spread.files.map((file) => [file.path, file.exposure])).toEqual([
      ['src/a.ts', 1],
      ['src/b.ts', 0.5],
    ])
  })

  it('keeps frequency fixed and changes graph impact: exposure and ranking follow impact', () => {
    const commits = [commit('c1', 0, [mod('src/a.ts', 1, 0), mod('src/b.ts', 1, 0)])]
    const aFirst: EvolutionGraphSnapshot = {
      commit: 'c1',
      nodes: [
        { path: 'src/a.ts', layer: 'core', dependsOn: ['src/b.ts'] },
        { path: 'src/b.ts', layer: 'core', dependsOn: ['src/c.ts'] },
        { path: 'src/c.ts', layer: 'core', dependsOn: [] },
        { path: 'src/d.ts', layer: 'ui', dependsOn: [] },
      ],
    }
    const bFirst: EvolutionGraphSnapshot = {
      commit: 'c1',
      nodes: [
        { path: 'src/b.ts', layer: 'core', dependsOn: ['src/a.ts'] },
        { path: 'src/a.ts', layer: 'core', dependsOn: ['src/c.ts'] },
        { path: 'src/c.ts', layer: 'core', dependsOn: [] },
        { path: 'src/d.ts', layer: 'ui', dependsOn: [] },
      ],
    }
    const first = evaluateWeightedPropagationCost({
      commits,
      cutoff: 'c1',
      window: { kind: 'commits', count: 10 },
      graphSnapshots: [aFirst],
      thresholds: { highFrequencyMinChanges: 1, highPropagationMinImpact: 2 },
    })
    const second = evaluateWeightedPropagationCost({
      commits,
      cutoff: 'c1',
      window: { kind: 'commits', count: 10 },
      graphSnapshots: [bFirst],
      thresholds: { highFrequencyMinChanges: 1, highPropagationMinImpact: 2 },
    })
    expect(
      first.files.map((file) => [
        file.path,
        file.modificationFrequency,
        file.impactedFileCount,
        file.exposure,
      ]),
    ).toEqual([
      ['src/a.ts', 1, 2, 2],
      ['src/b.ts', 1, 1, 1],
    ])
    expect(
      second.files.map((file) => [
        file.path,
        file.modificationFrequency,
        file.impactedFileCount,
        file.exposure,
      ]),
    ).toEqual([
      ['src/b.ts', 1, 2, 2],
      ['src/a.ts', 1, 1, 1],
    ])
    expect(first.topHighFrequencyHighImpact.map((file) => file.path)).toEqual(['src/a.ts'])
    expect(second.topHighFrequencyHighImpact.map((file) => file.path)).toEqual(['src/b.ts'])
    expect(first.weightSum).toBe(second.weightSum)
    expect(first.weightSum).toBe(2)
  })

  it('keeps business criticality independent from historical frequency weights', () => {
    const baseline = evaluate()
    const withCriticality = evaluate({
      businessCriticality: { 'src/d.ts': 99, 'src/a.ts': 1 },
    })
    expect(baseline.businessCriticality.status).toBe('absent')
    expect(baseline.businessCriticality.weights).toEqual({})
    expect(withCriticality.businessCriticality.status).toBe('provided')
    expect(withCriticality.businessCriticality.appliedToFrequencyWeight).toBe(false)
    expect(withCriticality.businessCriticality.weights).toEqual({ 'src/a.ts': 1, 'src/d.ts': 99 })
    expect(
      withCriticality.files.map((file) => [
        file.path,
        file.weight,
        file.normalizedWeight,
        file.exposure,
      ]),
    ).toEqual(
      baseline.files.map((file) => [file.path, file.weight, file.normalizedWeight, file.exposure]),
    )
    expect(
      withCriticality.files.find((file) => file.path === 'src/d.ts')?.businessCriticality,
    ).toBe(99)
    expect(
      withCriticality.files.find((file) => file.path === 'src/a.ts')?.businessCriticality,
    ).toBe(1)
    expect(
      withCriticality.files.find((file) => file.path === 'src/b.ts')?.businessCriticality,
    ).toBeNull()
    expectInputError(
      () => evaluate({ businessCriticality: { 'src/a.ts': Number.NaN } }),
      'invalid-business-criticality',
    )
  })
})

describe('frequency-weighted propagation cost: partial data and boundaries', () => {
  const graph = standardGraph('c4')
  const history: EvolutionCommit[] = [
    commit('c1', 0, [mod('src/a.ts', 1, 0), mod('src/b.ts', 1, 0)]),
    commit('c2', 1, [mod('src/a.ts', 1, 0)]),
    commit('c3', 2, [mod('src/c.ts', 1, 0)]),
    commit('c4', 3, [mod('src/a.ts', 1, 0), mod('src/d.ts', 1, 0)]),
  ]

  function evaluate(
    overrides: Partial<Parameters<typeof evaluateWeightedPropagationCost>[0]> = {},
  ): EvolutionPropagationReport {
    return evaluateWeightedPropagationCost({
      commits: history,
      cutoff: 'c4',
      window: { kind: 'commits', count: 10 },
      graphSnapshots: [graph],
      ...overrides,
    })
  }

  it('reports partial results and null aggregates when the graph is missing, incomplete or does not cover changed files', () => {
    const noGraph = evaluate({ graphSnapshots: undefined })
    expect(noGraph.status).toBe('partial')
    expect(noGraph.missingReasons.map((reason) => reason.code)).toEqual(['graph-snapshot-missing'])
    expect(noGraph.effectiveProductionCommitCount).toBe(4)
    expect(noGraph.weightSum).toBe(1.5)
    expect(noGraph.normalizedWeightSum).toBeCloseTo(1, 12)
    expect(noGraph.totalExposure).toBeNull()
    expect(noGraph.weightedAverageImpact).toBeNull()
    expect(noGraph.normalizedWeightedPropagationCost).toBeNull()
    expect(noGraph.graph).toEqual({
      snapshotCommit: null,
      complete: false,
      moduleCount: null,
      uncoveredFileCount: null,
    })
    expect(noGraph.files[0]).toMatchObject({
      path: 'src/a.ts',
      weight: 0.75,
      exposure: null,
      highImpact: null,
    })
    expect(noGraph.topExposure).toEqual([])

    const incomplete = evaluate({ graphSnapshots: [{ ...graph, complete: false }] })
    expect(incomplete.status).toBe('partial')
    expect(incomplete.missingReasons.map((reason) => reason.code)).toEqual(['graph-incomplete'])
    expect(incomplete.graph.complete).toBe(false)
    expect(incomplete.totalExposure).toBeNull()

    const uncovered = evaluate({
      graphSnapshots: [
        {
          commit: 'c4',
          nodes: [
            { path: 'src/a.ts', layer: 'core', dependsOn: ['src/b.ts'] },
            { path: 'src/b.ts', layer: 'core', dependsOn: [] },
            { path: 'src/c.ts', layer: 'core', dependsOn: [] },
          ],
        },
      ],
    })
    expect(uncovered.status).toBe('partial')
    expect(uncovered.missingReasons.map((reason) => reason.code)).toEqual([
      'graph-missing-changed-files',
    ])
    expect(uncovered.graph.uncoveredFileCount).toBe(1)
    expect(uncovered.totalExposure).toBeNull()
    expect(uncovered.weightedAverageImpact).toBeNull()
    expect(uncovered.normalizedWeightedPropagationCost).toBeNull()
    const d = uncovered.files.find((file) => file.path === 'src/d.ts')
    expect(d).toMatchObject({ impactedFileCount: null, exposure: null, highImpact: null })
    const a = uncovered.files.find((file) => file.path === 'src/a.ts')
    expect(a).toMatchObject({ impactedFileCount: 1, exposure: 0.75 })
    expect(uncovered.topExposure.map((file) => file.path)).toEqual([
      'src/a.ts',
      'src/b.ts',
      'src/c.ts',
    ])
  })

  it('handles a single-module graph and deleted files without a misleading zero or unknown', () => {
    const single = evaluateWeightedPropagationCost({
      commits: [commit('s1', 0, [mod('src/a.ts', 1, 0)])],
      cutoff: 's1',
      window: { kind: 'commits', count: 10 },
      graphSnapshots: [
        { commit: 's1', nodes: [{ path: 'src/a.ts', layer: 'core', dependsOn: [] }] },
      ],
    })
    expect(single.status).toBe('partial')
    expect(single.missingReasons.map((reason) => reason.code)).toEqual(['single-module-graph'])
    expect(single.graph.moduleCount).toBe(1)
    expect(single.totalExposure).toBe(0)
    expect(single.weightedAverageImpact).toBe(0)
    expect(single.normalizedWeightedPropagationCost).toBeNull()
    expect(single.files[0]).toMatchObject({ impactedFileCount: 0, exposure: 0 })

    const deleted = evaluateWeightedPropagationCost({
      commits: [commit('d1', 0, [del('src/old.ts', 5)])],
      cutoff: 'd1',
      window: { kind: 'commits', count: 10 },
      graphSnapshots: [
        {
          commit: 'd1',
          nodes: [
            { path: 'src/a.ts', layer: 'core', dependsOn: [] },
            { path: 'src/b.ts', layer: 'core', dependsOn: [] },
          ],
        },
      ],
    })
    expect(deleted.status).toBe('measured')
    expect(deleted.files[0]).toMatchObject({
      path: 'src/old.ts',
      impactedFileCount: 0,
      exposure: 0,
    })
    const stale = evaluateWeightedPropagationCost({
      commits: [commit('d1', 0, [del('src/c.ts', 5)])],
      cutoff: 'd1',
      window: { kind: 'commits', count: 10 },
      graphSnapshots: [standardGraph('d1')],
    })
    expect(stale.normalizedDependentExposure).toBe(0)
    expect(deleted.totalExposure).toBe(0)
    expect(deleted.normalizedWeightedPropagationCost).toBe(0)
  })

  it('ignores future commits and future graph snapshots', () => {
    const clean = evaluate()
    const future = evaluateWeightedPropagationCost({
      commits: [...history, commit('c5', 5, [mod('src/a.ts', 10, 0)])],
      cutoff: 'c4',
      window: { kind: 'commits', count: 10 },
      graphSnapshots: [
        graph,
        {
          commit: 'c5',
          nodes: [{ path: 'src/a.ts', layer: 'core', dependsOn: [] }],
        },
      ],
    })
    expect(future.window.ignoredFutureCommitCount).toBe(1)
    expect({ ...future, window: { ...future.window, ignoredFutureCommitCount: 0 } }).toEqual(clean)
  })

  it('reports missing rather than zero when the window has no production changes', () => {
    const report = evaluateWeightedPropagationCost({
      commits: [
        commit('t1', 0, [{ path: 'tests/a.test.ts', status: 'modified', added: 3, removed: 0 }]),
      ],
      cutoff: 't1',
      window: { kind: 'commits', count: 10 },
      graphSnapshots: [standardGraph('t1')],
    })
    expect(report.status).toBe('missing')
    expect(report.missingReasons.map((reason) => reason.code)).toEqual(['no-production-changes'])
    expect(report.effectiveProductionCommitCount).toBeNull()
    expect(report.weightSum).toBeNull()
    expect(report.totalExposure).toBeNull()
    expect(report.weightedAverageImpact).toBeNull()
    expect(report.normalizedWeightedPropagationCost).toBeNull()
    expect(report.files).toEqual([])
    expect(report.topExposure).toEqual([])
    expect(report.topHighFrequencyHighImpact).toEqual([])
  })
})

describe('standard evolution window suites', () => {
  const commits = Array.from({ length: 12 }, (_, index) =>
    commit('c' + (index + 1), index, [mod('src/a.ts', 1, 0)]),
  )

  it('uses one classification pass for paired windows and never borrows a future graph', () => {
    const inspected: string[] = []
    const results = evaluateEvolutionWindows({
      commits,
      cutoff: 'c12',
      windows: [
        { kind: 'commits', count: 2 },
        { kind: 'range', from: 'c2', to: 'c4' },
        { kind: 'range', from: 'c1', to: 'c1' },
      ],
      classifyPath(path) {
        inspected.push(path)
        return 'production'
      },
      graphSnapshots: [standardGraph('c12'), { ...standardGraph('c4'), complete: false }],
      complexitySnapshots: [
        { commit: 'c12', files: [{ path: 'src/a.ts', lines: 20, complexity: 7 }] },
      ],
    })
    expect(inspected).toHaveLength(12)
    expect(results.map(({ evolution }) => evolution.window.selectedCommits)).toEqual([
      ['c11', 'c12'],
      ['c2', 'c3', 'c4'],
      ['c1'],
    ])
    expect(results.map(({ propagation }) => propagation.graph.snapshotCommit)).toEqual([
      'c12',
      'c4',
      null,
    ])
    expect(results.map(({ evolution }) => evolution.files[0]?.highPropagation)).toEqual([
      false,
      null,
      null,
    ])
    expect(results.map(({ propagation }) => propagation.files[0]?.impactedFileCount)).toEqual([
      2,
      null,
      null,
    ])
    expect(results.map(({ propagation }) => propagation.totalExposure)).toEqual([2, null, null])
    expect(results.map(({ propagation }) => propagation.status)).toEqual([
      'measured',
      'partial',
      'partial',
    ])
    expect(results.map(({ evolution }) => evolution.snapshots.complexityEndCommit)).toEqual([
      'c12',
      null,
      null,
    ])
  })

  it('keeps traffic, deletions and missing activity isolated across windows and calls', () => {
    const input = {
      commits: [
        commit('c1', 0, [add('src/a.ts', 4)]),
        commit('c2', 1, [del('src/a.ts', 4)]),
        commit('c3', 2, [mod('docs/notes.md', 2, 0)]),
      ],
      cutoff: 'c3',
      windows: [
        { kind: 'commits' as const, count: 1 },
        { kind: 'commits' as const, count: 2 },
      ],
      graphSnapshots: [standardGraph('c2')],
    }
    const batch = evaluateEvolutionWindows(input)
    expect(batch[0]?.evolution.status).toBe('missing')
    expect(batch[0]?.propagation.totalExposure).toBeNull()
    expect(batch[1]?.evolution.files[0]?.deletedAtEnd).toBe(true)
    expect(batch[1]?.propagation.totalExposure).toBe(0)
    expect(evaluateEvolutionWindows({ ...input, graphSnapshots: [] })[1]?.propagation.status).toBe(
      'partial',
    )
    expect(evaluateEvolutionWindows({ ...input, windows: [] })).toEqual([])
  })

  it('evaluates the six standard windows in a stable order with the right boundaries', () => {
    expect(STANDARD_EVOLUTION_WINDOWS.map(evolutionWindowLabel)).toEqual([
      'last-10-commits',
      'last-30-commits',
      'last-90-commits',
      'last-7-days',
      'last-30-days',
      'last-90-days',
    ])
    const reports = STANDARD_EVOLUTION_WINDOWS.map((window) =>
      evaluateEvolutionWindow({ commits, cutoff: 'c12', window }),
    )
    expect(reports.map((report) => report.algorithmVersion)).toEqual(
      STANDARD_EVOLUTION_WINDOWS.map(() => EVOLUTION_ALGORITHM_VERSION),
    )
    expect(reports.map((report) => report.window.label)).toEqual([
      'last-10-commits',
      'last-30-commits',
      'last-90-commits',
      'last-7-days',
      'last-30-days',
      'last-90-days',
    ])
    expect(reports.map((report) => report.window.selectedCommitCount)).toEqual([
      10, 12, 12, 8, 12, 12,
    ])
    expect(reports.map((report) => report.denominators.effectiveProductionCommitCount)).toEqual([
      10, 12, 12, 8, 12, 12,
    ])
  })

  it('supports custom commit and range windows for hotspots and weighted propagation', () => {
    const windows = [
      { kind: 'commits' as const, count: 2 },
      { kind: 'range' as const, from: 'c2', to: 'c4' },
    ]
    const hotspots = windows.map((window) =>
      evaluateEvolutionWindow({ commits, cutoff: 'c12', window }),
    )
    expect(hotspots.map((report) => report.window.selectedCommits)).toEqual([
      ['c11', 'c12'],
      ['c2', 'c3', 'c4'],
    ])

    const propagation = windows.map((window) =>
      evaluateWeightedPropagationCost({
        commits,
        cutoff: 'c12',
        window,
        graphSnapshots: [standardGraph('c4'), standardGraph('c12')],
      }),
    )
    expect(propagation.map((report) => report.algorithmVersion)).toEqual([
      WEIGHTED_PROPAGATION_ALGORITHM_VERSION,
      WEIGHTED_PROPAGATION_ALGORITHM_VERSION,
    ])
    expect(propagation.map((report) => report.window.label)).toEqual([
      'last-2-commits',
      'range:c2..c4',
    ])
    expect(propagation.map((report) => report.effectiveProductionCommitCount)).toEqual([2, 3])
    expect(propagation.every((report) => report.status === 'measured')).toBe(true)
  })
})
