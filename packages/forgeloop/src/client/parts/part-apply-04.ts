import { ReactRuntime, h } from './runtime'
import {
  businessPointRows,
  stageStatuses,
  stringList,
  verificationAnomaly,
  verificationScenarioRows,
} from './part-01'
import { Chip } from './shared'
import { formatMoment, shortSha } from './shared'
import { BulletList, Kv, Section } from './part-04'
import { ProjectMigrationPanel } from './part-apply-02'
import {
  OPS_MONITOR_TONE,
  OPS_SEVERITY_TONE,
  OPS_STATE_TONE,
  wbStateLabel,
  wbStateTone,
} from './part-apply-01'

type OpsActionHandler = (
  event: OpsEventView,
  endpoint: string,
  extra: Record<string, unknown>,
) => void

type OpsPaneData = {
  summary?: {
    stats?: Record<string, number>
    monitor?: OpsMonitorView
    alerts?: { webhook?: boolean }
  }
  events?: readonly OpsEventView[]
}

type OpsPaneProps = {
  t: Translator
  data?: OpsPaneData | null
  error?: string
  filter: string
  selectedId?: string
  busy?: { eventId?: string; message?: string }
  detail?: OpsDetailStateView | null
  onAction: OpsActionHandler
  onFilter: (filter: string) => void
  onSelect: (eventId: string) => void
}

type StageScenarioRow = ReturnType<typeof verificationScenarioRows>[number]

type StageBoardProps = {
  t: Translator
  requirement: RequirementView | null
  tasks: readonly TaskView[]
  issues: readonly IssueView[]
  detail: DetailStateView
  read?: Reader | undefined
  selectedPoint?: string
  onStageActivity: (stage: string) => void
  onSelectPoint: (pointId: string) => void
  onOpenTask: (taskId: string, view: string) => void
  onOpenQueue: () => void
}

function opsStateLabel(t: Translator, state: string) {
  const key = 'ops.state.' + state
  const value = t(key)
  return value === key ? state : value
}

function opsLabeled(t: Translator, prefix: string, value: unknown) {
  const key = `${prefix}${String(value)}`
  const text = t(key)
  return text === key ? value : text
}

function opsStat(label: string, value: unknown) {
  return h(
    'div',
    { className: 'flb-ops-stat', key: label },
    h('div', { className: 'flb-ops-stat-value' }, String(value)),
    h('div', { className: 'flb-ops-stat-label' }, label),
  )
}

function opsMetric(label: string, value: unknown, unit: string, tone: string) {
  return h(
    'div',
    { className: 'flb-ops-metric', 'data-tone': tone || 'idle' },
    h('span', { className: 'flb-ops-metric-value' }, `${String(value)}${unit || ''}`),
    h('span', { className: 'flb-ops-metric-label' }, label),
  )
}

function opsExitSuffix(t: Translator, exitCode: number | null | undefined) {
  if (exitCode === null || exitCode === undefined) return ''
  return ` · ${t('ops.exit')} ${String(exitCode)}`
}

function opsAttemptText(t: Translator, attempt: OpsAttempt) {
  const state = opsLabeled(t, 'ops.attempt.', attempt.state)
  return `${String(attempt.actionDefId)} · ${String(state)}${opsExitSuffix(t, attempt.exitCode)}`
}

function opsHeartbeatState(
  t: Translator,
  heartbeat: { configured?: boolean; at?: string; ok?: boolean } | undefined,
) {
  if (!heartbeat || heartbeat.configured !== true) return t('ops.monitor.heartbeatNever')
  if (heartbeat.at === undefined || heartbeat.at === '') return t('ops.monitor.heartbeatPending')
  return heartbeat.ok === true
    ? t('ops.monitor.heartbeatOk', { time: formatMoment(heartbeat.at) })
    : t('ops.monitor.heartbeatFail')
}

function opsActiveEvents(events: readonly OpsEventView[]) {
  return events.filter((event: OpsEventView) => !['recovered', 'closed'].includes(event.state))
}

function opsSelectedEvent(
  events: readonly OpsEventView[],
  visible: readonly OpsEventView[],
  selectedId: string | undefined,
) {
  return (
    events.find((event: OpsEventView) => event.eventId === selectedId) ||
    visible[0] ||
    events[0] ||
    null
  )
}

function opsSelectedDetail(
  detail: OpsDetailStateView | null | undefined,
  selected: OpsEventView | null,
) {
  return detail && detail.eventId === (selected && selected.eventId) ? detail : null
}

function opsBusyMessage(
  busy: { eventId?: string; message?: string } | undefined,
  selected: OpsEventView | null,
) {
  return busy && busy.eventId === (selected && selected.eventId) ? busy.message : ''
}

function opsBusyDisabled(busy: { eventId?: string } | undefined) {
  return Boolean(busy && busy.eventId)
}

function opsBusyNote(busy: string | undefined) {
  return busy !== undefined && busy !== '' ? h('div', { className: 'flb-ops-note' }, busy) : null
}

