import { h } from './runtime'
import { Chip } from './shared'
import { formatMoment, shortSha } from './shared'

function hasText(value: string | null | undefined): value is string {
  return value !== null && value !== undefined && value !== ''
}
function textOr(value: string | null | undefined, fallback: string): string {
  return hasText(value) ? value : fallback
}
export const NS = 'forgeloop-board'
export const BOARD_PATH = '/api/forgeloop/board'
/** 与服务端 TERMINAL_STATUSES 保持一致：committed 也是终态，不再算“进行中”。 */
export const TERMINAL_STATUSES = new Set(['committed', 'accepted', 'rejected', 'cancelled'])
/** 一级页面顺序：工作台（复用 hierarchy 入口）、产品、度量、运维。 */
export const PAGE_VIEWS = ['hierarchy', 'product', 'reliability', 'ops']
/** 页面请求的默认条数；服务端上限同为 100。 */
export const BOARD_LIMIT = 100
/** 待办队列每页条数；服务端另有 1..100 的校验。 */
export const QUEUE_PAGE_SIZE = 20
export const STAGE_ACTION_ORDER: Record<string, readonly string[]> = {
  all: ['plan', 'retry-analysis', 'approve', 'advance', 'requeue', 'verify'],
  product: ['plan', 'retry-analysis'],
  development: ['approve', 'advance', 'requeue'],
  verification: ['verify'],
}
export const STAGE_ACTIONS = new Set(Object.values(STAGE_ACTION_ORDER).flat())
export const STAGE_ACTION_LABEL: Record<string, string> = {
  plan: 'stage.action.plan',
  approve: 'stage.action.approve',
  advance: 'stage.action.advance',
  verify: 'stage.action.verify',
  requeue: 'stage.action.requeue',
  'retry-analysis': 'stage.action.retryAnalysis',
}
export function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : []
}
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
export function stageActionsFor(actions: readonly string[] | undefined, stage: string) {
  if (!actions) return []
  const available = actions
  return (STAGE_ACTION_ORDER[stage] || []).filter((action: string) => available.includes(action))
}
export function isTerminalStatus(status: string) {
  return TERMINAL_STATUSES.has(status)
}
export function filterRequirements(
  requirements: readonly RequirementView[],
  filter: string,
  issues: readonly IssueView[],
) {
  if (filter === 'active')
    return requirements.filter(
      (requirement: RequirementView) =>
        !isTerminalStatus(requirement.status) && requirement.status !== 'draft',
    )
  if (filter === 'attention') {
    return requirements.filter(
      (requirement: RequirementView) =>
        ['plan_proposed', 'blocked', 'executing'].includes(requirement.status) ||
        issues.some((issue: IssueView) => issue.reqId === requirement.reqId),
    )
  }
  if (filter === 'draft') {
    return requirements.filter((requirement: RequirementView) => requirement.status === 'draft')
  }
  return requirements
}
/** 取消需求的任务仍保留为历史，但不计入“已交付/总数”进度。 */
export function tasksForProgress(requirement: RequirementView, tasks: readonly TaskView[]) {
  return requirement.status === 'cancelled' ? [] : tasks
}
/** 终态需求只展示最终状态，不再回放历史批准/评审/验证警告。 */
export function showsLegacyGateWarnings(status: string) {
  return !isTerminalStatus(status)
}
export function searchScopeText(t: Translator, limit = BOARD_LIMIT) {
  return t('overview.searchScope', { limit })
}
/** 需求树里用短身份，完整 reqId 仍保留在详情与面包屑。 */
export function shortReqId(reqId: string) {
  const text = reqId || ''
  const at = text.lastIndexOf('-')
  return at >= 0 ? '…' + text.slice(at + 1) : text
}
/**
 * 待办行：服务端聚合好的条目只做展示映射，客户端不再二次聚合。
 * 影响对象优先用任务目标，其次需求标题；缺失时保留原身份。
 */
