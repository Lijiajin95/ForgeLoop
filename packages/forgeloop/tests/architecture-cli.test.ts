import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, truncateSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import type { Repository } from '../src/records/repository.js'

const git = vi.hoisted(() => vi.fn())
const evaluate = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execFileSync: git,
}))
vi.mock('../src/runtime/architecture-evaluation.js', () => ({ evaluateArchitecture: evaluate }))
const sha = 'a'.repeat(40)
const start = '2026-12-01T00:00:00.000Z'
const end = '2026-12-01T00:00:02.000Z'
const argv = process.argv
const exit = process.exitCode
let root: string
let database: string
let output: string[]
let errors: string[]
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'fl-cli-'))
  database = join(root, 'projects', 'example', 'records.sqlite')
  output = []
  errors = []
  vi.spyOn(console, 'log').mockImplementation((s: unknown) => {
    output.push(String(s))
  })
  vi.spyOn(console, 'error').mockImplementation((s: unknown) => {
    errors.push(String(s))
  })
  git.mockReturnValue(sha + '\t' + start)
})
afterEach(() => {
  process.argv = argv
  process.exitCode = exit
  vi.doUnmock('node:fs')
  vi.restoreAllMocks()
  vi.resetAllMocks()
  rmSync(root, { recursive: true, force: true })
})
function file(value: unknown) {
  const path = join(root, 'input')
  writeFileSync(path, JSON.stringify(value))
  return path
}
function args(...params: string[]) {
  vi.resetModules()
  process.exitCode = 0
  process.argv = ['node', 'cli', ...params]
}

it.each([
  [],
  ['../escape', 'root', sha],
  ['example'],
  ['example', '', sha],
  ['example', 'root', 'HEAD'],
])('rejects invalid sync arguments without starting a collector: %s', async (...values) => {
  args(...values)
  await import('../src/cli/architecture-sync.js')
  await vi.waitFor(() => expect(process.exitCode).toBe(1))
  expect(errors.join(' ')).toContain('需要项目、记录根和完整主线提交')
})

