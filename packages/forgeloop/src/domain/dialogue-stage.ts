/** 业务对话的查询阶段：只按消息本身判断对象，证据仍从权威记录读取。 */

export type QueryStage = 'product' | 'development' | 'verification' | 'delivery' | 'ops' | 'unknown'

const STAGE_TERMS: ReadonlyArray<{
  readonly stage: QueryStage
  readonly terms: readonly RegExp[]
}> = [
  { stage: 'delivery', terms: [/构建|制品|包|安装|上线|部署|发布|核对|版本/] },
  { stage: 'ops', terms: [/事件|告警|处置|恢复|复核|线上|故障|监控/] },
  { stage: 'verification', terms: [/验证|复验|检查|测试|阻断|失败/] },
  { stage: 'development', terms: [/研发|开发|改|提交|实现|任务|代码|做到/] },
  { stage: 'product', terms: [/需求|范围|规则|验收|澄清|目标|为什么定/] },
]

/** 按更具体的阶段优先匹配：交付与运维先于验证，验证先于研发。 */
export function queryStageOf(text: string): QueryStage {
  const trimmed = text.trim()
  if (!trimmed) return 'unknown'
  for (const entry of STAGE_TERMS) {
    if (entry.terms.some((pattern) => pattern.test(trimmed))) return entry.stage
  }
  return 'unknown'
}

const PREVIOUS_ORDINAL = /(?:上(?:一)?(?:版|次|个|轮)|前一版|上一候选|历史版本|旧版)/u
const SHORT_SHA = /\b[0-9a-f]{7,40}\b/u

/**
 * 消息指向的历史候选：给出短摘要时按摘要定位，说「上一版」时返回 `previous`。
 * 无法定位时返回 null，调用方应说明材料缺口而不是改用最新候选。
 */
export function referencedCandidateOf(text: string): string | 'previous' | null {
  const sha = SHORT_SHA.exec(text.trim())
  if (sha !== null) return sha[0]
  return PREVIOUS_ORDINAL.test(text) ? 'previous' : null
}

const STAGE_LABELS: Readonly<Record<QueryStage, string>> = {
  product: '产品与需求',
  development: '研发',
  verification: '验证',
  delivery: '交付',
  ops: '运维',
  unknown: '',
}

function textOf(source: Record<string, unknown>, key: string): string {
  const value = source[key]
  return typeof value === 'string' ? value : ''
}

function numberOr(source: Record<string, unknown>, key: string, fallback: number): number {
  const value = source[key]
  return typeof value === 'number' ? value : fallback
}

function productEvidence(source: Record<string, unknown>): string {
  const goal = textOf(source, 'goal')
  const version = numberOr(source, 'version', 0)
  if (goal === '') return `${STAGE_LABELS.product}：需求说明尚未就绪`
  const criteria = listLengthOf(source['acceptanceCriteria'])
  const head = `${STAGE_LABELS.product}：v${version} 说明就绪，目标「${goal}」`
  return criteria === 0 ? head : `${head}，${criteria} 项验收样例`
}

function listLengthOf(value: unknown): number {
  return Array.isArray(value) ? value.length : 0
}

function developmentEvidence(source: Record<string, unknown>): string {
  const planVersion = source['planVersion']
  if (typeof planVersion !== 'number') return `${STAGE_LABELS.development}：尚无任务包`
  const head = `${STAGE_LABELS.development}：任务包 v${planVersion}，已交付 ${numberOr(source, 'delivered', 0)}/${numberOr(source, 'taskCount', 0)} 项`
  const blocked = textOf(source, 'blockedReason')
  return blocked === '' ? head : `${head}，阻塞原因 ${blocked}`
}

function nestedOf(source: Record<string, unknown>, key: string): Record<string, unknown> | null {
  const value = source[key]
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  return entriesOf(value)
}

function entriesOf(value: object): Record<string, unknown> {
  const record: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) record[key] = entry
  return record
}

function verificationEvidence(source: Record<string, unknown>): string {
  const record = nestedOf(source, 'verification') ?? historyEntryOf(source)
  if (record === null) {
    return `${STAGE_LABELS.verification}：当前候选还没有验证记录`
  }
  const verdict = textOf(record, 'verdict')
  const blocking = blockingListOf(record)
  const verifiedAt = textOf(record, 'verifiedAt')
  const candidate = shortDigestOf(textOf(record, 'candidateSha256'))
  const head =
    candidate === ''
      ? `${STAGE_LABELS.verification}：结论 ${verdictLabel(verdict)}（${verifiedAt}）`
      : `${STAGE_LABELS.verification}：候选 ${candidate} 结论 ${verdictLabel(verdict)}（${verifiedAt}）`
  return blocking === '' ? head : `${head}，阻断 ${blocking}`
}

