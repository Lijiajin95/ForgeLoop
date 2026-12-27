import { createHash } from 'node:crypto'
import { deflateSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  architectureSyncStatus,
  claimArchitectureWrite,
  invalidWindowCommits,
  libraryStamp,
  queueArchitectureSync,
} from '../src/records/architecture-mainline.js'
import { appendReview, reviewHistory } from '../src/records/architecture-semantic-reviews.js'
import {
  projectDeliveryCosts,
  recordExecutionBaseline,
} from '../src/records/architecture-delivery.js'
import { taskEvidenceChains } from '../src/records/architecture-evidence-chain.js'
import { libraryWorkflowEvidence } from '../src/records/architecture-library-workflow.js'
import { workflowObservationBatches } from '../src/records/architecture-workflow-observations.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { requireValue } from './support/runtime.js'

const start = '2026-12-20T00:00:00.000Z'
const at = '2026-12-20T00:01:00.000Z'
const end = '2026-12-20T00:02:00.000Z'
const commit = 'c'.repeat(40)
const baseline = 'b'.repeat(40)
const artifact = 'f'.repeat(64)
const window = { from: null, to: end, commit }
const identity = {
  reqId: 'r',
  planVersion: 1,
  requirementVersion: 1,
  candidateSha256: 'a'.repeat(64),
}
const task = { requirementId: 'r', planVersion: 1, taskId: 'pack' }
let db: Database
let repo: Repository

beforeEach(() => {
  db = Database.open(':memory:')
  repo = new Repository(db)
})

afterEach(() => db.close())

function hash(text: string) {
  return createHash('sha256').update(text).digest('hex')
}

