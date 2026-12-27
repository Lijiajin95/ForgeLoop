import { h } from './runtime'
import { STAGE_ACTION_LABEL, stageActionsFor } from './part-01'
import { Chip, changeList, formatMoment, heartbeatStale, scalarText, shortSha } from './shared'
export { heartbeatStale } from './shared'
import { ISSUE_TONES, TASK_TONES, formatTime } from './part-03'

const hasText = (value: string | null | undefined): value is string =>
  value !== null && value !== undefined && value !== ''
const textOr = (value: string | null | undefined, fallback: string): string =>
  hasText(value) ? value : fallback

export function isFailureState(state: string) {
  return state === 'failed' || state === 'blocked' || state === 'awaiting_user'
}
/**
 * 受控提交信息为空或纯空白时显示“无提交信息”，非空时保留原文。
 * 详情接口已在组装时格式化；这里兜底直接渲染的旧数据，避免又出现“—”。
 */
export function commitMessageText(value: unknown) {
  return typeof value === 'string' && value.trim() !== '' ? value : '无提交信息'
}

export function Banner(props: SimpleViewProps) {
  return h(
    'div',
    {
      className: 'flb-banner',
      'data-tone': textOr(props.tone, 'info'),
      role: textOr(props.role, 'status'),
    },
    props.children,
  )
}
export function Section(props: SimpleViewProps) {
  return h(
    'section',
    { className: 'flb-section' },
    h('div', { className: 'flb-section-title' }, props.title),
    props.children,
  )
}
export function BulletList(props: SimpleViewProps) {
  const items = props.items ?? []
  if (items.length === 0)
    return h(
      'div',
      { className: 'flb-muted' },
      props.empty === false || props.empty === 0 || props.empty === '' ? '—' : (props.empty ?? '—'),
    )
  return h(
    'ul',
    { className: 'flb-bullets' },
    items.map((item: React.ReactNode, index: number) => h('li', { key: index }, item)),
  )
}
export function Kv(props: SimpleViewProps) {
  return h(
    'div',
    { className: 'flb-kv' },
    h('span', { className: 'flb-kv-label' }, props.label),
    h('span', { className: 'flb-kv-value' }, props.children === undefined ? '—' : props.children),
  )
}

function mutedLine(value: React.ReactNode, key?: string) {
  return h('div', { className: 'flb-muted', key }, value)
}

function metaLine(value: React.ReactNode, key?: string) {
  return h('div', { className: 'flb-card-meta', key }, value)
}

function labelLine(value: React.ReactNode, key?: string) {
  return h('div', { className: 'flb-label', key }, value)
}

function textLine(value: React.ReactNode, key?: string) {
  return h('div', { className: 'flb-text', key }, value)
}

function plainLine(value: React.ReactNode) {
  return h('div', null, value)
}

function subsection(key: string, label: React.ReactNode, ...children: React.ReactNode[]) {
  return h('div', { className: 'flb-subsection', key }, labelLine(label), ...children)
}

function itemsView({
  key,
  label,
  items,
  empty,
  render,
}: {
  key: string
  label: React.ReactNode
  items: readonly ItemView[]
  empty: React.ReactNode
  render: (item: ItemView) => React.ReactNode
}) {
  return subsection(key, label, items.length === 0 ? mutedLine(empty) : items.map(render))
}

function mappedIds(item: ItemView) {
  return [...(item.pointIds || []), ...(item.acceptanceIds || [])].join('、')
}

function warningList(key: string, label: React.ReactNode, items: readonly string[]) {
  if (items.length === 0) return null
  return h('div', { className: 'flb-block-warn', key }, labelLine(label), h(BulletList, { items }))
}

function evidenceCard(key: string, label: React.ReactNode, ...fields: React.ReactNode[]) {
  return h('div', { className: 'flb-evidence', key }, labelLine(label), ...fields)
}

function evidencePanel(key: string | undefined, ...fields: React.ReactNode[]) {
  return h('div', { className: 'flb-evidence', key }, ...fields)
}

function emptyEvidence(tag: string, text: React.ReactNode) {
  return h('div', { className: 'flb-muted', 'data-evidence-empty': tag }, text)
}

function taggedEvidenceCard(
  key: string,
  tag: string,
  label: React.ReactNode,
  ...fields: React.ReactNode[]
) {
  return h(
    'div',
    { className: 'flb-evidence', key, 'data-evidence': tag },
    labelLine(label),
    ...fields,
  )
}

function kvRow(label: string, value: React.ReactNode, key?: string) {
  return h(Kv, { label, key }, value)
}

function viewSection(title: React.ReactNode, children: React.ReactNode) {
  return Section({ title, children })
}

function retryAction({
  t,
  task,
  retry,
  onRetry,
  stop,
}: {
  t: Translator
  task: TaskView
  retry: RetryView | null | undefined
  onRetry: (task: TaskView) => void
  stop: boolean
}) {
  return h(
    'button',
    {
      type: 'button',
      className: 'flb-card-action',
      disabled: Boolean(retry && retry.busy),
      title: t('task.retryHelp'),
      onClick: (event: DomEvent) => {
        if (stop) event.stopPropagation()
        onRetry(task)
      },
    },
    retry && retry.busy ? t('task.retrying') : t('task.retry'),
  )
}

function openTaskButton(t: Translator, open: () => void) {
  return h(
    'button',
    {
      type: 'button',
      className: 'flb-link-button',
      onClick: (event: DomEvent) => {
        event.stopPropagation()
        open()
      },
    },
    t('detail.openTask'),
  )
}

