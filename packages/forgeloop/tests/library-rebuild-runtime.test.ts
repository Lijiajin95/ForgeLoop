import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { projectDir, resolveConfig, type RawConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import type { LibrarySyncEntry } from '../src/records/library-store.js'
import {
  LibraryRebuildStore,
  type LibraryRebuildRun,
} from '../src/records/library-rebuild-store.js'
import { createHash } from 'node:crypto'
import type { AgentRunRequest, AgentRunResult } from '../src/runtime/agent-runner.js'
import { LibraryRebuildService, type PublishRequest } from '../src/runtime/library-rebuild.js'
import {
  loadLibrary,
  type LibraryBaseline,
  type LoadedLibraryEntry,
} from '../src/runtime/library-docs.js'
import { parseLibraryEntry } from '../src/domain/library.js'
import { loadTaxonomy, saveTaxonomy } from '../src/runtime/library-taxonomy.js'
import type { RebuildMaterials } from '../src/runtime/library-extract.js'
import { recordOf, requireValue } from './support/runtime.js'
import { asyncResult } from './support/runtime.js'

const NOW = '2026-11-16T10:00:00.000Z'

function candidateJson(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'rules.cancel-shipped-order',
    title: '已发货订单的取消',
    topics: ['order.cancel'],
    summary: '已发货订单在签收前可以取消，取消后进入退款。',
    scope: '订单履约，2026-11 版本',
    goal: '允许用户在签收前取消已发货订单。',
    actors: ['下单用户'],
    trigger: '订单已发货且未签收。',
    behavior: '系统接受取消并生成退款。',
    rules: ['签收后不允许取消'],
    exceptions: ['已签收：拒绝取消'],
    acceptance: ['用户看到“已取消，退款处理中”'],
    evidence: [
      {
        evidence_id: 'EV-67a46f1fd9b2',
        kind: 'doc',
        ref: 'docs/order.md',
        locator: '取消规则',
        time: '',
        digest: 'sha256:8968cc9af11d9faf9c5cff57239cb184',
        excerpt: '已发货订单在签收前可以取消',
      },
    ],
    confidence: 'high',
    gaps: [],
    ...overrides,
  }
}

function completed(text: string): AgentRunResult {
  return {
    status: 'completed',
    text,
    sessionId: 'session',
    reason: '',
    transcriptPath: '',
    durationMs: 0,
    toolCalls: [],
  }
}

function failed(reason: string): AgentRunResult {
  return { ...completed(''), status: 'error', reason }
}

function batchLogOf(run: LibraryRebuildRun): readonly unknown[] {
  const value: unknown = JSON.parse(run.batchLogJson)
  if (!Array.isArray(value)) throw new Error('批次日志不是数组')
  return value
}

function doneRun(overrides: Partial<LibraryRebuildRun> = {}): LibraryRebuildRun {
  return {
    runId: 'lrb-manual',
    project: 'p',
    status: 'done',
    stage: 'done',
    requestedBy: 'owner',
    source: 'test',
    pid: process.pid,
    batchLogJson: '[]',
    materials: 0,
    batches: 1,
    batchesDone: 1,
    candidates: 0,
    published: 0,
    drafts: 0,
    conflicts: 0,
    unresolved: 0,
    error: '',
    startedAt: '2026-11-16T09:00:00.000Z',
    finishedAt: NOW,
    reportPath: '',
    publishedJson: '[]',
    ...overrides,
  }
}

function libraryHeader(id: string, status: string, source: string): string {
  return [
    '<!-- library',
    JSON.stringify(
      {
        id,
        title: id,
        status,
        topics: [id],
        summary: id,
        source,
        updatedAt: '2026-11-16',
      },
      null,
      2,
    ),
    '-->',
    '',
    '# ' + id,
    '',
  ].join('\n')
}

class ThrowingInterruptStore extends LibraryRebuildStore {
  override markInterrupted(): number {
    throw new Error('db locked')
  }
}

function emptyBaseline(): LibraryBaseline {
  return {
    entries: [],
    metadata: [],
    resolved: [],
    versions: [],
    issues: [],
    incomplete: false,
    source: 'empty',
  }
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function setup(
  runner: (request: AgentRunRequest) => Promise<AgentRunResult>,
  options: {
    sync?: (entries: readonly LibrarySyncEntry[], now: string) => void
    omitSync?: boolean
    seed?: (store: LibraryRebuildStore) => void
    collect?: (projectPath: string) => RebuildMaterials
    baseline?: () => LibraryBaseline
    publishVersion?: (input: PublishRequest) =>
      | { readonly ok: false; readonly reason: string }
      | {
          readonly ok: true
          readonly id: string
          readonly version: number
          readonly path: string
        }
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'forgeloop-rebuild-run-'))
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
  options.seed?.(store)
  const calls: AgentRunRequest[] = []
  const service = new LibraryRebuildService({
    config,
    store,
    runner: {
      run: (request) =>
        asyncResult(() => {
          calls.push(request)
          return runner(request)
        }),
    },
    load: loadLibrary,
    ...(options.collect ? { collect: options.collect } : {}),
    ...(options.baseline ? { baseline: options.baseline } : {}),
    ...(options.publishVersion ? { publishVersion: options.publishVersion } : {}),
    ...(options.omitSync === true ? {} : { sync: options.sync ?? (() => undefined) }),
    now: () => NOW,
  })
  return { dir, service, config, store, calls, entryPath: join(dir, 'docs/product/library') }
}

