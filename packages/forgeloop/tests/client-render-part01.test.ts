import { beforeAll, describe, expect, it } from 'vitest'
import {
  AnalysisAttemptRow,
  StageActivity,
  VerificationAttemptRow,
  attentionRows,
  businessPointRows,
  en,
  filterLibraryEntries,
  filterLibraryTopic,
  filterRequirements,
  isTerminalStatus,
  libraryTopicDirectory,
  libraryTypes,
  messageOf,
  reliabilityRateTone,
  reliabilityVerdict,
  referencedVerificationAttempt,
  requirementFocus,
  searchScopeText,
  shortReqId,
  showsLegacyGateWarnings,
  stageActionsFor,
  stageStatuses,
  stringList,
  tasksForProgress,
  verificationAnomaly,
  verificationScenarioRows,
  zh,
} from '../src/client/parts/part-01'
import { initReactRuntime } from '../src/client/parts/runtime'

type Translate = (key: string, params?: Readonly<Record<string, string | number>>) => string

const COPY: Readonly<Record<string, string>> = {
  'stage.activity.attempt': '第 {attempt} 次',
  'stage.activity.model': '模型 {model}',
  'stage.activity.tools': '工具调用',
  'wb.session': '会话',
}

function interpolate(template: string, params?: Readonly<Record<string, string | number>>): string {
  if (!params) return template
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : match,
  )
}

const translate: Translate = (key, params) => interpolate(COPY[key] ?? key, params)

interface VNode {
  type: string | ((props: Record<string, unknown>) => unknown)
  props: Record<string, unknown>
  children: unknown[]
}

function createElement(
  type: VNode['type'],
  props: Record<string, unknown> | null,
  ...children: unknown[]
): VNode {
  return { type, props: props ?? {}, children }
}

const fakeReact = { createElement }

function isVNode(value: unknown): value is VNode {
  if (typeof value !== 'object' || value === null) return false
  if (!('type' in value) || !('props' in value) || !('children' in value)) return false
  const { type, props, children } = value
  if (typeof type !== 'string' && typeof type !== 'function') return false
  if (typeof props !== 'object' || props === null) return false
  return Array.isArray(children)
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value)
}

function renderTree(node: unknown): unknown {
  if (Array.isArray(node)) return node.map((child) => renderTree(child))
  if (!isVNode(node)) return node
  if (typeof node.type === 'function') {
    const props: Record<string, unknown> = { ...node.props }
    if (node.children.length === 1) props['children'] = node.children[0]
    else if (node.children.length > 1) props['children'] = node.children
    return renderTree(node.type(props))
  }
  return {
    type: node.type,
    props: node.props,
    children: node.children.map((child) => renderTree(child)),
  }
}

function flatten(node: unknown, output: VNode[] = []): VNode[] {
  if (Array.isArray(node)) {
    for (const child of node) flatten(child, output)
    return output
  }
  if (!isVNode(node)) return output
  output.push(node)
  for (const child of node.children) flatten(child, output)
  return output
}

function byClass(root: unknown, className: string): VNode[] {
  return flatten(root).filter((node) => node.props['className'] === className)
}

function byTag(root: unknown, tag: string): VNode[] {
  return flatten(root).filter((node) => node.type === tag)
}

function directChildrenByTag(node: unknown, tag: string): VNode[] {
  if (!isVNode(node)) return []
  const children: unknown[] = []
  for (const child of node.children) {
    if (isUnknownArray(child)) children.push(...child)
    else children.push(child)
  }
  return children.filter((child): child is VNode => isVNode(child) && child.type === tag)
}

function textOf(node: unknown): string {
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map((child) => textOf(child)).join('')
  if (!isVNode(node)) return ''
  return node.children.map((child) => textOf(child)).join('')
}

function ids(entries: readonly { id: string }[]): string[] {
  return entries.map((entry) => entry.id)
}

function vnodeOf(node: unknown): VNode {
  if (!isVNode(node)) throw new Error('expected a rendered element')
  return node
}

function isReactModule(value: unknown): value is typeof import('react') {
  return typeof value === 'object' && value !== null && 'createElement' in value
}

function fakeReactModule(): typeof import('react') {
  const module: unknown = fakeReact
  if (!isReactModule(module)) throw new Error('fake React module must expose createElement')
  return module
}

function requirementView(
  reqId: string,
  status: string,
  actions?: readonly string[],
): RequirementView {
  return {
    reqId,
    status,
    version: 1,
    planVersion: null,
    ...(actions ? { actions } : {}),
  }
}

function taskView(
  taskId: string,
  overrides: { readonly state?: string; readonly covers?: readonly string[] } = {},
): TaskView {
  return {
    taskId,
    reqId: 'req-1',
    planVersion: 1,
    state: overrides.state ?? 'pending',
    goal: '',
    dependsOn: [],
    files: [],
    ...(overrides.covers ? { covers: overrides.covers } : {}),
  }
}

function tasksInState(...states: readonly string[]): TaskView[] {
  return states.map((state, index) => taskView(`task-${String(index + 1)}`, { state }))
}

function issueView(reqId: string): IssueView {
  return { issueId: `issue-${reqId}`, reqId, title: '', severity: 'attention' }
}

function libraryEntryView(id: string, domain: string): LibraryEntryView {
  return { id, title: '', domain }
}

function acceptanceItem(overrides: {
  readonly pointIds?: readonly string[]
  readonly then?: string
  readonly when?: string
}): ItemView {
  return {
    title: '',
    status: '',
    reqId: '',
    clarifications: [],
    ...overrides,
  }
}

function isReliabilityReport(value: unknown): value is ReliabilityContract.ReliabilityReportView {
  return typeof value === 'object' && value !== null
}

function reliabilityReport(value: unknown): ReliabilityContract.ReliabilityReportView {
  if (!isReliabilityReport(value)) throw new Error('reliability report fixture must be an object')
  return value
}

function isDetailState(value: unknown): value is DetailStateView {
  return typeof value === 'object' && value !== null
}

function malformedDetail(value: unknown): DetailStateView {
  if (!isDetailState(value)) throw new Error('detail fixture must be an object')
  return value
}

const COVERAGE_THRESHOLDS = { lines: 90, statements: 90, functions: 95, branches: 85 }

beforeAll(() => {
  initReactRuntime(() => fakeReactModule())
})

