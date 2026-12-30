import { describe, expect, it, vi } from 'vitest'
import { SemanticReview } from '../src/client/parts/architecture-semantic-review'
import { initReactRuntime } from '../src/client/parts/runtime'
import { createReader } from '../src/client/parts/part-03'

type Props = Record<string, unknown> & {
  onToggle?: (event: { currentTarget: { open: boolean } }) => void
  onChange?: (event: { currentTarget: { value: string } }) => void
  onClick?: () => void
}
type Node = { tag: string; props: Props; text: string }
type Effect = { deps: readonly unknown[]; cleanup: () => void }

const commit = 'a'.repeat(40)
const endpoint = 'architecture-semantic-review'
const row = {
  id: 'rules.source',
  version: 3,
  path: 'src/from.ts',
  target: 'src/from.ts',
  status: 'confirmed',
  action: 'pending',
  revision: 0,
  digest: 'd'.repeat(64),
  component: '',
  capability: '',
  reason: '',
  reviewedAt: null,
}
const draft = { ...row, digest: 'e'.repeat(64), id: 'draft.source', status: 'draft' }
const stale = { ...row, digest: 'f'.repeat(64), id: 'old.source', status: 'stale' }
const initial = {
  candidates: [row, draft, stale],
  confirmed: 0,
  componentsPerCapability: null,
  capabilitiesPerComponent: null,
}
const reviewedAt = '2026-12-01T12:00:00Z'
const rejected = { ...row, action: 'reject', reason: 'Moved', reviewedAt, revision: 1 }
const correction = {
  target: 'src/to.ts',
  component: 'store',
  capability: 'persist',
  reason: 'Verified against source',
}
const confirmed = { ...rejected, ...correction, action: 'confirm', revision: 2 }

function content(input: unknown): string {
  if (Array.isArray(input)) return input.map(content).join(' ')
  return typeof input === 'string' || typeof input === 'number' ? String(input) : ''
}

function page(zh: boolean, read: Reader['read']) {
  const reader = { ...createReader((key) => key, undefined), read }
  const states = new Map<string, unknown>()
  const effects = new Map<string, Effect>()
  const active = new Set<string>()
  const nodes: Node[] = []
  let scope = 'review'
  let cursor = 0
  let selectedCommit = commit
  const hook = () => scope + ':' + String(cursor++)
  initReactRuntime(() => ({
    createElement(
      tag: string | ((props: Props) => unknown),
      props: Props | null,
      ...children: unknown[]
    ) {
      if (typeof tag === 'function') {
        const outer = scope
        const index = cursor
        scope = tag.name + ':' + String(props?.['key'] ?? '')
        cursor = 0
        const value = tag({ ...props, children })
        scope = outer
        cursor = index
        return value
      }
      const text = content(children).replace(/\s+/g, ' ').trim()
      nodes.push({ tag, props: props ?? {}, text })
      return text
    },
    useState(initialValue: unknown) {
      const key = hook()
      active.add(key)
      if (!states.has(key)) states.set(key, initialValue)
      return [
        states.get(key),
        (next: unknown) => {
          states.set(key, next)
        },
      ]
    },
    useEffect(run: () => () => void, deps: readonly unknown[]) {
      const key = hook()
      active.add(key)
      const previous = effects.get(key)
      if (previous && deps.every((v, i) => v === previous.deps[i])) return
      previous?.cleanup()
      effects.set(key, { deps, cleanup: run() })
    },
  }))
  function render(sha = selectedCommit) {
    selectedCommit = sha
    cursor = 0
    active.clear()
    nodes.length = 0
    const text = content(SemanticReview({ reader, commit: selectedCommit, zh }))
    for (const key of states.keys()) if (!active.has(key)) states.delete(key)
    for (const [key, effect] of effects)
      if (!active.has(key)) {
        effect.cleanup()
        effects.delete(key)
      }
    return text
  }
  function find(tag: string, index = 0) {
    const node = nodes.filter((n) => n.tag === tag && n.props['type'] !== 'search')[index]
    if (!node) throw new Error('Missing ' + tag + ' ' + index)
    return node.props
  }
  function search(value: string) {
    const search = nodes.find((n) => n.props['type'] === 'search')
    if (!search?.props.onChange) throw new Error('Missing mapping search')
    search.props.onChange({ currentTarget: { value } })
    return render()
  }
  function change(value: string, index?: number) {
    const control = index === undefined ? find('select') : find('input', index)
    if (control['disabled'] === true || !control.onChange) throw new Error('Control unavailable')
    control.onChange({ currentTarget: { value } })
    return render()
  }
  function click(index: number) {
    const button = find('button', index)
    if (button['disabled'] === true || !button.onClick) throw new Error('Action unavailable')
    button.onClick()
    return render()
  }
  function toggle(open: boolean) {
    find('details').onToggle?.({ currentTarget: { open } })
    return render()
  }
  async function settle() {
    await new Promise<void>((resolve) => setImmediate(resolve))
    return render()
  }
  return { initial: render(), find, nodes, render, change, click, toggle, settle, search }
}

