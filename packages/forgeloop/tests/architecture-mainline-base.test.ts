import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  evaluateArchitectureCommit,
  evaluateArchitectureMainline,
  inspectCommittedSources,
} from '../../../scripts/ts/architecture-commits.ts'
import { arrayFieldOf, recordOf } from './support/runtime.js'

const dirs: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const cli = resolve(import.meta.dirname, '../../../scripts/ts/architecture-commits.ts')
function repo() {
  const root = mkdtempSync(join(tmpdir(), 'mainline-base-'))
  dirs.push(root)
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  git('init', '-qb', 'main')
  git('config', 'user.name', 'fixture')
  git('config', 'user.email', 'test@example.test')
  mkdirSync(join(root, 'contracts'))
  mkdirSync(join(root, 'pkg/src'), { recursive: true })
  const policy = (name: string) =>
    writeFileSync(
      join(root, 'contracts/architecture.json'),
      JSON.stringify({
        schema_version: 3,
        runtime: { package: 'pkg' },
        layers: [{ name, path: 'pkg/src', may_import: [] }],
      }),
    )
  const observations = (value: string) =>
    writeFileSync(join(root, 'contracts/architecture-observation-policy.json'), value)
  const exceptions = JSON.stringify({
    exceptions: [
      {
        id: 'fixture',
        approvalRef: 'fixture-only',
        approvedAt: '2020-01-01',
        expiresAt: '2035-01-01',
      },
    ],
  })
  const commit = () => {
    git('add', '-A')
    git('commit', '-qm', 'fixture')
    return git('rev-parse', 'HEAD')
  }
  policy('old')
  observations(exceptions)
  writeFileSync(join(root, 'pkg/src/a.ts'), 'export const a=1')
  const first = commit()
  writeFileSync(join(root, 'pkg/src/b.ts'), "export {a} from './a.js'")
  const second = commit()
  return { root, git, first, second, observations, exceptions, policy, commit }
}

it('emits only requested points, uses main policy off branch and compares each point to its own first parent', () => {
  const { root, git, first, second, observations, exceptions, policy, commit } = repo()
  observations('malformed unselected policy')
  commit()
  observations(exceptions)
  writeFileSync(join(root, 'pkg/src/c.ts'), 'export const c=3')
  const parent = commit()
  policy('main')
  writeFileSync(join(root, 'pkg/src/d.ts'), "export {c} from './c.js'")
  const tip = commit()
  const expected = [first, second, tip].map((sha) => evaluateArchitectureCommit(root, sha))
  git('checkout', '--detach', '-q', first)
  const before = readdirSync(root)
  const run = spawnSync(
    process.execPath,
    [cli, '--mainline', tip, '--selected', [tip, first, second].join(',')],
    { cwd: root, encoding: 'utf8' },
  )
  expect(run.status, run.stderr).toBe(0)
  const points: unknown = JSON.parse(run.stdout)
  expect(points).toMatchObject([
    { commit: first, parentCommit: null },
    { commit: second, parentCommit: first, observations: { propagationCost: 0.75 } },
    { commit: tip, parentCommit: parent, observations: { changedFiles: 1 } },
  ])
  const rows = arrayFieldOf({ points }, 'points')
  for (const [index, row] of rows.entries()) {
    const single = expected[index]
    expect(row).toMatchObject({
      policySha256: single?.policySha256,
      metrics: single?.metrics,
      evidence: single?.evidence,
      libraryGraph: single?.libraryGraph,
    })
    const metrics = arrayFieldOf(row, 'observationBatches').map((item) => recordOf(item)['metric'])
    expect(metrics.includes('policy-exceptions')).toBe(index === 2)
    if (index !== 2) expect(recordOf(row)['evidence']).not.toHaveProperty('change-concentration')
    else
      expect(recordOf(row)['evidence']).toMatchObject({
        'change-concentration': {
          values: [
            { value: '3 / 4' },
            { value: '3' },
            { value: '1' },
            { value: '1' },
            { value: '1' },
          ],
        },
        'historical-cochange': { values: [{ value: '0 / 0' }] },
      })
  }
  expect(inspectCommittedSources(root, first, tip).policySha256).toBe(expected[0]?.policySha256)
  expect(inspectCommittedSources(root, first).policySha256).not.toBe(expected[0]?.policySha256)
  expect(readdirSync(root)).toEqual(before)
})

it('rejects duplicate, malformed, empty, non-main and outside-window identities', () => {
  const { root, git, first, second } = repo()
  const run = (tip: string, selected: string[]) => () =>
    evaluateArchitectureMainline(root, tip, selected)
  expect(run(first, [first])).toThrow(/main/)
  expect(run(second, [])).toThrow()
  expect(run(second, [first, first])).toThrow()
  expect(run(second, [first.slice(0, 8)])).toThrow()
  const side = git('commit-tree', 'HEAD^{tree}', '-p', first, '-m', 'side')
  expect(run(second, [side])).toThrow()
  const commits = Array.from(
    { length: 89 },
    (_, i) =>
      'commit refs/heads/main\ncommitter test <test@example.test> 1740000000 +0000\ndata 1\nx\n' +
      (i === 0 ? 'from ' + second + '\n' : '') +
      '\n',
  ).join('')
  execFileSync('git', ['fast-import', '--quiet'], { cwd: root, input: commits })
  const top = git('rev-parse', 'main')
  expect(run(top, [first])).toThrow()
  expect(evaluateArchitectureMainline(root, top, [second, top])).toMatchObject([
    { commit: second, parentCommit: first },
    {
      commit: top,
      evidence: {
        'change-concentration': {
          values: [{ value: '1 / 90' }, { value: '1' }, { value: '1' }],
        },
      },
    },
  ])
  const mixed = spawnSync(
    process.execPath,
    [cli, '--mainline', top, '--selected', top, '--commit', top],
    { cwd: root, encoding: 'utf8' },
  )
  expect(mixed.status).toBe(2)
  expect(mixed.stdout).toBe('')
})

it('rejects a moved main ref before publishing any points', () => {
  const { root, git, first, second } = repo()
  const clock = Date.prototype.toISOString
  vi.spyOn(Date.prototype, 'toISOString').mockImplementationOnce(function (this: Date) {
    git('update-ref', 'refs/heads/main', first, second)
    return clock.call(this)
  })
  expect(() => evaluateArchitectureMainline(root, second, [second])).toThrow(/采集期间/)
  expect(git('rev-parse', 'main')).toBe(first)
})
