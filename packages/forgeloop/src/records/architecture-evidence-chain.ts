import type { DatabaseSync } from 'node:sqlite'
import { asRecord } from '../domain/json.js'

export interface TaskEvidenceChain {
  readonly id: string
  readonly requirementId: string
  readonly planVersion: number
  readonly taskId: string
  readonly at: string
  readonly requirementStatus: string
  readonly taskDiffSha256: string
  readonly baselineCommit: string
  readonly files: readonly string[]
  readonly runSeconds: number | null
  readonly runAt: string | null
  readonly singleTaskDirect: boolean
  readonly linkedCandidateSha256: string | null
  readonly commitSha: string | null
  readonly commitFiles: readonly string[]
  readonly reasons: readonly string[]
}

export interface TaskEvidenceScope {
  readonly project: string
  readonly from: string | null
  readonly to: string
  readonly commit?: string | null
}

type Row = Record<string, unknown>
type Candidate = {
  readonly candidateSha256: string
  readonly diffSha256: string
  readonly requirementVersion: number
  readonly baselineCommit: string
}
type Commit = {
  readonly candidateSha256: string
  readonly commitSha: string
  readonly files: readonly string[]
  readonly committedAt: number
}
type Plan = { readonly requirementVersion: number | null; readonly taskIds: readonly string[] }
type Loaded = {
  readonly statuses: Map<string, string>
  readonly plans: Map<string, Plan>
  readonly artifacts: Map<string, Row>
  readonly evidence: Map<string, Row>
  readonly runs: Map<string, Row>
  readonly candidates: Map<string, readonly Candidate[]>
  readonly links: Map<string, readonly Row[]>
  readonly lineage: Map<string, readonly Row[]>
  readonly commits: Map<string, readonly Commit[]>
  readonly artifactCounts: Map<string, number>
}

const sha64 = /^[a-f0-9]{64}$/
const shaAny = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function number(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function key(requirementId: unknown, planVersion: unknown, taskId?: unknown): string {
  return taskId === undefined
    ? text(requirementId) + '|' + String(number(planVersion))
    : text(requirementId) + '|' + String(number(planVersion)) + '|' + text(taskId)
}

function millis(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

function iso(value: number): string {
  return new Date(value).toISOString()
}

function rowsOf(value: readonly unknown[]): Row[] {
  return value.flatMap((item) => {
    const row = asRecord(item)
    return row === undefined ? [] : [row]
  })
}

function filesOf(raw: unknown): readonly string[] {
  if (typeof raw !== 'string') return []
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) && parsed.every((item: unknown) => typeof item === 'string')
      ? parsed
      : []
  } catch {
    return []
  }
}

function parsePlan(raw: unknown): Plan {
  if (typeof raw !== 'string') return { requirementVersion: null, taskIds: [] }
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return { requirementVersion: null, taskIds: [] }
  }
  const plan = asRecord(value)
  const version = plan?.['requirement_version']
  const tasks = plan?.['tasks']
  return {
    requirementVersion: typeof version === 'number' ? version : null,
    taskIds: Array.isArray(tasks)
      ? tasks.flatMap((task: unknown) => {
          const id = asRecord(task)?.['task_id']
          return typeof id === 'string' ? [id] : []
        })
      : [],
  }
}

function joined(db: DatabaseSync, project: string, table: string, columns: string): Row[] {
  const selected = columns
    .split(',')
    .map((column) => 't.' + column.trim())
    .join(', ')
  return rowsOf(
    db
      .prepare(
        `SELECT ${selected} FROM ${table} t JOIN requirements r ON r.req_id = t.req_id WHERE r.project = ?`,
      )
      .all(project),
  )
}

function firstBy(rows: readonly Row[], keyOf: (row: Row) => string): Map<string, Row> {
  const result = new Map<string, Row>()
  for (const row of rows) {
    const id = keyOf(row)
    if (!result.has(id)) result.set(id, row)
  }
  return result
}

function groupBy(rows: readonly Row[], keyOf: (row: Row) => string): Map<string, Row[]> {
  const result = new Map<string, Row[]>()
  for (const row of rows) {
    const id = keyOf(row)
    result.set(id, [...(result.get(id) ?? []), row])
  }
  return result
}