describe('Review architecture mappings', () => {
  it.each([true, false])(
    'allows review of confirmed evidence only and explains unavailable options (%#)',
    async (zh) => {
      const read = vi.fn<Reader['read']>().mockResolvedValue(initial)
      const ui = page(zh, read)
      expect(ui.initial).toBe(zh ? '审阅和修订映射' : 'Review and revise mappings')
      expect(read).not.toHaveBeenCalled()
      expect(ui.toggle(true)).toContain(
        zh ? '等待可复核的关系' : 'Waiting for reviewable citations',
      )
      expect(read).toHaveBeenCalledWith(endpoint, { commit, action: 'list' })
      const text = await ui.settle()
      expect(text).toContain(
        zh ? '不会批准需求或验收交付' : 'cannot approve requirements or accept a delivery',
      )
      expect(text).toContain(zh ? '已确认关系 0' : 'Confirmed mappings 0')
      expect(text).toContain(zh ? '每项能力涉及组件 —' : 'Components per capability —')
      expect(text).toContain(zh ? '每组件承担能力 —' : 'Capabilities per component —')
      expect(text).toContain(zh ? '待复核 · rules.source v3' : 'Pending · rules.source v3')
      expect(text).toContain(zh ? '草稿 · draft.source' : 'Draft · draft.source')
      expect(text).toContain(zh ? '已失效 · old.source' : 'Stale · old.source')
      expect(ui.find('select')['aria-label']).toBe(zh ? '选择关系' : 'Select mapping')
      for (const label of zh
        ? ['实现文件', '组件', '业务能力', '复核依据', '确认映射', '驳回映射']
        : [
            'Implementation file',
            'Component',
            'Capability',
            'Review reason',
            'Confirm mapping',
            'Reject mapping',
          ])
        expect(text).toContain(label)
      ui.change('  ', 3)
      expect(ui.find('button', 1)['disabled']).toBe(true)
      expect(ui.change(stale.digest)).toContain(
        zh ? '需求版本已变化' : 'Requirement version changed',
      )
      expect(ui.nodes.some((n) => n.tag === 'button')).toBe(false)
      expect(ui.change(draft.digest)).toContain(
        zh ? '草稿仅可驳回' : 'Only rejection is available for drafts',
      )
      ui.change('Not confirmed', 3)
      expect(ui.find('button')['disabled']).toBe(true)
      expect(ui.find('button', 1)['disabled']).toBe(false)
      expect(ui.toggle(false)).toBe(ui.initial)
      expect(read).toHaveBeenCalledTimes(1)
    },
  )

  it.each([true, false])(
    'rejects, corrects and retries a failed save against the latest revision (%#)',
    async (zh) => {
      const pending = Promise.withResolvers<unknown>()
      const read = vi
        .fn<Reader['read']>()
        .mockResolvedValueOnce(initial)
        .mockReturnValueOnce(pending.promise)
        .mockRejectedValueOnce(new Error('write failed'))
        .mockResolvedValueOnce({
          candidates: [confirmed],
          confirmed: 1,
          componentsPerCapability: 1.5,
          capabilitiesPerComponent: 2,
        })
      const ui = page(zh, read)
      ui.toggle(true)
      await ui.settle()
      ui.change('Moved', 3)
      expect(ui.find('button')['disabled']).toBe(true)
      ui.click(1)
      expect(read).toHaveBeenNthCalledWith(2, endpoint, {
        commit,
        action: 'reject',
        digest: row.digest,
        revision: 0,
        target: row.path,
        component: '',
        capability: '',
        reason: 'Moved',
      })
      expect(ui.find('select')['disabled']).toBe(true)
      expect(ui.find('input')['disabled']).toBe(true)
      expect(ui.find('button', 1)['disabled']).toBe(true)
      pending.resolve({ ...initial, candidates: [rejected] })
      const denied = await ui.settle()
      expect(denied).toContain(zh ? '已驳回 · rules.source' : 'Rejected · rules.source')
      expect(denied).toContain(reviewedAt + ' · Moved')
      expect(ui.find('input', 3)['value']).toBe('')
      ui.change(correction.target, 0)
      ui.change(correction.component, 1)
      ui.change(correction.capability, 2)
      expect(ui.find('button')['disabled']).toBe(true)
      ui.change(correction.reason, 3)
      expect(ui.find('button', 1)['disabled']).toBe(true)
      ui.click(0)
      expect(ui.find('button')['disabled']).toBe(true)
      const request = { commit, action: 'confirm', digest: row.digest, revision: 1, ...correction }
      expect(read).toHaveBeenNthCalledWith(3, endpoint, request)
      await ui.settle()
      expect(ui.nodes.find((n) => n.props['role'] === 'alert')?.text).toContain('write failed')
      expect(ui.find('input', 3)['value']).toBe(correction.reason)
      ui.click(0)
      expect(read).toHaveBeenNthCalledWith(4, endpoint, request)
      const saved = await ui.settle()
      expect(saved).not.toContain('write failed')
      expect(saved).toContain(zh ? '已确认 · rules.source' : 'Confirmed · rules.source')
      expect(saved).toContain(zh ? '已确认关系 1' : 'Confirmed mappings 1')
      expect(saved).toContain(zh ? '每项能力涉及组件 1.50' : 'Components per capability 1.50')
      expect(saved).toContain(zh ? '每组件承担能力 2.00' : 'Capabilities per component 2.00')
      expect(ui.find('input')['value']).toBe(correction.target)
      expect(ui.find('input', 3)['value']).toBe('')
    },
  )

  it('shows malformed or failed responses and recovers after reopening', async () => {
    const read = vi.fn<Reader['read']>()
    const ui = page(false, read)
    for (const input of [
      null,
      'bad',
      {},
      { candidates: {} },
      { candidates: [] },
      { candidates: [], confirmed: '0' },
    ]) {
      read.mockResolvedValueOnce(input)
      ui.toggle(true)
      expect(await ui.settle()).toContain('Invalid review response')
      ui.toggle(false)
    }
    read
      .mockRejectedValueOnce(new Error('read denied'))
      .mockResolvedValueOnce({ ...initial, candidates: [] })
      .mockResolvedValueOnce(initial)
    ui.toggle(true)
    expect(await ui.settle()).toContain('read denied')
    ui.toggle(false)
    ui.toggle(true)
    expect(await ui.settle()).toContain('Waiting for reviewable citations')
    ui.toggle(false)
    ui.toggle(true)
    expect(await ui.settle()).toContain('Pending · rules.source')
  })

  it('ignores late successes and failures for previously selected commits', async () => {
    const previous = Promise.withResolvers<unknown>()
    const older = Promise.withResolvers<unknown>()
    const read = vi
      .fn<Reader['read']>()
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(previous.promise)
      .mockResolvedValueOnce(initial)
    const ui = page(false, read)
    ui.toggle(true)
    ui.render('b'.repeat(40))
    ui.render('c'.repeat(40))
    expect(read).toHaveBeenLastCalledWith(endpoint, { commit: 'c'.repeat(40), action: 'list' })
    expect(await ui.settle()).toContain('Pending · rules.source')
    previous.reject(new Error('abandoned'))
    older.resolve({ ...initial, candidates: [rejected] })
    const latest = await ui.settle()
    expect(latest).not.toContain('abandoned')
    expect(latest).toContain('Pending · rules.source')
  })
})

