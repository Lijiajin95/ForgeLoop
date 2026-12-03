import { asRecord } from './json.js'

export const TAXONOMY_PATH = 'docs/product/library-index.md'
export const TAXONOMY_HEADER = '<!-- library-taxonomy'
export const TAXONOMY_VERSION = 1

export type KnowledgeType =
  'goal' | 'rule' | 'constraint' | 'decision' | 'glossary' | 'data' | 'metric'

export const KNOWLEDGE_TYPES: readonly KnowledgeType[] = [
  'goal',
  'rule',
  'constraint',
  'decision',
  'glossary',
  'data',
  'metric',
]

export const KNOWLEDGE_TYPE_LABELS: Readonly<Record<KnowledgeType, string>> = {
  goal: '目标',
  rule: '行为规则',
  constraint: '约束',
  decision: '决策',
  glossary: '术语与数据口径',
  data: '数据要求',
  metric: '指标口径',
}

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/

export interface TaxonomyNode {
  readonly id: string
  readonly name: string
  readonly scope: string
  readonly parent: string
  readonly aliases: readonly string[]
}

export interface TaxonomyAssignment {
  readonly entryId: string
  readonly domain: string
  readonly type: KnowledgeType
  readonly crossRefs: readonly string[]
}

export interface LibraryTaxonomy {
  readonly nodes: readonly TaxonomyNode[]
  readonly assignments: readonly TaxonomyAssignment[]
}

export class TaxonomyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TaxonomyError'
  }
}

function text(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new TaxonomyError(`分类索引 ${field} 必须是非空字符串`)
  }
  const trimmed = value.trim()
  if (trimmed.length > max) throw new TaxonomyError(`分类索引 ${field} 超过 ${max} 个字符`)
  return trimmed
}

function stringList(value: unknown, field: string): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw new TaxonomyError(`分类索引 ${field} 必须是字符串数组`)
  return value.map((item, index) => text(item, `${field}[${index}]`, 64))
}

export function parseTaxonomyNodeList(value: unknown): TaxonomyNode[] {
  if (!Array.isArray(value)) throw new TaxonomyError('分类索引节点必须是数组')
  return value.map(nodeOf)
}

function nodeOf(value: unknown, index: number): TaxonomyNode {
  const record = asRecord(value)
  if (!record) throw new TaxonomyError(`分类索引 nodes[${index}] 必须是对象`)
  const id = text(record['id'], `nodes[${index}].id`, 64)
  if (!ID_PATTERN.test(id)) throw new TaxonomyError(`分类索引节点 id 不合法：${id}`)
  return {
    id,
    name: text(record['name'], `nodes[${index}].name`, 80),
    scope: typeof record['scope'] === 'string' ? record['scope'].trim().slice(0, 200) : '',
    parent: typeof record['parent'] === 'string' ? record['parent'].trim() : '',
    aliases: stringList(record['aliases'], `nodes[${index}].aliases`),
  }
}

function assignmentOf(value: unknown, index: number): TaxonomyAssignment {
  const record = asRecord(value)
  if (!record) throw new TaxonomyError(`分类索引 assignments[${index}] 必须是对象`)
  const entryId = text(
    record['entry_id'] ?? record['entryId'],
    `assignments[${index}].entry_id`,
    64,
  )
  if (!ID_PATTERN.test(entryId)) throw new TaxonomyError(`分类索引条目 id 不合法：${entryId}`)
  const domain = text(record['domain'], `assignments[${index}].domain`, 64)
  const type = KNOWLEDGE_TYPES.find((candidate) => candidate === record['type'])
  if (!type) {
    throw new TaxonomyError(
      `分类索引 assignments[${index}].type 只能是 ${KNOWLEDGE_TYPES.join('、')}`,
    )
  }
  return {
    entryId,
    domain,
    type,
    crossRefs: stringList(
      record['cross_refs'] ?? record['crossRefs'],
      `assignments[${index}].cross_refs`,
    ),
  }
}

export function validateTaxonomy(taxonomy: LibraryTaxonomy): void {
  const nodeById = nodeIndex(taxonomy.nodes)
  validateNodes(taxonomy.nodes, nodeById)
  validateAssignments(taxonomy.assignments, nodeById)
}

function nodeIndex(nodes: readonly TaxonomyNode[]): Map<string, TaxonomyNode> {
  const byId = new Map<string, TaxonomyNode>()
  for (const node of nodes) {
    if (byId.has(node.id)) throw new TaxonomyError(`分类索引节点 id 重复：${node.id}`)
    byId.set(node.id, node)
  }
  return byId
}

function validateNodes(
  nodes: readonly TaxonomyNode[],
  nodeById: ReadonlyMap<string, TaxonomyNode>,
): void {
  const aliasOwner = new Map<string, string>()
  for (const node of nodes) {
    if (node.parent) {
      const parent = nodeById.get(node.parent)
      if (!parent) throw new TaxonomyError(`分类索引节点 ${node.id} 的上级不存在：${node.parent}`)
      if (parent.parent) {
        throw new TaxonomyError('分类索引只允许项目 → 业务域 → 子主题两级，不能继续嵌套')
      }
    }
    for (const alias of node.aliases) {
      if (nodeById.has(alias)) throw new TaxonomyError(`分类索引别名与节点 id 冲突：${alias}`)
      const owner = aliasOwner.get(alias)
      if (owner !== undefined && owner !== '' && owner !== node.id) {
        throw new TaxonomyError(`分类索引别名 ${alias} 被多个节点使用`)
      }
      aliasOwner.set(alias, node.id)
    }
  }
}

