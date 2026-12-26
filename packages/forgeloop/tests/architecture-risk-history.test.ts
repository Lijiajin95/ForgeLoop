import { describe, expect, it } from 'vitest'
import { measureFileComplexity } from '../../../scripts/ts/support/architecture-complexity.ts'
import { readRiskHistory } from '../src/records/architecture-risk-history.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { architectureP1View } from '../src/runtime/architecture-p1-view.js'
import {
  riskHistory,
  type RiskFrame,
  type RiskSample,
} from '../src/domain/architecture-risk-history.js'

function sample(status: string, sloc = 900): RiskSample {
  return {
    id: 'god-module::src/a.ts',
    object: 'src/a.ts',
    kind: 'god-module',
    status,
    thresholds: 'v1',
    evidence: { sloc },
    identified: true,
  }
}

function point(commit: string, parent: string | null, reading?: RiskSample): RiskFrame {
  return {
    commit,
    parent,
    method: 'v1',
    evaluated: ['god-module'],
    samples: reading ? [reading] : [],
  }
}

it('credits a resolved function risk only when the named implementation still has one match', () => {
  const db = Database.open(':memory:')
  try {
    const repo = new Repository(db)
    const path = 'src/delivery.ts'
    const expected = [
      {
        id: 'unique',
        name: 'deliver',
        evidence: { file: path, functionName: 'deliver' },
        state: 'resolved',
      },
      {
        id: 'ambiguous',
        name: 'repeat',
        evidence: { file: path, functionName: 'repeat' },
        state: 'incomparable',
      },
      {
        id: 'deleted',
        name: 'removed',
        evidence: { file: path, functionName: 'removed' },
        state: 'incomparable',
      },
      {
        id: 'anonymous',
        name: 'callback',
        evidence: { file: path, functionName: '<anonymous@1>' },
        state: 'incomparable',
      },
      { id: 'missing-evidence', name: 'blank', evidence: null, state: 'incomparable' },
      {
        id: 'blank-name',
        name: 'blank',
        evidence: { file: path, functionName: '' },
        state: 'incomparable',
      },
      {
        id: 'missing-file',
        name: 'deliver',
        evidence: { functionName: 'deliver' },
        state: 'incomparable',
      },
      {
        id: 'renamed',
        name: 'original',
        evidence: { file: path, functionName: 'deliver' },
        state: 'incomparable',
      },
      {
        id: 'missing-threshold',
        name: 'audit',
        evidence: { file: path, functionName: 'audit' },
        state: 'incomparable',
      },
    ]
    const after = measureFileComplexity(
      path,
      [
        'export function deliver() {}',
        'export function audit() {}',
        'export function inbound() { function repeat() {} return repeat() }',
        'export function outbound() { function repeat() {} return repeat() }',
      ].join('\n'),
    )
    const functions = after.functions.map((value, ordinal) => ({ path, ordinal, value }))
    expect(functions.filter(({ value }) => value.name === 'repeat')).toHaveLength(2)
    repo.architectureP1.replaceFunctionComplexity('p', 'after', functions)

    const insert = db.handle.prepare(
      `INSERT INTO architecture_risk_instances
        (project,commit_sha,finding_id,kind,detection_object,status,classification,observed_at,payload_json)
       VALUES ('p',?,?,'god-function',?,?,'candidate-risk','2026-12-22T10:00:00Z',?)`,
    )
    const thresholds = { sloc: 100 }
    for (const { id, name, evidence } of expected) {
      insert.run(
        'before',
        id,
        `${path}#${name}`,
        'new',
        JSON.stringify({ evidence: { file: path, functionName: name }, thresholds }),
      )
      insert.run(
        'after',
        id,
        `${path}#${name}`,
        'resolved',
        JSON.stringify({
          evidence,
          thresholds: id === 'missing-threshold' ? undefined : thresholds,
        }),
      )
    }
    const method = {
      algorithmVersion: 'v1',
      evaluatorDigests: { policySha256: 'policy' },
      riskSummary: { assessments: [{ kind: 'god-function', evaluated: true }] },
    }
    const history = readRiskHistory(db.handle, 'p', [
      { commitSha: 'before', payload: { ...method, parent: null } },
      { commitSha: 'after', payload: { ...method, parent: 'before' } },
      { commitSha: 'unreadable', payload: null },
    ])
    expect(
      Object.fromEntries(
        history.events
          .filter(({ commit }) => commit === 'after')
          .map(({ id, state }) => [id, state]),
      ),
    ).toEqual(Object.fromEntries(expected.map(({ id, state }) => [id, state])))
    expect(history.counts.resolved).toBe(1)
    expect(
      history.events.filter(
        ({ commit, state }) => commit === 'unreadable' && state === 'unobserved',
      ),
    ).toHaveLength(expected.length)
  } finally {
    db.close()
  }
})

