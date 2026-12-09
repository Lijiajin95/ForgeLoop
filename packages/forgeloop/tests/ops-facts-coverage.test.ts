import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { stateBodyPath } from '../src/runtime/state-storage.js'
import { captureOpsFacts, type OpsFactsInput } from '../src/runtime/ops-facts.js'

let dir = ''
let recordsRoot = ''
let db: Database
let repo: Repository

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-ops-facts-coverage-'))
  recordsRoot = join(dir, 'records')
  mkdirSync(recordsRoot, { recursive: true })
  db = Database.open(join(recordsRoot, 'records.sqlite'))
  repo = new Repository(db)
})

afterEach(() => {
  db.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function input(snapshotId: string, logPath: string): OpsFactsInput {
  return {
    recordsRoot,
    repo,
    logPath,
    snapshotId,
    project: 'proj',
    capturedAt: '2026-12-07T00:00:00.000Z',
    now: '2026-12-07T00:00:00.000Z',
  }
}

function writeLog(): string {
  const path = join(dir, 'plugin.log')
  writeFileSync(path, 'ERROR [forgeloop] 写库失败：disk full\n', 'utf8')
  return path
}

describe('运维事实采集失败时的收口', () => {
  it('登记状态行被拒时上报失败，并回收已落盘的正文', () => {
    // 正文先落盘、行后登记：记录库拒绝追加状态行时，采集必须整体报失败并清理正文，
    // 否则留下没有登记行的孤儿文件。
    db.handle.exec(
      `CREATE TRIGGER reject_state_snapshot BEFORE INSERT ON system_state_snapshots
       BEGIN SELECT RAISE(ABORT, '状态行被拒绝'); END`,
    )
    const outcome = captureOpsFacts(input('ops-facts-rejected', writeLog()))
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.reason).toContain('登记状态快照失败')
    expect(repo.stateStore.list(50)).toHaveLength(0)
    expect(existsSync(stateBodyPath(recordsRoot, 'ops-facts-rejected'))).toBe(false)
    expect(repo.stateStore.list(50).some((row) => row.snapshotId === 'ops-facts-rejected')).toBe(
      false,
    )
  })

  it('记录库拒绝后同一快照 id 仍可重新采集，成功后登记完整事实', () => {
    db.handle.exec(
      `CREATE TRIGGER reject_state_snapshot BEFORE INSERT ON system_state_snapshots
       BEGIN SELECT RAISE(ABORT, '状态行被拒绝'); END`,
    )
    const logPath = writeLog()
    const rejected = captureOpsFacts(input('ops-facts-retry', logPath))
    expect(rejected.ok).toBe(false)

    // 解除拦截后重试同一 id：上一次没有留下登记行与正文，重试必须成功而不是撞上残留。
    db.handle.exec('DROP TRIGGER reject_state_snapshot')
    const retried = captureOpsFacts(input('ops-facts-retry', logPath))
    expect(retried.ok).toBe(true)
    if (!retried.ok) return
    expect(retried.snapshotId).toBe('ops-facts-retry')
    expect(retried.errorLines).toBe(1)
    expect(retried.alerts).toBe(0)
    expect(repo.stateStore.list(50).map((row) => row.snapshotId)).toEqual(['ops-facts-retry'])
    expect(repo.stateStore.list(50)[0]?.kind).toBe('ops-facts')
  })
})
