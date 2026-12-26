import { describe, it, expect } from 'vitest'
import {
  parseLibraryEntry,
  parseLibraryReview,
  validateLibraryReview,
  renderLibraryIndexWithDomains,
} from '../src/domain/library.js'
import { parseTaxonomyNodeList } from '../src/domain/library-taxonomy.js'
import {
  compareToLibrary,
  domainOfMaterial,
  planDomainBatches,
} from '../src/domain/library-coverage.js'
import {
  candidateSource,
  evidenceIdOf,
  mergeCandidateConflicts,
  orderEvidence,
  parseRebuildCandidates,
  planRebuild,
  renderCandidateBody,
  summarizeRebuildPlan,
  validateCandidateEvidence,
  type RebuildCandidate,
  type RebuildCandidateConflict,
  type RebuildEntrySnapshot,
} from '../src/domain/library-rebuild.js'
const id = 'orders.archive'
const header = {
  id,
  title: 'Archive',
  status: 'confirmed',
  always: true,
  source: 'user:ticket',
  summary: 'List saved orders',
  updatedAt: '2026-12-01',
  topics: ['order', ' order '],
}
function entry(fields: unknown = header) {
  return parseLibraryEntry('<!-- library\n' + JSON.stringify(fields) + '\n-->\nOrders', 'orders.md')
}
describe('library review inputs', () => {
  it('requires an object header with nonempty topics and renders a stable index', () => {
    expect(() => entry([])).toThrow('头必须是 JSON 对象')
    expect(() => entry({ ...header, topics: [' '] })).toThrow('只能包含非空字符串')
    expect(entry().topics).toEqual(['order'])
    expect(renderLibraryIndexWithDomains([])).toBe('')
    const view = renderLibraryIndexWithDomains([
      entry(),
      entry({ ...header, id: 'alpha', ref: 'docs/archive.md' }),
    ])
    expect(view.indexOf('alpha')).toBeLessThan(view.indexOf(id))
    expect(view).toContain('引用 docs/archive.md')
  })
  it.each([
    [[], 'library_review 必须是对象'],
    [{ reviewed: [null] }, 'reviewed[0] 必须是对象'],
    [{ reviewed: [{ id, mode: 'pending' }] }, 'mode 只能是'],
    [{ reviewed: [], used: id }, 'used 必须是字符串数组'],
    [{ reviewed: [], used: ['  '] }, 'used[0] 必须是非空字符串'],
    [{ reviewed: [], gaps: {} }, 'gaps 必须是数组'],
    [{ reviewed: [], gaps: [null] }, 'gaps[0] 必须是对象'],
  ] as const)('rejects malformed reviews %o', (raw, expected) => {
    expect(() => parseLibraryReview(raw)).toThrow(expected)
  })
  it('binds review references to existing entries and outstanding clarification questions', () => {
    const read = { id, mode: 'read' }
    const review = (reviewed: unknown[], gaps: unknown[] = []) =>
      parseLibraryReview({ reviewed, gaps })
    expect(() =>
      validateLibraryReview({
        entries: [entry()],
        review: review([read, { id: 'other', mode: 'read' }]),
        clarifications: [],
      }),
    ).toThrow('引用了不存在的条目')
    expect(() =>
      validateLibraryReview({
        entries: [entry()],
        review: review([{ id, mode: 'dismissed', reason: 'unrelated' }]),
        clarifications: [],
      }),
    ).toThrow('必须读取项目必查规则')
    const gap = { question: 'How long?', topic: 'order', blocking: 'data', reason: 'retention' }
    const draft = entry({ ...header, status: 'draft' })
    expect(() =>
      validateLibraryReview({
        entries: [draft],
        review: review([read], [gap]),
        clarifications: ['different'],
      }),
    ).toThrow('问题不在本轮澄清')
    expect(() =>
      validateLibraryReview({
        entries: [draft],
        review: review([read], [gap]),
        clarifications: [gap.question],
      }),
    ).not.toThrow()
  })
  it('uses the longest matching taxonomy title, retaining unclassified items in limited batches', () => {
    expect(() => parseTaxonomyNodeList({})).toThrow('节点必须是数组')
    expect(() => parseTaxonomyNodeList([{ id: 'orders', name: '  ' }])).toThrow(
      'name 必须是非空字符串',
    )
    const nodes = parseTaxonomyNodeList([
      { id: 'a', name: 'order' },
      { id: 'z', name: 'order archive' },
    ])
    const match = { ref: 'doc', locator: '1', text: 'Order archive' }
    const uncategorized = { ref: 'client', locator: '2', text: 'sign out' }
    expect(domainOfMaterial(match, nodes)).toBe('z')
    expect(
      planDomainBatches([match, uncategorized], nodes, { perBatch: 1, maxBatches: 1 }),
    ).toMatchObject({
      batches: [{ domainId: '', materials: [uncategorized] }],
      overBudget: { z: 1 },
      insufficient: ['a'],
    })
  })
})
const evidence = {
  kind: 'doc' as const,
  ref: 'orders.md',
  locator: 'intro',
  time: '',
  digest: '',
  evidenceId: 'EV-0123456789ab',
  excerpt: 'show saved orders',
}
const base: RebuildCandidate = {
  id,
  title: 'Archive',
  summary: 'List saved orders',
  topics: ['order'],
  goal: 'Find orders',
  scope: 'history',
  actors: ['customer'],
  trigger: 'Open archive',
  behavior: 'List saved orders',
  rules: [],
  exceptions: [],
  acceptance: ['Show own orders'],
  evidence: [evidence],
  confidence: 'high',
  gaps: [],
}
const fromCode: RebuildCandidate = {
  ...base,
  behavior: 'List recent orders only',
  evidence: [{ ...evidence, kind: 'source' }],
}
const existing: RebuildEntrySnapshot = {
  id,
  status: 'draft',
  path: 'archive.md',
  source: candidateSource('prev', id),
  sha256: 'original',
}
const context = {
  runId: 'current',
  updatedAt: '2026-12-01',
  previous: new Map([[id, { id, sha256: existing.sha256, fingerprint: 'old' }]]),
}

