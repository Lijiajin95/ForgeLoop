interface ModuleLoader {
  load(options: {
    id: string
    factory(require: (name: 'react') => typeof import('react')): unknown
  }): void
}
interface Window {
  readonly __ModuleLoader__: ModuleLoader
}
type Translator = (key: string, params?: Readonly<Record<string, string | number>>) => string

interface SimpleViewProps {
  readonly tone?: string | undefined
  readonly role?: string
  readonly title?: React.ReactNode | undefined
  readonly label?: React.ReactNode | undefined
  readonly children?: React.ReactNode | undefined
  readonly items?: readonly React.ReactNode[] | undefined
  readonly empty?: React.ReactNode
}

interface BuildStampView {
  readonly version: string
  readonly startedAt?: string
  readonly clientSha256?: string
  readonly sourceMatches?: string
  readonly sourceClientSha256?: string
}

interface TaskView {
  readonly taskId: string
  readonly reqId: string
  readonly planVersion: number
  readonly state: string
  readonly goal: string
  readonly acceptance?: string
  readonly dependsOn: readonly string[]
  readonly files: readonly string[]
  readonly testCommand?: readonly string[]
  readonly verification?: unknown
  readonly lastActivity?: string
  readonly updatedAt?: string
  readonly reason?: string
  readonly failureReason?: string
  readonly failureAdvice?: { readonly actions: readonly string[] }
  readonly failureRounds?: number
  readonly attempts?: readonly ExecutionAttempt[]
  readonly covers?: readonly string[]
  readonly artifact?: unknown
  readonly run?: { readonly state: string; readonly failureReason?: string }
  readonly activity?: readonly ActivityItemView[]
  readonly activityTruncated?: boolean
  readonly activityTotal?: number
  readonly activityMeta?: unknown
  readonly heartbeatNote?: string
  readonly heartbeatStale?: boolean
}

interface RequirementView {
  readonly reqId: string
  readonly status: string
  readonly version: number
  readonly title?: string
  readonly actions?: readonly string[]
  readonly approval?: string

  readonly planVersion: number | null
  readonly planReview?: PlanReviewView
  readonly verification?: VerificationView
  readonly businessReview?: ReviewView
  readonly candidate?: CandidateView
  readonly deployment?: DeploymentView
  readonly progress?: {
    readonly total: number
    readonly delivered: number
    readonly failed?: number
    readonly running?: number
    readonly awaitingInput?: number
  }
  readonly blockedReason?: string
  readonly updatedAt?: string
  readonly clarifications?: number
  readonly failureRounds?: number
  readonly remainingRounds?: number | null
  readonly stopRequested?: boolean
  readonly activeRequests?: number
  readonly latestPlan?: unknown
}

interface IssueView {
  readonly issueId: string
  readonly reqId: string
  readonly title: string
  readonly detail?: string
  readonly severity: string
  readonly kind?: string
  readonly taskId?: string
  readonly taskGoal?: string
  readonly requirementTitle?: string
  readonly priority?: string
}

interface LibraryEntryView {
  readonly source?: string | undefined
  readonly id: string
  readonly title: string
  readonly summary?: string
  readonly status?: string
  readonly type?: string
  readonly domain: string
  readonly always?: boolean
  readonly topics?: readonly string[]
  readonly updatedAt?: string
  readonly analysisVersion?: number
  readonly assumptionId?: string
  readonly ref?: string
  readonly evidence?: string
}

interface LibraryTopicView {
  readonly id: string
  readonly parent?: string
  readonly name: string
  readonly count?: number
}

interface AnalysisView {
  readonly goal?: string
  readonly inputKind?: string
  readonly problem?: {
    readonly phenomenon?: string
    readonly impact?: string
    readonly repro?: string
    readonly fixCriteria?: string
    readonly observation?: string
  }
  readonly acceptanceCriteria?: readonly string[]
  readonly businessPoints?: readonly PointView[]
  readonly businessRules?: readonly string[]
  readonly exceptions?: readonly string[]
  readonly nonGoals?: readonly string[]
  readonly assumptions?: readonly ItemView[]
  readonly clarifications?: readonly QuestionView[]
  readonly scenarios?: readonly string[]
  readonly references?: readonly ItemView[]
  readonly samples?: readonly ItemView[]
  readonly prototype?: {
    readonly status?: string
    readonly locator?: string
    readonly observed?: string
  }
  readonly analysisVersion?: number
  readonly promptVersion?: string
  readonly model?: string
  readonly toolCalls?: readonly string[]
  readonly status?: string
  readonly document?: { readonly outcome?: string }
  readonly reqId?: string
  readonly requirementVersion?: number
  readonly acceptanceItems?: readonly ItemView[]
  readonly uiMap?: readonly ItemView[]
  readonly quality?: readonly ItemView[]
  readonly data?: readonly ItemView[]
  readonly opportunities?: readonly ItemView[]
  readonly solutions?: readonly SolutionView[]
  readonly scope?: readonly string[]
  readonly impact?: unknown
  readonly repro?: unknown
  readonly conflicts?: readonly ConflictView[]
}

