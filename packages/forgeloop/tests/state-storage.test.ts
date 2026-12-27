import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import {
  publishStateSnapshot,
  stateBodyPath,
  readStateSnapshot,
} from '../src/runtime/state-storage.js'

let dir = ''
let records = ''
let db: Database
let repo: Repository

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-state-storage-'))
  records = join(dir, 'records')
  mkdirSync(records, { recursive: true })
  db = Database.open(join(records, 'records.sqlite'))
  repo = new Repository(db)
})

afterEach(() => {
  db.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('状态快照落盘', () => {
  it('写入后文件存在且表行可读', () => {
    const result = publishStateSnapshot({
      recordsRoot: records,
      repo,
      snapshotId: 'snap-2026-12-04',
      at: '2026-12-04T22:00:00.000Z',
      kind: 'status',
      summary: '当前形态与缺口',
      body: '# 状态\n\n正文',
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(existsSync(result.bodyPath)).toBe(true)
    const row = repo.stateStore.current()
    expect(row?.snapshotId).toBe('snap-2026-12-04')
    expect(row?.bodySha256).toBe(result.bodySha256)
  })

  it('正文摘要与实际文件一致', () => {
    const body = '# 状态\n\n内容'
    const result = publishStateSnapshot({
      recordsRoot: records,
      repo,
      snapshotId: 's1',
      at: '2026-12-04T00:00:00.000Z',
      kind: 'status',
      summary: '摘要',
      body,
    })
    if (!result.ok) return
    const onDisk = readFileSync(result.bodyPath, 'utf8')
    expect(createHash('sha256').update(onDisk, 'utf8').digest('hex')).toBe(result.bodySha256)
  })

  it('拒绝空摘要与空 id', () => {
    expect(() =>
      publishStateSnapshot({
        recordsRoot: records,
        repo,
        snapshotId: '',
        at: '2026-12-04T00:00:00.000Z',
        kind: 'status',
        summary: '摘要',
        body: '正文',
      }),
    ).toThrow()
    expect(() =>
      publishStateSnapshot({
        recordsRoot: records,
        repo,
        snapshotId: 's1',
        at: '2026-12-04T00:00:00.000Z',
        kind: 'status',
        summary: '  ',
        body: '正文',
      }),
    ).toThrow()
  })

  it('重复快照 id 被拒绝且不改动已有文件', () => {
    const first = publishStateSnapshot({
      recordsRoot: records,
      repo,
      snapshotId: 'dup',
      at: '2026-12-04T00:00:00.000Z',
      kind: 'status',
      summary: '首次',
      body: '原始正文',
    })
    if (!first.ok) return
    const original = readFileSync(first.bodyPath, 'utf8')
    expect(() =>
      publishStateSnapshot({
        recordsRoot: records,
        repo,
        snapshotId: 'dup',
        at: '2026-12-05T00:00:00.000Z',
        kind: 'status',
        summary: '重复',
        body: '新正文',
      }),
    ).toThrow()
    expect(readFileSync(first.bodyPath, 'utf8')).toBe(original)
  })

  it('快照正文路径落在 records 的 state 目录下', () => {
    const path = stateBodyPath(records, 'snap-1')
    expect(path.replaceAll('\\', '/')).toContain('state/snap-1.md')
    expect(path.startsWith(records)).toBe(true)
  })

  it('读回已登记的快照正文', () => {
    const result = publishStateSnapshot({
      recordsRoot: records,
      repo,
      snapshotId: 's1',
      at: '2026-12-04T00:00:00.000Z',
      kind: 'status',
      summary: '摘要',
      body: '正文内容',
    })
    if (!result.ok) return
    expect(readStateSnapshot(records, repo, 's1')).toContain('正文内容')
  })

  it('缺行或摘要不符时读取失败', () => {
    expect(() => readStateSnapshot(records, repo, 'missing')).toThrow()
  })

  it('登记失败时回滚已写入的正文', () => {
    const append = repo.stateStore.append.bind(repo.stateStore)
    repo.stateStore.append = () => {
      throw new Error('表写入失败')
    }
    try {
      const result = publishStateSnapshot({
        recordsRoot: records,
        repo,
        snapshotId: 'rollback',
        at: '2026-12-04T00:00:00.000Z',
        kind: 'status',
        summary: '摘要',
        body: '正文',
      })
      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(result.reason).toContain('登记状态快照失败')
      expect(existsSync(stateBodyPath(records, 'rollback'))).toBe(false)
    } finally {
      repo.stateStore.append = append
    }
  })

  it('正文缺失或摘要不符时拒绝读取', () => {
    const result = publishStateSnapshot({
      recordsRoot: records,
      repo,
      snapshotId: 'tampered',
      at: '2026-12-04T00:00:00.000Z',
      kind: 'status',
      summary: '摘要',
      body: '原始正文',
    })
    if (!result.ok) return
    expect(readStateSnapshot(records, repo, 'tampered')).toBe('原始正文')
    writeFileSync(result.bodyPath, '被改写', 'utf8')
    expect(() => readStateSnapshot(records, repo, 'tampered')).toThrow('摘要不符')
    rmSync(result.bodyPath, { force: true })
    expect(() => readStateSnapshot(records, repo, 'tampered')).toThrow('正文缺失')
  })

  it('记录里的正文路径是相对记录根的值，搬移记录根后仍可读', () => {
    const result = publishStateSnapshot({
      recordsRoot: records,
      repo,
      snapshotId: 'status-live',
      at: '2026-12-07T00:00:00.000Z',
      kind: 'status',
      summary: '当前状态',
      body: '# 状态\n\n正文。\n',
    })
    expect(result.ok).toBe(true)
    const row = repo.stateStore.list(10)[0]
    expect(row?.bodyPath).toBe('state/status-live.md')
    expect(row?.bodyPath.startsWith('/')).toBe(false)
    expect(row?.bodyPath.includes('\\')).toBe(false)
    expect(readStateSnapshot(records, repo, 'status-live')).toContain('正文。')
  })
})

it('removes the staged body on a non-Error storage rejection and reports its reason', () => {
  const append = vi.spyOn(repo.stateStore, 'append').mockImplementationOnce(() => {
    throw 'storage offline'
  })
  try {
    const result = publishStateSnapshot({
      recordsRoot: records,
      repo,
      snapshotId: 'rejected',
      at: '2026-12-04T00:00:00.000Z',
      kind: 'status',
      summary: 'offline',
      body: 'temporary body',
    })
    expect(result).toEqual({ ok: false, reason: '登记状态快照失败：storage offline' })
    expect(existsSync(stateBodyPath(records, 'rejected'))).toBe(false)
  } finally {
    append.mockRestore()
  }
})
