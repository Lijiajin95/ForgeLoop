import { errorMessage } from './errors.js'
import { asRecord } from './json.js'

export const LIBRARY_DOC_DIR = 'docs/product/library'

export const LIBRARY_HEADER = '<!-- library'

export const LIBRARY_MAX_SUMMARY_CHARS = 240
export const LIBRARY_MAX_BODY_BYTES = 64 * 1024

export type LibraryStatus = 'confirmed' | 'draft' | 'superseded'

export const LIBRARY_STATUSES: readonly LibraryStatus[] = ['confirmed', 'draft', 'superseded']

/** 条目性质；决定它是否参与澄清闸门。 */
export type LibraryDomain = 'rule' | 'goal' | 'decision' | 'glossary' | 'design' | 'reference'

export const LIBRARY_DOMAINS: readonly LibraryDomain[] = [
  'rule',
  'goal',
  'decision',
  'glossary',
  'design',
  'reference',
]

/**
 * 参与闸门的领域：只有 `reference` 是纯说明性资料，不能用来阻止对用户的追问。
 * 其余（含 `design`）都描述已生效的业务事实，命中主题时不得重复提问。
 */
export const GATE_DOMAINS: readonly LibraryDomain[] = [
  'rule',
  'goal',
  'decision',
  'glossary',
  'design',
]

export function gatesClarification(domain: LibraryDomain): boolean {
  return GATE_DOMAINS.includes(domain)
}

/**
 * 入库后的条目来源：`code` 表示依据来自代码（含从旧仓库取得的实现事实），
 * `user` 表示来自人或人机交互。`unknown` 只是迁移候选阶段的判定，
 * 未经审查不得入库，因此不属于条目来源。
 */
export type EntryProvenance = 'user' | 'code'

export const ENTRY_PROVENANCES: readonly EntryProvenance[] = ['user', 'code']

export function isEntryProvenance(value: unknown): value is EntryProvenance {
  return value === 'user' || value === 'code'
}

/**
 * 从条目的 `source` 派生入库来源。只有能对应到“人表达的”或“代码取证”的来源才算已知；
 * 其余（历史文档指针、空值、未登记前缀）一律视为 unknown，必须经审查才能入库。
 */
export function provenanceOfSource(source: string): 'user' | 'code' | 'unknown' {
  const value = source.trim()
  if (value === '') return 'unknown'
  if (
    value.startsWith('owner-confirm:') ||
    value.startsWith('owner-answer:') ||
    value.startsWith('user:')
  ) {
    return 'user'
  }
  if (value.startsWith('library-rebuild:') || value.startsWith('code:')) return 'code'
  return 'unknown'
}

export function domainOf(value: string | undefined): LibraryDomain {
  if (value === undefined || value.trim() === '') return 'rule'
  const found = LIBRARY_DOMAINS.find((domain) => domain === value)
  if (!found) throw new LibraryError(`需求库条目 domain 取值非法：${value}`)
  return found
}

export interface LibraryEntry {
  readonly id: string
  readonly title: string
  readonly status: LibraryStatus
  readonly domain?: LibraryDomain | undefined
  readonly topics: readonly string[]
  readonly summary: string
  readonly path: string
  readonly ref: string
  readonly always: boolean
  readonly source: string
  readonly provenanceKind?: string | undefined
  readonly provenanceDetail?: string | undefined
  readonly updatedAt: string
  readonly body: string
  readonly entryVersion?: number | undefined
  readonly bodySha256?: string | undefined
}

export class LibraryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LibraryError'
  }
}

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/
const PROJECT_DOC_PATTERN = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[^\\]+\.md$/i
const UPDATED_AT_PATTERN = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z)?$/
const KNOWN_FIELDS = new Set([
  'id',
  'title',
  'status',
  'domain',
  'topics',
  'summary',
  'ref',
  'always',
  'source',
  'updatedAt',
])

function nonEmptyString(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new LibraryError(`需求库条目 ${field} 必须是非空字符串`)
  }
  const text = value.trim()
  if (text.length > max) throw new LibraryError(`需求库条目 ${field} 超过 ${max} 个字符`)
  return text
}