describe('architecture status and provenance', () => {
  it('reads a legacy database without sync status or semantic review tables', () => {
    db.handle.exec(
      'DROP TABLE architecture_mainline_sync; DROP TABLE architecture_semantic_reviews',
    )
    expect(architectureSyncStatus(db.handle, 'p')).toBeUndefined()
    expect(reviewHistory(db.handle, 'p', at)).toEqual([])
  })

  it('recognizes a queued sync and ignores an incompatible stored status', () => {
    const status = { state: 'queued', head: commit, updatedAt: at, total: 5, complete: 0 } as const
    expect(queueArchitectureSync(db.handle, 'p', status)).toBe(true)
    expect(architectureSyncStatus(db.handle, 'p')).toEqual(status)
    db.prepare('UPDATE architecture_mainline_sync SET status_json = ? WHERE project = ?').run(
      JSON.stringify({ ...status, state: 'legacy-discovering' }),
      'p',
    )
    expect(architectureSyncStatus(db.handle, 'p')).toBeUndefined()
  })

  it('extends a writer lease before and after recording an active scan', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(start)
      const lease = requireValue(claimArchitectureWrite(db.handle, 'p'))
      vi.setSystemTime(at)
      lease.renew()
      vi.setSystemTime('2026-12-20T00:02:30.000Z')
      expect(claimArchitectureWrite(db.handle, 'p')).toBeUndefined()
      lease.guard({
        state: 'scan',
        head: commit,
        total: 4,
        complete: 2,
        updatedAt: at,
        startedAt: at,
      })
      vi.setSystemTime('2026-12-20T00:03:30.000Z')
      lease.renew()
      expect(architectureSyncStatus(db.handle, 'p')).toMatchObject({
        state: 'scan',
        head: commit,
        complete: 2,
        updatedAt: '2026-12-20T00:03:30.000Z',
        elapsedMs: 150_000,
      })
      vi.setSystemTime('2026-12-20T00:05:00.000Z')
      expect(claimArchitectureWrite(db.handle, 'p')).toBeUndefined()
      lease.release()
      expect(claimArchitectureWrite(db.handle, 'p')).toBeDefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('binds a library stamp to versions and reviews visible at each commit cutoff', () => {
    const entry = {
      id: 'architecture.baseline',
      title: 'Architecture baseline',
      status: 'draft' as const,
      domain: 'design' as const,
      topics: [],
      summary: 'Project architecture baseline',
      path: 'library/baseline.md',
      ref: '',
      always: false,
      source: 'user:fixture',
      provenanceKind: 'user',
      updatedAt: start,
      body: 'baseline',
    }
    const first = {
      id: entry.id,
      version: 1,
      status: entry.status,
      domain: 'design' as const,
      bodySha256: hash(entry.body),
      bytes: 8,
      path: entry.path,
      changeReason: 'seed project baseline',
      changedBy: 'fixture',
      triggerReq: '',
      createdAt: start,
    }
    repo.libraryStore.publishVersion(first, entry)
    const original = libraryStamp(db.handle, 'p')
    repo.libraryStore.publishVersion(
      { ...first, version: 2, bodySha256: hash('revised baseline'), createdAt: end },
      { ...entry, body: 'revised baseline', updatedAt: end },
    )
    const revised = libraryStamp(db.handle, 'p')
    expect(revised.all).not.toBe(original.all)
    expect(revised.at(at)).toBe(original.at(at))
    expect(revised.at(end)).not.toBe(original.at(end))

    const decision = {
      id: entry.id,
      version: 2,
      digest: hash('revised baseline'),
      commit,
      action: 'reject',
      path: 'src/baseline.ts',
      target: 'src/baseline.ts',
      capability: '',
      component: '',
      reason: 'mapping did not match the implementation',
      reviewedAt: end,
    }
    const proof = { candidate: artifact, sessionId: 'fixture' }
    appendReview(db.handle, 'other', decision, proof)
    expect(libraryStamp(db.handle, 'p').all).toBe(revised.all)

    appendReview(db.handle, 'p', decision, proof)
    const reviewed = libraryStamp(db.handle, 'p')
    expect(reviewed.at(at)).toBe(revised.at(at))
    expect(reviewed.at(end)).not.toBe(revised.at(end))

    repo.libraryStore.sync([], end)
    expect(libraryStamp(db.handle, 'p').at(at)).not.toBe(reviewed.at(at))
  })
})

describe('window body integrity', () => {
  const measured = 'measured'
  const algorithmVersion = 'p1-window-fixture'
  const days = { kind: 'days', days: 30 } as const

  function body(spec: Record<string, unknown> = days) {
    return {
      algorithmVersion,
      status: measured,
      window: { cutoff: commit, spec, selectedCommits: [baseline, commit], selectedCommitCount: 2 },
    }
  }

  function encoded(report: unknown) {
    return { deflateV1: deflateSync(JSON.stringify(report)).toString('base64') }
  }

  function save(
    report: unknown,
    {
      key = 'last-30-days',
      project = 'p',
      sha = commit,
      table = 'architecture_evolution_windows',
    }: {
      key?: string
      project?: string
      sha?: string
      table?: 'architecture_evolution_windows' | 'architecture_weighted_propagation'
    } = {},
  ) {
    db.prepare(
      `INSERT INTO ${table} (project,commit_sha,window_key,algorithm_version,status,payload_json)
       VALUES (?,?,?,?,?,?) ON CONFLICT(project,commit_sha,window_key)
       DO UPDATE SET payload_json=excluded.payload_json`,
    ).run(project, sha, key, algorithmVersion, measured, JSON.stringify(report))
  }

  it('accepts plain and compressed windows for the selected project and commit', () => {
    save(body({ kind: 'commits', count: 10 }), { key: 'last-10-commits' })
    save(encoded(body()))
    save(encoded(body({ kind: 'range', from: baseline, to: commit })), {
      key: `range:${baseline}..${commit}`,
      table: 'architecture_weighted_propagation',
    })
    save({ deflateV1: 'not-compressed' }, { project: 'other' })
    save({ deflateV1: 'not-compressed' }, { sha: baseline })
    expect([...invalidWindowCommits(db.handle, 'p', [commit])]).toEqual([])
    expect([...invalidWindowCommits(db.handle, 'p', [baseline])]).toEqual([baseline])
    expect([...invalidWindowCommits(db.handle, 'other', [commit])]).toEqual([commit])
  })

  it.each([
    ['invalid encoding', { deflateV1: 'AAAA' }],
    ['non-object body', encoded(['measured'])],
    ['algorithm mismatch', { ...body(), algorithmVersion: 'from-another-run' }],
    ['status mismatch', { ...body(), status: 'missing' }],
    ['different cutoff', { ...body(), window: { ...body().window, cutoff: baseline } }],
    ['wrong window', encoded(body({ kind: 'commits', count: 10 }))],
    ['invalid specification', body({ kind: 'range', from: baseline, to: 'truncated' })],
    ['missing selection', { ...body(), window: { ...body().window, selectedCommits: null } }],
    [
      'incorrect selection count',
      { ...body(), window: { ...body().window, selectedCommitCount: 1 } },
    ],
    [
      'invalid commit identity',
      { ...body(), window: { ...body().window, selectedCommits: [commit, 'truncated'] } },
    ],
  ] as const)(
    'isolates a corrupt commit with %s and accepts its repaired window',
    (_label, report) => {
      save(report)
      save(encoded(body()), { table: 'architecture_weighted_propagation' })
      expect([...invalidWindowCommits(db.handle, 'p', [commit])]).toEqual([commit])
      save(encoded(body()))
      expect([...invalidWindowCommits(db.handle, 'p', [commit])]).toEqual([])
    },
  )
})

function candidate() {
  db.prepare(
    "INSERT INTO requirements(req_id,project,created_at,status) VALUES('r','p',?,'committed')",
  ).run(start)
  repo.recordCodeCandidate({
    ...identity,
    requirementId: 'r',
    candidateVersion: 1,
    baselineCommit: baseline,
    snapshotCommit: baseline,
    diffPath: 'change.diff',
    diffSha256: hash('change'),
    createdAt: at,
  })
}

function recordCommit() {
  repo.recordCommit({
    ...identity,
    requirementId: 'r',
    commitSha: commit,
    commitMessage: 'package',
    checkCommand: ['pnpm', 'test'],
    checkLogPath: 'checks.log',
    checkSha256: hash('checks'),
    files: ['src/z.ts', 'src/a.ts', 'src/z.ts'],
    committedAt: end,
  })
}

function verify(report: unknown) {
  const reportJson = JSON.stringify(report)
  const reportSha256 = hash(reportJson)
  repo.recordVerification({
    ...identity,
    attemptId: 'check',
    requirementId: 'r',
    workspaceSha256: hash('work'),
    verdict: 'pass',
    reportJson,
    reportSha256,
    reportPath: 'report.json',
    evidenceDir: 'evidence',
    sessionId: 'qa',
    verifiedAt: at,
  })
  return reportSha256
}

function review(verificationSha256: string) {
  const reportJson = JSON.stringify({
    ...identity,
    verdict: 'pass',
    attribution: { kind: 'acceptance' },
  })
  repo.recordBusinessReview({
    ...identity,
    requirementId: 'r',
    verdict: 'pass',
    reportJson,
    reportSha256: hash(reportJson),
    verificationSha256,
    reportPath: 'review.json',
    sessionId: 'review',
    reviewedAt: at,
  })
}

describe('delivery costs', () => {
  beforeEach(candidate)

  it('does not infer a review attribution from the verdict alone', () => {
    const digest = verify({ ...identity, verdict: 'pass', commands: [{ durationMs: 0 }] })
    review(digest)
    const report = JSON.stringify({ ...identity, verdict: 'pass' })
    db.prepare('UPDATE requirement_business_reviews SET report_json=?, report_sha256=?').run(
      report,
      hash(report),
    )
    expect(projectDeliveryCosts(db.handle, 'p', window).items).toMatchObject([
      {
        executed: 1,
        commandMs: 0,
        reviews: [{ kind: null, attempt: 'check', verdict: 'pass' }],
      },
    ])
  })

  it('binds reviews to the exact attempt and reports task, commit and build costs at their cutoffs', () => {
    repo.recordTaskRun({
      ...task,
      state: 'delivered',
      reason: '',
      executedSeconds: 12,
      updatedAt: at,
    })
    const verificationSha256 = verify({
      ...identity,
      verdict: 'pass',
      commands: [{ durationMs: 25 }, { reusedFrom: 'first' }],
    })
    review(verificationSha256)
    recordCommit()
    repo.recordCandidateBuild({
      ...identity,
      verificationSha256,
      packageVersion: '1',
      artifactSha256: artifact,
      tarball: 'package.tgz',
      files: ['index.js'],
      gitHead: commit,
      builtAt: end,
      evidenceDir: 'build',
    })
    expect(projectDeliveryCosts(db.handle, 'p', { from: start, to: at }).items).toMatchObject([
      {
        taskSeconds: 12,
        taskCount: 1,
        executed: 1,
        reused: 1,
        commandMs: 25,
        reviews: [{ attempt: 'check', kind: 'acceptance', verdict: 'pass' }],
        reviewBlocks: 0,
        committed: false,
        files: null,
        builds: [],
        leadMs: null,
        buildLeadMs: null,
      },
    ])
    expect(projectDeliveryCosts(db.handle, 'p', window)).toMatchObject({
      exclusions: [],
      items: [
        {
          tasks: [{ task: 'pack', plan: 1, state: 'delivered', seconds: 12 }],
          committed: true,
          firstCandidateCommitted: true,
          files: ['src/a.ts', 'src/z.ts'],
          commitHistory: [{ commit, candidate: identity.candidateSha256, at: end }],
          builds: [{ artifact, candidate: identity.candidateSha256, at: end }],
          candidateLeadMs: 60000,
          leadMs: 120000,
          buildLeadMs: 120000,
        },
      ],
    })
  })

  it.each([
    { commands: undefined },
    { commands: [null] },
    { commands: [{ durationMs: -1 }] },
    { commands: [{ reusedFrom: '  ', durationMs: '42' }] },
  ])('keeps incomplete command totals unknown (%j)', ({ commands }) => {
    verify({ ...identity, verdict: 'pass', commands })
    expect(projectDeliveryCosts(db.handle, 'p', window).items).toMatchObject([
      {
        attempts: 1,
        firstVerification: 'pass',
        executed: null,
        reused: null,
        commandMs: null,
      },
    ])
  })

  it.each([
    null,
    { ...identity, reqId: 'other' },
    { ...identity, planVersion: 2 },
    { ...identity, requirementVersion: 2 },
    { ...identity, candidateSha256: artifact },
    { ...identity, verdict: 'block' },
  ])('excludes a correctly hashed report with a conflicting identity (%j)', (report) => {
    verify(report)
    expect(projectDeliveryCosts(db.handle, 'p', window)).toMatchObject({
      items: [],
      exclusions: [{ id: 'r', reason: '验证报告身份不一致' }],
    })
  })

  it('rejects a detached review, orphaned commit and corrupt file manifest separately', () => {
    verify({ ...identity, verdict: 'pass', commands: [] })
    review(hash('unrelated'))
    const read = () => projectDeliveryCosts(db.handle, 'p', window).exclusions
    expect(read()).toEqual([{ id: 'r', reason: '终审未关联验证尝试' }])
    db.handle.exec('DELETE FROM requirement_business_reviews')
    recordCommit()
    db.handle.exec('UPDATE requirement_commits SET plan_version=2')
    expect(read()).toEqual([{ id: 'r', reason: '缺少候选关联 r' }])
    db.handle.exec(`UPDATE requirement_commits SET plan_version=1,files_json='["file",42]'`)
    expect(read()).toEqual([{ id: 'r', reason: '提交文件清单无效' }])
    expect(() => repo.latestCommit('r')).toThrow('期望字符串数组')
    db.handle.exec("UPDATE requirement_commits SET files_json='{}'")
    expect(() => repo.latestCommit('r')).toThrow('期望字符串数组')
    db.handle.exec("UPDATE requirement_commits SET files_json=' '")
    expect(repo.latestCommit('r')?.files).toEqual([])
  })
})

describe('execution baseline delivery evidence', () => {
  beforeEach(candidate)

  const key = { ...identity, project: 'p', baselineCommit: baseline, snapshotCommit: baseline }
  const digests = {
    policySha256: hash('policy'),
    checkerSha256: hash('checker'),
    measurementSha256: hash('measurement'),
  }

  it.each([
    ['empty graph', { ...digests, graph: [] }],
    [
      'duplicate module identity',
      {
        ...digests,
        graph: [
          { path: 'src/a.ts', dependsOn: [] },
          { path: 'src/a.ts', dependsOn: [] },
        ],
      },
    ],
    [
      'dependency outside the graph',
      { ...digests, graph: [{ path: 'src/a.ts', dependsOn: ['src/missing.ts'] }] },
    ],
    ['graph body without an object identity', []],
  ] as const)(
    'preserves the recorded identity without inferring propagation from %s',
    (_label, body) => {
      recordExecutionBaseline(db.handle, key, at, body)
      expect(projectDeliveryCosts(db.handle, 'p', window)).toMatchObject({
        exclusions: [],
        items: [
          {
            baselines: [
              {
                status: 'unavailable',
                reason: 'invalid-baseline-graph',
                propagationCost: null,
                baselineCommit: baseline,
                candidateIds: [identity.candidateSha256],
              },
            ],
          },
        ],
      })
    },
  )

  it('reads a measured legacy delivery with no task link table', () => {
    recordExecutionBaseline(db.handle, key, at, {
      ...digests,
      graph: [{ path: 'src/a.ts', dependsOn: [] }],
    })
    db.handle.exec('DROP TABLE requirement_task_candidate_links')
    expect(projectDeliveryCosts(db.handle, 'p', window)).toMatchObject({
      exclusions: [],
      items: [
        {
          baselines: [
            {
              status: 'measured',
              propagationCost: 1,
              taskIds: [],
              candidateIds: [identity.candidateSha256],
            },
          ],
        },
      ],
    })
  })
})

it('applies legacy defaults and preserves the recorded limits and valid file paths', () => {
  const insert = db.prepare(
    "INSERT INTO requirement_task_plans(req_id,plan_version,task_plan_id,plan,created_at) VALUES('r',?,'legacy',?,?)",
  )
  insert.run(1, 'null', start)
  insert.run(
    2,
    JSON.stringify({
      project: 'p',
      technical_solution: { summary: 'migrate', approach: ['read', 42] },
      tasks: [
        { task_id: 'pack', files: ['a', null], limits: { limit_seconds: 30 } },
        { task_id: 'review' },
        null,
      ],
    }),
    at,
  )
  expect(repo.taskPlans('r')).toMatchObject([
    { requirementVersion: 1, planVersion: 1, tasks: [] },
    {
      requirementVersion: 1,
      planVersion: 2,
      technicalSolution: { summary: 'migrate', approach: ['read'], risks: [] },
      tasks: [
        { taskId: 'pack', files: ['a'], limits: { limitSeconds: 30, maxFailureRounds: -1 } },
        { taskId: 'review', files: [], limits: { limitSeconds: -1, maxFailureRounds: -1 } },
        { taskId: '', goal: '', files: [], dependsOn: [] },
      ],
    },
  ])
})

describe('architecture history', () => {
  const point = {
    commit,
    committedAt: start,
    metrics: null,
    policySha256: null,
    checkerSha256: null,
    fitnessFunctions: [],
  }

  it('rolls back the archived source together with a failed history replacement', () => {
    const source = { kind: 'history', commit, raw: JSON.stringify([point]) } as const
    db.handle.exec(
      "CREATE TRIGGER reject_new_point BEFORE INSERT ON architecture_commit_points BEGIN SELECT RAISE(ABORT,'history unavailable'); END",
    )
    expect(() => repo.architectureMetrics.replaceHistory('p', [point], source)).toThrow(
      'history unavailable',
    )
    const sources = db.prepare(
      'SELECT kind,commit_sha,payload_json FROM architecture_measurement_sources WHERE project=?',
    )
    expect(sources.all('p')).toEqual([])
    db.handle.exec('DROP TRIGGER reject_new_point')
    repo.architectureMetrics.replaceHistory('p', [point], source)
    expect(sources.all('p')).toEqual([
      { kind: 'history', commit_sha: commit, payload_json: source.raw },
    ])
  })

  it('does not use legacy binary payloads as parsed architecture points', () => {
    repo.architectureMetrics.replaceHistory('p', [point])
    db.handle.exec('UPDATE architecture_commit_points SET payload_json=CAST(payload_json AS BLOB)')
    expect(repo.architectureMetrics.history('p')).toEqual([])
  })

  it('skips corrupt imported points both when reading and when rolling over a full window', () => {
    const store = repo.architectureMetrics
    const history = Array.from({ length: 90 }, (_, i) => ({
      ...point,
      commit: hash('sample-' + i),
    }))
    store.replaceHistory('p', history)
    db.prepare(
      "UPDATE architecture_commit_points SET payload_json='{}' WHERE position=3 AND project='p'",
    ).run()
    const valid = history.filter((_, index) => index !== 3)
    expect(store.history('p')).toEqual(valid)
    store.savePoint('p', point)
    expect(store.history('p')).toEqual([...valid.slice(1), point])
  })

  it('retains the latest 90 distinct points and preserves window evidence on reevaluation', () => {
    const store = repo.architectureMetrics
    const history = Array.from({ length: 90 }, (_, i) => ({ ...point, commit: hash('point-' + i) }))
    store.replaceHistory('p', history)
    const partial = { status: 'partial', source: 'git', summary: ['历史', 'History'] } as const
    store.savePoint('p', {
      ...point,
      evidence: {
        'change-concentration': partial,
        'historical-cochange': partial,
        'finding-lifetime': partial,
        'one-off': partial,
      },
    })
    store.savePoint('p', { ...point, committedAt: at })
    const retained = store.history('p')
    expect(retained).toHaveLength(90)
    expect(retained[0]?.commit).toBe(hash('point-1'))
    expect(retained.at(-1)).toEqual({
      ...point,
      committedAt: at,
      evidence: {
        'change-concentration': partial,
        'historical-cochange': partial,
        'finding-lifetime': partial,
      },
    })
    expect(() => store.replaceHistory('p', [point, point])).toThrow('重复')
    expect(store.history('p')).toEqual(retained)
  })

  it('discards conflicting fitness verdicts and malformed values when importing history', () => {
    const store = repo.architectureMetrics
    const rules = [
      { id: 'available', status: 'passed', threshold: 2, observed: 2 },
      { id: 'violating', status: 'violated', threshold: 1, observed: 2 },
      { id: 'absent', status: 'unavailable', threshold: 0, observed: null },
    ]
    const summary = ['证据', 'Evidence']
    const value = { label: ['模块', 'Modules'], value: '2' }
    store.replaceHistory('p', [
      {
        ...point,
        fitnessFunctions: [
          ...rules,
          null,
          { id: '', threshold: 1 },
          { id: 'invalid', threshold: -1 },
          { id: 'no-count', threshold: 2, status: 'passed' },
          { id: 'wrong-verdict', status: 'passed', threshold: 1, observed: 2 },
        ],
        evidence: {
          history: {
            status: 'partial',
            source: 'git',
            summary,
            values: [value, null, { label: ['a', 42], value: '1' }, { label: summary, value: 2 }],
          },
          invalid: { status: 'partial', source: 'git', summary: ['missing'] },
          failed: { status: 'fail', source: 'git', summary },
          overstated: { status: 'pass', source: 'git', summary },
        },
        measurementSha256: artifact,
        observations: { density: 2, averageFanOut: 1.5, modules: 1.5, edges: -1, cycles: null },
        metrics: { modules: 2, dependencyEdges: 1, crossLayerEdges: 2 },
      },
    ])
    expect(store.history('p')).toEqual([
      {
        ...point,
        fitnessFunctions: rules,
        measurementSha256: artifact,
        parentCommit: null,
        observations: { averageFanOut: 1.5, cycles: null },
        evidence: { history: { status: 'partial', source: 'git', summary, values: [value] } },
      },
    ])
  })

  it('filters comparisons by target and rolls evidence back with the caller transaction', () => {
    const store = repo.architectureMetrics
    store.savePoint('p', point)
    const comparison = {
      project: 'p',
      baseCommit: baseline,
      targetCommit: commit,
      algorithmVersion: 'v1',
      createdAt: start,
      status: 'ready',
      payload: { added: ['src/a.ts'] },
    }
    store.recordComparison(comparison)
    store.recordComparison({ ...comparison, targetCommit: artifact })
    expect(store.comparisons('p', commit)).toEqual([comparison])
    expect(store.comparisons('p')).toHaveLength(2)
    const source = { kind: 'ci', commit, raw: '{}' } as const
    expect(() => store.recordEvidence('p', source, 'invalid', {})).toThrow('观测时间')
    expect(() => store.recordEvidence('p', { ...source, commit: 'bad' }, at, {})).toThrow(
      '有效的提交',
    )
    expect(() =>
      db.transaction(() => {
        store.recordEvidence('p', source, at, {
          ci: { status: 'pass', summary: ['通过', 'OK'], source: 'ci' },
        })
        expect(store.history('p')[0]?.evidence?.['ci']?.status).toBe('pass')
        throw new Error('cancel import')
      }),
    ).toThrow('cancel import')
    expect(store.history('p')).toEqual([point])
  })
})

describe('observation windows', () => {
  it('counts board latency from the latest process only and skips malformed samples', () => {
    const store = repo.architectureObservations
    db.prepare(
      'INSERT INTO architecture_request_samples(project,cohort,recorded_at,latency_ms) VALUES(?,?,?,?)',
    ).run('p', 'old process', start, 800)
    store.recordBoardRequest('p', at, 12)
    store.recordBoardRequest('p', end, 32)
    store.recordBoardRequest('other', end, 2000)
    const latency = () => store.read('p', window).find((row) => row.key === 'runtime-performance')
    expect(latency()).toMatchObject({
      status: 'partial',
      samples: 2,
      cohort: 'DSH Web / board / PID ' + String(process.pid),
    })
    expect(latency()?.values[1]).toMatchObject({ value: 32, denominator: 2 })
    db.prepare(
      "UPDATE architecture_request_samples SET latency_ms='missing' WHERE recorded_at=?",
    ).run(end)
    expect(latency()?.values[0]).toMatchObject({ value: 12, denominator: 1 })
    db.prepare(
      "UPDATE architecture_request_samples SET latency_ms='missing' WHERE recorded_at=?",
    ).run(at)
    expect(latency()).toMatchObject({ status: 'missing', samples: 0 })
    expect(() => store.recordBoardRequest('p', at, -1)).toThrow(/CHECK/)
  })

  it('keeps the newest measured result for each independent replacement scenario', () => {
    const store = repo.architectureObservations
    const trial = (cohort: string, when: string, elapsedMs: number) =>
      store.record('p', {
        metric: 'replacement-cost',
        cohort,
        source: { kind: 'scenario', ref: 'timed replacement' },
        from: when,
        to: when,
        completeness: 'partial',
        samples: [
          {
            id: cohort,
            at: when,
            values: { components: 1, contracts: 0, lines: 0, elapsedMs, attempted: 1, passed: 1 },
          },
        ],
      })
    trial('clock', start, 500)
    trial('clock', at, 150)
    trial('store', at, 300)
    const results = () => store.read('p', window).filter(({ key }) => key === 'replacement-cost')
    expect(
      results().map((row) => [
        row.cohort,
        row.samples,
        row.values.find((v) => v.label[1] === 'Median replacement time')?.value,
      ]),
    ).toEqual([
      ['clock', 1, 150],
      ['store', 1, 300],
    ])
    db.handle.exec(
      "UPDATE architecture_observation_batches SET payload_json=CAST(payload_json AS BLOB) WHERE cohort='clock'",
    )
    expect(results().map((row) => row.cohort)).toEqual(['store'])
  })

  it('replaces only the chosen library commit and leaves unrelated observations intact', () => {
    const store = repo.architectureObservations
    const batch = {
      metric: 'task-impact',
      cohort: '需求库 / task-impact',
      source: { kind: 'workflow', ref: 'Library / tasks' },
      commit,
      from: at,
      to: at,
      completeness: 'partial',
      samples: [{ id: 'first', at, values: { touchedFiles: 4 } }],
    } as const
    store.record('p', {
      ...batch,
      commit: baseline,
      samples: [{ id: 'other', at, values: { touchedFiles: 2 } }],
    })
    store.record('p', { ...batch, source: { kind: 'workflow', ref: 'Manual' }, cohort: 'Manual' })
    store.replaceLibraryBatches('p', commit, [batch])
    store.replaceLibraryBatches('p', commit, [
      { ...batch, samples: [{ id: 'new', at, values: { touchedFiles: 8 } }] },
    ])
    const impacts = () => store.read('p', window).filter((row) => row.key === 'task-impact')
    expect(impacts().find((row) => row.cohort === batch.cohort)?.values[2]).toMatchObject({
      value: 5,
      denominator: 2,
    })
    expect(impacts().find((row) => row.cohort === 'Manual')?.values[2]?.value).toBe(4)
    expect(store.commitHistory('p', window, [commit])).toEqual([])
    expect(store.commitHistory('p', window, [])).toEqual([])
    db.handle.exec(
      `UPDATE architecture_observation_batches SET payload_json='{}' WHERE cohort='Manual'`,
    )
    expect(impacts().map((row) => row.cohort)).toEqual([batch.cohort])
  })
})

function linkedTask(taskId: string, files: string[], updatedAt = at) {
  const key = { ...task, taskId }
  const taskDiffSha256 = hash(taskId)
  repo.recordTaskRun({ ...key, state: 'delivered', reason: '', executedSeconds: 10, updatedAt })
  repo.recordTaskArtifact({
    ...key,
    candidateSha256: taskDiffSha256,
    testEvidenceSha256: hash('tests'),
    reviewSha256: hash('review'),
    acceptance: 'passed',
    authorizationSource: 'system-admission:fixture',
    recordedAt: at,
    baselineCommit: baseline,
    diffFiles: files,
  })
  repo.recordEvidence({
    ...key,
    baselineCommit: baseline,
    workspacePath: 'work',
    candidatePath: 'patch',
    testLogPath: 'checks.log',
    reviewPath: 'review',
    devSession: 'dev',
    reviewSession: 'qa',
    recordedAt: at,
  })
  repo.taskEvidence.recordTaskCandidateLink({
    ...key,
    taskDiffSha256,
    candidateSha256: identity.candidateSha256,
    relation: 'integration',
    requirementVersion: 1,
    baselineCommit: baseline,
    createdAt: at,
  })
}

function evidence(block: Record<string, unknown>) {
  return libraryWorkflowEvidence(
    db.handle,
    { project: 'p', commit, at: end },
    {
      definitions: [{ ref: 'delivery', block }],
      components: [
        null,
        { id: 'ignored' },
        { id: 'core', files: ['a.ts', null] },
        { id: 'server', files: ['b.ts'] },
      ],
      componentRef: 'components',
    },
  )
}

describe('task evidence', () => {
  beforeEach(() => {
    candidate()
    recordCommit()
  })

  it('preserves the exclusion count and selection time if no charged work can be attributed', () => {
    const result = evidence({
      taskCosts: [
        { requirement: 'r', planVersion: 1, task: 'absent', reworkMs: 5, reason: 'retry' },
      ],
    })
    expect(result.find((row) => row.metric === 'change-burden-debt')).toMatchObject({
      from: end,
      to: end,
      samples: [],
      exclusions: [{ reason: 'unknown-task', count: 1 }],
    })
  })

  it('falls back to the artifact clock for charged work if the task clock is damaged', () => {
    linkedTask('legacy-work', ['a.ts'], 'invalid')
    const item = {
      requirement: 'r',
      planVersion: 1,
      task: 'legacy-work',
      reworkMs: 800,
      reason: 'repair',
    }
    const batch = evidence({ taskCosts: [item] }).find((row) => row.metric === 'change-burden-debt')
    expect(batch?.samples).toMatchObject([
      { id: 'r/1/legacy-work', at, values: { totalMs: 10000, reworkMs: 800 } },
    ])
  })

  it('keeps incomplete, invalid and unlinked artifacts out of file impact counts', () => {
    linkedTask('good', ['a.ts', 'b.ts'])
    linkedTask('empty', [])
    linkedTask('unmapped', ['unknown.ts'])
    linkedTask('partial', ['a.ts'])
    linkedTask('invalid', ['a.ts'])
    db.handle.exec(`UPDATE requirement_task_artifacts SET review_sha256='' WHERE task_id='partial';
      UPDATE requirement_task_artifacts SET candidate_sha256='invalid' WHERE task_id='invalid'`)
    expect(
      taskEvidenceChains(db.handle, { project: 'p', ...window }).map((chain) => chain.taskId),
    ).toEqual(['empty', 'good', 'partial', 'unmapped'])
    expect(taskEvidenceChains(db.handle, { project: 'p', ...window, commit: baseline })).toEqual([])
    expect(
      taskEvidenceChains(db.handle, { project: 'p', from: null, to: end }).find(
        (chain) => chain.taskId === 'invalid',
      )?.reasons,
    ).toEqual(['invalid-task-diff'])
    expect(evidence({})).toMatchObject([
      {
        metric: 'task-impact',
        samples: [
          { id: 'r/1/good', values: { cross: 1, components: 2, touchedFiles: 2, eligible: 1 } },
        ],
        exclusions: [
          { reason: 'incomplete-evidence', count: 1 },
          { reason: 'task-files-unrecorded', count: 1 },
          { reason: 'unmapped-task-files', count: 1 },
        ],
      },
    ])
    const impact = workflowObservationBatches(db.handle, 'p', window).find(
      (row) => row.metric === 'task-impact',
    )
    expect(impact?.samples.map((sample) => sample.id)).toEqual(['r/1/good', 'r/1/unmapped'])
    expect(impact?.exclusions).toContainEqual({ reason: 'task-files-unrecorded', count: 1 })
  })

  it('keeps unknown retention out of assessed results even when a change record exists', () => {
    linkedTask('legacy', ['a.ts'])
    repo.taskEvidence.recordTaskChangeEvidence({
      ...task,
      taskId: 'legacy',
      candidateSha256: identity.candidateSha256,
      taskDiffSha256: hash('legacy'),
      candidateDiffSha256: hash('change'),
      level: 'unknown',
      state: 'unknown',
      filesTotal: 0,
      filesRetained: 0,
      addedTotal: 0,
      addedRetained: 0,
      details: '{}',
      algorithmVersion: '1',
      recordedAt: at,
    })
    expect(taskEvidenceChains(db.handle, { ...window, project: 'p' })).toMatchObject([
      {
        retention: 'unknown',
        retentionLevel: 'unknown',
        retentionDetail: { filesTotal: 0, filesRetained: 0 },
      },
    ])
    const batch = workflowObservationBatches(db.handle, 'p', window).find(
      (item) => item.metric === 'task-retention',
    )
    expect(batch?.samples).toMatchObject([
      { values: { assessed: 0, unassessed: 1, filesRetained: null } },
    ])
  })

  it('keeps unassessed retention distinct from removed files and partial retention', () => {
    linkedTask('unknown', ['a.ts'])
    for (const state of ['removed', 'partial', 'overwritten'] as const) {
      linkedTask(state, ['a.ts', 'b.ts'])
      repo.taskEvidence.recordTaskChangeEvidence({
        ...task,
        taskId: state,
        candidateSha256: identity.candidateSha256,
        taskDiffSha256: hash(state),
        candidateDiffSha256: hash('change'),
        level: 'file',
        state,
        filesTotal: 2,
        filesRetained: state === 'partial' ? 1 : 0,
        addedTotal: 0,
        addedRetained: 0,
        details: '{}',
        algorithmVersion: '1',
        recordedAt: at,
      })
    }
    const retention = workflowObservationBatches(db.handle, 'p', window).find(
      (row) => row.metric === 'task-retention',
    )
    expect(retention?.samples).toMatchObject([
      { id: 'r/1/overwritten', values: { assessed: 1, removed: 1, filesRetained: 0 } },
      {
        id: 'r/1/partial',
        values: { assessed: 1, partiallyRetained: 1, removed: 0, filesRetained: 1, filesTotal: 2 },
      },
      { id: 'r/1/removed', values: { assessed: 1, removed: 1, filesRetained: 0 } },
      {
        id: 'r/1/unknown',
        values: { assessed: 0, unassessed: 1, removed: null, filesRetained: null },
      },
    ])
  })

  it('rejects malformed or out-of-window cost declarations before adding up linked work', () => {
    linkedTask('valid', ['a.ts'])
    linkedTask('late', ['a.ts'], '2026-12-21T00:00:00.000Z')
    linkedTask('bad-debt', ['a.ts'])
    linkedTask('no-run', ['a.ts'])
    db.handle.exec("DELETE FROM requirement_task_runs WHERE task_id='no-run'")
    const cost = {
      requirement: 'r',
      planVersion: 1,
      task: 'valid',
      reason: 'fix packaging',
      reworkMs: 800,
    }
    const taskCosts = [
      null,
      {},
      { ...cost, reason: ' ' },
      { ...cost, requirement: null },
      { ...cost, planVersion: '1' },
      { ...cost, task: null },
      { ...cost, task: 'unknown' },
      { ...cost, task: 'late' },
      { ...cost, task: 'bad-debt', debtMs: 900 },
      { ...cost, task: 'no-run' },
      cost,
      cost,
    ]
    expect(
      evidence({ taskCosts }).find((row) => row.metric === 'change-burden-debt'),
    ).toMatchObject({
      samples: [{ id: 'r/1/valid', at, values: { totalMs: 10000, reworkMs: 800 } }],
      exclusions: [
        { reason: 'cost-after-window', count: 1 },
        { reason: 'duplicate-cost-declaration', count: 1 },
        { reason: 'invalid-cost-declaration', count: 6 },
        { reason: 'invalid-rework-duration', count: 2 },
        { reason: 'unknown-task', count: 1 },
      ],
    })
    expect(evidence({ taskCosts: false }).map((row) => row.metric)).toEqual(['task-impact'])
  })
})

function deployment(intentId: string, targetId: string, artifactSha256 = artifact) {
  repo.deploymentStore.recordDeploymentIntent({
    intentId,
    targetId,
    artifactSha256,
    project: 'p',
    requirementId: 'r',
    artifactPath: 'pkg.tgz',
    artifactVersion: '1',
    source: 'test',
    approval: 'auto',
    state: 'verified',
    createdAt: start,
    updatedAt: at,
  })
}

it('groups apply failures by target and dispatch times by valid request clocks', () => {
  deployment('a', 'east')
  deployment('b', 'west')
  db.prepare(
    `INSERT INTO deployment_attempts(intent_id,op,state,started_at,finished_at) VALUES
    ('a','apply','failed',?,?),('a','apply','applied_pending_verify',?,?),
    ('b','apply','failed',?,?),('a','status','failed',?,?)`,
  ).run(start, at, at, end, start, end, at, end)
  db.prepare(
    `INSERT INTO service_requests(request_id,req_id,project,plan_version,state,created_at,claimed_at) VALUES
    ('queued','r','p',1,'claimed',?,?),('reversed','r','p',1,'claimed',?,?),
    ('broken','r','p',1,'claimed','invalid',?)`,
  ).run(start, at, end, at, at)
  const views = repo.architectureObservations.read('p', window)
  expect(
    views
      .filter((view) => view.key === 'dora-outcomes')
      .map((view) => [view.cohort, view.samples, view.values[2]?.value]),
  ).toEqual([
    ['部署 apply 尝试 / east', 2, 0.5],
    ['部署 apply 尝试 / west', 1, 1],
  ])
  expect(views.find((view) => view.key === 'event-coupling')?.values[0]).toMatchObject({
    value: 60000,
    denominator: 1,
  })
  expect(views.find((view) => view.key === 'coordinated-release')?.values[1]).toMatchObject({
    value: 2,
    denominator: 1,
  })
})

it('requires distinct verified artifacts for a coordinated release and counts each intent only once', () => {
  const second = hash('api')
  deployment('east', 'east')
  deployment('west', 'west')
  deployment('api', 'api', second)
  for (const artifactSha256 of [artifact, second]) {
    repo.installableDeliveryStore.record({
      ...identity,
      artifactSha256,
      commitSha: commit,
      project: 'p',
      deliveryId: artifactSha256,
      deliveryVersion: 1,
      packageVersion: '1',
      tarball: 'pkg.tgz',
      instructionsPath: 'install.md',
      instructionsSha256: hash('install'),
      instructionsBytes: 7,
      verificationSha256: hash('verified'),
      businessReviewSha256: hash('review'),
      trialTarget: 'test',
      trialRuntimeVersion: '1',
      trialArtifactSha256: artifactSha256,
      availableAt: start,
      recordedAt: start,
      evidenceDir: 'evidence',
    })
  }
  const release = {
    requirement: 'r',
    requiredTogether: true,
    reason: 'protocol change',
    units: { client: 'east', server: 'api' },
  }
  const releases = [
    null,
    { ...release, reason: ' ' },
    { ...release, units: {} },
    { ...release, units: { only: 'east' } },
    { ...release, units: { a: 'east', b: 'east' } },
    { ...release, units: { a: 'east', b: 'west' } },
    { ...release, units: { a: 2, b: 'west' } },
    { ...release, requirement: 'other' },
    release,
    release,
  ]
  expect(evidence({ releases })).toMatchObject([
    {
      metric: 'coordinated-release',
      samples: [{ id: '["api","east"]', at, values: { coordinated: 1, releases: 1 } }],
    },
  ])
  expect(evidence({ releases: 'unavailable' })).toEqual([])
})

it('preserves charged time across finite extensions and an unlimited budget', () => {
  repo.ensureBudget('r', 60)
  repo.chargeBudgetOnce('r', 1000, 13000)
  expect(repo.extendBudget('r', 20)).toBe(80)
  expect(repo.extendBudget('r', -10)).toBe(80)
  expect(repo.budget('r')).toEqual({ limit: 80, consumedSeconds: 12 })
  expect(repo.extendBudget('r', 'unlimited')).toBe('unlimited')
  expect(repo.extendBudget('r', 15)).toBe('unlimited')
  expect(repo.budget('r')).toEqual({ limit: 'unlimited', consumedSeconds: 12 })
})

it('keeps deployment identity but does not expose malformed checks as verification results', () => {
  repo.recordDeployment({
    ...identity,
    packageVersion: '1',
    targetProfile: 'test',
    artifactSha256: artifact,
    runtimeVersion: '1',
    state: 'failed',
    checks: [{ passed: false }],
    evidenceDir: 'logs',
    recordedBy: 'test',
    source: 'fixture',
    recordedAt: at,
  })
  expect(repo.deployment('r', 1)?.checks).toEqual([{ passed: false }])
  for (const raw of ['{"passed":true}', 'invalid']) {
    db.prepare("UPDATE requirement_deployments SET checks_json=? WHERE req_id='r'").run(raw)
    expect(repo.deployment('r', 1)).toMatchObject({
      artifactSha256: artifact,
      state: 'failed',
      checks: [],
    })
  }
})

it('rejects links with a stale version, wrong baseline, missing candidate or mismatched direct diff', () => {
  candidate()
  recordCommit()
  const tasks = ['version', 'baseline', 'orphan', 'diff']
  db.prepare(
    "INSERT INTO requirement_task_plans(req_id,plan_version,task_plan_id,plan,created_at) VALUES('r',1,'plan',?,?)",
  ).run(
    JSON.stringify({ requirement_version: 1, tasks: tasks.map((task_id) => ({ task_id })) }),
    start,
  )
  for (const name of tasks) linkedTask(name, ['src/a.ts'])
  db.handle.exec(`
    UPDATE requirement_task_candidate_links SET requirement_version=2 WHERE task_id='version';
    UPDATE requirement_task_candidate_links SET baseline_commit='other' WHERE task_id='baseline';
    UPDATE requirement_task_candidate_links SET candidate_sha256='missing' WHERE task_id='orphan';
    UPDATE requirement_task_candidate_links SET relation='direct' WHERE task_id='diff';
  `)
  expect(taskEvidenceChains(db.handle, { project: 'p', from: start, to: end })).toMatchObject([
    { taskId: 'baseline', commitSha: null, reasons: ['baseline-mismatch'] },
    { taskId: 'diff', commitSha: null, reasons: ['invalid-task-link'] },
    { taskId: 'orphan', commitSha: null, reasons: ['invalid-task-link'] },
    { taskId: 'version', commitSha: null, reasons: ['wrong-requirement-version'] },
  ])
})

it('discards unreadable task and deployment clocks rather than counting them as work', () => {
  candidate()
  linkedTask('bad-clock', ['a.ts'])
  deployment('old', 'staging')
  db.prepare(
    "INSERT INTO deployment_attempts(intent_id,op,state,started_at,finished_at) VALUES('old','apply','failed',?,?)",
  ).run(start, at)
  const read = () => workflowObservationBatches(db.handle, 'p', window)
  expect(read().map((b) => b.metric)).toEqual(
    expect.arrayContaining(['change-burden-debt', 'dora-outcomes', 'coordinated-release']),
  )
  db.handle.exec(`UPDATE requirement_task_runs SET updated_at='2461394.5';
    UPDATE deployment_attempts SET finished_at='2461394.5';
    UPDATE deployment_intents SET updated_at='2461394.5';`)
  const metrics = read().map((b) => b.metric)
  expect(metrics).not.toContain('change-burden-debt')
  expect(metrics).not.toContain('dora-outcomes')
  expect(metrics).not.toContain('coordinated-release')
})

it('isolates a non-Error storage rejection to the affected requirement without dropping the other records', () => {
  candidate()
  db.prepare(
    "INSERT INTO requirements(req_id,project,created_at,status) VALUES('other','p',?,'committed')",
  ).run(at)
  const prepare = db.handle.prepare.bind(db.handle)
  let pending = true
  const fault = vi.spyOn(db.handle, 'prepare').mockImplementation((sql) => {
    if (pending && sql.includes('FROM requirement_code_candidates')) {
      pending = false
      throw 'snapshot offline'
    }
    return prepare(sql)
  })
  try {
    expect(projectDeliveryCosts(db.handle, 'p', window)).toMatchObject({
      items: [{ id: 'r' }],
      exclusions: [{ id: 'other', reason: 'invalid record' }],
    })
  } finally {
    fault.mockRestore()
  }
  expect(projectDeliveryCosts(db.handle, 'p', window).exclusions).toEqual([])
})
