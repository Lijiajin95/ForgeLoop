import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { StateStore } from '../src/records/state-store.js'

let dir = ''
let db: Database
let store: StateStore

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-state-'))
  db = Database.open(join(dir, 'records.sqlite'))
  store = new StateStore(db)
})

afterEach(() => {
  db.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('系统状态快照', () => {
  it('写入后可读回，当前快照取最新一条', () => {
    store.append({
      snapshotId: 's1',
      at: '2026-12-04T10:00:00.000Z',
      kind: 'check',
      summary: '首次检查',
      bodyPath: 'state/s1.md',
      bodySha256: 'a'.repeat(64),
    })
    store.append({
      snapshotId: 's2',
      at: '2026-12-04T12:00:00.000Z',
      kind: 'check',
      summary: '第二次检查',
      bodyPath: 'state/s2.md',
      bodySha256: 'b'.repeat(64),
    })
    expect(store.current()?.snapshotId).toBe('s2')
    expect(store.list(10)).toHaveLength(2)
  })

  it('空库时当前快照为空而不是伪造记录', () => {
    expect(store.current()).toBeNull()
    expect(store.list(10)).toEqual([])
  })

  it('按时间倒序返回，最多取 limit 条', () => {
    for (let i = 1; i <= 3; i += 1) {
      store.append({
        snapshotId: `s${i}`,
        at: `2026-12-0${i}T00:00:00.000Z`,
        kind: 'check',
        summary: `第 ${i} 次`,
        bodyPath: `state/s${i}.md`,
        bodySha256: 'c'.repeat(64),
      })
    }
    const rows = store.list(2)
    expect(rows).toHaveLength(2)
    expect(rows[0]?.snapshotId).toBe('s3')
  })

  it('拒绝重复的快照 id', () => {
    const row = {
      snapshotId: 'dup',
      at: '2026-12-04T00:00:00.000Z',
      kind: 'check',
      summary: '摘要',
      bodyPath: 'state/dup.md',
      bodySha256: 'd'.repeat(64),
    }
    store.append(row)
    expect(() => store.append({ ...row, summary: '重复' })).toThrow()
  })

  it('拒绝空摘要与空 id', () => {
    expect(() =>
      store.append({
        snapshotId: '',
        at: '2026-12-04T00:00:00.000Z',
        kind: 'check',
        summary: '摘要',
        bodyPath: 'state/x.md',
        bodySha256: 'e'.repeat(64),
      }),
    ).toThrow()
    expect(() =>
      store.append({
        snapshotId: 'x',
        at: '2026-12-04T00:00:00.000Z',
        kind: 'check',
        summary: '  ',
        bodyPath: 'state/x.md',
        bodySha256: 'e'.repeat(64),
      }),
    ).toThrow()
  })
})
