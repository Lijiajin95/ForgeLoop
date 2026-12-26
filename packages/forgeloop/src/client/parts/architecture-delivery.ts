import { ReactRuntime, h } from './runtime'
import { shortCommitId, formatMoment } from './shared'

type Fact = Record<string, unknown>
function record(input: unknown): input is Fact {
  return input !== null && typeof input === 'object' && !Array.isArray(input)
}
function rows(input: unknown): Fact[] {
  return Array.isArray(input) ? input.filter(record) : []
}
function text(raw: unknown) {
  return typeof raw === 'string' || typeof raw === 'number' ? String(raw) : '—'
}
function seconds(raw: unknown) {
  return typeof raw === 'number' ? (raw / 1000).toFixed(1) + ' s' : '—'
}
function identity(raw: unknown) {
  if (typeof raw !== 'string') return '—'
  return h('code', { title: raw }, shortCommitId(raw))
}

function timeline(item: Fact, zh: boolean) {
  const attempts = rows(item['verification'])
  const reviews = rows(item['reviews'])
  return h(
    'ol',
    null,
    attempts.map((attempt) => {
      const commands = attempt['commands']
      const linked = reviews.filter((row) => row['attempt'] === attempt['id'])
      return h(
        'li',
        { key: text(attempt['id']) },
        formatMoment(text(attempt['at'])),
        ' · ',
        identity(attempt['candidate']),
        ' · ',
        text(attempt['verdict']),
        typeof attempt['failure'] === 'string' && attempt['failure'] !== ''
          ? ' · ' + text(attempt['failure'])
          : null,
        record(commands) ? ' · ' + seconds(commands['ms']) : null,
        linked.map((review) =>
          h(
            'div',
            { key: text(review['digest']) },
            zh ? '终审 ' : 'Review ',
            text(review['verdict']),
            ' · ',
            text(review['kind']),
          ),
        ),
        h(
          'details',
          null,
          h('summary', null, zh ? '证据身份' : 'Evidence'),
          h('code', null, text(attempt['id'])),
          h('p', null, text(attempt['digest'])),
        ),
      )
    }),
  )
}

function itemView(item: Fact, zh: boolean, onOpen: (id: string) => void) {
  const id = text(item['id'])
  const files = item['files']
  const summary = [
    [
      zh ? '不同候选 / 记录' : 'Distinct / recorded candidates',
      text(item['candidates']) + ' / ' + text(item['candidateRecords']),
    ],
    [
      zh ? '验证尝试 / 阻断' : 'Attempts / blocked',
      text(item['attempts']) + ' / ' + text(item['blockedAttempts']),
    ],
    [
      zh ? '命令执行 / 复用' : 'Commands executed / reused',
      text(item['executed']) + ' / ' + text(item['reused']),
    ],
    [zh ? '命令累计耗时' : 'Cumulative command time', seconds(item['commandMs'])],
    [zh ? '受理至首次候选' : 'First candidate', seconds(item['candidateLeadMs'])],
    [zh ? '受理至提交' : 'Time to commit', seconds(item['leadMs'])],
    [zh ? '受理至构建' : 'Time to build', seconds(item['buildLeadMs'])],
  ]
  return h(
    'details',
    { key: id, className: 'flb-arch-guide' },
    h(
      'summary',
      null,
      id,
      ' · ',
      text(item['status']),
      ' · ',
      formatMoment(text(item['createdAt'])),
    ),
    h(
      'dl',
      { className: 'flb-arch-values' },
      summary.map(([name, value]) =>
        h('div', { key: name }, h('dt', null, name), h('dd', null, value)),
      ),
    ),
    rows(item['tasks']).map((task) =>
      h(
        'p',
        { key: text(task['plan']) + ':' + text(task['task']) },
        text(task['task']),
        ' · ',
        text(task['state']),
        ' · ',
        text(task['seconds']),
        ' s',
      ),
    ),
    timeline(item, zh),
    rows(item['commitHistory']).map((commit) =>
      h(
        'p',
        { key: text(commit['commit']) },
        identity(commit['candidate']),
        ' → ',
        identity(commit['commit']),
      ),
    ),
    Array.isArray(files)
      ? h(
          'ul',
          null,
          files.map((path: unknown) => h('li', { key: text(path) }, text(path))),
        )
      : null,
    h(
      'button',
      { type: 'button', className: 'flb-refresh', onClick: () => onOpen(id) },
      zh ? '打开需求' : 'Open requirement',
    ),
  )
}

interface Props {
  reader: Reader
  t: Translator
  window: string
  revision: string
  onOpen: (id: string) => void
}
export function ArchitectureDelivery(props: Props) {
  const zh = props.t('reliability.architecture.catalogLanguage') === 'zh'
  const [open, setOpen] = ReactRuntime.useState(false)
  return h(
    'details',
    {
      className: 'flb-rel-evidence',
      'data-architecture-delivery': true,
      onToggle: (event: React.SyntheticEvent<HTMLDetailsElement>) =>
        setOpen(event.currentTarget.open),
    },
    h('summary', null, zh ? '需求交付与验证成本' : 'Delivery and verification costs'),
    open ? h(DeliveryDetails, { ...props, zh, key: props.window }) : null,
  )
}
function DeliveryDetails(props: Props & { zh: boolean }) {
  const { reader, window, revision, zh } = props
  const [state, set] = ReactRuntime.useState<{
    data?: Fact
    error?: string
    reader: Reader
  } | null>(null)
  ReactRuntime.useEffect(() => {
    const controller = new AbortController()
    void reader
      .read('architecture-delivery', { window }, controller.signal)
      .then((value) => {
        if (controller.signal.aborted) return
        if (!record(value)) throw new Error('Invalid delivery data')
        set({ reader, data: value })
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) set({ reader, error: String(error) })
      })
    return () => controller.abort()
  }, [reader, window, revision])
  if (!state || state.reader !== reader)
    return h('p', { role: 'status' }, zh ? '读取中…' : 'Loading…')
  if (!state.data) return h('p', { role: 'alert' }, state.error)
  const items = rows(state.data['items']),
    excluded = rows(state.data['exclusions'])
  const committed = items.filter((item) => item['committed'] === true).length
  return h(
    'section',
    null,
    h(
      'p',
      null,
      zh
        ? '按需求受理时间筛选，显示截至读取时的状态。命令时长为累计值。'
        : 'Filtered by intake date. Status is current. Command time is cumulative.',
    ),
    h(
      'p',
      null,
      zh ? '已提交 / 可核验需求 ' : 'Committed / verified records ',
      items.length ? committed + ' / ' + items.length : '—',
      ' · ',
      zh ? '排除 ' : 'Excluded ',
      excluded.length,
    ),
    items.map((item) => itemView(item, zh, props.onOpen)),
    excluded.map((row) =>
      h('p', { key: text(row['id']) }, text(row['id']), ' · ', text(row['reason'])),
    ),
  )
}
