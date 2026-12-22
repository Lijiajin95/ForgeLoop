#!/usr/bin/env node
/**
 * 只读采集 run-84..87 的真实历史实验档案，输出可复核的 JSON 与 Markdown 证据。
 *
 * 用法：node scripts/ts/architecture-history-evidence.ts [--archives <dir>] [--out <dir>]
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { DatabaseSync } from 'node:sqlite'
import type { TaskEvidenceChain } from '../../packages/forgeloop/src/records/architecture-evidence-chain.js'
import type {
  ArchitectureObservationView,
  ObservationBatch,
} from '../../packages/forgeloop/src/domain/architecture-observations.js'
import { isRecord, recordOf } from './support/runtime.ts'

export type HistoryRunKey = 'run-84' | 'run-85' | 'run-86' | 'run-87'
export type EvidenceDatabaseRole = 'records' | 'successor-records'
export type Attribution =
  'single-task-direct' | 'unknown-missing-lineage' | 'no-final-commit' | 'ambiguous' | 'other'

export type ExpectedFactKind =
  | 'commit-prefix'
  | 'commit-files'
  | 'candidate-records'
  | 'distinct-candidate-identities'
  | 'task-count'
  | 'blocked-attempts'
  | 'attribution'
  | 'requirement-status'
  | 'final-verification-passed'
  | 'commit-check-timeout'
  | 'evidence-field-blocked'
  | 'no-final-commit'
  | 'not-counted-as-success'

export interface ExpectedClaim {
  readonly kind: ExpectedFactKind
  readonly value: string | number | boolean
  readonly claim: string
}

export interface RequirementExpectation {
  readonly runKey: HistoryRunKey
  readonly label: 'FL-001' | 'FL-002'
  readonly project: string
  readonly requirementId: string
  readonly database: EvidenceDatabaseRole
  readonly claims: readonly ExpectedClaim[]
}

export interface HistoryRunSpec {
  readonly runKey: HistoryRunKey
  readonly runNumber: number
  readonly archivePrefix: string
}

export const HISTORY_RUNS: readonly HistoryRunSpec[] = [
  { runKey: 'run-84', runNumber: 84, archivePrefix: 'forgeloop-verify-da14d76d' },
  { runKey: 'run-85', runNumber: 85, archivePrefix: 'forgeloop-verify-984c00b2' },
  { runKey: 'run-86', runNumber: 86, archivePrefix: 'forgeloop-verify-e22b6002' },
  { runKey: 'run-87', runNumber: 87, archivePrefix: 'forgeloop-verify-6c625382' },
]

export const EXPECTED_REQUIREMENTS: readonly RequirementExpectation[] = [
  {
    runKey: 'run-84',
    label: 'FL-001',
    project: 'm1-self',
    requirementId: 'req-20261221094413-152dc3',
    database: 'records',
    claims: [
      { kind: 'commit-prefix', value: '67b11efa', claim: '最终提交以 67b11efa 开头' },
      { kind: 'commit-files', value: 2, claim: '最终提交涉及 2 个文件' },
      {
        kind: 'attribution',
        value: 'single-task-direct',
        claim: '可以精确建立任务与提交关系（singleTaskDirect）',
      },
    ],
  },
  {
    runKey: 'run-84',
    label: 'FL-002',
    project: 'm1-self-target',
    requirementId: 'req-20261221100708-474ed8',
    database: 'successor-records',
    claims: [
      { kind: 'candidate-records', value: 5, claim: '5 条候选记录' },
      { kind: 'distinct-candidate-identities', value: 4, claim: '4 个不同候选身份' },
      { kind: 'commit-prefix', value: '2ae5fc9c', claim: '最终提交以 2ae5fc9c 开头' },
      { kind: 'commit-files', value: 9, claim: '最终提交涉及 9 个文件' },
      {
        kind: 'attribution',
        value: 'unknown-missing-lineage',
        claim: '缺少历史修复关系，任务最终归属保持未知（missing-candidate-lineage）',
      },
    ],
  },
  {
    runKey: 'run-85',
    label: 'FL-001',
    project: 'm1-self',
    requirementId: 'req-20261221135055-f705ef',
    database: 'records',
    claims: [
      { kind: 'commit-prefix', value: 'ac78b269', claim: '最终提交以 ac78b269 开头' },
      { kind: 'commit-files', value: 2, claim: '最终提交涉及 2 个文件' },
    ],
  },
  {
    runKey: 'run-85',
    label: 'FL-002',
    project: 'm1-self-target',
    requirementId: 'req-20261221144719-21ee2b',
    database: 'successor-records',
    claims: [
      { kind: 'task-count', value: 3, claim: '3 个任务' },
      { kind: 'blocked-attempts', value: 3, claim: '3 次验证阻断' },
      { kind: 'no-final-commit', value: true, claim: '没有最终提交' },
      { kind: 'requirement-status', value: 'blocked', claim: '需求保持阻塞（blocked）' },
    ],
  },
  {
    runKey: 'run-86',
    label: 'FL-001',
    project: 'm1-self',
    requirementId: 'req-20261222012933-516065',
    database: 'records',
    claims: [
      { kind: 'distinct-candidate-identities', value: 1, claim: '只有一个候选身份' },
      { kind: 'final-verification-passed', value: true, claim: '独立验证最终通过' },
      { kind: 'commit-check-timeout', value: true, claim: '提交检查因超时失败' },
      { kind: 'no-final-commit', value: true, claim: '没有最终提交' },
      { kind: 'not-counted-as-success', value: false, claim: '不得计算为成功交付' },
    ],
  },
  {
    runKey: 'run-87',
    label: 'FL-001',
    project: 'm1-self',
    requirementId: 'req-20261222032045-2fa9f8',
    database: 'records',
    claims: [
      { kind: 'commit-prefix', value: 'f6804f22', claim: '最终提交以 f6804f22 开头' },
      { kind: 'commit-files', value: 2, claim: '最终提交涉及 2 个文件' },
    ],
  },
  {
    runKey: 'run-87',
    label: 'FL-002',
    project: 'm1-self-target',
    requirementId: 'req-20261222040758-bd1a2c',
    database: 'successor-records',
    claims: [
      { kind: 'task-count', value: 2, claim: '2 个任务' },
      { kind: 'evidence-field-blocked', value: true, claim: '验证证据字段检查阻断' },
      { kind: 'no-final-commit', value: true, claim: '没有最终提交' },
      { kind: 'requirement-status', value: 'blocked', claim: '需求保持阻塞（blocked）' },
    ],
  },
]

const EVIDENCE_QUERIES: Record<ExpectedFactKind, readonly string[]> = {
  'commit-prefix': ['commits', 'candidates', 'taskArtifacts', 'taskEvidence', 'taskPlans'],
  'commit-files': ['commits'],
  'candidate-records': ['candidates'],
  'distinct-candidate-identities': ['candidates'],
  'task-count': ['taskPlans', 'taskRuns'],
  'blocked-attempts': ['attempts'],
  attribution: [
    'candidates',
    'commits',
    'taskArtifacts',
    'taskEvidence',
    'taskPlans',
    'relationCounts',
  ],
  'requirement-status': ['requirement'],
  'final-verification-passed': ['attempts', 'verifications'],
  'commit-check-timeout': ['issues', 'failureRounds', 'commits'],
  'evidence-field-blocked': ['attempts', 'failureRounds'],
  'no-final-commit': ['commits', 'relationCounts'],
  'not-counted-as-success': ['requirement', 'commits', 'relationCounts'],
}

export interface RequirementFacts {
  readonly requirementId: string
  readonly project: string
  readonly status: string
  readonly candidateRecords: number
  readonly distinctCandidateIdentities: number
  readonly taskCount: number
  readonly attempts: number
  readonly blockedAttempts: number
  readonly commitShas: readonly string[]
  readonly commitFileCount: number | null
  readonly finalAttemptVerdict: string | null
  readonly verificationVerdict: string | null
  readonly commitCheckTimeout: boolean
  readonly evidenceFieldBlocked: boolean
  readonly attribution: Attribution
  readonly countedAsSuccess: boolean
}

export interface FactEvidence {
  readonly rows: Readonly<Record<string, readonly Record<string, unknown>[]>>
  readonly notes: readonly string[]
}

export interface ExpectedFactResult {
  readonly id: string
  readonly runKey: HistoryRunKey
  readonly label: string
  readonly requirementId: string
  readonly project: string
  readonly kind: ExpectedFactKind
  readonly claim: string
  readonly expected: string | number | boolean
  readonly actual: string | number | boolean | null
  readonly matched: boolean
  readonly evidence: FactEvidence
}

function actualOf(
  kind: ExpectedFactKind,
  facts: RequirementFacts,
): string | number | boolean | null {
  const counts: Partial<Record<ExpectedFactKind, number | null>> = {
    'commit-files': facts.commitFileCount,
    'candidate-records': facts.candidateRecords,
    'distinct-candidate-identities': facts.distinctCandidateIdentities,
    'task-count': facts.taskCount,
    'blocked-attempts': facts.blockedAttempts,
  }
  if (kind in counts) return counts[kind] ?? null
  const flags: Partial<Record<ExpectedFactKind, boolean>> = {
    'final-verification-passed':
      facts.finalAttemptVerdict === 'pass' && facts.verificationVerdict === 'pass',
    'commit-check-timeout': facts.commitCheckTimeout,
    'evidence-field-blocked': facts.evidenceFieldBlocked,
    'no-final-commit': facts.commitShas.length === 0,
    'not-counted-as-success': facts.countedAsSuccess,
  }
  if (kind in flags) return flags[kind] ?? false
  if (kind === 'commit-prefix')
    return facts.commitShas.length === 1
      ? (facts.commitShas[0] ?? null)
      : facts.commitShas.join(',')
  if (kind === 'attribution') return facts.attribution
  return facts.status
}

function claimMatches(
  kind: ExpectedFactKind,
  expected: string | number | boolean,
  actual: string | number | boolean | null,
): boolean {
  if (kind === 'commit-prefix')
    return typeof actual === 'string' && actual.startsWith(String(expected))
  return actual === expected
}

export function evaluateExpectations(
  spec: RequirementExpectation,
  facts: RequirementFacts,
): ExpectedFactResult[] {
  return spec.claims.map((claim) => {
    const actual = actualOf(claim.kind, facts)
    return {
      id: `${spec.runKey}/${spec.label}/${claim.kind}`,
      runKey: spec.runKey,
      label: spec.label,
      requirementId: spec.requirementId,
      project: spec.project,
      kind: claim.kind,
      claim: claim.claim,
      expected: claim.value,
      actual,
      matched: claimMatches(claim.kind, claim.value, actual),
      evidence: { rows: {}, notes: [] },
    }
  })
}

export interface ChainLike {
  readonly commitSha: string | null
  readonly singleTaskDirect: boolean
  readonly reasons: readonly string[]
}

export function attributionOf(chains: readonly ChainLike[]): Attribution {
  if (chains.length === 0) return 'other'
  if (chains.some((chain) => chain.reasons.includes('ambiguous-final-commit'))) return 'ambiguous'
  if (chains.some((chain) => chain.commitSha !== null && chain.singleTaskDirect))
    return 'single-task-direct'
  const unresolved = chains.every((chain) => chain.commitSha === null)
  if (unresolved && chains.every((chain) => chain.reasons.includes('missing-candidate-lineage')))
    return 'unknown-missing-lineage'
  if (unresolved && chains.every((chain) => chain.reasons.includes('no-final-commit')))
    return 'no-final-commit'
  return 'other'
}

export interface IssueEvidence {
  readonly issueId: string
  readonly stage: string
  readonly status: string
  readonly summary: string
  readonly blocking: readonly string[]
  readonly candidateSha256: string
  readonly createdAt: string
  readonly updatedAt: string
}

export interface FailureRoundEvidence {
  readonly roundId: string
  readonly stage: string
  readonly summary: string
  readonly occurredAt: string
}

export interface AttemptEvidence {
  readonly attemptId: string
  readonly attemptNumber: number
  readonly candidateSha256: string
  readonly previousAttemptId: string
  readonly verdict: string
  readonly failureKind: string
  readonly blocking: readonly string[]
  readonly reason: string
  readonly verifiedAt: string
}

export function commitCheckTimeoutOf(
  issues: readonly IssueEvidence[],
  rounds: readonly FailureRoundEvidence[],
): boolean {
  const timedOut = issues.some(
    (issue) =>
      issue.summary.includes('提交检查') &&
      issue.blocking.some((item) => /timed out|timeout/i.test(item)),
  )
  return (
    timedOut &&
    rounds.some((round) => round.stage === 'formal_test' && round.summary.includes('提交检查'))
  )
}

export function evidenceFieldBlockedOf(attempts: readonly AttemptEvidence[]): boolean {
  return attempts.some((attempt) =>
    attempt.blocking.some((item) => item.includes('必过场景的证据未包含需求点名的业务字段取值')),
  )
}

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function readJsonObject(path: string): Record<string, unknown> {
  if (!existsSync(path)) return {}
  const value: unknown = JSON.parse(readFileSync(path, 'utf8'))
  return isRecord(value) ? value : {}
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function numberOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

function parseStringArray(raw: unknown): string[] {
  if (typeof raw !== 'string') return []
  try {
    const value: unknown = JSON.parse(raw)
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === 'string')
      : []
  } catch {
    return []
  }
}

function stringsOf(value: unknown): string[] {
  if (typeof value === 'string') return parseStringArray(value)
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || raw.trim() === '') return {}
  try {
    const value: unknown = JSON.parse(raw)
    return isRecord(value) ? value : {}
  } catch {
    return {}
  }
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.filter((value) => value !== ''))]
}

function secondsBetween(from: string | null, to: string | null): number | null {
  if (from === null || to === null) return null
  const start = Date.parse(from)
  const end = Date.parse(to)
  return Number.isFinite(start) && Number.isFinite(end) ? Math.round((end - start) / 1000) : null
}

function maxIso(values: readonly (string | null)[]): string | null {
  let latest: string | null = null
  for (const value of values)
    if (value !== null && value !== '' && (latest === null || value > latest)) latest = value
  return latest
}

export interface RawQueryResult {
  readonly sql: string
  readonly rows: readonly Record<string, unknown>[]
}

const RAW_QUERIES: Record<string, string> = {
  requirement: `SELECT req_id, project, status, blocked_reason, created_at, submitted_by, source, client_key, accepted_at, acceptance_source FROM requirements WHERE req_id = ?`,
  candidates: `SELECT candidate_version, candidate_sha256, diff_sha256, requirement_version, baseline_commit, snapshot_commit, created_at, diff_path FROM requirement_code_candidates WHERE req_id = ? ORDER BY candidate_version`,
  commits: `SELECT commit_sha, candidate_sha256, files_json, committed_at, check_command_json, check_log_path, check_sha256 FROM requirement_commits WHERE req_id = ? ORDER BY committed_at`,
  taskPlans: `SELECT plan_version, task_plan_id, plan, created_at FROM requirement_task_plans WHERE req_id = ? ORDER BY plan_version`,
  taskRuns: `SELECT task_id, state, reason, executed_seconds, updated_at FROM requirement_task_runs WHERE req_id = ? ORDER BY updated_at, task_id`,
  taskArtifacts: `SELECT task_id, candidate_sha256, test_evidence_sha256, review_sha256, acceptance, authorization_source, recorded_at FROM requirement_task_artifacts WHERE req_id = ? ORDER BY recorded_at, task_id`,
  taskEvidence: `SELECT task_id, baseline_commit, recorded_at FROM requirement_task_evidence WHERE req_id = ? ORDER BY recorded_at, task_id`,
  attempts: `SELECT attempt_id, attempt_number, candidate_sha256, previous_attempt_id, requirement_version, workspace_sha256, verdict, failure_kind, blocking_json, reason, verified_at FROM requirement_verification_attempts WHERE req_id = ? ORDER BY attempt_number, verified_at`,
  verifications: `SELECT candidate_sha256, requirement_version, verdict, verified_at FROM requirement_verifications WHERE req_id = ? ORDER BY verified_at`,
  businessReviews: `SELECT candidate_sha256, verdict, reviewed_at FROM requirement_business_reviews WHERE req_id = ? ORDER BY reviewed_at`,
  issues: `SELECT issue_id, stage, status, summary, evidence_json, candidate_sha256, created_at, updated_at FROM requirement_issues WHERE req_id = ? ORDER BY created_at`,
  failureRounds: `SELECT round_id, stage, summary, occurred_at FROM requirement_failure_rounds WHERE req_id = ? ORDER BY occurred_at`,
  relationCounts: `SELECT (SELECT count(*) FROM requirement_task_candidate_links WHERE req_id = ?) AS candidate_links, (SELECT count(*) FROM requirement_candidate_lineage WHERE req_id = ?) AS candidate_lineage, (SELECT count(*) FROM requirement_candidate_builds WHERE req_id = ?) AS candidate_builds, (SELECT count(*) FROM requirement_installable_deliveries WHERE req_id = ?) AS installable_deliveries, (SELECT count(*) FROM deployment_intents WHERE requirement_id = ?) AS deployment_intents, (SELECT count(*) FROM requirement_task_artifact_history WHERE req_id = ?) AS task_artifact_history`,
}

const CHANGE_EVIDENCE_SQL = `SELECT count(*) AS task_change_evidence FROM requirement_task_change_evidence WHERE req_id = ?`

function queryRows(
  db: DatabaseSync,
  sql: string,
  params: readonly string[],
): readonly Record<string, unknown>[] {
  return db
    .prepare(sql)
    .all(...params)
    .map((row) => recordOf(row))
}

function tableExists(db: DatabaseSync, table: string): boolean {
  return (
    queryRows(db, `SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`, [table])
      .length > 0
  )
}

function columnExists(db: DatabaseSync, table: string, column: string): boolean {
  return queryRows(db, `PRAGMA table_info(${table})`, []).some(
    (row) => textOf(row['name']) === column,
  )
}

export interface SchemaSummary {
  readonly tables: number
  readonly hasCandidateLinks: boolean
  readonly hasCandidateLineage: boolean
  readonly hasTaskChangeEvidence: boolean
  readonly hasDiffFilesColumn: boolean
  readonly hasObservationBatches: boolean
}

function schemaSummary(db: DatabaseSync): SchemaSummary {
  return {
    tables: numberOf(
      queryRows(db, `SELECT count(*) AS n FROM sqlite_master WHERE type = 'table'`, [])[0]?.['n'],
    ),
    hasCandidateLinks: tableExists(db, 'requirement_task_candidate_links'),
    hasCandidateLineage: tableExists(db, 'requirement_candidate_lineage'),
    hasTaskChangeEvidence: tableExists(db, 'requirement_task_change_evidence'),
    hasDiffFilesColumn: columnExists(db, 'requirement_task_artifacts', 'diff_files_json'),
    hasObservationBatches: tableExists(db, 'architecture_observation_batches'),
  }
}

function collectRequirementRaw(
  db: DatabaseSync,
  requirementId: string,
): Record<string, RawQueryResult> {
  const raw: Record<string, RawQueryResult> = {}
  for (const [id, sql] of Object.entries(RAW_QUERIES))
    raw[id] = { sql, rows: queryRows(db, sql, [requirementId]) }
  if (tableExists(db, 'requirement_task_change_evidence'))
    raw['taskChangeEvidence'] = {
      sql: CHANGE_EVIDENCE_SQL,
      rows: queryRows(db, CHANGE_EVIDENCE_SQL, [requirementId]),
    }
  return raw
}

function issueEnvironmentOf(db: DatabaseSync, project: string): Record<string, unknown> | null {
  if (!tableExists(db, 'requirement_issues')) return null
  const rows = queryRows(
    db,
    'SELECT evidence_json FROM requirement_issues WHERE project = ? ORDER BY created_at LIMIT 1',
    [project],
  )
  const environment = parseJsonObject(rows[0]?.['evidence_json'])['environment']
  return isRecord(environment) ? environment : null
}

export interface CandidateVersionEvidence {
  readonly version: number
  readonly candidateSha256: string
  readonly diffSha256: string
  readonly requirementVersion: number
  readonly baselineCommit: string
  readonly createdAt: string
}

export interface CommitEvidence {
  readonly commitSha: string
  readonly candidateSha256: string
  readonly files: readonly string[]
  readonly committedAt: string
  readonly checkCommand: readonly string[]
  readonly checkLogPath: string
  readonly checkSha256: string
}

export interface TaskEvidence {
  readonly taskId: string
  readonly state: string | null
  readonly executedSeconds: number | null
  readonly updatedAt: string | null
  readonly artifactCandidateSha256: string | null
  readonly testEvidenceSha256: string | null
  readonly reviewSha256: string | null
  readonly authorizationSource: string | null
  readonly baselineCommit: string | null
  readonly planFiles: readonly string[]
  readonly covers: readonly string[]
}

export interface BusinessReviewEvidence {
  readonly candidateSha256: string
  readonly verdict: string
  readonly reviewedAt: string
}

export interface ChainEvidence {
  readonly id: string
  readonly taskId: string
  readonly requirementId: string
  readonly at: string
  readonly requirementStatus: string
  readonly taskDiffSha256: string
  readonly baselineCommit: string
  readonly files: readonly string[]
  readonly linkedCandidateSha256: string | null
  readonly commitSha: string | null
  readonly commitFiles: readonly string[]
  readonly singleTaskDirect: boolean
  readonly reasons: readonly string[]
  readonly runSeconds: number | null
  readonly runAt: string | null
}

export interface BatchSummary {
  readonly metric: string
  readonly cohort: string
  readonly samples: number
  readonly exclusions: readonly { readonly reason: string; readonly count: number }[]
  readonly from: string
  readonly to: string
}

export interface ObservationValueSummary {
  readonly label: string
  readonly value: number | null
  readonly numerator: number | null
  readonly denominator: number
}

export interface ViewSummary {
  readonly key: string
  readonly state: string
  readonly status: string
  readonly samples: number
  readonly exclusions: readonly { readonly reason: string; readonly count: number }[]
  readonly values: readonly ObservationValueSummary[]
  readonly from: string | null
  readonly to: string
  readonly cohort: string | null
}

function exclusionsOf(
  items: readonly { readonly reason: string; readonly count: number }[],
): { readonly reason: string; readonly count: number }[] {
  return items.map((item) => ({ reason: item.reason, count: item.count }))
}

function summarizeBatches(batches: readonly ObservationBatch[]): BatchSummary[] {
  return batches.map((batch) => ({
    metric: batch.metric,
    cohort: batch.cohort,
    samples: batch.samples.length,
    exclusions: exclusionsOf(batch.exclusions ?? []),
    from: batch.from,
    to: batch.to,
  }))
}

function summarizeViews(views: readonly ArchitectureObservationView[]): ViewSummary[] {
  return views
    .filter((view) => view.key === 'traceability' || view.key === 'task-impact')
    .map((view) => ({
      key: view.key,
      state: view.state,
      status: view.status,
      samples: view.samples,
      exclusions: exclusionsOf(view.exclusions),
      values: view.values.map((value) => ({
        label: value.label[1],
        value: value.value,
        numerator: value.numerator,
        denominator: value.denominator,
      })),
      from: view.from,
      to: view.to,
      cohort: view.cohort,
    }))
}

export interface RawRequirementEvidence {
  readonly requirementId: string
  readonly status: string
  readonly blockedReason: string
  readonly createdAt: string
  readonly candidates: readonly CandidateVersionEvidence[]
  readonly commits: readonly CommitEvidence[]
  readonly tasks: readonly TaskEvidence[]
  readonly attempts: readonly AttemptEvidence[]
  readonly businessReviews: readonly BusinessReviewEvidence[]
  readonly issues: readonly IssueEvidence[]
  readonly failureRounds: readonly FailureRoundEvidence[]
  readonly verificationVerdict: string | null
  readonly links: number
  readonly lineage: number
  readonly taskChangeEvidence: number | null
  readonly relatedCounts: Readonly<Record<string, number>>
}

function taskPlanEntries(rows: readonly Record<string, unknown>[]): {
  readonly taskId: string
  readonly files: readonly string[]
  readonly covers: readonly string[]
}[] {
  const entries: { taskId: string; files: readonly string[]; covers: readonly string[] }[] = []
  for (const row of rows) {
    const tasks = parseJsonObject(row['plan'])['tasks']
    if (!Array.isArray(tasks)) continue
    for (const task of tasks) {
      if (!isRecord(task)) continue
      const taskId = textOf(task['task_id'])
      if (taskId !== '')
        entries.push({
          taskId,
          files: stringsOf(task['files']),
          covers: stringsOf(task['covers']),
        })
    }
  }
  return entries
}

function tasksOf(raw: Record<string, RawQueryResult>): readonly TaskEvidence[] {
  const plans = taskPlanEntries(raw['taskPlans']?.rows ?? [])
  const runs = raw['taskRuns']?.rows ?? []
  const artifacts = raw['taskArtifacts']?.rows ?? []
  const evidence = raw['taskEvidence']?.rows ?? []
  const find = (rows: readonly Record<string, unknown>[], taskId: string) =>
    rows.find((row) => textOf(row['task_id']) === taskId)
  const taskIds = uniqueStrings([
    ...plans.map((plan) => plan.taskId),
    ...runs.map((row) => textOf(row['task_id'])),
    ...artifacts.map((row) => textOf(row['task_id'])),
    ...evidence.map((row) => textOf(row['task_id'])),
  ])
  return taskIds.map((taskId) => {
    const run = find(runs, taskId)
    const artifact = find(artifacts, taskId)
    const taskEvidence = find(evidence, taskId)
    const plan = plans.find((entry) => entry.taskId === taskId)
    return {
      taskId,
      state: run === undefined ? null : textOf(run['state']),
      executedSeconds: run === undefined ? null : numberOf(run['executed_seconds']),
      updatedAt: run === undefined ? null : textOf(run['updated_at']),
      artifactCandidateSha256: artifact === undefined ? null : textOf(artifact['candidate_sha256']),
      testEvidenceSha256: artifact === undefined ? null : textOf(artifact['test_evidence_sha256']),
      reviewSha256: artifact === undefined ? null : textOf(artifact['review_sha256']),
      authorizationSource: artifact === undefined ? null : textOf(artifact['authorization_source']),
      baselineCommit: taskEvidence === undefined ? null : textOf(taskEvidence['baseline_commit']),
      planFiles: plan?.files ?? [],
      covers: plan?.covers ?? [],
    }
  })
}

function candidatesOf(raw: Record<string, RawQueryResult>): readonly CandidateVersionEvidence[] {
  return (raw['candidates']?.rows ?? []).map((row) => ({
    version: numberOf(row['candidate_version']),
    candidateSha256: textOf(row['candidate_sha256']),
    diffSha256: textOf(row['diff_sha256']),
    requirementVersion: numberOf(row['requirement_version']),
    baselineCommit: textOf(row['baseline_commit']),
    createdAt: textOf(row['created_at']),
  }))
}

function commitsOf(raw: Record<string, RawQueryResult>): readonly CommitEvidence[] {
  return (raw['commits']?.rows ?? []).map((row) => ({
    commitSha: textOf(row['commit_sha']),
    candidateSha256: textOf(row['candidate_sha256']),
    files: parseStringArray(row['files_json']),
    committedAt: textOf(row['committed_at']),
    checkCommand: parseStringArray(row['check_command_json']),
    checkLogPath: textOf(row['check_log_path']),
    checkSha256: textOf(row['check_sha256']),
  }))
}

function attemptsOf(raw: Record<string, RawQueryResult>): readonly AttemptEvidence[] {
  return (raw['attempts']?.rows ?? []).map((row) => ({
    attemptId: textOf(row['attempt_id']),
    attemptNumber: numberOf(row['attempt_number']),
    candidateSha256: textOf(row['candidate_sha256']),
    previousAttemptId: textOf(row['previous_attempt_id']),
    verdict: textOf(row['verdict']),
    failureKind: textOf(row['failure_kind']),
    blocking: parseStringArray(row['blocking_json']),
    reason: textOf(row['reason']),
    verifiedAt: textOf(row['verified_at']),
  }))
}

function reviewsOf(raw: Record<string, RawQueryResult>): readonly BusinessReviewEvidence[] {
  return (raw['businessReviews']?.rows ?? []).map((row) => ({
    candidateSha256: textOf(row['candidate_sha256']),
    verdict: textOf(row['verdict']),
    reviewedAt: textOf(row['reviewed_at']),
  }))
}

function issuesOf(raw: Record<string, RawQueryResult>): readonly IssueEvidence[] {
  return (raw['issues']?.rows ?? []).map((row) => ({
    issueId: textOf(row['issue_id']),
    stage: textOf(row['stage']),
    status: textOf(row['status']),
    summary: textOf(row['summary']),
    blocking: stringsOf(parseJsonObject(row['evidence_json'])['blocking']),
    candidateSha256: textOf(row['candidate_sha256']),
    createdAt: textOf(row['created_at']),
    updatedAt: textOf(row['updated_at']),
  }))
}

function failureRoundsOf(raw: Record<string, RawQueryResult>): readonly FailureRoundEvidence[] {
  return (raw['failureRounds']?.rows ?? []).map((row) => ({
    roundId: textOf(row['round_id']),
    stage: textOf(row['stage']),
    summary: textOf(row['summary']),
    occurredAt: textOf(row['occurred_at']),
  }))
}

function relatedCountsOf(raw: Record<string, RawQueryResult>): Readonly<Record<string, number>> {
  const counts: Record<string, number> = {}
  for (const [key, value] of Object.entries(raw['relationCounts']?.rows[0] ?? {}))
    counts[key] = numberOf(value)
  return counts
}

function buildRawRequirementEvidence(raw: Record<string, RawQueryResult>): RawRequirementEvidence {
  const requirement = raw['requirement']?.rows[0] ?? {}
  const counts = relatedCountsOf(raw)
  const changeEvidence = raw['taskChangeEvidence']?.rows[0]
  return {
    requirementId: textOf(requirement['req_id']),
    status: textOf(requirement['status']),
    blockedReason: textOf(requirement['blocked_reason']),
    createdAt: textOf(requirement['created_at']),
    candidates: candidatesOf(raw),
    commits: commitsOf(raw),
    tasks: tasksOf(raw),
    attempts: attemptsOf(raw),
    businessReviews: reviewsOf(raw),
    issues: issuesOf(raw),
    failureRounds: failureRoundsOf(raw),
    verificationVerdict: textOf(raw['verifications']?.rows.at(-1)?.['verdict']) || null,
    links: counts['candidate_links'] ?? 0,
    lineage: counts['candidate_lineage'] ?? 0,
    taskChangeEvidence:
      changeEvidence === undefined ? null : numberOf(changeEvidence['task_change_evidence']),
    relatedCounts: counts,
  }
}

function chainEvidenceOf(chain: TaskEvidenceChain): ChainEvidence {
  return {
    id: chain.id,
    taskId: chain.taskId,
    requirementId: chain.requirementId,
    at: chain.at,
    requirementStatus: chain.requirementStatus,
    taskDiffSha256: chain.taskDiffSha256,
    baselineCommit: chain.baselineCommit,
    files: chain.files,
    linkedCandidateSha256: chain.linkedCandidateSha256,
    commitSha: chain.commitSha,
    commitFiles: chain.commitFiles,
    singleTaskDirect: chain.singleTaskDirect,
    reasons: chain.reasons,
    runSeconds: chain.runSeconds,
    runAt: chain.runAt,
  }
}

export interface RequirementEvidence extends RawRequirementEvidence {
  readonly label: string
  readonly project: string
  readonly database: EvidenceDatabaseRole
  readonly sourcePath: string
  readonly timeWindow: { readonly from: string; readonly to: string }
  readonly finalAttemptVerdict: string | null
  readonly chainAttribution: Attribution
  readonly chains: readonly ChainEvidence[]
  readonly observationBatches: readonly BatchSummary[]
  readonly observationViews: readonly ViewSummary[]
  readonly expectedFacts: readonly ExpectedFactResult[]
  readonly notes: readonly string[]
  readonly raw: Record<string, RawQueryResult>
}

export interface FactContext {
  readonly facts: RequirementFacts
  readonly chains: readonly ChainEvidence[]
  readonly raw: RawRequirementEvidence
  readonly skippedCommitCheckLogs: readonly string[]
}

function chainNotes(chains: readonly ChainEvidence[]): string[] {
  return chains.map(
    (chain) =>
      `task ${chain.taskId}: taskDiff=${chain.taskDiffSha256.slice(0, 16)}… → linkedCandidate=${chain.linkedCandidateSha256 === null ? 'null' : chain.linkedCandidateSha256.slice(0, 16) + '…'} → commit=${chain.commitSha ?? 'null'}; singleTaskDirect=${chain.singleTaskDirect}; reasons=[${chain.reasons.join(', ')}]`,
  )
}

function factNotes(kind: ExpectedFactKind, context: FactContext): string[] {
  const notes: string[] = []
  if (kind === 'commit-prefix' || kind === 'attribution') notes.push(...chainNotes(context.chains))
  if (kind === 'attribution')
    notes.push(
      `candidate_links=${context.raw.links}; candidate_lineage=${context.raw.lineage}; task_change_evidence=${String(context.raw.taskChangeEvidence)}`,
    )
  if (kind === 'commit-check-timeout') {
    notes.push(
      'requirement_issues.evidence_json.blocking 含 `Error: Test timed out in 20000ms.`；requirement_failure_rounds 有 stage=formal_test 的提交检查失败记录',
    )
    notes.push(
      context.skippedCommitCheckLogs.length === 0
        ? 'archive.json 未列出 commit-check 日志'
        : 'archive.json.skipped 列出但未归档：' + context.skippedCommitCheckLogs.join('; '),
    )
  }
  if (kind === 'evidence-field-blocked') {
    const matched = context.raw.attempts
      .filter((attempt) =>
        attempt.blocking.some((item) =>
          item.includes('必过场景的证据未包含需求点名的业务字段取值'),
        ),
      )
      .map((attempt) => 'a' + attempt.attemptNumber)
    notes.push('命中证据字段门禁的尝试：' + (matched.length === 0 ? '无' : matched.join(', ')))
  }
  if (kind === 'not-counted-as-success')
    notes.push(
      `requirement.status=${context.facts.status}; requirement_commits=${context.facts.commitShas.length}; countedAsSuccess=${context.facts.countedAsSuccess}`,
    )
  if (kind === 'no-final-commit')
    notes.push(`requirement_commits=${context.facts.commitShas.length} 行`)
  if (kind === 'final-verification-passed')
    notes.push(
      `lastAttemptVerdict=${String(context.facts.finalAttemptVerdict)}; requirement_verifications.verdict=${String(context.facts.verificationVerdict)}`,
    )
  return notes
}

function withEvidence(
  results: readonly ExpectedFactResult[],
  raw: Record<string, RawQueryResult>,
  context: FactContext,
): ExpectedFactResult[] {
  return results.map((result) => {
    const rows: Record<string, readonly Record<string, unknown>[]> = {}
    for (const queryId of EVIDENCE_QUERIES[result.kind]) rows[queryId] = raw[queryId]?.rows ?? []
    return { ...result, evidence: { rows, notes: factNotes(result.kind, context) } }
  })
}

function candidateNotes(raw: RawRequirementEvidence, facts: RequirementFacts): string[] {
  const notes: string[] = []
  const groups = new Map<string, number[]>()
  for (const candidate of raw.candidates)
    groups.set(candidate.candidateSha256, [
      ...(groups.get(candidate.candidateSha256) ?? []),
      candidate.version,
    ])
  for (const [identity, versions] of groups)
    if (versions.length > 1)
      notes.push(
        `候选 v${versions.join('/v')} 同为同一身份 ${identity.slice(0, 16)}…（${identity}）`,
      )
  const commit = raw.commits[0]
  if (commit !== undefined)
    notes.push(
      `提交 ${commit.commitSha} 的候选身份为 ${commit.candidateSha256}（${commit.files.length} 个文件）`,
    )
  for (const task of raw.tasks) {
    if (task.artifactCandidateSha256 === null) continue
    const candidate = raw.candidates.find(
      (item) => item.diffSha256 === task.artifactCandidateSha256,
    )
    notes.push(
      `任务 ${task.taskId} 的产物 candidate_sha256=${task.artifactCandidateSha256.slice(0, 16)}…（任务 diff）` +
        (candidate === undefined
          ? ' 未匹配任何候选 diff'
          : ` == 候选 v${candidate.version} 的 diff_sha256（身份 ${candidate.candidateSha256.slice(0, 16)}…）`),
    )
  }
  if (facts.attribution === 'unknown-missing-lineage')
    notes.push(
      `candidate_lineage=${raw.lineage}、candidate_links=${raw.links}；任务差异只能证明到候选 v1，无法证明后续修复链 → 最终提交不归给任务（missing-candidate-lineage）`,
    )
  return notes
}

function attemptNotes(
  raw: RawRequirementEvidence,
  facts: RequirementFacts,
  skipped: readonly string[],
  chains: readonly ChainEvidence[],
): string[] {
  const notes: string[] = []
  if (raw.attempts.length > 0)
    notes.push(
      `验证尝试 ${raw.attempts.length} 次：${raw.attempts
        .map(
          (attempt) =>
            `a${attempt.attemptNumber} ${attempt.verdict}${attempt.failureKind === '' ? '' : `(${attempt.failureKind})`} [${attempt.candidateSha256.slice(0, 8)}]`,
        )
        .join(' → ')}；blocked=${facts.blockedAttempts}`,
    )
  if (facts.commitCheckTimeout)
    notes.push(
      '提交检查超时：requirement_issues 记录 `Error: Test timed out in 20000ms.`（tests/dev-precheck.test.ts），failure_rounds stage=formal_test；commit-check.log 在 archive.json.skipped 中未归档',
    )
  if (facts.evidenceFieldBlocked)
    notes.push(
      '证据字段门禁：blocking 文案为「必过场景的证据未包含需求点名的业务字段取值（state、evidence、waitingFor、handler）」',
    )
  if (raw.issues.length > 0)
    notes.push(
      `requirement_issues=${raw.issues.length}（${raw.issues.map((i) => i.issueId).join(', ')}）`,
    )
  if (skipped.length > 0)
    notes.push(`archive.json.skipped 的 commit-check 日志：${skipped.join('; ')}`)
  if (chains.length === 0) notes.push('taskEvidenceChains 未返回任务链')
  return notes
}

function requirementTimeWindow(
  raw: RawRequirementEvidence,
  chains: readonly ChainEvidence[],
): { readonly from: string; readonly to: string } {
  const to = maxIso([
    raw.createdAt,
    ...raw.candidates.map((item) => item.createdAt),
    ...raw.commits.map((item) => item.committedAt),
    ...raw.tasks.map((task) => task.updatedAt),
    ...raw.attempts.map((item) => item.verifiedAt),
    ...raw.businessReviews.map((item) => item.reviewedAt),
    ...raw.issues.flatMap((item) => [item.createdAt, item.updatedAt]),
    ...raw.failureRounds.map((item) => item.occurredAt),
    ...chains.map((chain) => chain.at),
  ])
  return { from: raw.createdAt, to: to ?? raw.createdAt }
}

function buildRequirementEvidence(input: {
  readonly label: string
  readonly project: string
  readonly database: EvidenceDatabaseRole
  readonly sourcePath: string
  readonly expectation: RequirementExpectation | undefined
  readonly raw: Record<string, RawQueryResult>
  readonly chains: readonly TaskEvidenceChain[]
  readonly views: readonly ArchitectureObservationView[]
  readonly batches: readonly ObservationBatch[]
  readonly skippedCommitCheckLogs: readonly string[]
}): RequirementEvidence {
  const raw = buildRawRequirementEvidence(input.raw)
  const chains = input.chains.map(chainEvidenceOf)
  const commitShas = raw.commits.map((commit) => commit.commitSha)
  const identities = uniqueStrings(raw.candidates.map((item) => item.candidateSha256))
  const attribution = attributionOf(chains)
  const facts: RequirementFacts = {
    requirementId: raw.requirementId,
    project: input.project,
    status: raw.status,
    candidateRecords: raw.candidates.length,
    distinctCandidateIdentities: identities.length,
    taskCount: raw.tasks.length,
    attempts: raw.attempts.length,
    blockedAttempts: raw.attempts.filter((attempt) => attempt.verdict === 'block').length,
    commitShas,
    commitFileCount: raw.commits.length === 1 ? (raw.commits[0]?.files.length ?? null) : null,
    finalAttemptVerdict: raw.attempts.at(-1)?.verdict ?? null,
    verificationVerdict: raw.verificationVerdict,
    commitCheckTimeout: commitCheckTimeoutOf(raw.issues, raw.failureRounds),
    evidenceFieldBlocked: evidenceFieldBlockedOf(raw.attempts),
    attribution,
    countedAsSuccess: raw.status === 'committed' && commitShas.length > 0,
  }
  const context: FactContext = {
    facts,
    chains,
    raw,
    skippedCommitCheckLogs: input.skippedCommitCheckLogs,
  }
  const expectedFacts =
    input.expectation === undefined
      ? []
      : withEvidence(evaluateExpectations(input.expectation, facts), input.raw, context)
  return {
    ...raw,
    label: input.label,
    project: input.project,
    database: input.database,
    sourcePath: input.sourcePath,
    timeWindow: requirementTimeWindow(raw, chains),
    finalAttemptVerdict: facts.finalAttemptVerdict,
    chainAttribution: attribution,
    chains,
    observationBatches: summarizeBatches(input.batches),
    observationViews: summarizeViews(input.views),
    expectedFacts,
    notes: [
      ...candidateNotes(raw, facts),
      ...attemptNotes(raw, facts, input.skippedCommitCheckLogs, chains),
    ],
    raw: input.raw,
  }
}

export interface ArchiveFileEvidence {
  readonly relativePath: string
  readonly path: string
  readonly bytes: number
  readonly sha256: string
}

export interface ArchiveDatabaseEvidence {
  readonly runKey: HistoryRunKey
  readonly role: EvidenceDatabaseRole
  readonly project: string
  readonly relativePath: string
  readonly sourcePath: string
  readonly bytes: number
  readonly walBytes: number | null
  readonly shmBytes: number | null
  readonly sha256Before: string
  readonly sha256After: string
  readonly unchanged: boolean
  readonly schemaBefore: SchemaSummary
  readonly schemaAfter: SchemaSummary
}

export interface RunTimeWindow {
  readonly startedAt: string | null
  readonly finishedAt: string | null
  readonly deliveredAt: string | null
  readonly durationSeconds: number | null
}

export interface RunEnvironment {
  readonly exitCode: number | null
  readonly image: string | null
  readonly baseImage: string | null
  readonly sourceSha256: string | null
  readonly pluginVersion: string | null
  readonly pluginTarballSha256: string | null
  readonly baselineCommit: string | null
  readonly platform: string | null
  readonly nodeVersion: string | null
  readonly hostname: string | null
  readonly pid: number | null
}

export interface RunEvidence {
  readonly runKey: HistoryRunKey
  readonly runNumber: number
  readonly runId: string
  readonly archiveName: string
  readonly archiveDir: string
  readonly container: Record<string, unknown>
  readonly realSelfE2e: Record<string, unknown>
  readonly summary: Record<string, unknown>
  readonly archiveInventory: {
    readonly dir: string
    readonly bytes: number
    readonly files: number
    readonly skipped: number
    readonly skippedCommitCheckLogs: readonly string[]
  }
  readonly sourceFiles: readonly ArchiveFileEvidence[]
  readonly environment: RunEnvironment
  readonly timeWindow: RunTimeWindow
  readonly databases: readonly ArchiveDatabaseEvidence[]
  readonly requirements: readonly RequirementEvidence[]
  readonly additionalRequirements: readonly RequirementEvidence[]
  readonly notes: readonly string[]
}

export interface HistoryEvidenceSummary {
  readonly runCount: number
  readonly databaseCount: number
  readonly requirementCount: number
  readonly expectedFactCount: number
  readonly matchedFactCount: number
  readonly mismatchedFactCount: number
  readonly archiveShaUnchanged: boolean
  readonly discrepancies: readonly string[]
}

export interface HistoryEvidenceReport {
  readonly schemaVersion: number
  readonly kind: 'forgeloop-architecture-history-evidence'
  readonly generatedAt: string
  readonly tool: string
  readonly reproduce: string
  readonly archivesRoot: string
  readonly outputDir: string
  readonly archiveIntegrity: {
    readonly allUnchanged: boolean
    readonly databases: readonly ArchiveDatabaseEvidence[]
  }
  readonly runs: readonly RunEvidence[]
  readonly summary: HistoryEvidenceSummary
  readonly notes: readonly string[]
}

const SUMMARY_KEYS = [
  'mode',
  'root',
  'projectPath',
  'recordsRoot',
  'startedAt',
  'finishedAt',
  'deliveredAt',
  'deliveredStatus',
  'baselineCommit',
  'pluginVersion',
  'pluginTarballSha256',
  'pluginTarball',
  'coordinatorPort',
  'reqId',
  'clientKey',
  'submittedBy',
  'requirementSource',
  'intentState',
  'successorReqId',
  'successorClientKey',
  'targetHostStopped',
  'failures',
] as const

function pickSummary(summary: Record<string, unknown>): Record<string, unknown> {
  const picked: Record<string, unknown> = {}
  for (const key of SUMMARY_KEYS) if (key in summary) picked[key] = summary[key]
  picked['values'] = summary['values'] ?? null
  picked['installerStatus'] = summary['installerStatus'] ?? null
  return picked
}

function sourceFileEvidence(archiveDir: string, relativePath: string): ArchiveFileEvidence | null {
  const path = join(archiveDir, relativePath)
  return existsSync(path)
    ? { relativePath, path, bytes: statSync(path).size, sha256: sha256File(path) }
    : null
}

function resolveArchiveDir(archivesRoot: string, prefix: string): string {
  const matches = readdirSync(archivesRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(prefix))
    .map((entry) => entry.name)
  const match = matches[0]
  if (match === undefined) throw new Error(`未找到档案目录：${prefix}*（${archivesRoot}）`)
  if (matches.length > 1) throw new Error(`档案目录前缀不唯一：${prefix} → ${matches.join(', ')}`)
  return join(archivesRoot, match)
}

function copyDatabaseToTemp(source: string, target: string): void {
  copyFileSync(source, target)
  for (const suffix of ['-wal', '-shm'])
    if (existsSync(source + suffix)) copyFileSync(source + suffix, target + suffix)
}

interface OpenedDatabase {
  readonly raw: Record<string, RawQueryResult>
  readonly chains: readonly TaskEvidenceChain[]
  readonly views: readonly ArchitectureObservationView[]
  readonly batches: readonly ObservationBatch[]
  readonly requirementIds: readonly string[]
  readonly issueEnvironment: Record<string, unknown> | null
}

function collectDatabaseContent(
  modules: RecordsModules,
  db: DatabaseSync,
  project: string,
  cutoff: string,
): OpenedDatabase {
  const requirementIds = queryRows(
    db,
    'SELECT req_id FROM requirements WHERE project = ? ORDER BY created_at, req_id',
    [project],
  ).map((row) => textOf(row['req_id']))
  const raw: Record<string, RawQueryResult> = {}
  for (const requirementId of requirementIds)
    for (const [id, result] of Object.entries(collectRequirementRaw(db, requirementId)))
      raw[requirementId + ':' + id] = result
  const store = new modules.ArchitectureObservationStore(db)
  return {
    raw,
    chains: modules.taskEvidenceChains(db, { project, from: null, to: cutoff }),
    views: store.read(project, { from: null, to: cutoff, commit: null }),
    batches: modules.workflowObservationBatches(db, project, {
      from: null,
      to: cutoff,
      commit: null,
    }),
    requirementIds,
    issueEnvironment: issueEnvironmentOf(db, project),
  }
}

interface DatabaseInput {
  readonly role: EvidenceDatabaseRole
  readonly project: string
  readonly relativePath: string
}

function databasesForRun(archiveDir: string): DatabaseInput[] {
  const inputs: DatabaseInput[] = [
    {
      role: 'records',
      project: 'm1-self',
      relativePath: 'real-self-evidence/records/projects/m1-self/records.sqlite',
    },
  ]
  const successor = 'real-self-evidence/successor-records.sqlite'
  if (existsSync(join(archiveDir, successor)))
    inputs.push({ role: 'successor-records', project: 'm1-self-target', relativePath: successor })
  return inputs
}

function requirementRawOf(
  opened: OpenedDatabase,
  requirementId: string,
): Record<string, RawQueryResult> {
  const raw: Record<string, RawQueryResult> = {}
  const prefix = requirementId + ':'
  for (const [key, result] of Object.entries(opened.raw))
    if (key.startsWith(prefix)) raw[key.slice(prefix.length)] = result
  return raw
}

interface RunContext {
  readonly runKey: HistoryRunKey
  readonly archiveDir: string
  readonly skippedCommitCheckLogs: readonly string[]
  readonly tempRoot: string
  readonly modules: RecordsModules
}

interface CollectedDatabase {
  readonly evidence: ArchiveDatabaseEvidence
  readonly requirements: readonly RequirementEvidence[]
  readonly additionalRequirements: readonly RequirementEvidence[]
  readonly issueEnvironment: Record<string, unknown> | null
}

function collectDatabase(
  context: RunContext,
  input: DatabaseInput,
  cutoff: string,
): CollectedDatabase {
  const sourcePath = join(context.archiveDir, input.relativePath)
  const sha256Before = sha256File(sourcePath)
  const copyPath = join(context.tempRoot, context.runKey + '-' + input.role + '.sqlite')
  copyDatabaseToTemp(sourcePath, copyPath)
  const readOnly = context.modules.Database.open(copyPath, { readOnly: true })
  let schemaBefore: SchemaSummary
  try {
    schemaBefore = schemaSummary(readOnly.handle)
  } finally {
    readOnly.close()
  }
  const db = context.modules.Database.open(copyPath)
  try {
    const schemaAfter = schemaSummary(db.handle)
    const opened = collectDatabaseContent(context.modules, db.handle, input.project, cutoff)
    const expectations = EXPECTED_REQUIREMENTS.filter(
      (item) => item.runKey === context.runKey && item.database === input.role,
    )
    const requirements: RequirementEvidence[] = []
    const additional: RequirementEvidence[] = []
    for (const requirementId of opened.requirementIds) {
      const expectation = expectations.find((item) => item.requirementId === requirementId)
      const evidence = buildRequirementEvidence({
        label: expectation?.label ?? 'other',
        project: input.project,
        database: input.role,
        sourcePath,
        expectation,
        raw: requirementRawOf(opened, requirementId),
        chains: opened.chains.filter((chain) => chain.requirementId === requirementId),
        views: expectation === undefined ? [] : opened.views,
        batches: expectation === undefined ? [] : opened.batches,
        skippedCommitCheckLogs: input.role === 'records' ? context.skippedCommitCheckLogs : [],
      })
      if (expectation === undefined) additional.push(evidence)
      else requirements.push(evidence)
    }
    requirements.sort((left, right) => left.label.localeCompare(right.label))
    const sha256After = sha256File(sourcePath)
    return {
      evidence: {
        runKey: context.runKey,
        role: input.role,
        project: input.project,
        relativePath: input.relativePath,
        sourcePath,
        bytes: statSync(sourcePath).size,
        walBytes: existsSync(sourcePath + '-wal') ? statSync(sourcePath + '-wal').size : null,
        shmBytes: existsSync(sourcePath + '-shm') ? statSync(sourcePath + '-shm').size : null,
        sha256Before,
        sha256After,
        unchanged: sha256Before === sha256After,
        schemaBefore,
        schemaAfter,
      },
      requirements,
      additionalRequirements: additional,
      issueEnvironment: opened.issueEnvironment,
    }
  } finally {
    db.close()
  }
}

function runEnvironmentOf(
  container: Record<string, unknown>,
  summary: Record<string, unknown>,
  issueEnvironment: Record<string, unknown> | null,
): RunEnvironment {
  const identity = isRecord(container['identity']) ? container['identity'] : {}
  const env = issueEnvironment ?? {}
  return {
    exitCode: typeof container['exitCode'] === 'number' ? container['exitCode'] : null,
    image: textOrNull(identity['image']),
    baseImage: textOrNull(identity['baseImage']),
    sourceSha256: textOrNull(identity['sourceSha256']),
    pluginVersion: textOrNull(summary['pluginVersion']) ?? textOrNull(env['pluginVersion']),
    pluginTarballSha256: textOrNull(summary['pluginTarballSha256']),
    baselineCommit: textOrNull(summary['baselineCommit']),
    platform: textOrNull(env['platform']),
    nodeVersion: textOrNull(env['nodeVersion']),
    hostname: textOrNull(env['hostname']),
    pid: typeof env['pid'] === 'number' ? env['pid'] : null,
  }
}

function archiveInventoryOf(archive: Record<string, unknown>): RunEvidence['archiveInventory'] {
  const files = Array.isArray(archive['files']) ? archive['files'] : []
  const skipped = Array.isArray(archive['skipped']) ? archive['skipped'] : []
  return {
    dir: textOf(archive['dir']),
    bytes: numberOf(archive['bytes']),
    files: files.length,
    skipped: skipped.length,
    skippedCommitCheckLogs: skipped.filter(
      (item): item is string => typeof item === 'string' && item.includes('commit-check'),
    ),
  }
}

function runNotesOf(input: {
  readonly runKey: HistoryRunKey
  readonly successorPresent: boolean
  readonly summary: Record<string, unknown>
  readonly databases: readonly ArchiveDatabaseEvidence[]
  readonly additional: readonly RequirementEvidence[]
  readonly inventory: RunEvidence['archiveInventory']
  readonly aliasSha: string | null
}): string[] {
  const notes: string[] = []
  if (!input.successorPresent)
    notes.push(
      `${input.runKey}: 未发现 real-self-evidence/successor-records.sqlite；summary.raw.json 的 successor=${String(input.summary['successor'] ?? null)}、successorReqId=${String(input.summary['successorReqId'] ?? null)} → FL-002 未开始。`,
    )
  for (const item of input.additional)
    notes.push(
      `${input.runKey}: ${item.database} 数据库另有需求 ${item.requirementId}（status=${item.status}，created_at=${item.createdAt}），不属于 7 项预期验收需求；无任务/候选/提交记录。`,
    )
  for (const database of input.databases) {
    const before = database.schemaBefore
    const missing: string[] = []
    if (!before.hasCandidateLinks) missing.push('requirement_task_candidate_links')
    if (!before.hasCandidateLineage) missing.push('requirement_candidate_lineage')
    if (!before.hasDiffFilesColumn) missing.push('requirement_task_artifacts.diff_files_json')
    if (!before.hasObservationBatches) missing.push('architecture_observation_batches')
    if (!before.hasTaskChangeEvidence) missing.push('requirement_task_change_evidence')
    if (missing.length > 0)
      notes.push(
        `${input.runKey}/${database.role}: 原始 schema ${before.tables} 表，缺 ${missing.join('、')}；在临时副本上 Database.open 迁移后 ${database.schemaAfter.tables} 表（新增空表/默认列），原始归档未修改。`,
      )
  }
  if (input.inventory.skippedCommitCheckLogs.length > 0)
    notes.push(
      `${input.runKey}: archive.json.skipped 列出 ${input.inventory.skippedCommitCheckLogs.length} 个 commit-check 日志但未归档（real-self-evidence 下无 integrations/ 目录）：${input.inventory.skippedCommitCheckLogs.join('; ')}`,
    )
  if (input.aliasSha !== null)
    notes.push(
      `${input.runKey}: successor-records.sqlite 与 successor-records/projects/m1-self-target/records.sqlite 字节相同（sha256=${input.aliasSha}）；只按 successor-records.sqlite 计一次。`,
    )
  return notes
}

interface RunCollection {
  readonly run: RunEvidence
  readonly databases: readonly ArchiveDatabaseEvidence[]
  readonly notes: readonly string[]
}

function collectRun(
  modules: RecordsModules,
  spec: HistoryRunSpec,
  archivesRoot: string,
  tempRoot: string,
): RunCollection {
  const archiveDir = resolveArchiveDir(archivesRoot, spec.archivePrefix)
  const evidenceDir = join(archiveDir, 'real-self-evidence')
  const container = readJsonObject(join(archiveDir, 'container.json'))
  const realSelfE2e = readJsonObject(join(archiveDir, 'real-self-e2e.json'))
  const summary = pickSummary(readJsonObject(join(evidenceDir, 'summary.raw.json')))
  const archive = readJsonObject(join(evidenceDir, 'archive.json'))
  const inventory = archiveInventoryOf(archive)
  const sourceFiles = [
    'container.json',
    'scenario.json',
    'real-self-e2e.json',
    'real-self-evidence/summary.raw.json',
    'real-self-evidence/archive.json',
  ]
    .map((relativePath) => sourceFileEvidence(archiveDir, relativePath))
    .filter((item): item is ArchiveFileEvidence => item !== null)
  const cutoff = textOrNull(summary['finishedAt']) ?? '9999-12-31T23:59:59.999Z'
  const context: RunContext = {
    runKey: spec.runKey,
    archiveDir,
    skippedCommitCheckLogs: inventory.skippedCommitCheckLogs,
    tempRoot,
    modules,
  }
  const inputs = databasesForRun(archiveDir)
  const collected = inputs.map((input) => collectDatabase(context, input, cutoff))
  const databases = collected.map((item) => item.evidence)
  const additional = collected.flatMap((item) => item.additionalRequirements)
  const aliasPath = join(evidenceDir, 'successor-records/projects/m1-self-target/records.sqlite')
  const successorPath = join(evidenceDir, 'successor-records.sqlite')
  const aliasSha =
    existsSync(aliasPath) &&
    existsSync(successorPath) &&
    sha256File(aliasPath) === sha256File(successorPath)
      ? sha256File(aliasPath)
      : null
  const notes = runNotesOf({
    runKey: spec.runKey,
    successorPresent: inputs.some((input) => input.role === 'successor-records'),
    summary,
    databases,
    additional,
    inventory,
    aliasSha,
  })
  return {
    run: {
      runKey: spec.runKey,
      runNumber: spec.runNumber,
      runId: textOf(container['run']) || basename(archiveDir),
      archiveName: basename(archiveDir),
      archiveDir,
      container,
      realSelfE2e,
      summary,
      archiveInventory: inventory,
      sourceFiles,
      environment: runEnvironmentOf(
        container,
        summary,
        collected.map((item) => item.issueEnvironment).find((item) => item !== null) ?? null,
      ),
      timeWindow: {
        startedAt: textOrNull(summary['startedAt']),
        finishedAt: textOrNull(summary['finishedAt']),
        deliveredAt: textOrNull(summary['deliveredAt']),
        durationSeconds: secondsBetween(
          textOrNull(summary['startedAt']),
          textOrNull(summary['finishedAt']),
        ),
      },
      databases,
      requirements: collected.flatMap((item) => item.requirements),
      additionalRequirements: additional,
      notes,
    },
    databases,
    notes,
  }
}

type RecordsModules = {
  readonly Database: typeof import('../../packages/forgeloop/src/records/db.ts').Database
  readonly taskEvidenceChains: typeof import('../../packages/forgeloop/src/records/architecture-evidence-chain.ts').taskEvidenceChains
  readonly workflowObservationBatches: typeof import('../../packages/forgeloop/src/records/architecture-workflow-observations.ts').workflowObservationBatches
  readonly ArchitectureObservationStore: typeof import('../../packages/forgeloop/src/records/architecture-observations.ts').ArchitectureObservationStore
}

let loadedModules: Promise<RecordsModules> | undefined

function loadRecordsModules(): Promise<RecordsModules> {
  loadedModules ??= (async () => {
    registerHooks({
      resolve(specifier, context, nextResolve) {
        try {
          return nextResolve(specifier, context)
        } catch (error) {
          if (specifier.endsWith('.js')) return nextResolve(specifier.slice(0, -3) + '.ts', context)
          throw error
        }
      },
    })
    const [db, chain, workflow, observations] = await Promise.all([
      import('../../packages/forgeloop/src/records/db.ts'),
      import('../../packages/forgeloop/src/records/architecture-evidence-chain.ts'),
      import('../../packages/forgeloop/src/records/architecture-workflow-observations.ts'),
      import('../../packages/forgeloop/src/records/architecture-observations.ts'),
    ])
    return {
      Database: db.Database,
      taskEvidenceChains: chain.taskEvidenceChains,
      workflowObservationBatches: workflow.workflowObservationBatches,
      ArchitectureObservationStore: observations.ArchitectureObservationStore,
    }
  })()
  return loadedModules
}

function repoRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '../..')
}

function mainWorktreeRoot(root: string): string | null {
  try {
    const common = execFileSync('git', ['rev-parse', '--git-common-dir'], {
      cwd: root,
      encoding: 'utf8',
    }).trim()
    const absolute = resolve(root, common)
    return basename(absolute) === '.git' ? dirname(absolute) : null
  } catch {
    return null
  }
}

export function defaultArchivesRoot(root: string): string {
  const local = join(root, 'reports', 'docker-verification')
  if (existsSync(local)) return local
  const main = mainWorktreeRoot(root)
  if (main !== null) {
    const shared = join(main, 'reports', 'docker-verification')
    if (existsSync(shared)) return shared
  }
  return local
}

function buildDiscrepancies(
  runs: readonly RunEvidence[],
  databases: readonly ArchiveDatabaseEvidence[],
): string[] {
  const discrepancies: string[] = []
  for (const database of databases)
    if (!database.unchanged)
      discrepancies.push(
        `原始 SQLite SHA 发生变化：${database.sourcePath}（before=${database.sha256Before}，after=${database.sha256After}）`,
      )
  for (const run of runs)
    for (const requirement of run.requirements)
      for (const fact of requirement.expectedFacts)
        if (!fact.matched)
          discrepancies.push(
            `${fact.id}: expected ${JSON.stringify(fact.expected)}，actual ${JSON.stringify(fact.actual)}（${fact.claim}）`,
          )
  return discrepancies
}

function buildTopNotes(databases: readonly ArchiveDatabaseEvidence[]): string[] {
  const migrated = databases.filter((item) => item.schemaBefore.tables !== item.schemaAfter.tables)
  return migrated.length === 0
    ? []
    : [
        `原始档案 schema 早于 P0 证据链表：${migrated.length}/${databases.length} 个数据库在临时副本上应用 Database.open 迁移后才可被 taskEvidenceChains 读取；原始归档未改动。`,
      ]
}

export interface CollectOptions {
  readonly archivesRoot?: string
  readonly outputDir?: string
  readonly generatedAt?: string
  readonly keepTemp?: boolean
}

export async function collectHistoryEvidence(
  options: CollectOptions = {},
): Promise<HistoryEvidenceReport> {
  const root = repoRoot()
  const archivesRoot = resolve(options.archivesRoot ?? defaultArchivesRoot(root))
  const outputDir = resolve(
    options.outputDir ?? join(root, 'reports/architecture-mbb-p1/evidence-runs'),
  )
  const generatedAt = options.generatedAt ?? new Date().toISOString()
  if (!existsSync(archivesRoot)) throw new Error('档案根不存在：' + archivesRoot)
  const modules = await loadRecordsModules()
  const tempRoot = mkdtempSync(join(tmpdir(), 'forgeloop-history-evidence-'))
  try {
    const collected = HISTORY_RUNS.map((spec) => collectRun(modules, spec, archivesRoot, tempRoot))
    const runs = collected.map((item) => item.run)
    const databases = collected.flatMap((item) => item.databases)
    const expectedFacts = runs.flatMap((run) =>
      run.requirements.flatMap((requirement) => requirement.expectedFacts),
    )
    const discrepancies = buildDiscrepancies(runs, databases)
    const report: HistoryEvidenceReport = {
      schemaVersion: 1,
      kind: 'forgeloop-architecture-history-evidence',
      generatedAt,
      tool: 'scripts/ts/architecture-history-evidence.ts',
      reproduce: 'node scripts/ts/architecture-history-evidence.ts',
      archivesRoot,
      outputDir,
      archiveIntegrity: {
        allUnchanged: databases.every((item) => item.unchanged),
        databases,
      },
      runs,
      summary: {
        runCount: runs.length,
        databaseCount: databases.length,
        requirementCount: runs.reduce((total, run) => total + run.requirements.length, 0),
        expectedFactCount: expectedFacts.length,
        matchedFactCount: expectedFacts.filter((fact) => fact.matched).length,
        mismatchedFactCount: expectedFacts.filter((fact) => !fact.matched).length,
        archiveShaUnchanged: databases.every((item) => item.unchanged),
        discrepancies,
      },
      notes: buildTopNotes(databases),
    }
    writeEvidence(report)
    return report
  } finally {
    if (options.keepTemp !== true) rmSync(tempRoot, { recursive: true, force: true })
  }
}

function writeEvidence(report: HistoryEvidenceReport): void {
  mkdirSync(report.outputDir, { recursive: true })
  writeFileSync(
    join(report.outputDir, 'history-evidence.json'),
    JSON.stringify(report, null, 2) + '\n',
  )
  writeFileSync(
    join(report.outputDir, 'history-evidence.md'),
    renderHistoryEvidenceMarkdown(report),
  )
  const lines = report.archiveIntegrity.databases.map(
    (database) =>
      `${database.role}\t${database.sha256Before}\t${database.sha256After}\t${database.unchanged}\t${database.sourcePath}`,
  )
  writeFileSync(join(report.outputDir, 'archive-sha256.txt'), lines.join('\n') + '\n')
}

const ATTRIBUTION_TEXT: Record<Attribution, string> = {
  'single-task-direct': '精确直连（singleTaskDirect）',
  'unknown-missing-lineage': '未知（missing-candidate-lineage）',
  'no-final-commit': '无最终提交（no-final-commit）',
  ambiguous: '歧义（ambiguous-final-commit）',
  other: '其他',
}

function cell(value: string): string {
  return value.replaceAll('|', '\\|').replaceAll('\n', ' ')
}

function markdownTable(headers: readonly string[], rows: readonly (readonly string[])[]): string[] {
  return [
    '| ' + headers.map(cell).join(' | ') + ' |',
    '| ' + headers.map(() => '---').join(' | ') + ' |',
    ...rows.map((row) => '| ' + row.map(cell).join(' | ') + ' |'),
  ]
}

function shortSha(sha: string | null): string {
  if (sha === null || sha === '') return '—'
  return sha.length > 12 ? sha.slice(0, 12) + '…' : sha
}

function formatValue(value: ObservationValueSummary): string {
  const ratio =
    value.numerator === null ? '—' : String(value.numerator) + '/' + String(value.denominator)
  return `${value.label}=${String(value.value)} (${ratio})`
}

function previewRow(row: Record<string, unknown>): string {
  const preview: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(row))
    preview[key] =
      typeof value === 'string' && value.length > 400 ? value.slice(0, 400) + '…' : value
  return JSON.stringify(preview)
}

function renderSummaryTable(report: HistoryEvidenceReport): string[] {
  const rows = report.runs.flatMap((run) =>
    run.requirements.map((requirement) => {
      const matched = requirement.expectedFacts.filter((fact) => fact.matched).length
      const total = requirement.expectedFacts.length
      const identities = new Set(requirement.candidates.map((item) => item.candidateSha256)).size
      return [
        run.runKey,
        requirement.label,
        '`' + requirement.requirementId + '`',
        requirement.project,
        requirement.status,
        `${requirement.candidates.length} / ${identities}`,
        String(requirement.tasks.length),
        `${requirement.attempts.length}（${requirement.attempts.filter((a) => a.verdict === 'block').length}）`,
        shortSha(requirement.commits[0]?.commitSha ?? null),
        String(requirement.commits[0]?.files.length ?? '—'),
        ATTRIBUTION_TEXT[requirement.chainAttribution],
        `${matched}/${total}${matched === total ? ' ✅' : ' ❌'}`,
      ]
    }),
  )
  return markdownTable(
    [
      '运行',
      '需求',
      '需求 ID',
      '项目',
      '状态',
      '候选记录 / 身份',
      '任务',
      '验证尝试（block）',
      '最终提交',
      '文件',
      '任务归属',
      '预期事实',
    ],
    rows,
  )
}

function renderIntegrityTable(report: HistoryEvidenceReport): string[] {
  return markdownTable(
    [
      '运行',
      '数据库',
      '相对路径',
      '字节',
      'SHA-256（读取前 = 读取后）',
      '未变',
      'WAL 字节',
      'SHM 字节',
      '表数（迁移前→后）',
    ],
    report.archiveIntegrity.databases.map((database) => [
      database.runKey,
      database.role,
      '`' + database.relativePath + '`',
      String(database.bytes),
      '`' + database.sha256Before + '`',
      database.unchanged ? '✅ 相同' : '❌ 改变',
      database.walBytes === null ? '—' : String(database.walBytes),
      database.shmBytes === null ? '—' : String(database.shmBytes),
      `${database.schemaBefore.tables} → ${database.schemaAfter.tables}`,
    ]),
  )
}

function renderRunHeader(run: RunEvidence): string[] {
  const env = run.environment
  const lines = [
    `### ${run.runKey} · ${run.runId}`,
    '',
    `- 档案目录：\`${run.archiveDir}\``,
    `- 容器：exitCode=${String(env.exitCode)}；image=\`${String(env.image)}\`；baseImage=\`${String(env.baseImage)}\`；sourceSha256=\`${String(env.sourceSha256)}\``,
    `- 时间窗口：\`${String(run.timeWindow.startedAt)}\` → \`${String(run.timeWindow.finishedAt)}\`（${String(run.timeWindow.durationSeconds)}s）；deliveredAt=\`${String(run.timeWindow.deliveredAt)}\``,
    `- 版本/环境线索：pluginVersion=${String(env.pluginVersion)}；pluginTarballSha256=\`${String(env.pluginTarballSha256)}\`；baselineCommit=\`${String(env.baselineCommit)}\`；platform=${String(env.platform)}；nodeVersion=${String(env.nodeVersion)}；hostname=${String(env.hostname)}；pid=${String(env.pid)}`,
    `- 交付回执 real-self-e2e.json：reqId=${String(run.realSelfE2e['reqId'] ?? '—')}；values=${JSON.stringify(run.realSelfE2e['values'] ?? null)}；failures=${JSON.stringify(run.realSelfE2e['failures'] ?? [])}；intentState=${String(run.realSelfE2e['intentState'] ?? '—')}`,
    `- archive.json：files=${run.archiveInventory.files}；skipped=${run.archiveInventory.skipped}；skipped commit-check 日志=${run.archiveInventory.skippedCommitCheckLogs.length}`,
    `- 数据库：${run.databases.map((database) => `${database.role} → \`${database.relativePath}\`（${database.bytes} 字节，${database.unchanged ? 'SHA 未变' : 'SHA 改变'}）`).join('；')}`,
  ]
  for (const note of run.notes) lines.push('- 说明：' + note)
  lines.push('')
  return lines
}

function renderFactTable(requirement: RequirementEvidence): string[] {
  return markdownTable(
    ['#', '预期事实', '期望', '实际', '结果', '原始查询'],
    requirement.expectedFacts.map((fact, index) => [
      String(index + 1),
      fact.claim,
      '`' + String(fact.expected) + '`',
      '`' + String(fact.actual) + '`',
      fact.matched ? '✅ 匹配' : '❌ 不匹配',
      Object.keys(fact.evidence.rows).join(', '),
    ]),
  )
}

function renderRawEvidence(requirement: RequirementEvidence): string[] {
  const lines: string[] = []
  const seen = new Set<string>()
  for (const fact of requirement.expectedFacts) {
    for (const queryId of Object.keys(fact.evidence.rows)) {
      if (seen.has(queryId)) continue
      seen.add(queryId)
      const result = requirement.raw[queryId]
      if (result === undefined) continue
      const sql = result.sql.replaceAll(/\s+/g, ' ')
      lines.push(`- \`${queryId}\`（${result.rows.length} 行）：\`${sql}\``)
      for (const row of result.rows.slice(0, 8)) lines.push('  - ' + previewRow(row))
      if (result.rows.length > 8) lines.push(`  - …其余 ${result.rows.length - 8} 行见 JSON`)
    }
  }
  return lines
}

function renderViews(requirement: RequirementEvidence): string[] {
  if (requirement.observationViews.length === 0) return []
  const rows = requirement.observationViews.map((view) => [
    view.key,
    view.state,
    view.status,
    String(view.samples),
    view.values.map(formatValue).join('；'),
    view.exclusions.map((item) => `${item.reason}×${item.count}`).join(', ') || '—',
  ])
  return [
    '',
    '观察视图（现有 workflowObservationBatches / ArchitectureObservationStore.read）：',
    '',
    ...markdownTable(['指标', 'state', 'status', 'samples', '值', 'exclusions'], rows),
  ]
}

function renderRequirement(requirement: RequirementEvidence): string[] {
  const identities = new Set(requirement.candidates.map((item) => item.candidateSha256))
  const blocked = requirement.attempts.filter((attempt) => attempt.verdict === 'block').length
  const status =
    requirement.status +
    (requirement.blockedReason === '' ? '' : '；blocked_reason：' + requirement.blockedReason)
  const lines = [
    `#### ${requirement.label} · \`${requirement.requirementId}\` · ${requirement.project} · ${requirement.database}`,
    '',
    `- 状态：${status}`,
    `- 需求时间窗口：\`${requirement.timeWindow.from}\` → \`${requirement.timeWindow.to}\``,
    `- 候选：${requirement.candidates.length} 条记录 / ${identities.size} 个身份` +
      (identities.size === 0
        ? ''
        : '：' + [...identities].map((sha) => '`' + sha + '`').join('、')),
    `- 任务：${requirement.tasks.length === 0 ? '无' : requirement.tasks.map((task) => `${task.taskId}（${String(task.state)}，${String(task.executedSeconds)}s，artifact diff=${shortSha(task.artifactCandidateSha256)}）`).join('；')}`,
    `- 验证尝试：${requirement.attempts.length} 次（block ${blocked}）：${requirement.attempts.map((attempt) => attempt.verdict).join(' → ')}；finalAttemptVerdict=${String(requirement.finalAttemptVerdict)}；requirement_verifications.verdict=${String(requirement.verificationVerdict)}`,
    `- 终审：${requirement.businessReviews.length === 0 ? '无' : requirement.businessReviews.map((review) => review.verdict + '@' + review.reviewedAt).join(' → ')}`,
    `- 提交：${requirement.commits.length === 0 ? '无（requirement_commits 0 行）' : requirement.commits.map((commit) => `\`${commit.commitSha}\`（${commit.files.length} 文件：${commit.files.join('、')}）`).join('；')}`,
    `- 证据链：${requirement.chains.map((chain) => `${chain.taskId} → ${shortSha(chain.linkedCandidateSha256)} → ${shortSha(chain.commitSha)}；singleTaskDirect=${chain.singleTaskDirect}；reasons=[${chain.reasons.join(', ')}]`).join('；')}`,
    `- 归属判定：${ATTRIBUTION_TEXT[requirement.chainAttribution]}`,
  ]
  for (const note of requirement.notes) lines.push('- 说明：' + note)
  lines.push(
    '',
    '**预期事实核验**',
    '',
    ...renderFactTable(requirement),
    '',
    '**原始查询行证据**',
    '',
    ...renderRawEvidence(requirement),
    ...renderViews(requirement),
    '',
  )
  return lines
}

function renderRun(run: RunEvidence): string[] {
  const lines = renderRunHeader(run)
  for (const requirement of run.requirements) lines.push(...renderRequirement(requirement))
  for (const requirement of run.additionalRequirements) {
    lines.push(
      `#### 额外需求 · \`${requirement.requirementId}\` · ${requirement.project} · ${requirement.database}`,
      '',
      `- 状态：${requirement.status}；created_at=${requirement.createdAt}`,
      '- 不属于 7 项预期验收需求；无任务、候选、提交记录。',
      '',
    )
  }
  return lines
}

export function renderHistoryEvidenceMarkdown(report: HistoryEvidenceReport): string {
  const summary = report.summary
  const lines = [
    '# MBB P0.5 · run-84..87 真实历史实验证据核验',
    '',
    `- 生成时间：${report.generatedAt}`,
    `- 入口：\`${report.reproduce}\``,
    `- 档案根：\`${report.archivesRoot}\``,
    `- 输出目录：\`${report.outputDir}\``,
    `- 结果：${summary.runCount} 个运行 / ${summary.databaseCount} 个 SQLite / ${summary.requirementCount} 个验收需求 / ${summary.expectedFactCount} 项预期事实，匹配 ${summary.matchedFactCount}，未匹配 ${summary.mismatchedFactCount}；原始 SQLite SHA 前后一致：${summary.archiveShaUnchanged}`,
    '',
    '## 方法',
    '',
    '1. 对每个运行的 SQLite 复制到临时目录（同时复制存在的 `-wal` / `-shm`）；原始归档只做哈希与复制，不打开写入。',
    '2. 在临时副本上以 `Database.open` 应用当前 schema 迁移，再调用现有 `taskEvidenceChains`、`workflowObservationBatches` 与 `ArchitectureObservationStore.read`；原始归档的 schema 早于 P0 证据链表时，新增表/列只出现在副本上。',
    '3. 逐条预期事实从原始表行核对；不一致逐项列入“差异与说明”。',
    '4. 读取后再次计算原始 SQLite 的 SHA-256，与读取前比较。',
    '',
    '## 1. 预期事实总览',
    '',
    ...renderSummaryTable(report),
    '',
    '## 2. 档案完整性',
    '',
    ...renderIntegrityTable(report),
    '',
    '## 3. 逐运行与逐需求证据',
    '',
  ]
  for (const run of report.runs) lines.push(...renderRun(run))
  lines.push('## 4. 差异与说明', '')
  if (summary.discrepancies.length === 0)
    lines.push('- 预期事实全部匹配；未发现预期与原始记录的差异。')
  for (const discrepancy of summary.discrepancies) lines.push('- ❌ ' + discrepancy)
  for (const note of report.notes) lines.push('- ' + note)
  for (const run of report.runs) for (const note of run.notes) lines.push('- ' + note)
  lines.push(
    '',
    '## 5. 复跑',
    '',
    '```bash',
    'node scripts/ts/architecture-history-evidence.ts',
    '```',
    '',
  )
  return lines.join('\n')
}

function parseCli(argv: readonly string[]): CollectOptions | null {
  const options: { archivesRoot?: string; outputDir?: string } = {}
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--help' || arg === '-h') {
      process.stdout.write(
        '用法：node scripts/ts/architecture-history-evidence.ts [--archives <dir>] [--out <dir>]\n',
      )
      return null
    }
    if (arg === '--archives' || arg === '--out') {
      const value = argv[index + 1]
      if (value === undefined) throw new Error(arg + ' 缺少参数值')
      if (arg === '--archives') options.archivesRoot = value
      else options.outputDir = value
      index += 1
      continue
    }
    throw new Error('未知参数：' + String(arg))
  }
  return options
}

async function main(): Promise<void> {
  const options = parseCli(process.argv.slice(2))
  if (options === null) return
  const report = await collectHistoryEvidence(options)
  const summary = report.summary
  process.stdout.write(
    `[architecture-history-evidence] 运行 ${summary.runCount}，需求 ${summary.requirementCount}，预期事实 ${summary.matchedFactCount}/${summary.expectedFactCount} 匹配，SQLite SHA 未变=${summary.archiveShaUnchanged}；输出：${report.outputDir}\n`,
  )
  for (const discrepancy of summary.discrepancies)
    process.stderr.write('[architecture-history-evidence] 差异：' + discrepancy + '\n')
  if (summary.mismatchedFactCount > 0 || !summary.archiveShaUnchanged) process.exitCode = 1
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  await main()
}
