import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { projectDir, resolveConfig, type RawConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { LibraryRebuildStore } from '../src/records/library-rebuild-store.js'
import { LibraryRebuildService } from '../src/runtime/library-rebuild.js'
import { loadLibrary } from '../src/runtime/library-docs.js'
import type { AgentRunResult } from '../src/runtime/agent-runner.js'
import {
  conclusionFingerprint,
  mergeCandidateConflicts,
  type RebuildCandidate,
  type RebuildCandidateConflict,
  type RebuildEvidence,
} from '../src/domain/library-rebuild.js'
import {
  arrayFieldOf,
  parseJsonRecord,
  recordFieldOf,
  recordOf,
  requireValue,
  stringFieldOf,
} from './support/runtime.js'
import { asyncResult } from './support/runtime.js'

const NOW = '2026-11-16T10:00:00.000Z'
const DIGEST = 'sha256:8968cc9af11d9faf9c5cff57239cb184'
const EVIDENCE_ID = 'EV-67a46f1fd9b2'

function evidence(overrides: Partial<RebuildEvidence> = {}): RebuildEvidence {
  return {
    evidenceId: EVIDENCE_ID,
    kind: 'doc',
    ref: 'docs/order.md',
    locator: '取消规则',
    time: '',
    digest: DIGEST,
    excerpt: '已发货订单在签收前可以取消',
    ...overrides,
  }
}

function candidate(overrides: Partial<RebuildCandidate> = {}): RebuildCandidate {
  return {
    id: 'rules.cancel-shipped-order',
    title: '已发货订单的取消',
    topics: ['order.cancel'],
    summary: '已发货订单在签收前可以取消。',
    scope: '订单履约',
    goal: '允许用户取消已发货订单。',
    actors: ['下单用户'],
    trigger: '订单已发货且未签收。',
    behavior: '系统接受取消并生成退款。',
    rules: ['签收后不允许取消'],
    exceptions: ['已签收：拒绝取消'],
    acceptance: ['用户看到“已取消，退款处理中”'],
    evidence: [evidence()],
    confidence: 'high',
    gaps: [],
    ...overrides,
  }
}

describe('candidate conflict merging', () => {
  it('merges equivalent candidates and adds only new evidence', () => {
    const target = new Map<string, RebuildCandidate>()
    const conflicts: RebuildCandidateConflict[] = []
    mergeCandidateConflicts(target, [candidate()], conflicts)
    mergeCandidateConflicts(
      target,
      [
        candidate({
          evidence: [
            evidence(),
            evidence({ evidenceId: 'EV-aaaaaaaaaaaa', excerpt: '取消后进入退款' }),
          ],
        }),
      ],
      conflicts,
    )
    expect(target.get(candidate().id)?.evidence).toHaveLength(2)
    expect(conflicts).toEqual([])
  })

  it('records both sides when the same id reaches opposite conclusions', () => {
    const target = new Map<string, RebuildCandidate>()
    const conflicts: RebuildCandidateConflict[] = []
    mergeCandidateConflicts(target, [candidate()], conflicts)
    mergeCandidateConflicts(
      target,
      [candidate({ behavior: '系统不允许取消已发货订单。', rules: ['已发货后不可取消'] })],
      conflicts,
    )
    expect(target.has(candidate().id)).toBe(false)
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]?.left.behavior).toBe('系统接受取消并生成退款。')
    expect(conflicts[0]?.right.behavior).toBe('系统不允许取消已发货订单。')
    expect(conflicts[0]?.reason).toContain('相反')
  })

  it('treats a different scope as a conflict rather than a supplement', () => {
    expect(conclusionFingerprint(candidate({ scope: '订单履约' }))).not.toBe(
      conclusionFingerprint(candidate({ scope: '售后' })),
    )
  })
})

function completed(candidates: unknown[]): AgentRunResult {
  return {
    status: 'completed',
    text: JSON.stringify({ candidates }),
    sessionId: 'session',
    reason: '',
    transcriptPath: '',
    durationMs: 0,
    toolCalls: [],
  }
}

function answerJson(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...candidate(),
    evidence: [
      {
        evidence_id: EVIDENCE_ID,
        kind: 'doc',
        ref: 'docs/order.md',
        locator: '取消规则',
        time: '',
        digest: DIGEST,
        excerpt: '已发货订单在签收前可以取消',
      },
    ],
    ...overrides,
  }
}

function setup(runner: () => AgentRunResult) {
  const dir = mkdtempSync(join(tmpdir(), 'forgeloop-rebuild-conflict-'))
  mkdirSync(join(dir, 'docs'), { recursive: true })
  writeFileSync(join(dir, 'docs/order.md'), '# 取消规则\n\n已发货订单在签收前可以取消。\n', 'utf8')
  const raw: RawConfig = {
    project: 'p',
    projectPath: dir,
    recordsRoot: join(dir, 'records'),
    owner: 'owner',
    pollSeconds: 2,
    autoAdvance: false,
  }
  const config = resolveConfig(raw, dir)
  const db = Database.open(join(projectDir(config), 'records.sqlite'))
  const store = new LibraryRebuildStore(db)
  const service = new LibraryRebuildService({
    config,
    store,
    runner: { run: () => asyncResult(() => runner()) },
    load: loadLibrary,
    sync: () => undefined,
    now: () => NOW,
  })
  return { dir, service, store }
}

describe('rebuild conflict and rerun behavior', () => {
  it('does not publish a conflicted id and keeps both sides in the report', async () => {
    const { service } = setup(() =>
      completed([
        answerJson(),
        answerJson({ behavior: '系统不允许取消已发货订单。', rules: ['已发货后不可取消'] }),
      ]),
    )
    const { runId } = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    const run = service.status(runId)
    expect(run).toMatchObject({ status: 'done', published: 0, conflicts: 1 })
    const detail = parseJsonRecord(
      readFileSync(join(requireValue(run).reportPath, 'run.json'), 'utf8'),
    )
    const conflict = recordOf(arrayFieldOf(detail, 'conflicts')[0], '冲突')
    expect(stringFieldOf(conflict, 'id')).toBe('rules.cancel-shipped-order')
    expect(stringFieldOf(recordFieldOf(conflict, 'left'), 'behavior')).toContain('接受取消')
    expect(stringFieldOf(recordFieldOf(conflict, 'right'), 'behavior')).toContain('不允许取消')
  })

  it('publishes once, then keeps the entry unchanged on two reruns', async () => {
    const { service } = setup(() => completed([answerJson()]))
    const first = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    expect(service.status(first.runId)).toMatchObject({ published: 1 })
    const second = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    expect(service.status(second.runId)).toMatchObject({ published: 0, drafts: 0 })
    const third = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    expect(service.status(third.runId)).toMatchObject({ published: 0, drafts: 0 })
  })

  it('refuses to confirm when the draft digest changed after the run', async () => {
    const { service, dir } = setup(() => completed([answerJson()]))
    const { runId } = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    const entryPath = join(dir, 'docs/product/library/rules.cancel-shipped-order.md')
    writeFileSync(entryPath, `${readFileSync(entryPath, 'utf8')}\n人工补充说明。\n`, 'utf8')
    const result = service.confirm(runId, 'owner-confirm:test')
    expect(result.confirmed).toEqual([])
    expect(result.skipped[0]?.reason).toContain('摘要')
    expect(loadLibrary(dir).entries[0]?.entry.status).toBe('draft')
  })
})