describe('client value normalization', () => {
  it('keeps only string entries from arrays', () => {
    expect(stringList(['a', 1, null, undefined, true, { text: 'b' }, 'c'])).toEqual(['a', 'c'])
    expect(stringList([])).toEqual([])
  })

  it('returns an empty list for non-array values', () => {
    expect(stringList('a')).toEqual([])
    expect(stringList(null)).toEqual([])
    expect(stringList(undefined)).toEqual([])
    expect(stringList({ 0: 'a', length: 1 })).toEqual([])
  })

  it('reads error messages and falls back to string conversion', () => {
    expect(messageOf(new Error('boom'))).toBe('boom')
    expect(messageOf(new RangeError('range failed'))).toBe('range failed')
    expect(messageOf('plain failure')).toBe('plain failure')
    expect(messageOf(42)).toBe('42')
    expect(messageOf(null)).toBe('null')
    expect(messageOf({ message: 'not an error instance' })).toBe('[object Object]')
  })

  it('treats committed, accepted, rejected and cancelled as terminal', () => {
    for (const status of ['committed', 'accepted', 'rejected', 'cancelled']) {
      expect(isTerminalStatus(status), status).toBe(true)
    }
    for (const status of ['draft', 'specified', 'developing', 'verifying', 'Committed', '']) {
      expect(isTerminalStatus(status), status).toBe(false)
    }
  })
})

describe('client stage actions', () => {
  it('keeps the stage order instead of the incoming action order', () => {
    expect(stageActionsFor(['cancel', 'verify', 'requeue'], 'all')).toEqual(['requeue', 'verify'])
    expect(stageActionsFor(['advance', 'retry-analysis'], 'product')).toEqual(['retry-analysis'])
    expect(stageActionsFor(['verify', 'advance', 'requeue'], 'development')).toEqual([
      'advance',
      'requeue',
    ])
    expect(stageActionsFor(['verify'], 'verification')).toEqual(['verify'])
  })

  it('drops actions from other stages and unknown stages', () => {
    expect(stageActionsFor(['plan'], 'development')).toEqual([])
    expect(stageActionsFor(['plan'], 'no-such-stage')).toEqual([])
    expect(stageActionsFor([], 'all')).toEqual([])
  })

  it('returns no actions when the requirement carries none', () => {
    expect(stageActionsFor(undefined, 'all')).toEqual([])
  })
})

describe('client requirement filters', () => {
  const requirements = [
    requirementView('draft', 'draft'),
    requirementView('specified', 'specified'),
    requirementView('planned', 'plan_proposed'),
    requirementView('blocked', 'blocked'),
    requirementView('running', 'executing'),
    requirementView('done', 'committed'),
    requirementView('cancelled', 'cancelled'),
    requirementView('draft-with-issue', 'draft'),
  ]
  const issues = [issueView('draft-with-issue'), issueView('not-required')]

  it('keeps active work without drafts or terminal requirements', () => {
    expect(
      filterRequirements(requirements, 'active', issues).map((requirement) => requirement.reqId),
    ).toEqual(['specified', 'planned', 'blocked', 'running'])
    expect(filterRequirements([], 'active', [])).toEqual([])
  })

  it('adds requirements that already own an issue to the attention filter', () => {
    expect(
      filterRequirements(requirements, 'attention', issues).map((requirement) => requirement.reqId),
    ).toEqual(['planned', 'blocked', 'running', 'draft-with-issue'])
  })

  it('selects drafts and returns everything for an unknown filter', () => {
    expect(
      filterRequirements(requirements, 'draft', []).map((requirement) => requirement.reqId),
    ).toEqual(['draft', 'draft-with-issue'])
    expect(filterRequirements(requirements, 'accepted', issues)).toEqual(requirements)
  })

  it('keeps cancelled requirements out of delivered progress and hides their gate warnings', () => {
    const tasks = [taskView('task-1'), taskView('task-2')]
    expect(tasksForProgress(requirementView('req-1', 'executing'), tasks)).toBe(tasks)
    expect(tasksForProgress(requirementView('req-1', 'cancelled'), tasks)).toEqual([])
    expect(showsLegacyGateWarnings('accepted')).toBe(false)
    expect(showsLegacyGateWarnings('cancelled')).toBe(false)
    expect(showsLegacyGateWarnings('executing')).toBe(true)
  })
})

describe('client search scope and short ids', () => {
  it('asks for the board limit and honors an explicit limit', () => {
    const calls: Array<{
      key: string
      params?: Readonly<Record<string, string | number>> | undefined
    }> = []
    const record: Translate = (key, params) => {
      calls.push({ key, params })
      return 'scope'
    }
    expect(searchScopeText(record)).toBe('scope')
    expect(calls[0]).toEqual({ key: 'overview.searchScope', params: { limit: 100 } })
    expect(searchScopeText(record, 25)).toBe('scope')
    expect(calls[1]).toEqual({ key: 'overview.searchScope', params: { limit: 25 } })
  })

  it('keeps only the last identity segment behind an ellipsis', () => {
    expect(shortReqId('req-20261203120000-a0b4bc')).toBe('…a0b4bc')
    expect(shortReqId('plain')).toBe('plain')
    expect(shortReqId('trailing-')).toBe('…')
    expect(shortReqId('')).toBe('')
  })
})

describe('client attention queue rows', () => {
  it('maps task and requirement issues into readable queue rows', () => {
    const rows = attentionRows(translate, [
      {
        issueId: 'task-issue',
        reqId: 'req-1',
        title: '任务失败',
        detail: '日志显示超时',
        severity: 'blocking',
        priority: 'blocked',
        taskId: 'task-1',
        taskGoal: '实现导出',
      },
      {
        issueId: 'requirement-issue',
        reqId: 'req-2',
        title: '等待澄清',
        severity: 'attention',
        priority: 'input',
        requirementTitle: '需求标题',
      },
      {
        issueId: 'bare-issue',
        reqId: 'req-3',
        title: '缺少目标',
        severity: 'attention',
      },
      {
        issueId: 'task-without-goal',
        reqId: 'req-4',
        title: '任务缺少目标',
        severity: 'attention',
        taskId: 'task-4',
      },
    ])

    expect(rows[0]).toEqual({
      key: 'task-issue',
      priorityLabel: 'queue.priority.blocked',
      reason: '任务失败',
      detail: '日志显示超时',
      target: '实现导出',
      stage: 'wb.task',
      tone: 'error',
      actionLabel: 'queue.openTask',
      reqId: 'req-1',
      taskId: 'task-1',
    })
    expect(rows[1]).toEqual({
      key: 'requirement-issue',
      priorityLabel: 'queue.priority.input',
      reason: '等待澄清',
      detail: '',
      target: '需求标题',
      stage: 'wb.requirement',
      tone: 'warn',
      actionLabel: 'queue.openRequirement',
      reqId: 'req-2',
      taskId: '',
    })
    expect(rows[2]?.target).toBe('req-3')
    expect(rows[3]?.target).toBe('task-4')
    expect(attentionRows(translate, [])).toEqual([])
  })
})

