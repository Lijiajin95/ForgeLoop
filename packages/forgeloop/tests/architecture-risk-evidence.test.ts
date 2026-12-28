import { expect, it } from 'vitest'
import { analyzeSemanticMapping } from '../src/domain/architecture-semantic-mapping.js'
import { detectArchitectureRisks } from '../src/domain/architecture-risks.js'
import { riskEvidence } from '../../../scripts/ts/support/architecture-risk-evidence.ts'

const paths = ['a.ts', 'b.ts', 'c.ts']
const files = paths.map((path, i) => ({
  path,
  errors: Array.from({ length: i + 1 }, (_, line) => ({
    name: 'recover',
    line: line + 1,
    concern: 'StorageError',
  })),
  guards: [{ name: 'approve', digest: '9'.repeat(64), line: 2 }],
  actions: [],
  machines: [],
}))
const current = {
  sha: 'b'.repeat(40),
  committedAt: '2026-12-02T00:00:00Z',
  signals: [
    ...files,
    {
      path: 'coordinator.ts',
      errors: [],
      actions: ['start', 'stop', 'retry', 'submit', 'cancel'],
      machines: [{ name: 'run:task.state', branches: 6 }],
      guards: [],
    },
  ],
}
const previous = {
  sha: 'a'.repeat(40),
  committedAt: '2026-12-01T00:00:00Z',
  signals: [
    ...files,
    {
      path: 'coordinator.ts',
      errors: [],
      actions: ['start', 'retry'],
      machines: [{ name: 'run:task.state', branches: 4 }],
      guards: [],
    },
  ],
}
function mapped(status: 'confirmed' | 'draft' = 'confirmed') {
  return analyzeSemanticMapping({
    productionFiles: paths,
    library: [
      {
        id: 'limits',
        status,
        versions: [
          {
            version: 1,
            status,
            blocks: [
              {
                kind: 'rule',
                id: 'may-approve',
                capability: null,
                files: paths.slice(0, 2),
                symbols: [],
                components: [],
              },
              ...paths.map((path, i) => ({
                kind: 'component' as const,
                id: 'unit' + String(i),
                capabilities: ['approve'],
                files: [path],
                rules: [],
              })),
            ],
          },
        ],
      },
    ],
  })
}

it('calculates five candidate kinds using the two actual observations and only the declared scopes', () => {
  const source = riskEvidence(current, previous, mapped().mappings)
  expect(source.errorHandling).toMatchObject([{ concern: 'StorageError', files: paths, sites: 6 }])
  expect(source.duplicatedRules?.[0]?.locations.map((l) => l.file)).toEqual(['a.ts', 'b.ts'])
  const result = detectArchitectureRisks({
    ...source,
    commit: current.sha,
    observedAt: current.committedAt,
  })
  expect(result.findings.map((f) => f.kind).sort()).toEqual([
    'coordinator-absorbing-responsibilities',
    'cross-component-responsibility-spread',
    'duplicated-business-rule',
    'growing-state-machine',
    'scattered-error-handling',
  ])
})
it('leaves missing formal evidence and insufficient history unassessed', () => {
  const source = riskEvidence(current, undefined, mapped('draft').mappings)
  expect(source.duplicatedRules).toBeUndefined()
  expect(source.responsibilitySpreads).toBeUndefined()
  const result = detectArchitectureRisks({
    ...source,
    commit: current.sha,
    observedAt: current.committedAt,
  })
  expect(result.assessments.filter((a) => a.evaluated).map((a) => a.kind)).toEqual([
    'scattered-error-handling',
  ])
})
it('does not compare reverse timestamps or infer duplicated checks from similar but different conditions', () => {
  const signals = current.signals.map((file) => ({
    ...file,
    guards: file.guards.map((guard) => ({ ...guard, digest: file.path })),
  }))
  const source = riskEvidence(
    { ...current, signals },
    { ...previous, committedAt: '2026-12-03T00:00:00Z' },
    mapped().mappings,
  )
  expect(source.stateMachines?.[0]?.observations).toHaveLength(1)
  expect(source.coordinators?.[0]?.observations).toHaveLength(1)
  expect(source.duplicatedRules).toEqual([])
  expect(riskEvidence({ ...current, signals: null }, previous, mapped().mappings)).toEqual({})
})

it('uses the verified first-parent relation for same-second snapshots regardless of SHA order', () => {
  for (const [childSha, parentSha] of [
    ['b'.repeat(40), 'a'.repeat(40)],
    ['a'.repeat(40), 'b'.repeat(40)],
  ] as const) {
    const at = '2026-12-28T01:39:23.000Z'
    const parent = { ...previous, sha: parentSha, committedAt: at }
    const child = { ...current, sha: childSha, parent: parentSha, committedAt: at }
    const source = riskEvidence(child, parent, mapped().mappings)
    expect(source.stateMachines?.[0]?.observations).toMatchObject([
      { commit: parentSha, branchCount: 4, order: 0 },
      { commit: childSha, branchCount: 6, order: 1 },
    ])
    expect(source.coordinators?.[0]?.observations).toMatchObject([
      { commit: parentSha, order: 0 },
      { commit: childSha, order: 1 },
    ])
    const result = detectArchitectureRisks({
      ...source,
      commit: childSha,
      observedAt: at,
    })
    const evaluated = result.assessments.filter((item) => item.evaluated).map((item) => item.kind)
    expect(evaluated).toContain('growing-state-machine')
    expect(evaluated).toContain('coordinator-absorbing-responsibilities')
    expect(result.findings.map((item) => item.kind)).toEqual(
      expect.arrayContaining(['growing-state-machine', 'coordinator-absorbing-responsibilities']),
    )
  }
})

it('keeps unverified same-second previous snapshots out of growth observations', () => {
  const at = '2026-12-28T01:39:23.000Z'
  const source = riskEvidence(
    { ...current, committedAt: at },
    { ...previous, committedAt: at },
    mapped().mappings,
  )
  expect(source.stateMachines?.[0]?.observations).toHaveLength(1)
  expect(source.coordinators?.[0]?.observations).toHaveLength(1)
})

it('prefers the verified first-parent chain when the timestamps run backwards and rejects a repeated SHA', () => {
  const parent = { ...previous, committedAt: '2026-12-03T00:00:00Z' }
  const child = { ...current, parent: previous.sha, committedAt: current.committedAt }
  const ordered = riskEvidence(child, parent, mapped().mappings)
  expect(ordered.stateMachines?.[0]?.observations).toMatchObject([
    { commit: previous.sha, order: 0 },
    { commit: current.sha, order: 1 },
  ])
  expect(ordered.coordinators?.[0]?.observations).toMatchObject([
    { commit: previous.sha, order: 0 },
    { commit: current.sha, order: 1 },
  ])

  const repeated = riskEvidence(
    { ...current, sha: previous.sha, parent: previous.sha, committedAt: previous.committedAt },
    previous,
    mapped().mappings,
  )
  expect(repeated.stateMachines?.[0]?.observations).toHaveLength(1)
  expect(repeated.coordinators?.[0]?.observations).toHaveLength(1)
})