function validateAssignments(
  assignments: readonly TaxonomyAssignment[],
  nodeById: ReadonlyMap<string, TaxonomyNode>,
): void {
  const seen = new Set<string>()
  for (const assignment of assignments) {
    if (seen.has(assignment.entryId)) {
      throw new TaxonomyError(`分类索引条目 ${assignment.entryId} 有多个主要归属`)
    }
    seen.add(assignment.entryId)
    if (!nodeById.has(assignment.domain)) {
      throw new TaxonomyError(
        `分类索引条目 ${assignment.entryId} 的业务域不存在：${assignment.domain}`,
      )
    }
    if (!KNOWLEDGE_TYPES.includes(assignment.type)) {
      throw new TaxonomyError(`分类索引条目 ${assignment.entryId} 的知识类型不合法`)
    }
    for (const ref of assignment.crossRefs) {
      if (!nodeById.has(ref)) {
        throw new TaxonomyError(`分类索引条目 ${assignment.entryId} 的跨域引用不存在：${ref}`)
      }
    }
  }
}

export function parseTaxonomy(source: string): LibraryTaxonomy {
  const match = /^<!--\s*library-taxonomy\s*\r?\n([\s\S]*?)\r?\n-->/.exec(source.trimStart())
  const header = match?.[1]
  if (header === undefined || header === '') {
    throw new TaxonomyError('分类索引缺少 library-taxonomy JSON 头')
  }
  let payload: unknown
  try {
    payload = JSON.parse(header)
  } catch {
    throw new TaxonomyError('分类索引头不是合法 JSON')
  }
  const record = asRecord(payload)
  if (!record) throw new TaxonomyError('分类索引头必须是 JSON 对象')
  for (const key of Object.keys(record)) {
    if (key !== 'version' && key !== 'nodes' && key !== 'assignments') {
      throw new TaxonomyError(`分类索引头包含未知字段：${key}`)
    }
  }
  if (!Array.isArray(record['nodes'])) throw new TaxonomyError('分类索引 nodes 必须是数组')
  if (!Array.isArray(record['assignments'])) {
    throw new TaxonomyError('分类索引 assignments 必须是数组')
  }
  const taxonomy: LibraryTaxonomy = {
    nodes: record['nodes'].map(nodeOf),
    assignments: record['assignments'].map(assignmentOf),
  }
  validateTaxonomy(taxonomy)
  return taxonomy
}

export function renderTaxonomy(taxonomy: LibraryTaxonomy): string {
  validateTaxonomy(taxonomy)
  const nodes = [...taxonomy.nodes].sort((left, right) => left.id.localeCompare(right.id))
  const assignments = [...taxonomy.assignments].sort((left, right) =>
    left.entryId.localeCompare(right.entryId),
  )
  const header = JSON.stringify(
    {
      version: TAXONOMY_VERSION,
      nodes: nodes.map((node) => ({
        id: node.id,
        name: node.name,
        scope: node.scope,
        parent: node.parent,
        aliases: node.aliases,
      })),
      assignments: assignments.map((item) => ({
        entry_id: item.entryId,
        domain: item.domain,
        type: item.type,
        cross_refs: item.crossRefs,
      })),
    },
    null,
    2,
  )
  const domains = nodes.filter((node) => !node.parent)
  const lines = [
    TAXONOMY_HEADER,
    header,
    '-->',
    '',
    '# 需求库分类索引',
    '',
    '本索引保存项目业务目录与「条目 ID → 归属、类型」映射；目录节点 id 稳定，显示名称可改。',
    '',
  ]
  for (const domain of domains) {
    lines.push(`## ${domain.name}（${domain.id}）`)
    if (domain.scope) lines.push('', domain.scope)
    for (const child of nodes.filter((node) => node.parent === domain.id)) {
      lines.push(`- ${child.name}（${child.id}）${child.scope ? `：${child.scope}` : ''}`)
    }
    lines.push('')
  }
  lines.push('## 条目归属', '')
  for (const item of assignments) {
    lines.push(`- ${item.entryId} → ${item.domain} · ${KNOWLEDGE_TYPE_LABELS[item.type]}`)
  }
  return `${lines.join('\n').trimEnd()}\n`
}

export function mergeTaxonomyNodes(
  existing: readonly TaxonomyNode[],
  proposed: readonly TaxonomyNode[],
): TaxonomyNode[] {
  const merged = new Map(existing.map((node) => [node.id, node]))
  for (const node of proposed) {
    if (!merged.has(node.id)) merged.set(node.id, node)
  }
  return [...merged.values()].sort((left, right) => left.id.localeCompare(right.id))
}

export function unclassifiedEntryIds(
  taxonomy: LibraryTaxonomy,
  entryIds: readonly string[],
): string[] {
  const classified = new Set(taxonomy.assignments.map((item) => item.entryId))
  return entryIds.filter((id) => !classified.has(id))
}
