import { it, expect } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { ArchitectureP1Store, ARCHITECTURE_P1_SCHEMA } from '../src/records/architecture-p1.js'
import { evaluateWeightedPropagationCost } from '../src/domain/architecture-evolution.js'

it('keeps large window details lossless and reads plain historical rows on the same connection', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec(ARCHITECTURE_P1_SCHEMA)
    const store = new ArchitectureP1Store(db)
    const nodes = Array.from({ length: 100 }, (_, i) => ({
      path: 'packages/forgeloop/src/domain/module-' + i + '.ts',
      dependsOn: [],
    }))
    const sha = 'a'.repeat(40)
    const report = evaluateWeightedPropagationCost({
      commits: [
        {
          sha,
          committedAt: '2026-12-01T00:00:00Z',
          files: nodes.map(({ path }) => ({ path, status: 'added', added: 3, removed: 0 })),
        },
      ],
      cutoff: sha,
      window: { kind: 'commits', count: 1 },
      graphSnapshots: [{ commit: sha, nodes }],
    })
    const prior = JSON.stringify(report)
    expect(report.files).toHaveLength(100)
    db.prepare('INSERT INTO architecture_weighted_propagation VALUES(?,?,?,?,?,?)').run(
      'p',
      sha,
      'legacy',
      'v1',
      'measured',
      prior,
    )
    store.replaceWeightedPropagation('p', sha, 'recent', report)
    expect(store.weightedPropagation('p', sha, 'recent')).toEqual(
      store.weightedPropagation('p', sha, 'legacy'),
    )
    const size = db
      .prepare(
        "SELECT length(payload_json) n FROM architecture_weighted_propagation WHERE window_key='recent'",
      )
      .get()
    expect(size?.['n']).toBeLessThan(prior.length * 0.75)
    db.exec(
      "UPDATE architecture_weighted_propagation SET payload_json=json_set(payload_json,'$.deflateV1','broken') WHERE window_key='recent'",
    )
    expect(() => store.weightedPropagation('p', sha, 'recent')).toThrow('损坏')
  } finally {
    db.close()
  }
})
