import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { planFor } from '../src/domain/migration-plan.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { sendDeploymentAlert } from '../src/runtime/deployment-alerts.js'
import { runFormalTest } from '../src/runtime/formal-test.js'
import { readLogTail } from '../src/runtime/log-tail.js'
import {
  migrationIsCurrent,
  runProjectMigration,
  scanMigrationFiles,
} from '../src/runtime/project-migration.js'
import { resolveProjectDoc } from '../src/runtime/project-docs.js'
import { publishStateSnapshot, readStateSnapshot } from '../src/runtime/state-storage.js'
import { fetchWeb, searchWeb } from '../src/runtime/web-tools.js'

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return {
    ...fs,
    readSync: vi.fn(fs.readSync),
    readFileSync: vi.fn(fs.readFileSync),
    renameSync: vi.fn(fs.renameSync),
    statSync: vi.fn(fs.statSync),
    realpathSync: Object.assign(vi.fn(fs.realpathSync), { native: fs.realpathSync.native }),
  }
})

let dir = ''
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'forgeloop-runtime-boundaries-')))
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

describe('host subprocess contract', () => {
  it.each([
    { label: 'no handle', value: null },
    { label: 'no termination method', value: { done: Promise.resolve({ exitCode: 0 }) } },
    {
      label: 'no completion promise',
      value: { terminate: () => undefined, done: { exitCode: 0 } },
    },
  ])('refuses to produce formal evidence when the host returns $label', async ({ value }) => {
    const logPath = join(dir, 'formal.log')
    await expect(
      runFormalTest({
        ctx: { subprocess: { spawn: () => value } },
        cwd: dir,
        argv: ['node', '--version'],
        timeoutMs: 1000,
        logPath,
      }),
    ).rejects.toThrow('subprocess.spawn 返回值不符合接口')
    expect(existsSync(logPath)).toBe(false)
  })
})

describe('provider response validation', () => {
  it('rejects blank addresses before sending and distinguishes malformed JSON from a valid empty result', async () => {
    vi.stubEnv('DEEPSEEK_API_KEY', 'unit-test-key')
    vi.stubEnv('FORGELOOP_WEB_BASE_URL', ' ')
    const request = vi
      .fn()
      .mockResolvedValueOnce(new Response('{'))
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(Response.json({ results: null }))
      .mockResolvedValueOnce(Response.json('unusable body'))
      .mockResolvedValueOnce(Response.json({ message: 'no error object' }, { status: 503 }))
    vi.stubGlobal('fetch', request)
    expect(await fetchWeb('  ')).toEqual({ ok: false, reason: '页面地址不能为空' })
    expect(request).not.toHaveBeenCalled()
    expect(await searchWeb('项目')).toEqual({ ok: false, reason: '联网接口返回的不是 JSON' })
    expect(request).toHaveBeenCalledWith(
      'https://api.deepseek.com/v1/tools/search',
      expect.objectContaining({ method: 'POST' }),
    )
    for (const query of ['缺失对象', '无结果']) {
      expect(await searchWeb(query)).toEqual({ ok: true, data: { query, results: [] } })
    }
    expect(await fetchWeb('https://example.org')).toEqual({
      ok: false,
      reason: '页面没有可读正文：https://example.org/',
    })
    expect(await searchWeb('不可用')).toEqual({
      ok: false,
      reason: '联网请求失败（HTTP 503，请求失败）',
    })
  })

  it('keeps a non-Error rejection from the last failed alert delivery', async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 500 })
      .mockRejectedValueOnce('notification service unavailable')
    expect(
      await sendDeploymentAlert('https://alerts.invalid', { event: 'failure' }, 1, request),
    ).toEqual({ ok: false, error: 'notification service unavailable' })
    expect(request).toHaveBeenCalledTimes(2)
  })
})

describe('file evidence under concurrent changes', () => {
  it('stops reading a log that was truncated between its size check and first read', () => {
    const log = join(dir, 'service.log')
    writeFileSync(log, 'a'.repeat(512))
    vi.mocked(readSync).mockReturnValueOnce(0)
    expect(readLogTail(log, 128)).toEqual([])
  })

  it('rejects a document or its parent that disappears during canonicalization', () => {
    const lost = () => {
      throw new Error('entry removed')
    }
    expect(resolveProjectDoc(join(dir, 'missing'), 'readme.md')).toEqual({
      ok: false,
      reason: '项目目录不存在或不可解析',
    })
    const docs = join(dir, 'docs')
    mkdirSync(docs)
    writeFileSync(join(docs, 'old.md'), 'old')
    for (const name of ['old.md', 'new.md']) {
      vi.mocked(realpathSync).mockReturnValueOnce(dir).mockImplementationOnce(lost)
      expect(resolveProjectDoc(dir, 'docs/' + name)).toEqual({
        ok: false,
        reason: '文档路径不可解析',
      })
    }
    vi.mocked(statSync).mockImplementationOnce(lost)
    expect(resolveProjectDoc(dir, 'docs/old.md')).toEqual({
      ok: false,
      reason: '文档不存在或不可读',
    })
  })

  it('removes the temporary state file and avoids registering a snapshot if the final rename fails', () => {
    const repo = new Repository(Database.open(':memory:'))
    try {
      vi.mocked(renameSync).mockImplementationOnce(() => {
        throw new Error('volume disconnected')
      })
      const result = publishStateSnapshot({
        repo,
        recordsRoot: dir,
        snapshotId: 'snap-1',
        kind: 'status',
        summary: '当前状态',
        body: '原始记录',
        at: '2026-12-01T00:00:00.000Z',
      })
      expect(result).toEqual({ ok: false, reason: '写入状态正文失败：volume disconnected' })
      expect(readdirSync(join(dir, 'state'))).toEqual([])
      expect(repo.stateStore.list(1)).toEqual([])
    } finally {
      repo.close()
    }
  })

  it('verifies the digest of a legacy state entry using its absolute path', () => {
    const repo = new Repository(Database.open(':memory:'))
    try {
      const bodyPath = join(dir, 'saved-state.md')
      writeFileSync(bodyPath, 'original')
      repo.stateStore.append({
        snapshotId: 'legacy',
        kind: 'status',
        summary: '旧记录',
        bodyPath,
        bodySha256: createHash('sha256').update('original').digest('hex'),
        at: '2026-12-01T00:00:00.000Z',
      })
      const movedRoot = join(dir, 'moved')
      expect(readStateSnapshot(movedRoot, repo, 'legacy')).toBe('original')
      writeFileSync(bodyPath, 'modified')
      expect(() => readStateSnapshot(movedRoot, repo, 'legacy')).toThrow('状态快照正文摘要不符')
    } finally {
      repo.close()
    }
  })
})

