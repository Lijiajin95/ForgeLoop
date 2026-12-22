import { expect, it } from 'vitest'
import { declaredArchitectureObservations } from '../../../scripts/ts/support/architecture-declared-observations.ts'

const source = 'packages/example/src/'
const nodes = [
  { path: source + 'entry.ts', layer: 'entry', dependsOn: [source + 'lib.ts'] },
  { path: source + 'lib.ts', layer: 'domain', dependsOn: [] },
]

it('measures only architecturally declared weights, components and design-rule partitions', () => {
  const evidence = declaredArchitectureObservations(nodes, {
    revision: 'approved-protocol-v1',
    components: [
      { id: 'shell', files: [nodes[0]?.path], publicFiles: [], capabilities: ['dispatch'] },
      {
        id: 'core',
        files: [nodes[1]?.path],
        publicFiles: [],
        capabilities: ['dispatch', 'validate'],
      },
    ],
    weights: { [source + 'lib.ts']: 2 },
    designModules: [
      { id: 'interface', terminal: false, files: [source + 'lib.ts'] },
      { id: 'clients', terminal: true, files: [source + 'entry.ts'] },
    ],
  })
  expect(evidence.find((row) => row.metric === 'boundary-leaks')?.values).toEqual([
    {
      id: source + 'entry.ts→' + source + 'lib.ts',
      values: { privateUses: 1, approved: 0, classified: 1 },
    },
  ])
  expect(evidence.find((row) => row.metric === 'weighted-propagation')?.values[0]?.values).toEqual({
    weightedImpact: 2,
    unweightedImpact: 1,
  })
  const dl = evidence.find((row) => row.metric === 'decoupling-level')
  expect(dl?.values.map((sample) => sample.values['contribution'])).toEqual([0.25, 0.5])
  expect(
    declaredArchitectureObservations(nodes, {
      revision: 'v1',
      designModules: [{ id: 'incomplete', terminal: true, files: [source + 'lib.ts'] }],
    }),
  ).toEqual([])
})