function openRequirementButton(
  t: Translator,
  onOpenRequirement: (reqId: string) => void,
  reqId: string,
) {
  return h(
    'button',
    {
      type: 'button',
      className: 'flb-link-button',
      onClick: () => {
        onOpenRequirement(reqId)
      },
    },
    t('task.openRequirement'),
  )
}
export function ActionButtons(props: {
  t: Translator
  actions: readonly string[]
  busy?: string | undefined
  skip?: readonly string[] | Set<string>
  onAction: (action: string) => void
}) {
  const t = props.t
  const skip = props.skip instanceof Set ? props.skip : null
  const actions = props.actions.filter((action: string) => skip === null || !skip.has(action))
  const labels: Record<string, string> = {
    advance: t('action.advance'),
    verify: t('action.verify'),
    requeue: t('action.requeue'),
    'retry-analysis': t('action.retryAnalysis'),
    build: t('action.build'),
    stop: t('action.stop'),
    cancel: t('action.cancel'),
  }
  const titles: Record<string, string> = {
    verify: t('action.verifyHelp'),
    requeue: t('action.requeueHelp'),
    'retry-analysis': t('action.retryAnalysisHelp'),
    build: t('action.buildHelp'),
    stop: t('action.stopHelp'),
  }
  return h(
    'div',
    { className: 'flb-card-actions' },
    actions.map((action: string) =>
      h(
        'button',
        {
          type: 'button',
          key: action,
          className: 'flb-card-action',
          'data-tone': action === 'cancel' || action === 'stop' ? 'danger' : undefined,
          disabled: props.busy,
          title: titles[action],
          onClick: (event: DomEvent) => {
            event.stopPropagation()
            props.onAction(action)
          },
        },
        props.busy === action ? t('action.busy') : textOr(labels[action], action),
      ),
    ),
  )
}
export function StageActions(props: {
  t: Translator
  actions: readonly string[]
  busy?: string | undefined
  stage: string
  onAction: (action: string) => void
}) {
  const t = props.t
  const actions = stageActionsFor(props.actions, props.stage)
  if (actions.length === 0) return null
  return h(
    'div',
    { className: 'flb-stage-actions' },
    actions.map((action: string) => {
      const labelKey = STAGE_ACTION_LABEL[action]
      return h(
        'button',
        {
          type: 'button',
          key: action,
          className: 'flb-stage-action',
          'data-action': action,
          disabled: Boolean(props.busy),
          onClick: () => {
            props.onAction(action)
          },
        },
        props.busy === action ? t('action.busy') : t(textOr(labelKey, 'action.' + action)),
      )
    }),
  )
}
export function specChangeView(
  t: Translator,
  changes: SpecChangeView | null | undefined,
  hasHistory: boolean,
) {
  if (!changes) return null
  const rows = [
    changeList(t, t('detail.specAdded'), changes.addedPoints),
    changeList(t, t('detail.specChanged'), changes.changedPoints),
    changeList(t, t('detail.specRemoved'), changes.removedPoints),
    changeList(t, t('detail.specResolved'), changes.resolvedClarifications),
    changeList(t, t('detail.specOpen'), changes.remainingClarifications),
    changeList(t, t('detail.specNewQuestions'), changes.newClarifications),
  ].filter(Boolean)
  if (rows.length === 0) {
    return hasHistory ? h('div', { className: 'flb-muted' }, t('detail.specNoChanges')) : null
  }
  return h('div', { className: 'flb-subsection', key: 'changes' }, ...rows)
}
export function clarificationHistoryView(
  t: Translator,
  history: ClarificationHistoryView | null | undefined,
) {
  const questions = history?.questions ?? []
  const answers = history?.answers ?? []
  if (questions.length === 0) return null
  const answersFor = (question: QuestionView) =>
    answers.filter((answer: AnswerView) => answer.questionId === question.questionId)
  return h(
    'details',
    { className: 'flb-details', key: 'clarification-history' },
    h('summary', null, t('detail.specHistory')),
    ...questions.map((question: QuestionView) => {
      const questionAnswers = answersFor(question)
      return h(
        'div',
        { className: 'flb-version', key: question.questionId },
        metaLine(
          `${question.questionId} · ${question.status === 'resolved' ? t('detail.specResolved') : t('detail.specOpen')}`,
        ),
        plainLine(question.text),
        ...questionAnswers.map((answer: AnswerView) =>
          mutedLine(
            `${t('detail.answer')} ${String(answer.answerSeq)}：${String(answer.answer)}`,
            `answer-${String(answer.answerSeq)}`,
          ),
        ),
        question.status === 'resolved' && hasText(question.resolution)
          ? mutedLine(question.resolution)
          : null,
      )
    }),
  )
}
export function referenceView(t: Translator, analysis: AnalysisView) {
  const items = analysis.references ?? []
  return itemsView({
    key: 'references',
    label: t('detail.specReferences'),
    items,
    empty: t('detail.specNoReferences'),
    render: (item: ItemView) =>
      h(
        'div',
        { key: item.id },
        `${String(item.id)} · ${String(item.kind)} · ${String(item.locator)}`,
        mutedLine(
          `${t('detail.specRefVersion')}：${String(item.version)} · ${t('detail.specRefMapped')}：${mappedIds(item)}`,
        ),
        plainLine(`${t('detail.specRefExcerpt')}：${String(item.excerpt)}`),
      ),
  })
}
export function uiMapView(t: Translator, analysis: AnalysisView) {
  const items = analysis.uiMap ?? []
  return itemsView({
    key: 'ui-map',
    label: t('detail.specUiMap'),
    items,
    empty: t('detail.specNoUiMap'),
    render: (item: ItemView) =>
      h(
        'div',
        { key: item.id },
        `${String(item.id)} · ${String(item.entry)} → ${String(item.path)}`,
        plainLine(item.feedback),
        item.states && item.states.length > 0
          ? mutedLine(`${t('detail.specUiStates')}：${item.states.join('、')}`)
          : null,
        h(
          'div',
          { className: 'flb-muted' },
          `${t('detail.specRefMapped')}：${mappedIds(item)}`,
          hasText(item.prototypeRef)
            ? ` · ${t('detail.specUiPrototype')}：${item.prototypeRef}${item.prototypeVersion !== undefined ? ` (${String(item.prototypeVersion)})` : ''}`
            : '',
        ),
      ),
  })
}
export function sampleView(t: Translator, analysis: AnalysisView) {
  const items = analysis.samples ?? []
  return itemsView({
    key: 'samples',
    label: t('detail.specSamples'),
    items,
    empty: t('detail.specNoSamples'),
    render: (item: ItemView) =>
      h(
        'div',
        { key: item.id },
        `${String(item.id)} · ${item.kind === 'counter_example' ? t('detail.specSampleCounter') : t('detail.specSampleNormal')} · ${(item.acceptanceIds || []).join('、')}`,
        mutedLine(`${t('detail.specSampleData')}：${String(item.data)}`),
        mutedLine(`${t('detail.specSamplePrecondition')}：${String(item.precondition)}`),
        mutedLine(`${t('detail.specSampleSteps')}：${(item.steps || []).join(' → ')}`),
        plainLine(`${t('detail.specSampleExpected')}：${String(item.expected)}`),
        mutedLine(`${t('detail.specSampleObserve')}：${String(item.observeAt)}`),
      ),
  })
}
export function qualityView(t: Translator, analysis: AnalysisView) {
  const items = analysis.quality ?? []
  return itemsView({
    key: 'quality',
    label: t('detail.specQuality'),
    items,
    empty: t('detail.specNoQuality'),
    render: (item: ItemView) =>
      h(
        'div',
        { key: item.id },
        `${String(item.id)} · ${String(item.kind)} · ${String(item.metric)}`,
        plainLine(`${t('detail.specQualityTarget')}：${String(item.target)}`),
        mutedLine(`${t('detail.specQualityMeasure')}：${String(item.measure)}`),
        mutedLine(`${t('detail.specRefMapped')}：${mappedIds(item)}`),
      ),
  })
}
export function dataView(t: Translator, analysis: AnalysisView) {
  const items = analysis.data ?? []
  return itemsView({
    key: 'data',
    label: t('detail.specData'),
    items,
    empty: t('detail.specNoData'),
    render: (item: ItemView) =>
      h(
        'div',
        { key: item.id },
        `${String(item.id)} · ${String(item.entity)}`,
        mutedLine(
          `${t('detail.specDataFields')}：${(item.fields || []).map((field: { name: string; type: string; constraints?: string }) => `${field.name}:${field.type}${hasText(field.constraints) ? `(${field.constraints})` : ''}`).join('、')}`,
        ),
        hasText(item.retention)
          ? plainLine(`${t('detail.specDataRetention')}：${item.retention}`)
          : null,
        item.pii === true
          ? h('div', { className: 'flb-block-warn' }, t('detail.specDataPii'))
          : null,
        mutedLine(`${t('detail.specRefMapped')}：${mappedIds(item)}`),
      ),
  })
}
export function traceabilityView(t: Translator, rows: readonly TraceabilityRowView[]) {
  const items = rows
  if (items.length === 0) return null
  return subsection(
    'traceability',
    t('detail.specTraceability'),
    ...items.map((row) =>
      h(
        'div',
        { key: row.pointId, className: 'flb-muted' },
        `${row.pointId} · ${t('detail.specTraceAcceptance')}：${(row.acceptanceIds || []).join('、') || '—'} · ${t('detail.specTraceSamples')}：${(row.sampleIds || []).join('、') || '—'} · ${t('detail.specTraceTasks')}：${(row.taskIds || []).join('、') || '—'} · ${t('detail.specTraceEvidence')}：${[...(row.referenceIds || []), ...(row.uiIds || []), ...(row.qualityIds || []), ...(row.dataIds || [])].join('、') || '—'}`,
        row.uncoveredAcceptance && row.uncoveredAcceptance.length > 0
          ? ` · ${t('detail.specTraceUncovered')}：${row.uncoveredAcceptance.join('、')}`
          : null,
      ),
    ),
  )
}
export function discoveryView(t: Translator, analysis: AnalysisView) {
  const opportunities = analysis.opportunities ?? []
  const solutions = analysis.solutions ?? []
  return itemsView({
    key: 'discovery',
    label: t('detail.specDiscovery'),
    items: opportunities,
    empty: t('detail.specNoDiscovery'),
    render: (item: ItemView) =>
      h(
        'div',
        { key: item.id },
        `${String(item.id)} · ${t('detail.specOpportunity')} · ${String(item.statement)}`,
        mutedLine(
          `${String(item.kind)} · ${item.status}${hasText(item.outcome) ? ` · ${item.outcome}` : ''}`,
        ),
        hasText(item.evidence) ? mutedLine(`${t('detail.specSource')}：${item.evidence}`) : null,
        ...solutions
          .filter((solution: SolutionView) => solution.opportunityId === item.id)
          .map((solution: SolutionView) =>
            h(
              'div',
              { key: solution.id },
              `${String(solution.id)} · ${t('detail.specSolution')} · ${String(solution.summary)}${solution.chosen === true ? ` · ${t('detail.specSolutionChosen')}` : ''}`,
              mutedLine(`${t('detail.specSolutionTradeoffs')}：${String(solution.tradeoffs)}`),
              hasText(solution.rationale)
                ? mutedLine(`${t('detail.specSolutionRationale')}：${solution.rationale}`)
                : null,
            ),
          ),
      ),
  })
}
export function reviewView(t: Translator, reviews: readonly ReviewView[]) {
  const items = reviews
  const latest = items[items.length - 1]
  return subsection(
    'reviews',
    t('detail.specReviews'),
    !latest
      ? mutedLine(t('detail.specNoReviews'))
      : h(
          'div',
          null,
          plainLine(
            `v${String(latest.reviewVersion)} · ${latest.verdict === 'pass' ? t('detail.specReviewPass') : t('detail.specReviewFail')} · ${String(latest.summary)}`,
          ),
          ...(latest.checks || [])
            .filter((check: CheckView) => check.status !== 'pass')
            .map((check: CheckView) =>
              mutedLine(
                `${t('detail.specReviewCheck')} ${String(check.check)} · ${String(check.status)}：${String(check.detail)}`,
                check.check,
              ),
            ),
        ),
  )
}
export function pointView(t: Translator, point: PointView, acceptance: readonly ItemView[]) {
  const items = acceptance.filter(
    (item: ItemView) => Array.isArray(item.pointIds) && item.pointIds.includes(point.id),
  )
  const rules = arrayOf(point.rules)
  const exceptionText =
    point.exceptions && point.exceptions.status === 'assessed'
      ? arrayOf(point.exceptions.items).join('；') || '—'
      : point.exceptions
        ? `${t(`spec.exceptions.${point.exceptions.status ?? ''}`)}：${textOr(point.exceptions.reason, '—')}`
        : '—'
  return subsection(
    point.id,
    `${point.id} · ${t(`spec.basis.${point.basis ?? ''}`)}`,
    mutedLine(`${t('detail.specSource')}：${String(point.source)}`),
    plainLine(`${t('detail.specPoint')}：${String(point.actor)}`),
    plainLine(`${t('detail.specTrigger')}：${String(point.trigger)}`),
    plainLine(`${t('detail.specBehavior')}：${String(point.behavior)}`),
    rules.length > 0 ? plainLine(`${t('detail.rules')}：${rules.join('；')}`) : null,
    plainLine(`${t('detail.specExceptions')}：${exceptionText}`),
    h(
      'div',
      { className: 'flb-muted' },
      ...items.map((item: ItemView) =>
        h(
          'div',
          { key: item.id },
          `${String(item.id)}：${t('detail.specGiven')} ${String(item.given)}；${t('detail.specWhen')} ${String(item.when)}；${t('detail.specThen')} ${String(item.then)}`,
        ),
      ),
    ),
  )
}
function requirementGoalView(t: Translator, analysis: AnalysisView) {
  return [
    h(Kv, { key: 'goal', label: t('detail.goal') }, analysis.goal),
    labelLine(t('detail.specScope'), 'scope-label'),
    analysis.scope && analysis.scope.length > 0
      ? h('div', { key: 'in-scope' }, `${t('detail.scope')}：${analysis.scope.join('；')}`)
      : null,
    h(
      'div',
      { key: 'scope' },
      analysis.nonGoals && analysis.nonGoals.length > 0
        ? `${t('detail.nonGoals')}：${analysis.nonGoals.join('；')}`
        : '—',
    ),
  ]
}

