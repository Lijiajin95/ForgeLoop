import { architectureEn } from './architecture-history'
import { ReactRuntime, h } from './runtime'
import { BOARD_PATH, en, messageOf, zh } from './part-01'
import { proposalEn, workbenchZh } from './part-02'
import { metricsEvidenceEn, metricsEvidenceZh } from './metrics-evidence-locale'
import {
  formatMoment,
  shortSha,
  Chip,
  hasText,
  firstText,
  conversationMessage,
  conversationBody,
  conversationMeta,
} from './shared'
import { DialogueNodeView, StageNodeView } from './part-07'

export { DialogueNodeView, StageNodeView }
export { conversationBody, conversationMeta, conversationMessage } from './shared'
export const workbenchEn = {
  ...architectureEn,
  'nav.overview': 'Overview',
  'nav.requirements': 'Requirements',
  'nav.tasks': 'Tasks',
  'nav.issues': 'Issues',
  'nav.product': 'Product',
  'nav.reliability': 'Metrics',
  'nav.ops': 'Ops',
  'nav.label': 'Forge pages',
  'search.placeholder': 'Search requirements, tasks, issues…',
  'search.label': 'Search workbench',
  'search.clear': 'Clear search',
  'search.results': 'Search “{query}”: {count} matching requirements{truncated}',
  'search.truncated': ', showing first {limit}',
  'search.noResults': 'No records match “{query}”',
  'page.refreshing': 'Refreshing…',
  'page.source': 'facts from SQLite and registered evidence',
  'requirement.runningTask': 'Running: {taskId} · {goal} · last activity {time}',
  'requirement.failedTasks': '{count} failed tasks',
  'requirement.clarifications': '{count} clarifications',
  'requirement.stopRequested': 'Stop requested',
  'task.awaiting_input': 'Waiting input',
  'task.waitingCard': 'Waiting for input: {taskId} · {goal} · last activity {time}',
  'task.goalTitle': 'Goal',
  'task.dependsOn': 'Depends on',
  'task.verification': 'Verification task',
  'task.openDetail': 'View execution',
  'task.openRequirement': 'View requirement',
  'task.heartbeatStale': 'Heartbeat older than 60s; may be stalled, verify on site',
  'task.heartbeatNote':
    'Last activity/heartbeat only proves observation time, not progress or completion.',
  'task.waitingInputBanner':
    'Recent activity indicates the Agent may be waiting for input (ask_user_question); a heartbeat is not progress.',
  'task.stopBanner':
    'A stop request is recorded; a stop request is not proof that work has actually stopped.',
  'task.activityMeta': 'Showing the latest {shown} of {total} activity records.',
  'task.testLogMeta': 'Path: {path} · {bytes} bytes',
  'task.testLogTruncated':
    'Log truncated: only the last 4000 characters are shown; open the path above for the full log.',
  'task.review': 'Independent review',
  'task.reviewVerdict': 'Verdict',
  'task.reviewSummary': 'Summary',
  'task.reviewFindings': 'Findings',
  'task.reviewBlocking': 'Blocking',
  'task.reviewNone': 'No independent review conclusion (not run, failed, or evidence not on disk).',
  'task.reviewNote':
    'This is the latest review persisted on disk; it may not be the direct cause of the current failure.',
  'task.evidence': 'Evidence identity',
  'task.artifact': 'Delivery artifact',
  'task.artifactMissing':
    'No delivery artifact yet; the task may be undelivered or evidence not on disk.',
  'task.evidenceMissing': 'No evidence paths recorded.',
  'task.retryNotAllowed': 'Retry not available: {reason}',
  'hint.paths': 'Evidence paths and sessions',
  'detail.original': 'Original requirement',
  'detail.currentVersion': 'Current version v{version}',
  'detail.history': 'Version history ({count} older versions)',
  'detail.versionMeta': 'v{version} · {time} · {by}',
  'detail.analysis': 'Analysis',
  'detail.spec': 'Requirement specification',
  'detail.specScope': 'Scope and decisions needed',
  'detail.prototypeStatus': 'Prototype run',
  'detail.prototypePending': 'pending',
  'detail.prototypeExecuted': 'executed',
  'detail.prototypeNotApplicable': 'not applicable',
  'detail.prototypeLocator': 'Prototype location',
  'detail.prototypeObserved': 'Observed result',
  'detail.problemPhenomenon': 'Phenomenon',
  'detail.problemImpact': 'Impact',
  'detail.problemRepro': 'Reproduction clues',
  'detail.problemFix': 'Fix criteria',
  'detail.problemObservation': 'Observation point',
  'detail.scope': 'In scope',
  'detail.specPoints': 'Business points and acceptance',
  'detail.specAssumptions': 'Assumptions and basis',
  'detail.specCheck': 'Spec check',
  'detail.specCheckPass': 'pass',
  'detail.specImpactHistory': 'Archived change impact',
  'detail.specChangeImpact': 'Change impact',
  'detail.specChangeNone': 'No structural change; no revalidation needed',
  'detail.specChangeInvalid': 'Revalidation required',
  'detail.specChanges': 'Changes after this clarification',
  'detail.specHistory': 'Analysis and clarification history',
  'detail.specFirst': 'First structured specification.',
  'detail.specNoChanges': 'No business point was added or changed in this round.',
  'detail.specAdded': 'Added',
  'detail.specChanged': 'Changed',
  'detail.specRemoved': 'Removed',
  'detail.specResolved': 'Resolved clarifications',
  'detail.specOpen': 'Still open',
  'detail.specConflicts': 'Conflicts with existing commitments (decision needed)',
  'detail.specOptions': 'Options',
  'detail.specDecision': 'Decision needed',
  'detail.specNewQuestions': 'New clarifications',
  'detail.specAssumption': 'Assumption',
  'detail.specReviews': 'Requirement review',
  'detail.specNoReviews': 'Not reviewed yet',
  'detail.specReviewPass': 'pass',
  'detail.specReviewFail': 'fail',
  'detail.specReviewCheck': 'Check',
  'detail.specDiscovery': 'Discovery',
  'detail.specNoDiscovery': 'No opportunities or options recorded',
  'detail.specOpportunity': 'Opportunity',
  'detail.specSolution': 'Solution',
  'detail.specSolutionChosen': 'chosen',
  'detail.specSolutionTradeoffs': 'Tradeoffs',
  'detail.specSolutionRationale': 'Rationale',
  'detail.specTraceability': 'Traceability',
  'detail.specTracePoint': 'Point',
  'detail.specTraceAcceptance': 'Acceptance',
  'detail.specTraceSamples': 'Samples',
  'detail.specTraceEvidence': 'Evidence',
  'detail.specTraceUncovered': 'Missing sample',
  'detail.specTraceTasks': 'Tasks',
  'detail.specAssumptionStatus': 'Result',
  'detail.specAssumptionEvidence': 'Evidence',
  'detail.specAssumptionCategory': 'Category',
  'detail.specAssumptionTest': 'Test',
  'detail.specAssumptionThreshold': 'Success threshold',
  'detail.specNeedsConfirm': 'Needs confirmation',
  'detail.specReferences': 'Evidence and references',
  'detail.specUiMap': 'Functional map and UI',
  'detail.specQuality': 'Quality attributes',
  'detail.specNoQuality': 'No non-functional constraints recorded',
  'detail.specQualityTarget': 'Target',
  'detail.specQualityMeasure': 'Measure',
  'detail.specData': 'Data requirements',
  'detail.specNoData': 'No data changes recorded',
  'detail.specDataFields': 'Fields',
  'detail.specDataRetention': 'Retention',
  'detail.specDataPii': 'Personal data',
  'detail.specSamples': 'Acceptance samples',
  'detail.specGaps': 'Missing material',
  'detail.specRefVersion': 'Applies to',
  'detail.specRefExcerpt': 'Excerpt',
  'detail.specRefMapped': 'Mapped to',
  'detail.specUiStates': 'States',
  'detail.specUiPrototype': 'Prototype',
  'detail.specSampleNormal': 'Normal sample',
  'detail.specSampleCounter': 'Counter-example',
  'detail.specSampleData': 'Data',
  'detail.specSamplePrecondition': 'Precondition',
  'detail.specSampleSteps': 'Steps',
  'detail.specSampleExpected': 'Expected',
  'detail.specSampleObserve': 'Observe at',
  'detail.specNoReferences': 'No reference with an applicable version and excerpt yet.',
  'detail.specNoUiMap': 'This requirement declares no interface or user-path change.',
  'detail.specNoSamples':
    'No acceptance sample with fixed data, steps and an independent expectation yet.',
  'detail.specWorkingAssumption': 'Working assumption',
  'detail.specPoint': 'Actor',
  'detail.specTrigger': 'Trigger',
  'detail.specBehavior': 'Expected behavior',
  'detail.specSource': 'Basis',
  'detail.specExceptions': 'Exceptions and boundaries',
  'detail.specAcceptance': 'Observable acceptance',
  'detail.answer': 'Answer',
  'detail.specGiven': 'Given',
  'detail.specWhen': 'When',
  'detail.specThen': 'Then',
  'detail.specAnalysisRecord': 'Analysis records',
  'spec.basis.user_requirement': 'Explicit user requirement',
  'spec.basis.project_convention': 'Project convention',
  'spec.basis.external_material': 'External material',
  'spec.exceptions.assessed': 'Assessed',
  'spec.exceptions.not_applicable': 'Assessed, not applicable',
  'spec.exceptions.unanalyzed': 'Not analyzed',
  'detail.rules': 'Business rules',
  'detail.exceptions': 'Exceptions and boundaries',
  'detail.nonGoals': 'Non-goals',
  'detail.analysisMeta': 'Model and prompt',
  'detail.toolCalls': 'Analysis tool calls',
  'detail.technicalSolution': 'Technical solution',
  'detail.approach': 'Approach',
  'detail.risks': 'Risks',
  'detail.plan': 'Task package v{plan}',
  'detail.planTasks': 'Task package',
  'detail.noPlanDetail': 'No task package, or the plan body is unreadable.',
  'detail.openTask': 'View execution',
  'detail.dependsOn': 'Depends on',
  'detail.files': 'Allowed files',
  'detail.evidence': 'System admission and controlled commit',
  'detail.admission': 'Latest system admission',
  'detail.admissionDecision': 'Decision',
  'detail.admissionCode': 'Code',
  'detail.admissionReason': 'Reason',
  'detail.admissionAt': 'Admitted at',
  'detail.admissionEmpty': 'No system admission recorded',
  'detail.commitEvidence': 'Latest controlled commit',
  'detail.commitSha': 'Commit',
  'detail.commitMessage': 'Commit message',
  'detail.commitFiles': 'Files',
  'detail.commitAt': 'Committed at',
  'detail.commitEmpty': 'No controlled commit recorded',
  'detail.decision.admit': 'Admitted',
  'detail.decision.block': 'Blocked',
  'detail.delivery': 'Delivery progress and acceptance basis',
  'detail.progressNote':
    'Delivered {delivered}/{total} · failed {failed} · running {running} · waiting input {awaitingInput}',
  'detail.artifacts': 'Artifacts and evidence identity',
  'detail.noArtifacts': 'No delivery artifacts yet.',
  'detail.artifactTask': 'Task {taskId}',
  'detail.candidate': 'Candidate digest',
  'detail.testEvidence': 'Test evidence',
  'detail.reviewEvidence': 'Review evidence',
  'detail.authorization': 'Authorization',
  'detail.recordedAt': 'Recorded at',
  'detail.baseline': 'Baseline',
  'detail.acceptanceRecord': 'Acceptance record',
  'detail.acceptedMeta': '{by} · {time} · {source}',
  'detail.notAccepted': 'Not accepted; acceptance still happens in the task-package conversation.',
  'detail.candidatePackage': 'Candidate package',
  'detail.planReview': 'Pre-implementation review',
  'detail.noPlanReview': 'No pre-implementation review yet; approval is blocked.',
  'detail.verification': 'Independent verification',
  'detail.noVerification': 'Independent verification has not completed; acceptance is blocked.',
  'detail.verificationFresh': 'Result bound to the current candidate',
  'detail.verificationStale': 'Result is not bound to the current candidate; verify again',
  'detail.verdict.pass': 'pass',
  'detail.verdict.block': 'block',
  'detail.blocking': 'Blocking reasons',
  'detail.scenarios': 'Verification scenarios',
  'detail.clarificationHint':
    'Answer in the ForgeLoop business conversation; this page has no answer entry.',
  'wb.release': 'Release and runtime',
  'wb.businessReview': 'Business review',
  'wb.candidate': 'Candidate package',
  'wb.deployment': 'Deployment check',
  'action.stop': 'Request stop',
  'action.stopHelp':
    'A stop request dismisses pending requests; it does not prove the task has stopped.',
  'action.stopConfirm':
    'Request stop for this requirement? Pending requests are dismissed and the result still needs verification.',
  'action.stopReason': 'Stop requested from the Forge workbench',
  'action.cancelReason': 'Cancelled from the Forge workbench',
  'action.stopped': 'Stop requested; verify the result',
  'issue.openTask': 'View task',
  'issue.openRequirement': 'View requirement',
  'issue.taskMeta': 'Task {taskId}',
  'overview.stat.requirements': 'Requirements',
  'overview.stat.active': 'Active',
  'overview.stat.tasks': 'Tasks',
  'overview.stat.delivered': 'Delivered',
  'overview.stat.issues': 'Issues',
  'overview.stat.blocking': 'Blocking',
  'overview.autonomyTitle': 'Autonomy rates',
  'overview.autonomy.devInvolvement': 'Dev human involvement',
  'overview.autonomy.devSuccess': 'Dev autonomous success',
  'overview.autonomy.opsInvolvement': 'Ops human involvement',
  'overview.autonomy.opsSuccess': 'Ops autonomous recovery',
  'overview.autonomy.sample': '{numerator}/{denominator}',
  'overview.autonomy.noSample': 'No samples',
  'overview.autonomyHint':
    'Human involvement counts extra grants, budget extensions, stop/cancel, human requests and revised versions; autonomous success counts verified requirements that reached a controlled commit.',
  'overview.runningTitle': 'Running and waiting for input',
  'overview.runningEmpty': 'No running or waiting-for-input tasks.',
  'overview.attentionTitle': 'Needs attention',
  'overview.attentionEmpty': 'No pending issues.',
  'overview.attentionMore': 'View all {count} issues',
  'overview.nextTitle': 'What can I do next',
  'overview.featuresTitle': 'Workbench capabilities and boundaries',
  'overview.feature.nav': 'Unified navigation: overview / requirements / tasks / issues',
  'overview.feature.search': 'Search requirements, analysis, tasks, failures and request text',
  'overview.feature.detail':
    'Requirement text/versions, task package, delivery progress and acceptance basis',
  'overview.feature.debug':
    'Execution state, heartbeat, logs, review conclusions and evidence identity',
  'overview.feature.actions':
    'Approve, advance, retry, request stop and cancel; acceptance stays in the task-package conversation',
  'overview.boundaryHeartbeat':
    'Heartbeat/last activity is not proof of progress; stale heartbeats are marked as possibly stalled.',
  'overview.boundarySource':
    'Facts come from SQLite and registered evidence; the page keeps no separate business state.',
  'overview.boundaryStop':
    'A stop request is not proof of a stopped task; undelivered work closes as failed and can be re-executed.',
  'overview.boundaryAccept':
    'The Forge page does not provide acceptance; acceptance stays in the task-package conversation.',
  'overview.boundaryClarification':
    'Clarification answers still go through the ForgeLoop business conversation; this page only lists the questions.',
  'overview.boundaryGrant':
    'Extra grants and re-planning have no page entry yet; retry is explicitly rejected when the budget is exhausted.',
  'overview.searchScope':
    'Search scope: requirement id/status/text/versions, analysis, task goals/files/acceptance, run reasons, failure rounds, request text and issue text; at most {limit} results.',
  'overview.next.approvals': '{count} task packages waiting for approval',
  'overview.next.failures': '{count} failed tasks to inspect/retry',
  'overview.next.requestFailures': '{count} failed requests to handle',
  'overview.next.clarifications': '{count} clarifications to answer',
  'overview.next.running': '{count} tasks running or waiting for input',
  'overview.next.none': 'No blocking items; continue tracking tasks or submit a new requirement.',
  'overview.next.submit':
    'No requirements yet; submit the first one in a ForgeLoop business conversation.',
  'common.yes': 'Yes',
  'common.no': 'No',
  'filter.task.all': 'All',
  'filter.task.running': 'Running',
  'filter.task.awaiting_input': 'Waiting input',
  'filter.task.failed': 'Failed',
  'filter.task.blocked': 'Blocked',
  'filter.task.awaiting_user': 'Awaiting decision',
  'filter.task.delivered': 'Delivered',
  'filter.task.pending': 'Pending',
  'filter.issue.all': 'All',
  'filter.issue.blocking': 'Blocking',
  'filter.issue.attention': 'Attention',
  'filter.requirement.all': 'All',
  'filter.requirement.active': 'Active',
  'filter.requirement.attention': 'Attention',
  'filter.requirement.draft': 'Draft',
  'task.failureAction': 'Next step',
  'task.noTestLog': 'No formal test log recorded yet.',
  'wb.hierarchy': 'Workbench',
  'wb.attention': 'Needs attention',
  'wb.mode.label': 'Workbench browsing mode',
  'wb.mode.requirement': 'By requirement',
  'wb.mode.tasks': 'By task',
  'wb.queue': '{count} need attention',
  'selector.label': 'Select requirement',
  'selector.count': '{count} requirements',
  'selector.detail': 'View details',
  'tasks.title': 'Development tasks',
  'queue.title': 'Needs attention',
  'queue.scope': 'Current project · {count} items',
  'queue.filter.stage': 'All stages ▾',
  'queue.blockedOnly': 'Blocked only',
  'queue.loading': 'Reading the queue…',
  'queue.more': 'Load more',
  'queue.priority': 'Priority',
  'queue.reason': 'Reason',
  'queue.target': 'Object › stage',
  'queue.next': 'Next step',
  'queue.priority.blocked': 'Blocked',
  'queue.priority.input': 'Needs input',
  'queue.empty': 'Nothing needs attention right now.',
  'queue.openTask': 'View task ↗',
  'queue.openRequirement': 'View requirement ↗',
  'queue.back.requirement': '‹ Back to requirements',
  'queue.back.tasks': '‹ Back to tasks',
  'stage.product': 'Product',
  'stage.development': 'Development',
  'stage.verification': 'Verification',
  'stage.product.ready': 'Spec ready',
  'stage.product.failed': 'Analysis failed',
  'stage.product.clarify': 'Needs clarification',
  'stage.product.empty': 'No spec yet',
  'stage.dev.planning': 'No tasks yet',
  'stage.dev.pending': 'Pending',
  'stage.dev.running': 'Running',
  'stage.dev.delivered': 'Delivered',
  'stage.dev.failed': 'Failed',
  'stage.dev.blocked': 'Blocked',
  'stage.dev.cancelled': 'Cancelled',
  'stage.verify.none': 'No verdict',
  'stage.verify.pass': 'Verification passed',
  'stage.verify.block': 'Verification blocked',
  'stage.verify.stale': 'Needs re-verification',
  'stage.loading': 'Reading…',
  'stage.points': 'Business points',
  'stage.acceptance': 'Acceptance',
  'stage.unlinked': 'Not linked',
  'stage.noPoints':
    'This analysis has no structured business points; read the detail for the text.',
  'stage.showAll': 'Show all',
  'stage.selected': '{id} selected',
  'stage.tasks': 'Development tasks',
  'stage.covers': 'Covers {ids}',
  'stage.noCovers': 'No linked business point',
  'stage.execution': 'Agent execution ↗',
  'stage.next': 'Next step',
  'stage.action.advance': 'Execute tasks',
  'stage.action.verify': 'Run verification',
  'stage.action.requeue': 'Retry task',
  'stage.action.retryAnalysis': 'Retry analysis',
  'stage.openDetail': 'View details ↗',
  'stage.noActivity': 'No readable execution record',
  'stage.deliveredCount': '{delivered} of {total} tasks delivered',
  'stage.verification.candidate': 'Candidate {sha}',
  'stage.verification.scenarios': 'Verification scenarios',
  'stage.verification.more': 'Show {count} more',
  'stage.verification.anomaly': 'Latest anomaly',
  'stage.verification.history': '{count} earlier attempts',
  'stage.verification.empty': 'A verification verdict appears after delivery.',
  'stage.scenario.pass': 'Passed',
  'stage.scenario.fail': 'Failed',
  'stage.scenario.not_verified': 'Not verified',
  'stage.activity.product': 'Product agent execution',
  'stage.activity.verification': 'Verification agent execution',
  'stage.activity.empty': 'No readable stage execution record.',
  'stage.activity.emptyHint': 'The stage has not run, or its record was not retained.',
  'stage.activity.attempt': 'Attempt {attempt}',
  'stage.activity.outcome.done': 'Done',
  'stage.activity.outcome.failed': 'Failed',
  'stage.activity.outcome.stale': 'Stale',
  'stage.activity.tools': 'Tools',
  'stage.activity.blocking': 'Blocking reasons',
  'stage.activity.failureKind': 'Failure kind',
  'stage.activity.model': 'Model {model}',
  'stage.activity.located': 'Located at this attempt',
  'stage.activity.verdict.pass': 'Pass',
  'stage.activity.verdict.block': 'Block',
  'stage.issues': '{count} need attention',
  'stage.queue': 'Open queue',
  'overlay.close': 'Close',
  'overlay.detail': 'Details',
  'wb.requirement': 'Requirement',
  'wb.task': 'Task',
  'wb.issue': 'Issue',
  'wb.back': 'Back to list',
  'wb.backWorkbench': 'Back to workbench',
  'wb.full': 'Expand details',
  'wb.close': 'Close',
  'wb.overview': 'Overview',
  'wb.relations': 'Dependencies',
  'wb.activity': 'Agent execution',
  'wb.tests': 'Tests & review',
  'wb.activityEmpty':
    'This requirement has no executable task yet; Agent execution is recorded once a task starts.',
  'wb.testsHint':
    'Tests & review shows the formal test log, independent review and evidence digests after a task runs; nothing exists until then.',
  'wb.changes': 'Changes',
  'wb.taskList': 'Task list',
  'wb.dependencies': 'Dependencies',
  'wb.noSelection': 'Select a requirement, task or issue',
  'wb.noMatch': 'No matching records',
  'wb.clear': 'Clear search and filters',
  'wb.progress': '{delivered}/{total} tasks delivered',
  'wb.cancelledBanner': 'Requirement cancelled; its tasks no longer run and are kept as history.',
  'wb.cancelledTasks': 'Cancelled; {count} tasks will not run',
  'wb.cancelledTasksHistory': 'Show the {count} cancelled tasks',
  'wb.plan': 'Task package v{plan}',
  'wb.planLabel': 'Task package',
  'wb.version': 'Requirement v{version}',
  'wb.attempt': 'Attempt',
  'wb.workspace': 'Development workspace',
  'wb.session': 'Session',
  'wb.started': 'Started',
  'wb.lastActivity': 'Last activity',
  'wb.noExecution': 'No Agent execution record to show.',
  'wb.noExecutionHint': 'The task has not started, or this attempt record was not retained.',
  'wb.steps': '{count} collapsed steps',
  'wb.loadMore': 'Load more',
  'wb.newEvents': 'New activity arrived',
  'wb.pause': 'Pause auto-refresh',
  'wb.resume': 'Resume auto-refresh',
  'wb.auto': 'Auto refresh',
  'wb.predecessors': 'Predecessors',
  'wb.successors': 'Successors',
  'wb.wait': 'Waiting for {tasks}',
  'wb.dependencyReady': 'Dependency condition met',
  'wb.noPredecessors': 'No predecessors',
  'wb.noSuccessors': 'No successors',
  'wb.openExecution': 'View Agent execution',
  'wb.related': 'Related objects',
  'wb.copy': 'Copy path',
  'wb.copied': 'Copied',
  'wb.copyFailed': 'Copy unavailable; select the path manually',
  'wb.truncated': 'Truncated; showing available range',
  'wb.testCommand': 'Actual command',
  'wb.exitCode': 'Exit code',
  'wb.duration': 'Duration',
  'wb.path': 'Path',
  'wb.size': 'Size',
  'wb.taskInput': 'Task input',
  'wb.publicMessage': 'Public message',
  'wb.tool': 'Tool call',
  'wb.toolInput': 'Input',
  'wb.toolOutput': 'Output',
  'wb.toolPending': 'Pending',
  'wb.toolFailed': 'Failed',
  'wb.toolCompleted': 'Completed',
  'wb.phase': 'Phase event',
  'wb.attemptUnavailable':
    'This historical attempt only has a summary; no separate execution record was retained',
  'wb.history': 'Historical attempts',
  'wb.sessionUnavailable': 'No session identity recorded',
  'wb.noAttempt': 'No attempt to switch',
  'wb.more': 'More',
  'wb.selected': 'Selected',
  'wb.taskCount': '{count} tasks',
  'wb.issueCount': '{count} issues',
  'wb.reqCount': '{count} requirements',
  'wb.workbench': 'Hierarchy workbench',
  'wb.execution': 'Execution record',
  'wb.taskGoal': 'Task goal',
  'wb.acceptance': 'Acceptance',
  'wb.files': 'Allowed files',
  'wb.dependsOn': 'Predecessors',
  'wb.artifact': 'Delivery artifact',
  'wb.failureRounds': 'Failure rounds',
  'wb.versionHistory': 'Version history',
  'wb.approval': 'Approval',
  'wb.planReview': 'Pre-implementation review',
  'wb.verification': 'Independent verification',
  'wb.approved': 'Approval valid',
  'wb.stale': 'Previous approval is stale',
  'wb.missing': 'Not recorded',
  'wb.stopRequested': 'Stop requested; verify',
  'wb.waitingInput': 'Waiting for answer',
  'wb.failed': 'Failed',
  'wb.blocked': 'Blocked',
  'wb.running': 'Running',
  'wb.pendingState': 'Pending',
  'wb.deliveredState': 'Delivered',
  'wb.awaitingUser': 'Awaiting decision',
  'wb.awaitingInput': 'Waiting for answer',
  'wb.executionTotal': '{count} public events',
  'wb.attemptNote':
    'Only public text, tool calls and results are shown; hidden reasoning is excluded.',
  'wb.loading': 'Loading…',
  'wb.error': 'Read failed',
  'wb.breadcrumb': 'Path',
  'wb.noActions': 'No customer action is available',
  'wb.openTask': 'Open task',
  'wb.openRequirement': 'Open requirement',
  'wb.openIssue': 'Open issue',
  'wb.noIssues': 'No pending items',
  'wb.planPending': 'Awaiting approval',
  'ops.title': 'Operations events',
  'ops.subtitle': 'Registered resources, read-only diagnosis, authorized recovery and verification',
  'ops.all': 'All',
  'ops.active': 'In progress',
  'ops.total': 'Events',
  'ops.human': 'Human involved',
  'ops.recovered': 'Recovered',
  'ops.unresolved': 'Unresolved',
  'ops.awaiting': 'Awaiting decision',
  'ops.fix': 'Fix requirement',
  'ops.noEvents': 'No matching operations events.',
  'ops.empty': 'No operations events in this project yet.',
  'ops.emptyHint': 'Enable ops and register checks; failing checks will open events here.',
  'ops.loading': 'Reading operations events…',
  'ops.error': 'Could not read operations events',
  'ops.severity.critical': 'Critical',
  'ops.severity.major': 'Major',
  'ops.severity.minor': 'Minor',
  'ops.state.open': 'Detected',
  'ops.state.diagnosed': 'Diagnosed',
  'ops.state.awaiting_decision': 'Awaiting decision',
  'ops.state.recovering': 'Recovering',
  'ops.state.recovered': 'Recovered',
  'ops.state.unresolved': 'Unresolved',
  'ops.state.closed': 'Closed',
  'ops.impact': 'Business impact',
  'ops.noImpact': 'No diagnosis yet',
  'ops.facts': 'Facts',
  'ops.hypotheses': 'Hypotheses',
  'ops.proposed': 'Proposed action',
  'ops.noAction':
    'No registered action is available; handle it manually or file a fix requirement.',
  'ops.attempts': 'Recovery attempts',
  'ops.noAttempts': 'No recovery action executed',
  'ops.attempt.running': 'Running',
  'ops.attempt.succeeded': 'Succeeded',
  'ops.attempt.failed': 'Failed',
  'ops.attempt.interrupted': 'Interrupted (no result recorded)',
  'ops.obs.interruption': 'Interruption facts',
  'ops.obs.interruption_report': 'Interruption root cause',
  'ops.obs.interruption_error': 'Root-cause analysis failed',
  'ops.observations': 'Evidence and observations',
  'ops.evidence': 'Evidence',
  'ops.action': 'Action',
  'ops.exit': 'Exit code',
  'ops.resource': 'Resource',
  'ops.check': 'Check',
  'ops.opened': 'First seen',
  'ops.updated': 'Updated',
  'ops.recoveredAt': 'Recovered at',
  'ops.lastObservation': 'Latest observation',
  'ops.humanNote': 'Human involvement',
  'ops.approve': 'Approve action',
  'ops.decline': 'Decline action',
  'ops.close': 'Close event',
  'ops.requestFix': 'File fix requirement',
  'ops.approveConfirm':
    'The coordinator will execute the registered action; the page will not run it directly. Approve?',
  'ops.declineConfirm': 'The event stays unresolved and no action runs. Decline?',
  'ops.closeConfirm':
    'Closing keeps the evidence and ends the event; it does not undo actions already taken. Close?',
  'ops.done': 'Accepted; waiting for the coordinator',
  'ops.fixCreated': 'Linked fix requirement {req}',
  'ops.fixPending': 'Fix requirement in progress',
  'ops.monitor': 'Active monitoring',
  'ops.monitor.idle': 'Awaiting first scan',
  'ops.monitor.never': 'Not scanned yet',
  'ops.monitor.last': 'Last scan {time}',
  'ops.monitor.disabled': 'Active monitoring is off; only registered checks open events.',
  'ops.monitor.disabledHint':
    'Configure ops.monitor checks and thresholds in the profile to show host metrics, last scan and heartbeat here.',
  'ops.monitor.cpuLabel': 'CPU',
  'ops.monitor.memoryLabel': 'Memory',
  'ops.monitor.loadLabel': 'Load',
  'ops.monitor.issuesLabel': 'Findings',
  'ops.monitor.healthy': 'Healthy',
  'ops.monitor.degraded': 'Degraded',
  'ops.monitor.critical': 'Critical',
  'ops.monitor.error': 'Scan failed',
  'ops.monitor.incomplete': 'Collection incomplete',
  'ops.monitor.stale': 'Scan stale',
  'ops.monitor.cpu': 'CPU {value}%',
  'ops.monitor.memory': 'Memory {value}%',
  'ops.monitor.load': 'Load {value}',
  'ops.monitor.issues': 'Issues {count}',
  'ops.monitor.sources':
    'Processes {processes} · Latency {latency} · Logs {logs} · Alerts {alerts} · Checks {checks}',
  'ops.monitor.providers': 'Providers {ids}',
  'ops.monitor.heartbeat': 'Heartbeat {state}',
  'ops.monitor.heartbeatOk': 'sent {time}',
  'ops.monitor.heartbeatFail': 'failed',
  'ops.monitor.heartbeatNever': 'off',
  'ops.monitor.heartbeatPending': 'waiting',
  'ops.alert': 'External alerts',
  'ops.alert.on': 'configured',
  'ops.alert.off': 'not configured',
  'ops.obs.monitor': 'Active monitoring',
  'ops.obs.alert': 'Alert sent',
  'ops.obs.alert_error': 'Alert failed',
  'reliability.title': 'Metrics',
  'reliability.dev.title': 'Development',
  'reliability.dispatch.title': 'Dispatch and retries',
  'reliability.dispatch.empty': 'No dispatch records in this window',
  'reliability.dispatch.notCollected': 'Not collected',
  'reliability.dispatch.total': 'Dispatch requests',
  'reliability.dispatch.autoAdvance': 'Auto advance',
  'reliability.dispatch.autoRetry': 'Auto retry',
  'reliability.dispatch.failed': 'Failed requests',
  'reliability.dispatch.resumed': 'Explicit resumes',
  'reliability.dispatch.wait': 'Dispatch wait',
  'reliability.dispatch.earlyRequeue': 'Early requeue',
  'reliability.dispatch.duplicate': 'Duplicate dispatch',
  'reliability.dispatch.retryExhausted': 'Retries exhausted',
  'reliability.scenario.total': 'Required scenarios',
  'reliability.scenario.passed': 'Scenarios passed',
  'reliability.scenario.executed': 'Scenarios with commands',
  'reliability.scenario.attempts': 'Verification attempts',
  'reliability.scenario.counterexample': 'Counterexample detected',
  'reliability.delivery.title': 'Delivery and release',
  'reliability.delivery.accepted': 'Accepted requirements',
  'reliability.delivery.delivered': 'Installable deliveries',
  'reliability.delivery.rate': 'Installable delivery rate',
  'reliability.delivery.duration': 'Accepted to available',
  'reliability.delivery.pending': 'Pending delivery',
  'reliability.delivery.noSample': 'No sample',
  'reliability.delivery.release': 'Formal development release',
  'reliability.delivery.source': 'Sample sources',
  'reliability.delivery.sourceUnmarked': 'Unmarked (samples carry no real/drill flag)',
  'reliability.delivery.releasePending': 'Not connected',
  'reliability.compare.title': 'Quality and architecture comparison',
  'reliability.compare.current': 'Current snapshot',
  'reliability.compare.baseline': 'Baseline snapshot',
  'reliability.compare.metric': 'Metric',
  'reliability.compare.delta': 'Delta',
  'reliability.compare.commit': 'Commit',
  'reliability.compare.generatedAt': 'Generated at',
  'reliability.compare.missing': 'Not collected',
  'reliability.compare.incomparable': 'Incomparable definition',
  'reliability.compare.incomparableHint':
    'Snapshot formats, coverage scopes or environments differ or lack comparison evidence. See the original values.',
  'reliability.compare.sameSnapshot': 'Current and baseline are the same snapshot',
  'reliability.compare.needTwo': 'At least two snapshots are required for comparison',
  'reliability.compare.gates': 'Gate pass rate',
  'reliability.compare.gatesFail': 'Failed gates',
  'reliability.compare.testsPassed': 'Tests passed',
  'reliability.compare.testsFailed': 'Tests failed',
  'reliability.compare.testsSkipped': 'Tests skipped',
  'reliability.compare.lines': 'Line coverage',
  'reliability.compare.functions': 'Function coverage',
  'reliability.compare.branches': 'Branch coverage',
  'reliability.compare.mutation': 'Mutation score',
  'reliability.compare.gateDuration': 'Gate duration',
  'reliability.compare.testDuration': 'Test duration',
  'reliability.compare.assertions': 'Assertion budget',
  'reliability.compare.tokensOverLimit': 'Files over token limit',
  'reliability.compare.modules': 'Modules',
  'reliability.compare.localEdges': 'Local dependency edges',
  'reliability.compare.crossLayerRatio': 'Cross-layer edge share',
  'reliability.dev.metric': 'Metric',
  'reliability.dev.current': 'Current',
  'reliability.dev.baseline': 'Baseline',
  'reliability.dev.delta': 'Delta',
  'reliability.dev.samples': 'Samples',
  'reliability.dev.state': 'State',
  'reliability.dev.noBaseline': 'No baseline',
  'reliability.dev.windowAll': 'All history',
  'reliability.dev.window': 'Window {from} → {to}; baseline {base}',
  'reliability.dev.startup': 'Start rate after admission',
  'reliability.dev.startupWait': 'Start wait',
  'reliability.dev.commit': 'Controlled commit rate',
  'reliability.dev.cycle': 'Development cycle',
  'reliability.dev.firstPass': 'First-pass verification rate',
  'reliability.dev.manualRate': 'Human intervention rate',
  'reliability.dev.manualMinutes': 'Human minutes',
  'reliability.dev.state.measured': 'Measured',
  'reliability.dev.state.no-sample': 'No sample',
  'reliability.dev.state.not-run': 'Not run',
  'reliability.dev.state.stale': 'Stale',
  'reliability.dev.state.incomparable': 'Incomparable definition',
  'reliability.dev.failures': 'Failure stages (current / baseline)',
  'reliability.dev.failuresEmpty': 'No failure rounds in this window',
  'reliability.dev.empty':
    'No development facts in this window; admission, binding, candidate, commit and verification records are required.',
  'product.title': 'Product requirement library',
  'product.subtitle':
    'Current project library entries: goals, confirmed decisions and metric definitions',
  'product.loading': 'Loading requirement library…',
  'product.error': 'Failed to read requirement library',
  'product.retry': 'Retry',
  'product.empty':
    'The library is empty. Migrate project documents or rebuild the library from the workbench.',
  'product.warnings': 'Scan warnings',
  'product.status.confirmed': 'Confirmed',
  'product.status.draft': 'Draft',
  'product.status.superseded': 'Superseded',
  'product.topics': 'Topics',
  'product.always': 'Always injected',
  'product.ref': 'Referenced document',
  'product.source': 'Source',
  'product.updatedAt': 'Updated',
  'product.bytes': 'bytes',
  'product.search': 'Search entry titles or summaries',
  'product.searchLabel': 'Search the requirement library',
  'product.filter.domain': 'Domain',
  'product.filter.type': 'Type',
  'product.suggestions': 'Merge suggestions',
  'product.filter.status': 'Status',
  'product.filter.current': 'Current entries',
  'product.filter.all': 'All entries',
  'product.filter.topicAll': 'All topics',
  'product.topicsTitle': 'Topics',
  'product.topicSelector': 'Theme',
  'product.subtopicSelector': 'Subtopic',
  'product.subtopicsAll': 'All subtopics',
  'product.unclassified': 'Unclassified',
  'product.topicOption': '{name} ({count})',
  'product.rawTopics': 'Original tags',
  'product.kind.goal': 'Goal',
  'product.kind.rule': 'Behavior rule',
  'product.kind.constraint': 'Constraint',
  'product.kind.decision': 'Decision',
  'product.kind.glossary': 'Glossary',
  'product.kind.data': 'Data requirement',
  'product.kind.metric': 'Metric definition',
  'product.count': '{count} entries',
  'product.noMatch': 'No entry matches the current filters',
  'product.clear': 'Clear filters',
  'product.noTopic': 'No topic',
  'product.detail': 'Library entry',
  'product.open': 'View details ↗',
  'product.dblclick': 'Double-click for details',
  'product.body.loading': 'Reading full text…',
  'product.body.error': 'Failed to read full text',
  'product.body.ref': 'Full text comes from the referenced document',
  'product.body.truncated': 'Text truncated',
  ...proposalEn,
  'product.rebuild.start': 'Rebuild library',
  'product.rebuild.starting': 'Starting rebuild…',
  'product.rebuild.progress': 'Rebuilding: {stage} · batch {done}/{total} · materials {materials}',
  'product.rebuild.done':
    'Rebuilt {published} draft(s); conflicts {conflicts}, unresolved {unresolved}',
  'product.rebuild.failed': 'Rebuild failed',
  'product.rebuild.cancelled': 'Rebuild cancelled',
  'product.rebuild.cancel': 'Cancel rebuild',
  'product.rebuild.stage.archive': 'Archive previous library',
  'product.rebuild.stage.collect': 'collect',
  'product.rebuild.stage.synthesize': 'synthesize',
  'product.rebuild.stage.review': 'review',
  'product.rebuild.stage.publish': 'publish',
  'product.rebuild.current': 'Batch {index}/{total} · materials {materials}',
  'product.rebuild.process': 'Agent progress',
  'product.rebuild.process.empty': 'Waiting for batch 1 to finish…',
  'product.rebuild.batch':
    'Batch {index} · materials {materials} · candidates {candidates} · {seconds}s',
  'product.rebuild.batch.failed': 'Batch {index} failed: {error}',
  'product.rebuild.confirm': 'Confirm run drafts',
  'product.rebuild.confirming': 'Confirming…',
  'product.rebuild.confirmed': 'Confirmed {count} (skipped {skipped})',
  'product.rebuild.confirmError': 'Confirm failed',
  'reliability.loading': 'Reading reliability data…',
  'reliability.error': 'Failed to read reliability data',
  'reliability.retry': 'Retry',
  'reliability.window.label': 'Time window',
  'reliability.window.7d': '7 days',
  'reliability.window.30d': '30 days',
  'reliability.window.90d': '90 days',
  'reliability.window.all': 'All',
  'reliability.window.range': 'Window {from} to {to}',
  'reliability.window.allRange': 'All records through {to}',
  'reliability.snapshot.fresh': 'Fresh snapshot',
  'reliability.snapshot.stale': 'Stale snapshot',
  'reliability.snapshot.missing': 'Not collected',
  'reliability.snapshot.invalid': 'Snapshot unavailable',
  'reliability.snapshot.meta': '{branch}@{commit} · snapshot {time}',
  'reliability.snapshot.behind': '{count} commits behind HEAD',
  'reliability.snapshot.dirty': 'Includes uncommitted changes',
  'reliability.snapshot.missingHint':
    'Run just reliability-report to generate a quality snapshot; gates and coverage show as not collected until then.',
  'reliability.snapshot.invalidHint':
    'The snapshot is corrupt or malformed; fix and regenerate it. Partial data is not rendered.',
  'reliability.snapshot.path': 'Snapshot path',
  'reliability.warnings': 'Warnings',
  'reliability.kpi.gates': 'Gates passed',
  'reliability.kpi.tests': 'Tests passed',
  'reliability.kpi.lines': 'Line coverage',
  'reliability.kpi.mutation': 'Mutation score',
  'reliability.kpi.verification': 'Verification pass',
  'reliability.kpi.deployment': 'Deployment checks',
  'reliability.value.none': '— (no samples)',
  'reliability.value.notRun': 'Not run',
  'reliability.value.notCollected': 'Not collected',
  'reliability.value.unavailable': 'Unavailable',
  'reliability.sample': 'n={count}',
  'reliability.smallSample': 'Fewer than 5 samples; trend is indicative only',
  'reliability.tests.summary':
    '{passed} passed · {failed} failed · {skipped} skipped · {files} files',
  'reliability.gates.title': 'Quality gates',
  'reliability.gates.summary':
    'Passed {pass} · failed {fail} · skipped {skipped} · not run {notRun}',
  'reliability.gates.empty': 'No gates recorded.',
  'reliability.gates.status': 'Status',
  'reliability.gates.gate': 'Gate',
  'reliability.gates.measured': 'Measured',
  'reliability.gates.threshold': 'Threshold',
  'reliability.gates.duration': 'Duration',
  'reliability.gates.at': 'Last run',
  'reliability.gates.details': 'Details',
  'reliability.gates.command': 'Command',
  'reliability.gates.evidence': 'Evidence path',
  'reliability.gates.staleTag': 'Stale',
  'reliability.status.pass': 'Pass',
  'reliability.status.fail': 'Fail',
  'reliability.status.skipped': 'Skipped',
  'reliability.status.not_run': 'Not run',
  'reliability.unit.errors': 'errors',
  'reliability.unit.warnings': 'warnings',
  'reliability.unit.files': 'files',
  'reliability.coverage.title': 'Coverage',
  'reliability.coverage.lines': 'Lines',
  'reliability.coverage.statements': 'Statements',
  'reliability.coverage.functions': 'Functions',
  'reliability.coverage.branches': 'Branches',
  'reliability.coverage.threshold': 'Threshold {value}%',
  'reliability.coverage.key': 'Key files {passed}/{total} passing',
  'reliability.coverage.keyTitle': 'Key file coverage',
  'reliability.coverage.expand': 'Expand key file details',
  'reliability.coverage.notCollected': 'Coverage was not collected.',
  'reliability.coverage.file': 'File',
  'reliability.coverage.recorded': 'Recorded',
  'reliability.coverage.absent': 'Missing record',
  'reliability.coverage.perFilePass': 'Per-file thresholds {passed}/{total} passing',
  'reliability.coverage.perFileFailures': '{count} file(s) below threshold',
  'reliability.coverage.perFileMissing': 'Per-file compliance was not collected (older snapshot).',
  'reliability.coverage.perFileLegacy':
    'This older snapshot only lists failing file names without metric detail.',
  'reliability.coverage.perFileLegacyGap': 'Metric gap not recorded',
  'reliability.coverage.perFileOmitted': '{count} more failing file(s) not shown.',
  'reliability.coverage.metric': 'Metric',
  'reliability.coverage.actual': 'Actual',
  'reliability.coverage.target': 'Target',
  'reliability.coverage.gap': 'Gap',
  'reliability.budget.title': 'Budgets and suppressions',
  'reliability.budget.assertions': 'Assertions {current}/{baseline}',
  'reliability.budget.tokens': 'Token over-limit files {over} · max {max}',
  'reliability.budget.suppressions': 'ESLint suppressions {count}',
  'reliability.runtime.title': 'Delivery reliability',
  'reliability.runtime.all': 'All records',
  'reliability.runtime.range': 'Record window {from} to {to}',
  'reliability.runtime.verification': 'Independent verification (per attempt)',
  'reliability.runtime.firstPass': 'First verification (requirement first try)',
  'reliability.runtime.businessReview': 'Business review',
  'reliability.runtime.deployment': 'Deployment checks',
  'reliability.runtime.failureRounds': 'Failure rounds',
  'reliability.runtime.perRequirement': '{value} per requirement',
  'reliability.runtime.stages': 'Failure stages',
  'reliability.runtime.tasks': 'Task status (current)',
  'reliability.runtime.tasksSummary':
    'Delivered {delivered}/{total} · failed {failed} · blocked {blocked} · awaiting decision {awaitingUser} · running {running}',
  'reliability.runtime.tasksNote':
    'Task runs show current status only; they cannot replay historical trends.',
  'reliability.runtime.ops': 'Ops recovery',
  'reliability.runtime.opsSummary': 'Recovered {recovered}/{closed} · unresolved {unresolved}',
  'reliability.runtime.mttr': 'Median MTTR',
  'reliability.runtime.mttrMissing': '— (no recovery samples)',
  'reliability.runtime.candidateBuilds': 'Candidate builds',
  'reliability.runtime.deploymentFailures': 'Failed deployment checks',
  'reliability.runtime.deploymentIntents': 'Deployment channel (intents)',
  'reliability.runtime.deploymentIntentsNote':
    'Verified {verified} · failed {failed} · rolled back {rolledBack} · pending {pending}',
  'reliability.runtime.noDeploymentFailures': 'No failed deployment checks in this window.',
  'reliability.runtime.noSamples': 'No delivery reliability records in this window.',
  'reliability.runtime.ratesNote':
    'Verification rates count every attempt; first verification counts one first attempt per requirement.',
  'reliability.trend.title': 'Last 8 weeks',
  'reliability.trend.summary':
    'In 8 weeks: verification passed {pass}, blocked {block}, failure rounds {rounds}, deployments verified {verified}, failed {failed}.',
  'reliability.trend.week': 'Week',
  'reliability.trend.verificationPass': 'Verification pass',
  'reliability.trend.verificationBlock': 'Verification block',
  'reliability.trend.failureRounds': 'Failure rounds',
  'reliability.trend.deploymentsVerified': 'Deployments verified',
  'reliability.trend.deploymentsFailed': 'Deployments failed',
  'reliability.trend.table': 'Expand data table',
  'reliability.trend.noSamples':
    'No verification, failure-round, or deployment records in 8 weeks.',
  'reliability.events.title': 'Recent reliability events',
  'reliability.events.empty': 'No blocking or failed events in this window.',
  'reliability.events.open': 'Open requirement {reqId}',
  'reliability.events.verification': 'Independent verification blocked',
  'reliability.events.deployment': 'Deployment check failed',
  'reliability.events.ops': 'Ops event',
  'reliability.events.unknownReq': 'No linked requirement',
  'reliability.stage.planning': 'Planning',
  'reliability.stage.implementation_review': 'Implementation review',
  'reliability.stage.formal_test': 'Formal test',
  'reliability.stage.interrupted': 'Interrupted',
  'reliability.stage.verification': 'Verification',
  'reliability.stage.business_review': 'Business review',
  'reliability.stage.user_acceptance': 'User acceptance',
  'reliability.duration.seconds': '{value}s',
  'reliability.duration.minutes': '{value} min',
  'reliability.duration.hours': '{value} h',
  'reliability.checkedAt': 'Checked {time}',
  'reliability.measurement.meta': 'Measurement {branch}@{commit} · {time}',
  'reliability.measurement.current': 'No quality snapshot bound · metrics through {time}',
  'reliability.measurement.note':
    'Gates, delivery metrics, trend and events all stop at the measurement point; current task state is excluded.',
  'reliability.history.samples': 'Metric history',
  'reliability.history.samplesMeta': 'Showing {count} (limit {limit})',
  'reliability.history.samplesNote':
    'Each row records its measurement point; a sample is appended when metrics change, and idle periods keep one heartbeat every 6 hours. History is append-only.',
  'reliability.history.emptySamples':
    'No metric samples yet; the coordinator records them when metrics change.',
  'reliability.history.snapshots': 'Snapshot history',
  'reliability.history.snapshotsMeta': 'Showing {count} (limit {limit})',
  'reliability.history.emptySnapshots':
    'No snapshot history yet; each generated snapshot is appended.',
  'reliability.history.time': 'Time',
  'reliability.history.measurement': 'Measurement',
  'reliability.history.unresolvedOps': 'Unresolved ops',
  'reliability.history.commit': 'Commit',
  'reliability.history.gates': 'Gates',
  'reliability.history.tests': 'Tests',
  'reliability.history.mutation': 'Mutation',
  'reliability.footnote':
    'Not collected or not run is never a pass; fewer than 5 samples is marked as a small sample; times use the local time zone.',
  'reliability.tabs.label': 'Metrics views',
  'reliability.tab.overview': 'Overview',
  'reliability.tab.tests': 'Tests',
  'reliability.tests.title': 'Test verification',
  'reliability.tests.window': 'Development and drills · {key} · through {time}',
  'reliability.tests.noSamples': 'No verification attempts in this window.',
  'reliability.tests.attempts': 'Verification attempts',
  'reliability.tests.passed': 'Passed attempts',
  'reliability.tests.blocked': 'Blocked attempts',
  'reliability.tests.requirements': 'Requirements',
  'reliability.tests.attemptsPerRequirement': 'Attempts per requirement',
  'reliability.tests.distinctCandidates': 'Distinct candidate SHAs',
  'reliability.tests.repeatedAttempts': 'Repeated attempts on one candidate',
  'reliability.tests.attemptPass': 'Attempt pass rate',
  'reliability.tests.firstAttempt': 'First verification pass rate',
  'reliability.tests.repairSuccess': 'Repair success after a block',
  'reliability.tests.failureKinds': 'Block reasons',
  'reliability.tests.footnote':
    'Counted from requirement_verification_attempts: the window only selects which requirement versions (reqId+requirementVersion) enter the cohort; first-attempt and first-candidate outcomes come from the earliest event over the full lifecycle, so a later-window retry success is not counted as a first success. Retrying one candidate SHA does not add a candidate; first-candidate delivery is deduplicated per requirement version and uncommitted work counts as not delivered.',
  'reliability.tests.kind.undetermined': 'Undetermined',
  'reliability.tests.kind.test_error': 'Test error',
  'reliability.tests.kind.implementation_defect': 'Implementation defect',
  'reliability.tests.kind.insufficient_evidence': 'Insufficient evidence',
  'reliability.tests.kind.unspecified': 'Unspecified',
  'wb.stopHelp':
    'A stop request dismisses pending requests; it does not prove the task has stopped.',
}
export function initDictionaries() {
  Object.assign(zh, workbenchZh, metricsEvidenceZh)
  Object.assign(en, workbenchEn, metricsEvidenceEn)
}
export const REQUIREMENT_TONES: Record<string, string> = {
  draft: 'idle',
  analysis_failed: 'error',
  awaiting_clarification: 'warn',
  blocked: 'error',
  specified: 'info',
  developing: 'brand',
  awaiting_dev_session: 'warn',
  verifying: 'warn',
  committed: 'success',
  plan_proposed: 'brand',
  approved: 'brand',
  executing: 'brand',
  accepted: 'success',
  rejected: 'idle',
  cancelled: 'idle',
}
export const TASK_TONES: Record<string, string> = {
  delivered: 'success',
  pending: 'idle',
  running: 'warn',
  awaiting_input: 'warn',
  failed: 'error',
  blocked: 'error',
  awaiting_user: 'warn',
}
export const ISSUE_TONES: Record<string, string> = { blocking: 'error', attention: 'warn' }
export { CONVERSATION_STYLE as CONVERSATION_CSS } from './shared'
export function flowNodeDefinition(kind: string, eventType: string) {
  return {
    kind,
    target: 'chat',
    match(event: ChatFlowEvent) {
      if (event.type !== eventType) return null
      const data = event.data || {}
      const textId = firstText(data.eventId, data.reqId)
      const seqId = data.seq !== undefined && data.seq !== 0 ? data.seq : undefined
      const id = textId !== '' ? textId : (seqId ?? 'unidentified')
      return { id: String(id), role: 'start' }
    },
    start(_context: Record<string, unknown>, match: FlowMatch) {
      return match.event.data || {}
    },
    update(_context: Record<string, unknown>, match: FlowMatch) {
      return match.event.data || {}
    },
    buildViewNode(context: FlowContext) {
      if (!context.start) return null
      return {
        key: context.key,
        kind,
        id: context.id,
        target: 'chat',
        anchorSeq: context.start.event.seq,
        location: context.start.location,
        visibility: 'visible',
        groupTree: 'turn',
        data: context.state || {},
      }
    },
  }
}
export function conversationDetails(title: string, ...children: React.ReactNode[]) {
  return h('details', null, h('summary', null, title), ...children)
}
export function listItems(title: string, items: unknown, key: string) {
  if (!Array.isArray(items) || items.length === 0) return null
  return h(
    'section',
    { key },
    h('strong', null, title),
    h(
      'ul',
      null,
      items.map((item, index) => h('li', { key: index }, String(item))),
    ),
  )
}
export function IntakeNodeView(props: { t: Translator; node?: { data?: AnalysisView } }) {
  const data: AnalysisView = props.node?.data || {}
  const key =
    data.status === 'duplicate'
      ? 'node.intake.duplicate'
      : data.document?.outcome === 'revised'
        ? 'node.intake.revised'
        : 'node.intake.status'
  return conversationMessage('receipt', conversationBody(props.t(key)))
}
function analysisStatusMeta(t: Translator, data: AnalysisView) {
  return conversationMeta(
    [
      t(data.inputKind === 'problem' ? 'kind.problem' : 'kind.requirement'),
      hasText(data.reqId) ? t('node.intake.req', { reqId: data.reqId }) : '',
      data.analysisVersion !== undefined && data.analysisVersion !== 0
        ? t('node.analysis.version', {
            analysisVersion: String(data.analysisVersion),
            requirementVersion: data.requirementVersion ?? 0,
          })
        : '',
    ]
      .filter(Boolean)
      .join(' · '),
  )
}
function analysisPrototypeMeta(t: Translator, data: AnalysisView) {
  const keys: Record<string, string> = {
    pending: 'detail.prototypePending',
    executed: 'detail.prototypeExecuted',
    not_applicable: 'detail.prototypeNotApplicable',
  }
  const status = keys[String(data.prototype?.status)]
  if (!hasText(status)) return null
  return conversationMeta([t('node.analysis.prototype'), t(status)].join(' · '))
}
export function AnalysisNodeView(props: { t: Translator; node?: { data?: AnalysisView } }) {
  const t = props.t
  const data: AnalysisView = props.node?.data || {}
  const problem = data.inputKind === 'problem' ? data.problem : null
  return conversationMessage(
    'analysis',
    h('strong', { className: 'flb-conversation-author' }, 'ForgeLoop'),
    conversationBody(t(problem ? 'node.analysis.problemIntro' : 'node.analysis.title')),
    conversationBody(firstText(problem?.phenomenon, data.goal)),
    conversationBody(firstText(problem?.fixCriteria)),
    conversationDetails(
      t('node.analysis.details'),
      analysisStatusMeta(t, data),
      analysisPrototypeMeta(t, data),
      listItems(t('node.analysis.scopeList'), data.scope, 'scope'),
      listItems(t('node.analysis.scenarios'), data.scenarios, 'scenarios'),
      listItems(t('node.analysis.rules'), data.businessRules, 'business-rules'),
      listItems(t('node.analysis.exceptions'), data.exceptions, 'exceptions'),
      listItems(t('node.analysis.nonGoals'), data.nonGoals, 'non-goals'),
      listItems(t('node.analysis.acceptance'), data.acceptanceCriteria, 'acceptance'),
      listItems(t('node.analysis.clarifications'), data.clarifications, 'clarifications'),
      hasText(data.model) || hasText(data.promptVersion)
        ? conversationMeta(
            t('node.analysis.meta', {
              model: hasText(data.model) ? data.model : '—',
              promptVersion: hasText(data.promptVersion) ? data.promptVersion : '—',
            }),
          )
        : null,
    ),
  )
}
export function ErrorNodeView(props: {
  t: Translator
  node?: { data?: { kind?: string; message?: string; reqId?: string } }
}) {
  const t = props.t
  const data = props.node?.data || {}
  const title =
    data.kind === 'analysis'
      ? 'node.error.analysisTitle'
      : data.kind === 'review'
        ? 'node.error.reviewTitle'
        : 'node.error.title'
  return conversationMessage(
    'error',
    conversationBody(t(title)),
    conversationBody(firstText(data.message)),
    hasText(data.reqId)
      ? conversationDetails(
          t('node.error.details'),
          conversationMeta(t('node.error.req', { reqId: data.reqId })),
        )
      : null,
  )
}
export function ClarificationNodeView(props: {
  t: Translator
  node?: { data?: { questions?: readonly QuestionView[]; reqId?: string } }
}) {
  const data = props.node?.data || {}
  const t = props.t
  return conversationMessage(
    'receipt',
    conversationDetails(
      t('node.clarification.title'),
      listItems(t('node.clarification.questions'), data.questions, 'questions'),
      hasText(data.reqId) ? conversationMeta(t('node.intake.req', { reqId: data.reqId })) : null,
    ),
  )
}
export function AnswerNodeView(props: { t: Translator }) {
  return conversationMessage('receipt', conversationBody(props.t('node.answer.title')))
}
type PlanNodeData = {
  technicalSolution?: { summary?: string; approach?: string; risks?: readonly string[] }
  tasks?: readonly TaskView[]
  reqId?: string
  planVersion?: number
  requirementVersion?: number
}
function planVersionMeta(t: Translator, data: PlanNodeData) {
  return conversationMeta(
    [
      hasText(data.reqId) ? t('node.intake.req', { reqId: data.reqId }) : '',
      t('node.plan.version', {
        planVersion: data.planVersion ?? 0,
        requirementVersion: data.requirementVersion ?? 0,
      }),
    ]
      .filter(Boolean)
      .join(' · '),
  )
}
function planTaskItems(t: Translator, tasks: readonly TaskView[]) {
  if (!tasks.length) return null
  return h(
    'ol',
    null,
    tasks.map((task: TaskView, index: number) =>
      h(
        'li',
        { key: index },
        `${task.taskId} · ${task.goal}`,
        task.verification != null ? ` · ${t('node.plan.verification')}` : '',
        Array.isArray(task.files) && task.files.length
          ? conversationMeta(`${t('node.plan.files')} · ${task.files.join(', ')}`)
          : null,
        Array.isArray(task.dependsOn) && task.dependsOn.length
          ? conversationMeta(`${t('node.plan.depends')} · ${task.dependsOn.join(', ')}`)
          : null,
      ),
    ),
  )
}
function planReviewMeta(t: Translator, review: PlanReviewView | undefined) {
  if (!review) return null
  return conversationMeta(
    [t('node.plan.review'), t(`detail.verdict.${String(review.verdict)}`), review.summary]
      .filter(Boolean)
      .join(' · '),
  )
}
function planVerificationMeta(
  t: Translator,
  detail: DetailView | null,
  verification: VerificationView | undefined,
) {
  if (!detail) return null
  if (!verification) return conversationMeta(t('node.plan.verificationMissing'))
  return conversationMeta(
    [
      t('node.plan.verificationState'),
      t(`detail.verdict.${String(verification.verdict)}`),
      t(verification.fresh === true ? 'detail.verificationFresh' : 'detail.verificationStale'),
      verification.summary,
    ]
      .filter(Boolean)
      .join(' · '),
  )
}
function planVerificationScenarios(t: Translator, verification: VerificationView | undefined) {
  return listItems(
    t('detail.scenarios'),
    Array.isArray(verification?.scenarios)
      ? verification.scenarios.map(
          (scenario: ScenarioView) => `${String(scenario.scenario)}（${String(scenario.status)}）`,
        )
      : null,
    'verification-scenarios',
  )
}
function planCandidateMeta(t: Translator, detail: DetailView | null) {
  const sha256 = detail?.candidate?.sha256
  return hasText(sha256) ? conversationMeta(`${t('node.plan.candidate')} · ${sha256}`) : null
}
function usePlanDetail(t: Translator, sessionId: string | undefined, data: PlanNodeData) {
  const [detail, setDetail] = ReactRuntime.useState<DetailView | null>(null)
  const [busy, setBusy] = ReactRuntime.useState(false)
  const [message, setMessage] = ReactRuntime.useState('')
  const readDetail = ReactRuntime.useCallback(
    async (signal?: AbortSignal) => {
      try {
        const reader = createReader(t, sessionId)
        const value = await reader.detail({ reqId: data.reqId }, signal)
        if (signal === undefined || !signal.aborted) setDetail(value)
      } catch (error) {
        if (signal === undefined || !signal.aborted) setMessage(messageOf(error))
      }
    },
    [data.reqId, sessionId, t],
  )
  ReactRuntime.useEffect(() => {
    if (!hasText(data.reqId) || !hasText(sessionId)) return undefined
    const controller = new AbortController()
    void readDetail(controller.signal)
    return () => {
      controller.abort()
    }
  }, [data.reqId, sessionId, readDetail])
  const running = detail?.status === 'executing' || detail?.status === 'approved'
  ReactRuntime.useEffect(() => {
    if (!running) return undefined
    const controller = new AbortController()
    const timer = setInterval(() => readDetail(controller.signal), 3000)
    return () => {
      controller.abort()
      clearInterval(timer)
    }
  }, [running, readDetail])
  const stop = async () => {
    if (busy) return
    setBusy(true)
    setMessage('')
    try {
      const reader = createReader(t, sessionId)
      await reader.read('stop', {
        reqId: data.reqId,
        planVersion: data.planVersion,
        reason: '从业务对话请求停止',
      })
      setMessage(t('node.plan.stopped'))
      await readDetail()
    } catch (error) {
      setMessage(messageOf(error))
    } finally {
      setBusy(false)
    }
  }
  return { detail, busy, message, stop }
}
function planDetailParts(detail: DetailView | null) {
  return {
    accepted: detail?.status === 'accepted',
    approval: detail?.approval,
    review: detail?.planReview,
    verification: detail?.verification,
  }
}
function planStopButton(props: {
  t: Translator
  busy: boolean
  visible: boolean
  onStop: () => Promise<void>
}) {
  if (!props.visible) return null
  return h(
    'button',
    {
      type: 'button',
      className: 'flb-conversation-action',
      disabled: props.busy,
      onClick: props.onStop,
    },
    props.busy ? props.t('node.plan.busy') : props.t('node.plan.stop'),
  )
}
function planConversationBody(props: {
  t: Translator
  data: PlanNodeData
  detail: DetailView | null
  busy: boolean
  message: string
  stop: () => Promise<void>
}) {
  const { t, data, detail, busy, message, stop } = props
  const solution = data.technicalSolution
  const tasks = data.tasks ?? []
  const { accepted, approval, review, verification } = planDetailParts(detail)
  return conversationMessage(
    'plan',
    conversationBody(
      t(tasks.length ? 'node.plan.summary' : 'node.plan.title', { count: tasks.length }),
    ),
    conversationBody(firstText(solution?.summary)),
    conversationDetails(
      t('node.plan.details'),
      planVersionMeta(t, data),
      listItems(t('node.plan.approach'), solution?.approach, 'approach'),
      listItems(t('node.plan.risks'), solution?.risks, 'risks'),
      planTaskItems(t, tasks),
      planReviewMeta(t, review),
      listItems(t('detail.blocking'), review?.blocking, 'review-blocking'),
      planVerificationMeta(t, detail, verification),
      listItems(t('detail.blocking'), verification?.blocking, 'verification-blocking'),
      planVerificationScenarios(t, verification),
      planCandidateMeta(t, detail),
    ),
    planStopButton({
      t,
      busy,
      visible: Boolean(approval) && !accepted,
      onStop: stop,
    }),
    message ? h('p', { className: 'flb-conversation-meta', role: 'status' }, message) : null,
  )
}
export function PlanNodeView(props: {
  t: Translator
  sessionId?: string
  node?: { data?: PlanNodeData }
}) {
  const t = props.t
  const data = props.node?.data || {}
  const { detail, busy, message, stop } = usePlanDetail(t, props.sessionId, data)
  return planConversationBody({ t, data, detail, busy, message, stop })
}
export const FLOW_NODES = [
  {
    definition: flowNodeDefinition('forgeloop-intake', 'plugin:forgeloop/intake'),
    key: 'forgeloop-intake',
    component: IntakeNodeView,
  },
  {
    definition: flowNodeDefinition('forgeloop-analysis', 'plugin:forgeloop/analysis'),
    key: 'forgeloop-analysis',
    component: AnalysisNodeView,
  },
  {
    definition: flowNodeDefinition('forgeloop-error', 'plugin:forgeloop/error'),
    key: 'forgeloop-error',
    component: ErrorNodeView,
  },
  {
    definition: flowNodeDefinition(
      'forgeloop-clarification',
      'plugin:forgeloop/clarification-request',
    ),
    key: 'forgeloop-clarification',
    component: ClarificationNodeView,
  },
  {
    definition: flowNodeDefinition('forgeloop-answer', 'plugin:forgeloop/clarification-answer'),
    key: 'forgeloop-answer',
    component: AnswerNodeView,
  },
  {
    definition: flowNodeDefinition('forgeloop-plan', 'plugin:forgeloop/plan'),
    key: 'forgeloop-plan',
    component: PlanNodeView,
  },
  {
    definition: flowNodeDefinition('forgeloop-stage', 'plugin:forgeloop/stage'),
    key: 'forgeloop-stage',
    component: StageNodeView,
  },
  {
    definition: flowNodeDefinition('forgeloop-dialogue', 'plugin:forgeloop/dialogue'),
    key: 'forgeloop-dialogue',
    component: DialogueNodeView,
  },
]
export function statusLabel(t: Translator, status: string) {
  const key = `status.${status}`
  const label = t(key)
  return label === key ? status || '—' : label
}
/** 评审与验证是批/验收的硬门禁；没有结论时显示“未评审/未验证”，不冒充通过。 */
export function planReviewChip(t: Translator, review: PlanReviewView | null | undefined) {
  if (!review) return h(Chip, { tone: 'warn' }, t('requirement.planReviewMissing'))
  return h(
    Chip,
    { tone: review.verdict === 'pass' ? 'success' : 'error' },
    t(review.verdict === 'pass' ? 'requirement.planReviewPassed' : 'requirement.planReviewBlocked'),
  )
}
export function verificationChip(t: Translator, verification: VerificationView | null | undefined) {
  if (!verification) return h(Chip, { tone: 'warn' }, t('requirement.verificationMissing'))
  if (verification.verdict !== 'pass') {
    return h(Chip, { tone: 'error' }, t('requirement.verificationBlocked'))
  }
  const fresh = verification.fresh === true
  return h(
    Chip,
    { tone: fresh ? 'success' : 'warn' },
    t(fresh ? 'requirement.verificationPassed' : 'requirement.verificationStale'),
  )
}
/** 页脚运行身份：版本、启动时间、客户端摘要；与源码不一致时明确告警。 */
export function BuildStamp(props: { t: Translator; build?: BuildStampView | null | undefined }) {
  const t = props.t
  const build = props.build
  if (!build || !build.version) {
    return h('span', { className: 'flb-build' }, t('build.missing'))
  }
  const parts = [t('build.version', { version: build.version })]
  if (hasText(build.startedAt))
    parts.push(t('build.started', { time: formatMoment(build.startedAt) }))
  if (hasText(build.clientSha256))
    parts.push(t('build.client', { sha: shortSha(build.clientSha256) }))
  return h(
    'span',
    { className: 'flb-build' },
    parts.join(' · '),
    build.sourceMatches === 'match'
      ? h(Chip, { tone: 'success' }, t('build.sourceMatch'))
      : build.sourceMatches === 'mismatch'
        ? h(
            Chip,
            { tone: 'warn' },
            hasText(build.sourceClientSha256)
              ? `${t('build.sourceMismatch')}（${t('build.sourceSha', {
                  sha: shortSha(build.sourceClientSha256),
                })}）`
              : t('build.sourceMismatch'),
          )
        : null,
  )
}
export function formatTime(value: string | number | Date): string {
  if (value === '') return '—'
  if (typeof value === 'number' && (value === 0 || Number.isNaN(value))) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleTimeString()
}
/**
 * 读取看板与需求详情：只走本插件注册的认证 Fetch 路由。
 * 宿主连接层负责 Host/Origin 检查与浏览器凭据准入；页面不直接访问记录库。
 * 每次请求都带当前会话身份，服务端据此只读写该会话所属的 DSH 工作区。
 */
