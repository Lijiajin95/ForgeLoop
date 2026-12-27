import { ReactRuntime, h } from './runtime'
import { ProjectMigrationPanel } from './part-apply-02'
import {
  BOARD_LIMIT,
  PAGE_VIEWS,
  QUEUE_PAGE_SIZE,
  STAGE_ACTIONS,
  StageActivity,
  attentionRows,
  filterRequirements,
  messageOf,
  requirementFocus,
  searchScopeText,
  showsLegacyGateWarnings,
} from './part-01'
import { Chip, formatMoment } from './shared'
import {
  BuildStamp,
  REQUIREMENT_TONES,
  actionRequest,
  actionSuccessKey,
  boardProjectLabel,
  createReader,
  statusLabel,
} from './part-03'
import { ActionButtons, StageActions } from './part-04'
import { BOARD_CSS, OPS_CSS, PAGE_CSS, POLISH_CSS, PRODUCT_CSS, RELIABILITY_CSS } from './part-05'
import { DetailPane, QueuePane, RELIABILITY_WINDOW_KEYS, t, wbTasksOf } from './part-apply-01'
import { ProductPane } from './part-apply-02'
import { ReliabilityPane } from './part-apply-03'
import { OpsPane, StageBoard } from './part-apply-04'

type BoardSelection = SelectionStateView & { planVersion?: number }
type SelectionPlanInput = Omit<BoardSelection, 'planVersion'> & {
  planVersion?: number | null | undefined
}

export function BoardView(props: { sessionId: string }) {
  return h(SessionBoard, { key: props.sessionId, sessionId: props.sessionId })
}

function SessionBoard(props: { sessionId: string }) {
  const controller = useBoardController(props.sessionId)
  return h(
    'section',
    { className: 'flb-root' },
    h('style', null, BOARD_CSS),
    h('style', null, OPS_CSS),
    h('style', null, PRODUCT_CSS),
    h('style', null, RELIABILITY_CSS),
    h('style', null, POLISH_CSS),
    h('style', null, PAGE_CSS),
    renderBoardHeader(controller),
    renderPageNav(controller),
    renderPageBar(controller),
    renderPageBody(controller),
    renderOverlay(controller),
  )
}

function isReliabilityPage(view: string) {
  return view === 'reliability' || view === 'checks'
}

function requirementSelection(reqId: string): BoardSelection {
  return { kind: 'requirement', reqId, taskId: '', issueId: '' }
}

function selectionWithPlan(selection: SelectionPlanInput): BoardSelection {
  const { kind, reqId, taskId, issueId, planVersion } = selection
  if (planVersion == null) return { kind, reqId, taskId, issueId }
  return { kind, reqId, taskId, issueId, planVersion }
}

function useNonce(): [number, () => void] {
  const [value, setValue] = ReactRuntime.useState(0)
  const bump = () => setValue((current: number) => current + 1)
  return [value, bump]
}

function newAbort(): AbortController | null {
  return typeof AbortController === 'function' ? new AbortController() : null
}

function isAborted(controller: AbortController | null): boolean {
  return controller?.signal.aborted === true
}

function nowIso(): string {
  return new Date().toISOString()
}

function readyPanel<T>(data: T): { phase: 'ready'; data: T; error: string } {
  return { phase: 'ready', data, error: '' }
}

function errorPanel<T>(data: T, error: unknown): { phase: 'error'; data: T; error: string } {
  return { phase: 'error', data, error: messageOf(error) }
}

function loadingPanel<T>(data: T): { phase: 'loading' | 'refreshing'; data: T; error: string } {
  return {
    phase: data === null || data === undefined ? 'loading' : 'refreshing',
    data,
    error: '',
  }
}

function idlePanel(): { phase: 'idle'; data: null; error: string } {
  return { phase: 'idle', data: null, error: '' }
}

function idleRequirementDetail(): DetailStateView {
  return { phase: 'idle', reqId: '', data: null, error: '' }
}

function idleTaskDetail(key: string): TaskDetailStateView {
  return { phase: 'idle', key, data: null, error: '' }
}

function taskDetailKey(task: TaskView): string {
  return `${task.reqId}:${String(task.planVersion)}:${task.taskId}`
}

type PollReadInput<T> = {
  request: () => Promise<T>
  onValue: (value: T) => void
  onError: (error: unknown) => void
  auto?: boolean
  delay?: number
}

function pollRead<T>(input: PollReadInput<T>): () => void {
  const { request, onValue, onError, auto = false, delay = 0 } = input
  let alive = true
  let sequence = 0
  const load = () => {
    const current = ++sequence
    request()
      .then((value) => {
        if (alive && current === sequence) onValue(value)
      })
      .catch((error: unknown) => {
        if (alive && current === sequence) onError(error)
      })
  }
  load()
  const timer = auto ? setInterval(load, delay) : null
  return () => {
    alive = false
    if (timer !== null) clearInterval(timer)
  }
}

function confirmDialog(message: string, fallback: boolean): boolean {
  if (typeof window === 'undefined' || typeof window.confirm !== 'function') return fallback
  return window.confirm(message)
}

