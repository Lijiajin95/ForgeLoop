import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { parseLibraryEntry } from '../src/domain/library.js'

const argv = process.argv
const exit = process.exitCode
let root: string
let project: string
let records: string
let repo: Repository
const now = '2026-12-10T00:00:00Z'

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'fl-cli-boundaries-'))
  project = join(root, 'example')
  records = join(root, '.forgeloop/records')
  mkdirSync(join(project, 'docs/product/library'), { recursive: true })
  repo = new Repository(Database.open(join(records, 'projects/example/records.sqlite')))
})
afterEach(() => {
  process.argv = argv
  process.exitCode = exit
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  repo.close()
  rmSync(root, { recursive: true, force: true })
})
function draft(source: string, status = 'draft') {
  const path = 'docs/product/library/test.entry.md'
  const body =
    '<!-- library\n' +
    JSON.stringify({
      id: 'test.entry',
      title: 'Scenario',
      status,
      topics: ['product'],
      summary: 'A draft',
      source,
      updatedAt: '2026-12-10',
    }) +
    '\n-->\n\n# Scenario\n\nDraft body\n'
  writeFileSync(join(project, path), body)
  return {
    entry: parseLibraryEntry(body, path),
    sha256: createHash('sha256').update(body).digest('hex'),
    bytes: Buffer.byteLength(body),
  }
}
async function backfill(...args: string[]) {
  vi.resetModules()
  process.exitCode = 0
  process.argv = [
    'node',
    fileURLToPath(new URL('../src/cli/library-backfill.ts', import.meta.url)),
    ...args,
  ]
  const output: string[] = []
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    output.push(String(chunk))
    return true
  })
  await import('../src/cli/library-backfill.js')
  return output.join('')
}
it('previews an indexed draft using the project directory name and the isolated home', async () => {
  const item = draft('library-rebuild:job#1')
  repo.libraryStore.upsertOne(item, now)
  vi.stubEnv('HOME', root)
  vi.spyOn(process, 'cwd').mockReturnValue(project)
  const text = await backfill('--dry-run')
  const report = { project: 'example', scanned: 1, written: 1, skipped: 0, failed: [] }
  expect(text).toContain(JSON.stringify(report, null, 2))
  expect(text).toContain(
    'sha256:' + createHash('sha256').update(JSON.stringify(report)).digest('hex'),
  )
  expect(repo.libraryStore.latestVersion(item.entry.id)).toBe(0)
})
it('persists an indexed rebuild draft once when the CLI receives explicit paths', async () => {
  const item = draft('library-rebuild:job#1')
  repo.libraryStore.upsertOne(item, now)
  const output = await backfill(
    '--project-path',
    project,
    '--records-root',
    records,
    '--project',
    'example',
  )
  expect(output).toContain('"written": 1')
  expect(repo.libraryStore.latestVersion(item.entry.id)).toBe(1)
})
it.each([
  ['draft', 'owner', '条目身份或来源无法核实'],
  ['draft', 'user:input', '仅回填重建草稿'],
  ['confirmed', 'library-rebuild:job#1', '仅回填重建草稿'],
])('refuses a %s from %s without emitting a success digest', async (status, source, reason) => {
  draft(source, status)
  const text = await backfill('--project-path', project, '--records-root', records)
  expect(text).toContain(reason)
  expect(text).not.toContain('sha256:')
  expect(process.exitCode).toBe(1)
  expect(repo.libraryStore.latestVersion('test.entry')).toBe(0)
})
it.each([undefined, 'bad-commit'])(
  'refuses a historical receipt with commit %s before loading legacy code',
  async (commit) => {
    const receipt = join(root, 'receipt.json')
    writeFileSync(receipt, JSON.stringify({ commit, status: 'runtime_verified' }))
    process.argv = ['node', 'drill', 'missing-module', receipt]
    vi.resetModules()
    await expect(import('../src/cli/architecture-drill.js')).rejects.toThrow('历史本机安装回执')
  },
)
function prepareDrill(loseWitness: boolean) {
  const receipt = join(root, 'receipt.json')
  writeFileSync(receipt, JSON.stringify({ commit: 'a'.repeat(40), status: 'runtime_verified' }))
  const file = join(root, 'legacy.mjs')
  writeFileSync(
    file,
    `import {DatabaseSync} from 'node:sqlite'
 export class Database {
 static open(path){
 const handle=new DatabaseSync(path)
 handle.exec("CREATE TABLE IF NOT EXISTS requirements(req_id TEXT PRIMARY KEY, project TEXT NOT NULL, created_at TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',blocked_reason TEXT NOT NULL DEFAULT '')")
 return {handle,close(){${loseWitness ? 'handle.exec("DELETE FROM requirements");' : ''}handle.close()}}
 }
 }`,
  )
  process.argv = ['node', 'drill', file, receipt]
  vi.resetModules()
}

it('detects an old database implementation that drops the migration witness', async () => {
  prepareDrill(true)
  await expect(import('../src/cli/architecture-drill.js')).rejects.toThrow(
    '升级前记录在新版本中不可读',
  )
})

it('does not publish a passing isolation result when the write lock is ineffective', async () => {
  prepareDrill(false)
  const { ArchitectureObservationStore } =
    await import('../src/records/architecture-observations.js')
  vi.spyOn(ArchitectureObservationStore.prototype, 'recordBoardRequest').mockImplementationOnce(
    () => undefined,
  )
  await expect(import('../src/cli/architecture-drill.js')).rejects.toThrow('预期的写锁没有生效')
})

it('surfaces disk errors instead of counting them as ordinary lock contention', async () => {
  prepareDrill(false)
  const { ArchitectureObservationStore } =
    await import('../src/records/architecture-observations.js')
  vi.spyOn(ArchitectureObservationStore.prototype, 'recordBoardRequest').mockImplementationOnce(
    () => {
      throw new Error('fixture: disk full')
    },
  )
  await expect(import('../src/cli/architecture-drill.js')).rejects.toThrow('fixture: disk full')
})
