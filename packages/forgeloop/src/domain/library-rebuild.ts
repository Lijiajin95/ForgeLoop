import { LIBRARY_MAX_BODY_BYTES, LIBRARY_MAX_SUMMARY_CHARS, type LibraryStatus } from './library.js'
import { createHash } from 'node:crypto'
import { asRecord } from './json.js'
import { errorMessage } from './errors.js'
import {
  KNOWLEDGE_TYPES,
  parseTaxonomyNodeList,
  type KnowledgeType,
  type TaxonomyNode,
} from './library-taxonomy.js'

export class RebuildError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RebuildError'
  }
}

export class RebuildToolCallError extends RebuildError {
  constructor() {
    super('模型只返回了 DSML 工具调用，缺少候选 JSON')
  }
}

export type RebuildSourceKind = 'doc' | 'acceptance' | 'git' | 'source' | 'library'

export const REBUILD_SOURCE_KINDS: readonly RebuildSourceKind[] = [
  'doc',
  'acceptance',
  'git',
  'source',
  'library',
]

export type RebuildConfidence = 'low' | 'medium' | 'high'

export const REBUILD_CONFIDENCES: readonly RebuildConfidence[] = ['low', 'medium', 'high']

export const REBUILD_ENTRY_DIR = 'docs/product/library'
export const REBUILD_SOURCE_PREFIX = 'library-rebuild:'

export interface RebuildEvidence {
  readonly evidenceId: string
  readonly kind: RebuildSourceKind
  readonly ref: string
  readonly locator: string
  readonly time: string
  readonly digest: string
  readonly excerpt: string
}

export interface EvidenceMaterial {
  readonly kind: RebuildSourceKind
  readonly ref: string
  readonly locator: string
  readonly time: string
  readonly digest: string
  readonly text: string
}

const EVIDENCE_ID_PATTERN = /^EV-[0-9a-f]{12}$/

export function evidenceIdOf(material: {
  readonly kind: RebuildSourceKind
  readonly ref: string
  readonly locator: string
  readonly time: string
  readonly digest: string
}): string {
  const payload = [
    material.kind,
    material.ref,
    material.locator,
    material.time,
    material.digest,
  ].join('|')
  return `EV-${createHash('sha256').update(payload, 'utf8').digest('hex').slice(0, 12)}`
}

