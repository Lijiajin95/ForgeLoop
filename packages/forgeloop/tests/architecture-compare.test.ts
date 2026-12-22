import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Database } from '../src/records/db.js'
import { ArchitectureMetricsStore } from '../src/records/architecture-metrics.js'
import { compareCommitPoints, parseRenameStatus } from '../../../scripts/ts/architecture-compare.ts'

let root = ''
let db: Database
let store: ArchitectureMetricsStore

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-architecture-compare-'))
  db = Database.open(join(root, 'records.sqlite'))
  store = new ArchitectureMetricsStore(db.handle)
})

afterEach(() => {
  db.close()
  rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function node(path: string, layer: string, dependsOn: readonly string[]) {
  return { path, layer, dependsOn }
}

function point(graph: readonly ReturnType<typeof node>[], digests = {}) {
  return {
    libraryGraph: graph,
    policySha256: 'a'.repeat(64),
    checkerSha256: 'b'.repeat(64),
    measurementSha256: 'c'.repeat(64),
    ...digests,
  }
}

describe('architecture commit comparison', () => {
  it('parses git name-status output with confirmed renames and added/deleted paths', () => {
    const status = parseRenameStatus(
      'R100\0src/old.ts\0src/new.ts\0M\0src/changed.ts\0A\0src/added.ts\0D\0src/gone.ts\0',
    )
    expect(status).toEqual({
      renames: { 'src/old.ts': 'src/new.ts' },
      modified: ['src/changed.ts'],
      added: ['src/added.ts'],
      deleted: ['src/gone.ts'],
    })
  })

  it('compares any two evaluated commits with a fixed common set and records it in SQLite', () => {
    const baseGraph = [
      node('a.ts', 'domain', ['b.ts']),
      node('b.ts', 'domain', []),
      node('c.ts', 'runtime', ['a.ts']),
    ]
    const targetGraph = [
      node('a.ts', 'domain', ['b.ts']),
      node('b.ts', 'domain', []),
      node('c.ts', 'runtime', ['a.ts']),
      node('d.ts', 'domain', ['a.ts']),
    ]
    const comparison = compareCommitPoints({
      base: point(baseGraph),
      target: point(targetGraph),
      baseCommit: '1'.repeat(40),
      targetCommit: '2'.repeat(40),
      renameStatus: { renames: {}, added: ['d.ts'], deleted: [], modified: ['a.ts'] },
    })
    expect(comparison.comparable).toBe(true)
    expect(comparison.result).toMatchObject({
      status: 'measured',
      commonModuleCount: 3,
      addedModuleCount: 1,
      removedModuleCount: 0,
      baselineFixedReachablePairs: 6,
      targetFixedReachablePairs: 6,
      pcFixedDelta: 0,
      addedReachablePairCount: 0,
      removedReachablePairCount: 0,
    })
    store.recordComparison({
      project: 'p',
      baseCommit: comparison.baseCommit,
      targetCommit: comparison.targetCommit,
      algorithmVersion: comparison.algorithmVersion,
      status: comparison.result.status,
      payload: comparison,
      createdAt: '2026-12-22T10:00:00.000Z',
    })
    store.recordComparison({
      project: 'p',
      baseCommit: comparison.baseCommit,
      targetCommit: comparison.targetCommit,
      algorithmVersion: comparison.algorithmVersion,
      status: comparison.result.status,
      payload: comparison,
      createdAt: '2026-12-22T10:01:00.000Z',
    })
    expect(store.comparisons('p')).toHaveLength(1)
    expect(store.comparisons('p', comparison.targetCommit)[0]).toMatchObject({
      baseCommit: comparison.baseCommit,
      targetCommit: comparison.targetCommit,
      algorithmVersion: 'fixed-set-pc-v1',
      status: 'measured',
      createdAt: '2026-12-22T10:01:00.000Z',
    })
    expect(store.comparisons('other')).toEqual([])
  })

  it('marks checker/measurement drift as not comparable and missing graphs as missing rather than zero', () => {
    const graph = [node('a.ts', 'domain', [])]
    const drifted = compareCommitPoints({
      base: point(graph),
      target: point(graph, { checkerSha256: 'd'.repeat(64) }),
      baseCommit: '1'.repeat(40),
      targetCommit: '2'.repeat(40),
      renameStatus: { renames: {}, added: [], deleted: [], modified: [] },
    })
    expect(drifted.comparable).toBe(false)
    const incomplete = compareCommitPoints({
      base: { policySha256: null },
      target: point(graph),
      baseCommit: '1'.repeat(40),
      targetCommit: '2'.repeat(40),
      renameStatus: { renames: {}, added: [], deleted: [], modified: [] },
    })
    expect(incomplete.result.status).toBe('missing')
    expect(incomplete.result.pcFixedBaseline).toBeNull()
    expect(incomplete.result.commonModuleCount).toBeNull()
  })
})