export function attentionRows(
  t: Translator,
  items: readonly IssueView[],
): readonly AttentionRowView[] {
  return items.map((item) => ({
    key: item.issueId,
    priorityLabel: t(
      item.priority === 'blocked' ? 'queue.priority.blocked' : 'queue.priority.input',
    ),
    reason: item.title,
    detail: item.detail ?? '',
    target: hasText(item.taskId)
      ? textOr(item.taskGoal, item.taskId)
      : textOr(item.requirementTitle, item.reqId),
    stage: hasText(item.taskId) ? t('wb.task') : t('wb.requirement'),
    tone: item.severity === 'blocking' ? 'error' : 'warn',
    actionLabel: t(hasText(item.taskId) ? 'queue.openTask' : 'queue.openRequirement'),
    reqId: item.reqId,
    taskId: item.taskId ?? '',
  }))
}
export function libraryTypes(entries: readonly LibraryEntryView[]) {
  const values = new Set()
  for (const entry of entries) {
    if (hasText(entry.type)) values.add(entry.type)
  }
  return [...values].sort()
}
function libraryStatusMatches(entry: LibraryEntryView, status: string) {
  if (status === 'all') return true
  if (status === 'current') return entry.status !== 'superseded'
  return entry.status === status
}
export function filterLibraryEntries(entries: readonly LibraryEntryView[], filter: FilterView) {
  const query = filter.query || ''.trim().toLowerCase()
  const status = filter.status || 'current'
  const topic = filter.topic || 'all'
  const domain = filter.domain || 'all'
  const type = filter.type || 'all'
  return entries.filter(
    (entry) =>
      libraryStatusMatches(entry, status) &&
      (topic === 'all' || (entry.topics || []).includes(topic)) &&
      (domain === 'all' || entry.domain === domain) &&
      (type === 'all' || entry.type === type) &&
      (!query || `${entry.title || ''}\n${entry.summary ?? ''}`.toLowerCase().includes(query)),
  )
}
export function libraryTopicDirectory(
  entries: readonly LibraryEntryView[],
  nodes: readonly LibraryTopicView[],
) {
  const counts = new Map<string, number>(nodes.map((node: LibraryTopicView) => [node.id, 0]))
  let unclassified = 0
  for (const entry of entries) {
    if (counts.has(entry.domain)) counts.set(entry.domain, (counts.get(entry.domain) ?? 0) + 1)
    else unclassified += 1
  }
  const roots = nodes
    .filter((node: LibraryTopicView) => !hasText(node.parent))
    .map((node: LibraryTopicView) => {
      const children = nodes
        .filter((child: LibraryTopicView) => child.parent === node.id)
        .map((child: LibraryTopicView) => ({
          ...child,
          count: counts.get(child.id),
        }))
      return {
        ...node,
        children,
        count: children.reduce(
          (count: number, child) => count + (child.count ?? 0),
          counts.get(node.id) ?? 0,
        ),
      }
    })
  return { roots, unclassified }
}
export function filterLibraryTopic(
  entries: readonly LibraryEntryView[],
  nodes: readonly LibraryTopicView[],
  selected: string,
) {
  if (selected === '*') return entries
  if (selected === '') {
    const assigned = new Set(nodes.map((node: LibraryTopicView) => node.id))
    return entries.filter((entry: LibraryEntryView) => !assigned.has(entry.domain))
  }
  const included = new Set(
    nodes
      .filter((node: LibraryTopicView) => node.id === selected || node.parent === selected)
      .map((node: LibraryTopicView) => node.id),
  )
  return entries.filter((entry: LibraryEntryView) => included.has(entry.domain))
}
/** 小于 5 个样本时不把比率判成红/绿，统一标为“样本不足”。 */
export function reliabilityRateTone(rate: RateView | null | undefined, threshold: number) {
  if (!rate) return 'idle'
  if (typeof rate.rate !== 'number') return 'idle'
  if ((rate.total ?? 0) < 5) return 'warn'
  if (rate.rate >= threshold) return 'success'
  return rate.rate >= threshold - 10 ? 'warn' : 'error'
}
function focusForAction(t: Translator, actions: readonly string[]) {
  if (actions.includes('plan')) return { tone: 'brand', text: t('focus.plan') }
  if (actions.includes('approve')) return { tone: 'brand', text: t('focus.approve') }
  if (actions.includes('advance')) return { tone: 'brand', text: t('focus.advance') }
  if (actions.includes('verify')) return { tone: 'brand', text: t('focus.verify') }
  if (actions.includes('deploy')) return { tone: 'success', text: t('focus.deploy') }
  if (actions.includes('build')) return { tone: 'brand', text: t('focus.build') }
  if (actions.includes('requeue')) return { tone: 'warn', text: t('focus.requeue') }
  if (actions.includes('retry-analysis')) return { tone: 'warn', text: t('focus.analyze') }
  return null
}
function focusForStatus(t: Translator, status: string) {
  if (status === 'accepted') return { tone: 'success', text: t('focus.accepted') }
  if (status === 'committed') return { tone: 'success', text: t('focus.committed') }
  if (status === 'blocked') return { tone: 'error', text: t('focus.blocked') }
  if (status === 'analysis_failed' || status === 'awaiting_clarification') {
    return { tone: 'warn', text: t('focus.needsInput') }
  }
  return { tone: 'idle', text: t('focus.running') }
}
/** 需求焦点：把状态、动作与阻断归纳成一句话，放在标题下方。 */
export function requirementFocus(t: Translator, requirement: RequirementView) {
  if (requirement.status === 'cancelled') return null
  return focusForAction(t, requirement.actions ?? []) ?? focusForStatus(t, requirement.status)
}
function coverageBelowThreshold(
  coverage: ReliabilityContract.ReliabilityCoverage,
  key: keyof ReliabilityContract.CoveragePercentages,
) {
  return (coverage[key] ?? 0) < coverage.thresholds[key]
}
/** 质量结论：把快照可用性、门禁/测试/覆盖率失败归成一个可读状态。 */
export function reliabilityVerdict(
  report: ReliabilityContract.ReliabilityReportView | null | undefined,
) {
  const snapshot = report?.snapshot
  if (!snapshot) return { tone: 'idle', code: 'missing' }
  const availability = snapshot.availability
  if (availability === 'missing') return { tone: 'idle', code: 'missing' }
  if (availability === 'invalid') return { tone: 'error', code: 'invalid' }
  const gates = snapshot.gates
  const failedGates = gates.filter(
    (gate: ReliabilityContract.ReliabilityGate) => gate.status === 'fail',
  ).length
  const tests = snapshot.tests || null
  const failedTests = tests ? Number(tests.failed) || 0 : 0
  const coverage = snapshot.coverage || null
  const lowCoverage = coverage
    ? (['lines', 'statements', 'functions', 'branches'] as const).filter((key) =>
        coverageBelowThreshold(coverage, key),
      ).length
    : 0
  if (failedGates > 0 || failedTests > 0 || lowCoverage > 0) {
    return { tone: 'error', code: 'failed', failedGates, failedTests, lowCoverage }
  }
  if (availability === 'stale') return { tone: 'warn', code: 'stale' }
  return { tone: 'success', code: 'pass' }
}
/**
 * 业务要点与验收的对应：按分析里的 BP 编号分组。
 * 没有 point_ids 的验收归为“尚未关联”，保留原文而不猜测归属。
 */
export function businessPointRows(analysis: AnalysisView | null, planTasks: readonly TaskView[]) {
  const points = analysis?.businessPoints ?? []
  const acceptance = analysis?.acceptanceItems ?? []
  const tasks = planTasks
  const rows = points.map((point: PointView) => ({
    id: point.id,
    text: point.behavior ?? '',
    acceptance: acceptance
      .filter((item: ItemView) => (item.pointIds || []).includes(point.id))
      .map((item: ItemView) => textOr(item.then, item.when ?? '')),
    covers: tasks
      .filter((task) => (task.covers ?? []).includes(point.id))
      .map((task) => task.taskId),
  }))
  const unlinked = acceptance
    .filter((item: ItemView) => !(item.pointIds || []).length)
    .map((item: ItemView) => textOr(item.then, item.when ?? ''))
  return { rows, unlinked }
}
/**
 * 三列阶段状态：只根据已有记录判读，读取中、失败与无记录分别呈现。
 * 状态词与颜色由同一 tone 决定，不把未采集写成通过。
 */
