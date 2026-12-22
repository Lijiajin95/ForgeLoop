import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { taskEvidenceChains } from '../src/records/architecture-evidence-chain.js'
import { workflowObservationBatches } from '../src/records/architecture-workflow-observations.js'
import { observationView } from '../src/domain/architecture-observations.js'
import { architectureObservationCatalog } from '../src/domain/architecture-observation-catalog.js'
import {
  compareTaskRetention,
  RETENTION_ALGORITHM_VERSION,
} from '../src/domain/architecture-retention.js'

const NOW = '2026-12-21T12:00:00.000Z'
const BASELINE = 'b'.repeat(40)
const COMMIT = 'c'.repeat(40)
const SHA = (value: string) => createHash('sha256').update(value).digest('hex')

function definitionOf(key: string) {
  const definition = architectureObservationCatalog[key]
  if (definition === undefined) throw new Error('missing definition ' + key)
  return definition
}

let root = ''
let db: Database
let repo: Repository

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-task-retention-'))
  db = Database.open(join(root, 'records.sqlite'))
  repo = new Repository(db)
})

afterEach(() => {
  db.close()
  rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function diff(path: string, added: readonly string[]): string {
  return [
    `diff --git a/${path} b/${path}`,
    'index 1111111..2222222 100644',
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -1,1 +1,${added.length + 1} @@`,
    ' context',
    ...added.map((line) => '+' + line),
  ].join('\n')
}

function requirement(id: string, status = 'committed') {
  db.handle
    .prepare(
      'INSERT INTO requirements(req_id,project,created_at,status,blocked_reason) VALUES(?,?,?,?,?)',
    )
    .run(id, 'p', '2026-12-21T09:00:00.000Z', status, status === 'blocked' ? 'blocked' : '')
}

function plan(reqId: string, tasks: readonly string[]) {
  db.handle
    .prepare(
      'INSERT INTO requirement_task_plans(req_id,plan_version,task_plan_id,plan,created_at) VALUES(?,?,?,?,?)',
    )
    .run(
      reqId,
      1,
      'plan-' + reqId,
      JSON.stringify({
        task_plan_id: 'plan-' + reqId,
        requirement_id: reqId,
        plan_version: 1,
        requirement_version: 1,
        tasks: tasks.map((task_id) => ({ task_id })),
      }),
      '2026-12-21T09:01:00.000Z',
    )
}

function run(reqId: string, taskId: string) {
  repo.recordTaskRun({
    requirementId: reqId,
    planVersion: 1,
    taskId,
    state: 'delivered',
    reason: '',
    executedSeconds: 10,
    updatedAt: '2026-12-21T09:30:00.000Z',
  })
}

function deliver(reqId: string, taskId: string, text: string, files: readonly string[]) {
  const path = join(root, reqId + '-' + taskId + '.diff')
  writeFileSync(path, text)
  repo.recordTaskArtifact({
    requirementId: reqId,
    planVersion: 1,
    taskId,
    candidateSha256: SHA(text),
    testEvidenceSha256: SHA('test-' + taskId),
    reviewSha256: SHA('review-' + taskId),
    acceptance: 'acceptance',
    authorizationSource: 'system-admission:adm-1',
    recordedAt: '2026-12-21T09:20:00.000Z',
    baselineCommit: BASELINE,
    diffFiles: files,
  })
  repo.recordEvidence({
    requirementId: reqId,
    planVersion: 1,
    taskId,
    baselineCommit: BASELINE,
    workspacePath: '',
    candidatePath: path,
    testLogPath: '',
    reviewPath: '',
    devSession: '',
    reviewSession: '',
    recordedAt: '2026-12-21T09:20:00.000Z',
  })
  return SHA(text)
}

function candidate(
  reqId: string,
  version: number,
  identity: string,
  diffText: string,
): { identity: string; diffSha: string; diffPath: string } {
  const diffPath = join(root, reqId + '-candidate-' + version + '.diff')
  writeFileSync(diffPath, diffText)
  const diffSha = SHA(diffText)
  repo.recordCodeCandidate({
    requirementId: reqId,
    planVersion: 1,
    candidateVersion: version,
    candidateSha256: identity,
    requirementVersion: 1,
    baselineCommit: BASELINE,
    snapshotCommit: 's'.repeat(40),
    diffPath,
    diffSha256: diffSha,
    createdAt: '2026-12-21T09:25:00.000Z',
  })
  return { identity, diffSha, diffPath }
}

function commit(reqId: string, identity: string, files: readonly string[]) {
  repo.recordCommit({
    requirementId: reqId,
    planVersion: 1,
    candidateSha256: identity,
    commitSha: COMMIT,
    commitMessage: 'delivery',
    checkCommand: ['node', 'scripts/m1-check.mjs'],
    checkLogPath: '',
    checkSha256: '',
    files,
    committedAt: '2026-12-21T10:00:00.000Z',
  })
}

function recordIdentity(
  reqId: string,
  candidateValue: { identity: string; diffSha: string },
  tasks: readonly {
    taskId: string
    taskDiffSha: string
    relation: 'direct' | 'integration'
    taskText: string
    candidateText: string
  }[],
) {
  repo.taskEvidence.recordCandidateIdentity({
    requirementId: reqId,
    planVersion: 1,
    requirementVersion: 1,
    baselineCommit: BASELINE,
    candidateSha256: candidateValue.identity,
    diffSha256: candidateValue.diffSha,
    createdAt: '2026-12-21T09:25:00.000Z',
    tasks: tasks.map((task) => {
      const retention = compareTaskRetention(task.taskText, task.candidateText)
      return {
        taskId: task.taskId,
        taskDiffSha256: task.taskDiffSha,
        relation: task.relation,
        retention: {
          level: retention.level,
          state: retention.state,
          filesTotal: retention.filesTotal,
          filesRetained: retention.filesRetained,
          addedTotal: retention.addedTotal,
          addedRetained: retention.addedRetained,
          details: JSON.stringify({ files: retention.files }),
          algorithmVersion: RETENTION_ALGORITHM_VERSION,
        },
      }
    }),
  })
}

function attempt(reqId: string, identity: string, number: number, verdict: string) {
  db.handle
    .prepare(
      `INSERT INTO requirement_verification_attempts
        (attempt_id, req_id, plan_version, candidate_sha256, attempt_number, requirement_version,
         verdict, report_json, report_path, report_sha256, evidence_dir, verified_at)
       VALUES (?, ?, 1, ?, ?, 1, ?, '{}', '', '', '', ?)`,
    )
    .run(
      reqId + '-' + identity.slice(0, 6) + '-' + String(number),
      reqId,
      identity,
      number,
      verdict,
      '2026-12-21T09:40:00.000Z',
    )
}

function review(reqId: string, identity: string, verdict: string) {
  db.handle
    .prepare(
      `INSERT INTO requirement_business_reviews
        (req_id, plan_version, candidate_sha256, requirement_version, verification_sha256,
         verdict, report_json, report_path, report_sha256, reviewed_at)
       VALUES (?, 1, ?, 1, '', ?, '{}', '', '', ?)`,
    )
    .run(reqId, identity, verdict, '2026-12-21T09:50:00.000Z')
}

function deliverable(reqId: string, identity: string, artifact: string) {
  db.handle
    .prepare(
      `INSERT INTO requirement_installable_deliveries
        (delivery_id, req_id, delivery_version, project, requirement_version, plan_version,
         candidate_sha256, commit_sha, package_version, artifact_sha256, tarball,
         instructions_path, instructions_sha256, instructions_bytes, verification_sha256,
         business_review_sha256, trial_target, trial_runtime_version, trial_artifact_sha256,
         available_at, recorded_at, evidence_dir)
       VALUES (?, ?, 1, 'p', 1, 1, ?, ?, '0.0.2', ?, '', '', '', 0, '', '', '', '', '', ?, ?, '')`,
    )
    .run(
      reqId + '-d1',
      reqId,
      identity,
      COMMIT,
      artifact,
      '2026-12-21T10:10:00.000Z',
      '2026-12-21T10:10:00.000Z',
    )
}

function intent(reqId: string, artifact: string, state: string) {
  db.handle
    .prepare(
      `INSERT INTO deployment_intents
        (intent_id, project, target_id, requirement_id, artifact_sha256, artifact_path,
         artifact_version, source, approval, state, created_at, updated_at)
       VALUES (?, 'p', 'self', ?, ?, '', '', '', 'owner', ?, ?, ?)`,
    )
    .run(
      reqId + '-i1',
      reqId,
      artifact,
      state,
      '2026-12-21T10:20:00.000Z',
      '2026-12-21T10:20:00.000Z',
    )
}

function chainsOf(reqId: string) {
  return taskEvidenceChains(db.handle, { project: 'p', from: null, to: NOW }).filter(
    (chain) => chain.requirementId === reqId,
  )
}

describe('task change retention evidence', () => {
  it('records full retention for a single-task direct candidate and separates acceptance, delivery and deployment', () => {
    requirement('r1')
    plan('r1', ['t1'])
    run('r1', 't1')
    const text = diff('src/a.ts', ['line-one', 'line-two'])
    const taskDiff = deliver('r1', 't1', text, ['src/a.ts'])
    const made = candidate('r1', 1, 'a'.repeat(64), text)
    commit('r1', made.identity, ['src/a.ts'])
    recordIdentity('r1', made, [
      {
        taskId: 't1',
        taskDiffSha: taskDiff,
        relation: 'direct',
        taskText: text,
        candidateText: text,
      },
    ])
    attempt('r1', made.identity, 1, 'pass')
    review('r1', made.identity, 'pass')
    deliverable('r1', made.identity, 'f'.repeat(64))
    intent('r1', 'f'.repeat(64), 'verified')

    const chain = chainsOf('r1')[0]
    expect(chain).toMatchObject({
      linkedCandidateSha256: made.identity,
      commitSha: COMMIT,
      linkRelation: 'direct',
      retention: 'full',
      retentionLevel: 'diff',
      retentionDetail: { filesTotal: 1, filesRetained: 1, addedTotal: 2, addedRetained: 2 },
      verificationAttempts: 1,
      verificationVerdict: 'pass',
      acceptanceVerdict: 'pass',
      delivered: true,
      deployed: true,
    })

    const batches = workflowObservationBatches(db.handle, 'p', {
      from: null,
      to: NOW,
      commit: null,
    })
    for (const batch of batches) repo.architectureObservations.record('p', batch)
    const retention = observationView(
      'task-retention',
      definitionOf('task-retention'),
      { from: null, to: NOW, commit: null },
      batches.filter((batch) => batch.metric === 'task-retention'),
    )
    expect(
      retention.values.find((value) => value.label[1] === 'Full task-change retention rate'),
    ).toMatchObject({ value: 1, numerator: 1, denominator: 1 })
    expect(
      retention.values.find((value) => value.label[1] === 'Tasks with retention evidence'),
    ).toMatchObject({ value: 1 })

    db.handle.prepare('DELETE FROM requirement_business_reviews WHERE req_id = ?').run('r1')
    db.handle.prepare('DELETE FROM deployment_intents WHERE requirement_id = ?').run('r1')
    const later = chainsOf('r1')[0]
    expect(later).toMatchObject({ acceptanceVerdict: null, delivered: true, deployed: false })
  })

  it('keeps two tasks editing the same file separate and marks only the overwritten task as overwritten', () => {
    requirement('r2')
    plan('r2', ['t1', 't2'])
    run('r2', 't1')
    run('r2', 't2')
    const first = diff('src/shared.ts', ['first-change'])
    const second = diff('src/shared.ts', ['second-change'])
    const firstDiff = deliver('r2', 't1', first, ['src/shared.ts'])
    const secondDiff = deliver('r2', 't2', second, ['src/shared.ts'])
    const candidateText = diff('src/shared.ts', ['second-change'])
    const made = candidate('r2', 1, 'b'.repeat(64), candidateText)
    commit('r2', made.identity, ['src/shared.ts'])
    recordIdentity('r2', made, [
      {
        taskId: 't1',
        taskDiffSha: firstDiff,
        relation: 'integration',
        taskText: first,
        candidateText,
      },
      {
        taskId: 't2',
        taskDiffSha: secondDiff,
        relation: 'integration',
        taskText: second,
        candidateText,
      },
    ])

    const chains = chainsOf('r2')
    expect(chains.map((chain) => [chain.taskId, chain.retention, chain.linkRelation])).toEqual([
      ['t1', 'overwritten', 'integration'],
      ['t2', 'full', 'integration'],
    ])
    expect(chains[0]?.retentionDetail).toEqual({
      filesTotal: 1,
      filesRetained: 1,
      addedTotal: 1,
      addedRetained: 0,
    })
  })

  it('classifies a repair candidate as partial retention and a repair that removes the change as removed', () => {
    requirement('r3')
    plan('r3', ['t1'])
    run('r3', 't1')
    const text = diff('src/a.ts', ['keep-me', 'change-me'])
    const taskDiff = deliver('r3', 't1', text, ['src/a.ts'])
    const v1 = candidate('r3', 1, '1'.repeat(64), text)
    const partialText = diff('src/a.ts', ['keep-me', 'different'])
    const v2 = candidate('r3', 2, '2'.repeat(64), partialText)
    commit('r3', v2.identity, ['src/a.ts'])
    recordIdentity('r3', v1, [
      {
        taskId: 't1',
        taskDiffSha: taskDiff,
        relation: 'direct',
        taskText: text,
        candidateText: text,
      },
    ])
    repo.taskEvidence.recordCandidateIdentity({
      requirementId: 'r3',
      planVersion: 1,
      requirementVersion: 1,
      baselineCommit: BASELINE,
      candidateSha256: v2.identity,
      diffSha256: v2.diffSha,
      createdAt: '2026-12-21T09:30:00.000Z',
      tasks: [
        {
          taskId: 't1',
          taskDiffSha256: taskDiff,
          relation: 'integration',
          retention: {
            ...(() => {
              const result = compareTaskRetention(text, partialText)
              return {
                level: result.level,
                state: result.state,
                filesTotal: result.filesTotal,
                filesRetained: result.filesRetained,
                addedTotal: result.addedTotal,
                addedRetained: result.addedRetained,
                details: JSON.stringify({ files: result.files }),
                algorithmVersion: RETENTION_ALGORITHM_VERSION,
              }
            })(),
          },
        },
      ],
      lineage: {
        predecessorCandidateSha256: v1.identity,
        relation: 'repair',
        source: 'verification:issue-1',
      },
    })
    expect(chainsOf('r3')[0]).toMatchObject({
      linkedCandidateSha256: v2.identity,
      commitSha: COMMIT,
      retention: 'partial',
      retentionDetail: { addedTotal: 2, addedRetained: 1, filesTotal: 1, filesRetained: 1 },
    })

    const removedText = diff('src/other.ts', ['totally-different'])
    requirement('r4')
    plan('r4', ['t1'])
    run('r4', 't1')
    const removedDiff = deliver('r4', 't1', text, ['src/a.ts'])
    const r4v1 = candidate('r4', 1, '3'.repeat(64), text)
    const r4v2 = candidate('r4', 2, '4'.repeat(64), removedText)
    commit('r4', r4v2.identity, ['src/a.ts'])
    recordIdentity('r4', r4v1, [
      {
        taskId: 't1',
        taskDiffSha: removedDiff,
        relation: 'direct',
        taskText: text,
        candidateText: text,
      },
    ])
    repo.taskEvidence.recordCandidateIdentity({
      requirementId: 'r4',
      planVersion: 1,
      requirementVersion: 1,
      baselineCommit: BASELINE,
      candidateSha256: r4v2.identity,
      diffSha256: r4v2.diffSha,
      createdAt: '2026-12-21T09:30:00.000Z',
      tasks: [
        {
          taskId: 't1',
          taskDiffSha256: removedDiff,
          relation: 'integration',
          retention: (() => {
            const result = compareTaskRetention(text, removedText)
            return {
              level: result.level,
              state: result.state,
              filesTotal: result.filesTotal,
              filesRetained: result.filesRetained,
              addedTotal: result.addedTotal,
              addedRetained: result.addedRetained,
              details: JSON.stringify({ files: result.files }),
              algorithmVersion: RETENTION_ALGORITHM_VERSION,
            }
          })(),
        },
      ],
      lineage: {
        predecessorCandidateSha256: r4v1.identity,
        relation: 'repair',
        source: 'verification:issue-2',
      },
    })
    expect(chainsOf('r4')[0]).toMatchObject({ retention: 'removed' })
    expect(chainsOf('r4')[0]?.retentionDetail).toMatchObject({ addedRetained: 0, filesRetained: 0 })
  })

  it('counts a reverify lineage once and keeps a verified-but-uncommitted task out of delivery', () => {
    requirement('r5', 'blocked')
    plan('r5', ['t1'])
    run('r5', 't1')
    const text = diff('src/a.ts', ['line'])
    const taskDiff = deliver('r5', 't1', text, ['src/a.ts'])
    const made = candidate('r5', 1, '5'.repeat(64), text)
    recordIdentity('r5', made, [
      {
        taskId: 't1',
        taskDiffSha: taskDiff,
        relation: 'direct',
        taskText: text,
        candidateText: text,
      },
    ])
    repo.taskEvidence.recordCandidateLineage({
      requirementId: 'r5',
      planVersion: 1,
      predecessorCandidateSha256: made.identity,
      successorCandidateSha256: made.identity,
      relation: 'reverify',
      requirementVersion: 1,
      baselineCommit: BASELINE,
      source: 'auto-retry',
      createdAt: '2026-12-21T09:45:00.000Z',
    })
    attempt('r5', made.identity, 1, 'pass')
    review('r5', made.identity, 'pass')
    const chain = chainsOf('r5')[0]
    expect(chain).toMatchObject({
      commitSha: null,
      retention: 'full',
      verificationAttempts: 1,
      verificationVerdict: 'pass',
      acceptanceVerdict: 'pass',
      delivered: false,
      deployed: false,
    })
    expect(chain?.reasons).toContain('no-final-commit')
    expect(chain?.commitFiles).toEqual([])
  })

  it('leaves an unrecoverable historical repair chain unlinked instead of guessing the latest candidate', () => {
    requirement('r6')
    plan('r6', ['t1'])
    run('r6', 't1')
    const text = diff('src/a.ts', ['line'])
    const taskDiff = deliver('r6', 't1', text, ['src/a.ts'])
    const v1 = candidate('r6', 1, '6'.repeat(64), text)
    const v2 = candidate('r6', 2, '7'.repeat(64), diff('src/a.ts', ['line', 'repair']))
    commit('r6', v2.identity, ['src/a.ts'])
    recordIdentity('r6', v1, [
      {
        taskId: 't1',
        taskDiffSha: taskDiff,
        relation: 'direct',
        taskText: text,
        candidateText: text,
      },
    ])
    const chain = chainsOf('r6')[0]
    expect(chain).toMatchObject({
      linkedCandidateSha256: null,
      commitSha: null,
      evidenceCandidateSha256: v1.identity,
      retention: 'full',
    })
    expect(chain?.reasons).toContain('missing-candidate-lineage')
  })
})

describe('task change retention evidence storage', () => {
  it('is idempotent on repeated save, visible to a second connection, and rolls back on write failure', () => {
    requirement('r7')
    plan('r7', ['t1'])
    run('r7', 't1')
    const text = diff('src/a.ts', ['line'])
    const taskDiff = deliver('r7', 't1', text, ['src/a.ts'])
    const made = candidate('r7', 1, '8'.repeat(64), text)
    const payload = {
      requirementId: 'r7',
      planVersion: 1,
      requirementVersion: 1,
      baselineCommit: BASELINE,
      candidateSha256: made.identity,
      diffSha256: made.diffSha,
      createdAt: '2026-12-21T09:25:00.000Z',
      tasks: [
        {
          taskId: 't1',
          taskDiffSha256: taskDiff,
          relation: 'direct' as const,
          retention: {
            level: 'diff' as const,
            state: 'full' as const,
            filesTotal: 1,
            filesRetained: 1,
            addedTotal: 1,
            addedRetained: 1,
            details: '{}',
            algorithmVersion: RETENTION_ALGORITHM_VERSION,
          },
        },
      ],
    }
    repo.taskEvidence.recordCandidateIdentity(payload)
    repo.taskEvidence.recordCandidateIdentity(payload)
    expect(repo.taskEvidence.taskCandidateLinks('r7', 1)).toHaveLength(1)
    expect(repo.taskEvidence.taskChangeEvidence('r7', 1)).toHaveLength(1)

    const second = Database.open(join(root, 'records.sqlite'))
    try {
      expect(new Repository(second).taskEvidence.taskChangeEvidence('r7', 1)).toHaveLength(1)
    } finally {
      second.close()
    }

    const firstTask = payload.tasks[0]
    if (firstTask === undefined) throw new Error('missing task payload')
    db.handle.exec(
      "CREATE TRIGGER fail_lineage BEFORE INSERT ON requirement_candidate_lineage BEGIN SELECT RAISE(ABORT, 'boom'); END",
    )
    expect(() =>
      repo.taskEvidence.recordCandidateIdentity({
        ...payload,
        requirementId: 'r7',
        candidateSha256: '9'.repeat(64),
        lineage: {
          predecessorCandidateSha256: made.identity,
          relation: 'repair',
          source: 'verification:issue-3',
        },
        tasks: [{ ...firstTask, taskId: 't2' }],
      }),
    ).toThrow('boom')
    expect(
      repo.taskEvidence.taskCandidateLinks('r7', 1).filter((row) => row.taskId === 't2'),
    ).toEqual([])
    expect(
      repo.taskEvidence.taskChangeEvidence('r7', 1).filter((row) => row.taskId === 't2'),
    ).toEqual([])
  })
})
