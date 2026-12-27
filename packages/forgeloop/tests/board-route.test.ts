import { describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as architecture from '../src/runtime/architecture-evaluation.js'
import { createBoardFetch, createScopedBoardFetch } from '../src/runtime/board-route.js'
import type { Coordinator } from '../src/runtime/coordinator.js'
import type { ForgeLoopRuntime } from '../src/runtime/service.js'
import type { ForgeLoopConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { asyncResult } from './support/runtime.js'

function isRuntimeStub(value: unknown): value is ForgeLoopRuntime {
  return typeof value === 'object' && value !== null
}

function runtimeStub(value: Record<string, unknown>): ForgeLoopRuntime {
  if (!isRuntimeStub(value)) throw new Error('运行时桩必须是对象')
  return value
}

function isCoordinatorStub(value: unknown): value is Coordinator {
  return typeof value === 'object' && value !== null
}

function coordinatorStub(value: Record<string, unknown>): Coordinator {
  if (!isCoordinatorStub(value)) throw new Error('协调器桩必须是对象')
  return value
}

function isConfigStub(value: unknown): value is ForgeLoopConfig {
  return typeof value === 'object' && value !== null
}

function configStub(value: Record<string, unknown>): ForgeLoopConfig {
  if (!isConfigStub(value)) throw new Error('配置桩必须是对象')
  return value
}

function setup(
  overrides: Record<string, unknown> = {},
  configOverrides: Record<string, unknown> = {},
) {
  const calls: Array<{ method: string; input?: unknown }> = []
  const runtime = runtimeStub({
    requirementDetail: (reqId: string) => {
      calls.push({ method: 'requirementDetail', input: reqId })
      return { ok: true, data: { reqId } }
    },
    taskDetail: (reqId: string, taskId: string, planVersion?: number) => {
      calls.push({ method: 'taskDetail', input: { reqId, taskId, planVersion } })
      return { ok: true, data: {} }
    },
    taskExecution: (input: unknown) => {
      calls.push({ method: 'taskExecution', input })
      return { ok: true, data: {} }
    },
    sessionSummary: (sessionId: string) => {
      calls.push({ method: 'sessionSummary', input: sessionId })
      return { sessionId }
    },
    requestOperation: (input: unknown) => {
      calls.push({ method: 'requestOperation', input })
      return { ok: true, data: {} }
    },
    approvePlan: (input: unknown) => {
      calls.push({ method: 'approvePlan', input })
      return { ok: true, data: {} }
    },
    requeue: (input: unknown) => {
      calls.push({ method: 'requeue', input })
      return { ok: true, data: {} }
    },
    analysisQueue: {
      retry: (input: unknown) => {
        calls.push({ method: 'retryAnalysis', input })
        return { ok: true, data: {} }
      },
    },
    buildCandidate: (input: unknown) => {
      calls.push({ method: 'buildCandidate', input })
      return { ok: true, data: {} }
    },
    verifyDeployment: (input: unknown) => {
      calls.push({ method: 'verifyDeployment', input })
      return { ok: true, data: {} }
    },
    retryTask: (input: unknown) => {
      calls.push({ method: 'retryTask', input })
      return { ok: true, data: {} }
    },
    accept: (input: unknown) => {
      calls.push({ method: 'accept', input })
      return { ok: true, data: {} }
    },
    cancel: (input: unknown) => {
      calls.push({ method: 'cancel', input })
      return { ok: true, data: {} }
    },
    stop: (input: unknown) => {
      calls.push({ method: 'stop', input })
      return { ok: true, data: {} }
    },
    opsStatus: (eventId?: string) => {
      calls.push({ method: 'opsStatus', input: eventId })
      return { ok: true, data: {} }
    },
    opsDecide: (input: unknown) => {
      calls.push({ method: 'opsDecide', input })
      return { ok: true, data: {} }
    },
    opsClose: (input: unknown) => {
      calls.push({ method: 'opsClose', input })
      return { ok: true, data: {} }
    },
    opsRequestFix: (input: unknown) => {
      calls.push({ method: 'opsRequestFix', input })
      return { ok: true, data: {} }
    },
    statusBoard: (limit?: number, query?: string) => {
      calls.push({ method: 'statusBoard', input: { limit, query } })
      return { requirements: [] }
    },
    repo: { listRequirements: () => [] },
    config: { project: 'testproj' },
    remainingFailureRounds: () => 2,
    reliability: (window: string) => {
      calls.push({ method: 'reliability', input: window })
      return { window: { key: window } }
    },
    libraryRebuild: {
      pendingProposals: () => [],
      confirmProposal: (key: unknown, source: string) => {
        calls.push({ method: 'proposal', input: { key, source } })
        return { confirmed: ['rules.order'], skipped: [] }
      },
      start: (input: unknown) => {
        calls.push({ method: 'libraryRebuildStart', input })
        return { runId: 'run-1', status: {} }
      },
      status: (runId?: string) => {
        calls.push({ method: 'libraryRebuildStatus', input: runId })
        return { runId: runId ?? 'latest' }
      },
      cancel: (runId: string) => {
        calls.push({ method: 'libraryRebuildCancel', input: runId })
        return true
      },
      confirm: (runId: string | undefined, source: string) => {
        calls.push({ method: 'libraryRebuildConfirm', input: { runId, source } })
        return { confirmed: ['a'], skipped: [] }
      },
    },
    ...overrides,
  })
  let aborted = 0
  const coordinator = coordinatorStub({
    abortRequirement: () => {
      aborted += 1
      return true
    },
  })
  const config = configStub({ owner: 'owner', ...configOverrides })
  return { fetch: createBoardFetch(runtime, config, coordinator), calls, aborted: () => aborted }
}

interface BoardResponseBody {
  error: { code: string; message: string }
  value: {
    offset: number
    limit: number
    total: number
    items: unknown[]
    entries: unknown[]
    rebuildRuns: unknown[]
    rebuild: unknown
    warnings: unknown[]
    taxonomy: { unclassified: string[] }
    id: string
    ref: string
    content: string
    runId: string
    status: Record<string, unknown>
    cancelled: boolean
    confirmed: string[]
    skipped: string[]
  }
}

function isBoardResponseBody(value: unknown): value is BoardResponseBody {
  return typeof value === 'object' && value !== null
}

function boardResponseBodyOf(value: unknown): BoardResponseBody {
  if (!isBoardResponseBody(value)) throw new Error('看板响应体必须是对象')
  return value
}

async function post(
  fetch: (request: Request) => Promise<Response>,
  body: unknown,
  raw = false,
): Promise<{ status: number; body: BoardResponseBody }> {
  const request = new Request('http://127.0.0.1/board', {
    method: 'POST',
    body: raw ? String(body) : JSON.stringify(body),
  })
  const response = await fetch(request)
  const payload: unknown = await response.json()
  return { status: response.status, body: boardResponseBodyOf(payload) }
}

describe('board route', () => {
  it('rejects invalid JSON and unknown endpoints', async () => {
    const { fetch } = setup()
    expect((await post(fetch, 'not-json', true)).status).toBe(400)
    expect((await post(fetch, { endpoint: 'nope' })).body.error.code).toBe('not_found')
  })

  it('returns the default board and validates query/limit', async () => {
    const { fetch, calls } = setup()
    expect((await post(fetch, { endpoint: 'board' })).status).toBe(200)
    expect(calls.at(-1)).toEqual({ method: 'statusBoard', input: { limit: undefined, query: '' } })
    expect((await post(fetch, { endpoint: 'board', query: 1 })).status).toBe(400)
    expect((await post(fetch, { endpoint: 'board', limit: 0 })).status).toBe(400)
    expect((await post(fetch, { endpoint: 'board', limit: 101 })).status).toBe(400)
    expect((await post(fetch, { endpoint: 'board', limit: 2, query: ' x ' })).status).toBe(200)
  })

  it('serves the project attention queue with validated paging and priority', async () => {
    const { fetch } = setup()
    const empty = await post(fetch, { endpoint: 'attention' })
    expect(empty.status).toBe(200)
    expect(empty.body.value).toEqual({
      total: 0,
      filtered: 0,
      offset: 0,
      limit: 20,
      items: [],
      nextOffset: null,
    })
    const paged = await post(fetch, {
      endpoint: 'attention',
      offset: 2,
      limit: 5,
      priority: 'blocked',
      reqId: 'req-1',
    })
    expect(paged.status).toBe(200)
    expect(paged.body.value).toMatchObject({ offset: 2, limit: 5, total: 0, items: [] })
    expect((await post(fetch, { endpoint: 'attention', offset: -1 })).status).toBe(400)
    expect((await post(fetch, { endpoint: 'attention', offset: 1.5 })).status).toBe(400)
    expect((await post(fetch, { endpoint: 'attention', limit: 0 })).status).toBe(400)
    expect((await post(fetch, { endpoint: 'attention', limit: 101 })).status).toBe(400)
    expect((await post(fetch, { endpoint: 'attention', priority: 'urgent' })).status).toBe(400)
  })

  it('dispatches the read-only reliability endpoint with a validated window', async () => {
    const { fetch, calls } = setup()
    expect((await post(fetch, { endpoint: 'reliability' })).status).toBe(200)
    expect(calls.at(-1)).toEqual({ method: 'reliability', input: 'all' })
    expect((await post(fetch, { endpoint: 'reliability', window: '7d' })).status).toBe(200)
    expect(calls.at(-1)).toEqual({ method: 'reliability', input: '7d' })
    expect((await post(fetch, { endpoint: 'reliability', window: '12h' })).status).toBe(400)
  })

  it('serves the current requirement library as a read-only view', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'forgeloop-board-library-'))
    const db = Database.open(join(dir, 'records.sqlite'))
    try {
      mkdirSync(join(dir, 'docs/product/library'), { recursive: true })
      writeFileSync(
        join(dir, 'docs/product/library/a.md'),
        `<!-- library\n${JSON.stringify({
          id: 'a',
          title: '条目 A',
          status: 'confirmed',
          topics: ['a.topic'],
          summary: 'A 摘要',
          source: 'user:board-test',
          updatedAt: '2026-11-15',
        })}\n-->\n\n正文\n`,
        'utf8',
      )
      writeFileSync(join(dir, 'docs/product/library/README.md'), '# 说明\n', 'utf8')
      const { fetch } = setup({ repo: new Repository(db) }, { projectPath: dir })
      const response = await post(fetch, { endpoint: 'library' })
      expect(response.status).toBe(200)
      expect(response.body.value.entries).toEqual([
        expect.objectContaining({
          id: 'a',
          title: '条目 A',
          status: 'confirmed',
          topics: ['a.topic'],
          summary: 'A 摘要',
          ref: '',
          source: 'user:board-test',
          updatedAt: '2026-11-15',
        }),
      ])
      expect(response.body.value.warnings).toEqual([
        '跳过非条目文档：docs/product/library/README.md',
      ])
      expect(response.body.value.taxonomy.unclassified).toEqual(['a'])
    } finally {
      db.close()
      rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
    }
  })

  it('shows recent runs for the selected project without pairing a failed run with a previous report', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'forgeloop-run-history-'))
    const db = Database.open(join(dir, 'records.sqlite'))
    try {
      const repo = new Repository(db)
      const insert = db.prepare(
        'INSERT INTO library_rebuilds(run_id,project,status,stage,started_at,report_path) VALUES(?,?,?,?,?,?)',
      )
      writeFileSync(
        join(dir, 'run.json'),
        JSON.stringify({
          project: 'p',
          runId: 'old',
          completedEvidence: ['EV-000000000001'],
          remainingMaterials: 2,
        }),
      )
      insert.run('old', 'p', 'done', 'done', '1', dir)
      insert.run('new', 'p', 'failed', 'done', '2', '')
      insert.run('foreign', 'other', 'done', 'done', '3', dir)
      const { fetch } = setup({ repo }, { project: 'p', projectPath: dir })
      const response = await post(fetch, { endpoint: 'library' })
      expect(response.body.value.rebuildRuns).toMatchObject([
        { runId: 'new', resumable: false },
        {
          runId: 'old',
          resumable: true,
          remainingMaterials: 2,
          processedMaterials: 1,
          totalMaterials: 3,
        },
      ])
      expect(response.body.value.rebuild).toBeNull()
      expect(response.body.value.rebuildRuns[1]).not.toHaveProperty('reportPath')
      db.prepare("DELETE FROM library_rebuilds WHERE run_id='new'").run()
      const prior = await post(fetch, { endpoint: 'library' })
      expect(prior.body.value.rebuild).toMatchObject({ runId: 'old', remainingMaterials: 2 })
      writeFileSync(
        join(dir, 'run.json'),
        JSON.stringify({
          project: 'p',
          runId: 'old',
          completedEvidence: [false],
          remainingMaterials: 2,
        }),
      )
      const malformed = await post(fetch, { endpoint: 'library' })
      expect(malformed.body.value.rebuildRuns).toMatchObject([{ resumable: false }])
      writeFileSync(
        join(dir, 'run.json'),
        JSON.stringify({
          project: 'other',
          runId: 'old',
          completedEvidence: [],
          remainingMaterials: 2,
        }),
      )
      expect((await post(fetch, { endpoint: 'library' })).body.value.rebuild).toBeNull()
      writeFileSync(join(dir, 'run.json'), '{')
      expect((await post(fetch, { endpoint: 'library' })).body.value.rebuild).toBeNull()
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects the library view when the project path is missing', async () => {
    const { fetch } = setup({}, { projectPath: undefined })
    const response = await post(fetch, { endpoint: 'library' })
    expect(response.status).toBe(400)
    expect(response.body.error.code).toBe('bad_request')
  })

  it('serves one library entry body on demand', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'forgeloop-board-library-entry-'))
    const db = Database.open(join(dir, 'records.sqlite'))
    try {
      mkdirSync(join(dir, 'docs/product/library'), { recursive: true })
      writeFileSync(
        join(dir, 'docs/product/library/a.md'),
        `<!-- library\n${JSON.stringify({
          id: 'a',
          title: '条目 A',
          status: 'confirmed',
          topics: ['a.topic'],
          summary: 'A 摘要',
          source: 'docs/product.md',
          updatedAt: '2026-11-15',
        })}\n-->\n\n正文 A\n`,
        'utf8',
      )
      writeFileSync(
        join(dir, 'docs/product/library/b.md'),
        `<!-- library\n${JSON.stringify({
          id: 'b',
          title: '条目 B',
          status: 'confirmed',
          topics: ['b.topic'],
          summary: 'B 摘要',
          ref: 'docs/ref.md',
          source: 'docs/ref.md',
          updatedAt: '2026-11-15',
        })}\n-->\n\n引用说明\n`,
        'utf8',
      )
      writeFileSync(join(dir, 'docs/ref.md'), '# 引用正文\n\n细节\n', 'utf8')
      const { fetch } = setup({ repo: new Repository(db) }, { projectPath: dir })

      const body = await post(fetch, { endpoint: 'library-entry', entryId: 'a' })
      expect(body.status).toBe(200)
      expect(body.body.value).toMatchObject({ id: 'a', ref: '', content: '正文 A\n' })
      expect(body.body.value.content).not.toContain('<!-- library')

      const ref = await post(fetch, { endpoint: 'library-entry', entryId: 'b' })
      expect(ref.status).toBe(200)
      expect(ref.body.value.ref).toBe('docs/ref.md')
      expect(ref.body.value.content).toContain('引用正文')

      expect((await post(fetch, { endpoint: 'library-entry' })).status).toBe(400)
      expect((await post(fetch, { endpoint: 'library-entry', entryId: 'missing' })).status).toBe(
        404,
      )
    } finally {
      db.close()
      rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
    }
  })

  it('requires a scoped proposal digest and derives confirmation from the session', async () => {
    const { fetch, calls } = setup()
    const endpoint = 'library-rebuild-proposal-confirm'
    const request = { runId: 'run-1', entryId: 'rules.order', digest: 'a'.repeat(64) }
    expect((await post(fetch, { endpoint, ...request })).status).toBe(400)
    expect((await post(fetch, { endpoint, sessionId: 's1', entryId: 'rules.order' })).status).toBe(
      400,
    )
    expect(
      (await post(fetch, { endpoint, ...request, sessionId: 's1', source: 'owner-confirm:forged' }))
        .status,
    ).toBe(200)
    expect(calls).toEqual([
      { method: 'proposal', input: { key: request, source: 'owner-confirm:web-decision:s1' } },
    ])
  })

  it('starts, reads and cancels a library rebuild through the board', async () => {
    const { fetch, calls } = setup()

    const started = await post(fetch, { endpoint: 'library-rebuild-run', sessionId: 's1' })
    expect(started.status).toBe(200)
    expect(started.body.value).toEqual({ runId: 'run-1', status: {} })
    expect(calls.at(-1)).toEqual({
      method: 'libraryRebuildStart',
      input: { by: 'owner', source: 'web-decision:s1:library-rebuild', resumeFrom: undefined },
    })

    const status = await post(fetch, { endpoint: 'library-rebuild-status', runId: 'run-1' })
    expect(status.status).toBe(200)
    expect(status.body.value).toEqual({ runId: 'run-1', resumable: false })
    expect(calls.at(-1)).toEqual({ method: 'libraryRebuildStatus', input: 'run-1' })

    expect((await post(fetch, { endpoint: 'library-rebuild-cancel' })).status).toBe(400)
    const cancelled = await post(fetch, {
      endpoint: 'library-rebuild-cancel',
      runId: 'run-1',
    })
    expect(cancelled.status).toBe(200)
    expect(cancelled.body.value).toEqual({ cancelled: true, runId: 'run-1' })
    expect(calls.at(-1)).toEqual({ method: 'libraryRebuildCancel', input: 'run-1' })

    const confirmed = await post(fetch, {
      endpoint: 'library-rebuild-confirm',
      runId: 'run-1',
      sessionId: 's1',
    })
    expect(confirmed.status).toBe(200)
    expect(confirmed.body.value).toEqual({ confirmed: ['a'], skipped: [] })
    expect(calls.at(-1)).toEqual({
      method: 'libraryRebuildConfirm',
      input: { runId: 'run-1', source: 'owner-confirm:web-decision:s1' },
    })
  })
})