function taskKey(row: Row): string {
  return key(row['req_id'], row['plan_version'], row['task_id'])
}

function planKey(row: Row): string {
  return key(row['req_id'], row['plan_version'])
}

function loadCandidates(db: DatabaseSync, project: string): Map<string, readonly Candidate[]> {
  const result = new Map<string, Candidate[]>()
  for (const row of joined(
    db,
    project,
    'requirement_code_candidates',
    `req_id, plan_version, candidate_sha256, requirement_version, baseline_commit, diff_sha256`,
  )) {
    const candidate: Candidate = {
      candidateSha256: text(row['candidate_sha256']),
      diffSha256: text(row['diff_sha256']),
      requirementVersion: number(row['requirement_version']),
      baselineCommit: text(row['baseline_commit']),
    }
    const id = planKey(row)
    const list = result.get(id) ?? []
    if (!list.some(({ candidateSha256 }) => candidateSha256 === candidate.candidateSha256))
      result.set(id, [...list, candidate])
  }
  return result
}

function loadCommits(db: DatabaseSync, project: string): Map<string, readonly Commit[]> {
  const result = new Map<string, Commit[]>()
  for (const row of joined(
    db,
    project,
    'requirement_commits',
    'req_id, plan_version, candidate_sha256, commit_sha, files_json, committed_at',
  )) {
    const committedAt = millis(row['committed_at'])
    if (committedAt === null) continue
    const id = planKey(row)
    const commit: Commit = {
      candidateSha256: text(row['candidate_sha256']),
      commitSha: text(row['commit_sha']),
      files: filesOf(row['files_json']),
      committedAt,
    }
    result.set(id, [...(result.get(id) ?? []), commit])
  }
  return result
}

function loadProject(db: DatabaseSync, project: string): Loaded {
  const statuses = new Map(
    rowsOf(
      db.prepare('SELECT req_id, status FROM requirements WHERE project = ?').all(project),
    ).map((row) => [text(row['req_id']), text(row['status'])]),
  )
  const plans = new Map(
    joined(db, project, 'requirement_task_plans', 'req_id, plan_version, plan').map((row) => [
      planKey(row),
      parsePlan(row['plan']),
    ]),
  )
  const artifacts = firstBy(
    joined(
      db,
      project,
      'requirement_task_artifacts',
      `req_id, plan_version, task_id, candidate_sha256, test_evidence_sha256, review_sha256,
       authorization_source, recorded_at, diff_files_json`,
    ),
    taskKey,
  )
  const evidence = firstBy(
    joined(
      db,
      project,
      'requirement_task_evidence',
      'req_id, plan_version, task_id, baseline_commit, recorded_at',
    ),
    taskKey,
  )
  const runs = firstBy(
    joined(
      db,
      project,
      'requirement_task_runs',
      'req_id, plan_version, task_id, state, executed_seconds, updated_at',
    ),
    taskKey,
  )
  const links = groupBy(
    joined(
      db,
      project,
      'requirement_task_candidate_links',
      `req_id, plan_version, task_id, task_diff_sha256, candidate_sha256, relation,
       requirement_version, baseline_commit, created_at`,
    ),
    taskKey,
  )
  const lineage = groupBy(
    joined(
      db,
      project,
      'requirement_candidate_lineage',
      `req_id, plan_version, predecessor_candidate_sha256, successor_candidate_sha256,
       relation, requirement_version, baseline_commit, source, created_at`,
    ),
    planKey,
  )
  const artifactCounts = new Map<string, number>()
  for (const id of artifacts.keys()) {
    const prefix = id.split('|').slice(0, 2).join('|')
    artifactCounts.set(prefix, (artifactCounts.get(prefix) ?? 0) + 1)
  }
  return {
    statuses,
    plans,
    artifacts,
    evidence,
    runs,
    candidates: loadCandidates(db, project),
    links,
    lineage,
    commits: loadCommits(db, project),
    artifactCounts,
  }
}

function inWindow(at: number | null, from: number | null, to: number): boolean {
  return at !== null && at <= to && (from === null || at >= from)
}

