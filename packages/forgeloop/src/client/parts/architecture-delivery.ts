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

function baselineReason(reason: unknown, zh: boolean) {
  const reasons: Record<string, readonly [string, string]> = {
    'baseline-not-captured': ['历史记录未采集基线', 'No baseline in archive'],
    'baseline-digest-mismatch': ['基线摘要不匹配', 'Baseline digest mismatch'],
    'missing-git-tree': ['缺少 Git 源码树', 'Git tree missing'],
    'missing-architecture-policy': ['快照缺少架构契约', 'Architecture policy missing'],
    'unreadable-policy': ['无法读取架构契约', 'Policy unreadable'],
    'evaluator-unavailable': ['评估器不可用', 'Evaluator unavailable'],
    'governance-mismatch': ['检查器或契约与配置不匹配', 'Checker or policy mismatch'],
    'snapshot-or-policy-mismatch': ['提交或契约不匹配', 'Commit or policy mismatch'],
    'incomplete-graph': ['扫描未覆盖全部模块', 'Incomplete graph'],
    'baseline-collection-failed': ['基线采集失败', 'Baseline capture failed'],
    'invalid-baseline-graph': ['基线依赖图无效', 'Invalid graph'],
    'invalid-baseline-identity': ['基线身份无效', 'Invalid baseline identity'],
  }
  return reasons[text(reason)]?.[zh ? 0 : 1] ?? text(reason)
}

function baselineLinks(raw: unknown, label: string, short: boolean) {
  if (!Array.isArray(raw) || raw.length === 0) return null
  return h(
    'p',
    null,
    label,
    raw.map((id: unknown) => h('span', { key: text(id) }, ' ', short ? identity(id) : text(id))),
  )
}

function baselineView(b: Fact, zh: boolean) {
  const label = (cn: string, en: string) => (zh ? cn : en)
  const pc = b['propagationCost']
  const changed =
    typeof b['snapshotTree'] === 'string' &&
    typeof b['baselineTree'] === 'string' &&
    b['snapshotTree'] !== b['baselineTree']
  const observed =
    b['status'] === 'measured' &&
    typeof pc === 'number' &&
    Number.isFinite(pc) &&
    pc >= 0 &&
    pc <= 1
  return h(
    'details',
    {
      key: JSON.stringify([
        b['requirementVersion'],
        b['planVersion'],
        b['baselineCommit'],
        b['snapshotCommit'],
      ]),
      'data-execution-baseline': true,
    },
    h(
      'summary',
      null,
      label('开发前架构 · 需求 v', 'Pre-development architecture · Requirement v'),
      text(b['requirementVersion']),
      label(' · 方案 v', ' · Plan v'),
      text(b['planVersion']),
      ' · ',
      observed ? 'PC ' + (pc * 100).toFixed(2) + '%' : baselineReason(b['reason'], zh),
    ),
    h(
      'p',
      null,
      label('基线提交 ', 'Baseline '),
      identity(b['baselineCommit']),
      label(' · 执行快照 ', ' · Execution snapshot '),
      identity(b['snapshotCommit']),
    ),
    changed
      ? h(
          'p',
          null,
          label(
            '执行快照与基线源码不同，指标按执行快照计算。',
            'Execution tree differs from baseline. Metrics use the execution snapshot.',
          ),
        )
      : null,
    observed
      ? h(
          'p',
          null,
          label('模块 ', 'Modules '),
          text(b['modules']),
          label(' · 依赖边 ', ' · Edges '),
          text(b['edges']),
          label(' · 可达对（含自身） ', ' · Reachable pairs (including self) '),
          text(b['reachablePairs']),
          ' / ',
          text(b['modules']),
          '² · ',
          formatMoment(text(b['measuredAt'])),
        )
      : null,
    baselineLinks(b['taskIds'], label('任务', 'Tasks'), false),
    baselineLinks(b['candidateIds'], label('候选', 'Candidates'), true),
    baselineLinks(b['commitShas'], label('提交', 'Commits'), true),
    observed
      ? h(
          'p',
          null,
          label('源码树 ', 'Trees '),
          identity(b['baselineTree']),
          ' → ',
          identity(b['snapshotTree']),
          label(' · 契约 ', ' · Policy '),
          identity(b['policySha256']),
          label(' · 检查器 ', ' · Checker '),
          identity(b['checkerSha256']),
          label(' · 度量 ', ' · Measurement '),
          identity(b['measurementSha256']),
        )
      : null,
  )
}