describe('client library filters', () => {
  const entries = [
    {
      id: 'guide-a',
      title: 'Alpha 指南',
      summary: '整理用法',
      status: 'current',
      type: 'guide',
      domain: 'product',
      topics: ['ux'],
    },
    {
      id: 'rule-b',
      title: 'Beta 规则',
      summary: '禁止直接合并',
      status: 'superseded',
      type: 'rule',
      domain: 'dev',
      topics: ['ux', 'api'],
    },
    {
      id: 'note-c',
      title: '',
      summary: '没有标题的说明',
      status: 'current',
      domain: 'ops',
    },
  ]

  it('returns distinct non-empty types in sorted order', () => {
    expect(libraryTypes(entries)).toEqual(['guide', 'rule'])
    expect(libraryTypes([])).toEqual([])
  })

  it('defaults the status filter to current entries only', () => {
    const filter = { query: '', status: 'current', topic: 'all', domain: 'all', type: 'all' }
    expect(ids(filterLibraryEntries(entries, filter))).toEqual(['guide-a', 'note-c'])
    expect(ids(filterLibraryEntries(entries, { ...filter, status: '' }))).toEqual([
      'guide-a',
      'note-c',
    ])
  })

  it('filters by status, topic, domain, type and query text', () => {
    const all = { query: '', status: 'all', topic: 'all', domain: 'all', type: 'all' }
    expect(ids(filterLibraryEntries(entries, all))).toEqual(['guide-a', 'rule-b', 'note-c'])
    expect(ids(filterLibraryEntries(entries, { ...all, status: 'superseded' }))).toEqual(['rule-b'])
    expect(ids(filterLibraryEntries(entries, { ...all, topic: 'api' }))).toEqual(['rule-b'])
    expect(ids(filterLibraryEntries(entries, { ...all, topic: 'ux' }))).toEqual([
      'guide-a',
      'rule-b',
    ])
    expect(ids(filterLibraryEntries(entries, { ...all, domain: 'dev' }))).toEqual(['rule-b'])
    expect(ids(filterLibraryEntries(entries, { ...all, type: 'guide' }))).toEqual(['guide-a'])
    expect(ids(filterLibraryEntries(entries, { ...all, query: 'alpha' }))).toEqual(['guide-a'])
    expect(ids(filterLibraryEntries(entries, { ...all, query: 'beta' }))).toEqual(['rule-b'])
    expect(ids(filterLibraryEntries(entries, { ...all, query: '没有标题' }))).toEqual(['note-c'])
    expect(filterLibraryEntries(entries, { ...all, query: 'nothing' })).toEqual([])
  })

  it('treats empty filter strings as the all topics', () => {
    const empty = { query: '', status: '', topic: '', domain: '', type: '' }
    expect(ids(filterLibraryEntries(entries, empty))).toEqual(['guide-a', 'note-c'])
  })

  it('matches the query against a title even without a summary', () => {
    const withoutSummary = [{ id: 'plain', title: 'Plain Title', status: 'current', domain: 'ops' }]
    const all = { query: '', status: 'all', topic: 'all', domain: 'all', type: 'all' }
    expect(ids(filterLibraryEntries(withoutSummary, { ...all, query: 'plain' }))).toEqual(['plain'])
  })

  it('counts topic children and reports unclassified entries', () => {
    const nodes = [
      { id: 'product', name: '产品' },
      { id: 'product-ui', name: '界面', parent: 'product' },
      { id: 'product-api', name: '接口', parent: 'product' },
      { id: 'dev', name: '研发' },
    ]
    const directory = libraryTopicDirectory(
      [
        libraryEntryView('e1', 'product-ui'),
        libraryEntryView('e2', 'product-ui'),
        libraryEntryView('e3', 'product'),
        libraryEntryView('e4', 'dev'),
        libraryEntryView('e5', 'misc'),
        libraryEntryView('e6', ''),
      ],
      nodes,
    )
    expect(directory.unclassified).toBe(2)
    expect(directory.roots.map((root) => root.id)).toEqual(['product', 'dev'])
    expect(directory.roots[0]?.count).toBe(3)
    expect(directory.roots[0]?.children.map((child) => [child.id, child.count])).toEqual([
      ['product-ui', 2],
      ['product-api', 0],
    ])
    expect(directory.roots[1]?.count).toBe(1)
    expect(directory.roots[1]?.children).toEqual([])
  })

  it('retains empty topics and counts only registered root and child domains', () => {
    const nodes = [
      { id: 'empty', name: '空目录' },
      { id: 'root', name: '父目录' },
      { id: 'leaf', parent: 'root', name: '子目录' },
      { id: 'unused', parent: 'root', name: '没有条目的子目录' },
    ]
    const directory = libraryTopicDirectory(
      [
        libraryEntryView('e1', 'leaf'),
        libraryEntryView('e2', 'leaf'),
        libraryEntryView('e3', 'unknown'),
      ],
      nodes,
    )
    expect(directory.roots.map((row) => [row.id, row.count])).toEqual([
      ['empty', 0],
      ['root', 2],
    ])
    expect(directory.roots[1]?.children.map((row) => row.count)).toEqual([2, 0])
    expect(directory.unclassified).toBe(1)
  })

  it('selects all, unclassified or a topic with its children', () => {
    const nodes = [
      { id: 'product', name: '产品' },
      { id: 'product-ui', name: '界面', parent: 'product' },
      { id: 'dev', name: '研发' },
    ]
    const scoped = [
      libraryEntryView('in-product', 'product'),
      libraryEntryView('in-product-ui', 'product-ui'),
      libraryEntryView('in-dev', 'dev'),
      libraryEntryView('outside', 'misc'),
    ]
    expect(filterLibraryTopic(scoped, nodes, '*')).toBe(scoped)
    expect(ids(filterLibraryTopic(scoped, nodes, ''))).toEqual(['outside'])
    expect(ids(filterLibraryTopic(scoped, nodes, 'product'))).toEqual([
      'in-product',
      'in-product-ui',
    ])
    expect(ids(filterLibraryTopic(scoped, nodes, 'product-ui'))).toEqual(['in-product-ui'])
    expect(filterLibraryTopic(scoped, nodes, 'zeta')).toEqual([])
  })
})