describe('board route', () => {
  it('returns 409 when confirming a run that is not done', async () => {
    const running = setup({
      libraryRebuild: {
        start: () => ({ runId: 'run-1', status: {} }),
        status: () => null,
        cancel: () => false,
        confirm: () => {
          throw new Error('该重建尚未完成，不能确认草稿')
        },
      },
    })
    const response = await post(running.fetch, {
      endpoint: 'library-rebuild-confirm',
      runId: 'run-1',
    })
    expect(response.status).toBe(409)
    expect(response.body.error.code).toBe('conflict')
  })

  it('returns 409 when a rebuild is already running and 404 for unknown status', async () => {
    const running = setup({
      libraryRebuild: {
        start: () =>
          asyncResult(() => {
            throw new Error('已有重建在运行')
          }),
        status: () => null,
        cancel: () => false,
      },
    })
    const response = await post(running.fetch, { endpoint: 'library-rebuild-run' })
    expect(response.status).toBe(409)
    expect(response.body.error.code).toBe('conflict')
    expect(response.body.error.message).toContain('已有重建')

    const missing = setup({
      libraryRebuild: {
        start: () => ({ runId: 'run-1', status: {} }),
        status: () => null,
        cancel: () => false,
      },
    })
    expect((await post(missing.fetch, { endpoint: 'library-rebuild-status' })).status).toBe(404)
  })

  it('rejects library entry reads without a project path or with a broken library', async () => {
    const noPath = setup({}, { projectPath: undefined })
    expect((await post(noPath.fetch, { endpoint: 'library-entry', entryId: 'a' })).status).toBe(400)

    const dir = mkdtempSync(join(tmpdir(), 'forgeloop-board-library-broken-'))
    try {
      mkdirSync(join(dir, 'docs/product/library'), { recursive: true })
      writeFileSync(
        join(dir, 'docs/product/library/bad.md'),
        '<!-- library\n{broken}\n-->\n',
        'utf8',
      )
      const { fetch } = setup({}, { projectPath: dir })
      const response = await post(fetch, { endpoint: 'library-entry', entryId: 'bad' })
      expect(response.status).toBe(400)
      expect(response.body.error.code).toBe('bad_request')
    } finally {
      rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
    }
  })

  it('validates read endpoint inputs and dispatches successes', async () => {
    const { fetch, calls } = setup()
    expect((await post(fetch, { endpoint: 'detail' })).status).toBe(400)
    expect((await post(fetch, { endpoint: 'detail', reqId: 'r1' })).status).toBe(200)
    expect((await post(fetch, { endpoint: 'task', reqId: 'r1' })).status).toBe(400)
    expect((await post(fetch, { endpoint: 'task', reqId: 'r1', taskId: 't1' })).status).toBe(200)
    expect((await post(fetch, { endpoint: 'execution', reqId: 'r1', taskId: 't1' })).status).toBe(
      200,
    )
    expect(
      (await post(fetch, { endpoint: 'execution', reqId: 'r1', taskId: 't1', limit: 0 })).status,
    ).toBe(400)
    expect((await post(fetch, { endpoint: 'session' })).status).toBe(400)
    expect((await post(fetch, { endpoint: 'session', sessionId: 's1' })).status).toBe(200)
    expect(calls.some((call) => call.method === 'sessionSummary')).toBe(true)
  })

  it('dispatches write endpoints with owner and web-decision source', async () => {
    const { fetch, calls, aborted } = setup()
    const bodies = [
      { endpoint: 'advance', reqId: 'r1' },
      { endpoint: 'verify', reqId: 'r1' },
      { endpoint: 'requeue', reqId: 'r1' },
      { endpoint: 'retry-analysis', reqId: 'r1', sessionId: 's1' },
      { endpoint: 'build', reqId: 'r1' },
      { endpoint: 'retry', reqId: 'r1', taskId: 't1', planVersion: 1 },
      { endpoint: 'accept', reqId: 'r1' },
      { endpoint: 'cancel', reqId: 'r1' },
      { endpoint: 'stop', reqId: 'r1' },
    ]
    for (const body of bodies) {
      expect((await post(fetch, body)).status, JSON.stringify(body)).toBe(200)
    }
    expect(aborted()).toBe(2)
    expect(calls.find((call) => call.method === 'retryAnalysis')?.input).toMatchObject({
      reqId: 'r1',
      by: 'owner',
      source: 'web-decision:s1',
    })
  })

  it('rejects write endpoints missing required fields', async () => {
    const { fetch } = setup()
    for (const body of [
      { endpoint: 'advance' },
      { endpoint: 'verify' },
      { endpoint: 'requeue' },
      { endpoint: 'retry-analysis' },
      { endpoint: 'build' },
      { endpoint: 'retry', reqId: 'r1', taskId: 't1' },
      { endpoint: 'accept' },
      { endpoint: 'cancel' },
      { endpoint: 'stop' },
    ]) {
      expect((await post(fetch, body)).status, JSON.stringify(body)).toBe(400)
    }
  })

  it('dispatches ops endpoints and validates their inputs', async () => {
    const { fetch, calls } = setup()
    expect((await post(fetch, { endpoint: 'ops' })).status).toBe(200)
    expect((await post(fetch, { endpoint: 'ops-detail', eventId: 'e1' })).status).toBe(200)
    expect((await post(fetch, { endpoint: 'ops-detail' })).status).toBe(400)
    expect(
      (await post(fetch, { endpoint: 'ops-decide', eventId: 'e1', decision: 'approve' })).status,
    ).toBe(200)
    expect(
      (await post(fetch, { endpoint: 'ops-decide', eventId: 'e1', decision: 'x' })).status,
    ).toBe(400)
    expect((await post(fetch, { endpoint: 'ops-close', eventId: 'e1' })).status).toBe(200)
    expect((await post(fetch, { endpoint: 'ops-close' })).status).toBe(400)
    expect((await post(fetch, { endpoint: 'ops-request-fix', eventId: 'e1' })).status).toBe(200)
    expect((await post(fetch, { endpoint: 'ops-request-fix' })).status).toBe(400)
    expect(calls.some((call) => call.method === 'opsDecide')).toBe(true)
  })

  it('maps a thrown runtime error to an internal response', async () => {
    const { fetch } = setup({
      statusBoard: () => {
        throw new Error('boom')
      },
    })
    const response = await post(fetch, { endpoint: 'board' })
    expect(response.status).toBe(500)
    expect(response.body.error.message).toContain('boom')
  })
})

