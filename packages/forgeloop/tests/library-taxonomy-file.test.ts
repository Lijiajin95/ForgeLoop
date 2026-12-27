import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseLibraryEntry } from '../src/domain/library.js'
import {
  applicableLibraryEntries,
  loadTaxonomy,
  saveTaxonomy,
} from '../src/runtime/library-taxonomy.js'

function project(): string {
  return mkdtempSync(join(tmpdir(), 'forgeloop-taxonomy-file-'))
}

describe('library taxonomy file handling', () => {
  it('returns an empty taxonomy when the project index does not exist', () => {
    const dir = project()
    expect(loadTaxonomy(dir)).toEqual({ nodes: [], assignments: [] })
  })

  it('writes atomically and keeps no temporary file behind', () => {
    const dir = project()
    saveTaxonomy(dir, {
      nodes: [{ id: 'orders', name: '订单', scope: '订单', parent: '', aliases: [] }],
      assignments: [],
    })
    expect(loadTaxonomy(dir).nodes.map((node) => node.id)).toEqual(['orders'])
    const leftovers = readdirSync(join(dir, 'docs/product')).filter((name) =>
      name.includes('.tmp-'),
    )
    expect(leftovers).toEqual([])
  })

  it('removes the temporary file and reports a failed rename', () => {
    const dir = project()
    const target = join(dir, 'docs/product/library-index.md')
    mkdirSync(target, { recursive: true })
    writeFileSync(join(target, 'occupied.txt'), 'x')
    expect(() => {
      saveTaxonomy(dir, { nodes: [], assignments: [] })
    }).toThrow('分类索引写入失败')
    const leftovers = readdirSync(join(dir, 'docs/product')).filter((name) =>
      name.includes('.tmp-'),
    )
    expect(leftovers).toEqual([])
  })
})

it.each<[string, string, string[]]>([
  [
    '历史对比',
    '历史数据对比',
    [
      'metrics.reliability',
      'rules.reliability-measurement-point',
      'rules.reliability-trend-append-only',
    ],
  ],
  [
    '部署门禁',
    '部署前门禁',
    [
      'rules.auto-deployment-prerequisites',
      'rules.data-scope-requires-restore-point',
      'rules.deployment-gate-before-apply',
      'rules.installable-delivery',
    ],
  ],
])('selects the same applicable rules for %s and %s', (short, long, expected) => {
  const dir = project()
  writeFileSync(join(dir, 'package.json'), '{"name":"forgeloop-workspace"}')
  const taxonomy = loadTaxonomy(dir)
  const entries = taxonomy.assignments.map(({ entryId }) =>
    parseLibraryEntry(
      `<!-- library\n${JSON.stringify({
        id: entryId,
        title: entryId,
        topics: [entryId],
        summary: entryId,
        updatedAt: '2026-12-26',
        status: entryId === 'metrics.reliability' ? 'draft' : 'confirmed',
        source: 'user:fixture',
      })}\n-->\nfixture`,
      '',
    ),
  )
  for (const term of [short, long]) {
    const selected = applicableLibraryEntries(entries, taxonomy, term)
    expect(selected.map(({ id }) => id).sort()).toEqual(expected)
    if (term === '历史数据对比')
      expect(selected.find((e) => e.id === 'metrics.reliability')?.status).toBe('draft')
  }
  const retired = entries.map((e) =>
    e.id === 'metrics.reliability' ? { ...e, status: 'superseded' as const } : e,
  )
  expect(
    applicableLibraryEntries(retired, taxonomy, '历史数据对比').map((e) => e.id),
  ).not.toContain('metrics.reliability')
})
