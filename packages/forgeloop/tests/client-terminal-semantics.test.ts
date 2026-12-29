import { beforeAll, describe, expect, it } from 'vitest'

/**
 * 天工页终态语义与运行身份显示的只读测试：
 * - committed 与服务端一样属于终态，“进行中”筛选不能把它算进去；
 * - 取消需求的任务不进入进度分母；
 * - 终态需求不再渲染历史门禁警告；
 * - 搜索范围提示使用实际请求上限；
 * - 页脚运行身份在缺失与不一致时给出明确文案。
 * 这里不启动浏览器，也不访问网络。
 */

interface VNode {
  type: unknown
  props: Record<string, unknown>
  children: unknown[]
}

type ClientModule = typeof import('../src/client/parts/zzzz-register.ts')
type InstalledClient = ReturnType<ClientModule['install']>

interface ClientExports {
  name: InstalledClient['name']
  inject: InstalledClient['inject']
  apply: (ctx: unknown) => void
  __components: { BuildStamp: InstalledClient['__components']['BuildStamp'] }
  __rules: InstalledClient['__rules']
}

const dictionaries = new Map<string, Record<string, Record<string, string>>>()
let exportsValue: ClientExports
let t: (key: string, params?: Record<string, unknown>) => string

function interpolate(template: string, params?: Record<string, unknown>): string {
  if (!params) return template
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    Object.hasOwn(params, key) ? String(params[key]) : match,
  )
}

function flatten(children: unknown[]): unknown[] {
  const result: unknown[] = []
  for (const child of children) {
    if (Array.isArray(child)) result.push(...flatten(child))
    else result.push(child)
  }
  return result
}

function createElement(
  type: unknown,
  props: Record<string, unknown> | null,
  ...children: unknown[]
): VNode {
  return { type, props: props || {}, children: flatten(children) }
}

const fakeReact = {
  createElement,
  useState: (initial: unknown) => [initial, () => {}],
  useEffect: () => {},
  useCallback: (callback: () => unknown) => callback,
  useRef: () => ({ current: null }),
  useMemo: (factory: () => unknown) => factory(),
}

function isVNode(value: unknown): value is VNode {
  return typeof value === 'object' && value !== null && 'type' in value && 'props' in value
}

type ComponentFunction = (props: Record<string, unknown>) => unknown

function isComponent(value: unknown): value is ComponentFunction {
  return typeof value === 'function'
}

const NOW = '2026-11-08T02:00:00.000Z'
const RATE: ReliabilityContract.ReliabilityRateView = { pass: 0, total: 0, rate: null }
const RATIO: ReliabilityContract.RatioValue = {
  state: 'no-sample',
  numerator: 0,
  denominator: 0,
  value: null,
}
const QUANTILE: ReliabilityContract.QuantileValue = {
  state: 'no-sample',
  samples: 0,
  p50Minutes: null,
  p90Minutes: null,
}

function requirementView(overrides: Partial<RequirementView> = {}): RequirementView {
  return { reqId: 'req-1', status: 'draft', version: 1, planVersion: null, ...overrides }
}

function taskView(overrides: Partial<TaskView> = {}): TaskView {
  return {
    taskId: 't1',
    reqId: 'req-1',
    planVersion: 1,
    state: 'pending',
    goal: '任务',
    dependsOn: [],
    files: [],
    ...overrides,
  }
}

function detailState(overrides: Partial<DetailStateView> = {}): DetailStateView {
  return { phase: 'ready', data: null, error: '', ...overrides }
}

function boardView(overrides: Partial<BoardView> = {}): BoardView {
  return {
    generatedAt: NOW,
    requirements: [],
    summary: { requirements: 0, active: 0, tasks: 0, delivered: 0, issues: 0, blocking: 0 },
    project: 'project',
    ...overrides,
  }
}

function libraryEntryView(overrides: Partial<LibraryEntryView> = {}): LibraryEntryView {
  return { id: 'entry', title: '条目', domain: '', ...overrides }
}

function libraryFilter(overrides: Partial<FilterView> = {}): FilterView {
  return { query: '', status: 'current', topic: 'all', domain: 'all', type: 'all', ...overrides }
}

