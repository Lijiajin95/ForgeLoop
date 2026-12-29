import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveConfig } from '../src/config.js'
import type { LibraryGap } from '../src/domain/library.js'
import type { LibraryTaxonomy, TaxonomyAssignment } from '../src/domain/library-taxonomy.js'
import type { AgentRunRequest, AgentRunResult } from '../src/runtime/agent-runner.js'
import { ForgeLoopRuntime, type AgentLike } from '../src/runtime/service.js'
import { Coordinator } from '../src/runtime/coordinator.js'
import { createScopedBoardFetch } from '../src/runtime/board-route.js'
import type { OperationResult } from '../src/runtime/operation-result.js'
import { saveTaxonomy } from '../src/runtime/library-taxonomy.js'
import { loadLibrary, publishLibraryDocuments } from '../src/runtime/library-docs.js'
import { writeAnswerDecisions } from '../src/runtime/library-writeback.js'
import { parseIntakeDirective } from '../src/session/intake.js'
import { structuredSpecOf, withPromptRequirementSource } from './spec-fixture.js'
import { asyncResult } from './support/runtime.js'

const roots: string[] = []
const at = '2026-11-30T13:06:49.000Z'
const text = '订单页面支持取消订单'

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5 })
})

function newRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'forgeloop-library-resilience-'))
  mkdirSync(join(root, 'docs/product/library'), { recursive: true })
  roots.push(root)
  return root
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringContaining(value: string): unknown {
  return expect.stringContaining(value)
}

function submittedReqId(result: OperationResult): string {
  if (!result.ok) throw new Error(result.message)
  if (!isRecord(result.data) || typeof result.data['reqId'] !== 'string') {
    throw new Error('提交需求未返回 reqId')
  }
  return result.data['reqId']
}

function writeEntry(root: string, id: string, file = id, always = false): void {
  const header = {
    id,
    title: id,
    status: 'confirmed',
    topics: [id],
    summary: '已确认的规则',
    source: 'user:test',
    updatedAt: '2026-11-30',
    always,
  }
  writeFileSync(
    join(root, 'docs/product/library', file + '.md'),
    '<!-- library\n' + JSON.stringify(header) + '\n-->\n\n# Rule\n\nEvidence\n',
  )
}

function runtimeFor(root: string, runner: AgentLike, now = () => new Date(at)): ForgeLoopRuntime {
  return new ForgeLoopRuntime({
    ctx: {},
    now,
    config: resolveConfig(
      {
        project: 'demo',
        projectPath: root,
        recordsRoot: join(root, 'records'),
        owner: 'owner',
        autoAdvance: false,
      },
      root,
    ),
    runner,
  })
}

describe('library and analysis incident recovery', () => {
  it('preserves the reviewed file during rollback if a concurrent editor changed it', () => {
    const root = newRoot()
    writeEntry(root, 'old.rule')
    const relative = 'docs/product/library/old.rule.md'
    const path = join(root, relative)
    const content =
      '<!-- library\n{"id":"new.rule","title":"新规则","status":"draft","topics":["new.rule"],"summary":"新规则摘要","source":"user:test","updatedAt":"2026-11-30"}\n-->\n\n原文'
    expect(() =>
      publishLibraryDocuments(root, [{ path: 'docs/product/library/new.md', content }], () => {
        writeFileSync(join(root, 'docs/product/library/new.md'), content + '并行修改')
        throw new Error('索引失败')
      }),
    ).toThrow('已被其他写入更新')
    expect(existsSync(path)).toBe(true)
    expect(loadLibrary(root).entries.map(({ entry }) => entry.id)).toEqual(['new.rule', 'old.rule'])
  })
  it(
    'filters across 500 entries before paging and retains the last readable index on bad input',
    { timeout: 120_000 },
    async () => {
      const root = newRoot()
      const ids = Array.from({ length: 500 }, (_, n) => 'rule.item-' + String(n).padStart(3, '0'))
      for (const id of ids) writeEntry(root, id)
      const runtime = runtimeFor(root, { run: vi.fn() })
      saveTaxonomy(runtime.config, {
        nodes: [
          { id: 'orders', name: '订单', scope: '交易', parent: '', aliases: [] },
          { id: 'returns', name: '退货', scope: '退货', parent: 'orders', aliases: [] },
        ],
        assignments: ids
          .slice(480)
          .map((entryId) => ({ entryId, domain: 'returns', type: 'rule', crossRefs: [] })),
      })
      try {
        const fetch = createScopedBoardFetch(() =>
          asyncResult(() => ({
            runtime,
            config: runtime.config,
            coordinator: new Coordinator({ runtime, pollSeconds: 1 }),
          })),
        )
        const read = async (
          endpoint: string,
          body: Record<string, unknown> = {},
        ): Promise<unknown> => {
          const response = await fetch(
            new Request('http://localhost/api/forgeloop/board', {
              method: 'POST',
              body: JSON.stringify({ endpoint, sessionId: 'incident', ...body }),
            }),
          )
          const payload: unknown = await response.json()
          return payload
        }
        const page = await read('library', { domain: 'orders', limit: 5, offset: 15 })
        expect(page).toMatchObject({
          ok: true,
          value: {
            total: 20,
            limit: 5,
            offset: 15,
            entries: ids.slice(495).map((id) => ({ id })),
          },
        })
        expect(await read('library', { query: 'item-499' })).toMatchObject({
          ok: true,
          value: { total: 1, entries: [expect.objectContaining({ id: 'rule.item-499' })] },
        })
        writeFileSync(join(root, 'docs/product/library/broken.md'), '<!-- library\n{broken}\n-->')
        expect(await read('library')).toMatchObject({
          ok: true,
          value: { stale: true, total: 500 },
        })
        expect(await read('library-entry', { entryId: 'rule.item-499' })).toMatchObject({
          ok: true,
          value: { id: 'rule.item-499', content: stringContaining('Evidence') },
        })
      } finally {
        runtime.close()
      }
    },
  )
})

