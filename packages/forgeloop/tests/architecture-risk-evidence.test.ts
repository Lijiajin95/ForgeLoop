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
