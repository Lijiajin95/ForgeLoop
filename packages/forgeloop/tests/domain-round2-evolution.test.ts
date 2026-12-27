import { expect, it } from 'vitest'
import {
  evaluateEvolutionWindow,
  evaluateWeightedPropagationCost,
  type EvolutionFileChange,
} from '../src/domain/architecture-evolution.js'

function edit(path: string): EvolutionFileChange {
  return { path, added: 3, removed: 1, status: 'modified' }
}
const a = 'src/a.ts'
const b = 'src/b.ts'
const c = 'src/c.ts'
const z = 'src/z.ts'
const moved: EvolutionFileChange = { path: z, oldPath: a, status: 'renamed', added: 0, removed: 0 }
const commits = [
  { sha: 'base', committedAt: 1000, files: [] },
  { sha: 'one', committedAt: 2000, files: [edit(a), edit(b), edit(c)] },
  { sha: 'two', committedAt: 3000, files: [edit(b), moved, edit(z)] },
  { sha: 'three', committedAt: 4000, files: [edit(b)] },
]
const input = {
  commits,
  cutoff: 'three',
  window: { kind: 'range' as const, from: 'one', to: 'three' },
  layerMap: { [a]: 'api', [b]: 'core' },
}

it('deduplicates repeated edits in a move and reports historical co-changes under the final sorted path', () => {
  const result = evaluateEvolutionWindow(input)
  expect(result.coChanges).toMatchObject([
    {
      left: b,
      right: z,
      leftCommitCount: 3,
      rightCommitCount: 2,
      coChangeCount: 2,
      commitShas: ['one', 'two'],
      leftComponent: 'core',
      rightComponent: 'api',
      crossComponent: true,
      jaccard: 2 / 3,
      conditionalProbabilityLeftGivenRight: 1,
      conditionalProbabilityRightGivenLeft: 2 / 3,
    },
    { left: c, right: z, crossComponent: null, coChangeCount: 1, jaccard: 1 / 2 },
    { left: b, right: c, crossComponent: null, coChangeCount: 1, jaccard: 1 / 3 },
  ])
  expect(
    result.files.map((file) => [file.path, file.coChangeCount, file.crossComponentCoChangeRatio]),
  ).toEqual([
    [b, 3, 1],
    [z, 3, 1],
    [c, 2, null],
  ])
  const costs = evaluateWeightedPropagationCost(input)
  expect(costs.files.map((file) => [file.path, file.normalizedWeight])).toEqual([
    [b, 1 / 2],
    [z, 1 / 3],
    [c, 1 / 6],
  ])
})
it('includes only eligible timestamps up to the cutoff, even when the history is not chronological', () => {
  const history = [commits[0], commits[3], commits[1], commits[2]].filter(
    (item) => item !== undefined,
  )
  const result = evaluateEvolutionWindow({
    ...input,
    commits: history,
    cutoff: 'two',
    window: { kind: 'days', days: 1 },
  })
  expect(result.window).toMatchObject({
    selectedCommits: ['base', 'one', 'two'],
    windowStartAt: '1970-01-01T00:00:01.000Z',
    windowEndAt: '1970-01-01T00:00:03.000Z',
    selectedCommitCount: 3,
  })
  expect(result.denominators.effectiveProductionCommitCount).toBe(2)
})
it('keeps commit context when rejecting missing or identical rename sources', () => {
  const change = (oldPath?: string) => () =>
    evaluateEvolutionWindow({
      ...input,
      window: { kind: 'commits', count: 1 },
      commits: [{ sha: 'three', committedAt: 0, files: [{ ...moved, oldPath }] }],
    })
  expect(change()).toThrow('重命名变更必须提供 oldPath：three src/z.ts')
  expect(change('')).toThrow('重命名变更必须提供 oldPath：three src/z.ts')
  expect(change(z)).toThrow('重命名变更的 oldPath 不能等于 path：three src/z.ts')
})

it('does not count a removed change as a production commit or a co-change', () => {
  const history = commits.slice()
  Reflect.deleteProperty(history, '2')
  const result = evaluateEvolutionWindow({ ...input, commits: history })
  expect(result.window).toMatchObject({ selectedCommits: ['one', 'three'], selectedCommitCount: 2 })
  expect(result.denominators.effectiveProductionCommitCount).toBe(2)
  expect(result.coChanges.every((pair) => !pair.commitShas.includes('two'))).toBe(true)
  expect(result.files.map((file) => file.path)).not.toContain(z)
})
