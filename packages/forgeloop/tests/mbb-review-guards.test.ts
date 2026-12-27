import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { SCHEMA } from '../src/records/db.js'
import {
  appendReview,
  reviewHistory,
  reviewKey,
  reviewedMappings,
  type SemanticReview,
} from '../src/records/architecture-semantic-reviews.js'

const project = 'demo'
const commit = 'a'.repeat(40)
const reviewAt = '2026-12-01T00:00:00Z'
const file = 'src/entry.ts'
const revised = 'src/core.ts'

it('filters stored review history by project, cutoff, actor and source and handles a missing table', ({
  onTestFinished,
}) => {
  const db = new DatabaseSync(':memory:')
  onTestFinished(() => db.close())
  db.exec(SCHEMA)
  const base: Omit<SemanticReview, 'revision'> = {
    id: 'rules.entry',
    version: 1,
    digest: 'd'.repeat(64),
    path: file,
    commit,
    action: 'confirm',
    target: revised,
    capability: 'delivery',
    component: 'engine',
    reason: 'manual',
    reviewedAt: reviewAt,
  }
  appendReview(db, project, base, { candidate: 'c'.repeat(64), sessionId: 'session-one' })
  expect(
    db.prepare('SELECT actor, source, candidate_digest FROM architecture_semantic_reviews').get(),
  ).toEqual({
    actor: 'web-session:session-one',
    source: 'architecture-mapping-review',
    candidate_digest: 'c'.repeat(64),
  })
  appendReview(
    db,
    'other',
    { ...base, reviewedAt: '2026-11-15T00:00:00Z' },
    { candidate: 'e'.repeat(64), sessionId: 'session-two' },
  )
  appendReview(
    db,
    project,
    {
      ...base,
      action: 'reject',
      target: file,
      capability: '',
      component: '',
      reason: 'no',
      reviewedAt: '2026-12-02T00:00:00Z',
    },
    { candidate: 'f'.repeat(64), sessionId: 'session-three' },
  )
  expect(reviewHistory(db, project, reviewAt)).toEqual([{ ...base, revision: 1 }])
  expect(reviewHistory(db, 'other', reviewAt)).toEqual([
    { ...base, reviewedAt: '2026-11-15T00:00:00Z', revision: 2 },
  ])
  expect(reviewHistory(db, project, '2026-11-30T00:00:00Z')).toEqual([])
  expect(reviewHistory(db, project, '2026-12-02T00:00:00Z').map((row) => row.revision)).toEqual([
    1, 3,
  ])
  db.prepare("UPDATE architecture_semantic_reviews SET actor='web-session:' WHERE revision=1").run()
  expect(reviewHistory(db, project, reviewAt)).toEqual([])
  db.prepare("UPDATE architecture_semantic_reviews SET source='untrusted' WHERE revision=3").run()
  expect(reviewHistory(db, project, '2026-12-03T00:00:00Z')).toEqual([])
  db.exec('DROP TABLE architecture_semantic_reviews')
  expect(reviewHistory(db, project, '2026-12-03T00:00:00Z')).toEqual([])
})

it('builds stable review keys and confirmed mapping contracts while ignoring rejected decisions', () => {
  const key = { id: 'rules.entry', version: 2, digest: 'd'.repeat(64), path: file }
  expect(reviewKey(key)).toBe(JSON.stringify(['rules.entry', 2, key.digest, 'src/entry.ts']))
  expect(reviewKey({ ...key, id: 'rules.other' })).not.toBe(reviewKey(key))
  expect(reviewKey({ ...key, version: 3 })).not.toBe(reviewKey(key))
  expect(reviewKey({ ...key, digest: 'e'.repeat(64) })).not.toBe(reviewKey(key))
  expect(reviewKey({ ...key, path: revised })).not.toBe(reviewKey(key))
  const decision: SemanticReview = {
    ...key,
    revision: 3,
    commit,
    action: 'confirm',
    target: revised,
    capability: 'delivery',
    component: 'engine',
    reason: 'manual',
    reviewedAt: reviewAt,
  }
  expect(reviewedMappings({ ...decision, action: 'reject' })).toEqual([])
  const evidence = ['review:3@' + commit, 'digest:' + key.digest]
  expect(reviewedMappings(decision)).toEqual([
    {
      from: { kind: 'requirement', id: 'rules.entry' },
      to: { kind: 'file', path: revised },
      basis: 'confirmed-formal',
      declaredIn: { entryId: 'rules.entry', version: 2 },
      requirementIds: ['rules.entry'],
      evidence,
    },
    {
      from: { kind: 'component', id: 'engine' },
      to: { kind: 'file', path: revised },
      basis: 'confirmed-formal',
      declaredIn: { entryId: 'rules.entry', version: 2 },
      requirementIds: ['rules.entry'],
      evidence,
    },
    {
      from: { kind: 'capability', id: 'delivery' },
      to: { kind: 'component', id: 'engine' },
      basis: 'confirmed-formal',
      declaredIn: { entryId: 'rules.entry', version: 2 },
      requirementIds: ['rules.entry'],
      evidence,
    },
  ])
})
