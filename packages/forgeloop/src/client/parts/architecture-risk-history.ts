import { h, ReactRuntime } from './runtime'
import { shortCommitId } from './shared'

type History = ReliabilityContract.ArchitectureRiskHistory
type Instance = History['instances'][number]
const labels: Readonly<Record<string, readonly [string, string]>> = {
  observed: ['起点已见', 'Present at start'],
  new: ['新增', 'New'],
  persisting: ['持续', 'Persisting'],
  worsening: ['指标升高', 'Increased'],
  improving: ['指标降低', 'Decreased'],
  mixed: ['指标变化方向不一', 'Mixed changes'],
  resolved: ['消除事件', 'Resolutions'],
  reappeared: ['复发', 'Recurrences'],
  incomparable: ['不可比', 'Incomparable'],
  unobserved: ['未观测', 'Unobserved'],
}

function commit(sha: string | null) {
  return sha === null ? '—' : h('code', { title: sha }, shortCommitId(sha))
}

function historyRow(item: Instance, events: History['events'], lang: 0 | 1) {
  return h(
    'details',
    { key: item.id, className: 'flb-arch-guide', 'data-risk-history-id': item.id },
    h(
      'summary',
      null,
      item.kind,
      ' · ',
      item.object,
      ' · ',
      labels[item.state]?.[lang] ?? item.state,
    ),
    h(
      'p',
      null,
      lang === 0 ? '窗口内首次观测 ' : 'First observed ',
      commit(item.first),
      item.leftTruncated
        ? lang === 0
          ? '（起点或中断前历史未知）'
          : ' (earlier history unknown)'
        : '',
      lang === 0 ? ' · 最后活跃 ' : ' · Last active ',
      commit(item.last),
      item.rightTruncated
        ? lang === 0
          ? '（截至所选版本仍活跃）'
          : ' (still active at cutoff)'
        : '',
    ),
    h(
      'p',
      null,
      lang === 0 ? '当前连续活跃提交 ' : 'Consecutive active commits ',
      String(item.activeCommits),
      ' · ',
      lang === 0 ? '复发 ' : 'Recurrences ',
      String(item.recurrences),
    ),
    h(
      'ol',
      null,
      events.map((event) =>
        h(
          'li',
          { key: event.commit },
          commit(event.commit),
          ' · ',
          labels[event.state]?.[lang] ?? event.state,
          ...event.changes.map((change) =>
            h(
              'span',
              { key: change.key },
              ' · ',
              change.key,
              ' ',
              String(change.before),
              ' → ',
              String(change.after),
            ),
          ),
        ),
      ),
    ),
  )
}

export function RiskHistoryPanel(props: { t: Translator; history: History }) {
  const lang = props.t('reliability.architecture.catalogLanguage') === 'zh' ? 0 : 1
  const { history } = props
  const [query, setQuery] = ReactRuntime.useState('')
  const [filter, setFilter] = ReactRuntime.useState('')
  const needle = query.trim().toLowerCase()
  const events = new Map<string, History['events']>()
  for (const event of history.events) {
    const group = events.get(event.id) ?? []
    events.set(event.id, [...group, event])
  }
  const matching = history.instances.filter(
    (row) =>
      [row.id, row.kind, row.object].some((field) => field.toLowerCase().includes(needle)) &&
      (!filter || events.get(row.id)?.some((event) => event.state === filter) === true),
  )
  const label = lang === 0 ? '按风险、文件或函数搜索' : 'Search risks, files or functions'
  const all = lang === 0 ? '所有事件' : 'All events'
  return h(
    'section',
    { 'data-p1-risk-history': 'true' },
    h('h5', null, lang === 0 ? '截至所选提交的风险变化' : 'Risk changes through selected commit'),
    h(
      'p',
      { className: 'flb-rel-note' },
      lang === 0
        ? '按第一父提交比较。窗口起点已有的风险单列。消除只计可核实的活跃到解除转换，指标升降仅描述观测值。'
        : 'Compared along first-parent history. Risks present at the start are counted separately. Only verified active-to-resolved transitions count as resolutions. Trends refer to measured values.',
    ),
    h(
      'p',
      null,
      Object.entries(history.counts)
        .map(([key, count]) => (labels[key]?.[lang] ?? key) + ' ' + count)
        .join(' · '),
    ),
    h(
      'div',
      { className: 'flb-arch-controls' },
      h('input', {
        type: 'search',
        'aria-label': label,
        placeholder: label,
        value: query,
        onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
          setQuery(event.currentTarget.value),
      }),
      h(
        'select',
        {
          'aria-label': all,
          value: filter,
          onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
            setFilter(event.currentTarget.value),
        },
        h('option', { value: '' }, all),
        Object.keys(history.counts).map((key) =>
          h('option', { key, value: key }, labels[key]?.[lang] ?? key),
        ),
      ),
    ),
    h(
      'details',
      { className: 'flb-arch-guide', open: !!query || !!filter },
      h(
        'summary',
        null,
        lang === 0 ? '风险历程 ' : 'Risk timelines ',
        String(matching.length),
        ' / ',
        String(history.instances.length),
      ),
      ...matching.map((row) => historyRow(row, events.get(row.id) ?? [], lang)),
    ),
  )
}