function problemView(t: Translator, problem: AnalysisView['problem']) {
  if (!problem) return null
  return h(
    'div',
    { key: 'problem' },
    plainLine(`${t('detail.problemPhenomenon')}：${String(problem.phenomenon)}`),
    hasText(problem.impact) ? plainLine(`${t('detail.problemImpact')}：${problem.impact}`) : null,
    hasText(problem.repro) ? plainLine(`${t('detail.problemRepro')}：${problem.repro}`) : null,
    plainLine(`${t('detail.problemFix')}：${String(problem.fixCriteria)}`),
    hasText(problem.observation)
      ? plainLine(`${t('detail.problemObservation')}：${problem.observation}`)
      : null,
  )
}

function prototypeView(t: Translator, prototype: AnalysisView['prototype']) {
  if (!prototype) return null
  return h(
    'div',
    { key: 'prototype' },
    plainLine(
      `${t('detail.prototypeStatus')}：${
        prototype.status === 'pending'
          ? t('detail.prototypePending')
          : prototype.status === 'executed'
            ? t('detail.prototypeExecuted')
            : t('detail.prototypeNotApplicable')
      }`,
    ),
    hasText(prototype.locator)
      ? plainLine(`${t('detail.prototypeLocator')}：${prototype.locator}`)
      : null,
    hasText(prototype.observed)
      ? plainLine(`${t('detail.prototypeObserved')}：${prototype.observed}`)
      : null,
  )
}

function conflictsView(t: Translator, conflicts: AnalysisView['conflicts']) {
  if (!conflicts || conflicts.length === 0) return null
  return h(
    'div',
    { className: 'flb-block-warn', key: 'conflicts' },
    labelLine(t('detail.specConflicts')),
    ...conflicts.map((conflict: ConflictView) =>
      h(
        'div',
        { key: `${conflict.existingReqId}-${String(conflict.conflict)}` },
        `${conflict.existingReqId}：${String(conflict.commitment)} ↔ ${String(conflict.conflict)}`,
        mutedLine(`${t('detail.specOptions')}：${(conflict.options || []).join(' / ')}`),
        mutedLine(`${t('detail.specDecision')}：${String(conflict.decisionNeeded)}`),
      ),
    ),
  )
}

function openClarificationsView(t: Translator, clarifications: AnalysisView['clarifications']) {
  if (!clarifications) return null
  return warningList(
    'open',
    t('detail.specOpen'),
    clarifications.map((item) => item.text),
  )
}