type Resolution = {
  readonly linkedCandidateSha256: string | null
  readonly commitSha: string | null
  readonly commitFiles: readonly string[]
  readonly singleTaskDirect: boolean
  readonly reasons: readonly string[]
}

function emptyResolution(): Resolution {
  return {
    linkedCandidateSha256: null,
    commitSha: null,
    commitFiles: [],
    singleTaskDirect: false,
    reasons: [],
  }
}

function candidateFailure(
  candidate: Candidate,
  planVersion: number | null,
  baseline: string,
): string | null {
  if (planVersion !== null && candidate.requirementVersion !== planVersion)
    return 'wrong-requirement-version'
  if (baseline !== '' && candidate.baselineCommit !== baseline) return 'baseline-mismatch'
  return null
}

type Start = {
  readonly identities: Set<string>
  readonly legacy: boolean
  readonly blockers: Set<string>
}

function linkOutcome(
  link: Row,
  input: {
    readonly taskDiff: string
    readonly planVersion: number | null
    readonly baseline: string
    readonly byIdentity: ReadonlyMap<string, Candidate>
  },
): { readonly identity?: string; readonly blocker?: string } {
  if (text(link['task_diff_sha256']) !== input.taskDiff) return {}
  if (input.planVersion !== null && number(link['requirement_version']) !== input.planVersion)
    return { blocker: 'wrong-requirement-version' }
  if (input.baseline !== '' && text(link['baseline_commit']) !== input.baseline)
    return { blocker: 'baseline-mismatch' }
  const candidate = input.byIdentity.get(text(link['candidate_sha256']))
  if (candidate === undefined) return { blocker: 'invalid-task-link' }
  const failure = candidateFailure(candidate, input.planVersion, input.baseline)
  if (failure !== null) return { blocker: failure }
  if (text(link['relation']) === 'direct' && candidate.diffSha256 !== input.taskDiff)
    return { blocker: 'invalid-task-link' }
  return { identity: candidate.candidateSha256 }
}

function startIdentities(input: {
  readonly taskDiff: string
  readonly planVersion: number | null
  readonly baseline: string
  readonly candidates: readonly Candidate[]
  readonly links: readonly Row[]
  readonly commits: readonly Commit[]
  readonly toMs: number
}): Start {
  const byIdentity = new Map(input.candidates.map((item) => [item.candidateSha256, item]))
  const identities = new Set<string>()
  const blockers = new Set<string>()
  for (const link of input.links) {
    const outcome = linkOutcome(link, {
      taskDiff: input.taskDiff,
      planVersion: input.planVersion,
      baseline: input.baseline,
      byIdentity,
    })
    if (outcome.blocker !== undefined) blockers.add(outcome.blocker)
    if (outcome.identity !== undefined) identities.add(outcome.identity)
  }
  if (identities.size === 0) {
    for (const candidate of input.candidates) {
      if (candidate.diffSha256 !== input.taskDiff) continue
      const failure = candidateFailure(candidate, input.planVersion, input.baseline)
      if (failure !== null) blockers.add(failure)
      else identities.add(candidate.candidateSha256)
    }
  }
  if (identities.size === 0) {
    const legacy = input.commits.some(
      (commit) => commit.candidateSha256 === input.taskDiff && commit.committedAt <= input.toMs,
    )
    if (legacy) {
      identities.add(input.taskDiff)
      return { identities, legacy: true, blockers }
    }
  }
  return { identities, legacy: false, blockers }
}

function followLineage(input: {
  readonly start: Start
  readonly planVersion: number | null
  readonly baseline: string
  readonly candidates: readonly Candidate[]
  readonly lineage: readonly Row[]
}): Set<string> {
  const byIdentity = new Map(input.candidates.map((item) => [item.candidateSha256, item]))
  const visited = new Set(input.start.identities)
  const queue = [...input.start.identities]
  while (queue.length > 0) {
    const current = queue.shift()
    if (current === undefined) continue
    for (const row of input.lineage) {
      if (text(row['predecessor_candidate_sha256']) !== current) continue
      if (input.planVersion !== null && number(row['requirement_version']) !== input.planVersion)
        continue
      if (input.baseline !== '' && text(row['baseline_commit']) !== input.baseline) continue
      const successor = text(row['successor_candidate_sha256'])
      if (visited.has(successor)) continue
      const candidate = byIdentity.get(successor)
      if (candidate === undefined) continue
      if (candidateFailure(candidate, input.planVersion, input.baseline) !== null) continue
      visited.add(successor)
      queue.push(successor)
    }
  }
  return visited
}

