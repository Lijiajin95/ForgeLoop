import { ReactRuntime, h } from './runtime'
import { messageOf } from './part-01'
import { hasText } from './shared'

export function reviewSummary(
  t: Translator,
  review: ReviewView | undefined,
  fallback: string,
) {
  if (!review) return fallback
  return [
    t(`detail.verdict.${String(review.verdict)}`),
    review.fresh === true ? t('detail.verificationFresh') : t('detail.verificationStale'),
    hasText(review.summary) ? review.summary : '—',
  ].join(' · ')
}

function planVersionText(value: unknown) {
  if (typeof value !== 'object' || value === null || !('planVersion' in value)) return ''
  const version = value.planVersion
  return typeof version === 'number' ? String(version) : ''
}

export function approvalActionable(requirement: {
  approval?: string
  planVersion: number | null
}): boolean {
  if (requirement.planVersion === null) return false
  if (requirement.approval === 'approved' || requirement.approval === 'admitted') return false
  return true
}

/**
 * 所有者在界面上确认当前任务包。批准来源与身份由服务端固定写入，
 * 这里只负责发起与回显结果。
 */
export function ApprovalControl(props: {
  t: Translator
  requirement: RequirementView
  read: Reader
}) {
  const [state, setState] = ReactRuntime.useState<{ phase: string; text: string }>({
    phase: 'idle',
    text: '',
  })
  if (!approvalActionable(props.requirement)) return null
  const action = props.read.planApprove
  if (typeof action !== 'function') return null
  const onClick = () => {
    setState({ phase: 'running', text: '' })
    action
      .call(props.read, { reqId: props.requirement.reqId })
      .then((value: unknown) => {
        const version = planVersionText(value)
        setState({
          phase: 'done',
          text: version === '' ? props.t('wb.approveDone') : `v${version}`,
        })
      })
      .catch((error: unknown) => setState({ phase: 'error', text: messageOf(error) }))
  }
  return h(
    'div',
    { className: 'flb-wb-approve' },
    h(
      'button',
      {
        type: 'button',
        className: 'flb-wb-action',
        disabled: state.phase === 'running',
        onClick,
      },
      props.t('wb.approvePlan'),
    ),
    state.phase === 'done'
      ? h('div', { className: 'flb-wb-sub' }, `${props.t('wb.approved')} ${state.text}`)
      : null,
    state.phase === 'error'
      ? h('div', { className: 'flb-error-inline', role: 'alert' }, state.text)
      : null,
  )
}
