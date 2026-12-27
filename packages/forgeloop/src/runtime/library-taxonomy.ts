import { readFileSync, writeFileSync, mkdirSync, renameSync, rmSync, existsSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { projectDir, type ForgeLoopConfig } from '../config.js'
import { resolveProjectDoc } from './project-docs.js'
import { randomUUID } from 'node:crypto'
import { asRecord } from '../domain/json.js'
import { FORGELOOP_LIBRARY_TAXONOMY } from '../domain/forgeloop-library-taxonomy.js'
import { renderLibraryIndex, type LibraryEntry } from '../domain/library.js'
import {
  parseTaxonomy,
  renderTaxonomy,
  TAXONOMY_PATH,
  type LibraryTaxonomy,
} from '../domain/library-taxonomy.js'

function storedTaxonomyPath(config: ForgeLoopConfig): string {
  const full = join(projectDir(config), 'documents', TAXONOMY_PATH)
  const path = relative(config.recordsRoot, full).replaceAll('\\', '/')
  const target = resolveProjectDoc(config.recordsRoot, path)
  if (!target.ok || target.relative !== path) throw new Error('分类索引路径无效')
  return target.path
}

export function loadTaxonomy(source: ForgeLoopConfig | string): LibraryTaxonomy {
  if (typeof source !== 'string' && existsSync(source.recordsRoot)) {
    const stored = storedTaxonomyPath(source)
    if (existsSync(stored)) return parseTaxonomy(readFileSync(stored, 'utf8'))
  }
  const projectPath = typeof source === 'string' ? source : source.projectPath
  if (existsSync(join(projectPath, TAXONOMY_PATH))) {
    const target = resolveProjectDoc(projectPath, TAXONOMY_PATH)
    if (!target.ok) throw new Error(target.reason)
    return parseTaxonomy(readFileSync(target.path, 'utf8'))
  }
  try {
    const manifest: unknown = JSON.parse(readFileSync(join(projectPath, 'package.json'), 'utf8'))
    if (asRecord(manifest)?.['name'] === 'forgeloop-workspace') return FORGELOOP_LIBRARY_TAXONOMY
  } catch {
    return { nodes: [], assignments: [] }
  }
  return { nodes: [], assignments: [] }
}

export function saveTaxonomy(
  destination: ForgeLoopConfig | string,
  taxonomy: LibraryTaxonomy,
): void {
  if (typeof destination !== 'string') mkdirSync(destination.recordsRoot, { recursive: true })
  const full =
    typeof destination === 'string'
      ? join(destination, TAXONOMY_PATH)
      : storedTaxonomyPath(destination)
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

export function domainDescendants(taxonomy: LibraryTaxonomy, id: string): Set<string> {
  const found = new Set([id])
  let size = 0
  while (size !== found.size) {
    size = found.size
    for (const node of taxonomy.nodes) if (found.has(node.parent)) found.add(node.id)
  }
  return found
}

const ANALYSIS_LIBRARY_BATCH = 16

function searchText(value: string): string {
  return value
    .toLocaleLowerCase()
    .replaceAll('历史数据对比', '历史对比')
    .replaceAll('部署前门禁', '部署门禁')
}

function appearsIn(text: string, terms: readonly string[]): boolean {
  return terms.some((term) => {
    if (term.length < 2) return false
    const normalized = searchText(term)
    if (text.includes(normalized)) return true
    const pair = /^(\p{Script=Han}{2})(\p{Script=Han}{2})$/u.exec(normalized)
    return pair !== null && new RegExp(`${pair[1]}\\p{Script=Han}{1,2}${pair[2]}`, 'u').test(text)
  })
}

export function applicableLibraryEntries(
  entries: readonly LibraryEntry[],
  taxonomy: LibraryTaxonomy,
  requirementText: string,
): LibraryEntry[] {
  const active = entries.filter((entry) => entry.status !== 'superseded')
  if (active.length <= ANALYSIS_LIBRARY_BATCH) return active
  const text = searchText(requirementText)
  const scopes = new Set(
    taxonomy.nodes
      .filter((node) => appearsIn(text, [node.name, node.id, ...node.aliases]))
      .flatMap((node) => [...domainDescendants(taxonomy, node.id)]),
  )
  const relevant = new Set(
    taxonomy.assignments
      .filter((assignment) => scopes.has(assignment.domain))
      .flatMap((assignment) => [assignment.entryId, ...assignment.crossRefs]),
  )
  const classified = new Set(taxonomy.assignments.map(({ entryId }) => entryId))
  const matches = active.filter(
    (entry) =>
      entry.always ||
      (entry.status === 'confirmed' && !classified.has(entry.id)) ||
      relevant.has(entry.id) ||
      appearsIn(text, [entry.id, entry.title, ...entry.topics]) ||
      (entry.title.match(/\p{Script=Han}{4,}/gu) ?? []).some((phrase) =>
        text.includes(searchText(phrase)),
      ),
  )
  return [
    ...matches.filter((entry) => entry.status === 'confirmed'),
    ...matches.filter((entry) => entry.status === 'draft').slice(0, ANALYSIS_LIBRARY_BATCH),
  ]
}

export function renderAnalysisLibraryBatches(entries: readonly LibraryEntry[]): string {
  if (entries.length <= ANALYSIS_LIBRARY_BATCH) return renderLibraryIndex(entries)
  const rest = entries.slice(ANALYSIS_LIBRARY_BATCH)
  const batches: string[] = []
  for (let start = 0; start < rest.length; start += ANALYSIS_LIBRARY_BATCH) {
    batches.push(
      rest
        .slice(start, start + ANALYSIS_LIBRARY_BATCH)
        .map((entry) => entry.id)
        .join('、'),
    )
  }
  return [
    renderLibraryIndex(entries.slice(0, ANALYSIS_LIBRARY_BATCH)),
    '后续批次同样属于本次范围。逐批按 ID 读取，再提交覆盖所有批次的 library_review。',
    ...batches.map((batch, index) => `第 ${index + 2} 批：${batch}`),
  ].join('\n')
}