function readings(values: readonly [string, string][]) {
  return h(
    'dl',
    { className: 'flb-arch-values' },
    values.map(([name, value]) =>
      h('div', { key: name }, h('dt', null, name), h('dd', null, value)),
    ),
  )
}

function governanceSummary(raw: unknown, zh: boolean) {
  if (!record(raw)) return null
  const label = (cn: string, en: string) => (zh ? cn : en)
  const attr = { 'data-architecture-governance': true }
  if (raw['requirements'] === 0)
    return h(
      'p',
      attr,
      zh
        ? '该时段受理的需求中，没有产生候选的需求。'
        : 'No requirements received in this window produced candidates.',
    )
  const count = (key: string) => text(raw[key])
  return h(
    'section',
    attr,
    h('h4', null, label('验证成本 · 按需求受理时间', 'Verification costs by intake date')),
    readings([
      [label('有候选的需求', 'Requirements with candidates'), count('requirements')],
      [label('已提交', 'Committed'), count('delivered')],
      [label('验证尝试', 'Attempts'), count('attempts')],
      [label('验证阻断', 'Verification blocks'), count('blocked')],
      [label('终审阻断', 'Review blocks'), count('reviewBlocks')],
      [label('成本已测', 'Measured'), count('measured') + '/' + count('requirements')],
    ]),
    readings([
      [label('命令执行', 'Executed'), count('executed')],
      [label('命令复用', 'Reused'), count('reused')],
      [label('命令累计耗时', 'Total command time'), seconds(raw['commandMs'])],
      [label('复验命令耗时', 'Repeat command time'), seconds(raw['repeatMs'])],
      [label('受理至提交中位数', 'Median lead time'), seconds(raw['medianLeadMs'])],
      [label('受理至提交 P90', 'P90 lead time'), seconds(raw['p90LeadMs'])],
      [label('耗时样本', 'Lead time samples'), count('leadSamples')],
    ]),
    h(
      'p',
      { className: 'flb-arch-description' },
      zh
        ? '仅统计产生候选的需求。复验耗时累计每个需求从第二次验证起实际执行的命令，排除复用，不能据此归因于架构问题。缺少证据时显示 —。'
        : 'Only requirements with candidates are included. Lead time runs from intake to commit. Repeat time counts executed commands after each requirement’s first attempt, excluding reuse. It does not establish an architectural cause. A dash indicates missing evidence.',
    ),
  )
}

function eventSummary(raw: unknown, zh: boolean) {
  if (!record(raw)) return null
  return h(
    'section',
    { 'data-architecture-events': true },
    h('h4', null, zh ? '业务记录 · 按事件发生时间' : 'Records by event time'),
    h(
      'p',
      { className: 'flb-arch-description' },
      zh
        ? '统计窗口内新增或更新的记录，包含更早受理的需求。'
        : 'Counts records created or updated in this window, including earlier requirements.',
    ),
    readings([
      [zh ? '任务' : 'Tasks', text(raw['tasks'])],
      [zh ? '候选' : 'Candidates', text(raw['candidates'])],
      [zh ? '验证' : 'Verifications', text(raw['verifications'])],
      [zh ? '终审' : 'Reviews', text(raw['reviews'])],
      [zh ? '构建' : 'Builds', text(raw['builds'])],
      [zh ? '部署' : 'Deployments', text(raw['deployments'])],
      [zh ? '提交' : 'Commits', text(raw['commits'])],
    ]),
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
    rows(item['baselines']).map((b) => baselineView(b, zh)),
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
    governanceSummary(state.data['governance'], zh),
    eventSummary(state.data['events'], zh),
    items.length > 0 && record(state.data['events'])
      ? h('h4', null, zh ? '需求明细 · 按受理时间' : 'Requirements by intake date')
      : null,
    items.map((item) => itemView(item, zh, props.onOpen)),
    excluded.map((row) =>
      h('p', { key: text(row['id']) }, text(row['id']), ' · ', text(row['reason'])),
    ),
  )
}
