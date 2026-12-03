import { h } from './runtime'
import { STAGE_ACTION_LABEL, stageActionsFor } from './part-01'
import { Chip, changeList, formatMoment, heartbeatStale, scalarText, shortSha } from './shared'
export { heartbeatStale } from './shared'
import {
  ISSUE_TONES,
  REQUIREMENT_TONES,
  TASK_TONES,
  formatTime,
  planReviewChip,
  statusLabel,
  verificationChip,
} from './part-03'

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
export function ActionButtons(props: {
  t: Translator
  actions: readonly string[]
  busy?: string | undefined
  skip?: readonly string[]
  onAction: (action: string) => void
}) {
  const t = props.t
  const skip = props.skip instanceof Set ? props.skip : null
  const actions = props.actions.filter((action: string) => skip === null || !skip.has(action))
  const labels: Record<string, string> = {
    plan: t('action.plan'),
    approve: t('action.approve'),
    advance: t('action.advance'),
    verify: t('action.verify'),
    requeue: t('action.requeue'),
    'extend-budget': t('action.extendBudget'),
    'grant-rounds': t('action.grantRounds'),
    'retry-analysis': t('action.retryAnalysis'),
    build: t('action.build'),
    deploy: t('action.deploy'),
    stop: t('action.stop'),
    cancel: t('action.cancel'),
  }
  const titles: Record<string, string> = {
    plan: t('action.planHelp'),
    verify: t('action.verifyHelp'),
    requeue: t('action.requeueHelp'),
    'extend-budget': t('action.extendBudgetHelp'),
    'grant-rounds': t('action.grantRoundsHelp'),
    'retry-analysis': t('action.retryAnalysisHelp'),
    build: t('action.buildHelp'),
    deploy: t('action.deployHelp'),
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
  open?: boolean
  requirement: RequirementView
  stage: string
  tasks: readonly TaskView[]
  onAction: (action: string) => void
  onToggle: () => void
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
function RequirementCardHead(props: {
  t: Translator
  requirement: RequirementView
  open: boolean | undefined
  progress: { readonly total: number; readonly delivered: number }
  onToggle: (reqId: string) => void
}) {
  const t = props.t
  const requirement = props.requirement
  const open = props.open
  const progress = props.progress
  const tone = REQUIREMENT_TONES[requirement.status]
  return h(
    'button',
    {
      type: 'button',
      className: 'flb-card-head flb-card-toggle',
      'aria-expanded': open,
      title: open === true ? t('requirement.collapse') : t('requirement.expand'),
      onClick: () => {
        props.onToggle(requirement.reqId)
      },
    },
    h(Chip, { tone: textOr(tone, 'idle') }, statusLabel(t, requirement.status)),
    h(
      'span',
      { className: 'flb-card-meta' },
      t('requirement.version', { version: requirement.version }),
    ),
    requirement.planVersion === null
      ? h('span', { className: 'flb-card-meta' }, t('requirement.noPlan'))
      : h(
          'span',
          { className: 'flb-card-meta' },
          t('requirement.plan', { plan: requirement.planVersion }),
        ),
    requirement.planVersion === null || !requirement.planReview
      ? null
      : planReviewChip(t, requirement.planReview),
    requirement.verification
      ? verificationChip(t, requirement.verification)
      : progress.total > 0 && progress.delivered === progress.total
        ? verificationChip(t, null)
        : null,
    requirement.stopRequested === true
      ? h(Chip, { tone: 'warn' }, t('requirement.stopRequested'))
      : null,
    h('span', { className: 'flb-chevron', 'aria-hidden': 'true' }, open === true ? '▾' : '▸'),
  )
}

function RequirementCardRunning(props: { t: Translator; task: TaskView | undefined }) {
  const t = props.t
  const task = props.task
  if (!task) return null
  const time = hasText(task.lastActivity) ? formatTime(task.lastActivity) : '—'
  return h(
    'div',
    { className: 'flb-card-running' },
    task.state === 'awaiting_input'
      ? t('task.waitingCard', { taskId: task.taskId, goal: task.goal, time })
      : t('task.runningTask', { taskId: task.taskId, goal: task.goal, time }),
  )
}

function RequirementCardSummary(props: {
  t: Translator
  requirement: RequirementView
  progress: { readonly total: number; readonly delivered: number }
  ratio: number
  runningTask: TaskView | undefined
  failedTasks: readonly TaskView[]
}) {
  const t = props.t
  const requirement = props.requirement
  const progress = props.progress
  return [
    h('div', { className: 'flb-card-title', title: requirement.title }, requirement.title),
    h(
      'div',
      { className: 'flb-card-meta' },
      h('span', null, requirement.reqId),
      h('span', null, formatMoment(requirement.updatedAt)),
      (requirement.failureRounds ?? 0) > 0
        ? h(
            'span',
            null,
            t(
              requirement.remainingRounds === null || requirement.remainingRounds === undefined
                ? 'requirement.failureRoundsUnlimited'
                : 'requirement.failureRounds',
              {
                count: requirement.failureRounds ?? 0,
                remaining: requirement.remainingRounds ?? 0,
              },
            ),
          )
        : null,
      (requirement.clarifications ?? 0) > 0
        ? h(
            'span',
            null,
            t('requirement.clarifications', { count: requirement.clarifications ?? 0 }),
          )
        : null,
    ),
    progress.total > 0
      ? h(
          'div',
          { className: 'flb-progress', title: t('requirement.progress', progress) },
          h('span', { style: { width: `${String(props.ratio)}%` } }),
        )
      : null,
    progress.total > 0
      ? h(
          'div',
          { className: 'flb-card-meta' },
          t('requirement.progress', progress),
          props.failedTasks.length > 0
            ? ` · ${t('requirement.failedTasks', { count: props.failedTasks.length })}`
            : '',
        )
      : null,
    h(RequirementCardRunning, { t, task: props.runningTask }),
  ]
}

export function RequirementCard(props: {
  t: Translator
  requirement: RequirementView
  tasks: readonly TaskView[]
  detail?: DetailStateView | undefined
  open?: boolean
  onToggle: (reqId: string) => void
  busy?: string
  onAction: (requirement: RequirementView, endpoint: string) => void
  actionMessage?: string
  onOpenTask?: ((task: TaskView) => void) | undefined
}) {
  const t = props.t
  const requirement = props.requirement
  const progress = requirement.progress || { total: 0, delivered: 0 }
  const ratio = progress.total > 0 ? Math.round((progress.delivered / progress.total) * 100) : 0
  const runningTask = props.tasks.find(
    (task: TaskView) => task.state === 'running' || task.state === 'awaiting_input',
  )
  const failedTasks = props.tasks.filter((task: TaskView) => isFailureState(task.state))
  const actions = requirement.actions ?? []
  return h(
    'article',
    { className: 'flb-card', 'data-open': props.open, key: requirement.reqId },
    h(RequirementCardHead, {
      t,
      requirement,
      open: props.open,
      progress,
      onToggle: props.onToggle,
    }),
    ...RequirementCardSummary({ t, requirement, progress, ratio, runningTask, failedTasks }),
    actions.length > 0
      ? h(ActionButtons, {
          t,
          actions,
          busy: props.busy,
          onAction: (endpoint: string) => {
            props.onAction(requirement, endpoint)
          },
        })
      : null,
    hasText(props.actionMessage)
      ? h('div', { className: 'flb-card-action-message' }, props.actionMessage)
      : null,
    props.open === true ? h(RequirementDetail, props) : null,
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
        h(
          'div',
          { className: 'flb-card-meta' },
          `${question.questionId} · ${question.status === 'resolved' ? t('detail.specResolved') : t('detail.specOpen')}`,
        ),
        h('div', null, question.text),
        ...questionAnswers.map((answer: AnswerView) =>
          h(
            'div',
            { className: 'flb-muted', key: `answer-${String(answer.answerSeq)}` },
            `${t('detail.answer')} ${String(answer.answerSeq)}：${String(answer.answer)}`,
          ),
        ),
        question.status === 'resolved' && hasText(question.resolution)
          ? h('div', { className: 'flb-muted' }, question.resolution)
          : null,
      )
    }),
  )
}
export function referenceView(t: Translator, analysis: AnalysisView) {
  const items = analysis.references ?? []
  return h(
    'div',
    { className: 'flb-subsection', key: 'references' },
    h('div', { className: 'flb-label' }, t('detail.specReferences')),
    items.length === 0
      ? h('div', { className: 'flb-muted' }, t('detail.specNoReferences'))
      : items.map((item: ItemView) =>
          h(
            'div',
            { key: item.id },
            `${String(item.id)} · ${String(item.kind)} · ${String(item.locator)}`,
            h(
              'div',
              { className: 'flb-muted' },
              `${t('detail.specRefVersion')}：${String(item.version)} · ${t('detail.specRefMapped')}：${[...(item.pointIds || []), ...(item.acceptanceIds || [])].join('、')}`,
            ),
            h('div', null, `${t('detail.specRefExcerpt')}：${String(item.excerpt)}`),
          ),
        ),
  )
}
export function uiMapView(t: Translator, analysis: AnalysisView) {
  const items = analysis.uiMap ?? []
  return h(
    'div',
    { className: 'flb-subsection', key: 'ui-map' },
    h('div', { className: 'flb-label' }, t('detail.specUiMap')),
    items.length === 0
      ? h('div', { className: 'flb-muted' }, t('detail.specNoUiMap'))
      : items.map((item: ItemView) =>
          h(
            'div',
            { key: item.id },
            `${String(item.id)} · ${String(item.entry)} → ${String(item.path)}`,
            h('div', null, item.feedback),
            item.states && item.states.length > 0
              ? h(
                  'div',
                  { className: 'flb-muted' },
                  `${t('detail.specUiStates')}：${item.states.join('、')}`,
                )
              : null,
            h(
              'div',
              { className: 'flb-muted' },
              `${t('detail.specRefMapped')}：${[...(item.pointIds || []), ...(item.acceptanceIds || [])].join('、')}`,
              hasText(item.prototypeRef)
                ? ` · ${t('detail.specUiPrototype')}：${item.prototypeRef}${item.prototypeVersion !== undefined ? ` (${String(item.prototypeVersion)})` : ''}`
                : '',
            ),
          ),
        ),
  )
}
export function sampleView(t: Translator, analysis: AnalysisView) {
  const items = analysis.samples ?? []
  return h(
    'div',
    { className: 'flb-subsection', key: 'samples' },
    h('div', { className: 'flb-label' }, t('detail.specSamples')),
    items.length === 0
      ? h('div', { className: 'flb-muted' }, t('detail.specNoSamples'))
      : items.map((item: ItemView) =>
          h(
            'div',
            { key: item.id },
            `${String(item.id)} · ${item.kind === 'counter_example' ? t('detail.specSampleCounter') : t('detail.specSampleNormal')} · ${(item.acceptanceIds || []).join('、')}`,
            h(
              'div',
              { className: 'flb-muted' },
              `${t('detail.specSampleData')}：${String(item.data)}`,
            ),
            h(
              'div',
              { className: 'flb-muted' },
              `${t('detail.specSamplePrecondition')}：${String(item.precondition)}`,
            ),
            h(
              'div',
              { className: 'flb-muted' },
              `${t('detail.specSampleSteps')}：${(item.steps || []).join(' → ')}`,
            ),
            h('div', null, `${t('detail.specSampleExpected')}：${String(item.expected)}`),
            h(
              'div',
              { className: 'flb-muted' },
              `${t('detail.specSampleObserve')}：${String(item.observeAt)}`,
            ),
          ),
        ),
  )
}
export function qualityView(t: Translator, analysis: AnalysisView) {
  const items = analysis.quality ?? []
  return h(
    'div',
    { className: 'flb-subsection', key: 'quality' },
    h('div', { className: 'flb-label' }, t('detail.specQuality')),
    items.length === 0
      ? h('div', { className: 'flb-muted' }, t('detail.specNoQuality'))
      : items.map((item: ItemView) =>
          h(
            'div',
            { key: item.id },
            `${String(item.id)} · ${String(item.kind)} · ${String(item.metric)}`,
            h('div', null, `${t('detail.specQualityTarget')}：${String(item.target)}`),
            h(
              'div',
              { className: 'flb-muted' },
              `${t('detail.specQualityMeasure')}：${String(item.measure)}`,
            ),
            h(
              'div',
              { className: 'flb-muted' },
              `${t('detail.specRefMapped')}：${[...(item.pointIds || []), ...(item.acceptanceIds || [])].join('、')}`,
            ),
          ),
        ),
  )
}
export function dataView(t: Translator, analysis: AnalysisView) {
  const items = analysis.data ?? []
  return h(
    'div',
    { className: 'flb-subsection', key: 'data' },
    h('div', { className: 'flb-label' }, t('detail.specData')),
    items.length === 0
      ? h('div', { className: 'flb-muted' }, t('detail.specNoData'))
      : items.map((item: ItemView) =>
          h(
            'div',
            { key: item.id },
            `${String(item.id)} · ${String(item.entity)}`,
            h(
              'div',
              { className: 'flb-muted' },
              `${t('detail.specDataFields')}：${(item.fields || []).map((field: { name: string; type: string; constraints?: string }) => `${field.name}:${field.type}${hasText(field.constraints) ? `(${field.constraints})` : ''}`).join('、')}`,
            ),
            hasText(item.retention)
              ? h('div', null, `${t('detail.specDataRetention')}：${item.retention}`)
              : null,
            item.pii === true
              ? h('div', { className: 'flb-block-warn' }, t('detail.specDataPii'))
              : null,
            h(
              'div',
              { className: 'flb-muted' },
              `${t('detail.specRefMapped')}：${[...(item.pointIds || []), ...(item.acceptanceIds || [])].join('、')}`,
            ),
          ),
        ),
  )
}
export function traceabilityView(t: Translator, rows: readonly TraceabilityRowView[]) {
  const items = rows
  if (items.length === 0) return null
  return h(
    'div',
    { className: 'flb-subsection', key: 'traceability' },
    h('div', { className: 'flb-label' }, t('detail.specTraceability')),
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
  return h(
    'div',
    { className: 'flb-subsection', key: 'discovery' },
    h('div', { className: 'flb-label' }, t('detail.specDiscovery')),
    opportunities.length === 0
      ? h('div', { className: 'flb-muted' }, t('detail.specNoDiscovery'))
      : opportunities.map((item: ItemView) =>
          h(
            'div',
            { key: item.id },
            `${String(item.id)} · ${t('detail.specOpportunity')} · ${String(item.statement)}`,
            h(
              'div',
              { className: 'flb-muted' },
              `${String(item.kind)} · ${item.status}${hasText(item.outcome) ? ` · ${item.outcome}` : ''}`,
            ),
            hasText(item.evidence)
              ? h('div', { className: 'flb-muted' }, `${t('detail.specSource')}：${item.evidence}`)
              : null,
            ...solutions
              .filter((solution: SolutionView) => solution.opportunityId === item.id)
              .map((solution: SolutionView) =>
                h(
                  'div',
                  { key: solution.id },
                  `${String(solution.id)} · ${t('detail.specSolution')} · ${String(solution.summary)}${solution.chosen === true ? ` · ${t('detail.specSolutionChosen')}` : ''}`,
                  h(
                    'div',
                    { className: 'flb-muted' },
                    `${t('detail.specSolutionTradeoffs')}：${String(solution.tradeoffs)}`,
                  ),
                  hasText(solution.rationale)
                    ? h(
                        'div',
                        { className: 'flb-muted' },
                        `${t('detail.specSolutionRationale')}：${solution.rationale}`,
                      )
                    : null,
                ),
              ),
          ),
        ),
  )
}
export function reviewView(t: Translator, reviews: readonly ReviewView[]) {
  const items = reviews
  const latest = items[items.length - 1]
  return h(
    'div',
    { className: 'flb-subsection', key: 'reviews' },
    h('div', { className: 'flb-label' }, t('detail.specReviews')),
    !latest
      ? h('div', { className: 'flb-muted' }, t('detail.specNoReviews'))
      : h(
          'div',
          null,
          h(
            'div',
            null,
            `v${String(latest.reviewVersion)} · ${latest.verdict === 'pass' ? t('detail.specReviewPass') : t('detail.specReviewFail')} · ${String(latest.summary)}`,
          ),
          ...(latest.checks || [])
            .filter((check: CheckView) => check.status !== 'pass')
            .map((check: CheckView) =>
              h(
                'div',
                { key: check.check, className: 'flb-muted' },
                `${t('detail.specReviewCheck')} ${String(check.check)} · ${String(check.status)}：${String(check.detail)}`,
              ),
            ),
        ),
  )
}
export function pointView(t: Translator, point: PointView, acceptance: readonly ItemView[]) {
  const items = acceptance.filter(
    (item: ItemView) => Array.isArray(item.pointIds) && item.pointIds.includes(point.id),
  )
  const exceptionText =
    point.exceptions && point.exceptions.status === 'assessed'
      ? arrayOf(point.exceptions.items).join('；') || '—'
      : point.exceptions
        ? `${t(`spec.exceptions.${point.exceptions.status ?? ''}`)}：${textOr(point.exceptions.reason, '—')}`
        : '—'
  return h(
    'div',
    { className: 'flb-subsection', key: point.id },
    h('div', { className: 'flb-label' }, `${point.id} · ${t(`spec.basis.${point.basis ?? ''}`)}`),
    h('div', { className: 'flb-muted' }, `${t('detail.specSource')}：${String(point.source)}`),
    h('div', null, `${t('detail.specPoint')}：${String(point.actor)}`),
    h('div', null, `${t('detail.specTrigger')}：${String(point.trigger)}`),
    h('div', null, `${t('detail.specBehavior')}：${String(point.behavior)}`),
    arrayOf(point.rules).length > 0
      ? h('div', null, `${t('detail.rules')}：${arrayOf(point.rules).join('；')}`)
      : null,
    h('div', null, `${t('detail.specExceptions')}：${exceptionText}`),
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
    h('div', { className: 'flb-label', key: 'scope-label' }, t('detail.specScope')),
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
    h('div', null, `${t('detail.problemPhenomenon')}：${String(problem.phenomenon)}`),
    hasText(problem.impact)
      ? h('div', null, `${t('detail.problemImpact')}：${problem.impact}`)
      : null,
    hasText(problem.repro) ? h('div', null, `${t('detail.problemRepro')}：${problem.repro}`) : null,
    h('div', null, `${t('detail.problemFix')}：${String(problem.fixCriteria)}`),
    hasText(problem.observation)
      ? h('div', null, `${t('detail.problemObservation')}：${problem.observation}`)
      : null,
  )
}

function prototypeView(t: Translator, prototype: AnalysisView['prototype']) {
  if (!prototype) return null
  return h(
    'div',
    { key: 'prototype' },
    h(
      'div',
      null,
      `${t('detail.prototypeStatus')}：${
        prototype.status === 'pending'
          ? t('detail.prototypePending')
          : prototype.status === 'executed'
            ? t('detail.prototypeExecuted')
            : t('detail.prototypeNotApplicable')
      }`,
    ),
    hasText(prototype.locator)
      ? h('div', null, `${t('detail.prototypeLocator')}：${prototype.locator}`)
      : null,
    hasText(prototype.observed)
      ? h('div', null, `${t('detail.prototypeObserved')}：${prototype.observed}`)
      : null,
  )
}

function conflictsView(t: Translator, conflicts: AnalysisView['conflicts']) {
  if (!conflicts || conflicts.length === 0) return null
  return h(
    'div',
    { className: 'flb-block-warn', key: 'conflicts' },
    h('div', { className: 'flb-label' }, t('detail.specConflicts')),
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
  if (!clarifications || clarifications.length === 0) return null
  return h(
    'div',
    { className: 'flb-block-warn', key: 'open' },
    h('div', { className: 'flb-label' }, t('detail.specOpen')),
    h(BulletList, { items: clarifications.map((item) => item.text) }),
  )
}

function stageGapsView(t: Translator, gaps: DetailDataView['stageGaps']) {
  if (!Array.isArray(gaps) || gaps.length === 0) return null
  return h(
    'div',
    { className: 'flb-block-warn', key: 'gaps' },
    h('div', { className: 'flb-label' }, t('detail.specGaps')),
    h(BulletList, { items: gaps.map((gap: { detail: string }) => gap.detail) }),
  )
}

function assumptionsView(
  t: Translator,
  assumptions: readonly ItemView[],
  data: DetailDataView,
  analysis: AnalysisView,
) {
  if (assumptions.length === 0) return null
  return h(
    'div',
    { className: 'flb-subsection', key: 'assumptions' },
    h('div', { className: 'flb-label' }, t('detail.specAssumptions')),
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
      ? h(
          'div',
          { className: 'flb-muted', key: 'change-impact' },
          `${t('detail.specChangeImpact')}：${
            impact.kind === 'none'
              ? t('detail.specChangeNone')
              : `${t('detail.specChangeInvalid')}（${(impact.changed || []).join('、')}）`
          }`,
        )
      : null,
    check
      ? h(
          'div',
          { className: 'flb-muted', key: 'spec-check' },
          `${t('detail.specCheck')}：${check.findings.length === 0 ? t('detail.specCheckPass') : check.findings.join('；')} · ${check.checkedAt}`,
        )
      : null,
    ...(data.changeImpactHistory || [])
      .slice(-1)
      .map((item: ChangeImpactView) =>
        h(
          'div',
          { className: 'flb-muted', key: `impact-${String(item.toAnalysisVersion)}` },
          `${t('detail.specImpactHistory')}：v${String(item.fromAnalysisVersion)}→v${String(item.toAnalysisVersion)} · ${item.kind === 'none' ? t('detail.specChangeNone') : t('detail.specChangeInvalid')}（${(item.changedGroups || []).join('、')}）`,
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
        h(
          'div',
          { className: 'flb-card-meta' },
          `v${String(item.analysisVersion)} · ${t('detail.specAnalysisRecord')} · ${formatMoment(item.createdAt)}`,
        ),
        h('div', null, item.goal),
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
    h('div', { className: 'flb-label', key: 'points-label' }, t('detail.specPoints')),
    ...points.map((point: PointView) => pointView(t, point, acceptance)),
    referenceView(t, analysis),
    traceabilityView(t, data.traceability ?? []),
    discoveryView(t, analysis),
    reviewView(t, data.reviews ?? []),
    discoveryView(t, analysis),
    traceabilityView(t, data.traceability ?? []),
    referenceView(t, analysis),
    uiMapView(t, analysis),
    qualityView(t, analysis),
    dataView(t, analysis),
    sampleView(t, analysis),
    stageGapsView(t, data.stageGaps),
    assumptionsView(t, assumptions, data, analysis),
    h('div', { className: 'flb-label', key: 'changes-label' }, t('detail.specChanges')),
    ...changeLogView(t, data),
    specChangeView(t, data.specChanges, history.length > 1),
    clarificationHistoryView(t, data.clarificationHistory),
    analysisHistoryView(t, history),
  ].filter(Boolean)
  return Section({ title: t('detail.spec'), children })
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
  return Section({
    title: t('detail.original'),
    children: [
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
            versions.map((version: VersionView) =>
              h(
                'div',
                { className: 'flb-version', key: version.version },
                h(
                  'div',
                  { className: 'flb-card-meta' },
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
    ],
  })
}

function listBlock(key: string, label: React.ReactNode, items: readonly string[] | undefined) {
  if (!items || items.length === 0) return null
  return h('div', { key }, h('div', { className: 'flb-label' }, label), h(BulletList, { items }))
}

function analysisMetaView(t: Translator, analysis: AnalysisView) {
  return [
    hasText(analysis.model) || hasText(analysis.promptVersion)
      ? h(
          'div',
          { className: 'flb-muted', key: 'meta' },
          `${t('detail.analysisMeta')}：${textOr(analysis.model, '—')} · ${textOr(analysis.promptVersion, '—')}`,
        )
      : null,
    analysis.toolCalls && analysis.toolCalls.length > 0
      ? h(
          'div',
          { className: 'flb-muted', key: 'tool-calls' },
          `${t('detail.toolCalls')}：${analysis.toolCalls.join('、')}`,
        )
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
    return Section({
      title,
      children: [h('div', { className: 'flb-muted', key: 'none' }, t('detail.noAnalysis'))],
    })
  }
  return Section({
    title,
    children: [
      h(
        Kv,
        { key: 'input-kind', label: t('detail.analysisKind') },
        t(`kind.${textOr(analysis.inputKind, 'requirement')}`),
      ),
      h(Kv, { key: 'goal', label: t('detail.goal') }, analysis.goal),
      h('div', { className: 'flb-label', key: 'scenarios' }, t('detail.scenarios')),
      h(BulletList, { key: 'scenario-list', items: analysis.scenarios }),
      listBlock('rules', t('detail.rules'), analysis.businessRules),
      listBlock('exceptions', t('detail.exceptions'), analysis.exceptions),
      listBlock('non-goals', t('detail.nonGoals'), analysis.nonGoals),
      h('div', { className: 'flb-label', key: 'acceptance' }, t('detail.acceptance')),
      h(BulletList, { key: 'acceptance-list', items: analysis.acceptanceCriteria }),
      (analysis.clarifications?.length ?? 0) > 0
        ? h(
            'div',
            { className: 'flb-block-warn', key: 'clarifications' },
            h('div', { className: 'flb-label' }, t('detail.clarifications')),
            h(BulletList, { items: (analysis.clarifications ?? []).map((item) => item.text) }),
            h('div', { className: 'flb-muted' }, t('detail.clarificationHint')),
          )
        : null,
      ...analysisMetaView(t, analysis),
    ],
  })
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
      h(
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
      ),
    ),
    h('div', { className: 'flb-text' }, task.goal),
    h(
      'div',
      { className: 'flb-card-meta' },
      `${t('detail.dependsOn')}: ${task.dependsOn.join('、') || '—'} · ${t('detail.files')}: ${task.files.join('、') || '—'}`,
    ),
    h('div', { className: 'flb-muted' }, `${t('task.acceptance')}: ${String(task.acceptance)}`),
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
    return Section({
      title: t('detail.planTasks'),
      children: [h('div', { className: 'flb-muted', key: 'no-plan' }, t('detail.noPlanDetail'))],
    })
  }
  const board = new Map(props.tasks.map((task: TaskView) => [task.taskId, task]))
  const delivered = new Set((props.data.artifacts ?? []).map((artifact) => artifact.taskId))
  const planTasks = plan.tasks ?? []
  const solution = plan.technicalSolution
  return Section({
    title: t('detail.plan', { plan: plan.planVersion ?? 0 }),
    children: [
      solution
        ? h(
            'div',
            { className: 'flb-subsection', key: 'solution' },
            h('div', { className: 'flb-label' }, t('detail.technicalSolution')),
            h('div', { className: 'flb-text' }, solution.summary),
            h('div', { className: 'flb-label' }, t('detail.approach')),
            h(BulletList, { items: solution.approach }),
            (solution.risks ?? []).length > 0
              ? h('div', { className: 'flb-label' }, t('detail.risks'))
              : null,
            (solution.risks ?? []).length > 0
              ? h(BulletList, { items: solution.risks ?? [] })
              : null,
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
          const target =
            boardTask || props.tasks.find((item: TaskView) => item.taskId === task.taskId)
          if (target) props.onOpenTask?.(target)
        }
        return planTaskItem(t, task, state, open)
      }),
    ],
  })
}

function reviewNodes(t: Translator, review: PlanReviewView | null) {
  return [
    review
      ? h(
          'div',
          { className: 'flb-text', key: 'review-summary' },
          `${t(`detail.verdict.${review.verdict ?? ''}`)} · ${textOr(review.summary, '—')}`,
        )
      : h('div', { className: 'flb-muted', key: 'no-review' }, t('detail.noPlanReview')),
    review && Array.isArray(review.blocking) && review.blocking.length > 0
      ? h('div', { className: 'flb-label', key: 'review-blocking-label' }, t('detail.blocking'))
      : null,
    review && Array.isArray(review.blocking) && review.blocking.length > 0
      ? h(BulletList, { key: 'review-blocking', items: review.blocking })
      : null,
  ]
}

function verificationNodes(t: Translator, verification: VerificationView | null) {
  if (!verification) {
    return [
      h('div', { className: 'flb-muted', key: 'no-verification' }, t('detail.noVerification')),
    ]
  }
  return [
    h(
      'div',
      { className: 'flb-text', key: 'verification-summary' },
      [
        t(`detail.verdict.${String(verification.verdict)}`),
        verification.fresh === true ? t('detail.verificationFresh') : t('detail.verificationStale'),
        textOr(verification.summary, '—'),
      ].join(' · '),
    ),
  ]
}

function verificationBlockingNodes(t: Translator, verification: VerificationView | null) {
  if (!verification || !Array.isArray(verification.blocking) || verification.blocking.length === 0)
    return []
  return [
    h('div', { className: 'flb-label', key: 'verification-blocking-label' }, t('detail.blocking')),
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
    h('div', { className: 'flb-label', key: 'scenarios-label' }, t('detail.scenarios')),
    h(
      'div',
      { key: 'scenarios' },
      verification.scenarios.map((scenario: ScenarioView) =>
        h(
          'div',
          { className: 'flb-evidence', key: scenario.scenario },
          h(
            'div',
            { className: 'flb-text' },
            `${String(scenario.scenario)} · ${String(scenario.status)}`,
          ),
          hasText(scenario.evidence)
            ? h('div', { className: 'flb-card-meta' }, scenario.evidence)
            : null,
        ),
      ),
    ),
  ]
}

function verificationSection(t: Translator, data: DetailDataView) {
  const verification = data.verification || null
  return Section({
    title: t('detail.verification'),
    children: [
      h('div', { className: 'flb-label', key: 'review-label' }, t('detail.planReview')),
      ...reviewNodes(t, data.planReview || null),
      h('div', { className: 'flb-label', key: 'verification-label' }, t('detail.verification')),
      ...verificationNodes(t, verification),
      ...verificationBlockingNodes(t, verification),
      ...verificationScenarioNodes(t, verification),
    ],
  })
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
  return h(
    'div',
    { className: 'flb-evidence', key: 'admission-evidence', 'data-evidence': 'admission' },
    h('div', { className: 'flb-label' }, t('detail.admission')),
    admission
      ? h(
          'div',
          { className: 'flb-evidence-fields' },
          h(
            Kv,
            { label: t('detail.admissionDecision'), key: 'decision' },
            admissionDecisionText(t, admission),
          ),
          h(
            Kv,
            { label: t('detail.admissionCode'), key: 'code' },
            scalarText(textOr(admission.code, '—')),
          ),
          h(
            Kv,
            { label: t('detail.admissionReason'), key: 'reason' },
            scalarText(textOr(admission.reason, '—')),
          ),
          h(Kv, { label: t('detail.admissionAt'), key: 'at' }, formatMoment(admission.createdAt)),
        )
      : h(
          'div',
          { className: 'flb-muted', 'data-evidence-empty': 'admission' },
          t('detail.admissionEmpty'),
        ),
  )
}

function commitEvidence(t: Translator, commit: NonNullable<DetailDataView['commit']> | null) {
  return h(
    'div',
    { className: 'flb-evidence', key: 'commit-evidence', 'data-evidence': 'commit' },
    h('div', { className: 'flb-label' }, t('detail.commitEvidence')),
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
          h(
            'div',
            { className: 'flb-card-meta', key: 'message' },
            `${t('detail.commitMessage')}: ${commitMessageText(commit.commitMessage)}`,
          ),
          h(
            'div',
            { className: 'flb-card-meta', key: 'files' },
            `${t('detail.commitFiles')}: ${
              Array.isArray(commit.files) && commit.files.length > 0 ? commit.files.join('、') : '—'
            }`,
          ),
          h(
            'div',
            { className: 'flb-card-meta', key: 'at' },
            `${t('detail.commitAt')}: ${formatMoment(commit.committedAt)}`,
          ),
        )
      : h(
          'div',
          { className: 'flb-muted', 'data-evidence-empty': 'commit' },
          t('detail.commitEmpty'),
        ),
  )
}

function evidenceSection(t: Translator, data: DetailDataView) {
  const admission = data.admission && typeof data.admission === 'object' ? data.admission : null
  const commit = data.commit && typeof data.commit === 'object' ? data.commit : null
  return Section({
    title: t('detail.evidence'),
    children: [admissionEvidence(t, admission), commitEvidence(t, commit)],
  })
}

function artifactRow(t: Translator, artifact: ArtifactView) {
  return h(
    'div',
    { className: 'flb-evidence', key: artifact.taskId },
    h('div', { className: 'flb-text' }, t('detail.artifactTask', { taskId: artifact.taskId })),
    h(
      'div',
      { className: 'flb-card-meta' },
      `${t('detail.candidate')}: ${shortSha(artifact.candidateSha256)} · ${t('detail.testEvidence')}: ${shortSha(artifact.testEvidenceSha256)} · ${t('detail.reviewEvidence')}: ${shortSha(artifact.reviewSha256)}`,
    ),
    h(
      'div',
      { className: 'flb-card-meta' },
      `${t('detail.authorization')}: ${textOr(artifact.authorizationSource, '—')} · ${t('detail.recordedAt')}: ${formatMoment(artifact.recordedAt)} · ${t('detail.baseline')}: ${shortSha(artifact.baselineCommit)}`,
    ),
  )
}

function acceptanceNodes(t: Translator, acceptance: DetailDataView['acceptanceRecord']) {
  if (!acceptance || !hasText(acceptance.accepted_at)) return []
  return [
    h('div', { className: 'flb-label', key: 'acceptance-label' }, t('detail.acceptanceRecord')),
    h(
      'div',
      { className: 'flb-text', key: 'accepted' },
      t('detail.acceptedMeta', {
        by: textOr(acceptance.accepted_by, '—'),
        time: formatMoment(acceptance.accepted_at),
        source: textOr(acceptance.acceptance_source, '—'),
      }),
    ),
  ]
}

function candidateSection(t: Translator, candidate: DetailDataView['candidate']) {
  if (!candidate) return null
  return h(
    'div',
    { className: 'flb-evidence', key: 'candidate' },
    h('div', { className: 'flb-text' }, t('detail.candidatePackage')),
    h('div', { className: 'flb-card-meta' }, `SHA-256: ${String(candidate.sha256)}`),
    h(
      'div',
      { className: 'flb-card-meta' },
      `${textOr(candidate.tarball, '—')} · ${formatMoment(candidate.builtAt)}`,
    ),
  )
}

function deliverySection(t: Translator, data: DetailDataView) {
  const progress = data.progress || { total: 0, delivered: 0 }
  const ratio = progress.total > 0 ? Math.round((progress.delivered / progress.total) * 100) : 0
  const artifacts = data.artifacts ?? []
  return Section({
    title: t('detail.delivery'),
    children: [
      h(
        'div',
        { className: 'flb-progress', key: 'progress' },
        h('span', { style: { width: `${String(ratio)}%` } }),
      ),
      h(
        'div',
        { className: 'flb-card-meta', key: 'progress-meta' },
        t('detail.progressNote', {
          delivered: progress.delivered,
          total: progress.total,
          failed: progress.failed ?? 0,
          running: progress.running ?? 0,
          awaitingInput: progress.awaitingInput ?? 0,
        }),
      ),
      h('div', { className: 'flb-label', key: 'artifacts-label' }, t('detail.artifacts')),
      artifacts.length === 0
        ? h('div', { className: 'flb-muted', key: 'no-artifacts' }, t('detail.noArtifacts'))
        : artifacts.map((artifact: ArtifactView) => artifactRow(t, artifact)),
      ...acceptanceNodes(t, data.acceptanceRecord),
      candidateSection(t, data.candidate),
    ],
  })
}

function approvalSection(t: Translator, data: DetailDataView) {
  const approval = data.approval
  if (!approval) return null
  return Section({
    title: t('detail.approval'),
    children: [
      h(
        'div',
        { className: 'flb-text', key: 'approval' },
        t('detail.approvedBy', {
          by: approval.approvedBy ?? '',
          at: formatMoment(approval.approvedAt),
          plan: approval.planVersion ?? 0,
        }),
      ),
    ],
  })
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
  return Section({
    title: t('detail.failures'),
    children: failures.map((round: FailureRoundView) =>
      h(
        'div',
        { className: 'flb-list-item', key: round.roundId },
        h(
          'div',
          { className: 'flb-card-meta' },
          `${String(round.stage)} · ${formatMoment(round.occurredAt)}${round.taskId ? ` · ${round.taskId}` : ''}`,
        ),
        h('div', { className: 'flb-text' }, round.summary),
        round.taskId
          ? h(
              'button',
              {
                type: 'button',
                className: 'flb-link-button',
                onClick: (event: DomEvent) => {
                  event.stopPropagation()
                  const boardTask = board.get(round.taskId)
                  if (boardTask) onOpenTask?.(boardTask)
                },
              },
              t('detail.openTask'),
            )
          : null,
      ),
    ),
  })
}

function requestsSection(t: Translator, data: DetailDataView) {
  const requests = data.pendingRequests ?? []
  return Section({
    title: t('detail.requests'),
    children:
      requests.length === 0
        ? [h('div', { className: 'flb-muted', key: 'none' }, t('detail.noRequests'))]
        : requests.map((request: RequestRowView) =>
            h(
              'div',
              { className: 'flb-list-item', key: request.requestId ?? '' },
              h(
                'div',
                { className: 'flb-card-meta' },
                `${String(request.action)} · ${String(request.state)} · ${formatMoment(request.createdAt)}`,
              ),
              h('div', { className: 'flb-text' }, textOr(request.detail, '—')),
            ),
          ),
  })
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
  return h(
    'div',
    { className: 'flb-task-meta' },
    h(Kv, { label: t('task.goalTitle') }, task.goal || '—'),
    h(Kv, { label: t('task.acceptance') }, textOr(task.acceptance, '—')),
    h(Kv, { label: t('task.dependsOn') }, task.dependsOn.length ? task.dependsOn.join('、') : '—'),
    h(Kv, { label: t('task.files') }, task.files.length ? task.files.join('、') : '—'),
    h(
      Kv,
      { label: t('task.testCommand') },
      task.testCommand && task.testCommand.length ? task.testCommand.join(' ') : '—',
    ),
    h(
      Kv,
      { label: t('task.verification') },
      task.verification != null ? t('common.yes') : t('common.no'),
    ),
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
      ? h(
          'div',
          { className: 'flb-card-meta' },
          `${t('task.dependsOn')}: ${task.dependsOn.join('、')}`,
        )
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
      h(
        'button',
        {
          type: 'button',
          className: 'flb-link-button',
          onClick: () => {
            props.onOpenRequirement(task.reqId)
          },
        },
        t('task.openRequirement'),
      ),
      failed && props.canRetry
        ? h(
            'button',
            {
              type: 'button',
              className: 'flb-card-action',
              disabled: Boolean(retry && retry.busy),
              title: t('task.retryHelp'),
              onClick: (event: DomEvent) => {
                event.stopPropagation()
                props.onRetry(task)
              },
            },
            retry && retry.busy ? t('task.retrying') : t('task.retry'),
          )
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
          h(
            'div',
            { className: 'flb-card-meta' },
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
    h('div', { className: 'flb-muted' }, t('task.heartbeatNote')),
  )
}

function taskFailureSection(t: Translator, data: DetailDataView) {
  const run = data.run || null
  if (!run || !isFailureState(run.state) || !hasText(run.reason)) return null
  return Section({
    title: t('task.failureReason'),
    children: [h('div', { className: 'flb-text', key: 'reason' }, run.reason)],
  })
}

function taskAdviceSection(t: Translator, advice: DetailDataView['advice']) {
  if (!advice) return null
  return Section({
    title: t('task.solution'),
    children: [
      h('div', { className: 'flb-text', key: 'cause' }, advice.cause ?? ''),
      h(
        'ol',
        { className: 'flb-task-advice', key: 'actions' },
        advice.actions.map((action: string, index: number) => h('li', { key: index }, action)),
      ),
      Array.isArray(advice.scope) && advice.scope.length > 0
        ? h(
            'div',
            { className: 'flb-muted', key: 'scope' },
            `${t('task.files')}: ${advice.scope.join('、')}`,
          )
        : null,
    ],
  })
}

function taskRoundsSection(t: Translator, rounds: DetailDataView['failureRounds']) {
  if (!rounds || rounds.length === 0) return null
  return Section({
    title: t('task.failureRounds'),
    children: rounds.map((round: FailureRoundView) =>
      h(
        'div',
        { className: 'flb-list-item', key: round.roundId },
        h(
          'div',
          { className: 'flb-card-meta' },
          `${String(round.stage)} · ${formatMoment(round.occurredAt)}`,
        ),
        h('div', { className: 'flb-text' }, round.summary ?? ''),
      ),
    ),
  })
}

function taskTestLogSection(t: Translator, data: DetailDataView) {
  if (!hasText(data.testLogTail)) return null
  return Section({
    title: t('task.testLog'),
    children: [
      h(
        'div',
        { className: 'flb-muted', key: 'meta' },
        t('task.testLogMeta', {
          path: textOr(data.testLogPath, '—'),
          bytes: data.testLogBytes ?? 0,
        }),
      ),
      data.testLogTruncated === true
        ? h('div', { className: 'flb-muted', key: 'truncated' }, t('task.testLogTruncated'))
        : null,
      h('pre', { className: 'flb-task-log', key: 'log' }, data.testLogTail),
    ],
  })
}

function taskReviewSection(t: Translator, review: DetailDataView['review']) {
  return Section({
    title: t('task.review'),
    children: review
      ? [
          h(Kv, { key: 'verdict', label: t('task.reviewVerdict') }, textOr(review.verdict, '—')),
          h(Kv, { key: 'summary', label: t('task.reviewSummary') }, textOr(review.summary, '—')),
          h('div', { className: 'flb-label', key: 'findings-label' }, t('task.reviewFindings')),
          h(BulletList, { key: 'findings', items: review.findings || [] }),
          h('div', { className: 'flb-label', key: 'blocking-label' }, t('task.reviewBlocking')),
          h(BulletList, { key: 'blocking', items: review.blocking || [] }),
          h('div', { className: 'flb-muted', key: 'note' }, t('task.reviewNote')),
        ]
      : [h('div', { className: 'flb-muted', key: 'none' }, t('task.reviewNone'))],
  })
}

function taskEvidenceSection(
  t: Translator,
  artifact: DetailDataView['artifact'],
  evidence: DetailDataView['evidence'],
) {
  return Section({
    title: t('task.evidence'),
    children: [
      artifact
        ? h(
            'div',
            { className: 'flb-evidence', key: 'artifact' },
            h('div', { className: 'flb-label' }, t('task.artifact')),
            metaLine(`${t('detail.candidate')}: ${String(artifact.candidateSha256)}`),
            metaLine(`${t('detail.testEvidence')}: ${String(artifact.testEvidenceSha256)}`),
            metaLine(`${t('detail.reviewEvidence')}: ${String(artifact.reviewSha256)}`),
            metaLine(`${t('detail.authorization')}: ${textOr(artifact.authorizationSource, '—')}`),
            metaLine(`${t('detail.baseline')}: ${String(artifact.baselineCommit)}`),
            metaLine(`${t('detail.recordedAt')}: ${formatMoment(artifact.recordedAt)}`),
          )
        : h('div', { className: 'flb-muted', key: 'no-artifact' }, t('task.artifactMissing')),
      evidence
        ? h(
            'div',
            { className: 'flb-evidence', key: 'evidence' },
            h('div', { className: 'flb-label' }, t('hint.paths')),
            metaLine(`workspace: ${textOr(evidence.workspacePath, '—')}`),
            metaLine(`candidate: ${textOr(evidence.candidatePath, '—')}`),
            metaLine(`test log: ${textOr(evidence.testLogPath, '—')}`),
            metaLine(`review: ${textOr(evidence.reviewPath, '—')}`),
            metaLine(
              `sessions: ${textOr(evidence.devSession, '—')} / ${textOr(evidence.reviewSession, '—')}`,
            ),
          )
        : h('div', { className: 'flb-muted', key: 'no-evidence' }, t('task.evidenceMissing')),
    ],
  })
}

function taskActivitySection(t: Translator, data: DetailDataView) {
  const activity = data.activity ?? []
  return Section({
    title: t('task.activity'),
    children: [
      data.activityTruncated === true
        ? h(
            'div',
            { className: 'flb-muted', key: 'meta' },
            t('task.activityMeta', {
              shown: activity.length,
              total: data.activityTotal ?? activity.length,
            }),
          )
        : null,
      activity.length === 0
        ? h('div', { className: 'flb-muted', key: 'none' }, t('task.noActivity'))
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
                h('div', null, item.summary ?? ''),
              ),
            ),
          ),
    ],
  })
}

function taskActions(props: TaskDetailBodyProps, task: TaskView, retry: RetryView | null) {
  const t = props.t
  return h(
    'div',
    { className: 'flb-task-actions', key: 'actions' },
    h(
      'button',
      {
        type: 'button',
        className: 'flb-card-action',
        disabled: Boolean(retry && retry.busy),
        title: t('task.retryHelp'),
        onClick: () => {
          props.onRetry(task)
        },
      },
      retry && retry.busy ? t('task.retrying') : t('task.retry'),
    ),
    props.data.retry && props.data.retry.allowed !== true && hasText(props.data.retry.reason)
      ? h(
          'span',
          { className: 'flb-muted' },
          t('task.retryNotAllowed', { reason: props.data.retry.reason }),
        )
      : null,
    h(
      'button',
      {
        type: 'button',
        className: 'flb-link-button',
        onClick: () => {
          props.onOpenRequirement(task.reqId)
        },
      },
      t('task.openRequirement'),
    ),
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
    hasText(issue.detail) ? h('div', { className: 'flb-card-meta' }, issue.detail) : null,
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