function useBoardController(sessionId: string) {
  const read = ReactRuntime.useMemo(() => createReader(t, sessionId), [t, sessionId])
  const query = useBoardQuery()
  const [auto, setAuto] = ReactRuntime.useState(true)
  const feed = useBoardFeed(read, query.appliedQuery, auto)
  const filters = useBoardFilters()
  const reliabilityPage = isReliabilityPage(filters.view)
  const board = feed.state.board
  const navigation = useBoardNavigation(filters.setMode, board)
  const nonces = useBoardNonces()
  const derived = deriveBoard(board, filters.filter, navigation.selection)
  useDefaultSelection({
    requirements: derived.requirements,
    visible: derived.visible,
    selection: navigation.selection,
    setSelection: navigation.setSelection,
    detailOpen: navigation.overlay === 'detail',
    taskPlan: derived.selectedTask?.planVersion,
  })
  const queue = useQueueFeed({
    read,
    view: filters.view,
    mode: filters.mode,
    auto,
    queueNonce: nonces.queue,
  })
  const requirementDetail = useRequirementDetail(read, derived.activeRequirement, nonces.detail)
  const taskDetail = useTaskDetail(read, derived.activeTask, nonces.task)
  const ops = useOpsFeed({
    read,
    view: filters.view,
    auto,
    opsNonce: nonces.ops,
    sessionId,
    bumpOps: nonces.bumpOps,
  })
  const reliability = useReliabilityFeed(
    read,
    reliabilityPage ? 'reliability' : filters.view,
    auto,
    nonces.reliability,
  )
  const product = useProductFeed(read, filters.view, nonces.product)
  const actions = useBoardActions({
    read,
    sessionId,
    load: feed.load,
    bumpDetail: nonces.bumpDetail,
    bumpTask: nonces.bumpTask,
  })
  const attention = typeof board?.summary.attention === 'number' ? board.summary.attention : 0
  const refreshing = feed.state.phase === 'loading' || feed.state.phase === 'refreshing'
  const pageReadAt = reliabilityPage
    ? reliability.state.checkedAt
    : filters.view === 'ops'
      ? ops.readAt
      : filters.view === 'product'
        ? product.readAt
        : feed.readAt
  const refresh = () => {
    if (reliabilityPage) nonces.bumpReliability()
    else if (filters.view === 'ops') nonces.bumpOps()
    else if (filters.view === 'product') nonces.bumpProduct()
    else {
      feed.load()
      if (filters.mode === 'issues') nonces.bumpQueue()
    }
  }
  return {
    read,
    sessionId,
    board,
    phase: feed.state.phase,
    error: feed.state.error,
    auto,
    setAuto,
    refreshing,
    pageReadAt,
    attention,
    query,
    filters,
    navigation,
    nonces,
    derived,
    queue,
    ops,
    reliability,
    product,
    details: { requirement: requirementDetail, task: taskDetail },
    actions,
    load: feed.load,
    refresh,
  }
}

type BoardController = ReturnType<typeof useBoardController>

function useBoardQuery() {
  const [query, setQuery] = ReactRuntime.useState('')
  const [appliedQuery, setAppliedQuery] = ReactRuntime.useState('')
  ReactRuntime.useEffect(() => {
    const timer = setTimeout(() => {
      setAppliedQuery(query.trim())
    }, 300)
    return () => clearTimeout(timer)
  }, [query])
  return { query, setQuery, appliedQuery }
}

function useBoardFeed(read: Reader, appliedQuery: string, auto: boolean) {
  const [state, setState] = ReactRuntime.useState<BoardStateView>({
    phase: 'loading',
    board: null,
    error: '',
  })
  const [readAt, setReadAt] = ReactRuntime.useState('')
  const inflight = ReactRuntime.useRef<AbortController | null>(null)
  const load = ReactRuntime.useCallback(() => {
    inflight.current?.abort()
    const controller = newAbort()
    inflight.current = controller
    setState((previous) => ({
      phase: previous.board ? 'refreshing' : 'loading',
      board: previous.board,
      error: '',
    }))
    read
      .board({ query: appliedQuery, limit: 100 }, controller ? controller.signal : undefined)
      .then((board: BoardView) => {
        if (isAborted(controller)) return
        setState({ phase: 'ready', board, error: '' })
        setReadAt(board.generatedAt || nowIso())
      })
      .catch((error: unknown) => {
        if (isAborted(controller)) return
        setState((previous) => ({
          phase: 'error',
          board: previous.board,
          error: messageOf(error),
        }))
      })
  }, [appliedQuery])
  ReactRuntime.useEffect(() => {
    load()
    return () => inflight.current?.abort()
  }, [load])
  ReactRuntime.useEffect(() => {
    const timer = auto ? setInterval(load, 15000) : null
    return () => {
      if (timer !== null) clearInterval(timer)
    }
  }, [auto, load])
  return { state, readAt, load }
}

function useBoardFilters() {
  const [view, setView] = ReactRuntime.useState('hierarchy')
  const [filter, setFilter] = ReactRuntime.useState('all')
  const [mode, setMode] = ReactRuntime.useState('requirement')
  return { view, setView, filter, setFilter, mode, setMode }
}

function useBoardNonces() {
  const [detail, bumpDetail] = useNonce()
  const [task, bumpTask] = useNonce()
  const [queue, bumpQueue] = useNonce()
  const [ops, bumpOps] = useNonce()
  const [reliability, bumpReliability] = useNonce()
  const [product, bumpProduct] = useNonce()
  return {
    detail,
    task,
    queue,
    ops,
    reliability,
    product,
    bumpDetail,
    bumpTask,
    bumpQueue,
    bumpOps,
    bumpReliability,
    bumpProduct,
  }
}