export function createReader(t: Translator, sessionId: string | undefined): Reader {
  function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
  }
  function isDetailView(value: unknown): value is DetailView {
    return isRecord(value)
  }
  function isExecutionDataView(value: unknown): value is ExecutionDataView {
    return isRecord(value)
  }
  function isDetailDataView(value: unknown): value is DetailDataView {
    return isRecord(value)
  }
  function isSessionDataView(value: unknown): value is SessionDataView {
    return isRecord(value)
  }
  function isBoardView(value: unknown): value is BoardView {
    return isRecord(value)
  }
  function isQueueDataView(value: unknown): value is QueueDataView {
    return isRecord(value)
  }
  function isOpsDataView(value: unknown): value is OpsDataView {
    return isRecord(value)
  }
  function isOpsDetailDataView(value: unknown): value is OpsDetailDataView {
    return isRecord(value)
  }
  function isReliabilityReportView(
    value: unknown,
  ): value is ReliabilityContract.ReliabilityReportView {
    return isRecord(value) && isRecord(value['snapshot']) && isRecord(value['history'])
  }
  function isProductDataView(value: unknown): value is ProductDataView {
    return isRecord(value)
  }
  function isRebuildRunView(value: unknown): value is RebuildRunView {
    return isRecord(value)
  }
  function isMigrationPlanView(
    value: unknown,
  ): value is { readonly counts?: unknown; readonly entries?: unknown } {
    return isRecord(value)
  }
  function isLibraryEntryView(
    value: unknown,
  ): value is { readonly content?: unknown; readonly ref?: unknown } {
    return isRecord(value)
  }
  function parse<T>(
    value: unknown,
    guard: (candidate: unknown) => candidate is T,
    endpoint: string,
  ): T {
    if (!guard(value)) throw new Error(`${t('error.request')}：${endpoint}`)
    return value
  }
  async function readPayload(response: Response): Promise<unknown> {
    try {
      const payload: unknown = await response.json()
      return payload
    } catch {
      return null
    }
  }
  function envelopeFailure(envelope: Record<string, unknown> | null) {
    const body = envelope && isRecord(envelope['error']) ? envelope['error'] : null
    const message = body && typeof body['message'] === 'string' ? body['message'] : ''
    return { body, message }
  }
  function requestError(
    failure: { body: Record<string, unknown> | null; message: string },
    fallback: string,
  ) {
    const error: Error & { code?: unknown } = new Error(failure.message || fallback)
    error.code = failure.body ? failure.body['code'] : undefined
    return error
  }
  async function read(
    endpoint: string,
    body: Record<string, unknown> = {},
    signal?: AbortSignal,
  ): Promise<unknown> {
    const response = await fetch(BOARD_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ endpoint, ...(hasText(sessionId) ? { sessionId } : {}), ...body }),
      credentials: 'same-origin',
      ...(signal ? { signal } : {}),
    })
    const payload = await readPayload(response)
    const envelope = isRecord(payload) ? payload : null
    const failure = envelopeFailure(envelope)
    if (!response.ok) {
      throw requestError(failure, `${t('error.request')}（HTTP ${String(response.status)}）`)
    }
    if (!envelope || envelope['ok'] !== true) {
      throw requestError(failure, t('error.request'))
    }
    return envelope['value']
  }
  return {
    read,
    detail: async (body, signal) =>
      parse(await read('detail', body, signal), isDetailView, 'detail'),
    execution: async (body, signal) =>
      parse(await read('execution', body, signal), isExecutionDataView, 'execution'),
    task: async (body, signal) => parse(await read('task', body, signal), isDetailDataView, 'task'),
    session: async (body, signal) =>
      parse(await read('session', body, signal), isSessionDataView, 'session'),
    board: async (body, signal) => parse(await read('board', body, signal), isBoardView, 'board'),
    queue: async (body, signal) =>
      parse(await read('queue', body, signal), isQueueDataView, 'queue'),
    attention: async (body, signal) =>
      parse(await read('attention', body, signal), isQueueDataView, 'attention'),
    ops: async (body, signal) => parse(await read('ops', body, signal), isOpsDataView, 'ops'),
    opsDetail: async (body, signal) =>
      parse(await read('ops-detail', body, signal), isOpsDetailDataView, 'ops-detail'),
    reliability: async (body, signal) =>
      parse(await read('reliability', body, signal), isReliabilityReportView, 'reliability'),
    product: async (body, signal) =>
      parse(await read('product', body, signal), isProductDataView, 'product'),
    library: async (body, signal) =>
      parse(await read('library', body, signal), isProductDataView, 'library'),
    libraryEntry: async (body, signal) =>
      parse(await read('library-entry', body, signal), isLibraryEntryView, 'library-entry'),
    libraryRebuildStatus: async (body, signal) =>
      parse(
        await read('library-rebuild-status', body, signal),
        isRebuildRunView,
        'library-rebuild-status',
      ),
    libraryRebuildRun: async (body, signal) =>
      parse(
        await read('library-rebuild-run', body, signal),
        isRebuildRunView,
        'library-rebuild-run',
      ),
    libraryRebuildCancel: async (body, signal) =>
      parse(
        await read('library-rebuild-cancel', body, signal),
        isRebuildRunView,
        'library-rebuild-cancel',
      ),
    libraryRebuildConfirm: async (body, signal) =>
      parse(
        await read('library-rebuild-confirm', body, signal),
        isRecord,
        'library-rebuild-confirm',
      ),
    projectMigrationPlan: async (body, signal) =>
      parse(
        await read('project-migration-plan', body, signal),
        isMigrationPlanView,
        'project-migration-plan',
      ),
    projectMigrationRun: async (body, signal) =>
      parse(await read('project-migration-run', body, signal), isRecord, 'project-migration-run'),
    retry: async (body, signal) => read('retry', body, signal),
  }
}
/**
 * 界面显示的工作区名：优先 DSH 工作区标题（项目名），单项目模式回退到项目键。
 * 租户键 `ws-<id>` 只用于内部分离，不直接当项目名展示。
 */