it.each([true, false])(
  'keeps rule implementation opt-in and never submits it with a rejection (%#)',
  async (zh) => {
    const read = vi.fn<Reader['read']>().mockResolvedValue({
      ...initial,
      multiFileRules: 1,
      candidates: [{ ...row, ruleEligible: true, ruleImplementation: false }, draft],
    })
    const ui = page(zh, read)
    ui.toggle(true)
    const text = await ui.settle()
    expect(text).toContain(zh ? '多文件实现的规则 1' : 'Rules with multiple files 1')
    expect(text).toContain(zh ? '此文件实现了该规则' : 'This file implements the rule')
    expect(ui.find('input', 4)['checked']).toBe(false)
    ui.change('engine', 1)
    ui.change('delivery', 2)
    ui.change('evidence', 3)
    ui.find('input', 4).onChange?.({ currentTarget: { value: 'on' } })
    ui.render()
    expect(ui.find('input', 4)['checked']).toBe(true)
    ui.click(0)
    expect(read).toHaveBeenLastCalledWith(
      endpoint,
      expect.objectContaining({ ruleImplementation: true, action: 'confirm' }),
    )
    await ui.settle()
    ui.click(1)
    expect(read).toHaveBeenLastCalledWith(
      endpoint,
      expect.not.objectContaining({ ruleImplementation: true }),
    )
    await ui.settle()
    ui.change(draft.digest)
    expect(ui.nodes.filter((n) => n.props['type'] === 'checkbox')).toHaveLength(0)
  },
)

