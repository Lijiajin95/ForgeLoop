import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { projectDir, resolveConfig, type ForgeLoopConfig } from '../src/config.js'
import { sha256OfText } from '../src/domain/delivery.js'
import { LIBRARY_DOC_DIR } from '../src/domain/library.js'
import * as planning from '../src/domain/library-rebuild.js'
import { evidenceIdOf } from '../src/domain/library-rebuild.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import * as taxonomy from '../src/runtime/library-taxonomy.js'
import { loadLibraryBaseline } from '../src/runtime/library-docs.js'
import {
  LibraryRebuildService,
  type LibraryRebuildDeps,
  type PublishRequest,
} from '../src/runtime/library-rebuild.js'
import { publishLibraryEntry } from '../src/runtime/library-storage.js'
import { requireValue } from './support/runtime.js'

const id = 'rules.refund'
const now = '2026-12-09T00:00:00Z'
const sourceFile = 'refund.ts'
const decision = 'owner-confirm:web-decision:fixture'
const readonlyReason = 'Version store is read-only'
let root: string
let config: ForgeLoopConfig
let db: Database
let repo: Repository

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'fl-rebuild-evidence-'))
  config = resolveConfig(
    {
      project: 'demo',
      projectPath: root,
      recordsRoot: join(root, '.forgeloop'),
      owner: 'owner',
      autoAdvance: false,
    },
    root,
  )
  db = Database.open(join(projectDir(config), 'records.sqlite'))
  repo = new Repository(db)
})
afterEach(() => {
  vi.restoreAllMocks()
  db.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 })
})
function baseline() {
  return loadLibraryBaseline({
    projectPath: config.projectPath,
    recordsRoot: config.recordsRoot,
    library: repo.libraryStore,
  })
}
function publish(input: PublishRequest) {
  return publishLibraryEntry({
    repo,
    recordsRoot: config.recordsRoot,
    body: input.body,
    sourcePath: input.sourcePath,
    changeReason: input.changeReason,
    changedBy: input.changedBy,
    now: input.now,
    expected:
      input.expectedSha === undefined
        ? null
        : { version: requireValue(input.expectedVersion), sha256: input.expectedSha },
    ...(input.afterWrite ? { afterWrite: input.afterWrite } : {}),
  })
}
function service(overrides: Partial<LibraryRebuildDeps> = {}, days = 14) {
  const source = 'export const refundDays = ' + days
  writeFileSync(join(config.projectPath, sourceFile), source)
  const material = {
    kind: 'source' as const,
    ref: sourceFile,
    locator: 'line 1',
    time: '',
    text: source,
    digest: 'sha256:' + sha256OfText(source).slice(0, 32),
  }
  const evidenceId = evidenceIdOf(material)
  const candidate = {
    id,
    title: 'Refund window',
    summary: 'Refund requests stay open for ' + days + ' days',
    scope: 'orders',
    topics: ['refund'],
    goal: 'refund purchases',
    actors: ['buyer'],
    trigger: 'request',
    behavior: 'allow refunds within ' + days + ' days',
    rules: [],
    exceptions: [],
    acceptance: ['buyer sees deadline'],
    evidence: [{ evidence_id: evidenceId, excerpt: source }],
    confidence: 'high',
  }
  return new LibraryRebuildService({
    config,
    store: repo.libraryRebuildStore,
    now: () => now,
    baseline,
    publishVersion: publish,
    collect: () => ({
      materials: [{ ...material, evidenceId }],
      counts: { source: 1, git: 0, doc: 0, acceptance: 0, library: 0 },
      skipped: [],
    }),
    runner: {
      run: () =>
        Promise.resolve({
          status: 'completed',
          text: JSON.stringify({ candidates: [candidate] }),
          sessionId: 'unit',
          reason: '',
          transcriptPath: '',
          durationMs: 1,
          toolCalls: [],
        }),
    },
    ...overrides,
  })
}
async function run(service: LibraryRebuildService, expectedStatus: 'done' | 'failed' = 'done') {
  const { runId } = await service.start({
    by: 'owner',
    source: 'web-decision:fixture:library-rebuild',
  })
  await service.whenIdle()
  const result = requireValue(service.status(runId))
  expect(result.status, result.error).toBe(expectedStatus)
  return result
}
function original(status: 'confirmed' | 'draft', owner = 'user:initial') {
  const header = {
    id,
    title: 'Refund window',
    topics: ['refund'],
    summary: 'Refund immediately',
    source: owner,
    status,
    updatedAt: '2026-12-01',
  }
  const body =
    '<!-- library\n' +
    JSON.stringify(header) +
    '\n-->\nRefund immediately. ' +
    sourceFile +
    '\n' +
    'a'.repeat(3200)
  const result = publishLibraryEntry({
    repo,
    recordsRoot: config.recordsRoot,
    body,
    changeReason: 'initial',
    changedBy: 'user:initial',
    now,
  })
  expect(result.ok).toBe(true)
}