function stageGapsView(t: Translator, gaps: DetailDataView['stageGaps']) {
  if (!Array.isArray(gaps)) return null
  return warningList(
    'gaps',
    t('detail.specGaps'),
    gaps.map((gap: { detail: string }) => gap.detail),
  )
}

function assumptionsView(
  t: Translator,
  assumptions: readonly ItemView[],
  data: DetailDataView,
  analysis: AnalysisView,
) {
  if (assumptions.length === 0) return null
  return subsection(
    'assumptions',
    t('detail.specAssumptions'),
    ...assumptions.map((item: ItemView) =>
      h(
        'div',
        { key: item.id },
        `${String(item.id)} · ${String(item.basis)} · ${String(item.statement)} · ${String(item.impact)} · ${item.needsConfirmation === true ? t('detail.specNeedsConfirm') : t('detail.specWorkingAssumption')}`,
        hasText(item.category)
          ? mutedLine(`${t('detail.specAssumptionCategory')}：${item.category}`)
          : null,
        hasText(item.testMethod)
          ? mutedLine(
              `${t('detail.specAssumptionTest')}：${item.testMethod}；${t('detail.specAssumptionThreshold')}：${String(item.successThreshold)}`,
            )
          : null,
        assumptionResultView(t, data, analysis, item),
      ),
    ),
  )
}

function assumptionResultView(
  t: Translator,
  data: DetailDataView,
  analysis: AnalysisView,
  item: ItemView,
) {
  const result = (data.assumptionResults || []).find(
    (entry: LibraryEntryView) =>
      entry.assumptionId === item.id && entry.analysisVersion === analysis.analysisVersion,
  )
  if (!result) return null
  return mutedLine(
    `${t('detail.specAssumptionStatus')}：${String(result.status)} · ${t('detail.specAssumptionEvidence')}：${String(result.evidence)}`,
  )
}

function changeLogView(t: Translator, data: DetailDataView) {
  const impact = data.changeImpact
  const check = data.specCheck
  return [
    impact
      ? mutedLine(
          `${t('detail.specChangeImpact')}：${
            impact.kind === 'none'
              ? t('detail.specChangeNone')
              : `${t('detail.specChangeInvalid')}（${(impact.changed || []).join('、')}）`
          }`,
          'change-impact',
        )
      : null,
    check
      ? mutedLine(
          `${t('detail.specCheck')}：${check.findings.length === 0 ? t('detail.specCheckPass') : check.findings.join('；')} · ${check.checkedAt}`,
          'spec-check',
        )
      : null,
    ...(data.changeImpactHistory || [])
      .slice(-1)
      .map((item: ChangeImpactView) =>
        mutedLine(
          `${t('detail.specImpactHistory')}：v${String(item.fromAnalysisVersion)}→v${String(item.toAnalysisVersion)} · ${item.kind === 'none' ? t('detail.specChangeNone') : t('detail.specChangeInvalid')}（${(item.changedGroups || []).join('、')}）`,
          `impact-${String(item.toAnalysisVersion)}`,
        ),
      ),
  ]
}

function analysisHistoryView(
  t: Translator,
  history: NonNullable<DetailDataView['analysisHistory']>,
) {
  if (history.length <= 1) return null
  return h(
    'details',
    { className: 'flb-details', key: 'analysis-history' },
    h('summary', null, `${t('detail.specHistory')}（${String(history.length)}）`),
    ...history.map((item) =>
      h(
        'div',
        { className: 'flb-version', key: String(item.analysisVersion ?? '') },
        metaLine(
          `v${String(item.analysisVersion)} · ${t('detail.specAnalysisRecord')} · ${formatMoment(item.createdAt)}`,
        ),
        plainLine(item.goal),
        Array.isArray(item.businessPoints)
          ? mutedLine(item.businessPoints.map((point: PointView) => point.id).join('、'))
          : null,
      ),
    ),
  )
}

export function requirementSpecSection(
  t: Translator,
  data: DetailDataView,
  analysis: AnalysisView | null,
) {
  if (!analysis) return null
  const points = analysis.businessPoints ?? []
  if (points.length === 0) return null
  const acceptance = analysis.acceptanceItems ?? []
  const assumptions = analysis.assumptions ?? []
  const history = data.analysisHistory ?? []
  const children = [
    ...requirementGoalView(t, analysis),
    problemView(t, analysis.problem),
    prototypeView(t, analysis.prototype),
    conflictsView(t, analysis.conflicts),
    openClarificationsView(t, analysis.clarifications),
    labelLine(t('detail.specPoints'), 'points-label'),
    ...points.map((point: PointView) => pointView(t, point, acceptance)),
    referenceView(t, analysis),
    traceabilityView(t, data.traceability ?? []),
    discoveryView(t, analysis),
    reviewView(t, data.reviews ?? []),
    uiMapView(t, analysis),
    qualityView(t, analysis),
    dataView(t, analysis),
    sampleView(t, analysis),
    stageGapsView(t, data.stageGaps),
    assumptionsView(t, assumptions, data, analysis),
    labelLine(t('detail.specChanges'), 'changes-label'),
    ...changeLogView(t, data),
    specChangeView(t, data.specChanges, history.length > 1),
    clarificationHistoryView(t, data.clarificationHistory),
    analysisHistoryView(t, history),
  ].filter(Boolean)
  return viewSection(t('detail.spec'), children)
}

export function arrayOf(value: unknown): readonly unknown[] {
  if (!Array.isArray(value)) return []
  const items: unknown[] = []
  for (const item of value) items.push(item)
  return items
}
function originalSection(t: Translator, data: DetailDataView) {
  const versions = data.versions ?? []
  const latest = versions[versions.length - 1]
  return viewSection(t('detail.original'), [
    h(
      'div',
      { className: 'flb-card-meta', key: 'meta' },
      t('detail.currentVersion', { version: versions.length || 1 }),
      h('span', null, formatMoment(latest?.createdAt)),
    ),
    h('pre', { className: 'flb-text-block', key: 'text' }, textOr(latest?.text, '—')),
    versions.length > 1
      ? h(
          'details',
          { className: 'flb-details', key: 'history' },
          h('summary', null, t('detail.history', { count: versions.length - 1 })),
          versions.slice(0, -1).map((version: VersionView) =>
            h(
              'div',
              { className: 'flb-version', key: version.version },
              metaLine(
                t('detail.versionMeta', {
                  version: version.version,
                  time: formatMoment(version.createdAt),
                  by: textOr(version.revisedBy, '—'),
                }),
              ),
              h('pre', { className: 'flb-text-block' }, version.text),
            ),
          ),
        )
      : null,
  ])
}

function listBlock(key: string, label: React.ReactNode, items: readonly string[] | undefined) {
  if (!items || items.length === 0) return null
  return h('div', { key }, labelLine(label), h(BulletList, { items }))
}

function analysisMetaView(t: Translator, analysis: AnalysisView) {
  return [
    hasText(analysis.model) || hasText(analysis.promptVersion)
      ? mutedLine(
          `${t('detail.analysisMeta')}：${textOr(analysis.model, '—')} · ${textOr(analysis.promptVersion, '—')}`,
          'meta',
        )
      : null,
    analysis.toolCalls && analysis.toolCalls.length > 0
      ? mutedLine(`${t('detail.toolCalls')}：${analysis.toolCalls.join('、')}`, 'tool-calls')
      : null,
  ]
}

