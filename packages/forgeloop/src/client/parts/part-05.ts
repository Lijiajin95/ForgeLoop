import { h } from './runtime'
import { searchScopeText } from './part-01'
import { Chip, resolveTone } from './shared'
import { ISSUE_TONES, TASK_TONES, formatTime } from './part-03'
import { BulletList, heartbeatStale } from './part-04'
export function Overview(props: {
  t: Translator
  board: BoardView
  tasks: readonly TaskView[]
  issues: readonly IssueView[]
  onOpenTask: (task: TaskView) => void
  onOpenIssue: (issue: IssueView) => void
  onNavigate: (view: string) => void
}) {
  const t = props.t
  const { board, tasks, issues } = props
  const requirements = board.requirements
  const running = tasks.filter(
    (task: TaskView) => task.state === 'running' || task.state === 'awaiting_input',
  )
  const attention = issues.slice(0, 4)
  const autonomy = board.autonomy || {
    requirements: { involvementRate: null, autonomousSuccessRate: null },
    ops: { involvementRate: null, autonomousSuccessRate: null },
  }
  const autonomyCells: readonly (readonly [string, RateView | null])[] = [
    ['overview.autonomy.devInvolvement', autonomy.requirements.involvementRate],
    ['overview.autonomy.devSuccess', autonomy.requirements.autonomousSuccessRate],
    ['overview.autonomy.opsInvolvement', autonomy.ops.involvementRate],
    ['overview.autonomy.opsSuccess', autonomy.ops.autonomousSuccessRate],
  ]
  const counts = {
    approvals: issues.filter((issue: IssueView) => issue.kind === 'approval').length,
    failures: issues.filter((issue: IssueView) => issue.kind === 'failure_round').length,
    requestFailures: issues.filter((issue: IssueView) => issue.kind === 'request').length,
    clarifications: issues.filter((issue: IssueView) => issue.kind === 'clarification').length,
    running: running.length,
  }
  const next = []
  if (counts.approvals > 0)
    next.push({
      key: 'approvals',
      text: t('overview.next.approvals', { count: counts.approvals }),
      view: 'requirements',
    })
  if (counts.failures > 0)
    next.push({
      key: 'failures',
      text: t('overview.next.failures', { count: counts.failures }),
      view: 'tasks',
    })
  if (counts.requestFailures > 0)
    next.push({
      key: 'requestFailures',
      text: t('overview.next.requestFailures', { count: counts.requestFailures }),
      view: 'issues',
    })
  if (counts.clarifications > 0)
    next.push({
      key: 'clarifications',
      text: t('overview.next.clarifications', { count: counts.clarifications }),
      view: 'requirements',
    })
  if (counts.running > 0)
    next.push({
      key: 'running',
      text: t('overview.next.running', { count: counts.running }),
      view: 'tasks',
    })
  if (next.length === 0) {
    next.push({
      key: 'none',
      text: requirements.length === 0 ? t('overview.next.submit') : t('overview.next.none'),
      view: requirements.length === 0 ? 'requirements' : 'tasks',
    })
  }
  return h(
    'div',
    { className: 'flb-overview' },
    h(
      'div',
      { className: 'flb-stat-grid' },
      h(
        'div',
        { className: 'flb-stat' },
        h('span', { className: 'flb-stat-value' }, String(board.summary.requirements)),
        h('span', { className: 'flb-stat-label' }, t('overview.stat.requirements')),
      ),
      h(
        'div',
        { className: 'flb-stat' },
        h('span', { className: 'flb-stat-value' }, String(board.summary.active)),
        h('span', { className: 'flb-stat-label' }, t('overview.stat.active')),
      ),
      h(
        'div',
        { className: 'flb-stat' },
        h('span', { className: 'flb-stat-value' }, String(board.summary.tasks)),
        h('span', { className: 'flb-stat-label' }, t('overview.stat.tasks')),
      ),
      h(
        'div',
        { className: 'flb-stat' },
        h('span', { className: 'flb-stat-value' }, String(board.summary.delivered)),
        h('span', { className: 'flb-stat-label' }, t('overview.stat.delivered')),
      ),
      h(
        'div',
        { className: 'flb-stat' },
        h('span', { className: 'flb-stat-value' }, String(board.summary.issues)),
        h('span', { className: 'flb-stat-label' }, t('overview.stat.issues')),
      ),
      h(
        'div',
        {
          className: 'flb-stat',
          'data-tone': board.summary.blocking > 0 ? 'error' : undefined,
        },
        h('span', { className: 'flb-stat-value' }, String(board.summary.blocking)),
        h('span', { className: 'flb-stat-label' }, t('overview.stat.blocking')),
      ),
    ),
    h(
      'section',
      { className: 'flb-panel' },
      h('div', { className: 'flb-panel-title' }, t('overview.autonomyTitle')),
      h(
        'div',
        { className: 'flb-autonomy-grid' },
        autonomyCells.map(([label, sample]) =>
          h(
            'div',
            { className: 'flb-autonomy-cell', key: label },
            h(
              'span',
              { className: 'flb-stat-value' },
              sample && sample.rate !== null
                ? `${String(Math.round(sample.rate * 100))}%`
                : t('overview.autonomy.noSample'),
            ),
            h('span', { className: 'flb-stat-label' }, t(label)),
            h(
              'span',
              { className: 'flb-card-meta' },
              sample
                ? t('overview.autonomy.sample', {
                    numerator: sample.numerator ?? 0,
                    denominator: sample.denominator ?? 0,
                  })
                : '',
            ),
          ),
        ),
      ),
      h('div', { className: 'flb-muted' }, t('overview.autonomyHint')),
    ),
    h(
      'div',
      { className: 'flb-overview-grid' },
      h(
        'section',
        { className: 'flb-panel' },
        h('div', { className: 'flb-panel-title' }, t('overview.runningTitle')),
        running.length === 0
          ? h('div', { className: 'flb-muted' }, t('overview.runningEmpty'))
          : running.map((task: TaskView) =>
              h(
                'div',
                { className: 'flb-list-item', key: `${task.reqId}:${task.taskId}` },
                h(
                  'div',
                  { className: 'flb-list-head' },
                  h(
                    Chip,
                    { tone: resolveTone(TASK_TONES[task.state], 'idle') },
                    t(`task.${task.state}`),
                  ),
                  h('span', { className: 'flb-detail-code' }, task.taskId),
                  h('span', { className: 'flb-card-meta' }, task.reqId),
                ),
                h('div', { className: 'flb-text' }, task.goal),
                h(
                  'div',
                  { className: 'flb-card-meta' },
                  t('task.lastActivity', {
                    time:
                      task.lastActivity !== undefined && task.lastActivity !== ''
                        ? formatTime(task.lastActivity)
                        : '—',
                  }),
                  heartbeatStale(task.lastActivity) ? ` · ${t('task.heartbeatStale')}` : '',
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'flb-link-button',
                    onClick: () => {
                      props.onOpenTask(task)
                    },
                  },
                  t('task.openDetail'),
                ),
              ),
            ),
        h('div', { className: 'flb-muted' }, t('overview.boundaryHeartbeat')),
      ),
      h(
        'section',
        { className: 'flb-panel' },
        h('div', { className: 'flb-panel-title' }, t('overview.attentionTitle')),
        attention.length === 0
          ? h('div', { className: 'flb-muted' }, t('overview.attentionEmpty'))
          : attention.map((issue: IssueView) =>
              h(
                'div',
                { className: 'flb-list-item', key: issue.issueId },
                h(
                  'div',
                  { className: 'flb-list-head' },
                  h(
                    Chip,
                    { tone: resolveTone(ISSUE_TONES[issue.severity], 'warn') },
                    t(`issue.severity.${issue.severity}`),
                  ),
                  h(Chip, { tone: 'idle' }, t(`issue.${String(issue.kind)}`)),
                  h('span', { className: 'flb-card-meta' }, issue.reqId),
                ),
                h('div', { className: 'flb-text' }, issue.title),
                issue.detail !== undefined && issue.detail !== ''
                  ? h('div', { className: 'flb-muted' }, issue.detail)
                  : null,
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'flb-link-button',
                    onClick: () => {
                      props.onOpenIssue(issue)
                    },
                  },
                  issue.taskId !== undefined && issue.taskId !== ''
                    ? t('issue.openTask')
                    : t('issue.openRequirement'),
                ),
              ),
            ),
        issues.length > attention.length
          ? h(
              'button',
              {
                type: 'button',
                className: 'flb-link-button',
                onClick: () => {
                  props.onNavigate('issues')
                },
              },
              t('overview.attentionMore', { count: issues.length }),
            )
          : null,
      ),
      h(
        'section',
        { className: 'flb-panel' },
        h('div', { className: 'flb-panel-title' }, t('overview.nextTitle')),
        next.map((item) =>
          h(
            'button',
            {
              type: 'button',
              className: 'flb-next-item',
              key: item.key,
              onClick: () => {
                props.onNavigate(item.view)
              },
            },
            item.text,
          ),
        ),
      ),
      h(
        'section',
        { className: 'flb-panel' },
        h('div', { className: 'flb-panel-title' }, t('overview.featuresTitle')),
        h(BulletList, {
          items: [
            t('overview.feature.nav'),
            t('overview.feature.search'),
            t('overview.feature.detail'),
            t('overview.feature.debug'),
            t('overview.feature.actions'),
          ],
        }),
        h('div', { className: 'flb-muted' }, t('overview.boundarySource')),
        h('div', { className: 'flb-muted' }, t('overview.boundaryStop')),
        h('div', { className: 'flb-muted' }, t('overview.boundaryAccept')),
        h('div', { className: 'flb-muted' }, t('overview.boundaryClarification')),
        h('div', { className: 'flb-muted' }, t('overview.boundaryGrant')),
        h('div', { className: 'flb-muted' }, searchScopeText(t)),
      ),
    ),
  )
}
export const BOARD_CSS = `
.flb-root{box-sizing:border-box;min-height:100%;display:flex;flex-direction:column;overflow:visible;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:inherit;font-size:13px;line-height:20px}
.flb-head{position:sticky;top:0;z-index:3;display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:12px 16px 0;border-bottom:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base)}
.flb-head-main{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;min-width:0}
.flb-title{font-size:15px;font-weight:600}
.flb-sub{font-size:11px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.flb-head-tools{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-left:auto}
.flb-search{position:relative;display:flex;align-items:center;min-width:220px;max-width:360px;flex:1}
.flb-search input{box-sizing:border-box;width:100%;height:28px;padding:0 26px 0 26px;border:.5px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px}
.flb-search input:focus{outline:1px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.flb-search-icon{position:absolute;left:8px;color:var(--dsw-alias-label-secondary);font-size:14px;pointer-events:none}
.flb-search-clear{position:absolute;right:4px;border:0;background:transparent;color:var(--dsw-alias-label-secondary);font-size:16px;cursor:pointer;padding:2px 5px;line-height:16px}
.flb-refresh{box-sizing:border-box;height:28px;padding:0 10px;border-radius:6px;border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer;white-space:nowrap}
.flb-refresh:hover{background:var(--dsw-alias-bg-layer-2)}
.flb-refresh:disabled{opacity:.6;cursor:default}
.flb-tabs{display:flex;align-items:stretch;gap:2px;width:100%;overflow-x:auto;margin-top:2px}
.flb-tab{display:inline-flex;align-items:center;gap:6px;border:0;border-bottom:2px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;padding:7px 10px;cursor:pointer;white-space:nowrap}
.flb-tab:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1)}
.flb-tab[aria-current=page]{color:var(--dsw-alias-brand-primary);border-bottom-color:var(--dsw-alias-brand-primary);font-weight:600}
.flb-tab-count{font-size:10px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2);border-radius:999px;padding:0 6px;line-height:15px}
.flb-search-meta{width:100%;padding:6px 0 8px;font-size:11px;color:var(--dsw-alias-label-secondary);display:flex;gap:8px;flex-wrap:wrap;align-items:baseline}
.flb-body{box-sizing:border-box;flex:1;min-height:0;overflow:visible;padding:12px 16px 0}
.flb-toolbar{display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-bottom:10px}
.flb-filter{border:.5px solid var(--dsw-alias-border-l1);border-radius:999px;padding:1px 9px;font:inherit;font-size:11px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1);cursor:pointer}
.flb-filter[aria-pressed=true]{color:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2)}
.flb-col-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:10px;align-items:start}
.flb-card{box-sizing:border-box;display:flex;flex-direction:column;gap:5px;padding:9px 11px;border:.5px solid var(--dsw-alias-border-l1);border-radius:7px;background:var(--dsw-alias-bg-layer-1);min-width:0}
.flb-card[data-open=true]{border-color:var(--dsw-alias-brand-primary);grid-column:1/-1}
.flb-card[data-severity=blocking]{border-color:var(--dsw-alias-state-error-primary)}
.flb-card-head{display:flex;align-items:center;flex-wrap:wrap;gap:6px}
.flb-card-toggle{width:100%;padding:0;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;border-radius:4px}
.flb-card-toggle:hover{background:var(--dsw-alias-bg-layer-2)}
.flb-card-toggle:focus-visible{outline:1px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.flb-card-title{color:var(--dsw-alias-label-primary);font-size:13px;line-height:19px;overflow-wrap:anywhere}
.flb-card-meta{display:flex;flex-wrap:wrap;gap:6px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.flb-card-actions{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:4px}
.flb-card-action{padding:2px 8px;border:.5px solid var(--dsw-alias-state-business-primary);border-radius:5px;background:transparent;color:var(--dsw-alias-state-business-primary);font-size:11px;cursor:pointer}
.flb-card-action[data-tone=danger]{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.flb-card-action:disabled{opacity:.5;cursor:default}
.flb-card-action-message{margin-top:3px;font-size:11px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.flb-card-failure{margin-top:2px;font-size:11px;line-height:16px;color:var(--dsw-alias-state-error-primary);overflow-wrap:anywhere}
.flb-card-advice{margin-top:2px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.flb-link-button,.flb-project-link{border:0;background:transparent;color:var(--dsw-alias-brand-primary);font:inherit;font-size:11px;cursor:pointer;padding:2px 0;text-align:left}
.flb-link-button:hover,.flb-project-link:hover{text-decoration:underline}
.flb-muted{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.flb-empty{padding:10px 12px;border:.5px dashed var(--dsw-alias-border-l1);border-radius:7px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.flb-empty-large{display:flex;flex-direction:column;gap:8px;align-items:flex-start;padding:22px;margin-top:12px}
.flb-error{margin-bottom:12px;padding:8px 10px;border:.5px solid var(--dsw-alias-state-error-primary);border-radius:6px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-state-error-primary);font-size:12px;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.flb-error-inline{padding:6px 8px;border-radius:4px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-state-error-primary);font-size:12px}
.flb-overview{display:flex;flex-direction:column;gap:12px}
.flb-stat-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(105px,1fr));gap:8px}
.flb-stat{display:flex;flex-direction:column;gap:2px;padding:9px 11px;border:.5px solid var(--dsw-alias-border-l1);border-radius:7px;background:var(--dsw-alias-bg-layer-1)}
.flb-stat[data-tone=error]{border-color:var(--dsw-alias-state-error-primary)}
.flb-stat-value{font-size:19px;font-weight:600;line-height:24px}
.flb-stat-label{font-size:11px;color:var(--dsw-alias-label-secondary)}
.flb-autonomy-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;margin-bottom:8px}
.flb-autonomy-cell{display:flex;flex-direction:column;gap:2px;padding:9px 11px;border:.5px solid var(--dsw-alias-border-l1);border-radius:7px;background:var(--dsw-alias-bg-layer-2)}
.flb-overview-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;align-items:start}
.flb-panel{border:.5px solid var(--dsw-alias-border-l1);border-radius:7px;background:var(--dsw-alias-bg-layer-1);padding:10px;min-width:0}
.flb-panel-title{font-size:12px;font-weight:600;margin-bottom:7px}
.flb-list-item{padding:7px 0;border-top:.5px solid var(--dsw-alias-border-l1);display:flex;flex-direction:column;gap:4px}
.flb-list-item:first-of-type{border-top:0;padding-top:0}
.flb-list-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.flb-next-item{display:block;width:100%;text-align:left;border:.5px solid var(--dsw-alias-border-l1);border-radius:6px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:17px;padding:7px 9px;margin-top:6px;cursor:pointer}
.flb-next-item:hover{border-color:var(--dsw-alias-brand-primary)}
.flb-chip{display:inline-flex;align-items:center;height:18px;padding:0 6px;border-radius:4px;border:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.flb-chip[data-tone=success]{color:var(--dsw-alias-state-success-primary)}
.flb-chip[data-tone=error]{color:var(--dsw-alias-state-error-primary)}
.flb-chip[data-tone=warn]{color:var(--dsw-alias-state-warn-primary)}
.flb-chip[data-tone=brand]{color:var(--dsw-alias-brand-primary)}
.flb-progress{height:3px;border-radius:2px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}
.flb-progress>span{display:block;height:100%;background:var(--dsw-alias-state-success-primary)}
.flb-detail{margin-top:8px;padding-top:10px;border-top:.5px solid var(--dsw-alias-border-l1);display:flex;flex-direction:column;gap:12px}
.flb-section{display:flex;flex-direction:column;gap:5px;min-width:0}
.flb-section-title{font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary);text-transform:uppercase;letter-spacing:.04em}
.flb-subsection{display:flex;flex-direction:column;gap:4px;padding:7px 0;border-top:.5px dashed var(--dsw-alias-border-l1)}
.flb-label{font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary);margin-top:4px}
.flb-text{font-size:12px;line-height:18px;overflow-wrap:anywhere}
.flb-text-block{margin:0;max-height:220px;overflow:auto;white-space:pre-wrap;word-break:break-word;font:11px ui-monospace,SFMono-Regular,Menlo,monospace;line-height:17px;background:var(--dsw-alias-bg-layer-2);padding:7px 8px;border-radius:5px}
.flb-bullets{margin:0;padding-left:18px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
.flb-bullets li{margin:1px 0}
.flb-kv{display:grid;grid-template-columns:88px minmax(0,1fr);gap:7px;font-size:12px;line-height:18px}
.flb-kv-label{color:var(--dsw-alias-label-secondary)}
.flb-kv-value{overflow-wrap:anywhere}
.flb-evidence{border-left:2px solid var(--dsw-alias-border-l2);padding:2px 0 2px 8px;display:flex;flex-direction:column;gap:2px}
.flb-version{border-top:.5px dashed var(--dsw-alias-border-l1);padding-top:6px;margin-top:6px}
.flb-details{margin-top:5px}
.flb-details summary{cursor:pointer;font-size:11px;color:var(--dsw-alias-brand-primary);padding:3px 0}
.flb-plan-task{border:.5px solid var(--dsw-alias-border-l1);border-radius:6px;padding:7px 8px;margin-top:6px;display:flex;flex-direction:column;gap:3px}
.flb-plan-task-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.flb-block-warn{border-left:2px solid var(--dsw-alias-state-warning-primary);padding-left:8px}
.flb-banner{padding:8px 10px;border:.5px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-1);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.flb-banner[data-tone=warn]{border-color:var(--dsw-alias-state-warning-primary);color:var(--dsw-alias-state-warning-primary)}
.flb-banner[data-tone=error]{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.flb-task-meta{display:flex;flex-direction:column;gap:4px}
.flb-task-overlay{position:fixed;top:0;right:0;bottom:160px;left:0;z-index:200;background:rgba(0,0,0,.28);display:flex;justify-content:flex-end}
.flb-task-panel{width:min(820px,94vw);height:100%;overflow:auto;background:var(--dsw-alias-bg-layer-1);border-left:.5px solid var(--dsw-alias-border-l2);padding:14px;box-sizing:border-box}
.flb-task-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;position:sticky;top:0;background:var(--dsw-alias-bg-layer-1);padding-bottom:8px;z-index:1}
.flb-task-title{font-size:14px;font-weight:600}
.flb-task-close{border:.5px solid var(--dsw-alias-border-l2);border-radius:5px;background:transparent;color:var(--dsw-alias-label-secondary);padding:2px 8px;cursor:pointer}
.flb-task-section{margin-top:12px;display:flex;flex-direction:column;gap:5px}
.flb-task-label{font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary);text-transform:uppercase;letter-spacing:.04em;margin-bottom:2px}
.flb-task-text{font-size:12px;line-height:18px;overflow-wrap:anywhere}
.flb-task-advice{margin:0;padding-left:18px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary)}
.flb-task-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:14px;padding-top:10px;border-top:.5px solid var(--dsw-alias-border-l1)}
.flb-task-activity{display:flex;flex-direction:column;gap:5px}
.flb-task-activity-item{border-left:2px solid var(--dsw-alias-border-l2);padding:2px 0 2px 8px;font-size:11px;line-height:16px}
.flb-task-activity-time{color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10px}
.flb-task-log{margin:0;max-height:280px;overflow:auto;white-space:pre-wrap;word-break:break-word;font:10px ui-monospace,SFMono-Regular,Menlo,monospace;background:var(--dsw-alias-bg-layer-2);padding:6px;border-radius:4px}
.flb-footer{margin-top:16px;font-size:11px;color:var(--dsw-alias-label-secondary);display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px}
.flb-build{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap}
.flb-bottom-spacer{height:24px;flex:none}
.flb-workbench[data-full=true]{grid-template-columns:minmax(0,1fr)}
.flb-workbench[data-full=true] .flb-main-pane{display:none}
.flb-workbench[data-full=true] .flb-side{grid-column:1/-1;max-height:none}
.flb-workbench{display:grid;grid-template-columns:minmax(0,1fr) minmax(340px,440px);gap:10px;align-items:start;margin-top:10px;min-width:0}
.flb-main-pane,.flb-side{box-sizing:border-box;border:.5px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);min-width:0;max-height:calc(100vh - 420px);overflow:auto}
.flb-main-pane{padding:12px}
.flb-side{padding:10px}
.flb-wb-title{font-size:12px;font-weight:600}
.flb-wb-sub{font-size:11px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.flb-wb-toolbar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:8px 0}
.flb-wb-spacer{flex:1}
/* 需求树已由需求选择器替代；节点样式随组件移除。 */
.flb-hier-head{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;flex-wrap:wrap}
.flb-hier-title{font-size:15px;font-weight:600;line-height:22px;overflow-wrap:anywhere;margin:2px 0}
.flb-hier-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.flb-hier-progress{margin:8px 0 3px}
.flb-hier-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:6px}
.flb-hier-tabs{display:flex;gap:4px;overflow-x:auto;border-bottom:.5px solid var(--dsw-alias-border-l1);margin:8px 0 9px}
.flb-hier-tab{border:0;border-bottom:2px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;padding:5px 7px;cursor:pointer;white-space:nowrap}
.flb-hier-tab[aria-selected=true]{color:var(--dsw-alias-brand-primary);border-bottom-color:var(--dsw-alias-brand-primary);font-weight:600}
.flb-hier-card{box-sizing:border-box;border:.5px solid var(--dsw-alias-border-l1);border-radius:7px;background:var(--dsw-alias-bg-base);padding:8px 9px;margin-top:7px;min-width:0}
.flb-hier-card[data-selected=true]{border-color:var(--dsw-alias-brand-primary);box-shadow:inset 2px 0 0 var(--dsw-alias-brand-primary)}
.flb-hier-card-head{display:flex;align-items:center;gap:5px;flex-wrap:wrap}
.flb-hier-card-title{border:0;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:17px;text-align:left;padding:2px 0;cursor:pointer;overflow-wrap:anywhere}
.flb-hier-card-title:hover{color:var(--dsw-alias-brand-primary)}
.flb-hier-card-meta{display:flex;align-items:center;gap:5px;flex-wrap:wrap;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);margin-top:3px}
.flb-hier-card-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:5px}
.flb-hier-issue{margin-top:5px;display:flex;align-items:flex-start;gap:4px;font-size:11px;line-height:16px;color:var(--dsw-alias-state-error-primary);overflow-wrap:anywhere}
.flb-side-head{display:flex;align-items:flex-start;justify-content:space-between;gap:6px;position:sticky;top:0;z-index:2;background:var(--dsw-alias-bg-layer-1);padding-bottom:6px}
.flb-side-close{border:.5px solid var(--dsw-alias-border-l2);border-radius:5px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;padding:2px 6px;cursor:pointer}
.flb-side-tabs{display:flex;gap:2px;overflow-x:auto;border-bottom:.5px solid var(--dsw-alias-border-l1);margin-bottom:7px}
.flb-side-tab{border:0;border-bottom:2px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;padding:5px;cursor:pointer;white-space:nowrap}
.flb-side-tab[aria-selected=true]{color:var(--dsw-alias-brand-primary);border-bottom-color:var(--dsw-alias-brand-primary);font-weight:600}
.flb-breadcrumb{display:flex;align-items:center;gap:3px;flex-wrap:wrap;font-size:10px;color:var(--dsw-alias-label-secondary);margin-bottom:3px}
.flb-breadcrumb button{border:0;background:transparent;color:var(--dsw-alias-brand-primary);font:inherit;font-size:10px;padding:0;cursor:pointer;overflow-wrap:anywhere}
.flb-relations{display:flex;flex-direction:column;gap:5px}
.flb-rel-node{display:block;width:100%;border:.5px solid var(--dsw-alias-border-l1);border-radius:6px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;text-align:left;padding:6px 7px;cursor:pointer;min-width:0}
.flb-rel-node[data-current=true]{border-color:var(--dsw-alias-brand-primary)}
.flb-rel-node:hover{border-color:var(--dsw-alias-brand-primary)}
.flb-rel-edge{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);gap:4px;align-items:stretch;margin:3px 0}
.flb-rel-arrow{align-self:center;color:var(--dsw-alias-label-secondary);font-size:14px}
.flb-rel-label{font-size:10px;color:var(--dsw-alias-label-secondary);margin:6px 0 2px}
.flb-exec{display:flex;flex-direction:column;gap:7px}
.flb-exec-toolbar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:6px 0;border-bottom:.5px solid var(--dsw-alias-border-l1)}
.flb-exec-identity{display:flex;flex-direction:column;gap:2px;font-size:10px;line-height:15px}
.flb-exec-identity .flb-kv{font-size:10px;line-height:15px}
.flb-exec-identity .flb-kv-value{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere}
.flb-exec-attempt{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:5px 0}
.flb-exec-attempt select{box-sizing:border-box;max-width:100%;height:26px;border:.5px solid var(--dsw-alias-border-l2);border-radius:5px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:11px;padding:0 5px}
.flb-exec-stages{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px}
.flb-exec-stage{border:.5px solid var(--dsw-alias-border-l1);border-radius:6px;padding:6px;background:var(--dsw-alias-bg-base);min-width:0}
.flb-exec-stage-title{font-size:10px;font-weight:600;color:var(--dsw-alias-label-secondary);text-transform:uppercase;letter-spacing:.03em}
.flb-exec-stage-text{font-size:11px;line-height:16px;margin-top:2px;overflow-wrap:anywhere}
.flb-exec-timeline{display:flex;flex-direction:column;gap:5px;max-height:520px;overflow:auto;padding-right:2px}
.flb-exec-event{border-left:2px solid var(--dsw-alias-border-l2);padding:4px 0 4px 7px;min-width:0}
.flb-exec-event[data-kind=tool]{border-left-color:var(--dsw-alias-brand-primary)}
.flb-exec-event[data-kind=phase]{border-left-style:dashed}
.flb-exec-event-head{display:flex;align-items:baseline;justify-content:space-between;gap:6px;flex-wrap:wrap}
.flb-exec-event-title{font-size:11px;font-weight:600}
.flb-exec-event-time{font-size:10px;color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.flb-exec-event-text{margin:3px 0 0;font-size:11px;line-height:17px;white-space:pre-wrap;overflow-wrap:anywhere;max-height:180px;overflow:auto}
.flb-exec-event details{margin-top:3px}
.flb-exec-event summary{cursor:pointer;font-size:10px;color:var(--dsw-alias-brand-primary);padding:2px 0}
.flb-exec-pre{margin:3px 0 0;max-height:220px;overflow:auto;white-space:pre-wrap;word-break:break-word;font:10px ui-monospace,SFMono-Regular,Menlo,monospace;line-height:15px;background:var(--dsw-alias-bg-layer-2);padding:5px;border-radius:4px}
.flb-exec-tool-status{font-size:10px;color:var(--dsw-alias-label-secondary)}
.flb-exec-tool-status[data-error=true]{color:var(--dsw-alias-state-error-primary)}
.flb-exec-notice{padding:5px 7px;border:.5px solid var(--dsw-alias-state-warning-primary);border-radius:5px;background:var(--dsw-alias-bg-layer-2);font-size:11px;color:var(--dsw-alias-state-warning-primary)}
.flb-exec-empty{padding:8px;border:.5px dashed var(--dsw-alias-border-l1);border-radius:6px;font-size:11px;color:var(--dsw-alias-label-secondary)}
.flb-exec-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.flb-copy{border:0;background:transparent;color:var(--dsw-alias-brand-primary);font:inherit;font-size:10px;cursor:pointer;padding:1px 0}
.flb-copy:hover{text-decoration:underline}
.flb-side-empty{padding:14px 8px;font-size:11px;color:var(--dsw-alias-label-secondary)}
.flb-mobile-back{display:none}
.flb-hidden{display:none!important}
@media (max-width:1180px){.flb-workbench{grid-template-columns:minmax(0,1fr)}.flb-side{grid-column:1/-1;max-height:none}}
@media (max-width:820px){
.flb-workbench{display:block}
.flb-main-pane,.flb-side{max-height:none;margin-bottom:8px}
.flb-mobile-back{display:inline-block}
.flb-rel-edge{grid-template-columns:minmax(0,1fr)}
.flb-rel-arrow{display:none}
.flb-exec-stages{grid-template-columns:minmax(0,1fr)}
.flb-exec-timeline{max-height:none}
.flb-head-tools{width:100%}
.flb-search{flex:1 1 140px;min-width:0}
.flb-head-tools label.flb-muted{flex:none;white-space:nowrap;font-size:10px}
.flb-side{scroll-margin-top:270px}
}
@media (max-width:900px){.flb-overview-grid{grid-template-columns:minmax(0,1fr)}}
@media (max-width:760px){
.flb-head{padding:10px 12px 0}
.flb-head-main{width:100%}
.flb-head-tools{width:100%;margin-left:0}
.flb-search{max-width:none}
.flb-body{box-sizing:border-box;padding:10px 12px 0}
.flb-col-grid{grid-template-columns:minmax(0,1fr)}
.flb-task-panel{width:100%;padding:12px}
.flb-stat-grid{grid-template-columns:repeat(3,minmax(0,1fr))}
.flb-kv{grid-template-columns:78px minmax(0,1fr)}
}
@media (max-width:480px){.flb-stat-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
`
export const OPS_CSS = `
.flb-ops-head{padding:2px 0 8px}
.flb-ops-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(104px,1fr));gap:8px;margin:6px 0 12px}
.flb-ops-stat{border:.5px solid var(--dsw-alias-border-l2);border-radius:8px;padding:8px 10px;background:var(--dsw-alias-bg-layer-1)}
.flb-ops-stat-value{font-size:18px;font-weight:600;line-height:22px}
.flb-ops-stat-label{font-size:11px;color:var(--dsw-alias-label-secondary)}
.flb-ops-monitor{border:.5px solid var(--dsw-alias-border-l2);border-radius:8px;padding:8px 10px;margin:0 0 12px;background:var(--dsw-alias-bg-layer-1)}
.flb-ops-monitor[data-status=critical],.flb-ops-monitor[data-status=error]{border-color:var(--dsw-alias-state-error-primary)}
.flb-ops-monitor[data-status=degraded]{border-color:var(--dsw-alias-state-warn-primary)}
.flb-ops-monitor-head{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.flb-ops-monitor-metrics{display:flex;flex-wrap:wrap;gap:6px 14px;margin-top:6px;font-size:12px;color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.flb-ops-monitor-summary{font-size:12px;margin-top:6px;overflow-wrap:anywhere}
.flb-ops-grid{display:grid;grid-template-columns:minmax(260px,360px) minmax(0,1fr);gap:12px;align-items:start}
.flb-ops-list{display:flex;flex-direction:column;gap:8px;max-height:70vh;overflow:auto;padding-right:2px}
.flb-ops-card{display:block;width:100%;text-align:left;border:.5px solid var(--dsw-alias-border-l2);border-radius:8px;padding:10px;background:var(--dsw-alias-bg-layer-1);cursor:pointer;font:inherit;color:inherit}
.flb-ops-card[data-selected=true]{border-color:var(--dsw-alias-state-info-primary);box-shadow:0 0 0 1px var(--dsw-alias-state-info-primary) inset}
.flb-ops-card-head{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:4px}
.flb-ops-card-title{font-weight:600;margin-bottom:2px;overflow-wrap:anywhere}
.flb-ops-card-impact{font-size:12px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.flb-ops-card-meta{font-size:11px;color:var(--dsw-alias-label-secondary);margin-top:4px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.flb-ops-detail-pane{border:.5px solid var(--dsw-alias-border-l2);border-radius:8px;padding:12px;background:var(--dsw-alias-bg-layer-1);min-width:0}
.flb-ops-detail-head{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:8px}
.flb-ops-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
.flb-ops-note{font-size:12px;color:var(--dsw-alias-label-secondary);margin-top:6px;overflow-wrap:anywhere}
.flb-ops-evidence{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.flb-ops-obs{border-top:.5px solid var(--dsw-alias-border-l1);padding:6px 0;font-size:12px}
.flb-ops-obs:first-of-type{border-top:none}
@media (max-width:820px){.flb-ops-grid{grid-template-columns:minmax(0,1fr)}.flb-ops-list{max-height:40vh}}
`
export const PRODUCT_CSS = `
.flb-product-pane{min-width:0}
.flb-product-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;padding:2px 0 10px}
.flb-product-head-text{min-width:0}
.flb-product-rebuild{display:flex;flex-direction:column;align-items:flex-end;gap:4px;flex-shrink:0}
.flb-product-rebuild-status{font-size:11px;color:var(--dsw-alias-label-secondary);max-width:320px;text-align:right;overflow-wrap:anywhere}
.flb-product-rebuild-process{margin-top:2px;font-size:11px;color:var(--dsw-alias-label-secondary);max-width:360px;text-align:right}
.flb-product-rebuild-process summary{cursor:pointer}
.flb-product-rebuild-batches{margin:4px 0 0;padding-left:16px;max-height:240px;overflow:auto;text-align:left}
.flb-product-rebuild-batches li{margin:2px 0;overflow-wrap:anywhere}
.flb-product-rebuild-batches li[data-status=failed]{color:var(--dsw-alias-state-error-primary)}
.flb-product-title{margin:0 0 4px;font-size:16px;font-weight:600}
.flb-product-list{display:flex;flex-direction:column;gap:8px}
.flb-product-card{border:.5px solid var(--dsw-alias-border-l2);border-radius:8px;padding:10px;background:var(--dsw-alias-bg-layer-1)}
.flb-product-card-head{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.flb-product-badge{font-size:11px;line-height:18px;border:.5px solid var(--dsw-alias-border-l2);border-radius:999px;padding:0 8px;color:var(--dsw-alias-label-secondary)}
.flb-product-badge[data-status=confirmed]{color:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-primary)}
.flb-product-badge[data-status=draft]{color:var(--dsw-alias-state-warn-primary);border-color:var(--dsw-alias-state-warn-primary)}
.flb-product-badge[data-status=superseded]{color:var(--dsw-alias-label-secondary);text-decoration:line-through}
.flb-product-id{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:var(--dsw-alias-label-secondary);margin-top:2px}
.flb-product-summary{margin-top:6px;font-size:13px;overflow-wrap:anywhere}
.flb-product-meta{font-size:11px;color:var(--dsw-alias-label-secondary);margin-top:3px;overflow-wrap:anywhere}
.flb-product-warnings{font-size:12px;color:var(--dsw-alias-state-warn-primary);margin:0 0 8px;overflow-wrap:anywhere}
.flb-product-error{color:var(--dsw-alias-state-error-primary);font-size:13px}
.flb-product-actions{display:flex;align-items:center;gap:8px;margin-top:8px}
.flb-product-body{margin-top:8px;border-top:.5px solid var(--dsw-alias-border-l1);padding-top:8px}
.flb-product-body-text{margin:6px 0 0;max-height:360px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;line-height:1.55;background:var(--dsw-alias-bg-layer-2);border:.5px solid var(--dsw-alias-border-l1);border-radius:6px;padding:8px}
/* 需求库：左侧主题目录 + 右侧单栏阅读列表；窗口先给正文，再给来源与时间。 */
.flb-library{display:grid;grid-template-columns:200px minmax(0,1fr);gap:16px;align-items:start}
.flb-library-topics{display:flex;flex-direction:column;gap:2px;padding-right:12px;border-right:.5px solid var(--dsw-alias-border-l1);min-width:0}
.flb-library-topics-title{font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary);text-transform:uppercase;letter-spacing:.04em;margin-bottom:4px}
.flb-library-topic{display:flex;align-items:center;justify-content:space-between;gap:6px;border:0;background:transparent;color:inherit;font:inherit;font-size:12px;text-align:left;padding:4px 6px;border-radius:5px;cursor:pointer;min-width:0}
.flb-library-topic:hover{background:var(--dsw-alias-bg-layer-2)}
.flb-library-topic[aria-pressed=true]{background:var(--dsw-alias-bg-layer-2);font-weight:600}
.flb-library-topic span{overflow-wrap:anywhere}
.flb-library-topic-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:2px}
.flb-library-topic-list .flb-library-topic{width:100%}
.flb-library-topic-children{margin:2px 0 4px 12px;padding-left:8px;border-left:.5px solid var(--dsw-alias-border-l1)}
.flb-library-topic-name{display:flex;align-items:flex-start;gap:4px;min-width:0}
.flb-library-topic-caret{flex:none;color:var(--dsw-alias-label-secondary)}
.flb-library-topic:focus-visible,.flb-library-topic-select:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.flb-library-topic-count{flex:none;font-size:10px;color:var(--dsw-alias-label-secondary)}
.flb-library-topic-select{display:none}
.flb-library-main{display:flex;flex-direction:column;gap:8px;min-width:0}
.flb-proposals{display:grid;gap:8px;min-width:0}
.flb-proposal{border-top:1px solid var(--dsw-alias-border-l1);padding:10px 0;min-width:0;overflow-wrap:anywhere}
.flb-proposal>summary{cursor:pointer;font-weight:550}
.flb-proposal-columns{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr));gap:12px;margin:10px 0}
.flb-proposal-columns>section{min-width:0}
.flb-library-toolbar{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.flb-library-search{flex:1 1 240px;min-width:0;max-width:none}
.flb-library-status{display:inline-flex;align-items:center;gap:6px;font-size:11px;color:var(--dsw-alias-label-secondary)}
.flb-library-status select,.flb-library-topic-select{box-sizing:border-box;height:26px;border:.5px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;padding:0 6px}
.flb-product-card-title{border:0;background:transparent;color:inherit;font:inherit;font-size:14px;font-weight:600;text-align:left;padding:0;cursor:pointer;overflow-wrap:anywhere}
.flb-product-card-title:hover{color:var(--dsw-alias-brand-primary)}
.flb-product-summary{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;max-width:46em;line-height:20px}
.flb-product-window{display:flex;flex-direction:column;gap:6px;max-width:44em}
.flb-product-window .flb-product-body-text{max-height:none}
.flb-md-body{white-space:normal;font-family:inherit;font-size:13px;line-height:1.6}
.flb-md-heading{margin:10px 0 4px;font-weight:600;font-size:14px}
.flb-md-text{margin:0 0 8px;overflow-wrap:anywhere}
.flb-md-list{margin:0 0 8px;padding-left:18px}
.flb-md-code{margin:6px 0;padding:8px;background:var(--dsw-alias-bg-layer-2);border-radius:6px;overflow:auto;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}
.flb-md-inline-code{padding:0 3px;background:var(--dsw-alias-bg-layer-2);border-radius:3px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}
.flb-md-table{border-collapse:collapse;margin:6px 0 10px;font-size:12px}
.flb-md-table th,.flb-md-table td{border:.5px solid var(--dsw-alias-border-l1);padding:3px 6px;text-align:left;vertical-align:top}
@media (max-width:819px){
.flb-library{display:block}
.flb-library-topics{display:block;border-right:0;padding-right:0;margin-bottom:8px}
.flb-library-topics-title,.flb-library-topic-list{display:none}
.flb-library-topic-select{display:block;width:100%;margin-bottom:8px}
.flb-library-search{flex:1 1 100%}
}
`
export const RELIABILITY_CSS = `
.flb-rel-pane{display:flex;flex-direction:column;gap:12px;max-height:none;overflow:visible}
.flb-rel-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px}
.flb-rel-head-title{font-size:15px;font-weight:600}
.flb-rel-meta{font-size:11px;color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere}
.flb-rel-window-range{font-size:11px;color:var(--dsw-alias-label-secondary)}
.flb-rel-window{display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap}
.flb-rel-window-label{font-size:11px;color:var(--dsw-alias-label-secondary);margin-right:2px}
.flb-rel-window button{border:.5px solid var(--dsw-alias-border-l1);border-radius:999px;padding:1px 9px;font:inherit;font-size:11px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1);cursor:pointer}
.flb-rel-window button[aria-pressed=true]{color:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2)}
.flb-rel-warnings{border:.5px solid var(--dsw-alias-state-warning-primary);border-radius:7px;padding:7px 10px;background:var(--dsw-alias-bg-layer-1);font-size:12px;color:var(--dsw-alias-state-warning-primary)}
.flb-rel-warnings ul{margin:3px 0 0;padding-left:18px}
.flb-rel-warnings li{overflow-wrap:anywhere}
.flb-rel-kpis{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:8px}
.flb-rel-kpi{border:.5px solid var(--dsw-alias-border-l1);border-radius:7px;padding:8px 10px;background:var(--dsw-alias-bg-layer-1);min-width:0}
.flb-rel-kpi[data-tone=error]{border-color:var(--dsw-alias-state-error-primary)}
.flb-rel-kpi[data-tone=warn]{border-color:var(--dsw-alias-state-warning-primary)}
.flb-rel-kpi-value{font-size:18px;font-weight:600;line-height:23px;overflow-wrap:anywhere}
.flb-rel-kpi-label{font-size:11px;color:var(--dsw-alias-label-secondary)}
.flb-rel-kpi-note{font-size:10px;line-height:15px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.flb-rel-section{border:.5px solid var(--dsw-alias-border-l1);border-radius:7px;background:var(--dsw-alias-bg-layer-1);padding:10px 11px;min-width:0}
.flb-rel-section-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px;margin-bottom:8px}
.flb-rel-section-title{font-size:12px;font-weight:600}
.flb-rel-section-meta{font-size:11px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.flb-rel-table{width:100%;border-collapse:collapse;font-size:11px;line-height:16px}
.flb-rel-table th{text-align:left;font-weight:600;color:var(--dsw-alias-label-secondary);border-bottom:.5px solid var(--dsw-alias-border-l2);padding:5px 6px;white-space:nowrap}
.flb-rel-table td{border-bottom:.5px solid var(--dsw-alias-border-l1);padding:5px 6px;vertical-align:top;overflow-wrap:anywhere}
.flb-rel-table tr:last-child td{border-bottom:0}
.flb-rel-table details summary{cursor:pointer;color:var(--dsw-alias-brand-primary);font-size:10px;white-space:nowrap}
.flb-rel-gate-detail{display:flex;flex-direction:column;gap:3px;margin-top:5px;max-width:420px}
.flb-rel-status{display:flex;flex-wrap:wrap;gap:4px;align-items:center}
.flb-rel-empty{padding:8px 10px;border:.5px dashed var(--dsw-alias-border-l1);border-radius:6px;font-size:11px;color:var(--dsw-alias-label-secondary)}
.flb-rel-error{border:.5px solid var(--dsw-alias-state-error-primary);border-radius:6px;padding:7px 9px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-state-error-primary);font-size:12px;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.flb-rel-bars{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px 14px}
.flb-rel-bar-row{display:flex;flex-direction:column;gap:3px;min-width:0}
.flb-rel-bar-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px;font-size:11px}
.flb-rel-bar-value{font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary)}
.flb-rel-bar{height:7px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}
.flb-rel-bar-fill{height:100%;border-radius:999px;background:var(--dsw-alias-brand-primary)}
.flb-rel-bar-fill[data-tone=success]{background:var(--dsw-alias-state-success-primary)}
.flb-rel-bar-fill[data-tone=warn]{background:var(--dsw-alias-state-warning-primary)}
.flb-rel-bar-fill[data-tone=error]{background:var(--dsw-alias-state-error-primary)}
.flb-rel-bar[data-empty=true]{opacity:.5}
.flb-rel-key{margin-top:10px}
.flb-rel-key summary{cursor:pointer;font-size:11px;color:var(--dsw-alias-brand-primary)}
.flb-rel-budgets{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}
.flb-rel-rates{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}
.flb-rel-rate{border:.5px solid var(--dsw-alias-border-l1);border-radius:6px;padding:7px 9px;background:var(--dsw-alias-bg-base);min-width:0}
.flb-rel-rate[data-tone=error]{border-color:var(--dsw-alias-state-error-primary)}
.flb-rel-rate[data-tone=warn]{border-color:var(--dsw-alias-state-warning-primary)}
.flb-rel-rate-value{font-size:16px;font-weight:600;line-height:21px}
.flb-rel-rate-label{font-size:11px;color:var(--dsw-alias-label-secondary)}
.flb-rel-rate-note{font-size:10px;color:var(--dsw-alias-label-secondary)}
.flb-rel-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}
.flb-rel-block{border:.5px solid var(--dsw-alias-border-l1);border-radius:6px;padding:8px 9px;background:var(--dsw-alias-bg-base);min-width:0}
.flb-rel-block-title{font-size:11px;font-weight:600;margin-bottom:5px}
.flb-rel-big{font-size:18px;font-weight:600;line-height:23px}
.flb-rel-stages{display:flex;flex-direction:column;gap:4px;margin-top:6px}
.flb-rel-stage{display:grid;grid-template-columns:minmax(92px,auto) minmax(0,1fr) 26px;gap:6px;align-items:center;font-size:10px;color:var(--dsw-alias-label-secondary)}
.flb-rel-stage-bar{height:5px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}
.flb-rel-stage-fill{height:100%;border-radius:999px;background:var(--dsw-alias-state-warning-primary)}
.flb-rel-stage-count{text-align:right;font-variant-numeric:tabular-nums}
.flb-rel-note{font-size:10px;line-height:15px;color:var(--dsw-alias-label-secondary);margin-top:6px}
.flb-rel-chart{width:100%;height:auto;display:block}
.flb-arch-section{display:grid;grid-template-columns:minmax(0,1fr);gap:10px}
.flb-arch-title{margin:0;font-size:16px}
.flb-arch-controls{display:flex;flex-wrap:wrap;gap:8px 16px}
.flb-arch-controls label{display:flex;align-items:center;gap:6px;font-size:12px;min-width:0}
.flb-arch-controls select{font:inherit;color:inherit;min-width:0;max-width:100%;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l2);border-radius:5px;padding:6px 8px}
.flb-arch-controls select:focus-visible,.flb-arch-observation:focus-visible,.flb-rel-evidence>summary:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.flb-arch-points{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}
.flb-arch-observation{min-width:0;display:grid;gap:4px;align-content:center;text-align:start;font:inherit;color:inherit;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l2);border-radius:6px;padding:8px 10px;cursor:pointer;overflow-wrap:anywhere}
.flb-arch-observation span{font-size:11px;color:var(--dsw-alias-label-secondary)}
.flb-arch-observation strong{font-size:13px;font-variant-numeric:tabular-nums}
.flb-arch-observation[data-tone=error] strong{color:var(--dsw-alias-state-error-primary)}
.flb-arch-observation[data-tone=success] strong{color:var(--dsw-alias-state-success-primary)}
.flb-arch-observation[aria-pressed=true]{border-color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 8%,var(--dsw-alias-bg-base))}
.flb-arch-observed{border-block-start:1px solid var(--dsw-alias-border-l1);padding-block:10px;display:grid;gap:6px}
.flb-arch-observed h4{font-size:14px;margin:0}
.flb-arch-observed-group{border:1px solid var(--dsw-alias-border-l1);border-inline-start:3px solid var(--dsw-alias-border-l2);border-radius:4px;padding:8px 10px}
.flb-arch-observed-group>summary{cursor:pointer}
.flb-arch-observed-group>summary span{margin-inline-start:10px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.flb-arch-observed-group>summary:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.flb-arch-observed-row{padding-block:8px;border-block-start:1px solid var(--dsw-alias-border-l1);overflow-wrap:anywhere}
.flb-arch-observed-row:first-of-type{margin-top:7px}
.flb-arch-observed-row header{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px}
.flb-arch-observed-row h5{margin:0;font-size:12px}
.flb-arch-observed-meta{font-variant-numeric:tabular-nums;font-size:11px;line-height:1.6;margin:3px 0;color:var(--dsw-alias-label-secondary)}
.flb-arch-observation-panel{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;min-width:0;padding:12px 0 2px;border-block-start:1px solid var(--dsw-alias-border-l1)}
.flb-arch-observation-panel h4{margin:0;font-size:14px}
.flb-arch-description,.flb-arch-notice{margin:6px 0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary)}
.flb-arch-notice{padding-inline-start:8px;border-inline-start:2px solid var(--dsw-alias-state-warning-primary)}
.flb-arch-guide ul{margin:5px 0 0;padding-inline-start:18px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.6}
.flb-arch-guide li+li{margin-block-start:4px}
.flb-arch-trend-note{display:flex;flex-wrap:wrap;gap:2px 10px;margin:6px 0 0;font-size:11px;line-height:1.45;color:var(--dsw-alias-label-secondary)}
.flb-arch-trend{border-block-start:1px solid var(--dsw-alias-border-l1);padding-block-start:10px}
.flb-arch-chart{max-height:235px}
.flb-arch-segment{stroke:var(--dsw-alias-brand-primary);stroke-width:1.75}
.flb-arch-selected{stroke:var(--dsw-alias-border-l2);stroke-dasharray:3 3}
.flb-arch-point{fill:var(--dsw-alias-brand-primary);stroke:var(--dsw-alias-bg-layer-1);stroke-width:1.2;cursor:pointer}
.flb-arch-point[data-selected=true]{stroke:var(--dsw-alias-label-primary);stroke-width:1.5}
.flb-arch-point[data-baseline=true]{fill:var(--dsw-alias-bg-layer-1);stroke:var(--dsw-alias-brand-primary);stroke-width:2}
.flb-arch-identity{display:flex;flex-wrap:wrap;gap:4px 12px;font-size:11px;color:var(--dsw-alias-label-secondary)}
.flb-arch-identity code{overflow-wrap:anywhere;color:var(--dsw-alias-label-primary)}
.flb-arch-values{display:grid;grid-template-columns:repeat(auto-fit,minmax(88px,1fr));gap:8px;margin:8px 0}
.flb-arch-values dt{font-size:11px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.flb-arch-values dd{font-variant-numeric:tabular-nums;font-weight:600;font-size:15px;margin:2px 0 0}
.flb-arch-capabilities ul{list-style:none;margin:0 0 10px;padding:0}
.flb-arch-capabilities li{display:flex;align-items:baseline;justify-content:space-between;gap:6px;padding:6px 0;border-block-end:1px solid var(--dsw-alias-border-l1);font-size:12px}
.flb-arch-capabilities li .flb-chip{flex:none}
.flb-rel-evidence{display:block;min-width:0}
.flb-rel-evidence>summary{padding:10px 0;font-size:13px;font-weight:600;cursor:pointer}
.flb-rel-evidence[open]>*+*{margin-top:8px}
@media(max-width:640px){.flb-arch-points{grid-template-columns:repeat(2,minmax(0,1fr))}.flb-arch-commits label{flex:1 1 100%}.flb-arch-commits select{flex:1}.flb-rel-chart.flb-arch-chart text{font-size:16px}}

.flb-rel-chart text{fill:var(--dsw-alias-label-secondary);font-size:9px}
.flb-rel-chart .flb-rel-chart-grid{stroke:var(--dsw-alias-border-l1);stroke-width:.5}
.flb-rel-chart rect[data-tone=success]{fill:var(--dsw-alias-state-success-primary)}
.flb-rel-chart rect[data-tone=error]{fill:var(--dsw-alias-state-error-primary)}
.flb-rel-chart rect[data-tone=warn]{fill:var(--dsw-alias-state-warning-primary)}
.flb-rel-chart rect[data-tone=brand]{fill:var(--dsw-alias-brand-primary)}
.flb-rel-chart rect[data-tone=info]{fill:var(--dsw-alias-state-info-primary)}
.flb-rel-legend{display:flex;flex-wrap:wrap;gap:4px 12px;margin-top:4px;font-size:10px;color:var(--dsw-alias-label-secondary)}
.flb-rel-legend span{display:inline-flex;align-items:center;gap:4px}
.flb-rel-legend i{display:inline-block;width:8px;height:8px;border-radius:2px;background:var(--dsw-alias-brand-primary)}
.flb-rel-legend i[data-tone=success]{background:var(--dsw-alias-state-success-primary)}
.flb-rel-legend i[data-tone=error]{background:var(--dsw-alias-state-error-primary)}
.flb-rel-legend i[data-tone=warn]{background:var(--dsw-alias-state-warning-primary)}
.flb-rel-legend i[data-tone=brand]{background:var(--dsw-alias-brand-primary)}
.flb-rel-legend i[data-tone=info]{background:var(--dsw-alias-state-info-primary)}
.flb-rel-trend-table{margin-top:6px}
.flb-rel-table{width:100%;border-collapse:collapse;font-size:11px}
.flb-rel-table th,.flb-rel-table td{text-align:left;padding:4px 6px;border-top:.5px solid var(--dsw-alias-border-l1);white-space:nowrap}
.flb-rel-table th{font-weight:600;color:var(--dsw-alias-label-secondary);font-size:10px}
.flb-rel-table tbody tr:first-child td{border-top:0}
.flb-rel-table td:first-child{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--dsw-alias-label-secondary)}
.flb-rel-table-wrap,.flb-arch-methods-wrap{overflow-x:auto}
.flb-test-metrics{display:flex;flex-direction:column;gap:12px;overflow-wrap:anywhere}
.flb-test-metrics .flb-rel-table{display:block;max-width:100%;overflow-x:auto}
.flb-test-metrics .flb-rel-test-scopes{display:table;table-layout:fixed}
.flb-rel-test-scopes th,.flb-rel-test-scopes td{white-space:normal;vertical-align:top;overflow-wrap:anywhere;padding:7px}
.flb-rel-test-scopes th[scope=row]{color:var(--dsw-alias-label-primary);font-size:inherit}
.flb-rel-test-scopes thead th:first-child{width:24%}
.flb-rel-test-scopes thead th:last-child{width:18%}
@media(max-width:520px){.flb-rel-test-scopes thead th:last-child{width:23%}.flb-rel-test-scopes th,.flb-rel-test-scopes td{padding:4px}}
.flb-rel-trend-table summary{cursor:pointer;font-size:11px;color:var(--dsw-alias-brand-primary)}
.flb-arch-comparison th,.flb-arch-comparison td{padding:6px;font-size:12px}
.flb-arch-comparison th[scope=row]{white-space:normal;min-width:95px;color:inherit}
.flb-arch-comparison td{font-variant-numeric:tabular-nums}
.flb-arch-comparison td:nth-child(3){font-weight:600}
.flb-arch-methods th,.flb-arch-methods td{white-space:normal;vertical-align:top;overflow-wrap:anywhere}
.flb-arch-methods th[scope=row]{width:24%;font-size:inherit;color:inherit}
.flb-arch-methods td:nth-child(2){width:14%;font-variant-numeric:tabular-nums}
.flb-rel-events{display:flex;flex-direction:column;gap:6px}
.flb-rel-event{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px;padding:6px 0;border-top:.5px solid var(--dsw-alias-border-l1)}
.flb-rel-event:first-child{border-top:0;padding-top:0}
.flb-rel-event-time{font-size:10px;color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.flb-rel-event-title{font-size:12px;font-weight:600;overflow-wrap:anywhere}
.flb-rel-event-detail{font-size:11px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.flb-rel-event button{border:0;background:transparent;color:var(--dsw-alias-brand-primary);font:inherit;font-size:11px;cursor:pointer;padding:0}
.flb-rel-event button:hover{text-decoration:underline}
.flb-rel-footnote{font-size:10px;line-height:15px;color:var(--dsw-alias-label-secondary);border-top:.5px solid var(--dsw-alias-border-l1);padding-top:8px}
@media (max-width:1100px){.flb-rel-kpis{grid-template-columns:repeat(3,minmax(0,1fr))}.flb-rel-rates{grid-template-columns:repeat(2,minmax(0,1fr))}.flb-rel-grid{grid-template-columns:minmax(0,1fr)}}
@media (max-width:820px){.flb-rel-bars{grid-template-columns:minmax(0,1fr)}.flb-rel-table{display:block;overflow-x:auto}}
@media (max-width:480px){.flb-rel-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}}
`
/** 本轮视觉整理：状态轨、页签栏、进度强调、质量结论与运维指标。 */
export const POLISH_CSS = `
.flb-tabs{flex:1;width:auto;margin-top:0}
.flb-search-meta{padding:4px 0 8px;min-height:0}
.flb-progress{height:4px;border-radius:2px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}
.flb-progress>span{display:block;height:100%;background:var(--dsw-alias-brand-primary);transition:width .2s ease}
.flb-progress[data-tone=success]>span{background:var(--dsw-alias-state-success-primary)}
.flb-progress-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin-bottom:3px}
.flb-progress-value{font-size:16px;font-weight:650;line-height:20px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-state-warning-primary)}
.flb-progress-value[data-tone=success]{color:var(--dsw-alias-state-success-primary)}
.flb-rel-verdict{display:flex;gap:11px;padding:12px 14px;border:.5px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);margin:2px 0}
.flb-rel-verdict-bar{flex:none;width:3px;border-radius:2px;background:var(--dsw-alias-label-secondary)}
.flb-rel-verdict[data-tone=success] .flb-rel-verdict-bar{background:var(--dsw-alias-state-success-primary)}
.flb-rel-verdict[data-tone=warn] .flb-rel-verdict-bar{background:var(--dsw-alias-state-warning-primary)}
.flb-rel-verdict[data-tone=error] .flb-rel-verdict-bar{background:var(--dsw-alias-state-error-primary)}
.flb-rel-verdict-title{font-size:15px;font-weight:650;line-height:21px}
.flb-rel-verdict-detail{font-size:11px;line-height:17px;color:var(--dsw-alias-label-secondary);margin-top:2px;overflow-wrap:anywhere}
.flb-rel-kpis{grid-template-columns:repeat(4,minmax(0,1fr))}
.flb-rel-kpi-value{font-size:24px;line-height:30px}
.flb-rel-bar{position:relative;height:8px}
.flb-rel-bar-threshold{position:absolute;top:-2px;bottom:-2px;width:1.5px;background:var(--dsw-alias-label-secondary);opacity:.75;z-index:1}
.flb-rel-bar-fill{position:relative;z-index:0;height:100%;border-radius:999px;background:var(--dsw-alias-brand-primary)}
.flb-ops-stats{grid-template-columns:repeat(4,minmax(0,1fr))}
.flb-ops-monitor{padding:12px}
.flb-ops-monitor-note{font-size:11px;line-height:17px;color:var(--dsw-alias-label-secondary);margin-top:5px}
.flb-ops-monitor-metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-top:10px;font-family:inherit;color:inherit}
.flb-ops-metric{display:flex;flex-direction:column;gap:2px;padding:8px 10px;border:.5px solid var(--dsw-alias-border-l1);border-radius:6px;background:var(--dsw-alias-bg-base);min-width:0}
.flb-ops-metric-value{font-size:18px;font-weight:650;line-height:23px;font-variant-numeric:tabular-nums}
.flb-ops-metric-label{font-size:10px;color:var(--dsw-alias-label-secondary)}
.flb-ops-metric[data-tone=warn] .flb-ops-metric-value{color:var(--dsw-alias-state-warning-primary)}
.flb-ops-metric[data-tone=error] .flb-ops-metric-value{color:var(--dsw-alias-state-error-primary)}
.flb-ops-metric[data-tone=success] .flb-ops-metric-value{color:var(--dsw-alias-state-success-primary)}
.flb-ops-monitor-sources{font-size:11px;line-height:17px;color:var(--dsw-alias-label-secondary);margin-top:8px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere}
.flb-ops-empty{padding:30px 18px;border:.5px dashed var(--dsw-alias-border-l1);border-radius:8px;text-align:center;margin-top:4px}
.flb-ops-empty-title{font-size:13px;font-weight:600;margin-bottom:4px}
.flb-ops-card[data-severity=critical]{border-left:2px solid var(--dsw-alias-state-error-primary)}
.flb-ops-card[data-severity=major]{border-left:2px solid var(--dsw-alias-state-warning-primary)}
.flb-detail-actions{display:none}
@media (max-width:820px){.flb-detail-actions{display:block}}
.flb-focus{display:inline-flex;align-items:center;margin:6px 0 2px;padding:3px 9px;border-left:2px solid var(--dsw-alias-border-l2);border-radius:3px;background:var(--dsw-alias-bg-layer-2);font-size:11px;line-height:17px;color:var(--dsw-alias-label-secondary)}
.flb-focus[data-tone=success]{border-left-color:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-state-success-primary)}
.flb-focus[data-tone=warn]{border-left-color:var(--dsw-alias-state-warning-primary);color:var(--dsw-alias-state-warning-primary)}
.flb-focus[data-tone=error]{border-left-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.flb-focus[data-tone=brand]{border-left-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
@media (max-width:900px){.flb-rel-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}.flb-ops-monitor-metrics{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (max-width:600px){.flb-tabs{flex-wrap:wrap}}
`
/**
 * 页面与工作台的版面：页面导航、需求选择器、队列与宿主底栏隐藏。
 * 输入区按活动视图隐藏；离开天工后组件卸载，草稿与附件仍由宿主持有。
 */