function opsDetailMetaRows(
  t: Translator,
  event: OpsEventView,
  resourceLabel: string | undefined,
): React.ReactNode[] {
  return [
    h(Kv, { label: t('ops.resource') }, resourceLabel),
    h(Kv, { label: t('ops.check') }, event.checkId),
    h(Kv, { label: t('ops.opened') }, formatMoment(event.openedAt)),
    h(Kv, { label: t('ops.updated') }, formatMoment(event.updatedAt)),
    event.recoveredAt !== undefined && event.recoveredAt !== ''
      ? h(Kv, { label: t('ops.recoveredAt') }, formatMoment(event.recoveredAt))
      : null,
    event.fixRequirementId !== undefined && event.fixRequirementId !== ''
      ? h(Kv, { label: t('ops.fix') }, event.fixRequirementId)
      : null,
  ]
}

function OpsFilterToolbar(props: {
  t: Translator
  filter: string
  onFilter: (filter: string) => void
}) {
  return h(
    'div',
    { className: 'flb-toolbar' },
    ['all', 'active'].map((key: string) =>
      h(
        'button',
        {
          type: 'button',
          key,
          className: 'flb-filter',
          'aria-pressed': props.filter === key,
          onClick: () => {
            props.onFilter(key)
          },
        },
        props.t('ops.' + key),
      ),
    ),
  )
}

function OpsHead(props: { t: Translator; filter: string; onFilter: (filter: string) => void }) {
  return h(
    'div',
    { className: 'flb-ops-head' },
    h('h2', { className: 'flb-hier-title' }, props.t('ops.title')),
    h('div', { className: 'flb-wb-sub' }, props.t('ops.subtitle')),
    h(OpsFilterToolbar, { t: props.t, filter: props.filter, onFilter: props.onFilter }),
  )
}

function OpsStatsBar(props: { t: Translator; stats: Record<string, number> }) {
  const t = props.t
  const stats = props.stats
  return h(
    'div',
    { className: 'flb-ops-stats' },
    opsStat(t('ops.active'), stats['active'] ?? 0),
    opsStat(t('ops.awaiting'), stats['awaitingDecision'] ?? 0),
    opsStat(t('ops.recovered'), stats['recovered'] ?? 0),
    opsStat(t('ops.unresolved'), stats['unresolved'] ?? 0),
  )
}

function OpsEmpty(props: { t: Translator }) {
  return h(
    'div',
    { className: 'flb-ops-empty' },
    h('div', { className: 'flb-ops-empty-title' }, props.t('ops.empty')),
    h('div', { className: 'flb-muted' }, props.t('ops.emptyHint')),
  )
}

function OpsMonitorHead(props: {
  t: Translator
  monitor: OpsMonitorView
  status: string
  alerts?: { webhook?: boolean } | undefined
}) {
  const t = props.t
  const monitor = props.monitor
  const statusKey = 'ops.monitor.' + props.status
  const statusLabel = t(statusKey) === statusKey ? props.status : t(statusKey)
  const monitorTone = OPS_MONITOR_TONE[props.status]
  return h(
    'div',
    { className: 'flb-ops-monitor-head' },
    h(Chip, { tone: monitorTone ?? 'idle' }, t('ops.monitor')),
    h('strong', null, statusLabel),
    h(
      'span',
      { className: 'flb-muted' },
      monitor.lastScanAt !== undefined && monitor.lastScanAt !== ''
        ? t('ops.monitor.last', { time: formatMoment(monitor.lastScanAt) })
        : t('ops.monitor.never'),
    ),
    h(
      'span',
      { className: 'flb-muted' },
      `${t('ops.alert')}：${
        props.alerts && props.alerts.webhook === true ? t('ops.alert.on') : t('ops.alert.off')
      }`,
    ),
  )
}

function OpsMonitorMetrics(props: {
  t: Translator
  host: OpsMonitorView['host']
  issues?: number | undefined
}) {
  const t = props.t
  const host = props.host || {}
  const cpu = Number(host.cpuPercent) || 0
  const memory = Number(host.memoryUsedPercent) || 0
  const load = Number(host.load1) || 0
  const issues = props.issues ?? 0
  return h(
    'div',
    { className: 'flb-ops-monitor-metrics' },
    opsMetric(
      t('ops.monitor.cpuLabel'),
      cpu,
      '%',
      cpu >= 85 ? 'error' : cpu >= 70 ? 'warn' : 'success',
    ),
    opsMetric(
      t('ops.monitor.memoryLabel'),
      memory,
      '%',
      memory >= 90 ? 'error' : memory >= 75 ? 'warn' : 'success',
    ),
    opsMetric(t('ops.monitor.loadLabel'), load.toFixed(1), '', load >= 4 ? 'warn' : 'success'),
    opsMetric(t('ops.monitor.issuesLabel'), issues, '', issues > 0 ? 'warn' : 'idle'),
  )
}