describe('targeted rebuild correction', () => {
  const missing = candidateJson({ id: 'rules.missing', topics: undefined })
  const good = candidateJson({ id: 'rules.ready', title: '已核对的独立规则' })
  const fix = { index: 1, id: 'rules.missing', topics: ['order.cancel'] }
  const start = { by: 'operator', source: 'test' }

  it('repairs the missing topic once and preserves the original rule and the good sibling', async () => {
    const { service, calls, dir } = setup((req) =>
      asyncResult(() =>
        completed(
          JSON.stringify(
            req.attempt === 2
              ? {
                  corrections: [
                    { ...fix, title: '外来变更', behavior: '不可重写的字段' },
                    { index: 0, id: 'rules.ready', topics: ['rewritten'] },
                  ],
                }
              : { candidates: [good, missing] },
          ),
        ),
      ),
    )
    const { runId } = await service.start(start)
    await service.whenIdle()
    const row = requireValue(service.status(runId))
    expect(row).toMatchObject({ status: 'done', published: 2, error: '' })
    expect(calls).toHaveLength(2)
    expect(calls[1]?.tools).toBe('none')
    expect(calls[1]?.prompt).toContain('rules.missing')
    expect(calls[1]?.prompt).not.toContain('已核对的独立规则')
    expect(calls[1]?.transcriptPath).not.toBe(calls[0]?.transcriptPath)
    const entries = loadLibrary(dir).entries.map((x) => x.entry)
    expect(entries.find((e) => e.id === 'rules.ready')?.topics).toEqual(['order.cancel'])
    const entry = requireValue(entries.find((e) => e.id === 'rules.missing'))
    expect(entry.topics).toEqual(['order.cancel'])
    expect(entry.title).toBe('已发货订单的取消')
    expect(entry.body).not.toContain('不可重写的字段')
    expect(JSON.parse(readFileSync(join(row.reportPath, 'run.json'), 'utf8'))).toMatchObject({
      remainingMaterials: 0,
    })
    expect(batchLogOf(row)).toMatchObject([{ corrected: 1 }])
  })

  it.each([
    { corrections: [{ ...fix, id: 'rules.unknown' }] },
    { corrections: [{ ...fix, index: 0 }] },
    { corrections: [{ ...fix, topics: [] }] },
    { corrections: [fix, fix] },
    { candidates: [candidateJson({ id: 'rules.new' })] },
    null,
  ])('rejects invalid or ambiguous repairs without losing valid rules %#', async (reply) => {
    const { service, calls, dir } = setup((req) =>
      asyncResult(() =>
        req.attempt === 2
          ? reply
            ? completed(JSON.stringify(reply))
            : failed('network')
          : completed(JSON.stringify({ candidates: [good, missing] })),
      ),
    )
    const { runId } = await service.start(start)
    await service.whenIdle()
    const row = requireValue(service.status(runId))
    expect(calls).toHaveLength(2)
    expect(row).toMatchObject({ status: 'done', published: 1 })
    expect(row.error).toContain('部分完成')
    expect(loadLibrary(dir).entries.map((x) => x.entry.id)).toEqual(['rules.ready'])
    expect(JSON.parse(readFileSync(join(row.reportPath, 'run.json'), 'utf8'))).toMatchObject({
      remainingMaterials: 1,
    })
  })

  it.each([true, false])(
    'only takes a shorter excerpt from the original citation (%s)',
    async (allowed) => {
      const excerpt = '每个订单在签收前可以取消。'.repeat(35)
      const result = allowed ? '每个订单在签收前可以取消。' : '材料里另一条不相关的真实摘录'
      const { service, calls, dir } = setup((req) =>
        asyncResult(() => {
          if (req.attempt === 2)
            return completed(
              JSON.stringify({
                corrections: [
                  { index: 0, id: 'rules.long', excerpts: [{ index: 0, excerpt: result }] },
                ],
              }),
            )
          const evidence_id = req.prompt.match(/EV-[a-f0-9]{12}/u)?.[0]
          return completed(
            JSON.stringify({
              candidates: [
                candidateJson({ id: 'rules.long', evidence: [{ evidence_id, excerpt }] }),
              ],
            }),
          )
        }),
      )
      writeFileSync(join(dir, 'docs/order.md'), excerpt + '材料里另一条不相关的真实摘录')
      const { runId } = await service.start(start)
      await service.whenIdle()
      expect(calls).toHaveLength(2)
      expect(service.status(runId)).toMatchObject(
        allowed ? { status: 'done', published: 1 } : { status: 'failed', published: 0 },
      )
      if (allowed) expect(loadLibrary(dir).entries[0]?.entry.body).toContain('摘录：' + result)
    },
  )

  it.each(['invalid', 'tool'])('retains good rules when the correction is %s', async (fault) => {
    const { service, calls } = setup((req) =>
      asyncResult(() => {
        if (req.attempt === 1) return completed(JSON.stringify({ candidates: [good, missing] }))
        return fault === 'tool'
          ? { ...completed(JSON.stringify({ corrections: [fix] })), toolCalls: ['read'] }
          : completed('broken json')
      }),
    )
    await service.start(start)
    await service.whenIdle()
    expect(calls).toHaveLength(2)
    expect(service.status()).toMatchObject({ published: 1, status: 'done' })
  })

  it('does not start a third call after the tool-only retry', async () => {
    const { service, calls } = setup((req) =>
      asyncResult(() =>
        req.attempt === 1
          ? completed('<｜DSML｜ calls>ignored</｜DSML｜ calls>')
          : completed(JSON.stringify({ candidates: [good, missing] })),
      ),
    )
    await service.start(start)
    await service.whenIdle()
    expect(calls).toHaveLength(2)
    expect(service.status()).toMatchObject({ published: 1, status: 'done' })
  })

  it('still rejects an unsupported excerpt after topics were supplied', async () => {
    const bad = {
      ...missing,
      evidence: [{ evidence_id: 'EV-67a46f1fd9b2', excerpt: '原始材料中不存在的内容' }],
    }
    const { service, calls, dir } = setup((req) =>
      asyncResult(() =>
        completed(
          JSON.stringify(
            req.attempt === 2
              ? { corrections: [{ ...fix, evidence: good['evidence'] }] }
              : { candidates: [good, bad] },
          ),
        ),
      ),
    )
    await service.start(start)
    await service.whenIdle()
    expect(calls).toHaveLength(2)
    expect(loadLibrary(dir).entries.map((x) => x.entry.id)).toEqual(['rules.ready'])
    expect(service.status()?.error).toContain('部分完成')
  })

  it('repairs a mismatched excerpt from the material text', async () => {
    const bad = candidateJson({
      id: 'rules.mismatch',
      evidence: [
        {
          evidence_id: 'EV-67a46f1fd9b2',
          kind: 'doc',
          ref: 'docs/order.md',
          locator: '取消规则',
          time: '',
          digest: 'sha256:8968cc9af11d9faf9c5cff57239cb184',
          excerpt: '材料里不存在的摘录',
        },
      ],
    })
    const { service, calls, dir } = setup((req) =>
      asyncResult(() =>
        req.attempt === 2
          ? completed(
              JSON.stringify({
                corrections: [
                  {
                    index: 0,
                    id: 'rules.mismatch',
                    excerpts: [{ index: 0, excerpt: '已发货订单在签收前可以取消' }],
                  },
                ],
              }),
            )
          : completed(JSON.stringify({ candidates: [bad] })),
      ),
    )
    const { runId } = await service.start(start)
    await service.whenIdle()
    const row = requireValue(service.status(runId))
    expect(row).toMatchObject({ status: 'done', published: 1, error: '' })
    expect(calls).toHaveLength(2)
    expect(calls[1]?.prompt).toContain('mismatch')
    expect(calls[1]?.prompt).toContain('已发货订单在签收前可以取消')
    expect(loadLibrary(dir).entries[0]?.entry.body).toContain('摘录：已发货订单在签收前可以取消')
    expect(JSON.parse(readFileSync(join(row.reportPath, 'run.json'), 'utf8'))).toMatchObject({
      remainingMaterials: 0,
    })
    expect(batchLogOf(row)).toMatchObject([{ corrected: 1 }])
  })

  it('drops an unsupported candidate when the material cannot support it', async () => {
    const ready = candidateJson({ id: 'rules.ready', title: '已核对的独立规则' })
    const bad = candidateJson({
      id: 'rules.mismatch',
      evidence: [
        {
          evidence_id: 'EV-67a46f1fd9b2',
          kind: 'doc',
          ref: 'docs/order.md',
          locator: '取消规则',
          time: '',
          digest: 'sha256:8968cc9af11d9faf9c5cff57239cb184',
          excerpt: '材料里不存在的摘录',
        },
      ],
    })
    const { service, calls, dir } = setup((req) =>
      asyncResult(() =>
        req.attempt === 2
          ? completed(
              JSON.stringify({
                corrections: [{ index: 1, id: 'rules.mismatch', drop: true }],
              }),
            )
          : completed(JSON.stringify({ candidates: [ready, bad] })),
      ),
    )
    const { runId } = await service.start(start)
    await service.whenIdle()
    const row = requireValue(service.status(runId))
    expect(row).toMatchObject({ status: 'done', published: 1, error: '' })
    expect(calls).toHaveLength(2)
    expect(loadLibrary(dir).entries.map((x) => x.entry.id)).toEqual(['rules.ready'])
    expect(JSON.parse(readFileSync(join(row.reportPath, 'run.json'), 'utf8'))).toMatchObject({
      remainingMaterials: 0,
    })
    expect(batchLogOf(row)).toMatchObject([{ corrected: 1 }])
  })

  it('still rejects a mismatch when the repaired excerpt is not in the material', async () => {
    const ready = candidateJson({ id: 'rules.ready', title: '已核对的独立规则' })
    const bad = candidateJson({
      id: 'rules.mismatch',
      evidence: [
        {
          evidence_id: 'EV-67a46f1fd9b2',
          kind: 'doc',
          ref: 'docs/order.md',
          locator: '取消规则',
          time: '',
          digest: 'sha256:8968cc9af11d9faf9c5cff57239cb184',
          excerpt: '材料里不存在的摘录',
        },
      ],
    })
    const { service, calls, dir } = setup((req) =>
      asyncResult(() =>
        req.attempt === 2
          ? completed(
              JSON.stringify({
                corrections: [
                  {
                    index: 1,
                    id: 'rules.mismatch',
                    excerpts: [{ index: 0, excerpt: '另一段也不在材料里的摘录' }],
                  },
                ],
              }),
            )
          : completed(JSON.stringify({ candidates: [ready, bad] })),
      ),
    )
    const { runId } = await service.start(start)
    await service.whenIdle()
    const row = requireValue(service.status(runId))
    expect(calls).toHaveLength(2)
    expect(row).toMatchObject({ status: 'done', published: 1 })
    expect(row.error).toContain('部分完成')
    expect(loadLibrary(dir).entries.map((x) => x.entry.id)).toEqual(['rules.ready'])
    expect(JSON.parse(readFileSync(join(row.reportPath, 'run.json'), 'utf8'))).toMatchObject({
      remainingMaterials: 1,
    })
  })
})

