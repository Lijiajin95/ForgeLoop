import { it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { compareRange } from '../../../scripts/ts/architecture-compare.ts'
import { collectArchitectureP1 } from '../../../scripts/ts/architecture-p1.ts'
import { ArchitectureP1Store } from '../src/records/architecture-p1.js'

it('recomputes impact for unchanged source and gives older commits their own bounded windows', () => {
  const root = mkdtempSync(join(tmpdir(), 'mbb-history-'))
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  const src = 'packages/forgeloop/src'
  try {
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
    const result = compareRange(root, a, b)
    expect(result.result).toMatchObject({ commonModuleCount: 1, pcFixedDelta: 0 })
    expect(result.range?.evolution.window.selectedCommits).toEqual([b])
    expect(result.range?.propagation.effectiveProductionCommitCount).toBe(1)
    expect(compareRange(root, b, a).range).toBeNull()
    const databasePath = join(root, 'test.sqlite')
    collectArchitectureP1({ root, databasePath, project: 'test', ref: b, limit: 90 })
    const db = new DatabaseSync(databasePath, { readOnly: true })
    try {
      const store = new ArchitectureP1Store(db)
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