export function stageStatuses(
  t: Translator,
  requirement: RequirementView,
  tasks: readonly TaskView[],
  detail: DetailStateView,
) {
  const phase = detail.phase ? detail.phase : 'idle'
  const data = detail.data || {}
  if (phase === 'idle' || phase === 'loading') {
    return {
      product: { tone: 'idle', label: t('stage.loading') },
      development: { tone: 'idle', label: t('stage.loading') },
      verification: { tone: 'idle', label: t('stage.loading') },
    }
  }
  if (phase === 'error') {
    return {
      product: { tone: 'error', label: t('wb.error') },
      development: { tone: 'error', label: t('wb.error') },
      verification: { tone: 'error', label: t('wb.error') },
    }
  }
  const analysis = data.analysis || null
  const activity = data.analysisActivity ?? []
  const latestAttempt = activity[activity.length - 1] || null
  const product = (() => {
    if (analysis) return { tone: 'success', label: t('stage.product.ready') }
    if (requirement.status === 'awaiting_clarification') {
      return { tone: 'warn', label: t('stage.product.clarify') }
    }
    if (latestAttempt && latestAttempt.outcome === 'failed') {
      return { tone: 'error', label: t('stage.product.failed') }
    }
    return { tone: 'idle', label: t('stage.product.empty') }
  })()
  const development = (() => {
    if (requirement.status === 'cancelled') {
      return { tone: 'idle', label: t('stage.dev.cancelled') }
    }
    const list = tasks
    if (list.length === 0) return { tone: 'idle', label: t('stage.dev.planning') }
    const delivered = list.filter((task) => task.state === 'delivered').length
    if (delivered === list.length) return { tone: 'success', label: t('stage.dev.delivered') }
    if (list.some((task) => task.state === 'failed')) {
      return { tone: 'error', label: t('stage.dev.failed') }
    }
    if (list.some((task) => task.state === 'blocked')) {
      return { tone: 'error', label: t('stage.dev.blocked') }
    }
    if (list.some((task) => task.state === 'running')) {
      return { tone: 'brand', label: t('stage.dev.running') }
    }
    return { tone: 'idle', label: t('stage.dev.pending') }
  })()
  const verification = data.verification
  const verificationStatus = (() => {
    if (!verification) return { tone: 'idle', label: t('stage.verify.none') }
    if (verification.fresh === false) return { tone: 'warn', label: t('stage.verify.stale') }
    if (verification.verdict === 'pass') {
      return { tone: 'success', label: t('stage.verify.pass') }
    }
    return { tone: 'error', label: t('stage.verify.block') }
  })()
  return { product, development, verification: verificationStatus }
}
/**
 * 当前验证结论对应的那一次尝试：按候选与记录时间定位。展开历史证据时用它，
 * 列表里即使已有更新的尝试也不改位置；找不到对应记录时返回 null，不拿最近一轮冒充。
 */
export function referencedVerificationAttempt(detail: DetailStateView): VerificationAttempt | null {
  const data = detail.data || {}
  const verification = data.verification
  if (!verification) return null
  const candidate = verification.candidateSha256 ?? ''
  if (candidate === '') return null
  const expectedAt = verification.verifiedAt ?? ''
  const activity = data.verificationActivity ?? []
  const matches = activity.filter(
    (attempt) =>
      attempt.candidateSha256 === candidate &&
      (expectedAt === '' || attempt.verifiedAt === expectedAt),
  )
  return matches[matches.length - 1] ?? null
}
function verificationAttemptKey(attempt: VerificationAttempt): string {
  if (hasText(attempt.attemptId)) return attempt.attemptId
  return `${attempt.candidateSha256 ?? ''}:${String(attempt.attemptNumber)}`
}
/**
 * 当前候选之外的最近验证异常：只引用记录里能确认的失败分类与阻塞原因，
 * 与“尚无结论”并存显示，不改写成“验证未通过”。
 */