describe('library rebuild batch recovery', () => {
  it('reconciles persisted model output after a restart without requesting it twice', async () => {
    const { service, store, calls, dir } = setup(() =>
      asyncResult(() => completed(JSON.stringify({ candidates: [candidateJson()] }))),
    )
    const update = store.update.bind(store)
    store.update = (id, patch) => {
      if (patch.batchesDone === 1) throw new Error('lost progress')
      update(id, patch)
    }
    const { runId } = await service.start({ by: 'test', source: 'test' })
    await service.whenIdle()
    expect(service.status(runId)?.status).toBe('failed')
    store.update = update
    store.save({
      ...requireValue(store.get(runId)),
      pid: -1,
      status: 'running',
      stage: 'synthesize',
    })
    const config = resolveConfig(
      { project: 'p', projectPath: dir, recordsRoot: join(dir, 'records'), owner: 'owner' },
      dir,
    )
    const restarted = new LibraryRebuildService({
      config,
      store,
      runner: {
        run: (request) =>
          asyncResult(() => {
            calls.push(request)
            return failed('duplicate')
          }),
      },
    })
    const next = await restarted.start({ by: 'test', source: 'test', resumeFrom: runId })
    await restarted.whenIdle()
    expect(calls).toHaveLength(1)
    expect(restarted.status(next.runId)).toMatchObject({ status: 'done', published: 1 })
    expect(loadLibrary(dir).entries[0]?.entry.id).toBe('rules.cancel-shipped-order')
    expect(batchLogOf(requireValue(restarted.status(next.runId)))).toMatchObject([{ reused: true }])
  })

  it('runs a fresh batch if the source changed since the interrupted attempt', async () => {
    const { service, store, calls, dir } = setup(() =>
      asyncResult(() => completed('{"candidates":[]}')),
    )
    const update = store.update.bind(store)
    store.update = (id, patch) => {
      if (patch.batchesDone === 1) throw new Error('lost progress')
      update(id, patch)
    }
    const first = await service.start({ by: 'fixture', source: 'test' })
    await service.whenIdle()
    store.update = update
    writeFileSync(join(dir, 'docs/order.md'), '# 取消规则\n本次规则发生变化。')
    const second = await service.start({ by: 'fixture', source: 'test', resumeFrom: first.runId })
    await service.whenIdle()
    expect(calls).toHaveLength(2)
    expect(calls.at(-1)?.prompt).toContain('本次规则发生变化')
    expect(service.status(second.runId)).toMatchObject({ status: 'done', published: 0 })
  })

  it('rejects a malformed evidence list rather than treating missing identities as new work', async () => {
    const { service, calls } = setup(() => asyncResult(() => completed('{"candidates":[]}')))
    const { runId } = await service.start({ by: 'fixture', source: 'test' })
    await service.whenIdle()
    const path = join(requireValue(service.status(runId)).reportPath, 'run.json')
    writeFileSync(path, JSON.stringify({ runId, project: 'p', completedEvidence: [17] }))
    await expect(
      service.start({ by: 'fixture', source: 'test', resumeFrom: runId }),
    ).rejects.toThrow('证据编号')
    expect(calls).toHaveLength(1)
  })

  it('does not resume a pending request without a durable result', async () => {
    let release = () => {}
    let entered = () => {}
    const started = new Promise<void>((resolve) => {
      entered = resolve
    })
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { service, store, dir } = setup(async () => {
      entered()
      await gate
      return completed('{"candidates":[]}')
    })
    const { runId } = await service.start({ by: 'test', source: 'test' })
    await started
    store.save({ ...requireValue(store.get(runId)), pid: -1 })
    const config = resolveConfig(
      { project: 'p', projectPath: dir, recordsRoot: join(dir, 'records'), owner: 'owner' },
      dir,
    )
    const restarted = new LibraryRebuildService({
      config,
      store,
      runner: { run: () => asyncResult(() => failed('duplicate')) },
    })
    try {
      await expect(
        restarted.start({ by: 'test', source: 'test', resumeFrom: runId }),
      ).rejects.toThrow('核对')
    } finally {
      service.cancel(runId)
      release()
      await service.whenIdle()
    }
  })

  it('keeps both domains when batches propose the same alias and protects existing names', async () => {
    const nodes = [
      { id: 'returns', name: '退款售后', aliases: ['售后', '退款', '现有别名'] },
      { id: 'aftersales', name: '售后服务', aliases: ['售后', '客户服务', 'returns'] },
    ]
    const { service, dir, config } = setup((request) =>
      asyncResult(() => {
        const first = request.prompt.includes('批次 1/2')
        return completed(
          JSON.stringify({
            taxonomy_nodes: [first ? nodes[0] : nodes[1]],
            candidates: first ? [candidateJson({ domain: 'returns', type: 'rule' })] : [],
          }),
        )
      }),
    )
    saveTaxonomy(dir, {
      nodes: [{ id: 'orders', name: '原有订单', scope: '', parent: '', aliases: ['现有别名'] }],
      assignments: [],
    })
    for (let i = 0; i < 16; i += 1) writeFileSync(join(dir, 'docs', `test-${i}.md`), 'other')
    const { runId } = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    const taxonomy = loadTaxonomy(config)
    expect(taxonomy.nodes).toMatchObject([
      { id: 'aftersales', aliases: ['客户服务'] },
      { id: 'orders', aliases: ['现有别名'] },
      { id: 'returns', aliases: ['退款'] },
    ])
    expect(taxonomy.assignments).toMatchObject([
      { entryId: 'rules.cancel-shipped-order', domain: 'returns' },
    ])
    const run = requireValue(service.status(runId))
    const report = readFileSync(join(run.reportPath, 'report.md'), 'utf8')
    expect(report).toContain('跳过冲突别名')
    expect(report).toContain('售后')
    expect(report).not.toContain('分类索引写入失败')
  })

  it('does not replace an existing alias with a generated node id', async () => {
    const { service, dir, config } = setup(() =>
      asyncResult(() =>
        completed(
          JSON.stringify({
            taxonomy_nodes: [
              { id: 'purchase', name: '新订单' },
              { id: 'payments', name: '支付' },
            ],
            candidates: [candidateJson({ domain: 'payments', type: 'rule' })],
          }),
        ),
      ),
    )
    saveTaxonomy(dir, {
      nodes: [{ id: 'orders', name: '原有订单', scope: '', parent: '', aliases: ['purchase'] }],
      assignments: [],
    })
    await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    expect(loadTaxonomy(config).nodes).toMatchObject([
      { id: 'orders', aliases: ['purchase'] },
      { id: 'payments', aliases: [] },
    ])
  })

  it('requests JSON once more when only DSML was returned and preserves both attempts', async () => {
    const markup =
      '<｜DSML｜ calls><｜DSML｜ invoke name="bash">pwd</｜DSML｜ invoke></｜DSML｜ calls>'
    const responses = [markup, JSON.stringify({ candidates: [candidateJson()] })]
    const { service, calls } = setup(() =>
      asyncResult(() => completed(requireValue(responses.shift()))),
    )
    const { runId } = await service.start({
      by: 'owner',
      source: 'web-decision:session-board:library-rebuild',
    })
    await service.whenIdle()
    const run = requireValue(service.status(runId))
    expect(run).toMatchObject({ status: 'done', published: 1, batchesDone: 1 })
    expect(calls).toHaveLength(2)
    const first = requireValue(calls[0])
    const second = requireValue(calls[1])
    expect(second).toMatchObject({
      parentSessionId: 'session-board',
      workKey: first.workKey,
      attempt: 2,
      tools: 'none',
    })
    expect(second.transcriptPath).not.toBe(first.transcriptPath)
    expect(second.prompt).toContain('EV-67a46f1fd9b2')
    expect(second.prompt).not.toContain('pwd')
    expect(second.prompt).not.toBe(first.prompt)
    expect(readFileSync(join(run.reportPath, 'report.md'), 'utf8')).toContain('DSML')
  })

  it('stops after two tool-only outputs and never publishes tool arguments', async () => {
    const payload = JSON.stringify({ candidates: [candidateJson()] })
    const markup = `<｜DSML｜ calls><｜DSML｜ invoke name="write">${payload}</｜DSML｜ invoke></｜DSML｜ calls>`
    const { service, calls, dir } = setup(() => asyncResult(() => completed(markup)))
    const { runId } = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    const run = requireValue(service.status(runId))
    expect(run).toMatchObject({ status: 'failed', published: 0 })
    expect(run.error).toContain('DSML')
    expect(calls).toHaveLength(2)
    expect(loadLibrary(dir).entries).toEqual([])
    expect(JSON.parse(readFileSync(join(run.reportPath, 'run.json'), 'utf8'))).toMatchObject({
      completedEvidence: [],
      remainingMaterials: 1,
    })
  })

  it('continues to the next batch after a failed batch and leaves failed evidence for resume', async () => {
    const { service, dir, calls } = setup((request) =>
      asyncResult(() =>
        request.prompt.includes('批次 1/2') ? failed('model down') : completed('{"candidates":[]}'),
      ),
    )
    for (let i = 0; i < 16; i += 1) writeFileSync(join(dir, 'docs', `test-${i}.md`), 'other')
    const { runId } = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    const run = requireValue(service.status(runId))
    expect(run).toMatchObject({ status: 'done', batchesDone: 2 })
    expect(run.error).toContain('部分完成')
    expect(batchLogOf(run)).toMatchObject([{ status: 'failed' }, { status: 'ok' }])
    expect(calls).toHaveLength(2)
    const resumed = await service.start({ by: 'owner', source: 'test', resumeFrom: runId })
    await service.whenIdle()
    expect(service.status(resumed.runId)).toMatchObject({
      materials: 16,
      batches: 1,
      status: 'done',
    })
  })

  it('does not replay a completed turn with actual tool calls', async () => {
    const { service, calls } = setup(() =>
      asyncResult(() => ({
        ...completed('<｜DSML｜ calls>ignored</｜DSML｜ calls>'),
        toolCalls: ['read'],
      })),
    )
    const { runId } = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    expect(calls).toHaveLength(1)
    expect(service.status(runId)).toMatchObject({ status: 'failed', published: 0 })
  })

  it('uses the separate JSON answer even when a tool argument follows it', async () => {
    const payload = JSON.stringify({ candidates: [candidateJson()] })
    const { service, calls } = setup(() =>
      asyncResult(() =>
        completed(`${payload}\n<｜DSML｜ calls>{"candidates":[]}</｜DSML｜ calls>`),
      ),
    )
    const { runId } = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    expect(calls).toHaveLength(1)
    expect(service.status(runId)).toMatchObject({ status: 'done', published: 1 })
  })

  it('does not retry a cancelled tool-only response', async () => {
    const { service, calls } = setup(() =>
      asyncResult(() => {
        const current = requireValue(service.status())
        service.cancel(current.runId)
        return completed('<｜DSML｜ calls>ignored</｜DSML｜ calls>')
      }),
    )
    const { runId } = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    expect(calls).toHaveLength(1)
    expect(service.status(runId)?.status).toBe('cancelled')
  })
})

