import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'

const PROJECT = 'metrics-scenarios'
const NOW = '2026-11-26T00:00:00.000Z'

let dir = ''
let repository: Repository

function attempt(id: string, reqId: string, report: string, attemptNumber: number): void {
  repository.db.handle
    .prepare(
      `INSERT INTO requirement_verification_attempts
        (attempt_id, req_id, plan_version, candidate_sha256, attempt_number, requirement_version,
         verdict, failure_kind, report_json, report_path, report_sha256, evidence_dir, verified_at)
       VALUES (?, ?, 1, 'c1', ?, 1, 'pass', '', ?, '/r', 's', '/e', ?)`,
    )
    .run(id, reqId, attemptNumber, report, NOW)
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-metrics-scenarios-'))
  repository = new Repository(Database.open(join(dir, 'records.sqlite')))
  repository.submit({
    reqId: 'req-a',
    project: PROJECT,
    text: '需求 A',
    submittedBy: 'owner',
    source: 'test',
    now: NOW,
  })
  repository.submit({
    reqId: 'req-b',
    project: 'other',
    text: '需求 B',
    submittedBy: 'owner',
    source: 'test',
    now: NOW,
  })
})

afterEach(() => {
  repository.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('scenario reports', () => {
  it('maps pass/fail status and command counts, and skips malformed reports', () => {
    attempt(
      'att-1',
      'req-a',
      JSON.stringify({
        scenarios: [
          { scenario: '导出成功', status: 'pass', commands: ['smoke'] },
          { scenario: '空列表', status: 'fail', commands: [] },
          { scenario: '缺字段' },
        ],
      }),
      1,
    )
    attempt('att-2', 'req-a', '{oops', 2)
    attempt('att-3', 'req-b', JSON.stringify({ scenarios: [] }), 1)

    const reports = repository.scenarioReports(PROJECT)
    expect(reports).toHaveLength(1)
    expect(reports[0]?.at).toBe(NOW)
    expect(reports[0]?.scenarios).toEqual([
      { status: 'pass', commands: 1 },
      { status: 'fail', commands: 0 },
      { status: 'unknown', commands: 0 },
    ])
    expect(repository.scenarioReports('other')).toEqual([{ at: NOW, scenarios: [] }])
  })
})
