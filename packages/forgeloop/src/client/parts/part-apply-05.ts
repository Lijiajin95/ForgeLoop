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
  stageActionsFor,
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

interface BoardQueryController {
  query: string
  setQuery: (value: string) => void
  appliedQuery: string
}

interface BoardFeedController {
  state: BoardStateView
  readAt: string
  load: () => void
}

interface BoardFilterController {
  view: string
  setView: (value: string) => void
  filter: string
  setFilter: (value: string) => void
  mode: string
  setMode: (value: string) => void
}

interface BoardNonceController {
  detail: number
  task: number
  queue: number
  ops: number
  reliability: number
  product: number
  bumpDetail: () => void
  bumpTask: () => void
  bumpQueue: () => void
  bumpOps: () => void
  bumpReliability: () => void
  bumpProduct: () => void
}

type BoardSelection = SelectionStateView & { planVersion?: number }

interface BoardNavigationController {
  selection: BoardSelection
  setSelection: (value: BoardSelection) => void
  tab: string
  setTab: (value: string) => void
  selectedPoint: string
  setSelectedPoint: (value: string) => void
  overlay: string
  setOverlay: (value: string) => void
  activityStage: string
  openRequirement: (reqId: string) => void
  openRequirementDetail: (reqId: string) => void
  openTask: (reqId: string, taskId: string, nextTab: string) => void
  openIssue: (issue: IssueView) => void
  openStageActivity: (stage: string) => void
  closeOverlay: () => void
}

interface BoardActionController {
  action: { busy: string; message: string }
  retry: { key: string; busy: boolean; message: string }
  runAction: (requirement: RequirementView, endpoint: string) => void
  retryTask: (task: TaskView) => void
}

interface BoardDetailController {
  requirement: DetailStateView
  task: TaskDetailStateView
}

interface BoardQueueController {
  state: QueueStateView
  priority: string
  setPriority: (value: string) => void
  loadMore: () => void
}

interface BoardOpsController {
  data: OpsDataView | null
  error: string
  readAt: string
  selectedId: string
  setSelectedId: (value: string) => void
  detail: OpsDetailStateView
  filter: string
  setFilter: (value: string) => void
  busy: { eventId: string; message: string }
  runAction: (event: OpsEventView, endpoint: string, extra: Record<string, unknown>) => void
}

interface BoardReliabilityController {
  state: ReliabilityStateView
  windowKey: string
  setWindowKey: (value: string) => void
}

interface BoardProductController {
  state: ProductStateView
  readAt: string
}

interface BoardDerivedView {
  requirements: readonly RequirementView[]
  allTasks: readonly TaskView[]
  visible: readonly RequirementView[]
  selectedTask: TaskView | null
  selectedIssue: IssueView | null
  activeTask: TaskView | null
  activeRequirement: RequirementView | null
  stageBarTarget: RequirementView | null
  requirementIssues: (reqId: string) => IssueView[]
}