describe('library rebuild run', () => {
  it('resumes with the evidence that did not fit in the first twelve batches', async () => {
    const materials: RebuildMaterials['materials'] = Array.from({ length: 193 }, (_, i) => ({
      evidenceId: `EV-${i.toString(16).padStart(12, '0')}`,
      kind: 'doc',
      ref: 'docs/order.md',
      locator: `Line ${i + 1}`,
      time: NOW,
      digest: String(i),
      text: `Evidence ${i + 1}`,
    }))
    const { service, calls } = setup(() => asyncResult(() => completed('{"candidates":[]}')), {
      collect: () => ({
        materials,
        counts: { doc: 193, acceptance: 0, git: 0, source: 0, library: 0 },
        skipped: [],
      }),
    })
    const first = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    expect(calls).toHaveLength(12)
    const second = await service.start({ by: 'owner', source: 'test', resumeFrom: first.runId })
    await service.whenIdle()
    expect(calls).toHaveLength(13)
    expect(service.status(second.runId)).toMatchObject({ status: 'done', materials: 1, batches: 1 })
    expect(calls.at(-1)?.prompt).toContain(materials[192]?.evidenceId)
    await expect(
      service.start({ by: 'owner', source: 'test', resumeFrom: 'unknown' }),
    ).rejects.toThrow('本项目')
  })

  it('publishes a draft from model candidates and writes a report', async () => {
    const { dir, service, store, entryPath } = setup(() =>
      asyncResult(() => completed(JSON.stringify({ candidates: [candidateJson()] }))),
    )
    const { runId } = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()

    const run = service.status(runId)
    expect(run).toMatchObject({ status: 'done', published: 1, drafts: 1 })
    const loaded = loadLibrary(dir)
    expect(loaded.entries.map((item) => item.entry.id)).toEqual(['rules.cancel-shipped-order'])
    expect(loaded.entries[0]?.entry.status).toBe('draft')
    expect(existsSync(join(entryPath, 'rules.cancel-shipped-order.md'))).toBe(true)
    expect(existsSync(join(requireValue(run).reportPath, 'report.md'))).toBe(true)
    expect(existsSync(join(requireValue(run).reportPath, 'run.json'))).toBe(true)
    expect(store.get(runId)?.finishedAt).toBe(NOW)
  })

  it('publishes compact citations with the exact source metadata from the batch', async () => {
    const citation = { evidence_id: 'EV-67a46f1fd9b2', excerpt: '已发货订单在签收前可以取消' }
    const { service, entryPath } = setup(() =>
      asyncResult(() =>
        completed(JSON.stringify({ candidates: [candidateJson({ evidence: [citation] })] })),
      ),
    )
    const { runId } = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    expect(service.status(runId)).toMatchObject({ status: 'done', published: 1 })
    const body = readFileSync(join(entryPath, 'rules.cancel-shipped-order.md'), 'utf8')
    expect(body).toContain('[EV-67a46f1fd9b2] [doc] docs/order.md · 取消规则')
    expect(body).toContain('sha256:8968cc9af11d9faf9c5cff57239cb184')
    expect(body).toContain('摘录：已发货订单在签收前可以取消')
  })

  it('isolates an overlong legacy ref and refuses invented or mismatched citations', async () => {
    const citation = { evidence_id: 'EV-67a46f1fd9b2', excerpt: '已发货订单在签收前可以取消' }
    const legacy = {
      ...citation,
      kind: 'doc',
      ref: 'docs/order.md',
      locator: '取消规则',
      time: '',
      digest: 'sha256:8968cc9af11d9faf9c5cff57239cb184',
    }
    const entries = [
      { ...legacy, ref: 'a'.repeat(40) + '｜' + 'docs/order.md,'.repeat(20) },
      { ...citation, evidence_id: 'EV-000000000000' },
      { ...citation, excerpt: '已签收的订单也能取消' },
      { ...legacy, locator: '其他章节' },
      { ...legacy, digest: 'sha256:other' },
      { ...legacy, time: '2026-11-01' },
      { ...citation, ref: 'docs/other.md' },
      citation,
    ]
    const candidates = entries.map((item, index) =>
      candidateJson({ id: `rules.order-${index}`, evidence: [item] }),
    )
    const { service, dir } = setup(() =>
      asyncResult(() => completed(JSON.stringify({ candidates }))),
    )
    const { runId } = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    const run = requireValue(service.status(runId))
    expect(loadLibrary(dir).entries.map(({ entry }) => entry.id)).toEqual(['rules.order-7'])
    const report = readFileSync(join(run.reportPath, 'run.json'), 'utf8')
    expect(report).toContain('ref 超过 300')
    expect(report).toContain('摘录不在本轮材料中')
    expect(JSON.parse(report)).toMatchObject({ completedEvidence: [], remainingMaterials: 1 })
  })

  it('keeps valid candidates when the model emits a malformed one', async () => {
    const { service } = setup(() =>
      asyncResult(() =>
        completed(
          JSON.stringify({
            candidates: [candidateJson(), candidateJson({ id: 'Bad Id' })],
          }),
        ),
      ),
    )
    const { runId } = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()

    const run = requireValue(service.status(runId))
    expect(run).toMatchObject({ status: 'done', candidates: 1, published: 1 })
    expect(readFileSync(join(run.reportPath, 'run.json'), 'utf8')).toContain('丢弃 1 条候选')
  })

  it('publishes drafts through the version writer when available', async () => {
    const published: PublishRequest[] = []
    const { service } = setup(
      () => asyncResult(() => completed(JSON.stringify({ candidates: [candidateJson()] }))),
      {
        baseline: emptyBaseline,
        publishVersion: (input) => {
          published.push(input)
          return { ok: true, id: input.id, version: 1, path: 'version.md' }
        },
      },
    )
    const { runId } = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()

    expect(published).toHaveLength(1)
    expect(published[0]?.expectedSha).toBeUndefined()
    expect(published[0]?.body).toContain('"status": "draft"')
    expect(service.status(runId)).toMatchObject({ status: 'done', published: 1 })
  })

  it('confirms a published draft by writing a confirmed version', async () => {
    let baselineEntries: LoadedLibraryEntry[] = []
    let draftBody = ''
    const calls: PublishRequest[] = []
    const { service } = setup(
      () => asyncResult(() => completed(JSON.stringify({ candidates: [candidateJson()] }))),
      {
        baseline: () => ({
          entries: baselineEntries,
          metadata: [],
          resolved: [],
          versions: [],
          issues: [],
          incomplete: false,
          source: baselineEntries.length === 0 ? 'empty' : 'store',
        }),
        publishVersion: (input) => {
          calls.push(input)
          if (calls.length === 1) draftBody = input.body
          return { ok: true, id: input.id, version: calls.length, path: `v${calls.length}.md` }
        },
      },
    )
    const { runId } = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    const path = 'docs/product/library/rules.cancel-shipped-order.md'
    baselineEntries = [
      {
        entry: parseLibraryEntry(draftBody, path),
        sha256: sha256(draftBody),
        bytes: Buffer.byteLength(draftBody, 'utf8'),
        content: draftBody,
      },
    ]

    const result = service.confirm(runId, 'owner-confirm:test')
    expect(result.confirmed).toEqual(['rules.cancel-shipped-order'])
    expect(result.skipped).toEqual([])
    expect(calls).toHaveLength(2)
    expect(calls[1]?.body).toContain('"status": "confirmed"')
    expect(calls[1]?.body).toContain('owner-confirm:test')
    expect(calls[1]?.expectedSha).toBe(sha256(draftBody))
  })

  it('keeps an unchanged draft untouched on rerun', async () => {
    const { service, entryPath } = setup(() =>
      asyncResult(() => completed(JSON.stringify({ candidates: [candidateJson()] }))),
    )
    await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    const file = join(entryPath, 'rules.cancel-shipped-order.md')
    const before = readFileSync(file, 'utf8')

    const second = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()

    const latest = service.status(second.runId)
    expect(latest).toMatchObject({ status: 'done', published: 0, conflicts: 0, unresolved: 0 })
    expect(readFileSync(file, 'utf8')).toBe(before)
  })

  it('updates a rebuild draft when the rule changed and the file is untouched', async () => {
    let rules = ['签收后不允许取消']
    const { dir, service, entryPath } = setup(() =>
      asyncResult(() => completed(JSON.stringify({ candidates: [candidateJson({ rules })] }))),
    )
    await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()

    rules = ['签收前可取消，签收后拒绝']
    const second = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()

    const latest = service.status(second.runId)
    expect(latest).toMatchObject({ status: 'done', published: 1, conflicts: 0 })
    const text = readFileSync(join(entryPath, 'rules.cancel-shipped-order.md'), 'utf8')
    expect(text).toContain('签收前可取消，签收后拒绝')
    expect(loadLibrary(dir).entries[0]?.entry.status).toBe('draft')
  })

  it('protects a rebuild draft edited by a human', async () => {
    let rules = ['签收后不允许取消']
    const { service, entryPath } = setup(() =>
      asyncResult(() => completed(JSON.stringify({ candidates: [candidateJson({ rules })] }))),
    )
    await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    const file = join(entryPath, 'rules.cancel-shipped-order.md')
    writeFileSync(file, `${readFileSync(file, 'utf8')}\n人工补充。\n`, 'utf8')
    const edited = readFileSync(file, 'utf8')

    rules = ['签收前可取消']
    const second = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()

    const latest = service.status(second.runId)
    expect(latest).toMatchObject({ status: 'done', published: 0, conflicts: 1 })
    expect(readFileSync(file, 'utf8')).toBe(edited)
  })

  it('records model failures and publishes nothing', async () => {
    const { dir, service } = setup(() => asyncResult(() => failed('model down')))
    await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()

    const run = service.status()
    expect(run).toMatchObject({ status: 'failed', published: 0 })
    expect(run?.error).toContain('model down')
    expect(loadLibrary(dir).entries).toEqual([])
    const report = readFileSync(join(requireValue(run).reportPath, 'run.json'), 'utf8')
    expect(report).toContain('model down')
  })

  it('cancels before publishing when the run is aborted', async () => {
    let resolveStarted: (() => void) | undefined
    const started = new Promise<void>((resolve) => {
      resolveStarted = resolve
    })
    const { dir, service } = setup(
      (request) =>
        new Promise<AgentRunResult>((resolve) => {
          resolveStarted?.()
          request.signal?.addEventListener('abort', () => {
            resolve(completed('{"candidates":[]}'))
          })
        }),
    )
    const { runId } = await service.start({ by: 'owner', source: 'test' })
    await started
    expect(service.cancel(runId)).toBe(true)
    await service.whenIdle()

    expect(service.status(runId)).toMatchObject({ status: 'cancelled', published: 0 })
    expect(loadLibrary(dir).entries).toEqual([])
  })

  it('rejects a second run while one is active', async () => {
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { service } = setup(async () => {
      await gate
      return completed('{"candidates":[]}')
    })
    await service.start({ by: 'owner', source: 'test' })
    await expect(service.start({ by: 'owner', source: 'test' })).rejects.toThrow(/已有重建/)
    release?.()
    await service.whenIdle()
  })

  it('finishes with no candidates when the model returns an empty list', async () => {
    const { dir, service } = setup(() => asyncResult(() => completed('{"candidates":[]}')))
    await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    expect(service.status()).toMatchObject({ status: 'done', published: 0, candidates: 0 })
    expect(loadLibrary(dir).entries).toEqual([])
  })

  it('records a throwing runner and unusable model output without publishing', async () => {
    const throwing = setup(() =>
      asyncResult(() => {
        throw new Error('runner exploded')
      }),
    )
    await throwing.service.start({ by: 'owner', source: 'test' })
    await throwing.service.whenIdle()
    expect(throwing.service.status()).toMatchObject({ status: 'failed', published: 0 })
    expect(
      readFileSync(join(requireValue(throwing.service.status()).reportPath, 'run.json'), 'utf8'),
    ).toContain('调用失败')

    const invalid = setup(() => asyncResult(() => completed('not-json')))
    await invalid.service.start({ by: 'owner', source: 'test' })
    await invalid.service.whenIdle()
    expect(invalid.service.status()).toMatchObject({ status: 'failed', published: 0 })
    expect(
      readFileSync(join(requireValue(invalid.service.status()).reportPath, 'run.json'), 'utf8'),
    ).toContain('输出不可用')
  })

  it('handles unknown status and cancel requests and an idle wait', async () => {
    const { service } = setup(() => asyncResult(() => completed('{"candidates":[]}')))
    expect(service.status('missing')).toBeNull()
    expect(service.cancel('missing')).toBe(false)
    await service.whenIdle()
  })
})

