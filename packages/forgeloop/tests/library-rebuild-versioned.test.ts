import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  readdirSync,
  readFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import * as planning from '../src/domain/library-rebuild.js'
import { asRecord } from '../src/domain/json.js'
import { parseLibraryEntry } from '../src/domain/library.js'
import { projectDir, resolveConfig, type RawConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import {
  createLibraryRebuild,
  hasRebuildCheckpoint,
  LibraryRebuildService,
} from '../src/runtime/library-rebuild.js'
import type { AgentRunRequest } from '../src/runtime/agent-runner.js'
import { collectRebuildMaterials } from '../src/runtime/library-extract.js'
import { publishLibraryEntry } from '../src/runtime/library-storage.js'
import { readLibraryDocument } from '../src/runtime/library-docs.js'
import { loadTaxonomy } from '../src/runtime/library-taxonomy.js'
import { writeBackClarificationAnswers } from '../src/runtime/library-writeback.js'
import { asyncResult } from './support/runtime.js'

let dir = ''
let db: Database
let repo: Repository

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-rebuild-versioned-'))
  mkdirSync(join(dir, 'docs'), { recursive: true })
  writeFileSync(join(dir, 'docs/order.md'), '# 取消规则\n\n已发货订单在签收前可以取消。\n', 'utf8')
})