interface RowView {
  readonly key: string
  readonly label?: string
  readonly current: number
  readonly previous: number
  readonly unit?: string
  readonly value?: unknown
  readonly base?: unknown
  readonly metricKey?: string
  readonly stage?: string
  readonly target?: string
  readonly reason?: string
  readonly tone?: string
  readonly detail?: string
  readonly reqId: string
  readonly taskId?: string
  readonly priorityLabel?: string
  readonly actionLabel?: string
  readonly weekStart?: string
}

interface RetryView {
  readonly key: string
  readonly busy: boolean
  readonly message: string
  readonly allowed?: boolean
  readonly reason?: string
}

interface AnalysisAttempt {
  readonly attempt: number
  readonly requirementVersion?: number
  readonly kind?: string
  readonly model?: string
  readonly outcome?: string
  readonly detail?: string
  readonly verdict?: string
  readonly summary?: string
  readonly blocking?: readonly string[]
  readonly createdAt?: string
  readonly toolCalls?: readonly string[]
}
interface VerificationAttempt {
  readonly attemptNumber: number
  readonly attemptId?: string
  readonly planVersion?: number
  readonly candidateSha256?: string
  readonly sessionId?: string
  readonly verdict?: string
  readonly failureKind?: string
  readonly blocking?: readonly string[]
  readonly verifiedAt?: string
}

interface AutonomyRates {
  readonly involvementRate: RateView | null
  readonly autonomousSuccessRate: RateView | null
}
interface BoardView {
  readonly generatedAt: string
  readonly query?: string | undefined
  readonly truncated?: boolean | undefined
  readonly limit?: number | undefined
  readonly requirements: readonly RequirementView[]
  readonly tasks?: readonly TaskView[]
  readonly issues?: readonly IssueView[]
  readonly autonomy?: { readonly requirements: AutonomyRates; readonly ops: AutonomyRates }
  readonly summary: {
    readonly requirements: number
    readonly active: number
    readonly tasks: number
    readonly delivered: number
    readonly issues: number
    readonly blocking: number
    readonly attention?: number | undefined
  }
  readonly build?: BuildStampView | undefined
  readonly workspace?: { readonly title?: string }
  readonly project: string
}
interface PreviousView {
  readonly board?: BoardView
  readonly data?: {
    readonly events?: readonly unknown[]
    readonly items?: readonly unknown[]
    readonly limit?: number
  }
  readonly checkedAt?: string
  readonly manual?: unknown
  readonly window?: unknown
}

interface ItemView {
  readonly id?: string
  readonly key?: string
  readonly label?: string
  readonly title: string
  readonly detail?: string
  readonly kind?: string
  readonly category?: string
  readonly status: string
  readonly state?: string
  readonly goal?: string
  readonly path?: string
  readonly metric?: string
  readonly outcome?: string
  readonly current?: number
  readonly previous?: number
  readonly blockedReason?: string
  readonly reqId: string
  readonly version?: number
  readonly states?: readonly string[]
  readonly steps?: readonly string[]
  readonly precondition?: string
  readonly feedback?: string
  readonly entry?: string
  readonly expected?: string
  readonly then?: string
  readonly when?: string
  readonly acceptanceIds?: readonly string[]
  readonly businessPoints?: readonly PointView[]
  readonly clarifications: readonly QuestionView[]
  readonly fields?: readonly {
    readonly name: string
    readonly type: string
    readonly constraints?: string
  }[]
  readonly pointIds?: readonly string[]
  readonly taskIds?: readonly string[]
  readonly dataIds?: readonly string[]
  readonly referenceIds?: readonly string[]
  readonly sampleIds?: readonly string[]
  readonly qualityIds?: readonly string[]
  readonly uiIds?: readonly string[]
  readonly locator?: string | undefined
  readonly excerpt?: string | undefined
  readonly prototypeRef?: string | undefined
  readonly prototypeVersion?: number | undefined
  readonly data?: unknown
  readonly observeAt?: string | undefined
  readonly target?: string | undefined
  readonly measure?: string | undefined
  readonly entity?: string | undefined
  readonly retention?: string | undefined
  readonly pii?: boolean | undefined
  readonly statement?: string | undefined
  readonly evidence?: string | undefined
  readonly given?: string | undefined
  readonly impact?: string | undefined
  readonly needsConfirmation?: boolean | undefined
  readonly testMethod?: string | undefined
  readonly successThreshold?: number | undefined
  readonly analysisVersion?: number | undefined
  readonly createdAt?: string | undefined
  readonly matchedId?: string | undefined
  readonly reason?: string | undefined
  readonly confidence?: number | undefined
  readonly seq?: number | undefined
  readonly at?: string | undefined
  readonly summary?: string | undefined
  readonly evidencePath?: string | undefined

