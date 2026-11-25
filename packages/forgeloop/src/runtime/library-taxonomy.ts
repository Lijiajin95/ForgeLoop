import { readFileSync, writeFileSync, mkdirSync, renameSync, rmSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  parseTaxonomy,
  renderTaxonomy,
  TAXONOMY_PATH,
  type LibraryTaxonomy,
} from '../domain/library-taxonomy.js'

export function loadTaxonomy(projectPath: string): LibraryTaxonomy {
  const full = join(projectPath, TAXONOMY_PATH)
  if (!existsSync(full)) return { nodes: [], assignments: [] }
  return parseTaxonomy(readFileSync(full, 'utf8'))
}

export function saveTaxonomy(projectPath: string, taxonomy: LibraryTaxonomy): void {
  const full = join(projectPath, TAXONOMY_PATH)
  mkdirSync(dirname(full), { recursive: true })
  const temporary = `${full}.tmp-${randomUUID()}`
  writeFileSync(temporary, renderTaxonomy(taxonomy), 'utf8')
  try {
    renameSync(temporary, full)
  } catch {
    rmSync(temporary, { force: true })
    throw new Error('分类索引写入失败')
  }
}