it('cancels an active sync on termination and reports the worker failure', async () => {
  const previous = new Set(process.listeners('SIGTERM'))
  const started: string[] = []
  vi.doMock('../src/runtime/architecture-collector.js', () => ({
    syncArchitectureMainline: async (
      repo: Repository,
      config: { project: string },
      head: string,
      signal: AbortSignal,
    ) => {
      started.push(config.project, head)
      expect(repo.architectureMetrics.history(config.project)).toEqual([])
      await new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true }),
      )
      throw new Error('sync cancelled')
    },
  }))
  try {
    args('example', root, sha)
    await import('../src/cli/architecture-sync.js')
    expect(started).toEqual(['example', sha])
    const onStop = process.listeners('SIGTERM').find((f) => !previous.has(f))
    if (!onStop) throw new Error('Sync did not register shutdown')
    onStop('SIGTERM')
    await vi.waitFor(() => expect(process.exitCode).toBe(1))
    expect(errors).toEqual(['sync cancelled'])
    const db = new DatabaseSync(database, { readOnly: true })
    try {
      expect(db.prepare('PRAGMA quick_check').get()).toMatchObject({ quick_check: 'ok' })
    } finally {
      db.close()
    }
  } finally {
    for (const listener of process.listeners('SIGTERM')) {
      if (!previous.has(listener)) process.removeListener('SIGTERM', listener)
    }
    vi.doUnmock('../src/runtime/architecture-collector.js')
  }
})
async function observe(...source: string[]) {
  args('--db', database, '--project', 'example', ...source)
  await import('../src/cli/architecture-observe.js')
  return process.exitCode
}
function rows() {
  const db = new DatabaseSync(database, { readOnly: true })
  try {
    return db
      .prepare(
        "SELECT project,metric_key,commit_sha,json_extract(payload_json,'$.samples[0].values') AS reading FROM architecture_observation_batches ORDER BY metric_key",
      )
      .all()
  } finally {
    db.close()
  }
}
const ci = {
  status: 'completed',
  conclusion: 'success',
  headSha: sha,
  databaseId: 12,
  url: 'https://example.test/run/12',
  jobs: [{ name: 'full', conclusion: 'success', startedAt: start, completedAt: end }],
}
it('stores the verified CI duration and deployment lead time once per observation', async () => {
  const path = file(ci)
  expect(await observe('--ci-jobs', path, '--git', root)).toBe(0)
  expect(await observe('--ci-jobs', path)).toBe(0)
  const artifact = join(root, 'plugin.tgz')
  writeFileSync(artifact, 'test build')
  const receipt = {
    commit: sha,
    artifact,
    artifactSha256: createHash('sha256').update('test build').digest('hex'),
    runtimeStartedAt: end,
    profile: 'web',
    status: 'runtime_verified',
    httpStatus: 200,
  }
  expect(await observe('--local-web-receipt', file(receipt))).toBe(0)
  expect(rows()).toEqual([
    {
      project: 'example',
      metric_key: 'build-impact',
      commit_sha: sha,
      reading: '{"elapsedMs":2000}',
    },
    {
      project: 'example',
      metric_key: 'dora-outcomes',
      commit_sha: sha,
      reading: '{"deployed":1,"leadMs":2000}',
    },
  ])
  for (const invalid of [
    null,
    { ...receipt, httpStatus: 500 },
    { ...receipt, artifactSha256: 'f'.repeat(64) },
    { ...receipt, runtimeStartedAt: '2025-01-01' },
  ])
    expect(await observe('--local-web-receipt', file(invalid))).toBe(2)
  expect(rows()).toHaveLength(2)
})
it('rejects incomplete, ambiguous and wrong-revision evidence', async () => {
  for (const invalid of [
    { ...ci, conclusion: 'failure' },
    { ...ci, databaseId: null },
    { ...ci, jobs: [] },
  ])
    expect(await observe('--ci-jobs', file(invalid))).toBe(2)
  git.mockReturnValueOnce('b'.repeat(40) + '\t' + start)
  expect(await observe('--ci-jobs', file(ci))).toBe(2)
  expect(errors.at(-1)).toContain('不属于指定仓库')
  expect(await observe('--artifact')).toBe(2)
  expect(await observe('--artifact', 'a', '--ci-jobs', 'b')).toBe(2)
  expect(await observe('--artifact', file({ schemaVersion: 1, observations: [] }))).toBe(2)
  const path = file({})
  truncateSync(path, 16 * 1024 * 1024 + 1)
  expect(await observe('--artifact', path)).toBe(2)
  expect(errors.at(-1)).toContain('过大')
})
it('runs the SQLite witness, isolation and clock drills and imports their results atomically', async () => {
  const legacy = join(root, 'legacy.mjs')
  writeFileSync(
    legacy,
    `import {DatabaseSync} from 'node:sqlite'
 export class Database {
 static open(path){
 const handle=new DatabaseSync(path)
 handle.exec("CREATE TABLE IF NOT EXISTS requirements(req_id TEXT PRIMARY KEY, project TEXT NOT NULL, created_at TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',blocked_reason TEXT NOT NULL DEFAULT '')")
 return {handle,close:()=>handle.close()}
 }
 }`,
  )
  args(legacy, file({ commit: sha, status: 'runtime_verified' }))
  await import('../src/cli/architecture-drill.js')
  const report: unknown = JSON.parse(output.join(''))
  expect(await observe('--artifact', file(report))).toBe(0)
  expect(rows().map((r) => r['metric_key'])).toEqual([
    'isolation',
    'migration-impact',
    'replacement-cost',
  ])
  expect(rows()[0]?.['reading']).toBe('{"affected":1,"eligible":2}')
  expect(rows()[1]?.['reading']).toContain('"rollbackPassed":1')
  expect(rows()[2]?.['reading']).toContain('"passed":1')
  const db = new DatabaseSync(database)
  try {
    db.exec(`CREATE TRIGGER reject_second BEFORE INSERT ON architecture_observation_batches
      WHEN NEW.metric_key='isolation'
      BEGIN SELECT RAISE(ABORT,'simulated storage failure'); END`)
  } finally {
    db.close()
  }
  const changed: unknown = JSON.parse(JSON.stringify(report).replaceAll('隔离 SQLite', 'changed'))
  expect(await observe('--artifact', file(changed))).toBe(2)
  expect(errors.at(-1)).toContain('simulated storage failure')
  expect(rows()).toHaveLength(3)
})
it('rejects invalid drill inputs before reporting any results', async () => {
  args()
  await expect(import('../src/cli/architecture-drill.js')).rejects.toThrow('用法')
  args('missing', file({ commit: sha, status: 'pending' }))
  await expect(import('../src/cli/architecture-drill.js')).rejects.toThrow('回执')
  const path = join(root, 'empty.mjs')
  writeFileSync(path, 'export const Database = {}')
  args(path, file({ commit: sha, status: 'runtime_verified' }))
  await expect(import('../src/cli/architecture-drill.js')).rejects.toThrow('数据库入口')
  expect(output).toEqual([])
})
const libraryArgs = () => [
  '--project',
  'example',
  '--workspace',
  root,
  '--records-root',
  root,
  '--commit',
  sha,
]
it('refuses incomplete selectors and missing project databases', async () => {
  const all = libraryArgs()
  for (const flags of [
    [],
    all.slice(0, 2),
    all.slice(0, 4),
    all.slice(0, 6),
    ['--project', '../other'],
    all,
  ]) {
    args(...flags)
    await import('../src/cli/architecture-library.js')
    expect(process.exitCode).toBe(1)
  }
  expect(errors.at(-1)).toContain('SQLite')
  expect(evaluate).not.toHaveBeenCalled()
})
it('reads the review for the selected commit after evaluation and propagates a later failure', async () => {
  mkdirSync(join(root, 'projects', 'example'), { recursive: true })
  new DatabaseSync(database).close()
  evaluate.mockImplementationOnce((repo: Repository) => {
    repo.architectureMetrics.savePoint('example', {
      commit: sha,
      committedAt: start,
      policySha256: null,
      checkerSha256: null,
      metrics: null,
      fitnessFunctions: [],
      evidence: {
        'library-mapping-review': {
          status: 'partial',
          source: 'test',
          summary: ['测试', 'verified'],
        },
      },
    })
    return Promise.resolve({ ok: true })
  })
  args(...libraryArgs())
  await import('../src/cli/architecture-library.js')
  await vi.waitFor(() => expect(output.join('')).toContain('verified'))
  expect(JSON.parse(output.join(''))).toMatchObject({ commit: sha, review: { source: 'test' } })
  evaluate.mockResolvedValueOnce({ ok: false, message: 'evaluation unavailable' })
  args(...libraryArgs())
  await import('../src/cli/architecture-library.js')
  await vi.waitFor(() => expect(errors).toContain('evaluation unavailable'))
  expect(process.exitCode).toBe(1)
})

it('rejects an oversized stdin artefact before opening the database', async () => {
  vi.doMock('node:fs', async (importOriginal) => {
    const fs = await importOriginal<typeof import('node:fs')>()
    return {
      ...fs,
      readFileSync: (...args: Parameters<typeof fs.readFileSync>) =>
        args[0] === 0 ? Buffer.alloc(16 * 1024 * 1024 + 1) : fs.readFileSync(...args),
    }
  })
  expect(await observe('--artifact', '-')).toBe(2)
  expect(errors).toEqual(['证据文件过大'])
  expect(output).toEqual([])
})

it('reports text rejections from external data sources without fabricating observations', async () => {
  git.mockImplementationOnce(() => {
    throw 'git unavailable'
  })
  expect(await observe('--ci-jobs', file(ci))).toBe(2)
  expect(errors).toContain('git unavailable')
  mkdirSync(join(root, 'projects', 'example'), { recursive: true })
  new DatabaseSync(database).close()
  evaluate.mockRejectedValueOnce('evaluation interrupted')
  args(...libraryArgs())
  await import('../src/cli/architecture-library.js')
  await vi.waitFor(() => expect(errors).toContain('evaluation interrupted'))
  expect(process.exitCode).toBe(1)
  expect(output).toEqual([])
})
