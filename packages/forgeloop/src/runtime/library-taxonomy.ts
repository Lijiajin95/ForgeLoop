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
const CATEGORY_MATCH = 5

function containsTerm(text: string, term: string): boolean {
  const key = term.normalize('NFKC').toLowerCase()
  if (key.length < 2) return false
  const joined = /[a-z0-9_-]{2}/u
  for (let i = text.indexOf(key); i >= 0; i = text.indexOf(key, i + 1)) {
    const end = i + key.length
    if (joined.test(text.charAt(i - 1) + text.charAt(i))) continue
    if (!joined.test(text.charAt(end - 1) + text.charAt(end))) return true
  }
  return false
}

function appearsIn(text: string, terms: readonly string[], maxGap = 2): boolean {
  return terms.some((term) => {
    if (containsTerm(text, term)) return true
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
  if (ids.has(entry.id) || (title !== entry.id && containsTerm(text, title))) return 1
  if ((title.match(/\p{Script=Han}{4,}/gu) ?? []).some((phrase) => text.includes(phrase))) return 2
  for (const [phrase] of title.matchAll(
    /[a-z][a-z0-9_-]*\s+\p{Script=Han}{2,}\s+[a-z][a-z0-9_-]*/gu,
  )) {
    if (containsTerm(text, phrase)) return 2
  }
  const terms = entry.topics.flatMap(libraryTopicTerms)
  if (terms.some((term) => ids.has(term))) return 3
  if (appearsIn(text, terms, 4)) return 4
  if (labels.some((label) => containsTerm(title, label))) return 4
  return CATEGORY_MATCH
}

function relatedTitle(title: string, text: string): boolean {
  for (const [phrase] of title.matchAll(/\p{Script=Han}{4,}/gu)) {
    for (let i = 0; i + 4 <= phrase.length; i++) {
      const first = phrase.slice(i, i + 2)
      if (!text.includes(first)) continue
      for (let j = i + 2; j <= i + 6 && j + 2 <= phrase.length; j++) {
        const second = phrase.slice(j, j + 2)
        if (first !== second && appearsIn(text, [first + second], 4)) return true
      }
    }
  }
  return false
}

function taggedDomains(text: string, taxonomy: LibraryTaxonomy): Set<string> {
  const tag = text
    .match(/^(?:\([^()]{2,24}\)|【[^【】]{2,24}】|\[[^[\]]{2,24}\])/u)?.[0]
    .slice(1, -1)
  const nodes = taxonomy.nodes.filter((node) =>
    node.name
      .toLowerCase()
      .split('与')
      .some((part) => part === tag),
  )
  return nodes.length === 1 && nodes[0] ? domainDescendants(taxonomy, nodes[0].id) : new Set()
}

function summaryMatches(entries: readonly LibraryEntry[], text: string): LibraryEntry[] {
  const terms = new Set(Array.from(text.matchAll(/(?=(\p{Script=Han}{2}))/gu), (match) => match[1]))
  const frequency = new Map<string, number>()
  const matches = entries.map((entry) => {
    const found = new Set<string>()
    for (let i = 0; i + 1 < entry.summary.length; i++) {
      const pair = entry.summary.slice(i, i + 2)
      if (!terms.has(pair)) continue
      found.add(pair)
      i++
    }
    for (const pair of found) frequency.set(pair, (frequency.get(pair) ?? 0) + 1)
    return { entry, found }
  })
  return matches
    .filter(({ found }) => found.size >= 3)
    .map(({ entry, found }) => ({
      entry,
      score: [...found].reduce((sum, pair) => sum + 1 / Number(frequency.get(pair)), 0),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .map((x) => x.entry)
}

function domainEntries(taxonomy: LibraryTaxonomy, domains: Set<string>): Set<string> {
  return new Set(
    taxonomy.assignments
      .filter((item) => domains.has(item.domain) || item.crossRefs.some((ref) => domains.has(ref)))
      .map((item) => item.entryId),
  )
}

function confirmedFallback(
  text: string,
  taxonomy: LibraryTaxonomy,
  active: readonly LibraryEntry[],
  selected: readonly LibraryEntry[],
): LibraryEntry[] {
  const chosen = new Set(selected.map((item) => item.id))
  const pool = active.filter((item) => item.status === 'confirmed' && !chosen.has(item.id))
  const domains = taggedDomains(text, taxonomy)
  const tagged = domainEntries(taxonomy, domains)
  const category = pool.filter((item) => tagged.has(item.id))
  const summary = summaryMatches(
    pool.filter((item) => !tagged.has(item.id)),
    text,
  )
  return [...category, ...summary]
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
  const ids = new Set(text.match(/[a-z0-9_-]+(?:\.+[a-z0-9_-]+)*/gu))
  const labels = taxonomy.nodes
    .flatMap((node) => [node.name, ...node.aliases])
    .filter((term) => term.length >= 3 && containsTerm(text, term))
  const scopes = new Set(
    taxonomy.nodes
      .filter((node) => appearsIn(text, [node.name, node.id, ...node.aliases]))
      .flatMap((node) => [...domainDescendants(taxonomy, node.id)]),
  )
  const relevant = domainEntries(taxonomy, scopes)
  const classified = new Set(taxonomy.assignments.map(({ entryId }) => entryId))
  const matches = active
    .map((entry) => ({ entry, priority: matchPriority(entry, text, ids, labels) }))
    .filter(
      ({ entry, priority }) =>
        priority < CATEGORY_MATCH ||
        entry.always ||
        relevant.has(entry.id) ||
        (entry.status === 'confirmed' &&
          (!classified.has(entry.id) ||
            relatedTitle(entry.title, text) ||
            hints.some(
              (h) => h.id === entry.id && h.excerpt.length >= 2 && entry.body.includes(h.excerpt),
            ))),
    )
    .sort((a, b) => a.priority - b.priority)
  const confirmed = matches.filter((x) => x.entry.status === 'confirmed')
  const drafts = matches.filter((x) => x.entry.status === 'draft')
  if (drafts.length > ANALYSIS_LIBRARY_BATCH) {
    const primary = new Set(
      taxonomy.assignments.filter((item) => scopes.has(item.domain)).map((item) => item.entryId),
    )
    const preferred = new Set(
      summaryMatches(
        drafts.map((x) => x.entry),
        text,
      ),
    )
    drafts.sort(
      (a, b) =>
        a.priority - b.priority ||
        Number(preferred.has(b.entry)) - Number(preferred.has(a.entry)) ||
        Number(primary.has(b.entry.id)) - Number(primary.has(a.entry.id)),
    )
  }
  const selected = [...confirmed, ...drafts.slice(0, ANALYSIS_LIBRARY_BATCH)]
  if (selected.length > ANALYSIS_LIBRARY_BATCH)
    selected.sort(
      (a, b) =>
        Number(b.entry.always || b.priority <= 2) - Number(a.entry.always || a.priority <= 2),
    )
  const result = selected.map((x) => x.entry)
  if (!matches.some((item) => item.priority < CATEGORY_MATCH))
    result.push(...confirmedFallback(text, taxonomy, active, result))
  return result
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