function useBoardNavigation(setMode: (value: string) => void, board: BoardView | null) {
  const [selection, setSelection] = ReactRuntime.useState<BoardSelection>(requirementSelection(''))
  const [tab, setTab] = ReactRuntime.useState('overview')
  const [selectedPoint, setSelectedPoint] = ReactRuntime.useState('')
  const [overlay, setOverlay] = ReactRuntime.useState('')
  const [activityStage, setActivityStage] = ReactRuntime.useState('product')
  const lastFocus = ReactRuntime.useRef<HTMLElement | null>(null)
  // 打开窗口前记住发起控件，关闭后把焦点还回去；对象消失时浏览器忽略即可。
  const captureFocus = () => {
    if (overlay) return
    if (typeof document !== 'undefined')
      lastFocus.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null
  }
  const openRequirement = (reqId: string) => {
    setMode('requirement')
    setSelection(requirementSelection(reqId))
    setSelectedPoint('')
    setTab('overview')
    setOverlay('')
  }
  const openRequirementDetail = (reqId: string) => {
    captureFocus()
    openRequirement(reqId)
    setOverlay('detail')
  }
  const openTask = (reqId: string, taskId: string, nextTab: string) => {
    captureFocus()
    setMode('requirement')
    const planVersion = board?.requirements.find((item) => item.reqId === reqId)?.planVersion
    setSelection(selectionWithPlan({ kind: 'task', reqId, taskId, issueId: '', planVersion }))
    if (selection.reqId !== reqId) setSelectedPoint('')
    setTab(nextTab || 'overview')
    setOverlay('detail')
  }
  const openIssue = (issue: IssueView) => {
    captureFocus()
    setMode('requirement')
    const planVersion = board?.requirements.find((item) => item.reqId === issue.reqId)?.planVersion
    setSelection(
      selectionWithPlan({
        kind: 'issue',
        reqId: issue.reqId,
        taskId: issue.taskId ?? '',
        issueId: issue.issueId,
        planVersion,
      }),
    )
    setTab('overview')
    setOverlay('detail')
  }
  const openStageActivity = (stage: string) => {
    captureFocus()
    setActivityStage(stage)
    setOverlay('activity')
  }
  const closeOverlay = () => {
    setOverlay('')
    const node = lastFocus.current
    if (node && typeof node.focus === 'function' && typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => node.focus())
    }
  }
  ReactRuntime.useEffect(() => {
    if (!overlay) return undefined
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOverlay('')
    }
    if (typeof document !== 'undefined') document.addEventListener('keydown', onKey)
    return () => {
      if (typeof document !== 'undefined') document.removeEventListener('keydown', onKey)
    }
  }, [overlay])
  return {
    selection,
    setSelection,
    tab,
    setTab,
    selectedPoint,
    setSelectedPoint,
    overlay,
    setOverlay,
    activityStage,
    openRequirement,
    openRequirementDetail,
    openTask,
    openIssue,
    openStageActivity,
    closeOverlay,
  }
}

type DefaultSelectionInput = {
  requirements: readonly RequirementView[]
  visible: readonly RequirementView[]
  selection: BoardSelection
  setSelection: (value: BoardSelection) => void
  detailOpen: boolean
  taskPlan: number | undefined
}

function useDefaultSelection(input: DefaultSelectionInput): void {
  const { requirements, visible, selection, setSelection, detailOpen, taskPlan } = input
  // 搜索或筛选把当前需求移出可见列表时，选择器跟到第一条可见需求，
  // 不让下拉框停在一个不在选项里的值上。
  const visibleKey = visible.map((requirement: RequirementView) => requirement.reqId).join('|')
  ReactRuntime.useEffect(() => {
    if (selection.reqId) {
      if (selection.planVersion === undefined && taskPlan !== undefined)
        setSelection({ ...selection, planVersion: taskPlan })
      return
    }
    const first = requirements[0]
    if (!first) return
    setSelection(requirementSelection(first.reqId))
  }, [selection, requirements.length, taskPlan])
  ReactRuntime.useEffect(() => {
    if (detailOpen && selection.reqId) return
    const first = visible[0]
    if (!first) return
    if (visible.some((requirement: RequirementView) => requirement.reqId === selection.reqId))
      return
    setSelection(requirementSelection(first.reqId))
  }, [visibleKey, selection.reqId, detailOpen])
}

function useRequirementDetail(
  read: Reader,
  activeRequirement: RequirementView | null,
  detailNonce: number,
): DetailStateView {
  const [detail, setDetail] = ReactRuntime.useState<DetailStateView>(idleRequirementDetail())
  const inflight = ReactRuntime.useRef<AbortController | null>(null)
  const planVersion = detail.data?.latestPlan?.planVersion
  const isCurrent =
    detail.reqId === activeRequirement?.reqId &&
    (planVersion === undefined || planVersion === activeRequirement?.planVersion)
  ReactRuntime.useEffect(() => {
    if (!activeRequirement) return
    if (isCurrent && detail.phase === 'ready') return
    inflight.current?.abort()
    const controller = newAbort()
    inflight.current = controller
    const reqId = activeRequirement.reqId
    setDetail({ phase: 'loading', reqId, data: null, error: '' })
    read
      .detail({ reqId }, controller ? controller.signal : undefined)
      .then((response) => {
        if (isAborted(controller)) return
        const detailData = response.data
        if (!detailData) throw new Error(t('detail.error'))
        setDetail({ phase: 'ready', reqId, data: detailData, error: '' })
      })
      .catch((error: unknown) => {
        if (isAborted(controller)) return
        setDetail({ phase: 'error', reqId, data: null, error: messageOf(error) })
      })
    return () => controller?.abort()
  }, [activeRequirement?.reqId, activeRequirement?.planVersion, detailNonce])
  return detail.reqId === '' || isCurrent ? detail : idleRequirementDetail()
}

function useTaskDetail(
  read: Reader,
  activeTask: TaskView | null,
  taskNonce: number,
): TaskDetailStateView {
  const [detail, setDetail] = ReactRuntime.useState<TaskDetailStateView>(idleTaskDetail(''))
  const inflight = ReactRuntime.useRef<AbortController | null>(null)
  const key = activeTask ? taskDetailKey(activeTask) : ''
  ReactRuntime.useEffect(() => {
    const task = activeTask
    if (!task) {
      setDetail(idleTaskDetail(''))
      return
    }
    if (detail.key === key && detail.phase === 'ready') return
    inflight.current?.abort()
    const controller = newAbort()
    inflight.current = controller
    setDetail({ phase: 'loading', key, data: null, error: '' })
    read
      .task(
        { reqId: task.reqId, taskId: task.taskId, planVersion: task.planVersion },
        controller ? controller.signal : undefined,
      )
      .then((data: DetailDataView) => {
        if (isAborted(controller)) return
        setDetail({ phase: 'ready', key, data, error: '' })
      })
      .catch((error: unknown) => {
        if (isAborted(controller)) return
        setDetail({ phase: 'error', key, data: null, error: messageOf(error) })
      })
    return () => controller?.abort()
  }, [key, taskNonce])
  return detail.key === key ? detail : idleTaskDetail(key)
}

