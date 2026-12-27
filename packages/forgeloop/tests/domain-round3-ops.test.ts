import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { OpsRuntime, runOpsCommand } from '../src/runtime/ops.js'
import { captureOpsFacts } from '../src/runtime/ops-facts.js'
import { readStateSnapshot } from '../src/runtime/state-storage.js'
import {
  OPS_AWAITING_DECISION,
  OPS_OPEN,
  OPS_UNRESOLVED,
  OPS_ATTEMPT_INTERRUPTED,
} from '../src/domain/ops.js'
import { requireValue } from './support/runtime.js'

const at = '2026-12-09T12:00:00.000Z'
const project = 'orders'
const checkId = 'health'
let root: string
let repo: Repository
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'fl-incident-'))
  repo = new Repository(Database.open(join(root, 'records.sqlite')))
})
afterEach(() => {
  repo.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 })
})
function runtime(failCheck = false) {
  const config = resolveConfig(
    {
      project,
      projectPath: root,
      recordsRoot: join(root, '.forgeloop'),
      ops: {
        enabled: true,
        intervalSeconds: 60,
        resources: [{ id: 'web', kind: 'app', label: 'Checkout' }],
        checks: [
          {
            id: checkId,
            resourceId: 'web',
            severity: 'major',
            command: [process.execPath, '-e', 'setTimeout(()=>{},5000)'],
            timeoutSeconds: 1,
          },
        ],
        actions: [
          {
            id: 'restart',
            resourceId: 'web',
            command: [process.execPath, '-v'],
            auto: false,
            verifyCheckId: checkId,
            timeoutSeconds: 2,
          },
        ],
      },
    },
    root,
  )
  if (!failCheck) repo.setMeta('ops_check_at:' + checkId, at)
  return new OpsRuntime({
    config,
    repo,
    now: () => new Date(at),
    runner: {
      run: (request) =>
        Promise.resolve({
          status: 'error',
          text: '',
          sessionId: 'failed',
          reason: '',
          transcriptPath: request.transcriptPath,
          durationMs: 0,
          toolCalls: [],
        }),
    },
  })
}
function seed(eventId: string, state: string, resourceId = 'web', severity = 'major') {
  repo.createOpsEvent({
    eventId,
    project,
    resourceId,
    checkId,
    severity,
    state,
    signature: eventId,
    title: 'checkout offline',
    openedAt: at,
    updatedAt: at,
  })
}
const diagnosis = JSON.stringify({
  impact: 'offline',
  facts: ['timeout'],
  proposed_action: { action_id: 'restart' },
  decision_required: true,
  fix_required: true,
  summary: 'check worker',
})