describe('same-project library reuse', () => {
  it('selects a current rule from a matching prior input without adopting old conclusions', async () => {
    const root = newRoot()
    const ids = Array.from({ length: 24 }, (_, i) => 'terms.rule-' + i)
    for (const id of ids) writeEntry(root, id)
    saveTaxonomy(root, {
      nodes: [{ id: 'terms', name: '术语表', scope: '', parent: '', aliases: [] }],
      assignments: ids.map((entryId) => ({
        entryId,
        type: 'rule',
        domain: 'terms',
        crossRefs: [],
      })),
    })
    const run = vi.fn((request: AgentRunRequest): Promise<AgentRunResult> =>
      asyncResult(() => ({
        status: 'completed',
        text: withPromptRequirementSource(
          request.prompt,
          structuredSpecOf({
            goal: text,
            scenarios: ['打开订单页面'],
            acceptance_criteria: ['可取消符合条件的订单'],
            clarifications: [],
            library_review: {
              reviewed: [{ id: 'terms.rule-0', mode: 'read' }],
              used: ['terms.rule-0'],
              gaps: [],
            },
          }),
        ),
        sessionId: 'product',
        transcriptPath: request.transcriptPath,
        durationMs: 1,
        reason: '',
        toolCalls: [],
      })),
    )
    const runtime = runtimeFor(root, { run })
    const repo = runtime.repo
    const seed = (i: number, project = 'demo', input = text) => {
      const reqId = 'old-' + i
      repo.submit({ reqId, project, text: input, submittedBy: 'test', source: 'test', now: at })
      repo.recordAnalysis({
        reqId,
        analysisVersion: 1,
        requirementVersion: 1,
        goal: '历史输入',
        scenarios: [],
        acceptanceCriteria: [],
        clarifications: [],
        createdAt: at,
        references: [
          {
            id: 'REF-1',
            kind: 'library_entry',
            locator: 'terms.rule-' + i,
            version: '旧口径',
            excerpt: 'Evidence',
            pointIds: [],
            acceptanceIds: [],
          },
        ],
      })
      return reqId
    }
    try {
      seed(0)
      seed(1, 'another')
      seed(2, 'demo', '订单页面支持取消退款')
      repo.setStatus(seed(3), 'cancelled', 'stop')
      repo.appendVersion({
        reqId: seed(4),
        text: '已修订',
        revisedBy: 'test',
        source: 'test',
        now: at,
      })
      const reqId = submittedReqId(
        runtime.submit({ text, by: 'owner', source: 'dsh-session:reuse:message', analyze: false }),
      )
      const result = await runtime.analyzeRequirement(reqId)
      expect(result.ok, result.message).toBe(true)
      const prompt = vi.mocked(run).mock.calls[0]?.[0].prompt
      expect(prompt).toContain('terms.rule-0｜')
      expect(prompt).not.toMatch(/terms\.rule-[1-4]｜/u)
      expect(prompt).not.toContain('旧口径')
    } finally {
      runtime.close()
    }
  })
})

