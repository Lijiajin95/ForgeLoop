import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  BOARD_CSS,
  OPS_CSS,
  PAGE_CSS,
  POLISH_CSS,
  PRODUCT_CSS,
  RELIABILITY_CSS,
  Overview,
} from '../src/client/parts/part-05'
import { Chip } from '../src/client/parts/shared'

interface VNode {
  type: unknown
  props: Record<string, unknown>
  children: unknown[]
}

const fakeReact = {
  createElement(
    type: unknown,
    props: Record<string, unknown> | null,
    ...children: unknown[]
  ): VNode {
    return { type, props: props ?? {}, children }
  },
  useState: (initial: unknown) => [initial, () => {}],
  useEffect: () => {},
  useCallback: (callback: () => unknown) => callback,
  useRef: () => ({ current: null }),
}

beforeAll(async () => {
  vi.stubGlobal('window', {
    __ModuleLoader__: {
      load(options: {
        id: string
        factory: (require: (name: string) => unknown) => unknown
      }): void {
        options.factory((name) => {
          if (name === 'react') return fakeReact
          throw new Error(`client part 只允许 require('react')，收到 ${name}`)
        })
      },
    },
  })
  await import('../src/client/parts/zzzz-register.ts')
})

afterAll(() => {
  vi.unstubAllGlobals()
})

function translator(key: string, params?: Readonly<Record<string, string | number>>): string {
  if (!params) return key
  const rendered = Object.entries(params)
    .map(([name, value]) => `${name}=${String(value)}`)
    .join(',')
  return `${key}(${rendered})`
}

function isVNode(value: unknown): value is VNode {
  if (typeof value !== 'object' || value === null) return false
  if (!('type' in value) || !('props' in value) || !('children' in value)) return false
  return typeof value.props === 'object' && value.props !== null && Array.isArray(value.children)
}

function collect(
  node: unknown,
  predicate: (element: VNode) => boolean,
  found: VNode[] = [],
): VNode[] {
  if (Array.isArray(node)) {
    for (const child of node) collect(child, predicate, found)
    return found
  }
  if (!isVNode(node)) return found
  if (predicate(node)) found.push(node)
  collect(node.children, predicate, found)
  return found
}

function textOf(node: unknown): string {
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  if (!isVNode(node)) return ''
  if (node.type === 'style') return ''
  return textOf(node.children)
}

function isHandler(value: unknown): value is () => unknown {
  return typeof value === 'function'
}

function click(button: VNode | undefined): unknown {
  if (!button) throw new Error('缺少按钮')
  const onClick = button.props['onClick']
  if (!isHandler(onClick)) throw new Error('按钮不可点击')
  return onClick()
}

type OverviewProps = Parameters<typeof Overview>[0]
type BoardFixture = OverviewProps['board']
type TaskFixture = OverviewProps['tasks'][number]
type IssueFixture = OverviewProps['issues'][number]

const requirement = { reqId: 'req-1', status: 'running', version: 1, planVersion: 1 }

function makeBoard(overrides: Partial<BoardFixture> = {}): BoardFixture {
  return {
    generatedAt: '2026-01-02T03:04:05.000Z',
    project: 'forgeloop',
    requirements: [requirement],
    summary: { requirements: 1, active: 0, tasks: 0, delivered: 0, issues: 0, blocking: 0 },
    ...overrides,
  }
}

function makeTask(overrides: Partial<TaskFixture> = {}): TaskFixture {
  return {
    taskId: 'task-1',
    reqId: 'req-1',
    planVersion: 1,
    state: 'running',
    goal: '交付看板',
    dependsOn: [],
    files: [],
    ...overrides,
  }
}

function makeIssue(overrides: Partial<IssueFixture> = {}): IssueFixture {
  return {
    issueId: 'issue-1',
    reqId: 'req-1',
    title: '审批待处理',
    severity: 'blocking',
    ...overrides,
  }
}

interface RenderOptions {
  readonly board: BoardFixture
  readonly tasks?: OverviewProps['tasks']
  readonly issues?: OverviewProps['issues']
}

function renderOverview(options: RenderOptions) {
  const onOpenTask = vi.fn()
  const onOpenIssue = vi.fn()
  const onNavigate = vi.fn()
  const tree = Overview({
    t: translator,
    board: options.board,
    tasks: options.tasks ?? [],
    issues: options.issues ?? [],
    onOpenTask,
    onOpenIssue,
    onNavigate,
  })
  return { tree, onOpenTask, onOpenIssue, onNavigate }
}