describe('rebuild version storage failures', () => {
  it('requires the current base for updating a generated draft and retains unprocessed evidence if the write fails', async () => {
    const first = await run(service({}, 7))
    expect(first.published).toBe(1)
    const old = requireValue(repo.libraryStore.byId(id))
    const attempts: PublishRequest[] = []
    const rejected = await run(
      service({
        publishVersion: (input) => {
          attempts.push(input)
          return { ok: false, reason: readonlyReason }
        },
      }),
      'failed',
    )
    expect(rejected.error).toContain(readonlyReason)
    expect(attempts).toMatchObject([{ id, expectedVersion: 1, expectedSha: old.sha256 }])
    expect(rejected.published).toBe(0)
    const report: unknown = JSON.parse(readFileSync(join(rejected.reportPath, 'run.json'), 'utf8'))
    expect(report).toMatchObject({
      errors: [id + '：' + readonlyReason],
      published: [],
      completedEvidence: [],
      remainingMaterials: 1,
    })
    expect(repo.libraryStore.latestVersion(id)).toBe(1)
  })
  it.each(['{', '{}', '[null, {}, {"id": 1, "fingerprint": {}, "sha256": false}]'])(
    'protects an existing draft when the publishing ledger is damaged (%s)',
    async (publishedJson) => {
      const first = await run(service({}, 7))
      expect(first.published).toBe(1)
      repo.libraryRebuildStore.update(first.runId, { publishedJson })
      const next = service()
      const latest = await run(next)
      expect(latest.published).toBe(0)
      expect(next.pendingProposals()).toMatchObject([{ entryId: id, baseVersion: 1 }])
      expect(repo.libraryStore.latestVersion(id)).toBe(1)
    },
  )
  it('refuses confirmation when the draft changed or came from a different run', async () => {
    const current = service()
    const first = await run(current)
    const old = requireValue(repo.libraryStore.byId(id))
    repo.libraryRebuildStore.update(first.runId, {
      publishedJson: JSON.stringify([{ id, sha256: 'outdated' }]),
    })
    expect(current.confirm(first.runId, decision)).toEqual({
      confirmed: [],
      skipped: [{ id, reason: '草稿摘要已变化，需重新核对后再确认' }],
    })
    original('draft', 'library-rebuild:previous#' + id)
    repo.libraryRebuildStore.update(first.runId, {
      publishedJson: JSON.stringify([{ id, sha256: old.sha256 }]),
    })
    expect(current.confirm(first.runId, decision)).toEqual({
      confirmed: [],
      skipped: [{ id, reason: '不是本次运行的重建草稿' }],
    })
    expect(repo.libraryStore.byId(id)).toMatchObject({ entryVersion: 2, status: 'draft' })
  })
})