it('keeps route responses and error envelopes stable', async () => {
  const { fetch } = setup()
  expect(await post(fetch, { endpoint: 'board' })).toMatchSnapshot('board')
  expect(await post(fetch, { endpoint: 'nope' })).toMatchSnapshot('unknown-endpoint')
  expect(await post(fetch, 'not-json', true)).toMatchSnapshot('invalid-json')
  expect(await post(fetch, { endpoint: 'reliability', window: '12h' })).toMatchSnapshot(
    'bad-window',
  )
  expect(await post(fetch, { endpoint: 'detail' })).toMatchSnapshot('missing-req')
  expect(await post(fetch, { endpoint: 'board', limit: 0 })).toMatchSnapshot('bad-limit')
})

describe('board metric read and evaluation outcomes', () => {
  const commit = 'f'.repeat(40)

  it('checks the selected window and commit before reading the project data', async () => {
    const db = Database.open(':memory:')
    try {
      const { fetch } = setup({ repo: new Repository(db) }, { project: 'testproj' })
      const endpoint = 'architecture-delivery'
      expect(await post(fetch, { endpoint, window: 'today' })).toMatchObject({
        status: 400,
        body: { error: { code: 'bad_request' } },
      })
      for (const window of ['all', '7d']) {
        const response = await post(fetch, { endpoint, window })
        expect(response).toMatchObject({
          status: 200,
          body: {
            value: {
              items: [],
              exclusions: [],
            },
          },
        })
        expect(response.body.value).toHaveProperty(
          'range.from',
          window === 'all' ? null : expect.any(String),
        )
      }
      expect(
        await post(fetch, { endpoint: 'architecture-detail', commit: 'short-id' }),
      ).toMatchObject({
        status: 400,
        body: { error: { code: 'bad_request' } },
      })
      expect(await post(fetch, { endpoint: 'architecture-detail', commit })).toMatchObject({
        status: 200,
        body: { value: null },
      })
      expect(await post(fetch, { endpoint: 'delivery-metrics' })).toMatchObject({
        status: 200,
        body: { value: { groups: [] } },
      })
    } finally {
      db.close()
    }
  })

  it('rejects malformed evaluations and scopes progress and cancellation to a live ticket', async () => {
    const { fetch } = setup()
    const endpoint = 'architecture-evaluate'
    for (const body of [
      { commit: 'short-id' },
      { commit, action: 'delete' },
      { commit, ticket: 't'.repeat(101) },
    ]) {
      expect(await post(fetch, { endpoint, ...body })).toMatchObject({
        status: 400,
        body: { error: { code: 'bad_request' } },
      })
    }
    const ticket = 'not-running'
    expect(await post(fetch, { endpoint, commit, ticket, action: 'progress' })).toMatchObject({
      status: 200,
      body: { value: null },
    })
    expect(await post(fetch, { endpoint, commit, ticket, action: 'cancel' })).toMatchObject({
      status: 200,
      body: { value: false },
    })
    expect(await post(fetch, { endpoint, commit, action: 'compare', base: commit })).toMatchObject({
      status: 422,
      body: { error: { code: 'bad_request' } },
    })
  })

  it('preserves evaluator failure categories and verified result payloads', async () => {
    const { fetch } = setup()
    const endpoint = 'architecture-evaluate'
    const evaluate = vi.spyOn(architecture, 'evaluateArchitecture')
    const compare = vi.spyOn(architecture, 'compareSelectedArchitecture')
    try {
      for (const [code, status] of [
        ['busy', 409],
        ['not_found', 404],
        ['evaluation_failed', 422],
      ] as const) {
        evaluate.mockResolvedValueOnce({ ok: false, code, message: 'scan unavailable' })
        expect(await post(fetch, { endpoint, commit })).toMatchObject({
          status,
          body: { error: { code, message: 'scan unavailable' } },
        })
      }
      evaluate.mockResolvedValueOnce({ ok: true, code: 'ok', message: 'done', data: { commit } })
      expect(await post(fetch, { endpoint, commit })).toMatchObject({
        status: 200,
        body: { value: { commit } },
      })
      const base = 'e'.repeat(40)
      compare.mockResolvedValueOnce({
        ok: true,
        code: 'ok',
        message: 'done',
        data: { base, target: commit, common: 7 },
      })
      expect(await post(fetch, { endpoint, commit, base, action: 'compare' })).toMatchObject({
        status: 200,
        body: { value: { base, target: commit, common: 7 } },
      })
    } finally {
      evaluate.mockRestore()
      compare.mockRestore()
    }
  })
})

