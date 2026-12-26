import { expect, it } from 'vitest'
import {
  analyzeSemanticMapping,
  compareTaskImpact,
  parseSemanticMappingBlocks,
} from '../src/domain/architecture-semantic-mapping.js'

const id = 'shipping'
const rule = { kind: 'rule' as const, id: 'tracking' }
const library = [
  {
    id,
    status: 'confirmed' as const,
    versions: [
      { version: 1, status: 'confirmed' as const, blocks: [{ ...rule, files: ['src/parcel'] }] },
    ],
  },
]
it('counts each ordered source pair once per distinct commit, even when the anchor sorts between its partners', () => {
  const commits = [
    { sha: 'c2', files: ['src/status', 'src/parcel', 'src/parcel', 'src/label'] },
    { sha: 'c1', files: ['src/label', 'src/parcel'] },
    { sha: 'c2', files: ['src/status', 'src/parcel'] },
  ]
  const result = analyzeSemanticMapping({
    library,
    commits,
    requirementIds: ['unknown', id, id],
    productionFiles: ['src/label', 'src/parcel', 'src/status'],
  })
  expect(result.requirements.map((req) => req.id)).toEqual([id])
  expect(result.diagnostics).toContain('unknown-requirement:unknown')
  expect(result.mappings.gitHistoryCandidates).toMatchObject([
    { to: { path: 'src/label' }, evidence: ['git-history:co-change:src/parcel@c1,c2'] },
    { to: { path: 'src/status' }, evidence: ['git-history:co-change:src/parcel@c2'] },
  ])
})
it('preserves the rejection reason when confirmation fails for an explicit rule and a component', () => {
  const result = analyzeSemanticMapping({
    library,
    productionFiles: [],
    components: [{ id: 'catalog', files: ['src/catalog'] }],
    mappings: [
      {
        from: rule,
        to: { kind: 'file', path: 'src/other' },
        basis: 'confirmed-formal',
        declaredIn: { entryId: id, version: 9 },
      },
    ],
  })
  expect(result.mappings.unconfirmed.map((record) => record.reason).sort()).toEqual([
    'no-declaration-version',
    'unknown-version',
  ])
  expect(result.mappings.stale).toMatchObject([
    { to: { path: 'src/parcel' }, reason: 'file-missing', suggestedPath: null },
  ])
})
it('excludes unmeasurable tasks from the mean while retaining zero and total deviation', () => {
  const report = compareTaskImpact([
    { taskId: 'none' },
    { taskId: 'empty', actualChangedFiles: [], expectedImpactFiles: [] },
    { taskId: 'exact', actualChangedFiles: ['a'], expectedImpactFiles: ['a'] },
    { taskId: 'other', actualChangedFiles: ['a'], expectedImpactFiles: ['b'] },
  ])
  expect(report).toMatchObject({
    measuredTaskCount: 2,
    missingTaskCount: 2,
    meanDeviation: { value: 0.5, denominator: 2 },
  })
})
it('keeps an empty fenced block as an error and retains the following valid block', () => {
  const fence = '```forgeloop-semantic-mapping'
  const result = parseSemanticMappingBlocks(
    [fence, '```', fence, JSON.stringify({ kind: 'capability', id: 'shipping' }), '```'].join(
      '\r\n',
    ),
  )
  expect(result.errors).toEqual(['block 1: invalid JSON'])
  expect(result.blocks).toMatchObject([{ kind: 'capability', id: 'shipping' }])
})