describe('client reliability rate tone', () => {
  it('marks unknown rates as idle', () => {
    expect(reliabilityRateTone(undefined, 90)).toBe('idle')
    expect(reliabilityRateTone(null, 90)).toBe('idle')
    expect(reliabilityRateTone({ rate: null, total: 20 }, 90)).toBe('idle')
  })

  it('treats fewer than five samples as insufficient', () => {
    expect(reliabilityRateTone({ rate: 100, total: 4 }, 90)).toBe('warn')
    expect(reliabilityRateTone({ rate: 100, total: null }, 90)).toBe('warn')
  })

  it('classifies rates against the threshold and its ten point band', () => {
    expect(reliabilityRateTone({ rate: 90, total: 5 }, 90)).toBe('success')
    expect(reliabilityRateTone({ rate: 89.9, total: 5 }, 90)).toBe('warn')
    expect(reliabilityRateTone({ rate: 80, total: 5 }, 90)).toBe('warn')
    expect(reliabilityRateTone({ rate: 79.9, total: 5 }, 90)).toBe('error')
    expect(reliabilityRateTone({ rate: 95, total: 10 }, 90)).toBe('success')
  })
})

describe('client requirement focus', () => {
  it('prefers the next action over the status fallback', () => {
    expect(requirementFocus(translate, requirementView('req-1', 'executing', ['advance']))).toEqual(
      { tone: 'brand', text: 'focus.advance' },
    )
    expect(requirementFocus(translate, requirementView('req-1', 'executing', ['verify']))).toEqual({
      tone: 'brand',
      text: 'focus.verify',
    })
    expect(requirementFocus(translate, requirementView('req-1', 'executing', ['build']))).toEqual({
      tone: 'brand',
      text: 'focus.build',
    })
    expect(requirementFocus(translate, requirementView('req-1', 'executing', ['requeue']))).toEqual(
      { tone: 'warn', text: 'focus.requeue' },
    )
    expect(
      requirementFocus(translate, requirementView('req-1', 'analysis_failed', ['retry-analysis'])),
    ).toEqual({ tone: 'warn', text: 'focus.analyze' })
  })

  it('follows the documented action priority', () => {
    expect(
      requirementFocus(translate, requirementView('req-1', 'blocked', ['requeue', 'verify'])),
    ).toEqual({ tone: 'brand', text: 'focus.verify' })
  })

  it('falls back to status words when no action is available', () => {
    expect(requirementFocus(translate, requirementView('req-1', 'accepted', []))).toEqual({
      tone: 'success',
      text: 'focus.accepted',
    })
    expect(requirementFocus(translate, requirementView('req-1', 'committed'))).toEqual({
      tone: 'success',
      text: 'focus.committed',
    })
    expect(requirementFocus(translate, requirementView('req-1', 'blocked', []))).toEqual({
      tone: 'error',
      text: 'focus.blocked',
    })
    expect(requirementFocus(translate, requirementView('req-1', 'analysis_failed', []))).toEqual({
      tone: 'warn',
      text: 'focus.needsInput',
    })
    expect(
      requirementFocus(translate, requirementView('req-1', 'awaiting_clarification', [])),
    ).toEqual({
      tone: 'warn',
      text: 'focus.needsInput',
    })
    expect(requirementFocus(translate, requirementView('req-1', 'executing', []))).toEqual({
      tone: 'idle',
      text: 'focus.running',
    })
  })

  it('hides the focus line for cancelled requirements', () => {
    expect(requirementFocus(translate, requirementView('req-1', 'cancelled', ['plan']))).toBeNull()
  })
})

describe('client reliability verdict', () => {
  const verdictOf = (report: unknown) => reliabilityVerdict(reliabilityReport(report))

  it('reports missing or invalid snapshots without inventing a verdict', () => {
    expect(reliabilityVerdict(null)).toEqual({ tone: 'idle', code: 'missing' })
    expect(reliabilityVerdict(undefined)).toEqual({ tone: 'idle', code: 'missing' })
    expect(verdictOf({})).toEqual({ tone: 'idle', code: 'missing' })
    expect(verdictOf({ snapshot: null })).toEqual({ tone: 'idle', code: 'missing' })
    expect(verdictOf({ snapshot: { availability: 'missing', gates: [] } })).toEqual({
      tone: 'idle',
      code: 'missing',
    })
    expect(verdictOf({ snapshot: { availability: 'invalid', gates: [] } })).toEqual({
      tone: 'error',
      code: 'invalid',
    })
  })

  it('counts failing gates, tests and coverage in one verdict', () => {
    expect(
      verdictOf({
        snapshot: {
          availability: 'fresh',
          gates: [{ status: 'fail' }, { status: 'pass' }, { status: 'fail' }],
          tests: { failed: 2 },
          coverage: {
            lines: 88,
            statements: 95,
            functions: 97,
            branches: 70,
            thresholds: COVERAGE_THRESHOLDS,
          },
        },
      }),
    ).toEqual({ tone: 'error', code: 'failed', failedGates: 2, failedTests: 2, lowCoverage: 2 })
  })

  it('reports failures from tests alone and from coverage alone', () => {
    expect(
      verdictOf({
        snapshot: {
          availability: 'fresh',
          gates: [{ status: 'pass' }],
          tests: { failed: 1 },
          coverage: null,
        },
      }),
    ).toEqual({ tone: 'error', code: 'failed', failedGates: 0, failedTests: 1, lowCoverage: 0 })
    expect(
      verdictOf({
        snapshot: {
          availability: 'fresh',
          gates: [],
          tests: null,
          coverage: {
            lines: null,
            statements: 99,
            functions: 99,
            branches: 99,
            thresholds: COVERAGE_THRESHOLDS,
          },
        },
      }),
    ).toEqual({ tone: 'error', code: 'failed', failedGates: 0, failedTests: 0, lowCoverage: 1 })
  })

  it('passes only when gates, tests and coverage are all clean', () => {
    expect(
      verdictOf({
        snapshot: {
          availability: 'fresh',
          gates: [{ status: 'pass' }],
          tests: { failed: null },
          coverage: {
            lines: 95,
            statements: 96,
            functions: 97,
            branches: 88,
            thresholds: COVERAGE_THRESHOLDS,
          },
        },
      }),
    ).toEqual({ tone: 'success', code: 'pass' })
    expect(verdictOf({ snapshot: { availability: 'stale', gates: [] } })).toEqual({
      tone: 'warn',
      code: 'stale',
    })
  })
})

