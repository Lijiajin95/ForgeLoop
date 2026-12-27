import { execIdentity, isHistorical } from './execution-identity'
import { ReactRuntime, h } from './runtime'
import { messageOf } from './part-01'
import { Chip, formatMoment, hasText } from './shared'
import { ISSUE_TONES, REQUIREMENT_TONES, TASK_TONES, statusLabel } from './part-03'
import { ActionButtons, BulletList, Kv, RequirementDetail, heartbeatStale } from './part-04'

const has = (value?: string | null): value is string => value != null && value !== ''

const or = (value: string | undefined, fallback: string): string => (has(value) ? value : fallback)

const hasNote = (note?: unknown) => note != null && note !== false && note !== '' && note !== 0

const stateChip = (t: Translator, state: string) =>
  h(Chip, { tone: wbStateTone(state) }, wbStateLabel(t, state))

const issueSeverityChip = (t: Translator, issue: IssueView) =>
  h(Chip, { tone: or(ISSUE_TONES[issue.severity], 'warn') }, t(`issue.severity.${issue.severity}`))

const metaRow = (text: string) => h('div', { className: 'flb-card-meta' }, text)

const subText = (content: React.ReactNode) => h('div', { className: 'flb-wb-sub' }, content)

const subSpan = (content: React.ReactNode) => h('span', { className: 'flb-wb-sub' }, content)

const labelLine = (content: React.ReactNode) => h('div', { className: 'flb-label' }, content)

const taskText = (content: React.ReactNode) => h('div', { className: 'flb-task-text' }, content)

const kvRow = (t: Translator, label: string, value: React.ReactNode) =>
  h(Kv, { label: t(label) }, value)

const actionsBox = (...children: React.ReactNode[]) =>
  h('div', { className: 'flb-hier-actions' }, ...children)

const cardHead = (...children: React.ReactNode[]) =>
  h('div', { className: 'flb-hier-card-head' }, ...children)

const cardMeta = (...children: React.ReactNode[]) =>
  h('div', { className: 'flb-hier-card-meta' }, ...children)

const banner = (t: Translator, key: string) =>
  h('div', { className: 'flb-banner', 'data-tone': 'warn', style: { marginTop: '6px' } }, t(key))

const actionMessage = (content: React.ReactNode, role?: 'status') =>
  h('div', { className: 'flb-card-action-message', role }, content)

const sectionBox = (
  label: React.ReactNode,
  style: React.CSSProperties | undefined,
  ...children: React.ReactNode[]
) => h('div', { className: 'flb-section', style }, labelLine(label), ...children)

const artifactHashRows = (artifact: {
  readonly candidateSha256?: unknown
  readonly testEvidenceSha256?: unknown
  readonly reviewSha256?: unknown
}) => [
  metaRow(`candidate: ${String(artifact.candidateSha256)}`),
  metaRow(`test: ${String(artifact.testEvidenceSha256)}`),
  metaRow(`review: ${String(artifact.reviewSha256)}`),
]

const recordedRow = (t: Translator, recordedAt: Parameters<typeof formatMoment>[0]) =>
  metaRow(t('detail.recordedAt') + ': ' + formatMoment(recordedAt))

const copyLabel = (t: Translator, key: string) => t('wb.copy') + ' · ' + t(key)

const emptyBox = (...content: React.ReactNode[]) =>
  h('div', { className: 'flb-side-empty' }, ...content)

const alertBox = (content: React.ReactNode) =>
  h('div', { className: 'flb-error-inline', role: 'alert' }, content)

const button = (
  className: string,
  label: React.ReactNode,
  onClick: () => void,
  options?: { disabled?: boolean; key?: string },
) =>
  h(
    'button',
    { type: 'button', className, disabled: options?.disabled, key: options?.key, onClick },
    label,
  )

const plainButton = (label: React.ReactNode, onClick: () => void) =>
  h('button', { type: 'button', onClick }, label)

export let t: Translator

export function setT(value: Translator) {
  t = value
}

export function wbStateLabel(t: Translator, state: string) {
  const stateKeys: Record<string, string> = {
    running: 'task.running',
    failed: 'task.failed',
    blocked: 'task.blocked',
    awaiting_input: 'task.awaiting_input',
    awaiting_user: 'task.awaiting_user',
    delivered: 'task.delivered',
    pending: 'task.pending',
  }
  const key = stateKeys[state]
  return has(key) ? t(key) : statusLabel(t, state)
}

export function wbStateTone(state: string) {
  return or(TASK_TONES[state], 'idle')
}

export function wbIssueFor(issues: readonly IssueView[], task: TaskView) {
  return issues.find(
    (issue: IssueView) => issue.reqId === task.reqId && issue.taskId === task.taskId,
  )
}

export function wbTasksOf(tasks: readonly TaskView[], requirement: RequirementView) {
  return tasks.filter(
    (task: TaskView) =>
      task.reqId === requirement.reqId && task.planVersion === requirement.planVersion,
  )
}

export function wbPredecessors(tasks: readonly TaskView[], task: TaskView) {
  return task.dependsOn
    .map((taskId: string) => tasks.find((candidate: TaskView) => candidate.taskId === taskId))
    .filter((candidate): candidate is TaskView => candidate !== undefined)
}

export function wbSuccessors(tasks: readonly TaskView[], task: TaskView) {
  return tasks.filter((candidate: TaskView) => candidate.dependsOn.includes(task.taskId))
}

function nullableValue<T>(value: T): T | null | undefined {
  return value
}

export function wbCopy(text: string, t: Translator, notify: (message: string) => void) {
  if (!text) return
  const clipboard = nullableValue<{ readonly writeText?: (value: string) => Promise<void> }>(
    navigator.clipboard,
  )
  const failed = () => {
    notify(t('wb.copyFailed') + ': ' + text)
  }
  if (!clipboard || typeof clipboard.writeText !== 'function') {
    failed()
    return
  }
  clipboard.writeText(text).then(() => {
    notify(t('wb.copied'))
  }, failed)
}

