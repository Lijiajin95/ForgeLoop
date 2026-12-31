import { ReactRuntime, h } from './runtime'

interface Review {
  readonly ruleEligible?: boolean
  readonly ruleImplementation?: boolean
  readonly ruleAttribution?: boolean
  readonly id: string
  readonly version: number
  readonly path: string
  readonly target: string
  readonly status: string
  readonly action: string
  readonly revision: number
  readonly digest: string
  readonly component: string
  readonly capability: string
  readonly reason: string
  readonly reviewedAt: string | null
}

interface Summary {
  readonly multiFileRules?: number
  readonly candidates: readonly Review[]
  readonly confirmed: number
  readonly componentsPerCapability: number | null
  readonly capabilitiesPerComponent: number | null
}

function isSummary(value: unknown): value is Summary {
  return (
    typeof value === 'object' &&
    value !== null &&
    'candidates' in value &&
    Array.isArray(value.candidates) &&
    'confirmed' in value &&
    typeof value.confirmed === 'number'
  )
}

interface Props {
  reader: Reader
  commit: string
  zh: boolean
}

export function SemanticReview(props: Props) {
  const [open, setOpen] = ReactRuntime.useState(false)
  return h(
    'details',
    {
      className: 'flb-arch-guide',
      'data-semantic-review': true,
      onToggle: (event: React.SyntheticEvent<HTMLDetailsElement>) =>
        setOpen(event.currentTarget.open),
    },
    h('summary', null, props.zh ? '审阅和修订映射' : 'Review and revise mappings'),
    open ? h(ReviewPanel, props) : null,
  )
}

async function send(props: Props, change: Record<string, unknown>) {
  const response = await props.reader.read('architecture-semantic-review', {
    commit: props.commit,
    ...change,
  })
  if (!isSummary(response)) throw new Error('Invalid review response')
  return response
}

function reviewSummary(zh: boolean, summary: Summary) {
  return h(
    'div',
    null,
    h(
      'p',
      null,
      zh
        ? '按当前 Web 会话记录复核，仅用于架构映射，不会批准需求或验收交付。下方显示最新复核结果，历史读数仅使用提交时已确认的关系。'
        : 'Reviews are attributed to the Web session and affect only architecture mappings. They cannot approve requirements or accept a delivery. This view reflects the latest reviews. Historical readings use evidence available at commit time.',
    ),
    h(
      'p',
      { role: 'status' },
      zh ? '已确认关系 ' : 'Confirmed mappings ',
      String(summary.confirmed),
      ' · ',
      zh ? '多文件实现的规则 ' : 'Rules with multiple files ',
      String(summary.multiFileRules ?? '—'),
      ' · ',
      zh ? '每项能力涉及组件 ' : 'Components per capability ',
      summary.componentsPerCapability?.toFixed(2) ?? '—',
      ' · ',
      zh ? '每组件承担能力 ' : 'Capabilities per component ',
      summary.capabilitiesPerComponent?.toFixed(2) ?? '—',
    ),
  )
}

function ReviewPanel(props: Props) {
  const { zh, reader, commit } = props
  const [summary, setSummary] = ReactRuntime.useState<Summary | null>(null)
  const [error, setError] = ReactRuntime.useState('')
  const [selected, setSelected] = ReactRuntime.useState('')
  const [busy, setBusy] = ReactRuntime.useState(false)
  const [query, setQuery] = ReactRuntime.useState('')
  ReactRuntime.useEffect(() => {
    let active = true
    void send({ zh, reader, commit }, { action: 'list' }).then(
      (next) => {
        if (active) setSummary(next)
      },
      (reason: unknown) => {
        if (active) setError(String(reason))
      },
    )
    return () => {
      active = false
    }
  }, [zh, reader, commit])
  const save = (change: Record<string, unknown>) => {
    setBusy(true)
    setError('')
    void send(props, change)
      .then(setSummary, (reason: unknown) => setError(String(reason)))
      .finally(() => setBusy(false))
  }
  if (!summary || summary.candidates.length === 0)
    return h(
      'p',
      { role: 'status' },
      error || (zh ? '等待可复核的关系' : 'Waiting for reviewable citations'),
    )
  const needle = query.trim().toLowerCase()
  const rows = summary.candidates.filter((row) =>
    [row.id, row.path, row.target].join(' ').toLowerCase().includes(needle),
  )
  const item = rows.find((row) => row.digest === selected) ?? rows[0]
  const placeholder = zh ? '搜索条目或文件路径' : 'Search entries or file paths'
  const filters = h(
    'div',
    { className: 'flb-arch-controls' },
    h('input', {
      type: 'search',
      value: query,
      disabled: busy,
      placeholder,
      'aria-label': placeholder,
      onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
        setQuery(e.currentTarget.value)
        setError('')
      },
    }),
    h(
      'span',
      { 'aria-live': 'polite' },
      String(rows.length),
      ' / ',
      String(summary.candidates.length),
    ),
  )
  if (!item)
    return h(
      'div',
      null,
      reviewSummary(zh, summary),
      filters,
      h('p', { role: 'status' }, zh ? '无匹配关系' : 'No matching mappings'),
    )
  const label = (row: Review) =>
    row.status === 'stale'
      ? zh
        ? '已失效'
        : 'Stale'
      : row.action === 'reject'
        ? zh
          ? '已驳回'
          : 'Rejected'
        : row.action === 'confirm'
          ? zh
            ? '已确认'
            : 'Confirmed'
          : row.status === 'draft'
            ? zh
              ? '草稿'
              : 'Draft'
            : zh
              ? '待复核'
              : 'Pending'
  return h(
    'div',
    null,
    reviewSummary(zh, summary),
    filters,
    h(
      'select',
      {
        style: { maxWidth: '100%' },
        'aria-label': zh ? '选择关系' : 'Select mapping',
        value: item.digest,
        disabled: busy,
        onChange: (e: React.ChangeEvent<HTMLSelectElement>) => {
          setSelected(e.currentTarget.value)
          setError('')
        },
      },
      rows.map((row) =>
        h(
          'option',
          { key: row.digest, value: row.digest },
          label(row) + ' · ' + row.id + ' v' + row.version + ' → ' + row.path,
        ),
      ),
    ),
    item.status === 'stale'
      ? h(
          'p',
          null,
          zh ? '需求版本已变化，请重新评估。' : 'Requirement version changed. Evaluate again.',
        )
      : h(Decision, { key: item.digest + ':' + item.revision, item, zh, busy, save }),
    error ? h('p', { role: 'alert' }, error) : null,
  )
}

