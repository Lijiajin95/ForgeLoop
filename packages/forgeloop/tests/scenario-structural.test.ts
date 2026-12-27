import { describe, expect, it } from 'vitest'
import {
  detectArchitectureRisks,
  type RiskFileFact,
  type RiskGraphNode,
} from '../src/domain/architecture-risks.js'

const observedAt = '2026-04-01T00:00:00Z'
const day = (value: number): string => `2026-03-${String(value).padStart(2, '0')}T00:00:00Z`
const file = (path: string, overrides: Partial<RiskFileFact> = {}): RiskFileFact => ({
  path,
  ...overrides,
})
const node = (path: string, dependsOn: readonly string[] = []): RiskGraphNode => ({
  path,
  dependsOn,
})

describe('structural risk boundaries', () => {
  it('numbers same-name functions across skipped entries and leaves unique names unsuffixed', () => {
    const result = detectArchitectureRisks({
      observedAt,
      files: [
        file('src/dup.ts', {
          functions: [
            { name: 'zeta', line: 90, sloc: 10, cyclomaticComplexity: 15 },
            { name: 'alpha', line: 10, sloc: 10, cyclomaticComplexity: 1 },
            { name: 'beta', line: 15, sloc: 10, cyclomaticComplexity: 16 },
            { name: 'alpha', line: 30, sloc: 10, cyclomaticComplexity: 20 },
            { name: 'beta', line: 5, sloc: 10, cyclomaticComplexity: 16 },
          ],
        }),
      ],
    })
    expect(result.findings.map((finding) => finding.detectionObject)).toEqual([
      'src/dup.ts#alpha#2',
      'src/dup.ts#beta#1',
      'src/dup.ts#beta#2',
      'src/dup.ts#zeta',
    ])
    expect(result.findings.map((finding) => finding.functions)).toEqual([
      [{ file: 'src/dup.ts', name: 'alpha', line: 30 }],
      [{ file: 'src/dup.ts', name: 'beta', line: 5 }],
      [{ file: 'src/dup.ts', name: 'beta', line: 15 }],
      [{ file: 'src/dup.ts', name: 'zeta', line: 90 }],
    ])
  })

  it('uses partner change counts and normalized commit times for divergent changes', () => {
    const commits = [
      { sha: 'c4', at: '2026-03-04T00:00:00Z', files: ['core.ts', 'p2.ts'] },
      { sha: 'c1', at: '2026-03-01T08:00:00+08:00', files: ['core.ts', 'p1.ts'] },
      { sha: 'c7', at: '2026-03-07T00:00:00Z', files: ['core.ts'] },
      { sha: 'c2', at: '2026-03-02T00:00:00Z', files: ['core.ts', 'p1.ts'] },
      { sha: 'c5', at: '2026-03-05T00:00:00Z', files: ['core.ts', 'p3.ts'] },
      { sha: 'c3', at: '2026-03-03T00:00:00Z', files: ['p1.ts'] },
      { sha: 'c6', at: '2026-03-06T00:00:00Z', files: ['core.ts', 'p4.ts'] },
    ]
    const findings = detectArchitectureRisks({ observedAt, history: { commits } }).findings
    expect(findings.filter((finding) => finding.kind === 'divergent-change')).toMatchObject([
      {
        detectionObject: 'core.ts',
        commits: ['c1', 'c2', 'c4', 'c5', 'c6', 'c7'],
        firstSeen: '2026-03-01T00:00:00.000Z',
        lastSeen: '2026-03-07T00:00:00.000Z',
        evidence: {
          changeCount: 6,
          distinctPartners: 4,
          maxCoChangeJaccard: 2 / 7,
          partners: [
            { path: 'p1.ts', coChanges: 2, jaccard: 2 / 7 },
            { path: 'p2.ts', coChanges: 1, jaccard: 1 / 6 },
            { path: 'p3.ts', coChanges: 1, jaccard: 1 / 6 },
            { path: 'p4.ts', coChanges: 1, jaccard: 1 / 6 },
          ],
        },
      },
    ])
  })

  it('computes change coupling with independent edits on both files and dates from paired commits', () => {
    const history = {
      commits: [
        { sha: 'c1', at: day(1), files: ['a.ts', 'b.ts'] },
        { sha: 'c2', at: day(2), files: ['a.ts', 'b.ts'] },
        { sha: 'c3', at: day(3), files: ['a.ts', 'b.ts'] },
        { sha: 'c4', at: day(4), files: ['a.ts', 'b.ts'] },
        { sha: 'c5', at: day(5), files: ['a.ts'] },
        { sha: 'c6', at: day(6), files: ['b.ts'] },
      ],
    }
    const graph = { nodes: [node('a.ts'), node('b.ts'), node('c.ts')] }
    const findings = detectArchitectureRisks({ observedAt, history, graph }).findings
    expect(findings.filter((finding) => finding.kind === 'change-coupling')).toMatchObject([
      {
        detectionObject: 'a.ts <-> b.ts',
        commits: ['c1', 'c2', 'c3', 'c4'],
        firstSeen: new Date(day(1)).toISOString(),
        lastSeen: new Date(day(4)).toISOString(),
        evidence: { coChangeCount: 4, jaccard: 4 / 6, dependencyPath: false },
      },
    ])
  })

  it('omits leaf-source and sink-target edges from unstable dependency findings', () => {
    const nodes = [
      node('s.ts', ['t.ts']),
      node('c1.ts', ['s.ts']),
      node('c2.ts', ['s.ts']),
      node('c3.ts', ['s.ts']),
      node('leaf.ts', ['s.ts']),
      node('t.ts', ['u1.ts', 'u2.ts', 'u3.ts']),
      node('u1.ts'),
      node('u2.ts'),
      node('u3.ts'),
      node('r.ts', ['u1.ts']),
    ]
    const findings = detectArchitectureRisks({ observedAt, graph: { nodes } }).findings
    expect(findings.filter((finding) => finding.kind === 'unstable-dependency')).toMatchObject([
      {
        detectionObject: 's.ts -> t.ts',
        evidence: {
          fromInstability: 1 / 5,
          toInstability: 3 / 4,
          fromFanIn: 4,
          fromFanOut: 1,
          toFanIn: 1,
          toFanOut: 3,
        },
      },
    ])
  })

  it('sorts resolved and unobserved findings across kinds regardless of previous order', () => {
    const first = detectArchitectureRisks({
      observedAt,
      files: [file('src/big.ts', { sloc: 800, cyclomaticTotal: 120 })],
      graph: {
        nodes: [
          node('hub.ts', ['l1.ts', 'l2.ts', 'l3.ts', 'l4.ts', 'l5.ts']),
          node('l1.ts'),
          node('l2.ts'),
          node('l3.ts'),
          node('l4.ts'),
          node('l5.ts'),
        ],
      },
      stateMachines: [
        {
          machine: 'm',
          observations: [
            { at: day(1), branchCount: 4 },
            { at: day(2), branchCount: 6 },
          ],
        },
      ],
    })
    const next = detectArchitectureRisks({
      observedAt: '2026-04-02T00:00:00Z',
      files: [file('src/big.ts', { sloc: 100, cyclomaticTotal: 10 })],
      graph: { nodes: [node('x.ts'), node('y.ts')] },
      previousFindings: [...first.findings].reverse(),
    })
    expect(next.resolved.map((finding) => [finding.kind, finding.status])).toEqual([
      ['god-module', 'resolved'],
      ['hub-like-dependency', 'resolved'],
    ])
    expect(next.unobserved.map((finding) => [finding.kind, finding.status])).toEqual([
      ['growing-state-machine', 'new'],
    ])
    expect(next.summary).toMatchObject({ active: 0, resolved: 2, newlyResolved: 2, unobserved: 1 })
  })

  it('orders exclusions by risk kind then object across evaluators', () => {
    const result = detectArchitectureRisks({
      observedAt,
      files: [
        file('a.ts', { sloc: 900 }),
        file('b.ts', { sloc: 900, functions: [{ name: 'f', sloc: 1, cyclomaticComplexity: 1 }] }),
      ],
      graph: { nodes: [node('z.ts'), node('a.ts')] },
      stateMachines: [
        { machine: 'z', observations: [{ at: observedAt, branchCount: 2 }] },
        { machine: 'a', observations: [{ at: observedAt, branchCount: 2 }] },
      ],
      coordinators: [
        { coordinator: 'x', observations: [{ at: observedAt, responsibilities: ['a'] }] },
      ],
    })
    expect(result.exclusions).toEqual([
      { kind: 'god-module', object: 'a.ts', reason: 'missing-complexity-and-function-count' },
      { kind: 'god-function', object: 'a.ts', reason: 'missing-function-facts' },
      { kind: 'high-churn-shared-module', object: 'a.ts', reason: 'missing-churn' },
      { kind: 'high-churn-shared-module', object: 'z.ts', reason: 'missing-file-fact' },
      { kind: 'growing-state-machine', object: 'a', reason: '观测点不足: 1 < 2' },
      { kind: 'growing-state-machine', object: 'z', reason: '观测点不足: 1 < 2' },
      { kind: 'coordinator-absorbing-responsibilities', object: 'x', reason: '观测点不足: 1 < 2' },
    ])
  })
})
