import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { resolveConfig } from '../src/config.js'
import { createBoardFetch } from '../src/runtime/board-route.js'
import { Coordinator } from '../src/runtime/coordinator.js'
import { libraryRebuildOf } from '../src/runtime/library-rebuild-registry.js'
import { ForgeLoopRuntime, type AgentLike } from '../src/runtime/service.js'

const project = 'checkpoint'
const runId = 'rebuild-1'
const startedAt = '2026-12-01T00:00:00Z'
const completedEvidence = ['EV-0123456789ab']
const runAgent = vi.fn<AgentLike['run']>()
let dir: string
let runtime: ForgeLoopRuntime

beforeEach(() => {
  runAgent.mockReset()
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-checkpoint-'))
  const config = resolveConfig(
    { project, projectPath: dir, recordsRoot: join(dir, '.forgeloop') },
    dir,
  )
  runtime = new ForgeLoopRuntime({ ctx: {}, config, runner: { run: runAgent } })
})

afterEach(() => {
  runtime.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

function interruptedCheckpoint(responses: Record<string, unknown>) {
  const store = runtime.repo.libraryRebuildStore
  runtime.repo.db
    .prepare(
      'INSERT INTO library_rebuilds(run_id,project,status,stage,started_at,pid) VALUES(?,?,?,?,?,?)',
    )
    .run(runId, project, 'running', 'synthesize', startedAt, process.pid)
  const raw = JSON.stringify({ completedEvidence, pending: '', responses })
  store.saveCheckpoint(project, runId, raw)
  expect(store.markInterrupted(project, process.pid + 1, '2026-12-01T00:01:00Z')).toBe(1)
  return raw
}

async function history(): Promise<unknown> {
  const fetch = createBoardFetch(
    runtime,
    runtime.config,
    new Coordinator({ runtime, pollSeconds: 1 }),
  )
  const response = await fetch(
    new Request('http://127.0.0.1/api/forgeloop/board', {
      method: 'POST',
      body: JSON.stringify({ endpoint: 'library' }),
    }),
  )
  expect(response.status).toBe(200)
  return response.json()
}

it('keeps a saved checkpoint isolated by project and run even after interruption', async () => {
  const raw = interruptedCheckpoint({ ['a'.repeat(64)]: '{"candidates":[]}' })
  const store = runtime.repo.libraryRebuildStore
  expect(store.checkpoint(project, 'missing')).toBe('')
  expect(store.checkpoint('another', runId)).toBe('')
  expect(store.checkpoint(project, runId)).toBe(raw)
  expect(await history()).toMatchObject({
    value: { rebuildRuns: [{ runId, status: 'failed', resumable: true }] },
  })
})

it.each([
  { fault: 'invalid digest', key: 'x'.repeat(64), result: '{}' },
  { fault: 'short digest', key: 'a'.repeat(63), result: '{}' },
  { fault: 'non-text result', key: 'a'.repeat(64), result: { candidates: [] } },
])('refuses a checkpoint with $fault before dispatch or a new run', async ({ key, result }) => {
  const raw = interruptedCheckpoint({ [key]: result })
  const service = libraryRebuildOf(runtime)
  expect(await history()).toMatchObject({
    value: { rebuildRuns: [{ runId, status: 'failed', resumable: false }] },
  })
  await expect(service.start({ by: 'fixture', source: 'test', resumeFrom: runId })).rejects.toThrow(
    '批次结果损坏，请先核对原运行',
  )
  expect(runtime.repo.libraryRebuildStore.recent(project, 5)).toMatchObject([
    { runId, status: 'failed' },
  ])
  expect(runtime.repo.libraryRebuildStore.checkpoint(project, runId)).toBe(raw)
  expect(runAgent).not.toHaveBeenCalled()
})

it.each([
  { status: 'failed', resumable: true },
  { status: 'cancelled', resumable: false },
])(
  'reports resume eligibility for a $status run with remaining work',
  async ({ status, resumable }) => {
    writeFileSync(
      join(dir, 'run.json'),
      JSON.stringify({ project, runId, completedEvidence, remainingMaterials: 2 }),
    )
    runtime.repo.db
      .prepare(
        'INSERT INTO library_rebuilds(run_id,project,status,stage,started_at,report_path) VALUES(?,?,?,?,?,?)',
      )
      .run(runId, project, status, 'done', startedAt, dir)
    expect(await history()).toMatchObject({
      value: {
        rebuildRuns: [
          {
            runId,
            status,
            resumable,
            processedMaterials: 1,
            totalMaterials: 3,
            remainingMaterials: 2,
          },
        ],
      },
    })
    expect(runAgent).not.toHaveBeenCalled()
  },
)