describe('library rebuild publication safeguards', () => {
  it('records rejected placements as unprocessed and retries after a classification correction', async () => {
    let domain = 'unknown-node'
    const { service, calls } = setup(() =>
      asyncResult(() =>
        completed(
          JSON.stringify({
            candidates: [candidateJson({ domain, type: 'rule' })],
          }),
        ),
      ),
    )
    const { runId } = await service.start({ by: 'test', source: 'test' })
    await service.whenIdle()
    const run = requireValue(service.status(runId))
    expect(run).toMatchObject({ status: 'failed', published: 0 })
    expect(run.error).toContain('unknown-node')
    expect(JSON.parse(readFileSync(join(run.reportPath, 'run.json'), 'utf8'))).toMatchObject({
      completedEvidence: [],
      remainingMaterials: 1,
    })
    domain = 'unclassified'
    const next = await service.start({ by: 'test', source: 'test', resumeFrom: runId })
    await service.whenIdle()
    expect(calls).toHaveLength(2)
    expect(service.status(next.runId)).toMatchObject({ status: 'done', published: 1 })
  })

  it('reports a refused version write and retains successful receipts on partial publication', async () => {
    const { service } = setup(
      () =>
        asyncResult(() =>
          completed(
            JSON.stringify({
              candidates: [candidateJson(), candidateJson({ id: 'rules.refused' })],
            }),
          ),
        ),
      {
        publishVersion: (input) =>
          input.id === 'rules.refused'
            ? { ok: false, reason: 'version conflict' }
            : { ok: true, id: input.id, version: 1, path: 'version.md' },
      },
    )
    const { runId } = await service.start({ by: 'test', source: 'test' })
    await service.whenIdle()
    const run = requireValue(service.status(runId))
    expect(run).toMatchObject({ status: 'done', published: 1 })
    expect(run.error).toContain('version conflict')
    expect(JSON.parse(run.publishedJson)).toEqual([
      expect.objectContaining({ id: 'rules.cancel-shipped-order' }),
    ])
    expect(JSON.parse(readFileSync(join(run.reportPath, 'run.json'), 'utf8'))).toMatchObject({
      remainingMaterials: 1,
    })
  })

  it('treats a total refusal as a failure even when synthesis succeeded', async () => {
    const { service } = setup(
      () => asyncResult(() => completed(JSON.stringify({ candidates: [candidateJson()] }))),
      {
        publishVersion: () => ({ ok: false, reason: 'disk full' }),
      },
    )
    const { runId } = await service.start({ by: 'test', source: 'test' })
    await service.whenIdle()
    expect(service.status(runId)).toMatchObject({
      status: 'failed',
      published: 0,
    })
    expect(service.status(runId)?.error).toContain('disk full')
  })

  it('declines a resume report from a different run or project', async () => {
    const { service } = setup(() => asyncResult(() => completed('{"candidates":[]}')))
    const { runId } = await service.start({ by: 'test', source: 'test' })
    await service.whenIdle()
    const run = requireValue(service.status(runId))
    const file = join(run.reportPath, 'run.json')
    for (const override of [{ runId: 'another' }, { project: 'other' }]) {
      writeFileSync(
        file,
        JSON.stringify({ project: 'p', runId, completedEvidence: [], ...override }),
      )
      await expect(
        service.start({ by: 'test', source: 'test', resumeFrom: runId }),
      ).rejects.toThrow('不匹配')
      await service.whenIdle()
    }
  })

  it('keeps the prior library when publication cannot refresh the index', async () => {
    const { dir, service } = setup(
      () => asyncResult(() => completed(JSON.stringify({ candidates: [candidateJson()] }))),
      {
        sync: () => {
          throw new Error('index down')
        },
      },
    )
    await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    const run = service.status()
    expect(run).toMatchObject({ status: 'failed', published: 0 })
    expect(readFileSync(join(requireValue(run).reportPath, 'run.json'), 'utf8')).toContain(
      'index down',
    )
    expect(loadLibrary(dir).entries).toEqual([])
  })

  it('keeps a rebuild draft without a previous publication record unresolved', async () => {
    const { dir, service, entryPath } = setup(() =>
      asyncResult(() => completed(JSON.stringify({ candidates: [candidateJson()] }))),
    )
    mkdirSync(entryPath, { recursive: true })
    writeFileSync(
      join(entryPath, 'rules.cancel-shipped-order.md'),
      `<!-- library\n${JSON.stringify({
        id: 'rules.cancel-shipped-order',
        title: '旧草稿',
        status: 'draft',
        topics: ['order.cancel'],
        summary: '旧的自动草稿',
        source: 'library-rebuild:old-run#rules.cancel-shipped-order',
        updatedAt: '2026-11-10',
      })}\n-->\n\n旧正文\n`,
      'utf8',
    )
    await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()

    const run = service.status()
    expect(run).toMatchObject({ status: 'done', published: 0, unresolved: 1 })
    expect(loadLibrary(dir).entries).toHaveLength(1)
  })

  it('ignores malformed previous publication records', async () => {
    const { service, store } = setup(() =>
      asyncResult(() => completed(JSON.stringify({ candidates: [candidateJson()] }))),
    )
    store.save({
      runId: 'lrb-broken',
      project: 'p',
      status: 'done',
      stage: 'done',
      requestedBy: 'owner',
      source: 'test',
      pid: 1,
      batchLogJson: '[]',
      materials: 1,
      batches: 1,
      batchesDone: 1,
      candidates: 1,
      published: 1,
      drafts: 1,
      conflicts: 0,
      unresolved: 0,
      error: '',
      startedAt: '2026-11-15T00:00:00.000Z',
      finishedAt: '2026-11-15T00:10:00.000Z',
      reportPath: '',
      publishedJson: '{"not":"an array"}',
    })
    await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    expect(service.status()).toMatchObject({ status: 'done', published: 1 })
  })

  it('merges duplicate candidates from the same batch', async () => {
    const { dir, service } = setup(() =>
      asyncResult(() =>
        completed(
          JSON.stringify({
            candidates: [
              candidateJson(),
              candidateJson(),
              candidateJson({
                evidence: [
                  {
                    evidence_id: 'EV-67a46f1fd9b2',
                    kind: 'doc',
                    ref: 'docs/order.md',
                    locator: '取消规则',
                    time: '',
                    digest: 'sha256:8968cc9af11d9faf9c5cff57239cb184',
                    excerpt: '已发货订单在签收前可以取消',
                  },
                  {
                    evidence_id: 'EV-8d9a5cc7af02',
                    kind: 'doc',
                    ref: 'docs/refund.md',
                    locator: '退款规则',
                    time: '',
                    digest: 'sha256:948dd3a9c5cfadf5c885775e09d5c489',
                    excerpt: '取消后进入退款处理。',
                  },
                ],
              }),
            ],
          }),
        ),
      ),
    )
    writeFileSync(join(dir, 'docs/refund.md'), '# 退款规则\n\n取消后进入退款处理。\n', 'utf8')
    await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    const run = service.status()
    expect(run).toMatchObject({ status: 'done', published: 1, candidates: 1 })
    const text = readFileSync(
      join(dir, 'docs/product/library/rules.cancel-shipped-order.md'),
      'utf8',
    )
    expect(text.split('- [EV-').length - 1).toBe(2)
  })

  it('reports a write failure without removing the previous file', async () => {
    const { dir, service, entryPath } = setup(() =>
      asyncResult(() => completed(JSON.stringify({ candidates: [candidateJson()] }))),
    )
    mkdirSync(join(entryPath, 'rules.cancel-shipped-order.md'), { recursive: true })
    await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()

    const run = service.status()
    expect(run).toMatchObject({ status: 'failed', published: 0 })
    expect(readFileSync(join(requireValue(run).reportPath, 'run.json'), 'utf8')).toContain(
      '发布失败',
    )
    expect(loadLibrary(dir).entries).toEqual([])
  })

  it('publishes when the optional index sync is not configured', async () => {
    const { service } = setup(
      () => asyncResult(() => completed(JSON.stringify({ candidates: [candidateJson()] }))),
      { omitSync: true },
    )
    await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    expect(service.status()).toMatchObject({ status: 'done', published: 1 })
  })

  it('ignores malformed published records from an earlier run', async () => {
    const { service, store } = setup(() =>
      asyncResult(() => completed(JSON.stringify({ candidates: [candidateJson()] }))),
    )
    store.save({
      runId: 'lrb-broken-json',
      project: 'p',
      status: 'done',
      stage: 'done',
      requestedBy: 'owner',
      source: 'test',
      pid: 1,
      batchLogJson: '[]',
      materials: 0,
      batches: 0,
      batchesDone: 0,
      candidates: 0,
      published: 0,
      drafts: 0,
      conflicts: 0,
      unresolved: 0,
      error: '',
      startedAt: '2026-11-15T00:00:00.000Z',
      finishedAt: '2026-11-15T00:10:00.000Z',
      reportPath: '',
      publishedJson: 'not-json',
    })
    await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    expect(service.status()).toMatchObject({ status: 'done', published: 1 })
  })

  it('skips incomplete published entries from an earlier run', async () => {
    const { service, store } = setup(() =>
      asyncResult(() => completed(JSON.stringify({ candidates: [candidateJson()] }))),
    )
    store.save({
      runId: 'lrb-broken-entries',
      project: 'p',
      status: 'done',
      stage: 'done',
      requestedBy: 'owner',
      source: 'test',
      pid: 1,
      batchLogJson: '[]',
      materials: 0,
      batches: 0,
      batchesDone: 0,
      candidates: 0,
      published: 0,
      drafts: 0,
      conflicts: 0,
      unresolved: 0,
      error: '',
      startedAt: '2026-11-15T00:00:00.000Z',
      finishedAt: '2026-11-15T00:10:00.000Z',
      reportPath: '',
      publishedJson: '[null,{"id":"x"},{"id":"a","sha256":"s","fingerprint":""}]',
    })
    await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    expect(service.status()).toMatchObject({ status: 'done', published: 1 })
  })
})

