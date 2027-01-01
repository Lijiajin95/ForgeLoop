import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it } from 'vitest'
import { collectArchitectureP1 } from '../../../scripts/ts/architecture-p1.ts'
import { asRecord } from '../src/domain/json.js'
import { ArchitectureP1Store } from '../src/records/architecture-p1.js'

const cliPath = fileURLToPath(new URL('../../../scripts/ts/architecture-p1.ts', import.meta.url))
const src = 'packages/forgeloop/src'
const project = 'sample'
let root: string

afterEach(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 10 })
})

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim()
}

function fixture(first = 'export function run(){return 0}') {
  root = mkdtempSync(join(tmpdir(), 'p1-mainline-'))
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'fixture')
  git('config', 'user.email', 'fixture@example.test')
  mkdirSync(join(root, src), { recursive: true })
  mkdirSync(join(root, 'contracts'))
  writeFileSync(join(root, 'packages/forgeloop/package.json'), '{}')
  const policy = JSON.stringify({
    schema_version: 3,
    runtime: { package: 'packages/forgeloop' },
    layers: [{ name: 'primary', path: src, may_import: [] }],
  })
  const policyPath = join(root, 'contracts/architecture.json')
  writeFileSync(policyPath, policy)
  function commit(source: string): string {
    writeFileSync(join(root, src, 'service.ts'), source)
    git('add', '.')
    git('commit', '-qm', 'service')
    return git('rev-parse', 'HEAD')
  }
  const base = commit(first)
  const complex = commit(
    'export function run(x:number){' + 'if(x) return 1;'.repeat(16) + 'return 0}',
  )
  const fix = commit('export function run(){return 2}')
  const ref = commit('export function run(){return 3}')
  git('checkout', '-qb', 'unrelated')
  writeFileSync(policyPath, policy.replace('primary', 'branch'))
  git('commit', '-qam', 'change policy')
  writeFileSync(policyPath, policy.replace('primary', 'dirty'))
  return { base, complex, fix, ref, policy }
}

function run(ref: string, db: string, ...flags: string[]): unknown {
  const args = [
    '--ref',
    ref,
    '--db',
    db,
    '--project',
    project,
    '--limit',
    '3',
    '--library-root',
    root,
    ...flags,
  ]
  return JSON.parse(
    execFileSync(process.execPath, [cliPath, ...args], {
      cwd: root,
      encoding: 'utf8',
      stdio: 'pipe',
    }),
  )
}

it('builds a single compiler payload for three standalone architecture commands', () => {
  const { base, fix, ref } = fixture()
  const script = fileURLToPath(new URL('../scripts/build-architecture.ts', import.meta.url))
  const cli = join(root, 'lib', 'cli')
  writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }))
  execFileSync(process.execPath, [script], { cwd: root, stdio: 'pipe' })
  const bytes = readdirSync(cli).reduce((sum, file) => sum + statSync(join(cli, file)).size, 0)
  const compiler = statSync(fileURLToPath(import.meta.resolve('typescript'))).size
  expect(bytes).toBeLessThan(2 * compiler)

  function evaluate(command: string, ...args: string[]): unknown {
    const entry = realpathSync(join(cli, 'architecture-' + command + '.js'))
    return JSON.parse(
      execFileSync(process.execPath, [entry, ...args], {
        cwd: root,
        encoding: 'utf8',
        stdio: 'pipe',
      }),
    )
  }
  expect(evaluate('evaluator', '--commit', ref)).toMatchObject({ commit: ref, parentCommit: fix })
  expect(evaluate('compare', '--base', base, '--target', ref)).toMatchObject({
    baseCommit: base,
    targetCommit: ref,
  })
  expect(
    evaluate(
      'p1',
      '--ref',
      ref,
      '--db',
      join(root, 'package.sqlite'),
      '--project',
      project,
      '--limit',
      '3',
      '--library-root',
      root,
    ),
  ).toMatchObject({
    ref,
    counts: { windowCommits: 3 },
  })
})

it('evaluates the whole mainline with tip policy and stages only requested details plus caches', () => {
  const { complex, fix, ref, policy } = fixture()
  const original = join(root, 'original.sqlite')
  const stage = join(root, 'staged.sqlite')
  const first = run(ref, original, '--mainline-only', ref)
  expect(first).toMatchObject({ snapshotReads: 4, cacheHits: { snapshots: 0 } })
  const summary = run(ref, stage, '--reuse-db', original, '--mainline-only', ref + ',' + fix)
  expect(summary).toMatchObject({
    ref,
    snapshotReads: 4,
    cacheHits: { snapshots: 4 },
    window: { firstCommit: complex, lastCommit: ref },
    counts: { windowCommits: 3 },
  })
  const db = new DatabaseSync(stage, { readOnly: true })
  try {
    const store = new ArchitectureP1Store(db)
    expect(
      store
        .snapshots(project)
        .map((row) => row.commitSha)
        .sort(),
    ).toEqual([fix, ref].sort())
    for (const table of [
      'architecture_file_complexity',
      'architecture_function_complexity',
      'architecture_evolution_windows',
      'architecture_evolution_hotspots',
      'architecture_weighted_propagation',

      'architecture_semantic_mappings',
    ]) {
      const rows = db
        .prepare('SELECT DISTINCT commit_sha FROM ' + table + ' ORDER BY commit_sha')
        .all()
      expect(
        rows.map((row) => row['commit_sha']),
        table,
      ).toEqual([fix, ref].sort())
    }
    expect(store.risks(project, complex)).toMatchObject([{ status: 'new' }])
    for (const sha of [fix, ref]) {
      const hotspots = db
        .prepare('SELECT count(*) AS n FROM architecture_evolution_hotspots WHERE commit_sha=?')
        .get(sha)
      expect(store.risks(project, sha)).toMatchObject([{ status: 'resolved' }])
      expect(store.snapshot(project, sha)?.payload).toMatchObject({
        commit: sha,
        layerOrder: ['primary'],
        evaluatorDigests: { policySha256: createHash('sha256').update(policy).digest('hex') },
        riskRows: 1,
        hotspotRows: hotspots?.['n'],
      })
    }
    expect(db.prepare('SELECT ref_commit FROM architecture_p1_runs').all()).toEqual([
      { ref_commit: ref },
    ])
  } finally {
    db.close()
  }
})