export function TaskRow(props: {
  t: Translator
  task: TaskView
  tasks: readonly TaskView[]
  issue?: IssueView | undefined
  selected?: boolean | undefined
  onOpenTask: (reqId: string, taskId: string, view: string) => void
  onOpenIssue?: ((issue: IssueView) => void) | undefined
}) {
  const t = props.t
  const task = props.task
  const tasks = props.tasks
  const issue = props.issue
  const failureReason = task.failureReason
  const predecessors = wbPredecessors(tasks, task)
  const successors = wbSuccessors(tasks, task)
  const openTask = (taskId: string, view: string) => props.onOpenTask(task.reqId, taskId, view)
  return h(
    'article',
    { className: 'flb-hier-card', 'data-selected': props.selected === true ? 'true' : undefined },
    cardHead(
      h('span', { className: 'flb-tree-kind' }, task.taskId),
      stateChip(t, task.state),
      button('flb-hier-card-title', task.goal, () => openTask(task.taskId, 'overview')),
    ),
    cardMeta(
      has(task.lastActivity)
        ? t('wb.lastActivity') + ': ' + formatMoment(task.lastActivity)
        : t('wb.pendingState'),
    ),
    cardMeta(
      h('span', null, t('wb.predecessors') + ':'),
      predecessors.length > 0
        ? predecessors.map((predecessor: TaskView) =>
            button(
              'flb-link-button',
              predecessor.taskId + ' · ' + wbStateLabel(t, predecessor.state),
              () => openTask(predecessor.taskId, 'relations'),
              { key: predecessor.taskId },
            ),
          )
        : h('span', null, t('wb.noPredecessors')),
      successors.length > 0
        ? h(
            'span',
            null,
            t('wb.successors') + ': ' + successors.map((next: TaskView) => next.taskId).join('、'),
          )
        : null,
    ),
    has(failureReason) ? h('div', { className: 'flb-card-failure' }, failureReason) : null,
    issue
      ? button('flb-hier-issue', '⚠ ' + issue.title, () => {
          props.onOpenIssue?.(issue)
        })
      : null,
    h(
      'div',
      { className: 'flb-hier-card-actions' },
      button('flb-card-action', t('wb.openExecution'), () => openTask(task.taskId, 'activity')),
      button('flb-link-button', t('wb.openTask'), () => openTask(task.taskId, 'overview')),
    ),
  )
}

export function RelationsPanel(props: {
  t: Translator
  requirement: RequirementView
  current: TaskView | null | undefined
  tasks: readonly TaskView[]
  onOpenTask: (reqId: string, taskId: string, view: string) => void
}) {
  const t = props.t
  const requirement = props.requirement
  const tasks = props.tasks
  const current = props.current || null
  const node = (task: TaskView, isCurrent = false) => {
    const predecessors = wbPredecessors(tasks, task)
    const waiting = predecessors.filter(
      (predecessor: TaskView) => predecessor.state !== 'delivered',
    )
    return h(
      'button',
      {
        type: 'button',
        className: 'flb-rel-node',
        'data-current': isCurrent ? 'true' : undefined,
        onClick: () => {
          props.onOpenTask(requirement.reqId, task.taskId, 'relations')
        },
      },
      h(
        'span',
        { className: 'flb-hier-card-head' },
        h('span', { className: 'flb-tree-kind' }, task.taskId),
        stateChip(t, task.state),
      ),
      taskText(task.goal),
      h(
        'div',
        { className: 'flb-wb-sub' },
        predecessors.length === 0
          ? t('wb.noPredecessors')
          : waiting.length > 0
            ? t('wb.wait', {
                tasks: waiting.map((predecessor: TaskView) => predecessor.taskId).join('、'),
              })
            : t('wb.dependencyReady'),
      ),
    )
  }
  const edge = (key: string, from: React.ReactNode, to: React.ReactNode) =>
    h(
      'div',
      { className: 'flb-rel-edge', key },
      from,
      h('span', { className: 'flb-rel-arrow' }, '→'),
      to,
    )
  if (current) {
    const before = wbPredecessors(tasks, current)
    const after = wbSuccessors(tasks, current)
    return h(
      'div',
      { className: 'flb-relations' },
      h('div', { className: 'flb-rel-label' }, t('wb.predecessors')),
      before.length > 0
        ? before.map((task: TaskView) => edge(task.taskId, node(task), node(current, true)))
        : subText(t('wb.noPredecessors')),
      h('div', { className: 'flb-rel-label' }, t('wb.successors')),
      after.length > 0
        ? after.map((task: TaskView) => edge(task.taskId, node(current, true), node(task)))
        : subText(t('wb.noSuccessors')),
    )
  }
  const edges = tasks.flatMap((task) =>
    wbPredecessors(tasks, task).map((predecessor) => ({ predecessor, task })),
  )
  return h(
    'div',
    { className: 'flb-relations' },
    h(
      'div',
      { className: 'flb-wb-sub' },
      `${t('wb.dependencies')} · ${String(tasks.length)} / ${String(edges.length)}`,
    ),
    edges.length > 0
      ? edges.map(({ predecessor, task }) =>
          edge(predecessor.taskId + ':' + task.taskId, node(predecessor), node(task)),
        )
      : subText(t('wb.noPredecessors')),
    tasks
      .filter(
        (task: TaskView) => task.dependsOn.length === 0 && wbSuccessors(tasks, task).length === 0,
      )
      .map((task: TaskView) => h('div', { key: task.taskId }, node(task))),
  )
}

interface TaskOverviewProps {
  t: Translator
  task: TaskView
  detail: DetailStateView
  retry?: RetryView | undefined
  onOpenExecution: (task: TaskView, view: string) => void
  onRetry: (task: TaskView) => void
  onOpenRequirement: (reqId: string) => void
}

function taskStale(run: TaskView | null, waiting: boolean | undefined) {
  return (
    run !== null && (run.state === 'running' || waiting === true) && heartbeatStale(run.updatedAt)
  )
}

function taskGoalSection(t: Translator, task: TaskView) {
  return sectionBox(
    t('wb.taskGoal'),
    { marginTop: '8px' },
    taskText(task.goal),
    kvRow(t, 'wb.acceptance', or(task.acceptance, '—')),
    kvRow(t, 'task.testCommand', (task.testCommand || []).join(' ')),
    kvRow(t, 'wb.files', task.files.length ? task.files.join('、') : '—'),
    kvRow(
      t,
      'wb.dependsOn',
      task.dependsOn.length ? task.dependsOn.join('、') : t('wb.noPredecessors'),
    ),
    task.verification != null ? kvRow(t, 'task.verification', t('common.yes')) : null,
  )
}

function taskOverviewSections(t: Translator, task: TaskView, data: DetailDataView) {
  const run = data.run || null
  const advice = data.advice || null
  return [
    taskGoalSection(t, task),
    run
      ? sectionBox(
          t('task.lastActivity'),
          undefined,
          taskText(or(run.reason, wbStateLabel(t, run.state))),
          subText(formatMoment(run.updatedAt)),
        )
      : null,
    advice
      ? sectionBox(
          t('task.failureReason'),
          undefined,
          taskText(or(advice.cause, '—')),
          labelLine(t('task.failureAction')),
          h(BulletList, { items: advice.actions }),
        )
      : null,
  ]
}

function TaskOverviewActions(props: TaskOverviewProps) {
  const t = props.t
  const task = props.task
  const retry = props.detail.data?.retry || null
  const retryBusy = Boolean(props.retry && props.retry.busy)
  return actionsBox(
    button('flb-card-action', t('wb.openExecution'), () => {
      props.onOpenExecution(task, 'activity')
    }),
    retry !== null && retry.allowed === true
      ? button(
          'flb-card-action',
          retryBusy ? t('task.retrying') : t('task.retry'),
          () => {
            props.onRetry(task)
          },
          { disabled: retryBusy },
        )
      : retry !== null && has(retry.reason)
        ? h('span', { className: 'flb-muted' }, t('task.retryNotAllowed', { reason: retry.reason }))
        : null,
    button('flb-link-button', t('wb.openRequirement'), () => {
      props.onOpenRequirement(task.reqId)
    }),
  )
}