function reliabilityGate(
  status: ReliabilityContract.ReliabilityGate['status'],
): ReliabilityContract.ReliabilityGate {
  return {
    id: status,
    label: status,
    status,
    command: 'npm test',
    measured: null,
    unit: '',
    threshold: null,
    durationMs: null,
    at: NOW,
  }
}

function emptyFaultInjection(): ReliabilityContract.FaultInjectionMetrics {
  return {
    scenarios: [],
    totalScenarios: 15,
    coveredScenarios: 0,
    scenarioCoverageRate: null,
    records: 0,
    byLevel: {},
    detectionRate: null,
    classificationAccuracy: null,
    recoveryCorrectRate: null,
    autoRecoverySuccessRate: null,
    duplicateSideEffects: 0,
    consistencyAnomalies: 0,
    recoveryP50Ms: null,
    recoveryP95Ms: null,
    recoverySamples: 0,
    failed: 0,
    alerts: 0,
    humanInterventions: 0,
  }
}

function reliabilityReport(
  snapshot: Partial<ReliabilityContract.ReliabilitySnapshotView> = {},
): ReliabilityContract.ReliabilityReportView {
  return {
    project: 'forgeloop',
    generatedAt: NOW,
    revision: 'abcdef0',
    measurement: { asOf: NOW, commit: 'abcdef0', branch: 'main', source: 'snapshot' },
    window: { key: 'all', from: null, to: NOW },
    snapshot: {
      availability: 'fresh',
      path: '',
      generatedAt: NOW,
      commit: 'abcdef0',
      branch: 'main',
      dirty: false,
      behindCommits: null,
      ageSeconds: null,
      packageVersion: '0.0.0',
      gates: [],
      tests: null,
      coverage: null,
      keyCoverage: null,
      mutation: null,
      budgets: null,
      suppressions: 0,
      provenance: null,
      environment: null,
      stability: null,
      error: '',
      warnings: [],
      ...snapshot,
    },
    runtime: {
      verification: RATE,
      firstPassVerification: RATE,
      businessReview: RATE,
      deployment: RATE,
      failureRounds: { total: 0, requirements: 0, perRequirement: null, byStage: {} },
      tasks: { total: 0, delivered: 0, failed: 0, blocked: 0, awaitingUser: 0, running: 0 },
      ops: { opened: 0, closed: 0, recovered: 0, unresolved: 0, mttrSeconds: null },
      candidateBuilds: 0,
      deploymentFailures: [],
      deploymentIntents: {
        verified: 0,
        failed: 0,
        rolledBack: 0,
        pending: 0,
        total: 0,
        rate: RATE,
        byState: {},
      },
      trend: [],
      recentEvents: [],
    },
    history: { samples: [], snapshots: [], sampleLimit: 0, snapshotHistoryLimit: 0 },
    dev: {
      definitionVersion: 0,
      window: { key: 'all', from: null, to: NOW },
      previous: null,
      startup: { state: 'no-sample', started: RATIO, waits: QUANTILE, notStarted: [] },
      commit: { state: 'no-sample', completed: RATIO, cycle: QUANTILE, pending: [] },
      firstPass: { state: 'no-sample', passed: RATIO, environmentBlocked: 0, noResult: 0 },
      manual: {
        state: 'no-sample',
        rate: RATIO,
        minutes: null,
        samples: 0,
        unknownDuration: 0,
        requirements: [],
      },
    },
    delivery: {
      cutoff: NOW,
      groups: [],
      durations: { samples: 0, medianMinutes: null, p90Minutes: null, delivered: [], pending: [] },
      interventions: { requirements: [], totalRequirements: 0, totalMinutes: 0, unknownCount: 0 },
    },
    failureStages: [],
    dispatch: [],
    scenarioCoverage: [],
    testMetrics: {
      window: { key: 'all', from: null, to: NOW },
      verification: {
        attempts: 0,
        passed: 0,
        blocked: 0,
        passRate: null,
        requirements: 0,
        attemptsPerRequirement: null,
        distinctCandidates: 0,
        repeatedAttempts: 0,
        firstAttempt: RATE,
        firstCandidateSuccess: RATE,
        firstCandidateVerification: RATE,
        firstCandidateReview: RATE,
        firstCandidateDelivery: RATE,
        finalDeliverySuccess: RATE,
        repairSuccess: RATE,
        failureKinds: [],
      },
      evidence: {
        evaluatedRequirements: 0,
        unreadableReports: 0,
        attemptsWithReport: 0,
        identityMismatches: 0,
        identityMismatchFields: [],
        identityIncomplete: 0,
        missingReports: 0,
        reportHashMismatches: 0,
        legacyReports: 0,
        validReports: 0,
        invalidReports: 0,
        invalidLatestReports: 0,
        requiredScenarios: 0,
        requiredScenariosPassed: 0,
        requiredScenarioRate: null,
        acceptanceCriteria: 0,
        acceptanceCovered: 0,
        acceptanceCoverage: null,
        positiveCovered: 0,
        positiveCoverage: null,
        negativeCovered: 0,
        negativeCoverage: null,
        integrityViolations: 0,
        planChangeReasons: 0,
        planChangesWithoutReason: 0,
      },
      efficiency: {
        attempts: 0,
        attemptsWithCommandStats: 0,
        commandRecords: 0,
        commandsExecuted: 0,
        commandsReused: 0,
        commandReuseRate: null,
        executedDurationMs: 0,
        reusedOriginalDurationMs: 0,
        wallClockSamples: 0,
        wallClockP50Ms: null,
        wallClockP95Ms: null,
        reuseViolations: 0,
      },
      faultInjection: emptyFaultInjection(),
      deliveryArchive: null,
    },
    warnings: [],
  }
}

