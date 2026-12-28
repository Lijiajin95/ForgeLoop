import { describe, expect, it } from 'vitest'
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

describe('P1 observed risk transitions', () => {
  it('separates rolling exits from source changes and leaves historical gaps unclassified', () => {
    const kind = 'high-churn-shared-module'
    const start = {
      ...point('a', null),
      evaluated: [kind],
      samples: [{ ...sample('new'), kind, commits: ['old'] }],
    }
    const end = {
      ...point('b', 'a'),
      evaluated: [kind],
      samples: [{ ...sample('resolved'), kind }],
    }
    const rolling = { ...end, productionChanged: false, expiredCommit: 'old' }
    expect(riskHistory([start, rolling]).events.at(-1)).toMatchObject({
      state: 'resolved',
      reason: 'window-roll',
    })
    expect(
      riskHistory([start, { ...rolling, productionChanged: true }]).events.at(-1),
    ).toMatchObject({ reason: 'mixed-inputs' })
    expect(
      riskHistory([start, { ...end, productionChanged: true, expiredCommit: undefined }]).events.at(
        -1,
      ),
    ).toMatchObject({ reason: 'source-change' })
    expect(
      riskHistory([start, { ...rolling, expiredCommit: 'unrelated' }]).events.at(-1),
    ).toMatchObject({ reason: 'unknown' })
    expect(riskHistory([start, end]).events.at(-1)).toMatchObject({ reason: 'unknown' })
    expect(riskHistory([start, { ...rolling, method: 'v2' }]).events.at(-1)).toMatchObject({
      state: 'incomparable',
      reason: 'method-change',
    })
    expect(
      riskHistory([
        start,
        { ...rolling, samples: [{ ...sample('resolved'), kind, identified: false }] },
      ]).events.at(-1),
    ).toMatchObject({ state: 'incomparable', reason: 'identity-gap' })
  })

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
})

describe('P1 risk history evidence', () => {
  it('keeps unknown kinds, inactive first appearances and invalid status transitions incomparable', () => {
    const unknownKind = riskHistory([
      { ...point('a', null, sample('new')), evaluated: ['god-module', 'unknown-kind'] },
      {
        ...point('b', 'a', { ...sample('persisting'), kind: 'unknown-kind' }),
        evaluated: ['god-module', 'unknown-kind'],
      },
    ])
    expect(unknownKind.events.map((event) => event.state)).toEqual(['observed'])
    expect(unknownKind.instances[0]).toMatchObject({ last: 'b', state: 'persisting' })
    expect(riskHistory([point('a', null, sample('resolved'))]).events[0]?.state).toBe(
      'incomparable',
    )
    for (const next of [
      point('b', 'wrong-parent', sample('new')),
      point('b', 'a', { ...sample('new'), identified: false }),
      point('b', 'a', sample('persisting')),
    ]) {
      expect(riskHistory([point('a', null), next]).events.at(-1)?.state).toBe('incomparable')
    }
    expect(
      riskHistory([
        point('a', null, sample('new')),
        point('b', 'a', sample('incomparable')),
      ]).events.at(-1)?.state,
    ).toBe('incomparable')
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
      ] as const) {
        const payload = {
          parent,
          commit,
          committedAt: timestamp,
          algorithmVersion: 'v1',
          riskAlgorithm: { id: 'risks', version: '1' },
          riskSummary: {
            summary: { active: status === 'resolved' ? 0 : 1 },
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
        const value = {
          ...sample(status),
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

  it('filters non-string commit identities from stored risk evidence', () => {
    const db = Database.open(':memory:')
    try {
      const repo = new Repository(db)
      const store = repo.architectureP1
      const timestamp = '2026-12-21T12:00:00.000Z'
      for (const [commit, parent, status] of [
        ['a', null, 'new'],
        ['b', 'a', 'resolved'],
      ] as const) {
        store.replaceSnapshot({
          project: 'p',
          commit,
          algorithmVersion: 'v1',
          generatedAt: timestamp,
          payload: {
            parent,
            commit,
            committedAt: timestamp,
            algorithmVersion: 'v1',
            riskAlgorithm: { id: 'risks', version: '1' },
            riskNew: 0,
            riskSummary: {
              summary: { active: status === 'resolved' ? 0 : 1 },
              assessments: [{ kind: 'god-module', evaluated: true }],
            },
          },
        })
        const value = {
          ...sample(status),
          detectionObject: 'src/a.ts',
          files: ['src/a.ts'],
          thresholds: { sloc: 800 },
          commits: ['a', 7, 'b'],
        }
        db.handle
          .prepare(
            `INSERT INTO architecture_risk_instances(project,commit_sha,finding_id,kind,detection_object,status,classification,observed_at,payload_json)
        VALUES ('p',?,?,?,?,?,'candidate-risk',?,?)`,
          )
          .run(commit, value.id, value.kind, value.object, status, timestamp, JSON.stringify(value))
      }
      const view = architectureP1View(repo, 'p', 'b')
      expect(view?.riskHistory).toBeDefined()
      expect(view?.riskHistory?.events).toHaveLength(2)
    } finally {
      db.close()
    }
  })

  it('maps worsening history to persisting and counts multiple new risks per commit', () => {
    const db = Database.open(':memory:')
    try {
      const repo = new Repository(db)
      const store = repo.architectureP1
      const timestamp = '2026-12-21T12:00:00.000Z'
      const risks = [
        { id: 'god-module::src/a.ts', object: 'src/a.ts', sloc: 800 },
        { id: 'god-module::src/b.ts', object: 'src/b.ts', sloc: 1000 },
      ]
      for (const frame of [
        { commit: 'a', parent: null, status: '', active: 0, offset: 0 },
        { commit: 'b', parent: 'a', status: 'new', active: 2, offset: 0 },
        { commit: 'c', parent: 'b', status: 'persisting', active: 2, offset: 100 },
      ]) {
        store.replaceSnapshot({
          project: 'p',
          commit: frame.commit,
          algorithmVersion: 'v1',
          generatedAt: timestamp,
          payload: {
            parent: frame.parent,
            commit: frame.commit,
            committedAt: timestamp,
            algorithmVersion: 'v1',
            riskAlgorithm: { id: 'risks', version: '1' },
            riskNew: 0,
            riskSummary: {
              summary: { active: frame.active },
              assessments: [{ kind: 'god-module', evaluated: true }],
            },
          },
        })
        if (frame.status === '') continue
        for (const risk of risks) {
          const value = {
            id: risk.id,
            kind: 'god-module',
            object: risk.object,
            status: frame.status,
            thresholds: { sloc: 800 },
            evidence: { sloc: risk.sloc + frame.offset },
            files: [risk.object],
          }
          db.handle
            .prepare(
              `INSERT INTO architecture_risk_instances(project,commit_sha,finding_id,kind,detection_object,status,classification,observed_at,payload_json)
               VALUES ('p',?,?,?,?,?,'candidate-risk',?,?)`,
            )
            .run(
              frame.commit,
              value.id,
              value.kind,
              value.object,
              frame.status,
              timestamp,
              JSON.stringify(value),
            )
        }
      }
      const view = architectureP1View(repo, 'p', 'c')
      expect(view?.riskHistory?.events.map((event) => event.state)).toEqual([
        'new',
        'new',
        'worsening',
        'worsening',
      ])
      expect(view?.risks.map((risk) => risk.status)).toEqual(['persisting', 'persisting'])
      expect(view?.series.map((point) => point.riskNew)).toEqual([null, 2, 0])
    } finally {
      db.close()
    }
  })
})