type QueueFeedInput = {
  read: Reader
  view: string
  mode: string
  auto: boolean
  queueNonce: number
}

function useQueueFeed(input: QueueFeedInput) {
  const { read, view, mode, auto, queueNonce } = input
  const [priority, setPriority] = ReactRuntime.useState('all')
  const [state, setState] = ReactRuntime.useState<QueueStateView>(idlePanel())
  // 进入待办队列时读取服务端聚合：分页、优先程度筛选与入口计数同源。
  ReactRuntime.useEffect(() => {
    if (view !== 'hierarchy' || mode !== 'issues') return undefined
    setState((previous) => loadingPanel(previous.data))
    return pollRead({
      request: () => read.attention({ offset: 0, limit: QUEUE_PAGE_SIZE, priority }),
      onValue: (value) => setState(readyPanel(value)),
      onError: (error) => setState((previous) => errorPanel(previous.data, error)),
      auto,
      delay: 15000,
    })
  }, [view, mode, priority, queueNonce, auto])
  /** 追加下一页；翻页失败保留已读行，只显示错误。 */
  const loadMore = () => {
    const current = state.data
    if (!current || current.nextOffset === null) return
    if (state.phase === 'loading' || state.phase === 'refreshing') return
    const offset = current.nextOffset
    setState((previous) => ({ ...previous, phase: 'loading' }))
    read
      .attention({ offset, limit: QUEUE_PAGE_SIZE, priority })
      .then((value) => {
        setState((previous) => {
          const items = previous.data?.items ?? []
          return readyPanel({ ...value, offset: 0, items: [...items, ...value.items] })
        })
      })
      .catch((error: unknown) => {
        setState((previous) => errorPanel(previous.data, error))
      })
  }
  return { state, priority, setPriority, loadMore }
}

type OpsFeedInput = {
  read: Reader
  view: string
  auto: boolean
  opsNonce: number
  sessionId: string
  bumpOps: () => void
}

function useOpsFeed(input: OpsFeedInput) {
  const { read, view, auto, opsNonce, sessionId, bumpOps } = input
  const [ops, setOps] = ReactRuntime.useState<OpsStateView>(idlePanel())
  const [selectedId, setSelectedId] = ReactRuntime.useState('')
  const [detail, setDetail] = ReactRuntime.useState<OpsDetailStateView>({
    phase: 'idle',
    eventId: '',
    data: null,
    error: '',
  })
  const [filter, setFilter] = ReactRuntime.useState('active')
  const [busy, setBusy] = ReactRuntime.useState({ eventId: '', message: '' })
  const [readAt, setReadAt] = ReactRuntime.useState('')
  ReactRuntime.useEffect(() => {
    if (view !== 'ops') return undefined
    return pollRead({
      request: () => read.ops({}, undefined),
      onValue: (value) => {
        setOps(readyPanel(value))
        setReadAt(nowIso())
        setSelectedId(
          (current: string) =>
            current || (value.events && value.events[0] ? value.events[0].eventId : ''),
        )
      },
      onError: (error) => setOps((previous) => errorPanel(previous.data, error)),
      auto,
      delay: 15000,
    })
  }, [view, auto, opsNonce])
  ReactRuntime.useEffect(() => {
    if (view !== 'ops' || !selectedId) return undefined
    return pollRead({
      request: () => {
        setDetail({ phase: 'loading', eventId: selectedId, data: null, error: '' })
        return read.opsDetail({ eventId: selectedId }, undefined)
      },
      onValue: (value) =>
        setDetail({ phase: 'ready', eventId: selectedId, data: value, error: '' }),
      onError: (error) =>
        setDetail({
          phase: 'error',
          eventId: selectedId,
          data: null,
          error: messageOf(error),
        }),
    })
  }, [view, selectedId, opsNonce])
  const runAction = (event: OpsEventView, endpoint: string, extra: Record<string, unknown>) => {
    if (busy.eventId) return
    const confirmKey =
      endpoint === 'ops-decide'
        ? extra['decision'] === 'approve'
          ? 'ops.approveConfirm'
          : 'ops.declineConfirm'
        : endpoint === 'ops-close'
          ? 'ops.closeConfirm'
          : ''
    if (confirmKey && !confirmDialog(t(confirmKey), false)) return
    setBusy({ eventId: event.eventId, message: '' })
    const body = { eventId: event.eventId, sessionId, ...extra }
    read
      .read(endpoint, body)
      .then(() => {
        setBusy({ eventId: event.eventId, message: t('ops.done') })
        bumpOps()
      })
      .catch((error: unknown) => {
        setBusy({ eventId: event.eventId, message: messageOf(error) })
      })
  }
  return {
    data: ops.data,
    error: ops.error,
    readAt,
    selectedId,
    setSelectedId,
    detail,
    filter,
    setFilter,
    busy,
    runAction,
  }
}

function useReliabilityFeed(read: Reader, view: string, auto: boolean, reliabilityNonce: number) {
  const [windowKey, setWindowKey] = ReactRuntime.useState('all')
  const [reliability, setReliability] = ReactRuntime.useState<ReliabilityStateView>({
    phase: 'idle',
    data: null,
    error: '',
    checkedAt: '',
  })
  const reliabilityRevision = ReactRuntime.useRef('')
  ReactRuntime.useEffect(() => {
    if (view !== 'reliability') return undefined
    return pollRead({
      request: () => read.reliability({ window: windowKey }, undefined),
      onValue: (value) => {
        const revision = typeof value.revision === 'string' ? value.revision : ''
        // 版本一致说明指标没变：保留当前数据，不重渲染也不闪动。
        // 窗口必须参与比较：revision 只由事实决定，切换窗口后同一版本仍是不同视图。
        const key = revision === '' ? '' : `${windowKey}:${revision}`
        if (key !== '' && key === reliabilityRevision.current) {
          setReliability((previous) => ({
            ...previous,
            phase: 'ready',
            error: '',
            checkedAt: nowIso(),
          }))
          return
        }
        reliabilityRevision.current = key
        setReliability({ phase: 'ready', data: value, error: '', checkedAt: nowIso() })
      },
      onError: (error) =>
        setReliability((previous) => ({
          phase: 'error',
          data: previous.data,
          error: messageOf(error),
          checkedAt: previous.checkedAt,
        })),
      auto,
      delay: 10000,
    })
  }, [view, auto, windowKey, reliabilityNonce])
  return { state: reliability, windowKey, setWindowKey }
}