  readonly basis?: string | undefined
}

interface QuestionView {
  readonly questionId: string
  readonly text: string
  readonly status?: string
  readonly resolution?: string
}

interface ExecutionAttempt {
  readonly stage?: string
  readonly summary?: string
  readonly lastActivity?: string
  readonly attemptId: string
  readonly label: string
  readonly available?: boolean
  readonly reason?: string
}
interface OpsAttempt {
  readonly actionId: string
  readonly actionDefId?: string
  readonly state?: string
  readonly outcome?: string
  readonly detail?: string
  readonly startedAt?: string
  readonly exitCode?: number
  readonly authorizationSource?: string
  readonly evidencePath?: string
}

interface DomEventTarget {
  readonly isConnected: boolean
  readonly value: string
  readonly checked: boolean
  readonly scrollTop: number
  closest(selector: string): DomEventTarget | null
  querySelector(selector: string): DomEventTarget | null
  focus(): void
}
interface DomEvent {
  readonly target: DomEventTarget
  readonly currentTarget: DomEventTarget
  readonly key?: string
  readonly detail: number
  stopPropagation(): void
  preventDefault(): void
}

interface ChatFlowEvent {
  readonly type: string
  readonly seq?: number
  readonly data?: {
    readonly eventId?: string
    readonly reqId?: string
    readonly seq?: number
  }
}
interface ActivityEvent {
  readonly id?: string
  readonly kind?: string
  readonly at?: string
  readonly title?: string
  readonly detail?: string
  readonly status?: string
  readonly stepCount?: number
  readonly state?: string
  readonly eventId?: string
  readonly reqId?: string
  readonly role?: string
  readonly text?: string
  readonly textTruncated?: boolean
  readonly tool: {
    readonly name?: string
    readonly status?: string
    readonly input?: string
    readonly output?: string
    readonly outputTruncated?: boolean
    readonly isError?: boolean
  }
}

interface OpsDiagnosisView {
  readonly proposedAction?: {
    readonly actionId?: string
    readonly params?: Record<string, unknown>
  }
  readonly summary?: string
  readonly facts?: readonly string[]
  readonly hypotheses?: readonly ItemView[]
  readonly humanReason?: string
}
interface OpsEventView {
  readonly eventId: string
  readonly state: string
  readonly severity: string
  readonly title: string
  readonly resourceLabel?: string
  readonly checkId?: string
  readonly openedAt?: string
  readonly updatedAt?: string
  readonly recoveredAt?: string
  readonly fixRequirementId?: string
  readonly impact?: string
  readonly diagnosis?: OpsDiagnosisView
  readonly humanInvolved?: boolean
  readonly lastObservation?: string
}

interface StageView {
  readonly id: string
  readonly label: string
  readonly state?: string
  readonly total?: number
  readonly available?: boolean
  readonly verdict?: string
  readonly sessionId?: string
  readonly exitCode?: number
  readonly durationMs?: number
  readonly delivered?: boolean
  readonly recordedAt?: string
}

