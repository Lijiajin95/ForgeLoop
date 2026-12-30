import { describe, expect, it } from 'vitest'
import {
  analyzeSemanticMapping,
  type MappingDeclaration,
  type SemanticRef,
} from '../src/domain/architecture-semantic-mapping.js'

const library = [
  { id: 'checkout', status: 'confirmed', versions: [{ version: 1, status: 'confirmed' }] },
] as const
const declaredIn = { entryId: 'checkout', version: 1 }
const rule = { kind: 'rule', id: 'discount' } as const
const target = { kind: 'file', path: 'src/discount.ts' } as const
function formal(from: SemanticRef, to: SemanticRef): MappingDeclaration {
  return { from, to, basis: 'confirmed-formal', declaredIn }
}

describe('semantic mapping with distributed or incomplete evidence', () => {
  it('infers the production set from both sides of references and changes, excluding tests', () => {
    const report = analyzeSemanticMapping({
      library,
      components: [
        { id: 'checkout', files: ['src/component.ts'], declaredIn },
        { id: 'checkout', files: ['src/view.ts'], declaredIn },
      ],
      mappings: [formal({ kind: 'file', path: 'src/entry.ts' }, rule)],
      sourceReferences: [{ path: 'src/start.ts', targetPath: 'src/plugin.ts' }],
      renames: [{ from: 'src/old.ts', to: 'src/new.ts' }],
      tasks: [
        {
          taskId: 'observed',
          actualChangedFiles: ['src/actual.ts', 'tests/api.test.ts'],
          expectedImpactFiles: ['src/expected.ts'],
        },
        { taskId: 'unknown' },
      ],
    })
    expect(report.productionFiles).toEqual([
      'src/actual.ts',
      'src/component.ts',
      'src/entry.ts',
      'src/expected.ts',
      'src/new.ts',
      'src/old.ts',
      'src/plugin.ts',
      'src/start.ts',
      'src/view.ts',
    ])
    expect(report.formal.components).toMatchObject([{ componentId: 'checkout', fileCount: 2 }])
    expect(report.taskImpact).toMatchObject({
      measuredTaskCount: 1,
      missingTaskCount: 1,
      meanDeviation: { value: 1 },
    })
  })

  it('keeps separate rejection reasons for previous and unconfirmed versions while merging duplicate notes', () => {
    const mapping = formal(rule, target)
    const draft = { ...mapping, declaredIn: { entryId: 'draft', version: 1 } }
    const report = analyzeSemanticMapping({
      library: [
        {
          id: 'checkout',
          status: 'confirmed',
          versions: [
            { version: 1, status: 'confirmed' },
            { version: 2, status: 'confirmed' },
          ],
        },
        {
          id: 'draft',
          status: 'draft',
          versions: [
            { version: 1, status: 'draft' },
            { version: 2, status: 'draft' },
          ],
        },
        { id: 'empty', status: 'draft', versions: [] },
      ],
      mappings: [
        mapping,
        { ...mapping, basis: 'rule-declared' },
        { ...draft, evidence: ['note B'], requirementIds: ['req-b'] },
        { ...draft, evidence: ['note A'], requirementIds: ['req-a'] },
      ],
      requirementIds: ['empty', 'unknown'],
    })
    expect(report.diagnostics).toContain('unknown-requirement:unknown')
    expect(report.requirements).toMatchObject([
      { id: 'empty', effectiveVersion: null, confirmed: false },
    ])
    expect(report.mappings.unconfirmed).toMatchObject([
      {
        declaredCategory: 'confirmed-formal',
        reason: 'no-confirmed-version',
        requirementIds: ['req-a', 'req-b'],
      },
      { declaredCategory: 'confirmed-formal', reason: 'superseded-version' },
      { declaredCategory: 'rule-declared', reason: 'superseded-version' },
    ])
    expect(report.mappings.unconfirmed[0]?.evidence).toEqual(
      expect.arrayContaining(['manual:note A', 'manual:note B']),
    )
    expect(report.counts.formal).toBe(0)
  })

  it('uses the first valid rename for stale mappings and preserves the original target', () => {
    const old = target.path
    const report = analyzeSemanticMapping({
      library,
      mappings: [formal(rule, target)],
      productionFiles: ['src/sales.ts', 'src/total.ts'],
      renames: [
        { from: old, to: '' },
        { from: old, to: old },
        { from: old, to: 'src/sales.ts' },
        { from: old, to: 'src/total.ts' },
      ],
    })
    expect(report.mappings.stale).toMatchObject([
      { to: target, reason: 'renamed', suggestedPath: 'src/sales.ts' },
    ])
    expect(report.counts.formal).toBe(0)
  })

  it('keeps empty capabilities out of the mean and does not fabricate rule coverage from a file mapping', () => {
    const report = analyzeSemanticMapping({
      library: [
        {
          id: 'checkout',
          status: 'confirmed',
          versions: [
            { version: 1, status: 'confirmed', blocks: [{ kind: 'capability', id: 'pending' }] },
          ],
        },
      ],
      mappings: [
        { ...formal({ kind: 'capability', id: 'applied' }, target), requirementIds: ['other'] },
      ],
      tests: [{ testPath: 'tests/discount.test.ts' }],
    })
    expect(report.formal.capabilities).toMatchObject([
      { capabilityId: 'applied', productionFileCount: 1, cohesion: null },
      { capabilityId: 'pending', productionFileCount: 0, cohesion: null },
    ])
    expect(report.formal.summary.capabilitySemanticCohesion).toMatchObject({
      denominator: null,
      value: null,
      reason: 'no-comparable-rule-files',
    })
    expect(report.formal.summary.ruleTestCoverageRatio).toMatchObject({
      state: 'missing',
      reason: 'no-rules',
      value: null,
    })
    expect(report.formal.summary.requirementsWithoutImplementationReferenceRatio.value).toBe(1)
  })

  it('does not turn semantic links with no file evidence into implementation locations', () => {
    const component = { kind: 'component', id: 'ui' } as const
    const capability = { kind: 'capability', id: 'purchase' } as const
    const requirement = { kind: 'requirement', id: 'checkout' } as const
    const report = analyzeSemanticMapping({
      library: [
        {
          id: 'checkout',
          status: 'confirmed',
          versions: [{ version: 1, status: 'confirmed', blocks: [rule] }],
        },
      ],
      mappings: [
        formal(rule, component),
        formal(rule, requirement),
        formal(component, requirement),
        formal(capability, requirement),
      ],
    })
    expect(report.gaps.rulesWithoutImplementation).toEqual(['discount'])
    expect(report.formal.rules).toMatchObject([
      { ruleId: 'discount', componentCount: 1, locationCount: 0 },
    ])
    expect(report.productionFiles).toEqual([])
  })
})

