import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { resolveConfig } from '../src/config.js'
import { RuleViolationError } from '../src/domain/errors.js'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { Coordinator } from '../src/runtime/coordinator.js'
import { createBoardFetch, createScopedBoardFetch } from '../src/runtime/board-route.js'
import * as libraryDocs from '../src/runtime/library-docs.js'
import * as taxonomy from '../src/runtime/library-taxonomy.js'
import * as migration from '../src/runtime/project-migration.js'
import * as decisions from '../src/runtime/commitment-decisions.js'
import { publishLibraryEntry } from '../src/runtime/library-storage.js'
import { libraryRebuildOf } from '../src/runtime/library-rebuild-registry.js'

const now = '2026-11-04T07:08:09Z'
let dir: string
let runtime: ForgeLoopRuntime
let route: ReturnType<typeof createBoardFetch>
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fl-host-route-'))
  const config = resolveConfig(
    { project: 'route', projectPath: dir, recordsRoot: join(dir, '.records'), owner: 'test-owner' },
    dir,
  )
  runtime = new ForgeLoopRuntime({ ctx: {}, config })
  route = createBoardFetch(runtime, config, new Coordinator({ runtime, pollSeconds: 3600 }))
})
afterEach(() => {
  vi.restoreAllMocks()
  runtime.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})
async function request(endpoint: string, params: Record<string, unknown> = {}, send = route) {
  const response = await send(
    new Request('http://localhost/api/forgeloop/board', {
      method: 'POST',
      body: JSON.stringify({ endpoint, ...params }),
    }),
  )
  const body: unknown = await response.json()
  return { status: response.status, body }
}

describe('workspace and library request failures', () => {
  it('never uses fixed-project data for an unbound workspace', async () => {
    const scoped = createScopedBoardFetch(() => Promise.resolve(undefined))
    expect(await request('library', {}, scoped)).toMatchObject({
      status: 400,
      body: { error: { code: 'session_required' } },
    })
    expect(await request('library', { sessionId: 'unknown' }, scoped)).toMatchObject({
      status: 403,
      body: { error: { code: 'workspace_unbound' } },
    })
  })

  it('requires a usable cache on an index failure and reports taxonomy and report failures separately', async () => {
    vi.spyOn(libraryDocs, 'refreshLibraryIndex').mockImplementation(() => {
      throw new Error('refresh failed')
    })
    expect(await request('library')).toMatchObject({
      status: 400,
      body: { error: { code: 'bad_request', message: '需求库不可用：refresh failed' } },
    })
    const header = {
      id: 'rule',
      title: '规则',
      summary: '规则',
      topics: ['test'],
      status: 'confirmed',
      source: 'owner-confirm:test',
      updatedAt: '2026-11-04',
    }
    const published = publishLibraryEntry({
      repo: runtime.repo,
      recordsRoot: runtime.config.recordsRoot,
      body: '<!-- library\n' + JSON.stringify(header) + '\n-->\n\n说明',
      changeReason: 'fixture',
      changedBy: 'fixture',
      now,
    })
    expect(published.ok).toBe(true)
    vi.spyOn(taxonomy, 'loadTaxonomy').mockImplementation(() => {
      throw new Error('taxonomy failed')
    })
    vi.spyOn(runtime.repo.libraryRebuildStore, 'latestDone').mockImplementation(() => {
      throw new Error('report unreadable')
    })
    expect(await request('library')).toMatchObject({
      status: 200,
      body: {
        ok: true,
        value: {
          stale: true,
          warnings: ['refresh failed', 'taxonomy failed'],
          rebuild: null,
          entries: [{ id: 'rule' }],
        },
      },
    })
  })

  it('returns a conflict when a migration fails before it can produce an outcome', async () => {
    vi.spyOn(migration, 'runProjectMigration').mockImplementation(() => {
      throw new Error('stale revision')
    })
    expect(await request('project-migration-run')).toMatchObject({
      status: 409,
      body: { error: { code: 'conflict', message: 'stale revision' } },
    })
  })

  it('rejects a missing rebuild when no explicit run was supplied', async () => {
    const confirm = vi.spyOn(libraryRebuildOf(runtime), 'confirm')
    const reply = await request('library-rebuild-confirm', { sessionId: 's1' })
    expect(reply).toMatchObject({
      status: 409,
      body: { error: { code: 'conflict', message: '没有可确认的重建运行' } },
    })
    expect(confirm).toHaveBeenCalledWith(undefined, 'owner-confirm:web-decision:s1')
  })
})

