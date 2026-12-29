import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { deflateSync, inflateSync } from 'node:zlib'
import ts from 'typescript'
import { isRecord } from './runtime.ts'
import type { EvolutionFileChange } from '../../../packages/forgeloop/src/domain/architecture-evolution.ts'
import type { P1FactCache, P1CommitFacts, SourceFacts } from '../architecture-p1.ts'

type StoredFacts = Omit<P1CommitFacts, 'files' | 'changes' | 'signals'> & {
  readonly keys: readonly string[]
}

function digest(scope: string, key: string, bytes: Uint8Array) {
  return createHash('sha256').update(scope).update(key).update(bytes).digest('hex')
}

export function analysisScope(policy: string, project: string, root: string) {
  const hash = createHash('sha256').update(
    JSON.stringify([project, root, policy, ts.version, process.versions.node]),
  )
  if (import.meta.filename.endsWith('.ts')) {
    for (const file of [
      '../architecture-p1.ts',
      '../architecture-commits.ts',
      './architecture.ts',
      './architecture-complexity.ts',
      './architecture-risk-signals.ts',
      './architecture-risk-evidence.ts',
      './architecture-semantic-risk.ts',
      './architecture-measurements.ts',
      './architecture-source-facts.ts',
      './architecture-observed-source.ts',
      '../../../packages/forgeloop/src/domain/architecture-evolution.ts',
      '../../../packages/forgeloop/src/domain/architecture-propagation.ts',
      '../../../packages/forgeloop/src/domain/architecture-reachability.ts',
      '../../../packages/forgeloop/src/domain/architecture-declarations.ts',
      '../../../packages/forgeloop/src/domain/architecture-risks.ts',
      '../../../packages/forgeloop/src/domain/architecture-decoupling.ts',
    ]) {
      hash.update(readFileSync(new URL(file, import.meta.url)))
    }
  }
  return hash.update(readFileSync(import.meta.filename)).digest('hex')
}

function validFile(value: unknown): value is SourceFacts {
  if (!isRecord(value)) return false
  const raw = value['complexity']
  const signals = value['signals']
  return (
    isRecord(raw) &&
    typeof raw['path'] === 'string' &&
    Array.isArray(raw['functions']) &&
    raw['functionCount'] === raw['functions'].length &&
    isRecord(raw['cyclomatic']) &&
    isRecord(raw['cognitive']) &&
    isRecord(signals) &&
    signals['path'] === raw['path'] &&
    ['errors', 'machines', 'guards', 'actions'].every((name) => Array.isArray(signals[name]))
  )
}
function validChange(raw: unknown): raw is EvolutionFileChange {
  return (
    isRecord(raw) &&
    typeof raw['path'] === 'string' &&
    typeof raw['status'] === 'string' &&
    ['added', 'modified', 'deleted', 'renamed'].includes(raw['status'])
  )
}
function validFacts(raw: unknown): raw is StoredFacts {
  return (
    isRecord(raw) &&
    typeof raw['sha'] === 'string' &&
    Array.isArray(raw['keys']) &&
    raw['keys'].every((key: unknown) => typeof key === 'string') &&
    Array.isArray(raw['graph']) &&
    raw['graph'].length === raw['keys'].length &&
    isRecord(raw['evaluatorDigests']) &&
    isRecord(raw['addedRanges'])
  )
}

function restore(cache: P1FactCache, key: string, value: unknown) {
  if (key.startsWith('file:') && validFile(value)) cache.sourceFacts.set(key.slice(5), value)
  if (key.startsWith('git:') && Array.isArray(value) && value.every(validChange))
    cache.changes.set(key.slice(4), value)
  if (key.startsWith('tree:') && validFacts(value) && value.sha === key.slice(5))
    cache.snapshots.set(value.sha, value)
}

export function loadFacts(path: string, project: string, scope: string, cache: P1FactCache) {
  if (cache.scope !== scope) {
    cache.changes.clear()
    cache.facts.clear()
    cache.sourceFacts.clear()
    cache.snapshots.clear()
    cache.scope = scope
  }
  cache.used.clear()
  cache.cacheHits = { snapshots: 0, changes: 0, files: 0 }
  if (!existsSync(path)) return
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    if (
      !db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='architecture_p1_cache'")
        .get()
    )
      return
    const select = db.prepare(
      'SELECT cache_key,checksum,payload FROM architecture_p1_cache WHERE project=? AND scope=?',
    )
    for (const row of select.iterate(project, scope)) {
      const bytes = row['payload']
      const key = row['cache_key']
      if (
        typeof key !== 'string' ||
        !(bytes instanceof Uint8Array) ||
        digest(scope, key, bytes) !== row['checksum']
      )
        continue
      try {
        const raw: unknown = JSON.parse(
          inflateSync(bytes, { maxOutputLength: 32 * 1024 * 1024 }).toString('utf8'),
        )
        restore(cache, key, raw)
      } catch {
        continue
      }
    }
  } finally {
    db.close()
  }
}

export function storeFacts(db: DatabaseSync, project: string, cache: P1FactCache) {
  db.prepare('DELETE FROM architecture_p1_cache WHERE project=?').run(project)
  const insert = db.prepare(
    'INSERT INTO architecture_p1_cache(project,scope,cache_key,checksum,payload) VALUES(?,?,?,?,?)',
  )
  function put(key: string, value: unknown) {
    const bytes = deflateSync(JSON.stringify(value), { level: 1 })
    insert.run(project, cache.scope, key, digest(cache.scope, key, bytes), bytes)
  }
  const files = new Set<string>()
  for (const sha of cache.used) {
    const changes = cache.changes.get(sha)
    if (changes) put('git:' + sha, changes)
    const snapshot = cache.snapshots.get(sha)
    if (!snapshot) continue
    put('tree:' + sha, snapshot)
    for (const key of snapshot.keys) files.add(key)
  }
  for (const key of files) {
    const file = cache.sourceFacts.get(key)
    if (file) put('file:' + key, file)
  }
}

export type { StoredFacts }
