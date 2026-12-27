import { describe, it, expect } from 'vitest'
import {
  analysisSpecOf,
  classifySpecChange,
  hasStructuredSpec,
  parsePrototypePlan,
  parseSpecFields,
  requirementStageGaps,
  specTraceability,
  validateSpec,
  type AnalysisSpec,
} from '../src/domain/spec.js'
import { parseAnalysisDraft } from '../src/domain/requirement.js'
import {
  requirementFileScope,
  invalidScopeReason,
  REQUIREMENT_FILE_SCOPE_HEADER,
} from '../src/domain/file-scope.js'
import { resolutionCovers } from '../src/domain/commitment-resolution.js'

const mapping = { pointIds: ['BP-1'], acceptanceIds: ['AC-1'] }
const reference = {
  ...mapping,
  id: 'REF-1',
  kind: 'external_source',
  locator: 'https://example.com/policy',
  version: 'v1',
  excerpt: 'Archive on request',
}
const opportunity = {
  id: 'OPP-1',
  statement: 'Customers cannot find their archive',
  kind: 'observation',
  status: 'confirmed',
  evidence: 'Five reports',
}
const solution = {
  id: 'SOL-1',
  opportunityId: 'OPP-1',
  summary: 'Provide a link',
  tradeoffs: 'Limited to saved reports',
  chosen: true,
  rationale: 'Immediate access',
}
const sample = {
  id: 'SMP-1',
  kind: 'normal',
  acceptanceIds: ['AC-1'],
  data: 'orders',
  precondition: 'signed in',
  steps: ['open archive'],
  expected: 'orders listed',
  observeAt: 'archive view',
}
const data = {
  ...mapping,
  id: 'DATA-1',
  entity: 'orders',
  fields: [{ name: 'number', type: 'integer' }],
  pii: false,
}
function parsed(patch: Record<string, unknown> = {}) {
  return parseSpecFields({
    business_points: [
      {
        id: 'BP-1',
        basis: 'external_material',
        source: reference.locator,
        actor: 'buyer',
        trigger: 'on request',
        behavior: 'Show archive',
        rules: ['List saved orders'],
        exceptions: { status: 'assessed', items: ['empty archive'] },
      },
    ],
    acceptance_criteria: [
      {
        id: 'AC-1',
        point_ids: ['BP-1'],
        given: 'one order',
        when: 'archive opens',
        then: 'order appears',
      },
    ],
    references: [reference],
    ui_map: [
      {
        ...mapping,
        id: 'UI-1',
        entry: 'Account',
        path: '/archive',
        feedback: 'saved orders',
        states: ['empty', 'filled'],
      },
    ],
    samples: [sample],
    quality_attributes: [
      {
        ...mapping,
        id: 'QA-1',
        kind: 'performance',
        metric: 'latency',
        target: '100 ms',
        measure: 'timer',
      },
    ],
    data_requirements: [data],
    opportunities: [opportunity],
    solutions: [solution],
    ...patch,
  })
}
function validate(spec: AnalysisSpec) {
  validateSpec({ spec, complete: true, inputKind: 'requirement' })
}

