import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, afterEach, it, expect, vi } from 'vitest'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { libraryArchitectureEvidence } from '../src/runtime/architecture-library.js'
import { semanticLibraryInput } from '../src/runtime/architecture-semantic-input.js'
import { publishLibraryEntry, loadLibraryFromStore } from '../src/runtime/library-storage.js'
import { readLibraryDocument } from '../src/runtime/library-docs.js'
import * as versions from '../src/runtime/library-versions.js'
import * as observations from '../src/domain/architecture-observations.js'

const diff = vi.hoisted(() => ({ output: '' }))
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return {
    ...actual,
    execFileSync: (
      file: string,
      argv: string[],
      options: import('node:child_process').ExecFileSyncOptions,
    ) => {
      if (file === 'git' && argv.includes('diff')) return diff.output
      return actual.execFileSync(file, argv, options)
    },
  }
})

let dir: string
let repo: Repository
const project = 'signals'
const at = '2026-12-01T00:00:00.000Z'
const commit = '1'.repeat(40)
const graph = [{ path: 'src/new.ts', layer: 'domain', dependsOn: [] }]

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fl-arch-materials-'))
  repo = new Repository(Database.open(join(dir, 'projects', project, 'records.sqlite')))
})
afterEach(() => {
  vi.restoreAllMocks()
  diff.output = ''
  repo.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

function publish(id: string, content: string) {
  const header = {
    id,
    status: 'confirmed',
    title: id,
    summary: id,
    topics: ['signals'],
    source: 'owner-confirm:test',
    updatedAt: '2026-12-01',
  }
  const body = '<!-- library\n' + JSON.stringify(header) + '\n-->\n\n' + content
  const result = publishLibraryEntry({
    repo,
    recordsRoot: dir,
    body,
    changeReason: 'fixture',
    changedBy: 'fixture',
    now: at,
  })
  if (!result.ok) throw new Error(result.reason)
}

function declare(id: string, values: Record<string, unknown>) {
  publish(id, '```forgeloop-architecture\n' + JSON.stringify({ commit, ...values }) + '\n```')
}

function evidence() {
  return libraryArchitectureEvidence(
    repo,
    { project, projectPath: dir, recordsRoot: dir },
    { commit, at, isHead: true, graph },
  )
}

it('does not report an empty workflow declaration as a measured batch', () => {
  declare('design.workflow', { releases: [], taskCosts: [] })
  const result = evidence()
  expect(result.batches).toEqual([])
  const details = result.review.values?.filter((row) =>
    ['coordinated-release', 'change-burden-debt'].includes(row.label[0]),
  )
  expect(details).toHaveLength(2)
  for (const detail of details ?? []) expect(detail.value).toContain('0/0 与业务记录匹配')
})

it('keeps complete renames and ignores the incomplete tail of a Git result', () => {
  declare('design.moved', {
    commit: '2'.repeat(40),
    components: [{ files: ['src/old.ts', 'src/lost.ts'] }],
  })
  diff.output = ['M', 'readme.md', 'R100', 'src/old.ts', 'src/new.ts', 'R100', 'src/lost.ts'].join(
    '\0',
  )
  const review = evidence().review
  const mapping = review.values?.find((item) => item.label[1].includes('stale mapping'))
  expect(mapping?.value).toContain('src/old.ts → src/new.ts')
  expect(mapping?.value).toContain('src/lost.ts')
  expect(mapping?.value).not.toContain('src/lost.ts →')
})

it('does not expose an unstructured storage failure as library evidence', () => {
  publish('policy.release', 'policy')
  vi.spyOn(repo.libraryStore, 'latestVersion').mockImplementationOnce(() => {
    throw 'private backend failure'
  })
  const result = evidence()
  expect(result.batches).toEqual([])
  expect(result.review.values).toContainEqual({
    label: ['policy.release', 'policy.release'],
    value: '条目不可用',
  })
  expect(JSON.stringify(result.review)).not.toContain('private backend')
})

it('keeps an untyped observation rejection out of both the batch and the report', () => {
  declare('design.weight', { weights: { 'src/new.ts': 2 } })
  vi.spyOn(observations, 'observationBatchOf').mockImplementationOnce(() => {
    throw 'private metric failure'
  })
  const result = evidence()
  expect(result.batches).toEqual([])
  expect(result.review.values).toContainEqual({
    label: ['weighted-propagation', 'weighted-propagation'],
    value: '无效的度量样本',
  })
  expect(JSON.stringify(result.review)).not.toContain('private metric')
})

it('keeps the failure visible if a version resolver has no diagnostic details', () => {
  publish('policy.stored', 'verified body')
  vi.spyOn(versions, 'resolveLibraryVersion').mockReturnValue({
    ok: false,
    indexedVersion: 1,
    latestEditedVersion: 1,
    historicalMaxVersion: 1,
    latestConfirmedVersion: 0,
    issues: [],
  })
  expect(() =>
    readLibraryDocument({ projectPath: dir, recordsRoot: dir, id: 'policy.stored', repo }),
  ).toThrow('条目 policy.stored 正文不可用')
  expect(() => loadLibraryFromStore(dir, repo)).toThrow('条目 policy.stored 版本正文不可用')
  const result = evidence()
  expect(result.batches).toEqual([])
  expect(result.review.values).toContainEqual({
    label: ['policy.stored', 'policy.stored'],
    value: '版本正文摘要不符',
  })
})

it('resolves 40- and 64-digit Git references and excludes malformed commits and test paths', () => {
  const long = 'a'.repeat(64)
  const short = 'b'.repeat(39)
  publish(
    'policy.references',
    [
      '[git]\t' + long + '  · src/other.ts, tests/test.ts · 10:00',
      '[git] ' + short + ' · src/new.ts',
      '[git] ' + commit + ' · src/new.ts, src/absent.ts',
    ].join('\n'),
  )
  const result = semanticLibraryInput({
    recordsRoot: dir,
    project,
    cutoff: at,
    commits: [
      { sha: long, files: ['tests/test.ts', 'src/other.ts'] },
      { sha: short, files: ['src/new.ts'] },
      { sha: commit, files: ['src/new.ts'] },
    ],
  })
  expect(result.citations.map((row) => [row.sha, row.path])).toEqual([
    [long, 'src/other.ts'],
    [commit, 'src/new.ts'],
  ])
})