interface PointView {
  readonly id: string
  readonly text?: string
  readonly behavior?: string
  readonly label?: string
  readonly stage?: string
  readonly source?: string
  readonly acceptance?: string
  readonly covers?: readonly string[]
  readonly pass?: number
  readonly fail?: number
  readonly passed?: number
  readonly total?: number
  readonly lines?: number
  readonly score?: number
  readonly status?: string
  readonly exceptions?: {
    readonly status?: string
    readonly items?: readonly string[]
    readonly reason?: string
  }
  readonly mutation?: { readonly score?: number }
  readonly budgets?: { readonly assertionsCurrent?: boolean; readonly tokensOverLimit?: boolean }
  readonly architecture?: {
    readonly modules?: number
    readonly localEdges?: number
    readonly crossLayerRatio?: number
  }
  readonly items?: readonly RowView[]
  readonly reason?: string
  readonly skipped?: number
  readonly assertionsCurrent?: boolean
  readonly tokensOverLimit?: boolean
  readonly modules?: number
  readonly localEdges?: number
  readonly crossLayerRatio?: number
  readonly gates?: { readonly pass?: number; readonly fail?: number; readonly skipped?: number }
  readonly tests?: {
    readonly passed?: number
    readonly failed?: number
    readonly total?: number
    readonly skipped?: number
    readonly durationMs?: number
  }
  readonly coverage?: {
    readonly lines?: number
    readonly statements?: number
    readonly functions?: number
    readonly branches?: number
  }
  readonly basis?: string | undefined
  readonly impact?: string | undefined
  readonly actor?: string | undefined
  readonly trigger?: string | undefined
  readonly rules?: readonly string[] | undefined
  readonly generatedAt?: string | undefined
  readonly commit?: string | undefined
  readonly dirty?: boolean | undefined
  readonly gateDurationMs?: number | undefined
}

interface UnlinkedPointRow {
  readonly id: string
  readonly text: string
  readonly acceptance: readonly string[]
  readonly covers: readonly string[]
}

interface ScenarioView {
  readonly name?: string
  readonly scenario?: string
  readonly status?: string
  readonly given?: string
  readonly when?: string
  readonly then?: string
  readonly expected?: string
  readonly actual?: string
  readonly evidence?: string
}

interface VerificationView {
  readonly candidateSha256?: string
  readonly scenarios?: readonly ScenarioView[]
  readonly fresh?: boolean
  readonly verdict?: string
  readonly summary?: string
  readonly blocking?: readonly string[]
  readonly failureKind?: string
  readonly verifiedAt?: string
}
interface DetailDataView {
  readonly run?: TaskView | null
  readonly advice?: {
    readonly actions: readonly string[]
    readonly cause?: string
    readonly scope?: readonly string[]
  }
  readonly retry?: RetryView
  readonly waitingForInput?: boolean
  readonly requirement?: RequirementView
  readonly analysis?: AnalysisView
  readonly latestPlan?: {
    readonly tasks?: readonly TaskView[]
    readonly planVersion?: number
    readonly technicalSolution?: {
      readonly summary?: string
      readonly approach?: readonly string[]
      readonly risks?: readonly string[]
    }
  }
  readonly progress?: {
    readonly total: number
    readonly delivered: number
    readonly failed?: number
    readonly running?: number
    readonly awaitingInput?: number
  }
  readonly analysisActivity?: readonly AnalysisAttempt[]
  readonly verificationActivity?: readonly VerificationAttempt[]
  readonly verification?: VerificationView
  readonly candidate?: CandidateView
  readonly artifacts?: readonly ArtifactView[]
  readonly versions?: readonly VersionView[]
  readonly review?: {
    readonly verdict?: string
    readonly summary?: string
    readonly findings?: readonly string[]
    readonly blocking?: readonly string[]
  }
  readonly evidence?: {
    readonly workspacePath?: string
    readonly testLogPath?: string
    readonly reviewSession?: string
    readonly candidatePath?: string
    readonly reviewPath?: string
    readonly devSession?: string
  }
  readonly artifact?: ArtifactView
  readonly testLogTail?: string
  readonly testLogPath?: string
  readonly testLogBytes?: number
  readonly testLogTruncated?: boolean
  readonly testExitCode?: number | null
  readonly testDurationMs?: number | null
  readonly testStartedAt?: string
  readonly task?: TaskView
  readonly failureRounds?: readonly FailureRoundView[]
  readonly activity?: readonly ActivityItemView[]
  readonly activityTruncated?: boolean
  readonly activityTotal?: number
  readonly analysisHistory?: readonly (AnalysisView & {
    readonly analysisVersion?: number
    readonly createdAt?: string
  })[]
  readonly assumptionResults?: readonly LibraryEntryView[]
  readonly changeImpact?: ChangeImpactView
  readonly clarificationHistory?: ClarificationHistoryView
  readonly changeImpactHistory?: readonly ChangeImpactView[]
  readonly reviews?: readonly ReviewView[]
  readonly specChanges?: SpecChangeView
  readonly specCheck?: { readonly findings: readonly string[]; readonly checkedAt: string }
  readonly stageGaps?: readonly { readonly detail: string }[]
  readonly traceability?: readonly TraceabilityRowView[]
  readonly reqId?: string
  readonly admission?: {
    readonly decision?: string
    readonly code?: string
    readonly reason?: string
    readonly createdAt?: string
  }
  readonly approval?: {
    readonly approvedBy?: string
    readonly approvedAt?: string
    readonly planVersion?: number
  }
  readonly commit?: {
    readonly sha?: string
    readonly message?: string
    readonly commitSha?: string
    readonly commitMessage?: string
    readonly files?: readonly string[]
    readonly committedAt?: string
  }
  readonly failureRoundDetails?: readonly FailureRoundView[]
  readonly pendingRequests?: readonly RequestRowView[]
  readonly planReview?: PlanReviewView
  readonly acceptanceRecord?: {
    readonly accepted_at?: string
    readonly accepted_by?: string
    readonly acceptance_source?: string
  }
}
interface DetailView {
  readonly phase?: string
  readonly error?: string
  readonly reqId?: string
  readonly status?: string
  readonly planReview?: PlanReviewView
  readonly verification?: VerificationView
  readonly candidate?: CandidateView
  readonly approval?: string
  readonly data?: DetailDataView
  readonly versions?: readonly VersionView[]
  readonly analysis?: AnalysisView & { readonly requirementVersion?: number }
  readonly clarificationHistory?: ClarificationHistoryView
}