describe('board failure and retry receipts', () => {
  it('preserves the operation failure and uses the endpoint status', async () => {
    const denied = () => ({ ok: false, code: 'blocked', message: 'operation is blocked' })
    const { fetch } = setup({
      taskExecution: denied,
      requestOperation: denied,
      retryTask: denied,
      buildCandidate: denied,
      requeue: denied,
      cancel: denied,
      stop: denied,
      analysisQueue: { retry: denied },
    })
    for (const endpoint of [
      'execution',
      'advance',
      'verify',
      'retry',
      'retry-analysis',
      'requeue',
      'build',
      'cancel',
      'stop',
    ]) {
      const reply = await post(fetch, {
        endpoint,
        reqId: 'r1',
        planVersion: 1,
        taskId: 't1',
        sessionId: 's1',
        version: '1.0.0',
      })
      expect(reply, endpoint).toMatchObject({
        status: endpoint === 'execution' ? 404 : 409,
        body: { error: { code: 'blocked', message: 'operation is blocked' } },
      })
    }
    expect(
      await post(fetch, { endpoint: 'resolve-commitment', reqId: 'r1', decision: 'unknown' }),
    ).toMatchObject({
      status: 400,
      body: { error: { code: 'bad_request' } },
    })
  })

  it('rejects malformed clarification versions before execution', async () => {
    const { fetch } = setup()
    const request = {
      endpoint: 'answer-clarification',
      reqId: 'r1',
      sessionId: 's1',
      questionId: 'Q1-1',
      answer: 'A',
    }
    for (const requirementVersion of [0, 1.5, '1', Number.MAX_SAFE_INTEGER + 1]) {
      expect(await post(fetch, { ...request, requirementVersion })).toMatchObject({
        status: 400,
        body: { error: { code: 'bad_request' } },
      })
    }
  })

  it('reports saved answers even if analysis fails and rejects unrecorded answers', async () => {
    const request = {
      endpoint: 'answer-clarification',
      reqId: 'r1',
      sessionId: 's1',
      questionId: 'Q1-1',
      answer: 'A',
      requirementVersion: 1,
    }
    let saved = false
    const repo = {
      getRequirement: () => ({ project: 'testproj', source: 'dsh-session:s1:submit' }),
      clarificationAnswers: () =>
        saved ? [{ ...request, source: 'web-clarification:s1', answeredVersion: 2 }] : [],
    }
    const pendingClarifications = () => [
      { reqId: 'r1', requirementVersion: 1, questionIds: ['Q1-1'] },
    ]
    const call = (answerClarifications: () => unknown) =>
      post(
        setup({ repo, pendingClarifications, answerClarifications }, { project: 'testproj' }).fetch,
        request,
      )
    expect(await call(() => ({ ok: false, code: 'blocked', message: 'not saved' }))).toMatchObject({
      status: 409,
      body: { error: { code: 'blocked', message: 'not saved' } },
    })
    expect(
      await call(() => {
        throw new Error('write failed')
      }),
    ).toMatchObject({
      status: 500,
      body: { error: { code: 'internal', message: '看板读取失败：write failed' } },
    })
    expect(
      await call(() => {
        saved = true
        throw new Error('analysis failed')
      }),
    ).toMatchObject({
      status: 200,
      body: { value: { answeredVersion: 2, analysisFailed: true } },
    })
  })

  it('returns conflict when a previously listed proposal is no longer current', async () => {
    const { fetch } = setup({
      libraryRebuild: {
        confirmProposal: () => {
          throw new Error('proposal changed')
        },
      },
    })
    expect(
      await post(fetch, {
        endpoint: 'library-rebuild-proposal-confirm',
        sessionId: 's1',
        runId: 'run',
        entryId: 'a',
        digest: 'a'.repeat(64),
      }),
    ).toMatchObject({
      status: 409,
      body: { error: { code: 'conflict', message: 'proposal changed' } },
    })
  })
})