describe('project migration evidence under file changes', () => {
  let repo: Repository
  beforeEach(() => {
    repo = new Repository(Database.open(':memory:'))
  })
  afterEach(() => {
    repo.close()
  })

  function migrationInput() {
    return {
      repo,
      projectPath: dir,
      recordsRoot: join(dir, '.forgeloop'),
      now: '2026-12-06T00:00:00.000Z',
    }
  }

  function migrate() {
    return runProjectMigration(migrationInput())
  }

  it('skips unreadable sources and directories during inventory', () => {
    const source = join(dir, 'doc.md')
    writeFileSync(source, '# title')
    expect(scanMigrationFiles(source)).toEqual([])
    vi.mocked(statSync).mockImplementationOnce(() => {
      throw new Error('permission denied')
    })
    expect(scanMigrationFiles(dir)).toEqual([])
    expect(scanMigrationFiles(dir)).toEqual([{ path: 'doc.md', bytes: 7 }])
  })

  it.each([
    { path: 'docs/a.md', target: 'library' },
    { path: 'docs/verification/run.md', target: 'state' },
  ])(
    'records a $target read failure after a successful inventory without publishing data',
    ({ path, target }) => {
      const source = join(dir, path)
      mkdirSync(dirname(source), { recursive: true })
      writeFileSync(source, '# title')
      vi.mocked(readFileSync).mockImplementationOnce(() => {
        throw new Error('mount unavailable')
      })
      const outcome = migrate()
      expect(outcome).toMatchObject({
        failed: 1,
        stateWritten: 0,
        libraryWritten: 0,
        results: [{ path, target, ok: false, reason: 'mount unavailable' }],
      })
      expect(repo.libraryStore.list()).toHaveLength(0)
      expect(repo.stateStore.list(1)).toHaveLength(0)
    },
  )

  it('reports a source removed between inventory and publication without writing a version', () => {
    const source = join(dir, 'doc.md')
    writeFileSync(source, '# removed')
    const metadata = statSync(source)
    vi.mocked(statSync).mockImplementationOnce(() => {
      rmSync(source)
      return metadata
    })
    const outcome = migrate()
    expect(outcome).toMatchObject({
      counts: { total: 1 },
      failed: 1,
      results: [{ path: 'doc.md', target: 'library', ok: false }],
      libraryWritten: 0,
      stateWritten: 0,
    })
    expect(outcome.results[0]?.reason).toContain('ENOENT')
    expect(repo.libraryStore.list()).toEqual([])
  })

  it('distinguishes skipped package notes, missing library sources, and migrated status records', () => {
    mkdirSync(join(dir, 'packages'))
    mkdirSync(join(dir, 'docs', 'verification'), { recursive: true })
    writeFileSync(join(dir, 'packages', 'internal.md'), '# Internal')
    writeFileSync(join(dir, 'docs', 'architecture.md'), '# 架构\n\n分层说明。')
    writeFileSync(join(dir, 'docs', 'verification', 'result.md'), '# 验证结果')
    expect(migrate()).toMatchObject({
      counts: { total: 3, skipped: 1 },
      failed: 0,
      stateWritten: 1,
      libraryWritten: 1,
    })
    const current = (path: string) => migrationIsCurrent(migrationInput(), planFor(path))
    expect(repo.libraryStore.latestVersion('doc.architecture')).toBe(1)
    expect(current('docs\\architecture.md')).toBe(true)
    expect(current('packages/internal.md')).toBe(false)
    expect(current('docs/verification/result.md')).toBe(true)
    expect(current('docs/verification/other.md')).toBe(false)
    writeFileSync(join(dir, 'docs', 'architecture.md'), '# 已修改的架构')
    expect(current('docs/architecture.md')).toBe(false)
    rmSync(join(dir, 'docs', 'architecture.md'))
    expect(current('docs/architecture.md')).toBe(false)
  })
})
