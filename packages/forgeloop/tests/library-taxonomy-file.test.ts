import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadTaxonomy, saveTaxonomy } from '../src/runtime/library-taxonomy.js'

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