export function TaskOverview(props: TaskOverviewProps) {
  const t = props.t
  const task = props.task
  const detail = props.detail
  if (detail.phase === 'loading' || detail.phase === 'idle') {
    return emptyBox(t('wb.loading'))
  }
  if (detail.phase === 'error') {
    return alertBox(detail.error || t('wb.error'))
  }
  const data = detail.data || {}
  const run = data.run || null
  return h(
    'div',
    null,
    cardHead(
      h('span', { className: 'flb-tree-kind' }, task.taskId),
      stateChip(t, task.state),
      taskStale(run, data.waitingForInput)
        ? h(Chip, { tone: 'warn' }, t('task.heartbeatStale'))
        : null,
    ),
    data.waitingForInput === true ? banner(t, 'task.waitingInputBanner') : null,
    data.requirement?.stopRequested === true ? banner(t, 'task.stopBanner') : null,
    ...taskOverviewSections(t, task, data),
    h(TaskOverviewActions, props),
    props.retry && props.retry.message ? actionMessage(props.retry.message) : null,
  )
}

export function IssueOverview(props: {
  t: Translator
  issue: IssueView | null | undefined
  task?: TaskView | null | undefined
  onOpenRequirement: (reqId: string) => void
  onOpenTask: (reqId: string, taskId: string, view: string) => void
}) {
  const t = props.t
  const issue = props.issue
  if (!issue) return emptyBox(t('wb.noSelection'))
  const task = props.task
  return h(
    'div',
    null,
    cardHead(
      issueSeverityChip(t, issue),
      h(Chip, { tone: 'idle' }, t(`issue.${String(issue.kind)}`)),
      h('span', { className: 'flb-tree-kind' }, issue.issueId),
    ),
    h('div', { className: 'flb-hier-title' }, issue.title),
    taskText(or(issue.detail, '—')),
    sectionBox(
      t('wb.related'),
      { marginTop: '8px' },
      task
        ? button('flb-link-button', t('wb.openTask') + ' ' + task.taskId, () => {
            props.onOpenTask(issue.reqId, task.taskId, 'overview')
          })
        : button('flb-link-button', t('wb.openRequirement') + ' ' + issue.reqId, () => {
            props.onOpenRequirement(issue.reqId)
          }),
    ),
    task
      ? actionsBox(
          button('flb-card-action', t('wb.openExecution'), () => {
            props.onOpenTask(issue.reqId, task.taskId, 'activity')
          }),
        )
      : null,
    h('div', { className: 'flb-wb-sub', style: { marginTop: '8px' } }, t('wb.attemptNote')),
  )
}

interface TestsPanelProps {
  t: Translator
  detail?:
    { phase: string; reqId?: string; data?: DetailDataView | null; error?: string } | undefined
}

function testLogRows(t: Translator, data: DetailDataView) {
  const command = (data.task?.testCommand ? data.task.testCommand : []).join(' ')
  const startedAt = data.testStartedAt
  return [
    has(data.testLogPath) ? kvRow(t, 'wb.path', data.testLogPath) : null,
    kvRow(t, 'task.testCommand', command),
    data.testLogBytes !== undefined ? kvRow(t, 'wb.size', String(data.testLogBytes) + ' B') : null,
    data.testExitCode !== undefined && data.testExitCode !== null
      ? kvRow(t, 'wb.exitCode', String(data.testExitCode))
      : null,
    data.testDurationMs !== undefined && data.testDurationMs !== null
      ? kvRow(t, 'wb.duration', String(data.testDurationMs) + ' ms')
      : null,
    has(startedAt) ? kvRow(t, 'wb.started', formatMoment(startedAt)) : null,
  ]
}

function testLogActions(t: Translator, data: DetailDataView, notify: (message: string) => void) {
  const path = data.testLogPath
  return [
    has(path)
      ? button('flb-copy', copyLabel(t, 'task.testLog'), () => wbCopy(path, t, notify))
      : null,
    has(data.testLogTail)
      ? h(
          'details',
          { className: 'flb-details', open: false },
          h('summary', null, t('task.testLog')),
          data.testLogTruncated === true ? subText(t('task.testLogTruncated')) : null,
          h('pre', { className: 'flb-exec-pre' }, data.testLogTail),
        )
      : subText(t('task.noTestLog')),
  ]
}

function reviewSection(t: Translator, review: DetailDataView['review']) {
  return sectionBox(
    t('task.review'),
    { marginTop: '10px' },
    review
      ? h(
          'div',
          null,
          kvRow(t, 'task.reviewVerdict', or(review.verdict, '—')),
          kvRow(t, 'task.reviewSummary', or(review.summary, '—')),
          labelLine(t('task.reviewFindings')),
          h(BulletList, { items: review.findings || [] }),
          labelLine(t('task.reviewBlocking')),
          h(BulletList, { items: review.blocking || [] }),
          subText(t('task.reviewNote')),
        )
      : subText(t('task.reviewNone')),
  )
}

function evidenceSection(
  t: Translator,
  artifact: DetailDataView['artifact'],
  evidence: DetailDataView['evidence'],
) {
  return sectionBox(
    t('task.evidence'),
    { marginTop: '10px' },
    artifact
      ? h(
          'div',
          { className: 'flb-evidence' },
          ...artifactHashRows(artifact),
          metaRow('authorization: ' + or(artifact.authorizationSource, '—')),
          metaRow('baseline: ' + or(artifact.baselineCommit, '—')),
          recordedRow(t, artifact.recordedAt),
        )
      : subText(t('task.artifactMissing')),
    evidence
      ? h(
          'div',
          { className: 'flb-evidence', style: { marginTop: '6px' } },
          metaRow('workspace: ' + or(evidence.workspacePath, '—')),
          metaRow('candidate: ' + or(evidence.candidatePath, '—')),
          metaRow('test log: ' + or(evidence.testLogPath, '—')),
          metaRow('review: ' + or(evidence.reviewPath, '—')),
          metaRow(
            'sessions: ' + or(evidence.devSession, '—') + ' / ' + or(evidence.reviewSession, '—'),
          ),
        )
      : subText(t('task.evidenceMissing')),
  )
}

export function TestsPanel(props: TestsPanelProps) {
  const t = props.t
  const detail = props.detail
  const [message, setMessage] = ReactRuntime.useState('')
  if (!detail || detail.phase === 'loading' || detail.phase === 'idle') {
    return emptyBox(t('wb.loading'))
  }
  if (detail.phase === 'error') {
    return alertBox(or(detail.error, t('wb.error')))
  }
  const data = detail.data || {}
  return h(
    'div',
    { className: 'flb-section' },
    cardHead(
      h('span', { className: 'flb-label' }, t('wb.tests')),
      has(data.testLogTail) ? h(Chip, { tone: 'brand' }, t('task.testLog')) : null,
    ),
    ...testLogRows(t, data),
    message ? actionMessage(message) : null,
    ...testLogActions(t, data, setMessage),
    reviewSection(t, data.review),
    evidenceSection(t, data.artifact, data.evidence),
  )
}

