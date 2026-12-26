import type {
  CandidateBuildFact,
  DeploymentFact,
  FailureRoundFact,
  OpsEventFact,
  ReliabilitySample,
  ReliabilitySamplePayload,
  ReviewFact,
  TaskRunFact,
  VerificationFact,
} from '../domain/reliability.js'
import { RELIABILITY_SAMPLE_HISTORY_LIMIT, parseReliabilitySample } from '../domain/reliability.js'
import { OpsStore } from './ops-store.js'
import { num, text, type Row } from './rows.js'
import { asRecord } from '../domain/json.js'
import type { DevMetricFacts } from '../domain/dev-metrics.js'
import type {
  VerificationDeliveryFact,
  VerificationReportFact,
  VerificationReviewFact,
} from '../domain/test-metrics.js'
import type { FaultInjectionRecord } from '../domain/fault-injection.js'

function parseChecks(value: string): unknown[] {
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function nullableFlag(row: Row, key: string): boolean | null {
  const value = row[key]
  if (typeof value !== 'number') return null
  return value !== 0
}

function nullableNumber(row: Row, key: string): number | null {
  const value = row[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export class ReliabilityStore extends OpsStore {
  scenarioReports(project: string): Array<{
    at: string
    scenarios: Array<{ status: string; commands: number }>
  }> {
    const rows = this.db
      .prepare(
        `SELECT a.verified_at, a.report_json
         FROM requirement_verification_attempts a JOIN requirements r ON r.req_id = a.req_id
         WHERE r.project = ? ORDER BY a.verified_at`,
      )
      .all(project)
    const reports: Array<{ at: string; scenarios: Array<{ status: string; commands: number }> }> =
      []
    for (const row of rows) {
      try {
        const record = asRecord(JSON.parse(text(row, 'report_json'))) ?? {}
        const scenarios = Array.isArray(record['scenarios']) ? record['scenarios'] : []
        reports.push({
          at: text(row, 'verified_at'),
          scenarios: scenarios.flatMap((item) => {
            const scenario = asRecord(item)
            if (!scenario) return []
            return [
              {
                status: typeof scenario['status'] === 'string' ? scenario['status'] : 'unknown',
                commands: Array.isArray(scenario['commands']) ? scenario['commands'].length : 0,
              },
            ]
          }),
        })
      } catch {
        continue
      }
    }
    return reports
  }

  dispatchFacts(project: string): Array<{
    source: string
    state: string
    at: string
  }> {
    return this.db
      .prepare('SELECT source, state, created_at FROM service_requests WHERE project = ?')
      .all(project)
      .map((row: Row) => ({
        source: text(row, 'source'),
        state: text(row, 'state'),
        at: text(row, 'created_at'),
      }))
  }

  stopResumes(project: string): string[] {
    return this.db
      .prepare(
        `SELECT s.resumed_at FROM requirement_stops s
         JOIN requirements r ON r.req_id = s.req_id
         WHERE r.project = ? AND s.resumed_at != ''`,
      )
      .all(project)
      .map((row: Row) => text(row, 'resumed_at'))
  }

  devMetricFacts(project: string): DevMetricFacts {
    const admissions = this.db
      .prepare(
        `SELECT a.req_id, a.requirement_version, a.created_at
         FROM requirement_admissions a JOIN requirements r ON r.req_id = a.req_id
         WHERE r.project = ? AND a.decision = 'admit'
         ORDER BY a.created_at`,
      )
      .all(project)
      .map((row: Row) => ({
        reqId: text(row, 'req_id'),
        requirementVersion: num(row, 'requirement_version'),
        at: text(row, 'created_at'),
      }))
    const bindings = this.db
      .prepare(
        `SELECT d.req_id, d.requirement_version, d.assigned_at
         FROM requirement_dev_sessions d JOIN requirements r ON r.req_id = d.req_id
         WHERE r.project = ?
         ORDER BY d.assigned_at`,
      )
      .all(project)
      .map((row: Row) => ({
        reqId: text(row, 'req_id'),
        requirementVersion: num(row, 'requirement_version'),
        at: text(row, 'assigned_at'),
      }))
    const candidates = this.db
      .prepare(
        `SELECT c.req_id, c.plan_version, c.candidate_version, c.candidate_sha256,
                c.requirement_version, c.created_at
         FROM requirement_code_candidates c JOIN requirements r ON r.req_id = c.req_id
         WHERE r.project = ?
         ORDER BY c.created_at`,
      )
      .all(project)
      .map((row: Row) => ({
        reqId: text(row, 'req_id'),
        planVersion: num(row, 'plan_version'),
        candidateVersion: num(row, 'candidate_version'),
        candidateSha256: text(row, 'candidate_sha256'),
        requirementVersion: num(row, 'requirement_version'),
        at: text(row, 'created_at'),
      }))
    const commits = this.db
      .prepare(
        `SELECT m.req_id, m.plan_version, m.candidate_sha256, m.committed_at
         FROM requirement_commits m JOIN requirements r ON r.req_id = m.req_id
         WHERE r.project = ?
         ORDER BY m.committed_at`,
      )
      .all(project)
      .map((row: Row) => ({
        reqId: text(row, 'req_id'),
        planVersion: num(row, 'plan_version'),
        candidateSha256: text(row, 'candidate_sha256'),
        at: text(row, 'committed_at'),
      }))
    const attempts = this.db
      .prepare(
        `SELECT a.req_id, a.requirement_version, a.candidate_sha256, a.attempt_number,
                a.verdict, a.failure_kind, a.verified_at
         FROM requirement_verification_attempts a JOIN requirements r ON r.req_id = a.req_id
         WHERE r.project = ?
         ORDER BY a.verified_at`,
      )
      .all(project)
      .map((row: Row) => ({
        reqId: text(row, 'req_id'),
        requirementVersion: num(row, 'requirement_version'),
        candidateSha256: text(row, 'candidate_sha256'),
        attemptNumber: num(row, 'attempt_number'),
        verdict: text(row, 'verdict') === 'pass' ? ('pass' as const) : ('block' as const),
        failureKind: text(row, 'failure_kind'),
        at: text(row, 'verified_at'),
      }))
    const interventions = this.db
      .prepare(
        `SELECT req_id, started_at, ended_at, actor
         FROM human_interventions WHERE project = ? ORDER BY started_at`,
      )
      .all(project)
      .map((row: Row) => ({
        reqId: text(row, 'req_id'),
        startedAt: text(row, 'started_at'),
        endedAt: text(row, 'ended_at') || null,
        actor: text(row, 'actor'),
      }))
    const requirements = this.db
      .prepare(
        `SELECT req_id, status, blocked_reason, created_at FROM requirements
         WHERE project = ? ORDER BY created_at`,
      )
      .all(project)
      .map((row: Row) => ({
        reqId: text(row, 'req_id'),
        status: text(row, 'status'),
        blockedReason: text(row, 'blocked_reason'),
        createdAt: text(row, 'created_at'),
      }))
    return { admissions, bindings, candidates, commits, attempts, interventions, requirements }
  }

  reliabilityVerifications(project: string): VerificationFact[] {
    const rows = this.db
      .prepare(
        `SELECT a.req_id, a.verdict, a.verified_at
         FROM requirement_verification_attempts AS a
         JOIN requirements AS r ON r.req_id = a.req_id
         WHERE r.project = ?
         ORDER BY a.verified_at, a.candidate_sha256, a.attempt_number`,
      )
      .all(project)
    return rows.map((row: Row) => ({
      reqId: text(row, 'req_id'),
      verdict: text(row, 'verdict') === 'pass' ? 'pass' : 'block',
      verifiedAt: text(row, 'verified_at'),
    }))
  }

  reliabilityBusinessReviews(project: string): ReviewFact[] {
    const rows = this.db
      .prepare(
        `SELECT b.req_id, b.verdict, b.reviewed_at
         FROM requirement_business_reviews AS b
         JOIN requirements AS r ON r.req_id = b.req_id
         WHERE r.project = ?
         ORDER BY b.reviewed_at, b.candidate_sha256`,
      )
      .all(project)
    return rows.map((row: Row) => ({
      reqId: text(row, 'req_id'),
      verdict: text(row, 'verdict') === 'pass' ? 'pass' : 'block',
      reviewedAt: text(row, 'reviewed_at'),
    }))
  }

  reliabilityReviewFacts(project: string): VerificationReviewFact[] {
    const rows = this.db
      .prepare(
        `SELECT b.req_id, b.plan_version, b.candidate_sha256, b.verdict, b.reviewed_at
         FROM requirement_business_reviews AS b
         JOIN requirements AS r ON r.req_id = b.req_id
         WHERE r.project = ?
         ORDER BY b.reviewed_at, b.candidate_sha256`,
      )
      .all(project)
    return rows.map((row: Row) => ({
      reqId: text(row, 'req_id'),
      planVersion: num(row, 'plan_version'),
      candidateSha256: text(row, 'candidate_sha256'),
      verdict: text(row, 'verdict') === 'pass' ? 'pass' : 'block',
      reviewedAt: text(row, 'reviewed_at'),
    }))
  }

  reliabilityDeliveryFacts(project: string): VerificationDeliveryFact[] {
    const rows = this.db
      .prepare(
        `SELECT req_id, requirement_version, candidate_sha256, available_at
         FROM requirement_installable_deliveries
         WHERE project = ?
         ORDER BY available_at, delivery_version`,
      )
      .all(project)
    return rows.map((row: Row) => ({
      reqId: text(row, 'req_id'),
      requirementVersion: num(row, 'requirement_version'),
      candidateSha256: text(row, 'candidate_sha256'),
      availableAt: text(row, 'available_at'),
    }))
  }

  reliabilityVerificationReports(project: string): VerificationReportFact[] {
    const rows = this.db
      .prepare(
        `SELECT a.attempt_id, a.req_id, a.plan_version, a.candidate_sha256, a.attempt_number,
                a.requirement_version, a.workspace_sha256, a.verdict, a.failure_kind,
                a.report_json, a.report_sha256, a.verified_at, r.project AS project,
                b.verdict AS review_verdict, b.reviewed_at,
                (SELECT p.started_at FROM verification_attempt_preparations AS p
                  WHERE p.req_id = a.req_id AND p.plan_version = a.plan_version
                    AND p.candidate_sha256 = a.candidate_sha256
                    AND p.attempt_number = a.attempt_number
                  ORDER BY p.started_at DESC LIMIT 1) AS prepared_started_at
         FROM requirement_verification_attempts AS a
         JOIN requirements AS r ON r.req_id = a.req_id
         LEFT JOIN requirement_business_reviews AS b
           ON b.req_id = a.req_id AND b.plan_version = a.plan_version
          AND b.requirement_version = a.requirement_version
          AND b.candidate_sha256 = a.candidate_sha256
          AND b.verification_sha256 = a.report_sha256 AND a.report_sha256 <> ''
         WHERE r.project = ?
         ORDER BY a.verified_at, a.candidate_sha256, a.attempt_number`,
      )
      .all(project)
    return rows.map((row: Row) => ({
      attemptId: text(row, 'attempt_id'),
      reqId: text(row, 'req_id'),
      planVersion: num(row, 'plan_version'),
      candidateSha256: text(row, 'candidate_sha256'),
      attemptNumber: num(row, 'attempt_number'),
      requirementVersion: num(row, 'requirement_version'),
      verdict: text(row, 'verdict') === 'pass' ? 'pass' : 'block',
      failureKind: text(row, 'failure_kind'),
      reportJson: text(row, 'report_json'),
      verifiedAt: text(row, 'verified_at'),
      reviewedAt: text(row, 'reviewed_at'),
      reviewVerdict: text(row, 'review_verdict'),
      preparedStartedAt: text(row, 'prepared_started_at') || null,
      workspaceSha256: text(row, 'workspace_sha256'),
      reportSha256: text(row, 'report_sha256'),
      project: text(row, 'project'),
    }))
  }

  faultInjectionRecords(project: string): FaultInjectionRecord[] {
    const rows = this.db
      .prepare(
        `SELECT run_id, scenario_id, level, commit_sha, at, detected, classified_correctly,
                recovery_correct, duplicate_side_effects, consistency_anomalies, auto_recovered,
                recovery_ms, failed, alert, human_intervention, evidence
         FROM fault_injection_runs
         WHERE project = ?
         ORDER BY at, run_id`,
      )
      .all(project)
    return rows.map((row: Row) => ({
      runId: text(row, 'run_id'),
      scenarioId: text(row, 'scenario_id'),
      level: text(row, 'level'),
      commitSha: text(row, 'commit_sha'),
      at: text(row, 'at'),
      detected: nullableFlag(row, 'detected'),
      classifiedCorrectly: nullableFlag(row, 'classified_correctly'),
      recoveryCorrect: nullableFlag(row, 'recovery_correct'),
      duplicateSideEffects: num(row, 'duplicate_side_effects'),
      consistencyAnomalies: num(row, 'consistency_anomalies'),
      autoRecovered: nullableFlag(row, 'auto_recovered'),
      recoveryMs: nullableNumber(row, 'recovery_ms'),
      failed: nullableFlag(row, 'failed'),
      alert: nullableFlag(row, 'alert'),
      humanIntervention: nullableFlag(row, 'human_intervention'),
      evidence: text(row, 'evidence'),
    }))
  }

  reliabilityDeployments(project: string): DeploymentFact[] {
    const rows = this.db
      .prepare(
        `SELECT d.req_id, d.state, d.recorded_at, d.checks_json
         FROM requirement_deployments AS d
         JOIN requirements AS r ON r.req_id = d.req_id
         WHERE r.project = ?
         ORDER BY d.recorded_at, d.candidate_sha256, d.target_profile`,
      )
      .all(project)
    return rows.map((row: Row) => ({
      reqId: text(row, 'req_id'),
      state: text(row, 'state'),
      recordedAt: text(row, 'recorded_at'),
      checks: parseChecks(text(row, 'checks_json')),
    }))
  }

  reliabilityFailureRounds(project: string): FailureRoundFact[] {
    const rows = this.db
      .prepare(
        `SELECT f.req_id, f.stage, f.occurred_at
         FROM requirement_failure_rounds AS f
         JOIN requirements AS r ON r.req_id = f.req_id
         WHERE r.project = ?
         ORDER BY f.occurred_at, f.round_id`,
      )
      .all(project)
    return rows.map((row: Row) => ({
      reqId: text(row, 'req_id'),
      stage: text(row, 'stage'),
      occurredAt: text(row, 'occurred_at'),
    }))
  }

  reliabilityTaskRuns(project: string): TaskRunFact[] {
    const rows = this.db
      .prepare(
        `SELECT runs.req_id, runs.state
         FROM requirement_task_runs AS runs
         JOIN requirements AS r ON r.req_id = runs.req_id
         JOIN (
           SELECT req_id, MAX(plan_version) AS plan_version
           FROM requirement_task_plans
           GROUP BY req_id
         ) AS latest
           ON latest.req_id = runs.req_id AND latest.plan_version = runs.plan_version
         WHERE r.project = ?
         ORDER BY runs.req_id, runs.task_id`,
      )
      .all(project)
    return rows.map((row: Row) => ({
      reqId: text(row, 'req_id'),
      state: text(row, 'state'),
    }))
  }

  reliabilityOpsEvents(project: string): OpsEventFact[] {
    const rows = this.db
      .prepare(
        `SELECT event_id, state, title, opened_at, recovered_at, closed_at, updated_at
         FROM ops_events
         WHERE project = ?
         ORDER BY opened_at, event_id`,
      )
      .all(project)
    return rows.map((row: Row) => ({
      eventId: text(row, 'event_id'),
      state: text(row, 'state'),
      title: text(row, 'title'),
      openedAt: text(row, 'opened_at'),
      recoveredAt: text(row, 'recovered_at'),
      closedAt: text(row, 'closed_at'),
      updatedAt: text(row, 'updated_at'),
    }))
  }

  reliabilityCandidateBuilds(project: string): CandidateBuildFact[] {
    const rows = this.db
      .prepare(
        `SELECT b.req_id, b.built_at
         FROM requirement_candidate_builds AS b
         JOIN requirements AS r ON r.req_id = b.req_id
         WHERE r.project = ?
         ORDER BY b.built_at, b.candidate_sha256`,
      )
      .all(project)
    return rows.map((row: Row) => ({
      reqId: text(row, 'req_id'),
      builtAt: text(row, 'built_at'),
    }))
  }

  recordReliabilitySample(input: {
    readonly project: string
    readonly sampledAt: string
    readonly revision: string
    readonly payload: ReliabilitySamplePayload
  }): number {
    const result = this.db
      .prepare(
        `INSERT INTO reliability_metric_samples (project, sampled_at, revision, payload_json)
         VALUES (?, ?, ?, ?)`,
      )
      .run(input.project, input.sampledAt, input.revision, JSON.stringify(input.payload))
    return Number(result.lastInsertRowid)
  }

  reliabilitySamples(
    project: string,
    limit = RELIABILITY_SAMPLE_HISTORY_LIMIT,
  ): ReliabilitySample[] {
    const rows = this.db
      .prepare(
        `SELECT sample_id, project, sampled_at, revision, payload_json
           FROM reliability_metric_samples
          WHERE project = ?
          ORDER BY sample_id DESC
          LIMIT ?`,
      )
      .all(project, limit)
    const samples: ReliabilitySample[] = []
    for (const row of rows) {
      try {
        const payload = parseReliabilitySample(JSON.parse(text(row, 'payload_json')))
        samples.push({
          ...payload,
          sampleId: num(row, 'sample_id'),
          project: text(row, 'project'),
          sampledAt: text(row, 'sampled_at'),
          revision: text(row, 'revision'),
        })
      } catch {
        continue
      }
    }
    return samples
  }

  latestReliabilitySample(project: string): ReliabilitySample | null {
    return this.reliabilitySamples(project, 1)[0] ?? null
  }
}