function shortDigestOf(sha256: string): string {
  return sha256 === '' ? '' : sha256.slice(0, 7)
}

/** 会话视图给出历史候选记录时，验证阶段优先读它，避免用最新候选冒充旧结论。 */
function historyEntryOf(source: Record<string, unknown>): Record<string, unknown> | null {
  if (!Array.isArray(source['verificationHistory'])) return null
  const history: readonly unknown[] = source['verificationHistory']
  const first: unknown = history[0]
  if (typeof first !== 'object' || first === null || Array.isArray(first)) return null
  return entriesOf(first)
}

function blockingListOf(record: Record<string, unknown>): string {
  const blocking = record['blocking']
  if (!Array.isArray(blocking)) return ''
  return blocking.filter((item): item is string => typeof item === 'string').join('、')
}

function verdictLabel(verdict: string): string {
  if (verdict === 'pass') return '通过'
  if (verdict === 'block') return '阻断'
  return verdict === '' ? '未知' : verdict
}

function deliveryEvidence(source: Record<string, unknown>): string {
  const material = materialLabelOf(source)
  const record = nestedOf(source, 'deployment')
  if (record === null) {
    return material === ''
      ? `${STAGE_LABELS.delivery}：尚无已登记部署意图`
      : `${STAGE_LABELS.delivery}：${material}，尚无已登记部署意图`
  }
  const latest = nestedOf(record, 'latest')
  const verified = numberOr(record, 'verified', 0)
  const pending = numberOr(record, 'pending', 0)
  const target = latest === null ? '' : textOf(latest, 'targetId')
  const state = latest === null ? '' : textOf(latest, 'state')
  const head = `${STAGE_LABELS.delivery}：已核对 ${verified} 个目标、待核对 ${pending} 个；最近 ${target} 状态 ${state}`
  const parts = [head]
  if (verified > 0) parts.push('缺少当前运行观测')
  if (material !== '') parts.push(material)
  return parts.join('；')
}

function materialLabelOf(source: Record<string, unknown>): string {
  const record = nestedOf(source, 'material')
  if (record === null) return ''
  const candidate = shortDigestOf(textOf(record, 'candidateSha256'))
  if (candidate === '') return ''
  const recordedAt = textOf(record, 'recordedAt')
  return recordedAt === ''
    ? `交付材料候选 ${candidate}`
    : `交付材料候选 ${candidate}（${recordedAt}）`
}

function opsEvidence(source: Record<string, unknown>): string {
  const raw: readonly unknown[] = Array.isArray(source['opsEvents']) ? source['opsEvents'] : []
  if (raw.length === 0) return `${STAGE_LABELS.ops}：尚无关联的运维事件`
  const records = raw.map((event) =>
    typeof event === 'object' && event !== null && !Array.isArray(event) ? entriesOf(event) : {},
  )
  const latest = records.reduce((best, item) =>
    textOf(item, 'updatedAt') > textOf(best, 'updatedAt') ? item : best,
  )
  const eventId = textOf(latest, 'eventId')
  if (eventId === '') return `${STAGE_LABELS.ops}：${raw.length} 条`
  return `${STAGE_LABELS.ops}：${raw.length} 条，最近 ${eventId} 状态 ${textOf(latest, 'state')}（${textOf(latest, 'updatedAt')}）`
}

const STAGE_EVIDENCE: Readonly<Record<QueryStage, (source: Record<string, unknown>) => string>> = {
  product: productEvidence,
  development: developmentEvidence,
  verification: verificationEvidence,
  delivery: deliveryEvidence,
  ops: opsEvidence,
  unknown: () => '',
}

/**
 * 按阶段给出一行证据摘要；记录里没有的材料明确写成缺失，不推断结论。
 * 数据来自会话视图，因此只反映本会话可见的需求。
 */
export function stageEvidenceOf(source: Record<string, unknown>, stage: QueryStage): string {
  return STAGE_EVIDENCE[stage](source)
}