describe('library rebuild recovery', () => {
  it('publishes a verified draft alongside 64 existing entries', async () => {
    const { service, entryPath } = setup(() =>
      asyncResult(() => completed(JSON.stringify({ candidates: [candidateJson()] }))),
    )
    mkdirSync(entryPath, { recursive: true })
    for (let index = 0; index < 64; index += 1) {
      writeFileSync(
        join(entryPath, `rules.existing-${index}.md`),
        `<!-- library\n${JSON.stringify({
          id: `rules.existing-${index}`,
          title: `已有规则 ${index}`,
          status: 'draft',
          topics: ['order.existing'],
          summary: '已有规则',
          source: 'docs/order.md',
          updatedAt: '2026-11-10',
        })}\n-->\n\n已有规则正文\n`,
        'utf8',
      )
    }
    await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()

    const run = service.status()
    expect(run).toMatchObject({ status: 'done', published: 1 })
    expect(readdirSync(entryPath).filter((file) => file.endsWith('.md'))).toHaveLength(65)
  })

  it('marks the run failed when the library cannot be read', async () => {
    const { service, entryPath } = setup(() => asyncResult(() => completed('{"candidates":[]}')))
    mkdirSync(entryPath, { recursive: true })
    writeFileSync(join(entryPath, 'broken.md'), '<!-- library\n{broken}\n-->\n', 'utf8')

    const { runId } = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()

    const run = service.status(runId)
    expect(run).toMatchObject({ status: 'failed' })
    expect(run?.error).toContain('需求库')
  })

  it('skips an update when the file changed before the publish step', async () => {
    let editBeforePublish = false
    let rules = ['签收后不允许取消']
    const { service, entryPath } = setup(() =>
      asyncResult(() => {
        if (editBeforePublish) {
          const file = join(entryPath, 'rules.cancel-shipped-order.md')
          writeFileSync(file, `${readFileSync(file, 'utf8')}\n人工改动。\n`, 'utf8')
        }
        return completed(JSON.stringify({ candidates: [candidateJson({ rules })] }))
      }),
    )
    await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()

    editBeforePublish = true
    rules = ['新规则']
    const second = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()

    const run = service.status(second.runId)
    expect(run).toMatchObject({ status: 'done', published: 0 })
    expect(readFileSync(join(requireValue(run).reportPath, 'run.json'), 'utf8')).toContain(
      '跳过更新',
    )
  })

  it('records per-batch progress and candidate counts incrementally', async () => {
    const { service } = setup(() =>
      asyncResult(() => completed(JSON.stringify({ candidates: [candidateJson()] }))),
    )
    await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()

    const run = requireValue(service.status())
    const log = batchLogOf(run)
    expect(log).toHaveLength(1)
    expect(log[0]).toMatchObject({ index: 1, materials: 1, candidates: 1, status: 'ok' })
    expect(run.candidates).toBe(1)
  })

  it('marks a run left running by another host process as interrupted', () =>
    asyncResult(() => {
      const seeded: LibraryRebuildRun = {
        runId: 'lrb-old',
        project: 'p',
        status: 'running',
        stage: 'synthesize',
        requestedBy: 'owner',
        source: 'test',
        pid: 1,
        batchLogJson: '[]',
        materials: 1,
        batches: 1,
        batchesDone: 0,
        candidates: 0,
        published: 0,
        drafts: 0,
        conflicts: 0,
        unresolved: 0,
        error: '',
        startedAt: '2026-11-16T09:00:00.000Z',
        finishedAt: '',
        reportPath: '',
        publishedJson: '[]',
      }
      const { store } = setup(() => asyncResult(() => completed('{"candidates":[]}')), {
        seed: (seedStore) => {
          seedStore.save(seeded)
        },
      })

      expect(store.get('lrb-old')).toMatchObject({
        status: 'failed',
        error: '宿主重启导致运行中断',
        finishedAt: NOW,
      })
    }))

  it('constructs even when interrupted-run cleanup fails', () => {
    const dir = mkdtempSync(join(tmpdir(), 'forgeloop-rebuild-run-'))
    const config = resolveConfig(
      {
        project: 'p',
        projectPath: dir,
        recordsRoot: join(dir, 'records'),
        owner: 'owner',
        pollSeconds: 2,
      },
      dir,
    )
    const db = Database.open(join(projectDir(config), 'records.sqlite'))
    try {
      const service = new LibraryRebuildService({
        config,
        store: new ThrowingInterruptStore(db),
        runner: { run: () => asyncResult(() => completed('{"candidates":[]}')) },
        now: () => NOW,
      })
      expect(service.status()).toBeNull()
    } finally {
      db.close()
      rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
    }
  })
})

