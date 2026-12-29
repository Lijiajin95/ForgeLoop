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

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)
const SHA_C = 'c'.repeat(40)
const AT = '2026-12-28T12:00:00.000Z'
const EARLIER = '2026-12-28T11:00:00.000Z'
const PARENT_ACTIONS = ['start', 'retry', 'stop'] as const
const CHILD_ACTIONS = ['start', 'retry', 'stop', 'pause', 'resume'] as const

function coordinatorSnapshot(input: {
  readonly sha: string
  readonly at: string
  readonly parent?: string | null
  readonly branches: number
  readonly actions: readonly string[]
}) {
  return {
    sha: input.sha,
    committedAt: input.at,
    ...(input.parent === undefined ? {} : { parent: input.parent }),
    signals: [
      ...files,
      {
        path: 'src/coordinator.ts',
        errors: [],
        actions: [...input.actions],
        machines: [{ name: 'run:task.state', branches: input.branches }],
        guards: [],
      },
    ],
  }
}

function growthFindings(result: ReturnType<typeof detectArchitectureRisks>) {
  return result.findings.filter((item) =>
    ['growing-state-machine', 'coordinator-absorbing-responsibilities'].includes(item.kind),
  )
}

function growthInput(
  current: ReturnType<typeof coordinatorSnapshot>,
  previous: ReturnType<typeof coordinatorSnapshot> | undefined,
) {
  const source = riskEvidence(current, previous, mapped().mappings)
  return {
    source,
    result: detectArchitectureRisks({
      ...source,
      commit: current.sha,
      observedAt: current.committedAt,
    }),
  }
}

it('reproduces the synthetic parent-conflict cases: a wrong parent or repeated SHA never forms growth observations', () => {
  const child = coordinatorSnapshot({
    sha: SHA_C,
    at: AT,
    parent: SHA_B,
    branches: 6,
    actions: CHILD_ACTIONS,
  })
  const verifiedParent = coordinatorSnapshot({
    sha: SHA_B,
    at: AT,
    branches: 4,
    actions: PARENT_ACTIONS,
  })
  const verified = growthInput(child, verifiedParent)
  expect(verified.source.stateMachines?.[0]?.observations).toMatchObject([
    { commit: SHA_B, branchCount: 4, order: 0 },
    { commit: SHA_C, branchCount: 6, order: 1 },
  ])
  expect(verified.source.coordinators?.[0]?.observations).toMatchObject([
    { commit: SHA_B, order: 0 },
    { commit: SHA_C, order: 1 },
  ])
  expect(verified.result.findings.map((item) => item.kind)).toEqual(
    expect.arrayContaining(['growing-state-machine', 'coordinator-absorbing-responsibilities']),
  )

  const conflictingParents = [
    coordinatorSnapshot({ sha: SHA_A, at: EARLIER, branches: 4, actions: PARENT_ACTIONS }),
    coordinatorSnapshot({ sha: SHA_A, at: AT, branches: 4, actions: PARENT_ACTIONS }),
    coordinatorSnapshot({ sha: SHA_C, at: EARLIER, branches: 4, actions: PARENT_ACTIONS }),
  ]
  for (const wrong of conflictingParents) {
    const rejected = growthInput(child, wrong)
    expect(rejected.source.stateMachines?.[0]?.observations).toHaveLength(1)
    expect(rejected.source.coordinators?.[0]?.observations).toHaveLength(1)
    expect(growthFindings(rejected.result)).toEqual([])
    expect(
      rejected.result.assessments.find((item) => item.kind === 'growing-state-machine'),
    ).toMatchObject({ evaluated: false, active: null, reason: '没有状态机具备足够的观测点' })
    expect(
      rejected.result.assessments.find(
        (item) => item.kind === 'coordinator-absorbing-responsibilities',
      ),
    ).toMatchObject({ evaluated: false, active: null, reason: '没有协调器具备足够的观测点' })
    expect(rejected.result.exclusions).toEqual(
      expect.arrayContaining([
        {
          kind: 'growing-state-machine',
          object: 'src/coordinator.ts#run:task.state',
          reason: '观测点不足: 1 < 2',
        },
        {
          kind: 'coordinator-absorbing-responsibilities',
          object: 'src/coordinator.ts',
          reason: '观测点不足: 1 < 2',
        },
      ]),
    )
  }
})

