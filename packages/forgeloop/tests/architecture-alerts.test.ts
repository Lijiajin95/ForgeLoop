import { describe, expect, it } from 'vitest'
import { architectureAlerts } from '../src/domain/architecture-alerts.js'
import {
  riskHistory,
  type RiskFrame,
  type RiskHistory,
  type RiskSample,
} from '../src/domain/architecture-risk-history.js'

type HistoryEvent = RiskHistory['events'][number]

function historyWith(events: readonly HistoryEvent[]): RiskHistory {
  return {
    counts: {
      observed: 0,
      new: 0,
      resolved: 0,
      reappeared: 0,
      worsening: 0,
      improving: 0,
      mixed: 0,
      unobserved: 0,
      incomparable: 0,
    },
    events: [...events],
    instances: [],
    latest: { new: 0, resolved: 0, reappeared: 0 },
  }
}

function riskEvent(
  id: string,
  state: HistoryEvent['state'],
  commit: string,
  changes: HistoryEvent['changes'] = [],
): HistoryEvent {
  const separator = id.indexOf('::')
  const kind = separator === -1 ? id : id.slice(0, separator)
  const object = separator === -1 ? id : id.slice(separator + 2)
  return { id, kind, object, state, commit, changes }
}

function sample(status: string, sloc = 900, cyclomaticTotal?: number): RiskSample {
  const evidence: Record<string, unknown> = { sloc }
  if (cyclomaticTotal !== undefined) evidence['cyclomaticTotal'] = cyclomaticTotal
  return {
    id: 'god-module::src/a.ts',
    object: 'src/a.ts',
    kind: 'god-module',
    status,
    thresholds: 'v1',
    evidence,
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

describe('architectureAlerts', () => {
  it('returns zeros and no items for an empty history', () => {
    expect(architectureAlerts(historyWith([]), 'target')).toEqual({
      added: 0,
      worsened: 0,
      reappeared: 0,
      resolved: 0,
      incomparable: 0,
      items: [],
    })
  })

  it('counts only real alert states at the target commit, keeps resolved and incomparable counts, and sorts by severity then id', () => {
    const history = historyWith([
      riskEvent('god-module::src/other.ts', 'reappeared', 'side'),
      riskEvent('god-module::src/b.ts', 'new', 'target'),
      riskEvent('god-module::src/a.ts', 'new', 'target', [
        { key: 'sloc', before: 800, after: 820 },
      ]),
      riskEvent('god-module::src/z.ts', 'worsening', 'target', [
        { key: 'sloc', before: 900, after: 980 },
        { key: 'functionCount', before: 30, after: 40 },
      ]),
      riskEvent('god-module::src/y.ts', 'reappeared', 'target'),
      riskEvent('god-module::src/r.ts', 'resolved', 'target'),
      riskEvent('god-module::src/i.ts', 'incomparable', 'target'),
      riskEvent('god-module::src/o.ts', 'observed', 'target'),
      riskEvent('god-module::src/p.ts', 'improving', 'target', [
        { key: 'sloc', before: 950, after: 900 },
      ]),
      riskEvent('god-module::src/m.ts', 'mixed', 'target', [
        { key: 'sloc', before: 900, after: 950 },
        { key: 'cyclomaticTotal', before: 200, after: 180 },
      ]),
      riskEvent('god-module::src/u.ts', 'unobserved', 'target'),
      riskEvent('god-module::src/s.ts', 'persisting', 'target'),
    ])

    const result = architectureAlerts(history, 'target')

    expect(result.added).toBe(2)
    expect(result.worsened).toBe(1)
    expect(result.reappeared).toBe(1)
    expect(result.resolved).toBe(1)
    expect(result.incomparable).toBe(1)
    expect(result.items.map((item) => item.id)).toEqual([
      'god-module::src/y.ts',
      'god-module::src/z.ts',
      'god-module::src/a.ts',
      'god-module::src/b.ts',
    ])
    expect(result.items[1]).toEqual({
      id: 'god-module::src/z.ts',
      kind: 'god-module',
      object: 'src/z.ts',
      state: 'worsening',
      changes: [
        { key: 'sloc', before: 900, after: 980 },
        { key: 'functionCount', before: 30, after: 40 },
      ],
    })
    expect(result.items[2]?.changes).toEqual([{ key: 'sloc', before: 800, after: 820 }])
    expect(result.items[0]?.changes).toEqual([])
    expect(result.items.some((item) => item.id.endsWith('/r.ts'))).toBe(false)
    expect(result.items.some((item) => item.id.endsWith('/i.ts'))).toBe(false)
    expect(result.items.some((item) => item.id.endsWith('/m.ts'))).toBe(false)
  })

  it('ignores events from other commits', () => {
    const history = historyWith([
      riskEvent('god-module::src/a.ts', 'new', 'before'),
      riskEvent('god-module::src/b.ts', 'worsening', 'after'),
      riskEvent('god-module::src/r.ts', 'resolved', 'third'),
    ])
    expect(architectureAlerts(history, 'missing')).toEqual({
      added: 0,
      worsened: 0,
      reappeared: 0,
      resolved: 0,
      incomparable: 0,
      items: [],
    })
    expect(architectureAlerts(history, 'before')).toMatchObject({
      added: 1,
      worsened: 0,
      items: [{ id: 'god-module::src/a.ts', state: 'new' }],
    })
    expect(architectureAlerts(history, 'after')).toMatchObject({
      added: 0,
      worsened: 1,
      items: [{ id: 'god-module::src/b.ts', state: 'worsening' }],
    })
    expect(architectureAlerts(history, 'third')).toMatchObject({
      added: 0,
      worsened: 0,
      resolved: 1,
      items: [],
    })
  })

  it('deduplicates repeated identities at the target commit and keeps the strongest alert', () => {
    const sharedChanges = [{ key: 'sloc', before: 900, after: 960 }]
    const history = historyWith([
      riskEvent('god-module::src/a.ts', 'new', 'target', sharedChanges),
      riskEvent('god-module::src/a.ts', 'worsening', 'target', sharedChanges),
      riskEvent('god-module::src/a.ts', 'reappeared', 'target'),
      riskEvent('god-module::src/r.ts', 'resolved', 'target'),
      riskEvent('god-module::src/r.ts', 'resolved', 'target'),
      riskEvent('god-module::src/i.ts', 'incomparable', 'target'),
      riskEvent('god-module::src/i.ts', 'incomparable', 'target'),
    ])
    const before = JSON.stringify(history)

    const result = architectureAlerts(history, 'target')

    expect(result.reappeared).toBe(1)
    expect(result.added).toBe(0)
    expect(result.worsened).toBe(0)
    expect(result.resolved).toBe(1)
    expect(result.incomparable).toBe(1)
    expect(result.items).toHaveLength(1)
    expect(result.items[0]?.state).toBe('reappeared')
    expect(result.items[0]?.changes).toEqual([])
    expect(JSON.stringify(history)).toBe(before)
  })

  it('returns copied change details so callers cannot mutate the source history', () => {
    const event = riskEvent('god-module::src/a.ts', 'worsening', 'target', [
      { key: 'sloc', before: 900, after: 950 },
    ])
    const history = historyWith([event])

    const result = architectureAlerts(history, 'target')

    expect(result.items[0]?.changes[0]).not.toBe(event.changes[0])
    expect(result.items[0]?.changes).not.toBe(event.changes)
    expect(result.items[0]?.changes).toEqual([{ key: 'sloc', before: 900, after: 950 }])
  })

  it('derives alerts from a real risk history lifecycle', () => {
    const history = riskHistory([
      point('a', null, sample('new', 900)),
      point('b', 'a', sample('persisting', 950)),
      point('c', 'b', sample('persisting', 920)),
      point('d', 'c', sample('resolved')),
      point('e', 'd', sample('resolved')),
      point('f', 'e', sample('reappeared', 930)),
      point('g', 'f', sample('persisting', 960)),
    ])

    expect(architectureAlerts(history, 'a')).toEqual({
      added: 0,
      worsened: 0,
      reappeared: 0,
      resolved: 0,
      incomparable: 0,
      items: [],
    })
    expect(architectureAlerts(history, 'b')).toMatchObject({
      added: 0,
      worsened: 1,
      reappeared: 0,
      resolved: 0,
      items: [
        {
          id: 'god-module::src/a.ts',
          kind: 'god-module',
          object: 'src/a.ts',
          state: 'worsening',
          changes: [{ key: 'sloc', before: 900, after: 950 }],
        },
      ],
    })
    expect(architectureAlerts(history, 'c')).toMatchObject({
      added: 0,
      worsened: 0,
      reappeared: 0,
      resolved: 0,
      incomparable: 0,
      items: [],
    })
    expect(architectureAlerts(history, 'd')).toMatchObject({
      added: 0,
      worsened: 0,
      reappeared: 0,
      resolved: 1,
      incomparable: 0,
      items: [],
    })
    expect(architectureAlerts(history, 'e')).toMatchObject({
      resolved: 0,
      items: [],
    })
    expect(architectureAlerts(history, 'f')).toEqual({
      added: 0,
      worsened: 0,
      reappeared: 1,
      resolved: 0,
      incomparable: 0,
      items: [
        {
          id: 'god-module::src/a.ts',
          kind: 'god-module',
          object: 'src/a.ts',
          state: 'reappeared',
          changes: [],
        },
      ],
    })
    expect(architectureAlerts(history, 'g')).toMatchObject({
      added: 0,
      worsened: 1,
      reappeared: 0,
      resolved: 0,
      items: [
        {
          id: 'god-module::src/a.ts',
          state: 'worsening',
          changes: [{ key: 'sloc', before: 930, after: 960 }],
        },
      ],
    })
  })

  it('reports mixed-direction changes as incomparable lifecycle events without alert items', () => {
    const history = riskHistory([
      point('a', null, sample('new', 900, 200)),
      point('b', 'a', sample('persisting', 950, 180)),
      point('c', 'b', { ...sample('persisting', 960, 170), thresholds: 'v2' }),
    ])
    expect(architectureAlerts(history, 'b')).toEqual({
      added: 0,
      worsened: 0,
      reappeared: 0,
      resolved: 0,
      incomparable: 0,
      items: [],
    })
    expect(architectureAlerts(history, 'c')).toEqual({
      added: 0,
      worsened: 0,
      reappeared: 0,
      resolved: 0,
      incomparable: 1,
      items: [],
    })
  })
})