describe('project document fallback during a rebuild', () => {
  it('preserves project loading warnings in the baseline report even when no materials are eligible', async () => {
    const root = join(config.projectPath, LIBRARY_DOC_DIR)
    mkdirSync(root, { recursive: true })
    writeFileSync(join(root, 'README.md'), '# Library')
    const current = new LibraryRebuildService({
      config,
      store: repo.libraryRebuildStore,
      now: () => now,
      runner: { run: () => Promise.reject(new Error('no eligible materials')) },
      collect: () => ({
        materials: [],
        counts: { source: 0, git: 0, doc: 0, acceptance: 0, library: 0 },
        skipped: [],
      }),
    })
    const result = await run(current)
    const report: unknown = JSON.parse(readFileSync(join(result.reportPath, 'run.json'), 'utf8'))
    expect(report).toMatchObject({
      baseline: {
        incomplete: true,
        issues: [
          {
            kind: 'project-doc-unreadable',
            reason: '跳过非条目文档：' + LIBRARY_DOC_DIR + '/README.md',
          },
        ],
      },
    })
  })
  it('does not confirm a body-only draft lacking its original header during a switch to versioned storage', async () => {
    const initial = await run(service())
    const stored = requireValue(repo.libraryStore.version(id, 1))
    const body = readFileSync(join(config.recordsRoot, stored.path), 'utf8')
    const root = join(config.projectPath, LIBRARY_DOC_DIR)
    mkdirSync(root, { recursive: true })
    writeFileSync(join(root, 'refund.md'), body)
    const fallback = new LibraryRebuildService({
      config,
      store: repo.libraryRebuildStore,
      now: () => now,
      publishVersion: publish,
      runner: { run: () => Promise.reject(new Error('unexpected execution')) },
    })
    expect(fallback.confirm(initial.runId, decision)).toEqual({
      confirmed: [],
      skipped: [{ id, reason: '无法识别条目头' }],
    })
    expect(repo.libraryStore.latestVersion(id)).toBe(1)
  })
})

describe('protected library proposals', () => {
  it('checks the owner session, base and current source before changing any version', async () => {
    original('confirmed')
    const current = service()
    await run(current)
    const proposal = requireValue(current.pendingProposals()[0])
    expect(proposal.entryId).toBe(id)
    for (const reason of ['web-decision:fixture', 'owner-confirm:web-decision:unknown-session']) {
      expect(() => current.confirmProposal(proposal, reason)).toThrow('提案确认缺少所有者会话')
    }
    const missing = service({ baseline: () => ({ ...baseline(), entries: [] }) })
    expect(missing.pendingProposals()).toEqual([])
    expect(() => missing.confirmProposal(proposal, decision)).toThrow('提案的基线版本或摘要已变化')
    unlinkSync(join(config.projectPath, sourceFile))
    expect(() => current.confirmProposal(proposal, decision)).toThrow('提案源码已移除')
    expect(repo.libraryStore.latestVersion(id)).toBe(1)
    expect(current.pendingProposals()).toEqual([proposal])
  })
  it('keeps the proposal pending if its version store is unavailable or denies the write', async () => {
    original('confirmed')
    const denied = service({ publishVersion: () => ({ ok: false, reason: readonlyReason }) })
    await run(denied)
    const proposal = requireValue(denied.pendingProposals()[0])
    const offline = new LibraryRebuildService({
      config,
      store: repo.libraryRebuildStore,
      baseline,
      runner: { run: () => Promise.reject(new Error('unexpected execution')) },
    })
    expect(() => offline.confirmProposal(proposal, decision)).toThrow('提案正文或版本存储不可用')
    expect(() => denied.confirmProposal(proposal, decision)).toThrow(readonlyReason)
    expect(denied.pendingProposals()).toEqual([proposal])
    expect(repo.libraryStore.latestVersion(id)).toBe(1)
  })
})

