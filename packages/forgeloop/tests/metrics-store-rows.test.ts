import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'

const PROJECT = 'metrics-rows'
const NOW = '2026-11-26T00:00:00.000Z'

let dir = ''
let repository: Repository

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-metrics-rows-'))
  repository = new Repository(Database.open(join(dir, 'records.sqlite')))
  repository.submit({
    reqId: 'req-a',
    project: PROJECT,
    text: '需求 A',
    submittedBy: 'owner',
    source: 'test',
    now: NOW,
  })
  const db = repository.db.handle
  db.prepare(
    `INSERT INTO requirement_dev_sessions
      (req_id, requirement_version, session_id, workspace, assigned_at)
     VALUES (?, 1, 's1', '/ws', ?)`,
  ).run('req-a', NOW)
  db.prepare(
    `INSERT INTO requirement_code_candidates
      (req_id, plan_version, candidate_version, candidate_sha256, requirement_version, diff_path, diff_sha256, created_at)
     VALUES (?, 1, 1, 'c1', 1, '/diff', 'd1', ?)`,
  ).run('req-a', NOW)
  db.prepare(
    `INSERT INTO requirement_commits
      (req_id, plan_version, candidate_sha256, commit_sha, commit_message, check_command_json, check_log_path, check_sha256, files_json, committed_at)
     VALUES (?, 1, 'c1', 'sha1', 'msg', '[]', '/log', 'l1', '[]', ?)`,
  ).run('req-a', NOW)
  db.prepare(
    `INSERT INTO requirement_verification_attempts
      (attempt_id, req_id, plan_version, candidate_sha256, attempt_number, requirement_version, verdict, failure_kind, report_json, report_path, report_sha256, evidence_dir, verified_at)
     VALUES ('att1', ?, 1, 'c1', 1, 1, 'pass', '', '{}', '/r', 's', '/e', ?)`,
  ).run('req-a', NOW)
  db.prepare(
    `INSERT INTO human_interventions
      (intervention_id, req_id, project, actor, reason, started_at, ended_at, source, recorded_at)
     VALUES ('hi1', ?, ?, 'owner', '测试介入', ?, ?, 'test', ?)`,
  ).run('req-a', PROJECT, NOW, NOW, NOW)
  db.prepare(
    `INSERT INTO requirement_stops
      (req_id, requested_by, reason, requested_at, resumed_by, resumed_at)
     VALUES (?, 'owner', '停止', ?, 'owner', ?)`,
  ).run('req-a', NOW, NOW)
})

afterEach(() => {
  repository.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('dev metric fact rows', () => {
  it('maps every fact table for the requested project', () => {
    const facts = repository.devMetricFacts(PROJECT)
    expect(facts.bindings).toEqual([
      expect.objectContaining({ reqId: 'req-a', requirementVersion: 1, at: NOW }),
    ])
    expect(facts.candidates).toEqual([
      expect.objectContaining({ reqId: 'req-a', planVersion: 1, candidateSha256: 'c1' }),
    ])
    expect(facts.commits).toEqual([
      expect.objectContaining({ reqId: 'req-a', candidateSha256: 'c1', at: NOW }),
    ])
    expect(facts.attempts).toEqual([
      expect.objectContaining({ reqId: 'req-a', verdict: 'pass', attemptNumber: 1 }),
    ])
    expect(facts.interventions).toEqual([
      expect.objectContaining({ reqId: 'req-a', actor: 'owner', startedAt: NOW, endedAt: NOW }),
    ])
    expect(repository.stopResumes(PROJECT)).toEqual([NOW])
  })
})
