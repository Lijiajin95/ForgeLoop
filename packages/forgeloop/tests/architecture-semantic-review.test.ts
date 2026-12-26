import { beforeEach, afterEach, it, expect } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { publishLibraryEntry } from '../src/runtime/library-storage.js'
import { semanticLibraryInput } from '../src/runtime/architecture-semantic-input.js'
import { analyzeSemanticMapping } from '../src/domain/architecture-semantic-mapping.js'
import { reviewSemanticMapping } from '../src/runtime/architecture-semantic-review.js'

const commit = 'a'.repeat(40)
const at = '2026-10-01T00:00:00Z'
const cutoff = '2026-11-01T00:00:00Z'
const reviewAt = '2026-12-01T00:00:00Z'
const file = 'src/entry.ts'
const revised = 'src/core.ts'
const commits = [{ sha: commit, files: [file] }]
let recordsRoot: string
let repo: Repository
const project = 'demo'
function sample(date: string, inputs = commits) {
  const evidence = semanticLibraryInput({ recordsRoot, project, cutoff: date, commits: inputs })
  return analyzeSemanticMapping({ ...evidence, commits: inputs, productionFiles: [file, revised] })
}
function publish(status: string) {
  const body =
    '<!-- library\n' +
    JSON.stringify({
      id: 'rules.entry',
      status,
      title: 'Entry',
      source: 'user:fixture',
      topics: ['delivery'],
      summary: 'entry',
      updatedAt: '2026-10-01',
    }) +
    '\n-->\n\n[git] ' +
    commit +
    ' · ' +
    file +
    ' · 2026-10-01'
  const result = publishLibraryEntry({
    recordsRoot,
    repo,
    body,
    changeReason: 'sample',
    changedBy: 'fixture',
    now: at,
  })
  if (!result.ok) throw new Error(result.reason)
  return result.path
}
function read(body: Record<string, unknown> = {}) {
  return reviewSemanticMapping(
    repo,
    { project, recordsRoot, owner: 'fixture-user' },
    { sessionId: 'session-test', commit, action: 'list', ...body },
    reviewAt,
  )
}
beforeEach(() => {
  recordsRoot = mkdtempSync(join(tmpdir(), 'fl-semantic-review-'))
  repo = new Repository(Database.open(join(recordsRoot, 'projects', project, 'records.sqlite')))
})
afterEach(() => {
  repo.close()
  rmSync(recordsRoot, { recursive: true, force: true })
})

function prepare(status = 'confirmed') {
  const path = publish(status)
  const data = sample(cutoff)
  repo.architectureP1.replaceSemanticMapping(project, commit, data.algorithmVersion, data)
  const first = read().candidates[0]
  if (!first) throw new Error('missing candidate')
  return {
    path,
    request: {
      action: 'confirm',
      digest: first.digest,
      revision: 0,
      target: revised,
      capability: 'delivery',
      component: 'engine',
      reason: 'verified implementation',
    },
  }
}

it('records a reviewed correction without rewriting the commit history and excludes future or unrelated decisions', () => {
  const { request } = prepare()
  const result = read(request)
  expect(result.candidates[0]?.revision).toBe(1)
  expect(result.confirmed).toBe(1)
  expect(result.componentsPerCapability).toBe(1)
  expect(read().candidates[0]?.target).toBe(revised)
  expect(sample(cutoff).counts.formal).toBe(0)
  expect(sample(reviewAt, []).counts.formal).toBe(0)
  const replay = sample(reviewAt)
  expect(replay.formal.summary.componentsPerCapability.value).toBe(1)
  expect(replay.counts.gitHistoryCandidates).toBe(0)
  expect(replay.mappings.confirmedFormal).toContainEqual(
    expect.objectContaining({ to: { kind: 'file', path: revised } }),
  )
  expect(() => read(request)).toThrow(/变化/)
  expect(read({ ...request, action: 'reject', revision: 1 }).confirmed).toBe(0)
  expect(sample(reviewAt).counts.formal).toBe(0)
  expect(sample(reviewAt).counts.gitHistoryCandidates).toBe(0)
  expect(read({ ...request, revision: 2, component: 'agent' }).confirmed).toBe(1)
})

it('refuses identity overrides, mismatched versions, non-production paths and stale requests', () => {
  const { path, request } = prepare()
  for (const invalid of [
    { actor: 'agent' },
    { by: 'agent' },
    { source: 'code:test' },
    { sessionId: '' },
    { project: 'foreign' },
    { digest: 'f'.repeat(64) },
    { commit: 'c'.repeat(40) },
    { target: 'tests/unit.ts' },
    { reason: '' },
    { action: 'other' },
    { component: '' },
    { capability: '' },
  ])
    expect(() => read({ ...request, ...invalid })).toThrow()
  expect(read().confirmed).toBe(0)
  writeFileSync(path, 'corrupt')
  expect(() => read(request)).toThrow()
  expect(read().confirmed).toBe(0)
})
it('does not allow a draft to become a formal mapping through review', () => {
  const { request } = prepare('draft')
  expect(() => read(request)).toThrow()
  expect(read({ ...request, action: 'reject' }).candidates[0]?.action).toBe('reject')
  expect(repo.libraryStore.byId('rules.entry')?.status).toBe('draft')
})

it('blocks a registered child agent even with an otherwise valid decision', () => {
  const { request } = prepare()
  repo.libraryStore.db
    .prepare(
      "INSERT INTO session_links(child_session_id,parent_session_id,project,role,state,created_at) VALUES ('session-test','parent','demo','review','running',?)",
    )
    .run(at)
  expect(() => read(request)).toThrow(/代理/)
  expect(read().confirmed).toBe(0)
})
