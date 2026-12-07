import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { readStateSnapshot } from '../src/runtime/state-storage.js'
import { captureOpsFacts, type OpsFactsInput } from '../src/runtime/ops-facts.js'

let dir = ''
let records = ''
let db: Database
let repo: Repository

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-ops-facts-'))
  records = join(dir, 'records')
  mkdirSync(records, { recursive: true })
  mkdirSync(join(dir, 'logs'), { recursive: true })
  db = Database.open(join(records, 'records.sqlite'))
  repo = new Repository(db)
})

afterEach(() => {
  db.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function writeLog(content: string): string {
  const path = join(dir, 'logs', 'plugin.log')
  writeFileSync(path, content, 'utf8')
  return path
}

function baseInput(logPath: string): OpsFactsInput {
  return {
    recordsRoot: records,
    repo,
    logPath,
    snapshotId: 'ops-facts-001',
    project: 'proj',
    capturedAt: '2026-12-07T00:00:00.000Z',
    now: '2026-12-07T00:00:00.000Z',
  }
}

describe('运维事实快照', () => {
  it('把宿主日志的错误行与外部告警时间记录写进状态快照', () => {
    const logPath = writeLog(
      [
        'INFO [forgeloop] 已加载记录根',
        'ERROR [forgeloop] 写库失败：disk full',
        'WARN [forgeloop] 单一消费者锁未取得（other-host pid=1）',
        'INFO [forgeloop] 正常心跳',
      ].join('\n'),
    )
    repo.createOpsEvent({
      eventId: 'ops-ext-1',
      project: 'proj',
      resourceId: 'disk',
      checkId: 'disk-usage',
      signature: 'disk-usage-high',
      severity: 'major',
      state: 'open',
      title: '磁盘占用过高',
      openedAt: '2026-12-07T00:00:00.000Z',
      updatedAt: '2026-12-07T00:00:00.000Z',
    })
    repo.appendOpsObservation({
      eventId: 'ops-ext-1',
      at: '2026-12-07T00:00:00.000Z',
      kind: 'alert-arrived',
      summary: '外部告警：磁盘占用过高',
      detailJson: '{"source":"alertmanager"}',
    })
    const outcome = captureOpsFacts(baseInput(logPath))
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    const body = readStateSnapshot(records, repo, 'ops-facts-001')
    expect(body).toContain('运维事实')
    expect(body).toContain('disk full')
    expect(body).toContain('单一消费者锁未取得')
    expect(body).toContain('外部告警：磁盘占用过高')
    expect(body).not.toContain('正常心跳')
  })

  it('没有错误行与告警时仍写快照，并说明事实为空', () => {
    const logPath = writeLog('INFO [forgeloop] 一切正常\n')
    const outcome = captureOpsFacts(baseInput(logPath))
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    const body = readStateSnapshot(records, repo, 'ops-facts-001')
    expect(body).toContain('运维事实')
    expect(body).toContain('没有任何错误行或外部告警')
  })

  it('日志文件不存在时按缺失记录，不抛错', () => {
    const outcome = captureOpsFacts(baseInput(join(dir, 'logs', 'missing.log')))
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    const body = readStateSnapshot(records, repo, 'ops-facts-001')
    expect(body).toContain('日志文件不可读')
  })

  it('同一快照 id 重复采集报失败而不是追加', () => {
    const logPath = writeLog('ERROR [forgeloop] 失败\n')
    const first = captureOpsFacts(baseInput(logPath))
    expect(first.ok).toBe(true)
    const second = captureOpsFacts(baseInput(logPath))
    expect(second.ok).toBe(false)
    if (second.ok) return
    expect(second.reason).toContain('已存在')
  })
})