function normalizeExcerpt(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

export function validateCandidateEvidence(
  candidate: RebuildCandidate,
  materials: readonly EvidenceMaterial[],
): { readonly ok: boolean; readonly reasons: readonly string[] } {
  const byId = new Map(materials.map((item) => [evidenceIdOf(item), item]))
  const reasons: string[] = []
  for (const evidence of candidate.evidence) {
    const material = byId.get(evidence.evidenceId)
    if (!material) {
      reasons.push(`证据 ${evidence.evidenceId} 不在本轮材料中`)
      continue
    }
    if (evidence.kind !== material.kind || evidence.ref !== material.ref) {
      reasons.push(`证据 ${evidence.evidenceId} 的来源与本轮材料不一致`)
    }
    if (evidence.locator !== material.locator) {
      reasons.push(`证据 ${evidence.evidenceId} 的位置与本轮材料不一致`)
    }
    if (evidence.time && evidence.time !== material.time) {
      reasons.push(`证据 ${evidence.evidenceId} 的时间与本轮材料不一致`)
    }
    if (evidence.digest && evidence.digest !== material.digest) {
      reasons.push(`证据 ${evidence.evidenceId} 的摘要与本轮材料不一致`)
    }
    if (!normalizeExcerpt(material.text).includes(normalizeExcerpt(evidence.excerpt))) {
      reasons.push(`证据 ${evidence.evidenceId} 的摘录不在本轮材料中`)
    }
  }
  return { ok: reasons.length === 0, reasons }
}

export interface CandidatePlacement {
  readonly domain: string
  readonly type: KnowledgeType
  readonly crossRefs: readonly string[]
}

export interface RebuildCandidate {
  readonly change?: 'stale'
  readonly changeReason?: string
  readonly id: string
  readonly placement?: CandidatePlacement | undefined
  readonly title: string
  readonly topics: readonly string[]
  readonly summary: string
  readonly scope: string
  readonly goal: string
  readonly actors: readonly string[]
  readonly trigger: string
  readonly behavior: string
  readonly rules: readonly string[]
  readonly exceptions: readonly string[]
  readonly acceptance: readonly string[]
  readonly evidence: readonly RebuildEvidence[]
  readonly confidence: RebuildConfidence
  readonly gaps: readonly string[]
}

export interface RebuildEntrySnapshot {
  readonly body?: string
  readonly metadataOnly?: boolean
  readonly id: string
  readonly status: LibraryStatus
  readonly path: string
  readonly sha256: string
  readonly source: string
  readonly title?: string
  readonly topics?: readonly string[]
  readonly summary?: string
}

export interface PreviousPublishedEntry {
  readonly id: string
  readonly sha256: string
  readonly fingerprint: string
}

export type RebuildReview =
  | {
      readonly kind: 'proposed' | 'stale'
      readonly id: string
      readonly candidate: RebuildCandidate
      readonly reason: string
    }
  | { readonly kind: 'unchanged'; readonly id: string; readonly reason: string }
  | { readonly kind: 'create'; readonly candidate: RebuildCandidate }
  | {
      readonly kind: 'update'
      readonly id: string
      readonly candidate: RebuildCandidate
      readonly replacesSha: string
    }
  | {
      readonly kind: 'conflict'
      readonly id: string
      readonly candidate: RebuildCandidate
      readonly reason: string
    }
  | {
      readonly kind: 'unresolved'
      readonly id: string
      readonly candidate: RebuildCandidate
      readonly reason: string
    }
  | {
      readonly kind: 'overflow'
      readonly id: string
      readonly candidate: RebuildCandidate
      readonly reason: string
    }

export interface RebuildPublishItem {
  readonly action: 'create' | 'update'
  readonly id: string
  readonly path: string
  readonly content: string
  /** update 时替换的旧文件摘要；create 为空串。 */
  readonly replacesSha: string
}

export interface RebuildPlan {
  readonly reviews: readonly RebuildReview[]
  readonly publish: readonly RebuildPublishItem[]
  readonly overflow: readonly string[]
}

export interface RebuildCandidateConflict {
  readonly id: string
  readonly left: RebuildCandidate
  readonly right: RebuildCandidate
  readonly reason: string
}

export function conclusionFingerprint(candidate: RebuildCandidate): string {
  return JSON.stringify({
    scope: candidate.scope,
    goal: candidate.goal,
    actors: [...candidate.actors],
    trigger: candidate.trigger,
    behavior: candidate.behavior,
    rules: [...candidate.rules],
    exceptions: [...candidate.exceptions],
    acceptance: [...candidate.acceptance],
  })
}

function hasSource(candidate: RebuildCandidate): boolean {
  return candidate.evidence.some((item) => item.kind === 'source')
}

export function mergeCandidateConflicts(
  target: Map<string, RebuildCandidate>,
  incoming: readonly RebuildCandidate[],
  conflicts: RebuildCandidateConflict[],
): void {
  for (const candidate of incoming) {
    const conflicted = conflicts.findIndex((item) => item.id === candidate.id)
    if (conflicted >= 0) {
      const conflict = conflicts[conflicted]
      if (
        !conflict ||
        !hasSource(candidate) ||
        hasSource(conflict.left) ||
        hasSource(conflict.right)
      )
        continue
      conflicts.splice(conflicted, 1)
    }
    const existing = target.get(candidate.id)
    if (!existing) {
      target.set(candidate.id, candidate)
      continue
    }
    if (conclusionFingerprint(existing) !== conclusionFingerprint(candidate)) {
      if (hasSource(existing) !== hasSource(candidate)) {
        if (hasSource(candidate)) target.set(candidate.id, candidate)
        continue
      }
      target.delete(candidate.id)
      conflicts.push({
        id: candidate.id,
        left: existing,
        right: candidate,
        reason: '同 id 出现相反结论，保留两边内容与出处，暂不发布',
      })
      continue
    }
    const seen = new Set(existing.evidence.map((item) => item.evidenceId))
    const extra = candidate.evidence.filter((item) => !seen.has(item.evidenceId))
    if (extra.length > 0) {
      target.set(candidate.id, { ...existing, evidence: [...existing.evidence, ...extra] })
    }
  }
}

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/
const TIME_PATTERN = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z)?$/
const MAX_TOPIC_CHARS = 64
const MAX_TITLE_CHARS = 120
const MAX_SCOPE_CHARS = 200
const MAX_TEXT_CHARS = 500
const MAX_TOPICS = 12

function nonEmpty(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new RebuildError(`重建候选 ${field} 必须是非空字符串`)
  }
  const text = value.trim()
  if (text.length > max) throw new RebuildError(`重建候选 ${field} 超过 ${max} 个字符`)
  return text
}

function textList(value: unknown, field: string, max = MAX_TEXT_CHARS): string[] {
  if (!Array.isArray(value)) throw new RebuildError(`重建候选 ${field} 必须是字符串数组`)
  return value.map((item, index) => nonEmpty(item, `${field}[${index}]`, max))
}

const SOURCE_KIND_SET: ReadonlySet<string> = new Set(REBUILD_SOURCE_KINDS)

function isSourceKind(value: unknown): value is RebuildSourceKind {
  return typeof value === 'string' && SOURCE_KIND_SET.has(value)
}