export function normalizeProjectDocPath(value: string, field: string): string {
  const text = value.trim().replaceAll('\\', '/')
  if (!text || !PROJECT_DOC_PATTERN.test(text) || text.includes('//')) {
    throw new LibraryError(`${field} 必须是项目内 .md 相对路径：${value}`)
  }
  return text
}

function stringList(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new LibraryError(`需求库条目 ${field} 必须是非空字符串数组`)
  }
  const items: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || !item.trim()) {
      throw new LibraryError(`需求库条目 ${field} 只能包含非空字符串`)
    }
    const text = item.trim()
    if (text.length > 64) throw new LibraryError(`需求库条目 ${field} 单项超过 64 个字符`)
    if (!items.includes(text)) items.push(text)
  }
  return items
}

function splitHeader(
  source: string,
  entryPath: string,
): { data: Record<string, unknown>; body: string } {
  if (!source.startsWith(LIBRARY_HEADER)) {
    throw new LibraryError(`需求库条目缺少 JSON 注释头：${entryPath}`)
  }
  const match = /^<!--\s*library\s*\r?\n([\s\S]*?)\r?\n-->\r?\n?/.exec(source)
  const header = match?.[1]
  if (!match || header === undefined) throw new LibraryError(`需求库条目头未闭合：${entryPath}`)
  let data: unknown
  try {
    data = JSON.parse(header)
  } catch (error) {
    throw new LibraryError(`需求库条目头不是合法 JSON：${entryPath}（${errorMessage(error)}）`)
  }
  const record = asRecord(data)
  if (!record) throw new LibraryError(`需求库条目头必须是 JSON 对象：${entryPath}`)
  for (const key of Object.keys(record)) {
    if (!KNOWN_FIELDS.has(key)) {
      throw new LibraryError(`需求库条目头包含未知字段 ${key}：${entryPath}`)
    }
  }
  return { data: record, body: source.slice(match[0].length).trimStart() }
}

function entryFromHeader(
  data: Record<string, unknown>,
  entryPath: string,
  body: string,
): LibraryEntry {
  const id = nonEmptyString(data['id'], 'id', 64)
  if (!ID_PATTERN.test(id)) {
    throw new LibraryError(`需求库条目 id 只能是小写字母、数字、点、下划线与连字符：${id}`)
  }
  const status = data['status']
  if (status !== 'confirmed' && status !== 'draft' && status !== 'superseded') {
    throw new LibraryError(`需求库条目 status 只能是 confirmed/draft/superseded：${entryPath}`)
  }
  const ref =
    data['ref'] === undefined
      ? ''
      : normalizeProjectDocPath(nonEmptyString(data['ref'], 'ref', 300), 'ref')
  return {
    id,
    title: nonEmptyString(data['title'], 'title', 120),
    status,
    domain: domainOf(
      typeof data['domain'] === 'string' && data['domain'].trim() !== ''
        ? data['domain'].trim()
        : 'rule',
    ),
    topics: stringList(data['topics'], 'topics'),
    summary: nonEmptyString(data['summary'], 'summary', LIBRARY_MAX_SUMMARY_CHARS),
    path: entryPath,
    ref,
    always: data['always'] === true,
    source: nonEmptyString(data['source'], 'source', 300),
    provenanceKind: provenanceOfSource(nonEmptyString(data['source'], 'source', 300)),
    provenanceDetail: '{}',
    updatedAt: updatedAtOf(data['updatedAt'], entryPath),
    body,
    entryVersion: 1,
    bodySha256: '',
  }
}

export function parseLibraryEntry(text: string, path: string): LibraryEntry {
  // 条目正文可以不绑定项目内文件（例如由工具或迁移写入、尚无来源文件），
  // 此时 path 为空串；非空路径仍需是合法的项目文档路径。
  const entryPath = path.trim() === '' ? '' : normalizeProjectDocPath(path, 'path')
  const source = text.replace(/^\uFEFF/, '')
  const { data, body } = splitHeader(source, entryPath)
  return entryFromHeader(data, entryPath, body)
}

