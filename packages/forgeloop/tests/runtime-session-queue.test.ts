import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveConfig } from '../src/config.js'
import { ForgeLoopRuntime } from '../src/runtime/service.js'

const now = '2026-11-03T10:00:00.000Z'
let root = ''
let runtime: ForgeLoopRuntime

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-analysis-queue-'))
  const config = resolveConfig(
    {
      project: 'queue',
      projectPath: root,
      recordsRoot: join(root, '.forgeloop'),
      autonomy: { enabled: true, allowAnySource: false },
      autoAdvance: true,
    },
    root,
  )
  runtime = new ForgeLoopRuntime({ ctx: {}, config, now: () => new Date(now) })
})
afterEach(() => {
  runtime.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

function submit(reqId: string) {
  return runtime.repo.submit({
    reqId,
    project: 'queue',
    text: '产品需求 ' + reqId,
    submittedBy: 'owner',
    source: 'dsh-session:queue:input',
    now,
  }).requirement
}

describe('analysis queue recovery', () => {
  it('does not enqueue a stopped analysis until it is resumed, and schedules at most one retry', () => {
    const requirement = submit('retry')
    const reqId = requirement.reqId
    runtime.repo.setStatus(reqId, 'analysis_failed', '连接失败')
    runtime.repo.recordStop({
      requirementId: reqId,
      reason: 'pause',
      requestedAt: now,
      requestedBy: 'owner',
    })
    expect(runtime.analysisQueue.autoRetry()).toEqual([])
    expect(runtime.repo.requestsFor(reqId)).toEqual([])
    runtime.repo.resumeStop({
      requirementId: reqId,
      reason: 'continue',
      resumedAt: now,
      resumedBy: 'owner',
    })
    expect(runtime.analysisQueue.autoRetry()).toEqual([reqId])
    expect(runtime.analysisQueue.autoRetry()).toEqual([])
    expect(runtime.repo.requestsFor(reqId)).toMatchObject([
      { state: 'pending', action: 'analyze', source: 'system:analysis-retry' },
    ])
  })

  it('surfaces an enqueue failure without advertising a retry or leaving a pending request', () => {
    const { reqId } = submit('storage')
    runtime.repo.setStatus(reqId, 'analysis_failed', '连接失败')
    runtime.repo.db
      .prepare(
        `CREATE TEMP TRIGGER reject_request BEFORE INSERT ON service_requests
      BEGIN SELECT RAISE(FAIL,'queue unavailable'); END`,
      )
      .run()
    const input = { reqId, by: 'owner', source: 'test' }
    expect(runtime.analysisQueue.autoRetry()).toEqual([])
    expect(runtime.analysisQueue.retry(input)).toMatchObject({
      ok: false,
      code: 'rule_violation',
      message: 'queue unavailable',
    })
    expect(runtime.repo.requestsFor(reqId)).toEqual([])
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('analysis_failed')
    runtime.repo.db.prepare('DROP TRIGGER reject_request').run()
    expect(runtime.analysisQueue.retry(input).ok).toBe(true)
    expect(runtime.repo.requestsFor(reqId)).toMatchObject([
      { state: 'pending', source: 'test:analysis-retry' },
    ])
  })

  it('does not duplicate a requirement queued while the coordinator is offline', () => {
    const { reqId } = submit('ready')
    runtime.repo.recordAnalysis({
      reqId,
      analysisVersion: 1,
      requirementVersion: 1,
      goal: '修复',
      scenarios: ['检索'],
      acceptanceCriteria: ['查询可用'],
      clarifications: [],
      createdAt: now,
    })
    runtime.coordinatorOwner = false
    expect(runtime.analysisQueue.enqueue(reqId)).toMatchObject({
      ok: true,
      data: { reqId, started: false },
    })
    expect(() => runtime.analysisQueue.enqueue(reqId)).toThrow(
      '需求 ready 已在队列中，不能重复入队',
    )
    expect(runtime.requirementQueue.pending()).toHaveLength(1)
    runtime.coordinatorOwner = true
    expect(runtime.intakeQueuedRequirement()).toBe(reqId)
    expect(runtime.requirementQueue.pending()).toEqual([])
    expect(runtime.repo.requestsFor(reqId)).toEqual([])
  })

  it('leaves the unknown creation date blank in the view but uses intake time for a legacy queue entry', () => {
    runtime.coordinatorOwner = false
    const current = submit('legacy')
    const legacy = { ...current, versions: [] }
    expect(runtime.requirementView(legacy)).toMatchObject({
      reqId: 'legacy',
      createdAt: '',
      versions: [],
    })
    expect(
      runtime.analysisQueue.accepted(legacy, {
        created: true,
        analyze: true,
        source: current.source,
      }),
    ).toContain('已入队')
    expect(runtime.requirementQueue.pending()).toMatchObject([
      { requirementId: 'legacy', enqueuedAt: now },
    ])
  })

  it('reschedules a versionless legacy requirement at intake time', () => {
    runtime.coordinatorOwner = false
    const current = submit('legacy-revised')
    const legacy = { ...current, versions: [] }
    expect(
      runtime.analysisQueue.revised(legacy, {
        analyze: true,
        source: current.source,
      }),
    ).toContain('已入队')
    expect(runtime.requirementQueue.pending()).toMatchObject([
      { requirementId: 'legacy-revised', enqueuedAt: now },
    ])
  })

  it('enqueues a multi-version requirement once through accepted', () => {
    runtime.coordinatorOwner = false
    const current = submit('multi-version')
    const first = current.versions[0]
    if (first === undefined) throw new Error('fixture requirement has no version')
    const multi = { ...current, versions: [first, { ...first, version: 2 }] }
    expect(
      runtime.analysisQueue.accepted(multi, {
        created: true,
        analyze: true,
        source: current.source,
      }),
    ).toContain('已入队')
    expect(runtime.requirementQueue.pending()).toMatchObject([
      { requirementId: 'multi-version', enqueuedAt: now },
    ])
  })

  it('drops a pending queued analysis after the requirement is stopped', () => {
    runtime.coordinatorOwner = false
    const current = submit('stopped-queued')
    runtime.analysisQueue.accepted(current, {
      created: true,
      analyze: true,
      source: current.source,
    })
    runtime.repo.recordStop({
      requirementId: current.reqId,
      requestedBy: 'owner',
      reason: '暂停处理',
      requestedAt: now,
    })
    runtime.coordinatorOwner = true
    expect(runtime.intakeQueuedRequirement()).toBeNull()
    expect(runtime.requirementQueue.pending()).toEqual([])
  })
})
