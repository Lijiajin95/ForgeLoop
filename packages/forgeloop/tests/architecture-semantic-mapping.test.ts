import { describe, expect, it } from 'vitest'
import {
  analyzeSemanticMapping,
  compareTaskImpact,
  parseSemanticMappingBlocks,
  SEMANTIC_MAPPING_ALGORITHM_VERSION,
  type CommitEvidence,
  type ComponentDeclaration,
  type LibraryEntrySnapshot,
  type MappingDeclaration,
  type SemanticMappingInput,
  type SemanticMappingBlock,
  type SemanticRef,
  type SourceReference,
  type SymbolReference,
  type TestEvidence,
} from '../src/domain/architecture-semantic-mapping.js'

function ruleRef(id: string): SemanticRef {
  return { kind: 'rule', id }
}

function fileRef(path: string): SemanticRef {
  return { kind: 'file', path }
}

interface RuleOptions {
  readonly capability?: string
  readonly files?: readonly string[]
  readonly symbols?: readonly SymbolReference[]
  readonly components?: readonly string[]
}

function ruleBlock(id: string, options: RuleOptions = {}): SemanticMappingBlock {
  return {
    kind: 'rule',
    id,
    capability: options.capability ?? null,
    files: options.files ?? [],
    symbols: options.symbols ?? [],
    components: options.components ?? [],
  }
}

function componentBlock(
  id: string,
  files: readonly string[],
  capabilities: readonly string[] = [],
  rules: readonly string[] = [],
): SemanticMappingBlock {
  return { kind: 'component', id, files, capabilities, rules }
}

function confirmedEntry(id: string, blocks: readonly SemanticMappingBlock[]): LibraryEntrySnapshot {
  return { id, status: 'confirmed', versions: [{ version: 1, status: 'confirmed', blocks }] }
}

function draftEntry(id: string, blocks: readonly SemanticMappingBlock[]): LibraryEntrySnapshot {
  return { id, status: 'draft', versions: [{ version: 1, status: 'draft', blocks }] }
}

const CHECKOUT_LIBRARY: readonly LibraryEntrySnapshot[] = [
  confirmedEntry('cap.checkout', [
    { kind: 'capability', id: 'cap.checkout', goal: 'goal.sales' },
    ruleBlock('rule.tax', {
      capability: 'cap.checkout',
      files: ['src/tax.ts', 'src/tax-calc.ts'],
      symbols: [{ path: 'src/tax.ts', symbol: 'computeTax' }],
      components: ['comp.pricing'],
    }),
    ruleBlock('rule.receipt', { capability: 'cap.checkout', files: ['src/receipt.ts'] }),
  ]),
  confirmedEntry('arch.pricing', [
    componentBlock(
      'comp.pricing',
      ['src/tax.ts', 'src/tax-calc.ts', 'src/receipt.ts'],
      ['cap.checkout'],
    ),
  ]),
  confirmedEntry('rule.audit', [
    ruleBlock('rule.audit', { capability: 'cap.audit', files: ['src/audit.ts'] }),
  ]),
  draftEntry('rule.pending', [ruleBlock('rule.pending', { files: ['src/pending.ts'] })]),
]

const CHECKOUT_FILES: readonly string[] = [
  'src/unmapped.ts',
  'src/pending.ts',
  'src/audit.ts',
  'src/receipt.ts',
  'src/tax-calc.ts',
  'src/tax.ts',
]

const CHECKOUT_TESTS: readonly TestEvidence[] = [
  {
    testPath: 'tests/tax.test.ts',
    status: 'passed',
    covers: [{ kind: 'file', path: 'src/tax.ts' }],
  },
  {
    testPath: 'tests/receipt.test.ts',
    status: 'skipped',
    covers: [{ kind: 'rule', id: 'rule.receipt' }],
  },
]

const CHECKOUT_REQUIREMENTS: readonly string[] = [
  'cap.checkout',
  'arch.pricing',
  'rule.audit',
  'rule.pending',
]

function checkoutAnalysis() {
  return analyzeSemanticMapping({
    library: CHECKOUT_LIBRARY,
    productionFiles: CHECKOUT_FILES,
    tests: CHECKOUT_TESTS,
    requirementIds: CHECKOUT_REQUIREMENTS,
  })
}