function execMissing(t: Translator, state: ExecutionStateView) {
  if (state.phase === 'loading') return emptyBox(t('wb.loading'))
  if (state.phase === 'error') return alertBox(state.error)
  return emptyBox(t('wb.noExecution'))
}

function execViewOf(data: ExecutionDataView) {
  const attempts = data.attempts || []
  return {
    attempts,
    currentAttempt: attempts[0] || null,
    events: data.events || [],
    stages: data.stages || [],
    test: data.test || {},
    session: data.session || {},
  }
}

function executionQuery(task: TaskView, offset: number, limit: number) {
  return {
    reqId: task.reqId,
    planVersion: task.planVersion,
    taskId: task.taskId,
    offset,
    limit,
  }
}

function execStageText(t: Translator, stage: StageView) {
  if (stage.id === 'dev') {
    const total = stage.total ?? 0
    return (
      or(stage.state, '—') + (total !== 0 ? ' · ' + t('wb.executionTotal', { count: total }) : '')
    )
  }
  if (stage.id === 'review') {
    return (
      (stage.available === true ? or(stage.verdict, '—') : t('wb.missing')) +
      (has(stage.sessionId) ? ' · ' + stage.sessionId : '')
    )
  }
  if (stage.id === 'formal_test') {
    const exitCode = nullableValue(stage.exitCode)
    const durationMs = nullableValue(stage.durationMs)
    if (stage.available !== true) return t('wb.missing')
    return (
      `${t('wb.exitCode')}: ${String(exitCode === null ? '—' : exitCode)}` +
      (durationMs !== null ? ` · ${String(durationMs)}` + 'ms' : '')
    )
  }
  if (stage.delivered === true)
    return `${t('wb.deliveredState')} · ${formatMoment(stage.recordedAt)}`
  return t('wb.missing')
}

function execStages(t: Translator, stages: readonly StageView[]) {
  return h(
    'div',
    { className: 'flb-exec-stages' },
    stages.map((stage: StageView) =>
      h(
        'div',
        { className: 'flb-exec-stage', key: stage.id },
        h('div', { className: 'flb-exec-stage-title' }, stage.label),
        h('div', { className: 'flb-exec-stage-text' }, execStageText(t, stage)),
      ),
    ),
  )
}

function execEventTitle(t: Translator, event: ActivityEvent) {
  if (event.kind === 'tool') return `${t('wb.tool')} · ${String(event.tool.name)}`
  if (event.kind === 'phase') return event.title
  if (event.role === 'user') return t('wb.taskInput')
  return t('wb.publicMessage')
}

function execToolBody(t: Translator, tool: ActivityEvent['tool']) {
  const detail = (label: string, text: string | undefined) =>
    h(
      'details',
      null,
      h('summary', null, label),
      h('pre', { className: 'flb-exec-pre' }, or(text, '—')),
    )
  return h(
    'div',
    null,
    h(
      'div',
      {
        className: 'flb-exec-tool-status',
        'data-error': tool.isError === true ? 'true' : undefined,
      },
      tool.status === 'completed'
        ? t('wb.toolCompleted')
        : tool.status === 'failed'
          ? t('wb.toolFailed')
          : t('wb.toolPending'),
    ),
    detail(t('wb.toolInput'), tool.input),
    detail(t('wb.toolOutput'), tool.output),
    tool.outputTruncated === true ? subText(t('wb.truncated')) : null,
  )
}

function execEventText(t: Translator, event: ActivityEvent) {
  const text = event.text
  if (text === undefined || text === '') return null
  if (event.role === 'user' || text.length > 500) {
    return h(
      'details',
      null,
      h('summary', null, text.slice(0, 80)),
      h('pre', { className: 'flb-exec-event-text' }, text),
      event.textTruncated === true && subText(t('wb.truncated')),
    )
  }
  return h('pre', { className: 'flb-exec-event-text' }, text)
}

function execEventItem(t: Translator, event: ActivityEvent) {
  const tool = nullableValue(event.tool)
  return h(
    'div',
    { className: 'flb-exec-event', key: event.id, 'data-kind': event.kind },
    h(
      'div',
      { className: 'flb-exec-event-head' },
      h('span', { className: 'flb-exec-event-title' }, execEventTitle(t, event)),
      h('time', { className: 'flb-exec-event-time' }, formatMoment(event.at)),
    ),
    tool ? execToolBody(t, tool) : execEventText(t, event),
  )
}

function execTimeline(
  t: Translator,
  data: ExecutionDataView,
  view: {
    readonly events: readonly ActivityEvent[]
    readonly currentAttempt: ExecutionAttempt | null
    readonly scrollRef: React.RefObject<HTMLDivElement | null>
    readonly onScroll: (scrollTop: number) => void
    readonly onLoadMore: () => void
  },
) {
  const { currentAttempt } = view
  const showEvents = currentAttempt !== null && currentAttempt.available === true
  if (!showEvents) {
    return h(
      'div',
      { className: 'flb-exec-empty' },
      t('wb.noExecution') +
        ' ' +
        (currentAttempt !== null && has(currentAttempt.reason) ? currentAttempt.reason : ''),
    )
  }
  return h(
    'div',
    {
      className: 'flb-exec-timeline',
      ref: view.scrollRef,
      onScroll: (event: DomEvent) => {
        view.onScroll(event.currentTarget.scrollTop)
      },
    },
    subText(t('wb.steps', { count: data.stepCount ?? 0 })),
    view.events.map((event: ActivityEvent) => execEventItem(t, event)),
    data.truncated === true
      ? button(
          'flb-card-action',
          t('wb.loadMore') + ' · ' + t('wb.executionTotal', { count: data.total ?? 0 }),
          () => {
            view.onLoadMore()
          },
        )
      : null,
  )
}