function ruleChoice(confirm: boolean, implemented: boolean, direct: boolean) {
  if (!confirm || !implemented) return {}
  return { ruleImplementation: true, ...(direct ? { ruleAttribution: true } : {}) }
}

function Decision({
  item,
  zh,
  save,
  busy,
}: {
  item: Review
  zh: boolean
  busy: boolean
  save: (change: Record<string, unknown>) => void
}) {
  const [target, file] = ReactRuntime.useState(item.target)
  const [component, group] = ReactRuntime.useState(item.component)
  const [capability, cap] = ReactRuntime.useState(item.capability)
  const [reason, note] = ReactRuntime.useState('')
  const [asRule, setRule] = ReactRuntime.useState(item.ruleImplementation === true)
  const [direct, setDirect] = ReactRuntime.useState(item.ruleAttribution === true)
  const field = (label: string, value: string, write: (value: string) => void) =>
    h(
      'label',
      null,
      label,
      h('input', {
        disabled: busy,
        value,
        onChange: (e: React.ChangeEvent<HTMLInputElement>) => write(e.currentTarget.value),
      }),
    )
  const button = (action: 'confirm' | 'reject', label: string, disabled: boolean) =>
    h(
      'button',
      {
        type: 'button',
        className: 'flb-refresh',
        disabled: disabled || busy || reason.trim() === '',
        onClick: () =>
          save({
            action,
            ...ruleChoice(action === 'confirm', asRule, direct),
            target,
            component,
            capability,
            reason,
            digest: item.digest,
            revision: item.revision,
          }),
      },
      label,
    )
  return h(
    'div',
    null,
    item.reviewedAt !== null ? h('p', null, item.reviewedAt, ' · ', item.reason) : null,
    item.status === 'draft'
      ? h(
          'p',
          null,
          zh
            ? '草稿仅可驳回候选关系。确认前需先在需求库核实条目。'
            : 'Only rejection is available for drafts. Confirm the requirement in the library first.',
        )
      : null,
    h(
      'div',
      { className: 'flb-arch-controls' },
      field(zh ? '实现文件' : 'Implementation file', target, file),
      field(zh ? '组件' : 'Component', component, group),
      field(zh ? '业务能力' : 'Capability', capability, (value) => {
        cap(value)
        setDirect(false)
      }),
      field(zh ? '复核依据' : 'Review reason', reason, note),
    ),
    item.ruleEligible === true
      ? h(
          'label',
          { className: 'flb-rel-note' },
          h('input', {
            type: 'checkbox',
            disabled: busy,
            checked: asRule,
            onChange: () => {
              setRule(!asRule)
              setDirect(false)
            },
          }),
          zh ? '此文件实现了该规则' : 'This file implements the rule',
          ' · ',
          item.id,
          ' v',
          String(item.version),
          h(
            'p',
            null,
            zh
              ? '仅在核实文件中的规则判断后勾选。至少两个不同文件实现同一规则，才能检查重复条件。共同修改不足以证明重复。'
              : 'Check only after verifying the rule in this file. Duplicate detection needs two distinct implementations of the same rule. Changing together is insufficient.',
          ),
        )
      : null,
    directControl({ zh, busy, asRule, direct, setDirect }),
    h(
      'div',
      { className: 'flb-card-actions' },
      button(
        'confirm',
        zh ? '确认映射' : 'Confirm mapping',
        item.status !== 'confirmed' || [target, component, capability].some((v) => v.trim() === ''),
      ),
      button('reject', zh ? '驳回映射' : 'Reject mapping', item.action === 'reject'),
    ),
  )
}

function directControl({
  zh,
  busy,
  asRule,
  direct,
  setDirect,
}: {
  zh: boolean
  busy: boolean
  asRule: boolean
  direct: boolean
  setDirect: (value: boolean) => void
}) {
  return asRule
    ? h(
        'label',
        { className: 'flb-rel-note' },
        h('input', {
          type: 'checkbox',
          checked: direct,
          disabled: busy,
          onChange: () => setDirect(!direct),
        }),
        zh ? '该规则直接归属此能力' : 'This rule belongs directly to this capability',
        h(
          'p',
          null,
          zh
            ? '确认规则的业务归属后再勾选。仅实现公共校验时请留空。'
            : 'Select only for confirmed ownership. Leave unchecked for shared validation.',
        ),
      )
    : null
}