function evidenceList(
  value: unknown,
  materials?: ReadonlyMap<string, EvidenceMaterial>,
): RebuildEvidence[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new RebuildError('重建候选必须包含至少一条证据')
  }
  return value.map((item, index) => {
    const record = asRecord(item)
    if (!record) {
      throw new RebuildError(`重建候选 evidence[${index}] 必须是对象`)
    }
    const evidenceId = nonEmpty(
      record['evidence_id'] ?? record['evidenceId'],
      `evidence[${index}].evidence_id`,
      20,
    )
    if (!EVIDENCE_ID_PATTERN.test(evidenceId)) {
      throw new RebuildError(`重建候选 evidence[${index}].evidence_id 必须是 EV- 开头的 12 位编号`)
    }
    const excerpt = nonEmpty(record['excerpt'], `evidence[${index}].excerpt`, 400)
    if (
      materials &&
      Object.keys(record).every((key) => key === 'evidence_id' || key === 'excerpt')
    ) {
      const material = materials.get(evidenceId)
      if (!material) throw new RebuildError(`证据 ${evidenceId} 不在本轮材料中`)
      const { kind, ref, locator, time, digest } = material
      return { evidenceId, kind, ref, locator, time, digest, excerpt }
    }
    if (!isSourceKind(record['kind'])) {
      throw new RebuildError(
        `重建候选 evidence[${index}].kind 只能是 ${REBUILD_SOURCE_KINDS.join('、')}`,
      )
    }
    const time = typeof record['time'] === 'string' ? record['time'].trim() : ''
    if (time && !TIME_PATTERN.test(time)) {
      throw new RebuildError(`重建候选 evidence[${index}].time 必须是日期或 ISO 时间`)
    }
    return {
      evidenceId,
      kind: record['kind'],
      ref: nonEmpty(record['ref'], `evidence[${index}].ref`, 300),
      locator: nonEmpty(record['locator'], `evidence[${index}].locator`, 300),
      time,
      digest: typeof record['digest'] === 'string' ? record['digest'].trim().slice(0, 200) : '',
      excerpt,
    }
  })
}

export function validateCandidate(candidate: RebuildCandidate): void {
  if (!ID_PATTERN.test(candidate.id)) {
    throw new RebuildError(`重建候选 id 只能是小写字母、数字、点、下划线与连字符：${candidate.id}`)
  }
  nonEmpty(candidate.title, 'title', MAX_TITLE_CHARS)
  nonEmpty(candidate.summary, 'summary', LIBRARY_MAX_SUMMARY_CHARS)
  nonEmpty(candidate.scope, 'scope', MAX_SCOPE_CHARS)
  nonEmpty(candidate.goal, 'goal', MAX_TEXT_CHARS)
  nonEmpty(candidate.trigger, 'trigger', MAX_TEXT_CHARS)
  nonEmpty(candidate.behavior, 'behavior', MAX_TEXT_CHARS)
  if (!Array.isArray(candidate.topics) || candidate.topics.length === 0) {
    throw new RebuildError('重建候选 topics 必须是非空数组')
  }
  if (candidate.topics.length > MAX_TOPICS) {
    throw new RebuildError(`重建候选 topics 最多 ${MAX_TOPICS} 个`)
  }
  const topics = new Set<string>()
  for (const topic of candidate.topics) {
    const text = nonEmpty(topic, 'topics', MAX_TOPIC_CHARS).toLowerCase()
    if (topics.has(text)) throw new RebuildError(`重建候选 topics 重复：${text}`)
    topics.add(text)
  }
  if (!Array.isArray(candidate.actors) || candidate.actors.length === 0) {
    throw new RebuildError('重建候选 actors 必须至少包含一个用户或角色')
  }
  textList(candidate.actors, 'actors', 120)
  textList(candidate.rules, 'rules')
  textList(candidate.exceptions, 'exceptions')
  const acceptance = textList(candidate.acceptance, 'acceptance')
  if (acceptance.length === 0) {
    throw new RebuildError('重建候选必须包含至少一条可观察验收条件')
  }
  if (!REBUILD_CONFIDENCES.includes(candidate.confidence)) {
    throw new RebuildError('重建候选 confidence 只能是 low、medium 或 high')
  }
  evidenceList(candidate.evidence)
  textList(candidate.gaps, 'gaps')
}

export function orderEvidence(evidence: readonly RebuildEvidence[]): RebuildEvidence[] {
  return [...evidence].sort((left, right) => {
    const leftTime = left.time || ''
    const rightTime = right.time || ''
    if (leftTime && rightTime && leftTime !== rightTime) return rightTime.localeCompare(leftTime)
    if (leftTime && !rightTime) return -1
    if (!leftTime && rightTime) return 1
    return (
      left.kind.localeCompare(right.kind) ||
      left.ref.localeCompare(right.ref) ||
      left.locator.localeCompare(right.locator)
    )
  })
}

function canonicalEvidence(evidence: RebuildEvidence): string {
  return `${evidence.evidenceId}|${evidence.kind}|${evidence.ref}|${evidence.locator}|${evidence.time}|${evidence.digest}|${evidence.excerpt}`
}