function renderVNode(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(renderVNode)
  if (!isVNode(value)) return value
  if (isComponent(value.type)) {
    const children = value.children.length <= 1 ? value.children[0] : value.children
    return renderVNode(value.type({ ...value.props, children }))
  }
  return {
    type: value.type,
    props: value.props,
    children: value.children.map(renderVNode),
  }
}

function walk(node: unknown, visit: (node: VNode) => void): void {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit)
    return
  }
  if (!isVNode(node)) return
  visit(node)
  for (const child of node.children) walk(child, visit)
}

function textOf(node: unknown): string {
  let text = ''
  walk(node, (current) => {
    for (const child of current.children) {
      if (typeof child === 'string' || typeof child === 'number') text += String(child)
    }
  })
  return text
}

beforeAll(async () => {
  Object.assign(globalThis, {
    window: {
      __ModuleLoader__: {
        load(options: {
          id: string
          factory: (require: (name: string) => unknown) => ClientExports
        }) {
          exportsValue = options.factory((name) => {
            if (name === 'react') return fakeReact
            throw new Error(`client.js 只允许 require('react')，收到 ${name}`)
          })
        },
      },
    },
  })
  await import('../src/client/parts/zzzz-register.ts')

  const ctx = {
    effect: (callback: () => () => void) => {
      callback()
      return () => {}
    },
    locale: {
      register: (namespace: string, dicts: Record<string, Record<string, string>>) => {
        dictionaries.set(namespace, dicts)
        return () => {}
      },
      bind: () => (key: string) => key,
    },
    slots: {
      inject: (_key: string, callback: () => unknown) => {
        callback()
        return () => {}
      },
      register: () => () => {},
    },
    uiConversation: {
      events: {
        register: () => () => {},
      },
    },
  }
  exportsValue.apply(ctx)

  const dictionary = dictionaries.get('forgeloop-board')
  expect(dictionary).toBeDefined()
  if (!dictionary) throw new Error('forgeloop-board 字典未注册')
  const zh = dictionary['zh']
  t = (key, params) => interpolate(zh?.[key] ?? key, params)
})