it('treats an explicit root commit and a legacy snapshot without parent as different contracts', () => {
  const parent = coordinatorSnapshot({
    sha: SHA_B,
    at: EARLIER,
    branches: 4,
    actions: PARENT_ACTIONS,
  })
  const root = coordinatorSnapshot({
    sha: SHA_C,
    at: AT,
    parent: null,
    branches: 6,
    actions: CHILD_ACTIONS,
  })
  const explicitRoot = growthInput(root, parent)
  expect(explicitRoot.source.stateMachines?.[0]?.observations).toHaveLength(1)
  expect(explicitRoot.source.coordinators?.[0]?.observations).toHaveLength(1)
  expect(growthFindings(explicitRoot.result)).toEqual([])
  expect(
    explicitRoot.result.assessments.find((item) => item.kind === 'growing-state-machine'),
  ).toMatchObject({ evaluated: false, reason: '没有状态机具备足够的观测点' })

  const emptyParent = growthInput({ ...root, parent: '' }, parent)
  expect(emptyParent.source.stateMachines?.[0]?.observations).toHaveLength(1)
  expect(emptyParent.source.coordinators?.[0]?.observations).toHaveLength(1)
  expect(growthFindings(emptyParent.result)).toEqual([])

  const legacy = coordinatorSnapshot({
    sha: SHA_C,
    at: AT,
    branches: 6,
    actions: CHILD_ACTIONS,
  })
  const legacyOrdered = growthInput(legacy, parent)
  expect(legacyOrdered.source.stateMachines?.[0]?.observations).toMatchObject([
    { commit: SHA_B, branchCount: 4 },
    { commit: SHA_C, branchCount: 6 },
  ])
  expect(legacyOrdered.source.stateMachines?.[0]?.observations).toHaveLength(2)
  expect(legacyOrdered.result.findings.map((item) => item.kind)).toEqual(
    expect.arrayContaining(['growing-state-machine', 'coordinator-absorbing-responsibilities']),
  )

  const legacyRepeated = growthInput(legacy, {
    ...parent,
    sha: SHA_C,
  })
  expect(legacyRepeated.source.stateMachines?.[0]?.observations).toHaveLength(1)
  expect(growthFindings(legacyRepeated.result)).toEqual([])
})

it('treats a verified first-parent pair without growth as an evaluated zero, not missing evidence', () => {
  const stableParent = coordinatorSnapshot({
    sha: SHA_B,
    at: AT,
    branches: 6,
    actions: CHILD_ACTIONS,
  })
  const child = coordinatorSnapshot({
    sha: SHA_C,
    at: AT,
    parent: SHA_B,
    branches: 6,
    actions: CHILD_ACTIONS,
  })
  const { source, result } = growthInput(child, stableParent)
  expect(source.stateMachines?.[0]?.observations).toHaveLength(2)
  expect(source.coordinators?.[0]?.observations).toHaveLength(2)
  expect(growthFindings(result)).toEqual([])
  expect(result.assessments.find((item) => item.kind === 'growing-state-machine')).toMatchObject({
    evaluated: true,
    active: 0,
    reason: null,
  })
  expect(
    result.assessments.find((item) => item.kind === 'coordinator-absorbing-responsibilities'),
  ).toMatchObject({ evaluated: true, active: 0, reason: null })
})

it('distinguishes zero matches from missing comparable rule conditions and reports the actual component scope', () => {
  const signals = current.signals.map((f) => ({
    ...f,
    guards: f.guards.map((g) => ({ ...g, digest: f.path })),
  }))
  const source = riskEvidence({ ...current, signals }, previous, mapped().mappings)
  expect(source.duplicatedRules).toEqual([])
  expect(source.semanticScope).toEqual({
    rules: [{ id: 'may-approve', files: ['a.ts', 'b.ts'], conditions: 2 }],
    capabilities: [{ id: 'approve', components: ['unit0', 'unit1', 'unit2'], files: paths }],
  })
  const partial = signals.map((f) => (f.path === 'b.ts' ? { ...f, guards: [] } : f))
  const uncovered = riskEvidence({ ...current, signals: partial }, previous, mapped().mappings)
  expect(uncovered.duplicatedRules).toBeUndefined()
  expect(uncovered.semanticScope?.rules).toEqual([])
  expect(riskEvidence(current, previous, mapped('draft').mappings).semanticScope).toEqual({
    rules: [],
    capabilities: [],
  })
})
