import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { libraryStamp, missingMainline } from '../src/records/architecture-mainline.js'
import { neededPoints } from '../src/runtime/architecture-mainline.js'

const project = 'example'
const tip = 'a'.repeat(40)
const other = 'b'.repeat(40)
const at = '2026-01-01T00:00:00.000Z'

function digest(value: string): string {
  return value.repeat(64)
}

let db: Database

beforeEach(() => {
  db = Database.open(':memory:')
})

afterEach(() => {
  db.close()
})

function point() {
  return { sha: tip, parent: null, at, key: 'key-tip' }
}

function measurement(commit = tip) {
  return {
    commit,
    parentCommit: null,
    committedAt: at,
    policySha256: digest('a'),
    checkerSha256: digest('b'),
    measurementSha256: digest('c'),
    observations: { 'scan-coverage': 1 },
    metrics: { modules: 2, dependencyEdges: 1, crossLayerEdges: 0 },
    fitnessFunctions: ['layers', 'cycles', 'coverage', 'budget'].map((id) => ({
      id,
      status: 'passed',
      observed: 0,
      threshold: 0,
    })),
  }
}

function snapshot(
  evaluatorDigests = {
    policySha256: digest('a'),
    checkerSha256: digest('b'),
    measurementSha256: digest('c'),
  },
) {
  return {
    commit: tip,
    parent: null,
    syncInput: 'key-tip',
    evaluatorDigests,
    fileCount: 2,
  }
}

function store(payload: unknown, snapshotPayload: unknown = snapshot()) {
  db.handle
    .prepare(
      'INSERT INTO architecture_p1_snapshots (project, commit_sha, algorithm_version, generated_at, payload_json) VALUES (?,?,?,?,?)',
    )
    .run(project, tip, 'v1', at, JSON.stringify(snapshotPayload))
  db.handle
    .prepare(
      'INSERT INTO architecture_commit_points (project, position, commit_sha, payload_json) VALUES (?,?,?,?)',
    )
    .run(project, 0, tip, JSON.stringify(payload))
}

describe('mainline evidence completeness', () => {
  it('counts a historical confirmation in the library stamp only while it was active', () => {
    const before = libraryStamp(db.handle, project)
    db.handle
      .prepare(
        'INSERT INTO architecture_confirmation_history (entry_id, version, body_sha256, confirmed_by, confirmed_at, replaced_at) VALUES (?,?,?,?,?,?)',
      )
      .run('rules.ship', 1, digest('d'), 'owner', '2026-01-03T00:00:00Z', '2026-01-05T00:00:00Z')
    const withHistory = libraryStamp(db.handle, project)

    expect(withHistory.all).not.toBe(before.all)
    const beforeCutoff = withHistory.at('2026-01-02T00:00:00Z')
    const inside = withHistory.at('2026-01-04T00:00:00Z')
    const after = withHistory.at('2026-01-05T00:00:00Z')
    expect(inside).not.toBe(beforeCutoff)
    expect(inside).not.toBe(after)
    expect(beforeCutoff).toBe(after)
  })

  it('requests a fresh measurement when the stored point identity no longer matches the mainline commit', () => {
    store(measurement(other))

    expect(missingMainline(db.handle, project, [point()])).toEqual([point()])
  })

  it('requests a fresh measurement when evaluator digests no longer match the recorded measurement', () => {
    store(
      measurement(),
      snapshot({
        policySha256: digest('f'),
        checkerSha256: digest('b'),
        measurementSha256: digest('c'),
      }),
    )

    expect(missingMainline(db.handle, project, [point()])).toEqual([point()])
  })

  it('treats an empty mainline target as nothing to collect', () => {
    const repo = new Repository(db)
    try {
      const target = {
        points: [],
        head: tip,
        policyHash: digest('e'),
        library: libraryStamp(db.handle, project).all,
      }
      expect(neededPoints(repo, project, target)).toEqual([])
    } finally {
      repo.close()
    }
  })
})
