import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import * as planning from '../src/domain/library-rebuild.js'
import { asRecord } from '../src/domain/json.js'
import { parseLibraryEntry } from '../src/domain/library.js'
import { projectDir, resolveConfig, type RawConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { createLibraryRebuild } from '../src/runtime/library-rebuild.js'
import { collectRebuildMaterials } from '../src/runtime/library-extract.js'
import { publishLibraryEntry } from '../src/runtime/library-storage.js'
import { readLibraryDocument } from '../src/runtime/library-docs.js'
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

  async function draftFixture() {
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
      run: () => asyncResult(() => completed(JSON.stringify({ candidates: [candidate] }))),
    })
    return { service, candidate, config }
  }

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
      expect(report).toMatchObject({ published: [] })
      expect(asRecord(report)?.['errors']).toContain('rules.different：条目身份不一致')
      expect(repo.libraryStore.latestVersion(candidate.id)).toBe(0)
      expect(repo.libraryStore.latestVersion('rules.different')).toBe(0)
    } finally {
      fault.mockRestore()
    }
  })

  it('writes a draft version to the store instead of a project document', async () => {
    const { service, candidate, config } = await draftFixture()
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

    expect(existsSync(join(dir, 'docs/product/library/rules.cancel-shipped-order.md'))).toBe(false)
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