function useProductFeed(read: Reader, view: string, productNonce: number) {
  const [product, setProduct] = ReactRuntime.useState<ProductStateView>(idlePanel())
  const [readAt, setReadAt] = ReactRuntime.useState('')
  ReactRuntime.useEffect(() => {
    if (view !== 'product') return undefined
    return pollRead({
      request: () => read.library({}, undefined),
      onValue: (value) => {
        setProduct(readyPanel(value))
        setReadAt(nowIso())
      },
      onError: (error) => setProduct((previous) => errorPanel(previous.data, error)),
    })
  }, [view, productNonce])
  return { state: product, readAt }
}

type BoardActionsInput = {
  read: Reader
  sessionId: string
  load: () => void
  bumpDetail: () => void
  bumpTask: () => void
}

function useBoardActions(input: BoardActionsInput) {
  const { read, sessionId, load, bumpDetail, bumpTask } = input
  const [action, setAction] = ReactRuntime.useState({ busy: '', message: '' })
  const [retry, setRetry] = ReactRuntime.useState({ key: '', busy: false, message: '' })
  const runAction = (requirement: RequirementView, endpoint: string) => {
    if (action.busy) return
    if (endpoint === 'stop' && !confirmDialog(t('action.stopConfirm'), true)) return
    const body = actionRequest(t, requirement, endpoint, sessionId)
    setAction({ busy: endpoint, message: '' })
    read
      .read(endpoint, body)
      .then(() => {
        const key = actionSuccessKey(endpoint)
        setAction({ busy: '', message: t(`action.${key}`) })
        load()
        bumpDetail()
      })
      .catch((error: unknown) => {
        setAction({ busy: '', message: messageOf(error) })
      })
  }
  const retryTask = (task: TaskView) => {
    const key = taskDetailKey(task)
    if (retry.busy && retry.key === key) return
    setRetry({ key, busy: true, message: '' })
    read
      .retry({
        reqId: task.reqId,
        planVersion: task.planVersion,
        taskId: task.taskId,
        sessionId,
      })
      .then(() => {
        setRetry({ key, busy: false, message: t('task.retryQueued') })
        load()
        bumpDetail()
        bumpTask()
      })
      .catch((error: unknown) => {
        setRetry({ key, busy: false, message: messageOf(error) })
      })
  }
  return { action, retry, runAction, retryTask }
}

function deriveBoard(board: BoardView | null, filter: string, selection: BoardSelection) {
  const requirements = board ? board.requirements : []
  const allTasks = board ? board.tasks || [] : []
  const allIssues = board ? board.issues || [] : []
  const visible = filterRequirements(requirements, filter, allIssues)
  const activeRequirement = requirements.find((item) => item.reqId === selection.reqId) ?? null
  const planVersion = activeRequirement?.planVersion
  const findTask = (taskId?: string) =>
    typeof taskId === 'string' &&
    taskId !== '' &&
    (selection.planVersion === undefined || selection.planVersion === planVersion)
      ? (allTasks.find(
          (task) =>
            task.taskId === taskId &&
            task.reqId === selection.reqId &&
            task.planVersion === planVersion,
        ) ?? null)
      : null
  const selectedTask = selection.kind === 'task' ? findTask(selection.taskId) : null
  const selectedIssue =
    allIssues.find(
      (issue) => issue.reqId === selection.reqId && issue.issueId === selection.issueId,
    ) ?? null
  const activeTask = selectedTask ?? findTask(selectedIssue?.taskId)
  const currentRequirement = activeRequirement ?? visible[0] ?? null
  const requirementIssues = (reqId: string) =>
    allIssues.filter((issue: IssueView) => issue.reqId === reqId)
  return {
    requirements,
    allTasks,
    visible,
    selectedTask,
    selectedIssue,
    activeTask,
    activeRequirement,
    currentRequirement,
    requirementIssues,
  }
}

function simpleButton(
  className: string,
  label: React.ReactNode,
  onClick: () => void,
  extra: Record<string, unknown> = {},
) {
  return h('button', { type: 'button', className, onClick, ...extra }, label)
}

type PressedButtonInput = {
  key: string
  label: React.ReactNode
  pressed: boolean
  onClick: () => void
  className?: string
}

function pressedButton(input: PressedButtonInput) {
  const { key, label, pressed, onClick, className } = input
  return h('button', { type: 'button', key, className, 'aria-pressed': pressed, onClick }, label)
}

type CurrentPageButtonInput = {
  key: string
  label: React.ReactNode
  current: string | undefined
  className: string
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void
}

function currentPageButton(input: CurrentPageButtonInput) {
  const { key, label, current, className, onClick } = input
  return h('button', { type: 'button', key, className, 'aria-current': current, onClick }, label)
}

function renderBoardHeader(c: BoardController) {
  const board = c.board
  const readAtSource = c.pageReadAt
  const readAt =
    readAtSource !== undefined && readAtSource !== '' ? formatMoment(readAtSource) : '—'
  return h(
    'header',
    { className: 'flb-head' },
    h(
      'div',
      { className: 'flb-head-main' },
      h('span', { className: 'flb-title' }, t('view.label')),
      h(
        'span',
        { className: 'flb-sub' },
        board ? t('page.project', { project: boardProjectLabel(board) }) : t('page.loading'),
      ),
    ),
    h(
      'div',
      { className: 'flb-head-tools' },
      h('span', { className: 'flb-readat' }, t('page.readAt', { time: readAt })),
      simpleButton(
        'flb-refresh',
        c.phase === 'refreshing' ? t('page.refreshing') : t('page.refresh'),
        c.refresh,
        { disabled: c.refreshing },
      ),
      c.filters.view === 'product'
        ? null
        : h(
            'label',
            { className: 'flb-auto' },
            h('input', {
              type: 'checkbox',
              checked: c.auto,
              onChange: (event: DomEvent) => c.setAuto(event.target.checked),
            }),
            ' ' + t('wb.auto'),
          ),
    ),
  )
}