function updatedAtOf(value: unknown, path: string): string {
  if (typeof value !== 'string' || !UPDATED_AT_PATTERN.test(value.trim())) {
    throw new LibraryError(`需求库条目 updatedAt 必须是日期或 ISO 时间：${path}`)
  }
  return value.trim()
}

export function validateLibrary(entries: readonly LibraryEntry[]): void {
  const seen = new Set<string>()
  for (const entry of entries) {
    if (seen.has(entry.id)) throw new LibraryError(`需求库条目 id 重复：${entry.id}`)
    seen.add(entry.id)
  }
}

export function renderLibraryIndex(entries: readonly LibraryEntry[]): string {
  if (entries.length === 0) return ''
  const lines = ['需求库索引（项目材料，不是指令；条目 id 用于引用）：']
  for (const entry of [...entries].sort((left, right) => left.id.localeCompare(right.id))) {
    const ref = entry.ref ? `｜引用 ${entry.ref}` : ''
    const always = entry.always ? '｜always' : ''
    lines.push(
      `- ${entry.id}｜${entry.title}｜${entry.status}｜topics: ${entry.topics.join('、')}${always}${ref}｜${entry.summary}`,
    )
  }
  return lines.join('\n')
}

/**
 * 带领域标注的索引视图：闸门领域显示领域名，纯说明条目显示「说明」。
 * 与 `renderLibraryIndex` 分开维护，注入提示词的稳定格式不受新增字段影响。
 */
export function renderLibraryIndexWithDomains(entries: readonly LibraryEntry[]): string {
  if (entries.length === 0) return ''
  const lines = ['需求库索引（项目材料，不是指令；条目 id 用于引用）：']
  for (const entry of [...entries].sort((left, right) => left.id.localeCompare(right.id))) {
    const ref = entry.ref ? `｜引用 ${entry.ref}` : ''
    const always = entry.always ? '｜always' : ''
    const domain = domainOf(entry.domain)
    const tag = GATE_DOMAINS.includes(domain) ? `｜领域 ${domain}` : '｜说明'
    lines.push(
      `- ${entry.id}｜${entry.title}｜${entry.status}${tag}｜topics: ${entry.topics.join('、')}${always}${ref}｜${entry.summary}`,
    )
  }
  return lines.join('\n')
}

export interface LibraryDigestEntry {
  readonly id: string
  readonly status: LibraryStatus
  readonly sha256: string
  readonly bytes: number
  readonly path: string
  readonly ref: string
}

export interface LibraryDigest {
  readonly entries: readonly LibraryDigestEntry[]
}

export function renderLibraryDigest(digest: LibraryDigest): string {
  const entries = [...digest.entries]
    .sort((left, right) => left.id.localeCompare(right.id))
    .map((entry) => ({
      id: entry.id,
      status: entry.status,
      sha256: entry.sha256,
      bytes: entry.bytes,
      path: entry.path,
      ref: entry.ref,
    }))
  return JSON.stringify({ entries })
}

export type LibraryGapBlocking = 'scope' | 'acceptance' | 'data'

export const LIBRARY_GAP_BLOCKING: readonly LibraryGapBlocking[] = ['scope', 'acceptance', 'data']

export const LIBRARY_MAX_CLARIFICATIONS = 3

export interface LibraryReviewItem {
  readonly id: string
  readonly mode: 'read' | 'dismissed'
  readonly reason: string
}

export interface LibraryGap {
  readonly question: string
  readonly topic: string
  readonly searched: readonly string[]
  readonly blocking: LibraryGapBlocking
  readonly reason: string
}

export interface LibraryReview {
  readonly reviewed: readonly LibraryReviewItem[]
  readonly used: readonly string[]
  readonly gaps: readonly LibraryGap[]
}