describe('rebuild service and planner boundaries', () => {
  it('reports each proposed entry past capacity and never writes it to the library', async () => {
    const plan = planning.planRebuild
    vi.spyOn(planning, 'planRebuild').mockImplementationOnce((input) =>
      plan({ ...input, capacity: 0 }),
    )
    const current = service()
    const result = await run(current)
    expect(result.published).toBe(0)
    expect(repo.libraryStore.byId(id)).toBeNull()
    expect(current.pendingProposals()).toEqual([])
    expect(readFileSync(join(result.reportPath, 'report.md'), 'utf8')).toContain(
      '- rules.refund：整库容量已满，仅在报告中可见',
    )
    const saved: unknown = JSON.parse(readFileSync(join(result.reportPath, 'run.json'), 'utf8'))
    expect(saved).toMatchObject({ overflow: [id], published: [] })
  })

  it('fails without creating proposals if a review points to a missing base entry', async () => {
    original('confirmed')
    const plan = planning.planRebuild
    vi.spyOn(planning, 'planRebuild').mockImplementationOnce((input) => {
      const actual = plan(input)
      return {
        ...actual,
        reviews: actual.reviews.map((review) => ({ ...review, id: 'missing.rule' })),
      }
    })
    const current = service()
    const result = await current.start({
      by: 'owner',
      source: 'web-decision:fixture:library-rebuild',
    })
    await current.whenIdle()
    expect(current.status(result.runId)?.error).toContain('无法定位提案的基线条目')
    expect(current.pendingProposals()).toEqual([])
    expect(repo.libraryStore.latestVersion(id)).toBe(1)
  })

  it('rejects a planner handoff with only documentation without discarding the existing confirmed entry', async () => {
    original('confirmed')
    const plan = planning.planRebuild
    vi.spyOn(planning, 'planRebuild').mockImplementationOnce((input) => {
      const actual = plan(input)
      return {
        ...actual,
        reviews: actual.reviews.map((review) =>
          review.kind === 'proposed' || review.kind === 'stale'
            ? {
                ...review,
                candidate: {
                  ...review.candidate,
                  evidence: review.candidate.evidence.map((source) => ({
                    ...source,
                    kind: 'doc' as const,
                    ref: 'policy.md',
                  })),
                },
              }
            : review,
        ),
      }
    })
    const current = service()
    await run(current)
    const proposal = requireValue(current.pendingProposals()[0])
    expect(() => current.confirmProposal(proposal, decision)).toThrow('提案缺少源码证据')
    expect(repo.libraryStore.latestVersion(id)).toBe(1)
    expect(current.pendingProposals()).toEqual([proposal])
  })
})

it('rejects a stored proposal whose source evidence has a digest but no file reference', async () => {
  original('confirmed')
  const current = service()
  await run(current)
  const proposal = requireValue(current.pendingProposals()[0])
  const raw = JSON.stringify([{ digest: 'sha256:' + sha256OfText('source').slice(0, 32) }])
  const digest = sha256OfText(
    JSON.stringify([
      proposal.runId,
      proposal.entryId,
      proposal.kind,
      proposal.baseVersion,
      proposal.baseSha256,
      proposal.draftBody,
      proposal.reason,
      raw,
    ]),
  )
  db.prepare(
    'UPDATE library_rebuild_proposals SET source_json=?, digest=? WHERE run_id=? AND entry_id=?',
  ).run(raw, digest, proposal.runId, proposal.entryId)
  const stored = requireValue(current.pendingProposals()[0])
  expect(() => current.confirmProposal(stored, decision)).toThrow('提案源码路径缺失')
  expect(repo.libraryStore.latestVersion(id)).toBe(1)
  expect(current.pendingProposals()).toEqual([stored])
})

it('reports both typed and untyped persistence failures before starting a rebuild and can retry', async () => {
  const current = service()
  const error = new Error('storage unavailable')
  vi.spyOn(repo.libraryRebuildStore, 'save')
    .mockImplementationOnce(() => {
      throw 'disk offline'
    })
    .mockImplementationOnce(() => {
      throw error
    })
  const request = { by: 'test', source: 'fixture' }
  await expect(current.start(request)).rejects.toThrow('disk offline')
  await expect(current.start(request)).rejects.toBe(error)
  expect(current.status()).toBeNull()
  expect((await run(current)).published).toBe(1)
})