export function candidateFingerprint(candidate: RebuildCandidate): string {
  const payload = {
    id: candidate.id,
    title: candidate.title,
    topics: [...candidate.topics],
    summary: candidate.summary,
    scope: candidate.scope,
    goal: candidate.goal,
    actors: [...candidate.actors],
    trigger: candidate.trigger,
    behavior: candidate.behavior,
    rules: [...candidate.rules],
    exceptions: [...candidate.exceptions],
    acceptance: [...candidate.acceptance],
    evidence: [...candidate.evidence].map(canonicalEvidence).sort(),
    placement: candidate.placement
      ? {
          domain: candidate.placement.domain,
          type: candidate.placement.type,
          crossRefs: [...candidate.placement.crossRefs],
        }
      : null,
    confidence: candidate.confidence,
    gaps: [...candidate.gaps],
  }
  return JSON.stringify(payload)
}

function bulletList(values: readonly string[]): string {
  return values.length === 0 ? '（无）' : values.map((value) => `- ${value}`).join('\n')
}

export function renderCandidateBody(candidate: RebuildCandidate): string {
  const evidence = orderEvidence(candidate.evidence)
    .map((item) => {
      const time = item.time ? ` · ${item.time}` : ''
      const digest = item.digest ? ` · ${item.digest}` : ''
      return `- [${item.evidenceId}] [${item.kind}] ${item.ref} · ${item.locator}${time}${digest}\n  摘录：${item.excerpt}`
    })
    .join('\n')
  return [
    `# ${candidate.title}`,
    '',
    '## 业务目标',
    candidate.goal,
    '',
    '## 用户与角色',
    bulletList(candidate.actors),
    '',
    '## 触发与前提',
    candidate.trigger,
    '',
    '## 预期行为',
    candidate.behavior,
    '',
    '## 业务规则',
    bulletList(candidate.rules),
    '',
    '## 例外与边界',
    bulletList(candidate.exceptions),
    '',
    '## 可观察验收',
    bulletList(candidate.acceptance),
    '',
    '## 适用范围与版本',
    candidate.scope,
    '',
    ...(candidate.placement
      ? [
          '## 业务归属与知识类型',
          `${candidate.placement.domain} · ${candidate.placement.type}`,
          ...(candidate.placement.crossRefs.length > 0
            ? [`跨域引用：${candidate.placement.crossRefs.join('、')}`]
            : []),
        ]
      : []),
    '',
    '## 证据',
    evidence,
    ...(candidate.gaps.length > 0 ? ['', '## 证据缺口与待澄清', bulletList(candidate.gaps)] : []),
    '',
  ].join('\n')
}

export function candidateEntryPath(id: string): string {
  return `${REBUILD_ENTRY_DIR}/${id}.md`
}

export function candidateSource(runId: string, id: string): string {
  return `${REBUILD_SOURCE_PREFIX}${runId}#${id}`
}

export interface RenderEntryInput {
  readonly runId: string
  readonly updatedAt: string
}

export function renderCandidateEntry(candidate: RebuildCandidate, input: RenderEntryInput): string {
  validateCandidate(candidate)
  if (!TIME_PATTERN.test(input.updatedAt)) {
    throw new RebuildError('重建条目 updatedAt 必须是日期或 ISO 时间')
  }
  const body = renderCandidateBody(candidate)
  if (Buffer.byteLength(body, 'utf8') > LIBRARY_MAX_BODY_BYTES) {
    throw new RebuildError(`重建条目正文超过 ${LIBRARY_MAX_BODY_BYTES} 字节：${candidate.id}`)
  }
  const header = JSON.stringify(
    {
      id: candidate.id,
      title: candidate.title,
      status: 'draft',
      topics: candidate.topics,
      summary: candidate.summary,
      source: candidateSource(input.runId, candidate.id),
      updatedAt: input.updatedAt,
    },
    null,
    2,
  )
  return `<!-- library\n${header}\n-->\n\n${body}`
}

const CONFIDENCE_RANK: Record<RebuildConfidence, number> = { high: 0, medium: 1, low: 2 }

export function orderCandidates(candidates: readonly RebuildCandidate[]): RebuildCandidate[] {
  return [...candidates].sort(
    (left, right) =>
      CONFIDENCE_RANK[left.confidence] - CONFIDENCE_RANK[right.confidence] ||
      right.evidence.length - left.evidence.length ||
      left.id.localeCompare(right.id),
  )
}

export interface ReviewCandidatesInput {
  readonly candidates: readonly RebuildCandidate[]
  readonly existing: readonly RebuildEntrySnapshot[]
  readonly previous: ReadonlyMap<string, PreviousPublishedEntry>
  readonly runId: string
  readonly updatedAt: string
  readonly capacity?: number
  readonly conflicts?: readonly RebuildCandidateConflict[]
}

