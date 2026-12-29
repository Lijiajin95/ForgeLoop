import { readFileSync, writeFileSync, mkdirSync, renameSync, rmSync, existsSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { projectDir, type ForgeLoopConfig } from '../config.js'
import { resolveProjectDoc } from './project-docs.js'
import { randomUUID } from 'node:crypto'
import { asRecord } from '../domain/json.js'
import { FORGELOOP_LIBRARY_TAXONOMY } from '../domain/forgeloop-library-taxonomy.js'
import { libraryTopicTerms, renderLibraryIndex, type LibraryEntry } from '../domain/library.js'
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

function appearsIn(text: string, terms: readonly string[], maxGap = 2): boolean {
  return terms.some((term) => {
    if (term.length < 2) return false
    if (text.includes(term.toLocaleLowerCase())) return true
    const pair = /^(\p{Script=Han}{2})(\p{Script=Han}{2})$/u.exec(term)
    return (
      pair !== null &&
      new RegExp(`${pair[1]}\\p{Script=Han}{1,${maxGap}}${pair[2]}`, 'u').test(text)
    )
  })
}

function matchPriority(
  entry: LibraryEntry,
  text: string,
  ids: Set<string>,
  labels: readonly string[],
): number {
  const title = entry.title.normalize('NFKC').toLowerCase()
  if (text === entry.id || text === title) return 0
  if (ids.has(entry.id) || (title !== entry.id && title.length >= 2 && text.includes(title)))
    return 1
  const terms = entry.topics.flatMap(libraryTopicTerms)
  if (terms.some((term) => ids.has(term))) return 2
  if (appearsIn(text, terms, 4)) return 3
  if (labels.some((label) => title.includes(label))) return 3
  if ((title.match(/\p{Script=Han}{4,}/gu) ?? []).some((phrase) => text.includes(phrase))) return 3
  return 4
}

export function applicableLibraryEntries(
  entries: readonly LibraryEntry[],
  taxonomy: LibraryTaxonomy,
  requirementText: string,
  hints: readonly { id: string; excerpt: string }[] = [],
): LibraryEntry[] {
  const active = entries.filter((entry) => entry.status !== 'superseded')
  if (active.length <= ANALYSIS_LIBRARY_BATCH) return active
  const text = requirementText.normalize('NFKC').trim().toLowerCase()
  const ids = new Set(text.match(/[a-z0-9]+(?:[._-]+[a-z0-9]+)*/gu))
  const labels = taxonomy.nodes
    .flatMap((node) => [node.name, ...node.aliases])
    .filter((term) => term.length >= 3 && text.includes(term))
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
  const matches = active
    .map((entry) => ({ entry, priority: matchPriority(entry, text, ids, labels) }))
    .filter(
      ({ entry, priority }) =>
        priority < 4 ||
        entry.always ||
        relevant.has(entry.id) ||
        (entry.status === 'confirmed' &&
          (!classified.has(entry.id) ||
            hints.some(
              (h) => h.id === entry.id && h.excerpt.length >= 2 && entry.body.includes(h.excerpt),
            ))),
    )
    .sort((a, b) => a.priority - b.priority)
  const confirmed = matches.filter((x) => x.entry.status === 'confirmed')
  const drafts = matches.filter((x) => x.entry.status === 'draft').slice(0, ANALYSIS_LIBRARY_BATCH)
  const selected = [...confirmed, ...drafts]
  if (selected.length > ANALYSIS_LIBRARY_BATCH)
    selected.sort(
      (a, b) => Number(b.entry.always || b.priority < 2) - Number(a.entry.always || a.priority < 2),
    )
  return selected.map((x) => x.entry)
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
