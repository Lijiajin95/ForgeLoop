import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { projectDir, resolveConfig, type RawConfig } from '../src/config.js'
import { validateTaxonomy } from '../src/domain/library-taxonomy.js'
import { Database } from '../src/records/db.js'
import { LibraryRebuildStore } from '../src/records/library-rebuild-store.js'
import { LibraryRebuildService } from '../src/runtime/library-rebuild.js'
import { loadLibrary } from '../src/runtime/library-docs.js'
import { loadTaxonomy, saveTaxonomy } from '../src/runtime/library-taxonomy.js'
import type { AgentRunResult } from '../src/runtime/agent-runner.js'
import { requireValue } from './support/runtime.js'
import { asyncResult } from './support/runtime.js'
import {
  arrayFieldOf,
  fieldOf,
  parseJsonRecord,
  recordOf,
  stringFieldOf,
} from './support/runtime.js'

const NOW = '2026-11-16T10:00:00.000Z'

function candidate(overrides: Record<string, unknown> = {}): Record<string, unknown> {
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
    domain: 'orders.cancel',
    type: 'rule',
    cross_refs: ['orders'],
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

function completed(payload: unknown): AgentRunResult {
  return {
    status: 'completed',
    text: JSON.stringify(payload),
    sessionId: 'session',
    reason: '',
    transcriptPath: '',
    durationMs: 0,
    toolCalls: [],
  }
}

function setup(runner: () => AgentRunResult) {
  const dir = mkdtempSync(join(tmpdir(), 'forgeloop-taxonomy-run-'))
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
  return {
    dir,
    service,
    config,
    index: join(projectDir(config), 'documents/docs/product/library-index.md'),
  }
}

const TAXONOMY_NODES = [
  { id: 'orders', name: '订单', scope: '订单查询与取消', parent: '', aliases: ['order'] },
  { id: 'orders.cancel', name: '取消', scope: '取消与退款', parent: 'orders', aliases: [] },
]

describe('rebuild taxonomy integration', () => {
  it('loads the built-in Chinese hierarchy for the ForgeLoop project without an index file', () => {
    const { dir } = setup(() => completed({ candidates: [] }))
    writeFileSync(join(dir, 'package.json'), '{"name":"forgeloop-workspace"}')

    const taxonomy = loadTaxonomy(dir)
    expect(() => {
      validateTaxonomy(taxonomy)
    }).not.toThrow()
    expect(taxonomy.nodes).toContainEqual(
      expect.objectContaining({ id: 'engineering', name: '研发与推进', parent: '' }),
    )
    expect(taxonomy.nodes).toContainEqual(
      expect.objectContaining({ id: 'admission', name: '系统准入', parent: 'engineering' }),
    )
    expect(taxonomy.assignments).toHaveLength(92)
    expect(taxonomy.assignments).toContainEqual(
      expect.objectContaining({
        entryId: 'rules.admission-analysis-ready',
        domain: 'admission',
      }),
    )
  })

  it('keeps explicit project indexes authoritative and leaves unrelated projects unclassified', () => {
    const { dir } = setup(() => completed({ candidates: [] }))
    writeFileSync(join(dir, 'package.json'), '{"name":"inventory-app"}')
    expect(loadTaxonomy(dir)).toEqual({ nodes: [], assignments: [] })

    writeFileSync(join(dir, 'package.json'), '{"name":"forgeloop-workspace"}')
    const override = { nodes: TAXONOMY_NODES, assignments: [] }
    saveTaxonomy(dir, override)
    expect(loadTaxonomy(dir)).toEqual(override)
  })

  it('reads legacy indexes without modifying them and prefers each project’s stored taxonomy', () => {
    const { dir, config, index } = setup(() => completed({ candidates: [] }))
    const original = { nodes: TAXONOMY_NODES, assignments: [] }
    const revised = { nodes: TAXONOMY_NODES.slice(0, 1), assignments: [] }
    saveTaxonomy(dir, original)
    expect(loadTaxonomy(config)).toEqual(original)
    saveTaxonomy(config, revised)
    expect(existsSync(index)).toBe(true)
    expect(loadTaxonomy(config)).toEqual(revised)
    expect(loadTaxonomy({ ...config, project: 'other' })).toEqual(original)
    expect(loadTaxonomy(dir)).toEqual(original)
    writeFileSync(index, 'broken taxonomy')
    expect(() => loadTaxonomy(config)).toThrow()
  })

  it('keeps corrupt stored classifications available for recovery when rebuilding', async () => {
    const { config, service, index } = setup(() =>
      completed({ taxonomy_nodes: TAXONOMY_NODES, candidates: [candidate()] }),
    )
    saveTaxonomy(config, { nodes: TAXONOMY_NODES, assignments: [] })
    writeFileSync(index, 'corrupt taxonomy')
    const { runId } = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    expect(readFileSync(index, 'utf8')).toBe('corrupt taxonomy')
    expect(
      readFileSync(join(requireValue(service.status(runId)).reportPath, 'report.md'), 'utf8'),
    ).toContain('分类索引读取失败')
  })

  it('blocks a redirected records subtree without writing into the project', () => {
    const { dir, config } = setup(() => completed({ candidates: [] }))
    symlinkSync(dir, join(projectDir(config), 'documents'), 'junction')
    expect(() => saveTaxonomy(config, { nodes: TAXONOMY_NODES, assignments: [] })).toThrow()
    expect(existsSync(join(dir, 'docs/product/library-index.md'))).toBe(false)
    saveTaxonomy(dir, { nodes: TAXONOMY_NODES, assignments: [] })
    expect(() => loadTaxonomy(config)).toThrow()
  })

  it('writes the taxonomy and assignment to project records on the first run', async () => {
    const { dir, service, config, index } = setup(() =>
      completed({ taxonomy_nodes: TAXONOMY_NODES, candidates: [candidate()] }),
    )
    const { runId } = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    expect(service.status(runId)).toMatchObject({ status: 'done', published: 1 })
    expect(existsSync(join(dir, 'docs/product/library-index.md'))).toBe(false)
    expect(existsSync(index)).toBe(true)
    const taxonomy = loadTaxonomy(config)
    expect(taxonomy.nodes.map((node) => node.id)).toEqual(['orders', 'orders.cancel'])
    expect(taxonomy.assignments).toEqual([
      {
        entryId: 'rules.cancel-shipped-order',
        domain: 'orders.cancel',
        type: 'rule',
        crossRefs: ['orders'],
      },
    ])
  })

  it('keeps the assignment when a domain display name is renamed', async () => {
    const {
      config,
      service,
      index: path,
    } = setup(() => completed({ taxonomy_nodes: TAXONOMY_NODES, candidates: [candidate()] }))
    await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    writeFileSync(
      path,
      readFileSync(path, 'utf8').replace('"name": "取消"', '"name": "订单取消"'),
      'utf8',
    )
    const taxonomy = loadTaxonomy(config)
    expect(taxonomy.nodes.find((node) => node.id === 'orders.cancel')?.name).toBe('订单取消')
    expect(taxonomy.assignments[0]?.domain).toBe('orders.cancel')
  })

  it('reuses existing nodes and stays idempotent on rerun', async () => {
    const { service, index } = setup(() =>
      completed({ taxonomy_nodes: TAXONOMY_NODES, candidates: [candidate()] }),
    )
    const first = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    expect(service.status(first.runId)).toMatchObject({ published: 1 })
    const before = readFileSync(index, 'utf8')
    const second = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    expect(service.status(second.runId)).toMatchObject({ published: 0 })
    expect(readFileSync(index, 'utf8')).toBe(before)
  })

  it('rejects an unknown domain and reports the candidate', async () => {
    const { service } = setup(() =>
      completed({
        taxonomy_nodes: TAXONOMY_NODES,
        candidates: [candidate({ domain: 'missing.domain' })],
      }),
    )
    const { runId } = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    const run = service.status(runId)
    expect(run).toMatchObject({ status: 'failed', published: 0 })
    expect(run?.error).toContain('missing.domain')
    expect(run?.error).toContain('分类目录')
    const detail = parseJsonRecord(
      readFileSync(join(requireValue(run).reportPath, 'run.json'), 'utf8'),
    )
    expect(detail).toMatchObject({
      completedEvidence: [],
      remainingMaterials: 1,
      remainingEvidence: ['EV-67a46f1fd9b2'],
    })
    const invalidCandidate = requireValue(arrayFieldOf(detail, 'invalidCandidates')[0])
    expect(arrayFieldOf(invalidCandidate, 'reasons').join('；')).toContain('分类目录')
  })

  it.each(['read', 'write'])(
    'retains the publication receipt after a taxonomy %s failure',
    async (boundary) => {
      let target = ''
      const blockIndex = () => {
        mkdirSync(target, { recursive: true })
        writeFileSync(join(target, 'keep'), 'original')
      }
      const { service, index } = setup(() => {
        if (boundary === 'write') blockIndex()
        return completed({ taxonomy_nodes: TAXONOMY_NODES, candidates: [candidate()] })
      })
      target = index
      if (boundary === 'read') blockIndex()
      const { runId } = await service.start({ by: 'owner', source: 'test' })
      await service.whenIdle()
      const run = requireValue(service.status(runId))
      expect(run).toMatchObject({ status: 'failed', published: 1 })
      expect(run.error).toContain('分类索引')
      const report = parseJsonRecord(readFileSync(join(run.reportPath, 'run.json'), 'utf8'))
      expect(report).toMatchObject({
        processedMaterials: 0,
        remainingMaterials: 1,
        published: [{ id: 'rules.cancel-shipped-order' }],
      })
      expect(readFileSync(join(index, 'keep'), 'utf8')).toBe('original')
    },
  )

  it('reports per-domain batches and domains without matched materials', async () => {
    const { service } = setup(() =>
      completed({
        taxonomy_nodes: [
          ...TAXONOMY_NODES,
          { id: 'payments', name: '支付', scope: '支付与退款', parent: '', aliases: [] },
        ],
        candidates: [candidate()],
      }),
    )
    const { runId } = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    const run = service.status(runId)
    const detail = parseJsonRecord(
      readFileSync(join(requireValue(run).reportPath, 'run.json'), 'utf8'),
    )
    const domains = recordOf(fieldOf(detail, 'domains'))
    const materials = arrayFieldOf(domains, 'materials')
    expect(materials.map((item) => stringFieldOf(item, 'domainId'))).toContain('orders.cancel')
    expect(arrayFieldOf(domains, 'insufficient')).toContain('payments')
    expect(arrayFieldOf(detail, 'unclassifiedEntries')).toEqual([])
  })
})