describe('client business point rows', () => {
  it('groups acceptance by business point and keeps unlinked items apart', () => {
    const result = businessPointRows(
      {
        businessPoints: [{ id: 'BP-1', behavior: '导出结果可读' }, { id: 'BP-2' }],
        acceptanceItems: [
          acceptanceItem({ pointIds: ['BP-1'], then: 'then-1' }),
          acceptanceItem({ pointIds: ['BP-1'], when: 'when-1' }),
          acceptanceItem({ pointIds: ['BP-2'] }),
          acceptanceItem({ then: 'then-2' }),
          acceptanceItem({ when: 'when-2' }),
          acceptanceItem({}),
        ],
      },
      [
        taskView('task-1', { covers: ['BP-1'] }),
        taskView('task-2'),
        taskView('task-3', { covers: ['BP-2'] }),
      ],
    )
    expect(result).toEqual({
      rows: [
        { id: 'BP-1', text: '导出结果可读', acceptance: ['then-1', 'when-1'], covers: ['task-1'] },
        { id: 'BP-2', text: '', acceptance: [''], covers: ['task-3'] },
      ],
      unlinked: ['then-2', 'when-2', ''],
    })
  })

  it('returns empty groups without an analysis or a plan', () => {
    expect(businessPointRows(null, [])).toEqual({ rows: [], unlinked: [] })
    expect(businessPointRows({}, [])).toEqual({ rows: [], unlinked: [] })
  })
})

describe('client stage statuses', () => {
  const requirement = requirementView('req-1', 'executing')

  it('shows the reading and error phases for all three stages', () => {
    const idlePhase = stageStatuses(translate, requirement, [], {
      phase: '',
      data: null,
      error: '',
    })
    expect(idlePhase).toEqual({
      product: { tone: 'idle', label: 'stage.loading' },
      development: { tone: 'idle', label: 'stage.loading' },
      verification: { tone: 'idle', label: 'stage.loading' },
    })

    const loading = stageStatuses(translate, requirement, [], {
      phase: 'loading',
      data: null,
      error: '',
    })
    expect(loading.product).toEqual({ tone: 'idle', label: 'stage.loading' })

    const failed = stageStatuses(translate, requirement, [], {
      phase: 'error',
      data: null,
      error: 'boom',
    })
    expect(failed).toEqual({
      product: { tone: 'error', label: 'wb.error' },
      development: { tone: 'error', label: 'wb.error' },
      verification: { tone: 'error', label: 'wb.error' },
    })
  })

  it('derives the product stage from analysis and its latest attempt', () => {
    const empty = stageStatuses(translate, requirement, [], { phase: 'ready', data: {}, error: '' })
    expect(empty.product).toEqual({ tone: 'idle', label: 'stage.product.empty' })
    expect(empty.development).toEqual({ tone: 'idle', label: 'stage.dev.planning' })
    expect(empty.verification).toEqual({ tone: 'idle', label: 'stage.verify.none' })

    const analyzed = stageStatuses(translate, requirement, [], {
      phase: 'ready',
      data: { analysis: { goal: '目标' } },
      error: '',
    })
    expect(analyzed.product).toEqual({ tone: 'success', label: 'stage.product.ready' })

    const clarify = stageStatuses(
      translate,
      requirementView('req-1', 'awaiting_clarification'),
      [],
      { phase: 'ready', data: {}, error: '' },
    )
    expect(clarify.product).toEqual({ tone: 'warn', label: 'stage.product.clarify' })

    const attemptFailed = stageStatuses(
      translate,
      requirementView('req-1', 'analysis_failed'),
      [],
      {
        phase: 'ready',
        data: { analysisActivity: [{ attempt: 1, outcome: 'failed' }] },
        error: '',
      },
    )
    expect(attemptFailed.product).toEqual({ tone: 'error', label: 'stage.product.failed' })

    const retried = stageStatuses(translate, requirementView('req-1', 'analysis_failed'), [], {
      phase: 'ready',
      data: {
        analysisActivity: [
          { attempt: 1, outcome: 'failed' },
          { attempt: 2, outcome: 'completed' },
        ],
      },
      error: '',
    })
    expect(retried.product).toEqual({ tone: 'idle', label: 'stage.product.empty' })
  })

  it('derives the development tone from the task states', () => {
    const ready = { phase: 'ready', data: {}, error: '' }
    const cancelled = stageStatuses(
      translate,
      requirementView('req-1', 'cancelled'),
      tasksInState('delivered'),
      ready,
    )
    expect(cancelled.development).toEqual({ tone: 'idle', label: 'stage.dev.cancelled' })

    const delivered = stageStatuses(
      translate,
      requirement,
      tasksInState('delivered', 'delivered'),
      ready,
    )
    expect(delivered.development).toEqual({ tone: 'success', label: 'stage.dev.delivered' })

    const failed = stageStatuses(translate, requirement, tasksInState('delivered', 'failed'), ready)
    expect(failed.development).toEqual({ tone: 'error', label: 'stage.dev.failed' })

    const blocked = stageStatuses(
      translate,
      requirement,
      tasksInState('delivered', 'blocked'),
      ready,
    )
    expect(blocked.development).toEqual({ tone: 'error', label: 'stage.dev.blocked' })

    const running = stageStatuses(
      translate,
      requirement,
      tasksInState('delivered', 'running'),
      ready,
    )
    expect(running.development).toEqual({ tone: 'brand', label: 'stage.dev.running' })

    const pending = stageStatuses(translate, requirement, tasksInState('pending'), ready)
    expect(pending.development).toEqual({ tone: 'idle', label: 'stage.dev.pending' })
  })

  it('separates stale, passing and blocking verification records', () => {
    const stale = stageStatuses(translate, requirement, [], {
      phase: 'ready',
      data: { verification: { fresh: false, verdict: 'pass' } },
      error: '',
    })
    expect(stale.verification).toEqual({ tone: 'warn', label: 'stage.verify.stale' })

    const passed = stageStatuses(translate, requirement, [], {
      phase: 'ready',
      data: { verification: { fresh: true, verdict: 'pass' } },
      error: '',
    })
    expect(passed.verification).toEqual({ tone: 'success', label: 'stage.verify.pass' })

    const blocked = stageStatuses(translate, requirement, [], {
      phase: 'ready',
      data: { verification: { fresh: true, verdict: 'block' } },
      error: '',
    })
    expect(blocked.verification).toEqual({ tone: 'error', label: 'stage.verify.block' })

    const unknown = stageStatuses(translate, requirement, [], {
      phase: 'ready',
      data: { verification: {} },
      error: '',
    })
    expect(unknown.verification).toEqual({ tone: 'error', label: 'stage.verify.block' })
  })
})