describe('library rebuild confirmation', () => {
  it('confirms every draft of a run with one owner action', async () => {
    const { dir, service } = setup(() =>
      asyncResult(() => completed(JSON.stringify({ candidates: [candidateJson()] }))),
    )
    const { runId } = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()

    const result = service.confirm(runId, 'owner-confirm:web-decision:s1')
    expect(result.confirmed).toEqual(['rules.cancel-shipped-order'])
    expect(result.skipped).toEqual([])

    const loaded = loadLibrary(dir)
    expect(loaded.entries[0]?.entry.status).toBe('confirmed')
    expect(loaded.entries[0]?.entry.source).toBe('owner-confirm:web-decision:s1')
    expect(loaded.entries[0]?.entry.updatedAt).toBe('2026-11-16')

    // 再点一次是幂等的：已确认条目不再计入“本次确认”。
    expect(service.confirm(runId, 'owner-confirm:web-decision:s1')).toMatchObject({
      confirmed: [],
    })
  })

  it('refuses to confirm a rebuild that is still running', async () => {
    let release: (() => void) | undefined
    const pending = new Promise<AgentRunResult>((resolve) => {
      release = () => {
        resolve(completed('{"candidates":[]}'))
      }
    })
    const { service } = setup(() => pending)
    const { runId } = await service.start({ by: 'owner', source: 'test' })

    expect(() => service.confirm(runId, 'owner-confirm:test')).toThrow('尚未完成')
    release?.()
    await service.whenIdle()
  })

  it('skips published ids that are missing, not drafts, or not rebuild drafts', () =>
    asyncResult(() => {
      const { service, store, entryPath } = setup(() =>
        asyncResult(() => completed('{"candidates":[]}')),
      )
      mkdirSync(entryPath, { recursive: true })
      writeFileSync(
        join(entryPath, 'manual.draft.md'),
        libraryHeader('manual.draft', 'draft', 'manual'),
        'utf8',
      )
      writeFileSync(
        join(entryPath, 'manual.superseded.md'),
        libraryHeader('manual.superseded', 'superseded', 'manual'),
        'utf8',
      )
      store.save(
        doneRun({
          publishedJson: JSON.stringify([
            { id: 'manual.draft', sha256: 'x', fingerprint: 'f' },
            { id: 'manual.superseded', sha256: 'x', fingerprint: 'f' },
            { id: 'missing.entry', sha256: 'x', fingerprint: 'f' },
          ]),
        }),
      )

      const result = service.confirm('lrb-manual', 'owner-confirm:test')
      expect(result.confirmed).toEqual([])
      expect(result.skipped.map((item) => item.reason).sort()).toEqual(
        ['不是重建草稿', '不是草稿', '条目不存在'].sort(),
      )
    }))

  it('returns no confirmation for an empty or malformed published list', () =>
    asyncResult(() => {
      const { service, store } = setup(() => asyncResult(() => completed('{"candidates":[]}')))
      store.save(doneRun({ runId: 'lrb-empty', publishedJson: '[]' }))
      expect(service.confirm('lrb-empty', 'owner-confirm:test')).toEqual({
        confirmed: [],
        skipped: [],
      })

      store.save(doneRun({ runId: 'lrb-bad', publishedJson: 'not-json' }))
      expect(service.confirm('lrb-bad', 'owner-confirm:test')).toEqual({
        confirmed: [],
        skipped: [],
      })

      expect(() => service.confirm('missing-run', 'owner-confirm:test')).toThrow('没有可确认')
    }))

  it('uses the latest done run when no run id is given and ignores non-array credits', () =>
    asyncResult(() => {
      const { service, store } = setup(() => asyncResult(() => completed('{"candidates":[]}')))
      expect(() => service.confirm(undefined, 'owner-confirm:test')).toThrow('没有可确认')

      store.save(doneRun({ runId: 'lrb-object', publishedJson: '{}' }))
      expect(service.confirm(undefined, 'owner-confirm:test')).toEqual({
        confirmed: [],
        skipped: [],
      })
    }))
})

