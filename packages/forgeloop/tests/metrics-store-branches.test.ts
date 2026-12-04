import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'

const PROJECT = 'metrics-branches'
const NOW = '2026-11-26T00:00:00.000Z'

let dir = ''
let repository: Repository

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-metrics-branches-'))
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
    `INSERT INTO requirement_verification_attempts
      (attempt_id, req_id, plan_version, candidate_sha256, attempt_number, requirement_version,
       verdict, failure_kind, report_json, report_path, report_sha256, evidence_dir, verified_at)
     VALUES ('att-1', 'req-a', 1, 'c1', 1, 1, 'block', 'test', '{}', '/r', 's', '/e', ?)`,
  ).run(NOW)
  db.prepare(
    `INSERT INTO human_interventions
      (intervention_id, req_id, project, actor, reason, started_at, ended_at, source, recorded_at)
     VALUES ('hi-1', 'req-a', ?, 'owner', '未结束处理', ?, '', 'test', ?)`,
  ).run(PROJECT, NOW, NOW)
})

afterEach(() => {
  repository.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('metric fact branches', () => {
  it('maps a non-pass verdict and an open intervention', () => {
    const facts = repository.devMetricFacts(PROJECT)
    expect(facts.attempts[0]).toMatchObject({ verdict: 'block', failureKind: 'test' })
    expect(facts.interventions[0]).toMatchObject({ reqId: 'req-a', endedAt: null })
    expect(repository.scenarioReports(PROJECT)).toEqual([{ at: NOW, scenarios: [] }])
  })
})