describe('client verification anomaly', () => {
  it('returns nothing without a recorded verification attempt', () => {
    expect(verificationAnomaly({ phase: 'ready', data: null, error: '' })).toBeNull()
    expect(
      verificationAnomaly({ phase: 'ready', data: { verificationActivity: [] }, error: '' }),
    ).toBeNull()
  })

  it('hides an anomaly that already belongs to the current candidate', () => {
    expect(
      verificationAnomaly({
        phase: 'ready',
        error: '',
        data: {
          verification: { candidateSha256: 'sha-b' },
          verificationActivity: [{ attemptNumber: 1, candidateSha256: 'sha-b' }],
        },
      }),
    ).toBeNull()
  })

  it('quotes the recorded failure without inventing details', () => {
    expect(
      verificationAnomaly({
        phase: 'ready',
        error: '',
        data: {
          verification: { candidateSha256: 'sha-current' },
          verificationActivity: [
            {
              attemptNumber: 1,
              candidateSha256: 'sha-old',
              blocking: ['场景失败'],
              failureKind: 'assertion',
              verifiedAt: '2026-12-03T00:00:00.000Z',
            },
          ],
        },
      }),
    ).toEqual({
      blocking: ['场景失败'],
      failureKind: 'assertion',
      verifiedAt: '2026-12-03T00:00:00.000Z',
    })
    expect(
      verificationAnomaly({
        phase: 'ready',
        error: '',
        data: { verificationActivity: [{ attemptNumber: 1, candidateSha256: 'sha-old' }] },
      }),
    ).toEqual({ blocking: [], failureKind: '', verifiedAt: '' })
  })
})

describe('client verification scenario rows', () => {
  it('maps recorded scenarios and defaults missing evidence', () => {
    const rows = verificationScenarioRows({
      phase: 'ready',
      error: '',
      data: {
        verification: {
          scenarios: [
            { scenario: '核对名称', status: 'pass' },
            { status: 'fail', evidence: '断言失败' },
          ],
        },
      },
    })
    expect(rows).toHaveLength(2)
    expect(rows[0]?.name).toBe('核对名称')
    expect(rows[0]?.evidence).toBe('')
    expect(rows[1]?.name).toBeUndefined()
    expect(rows[1]?.status).toBe('fail')
    expect(rows[1]?.evidence).toBe('断言失败')
  })

  it('returns an empty list without verification data', () => {
    expect(verificationScenarioRows({ phase: 'ready', data: null, error: '' })).toEqual([])
    expect(verificationScenarioRows({ phase: 'ready', data: {}, error: '' })).toEqual([])
    expect(
      verificationScenarioRows({
        phase: 'ready',
        data: { verification: { scenarios: [] } },
        error: '',
      }),
    ).toEqual([])
  })
})

describe('client stage activity', () => {
  it('shows the empty hint when a stage has no recorded attempts', () => {
    const tree = renderTree(StageActivity({ t: translate, stage: 'product' }))
    expect(byClass(tree, 'flb-stage-activity')).toHaveLength(1)
    expect(byClass(tree, 'flb-stage-activity-empty')).toHaveLength(1)
    expect(byClass(tree, 'flb-stage-activity-list')).toHaveLength(0)
    expect(textOf(byClass(tree, 'flb-stage-activity-empty')[0])).toContain('stage.activity.empty')
    expect(textOf(byClass(tree, 'flb-stage-activity-empty')[0])).toContain(
      'stage.activity.emptyHint',
    )
  })

  it('treats a missing detail as an idle empty stage', () => {
    const tree = renderTree(StageActivity({ t: translate, stage: 'product', detail: null }))
    expect(byClass(tree, 'flb-stage-activity-empty')).toHaveLength(1)
    expect(byClass(tree, 'flb-error-inline')).toHaveLength(0)
  })

  it('renders the recorded detail error instead of a generic message', () => {
    const tree = renderTree(
      StageActivity({
        t: translate,
        stage: 'verification',
        detail: { phase: 'error', data: null, error: '读取需求失败' },
      }),
    )
    const alert = byClass(tree, 'flb-error-inline')
    expect(alert).toHaveLength(1)
    expect(alert[0]?.props['role']).toBe('alert')
    expect(textOf(alert[0])).toBe('读取需求失败')
  })

  it('falls back to the shared error copy when the detail has no message', () => {
    const tree = renderTree(
      StageActivity({
        t: translate,
        stage: 'verification',
        detail: { phase: 'error', data: null, error: '' },
      }),
    )
    expect(textOf(byClass(tree, 'flb-error-inline')[0])).toBe('wb.error')
  })

  it('lists analysis attempts newest first', () => {
    const tree = renderTree(
      StageActivity({
        t: translate,
        stage: 'product',
        detail: {
          phase: 'ready',
          error: '',
          data: {
            analysisActivity: [
              { attempt: 1, outcome: 'failed', createdAt: '2026-01-01T00:00:00.000Z' },
              { attempt: 2, outcome: 'completed', createdAt: '2026-01-02T00:00:00.000Z' },
            ],
          },
        },
      }),
    )
    const list = byClass(tree, 'flb-stage-activity-list')
    expect(list).toHaveLength(1)
    const rows = directChildrenByTag(list[0], 'li')
    expect(rows).toHaveLength(2)
    expect(textOf(rows[0])).toContain('第 2 次')
    expect(textOf(rows[1])).toContain('第 1 次')
    expect(rows[0]?.props['data-tone']).toBe('success')
    expect(rows[1]?.props['data-tone']).toBe('error')
  })

  it('lists verification attempts with their blocking reasons', () => {
    const tree = renderTree(
      StageActivity({
        t: translate,
        stage: 'verification',
        detail: {
          phase: 'ready',
          error: '',
          data: {
            verificationActivity: [
              {
                attemptId: 'verify-1',
                attemptNumber: 1,
                planVersion: 2,
                candidateSha256: 'sha-1',
                verdict: 'block',
                failureKind: 'assertion',
                blocking: ['失败断言'],
                verifiedAt: '2026-01-02T00:00:00.000Z',
                sessionId: 'session-1',
              },
            ],
          },
        },
      }),
    )
    const rows = directChildrenByTag(byClass(tree, 'flb-stage-activity-list')[0], 'li')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.props['data-tone']).toBe('error')
    expect(textOf(rows[0])).toContain('失败断言')
    expect(textOf(rows[0])).toContain('assertion')
    expect(textOf(rows[0])).toContain('session-1')
  })

  it('treats malformed attempt records as no activity', () => {
    const product = renderTree(
      StageActivity({
        t: translate,
        stage: 'product',
        detail: malformedDetail({ phase: 'ready', error: '', data: { analysisActivity: null } }),
      }),
    )
    expect(byClass(product, 'flb-stage-activity-empty')).toHaveLength(1)
    const verification = renderTree(
      StageActivity({
        t: translate,
        stage: 'verification',
        detail: malformedDetail({
          phase: 'ready',
          error: '',
          data: { verificationActivity: null },
        }),
      }),
    )
    expect(byClass(verification, 'flb-stage-activity-empty')).toHaveLength(1)
  })

  it('falls back to the row index when a verification attempt has no id', () => {
    const detail = {
      phase: 'ready',
      error: '',
      data: { verificationActivity: [{ attemptNumber: 1, planVersion: 1, verdict: 'pass' }] },
    }
    const raw = StageActivity({ t: translate, stage: 'verification', detail })
    const attemptRows = flatten(raw).filter((node) => node.type === VerificationAttemptRow)
    expect(attemptRows).toHaveLength(1)
    expect(attemptRows[0]?.props['key']).toBe('v-0-0')

    const rendered = renderTree(raw)
    const rows = directChildrenByTag(byClass(rendered, 'flb-stage-activity-list')[0], 'li')
    expect(rows).toHaveLength(1)
    expect(textOf(rows[0])).toContain('stage.activity.verdict.pass')
  })

  it('locates the attempt behind the verdict instead of the newest round when the history expands', () => {
    const rendered = renderTree(
      StageActivity({
        t: translate,
        stage: 'verification',
        detail: {
          phase: 'ready',
          error: '',
          data: {
            verification: { candidateSha256: 'sha-v1', verifiedAt: '2026-01-02T00:00:00.000Z' },
            verificationActivity: [
              {
                attemptId: 'attempt-v1',
                attemptNumber: 1,
                planVersion: 1,
                candidateSha256: 'sha-v1',
                verdict: 'block',
                blocking: ['上次阻塞'],
                verifiedAt: '2026-01-02T00:00:00.000Z',
              },
              {
                attemptId: 'attempt-v2',
                attemptNumber: 2,
                planVersion: 1,
                candidateSha256: 'sha-v2',
                verdict: 'pass',
                verifiedAt: '2026-01-03T00:00:00.000Z',
              },
            ],
          },
        },
      }),
    )
    const rows = directChildrenByTag(byClass(rendered, 'flb-stage-activity-list')[0], 'li')
    expect(rows).toHaveLength(2)
    expect(textOf(rows[0])).toContain('第 2 次')
    expect(rows[0]?.props['data-located']).toBe('false')
    expect(textOf(rows[1])).toContain('第 1 次')
    expect(rows[1]?.props['data-located']).toBe('true')
    expect(textOf(rows[1])).toContain('stage.activity.located')
  })
})