function OpsMonitorSources(props: { t: Translator; monitor: OpsMonitorView }) {
  const t = props.t
  const monitor = props.monitor
  const sources = monitor.sources || {}
  return h(
    'div',
    { className: 'flb-ops-monitor-sources' },
    t('ops.monitor.sources', {
      processes: sources.processes ?? 0,
      latency: sources.latency ?? 0,
      logs: sources.logs ?? 0,
      alerts: sources.alerts ?? 0,
      checks: sources.checks ?? 0,
    }),
    ' · ',
    t('ops.monitor.providers', {
      ids: (monitor.providers || []).join(', ') || '—',
    }),
    ' · ',
    t('ops.monitor.heartbeat', { state: opsHeartbeatState(t, monitor.heartbeat) }),
  )
}

function OpsMonitorBar(props: {
  t: Translator
  monitor: OpsMonitorView | null
  alerts?: { webhook?: boolean } | undefined
}) {
  const t = props.t
  const monitor = props.monitor
  if (!monitor) return null
  if (monitor.enabled !== true) {
    return h(
      'div',
      { className: 'flb-ops-monitor', 'data-status': 'idle' },
      h(
        'div',
        { className: 'flb-ops-monitor-head' },
        h(Chip, { tone: 'idle' }, t('ops.monitor')),
        h('strong', null, t('ops.monitor.disabled')),
      ),
      h('div', { className: 'flb-ops-monitor-note' }, t('ops.monitor.disabledHint')),
    )
  }
  const status = monitor.status !== undefined && monitor.status !== '' ? monitor.status : 'idle'
  return h(
    'div',
    { className: 'flb-ops-monitor', 'data-status': status },
    h(OpsMonitorHead, { t, monitor, status, alerts: props.alerts }),
    h(OpsMonitorMetrics, { t, host: monitor.host, issues: monitor.issues }),
    h(OpsMonitorSources, { t, monitor }),
    monitor.summary !== undefined && monitor.summary !== ''
      ? h('div', { className: 'flb-ops-monitor-summary' }, monitor.summary)
      : null,
    monitor.error !== undefined && monitor.error !== ''
      ? h('div', { className: 'flb-error' }, monitor.error)
      : null,
  )
}

function OpsActionButton(props: {
  event: OpsEventView
  label: string
  endpoint: string
  extra: Record<string, unknown>
  disabled: boolean
  onAction: OpsActionHandler
}) {
  return h(
    'button',
    {
      type: 'button',
      className: 'flb-card-action',
      key: props.endpoint + props.label,
      disabled: props.disabled,
      onClick: () => {
        props.onAction(props.event, props.endpoint, props.extra)
      },
    },
    props.label,
  )
}

function OpsActionRow(props: {
  t: Translator
  event: OpsEventView
  detail: OpsDetailStateView | null
  disabled: boolean
  onAction: OpsActionHandler
}) {
  const t = props.t
  const event = props.event
  const detail = props.detail
  const action = (label: string, endpoint: string, extra: Record<string, unknown>) =>
    h(OpsActionButton, {
      event,
      label,
      endpoint,
      extra,
      disabled: props.disabled,
      onAction: props.onAction,
    })
  const items: React.ReactNode[] = []
  if (event.state === 'awaiting_decision') {
    items.push(action(t('ops.approve'), 'ops-decide', { decision: 'approve' }))
    items.push(action(t('ops.decline'), 'ops-decide', { decision: 'decline' }))
  }
  if (event.state !== 'closed') {
    items.push(action(t('ops.close'), 'ops-close', {}))
  }
  const hasDiagnosis = Boolean(detail && detail.data && detail.data.diagnosis)
  if (
    (event.fixRequirementId === undefined || event.fixRequirementId === '') &&
    hasDiagnosis &&
    ['recovered', 'unresolved'].includes(event.state)
  ) {
    items.push(action(t('ops.requestFix'), 'ops-request-fix', {}))
  }
  return items.length === 0 ? null : h('div', { className: 'flb-ops-actions' }, items)
}

function OpsDetailHead(props: { t: Translator; event: OpsEventView }) {
  const t = props.t
  const event = props.event
  const severityTone = OPS_SEVERITY_TONE[event.severity]
  const stateTone = OPS_STATE_TONE[event.state]
  return h(
    'div',
    { className: 'flb-ops-detail-head' },
    h(Chip, { tone: severityTone ?? 'idle' }, t('ops.severity.' + event.severity)),
    h(Chip, { tone: stateTone ?? 'idle' }, opsStateLabel(t, event.state)),
    h('strong', null, event.title),
  )
}

function OpsProposedSection(props: { t: Translator; diagnosis: OpsDiagnosisView | null }) {
  const diagnosis = props.diagnosis
  if (!diagnosis) return null
  const proposed = diagnosis.proposedAction
  return h(
    Section,
    { title: props.t('ops.proposed') },
    h(
      'div',
      null,
      proposed
        ? `${String(proposed.actionId)} ` + JSON.stringify(proposed.params || {})
        : props.t('ops.noAction'),
    ),
    h('div', { className: 'flb-muted' }, diagnosis.summary ?? ''),
  )
}