afterEach(() => {
  db.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

const CONFIG: RawConfig = {
  project: 'p',
  projectPath: '',
  recordsRoot: '',
  owner: 'owner',
  pollSeconds: 2,
  autoAdvance: false,
}

async function proposalFixture() {
  const config = resolveConfig(
    { ...CONFIG, projectPath: dir, recordsRoot: join(dir, 'records') },
    dir,
  )
  db = Database.open(join(projectDir(config), 'records.sqlite'))
  repo = new Repository(db)
  const sourceFile = join(dir, 'orders.ts')
  const source = 'export const cancelUntil = "shipped"'
  writeFileSync(sourceFile, source)
  const material = (await collectRebuildMaterials(dir, { source: 'always' })).materials.find(
    (entry) => entry.kind === 'source',
  )
  if (!material) throw new Error('缺失代码')
  const id = 'rules.order'
  const old =
    '<!-- library\n' +
    JSON.stringify({
      id,
      status: 'confirmed',
      title: '取消',
      topics: ['order'],
      summary: '签收前可取消',
      source: 'user:initial',
      updatedAt: '2026-11-11',
    }) +
    '\n-->\n允许签收前取消'
  const publish = {
    repo,
    recordsRoot: config.recordsRoot,
    body: old,
    changeReason: '初版',
    changedBy: 'user:initial',
    now: '2026-11-11T00:00:00Z',
  }
  expect(publishLibraryEntry(publish).ok).toBe(true)
  const change = {
    id,
    title: '取消',
    topics: ['order'],
    summary: '发货前可取消',
    scope: '订单',
    goal: '取消订单',
    actors: ['买家'],
    trigger: '点击取消',
    behavior: '发货后拒绝',
    rules: ['仅发货前可取消'],
    exceptions: [],
    acceptance: ['已发货订单不能取消'],
    evidence: [{ evidence_id: material.evidenceId, excerpt: source }],
    confidence: 'high',
  }
  let prompt = ''
  const service = createLibraryRebuild(config, repo, {
    run: (request) =>
      asyncResult(() => {
        prompt = request.prompt
        return completed(JSON.stringify({ candidates: [change] }))
      }),
  })
  const start = async () => {
    const { runId } = await service.start({
      by: 'owner',
      source: 'web-decision:session-first:library-rebuild',
    })
    await service.whenIdle()
    return runId
  }

  return { service, start, source, sourceFile, id, publish, readPrompt: () => prompt }
}

describe('versioned library rebuild', () => {
  it('only offers the most recent proposal for the same entry across reruns', async () => {
    const { service, start } = await proposalFixture()
    await start()
    const original = service.pendingProposals()[0]
    if (!original) throw new Error('缺少原提案')
    const runId = await start()
    expect(service.pendingProposals().map((item) => item.runId)).toEqual([runId])
    expect(() => service.confirmProposal(original, 'owner-confirm:web-decision:test')).toThrow()
    expect(repo.libraryStore.latestVersion(original.entryId)).toBe(1)
  })

  it('binds one protected change to its version, evidence, digest and owner decision', async () => {
    const { service, start, source, sourceFile, id, publish, readPrompt } = await proposalFixture()
    const runId = await start()
    expect(readPrompt()).toContain('允许签收前取消')
    expect(service.status(runId)).toMatchObject({ status: 'done', published: 0 })
    const proposal = service.pendingProposals().find((item) => item.runId === runId)
    if (!proposal) throw new Error('缺少待确认提案')
    expect(proposal).toMatchObject({ entryId: id, kind: 'proposed', baseVersion: 1 })
    expect(proposal.draftBody).toContain('发货前可取消')
    const decision = 'owner-confirm:web-decision:session-first'
    expect(service.confirm(runId, decision).confirmed).toEqual([])
    expect(repo.libraryStore.latestVersion(id)).toBe(1)
    expect(() => service.confirmProposal({ ...proposal, digest: 'wrong' }, decision)).toThrow()
    writeFileSync(sourceFile, 'export const cancelUntil = "signed"')
    expect(() => service.confirmProposal(proposal, decision)).toThrow(/源码/)
    writeFileSync(sourceFile, source)
    expect(repo.libraryStore.latestVersion(id)).toBe(1)
    expect(service.confirmProposal(proposal, decision).confirmed).toEqual([id])
    expect(repo.libraryStore.byId(id)).toMatchObject({ status: 'confirmed', entryVersion: 2 })
    expect(repo.libraryStore.version(id, 1)?.status).toBe('confirmed')
    expect(service.confirmProposal(proposal, decision).confirmed).toEqual([])
    expect(repo.libraryStore.latestVersion(id)).toBe(2)
    expect(service.pendingProposals()).toEqual([])
    const same = await start()
    expect(service.status(same)?.published).toBe(0)
    expect(service.pendingProposals()).toEqual([])
    expect(publishLibraryEntry(publish).ok).toBe(true)
    const next = await start()
    const stale = service.pendingProposals().find((item) => item.runId === next)
    if (!stale) throw new Error('缺少第二份提案')
    expect(publishLibraryEntry(publish).ok).toBe(true)
    expect(() => service.confirmProposal(stale, decision)).toThrow(/版本|变化/)
    expect(repo.libraryStore.latestVersion(id)).toBe(4)
  })

  it('counts metadata-only records and project-only entries once and reports all missing ids', async () => {
    const config = resolveConfig(
      { ...CONFIG, projectPath: dir, recordsRoot: join(dir, 'records') },
      dir,
    )
    db = Database.open(join(projectDir(config), 'records.sqlite'))
    repo = new Repository(db)
    const doc = (id: string) =>
      '<!-- library\n' +
      JSON.stringify({
        id,
        status: 'confirmed',
        title: id,
        topics: ['x'],
        source: 'user:test',
        summary: '旧规则',
        updatedAt: '2026-12-01',
      }) +
      '\n-->\n正文'
    for (let i = 0; i < 93; i++) {
      repo.libraryStore.upsertOne(
        { entry: parseLibraryEntry(doc('rule.a' + i), ''), sha256: 'old', bytes: 2 },
        '2026-12-01',
      )
    }
    repo.syncLibrary([], '2026-12-01')
    mkdirSync(join(dir, 'docs/product/library'), { recursive: true })
    writeFileSync(join(dir, 'docs/product/library/rule.file.md'), doc('rule.file'))
    let prompt = ''
    const service = createLibraryRebuild(config, repo, {
      run: (request) =>
        asyncResult(() => {
          prompt = request.prompt
          return completed('{"candidates":[]}')
        }),
    })
    const { runId } = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    const run = service.status(runId)
    if (!run) throw new Error('缺少运行报告')
    const report = readFileSync(join(run.reportPath, 'run.json'), 'utf8')
    expect(JSON.parse(report)).toMatchObject({
      baseline: { total: 94, readable: 1, missing: 93, incomplete: true },
    })
    expect(prompt).toContain('rule.a92')
    expect(prompt).toContain('正文缺失')
    expect(prompt).toContain('[rule.file] confirmed v1\n正文')
    expect(report).toContain('rule.a92')
    expect(readFileSync(join(run.reportPath, 'report.md'), 'utf8')).toContain('93 条')
  })
})

async function draftFixture(
  options: {
    readonly domain?: string
    readonly type?: string
    readonly taxonomyNodes?: readonly {
      readonly id: string
      readonly name: string
      readonly scope: string
      readonly parent: string
      readonly aliases: readonly string[]
    }[]
  } = {},
) {
  const config = resolveConfig(
    { ...CONFIG, projectPath: dir, recordsRoot: join(dir, 'records') },
    dir,
  )
  db = Database.open(join(projectDir(config), 'records.sqlite'))
  repo = new Repository(db)
  const material = (await collectRebuildMaterials(dir)).materials[0]
  if (!material) throw new Error('没有采集到材料')
  const candidate = {
    id: 'rules.cancel-shipped-order',
    ...(options.domain === undefined ? {} : { domain: options.domain }),
    ...(options.type === undefined ? {} : { type: options.type }),
    title: '已发货订单的取消',
    topics: ['order.cancel'],
    summary: '已发货订单在签收前可以取消。',
    scope: '订单履约',
    goal: '允许用户取消已发货订单。',
    actors: ['下单用户'],
    trigger: '订单已发货且未签收。',
    behavior: '系统接受取消。',
    rules: ['签收后不允许取消'],
    exceptions: ['已签收：拒绝取消'],
    acceptance: ['用户看到已取消'],
    evidence: [
      {
        evidence_id: material.evidenceId,
        kind: material.kind,
        ref: material.ref,
        locator: material.locator,
        time: material.time,
        digest: material.digest,
        excerpt: material.text.slice(0, 20),
      },
    ],
    confidence: 'high',
    gaps: [],
  }
  const service = createLibraryRebuild(config, repo, {
    run: () =>
      asyncResult(() =>
        completed(
          JSON.stringify({
            candidates: [candidate],
            ...(options.taxonomyNodes === undefined
              ? {}
              : { taxonomy_nodes: options.taxonomyNodes }),
          }),
        ),
      ),
  })
  return { service, candidate, config }
}

async function interruptAfterResponse(afterLog = false) {
  const fixture = await draftFixture()
  const store = repo.libraryRebuildStore
  const update = store.update.bind(store)
  const fault = vi.spyOn(store, 'update').mockImplementation((id, patch) => {
    if (afterLog ? patch.stage === 'review' : patch.batchesDone === 1)
      throw new Error('fixture interrupted after model response')
    update(id, patch)
  })
  const { runId } = await fixture.service.start({ by: 'fixture', source: 'test' })
  await fixture.service.whenIdle()
  fault.mockRestore()
  expect(fixture.service.status(runId)).toMatchObject({ status: 'failed', published: 0 })
  return { ...fixture, runId }
}

describe('versioned draft publication', () => {
  it('preserves the complete versioned baseline across rebuild, confirmation and clarification', async () => {
    const { service, config, candidate } = await draftFixture()
    const now = '2026-12-26T12:00:00Z'
    const directory = join(dir, 'docs/product/library')
    mkdirSync(directory, { recursive: true })
    for (let i = 0; i < 108; i++) {
      const id = `rule.existing-${i}`
      const header = {
        id,
        title: id,
        summary: '已有结论',
        topics: [id],
        status: i < 63 ? 'confirmed' : 'draft',
        source: 'user:baseline',
        updatedAt: '2026-12-25',
      }
      const body = `<!-- library\n${JSON.stringify(header)}\n-->\n初版`
      const input = {
        body,
        recordsRoot: config.recordsRoot,
        repo,
        now,
        changedBy: 'user:baseline',
        changeReason: '迁移',
      }
      expect(publishLibraryEntry(input).ok).toBe(true)
      if (i < 6) expect(publishLibraryEntry({ ...input, body: body + '修订' }).ok).toBe(true)
      if (i >= 98) writeFileSync(join(directory, id + '.md'), body)
    }
    const baseline = repo.libraryEntries()
    const history = baseline.flatMap(({ id }) => repo.libraryStore.versions(id))
    expect(history).toHaveLength(114)
    function checkBaseline() {
      const current = repo.libraryEntries().filter(({ id }) => id.startsWith('rule.existing-'))
      expect(current).toEqual(baseline)
      expect(current.flatMap(({ id }) => repo.libraryStore.versions(id))).toEqual(history)
    }
    const { runId } = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    expect(service.status(runId)).toMatchObject({ status: 'done', published: 1 })
    checkBaseline()
    expect(service.confirm(runId, 'owner-confirm:web-decision:test').confirmed).toEqual([
      candidate.id,
    ])
    checkBaseline()
    const question = '是否保留汇总？'
    vi.spyOn(repo, 'latestLibraryReview').mockReturnValue(
      JSON.stringify({
        reviewed: [],
        used: [],
        gaps: [
          { question, topic: 'summary.keep', searched: [], blocking: 'scope', reason: '待明确' },
        ],
      }),
    )
    writeBackClarificationAnswers({
      projectPath: dir,
      repo,
      now,
      reqId: 'req-1',
      questions: [{ questionId: 'q1', text: question }],
      answer: '保留汇总',
    })
    expect(repo.libraryEntry('decision.req-1.q1')).toMatchObject({
      missing: false,
      status: 'confirmed',
    })
    checkBaseline()
    expect(repo.libraryEntry(candidate.id)).toMatchObject({ missing: false, status: 'confirmed' })
  })

  it('resumes a verified pre-publication response without a second model call', async () => {
    const { config, candidate, runId } = await interruptAfterResponse()
    const runner = vi.fn(() => Promise.reject(new Error('duplicate model call')))
    const restored = createLibraryRebuild(config, repo, { run: runner })
    expect((await restored.start({ by: 'fixture', source: 'test', resumeFrom: runId })).runId).toBe(
      runId,
    )
    await restored.whenIdle()
    expect(restored.status(runId)).toMatchObject({ status: 'done', published: 1, error: '' })
    const run = restored.status(runId)
    if (!run) throw new Error('missing resumed run')
    expect(JSON.parse(run.batchLogJson)).toMatchObject([{ reusedOutput: true }])
    const original = readdirSync(run.reportPath).find((file) => file.startsWith('interrupted-'))
    if (original === undefined) throw new Error('missing original failure')
    expect(JSON.parse(readFileSync(join(run.reportPath, original), 'utf8'))).toMatchObject({
      runId,
      status: 'failed',
      error: 'fixture interrupted after model response',
    })
    expect(repo.libraryStore.latestVersion(candidate.id)).toBe(1)
    expect(runner).not.toHaveBeenCalled()
  })

  it.each(['material', 'library', 'receipt'])(
    'blocks changed %s before replaying a saved response',
    async (change) => {
      const { config, candidate, runId } = await interruptAfterResponse()
      if (change === 'material') writeFileSync(join(dir, 'docs/order.md'), 'changed evidence')
      else if (change === 'receipt')
        writeFileSync(join(projectDir(config), 'library-rebuild', runId, 'batch-1-1.json'), '{}')
      else {
        const body =
          '<!-- library\n' +
          JSON.stringify({
            id: 'fixture.new',
            title: 'new',
            status: 'draft',
            topics: ['fixture'],
            summary: 'new baseline',
            source: 'user:fixture',
            updatedAt: '2026-12-26',
          }) +
          '\n-->\nnew baseline'
        expect(
          publishLibraryEntry({
            repo,
            recordsRoot: config.recordsRoot,
            body,
            now: '2026-12-26',
            changedBy: 'fixture',
            changeReason: 'fixture revision',
          }).ok,
        ).toBe(true)
      }
      const runner = vi.fn(() => Promise.reject(new Error('unexpected call')))
      const restored = createLibraryRebuild(config, repo, { run: runner })
      await restored.start({ by: 'fixture', source: 'test', resumeFrom: runId })
      await restored.whenIdle()
      expect(restored.status(runId)).toMatchObject({ status: 'failed', published: 0 })
      expect(restored.status(runId)?.error).toContain('待核对')
      expect(repo.libraryStore.latestVersion(candidate.id)).toBe(0)
      expect(runner).not.toHaveBeenCalled()
    },
  )

  it('waits for reconciliation if another host still owns the interrupted run', async () => {
    const { runId, config } = await interruptAfterResponse()
    repo.libraryRebuildStore.update(runId, { pid: process.ppid })
    const runner = vi.fn(() => Promise.reject(new Error('unexpected call')))
    const service = createLibraryRebuild(config, repo, { run: runner })
    await expect(
      service.start({ by: 'fixture', source: 'test', resumeFrom: runId }),
    ).rejects.toThrow(/原宿主.*待核对/)
    expect(repo.libraryRebuildStore.get(runId)?.status).toBe('failed')
    expect(runner).not.toHaveBeenCalled()
  })

  it('holds an issued call without a return receipt for reconciliation', async () => {
    const { config } = await draftFixture()
    const run = vi.fn(() => Promise.reject(new Error('fixture lost response')))
    const first = createLibraryRebuild(config, repo, { run })
    const { runId } = await first.start({ by: 'fixture', source: 'test' })
    await first.whenIdle()
    const restored = createLibraryRebuild(config, repo, { run })
    await restored.start({ by: 'fixture', source: 'test', resumeFrom: runId })
    await restored.whenIdle()
    expect(restored.status(runId)?.error).toContain('待核对')
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('retains the durable version receipt across interruption and blocks blind post-publication replay', async () => {
    const { service, candidate, config } = await draftFixture()
    const store = repo.libraryRebuildStore
    const update = store.update.bind(store)
    const fault = vi.spyOn(store, 'update').mockImplementation((id, patch) => {
      if (patch.status === 'done') throw new Error('fixture stopped before final status')
      update(id, patch)
    })
    const { runId } = await service.start({ by: 'fixture', source: 'test' })
    await service.whenIdle()
    fault.mockRestore()
    const before = repo.libraryStore.versions(candidate.id)
    expect(before).toHaveLength(1)
    const interrupted = service.status(runId)
    expect(interrupted).toMatchObject({ status: 'failed', published: 1 })
    if (!interrupted) throw new Error('missing run')
    expect(JSON.parse(interrupted.publishedJson)).toMatchObject([
      { id: candidate.id, sha256: before[0]?.bodySha256 },
    ])
    const run = vi.fn(() => Promise.reject(new Error('duplicate dispatch')))
    const restored = createLibraryRebuild(config, repo, { run })
    await expect(
      restored.start({ by: 'fixture', source: 'test', resumeFrom: runId }),
    ).rejects.toThrow(/发布.*待核对/)
    expect(repo.libraryStore.versions(candidate.id)).toEqual(before)
    expect(run).not.toHaveBeenCalled()
  })

  it('rolls back the version and its file if the publication receipt cannot commit', async () => {
    const { service, candidate, config } = await draftFixture()
    const store = repo.libraryRebuildStore
    const update = store.update.bind(store)
    const fault = vi.spyOn(store, 'update').mockImplementation((id, patch) => {
      if (patch.published === 1) throw new Error('receipt fixture refused')
      update(id, patch)
    })
    const { runId } = await service.start({ by: 'fixture', source: 'test' })
    await service.whenIdle()
    fault.mockRestore()
    expect(repo.libraryStore.latestVersion(candidate.id)).toBe(0)
    const run = service.status(runId)
    if (!run) throw new Error('missing run')
    expect(run.published).toBe(0)
    expect(JSON.parse(run.publishedJson)).toEqual([])
    expect(readFileSync(join(run.reportPath, 'run.json'), 'utf8')).toContain(
      'receipt fixture refused',
    )
    expect(readdirSync(join(config.recordsRoot, 'library/entries', candidate.id))).toEqual([])
  })

  it('holds a stale publication marker after rollback without calling the model again', async () => {
    const { service, candidate, config } = await draftFixture()
    const store = repo.libraryRebuildStore
    const update = store.update.bind(store)
    const fault = vi.spyOn(store, 'update').mockImplementation((id, patch) => {
      if (patch.published === 1) throw new Error('receipt fixture refused')
      update(id, patch)
    })
    const { runId } = await service.start({ by: 'fixture', source: 'test' })
    await service.whenIdle()
    fault.mockRestore()
    expect(service.status(runId)).toMatchObject({ status: 'failed', published: 0 })
    expect(repo.libraryStore.latestVersion(candidate.id)).toBe(0)
    const marker = join(projectDir(config), 'library-rebuild', runId, 'publication-issued')
    expect(existsSync(marker)).toBe(true)
    const before = store.get(runId)
    const run = vi.fn(() => Promise.reject(new Error('duplicate dispatch')))
    const restored = createLibraryRebuild(config, repo, { run })
    await expect(
      restored.start({ by: 'fixture', source: 'test', resumeFrom: runId }),
    ).rejects.toThrow(/发布.*待核对/)
    expect(store.get(runId)).toEqual(before)
    expect(run).not.toHaveBeenCalled()
    expect(repo.libraryStore.latestVersion(candidate.id)).toBe(0)
  })

  it('keeps a file-backed draft intact when an update has no authoritative indexed version', async () => {
    const { service, candidate, config } = await draftFixture()
    const old = { ...candidate, summary: '旧规则', behavior: '按旧流程处理' }
    const previous = new LibraryRebuildService({
      config,
      store: repo.libraryRebuildStore,
      runner: {
        run: () =>
          Promise.resolve(
            completed(
              JSON.stringify({
                candidates: [old],
                taxonomy_nodes: [
                  { id: 'orders', name: '订单', scope: '订单', parent: '', aliases: [] },
                ],
              }),
            ),
          ),
      },
    })
    const before = await previous.start({ by: 'fixture', source: 'old-rebuild' })
    await previous.whenIdle()
    expect(previous.status(before.runId)).toMatchObject({ status: 'done', published: 1 })
    const path = join(dir, 'docs/product/library', candidate.id + '.md')
    const original = readFileSync(path, 'utf8')
    const next = await service.start({ by: 'fixture', source: 'versioned-rebuild' })
    await service.whenIdle()
    const saved = service.status(next.runId)
    expect(saved?.published).toBe(0)
    if (!saved) throw new Error('Missing rebuild record')
    const report = readFileSync(join(saved.reportPath, 'run.json'), 'utf8')
    expect(report).toContain('条目版本或摘要已变化')
    expect(repo.libraryStore.latestVersion(candidate.id)).toBe(0)
    expect(readFileSync(path, 'utf8')).toBe(original)
  })

  it('refuses to publish when the planned entry id disagrees with the header in its body', async () => {
    const { service, candidate } = await draftFixture()
    const original = planning.planRebuild
    const fault = vi.spyOn(planning, 'planRebuild').mockImplementationOnce((input) => {
      const plan = original(input)
      return {
        ...plan,
        publish: plan.publish.map((write) => ({ ...write, id: 'rules.different' })),
      }
    })
    try {
      const { runId } = await service.start({ by: 'owner', source: 'test' })
      await service.whenIdle()
      const run = service.status(runId)
      if (run?.reportPath === undefined || run.reportPath === '') throw new Error('缺少运行报告')
      const report: unknown = JSON.parse(readFileSync(join(run.reportPath, 'run.json'), 'utf8'))
      expect(run).toMatchObject({ status: 'failed', published: 0 })
      expect(run.error).toContain('身份不一致')
      expect(report).toMatchObject({ published: [], processedMaterials: 0, remainingMaterials: 1 })
      expect(asRecord(report)?.['errors']).toContain('rules.different：条目身份不一致')
      expect(repo.libraryStore.latestVersion(candidate.id)).toBe(0)
      expect(repo.libraryStore.latestVersion('rules.different')).toBe(0)
    } finally {
      fault.mockRestore()
    }
  })
})

describe('managed document publication', () => {
  it('writes a draft version to the store instead of a project document', async () => {
    const { service, candidate, config } = await draftFixture({
      domain: 'orders',
      type: 'rule',
      taxonomyNodes: [{ id: 'orders', name: '订单', scope: '订单', parent: '', aliases: [] }],
    })
    const { runId } = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()

    expect(service.status(runId)).toMatchObject({ status: 'done', published: 1 })
    const reportPath = service.status(runId)?.reportPath
    if (reportPath === undefined) throw new Error('缺少运行报告')
    expect(JSON.parse(readFileSync(join(reportPath, 'run.json'), 'utf8'))).toMatchObject({
      baseline: {
        total: 0,
        readable: 0,
        missing: 0,
        incomplete: false,
        source: 'empty',
        issues: [],
      },
      reviews: [{ kind: 'create' }],
      processedMaterials: 1,
      totalMaterials: 1,
    })

    expect(repo.libraryStore.latestVersion('rules.cancel-shipped-order')).toBe(1)
    const loaded = readLibraryDocument({
      recordsRoot: config.recordsRoot,
      projectPath: dir,
      id: 'rules.cancel-shipped-order',
      repo,
    })
    expect(loaded?.entry.status).toBe('draft')
    expect(service.confirm(runId, 'owner-confirm:web-decision:sample').confirmed).toEqual([
      candidate.id,
    ])
    expect(repo.libraryStore.latestVersion(candidate.id)).toBe(2)
    expect(repo.libraryStore.byId(candidate.id)).toMatchObject({
      status: 'confirmed',
      entryVersion: 2,
    })
    expect(repo.libraryStore.version(candidate.id, 1)?.status).toBe('draft')
    expect(service.confirm(runId, 'owner-confirm:web-decision:sample').confirmed).toEqual([])
    expect(repo.libraryStore.latestVersion(candidate.id)).toBe(2)

    expect(existsSync(join(dir, 'docs/product'))).toBe(false)
    expect(loadTaxonomy(config).assignments).toEqual([
      { entryId: candidate.id, domain: 'orders', type: 'rule', crossRefs: [] },
    ])
  })
})

function completed(text: string) {
  return {
    status: 'completed' as const,
    text,
    sessionId: 'session',
    reason: '',
    transcriptPath: '',
    durationMs: 0,
    toolCalls: [],
  }
}

it('offers verified interrupted batches for recovery without claiming them or replaying a missing reply', async () => {
  const { config, runId } = await interruptAfterResponse()
  const store = repo.libraryRebuildStore
  const run = store.get(runId)
  if (!run) throw new Error('missing interrupted run')
  const directory = join(projectDir(config), 'library-rebuild', runId)
  const before = readdirSync(directory)
  expect(hasRebuildCheckpoint(store, run, config)).toBe(true)
  expect(store.get(runId)).toEqual(run)
  expect(readdirSync(directory)).toEqual(before)
  writeFileSync(join(directory, 'batch-1-1.json'), '{"state":"issued"}')
  expect(hasRebuildCheckpoint(store, run, config)).toBe(false)
})

describe('archived rebuild receipts', () => {
  async function recoveryFixture(afterLog = false) {
    const { candidate, config, runId } = await interruptAfterResponse(afterLog)
    const dispatch = vi.fn(() => Promise.reject(new Error('unexpected model call')))
    const restored = createLibraryRebuild(config, repo, { run: dispatch })
    const resume = (id = runId) => restored.start({ by: 'fixture', source: 'test', resumeFrom: id })
    const path = join(projectDir(config), 'library-rebuild', runId)
    return { candidate, runId, dispatch, restored, resume, path }
  }

  it.each([
    ['legacy identity', '运行身份待核对'],
    ['missing plan', '缺少该运行的批次回执'],
    ['invalid owner PID', '原宿主仍在运行或存活状态不明'],
    ['malformed plan', '回执内容无法解析'],
  ])('holds a failed run with %s before claiming it', async (caseName, reason) => {
    const { runId, dispatch, resume, path, candidate } = await recoveryFixture()
    const store = repo.libraryRebuildStore
    let target = runId
    if (caseName === 'legacy identity') {
      const initial = store.get(runId)
      if (!initial) throw new Error('missing failed run')
      target = 'legacy-rebuild'
      store.save({ ...initial, runId: target })
    } else if (caseName === 'missing plan') rmSync(join(path, 'batch-plan.json'))
    else if (caseName === 'invalid owner PID') store.update(runId, { pid: 0 })
    else writeFileSync(join(path, 'batch-plan.json'), '{')
    const before = store.get(target)
    await expect(resume(target)).rejects.toThrow(reason)
    expect(store.get(target)).toEqual(before)
    expect(repo.libraryStore.latestVersion(candidate.id)).toBe(0)
    expect(dispatch).not.toHaveBeenCalled()
  })

  it.each(['unchanged', 'altered'])(
    'checks the %s interrupted history snapshot after a claim was rejected',
    async (mode) => {
      const { runId, dispatch, resume, path, restored, candidate } = await recoveryFixture()
      const before = repo.libraryRebuildStore.get(runId)
      db.prepare(
        "CREATE TRIGGER hold_retry BEFORE UPDATE OF status ON library_rebuilds WHEN NEW.status='queued' BEGIN SELECT RAISE(ABORT,'retry held'); END",
      ).run()
      await expect(resume()).rejects.toThrow('retry held')
      db.prepare('DROP TRIGGER hold_retry').run()
      expect(repo.libraryRebuildStore.get(runId)).toEqual(before)
      const history = readdirSync(path).filter((file) => file.startsWith('interrupted-'))
      expect(history).toHaveLength(1)
      const file = history[0]
      if (file === undefined) throw new Error('missing interrupted history')
      const original = readFileSync(join(path, file), 'utf8')
      expect(JSON.parse(original)).toMatchObject({ runId, status: 'failed', published: 0 })
      if (mode === 'altered') {
        writeFileSync(join(path, file), original + ' ')
        await expect(resume()).rejects.toThrow('原中断记录摘要不符')
        expect(repo.libraryStore.latestVersion(candidate.id)).toBe(0)
        expect(readFileSync(join(path, file), 'utf8')).toBe(original + ' ')
      } else {
        await resume()
        await restored.whenIdle()
        expect(restored.status(runId)).toMatchObject({ status: 'done', published: 1 })
        expect(repo.libraryStore.latestVersion(candidate.id)).toBe(1)
        expect(readFileSync(join(path, file), 'utf8')).toBe(original)
      }
      expect(dispatch).not.toHaveBeenCalled()
    },
  )

  it.each([
    ['missing', '缺少完整调用回执'],
    ['invalid JSON', '回执内容无法解析'],
    ['incomplete payload', '批次回执内容缺失'],
  ])('stops on a %s receipt for a batch already logged as finished', async (damage, reason) => {
    const { runId, dispatch, resume, path, restored, candidate } = await recoveryFixture(true)
    expect(repo.libraryRebuildStore.get(runId)?.batchesDone).toBe(1)
    const name = 'batch-1-1.json'
    const file = join(path, name)
    if (damage === 'missing') rmSync(file)
    else if (damage === 'invalid JSON') writeFileSync(file, '{')
    else {
      const payload = JSON.stringify({ completed: true, calledTools: false, reason: 'completed' })
      const digest = createHash('sha256')
        .update(JSON.stringify([runId, name, payload]))
        .digest('hex')
      writeFileSync(file, JSON.stringify({ payload, digest }))
    }
    await resume()
    await restored.whenIdle()
    expect(restored.status(runId)).toMatchObject({ status: 'failed', published: 0 })
    expect(restored.status(runId)?.error).toContain(reason)
    expect(repo.libraryStore.latestVersion(candidate.id)).toBe(0)
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('recovers a verified batch after the recorded host process has exited', async () => {
    const { runId, dispatch, resume, restored, candidate } = await recoveryFixture()
    const host = spawnSync(process.execPath, ['--version'], { stdio: 'ignore' })
    expect(host.status).toBe(0)
    repo.libraryRebuildStore.update(runId, { pid: host.pid })
    await resume()
    await restored.whenIdle()
    expect(restored.status(runId)).toMatchObject({ status: 'done', published: 1, error: '' })
    expect(repo.libraryStore.latestVersion(candidate.id)).toBe(1)
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('leaves the draft unpublished when the returned batch cannot be checkpointed', async () => {
    const { config, candidate } = await draftFixture()
    const run = vi.fn((request: AgentRunRequest) =>
      asyncResult(() => {
        const runId = request.parentWorkKey?.replace('library-rebuild:', '')
        if (runId === undefined) throw new Error('missing run identity')
        const file = join(projectDir(config), 'library-rebuild', runId, 'batch-1-1.json')
        rmSync(file)
        mkdirSync(file)
        writeFileSync(join(file, 'original'), 'retain')
        return completed(JSON.stringify({ candidates: [candidate] }))
      }),
    )
    const service = createLibraryRebuild(config, repo, { run })
    const { runId } = await service.start({ by: 'fixture', source: 'test' })
    await service.whenIdle()
    const result = service.status(runId)
    expect(result).toMatchObject({ status: 'failed', published: 0 })
    expect(result?.error).toContain('回执 batch-1-1.json 未能写入')
    expect(repo.libraryStore.latestVersion(candidate.id)).toBe(0)
    expect(run).toHaveBeenCalledTimes(1)
    expect(
      readFileSync(
        join(projectDir(config), 'library-rebuild', runId, 'batch-1-1.json', 'original'),
        'utf8',
      ),
    ).toBe('retain')
  })

  it('retains both draft identities when a later rebuild revisits entries from the same run', async () => {
    const { config, candidate } = await draftFixture()
    const other = { ...candidate, id: 'rules.refund', title: '退款操作', topics: ['refund'] }
    const service = createLibraryRebuild(config, repo, {
      run: () => asyncResult(() => completed(JSON.stringify({ candidates: [candidate, other] }))),
    })
    const first = await service.start({ by: 'fixture', source: 'test' })
    await service.whenIdle()
    expect(service.status(first.runId)).toMatchObject({ status: 'done', published: 2 })
    const rerun = await service.start({ by: 'fixture', source: 'test' })
    await service.whenIdle()
    const result = service.status(rerun.runId)
    expect(result).toMatchObject({ status: 'done', published: 0 })
    expect(repo.libraryStore.latestVersion(candidate.id)).toBe(1)
    expect(repo.libraryStore.latestVersion(other.id)).toBe(1)
    if (!result) throw new Error('missing repeat report')
    expect(JSON.parse(readFileSync(join(result.reportPath, 'run.json'), 'utf8'))).toMatchObject({
      summary: { unchanged: 2 },
      remainingMaterials: 0,
    })
  })
})

describe('legacy directory rebuilds', () => {
  it('requires a registered baseline before a versioned publisher updates a file-only draft', async () => {
    const { candidate, config } = await draftFixture()
    const fileOnly = createLibraryRebuild(
      config,
      {
        libraryRebuildStore: repo.libraryRebuildStore,
        syncLibrary: () => {},
      },
      { run: () => asyncResult(() => completed(JSON.stringify({ candidates: [candidate] }))) },
    )
    const original = await fileOnly.start({ by: 'fixture', source: 'test' })
    await fileOnly.whenIdle()
    expect(fileOnly.status(original.runId)?.published).toBe(1)
    const path = join(dir, 'docs/product/library', candidate.id + '.md')
    const firstBody = readFileSync(path, 'utf8')
    expect(repo.libraryStore.byId(candidate.id)).toBeNull()

    const revised = { ...candidate, rules: ['发货后不可取消。'] }
    const service = createLibraryRebuild(config, repo, {
      run: () => asyncResult(() => completed(JSON.stringify({ candidates: [revised] }))),
    })
    const start = await service.start({ by: 'fixture', source: 'test' })
    await service.whenIdle()
    const run = service.status(start.runId)
    if (!run) throw new Error('missing rebuild report')
    expect(run.published).toBe(0)
    expect(readFileSync(join(run.reportPath, 'run.json'), 'utf8')).toContain('版本或摘要已变化')
    expect(readFileSync(path, 'utf8')).toBe(firstBody)
    expect(repo.libraryStore.latestVersion(candidate.id)).toBe(0)
  })

  it('keeps a source-backed proposal pending when rebuilding into project files without version storage', async () => {
    const { candidate, config } = await draftFixture()
    const source = 'export const canCancel = false'
    writeFileSync(join(dir, 'order.ts'), source)
    const material = (await collectRebuildMaterials(dir, { source: 'always' })).materials.find(
      (m) => m.ref === 'order.ts',
    )
    if (!material) throw new Error('missing source fixture')
    const directory = join(dir, 'docs/product/library')
    mkdirSync(directory, { recursive: true })
    const path = join(directory, candidate.id + '.md')
    const firstBody =
      '<!-- library\n' +
      JSON.stringify({
        id: candidate.id,
        title: candidate.title,
        status: 'confirmed',
        topics: candidate.topics,
        summary: candidate.summary,
        source: 'owner-confirm:fixture',
        updatedAt: '2026-12-01',
      }) +
      '\n-->\n先前确认的结论'
    writeFileSync(path, firstBody)
    const proposed = {
      ...candidate,
      behavior: '系统拒绝取消。',
      evidence: [{ evidence_id: material.evidenceId, excerpt: source }],
    }
    const service = createLibraryRebuild(
      config,
      { libraryRebuildStore: repo.libraryRebuildStore, syncLibrary: () => {} },
      { run: () => asyncResult(() => completed(JSON.stringify({ candidates: [proposed] }))) },
    )
    const { runId } = await service.start({ by: 'fixture', source: 'test' })
    await service.whenIdle()
    const result = service.status(runId)
    if (!result) throw new Error('missing proposal report')
    expect(result).toMatchObject({ published: 0, status: 'done' })
    expect(JSON.parse(readFileSync(join(result.reportPath, 'run.json'), 'utf8'))).toMatchObject({
      reviews: [{ id: candidate.id, kind: 'proposed' }],
      remainingEvidence: [material.evidenceId],
      summary: { proposed: 1 },
    })
    expect(service.pendingProposals()).toEqual([])
    expect(readFileSync(path, 'utf8')).toBe(firstBody)
  })
})