function analysisSection(t: Translator, data: DetailDataView) {
  const analysis = data.analysis || null
  const points = analysis?.businessPoints
  const title =
    Array.isArray(points) && points.length > 0
      ? t('detail.specAnalysisRecord')
      : t('detail.analysis')
  if (!analysis) {
    return viewSection(title, [mutedLine(t('detail.noAnalysis'), 'none')])
  }
  const clarifications = analysis.clarifications ?? []
  return viewSection(title, [
    kvRow(
      t('detail.analysisKind'),
      t(`kind.${textOr(analysis.inputKind, 'requirement')}`),
      'input-kind',
    ),
    h(Kv, { key: 'goal', label: t('detail.goal') }, analysis.goal),
    labelLine(t('detail.scenarios'), 'scenarios'),
    h(BulletList, { key: 'scenario-list', items: analysis.scenarios }),
    listBlock('rules', t('detail.rules'), analysis.businessRules),
    listBlock('exceptions', t('detail.exceptions'), analysis.exceptions),
    listBlock('non-goals', t('detail.nonGoals'), analysis.nonGoals),
    labelLine(t('detail.acceptance'), 'acceptance'),
    h(BulletList, { key: 'acceptance-list', items: analysis.acceptanceCriteria }),
    clarifications.length > 0
      ? h(
          'div',
          { className: 'flb-block-warn', key: 'clarifications' },
          labelLine(t('detail.clarifications')),
          h(BulletList, { items: clarifications.map((item) => item.text) }),
          mutedLine(t('detail.clarificationHint')),
        )
      : null,
    ...analysisMetaView(t, analysis),
  ])
}

function planTaskItem(t: Translator, task: TaskView, state: string, open: () => void) {
  return h(
    'div',
    { className: 'flb-plan-task', key: task.taskId },
    h(
      'div',
      { className: 'flb-plan-task-head' },
      h(Chip, { tone: textOr(TASK_TONES[state], 'idle') }, t(`task.${state}`)),
      h('span', { className: 'flb-detail-code' }, task.taskId),
      task.verification != null ? h(Chip, { tone: 'idle' }, t('task.verification')) : null,
      openTaskButton(t, open),
    ),
    textLine(task.goal),
    metaLine(
      `${t('detail.dependsOn')}: ${task.dependsOn.join('、') || '—'} · ${t('detail.files')}: ${task.files.join('、') || '—'}`,
    ),
    mutedLine(`${t('task.acceptance')}: ${String(task.acceptance)}`),
  )
}

function planSection(props: {
  t: Translator
  data: DetailDataView
  tasks: readonly TaskView[]
  onOpenTask: ((task: TaskView) => void) | undefined
}) {
  const t = props.t
  const plan = props.data.latestPlan || null
  if (!plan) {
    return viewSection(t('detail.planTasks'), [mutedLine(t('detail.noPlanDetail'), 'no-plan')])
  }
  const board = new Map(props.tasks.map((task: TaskView) => [task.taskId, task]))
  const delivered = new Set((props.data.artifacts ?? []).map((artifact) => artifact.taskId))
  const planTasks = plan.tasks ?? []
  const solution = plan.technicalSolution
  const risks = solution?.risks ?? []
  return viewSection(t('detail.plan', { plan: plan.planVersion ?? 0 }), [
    solution
      ? subsection(
          'solution',
          t('detail.technicalSolution'),
          textLine(solution.summary),
          labelLine(t('detail.approach')),
          h(BulletList, { items: solution.approach }),
          risks.length > 0 ? labelLine(t('detail.risks')) : null,
          risks.length > 0 ? h(BulletList, { items: risks }) : null,
        )
      : null,
    ...planTasks.map((task: TaskView) => {
      const boardTask = board.get(task.taskId)
      const state = boardTask
        ? boardTask.state
        : delivered.has(task.taskId)
          ? 'delivered'
          : 'pending'
      const open = () => {
        if (boardTask) props.onOpenTask?.(boardTask)
      }
      return planTaskItem(t, task, state, open)
    }),
  ])
}

function reviewNodes(t: Translator, review: PlanReviewView | null) {
  const blocking = review && Array.isArray(review.blocking) ? review.blocking : []
  return [
    review
      ? textLine(
          `${t(`detail.verdict.${review.verdict ?? ''}`)} · ${textOr(review.summary, '—')}`,
          'review-summary',
        )
      : mutedLine(t('detail.noPlanReview'), 'no-review'),
    blocking.length > 0 ? labelLine(t('detail.blocking'), 'review-blocking-label') : null,
    blocking.length > 0 ? h(BulletList, { key: 'review-blocking', items: blocking }) : null,
  ]
}

function verificationNodes(t: Translator, verification: VerificationView | null) {
  if (!verification) return [mutedLine(t('detail.noVerification'), 'no-verification')]
  return [
    textLine(
      [
        t(`detail.verdict.${String(verification.verdict)}`),
        verification.fresh === true ? t('detail.verificationFresh') : t('detail.verificationStale'),
        textOr(verification.summary, '—'),
      ].join(' · '),
      'verification-summary',
    ),
  ]
}

function verificationBlockingNodes(t: Translator, verification: VerificationView | null) {
  if (!verification || !Array.isArray(verification.blocking) || verification.blocking.length === 0)
    return []
  return [
    labelLine(t('detail.blocking'), 'verification-blocking-label'),
    h(BulletList, { key: 'verification-blocking', items: verification.blocking }),
  ]
}

function verificationScenarioNodes(t: Translator, verification: VerificationView | null) {
  if (
    !verification ||
    !Array.isArray(verification.scenarios) ||
    verification.scenarios.length === 0
  )
    return []
  return [
    labelLine(t('detail.scenarios'), 'scenarios-label'),
    h(
      'div',
      { key: 'scenarios' },
      verification.scenarios.map((scenario: ScenarioView) =>
        evidencePanel(
          scenario.scenario,
          textLine(`${String(scenario.scenario)} · ${String(scenario.status)}`),
          hasText(scenario.evidence) ? metaLine(scenario.evidence) : null,
        ),
      ),
    ),
  ]
}

function verificationSection(t: Translator, data: DetailDataView) {
  const verification = data.verification || null
  return viewSection(t('detail.verification'), [
    labelLine(t('detail.planReview'), 'review-label'),
    ...reviewNodes(t, data.planReview || null),
    labelLine(t('detail.verification'), 'verification-label'),
    ...verificationNodes(t, verification),
    ...verificationBlockingNodes(t, verification),
    ...verificationScenarioNodes(t, verification),
  ])
}

function admissionDecisionText(t: Translator, admission: NonNullable<DetailDataView['admission']>) {
  const label =
    admission.decision === 'admit'
      ? t('detail.decision.admit')
      : admission.decision === 'block'
        ? t('detail.decision.block')
        : '—'
  return `${label} (${textOr(admission.decision, '—')})`
}

function admissionEvidence(
  t: Translator,
  admission: NonNullable<DetailDataView['admission']> | null,
) {
  return taggedEvidenceCard(
    'admission-evidence',
    'admission',
    t('detail.admission'),
    admission
      ? h(
          'div',
          { className: 'flb-evidence-fields' },
          kvRow(t('detail.admissionDecision'), admissionDecisionText(t, admission), 'decision'),
          kvRow(t('detail.admissionCode'), scalarText(textOr(admission.code, '—')), 'code'),
          kvRow(t('detail.admissionReason'), scalarText(textOr(admission.reason, '—')), 'reason'),
          kvRow(t('detail.admissionAt'), formatMoment(admission.createdAt), 'at'),
        )
      : emptyEvidence('admission', t('detail.admissionEmpty')),
  )
}

