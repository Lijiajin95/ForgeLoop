import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Database } from '../src/records/db.js'
import {
  admissionBasisFromJson,
  nullableNum,
  num,
  verificationAttemptRow,
} from '../src/records/rows.js'
import { Repository } from '../src/records/repository.js'

let repo: Repository
const now = '2026-12-24T10:00:00Z'
const reqId = 'r1'
const project = 'demo'
const sessionId = 'worker'
const request = {
  reqId,
  project,
  requestId: 'rq1',
  planVersion: 1,
  action: 'advance',
  source: 'test',
  requestedBy: 'tester',
  now,
}
const submit = { reqId, project, text: 'deliver', submittedBy: 'tester', source: 'test', now }
const event = {
  eventId: 'incident',
  project,
  resourceId: 'server',
  checkId: 'ready',
  severity: 'major',
  state: 'open',
  title: 'lost contact',
  signature: 'lost',
  openedAt: now,
  updatedAt: now,
}

beforeEach(() => {
  repo = new Repository(Database.open(':memory:'))
})
afterEach(() => {
  repo.close()
})

describe('lost writes at the SQLite boundary', () => {
  it.each([
    ['requirements', () => repo.submit(submit), '写入后不可读'],
    [
      'requirement_stops',
      () =>
        repo.recordStop({
          requirementId: reqId,
          requestedBy: 'tester',
          reason: 'pause',
          requestedAt: now,
        }),
      '停止后无法读回',
    ],
    ['service_requests', () => repo.recordRequest(request), '写入后不可读'],
    ['ops_events', () => repo.createOpsEvent(event), '写入后不可读'],
    [
      'dev_sessions',
      () => repo.upsertDevSession({ sessionId, project, workspace: 'work', now }),
      '写入后不可读',
    ],
    [
      'requirement_dev_sessions',
      () =>
        repo.bindRequirementDevSession({
          sessionId,
          reqId,
          workspace: 'work',
          selectedBy: 'router',
          reason: 'idle',
          requirementVersion: 1,
          now,
        }),
      '写入后不可读',
    ],
    [
      'dev_session_summaries',
      () =>
        repo.recordDevSessionSummary({
          sessionId,
          reqId,
          summary: 'done',
          summarySha256: 'sha',
          summaryPath: 'summary.md',
          now,
        }),
      '写入后不可读',
    ],
    [
      'work_parents',
      () =>
        repo.lineage.recordWorkParent({ workKey: 'job', parentSessionId: 'parent', project, now }),
      '写入后不可读',
    ],
    [
      'session_links',
      () =>
        repo.lineage.recordSessionLink({
          parentSessionId: 'parent',
          childSessionId: sessionId,
          project,
          role: 'dev',
          state: 'running',
          now,
        }),
      '写入后不可读',
    ],
    [
      'customer_decisions',
      () =>
        repo.commitments.recordCustomerDecision({
          reqId,
          requirementVersion: 1,
          existingReqId: 'old',
          decision: 'reject',
          decidedBy: 'tester',
          decisionSource: 'test',
          reason: 'conflict',
          decidedAt: now,
        }),
      '写入后不可读',
    ],
  ] as const)('refuses success if %s loses a new record', (table, write, message) => {
    repo.db.handle.exec(
      'CREATE TEMP TRIGGER lose_write BEFORE INSERT ON ' +
        table +
        ' BEGIN SELECT RAISE(IGNORE); END',
    )
    expect(write).toThrow(message)
  })

  it('returns no owner when a pending request loses the claim update', () => {
    repo.recordRequest(request)
    repo.db.handle.exec(
      'CREATE TEMP TRIGGER lose_claim BEFORE UPDATE OF state ON service_requests BEGIN SELECT RAISE(IGNORE); END',
    )
    expect(repo.claimNextRequest('runner', now)).toBeNull()
    expect(repo.activeRequests()).toMatchObject([{ state: 'pending', attempts: 0 }])
    repo.db.handle.exec('DROP TRIGGER lose_claim')
    expect(repo.claimNextRequest('runner', now)).toMatchObject({ state: 'claimed', attempts: 1 })
  })

  it('retains the primary SQLite error when SQLite already rolled back the transaction', () => {
    repo.db.handle.exec(
      "CREATE TEMP TRIGGER reject_request BEFORE INSERT ON service_requests BEGIN SELECT RAISE(ROLLBACK,'request rejected'); END",
    )
    expect(() => repo.recordRequest(request)).toThrow('request rejected')
    expect(repo.pendingRequests()).toEqual([])
    repo.db.handle.exec('DROP TRIGGER reject_request')
    expect(repo.recordRequest(request).created).toBe(true)
  })
})