function OpsFactsSection(props: { t: Translator; diagnosis: OpsDiagnosisView | null }) {
  const facts = props.diagnosis?.facts
  if (!facts || facts.length === 0) return null
  return h(Section, { title: props.t('ops.facts') }, h(BulletList, { items: facts, empty: '—' }))
}

function OpsHypothesesSection(props: { t: Translator; diagnosis: OpsDiagnosisView | null }) {
  const hypotheses = props.diagnosis?.hypotheses
  if (!hypotheses || hypotheses.length === 0) return null
  return h(
    Section,
    { title: props.t('ops.hypotheses') },
    h(BulletList, {
      items: hypotheses.map(
        (item: ItemView) => `${String(item.statement)}（${String(item.confidence)}）`,
      ),
      empty: '—',
    }),
  )
}

function OpsAttemptsSection(props: { t: Translator; attempts: readonly OpsAttempt[] }) {
  const t = props.t
  const attempts = props.attempts
  return h(
    Section,
    { title: t('ops.attempts') },
    attempts.length === 0
      ? h('div', { className: 'flb-muted' }, t('ops.noAttempts'))
      : attempts.map((attempt: OpsAttempt) =>
          h(
            'div',
            { className: 'flb-ops-obs', key: attempt.actionId },
            h('div', null, opsAttemptText(t, attempt)),
            h('div', { className: 'flb-ops-evidence' }, attempt.authorizationSource),
            attempt.detail !== undefined && attempt.detail !== ''
              ? h('div', { className: 'flb-ops-note' }, attempt.detail)
              : null,
            attempt.evidencePath !== undefined && attempt.evidencePath !== ''
              ? h('div', { className: 'flb-ops-evidence' }, attempt.evidencePath)
              : null,
          ),
        ),
  )
}

function OpsObservationsSection(props: { t: Translator; observations: readonly ItemView[] }) {
  const t = props.t
  const observations = props.observations
  return h(
    Section,
    { title: t('ops.observations') },
    observations.length === 0
      ? h('div', { className: 'flb-muted' }, '—')
      : observations.map((item: ItemView) =>
          h(
            'div',
            { className: 'flb-ops-obs', key: String(item.seq) },
            h(
              'div',
              null,
              `${formatMoment(item.at)} · ${String(opsLabeled(t, 'ops.obs.', item.kind))}`,
            ),
            h('div', null, String(item.summary)),
            item.evidencePath !== undefined && item.evidencePath !== ''
              ? h('div', { className: 'flb-ops-evidence' }, item.evidencePath)
              : null,
          ),
        ),
  )
}

function OpsDetailBody(props: {
  t: Translator
  event: OpsEventView
  detail: OpsDetailStateView | null
  busy: string | undefined
  disabled: boolean
  onAction: OpsActionHandler
}) {
  const t = props.t
  const event = props.event
  const detail = props.detail
  if (!detail) return h('div', { className: 'flb-empty' }, t('ops.loading'))
  if (detail.error) return h('div', { className: 'flb-error' }, detail.error)
  const value = detail.data || {}
  const diagnosis = value.diagnosis || event.diagnosis || null
  const attempts = value.attempts || []
  const observations = value.observations || []
  const resourceLabel = value.resource?.label
  return h(
    'section',
    { className: 'flb-ops-detail-pane' },
    h(OpsDetailHead, { t, event }),
    ...opsDetailMetaRows(
      t,
      event,
      resourceLabel !== undefined && resourceLabel !== '' ? resourceLabel : event.resourceLabel,
    ),
    h(
      Section,
      { title: t('ops.impact') },
      h(
        'div',
        null,
        event.impact !== undefined && event.impact !== '' ? event.impact : t('ops.noImpact'),
      ),
    ),
    h(OpsProposedSection, { t, diagnosis }),
    h(OpsFactsSection, { t, diagnosis }),
    h(OpsHypothesesSection, { t, diagnosis }),
    h(OpsAttemptsSection, { t, attempts }),
    h(OpsObservationsSection, { t, observations }),
    h(OpsActionRow, { t, event, detail, disabled: props.disabled, onAction: props.onAction }),
    opsBusyNote(props.busy),
    event.humanInvolved === true
      ? h(
          'div',
          { className: 'flb-ops-note' },
          `${t('ops.humanNote')}：${String(value.event ? value.event.humanReason : '')}`,
        )
      : null,
  )
}

function OpsEventCard(props: {
  t: Translator
  event: OpsEventView
  selected: OpsEventView | null
  onSelect: (eventId: string) => void
}) {
  const t = props.t
  const event = props.event
  const severityTone = OPS_SEVERITY_TONE[event.severity]
  const stateTone = OPS_STATE_TONE[event.state]
  const impactText =
    event.impact !== undefined && event.impact !== '' ? event.impact : (event.lastObservation ?? '')
  return h(
    'button',
    {
      type: 'button',
      key: event.eventId,
      className: 'flb-ops-card',
      'data-selected': String(props.selected && props.selected.eventId === event.eventId),
      onClick: () => {
        props.onSelect(event.eventId)
      },
    },
    h(
      'div',
      { className: 'flb-ops-card-head' },
      h(Chip, { tone: severityTone ?? 'idle' }, t('ops.severity.' + event.severity)),
      h(Chip, { tone: stateTone ?? 'idle' }, opsStateLabel(t, event.state)),
    ),
    h('div', { className: 'flb-ops-card-title' }, event.title),
    h('div', { className: 'flb-ops-card-impact' }, impactText),
    h(
      'div',
      { className: 'flb-ops-card-meta' },
      `${String(event.resourceLabel)} · ${formatMoment(event.updatedAt)}`,
    ),
  )
}