export function boardProjectLabel(board: BoardView) {
  const title = board.workspace && board.workspace.title
  return typeof title === 'string' && title.trim() ? title : board.project
}
/**
 * 统一的动作请求体：卡片与工作台共用，避免两处入口漂移。
 */
export function actionRequest(
  t: Translator,
  requirement: RequirementView,
  endpoint: string,
  sessionId: string | undefined,
) {
  const body: Record<string, unknown> = { reqId: requirement.reqId, sessionId }
  if (endpoint === 'cancel') body['reason'] = t('action.cancelReason')
  if (endpoint === 'stop') body['reason'] = t('action.stopReason')
  if (endpoint === 'build') body['planVersion'] = requirement.planVersion
  return body
}
/** 动作成功后的提示 key；未知动作回退为取消文案。 */
export function actionSuccessKey(endpoint: string) {
  const keys: Record<string, string> = {
    advance: 'advanced',
    verify: 'verified',
    requeue: 'requeued',
    'retry-analysis': 'retryAnalysisQueued',
    build: 'built',
    stop: 'stopped',
    cancel: 'cancelled',
  }
  return firstText(keys[endpoint], 'cancelled')
}
export function shouldRenderSessionTail(
  preset: string | undefined,
  turn: unknown,
  latestTurn: unknown,
) {
  if (preset !== 'forgeloop') return false
  const turnNumber =
    typeof turn === 'number'
      ? turn
      : turn != null && typeof turn === 'object' && 'turn' in turn && typeof turn.turn === 'number'
        ? turn.turn
        : undefined
  if (typeof turnNumber !== 'number' || typeof latestTurn !== 'number') return true
  return turnNumber === latestTurn
}
export function latestReplyPrefix(
  detail: DetailView,
  requirement: { reqId: string; version?: number | undefined },
  question: string,
) {
  if (
    !/^req-[A-Za-z0-9-]+$/.test(requirement.reqId) ||
    detail.reqId !== requirement.reqId ||
    detail.status !== 'awaiting_clarification' ||
    detail.versions?.at(-1)?.version !== requirement.version ||
    detail.analysis?.requirementVersion !== requirement.version
  ) {
    return ''
  }
  const questions = detail.clarificationHistory?.questions ?? []
  const matches = questions.filter(
    (item) => item.reqId === requirement.reqId && item.status === 'open' && item.text === question,
  )
  if (matches.length !== 1 || !matches[0] || !/^Q\d+-\d+$/.test(matches[0].questionId)) return ''
  return `回答 ${requirement.reqId} [${matches[0].questionId}]：`
}
export function ConversationQuestion({
  t,
  question,
  requirement,
  read,
  inputActions,
  draftRev,
}: {
  t: Translator
  question: string
  requirement: { reqId: string; version?: number | undefined }
  read: Reader
  inputActions?: InputActionsView | undefined
  draftRev?: number | undefined
}) {
  const [reply, setReply] = ReactRuntime.useState({ phase: 'idle', prefix: '' })
  const currentDraftRev = ReactRuntime.useRef(draftRev)
  currentDraftRev.current = draftRev
  const prepare = async (event: DomEvent) => {
    const trigger = event.currentTarget
    setReply({ phase: 'reading', prefix: '' })
    try {
      const detail = await read.detail({ reqId: requirement.reqId })
      if (!trigger.isConnected) return
      const prefix = latestReplyPrefix(detail, requirement, question)
      if (!prefix) {
        setReply({ phase: 'changed', prefix: '' })
        return
      }
      const inserted =
        typeof draftRev === 'number' &&
        currentDraftRev.current === draftRev &&
        inputActions?.insertText?.(prefix, { start: 0, end: 0, draftRev })
      if (inserted === true) {
        trigger
          .closest('[data-conversation-content]')
          ?.querySelector(
            '[data-composer-seat] :is([role="textbox"][contenteditable="true"],textarea:not([disabled]))',
          )
          ?.focus()
      }
      setReply({ phase: inserted === true ? 'ready' : 'manual', prefix })
    } catch {
      if (trigger.isConnected) setReply({ phase: 'failed', prefix: '' })
    }
  }
  return h(
    'li',
    null,
    h('span', null, question),
    h(
      'button',
      {
        type: 'button',
        className: 'flb-conversation-action',
        disabled: reply.phase === 'reading',
        onClick: prepare,
      },
      t(reply.phase === 'reading' ? 'chat.replyChecking' : 'chat.reply'),
    ),
    reply.phase !== 'idle' && reply.phase !== 'reading'
      ? h(
          'div',
          { className: 'flb-conversation-meta', role: 'status' },
          t(`chat.reply.${reply.phase}`),
          reply.phase === 'manual' ? h('code', null, reply.prefix) : null,
        )
      : null,
  )
}
type RequirementsTailProps = {
  t: Translator
  sessionId?: string
  seq?: number
  turn?: unknown
  useChat?: ((selector: (snapshot: Record<string, unknown>) => unknown) => unknown) | undefined
  useInput?: ((selector: (input: Record<string, unknown>) => unknown) => unknown) | undefined
  useProjection?: ((field: string) => unknown) | undefined
  inputActions?: InputActionsView | undefined
}
function selectLatestTurn(snapshot: { timeline?: { turnOrder?: readonly number[] } }): unknown {
  const order = snapshot.timeline?.turnOrder
  return Array.isArray(order) ? order.at(-1) : undefined
}
function sessionTailVisible(
  sessionId: string | undefined,
  preset: unknown,
  turn: unknown,
  latestTurn: unknown,
) {
  if (!hasText(sessionId)) return false
  return shouldRenderSessionTail(
    typeof preset === 'string' ? preset : undefined,
    turn,
    typeof latestTurn === 'number' ? latestTurn : undefined,
  )
}
function pendingClarifications(requirements: readonly ItemView[]) {
  return requirements.filter(
    (item: ItemView) =>
      item.status === 'awaiting_clarification' &&
      Array.isArray(item.clarifications) &&
      item.clarifications.length > 0,
  )
}
function requirementStageText(t: Translator, item: ItemView) {
  const title = item.title || item.reqId
  return t('chat.backgroundProgress', {
    reqId: item.reqId,
    title,
    stage: statusLabel(t, item.status),
  })
}
function useSessionSnapshot(
  t: Translator,
  sessionId: string | undefined,
  visible: boolean,
  seq: number | undefined,
) {
  const [state, setState] = ReactRuntime.useState<SessionStateView>({
    phase: 'idle',
    sessionId: '',
    data: null,
  })
  ReactRuntime.useEffect(() => {
    if (!visible) return undefined
    const controller = new AbortController()
    const reader = createReader(t, sessionId)
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = async () => {
      try {
        const value = await reader.session({}, controller.signal)
        if (!controller.signal.aborted)
          setState({ phase: 'ready', sessionId: sessionId ?? '', data: value })
      } catch {
        if (!controller.signal.aborted)
          setState({ phase: 'error', sessionId: sessionId ?? '', data: null })
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(tick, 4000)
      }
    }
    void tick()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [visible, sessionId, seq, t])
  return state
}
function requirementProgressMessage(t: Translator, requirements: readonly ItemView[]) {
  const requirement = requirements[0]
  if (!requirement) return null
  return conversationMessage(
    'plan-progress',
    h('strong', { className: 'flb-conversation-author' }, t('chat.backgroundUpdate')),
    conversationBody(t('chat.backgroundUpdateHint')),
    h(
      'ul',
      null,
      requirements.map((item: ItemView) =>
        h(
          'li',
          { key: item.reqId },
          requirementStageText(t, item),
          item.status === 'analysis_failed' && hasText(item.blockedReason)
            ? h(
                'p',
                { className: 'flb-conversation-text', 'data-tone': 'error' },
                item.blockedReason,
              )
            : null,
        ),
      ),
    ),
    conversationMeta(t('chat.seeProgress')),
    hasText(requirement.goal)
      ? conversationDetails(t('chat.currentSummary'), conversationBody(requirement.goal))
      : null,
  )
}
export function RequirementsTail(props: RequirementsTailProps) {
  const t = props.t
  const sessionId = props.sessionId
  const preset =
    typeof props.useProjection === 'function' ? props.useProjection('agentPreset') : undefined
  const latestTurn =
    typeof props.useChat === 'function' ? props.useChat(selectLatestTurn) : undefined
  const visible = sessionTailVisible(sessionId, preset, props.turn, latestTurn)
  const state = useSessionSnapshot(t, sessionId, visible, props.seq)
  if (!visible || state.sessionId !== sessionId) return null
  if (state.phase === 'error') {
    return conversationMessage('receipt', conversationBody(t('chat.progressUnavailable')))
  }
  const requirements = state.data?.requirements ?? []
  if (!requirements.length) return null
  const pending = pendingClarifications(requirements)
  if (pending.length) {
    return h(ConversationClarifications, {
      t,
      sessionId,
      pending,
      useInput: props.useInput,
      inputActions: props.inputActions,
    })
  }
  return requirementProgressMessage(t, requirements)
}

export function ConversationClarifications(props: {
  t: Translator
  children?: React.ReactNode
  pending: readonly ItemView[]
  role?: string
  sessionId?: string
  tone?: string
  useInput?: ((selector: (input: Record<string, unknown>) => unknown) => unknown) | undefined
  inputActions?: InputActionsView | undefined
}) {
  const t = props.t
  const read = createReader(t, props.sessionId)
  const draftRev =
    typeof props.useInput === 'function'
      ? props.useInput(
          (input: {
            phase?: string
            draft?: string
            attachmentIds?: readonly string[]
            draftRev?: number
          }) =>
            input.phase === 'plain' && input.draft === '' && input.attachmentIds?.length === 0
              ? input.draftRev
              : null,
        )
      : null
  return conversationMessage(
    'progress',
    props.pending.map((item: ItemView) =>
      h(
        'div',
        { key: item.reqId },
        conversationBody(t('chat.clarify', { title: item.title || item.reqId })),
        h(
          'ol',
          null,
          item.clarifications.map((question: QuestionView, index: number) =>
            h(ConversationQuestion, {
              key: `${String(item.version)}:${String(index)}:${question.questionId}`,
              t,
              question: typeof question === 'string' ? question : question.text,
              requirement: { reqId: item.reqId, version: item.version },
              read,
              inputActions: props.inputActions,
              draftRev: typeof draftRev === 'number' ? draftRev : undefined,
            }),
          ),
        ),
      ),
    ),
    conversationMeta(t('chat.newRequirement')),
  )
}