it('preserves consumed work and extension history when lifting a finite limit', () => {
  expect(repo.budget(reqId)).toEqual({ limit: 'unlimited', consumedSeconds: 0 })
  repo.ensureBudget(reqId, 30)
  repo.chargeBudget(reqId, 17)
  const extensions = [15, 'unlimited'] as const
  for (const seconds of extensions) {
    repo.recordBudgetExtension({
      reqId,
      seconds,
      source: 'test',
      extendedAt: now,
      extendedBy: 'tester',
    })
    expect(repo.extendBudget(reqId, seconds)).toBe(seconds === 15 ? 45 : 'unlimited')
  }
  expect(repo.extendBudget(reqId, 1)).toBe('unlimited')
  expect(repo.budget(reqId)).toEqual({ limit: 'unlimited', consumedSeconds: 17 })
  expect(repo.budgetExtensions(reqId).map((row) => row.seconds)).toEqual(extensions)
  expect(repo.budgetExtensions('other')).toEqual([])
})

it('retains sibling task evidence after discarding a single interrupted delivery', () => {
  for (const taskId of ['discard', 'keep']) {
    const key = {
      requirementId: reqId,
      planVersion: 1,
      taskId,
      baselineCommit: 'base',
      recordedAt: now,
    }
    repo.recordTaskArtifact({
      ...key,
      candidateSha256: 'code',
      testEvidenceSha256: 'tests',
      reviewSha256: 'review',
      acceptance: 'accepted',
      authorizationSource: 'test',
      diffFiles: ['main.ts'],
    })
    repo.recordEvidence({
      ...key,
      workspacePath: 'work',
      candidatePath: 'diff',
      testLogPath: 'test.log',
      reviewPath: 'review',
      devSession: 'dev',
      reviewSession: 'review',
    })
  }
  for (const payload of ['[3]', 'not-json']) {
    repo.db
      .prepare("UPDATE requirement_task_artifacts SET diff_files_json=? WHERE task_id='discard'")
      .run(payload)
    expect(repo.taskArtifact(reqId, 1, 'discard')?.diffFiles).toEqual([])
  }
  repo.deleteTaskDeliveryRecords(reqId, 1, 'discard')
  expect(repo.taskArtifact(reqId, 1, 'discard')).toBeNull()
  expect(repo.evidence(reqId, 1, 'discard')).toBeNull()
  expect(repo.taskArtifact(reqId, 1, 'keep')?.diffFiles).toEqual(['main.ts'])
  expect(repo.evidence(reqId, 1, 'keep')?.testLogPath).toBe('test.log')
})

it('handles legacy plans with omitted fields and corrupt task arrays', () => {
  const save = repo.db.prepare(
    'INSERT INTO requirement_task_plans (req_id,plan_version,task_plan_id,plan,created_at) VALUES (?,?,?,?,?)',
  )
  save.run(reqId, 1, 'first', 'null', now)
  save.run(
    reqId,
    2,
    'second',
    JSON.stringify({ tasks: [null, { task_id: 'stable', files: ['foo', 9] }] }),
    now,
  )
  expect(repo.taskPlan(reqId, 1)).toMatchObject({ project: '', requirementVersion: 1, tasks: [] })
  expect(repo.taskPlan(reqId, 2)?.tasks).toMatchObject([
    { taskId: '', files: [], testCommand: [], limits: { limitSeconds: -1, maxFailureRounds: -1 } },
    { taskId: 'stable', files: ['foo'] },
  ])
})

it('does not accept a corrupted list of candidate files as delivery evidence', () => {
  repo.recordCandidateBuild({
    reqId,
    planVersion: 1,
    candidateSha256: 'candidate',
    verificationSha256: 'verified',
    packageVersion: '1',
    artifactSha256: 'artifact',
    tarball: 'pkg',
    files: ['a.ts'],
    gitHead: 'head',
    builtAt: now,
    evidenceDir: 'evidence',
  })
  const update = repo.db.prepare('UPDATE requirement_candidate_builds SET files_json=?')
  update.run('  ')
  expect(repo.latestCandidateBuild(reqId)?.files).toEqual([])
  for (const invalid of ['{}', '[42]']) {
    update.run(invalid)
    expect(() => repo.latestCandidateBuild(reqId)).toThrow('期望字符串数组')
  }
})

it('treats corrupt deployment checks as unavailable and preserves installation identity', () => {
  repo.recordDeployment({
    reqId,
    planVersion: 1,
    candidateSha256: 'candidate',
    packageVersion: '1',
    targetProfile: 'web',
    artifactSha256: 'artifact',
    runtimeVersion: '1',
    state: 'pending',
    checks: [],
    evidenceDir: 'evidence',
    recordedBy: 'test',
    source: 'test',
    recordedAt: now,
  })
  for (const invalid of ['{}', '{']) {
    repo.db.prepare('UPDATE requirement_deployments SET checks_json=?').run(invalid)
    expect(repo.deployment(reqId, 1)).toMatchObject({ artifactSha256: 'artifact', checks: [] })
  }
})

it('clears human involvement explicitly when a mistaken attribution is corrected', () => {
  repo.createOpsEvent(event)
  repo.updateOpsEvent(event.eventId, { humanInvolved: true })
  expect(repo.updateOpsEvent(event.eventId, { humanInvolved: false }).humanInvolved).toBe(false)
  expect(repo.action('missing')).toBeNull()
})