describe('decision and clarification responses', () => {
  it('reports the supplied decision identity and distinguishes intervention validation from a missing requirement', async () => {
    const decision = vi.spyOn(decisions, 'resolveCommitment')
    expect(
      await request('resolve-commitment', {
        reqId: 'absent',
        existingReqId: 'r2',
        decision: 'reject',
        decisionId: ' d-v2 ',
      }),
    ).toMatchObject({ status: 409, body: { error: { code: 'not_found' } } })
    expect(decision.mock.calls[0]?.[1].decisionId).toBe('d-v2')
    expect(
      await request('intervention', { reqId: 'absent', reason: 'manual', startedAt: now }),
    ).toMatchObject({ status: 404, body: { error: { code: 'not_found' } } })
    expect(
      await request('intervention', { reqId: 'absent', reason: 'a'.repeat(201), startedAt: now }),
    ).toMatchObject({ status: 400, body: { error: { code: 'bad_request' } } })
    const retry = vi.spyOn(runtime.analysisQueue, 'retry')
    expect(await request('retry-analysis', { reqId: 'absent' })).toMatchObject({
      status: 409,
      body: { error: { code: 'not_found' } },
    })
    expect(retry.mock.calls[0]?.[0].source).toBe('web-decision:unknown-session')
  })

  function savedClarification() {
    const raw = {
      reqId: 'r1',
      requirementVersion: 1,
      sessionId: 's1',
      questionId: 'Q1-1',
      answer: '仅本项目',
    }
    runtime.repo.submit({
      reqId: raw.reqId,
      project: 'route',
      text: '变更',
      submittedBy: 'user',
      source: 'dsh-session:s1:submit',
      now,
    })
    vi.spyOn(runtime, 'pendingClarifications').mockReturnValue([
      {
        reqId: raw.reqId,
        title: '范围',
        requirementVersion: 1,
        analysisVersion: 1,
        questions: ['哪一项目？'],
        questionIds: [raw.questionId],
        updatedAt: now,
      },
    ])
    vi.spyOn(runtime.repo, 'clarificationAnswers')
      .mockReturnValueOnce([])
      .mockReturnValue([
        {
          ...raw,
          source: 'web-clarification:s1',
          analysisVersion: 1,
          answerSeq: 1,
          answeredVersion: 2,
          answeredAt: now,
        },
      ])
    const answer = vi.spyOn(runtime, 'answerClarifications').mockResolvedValue({
      ok: true,
      code: 'ok',
      message: '已记录',
      reqId: raw.reqId,
      analysis: {
        analysisVersion: 2,
        requirementVersion: 2,
        goal: '变更',
        scenarios: [],
        acceptanceCriteria: [],
        clarifications: [],
        createdAt: now,
      },
    })
    return { raw, answer }
  }

  it('retains a successful answer receipt when a second intake acquires the queue position first', async () => {
    const { raw, answer } = savedClarification()
    const current = runtime.requirementQueue
    const entry = { requirementId: raw.reqId, project: 'route', enqueuedAt: now }
    const race = vi.spyOn(runtime.analysisQueue, 'enqueue').mockImplementationOnce(() => {
      current.enqueue(entry)
      current.enqueue(entry)
      throw new Error('duplicate enqueue unexpectedly succeeded')
    })
    const result = await request('answer-clarification', raw)
    expect(result).toMatchObject({ status: 200, body: { value: { answeredVersion: 2 } } })
    expect(await request('answer-clarification', raw)).toMatchObject({
      status: 200,
      body: { value: { answeredVersion: 2 } },
    })
    expect(current.pending().map((row) => row.requirementId)).toEqual([raw.reqId])
    expect(answer).toHaveBeenCalledOnce()
    expect(race).toHaveBeenCalledOnce()
  })

  it('does not disguise an unexpected enqueue failure as a duplicate answer or save the answer twice', async () => {
    const { raw, answer } = savedClarification()
    const enqueue = vi.spyOn(runtime.analysisQueue, 'enqueue').mockImplementation(() => {
      throw new RuleViolationError('队列暂不可用')
    })
    expect(await request('answer-clarification', raw)).toMatchObject({
      status: 500,
      body: { error: { code: 'internal', message: '看板读取失败：队列暂不可用' } },
    })
    expect(await request('answer-clarification', raw)).toMatchObject({
      status: 200,
      body: { value: { answeredVersion: 2 } },
    })
    expect(answer).toHaveBeenCalledOnce()
    expect(enqueue).toHaveBeenCalledOnce()
  })
})
