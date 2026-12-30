import { beforeEach, afterEach, it, expect } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { publishLibraryEntry } from '../src/runtime/library-storage.js'
import { semanticLibraryInput } from '../src/runtime/architecture-semantic-input.js'
import { analyzeSemanticMapping } from '../src/domain/architecture-semantic-mapping.js'
import { riskEvidence } from '../../../scripts/ts/support/architecture-risk-evidence.ts'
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
function sample(date: string, inputs = commits, productionFiles = [file, revised]) {
  const evidence = semanticLibraryInput({
    recordsRoot,
    project,
    cutoff: date,
    commits: inputs,
    productionFiles,
  })
  return analyzeSemanticMapping({ ...evidence, commits: inputs, productionFiles })
}
function publish(status: string, paths = file, domain = 'rule') {
  const body =
    '<!-- library\n' +
    JSON.stringify({
      id: 'rules.entry',
      status,
      domain,
      title: 'Entry',
      source: 'user:fixture',
      topics: ['delivery'],
      summary: 'entry',
      updatedAt: '2026-10-01',
    }) +
    '\n-->\n\n[git] ' +
    commit +
    ' · ' +
    paths +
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
    { project, recordsRoot },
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
    { actor: 'owner' },
    { by: 'owner' },
    { owner: 'fixture-user' },
    { approved: true },
    { source: 'web-decision:session-test:accept' },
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

it('attributes only the scoped web session and never treats a business decision as a mapping review', () => {
  const { request } = prepare()
  expect(read(request).confirmed).toBe(1)
  const db = repo.libraryStore.db
  expect(db.prepare('SELECT actor, source FROM architecture_semantic_reviews').get()).toEqual({
    actor: 'web-session:session-test',
    source: 'architecture-mapping-review',
  })
  db.prepare(
    "UPDATE architecture_semantic_reviews SET source='web-decision:session-test:accept'",
  ).run()
  expect(read().confirmed).toBe(0)
  expect(sample(reviewAt).counts.formal).toBe(0)
  db.prepare(
    "UPDATE architecture_semantic_reviews SET source='architecture-mapping-review', actor='owner'",
  ).run()
  expect(read().confirmed).toBe(0)
  expect(sample(reviewAt).counts.formal).toBe(0)
})

it('withdraws the full review when its corrected implementation file disappears in a later commit', () => {
  const { request } = prepare()
  expect(read(request).confirmed).toBe(1)
  const later = sample(reviewAt, [...commits, { sha: 'b'.repeat(40), files: [revised] }], [file])
  expect(semanticLibraryInput({ recordsRoot, project, cutoff: reviewAt, commits })).toHaveProperty(
    'mappings',
    [],
  )
  expect(later.counts.formal).toBe(0)
  expect(later.formal.summary.componentsPerCapability.value).toBeNull()
  expect(later.counts.gitHistoryCandidates).toBe(1)
  expect(read().confirmed).toBe(1)
})

it('ignores malformed candidate evidence and reports references without a library entry as stale', () => {
  publish('confirmed')
  const data = sample(cutoff)
  const valid = data.mappings.gitHistoryCandidates[0]
  if (valid === undefined) throw new Error('missing candidate')
  const libraryLine = valid.evidence.find((line) => line.startsWith('library:'))
  if (libraryLine === undefined) throw new Error('missing library evidence')
  const staleId = 'missing.entry'
  repo.architectureP1.replaceSemanticMapping(project, commit, data.algorithmVersion, {
    ...data,
    mappings: {
      ...data.mappings,
      gitHistoryCandidates: [
        valid,
        {
          from: { kind: 'rule', id: 'rules.entry' },
          to: { kind: 'file', path: revised },
          evidence: [libraryLine],
        },
        {
          from: { kind: 'requirement', id: 'rules.entry' },
          to: { kind: 'file', path: revised },
          evidence: ['git-history:citation:not-a-library-reference'],
        },
        {
          from: { kind: 'requirement', id: 'rules.entry' },
          to: { kind: 'file', path: revised },
          evidence: [42, libraryLine],
        },
        {
          from: { kind: 'requirement', id: staleId },
          to: { kind: 'file', path: revised },
          evidence: ['library:' + staleId + '@1#' + 'a'.repeat(64)],
        },
      ],
    },
  })

  expect(read().candidates.map((item) => [item.id, item.status, item.path])).toEqual([
    ['rules.entry', 'confirmed', file],
    ['rules.entry', 'confirmed', revised],
    [staleId, 'stale', revised],
  ])
})

it('makes shared implementations measurable only after two distinct files are explicitly reviewed', () => {
  const inputs = [{ sha: commit, files: [file, revised] }]
  publish('confirmed', file + ', ' + revised)
  const data = sample(cutoff, inputs)
  repo.architectureP1.replaceSemanticMapping(project, commit, data.algorithmVersion, data)
  const candidates = read().candidates
  expect(candidates).toHaveLength(2)
  const [left, right] = candidates
  if (!left || !right) throw new Error('missing review pair')
  expect(left).toMatchObject({ ruleEligible: true, ruleImplementation: false })
  const confirm = {
    action: 'confirm',
    revision: 0,
    capability: 'delivery',
    component: 'engine',
    reason: 'fixture',
    ruleImplementation: true,
  }
  const first = { ...confirm, digest: left.digest, target: left.path }
  const second = { ...confirm, digest: right.digest, target: right.path }
  expect(read(first)).toMatchObject({ confirmed: 1, multiFileRules: 0 })
  expect(read({ ...second, target: left.path })).toMatchObject({ confirmed: 2, multiFileRules: 0 })
  const updated = read({ ...second, revision: 2, component: 'adapter' })
  expect(updated).toMatchObject({ confirmed: 2, multiFileRules: 1 })
  expect(updated.candidates.every((c) => c.ruleImplementation)).toBe(true)
  const evidence = (date: string) => {
    const analysis = sample(date, inputs)
    return riskEvidence(
      {
        sha: commit,
        committedAt: date,
        signals: [file, revised].map((path) => ({
          path,
          errors: [],
          actions: [],
          machines: [],
          guards: [{ name: 'guard', line: 4, digest: 'd'.repeat(64) }],
        })),
      },
      undefined,
      analysis.mappings,
    )
  }
  expect(evidence(cutoff).duplicatedRules).toBeUndefined()
  expect(evidence(reviewAt).duplicatedRules).toHaveLength(1)
  expect(evidence(reviewAt).responsibilitySpreads).toMatchObject([
    { responsibility: 'delivery', components: ['adapter', 'engine'] },
  ])
  expect(read({ ...first, ruleImplementation: undefined, revision: 1 }).multiFileRules).toBe(0)
  expect(evidence(reviewAt).duplicatedRules).toBeUndefined()
  expect(
    read({ action: 'reject', digest: right.digest, revision: 3, reason: 'incorrect' }).confirmed,
  ).toBe(1)
  expect(
    sample(reviewAt, inputs).mappings.confirmedFormal.some((m) => m.from.kind === 'rule'),
  ).toBe(false)
})

it('rejects a forged rule designation for a non-rule version without creating a review', () => {
  publish('confirmed', file, 'goal')
  const data = sample(cutoff)
  repo.architectureP1.replaceSemanticMapping(project, commit, data.algorithmVersion, data)
  const candidate = read().candidates[0]
  if (!candidate) throw new Error('missing goal')
  expect(candidate.ruleEligible).toBe(false)
  const request = {
    action: 'confirm',
    digest: candidate.digest,
    revision: 0,
    target: file,
    component: 'app',
    capability: 'build',
    reason: 'fixture',
  }
  expect(() => read({ ...request, ruleImplementation: true })).toThrow(/规则/)
  expect(() => read({ ...request, ruleImplementation: 'true' })).toThrow(/规则/)
  expect(() => read({ ...request, action: 'reject', ruleImplementation: true })).toThrow(/规则/)
  expect(read().confirmed).toBe(0)
  expect(read(request).confirmed).toBe(1)
})

it('requires a separate decision for a capability to own an implemented rule and supports revising effective mappings', () => {
  const { request } = prepare()
  const implementation = { ...request, ruleImplementation: true }
  expect(() => read({ ...request, ruleAttribution: true })).toThrow(/归属/)
  expect(() => read({ ...implementation, ruleAttribution: 'true' })).toThrow(/归属/)
  read(implementation)
  const prior = sample(reviewAt)
  expect(prior.formal.capabilities[0]).toMatchObject({ ruleCount: 0, cohesion: null })
  const next = 'b'.repeat(40)
  const inputs = [...commits, { sha: next, files: [revised] }]
  repo.architectureP1.replaceSemanticMapping(project, next, prior.algorithmVersion, prior)
  const entry = read({ commit: next }).candidates[0]
  expect(entry).toMatchObject({
    action: 'confirm',
    target: revised,
    revision: 1,
    ruleAttribution: false,
  })
  if (!entry) throw Error('missing implementation')
  const change = {
    ...implementation,
    ruleAttribution: true,
    commit: next,
    revision: 1,
    digest: entry.digest,
  }
  expect(read(change).candidates[0]).toMatchObject({ ruleAttribution: true, revision: 2 })
  expect(sample(reviewAt).formal.capabilities[0]?.cohesion).toBeNull()
  const formal = sample(reviewAt, inputs).formal
  expect(formal.capabilities[0]).toMatchObject({
    capabilityId: 'delivery',
    ruleIds: ['rules.entry'],
    comparableFileCount: 1,
    cohesion: 1,
  })
  expect(sample(reviewAt, inputs, [file]).counts.formal).toBe(0)
  expect(() => read(change)).toThrow(/变化/)
  read({ ...change, revision: 2, ruleAttribution: undefined })
  expect(sample(reviewAt, inputs).formal.capabilities[0]?.cohesion).toBeNull()
})

it('keeps original citations reviewable when old snapshots lack formal review proof', () => {
  prepare()
  const data = sample(cutoff)
  for (const confirmedFormal of [null, [null, {}, { evidence: ['manual:review:999@' + commit] }]]) {
    repo.architectureP1.replaceSemanticMapping(project, commit, data.algorithmVersion, {
      ...data,
      mappings: { ...data.mappings, confirmedFormal },
    })
    expect(read().candidates).toHaveLength(1)
    expect(read().confirmed).toBe(0)
  }
})