function commitEvidence(t: Translator, commit: NonNullable<DetailDataView['commit']> | null) {
  return taggedEvidenceCard(
    'commit-evidence',
    'commit',
    t('detail.commitEvidence'),
    commit
      ? h(
          'div',
          { className: 'flb-evidence-fields' },
          h(
            'div',
            { className: 'flb-card-meta', key: 'sha' },
            `${t('detail.commitSha')}: `,
            h('span', { className: 'flb-detail-code' }, textOr(commit.commitSha, '—')),
          ),
          metaLine(
            `${t('detail.commitMessage')}: ${commitMessageText(commit.commitMessage)}`,
            'message',
          ),
          metaLine(
            `${t('detail.commitFiles')}: ${
              Array.isArray(commit.files) && commit.files.length > 0 ? commit.files.join('、') : '—'
            }`,
            'files',
          ),
          metaLine(`${t('detail.commitAt')}: ${formatMoment(commit.committedAt)}`, 'at'),
        )
      : emptyEvidence('commit', t('detail.commitEmpty')),
  )
}

function evidenceSection(t: Translator, data: DetailDataView) {
  const admission = data.admission && typeof data.admission === 'object' ? data.admission : null
  const commit = data.commit && typeof data.commit === 'object' ? data.commit : null
  return viewSection(t('detail.evidence'), [
    admissionEvidence(t, admission),
    commitEvidence(t, commit),
  ])
}

function artifactRow(t: Translator, artifact: ArtifactView) {
  return evidencePanel(
    artifact.taskId,
    textLine(t('detail.artifactTask', { taskId: artifact.taskId })),
    metaLine(
      `${t('detail.candidate')}: ${shortSha(artifact.candidateSha256)} · ${t('detail.testEvidence')}: ${shortSha(artifact.testEvidenceSha256)} · ${t('detail.reviewEvidence')}: ${shortSha(artifact.reviewSha256)}`,
    ),
    metaLine(
      `${t('detail.authorization')}: ${textOr(artifact.authorizationSource, '—')} · ${t('detail.recordedAt')}: ${formatMoment(artifact.recordedAt)} · ${t('detail.baseline')}: ${shortSha(artifact.baselineCommit)}`,
    ),
  )
}

function acceptanceNodes(t: Translator, acceptance: DetailDataView['acceptanceRecord']) {
  if (!acceptance || !hasText(acceptance.accepted_at)) return []
  return [
    labelLine(t('detail.acceptanceRecord'), 'acceptance-label'),
    textLine(
      t('detail.acceptedMeta', {
        by: textOr(acceptance.accepted_by, '—'),
        time: formatMoment(acceptance.accepted_at),
        source: textOr(acceptance.acceptance_source, '—'),
      }),
      'accepted',
    ),
  ]
}

function candidateSection(t: Translator, candidate: DetailDataView['candidate']) {
  if (!candidate) return null
  return evidencePanel(
    'candidate',
    textLine(t('detail.candidatePackage')),
    metaLine(`SHA-256: ${String(candidate.sha256)}`),
    metaLine(`${textOr(candidate.tarball, '—')} · ${formatMoment(candidate.builtAt)}`),
  )
}

function deliverySection(t: Translator, data: DetailDataView) {
  const progress = data.progress || { total: 0, delivered: 0 }
  const ratio = progress.total > 0 ? Math.round((progress.delivered / progress.total) * 100) : 0
  const artifacts = data.artifacts ?? []
  return viewSection(t('detail.delivery'), [
    h(
      'div',
      { className: 'flb-progress', key: 'progress' },
      h('span', { style: { width: `${String(ratio)}%` } }),
    ),
    metaLine(
      t('detail.progressNote', {
        delivered: progress.delivered,
        total: progress.total,
        failed: progress.failed ?? 0,
        running: progress.running ?? 0,
        awaitingInput: progress.awaitingInput ?? 0,
      }),
      'progress-meta',
    ),
    labelLine(t('detail.artifacts'), 'artifacts-label'),
    artifacts.length === 0
      ? mutedLine(t('detail.noArtifacts'), 'no-artifacts')
      : artifacts.map((artifact: ArtifactView) => artifactRow(t, artifact)),
    ...acceptanceNodes(t, data.acceptanceRecord),
    candidateSection(t, data.candidate),
  ])
}

function approvalSection(t: Translator, data: DetailDataView) {
  const approval = data.approval
  if (!approval) return null
  return viewSection(t('detail.approval'), [
    textLine(
      t('detail.approvedBy', {
        by: approval.approvedBy ?? '',
        at: formatMoment(approval.approvedAt),
        plan: approval.planVersion ?? 0,
      }),
      'approval',
    ),
  ])
}

function failureRoundsSection(
  t: Translator,
  data: DetailDataView,
  tasks: readonly TaskView[],
  onOpenTask: ((task: TaskView) => void) | undefined,
) {
  const failures = data.failureRoundDetails ?? []
  if (failures.length === 0) return null
  const board = new Map(tasks.map((task: TaskView) => [task.taskId, task]))
  return viewSection(
    t('detail.failures'),
    failures.map((round: FailureRoundView) =>
      h(
        'div',
        { className: 'flb-list-item', key: round.roundId },
        metaLine(
          `${String(round.stage)} · ${formatMoment(round.occurredAt)}${round.taskId ? ` · ${round.taskId}` : ''}`,
        ),
        textLine(round.summary),
        round.taskId
          ? openTaskButton(t, () => {
              const boardTask = board.get(round.taskId)
              if (boardTask) onOpenTask?.(boardTask)
            })
          : null,
      ),
    ),
  )
}

function requestsSection(t: Translator, data: DetailDataView) {
  const requests = data.pendingRequests ?? []
  return viewSection(
    t('detail.requests'),
    requests.length === 0
      ? [mutedLine(t('detail.noRequests'), 'none')]
      : requests.map((request: RequestRowView) =>
          h(
            'div',
            { className: 'flb-list-item', key: request.requestId ?? '' },
            metaLine(
              `${String(request.action)} · ${String(request.state)} · ${formatMoment(request.createdAt)}`,
            ),
            textLine(textOr(request.detail, '—')),
          ),
        ),
  )
}

export function RequirementDetail(props: {
  t: Translator
  detail?: DetailStateView | undefined
  tasks?: readonly TaskView[]
  onOpenTask?: ((task: TaskView) => void) | undefined
}) {
  const t = props.t
  const detail = props.detail
  const loading = h(
    'div',
    { className: 'flb-detail' },
    h('div', { className: 'flb-empty' }, t('detail.loading')),
  )
  if (!detail) return null
  if (detail.phase === 'loading') return loading
  if (detail.phase === 'error') {
    return h(
      'div',
      { className: 'flb-detail' },
      h('div', { className: 'flb-error-inline', role: 'alert' }, detail.error || t('detail.error')),
    )
  }
  if (detail.phase !== 'ready' || !detail.data) return loading
  const data = detail.data
  const tasks = props.tasks || []
  const sections = [
    originalSection(t, data),
    requirementSpecSection(t, data, data.analysis || null),
    analysisSection(t, data),
    planSection({ t, data, tasks, onOpenTask: props.onOpenTask }),
    verificationSection(t, data),
    evidenceSection(t, data),
    deliverySection(t, data),
    approvalSection(t, data),
    failureRoundsSection(t, data, tasks, props.onOpenTask),
    requestsSection(t, data),
  ].filter(Boolean)
  return h('div', { className: 'flb-detail' }, ...sections)
}