describe('terminal semantics', () => {
  it('shows the DSH workspace title instead of the tenant key', () => {
    const rules = exportsValue.__rules
    expect(
      rules.boardProjectLabel(
        boardView({ project: 'ws-2844648b', workspace: { title: 'ForgeLoop' } }),
      ),
    ).toBe('ForgeLoop')
    expect(
      rules.boardProjectLabel(boardView({ project: 'ws-2844648b', workspace: { title: '   ' } })),
    ).toBe('ws-2844648b')
    expect(rules.boardProjectLabel(boardView({ project: 'legacy' }))).toBe('legacy')
  })

  it('renders the session requirement tail only on the latest turn', () => {
    const rules = exportsValue.__rules
    expect(rules.shouldRenderSessionTail('forgeloop', 3, 5)).toBe(false)
    expect(rules.shouldRenderSessionTail('forgeloop', 5, 5)).toBe(true)
    expect(rules.shouldRenderSessionTail('forgeloop', { turn: 3 }, 5)).toBe(false)
    expect(rules.shouldRenderSessionTail('forgeloop', { turn: 5 }, 5)).toBe(true)
    // 非 ForgeLoop 会话不显示。
    expect(rules.shouldRenderSessionTail('standard', 5, 5)).toBe(false)
    expect(rules.shouldRenderSessionTail(undefined, 5, 5)).toBe(false)
    // 轮次未知时保留显示，避免旧宿主或加载中把内容整体藏掉。
    expect(rules.shouldRenderSessionTail('forgeloop', 5, null)).toBe(true)
    expect(rules.shouldRenderSessionTail('forgeloop', undefined, 5)).toBe(true)
  })

  it('treats committed as terminal, matching the server status set', () => {
    const rules = exportsValue.__rules
    for (const status of ['committed', 'accepted', 'rejected', 'cancelled']) {
      expect(rules.isTerminalStatus(status), status).toBe(true)
    }
    for (const status of ['draft', 'specified', 'developing', 'verifying']) {
      expect(rules.isTerminalStatus(status), status).toBe(false)
    }
  })

  it('excludes drafts and all terminal states from the active filter', () => {
    const requirements = [
      requirementView({ reqId: 'draft', status: 'draft' }),
      requirementView({ reqId: 'specified', status: 'specified' }),
      requirementView({ reqId: 'committed', status: 'committed' }),
      requirementView({ reqId: 'cancelled', status: 'cancelled' }),
    ]
    const active = exportsValue.__rules.filterRequirements(requirements, 'active', [])
    expect(active.map((item) => item.reqId)).toEqual(['specified'])
  })

  it('keeps cancelled tasks out of the progress denominator', () => {
    const tasks = [taskView({ taskId: 'a' }), taskView({ taskId: 'b' })]
    expect(
      exportsValue.__rules.tasksForProgress(requirementView({ status: 'cancelled' }), tasks),
    ).toEqual([])
    expect(
      exportsValue.__rules.tasksForProgress(requirementView({ status: 'developing' }), tasks),
    ).toEqual(tasks)
  })

  it('does not show legacy gate warnings on terminal requirements', () => {
    expect(exportsValue.__rules.showsLegacyGateWarnings('committed')).toBe(false)
    expect(exportsValue.__rules.showsLegacyGateWarnings('cancelled')).toBe(false)
    expect(exportsValue.__rules.showsLegacyGateWarnings('specified')).toBe(true)
  })
})

describe('search scope copy', () => {
  it('uses the actual board limit instead of a hard-coded 50', () => {
    const text = exportsValue.__rules.searchScopeText(t, 100)
    expect(text).toContain('最多显示 100 条')
    expect(text).not.toContain('50')
    const dictionary = dictionaries.get('forgeloop-board')
    if (!dictionary) throw new Error('forgeloop-board 字典未注册')
    expect(dictionary['zh']?.['overview.searchScope']).toContain('{limit}')
    expect(dictionary['en']?.['overview.searchScope']).toContain('{limit}')
  })
})

