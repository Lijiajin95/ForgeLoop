import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { it, expect } from 'vitest'
import { parseJsonRecord } from './support/runtime.js'

it('collects committed metrics in first-parent order without measuring dirty files', () => {
  const root = mkdtempSync(join(tmpdir(), 'forgeloop-commit-metrics-'))
  const cli = resolve(import.meta.dirname, '../../../scripts/ts/architecture-commits.ts')
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  try {
    git('init', '-q')
    git('config', 'user.name', 'metrics fixture')
    git('config', 'user.email', 'metrics@example.test')
    mkdirSync(join(root, 'contracts'))
    mkdirSync(join(root, 'packages/example/src'), { recursive: true })
    writeFileSync(
      join(root, 'contracts/architecture.json'),
      JSON.stringify({
        schema_version: 3,
        runtime: { package: 'packages/example' },
        layers: [{ name: 'entry', path: 'packages/example/src', may_import: [] }],
      }),
    )
    writeFileSync(join(root, 'packages/example/src/a.ts'), 'export const a = 1\n')
    git('add', '-A')
    git('commit', '-qm', 'initial')
    const baseline = git('rev-parse', 'HEAD')
    writeFileSync(join(root, 'packages/example/src/b.ts'), "export { a } from './a.js'\n")
    git('add', 'packages')
    git('commit', '-qm', 'adds one dependency')
    const candidate = git('rev-parse', 'HEAD')
    writeFileSync(join(root, 'packages/example/src/local.ts'), 'export const local = 1\n')

    const run = spawnSync(process.execPath, [cli, '--limit', '2'], { cwd: root, encoding: 'utf8' })
    expect(run.status, run.stderr).toBe(0)
    const history = parseJsonRecord(
      readFileSync(join(root, 'reports/reliability/architecture-history.json'), 'utf8'),
    )
    expect(history).toMatchObject({
      schemaVersion: 1,
      points: [
        { commit: baseline, metrics: { modules: 1, dependencyEdges: 0, crossLayerRatio: null } },
        { commit: candidate, metrics: { modules: 2, dependencyEdges: 1, crossLayerRatio: 0 } },
      ],
    })
    expect(git('rev-parse', 'HEAD')).toBe(candidate)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