describe('part-05 overview statistics and autonomy', () => {
  it('renders every summary counter and autonomy rate with samples', () => {
    const { tree } = renderOverview({
      board: makeBoard({
        summary: { requirements: 12, active: 3, tasks: 9, delivered: 5, issues: 7, blocking: 2 },
        autonomy: {
          requirements: {
            involvementRate: { rate: 0.75, total: 4, numerator: 3, denominator: 4 },
            autonomousSuccessRate: { rate: null, total: 0 },
          },
          ops: {
            involvementRate: { rate: 1, total: 1, numerator: 1, denominator: 1 },
            autonomousSuccessRate: null,
          },
        },
      }),
    })

    const stats = collect(tree, (element) => element.props['className'] === 'flb-stat')
    expect(stats.map((element) => textOf(element.children))).toEqual([
      '12 overview.stat.requirements',
      '3 overview.stat.active',
      '9 overview.stat.tasks',
      '5 overview.stat.delivered',
      '7 overview.stat.issues',
      '2 overview.stat.blocking',
    ])
    expect(stats[5]?.props['data-tone']).toBe('error')

    const cells = collect(tree, (element) => element.props['className'] === 'flb-autonomy-cell')
    expect(cells).toHaveLength(4)
    expect(textOf(cells[0]?.children)).toContain('75%')
    expect(textOf(cells[0]?.children)).toContain(
      'overview.autonomy.sample(numerator=3,denominator=4)',
    )
    expect(textOf(cells[1]?.children)).toContain('overview.autonomy.noSample')
    expect(textOf(cells[1]?.children)).toContain('numerator=0')
    expect(textOf(cells[1]?.children)).toContain('denominator=0')
    expect(textOf(cells[2]?.children)).toContain('100%')
    expect(textOf(cells[2]?.children)).toContain(
      'overview.autonomy.sample(numerator=1,denominator=1)',
    )
    expect(textOf(cells[3]?.children)).toContain('overview.autonomy.noSample')
    expect(textOf(cells[3]?.children)).not.toContain('overview.autonomy.sample')
  })

  it('falls back to neutral autonomy and the queued next action', () => {
    const { tree, onNavigate } = renderOverview({ board: makeBoard() })

    const stats = collect(tree, (element) => element.props['className'] === 'flb-stat')
    expect(stats[5]?.props['data-tone']).toBeUndefined()

    const cells = collect(tree, (element) => element.props['className'] === 'flb-autonomy-cell')
    expect(cells).toHaveLength(4)
    for (const cell of cells) {
      expect(textOf(cell.children)).toContain('overview.autonomy.noSample')
      expect(textOf(cell.children)).not.toContain('overview.autonomy.sample')
    }

    const next = collect(tree, (element) => element.props['className'] === 'flb-next-item')
    expect(next.map((element) => textOf(element.children))).toEqual(['overview.next.none'])
    click(next[0])
    expect(onNavigate).toHaveBeenCalledWith('tasks')
  })

  it('offers the first requirement when nothing else needs attention', () => {
    const { tree, onNavigate } = renderOverview({
      board: makeBoard({
        requirements: [],
        summary: { requirements: 0, active: 0, tasks: 0, delivered: 0, issues: 0, blocking: 0 },
      }),
    })

    const text = textOf(tree)
    expect(text).toContain('overview.runningEmpty')
    expect(text).toContain('overview.attentionEmpty')
    expect(text).toContain('overview.next.submit')
    expect(text).not.toContain('overview.next.none')

    const next = collect(tree, (element) => element.props['className'] === 'flb-next-item')
    expect(next).toHaveLength(1)
    click(next[0])
    expect(onNavigate).toHaveBeenCalledWith('requirements')
  })
})

describe('part-05 running tasks', () => {
  it('lists running and awaiting-input tasks with heartbeat state and opens one', () => {
    const staleTask = makeTask({
      taskId: 'task-stale',
      reqId: 'req-stale',
      state: 'running',
      lastActivity: '2000-01-01T00:00:00.000Z',
    })
    const quietTask = makeTask({
      taskId: 'task-quiet',
      reqId: 'req-quiet',
      state: 'awaiting_input',
      goal: '等待澄清',
    })
    const deliveredTask = makeTask({ taskId: 'task-delivered', state: 'delivered' })
    const { tree, onOpenTask } = renderOverview({
      board: makeBoard(),
      tasks: [staleTask, quietTask, deliveredTask],
    })

    const sections = collect(tree, (element) => element.props['className'] === 'flb-panel')
    const runningPanel = sections.find((element) =>
      textOf(element.children).includes('overview.runningTitle'),
    )
    expect(runningPanel).toBeDefined()
    const text = textOf(runningPanel?.children)
    expect(text).toContain('task-stale')
    expect(text).toContain('task-quiet')
    expect(text).not.toContain('task-delivered')
    expect(text).toContain('task.running')
    expect(text).toContain('task.awaiting_input')
    expect(text).toContain('task.heartbeatStale')
    expect(text).toContain('time=—')

    const chips = collect(runningPanel?.children, (element) => element.type === Chip)
    expect(chips.map((element) => element.props['tone'])).toEqual(['warn', 'warn'])

    const openButtons = collect(
      runningPanel?.children,
      (element) => element.type === 'button' && element.props['className'] === 'flb-link-button',
    )
    expect(openButtons).toHaveLength(2)
    click(openButtons[0])
    click(openButtons[1])
    expect(onOpenTask).toHaveBeenNthCalledWith(1, staleTask)
    expect(onOpenTask).toHaveBeenNthCalledWith(2, quietTask)
  })
})