it.each([true, false])(
  'finds candidates by entry and implementation path and recovers from no results (%#)',
  async (zh) => {
    const read = vi
      .fn<Reader['read']>()
      .mockResolvedValue({ ...initial, candidates: [row, { ...draft, path: 'src/Other.ts' }] })
    const ui = page(zh, read)
    ui.toggle(true)
    await ui.settle()
    expect(ui.search(' other.TS ')).toContain('src/Other.ts')
    expect(ui.find('select')['value']).toBe(draft.digest)
    expect(ui.search('not-here')).toContain(zh ? '无匹配关系' : 'No matching mappings')
    expect(ui.nodes.filter((n) => n.tag === 'button')).toHaveLength(0)
    expect(ui.search('rules.source')).toContain('src/from.ts')
    expect(ui.search('')).toContain('src/Other.ts')
    expect(read).toHaveBeenCalledTimes(1)
  },
)

it.each([true, false])(
  'sends only explicitly attributed rules and resets the choice on capability edits (%#)',
  async (zh) => {
    const read = vi.fn<Reader['read']>().mockResolvedValue({
      ...initial,
      candidates: [{ ...row, ruleEligible: true, ruleImplementation: true }],
    })
    const ui = page(zh, read)
    ui.toggle(true)
    expect(await ui.settle()).toContain(
      zh ? '该规则直接归属此能力' : 'This rule belongs directly to this capability',
    )
    ui.change('delivery', 2)
    ui.change('test reason', 3)
    ui.change('engine', 1)
    expect(ui.find('input', 5)['checked']).toBe(false)
    ui.find('input', 5).onChange?.({ currentTarget: { value: 'on' } })
    ui.render()
    ui.click(0)
    expect(read).toHaveBeenLastCalledWith(
      endpoint,
      expect.objectContaining({ ruleAttribution: true, ruleImplementation: true }),
    )
    await ui.settle()
    ui.change('changed', 2)
    expect(ui.find('input', 5)['checked']).toBe(false)
    ui.find('input', 4).onChange?.({ currentTarget: { value: 'off' } })
    ui.render()
    expect(ui.nodes.filter((n) => n.props['type'] === 'checkbox')).toHaveLength(1)
  },
)