describe('build stamp', () => {
  it('renders version, client digest and a source mismatch warning', () => {
    const page = renderVNode(
      exportsValue.__components.BuildStamp({
        t,
        build: {
          version: '0.0.2',
          startedAt: '2026-11-05T13:50:17.518Z',
          clientSha256: 'b'.repeat(64),
          sourceClientSha256: 'c'.repeat(64),
          sourceMatches: 'mismatch',
        },
      }),
    )
    const text = textOf(page)
    expect(text).toContain('运行 0.0.2')
    expect(text).toContain('bbbbbbbbbbbbbbbb…')
    expect(text).toContain('界面与源码不一致')
    expect(text).toContain('cccccccccccccccc…')
  })

  it('renders a clear missing state when the host has no identity', () => {
    const page = renderVNode(exportsValue.__components.BuildStamp({ t, build: null }))
    expect(textOf(page)).toBe('运行版本未记录')
  })
})

describe('需要处理队列', () => {
  const items = [
    {
      issueId: 'i1',
      reqId: 'req-1',
      requirementTitle: '把可靠性标签页名称修改为度量',
      taskId: 't1',
      taskGoal: '更新页签显示名称',
      severity: 'blocking',
      priority: 'blocked',
      title: '测试方案生成失败',
      detail: '尚无可用测试结果',
    },
    {
      issueId: 'i2',
      reqId: 'req-2',
      requirementTitle: '周报统计范围',
      taskGoal: '',
      severity: 'attention',
      priority: 'input',
      title: '需明确统计范围',
      detail: '',
    },
  ]

  it('maps the server rows without re-aggregating or guessing', () => {
    const rows = exportsValue.__rules.attentionRows(t, items)
    expect(rows.map((row) => row.key)).toEqual(['i1', 'i2'])
    expect(rows.map((row) => row.priorityLabel)).toEqual(['阻塞', '待输入'])
    expect(rows[0]).toMatchObject({
      target: '更新页签显示名称',
      stage: '任务',
      actionLabel: '查看任务 ↗',
      reqId: 'req-1',
      taskId: 't1',
    })
    expect(rows[1]).toMatchObject({
      target: '周报统计范围',
      stage: '需求',
      actionLabel: '查看需求 ↗',
      reqId: 'req-2',
      taskId: '',
    })
  })

  it('falls back to the recorded identities when display text is missing', () => {
    const rows = exportsValue.__rules.attentionRows(t, [
      {
        issueId: 'i3',
        reqId: 'req-3',
        requirementTitle: '',
        taskId: 't9',
        taskGoal: '',
        severity: 'blocking',
        priority: 'blocked',
        title: '对象已消失',
        detail: '',
      },
    ])
    expect(rows[0]).toMatchObject({ target: 't9', stage: '任务' })
  })
})

describe('summary rail and quality verdict', () => {
  it('turns snapshot availability, gate and coverage failures into one verdict', () => {
    const rules = exportsValue.__rules
    expect(rules.reliabilityVerdict(reliabilityReport({ availability: 'missing' }))).toMatchObject({
      tone: 'idle',
      code: 'missing',
    })
    expect(
      rules.reliabilityVerdict(
        reliabilityReport({
          availability: 'fresh',
          gates: [reliabilityGate('fail'), reliabilityGate('pass')],
          tests: {
            files: null,
            total: null,
            passed: null,
            failed: 2,
            skipped: null,
            durationMs: null,
          },
          coverage: {
            lines: 80,
            statements: 100,
            functions: 100,
            branches: 100,
            thresholds: { lines: 90, statements: 90, functions: 90, branches: 90 },
            files: [],
          },
        }),
      ),
    ).toMatchObject({
      tone: 'error',
      code: 'failed',
      failedGates: 1,
      failedTests: 2,
      lowCoverage: 1,
    })
    expect(
      rules.reliabilityVerdict(
        reliabilityReport({
          availability: 'fresh',
          gates: [reliabilityGate('pass')],
          tests: {
            files: null,
            total: null,
            passed: null,
            failed: 0,
            skipped: null,
            durationMs: null,
          },
        }),
      ),
    ).toMatchObject({ tone: 'success', code: 'pass' })
    expect(
      rules.reliabilityVerdict(reliabilityReport({ availability: 'stale', gates: [] })),
    ).toMatchObject({ tone: 'warn', code: 'stale' })
  })

  it('marks small samples as warning instead of pass or failure', () => {
    const rules = exportsValue.__rules
    expect(rules.reliabilityRateTone({ rate: 100, total: 3 }, 90)).toBe('warn')
    expect(rules.reliabilityRateTone({ rate: 100, total: 12 }, 90)).toBe('success')
    expect(rules.reliabilityRateTone({ rate: 60, total: 12 }, 90)).toBe('error')
    expect(rules.reliabilityRateTone(null, 90)).toBe('idle')
  })

  it('shortens requirement ids only for dense tree labels', () => {
    expect(exportsValue.__rules.shortReqId('req-20261031091537-a0b4bc')).toBe('…a0b4bc')
    expect(exportsValue.__rules.shortReqId('plain')).toBe('plain')
  })
})