export function TaskMeta(props: { t: Translator; task: TaskView }) {
  const t = props.t
  const task = props.task
  const row = (label: string, value: React.ReactNode) => h(Kv, { label }, value)
  return h(
    'div',
    { className: 'flb-task-meta' },
    row(t('task.goalTitle'), task.goal || '—'),
    row(t('task.acceptance'), textOr(task.acceptance, '—')),
    row(t('task.dependsOn'), task.dependsOn.length ? task.dependsOn.join('、') : '—'),
    row(t('task.files'), task.files.length ? task.files.join('、') : '—'),
    row(
      t('task.testCommand'),
      task.testCommand && task.testCommand.length ? task.testCommand.join(' ') : '—',
    ),
    row(t('task.verification'), task.verification != null ? t('common.yes') : t('common.no')),
  )
}
function TaskCardHead(props: { t: Translator; task: TaskView; onOpen: (task: TaskView) => void }) {
  const t = props.t
  const task = props.task
  return h(
    'button',
    {
      type: 'button',
      className: 'flb-card-head flb-card-toggle',
      title: t('task.openDetail'),
      onClick: () => {
        props.onOpen(task)
      },
    },
    h(Chip, { tone: textOr(TASK_TONES[task.state], 'idle') }, t(`task.${task.state}`)),
    h(
      'span',
      { className: 'flb-card-meta' },
      t('task.meta', { reqId: task.reqId, plan: task.planVersion }),
    ),
  )
}

function TaskCardSummary(props: {
  t: Translator
  task: TaskView
  stale: boolean
  failed: boolean
  advice: { readonly actions: readonly string[] } | undefined
}) {
  const t = props.t
  const task = props.task
  return [
    h(
      'div',
      { className: 'flb-card-title', title: task.goal },
      t('task.goal', { taskId: task.taskId, goal: task.goal }),
    ),
    task.dependsOn.length > 0
      ? metaLine(`${t('task.dependsOn')}: ${task.dependsOn.join('、')}`)
      : null,
    hasText(task.lastActivity)
      ? h(
          'div',
          { className: 'flb-card-meta' },
          t('task.lastActivity', { time: formatTime(task.lastActivity) }),
          props.stale ? ` · ${t('task.heartbeatStale')}` : '',
        )
      : null,
    props.failed && hasText(task.failureReason)
      ? h('div', { className: 'flb-card-failure' }, task.failureReason)
      : null,
    props.failed && props.advice && props.advice.actions.length > 0
      ? h(
          'div',
          { className: 'flb-card-advice' },
          `${t('task.solution')}：${String(props.advice.actions[0])}`,
        )
      : null,
  ]
}

export function TaskCard(props: {
  t: Translator
  task: TaskView
  retry?: RetryView
  onOpen: (task: TaskView) => void
  onOpenRequirement: (reqId: string) => void
  canRetry: boolean
  onRetry: (task: TaskView) => void
}) {
  const t = props.t
  const task = props.task
  const failed = isFailureState(task.state)
  const advice = task.failureAdvice
  const key = `${task.reqId}:${String(task.planVersion)}:${task.taskId}`
  const retry = props.retry && props.retry.key === key ? props.retry : null
  const stale =
    heartbeatStale(task.lastActivity) &&
    (task.state === 'running' || task.state === 'awaiting_input')
  return h(
    'article',
    { className: 'flb-card', key },
    h(TaskCardHead, { t, task, onOpen: props.onOpen }),
    ...TaskCardSummary({ t, task, stale, failed, advice }),
    h(
      'div',
      { className: 'flb-card-actions' },
      openRequirementButton(t, props.onOpenRequirement, task.reqId),
      failed && props.canRetry
        ? retryAction({ t, task, retry, onRetry: props.onRetry, stop: true })
        : null,
    ),
    retry && retry.message
      ? h('div', { className: 'flb-card-action-message' }, retry.message)
      : null,
  )
}

export function TaskDetailPanel(props: {
  t: Translator
  task: TaskView
  state: { phase: string; error?: string; data?: DetailDataView | null }
  retry?: RetryView | null | undefined
  onRetry: (task: TaskView) => void
  onOpenRequirement: (reqId: string) => void
  onClose: () => void
}) {
  const t = props.t
  const state = props.state
  const close = (event: DomEvent) => {
    event.stopPropagation()
    props.onClose()
  }
  return h(
    'div',
    { className: 'flb-task-overlay', role: 'presentation', onClick: props.onClose },
    h(
      'aside',
      {
        className: 'flb-task-panel',
        role: 'dialog',
        'aria-label': t('task.detail'),
        key: `${props.task.reqId}:${String(props.task.planVersion)}:${props.task.taskId}`,
        onClick: (event: DomEvent) => {
          event.stopPropagation()
        },
      },
      h(
        'div',
        { className: 'flb-task-head' },
        h(
          'div',
          null,
          h('div', { className: 'flb-task-title' }, t('task.detail')),
          metaLine(
            `${props.task.taskId} · ${props.task.reqId} · v${String(props.task.planVersion)}`,
          ),
        ),
        h(
          'button',
          { type: 'button', className: 'flb-task-close', onClick: close },
          t('task.close'),
        ),
      ),
      state.phase === 'loading'
        ? h('div', { className: 'flb-empty' }, t('page.loading'))
        : state.phase === 'error'
          ? h(
              'div',
              { className: 'flb-error-inline', role: 'alert' },
              textOr(state.error, t('page.retry')),
            )
          : state.data
            ? h(TaskDetailBody, {
                t,
                data: state.data,
                task: props.task,
                retry: props.retry,
                onRetry: props.onRetry,
                onOpenRequirement: props.onOpenRequirement,
              })
            : null,
    ),
  )
}
interface TaskDetailBodyProps {
  readonly t: Translator
  readonly data: DetailDataView
  readonly task: TaskView
  readonly retry?: RetryView | null | undefined
  readonly onRetry: (task: TaskView) => void
  readonly onOpenRequirement: (reqId: string) => void
}

function taskStatusHead(t: Translator, data: DetailDataView) {
  const run = data.run || null
  const state = data.waitingForInput === true ? 'awaiting_input' : run ? run.state : 'pending'
  return h(
    'div',
    { className: 'flb-card-meta' },
    h(Chip, { tone: textOr(TASK_TONES[state], 'idle') }, t(`task.${state}`)),
    h(
      'span',
      null,
      t('task.lastActivity', {
        time: run && hasText(run.updatedAt) ? formatTime(run.updatedAt) : '—',
      }),
    ),
  )
}

function taskStatusSection(t: Translator, data: DetailDataView) {
  const run = data.run || null
  const stale =
    run &&
    (run.state === 'running' || data.waitingForInput === true) &&
    heartbeatStale(run.updatedAt)
  return h(
    'div',
    { className: 'flb-task-section', key: 'status' },
    taskStatusHead(t, data),
    data.waitingForInput === true
      ? h(Banner, { tone: 'warn' }, t('task.waitingInputBanner'))
      : null,
    data.requirement && data.requirement.stopRequested === true
      ? h(Banner, { tone: 'warn' }, t('task.stopBanner'))
      : null,
    stale === true ? h(Banner, { tone: 'warn' }, t('task.heartbeatStale')) : null,
    mutedLine(t('task.heartbeatNote')),
  )
}

function taskFailureSection(t: Translator, data: DetailDataView) {
  const run = data.run || null
  if (!run || !isFailureState(run.state) || !hasText(run.reason)) return null
  return viewSection(t('task.failureReason'), [textLine(run.reason, 'reason')])
}

