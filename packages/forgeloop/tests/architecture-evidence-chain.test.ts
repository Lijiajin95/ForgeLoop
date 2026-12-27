import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { withArchitectureMetrics } from '../src/records/architecture-metrics.js'
import { taskEvidenceChains } from '../src/records/architecture-evidence-chain.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { workflowObservationBatches } from '../src/records/architecture-workflow-observations.js'
import { libraryWorkflowEvidence } from '../src/records/architecture-library-workflow.js'
import { observationView } from '../src/domain/architecture-observations.js'
import { architectureObservationCatalog } from '../src/domain/architecture-observation-catalog.js'

const NOW = '2026-12-21T12:00:00.000Z'
const BASELINE = 'b'.repeat(40)
const COMMIT = 'c'.repeat(40)
const SHA = (value: string) => createHash('sha256').update(value).digest('hex')

let root = ''
let db: Database
let repo: Repository

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-evidence-chain-'))
  db = Database.open(join(root, 'records.sqlite'))
  repo = new Repository(db)
})

afterEach(() => {
  db.close()
  rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function requirement(id: string, project = 'p', status = 'committed') {
  db.handle
    .prepare(
      'INSERT INTO requirements(req_id,project,created_at,status,blocked_reason) VALUES(?,?,?,?,?)',
    )
    .run(id, project, '2026-12-21T09:00:00.000Z', status, status === 'blocked' ? 'blocked' : '')
}

function plan(reqId: string, version: number, tasks: readonly string[], requirementVersion = 1) {
  db.handle
    .prepare(
      'INSERT INTO requirement_task_plans(req_id,plan_version,task_plan_id,plan,created_at) VALUES(?,?,?,?,?)',
    )
    .run(
      reqId,
      version,
      'plan-' + reqId + '-' + version,
      JSON.stringify({
        task_plan_id: 'plan-' + reqId + '-' + version,
        requirement_id: reqId,
        plan_version: version,
        requirement_version: requirementVersion,
        tasks: tasks.map((task_id) => ({ task_id })),
      }),
      '2026-12-21T09:01:00.000Z',
    )
}

function run(reqId: string, taskId: string, seconds: number) {
  repo.recordTaskRun({
    requirementId: reqId,
    planVersion: 1,
    taskId,
    state: 'delivered',
    reason: '',
    executedSeconds: seconds,
    updatedAt: '2026-12-21T09:30:00.000Z',
  })
}

function artifact(
  reqId: string,
  taskId: string,
  diffSha: string,
  options: {
    baseline?: string
    files?: readonly string[]
    at?: string
    planVersion?: number
  } = {},
) {
  const at = options.at ?? '2026-12-21T09:20:00.000Z'
  repo.recordTaskArtifact({
    requirementId: reqId,
    planVersion: options.planVersion ?? 1,
    taskId,
    candidateSha256: diffSha,
    testEvidenceSha256: SHA(reqId + taskId + 'test'),
    reviewSha256: SHA(reqId + taskId + 'review'),
    acceptance: 'acceptance',
    authorizationSource: 'system-admission:adm-1',
    recordedAt: at,
    baselineCommit: options.baseline ?? BASELINE,
    ...(options.files === undefined ? {} : { diffFiles: options.files }),
  })
  repo.recordEvidence({
    requirementId: reqId,
    planVersion: options.planVersion ?? 1,
    taskId,
    baselineCommit: options.baseline ?? BASELINE,
    workspacePath: '',
    candidatePath: '',
    testLogPath: '',
    reviewPath: '',
    devSession: '',
    reviewSession: '',
    recordedAt: at,
  })
}

function candidate(reqId: string, version: number, identity: string, diffSha: string) {
  repo.recordCodeCandidate({
    requirementId: reqId,
    planVersion: 1,
    candidateVersion: version,
    candidateSha256: identity,
    requirementVersion: 1,
    baselineCommit: BASELINE,
    snapshotCommit: 's'.repeat(40),
    diffPath: '/tmp/' + identity + '.diff',
    diffSha256: diffSha,
    createdAt: '2026-12-21T09:25:00.000Z',
  })
}

function commit(
  reqId: string,
  identity: string,
  files: readonly string[],
  options: { commitSha?: string; at?: string } = {},
) {
  repo.recordCommit({
    requirementId: reqId,
    planVersion: 1,
    candidateSha256: identity,
    commitSha: options.commitSha ?? COMMIT,
    commitMessage: 'delivery',
    checkCommand: ['node', 'scripts/m1-check.mjs'],
    checkLogPath: '',
    checkSha256: '',
    files,
    committedAt: options.at ?? '2026-12-21T10:00:00.000Z',
  })
}

function viewOf(
  batches: ReturnType<typeof workflowObservationBatches>,
  key: string,
  commitSha: string | null = COMMIT,
  to = NOW,
) {
  const definition = architectureObservationCatalog[key]
  if (!definition) throw new Error('missing definition ' + key)
  return observationView(
    key,
    definition,
    { from: null, to, commit: commitSha },
    batches.filter((batch) => batch.metric === key),
  )
}

describe('architecture task evidence chain', () => {
  it('links a single-task diff to the candidate identity and commit, and counts runs without artifacts', () => {
    requirement('r1')
    plan('r1', 1, ['t1'])
    const diff1 = SHA('diff-1')
    candidate('r1', 1, 'a'.repeat(64), diff1)
    artifact('r1', 't1', diff1)
    run('r1', 't1', 12)
    commit('r1', 'a'.repeat(64), ['src/a.ts', 'src/b.ts'])

    requirement('r2')
    plan('r2', 1, ['t2'])
    run('r2', 't2', 5)

    const batches = workflowObservationBatches(db.handle, 'p', {
      from: null,
      to: NOW,
      commit: null,
    })
    for (const batch of batches) repo.architectureObservations.record('p', batch)
    const views = repo.architectureObservations.read('p', { from: null, to: NOW, commit: null })
    const trace = views.find((row) => row.key === 'traceability')
    expect(
      trace?.values.find((value) => value.label[1] === 'Complete traceability rate'),
    ).toMatchObject({
      value: 0.5,
      numerator: 1,
      denominator: 2,
    })
    expect(trace?.exclusions.map((item) => item.reason)).toContain('no-artifact')
    const impact = views.find((row) => row.key === 'task-impact')
    expect(
      impact?.values.find((value) => value.label[1] === 'Files per linked task'),
    ).toMatchObject({
      value: 2,
      denominator: 1,
    })
  })

  it('follows explicit repair lineage and keeps per-task files separate from final commit files', () => {
    requirement('r3')
    plan('r3', 1, ['t1', 't2'])
    const diffA = SHA('task-a')
    const diffB = SHA('task-b')
    const combined = SHA('combined')
    const v1 = '1'.repeat(64)
    const v2 = '2'.repeat(64)
    candidate('r3', 1, v1, combined)
    candidate('r3', 2, v2, SHA('repaired'))
    commit('r3', v2, ['src/a.ts', 'src/b.ts', 'src/c.ts'], { commitSha: COMMIT })
    artifact('r3', 't1', diffA, { files: ['src/a.ts'] })
    artifact('r3', 't2', diffB, { files: ['src/b.ts'] })
    run('r3', 't1', 10)
    run('r3', 't2', 10)
    repo.taskEvidence.recordTaskCandidateLink({
      requirementId: 'r3',
      planVersion: 1,
      taskId: 't1',
      taskDiffSha256: diffA,
      candidateSha256: v1,
      relation: 'integration',
      requirementVersion: 1,
      baselineCommit: BASELINE,
      createdAt: '2026-12-21T09:25:00.000Z',
    })
    repo.taskEvidence.recordTaskCandidateLink({
      requirementId: 'r3',
      planVersion: 1,
      taskId: 't2',
      taskDiffSha256: diffB,
      candidateSha256: v1,
      relation: 'integration',
      requirementVersion: 1,
      baselineCommit: BASELINE,
      createdAt: '2026-12-21T09:25:00.000Z',
    })
    repo.taskEvidence.recordCandidateLineage({
      requirementId: 'r3',
      planVersion: 1,
      predecessorCandidateSha256: v1,
      successorCandidateSha256: v2,
      relation: 'repair',
      requirementVersion: 1,
      baselineCommit: BASELINE,
      source: 'verification:issue-1',
      createdAt: '2026-12-21T09:50:00.000Z',
    })

    const workflow = workflowObservationBatches(db.handle, 'p', {
      from: null,
      to: NOW,
      commit: null,
    })
    for (const batch of workflow) repo.architectureObservations.record('p', batch)
    const views = repo.architectureObservations.read('p', { from: null, to: NOW, commit: null })
    const trace = views.find((row) => row.key === 'traceability')
    expect(
      trace?.values.find((value) => value.label[1] === 'Complete traceability rate'),
    ).toMatchObject({
      value: 1,
      denominator: 2,
    })
    const impact = libraryWorkflowEvidence(
      db.handle,
      { project: 'p', commit: COMMIT, at: NOW },
      {
        definitions: [{ ref: 'mapping@1', block: { commit: COMMIT } }],
        components: [{ id: 'core', files: ['src/a.ts', 'src/b.ts', 'src/c.ts'] }],
        componentRef: 'mapping@1',
      },
    )
    const taskImpact = viewOf(impact, 'task-impact')
    expect(taskImpact.status).not.toBe('missing')
    expect(
      taskImpact.values.find((value) => value.label[1] === 'Files per linked task'),
    ).toMatchObject({
      value: 1,
      denominator: 2,
    })
    expect(
      impact
        .flatMap((batch) => batch.samples)
        .every((sample) => sample.values['touchedFiles'] === 1),
    ).toBe(true)
  })

  it('keeps a blocked requirement with delivered tasks and no commit out of success and zero-file results', () => {
    requirement('r4', 'p', 'blocked')
    plan('r4', 1, ['core', 'backend', 'client'])
    candidate('r4', 1, '4'.repeat(64), SHA('r4-combined'))
    for (const task of ['core', 'backend', 'client']) {
      artifact('r4', task, SHA('r4-' + task), { files: ['src/' + task + '.ts'] })
      run('r4', task, 100)
    }
    const batches = workflowObservationBatches(db.handle, 'p', {
      from: null,
      to: NOW,
      commit: null,
    })
    for (const batch of batches) repo.architectureObservations.record('p', batch)
    const views = repo.architectureObservations.read('p', { from: null, to: NOW, commit: null })
    const trace = views.find((row) => row.key === 'traceability')
    expect(
      trace?.values.find((value) => value.label[1] === 'Complete traceability rate'),
    ).toMatchObject({
      value: 0,
      numerator: 0,
      denominator: 3,
    })
    expect(trace?.exclusions.map((item) => item.reason)).toContain('no-final-commit')
    const impact = views.find((row) => row.key === 'task-impact')
    expect(
      impact?.values.find((value) => value.label[1] === 'Files per linked task'),
    ).toMatchObject({
      value: null,
      denominator: 0,
    })
    expect(impact?.state).toBe('no-applicable-samples')
    expect(impact?.samples).toBe(0)
    expect(
      batches
        .filter((batch) => batch.metric === 'task-impact')
        .flatMap((batch) => batch.samples)
        .every((sample) => (sample.values['touchedFiles'] ?? 0) > 0),
    ).toBe(true)
  })
})

it('keeps attempts and unknown retention scoped to each task candidate under one final commit', () => {
  requirement('shared')
  plan('shared', 1, ['t1', 't2'])
  const firstDiff = SHA('shared-one')
  const secondDiff = SHA('shared-two')
  const firstId = '1'.repeat(64)
  const secondId = '2'.repeat(64)
  artifact('shared', 't1', firstDiff, { files: ['src/one.ts'] })
  artifact('shared', 't2', secondDiff, { files: ['src/two.ts'] })
  candidate('shared', 1, firstId, firstDiff)
  candidate('shared', 2, secondId, secondDiff)
  commit('shared', firstId, ['src/one.ts', 'src/two.ts'])
  commit('shared', secondId, ['src/one.ts', 'src/two.ts'])
  const attempts = [
    { id: 'shared-a1', candidate: firstId, verdict: 'pass', at: '2026-12-21T09:40:00.000Z' },
    { id: 'shared-a2', candidate: secondId, verdict: 'block', at: '2026-12-21T09:50:00.000Z' },
  ]
  for (const item of attempts) {
    db.handle
      .prepare(
        `INSERT INTO requirement_verification_attempts
            (attempt_id, req_id, plan_version, candidate_sha256, attempt_number, previous_attempt_id,
             requirement_version, workspace_sha256, verdict, failure_kind, blocking_json, reason,
             report_json, report_path, report_sha256, evidence_dir, session_id, verified_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        item.id,
        'shared',
        1,
        item.candidate,
        1,
        '',
        1,
        '',
        item.verdict,
        '',
        '[]',
        '',
        '{}',
        '',
        '',
        '',
        '',
        item.at,
      )
  }
  const unknownRetention = {
    acceptanceVerdict: null,
    retention: 'unknown',
    retentionLevel: 'unknown',
    retentionDetail: null,
    delivered: false,
    deployed: false,
  }
  expect(taskEvidenceChains(db.handle, { project: 'p', from: null, to: NOW })).toMatchObject([
    {
      id: 'shared/1/t1',
      commitSha: COMMIT,
      linkedCandidateSha256: firstId,
      evidenceCandidateSha256: firstId,
      linkRelation: 'direct',
      verificationAttempts: 1,
      verificationVerdict: 'pass',
      ...unknownRetention,
    },
    {
      id: 'shared/1/t2',
      commitSha: COMMIT,
      linkedCandidateSha256: secondId,
      evidenceCandidateSha256: secondId,
      linkRelation: 'direct',
      verificationAttempts: 1,
      verificationVerdict: 'block',
      ...unknownRetention,
    },
  ])
})

describe('architecture task evidence chain exclusions', () => {
  it('excludes cross-project, wrong-version, wrong-baseline and post-cutoff evidence and dedupes attempts', () => {
    requirement('other', 'other')
    plan('other', 1, ['t1'])
    artifact('other', 't1', SHA('other'))
    candidate('other', 1, '9'.repeat(64), SHA('other'))

    requirement('wrong-version')
    plan('wrong-version', 1, ['t1'])
    artifact('wrong-version', 't1', SHA('wv'))
    candidate('wrong-version', 1, '8'.repeat(64), SHA('wv'))
    db.handle
      .prepare('UPDATE requirement_code_candidates SET requirement_version = 2 WHERE req_id = ?')
      .run('wrong-version')

    requirement('wrong-baseline')
    plan('wrong-baseline', 1, ['t1'])
    artifact('wrong-baseline', 't1', SHA('wb'), { baseline: BASELINE })
    candidate('wrong-baseline', 1, '7'.repeat(64), SHA('wb'))
    db.handle
      .prepare('UPDATE requirement_code_candidates SET baseline_commit = ? WHERE req_id = ?')
      .run('d'.repeat(40), 'wrong-baseline')

    requirement('late-commit')
    plan('late-commit', 1, ['t1'])
    const lateDiff = SHA('late')
    artifact('late-commit', 't1', lateDiff, { at: '2026-12-21T11:00:00.000Z' })
    candidate('late-commit', 1, '6'.repeat(64), lateDiff)
    commit('late-commit', '6'.repeat(64), ['src/late.ts'], { at: '2026-12-21T13:00:00.000Z' })

    requirement('duplicates')
    plan('duplicates', 1, ['t1'])
    const dupDiff = SHA('dup')
    artifact('duplicates', 't1', dupDiff)
    candidate('duplicates', 1, '5'.repeat(64), dupDiff)
    candidate('duplicates', 2, '5'.repeat(64), dupDiff)
    commit('duplicates', '5'.repeat(64), ['src/dup.ts'])
    for (const attempt of [1, 2]) {
      db.handle
        .prepare(
          `INSERT INTO requirement_verification_attempts
            (attempt_id, req_id, plan_version, candidate_sha256, attempt_number, previous_attempt_id,
             requirement_version, workspace_sha256, verdict, failure_kind, blocking_json, reason,
             report_json, report_path, report_sha256, evidence_dir, session_id, verified_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          'dup-a' + attempt,
          'duplicates',
          1,
          '5'.repeat(64),
          attempt,
          attempt === 1 ? '' : 'dup-a1',
          1,
          '',
          'block',
          '',
          '[]',
          '',
          '{}',
          '',
          '',
          '',
          '',
          '2026-12-21T09:40:00.000Z',
        )
    }

    const batches = workflowObservationBatches(db.handle, 'p', {
      from: null,
      to: NOW,
      commit: null,
    })
    const trace = viewOf(batches, 'traceability', null)
    expect(trace.samples).toBe(4)
    expect(
      trace.values.find((value) => value.label[1] === 'Complete traceability rate'),
    ).toMatchObject({
      value: 0.25,
      numerator: 1,
      denominator: 4,
    })
    const reasons = trace.exclusions.map((item) => item.reason)
    expect(reasons).toEqual(
      expect.arrayContaining(['wrong-requirement-version', 'baseline-mismatch', 'no-final-commit']),
    )
  })

  it('attributes rework only to linked tasks with valid durations and dedupes cost declarations', () => {
    requirement('costs')
    plan('costs', 1, ['t1', 't2', 't3', 't4', 't5'])
    const tasks = ['t1', 't2', 't3', 't4', 't5']
    for (const task of tasks) {
      const diff = SHA('cost-' + task)
      artifact('costs', task, diff, { files: ['src/' + task + '.ts'] })
      run('costs', task, task === 't5' ? 0 : 10)
      if (task !== 't3')
        candidate('costs', task === 't1' ? 1 : Number(task.slice(1)) + 10, 'id-' + task, diff)
    }
    commit('costs', 'id-t1', ['src/t1.ts'])
    for (const task of ['t2', 't4', 't5']) {
      candidate('costs', 20 + Number(task.slice(1)), 'id-' + task, SHA('cost-' + task))
    }
    commit('costs', 'id-t2', ['src/t2.ts'])
    commit('costs', 'id-t4', ['src/t4.ts'])
    commit('costs', 'id-t5', ['src/t5.ts'])
    for (const task of tasks) {
      const diff = SHA('cost-' + task)
      if (task === 't3') {
        repo.taskEvidence.recordTaskCandidateLink({
          requirementId: 'costs',
          planVersion: 1,
          taskId: task,
          taskDiffSha256: diff,
          candidateSha256: 'id-t1',
          relation: 'direct',
          requirementVersion: 1,
          baselineCommit: BASELINE,
          createdAt: '2026-12-21T09:25:00.000Z',
        })
      }
    }
    // Replace the direct fallback plan by explicit direct links for single-task matching per task.
    const links = libraryWorkflowEvidence(
      db.handle,
      { project: 'p', commit: COMMIT, at: NOW },
      {
        definitions: [
          {
            ref: 'costs@1',
            block: {
              commit: COMMIT,
              taskCosts: [
                {
                  requirement: 'costs',
                  planVersion: 1,
                  task: 't1',
                  reason: 'rework',
                  reworkMs: 2000,
                },
                {
                  requirement: 'costs',
                  planVersion: 1,
                  task: 't2',
                  reason: 'too much',
                  reworkMs: 20000,
                },
                {
                  requirement: 'costs',
                  planVersion: 1,
                  task: 't3',
                  reason: 'blocked',
                  reworkMs: 1000,
                },
                {
                  requirement: 'costs',
                  planVersion: 1,
                  task: 't1',
                  reason: 'duplicate',
                  reworkMs: 1000,
                },
                {
                  requirement: 'costs',
                  planVersion: 1,
                  task: 't5',
                  reason: 'zero effort',
                  reworkMs: 0,
                },
              ],
            },
          },
        ],
        components: [
          { id: 'core', files: ['src/t1.ts', 'src/t2.ts', 'src/t3.ts', 'src/t4.ts', 'src/t5.ts'] },
        ],
        componentRef: 'costs@1',
      },
    )
    const debt = viewOf(links, 'change-burden-debt')
    expect(debt.values.find((value) => value.label[1] === 'Rework time share')).toMatchObject({
      value: 0.2,
      numerator: 2000,
      denominator: 10000,
    })
    expect(debt.exclusions.map((item) => item.reason)).toEqual(
      expect.arrayContaining(['invalid-rework-duration', 'duplicate-cost-declaration']),
    )
  })

  it('persists task file lists and explicit candidate lineage from repository writes', () => {
    requirement('writes')
    plan('writes', 1, ['t1'])
    const diff = SHA('write-diff')
    artifact('writes', 't1', diff, { files: ['src/a.ts', 'src/b.ts'] })
    expect(repo.taskArtifact('writes', 1, 't1')?.diffFiles).toEqual(['src/a.ts', 'src/b.ts'])
    repo.taskEvidence.recordTaskCandidateLink({
      requirementId: 'writes',
      planVersion: 1,
      taskId: 't1',
      taskDiffSha256: diff,
      candidateSha256: 'e'.repeat(64),
      relation: 'direct',
      requirementVersion: 1,
      baselineCommit: BASELINE,
      createdAt: NOW,
    })
    repo.taskEvidence.recordCandidateLineage({
      requirementId: 'writes',
      planVersion: 1,
      predecessorCandidateSha256: 'e'.repeat(64),
      successorCandidateSha256: 'f'.repeat(64),
      relation: 'repair',
      requirementVersion: 1,
      baselineCommit: BASELINE,
      source: 'test',
      createdAt: NOW,
    })
    expect(repo.taskEvidence.taskCandidateLinks('writes', 1, 't1')).toMatchObject([
      { taskDiffSha256: diff, candidateSha256: 'e'.repeat(64), relation: 'direct' },
    ])
    expect(repo.taskEvidence.candidateLineage('writes', 1)).toMatchObject([
      {
        predecessorCandidateSha256: 'e'.repeat(64),
        successorCandidateSha256: 'f'.repeat(64),
        relation: 'repair',
      },
    ])
  })
})

describe('evidence integrity at time boundaries', () => {
  const scope = { project: 'p', from: null, to: NOW }
  it('refuses a malformed cutoff and ignores tasks with no in-window observation', () => {
    expect(() => taskEvidenceChains(db.handle, { ...scope, to: 'invalid' })).toThrow(
      '缺少有效的截止时间',
    )
    requirement('late')
    plan('late', 1, ['task'])
    artifact('late', 'task', SHA('change'), { at: '2026-12-22T00:00:00Z' })
    expect(taskEvidenceChains(db.handle, scope)).toEqual([])
    run('late', 'task', 20)
    const results = taskEvidenceChains(db.handle, scope)
    expect(results[0]?.reasons).toContain('post-cutoff-artifact')
    expect(results[0]?.commitSha).toBeNull()
  })
  it.each(['{', '{}', '{"tasks":[null,{}]}'])(
    'rejects malformed plan evidence without attributing a commit: %s',
    (raw) => {
      requirement('bad')
      plan('bad', 1, ['t'])
      run('bad', 't', 5)
      artifact('bad', 't', SHA('change'))
      db.prepare('UPDATE requirement_task_plans SET plan=?').run(raw)
      expect(taskEvidenceChains(db.handle, scope)).toMatchObject([
        { requirementId: 'bad', commitSha: null },
      ])
    },
  )
  it('persists and reopens architecture evidence and skips invalid historical payloads', () => {
    const path = join(root, 'nested', 'measurements.sqlite')
    withArchitectureMetrics(path, (store) => {
      store.replaceHistory('p', [{ commit: COMMIT, committedAt: NOW }], {
        kind: 'history',
        commit: COMMIT,
        raw: '{}',
      })
    })
    expect(withArchitectureMetrics(path, (store) => store.history('p'))).toMatchObject([
      { commit: COMMIT },
    ])
    const handle = new DatabaseSync(path)
    try {
      handle.prepare("UPDATE architecture_commit_points SET payload_json='{}'").run()
    } finally {
      handle.close()
    }
    expect(withArchitectureMetrics(path, (store) => store.history('p'))).toEqual([])
  })
})

describe('resolution of candidate repairs', () => {
  const scope = { project: 'p', from: null, to: NOW }
  const req = 'repair'
  const original = SHA('original'),
    replacement = SHA('replacement'),
    diff = SHA('patch')

  function prepare() {
    requirement(req)
    plan(req, 1, ['edit'])
    artifact(req, 'edit', diff, { files: ['src/a.ts'] })
    candidate(req, 1, original, diff)
    candidate(req, 2, replacement, SHA('repair'))
    repo.taskEvidence.recordCandidateLineage({
      requirementId: req,
      planVersion: 1,
      predecessorCandidateSha256: original,
      successorCandidateSha256: replacement,
      relation: 'repair',
      requirementVersion: 1,
      baselineCommit: BASELINE,
      source: 'verification:issue-1',
      createdAt: '2026-12-21T09:50:00.000Z',
    })
  }

  it.each([
    ['stale version', 'UPDATE requirement_candidate_lineage SET requirement_version=2'],
    ['mismatched baseline', "UPDATE requirement_candidate_lineage SET baseline_commit='other'"],
    ['absent successor', 'DELETE FROM requirement_code_candidates WHERE candidate_version=2'],
    [
      'different successor version',
      'UPDATE requirement_code_candidates SET requirement_version=2 WHERE candidate_version=2',
    ],
  ])('does not attribute a final commit through a repair with %s', (_, change) => {
    prepare()
    commit(req, replacement, ['src/final.ts'])
    expect(taskEvidenceChains(db.handle, scope)).toMatchObject([
      { commitSha: COMMIT, linkedCandidateSha256: replacement },
    ])
    db.handle.exec(change)
    expect(taskEvidenceChains(db.handle, scope)).toMatchObject([
      {
        commitSha: null,
        linkedCandidateSha256: null,
        evidenceCandidateSha256: original,
        reasons: ['missing-candidate-lineage'],
      },
    ])
  })

  it('rejects ambiguous final commits and omits damaged commit timestamps', () => {
    prepare()
    expect(taskEvidenceChains(db.handle, scope)).toMatchObject([
      {
        evidenceCandidateSha256: null,
        commitSha: null,
        reasons: ['no-final-commit'],
      },
    ])
    commit(req, original, ['src/a.ts'], { commitSha: 'd'.repeat(40) })
    commit(req, replacement, ['src/b.ts'])
    expect(taskEvidenceChains(db.handle, scope)).toMatchObject([
      { commitSha: null, reasons: ['ambiguous-final-commit'] },
    ])
    db.prepare(
      "UPDATE requirement_commits SET committed_at='invalid' WHERE candidate_sha256=?",
    ).run(original)
    expect(taskEvidenceChains(db.handle, scope)).toMatchObject([
      { commitSha: COMMIT, commitFiles: ['src/b.ts'] },
    ])
  })

  it('keeps an invalid file list out of the file count even if the final commit is known', () => {
    prepare()
    commit(req, replacement, ['src/b.ts'])
    db.handle.exec(`UPDATE requirement_commits SET files_json='["good",42]';
      UPDATE requirement_task_artifacts SET diff_files_json='{' `)
    expect(taskEvidenceChains(db.handle, scope)).toMatchObject([
      { commitSha: COMMIT, commitFiles: [], files: [] },
    ])
  })

  it('rejects an explicit integration link whose destination has a conflicting baseline', () => {
    requirement(req)
    plan(req, 1, ['edit'])
    artifact(req, 'edit', diff)
    candidate(req, 1, replacement, SHA('integrated'))
    repo.taskEvidence.recordTaskCandidateLink({
      requirementId: req,
      planVersion: 1,
      taskId: 'edit',
      taskDiffSha256: diff,
      candidateSha256: replacement,
      relation: 'integration',
      requirementVersion: 1,
      baselineCommit: BASELINE,
      createdAt: NOW,
    })
    commit(req, replacement, ['integrated.ts'])
    db.prepare('UPDATE requirement_code_candidates SET baseline_commit=?').run('d'.repeat(40))
    expect(taskEvidenceChains(db.handle, scope)).toMatchObject([
      { commitSha: null, reasons: ['baseline-mismatch'] },
    ])
  })
})

it('does not treat a corrupt plan or task linkage from a different patch as commit evidence', () => {
  requirement('invalid-link')
  plan('invalid-link', 1, ['t'])
  artifact('invalid-link', 't', SHA('current'))
  candidate('invalid-link', 1, SHA('candidate'), SHA('other'))
  commit('invalid-link', SHA('candidate'), ['src/a.ts'])
  repo.taskEvidence.recordTaskCandidateLink({
    requirementId: 'invalid-link',
    planVersion: 1,
    taskId: 't',
    taskDiffSha256: SHA('other'),
    candidateSha256: SHA('candidate'),
    relation: 'integration',
    requirementVersion: 1,
    baselineCommit: BASELINE,
    createdAt: NOW,
  })
  db.handle.exec('UPDATE requirement_task_plans SET plan=CAST(plan AS BLOB)')
  expect(taskEvidenceChains(db.handle, { project: 'p', from: null, to: NOW })).toMatchObject([
    { commitSha: null, reasons: ['no-linked-candidate'] },
  ])
})

it('rejects impact samples when different archived task identities collapse to one display path', () => {
  const fixture = [
    ['r', 'nested/1/edit'],
    ['r/1/nested', 'edit'],
  ] as const
  for (const [req, taskId] of fixture) {
    requirement(req)
    plan(req, 1, [taskId])
    const diff = SHA('change ' + req)
    const source = SHA('candidate ' + req)
    artifact(req, taskId, diff, { files: ['src/entry.ts'] })
    candidate(req, 1, source, diff)
    commit(req, source, ['src/entry.ts'])
  }
  const chains = taskEvidenceChains(db.handle, {
    project: 'p',
    from: null,
    to: NOW,
    commit: COMMIT,
  })
  expect(chains.map((chain) => chain.id)).toEqual(['r/1/nested/1/edit', 'r/1/nested/1/edit'])
  const batches = libraryWorkflowEvidence(
    db.handle,
    { project: 'p', commit: COMMIT, at: NOW },
    {
      definitions: [{ ref: 'test', block: { commit: COMMIT } }],
      components: [{ id: 'core', files: ['src/entry.ts'] }],
      componentRef: 'test',
    },
  )
  expect(batches.find((row) => row.metric === 'task-impact')).toBeUndefined()
})

it('keeps the first task observation and the latest dated verdict in an imported snapshot with repeated rows', () => {
  const id = 'repeat'
  const diff = SHA('patch')
  const identity = SHA('verified')
  requirement(id)
  plan(id, 1, ['check'])
  run(id, 'check', 7)
  artifact(id, 'check', diff)
  candidate(id, 1, identity, diff)
  commit(id, identity, ['source.ts'])
  db.handle.exec(`
    CREATE TEMP TABLE requirement_task_runs AS SELECT * FROM main.requirement_task_runs;
    INSERT INTO requirement_task_runs SELECT req_id,plan_version,task_id,state,reason,99,updated_at FROM main.requirement_task_runs;
    CREATE TEMP TABLE requirement_business_reviews AS SELECT * FROM main.requirement_business_reviews;
  `)
  const review = db.prepare(
    `INSERT INTO requirement_business_reviews(req_id,plan_version,candidate_sha256,requirement_version,verification_sha256,verdict,report_json,report_path,report_sha256,session_id,reviewed_at) VALUES(?,1,?,1,'',?,'{}','','','',?)`,
  )
  review.run(id, identity, 'block', '2026-12-21T09:31:00.000Z')
  review.run(id, identity, 'pass', '2026-12-21T10:00:00.000Z')
  review.run(id, identity, 'block', '2026-12-21T09:35:00.000Z')
  const evidence = taskEvidenceChains(db.handle, { project: 'p', from: null, to: NOW })
  expect(evidence).toMatchObject([
    { requirementId: id, runSeconds: 7, acceptanceVerdict: 'pass', commitSha: COMMIT },
  ])
})

it('refuses to associate a candidate with a nonnumeric historical version', () => {
  const diff = SHA('corrupt')
  const identity = SHA('untrusted-version')
  requirement('dirty')
  plan('dirty', 1, ['check'])
  artifact('dirty', 'check', diff)
  candidate('dirty', 1, identity, diff)
  commit('dirty', identity, ['src/a.ts'])
  db.handle.exec("UPDATE requirement_code_candidates SET requirement_version='legacy'")
  const evidence = taskEvidenceChains(db.handle, { project: 'p', from: null, to: NOW })
  expect(evidence).toMatchObject([
    { requirementId: 'dirty', commitSha: null, reasons: ['wrong-requirement-version'] },
  ])
})
