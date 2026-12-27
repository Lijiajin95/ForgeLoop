import { h } from './runtime'
import { shortCommitId } from './shared'

type Alerts = ReliabilityContract.ArchitectureAlerts
type Alert = Alerts['items'][number]

const states = {
  new: ['新增', 'New'],
  worsening: ['加剧', 'Worsened'],
  reappeared: ['复发', 'Reappeared'],
} as const

function changeText({ key, before, after }: Alert['changes'][number], zh: boolean) {
  const values = key + ' ' + before + ' → ' + after
  if (before === 0)
    return values + (zh ? '（基数为 0，不计算相对变化）' : ' (zero baseline, no relative change)')
  const percent = ((after - before) / Math.abs(before)) * 100
  const sign = percent < 0 ? '−' : '+'
  const size = Math.abs(percent)
  const magnitude = size > 0 && size < 0.01 ? '<0.01' : String(Number(size.toFixed(2)))
  return values + ' (' + sign + magnitude + '%)'
}

function alertItem(item: Alert, zh: boolean) {
  return h(
    'li',
    { key: item.id, 'data-architecture-alert': item.id },
    h('strong', null, states[item.state][zh ? 0 : 1]),
    ' · ',
    item.kind,
    ' · ',
    h('code', { title: item.id }, item.object),
    item.changes.map((change) => h('div', { key: change.key }, changeText(change, zh))),
  )
}

export function commitAlerts(alerts: Alerts, head: string | null, zh: boolean) {
  const title = h(
    'strong',
    null,
    zh ? '本次提交风险变化 ' : 'Risk changes in this commit ',
    h('code', { title: head ?? undefined }, shortCommitId(head)),
  )
  if (!alerts.comparable)
    return h(
      'p',
      { className: 'flb-arch-notice', 'data-architecture-alerts': 'unavailable' },
      title,
      zh
        ? ' · 缺少可比的第一父提交，暂时无法判断增量。'
        : ' · No comparable first parent. Risk changes are unavailable.',
    )
  const lang = zh ? 0 : 1
  const counts = [
    states.new[lang] + ' ' + alerts.added,
    states.worsening[lang] + ' ' + alerts.worsened,
    states.reappeared[lang] + ' ' + alerts.reappeared,
    (zh ? '消除 ' : 'Resolved ') + alerts.resolved,
    (zh ? '不可比 ' : 'Incomparable ') + alerts.incomparable,
  ].join(' · ')
  const hasAlerts = alerts.items.length > 0
  return h(
    'section',
    { 'data-architecture-alerts': 'delta', style: { overflowWrap: 'anywhere' } },
    h(
      'div',
      { className: 'flb-arch-controls' },
      title,
      h('span', null, zh ? '相对第一父提交' : 'Compared with first parent'),
    ),
    hasAlerts
      ? h(
          'details',
          { className: 'flb-rel-evidence flb-arch-guide' },
          h('summary', null, counts),
          h(
            'ul',
            null,
            alerts.items.map((item) => alertItem(item, zh)),
          ),
        )
      : h('p', { className: 'flb-arch-description' }, counts),
  )
}