it('does not credit evidence to a version writer that returns no receipt', async () => {
  const writer = vi.fn<NonNullable<LibraryRebuildDeps['publishVersion']>>()
  const result = await run(service({ publishVersion: writer }), 'failed')
  expect(result.error).toContain('写入失败')
  expect(writer).toHaveBeenCalledOnce()
  expect(result.published).toBe(0)
  expect(repo.libraryStore.latestVersion(id)).toBe(0)
  const report = readFileSync(join(result.reportPath, 'run.json'), 'utf8')
  expect(report).toContain('rules.refund：写入失败')
  const parsed: unknown = JSON.parse(report)
  expect(parsed).toMatchObject({ completedEvidence: [] })
})

it('does not authorize another overwrite if a planner reply lacked its matching review', async () => {
  const rebuild = planning.planRebuild
  vi.spyOn(planning, 'planRebuild').mockImplementationOnce((input) => {
    const plan = rebuild(input)
    return { ...plan, reviews: [] }
  })
  const initial = await run(service())
  const published: unknown = JSON.parse(initial.publishedJson)
  expect(published).toMatchObject([{ id, fingerprint: '' }])
  const next = await run(service({}, 30))
  expect(next.published).toBe(0)
  expect(repo.libraryStore.latestVersion(id)).toBe(1)
})

it('retains the later active run when an earlier registration finishes reentrantly', async () => {
  const entered = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const finished = {
    status: 'completed' as const,
    text: '{"candidates":[]}',
    sessionId: 'unit',
    reason: '',
    transcriptPath: '',
    durationMs: 1,
    toolCalls: [],
  }
  const runner = {
    run: vi
      .fn()
      .mockResolvedValueOnce(finished)
      .mockImplementationOnce(async () => {
        entered.resolve()
        await resume.promise
        return finished
      }),
  }
  const current = service({ runner })
  const save = repo.libraryRebuildStore.save.bind(repo.libraryRebuildStore)
  let firstCompletion: Promise<void> | undefined
  vi.spyOn(repo.libraryRebuildStore, 'save').mockImplementationOnce((record) => {
    save(record)
    const first = current.start({ by: 'fixture', source: 'storage-notification' })
    const idle = current.whenIdle()
    firstCompletion = first.then(() => idle)
  })
  const second = await current.start({ by: 'fixture', source: 'request' })
  try {
    await entered.promise
    await firstCompletion
    expect(current.status()?.runId).toBe(second.runId)
    expect(current.cancel(second.runId)).toBe(true)
  } finally {
    resume.resolve()
    await current.whenIdle()
  }
  expect(current.status(second.runId)?.status).toBe('cancelled')
})

it('keeps a missing entry visible without sending the stale classification body to the model', async () => {
  original('confirmed')
  const stale = requireValue(baseline().entries[0]).entry
  const stored = requireValue(repo.libraryStore.version(id, 1))
  unlinkSync(join(config.recordsRoot, stored.path))
  const current = baseline()
  expect(current.entries).toEqual([])
  expect(current.metadata.map((row) => row.id)).toEqual([id])
  vi.spyOn(taxonomy, 'applicableLibraryEntries').mockReturnValueOnce([stale])
  const runAgent = vi.fn<LibraryRebuildDeps['runner']['run']>().mockResolvedValue({
    status: 'completed',
    text: '{"candidates":[]}',
    sessionId: 'rebuild-test',
    reason: '',
    transcriptPath: '',
    durationMs: 1,
    toolCalls: [],
  })
  const result = await run(service({ runner: { run: runAgent } }))
  const prompt = requireValue(runAgent.mock.calls[0])[0].prompt
  expect(prompt).toContain('[rules.refund] confirmed v1')
  expect(prompt).toContain('[rules.refund] confirmed 正文缺失，保留元数据：Refund window')
  expect(prompt).not.toContain('Refund immediately. refund.ts')
  expect(prompt).not.toContain('（正文截断）')
  expect(result.published).toBe(0)
  expect(repo.libraryStore.latestVersion(id)).toBe(1)
})