describe('semantic mapping: confirmed formal mappings', () => {
  it('exposes a versioned algorithm name', () => {
    expect(SEMANTIC_MAPPING_ALGORITHM_VERSION).toBe('semantic-mapping-v3')
  })

  it('parses fenced semantic mapping blocks and reports malformed blocks', () => {
    const body = [
      '# 条目正文',
      '```forgeloop-semantic-mapping',
      JSON.stringify({
        kind: 'rule',
        id: 'rule.body',
        capability: 'cap.body',
        files: ['src/body.ts'],
      }),
      '```',
      '```forgeloop-semantic-mapping',
      JSON.stringify([
        { kind: 'capability', id: 'cap.body' },
        { kind: 'component', id: 'comp.body', files: ['src/body.ts'] },
      ]),
      '```',
      '```forgeloop-semantic-mapping',
      '{ not json',
      '```',
      '```forgeloop-semantic-mapping',
      JSON.stringify({ kind: 'rule' }),
      '```',
    ].join('\n')
    const parsed = parseSemanticMappingBlocks(body)
    expect(parsed.blocks.map((block) => block.kind)).toEqual(['rule', 'capability', 'component'])
    expect(parsed.errors).toEqual([
      'block 3: invalid JSON',
      'block 4: invalid semantic mapping block',
    ])
  })

  it('builds confirmed formal mappings from library body blocks', () => {
    const body = [
      '```forgeloop-semantic-mapping',
      JSON.stringify({ kind: 'rule', id: 'rule.body', files: ['src/body.ts'] }),
      '```',
    ].join('\n')
    const analysis = analyzeSemanticMapping({
      library: [
        {
          id: 'body.entry',
          status: 'confirmed',
          versions: [{ version: 1, status: 'confirmed', body }],
        },
      ],
      productionFiles: ['src/body.ts'],
    })
    expect(analysis.mappings.ruleDeclared).toHaveLength(1)
    expect(analysis.mappings.ruleDeclared[0]).toMatchObject({
      id: 'rule:rule.body->file:src/body.ts',
      category: 'rule-declared',
      requirementIds: ['body.entry'],
      declaredIn: { entryId: 'body.entry', version: 1 },
    })
    expect(analysis.mappings.ruleDeclared[0]?.evidence).toEqual(['library:body.entry@1'])
    expect(analysis.counts.ruleDeclared).toBe(1)
  })

  it('computes hand-computed capability, component, rule and file metrics', () => {
    const analysis = checkoutAnalysis()
    expect(analysis.formal.capabilities).toEqual([
      {
        capabilityId: 'cap.audit',
        ruleIds: ['rule.audit'],
        comparableFileCount: 1,
        componentCount: 0,
        productionFileCount: 1,
        ruleCount: 1,
        cohesion: 1,
      },
      {
        capabilityId: 'cap.checkout',
        ruleIds: ['rule.receipt', 'rule.tax'],
        comparableFileCount: 3,
        componentCount: 1,
        productionFileCount: 3,
        ruleCount: 2,
        cohesion: 1,
      },
    ])
    expect(analysis.formal.components).toEqual([
      { componentId: 'comp.pricing', capabilityCount: 1, ruleCount: 2, fileCount: 3 },
    ])
    expect(analysis.formal.rules).toEqual([
      { ruleId: 'rule.audit', locationCount: 1, fileCount: 1, componentCount: 0, tested: false },
      { ruleId: 'rule.receipt', locationCount: 1, fileCount: 1, componentCount: 1, tested: false },
      { ruleId: 'rule.tax', locationCount: 4, fileCount: 3, componentCount: 1, tested: true },
    ])
    expect(analysis.formal.files).toEqual([
      { path: 'src/audit.ts', ruleCount: 1 },
      { path: 'src/pending.ts', ruleCount: 0 },
      { path: 'src/receipt.ts', ruleCount: 2 },
      { path: 'src/tax-calc.ts', ruleCount: 1 },
      { path: 'src/tax.ts', ruleCount: 1 },
      { path: 'src/unmapped.ts', ruleCount: 0 },
    ])
  })

  it('computes hand-computed summary ratios, gaps, counts and requirement references', () => {
    const analysis = checkoutAnalysis()
    const summary = analysis.formal.summary
    expect(summary.componentsPerCapability).toMatchObject({
      value: 0.5,
      numerator: 1,
      denominator: 2,
    })
    expect(summary.productionFilesPerCapability).toMatchObject({
      value: 2,
      numerator: 4,
      denominator: 2,
    })
    expect(summary.capabilitiesPerComponent).toMatchObject({
      value: 1,
      numerator: 1,
      denominator: 1,
    })
    expect(summary.implementationLocationsPerRule).toMatchObject({
      value: 2,
      numerator: 6,
      denominator: 3,
    })
    expect(summary.rulesPerFile).toMatchObject({ value: 5 / 6, numerator: 5, denominator: 6 })
    expect(summary.capabilitySemanticCohesion).toMatchObject({
      value: 1,
      numerator: 2,
      denominator: 2,
    })
    expect(summary.responsibilityConcentration).toMatchObject({ value: 1, state: 'measured' })
    expect(summary.responsibilitySpread).toMatchObject({ value: 1, numerator: 2, denominator: 2 })
    expect(summary.unmappedProductionFileRatio).toMatchObject({
      value: 1 / 3,
      numerator: 2,
      denominator: 6,
    })
    expect(summary.requirementsWithoutImplementationReferenceRatio).toMatchObject({
      value: 0.25,
      numerator: 1,
      denominator: 4,
    })
    expect(summary.ruleTestCoverageRatio).toMatchObject({
      value: 1 / 3,
      numerator: 1,
      denominator: 3,
    })
    expect(analysis.counts).toEqual({
      confirmedFormal: 4,
      ruleDeclared: 9,
      gitHistoryCandidates: 0,
      sourceInferenceCandidates: 0,
      stale: 0,
      unconfirmed: 1,
      testCoverage: 2,
      formal: 13,
      candidates: 0,
    })
    expect(analysis.gaps).toEqual({
      requirementsWithoutImplementationReference: ['rule.pending'],
      rulesWithoutTestCoverage: ['rule.audit', 'rule.receipt'],
      rulesWithoutImplementation: [],
      staleMappingIds: [],
      unconfirmedMappingIds: ['rule:rule.pending->file:src/pending.ts'],
      unmappedProductionFiles: ['src/pending.ts', 'src/unmapped.ts'],
    })
    expect(analysis.unmappedFiles).toEqual([
      { path: 'src/pending.ts', coveredByCandidate: false },
      { path: 'src/unmapped.ts', coveredByCandidate: false },
    ])
    expect(
      analysis.requirements.map((item) => [item.id, item.implementationReferenceCount]),
    ).toEqual([
      ['arch.pricing', 3],
      ['cap.checkout', 4],
      ['rule.audit', 1],
      ['rule.pending', 0],
    ])
    expect(analysis.requirements.map((item) => item.effectiveVersion)).toEqual([1, 1, 1, null])
    expect(analysis.exploratory.candidateMappingsIncluded).toBe(0)
    expect(analysis.exploratory.summary).toEqual(analysis.formal.summary)
  })
})