it('finds both previous fingerprints from one run and leaves both unchanged on a second rebuild', async () => {
  const candidates = [
    candidateJson(),
    candidateJson({
      id: 'rules.deadline',
      title: '订单取消时限',
      summary: '签收之后不可取消',
      behavior: '已签收订单拒绝取消',
    }),
  ]
  const { service, entryPath } = setup(() =>
    asyncResult(() => completed(JSON.stringify({ candidates }))),
  )
  const request = { by: 'test', source: 'fixture' }
  const initial = await service.start(request)
  await service.whenIdle()
  expect(service.status(initial.runId)).toMatchObject({ status: 'done', published: 2 })
  const texts = () =>
    ['rules.cancel-shipped-order', 'rules.deadline'].map((id) =>
      readFileSync(join(entryPath, id + '.md'), 'utf8'),
    )
  const before = texts()
  const next = await service.start(request)
  await service.whenIdle()
  expect(service.status(next.runId)).toMatchObject({
    status: 'done',
    published: 0,
    conflicts: 0,
    unresolved: 0,
  })
  expect(texts()).toEqual(before)
})

it('drops ambiguous duplicate invalid candidates instead of guessing a repair index', async () => {
  const good = candidateJson({ id: 'rules.ready' })
  const bad = candidateJson({
    id: 'rules.duplicate',
    evidence: [
      {
        evidence_id: 'EV-67a46f1fd9b2',
        kind: 'doc',
        ref: 'docs/order.md',
        locator: '取消规则',
        time: '',
        digest: 'sha256:8968cc9af11d9faf9c5cff57239cb184',
        excerpt: '材料里不存在的摘录',
      },
    ],
  })
  const { service, calls, dir } = setup(() =>
    asyncResult(() => completed(JSON.stringify({ candidates: [good, bad, { ...bad }] }))),
  )
  const { runId } = await service.start({ by: 'operator', source: 'test' })
  await service.whenIdle()
  expect(calls).toHaveLength(1)
  expect(service.status(runId)).toMatchObject({ status: 'done', published: 1 })
  expect(loadLibrary(dir).entries.map((entry) => entry.entry.id)).toEqual(['rules.ready'])
})

it('refuses to invent a cached correction receipt after resuming a batch that still needs correction', async () => {
  const missing = candidateJson({ topics: undefined })
  const { service, store, calls, dir } = setup(() => asyncResult(() => failed('offline')))
  await service.start({ by: 'operator', source: 'test' })
  await service.whenIdle()
  const prompt = calls[0]?.prompt
  if (prompt === undefined) throw new Error('missing rebuild prompt')
  const key = createHash('sha256')
    .update(JSON.stringify([dir, prompt, 1]))
    .digest('hex')
  store.save({
    ...doneRun(),
    runId: 'lrb-cached',
    status: 'running',
    stage: 'synthesize',
    reportPath: '',
    batchesDone: 0,
    error: '',
    finishedAt: '',
  })
  store.saveCheckpoint(
    'p',
    'lrb-cached',
    JSON.stringify({
      completedEvidence: [],
      responses: { [key]: JSON.stringify({ candidates: [missing] }) },
      pending: '',
    }),
  )
  store.update('lrb-cached', { status: 'failed', error: 'interrupted' })
  calls.length = 0
  const next = await service.start({
    by: 'test',
    source: 'test',
    resumeFrom: 'lrb-cached',
  })
  await service.whenIdle()
  expect(calls).toEqual([])
  const row = requireValue(service.status(next.runId))
  expect(row.status).toBe('failed')
  const report = recordOf(
    JSON.parse(readFileSync(join(row.reportPath, 'run.json'), 'utf8')),
    'run report',
  )
  expect(String(report['errors'])).toContain('缺少可核验的补正回执')
})