export function ExecutionProcess(props: {
  t: Translator
  task: TaskView
  active?: boolean | undefined
  read: Reader
}) {
  const t = props.t
  const read = props.read
  const task = props.task
  const [state, setState] = ReactRuntime.useState<ExecutionStateView>({
    phase: 'idle',
    data: null,
    error: '',
  })
  const [attemptId, setAttemptId] = ReactRuntime.useState('')
  const [paused, setPaused] = ReactRuntime.useState(false)
  const [incoming, setIncoming] = ReactRuntime.useState<ExecutionDataView | null>(null)
  const [message, setMessage] = ReactRuntime.useState('')
  const inflight = ReactRuntime.useRef(false)
  const dataRef = ReactRuntime.useRef<ExecutionDataView | null>(null)
  const scrollRef = ReactRuntime.useRef<HTMLDivElement | null>(null)
  const scrollTop = ReactRuntime.useRef(0)

  ReactRuntime.useEffect(() => {
    dataRef.current = state.data
  }, [state.data])

  const load = ReactRuntime.useCallback(
    (offset: number, limit: number, replace: boolean) => {
      if (inflight.current) return
      inflight.current = true
      if (replace)
        setState((previous) => ({
          phase: previous.data ? 'refreshing' : 'loading',
          data: previous.data,
          error: '',
        }))
      read
        .execution(executionQuery(task, offset, limit))
        .then((data: ExecutionDataView) => {
          inflight.current = false
          if (replace) {
            if (scrollRef.current) scrollTop.current = scrollRef.current.scrollTop
            setState({ phase: 'ready', data, error: '' })
            setAttemptId(data.attempts && data.attempts[0] ? data.attempts[0].attemptId : '')
          } else {
            setState((previous) => ({
              phase: 'ready',
              data: previous.data
                ? {
                    ...previous.data,
                    events: [...(previous.data.events || []), ...(data.events || [])],
                    offset: 0,
                    limit: (previous.data.limit ?? 0) + (data.limit ?? 0),
                    truncated: data.truncated,
                    total: data.total,
                  }
                : data,
              error: '',
            }))
          }
        })
        .catch((error: unknown) => {
          inflight.current = false
          setState((previous) => ({
            phase: 'error',
            data: previous.data,
            error: messageOf(error),
          }))
        })
    },
    [read, task.reqId, task.taskId, task.planVersion],
  )

  ReactRuntime.useEffect(() => {
    setState({ phase: 'loading', data: null, error: '' })
    setAttemptId('')
    setIncoming(null)
    setPaused(false)
    load(0, 100, true)
  }, [task.reqId, task.taskId, task.planVersion])

  ReactRuntime.useEffect(() => {
    const data = state.data
    const attempt = data && data.attempts && data.attempts[0]
    if (!attempt || paused || props.active !== true) return
    if (attemptId && attempt.attemptId !== attemptId) return
    if (attempt.available !== true) return
    const timer = setInterval(() => {
      if (inflight.current) return
      const current = dataRef.current
      if (!current) return
      read
        .execution(executionQuery(task, 0, Math.max(100, (current.events || []).length)))
        .then((next: ExecutionDataView) => {
          if ((next.total ?? 0) > (current.total ?? 0)) setIncoming(next)
          else {
            setState((previous) =>
              previous.data
                ? {
                    phase: 'ready',
                    data: {
                      ...previous.data,
                      stages: next.stages,
                      run: next.run,
                      lastActivity: next.lastActivity,
                    },
                    error: '',
                  }
                : previous,
            )
          }
        })
        .catch(() => {})
    }, 4000)
    return () => {
      clearInterval(timer)
    }
  }, [paused, state.data && state.data.total, attemptId, props.active, task.taskId])
  const data = state.data
  if (!data) return execMissing(t, state)
  const view = execViewOf(data)
  const logPath = view.test.path
  const historical = isHistorical(data, attemptId)
  const copySession = historical ? undefined : view.session.dev
  return h(
    'div',
    { className: 'flb-exec' },
    h(
      'div',
      { className: 'flb-exec-toolbar' },
      h('span', { className: 'flb-wb-title' }, t('wb.execution')),
      historical ? null : subSpan(t('wb.executionTotal', { count: data.total ?? 0 })),
      h('div', { className: 'flb-wb-spacer' }),
      button('flb-filter', paused ? t('wb.resume') : t('wb.pause'), () => {
        setPaused((value: boolean) => !value)
      }),
      button('flb-filter', t('page.refresh'), () => {
        load(0, 100, true)
      }),
    ),
    incoming
      ? h(
          'div',
          { className: 'flb-exec-notice' },
          t('wb.newEvents') + ' · ' + t('wb.executionTotal', { count: incoming.total ?? 0 }),
          button('flb-link-button', t('page.refresh'), () => {
            setState({ phase: 'ready', data: incoming, error: '' })
            setIncoming(null)
            requestAnimationFrame(() => {
              if (scrollRef.current) scrollRef.current.scrollTop = scrollTop.current
            })
          }),
        )
      : null,
    execIdentity(t, data, task, attemptId),
    h(
      'div',
      { className: 'flb-exec-attempt' },
      subSpan(t('wb.attempt')),
      h(
        'select',
        {
          value: attemptId,
          'aria-label': t('wb.attempt'),
          onChange: (event: DomEvent) => {
            setAttemptId(event.target.value)
          },
        },
        view.attempts.map((attempt: ExecutionAttempt) =>
          h(
            'option',
            { key: attempt.attemptId, value: attempt.attemptId },
            attempt.label + (attempt.available === true ? '' : ' · ' + t('wb.missing')),
          ),
        ),
      ),
      has(copySession)
        ? button('flb-copy', t('wb.copy'), () => wbCopy(copySession, t, setMessage))
        : null,
      subSpan(t('wb.attemptNote')),
    ),
    message ? actionMessage(message) : null,
    ...(historical
      ? []
      : [
          execStages(t, view.stages),
          execTimeline(t, data, {
            events: view.events,
            currentAttempt: view.currentAttempt,
            scrollRef,
            onScroll: (scrollTopValue: number) => {
              scrollTop.current = scrollTopValue
            },
            onLoadMore: () => {
              load(view.events.length, 100, false)
            },
          }),
          actionsBox(
            button('flb-link-button', copyLabel(t, 'task.review'), () =>
              wbCopy(data.reviewPath ?? '', t, setMessage),
            ),
            has(logPath)
              ? button('flb-link-button', copyLabel(t, 'task.testLog'), () =>
                  wbCopy(logPath, t, setMessage),
                )
              : null,
            subSpan(t('task.reviewNote')),
          ),
        ]),
  )
}

export function RequirementActivity(props: {
  t: Translator
  requirement: RequirementView
  tasks: readonly TaskView[]
  onOpenTask: (reqId: string, taskId: string, view: string) => void
}) {
  const t = props.t
  return h(
    'div',
    { className: 'flb-section' },
    props.tasks.length === 0
      ? emptyBox(
          t('wb.activityEmpty'),
          has(props.requirement.blockedReason)
            ? h(
                'div',
                { className: 'flb-card-meta', style: { marginTop: '6px' } },
                props.requirement.blockedReason,
              )
            : null,
        )
      : props.tasks.map((task: TaskView) =>
          h(
            'div',
            { className: 'flb-list-item', key: task.taskId },
            cardHead(
              h('span', { className: 'flb-tree-kind' }, task.taskId),
              stateChip(t, task.state),
              subSpan(formatMoment(task.lastActivity)),
            ),
            taskText(task.goal),
            button('flb-link-button', t('wb.openExecution'), () => {
              props.onOpenTask(task.reqId, task.taskId, 'activity')
            }),
          ),
        ),
  )
}