describe('client verification location', () => {
  it('locates the recorded attempt behind the verdict even when a newer attempt exists', () => {
    const attempt = referencedVerificationAttempt({
      phase: 'ready',
      error: '',
      data: {
        verification: { candidateSha256: 'sha-v1', verifiedAt: '2026-01-02T00:00:00.000Z' },
        verificationActivity: [
          {
            attemptId: 'attempt-v1',
            attemptNumber: 1,
            candidateSha256: 'sha-v1',
            verdict: 'block',
            blocking: ['场景失败'],
            verifiedAt: '2026-01-02T00:00:00.000Z',
          },
          {
            attemptId: 'attempt-v2',
            attemptNumber: 2,
            candidateSha256: 'sha-v2',
            verdict: 'pass',
            verifiedAt: '2026-01-03T00:00:00.000Z',
          },
        ],
      },
    })
    expect(attempt?.attemptId).toBe('attempt-v1')
    expect(attempt?.attemptNumber).toBe(1)
  })

  it('matches a retried candidate by its recorded time rather than its latest attempt', () => {
    const attempt = referencedVerificationAttempt({
      phase: 'ready',
      error: '',
      data: {
        verification: { candidateSha256: 'sha-v1', verifiedAt: '2026-01-02T00:00:00.000Z' },
        verificationActivity: [
          {
            attemptId: 'attempt-v1-a1',
            attemptNumber: 1,
            candidateSha256: 'sha-v1',
            verifiedAt: '2026-01-02T00:00:00.000Z',
          },
          {
            attemptId: 'attempt-v1-a2',
            attemptNumber: 2,
            candidateSha256: 'sha-v1',
            verifiedAt: '2026-01-04T00:00:00.000Z',
          },
        ],
      },
    })
    expect(attempt?.attemptId).toBe('attempt-v1-a1')
  })

  it('does not treat a historical attempt without a candidate as the current verification', () => {
    const incomplete = {
      phase: 'ready',
      error: '',
      data: {
        verification: { verdict: 'pass' },
        verificationActivity: [{ attemptNumber: 1, verdict: 'pass' }],
      },
    }
    expect(referencedVerificationAttempt(incomplete)).toBeNull()
    expect(
      referencedVerificationAttempt({
        phase: 'ready',
        error: '',
        data: { verification: { candidateSha256: 'candidate' } },
      }),
    ).toBeNull()
  })

  it('locates an older candidate by its attempt number when attempt IDs are unavailable', () => {
    const node = renderTree(
      StageActivity({
        t: translate,
        stage: 'verification',
        detail: {
          phase: 'ready',
          error: '',
          data: {
            verification: { candidateSha256: 'sha-v1', verifiedAt: '2026-01-02T00:00:00Z' },
            verificationActivity: [
              {
                attemptNumber: 1,
                candidateSha256: 'sha-v1',
                verifiedAt: '2026-01-02T00:00:00Z',
                verdict: 'pass',
              },
              {
                attemptNumber: 2,
                candidateSha256: 'sha-v1',
                verifiedAt: '2026-01-03T00:00:00Z',
                verdict: 'block',
              },
              { attemptNumber: 1, verdict: 'block' },
            ],
          },
        },
      }),
    )
    const rows = directChildrenByTag(byClass(node, 'flb-stage-activity-list')[0], 'li')
    expect(rows.map((row) => row.props['data-located'])).toEqual(['false', 'false', 'true'])
  })

  it('has nothing to locate when no recorded attempt matches the verdict', () => {
    expect(
      referencedVerificationAttempt({
        phase: 'ready',
        error: '',
        data: {
          verification: { candidateSha256: 'sha-missing' },
          verificationActivity: [
            { attemptId: 'attempt-old', attemptNumber: 1, candidateSha256: 'sha-old' },
          ],
        },
      }),
    ).toBeNull()
  })

  it('has nothing to locate without a verdict or recorded attempts', () => {
    expect(referencedVerificationAttempt({ phase: 'ready', data: null, error: '' })).toBeNull()
    expect(
      referencedVerificationAttempt({
        phase: 'ready',
        error: '',
        data: {
          verificationActivity: [{ attemptId: 'attempt-old', attemptNumber: 1 }],
        },
      }),
    ).toBeNull()
    expect(
      referencedVerificationAttempt({
        phase: 'ready',
        error: '',
        data: { verification: { candidateSha256: 'sha-v1' }, verificationActivity: [] },
      }),
    ).toBeNull()
  })
})