describe('analysis artifacts', () => {
  it('keeps the camel-case associations across specification parsing and traceability', () => {
    const spec = parsed()
    validate(spec)
    expect(spec.data[0]).toMatchObject({ retention: '', fields: [{ constraints: '' }] })
    expect(spec.uiMap[0]).toMatchObject({ prototypeRef: '', prototypeVersion: '' })
    expect(spec.samples[0]?.observeAt).toBe('archive view')
    expect(
      specTraceability(spec, [{ taskId: 'unrelated' }, { taskId: 'implement', covers: ['BP-1'] }]),
    ).toEqual([
      {
        pointId: 'BP-1',
        taskIds: ['implement'],
        acceptanceIds: ['AC-1'],
        sampleIds: ['SMP-1'],
        referenceIds: ['REF-1'],
        uiIds: ['UI-1'],
        qualityIds: ['QA-1'],
        dataIds: ['DATA-1'],
        uncoveredAcceptance: [],
      },
    ])
    const gaps = requirementStageGaps(spec).map((g) => g.code)
    expect(gaps).toEqual(expect.arrayContaining(['counter_example', 'solution_comparison']))
    expect(gaps).not.toContain('references')
    const expanded = parsed({
      samples: [sample, { ...sample, id: 'SMP-2', kind: 'counter_example' }],
      solutions: [solution, { ...solution, id: 'SOL-2', chosen: false }],
    })
    validate(expanded)
    const remaining = requirementStageGaps(expanded).map((g) => g.code)
    expect(remaining).not.toContain('solution_comparison')
    expect(remaining).not.toContain('counter_example')
  })
  it('preserves proposed opportunities without forcing evidence or a solution', () => {
    const spec = parsed({
      opportunities: [{ ...opportunity, status: 'candidate', evidence: null }],
      solutions: [],
    })
    validate(spec)
    expect(spec.opportunities[0]).toMatchObject({ evidence: '', outcome: '' })
    expect(requirementStageGaps(spec)).toContainEqual(
      expect.objectContaining({ code: 'discovery_evidence' }),
    )
  })
  it('keeps legacy commitment identifiers and rejects a mismatched trusted decision', () => {
    const conflict = {
      existingReqId: 'req-1',
      commitment: 'retain 30 days',
      conflict: 'requested 60 days',
      decisionNeeded: 'retention',
      options: ['retain', 'replace'],
    }
    const spec = parsed({ conflicts: [conflict] })
    expect(spec.conflicts).toEqual([conflict])
    const resolution = {
      ...conflict,
      reqId: 'next',
      requirementVersion: 2,
      decision: 'replace' as const,
      reason: 'extended retention',
      decisionId: 'd1',
      decisionSource: 'owner:v2',
      decidedAt: '2026-12-01',
    }
    const input = {
      owner: 'owner',
      requirementVersion: 2,
      conflicts: spec.conflicts,
      decisions: [{ ...resolution, decidedBy: 'owner' }],
    }
    expect(resolutionCovers({ ...resolution, decisionSource: '' }, input)).toMatchObject({
      ok: false,
      reason: '解除依据不是客户决定来源：（空）',
    })
    expect(
      resolutionCovers(resolution, { ...input, decisions: [{ ...resolution, decidedBy: '' }] }),
    ).toMatchObject({ ok: false, reason: '客户决定由 （空） 记录，与配置所有者不一致' })
    expect(
      resolutionCovers(resolution, {
        ...input,
        decisions: [{ ...resolution, decidedBy: 'owner', decisionSource: '' }],
      }),
    ).toMatchObject({ ok: false, reason: '客户决定来源不可信：（空）' })
    expect(
      resolutionCovers(resolution, {
        ...input,
        decisions: [{ ...resolution, decidedBy: 'owner', decision: 'reject' }],
      }),
    ).toMatchObject({ ok: false, reason: '解除方式 replace 与客户决定 reject 不一致' })
  })
  it.each([
    'references',
    'ui_map',
    'samples',
    'quality_attributes',
    'data_requirements',
    'opportunities',
    'solutions',
  ])('rejects a non-array %s collection', (key) => {
    expect(() => parsed({ [key]: {} })).toThrow(key + ' 必须是数组')
  })
  it.each([
    [{ samples: [{ ...sample, kind: 'unknown' }] }, 'samples[0].kind'],
    [{ data_requirements: [{ ...data, pii: 'no' }] }, 'data_requirements[0].pii'],
    [{ opportunities: [{ ...opportunity, kind: 'unknown' }] }, 'opportunities[0].kind'],
    [{ opportunities: [{ ...opportunity, status: 'preview' }] }, 'opportunities[0].status'],
    [{ solutions: [{ ...solution, chosen: 1 }] }, 'solutions[0].chosen'],
    [
      {
        assumptions: [
          { basis: 'inference', needsConfirmation: false, success_threshold: '2 minutes' },
        ],
      },
      '必须同时给出验证方法',
    ],
  ] as const)('rejects malformed artifacts %o', (patch, message) => {
    expect(() => parsed(patch)).toThrow(message)
  })
  it.each([
    [{ references: [{ ...reference, id: 'link' }] }, '编号必须形如 REF-1'],
    [{ references: [{ ...reference, locator: 'file:///etc/source' }] }, '必须是 http(s) 地址'],
    [{ solutions: [{ ...solution, opportunityId: 'OPP-2' }] }, '关联了不存在的机会'],
  ] as const)('rejects untraceable artifacts %o', (patch, message) => {
    expect(() => validate(parsed(patch))).toThrow(message)
  })
  it('requires retention on previously parsed personal data', () => {
    const spec = parsed()
    expect(() =>
      validate({ ...spec, data: spec.data.map((row) => ({ ...row, pii: true })) }),
    ).toThrow('保留期与处置方式')
  })
  it('does not swallow errors from external document lookups', () => {
    const spec = parsed({
      references: [{ ...reference, kind: 'project_doc', locator: 'docs/archive.md' }],
    })
    const denied = new Error('read permission denied')
    expect(() =>
      validateSpec({
        spec,
        complete: true,
        inputKind: 'requirement',
        projectDocExists: () => {
          throw denied
        },
      }),
    ).toThrow(denied)
  })
  it('keeps optional problem and prototype data when comparing historical analyses', () => {
    const current = analysisSpecOf({
      problem: {
        phenomenon: 'missing',
        impact: 'all',
        fixCriteria: 'visible',
        repro: 'open',
        observation: 'view',
      },
      prototype: {
        kind: 'static',
        status: 'pending',
        locator: 'design',
        version: '1',
        executedSamples: [],
        observed: '',
      },
    })
    expect(classifySpecChange({}, current)).toEqual({
      kind: 'invalid',
      changed: ['problem', 'prototype'],
    })
    expect(() => parsePrototypePlan({ kind: 'demo', status: 'pending' })).toThrow('prototype.kind')
    expect(() => parsePrototypePlan({ kind: 'static', status: 'ok' })).toThrow('prototype.status')
  })
})