interface VersionPanelProps {
  t: Translator
  requirement: RequirementView
  task?: TaskView | null | undefined
  taskDetail?:
    { phase: string; reqId?: string; data?: DetailDataView | null; error?: string } | undefined
  issue?: IssueView | null | undefined
  reqDetail: DetailStateView
}

function reviewSummary(t: Translator, review: ReviewView | undefined, fallback: string) {
  if (!review) return fallback
  return [
    t(`detail.verdict.${String(review.verdict)}`),
    review.fresh === true ? t('detail.verificationFresh') : t('detail.verificationStale'),
    hasText(review.summary) ? review.summary : '—',
  ].join(' · ')
}

function requirementRows(t: Translator, requirement: RequirementView) {
  const approval = requirement.approval
  const candidate = requirement.candidate
  const deployment = requirement.deployment
  const row = (label: string, value: React.ReactNode) => kvRow(t, label, value)
  return [
    row(
      'wb.approval',
      approval === 'approved'
        ? t('wb.approved')
        : approval === 'admitted'
          ? t('requirement.approvalAdmitted')
          : approval === 'stale'
            ? t('wb.stale')
            : t('requirement.approvalMissing'),
    ),
    row(
      'wb.planReview',
      requirement.planReview
        ? `${t(`detail.verdict.${requirement.planReview.verdict ?? ''}`)} · ${or(requirement.planReview.summary, '—')}`
        : t('requirement.planReviewMissing'),
    ),
    row(
      'wb.verification',
      reviewSummary(t, requirement.verification, t('requirement.verificationMissing')),
    ),
    row('wb.businessReview', reviewSummary(t, requirement.businessReview, t('wb.missing'))),
    row(
      'wb.candidate',
      candidate
        ? [
            `v${String(candidate.packageVersion)}`,
            or(candidate.artifactSha256, ''.slice(0, 16) + '…'),
            formatMoment(candidate.builtAt),
          ].join(' · ')
        : t('wb.missing'),
    ),
    row(
      'wb.deployment',
      deployment
        ? [
            deployment.state,
            deployment.targetProfile,
            `v${String(deployment.runtimeVersion)}`,
            ...[...(deployment.failedChecks ?? [])].slice(0, 2),
          ].join(' · ')
        : t('wb.missing'),
    ),
  ]
}

function versionList(t: Translator, detail: DetailStateView) {
  return detail.data && Array.isArray(detail.data.versions)
    ? detail.data.versions.map((version: VersionView) =>
        h(
          'div',
          { className: 'flb-subsection', key: version.version },
          labelLine(`v${String(version.version)}` + ' · ' + formatMoment(version.createdAt)),
          taskText(version.text),
        ),
      )
    : subText(t('wb.loading'))
}

function failureRoundsSection(
  t: Translator,
  task: TaskView | null | undefined,
  taskDetail: VersionPanelProps['taskDetail'],
) {
  if (!task || !taskDetail || !taskDetail.data) return null
  const rounds = taskDetail.data.failureRounds ?? []
  return sectionBox(
    t('wb.failureRounds'),
    undefined,
    rounds.length === 0
      ? subText(t('wb.missing'))
      : rounds.map((round: FailureRoundView) =>
          h(
            'div',
            { className: 'flb-list-item', key: round.roundId },
            subText(`${String(round.stage)} · ` + formatMoment(round.occurredAt)),
            taskText(round.summary),
          ),
        ),
  )
}

export function VersionPanel(props: VersionPanelProps) {
  const t = props.t
  const requirement = nullableValue(props.requirement)
  const detail = props.reqDetail
  return h(
    'div',
    { className: 'flb-section' },
    requirement
      ? h(
          'div',
          null,
          labelLine(t('wb.versionHistory')),
          versionList(t, detail),
          ...requirementRows(t, requirement),
        )
      : null,
    failureRoundsSection(t, props.task, props.taskDetail),
    props.issue ? subText(t('wb.attemptNote')) : null,
  )
}

export function RequirementTests(props: { t: Translator; reqDetail: DetailStateView }) {
  const t = props.t
  const detail = props.reqDetail
  if (detail.phase !== 'ready' || !detail.data) {
    return emptyBox(t('wb.loading'))
  }
  const data = detail.data
  const artifacts = data.artifacts ?? []
  return h(
    'div',
    { className: 'flb-section' },
    subText(t('wb.testsHint')),
    labelLine(t('task.evidence')),
    artifacts.length === 0
      ? subText(t('detail.noArtifacts'))
      : artifacts.map((artifact: ArtifactView) =>
          h(
            'div',
            { className: 'flb-evidence', key: artifact.taskId },
            labelLine(artifact.taskId),
            ...artifactHashRows(artifact),
            recordedRow(t, artifact.recordedAt),
          ),
        ),
    data.acceptanceRecord != null && has(data.acceptanceRecord.accepted_at)
      ? sectionBox(
          t('detail.acceptanceRecord'),
          { marginTop: '10px' },
          taskText(
            t('detail.acceptedMeta', {
              by: data.acceptanceRecord.accepted_by ?? '—',
              time: formatMoment(data.acceptanceRecord.accepted_at),
              source: or(data.acceptanceRecord.acceptance_source, '—'),
            }),
          ),
        )
      : null,
  )
}

interface DetailSelection {
  readonly kind: string
  readonly requirement: RequirementView
  readonly task: TaskView | null | undefined
  readonly issueTask: TaskView | null | undefined
  readonly issue: IssueView | null | undefined
}

interface DetailPaneProps {
  t: Translator
  issue?: IssueView | null
  requirement?: RequirementView | null
  task?: TaskView | null
  selection: { kind: string; reqId: string; taskId: string; issueId: string }
  onOpenTask: (reqId: string, taskId: string, view: string) => void
  onOpenRequirement: (reqId: string) => void
  onOpenIssue?: ((issue: IssueView) => void) | undefined
  onBack: () => void
  onToggleFull: () => void
  fullDetail: boolean
  actionMessage: string
  busy: string
  onAction: (requirement: RequirementView, endpoint: string) => void
  taskDetail?: { phase: string; reqId?: string; data?: DetailDataView | null; error?: string }
  retry?: RetryView
  onRetry: (task: TaskView) => void
  tab: string
  onTab: (tab: string) => void
  active?: boolean | undefined
  read: Reader
  tasks: readonly TaskView[]
  issues?: readonly IssueView[]
  reqDetail: DetailStateView
}