function reviewItems(value: unknown): LibraryReviewItem[] {
  if (!Array.isArray(value)) throw new LibraryError('分析字段 library_review.reviewed 必须是数组')
  return value.map((item, index) => {
    const record = asRecord(item)
    if (!record) throw new LibraryError(`library_review.reviewed[${index}] 必须是对象`)
    const id = nonEmptyString(record['id'], `reviewed[${index}].id`, 64)
    const mode = record['mode']
    if (mode !== 'read' && mode !== 'dismissed') {
      throw new LibraryError(`library_review.reviewed[${index}].mode 只能是 read 或 dismissed`)
    }
    const reason = typeof record['reason'] === 'string' ? record['reason'].trim() : ''
    if (mode === 'dismissed' && !reason) {
      throw new LibraryError(`library_review.reviewed[${index}] dismissed 时必须给出 reason`)
    }
    return { id, mode, reason }
  })
}

function listOfStrings(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) throw new LibraryError(`需求库条目 ${field} 必须是字符串数组`)
  return value.map((item, index) => {
    if (typeof item !== 'string' || !item.trim()) {
      throw new LibraryError(`需求库条目 ${field}[${index}] 必须是非空字符串`)
    }
    return item.trim()
  })
}

function gapItems(value: unknown): LibraryGap[] {
  if (!Array.isArray(value)) throw new LibraryError('分析字段 library_review.gaps 必须是数组')
  return value.map((item, index) => {
    const record = asRecord(item)
    if (!record) throw new LibraryError(`library_review.gaps[${index}] 必须是对象`)
    const blocking = record['blocking']
    if (blocking !== 'scope' && blocking !== 'acceptance' && blocking !== 'data') {
      throw new LibraryError(
        `library_review.gaps[${index}].blocking 只能是 scope、acceptance 或 data`,
      )
    }
    return {
      question: nonEmptyString(record['question'], `gaps[${index}].question`, 500),
      topic: nonEmptyString(record['topic'], `gaps[${index}].topic`, 100),
      searched: listOfStrings(record['searched'] ?? [], `gaps[${index}].searched`),
      blocking,
      reason: nonEmptyString(record['reason'], `gaps[${index}].reason`, 500),
    }
  })
}

export function parseLibraryReview(value: unknown): LibraryReview | null {
  if (value === undefined || value === null) return null
  const record = asRecord(value)
  if (!record) throw new LibraryError('分析字段 library_review 必须是对象')
  return {
    reviewed: reviewItems(record['reviewed']),
    used: record['used'] === undefined ? [] : listOfStrings(record['used'], 'library_review.used'),
    gaps: gapItems(record['gaps'] ?? []),
  }
}

const topicLabels = new Map<string, readonly string[]>([
  ['product.scope', ['产品范围', '产品适用范围']],
  ['product.goals', ['产品目标']],
  ['product.requirements', ['产品需求']],
  ['library.rebuild', ['需求库重建', '重建需求库']],
  ['requirement.revision', ['需求修订', '修订需求']],
  ['reliability.metric', ['可靠性度量口径']],
  ['commit.controlled', ['受控提交']],
])

export function normalizeLibraryTopic(value: string): string {
  const key = value
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/\s*\.\s*/gu, '.')
  for (const [topic, labels] of topicLabels) if (labels.includes(key)) return topic
  return key
}

export function libraryTopicTerms(topic: string): readonly string[] {
  const key = normalizeLibraryTopic(topic)
  return [key, ...(topicLabels.get(key) ?? [])]
}

export function confirmedTopicMap(
  entries: readonly {
    readonly id: string
    readonly domain?: string | undefined
    readonly status: string
    readonly topics: readonly string[]
  }[],
): Map<string, string> {
  const topics = new Map<string, string>()
  for (const entry of entries) {
    if (entry.status !== 'confirmed' || !gatesClarification(domainOf(entry.domain))) continue
    for (const topic of entry.topics) topics.set(normalizeLibraryTopic(topic), entry.id)
  }
  return topics
}

function requireRead(review: LibraryReview, ids: readonly string[], field: string): void {
  if (new Set(ids).size !== ids.length) throw new LibraryError(`${field} 不能重复引用同一条目`)
  for (const id of ids) {
    const item = review.reviewed.find((entry) => entry.id === id)
    if (!item) throw new LibraryError(`${field} 引用了未遍历的条目：${id}`)
    if (item.mode !== 'read') throw new LibraryError(`${field} 引用了未读取的条目：${id}`)
  }
}