describe('semantic mapping: candidates, stale and unconfirmed mappings', () => {
  it('keeps git-history and source-inference candidates separate from formal conclusions', () => {
    const base = {
      library: [confirmedEntry('r1', [ruleBlock('rule.one', { files: ['src/a.ts'] })])],
      productionFiles: ['src/a.ts', 'src/b.ts', 'src/c.ts'],
    }
    const withCandidates = analyzeSemanticMapping({
      ...base,
      commits: [
        { sha: 'c1', files: ['src/a.ts', 'src/b.ts'] },
        { sha: 'c2', files: ['src/a.ts', 'src/b.ts'] },
        { sha: 'c3', files: ['src/a.ts', 'src/c.ts'] },
      ],
      sourceReferences: [{ path: 'src/a.ts', targetPath: 'src/c.ts', kind: 'import' }],
    })
    const withoutCandidates = analyzeSemanticMapping(base)
    expect(withCandidates.formal).toEqual(withoutCandidates.formal)
    expect(withCandidates.mappings.confirmedFormal).toEqual([])
    expect(withCandidates.mappings.ruleDeclared.map((item) => item.id)).toEqual([
      'rule:rule.one->file:src/a.ts',
    ])
    expect(withCandidates.mappings.gitHistoryCandidates.map((item) => item.id)).toEqual([
      'rule:rule.one->file:src/b.ts',
      'rule:rule.one->file:src/c.ts',
    ])
    expect(withCandidates.mappings.gitHistoryCandidates.map((item) => item.evidence)).toEqual([
      ['git-history:co-change:src/a.ts@c1,c2'],
      ['git-history:co-change:src/a.ts@c3'],
    ])
    expect(withCandidates.mappings.sourceInferenceCandidates.map((item) => item.id)).toEqual([
      'rule:rule.one->file:src/c.ts',
    ])
    expect(withCandidates.mappings.sourceInferenceCandidates[0]?.evidence).toEqual([
      'source-inference:src/a.ts->src/c.ts:import',
    ])
    expect(withCandidates.counts).toMatchObject({
      formal: 1,
      candidates: 3,
      gitHistoryCandidates: 2,
      sourceInferenceCandidates: 1,
    })
    expect(withCandidates.formal.summary.unmappedProductionFileRatio).toMatchObject({
      value: 2 / 3,
      numerator: 2,
      denominator: 3,
    })
    expect(withCandidates.exploratory.candidateMappingsIncluded).toBe(3)
    expect(withCandidates.exploratory.summary.unmappedProductionFileRatio).toMatchObject({
      value: 0,
      numerator: 0,
      denominator: 3,
    })
    expect(withCandidates.exploratory.summary.rulesPerFile).toMatchObject({ value: 1 })
    expect(withCandidates.exploratory.summary.implementationLocationsPerRule).toMatchObject({
      value: 3,
    })
    expect(withCandidates.formal.summary.rulesPerFile).toMatchObject({ value: 1 / 3 })
  })

  it('marks a confirmed mapping stale after a file rename and keeps the renamed file unmapped', () => {
    const analysis = analyzeSemanticMapping({
      library: [
        confirmedEntry('r1', [
          ruleBlock('rule.move', { files: ['src/old.ts'] }),
          ruleBlock('rule.gone', { files: ['src/gone.ts'] }),
          ruleBlock('rule.keep', { files: ['src/other.ts'] }),
        ]),
      ],
      productionFiles: ['src/new.ts', 'src/other.ts'],
      renames: [{ from: 'src/old.ts', to: 'src/new.ts' }],
      requirementIds: ['r1'],
    })
    expect(
      analysis.mappings.stale.map((item) => [item.id, item.reason, item.suggestedPath]),
    ).toEqual([
      ['rule:rule.gone->file:src/gone.ts', 'file-missing', null],
      ['rule:rule.move->file:src/old.ts', 'renamed', 'src/new.ts'],
    ])
    expect(analysis.mappings.ruleDeclared.map((item) => item.id)).toEqual([
      'rule:rule.keep->file:src/other.ts',
    ])
    expect(analysis.counts).toMatchObject({ formal: 1, stale: 2, ruleDeclared: 1 })
    expect(analysis.formal.summary.unmappedProductionFileRatio).toMatchObject({
      value: 0.5,
      numerator: 1,
      denominator: 2,
    })
    expect(analysis.unmappedFiles).toEqual([{ path: 'src/new.ts', coveredByCandidate: false }])
    expect(analysis.gaps.staleMappingIds).toEqual([
      'rule:rule.gone->file:src/gone.ts',
      'rule:rule.move->file:src/old.ts',
    ])
    expect(analysis.gaps.rulesWithoutImplementation).toEqual(['rule.gone', 'rule.move'])
    expect(analysis.requirements[0]?.hasImplementationReference).toBe(true)
  })

  it('treats draft versions and unconfirmed declarations as unconfirmed mappings', () => {
    const analysis = analyzeSemanticMapping({
      library: [
        {
          id: 'r1',
          status: 'confirmed',
          versions: [
            {
              version: 1,
              status: 'confirmed',
              blocks: [ruleBlock('rule.old', { files: ['src/a.ts'] })],
            },
            {
              version: 2,
              status: 'draft',
              blocks: [
                ruleBlock('rule.old', { files: ['src/c.ts'] }),
                ruleBlock('rule.new', { files: ['src/b.ts'] }),
              ],
            },
          ],
        },
        draftEntry('r2', [ruleBlock('rule.draft', { files: ['src/d.ts'] })]),
      ],
      productionFiles: ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts', 'src/x.ts', 'src/y.ts'],
      mappings: [
        {
          from: ruleRef('rule.x'),
          to: fileRef('src/x.ts'),
          basis: 'confirmed-formal',
          declaredIn: { entryId: 'r1', version: 2 },
        },
        {
          from: ruleRef('rule.y'),
          to: fileRef('src/y.ts'),
          basis: 'confirmed-formal',
        },
      ],
      requirementIds: ['r1', 'r2'],
    })
    expect(analysis.mappings.ruleDeclared.map((item) => item.id)).toEqual([
      'rule:rule.old->file:src/a.ts',
    ])
    expect(analysis.mappings.unconfirmed.map((item) => [item.id, item.reason])).toEqual([
      ['rule:rule.draft->file:src/d.ts', 'draft-version'],
      ['rule:rule.new->file:src/b.ts', 'draft-version'],
      ['rule:rule.old->file:src/c.ts', 'draft-version'],
      ['rule:rule.x->file:src/x.ts', 'draft-version'],
      ['rule:rule.y->file:src/y.ts', 'no-declaration-version'],
    ])
    expect(analysis.counts).toMatchObject({ formal: 1, unconfirmed: 5, stale: 0 })
    expect(analysis.requirements).toEqual([
      {
        id: 'r1',
        status: 'confirmed',
        effectiveVersion: 1,
        confirmed: true,
        implementationReferenceCount: 1,
        hasImplementationReference: true,
      },
      {
        id: 'r2',
        status: 'draft',
        effectiveVersion: null,
        confirmed: false,
        implementationReferenceCount: 0,
        hasImplementationReference: false,
      },
    ])
  })

  it('classifies explicit component and mapping declarations through the confirmation lookup', () => {
    const components: readonly ComponentDeclaration[] = [
      {
        id: 'comp.explicit',
        files: ['src/x.ts'],
        capabilities: ['cap.x'],
        rules: ['rule.x'],
        declaredIn: { entryId: 'arch', version: 1 },
      },
      { id: 'comp.unconfirmed', files: ['src/y.ts'] },
    ]
    const mappings: readonly MappingDeclaration[] = [
      {
        from: ruleRef('rule.x'),
        to: fileRef('src/x.ts'),
        basis: 'confirmed-formal',
        declaredIn: { entryId: 'arch', version: 1 },
      },
      {
        from: ruleRef('rule.y'),
        to: fileRef('src/y.ts'),
        basis: 'confirmed-formal',
        declaredIn: { entryId: 'arch', version: 9 },
      },
      {
        from: ruleRef('rule.z'),
        to: fileRef('src/z.ts'),
        basis: 'rule-declared',
        declaredIn: { entryId: 'missing', version: 1 },
      },
    ]
    const analysis = analyzeSemanticMapping({
      library: [confirmedEntry('arch', [])],
      components,
      mappings,
      productionFiles: ['src/x.ts', 'src/y.ts', 'src/z.ts'],
    })
    expect(analysis.mappings.confirmedFormal.map((item) => item.id)).toEqual([
      'component:comp.explicit->capability:cap.x',
      'component:comp.explicit->file:src/x.ts',
      'component:comp.explicit->rule:rule.x',
      'rule:rule.x->file:src/x.ts',
    ])
    expect(analysis.mappings.unconfirmed.map((item) => [item.id, item.reason])).toEqual([
      ['component:comp.unconfirmed->file:src/y.ts', 'no-declaration-version'],
      ['rule:rule.y->file:src/y.ts', 'unknown-version'],
      ['rule:rule.z->file:src/z.ts', 'unknown-entry'],
    ])
    expect(analysis.counts).toMatchObject({ confirmedFormal: 4, ruleDeclared: 0, unconfirmed: 3 })
  })

  it('deduplicates declarations from multiple entries and merges requirement attribution', () => {
    const analysis = analyzeSemanticMapping({
      library: [
        confirmedEntry('req.b', [ruleBlock('rule.shared', { files: ['src/s.ts'] })]),
        confirmedEntry('req.a', [ruleBlock('rule.shared', { files: ['src/s.ts'] })]),
      ],
      productionFiles: ['src/s.ts'],
      requirementIds: ['req.a', 'req.b'],
    })
    expect(analysis.mappings.ruleDeclared).toHaveLength(1)
    expect(analysis.mappings.ruleDeclared[0]).toMatchObject({
      id: 'rule:rule.shared->file:src/s.ts',
      requirementIds: ['req.a', 'req.b'],
      declaredIn: { entryId: 'req.a', version: 1 },
    })
    expect(analysis.mappings.ruleDeclared[0]?.evidence).toEqual([
      'library:req.a@1',
      'library:req.b@1',
    ])
    expect(
      analysis.requirements.map((item) => [item.id, item.implementationReferenceCount]),
    ).toEqual([
      ['req.a', 1],
      ['req.b', 1],
    ])
    expect(analysis.formal.summary.requirementsWithoutImplementationReferenceRatio).toMatchObject({
      value: 0,
      numerator: 0,
      denominator: 2,
    })
  })
})

