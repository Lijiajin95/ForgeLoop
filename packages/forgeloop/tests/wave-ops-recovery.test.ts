import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { resolveConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { OpsRuntime, runOpsCommand } from '../src/runtime/ops.js'

const launch = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: launch,
}))

const now = '2026-12-27T00:00:00Z'
let repo: Repository
let dir: string

function processResult(outcome: number | 'timeout' | 'disconnected') {
  const events = new EventEmitter()
  const stderr = new PassThrough()
  const child = Object.assign(events, {
    stdout: new PassThrough(),
    stderr,
    kill: () => {
      events.emit('close', null)
      return true
    },
  })
  if (outcome !== 'timeout') {
    queueMicrotask(() => {
      if (outcome === 'disconnected') {
        stderr.write('cleanup incomplete')
        events.emit('error', new Error('child disappeared'))
      }
      events.emit('close', outcome === 'disconnected' ? null : outcome)
    })
  }
  return child
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fl-ops-late-'))
  repo = new Repository(Database.open(join(dir, 'records.sqlite')))
  launch.mockReset()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  repo.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

function incident() {
  const base = resolveConfig(
    {
      project: 'shop',
      projectPath: dir,
      recordsRoot: join(dir, 'records'),
      ops: {
        enabled: true,
        intervalSeconds: 60,
        resources: [{ id: 'cart', label: 'Shopping cart', kind: 'app' }],
        checks: [
          {
            id: 'health',
            resourceId: 'cart',
            severity: 'major',
            command: ['node', 'check.js'],
            timeoutSeconds: 1,
          },
        ],
        actions: [
          {
            id: 'restart',
            resourceId: 'cart',
            verifyCheckId: 'health',
            auto: true,
            command: ['node', 'restart.js'],
            timeoutSeconds: 1,
          },
        ],
      },
    },
    dir,
  )
  const resources = [...base.ops.resources]
  const config = { ...base, ops: { ...base.ops, resources } }
  const diagnosis = JSON.stringify({
    impact: 'cart offline',
    facts: ['health exited'],
    hypotheses: [],
    proposed_action: { action_id: 'restart', params: {} },
    decision_required: false,
    fix_required: false,
    summary: 'restart and verify',
  })
  const run = vi.fn().mockResolvedValue({
    status: 'completed',
    text: diagnosis,
    sessionId: 'ops',
    reason: '',
    transcriptPath: '',
    durationMs: 1,
    toolCalls: [],
  })
  const ops = new OpsRuntime({ config, repo, now: () => new Date(now), runner: { run } })
  return { resources, ops, run }
}

describe('incident recovery under disappearing host state', () => {
  it('preserves stderr on a later child-process failure and does not let close overwrite it', async () => {
    launch.mockImplementationOnce(() => processResult('disconnected'))
    await expect(runOpsCommand(['node', 'check.js'], dir, 1000)).resolves.toMatchObject({
      code: 127,
      timedOut: false,
      aborted: false,
      stderr: 'cleanup incomplete\nchild disappeared',
    })
  })
  it('identifies the originating check when its resource is retired while waiting for a result', async () => {
    const { ops, resources, run } = incident()
    launch.mockImplementationOnce(() => processResult(1))
    const pending = ops.tick()
    resources.length = 0
    const outcome = await pending
    expect(outcome).toMatchObject({ checked: 1, failed: 1, executed: 0 })
    expect(repo.listOpsEvents('shop')).toMatchObject([
      { title: 'cart：health 检查失败', resourceId: 'cart' },
    ])
    expect(run).not.toHaveBeenCalled()
  })
  it.each([
    { action: 'timeout', attemptState: 'failed', exitCode: null, recheck: 1 },
    { action: 7, attemptState: 'failed', exitCode: 7, recheck: null },
    { action: 0, attemptState: 'succeeded', exitCode: 0, recheck: 'timeout' },
  ] as const)(
    'does not replay an action after its incident becomes unavailable ($action)',
    async ({ action, attemptState, exitCode, recheck }) => {
      const { ops } = incident()
      launch
        .mockImplementationOnce(() => processResult(1))
        .mockImplementationOnce(() => processResult(action))
      if (recheck !== null) launch.mockImplementationOnce(() => processResult(recheck))
      const update = repo.updateOpsEvent.bind(repo)
      const read = vi.spyOn(repo, 'opsEvent')
      const missed: string[] = []
      vi.spyOn(repo, 'updateOpsEvent').mockImplementation((id, patch) => {
        const updated = update(id, patch)
        if (updated.state === 'unresolved') {
          read.mockImplementationOnce((eventId) => {
            missed.push(eventId)
            return null
          })
        }
        return updated
      })
      const pending = ops.tick()
      await vi.advanceTimersByTimeAsync(2500)
      const outcome = await pending
      expect(outcome.errors).toEqual([])
      const event = repo.listOpsEvents('shop')[0]
      if (!event) throw new Error('Incident not recorded')
      expect(missed).toContain(event.eventId)
      expect(event.state).toBe('unresolved')
      expect(repo.opsActionAttempts(event.eventId)).toMatchObject([
        { state: attemptState, exitCode },
      ])
      const evidence = repo.opsObservations(event.eventId)
      if (recheck === 'timeout')
        expect(evidence.find((item) => item.kind === 'recovery')?.summary).toContain('（超时）')
      if (recheck === null) expect(evidence.filter((item) => item.kind === 'recovery')).toEqual([])
      expect(
        launch.mock.calls.filter((call) => JSON.stringify(call[1]).includes('restart.js')),
      ).toHaveLength(1)
    },
  )
})
