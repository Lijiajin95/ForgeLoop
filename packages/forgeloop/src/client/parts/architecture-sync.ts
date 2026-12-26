import { h } from './runtime'
import { Chip, formatMoment, hasText, shortCommitId } from './shared'

type Sync = ReliabilityContract.ArchitectureSyncView

const phases = {
  queued: ['等待采集', 'Queued'],
  scan: ['扫描提交', 'Scanning commits'],
  history: ['计算历史窗口', 'Computing history'],
  publish: ['保存结果', 'Saving results'],
  ready: ['采集完成', 'Collection complete'],
  failed: ['采集失败', 'Collection failed'],
} as const

function elapsed(sync: Sync, zh: boolean) {
  const ms =
    sync.elapsedMs ??
    (hasText(sync.startedAt) ? Date.parse(sync.updatedAt) - Date.parse(sync.startedAt) : NaN)
  if (!Number.isFinite(ms) || ms < 0) return null
  const tenths = Math.round(ms / 100)
  const minutes = Math.floor(tenths / 600)
  const rest = (tenths % 600) / 10
  const prefix = minutes > 0 ? String(minutes) + (zh ? ' 分 ' : ' min ') : ''
  return h('span', null, (zh ? '耗时 ' : 'Elapsed ') + prefix + rest + (zh ? ' 秒' : ' s'))
}

function cache({ cacheHits, cacheTotal }: Sync, zh: boolean) {
  if (
    cacheHits === undefined ||
    cacheTotal === undefined ||
    cacheTotal <= 0 ||
    cacheHits < 0 ||
    cacheHits > cacheTotal
  )
    return null
  const rate = Math.round((100 * cacheHits) / cacheTotal)
  return h(
    'span',
    null,
    (zh ? '快照缓存命中 ' : 'Snapshot cache hits ') +
      cacheHits +
      '/' +
      cacheTotal +
      ' (' +
      rate +
      '%)',
  )
}

function timestamp(sync: Sync, zh: boolean) {
  const time = (label: string, value: string) =>
    h('time', { dateTime: value, title: value }, label + ' ' + formatMoment(value))
  if (sync.state === 'failed' && hasText(sync.nextAt))
    return time(zh ? '下次重试' : 'Next retry', sync.nextAt)
  if (hasText(sync.lastSuccessAt)) return time(zh ? '上次成功' : 'Last success', sync.lastSuccessAt)
  return time(zh ? '更新于' : 'Updated', sync.updatedAt)
}

export function mainlineStatus(sync: Sync, zh: boolean) {
  const { head, state, complete, total, error } = sync
  const pending = Math.max(0, total - complete)
  const tone = state === 'failed' ? 'error' : state === 'ready' ? 'success' : 'brand'
  return h(
    'div',
    {
      className: 'flb-arch-controls flb-arch-observed-meta',
      'data-architecture-sync': state,
      role: 'status',
      style: { alignItems: 'baseline', gap: '2px 12px', overflowWrap: 'anywhere' },
    },
    h('span', null, zh ? '主线 ' : 'Mainline ', h('code', { title: head }, shortCommitId(head))),
    h(Chip, { tone }, phases[state][zh ? 0 : 1]),
    h(
      'span',
      {
        title: zh
          ? '按第一父链核对基础指标、函数、风险、语义和七个时间窗口。场景验收和人工映射另计。'
          : 'Checks code, functions, risks, semantic analysis and seven windows along the first-parent chain. Scenario acceptance and manual mapping reviews are tracked separately.',
      },
      zh ? '最近 ' + total + ' 次提交' : total === 1 ? 'Last commit' : 'Last ' + total + ' commits',
      zh ? ' · 源码明细完整 ' : ' · Code metrics · Complete ',
      complete + '/' + total,
      zh ? ' · 待补 ' : ' · Pending ',
      pending,
    ),
    elapsed(sync, zh),
    cache(sync, zh),
    timestamp(sync, zh),
    hasText(error)
      ? h(
          'span',
          { className: 'flb-arch-notice', title: error },
          error.replace(/\b([a-f\d]{8})(?:[a-f\d]{32}|[a-f\d]{56})\b/gi, '$1'),
        )
      : null,
  )
}
