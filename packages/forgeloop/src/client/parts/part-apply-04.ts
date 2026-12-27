import { ReactRuntime, h } from './runtime'
import {
  businessPointRows,
  stageStatuses,
  stringList,
  verificationAnomaly,
  verificationScenarioRows,
} from './part-01'
import { Chip, formatMoment, shortSha } from './shared'
import { BulletList, Kv, Section } from './part-04'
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
  selectedPoint?: string
  onStageActivity: (stage: string) => void
  onSelectPoint: (pointId: string) => void
  onOpenTask: (taskId: string, view: string) => void
  onOpenQueue: () => void
}

function opsLabeled(t: Translator, prefix: string, value: unknown) {
  const key = `${prefix}${String(value)}`
  const text = t(key)
  return text === key ? String(value) : text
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
    { className: 'flb-ops-metric', 'data-tone': tone },
    h('span', { className: 'flb-ops-metric-value' }, `${String(value)}${unit}`),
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

function optionalTextDiv(className: string, text: string | null | undefined) {
  return text !== undefined && text !== '' ? h('div', { className }, text) : null
}

function opsSection(title: string, ...children: React.ReactNode[]) {
  return h(Section, { title }, ...children)
}

function opsMonitorHeadRow(
  t: Translator,
  tone: string,
  title: string,
  ...extra: React.ReactNode[]
) {
  return h(
    'div',
    { className: 'flb-ops-monitor-head' },
    h(Chip, { tone }, t('ops.monitor')),
    h('strong', null, title),
    ...extra,
  )
}

function opsStateChips(t: Translator, event: OpsEventView): React.ReactNode[] {
  const severityTone = OPS_SEVERITY_TONE[event.severity]
  const stateTone = OPS_STATE_TONE[event.state]
  return [
    h(Chip, { tone: severityTone ?? 'idle' }, t('ops.severity.' + event.severity)),
    h(Chip, { tone: stateTone ?? 'idle' }, opsLabeled(t, 'ops.state.', event.state)),
  ]
}

function opsMetricTone(value: number, errorAt: number, warnAt: number) {
  return value >= errorAt ? 'error' : value >= warnAt ? 'warn' : 'success'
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

function opsHead(t: Translator, filter: string, onFilter: (filter: string) => void) {
  return h(
    'div',
    { className: 'flb-ops-head' },
    h('h2', { className: 'flb-hier-title' }, t('ops.title')),
    h('div', { className: 'flb-wb-sub' }, t('ops.subtitle')),
    h(
      'div',
      { className: 'flb-toolbar' },
      ['all', 'active'].map((key: string) =>
        h(
          'button',
          {
            type: 'button',
            key,
            className: 'flb-filter',
            'aria-pressed': filter === key,
            onClick: () => {
              onFilter(key)
            },
          },
          t('ops.' + key),
        ),
      ),
    ),
  )
}

function opsStatsBar(t: Translator, stats: Record<string, number>) {
  return h(
    'div',
    { className: 'flb-ops-stats' },
    opsStat(t('ops.active'), stats['active'] ?? 0),
    opsStat(t('ops.awaiting'), stats['awaitingDecision'] ?? 0),
    opsStat(t('ops.recovered'), stats['recovered'] ?? 0),
    opsStat(t('ops.unresolved'), stats['unresolved'] ?? 0),
  )
}

function opsMonitorStatus(monitor: OpsMonitorView) {
  return monitor.status !== undefined && monitor.status !== '' ? monitor.status : 'idle'
}

function opsMonitorHead(
  t: Translator,
  monitor: OpsMonitorView,
  status: string,
  alerts?: { webhook?: boolean } | undefined,
) {
  return opsMonitorHeadRow(
    t,
    OPS_MONITOR_TONE[status] ?? 'idle',
    opsLabeled(t, 'ops.monitor.', status),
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
        alerts && alerts.webhook === true ? t('ops.alert.on') : t('ops.alert.off')
      }`,
    ),
  )
}

function opsMonitorMetrics(t: Translator, monitor: OpsMonitorView) {
  const host = monitor.host || {}
  const cpu = Number(host.cpuPercent) || 0
  const memory = Number(host.memoryUsedPercent) || 0
  const load = Number(host.load1) || 0
  const issues = monitor.issues ?? 0
  return h(
    'div',
    { className: 'flb-ops-monitor-metrics' },
    opsMetric(t('ops.monitor.cpuLabel'), cpu, '%', opsMetricTone(cpu, 85, 70)),
    opsMetric(t('ops.monitor.memoryLabel'), memory, '%', opsMetricTone(memory, 90, 75)),
    opsMetric(t('ops.monitor.loadLabel'), load.toFixed(1), '', load >= 4 ? 'warn' : 'success'),
    opsMetric(t('ops.monitor.issuesLabel'), issues, '', issues > 0 ? 'warn' : 'idle'),
  )
}

function opsMonitorSources(t: Translator, monitor: OpsMonitorView) {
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
    t('ops.monitor.providers', { ids: (monitor.providers || []).join(', ') || '—' }),
    ' · ',
    t('ops.monitor.heartbeat', { state: opsHeartbeatState(t, monitor.heartbeat) }),
  )
}

function opsMonitorBar(
  t: Translator,
  monitor: OpsMonitorView | null,
  alerts?: { webhook?: boolean } | undefined,
) {
  if (!monitor) return null
  if (monitor.enabled !== true) {
    return h(
      'div',
      { className: 'flb-ops-monitor', 'data-status': 'idle' },
      opsMonitorHeadRow(t, 'idle', t('ops.monitor.disabled')),
      h('div', { className: 'flb-ops-monitor-note' }, t('ops.monitor.disabledHint')),
    )
  }
  const status = opsMonitorStatus(monitor)
  return h(
    'div',
    { className: 'flb-ops-monitor', 'data-status': status },
    opsMonitorHead(t, monitor, status, alerts),
    opsMonitorMetrics(t, monitor),
    opsMonitorSources(t, monitor),
    optionalTextDiv('flb-ops-monitor-summary', monitor.summary),
    optionalTextDiv('flb-error', monitor.error),
  )
}

type OpsDetailBodyProps = {
  t: Translator
  event: OpsEventView
  detail: OpsDetailStateView | null
  busy: string | undefined
  disabled: boolean
  onAction: OpsActionHandler
}

function opsActionRow(props: OpsDetailBodyProps) {
  const t = props.t
  const event = props.event
  const detail = props.detail
  const disabled = props.disabled
  const onAction = props.onAction
  const action = (label: string, endpoint: string, extra: Record<string, unknown>) =>
    h(
      'button',
      {
        type: 'button',
        className: 'flb-card-action',
        key: endpoint + label,
        disabled,
        onClick: () => {
          onAction(event, endpoint, extra)
        },
      },
      label,
    )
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

function opsDetailHead(t: Translator, event: OpsEventView) {
  return h(
    'div',
    { className: 'flb-ops-detail-head' },
    ...opsStateChips(t, event),
    h('strong', null, event.title),
  )
}

function opsBulletSection(title: string, items: readonly string[]) {
  if (items.length === 0) return null
  return opsSection(title, h(BulletList, { items, empty: '—' }))
}

function opsProposedSection(t: Translator, diagnosis: OpsDiagnosisView | null) {
  if (!diagnosis) return null
  const proposed = diagnosis.proposedAction
  return opsSection(
    t('ops.proposed'),
    h(
      'div',
      null,
      proposed
        ? `${String(proposed.actionId)} ` + JSON.stringify(proposed.params || {})
        : t('ops.noAction'),
    ),
    h('div', { className: 'flb-muted' }, diagnosis.summary ?? ''),
  )
}

function opsDiagnosisSections(t: Translator, diagnosis: OpsDiagnosisView | null) {
  const hypotheses = (diagnosis?.hypotheses ?? []).map(
    (item: ItemView) => `${String(item.statement)}（${String(item.confidence)}）`,
  )
  return [
    opsProposedSection(t, diagnosis),
    opsBulletSection(t('ops.facts'), diagnosis?.facts ?? []),
    opsBulletSection(t('ops.hypotheses'), hypotheses),
  ]
}

function opsRecordSection(title: string, empty: string, rows: React.ReactNode[]) {
  return opsSection(title, rows.length === 0 ? h('div', { className: 'flb-muted' }, empty) : rows)
}

function opsRecord(key: string | number, children: React.ReactNode[]) {
  return h('div', { className: 'flb-ops-obs', key }, ...children)
}

function opsAttemptsSection(t: Translator, attempts: readonly OpsAttempt[]) {
  return opsRecordSection(
    t('ops.attempts'),
    t('ops.noAttempts'),
    attempts.map((attempt: OpsAttempt) =>
      opsRecord(attempt.actionId, [
        h('div', null, opsAttemptText(t, attempt)),
        h('div', { className: 'flb-ops-evidence' }, attempt.authorizationSource),
        optionalTextDiv('flb-ops-note', attempt.detail),
        optionalTextDiv('flb-ops-evidence', attempt.evidencePath),
      ]),
    ),
  )
}

function opsObservationsSection(t: Translator, observations: readonly ItemView[]) {
  return opsRecordSection(
    t('ops.observations'),
    '—',
    observations.map((item: ItemView) =>
      opsRecord(String(item.seq), [
        h(
          'div',
          null,
          `${formatMoment(item.at)} · ${String(opsLabeled(t, 'ops.obs.', item.kind))}`,
        ),
        h('div', null, String(item.summary)),
        optionalTextDiv('flb-ops-evidence', item.evidencePath),
      ]),
    ),
  )
}

function opsDetailBody(props: OpsDetailBodyProps) {
  const t = props.t
  const event = props.event
  const detail = props.detail
  const busy = props.busy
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
    opsDetailHead(t, event),
    ...opsDetailMetaRows(
      t,
      event,
      resourceLabel !== undefined && resourceLabel !== '' ? resourceLabel : event.resourceLabel,
    ),
    opsSection(
      t('ops.impact'),
      h(
        'div',
        null,
        event.impact !== undefined && event.impact !== '' ? event.impact : t('ops.noImpact'),
      ),
    ),
    ...opsDiagnosisSections(t, diagnosis),
    opsAttemptsSection(t, attempts),
    opsObservationsSection(t, observations),
    opsActionRow(props),
    optionalTextDiv('flb-ops-note', busy),
    event.humanInvolved === true
      ? h(
          'div',
          { className: 'flb-ops-note' },
          `${t('ops.humanNote')}：${String(value.event ? value.event.humanReason : '')}`,
        )
      : null,
  )
}

function opsEventCard(
  t: Translator,
  event: OpsEventView,
  selected: OpsEventView | null,
  onSelect: (eventId: string) => void,
) {
  const impactText =
    event.impact !== undefined && event.impact !== '' ? event.impact : (event.lastObservation ?? '')
  return h(
    'button',
    {
      type: 'button',
      key: event.eventId,
      className: 'flb-ops-card',
      'data-selected': String(selected && selected.eventId === event.eventId),
      onClick: () => {
        onSelect(event.eventId)
      },
    },
    h('div', { className: 'flb-ops-card-head' }, ...opsStateChips(t, event)),
    h('div', { className: 'flb-ops-card-title' }, event.title),
    h('div', { className: 'flb-ops-card-impact' }, impactText),
    h(
      'div',
      { className: 'flb-ops-card-meta' },
      `${String(event.resourceLabel)} · ${formatMoment(event.updatedAt)}`,
    ),
  )
}

export function OpsPane(props: OpsPaneProps) {
  const t = props.t
  const data = props.data
  if (!data) {
    const error = props.error
    const failed = error !== undefined && error !== ''
    return h(
      'main',
      { className: 'flb-main-pane' },
      h(
        'div',
        { className: failed ? 'flb-error' : 'flb-empty' },
        failed ? error : t('ops.loading'),
      ),
    )
  }
  const summary = data.summary || {}
  const stats = summary.stats || {}
  const events = data.events || []
  const visible = props.filter === 'active' ? opsActiveEvents(events) : events
  const selected = opsSelectedEvent(events, visible, props.selectedId)
  const detail = opsSelectedDetail(props.detail, selected)
  let area: React.ReactNode
  if (!selected) {
    area = h(
      'div',
      { className: 'flb-ops-empty' },
      h('div', { className: 'flb-ops-empty-title' }, t('ops.empty')),
      h('div', { className: 'flb-muted' }, t('ops.emptyHint')),
    )
  } else if (visible.length === 0) {
    area = h('div', { className: 'flb-empty' }, t('ops.noEvents'))
  } else {
    area = h(
      'div',
      { className: 'flb-ops-grid' },
      h(
        'div',
        { className: 'flb-ops-list' },
        visible.map((event: OpsEventView) => opsEventCard(t, event, selected, props.onSelect)),
      ),
      opsDetailBody({
        t,
        event: selected,
        detail,
        busy: opsBusyMessage(props.busy, selected),
        disabled: opsBusyDisabled(props.busy),
        onAction: props.onAction,
      }),
    )
  }
  return h(
    'main',
    { className: 'flb-main-pane' },
    opsHead(t, props.filter, props.onFilter),
    events.length > 0 ? opsStatsBar(t, stats) : null,
    opsMonitorBar(t, summary.monitor ?? null, summary.alerts),
    area,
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
    optionalTextDiv('flb-card-failure', run?.failureReason),
    h(
      'div',
      { className: 'flb-stage-task-actions' },
      stageLinkButton(t('stage.execution'), () => {
        props.onOpenTaskActivity(task.taskId)
      }),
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

function stageLinkButton(label: string, onClick: () => void) {
  return h('button', { type: 'button', className: 'flb-link-button', onClick }, label)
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

type StageColumnProps = {
  stage: string
  title: string
  status: { tone: string; label: string }
  body: React.ReactNode
  footer: React.ReactNode
}

function stageColumn(props: StageColumnProps) {
  const stage = props.stage
  return h(
    'section',
    { className: 'flb-stagecol', 'data-stage': stage, key: stage },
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

type StageActivityButtonProps = {
  t: Translator
  stage: string
  count: number
  label: string
  onStageActivity: (stage: string) => void
}

function stageActivityButton(props: StageActivityButtonProps) {
  if (props.count <= 0) return h('span', { className: 'flb-muted' }, props.t('stage.noActivity'))
  return stageLinkButton(props.label, () => {
    props.onStageActivity(props.stage)
  })
}

function stageDetailGate(t: Translator, detail: DetailStateView) {
  if (detail.phase === 'idle' || detail.phase === 'loading') {
    return h('div', { className: 'flb-muted' }, t('stage.loading'))
  }
  if (detail.phase === 'error') {
    return h('div', { className: 'flb-error-inline', role: 'alert' }, detail.error || t('wb.error'))
  }
  return null
}

function scenarioTone(status: string | undefined) {
  if (status === 'pass') return 'success'
  if (status === 'fail') return 'error'
  return 'idle'
}

function stageVerificationCandidate(t: Translator, verification: VerificationView | null) {
  if (!verification) return h('div', { className: 'flb-muted' }, t('stage.verification.empty'))
  return h(
    'div',
    { className: 'flb-stage-candidate' },
    h(
      'span',
      { className: 'flb-muted' },
      t('stage.verification.candidate', {
        sha: shortSha(verification.candidateSha256 ?? ''),
      }),
    ),
    verification.verifiedAt !== undefined && verification.verifiedAt !== ''
      ? h('span', { className: 'flb-muted' }, formatMoment(verification.verifiedAt))
      : null,
  )
}

function stageVerificationSummary(verification: VerificationView | null) {
  return verification && verification.summary !== undefined && verification.summary !== ''
    ? h('p', { className: 'flb-text' }, verification.summary)
    : null
}

function stageVerificationBlocking(verification: VerificationView | null) {
  return verification && verification.blocking && verification.blocking.length > 0
    ? h('div', { className: 'flb-banner', 'data-tone': 'error' }, verification.blocking[0])
    : null
}

function stageVerificationAnomaly(t: Translator, anomaly: ReturnType<typeof verificationAnomaly>) {
  if (!anomaly) return null
  const firstBlocking = anomaly.blocking[0]
  return h(
    'div',
    { className: 'flb-stage-anomaly' },
    h('div', { className: 'flb-label' }, t('stage.verification.anomaly')),
    h(
      'div',
      null,
      firstBlocking !== undefined && firstBlocking !== ''
        ? firstBlocking
        : anomaly.failureKind !== ''
          ? anomaly.failureKind
          : t('wb.error'),
    ),
  )
}

function StageVerificationBody(props: {
  t: Translator
  detail: DetailStateView
  verification: VerificationView | null
  anomaly: ReturnType<typeof verificationAnomaly>
  scenarios: readonly StageScenarioRow[]
}) {
  const [allScenarios, setAllScenarios] = ReactRuntime.useState(false)
  const t = props.t
  const gate = stageDetailGate(t, props.detail)
  if (gate) return gate
  const verification = props.verification
  const anomaly = props.anomaly
  const scenarios = props.scenarios
  const shownScenarios = scenarios.slice(0, allScenarios ? scenarios.length : 5)
  return h(
    'div',
    { className: 'flb-stage-list' },
    stageVerificationCandidate(t, verification),
    stageVerificationSummary(verification),
    stageVerificationBlocking(verification),
    stageVerificationAnomaly(t, anomaly),
    scenarios.length > 0
      ? h(
          'div',
          { className: 'flb-stage-scenarios' },
          h('div', { className: 'flb-label' }, t('stage.verification.scenarios')),
          ...shownScenarios.map((scenario: StageScenarioRow) =>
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
          scenarios.length > shownScenarios.length
            ? stageLinkButton(
                t('stage.verification.more', { count: scenarios.length - shownScenarios.length }),
                () => {
                  setAllScenarios(true)
                },
              )
            : null,
        )
      : null,
  )
}

function stageProductSection(
  t: Translator,
  points: ReturnType<typeof businessPointRows>,
  selected: string,
  onSelectPoint: (pointId: string) => void,
) {
  return h(
    'div',
    { className: 'flb-stage-list' },
    points.rows.length === 0 && points.unlinked.length === 0
      ? h('div', { className: 'flb-muted' }, t('stage.noPoints'))
      : null,
    ...stagePointRows(t, points.rows, selected, onSelectPoint),
    stageUnlinked(t, points.unlinked),
  )
}

function stageDevelopmentSection(
  props: StageBoardProps,
  tasks: readonly StageTaskView[],
  selected: string,
  data: DetailDataView,
) {
  const t = props.t
  if (tasks.length === 0) {
    return h('div', { className: 'flb-muted' }, t('wb.noExecutionHint'))
  }
  const progress = data.progress || { total: 0, delivered: 0 }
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
        selected
          ? stageLinkButton(t('stage.showAll'), () => {
              props.onSelectPoint('')
            })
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
        selected,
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

/**
 * 按需求：产品、研发、验证三列在同一屏对齐事实与阶段入口。
 * 选中业务要点时突出声明覆盖它的任务，其他行保留并提供“显示全部”。
 */
export function StageBoard(props: StageBoardProps) {
  const t = props.t
  const requirement = props.requirement
  if (!requirement) return h('div', { className: 'flb-empty' }, t('page.empty'))
  const detail = props.detail
  const data = detail.data || {}
  const verificationHistory = stageActivityCount(data, 'verification')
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
  const detailGate = stageDetailGate(t, detail)
  const narrowStages: readonly (readonly [string, string, { tone: string; label: string }])[] = [
    ['product', t('stage.product'), statuses.product],
    ['development', t('stage.development'), statuses.development],
    ['verification', t('stage.verification'), statuses.verification],
  ]
  const productBody = detailGate ?? stageProductSection(t, points, selected, props.onSelectPoint)
  const devBody = stageDevelopmentSection(props, tasks, selected, data)
  return h(
    'div',
    { className: 'flb-stageboard-wrap' },
    h(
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
              stageJump(stage)
            },
          },
          h('span', { className: 'flb-narrow-stage-label' }, label),
          h(Chip, { tone: status.tone }, status.label),
        ),
      ),
    ),
    h(
      'div',
      { className: 'flb-stageboard' },
      stageColumn({
        stage: 'product',
        title: t('stage.product'),
        status: statuses.product,
        body: productBody,
        footer: stageActivityButton({
          t,
          stage: 'product',
          count: stageActivityCount(data, 'product'),
          label: t('stage.execution'),
          onStageActivity: props.onStageActivity,
        }),
      }),
      stageColumn({
        stage: 'development',
        title: t('stage.development'),
        status: statuses.development,
        body: devBody,
        footer:
          props.issues.length === 0
            ? null
            : stageLinkButton(t('stage.issues', { count: props.issues.length }), () => {
                props.onOpenQueue()
              }),
      }),
      stageColumn({
        stage: 'verification',
        title: t('stage.verification'),
        status: statuses.verification,
        body: h(StageVerificationBody, {
          t,
          detail,
          verification,
          anomaly,
          scenarios,
        }),
        footer: stageActivityButton({
          t,
          stage: 'verification',
          count: verificationHistory,
          label: t('stage.verification.history', { count: verificationHistory }),
          onStageActivity: props.onStageActivity,
        }),
      }),
    ),
  )
}