function OpsEventList(props: {
  t: Translator
  events: readonly OpsEventView[]
  selected: OpsEventView | null
  onSelect: (eventId: string) => void
}) {
  return h(
    'div',
    { className: 'flb-ops-list' },
    props.events.map((event: OpsEventView) =>
      h(OpsEventCard, {
        t: props.t,
        event,
        key: event.eventId,
        selected: props.selected,
        onSelect: props.onSelect,
      }),
    ),
  )
}

function OpsEventArea(props: {
  t: Translator
  events: readonly OpsEventView[]
  visible: readonly OpsEventView[]
  selected: OpsEventView | null
  detail: OpsDetailStateView | null
  busy: string | undefined
  disabled: boolean
  onSelect: (eventId: string) => void
  onAction: OpsActionHandler
}) {
  if (props.events.length === 0) return h(OpsEmpty, { t: props.t })
  if (props.visible.length === 0)
    return h('div', { className: 'flb-empty' }, props.t('ops.noEvents'))
  return h(
    'div',
    { className: 'flb-ops-grid' },
    h(OpsEventList, {
      t: props.t,
      events: props.visible,
      selected: props.selected,
      onSelect: props.onSelect,
    }),
    props.selected
      ? h(OpsDetailBody, {
          t: props.t,
          event: props.selected,
          detail: props.detail,
          busy: props.busy,
          disabled: props.disabled,
          onAction: props.onAction,
        })
      : h('div', { className: 'flb-empty' }, props.t('ops.empty')),
  )
}

export function OpsPane(props: OpsPaneProps) {
  const t = props.t
  const data = props.data
  if (!data) {
    return h(
      'main',
      { className: 'flb-main-pane' },
      h(
        'div',
        { className: props.error !== undefined && props.error !== '' ? 'flb-error' : 'flb-empty' },
        props.error !== undefined && props.error !== '' ? props.error : t('ops.loading'),
      ),
    )
  }
  const summary = data.summary || {}
  const stats = summary.stats || {}
  const events = data.events || []
  const visible = props.filter === 'active' ? opsActiveEvents(events) : events
  const selected = opsSelectedEvent(events, visible, props.selectedId)
  const detail = opsSelectedDetail(props.detail, selected)
  return h(
    'main',
    { className: 'flb-main-pane' },
    h(OpsHead, { t, filter: props.filter, onFilter: props.onFilter }),
    events.length > 0 ? h(OpsStatsBar, { t, stats }) : null,
    h(OpsMonitorBar, { t, monitor: summary.monitor ?? null, alerts: summary.alerts }),
    h(OpsEventArea, {
      t,
      events,
      visible,
      selected,
      detail,
      busy: opsBusyMessage(props.busy, selected),
      disabled: opsBusyDisabled(props.busy),
      onSelect: props.onSelect,
      onAction: props.onAction,
    }),
  )
}
/** 研发任务行：目标、状态、覆盖的业务要点与执行过程入口。 */
export function StageTaskRow(props: {
  t: Translator
  task: StageTaskView
  selected?: string
  onOpenTask: (taskId: string) => void
  onOpenTaskActivity: (taskId: string) => void
}) {
  const t = props.t
  const task = props.task
  const run = task.run
  const dim =
    props.selected !== undefined && props.selected !== '' && !task.covers.includes(props.selected)
  return h(
    'div',
    { className: 'flb-stage-task', 'data-dim': String(dim) },
    h(
      'div',
      { className: 'flb-stage-task-head' },
      h(
        'button',
        {
          type: 'button',
          className: 'flb-stage-task-title',
          onClick: () => {
            props.onOpenTask(task.taskId)
          },
        },
        task.goal || task.taskId,
      ),
      run
        ? h(Chip, { tone: wbStateTone(run.state) }, wbStateLabel(t, run.state))
        : h(Chip, { tone: 'idle' }, t('stage.dev.pending')),
    ),
    h('div', { className: 'flb-stage-task-meta' }, task.taskId),
    task.covers.length > 0
      ? h(
          'div',
          { className: 'flb-covers' },
          task.covers.map((id: string) => h('span', { className: 'flb-chip', key: id }, id)),
        )
      : h('div', { className: 'flb-muted' }, t('stage.noCovers')),
    run && run.failureReason !== undefined && run.failureReason !== ''
      ? h('div', { className: 'flb-card-failure' }, run.failureReason)
      : null,
    h(
      'div',
      { className: 'flb-stage-task-actions' },
      h(
        'button',
        {
          type: 'button',
          className: 'flb-link-button',
          onClick: () => {
            props.onOpenTaskActivity(task.taskId)
          },
        },
        t('stage.execution'),
      ),
    ),
  )
}