describe('semantic mapping: missing evidence and requirement isolation', () => {
  it('reports missing rather than zero when evidence is absent', () => {
    const empty = analyzeSemanticMapping({})
    expect(empty.formal.summary.componentsPerCapability).toMatchObject({
      value: null,
      state: 'missing',
      reason: 'no-applicable-samples',
    })
    expect(empty.formal.summary.unmappedProductionFileRatio).toMatchObject({
      value: null,
      state: 'missing',
      reason: 'no-production-files',
    })
    expect(empty.formal.summary.requirementsWithoutImplementationReferenceRatio).toMatchObject({
      value: null,
      state: 'missing',
      reason: 'no-requirements',
    })
    expect(empty.formal.summary.ruleTestCoverageRatio).toMatchObject({
      value: null,
      state: 'missing',
      reason: 'no-test-evidence',
    })
    expect(empty.formal.summary.responsibilityConcentration).toMatchObject({
      value: null,
      state: 'missing',
      reason: 'no-rule-component-attribution',
    })
    expect(empty.taskImpact.meanDeviation).toMatchObject({ value: null, state: 'missing' })
    expect(empty.counts.formal).toBe(0)
  })

  it('keeps missing test, attribution and production evidence distinct from measured zero', () => {
    const analysis = analyzeSemanticMapping({
      library: [confirmedEntry('r1', [])],
      productionFiles: ['src/a.ts', 'src/b.ts'],
      mappings: [
        {
          from: ruleRef('rule.one'),
          to: fileRef('src/a.ts'),
          basis: 'confirmed-formal',
          declaredIn: { entryId: 'r1', version: 1 },
          requirementIds: [],
        },
      ],
      requirementIds: ['r1'],
      tests: [{ testPath: 'tests/empty.test.ts', status: 'passed', covers: [] }],
    })
    expect(analysis.formal.summary.ruleTestCoverageRatio).toMatchObject({
      value: 0,
      numerator: 0,
      denominator: 1,
      state: 'measured',
    })
    expect(analysis.formal.summary.requirementsWithoutImplementationReferenceRatio).toMatchObject({
      value: null,
      state: 'missing',
      reason: 'no-requirement-attribution-evidence',
    })
    expect(analysis.formal.summary.unmappedProductionFileRatio).toMatchObject({
      value: 0.5,
      state: 'measured',
    })
    const noFiles = analyzeSemanticMapping({
      library: [confirmedEntry('r1', [ruleBlock('rule.one', { files: ['src/a.ts'] })])],
      productionFiles: [],
      mappings: [
        {
          from: ruleRef('rule.one'),
          to: fileRef('src/a.ts'),
          basis: 'confirmed-formal',
          declaredIn: { entryId: 'r1', version: 1 },
        },
      ],
    })
    expect(noFiles.formal.summary.unmappedProductionFileRatio).toMatchObject({
      value: null,
      state: 'missing',
      reason: 'no-production-files',
    })
  })

  it('isolates requirements that share a capability', () => {
    const analysis = analyzeSemanticMapping({
      library: [
        confirmedEntry('req.a', [
          { kind: 'capability', id: 'cap.shared' },
          ruleBlock('rule.a', { capability: 'cap.shared', files: ['src/a.ts'] }),
        ]),
        confirmedEntry('req.b', [ruleBlock('rule.b', { capability: 'cap.shared' })]),
      ],
      productionFiles: ['src/a.ts'],
      requirementIds: ['req.a', 'req.b'],
    })
    expect(analysis.requirements).toEqual([
      {
        id: 'req.a',
        status: 'confirmed',
        effectiveVersion: 1,
        confirmed: true,
        implementationReferenceCount: 1,
        hasImplementationReference: true,
      },
      {
        id: 'req.b',
        status: 'confirmed',
        effectiveVersion: 1,
        confirmed: true,
        implementationReferenceCount: 0,
        hasImplementationReference: false,
      },
    ])
    expect(analysis.formal.summary.requirementsWithoutImplementationReferenceRatio).toMatchObject({
      value: 0.5,
      numerator: 1,
      denominator: 2,
    })
    expect(analysis.gaps.requirementsWithoutImplementationReference).toEqual(['req.b'])
    const impact = compareTaskImpact([
      {
        taskId: 'task-a',
        requirementId: 'req.a',
        actualChangedFiles: ['src/a.ts'],
        expectedImpactFiles: ['src/a.ts'],
      },
      {
        taskId: 'task-b',
        requirementId: 'req.b',
        actualChangedFiles: ['src/a.ts'],
        expectedImpactFiles: ['src/b.ts'],
      },
    ])
    expect(impact.tasks.map((task) => [task.taskId, task.deviation])).toEqual([
      ['task-a', 0],
      ['task-b', 1],
    ])
    expect(impact.meanDeviation).toMatchObject({ value: 0.5, numerator: 1, denominator: 2 })
  })
})