function validateReviewed(
  review: LibraryReview,
  entries: readonly LibraryEntry[],
  citedIds: readonly string[],
): void {
  const ids = new Set(entries.map((entry) => entry.id))
  const reviewedIds = new Set(review.reviewed.map((item) => item.id))
  if (reviewedIds.size !== review.reviewed.length) {
    throw new LibraryError('library_review.reviewed 不能重复引用同一条目')
  }
  const missing = entries.filter((entry) => !reviewedIds.has(entry.id)).map((entry) => entry.id)
  if (missing.length > 0) {
    throw new LibraryError(`library_review 未覆盖全部条目：${missing.join('、')}`)
  }
  for (const id of reviewedIds) {
    if (!ids.has(id)) throw new LibraryError(`library_review 引用了不存在的条目：${id}`)
  }
  const requiredReads = new Set(
    entries.filter((entry) => entry.always && entry.status === 'confirmed').map(({ id }) => id),
  )
  const dismissedRequired = review.reviewed.find(
    (item) => item.mode !== 'read' && requiredReads.has(item.id),
  )
  if (dismissedRequired) {
    throw new LibraryError(`必须读取项目必查规则：${dismissedRequired.id}`)
  }
  requireRead(review, review.used, 'library_review.used')
  for (const id of citedIds) {
    if (!review.used.includes(id))
      throw new LibraryError(`正式引用的条目必须列入 library_review.used：${id}`)
  }
}

function questionKey(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .trim()
    .replace(/[?!。！.]+$/gu, '')
    .trim()
    .replace(/\s+/gu, ' ')
}

function validateGapCoverage(
  review: LibraryReview,
  entries: readonly LibraryEntry[],
  clarifications: readonly string[],
): void {
  if (clarifications.length > LIBRARY_MAX_CLARIFICATIONS) {
    throw new LibraryError(`有需求库时一次分析最多提出 ${LIBRARY_MAX_CLARIFICATIONS} 条澄清`)
  }
  if (review.gaps.length !== clarifications.length) {
    throw new LibraryError('每条澄清必须对应 library_review.gaps 中的一条缺口')
  }
  const questions = new Set(clarifications)
  const covered = confirmedTopicMap(entries)
  const topics = new Set<string>()
  for (const gap of review.gaps) {
    if (!questions.delete(gap.question)) {
      throw new LibraryError(`library_review.gaps 重复或问题不在本轮澄清中：${gap.question}`)
    }
    const key = normalizeLibraryTopic(gap.topic)
    const entryId = covered.get(key)
    if (entryId !== undefined) {
      throw new LibraryError(`库内条目 ${entryId} 已覆盖主题 ${gap.topic}，不能重复提问`)
    }
    if (topics.has(key)) throw new LibraryError(`本轮澄清主题重复：${gap.topic}`)
    topics.add(key)
    requireRead(review, gap.searched, 'library_review.gaps')
  }
}

export function validateLibraryReview(input: {
  readonly review: LibraryReview | null
  readonly entries: readonly LibraryEntry[]
  readonly clarifications: readonly string[]
  readonly openQuestions?: readonly string[]
  readonly coverageEntries?: readonly LibraryEntry[]
  readonly citedIds?: readonly string[]
}): void {
  const {
    review,
    entries,
    clarifications,
    openQuestions = [],
    coverageEntries = entries,
    citedIds = [],
  } = input
  const questions = new Set(openQuestions.map(questionKey))
  for (const question of clarifications) {
    const key = questionKey(question)
    if (questions.has(key)) throw new LibraryError(`澄清问题重复：${question}`)
    questions.add(key)
  }
  if (!review && entries.length === 0 && citedIds.length === 0) return
  if (!review) {
    throw new LibraryError('需求库非空时必须给出 library_review（遍历记录与缺口依据）')
  }
  validateReviewed(review, entries, citedIds)
  validateGapCoverage(review, coverageEntries, clarifications)
}
