import { h } from './runtime'

const REPLY_TARGET_PATTERN = /^(回答\s+(req-[A-Za-z0-9-]+)\s+\[(Q\d+-\d+)\]：)/

const REPLY_TARGET_CSS = `
.flb-reply-target{display:flex;align-items:center;gap:8px;margin:0 0 6px;padding:6px 9px;border:.5px solid var(--dsw-alias-border-l1);border-left:2px solid var(--dsw-alias-brand-primary);border-radius:6px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.flb-reply-target-label{flex:1;min-width:0}
.flb-reply-target-remove{border:0;background:none;padding:0 2px;color:var(--dsw-alias-brand-primary);font:inherit;cursor:pointer;white-space:nowrap}
.flb-reply-target-remove:hover{text-decoration:underline}
.flb-reply-target-remove:focus-visible{outline:2px solid currentColor;outline-offset:2px}
`

interface ReplyTargetView {
  readonly reqId: string
  readonly questionId: string
  readonly prefix: string
}

function replyTargetOfDraft(draft: string): ReplyTargetView | null {
  const match = REPLY_TARGET_PATTERN.exec(draft)
  if (match === null) return null
  const [, prefix, reqId, questionId] = match
  return { prefix: String(prefix), reqId: String(reqId), questionId: String(questionId) }
}

export function ReplyReferenceDock(props: {
  t: Translator
  useInput?: ((selector: (input: Record<string, unknown>) => unknown) => unknown) | undefined
  inputActions?: InputActionsView | undefined
}) {
  const draft =
    typeof props.useInput === 'function' ? props.useInput((input) => input['draft']) : null
  if (typeof draft !== 'string') return null
  const target = replyTargetOfDraft(draft)
  if (target === null) return null
  const setDraft = props.inputActions?.setDraft
  const remove =
    typeof setDraft === 'function'
      ? (): void => {
          setDraft(draft.slice(target.prefix.length))
        }
      : undefined
  return h(
    'div',
    {
      className: 'flb-reply-target',
      role: 'status',
      'data-req-id': target.reqId,
      'data-question-id': target.questionId,
    },
    h('style', null, REPLY_TARGET_CSS),
    h(
      'span',
      { className: 'flb-reply-target-label' },
      props.t('chat.replyTarget', { reqId: target.reqId, questionId: target.questionId }),
    ),
    remove === undefined
      ? null
      : h(
          'button',
          { type: 'button', className: 'flb-reply-target-remove', onClick: remove },
          props.t('chat.replyTargetRemove'),
        ),
  )
}
