import { h } from './runtime'
import { formatMoment, hasText } from './shared'
import { Kv } from './part-04'

function or(value: string | undefined, fallback: string) {
  return hasText(value) ? value : fallback
}

export function isHistorical(data: ExecutionDataView, attemptId: string) {
  return attemptId !== '' && attemptId !== data.attempts?.[0]?.attemptId
}

export function execIdentity(
  t: Translator,
  data: ExecutionDataView,
  task: TaskView,
  attemptId: string,
) {
  if (isHistorical(data, attemptId)) {
    return failureIdentity(
      t,
      task,
      attemptId,
      data.attempts?.find((attempt) => attempt.attemptId === attemptId),
    )
  }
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
    h(Kv, { label: t('wb.workspace') }, or(data.evidence?.workspacePath, t('wb.missing'))),
    h(Kv, { label: t('detail.baseline') }, or(data.artifact?.baselineCommit, t('wb.missing'))),
    h(Kv, { label: t('detail.candidate') }, or(data.artifact?.candidateSha256, t('wb.missing'))),
    data.requirement?.status === 'blocked' && hasText(data.requirement.blockedReason)
      ? h(Kv, { label: t('wb.blocked') }, data.requirement.blockedReason)
      : null,
    h(Kv, { label: t('wb.started') }, formatMoment(data.startedAt)),
    h(Kv, { label: t('wb.lastActivity') }, formatMoment(data.lastActivity)),
  )
}

function failureIdentity(
  t: Translator,
  task: TaskView,
  attemptId: string,
  failure?: ExecutionAttempt,
) {
  return h(
    'div',
    { className: 'flb-exec-identity' },
    h(Kv, { label: t('wb.task') }, task.taskId),
    h(Kv, { label: t('wb.attempt') }, attemptId),
    h(Kv, { label: t('wb.lastActivity') }, formatMoment(failure?.lastActivity)),
    h('div', { className: 'flb-wb-sub' }, failure?.stage, ' ', failure?.summary),
    h('div', { className: 'flb-exec-empty' }, failure?.reason ?? t('wb.attemptUnavailable')),
  )
}