export const PAGE_CSS = `
.flb-readat{font-size:11px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.flb-auto{display:inline-flex;align-items:center;gap:4px;font-size:11px;color:var(--dsw-alias-label-secondary);white-space:nowrap;cursor:pointer}
.flb-pagenav{display:flex;align-items:center;gap:10px;padding:0 16px;border-bottom:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base)}
.flb-pagenav .flb-tabs{width:auto;flex:1;margin-top:0}
.flb-pagenav .flb-tab,.flb-project-menu summary,.flb-project-menu button,.flb-reqscope button{box-sizing:border-box;min-height:44px}
.flb-project-menu summary{display:flex;align-items:center}
.flb-project-menu button[aria-current=page]{font-weight:600}
.flb-pagebar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:10px 16px 0}
.flb-reqscope{display:flex;gap:4px;width:100%}
.flb-reqscope button{border:.5px solid var(--dsw-alias-border-l2);border-radius:6px;background:transparent;color:inherit;font:inherit;font-size:12px;padding:4px 12px;cursor:pointer}
.flb-reqscope button[aria-pressed=true]{background:var(--dsw-alias-bg-layer-2);font-weight:600}
.flb-reqpick{display:flex;align-items:center;gap:8px;flex-wrap:wrap;width:100%}
.flb-reqpick-label{display:inline-flex;align-items:center;gap:6px;min-width:0;flex:1 1 320px}
.flb-select{box-sizing:border-box;max-width:100%;min-width:220px;height:28px;border:.5px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;padding:0 6px}
.flb-queue{display:flex;flex-direction:column;gap:6px}
.flb-queue-head{display:flex;align-items:baseline;gap:12px;flex-wrap:wrap}
.flb-queue-title{font-size:15px;font-weight:600;margin:0}
.flb-queue-filters{display:flex;gap:16px;margin:2px 0 4px;font-size:11px;color:var(--dsw-alias-label-secondary)}
.flb-queue-table{width:100%;border-collapse:collapse;font-size:12px}
.flb-queue-table th{text-align:left;font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary);padding:6px 8px;border-bottom:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);white-space:nowrap}
.flb-queue-table td{padding:8px;border-bottom:.5px solid var(--dsw-alias-border-l1);vertical-align:top;overflow-wrap:anywhere}
.flb-queue-table tr:hover td{background:var(--dsw-alias-bg-layer-1)}
.flb-queue-table .flb-card-action{white-space:nowrap}
.flb-queue-toggle{display:inline-flex;align-items:center;gap:4px;cursor:pointer;color:var(--dsw-alias-label-primary)}
.flb-queue-more{margin-top:8px;display:flex;justify-content:center}
/* 天工页隐藏宿主输入区（发送、附件、模型选择与统计占位）；回到对话时组件卸载即恢复。 */
[data-conversation-content]:has(.flb-root) [data-composer-seat]{display:none}
@media (max-width:820px){
.flb-pagenav{padding:0 12px}
.flb-pagebar{padding:8px 12px 0}
.flb-reqpick-label{flex:1 1 100%}
}
@media (max-width:760px){
.flb-queue-table thead{display:none}
.flb-queue-table tr{display:block;padding:8px 0;border-bottom:.5px solid var(--dsw-alias-border-l1)}
.flb-queue-table td{display:block;border:0;padding:2px 0}
.flb-queue-table td:before{content:attr(data-label);display:inline-block;width:7em;color:var(--dsw-alias-label-secondary);font-size:11px}
}
/* 按需求：产品 / 研发 / 验证三列；验证状态在首屏可见，窄屏先给三项摘要。 */
.flb-stageboard-wrap{margin-top:10px}
.flb-stageboard{display:grid;grid-template-columns:30fr 36fr 34fr;gap:10px;align-items:start}
.flb-stagecol{box-sizing:border-box;display:flex;flex-direction:column;gap:8px;border:.5px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);padding:12px;min-width:0}
.flb-stagecol-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.flb-stagecol-title{font-size:13px;font-weight:600;margin:0}
.flb-stage-list{display:flex;flex-direction:column;gap:7px;min-width:0}
.flb-stage-foot{margin-top:auto;padding-top:8px;border-top:.5px dashed var(--dsw-alias-border-l1);display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.flb-stage-next,.flb-stage-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-right:auto}
.flb-stage-action{padding:3px 10px;border:.5px solid var(--dsw-alias-brand-primary);border-radius:5px;background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base);font:inherit;font-size:11px;cursor:pointer}
.flb-stage-action:disabled{cursor:default;opacity:.6}
.flb-stage-action[data-action=approve]{background:transparent;color:var(--dsw-alias-brand-primary)}
.flb-stage-action[data-action=requeue]{border-color:var(--dsw-alias-state-warning-primary);background:transparent;color:var(--dsw-alias-state-warning-primary)}
.flb-stage-progress{display:flex;flex-direction:column;gap:4px}
.flb-point{box-sizing:border-box;width:100%;display:flex;flex-direction:column;gap:2px;text-align:left;font:inherit;color:inherit;border:.5px solid var(--dsw-alias-border-l1);border-radius:6px;background:var(--dsw-alias-bg-base);padding:7px 9px;cursor:pointer;min-width:0}
.flb-point:hover{border-color:var(--dsw-alias-brand-primary)}
.flb-point[aria-pressed=true]{border-color:var(--dsw-alias-brand-primary);box-shadow:inset 2px 0 0 var(--dsw-alias-brand-primary)}
.flb-point-id{font-size:10px;line-height:14px;color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.flb-point-text{font-size:12px;line-height:18px;overflow-wrap:anywhere}
.flb-point-accept,.flb-point-covers{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.flb-stage-task{border:.5px solid var(--dsw-alias-border-l1);border-radius:6px;background:var(--dsw-alias-bg-base);padding:7px 9px;display:flex;flex-direction:column;gap:3px;min-width:0}
.flb-stage-task[data-dim=true]{opacity:.55}
.flb-stage-task-head{display:flex;align-items:flex-start;justify-content:space-between;gap:6px}
.flb-stage-task-title{border:0;background:transparent;color:inherit;font:inherit;font-size:12px;line-height:18px;text-align:left;padding:0;cursor:pointer;overflow-wrap:anywhere}
.flb-stage-task-title:hover{color:var(--dsw-alias-brand-primary)}
.flb-stage-task-meta{font-size:10px;line-height:14px;color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere}
.flb-stage-task-actions{display:flex;gap:8px;flex-wrap:wrap}
.flb-covers{display:flex;gap:4px;flex-wrap:wrap}
.flb-stage-candidate{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap}
.flb-stage-anomaly{border-left:2px solid var(--dsw-alias-state-warning-primary);border-radius:3px;background:var(--dsw-alias-bg-layer-2);padding:5px 8px;font-size:11px;line-height:16px;overflow-wrap:anywhere}
.flb-stage-scenarios{display:flex;flex-direction:column;gap:4px}
.flb-verify-scenario{display:flex;align-items:flex-start;justify-content:space-between;gap:6px;font-size:11px;line-height:16px;border-bottom:.5px dashed var(--dsw-alias-border-l1);padding-bottom:3px}
.flb-verify-name{overflow-wrap:anywhere}
.flb-stage-unlinked{display:flex;flex-direction:column;gap:3px;margin-top:4px}
.flb-narrow-stages{display:none}
.flb-narrow-stage{display:inline-flex;align-items:center;gap:6px;border:.5px solid var(--dsw-alias-border-l1);border-radius:999px;background:var(--dsw-alias-bg-layer-1);color:inherit;font:inherit;font-size:11px;padding:3px 9px;cursor:pointer}
.flb-narrow-stage-label{font-weight:600}
.flb-actions-menu,.flb-project-menu{position:relative;display:inline-flex}
.flb-actions-menu summary,.flb-project-menu summary{cursor:pointer;font-size:11px;color:var(--dsw-alias-brand-primary);padding:2px 6px;border:.5px solid var(--dsw-alias-border-l2);border-radius:5px;list-style:none;white-space:nowrap}
.flb-actions-menu summary::-webkit-details-marker,.flb-project-menu summary::-webkit-details-marker{display:none}
.flb-actions-menu .flb-card-actions,.flb-project-menu .flb-card-actions{position:absolute;top:100%;right:0;z-index:5;display:flex;flex-direction:column;align-items:flex-start;gap:4px;padding:8px;border:.5px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-1);box-shadow:0 6px 18px rgba(0,0,0,.16);min-width:140px}
.flb-project-menu .flb-card-actions{background:var(--dsw-alias-bg-layer-1,Canvas)}
.flb-project-menu summary,.flb-project-menu .flb-project-link{color:var(--dsw-alias-brand-primary,CanvasText)}
/* 详情与阶段活动窗口：覆盖主体，关闭后回到发起的位置。 */
.flb-overlay{position:fixed;inset:0;z-index:300;background:rgba(0,0,0,.32);display:flex;justify-content:flex-end}
.flb-overlay-panel{box-sizing:border-box;width:min(920px,96vw);height:100%;overflow:auto;background:var(--dsw-alias-bg-layer-1);border-left:.5px solid var(--dsw-alias-border-l2);box-shadow:-8px 0 24px rgba(0,0,0,.2);padding:14px}
.flb-overlay-head{display:flex;align-items:center;justify-content:space-between;gap:10px;position:sticky;top:0;z-index:2;background:var(--dsw-alias-bg-layer-1);padding-bottom:8px;border-bottom:.5px solid var(--dsw-alias-border-l1);margin-bottom:10px}
.flb-overlay-kind{font-size:12px;font-weight:600;overflow-wrap:anywhere}
.flb-overlay-close{border:.5px solid var(--dsw-alias-border-l2);border-radius:5px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;padding:3px 10px;cursor:pointer;white-space:nowrap}
.flb-overlay-panel .flb-side{max-height:none;border:0;background:transparent;padding:0}
.flb-stage-activity{display:flex;flex-direction:column;gap:8px}
.flb-stage-activity-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
.flb-activity-row{display:flex;flex-direction:column;gap:3px;border-left:2px solid var(--dsw-alias-border-l2);border-radius:3px;padding:5px 9px;background:var(--dsw-alias-bg-base);min-width:0}
.flb-activity-row[data-tone=error]{border-left-color:var(--dsw-alias-state-error-primary)}
.flb-activity-row[data-tone=success]{border-left-color:var(--dsw-alias-state-success-primary)}
.flb-activity-row[data-tone=warn]{border-left-color:var(--dsw-alias-state-warning-primary)}
.flb-activity-row[data-located=true]{border-left-width:4px;box-shadow:inset 0 0 0 1px var(--dsw-alias-state-business-primary)}
.flb-activity-located{font-size:11px;font-weight:600;color:var(--dsw-alias-state-business-primary);white-space:nowrap}
.flb-activity-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.flb-activity-title{font-size:12px;font-weight:600}
.flb-activity-text{margin:0;font-size:12px;line-height:18px;overflow-wrap:anywhere}
.flb-activity-tools{display:flex;align-items:center;gap:4px;flex-wrap:wrap}
.flb-activity-blocking{display:flex;flex-direction:column;gap:2px}
.flb-stage-activity-empty{padding:14px;border:.5px dashed var(--dsw-alias-border-l1);border-radius:7px}
@media (max-width:1199px){
.flb-stageboard{grid-template-columns:1fr 1fr}
.flb-stagecol[data-stage=verification]{grid-column:1/-1}
}
@media (max-width:819px){
.flb-stageboard{display:block}
.flb-stagecol{margin-bottom:10px}
.flb-narrow-stages{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px}
.flb-overlay-panel{width:100vw}
}
.flb-root{container-type:inline-size;--flb-accent:var(--dsw-alias-brand-primary,LinkText);--flb-line:var(--dsw-alias-border-l1,color-mix(in srgb,CanvasText 15%,Canvas));--flb-surface:var(--dsw-alias-bg-layer-1,Canvas)}
.flb-root :is(button,input,select,summary):focus-visible{outline:2px solid var(--flb-accent);outline-offset:2px}
.flb-pagenav{border-color:var(--flb-line)}
.flb-overlay-panel :is(button,summary){min-height:44px}
.flb-overlay-panel .flb-side-tabs{flex-wrap:wrap;overflow:visible}
.flb-pagenav .flb-tab{font-size:14px;padding-inline:14px}
.flb-project-menu summary:after{content:'▾';padding-inline-start:6px}
.flb-case-shell{flex:1;min-width:0}
.flb-case-shell .flb-pagebar{padding:14px 16px 0;gap:10px}
.flb-case-shell .flb-toolbar{margin:0;gap:4px}
.flb-case-shell .flb-filter{padding-inline:7px}
.flb-case-shell .flb-filter,.flb-case-shell .flb-search input,.flb-case-shell .flb-select{min-height:36px;font-size:13px;border-color:var(--flb-line)}
.flb-case-shell .flb-filter[aria-pressed=true],.flb-reqscope button[aria-pressed=true]{background:color-mix(in srgb,var(--flb-accent) 9%,Canvas);color:var(--flb-accent)}
.flb-req-list{display:none}
.flb-brief{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:12px;padding:16px 18px;border:1px solid var(--flb-line);border-inline-start:4px solid var(--flb-accent);border-radius:9px;background:var(--flb-surface);overflow-wrap:anywhere}
.flb-case-title{grid-column:1/-1;display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.flb-case-title h2{margin:0;flex:1 1 200px;font-size:20px;line-height:1.4}
.flb-case-title>.flb-muted:first-child{flex-basis:100%;font-size:12px}
.flb-brief[data-tone=error]{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#cf584f) 6%,Canvas);border-inline-start-color:var(--dsw-alias-state-error-primary,#cf584f)}
.flb-brief[data-tone=warn]{border-inline-start-color:var(--dsw-alias-state-warning-primary,#be8026)}
.flb-reason{display:grid;gap:4px;font-size:14px;line-height:1.6}
.flb-reason span{color:var(--dsw-alias-label-secondary);font-size:13px}
.flb-brief .flb-focus{font-size:14px;padding:0;margin:0;border:0}
.flb-checks-link{justify-self:end;grid-column:2;border:1px solid var(--flb-accent);background:var(--flb-accent);color:var(--dsw-alias-bg-base,Canvas);padding:8px 13px;border-radius:7px;cursor:pointer;font:inherit;font-weight:600}
.flb-reqpick{margin-top:6px;min-height:38px}
.flb-reqpick .flb-link-button{font-size:13px}
.flb-actions-menu .flb-card-actions{background:var(--flb-surface);border:1px solid var(--flb-line)}
.flb-case-shell .flb-stageboard{gap:12px;grid-template-columns:repeat(auto-fit,minmax(min(245px,100%),1fr))}
.flb-case-shell .flb-stagecol{border-color:var(--flb-line);padding:14px}
.flb-case-shell .flb-stagecol-head{padding-bottom:9px;border-bottom:1px solid var(--flb-line)}
.flb-case-shell .flb-stagecol-title{font-size:15px}
@container (min-width:900px){
.flb-case-shell{display:grid;grid-template-columns:clamp(245px,24cqi,325px) minmax(0,1fr);align-items:start}
.flb-case-shell .flb-pagebar{display:grid;grid-template-columns:minmax(0,1fr);padding-bottom:18px;border-inline-end:1px solid var(--flb-line);gap:12px}
.flb-case-shell .flb-reqpick-label{display:none}
.flb-case-shell .flb-search{min-width:0;max-width:none}
.flb-req-list{display:flex;flex-direction:column;max-height:60vh;overflow:auto;overscroll-behavior:contain;padding:3px}
.flb-req-item{display:grid;gap:5px;background:transparent;border:0;border-bottom:1px solid var(--flb-line);border-inline-start:3px solid transparent;color:inherit;cursor:pointer;text-align:start;font:inherit;padding:13px 11px;overflow-wrap:anywhere}
.flb-req-item span{font-size:14px;font-weight:600}
.flb-req-item small{font-size:12px;color:var(--dsw-alias-label-secondary)}
.flb-req-item:hover,.flb-req-item[aria-current=true]{background:color-mix(in srgb,var(--flb-accent) 8%,Canvas)}
.flb-req-item[aria-current=true]{border-inline-start-color:var(--flb-accent)}
}
@container (max-width:899px){
.flb-case-shell .flb-reqpick-label{flex-basis:100%;display:grid;grid-template-columns:auto minmax(0,1fr)}
.flb-case-shell .flb-select{width:100%;min-width:0}
.flb-case-shell .flb-search{min-width:0;flex-basis:100%;max-width:none}
.flb-case-shell .flb-stageboard{display:block}
.flb-case-shell .flb-stagecol{margin-block:10px}
.flb-case-shell .flb-narrow-stages{display:flex;flex-wrap:wrap}
.flb-case-shell :is(button,summary,select,.flb-search input){min-height:44px}
}
@container (max-width:560px){
.flb-case-shell .flb-pagebar{padding-inline:12px}
.flb-pagenav{flex-wrap:wrap;gap:0 6px}
.flb-pagenav .flb-tab{padding-inline:7px;font-size:13px}
.flb-pagenav .flb-tabs{flex-basis:auto}
.flb-head-tools{flex-wrap:wrap;row-gap:0}
.flb-head-tools :is(button,label){min-height:44px}
.flb-brief{display:flex;flex-direction:column;align-items:stretch;gap:9px;padding:14px}
.flb-case-title h2{font-size:18px}
.flb-reqscope{flex-wrap:wrap}
}
`
/** 注册页面；组件只在会话视图槽展开时渲染。 */