function codeProposal(
  candidate: RebuildCandidate,
  existing: RebuildEntrySnapshot,
  previous: PreviousPublishedEntry | undefined,
): RebuildReview | undefined {
  const sources = candidate.evidence.filter((item) => item.kind === 'source')
  const reason = candidate.changeReason?.trim() ?? ''
  if (candidate.change === 'stale') {
    const retired = sources.some((item) =>
      /@deprecated\b|\b(?:retired|removed|deprecated)\b|disabled\s*[:=]\s*true\b|不再支持|已废弃|已下线|已停用|已移除/iu.test(
        item.excerpt,
      ),
    )
    if (!reason || !retired)
      return { kind: 'unresolved', id: candidate.id, candidate, reason: '未提供明确的源码失效证据' }
    return { kind: 'stale', id: candidate.id, candidate, reason }
  }
  if (!sources.length) return undefined
  const generated = existing.status === 'draft' && existing.source.startsWith(REBUILD_SOURCE_PREFIX)
  if (generated && previous?.sha256 === existing.sha256) return undefined
  return {
    kind: 'proposed',
    id: candidate.id,
    candidate,
    reason: reason || '源码与原条目存在差异，等待所有者确认',
  }
}

function reviewOne(input: {
  candidate: RebuildCandidate
  existing: RebuildEntrySnapshot | undefined
  previous: PreviousPublishedEntry | undefined
}): RebuildReview {
  const { candidate, existing, previous } = input
  if (!existing) return { kind: 'create', candidate }
  if (existing.metadataOnly === true)
    return {
      kind: 'unresolved',
      id: candidate.id,
      candidate,
      reason: '缺少基线正文，等待恢复后比对',
    }
  if (
    existing.body?.trim() === renderCandidateBody(candidate).trim() &&
    existing.title === candidate.title &&
    existing.summary === candidate.summary
  ) {
    return { kind: 'unchanged', id: candidate.id, reason: '正文与现有规则一致' }
  }
  const proposal = codeProposal(candidate, existing, previous)
  if (proposal) return proposal
  if (existing.status !== 'draft' || !existing.source.startsWith(REBUILD_SOURCE_PREFIX)) {
    return {
      kind: 'conflict',
      id: candidate.id,
      candidate,
      reason: '同 id 条目不是本功能生成的草稿（人工条目或已确认规则），保留原条目',
    }
  }
  if (!previous) {
    return {
      kind: 'unresolved',
      id: candidate.id,
      candidate,
      reason: '缺少上次发布记录摘要，无法核实是否被人工修改，保留原条目',
    }
  }
  if (previous.sha256 !== existing.sha256) {
    return {
      kind: 'conflict',
      id: candidate.id,
      candidate,
      reason: '文件与上次发布摘要不一致，按人工改动保护，保留原条目',
    }
  }
  if (previous.fingerprint === candidateFingerprint(candidate)) {
    return { kind: 'unchanged', id: candidate.id, reason: '业务规则一致，原样保留' }
  }
  return { kind: 'update', id: candidate.id, candidate, replacesSha: existing.sha256 }
}

export function planRebuild(input: ReviewCandidatesInput): RebuildPlan {
  const capacity = input.capacity ?? Number.POSITIVE_INFINITY
  const existingById = new Map(input.existing.map((entry) => [entry.id, entry]))
  const aligned = new Map<string, RebuildCandidate>()
  const conflicts = [...(input.conflicts ?? [])]
  for (const candidate of input.candidates) {
    const matches = existingById.has(candidate.id)
      ? []
      : input.existing.filter(
          (entry) =>
            entry.title === candidate.title &&
            entry.topics?.some((topic) => candidate.topics.includes(topic)) === true,
        )
    const matched = matches.length === 1 ? matches[0] : undefined
    const target = matched && hasSource(candidate) ? { ...candidate, id: matched.id } : candidate
    mergeCandidateConflicts(aligned, [target], conflicts)
  }
  const ordered = orderCandidates([...aligned.values()])
  const reviews: RebuildReview[] = []
  const publish: RebuildPublishItem[] = []
  const overflow: string[] = []
  let remaining = Math.max(0, capacity - input.existing.length)
  for (const candidate of ordered) {
    validateCandidate(candidate)
    const review = reviewOne({
      candidate,
      existing: existingById.get(candidate.id),
      previous: input.previous.get(candidate.id),
    })
    if (review.kind === 'create') {
      if (remaining <= 0) {
        overflow.push(candidate.id)
        reviews.push({
          kind: 'overflow',
          id: candidate.id,
          candidate,
          reason: '整库容量已满，候选仅进入报告，不写入库',
        })
        continue
      }
      remaining -= 1
      reviews.push(review)
      publish.push({
        action: 'create',
        id: candidate.id,
        path: candidateEntryPath(candidate.id),
        content: renderCandidateEntry(candidate, input),
        replacesSha: '',
      })
      continue
    }
    reviews.push(review)
    if (review.kind === 'update') {
      publish.push({
        action: 'update',
        id: candidate.id,
        path: candidateEntryPath(candidate.id),
        content: renderCandidateEntry(candidate, input),
        replacesSha: review.replacesSha,
      })
    }
  }
  for (const conflict of conflicts) {
    reviews.push({
      kind: 'conflict',
      id: conflict.id,
      candidate: conflict.left,
      reason: conflict.reason,
    })
  }
  return { reviews, publish, overflow }
}

