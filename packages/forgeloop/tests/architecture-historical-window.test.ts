import { it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { compareRange } from '../../../scripts/ts/architecture-compare.ts'
import { collectArchitectureP1 } from '../../../scripts/ts/architecture-p1.ts'
import { ArchitectureP1Store } from '../src/records/architecture-p1.js'

function initialHistory(root: string, git: (...args: string[]) => string, src: string) {
  git('init', '-q')
  git('config', 'user.name', 'fixture')
  git('config', 'user.email', 'fixture@example.test')
  mkdirSync(join(root, src), { recursive: true })
  mkdirSync(join(root, 'contracts'))
  writeFileSync(
    join(root, 'contracts/architecture.json'),
    JSON.stringify({
      schema_version: 3,
      runtime: { package: 'packages/forgeloop' },
      layers: [{ name: 'entry', path: src, may_import: [] }],
    }),
  )
  writeFileSync(join(root, 'packages/forgeloop/package.json'), '{}')
  writeFileSync(join(root, src, 'a.ts'), 'export function a(){return 1}\n')
  git('add', '.')
  git('commit', '-qm', 'first')
  const a = git('rev-parse', 'HEAD')
  writeFileSync(join(root, src, 'b.ts'), "export {a} from './a.js'\n")
  git('add', '.')
  git('commit', '-qm', 'caller')
  const b = git('rev-parse', 'HEAD')

  return { a, b }
}

it('recomputes impact for unchanged source and gives older commits their own bounded windows', () => {
  const root = mkdtempSync(join(tmpdir(), 'mbb-history-'))
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  const src = 'packages/forgeloop/src'
  try {
    const { a, b } = initialHistory(root, git, src)
    const result = compareRange(root, a, b)
    expect(result.result).toMatchObject({ commonModuleCount: 1, pcFixedDelta: 0 })
    expect(result.range?.evolution.window.selectedCommits).toEqual([b])
    expect(result.range?.propagation.effectiveProductionCommitCount).toBe(1)
    expect(compareRange(root, b, a).range).toBeNull()
    const databasePath = join(root, 'test.sqlite')
    const run = (ref: string, project = 'test') =>
      collectArchitectureP1({ root, databasePath, project, ref, limit: 90 })
    const cold = run(b)
    const hot = run(b)
    expect(hot.cacheHits).toMatchObject({ snapshots: 2, changes: 2 })
    expect(hot.refSummary).toEqual(cold.refSummary)
    expect(run(b, 'another').cacheHits.snapshots).toBe(0)
    writeFileSync(join(root, src, 'c.ts'), "export {a} from './a.js'\n")
    git('add', 'packages')
    git('commit', '-qm', 'more callers')
    const c = git('rev-parse', 'HEAD')
    expect(run(c).cacheHits.snapshots).toBe(2)
    const corrupt = new DatabaseSync(databasePath)
    corrupt
      .prepare("UPDATE architecture_p1_cache SET checksum='broken' WHERE project=?")
      .run('test')
    corrupt.close()
    expect(run(c).cacheHits.snapshots).toBe(0)
    const db = new DatabaseSync(databasePath, { readOnly: true })
    try {
      const store = new ArchitectureP1Store(db)
      expect(store.files('test', c)[0]).toMatchObject({ fanIn: 2 })
      expect(store.files('test', a)[0]).toMatchObject({ fanIn: 0 })
      expect(store.files('test', b)[0]).toMatchObject({ fanIn: 1 })
      expect(store.weightedPropagation('test', a, 'last-10-commits')).toMatchObject({
        effectiveProductionCommitCount: 1,
      })
      expect(store.weightedPropagation('test', b, 'last-10-commits')).toMatchObject({
        effectiveProductionCommitCount: 2,
      })
      expect(store.evolutionWindows('test', a)).toHaveLength(7)
      expect(store.snapshot('test', a)?.payload).toMatchObject({
        windowEnd: a,
        complexity: { fileCount: 1 },
      })
    } finally {
      db.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
it('binds static risk signals to the exact Git tree and preserves them across cache reloads', () => {
  const root = mkdtempSync(join(tmpdir(), 'risk-signals-'))
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  try {
    const src = 'packages/forgeloop/src'
    initialHistory(root, git, src)
    for (const name of ['disk', 'network', 'broker']) {
      writeFileSync(
        join(root, src, name + '.ts'),
        'export function recover(error: unknown){ if(error instanceof StorageError) return false; return true }\n',
      )
    }
    writeFileSync(
      join(root, src, 'coordinator.ts'),
      'export function run(error: unknown){ if(error instanceof StorageError) return false; return true }\n',
    )
    git('add', 'packages')
    git('commit', '-qm', 'error handling')
    const ref = git('rev-parse', 'HEAD')
    const databasePath = join(root, 'metrics.sqlite')
    const run = () => collectArchitectureP1({ root, databasePath, project: 'test', ref, limit: 3 })
    const first = run()
    const cold = first.refSummary.risks
    expect(cold).toMatchObject({ kinds: { 'scattered-error-handling': 1 } })
    const hot = run()
    expect(hot.refSummary.risks).toEqual(cold)
    expect(hot.cacheHits.snapshots).toBe(3)
    const db = new DatabaseSync(databasePath, { readOnly: true })
    try {
      const store = new ArchitectureP1Store(db)
      expect(store.risks('test', ref)).toMatchObject([
        { kind: 'scattered-error-handling', evidence: { sites: 4 } },
      ])
    } finally {
      db.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('collects a snapshot and compares commits through both native Node source entry points', () => {
  const root = mkdtempSync(join(tmpdir(), 'mbb-source-cli-'))
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  const cli = (name: string, ...args: string[]) =>
    execFileSync(
      process.execPath,
      [fileURLToPath(new URL('../../../scripts/ts/' + name + '.ts', import.meta.url)), ...args],
      { cwd: root, encoding: 'utf8', stdio: 'pipe' },
    )
  try {
    const { a, b } = initialHistory(root, git, 'packages/forgeloop/src')
    const path = join(root, 'source.sqlite')
    const p1: unknown = JSON.parse(
      cli(
        'architecture-p1',
        '--db',
        path,
        '--project',
        'example',
        '--ref',
        b,
        '--limit',
        '2',
        '--library-root',
        root,
      ),
    )
    expect(p1).toMatchObject({ ref: b, counts: { windowCommits: 2, evolutionWindows: 7 } })
    const comparison: unknown = JSON.parse(cli('architecture-compare', '--base', a, '--target', b))
    expect(comparison).toMatchObject({
      baseCommit: a,
      targetCommit: b,
      comparable: true,
      result: { commonModuleCount: 1, addedModuleCount: 1 },
    })
    const db = new DatabaseSync(path, { readOnly: true })
    try {
      expect(new ArchitectureP1Store(db).evolutionWindows('example', a)).toHaveLength(7)
    } finally {
      db.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