function resolveCommit(input: {
  readonly taskDiff: string
  readonly plan: Plan | undefined
  readonly start: Start
  readonly visited: ReadonlySet<string>
  readonly commits: readonly Commit[]
  readonly candidates: readonly Candidate[]
  readonly toMs: number
  readonly artifactCount: number
}): Resolution {
  const eligible = input.commits.filter(
    (commit) => input.visited.has(commit.candidateSha256) && commit.committedAt <= input.toMs,
  )
  const distinct = new Map(eligible.map((commit) => [commit.commitSha, commit]))
  if (distinct.size > 1) return { ...emptyResolution(), reasons: ['ambiguous-final-commit'] }
  const commit = [...distinct.values()][0]
  if (commit === undefined) {
    const anyCommit = input.commits.some((item) => item.committedAt <= input.toMs)
    return {
      ...emptyResolution(),
      reasons: [anyCommit ? 'missing-candidate-lineage' : 'no-final-commit'],
    }
  }
  const candidate = input.candidates.find((item) => item.candidateSha256 === commit.candidateSha256)
  const singleTaskScope =
    input.plan !== undefined ? input.plan.taskIds.length === 1 : input.artifactCount === 1
  const singleTaskDirect =
    singleTaskScope &&
    input.start.identities.size === 1 &&
    input.visited.size === 1 &&
    (input.start.legacy || (candidate?.diffSha256 ?? '') === input.taskDiff)
  return {
    linkedCandidateSha256: commit.candidateSha256,
    commitSha: commit.commitSha,
    commitFiles: commit.files,
    singleTaskDirect,
    reasons: [],
  }
}

function evidenceComplete(artifact: Row, baseline: string): boolean {
  return (
    sha64.test(text(artifact['test_evidence_sha256'])) &&
    sha64.test(text(artifact['review_sha256'])) &&
    text(artifact['authorization_source']).trim() !== '' &&
    shaAny.test(baseline)
  )
}

function preliminaryReasons(
  artifact: Row | undefined,
  artifactIn: boolean,
  baseline: string,
): { readonly reasons: string[]; readonly usable: boolean } {
  const reasons: string[] = []
  if (artifact !== undefined && !artifactIn) reasons.push('post-cutoff-artifact')
  if (artifact !== undefined && !evidenceComplete(artifact, baseline))
    reasons.push('incomplete-evidence')
  if (artifact === undefined || !artifactIn) reasons.push('no-artifact')
  return { reasons, usable: artifact !== undefined && artifactIn }
}

function resolveTask(input: {
  readonly id: string
  readonly loaded: Loaded
  readonly planVersion: number
  readonly plan: Plan | undefined
  readonly artifact: Row | undefined
  readonly artifactIn: boolean
  readonly baseline: string
  readonly taskDiff: string
  readonly toMs: number
}): Resolution {
  const preliminary = preliminaryReasons(input.artifact, input.artifactIn, input.baseline)
  const reasons = new Set(preliminary.reasons)
  if (!preliminary.usable) return { ...emptyResolution(), reasons: [...reasons] }
  if (!sha64.test(input.taskDiff)) {
    reasons.add('invalid-task-diff')
    return { ...emptyResolution(), reasons: [...reasons] }
  }
  const planVersionValue = input.plan?.requirementVersion ?? null
  const candidates =
    input.loaded.candidates.get(key(input.id.split('|')[0], input.planVersion)) ?? []
  const commits = input.loaded.commits.get(key(input.id.split('|')[0], input.planVersion)) ?? []
  const start = startIdentities({
    taskDiff: input.taskDiff,
    planVersion: planVersionValue,
    baseline: input.baseline,
    candidates,
    links: (input.loaded.links.get(input.id) ?? []).filter(
      (row) => text(row['task_diff_sha256']) === input.taskDiff,
    ),
    commits,
    toMs: input.toMs,
  })
  if (start.identities.size === 0) {
    for (const blocker of start.blockers) reasons.add(blocker)
    if (start.blockers.size === 0) reasons.add('no-linked-candidate')
    if (!commits.some((commit) => commit.committedAt <= input.toMs)) reasons.add('no-final-commit')
    return { ...emptyResolution(), reasons: [...reasons] }
  }
  const visited = followLineage({
    start,
    planVersion: planVersionValue,
    baseline: input.baseline,
    candidates,
    lineage: input.loaded.lineage.get(key(input.id.split('|')[0], input.planVersion)) ?? [],
  })
  const resolution = resolveCommit({
    taskDiff: input.taskDiff,
    plan: input.plan,
    start,
    visited,
    commits,
    candidates,
    toMs: input.toMs,
    artifactCount:
      input.loaded.artifactCounts.get(key(input.id.split('|')[0], input.planVersion)) ?? 0,
  })
  for (const reason of resolution.reasons) reasons.add(reason)
  return { ...resolution, reasons: [...reasons] }
}