describe('semantic mapping: ordering, task impact and test coverage', () => {
  it('orders outputs deterministically regardless of input order', () => {
    const library = [
      confirmedEntry('req.b', [
        componentBlock('comp.b', ['src/b.ts']),
        ruleBlock('rule.b', { files: ['src/b.ts', 'src/c.ts'] }),
      ]),
      confirmedEntry('req.a', [ruleBlock('rule.a', { files: ['src/a.ts'] })]),
    ]
    const commits: readonly CommitEvidence[] = [
      { sha: 'c2', files: ['src/b.ts', 'src/c.ts'] },
      { sha: 'c1', files: ['src/a.ts', 'src/b.ts'] },
    ]
    const sourceReferences: readonly SourceReference[] = [
      { path: 'src/b.ts', targetPath: 'src/c.ts' },
      { path: 'src/a.ts', targetPath: 'src/b.ts' },
    ]
    const tests: readonly TestEvidence[] = [
      { testPath: 'tests/b.test.ts', covers: [{ kind: 'file', path: 'src/b.ts' }] },
      { testPath: 'tests/a.test.ts', covers: [{ kind: 'rule', id: 'rule.a' }] },
    ]
    const input: SemanticMappingInput = {
      library,
      productionFiles: ['src/c.ts', 'src/a.ts', 'src/b.ts'],
      commits,
      sourceReferences,
      tests,
      requirementIds: ['req.b', 'req.a'],
    }
    const forward = JSON.stringify(analyzeSemanticMapping(input))
    const reversed = JSON.stringify(
      analyzeSemanticMapping({
        ...input,
        library: [...library].reverse(),
        productionFiles: ['src/b.ts', 'src/a.ts', 'src/c.ts'],
        commits: [...commits].reverse(),
        sourceReferences: [...sourceReferences].reverse(),
        tests: [...tests].reverse(),
        requirementIds: ['req.a', 'req.b'],
      }),
    )
    expect(reversed).toBe(forward)
    const analysis = analyzeSemanticMapping(input)
    expect(analysis.mappings.gitHistoryCandidates.map((item) => item.id)).toEqual([
      'component:comp.b->file:src/a.ts',
      'component:comp.b->file:src/c.ts',
      'rule:rule.a->file:src/b.ts',
      'rule:rule.b->file:src/a.ts',
    ])
    expect(analysis.formal.rules.map((item) => item.ruleId)).toEqual(['rule.a', 'rule.b'])
  })

  it('compares actual task changes with expected impact files', () => {
    const report = compareTaskImpact([
      {
        taskId: 't2',
        requirementId: 'req.a',
        actualChangedFiles: ['src/a.ts'],
        expectedImpactFiles: ['src/a.ts', 'src/c.ts'],
      },
      {
        taskId: 't1',
        requirementId: 'req.a',
        actualChangedFiles: ['src/a.ts', 'src/b.ts'],
        expectedImpactFiles: ['src/a.ts'],
      },
      {
        taskId: 't3',
        requirementId: 'req.b',
        actualChangedFiles: ['src/a.ts'],
        expectedImpactFiles: ['src/a.ts'],
      },
    ])
    expect(report.tasks.map((task) => [task.taskId, task.state, task.deviation])).toEqual([
      ['t1', 'measured', 0.5],
      ['t2', 'measured', 0.5],
      ['t3', 'measured', 0],
    ])
    expect(report.tasks[0]).toMatchObject({
      requirementId: 'req.a',
      actualFileCount: 2,
      expectedFileCount: 1,
      unexpectedFileCount: 1,
      missingExpectedFileCount: 0,
    })
    expect(report.tasks[1]).toMatchObject({
      unexpectedFileCount: 0,
      missingExpectedFileCount: 1,
    })
    expect(report.measuredTaskCount).toBe(3)
    expect(report.missingTaskCount).toBe(0)
    expect(report.meanDeviation).toMatchObject({ value: 1 / 3, numerator: 1, denominator: 3 })
  })

  it('treats missing task scopes as missing instead of zero deviation', () => {
    const report = compareTaskImpact([
      { taskId: 't-missing-actual', expectedImpactFiles: ['src/a.ts'] },
      { taskId: 't-missing-expected', actualChangedFiles: ['src/a.ts'] },
      { taskId: 't-empty', actualChangedFiles: [], expectedImpactFiles: [] },
      {
        taskId: 't-unexpected-only',
        actualChangedFiles: ['src/a.ts'],
        expectedImpactFiles: [],
      },
    ])
    expect(report.tasks.map((task) => [task.taskId, task.state, task.reason])).toEqual([
      ['t-empty', 'missing', 'empty-impact-scope'],
      ['t-missing-actual', 'missing', 'actual-files-missing'],
      ['t-missing-expected', 'missing', 'expected-impact-missing'],
      ['t-unexpected-only', 'measured', null],
    ])
    expect(report.tasks[3]?.deviation).toBe(1)
    expect(report.measuredTaskCount).toBe(1)
    expect(report.missingTaskCount).toBe(3)
    expect(report.meanDeviation).toMatchObject({ value: 1, numerator: 1, denominator: 1 })
    expect(compareTaskImpact([]).meanDeviation).toMatchObject({ value: null, state: 'missing' })
  })

  it('covers rules via direct, file and symbol test relations and ignores skipped evidence', () => {
    const analysis = analyzeSemanticMapping({
      library: [
        confirmedEntry('arch', [
          componentBlock('comp.core', ['src/core.ts'], ['cap.core'], ['rule.core']),
          ruleBlock('rule.core', {
            capability: 'cap.core',
            symbols: [{ path: 'src/core.ts', symbol: 'run' }],
          }),
        ]),
      ],
      productionFiles: ['src/core.ts'],
      tests: [
        {
          testPath: 'tests/symbol.test.ts',
          status: 'failed',
          covers: [{ kind: 'symbol', path: 'src/core.ts', symbol: 'run' }],
        },
        {
          testPath: 'tests/direct.test.ts',
          status: 'passed',
          covers: [{ kind: 'rule', id: 'rule.core' }],
        },
        {
          testPath: 'tests/skipped.test.ts',
          status: 'skipped',
          covers: [{ kind: 'file', path: 'src/core.ts' }],
        },
      ],
    })
    expect(
      analysis.mappings.testCoverage.map((item) => [item.testPath, item.via, item.status]),
    ).toEqual([
      ['tests/direct.test.ts', 'direct', 'passed'],
      ['tests/skipped.test.ts', 'file', 'skipped'],
      ['tests/symbol.test.ts', 'symbol', 'failed'],
    ])
    expect(analysis.formal.summary.ruleTestCoverageRatio).toMatchObject({
      value: 1,
      numerator: 1,
      denominator: 1,
    })
    expect(analysis.formal.rules[0]).toMatchObject({
      ruleId: 'rule.core',
      locationCount: 2,
      fileCount: 1,
      componentCount: 1,
      tested: true,
    })
    expect(analysis.formal.capabilities[0]).toMatchObject({
      capabilityId: 'cap.core',
      componentCount: 1,
      productionFileCount: 1,
      cohesion: 1,
    })
  })

  it('ignores superseded entries and reports unknown requirement ids', () => {
    const analysis = analyzeSemanticMapping({
      library: [
        {
          id: 'old.entry',
          status: 'superseded',
          versions: [
            {
              version: 1,
              status: 'superseded',
              blocks: [ruleBlock('rule.old', { files: ['src/a.ts'] })],
            },
          ],
        },
        confirmedEntry('live.entry', [ruleBlock('rule.live', { files: ['src/a.ts'] })]),
      ],
      productionFiles: ['src/a.ts'],
      requirementIds: ['live.entry', 'missing.entry'],
    })
    expect(analysis.mappings.ruleDeclared.map((item) => item.id)).toEqual([
      'rule:rule.live->file:src/a.ts',
    ])
    expect(analysis.counts.formal).toBe(1)
    expect(analysis.requirements.map((item) => item.id)).toEqual(['live.entry'])
    expect(analysis.diagnostics).toEqual(['unknown-requirement:missing.entry'])
  })
})