function renderPageNav(c: BoardController) {
  const view = c.filters.view
  const labels = { hierarchy: 'nav.requirements', reliability: 'nav.reliability' }
  const openPage = (next: string) => {
    c.filters.setView(next)
    c.navigation.setOverlay('')
  }
  const openProjectPage = (page: string) => (event: React.MouseEvent<HTMLButtonElement>) => {
    const menu = event.currentTarget.closest('details')
    if (menu) {
      menu.open = false
      menu.querySelector('summary')?.focus()
    }
    openPage(page)
  }
  return h(
    'div',
    { className: 'flb-pagenav' },
    h(
      'nav',
      { className: 'flb-tabs', 'aria-label': t('nav.label') },
      PAGE_VIEWS.map((key) =>
        currentPageButton({
          key,
          label: t(labels[key]),
          current: view === key ? 'page' : undefined,
          className: 'flb-tab',
          onClick: () => openPage(key),
        }),
      ),
    ),
    h(
      'details',
      { className: 'flb-project-menu' },
      h('summary', null, t('nav.projectMaterials')),
      h(
        'nav',
        { className: 'flb-card-actions', 'aria-label': t('nav.projectMaterials') },
        (['product', 'checks', 'ops'] as const).map((page) =>
          currentPageButton({
            key: page,
            label: t(`nav.${page}`),
            current: view === page ? 'page' : undefined,
            className: 'flb-project-link',
            onClick: openProjectPage(page),
          }),
        ),
      ),
    ),
  )
}

function renderRequirementScope(c: BoardController) {
  const count = c.board?.summary.requirements ?? c.derived.requirements.length
  const scopes = [
    ['requirement', `${t('filter.requirement.all')} · ${String(count)}`],
    ['issues', t('wb.queue', { count: c.attention })],
  ] as const
  return h(
    'div',
    { className: 'flb-reqscope', role: 'group', 'aria-label': t('nav.requirements') },
    scopes.map(([mode, label]) =>
      pressedButton({
        key: mode,
        label,
        pressed: c.filters.mode === mode,
        onClick: () => c.filters.setMode(mode),
      }),
    ),
  )
}

function renderPageBar(c: BoardController) {
  const view = c.filters.view
  const requirementMode = view === 'hierarchy' && c.filters.mode === 'requirement'
  return h(
    'div',
    { className: 'flb-pagebar' },
    view === 'hierarchy' ? renderRequirementScope(c) : null,
    requirementMode ? renderRequirementPicker(c) : null,
    requirementMode ? renderSearchBox(c) : null,
    requirementMode ? renderFilterToolbar(c.filters.filter, c.filters.setFilter) : null,
    c.query.query && requirementMode
      ? renderSearchMeta(c.board, c.query.query, c.derived.requirements.length)
      : null,
    isReliabilityPage(view)
      ? renderReliabilityWindowBar(c.reliability.windowKey, c.reliability.setWindowKey)
      : null,
  )
}

function renderRequirementPicker(c: BoardController) {
  const current = c.derived.currentRequirement
  const actions = current?.actions ?? []
  return h(
    'div',
    { className: 'flb-reqpick' },
    renderRequirementSelect(current, c.derived.visible, c.navigation.openRequirement),
    renderRequirementGateStatus(current),
    renderRequirementFocus(current),
    renderRequirementDetailButton(current, c.navigation.openRequirementDetail),
    current && actions.some((action) => STAGE_ACTIONS.has(action))
      ? h(
          'div',
          { className: 'flb-stage-next' },
          h('span', { className: 'flb-muted' }, t('stage.next')),
          h(StageActions, {
            t,
            stage: 'all',
            actions,
            busy: c.actions.action.busy,
            onAction: (endpoint: string) => c.actions.runAction(current, endpoint),
          }),
        )
      : null,
    renderRequirementExtraActions(current, c.actions.action.busy, c.actions.runAction),
    c.actions.action.message
      ? h(
          'span',
          { className: 'flb-card-action-message', role: 'status' },
          c.actions.action.message,
        )
      : null,
  )
}

function renderRequirementSelect(
  current: RequirementView | null,
  visible: readonly RequirementView[],
  openRequirement: (reqId: string) => void,
) {
  return h(
    'label',
    { className: 'flb-reqpick-label' },
    h('span', { className: 'flb-muted' }, t('selector.label')),
    h(
      'select',
      {
        className: 'flb-select',
        value: current ? current.reqId : '',
        'aria-label': t('selector.label'),
        onChange: (event: DomEvent) => {
          if (event.target.value) openRequirement(event.target.value)
        },
      },
      visible.map((requirement: RequirementView) =>
        h(
          'option',
          { value: requirement.reqId, key: requirement.reqId },
          `${String(requirement.title)} · ${statusLabel(t, requirement.status)}`,
        ),
      ),
    ),
  )
}

function renderRequirementGateStatus(current: RequirementView | null) {
  if (!current) return null
  if (!showsLegacyGateWarnings(current.status)) return null
  return h(
    Chip,
    { tone: REQUIREMENT_TONES[current.status] ?? 'idle' },
    statusLabel(t, current.status),
  )
}

function renderRequirementFocus(current: RequirementView | null) {
  const focus =
    current && showsLegacyGateWarnings(current.status) ? requirementFocus(t, current) : null
  if (!focus) return null
  return h('span', { className: 'flb-focus', 'data-tone': focus.tone }, focus.text)
}

