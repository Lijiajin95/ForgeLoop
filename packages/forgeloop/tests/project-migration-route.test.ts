import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { loadLibraryFromStore } from '../src/runtime/library-storage.js'
import { createBoardFetch } from '../src/runtime/board-route.js'
import { Coordinator } from '../src/runtime/coordinator.js'
import type { ForgeLoopRuntime } from '../src/runtime/service.js'
import type { ForgeLoopConfig } from '../src/config.js'

interface MigrateEndpoint {
  readonly counts: {
    readonly toLibrary: number
    readonly toState: number
    readonly skipped: number
  }
  readonly libraryWritten: number
  readonly stateWritten: number
  readonly skippedUnchanged: number
}

let dir = ''
let records = ''
let db: Database
let repo: Repository

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-migrate-route-'))
  records = join(dir, '.forgeloop')
  mkdirSync(records, { recursive: true })
  db = Database.open(join(records, 'records.sqlite'))
  repo = new Repository(db)
})

afterEach(() => {
  db.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function write(relative: string, text: string): void {
  const absolute = join(dir, relative)
  mkdirSync(join(absolute, '..'), { recursive: true })
  writeFileSync(absolute, text, 'utf8')
}

function isStubObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isRuntimeStub(value: unknown): value is ForgeLoopRuntime {
  return isStubObject(value)
}

function isConfigStub(value: unknown): value is ForgeLoopConfig {
  return isStubObject(value)
}

function isCoordinatorStub(value: unknown): value is Coordinator {
  return isStubObject(value)
}

function endpointFetch(): (request: Request) => Promise<Response> {
  const runtime: unknown = { repo }
  const config: unknown = {
    projectPath: dir,
    recordsRoot: records,
    owner: 'owner',
    project: 'forgeloop',
  }
  const coordinator: unknown = { abortRequirement: () => true }
  if (!isRuntimeStub(runtime) || !isConfigStub(config) || !isCoordinatorStub(coordinator)) {
    throw new Error('端点桩必须是对象')
  }
  return createBoardFetch(runtime, config, coordinator)
}

async function callEndpoint(
  endpoint: string,
  body: Record<string, unknown> = {},
): Promise<{ status: number; payload: Record<string, unknown> }> {
  const fetch = endpointFetch()
  const response = await fetch(
    new Request('http://localhost/api/forgeloop/board', {
      method: 'POST',
      body: JSON.stringify({ endpoint, ...body }),
    }),
  )
  const payload: unknown = await response.json()
  if (!isStubObject(payload)) throw new Error('看板响应体必须是对象')
  return { status: response.status, payload }
}

describe('项目迁移的工作台端点', () => {
  it('计划端点给出三份去向统计', async () => {
    write('docs/goals.md', '# 目标\n')
    write('docs/verification/status.md', '# 状态\n')
    write('packages/x/a.ts', 'export const a = 1\n')
    const { planFor, summarizePlan } = await import('../src/domain/migration-plan.js')
    const { scanMigrationFiles } = await import('../src/runtime/project-migration.js')
    const planned = scanMigrationFiles(dir).map((file) => planFor(file.path))
    const counts = summarizePlan(planned)
    expect(counts.toLibrary).toBe(1)
    expect(counts.toState).toBe(1)
    expect(counts.total).toBe(2)
  })

  it('执行端点返回写入计数并可读回条目', async () => {
    write('docs/goals.md', '# 目标\n\n第一段说明。\n')
    const { runProjectMigration } = await import('../src/runtime/project-migration.js')
    const outcome = runProjectMigration({
      projectPath: dir,
      recordsRoot: records,
      repo,
      now: '2026-12-06T00:00:00.000Z',
    })
    const view: MigrateEndpoint = outcome
    expect(view.libraryWritten).toBe(1)
    expect(loadLibraryFromStore(records, repo).entries.length).toBe(1)
  })

  it('重复执行报告跳过而不是重复写入', async () => {
    write('docs/verification/status.md', '# 状态\n\n内容。\n')
    const { runProjectMigration } = await import('../src/runtime/project-migration.js')
    runProjectMigration({
      projectPath: dir,
      recordsRoot: records,
      repo,
      now: '2026-12-06T00:00:00.000Z',
    })
    const second = runProjectMigration({
      projectPath: dir,
      recordsRoot: records,
      repo,
      now: '2026-12-06T01:00:00.000Z',
    })
    expect(second.stateWritten).toBe(0)
    expect(second.skippedUnchanged).toBe(1)
    expect(repo.stateStore.list(10).length).toBe(1)
  })

  it('计划端点经看板返回去向统计与条目列表', async () => {
    write('docs/goals.md', '# 目标\n')
    write('docs/verification/status.md', '# 状态\n')
    const { status, payload } = await callEndpoint('project-migration-plan')
    expect(status).toBe(200)
    expect(payload['ok']).toBe(true)
    const value = payload['value']
    if (!isStubObject(value)) throw new Error('端点返回值必须是对象')
    const counts = value['counts']
    if (!isStubObject(counts)) throw new Error('统计必须是对象')
    expect(counts['toLibrary']).toBe(1)
    expect(counts['toState']).toBe(1)
    expect(counts['total']).toBe(2)
    const entries = value['entries']
    expect(Array.isArray(entries)).toBe(true)
  })

  it('执行端点经看板写入条目并回报来源与计数', async () => {
    write('docs/goals.md', '# 目标\n\n第一段说明。\n')
    const { status, payload } = await callEndpoint('project-migration-run', { sessionId: 's-1' })
    expect(status).toBe(200)
    expect(payload['ok']).toBe(true)
    const value = payload['value']
    if (!isStubObject(value)) throw new Error('端点返回值必须是对象')
    expect(value['requestedBy']).toBe('owner')
    expect(value['source']).toBe('web-decision:s-1:project-migration')
    expect(value['libraryWritten']).toBe(1)
    expect(value['failed']).toBe(0)
    expect(loadLibraryFromStore(records, repo).entries.length).toBe(1)
  })

  it('执行端点缺少会话身份时来源标注为 unknown-session', async () => {
    write('docs/goals.md', '# 目标\n\n说明。\n')
    const { status, payload } = await callEndpoint('project-migration-run')
    expect(status).toBe(200)
    const value = payload['value']
    if (!isStubObject(value)) throw new Error('端点返回值必须是对象')
    expect(value['source']).toBe('web-decision:unknown-session:project-migration')
  })
})
it('已迁移过的文档不再出现在待迁移计数里', async () => {
  write('CONTEXT.md', '# 术语\n\n领域用词。\n')
  const run = await callEndpoint('project-migration-run', { sessionId: 's-0' })
  if (!isStubObject(run.payload['value'])) throw new Error('执行结果必须是对象')
  expect(run.payload['value']['libraryWritten']).toBe(1)

  const { status, payload } = await callEndpoint('project-migration-plan')
  expect(status).toBe(200)
  if (!isStubObject(payload['value'])) throw new Error('端点返回值必须是对象')
  const counts = payload['value']['counts']
  if (!isStubObject(counts)) throw new Error('统计必须是对象')
  expect(counts['toLibrary']).toBe(0)
  expect(counts['alreadyMigrated']).toBe(1)
})

it('counts only pending archives and changed document content in preview', async () => {
  write('docs/product/a.html', 'demo')
  write('HANDOFF.md', 'old')
  write('docs/overview.md', 'before')
  expect((await callEndpoint('project-migration-run')).payload['value']).toMatchObject({
    archiveWritten: 1,
    stateWritten: 1,
    libraryWritten: 1,
  })
  expect((await callEndpoint('project-migration-plan')).payload['value']).toMatchObject({
    counts: { alreadyMigrated: 3 },
  })
  write('docs/product/a.html', 'edited')
  write('HANDOFF.md', 'new')
  write('docs/overview.md', 'after')
  expect((await callEndpoint('project-migration-plan')).payload['value']).toMatchObject({
    counts: { alreadyMigrated: 0, toArchive: 1, toState: 1, toLibrary: 1 },
  })
})