describe('requirement focus', () => {
  it('does not infer an analysis failure merely because retry is available', () => {
    const focus = exportsValue.__rules.requirementFocus
    const pending = requirementView({ status: 'analysis_pending', actions: ['retry-analysis'] })
    expect(focus(t, pending)).toEqual({ tone: 'idle', text: '当前版本正在等待分析' })
    expect(focus(t, { ...pending, status: 'analysis_failed' })?.text).toBe('分析失败，可重新分析')
  })

  it('summarizes the next action from status and available actions', () => {
    const focus = exportsValue.__rules.requirementFocus
    expect(focus(t, requirementView({ status: 'specified', actions: ['build'] }))).toMatchObject({
      tone: 'brand',
      text: '可以构建候选安装包',
    })
    expect(focus(t, requirementView({ status: 'blocked', actions: [] }))).toMatchObject({
      tone: 'error',
    })
    expect(focus(t, requirementView({ status: 'cancelled', actions: [] }))).toBeNull()
    expect(
      focus(t, requirementView({ status: 'executing', actions: ['advance', 'stop', 'cancel'] })),
    ).toMatchObject({ tone: 'brand', text: '已批准，可执行任务' })
    expect(
      focus(t, requirementView({ status: 'executing', actions: ['verify', 'stop', 'cancel'] })),
    ).toMatchObject({
      tone: 'brand',
      text: '任务已交付，可运行验证',
    })
  })
})

describe('stage action buttons', () => {
  it('shows only the actions that belong to each stage column', () => {
    const rules = exportsValue.__rules
    expect(rules.stageActionsFor(['retry-analysis', 'cancel'], 'product')).toEqual([
      'retry-analysis',
    ])
    expect(rules.stageActionsFor(['advance', 'requeue', 'stop', 'cancel'], 'development')).toEqual([
      'advance',
      'requeue',
    ])
    expect(rules.stageActionsFor(['verify', 'cancel'], 'verification')).toEqual(['verify'])
    expect(
      rules.stageActionsFor(['verify', 'requeue', 'retry-analysis', 'cancel', 'advance'], 'all'),
    ).toEqual(['retry-analysis', 'advance', 'requeue', 'verify'])
    expect(rules.stageActionsFor(['plan'], 'development')).toEqual([])
    expect(rules.stageActionsFor(undefined, 'product')).toEqual([])
    expect(rules.STAGE_ACTIONS.has('advance')).toBe(true)
    expect(rules.STAGE_ACTIONS.has('cancel')).toBe(false)
  })
})