describe('part-05 attention issues', () => {
  it('caps attention at four issues, renders their kinds and opens one', () => {
    const approval = makeIssue({
      issueId: 'issue-approval',
      title: '审批需要决定',
      kind: 'approval',
      severity: 'blocking',
      detail: '需要决定',
    })
    const failure = makeIssue({
      issueId: 'issue-failure',
      reqId: 'req-2',
      title: '失败待重试',
      kind: 'failure_round',
      severity: 'attention',
      taskId: 'task-9',
    })
    const request = makeIssue({
      issueId: 'issue-request',
      reqId: 'req-3',
      title: '请求失败',
      kind: 'request',
      severity: 'info',
      detail: '请求失败原因',
      taskId: 'task-8',
    })
    const clarification = makeIssue({
      issueId: 'issue-clarify',
      reqId: 'req-4',
      title: '待澄清问题',
      kind: 'clarification',
      severity: 'blocking',
    })
    const extra = makeIssue({
      issueId: 'issue-extra',
      reqId: 'req-5',
      title: '第五个问题',
      kind: 'approval',
      severity: 'critical',
    })
    const { tree, onOpenIssue, onNavigate } = renderOverview({
      board: makeBoard(),
      issues: [approval, failure, request, clarification, extra],
    })

    const text = textOf(tree)
    expect(text).toContain('审批需要决定')
    expect(text).toContain('失败待重试')
    expect(text).toContain('请求失败')
    expect(text).toContain('待澄清问题')
    expect(text).not.toContain('第五个问题')
    expect(text).toContain('overview.attentionMore(count=5)')
    expect(text).toContain('issue.openTask')
    expect(text).toContain('issue.openRequirement')
    expect(text).toContain('issue.failure_round')
    expect(text).toContain('issue.clarification')

    const chips = collect(tree, (element) => element.type === Chip)
    expect(chips.map((element) => element.props['tone'])).toEqual([
      'error',
      'idle',
      'warn',
      'idle',
      'warn',
      'idle',
      'error',
      'idle',
    ])

    const openTask = collect(
      tree,
      (element) =>
        element.type === 'button' &&
        element.props['className'] === 'flb-link-button' &&
        textOf(element.children) === 'issue.openTask',
    )
    click(openTask[0])
    expect(onOpenIssue).toHaveBeenCalledWith(failure)

    const openRequirement = collect(
      tree,
      (element) =>
        element.type === 'button' &&
        element.props['className'] === 'flb-link-button' &&
        textOf(element.children) === 'issue.openRequirement',
    )
    click(openRequirement[0])
    expect(onOpenIssue).toHaveBeenCalledWith(approval)

    const more = collect(
      tree,
      (element) =>
        element.type === 'button' &&
        element.props['className'] === 'flb-link-button' &&
        textOf(element.children) === 'overview.attentionMore(count=5)',
    )
    click(more[0])
    expect(onNavigate).toHaveBeenCalledWith('issues')
  })
})

describe('part-05 next actions', () => {
  it('renders one next action per pending reason and navigates', () => {
    const issues = [
      makeIssue({ issueId: 'issue-approval', kind: 'approval' }),
      makeIssue({ issueId: 'issue-failure', kind: 'failure_round' }),
      makeIssue({ issueId: 'issue-request', kind: 'request' }),
      makeIssue({ issueId: 'issue-clarification', kind: 'clarification' }),
    ]
    const { tree, onNavigate } = renderOverview({
      board: makeBoard(),
      issues,
      tasks: [makeTask()],
    })

    const next = collect(tree, (element) => element.props['className'] === 'flb-next-item')
    expect(next.map((element) => textOf(element.children))).toEqual([
      'overview.next.approvals(count=1)',
      'overview.next.failures(count=1)',
      'overview.next.requestFailures(count=1)',
      'overview.next.clarifications(count=1)',
      'overview.next.running(count=1)',
    ])
    click(next[0])
    click(next[1])
    click(next[2])
    click(next[3])
    click(next[4])
    expect(onNavigate).toHaveBeenNthCalledWith(1, 'requirements')
    expect(onNavigate).toHaveBeenNthCalledWith(2, 'tasks')
    expect(onNavigate).toHaveBeenNthCalledWith(3, 'issues')
    expect(onNavigate).toHaveBeenNthCalledWith(4, 'requirements')
    expect(onNavigate).toHaveBeenNthCalledWith(5, 'tasks')
  })
})

describe('part-05 style exports', () => {
  it('ships every board stylesheet', () => {
    expect(BOARD_CSS).toContain('.flb-root')
    expect(OPS_CSS).toContain('.flb-ops-grid')
    expect(PRODUCT_CSS).toContain('.flb-product-pane')
    expect(RELIABILITY_CSS).toContain('.flb-rel-pane')
    expect(POLISH_CSS).toContain('.flb-progress')
    expect(PAGE_CSS).toContain('.flb-pagenav')
    for (const css of [BOARD_CSS, OPS_CSS, PRODUCT_CSS, RELIABILITY_CSS, POLISH_CSS, PAGE_CSS]) {
      expect(css.length).toBeGreaterThan(100)
    }
  })
})