export function verificationAnomaly(detail: DetailStateView) {
  const data = detail.data || {}
  const activity = data.verificationActivity ?? []
  const latest = activity[activity.length - 1]
  if (!latest) return null
  const current = data.verification
  if (current && current.candidateSha256 === latest.candidateSha256) return null
  return {
    blocking: latest.blocking ?? [],
    failureKind: latest.failureKind ?? '',
    verifiedAt: latest.verifiedAt ?? '',
  }
}
/** 验证场景与结论：报告只有场景文字时留在候选层级，不冒充业务要点覆盖。 */
export function verificationScenarioRows(detail: DetailStateView) {
  const data = detail.data || {}
  const verification = data.verification || null
  const scenarios = verification?.scenarios ?? []
  return scenarios.map((scenario: { scenario?: string; status?: string; evidence?: string }) => ({
    name: scenario.scenario,
    status: scenario.status,
    evidence: scenario.evidence ?? '',
  }))
}
/** 阶段活动窗口：产品分析与验证尝试的公开记录，不展示推理与原始日志。 */
export function StageActivity(props: {
  t: Translator
  stage: string
  detail?: DetailStateView | null | undefined
}) {
  const t = props.t
  const stage = props.stage
  const detail = props.detail ?? { phase: 'idle', data: null, error: '' }
  const data = detail.data || {}
  const attempts =
    stage === 'product'
      ? Array.isArray(data.analysisActivity)
        ? data.analysisActivity
        : []
      : Array.isArray(data.verificationActivity)
        ? data.verificationActivity
        : []
  const referenced = stage === 'product' ? null : referencedVerificationAttempt(detail)
  const referencedKey = referenced === null ? '' : verificationAttemptKey(referenced)
  return h(
    'div',
    { className: 'flb-stage-activity' },
    detail.phase === 'error'
      ? h('div', { className: 'flb-error-inline', role: 'alert' }, detail.error || t('wb.error'))
      : null,
    attempts.length === 0
      ? h(
          'div',
          { className: 'flb-stage-activity-empty' },
          h('div', null, t('stage.activity.empty')),
          h('div', { className: 'flb-muted' }, t('stage.activity.emptyHint')),
        )
      : h(
          'ol',
          { className: 'flb-stage-activity-list' },
          attempts
            .slice()
            .reverse()
            .map((attempt: AnalysisAttempt & VerificationAttempt, index: number) =>
              stage === 'product'
                ? h(AnalysisAttemptRow, {
                    t,
                    key: `a-${String(attempt.attempt)}-${String(index)}`,
                    attempt,
                  })
                : h(VerificationAttemptRow, {
                    t,
                    key: `v-${String(hasText(attempt.attemptId) ? attempt.attemptId : index)}-${String(index)}`,
                    attempt,
                    located:
                      referencedKey !== '' && verificationAttemptKey(attempt) === referencedKey,
                  }),
            ),
        ),
  )
}
export function AnalysisAttemptRow(props: { t: Translator; attempt: AnalysisAttempt }) {
  const t = props.t
  const attempt = props.attempt
  const outcomeKey = `stage.activity.outcome.${String(attempt.outcome)}`
  const outcomeLabel = t(outcomeKey)
  const tone =
    attempt.outcome === 'failed' ? 'error' : attempt.outcome === 'stale' ? 'warn' : 'success'
  return h(
    'li',
    { className: 'flb-activity-row', 'data-tone': tone },
    h(
      'div',
      { className: 'flb-activity-head' },
      h(
        'span',
        { className: 'flb-activity-title' },
        t('stage.activity.attempt', { attempt: attempt.attempt }),
      ),
      h(Chip, { tone }, outcomeLabel === outcomeKey ? String(attempt.outcome) : outcomeLabel),
      h(
        'span',
        { className: 'flb-muted' },
        `v${String(attempt.requirementVersion)} · ${String(attempt.kind)} · ${formatMoment(attempt.createdAt)}`,
      ),
    ),
    hasText(attempt.detail) ? h('p', { className: 'flb-activity-text' }, attempt.detail) : null,
    Array.isArray(attempt.toolCalls) && attempt.toolCalls.length > 0
      ? h(
          'div',
          { className: 'flb-activity-tools' },
          h('span', { className: 'flb-muted' }, t('stage.activity.tools')),
          attempt.toolCalls.map((name: string) =>
            h('span', { className: 'flb-chip', key: name }, name),
          ),
        )
      : null,
    hasText(attempt.model)
      ? h('div', { className: 'flb-muted' }, t('stage.activity.model', { model: attempt.model }))
      : null,
  )
}
export function VerificationAttemptRow(props: {
  t: Translator
  attempt: VerificationAttempt
  located?: boolean
}) {
  const t = props.t
  const attempt = props.attempt
  const blocking = attempt.blocking ?? []
  const located = props.located === true
  return h(
    'li',
    {
      className: 'flb-activity-row',
      'data-tone': attempt.verdict === 'pass' ? 'success' : 'error',
      'data-located': located ? 'true' : 'false',
    },
    h(
      'div',
      { className: 'flb-activity-head' },
      h(
        'span',
        { className: 'flb-activity-title' },
        t('stage.activity.attempt', { attempt: attempt.attemptNumber }),
      ),
      located
        ? h('span', { className: 'flb-activity-located' }, t('stage.activity.located'))
        : null,
      h(
        Chip,
        { tone: attempt.verdict === 'pass' ? 'success' : 'error' },
        t(
          attempt.verdict === 'pass'
            ? 'stage.activity.verdict.pass'
            : 'stage.activity.verdict.block',
        ),
      ),
      h(
        'span',
        { className: 'flb-muted' },
        `v${String(attempt.planVersion)} · ${shortSha(attempt.candidateSha256 ?? '')} · ${formatMoment(attempt.verifiedAt)}`,
      ),
    ),
    hasText(attempt.failureKind)
      ? h(
          'div',
          { className: 'flb-muted' },
          `${t('stage.activity.failureKind')}：${attempt.failureKind}`,
        )
      : null,
    blocking.length > 0
      ? h(
          'div',
          { className: 'flb-activity-blocking' },
          h('div', { className: 'flb-label' }, t('stage.activity.blocking')),
          h(
            'ul',
            { className: 'flb-bullets' },
            blocking.map((reason: string, index: number) => h('li', { key: index }, reason)),
          ),
        )
      : null,
    hasText(attempt.sessionId)
      ? h('div', { className: 'flb-muted' }, `${t('wb.session')}：${attempt.sessionId}`)
      : null,
  )
}
export const zh = {
  'view.label': '天工',
  'page.title': '天工',
  'page.subtitle': '{project} · 更新于 {time}',
  'page.refresh': '刷新',
  'page.loading': '正在读取记录…',
  'page.retry': '重试',
  'page.empty': '这个项目还没有需求记录。',
  'page.footer': '交互式看板：已准入需求自动推进；停止、取消、重试、构建与上线保持显式动作。',
  'build.version': '运行 {version}',
  'build.started': '启动于 {time}',
  'build.client': '客户端 {sha}',
  'build.sourceMatch': '与源码一致',
  'build.sourceMismatch': '界面与源码不一致',
  'build.sourceSha': '源码 {sha}',
  'build.missing': '运行版本未记录',
  'page.project': '{project}',
  'page.readAt': '上次读取 {time}',
  'focus.deploy': '可以核对上线',
  'focus.build': '可以构建候选安装包',
  'focus.plan': '可生成任务包进入研发',
  'focus.approve': '任务包待批准',
  'focus.advance': '已批准，可执行任务',
  'focus.verify': '任务已交付，可运行验证',
  'focus.requeue': '任务失败后可重新执行',
  'focus.analyze': '分析失败，可重新分析',
  'focus.accepted': '已验收',
  'focus.committed': '已完成并提交',
  'focus.blocked': '需求被阻塞',
  'focus.needsInput': '等待澄清或人工输入',
  'focus.running': '正在推进',
  'reliability.verdict.missing': '质量快照未采集',
  'reliability.verdict.missingHint': '运行 make reliability-report 生成门禁、覆盖率与变异数据。',
  'reliability.verdict.invalid': '质量快照不可读',
  'reliability.verdict.invalidHint': '快照存在但无法解析；查看告警或重新生成。',
  'reliability.verdict.failed': '质量门禁未通过',
  'reliability.verdict.failedHint':
    '门禁失败 {gates} 项、测试失败 {tests} 项、覆盖率低于门槛 {coverage} 项。',
  'reliability.verdict.gatesPart': '门禁失败 {count} 项',
  'reliability.verdict.testsPart': '测试失败 {count} 项',
  'reliability.verdict.coveragePart': '覆盖率低于门槛 {count} 项',
  'reliability.verdict.join': '、',
  'reliability.verdict.stale': '质量快照已过期',
  'reliability.verdict.staleHint': '快照落后于当前提交；结论仅作参考。',
  'reliability.verdict.pass': '质量门禁通过',
  'reliability.verdict.passHint': '门禁、测试与覆盖率均达到当前门槛。',
  'reliability.sampleSmall': '样本不足（n={count}）',
  'action.approve': '批准任务包',
  'action.advance': '推进任务',
  'action.plan': '重新生成任务包',
  'action.planHelp': '实现前评审缺失或阻断时重新生成任务包；新任务包仍需评审与批准。',
  'action.verify': '独立验证',
  'action.verifyHelp': '对全部已交付任务的固定候选执行验证计划，通过后才能验收。',
  'action.cancel': '取消需求',
  'action.busy': '处理中…',
  'action.approved': '任务包已批准',
  'action.advanced': '已受理推进请求',
  'action.planned': '已受理重新生成任务包请求',
  'action.verified': '已受理独立验证请求',
  'action.requeue': '重新执行',
  'action.requeueHelp': '任务失败后重新排队一次执行；任务包不变、失败额度照常累计。',
  'action.requeued': '已重新排队执行',
  'action.requeueBlocked': '暂不能重新执行',
  'action.extendBudget': '延长工时',
  'action.extendBudgetHelp': '延长该需求的执行工时；只加上限、不清零已消耗，延长后可重新执行。',
  'action.extendBudgetPrompt': '延长多少小时？（0.5–24；输入 MAX 表示不限）',
  'action.extendedBudget': '已延长工时',
  'action.grantRounds': '追加授权',
  'action.grantRoundsHelp': '失败轮次额度用尽后追加一份授权；累计失败保留，不清零。',
  'action.grantedRounds': '已追加授权',
  'action.retryAnalysis': '重新分析',
  'action.retryAnalysisHelp': '产品分析失败后重新排队一次分析；不改需求版本，失败记录保留。',
  'action.retryAnalysisQueued': '已受理重新分析',
  'action.build': '构建安装包',
  'action.buildHelp': '只从已通过验证的候选工作区构建安装包；验收后才能构建。',
  'action.built': '候选包已构建',
  'action.deploy': '核对上线',
  'action.deployHelp': '安装后核对安装文件、运行版本、需求模块与业务记录。',
  'action.deployPrompt': '输入目标 DSH profile 名称（例如 web）：',
  'action.deployed': '上线核对通过',
  'action.cancelled': '需求已取消',
  'error.transport': '当前页面没有连接服务，无法读取看板。',
  'error.request': '读取看板失败。',
  'filter.all': '全部',
  'filter.active': '进行中',
  'filter.accepted': '已验收',
  'column.requirements': '需求',
  'column.tasks': '任务',
  'column.issues': '问题',
  'summary.requirements': '需求 {count}',
  'summary.active': '进行中 {count}',
  'summary.tasks': '任务 {count}',
  'summary.delivered': '已交付 {count}',
  'summary.issues': '问题 {count}',
  'summary.blocking': '阻断 {count}',
  'status.draft': '草稿',
  'status.analysis_pending': '等待分析',
  'status.analysis_failed': '产品分析失败',
  'status.awaiting_clarification': '待澄清',
  'status.blocked': '阻塞',
  'status.specified': '已澄清',
  'status.developing': '研发中',
  'status.awaiting_dev_session': '等待研发会话',
  'status.verifying': '验证中',
  'status.committed': '已提交',
  'status.plan_proposed': '待批准',
  'status.approved': '已批准',
  'status.executing': '执行中',
  'status.accepted': '已验收',
  'status.rejected': '已驳回',
  'status.cancelled': '已取消',
  'task.delivered': '已交付',
  'task.pending': '待执行',
  'task.running': '执行中',
  'task.lastActivity': '最后活动 {time}',
  'task.detail': '任务执行详情',
  'task.open': '查看执行过程',
  'task.activity': 'Agent 执行过程',
  'task.noActivity': '暂无活动记录',
  'task.files': '文件',
  'task.acceptance': '验收标准',
  'task.testCommand': '测试命令',
  'task.testLog': '正式测试日志',
  'task.close': '关闭',
  'task.runningTask': '正在执行：{taskId} · {goal} · 最后活动 {time}',
  'task.failed': '失败',
  'task.blocked': '阻塞',
  'task.awaiting_user': '待决定',
  'task.failureReason': '失败原因',
  'task.solution': '解决方案',
  'task.retry': '重试任务',
  'task.retrying': '排队中…',
  'task.retryQueued': '已受理重试请求，等待宿主执行。',
  'task.retryHelp': '重试只重排一次推进：保留失败轮次、证据与批准，不清零。',
  'task.failureRounds': '失败轮次',
  'issue.clarification': '待澄清',
  'issue.blocked': '阻塞',
  'issue.failure_round': '失败轮次',
  'issue.request': '请求',
  'issue.approval': '待批准',
  'issue.severity.blocking': '阻断',
  'issue.severity.attention': '需关注',
  'requirement.version': '需求 v{version}',
  'requirement.plan': '任务包 v{plan}',
  'requirement.noPlan': '未规划',
  'requirement.progress': '{delivered}/{total} 已交付',
  'requirement.approved': '已批准',
  'requirement.approvalAdmitted': '系统准入',
  'requirement.approvalMissing': '未批准',
  'requirement.approvalStale': '批准过期',
  'requirement.planReviewMissing': '未评审',
  'requirement.planReviewPassed': '评审通过',
  'requirement.planReviewBlocked': '评审阻断',
  'requirement.verificationMissing': '未验证',
  'requirement.verificationPassed': '验证通过',
  'requirement.verificationBlocked': '验证阻断',
  'requirement.verificationStale': '验证过期',
  'requirement.failureRounds': '失败轮次 {count}（剩余 {remaining}）',
  'requirement.failureRoundsUnlimited': '失败轮次 {count}（额度 MAX）',
  'requirement.expand': '展开详情',
  'requirement.collapse': '收起详情',
  'task.meta': '{reqId} · 任务包 v{plan}',
  'task.goal': '{taskId} · {goal}',
  'issue.meta': '{reqId} · {kind}',
  'empty.requirements': '没有需求记录',
  'empty.tasks': '还没有任务包',
  'empty.issues': '没有待处理问题',
  'detail.loading': '正在读取需求详情…',
  'detail.error': '读取需求详情失败。',
  'detail.goal': '分析目标',
  'detail.noAnalysis': '尚未分析',
  'detail.clarifications': '待澄清',
  'detail.acceptance': '验收标准',
  'detail.tasks': '任务状态',
  'detail.approval': '批准',
  'detail.approvedBy': '{by} 于 {at} 批准任务包 v{plan}',
  'detail.notApproved': '任务包未批准或批准已过期；不能推进',
  'detail.failures': '失败轮次',
  'detail.requests': '待处理请求',
  'detail.noRequests': '没有待处理请求',
  'node.intake.req': '需求 {reqId}',
  'node.intake.status': '已收到你的需求，我来梳理。',
  'node.intake.duplicate': '这份需求已经收到，继续使用原来的记录。',
  'node.intake.revised': '已收到修订，接着处理这条需求。',
  'node.analysis.title': '我先整理了一下你的需求。',
  'node.analysis.problemIntro': '我梳理了问题现象，以及怎么确认修好了。',
  'node.analysis.details': '查看需求说明',
  'node.analysis.version': '分析 v{analysisVersion} · 需求 v{requirementVersion}',
  'kind.requirement': '需求',
  'kind.problem': '问题',
  'detail.analysisKind': '输入类型',
  'node.analysis.prototype': '原型演练',
  'node.analysis.scopeList': '本次范围内',
  'node.analysis.scenarios': '业务场景',
  'node.analysis.rules': '业务规则',
  'node.analysis.exceptions': '异常与边界',
  'node.analysis.nonGoals': '非目标',
  'node.analysis.acceptance': '验收标准',
  'node.analysis.clarifications': '待澄清',
  'node.analysis.meta': '模型 {model} · 提示词 {promptVersion}',
  'node.error.title': '需求受理失败。',
  'node.error.analysisTitle': '产品分析失败。',
  'node.error.reviewTitle': '评审失败。',
  'node.error.details': '查看关联需求',
  'node.error.req': '需求 {reqId}',
  'node.clarification.title': '查看当时提出的问题',
  'node.clarification.questions': '需要回答',
  'node.answer.title': '已收到你的回答。',
  'chat.draft': '「{title}」在等候整理需求说明。',
  'chat.specified': '「{title}」的需求说明已整理好。',
  'chat.clarify': '关于「{title}」，我还想确认下面的问题。',
  'chat.backgroundUpdate': '后台更新',
  'chat.backgroundUpdateHint': '以下是需求自身的推进，不是本次查询的回执。',
  'chat.backgroundProgress': '需求 {reqId}「{title}」当前阶段：{stage}。',
  'chat.backgroundStage': '需求 {reqId}「{title}」的阶段由「{previousStage}」变为「{stage}」。',
  'chat.progress': '「{title}」当前进度为「{status}」。',
  'chat.seeProgress': '可以在「天工」查看进展。',
  'chat.currentSummary': '查看需求摘要',
  'chat.otherProgress': '查看其他需求进展',
  'chat.progressUnavailable': '暂时读不到需求进展，可以稍后再看。',
  'chat.reply': '回复这个问题',
  'chat.replyChecking': '正在核对问题…',
  'chat.reply.ready': '已在输入框填好回复对象，写下回答后发送。',
  'chat.reply.manual': '可以把下方内容放到输入框开头，再写下回答。现有草稿已保留。',
  'chat.reply.changed': '这个问题可能已更新，请查看最新提问。',
  'chat.reply.failed': '暂时读不到这个问题，可以再试一次。',
  'chat.replyTarget': '正在回答：{reqId} · {questionId}',
  'chat.replyTargetRemove': '移除引用',
  'chat.newRequirement': '想提另一条需求时，在输入框以「新需求：」开头。',
  'node.dialogue.query': '本次查询结果',
  'node.dialogue.discussion': '本轮按讨论处理',
  'node.dialogue.statement': '本轮按对话处理',
  'node.dialogue.compound': '本轮包含多项内容',
  'node.dialogue.evidence': '依据',
  'node.dialogue.missing': '缺少当前运行观测',
  'node.plan.title': '研发方案已整理好。',
  'node.plan.summary': '我把这条需求拆成了 {count} 项研发任务。',
  'node.plan.details': '查看方案和任务',
  'node.plan.version': '任务包 v{planVersion} · 需求 v{requirementVersion}',
  'node.plan.approach': '实施方案',
  'node.plan.risks': '风险',
  'node.plan.files': '文件',
  'node.plan.depends': '依赖',
  'node.plan.verification': '验证任务',
  'node.plan.busy': '处理中…',
  'node.plan.stop': '停止需求',
  'node.plan.stopped': '已请求停止',
  'node.plan.candidate': '候选产物 SHA-256',
  'node.plan.review': '实现前评审',
  'node.plan.verificationState': '独立验证',
  'node.plan.verificationMissing': '全部任务已交付，但尚未独立验证。',
}
export const en = {
  'view.label': 'Forge',
  'page.title': 'Forge',
  'page.subtitle': '{project} · updated {time}',
  'page.refresh': 'Refresh',
  'page.loading': 'Reading records…',
  'page.retry': 'Retry',
  'page.empty': 'No requirements yet.',
  'page.footer':
    'Interactive board: admitted requirements advance automatically; stop, cancel, retry, build and deploy remain explicit actions.',
  'build.version': 'Running {version}',
  'build.started': 'started {time}',
  'build.client': 'client {sha}',
  'build.sourceMatch': 'matches source',
  'build.sourceMismatch': 'UI differs from source',
  'build.sourceSha': 'source {sha}',
  'build.missing': 'running version not recorded',
  'page.project': '{project}',
  'page.readAt': 'Read at {time}',
  'focus.deploy': 'Ready to verify deployment',
  'focus.build': 'Ready to build a candidate package',
  'focus.plan': 'Ready to plan development',
  'focus.approve': 'Task plan awaiting approval',
  'focus.advance': 'Approved; ready to execute tasks',
  'focus.verify': 'Tasks delivered; ready to verify',
  'focus.requeue': 'Task failed; retry when ready',
  'focus.analyze': 'Analysis failed; retry analysis',
  'focus.accepted': 'Accepted',
  'focus.committed': 'Committed',
  'focus.blocked': 'Requirement blocked',
  'focus.needsInput': 'Waiting for clarification or input',
  'focus.running': 'In progress',
  'reliability.verdict.missing': 'Quality snapshot missing',
  'reliability.verdict.missingHint':
    'Run make reliability-report to collect gates, coverage and mutation data.',
  'reliability.verdict.invalid': 'Quality snapshot unreadable',
  'reliability.verdict.invalidHint':
    'The snapshot exists but cannot be parsed; inspect warnings or regenerate.',
  'reliability.verdict.failed': 'Quality gates failed',
  'reliability.verdict.failedHint':
    '{gates} gate(s) failed, {tests} test(s) failed, {coverage} coverage metric(s) below threshold.',
  'reliability.verdict.gatesPart': '{count} gate(s) failed',
  'reliability.verdict.testsPart': '{count} test(s) failed',
  'reliability.verdict.coveragePart': '{count} coverage metric(s) below threshold',
  'reliability.verdict.join': ', ',
  'reliability.verdict.stale': 'Quality snapshot stale',
  'reliability.verdict.staleHint':
    'The snapshot is behind the current commit; treat it as reference only.',
  'reliability.verdict.pass': 'Quality gates passing',
  'reliability.verdict.passHint': 'Gates, tests and coverage all meet the current thresholds.',
  'reliability.sampleSmall': 'small sample (n={count})',
  'action.approve': 'Approve task package',
  'action.advance': 'Advance tasks',
  'action.plan': 'Regenerate task package',
  'action.planHelp':
    'Regenerate the task package when the pre-implementation review is missing or blocking; the new package still needs review and approval.',
  'action.verify': 'Independent verification',
  'action.verifyHelp':
    'Run the verification plan against the fixed candidate after every task is delivered; acceptance requires a passing result.',
  'action.cancel': 'Cancel requirement',
  'action.busy': 'Working…',
  'action.approved': 'Task package approved',
  'action.advanced': 'Advance request accepted',
  'action.planned': 'Regeneration request accepted',
  'action.verified': 'Verification request accepted',
  'action.requeue': 'Re-run',
  'action.requeueHelp':
    'Queue one more execution after a failure; the plan stays the same and failure rounds still count.',
  'action.requeued': 'Re-execution queued',
  'action.requeueBlocked': 'Cannot re-run yet',
  'action.extendBudget': 'Extend budget',
  'action.extendBudgetHelp':
    'Extend this requirement’s work budget; consumed time is preserved and it can be re-run afterwards.',
  'action.extendBudgetPrompt': 'How many hours to extend? (0.5–24; type MAX for unlimited)',
  'action.extendedBudget': 'Budget extended',
  'action.grantRounds': 'Grant more rounds',
  'action.grantRoundsHelp':
    'Grant one more failure-round allowance after the quota is exhausted; history is preserved.',
  'action.grantedRounds': 'Failure rounds granted',
  'action.retryAnalysis': 'Retry analysis',
  'action.retryAnalysisHelp':
    'Queue one more product analysis after a failure; the requirement version stays the same and failure records are kept.',
  'action.retryAnalysisQueued': 'Analysis retry queued',
  'action.build': 'Build installable candidate',
  'action.buildHelp':
    'Build only from the verified candidate workspace; acceptance is required first.',
  'action.built': 'Candidate package built',
  'action.deploy': 'Check deployment',
  'action.deployHelp':
    'After installation, check installed files, running version, requirement modules and business records.',
  'action.deployPrompt': 'Target DSH profile name (for example web):',
  'action.deployed': 'Deployment checks passed',
  'action.cancelled': 'Requirement cancelled',
  'error.transport': 'This page has no connection service, so the board cannot be read.',
  'error.request': 'Reading the board failed.',
  'filter.all': 'All',
  'filter.active': 'Active',
  'filter.accepted': 'Accepted',
  'column.requirements': 'Requirements',
  'column.tasks': 'Tasks',
  'column.issues': 'Issues',
  'summary.requirements': 'Requirements {count}',
  'summary.active': 'Active {count}',
  'summary.tasks': 'Tasks {count}',
  'summary.delivered': 'Delivered {count}',
  'summary.issues': 'Issues {count}',
  'summary.blocking': 'Blocking {count}',
  'status.draft': 'Draft',
  'status.analysis_pending': 'Awaiting analysis',
  'status.analysis_failed': 'Product analysis failed',
  'status.awaiting_clarification': 'Awaiting answers',
  'status.blocked': 'Blocked',
  'status.specified': 'Specified',
  'status.developing': 'Developing',
  'status.awaiting_dev_session': 'Awaiting dev session',
  'status.verifying': 'Verifying',
  'status.committed': 'Committed',
  'status.plan_proposed': 'Awaiting approval',
  'status.approved': 'Approved',
  'status.executing': 'Executing',
  'status.accepted': 'Accepted',
  'status.rejected': 'Rejected',
  'status.cancelled': 'Cancelled',
  'task.delivered': 'Delivered',
  'task.pending': 'Pending',
  'task.running': 'Running',
  'task.lastActivity': 'Last activity {time}',
  'task.detail': 'Task execution detail',
  'task.open': 'View execution',
  'task.activity': 'Agent execution',
  'task.noActivity': 'No activity yet',
  'task.files': 'Files',
  'task.acceptance': 'Acceptance',
  'task.testCommand': 'Test command',
  'task.testLog': 'Formal test log',
  'task.close': 'Close',
  'task.runningTask': 'Running: {taskId} · {goal} · last activity {time}',
  'task.failed': 'Failed',
  'task.blocked': 'Blocked',
  'task.awaiting_user': 'Awaiting decision',
  'task.failureReason': 'Failure reason',
  'task.solution': 'Solution',
  'task.retry': 'Retry task',
  'task.retrying': 'Queuing…',
  'task.retryQueued': 'Retry request accepted; waiting for the host.',
  'task.retryHelp':
    'A retry queues one more advance; failure rounds, evidence and approval are kept.',
  'task.failureRounds': 'Failure rounds',
  'issue.clarification': 'Clarification',
  'issue.blocked': 'Blocked',
  'issue.failure_round': 'Failure round',
  'issue.request': 'Request',
  'issue.approval': 'Approval',
  'issue.severity.blocking': 'Blocking',
  'issue.severity.attention': 'Attention',
  'requirement.version': 'Requirement v{version}',
  'requirement.plan': 'Plan v{plan}',
  'requirement.noPlan': 'No plan',
  'requirement.progress': '{delivered}/{total} delivered',
  'requirement.approved': 'Approved',
  'requirement.approvalAdmitted': 'System-admitted',
  'requirement.approvalMissing': 'Not approved',
  'requirement.approvalStale': 'Approval stale',
  'requirement.planReviewMissing': 'Not reviewed',
  'requirement.planReviewPassed': 'Review passed',
  'requirement.planReviewBlocked': 'Review blocked',
  'requirement.verificationMissing': 'Not verified',
  'requirement.verificationPassed': 'Verified',
  'requirement.verificationBlocked': 'Verification blocked',
  'requirement.verificationStale': 'Verification stale',
  'requirement.failureRounds': '{count} failure rounds ({remaining} left)',
  'requirement.failureRoundsUnlimited': '{count} failure rounds (quota MAX)',
  'requirement.expand': 'Show details',
  'requirement.collapse': 'Hide details',
  'task.meta': '{reqId} · plan v{plan}',
  'task.goal': '{taskId} · {goal}',
  'issue.meta': '{reqId} · {kind}',
  'empty.requirements': 'No requirements',
  'empty.tasks': 'No task plan yet',
  'empty.issues': 'No open issues',
  'detail.loading': 'Reading requirement details…',
  'detail.error': 'Reading requirement details failed.',
  'detail.goal': 'Goal',
  'detail.noAnalysis': 'Not analyzed yet',
  'detail.clarifications': 'Clarifications',
  'detail.acceptance': 'Acceptance criteria',
  'detail.tasks': 'Task status',
  'detail.approval': 'Approval',
  'detail.approvedBy': '{by} approved plan v{plan} at {at}',
  'detail.notApproved': 'The plan is not approved (or the approval is stale); it cannot advance',
  'detail.failures': 'Failure rounds',
  'detail.requests': 'Pending requests',
  'detail.noRequests': 'No pending requests',
  'node.intake.req': 'Requirement {reqId}',
  'node.intake.status': 'I received your requirement and will review it.',
  'node.intake.duplicate': 'I already have this requirement and will use the existing record.',
  'node.intake.revised': 'I received your revision and will continue on this requirement.',
  'node.analysis.title': 'I’ve summarized your requirement.',
  'node.analysis.problemIntro': 'I’ve summarized the issue and how to tell when it’s fixed.',
  'node.analysis.details': 'View requirement notes',
  'node.analysis.version': 'Analysis v{analysisVersion} · requirement v{requirementVersion}',
  'kind.requirement': 'Requirement',
  'kind.problem': 'Problem',
  'detail.analysisKind': 'Input type',
  'node.analysis.prototype': 'Prototype run',
  'node.analysis.scopeList': 'In scope',
  'node.analysis.scenarios': 'Scenarios',
  'node.analysis.rules': 'Business rules',
  'node.analysis.exceptions': 'Exceptions and boundaries',
  'node.analysis.nonGoals': 'Non-goals',
  'node.analysis.acceptance': 'Acceptance criteria',
  'node.analysis.clarifications': 'Clarifications',
  'node.analysis.meta': 'Model {model} · prompt {promptVersion}',
  'node.error.title': 'Requirement intake failed.',
  'node.error.analysisTitle': 'Product analysis failed.',
  'node.error.reviewTitle': 'Review failed.',
  'node.error.details': 'View related requirement',
  'node.error.req': 'Requirement {reqId}',
  'node.clarification.title': 'View the earlier questions',
  'node.clarification.questions': 'Questions to answer',
  'node.answer.title': 'I received your answer.',
  'chat.draft': '“{title}” is waiting to be reviewed.',
  'chat.specified': 'The requirement notes for “{title}” are ready.',
  'chat.clarify': 'I have a few questions about “{title}”.',
  'chat.backgroundUpdate': 'Background update',
  'chat.backgroundUpdateHint':
    "This is a requirement's own progress, not a reply to the current query.",
  'chat.backgroundProgress': 'Requirement {reqId} “{title}” is now at stage: {stage}.',
  'chat.backgroundStage':
    'Requirement {reqId} “{title}” changed stage from “{previousStage}” to “{stage}”.',
  'chat.progress': '“{title}” is currently marked “{status}”.',
  'chat.seeProgress': 'You can follow its progress in Forge.',
  'chat.currentSummary': 'View requirement summary',
  'chat.otherProgress': 'View progress on other requirements',
  'chat.progressUnavailable': 'Progress is temporarily unavailable. Check back in a moment.',
  'chat.reply': 'Reply to this question',
  'chat.replyChecking': 'Checking question…',
  'chat.reply.ready': 'The reply target is in the message box. Add your answer before sending.',
  'chat.reply.manual':
    'Place the text below at the start of your message, then add your answer. Your draft is still there.',
  'chat.reply.changed': 'This question may have changed. Check the latest questions.',
  'chat.reply.failed': 'I couldn’t load this question. Please try again.',
  'chat.replyTarget': 'Replying to: {reqId} · {questionId}',
  'chat.replyTargetRemove': 'Remove reference',
  'chat.newRequirement': 'To submit a separate requirement, start your message with “新需求:”.',
  'node.dialogue.query': 'Query result',
  'node.dialogue.discussion': 'Handled as a discussion',
  'node.dialogue.statement': 'Handled as a conversation',
  'node.dialogue.compound': 'This message carried more than one request',
  'node.dialogue.evidence': 'Based on',
  'node.dialogue.missing': 'The current runtime reading is unavailable',
  'node.plan.title': 'The development plan is ready.',
  'node.plan.summary': 'I broke this requirement down into {count} development tasks.',
  'node.plan.details': 'View plan and tasks',
  'node.plan.version': 'Plan v{planVersion} · Requirement v{requirementVersion}',
  'node.plan.approach': 'Approach',
  'node.plan.risks': 'Risks',
  'node.plan.files': 'Files',
  'node.plan.depends': 'Depends on',
  'node.plan.verification': 'Verification task',
  'node.plan.busy': 'Working…',
  'node.plan.stop': 'Stop requirement',
  'node.plan.stopped': 'Stop requested',
  'node.plan.candidate': 'Candidate artifact SHA-256',
  'node.plan.review': 'Pre-implementation review',
  'node.plan.verificationState': 'Independent verification',
  'node.plan.verificationMissing':
    'Every task is delivered but no independent verification exists yet.',
}
