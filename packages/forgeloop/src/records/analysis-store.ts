import type { Database } from './db.js'
import type { RequirementAnalysis } from '../domain/requirement.js'
import { DEFAULT_INPUT_KIND, INPUT_KINDS, inputKindOf } from '../domain/requirement.js'
import type {
  AnalysisAttempt,
  AnalysisFailureKind,
  AnalysisInvalidation,
  AnalysisMode,
  AnalysisOutcome,
} from '../domain/analysis.js'
import type { AnalysisSpec } from '../domain/spec.js'
import { parseSpecFields, problemToJson, prototypeToJson } from '../domain/spec.js'
import { asRecord } from '../domain/json.js'
import { ClarificationStore } from './clarification-store.js'
import { RuleViolationError } from '../domain/errors.js'
import { num, oneOf, text, type Row } from './rows.js'

function analysisFailureKindOf(value: string): AnalysisFailureKind {
  return value === 'structural' || value === 'transient' ? value : ''
}

const ANALYSIS_KINDS: readonly AnalysisMode[] = ['initial', 'auto', 'manual']
const ANALYSIS_OUTCOMES: readonly AnalysisOutcome[] = ['done', 'failed', 'stale']

interface AnalysisPreparation {
  readonly outcome: 'blocked' | 'ready'
  readonly detail: string
  readonly createdAt: string
}

function specFromAnalysis(analysis: RequirementAnalysis): AnalysisSpec {
  return {
    scope: analysis.scope ?? [],
    ...(analysis.problem ? { problem: analysis.problem } : {}),
    ...(analysis.prototype ? { prototype: analysis.prototype } : {}),
    points: analysis.businessPoints ?? [],
    acceptance: analysis.acceptanceItems ?? [],
    assumptions: analysis.assumptions ?? [],
    conflicts: analysis.conflicts ?? [],
    references: analysis.references ?? [],
    uiMap: analysis.uiMap ?? [],
    samples: analysis.samples ?? [],
    quality: analysis.quality ?? [],
    data: analysis.data ?? [],
    opportunities: analysis.opportunities ?? [],
    solutions: analysis.solutions ?? [],
  }
}

export class AnalysisStore {
  readonly clarifications: ClarificationStore

  constructor(readonly db: Database) {
    this.clarifications = new ClarificationStore(db)
  }

  libraryHints(project: string, reqId: string, input: string) {
    return this.db
      .prepare(
        `SELECT DISTINCT ref.value ->> '$.locator' AS id, ref.value ->> '$.excerpt' AS excerpt
           FROM requirements r
           JOIN requirement_versions v USING (req_id)
           JOIN requirement_analyses a ON a.req_id = r.req_id AND a.requirement_version = v.version
           JOIN requirement_analysis_specs s ON s.req_id = a.req_id AND s.analysis_version = a.analysis_version
           JOIN json_each(CASE WHEN json_valid(s.spec_json) THEN s.spec_json END, '$.references') ref
          WHERE r.project = ? AND r.req_id <> ? AND r.status NOT IN ('rejected','cancelled')
            AND v.text = ? AND v.version = (SELECT MAX(version) FROM requirement_versions WHERE req_id = r.req_id)
            AND a.analysis_version = (SELECT MAX(analysis_version) FROM requirement_analyses WHERE req_id = r.req_id)
            AND ref.type = 'object' AND ref.value ->> '$.kind' = 'library_entry'`,
      )
      .all(project, reqId, input)
      .map((row) => ({ id: text(row, 'id'), excerpt: text(row, 'excerpt').trim() }))
  }

  preparation(reqId: string, version: number): AnalysisPreparation | null {
    const row = this.db
      .prepare(
        `SELECT outcome, detail, created_at FROM requirement_analysis_preparations
       WHERE req_id = ? AND requirement_version = ? ORDER BY seq DESC LIMIT 1`,
      )
      .get(reqId, version)
    return row
      ? {
          outcome: oneOf(
            text(row, 'outcome'),
            ['blocked', 'ready'],
            'analysis preparation outcome',
          ),
          detail: text(row, 'detail'),
          createdAt: text(row, 'created_at'),
        }
      : null
  }

