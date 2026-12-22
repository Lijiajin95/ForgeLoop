import type { DatabaseSync } from 'node:sqlite'
import type { TaskArtifact } from '../domain/work.js'
import { num, text, type RequirementEvidence } from './rows.js'

function parseFileList(raw: string): readonly string[] {
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) && parsed.every((item: unknown) => typeof item === 'string')
      ? parsed
      : []
  } catch {
    return []
  }
}

export interface TaskChangeEvidenceInput {
  readonly requirementId: string
  readonly planVersion: number
  readonly taskId: string
  readonly candidateSha256: string
  readonly taskDiffSha256: string
  readonly candidateDiffSha256: string
  readonly level: 'diff' | 'file' | 'unknown'
  readonly state: 'full' | 'partial' | 'overwritten' | 'removed' | 'unknown'
  readonly filesTotal: number
  readonly filesRetained: number
  readonly addedTotal: number
  readonly addedRetained: number
  readonly details: string
  readonly algorithmVersion: string
  readonly recordedAt: string
}

export interface CandidateIdentityInput {
  readonly requirementId: string
  readonly planVersion: number
  readonly requirementVersion: number
  readonly baselineCommit: string
  readonly candidateSha256: string
  readonly diffSha256: string
  readonly createdAt: string
  readonly tasks: readonly {
    readonly taskId: string
    readonly taskDiffSha256: string
    readonly relation: 'direct' | 'integration'
    readonly retention: {
      readonly level: 'diff' | 'file' | 'unknown'
      readonly state: 'full' | 'partial' | 'overwritten' | 'removed' | 'unknown'
      readonly filesTotal: number
      readonly filesRetained: number
      readonly addedTotal: number
      readonly addedRetained: number
      readonly details: string
      readonly algorithmVersion: string
    }
  }[]
  readonly lineage?: {
    readonly predecessorCandidateSha256: string
    readonly relation: 'repair' | 'reverify'
    readonly source: string
  }
}

export class TaskEvidenceStore {
  constructor(private readonly db: DatabaseSync) {}

  recordTaskArtifact(artifact: TaskArtifact): void {
    this.db
      .prepare(
        `INSERT INTO requirement_task_artifacts
          (req_id, plan_version, task_id, candidate_sha256, test_evidence_sha256, review_sha256,
           acceptance, authorization_source, recorded_at, diff_files_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(req_id, plan_version, task_id) DO UPDATE SET
           candidate_sha256 = excluded.candidate_sha256,
           test_evidence_sha256 = excluded.test_evidence_sha256,
           review_sha256 = excluded.review_sha256,
           acceptance = excluded.acceptance,
           authorization_source = excluded.authorization_source,
           recorded_at = excluded.recorded_at,
           diff_files_json = excluded.diff_files_json`,
      )
      .run(
        artifact.requirementId,
        artifact.planVersion,
        artifact.taskId,
        artifact.candidateSha256,
        artifact.testEvidenceSha256,
        artifact.reviewSha256,
        artifact.acceptance,
        artifact.authorizationSource,
        artifact.recordedAt,
        JSON.stringify(artifact.diffFiles ?? []),
      )
  }