describe('semantic mapping evidence attribution', () => {
  it('merges supporting references while ignoring self references, external files, unrelated symbols and commits with no SHA', () => {
    const symbol = { kind: 'symbol', path: target.path, symbol: 'compute' } as const
    const api = 'src/api.ts'
    const other = 'src/other.ts'
    const report = analyzeSemanticMapping({
      library,
      productionFiles: [target.path, api, other],
      mappings: [formal(rule, symbol), formal(target, { kind: 'file', path: other })],
      commits: [{ sha: '', files: [target.path, other] }],
      sourceReferences: [
        { path: target.path, symbol: 'compute', targetPath: api, kind: 'call' },
        { path: api, targetPath: target.path, targetSymbol: 'compute', kind: 'import' },
        { path: other, targetPath: target.path, targetSymbol: 'estimate' },
        { path: target.path, symbol: 'compute', targetPath: target.path },
        { path: target.path, symbol: 'compute', targetPath: 'tests/discount.test.ts' },
        { path: other, targetPath: api },
      ],
    })
    expect(report.mappings.gitHistoryCandidates).toEqual([])
    expect(report.mappings.sourceInferenceCandidates).toMatchObject([
      {
        from: rule,
        to: { kind: 'file', path: api },
        evidence: [
          'source-inference:src/discount.ts->src/api.ts#compute:call',
          'source-inference:src/discount.ts->src/api.ts#compute:import',
        ],
      },
    ])
    expect(report.gaps.unmappedProductionFiles).toContain(api)
  })

  it('deduplicates repeated test evidence by relation without losing distinct coverage routes', () => {
    const report = analyzeSemanticMapping({
      library,
      mappings: [formal(rule, target)],
      tests: [
        {
          testPath: 'tests/discount.test.ts',
          status: 'passed',
          covers: [target, rule, target, rule, { kind: 'rule', id: 'removed' }],
        },
      ],
    })
    expect(report.mappings.testCoverage).toEqual([
      { testPath: 'tests/discount.test.ts', ruleId: 'discount', via: 'direct', status: 'passed' },
      { testPath: 'tests/discount.test.ts', ruleId: 'discount', via: 'file', status: 'passed' },
    ])
    expect(report.formal.summary.ruleTestCoverageRatio).toMatchObject({
      numerator: 1,
      denominator: 1,
      value: 1,
    })
  })
})

it('separates missing ownership and storage-only files from measured zero and mixed rule overlap', () => {
  const cap = { kind: 'capability', id: 'cart' } as const
  const other = { kind: 'rule', id: 'unrelated' } as const
  const shared = { kind: 'file', path: 'src/shared.ts' } as const
  const store = { kind: 'file', path: 'src/store.ts' } as const
  const facts = [formal(cap, rule), formal(cap, shared), formal(cap, store)]
  const evaluate = (extra: MappingDeclaration[]) =>
    analyzeSemanticMapping({
      library,
      productionFiles: [shared.path, store.path, target.path],
      mappings: [...facts, ...extra],
    }).formal
  expect(evaluate([]).capabilities[0]).toMatchObject({ cohesion: null, comparableFileCount: 0 })
  expect(evaluate([formal(other, shared)]).summary.capabilitySemanticCohesion).toMatchObject({
    state: 'measured',
    value: 0,
    denominator: 1,
  })
  expect(
    evaluate([formal(other, shared), formal(rule, shared), formal(rule, target)]).capabilities[0],
  ).toMatchObject({
    ruleIds: ['discount'],
    productionFileCount: 3,
    comparableFileCount: 2,
    cohesion: 0.75,
  })
})
