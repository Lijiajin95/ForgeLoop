import type { TaxonomyNode } from './library-taxonomy.js'
import type { RebuildCandidate, RebuildEntrySnapshot } from './library-rebuild.js'

export interface MaterialLike {
  readonly ref: string
  readonly locator: string
  readonly kind?: string
  readonly text: string
}

function normalize(value: string): string {
  return value.toLowerCase()
}

function orderedNodes(nodes: readonly TaxonomyNode[]): TaxonomyNode[] {
  return [...nodes].sort((left, right) => {
    const depth = (node: TaxonomyNode): number => (node.parent ? 1 : 0)
    return depth(right) - depth(left) || left.id.localeCompare(right.id)
  })
}

function tokensOf(node: TaxonomyNode): Array<{ token: string; score: number }> {
  return [
    { token: normalize(node.name), score: 2 },
    ...node.aliases.map((alias) => ({ token: normalize(alias), score: 1 })),
  ].filter((item) => Boolean(item.token))
}

export function domainOfMaterial(material: MaterialLike, nodes: readonly TaxonomyNode[]): string {
  const haystack = normalize(`${material.ref} ${material.locator} ${material.text.slice(0, 4000)}`)
  let best: { id: string; score: number; length: number; child: boolean } | undefined
  for (const node of orderedNodes(nodes)) {
    for (const { token, score } of tokensOf(node)) {
      if (!haystack.includes(token)) continue
      const candidate = { id: node.id, score, length: token.length, child: Boolean(node.parent) }
      const better =
        !best ||
        candidate.score > best.score ||
        (candidate.score === best.score &&
          (candidate.child !== best.child ? candidate.child : candidate.length > best.length))
      if (better) best = candidate
    }
  }
  return best?.id ?? ''
}

export function groupMaterialsByDomain<T extends MaterialLike>(
  materials: readonly T[],
  nodes: readonly TaxonomyNode[],
): {
  readonly groups: ReadonlyArray<{ readonly domainId: string; readonly materials: readonly T[] }>
  readonly unclassified: readonly T[]
} {
  const byDomain = new Map<string, T[]>()
  const unclassified: T[] = []
  for (const material of materials) {
    const domainId = domainOfMaterial(material, nodes)
    if (!domainId) {
      unclassified.push(material)
      continue
    }
    const list = byDomain.get(domainId) ?? []
    list.push(material)
    byDomain.set(domainId, list)
  }
  const groups = [...nodes]
    .map((node) => ({ domainId: node.id, materials: byDomain.get(node.id) ?? [] }))
    .filter((group) => group.materials.length > 0)
  return { groups, unclassified }
}

export function planDomainBatches<T extends MaterialLike>(
  materials: readonly T[],
  nodes: readonly TaxonomyNode[],
  limits: { readonly perBatch: number; readonly maxBatches: number },
): {
  readonly batches: ReadonlyArray<{ readonly domainId: string; readonly materials: readonly T[] }>
  readonly overBudget: Readonly<Record<string, number>>
  readonly insufficient: readonly string[]
} {
  const grouped = groupMaterialsByDomain(materials, nodes)
  const sequence = [
    ...(grouped.unclassified.length > 0 ? [{ domainId: '', materials: grouped.unclassified }] : []),
    ...grouped.groups,
  ]
  const batches: Array<{ domainId: string; materials: T[] }> = []
  const overflow = new Map<string, number>()
  const ordered = sequence.map(({ domainId, materials: items }) => ({
    domainId,
    items: [...items].sort((a, b) => Number(b.kind === 'source') - Number(a.kind === 'source')),
  }))
  const queue = ordered.flatMap(({ domainId, items }) =>
    items.map((item, index) => ({ domainId, item, index })),
  )
  queue.sort((a, b) => {
    const priority = (item: typeof a) =>
      item.domainId === '' && item.index === 0 ? 0 : item.item.kind === 'source' ? 1 : 2
    return priority(a) - priority(b) || a.index - b.index
  })
  const capacity = limits.perBatch * limits.maxBatches
  for (const { domainId, item } of queue.slice(0, capacity)) {
    let batch = batches.at(-1)
    if (!batch || batch.materials.length >= limits.perBatch) {
      batch = { domainId, materials: [] }
      batches.push(batch)
    }
    if (batch.domainId !== domainId) batch.domainId = 'mixed'
    batch.materials.push(item)
  }
  for (const { domainId } of queue.slice(capacity)) {
    const key = domainId || 'unclassified'
    overflow.set(key, (overflow.get(key) ?? 0) + 1)
  }
  const overBudget = Object.fromEntries(
    Array.from(overflow, ([key, count]) => [key, Math.ceil(count / limits.perBatch)]),
  )
  const covered = new Set(grouped.groups.map((group) => group.domainId))
  const insufficient = nodes.filter((node) => !covered.has(node.id)).map((node) => node.id)
  return { batches, overBudget, insufficient }
}

function normalizedTitle(value: string): string {
  return normalize(value).replace(/\s+/g, '')
}

function topicOverlap(left: readonly string[], right: readonly string[]): number {
  if (left.length === 0 || right.length === 0) return 0
  const rightSet = new Set(right.map(normalize))
  const shared = left.map(normalize).filter((topic) => rightSet.has(topic)).length
  return shared / Math.max(left.length, right.length)
}

export function compareToLibrary(
  candidate: RebuildCandidate,
  existing: readonly RebuildEntrySnapshot[],
): {
  readonly kind: 'new' | 'synonym' | 'supplement' | 'conflict'
  readonly matchedId: string
  readonly reason: string
} {
  let best: { entry: RebuildEntrySnapshot; overlap: number } | undefined
  for (const entry of existing) {
    if (entry.id === candidate.id) continue
    const overlap = topicOverlap(candidate.topics, entry.topics ?? [])
    if (!best || overlap > best.overlap) best = { entry, overlap }
  }
  if (!best || best.overlap === 0) {
    return { kind: 'new', matchedId: '', reason: '没有同主题条目' }
  }
  const entry = best.entry
  const sameTitle = normalizedTitle(entry.title ?? '') === normalizedTitle(candidate.title)
  const sameSummary = normalize(entry.summary ?? '') === normalize(candidate.summary)
  if (sameTitle) {
    return sameSummary
      ? { kind: 'synonym', matchedId: entry.id, reason: '标题与结论一致，可沿用已有条目' }
      : {
          kind: 'conflict',
          matchedId: entry.id,
          reason: '同主题同标题但结论不同，保留两边待核对',
        }
  }
  return {
    kind: 'supplement',
    matchedId: entry.id,
    reason: '同主题但标题不同，按补充条目处理',
  }
}