function taskAdviceSection(t: Translator, advice: DetailDataView['advice']) {
  if (!advice) return null
  return viewSection(t('task.solution'), [
    textLine(advice.cause ?? '', 'cause'),
    h(
      'ol',
      { className: 'flb-task-advice', key: 'actions' },
      advice.actions.map((action: string, index: number) => h('li', { key: index }, action)),
    ),
    Array.isArray(advice.scope) && advice.scope.length > 0
      ? mutedLine(`${t('task.files')}: ${advice.scope.join('、')}`, 'scope')
      : null,
  ])
}

function taskRoundsSection(t: Translator, rounds: DetailDataView['failureRounds']) {
  if (!rounds || rounds.length === 0) return null
  return viewSection(
    t('task.failureRounds'),
    rounds.map((round: FailureRoundView) =>
      h(
        'div',
        { className: 'flb-list-item', key: round.roundId },
        metaLine(`${String(round.stage)} · ${formatMoment(round.occurredAt)}`),
        textLine(round.summary ?? ''),
      ),
    ),
  )
}

function taskTestLogSection(t: Translator, data: DetailDataView) {
  if (!hasText(data.testLogTail)) return null
  return viewSection(t('task.testLog'), [
    mutedLine(
      t('task.testLogMeta', {
        path: textOr(data.testLogPath, '—'),
        bytes: data.testLogBytes ?? 0,
      }),
      'meta',
    ),
    data.testLogTruncated === true ? mutedLine(t('task.testLogTruncated'), 'truncated') : null,
    h('pre', { className: 'flb-task-log', key: 'log' }, data.testLogTail),
  ])
}

function taskReviewSection(t: Translator, review: DetailDataView['review']) {
  return viewSection(
    t('task.review'),
    review
      ? [
          kvRow(t('task.reviewVerdict'), textOr(review.verdict, '—'), 'verdict'),
          kvRow(t('task.reviewSummary'), textOr(review.summary, '—'), 'summary'),
          labelLine(t('task.reviewFindings'), 'findings-label'),
          h(BulletList, { key: 'findings', items: review.findings || [] }),
          labelLine(t('task.reviewBlocking'), 'blocking-label'),
          h(BulletList, { key: 'blocking', items: review.blocking || [] }),
          mutedLine(t('task.reviewNote'), 'note'),
        ]
      : [mutedLine(t('task.reviewNone'), 'none')],
  )
}

function taskEvidenceSection(
  t: Translator,
  artifact: DetailDataView['artifact'],
  evidence: DetailDataView['evidence'],
) {
  return viewSection(t('task.evidence'), [
    artifact
      ? evidenceCard(
          'artifact',
          t('task.artifact'),
          metaLine(`${t('detail.candidate')}: ${String(artifact.candidateSha256)}`),
          metaLine(`${t('detail.testEvidence')}: ${String(artifact.testEvidenceSha256)}`),
          metaLine(`${t('detail.reviewEvidence')}: ${String(artifact.reviewSha256)}`),
          metaLine(`${t('detail.authorization')}: ${textOr(artifact.authorizationSource, '—')}`),
          metaLine(`${t('detail.baseline')}: ${String(artifact.baselineCommit)}`),
          metaLine(`${t('detail.recordedAt')}: ${formatMoment(artifact.recordedAt)}`),
        )
      : mutedLine(t('task.artifactMissing'), 'no-artifact'),
    evidence
      ? evidenceCard(
          'evidence',
          t('hint.paths'),
          metaLine(`workspace: ${textOr(evidence.workspacePath, '—')}`),
          metaLine(`candidate: ${textOr(evidence.candidatePath, '—')}`),
          metaLine(`test log: ${textOr(evidence.testLogPath, '—')}`),
          metaLine(`review: ${textOr(evidence.reviewPath, '—')}`),
          metaLine(
            `sessions: ${textOr(evidence.devSession, '—')} / ${textOr(evidence.reviewSession, '—')}`,
          ),
        )
      : mutedLine(t('task.evidenceMissing'), 'no-evidence'),
  ])
}

function taskActivitySection(t: Translator, data: DetailDataView) {
  const activity = data.activity ?? []
  return viewSection(t('task.activity'), [
    data.activityTruncated === true
      ? mutedLine(
          t('task.activityMeta', {
            shown: activity.length,
            total: data.activityTotal ?? activity.length,
          }),
          'meta',
        )
      : null,
    activity.length === 0
      ? mutedLine(t('task.noActivity'), 'none')
      : h(
          'div',
          { className: 'flb-task-activity', key: 'list' },
          activity.map((item: ActivityItemView, index: number) =>
            h(
              'div',
              { className: 'flb-task-activity-item', key: `${item.type}:${String(index)}` },
              h(
                'div',
                { className: 'flb-task-activity-time' },
                `${hasText(item.at) ? formatMoment(item.at) : ''} · ${item.type}`,
              ),
              plainLine(item.summary ?? ''),
            ),
          ),
        ),
  ])
}

function taskActions(props: TaskDetailBodyProps, task: TaskView, retry: RetryView | null) {
  const t = props.t
  return h(
    'div',
    { className: 'flb-task-actions', key: 'actions' },
    retryAction({ t, task, retry, onRetry: props.onRetry, stop: false }),
    props.data.retry && props.data.retry.allowed !== true && hasText(props.data.retry.reason)
      ? h(
          'span',
          { className: 'flb-muted' },
          t('task.retryNotAllowed', { reason: props.data.retry.reason }),
        )
      : null,
    openRequirementButton(t, props.onOpenRequirement, task.reqId),
    retry && retry.message ? h('span', { className: 'flb-muted' }, retry.message) : null,
  )
}

export function TaskDetailBody(props: TaskDetailBodyProps) {
  const t = props.t
  const data = props.data
  const task = data.task || props.task
  const retry = props.retry || null
  const sections = [
    taskStatusSection(t, data),
    h(TaskMeta, { key: 'meta', t, task }),
    taskFailureSection(t, data),
    taskAdviceSection(t, data.advice),
    taskRoundsSection(t, data.failureRounds),
    taskTestLogSection(t, data),
    taskReviewSection(t, data.review),
    taskEvidenceSection(t, data.artifact, data.evidence),
    taskActivitySection(t, data),
    taskActions(props, props.task, retry),
  ].filter(Boolean)
  return h('div', null, ...sections)
}

export function IssueCard(props: {
  t: Translator
  issue: IssueView
  onOpen: (issue: IssueView) => void
}) {
  const t = props.t
  const issue = props.issue
  const tone = ISSUE_TONES[issue.severity]
  const target = () => {
    props.onOpen(issue)
  }
  return h(
    'article',
    { className: 'flb-card', key: issue.issueId, 'data-severity': issue.severity },
    h(
      'button',
      {
        type: 'button',
        className: 'flb-card-head flb-card-toggle',
        title: hasText(issue.taskId) ? t('issue.openTask') : t('issue.openRequirement'),
        onClick: target,
      },
      h(Chip, { tone: textOr(tone, 'warn') }, t(`issue.severity.${issue.severity}`)),
      h(Chip, { tone: 'idle' }, t(`issue.${String(issue.kind)}`)),
      h('span', { className: 'flb-card-meta' }, issue.reqId),
      hasText(issue.taskId)
        ? h('span', { className: 'flb-card-meta' }, t('issue.taskMeta', { taskId: issue.taskId }))
        : null,
    ),
    h('div', { className: 'flb-card-title', title: issue.title }, issue.title),
    hasText(issue.detail) ? metaLine(issue.detail) : null,
    h(
      'div',
      { className: 'flb-card-actions' },
      h(
        'button',
        { type: 'button', className: 'flb-link-button', onClick: target },
        hasText(issue.taskId) ? t('issue.openTask') : t('issue.openRequirement'),
      ),
    ),
  )
}