interface BoardController {
  read: Reader
  sessionId: string
  board: BoardView | null
  phase: string
  error: string
  auto: boolean
  setAuto: (value: boolean) => void
  refreshing: boolean
  pageReadAt: string | undefined
  attention: number
  query: BoardQueryController
  filters: BoardFilterController
  navigation: BoardNavigationController
  nonces: BoardNonceController
  derived: BoardDerivedView
  queue: BoardQueueController
  ops: BoardOpsController
  reliability: BoardReliabilityController
  product: BoardProductController
  details: BoardDetailController
  actions: BoardActionController
  load: () => void
  refresh: () => void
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

function useBoardController(sessionId: string): BoardController {
  const read = ReactRuntime.useMemo(() => createReader(t, sessionId), [t, sessionId])
  const query = useBoardQuery()
  const [auto, setAuto] = ReactRuntime.useState(true)
  const feed = useBoardFeed({ read, appliedQuery: query.appliedQuery, auto })
  const filters = useBoardFilters()
  const reliabilityPage = isReliabilityPage(filters.view)
  const board = feed.state.board
  const navigation = useBoardNavigation({ setMode: filters.setMode, board })
  const nonces = useBoardNonces()
  const derived = deriveBoard({ board, filter: filters.filter, selection: navigation.selection })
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
  const requirementDetail = useRequirementDetail({
    read,
    activeRequirement: derived.activeRequirement,
    detailNonce: nonces.detail,
  })
  const taskDetail = useTaskDetail({
    read,
    activeTask: derived.activeTask,
    taskNonce: nonces.task,
  })
  const ops = useOpsFeed({
    read,
    view: filters.view,
    auto,
    opsNonce: nonces.ops,
    sessionId,
    bumpOps: nonces.bumpOps,
  })
  const reliability = useReliabilityFeed({
    read,
    view: reliabilityPage ? 'reliability' : filters.view,
    auto,
    reliabilityNonce: nonces.reliability,
  })
  const product = useProductFeed({ read, view: filters.view, productNonce: nonces.product })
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
    else if (filters.mode === 'issues') {
      feed.load()
      nonces.bumpQueue()
    } else feed.load()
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

function useBoardQuery(): BoardQueryController {
  const [query, setQuery] = ReactRuntime.useState('')
  const [appliedQuery, setAppliedQuery] = ReactRuntime.useState('')
  ReactRuntime.useEffect(() => {
    const timer = setTimeout(() => {
      setAppliedQuery(query.trim())
    }, 300)
    return () => {
      clearTimeout(timer)
    }
  }, [query])
  return { query, setQuery, appliedQuery }
}

function useBoardFeed(input: {
  read: Reader
  appliedQuery: string
  auto: boolean
}): BoardFeedController {
  const { read, appliedQuery, auto } = input
  const [state, setState] = ReactRuntime.useState<BoardStateView>({
    phase: 'loading',
    board: null,
    error: '',
  })
  const [readAt, setReadAt] = ReactRuntime.useState('')
  const inflight = ReactRuntime.useRef<AbortController | null>(null)
  const load = ReactRuntime.useCallback(() => {
    if (inflight.current) inflight.current.abort()
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    inflight.current = controller
    setState((previous) => ({
      phase: previous.board ? 'refreshing' : 'loading',
      board: previous.board,
      error: '',
    }))
    read
      .board({ query: appliedQuery, limit: 100 }, controller ? controller.signal : undefined)
      .then((board: BoardView) => {
        if (controller && controller.signal.aborted) return
        setState({ phase: 'ready', board, error: '' })
        setReadAt(board.generatedAt || new Date().toISOString())
      })
      .catch((error: unknown) => {
        if (controller && controller.signal.aborted) return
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
    if (!auto) return
    const timer = setInterval(load, 15000)
    return () => {
      clearInterval(timer)
    }
  }, [auto, load])
  return { state, readAt, load }
}

function useBoardFilters(): BoardFilterController {
  const [view, setView] = ReactRuntime.useState('hierarchy')
  const [filter, setFilter] = ReactRuntime.useState('all')
  const [mode, setMode] = ReactRuntime.useState('requirement')
  return { view, setView, filter, setFilter, mode, setMode }
}

function useBoardNonces(): BoardNonceController {
  const [detail, setDetail] = ReactRuntime.useState(0)
  const [task, setTask] = ReactRuntime.useState(0)
  const [queue, setQueue] = ReactRuntime.useState(0)
  const [ops, setOps] = ReactRuntime.useState(0)
  const [reliability, setReliability] = ReactRuntime.useState(0)
  const [product, setProduct] = ReactRuntime.useState(0)
  const bumpDetail = () => {
    setDetail((value: number) => value + 1)
  }
  const bumpTask = () => {
    setTask((value: number) => value + 1)
  }
  const bumpQueue = () => {
    setQueue((value: number) => value + 1)
  }
  const bumpOps = () => {
    setOps((value: number) => value + 1)
  }
  const bumpReliability = () => {
    setReliability((value: number) => value + 1)
  }
  const bumpProduct = () => {
    setProduct((value: number) => value + 1)
  }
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

function useBoardNavigation(input: {
  setMode: (value: string) => void
  board: BoardView | null
}): BoardNavigationController {
  const { setMode, board } = input
  const [selection, setSelection] = ReactRuntime.useState<BoardSelection>({
    kind: 'requirement',
    reqId: '',
    taskId: '',
    issueId: '',
  })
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
    setSelection({ kind: 'requirement', reqId, taskId: '', issueId: '' })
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
    setSelection({
      kind: 'task',
      reqId,
      taskId,
      issueId: '',
      ...(planVersion == null ? {} : { planVersion }),
    })
    if (selection.reqId !== reqId) setSelectedPoint('')
    setTab(nextTab || 'overview')
    setOverlay('detail')
  }
  const openIssue = (issue: IssueView) => {
    captureFocus()
    setMode('requirement')
    const planVersion = board?.requirements.find((item) => item.reqId === issue.reqId)?.planVersion
    setSelection({
      kind: 'issue',
      reqId: issue.reqId,
      taskId: issue.taskId ?? '',
      issueId: issue.issueId,
      ...(planVersion == null ? {} : { planVersion }),
    })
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
      requestAnimationFrame(() => {
        node.focus()
      })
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

function useDefaultSelection(input: {
  requirements: readonly RequirementView[]
  visible: readonly RequirementView[]
  selection: BoardSelection
  setSelection: (value: BoardSelection) => void
  detailOpen: boolean
  taskPlan: number | undefined
}): void {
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
    setSelection({
      kind: 'requirement',
      reqId: first.reqId,
      taskId: '',
      issueId: '',
    })
  }, [selection, requirements.length, taskPlan])
  ReactRuntime.useEffect(() => {
    if (detailOpen && selection.reqId) return
    const first = visible[0]
    if (!first) return
    if (visible.some((requirement: RequirementView) => requirement.reqId === selection.reqId))
      return
    setSelection({
      kind: 'requirement',
      reqId: first.reqId,
      taskId: '',
      issueId: '',
    })
  }, [visibleKey, selection.reqId, detailOpen])
}

function useRequirementDetail(input: {
  read: Reader
  activeRequirement: RequirementView | null
  detailNonce: number
}): DetailStateView {
  const { read, activeRequirement, detailNonce } = input
  const [detail, setDetail] = ReactRuntime.useState<DetailStateView>({
    phase: 'idle',
    reqId: '',
    data: null,
    error: '',
  })
  const inflight = ReactRuntime.useRef<AbortController | null>(null)
  const planVersion = detail.data?.latestPlan?.planVersion
  const isCurrent =
    detail.reqId === activeRequirement?.reqId &&
    (planVersion === undefined || planVersion === activeRequirement?.planVersion)
  ReactRuntime.useEffect(() => {
    if (!activeRequirement) return
    if (isCurrent && detail.phase === 'ready') return
    if (inflight.current) inflight.current.abort()
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    inflight.current = controller
    setDetail({ phase: 'loading', reqId: activeRequirement.reqId, data: null, error: '' })
    read
      .detail({ reqId: activeRequirement.reqId }, controller ? controller.signal : undefined)
      .then((response) => {
        if (controller?.signal.aborted === true) return
        const detailData = response.data
        if (!detailData) throw new Error(t('detail.error'))
        setDetail({
          phase: 'ready',
          reqId: activeRequirement.reqId,
          data: detailData,
          error: '',
        })
      })
      .catch((error: unknown) => {
        if (controller && controller.signal.aborted) return
        setDetail({
          phase: 'error',
          reqId: activeRequirement.reqId,
          data: null,
          error: messageOf(error),
        })
      })
    return () => controller?.abort()
  }, [activeRequirement?.reqId, activeRequirement?.planVersion, detailNonce])
  return detail.reqId === '' || isCurrent
    ? detail
    : { phase: 'idle', reqId: '', data: null, error: '' }
}

function useTaskDetail(input: {
  read: Reader
  activeTask: TaskView | null
  taskNonce: number
}): TaskDetailStateView {
  const { read, activeTask, taskNonce } = input
  const [detail, setDetail] = ReactRuntime.useState<TaskDetailStateView>({
    phase: 'idle',
    key: '',
    data: null,
    error: '',
  })
  const inflight = ReactRuntime.useRef<AbortController | null>(null)
  const key = activeTask
    ? `${activeTask.reqId}:${String(activeTask.planVersion)}:${activeTask.taskId}`
    : ''
  ReactRuntime.useEffect(() => {
    const task = activeTask
    if (!task) {
      setDetail({ phase: 'idle', key: '', data: null, error: '' })
      return
    }
    if (detail.key === key && detail.phase === 'ready') return
    if (inflight.current) inflight.current.abort()
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    inflight.current = controller
    setDetail({ phase: 'loading', key, data: null, error: '' })
    read
      .task(
        { reqId: task.reqId, taskId: task.taskId, planVersion: task.planVersion },
        controller ? controller.signal : undefined,
      )
      .then((data: DetailDataView) => {
        if (controller?.signal.aborted === true) return
        setDetail({ phase: 'ready', key, data, error: '' })
      })
      .catch((error: unknown) => {
        if (controller && controller.signal.aborted) return
        setDetail({
          phase: 'error',
          key,
          data: null,
          error: messageOf(error),
        })
      })
    return () => controller?.abort()
  }, [key, taskNonce])
  return detail.key === key ? detail : { phase: 'idle', key, data: null, error: '' }
}

function useQueueFeed(input: {
  read: Reader
  view: string
  mode: string
  auto: boolean
  queueNonce: number
}): BoardQueueController {
  const { read, view, mode, auto, queueNonce } = input
  const [priority, setPriority] = ReactRuntime.useState('all')
  const [state, setState] = ReactRuntime.useState<QueueStateView>({
    phase: 'idle',
    data: null,
    error: '',
  })
  // 进入待办队列时读取服务端聚合：分页、优先程度筛选与入口计数同源。
  ReactRuntime.useEffect(() => {
    if (view !== 'hierarchy' || mode !== 'issues') return undefined
    let alive = true
    const loadQueue = () => {
      read
        .attention({ offset: 0, limit: QUEUE_PAGE_SIZE, priority })
        .then((value) => {
          if (!alive) return
          setState({ phase: 'ready', data: value, error: '' })
        })
        .catch((error: unknown) => {
          if (!alive) return
          setState((previous) => ({
            phase: 'error',
            data: previous.data,
            error: messageOf(error),
          }))
        })
    }
    setState((previous) => ({
      phase: previous.data ? 'refreshing' : 'loading',
      data: previous.data,
      error: '',
    }))
    loadQueue()
    const timer = auto ? setInterval(loadQueue, 15000) : null
    return () => {
      alive = false
      if (timer !== null) clearInterval(timer)
    }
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
          return {
            phase: 'ready',
            data: { ...value, offset: 0, items: [...items, ...value.items] },
            error: '',
          }
        })
      })
      .catch((error: unknown) => {
        setState((previous) => ({
          phase: 'error',
          data: previous.data,
          error: messageOf(error),
        }))
      })
  }
  return { state, priority, setPriority, loadMore }
}

function useOpsFeed(input: {
  read: Reader
  view: string
  auto: boolean
  opsNonce: number
  sessionId: string
  bumpOps: () => void
}): BoardOpsController {
  const { read, view, auto, opsNonce, sessionId, bumpOps } = input
  const [ops, setOps] = ReactRuntime.useState<OpsStateView>({
    phase: 'idle',
    data: null,
    error: '',
  })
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
    let alive = true
    const loadOps = () => {
      read
        .ops({}, undefined)
        .then((value) => {
          if (!alive) return
          setOps({ phase: 'ready', data: value, error: '' })
          setReadAt(new Date().toISOString())
          setSelectedId(
            (current: string) =>
              current || (value.events && value.events[0] ? value.events[0].eventId : ''),
          )
        })
        .catch((error: unknown) => {
          if (!alive) return
          setOps((previous) => ({
            phase: 'error',
            data: previous.data,
            error: messageOf(error),
          }))
        })
    }
    loadOps()
    const timer = auto ? setInterval(loadOps, 15000) : null
    return () => {
      alive = false
      if (timer !== null) clearInterval(timer)
    }
  }, [view, auto, opsNonce])
  ReactRuntime.useEffect(() => {
    if (view !== 'ops' || !selectedId) return undefined
    let alive = true
    setDetail({ phase: 'loading', eventId: selectedId, data: null, error: '' })
    read
      .opsDetail({ eventId: selectedId }, undefined)
      .then((value) => {
        if (alive) setDetail({ phase: 'ready', eventId: selectedId, data: value, error: '' })
      })
      .catch((error: unknown) => {
        if (alive)
          setDetail({
            phase: 'error',
            eventId: selectedId,
            data: null,
            error: messageOf(error),
          })
      })
    return () => {
      alive = false
    }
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
    if (confirmKey) {
      const confirmed =
        typeof window === 'undefined' || typeof window.confirm !== 'function'
          ? false
          : window.confirm(t(confirmKey))
      if (!confirmed) return
    }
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

function useReliabilityFeed(input: {
  read: Reader
  view: string
  auto: boolean
  reliabilityNonce: number
}): BoardReliabilityController {
  const { read, view, auto, reliabilityNonce } = input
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
    let alive = true
    let requestSeq = 0
    const checkedAt = () => new Date().toISOString()
    const loadReliability = () => {
      const request = requestSeq + 1
      requestSeq = request
      read
        .reliability({ window: windowKey }, undefined)
        .then((value) => {
          if (!alive || request !== requestSeq) return
          const revision = typeof value.revision === 'string' ? value.revision : ''
          // 版本一致说明指标没变：保留当前数据，不重渲染也不闪动。
          // 窗口必须参与比较：revision 只由事实决定，切换窗口后同一版本仍是不同视图。
          const key = revision === '' ? '' : `${windowKey}:${revision}`
          if (key !== '' && key === reliabilityRevision.current) {
            setReliability((previous) => ({
              ...previous,
              phase: 'ready',
              error: '',
              checkedAt: checkedAt(),
            }))
            return
          }
          reliabilityRevision.current = key
          setReliability({
            phase: 'ready',
            data: value,
            error: '',
            checkedAt: checkedAt(),
          })
        })
        .catch((error: unknown) => {
          if (!alive || request !== requestSeq) return
          setReliability((previous) => ({
            phase: 'error',
            data: previous.data,
            error: messageOf(error),
            checkedAt: previous.checkedAt,
          }))
        })
    }
    loadReliability()
    const timer = auto ? setInterval(loadReliability, 10000) : null
    return () => {
      alive = false
      if (timer !== null) clearInterval(timer)
    }
  }, [view, auto, windowKey, reliabilityNonce])
  return { state: reliability, windowKey, setWindowKey }
}