function stageTasks(
  planTasks: readonly TaskView[],
  boardTasks: readonly TaskView[],
): readonly StageTaskView[] {
  if (planTasks.length === 0) {
    return boardTasks.map((run: TaskView) => ({
      taskId: run.taskId,
      goal: run.goal,
      covers: [],
      run,
    }))
  }
  return planTasks.map((task: TaskView) => ({
    taskId: task.taskId,
    goal: task.goal,
    covers: task.covers ?? [],
    run: boardTasks.find((run: TaskView) => run.taskId === task.taskId) || null,
  }))
}

function stageJump(stage: string) {
  if (typeof document === 'undefined') return
  const node = document.querySelector(`.flb-stagecol[data-stage="${stage}"]`)
  if (node && typeof node.scrollIntoView === 'function') {
    node.scrollIntoView({ block: 'start' })
  }
}

function stageActivityCount(data: DetailDataView, stage: string) {
  const list = stage === 'product' ? data.analysisActivity : data.verificationActivity
  return Array.isArray(list) ? list.length : 0
}

function stagePointRows(
  t: Translator,
  points: readonly UnlinkedPointRow[],
  selected: string,
  onSelectPoint: (pointId: string) => void,
): React.ReactNode[] {
  return points.map((point: UnlinkedPointRow) =>
    h(
      'button',
      {
        type: 'button',
        key: point.id,
        className: 'flb-point',
        'aria-pressed': selected === point.id,
        onClick: () => {
          onSelectPoint(selected === point.id ? '' : point.id)
        },
      },
      h('span', { className: 'flb-point-id' }, point.id),
      h('span', { className: 'flb-point-text' }, point.text),
      point.acceptance.length > 0
        ? h(
            'span',
            { className: 'flb-point-accept' },
            `${t('stage.acceptance')}：${point.acceptance.join('；')}`,
          )
        : null,
      h(
        'span',
        { className: 'flb-point-covers' },
        point.covers.length > 0
          ? t('stage.covers', { ids: point.covers.join('、') })
          : t('stage.noCovers'),
      ),
    ),
  )
}

function stageUnlinked(t: Translator, unlinked: readonly string[]) {
  if (unlinked.length === 0) return null
  return h(
    'div',
    { className: 'flb-stage-unlinked' },
    h('div', { className: 'flb-label' }, t('stage.unlinked')),
    h(
      'ul',
      { className: 'flb-bullets' },
      stringList(unlinked).map((text: string, index: number) => h('li', { key: index }, text)),
    ),
  )
}

function StageSummaryBar(props: {
  t: Translator
  statuses: ReturnType<typeof stageStatuses>
  onJump: (stage: string) => void
}) {
  const t = props.t
  const narrowStages: readonly (readonly [string, string, { tone: string; label: string }])[] = [
    ['product', t('stage.product'), props.statuses.product],
    ['development', t('stage.development'), props.statuses.development],
    ['verification', t('stage.verification'), props.statuses.verification],
  ]
  return h(
    'div',
    { className: 'flb-narrow-stages', role: 'group', 'aria-label': t('nav.label') },
    narrowStages.map(([stage, label, status]) =>
      h(
        'button',
        {
          type: 'button',
          key: stage,
          className: 'flb-narrow-stage',
          onClick: () => {
            props.onJump(stage)
          },
        },
        h('span', { className: 'flb-narrow-stage-label' }, label),
        h(Chip, { tone: status.tone }, status.label),
      ),
    ),
  )
}

function StageColumn(props: {
  stage: string
  title: string
  status: { tone: string; label: string }
  body: React.ReactNode
  footer: React.ReactNode
}) {
  return h(
    'section',
    { className: 'flb-stagecol', 'data-stage': props.stage, key: props.stage },
    h(
      'header',
      { className: 'flb-stagecol-head' },
      h('h3', { className: 'flb-stagecol-title' }, props.title),
      h(Chip, { tone: props.status.tone }, props.status.label),
    ),
    props.body,
    h('footer', { className: 'flb-stage-foot' }, props.footer),
  )
}

function StageActivityButton(props: {
  t: Translator
  stage: string
  count: number
  label: string
  onStageActivity: (stage: string) => void
}) {
  if (props.count <= 0) return h('span', { className: 'flb-muted' }, props.t('stage.noActivity'))
  return h(
    'button',
    {
      type: 'button',
      className: 'flb-link-button',
      onClick: () => {
        props.onStageActivity(props.stage)
      },
    },
    props.label,
  )
}

function StageIssuesFooter(props: { t: Translator; count: number; onOpenQueue: () => void }) {
  if (props.count === 0) return null
  return h(
    'button',
    {
      type: 'button',
      className: 'flb-link-button',
      onClick: () => {
        props.onOpenQueue()
      },
    },
    props.t('stage.issues', { count: props.count }),
  )
}