describe('client analysis attempt row', () => {
  it('renders a failed attempt with detail, tool calls and model', () => {
    const rendered = renderTree(
      AnalysisAttemptRow({
        t: translate,
        attempt: {
          attempt: 2,
          requirementVersion: 3,
          kind: 'initial',
          outcome: 'failed',
          detail: '命令超时',
          createdAt: '2026-01-02T03:04:05.000Z',
          toolCalls: ['grep', 'read'],
          model: 'deepseek-v4',
        },
      }),
    )
    const row = vnodeOf(rendered)
    expect(row.props['className']).toBe('flb-activity-row')
    expect(row.props['data-tone']).toBe('error')
    expect(textOf(row)).toContain('第 2 次')
    expect(textOf(row)).toContain('v3')
    expect(textOf(row)).toContain('initial')
    expect(textOf(byClass(row, 'flb-activity-text')[0])).toBe('命令超时')
    expect(textOf(byClass(row, 'flb-activity-tools')[0])).toContain('工具调用')
    expect(byClass(byClass(row, 'flb-activity-tools')[0], 'flb-chip')).toHaveLength(2)
    expect(textOf(row)).toContain('模型 deepseek-v4')
    const outcomeChip = byClass(row, 'flb-chip').at(0)
    expect(outcomeChip?.props['data-tone']).toBe('error')
    expect(textOf(outcomeChip)).toBe('failed')
  })

  it('marks stale attempts and omits absent sections', () => {
    const rendered = renderTree(
      AnalysisAttemptRow({
        t: translate,
        attempt: { attempt: 1, requirementVersion: 4, kind: 'revised', outcome: 'stale' },
      }),
    )
    const row = vnodeOf(rendered)
    expect(row.props['data-tone']).toBe('warn')
    expect(byClass(row, 'flb-activity-text')).toHaveLength(0)
    expect(byClass(row, 'flb-activity-tools')).toHaveLength(0)
    expect(textOf(row)).toContain('v4 · revised')
    const outcomeChip = byClass(row, 'flb-chip').at(0)
    expect(outcomeChip?.props['data-tone']).toBe('warn')
    expect(textOf(outcomeChip)).toBe('stale')
  })

  it('uses the translated outcome label and skips an empty tool list', () => {
    const translated: Translate = (key, params) =>
      key === 'stage.activity.outcome.passed' ? '通过' : translate(key, params)
    const rendered = renderTree(
      AnalysisAttemptRow({
        t: translated,
        attempt: {
          attempt: 3,
          requirementVersion: 1,
          kind: 'initial',
          outcome: 'passed',
          toolCalls: [],
        },
      }),
    )
    const row = vnodeOf(rendered)
    expect(row.props['data-tone']).toBe('success')
    expect(textOf(byClass(row, 'flb-chip')[0])).toBe('通过')
    expect(byClass(row, 'flb-activity-tools')).toHaveLength(0)
  })
})

describe('client verification attempt row', () => {
  it('renders a blocked attempt with failure kind, blocking reasons and session', () => {
    const rendered = renderTree(
      VerificationAttemptRow({
        t: translate,
        attempt: {
          attemptNumber: 2,
          planVersion: 3,
          candidateSha256: 'a'.repeat(20),
          verdict: 'block',
          failureKind: 'assertion',
          blocking: ['断言失败', '超时'],
          verifiedAt: '2026-01-02T00:00:00.000Z',
          sessionId: 'session-9',
        },
      }),
    )
    const row = vnodeOf(rendered)
    expect(row.props['data-tone']).toBe('error')
    expect(textOf(row)).toContain('第 2 次')
    expect(textOf(row)).toContain('v3')
    expect(textOf(row)).toContain(`${'a'.repeat(16)}…`)
    expect(textOf(row)).toContain('assertion')
    const blocking = byClass(row, 'flb-activity-blocking')
    expect(blocking).toHaveLength(1)
    expect(byTag(blocking[0], 'li')).toHaveLength(2)
    expect(textOf(row)).toContain('session-9')
    const verdictChip = byClass(row, 'flb-chip').at(0)
    expect(verdictChip?.props['data-tone']).toBe('error')
    expect(textOf(verdictChip)).toBe('stage.activity.verdict.block')
  })

  it('renders a passing attempt without failure details', () => {
    const rendered = renderTree(
      VerificationAttemptRow({
        t: translate,
        attempt: { attemptNumber: 1, planVersion: 1, verdict: 'pass' },
      }),
    )
    const row = vnodeOf(rendered)
    expect(row.props['data-tone']).toBe('success')
    expect(textOf(row)).toContain('v1')
    expect(textOf(row)).toContain('—')
    expect(byClass(row, 'flb-activity-blocking')).toHaveLength(0)
    const verdictChip = byClass(row, 'flb-chip').at(0)
    expect(verdictChip?.props['data-tone']).toBe('success')
    expect(textOf(verdictChip)).toBe('stage.activity.verdict.pass')
  })
})

describe('client build dictionaries', () => {
  it('keeps both locales on the same keys with non-empty copy', () => {
    expect(Object.keys(zh)).toEqual(Object.keys(en))
    for (const copy of Object.values(zh)) expect(copy.length).toBeGreaterThan(0)
    for (const copy of Object.values(en)) expect(copy.length).toBeGreaterThan(0)
  })
})