describe('按需求三列映射', () => {
  const analysis: AnalysisView = {
    businessPoints: [
      { id: 'BP-1', behavior: '页签显示为「度量」' },
      { id: 'BP-2', behavior: '页面标题同步' },
    ],
    acceptanceItems: [
      {
        title: '',
        status: '',
        reqId: 'req-1',
        clarifications: [],
        pointIds: ['BP-1'],
        then: '页签与无障碍名称一致',
        when: '',
      },
      {
        title: '',
        status: '',
        reqId: 'req-1',
        clarifications: [],
        pointIds: [],
        then: '旧记录没有编号',
        when: '',
      },
    ],
  }
  const planTasks = [
    taskView({ taskId: 't1', covers: ['BP-1'] }),
    taskView({ taskId: 't2', covers: ['BP-1', 'BP-2'] }),
    taskView({ taskId: 't3' }),
  ]

  it('groups acceptance under business points and keeps legacy items unlinked', () => {
    const rows = exportsValue.__rules.businessPointRows(analysis, planTasks)
    expect(rows.rows.map((row) => row.id)).toEqual(['BP-1', 'BP-2'])
    expect(rows.rows[0]).toMatchObject({
      text: '页签显示为「度量」',
      acceptance: ['页签与无障碍名称一致'],
      covers: ['t1', 't2'],
    })
    expect(rows.rows[1]?.covers).toEqual(['t2'])
    expect(rows.unlinked).toEqual(['旧记录没有编号'])
  })

  it('derives each stage status from recorded facts without guessing', () => {
    const rules = exportsValue.__rules
    const loading = rules.stageStatuses(
      t,
      requirementView({ status: 'executing' }),
      [],
      detailState({ phase: 'loading' }),
    )
    expect(loading.product).toEqual({ tone: 'idle', label: '读取中…' })

    const ready = rules.stageStatuses(
      t,
      requirementView({ status: 'executing' }),
      [taskView({ state: 'running' }), taskView({ taskId: 't2', state: 'delivered' })],
      detailState({
        data: {
          analysis,
          analysisActivity: [],
          verification: { fresh: true, verdict: 'pass', candidateSha256: 'a' },
        },
      }),
    )
    expect(ready.product).toEqual({ tone: 'success', label: '已形成说明' })
    expect(ready.development).toEqual({ tone: 'brand', label: '执行中' })
    expect(ready.verification).toEqual({ tone: 'success', label: '验证通过' })

    const failedAnalysis = rules.stageStatuses(
      t,
      requirementView({ status: 'analysis_failed' }),
      [],
      detailState({ data: { analysisActivity: [{ attempt: 1, outcome: 'failed' }] } }),
    )
    expect(failedAnalysis.product).toEqual({ tone: 'error', label: '分析失败' })

    const stale = rules.stageStatuses(
      t,
      requirementView({ status: 'executing' }),
      [],
      detailState({
        data: { verification: { fresh: false, verdict: 'pass', candidateSha256: 'a' } },
      }),
    )
    expect(stale.verification).toEqual({ tone: 'warn', label: '需重新验证' })

    const blocked = rules.stageStatuses(
      t,
      requirementView({ status: 'blocked' }),
      [taskView({ state: 'blocked' })],
      detailState({
        data: { verification: { fresh: true, verdict: 'block', candidateSha256: 'a' } },
      }),
    )
    expect(blocked.development).toEqual({ tone: 'error', label: '阻塞' })
    expect(blocked.verification).toEqual({ tone: 'error', label: '验证未通过' })

    const cancelled = rules.stageStatuses(
      t,
      requirementView({ status: 'cancelled' }),
      [],
      detailState({ data: {} }),
    )
    expect(cancelled.development.label).toBe('已取消')
    expect(cancelled.verification.label).toBe('尚无结论')
  })

  it('reports a verification anomaly only when it is not the current candidate', () => {
    const rules = exportsValue.__rules
    expect(
      rules.verificationAnomaly(
        detailState({
          data: {
            verification: { candidateSha256: 'a' },
            verificationActivity: [{ attemptNumber: 1, candidateSha256: 'a' }],
          },
        }),
      ),
    ).toBeNull()
    expect(
      rules.verificationAnomaly(
        detailState({
          data: {
            verification: { candidateSha256: 'a' },
            verificationActivity: [
              {
                attemptNumber: 2,
                candidateSha256: 'b',
                blocking: ['测试方案生成失败'],
                failureKind: 'test_error',
                verifiedAt: '2026-11-18T08:00:00.000Z',
              },
            ],
          },
        }),
      ),
    ).toEqual({
      blocking: ['测试方案生成失败'],
      failureKind: 'test_error',
      verifiedAt: '2026-11-18T08:00:00.000Z',
    })
  })

  it('lists verification scenarios with their recorded status', () => {
    const rows = exportsValue.__rules.verificationScenarioRows(
      detailState({
        data: {
          verification: {
            scenarios: [
              { scenario: '核对名称', status: 'pass' },
              { scenario: '无障碍名称', status: 'fail', evidence: '断言失败' },
            ],
          },
        },
      }),
    )
    expect(rows).toEqual([
      { name: '核对名称', status: 'pass', evidence: '' },
      { name: '无障碍名称', status: 'fail', evidence: '断言失败' },
    ])
  })
})