describe('analysis incident recovery', () => {
  it('analyzes a classified requirement with mandatory rules and its own domain only', async () => {
    const root = newRoot()
    const ids = Array.from({ length: 64 }, (_, n) => `inventory.rule-${n}`)
    for (const id of ids) writeEntry(root, id)
    const crossCutting = Array.from({ length: 16 }, (_, n) => `global.rule-${n}`)
    for (const id of crossCutting) writeEntry(root, id)
    writeEntry(root, 'orders.cancellation')
    writeEntry(root, 'global.authorization', undefined, true)
    saveTaxonomy(root, {
      nodes: [
        { id: 'orders', name: '订单', scope: '交易', parent: '', aliases: [] },
        { id: 'inventory', name: '库存', scope: '仓储', parent: '', aliases: [] },
      ],
      assignments: [
        { entryId: 'orders.cancellation', domain: 'orders', type: 'rule', crossRefs: [] },
        ...ids.map(
          (entryId) =>
            ({
              entryId,
              domain: 'inventory',
              type: 'rule',
              crossRefs: [],
            }) satisfies TaxonomyAssignment,
        ),
      ],
    } satisfies LibraryTaxonomy)
    const run: AgentLike['run'] = vi.fn((input: AgentRunRequest): Promise<AgentRunResult> =>
      asyncResult(() => ({
        status: 'completed',
        sessionId: 'analysis',
        reason: '',
        transcriptPath: input.transcriptPath,
        durationMs: 1,
        toolCalls: [],
        text: withPromptRequirementSource(
          input.prompt,
          structuredSpecOf({
            goal: text,
            scenarios: ['打开订单页面'],
            acceptance_criteria: ['可取消符合条件的订单'],
            clarifications: [],
            library_review: {
              reviewed: [
                { id: 'orders.cancellation', mode: 'read' },
                { id: 'global.authorization', mode: 'read' },
                ...crossCutting.map((id) => ({ id, mode: 'read' })),
              ],
              used: ['orders.cancellation'],
              gaps: [],
            },
          }),
        ),
      })),
    )
    const runtime = runtimeFor(root, { run })
    try {
      const result = runtime.submit({
        text,
        by: 'owner',
        source: 'dsh-session:incident:message',
        analyze: false,
      })
      const reqId = submittedReqId(result)
      expect(await runtime.analyzeRequirement(reqId)).toMatchObject({ ok: true })
      expect(run).toHaveBeenCalledTimes(1)
      const calls = vi.mocked(run).mock.calls
      expect(calls).toHaveLength(1)
      const prompt = calls[0]?.[0].prompt
      expect(prompt).toContain('global.authorization')
      expect(prompt).toContain('第 2 批：')
      expect(prompt).not.toContain('inventory.rule-')
    } finally {
      runtime.close()
    }
  })
  it('keeps the library readable above 64 entries and still rejects duplicate IDs', () => {
    const root = newRoot()
    for (let n = 0; n < 65; n++) writeEntry(root, `scope.rule-${n}`)
    expect(loadLibrary(root).entries).toHaveLength(65)
    writeEntry(root, 'scope.rule-0', 'duplicate')
    expect(() => loadLibrary(root)).toThrow('id 重复')
  })

  it('keeps a preparation block visible after reopening records without counting a model call', async () => {
    const root = newRoot()
    writeEntry(root, 'scope.rule', 'first')
    writeEntry(root, 'scope.rule', 'second')
    const run = vi.fn(() =>
      asyncResult(() => {
        throw new Error('unexpected model call')
      }),
    )
    const runner: AgentLike = { run }
    const first = runtimeFor(root, runner)
    const submitted = first.submit({
      text,
      by: 'owner',
      source: 'dsh-session:incident:message',
      analyze: false,
    })
    const reqId = submittedReqId(submitted)
    try {
      expect(submitted.ok).toBe(true)
      expect(await first.analyzeRequirement(reqId)).toMatchObject({
        ok: false,
        code: 'library_unavailable',
      })
      expect(run).not.toHaveBeenCalled()
    } finally {
      first.close()
    }

    const reopened = runtimeFor(root, runner)
    try {
      const progress = {
        phase: 'blocked_dependency',
        attemptCount: 0,
        reason: stringContaining('id 重复'),
      }
      expect(reopened.sessionSummary('incident').requirements[0]).toMatchObject({
        analysisProgress: progress,
      })
      expect(reopened.requirementDetail(reqId).data).toMatchObject({ analysisProgress: progress })
      expect(reopened.analysisQueue.autoRetry()).toEqual([])
      expect(reopened.revise({ reqId, text: '改为查询订单', by: 'owner', source: 'test' }).ok).toBe(
        true,
      )
      expect(reopened.sessionSummary('incident').requirements[0]).toMatchObject({
        analysisProgress: { phase: 'waiting', requirementVersion: 2 },
      })
    } finally {
      reopened.close()
    }
  })

  it('rejects a multi-question chat paste before it can be stored as the first answer', () => {
    expect(
      parseIntakeDirective('回答 req-test [Q1-1]：近三十天\n回答 req-test [Q1-2]：两个时点'),
    ).toMatchObject({ kind: 'invalid_answer', reqId: 'req-test' })
    expect(parseIntakeDirective('回答 req-test [Q1-2]：两个时点\n同一指标')).toMatchObject({
      kind: 'answer',
      questionIds: ['Q1-2'],
      text: '两个时点\n同一指标',
    })
  })

  it('requires a manual retry if the same version becomes blocked after a timeout', async () => {
    const root = newRoot()
    writeEntry(root, 'scope.rule', 'original')
    let timestamp = Date.parse(at)
    let timeout = true
    const now = () => new Date(timestamp)
    const libraryReview = {
      reviewed: [{ id: 'scope.rule', mode: 'read' }],
      used: ['scope.rule'],
      gaps: [],
    }
    const run: AgentLike['run'] = vi.fn((input: AgentRunRequest): Promise<AgentRunResult> =>
      asyncResult(() => ({
        status: timeout ? 'timeout' : 'completed',
        sessionId: 'analysis',
        reason: timeout ? '连接超时' : '',
        transcriptPath: input.transcriptPath,
        durationMs: 1,
        toolCalls: [],
        text: timeout
          ? ''
          : withPromptRequirementSource(
              input.prompt,
              structuredSpecOf({
                goal: text,
                scenarios: ['打开订单页面'],
                acceptance_criteria: ['可取消符合条件的订单'],
                clarifications: [],
                library_review: libraryReview,
              }),
            ),
      })),
    )
    const runtime = runtimeFor(root, { run }, now)
    try {
      const submitted = runtime.submit({
        text,
        by: 'owner',
        source: 'dsh-session:incident:message',
        analyze: false,
      })
      const reqId = submittedReqId(submitted)
      expect((await runtime.analyzeRequirement(reqId)).code).toBe('analysis_failed')
      writeEntry(root, 'scope.rule', 'duplicate')
      expect((await runtime.analyzeRequirement(reqId)).code).toBe('library_unavailable')
      timestamp += 60_000
      expect(runtime.analysisQueue.autoRetry()).toEqual([])
      expect(run).toHaveBeenCalledTimes(1)

      rmSync(join(root, 'docs/product/library/duplicate.md'))
      timeout = false
      expect(runtime.analysisQueue.retry({ reqId, by: 'owner', source: 'test' }).ok).toBe(true)
      const request = runtime.repo.claimNextRequest('coordinator', now().toISOString())
      if (!request) throw new Error('手动重试未排队')
      const result = await runtime.executeRequest(request, new AbortController().signal)
      expect(result.state, result.detail).toBe('done')
      expect(runtime.requirementDetail(reqId).data).toMatchObject({
        analysisProgress: { requirementVersion: 1, phase: 'ready', attemptCount: 2 },
      })
      expect(JSON.parse(runtime.repo.latestLibraryReview(reqId))).toMatchObject(libraryReview)
    } finally {
      runtime.close()
    }
  })

  it('preflights the whole decision batch before publishing a single file', () => {
    const root = newRoot()
    const gap: LibraryGap = {
      question: '哪些指标适用？',
      topic: 'metrics.scope',
      searched: [],
      blocking: 'scope',
      reason: '缺少适用范围',
    }
    const second = { ...gap, question: '用哪个版本？', topic: 'metrics.version' }
    const runtime = runtimeFor(root, { run: vi.fn() })
    try {
      expect(() =>
        writeAnswerDecisions({
          recordsRoot: runtime.config.recordsRoot,
          repo: runtime.repo,
          now: at,
          reqId: 'req-test',
          existing: [],
          gaps: [gap, second],
          answers: [
            { questionId: 'Q1-1', question: gap.question, answer: '全部有记录的指标' },
            { questionId: 'Q1-2', question: second.question, answer: '多'.repeat(80_000) },
          ],
        }),
      ).toThrow()
      expect(
        existsSync(join(root, 'docs/product/library/decisions/decision.req-test.q1-1.md')),
      ).toBe(false)
      expect(runtime.repo.libraryStore.list()).toEqual([])
    } finally {
      runtime.close()
    }
  })
})