describe('ops recovery and incomplete execution evidence', () => {
  it('persists a cancelled check without attempting diagnosis after the abort', async () => {
    const ops = runtime(true)
    const controller = new AbortController()
    const pending = ops.tick(controller.signal)
    controller.abort()
    const tick = await pending
    expect(tick).toMatchObject({ checked: 1, failed: 1, diagnosed: 0, executed: 0 })
    const event = requireValue(repo.listOpsEvents(project)[0])
    expect(
      repo
        .opsObservations(event.eventId)
        .map((item) => item.summary)
        .join(' '),
    ).toContain('（中止）')
    expect(event.state).toBe(OPS_OPEN)
  })
  it('persists a timeout separately from an incomplete diagnosis with no reason', async () => {
    const tick = await runtime(true).tick(new AbortController().signal)
    expect(tick).toMatchObject({ checked: 1, failed: 1, diagnosed: 1, executed: 0 })
    const event = requireValue(repo.listOpsEvents(project)[0])
    const notes = repo.opsObservations(event.eventId)
    expect(notes.find((item) => item.kind === 'check')?.summary).toContain('（超时）')
    expect(
      notes.filter((item) => item.kind === 'diagnosis_error').map((item) => item.summary),
    ).toEqual(['诊断未完成：error'])
  })
  it('rejects an invalid persisted severity before event prioritization', () => {
    expect(() => seed('bad', OPS_OPEN, 'web', 'legacy')).toThrow('运维事件 severity 取值非法')
  })
  it('escalates events whose resource was retired and leaves prior interruption evidence intact', async () => {
    const ops = runtime()
    seed('gone', OPS_OPEN, 'retired', 'critical')
    seed('previous', OPS_UNRESOLVED, 'retired', 'major')
    repo.recordOpsActionAttempt({
      actionId: 'restart-after-outage',
      eventId: 'previous',
      actionDefId: 'restart',
      paramsJson: '{}',
      state: OPS_ATTEMPT_INTERRUPTED,
      authorizationSource: 'catalog:fixture',
      startedAt: at,
    })
    repo.appendOpsObservation({
      eventId: 'previous',
      at,
      kind: 'interruption',
      summary: 'original observation',
    })
    const tick = await ops.tick()
    expect(tick.executed).toBe(0)
    expect(repo.opsEvent('gone')).toMatchObject({
      state: OPS_AWAITING_DECISION,
      impact: '登记目录已变化，无法继续自动诊断',
    })
    expect(
      repo
        .opsObservations('previous')
        .filter((row) => row.kind === 'interruption')
        .map((row) => row.summary),
    ).toEqual(['original observation'])
    expect(repo.opsActionAttempts('previous')).toHaveLength(1)
  })
  it('records an explicit refusal and links a permanent fix exactly once, including a now-retired resource', async () => {
    const ops = runtime()
    seed('review', OPS_AWAITING_DECISION, 'retired')
    repo.updateOpsEvent('review', { diagnosisJson: diagnosis })
    const by = { eventId: 'review', by: 'operator', source: 'console' }
    expect(
      ops.decide({ ...by, decision: 'decline', reason: '  no maintenance window  ' }),
    ).toMatchObject({ ok: true })
    const updated = requireValue(repo.opsEvent('review'))
    expect(updated.state).toBe(OPS_UNRESOLVED)
    expect(updated.humanReason).toBe('operator 拒绝处置 restart（console）：no maintenance window')
    expect(repo.opsObservations('review').find((row) => row.kind === 'decision')?.summary).toBe(
      'operator 拒绝处置 restart：no maintenance window',
    )
    expect(updated.fixRequirementId).toMatch(/^req-/)
    expect(ops.requestFix(by)).toMatchObject({
      ok: true,
      data: { reqId: updated.fixRequirementId },
    })
    await ops.tick()
    expect(repo.listRequirements(project).map((row) => row.reqId)).toEqual([
      updated.fixRequirementId,
    ])
    expect(repo.getRequirement(updated.fixRequirementId)?.versions[0]?.text).toContain(
      '资源：retired（retired）',
    )
  })
  it('attributes external signals to a fact snapshot without counting internal checks as alerts', () => {
    seed('signal', OPS_OPEN)
    for (const kind of ['external-webhook', 'check'])
      repo.appendOpsObservation({ eventId: 'signal', at, kind, summary: 'evidence ' + kind })
    const result = captureOpsFacts({
      recordsRoot: root,
      repo,
      project,
      capturedAt: at,
      now: at,
      logPath: '',
      snapshotId: 'fact-test',
    })
    expect(result).toMatchObject({ ok: true, alerts: 1, errorLines: 0 })
    const snapshot = readStateSnapshot(root, repo, 'fact-test')
    expect(snapshot).toContain('evidence external-webhook')
    expect(snapshot).not.toContain('evidence check')
  })
  it('adds one truncation marker when a later write crosses the exact output cap', async () => {
    const script =
      "process.stdout.write('x'.repeat(256*1024),()=>setTimeout(()=>process.stdout.end('tail'),100))"
    const result = await runOpsCommand([process.execPath, '-e', script], root, 5000)
    expect(result.code).toBe(0)
    expect(result.stdout).toBe('x'.repeat(256 * 1024) + '\n…（输出已截断）')
  })
})