export interface RebuildReviewSummary {
  readonly proposed: number
  readonly stale: number
  readonly unchanged: number
  readonly created: number
  readonly updated: number
  readonly conflicts: number
  readonly unresolved: number
  readonly overflow: number
}

export function summarizeRebuildPlan(plan: RebuildPlan): RebuildReviewSummary {
  const summary = {
    proposed: 0,
    stale: 0,
    unchanged: 0,
    created: 0,
    updated: 0,
    conflicts: 0,
    unresolved: 0,
    overflow: plan.overflow.length,
  }
  for (const review of plan.reviews) {
    if (review.kind === 'proposed') summary.proposed++
    if (review.kind === 'stale') summary.stale++
    if (review.kind === 'unchanged') summary.unchanged += 1
    if (review.kind === 'create') summary.created += 1
    if (review.kind === 'update') summary.updated += 1
    if (review.kind === 'conflict') summary.conflicts += 1
    if (review.kind === 'unresolved') summary.unresolved += 1
  }
  return summary
}

function placementOf(
  record: Record<string, unknown>,
  index: number,
): CandidatePlacement | undefined {
  const raw = asRecord(record['placement'])
  const domain = raw ? raw['domain'] : record['domain']
  const type = raw ? raw['type'] : record['type']
  if (domain === undefined && type === undefined) return undefined
  if (typeof domain !== 'string' || !domain.trim()) {
    throw new RebuildError(`重建候选 candidates[${index}].domain 必须是非空字符串`)
  }
  const found = KNOWLEDGE_TYPES.find((candidate) => candidate === type)
  if (!found) {
    throw new RebuildError(
      `重建候选 candidates[${index}].type 只能是 ${KNOWLEDGE_TYPES.join('、')}`,
    )
  }
  const crossRaw = raw ? (raw['cross_refs'] ?? raw['crossRefs']) : record['cross_refs']
  const crossRefs =
    crossRaw === undefined ? [] : textList(crossRaw, `candidates[${index}].cross_refs`, 64)
  return { domain: domain.trim(), type: found, crossRefs }
}

function candidateFromRecord(
  record: Record<string, unknown>,
  index: number,
  materials: ReadonlyMap<string, EvidenceMaterial>,
): RebuildCandidate {
  const confidence = record['confidence']
  if (confidence !== 'low' && confidence !== 'medium' && confidence !== 'high') {
    throw new RebuildError(`重建候选 candidates[${index}].confidence 只能是 low、medium 或 high`)
  }
  if (!Array.isArray(record['topics'])) {
    throw new RebuildError(`重建候选 candidates[${index}].topics 必须是数组`)
  }
  const placement = placementOf(record, index)
  const candidate: RebuildCandidate = {
    id: nonEmpty(record['id'], `candidates[${index}].id`, 64),
    ...(placement ? { placement } : {}),
    ...(record['change'] === 'stale' ? { change: 'stale' } : {}),
    ...(record['change_reason'] === undefined || record['change_reason'] === ''
      ? {}
      : { changeReason: nonEmpty(record['change_reason'], 'change_reason', 500) }),
    title: nonEmpty(record['title'], `candidates[${index}].title`, MAX_TITLE_CHARS),
    topics: record['topics'].map((topic, topicIndex) =>
      nonEmpty(topic, `candidates[${index}].topics[${topicIndex}]`, MAX_TOPIC_CHARS),
    ),
    summary: nonEmpty(record['summary'], `candidates[${index}].summary`, LIBRARY_MAX_SUMMARY_CHARS),
    scope: nonEmpty(record['scope'], `candidates[${index}].scope`, MAX_SCOPE_CHARS),
    goal: nonEmpty(record['goal'], `candidates[${index}].goal`, MAX_TEXT_CHARS),
    actors: textList(record['actors'], `candidates[${index}].actors`, 120),
    trigger: nonEmpty(record['trigger'], `candidates[${index}].trigger`, MAX_TEXT_CHARS),
    behavior: nonEmpty(record['behavior'], `candidates[${index}].behavior`, MAX_TEXT_CHARS),
    rules: textList(record['rules'], `candidates[${index}].rules`),
    exceptions: textList(record['exceptions'], `candidates[${index}].exceptions`),
    acceptance: textList(record['acceptance'], `candidates[${index}].acceptance`),
    evidence: evidenceList(record['evidence'], materials),
    confidence,
    gaps: record['gaps'] === undefined ? [] : textList(record['gaps'], `candidates[${index}].gaps`),
  }
  validateCandidate(candidate)
  return candidate
}

