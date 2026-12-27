import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { projectDir, resolveConfig, type RawConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { LibraryRebuildStore } from '../src/records/library-rebuild-store.js'
import { LibraryRebuildService } from '../src/runtime/library-rebuild.js'
import { collectRebuildMaterials } from '../src/runtime/library-extract.js'
import { loadLibrary } from '../src/runtime/library-docs.js'
import { loadTaxonomy } from '../src/runtime/library-taxonomy.js'
import type { AgentRunResult } from '../src/runtime/agent-runner.js'
import type { RebuildMaterial } from '../src/runtime/library-extract.js'
import { asyncResult } from './support/runtime.js'

const NOW = '2026-11-16T10:00:00.000Z'

function serviceFor(dir: string, runner: () => Promise<AgentRunResult>) {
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
  const service = new LibraryRebuildService({
    config,
    store: new LibraryRebuildStore(db),
    runner: { run: runner },
    load: loadLibrary,
    sync: () => undefined,
    now: () => NOW,
  })
  return { service, config }
}

function candidateFor(
  material: RebuildMaterial,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 'rules.cancel-order',
    title: '订单取消规则',
    topics: ['order.cancel'],
    summary: '订单在签收前可以取消。',
    scope: '订单履约',
    goal: '允许用户取消订单。',
    actors: ['下单用户'],
    trigger: '订单未签收。',
    behavior: '系统接受取消。',
    rules: ['签收后不可取消'],
    exceptions: ['已签收拒绝'],
    acceptance: ['用户看到已取消'],
    evidence: [
      {
        evidence_id: material.evidenceId,
        kind: material.kind,
        ref: material.ref,
        locator: material.locator,
        time: material.time,
        digest: material.digest,
        excerpt: '订单在签收前可以取消',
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

async function firstMaterial(dir: string): Promise<RebuildMaterial> {
  const materials = await collectRebuildMaterials(dir)
  const material = materials.materials[0]
  if (!material) throw new Error('no material collected')
  return material
}

describe('cross-project library rebuild', () => {
  it('keeps independent taxonomies and entries for a docs project and a source-only project', async () => {
    const docsDir = mkdtempSync(join(tmpdir(), 'forgeloop-docs-project-'))
    mkdirSync(join(docsDir, 'docs'), { recursive: true })
    writeFileSync(join(docsDir, 'docs/order.md'), '# 订单取消\n\n订单在签收前可以取消。\n', 'utf8')
    const sourceDir = mkdtempSync(join(tmpdir(), 'forgeloop-source-project-'))
    mkdirSync(join(sourceDir, 'src'), { recursive: true })
    writeFileSync(
      join(sourceDir, 'src/cancel.ts'),
      'export function cancelOrder() {\n  // 订单在签收前可以取消\n}\n',
      'utf8',
    )

    const docsMaterial = await firstMaterial(docsDir)
    const sourceMaterial = await firstMaterial(sourceDir)
    const { service: docsService, config: docsConfig } = serviceFor(docsDir, () =>
      asyncResult(() =>
        completed({
          taxonomy_nodes: [
            { id: 'orders', name: '订单', scope: '订单', parent: '', aliases: [] },
            { id: 'orders.cancel', name: '取消', scope: '取消', parent: 'orders', aliases: [] },
          ],
          candidates: [candidateFor(docsMaterial, { domain: 'orders.cancel', type: 'rule' })],
        }),
      ),
    )
    const { service: sourceService, config: sourceConfig } = serviceFor(sourceDir, () =>
      asyncResult(() =>
        completed({
          taxonomy_nodes: [
            { id: 'sales', name: '销售', scope: '销售流程', parent: '', aliases: [] },
            { id: 'sales.cancel', name: '取消', scope: '取消', parent: 'sales', aliases: [] },
          ],
          candidates: [candidateFor(sourceMaterial, { domain: 'sales.cancel', type: 'rule' })],
        }),
      ),
    )

    await docsService.start({ by: 'owner', source: 'test' })
    await docsService.whenIdle()
    await sourceService.start({ by: 'owner', source: 'test' })
    await sourceService.whenIdle()

    const docsLibrary = loadLibrary(docsDir)
    const sourceLibrary = loadLibrary(sourceDir)
    expect(docsLibrary.entries.map((item) => item.entry.id)).toEqual(['rules.cancel-order'])
    expect(sourceLibrary.entries.map((item) => item.entry.id)).toEqual(['rules.cancel-order'])
    expect(docsLibrary.entries[0]?.entry.body).toContain('订单在签收前可以取消')
    expect(sourceLibrary.entries[0]?.entry.body).toContain('src/cancel.ts')

    const docsTaxonomy = loadTaxonomy(docsConfig)
    const sourceTaxonomy = loadTaxonomy(sourceConfig)
    expect(docsTaxonomy.nodes.map((node) => node.id)).toEqual(['orders', 'orders.cancel'])
    expect(sourceTaxonomy.nodes.map((node) => node.id)).toEqual(['sales', 'sales.cancel'])
    expect(docsTaxonomy.assignments[0]?.domain).toBe('orders.cancel')
    expect(sourceTaxonomy.assignments[0]?.domain).toBe('sales.cancel')

    const renamed = readFileSync(
      join(projectDir(docsConfig), 'documents/docs/product/library-index.md'),
      'utf8',
    )
    writeFileSync(
      join(projectDir(docsConfig), 'documents/docs/product/library-index.md'),
      renamed.replace('"name": "取消"', '"name": "订单取消"'),
      'utf8',
    )
    const reloaded = loadTaxonomy(docsConfig)
    expect(reloaded.assignments[0]?.entryId).toBe('rules.cancel-order')
    expect(loadLibrary(docsDir).entries[0]?.entry.id).toBe('rules.cancel-order')
  })
})