  recordTaskCandidateLink(input: {
    readonly requirementId: string
    readonly planVersion: number
    readonly taskId: string
    readonly taskDiffSha256: string
    readonly candidateSha256: string
    readonly relation: 'direct' | 'integration'
    readonly requirementVersion: number
    readonly baselineCommit: string
    readonly createdAt: string
  }): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO requirement_task_candidate_links
          (req_id, plan_version, task_id, task_diff_sha256, candidate_sha256, relation,
           requirement_version, baseline_commit, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.requirementId,
        input.planVersion,
        input.taskId,
        input.taskDiffSha256,
        input.candidateSha256,
        input.relation,
        input.requirementVersion,
        input.baselineCommit,
        input.createdAt,
      )
  }

  taskCandidateLinks(reqId: string, planVersion: number, taskId?: string) {
    const rows =
      taskId === undefined
        ? this.db
            .prepare(
              `SELECT * FROM requirement_task_candidate_links
               WHERE req_id = ? AND plan_version = ? ORDER BY task_id, created_at, candidate_sha256`,
            )
            .all(reqId, planVersion)
        : this.db
            .prepare(
              `SELECT * FROM requirement_task_candidate_links
               WHERE req_id = ? AND plan_version = ? AND task_id = ?
               ORDER BY created_at, candidate_sha256`,
            )
            .all(reqId, planVersion, taskId)
    return rows.map((row) => ({
      requirementId: text(row, 'req_id'),
      planVersion: num(row, 'plan_version'),
      taskId: text(row, 'task_id'),
      taskDiffSha256: text(row, 'task_diff_sha256'),
      candidateSha256: text(row, 'candidate_sha256'),
      relation: text(row, 'relation') === 'direct' ? ('direct' as const) : ('integration' as const),
      requirementVersion: num(row, 'requirement_version'),
      baselineCommit: text(row, 'baseline_commit'),
      createdAt: text(row, 'created_at'),
    }))
  }

  recordCandidateLineage(input: {
    readonly requirementId: string
    readonly planVersion: number
    readonly predecessorCandidateSha256: string
    readonly successorCandidateSha256: string
    readonly relation: 'repair' | 'reverify'
    readonly requirementVersion: number
    readonly baselineCommit: string
    readonly source: string
    readonly createdAt: string
  }): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO requirement_candidate_lineage
          (req_id, plan_version, predecessor_candidate_sha256, successor_candidate_sha256,
           relation, requirement_version, baseline_commit, source, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.requirementId,
        input.planVersion,
        input.predecessorCandidateSha256,
        input.successorCandidateSha256,
        input.relation,
        input.requirementVersion,
        input.baselineCommit,
        input.source,
        input.createdAt,
      )
  }

  candidateLineage(reqId: string, planVersion: number) {
    return this.db
      .prepare(
        `SELECT * FROM requirement_candidate_lineage
         WHERE req_id = ? AND plan_version = ? ORDER BY created_at, predecessor_candidate_sha256`,
      )
      .all(reqId, planVersion)
      .map((row) => ({
        requirementId: text(row, 'req_id'),
        planVersion: num(row, 'plan_version'),
        predecessorCandidateSha256: text(row, 'predecessor_candidate_sha256'),
        successorCandidateSha256: text(row, 'successor_candidate_sha256'),
        relation: text(row, 'relation') === 'repair' ? ('repair' as const) : ('reverify' as const),
        requirementVersion: num(row, 'requirement_version'),
        baselineCommit: text(row, 'baseline_commit'),
        source: text(row, 'source'),
        createdAt: text(row, 'created_at'),
      }))
  }

  recordTaskChangeEvidence(input: TaskChangeEvidenceInput): void {
    this.db
      .prepare(
        `INSERT INTO requirement_task_change_evidence
          (req_id, plan_version, task_id, candidate_sha256, task_diff_sha256, candidate_diff_sha256,
           evidence_level, retention, files_total, files_retained, added_total, added_retained,
           details_json, algorithm_version, recorded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(req_id, plan_version, task_id, candidate_sha256) DO UPDATE SET
           task_diff_sha256 = excluded.task_diff_sha256,
           candidate_diff_sha256 = excluded.candidate_diff_sha256,
           evidence_level = excluded.evidence_level,
           retention = excluded.retention,
           files_total = excluded.files_total,
           files_retained = excluded.files_retained,
           added_total = excluded.added_total,
           added_retained = excluded.added_retained,
           details_json = excluded.details_json,
           algorithm_version = excluded.algorithm_version,
           recorded_at = excluded.recorded_at`,
      )
      .run(
        input.requirementId,
        input.planVersion,
        input.taskId,
        input.candidateSha256,
        input.taskDiffSha256,
        input.candidateDiffSha256,
        input.level,
        input.state,
        input.filesTotal,
        input.filesRetained,
        input.addedTotal,
        input.addedRetained,
        input.details,
        input.algorithmVersion,
        input.recordedAt,
      )
  }

  taskChangeEvidence(reqId: string, planVersion: number, taskId?: string) {
    const rows =
      taskId === undefined
        ? this.db
            .prepare(
              `SELECT * FROM requirement_task_change_evidence
               WHERE req_id = ? AND plan_version = ? ORDER BY task_id, candidate_sha256`,
            )
            .all(reqId, planVersion)
        : this.db
            .prepare(
              `SELECT * FROM requirement_task_change_evidence
               WHERE req_id = ? AND plan_version = ? AND task_id = ? ORDER BY candidate_sha256`,
            )
            .all(reqId, planVersion, taskId)
    return rows.map((row) => ({
      requirementId: text(row, 'req_id'),
      planVersion: num(row, 'plan_version'),
      taskId: text(row, 'task_id'),
      candidateSha256: text(row, 'candidate_sha256'),
      taskDiffSha256: text(row, 'task_diff_sha256'),
      candidateDiffSha256: text(row, 'candidate_diff_sha256'),
      level: text(row, 'evidence_level'),
      state: text(row, 'retention'),
      filesTotal: num(row, 'files_total'),
      filesRetained: num(row, 'files_retained'),
      addedTotal: num(row, 'added_total'),
      addedRetained: num(row, 'added_retained'),
      details: text(row, 'details_json'),
      algorithmVersion: text(row, 'algorithm_version'),
      recordedAt: text(row, 'recorded_at'),
    }))
  }

  recordCandidateIdentity(input: CandidateIdentityInput): void {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const task of input.tasks) {
        this.recordTaskCandidateLink({
          requirementId: input.requirementId,
          planVersion: input.planVersion,
          taskId: task.taskId,
          taskDiffSha256: task.taskDiffSha256,
          candidateSha256: input.candidateSha256,
          relation: task.relation,
          requirementVersion: input.requirementVersion,
          baselineCommit: input.baselineCommit,
          createdAt: input.createdAt,
        })
        this.recordTaskChangeEvidence({
          requirementId: input.requirementId,
          planVersion: input.planVersion,
          taskId: task.taskId,
          candidateSha256: input.candidateSha256,
          taskDiffSha256: task.taskDiffSha256,
          candidateDiffSha256: input.diffSha256,
          level: task.retention.level,
          state: task.retention.state,
          filesTotal: task.retention.filesTotal,
          filesRetained: task.retention.filesRetained,
          addedTotal: task.retention.addedTotal,
          addedRetained: task.retention.addedRetained,
          details: task.retention.details,
          algorithmVersion: task.retention.algorithmVersion,
          recordedAt: input.createdAt,
        })
      }
      const lineage = input.lineage
      if (lineage !== undefined) {
        this.recordCandidateLineage({
          requirementId: input.requirementId,
          planVersion: input.planVersion,
          predecessorCandidateSha256: lineage.predecessorCandidateSha256,
          successorCandidateSha256: input.candidateSha256,
          relation: lineage.relation,
          requirementVersion: input.requirementVersion,
          baselineCommit: input.baselineCommit,
          source: lineage.source,
          createdAt: input.createdAt,
        })
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  taskArtifact(reqId: string, planVersion: number, taskId: string): TaskArtifact | null {
    const row = this.db
      .prepare(
        'SELECT * FROM requirement_task_artifacts WHERE req_id = ? AND plan_version = ? AND task_id = ?',
      )
      .get(reqId, planVersion, taskId)
    if (!row) return null
    return {
      requirementId: text(row, 'req_id'),
      planVersion: num(row, 'plan_version'),
      taskId: text(row, 'task_id'),
      candidateSha256: text(row, 'candidate_sha256'),
      testEvidenceSha256: text(row, 'test_evidence_sha256'),
      reviewSha256: text(row, 'review_sha256'),
      acceptance: text(row, 'acceptance'),
      authorizationSource: text(row, 'authorization_source'),
      recordedAt: text(row, 'recorded_at'),
      baselineCommit: this.evidence(reqId, planVersion, taskId)?.baselineCommit ?? '',
      diffFiles: parseFileList(text(row, 'diff_files_json')),
    }
  }

  taskArtifacts(reqId: string, planVersion: number): TaskArtifact[] {
    const rows = this.db
      .prepare(
        'SELECT task_id FROM requirement_task_artifacts WHERE req_id = ? AND plan_version = ? ORDER BY task_id',
      )
      .all(reqId, planVersion)
    return rows
      .map((row) => this.taskArtifact(reqId, planVersion, text(row, 'task_id')))
      .filter((artifact): artifact is TaskArtifact => artifact !== null)
  }

  recordEvidence(evidence: RequirementEvidence): void {
    this.db
      .prepare(
        `INSERT INTO requirement_task_evidence
          (req_id, plan_version, task_id, baseline_commit, workspace_path, candidate_path,
           test_log_path, review_path, dev_session, review_session, recorded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(req_id, plan_version, task_id) DO UPDATE SET
           baseline_commit = excluded.baseline_commit, workspace_path = excluded.workspace_path,
           candidate_path = excluded.candidate_path, test_log_path = excluded.test_log_path,
           review_path = excluded.review_path, dev_session = excluded.dev_session,
           review_session = excluded.review_session, recorded_at = excluded.recorded_at`,
      )
      .run(
        evidence.requirementId,
        evidence.planVersion,
        evidence.taskId,
        evidence.baselineCommit,
        evidence.workspacePath,
        evidence.candidatePath,
        evidence.testLogPath,
        evidence.reviewPath,
        evidence.devSession,
        evidence.reviewSession,
        evidence.recordedAt,
      )
  }

  evidence(reqId: string, planVersion: number, taskId: string): RequirementEvidence | null {
    const row = this.db
      .prepare(
        'SELECT * FROM requirement_task_evidence WHERE req_id = ? AND plan_version = ? AND task_id = ?',
      )
      .get(reqId, planVersion, taskId)
    if (!row) return null
    return {
      requirementId: text(row, 'req_id'),
      planVersion: num(row, 'plan_version'),
      taskId: text(row, 'task_id'),
      baselineCommit: text(row, 'baseline_commit'),
      workspacePath: text(row, 'workspace_path'),
      candidatePath: text(row, 'candidate_path'),
      testLogPath: text(row, 'test_log_path'),
      reviewPath: text(row, 'review_path'),
      devSession: text(row, 'dev_session'),
      reviewSession: text(row, 'review_session'),
      recordedAt: text(row, 'recorded_at'),
    }
  }
}
