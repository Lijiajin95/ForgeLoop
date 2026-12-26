import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  mkdtempSync,
  mkdirSync,
  existsSync,
  writeFileSync,
  rmSync,
  readFileSync,
  unlinkSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { resolveConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { LIBRARY_DOC_DIR, parseLibraryEntry } from '../src/domain/library.js'
import { sha256OfText } from '../src/domain/delivery.js'
import * as evidence from '../src/domain/library-rebuild.js'
import { collectRebuildMaterials } from '../src/runtime/library-extract.js'
import * as documents from '../src/runtime/project-docs.js'
import {
  loadLibraryBaseline,
  readLibraryDocument,
  publishLibraryDocuments,
  type LibraryBaseline,
} from '../src/runtime/library-docs.js'
import { LibraryRebuildService } from '../src/runtime/library-rebuild.js'
import { requireValue } from './support/runtime.js'

let root: string
let repo: Repository
const id = 'rules.checkout'
const path = LIBRARY_DOC_DIR + '/checkout.md'
const now = '2026-12-09T00:00:00Z'
const header = {
  id,
  title: 'Checkout',
  status: 'confirmed' as const,
  source: 'user:initial',
  topics: ['checkout'],
  summary: 'Guest checkout',
  updatedAt: '2026-12-09',
}
function body(entryId = id, text = 'Guest checkout') {
  return '<!-- library\n' + JSON.stringify({ ...header, id: entryId }) + '\n-->\n' + text
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'fl-library-races-'))
  mkdirSync(join(root, LIBRARY_DOC_DIR), { recursive: true })
  repo = new Repository(Database.open(join(root, 'records.sqlite')))
})
afterEach(() => {
  vi.restoreAllMocks()
  repo.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 })
})
it('keeps readable evidence when a later project file disappears while the first is being indexed', async () => {
  writeFileSync(join(root, 'a.md'), '# Initial source')
  writeFileSync(join(root, 'gone.md'), '# Obsolete source')
  writeFileSync(join(root, 'a-checkout.ts'), 'export const first=true')
  writeFileSync(join(root, 'z-checkout.ts'), 'export const second=true')
  const originalId = evidence.evidenceIdOf
  vi.spyOn(evidence, 'evidenceIdOf').mockImplementationOnce((material) => {
    unlinkSync(join(root, 'gone.md'))
    return originalId(material)
  })
  const result = await collectRebuildMaterials(root, {
    source: 'always',
    sourceFiles: 1,
    sourceHints: { paths: [], topics: ['checkout'], categories: [] },
  })
  expect(result.skipped).toContain('跳过无法读取或过大的文档：gone.md')
  expect(result.materials.map((row) => row.ref)).toEqual(['a.md', 'a-checkout.ts'])
})
it('does not retain cached metadata if the original document disappears during a baseline read', () => {
  writeFileSync(join(root, path), body())
  const read = documents.readProjectDoc
  vi.spyOn(documents, 'readProjectDoc').mockImplementationOnce((project, location) => {
    const result = read(project, location)
    unlinkSync(join(project, location))
    return result
  })
  const baseline = loadLibraryBaseline({
    recordsRoot: root,
    projectPath: root,
    library: repo.libraryStore,
  })
  expect(baseline.entries).toEqual([])
  expect(baseline.issues).toEqual([
    { id: path, kind: 'project-doc-unreadable', reason: '项目文档不可读：无法读取原始条目' },
  ])
})
it('refuses to overwrite an external edit arriving while the remaining batch is being prepared', () => {
  const first = join(root, path)
  const later = LIBRARY_DOC_DIR + '/later.md'
  const original = body()
  const external = body(id, 'Confirm billing address')
  writeFileSync(first, original)
  const resolve = documents.resolveProjectDoc
  vi.spyOn(documents, 'resolveProjectDoc').mockImplementation((project, location) => {
    if (location === later) writeFileSync(first, external)
    return resolve(project, location)
  })
  expect(() =>
    publishLibraryDocuments(root, [
      { path, content: body(id, 'Use card'), expectedSha256: sha256OfText(original) },
      { path: later, content: body('rules.later') },
    ]),
  ).toThrow('需求库条目已变化：' + path)
  expect(readFileSync(first, 'utf8')).toBe(external)
  expect(existsSync(join(root, later))).toBe(false)
})
it('reports original parse errors for missing pathless snapshots and unindexed project reads', () => {
  const original = body()
  repo.libraryStore.upsertOne(
    {
      entry: parseLibraryEntry(original, ''),
      sha256: sha256OfText(original),
      bytes: Buffer.byteLength(original),
    },
    now,
  )
  repo.libraryStore.sync([], now)
  expect(repo.libraryStore.byId(id)?.missing).toBe(true)
  writeFileSync(join(root, path), '<!-- library\nmalformed\n-->\nbody')
  for (const key of [id, 'other']) {
    expect(() =>
      readLibraryDocument({ recordsRoot: root, projectPath: root, repo, id: key }),
    ).toThrow('需求库条目头不是合法 JSON')
  }
})
it('requires source verification when an unversioned baseline first receives a change proposal', async () => {
  const config = resolveConfig(
    { project: 'demo', projectPath: root, recordsRoot: join(root, '.forgeloop'), owner: 'owner' },
    root,
  )
  const text = 'export const guestAllowed=false'
  const ref = 'checkout.ts'
  writeFileSync(join(root, ref), text)
  const material = {
    text,
    ref,
    kind: 'source' as const,
    locator: 'L1',
    digest: 'sha256:' + sha256OfText(text).slice(0, 32),
    time: '',
  }
  const evidenceId = evidence.evidenceIdOf(material)
  const base = body(id, 'Guest checkout: ' + ref)
  const sha256 = sha256OfText(base)
  const content = {
    entry: { ...header, always: true, path, ref: '', body: 'Guest checkout: ' + ref },
    sha256,
    content: base,
    bytes: Buffer.byteLength(base),
  }
  const baseline: LibraryBaseline = {
    entries: [content],
    source: 'docs',
    issues: [],
    incomplete: false,
    metadata: [],
    versions: [],
    resolved: [],
  }
  const candidate = {
    id,
    title: 'Checkout',
    topics: ['checkout'],
    summary: 'Guest checkout disabled',
    goal: 'Require login',
    scope: 'Checkout',
    actors: ['buyer'],
    trigger: 'checkout',
    behavior: 'Require sign in',
    rules: [],
    exceptions: [],
    acceptance: ['Guest checkout unavailable'],
    evidence: [{ evidence_id: evidenceId, excerpt: text }],
    confidence: 'high',
  }
  let prompt = ''
  const service = new LibraryRebuildService({
    config,
    store: repo.libraryRebuildStore,
    now: () => now,
    baseline: () => baseline,
    collect: () => ({
      materials: [{ ...material, evidenceId }],
      counts: { source: 1, doc: 0, acceptance: 0, git: 0, library: 0 },
      skipped: [],
    }),
    runner: {
      run: (request) => {
        prompt = request.prompt
        return Promise.resolve({
          status: 'completed',
          text: JSON.stringify({ candidates: [candidate] }),
          sessionId: 'test',
          transcriptPath: request.transcriptPath,
          reason: '',
          durationMs: 1,
          toolCalls: [],
        })
      },
    },
    publishVersion: () => ({ ok: false, reason: 'version storage unavailable' }),
  })
  const { runId } = await service.start({
    by: 'owner',
    source: 'web-decision:fixture:library-rebuild',
  })
  await service.whenIdle()
  expect(service.status(runId)).toMatchObject({ status: 'done', published: 0 })
  expect(prompt).toContain('[' + id + '] confirmed v1')
  const proposal = requireValue(service.pendingProposals()[0])
  expect(proposal).toMatchObject({ entryId: id, baseVersion: 1, baseSha256: sha256 })
  writeFileSync(join(root, ref), 'export const guestAllowed=true')
  expect(() => service.confirmProposal(proposal, 'owner-confirm:web-decision:fixture')).toThrow(
    '提案源码已变化',
  )
  expect(service.pendingProposals()).toEqual([proposal])
})
