import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { parseLibraryEntry } from '../src/domain/library.js'
import { projectDir, resolveConfig, type RawConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { createLibraryRebuild } from '../src/runtime/library-rebuild.js'
import { collectRebuildMaterials } from '../src/runtime/library-extract.js'
import { readLibraryDocument } from '../src/runtime/library-docs.js'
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

describe('versioned library rebuild', () => {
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

  it('writes a draft version to the store instead of a project document', async () => {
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