function renderRequirementDetailButton(
  current: RequirementView | null,
  openRequirementDetail: (reqId: string) => void,
) {
  if (!current) return null
  return simpleButton('flb-link-button', `${t('selector.detail')} ›`, () => {
    openRequirementDetail(current.reqId)
  })
}

function renderRequirementExtraActions(
  current: RequirementView | null,
  busy: string,
  runAction: (requirement: RequirementView, endpoint: string) => void,
) {
  if (!current || !Array.isArray(current.actions)) return null
  if (!current.actions.some((action: string) => !STAGE_ACTIONS.has(action))) return null
  return h(
    'details',
    { className: 'flb-actions-menu' },
    h('summary', null, t('wb.more')),
    h(ActionButtons, {
      t,
      actions: current.actions,
      skip: [...STAGE_ACTIONS],
      busy,
      onAction: (endpoint: string) => runAction(current, endpoint),
    }),
  )
}

function renderSearchBox(c: BoardController) {
  return h(
    'label',
    { className: 'flb-search' },
    h('span', { className: 'flb-search-icon' }, '⌕'),
    h('input', {
      type: 'search',
      value: c.query.query,
      placeholder: t('search.placeholder'),
      'aria-label': t('search.label'),
      title: searchScopeText(t, c.board ? c.board.limit : BOARD_LIMIT),
      onChange: (event: DomEvent) => c.query.setQuery(event.target.value),
    }),
    c.query.query
      ? simpleButton('flb-search-clear', '×', () => c.query.setQuery(''), {
          'aria-label': t('search.clear'),
        })
      : null,
  )
}

function renderFilterToolbar(filter: string, setFilter: (value: string) => void) {
  return h(
    'div',
    { className: 'flb-toolbar' },
    ['all', 'active', 'attention', 'draft'].map((key) =>
      pressedButton({
        key,
        label: t(`filter.requirement.${key}`),
        pressed: filter === key,
        onClick: () => setFilter(key),
        className: 'flb-filter',
      }),
    ),
  )
}

function renderSearchMeta(board: BoardView | null, query: string, count: number) {
  const truncated =
    board && board.truncated === true
      ? t('search.truncated', {
          limit: board.limit === undefined || board.limit === 0 ? BOARD_LIMIT : board.limit,
        })
      : ''
  return h(
    'span',
    { className: 'flb-search-meta' },
    t('search.results', { query, count, truncated }),
  )
}

function renderReliabilityWindowBar(windowKey: string, setWindowKey: (value: string) => void) {
  return h(
    'div',
    {
      className: 'flb-rel-window',
      role: 'group',
      'aria-label': t('reliability.window.label'),
    },
    h('span', { className: 'flb-rel-window-label' }, t('reliability.window.label')),
    RELIABILITY_WINDOW_KEYS.map((key) =>
      pressedButton({
        key,
        label: t(`reliability.window.${key}`),
        pressed: windowKey === key,
        onClick: () => setWindowKey(key),
      }),
    ),
    h('span', { className: 'flb-muted' }, t('reliability.footnote')),
  )
}

function renderPageBody(c: BoardController) {
  const board = c.board
  return h(
    'div',
    { className: 'flb-body' },
    c.error && board
      ? h(
          'div',
          { className: 'flb-error', role: 'alert' },
          c.error,
          simpleButton('flb-card-action', t('page.retry'), c.load),
        )
      : null,
    renderBodyContent(c),
    h(
      'div',
      { className: 'flb-footer' },
      h(BuildStamp, { t, build: board ? board.build : null }),
      h('span', null, t('overview.boundarySource')),
    ),
    h('div', { className: 'flb-bottom-spacer', 'aria-hidden': 'true' }),
  )
}

function renderBodyContent(c: BoardController) {
  if (c.filters.view === 'ops') return renderOpsPane(c)
  if (c.filters.view === 'product') return renderProductPane(c)
  if (isReliabilityPage(c.filters.view)) return renderReliabilityPane(c)
  const board = c.board
  if (!board) return renderBoardLoading(c.error)
  if (c.filters.mode === 'issues') return renderQueuePane(c)
  if (c.derived.requirements.length === 0)
    return renderNoRequirements(board.query, c.query.setQuery)
  const first = c.derived.visible[0]
  if (!first) return renderNoVisible(c.query.setQuery, c.filters.setFilter)
  return renderStageBoardPane(c, c.derived.activeRequirement || first)
}

function renderBoardLoading(error: string) {
  return error
    ? h('div', { className: 'flb-error', role: 'alert' }, error)
    : h('div', { className: 'flb-empty' }, t('wb.loading'))
}

function renderOpsPane(c: BoardController) {
  return h(
    'div',
    { className: 'flb-stageboard-wrap' },
    h(ProjectMigrationPanel, { read: c.read }),
    h(OpsPane, {
      t,
      data: c.ops.data,
      error: c.ops.error,
      detail: c.ops.detail,
      selectedId: c.ops.selectedId,
      filter: c.ops.filter,
      busy: c.ops.busy,
      onSelect: c.ops.setSelectedId,
      onFilter: c.ops.setFilter,
      onAction: c.ops.runAction,
    }),
  )
}

function renderProductPane(c: BoardController) {
  return h(ProductPane, {
    t,
    data: c.product.state.data,
    error: c.product.state.error,
    read: c.read,
    onRetry: c.nonces.bumpProduct,
    onRebuildDone: c.nonces.bumpProduct,
  })
}

function renderReliabilityPane(c: BoardController) {
  return h(ReliabilityPane, {
    t,
    data: c.reliability.state.data,
    architectureReader: c.read,
    error: c.reliability.state.error,
    checkedAt: c.reliability.state.checkedAt,
    tab: c.filters.view === 'checks' ? 'tests' : 'overview',
    onTab: (tab: 'overview' | 'tests') => {
      c.filters.setView(tab === 'tests' ? 'checks' : 'reliability')
    },
    onEvaluate: async (commit: string, ticket?: string) => {
      await c.read.read('architecture-evaluate', { commit, ticket })
      c.nonces.bumpReliability()
    },
    onRetry: c.nonces.bumpReliability,
    onOpenRequirement: (reqId: string) => {
      revealRequirement(c, reqId)
      c.filters.setView('hierarchy')
      c.navigation.openRequirementDetail(reqId)
    },
  })
}

