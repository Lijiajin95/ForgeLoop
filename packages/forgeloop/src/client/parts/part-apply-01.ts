import { ReactRuntime, h } from './runtime'
import { messageOf, searchScopeText } from './part-01'
import { Chip, hasText } from './shared'
import { ISSUE_TONES, REQUIREMENT_TONES, TASK_TONES, statusLabel } from './part-03'
import { formatMoment } from './shared'
import { ActionButtons, BulletList, Kv, RequirementDetail, heartbeatStale } from './part-04'

const has = (value?: string | null): value is string => value != null && value !== ''

const or = (value: string | undefined, fallback: string): string => (has(value) ? value : fallback)

const hasNote = (note?: unknown) => note != null && note !== false && note !== '' && note !== 0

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
  if (!clipboard || typeof clipboard.writeText !== 'function') {
    notify(t('wb.copyFailed') + ': ' + text)
    return
  }
  clipboard.writeText(text).then(
    () => {
      notify(t('wb.copied'))
    },
    () => {
      notify(t('wb.copyFailed') + ': ' + text)
    },
  )
}

export function TaskRow(props: {
  t: Translator
  task: TaskView
  tasks: readonly TaskView[]
  issue?: IssueView | undefined
  selected?: boolean | undefined
  onOpenTask: (reqId: string, taskId: string, view: string) => void
  onOpenIssue: (issue: IssueView) => void
}) {
  const t = props.t
  const task = props.task
  const tasks = props.tasks
  const issue = props.issue
  const failureReason = task.failureReason
  const predecessors = wbPredecessors(tasks, task)
  const successors = wbSuccessors(tasks, task)
  return h(
    'article',
    { className: 'flb-hier-card', 'data-selected': props.selected === true ? 'true' : undefined },
    h(
      'div',
      { className: 'flb-hier-card-head' },
      h('span', { className: 'flb-tree-kind' }, task.taskId),
      h(Chip, { tone: wbStateTone(task.state) }, wbStateLabel(t, task.state)),
      h(
        'button',
        {
          type: 'button',
          className: 'flb-hier-card-title',
          onClick: () => {
            props.onOpenTask(task.reqId, task.taskId, 'overview')
          },
        },
        task.goal,
      ),
    ),
    h(
      'div',
      { className: 'flb-hier-card-meta' },
      has(task.lastActivity)
        ? t('wb.lastActivity') + ': ' + formatMoment(task.lastActivity)
        : t('wb.pendingState'),
    ),
    h(
      'div',
      { className: 'flb-hier-card-meta' },
      h('span', null, t('wb.predecessors') + ':'),
      predecessors.length > 0
        ? predecessors.map((predecessor: TaskView) =>
            h(
              'button',
              {
                type: 'button',
                key: predecessor.taskId,
                className: 'flb-link-button',
                onClick: () => {
                  props.onOpenTask(task.reqId, predecessor.taskId, 'relations')
                },
              },
              predecessor.taskId + ' · ' + wbStateLabel(t, predecessor.state),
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
      ? h(
          'button',
          {
            type: 'button',
            className: 'flb-hier-issue',
            onClick: () => {
              props.onOpenIssue(issue)
            },
          },
          '⚠ ' + issue.title,
        )
      : null,
    h(
      'div',
      { className: 'flb-hier-card-actions' },
      h(
        'button',
        {
          type: 'button',
          className: 'flb-card-action',
          onClick: () => {
            props.onOpenTask(task.reqId, task.taskId, 'activity')
          },
        },
        t('wb.openExecution'),
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'flb-link-button',
          onClick: () => {
            props.onOpenTask(task.reqId, task.taskId, 'overview')
          },
        },
        t('wb.openTask'),
      ),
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
  const node = (task: TaskView, isCurrent = false) =>
    h(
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
        h(Chip, { tone: wbStateTone(task.state) }, wbStateLabel(t, task.state)),
      ),
      h('div', { className: 'flb-task-text' }, task.goal),
      h(
        'div',
        { className: 'flb-wb-sub' },
        wbPredecessors(tasks, task).length === 0
          ? t('wb.noPredecessors')
          : wbPredecessors(tasks, task).some(
                (predecessor: TaskView) => predecessor.state !== 'delivered',
              )
            ? t('wb.wait', {
                tasks: wbPredecessors(tasks, task)
                  .filter((predecessor: TaskView) => predecessor.state !== 'delivered')
                  .map((predecessor: TaskView) => predecessor.taskId)
                  .join('、'),
              })
            : t('wb.dependencyReady'),
      ),
    )
  if (current) {
    const before = wbPredecessors(tasks, current)
    const after = wbSuccessors(tasks, current)
    return h(
      'div',
      { className: 'flb-relations' },
      h('div', { className: 'flb-rel-label' }, t('wb.predecessors')),
      before.length > 0
        ? before.map((task: TaskView) =>
            h(
              'div',
              { className: 'flb-rel-edge', key: task.taskId },
              node(task),
              h('span', { className: 'flb-rel-arrow' }, '→'),
              node(current, true),
            ),
          )
        : h('div', { className: 'flb-wb-sub' }, t('wb.noPredecessors')),
      h('div', { className: 'flb-rel-label' }, t('wb.successors')),
      after.length > 0
        ? after.map((task: TaskView) =>
            h(
              'div',
              { className: 'flb-rel-edge', key: task.taskId },
              node(current, true),
              h('span', { className: 'flb-rel-arrow' }, '→'),
              node(task),
            ),
          )
        : h('div', { className: 'flb-wb-sub' }, t('wb.noSuccessors')),
    )
  }
  const edges = []
  for (const task of tasks) {
    for (const predecessorId of task.dependsOn) {
      const predecessor = tasks.find((candidate: TaskView) => candidate.taskId === predecessorId)
      if (predecessor) edges.push({ predecessor, task })
    }
  }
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
          h(
            'div',
            { className: 'flb-rel-edge', key: predecessor.taskId + ':' + task.taskId },
            node(predecessor),
            h('span', { className: 'flb-rel-arrow' }, '→'),
            node(task),
          ),
        )
      : h('div', { className: 'flb-wb-sub' }, t('wb.noPredecessors')),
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
  return h(
    'div',
    { className: 'flb-section', style: { marginTop: '8px' } },
    h('div', { className: 'flb-label' }, t('wb.taskGoal')),
    h('div', { className: 'flb-task-text' }, task.goal),
    h(Kv, { label: t('wb.acceptance') }, or(task.acceptance, '—')),
    h(Kv, { label: t('task.testCommand') }, (task.testCommand || []).join(' ')),
    h(Kv, { label: t('wb.files') }, task.files.length ? task.files.join('、') : '—'),
    h(
      Kv,
      { label: t('wb.dependsOn') },
      task.dependsOn.length ? task.dependsOn.join('、') : t('wb.noPredecessors'),
    ),
    task.verification != null ? h(Kv, { label: t('task.verification') }, t('common.yes')) : null,
  )
}

function taskOverviewSections(t: Translator, task: TaskView, data: DetailDataView) {
  const run = data.run || null
  const advice = data.advice || null
  return [
    taskGoalSection(t, task),
    run
      ? h(
          'div',
          { className: 'flb-section' },
          h('div', { className: 'flb-label' }, t('task.lastActivity')),
          h('div', { className: 'flb-task-text' }, or(run.reason, wbStateLabel(t, run.state))),
          h('div', { className: 'flb-wb-sub' }, formatMoment(run.updatedAt)),
        )
      : null,
    advice
      ? h(
          'div',
          { className: 'flb-section' },
          h('div', { className: 'flb-label' }, t('task.failureReason')),
          h('div', { className: 'flb-task-text' }, or(advice.cause, '—')),
          h('div', { className: 'flb-label' }, t('task.failureAction')),
          h(BulletList, { items: advice.actions }),
        )
      : null,
  ]
}

function TaskOverviewActions(props: TaskOverviewProps) {
  const t = props.t
  const task = props.task
  const retry = props.detail.data?.retry || null
  return h(
    'div',
    { className: 'flb-hier-actions' },
    h(
      'button',
      {
        type: 'button',
        className: 'flb-card-action',
        onClick: () => {
          props.onOpenExecution(task, 'activity')
        },
      },
      t('wb.openExecution'),
    ),
    retry !== null && retry.allowed === true
      ? h(
          'button',
          {
            type: 'button',
            className: 'flb-card-action',
            disabled: Boolean(props.retry && props.retry.busy),
            onClick: () => {
              props.onRetry(task)
            },
          },
          props.retry && props.retry.busy ? t('task.retrying') : t('task.retry'),
        )
      : retry !== null && has(retry.reason)
        ? h('span', { className: 'flb-muted' }, t('task.retryNotAllowed', { reason: retry.reason }))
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
      t('wb.openRequirement'),
    ),
  )
}

export function TaskOverview(props: TaskOverviewProps) {
  const t = props.t
  const task = props.task
  const detail = props.detail
  if (detail.phase === 'loading' || detail.phase === 'idle') {
    return h('div', { className: 'flb-side-empty' }, t('wb.loading'))
  }
  if (detail.phase === 'error') {
    return h('div', { className: 'flb-error-inline', role: 'alert' }, detail.error || t('wb.error'))
  }
  const data = detail.data || {}
  const run = data.run || null
  return h(
    'div',
    null,
    h(
      'div',
      { className: 'flb-hier-card-head' },
      h('span', { className: 'flb-tree-kind' }, task.taskId),
      h(Chip, { tone: wbStateTone(task.state) }, wbStateLabel(t, task.state)),
      taskStale(run, data.waitingForInput)
        ? h(Chip, { tone: 'warn' }, t('task.heartbeatStale'))
        : null,
    ),
    data.waitingForInput === true
      ? h(
          'div',
          { className: 'flb-banner', 'data-tone': 'warn', style: { marginTop: '6px' } },
          t('task.waitingInputBanner'),
        )
      : null,
    data.requirement?.stopRequested === true
      ? h(
          'div',
          { className: 'flb-banner', 'data-tone': 'warn', style: { marginTop: '6px' } },
          t('task.stopBanner'),
        )
      : null,
    ...taskOverviewSections(t, task, data),
    h(TaskOverviewActions, props),
    props.retry && props.retry.message
      ? h('div', { className: 'flb-card-action-message' }, props.retry.message)
      : null,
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
  if (!issue) return h('div', { className: 'flb-side-empty' }, t('wb.noSelection'))
  const task = props.task
  return h(
    'div',
    null,
    h(
      'div',
      { className: 'flb-hier-card-head' },
      h(
        Chip,
        { tone: or(ISSUE_TONES[issue.severity], 'warn') },
        t(`issue.severity.${issue.severity}`),
      ),
      h(Chip, { tone: 'idle' }, t(`issue.${String(issue.kind)}`)),
      h('span', { className: 'flb-tree-kind' }, issue.issueId),
    ),
    h('div', { className: 'flb-hier-title' }, issue.title),
    h('div', { className: 'flb-task-text' }, or(issue.detail, '—')),
    h(
      'div',
      { className: 'flb-section', style: { marginTop: '8px' } },
      h('div', { className: 'flb-label' }, t('wb.related')),
      task
        ? h(
            'button',
            {
              type: 'button',
              className: 'flb-link-button',
              onClick: () => {
                props.onOpenTask(issue.reqId, task.taskId, 'overview')
              },
            },
            t('wb.openTask') + ' ' + task.taskId,
          )
        : h(
            'button',
            {
              type: 'button',
              className: 'flb-link-button',
              onClick: () => {
                props.onOpenRequirement(issue.reqId)
              },
            },
            t('wb.openRequirement') + ' ' + issue.reqId,
          ),
    ),
    task
      ? h(
          'div',
          { className: 'flb-hier-actions' },
          h(
            'button',
            {
              type: 'button',
              className: 'flb-card-action',
              onClick: () => {
                props.onOpenTask(issue.reqId, task.taskId, 'activity')
              },
            },
            t('wb.openExecution'),
          ),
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
    has(data.testLogPath) ? h(Kv, { label: t('wb.path') }, data.testLogPath) : null,
    h(Kv, { label: t('task.testCommand') }, command),
    data.testLogBytes !== undefined
      ? h(Kv, { label: t('wb.size') }, String(data.testLogBytes) + ' B')
      : null,
    data.testExitCode !== undefined && data.testExitCode !== null
      ? h(Kv, { label: t('wb.exitCode') }, String(data.testExitCode))
      : null,
    data.testDurationMs !== undefined && data.testDurationMs !== null
      ? h(Kv, { label: t('wb.duration') }, String(data.testDurationMs) + ' ms')
      : null,
    has(startedAt) ? h(Kv, { label: t('wb.started') }, formatMoment(startedAt)) : null,
  ]
}

function testLogActions(t: Translator, data: DetailDataView, notify: (message: string) => void) {
  const path = data.testLogPath
  return [
    has(path)
      ? h(
          'button',
          {
            type: 'button',
            className: 'flb-copy',
            onClick: () => {
              wbCopy(path, t, notify)
            },
          },
          t('wb.copy') + ' · ' + t('task.testLog'),
        )
      : null,
    has(data.testLogTail)
      ? h(
          'details',
          { className: 'flb-details', open: false },
          h('summary', null, t('task.testLog')),
          data.testLogTruncated === true
            ? h('div', { className: 'flb-wb-sub' }, t('task.testLogTruncated'))
            : null,
          h('pre', { className: 'flb-exec-pre' }, data.testLogTail),
        )
      : h('div', { className: 'flb-wb-sub' }, t('task.noTestLog')),
  ]
}

function reviewSection(t: Translator, review: DetailDataView['review']) {
  return h(
    'div',
    { className: 'flb-section', style: { marginTop: '10px' } },
    h('div', { className: 'flb-label' }, t('task.review')),
    review
      ? h(
          'div',
          null,
          h(Kv, { label: t('task.reviewVerdict') }, or(review.verdict, '—')),
          h(Kv, { label: t('task.reviewSummary') }, or(review.summary, '—')),
          h('div', { className: 'flb-label' }, t('task.reviewFindings')),
          h(BulletList, { items: review.findings || [] }),
          h('div', { className: 'flb-label' }, t('task.reviewBlocking')),
          h(BulletList, { items: review.blocking || [] }),
          h('div', { className: 'flb-wb-sub' }, t('task.reviewNote')),
        )
      : h('div', { className: 'flb-wb-sub' }, t('task.reviewNone')),
  )
}

function evidenceSection(
  t: Translator,
  artifact: DetailDataView['artifact'],
  evidence: DetailDataView['evidence'],
) {
  return h(
    'div',
    { className: 'flb-section', style: { marginTop: '10px' } },
    h('div', { className: 'flb-label' }, t('task.evidence')),
    artifact
      ? h(
          'div',
          { className: 'flb-evidence' },
          h(
            'div',
            { className: 'flb-card-meta' },
            `candidate: ${String(artifact.candidateSha256)}`,
          ),
          h('div', { className: 'flb-card-meta' }, `test: ${String(artifact.testEvidenceSha256)}`),
          h('div', { className: 'flb-card-meta' }, `review: ${String(artifact.reviewSha256)}`),
          h(
            'div',
            { className: 'flb-card-meta' },
            'authorization: ' + or(artifact.authorizationSource, '—'),
          ),
          h('div', { className: 'flb-card-meta' }, 'baseline: ' + or(artifact.baselineCommit, '—')),
          h(
            'div',
            { className: 'flb-card-meta' },
            t('detail.recordedAt') + ': ' + formatMoment(artifact.recordedAt),
          ),
        )
      : h('div', { className: 'flb-wb-sub' }, t('task.artifactMissing')),
    evidence
      ? h(
          'div',
          { className: 'flb-evidence', style: { marginTop: '6px' } },
          h('div', { className: 'flb-card-meta' }, 'workspace: ' + or(evidence.workspacePath, '—')),
          h('div', { className: 'flb-card-meta' }, 'candidate: ' + or(evidence.candidatePath, '—')),
          h('div', { className: 'flb-card-meta' }, 'test log: ' + or(evidence.testLogPath, '—')),
          h('div', { className: 'flb-card-meta' }, 'review: ' + or(evidence.reviewPath, '—')),
          h(
            'div',
            { className: 'flb-card-meta' },
            'sessions: ' + or(evidence.devSession, '—') + ' / ' + or(evidence.reviewSession, '—'),
          ),
        )
      : h('div', { className: 'flb-wb-sub' }, t('task.evidenceMissing')),
  )
}

export function TestsPanel(props: TestsPanelProps) {
  const t = props.t
  const detail = props.detail
  const [message, setMessage] = ReactRuntime.useState('')
  if (!detail || detail.phase === 'loading' || detail.phase === 'idle') {
    return h('div', { className: 'flb-side-empty' }, t('wb.loading'))
  }
  if (detail.phase === 'error') {
    const errorText = detail.error
    return h('div', { className: 'flb-error-inline', role: 'alert' }, or(errorText, t('wb.error')))
  }
  const data = detail.data || {}
  return h(
    'div',
    { className: 'flb-section' },
    h(
      'div',
      { className: 'flb-hier-card-head' },
      h('span', { className: 'flb-label' }, t('wb.tests')),
      has(data.testLogTail) ? h(Chip, { tone: 'brand' }, t('task.testLog')) : null,
    ),
    ...testLogRows(t, data),
    message ? h('div', { className: 'flb-card-action-message' }, message) : null,
    ...testLogActions(t, data, setMessage),
    reviewSection(t, data.review),
    evidenceSection(t, data.artifact, data.evidence),
  )
}

function execMissing(t: Translator, state: ExecutionStateView) {
  if (state.phase === 'loading') return h('div', { className: 'flb-side-empty' }, t('wb.loading'))
  if (state.phase === 'error') {
    return h('div', { className: 'flb-error-inline', role: 'alert' }, state.error)
  }
  return h('div', { className: 'flb-side-empty' }, t('wb.noExecution'))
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

function execIdentity(t: Translator, data: ExecutionDataView, task: TaskView, attemptId: string) {
  const session = data.session || {}
  return h(
    'div',
    { className: 'flb-exec-identity' },
    h(
      Kv,
      { label: t('wb.requirement') },
      `${String(data.reqId)} · v${String(data.requirement ? data.requirement.version : '?')}`,
    ),
    h(Kv, { label: t('wb.planLabel') }, t('wb.plan', { plan: data.planVersion ?? 0 })),
    h(Kv, { label: t('wb.task') }, `${task.taskId} / v${String(task.planVersion)}`),
    h(Kv, { label: t('wb.attempt') }, attemptId || t('wb.missing')),
    h(Kv, { label: t('wb.session') }, or(session.dev, t('wb.sessionUnavailable'))),
    h(Kv, { label: t('wb.started') }, formatMoment(data.startedAt)),
    h(Kv, { label: t('wb.lastActivity') }, formatMoment(data.lastActivity)),
  )
}

function execStageText(t: Translator, stage: StageView) {
  if (stage.id === 'dev') {
    return (
      or(stage.state, '—') +
      ((stage.total ?? 0) !== 0 ? ' · ' + t('wb.executionTotal', { count: stage.total ?? 0 }) : '')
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
    h(
      'details',
      null,
      h('summary', null, t('wb.toolInput')),
      h('pre', { className: 'flb-exec-pre' }, or(tool.input, '—')),
    ),
    h(
      'details',
      null,
      h('summary', null, t('wb.toolOutput')),
      h('pre', { className: 'flb-exec-pre' }, or(tool.output, '—')),
    ),
    tool.outputTruncated === true ? h('div', { className: 'flb-wb-sub' }, t('wb.truncated')) : null,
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
      event.textTruncated === true && h('div', { className: 'flb-wb-sub' }, t('wb.truncated')),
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
    readonly attempts: readonly ExecutionAttempt[]
    readonly events: readonly ActivityEvent[]
    readonly attemptId: string
    readonly currentAttempt: ExecutionAttempt | null
    readonly scrollRef: React.RefObject<HTMLDivElement | null>
    readonly onScroll: (scrollTop: number) => void
    readonly onLoadMore: () => void
  },
) {
  const { attemptId, currentAttempt } = view
  const historical =
    attemptId && currentAttempt && currentAttempt.attemptId !== attemptId
      ? view.attempts.find((attempt: ExecutionAttempt) => attempt.attemptId === attemptId)
      : null
  if (historical) return h('div', { className: 'flb-exec-empty' }, t('wb.attemptUnavailable'))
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
    h('div', { className: 'flb-wb-sub' }, t('wb.steps', { count: data.stepCount ?? 0 })),
    view.events.map((event: ActivityEvent) => execEventItem(t, event)),
    data.truncated === true
      ? h(
          'button',
          {
            type: 'button',
            className: 'flb-card-action',
            onClick: () => {
              view.onLoadMore()
            },
          },
          t('wb.loadMore') + ' · ' + t('wb.executionTotal', { count: data.total ?? 0 }),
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
        .execution({
          reqId: task.reqId,
          planVersion: task.planVersion,
          taskId: task.taskId,
          offset,
          limit,
        })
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
    if (!data || !data.attempts || !data.attempts[0] || paused || props.active !== true) return
    if (attemptId && data.attempts[0].attemptId !== attemptId) return
    if (data.attempts[0].available !== true) return
    const timer = setInterval(() => {
      if (inflight.current) return
      const current = dataRef.current
      if (!current) return
      read
        .execution({
          reqId: task.reqId,
          planVersion: task.planVersion,
          taskId: task.taskId,
          offset: 0,
          limit: Math.max(100, (current.events || []).length),
        })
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
  return h(
    'div',
    { className: 'flb-exec' },
    h(
      'div',
      { className: 'flb-exec-toolbar' },
      h('span', { className: 'flb-wb-title' }, t('wb.execution')),
      h('span', { className: 'flb-wb-sub' }, t('wb.executionTotal', { count: data.total ?? 0 })),
      h('div', { className: 'flb-wb-spacer' }),
      h(
        'button',
        {
          type: 'button',
          className: 'flb-filter',
          onClick: () => {
            setPaused((value: boolean) => !value)
          },
        },
        paused ? t('wb.resume') : t('wb.pause'),
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'flb-filter',
          onClick: () => {
            load(0, 100, true)
          },
        },
        t('page.refresh'),
      ),
    ),
    incoming
      ? h(
          'div',
          { className: 'flb-exec-notice' },
          t('wb.newEvents') + ' · ' + t('wb.executionTotal', { count: incoming.total ?? 0 }),
          h(
            'button',
            {
              type: 'button',
              className: 'flb-link-button',
              onClick: () => {
                setState({ phase: 'ready', data: incoming, error: '' })
                setIncoming(null)
                requestAnimationFrame(() => {
                  if (scrollRef.current) scrollRef.current.scrollTop = scrollTop.current
                })
              },
            },
            t('page.refresh'),
          ),
        )
      : null,
    execIdentity(t, data, task, attemptId),
    h(
      'div',
      { className: 'flb-exec-attempt' },
      h('span', { className: 'flb-wb-sub' }, t('wb.attempt')),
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
      has(view.session.dev)
        ? h(
            'button',
            {
              type: 'button',
              className: 'flb-copy',
              onClick: () => {
                wbCopy(view.session.dev ?? '', t, setMessage)
              },
            },
            t('wb.copy'),
          )
        : null,
      h('span', { className: 'flb-wb-sub' }, t('wb.attemptNote')),
    ),
    message ? h('div', { className: 'flb-card-action-message' }, message) : null,
    execStages(t, view.stages),
    execTimeline(t, data, {
      attempts: view.attempts,
      events: view.events,
      attemptId,
      currentAttempt: view.currentAttempt,
      scrollRef,
      onScroll: (scrollTopValue: number) => {
        scrollTop.current = scrollTopValue
      },
      onLoadMore: () => {
        load(view.events.length, 100, false)
      },
    }),
    h(
      'div',
      { className: 'flb-hier-actions' },
      h(
        'button',
        {
          type: 'button',
          className: 'flb-link-button',
          onClick: () => {
            wbCopy(data.reviewPath ?? '', t, setMessage)
          },
        },
        t('wb.copy') + ' · ' + t('task.review'),
      ),
      has(view.test.path)
        ? h(
            'button',
            {
              type: 'button',
              className: 'flb-link-button',
              onClick: () => {
                wbCopy(view.test.path ?? '', t, setMessage)
              },
            },
            t('wb.copy') + ' · ' + t('task.testLog'),
          )
        : null,
      h('span', { className: 'flb-wb-sub' }, t('task.reviewNote')),
    ),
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
      ? h(
          'div',
          { className: 'flb-side-empty' },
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
            h(
              'div',
              { className: 'flb-hier-card-head' },
              h('span', { className: 'flb-tree-kind' }, task.taskId),
              h(Chip, { tone: wbStateTone(task.state) }, wbStateLabel(t, task.state)),
              h('span', { className: 'flb-wb-sub' }, formatMoment(task.lastActivity)),
            ),
            h('div', { className: 'flb-task-text' }, task.goal),
            h(
              'button',
              {
                type: 'button',
                className: 'flb-link-button',
                onClick: () => {
                  props.onOpenTask(task.reqId, task.taskId, 'activity')
                },
              },
              t('wb.openExecution'),
            ),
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
  return [
    h(
      Kv,
      { label: t('wb.approval') },
      approval === 'approved'
        ? t('wb.approved')
        : approval === 'admitted'
          ? t('requirement.approvalAdmitted')
          : approval === 'stale'
            ? t('wb.stale')
            : t('requirement.approvalMissing'),
    ),
    h(
      Kv,
      { label: t('wb.planReview') },
      requirement.planReview
        ? `${t(`detail.verdict.${requirement.planReview.verdict ?? ''}`)} · ${or(requirement.planReview.summary, '—')}`
        : t('requirement.planReviewMissing'),
    ),
    h(
      Kv,
      { label: t('wb.verification') },
      reviewSummary(t, requirement.verification, t('requirement.verificationMissing')),
    ),
    h(
      Kv,
      { label: t('wb.businessReview') },
      reviewSummary(t, requirement.businessReview, t('wb.missing')),
    ),
    h(
      Kv,
      { label: t('wb.candidate') },
      candidate
        ? [
            `v${String(candidate.packageVersion)}`,
            or(candidate.artifactSha256, ''.slice(0, 16) + '…'),
            formatMoment(candidate.builtAt),
          ].join(' · ')
        : t('wb.missing'),
    ),
    h(
      Kv,
      { label: t('wb.deployment') },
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
          h(
            'div',
            { className: 'flb-label' },
            `v${String(version.version)}` + ' · ' + formatMoment(version.createdAt),
          ),
          h('div', { className: 'flb-task-text' }, version.text),
        ),
      )
    : h('div', { className: 'flb-wb-sub' }, t('wb.loading'))
}

function failureRoundsSection(
  t: Translator,
  task: TaskView | null | undefined,
  taskDetail: VersionPanelProps['taskDetail'],
) {
  if (!task || !taskDetail || !taskDetail.data) return null
  const rounds = taskDetail.data.failureRounds ?? []
  return h(
    'div',
    { className: 'flb-section' },
    h('div', { className: 'flb-label' }, t('wb.failureRounds')),
    rounds.length === 0
      ? h('div', { className: 'flb-wb-sub' }, t('wb.missing'))
      : rounds.map((round: FailureRoundView) =>
          h(
            'div',
            { className: 'flb-list-item', key: round.roundId },
            h(
              'div',
              { className: 'flb-wb-sub' },
              `${String(round.stage)} · ` + formatMoment(round.occurredAt),
            ),
            h('div', { className: 'flb-task-text' }, round.summary),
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
          h('div', { className: 'flb-label' }, t('wb.versionHistory')),
          versionList(t, detail),
          ...requirementRows(t, requirement),
        )
      : null,
    failureRoundsSection(t, props.task, props.taskDetail),
    props.issue ? h('div', { className: 'flb-wb-sub' }, t('wb.attemptNote')) : null,
  )
}

export function RequirementTests(props: { t: Translator; reqDetail: DetailStateView }) {
  const t = props.t
  const detail = props.reqDetail
  if (detail.phase !== 'ready' || !detail.data) {
    return h('div', { className: 'flb-side-empty' }, t('wb.loading'))
  }
  const data = detail.data
  const artifacts = data.artifacts ?? []
  return h(
    'div',
    { className: 'flb-section' },
    h('div', { className: 'flb-wb-sub' }, t('wb.testsHint')),
    h('div', { className: 'flb-label' }, t('task.evidence')),
    artifacts.length === 0
      ? h('div', { className: 'flb-wb-sub' }, t('detail.noArtifacts'))
      : artifacts.map((artifact: ArtifactView) =>
          h(
            'div',
            { className: 'flb-evidence', key: artifact.taskId },
            h('div', { className: 'flb-label' }, artifact.taskId),
            h(
              'div',
              { className: 'flb-card-meta' },
              `candidate: ${String(artifact.candidateSha256)}`,
            ),
            h(
              'div',
              { className: 'flb-card-meta' },
              `test: ${String(artifact.testEvidenceSha256)}`,
            ),
            h('div', { className: 'flb-card-meta' }, `review: ${String(artifact.reviewSha256)}`),
            h(
              'div',
              { className: 'flb-card-meta' },
              t('detail.recordedAt') + ': ' + formatMoment(artifact.recordedAt),
            ),
          ),
        ),
    data.acceptanceRecord != null && has(data.acceptanceRecord.accepted_at)
      ? h(
          'div',
          { className: 'flb-section', style: { marginTop: '10px' } },
          h('div', { className: 'flb-label' }, t('detail.acceptanceRecord')),
          h(
            'div',
            { className: 'flb-task-text' },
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
      h(
        'button',
        {
          type: 'button',
          onClick: () => {
            props.onOpenRequirement(requirement.reqId)
          },
        },
        requirement.reqId,
      ),
      task ? h('span', null, '›') : null,
      task
        ? h(
            'button',
            {
              type: 'button',
              onClick: () => {
                props.onOpenTask(task.reqId, task.taskId, 'overview')
              },
            },
            task.taskId,
          )
        : null,
      issue ? h('span', null, '› ' + issue.issueId) : null,
    ),
    h(
      'div',
      { className: 'flb-hier-actions' },
      h(
        'button',
        {
          type: 'button',
          className: 'flb-side-close flb-mobile-back',
          onClick: props.onBack,
        },
        t('wb.back'),
      ),
      h(
        'button',
        { type: 'button', className: 'flb-side-close', onClick: props.onToggleFull },
        props.fullDetail ? t('wb.backWorkbench') : t('wb.full'),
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
    ? h(Chip, { tone: wbStateTone(task.state) }, wbStateLabel(t, task.state))
    : issue
      ? h(
          Chip,
          { tone: or(ISSUE_TONES[issue.severity], 'warn') },
          t(`issue.severity.${issue.severity}`),
        )
      : h(
          Chip,
          { tone: or(REQUIREMENT_TONES[requirement.status], 'idle') },
          statusLabel(t, requirement.status),
        )
  const identity =
    kind === 'requirement' ? requirement.reqId : task ? task.taskId : (issue?.issueId ?? '')
  const title = task ? task.goal : issue ? issue.title : requirement.title
  return [
    h(
      'div',
      { className: 'flb-hier-card-head' },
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
    return h(RelationsPanel, {
      t,
      requirement,
      tasks: props.tasks,
      current: selection.task || selection.issueTask || null,
      onOpenTask: props.onOpenTask,
    })
  }
  if (props.tab === 'tests') {
    return selection.task
      ? h(TestsPanel, { t, detail: props.taskDetail })
      : selection.issueTask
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

export function DetailPane(props: DetailPaneProps) {
  const t = props.t
  const selectionKind = props.selection.kind || 'requirement'
  const requirement = props.requirement
  if (!requirement) {
    return h(
      'aside',
      { className: 'flb-side' },
      h('div', { className: 'flb-side-empty' }, t('wb.noSelection')),
    )
  }
  const task = selectionKind === 'task' ? props.task : null
  const issueTask = selectionKind === 'issue' ? props.task : null
  const issue = selectionKind === 'issue' ? props.issue : null
  const retrying = Boolean(props.retry?.busy)
  const selection: DetailSelection = { kind: selectionKind, requirement, task, issueTask, issue }
  const tabs = [
    ['overview', t('wb.overview')],
    ['relations', t('wb.relations')],
    ['activity', t('wb.activity')],
    ['tests', t('wb.tests')],
    ['changes', t('wb.changes')],
  ]
  return h(
    'aside',
    { className: 'flb-side', 'aria-label': t(`wb.${selectionKind}`) },
    detailHead(props, selection),
    ...detailHeading(t, selection),
    props.actionMessage
      ? h('div', { className: 'flb-card-action-message', role: 'status' }, props.actionMessage)
      : null,
    selectionKind === 'requirement'
      ? h(
          'div',
          { className: 'flb-detail-actions' },
          h(ActionButtons, {
            t,
            actions: requirement.actions ?? [],
            busy: props.busy,
            onAction: (action: string) => {
              props.onAction(requirement, action)
            },
          }),
        )
      : selectionKind === 'task'
        ? h(
            'div',
            { className: 'flb-hier-actions' },
            h(
              'button',
              {
                type: 'button',
                className: 'flb-card-action',
                onClick: () => {
                  props.onOpenTask(task?.reqId ?? '', task?.taskId ?? '', 'activity')
                },
              },
              t('wb.openExecution'),
            ),
            taskRetryAllowed(props.taskDetail)
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'flb-card-action',
                    disabled: retrying,
                    onClick: () => {
                      if (task) props.onRetry(task)
                    },
                  },
                  retrying ? t('task.retrying') : t('task.retry'),
                )
              : null,
          )
        : h(
            'div',
            { className: 'flb-hier-actions' },
            h(
              'button',
              {
                type: 'button',
                className: 'flb-card-action',
                onClick: () => {
                  props.onOpenRequirement(issue?.reqId ?? '')
                },
              },
              t('wb.openRequirement'),
            ),
            issueTask
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'flb-card-action',
                    onClick: () => {
                      props.onOpenTask(issueTask.reqId, issueTask.taskId, 'activity')
                    },
                  },
                  t('wb.openExecution'),
                )
              : null,
          ),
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
              props.onTab(key ?? '')
            },
          },
          label,
        ),
      ),
    ),
    detailBody(props, selection),
  )
}

export function AllTasksPane(props: {
  t: Translator
  requirements: readonly RequirementView[]
  tasks: readonly TaskView[]
  issues: readonly IssueView[]
  selectedTaskId?: string
  onOpenRequirement: (reqId: string) => void
  onOpenTask: (reqId: string, taskId: string, view: string) => void
  onOpenIssue: (issue: IssueView) => void
}) {
  const t = props.t
  return h(
    'main',
    { className: 'flb-main-pane' },
    h('h2', { className: 'flb-hier-title' }, t('tasks.title')),
    h('div', { className: 'flb-wb-sub' }, searchScopeText(t)),
    props.requirements.length === 0
      ? h('div', { className: 'flb-side-empty' }, t('wb.noMatch'))
      : props.requirements.map((requirement: RequirementView) => {
          const tasks = wbTasksOf(props.tasks, requirement)
          return h(
            'section',
            { key: requirement.reqId, style: { marginTop: '10px' } },
            h(
              'div',
              { className: 'flb-wb-head' },
              h('span', { className: 'flb-tree-kind' }, requirement.reqId),
              h(
                'button',
                {
                  type: 'button',
                  className: 'flb-link-button',
                  onClick: () => {
                    props.onOpenRequirement(requirement.reqId)
                  },
                },
                requirement.title,
              ),
            ),
            tasks.length > 0
              ? tasks.map((task: TaskView) =>
                  h(TaskRow, {
                    t,
                    key: task.taskId,
                    task,
                    tasks,
                    issue: wbIssueFor(props.issues, task),
                    selected: props.selectedTaskId === task.taskId,
                    onOpenTask: props.onOpenTask,
                    onOpenIssue: props.onOpenIssue,
                  }),
                )
              : h('div', { className: 'flb-wb-sub' }, t('wb.noExecutionHint')),
          )
        }),
  )
}

/** 需要处理队列：全项目待办按优先程度排列，下一步只给查看入口。 */
/** 需要处理队列：服务端聚合分页，行给出原因、影响对象与一个查看动作。 */
export function QueuePane(props: {
  t: Translator
  rows: readonly AttentionRowView[]
  phase: string
  error?: string
  total: number
  blockedOnly?: boolean
  from?: string
  hasMore?: boolean
  onBack: () => void
  onRefresh: () => void
  onBlockedOnly: (value: boolean) => void
  onOpen: (row: AttentionRowView) => void
  onLoadMore: () => void
}) {
  const t = props.t
  const rows = props.rows
  const loading = props.phase === 'loading' || props.phase === 'refreshing'
  return h(
    'main',
    { className: 'flb-queue' },
    h(
      'div',
      { className: 'flb-queue-head' },
      h(
        'button',
        { type: 'button', className: 'flb-link-button', onClick: props.onBack },
        t(props.from === 'tasks' ? 'queue.back.tasks' : 'queue.back.requirement'),
      ),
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
      h(
        'button',
        { type: 'button', className: 'flb-link-button', onClick: props.onRefresh },
        t('page.refresh'),
      ),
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
                h(
                  'td',
                  { 'data-label': t('queue.priority') },
                  h(Chip, { tone: row.tone }, row.priorityLabel),
                ),
                h(
                  'td',
                  { 'data-label': t('queue.reason') },
                  row.reason,
                  row.detail ? h('div', { className: 'flb-muted' }, row.detail) : null,
                ),
                h(
                  'td',
                  { 'data-label': t('queue.target') },
                  row.target,
                  h('div', { className: 'flb-muted' }, row.stage),
                ),
                h(
                  'td',
                  { 'data-label': t('queue.next') },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'flb-card-action',
                      onClick: () => {
                        props.onOpen(row)
                      },
                    },
                    row.actionLabel,
                  ),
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
          h(
            'button',
            {
              type: 'button',
              className: 'flb-card-action',
              onClick: props.onLoadMore,
              disabled: loading,
            },
            t('queue.more'),
          ),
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

export function reliabilityPercent(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value)
    ? `${String(Math.round(value * 10) / 10)}%`
    : null
}

export function reliabilityUnit(
  t: Translator,
  gate: { readonly unit?: string | undefined },
  value: unknown,
) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  if (gate.unit == null || gate.unit === '') return String(value)
  const key = 'reliability.unit.' + gate.unit
  const label = t(key)
  return `${String(value)} ${label === key ? gate.unit : label}`
}

export function reliabilityDuration(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  if (value < 1000) return `${String(Math.round(value))}ms`
  if (value < 60000) return `${String(Math.round(value / 100) / 10)}s`
  return `${String(Math.round((value / 60000) * 10) / 10)}m`
}

export function reliabilitySeconds(t: Translator, value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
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
