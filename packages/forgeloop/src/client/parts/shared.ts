import { h } from './runtime'

export function scalarText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return '—'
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
