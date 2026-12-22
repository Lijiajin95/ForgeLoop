import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { it, expect } from 'vitest'
import { arrayFieldOf, parseJsonRecord, recordFieldOf, recordOf } from './support/runtime.js'

function readHistory(root: string) {
  const db = new DatabaseSync(join(root, 'records.sqlite'), { readOnly: true })
  try {
    const points = db
      .prepare(
        "SELECT payload_json FROM architecture_commit_points WHERE project = 'example' ORDER BY position",
      )
      .all()
      .map((row): unknown => JSON.parse(String(row['payload_json'])))
    return { points }
  } finally {
    db.close()
  }
}

function verifyScopeGap(
  root: string,
  cli: string,
  git: (...args: string[]) => string,
  parent: string,
) {
  writeFileSync(join(root, 'packages/example/src/d.ts'), "export { other } from './missing.js'\n")
  git('add', 'packages/example/src/d.ts')
  git('commit', '-qm', 'leaves a dependency unresolved')
  const partial = spawnSync(
    process.execPath,
    [cli, '--limit', '1', '--db', join(root, 'records.sqlite'), '--project', 'example'],
    {
      cwd: root,
      encoding: 'utf8',
    },
  )
  expect(partial.status, partial.stderr).toBe(0)
  const history = readHistory(root)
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

function verifySingleCommit(root: string, cli: string, candidate: string, baseline: string) {
  const evaluation = spawnSync(process.execPath, [cli, '--commit', candidate], {
    cwd: root,
    encoding: 'utf8',
  })
  expect(evaluation.status, evaluation.stderr).toBe(0)
  expect(parseJsonRecord(evaluation.stdout)).toMatchObject({
    commit: candidate,
    parentCommit: baseline,
    metrics: { modules: 2, dependencyEdges: 1 },
    observations: { propagationCost: 0.75, changedFiles: 1 },
    evidence: {
      'abstractness-distance': { values: [{ label: ['entry', 'entry'], value: '66.67% / —' }] },
      'class-cohesion': { values: [{ value: '1 / 1 / 1' }] },
      'object-oriented-metrics': { values: [{ value: '1 / 2 / 2' }] },
      'external-dependency-concentration': {
        values: [{ value: '1' }, { label: ['node:path', 'node:path'], value: '1 / 1' }],
      },
      'api-surface': { values: [{ value: '1 / +0 / −0' }, { value: '0 / +0 / −0' }] },
    },
  })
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
    writeFileSync(join(root, 'packages/example/package.json'), '{"exports":{".":"./src/a.ts"}}')
    writeFileSync(
      join(root, 'packages/example/src/a.ts'),
      'import "node:path"; export const a = 1; interface I {} abstract class A {} class C { x = 0; y = 0; first() { return this.x } second() { return this.y } }\n',
    )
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

    const run = spawnSync(
      process.execPath,
      [cli, '--limit', '2', '--db', join(root, 'records.sqlite'), '--project', 'example'],
      { cwd: root, encoding: 'utf8' },
    )
    expect(run.status, run.stderr).toBe(0)
    const history = readHistory(root)
    expect(existsSync(join(root, 'reports', 'reliability', 'architecture-history.json'))).toBe(
      false,
    )
    expect(history).toMatchObject({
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
          evidence: {
            'cycle-change-detail': {
              values: [{ value: '0 → 1' }, { value: '1' }, { value: '1' }, { value: '1' }],
            },
            'finding-lifetime': {
              values: [{ value: '2 / 2' }, { value: '1' }, { value: '1' }, { value: '0.0000' }],
            },
            'component-size': {
              status: 'partial',
              values: [{ label: ['entry', 'entry'], value: '4' }],
            },
            'historical-cochange': {
              status: 'partial',
              values: [
                {
                  label: ['共变文件对 / 至少两次的文件对', 'Observed pairs / repeated pairs'],
                  value: '6 / 0',
                },
              ],
            },
          },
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

    verifySingleCommit(root, cli, candidate, baseline)
    expect(readHistory(root)).toEqual(history)
    verifyScopeGap(root, cli, git, cycle)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