interface RateView {
  readonly rate: number | null
  readonly total: number | null
  readonly numerator?: number
  readonly denominator?: number
}

interface GateView {
  readonly id: string
  readonly unit?: string
  readonly measured?: number | null
  readonly threshold?: number | null
  readonly at?: string
  readonly command?: string
  readonly status: string
  readonly durationMs?: number
  readonly name?: string
  readonly label?: string
}

interface ArtifactView {
  readonly taskId: string
  readonly candidateSha256?: string
  readonly testEvidenceSha256?: string
  readonly reviewSha256?: string
  readonly authorizationSource?: string
  readonly baselineCommit?: string
  readonly recordedAt?: string
  readonly packageVersion?: string
  readonly artifactSha256?: string
  readonly builtAt?: string
  readonly workspacePath?: string
  readonly reviewSession?: string
}

interface ExecutionDataView {
  readonly evidence?: { readonly workspacePath?: string }
  readonly artifact?: ArtifactView
  readonly attempts?: readonly ExecutionAttempt[] | undefined
  readonly events?: readonly ActivityEvent[] | undefined
  readonly stages?: readonly StageView[] | undefined
  readonly limit?: number | undefined
  readonly offset?: number | undefined
  readonly total?: number | undefined
  readonly run?: string | undefined
  readonly lastActivity?: string | undefined
  readonly truncated?: boolean | undefined
  readonly available?: boolean | undefined
  readonly stepCount?: number | undefined
  readonly startedAt?: string | undefined
  readonly sessionIds?: readonly string[] | undefined
  readonly requirement?:
    | {
        readonly version?: number | undefined
        readonly status?: string
        readonly blockedReason?: string
      }
    | undefined
  readonly session?: { readonly dev?: string | undefined } | undefined
  readonly dev?: string | undefined
  readonly reviewPath?: string | undefined
  readonly planVersion?: number | undefined
  readonly reqId?: string | undefined
  readonly test?:
    | {
        readonly command?: string | undefined
        readonly exitCode?: number | undefined
        readonly durationMs?: number | undefined
        readonly logTail?: string | undefined
        readonly logPath?: string | undefined
        readonly path?: string | undefined
      }
    | undefined
}

interface FailureRoundView {
  readonly round?: number
  readonly roundId: string
  readonly stage?: string
  readonly occurredAt?: string
  readonly taskId: string
  readonly summary?: string
  readonly reason?: string
  readonly createdAt?: string
}

interface MetricView {
  readonly denominator?: number
  readonly numerator?: number
  readonly value?: number | null
  readonly samples?: number
  readonly p50Minutes?: number | null
  readonly p90Minutes?: number | null
  readonly minutes?: number
  readonly state?: string
}