describe('board library reporting', () => {
  it('returns sanitized rebuild evidence, suppresses damaged reports and filters current entries', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'board-evidence-'))
    const db = Database.open(':memory:')
    try {
      const repo = new Repository(db)
      const entry =
        '<!-- library\n' +
        JSON.stringify({
          id: 'example',
          title: 'Example',
          status: 'confirmed',
          topics: ['review'],
          summary: 'Example summary',
          source: 'user:example',
          updatedAt: '2026-12-01',
        }) +
        '\n-->\n\nBody\n'
      mkdirSync(join(dir, 'docs/product/library'), { recursive: true })
      writeFileSync(join(dir, 'docs/product/library/example.md'), entry)
      const insert = db.prepare(
        'INSERT INTO library_rebuilds(run_id,project,status,stage,started_at,report_path) VALUES(?,?,?,?,?,?)',
      )
      insert.run('run', 'testproj', 'done', 'done', '1', dir)
      const libraryRebuild = {
        pendingProposals: () => [
          {
            runId: 'run',
            entryId: 'example',
            kind: 'update',
            draftBody: entry,
            beforeBody: 'Old body',
            baseVersion: 1,
            digest: 'abc',
            reason: 'clarified',
          },
        ],
      }
      const { fetch } = setup({ repo, libraryRebuild }, { projectPath: dir, project: 'testproj' })
      const query = (params: Record<string, unknown>) =>
        post(fetch, { endpoint: 'library', ...params })
      writeFileSync(
        join(dir, 'run.json'),
        JSON.stringify({
          runId: 'run',
          project: 'testproj',
          errors: ['issue', false],
          invalidCandidates: [{ sensitive: true }],
          internal: 'not part of the view',
        }),
      )
      const result = await query({ status: 'current', topic: 'review', type: 'all' })
      expect(result).toMatchObject({
        status: 200,
        body: {
          value: {
            total: 1,
            proposals: [
              {
                entryId: 'example',
                title: 'Example',
                beforeBody: 'Old body',
                afterBody: 'Body\n',
              },
            ],
          },
        },
      })
      expect(result.body.value).toHaveProperty('rebuild', {
        runId: 'run',
        errors: ['issue'],
        invalidCandidates: 1,
      })
      expect((await query({ status: 'draft' })).body.value.total).toBe(0)
      expect((await query({ status: 'all', type: 'unrelated' })).body.value.total).toBe(0)
      expect((await query({ topic: 'other' })).body.value.total).toBe(0)
      expect((await query({ topic: 'all', type: 'all' })).body.value.total).toBe(1)
      insert.run('later', 'testproj', 'failed', 'done', '2', '')
      expect((await query({})).body.value).toHaveProperty('rebuild', null)
      db.prepare(
        "UPDATE library_rebuilds SET status='done', report_path=? WHERE run_id='later'",
      ).run(dir)
      expect((await query({})).body.value).toHaveProperty('rebuild', null)
      db.prepare("DELETE FROM library_rebuilds WHERE run_id='later'").run()
      db.prepare("UPDATE library_rebuilds SET status='running' WHERE run_id='run'").run()
      expect((await query({})).body.value).toHaveProperty('rebuild', null)
      db.prepare("UPDATE library_rebuilds SET status='done' WHERE run_id='run'").run()
      writeFileSync(join(dir, 'run.json'), '{"runId":"run","project":"testproj"}')
      expect((await query({})).body.value).toHaveProperty('rebuild', {
        runId: 'run',
        errors: [],
        invalidCandidates: 0,
      })
      for (const data of [
        'null',
        '{}',
        '{unreadable',
        JSON.stringify({ runId: 'foreign', project: 'testproj' }),
        JSON.stringify({ runId: 'run', project: 'foreign' }),
      ]) {
        writeFileSync(join(dir, 'run.json'), data)
        expect((await query({})).body.value).toHaveProperty('rebuild', null)
      }
      expect(await query({ limit: 0 })).toMatchObject({
        status: 400,
        body: { error: { code: 'bad_request' } },
      })
      expect(await query({ offset: -1 })).toMatchObject({
        status: 400,
        body: { error: { code: 'bad_request' } },
      })
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

it('requires a workspace-bound board session to review a semantic relationship', async () => {
  const response = await post(setup().fetch, {
    endpoint: 'architecture-semantic-review',
    sessionId: 'model',
    action: 'confirm',
  })
  expect(response.status).toBe(403)
})

it('lists only the bound semantic snapshot and reports a conflicting stale review', async () => {
  const recordsRoot = mkdtempSync(join(tmpdir(), 'fl-board-semantic-'))
  const project = 'demo'
  const repo = new Repository(
    Database.open(join(recordsRoot, 'projects', project, 'records.sqlite')),
  )
  try {
    const fetch = createScopedBoardFetch((id) =>
      asyncResult(() =>
        id === 'bound'
          ? {
              runtime: runtimeStub({ repo }),
              config: configStub({ project, recordsRoot }),
              coordinator: coordinatorStub({}),
            }
          : undefined,
      ),
    )
    const commit = 'c'.repeat(40)
    const request = {
      endpoint: 'architecture-semantic-review',
      action: 'list',
      commit,
      sessionId: 'bound',
    }
    repo.architectureP1.replaceSemanticMapping(project, commit, 'sample', {
      productionFiles: [],
      mappings: { gitHistoryCandidates: [] },
    })
    expect(await post(fetch, request)).toMatchObject({
      status: 200,
      body: { ok: true, value: { confirmed: 0, candidates: [] } },
    })
    expect((await post(fetch, { ...request, sessionId: 'other' })).status).toBe(403)
    expect(await post(fetch, { ...request, action: 'confirm', digest: 'missing' })).toMatchObject({
      status: 409,
      body: { ok: false },
    })
    expect((await post(fetch, request)).body.value).toMatchObject({ confirmed: 0, candidates: [] })
  } finally {
    repo.close()
    rmSync(recordsRoot, { recursive: true, force: true })
  }
})