describe('library rebuild evidence and conflict priority', () => {
  it.each([
    [{ rules: 'all' }, 'rules 必须是字符串数组'],
    [{ evidence: [null] }, 'evidence[0] 必须是对象'],
    [{ evidence: [{ ...evidence, evidenceId: 'EV-wrong' }] }, '必须是 EV-'],
    [{ topics: Array.from({ length: 100 }, (_, i) => String(i)) }, 'topics 最多'],
    [{ placement: { domain: '', type: 'rule' } }, 'domain 必须是非空字符串'],
    [{ placement: { domain: 'order', type: 'wrong' } }, 'type 只能是'],
  ] as const)('rejects malformed candidate %o', (patch, message) => {
    expect(() =>
      parseRebuildCandidates(JSON.stringify({ candidates: [{ ...base, ...patch }] })),
    ).toThrow(message)
  })
  it('retains camel case cross-references and stale reasons from source evidence', () => {
    const candidate = {
      ...fromCode,
      change: 'stale',
      change_reason: 'Removed from menu',
      placement: { domain: 'orders', type: 'rule', crossRefs: ['menu'] },
      evidence: [
        { ...evidence, kind: 'source', excerpt: 'archive removed', time: null, digest: null },
      ],
    }
    const candidates = parseRebuildCandidates(JSON.stringify({ candidates: [candidate] }))
    expect(candidates[0]).toMatchObject({
      changeReason: 'Removed from menu',
      placement: { crossRefs: ['menu'] },
      evidence: [{ time: '', digest: '' }],
    })
    const plan = planRebuild({ ...context, candidates, existing: [existing] })
    expect(summarizeRebuildPlan(plan)).toMatchObject({ stale: 1, updated: 0 })
    expect(plan.publish).toEqual([])
  })
  it('does not accept a matching evidence id paired with a different source', () => {
    const material = { ...evidence, text: evidence.excerpt }
    const mismatch = { ...evidence, ref: 'other.md', evidenceId: evidenceIdOf(material) }
    expect(validateCandidateEvidence({ ...base, evidence: [mismatch] }, [material])).toEqual({
      ok: false,
      reasons: ['证据 ' + mismatch.evidenceId + ' 的来源与本轮材料不一致'],
    })
    expect(
      validateCandidateEvidence({ ...base, evidence: [{ ...mismatch, kind: 'git' }] }, [material])
        .ok,
    ).toBe(false)
  })
  it('allows source evidence to resolve only a non-source conflict', () => {
    const target = new Map<string, RebuildCandidate>()
    const conflicts: RebuildCandidateConflict[] = []
    mergeCandidateConflicts(target, [base, { ...base, behavior: 'hide orders' }, base], conflicts)
    expect(conflicts).toHaveLength(1)
    expect(target.size).toBe(0)
    mergeCandidateConflicts(target, [fromCode, base], conflicts)
    expect(target.get(id)).toEqual(fromCode)
    expect(conflicts).toHaveLength(0)
    mergeCandidateConflicts(target, [{ ...fromCode, behavior: 'hide orders' }, fromCode], conflicts)
    expect(target.size).toBe(0)
    expect(conflicts).toHaveLength(1)
    const mixed = [{ id, left: base, right: fromCode, reason: 'mixed evidence' }]
    mergeCandidateConflicts(target, [fromCode], mixed)
    expect(mixed).toHaveLength(1)
    expect(target.size).toBe(0)
  })
  it('updates an intact generated draft but protects a metadata-only baseline', () => {
    const candidates = [fromCode]
    expect(planRebuild({ ...context, candidates, existing: [existing] }).publish).toMatchObject([
      { action: 'update', replacesSha: existing.sha256 },
    ])
    const protectedDraft = planRebuild({
      ...context,
      candidates,
      existing: [{ ...existing, metadataOnly: true }],
    })
    expect(protectedDraft.reviews).toMatchObject([
      { kind: 'unresolved', reason: '缺少基线正文，等待恢复后比对' },
    ])
    expect(protectedDraft.publish).toEqual([])
  })
  it('uses locators to break ties and places undated evidence last', () => {
    const dated = { ...evidence, time: '2026-12-01' }
    expect(
      orderEvidence([dated, evidence, { ...evidence, locator: 'alpha' }]).map((row) => row.locator),
    ).toEqual(['intro', 'alpha', 'intro'])
    expect(renderCandidateBody(base)).toContain('orders.md · intro\n  摘录：show saved orders')
  })
  it('distinguishes no topics from a topic match without a historical title', () => {
    const other = { ...existing, id: 'other' }
    expect(compareToLibrary(base, [other]).kind).toBe('new')
    expect(compareToLibrary(base, [{ ...other, topics: ['order'] }]).kind).toBe('supplement')
  })
})