interface CheckView {
  readonly check?: string
  readonly detail?: string
  readonly status?: string
  readonly label?: string
  readonly name?: string
}
interface RequestRowView {
  readonly requestId?: string
  readonly action?: string
  readonly state?: string
  readonly createdAt?: string
  readonly detail?: string
}

interface TraceabilityRowView {
  readonly pointId: string
  readonly acceptanceIds?: readonly string[]
  readonly sampleIds?: readonly string[]
  readonly taskIds?: readonly string[]
  readonly referenceIds?: readonly string[]
  readonly uiIds?: readonly string[]
  readonly qualityIds?: readonly string[]
  readonly dataIds?: readonly string[]
  readonly uncoveredAcceptance?: readonly string[]
}

interface AnswerView {
  readonly questionId: string
  readonly answerSeq?: number
  readonly answer?: string
}
interface SolutionView {
  readonly id?: string
  readonly chosen?: boolean
  readonly tradeoffs?: string
  readonly rationale?: string
  readonly opportunityId?: string
  readonly title?: string
  readonly summary?: string
}
interface VersionView {
  readonly version: number
  readonly createdAt?: string
  readonly revisedBy?: string
  readonly text?: string
}
interface FilterView {
  readonly query: string
  readonly status: string
  readonly topic: string
  readonly domain: string
  readonly type: string
}
interface GroupCountView {
  readonly accepted?: number
  readonly delivered?: number
}

interface TopicView {
  readonly id: string
  readonly parent?: string | undefined
  readonly name: string
  readonly count?: number | undefined
  readonly children?: readonly TopicView[] | undefined
}

interface RebuildRunView {
  readonly runId: string
  readonly processedMaterials?: number
  readonly totalMaterials?: number
  readonly remainingMaterials?: number
  readonly resumable?: boolean
  readonly project?: string | undefined
  readonly status: string
  readonly stage?: string | undefined
  readonly requestedBy?: string | undefined
  readonly source?: string | undefined
  readonly pid?: number | undefined
  readonly batchLogJson?: string | undefined
  readonly materials?: number | undefined
  readonly batches?: number | undefined
  readonly batchesDone?: number | undefined
  readonly candidates?: number | undefined
  readonly published?: number | undefined
  readonly drafts?: number | undefined
  readonly conflicts?: number | undefined
  readonly unresolved?: number | undefined
  readonly error?: string | undefined
  readonly message?: string | undefined
  readonly startedAt?: string | undefined
  readonly finishedAt?: string | undefined
  readonly reportPath?: string | undefined
  readonly manifest?: unknown
}

interface FlowMatch {
  readonly event: ChatFlowEvent
}

interface ConflictView {
  readonly existingReqId: string
  readonly commitment?: string
  readonly conflict?: string
  readonly options?: readonly string[]
  readonly decisionNeeded?: string
}

interface SampleRateView {
  readonly sampledAt?: string
  readonly commit?: string
  readonly asOf?: string
  readonly verification?: RateView | null
  readonly firstPassVerification?: RateView | null
  readonly businessReview?: RateView | null
  readonly deployment?: RateView | null
  readonly failureRounds?: { readonly total?: number }
  readonly ops?: { readonly unresolved?: number }
}

interface FileCoverageView {
  readonly path: string
  readonly lines: number | null
  readonly functions: number | null
  readonly branches: number | null
  readonly passed?: boolean
  readonly present?: boolean
  readonly thresholds: {
    readonly lines: number
    readonly functions: number
    readonly branches: number
  }
}

interface PlanReviewView {
  readonly verdict?: string
  readonly summary?: string
  readonly findings?: readonly string[]
  readonly blocking?: readonly string[]
}
interface SpecChangeView {
  readonly addedPoints?: readonly string[]
  readonly changedPoints?: readonly string[]
  readonly removedPoints?: readonly string[]
  readonly resolvedClarifications?: readonly string[]
  readonly remainingClarifications?: readonly string[]
  readonly newClarifications?: readonly string[]
}
interface HistoricalQuestionView {
  readonly reqId: string
  readonly status: string
  readonly text: string
  readonly questionId: string
}

interface ClarificationHistoryView {
  readonly questions?: readonly HistoricalQuestionView[]
  readonly answers?: readonly AnswerView[]
}

interface ReliabilityReportView {
  readonly snapshot?: {
    readonly availability?: string
    readonly gates?: readonly GateView[]
    readonly tests?: { readonly failed?: number }
    readonly coverage?: {
      readonly thresholds?: Readonly<Record<string, number>>
    }
  }
}