function chainOf(
  id: string,
  loaded: Loaded,
  input: { readonly at: number; readonly toMs: number; readonly artifactIn: boolean },
): TaskEvidenceChain {
  const [requirementId = '', planPart = '0', taskId = ''] = id.split('|')
  const planVersion = Number(planPart)
  const plan = loaded.plans.get(key(requirementId, planVersion))
  const artifact = loaded.artifacts.get(id)
  const baseline = text(loaded.evidence.get(id)?.['baseline_commit'])
  const taskDiff = text(artifact?.['candidate_sha256'])
  const resolution = resolveTask({
    id,
    loaded,
    planVersion,
    plan,
    artifact,
    artifactIn: input.artifactIn,
    baseline,
    taskDiff,
    toMs: input.toMs,
  })
  const run = loaded.runs.get(id)
  const runAtValue = run === undefined ? null : millis(run['updated_at'])
  return {
    id: requirementId + '/' + String(planVersion) + '/' + taskId,
    requirementId,
    planVersion,
    taskId,
    at: iso(input.at),
    requirementStatus: loaded.statuses.get(requirementId) ?? '',
    taskDiffSha256: taskDiff,
    baselineCommit: baseline,
    files: filesOf(artifact?.['diff_files_json']),
    runSeconds:
      run !== undefined && typeof run['executed_seconds'] === 'number'
        ? run['executed_seconds']
        : null,
    runAt: runAtValue === null ? null : iso(runAtValue),
    singleTaskDirect: resolution.singleTaskDirect,
    linkedCandidateSha256: resolution.linkedCandidateSha256,
    commitSha: resolution.commitSha,
    commitFiles: resolution.commitFiles,
    reasons: resolution.reasons,
  }
}

export function taskEvidenceChains(
  db: DatabaseSync,
  scope: TaskEvidenceScope,
): readonly TaskEvidenceChain[] {
  const fromMs = scope.from === null ? null : millis(scope.from)
  const toMs = millis(scope.to)
  if (toMs === null) throw new Error('任务证据窗口缺少有效的截止时间')
  const loaded = loadProject(db, scope.project)
  const result: TaskEvidenceChain[] = []
  for (const id of new Set([...loaded.artifacts.keys(), ...loaded.runs.keys()])) {
    const artifactAt = millis(loaded.artifacts.get(id)?.['recorded_at'])
    const runAt = millis(loaded.runs.get(id)?.['updated_at'])
    const artifactIn = inWindow(artifactAt, fromMs, toMs)
    if (!artifactIn && !inWindow(runAt, fromMs, toMs)) continue
    const at = artifactIn ? artifactAt : runAt
    if (at === null) continue
    result.push(chainOf(id, loaded, { at, toMs, artifactIn }))
  }
  result.sort((left, right) => left.at.localeCompare(right.at) || left.id.localeCompare(right.id))
  return scope.commit === undefined || scope.commit === null
    ? result
    : result.filter((chain) => chain.commitSha === scope.commit)
}