  recordPreparation(reqId: string, version: number, input: AnalysisPreparation): void {
    this.db
      .prepare(
        `INSERT INTO requirement_analysis_preparations
       (req_id, requirement_version, outcome, detail, created_at) VALUES (?, ?, ?, ?, ?)`,
      )
      .run(reqId, version, input.outcome, input.detail, input.createdAt)
  }

  nextVersion(reqId: string): number {
    const row = this.db
      .prepare('SELECT MAX(analysis_version) AS version FROM requirement_analyses WHERE req_id = ?')
      .get(reqId)
    return num(row, 'version') + 1
  }

  record(
    analysis: RequirementAnalysis & { reqId: string },
    clarification?: {
      questions: readonly string[]
      updates: ReadonlyArray<{
        questionId: string
        status: 'resolved' | 'open'
        resolution: string
      }>
    },
  ): void {
    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO requirement_analyses
          (req_id, analysis_version, requirement_version, goal, scenarios, acceptance_criteria,
           clarifications, business_rules, exceptions, non_goals, model, prompt_version,
           transcript_path, tool_calls, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          analysis.reqId,
          analysis.analysisVersion,
          analysis.requirementVersion,
          analysis.goal,
          JSON.stringify(analysis.scenarios),
          JSON.stringify(analysis.acceptanceCriteria),
          JSON.stringify(analysis.clarifications),
          JSON.stringify(analysis.businessRules ?? []),
          JSON.stringify(analysis.exceptions ?? []),
          JSON.stringify(analysis.nonGoals ?? []),
          analysis.model ?? '',
          analysis.promptVersion ?? '',
          analysis.transcriptPath ?? '',
          JSON.stringify(analysis.toolCalls ?? []),
          analysis.createdAt,
        )
      this.db
        .prepare(
          `INSERT INTO requirement_analysis_input_kinds (req_id, analysis_version, kind)
           VALUES (?, ?, ?)
           ON CONFLICT(req_id, analysis_version) DO UPDATE SET kind = excluded.kind`,
        )
        .run(analysis.reqId, analysis.analysisVersion, inputKindOf(analysis))
      this.recordSpec(analysis)
      if (!clarification) return
      this.clarifications.resolveQuestions({
        reqId: analysis.reqId,
        analysisVersion: analysis.analysisVersion,
        requirementVersion: analysis.requirementVersion,
        updates: clarification.updates,
      })
      this.clarifications.insertQuestions({
        reqId: analysis.reqId,
        analysisVersion: analysis.analysisVersion,
        questions: clarification.questions,
        createdAt: analysis.createdAt,
      })
    })
  }

  private recordSpec(analysis: RequirementAnalysis & { reqId: string }): void {
    const spec = specFromAnalysis(analysis)
    const groups = [
      spec.points,
      spec.acceptance,
      spec.assumptions,
      spec.conflicts,
      spec.references,
      spec.uiMap,
      spec.samples,
      spec.quality,
      spec.data,
      spec.opportunities,
      spec.solutions,
    ]
    const hasBlocks = Boolean(spec.problem) || Boolean(spec.prototype) || spec.scope.length > 0
    if (!hasBlocks && groups.every((group) => group.length === 0)) return
    this.db
      .prepare(
        `INSERT INTO requirement_analysis_specs (req_id, analysis_version, spec_json)
         VALUES (?, ?, ?)
         ON CONFLICT(req_id, analysis_version) DO UPDATE SET spec_json = excluded.spec_json`,
      )
      .run(
        analysis.reqId,
        analysis.analysisVersion,
        JSON.stringify({
          scope: spec.scope,
          ...(spec.problem ? { problem: problemToJson(spec.problem) } : {}),
          ...(spec.prototype ? { prototype: prototypeToJson(spec.prototype) } : {}),
          business_points: spec.points,
          acceptance_criteria: spec.acceptance.map((item) => ({
            id: item.id,
            point_ids: item.pointIds,
            given: item.given,
            when: item.when,
            then: item.then,
          })),
          assumptions: spec.assumptions.map((item) => ({
            id: item.id,
            statement: item.statement,
            basis: item.basis,
            source: item.source,
            impact: item.impact,
            needs_confirmation: item.needsConfirmation,
            ...(item.category ? { category: item.category } : {}),
            test_method: item.testMethod,
            success_threshold: item.successThreshold,
          })),
          conflicts: spec.conflicts.map((item) => ({
            existing_req_id: item.existingReqId,
            commitment: item.commitment,
            conflict: item.conflict,
            options: item.options,
            decision_needed: item.decisionNeeded,
          })),
          references: spec.references.map((item) => ({
            id: item.id,
            kind: item.kind,
            locator: item.locator,
            version: item.version,
            excerpt: item.excerpt,
            point_ids: item.pointIds,
            acceptance_ids: item.acceptanceIds,
          })),
          ui_map: spec.uiMap.map((item) => ({
            id: item.id,
            entry: item.entry,
            path: item.path,
            feedback: item.feedback,
            states: item.states,
            point_ids: item.pointIds,
            acceptance_ids: item.acceptanceIds,
            prototype_ref: item.prototypeRef,
            prototype_version: item.prototypeVersion,
          })),
          samples: spec.samples.map((item) => ({
            id: item.id,
            kind: item.kind,
            acceptance_ids: item.acceptanceIds,
            data: item.data,
            precondition: item.precondition,
            steps: item.steps,
            expected: item.expected,
            observe_at: item.observeAt,
          })),
          quality_attributes: spec.quality.map((item) => ({
            id: item.id,
            kind: item.kind,
            metric: item.metric,
            target: item.target,
            measure: item.measure,
            point_ids: item.pointIds,
            acceptance_ids: item.acceptanceIds,
          })),
          data_requirements: spec.data.map((item) => ({
            id: item.id,
            entity: item.entity,
            fields: item.fields,
            retention: item.retention,
            pii: item.pii,
            point_ids: item.pointIds,
            acceptance_ids: item.acceptanceIds,
          })),
          opportunities: spec.opportunities.map((item) => ({
            id: item.id,
            statement: item.statement,
            kind: item.kind,
            evidence: item.evidence,
            status: item.status,
            outcome: item.outcome,
          })),
          solutions: spec.solutions.map((item) => ({
            id: item.id,
            opportunity_id: item.opportunityId,
            summary: item.summary,
            tradeoffs: item.tradeoffs,
            chosen: item.chosen,
            rationale: item.rationale,
          })),
        }),
      )
  }

  private specs(reqId: string): Map<number, AnalysisSpec> {
    const rows = this.db
      .prepare('SELECT * FROM requirement_analysis_specs WHERE req_id = ?')
      .all(reqId)
    return new Map(
      rows.map((row: Row) => {
        const data: unknown = JSON.parse(text(row, 'spec_json'))
        const parsed = parseSpecFields(asRecord(data) ?? {})
        const spec: AnalysisSpec = {
          scope: parsed.scope,
          ...(parsed.problem ? { problem: parsed.problem } : {}),
          ...(parsed.prototype ? { prototype: parsed.prototype } : {}),
          points: parsed.points,
          acceptance: parsed.acceptance,
          assumptions: parsed.assumptions,
          conflicts: parsed.conflicts,
          references: parsed.references,
          uiMap: parsed.uiMap,
          samples: parsed.samples,
          quality: parsed.quality,
          data: parsed.data,
          opportunities: parsed.opportunities,
          solutions: parsed.solutions,
        }
        return [num(row, 'analysis_version'), spec]
      }),
    )
  }

  analyses(reqId: string): RequirementAnalysis[] {
    const rows = this.db
      .prepare('SELECT * FROM requirement_analyses WHERE req_id = ? ORDER BY analysis_version')
      .all(reqId)
    const specs = this.specs(reqId)
    const kinds = new Map(
      this.db
        .prepare(
          'SELECT analysis_version, kind FROM requirement_analysis_input_kinds WHERE req_id = ?',
        )
        .all(reqId)
        .map((row: Row) => [num(row, 'analysis_version'), text(row, 'kind')]),
    )
    return rows.map((row: Row) => {
      const analysisVersion = num(row, 'analysis_version')
      const spec = specs.get(analysisVersion)
      return {
        analysisVersion,
        requirementVersion: num(row, 'requirement_version'),
        inputKind: oneOf(
          kinds.get(analysisVersion) ?? DEFAULT_INPUT_KIND,
          INPUT_KINDS,
          '分析输入类型',
        ),
        goal: text(row, 'goal'),
        scenarios: parseStringList(text(row, 'scenarios')),
        businessRules: parseStringList(text(row, 'business_rules')),
        exceptions: parseStringList(text(row, 'exceptions')),
        nonGoals: parseStringList(text(row, 'non_goals')),
        acceptanceCriteria: parseStringList(text(row, 'acceptance_criteria')),
        ...(spec
          ? {
              scope: spec.scope,
              ...(spec.problem ? { problem: spec.problem } : {}),
              ...(spec.prototype ? { prototype: spec.prototype } : {}),
              businessPoints: spec.points,
              acceptanceItems: spec.acceptance,
              assumptions: spec.assumptions,
              conflicts: spec.conflicts,
              references: spec.references,
              uiMap: spec.uiMap,
              samples: spec.samples,
              quality: spec.quality,
              data: spec.data,
              opportunities: spec.opportunities,
              solutions: spec.solutions,
            }
          : {}),
        clarifications: parseStringList(text(row, 'clarifications')),
        model: text(row, 'model'),
        promptVersion: text(row, 'prompt_version'),
        transcriptPath: text(row, 'transcript_path'),
        toolCalls: parseStringList(text(row, 'tool_calls')),
        createdAt: text(row, 'created_at'),
      }
    })
  }

  recordAttempt(attempt: AnalysisAttempt): void {
    const attemptNumber = this.attemptNumberFor(
      attempt.reqId,
      attempt.requirementVersion,
      attempt.attempt,
    )
    this.db
      .prepare(
        `INSERT INTO requirement_analysis_attempts
          (req_id, requirement_version, attempt, kind, outcome, detail, model, prompt_version,
           transcript_path, tool_calls, library_digest, library_review, library_warnings,
           failure_kind, failure_code, child_session_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        attempt.reqId,
        attempt.requirementVersion,
        attemptNumber,
        attempt.kind,
        attempt.outcome,
        attempt.detail,
        attempt.model,
        attempt.promptVersion,
        attempt.transcriptPath,
        JSON.stringify(attempt.toolCalls),
        attempt.libraryDigest ?? '',
        attempt.libraryReview ?? '',
        JSON.stringify(attempt.libraryWarnings ?? []),
        attempt.failureKind ?? '',
        attempt.failureCode ?? '',
        attempt.childSessionId ?? '',
        attempt.createdAt,
      )
  }

  /**
   * 同一需求版本的尝试序号必须单调递增：调用方可能因重试而重复提交同一序号，
   * 这里以库里已有的最大值兜底，既保留每条尝试也不触发唯一约束。
   */
  private attemptNumberFor(reqId: string, requirementVersion: number, requested: number): number {
    const taken = this.db
      .prepare(
        'SELECT 1 AS hit FROM requirement_analysis_attempts WHERE req_id = ? AND requirement_version = ? AND attempt = ?',
      )
      .get(reqId, requirementVersion, requested)
    if (taken === undefined) return requested
    const row = this.db
      .prepare(
        'SELECT COALESCE(MAX(attempt), 0) AS latest FROM requirement_analysis_attempts WHERE req_id = ? AND requirement_version = ?',
      )
      .get(reqId, requirementVersion)
    const latest = num(row, 'latest')
    return latest + 1
  }

  recordInvalidation(input: {
    reqId: string
    analysisVersion: number
    fromRequirementVersion: number
    toRequirementVersion: number
    reason: string
    createdAt: string
  }): void {
    this.db
      .prepare(
        `INSERT INTO requirement_analysis_invalidations
          (req_id, analysis_version, from_requirement_version, to_requirement_version, reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(req_id, analysis_version, to_requirement_version) DO UPDATE SET
           reason = excluded.reason,
           created_at = excluded.created_at`,
      )
      .run(
        input.reqId,
        input.analysisVersion,
        input.fromRequirementVersion,
        input.toRequirementVersion,
        input.reason,
        input.createdAt,
      )
  }

  invalidations(reqId: string): AnalysisInvalidation[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM requirement_analysis_invalidations WHERE req_id = ? ORDER BY to_requirement_version',
      )
      .all(reqId)
    return rows.map((row: Row) => ({
      reqId: text(row, 'req_id'),
      analysisVersion: num(row, 'analysis_version'),
      fromRequirementVersion: num(row, 'from_requirement_version'),
      toRequirementVersion: num(row, 'to_requirement_version'),
      reason: text(row, 'reason'),
      createdAt: text(row, 'created_at'),
    }))
  }

  attempts(reqId: string, requirementVersion?: number): AnalysisAttempt[] {
    const rows =
      requirementVersion === undefined
        ? this.db
            .prepare(
              'SELECT * FROM requirement_analysis_attempts WHERE req_id = ? ORDER BY requirement_version, attempt',
            )
            .all(reqId)
        : this.db
            .prepare(
              'SELECT * FROM requirement_analysis_attempts WHERE req_id = ? AND requirement_version = ? ORDER BY attempt',
            )
            .all(reqId, requirementVersion)
    return rows.map((row: Row) => ({
      reqId: text(row, 'req_id'),
      requirementVersion: num(row, 'requirement_version'),
      attempt: num(row, 'attempt'),
      kind: oneOf(text(row, 'kind'), ANALYSIS_KINDS, '分析尝试 kind'),
      outcome: oneOf(text(row, 'outcome'), ANALYSIS_OUTCOMES, '分析尝试 outcome'),
      detail: text(row, 'detail'),
      model: text(row, 'model'),
      promptVersion: text(row, 'prompt_version'),
      transcriptPath: text(row, 'transcript_path'),
      toolCalls: parseStringList(text(row, 'tool_calls')),
      libraryDigest: text(row, 'library_digest'),
      libraryReview: text(row, 'library_review'),
      libraryWarnings: parseStringList(text(row, 'library_warnings')),
      failureKind: analysisFailureKindOf(text(row, 'failure_kind')),
      failureCode: text(row, 'failure_code'),
      ...(text(row, 'child_session_id') === ''
        ? {}
        : { childSessionId: text(row, 'child_session_id') }),
      createdAt: text(row, 'created_at'),
    }))
  }

  reviewForQuestion(reqId: string, questionId: string, question: string): string {
    const [review, duplicate] = this.db
      .prepare(
        `SELECT t.library_review
           FROM requirement_clarification_questions q
           JOIN requirement_analyses a USING (req_id, analysis_version)
           LEFT JOIN requirement_analysis_attempts t
             ON t.req_id = a.req_id AND t.requirement_version = a.requirement_version
            AND a.transcript_path <> '' AND t.transcript_path = a.transcript_path
            AND t.outcome = 'done'
          WHERE q.req_id = ? AND ('Q' || q.analysis_version || '-' || q.question_index) = ?
            AND q.question_text = ? AND q.status = 'open'
            AND (a.transcript_path = '' OR t.req_id IS NOT NULL)
          LIMIT 2`,
      )
      .all(reqId, questionId, question)
    if (duplicate) throw new RuleViolationError(`问题 ${questionId} 的原分析存在多份成功回执`)
    if (!review) throw new RuleViolationError(`问题 ${questionId} 没有可核对的原始分析回执`)
    return text(review, 'library_review')
  }

  latestReview(reqId: string): string {
    const row = this.db
      .prepare(
        `SELECT library_review FROM requirement_analysis_attempts
         WHERE req_id = ? AND library_review <> ''
         ORDER BY created_at DESC, requirement_version DESC, attempt DESC LIMIT 1`,
      )
      .get(reqId)
    const record = asRecord(row)
    return record ? text(record, 'library_review') : ''
  }
}

function parseStringList(raw: string): string[] {
  if (raw.trim() === '') return []
  const data: unknown = JSON.parse(raw)
  if (!Array.isArray(data) || !data.every((item): item is string => typeof item === 'string')) {
    throw new RuleViolationError('记录损坏：期望字符串数组')
  }
  return data
}