interface LocaleApi {
  register(namespace: string, dictionaries: Record<string, unknown>): void
  bind(namespace: string): Translator
}
interface SlotApi {
  inject(name: string, callback: () => unknown): void
  register(
    registration: {
      readonly name: string
      readonly key?: string
      readonly id?: string
      readonly order?: number
      readonly locale?: string
      readonly label?: () => string
    },
    render: (props: never) => unknown,
  ): void
}
interface ConversationApi {
  events?: { register(node: unknown): void }
}
interface ClientContext {
  effect(callback: () => void, name: string): () => void
  locale: LocaleApi
  slots: SlotApi
  uiConversation?: ConversationApi
}

interface FlowContext {
  readonly start?: { readonly event: ChatFlowEvent; readonly location?: unknown }
  readonly key?: string
  readonly id?: string
  readonly state?: Record<string, unknown>
}

interface ChangeImpactView {
  readonly fromAnalysisVersion: number
  readonly toAnalysisVersion: number
  readonly kind?: string
  readonly changedGroups?: readonly string[]
  readonly changed?: readonly string[]
}

interface ReviewView {
  readonly reviewVersion?: number
  readonly verdict?: string
  readonly summary?: string
  readonly fresh?: boolean
  readonly checks?: readonly CheckView[]
}
interface CandidateView {
  readonly packageVersion?: string
  readonly artifactSha256?: string
  readonly sha256?: string
  readonly tarball?: string
  readonly builtAt?: string
}
interface DeploymentView {
  readonly state?: string
  readonly targetProfile?: string
  readonly runtimeVersion?: string
  readonly failedChecks?: readonly string[]
}

interface LibraryProposalView {
  readonly entryId: string
  readonly runId: string
  readonly title: string
  readonly digest: string
  readonly kind: 'proposed' | 'stale'
  readonly baseVersion: number
  readonly reason: string
  readonly beforeBody: string
  readonly afterBody: string
}

interface ProductDataView {
  readonly rebuildRuns?: readonly RebuildRunView[]
  readonly proposals?: readonly LibraryProposalView[]
  readonly entries?: readonly LibraryEntryView[]
  readonly taxonomy?: { readonly nodes?: readonly LibraryTopicView[] }
  readonly warnings?: readonly string[]
  readonly rebuild?: {
    readonly runId?: string
    readonly mergeSuggestions?: readonly ItemView[]
    readonly baseline?: {
      readonly total: number
      readonly missing: number
      readonly incomplete: boolean
    }
    readonly processedMaterials?: number
    readonly totalMaterials?: number
  }
}

interface RebuildBatchView {
  readonly index?: number | undefined
  readonly status?: string | undefined
  readonly error?: string | undefined
  readonly materials?: number | undefined
  readonly candidates?: number | undefined
  readonly durationMs?: number | undefined
}

interface StageTaskView {
  readonly taskId: string
  readonly goal: string
  readonly covers: readonly string[]
  readonly run?: TaskView | null
}

interface OpsMonitorView {
  readonly enabled?: boolean
  readonly status?: string
  readonly host?: {
    readonly cpuPercent?: number
    readonly memoryUsedPercent?: number
    readonly load1?: number
  }
  readonly sources?: {
    readonly processes?: number
    readonly latency?: number
    readonly logs?: number
    readonly alerts?: number
    readonly checks?: number
  }
  readonly heartbeat?: {
    readonly configured?: boolean
    readonly at?: string
    readonly ok?: boolean
  }
  readonly issues?: number
  readonly providers?: readonly string[]
  readonly summary?: string
  readonly error?: string
  readonly lastScanAt?: string
}
interface OpsDetailDataView {
  readonly diagnosis?: OpsDiagnosisView
  readonly attempts?: readonly OpsAttempt[]
  readonly observations?: readonly ItemView[]
  readonly resource?: { readonly label?: string }
  readonly event?: { readonly humanReason?: string }
}
interface OpsDetailView {
  readonly eventId?: string
  readonly error?: string
  readonly data?: OpsDetailDataView
}