it('rejects a lost revision instead of returning a stale requirement', () => {
  repo.submit(submit)
  repo.db.handle.exec(
    'CREATE TEMP TRIGGER lose_revision AFTER UPDATE ON requirements BEGIN DELETE FROM requirements WHERE req_id=NEW.req_id; END',
  )
  expect(() =>
    repo.appendVersion({ reqId, text: 'new text', revisedBy: 'tester', source: 'test', now }),
  ).toThrow('修订后不可读')
})

it.each(['closed', 'recovered'])(
  'preserves terminal incident state %s across interrupted action reconciliation',
  (state) => {
    repo.createOpsEvent({ ...event, state })
    repo.recordOpsActionAttempt({
      eventId: event.eventId,
      actionId: 'act',
      actionDefId: 'restart',
      startedAt: now,
      authorizationSource: 'test',
      state: 'running',
    })
    expect(repo.markRunningOpsActionsInterrupted(now)).toEqual([
      { actionId: 'act', eventId: event.eventId },
    ])
    expect(repo.opsEvent(event.eventId)?.state).toBe(state)
    expect(repo.markRunningOpsActionsInterrupted(now)).toEqual([])
  },
)

it('retains a re-verification edge independently of implementation repairs', () => {
  const edge = {
    requirementId: reqId,
    planVersion: 1,
    predecessorCandidateSha256: 'v1',
    successorCandidateSha256: 'v2',
    relation: 'reverify',
    requirementVersion: 1,
    baselineCommit: 'base',
    source: 'review',
    createdAt: now,
  } as const
  repo.taskEvidence.recordCandidateLineage(edge)
  expect(repo.taskEvidence.candidateLineage(reqId, 1)).toEqual([edge])
})

it('preserves review decisions without inventing details from malformed history', () => {
  repo.db
    .prepare(
      "INSERT INTO requirement_reviews(req_id,review_version,analysis_version,reviewer,verdict,summary,checks_json,prompt_version,created_at) VALUES(?,1,1,'tester','fail','missing detail',?,'v1',?)",
    )
    .run(reqId, JSON.stringify([{ check: 'goal', status: 'fail', detail: 4 }]), now)
  expect(repo.reviewStore.list(reqId)).toMatchObject([
    { checks: [{ check: 'goal', status: 'fail', detail: '' }] },
  ])
})

it('rejects invalid proposal kinds from the persistent queue', () => {
  const store = repo.libraryRebuildStore
  const key = { runId: 'scan', entryId: 'a', digest: 'a'.repeat(64) }
  repo.db
    .prepare(
      "INSERT INTO library_rebuilds(run_id,project,status,stage,started_at) VALUES('scan','demo','done','done',?)",
    )
    .run(now)
  store.saveProposals(project, [
    {
      ...key,
      kind: 'proposed',
      baseVersion: 0,
      baseSha256: '',
      draftBody: 'draft',
      sourceJson: '[]',
      reason: 'new',
      confirmedAt: '',
    },
  ])
  expect(store.proposal(project, key)?.kind).toBe('proposed')
  const corrupt = repo.db.prepare("UPDATE library_rebuild_proposals SET kind='unexpected'")
  expect(() => corrupt.run()).toThrow('CHECK constraint failed')
  repo.db.handle.exec('PRAGMA ignore_check_constraints=ON')
  try {
    corrupt.run()
  } finally {
    repo.db.handle.exec('PRAGMA ignore_check_constraints=OFF')
  }
  expect(() => store.pendingProposals(project)).toThrow('无效提案类型')
})

it('keeps empty or malformed legacy blocking lists out of the reported failure reasons', () => {
  expect(verificationAttemptRow({ blocking_json: '' }).blocking).toEqual([])
  expect(verificationAttemptRow({ blocking_json: '{}' }).blocking).toEqual([])
  expect(admissionBasisFromJson('null')).toMatchObject({
    analysisVersion: null,
    codeCommitAllowed: false,
    trustedSource: false,
  })
  expect(admissionBasisFromJson('{"analysisVersion":"8"}').analysisVersion).toBe(8)
})

it('distinguishes an absent SQLite result, SQL NULL, a stored zero and a numeric legacy string', () => {
  const none = repo.db.prepare('SELECT 1 AS n WHERE 0').get()
  const empty = repo.db.prepare('SELECT MAX(1) AS n WHERE 0').get()
  const zero = repo.db.prepare('SELECT 0 AS n').get()
  expect(num(none, 'n')).toBe(0)
  expect(num(none, 'n', 1)).toBe(1)
  expect(num(empty, 'n')).toBe(0)
  expect(num(zero, 'n', 1)).toBe(0)
  expect(nullableNum({ n: null }, 'n')).toBeNull()
  expect(nullableNum({ n: '12' }, 'n')).toBe(12)
  expect(num({ n: '23' }, 'n')).toBe(23)
})

it('reads the advance action from legacy requests whose action field is empty', () => {
  repo.recordRequest(request)
  repo.db.prepare("UPDATE service_requests SET action='' WHERE request_id=?").run(request.requestId)
  expect(repo.requestsFor(reqId)).toMatchObject([
    { requestId: request.requestId, action: 'advance' },
  ])
})