describe('clarification updates', () => {
  const parse = (updates: unknown) =>
    parseAnalysisDraft({
      goal: 'Show archive',
      scenarios: ['lookup'],
      acceptance_criteria: ['list orders'],
      clarification_updates: updates,
    })
  it.each([
    [{}, '必须是数组'],
    [[null], '必须是对象'],
    [[{ question_id: '' }], 'question_id 不能为空'],
    [[{ status: 'open', reason: 'missing' }], 'question_id 不能为空'],
    [[{ question_id: 'q1', status: 'unknown' }], '只能是 resolved 或 open'],
    [[{ question_id: 'q1', status: 'resolved' }], '必须给出 resolution'],
    [[{ question_id: 'q1', status: 'open' }], '必须给出 reason'],
    [
      [
        { question_id: 'q1', status: 'open', reason: 'a' },
        { question_id: 'q1', status: 'resolved', resolution: 'b' },
      ],
      '不能重复引用同一问题',
    ],
  ] as const)('rejects invalid updates %o', (updates, expected) => {
    expect(() => parse(updates)).toThrow(expected)
  })
  it('rejects a reason for a context that did not change', () => {
    expect(() =>
      parseAnalysisDraft({ goal: 'Archive', business_context: { changed: false, reason: 'new' } }),
    ).toThrow('为 false 时 reason 必须为空')
  })
  it('distinguishes empty, whitespace-separated and valid scope entries', () => {
    const scope = (file: string) =>
      requirementFileScope(REQUIREMENT_FILE_SCOPE_HEADER + '\n- ' + file)
    expect(invalidScopeReason(scope('./'))).toContain('空路径')
    expect(invalidScopeReason(scope('one two.ts'))).toContain('包含空白')
    expect(invalidScopeReason(scope('one.ts'))).toBeNull()
  })
})

it('does not claim a structured specification for a legacy analysis with only scope text', () => {
  expect(hasStructuredSpec({ scope: ['archive downloads'] })).toBe(false)
  expect(hasStructuredSpec({ businessPoints: [] })).toBe(false)
})