describe('需求库筛选', () => {
  const entries = [
    {
      id: 'a',
      title: '工作台展示口径',
      summary: '同一名称用于页签与标题',
      status: 'confirmed',
      topics: ['工作台'],
      domain: 'workbench',
    },
    {
      id: 'b',
      title: '候选交付条件',
      summary: '交付前核对候选身份',
      status: 'draft',
      topics: ['交付'],
      domain: 'delivery',
    },
    {
      id: 'c',
      title: '旧口径',
      summary: '已被取代的说明',
      status: 'superseded',
      topics: ['工作台'],
      domain: 'workbench',
    },
  ]

  it('shows current entries by default and recovers superseded ones by filter', () => {
    const rules = exportsValue.__rules
    expect(rules.filterLibraryEntries(entries, libraryFilter()).map((entry) => entry.id)).toEqual([
      'a',
      'b',
    ])
    expect(
      rules
        .filterLibraryEntries(entries, libraryFilter({ status: 'all' }))
        .map((entry) => entry.id),
    ).toEqual(['a', 'b', 'c'])
    expect(
      rules
        .filterLibraryEntries(entries, libraryFilter({ status: 'superseded' }))
        .map((entry) => entry.id),
    ).toEqual(['c'])
    expect(
      rules
        .filterLibraryEntries(entries, libraryFilter({ status: 'all', topic: '工作台' }))
        .map((e) => e.id),
    ).toEqual(['a', 'c'])
  })

  it('searches titles and summaries without inventing matches', () => {
    const rules = exportsValue.__rules
    expect(
      rules
        .filterLibraryEntries(entries, libraryFilter({ query: '候选' }))
        .map((entry) => entry.id),
    ).toEqual(['b'])
    expect(
      rules
        .filterLibraryEntries(entries, libraryFilter({ query: '页签' }))
        .map((entry) => entry.id),
    ).toEqual(['a'])
    expect(rules.filterLibraryEntries(entries, libraryFilter({ query: '不存在' }))).toEqual([])
  })

  it('counts descendants under the named parent and filters parents, leaves and unclassified entries', () => {
    const rules = exportsValue.__rules
    const nodes = [
      { id: 'delivery', name: '交付与上线', parent: '' },
      { id: 'admission', name: '系统准入', parent: 'engineering' },
      { id: 'engineering', name: '研发与推进', parent: '' },
      { id: 'planning', name: '规划与执行', parent: 'engineering' },
    ]
    const classified = [
      libraryEntryView({ id: 'a', domain: 'admission', topics: ['admission.analysis'] }),
      libraryEntryView({ id: 'b', domain: 'engineering', topics: ['admission.analysis'] }),
      libraryEntryView({ id: 'c', domain: 'planning' }),
      libraryEntryView({ id: 'd', domain: 'delivery' }),
      libraryEntryView({ id: 'e', domain: 'stale-domain' }),
      libraryEntryView({ id: 'f' }),
    ]
    expect(rules.libraryTopicDirectory(classified, nodes)).toMatchObject({
      roots: [
        { id: 'delivery', name: '交付与上线', count: 1, children: [] },
        {
          id: 'engineering',
          name: '研发与推进',
          count: 3,
          children: [
            { id: 'admission', name: '系统准入', count: 1 },
            { id: 'planning', name: '规划与执行', count: 1 },
          ],
        },
      ],
      unclassified: 2,
    })
    const ids = (selected: string) =>
      rules.filterLibraryTopic(classified, nodes, selected).map(({ id }) => id)
    expect(ids('engineering')).toEqual(['a', 'b', 'c'])
    expect(ids('admission')).toEqual(['a'])
    expect(ids('')).toEqual(['e', 'f'])
    expect(ids('*')).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
  })
})
