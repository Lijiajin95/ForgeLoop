import { readFileSync, writeFileSync, mkdirSync, renameSync, rmSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { asRecord } from '../domain/json.js'
import { FORGELOOP_LIBRARY_TAXONOMY } from '../domain/forgeloop-library-taxonomy.js'
import {
  parseTaxonomy,
  renderTaxonomy,
  TAXONOMY_PATH,
  type LibraryTaxonomy,
} from '../domain/library-taxonomy.js'

export function loadTaxonomy(projectPath: string): LibraryTaxonomy {
  const full = join(projectPath, TAXONOMY_PATH)
  if (existsSync(full)) return parseTaxonomy(readFileSync(full, 'utf8'))
  try {
    const manifest: unknown = JSON.parse(readFileSync(join(projectPath, 'package.json'), 'utf8'))
    if (asRecord(manifest)?.name === 'forgeloop-workspace') return FORGELOOP_LIBRARY_TAXONOMY
  } catch {
    return { nodes: [], assignments: [] }
  }
  return { nodes: [], assignments: [] }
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