describe('P1 observed risk transitions', () => {
  it('counts changes of state once, considers the first observed risk left-censored and restarts after recurrence', () => {
    const history = riskHistory([
      point('a', null, sample('new')),
      point('b', 'a', sample('persisting', 950)),
      point('c', 'b', sample('persisting', 920)),
      point('d', 'c', sample('resolved')),
      point('e', 'd', sample('resolved')),
      point('f', 'e', sample('reappeared')),
      point('g', 'f', sample('persisting')),
    ])
    expect(history.counts).toMatchObject({
      new: 0,
      observed: 1,
      worsening: 1,
      improving: 1,
      resolved: 1,
      reappeared: 1,
    })
    expect(history.events.map((item) => [item.commit, item.state])).toEqual([
      ['a', 'observed'],
      ['b', 'worsening'],
      ['c', 'improving'],
      ['d', 'resolved'],
      ['f', 'reappeared'],
    ])
    expect(history.events[1]?.changes).toEqual([{ key: 'sloc', before: 900, after: 950 }])
    expect(history.latest).toEqual({ new: 0, resolved: 0, reappeared: 0 })
    expect(history.instances[0]).toMatchObject({
      first: 'a',
      last: 'g',
      activeCommits: 2,
      leftTruncated: true,
      rightTruncated: true,
      recurrences: 1,
    })
  })
  it('does not infer clearance across missing observations, changed policies, deleted objects or uncertain identities', () => {
    const first = point('a', null, sample('new'))
    for (const next of [
      { ...point('b', 'a', sample('resolved')), evaluated: [] },
      { ...point('b', 'a', sample('resolved')), method: 'changed' },
      { ...point('b', 'a', sample('resolved')), method: null },
      point('b', 'a', { ...sample('resolved'), thresholds: 'v2' }),
      point('b', 'a', { ...sample('resolved'), identified: false }),
      point('b', 'a', sample('unobserved')),
      point('b', 'a'),
      point('b', 'other-parent', sample('resolved')),
    ]) {
      const history = riskHistory([first, next, point('c', 'b', sample('persisting'))])
      expect(history.counts.resolved).toBe(0)
      expect(history.counts.reappeared).toBe(0)
      expect(history.events[1]?.state).toMatch(/^(?:unobserved|incomparable)$/)
      expect(history.instances[0]?.activeCommits).toBe(1)
    }
  })
  it('counts a first appearance only after a known comparable clean sample, and separates mixed signals', () => {
    const history = riskHistory([
      point('a', null),
      point('b', 'a', sample('new')),
      point('c', 'b', { ...sample('persisting'), evidence: { sloc: 910, cyclomaticTotal: 220 } }),
      point('d', 'c', { ...sample('persisting'), evidence: { sloc: 920, cyclomaticTotal: 200 } }),
    ])
    expect(history.counts.new).toBe(1)
    expect(history.counts.improving).toBe(0)
    expect(history.events.at(-1)?.state).toBe('mixed')
    expect(history.instances[0]).toMatchObject({
      first: 'b',
      leftTruncated: false,
      activeCommits: 3,
    })
  })
  it('keeps ambiguous first sightings and unknown historical states incomparable', () => {
    for (const status of ['resolved', 'persisting', 'reappeared']) {
      const history = riskHistory([point('clean', null), point('after', 'clean', sample(status))])
      expect(history.events).toMatchObject([{ commit: 'after', state: 'incomparable' }])
      expect(history.latest).toEqual({ new: 0, resolved: 0, reappeared: 0 })
    }
    const changed = riskHistory([
      point('a', null, sample('new')),
      point('b', 'a', sample('legacy-state')),
    ])
    expect(changed.instances[0]).toMatchObject({ state: 'incomparable', activeCommits: 0 })
  })
  it('does not compare unknown risk measures as if larger numbers were worse', () => {
    const frame = (commit: string, parent: string | null, value: number) => ({
      ...point(commit, parent),
      evaluated: ['historical-advisory'],
      samples: [
        {
          ...sample(parent === null ? 'new' : 'persisting', value),
          kind: 'historical-advisory',
          id: 'legacy-a',
        },
      ],
    })
    const history = riskHistory([frame('a', null, 300), frame('b', 'a', 900)])
    expect(history.events).toMatchObject([{ commit: 'a', state: 'observed' }])
    expect(history.instances[0]).toMatchObject({ state: 'persisting', activeCommits: 2 })
  })
  it('reads only the selected first-parent line and rejects a disappearance after a file deletion', () => {
    const db = Database.open(':memory:')
    try {
      const repo = new Repository(db)
      const store = repo.architectureP1
      const timestamp = '2026-12-21T12:00:00.000Z'
      for (const [commit, parent, status] of [
        ['a', null, 'new'],
        ['b', 'a', 'resolved'],
        ['c', 'b', 'resolved'],
        ['d', 'c', 'reappeared'],
        ['side', 'a', 'new'],
        ['clear', null, 'clean'],
        ['first', 'clear', 'new'],
        ['worse', 'first', 'persisting'],
        ['better', 'worse', 'persisting'],
        ['mixed', 'better', 'persisting'],
      ] as const) {
        const payload = {
          parent,
          commit,
          committedAt: timestamp,
          algorithmVersion: 'v1',
          riskAlgorithm: { id: 'risks', version: '1' },
          riskNew: status === 'new' ? 1 : 0,
          riskSummary: {
            summary: { active: status === 'resolved' || status === 'clean' ? 0 : 1 },
            assessments: [{ kind: 'god-module', evaluated: true }],
          },
        }
        store.replaceSnapshot({
          project: 'p',
          commit,
          algorithmVersion: 'v1',
          generatedAt: timestamp,
          payload,
        })
        if (status === 'clean') continue
        const value = {
          ...sample(status),
          evidence: {
            sloc: commit === 'worse' || commit === 'mixed' ? 990 : 900,
            cyclomaticTotal: commit === 'mixed' ? 190 : 200,
          },
          detectionObject: 'src/a.ts',
          files: ['src/a.ts'],
          thresholds: { sloc: 800 },
        }
        db.handle
          .prepare(
            `INSERT INTO architecture_risk_instances(project,commit_sha,finding_id,kind,detection_object,status,classification,observed_at,payload_json)
        VALUES ('p',?,?,?,?,?,'candidate-risk',?,?)`,
          )
          .run(commit, value.id, value.kind, value.object, status, timestamp, JSON.stringify(value))
      }
      const view = architectureP1View(repo, 'p', 'c')
      for (const [head, change, count] of [
        ['worse', 'worsening', 2],
        ['better', 'improving', 3],
        ['mixed', 'mixed', 4],
      ] as const) {
        const selected = architectureP1View(repo, 'p', head)
        expect(selected?.riskHistory?.events.at(-1)).toMatchObject({ commit: head, state: change })
        expect(selected?.risks).toMatchObject([
          { status: 'persisting', sustainedCommitCount: count },
        ])
      }
      expect(architectureP1View(repo, 'p', 'mixed')?.series.map((item) => item.riskNew)).toEqual([
        null,
        1,
        0,
        0,
        0,
      ])
      expect(view).toMatchObject({
        riskHistory: {
          counts: { resolved: 0, reappeared: 0 },
          events: [
            { commit: 'a', state: 'observed' },
            { commit: 'b', state: 'incomparable' },
          ],
        },
      })
      const first = architectureP1View(repo, 'p', 'a')
      expect(first).toMatchObject({
        riskHistory: { counts: { observed: 1 } },
        risks: [{ status: 'observed' }],
        series: [{ riskNew: null }],
      })
      store.replaceSnapshot({
        project: 'p',
        commit: 'gap',
        algorithmVersion: 'v1',
        generatedAt: timestamp,
        payload: {
          parent: 'a',
          commit: 'gap',
          riskSummary: {
            summary: { active: 1 },
            assessments: [{ kind: 'god-module', evaluated: true }],
          },
        },
      })
      expect(architectureP1View(repo, 'p', 'gap')?.riskHistory).toBeUndefined()
    } finally {
      db.close()
    }
  })
})