it('rejects empty, duplicate, stale, outside-window or conflicting selections before opening the output', () => {
  const { ref, fix, base } = fixture()
  const databasePath = join(root, 'invalid.sqlite')
  const input = { root, project, ref, databasePath, limit: 3 }
  for (const mainlineOnly of [[], [ref, ref], [ref, base], [fix], [ref, fix.slice(0, 8)]]) {
    expect(() => collectArchitectureP1({ ...input, mainlineOnly })).toThrow(/mainline-only/)
  }
  expect(() =>
    collectArchitectureP1({ ...input, mainlineOnly: [ref], referenceOnly: true }),
  ).toThrow(/reference-only/)
  expect(() => collectArchitectureP1({ ...input, ref: fix, mainlineOnly: [fix] })).toThrow(
    /refs\/heads\/main/,
  )
  expect(() => collectArchitectureP1({ ...input, ref: 'main', mainlineOnly: [ref] })).toThrow(/SHA/)
  expect(existsSync(databasePath)).toBe(false)
})

it('keeps reference-only independent of mainline restrictions', () => {
  const { fix } = fixture()
  const dbPath = join(root, 'reference.sqlite')
  expect(run(fix, dbPath, '--reference-only')).toMatchObject({ ref: fix })
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    expect(new ArchitectureP1Store(db).snapshots(project).map((row) => row.commitSha)).toEqual([
      fix,
    ])
  } finally {
    db.close()
  }
})

it('rolls back every staged point and cache row when main moves during collection', () => {
  const { ref, fix } = fixture("export { missing } from './missing.js'")
  const databasePath = join(root, 'race.sqlite')
  expect(() =>
    collectArchitectureP1({
      root,
      ref,
      project,
      databasePath,
      mainlineOnly: [ref],
      limit: 3,
      log: () => {
        git('update-ref', 'refs/heads/main', fix, ref)
      },
    }),
  ).toThrow(/refs\/heads\/main/)
  expect(git('rev-parse', 'refs/heads/main')).toBe(fix)
  const db = new DatabaseSync(databasePath, { readOnly: true })
  try {
    for (const table of [
      'architecture_p1_runs',
      'architecture_p1_cache',
      'architecture_p1_snapshots',
    ]) {
      expect(db.prepare('SELECT count(*) AS n FROM ' + table).get()).toEqual({ n: 0 })
    }
  } finally {
    db.close()
  }
})

it('replays cached lifetimes and expires resolved findings when the left edge moves, without rewriting file facts', () => {
  const { base, complex, fix, ref } = fixture(
    'export function run(x:number){' + 'if(x) return 1;'.repeat(17) + 'return 0}',
  )
  git('restore', 'contracts/architecture.json')
  git('switch', 'main')
  const live = join(root, 'live.sqlite')
  const tips = [base, complex, fix, ref]
  run(ref, live, '--mainline-only', tips.slice(1).join(','))
  const db = new DatabaseSync(live)
  const store = new ArchitectureP1Store(db)
  try {
    const before = store.snapshot(project, fix)?.generatedAt
    expect(store.risks(project, fix)).toMatchObject([
      { status: 'resolved', sustainedCommitCount: 2 },
    ])
    for (let step = 0; step < 2; step++) {
      git('commit', '--allow-empty', '-qm', 'slide')
      const next = git('rev-parse', 'HEAD')
      tips.push(next)
      const stage = join(root, 'step-' + step + '.sqlite')
      const clean = join(root, 'clean-' + step + '.sqlite')
      const window = tips.slice(-3)
      run(next, stage, '--reuse-db', live, '--mainline-only', next)
      run(next, clean, '--mainline-only', window.join(','))
      const selection = { commit: next, selected: [next], cached: window.slice(0, -1) }
      if (step === 1)
        expect(() =>
          store.publishStaged(stage, project, { ...selection, cached: [base] }, () => {}),
        ).toThrow(/风险/)
      expect(store.snapshot(project, next)).toBeFalsy()
      store.publishStaged(stage, project, selection, () => {})
      const reference = new DatabaseSync(clean)
      try {
        const fresh = new ArchitectureP1Store(reference)
        for (const sha of window) {
          expect(store.risks(project, sha)).toEqual(fresh.risks(project, sha))
          const actual = store.snapshot(project, sha)?.payload
          const expected = asRecord(fresh.snapshot(project, sha)?.payload)
          expect(actual).toMatchObject({
            riskRows: expected?.['riskRows'],
            riskSummary: expected?.['riskSummary'],
            riskNew: expected?.['riskNew'],
            riskActive: expected?.['riskActive'],
          })
        }
      } finally {
        reference.close()
      }
      if (step === 0) {
        expect(store.snapshot(project, fix)?.generatedAt).toBe(before)
        expect(store.risks(project, fix)).toMatchObject([
          { status: 'resolved', sustainedCommitCount: 1 },
        ])
      } else expect(store.risks(project, ref)).toEqual([])
    }
  } finally {
    db.close()
  }
}, 120000)