function detailHead(props: DetailPaneProps, selection: DetailSelection) {
  const t = props.t
  const requirement = selection.requirement
  const task = selection.task
  const issue = selection.issue
  return h(
    'div',
    { className: 'flb-side-head' },
    h(
      'div',
      { className: 'flb-breadcrumb' },
      plainButton(requirement.reqId, () => {
        props.onOpenRequirement(requirement.reqId)
      }),
      task ? h('span', null, '›') : null,
      task
        ? plainButton(task.taskId, () => {
            props.onOpenTask(task.reqId, task.taskId, 'overview')
          })
        : null,
      issue ? h('span', null, '› ' + issue.issueId) : null,
    ),
    actionsBox(
      button('flb-side-close flb-mobile-back', t('wb.back'), props.onBack),
      button(
        'flb-side-close',
        props.fullDetail ? t('wb.backWorkbench') : t('wb.full'),
        props.onToggleFull,
      ),
    ),
  )
}

function detailHeading(t: Translator, selection: DetailSelection) {
  const kind = selection.kind
  const task = selection.task
  const issue = selection.issue
  const requirement = selection.requirement
  const chip = task
    ? stateChip(t, task.state)
    : issue
      ? issueSeverityChip(t, issue)
      : h(
          Chip,
          { tone: or(REQUIREMENT_TONES[requirement.status], 'idle') },
          statusLabel(t, requirement.status),
        )
  const identity =
    kind === 'requirement' ? requirement.reqId : task ? task.taskId : (issue?.issueId ?? '')
  const title = task ? task.goal : issue ? issue.title : requirement.title
  return [
    cardHead(
      h('span', { className: 'flb-tree-kind' }, t(`wb.${kind}`)),
      chip,
      h('span', { className: 'flb-tree-kind' }, identity),
    ),
    h('h2', { className: 'flb-hier-title' }, title),
  ]
}

function taskOverviewDetail(
  taskDetail: DetailPaneProps['taskDetail'],
  reqId: string,
): DetailStateView {
  return {
    phase: taskDetail?.phase ?? 'loading',
    reqId,
    data: taskDetail?.data ?? null,
    error: taskDetail?.error ?? '',
  }
}

function detailTabContent(
  props: DetailPaneProps,
  selection: DetailSelection,
  executionTask: TaskView | null | undefined,
) {
  const t = props.t
  const requirement = selection.requirement
  if (props.tab === 'activity') {
    return executionTask
      ? null
      : h(RequirementActivity, {
          t,
          requirement,
          tasks: props.tasks,
          onOpenTask: props.onOpenTask,
        })
  }
  if (props.tab === 'overview') {
    if (selection.kind === 'requirement') {
      return h(RequirementDetail, { t, detail: props.reqDetail, tasks: props.tasks })
    }
    if (selection.kind === 'task') {
      return selection.task
        ? h(TaskOverview, {
            t,
            task: selection.task,
            detail: taskOverviewDetail(props.taskDetail, selection.task.reqId),
            retry: props.retry,
            onRetry: props.onRetry,
            onOpenExecution: (selected: TaskView, view: string) => {
              props.onOpenTask(selected.reqId, selected.taskId, view)
            },
            onOpenRequirement: props.onOpenRequirement,
          })
        : null
    }
    return h(IssueOverview, {
      t,
      issue: selection.issue,
      task: selection.issueTask,
      onOpenTask: props.onOpenTask,
      onOpenRequirement: props.onOpenRequirement,
    })
  }
  if (props.tab === 'relations') {
    const tasks = wbTasksOf(props.tasks, requirement)
    const relations = h(RelationsPanel, {
      t,
      requirement,
      tasks,
      current: selection.task || selection.issueTask || null,
      onOpenTask: props.onOpenTask,
    })
    if (selection.kind !== 'requirement') return relations
    return [
      relations,
      ...tasks.map((task) =>
        h(TaskRow, {
          t,
          key: task.taskId,
          task,
          tasks,
          issue: wbIssueFor(props.issues ?? [], task),
          onOpenTask: props.onOpenTask,
          onOpenIssue: props.onOpenIssue,
        }),
      ),
    ]
  }
  if (props.tab === 'tests') {
    return selection.task || selection.issueTask
      ? h(TestsPanel, { t, detail: props.taskDetail })
      : h(RequirementTests, { t, reqDetail: props.reqDetail })
  }
  return h(VersionPanel, {
    t,
    requirement,
    reqDetail: props.reqDetail,
    task: selection.task,
    taskDetail: props.taskDetail,
    issue: selection.issue,
  })
}

function taskRetryAllowed(taskDetail: DetailPaneProps['taskDetail']) {
  return taskDetail?.data?.retry?.allowed === true
}

function detailBody(props: DetailPaneProps, selection: DetailSelection) {
  const t = props.t
  const executionTask = selection.task || selection.issueTask
  return h(
    'div',
    { className: 'flb-side-body' },
    h(
      'div',
      { className: props.tab === 'activity' ? 'flb-exec-slot' : 'flb-hidden' },
      executionTask
        ? h(ExecutionProcess, {
            key: JSON.stringify([
              executionTask.reqId,
              executionTask.planVersion,
              executionTask.taskId,
            ]),
            t,
            read: props.read,
            task: executionTask,
            active: props.tab === 'activity',
          })
        : null,
    ),
    detailTabContent(props, selection, executionTask),
  )
}

function detailActions(props: DetailPaneProps, kind: string, selection: DetailSelection) {
  const t = props.t
  const retrying = Boolean(props.retry?.busy)
  if (kind === 'requirement') {
    return h(
      'div',
      { className: 'flb-detail-actions' },
      h(ActionButtons, {
        t,
        actions: selection.requirement.actions ?? [],
        busy: props.busy,
        onAction: (action: string) => {
          props.onAction(selection.requirement, action)
        },
      }),
    )
  }
  const task = selection.task
  const issueTask = selection.issueTask
  if (kind === 'task') {
    return actionsBox(
      button('flb-card-action', t('wb.openExecution'), () => {
        props.onOpenTask(task?.reqId ?? '', task?.taskId ?? '', 'activity')
      }),
      taskRetryAllowed(props.taskDetail)
        ? button(
            'flb-card-action',
            retrying ? t('task.retrying') : t('task.retry'),
            () => {
              if (task) props.onRetry(task)
            },
            { disabled: retrying },
          )
        : null,
    )
  }
  return actionsBox(
    button('flb-card-action', t('wb.openRequirement'), () => {
      props.onOpenRequirement(selection.issue?.reqId ?? '')
    }),
    issueTask
      ? button('flb-card-action', t('wb.openExecution'), () => {
          props.onOpenTask(issueTask.reqId, issueTask.taskId, 'activity')
        })
      : null,
  )
}