function useProductFeed(input: {
  read: Reader
  view: string
  productNonce: number
}): BoardProductController {
  const { read, view, productNonce } = input
  const [product, setProduct] = ReactRuntime.useState<ProductStateView>({
    phase: 'idle',
    data: null,
    error: '',
  })
  const [readAt, setReadAt] = ReactRuntime.useState('')
  ReactRuntime.useEffect(() => {
    if (view !== 'product') return undefined
    let alive = true
    read
      .library({}, undefined)
      .then((value) => {
        if (!alive) return
        setProduct({ phase: 'ready', data: value, error: '' })
        setReadAt(new Date().toISOString())
      })
      .catch((error: unknown) => {
        if (!alive) return
        setProduct((previous) => ({
          phase: 'error',
          data: previous.data,
          error: messageOf(error),
        }))
      })
    return () => {
      alive = false
    }
  }, [view, productNonce])
  return { state: product, readAt }
}

function useBoardActions(input: {
  read: Reader
  sessionId: string
  load: () => void
  bumpDetail: () => void
  bumpTask: () => void
}): BoardActionController {
  const { read, sessionId, load, bumpDetail, bumpTask } = input
  const [action, setAction] = ReactRuntime.useState({ busy: '', message: '' })
  const [retry, setRetry] = ReactRuntime.useState({ key: '', busy: false, message: '' })
  const runAction = (requirement: RequirementView, endpoint: string) => {
    if (action.busy) return
    if (endpoint === 'stop') {
      const confirmed =
        typeof window === 'undefined' || typeof window.confirm !== 'function'
          ? true
          : window.confirm(t('action.stopConfirm'))
      if (!confirmed) return
    }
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
    const key = `${task.reqId}:${String(task.planVersion)}:${task.taskId}`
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

function deriveBoard(input: {
  board: BoardView | null
  filter: string
  selection: BoardSelection
}): BoardDerivedView {
  const { board, selection } = input
  const requirements = board ? board.requirements : []
  const allTasks = board ? board.tasks || [] : []
  const allIssues = board ? board.issues || [] : []
  const visible = filterRequirements(requirements, input.filter, allIssues)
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
  const stageBarTarget = activeRequirement || visible[0] || null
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
    stageBarTarget,
    requirementIssues,
  }
}

function renderBoardHeader(c: BoardController) {
  const board = c.board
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
      h(
        'span',
        { className: 'flb-readat' },
        t('page.readAt', {
          time:
            c.pageReadAt !== undefined && c.pageReadAt !== '' ? formatMoment(c.pageReadAt) : '—',
        }),
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'flb-refresh',
          onClick: c.refresh,
          disabled: c.refreshing,
        },
        c.phase === 'refreshing' ? t('page.refreshing') : t('page.refresh'),
      ),
      c.filters.view === 'product'
        ? null
        : h(
            'label',
            { className: 'flb-auto' },
            h('input', {
              type: 'checkbox',
              checked: c.auto,
              onChange: (event: DomEvent) => {
                c.setAuto(event.target.checked)
              },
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
  return h(
    'div',
    { className: 'flb-pagenav' },
    h(
      'nav',
      { className: 'flb-tabs', 'aria-label': t('nav.label') },
      PAGE_VIEWS.map((key) =>
        h(
          'button',
          {
            type: 'button',
            key,
            className: 'flb-tab',
            'aria-current': view === key ? 'page' : undefined,
            onClick: () => {
              openPage(key)
            },
          },
          t(labels[key]),
        ),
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
          h(
            'button',
            {
              type: 'button',
              className: 'flb-project-link',
              key: page,
              'aria-current': view === page ? 'page' : undefined,
              onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
                const menu = event.currentTarget.closest('details')
                if (menu) {
                  menu.open = false
                  menu.querySelector('summary')?.focus()
                }
                openPage(page)
              },
            },
            t(`nav.${page}`),
          ),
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
      h(
        'button',
        {
          key: mode,
          type: 'button',
          'aria-pressed': c.filters.mode === mode,
          onClick: () => {
            c.filters.setMode(mode)
          },
        },
        label,
      ),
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
    requirementMode ? renderStageBar(c) : null,
    requirementMode ? renderSearchBox(c) : null,
    requirementMode
      ? renderFilterToolbar({ filter: c.filters.filter, setFilter: c.filters.setFilter })
      : null,
    c.query.query && requirementMode
      ? renderSearchMeta({
          board: c.board,
          query: c.query.query,
          count: c.derived.requirements.length,
        })
      : null,
    isReliabilityPage(view)
      ? renderReliabilityWindowBar({
          windowKey: c.reliability.windowKey,
          setWindowKey: c.reliability.setWindowKey,
        })
      : null,
  )
}

function renderRequirementPicker(c: BoardController) {
  const current = c.derived.activeRequirement || c.derived.visible[0] || null
  return h(
    'div',
    { className: 'flb-reqpick' },
    renderRequirementSelect({
      current,
      visible: c.derived.visible,
      openRequirement: c.navigation.openRequirement,
    }),
    renderRequirementGateStatus(current),
    renderRequirementFocus(current),
    renderRequirementDetailButton({
      current,
      openRequirementDetail: c.navigation.openRequirementDetail,
    }),
    renderRequirementExtraActions({
      current,
      busy: c.actions.action.busy,
      runAction: c.actions.runAction,
    }),
    c.actions.action.message
      ? h(
          'span',
          { className: 'flb-card-action-message', role: 'status' },
          c.actions.action.message,
        )
      : null,
  )
}

function renderRequirementSelect(input: {
  current: RequirementView | null
  visible: readonly RequirementView[]
  openRequirement: (reqId: string) => void
}) {
  const current = input.current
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
          if (event.target.value) input.openRequirement(event.target.value)
        },
      },
      input.visible.map((requirement: RequirementView) =>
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

function renderRequirementDetailButton(input: {
  current: RequirementView | null
  openRequirementDetail: (reqId: string) => void
}) {
  const current = input.current
  if (!current) return null
  return h(
    'button',
    {
      type: 'button',
      className: 'flb-link-button',
      onClick: () => {
        input.openRequirementDetail(current.reqId)
      },
    },
    `${t('selector.detail')} ›`,
  )
}

function renderRequirementExtraActions(input: {
  current: RequirementView | null
  busy: string
  runAction: (requirement: RequirementView, endpoint: string) => void
}) {
  const current = input.current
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
      busy: input.busy,
      onAction: (endpoint: string) => {
        input.runAction(current, endpoint)
      },
    }),
  )
}

function renderStageBar(c: BoardController) {
  const target = c.derived.stageBarTarget
  if (target === null) return null
  const actions = target.actions ?? []
  if (stageActionsFor(actions, 'all').length === 0) return null
  return h(
    'div',
    { className: 'flb-stagebar' },
    h('span', { className: 'flb-stagebar-label' }, t('stage.next')),
    h(StageActions, {
      t,
      stage: 'all',
      actions,
      busy: c.actions.action.busy,
      requirement: target,
      tasks: [],
      open: false,
      onToggle: () => undefined,
      onAction: (endpoint: string) => {
        c.actions.runAction(target, endpoint)
      },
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
      onChange: (event: DomEvent) => {
        c.query.setQuery(event.target.value)
      },
    }),
    c.query.query
      ? h(
          'button',
          {
            type: 'button',
            className: 'flb-search-clear',
            onClick: () => {
              c.query.setQuery('')
            },
            'aria-label': t('search.clear'),
          },
          '×',
        )
      : null,
  )
}

function renderFilterToolbar(input: { filter: string; setFilter: (value: string) => void }) {
  return h(
    'div',
    { className: 'flb-toolbar' },
    ['all', 'active', 'attention', 'draft'].map((key) =>
      h(
        'button',
        {
          type: 'button',
          key,
          className: 'flb-filter',
          'aria-pressed': input.filter === key,
          onClick: () => {
            input.setFilter(key)
          },
        },
        t(`filter.requirement.${key}`),
      ),
    ),
  )
}

function renderSearchMeta(input: { board: BoardView | null; query: string; count: number }) {
  const board = input.board
  return h(
    'span',
    { className: 'flb-search-meta' },
    t('search.results', {
      query: input.query,
      count: input.count,
      truncated:
        board && board.truncated === true
          ? t('search.truncated', {
              limit: board.limit === undefined || board.limit === 0 ? BOARD_LIMIT : board.limit,
            })
          : '',
    }),
  )
}

function renderReliabilityWindowBar(input: {
  windowKey: string
  setWindowKey: (value: string) => void
}) {
  return h(
    'div',
    {
      className: 'flb-rel-window',
      role: 'group',
      'aria-label': t('reliability.window.label'),
    },
    h('span', { className: 'flb-rel-window-label' }, t('reliability.window.label')),
    RELIABILITY_WINDOW_KEYS.map((key) =>
      h(
        'button',
        {
          type: 'button',
          key,
          'aria-pressed': input.windowKey === key,
          onClick: () => {
            input.setWindowKey(key)
          },
        },
        t(`reliability.window.${key}`),
      ),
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
          h(
            'button',
            { type: 'button', className: 'flb-card-action', onClick: c.load },
            t('page.retry'),
          ),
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
  if (!board) return renderBoardLoading({ error: c.error })
  if (c.filters.mode === 'issues') return renderQueuePane(c)
  if (c.derived.requirements.length === 0)
    return renderNoRequirements(board.query, c.query.setQuery)
  const first = c.derived.visible[0]
  if (!first) return renderNoVisible({ setQuery: c.query.setQuery, setFilter: c.filters.setFilter })
  return renderStageBoardPane(c, c.derived.activeRequirement || first)
}

function renderBoardLoading(input: { error: string }) {
  return input.error
    ? h('div', { className: 'flb-error', role: 'alert' }, input.error)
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
    onRetry: () => {
      c.nonces.bumpProduct()
    },
    onRebuildDone: () => {
      c.nonces.bumpProduct()
    },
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
    onRetry: () => {
      c.nonces.bumpReliability()
    },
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
      h(
        'button',
        {
          type: 'button',
          className: 'flb-card-action',
          onClick: () => {
            setQuery('')
          },
        },
        t('search.clear'),
      ),
    )
  }
  return h(
    'div',
    { className: 'flb-empty flb-empty-large' },
    h('div', null, t('page.empty')),
    h('div', { className: 'flb-muted' }, t('overview.next.submit')),
  )
}

function renderNoVisible(input: {
  setQuery: (value: string) => void
  setFilter: (value: string) => void
}) {
  return h(
    'div',
    { className: 'flb-empty flb-empty-large' },
    h('div', null, t('wb.noMatch')),
    h(
      'button',
      {
        type: 'button',
        className: 'flb-card-action',
        onClick: () => {
          input.setQuery('')
          input.setFilter('all')
        },
      },
      t('wb.clear'),
    ),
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
    onBlockedOnly: (value: boolean) => {
      c.queue.setPriority(value ? 'blocked' : 'all')
    },
    onRefresh: () => {
      c.nonces.bumpQueue()
    },
    onLoadMore: c.queue.loadMore,
    onBack: () => {
      c.filters.setMode('requirement')
    },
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
    onOpenQueue: () => {
      c.filters.setMode('issues')
    },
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
        h(
          'button',
          {
            type: 'button',
            className: 'flb-overlay-close',
            onClick: c.navigation.closeOverlay,
            autoFocus: true,
          },
          t('overlay.close'),
        ),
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
  const requirement = selection.reqId ? derived.activeRequirement : derived.stageBarTarget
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