export interface RejectedCandidate {
  readonly index: number
  readonly reason: string
}

function stripJsonFence(text: string): string {
  return text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
}

function tryJsonObject(text: string): Record<string, unknown> | undefined {
  try {
    return asRecord(JSON.parse(text))
  } catch {
    return undefined
  }
}

function topLevelObjects(text: string): string[] {
  const objects: string[] = []
  let depth = 0
  let start = -1
  let inString = false
  let escaped = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
      continue
    }
    if (char === '{') {
      if (depth === 0) start = index
      depth += 1
      continue
    }
    if (char === '}' && depth > 0) {
      depth -= 1
      if (depth === 0) {
        objects.push(text.slice(start, index + 1))
        start = -1
      }
    }
  }
  return objects
}

function embeddedJsonObject(text: string): Record<string, unknown> | undefined {
  let found: Record<string, unknown> | undefined
  for (const object of topLevelObjects(text)) {
    const parsed = tryJsonObject(object)
    if (parsed !== undefined && Array.isArray(parsed['candidates'])) found = parsed
  }
  return found
}

function parseJsonPayload(text: string): unknown {
  const cleaned = stripJsonFence(text)
  try {
    return JSON.parse(cleaned)
  } catch (error) {
    const payload = cleaned
      .replace(/<｜+DSML｜+\s*(?:tool_)?calls>[\s\S]*?(?:<\/｜+DSML｜+\s*(?:tool_)?calls>|$)/gu, '')
      .trim()
    if (cleaned && !payload) throw new RebuildToolCallError()
    const embedded = embeddedJsonObject(payload)
    if (embedded !== undefined) return embedded
    throw new RebuildError(`重建输出不是合法 JSON：${errorMessage(error)}`)
  }
}

function parseCandidatesFrom(
  record: Record<string, unknown>,
  strict: boolean,
  withNodes: boolean,
  materials: readonly EvidenceMaterial[] = [],
): {
  readonly candidates: RebuildCandidate[]
  readonly rejected: RejectedCandidate[]
  readonly nodes: TaxonomyNode[]
  readonly rawCandidates: readonly unknown[]
} {
  const list = record['candidates']
  if (!Array.isArray(list)) throw new RebuildError('重建输出缺少 candidates 数组')
  const nodes =
    !withNodes || record['taxonomy_nodes'] === undefined
      ? []
      : parseTaxonomyNodeList(record['taxonomy_nodes'])
  const candidates: RebuildCandidate[] = []
  const rejected: RejectedCandidate[] = []
  const byId = new Map(materials.map((item) => [evidenceIdOf(item), item]))
  for (const [index, item] of list.entries()) {
    const candidate = asRecord(item)
    if (!candidate) {
      const reason = `重建候选 candidates[${index}] 必须是对象`
      if (strict) throw new RebuildError(reason)
      rejected.push({ index, reason })
      continue
    }
    try {
      candidates.push(candidateFromRecord(candidate, index, byId))
    } catch (error) {
      if (strict) throw error
      rejected.push({ index, reason: errorMessage(error) })
    }
  }
  return { candidates, rejected, nodes, rawCandidates: list }
}

export function parseRebuildOutput(
  text: string,
  materials: readonly EvidenceMaterial[] = [],
): {
  readonly candidates: RebuildCandidate[]
  readonly nodes: TaxonomyNode[]
  readonly rejected: readonly RejectedCandidate[]
  readonly rawCandidates: readonly unknown[]
} {
  const record = asRecord(parseJsonPayload(text))
  if (!record) throw new RebuildError('重建输出必须是 JSON 对象')
  const parsed = parseCandidatesFrom(record, false, true, materials)
  return {
    candidates: parsed.candidates,
    nodes: parsed.nodes,
    rejected: parsed.rejected,
    rawCandidates: parsed.rawCandidates,
  }
}

interface ExcerptRepair {
  index: number
  excerpt: string
  evidenceId: string
  kind: 'oversized' | 'mismatch'
}

interface CandidateRepair {
  index: number
  id: string
  title: string
  summary: string
  needsTopics: boolean
  excerpts: ExcerptRepair[]
}

export interface CorrectionMaterial {
  readonly evidenceId: string
  readonly kind: string
  readonly ref: string
  readonly locator: string
  readonly time: string
  readonly digest: string
  readonly text: string
}

function excerptRepairs(value: unknown, materials: readonly EvidenceMaterial[]): ExcerptRepair[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item: unknown, index): ExcerptRepair[] => {
    const row = asRecord(item)
    const excerpt = row?.['excerpt']
    if (typeof excerpt !== 'string') return []
    const evidenceId = typeof row?.['evidence_id'] === 'string' ? row['evidence_id'] : ''
    const material = materials.find((m) => evidenceIdOf(m) === evidenceId)
    const inMaterial =
      material !== undefined && normalizeExcerpt(material.text).includes(normalizeExcerpt(excerpt))
    if (!inMaterial) {
      return [
        {
          index,
          excerpt: excerpt.slice(0, 2000),
          evidenceId,
          kind: 'mismatch',
        },
      ]
    }
    if (excerpt.trim().length <= 400) return []
    return [
      {
        index,
        excerpt: excerpt.slice(0, 2000),
        evidenceId,
        kind: 'oversized',
      },
    ]
  })
}