export function DetailPane(props: DetailPaneProps) {
  const t = props.t
  const selectionKind = props.selection.kind || 'requirement'
  const requirement = props.requirement
  if (!requirement) {
    return h('aside', { className: 'flb-side' }, emptyBox(t('wb.noSelection')))
  }
  const task = selectionKind === 'task' ? props.task : null
  const issueTask = selectionKind === 'issue' ? props.task : null
  const issue = selectionKind === 'issue' ? props.issue : null
  const selection: DetailSelection = { kind: selectionKind, requirement, task, issueTask, issue }
  const tabs = [
    ['overview', t('wb.overview')],
    ['relations', t('wb.relations')],
    ['activity', t('wb.activity')],
    ['tests', t('wb.tests')],
    ['changes', t('wb.changes')],
  ] as const
  return h(
    'aside',
    { className: 'flb-side', 'aria-label': t(`wb.${selectionKind}`) },
    detailHead(props, selection),
    ...detailHeading(t, selection),
    props.actionMessage ? actionMessage(props.actionMessage, 'status') : null,
    detailActions(props, selectionKind, selection),
    h(
      'div',
      { className: 'flb-side-tabs', role: 'tablist' },
      tabs.map(([key, label]) =>
        h(
          'button',
          {
            type: 'button',
            key,
            role: 'tab',
            className: 'flb-side-tab',
            'aria-selected': props.tab === key,
            onClick: () => {
              props.onTab(key)
            },
          },
          label,
        ),
      ),
    ),
    detailBody(props, selection),
  )
}

export function QueuePane(props: {
  t: Translator
  rows: readonly AttentionRowView[]
  phase: string
  error?: string
  total: number
  blockedOnly?: boolean
  hasMore?: boolean
  onRefresh: () => void
  onBlockedOnly: (value: boolean) => void
  onOpen: (row: AttentionRowView) => void
  onLoadMore: () => void
}) {
  const t = props.t
  const rows = props.rows
  const loading = props.phase === 'loading' || props.phase === 'refreshing'
  const cell = (label: string, ...children: React.ReactNode[]) =>
    h('td', { 'data-label': label }, ...children)
  return h(
    'main',
    { className: 'flb-queue' },
    h(
      'div',
      { className: 'flb-queue-head' },
      h('h2', { className: 'flb-queue-title' }, t('queue.title')),
      h('span', { className: 'flb-muted' }, t('queue.scope', { count: props.total })),
    ),
    h(
      'div',
      { className: 'flb-queue-filters' },
      h('span', null, t('queue.filter.stage')),
      h(
        'label',
        { className: 'flb-queue-toggle' },
        h('input', {
          type: 'checkbox',
          checked: Boolean(props.blockedOnly),
          onChange: (event: DomEvent) => {
            props.onBlockedOnly(event.target.checked)
          },
        }),
        ' ' + t('queue.blockedOnly'),
      ),
      button('flb-link-button', t('page.refresh'), props.onRefresh),
    ),
    has(props.error) ? h('div', { className: 'flb-error', role: 'alert' }, props.error) : null,
    rows.length === 0
      ? loading
        ? h('div', { className: 'flb-empty' }, t('queue.loading'))
        : h('div', { className: 'flb-empty' }, t('queue.empty'))
      : h(
          'table',
          { className: 'flb-queue-table' },
          h(
            'thead',
            null,
            h(
              'tr',
              null,
              ['queue.priority', 'queue.reason', 'queue.target', 'queue.next'].map((key) =>
                h('th', { key, scope: 'col' }, t(key)),
              ),
            ),
          ),
          h(
            'tbody',
            null,
            rows.map((row: AttentionRowView) =>
              h(
                'tr',
                { key: row.key },
                cell(t('queue.priority'), h(Chip, { tone: row.tone }, row.priorityLabel)),
                cell(
                  t('queue.reason'),
                  row.reason,
                  row.detail ? h('div', { className: 'flb-muted' }, row.detail) : null,
                ),
                cell(
                  t('queue.target'),
                  row.target,
                  h('div', { className: 'flb-muted' }, row.stage),
                ),
                cell(
                  t('queue.next'),
                  button('flb-card-action', row.actionLabel, () => {
                    props.onOpen(row)
                  }),
                ),
              ),
            ),
          ),
        ),
    loading && rows.length > 0 ? h('div', { className: 'flb-muted' }, t('queue.loading')) : null,
    props.hasMore === true
      ? h(
          'div',
          { className: 'flb-queue-more' },
          button('flb-card-action', t('queue.more'), props.onLoadMore, { disabled: loading }),
        )
      : null,
  )
}

export const OPS_STATE_TONE: Record<string, string> = {
  open: 'warn',
  diagnosed: 'warn',
  awaiting_decision: 'warn',
  recovering: 'warn',
  recovered: 'success',
  unresolved: 'error',
  closed: 'idle',
}
export const OPS_SEVERITY_TONE: Record<string, string> = {
  critical: 'error',
  major: 'warn',
  minor: 'idle',
}
export const OPS_MONITOR_TONE: Record<string, string> = {
  healthy: 'success',
  degraded: 'warn',
  critical: 'error',
  error: 'error',
  idle: 'idle',
}

export const GATE_TONES: Record<string, string> = {
  pass: 'success',
  fail: 'error',
  skipped: 'warn',
  not_run: 'idle',
}

export const RELIABILITY_WINDOW_KEYS = ['7d', '30d', '90d', 'all']

function finiteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function reliabilityPercent(value: unknown) {
  return finiteNumber(value) ? `${String(Math.round(value * 10) / 10)}%` : null
}

export function reliabilityUnit(
  t: Translator,
  gate: { readonly unit?: string | undefined },
  value: unknown,
) {
  if (!finiteNumber(value)) return '—'
  if (gate.unit == null || gate.unit === '') return String(value)
  const key = 'reliability.unit.' + gate.unit
  const label = t(key)
  return `${String(value)} ${label === key ? gate.unit : label}`
}

export function reliabilityDuration(value: unknown) {
  if (!finiteNumber(value)) return '—'
  if (value < 1000) return `${String(Math.round(value))}ms`
  if (value < 60000) return `${String(Math.round(value / 100) / 10)}s`
  return `${String(Math.round((value / 60000) * 10) / 10)}m`
}

export function reliabilitySeconds(t: Translator, value: unknown) {
  if (!finiteNumber(value) || value < 0) {
    return t('reliability.runtime.mttrMissing')
  }
  if (value < 60) return t('reliability.duration.seconds', { value: Math.round(value) })
  if (value < 3600) {
    return t('reliability.duration.minutes', { value: Math.round(value / 60) })
  }
  return t('reliability.duration.hours', { value: Math.round((value / 3600) * 10) / 10 })
}

export function reliabilityWeek(value: unknown): string {
  const text = String(value)
  const date = new Date(text)
  if (Number.isNaN(date.getTime())) return text
  return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(
    2,
    '0',
  )}`
}

export function ReliabilityKpi(props: {
  label: React.ReactNode
  value: React.ReactNode
  note?: React.ReactNode
  threshold?: number
  tone?: string
}) {
  return h(
    'div',
    { className: 'flb-rel-kpi', 'data-tone': or(props.tone, 'idle') },
    h('div', { className: 'flb-rel-kpi-value' }, props.value),
    h('div', { className: 'flb-rel-kpi-label' }, props.label),
    hasNote(props.note) ? h('div', { className: 'flb-rel-kpi-note' }, props.note) : null,
  )
}