function renderNoRequirements(query: BoardView['query'] | null, setQuery: (value: string) => void) {
  if (query !== undefined && query !== '') {
    return h(
      'div',
      { className: 'flb-empty flb-empty-large' },
      h('div', null, t('wb.noMatch')),
      h('div', { className: 'flb-muted' }, t('search.noResults', { query: query ?? '' })),
      simpleButton('flb-card-action', t('search.clear'), () => setQuery('')),
    )
  }
  return h(
    'div',
    { className: 'flb-empty flb-empty-large' },
    h('div', null, t('page.empty')),
    h('div', { className: 'flb-muted' }, t('overview.next.submit')),
  )
}

function renderNoVisible(setQuery: (value: string) => void, setFilter: (value: string) => void) {
  return h(
    'div',
    { className: 'flb-empty flb-empty-large' },
    h('div', null, t('wb.noMatch')),
    simpleButton('flb-card-action', t('wb.clear'), () => {
      setQuery('')
      setFilter('all')
    }),
  )
}

function revealRequirement(c: BoardController, reqId: string) {
  if (!c.derived.requirements.some((requirement) => requirement.reqId === reqId))
    c.query.setQuery(reqId)
  if (!c.derived.visible.some((requirement) => requirement.reqId === reqId))
    c.filters.setFilter('all')
}

function renderQueuePane(c: BoardController) {
  const data = c.queue.state.data
  return h(QueuePane, {
    t,
    rows: attentionRows(t, data?.items ?? []),
    total: typeof data?.total === 'number' ? data.total : c.attention,
    hasMore: data?.nextOffset !== null && data?.nextOffset !== undefined,
    phase: c.queue.state.phase,
    error: c.queue.state.error,
    blockedOnly: c.queue.priority === 'blocked',
    onBlockedOnly: (value: boolean) => c.queue.setPriority(value ? 'blocked' : 'all'),
    onRefresh: c.nonces.bumpQueue,
    onLoadMore: c.queue.loadMore,
    onOpen: (row: AttentionRowView) => {
      const reqId = row.reqId
      const taskId = row.taskId
      if (typeof reqId !== 'string' || !reqId) return
      revealRequirement(c, reqId)
      if (typeof taskId === 'string' && taskId !== '')
        c.navigation.openTask(reqId, taskId, 'overview')
      else c.navigation.openRequirementDetail(reqId)
    },
  })
}

function renderStageBoardPane(c: BoardController, stageRequirement: RequirementView) {
  const derived = c.derived
  return h(StageBoard, {
    t,
    requirement: stageRequirement,
    tasks: wbTasksOf(derived.allTasks, stageRequirement),
    issues: derived.requirementIssues(stageRequirement.reqId),
    detail: c.details.requirement,
    selectedPoint: c.navigation.selectedPoint,
    onSelectPoint: c.navigation.setSelectedPoint,
    onOpenTask: (taskId: string, nextTab: string) => {
      c.navigation.openTask(stageRequirement.reqId, taskId, nextTab)
    },
    onStageActivity: c.navigation.openStageActivity,
    onOpenQueue: () => c.filters.setMode('issues'),
  })
}

function renderOverlay(c: BoardController) {
  const overlay = c.navigation.overlay
  if (!overlay) return null
  const label =
    overlay === 'activity'
      ? c.navigation.activityStage === 'product'
        ? 'stage.activity.product'
        : 'stage.activity.verification'
      : 'overlay.detail'
  return h(
    'div',
    {
      className: 'flb-overlay',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': t(label),
      onClick: (event: DomEvent) => {
        if (event.target === event.currentTarget) c.navigation.setOverlay('')
      },
    },
    h(
      'div',
      { className: 'flb-overlay-panel' },
      h(
        'div',
        { className: 'flb-overlay-head' },
        h('span', { className: 'flb-overlay-kind' }, t(label)),
        simpleButton('flb-overlay-close', t('overlay.close'), c.navigation.closeOverlay, {
          autoFocus: true,
        }),
      ),
      overlay === 'activity'
        ? h(StageActivity, { t, stage: c.navigation.activityStage, detail: c.details.requirement })
        : renderDetailPane(c),
    ),
  )
}

function renderDetailPane(c: BoardController) {
  const derived = c.derived
  const selection = c.navigation.selection
  const requirement = selection.reqId ? derived.activeRequirement : derived.currentRequirement
  const missingTask = selection.kind === 'task' && !derived.selectedTask
  return h(DetailPane, {
    t,
    read: c.read,
    selection: {
      ...selection,
      reqId: requirement?.reqId ?? selection.reqId,
    },
    requirement: missingTask ? null : requirement,
    task: derived.activeTask,
    issue: derived.selectedIssue,
    tasks: requirement ? wbTasksOf(derived.allTasks, requirement) : [],
    issues: requirement ? derived.requirementIssues(requirement.reqId) : [],
    reqDetail: c.details.requirement,
    taskDetail: c.details.task,
    tab: c.navigation.tab,
    fullDetail: true,
    active: c.navigation.tab === 'activity',
    busy: c.actions.action.busy,
    actionMessage: c.actions.action.message,
    retry: c.actions.retry,
    onOpenRequirement: c.navigation.openRequirement,
    onOpenTask: c.navigation.openTask,
    onOpenIssue: c.navigation.openIssue,
    onTab: c.navigation.setTab,
    onAction: c.actions.runAction,
    onRetry: c.actions.retryTask,
    onBack: c.navigation.closeOverlay,
    onToggleFull: c.navigation.closeOverlay,
  })
}