function StageProductBody(props: {
  t: Translator
  detail: DetailStateView
  points: ReturnType<typeof businessPointRows>
  selected: string
  onSelectPoint: (pointId: string) => void
}) {
  const detail = props.detail
  if (detail.phase === 'idle' || detail.phase === 'loading') {
    return h('div', { className: 'flb-muted' }, props.t('stage.loading'))
  }
  if (detail.phase === 'error') {
    return h(
      'div',
      { className: 'flb-error-inline', role: 'alert' },
      detail.error || props.t('wb.error'),
    )
  }
  const points = props.points
  return h(
    'div',
    { className: 'flb-stage-list' },
    points.rows.length === 0 && points.unlinked.length === 0
      ? h('div', { className: 'flb-muted' }, props.t('stage.noPoints'))
      : null,
    ...stagePointRows(props.t, points.rows, props.selected, props.onSelectPoint),
    stageUnlinked(props.t, points.unlinked),
  )
}

function StageDevBody(props: {
  t: Translator
  tasks: readonly StageTaskView[]
  progress: DetailDataView['progress']
  selected: string
  onSelectPoint: (pointId: string) => void
  onOpenTask: (taskId: string, view: string) => void
}) {
  const t = props.t
  const tasks = props.tasks
  if (tasks.length === 0) return h('div', { className: 'flb-muted' }, t('wb.noExecutionHint'))
  const progress = props.progress || { total: 0, delivered: 0 }
  const deliveredCount = progress.delivered || 0
  const totalCount = progress.total || tasks.length
  return h(
    'div',
    { className: 'flb-stage-list' },
    h(
      'div',
      { className: 'flb-stage-progress' },
      h(
        'div',
        { className: 'flb-progress-head' },
        h(
          'span',
          { className: 'flb-muted' },
          t('stage.deliveredCount', { delivered: deliveredCount, total: totalCount }),
        ),
        props.selected
          ? h(
              'button',
              {
                type: 'button',
                className: 'flb-link-button',
                onClick: () => {
                  props.onSelectPoint('')
                },
              },
              t('stage.showAll'),
            )
          : null,
      ),
      h(
        'div',
        { className: 'flb-progress' },
        h('span', {
          style: {
            width: `${String(totalCount > 0 ? Math.round((deliveredCount / totalCount) * 100) : 0)}%`,
          },
        }),
      ),
    ),
    ...tasks.map((task: StageTaskView) =>
      h(StageTaskRow, {
        t,
        key: task.taskId,
        task,
        selected: props.selected,
        onOpenTask: (taskId: string) => {
          props.onOpenTask(taskId, 'overview')
        },
        onOpenTaskActivity: (taskId: string) => {
          props.onOpenTask(taskId, 'activity')
        },
      }),
    ),
  )
}

function StageVerificationCandidate(props: {
  t: Translator
  verification: VerificationView | null
}) {
  const verification = props.verification
  if (!verification) {
    return h('div', { className: 'flb-muted' }, props.t('stage.verification.empty'))
  }
  return h(
    'div',
    { className: 'flb-stage-candidate' },
    h(
      'span',
      { className: 'flb-muted' },
      props.t('stage.verification.candidate', {
        sha: shortSha(verification.candidateSha256 ?? ''),
      }),
    ),
    verification.verifiedAt !== undefined && verification.verifiedAt !== ''
      ? h('span', { className: 'flb-muted' }, formatMoment(verification.verifiedAt))
      : null,
  )
}

function StageVerificationAnomaly(props: {
  t: Translator
  anomaly: NonNullable<ReturnType<typeof verificationAnomaly>>
}) {
  return h(
    'div',
    { className: 'flb-stage-anomaly' },
    h('div', { className: 'flb-label' }, props.t('stage.verification.anomaly')),
    h(
      'div',
      null,
      props.anomaly.blocking[0] !== undefined && props.anomaly.blocking[0] !== ''
        ? props.anomaly.blocking[0]
        : props.anomaly.failureKind !== ''
          ? props.anomaly.failureKind
          : props.t('wb.error'),
    ),
  )
}

function scenarioTone(status: string | undefined) {
  if (status === 'pass') return 'success'
  if (status === 'fail') return 'error'
  return 'idle'
}

function StageScenarioList(props: {
  t: Translator
  scenarios: readonly StageScenarioRow[]
  shownCount: number
  onShowAll: () => void
}) {
  const t = props.t
  const scenarios = props.scenarios
  if (scenarios.length === 0) return null
  const shown = scenarios.slice(0, props.shownCount)
  return h(
    'div',
    { className: 'flb-stage-scenarios' },
    h('div', { className: 'flb-label' }, t('stage.verification.scenarios')),
    ...shown.map((scenario: StageScenarioRow) =>
      h(
        'div',
        { className: 'flb-verify-scenario', key: scenario.name },
        h('span', { className: 'flb-verify-name' }, scenario.name),
        h(
          Chip,
          { tone: scenarioTone(scenario.status) },
          t(`stage.scenario.${String(scenario.status)}`),
        ),
      ),
    ),
    scenarios.length > shown.length
      ? h(
          'button',
          {
            type: 'button',
            className: 'flb-link-button',
            onClick: () => {
              props.onShowAll()
            },
          },
          t('stage.verification.more', { count: scenarios.length - shown.length }),
        )
      : null,
  )
}