describe('semantic mapping: derived inputs and edge cases', () => {
  it('derives the production file universe from mentions and excludes test paths', () => {
    const analysis = analyzeSemanticMapping({
      library: [confirmedEntry('r1', [ruleBlock('rule.one', { files: ['src/a.ts'] })])],
      commits: [{ sha: 'c1', files: ['src/a.ts', 'src/b.ts', 'tests/a.test.ts'] }],
    })
    expect(analysis.productionFiles).toEqual(['src/a.ts', 'src/b.ts'])
    expect(analysis.mappings.gitHistoryCandidates.map((item) => item.id)).toEqual([
      'rule:rule.one->file:src/b.ts',
    ])
    expect(analysis.formal.summary.unmappedProductionFileRatio).toMatchObject({
      value: 0.5,
      numerator: 1,
      denominator: 2,
    })
  })

  it('infers source candidates through symbol anchors in both directions', () => {
    const analysis = analyzeSemanticMapping({
      library: [
        confirmedEntry('r1', [
          ruleBlock('rule.calc', { symbols: [{ path: 'src/a.ts', symbol: 'compute' }] }),
        ]),
      ],
      productionFiles: ['src/a.ts', 'src/b.ts', 'src/c.ts'],
      sourceReferences: [
        { path: 'src/b.ts', targetPath: 'src/a.ts', targetSymbol: 'compute', kind: 'call' },
        { path: 'src/a.ts', symbol: 'compute', targetPath: 'src/c.ts', kind: 'call' },
        { path: 'src/a.ts', symbol: 'other', targetPath: 'src/c.ts', kind: 'call' },
      ],
    })
    expect(
      analysis.mappings.sourceInferenceCandidates.map((item) => [item.id, item.evidence]),
    ).toEqual([
      ['rule:rule.calc->file:src/b.ts', ['source-inference:src/a.ts->src/b.ts#compute:call']],
      ['rule:rule.calc->file:src/c.ts', ['source-inference:src/a.ts->src/c.ts#compute:call']],
    ])
  })

  it('treats renames to missing targets and test-path targets as stale', () => {
    const analysis = analyzeSemanticMapping({
      library: [
        confirmedEntry('r1', [
          ruleBlock('rule.rename-missing', { files: ['src/old.ts'] }),
          ruleBlock('rule.test-target', { files: ['tests/spec.ts'] }),
        ]),
      ],
      productionFiles: ['src/new.ts'],
      renames: [{ from: 'src/old.ts', to: 'src/elsewhere.ts' }],
    })
    expect(
      analysis.mappings.stale.map((item) => [item.id, item.reason, item.suggestedPath]),
    ).toEqual([
      ['rule:rule.rename-missing->file:src/old.ts', 'file-missing', null],
      ['rule:rule.test-target->file:tests/spec.ts', 'non-production-target', null],
    ])
    expect(analysis.mappings.ruleDeclared).toEqual([])
  })

  it('defaults requirement selection to non-superseded entries and reports parse errors', () => {
    const analysis = analyzeSemanticMapping({
      library: [
        confirmedEntry('a.confirmed', [ruleBlock('rule.a', { files: ['src/a.ts'] })]),
        draftEntry('b.draft', [ruleBlock('rule.b', { files: ['src/a.ts'] })]),
        {
          id: 'c.superseded',
          status: 'superseded',
          versions: [{ version: 1, status: 'superseded', blocks: [] }],
        },
        {
          id: 'd.bad',
          status: 'confirmed',
          versions: [
            {
              version: 1,
              status: 'confirmed',
              body: '```forgeloop-semantic-mapping\n{oops\n```',
            },
          ],
        },
      ],
      productionFiles: ['src/a.ts'],
    })
    expect(
      analysis.requirements.map((item) => [
        item.id,
        item.confirmed,
        item.hasImplementationReference,
      ]),
    ).toEqual([
      ['a.confirmed', true, true],
      ['b.draft', false, false],
      ['d.bad', true, false],
    ])
    expect(analysis.diagnostics).toEqual(['d.bad: block 1: invalid JSON'])
    expect(analysis.counts).toMatchObject({ formal: 1, unconfirmed: 1 })
  })
})