function repairFor(
  value: unknown,
  index: number,
  materials: readonly EvidenceMaterial[],
): CandidateRepair[] {
  const row = asRecord(value)
  if (!row) return []
  const id = row['id'],
    title = row['title'],
    summary = row['summary']
  if (
    typeof id !== 'string' ||
    !ID_PATTERN.test(id) ||
    typeof title !== 'string' ||
    typeof summary !== 'string'
  )
    return []
  const topics = row['topics']
  const needsTopics = topics === undefined || (Array.isArray(topics) && topics.length === 0)
  const excerpts = excerptRepairs(row['evidence'], materials)
  return needsTopics || excerpts.length
    ? [{ index, id, title, summary, needsTopics, excerpts }]
    : []
}

function singleRepair(items: unknown, index: number) {
  if (!Array.isArray(items)) return undefined
  const matches = items.map(asRecord).filter((row) => row?.['index'] === index)
  return matches.length === 1 ? matches[0] : undefined
}

function excerptFits(
  item: ExcerptRepair,
  excerpt: string,
  materials: readonly EvidenceMaterial[],
): boolean {
  if (excerpt.trim().length < 8 || excerpt.length > 400) return false
  if (item.kind === 'oversized') return item.excerpt.includes(excerpt)
  const material = materials.find((m) => evidenceIdOf(m) === item.evidenceId)
  return (
    material !== undefined && normalizeExcerpt(material.text).includes(normalizeExcerpt(excerpt))
  )
}

function applyFields(
  original: Record<string, unknown>,
  request: CandidateRepair,
  patch: Record<string, unknown> | undefined,
  materials: readonly EvidenceMaterial[],
) {
  if (!patch || patch['id'] !== request.id) return
  if (request.needsTopics && Array.isArray(patch['topics'])) original['topics'] = patch['topics']
  const evidence = original['evidence']
  if (!Array.isArray(evidence)) return
  for (const item of request.excerpts) {
    const ev = asRecord(evidence[item.index])
    const excerpt = singleRepair(patch['excerpts'], item.index)?.['excerpt']
    if (ev && typeof excerpt === 'string' && excerptFits(item, excerpt, materials))
      ev['excerpt'] = excerpt
  }
}

function correctionMaterials(
  requests: readonly CandidateRepair[],
  materials: readonly EvidenceMaterial[],
): CorrectionMaterial[] {
  const ids = new Set<string>()
  for (const request of requests) {
    for (const item of request.excerpts) {
      if (item.kind === 'mismatch' && item.evidenceId !== '') ids.add(item.evidenceId)
    }
  }
  return [...ids].flatMap((evidenceId) => {
    const material = materials.find((m) => evidenceIdOf(m) === evidenceId)
    return material
      ? [
          {
            evidenceId,
            kind: material.kind,
            ref: material.ref,
            locator: material.locator,
            time: material.time,
            digest: material.digest,
            text: material.text,
          },
        ]
      : []
  })
}

export function prepareRebuildCorrection(
  text: string,
  rejected: readonly RejectedCandidate[],
  materials: readonly EvidenceMaterial[],
) {
  const original = asRecord(parseJsonPayload(text))
  const candidates = original?.['candidates']
  if (!Array.isArray(candidates)) throw new RebuildError('重建输出缺少 candidates 数组')
  const requests = rejected.flatMap(({ index }) => repairFor(candidates[index], index, materials))
  const promptMaterials = correctionMaterials(requests, materials)
  return {
    requests,
    materials: promptMaterials,
    apply(reply: string) {
      const patches = asRecord(parseJsonPayload(reply))?.['corrections']
      const dropped = new Set<number>()
      for (const request of requests) {
        const patch = singleRepair(patches, request.index)
        if (patch && patch['id'] === request.id && patch['drop'] === true) {
          dropped.add(request.index)
          continue
        }
        const entry = asRecord(candidates[request.index])
        if (entry) applyFields(entry, request, patch, materials)
      }
      const kept =
        dropped.size === 0 ? candidates : candidates.filter((_, index) => !dropped.has(index))
      return parseRebuildOutput(JSON.stringify({ ...original, candidates: kept }), materials)
    },
  }
}

export function parseRebuildCandidates(text: string): RebuildCandidate[] {
  const record = asRecord(parseJsonPayload(text))
  if (!record) throw new RebuildError('重建输出必须是 JSON 对象')
  return parseCandidatesFrom(record, true, false).candidates
}
