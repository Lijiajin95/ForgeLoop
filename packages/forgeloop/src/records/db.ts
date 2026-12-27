import { ACTIVITY_SCHEMA } from './architecture-activity.js'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { ARCHITECTURE_OBSERVATIONS_SCHEMA } from './architecture-observations.js'
import { ARCHITECTURE_METRICS_SCHEMA } from './architecture-metrics.js'
import { ARCHITECTURE_P1_SCHEMA } from './architecture-p1.js'
import { ANALYSIS_PENDING } from '../domain/status.js'

export { ArchitectureObservationStore } from './architecture-observations.js'

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS requirements (
    req_id TEXT PRIMARY KEY,
    project TEXT NOT NULL,
    created_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT '${ANALYSIS_PENDING}',
    blocked_reason TEXT NOT NULL DEFAULT '',
    submitted_by TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT '',
    client_key TEXT NOT NULL DEFAULT '',
    accepted_at TEXT NOT NULL DEFAULT '',
    accepted_by TEXT NOT NULL DEFAULT '',
    acceptance_source TEXT NOT NULL DEFAULT '',
    acceptance_fingerprint TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS requirement_versions (
    req_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL,
    revised_by TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (req_id, version)
);
-- 解除依据必须引用这里的决定编号，只有来源前缀不再视为有效。
-- 正文不另存一份，仍以 requirement_versions.text 为权威；快照只证明“这一版对应哪份文档”。
CREATE TABLE IF NOT EXISTS requirement_documents (
    req_id TEXT NOT NULL,
    requirement_version INTEGER NOT NULL,
    project TEXT NOT NULL,
    kind TEXT NOT NULL,
    doc_path TEXT NOT NULL DEFAULT '',
    doc_sha256 TEXT NOT NULL,
    doc_bytes INTEGER NOT NULL,
    title TEXT NOT NULL,
    submitted_by TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT '',
    captured_at TEXT NOT NULL,
    PRIMARY KEY (req_id, requirement_version)
);
CREATE INDEX IF NOT EXISTS requirement_documents_by_path
    ON requirement_documents (project, doc_path, captured_at);

CREATE TABLE IF NOT EXISTS customer_decisions (
    decision_id TEXT PRIMARY KEY,
    req_id TEXT NOT NULL,
    requirement_version INTEGER NOT NULL,
    existing_req_id TEXT NOT NULL,
    decision TEXT NOT NULL,
    decided_by TEXT NOT NULL,
    decision_source TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    decided_at TEXT NOT NULL,
    UNIQUE (req_id, requirement_version, existing_req_id)
);
CREATE TABLE IF NOT EXISTS requirement_commitment_resolutions (
    req_id TEXT NOT NULL,
    requirement_version INTEGER NOT NULL,
    existing_req_id TEXT NOT NULL,
    decision_id TEXT NOT NULL DEFAULT '',
    decision_source TEXT NOT NULL,
    decision TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    decided_at TEXT NOT NULL,
    PRIMARY KEY (req_id, requirement_version, existing_req_id)
);
CREATE TABLE IF NOT EXISTS requirement_analyses (
    req_id TEXT NOT NULL,
    analysis_version INTEGER NOT NULL,
    requirement_version INTEGER NOT NULL,
    goal TEXT NOT NULL,
    scenarios TEXT NOT NULL,
    acceptance_criteria TEXT NOT NULL,
    clarifications TEXT NOT NULL,
    business_rules TEXT NOT NULL DEFAULT '[]',
    exceptions TEXT NOT NULL DEFAULT '[]',
    non_goals TEXT NOT NULL DEFAULT '[]',
    model TEXT NOT NULL DEFAULT '',
    prompt_version TEXT NOT NULL DEFAULT '',
    transcript_path TEXT NOT NULL DEFAULT '',
    tool_calls TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    PRIMARY KEY (req_id, analysis_version)
);
-- 历史分析没有该行时按无结构化规格处理，不补造。
CREATE TABLE IF NOT EXISTS requirement_analysis_specs (
    req_id TEXT NOT NULL,
    analysis_version INTEGER NOT NULL,
    spec_json TEXT NOT NULL,
    PRIMARY KEY (req_id, analysis_version)
);
CREATE TABLE IF NOT EXISTS requirement_assumption_results (
    req_id TEXT NOT NULL,
    analysis_version INTEGER NOT NULL,
    assumption_id TEXT NOT NULL,
    status TEXT NOT NULL,
    evidence TEXT NOT NULL,
    recorded_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (req_id, analysis_version, assumption_id)
);
CREATE TABLE IF NOT EXISTS requirement_change_impacts (
    req_id TEXT NOT NULL,
    to_analysis_version INTEGER NOT NULL,
    from_analysis_version INTEGER NOT NULL,
    from_requirement_version INTEGER NOT NULL,
    to_requirement_version INTEGER NOT NULL,
    kind TEXT NOT NULL,
    changed_groups_json TEXT NOT NULL,
    changes_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (req_id, to_analysis_version)
);
CREATE TABLE IF NOT EXISTS requirement_spec_checks (
    req_id TEXT NOT NULL,
    analysis_version INTEGER NOT NULL,
    findings_json TEXT NOT NULL,
    checked_at TEXT NOT NULL,
    PRIMARY KEY (req_id, analysis_version)
);
CREATE TABLE IF NOT EXISTS requirement_reviews (
    req_id TEXT NOT NULL,
    review_version INTEGER NOT NULL,
    analysis_version INTEGER NOT NULL,
    reviewer TEXT NOT NULL,
    verdict TEXT NOT NULL,
    summary TEXT NOT NULL,
    checks_json TEXT NOT NULL,
    prompt_version TEXT NOT NULL,
    child_session_id TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    PRIMARY KEY (req_id, review_version)
);
CREATE TABLE IF NOT EXISTS requirement_subagent_runs (
    run_id TEXT PRIMARY KEY,
    req_id TEXT NOT NULL,
    requirement_version INTEGER NOT NULL,
    phase TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    parent_session_id TEXT NOT NULL,
    provider TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    started_at TEXT NOT NULL,
    ended_at TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS requirement_subagent_runs_req
    ON requirement_subagent_runs (req_id, requirement_version, phase);
CREATE TABLE IF NOT EXISTS requirement_analysis_invalidations (
    req_id TEXT NOT NULL,
    analysis_version INTEGER NOT NULL,
    from_requirement_version INTEGER NOT NULL,
    to_requirement_version INTEGER NOT NULL,
    reason TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (req_id, analysis_version, to_requirement_version)
);
CREATE TABLE IF NOT EXISTS requirement_analysis_attempts (
    req_id TEXT NOT NULL,
    requirement_version INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    kind TEXT NOT NULL,
    outcome TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    prompt_version TEXT NOT NULL DEFAULT '',
    transcript_path TEXT NOT NULL DEFAULT '',
    tool_calls TEXT NOT NULL DEFAULT '[]',
    library_digest TEXT NOT NULL DEFAULT '',
    library_review TEXT NOT NULL DEFAULT '',
    library_warnings TEXT NOT NULL DEFAULT '[]',
    failure_kind TEXT NOT NULL DEFAULT '',
    failure_code TEXT NOT NULL DEFAULT '',
    child_session_id TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    PRIMARY KEY (req_id, requirement_version, attempt)
);
CREATE TABLE IF NOT EXISTS requirement_analysis_preparations (
    seq INTEGER PRIMARY KEY,
    req_id TEXT NOT NULL,
    requirement_version INTEGER NOT NULL,
    outcome TEXT NOT NULL CHECK (outcome IN ('blocked', 'ready')),
    detail TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS analysis_preparation_latest
ON requirement_analysis_preparations(req_id, requirement_version, seq DESC);
-- 补列：已有库按 CREATE TABLE IF NOT EXISTS 建立；缺列由下方 ensureColumn 增量补齐，不做破坏性重建。
CREATE TABLE IF NOT EXISTS requirement_analysis_input_kinds (
    req_id TEXT NOT NULL,
    analysis_version INTEGER NOT NULL,
    kind TEXT NOT NULL,
    PRIMARY KEY (req_id, analysis_version)
);
-- 问题只追加；解决时写结论与解决版本，不删除历史。旁置表避免给已有 analyses 表补列。
CREATE TABLE IF NOT EXISTS requirement_clarification_questions (
    req_id TEXT NOT NULL,
    analysis_version INTEGER NOT NULL,
    question_index INTEGER NOT NULL,
    question_text TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    resolution TEXT NOT NULL DEFAULT '',
    resolved_analysis_version INTEGER,
    resolved_requirement_version INTEGER,
    created_at TEXT NOT NULL,
    PRIMARY KEY (req_id, analysis_version, question_index)
);
CREATE TABLE IF NOT EXISTS requirement_clarification_answers (
    req_id TEXT NOT NULL,
    analysis_version INTEGER NOT NULL,
    requirement_version INTEGER NOT NULL,
    answered_version INTEGER NOT NULL,
    question_ids TEXT NOT NULL DEFAULT '[]',
    answer TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT '',
    answered_at TEXT NOT NULL,
    PRIMARY KEY (req_id, analysis_version)
);
CREATE TABLE IF NOT EXISTS requirement_clarification_question_answers (
    req_id TEXT NOT NULL,
    analysis_version INTEGER NOT NULL,
    question_id TEXT NOT NULL,
    answer_seq INTEGER NOT NULL,
    requirement_version INTEGER NOT NULL,
    answered_version INTEGER NOT NULL,
    answer TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT '',
    answered_at TEXT NOT NULL,
    PRIMARY KEY (req_id, analysis_version, question_id, answer_seq)
);
-- 记录需求版本、分析版本与明确依据，保证背景变化可回查、可审计。
CREATE TABLE IF NOT EXISTS requirement_business_context_changes (
    req_id TEXT NOT NULL,
    analysis_version INTEGER NOT NULL,
    requirement_version INTEGER NOT NULL,
    changed INTEGER NOT NULL DEFAULT 1,
    reason TEXT NOT NULL DEFAULT '',
    document TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'draft',
    doc_sha256 TEXT NOT NULL DEFAULT '',
    applied_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    PRIMARY KEY (req_id, analysis_version)
);
CREATE TABLE IF NOT EXISTS requirement_task_plans (
    req_id TEXT NOT NULL,
    plan_version INTEGER NOT NULL,
    task_plan_id TEXT NOT NULL,
    plan TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (req_id, plan_version)
);
CREATE TABLE IF NOT EXISTS requirement_plan_approvals (
    req_id TEXT NOT NULL,
    plan_version INTEGER NOT NULL,
    approved_by TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT '',
    approved_at TEXT NOT NULL,
    PRIMARY KEY (req_id, plan_version)
);
CREATE TABLE IF NOT EXISTS requirement_plan_reviews (
    req_id TEXT NOT NULL,
    plan_version INTEGER NOT NULL,
    requirement_version INTEGER NOT NULL,
    plan_sha256 TEXT NOT NULL,
    verdict TEXT NOT NULL,
    report_json TEXT NOT NULL,
    report_path TEXT NOT NULL,
    report_sha256 TEXT NOT NULL,
    session_id TEXT NOT NULL DEFAULT '',
    reviewed_at TEXT NOT NULL,
    PRIMARY KEY (req_id, plan_version)
);
CREATE TABLE IF NOT EXISTS requirement_verifications (
    req_id TEXT NOT NULL,
    plan_version INTEGER NOT NULL,
    candidate_sha256 TEXT NOT NULL,
    requirement_version INTEGER NOT NULL,
    workspace_sha256 TEXT NOT NULL DEFAULT '',
    verdict TEXT NOT NULL,
    report_json TEXT NOT NULL,
    report_path TEXT NOT NULL,
    report_sha256 TEXT NOT NULL,
    evidence_dir TEXT NOT NULL,
    session_id TEXT NOT NULL DEFAULT '',
    verified_at TEXT NOT NULL,
    PRIMARY KEY (req_id, plan_version, candidate_sha256)
);
-- 不能反向覆盖历史。旧库没有本表时按新表建立，不迁移旧行。
CREATE TABLE IF NOT EXISTS requirement_verification_attempts (
    attempt_id TEXT PRIMARY KEY,
    req_id TEXT NOT NULL,
    plan_version INTEGER NOT NULL,
    candidate_sha256 TEXT NOT NULL,
    attempt_number INTEGER NOT NULL,
    previous_attempt_id TEXT NOT NULL DEFAULT '',
    requirement_version INTEGER NOT NULL,
    workspace_sha256 TEXT NOT NULL DEFAULT '',
    verdict TEXT NOT NULL,
    failure_kind TEXT NOT NULL DEFAULT '',
    blocking_json TEXT NOT NULL DEFAULT '[]',
    reason TEXT NOT NULL DEFAULT '',
    report_json TEXT NOT NULL,
    report_path TEXT NOT NULL,
    report_sha256 TEXT NOT NULL,
    evidence_dir TEXT NOT NULL,
    session_id TEXT NOT NULL DEFAULT '',
    verified_at TEXT NOT NULL,
    UNIQUE (req_id, plan_version, candidate_sha256, attempt_number)
);
CREATE TABLE IF NOT EXISTS verification_attempt_preparations (
    attempt_id TEXT PRIMARY KEY,
    req_id TEXT NOT NULL,
    plan_version INTEGER NOT NULL,
    candidate_sha256 TEXT NOT NULL,
    attempt_number INTEGER NOT NULL,
    requirement_version INTEGER NOT NULL,
    request_id TEXT NOT NULL DEFAULT '',
    session_id TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    first_failure_path TEXT NOT NULL DEFAULT '',
    first_failure_label TEXT NOT NULL DEFAULT '',
    evidence_dir TEXT NOT NULL,
    started_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS requirement_task_runs (
    req_id TEXT NOT NULL,
    plan_version INTEGER NOT NULL,
    task_id TEXT NOT NULL,
    state TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    executed_seconds REAL NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (req_id, plan_version, task_id)
);
CREATE TABLE IF NOT EXISTS requirement_task_artifacts (
    req_id TEXT NOT NULL,
    plan_version INTEGER NOT NULL,
    task_id TEXT NOT NULL,
    candidate_sha256 TEXT NOT NULL DEFAULT '',
    test_evidence_sha256 TEXT NOT NULL DEFAULT '',
    review_sha256 TEXT NOT NULL DEFAULT '',
    acceptance TEXT NOT NULL DEFAULT '',
    authorization_source TEXT NOT NULL DEFAULT '',
    recorded_at TEXT NOT NULL,
    diff_files_json TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (req_id, plan_version, task_id)
);
CREATE TABLE IF NOT EXISTS requirement_task_candidate_links (
    req_id TEXT NOT NULL,
    plan_version INTEGER NOT NULL,
    task_id TEXT NOT NULL,
    task_diff_sha256 TEXT NOT NULL,
    candidate_sha256 TEXT NOT NULL,
    relation TEXT NOT NULL CHECK (relation IN ('direct', 'integration')),
    requirement_version INTEGER NOT NULL,
    baseline_commit TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (req_id, plan_version, task_id, task_diff_sha256, candidate_sha256)
);
CREATE TABLE IF NOT EXISTS requirement_candidate_lineage (
    req_id TEXT NOT NULL,
    plan_version INTEGER NOT NULL,
    predecessor_candidate_sha256 TEXT NOT NULL,
    successor_candidate_sha256 TEXT NOT NULL,
    relation TEXT NOT NULL CHECK (relation IN ('repair', 'reverify')),
    requirement_version INTEGER NOT NULL,
    baseline_commit TEXT NOT NULL,
    source TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (
      req_id, plan_version, predecessor_candidate_sha256, successor_candidate_sha256, relation
    )
);
CREATE TABLE IF NOT EXISTS requirement_task_change_evidence (
    req_id TEXT NOT NULL,
    plan_version INTEGER NOT NULL,
    task_id TEXT NOT NULL,
    candidate_sha256 TEXT NOT NULL,
    task_diff_sha256 TEXT NOT NULL,
    candidate_diff_sha256 TEXT NOT NULL,
    evidence_level TEXT NOT NULL CHECK (evidence_level IN ('diff', 'file', 'unknown')),
    retention TEXT NOT NULL CHECK (retention IN ('full', 'partial', 'overwritten', 'removed', 'unknown')),
    files_total INTEGER NOT NULL DEFAULT 0,
    files_retained INTEGER NOT NULL DEFAULT 0,
    added_total INTEGER NOT NULL DEFAULT 0,
    added_retained INTEGER NOT NULL DEFAULT 0,
    details_json TEXT NOT NULL DEFAULT '{}',
    algorithm_version TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    PRIMARY KEY (req_id, plan_version, task_id, candidate_sha256)
);
CREATE TABLE IF NOT EXISTS requirement_budget (
    req_id TEXT PRIMARY KEY,
    limit_seconds REAL NOT NULL,
    consumed_seconds REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS requirement_budget_extensions (
    req_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    seconds REAL NOT NULL,
    extended_by TEXT NOT NULL,
    source TEXT NOT NULL,
    extended_at TEXT NOT NULL,
    PRIMARY KEY (req_id, seq)
);

CREATE TABLE IF NOT EXISTS requirement_cancellations (
    req_id TEXT PRIMARY KEY,
    cancelled_by TEXT NOT NULL,
    reason TEXT NOT NULL,
    cancelled_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS requirement_queue (
    req_id TEXT PRIMARY KEY,
    project TEXT NOT NULL,
    enqueued_at TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'queued',
    claimed_at TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS requirement_queue_sequence
    ON requirement_queue(sequence);
CREATE INDEX IF NOT EXISTS requirement_queue_pending
    ON requirement_queue(state, enqueued_at, sequence);

CREATE TABLE IF NOT EXISTS requirement_issues (
    issue_id TEXT PRIMARY KEY,
    req_id TEXT NOT NULL,
    project TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    stage TEXT NOT NULL,
    status TEXT NOT NULL,
    summary TEXT NOT NULL,
    evidence_json TEXT NOT NULL,
    verification_sha256 TEXT NOT NULL DEFAULT '',
    candidate_sha256 TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    resolved_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS requirement_issues_by_requirement
    ON requirement_issues(req_id, attempt);
CREATE INDEX IF NOT EXISTS requirement_issues_by_status
    ON requirement_issues(req_id, status, attempt);

CREATE TABLE IF NOT EXISTS service_requests (
    request_id TEXT PRIMARY KEY,
    req_id TEXT NOT NULL,
    project TEXT NOT NULL,
    plan_version INTEGER NOT NULL,
    action TEXT NOT NULL DEFAULT 'advance',
    state TEXT NOT NULL,
    requested_by TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    resolved_at TEXT,
    detail TEXT NOT NULL DEFAULT '',
    owner TEXT NOT NULL DEFAULT '',
    claimed_at TEXT NOT NULL DEFAULT '',
    attempts INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS service_requests_pending_by_requirement
    ON service_requests(req_id) WHERE state = 'pending';
CREATE INDEX IF NOT EXISTS service_requests_by_state
    ON service_requests(state, created_at);

CREATE TABLE IF NOT EXISTS actions (
    action_id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    node TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    detail TEXT NOT NULL DEFAULT '',
    pid INTEGER,
    heartbeat_at TEXT
);
CREATE INDEX IF NOT EXISTS actions_by_task ON actions (task_id, started_at);

CREATE TABLE IF NOT EXISTS requirement_task_evidence (
    req_id TEXT NOT NULL,
    plan_version INTEGER NOT NULL,
    task_id TEXT NOT NULL,
    baseline_commit TEXT NOT NULL DEFAULT '',
    workspace_path TEXT NOT NULL DEFAULT '',
    candidate_path TEXT NOT NULL DEFAULT '',
    test_log_path TEXT NOT NULL DEFAULT '',
    review_path TEXT NOT NULL DEFAULT '',
    dev_session TEXT NOT NULL DEFAULT '',
    review_session TEXT NOT NULL DEFAULT '',
    recorded_at TEXT NOT NULL,
    PRIMARY KEY (req_id, plan_version, task_id)
);
CREATE TABLE IF NOT EXISTS dev_sessions (
    session_id TEXT PRIMARY KEY,
    project TEXT NOT NULL,
    workspace TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'idle',
    summary TEXT NOT NULL DEFAULT '',
    summary_sha256 TEXT NOT NULL DEFAULT '',
    summary_path TEXT NOT NULL DEFAULT '',
    last_req_id TEXT NOT NULL DEFAULT '',
    lease_request_id TEXT NOT NULL DEFAULT '',
    session_kind TEXT NOT NULL DEFAULT 'legacy',
    parent_session_id TEXT NOT NULL DEFAULT '',
    handoff_from TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS dev_sessions_by_project ON dev_sessions(project, state, updated_at);

CREATE TABLE IF NOT EXISTS work_parents (
    work_key TEXT PRIMARY KEY,
    project TEXT NOT NULL,
    parent_session_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS work_parents_by_parent ON work_parents(parent_session_id);

CREATE TABLE IF NOT EXISTS session_links (
    child_session_id TEXT PRIMARY KEY,
    parent_session_id TEXT NOT NULL,
    project TEXT NOT NULL,
    role TEXT NOT NULL,
    req_id TEXT NOT NULL DEFAULT '',
    requirement_version INTEGER NOT NULL DEFAULT 0,
    attempt INTEGER NOT NULL DEFAULT 0,
    phase TEXT NOT NULL DEFAULT '',
    work_key TEXT NOT NULL DEFAULT '',
    candidate_sha256 TEXT NOT NULL DEFAULT '',
    provider TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    transcript_path TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    settled_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS session_links_by_parent ON session_links(parent_session_id, created_at);

CREATE TABLE IF NOT EXISTS session_recovery_claims (
    req_id TEXT NOT NULL,
    phase TEXT NOT NULL,
    owner TEXT NOT NULL,
    claimed_at TEXT NOT NULL,
    PRIMARY KEY (req_id, phase)
);
CREATE INDEX IF NOT EXISTS session_links_by_work ON session_links(work_key, attempt);

CREATE TABLE IF NOT EXISTS requirement_dev_sessions (
    req_id TEXT NOT NULL,
    requirement_version INTEGER NOT NULL,
    session_id TEXT NOT NULL,
    workspace TEXT NOT NULL,
    baseline_commit TEXT NOT NULL DEFAULT '',
    snapshot_commit TEXT NOT NULL DEFAULT '',
    selected_by TEXT NOT NULL DEFAULT '',
    reason TEXT NOT NULL DEFAULT '',
    assigned_at TEXT NOT NULL,
    released_at TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (req_id, requirement_version)
);
CREATE INDEX IF NOT EXISTS requirement_dev_sessions_by_session
    ON requirement_dev_sessions(session_id, assigned_at);

CREATE TABLE IF NOT EXISTS dev_session_summaries (
    session_id TEXT NOT NULL,
    req_id TEXT NOT NULL,
    summary TEXT NOT NULL,
    summary_sha256 TEXT NOT NULL,
    summary_path TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    PRIMARY KEY (session_id, req_id)
);
CREATE INDEX IF NOT EXISTS dev_session_summaries_by_req ON dev_session_summaries(req_id, created_at);

CREATE TABLE IF NOT EXISTS requirement_failure_rounds (
    req_id TEXT NOT NULL,
    round_id TEXT NOT NULL,
    stage TEXT NOT NULL,
    summary TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    PRIMARY KEY (req_id, round_id)
);
CREATE TABLE IF NOT EXISTS requirement_dev_clarifications (
    req_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    requirement_version INTEGER NOT NULL,
    question TEXT NOT NULL,
    context TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    PRIMARY KEY (req_id, seq)
);
CREATE TABLE IF NOT EXISTS requirement_grants (
    req_id TEXT NOT NULL,
    grant_index INTEGER NOT NULL,
    granted_at TEXT NOT NULL,
    granted_by TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (req_id, grant_index)
);
CREATE TABLE IF NOT EXISTS requirement_candidate_builds (
    req_id TEXT NOT NULL,
    plan_version INTEGER NOT NULL,
    candidate_sha256 TEXT NOT NULL,
    verification_sha256 TEXT NOT NULL,
    package_version TEXT NOT NULL,
    artifact_sha256 TEXT NOT NULL,
    tarball TEXT NOT NULL,
    files_json TEXT NOT NULL,
    git_head TEXT NOT NULL DEFAULT '',
    built_at TEXT NOT NULL,
    evidence_dir TEXT NOT NULL,
    PRIMARY KEY (req_id, plan_version, candidate_sha256)
);

CREATE TABLE IF NOT EXISTS fault_injection_runs (
    run_id TEXT PRIMARY KEY,
    project TEXT NOT NULL,
    scenario_id TEXT NOT NULL,
    level TEXT NOT NULL,
    commit_sha TEXT NOT NULL DEFAULT '',
    at TEXT NOT NULL,
    detected INTEGER,
    classified_correctly INTEGER,
    recovery_correct INTEGER,
    duplicate_side_effects INTEGER NOT NULL DEFAULT 0,
    consistency_anomalies INTEGER NOT NULL DEFAULT 0,
    auto_recovered INTEGER,
    recovery_ms INTEGER,
    failed INTEGER,
    alert INTEGER,
    human_intervention INTEGER,
    evidence TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS fault_injection_runs_by_project
    ON fault_injection_runs(project, at);

CREATE TABLE IF NOT EXISTS requirement_installable_deliveries (
    delivery_id TEXT PRIMARY KEY,
    req_id TEXT NOT NULL,
    delivery_version INTEGER NOT NULL,
    project TEXT NOT NULL,
    requirement_version INTEGER NOT NULL,
    plan_version INTEGER NOT NULL,
    candidate_sha256 TEXT NOT NULL,
    commit_sha TEXT NOT NULL,
    package_version TEXT NOT NULL,
    artifact_sha256 TEXT NOT NULL,
    tarball TEXT NOT NULL,
    instructions_path TEXT NOT NULL,
    instructions_sha256 TEXT NOT NULL,
    instructions_bytes INTEGER NOT NULL,
    verification_sha256 TEXT NOT NULL,
    business_review_sha256 TEXT NOT NULL,
    trial_target TEXT NOT NULL,
    trial_runtime_version TEXT NOT NULL,
    trial_artifact_sha256 TEXT NOT NULL,
    available_at TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    evidence_dir TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS requirement_installable_deliveries_by_project
    ON requirement_installable_deliveries (project, available_at);
CREATE INDEX IF NOT EXISTS requirement_installable_deliveries_by_req
    ON requirement_installable_deliveries (req_id, delivery_version);

-- 已有权威记录（澄清回答、业务决定、授权、延长、停止、取消）只有时刻，不会写这里；
-- 同一人的重叠区间在聚合时合并，缺结束时刻按“时长未知”展示。
CREATE TABLE IF NOT EXISTS human_interventions (
    intervention_id TEXT PRIMARY KEY,
    req_id TEXT NOT NULL,
    project TEXT NOT NULL,
    actor TEXT NOT NULL,
    reason TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT '',
    recorded_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS human_interventions_by_project
    ON human_interventions (project, started_at);
CREATE INDEX IF NOT EXISTS human_interventions_by_req
    ON human_interventions (req_id, started_at);

CREATE TABLE IF NOT EXISTS requirement_deployments (
    req_id TEXT NOT NULL,
    plan_version INTEGER NOT NULL,
    candidate_sha256 TEXT NOT NULL,
    package_version TEXT NOT NULL,
    target_profile TEXT NOT NULL,
    artifact_sha256 TEXT NOT NULL,
    runtime_version TEXT NOT NULL,
    state TEXT NOT NULL,
    checks_json TEXT NOT NULL,
    evidence_dir TEXT NOT NULL,
    recorded_by TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT '',
    recorded_at TEXT NOT NULL,
    PRIMARY KEY (req_id, plan_version, candidate_sha256, target_profile)
);

CREATE TABLE IF NOT EXISTS requirement_business_reviews (
    req_id TEXT NOT NULL,
    plan_version INTEGER NOT NULL,
    candidate_sha256 TEXT NOT NULL,
    requirement_version INTEGER NOT NULL,
    verification_sha256 TEXT NOT NULL,
    verdict TEXT NOT NULL,
    report_json TEXT NOT NULL,
    report_path TEXT NOT NULL,
    report_sha256 TEXT NOT NULL,
    session_id TEXT NOT NULL DEFAULT '',
    reviewed_at TEXT NOT NULL,
    PRIMARY KEY (req_id, plan_version, candidate_sha256)
);

CREATE TABLE IF NOT EXISTS requirement_task_artifact_history (
    req_id TEXT NOT NULL,
    plan_version INTEGER NOT NULL,
    task_id TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    candidate_sha256 TEXT NOT NULL DEFAULT '',
    test_evidence_sha256 TEXT NOT NULL DEFAULT '',
    review_sha256 TEXT NOT NULL DEFAULT '',
    acceptance TEXT NOT NULL DEFAULT '',
    authorization_source TEXT NOT NULL DEFAULT '',
    recorded_at TEXT NOT NULL DEFAULT '',
    archived_at TEXT NOT NULL,
    archived_path TEXT NOT NULL DEFAULT '',
    reason TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (req_id, plan_version, task_id, attempt)
);

CREATE TABLE IF NOT EXISTS requirement_candidates (
    req_id TEXT NOT NULL,
    plan_version INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    tarball TEXT NOT NULL,
    files_json TEXT NOT NULL,
    git_head TEXT NOT NULL DEFAULT '',
    built_at TEXT NOT NULL,
    evidence_dir TEXT NOT NULL,
    PRIMARY KEY (req_id, plan_version)
);

-- 系统准入与人类批准分开记录；这里不写 by=owner，也不代表所有者批准。
CREATE TABLE IF NOT EXISTS requirement_admissions (
    admission_id TEXT PRIMARY KEY,
    req_id TEXT NOT NULL,
    requirement_version INTEGER NOT NULL,
    decision TEXT NOT NULL,
    code TEXT NOT NULL,
    reason TEXT NOT NULL,
    basis_json TEXT NOT NULL,
    policy_version TEXT NOT NULL,
    decided_by TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS requirement_admissions_by_req
    ON requirement_admissions(req_id, requirement_version, created_at);

CREATE TABLE IF NOT EXISTS requirement_stops (
    req_id TEXT PRIMARY KEY,
    requested_by TEXT NOT NULL,
    reason TEXT NOT NULL,
    requested_at TEXT NOT NULL,
    settled_at TEXT NOT NULL DEFAULT '',
    resumed_by TEXT NOT NULL DEFAULT '',
    resume_reason TEXT NOT NULL DEFAULT '',
    resumed_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS architecture_mainline_sync (
  project TEXT PRIMARY KEY,
  owner TEXT NOT NULL DEFAULT '',
  expires_ms INTEGER NOT NULL DEFAULT 0,
  status_json TEXT CHECK (status_json IS NULL OR json_valid(status_json))
);

CREATE TABLE IF NOT EXISTS architecture_semantic_reviews (
  revision INTEGER PRIMARY KEY,
  project TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  entry_version INTEGER NOT NULL,
  body_sha256 TEXT NOT NULL,
  original_path TEXT NOT NULL,
  candidate_digest TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('confirm','reject')),
  target_path TEXT NOT NULL,
  capability TEXT NOT NULL,
  component TEXT NOT NULL,
  reason TEXT NOT NULL,
  actor TEXT NOT NULL,
  source TEXT NOT NULL,
  reviewed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS architecture_review_window ON architecture_semantic_reviews(project,reviewed_at);

CREATE TABLE IF NOT EXISTS architecture_execution_baselines (
    project TEXT NOT NULL,
    req_id TEXT NOT NULL,
    requirement_version INTEGER NOT NULL,
    plan_version INTEGER NOT NULL,
    baseline_commit TEXT NOT NULL,
    snapshot_commit TEXT NOT NULL,
    measured_at TEXT NOT NULL,
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
    digest TEXT NOT NULL,
    PRIMARY KEY (project,req_id,requirement_version,plan_version,baseline_commit,snapshot_commit)
);
CREATE TABLE IF NOT EXISTS requirement_code_candidates (
    req_id TEXT NOT NULL,
    plan_version INTEGER NOT NULL,
    candidate_version INTEGER NOT NULL,
    candidate_sha256 TEXT NOT NULL,
    requirement_version INTEGER NOT NULL,
    baseline_commit TEXT NOT NULL DEFAULT '',
    snapshot_commit TEXT NOT NULL DEFAULT '',
    diff_path TEXT NOT NULL,
    diff_sha256 TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (req_id, plan_version, candidate_version)
);
CREATE INDEX IF NOT EXISTS requirement_code_candidates_by_sha
    ON requirement_code_candidates(req_id, plan_version, candidate_sha256);

CREATE TABLE IF NOT EXISTS requirement_commits (
    req_id TEXT NOT NULL,
    plan_version INTEGER NOT NULL,
    candidate_sha256 TEXT NOT NULL,
    commit_sha TEXT NOT NULL,
    commit_message TEXT NOT NULL,
    check_command_json TEXT NOT NULL,
    check_log_path TEXT NOT NULL,
    check_sha256 TEXT NOT NULL,
    files_json TEXT NOT NULL,
    committed_at TEXT NOT NULL,
    PRIMARY KEY (req_id, plan_version, candidate_sha256)
);

CREATE TABLE IF NOT EXISTS runtime_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ops_events (
    event_id TEXT PRIMARY KEY,
    project TEXT NOT NULL,
    resource_id TEXT NOT NULL,
    check_id TEXT NOT NULL,
    signature TEXT NOT NULL,
    severity TEXT NOT NULL,
    state TEXT NOT NULL,
    title TEXT NOT NULL,
    impact TEXT NOT NULL DEFAULT '',
    opened_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    recovered_at TEXT NOT NULL DEFAULT '',
    closed_at TEXT NOT NULL DEFAULT '',
    diagnosis_json TEXT NOT NULL DEFAULT '',
    diagnosis_path TEXT NOT NULL DEFAULT '',
    diagnosis_session TEXT NOT NULL DEFAULT '',
    fix_requirement_id TEXT NOT NULL DEFAULT '',
    decision TEXT NOT NULL DEFAULT '',
    decision_by TEXT NOT NULL DEFAULT '',
    decision_source TEXT NOT NULL DEFAULT '',
    decision_at TEXT NOT NULL DEFAULT '',
    human_involved INTEGER NOT NULL DEFAULT 0,
    human_reason TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS ops_events_by_signature ON ops_events (project, signature, state);
CREATE INDEX IF NOT EXISTS ops_events_by_state ON ops_events (project, state, opened_at);

CREATE TABLE IF NOT EXISTS ops_observations (
    event_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    at TEXT NOT NULL,
    kind TEXT NOT NULL,
    summary TEXT NOT NULL,
    detail_json TEXT NOT NULL DEFAULT '',
    evidence_path TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (event_id, seq)
);

CREATE TABLE IF NOT EXISTS ops_action_attempts (
    action_id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL,
    action_def_id TEXT NOT NULL,
    params_json TEXT NOT NULL DEFAULT '{}',
    state TEXT NOT NULL,
    authorization_source TEXT NOT NULL DEFAULT '',
    detail TEXT NOT NULL DEFAULT '',
    exit_code INTEGER,
    started_at TEXT NOT NULL,
    finished_at TEXT NOT NULL DEFAULT '',
    evidence_path TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS ops_action_attempts_by_event ON ops_action_attempts (event_id, started_at);

-- 只追加、不改写，页面按时间倒序展示最近若干条。
CREATE TABLE IF NOT EXISTS reliability_metric_samples (
    sample_id INTEGER PRIMARY KEY AUTOINCREMENT,
    project TEXT NOT NULL,
    sampled_at TEXT NOT NULL,
    revision TEXT NOT NULL DEFAULT '',
    payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS reliability_metric_samples_by_project
    ON reliability_metric_samples (project, sample_id);

CREATE TABLE IF NOT EXISTS deployment_intents (
    intent_id TEXT PRIMARY KEY,
    project TEXT NOT NULL,
    target_id TEXT NOT NULL,
    requirement_id TEXT NOT NULL,
    artifact_sha256 TEXT NOT NULL,
    artifact_path TEXT NOT NULL,
    artifact_version TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT '',
    approval TEXT NOT NULL DEFAULT 'owner',
    state TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS deployment_intents_by_target ON deployment_intents (target_id, created_at);
CREATE INDEX IF NOT EXISTS deployment_intents_by_requirement ON deployment_intents (requirement_id, created_at);

CREATE TABLE IF NOT EXISTS deployment_decisions (
    intent_id TEXT NOT NULL,
    decision TEXT NOT NULL,
    decided_by TEXT NOT NULL,
    decided_at TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS deployment_decisions_by_intent ON deployment_decisions (intent_id, decided_at);

CREATE TABLE IF NOT EXISTS delivery_rechecks (
    req_id TEXT NOT NULL,
    intent_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    state TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (req_id, intent_id, event_id)
);
CREATE INDEX IF NOT EXISTS delivery_rechecks_by_req ON delivery_rechecks (req_id, state);

CREATE TABLE IF NOT EXISTS delivery_handoffs (
    req_id TEXT NOT NULL,
    candidate_sha256 TEXT NOT NULL,
    target_id TEXT NOT NULL,
    state TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (req_id, candidate_sha256, target_id)
);

CREATE TABLE IF NOT EXISTS deployment_attempts (
    intent_id TEXT NOT NULL,
    op TEXT NOT NULL,
    state TEXT NOT NULL,
    exit_code INTEGER NOT NULL DEFAULT -1,
    result_json TEXT NOT NULL DEFAULT '',
    detail TEXT NOT NULL DEFAULT '',
    tool_sha256 TEXT NOT NULL DEFAULT '',
    evidence_path TEXT NOT NULL DEFAULT '',
    started_at TEXT NOT NULL,
    finished_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS deployment_attempts_by_intent ON deployment_attempts (intent_id, started_at);

CREATE TABLE IF NOT EXISTS deployment_tool_scripts (
    tool_id TEXT PRIMARY KEY,
    path TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    size INTEGER NOT NULL,
    recorded_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS deployment_tool_changes (
    change_id TEXT PRIMARY KEY,
    tool_id TEXT NOT NULL,
    path TEXT NOT NULL,
    previous_sha256 TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    changed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS deployment_tool_changes_by_tool ON deployment_tool_changes (tool_id, changed_at);

-- 分析时按 id 取索引、按 path/ref 读正文，并据此生成注入摘要。
CREATE TABLE IF NOT EXISTS library_entries (
    id TEXT PRIMARY KEY,
    path TEXT NOT NULL,
    ref TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL,
    status TEXT NOT NULL,
    topics_json TEXT NOT NULL,
    summary TEXT NOT NULL,
    always INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    declared_at TEXT NOT NULL,
    synced_at TEXT NOT NULL,
    missing INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS library_entries_by_status ON library_entries (status, missing);

CREATE TABLE IF NOT EXISTS library_entry_versions (
  id TEXT NOT NULL,
  version INTEGER NOT NULL,
  status TEXT NOT NULL,
  domain TEXT NOT NULL,
  body_sha256 TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  path TEXT NOT NULL,
  change_reason TEXT NOT NULL,
  changed_by TEXT NOT NULL,
  trigger_req TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  PRIMARY KEY (id, version)
);
CREATE INDEX IF NOT EXISTS library_entry_versions_by_id
  ON library_entry_versions (id, version DESC);

CREATE TABLE IF NOT EXISTS system_state_snapshots (
  snapshot_id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  summary TEXT NOT NULL,
  body_path TEXT NOT NULL,
  body_sha256 TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS system_state_by_at ON system_state_snapshots (at DESC);

CREATE TABLE IF NOT EXISTS knowledge_sources (
  source_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  kind TEXT NOT NULL,
  imported_by TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active'
);

CREATE TABLE IF NOT EXISTS knowledge_chunks (
  source_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  text TEXT NOT NULL,
  locator TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (source_id, seq)
);

CREATE TABLE IF NOT EXISTS library_rebuild_proposals (
    project TEXT NOT NULL,
    run_id TEXT NOT NULL,
    entry_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('proposed','stale')),
    base_version INTEGER NOT NULL,
    base_sha256 TEXT NOT NULL,
    draft_body TEXT NOT NULL,
    source_json TEXT NOT NULL,
    reason TEXT NOT NULL,
    digest TEXT NOT NULL,
    confirmed_at TEXT NOT NULL DEFAULT '',
    confirmed_by TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (project,run_id,entry_id)
);

CREATE TABLE IF NOT EXISTS library_rebuilds (
  run_id TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  status TEXT NOT NULL,
  stage TEXT NOT NULL,
  requested_by TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  pid INTEGER NOT NULL DEFAULT 0,
  batch_log_json TEXT NOT NULL DEFAULT '[]',
  materials INTEGER NOT NULL DEFAULT 0,
  batches INTEGER NOT NULL DEFAULT 0,
  batches_done INTEGER NOT NULL DEFAULT 0,
  candidates INTEGER NOT NULL DEFAULT 0,
  published INTEGER NOT NULL DEFAULT 0,
  drafts INTEGER NOT NULL DEFAULT 0,
  conflicts INTEGER NOT NULL DEFAULT 0,
  unresolved INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL DEFAULT '',
  report_path TEXT NOT NULL DEFAULT '',
  checkpoint_json TEXT NOT NULL DEFAULT '',
  published_json TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS library_rebuilds_by_project ON library_rebuilds (project, started_at);
`

export type SqlParam = string | number | bigint | Uint8Array | null

function ensureColumn(
  handle: DatabaseSync,
  table: string,
  column: string,
  definition: string,
): void {
  const rows = handle.prepare(`PRAGMA table_info(${table})`).all()
  if (rows.some((row) => String(row['name']) === column)) return
  handle.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
}

export interface OpenOptions {
  readonly readOnly?: boolean
}

import type { Row } from './rows.js'

export class Database {
  readonly handle: DatabaseSync
  readonly path: string
  private closed = false

  private constructor(handle: DatabaseSync, path: string) {
    this.handle = handle
    this.path = path
  }

  static open(path: string, options: OpenOptions = {}): Database {
    if (options.readOnly !== true) mkdirSync(dirname(path), { recursive: true })
    const handle = new DatabaseSync(path, { readOnly: options.readOnly ?? false })
    handle.exec('PRAGMA busy_timeout = 5000')
    if (options.readOnly !== true) {
      handle.exec('PRAGMA journal_mode = WAL')
      handle.exec('PRAGMA foreign_keys = OFF')
      handle.exec(SCHEMA)
      handle.exec(ARCHITECTURE_METRICS_SCHEMA)
      handle.exec(ARCHITECTURE_P1_SCHEMA)
      handle.exec(ARCHITECTURE_OBSERVATIONS_SCHEMA)
      handle.exec(ACTIVITY_SCHEMA)
      ensureColumn(
        handle,
        'requirement_commitment_resolutions',
        'decision_id',
        "TEXT NOT NULL DEFAULT ''",
      )
      ensureColumn(
        handle,
        'requirement_analysis_attempts',
        'library_digest',
        "TEXT NOT NULL DEFAULT ''",
      )
      ensureColumn(
        handle,
        'requirement_analysis_attempts',
        'library_review',
        "TEXT NOT NULL DEFAULT ''",
      )
      ensureColumn(
        handle,
        'requirement_analysis_attempts',
        'library_warnings',
        "TEXT NOT NULL DEFAULT '[]'",
      )
      ensureColumn(
        handle,
        'requirement_analysis_attempts',
        'failure_kind',
        "TEXT NOT NULL DEFAULT ''",
      )
      ensureColumn(
        handle,
        'requirement_analysis_attempts',
        'failure_code',
        "TEXT NOT NULL DEFAULT ''",
      )
      ensureColumn(
        handle,
        'requirement_analysis_attempts',
        'child_session_id',
        "TEXT NOT NULL DEFAULT ''",
      )
      ensureColumn(handle, 'requirement_reviews', 'child_session_id', "TEXT NOT NULL DEFAULT ''")
      ensureColumn(
        handle,
        'requirement_task_artifacts',
        'diff_files_json',
        "TEXT NOT NULL DEFAULT '[]'",
      )
      ensureColumn(handle, 'library_rebuilds', 'checkpoint_json', "TEXT NOT NULL DEFAULT ''")
      ensureColumn(handle, 'library_rebuilds', 'pid', 'INTEGER NOT NULL DEFAULT 0')
      ensureColumn(handle, 'library_rebuilds', 'batch_log_json', "TEXT NOT NULL DEFAULT '[]'")
      ensureColumn(handle, 'dev_sessions', 'session_kind', "TEXT NOT NULL DEFAULT 'legacy'")
      ensureColumn(handle, 'dev_sessions', 'parent_session_id', "TEXT NOT NULL DEFAULT ''")
      ensureColumn(handle, 'dev_sessions', 'handoff_from', "TEXT NOT NULL DEFAULT ''")
      ensureColumn(handle, 'library_entries', 'domain', "TEXT NOT NULL DEFAULT 'rule'")
      ensureColumn(handle, 'library_entries', 'entry_version', 'INTEGER NOT NULL DEFAULT 1')
      ensureColumn(handle, 'library_entries', 'body_sha256', "TEXT NOT NULL DEFAULT ''")
      ensureColumn(handle, 'library_entries', 'provenance_kind', "TEXT NOT NULL DEFAULT 'unknown'")
      ensureColumn(handle, 'library_entries', 'provenance_detail', "TEXT NOT NULL DEFAULT '{}'")
      ensureColumn(handle, 'library_entries', 'confirmed_version', 'INTEGER NOT NULL DEFAULT 0')
      ensureColumn(handle, 'library_entries', 'confirmed_by', "TEXT NOT NULL DEFAULT ''")
      ensureColumn(handle, 'library_entries', 'confirmed_at', "TEXT NOT NULL DEFAULT ''")
      ensureColumn(handle, 'library_entries', 'reviewed_by', "TEXT NOT NULL DEFAULT ''")
      ensureColumn(handle, 'library_entries', 'reviewed_at', "TEXT NOT NULL DEFAULT ''")
      handle.exec(`
        CREATE TABLE IF NOT EXISTS architecture_confirmation_history(
          entry_id TEXT NOT NULL, version INTEGER NOT NULL, body_sha256 TEXT NOT NULL,
          confirmed_by TEXT NOT NULL, confirmed_at TEXT NOT NULL, replaced_at TEXT NOT NULL,
          PRIMARY KEY(entry_id,version,body_sha256,confirmed_at)
        );
        CREATE TRIGGER IF NOT EXISTS architecture_preserve_confirmation
        BEFORE UPDATE OF confirmed_version ON library_entries
        WHEN OLD.confirmed_version > 0 AND NEW.confirmed_version > OLD.confirmed_version
          AND trim(OLD.confirmed_by)<>'' AND trim(NEW.confirmed_by)<>''
          AND julianday(OLD.confirmed_at)<julianday(NEW.confirmed_at)
        BEGIN
          INSERT OR IGNORE INTO architecture_confirmation_history
          SELECT OLD.id,version,body_sha256,OLD.confirmed_by,OLD.confirmed_at,NEW.confirmed_at
          FROM library_entry_versions WHERE id=OLD.id AND version=OLD.confirmed_version
          AND status='confirmed' AND julianday(created_at)<=julianday(OLD.confirmed_at);
        END;`)
    }
    return new Database(handle, path)
  }

  prepare(sql: string): {
    get: (...params: readonly SqlParam[]) => Row | undefined
    all: (...params: readonly SqlParam[]) => Row[]
    run: (...params: readonly SqlParam[]) => { changes: number; lastInsertRowid: number | bigint }
  } {
    const statement = this.handle.prepare(sql)
    return {
      get: (...params) => statement.get(...params),
      all: (...params) => statement.all(...params),
      run: (...params) => {
        const result = statement.run(...params)
        return { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid }
      },
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.handle.close()
  }

  transaction<T>(operation: () => T): T {
    this.handle.exec('BEGIN IMMEDIATE')
    try {
      const value = operation()
      this.handle.exec('COMMIT')
      return value
    } catch (error) {
      this.rollback()
      throw error
    }
  }

  private rollback(): boolean {
    try {
      this.handle.exec('ROLLBACK')
      return true
    } catch {
      return false
    }
  }
}

export function isoNow(now = new Date()): string {
  return now.toISOString()
}