function StageVerificationBody(props: {
  t: Translator
  detail: DetailStateView
  verification: VerificationView | null
  anomaly: ReturnType<typeof verificationAnomaly>
  scenarios: readonly StageScenarioRow[]
  historyCount: number
  onOpenActivity: () => void
}) {
  const [allScenarios, setAllScenarios] = ReactRuntime.useState(false)
  const t = props.t
  const detail = props.detail
  if (detail.phase === 'idle' || detail.phase === 'loading') {
    return h('div', { className: 'flb-muted' }, t('stage.loading'))
  }
  if (detail.phase === 'error') {
    return h('div', { className: 'flb-error-inline', role: 'alert' }, detail.error || t('wb.error'))
  }
  const verification = props.verification
  const anomaly = props.anomaly
  return h(
    'div',
    { className: 'flb-stage-list' },
    h(StageVerificationCandidate, { t, verification }),
    verification && verification.summary !== undefined && verification.summary !== ''
      ? h('p', { className: 'flb-text' }, verification.summary)
      : null,
    verification && verification.blocking && verification.blocking.length > 0
      ? h('div', { className: 'flb-banner', 'data-tone': 'error' }, verification.blocking[0])
      : null,
    anomaly ? h(StageVerificationAnomaly, { t, anomaly }) : null,
    h(StageScenarioList, {
      t,
      scenarios: props.scenarios,
      shownCount: allScenarios ? props.scenarios.length : 5,
      onShowAll: () => {
        setAllScenarios(true)
      },
    }),
    props.historyCount > 0
      ? h(
          'div',
          { className: 'flb-muted' },
          h(
            'button',
            {
              type: 'button',
              className: 'flb-link-button',
              onClick: () => {
                props.onOpenActivity()
              },
            },
            t('stage.verification.history', { count: props.historyCount }),
          ),
        )
      : null,
  )
}

/**
 * 按需求：产品、研发、验证三列在同一屏对齐事实与阶段入口。
 * 选中业务要点时突出声明覆盖它的任务，其他行保留并提供“显示全部”。
 */
export function StageBoard(props: StageBoardProps) {
  const t = props.t
  const requirement = props.requirement
  const migration = props.read === undefined ? [] : [h(ProjectMigrationPanel, { read: props.read })]
  if (!requirement)
    return h(
      'div',
      { className: 'flb-stageboard-wrap' },
      ...migration,
      h('div', { className: 'flb-empty' }, t('page.empty')),
    )
  const detail = props.detail
  const data = detail.data || {}
  const analysis = data.analysis || null
  const plan = data.latestPlan || null
  const planTasks = plan?.tasks ?? []
  const statuses = stageStatuses(t, requirement, props.tasks, detail)
  const points = businessPointRows(analysis, planTasks)
  const selected = props.selectedPoint ?? ''
  const scenarios = verificationScenarioRows(detail)
  const anomaly = verificationAnomaly(detail)
  const verification = data.verification || null
  const tasks = stageTasks(planTasks, props.tasks)
  return h(
    'div',
    { className: 'flb-stageboard-wrap' },
    ...migration,
    h(StageSummaryBar, { t, statuses, onJump: stageJump }),
    h(
      'div',
      { className: 'flb-stageboard' },
      h(StageColumn, {
        stage: 'product',
        title: t('stage.product'),
        status: statuses.product,
        body: h(StageProductBody, {
          t,
          detail,
          points,
          selected,
          onSelectPoint: props.onSelectPoint,
        }),
        footer: h(StageActivityButton, {
          t,
          stage: 'product',
          count: stageActivityCount(data, 'product'),
          label: t('stage.execution'),
          onStageActivity: props.onStageActivity,
        }),
      }),
      h(StageColumn, {
        stage: 'development',
        title: t('stage.development'),
        status: statuses.development,
        body: h(StageDevBody, {
          t,
          tasks,
          progress: data.progress,
          selected,
          onSelectPoint: props.onSelectPoint,
          onOpenTask: props.onOpenTask,
        }),
        footer: h(StageIssuesFooter, {
          t,
          count: props.issues.length,
          onOpenQueue: props.onOpenQueue,
        }),
      }),
      h(StageColumn, {
        stage: 'verification',
        title: t('stage.verification'),
        status: statuses.verification,
        body: h(StageVerificationBody, {
          t,
          detail,
          verification,
          anomaly,
          scenarios,
          historyCount: stageActivityCount(data, 'verification'),
          onOpenActivity: () => {
            props.onStageActivity('verification')
          },
        }),
        footer: h(StageActivityButton, {
          t,
          stage: 'verification',
          count: stageActivityCount(data, 'verification'),
          label: t('stage.execution'),
          onStageActivity: props.onStageActivity,
        }),
      }),
    ),
  )
}
