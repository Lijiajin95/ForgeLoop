import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { it, expect } from 'vitest'
import { arrayFieldOf, parseJsonRecord, recordFieldOf, recordOf } from './support/runtime.js'

function verifyScopeGap(
  root: string,
  cli: string,
  git: (...args: string[]) => string,
  parent: string,
) {
  writeFileSync(join(root, 'packages/example/src/d.ts'), "export { other } from './missing.js'\n")
  git('add', 'packages/example/src/d.ts')
  git('commit', '-qm', 'leaves a dependency unresolved')
  const partial = spawnSync(process.execPath, [cli, '--limit', '1'], {
    cwd: root,
    encoding: 'utf8',
  })
  expect(partial.status, partial.stderr).toBe(0)
  const history = parseJsonRecord(
    readFileSync(join(root, 'reports/reliability/architecture-history.json'), 'utf8'),
  )
  const point = recordOf(arrayFieldOf(history, 'points')[0])
  expect(point).toMatchObject({
    parentCommit: parent,
    metrics: null,
    observations: { changedFiles: 1, linesAdded: 1, linesRemoved: 1 },
  })
  expect(arrayFieldOf(point, 'fitnessFunctions')).toContainEqual({
    id: 'scope-integrity',
    threshold: 0,
    observed: 1,
    status: 'violated',
  })
  const readings = recordFieldOf(point, 'observations')
  expect(readings).not.toHaveProperty('propagationCost')
  expect(readings).not.toHaveProperty('edgesAdded')
}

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
    writeFileSync(join(root, 'packages/example/src/a.ts'), "export { b } from './b.js'\n")
    writeFileSync(
      join(root, 'packages/example/src/b.ts'),
      "export { a } from './a.js'\nexport const b = 2\n",
    )
    writeFileSync(join(root, 'packages/example/src/c.ts'), "export { b } from './b.js'\n")
    writeFileSync(join(root, 'packages/example/src/d.ts'), 'export const d = 4\n')
    git('add', 'packages')
    git('commit', '-qm', 'adds a cycle and an independent file')
    const cycle = git('rev-parse', 'HEAD')
    writeFileSync(join(root, 'packages/example/src/local.ts'), 'export const local = 1\n')

    const run = spawnSync(process.execPath, [cli, '--limit', '2'], { cwd: root, encoding: 'utf8' })
    expect(run.status, run.stderr).toBe(0)
    const history = parseJsonRecord(
      readFileSync(join(root, 'reports/reliability/architecture-history.json'), 'utf8'),
    )
    expect(history).toMatchObject({
      schemaVersion: 1,
      points: [
        {
          commit: candidate,
          parentCommit: baseline,
          metrics: { modules: 2, dependencyEdges: 1, crossLayerRatio: 0 },
          observations: {
            expectedFiles: 2,
            'scan-coverage': 1,
            'edge-jaccard': 0,
            propagationCost: 0.75,
            reachablePairs: 3,
            maximumCycleSize: 0,
            changedFiles: 1,
            edgesAdded: 1,
            edgesRemoved: 0,
          },
        },
        {
          commit: cycle,
          parentCommit: candidate,
          metrics: { modules: 4, dependencyEdges: 3, crossLayerRatio: 0 },
          observations: {
            expectedFiles: 4,
            'scan-coverage': 1,
            'edge-jaccard': 1 / 3,
            propagationCost: 0.5,
            reachablePairs: 8,
            maximumCycleSize: 2,
            cyclicModules: 2,
            cyclicModuleRatio: 0.5,
            longestDependencyPath: 1,
            maxPropagationImpact: 2,
            maxFanIn: 2,
            maxFanOut: 1,
            density: 0.25,
            changedFiles: 4,
            changedLayers: 1,
            linesAdded: 4,
            linesRemoved: 1,
            edgesAdded: 2,
            edgesRemoved: 0,
            introducedViolations: 1,
          },
        },
      ],
    })
    const baselinePoint = recordOf(arrayFieldOf(history, 'points')[0])
    expect(baselinePoint['measurementSha256']).toMatch(/^[a-f0-9]{64}$/)
    expect(git('rev-parse', 'HEAD')).toBe(cycle)

    verifyScopeGap(root, cli, git, cycle)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
