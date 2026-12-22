import { h } from './runtime'

export function scalarText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return '—'
}

export function hasText(value: string | undefined): value is string {
  return value !== undefined && value !== ''
}

export function firstText(...values: readonly (string | undefined)[]): string {
  return values.find((value) => hasText(value)) ?? ''
}

function isEmptyValue(value: unknown): boolean {
  if (value === null || value === undefined || value === '') return true
  if (value === 0 || value === false) return true
  return typeof value === 'number' && Number.isNaN(value)
}

export function shortSha(value: unknown): string {
  if (isEmptyValue(value)) return '—'
  const text = scalarText(value)
  return text.length > 16 ? `${text.slice(0, 16)}…` : text
}

export function shortCommitId(value: string | null | undefined): string {
  return (value ?? '').slice(0, 8) || '—'
}

export function formatMoment(value: unknown): string {
  if (isEmptyValue(value)) return '—'
  const text = scalarText(value)
  const date = new Date(text)
  return Number.isNaN(date.getTime()) ? text : date.toLocaleString()
}

export function resolveTone(tone: string | undefined, fallback: string): string {
  return tone === undefined || tone === '' ? fallback : tone
}

export function Chip(props: SimpleViewProps) {
  return h(
    'span',
    { className: 'flb-chip', 'data-tone': resolveTone(props.tone, 'idle') },
    props.children,
  )
}

export function heartbeatStale(lastActivity: string | number | Date | undefined): boolean {
  if (lastActivity === undefined || lastActivity === '' || lastActivity === 0) return false
  const at = Date.parse(String(lastActivity))
  return Number.isFinite(at) && Date.now() - at > 60_000
}

export function changeList(
  _t: Translator,
  label: string,
  ids: readonly string[] | undefined,
): React.ReactNode {
  if (!ids || ids.length === 0) return null
  return h(
    'div',
    { key: label },
    h('span', { className: 'flb-label' }, `${label}：`),
    ids.join('、'),
  )
}

export const CONVERSATION_STYLE = `
.flb-conversation{margin:6px 0 14px;color:inherit;font-size:14px;line-height:1.65;overflow-wrap:anywhere}
.flb-conversation[data-kind=receipt]{font-size:12px;color:var(--dsw-alias-label-secondary)}
.flb-conversation[data-kind=progress]{margin-top:10px}
.flb-conversation[data-kind=plan-progress]{margin-top:10px;padding-left:10px;border-left:2px solid var(--dsw-alias-state-business-primary)}
.flb-conversation[data-kind=error] .flb-conversation-text:first-of-type{color:var(--dsw-alias-state-error-primary)}
.flb-conversation-author{font-size:12px;font-weight:650}
.flb-conversation-text{margin:0 0 5px;white-space:pre-wrap}
.flb-conversation-text[data-tone=error]{color:var(--dsw-alias-state-error-primary)}
.flb-conversation-meta{margin:4px 0;font-size:12px;color:var(--dsw-alias-label-secondary)}
.flb-conversation :is(ol,ul){margin:4px 0 8px;padding-inline-start:1.45em}
.flb-conversation li{margin-block:3px}
.flb-conversation details>section{margin-block:8px}
.flb-conversation :is(summary,.flb-conversation-action){color:var(--dsw-alias-state-business-primary);cursor:pointer;font-size:12px}
.flb-conversation summary{width:fit-content;max-width:100%;padding-block:3px}
.flb-conversation-action{display:inline-flex;align-items:center;margin-inline-start:5px;padding:4px 6px;border:0;background:none;font-family:inherit;text-decoration:underline;text-underline-offset:3px}
.flb-conversation-action:disabled{opacity:.55;cursor:wait}
.flb-conversation :is(summary,button):focus-visible{outline:2px solid currentColor;outline-offset:2px}
.flb-conversation code{display:block;white-space:pre-wrap;user-select:all}
@media (max-width:420px){
.flb-conversation{max-width:100%;overflow-x:hidden}
.flb-conversation :is(ol,ul){padding-inline-start:1.15em}
.flb-conversation-text{white-space:pre-wrap;overflow-wrap:anywhere}
.flb-conversation-action{margin-inline-start:0;padding-inline:0}
}
`

export function conversationMessage(kind: string, ...children: React.ReactNode[]) {
  return h(
    'div',
    { className: 'flb-conversation', 'data-kind': kind },
    h('style', null, CONVERSATION_STYLE),
    ...children,
  )
}

export function conversationBody(text: string) {
  return text ? h('p', { className: 'flb-conversation-text' }, text) : null
}

export function conversationMeta(text: string) {
  return text ? h('div', { className: 'flb-conversation-meta' }, text) : null
}