interface BoardStateView {
  phase: string
  board: BoardView | null
  error: string
}
interface DetailStateView {
  phase: string
  reqId?: string | undefined
  data: DetailDataView | null
  error: string
}
interface TaskDetailStateView {
  phase: string
  key?: string
  evidence?: string
  data: DetailDataView | null
  error: string
}
interface ExecutionStateView {
  phase: string
  data: ExecutionDataView | null
  error: string
}
interface QueueDataView {
  items: readonly IssueView[]
  offset: number
  limit: number
  total: number
  truncated: boolean
  nextOffset?: number | null | undefined
}
interface QueueStateView {
  phase: string
  data: QueueDataView | null
  error: string
}
interface SelectionStateView {
  kind: string
  reqId: string
  taskId: string
  issueId: string
}
interface OpsDataView {
  summary?: {
    stats?: Record<string, number>
    monitor?: OpsMonitorView
    alerts?: { webhook?: boolean }
  }
  events?: readonly OpsEventView[]
}
interface OpsStateView {
  phase: string
  data: OpsDataView | null
  error: string
}
interface OpsDetailStateView {
  phase: string
  eventId: string
  data: OpsDetailDataView | null
  error: string
}
interface ReliabilityStateView {
  phase: string
  data: ReliabilityContract.ReliabilityReportView | null
  error: string
  checkedAt?: string | undefined
}
interface ProductStateView {
  phase: string
  data: ProductDataView | null
  error: string
}
type EntryBodyState =
  | { phase: 'loading' }
  | { phase: 'ready'; content: string; ref: string }
  | { phase: 'error'; error: string }
interface RebuildStateView {
  phase?: string | undefined
  runId?: string
  run?: RebuildRunView
  error?: string
}
type ConfirmStateView =
  | { phase: 'loading' }
  | { phase: 'done'; confirmed: number; skipped: number }
  | { phase: 'error'; error: string }

interface SessionDataView {
  readonly requirements?: readonly ItemView[]
}
interface SessionStateView {
  phase: string
  sessionId: string
  data: SessionDataView | null
}

interface InputActionsView {
  insertText?(text: string, options: { start: number; end: number; draftRev: number }): boolean
  setDraft?(text: string): void
}

interface ActivityItemView {
  readonly at?: string
  readonly type: string
  readonly summary?: string
}

interface Reader {
  read(endpoint: string, body?: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>
  detail(body?: Record<string, unknown>, signal?: AbortSignal): Promise<DetailView>
  execution(body?: Record<string, unknown>, signal?: AbortSignal): Promise<ExecutionDataView>
  task(body?: Record<string, unknown>, signal?: AbortSignal): Promise<DetailDataView>
  session(body?: Record<string, unknown>, signal?: AbortSignal): Promise<SessionDataView>
  board(body?: Record<string, unknown>, signal?: AbortSignal): Promise<BoardView>
  queue(body?: Record<string, unknown>, signal?: AbortSignal): Promise<QueueDataView>
  attention(body?: Record<string, unknown>, signal?: AbortSignal): Promise<QueueDataView>
  ops(body?: Record<string, unknown>, signal?: AbortSignal): Promise<OpsDataView>
  opsDetail(body?: Record<string, unknown>, signal?: AbortSignal): Promise<OpsDetailDataView>
  reliability(
    body?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<ReliabilityContract.ReliabilityReportView>
  product(body?: Record<string, unknown>, signal?: AbortSignal): Promise<ProductDataView>
  library(body?: Record<string, unknown>, signal?: AbortSignal): Promise<ProductDataView>
  libraryEntry(
    body?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ readonly content?: unknown; readonly ref?: unknown }>
  libraryRebuildStatus(
    body?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<RebuildRunView>
  libraryRebuildRun(body?: Record<string, unknown>, signal?: AbortSignal): Promise<RebuildRunView>
  libraryRebuildCancel(
    body?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<RebuildRunView>
  libraryRebuildConfirm(
    body?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>
  projectMigrationPlan(
    body?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ readonly counts?: unknown; readonly entries?: unknown }>
  projectMigrationRun(
    body?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>
  retry(body?: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>
}
interface AttentionRowView {
  readonly key: string
  readonly priorityLabel: string
  readonly reason: string
  readonly detail: string
  readonly target: string
  readonly stage: string
  readonly tone: string
  readonly actionLabel: string
  readonly reqId?: string | undefined
  readonly taskId?: string | undefined
}

interface TrendRowView {
  readonly weekStart: string
  readonly verificationPass: number
  readonly verificationBlock: number
  readonly failureRounds: number
  readonly deploymentsVerified: number
  readonly deploymentsFailed: number
}
